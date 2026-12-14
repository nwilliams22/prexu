use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

// NOTE: per-connection writer channels carry `Arc<String>` rather than `String`
// so a session broadcast clones a cheap refcount bump per participant instead
// of reallocating the serialized JSON N times (see `session::broadcast_to_session`).

use dashmap::DashMap;
use tokio::sync::mpsc;

use crate::client_limits::{ClientLimitConfig, ClientLimits};
use crate::limits::{KeyedLimiter, TtlCache};
use crate::pending_invites::PendingInvites;
use crate::plex_auth::{AuthRecord, PlexEndpoints};
use crate::server_users::ServerAuth;

/// Shared application state (wrapped in Arc for thread-safe sharing).
pub type SharedState = Arc<AppState>;

/// Upstream TMDb requests (cache misses) allowed per minute, all clients
/// together. A ceiling that protects the operator's TMDb quota; per-client
/// fairness comes from `client_limits`.
const TMDB_GLOBAL_UPSTREAM_PER_MIN: usize = 600;
/// plex.tv token validations (auth-cache misses) allowed per client key per minute.
pub const PLEX_AUTH_MISSES_PER_CLIENT_PER_MIN: usize = 20;
/// How long a plex.tv lookup (identity, friends, Plex Home) is reused. An
/// unfriended account is refused on its next new connection or TMDb request
/// at most this long after the change.
pub const PLEX_AUTH_CACHE_TTL: Duration = Duration::from_secs(300);
/// How often an open WebSocket re-checks its admission on a friends-only
/// relay. With the cache TTL this bounds an unfriended open socket to
/// `PLEX_AUTH_CACHE_TTL + ACCESS_RECHECK_INTERVAL` (six minutes).
pub const ACCESS_RECHECK_INTERVAL: Duration = Duration::from_secs(60);
/// Max distinct tokens / client keys tracked at once.
const MAX_TRACKED_KEYS: usize = 4096;
/// How long a TMDb proxy response is reused.
const TMDB_CACHE_TTL: Duration = Duration::from_secs(600);
/// Max cached TMDb responses.
const TMDB_CACHE_MAX_ENTRIES: usize = 1024;
/// Connect timeout for outbound HTTP (plex.tv, TMDb).
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Whole-request timeout for outbound HTTP (plex.tv, TMDb).
pub const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(10);
const MINUTE: Duration = Duration::from_secs(60);

/// Build the shared outbound client. Every upstream call has a deadline so a
/// slow or hung plex.tv / TMDb cannot pin relay tasks forever.
fn build_http_client(timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(UPSTREAM_CONNECT_TIMEOUT.min(timeout))
        .timeout(timeout)
        .build()
        .expect("reqwest client configuration is static and valid")
}

pub struct AppState {
    /// Serializes synchronous session operations and socket replacement; never held across await.
    pub session_operations: Mutex<()>,
    /// session_id -> Session
    pub sessions: DashMap<String, Session>,
    /// plex_username -> ConnectionHandle
    pub connections: DashMap<String, ConnectionHandle>,
    /// Bounded, expiring offline invites keyed by recipient username.
    pub pending_invites: PendingInvites,
    /// Operator-configured WebSocket URL advertised in invites; None disables invites.
    pub public_url: Option<String>,
    /// Maximum time without an inbound WebSocket frame.
    pub read_idle_timeout: std::time::Duration,
    /// Global ceiling on upstream TMDb requests (cache misses).
    pub tmdb_global_limit: KeyedLimiter<()>,
    /// TMDb responses keyed by upstream URL.
    pub tmdb_cache: TtlCache<String, axum::body::Bytes>,
    /// Successful plex.tv lookups keyed by token, reused for `PLEX_AUTH_CACHE_TTL`.
    pub plex_auth_cache: TtlCache<String, AuthRecord>,
    /// Operator's plex.tv account uuid. `Some` makes the relay friends-only:
    /// see [`crate::access`].
    pub owner_plex_uuid: Option<String>,
    /// Where identity, friends and Plex Home are looked up.
    pub plex: PlexEndpoints,
    /// Library-scoped admission by server token (see [`crate::server_users`]);
    /// `None` admits plex.tv account tokens only.
    pub server_auth: Option<Arc<ServerAuth>>,
    /// How often an open WebSocket re-checks admission (friends-only only).
    pub access_recheck_interval: Duration,
    /// plex.tv validations (cache misses) per client key address.
    pub plex_auth_limit: KeyedLimiter<IpAddr>,
    /// Shared outbound HTTP client (prexu-0szx.12). A `reqwest::Client`
    /// owns its own connection pool + TLS config; per-handler
    /// `Client::new()` paid a fresh TCP+TLS handshake to
    /// api.themoviedb.org / plex.tv on every request. Clone per use —
    /// it's an Arc bump.
    pub http: reqwest::Client,
    /// Base URL the TMDb proxy sends requests to. Defaults to the real TMDb
    /// API; overridable via `with_tmdb_api_base` so integration tests can
    /// point the proxy at a local stub server and prove requests reuse
    /// `http`'s pooled connection instead of opening a fresh one per call
    /// (prexu-p8hy).
    pub tmdb_api_base: String,
    /// WebSocket server-initiated keepalive cadence (unsolicited `Pong`).
    /// 30s in production; overridable via `with_keepalive_interval` so the
    /// integration tests can exercise the tick without a 30s wait.
    pub keepalive_interval: std::time::Duration,
    /// Per-client caps keyed on [`crate::client_limits::ClientKey`].
    pub client_limits: ClientLimits,
    /// TMDb key used by the proxy; `None` disables it. Defaults to
    /// `TMDB_API_KEY`; the binary replaces it with the resolved
    /// `$CREDENTIALS_DIRECTORY/tmdb_api_key` value at startup.
    pub tmdb_api_key: Option<String>,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        // reqwest is built without a bundled rustls provider (no ring).
        crate::tls::install_crypto_provider();
        Self {
            session_operations: Mutex::new(()),
            sessions: DashMap::new(),
            connections: DashMap::new(),
            pending_invites: PendingInvites::default(),
            public_url: None,
            read_idle_timeout: std::time::Duration::from_secs(90),
            tmdb_global_limit: KeyedLimiter::new(TMDB_GLOBAL_UPSTREAM_PER_MIN, MINUTE, 1),
            tmdb_cache: TtlCache::new(TMDB_CACHE_TTL, TMDB_CACHE_MAX_ENTRIES),
            plex_auth_cache: TtlCache::new(PLEX_AUTH_CACHE_TTL, MAX_TRACKED_KEYS),
            owner_plex_uuid: None,
            plex: PlexEndpoints::default(),
            server_auth: None,
            access_recheck_interval: ACCESS_RECHECK_INTERVAL,
            plex_auth_limit: KeyedLimiter::new(
                PLEX_AUTH_MISSES_PER_CLIENT_PER_MIN,
                MINUTE,
                MAX_TRACKED_KEYS,
            ),
            http: build_http_client(UPSTREAM_TIMEOUT),
            tmdb_api_base: crate::tmdb_proxy::TMDB_API_BASE.to_string(),
            keepalive_interval: std::time::Duration::from_secs(30),
            client_limits: ClientLimits::default(),
            tmdb_api_key: std::env::var(crate::credentials::TMDB_API_KEY_ENV)
                .ok()
                .map(|key| key.trim().to_string())
                .filter(|key| !key.is_empty()),
        }
    }

    /// Replace the TMDb key (`None` disables the proxy).
    pub fn with_tmdb_api_key(mut self, key: Option<String>) -> Self {
        self.tmdb_api_key = key;
        self
    }

    /// Make the relay friends-only for this operator account (`None` keeps
    /// it open to any valid Plex account).
    pub fn with_owner_plex_uuid(mut self, uuid: Option<&str>) -> Result<Self, String> {
        self.owner_plex_uuid = uuid.map(crate::access::parse_owner_uuid).transpose()?;
        Ok(self)
    }

    /// Point plex.tv lookups at `endpoints` (tests use a local stub).
    pub fn with_plex_endpoints(mut self, endpoints: PlexEndpoints) -> Self {
        self.plex = endpoints;
        self
    }

    /// Admit users of this Plex server by their server-scoped token.
    pub fn with_server_auth(mut self, auth: ServerAuth) -> Self {
        self.server_auth = Some(Arc::new(auth));
        self
    }

    /// Replace the plex.tv lookup cache TTL and the open-socket re-check
    /// interval (tests only).
    pub fn with_access_timing(mut self, cache_ttl: Duration, recheck: Duration) -> Self {
        self.plex_auth_cache = TtlCache::new(cache_ttl, MAX_TRACKED_KEYS);
        self.access_recheck_interval = recheck;
        self
    }

    /// Configure the trusted URL used for all invites, never a client-supplied URL.
    pub fn with_public_url(mut self, value: &str) -> Result<Self, String> {
        let url = reqwest::Url::parse(value).map_err(|_| "Invalid public relay URL")?;
        if value.len() > 2048
            || !matches!(url.scheme(), "ws" | "wss")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/ws"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("Public relay URL must be ws(s)://host[:port]/ws without credentials, query, or fragment".into());
        }
        self.public_url = Some(url.to_string());
        Ok(self)
    }

    /// Replace the per-client limit configuration.
    pub fn with_client_limits(mut self, config: ClientLimitConfig) -> Self {
        self.client_limits = ClientLimits::new(config);
        self
    }

    /// Build an `AppState` with a custom keepalive cadence (tests only).
    pub fn with_keepalive_interval(interval: std::time::Duration) -> Self {
        Self {
            keepalive_interval: interval,
            ..Self::new()
        }
    }

    /// Build an `AppState` with a custom TMDb proxy base URL (tests only), so
    /// the proxy can be pointed at a local stub server instead of the real
    /// TMDb API (prexu-p8hy).
    pub fn with_tmdb_api_base(base: String) -> Self {
        Self {
            tmdb_api_base: base,
            ..Self::new()
        }
    }

    /// Replace the outbound HTTP deadline (tests only).
    pub fn with_upstream_timeout(mut self, timeout: Duration) -> Self {
        self.http = build_http_client(timeout);
        self
    }

    /// Replace the per-client plex.tv validation limit (tests only).
    pub fn with_plex_auth_limit(mut self, max: usize) -> Self {
        self.plex_auth_limit = KeyedLimiter::new(max, MINUTE, MAX_TRACKED_KEYS);
        self
    }
}

#[allow(dead_code)]
pub struct Session {
    pub id: String,
    pub media_title: String,
    pub media_rating_key: String,
    pub media_type: String,
    pub host_username: String,
    pub participants: DashMap<String, Participant>,
    pub created_at: u64,
    pub protocol_version: u8,
    pub invited: HashSet<String>,
    /// Users who joined through an invite and may rejoin until the host removes them.
    pub admitted: HashSet<String>,
    pub removed: HashSet<String>,
    pub disconnected: HashMap<String, tokio::time::Instant>,
    pub started: bool,
    pub playing: bool,
    pub resume_after_host: bool,
    pub current_time: f64,
    pub clock_updated: tokio::time::Instant,
}

/// Bounded channel capacity for per-connection message queues.
/// If a client falls behind by this many messages, new messages are dropped.
pub const CHANNEL_CAPACITY: usize = 256;

pub struct Participant {
    pub plex_username: String,
    pub plex_thumb: String,
    pub is_host: bool,
    pub state: String,
    pub sender: mpsc::Sender<Arc<String>>,
}

#[allow(dead_code)]
pub struct ConnectionHandle {
    pub plex_username: String,
    pub plex_thumb: String,
    pub session_id: Option<String>,
    pub sender: mpsc::Sender<Arc<String>>,
}

/// Get current unix timestamp in milliseconds.
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

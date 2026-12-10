//! Per-client limits keyed on the client's address.
//!
//! Behind a loopback reverse proxy or tunnel (for example Tailscale Funnel)
//! every TCP connection reaches the relay from `127.0.0.1`, so the TCP peer
//! address cannot tell clients apart. [`ClientKey`] therefore reads the last
//! `X-Forwarded-For` entry — the one the proxy appended — but **only** when
//! the TCP peer is loopback. From any other peer the header is ignored and the
//! peer address is the key, so a remote client cannot pick its own bucket.
//!
//! IPv6 keys are the client's /64 prefix, because one host usually controls a
//! whole /64 and could otherwise rotate addresses to get fresh buckets.
//!
//! `Tailscale-Funnel-Request` is recorded as a log marker only; it never
//! relaxes a limit.
//!
//! [`ClientLimits`] enforces, per key: concurrent `/ws` connections, `/ws`
//! connection attempts per minute (before auth), and TMDb proxy requests per
//! minute.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::fmt;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::request::Parts;
use axum::http::HeaderMap;
use dashmap::DashMap;

/// Default cap on concurrent `/ws` connections per client.
pub const MAX_WS_PER_CLIENT: usize = 8;
/// Default cap on `/ws` connection attempts per client per window.
pub const MAX_WS_ATTEMPTS_PER_WINDOW: usize = 30;
/// Default cap on TMDb proxy requests per client per window.
pub const MAX_TMDB_PER_WINDOW: usize = 30;
/// Sliding window for the per-minute limits.
pub const LIMIT_WINDOW: Duration = Duration::from_secs(60);

/// The address a request is attributed to for limits and logs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClientKey {
    /// Client address (IPv6 truncated to its /64).
    pub addr: IpAddr,
    /// True when the key came from `X-Forwarded-For` of a loopback peer.
    pub forwarded: bool,
    /// True when the request carried `Tailscale-Funnel-Request` (marker only).
    pub funnel: bool,
}

impl fmt::Display for ClientKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.addr {
            IpAddr::V6(_) => write!(f, "{}/64", self.addr),
            IpAddr::V4(_) => write!(f, "{}", self.addr),
        }
    }
}

fn canonical(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(v6),
        },
        v4 => v4,
    }
}

fn bucket(ip: IpAddr) -> IpAddr {
    match canonical(ip) {
        IpAddr::V6(v6) => {
            let s = v6.segments();
            IpAddr::V6(Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
        }
        v4 => v4,
    }
}

/// Parse one `X-Forwarded-For` entry: a bare IP, `ip:port`, or `[v6]:port`.
fn parse_forwarded_entry(entry: &str) -> Option<IpAddr> {
    let entry = entry.trim();
    entry
        .parse::<IpAddr>()
        .ok()
        .or_else(|| entry.parse::<SocketAddr>().ok().map(|s| s.ip()))
}

/// The last `X-Forwarded-For` entry across all header lines.
fn last_forwarded_for(headers: &HeaderMap) -> Option<IpAddr> {
    let last_line = headers.get_all("x-forwarded-for").iter().next_back()?;
    let entry = last_line.to_str().ok()?.rsplit(',').next()?;
    parse_forwarded_entry(entry)
}

impl ClientKey {
    /// Derive the key from the TCP peer and request headers.
    ///
    /// `peer` is `None` when the server was not started through
    /// [`crate::listener::serve`]; such requests share one unspecified-address
    /// bucket and `X-Forwarded-For` is not trusted.
    pub fn derive(peer: Option<SocketAddr>, headers: &HeaderMap) -> Self {
        let funnel = headers.contains_key("tailscale-funnel-request");
        let Some(peer) = peer else {
            return Self {
                addr: IpAddr::V4(Ipv4Addr::UNSPECIFIED),
                forwarded: false,
                funnel,
            };
        };
        let peer_ip = canonical(peer.ip());
        if peer_ip.is_loopback() {
            if let Some(ip) = last_forwarded_for(headers) {
                return Self {
                    addr: bucket(ip),
                    forwarded: true,
                    funnel,
                };
            }
        }
        Self {
            addr: bucket(peer_ip),
            forwarded: false,
            funnel,
        }
    }
}

impl<S: Send + Sync> FromRequestParts<S> for ClientKey {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(addr)| *addr);
        Ok(Self::derive(peer, &parts.headers))
    }
}

/// Configurable caps for [`ClientLimits`].
#[derive(Debug, Clone)]
pub struct ClientLimitConfig {
    pub max_ws_per_client: usize,
    pub max_ws_attempts_per_window: usize,
    pub max_tmdb_per_window: usize,
    pub window: Duration,
}

impl Default for ClientLimitConfig {
    fn default() -> Self {
        Self {
            max_ws_per_client: MAX_WS_PER_CLIENT,
            max_ws_attempts_per_window: MAX_WS_ATTEMPTS_PER_WINDOW,
            max_tmdb_per_window: MAX_TMDB_PER_WINDOW,
            window: LIMIT_WINDOW,
        }
    }
}

/// Which per-client limit rejected a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LimitExceeded {
    WsConcurrent,
    WsAttempts,
    Tmdb,
}

impl fmt::Display for LimitExceeded {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::WsConcurrent => "concurrent WebSocket connections",
            Self::WsAttempts => "WebSocket connection attempts per minute",
            Self::Tmdb => "TMDb requests per minute",
        })
    }
}

/// Per-client counters. Cheap to share; all maps are concurrent.
pub struct ClientLimits {
    config: ClientLimitConfig,
    ws_open: Arc<DashMap<IpAddr, usize>>,
    ws_attempts: DashMap<IpAddr, VecDeque<Instant>>,
    tmdb: DashMap<IpAddr, VecDeque<Instant>>,
}

impl Default for ClientLimits {
    fn default() -> Self {
        Self::new(ClientLimitConfig::default())
    }
}

/// Record one event in `key`'s sliding window, or refuse when full.
fn hit(
    map: &DashMap<IpAddr, VecDeque<Instant>>,
    key: IpAddr,
    max: usize,
    window: Duration,
    now: Instant,
) -> bool {
    let mut q = map.entry(key).or_default();
    while q.front().is_some_and(|t| now.duration_since(*t) >= window) {
        q.pop_front();
    }
    if q.len() >= max {
        return false;
    }
    q.push_back(now);
    true
}

impl ClientLimits {
    pub fn new(config: ClientLimitConfig) -> Self {
        Self {
            config,
            ws_open: Arc::new(DashMap::new()),
            ws_attempts: DashMap::new(),
            tmdb: DashMap::new(),
        }
    }

    pub fn config(&self) -> &ClientLimitConfig {
        &self.config
    }

    /// Admit a `/ws` connection attempt: counts the attempt against the
    /// per-minute cap, then reserves a concurrent-connection slot held by the
    /// returned guard for the life of the connection.
    pub fn try_open_ws(&self, key: &ClientKey) -> Result<WsGuard, LimitExceeded> {
        let now = Instant::now();
        if !hit(
            &self.ws_attempts,
            key.addr,
            self.config.max_ws_attempts_per_window,
            self.config.window,
            now,
        ) {
            return Err(LimitExceeded::WsAttempts);
        }
        let mut open = self.ws_open.entry(key.addr).or_insert(0);
        if *open >= self.config.max_ws_per_client {
            return Err(LimitExceeded::WsConcurrent);
        }
        *open += 1;
        Ok(WsGuard {
            addr: key.addr,
            open: self.ws_open.clone(),
        })
    }

    /// Count a TMDb proxy request against the client's per-minute cap.
    pub fn try_tmdb(&self, key: &ClientKey) -> Result<(), LimitExceeded> {
        if hit(
            &self.tmdb,
            key.addr,
            self.config.max_tmdb_per_window,
            self.config.window,
            Instant::now(),
        ) {
            Ok(())
        } else {
            Err(LimitExceeded::Tmdb)
        }
    }

    /// Concurrent `/ws` connections currently held by `key`.
    pub fn open_ws(&self, key: &ClientKey) -> usize {
        self.ws_open.get(&key.addr).map(|c| *c).unwrap_or(0)
    }

    /// Drop expired timestamps and empty buckets so the maps stay bounded.
    pub fn prune(&self) {
        let now = Instant::now();
        let window = self.config.window;
        for map in [&self.ws_attempts, &self.tmdb] {
            map.retain(|_, q| {
                while q.front().is_some_and(|t| now.duration_since(*t) >= window) {
                    q.pop_front();
                }
                !q.is_empty()
            });
        }
    }
}

/// A held concurrent `/ws` slot; released when dropped.
pub struct WsGuard {
    addr: IpAddr,
    open: Arc<DashMap<IpAddr, usize>>,
}

impl Drop for WsGuard {
    fn drop(&mut self) {
        self.open.remove_if_mut(&self.addr, |_, count| {
            *count = count.saturating_sub(1);
            *count == 0
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.append(*k, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    fn peer(s: &str) -> Option<SocketAddr> {
        Some(s.parse().unwrap())
    }

    #[test]
    fn forged_xff_from_non_loopback_peer_is_ignored() {
        let k = ClientKey::derive(
            peer("203.0.113.9:5000"),
            &headers(&[("x-forwarded-for", "198.51.100.1")]),
        );
        assert_eq!(k.addr, "203.0.113.9".parse::<IpAddr>().unwrap());
        assert!(!k.forwarded);
    }

    #[test]
    fn loopback_peer_uses_last_xff_entry() {
        let k = ClientKey::derive(
            peer("127.0.0.1:5000"),
            &headers(&[
                ("x-forwarded-for", "10.0.0.1, 10.0.0.2"),
                ("x-forwarded-for", "1.1.1.1, 198.51.100.7"),
            ]),
        );
        assert_eq!(k.addr, "198.51.100.7".parse::<IpAddr>().unwrap());
        assert!(k.forwarded);
    }

    #[test]
    fn mapped_and_v6_loopback_peers_are_trusted() {
        for p in ["[::1]:1", "[::ffff:127.0.0.1]:1"] {
            let k = ClientKey::derive(peer(p), &headers(&[("x-forwarded-for", "198.51.100.7")]));
            assert!(k.forwarded, "{p}");
        }
    }

    #[test]
    fn unparsable_xff_falls_back_to_peer() {
        let k = ClientKey::derive(
            peer("127.0.0.1:5000"),
            &headers(&[("x-forwarded-for", "not-an-ip")]),
        );
        assert_eq!(k.addr, "127.0.0.1".parse::<IpAddr>().unwrap());
        assert!(!k.forwarded);
    }

    #[test]
    fn xff_with_port_and_v6_prefix() {
        let k = ClientKey::derive(
            peer("127.0.0.1:1"),
            &headers(&[("x-forwarded-for", "[2001:db8:1:2:aaaa::1]:443")]),
        );
        assert_eq!(k.addr, "2001:db8:1:2::".parse::<IpAddr>().unwrap());
        assert_eq!(k.to_string(), "2001:db8:1:2::/64");
        let k = ClientKey::derive(
            peer("127.0.0.1:1"),
            &headers(&[("x-forwarded-for", "198.51.100.7:8080")]),
        );
        assert_eq!(k.addr, "198.51.100.7".parse::<IpAddr>().unwrap());
    }

    #[test]
    fn funnel_marker_is_recorded_but_does_not_change_key() {
        let plain = ClientKey::derive(peer("203.0.113.9:1"), &HeaderMap::new());
        let marked = ClientKey::derive(
            peer("203.0.113.9:1"),
            &headers(&[("tailscale-funnel-request", "?1")]),
        );
        assert!(marked.funnel);
        assert_eq!(plain.addr, marked.addr);
    }

    #[test]
    fn missing_peer_never_trusts_xff() {
        let k = ClientKey::derive(None, &headers(&[("x-forwarded-for", "198.51.100.7")]));
        assert_eq!(k.addr, IpAddr::V4(Ipv4Addr::UNSPECIFIED));
    }

    fn cfg(ws: usize, attempts: usize, tmdb: usize) -> ClientLimits {
        ClientLimits::new(ClientLimitConfig {
            max_ws_per_client: ws,
            max_ws_attempts_per_window: attempts,
            max_tmdb_per_window: tmdb,
            window: Duration::from_secs(60),
        })
    }

    fn key(ip: &str) -> ClientKey {
        ClientKey::derive(peer("127.0.0.1:1"), &headers(&[("x-forwarded-for", ip)]))
    }

    #[test]
    fn concurrent_ws_cap_is_per_key_and_released_on_drop() {
        let l = cfg(2, 100, 100);
        let a = key("198.51.100.1");
        let g1 = l.try_open_ws(&a).unwrap();
        let _g2 = l.try_open_ws(&a).unwrap();
        assert_eq!(l.try_open_ws(&a).err(), Some(LimitExceeded::WsConcurrent));
        assert!(l.try_open_ws(&key("198.51.100.2")).is_ok());
        drop(g1);
        assert!(l.try_open_ws(&a).is_ok());
    }

    #[test]
    fn attempt_and_tmdb_windows_are_per_key() {
        let l = cfg(100, 2, 2);
        let a = key("198.51.100.1");
        let b = key("198.51.100.2");
        drop(l.try_open_ws(&a));
        drop(l.try_open_ws(&a));
        assert_eq!(l.try_open_ws(&a).err(), Some(LimitExceeded::WsAttempts));
        assert!(l.try_open_ws(&b).is_ok());
        assert!(l.try_tmdb(&a).is_ok());
        assert!(l.try_tmdb(&a).is_ok());
        assert_eq!(l.try_tmdb(&a), Err(LimitExceeded::Tmdb));
        assert!(l.try_tmdb(&b).is_ok());
    }

    #[test]
    fn prune_drops_expired_buckets() {
        let l = ClientLimits::new(ClientLimitConfig {
            window: Duration::from_millis(1),
            ..ClientLimitConfig::default()
        });
        l.try_tmdb(&key("198.51.100.1")).unwrap();
        std::thread::sleep(Duration::from_millis(5));
        l.prune();
        assert!(l.tmdb.is_empty());
    }
}

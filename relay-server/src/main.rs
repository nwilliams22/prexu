use std::sync::Arc;

use clap::Parser;
use tokio_rustls::TlsAcceptor;
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

use prexu_relay::access::owner_uuid_from_config;
use prexu_relay::bind_policy::{check_bind, BindDecision};
use prexu_relay::credentials::{
    resolve_named_credential, tmdb_api_key_from_process, CREDENTIALS_DIRECTORY_ENV,
};
use prexu_relay::listener::{serve, ListenerLimits, MAX_CONNECTIONS_PER_IP};
use prexu_relay::server_users::{ServerAuth, OWNER_TOKEN_CREDENTIAL, OWNER_TOKEN_ENV};
use prexu_relay::tls::{install_crypto_provider, load_tls_config};
use prexu_relay::{build_router, spawn_cleanup_task, AppState};

#[derive(Parser, Debug)]
#[command(
    name = "prexu-relay",
    about = "WebSocket relay for Prexu Watch Together"
)]
struct Args {
    /// Host address to bind to. Without TLS this must be a loopback address
    /// unless --insecure-behind-proxy is given.
    #[arg(long, default_value = "0.0.0.0")]
    host: String,

    /// Port to listen on
    #[arg(long, default_value_t = 8080)]
    port: u16,

    /// Reachable ws(s)://host[:port]/ws URL advertised in invitations.
    /// Invitations are disabled when omitted.
    #[arg(long)]
    public_url: Option<String>,

    /// Path to TLS certificate PEM file
    #[arg(long)]
    tls_cert: Option<String>,

    /// Path to TLS private key PEM file
    #[arg(long)]
    tls_key: Option<String>,

    /// Allow a plaintext (no TLS) listener on a non-loopback address because
    /// a reverse proxy or tunnel terminates TLS in front of the relay.
    #[arg(long)]
    insecure_behind_proxy: bool,

    /// Operator's plex.tv account uuid (the `uuid` of plex.tv/api/v2/user).
    /// When set the relay is friends-only: it admits this account, its
    /// accepted Plex friends and its Plex Home members, on /ws and /tmdb/*.
    /// Without it any valid Plex account is admitted.
    #[arg(long, env = "PREXU_RELAY_OWNER_PLEX_UUID")]
    owner_plex_uuid: Option<String>,

    /// The operator's Plex server `machineIdentifier`. When set, users that
    /// server is shared with are admitted by their server-scoped token, so
    /// they never send this relay their plex.tv account token. Needs
    /// --owner-plex-uuid and the operator's Plex token in the
    /// `owner_plex_token` credential (or PREXU_RELAY_OWNER_PLEX_TOKEN).
    #[arg(long, env = "PREXU_RELAY_PLEX_SERVER_ID")]
    plex_server_id: Option<String>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    // Cargo tests enable mock authentication through the self dev-dependency.
    // Never let that executable serve real clients, even if a shared target
    // directory overwrites the normal binary after a production build.
    if cfg!(feature = "test-mode") {
        return Err("test-mode relay executable cannot start; build production without test-mode in an isolated target directory".into());
    }

    // Initialize tracing
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    // Before any rustls/reqwest use: aws-lc-rs is the only provider compiled in.
    install_crypto_provider();

    let args = Args::parse();
    let tmdb_api_key = match tmdb_api_key_from_process()? {
        Some((key, source)) => {
            info!("TMDb proxy enabled; key read from {}", source);
            Some(key)
        }
        None => {
            warn!("TMDb proxy disabled: provide the tmdb_api_key credential or TMDB_API_KEY");
            None
        }
    };
    let owner = owner_uuid_from_config(args.owner_plex_uuid.as_deref())?;
    let mut state = AppState::new()
        .with_tmdb_api_key(tmdb_api_key)
        .with_owner_plex_uuid(owner.as_deref())?;
    if state.owner_plex_uuid.is_some() {
        info!("Access: friends-only (operator account, its Plex friends and Plex Home)");
    } else {
        warn!("Access: open to any valid Plex account; set --owner-plex-uuid (PREXU_RELAY_OWNER_PLEX_UUID) to admit only the operator's Plex friends");
    }
    if let Some(server_id) = args
        .plex_server_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if state.owner_plex_uuid.is_none() {
            return Err(
                "--plex-server-id needs --owner-plex-uuid (PREXU_RELAY_OWNER_PLEX_UUID)".into(),
            );
        }
        let dir = std::env::var_os(CREDENTIALS_DIRECTORY_ENV);
        let Some((token, source)) = resolve_named_credential(
            dir.as_deref().map(std::path::Path::new),
            OWNER_TOKEN_CREDENTIAL,
            std::env::var(OWNER_TOKEN_ENV).ok(),
        )?
        else {
            return Err(format!("--plex-server-id needs the operator's Plex token: provide the {OWNER_TOKEN_CREDENTIAL} credential or {OWNER_TOKEN_ENV}").into());
        };
        state = state.with_server_auth(ServerAuth::new(server_id, &token, "https://plex.tv")?);
        info!(
            "Access: users of Plex server {} admitted by server token; operator token read from {}",
            server_id, source
        );
    }
    if let Some(url) = &args.public_url {
        state = state.with_public_url(url)?;
    } else {
        warn!("Invitations disabled: configure --public-url to advertise a trusted relay endpoint");
    }
    let state = Arc::new(state);

    // Start background cleanup task
    spawn_cleanup_task(state.clone());

    let app = build_router(state);
    let addr = format!("{}:{}", args.host, args.port);

    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .map_err(|e| format!("Failed to bind to {}: {}", addr, e))?;

    let tls = args.tls_cert.is_some() && args.tls_key.is_some();
    let local_ip = listener.local_addr()?.ip();
    if check_bind(local_ip, tls, args.insecure_behind_proxy)? == BindDecision::PlaintextBehindProxy
    {
        warn!(
            "Serving plaintext on non-loopback {} (--insecure-behind-proxy); TLS must be terminated in front of this relay",
            local_ip
        );
    }

    // Behind a proxy every client shares the proxy's address, so only the
    // global cap applies at the TCP layer there. A loopback listener sits
    // behind a local proxy/tunnel (or serves only local processes); its
    // per-client caps come from X-Forwarded-For in `client_limits` instead.
    let limits = ListenerLimits {
        max_connections_per_ip: if args.insecure_behind_proxy || local_ip.is_loopback() {
            None
        } else {
            Some(MAX_CONNECTIONS_PER_IP)
        },
        ..ListenerLimits::default()
    };

    let acceptor = match (&args.tls_cert, &args.tls_key) {
        (Some(cert), Some(key)) => {
            info!("Prexu Relay Server (TLS) starting on {}", addr);
            Some(TlsAcceptor::from(load_tls_config(cert, key)?))
        }
        (None, None) => {
            info!("Prexu Relay Server starting on {}", addr);
            None
        }
        _ => {
            return Err("Both --tls-cert and --tls-key must be provided together".into());
        }
    };
    info!(
        "Listener limits: TLS handshake {:?}, header read {:?}, {} connections, {:?} per IP before auth",
        limits.tls_handshake_timeout,
        limits.header_read_timeout,
        limits.max_connections,
        limits.max_connections_per_ip
    );
    serve(listener, app, acceptor, limits).await;

    Ok(())
}

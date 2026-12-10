use std::sync::Arc;

use clap::Parser;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as HyperBuilder;
use tokio_rustls::TlsAcceptor;
use tracing::{info, warn};
use tracing_subscriber::EnvFilter;

use prexu_relay::bind_policy::{check_bind, BindDecision};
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
    let mut state = AppState::new();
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

    match (&args.tls_cert, &args.tls_key) {
        (Some(cert), Some(key)) => {
            let tls_config = load_tls_config(cert, key)?;
            let tls_acceptor = TlsAcceptor::from(tls_config);

            info!("Prexu Relay Server (TLS) starting on {}", addr);

            loop {
                let (tcp_stream, remote_addr) = match listener.accept().await {
                    Ok(conn) => conn,
                    Err(e) => {
                        warn!("Failed to accept TCP connection: {}", e);
                        continue;
                    }
                };

                let tls_acceptor = tls_acceptor.clone();
                let app = app.clone();

                tokio::spawn(async move {
                    let tls_stream = match tls_acceptor.accept(tcp_stream).await {
                        Ok(s) => s,
                        Err(e) => {
                            warn!(addr = %remote_addr, "TLS handshake failed: {}", e);
                            return;
                        }
                    };

                    let io = TokioIo::new(tls_stream);
                    let hyper_service = hyper::service::service_fn(move |req| {
                        let mut tower_svc = app.clone();
                        async move { tower::Service::call(&mut tower_svc, req).await }
                    });

                    if let Err(e) = HyperBuilder::new(TokioExecutor::new())
                        .serve_connection_with_upgrades(io, hyper_service)
                        .await
                    {
                        warn!(addr = %remote_addr, "Connection error: {}", e);
                    }
                });
            }
        }
        (None, None) => {
            info!("Prexu Relay Server starting on {}", addr);

            axum::serve(listener, app)
                .await
                .map_err(|e| format!("Server error: {}", e))?;
        }
        _ => {
            return Err("Both --tls-cert and --tls-key must be provided together".into());
        }
    }

    Ok(())
}

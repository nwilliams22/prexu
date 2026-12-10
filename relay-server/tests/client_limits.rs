//! Per-client limits over the real listener: `X-Forwarded-For` is trusted only
//! from a loopback peer, and each forwarded address gets its own buckets.
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::ConnectInfo;
use axum::http::Request;
use prexu_relay::client_limits::ClientLimitConfig;
use prexu_relay::listener::{serve, ListenerLimits};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

fn config(ws: usize, attempts: usize, tmdb: usize) -> ClientLimitConfig {
    ClientLimitConfig {
        max_ws_per_client: ws,
        max_ws_attempts_per_window: attempts,
        max_tmdb_per_window: tmdb,
        window: Duration::from_secs(60),
    }
}

/// Serve the relay through the production listener. When `fake_peer` is set,
/// the TCP peer seen by handlers is replaced with that address, standing in
/// for a remote (non-loopback) client.
async fn start(cfg: ClientLimitConfig, fake_peer: Option<SocketAddr>) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let state = Arc::new(prexu_relay::AppState::new().with_client_limits(cfg));
    let mut app = prexu_relay::build_router(state);
    if let Some(peer) = fake_peer {
        app = app.layer(axum::middleware::map_request(
            move |mut req: Request<axum::body::Body>| async move {
                req.extensions_mut().insert(ConnectInfo(peer));
                req
            },
        ));
    }
    let limits = ListenerLimits {
        max_connections_per_ip: None,
        ..ListenerLimits::default()
    };
    tokio::spawn(serve(listener, app, None, limits));
    addr
}

/// Open `/ws` with an optional `X-Forwarded-For`; returns the HTTP status of
/// a refused upgrade, or `None` when the upgrade succeeded (socket kept).
async fn ws_open(addr: SocketAddr, xff: Option<&str>, keep: &mut Vec<Ws>) -> Option<u16> {
    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    if let Some(xff) = xff {
        req.headers_mut()
            .insert("x-forwarded-for", xff.parse().unwrap());
    }
    req.headers_mut()
        .insert("tailscale-funnel-request", "?1".parse().unwrap());
    match tokio_tungstenite::connect_async(req).await {
        Ok((ws, _)) => {
            keep.push(ws);
            None
        }
        Err(WsError::Http(resp)) => Some(resp.status().as_u16()),
        Err(e) => panic!("unexpected ws error: {e}"),
    }
}

async fn tmdb_status(addr: SocketAddr, xff: &str) -> u16 {
    reqwest::Client::new()
        .get(format!("http://{addr}/tmdb/search/movie?query=x"))
        .header("x-forwarded-for", xff)
        .send()
        .await
        .unwrap()
        .status()
        .as_u16()
}

#[tokio::test]
async fn loopback_peer_two_xff_values_get_separate_ws_buckets() {
    let addr = start(config(1, 100, 100), None).await;
    let mut keep = Vec::new();
    assert_eq!(ws_open(addr, Some("198.51.100.1"), &mut keep).await, None);
    assert_eq!(
        ws_open(addr, Some("198.51.100.1"), &mut keep).await,
        Some(429),
        "second concurrent socket for the same forwarded client must be refused"
    );
    assert_eq!(
        ws_open(addr, Some("10.9.9.9, 198.51.100.2"), &mut keep).await,
        None,
        "a different forwarded client has its own bucket"
    );
    // Closing the first socket frees its slot.
    keep.remove(0);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(ws_open(addr, Some("198.51.100.1"), &mut keep).await, None);
}

#[tokio::test]
async fn forged_xff_from_non_loopback_peer_is_ignored() {
    let remote: SocketAddr = "203.0.113.9:40000".parse().unwrap();
    let addr = start(config(1, 100, 100), Some(remote)).await;
    let mut keep = Vec::new();
    assert_eq!(ws_open(addr, Some("198.51.100.1"), &mut keep).await, None);
    // A different forged XFF does not buy a new bucket: the peer is the key.
    assert_eq!(
        ws_open(addr, Some("198.51.100.2"), &mut keep).await,
        Some(429)
    );
    assert_eq!(ws_open(addr, None, &mut keep).await, Some(429));
}

#[tokio::test]
async fn ws_attempts_per_minute_are_per_forwarded_client() {
    let addr = start(config(100, 2, 100), None).await;
    let mut keep = Vec::new();
    assert_eq!(ws_open(addr, Some("198.51.100.1"), &mut keep).await, None);
    keep.clear();
    assert_eq!(ws_open(addr, Some("198.51.100.1"), &mut keep).await, None);
    keep.clear();
    assert_eq!(
        ws_open(addr, Some("198.51.100.1"), &mut keep).await,
        Some(429),
        "third attempt in the window must be refused even with no socket open"
    );
    assert_eq!(ws_open(addr, Some("198.51.100.2"), &mut keep).await, None);
}

#[tokio::test]
async fn tmdb_requests_are_limited_per_forwarded_client() {
    let addr = start(config(100, 100, 2), None).await;
    for _ in 0..2 {
        assert_ne!(tmdb_status(addr, "198.51.100.1").await, 429);
    }
    assert_eq!(tmdb_status(addr, "198.51.100.1").await, 429);
    assert_ne!(tmdb_status(addr, "198.51.100.2").await, 429);
}

#[tokio::test]
async fn tmdb_forged_xff_from_non_loopback_peer_is_ignored() {
    let remote: SocketAddr = "203.0.113.9:40000".parse().unwrap();
    let addr = start(config(100, 100, 1), Some(remote)).await;
    assert_ne!(tmdb_status(addr, "198.51.100.1").await, 429);
    assert_eq!(tmdb_status(addr, "198.51.100.2").await, 429);
}

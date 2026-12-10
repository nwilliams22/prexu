//! Slow-loris protection on the relay listener: stalled clients are closed
//! within 15 s with the production limits, and pre-auth connection caps hold.
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use prexu_relay::listener::{serve, ListenerLimits};
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::{TlsAcceptor, TlsConnector};
use tokio_tungstenite::tungstenite::Message;

/// Acceptance bound from the security report: a stalled client must be gone
/// within 15 s.
const CLOSE_BOUND: Duration = Duration::from_secs(15);

async fn start(tls: Option<TlsAcceptor>, limits: ListenerLimits) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let state = Arc::new(prexu_relay::AppState::new());
    let app = prexu_relay::build_router(state);
    tokio::spawn(serve(listener, app, tls, limits));
    addr
}

fn tls_pair() -> (TlsAcceptor, TlsConnector) {
    prexu_relay::tls::install_crypto_provider();
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let der: CertificateDer<'static> = cert.cert.der().clone();
    let server = prexu_relay::tls::server_config_from_pem(
        cert.cert.pem().as_bytes(),
        cert.signing_key.serialize_pem().as_bytes(),
    )
    .unwrap();
    let mut roots = rustls::RootCertStore::empty();
    roots.add(der).unwrap();
    let client = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    (
        TlsAcceptor::from(server),
        TlsConnector::from(Arc::new(client)),
    )
}

/// Read until the peer closes; returns how long that took. Panics if the
/// server is still holding the connection after `bound`.
async fn time_until_closed<S: AsyncRead + Unpin>(stream: &mut S, bound: Duration) -> Duration {
    let started = Instant::now();
    let mut buf = [0u8; 1024];
    let res = tokio::time::timeout(bound, async {
        loop {
            match stream.read(&mut buf).await {
                Ok(0) | Err(_) => return,
                Ok(_) => continue, // e.g. a 408 response before the close
            }
        }
    })
    .await;
    assert!(
        res.is_ok(),
        "server kept a stalled connection open for more than {bound:?}"
    );
    started.elapsed()
}

/// True if the server has not closed the connection within `wait`.
async fn still_open(stream: &mut TcpStream, wait: Duration) -> bool {
    let mut buf = [0u8; 16];
    tokio::time::timeout(wait, stream.read(&mut buf))
        .await
        .is_err()
}

#[tokio::test]
async fn idle_plain_tcp_is_closed_within_15s() {
    let addr = start(None, ListenerLimits::default()).await;
    let mut tcp = TcpStream::connect(addr).await.unwrap();
    let took = time_until_closed(&mut tcp, CLOSE_BOUND).await;
    assert!(
        took >= Duration::from_secs(5),
        "closed suspiciously early: {took:?}"
    );
}

#[tokio::test]
async fn plain_partial_headers_are_closed_within_15s() {
    let addr = start(None, ListenerLimits::default()).await;
    let mut tcp = TcpStream::connect(addr).await.unwrap();
    tcp.write_all(b"GET /health HTTP/1.1\r\nHost: x\r\n")
        .await
        .unwrap();
    // Keep dribbling header bytes: a per-read timeout would never fire.
    let dribble = async {
        for i in 0..30 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if tcp
                .write_all(format!("X-Slow-{i}: a\r\n").as_bytes())
                .await
                .is_err()
            {
                return;
            }
        }
    };
    let res = tokio::time::timeout(CLOSE_BOUND, dribble).await;
    assert!(res.is_ok(), "dribbling client was not cut off within 15s");
    time_until_closed(&mut tcp, Duration::from_secs(2)).await;
}

#[tokio::test]
async fn idle_tcp_on_tls_listener_is_closed_within_15s() {
    let (acceptor, _) = tls_pair();
    let addr = start(Some(acceptor), ListenerLimits::default()).await;
    let mut tcp = TcpStream::connect(addr).await.unwrap();
    time_until_closed(&mut tcp, CLOSE_BOUND).await;
}

#[tokio::test]
async fn tls_partial_headers_are_closed_within_15s() {
    let (acceptor, connector) = tls_pair();
    let addr = start(Some(acceptor), ListenerLimits::default()).await;
    let tcp = TcpStream::connect(addr).await.unwrap();
    let mut tls = connector
        .connect(ServerName::try_from("localhost").unwrap(), tcp)
        .await
        .expect("handshake completes");
    tls.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\n")
        .await
        .unwrap();
    tls.flush().await.unwrap();
    time_until_closed(&mut tls, CLOSE_BOUND).await;
}

#[tokio::test]
async fn complete_requests_still_served_over_tls() {
    let (acceptor, connector) = tls_pair();
    let addr = start(Some(acceptor), ListenerLimits::default()).await;
    let tcp = TcpStream::connect(addr).await.unwrap();
    let mut tls = connector
        .connect(ServerName::try_from("localhost").unwrap(), tcp)
        .await
        .unwrap();
    tls.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut body = String::new();
    tls.read_to_string(&mut body).await.ok();
    assert!(
        body.starts_with("HTTP/1.1 200"),
        "unexpected response: {body}"
    );
    assert!(body.contains("OK"), "unexpected response: {body}");
}

fn short_limits(global: usize, per_ip: Option<usize>) -> ListenerLimits {
    ListenerLimits {
        max_connections: global,
        max_connections_per_ip: per_ip,
        ..ListenerLimits::default()
    }
}

#[tokio::test]
async fn per_ip_cap_closes_extra_connections_and_frees_on_close() {
    let addr = start(None, short_limits(100, Some(2))).await;
    let mut a = TcpStream::connect(addr).await.unwrap();
    let mut b = TcpStream::connect(addr).await.unwrap();
    let mut c = TcpStream::connect(addr).await.unwrap();
    let took = time_until_closed(&mut c, Duration::from_secs(2)).await;
    assert!(
        took < Duration::from_secs(1),
        "over-cap connection lingered {took:?}"
    );
    assert!(still_open(&mut a, Duration::from_millis(300)).await);
    assert!(still_open(&mut b, Duration::from_millis(300)).await);

    drop(a);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut d = TcpStream::connect(addr).await.unwrap();
    assert!(
        still_open(&mut d, Duration::from_millis(300)).await,
        "slot was not released when a connection closed"
    );
}

#[tokio::test]
async fn global_cap_closes_extra_connections() {
    let addr = start(None, short_limits(3, None)).await;
    let mut held = Vec::new();
    for _ in 0..3 {
        held.push(TcpStream::connect(addr).await.unwrap());
    }
    let mut extra = TcpStream::connect(addr).await.unwrap();
    let took = time_until_closed(&mut extra, Duration::from_secs(2)).await;
    assert!(
        took < Duration::from_secs(1),
        "over-cap connection lingered {took:?}"
    );
    for s in &mut held {
        assert!(still_open(s, Duration::from_millis(200)).await);
    }
}

#[tokio::test]
async fn websocket_holds_slot_until_authenticated() {
    let addr = start(None, short_limits(100, Some(1))).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
        .await
        .unwrap();

    // Upgraded but not authenticated: the slot is still held.
    let mut blocked = TcpStream::connect(addr).await.unwrap();
    time_until_closed(&mut blocked, Duration::from_secs(2)).await;

    // test-mode accepts any token.
    let auth = serde_json::json!({
        "type": "auth", "plex_token": "alice", "plex_username": "alice", "plex_thumb": ""
    });
    ws.send(Message::Text(auth.to_string().into()))
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(Ok(Message::Text(t))) = ws.next().await {
                return serde_json::from_str::<serde_json::Value>(&t).unwrap();
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(reply["type"], "auth_ok", "{reply}");

    // Authenticated: the slot is released and a new connection is admitted.
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut admitted = TcpStream::connect(addr).await.unwrap();
    assert!(still_open(&mut admitted, Duration::from_millis(300)).await);
}

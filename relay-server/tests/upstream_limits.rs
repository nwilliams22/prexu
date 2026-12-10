//! Upstream protection for the relay: outbound HTTP deadlines, cached and
//! per-client-limited plex.tv validation, and a TMDb proxy that is gated on a
//! Plex token, cached, size-capped and that clamps `page`.
//!
//! Built with the `test-mode` feature, so a Plex token is accepted as the
//! username without calling plex.tv; the cache and limits still run.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use prexu_relay::AppState;

/// Test-only TMDb credential for the local stub; same value as integration.rs.
fn set_test_key() {
    std::env::set_var("TMDB_API_KEY", "test-key");
}

/// Serve `state` with peer addresses recorded, like the production listener.
async fn serve(state: AppState) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = prexu_relay::build_router(Arc::new(state));
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .ok();
    });
    addr
}

#[derive(Clone, Copy)]
enum StubMode {
    Json,
    Huge,
    Hang,
}

/// Fake TMDb: records each request line and answers per `mode`.
async fn start_stub(mode: StubMode) -> (SocketAddr, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let recorded = requests.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(serve_stub(stream, mode, recorded.clone()));
        }
    });
    (addr, requests)
}

async fn serve_stub(mut stream: TcpStream, mode: StubMode, requests: Arc<Mutex<Vec<String>>>) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        buf.clear();
        while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => return,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
        }
        let line = String::from_utf8_lossy(&buf)
            .lines()
            .next()
            .unwrap_or_default()
            .to_string();
        requests.lock().unwrap().push(line);
        let body: Vec<u8> = match mode {
            StubMode::Json => br#"{"results":[]}"#.to_vec(),
            // Valid JSON just over the 2 MiB cap.
            StubMode::Huge => {
                let mut b = b"{\"pad\":\"".to_vec();
                b.extend(std::iter::repeat_n(b'x', 3 * 1024 * 1024));
                b.extend_from_slice(b"\"}");
                b
            }
            StubMode::Hang => {
                tokio::time::sleep(Duration::from_secs(60)).await;
                return;
            }
        };
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            body.len()
        );
        if stream.write_all(head.as_bytes()).await.is_err()
            || stream.write_all(&body).await.is_err()
        {
            return;
        }
    }
}

async fn get(addr: SocketAddr, path: &str, token: Option<&str>) -> reqwest::StatusCode {
    let mut req = reqwest::Client::new().get(format!("http://{addr}{path}"));
    if let Some(token) = token {
        req = req.header("X-Plex-Token", token);
    }
    req.send().await.unwrap().status()
}

#[tokio::test]
async fn tmdb_proxy_requires_a_plex_token() {
    set_test_key();
    let (stub, requests) = start_stub(StubMode::Json).await;
    let addr = serve(AppState::with_tmdb_api_base(format!("http://{stub}"))).await;

    for path in [
        "/tmdb/search/movie?query=x",
        "/tmdb/search/tv?query=x",
        "/tmdb/search/person?query=x",
        "/tmdb/find/tt1234567",
        "/tmdb/person/1",
        "/tmdb/person/1/credits",
        "/tmdb/movie/1",
        "/tmdb/tv/1",
    ] {
        assert_eq!(
            get(addr, path, None).await,
            reqwest::StatusCode::UNAUTHORIZED,
            "{path}"
        );
    }
    assert!(requests.lock().unwrap().is_empty(), "nothing reached TMDb");
    assert_eq!(
        get(addr, "/tmdb/movie/1", Some("alice")).await,
        reqwest::StatusCode::OK
    );
}

#[tokio::test]
async fn tmdb_proxy_clamps_page_and_caches_responses() {
    set_test_key();
    let (stub, requests) = start_stub(StubMode::Json).await;
    let addr = serve(AppState::with_tmdb_api_base(format!("http://{stub}"))).await;

    for path in [
        "/tmdb/search/movie?query=dune&page=0",
        "/tmdb/search/movie?query=dune&page=4294967295",
        // Repeats, including from another user, are served from cache.
        "/tmdb/search/movie?query=dune&page=1",
        "/tmdb/search/movie?query=dune&page=500",
    ] {
        assert_eq!(
            get(addr, path, Some("alice")).await,
            reqwest::StatusCode::OK
        );
    }
    assert_eq!(
        get(addr, "/tmdb/search/movie?query=dune&page=1", Some("bob")).await,
        reqwest::StatusCode::OK
    );

    let seen = requests.lock().unwrap().clone();
    assert_eq!(
        seen.len(),
        2,
        "two distinct upstream URLs, rest cached: {seen:?}"
    );
    assert!(seen[0].contains("page=1&"), "{}", seen[0]);
    assert!(seen[1].contains("page=500&"), "{}", seen[1]);

    // Oversized search text never goes upstream.
    let long = "a".repeat(201);
    assert_eq!(
        get(
            addr,
            &format!("/tmdb/search/tv?query={long}"),
            Some("alice")
        )
        .await,
        reqwest::StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn tmdb_proxy_refuses_oversized_upstream_body() {
    set_test_key();
    let (stub, _) = start_stub(StubMode::Huge).await;
    let addr = serve(AppState::with_tmdb_api_base(format!("http://{stub}"))).await;
    assert_eq!(
        get(addr, "/tmdb/movie/1", Some("alice")).await,
        reqwest::StatusCode::BAD_GATEWAY
    );
}

#[tokio::test]
async fn upstream_calls_time_out() {
    set_test_key();
    let (stub, requests) = start_stub(StubMode::Hang).await;
    let addr = serve(
        AppState::with_tmdb_api_base(format!("http://{stub}"))
            .with_upstream_timeout(Duration::from_millis(300)),
    )
    .await;

    let started = Instant::now();
    let status = tokio::time::timeout(
        Duration::from_secs(5),
        get(addr, "/tmdb/movie/1", Some("alice")),
    )
    .await
    .expect("relay must answer before the hung upstream does");
    assert_eq!(status, reqwest::StatusCode::BAD_GATEWAY);
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(
        requests.lock().unwrap().len(),
        1,
        "request did reach the stub"
    );
}

#[test]
fn production_http_client_has_a_deadline() {
    assert_eq!(
        prexu_relay::state::UPSTREAM_TIMEOUT,
        Duration::from_secs(10)
    );
}

async fn ws_auth(addr: SocketAddr, token: &str) -> serde_json::Value {
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws")).await.unwrap();
    let auth = serde_json::json!({"type": "auth", "plex_token": token});
    ws.send(Message::Text(auth.to_string().into()))
        .await
        .unwrap();
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("auth reply")
            .expect("socket open")
            .unwrap();
        if let Message::Text(text) = msg {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

#[tokio::test]
async fn plex_validation_is_cached_and_limited_per_client() {
    let addr = serve(AppState::new().with_plex_auth_limit(2)).await;

    assert_eq!(ws_auth(addr, "u1").await["type"], "auth_ok");
    assert_eq!(ws_auth(addr, "u2").await["type"], "auth_ok");
    let refused = ws_auth(addr, "u3").await;
    assert_eq!(refused["type"], "auth_error", "{refused}");
    assert!(
        refused["reason"].as_str().unwrap().contains("Too many"),
        "{refused}"
    );
    // A token validated earlier is served from cache, so it is not limited.
    assert_eq!(ws_auth(addr, "u1").await["type"], "auth_ok");

    // The TMDb gate shares the same validation path and limit.
    assert_eq!(
        get(addr, "/tmdb/movie/1", Some("u4")).await,
        reqwest::StatusCode::TOO_MANY_REQUESTS
    );
}

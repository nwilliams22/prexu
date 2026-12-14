//! Library-scoped admission against a stub plex.tv: a user the operator's
//! Plex server is shared with signs in with the server-scoped token plex.tv
//! issued them for that server — never their plex.tv account token — and
//! may invite and be invited by other users of the library.
//!
//! Like the real plex.tv, the stub refuses server tokens on its account APIs,
//! and only the operator token can read `shared_servers`.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

use prexu_relay::access::NOT_AUTHORIZED;
use prexu_relay::plex_auth::PlexEndpoints;
use prexu_relay::server_users::ServerAuth;
use prexu_relay::AppState;

type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

const OWNER_UUID: &str = "aa00000000000001";
const MACHINE_ID: &str = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c";

struct Plex {
    /// (server token, username, userID, accepted) rows of `shared_servers`.
    shared: Mutex<Vec<(&'static str, &'static str, &'static str, bool)>>,
    shared_calls: AtomicUsize,
    /// Server tokens that reached an account API (must stay 0).
    server_token_on_account_api: AtomicUsize,
    down: AtomicBool,
}

type Shared = Arc<Plex>;

fn token(headers: &HeaderMap) -> String {
    headers
        .get("x-plex-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

async fn user(State(plex): State<Shared>, headers: HeaderMap) -> Response {
    let t = token(&headers);
    if t.starts_with("srv-") {
        plex.server_token_on_account_api
            .fetch_add(1, Ordering::SeqCst);
    }
    match t.as_str() {
        "owner-token" => {
            Json(json!({"uuid": OWNER_UUID, "username": "owner", "thumb": ""})).into_response()
        }
        _ => StatusCode::UNAUTHORIZED.into_response(),
    }
}

async fn home(headers: HeaderMap) -> Response {
    if token(&headers) == "owner-token" {
        Json(json!({"users": [{"uuid": OWNER_UUID, "username": "owner", "title": "owner"}]}))
            .into_response()
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

async fn community(headers: HeaderMap) -> Response {
    if token(&headers) == "owner-token" {
        // The owner has no plex.tv friends at all: every library user below
        // is admitted and invitable only through the library.
        Json(json!({"data": {"allFriendsV2": []}})).into_response()
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

async fn shared_servers(
    State(plex): State<Shared>,
    Path(mid): Path<String>,
    headers: HeaderMap,
) -> Response {
    plex.shared_calls.fetch_add(1, Ordering::SeqCst);
    if plex.down.load(Ordering::SeqCst) {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    if token(&headers) != "owner-token" || mid != MACHINE_ID {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let rows: String = plex
        .shared
        .lock()
        .unwrap()
        .iter()
        .map(|(t, name, id, accepted)| {
            let at = if *accepted { "1795581698" } else { "" };
            format!(r#"<SharedServer id="9" username="{name}" email="x@example.invalid" userID="{id}" accessToken="{t}" acceptedAt="{at}"><Section key="1" shared="1"/></SharedServer>"#)
        })
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?><MediaContainer size="1">{rows}</MediaContainer>"#
    )
    .into_response()
}

async fn users(headers: HeaderMap) -> Response {
    if token(&headers) != "owner-token" {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    r#"<MediaContainer><User id="11" username="friend" thumb="https://plex.tv/users/bb00000000000002/avatar?c=1"/></MediaContainer>"#.into_response()
}

async fn start_plex() -> (Shared, String) {
    let plex = Arc::new(Plex {
        shared: Mutex::new(vec![
            ("srv-friend", "friend", "11", true),
            ("srv-second", "second", "12", true),
            ("srv-pending", "pending", "13", false),
        ]),
        shared_calls: AtomicUsize::new(0),
        server_token_on_account_api: AtomicUsize::new(0),
        down: AtomicBool::new(false),
    });
    let app = Router::new()
        .route("/api/v2/user", get(user))
        .route("/api/v2/home/users", get(home))
        .route("/community", post(community))
        .route("/api/servers/{mid}/shared_servers", get(shared_servers))
        .route("/api/users", get(users))
        .with_state(plex.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.ok() });
    (plex, format!("http://{addr}"))
}

async fn start_relay(base: &str, ttl: Duration) -> SocketAddr {
    let state = AppState::new()
        .with_plex_endpoints(PlexEndpoints::at(base))
        .with_owner_plex_uuid(Some(OWNER_UUID))
        .unwrap()
        .with_public_url("wss://relay.test/ws")
        .unwrap()
        .with_server_auth(
            ServerAuth::new(MACHINE_ID, "owner-token", base)
                .unwrap()
                .with_ttl(ttl),
        );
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

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("reply within 5s")
            .expect("socket open")
            .unwrap();
        if let Message::Text(text) = msg {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

async fn recv_type(ws: &mut Ws, kind: &str) -> Value {
    loop {
        let msg = recv(ws).await;
        if msg["type"] == kind {
            return msg;
        }
    }
}

async fn send(ws: &mut Ws, value: Value) {
    ws.send(Message::Text(value.to_string().into()))
        .await
        .unwrap();
}

async fn ws_auth(addr: SocketAddr, token: &str) -> (Ws, Value) {
    let (mut ws, _) = connect_async(format!("ws://{addr}/ws")).await.unwrap();
    send(&mut ws, json!({"type": "auth", "plex_token": token})).await;
    let reply = recv(&mut ws).await;
    (ws, reply)
}

async fn serves(addr: SocketAddr, query: &str) -> Value {
    reqwest::get(format!("http://{addr}/server-auth{query}"))
        .await
        .unwrap()
        .json()
        .await
        .unwrap()
}

#[tokio::test]
async fn library_users_sign_in_with_server_tokens_and_strangers_do_not() {
    let (plex, base) = start_plex().await;
    let addr = start_relay(&base, Duration::from_secs(60)).await;

    let (_ws, reply) = ws_auth(addr, "srv-friend").await;
    assert_eq!(reply, json!({"type": "auth_ok", "plex_username": "friend"}));
    // The owner still signs in with the account token (equal to its server token).
    let (_owner, reply) = ws_auth(addr, "owner-token").await;
    assert_eq!(reply["type"], "auth_ok", "{reply}");

    let refused = json!({"type": "auth_error", "reason": NOT_AUTHORIZED});
    for t in ["srv-pending", "srv-unknown", "friend"] {
        let (_ws, reply) = ws_auth(addr, t).await;
        assert_eq!(reply, refused, "{t}");
    }
    // The library directory was fetched once and reused.
    assert_eq!(plex.shared_calls.load(Ordering::SeqCst), 1);
    // Unknown server tokens fall through to plex.tv, which refuses them; no
    // known server token was ever sent to an account API.
    assert_eq!(plex.server_token_on_account_api.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn server_auth_probe_answers_only_for_this_server() {
    let (_plex, base) = start_plex().await;
    let addr = start_relay(&base, Duration::from_secs(60)).await;
    assert_eq!(
        serves(addr, &format!("?machine_id={MACHINE_ID}")).await,
        json!({"server_token_auth": true})
    );
    for q in [
        "?machine_id=someone-elses-server-id",
        "?machine_id=x",
        "",
        "?machine_id=../../etc",
    ] {
        assert_eq!(
            serves(addr, q).await,
            json!({"server_token_auth": false}),
            "{q}"
        );
    }
}

#[tokio::test]
async fn library_users_invite_each_other_and_the_owner_invites_them() {
    let (_plex, base) = start_plex().await;
    let addr = start_relay(&base, Duration::from_secs(60)).await;
    let (mut host, _) = ws_auth(addr, "srv-friend").await;
    let (mut second, _) = ws_auth(addr, "srv-second").await;
    let (mut owner, _) = ws_auth(addr, "owner-token").await;
    // The owner has no plex.tv friends here; library users are invitable anyway.
    send(
        &mut owner,
        json!({"type": "create_session", "protocol_version": 2, "session_id": "s-lib-2",
        "media_title": "M", "media_rating_key": "1", "media_type": "movie"}),
    )
    .await;
    recv_type(&mut owner, "session_created").await;
    send(
        &mut owner,
        json!({"type": "invite", "target_username": "friend", "session_id": "s-lib-2"}),
    )
    .await;
    assert_eq!(
        recv_type(&mut host, "invite_received").await["session_id"],
        "s-lib-2"
    );
    send(
        &mut host,
        json!({"type": "create_session", "protocol_version": 2, "session_id": "s-lib-1",
        "media_title": "M", "media_rating_key": "1", "media_type": "movie"}),
    )
    .await;
    recv_type(&mut host, "session_created").await;
    send(
        &mut host,
        json!({"type": "invite", "target_username": "second", "session_id": "s-lib-1"}),
    )
    .await;
    assert_eq!(
        recv_type(&mut second, "invite_received").await["session_id"],
        "s-lib-1"
    );
    send(
        &mut host,
        json!({"type": "invite", "target_username": "stranger", "session_id": "s-lib-1"}),
    )
    .await;
    let err = recv_type(&mut host, "session_error").await;
    assert_eq!(
        err["reason"],
        "You can only invite people on your Plex friends list"
    );
}

#[tokio::test]
async fn unsharing_takes_effect_and_a_plex_tv_outage_keeps_the_last_directory() {
    let (plex, base) = start_plex().await;
    let addr = start_relay(&base, Duration::from_millis(200)).await;
    assert_eq!(ws_auth(addr, "srv-second").await.1["type"], "auth_ok");

    // plex.tv fails: the last good directory still admits library users.
    plex.down.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(ws_auth(addr, "srv-second").await.1["type"], "auth_ok");

    // Back up, and the owner has unshared the library with "second".
    plex.down.store(false, Ordering::SeqCst);
    plex.shared.lock().unwrap().retain(|row| row.1 != "second");
    tokio::time::sleep(Duration::from_secs(11)).await; // past the retry back-off
    let reply = ws_auth(addr, "srv-second").await.1;
    assert_eq!(
        reply,
        json!({"type": "auth_error", "reason": NOT_AUTHORIZED})
    );
    assert_eq!(ws_auth(addr, "srv-friend").await.1["type"], "auth_ok");
}

//! Friends-only relay against a stub plex.tv: who gets in on `/ws` and
//! `/tmdb/*`, that every refusal looks identical, that results are cached for
//! the TTL and that unfriending takes effect, including on an open socket,
//! and that a host may invite only their own Plex friends.
//!
//! The stub serves the three lookups the relay makes with the caller's own
//! token: `/api/v2/user`, `/api/v2/home/users` and the community GraphQL
//! `allFriendsV2` query (at `/community`).

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::State;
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
use prexu_relay::AppState;

type Ws = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

const OWNER: &str = "aa00000000000001";
const FRIEND: &str = "bb00000000000002";
const STRANGER: &str = "cc00000000000003";
const MANAGED: &str = "dd00000000000004";

#[derive(Clone)]
struct Account {
    username: &'static str,
    uuid: &'static str,
    home: Vec<(&'static str, &'static str)>,
}

#[derive(Default)]
struct Plex {
    accounts: HashMap<&'static str, Account>,
    /// uuid -> accepted friends' uuids (kept symmetric by `befriend`).
    friends: Mutex<HashMap<&'static str, Vec<&'static str>>>,
    calls: AtomicUsize,
    /// When set, the friends API answers 500.
    friends_down: std::sync::atomic::AtomicBool,
}

impl Plex {
    fn username(&self, uuid: &str) -> &'static str {
        self.accounts
            .values()
            .find(|a| a.uuid == uuid)
            .map(|a| a.username)
            .unwrap_or("unknown")
    }
    fn set_friends(&self, a: &'static str, b: &'static str, on: bool) {
        let mut f = self.friends.lock().unwrap();
        for (x, y) in [(a, b), (b, a)] {
            let list = f.entry(x).or_default();
            list.retain(|u| *u != y);
            if on {
                list.push(y);
            }
        }
    }
}

type Shared = Arc<Plex>;

fn account<'a>(plex: &'a Plex, headers: &HeaderMap) -> Option<&'a Account> {
    let token = headers.get("x-plex-token")?.to_str().ok()?;
    plex.accounts.get(token)
}

async fn user(State(plex): State<Shared>, headers: HeaderMap) -> Response {
    plex.calls.fetch_add(1, Ordering::SeqCst);
    match account(&plex, &headers) {
        Some(a) => Json(json!({"id": 1, "uuid": a.uuid, "username": a.username, "thumb": ""}))
            .into_response(),
        None => StatusCode::UNAUTHORIZED.into_response(),
    }
}

async fn home(State(plex): State<Shared>, headers: HeaderMap) -> Response {
    match account(&plex, &headers) {
        Some(a) => {
            let users: Vec<Value> = a
                .home
                .iter()
                // Like plex.tv: a managed user's username is null, not absent.
                .map(|(uuid, name)| {
                    let username = if *uuid == MANAGED {
                        Value::Null
                    } else {
                        json!(name)
                    };
                    json!({"uuid": uuid, "username": username, "title": name})
                })
                .collect();
            Json(json!({"users": users})).into_response()
        }
        None => StatusCode::UNAUTHORIZED.into_response(),
    }
}

async fn community(State(plex): State<Shared>, headers: HeaderMap, body: String) -> Response {
    assert!(body.contains("allFriendsV2"), "unexpected query {body}");
    if plex.friends_down.load(Ordering::SeqCst) {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let Some(a) = account(&plex, &headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let friends = plex
        .friends
        .lock()
        .unwrap()
        .get(a.uuid)
        .cloned()
        .unwrap_or_default();
    let list: Vec<Value> = friends
        .iter()
        .map(|u| json!({"user": {"id": u, "username": plex.username(u)}}))
        .collect();
    Json(json!({"data": {"allFriendsV2": list}})).into_response()
}

async fn start_plex() -> (Shared, String) {
    let mut accounts = HashMap::new();
    let solo = |username, uuid| Account {
        username,
        uuid,
        home: vec![(uuid, username)],
    };
    accounts.insert(
        "owner-token",
        Account {
            username: "owner",
            uuid: OWNER,
            home: vec![(OWNER, "owner"), (MANAGED, "Kid")],
        },
    );
    accounts.insert("friend-token", solo("friend", FRIEND));
    accounts.insert("stranger-token", solo("stranger", STRANGER));
    accounts.insert(
        "managed-token",
        Account {
            username: "Kid",
            uuid: MANAGED,
            home: vec![(OWNER, "owner"), (MANAGED, "Kid")],
        },
    );
    let plex = Arc::new(Plex {
        accounts,
        ..Plex::default()
    });
    plex.set_friends(OWNER, FRIEND, true);
    let app = Router::new()
        .route("/api/v2/user", get(user))
        .route("/api/v2/home/users", get(home))
        .route("/community", post(community))
        .with_state(plex.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.ok() });
    (plex, format!("http://{addr}"))
}

async fn start_relay(state: AppState) -> SocketAddr {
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

fn relay_state(plex_base: &str, owner: Option<&str>) -> AppState {
    AppState::new()
        .with_tmdb_api_key(Some("test-key".into()))
        .with_plex_endpoints(PlexEndpoints::at(plex_base))
        .with_owner_plex_uuid(owner)
        .unwrap()
        .with_public_url("ws://relay.test/ws")
        .unwrap()
}

/// `(status, body)` of `GET /tmdb/status`.
async fn tmdb(addr: SocketAddr, token: Option<&str>) -> (u16, String) {
    let mut req = reqwest::Client::new().get(format!("http://{addr}/tmdb/status"));
    if let Some(token) = token {
        req = req.header("X-Plex-Token", token);
    }
    let resp = req.send().await.unwrap();
    (resp.status().as_u16(), resp.text().await.unwrap())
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

/// Read until a message of `kind` arrives (skipping lobby broadcasts).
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

fn refused(reply: &Value) -> bool {
    reply == &json!({"type": "auth_error", "reason": NOT_AUTHORIZED})
}

#[tokio::test]
async fn friends_only_admits_owner_friend_and_home_refuses_everyone_else() {
    let (_plex, base) = start_plex().await;
    let addr = start_relay(relay_state(&base, Some(OWNER))).await;

    for token in ["owner-token", "friend-token", "managed-token"] {
        let (_ws, reply) = ws_auth(addr, token).await;
        assert_eq!(reply["type"], "auth_ok", "{token}: {reply}");
        assert_eq!(tmdb(addr, Some(token)).await.0, 200, "{token}");
    }

    // A stranger, a bad token and no token at all get byte-identical answers.
    let (_ws, stranger) = ws_auth(addr, "stranger-token").await;
    let (_ws, invalid) = ws_auth(addr, "bogus-token").await;
    assert!(refused(&stranger), "{stranger}");
    assert_eq!(stranger, invalid);

    let expected = (401, NOT_AUTHORIZED.to_string());
    assert_eq!(tmdb(addr, Some("stranger-token")).await, expected);
    assert_eq!(tmdb(addr, Some("bogus-token")).await, expected);
    assert_eq!(tmdb(addr, None).await, expected);
    let resp = reqwest::Client::new()
        .get(format!("http://{addr}/tmdb/movie/1"))
        .header("X-Plex-Token", "stranger-token")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 401);
    assert_eq!(resp.text().await.unwrap(), NOT_AUTHORIZED);
}

#[tokio::test]
async fn open_relay_admits_any_valid_account_but_not_bad_tokens() {
    let (_plex, base) = start_plex().await;
    let addr = start_relay(relay_state(&base, None)).await;
    let (_ws, reply) = ws_auth(addr, "stranger-token").await;
    assert_eq!(reply["type"], "auth_ok", "{reply}");
    let (_ws, reply) = ws_auth(addr, "bogus-token").await;
    assert!(refused(&reply), "{reply}");
    assert_eq!(
        tmdb(addr, Some("bogus-token")).await,
        (401, NOT_AUTHORIZED.to_string())
    );
}

#[tokio::test]
async fn friends_lookup_failure_refuses_newcomers_but_not_the_owner() {
    let (plex, base) = start_plex().await;
    plex.friends_down.store(true, Ordering::SeqCst);
    let addr = start_relay(relay_state(&base, Some(OWNER))).await;
    let (_ws, reply) = ws_auth(addr, "friend-token").await;
    assert!(refused(&reply), "fails closed: {reply}");
    let (_ws, reply) = ws_auth(addr, "owner-token").await;
    assert_eq!(reply["type"], "auth_ok", "{reply}");
    // A failed lookup is not cached: the friend gets in once plex.tv recovers.
    plex.friends_down.store(false, Ordering::SeqCst);
    let (_ws, reply) = ws_auth(addr, "friend-token").await;
    assert_eq!(reply["type"], "auth_ok", "{reply}");
}

#[tokio::test]
async fn lookups_are_cached_for_the_ttl_and_unfriending_takes_effect_after_it() {
    let (plex, base) = start_plex().await;
    let state = relay_state(&base, Some(OWNER))
        .with_access_timing(Duration::from_millis(400), Duration::from_secs(3600));
    let addr = start_relay(state).await;

    assert_eq!(tmdb(addr, Some("friend-token")).await.0, 200);
    let calls = plex.calls.load(Ordering::SeqCst);
    assert_eq!(tmdb(addr, Some("friend-token")).await.0, 200);
    assert_eq!(
        plex.calls.load(Ordering::SeqCst),
        calls,
        "served from cache"
    );

    plex.set_friends(OWNER, FRIEND, false);
    assert_eq!(
        tmdb(addr, Some("friend-token")).await.0,
        200,
        "still cached inside the TTL"
    );
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(
        tmdb(addr, Some("friend-token")).await,
        (401, NOT_AUTHORIZED.to_string())
    );
}

#[tokio::test]
async fn open_socket_is_closed_after_unfriending() {
    let (plex, base) = start_plex().await;
    let state = relay_state(&base, Some(OWNER))
        .with_access_timing(Duration::from_millis(200), Duration::from_millis(300));
    let addr = start_relay(state).await;
    let (mut ws, reply) = ws_auth(addr, "friend-token").await;
    assert_eq!(reply["type"], "auth_ok");

    plex.set_friends(OWNER, FRIEND, false);
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match ws.next().await {
                Some(Ok(Message::Text(text))) => {
                    let v: Value = serde_json::from_str(&text).unwrap();
                    if v["type"] == "auth_error" {
                        return v;
                    }
                }
                Some(Ok(_)) => {}
                _ => panic!("closed without auth_error"),
            }
        }
    })
    .await
    .expect("socket re-checked");
    assert!(refused(&closed), "{closed}");
}

#[tokio::test]
async fn host_may_invite_only_their_own_plex_friends() {
    let (plex, base) = start_plex().await;
    // Open relay: the invite rule holds without friends-only mode too.
    let addr = start_relay(relay_state(&base, None)).await;
    let (mut host, reply) = ws_auth(addr, "owner-token").await;
    assert_eq!(reply["type"], "auth_ok");
    send(
        &mut host,
        json!({"type": "create_session", "protocol_version": 2, "session_id": "s-friends-1",
               "media_title": "M", "media_rating_key": "1", "media_type": "movie"}),
    )
    .await;
    recv_type(&mut host, "session_created").await;

    let invite = |target: &str| json!({"type": "invite", "target_username": target, "session_id": "s-friends-1"});
    let (mut friend, _) = ws_auth(addr, "friend-token").await;
    send(&mut host, invite("friend")).await;
    assert_eq!(recv(&mut friend).await["type"], "invite_received");

    // A Plex Home member (managed user) may be invited too.
    send(&mut host, invite("kid")).await;
    loop {
        let state = recv_type(&mut host, "session_state").await;
        let invited = state["participants"].as_array().unwrap();
        if invited.iter().any(|p| p["plex_username"] == "kid") {
            break;
        }
    }

    // A valid Plex account that is not the host's friend is refused, and is
    // never told about the session.
    let (mut stranger, _) = ws_auth(addr, "stranger-token").await;
    send(&mut host, invite("stranger")).await;
    let err = recv_type(&mut host, "session_error").await;
    assert_eq!(
        err["reason"], "You can only invite people on your Plex friends list",
        "{err}"
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(300), stranger.next())
            .await
            .is_err(),
        "stranger received nothing"
    );
    let _ = plex;
}

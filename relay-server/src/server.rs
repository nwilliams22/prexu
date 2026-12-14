use axum::{
    extract::{State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Extension, Router,
};
use tokio::time::{interval, Duration};
use tower_http::cors::CorsLayer;
use tracing::{debug, info, info_span, Instrument};

use crate::client_limits::ClientKey;

use crate::connection::handle_connection;
use crate::listener::PreAuthSlot;
use crate::origin::origin_allowed;
use crate::session::cleanup_expired_invites;
use crate::state::SharedState;
use crate::tmdb_proxy;

/// Build the axum router with WebSocket and health endpoints.
pub fn build_router(state: SharedState) -> Router {
    // Restrict CORS to the Prexu webview origins. WebSocket upgrades are not
    // subject to CORS; `ws_handler` checks the same allowlist itself.
    let cors = CorsLayer::new()
        .allow_origin(crate::origin::allowed_origin_values())
        .allow_methods([axum::http::Method::GET])
        .allow_headers([
            axum::http::header::CONTENT_TYPE,
            axum::http::header::ACCEPT,
            axum::http::HeaderName::from_static(tmdb_proxy::PLEX_TOKEN_HEADER),
        ]);

    Router::new()
        .route("/ws", get(ws_handler))
        .route("/health", get(health_handler))
        .route("/server-auth", get(server_auth_handler))
        // TMDb proxy endpoints
        .route("/tmdb/status", get(tmdb_proxy::tmdb_status))
        .route("/tmdb/search/movie", get(tmdb_proxy::search_movie))
        .route("/tmdb/search/tv", get(tmdb_proxy::search_tv))
        .route("/tmdb/search/person", get(tmdb_proxy::search_person))
        .route(
            "/tmdb/find/{external_id}",
            get(tmdb_proxy::find_by_external_id),
        )
        .route("/tmdb/person/{person_id}", get(tmdb_proxy::person_detail))
        .route(
            "/tmdb/person/{person_id}/credits",
            get(tmdb_proxy::person_credits),
        )
        .route("/tmdb/movie/{movie_id}", get(tmdb_proxy::movie_detail))
        .route("/tmdb/tv/{tv_id}", get(tmdb_proxy::tv_detail))
        .layer(cors)
        .with_state(state)
}

/// Maximum WebSocket message size (64 KB).
const MAX_MESSAGE_SIZE: usize = 64 * 1024;

/// WebSocket upgrade handler.
///
/// When served by [`crate::listener::serve`], the connection's pre-auth slot
/// moves into the WebSocket handler and is released once auth completes.
/// Per-client caps (attempts per minute, concurrent connections) are checked
/// before the upgrade; the concurrent slot is held for the connection's life.
/// Every log line of the connection carries the same client key.
async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    slot: Option<Extension<PreAuthSlot>>,
) -> Response {
    if !origin_allowed(&headers) {
        debug!(client = %client, "[relay:origin] /ws rejected: origin not allowed");
        return (StatusCode::FORBIDDEN, "Origin not allowed").into_response();
    }
    let guard = match state.client_limits.try_open_ws(&client) {
        Ok(guard) => guard,
        Err(limit) => {
            debug!(
                client = %client,
                forwarded = client.forwarded,
                funnel = client.funnel,
                "[relay:limits] /ws rejected: {} exceeded",
                limit
            );
            return (
                StatusCode::TOO_MANY_REQUESTS,
                format!("Too many {limit} from this client"),
            )
                .into_response();
        }
    };
    let slot = slot.and_then(|Extension(s)| s.take());
    let span = info_span!(
        "ws",
        client = %client,
        forwarded = client.forwarded,
        funnel = client.funnel
    );
    ws.max_message_size(MAX_MESSAGE_SIZE)
        .on_upgrade(move |socket| {
            async move {
                let _guard = guard;
                handle_connection(socket, state, slot, client).await
            }
            .instrument(span)
        })
        .into_response()
}

/// Health check endpoint.
///
/// Unauthenticated, so it reports liveness only: session and connection
/// counts are logged at debug level instead of being served to anyone.
async fn health_handler(State(state): State<SharedState>) -> impl IntoResponse {
    debug!(
        sessions = state.sessions.len(),
        connections = state.connections.len(),
        "[relay:health] probe"
    );
    "OK"
}

/// `GET /server-auth?machine_id=<id>` → `{"server_token_auth": bool}`.
///
/// Tells a Prexu client whether this relay admits server-scoped tokens for
/// the Plex server it found the relay through. The client sends that token
/// only on `true`; it never learns which server this relay serves unless it
/// already knows the server's id.
async fn server_auth_handler(
    State(state): State<SharedState>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    let serves = query
        .get("machine_id")
        .filter(|id| crate::server_users::valid_machine_id(id))
        .zip(state.server_auth.as_ref())
        .is_some_and(|(id, auth)| auth.serves(id));
    axum::Json(serde_json::json!({ "server_token_auth": serves }))
}

/// Background task to expire invitations and disconnected participant slots.
pub fn spawn_cleanup_task(state: SharedState) {
    tokio::spawn(async move {
        let mut ticker = interval(Duration::from_secs(1));
        loop {
            ticker.tick().await;
            cleanup_expired_invites(&state);
            crate::session::cleanup_disconnected(&state);
            state.client_limits.prune();
        }
    });
    info!("Session and invite cleanup task started (every 1s)");
}

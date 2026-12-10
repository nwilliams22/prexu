use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use tracing::{debug, warn};

use crate::access::NOT_AUTHORIZED;
use crate::client_limits::ClientKey;
use crate::plex_auth::{self, AuthFailure};
use crate::state::SharedState;

/// Request header carrying the caller's Plex token. The proxy spends the
/// operator's TMDb quota, so only signed-in Plex users may use it.
pub const PLEX_TOKEN_HEADER: &str = "x-plex-token";

/// TMDb serves at most 500 pages of search results.
const MAX_PAGE: u32 = 500;
/// Longest search text forwarded upstream.
const MAX_QUERY_LEN: usize = 200;
/// Largest upstream body the proxy will buffer.
pub const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

/// Query params for search endpoints.
#[derive(Deserialize)]
pub struct SearchParams {
    pub query: String,
    #[serde(default = "default_page")]
    pub page: u32,
}

fn default_page() -> u32 {
    1
}

impl SearchParams {
    /// Page clamped to TMDb's valid range, so `page=0` or `page=4294967295`
    /// never reaches upstream.
    fn page(&self) -> u32 {
        self.page.clamp(1, MAX_PAGE)
    }
}

/// Real TMDb API base URL; also the default for `AppState::tmdb_api_base`.
pub(crate) const TMDB_API_BASE: &str = "https://api.themoviedb.org/3";

/// Boxed error response. Boxing keeps the `Result` `Err`-variant small
/// (axum's `Response` is ~128 bytes), satisfying clippy's `result_large_err`.
type ProxyError = Box<Response>;

fn error(status: StatusCode, message: &'static str) -> Response {
    (status, message).into_response()
}

/// Get the configured TMDb API key, or return a 503 error.
fn get_api_key(state: &SharedState) -> Result<String, ProxyError> {
    state.tmdb_api_key.clone().ok_or_else(|| {
        Box::new(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "TMDb API key not configured on relay server",
        ))
    })
}

/// Reject search text that is empty or long enough to be abuse.
fn check_query(query: &str) -> Option<Response> {
    (query.trim().is_empty() || query.len() > MAX_QUERY_LEN).then(|| {
        error(
            StatusCode::BAD_REQUEST,
            "Search query must be 1-200 characters",
        )
    })
}

/// Admit a TMDb proxy caller: per-client limit first (before any plex.tv
/// call, so a rejected client costs nothing upstream), then the Plex token
/// and, on a friends-only relay, friendship (cached, per-client limited).
///
/// Every refusal except rate limiting is the same 401 [`NOT_AUTHORIZED`].
async fn admit(
    state: &SharedState,
    headers: &HeaderMap,
    client: &ClientKey,
) -> Result<(), Response> {
    if let Err(limit) = state.client_limits.try_tmdb(client) {
        debug!(
            client = %client,
            forwarded = client.forwarded,
            funnel = client.funnel,
            "[relay:limits] TMDb request rejected: {} exceeded",
            limit
        );
        return Err((
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "Rate limit exceeded for TMDb proxy ({} requests/minute per client)",
                state.client_limits.config().max_tmdb_per_window
            ),
        )
            .into_response());
    }
    let token = headers
        .get(PLEX_TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    match plex_auth::authenticate(state, token, client).await {
        Ok(_) => Ok(()),
        Err(AuthFailure::Denied(_)) => Err(not_authorized()),
        Err(AuthFailure::RateLimited) => Err(error(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many authentication attempts",
        )),
    }
}

/// The single refusal response for `/tmdb/*`.
fn not_authorized() -> Response {
    error(StatusCode::UNAUTHORIZED, NOT_AUTHORIZED)
}

/// Serve `GET {tmdb_api_base}{path_and_query}` for an admitted Plex user.
///
/// Order: [`admit`] -> response cache -> global upstream ceiling -> TMDb with
/// the shared client's timeout and a body size cap.
async fn proxy(
    state: &SharedState,
    headers: &HeaderMap,
    client: &ClientKey,
    path_and_query: String,
) -> Response {
    if let Err(resp) = admit(state, headers, client).await {
        return resp;
    }

    let url = format!("{}{}", state.tmdb_api_base, path_and_query);
    if let Some(body) = state.tmdb_cache.get(&url) {
        debug!("TMDb proxy served from cache");
        return json_response(body);
    }
    let api_key = match get_api_key(state) {
        Ok(key) => key,
        Err(resp) => return *resp,
    };
    if !state.tmdb_global_limit.check(&()) {
        warn!("TMDb proxy global upstream ceiling reached");
        return error(
            StatusCode::TOO_MANY_REQUESTS,
            "TMDb proxy is busy; try again shortly",
        );
    }
    match fetch_upstream(&state.http, &url, &api_key).await {
        Ok(body) => {
            state.tmdb_cache.insert(url, body.clone());
            json_response(body)
        }
        Err(resp) => *resp,
    }
}

fn json_response(body: Bytes) -> Response {
    ([(header::CONTENT_TYPE, "application/json")], body).into_response()
}

/// Fetch from TMDb, refusing bodies over `MAX_RESPONSE_BYTES` and anything
/// that is not JSON. The shared client's timeout bounds the whole call.
async fn fetch_upstream(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
) -> Result<Bytes, ProxyError> {
    let mut resp = client
        .get(url)
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {}", api_key))
        .send()
        .await
        .map_err(|e| {
            warn!(timeout = e.is_timeout(), "TMDb proxy request failed");
            Box::new(error(StatusCode::BAD_GATEWAY, "Failed to reach TMDb API"))
        })?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        return Err(Box::new(
            (
                StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
                format!("TMDb API returned {}", status),
            )
                .into_response(),
        ));
    }

    let too_large = || {
        warn!("TMDb response exceeded size cap");
        Box::new(error(StatusCode::BAD_GATEWAY, "TMDb response too large"))
    };
    if resp
        .content_length()
        .is_some_and(|len| len > MAX_RESPONSE_BYTES as u64)
    {
        return Err(too_large());
    }
    let mut body = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if body.len() + chunk.len() > MAX_RESPONSE_BYTES {
                    return Err(too_large());
                }
                body.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => {
                warn!(timeout = e.is_timeout(), "TMDb response read failed");
                return Err(Box::new(error(
                    StatusCode::BAD_GATEWAY,
                    "Failed to read TMDb response",
                )));
            }
        }
    }
    if serde_json::from_slice::<serde::de::IgnoredAny>(&body).is_err() {
        warn!("Failed to parse TMDb response");
        return Err(Box::new(error(
            StatusCode::BAD_GATEWAY,
            "Invalid TMDb response",
        )));
    }
    Ok(Bytes::from(body))
}

/// GET /tmdb/search/movie?query=...&page=...
pub async fn search_movie(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Query(params): Query<SearchParams>,
) -> Response {
    if let Some(resp) = check_query(&params.query) {
        return resp;
    }
    let path = format!(
        "/search/movie?query={}&page={}&include_adult=false&language=en-US",
        urlencoding::encode(&params.query),
        params.page(),
    );
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/search/tv?query=...&page=...
pub async fn search_tv(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Query(params): Query<SearchParams>,
) -> Response {
    if let Some(resp) = check_query(&params.query) {
        return resp;
    }
    let path = format!(
        "/search/tv?query={}&page={}&include_adult=false&language=en-US",
        urlencoding::encode(&params.query),
        params.page(),
    );
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/search/person?query=...
pub async fn search_person(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Query(params): Query<SearchParams>,
) -> Response {
    if let Some(resp) = check_query(&params.query) {
        return resp;
    }
    let path = format!(
        "/search/person?query={}&include_adult=false&language=en-US",
        urlencoding::encode(&params.query),
    );
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/find/:id
pub async fn find_by_external_id(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Path(external_id): Path<String>,
) -> Response {
    let digits = external_id
        .strip_prefix("tt")
        .or_else(|| external_id.strip_prefix("nm"));
    if !digits
        .is_some_and(|s| !s.is_empty() && s.len() <= 12 && s.bytes().all(|b| b.is_ascii_digit()))
    {
        warn!("Rejected invalid IMDb identifier");
        return error(
            StatusCode::BAD_REQUEST,
            "Expected an IMDb identifier (tt or nm followed by digits)",
        );
    }
    let path = format!(
        "/find/{}?external_source=imdb_id&language=en-US",
        external_id
    );
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/person/:id
pub async fn person_detail(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Path(person_id): Path<u64>,
) -> Response {
    let path = format!("/person/{}?language=en-US", person_id);
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/person/:id/credits
pub async fn person_credits(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Path(person_id): Path<u64>,
) -> Response {
    let path = format!("/person/{}/combined_credits?language=en-US", person_id);
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/movie/:id
pub async fn movie_detail(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Path(movie_id): Path<u64>,
) -> Response {
    let path = format!(
        "/movie/{}?language=en-US&append_to_response=credits",
        movie_id
    );
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/tv/:id
pub async fn tv_detail(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
    Path(tv_id): Path<u64>,
) -> Response {
    let path = format!("/tv/{}?language=en-US&append_to_response=credits", tv_id);
    proxy(&state, &headers, &client, path).await
}

/// GET /tmdb/status — whether the TMDb key is configured. Gated like every
/// other `/tmdb/*` route, so a stranger learns nothing about the relay.
pub async fn tmdb_status(
    State(state): State<SharedState>,
    client: ClientKey,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = admit(&state, &headers, &client).await {
        return resp;
    }
    if state.tmdb_api_key.is_some() {
        (StatusCode::OK, "TMDb proxy available").into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "TMDb API key not configured",
        )
            .into_response()
    }
}

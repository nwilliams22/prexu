use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use tracing::{debug, warn};

use crate::client_limits::ClientKey;

use crate::state::SharedState;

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

/// Real TMDb API base URL; also the default for `AppState::tmdb_api_base`.
pub(crate) const TMDB_API_BASE: &str = "https://api.themoviedb.org/3";

/// Boxed error response. Boxing keeps the `Result` `Err`-variant small
/// (axum's `Response` is ~128 bytes), satisfying clippy's `result_large_err`.
type ProxyError = Box<Response>;

/// Check the per-client, then the global, TMDb rate limit. The per-client
/// check runs first so one client's rejected requests do not use up the
/// global budget. Returns an error response if either is exceeded.
fn check_rate_limit(state: &SharedState, client: &ClientKey) -> Result<(), ProxyError> {
    if let Err(limit) = state.client_limits.try_tmdb(client) {
        debug!(
            client = %client,
            forwarded = client.forwarded,
            funnel = client.funnel,
            "[relay:limits] TMDb request rejected: {} exceeded",
            limit
        );
        return Err(Box::new(
            (
                StatusCode::TOO_MANY_REQUESTS,
                format!(
                    "Rate limit exceeded for TMDb proxy ({} requests/minute per client)",
                    state.client_limits.config().max_tmdb_per_window
                ),
            )
                .into_response(),
        ));
    }
    if !state.check_tmdb_rate_limit() {
        return Err(Box::new(
            (
                StatusCode::TOO_MANY_REQUESTS,
                "Rate limit exceeded for TMDb proxy (60 requests/minute)",
            )
                .into_response(),
        ));
    }
    Ok(())
}

/// Get the TMDb API key from environment, or return a 503 error.
fn get_api_key() -> Result<String, ProxyError> {
    std::env::var("TMDB_API_KEY").map_err(|_| {
        Box::new(
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "TMDb API key not configured on relay server",
            )
                .into_response(),
        )
    })
}

/// Build a reqwest client with the TMDb auth header.
fn tmdb_request(client: &reqwest::Client, url: &str, api_key: &str) -> reqwest::RequestBuilder {
    client
        .get(url)
        .header("Accept", "application/json")
        .header("Authorization", format!("Bearer {}", api_key))
}

/// Proxy a TMDb request and return the raw JSON response.
async fn proxy_tmdb(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
) -> Result<Json<serde_json::Value>, Response> {
    let resp = tmdb_request(client, url, api_key)
        .send()
        .await
        .map_err(|e| {
            warn!(error = %e, "TMDb proxy request failed");
            (StatusCode::BAD_GATEWAY, "Failed to reach TMDb API").into_response()
        })?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        return Err((
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
            format!("TMDb API returned {}", status),
        )
            .into_response());
    }

    let data: serde_json::Value = resp.json().await.map_err(|e| {
        warn!(error = %e, "Failed to parse TMDb response");
        (StatusCode::BAD_GATEWAY, "Invalid TMDb response").into_response()
    })?;

    Ok(Json(data))
}

/// GET /tmdb/search/movie?query=...&page=...
pub async fn search_movie(
    State(state): State<SharedState>,
    client: ClientKey,

    Query(params): Query<SearchParams>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/search/movie?query={}&page={}&include_adult=false&language=en-US",
        state.tmdb_api_base,
        urlencoding::encode(&params.query),
        params.page,
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/search/tv?query=...&page=...
pub async fn search_tv(
    State(state): State<SharedState>,
    client: ClientKey,

    Query(params): Query<SearchParams>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/search/tv?query={}&page={}&include_adult=false&language=en-US",
        state.tmdb_api_base,
        urlencoding::encode(&params.query),
        params.page,
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/search/person?query=...
pub async fn search_person(
    State(state): State<SharedState>,
    client: ClientKey,

    Query(params): Query<SearchParams>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/search/person?query={}&include_adult=false&language=en-US",
        state.tmdb_api_base,
        urlencoding::encode(&params.query),
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/find/:id
pub async fn find_by_external_id(
    State(state): State<SharedState>,
    client: ClientKey,

    Path(external_id): Path<String>,
) -> Result<Json<serde_json::Value>, Response> {
    let digits = external_id
        .strip_prefix("tt")
        .or_else(|| external_id.strip_prefix("nm"));
    if !digits.is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())) {
        warn!("Rejected invalid IMDb identifier");
        return Err((
            StatusCode::BAD_REQUEST,
            "Expected an IMDb identifier (tt or nm followed by digits)",
        )
            .into_response());
    }
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/find/{}?external_source=imdb_id&language=en-US",
        state.tmdb_api_base, external_id,
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/person/:id
pub async fn person_detail(
    State(state): State<SharedState>,
    client: ClientKey,

    Path(person_id): Path<u64>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/person/{}?language=en-US",
        state.tmdb_api_base, person_id
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/person/:id/credits
pub async fn person_credits(
    State(state): State<SharedState>,
    client: ClientKey,

    Path(person_id): Path<u64>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/person/{}/combined_credits?language=en-US",
        state.tmdb_api_base, person_id,
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/movie/:id
pub async fn movie_detail(
    State(state): State<SharedState>,
    client: ClientKey,

    Path(movie_id): Path<u64>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/movie/{}?language=en-US&append_to_response=credits",
        state.tmdb_api_base, movie_id,
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/tv/:id
pub async fn tv_detail(
    State(state): State<SharedState>,
    client: ClientKey,

    Path(tv_id): Path<u64>,
) -> Result<Json<serde_json::Value>, Response> {
    check_rate_limit(&state, &client).map_err(|e| *e)?;
    let api_key = get_api_key().map_err(|e| *e)?;
    let client = state.http.clone();
    let url = format!(
        "{}/tv/{}?language=en-US&append_to_response=credits",
        state.tmdb_api_base, tv_id,
    );
    proxy_tmdb(&client, &url, &api_key).await
}

/// GET /tmdb/status — check if TMDb API key is configured
pub async fn tmdb_status() -> impl IntoResponse {
    if std::env::var("TMDB_API_KEY").is_ok() {
        (StatusCode::OK, "TMDb proxy available")
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            "TMDb API key not configured",
        )
    }
}

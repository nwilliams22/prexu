use serde::Deserialize;
use tracing::{debug, info, warn};

use crate::client_limits::ClientKey;
use crate::state::AppState;

/// Why `authenticate` refused a token.
#[derive(Debug, PartialEq, Eq)]
pub enum AuthFailure {
    /// plex.tv rejected the token, or could not be reached in time.
    Invalid,
    /// This client has used up its plex.tv validations for the window.
    RateLimited,
}

/// Validate a Plex token, reusing a recent successful validation when there
/// is one. Only cache misses reach plex.tv, and those are limited per client
/// key so the relay cannot be used to amplify traffic onto plex.tv.
pub async fn authenticate(
    state: &AppState,
    token: &str,
    client: &ClientKey,
) -> Result<PlexIdentity, AuthFailure> {
    if token.is_empty() || token.len() > 512 {
        return Err(AuthFailure::Invalid);
    }
    if let Some(identity) = state.plex_auth_cache.get(&token.to_string()) {
        debug!("Plex token validation served from cache");
        return Ok(identity);
    }
    if !state.plex_auth_limit.check(&client.addr) {
        warn!(client = %client, "[relay:auth] plex.tv validation limit exceeded");
        return Err(AuthFailure::RateLimited);
    }
    let identity = validate_plex_token(token, &state.http)
        .await
        .ok_or(AuthFailure::Invalid)?;
    state
        .plex_auth_cache
        .insert(token.to_string(), identity.clone());
    Ok(identity)
}

/// Response from the Plex user API.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlexUserResponse {
    username: String,
    thumb: String,
}

/// Validated Plex user identity.
#[derive(Clone)]
pub struct PlexIdentity {
    pub username: String,
    pub thumb: String,
}

/// Validate a Plex auth token by calling the Plex API.
/// Returns the verified username and thumb from Plex (not client-supplied).
///
/// `client` is the process-shared `AppState::http` client (prexu-0szx.12) —
/// this runs once per WebSocket connect, and a per-call `Client::new()`
/// paid a fresh TLS handshake to plex.tv every time.
///
/// When compiled with the `test-mode` feature, auth validation is bypassed
/// and the token is treated as the username (for integration testing only).
#[allow(unreachable_code)]
pub async fn validate_plex_token(token: &str, client: &reqwest::Client) -> Option<PlexIdentity> {
    #[cfg(feature = "test-mode")]
    {
        let _ = client; // unused in test-mode builds
        return Some(PlexIdentity {
            username: token.to_string(),
            thumb: format!("https://plex.tv/users/{}/avatar", token),
        });
    }

    let resp = client
        .get("https://plex.tv/api/v2/user")
        .header("Accept", "application/json")
        .header("X-Plex-Token", token)
        .header("X-Plex-Client-Identifier", "prexu-relay")
        .header("X-Plex-Product", "Prexu Relay")
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => match r.json::<PlexUserResponse>().await {
            Ok(user) => {
                info!(user = %user.username, "Plex token validated");
                Some(PlexIdentity {
                    username: user.username,
                    thumb: user.thumb,
                })
            }
            Err(e) => {
                warn!(error = %e, "Failed to parse Plex user response");
                None
            }
        },
        Ok(r) => {
            warn!(status = %r.status(), "Plex token validation failed");
            None
        }
        Err(e) => {
            warn!(error = %e, "Failed to reach Plex API");
            None
        }
    }
}

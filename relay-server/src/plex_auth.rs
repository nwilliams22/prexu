use std::collections::HashSet;
use std::sync::Arc;

use serde::Deserialize;
use tracing::{debug, info, warn};

use crate::access::{self, Denial, Relations};
use crate::client_limits::ClientKey;
use crate::state::AppState;

/// Why `authenticate` refused a token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthFailure {
    /// Refused; the client sees only [`access::NOT_AUTHORIZED`].
    Denied(Denial),
    /// This client has used up its plex.tv validations for the window.
    RateLimited,
}

/// A token's identity and relationships, cached together for
/// `PLEX_AUTH_CACHE_TTL`. Unfriending therefore takes effect on the next
/// lookup after the entry expires.
#[derive(Clone)]
pub struct AuthRecord {
    pub identity: PlexIdentity,
    /// Admitted as a user of the operator's Plex server by its server token
    /// ([`crate::server_users`]); the friends check does not apply.
    pub library_user: bool,
    /// `None` when the friends or Home lookup failed; such a record is never
    /// cached.
    pub relations: Option<Arc<Relations>>,
}

/// Where the relay asks plex.tv. Overridable so tests can use a stub server.
#[derive(Debug, Clone)]
pub struct PlexEndpoints {
    pub user: String,
    pub home_users: String,
    pub community: String,
    /// `test-mode` builds with no stub: the token is the username and
    /// everyone is everyone's friend.
    pub mock: bool,
}

impl Default for PlexEndpoints {
    fn default() -> Self {
        Self {
            user: "https://plex.tv/api/v2/user".into(),
            home_users: "https://plex.tv/api/v2/home/users".into(),
            community: "https://community.plex.tv/api".into(),
            mock: cfg!(feature = "test-mode"),
        }
    }
}

impl PlexEndpoints {
    /// All three endpoints on one base URL (`/api/v2/user`,
    /// `/api/v2/home/users`, `/community`), with mocking off.
    pub fn at(base: &str) -> Self {
        let base = base.trim_end_matches('/');
        Self {
            user: format!("{base}/api/v2/user"),
            home_users: format!("{base}/api/v2/home/users"),
            community: format!("{base}/community"),
            mock: false,
        }
    }
}

/// Validate a Plex token and decide admission, reusing a recent lookup when
/// there is one. Only cache misses reach plex.tv, and those are limited per
/// client key so the relay cannot be used to amplify traffic onto plex.tv.
///
/// Refusals are logged by category only — never the token or the username.
pub async fn authenticate(
    state: &AppState,
    token: &str,
    client: &ClientKey,
) -> Result<AuthRecord, AuthFailure> {
    let result = lookup(state, token, client).await.and_then(|record| {
        if record.library_user {
            return Ok(record);
        }
        access::admit(
            state.owner_plex_uuid.as_deref(),
            &record.identity.uuid,
            record.relations.as_deref(),
        )
        .map(|()| record)
        .map_err(AuthFailure::Denied)
    });
    if let Err(AuthFailure::Denied(denial)) = &result {
        info!(client = %client, reason = denial.category(), "[relay:auth] rejected");
    }
    result
}

async fn lookup(
    state: &AppState,
    token: &str,
    client: &ClientKey,
) -> Result<AuthRecord, AuthFailure> {
    if token.is_empty() {
        return Err(AuthFailure::Denied(Denial::MissingToken));
    }
    if token.len() > 512 {
        return Err(AuthFailure::Denied(Denial::InvalidToken));
    }
    // A server token from the operator's library. The directory has its own
    // TTL, so unsharing takes effect without waiting for `plex_auth_cache`.
    let mut directory_unavailable = false;
    if let Some(server_auth) = &state.server_auth {
        match server_auth.directory(&state.http).await {
            Some(dir) => {
                if let Some(user) = dir.user_for(token) {
                    debug!("[relay:server-auth] server token admitted");
                    return Ok(library_record(user, &dir));
                }
            }
            None => directory_unavailable = true,
        }
    }
    if let Some(record) = state.plex_auth_cache.get(&token.to_string()) {
        debug!("Plex token validation served from cache");
        return Ok(record);
    }
    if !state.plex_auth_limit.check(&client.addr) {
        warn!(client = %client, "[relay:auth] plex.tv validation limit exceeded");
        return Err(AuthFailure::RateLimited);
    }
    let record = fetch_record(token, &state.http, &state.plex)
        .await
        .map_err(|denial| {
            // plex.tv refuses server tokens, so while the library directory
            // is unavailable a refusal says nothing definite about the caller:
            // keep its open socket rather than close it on a plex.tv blip.
            if directory_unavailable && denial == Denial::InvalidToken {
                AuthFailure::Denied(Denial::LookupFailed)
            } else {
                AuthFailure::Denied(denial)
            }
        })?;
    if record.relations.is_some() {
        state
            .plex_auth_cache
            .insert(token.to_string(), record.clone());
    }
    Ok(record)
}

/// A library user's record: they may invite anyone else who uses the
/// server, and the operator.
fn library_record(
    user: &crate::server_users::ServerUser,
    dir: &crate::server_users::Directory,
) -> AuthRecord {
    AuthRecord {
        identity: PlexIdentity {
            username: user.username.clone(),
            uuid: user.uuid.clone(),
            thumb: user.thumb.clone(),
        },
        library_user: true,
        relations: Some(Arc::new(Relations {
            friend_uuids: dir.uuids().clone(),
            friend_usernames: dir.usernames().clone(),
            ..Relations::default()
        })),
    }
}

/// Response from the Plex user API.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlexUserResponse {
    username: String,
    #[serde(default)]
    uuid: String,
    #[serde(default)]
    thumb: String,
}

/// Validated Plex user identity.
#[derive(Clone, Debug)]
pub struct PlexIdentity {
    pub username: String,
    /// plex.tv account uuid; what the owner and friends checks compare.
    pub uuid: String,
    pub thumb: String,
}

/// Fetch identity, friends and Home together (three plex.tv calls in
/// parallel) using the caller's own token.
///
/// `http` is the process-shared `AppState::http` client (prexu-0szx.12): a
/// per-call `Client::new()` paid a fresh TLS handshake to plex.tv every time.
pub async fn fetch_record(
    token: &str,
    http: &reqwest::Client,
    endpoints: &PlexEndpoints,
) -> Result<AuthRecord, Denial> {
    if endpoints.mock {
        return Ok(AuthRecord {
            identity: PlexIdentity {
                username: token.to_string(),
                uuid: token.to_string(),
                thumb: format!("https://plex.tv/users/{}/avatar", token),
            },
            library_user: false,
            relations: Some(Arc::new(Relations::everyone())),
        });
    }
    let (identity, friends, home) = tokio::join!(
        fetch_identity(token, http, &endpoints.user),
        fetch_friends(token, http, &endpoints.community),
        fetch_home(token, http, &endpoints.home_users),
    );
    let identity = identity?;
    let relations = match (friends, home) {
        (Some((friend_uuids, friend_usernames)), Some((home_uuids, home_usernames))) => {
            Some(Arc::new(Relations {
                friend_uuids,
                friend_usernames,
                home_uuids,
                home_usernames,
                everyone: false,
            }))
        }
        _ => None,
    };
    Ok(AuthRecord {
        identity,
        library_user: false,
        relations,
    })
}

fn plex_request(
    http: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    token: &str,
) -> reqwest::RequestBuilder {
    http.request(method, url)
        .header("Accept", "application/json")
        .header("X-Plex-Token", token)
        .header("X-Plex-Client-Identifier", "prexu-relay")
        .header("X-Plex-Product", "Prexu Relay")
}

/// `GET /api/v2/user`. A 401/403 is a bad token; anything else that fails is
/// plex.tv being unavailable.
async fn fetch_identity(
    token: &str,
    http: &reqwest::Client,
    url: &str,
) -> Result<PlexIdentity, Denial> {
    let resp = plex_request(http, reqwest::Method::GET, url, token)
        .send()
        .await
        .map_err(|e| {
            warn!(error = %e.without_url(), "[relay:auth] failed to reach plex.tv");
            Denial::LookupFailed
        })?;
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(Denial::InvalidToken);
    }
    if !status.is_success() {
        warn!(%status, "[relay:auth] plex.tv user lookup failed");
        return Err(Denial::LookupFailed);
    }
    let user: PlexUserResponse = resp.json().await.map_err(|e| {
        warn!(error = %e.without_url(), "[relay:auth] unparseable plex.tv user response");
        Denial::LookupFailed
    })?;
    if user.uuid.is_empty() {
        warn!("[relay:auth] plex.tv user response has no uuid");
        return Err(Denial::LookupFailed);
    }
    debug!(user = %user.username, "Plex token validated");
    Ok(PlexIdentity {
        username: user.username,
        uuid: user.uuid.to_ascii_lowercase(),
        thumb: user.thumb,
    })
}

type Names = (HashSet<String>, HashSet<String>);

#[derive(Deserialize)]
struct CommunityResponse {
    data: Option<CommunityData>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommunityData {
    all_friends_v2: Vec<CommunityFriend>,
}

#[derive(Deserialize)]
struct CommunityFriend {
    user: CommunityUser,
}

#[derive(Deserialize)]
struct CommunityUser {
    /// The community API's user id is the plex.tv account uuid.
    id: String,
    username: Option<String>,
}

const FRIENDS_QUERY: &str = r#"{"query":"query { allFriendsV2 { user { id username } } }"}"#;

/// Accepted friends of the token holder from the community GraphQL API.
async fn fetch_friends(token: &str, http: &reqwest::Client, url: &str) -> Option<Names> {
    let resp = plex_request(http, reqwest::Method::POST, url, token)
        .header("Content-Type", "application/json")
        .body(FRIENDS_QUERY)
        .send()
        .await;
    let resp = match resp {
        Ok(r) if r.status().is_success() => r,
        Ok(r) if matches!(r.status().as_u16(), 401 | 403) => {
            // A bad token; the user lookup reports it.
            debug!(status = %r.status(), "[relay:auth] Plex friends lookup refused");
            return None;
        }
        Ok(r) => {
            warn!(status = %r.status(), "[relay:auth] Plex friends lookup failed");
            return None;
        }
        Err(e) => {
            warn!(error = %e.without_url(), "[relay:auth] failed to reach Plex friends API");
            return None;
        }
    };
    let Some(data) = resp
        .json::<CommunityResponse>()
        .await
        .ok()
        .and_then(|r| r.data)
    else {
        warn!("[relay:auth] unparseable Plex friends response");
        return None;
    };
    let mut uuids = HashSet::new();
    let mut names = HashSet::new();
    for f in data.all_friends_v2 {
        uuids.insert(f.user.id.to_ascii_lowercase());
        if let Some(name) = f.user.username.filter(|v| !v.is_empty()) {
            names.insert(name.to_lowercase());
        }
    }
    Some((uuids, names))
}

#[derive(Deserialize)]
struct HomeResponse {
    #[serde(default)]
    users: Vec<HomeUser>,
}

// plex.tv sends `null` (not an absent key) for a managed user's username,
// so every field is an `Option`.
#[derive(Deserialize)]
struct HomeUser {
    uuid: Option<String>,
    username: Option<String>,
    title: Option<String>,
}

/// Members of the token holder's Plex Home. An account outside any Home
/// (401/403) has none; that is not a failure.
async fn fetch_home(token: &str, http: &reqwest::Client, url: &str) -> Option<Names> {
    let resp = match plex_request(http, reqwest::Method::GET, url, token)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            warn!(error = %e.without_url(), "[relay:auth] failed to reach Plex Home API");
            return None;
        }
    };
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Some(Names::default());
    }
    if !status.is_success() {
        warn!(%status, "[relay:auth] Plex Home lookup failed");
        return None;
    }
    let Ok(home) = resp.json::<HomeResponse>().await else {
        warn!("[relay:auth] unparseable Plex Home response");
        return None;
    };
    let mut uuids = HashSet::new();
    let mut names = HashSet::new();
    for u in home.users {
        if let Some(uuid) = u.uuid.filter(|v| !v.is_empty()) {
            uuids.insert(uuid.to_ascii_lowercase());
        }
        let name = u
            .username
            .filter(|v| !v.is_empty())
            .or(u.title.filter(|v| !v.is_empty()));
        if let Some(name) = name {
            names.insert(name.to_lowercase());
        }
    }
    Some((uuids, names))
}

//! Library-scoped admission: the users a Plex server is shared with.
//!
//! A Prexu client that found this relay through its Plex server's
//! advertisement sends the **server-scoped access token** plex.tv issued it
//! for that one server (the `accessToken` of that server in
//! `plex.tv/api/v2/resources`), never its plex.tv account token. plex.tv
//! refuses a server token on its own account APIs, so a relay that receives
//! one learns nothing it could use against the friend's account; it only
//! works on the server whose owner already shared it.
//!
//! The relay cannot ask plex.tv who holds a server token, so it asks the
//! owner's side instead: `GET plex.tv/api/servers/<machineIdentifier>/shared_servers`
//! with the operator's own token lists every user the server is shared with,
//! together with the token plex.tv issued them for it. `GET plex.tv/api/users`
//! adds their avatar. That operator token is the one credential this mode
//! adds: it is read from a systemd credential file, used only for these two
//! lookups and `GET plex.tv/api/v2/user`, and never logged or sent to clients.
//!
//! The directory is fetched at most once per [`DIRECTORY_TTL`]. A failed
//! refresh keeps the last good copy, and a token that is not in the directory
//! falls back to ordinary account-token authentication.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tokio::sync::Mutex as AsyncMutex;
use tracing::{debug, info, warn};

/// How long one directory fetch is reused. A newly shared friend can sign in
/// at most this long after the owner shares the library with them; an
/// unshared friend loses access on the next refresh.
pub const DIRECTORY_TTL: Duration = Duration::from_secs(60);
/// How long a stale directory is still trusted while plex.tv is failing.
pub const DIRECTORY_MAX_STALE: Duration = Duration::from_secs(3600);
/// After a failed refresh, wait this long before asking plex.tv again, so a
/// flood of unknown tokens cannot turn into a flood of plex.tv requests.
pub const DIRECTORY_RETRY_AFTER: Duration = Duration::from_secs(10);

/// Credential id (`$CREDENTIALS_DIRECTORY/<id>`) for the operator's token.
pub const OWNER_TOKEN_CREDENTIAL: &str = "owner_plex_token";
/// Environment fallback for the operator's token outside systemd.
pub const OWNER_TOKEN_ENV: &str = "PREXU_RELAY_OWNER_PLEX_TOKEN";

/// A user the operator's server is shared with (or the operator).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerUser {
    pub username: String,
    /// plex.tv account uuid when plex.tv reported one, else `user-<id>`.
    pub uuid: String,
    pub thumb: String,
}

/// Everyone who may use the relay through the server, keyed by the server
/// token plex.tv issued them.
#[derive(Debug, Default)]
pub struct Directory {
    by_token: HashMap<String, ServerUser>,
    /// Lowercased usernames of every shared user and the operator.
    usernames: HashSet<String>,
    /// Lowercased uuids of every shared user and the operator.
    uuids: HashSet<String>,
}

impl Directory {
    pub fn user_for(&self, token: &str) -> Option<&ServerUser> {
        self.by_token.get(token)
    }

    /// Whether `username` uses this server (or owns it). Case-insensitive.
    pub fn has_username(&self, username: &str) -> bool {
        self.usernames.contains(&username.to_lowercase())
    }

    pub fn usernames(&self) -> &HashSet<String> {
        &self.usernames
    }

    pub fn uuids(&self) -> &HashSet<String> {
        &self.uuids
    }
}

/// Validate a Plex `machineIdentifier` from configuration or a query.
pub fn valid_machine_id(value: &str) -> bool {
    (8..=128).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Library-scoped admission for one server.
pub struct ServerAuth {
    machine_id: String,
    owner_token: String,
    /// plex.tv base URL (`https://plex.tv`); tests point it at a stub.
    base: String,
    cached: std::sync::RwLock<Option<(Instant, Arc<Directory>)>>,
    refresh: AsyncMutex<()>,
    last_failure: std::sync::Mutex<Option<Instant>>,
    ttl: Duration,
}

impl std::fmt::Debug for ServerAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never print the operator token.
        f.debug_struct("ServerAuth")
            .field("machine_id", &self.machine_id)
            .finish_non_exhaustive()
    }
}

impl ServerAuth {
    pub fn new(machine_id: &str, owner_token: &str, base: &str) -> Result<Self, String> {
        if !valid_machine_id(machine_id) {
            return Err(
                "Plex server id must be the server's machineIdentifier (letters, digits and '-')"
                    .into(),
            );
        }
        let owner_token = owner_token.trim();
        if owner_token.is_empty() || owner_token.len() > 512 {
            return Err(format!(
                "The operator Plex token ({OWNER_TOKEN_CREDENTIAL} credential or {OWNER_TOKEN_ENV}) is missing or malformed"
            ));
        }
        Ok(Self {
            machine_id: machine_id.to_string(),
            owner_token: owner_token.to_string(),
            base: base.trim_end_matches('/').to_string(),
            cached: std::sync::RwLock::new(None),
            refresh: AsyncMutex::new(()),
            last_failure: std::sync::Mutex::new(None),
            ttl: DIRECTORY_TTL,
        })
    }

    /// Replace the directory TTL (tests only).
    pub fn with_ttl(mut self, ttl: Duration) -> Self {
        self.ttl = ttl;
        self
    }

    pub fn machine_id(&self) -> &str {
        &self.machine_id
    }

    /// Whether this relay admits server tokens for `machine_id`.
    pub fn serves(&self, machine_id: &str) -> bool {
        self.machine_id == machine_id
    }

    fn snapshot(&self) -> Option<(Instant, Arc<Directory>)> {
        self.cached
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// The current directory: cached when fresh, refetched when not, the
    /// last good copy when plex.tv fails. `None` when there is no usable
    /// directory at all (never fetched, or too stale).
    pub async fn directory(&self, http: &reqwest::Client) -> Option<Arc<Directory>> {
        if let Some((at, dir)) = self.snapshot() {
            if at.elapsed() < self.ttl {
                return Some(dir);
            }
        }
        // One refresh at a time; others wait and reuse its result.
        let _guard = self.refresh.lock().await;
        if let Some((at, dir)) = self.snapshot() {
            if at.elapsed() < self.ttl {
                return Some(dir);
            }
        }
        let stale = || {
            let (at, dir) = self.snapshot()?;
            (at.elapsed() < DIRECTORY_MAX_STALE).then_some(dir)
        };
        let recently_failed = self
            .last_failure
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some_and(|t| t.elapsed() < DIRECTORY_RETRY_AFTER);
        if recently_failed {
            return stale();
        }
        match self.fetch(http).await {
            Ok(dir) => {
                *self.last_failure.lock().unwrap_or_else(|e| e.into_inner()) = None;
                let dir = Arc::new(dir);
                debug!(
                    users = dir.by_token.len(),
                    "[relay:server-auth] directory refreshed"
                );
                *self.cached.write().unwrap_or_else(|e| e.into_inner()) =
                    Some((Instant::now(), dir.clone()));
                Some(dir)
            }
            Err(reason) => {
                warn!(reason, "[relay:server-auth] directory refresh failed");
                *self.last_failure.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
                stale()
            }
        }
    }

    async fn fetch(&self, http: &reqwest::Client) -> Result<Directory, &'static str> {
        let shared_url = format!(
            "{}/api/servers/{}/shared_servers",
            self.base, self.machine_id
        );
        let users_url = format!("{}/api/users", self.base);
        let owner_url = format!("{}/api/v2/user", self.base);
        let (shared, users, owner) = tokio::join!(
            self.get_text(http, &shared_url),
            self.get_text(http, &users_url),
            self.get_owner(http, &owner_url),
        );
        let shared = shared?;
        // Avatars are cosmetic: a failed users lookup still admits people.
        let users = users.unwrap_or_default();
        let owner = owner?;
        Ok(build_directory(&shared, &users, owner, &self.owner_token))
    }

    async fn get_text(&self, http: &reqwest::Client, url: &str) -> Result<String, &'static str> {
        let resp = self
            .request(http, url)
            .send()
            .await
            .map_err(|_| "plex.tv unreachable")?;
        if !resp.status().is_success() {
            return Err(if matches!(resp.status().as_u16(), 401 | 403) {
                "operator token refused"
            } else {
                "plex.tv error"
            });
        }
        resp.text().await.map_err(|_| "plex.tv response unreadable")
    }

    async fn get_owner(
        &self,
        http: &reqwest::Client,
        url: &str,
    ) -> Result<ServerUser, &'static str> {
        #[derive(Deserialize)]
        struct Owner {
            username: String,
            #[serde(default)]
            uuid: String,
            #[serde(default)]
            thumb: String,
        }
        let resp = self
            .request(http, url)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|_| "plex.tv unreachable")?;
        if !resp.status().is_success() {
            return Err("operator token refused");
        }
        let owner: Owner = resp
            .json()
            .await
            .map_err(|_| "plex.tv response unreadable")?;
        Ok(ServerUser {
            username: owner.username,
            uuid: owner.uuid.to_ascii_lowercase(),
            thumb: owner.thumb,
        })
    }

    fn request(&self, http: &reqwest::Client, url: &str) -> reqwest::RequestBuilder {
        http.get(url)
            .header("X-Plex-Token", &self.owner_token)
            .header("X-Plex-Client-Identifier", "prexu-relay")
            .header("X-Plex-Product", "Prexu Relay")
    }
}

/// Build the directory from plex.tv's `shared_servers` and `users` XML.
/// The operator is added under its own token so the owner's client, which
/// sends the server token too (for an owned server it equals the account
/// token), is admitted without a second lookup.
pub fn build_directory(
    shared_xml: &str,
    users_xml: &str,
    owner: ServerUser,
    owner_token: &str,
) -> Directory {
    let mut avatars: HashMap<String, (String, String)> = HashMap::new();
    for attrs in xml_elements(users_xml, "User") {
        if let (Some(id), Some(thumb)) = (attrs.get("id"), attrs.get("thumb")) {
            let uuid = uuid_from_avatar(thumb).unwrap_or_default();
            avatars.insert(id.clone(), (thumb.clone(), uuid));
        }
    }
    let mut dir = Directory::default();
    for attrs in xml_elements(shared_xml, "SharedServer") {
        let (Some(token), Some(username), Some(user_id)) = (
            attrs.get("accessToken"),
            attrs.get("username"),
            attrs.get("userID"),
        ) else {
            continue;
        };
        if token.is_empty() || username.is_empty() {
            continue;
        }
        // A pending invitation has no acceptedAt; its holder is not a user yet.
        if attrs
            .get("acceptedAt")
            .is_none_or(|v| v.is_empty() || v == "0")
        {
            continue;
        }
        let (thumb, uuid) = avatars.get(user_id).cloned().unwrap_or_default();
        let uuid = if uuid.is_empty() {
            format!("user-{user_id}")
        } else {
            uuid
        };
        dir.usernames.insert(username.to_lowercase());
        dir.uuids.insert(uuid.clone());
        dir.by_token.insert(
            token.clone(),
            ServerUser {
                username: username.clone(),
                uuid,
                thumb,
            },
        );
    }
    dir.usernames.insert(owner.username.to_lowercase());
    if !owner.uuid.is_empty() {
        dir.uuids.insert(owner.uuid.clone());
    }
    dir.by_token.insert(owner_token.to_string(), owner);
    info!(
        users = dir.by_token.len().saturating_sub(1),
        "[relay:server-auth] library users loaded"
    );
    dir
}

/// `https://plex.tv/users/<uuid>/avatar?c=…` → `<uuid>`.
fn uuid_from_avatar(thumb: &str) -> Option<String> {
    let rest = thumb.split("/users/").nth(1)?;
    let uuid = rest.split('/').next()?;
    (!uuid.is_empty() && uuid.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| uuid.to_ascii_lowercase())
}

/// Attributes of every `<tag …>` element in `xml`. A deliberately small
/// scanner for plex.tv's flat, attribute-only XML: it reads double-quoted
/// attributes and decodes the five predefined entities and numeric
/// references. Anything it does not understand is skipped, never guessed.
pub fn xml_elements(xml: &str, tag: &str) -> Vec<HashMap<String, String>> {
    let open = format!("<{tag}");
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find(&open) {
        let after = &rest[start + open.len()..];
        // `<SharedServers` must not match `<SharedServer`.
        if !after.starts_with(|c: char| c.is_whitespace() || c == '>' || c == '/') {
            rest = after;
            continue;
        }
        let Some(end) = after.find('>') else { break };
        out.push(parse_attributes(&after[..end]));
        rest = &after[end..];
    }
    out
}

fn parse_attributes(mut s: &str) -> HashMap<String, String> {
    let mut attrs = HashMap::new();
    loop {
        s = s.trim_start();
        let Some(eq) = s.find("=\"") else { break };
        let name = s[..eq].trim();
        let value_start = &s[eq + 2..];
        let Some(close) = value_start.find('"') else {
            break;
        };
        if !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            attrs.insert(name.to_string(), decode_entities(&value_start[..close]));
        }
        s = &value_start[close + 1..];
    }
    attrs
}

fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let tail = &rest[amp..];
        let Some(semi) = tail.find(';').filter(|&i| i <= 10) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let entity = &tail[1..semi];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => entity
                .strip_prefix("#x")
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| entity.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match decoded {
            Some(c) => {
                out.push(c);
                rest = &tail[semi + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHARED: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<MediaContainer friendlyName="myPlex" size="3">
<SharedServer id="1" username="friend" email="f@example.invalid" userID="11" accessToken="srv-friend" acceptedAt="1795581698" owned="1">
  <Section id="9" key="1" title="Movies" shared="1"/>
</SharedServer>
<SharedServer id="2" username="Tom &amp; Jerry" userID="12" accessToken="srv-tj" acceptedAt="1795581698"/>
<SharedServer id="3" username="pending" userID="13" accessToken="srv-pending" acceptedAt=""/>
</MediaContainer>"#;
    const USERS: &str = r#"<MediaContainer><User id="11" title="friend" username="friend" thumb="https://plex.tv/users/BB00000000000002/avatar?c=1"><Server id="1"/></User></MediaContainer>"#;

    fn owner() -> ServerUser {
        ServerUser {
            username: "owner".into(),
            uuid: "aa00000000000001".into(),
            thumb: String::new(),
        }
    }

    #[test]
    fn directory_maps_server_tokens_to_users() {
        let dir = build_directory(SHARED, USERS, owner(), "owner-token");
        let friend = dir.user_for("srv-friend").unwrap();
        assert_eq!(friend.username, "friend");
        assert_eq!(friend.uuid, "bb00000000000002");
        assert!(friend.thumb.contains("/avatar"));
        // Entities are decoded; a user with no avatar gets a stable id.
        let tj = dir.user_for("srv-tj").unwrap();
        assert_eq!(tj.username, "Tom & Jerry");
        assert_eq!(tj.uuid, "user-12");
        // Pending invitations are not users yet.
        assert!(dir.user_for("srv-pending").is_none());
        assert!(!dir.has_username("pending"));
        // The operator is in the directory under its own token.
        assert_eq!(dir.user_for("owner-token").unwrap().username, "owner");
        assert!(dir.has_username("OWNER") && dir.has_username("tom & jerry"));
        assert!(dir.user_for("friend").is_none(), "usernames are not tokens");
    }

    #[test]
    fn xml_scanner_matches_whole_tag_names_only() {
        let xml = r#"<SharedServers a="1"><SharedServer b="2"/><SharedServer
            c="3">x</SharedServer></SharedServers>"#;
        let els = xml_elements(xml, "SharedServer");
        assert_eq!(els.len(), 2);
        assert_eq!(els[0].get("b").map(String::as_str), Some("2"));
        assert_eq!(els[1].get("c").map(String::as_str), Some("3"));
        assert!(xml_elements("<broken attr=\"x", "broken")
            .iter()
            .all(|a| a.is_empty()));
    }

    #[test]
    fn entities_decode_and_unknown_ones_stay_literal() {
        assert_eq!(
            decode_entities("a&lt;b&gt;&quot;&apos;&#65;&#x42;"),
            "a<b>\"'AB"
        );
        assert_eq!(decode_entities("fish &chips; & co"), "fish &chips; & co");
    }

    #[test]
    fn machine_id_and_owner_token_are_validated() {
        assert!(valid_machine_id("0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c"));
        assert!(!valid_machine_id("short"));
        assert!(!valid_machine_id("has space in it"));
        assert!(ServerAuth::new("../../etc/passwd", "t", "https://plex.tv").is_err());
        assert!(ServerAuth::new("0f1e2d3c4b5a6978", " ", "https://plex.tv").is_err());
        let sa = ServerAuth::new("0f1e2d3c4b5a6978", "tok\n", "https://plex.tv/").unwrap();
        assert!(sa.serves("0f1e2d3c4b5a6978") && !sa.serves("other-server-id"));
        assert!(
            !format!("{sa:?}").contains("tok"),
            "Debug must not print the token"
        );
    }
}

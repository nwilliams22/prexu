//! Operator secrets for the relay.
//!
//! Under systemd, `LoadCredential=tmdb_api_key:/etc/prexu-relay/tmdb_api_key`
//! places the key in a private, read-only file under `$CREDENTIALS_DIRECTORY`
//! that only the service can read, so the key never sits in the unit, the
//! process environment or argv. Outside systemd the `TMDB_API_KEY`
//! environment variable still works.
//!
//! Error messages name the file, never its contents.

use std::fmt;
use std::io::ErrorKind;
use std::path::Path;

/// Credential id the relay reads from `$CREDENTIALS_DIRECTORY`.
pub const TMDB_API_KEY_CREDENTIAL: &str = "tmdb_api_key";
/// Environment fallback when no credential file is provided.
pub const TMDB_API_KEY_ENV: &str = "TMDB_API_KEY";
/// systemd sets this for units that load at least one credential.
pub const CREDENTIALS_DIRECTORY_ENV: &str = "CREDENTIALS_DIRECTORY";

/// Upper bound on a credential file; a TMDb read token is well under 1 KiB.
const MAX_CREDENTIAL_BYTES: u64 = 16 * 1024;

/// Where the TMDb key came from; logged instead of the key itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySource {
    Credential,
    Environment,
}

impl fmt::Display for KeySource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KeySource::Credential => {
                write!(f, "${CREDENTIALS_DIRECTORY_ENV}/{TMDB_API_KEY_CREDENTIAL}")
            }
            KeySource::Environment => write!(f, "{TMDB_API_KEY_ENV}"),
        }
    }
}

/// Resolve the TMDb key: `<credentials_dir>/tmdb_api_key` wins when it
/// exists, otherwise `env_value`. Surrounding whitespace (the trailing
/// newline `echo` writes) is removed; a blank environment value counts as
/// unset.
///
/// A credential file that exists but is unreadable, too large, not UTF-8 or
/// blank is an error: the operator asked for it, so starting without it
/// would silently disable the TMDb proxy.
pub fn resolve_tmdb_api_key(
    credentials_dir: Option<&Path>,
    env_value: Option<String>,
) -> Result<Option<(String, KeySource)>, String> {
    if let Some(dir) = credentials_dir {
        let path = dir.join(TMDB_API_KEY_CREDENTIAL);
        if let Some(key) = read_credential(&path)? {
            return Ok(Some((key, KeySource::Credential)));
        }
    }
    Ok(env_value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(|value| (value, KeySource::Environment)))
}

/// Resolve the TMDb key from this process's environment.
pub fn tmdb_api_key_from_process() -> Result<Option<(String, KeySource)>, String> {
    let dir = std::env::var_os(CREDENTIALS_DIRECTORY_ENV);
    resolve_tmdb_api_key(
        dir.as_deref().map(Path::new),
        std::env::var(TMDB_API_KEY_ENV).ok(),
    )
}

/// `Ok(None)` when the file does not exist.
fn read_credential(path: &Path) -> Result<Option<String>, String> {
    let shown = path.display();
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot read credential {shown}: {e}")),
    };
    if !meta.is_file() {
        return Err(format!("Credential {shown} is not a regular file"));
    }
    if meta.len() > MAX_CREDENTIAL_BYTES {
        return Err(format!(
            "Credential {shown} is larger than {MAX_CREDENTIAL_BYTES} bytes"
        ));
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Cannot read credential {shown}: {e}"))?;
    let text =
        String::from_utf8(bytes).map_err(|_| format!("Credential {shown} is not UTF-8 text"))?;
    let key = text.trim();
    if key.is_empty() {
        return Err(format!("Credential {shown} is empty"));
    }
    Ok(Some(key.to_string()))
}

/// Resolve a named operator secret: `<credentials_dir>/<name>` wins when it
/// exists, otherwise `env_value` (blank counts as unset). Same file rules as
/// the TMDb key.
pub fn resolve_named_credential(
    credentials_dir: Option<&Path>,
    name: &str,
    env_value: Option<String>,
) -> Result<Option<(String, String)>, String> {
    if let Some(dir) = credentials_dir {
        if let Some(value) = read_credential(&dir.join(name))? {
            return Ok(Some((
                value,
                format!("${CREDENTIALS_DIRECTORY_ENV}/{name}"),
            )));
        }
    }
    Ok(env_value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(|value| (value, "environment".to_string())))
}

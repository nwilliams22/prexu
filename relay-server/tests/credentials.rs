//! The TMDb key can come from a systemd credential (`LoadCredential=`) under
//! `$CREDENTIALS_DIRECTORY`, and the shipped service unit is hardened.
//!
//! Every key here is a made-up test value sent only to a local stub.

use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use prexu_relay::credentials::{resolve_tmdb_api_key, KeySource, TMDB_API_KEY_CREDENTIAL};
use prexu_relay::AppState;

/// Fresh, empty directory standing in for `$CREDENTIALS_DIRECTORY`.
fn credentials_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("prexu-relay-creds-{}-{name}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_key(dir: &Path, contents: &[u8]) {
    std::fs::write(dir.join(TMDB_API_KEY_CREDENTIAL), contents).unwrap();
}

#[test]
fn credential_file_wins_over_environment_and_is_trimmed() {
    let dir = credentials_dir("wins");
    write_key(&dir, b"file-key\n");
    let resolved = resolve_tmdb_api_key(Some(&dir), Some("env-key".into())).unwrap();
    assert_eq!(resolved, Some(("file-key".into(), KeySource::Credential)));
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn missing_credential_falls_back_to_environment() {
    let dir = credentials_dir("fallback");
    let resolved = resolve_tmdb_api_key(Some(&dir), Some(" env-key \n".into())).unwrap();
    assert_eq!(resolved, Some(("env-key".into(), KeySource::Environment)));
    let resolved = resolve_tmdb_api_key(None, Some("env-key".into())).unwrap();
    assert_eq!(resolved, Some(("env-key".into(), KeySource::Environment)));
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn no_key_anywhere_disables_the_proxy() {
    let dir = credentials_dir("none");
    assert_eq!(resolve_tmdb_api_key(Some(&dir), None).unwrap(), None);
    assert_eq!(
        resolve_tmdb_api_key(None, Some("  \n".into())).unwrap(),
        None
    );
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn unusable_credential_file_is_a_startup_error_that_hides_the_contents() {
    let dir = credentials_dir("bad");

    write_key(&dir, b" \n");
    let err = resolve_tmdb_api_key(Some(&dir), Some("env-key".into())).unwrap_err();
    assert!(err.contains("is empty"), "{err}");

    write_key(&dir, &[0xff, 0xfe, b's', b'e', b'c', b'r', b'e', b't']);
    let err = resolve_tmdb_api_key(Some(&dir), None).unwrap_err();
    assert!(err.contains("not UTF-8"), "{err}");
    assert!(
        !err.contains("secret"),
        "error must not echo the file: {err}"
    );

    write_key(&dir, &vec![b'k'; 64 * 1024]);
    let err = resolve_tmdb_api_key(Some(&dir), None).unwrap_err();
    assert!(err.contains("larger than"), "{err}");

    std::fs::remove_file(dir.join(TMDB_API_KEY_CREDENTIAL)).unwrap();
    std::fs::create_dir(dir.join(TMDB_API_KEY_CREDENTIAL)).unwrap();
    let err = resolve_tmdb_api_key(Some(&dir), None).unwrap_err();
    assert!(err.contains("not a regular file"), "{err}");

    std::fs::remove_dir_all(dir).ok();
}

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

/// Fake TMDb that records each request head and answers with empty JSON.
async fn start_stub() -> (SocketAddr, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let heads = Arc::new(Mutex::new(Vec::new()));
    let recorded = heads.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let recorded = recorded.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 1024];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match stream.read(&mut chunk).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => buf.extend_from_slice(&chunk[..n]),
                    }
                }
                recorded
                    .lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&buf).to_lowercase());
                let body = br#"{"results":[]}"#;
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(body).await;
            });
        }
    });
    (addr, heads)
}

#[tokio::test]
async fn proxy_uses_the_credential_key_and_status_reflects_it() {
    let dir = credentials_dir("proxy");
    write_key(&dir, b"credential-test-key\n");
    let (key, source) = resolve_tmdb_api_key(Some(&dir), None).unwrap().unwrap();
    assert_eq!(source, KeySource::Credential);

    let (stub, heads) = start_stub().await;
    let addr =
        serve(AppState::with_tmdb_api_base(format!("http://{stub}")).with_tmdb_api_key(Some(key)))
            .await;
    let client = reqwest::Client::new();

    // /tmdb/status is gated like the proxy routes (test-mode token).
    let status = client
        .get(format!("http://{addr}/tmdb/status"))
        .header("X-Plex-Token", "cred-user")
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(status, 200);

    // test-mode accepts the Plex token as the username.
    let status = client
        .get(format!("http://{addr}/tmdb/search/movie?query=credtest"))
        .header("X-Plex-Token", "cred-user")
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(status, 200);
    let heads = heads.lock().unwrap().clone();
    assert_eq!(heads.len(), 1, "{heads:?}");
    assert!(
        heads[0].contains("authorization: bearer credential-test-key"),
        "upstream request must carry the credential key"
    );

    std::fs::remove_dir_all(dir).ok();
}

#[tokio::test]
async fn proxy_without_a_key_reports_unavailable() {
    let addr = serve(AppState::new().with_tmdb_api_key(None)).await;
    let status = reqwest::Client::new()
        .get(format!("http://{addr}/tmdb/status"))
        .header("X-Plex-Token", "status-user")
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(status, 503);
}

/// Directives of the shipped unit, keyed by name (a key may repeat).
fn unit_directives() -> Vec<(String, String)> {
    let unit = include_str!("../prexu-relay.service");
    unit.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with('['))
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect()
}

fn directive<'a>(all: &'a [(String, String)], key: &str) -> Vec<&'a str> {
    all.iter()
        .filter(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
        .collect()
}

#[test]
fn shipped_unit_is_hardened_and_loads_the_key_as_a_credential() {
    let all = unit_directives();
    let one = |key: &str| {
        let values = directive(&all, key);
        assert_eq!(values.len(), 1, "{key} should appear once: {values:?}");
        values[0].to_string()
    };

    assert_eq!(one("DynamicUser"), "yes");
    assert!(
        directive(&all, "User").is_empty(),
        "no fixed User= (was plex)"
    );
    assert_eq!(
        one("LoadCredential"),
        format!("{TMDB_API_KEY_CREDENTIAL}:/etc/prexu-relay/{TMDB_API_KEY_CREDENTIAL}")
    );
    // The key must never be in the unit, the environment or argv.
    for (key, value) in &all {
        assert!(
            !value.contains("TMDB_API_KEY"),
            "{key}={value} exposes the key"
        );
    }
    let exec = one("ExecStart");
    assert!(exec.contains("--host 127.0.0.1"), "{exec}");
    assert!(!exec.contains("--insecure-behind-proxy"), "{exec}");

    for (key, value) in [
        ("NoNewPrivileges", "yes"),
        ("ProtectSystem", "strict"),
        ("ProtectHome", "yes"),
        ("PrivateTmp", "yes"),
        ("PrivateDevices", "yes"),
        ("ProtectKernelTunables", "yes"),
        ("ProtectKernelModules", "yes"),
        ("ProtectControlGroups", "yes"),
        ("RestrictNamespaces", "yes"),
        ("RestrictSUIDSGID", "yes"),
        ("LockPersonality", "yes"),
        ("MemoryDenyWriteExecute", "yes"),
        ("CapabilityBoundingSet", ""),
        ("AmbientCapabilities", ""),
        ("SystemCallArchitectures", "native"),
    ] {
        assert_eq!(one(key), value, "{key}");
    }
    assert!(directive(&all, "SystemCallFilter").contains(&"@system-service"));
}

/// The bd-server drop-in only replaces the command line: loopback plaintext
/// behind Tailscale Funnel, invitations on the public Funnel URL.
#[test]
fn bd_server_funnel_dropin_binds_loopback_and_advertises_the_funnel_url() {
    let dropin = include_str!("../deploy/bd-server/prexu-relay.service.d/funnel.conf");
    let exec: Vec<&str> = dropin
        .lines()
        .map(str::trim)
        .filter_map(|l| l.strip_prefix("ExecStart="))
        .collect();
    assert_eq!(exec.len(), 2, "reset then set ExecStart: {exec:?}");
    assert_eq!(exec[0], "", "first ExecStart= must clear the base unit's");
    let cmd = exec[1];
    assert!(cmd.contains("--host 127.0.0.1 "), "{cmd}");
    assert!(cmd.contains("--port 9847"), "{cmd}");
    assert!(
        cmd.contains("--public-url wss://bd-server.tail9ac04f.ts.net:10000/ws"),
        "{cmd}"
    );
    for flag in ["--insecure-behind-proxy", "--tls-cert", "--tls-key"] {
        assert!(!cmd.contains(flag), "{flag} in {cmd}");
    }
    // Friends-only is required on bd-server: the owner setting is a mandatory
    // EnvironmentFile (no "-" prefix), kept outside the repository.
    let env_files: Vec<&str> = dropin
        .lines()
        .map(str::trim)
        .filter_map(|l| l.strip_prefix("EnvironmentFile="))
        .collect();
    assert_eq!(env_files, ["/etc/prexu-relay/relay.env"]);
    // Hardening and the credential stay in the base unit, not the drop-in.
    for key in ["LoadCredential", "DynamicUser", "User", "Environment"] {
        assert!(
            !dropin
                .lines()
                .any(|l| l.trim_start().starts_with(&format!("{key}="))),
            "{key}= belongs in prexu-relay.service"
        );
    }
}

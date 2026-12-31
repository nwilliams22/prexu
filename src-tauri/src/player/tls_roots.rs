//! Windows ships with few root certificates and downloads the rest when a
//! program using its own TLS first needs one. mpv's OpenSSL only reads what is
//! already there, and WebView2 brings its own list, so on a new PC the first
//! HTTPS playback would fail certificate verification.
use std::{collections::HashSet, sync::Mutex, time::Duration};

static CHECKED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Connect once per server through Windows' TLS so it installs the root
/// certificate mpv is about to need. Best effort: mpv still verifies the
/// certificate itself and reports any failure.
pub(crate) async fn ensure_installed(url: &str) {
    let Some(origin) = https_origin(url) else {
        return;
    };
    let is_checked =
        |set: &Option<HashSet<String>>| set.as_ref().is_some_and(|s| s.contains(&origin));
    if is_checked(&CHECKED.lock().unwrap_or_else(|e| e.into_inner())) {
        return;
    }
    let result = async {
        reqwest::Client::builder()
            .use_native_tls()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()?
            .head(&origin)
            .send()
            .await
    }
    .await;
    match result {
        // Any status will do: the TLS handshake is what installs the root.
        Ok(_) => {
            let mut checked = CHECKED.lock().unwrap_or_else(|e| e.into_inner());
            checked.get_or_insert_default().insert(origin);
        }
        Err(e) => log::warn!(
            "[player:tls] root certificate check failed: {}",
            e.without_url()
        ),
    }
}

/// Scheme, host and port only, so the Plex token in the query is never sent.
fn https_origin(url: &str) -> Option<String> {
    let url = reqwest::Url::parse(url).ok()?;
    (url.scheme() == "https").then(|| url.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_https_origin_is_contacted() {
        assert_eq!(
            https_origin(
                "https://user:pw@1-2-3-4.abc.plex.direct:32400/library/file.mkv?X-Plex-Token=t"
            ),
            Some("https://1-2-3-4.abc.plex.direct:32400".into())
        );
        assert_eq!(https_origin("http://192.168.1.2:32400/file.mkv"), None);
        assert_eq!(https_origin("not a url"), None);
    }
}

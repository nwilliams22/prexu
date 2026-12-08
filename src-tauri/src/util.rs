//! Shared utility functions for the Prexu Tauri backend.

/// Milliseconds since the Unix epoch, for `t=<ms>` markers in log lines whose
/// consumers (scripts/hw-probe) need sub-second timing — the log's own
/// timestamps are second-precision (prexu-uf4m allocation-gap verdict).
///
/// Linux-gated: every caller (linux_compositor, the Linux popout commands)
/// is, and the Windows CI clippy gate runs `-D warnings` (prexu-tejj). Widen
/// the cfg when another platform grows a `t=` consumer.
#[cfg(target_os = "linux")]
pub fn epoch_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// Mask any X-Plex-Token query value in a URL, then truncate to 80 chars for
/// logging. Truncation alone is insufficient: with a short server URI the
/// token itself falls inside the truncation window.
///
/// Promoted from `player::commands::playback` so that `downloads` and the
/// proxy can share the same redaction logic without duplicating it.
pub fn redact_url(url: &str) -> String {
    mask_plex_tokens(url).chars().take(80).collect()
}

/// Mask every X-Plex-Token query value in free text without truncating it.
/// For log lines that are not themselves URLs but may embed one (mpv's own
/// warnings quote the stream URL when a network open fails).
pub fn mask_plex_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    loop {
        match rest.to_ascii_lowercase().find("x-plex-token=") {
            Some(idx) => {
                let val_start = idx + "x-plex-token=".len();
                out.push_str(&rest[..val_start]);
                out.push_str("***");
                let after = &rest[val_start..];
                // A value ends at the next query separator, or — in free
                // text — at whitespace or a closing quote.
                rest = match after.find(|c: char| c == '&' || c.is_whitespace() || c == '"' || c == '\'') {
                    Some(end) => &after[end..],
                    None => "",
                };
            }
            None => {
                out.push_str(rest);
                break;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{mask_plex_tokens, redact_url};

    #[test]
    fn mask_plex_tokens_keeps_surrounding_text_untruncated() {
        let line = "Failed to open http://10.0.0.2:32400/library/parts/7/file.mkv?X-Plex-Token=secret123 (network error) and more trailing text that runs well past eighty characters";
        let out = mask_plex_tokens(line);
        assert!(!out.contains("secret123"));
        assert!(out.contains("X-Plex-Token=*** (network error)"));
        assert!(out.ends_with("past eighty characters"));
    }

    #[test]
    fn masks_token_value() {
        assert_eq!(
            redact_url("http://192.168.1.5:32400/library/parts/1/file.mkv?X-Plex-Token=supersecret"),
            "http://192.168.1.5:32400/library/parts/1/file.mkv?X-Plex-Token=***"
        );
    }

    #[test]
    fn masks_mid_query_token_and_preserves_trailing_params() {
        assert_eq!(
            redact_url("http://h/p?a=1&x-plex-token=abc&b=2"),
            "http://h/p?a=1&x-plex-token=***&b=2"
        );
    }

    #[test]
    fn passes_through_url_with_no_token() {
        assert_eq!(redact_url("http://h/path?foo=bar"), "http://h/path?foo=bar");
    }

    #[test]
    fn truncates_to_80_chars() {
        // Long URL — result must be exactly 80 chars.
        let long = format!("http://h/{}?X-Plex-Token=t", "x".repeat(100));
        let out = redact_url(&long);
        assert_eq!(out.chars().count(), 80);
    }

    #[test]
    fn no_panic_on_multibyte_truncation() {
        let long = format!("http://h/{}?X-Plex-Token=t", "é".repeat(100));
        let out = redact_url(&long);
        assert_eq!(out.chars().count(), 80);
    }

    #[test]
    fn token_only_url_is_redacted() {
        // Minimal URL where the token would be fully visible without redaction.
        let url = "http://s/p?X-Plex-Token=mysecrettoken123";
        let out = redact_url(url);
        assert!(!out.contains("mysecrettoken123"), "token must not appear in output");
        assert!(out.contains("X-Plex-Token=***"));
    }
}

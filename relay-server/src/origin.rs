//! Browser `Origin` allowlist for the WebSocket upgrade and CORS.
//!
//! Prexu opens the relay socket from its Tauri webview, so a browser-sent
//! `Origin` is always one of the app's own origins. Any other web page could
//! otherwise open `/ws` from a user's browser. Auth is a Plex token sent in a
//! message (not a cookie), so this is defence in depth, not a credential fix.
//!
//! A request with no `Origin` header is allowed: non-browser clients
//! (CLI tools, tests, health probes) do not send one and cannot be
//! constrained by it anyway.

use axum::http::{header::ORIGIN, HeaderMap, HeaderValue};

/// Origins the Prexu webview uses on each platform.
pub const ALLOWED_ORIGINS: &[&str] = &[
    // macOS / Linux webview (custom protocol).
    "tauri://localhost",
    // Windows / Android webview: Tauri v2 default and `useHttpsScheme`.
    "http://tauri.localhost",
    "https://tauri.localhost",
    // `tauri dev` serves the frontend from the Vite dev server.
    "http://localhost:1420",
];

/// Parsed allowlist for the CORS layer.
pub fn allowed_origin_values() -> Vec<HeaderValue> {
    ALLOWED_ORIGINS
        .iter()
        .map(|o| HeaderValue::from_static(o))
        .collect()
}

/// Whether a request's `Origin` header (if any) is allowed.
pub fn origin_allowed(headers: &HeaderMap) -> bool {
    let mut values = headers.get_all(ORIGIN).iter();
    match (values.next(), values.next()) {
        (None, _) => true,
        (Some(value), None) => value
            .to_str()
            .map(|o| ALLOWED_ORIGINS.contains(&o))
            .unwrap_or(false),
        // More than one Origin header is never sent by a browser.
        (Some(_), Some(_)) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_origin(values: &[&str]) -> HeaderMap {
        let mut h = HeaderMap::new();
        for v in values {
            h.append(ORIGIN, HeaderValue::from_str(v).unwrap());
        }
        h
    }

    #[test]
    fn absent_origin_is_allowed() {
        assert!(origin_allowed(&HeaderMap::new()));
    }

    #[test]
    fn app_origins_are_allowed() {
        for o in ALLOWED_ORIGINS {
            assert!(origin_allowed(&with_origin(&[o])), "{o}");
        }
    }

    #[test]
    fn foreign_and_lookalike_origins_are_rejected() {
        for o in [
            "https://evil.example",
            "null",
            "http://tauri.localhost.evil.example",
            "tauri://localhost:1",
            "http://localhost:1421",
            "TAURI://LOCALHOST",
        ] {
            assert!(!origin_allowed(&with_origin(&[o])), "{o}");
        }
    }

    #[test]
    fn duplicate_origin_headers_are_rejected() {
        assert!(!origin_allowed(&with_origin(&[
            "tauri://localhost",
            "tauri://localhost"
        ])));
    }
}

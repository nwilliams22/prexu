mod window_fit;
mod wake_lock;
#[cfg(target_os = "windows")]
mod window_work_area;
mod downloads;
mod probe_environment;
#[cfg(debug_assertions)]
mod probe_script;
#[cfg(debug_assertions)]
mod probe_bootstrap;
#[cfg(debug_assertions)]
mod probe_events;
#[cfg(debug_assertions)]
mod probe_commands;
#[cfg(all(debug_assertions, any(target_os = "windows", target_os = "linux")))]
mod probe_snapshot;
// The native libmpv player compiles on Windows (wid/HWND + DirectComposition)
// and Linux (render API + GtkGLArea under the transparent WebKitWebView — see
// docs/adr-native-player-render-api.md, prexu-axj4.3). macOS compiles the
// command surface and AppKit compositor; HTML5 remains its default.
// Other targets omit libmpv (see Cargo.toml per-target dependency tables).
#[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
mod player;
mod system_hints;
mod util;
#[cfg(target_os = "linux")]
mod webkit_stability;
#[cfg(any(target_os = "linux", test))]
mod webview_watchdog;

use tauri_plugin_log::{Target, TargetKind};
use tauri::{AppHandle, Manager};
#[cfg(target_os = "linux")]
use tauri::Emitter;
use std::io::{BufRead, BufReader, Read as StdRead, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

// ── Local HTTP proxy for HLS streaming ──
//
// Runs a lightweight TCP server on 127.0.0.1 that proxies requests
// to the Plex server. hls.js makes normal HTTP requests to localhost,
// the proxy forwards them to Plex with authentication, and streams
// the response back over TCP. Zero IPC overhead for binary segment data.

struct ProxyState {
    port: Mutex<Option<u16>>,
    server_url: Arc<Mutex<String>>,
    token: Arc<Mutex<String>>,
    downloads_dir: Arc<Mutex<Option<String>>>,
}

impl ProxyState {
    fn new() -> Self {
        Self {
            port: Mutex::new(None),
            server_url: Arc::new(Mutex::new(String::new())),
            token: Arc::new(Mutex::new(String::new())),
            downloads_dir: Arc::new(Mutex::new(None)),
        }
    }
}

/// Show the main window. Called from the frontend once React has painted
/// its first frame (App.tsx useLayoutEffect). The window is created with
/// `visible: false` in tauri.conf.json so it stays hidden until content
/// has rendered, avoiding the "transparent window shows desktop pixels
/// before chrome paints" flash (prexu-vs5). Idempotent — calling on an
/// already-visible window is a no-op.
///
/// Also kicks off a one-shot mpv warmup (prexu-204): on first call, a
/// background thread invokes `PlayerState::ensure_init` so the hwdec
/// probe + DXGI swapchain build are paid here instead of on the user's
/// first Play. Idempotent via the underlying ensure_init mutex — if the
/// frontend ever invokes app_ready more than once, the second warmup
/// call short-circuits at the `guard.is_some()` check.
#[tauri::command]
fn app_ready(app: AppHandle, painted: Option<bool>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let ready = painted.unwrap_or(true);
        player::macos_compositor::set_startup_opacity(&app, if ready { 1.0 } else { 0.0 })?;
        if !ready {
            if let Some(window) = app.get_webview_window("main") {
                log::info!("[player:macos] frontend mounted; showing at alpha=0 to permit webview paint");
                window.show().map_err(|e| format!("show failed: {e}"))?;
            }
            return Ok(());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = painted;
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(target_os = "macos")]
        log::info!(
            "[player:macos] t={} webview readiness={} visible_before_reveal={}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
            if painted == Some(true) { "paint-boundary" } else { "committed-fallback" },
            window.is_visible().unwrap_or(false),
        );
        log::info!("[setup] app_ready — frontend signalled first paint; showing window");
        window.show().map_err(|e| format!("show failed: {e}"))?;
        let _ = window.set_focus();
    }

    // Probe play requires an absent handle before each new session. Preserve
    // that boundary; ordinary startup retains its cold-start optimization.
    #[cfg(debug_assertions)]
    if app.try_state::<probe_commands::FixturePort>().is_some() {
        return Ok(());
    }

    // Warmup: pre-create the libmpv handle on a background thread so the
    // user's first Play skips the hwdec probe + VO selection (~12 s
    // observed on a cold Win11 boot). The handle stays parked in
    // PlayerState; player_load_url's ensure_init is a no-op when it runs
    // after warmup completes.
    //
    // Linux (prexu-0szx.10): same win. ensure_init marshals the render-
    // context bind onto the GTK main thread internally (attach_mpv), so a
    // background warmup thread is safe; the warmed idle mpv renders
    // nothing (pump gate stays quiescent until a file loads) and the
    // first-frame reveal only arms at PlaybackRestart, so the loading
    // choreography is untouched.
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        let warmup_handle = app.clone();
        std::thread::spawn(move || {
            let start = std::time::Instant::now();
            let state = warmup_handle.state::<player::PlayerState>();
            log::info!("[player:warmup] starting (cold-start hwdec probe)");
            match state.ensure_init(&warmup_handle) {
                Ok(()) => log::info!(
                    "[player:warmup] complete in {} ms",
                    start.elapsed().as_millis()
                ),
                Err(e) => log::warn!(
                    "[player:warmup] failed after {} ms: {} — first Play will pay the init cost",
                    start.elapsed().as_millis(),
                    e
                ),
            }
        });
    }

    Ok(())
}

/// Validate that a server URL looks like a legitimate Plex server.
/// Accepts http/https URLs only — rejects file://, ftp://, etc.
pub fn validate_server_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|e| format!("Invalid server URL: {}", e))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => return Err(format!("Unsupported URL scheme: {}", scheme)),
    }
    let host = parsed.host_str().ok_or("Server URL has no host")?;
    // Block well-known metadata endpoints (cloud provider SSRF targets)
    if host == "169.254.169.254" || host == "metadata.google.internal" {
        return Err("Blocked: cloud metadata endpoint".into());
    }
    Ok(())
}

/// Start (or reuse) the local HTTP proxy. Returns the port number.
/// Called from JS before HLS playback begins.
#[tauri::command]
fn start_proxy(
    server_url: String,
    token: String,
    state: tauri::State<'_, ProxyState>,
) -> Result<u16, String> {
    // Validate server URL before storing
    validate_server_url(&server_url)?;

    // Always update the server URL and token (user may switch servers)
    *state.server_url.lock().map_err(|e| format!("Lock poisoned: {}", e))? = server_url;
    *state.token.lock().map_err(|e| format!("Lock poisoned: {}", e))? = token;

    // If proxy is already running, reuse it
    let mut port_guard = state.port.lock().map_err(|e| format!("Lock poisoned: {}", e))?;
    if let Some(port) = *port_guard {
        return Ok(port);
    }

    // Bind to a random available port on localhost
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Failed to bind proxy: {}", e))?;
    let port = listener.local_addr()
        .map_err(|e| format!("Failed to get proxy address: {}", e))?.port();

    // Resolve downloads directory for local file serving
    {
        let mut dl_dir = state.downloads_dir.lock().map_err(|e| format!("Lock poisoned: {}", e))?;
        if dl_dir.is_none() {
            let dir = downloads::relocation::configured_directory()?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            *dl_dir = Some(dir.to_string_lossy().to_string());
        }
    }

    let server_url_ref = state.server_url.clone();
    let token_ref = state.token.clone();
    let downloads_dir_ref = state.downloads_dir.clone();

    thread::spawn(move || {
        let client = match reqwest::blocking::Client::builder().build() {
            Ok(c) => c,
            Err(e) => {
                log::error!("[Proxy] Failed to build HTTP client: {}", e);
                return;
            }
        };

        for stream in listener.incoming().flatten() {
            let su = server_url_ref.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let tk = token_ref.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let dl = downloads_dir_ref.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let client = client.clone();
            thread::spawn(move || {
                if let Err(e) = handle_proxy_request(stream, &su, &tk, &client, dl.as_deref()) {
                    // Redact before logging: the error string may contain the
                    // target URL (including X-Plex-Token) from reqwest's Display.
                    log::error!("[Proxy] Request error: {}", crate::util::redact_url(&e.to_string()));
                }
            });
        }
    });

    *port_guard = Some(port);
    log::info!("[Proxy] Started on 127.0.0.1:{}", port);
    Ok(port)
}

fn handle_proxy_request(
    mut stream: TcpStream,
    server_url: &str,
    token: &str,
    client: &reqwest::blocking::Client,
    downloads_dir: Option<&str>,
) -> Result<(), Box<dyn std::error::Error>> {
    // Set a read timeout so we don't hang on bad connections
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10)))?;

    let reader = BufReader::new(&stream);
    let mut lines = reader.lines();

    // Parse request line: "GET /path/to/resource HTTP/1.1"
    let request_line = lines
        .next()
        .ok_or("No request line")??;
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        write_error(&mut stream, 400, "Bad Request")?;
        return Ok(());
    }
    let method = parts[0];
    let path = parts[1];

    // Read headers (capture Range header if present)
    let mut range_header: Option<String> = None;
    for line in &mut lines {
        let line = line?;
        if line.is_empty() {
            break;
        }
        // Zero-allocation case-insensitive prefix check; `get` (not slicing)
        // so a malformed multi-byte header line can't panic the connection
        // thread on a non-char-boundary.
        if line.get(..6).is_some_and(|p| p.eq_ignore_ascii_case("range:")) {
            range_header = Some(line[6..].trim().to_string());
        }
    }

    // Handle CORS preflight
    if method == "OPTIONS" {
        let response = "HTTP/1.1 200 OK\r\n\
            Access-Control-Allow-Origin: https://tauri.localhost\r\n\
            Access-Control-Allow-Methods: GET, OPTIONS\r\n\
            Access-Control-Allow-Headers: Range, Content-Type\r\n\
            Content-Length: 0\r\n\
            \r\n";
        stream.write_all(response.as_bytes())?;
        return Ok(());
    }

    // Serve local downloaded files via /local/{ratingKey}
    if let Some(rating_key) = path.strip_prefix("/local/") {
        // Guard against path traversal: `join("..")` / an absolute rating_key
        // escapes the downloads dir and would read files anywhere on disk.
        // Reuse the same validator the download sinks use. Log the reason only,
        // never the raw value (log-injection risk).
        if let Err(reason) = crate::downloads::validate_path_component(rating_key) {
            log::warn!("[Proxy] rejected /local request: invalid rating_key — {}", reason);
            write_error(&mut stream, 400, "Bad Request")?;
            return Ok(());
        }
        if let Some(dl_dir) = downloads_dir {
            let item_dir = std::path::Path::new(dl_dir).join(rating_key);
            // Find the first non-.part file
            if let Ok(entries) = std::fs::read_dir(&item_dir) {
                for entry in entries.flatten() {
                    let file_path = entry.path();
                    if file_path.is_file() && !file_path.to_string_lossy().ends_with(".part") {
                        // Serve the local file
                        let mut file = std::fs::File::open(&file_path)?;
                        let metadata = file.metadata()?;
                        let file_size = metadata.len();
                        let ext = file_path.extension().and_then(|e| e.to_str()).unwrap_or("");
                        let content_type = match ext {
                            "mp4" | "m4v" => "video/mp4",
                            "mkv" => "video/x-matroska",
                            "avi" => "video/x-msvideo",
                            "mov" => "video/quicktime",
                            _ => "application/octet-stream",
                        };

                        // Handle Range requests for seeking. Streamed with a
                        // fixed buffer (prexu-0szx.2): the old path ignored
                        // the requested end and read start→EOF into ONE Vec —
                        // a seek near the start of a multi-GB remux allocated
                        // gigabytes and could OOM the process.
                        if let Some(ref range) = range_header {
                            if let Some((start, end)) = parse_range(range, file_size) {
                                let length = end - start + 1;
                                use std::io::Seek;
                                file.seek(std::io::SeekFrom::Start(start))?;
                                let header = format!(
                                    "HTTP/1.1 206 Partial Content\r\n\
                                     Content-Type: {}\r\n\
                                     Content-Length: {}\r\n\
                                     Content-Range: bytes {}-{}/{}\r\n\
                                     Accept-Ranges: bytes\r\n\
                                     Access-Control-Allow-Origin: https://tauri.localhost\r\n\
                                     Connection: close\r\n\r\n",
                                    content_type, length, start, end, file_size
                                );
                                stream.write_all(header.as_bytes())?;
                                stream_body(&mut file, &mut stream, Some(length))?;
                                stream.flush()?;
                                return Ok(());
                            }
                        }

                        // Full file response — streamed, never buffered whole.
                        let header = format!(
                            "HTTP/1.1 200 OK\r\n\
                             Content-Type: {}\r\n\
                             Content-Length: {}\r\n\
                             Accept-Ranges: bytes\r\n\
                             Access-Control-Allow-Origin: https://tauri.localhost\r\n\
                             Connection: close\r\n\r\n",
                            content_type, file_size
                        );
                        stream.write_all(header.as_bytes())?;
                        stream_body(&mut file, &mut stream, Some(file_size))?;
                        stream.flush()?;
                        return Ok(());
                    }
                }
            }
            write_error(&mut stream, 404, "Downloaded file not found")?;
            return Ok(());
        }
        write_error(&mut stream, 404, "Downloads directory not configured")?;
        return Ok(());
    }

    // Build target URL: server_url + path (which includes query string)
    let target_url = if !path.contains("X-Plex-Token=") {
        let sep = if path.contains('?') { "&" } else { "?" };
        format!("{}{}{}{}{}", server_url, path, sep, "X-Plex-Token=", token)
    } else {
        format!("{}{}", server_url, path)
    };

    // Build the outgoing request
    let mut req = client.get(&target_url);
    if let Some(ref range) = range_header {
        req = req.header("Range", range.as_str());
    }

    // Execute the request to Plex.
    // Strip the URL from any reqwest error before propagating — the URL
    // contains X-Plex-Token and must not appear in logs or error strings.
    let resp = req.send().map_err(|e| Box::new(e.without_url()) as Box<dyn std::error::Error>)?;

    let status = resp.status();
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let content_range = resp
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    // Relay the body as it downloads (prexu-0szx.2). The old code buffered
    // the ENTIRE upstream response (`resp.bytes()`) before writing a single
    // byte to the WebView — every HLS segment paid full-download latency
    // with zero download/upload overlap. `reqwest::blocking::Response`
    // implements `Read`, so we stream through a fixed buffer instead.
    //
    // Content-Length is forwarded from upstream when known; when Plex sends
    // a chunked/unsized body we omit it — every response already sends
    // `Connection: close`, so the body is validly EOF-delimited (HTTP/1.1).
    let content_length = resp.content_length();

    let mut header = format!(
        "HTTP/1.1 {} {}\r\n\
         Content-Type: {}\r\n\
         Access-Control-Allow-Origin: https://tauri.localhost\r\n\
         Connection: close\r\n",
        status.as_u16(),
        status.canonical_reason().unwrap_or(""),
        content_type,
    );
    if let Some(len) = content_length {
        header.push_str(&format!("Content-Length: {}\r\n", len));
    }
    if let Some(cr) = content_range {
        header.push_str(&format!("Content-Range: {}\r\n", cr));
    }
    header.push_str("\r\n");

    stream.write_all(header.as_bytes())?;
    let mut resp = resp;
    // An upstream read error past this point can only truncate the body —
    // the status line is already on the wire. With Content-Length present
    // the client detects the truncation; either way the connection closes.
    stream_body(&mut resp, &mut stream, None)?;
    stream.flush()?;

    Ok(())
}

/// Fixed relay-buffer size for [`stream_body`]. Large enough that a LAN-rate
/// media stream doesn't burn syscalls, small enough to be irrelevant next to
/// a single video segment.
const PROXY_STREAM_BUF: usize = 256 * 1024;

/// Copy `len` bytes (or until EOF when `len` is `None`) from `reader` to
/// `writer` through one fixed heap buffer. Returns the bytes copied. This is
/// the memory-bounded replacement for the whole-body `Vec` reads the proxy
/// used to do (prexu-0szx.2): peak memory is `PROXY_STREAM_BUF` regardless
/// of body size, and the first byte reaches the client immediately.
fn stream_body(
    reader: &mut dyn StdRead,
    writer: &mut dyn Write,
    len: Option<u64>,
) -> std::io::Result<u64> {
    let mut buf = vec![0u8; PROXY_STREAM_BUF];
    let mut copied: u64 = 0;
    loop {
        let want = match len {
            Some(l) => {
                let remaining = l.saturating_sub(copied);
                if remaining == 0 {
                    break;
                }
                buf.len().min(remaining as usize)
            }
            None => buf.len(),
        };
        let n = reader.read(&mut buf[..want])?;
        if n == 0 {
            break; // EOF (short read against `len` = truncated source; caller's Content-Length exposes it)
        }
        writer.write_all(&buf[..n])?;
        copied += n as u64;
    }
    Ok(copied)
}

/// Parse a Range header (`bytes=S-E`, `bytes=S-`, or suffix `bytes=-N`)
/// against `file_size`. Returns the INCLUSIVE `(start, end)` byte pair, with
/// `end` clamped to the last byte, or `None` when unparseable/unsatisfiable
/// (caller then serves the full file as 200). Replaces the old
/// `parse_range_start`, which ignored the requested end entirely — the
/// response always ran to EOF no matter what the client asked for.
fn parse_range(range: &str, file_size: u64) -> Option<(u64, u64)> {
    let range = range.trim();
    let spec = range.strip_prefix("bytes=")?;
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        // Suffix form: last N bytes.
        let n = end_s.parse::<u64>().ok()?;
        if n == 0 || file_size == 0 {
            return None;
        }
        let start = file_size.saturating_sub(n);
        return Some((start, file_size - 1));
    }
    let start = start_s.parse::<u64>().ok()?;
    if start >= file_size {
        return None;
    }
    let end = if end_s.is_empty() {
        file_size - 1
    } else {
        end_s.parse::<u64>().ok()?.min(file_size - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn write_error(
    stream: &mut TcpStream,
    status: u16,
    message: &str,
) -> Result<(), std::io::Error> {
    let response = format!(
        "HTTP/1.1 {} {}\r\n\
         Content-Type: text/plain\r\n\
         Content-Length: {}\r\n\
         Access-Control-Allow-Origin: https://tauri.localhost\r\n\
         Connection: close\r\n\
         \r\n\
         {}",
        status, message, message.len(), message
    );
    stream.write_all(response.as_bytes())?;
    stream.flush()
}

// ── App entry point ──

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // GTK uses the program name as the Wayland app_id and X11 WM_CLASS.
    // Match Tauri's product-name-based Prexu.desktop before GTK initializes.
    #[cfg(target_os = "linux")]
    glib::set_prgname(Some("Prexu"));

    let probe_paths = probe_environment::paths(probe_environment::KEYS.map(std::env::var_os))
        .unwrap_or_else(|code| {
            eprintln!("{code}");
            std::process::exit(2);
        });
    let probe_active = probe_paths.is_some();
    #[cfg(debug_assertions)]
    let probe = probe_paths.map(|startup| {
        let [script, state, output] = startup.paths;
        // WKWebView isolation has not been established. Refuse before stores
        // or webviews exist rather than risk opening the user's profile.
        if !cfg!(any(target_os = "linux", target_os = "windows")) {
            eprintln!("unsupported_action");
            std::process::exit(2);
        }
        let prepared = probe_bootstrap::prepare(&script, &state, &output).unwrap_or_else(|code| {
            eprintln!("{code}");
            std::process::exit(2);
        });
        (prepared, startup.fixture_port)
    });

    // Linux/Wayland: we previously force-set WEBKIT_DISABLE_DMABUF_RENDERER=1
    // here (prexu-z5mz: webkit2gtk's DMABUF renderer crashed at webview creation
    // on Wayland/NVIDIA — "Error 71 (Protocol error)"). That force is REMOVED
    // for the native player (prexu-axj4.3): WebKitGTK's fallback (non-DMABUF)
    // renderer does not clear a TRANSPARENT webview's retained composite, so
    // every repaint re-blends onto stale pixels — video/controls progressively
    // darken to black within seconds and "hidden" chrome lingers as ghost
    // pixels. With the DMABUF renderer enabled the transparent webview
    // composites correctly over the mpv GtkGLArea (verified on the z5mz box
    // itself: webkit2gtk 2.52.3 + NVIDIA 595.71.05 no longer crash — flat
    // luminance over 60 s, source-accurate brightness). Users on stacks where
    // the old crash persists can still export WEBKIT_DISABLE_DMABUF_RENDERER=1
    // (the env var is respected by WebKit directly), at the cost of the
    // native-player compositing defect — the HTML5 engine remains the fallback.

    // Security (Path C3d): drop CWD/PATH from the process DLL search order
    // before anything loads a third-party DLL — defeats DLL planting/sideloading
    // for ANGLE and every other dynamically-loaded module. Keeps app dir +
    // System32 so libmpv/WebView2 still resolve.
    #[cfg(target_os = "windows")]
    player::angle_loader::harden_dll_search_path();

    // Path C3c (prexu-60mz.3): composition hosting is unconditional on Windows.
    // Must run BEFORE the config `main` window is built (inside Builder::run
    // below), on this same main thread, so the vendored-wry opt-in is consumed
    // by that window's webview. The DComp tree is then attached in `.setup()`
    // once the HWND exists.
    #[cfg(target_os = "windows")]
    player::composition_host::request_hosting();

    // Linux native player (prexu-axj4.3): opt the main webview into a
    // TRANSPARENT background at creation time via the vendored-wry fork. Same
    // placement discipline as the Windows request_hosting() above: must run on
    // this thread before the config `main` window (and its webview) is built
    // inside Builder::run. Creation-time is the load-bearing call — it fixes
    // the WebKitWebView's compositing/opaque-region state before the widget
    // realizes, so GTK composites the webview OVER the mpv GtkGLArea with true
    // alpha instead of re-blending a stale opaque-retained surface
    // (progressive video dimming). The TOPLEVEL window stays transparent:false
    // (tauri.linux.conf.json — Wayland-bleed, prexu-duna); only the webview
    // WIDGET goes transparent.
    // Diagnostic modes (prexu-41cw/nfx6 experiment switches, made permanent):
    // PREXU_STOCK_WEBVIEW=1 — no creation-time transparency AND no compositor
    // (fully stock webview; the nfx6 explicit-sync crash repro).
    // PREXU_NO_COMPOSITOR=1 — transparent webview, no overlay/reparent (the
    // 41cw resize-baseline config; native player fails soft to HTML5).
    //
    // prexu-nfx6 explicit-sync guard: these modes crash instantly on
    // KWin+NVIDIA (Gdk Error 71). Root cause (WAYLAND_DEBUG, 2026-07-15,
    // webkit2gtk 2.52.4 / driver 595.84 / egl-wayland2 1.0.1 / KWin 6.7.2):
    // GTK3 software-paints the toplevel via wl_shm while WebKit's EGL init
    // makes egl-wayland2 register a wp_linux_drm_syncobj surface on the SAME
    // wl_surface — from then on every buffer commit must carry an acquire
    // point, so GDK's next SHM commit (GTK3 predates explicit sync) is a
    // fatal protocol error. The normal compositor mode is structurally
    // immune: the GLArea keeps every commit on the EGL path. Fix: fall back
    // to implicit sync at the NVIDIA EGL layer for these modes only, set
    // BEFORE anything connects to Wayland. An explicit user value wins.
    #[cfg(target_os = "linux")]
    {
        let diagnostic_mode = std::env::var_os("PREXU_STOCK_WEBVIEW").is_some()
            || std::env::var_os("PREXU_NO_COMPOSITOR").is_some();
        if needs_explicit_sync_guard(
            diagnostic_mode,
            std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_some(),
        ) {
            std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
        }
        if std::env::var_os("PREXU_STOCK_WEBVIEW").is_none() {
            wry::set_pending_webview_transparency(true);
        }
        // prexu-eokk: WebKitGTK 2.54 deadlock mitigations; must run before
        // the first web context / webview is created.
        webkit_stability::install();
    }

    // Per-session log file (prexu-0pkf): rotate the previous run's log BEFORE
    // the log plugin opens its LogDir target inside Builder::run — after that
    // the file is held open. Result: <productName>.log holds ONLY the current
    // session; the previous session survives as <productName>.prev.log; never
    // more than two files. Caveat: a second app instance rotates the live log
    // before the single-instance plugin turns it away (plugins init later) —
    // the running instance keeps writing to the renamed file, so nothing is
    // lost, but current/prev swap roles until the next clean start.
    let context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    let context = {
        let mut context = context;
        if let Some((probe, _)) = &probe {
            context.config_mut().app.app_directories_override = Some(
                tauri::utils::config::AppDirectoriesOverride::Root(probe.state_dir.clone()),
            );
        }
        context
    };
    let session_log_note = if probe_active {
        "[setup] isolated probe session — default log rotation skipped".to_string()
    } else {
        let name = context
            .config()
            .product_name
            .clone()
            .unwrap_or_else(|| "app".into());
        match app_log_dir(&context.config().identifier).map(|d| rotate_session_log(&d, &name)) {
            Some(true) => format!("[setup] fresh session log — previous run kept as {name}.prev.log"),
            Some(false) => "[setup] fresh session log — no previous log to rotate".to_string(),
            None => "[setup] session-log rotation skipped — no log dir resolved".to_string(),
        }
    };

    let builder = tauri::Builder::default()
        .manage(ProxyState::new())
        .manage(downloads::DownloadManager::new());
    #[cfg(debug_assertions)]
    let builder = if let Some((probe, fixture_port)) = probe {
        let events = probe_events::Events::new(probe.script, probe.events).unwrap_or_else(|code| {
            eprintln!("{code}");
            std::process::exit(2);
        });
        builder
            .manage(Mutex::new(events))
            .manage(probe_commands::FixturePort(fixture_port))
    } else {
        builder
    };
    let builder = if probe_active {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // If a second instance is launched, focus the existing window
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
                let _ = window.unminimize();
            }
        }))
    };
    let builder = builder.plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .level_for("app_lib::player", if cfg!(debug_assertions) {
                    log::LevelFilter::Trace
                } else {
                    log::LevelFilter::Debug
                })
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                .max_file_size(20_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                .build(),
        )
        .plugin({
            let builder = tauri_plugin_window_state::Builder::default();
            // The plugin otherwise shows even a fresh hidden window before
            // WKWebView paints. On macOS, app_ready owns the initial reveal.
            #[cfg(target_os = "macos")]
            let builder = builder.with_state_flags(
                tauri_plugin_window_state::StateFlags::all()
                    - tauri_plugin_window_state::StateFlags::VISIBLE,
            );
            builder.build()
        })
        // After window-state: corrects a tiled/pop-out/fullscreen size the
        // plugin just saved on exit (BAD-725). Order matters.
        .plugin(window_fit::exit_plugin())
        .plugin(wake_lock::plugin())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::default().build());

    // PlayerState owns the libmpv handle on Windows/Linux; macOS stays uninitialized.
    #[cfg(any(target_os = "windows", target_os = "linux", target_os = "macos"))]
    let builder = builder.manage(player::PlayerState::new());

    // All desktop targets register the player_* contract. macOS reports
    // available=false and rejects native initialization until its compositor
    // lands. Other targets omit the commands and use HTML5.
    #[cfg(target_os = "windows")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        wake_lock::playback_set_awake,
        player::composition_host::ime_set_composing,
        #[cfg(debug_assertions)]
        probe_commands::probe_driver,
        start_proxy,
        app_ready,
        system_hints::get_hardware_hints,
        downloads::get_downloads_dir,
        downloads::relocation::choose_downloads_folder,
        downloads::relocation::move_downloads_folder,
        downloads::get_download_storage,
        downloads::open_downloads_dir,
        downloads::download_media,
        downloads::cancel_download,
        downloads::control_download_queue,
        downloads::delete_download,
        downloads::get_local_file_path,
        player::commands::player_load_url,
        player::commands::player_play,
        player::commands::player_pause,
        player::commands::player_seek,
        player::commands::player_set_volume,
        player::commands::player_set_playback_rate,
        player::commands::player_set_muted,
        player::commands::player_set_audio_track,
        player::commands::player_set_sub_track,
        player::commands::player_load_external_sub,
        player::commands::player_set_sub_margin_y,
        player::commands::player_set_audio_delay_ms,
        player::commands::player_set_af_chain,
        player::commands::player_apply_sub_style,
        player::commands::player_set_timeline_context,
        player::commands::player_clear_timeline_context,
        player::commands::player_unload,
        player::commands::player_stop,
        player::commands::player_set_fullscreen,
        player::commands::player_engine_status,
        player::commands::player_enter_popout,
        player::commands::player_exit_popout,
        player::commands::player_enter_minimize,
        player::commands::player_exit_minimize,
        player::commands::player_update_mini_geometry,
    ]);
    // Linux native player (prexu-axj4.3): the render-API player exposes the same
    // playback command surface as Windows, plus the in-window minimize commands
    // (prexu-axj4.5 — implemented via mpv's video-margin-ratio-* properties,
    // no separate host window to reposition; see `player::linux_compositor`
    // and `player::commands::minimize`) and the pop-out commands
    // (prexu-axj4.10 — main-window morph via Tauri/GTK ops; X11 full parity,
    // Wayland floats without placement/keep-above, see `commands::popout`).
    // Fullscreen maps to a plain Tauri window toggle (no host geometry).
    // `player_engine_status` + `player://engine-failed` are the
    // HTML5-fallback probe contract with the TS side. macOS registers the
    // same surface here with explicit unavailable windowing stubs.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        wake_lock::playback_set_awake,
        #[cfg(debug_assertions)]
        probe_commands::probe_driver,
        start_proxy,
        app_ready,
        system_hints::get_hardware_hints,
        downloads::get_downloads_dir,
        downloads::relocation::choose_downloads_folder,
        downloads::relocation::move_downloads_folder,
        downloads::get_download_storage,
        downloads::open_downloads_dir,
        downloads::download_media,
        downloads::cancel_download,
        downloads::control_download_queue,
        downloads::delete_download,
        downloads::get_local_file_path,
        player::commands::player_load_url,
        player::commands::player_play,
        player::commands::player_pause,
        player::commands::player_seek,
        player::commands::player_set_volume,
        player::commands::player_set_playback_rate,
        player::commands::player_set_muted,
        player::commands::player_set_audio_track,
        player::commands::player_set_sub_track,
        player::commands::player_load_external_sub,
        player::commands::player_set_sub_margin_y,
        player::commands::player_set_audio_delay_ms,
        player::commands::player_set_af_chain,
        player::commands::player_apply_sub_style,
        player::commands::player_set_timeline_context,
        player::commands::player_clear_timeline_context,
        player::commands::player_unload,
        player::commands::player_stop,
        player::commands::player_set_fullscreen,
        player::commands::player_engine_status,
        player::commands::player_enter_popout,
        player::commands::player_exit_popout,
        player::commands::player_enter_minimize,
        player::commands::player_exit_minimize,
        player::commands::player_update_mini_geometry,
    ]);
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        wake_lock::playback_set_awake,
        #[cfg(debug_assertions)]
        probe_commands::probe_driver,
        start_proxy,
        app_ready,
        system_hints::get_hardware_hints,
        downloads::get_downloads_dir,
        downloads::relocation::choose_downloads_folder,
        downloads::relocation::move_downloads_folder,
        downloads::get_download_storage,
        downloads::open_downloads_dir,
        downloads::download_media,
        downloads::cancel_download,
        downloads::control_download_queue,
        downloads::delete_download,
        downloads::get_local_file_path,
    ]);

    builder
        .setup(move |app| {
            #[cfg(target_os = "linux")]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(error) = app.deep_link().register_all() {
                    log::warn!("[watch:invite] could not register invite scheme: {error}");
                }
            }
            // First line of every session log — states the rotation outcome
            // (the rotation itself ran pre-logger at the top of run()).
            log::info!("{session_log_note}");
            if let Some(window) = app.get_webview_window("main") {
                // Boot size guard (prexu-jlqt): re-assert the configured
                // minimum. The actual below-min boot shrink happens at the
                // GTK layer during linux_compositor::install's reparent and
                // is INVISIBLE to tao (inner_size keeps reporting the
                // pre-shrink value; no Resized event fires — verified
                // 2026-07-12), so detection + repair live in
                // linux_compositor.rs next to the reparent. This tao-level
                // floor still covers non-reparent paths on all platforms.
                let _ = window.set_min_size(Some(tauri::LogicalSize::new(
                    BOOT_MIN_SIZE.0 as f64,
                    BOOT_MIN_SIZE.1 as f64,
                )));

                #[cfg(target_os = "windows")]
                window_work_area::fit(&window);
                // BAD-725: keep the restored size inside the monitor the
                // window opens on, and never save a tiled/pop-out size.
                #[cfg(target_os = "macos")]
                window_fit::fit_macos(&window);
                window_fit::track_main_window(&window);

                // Window is `visible: false` in tauri.conf.json. We do NOT
                // call window.show() here — the frontend invokes
                // app_ready once React has painted its first frame
                // (prexu-vs5). Without that handshake the user sees the
                // OS window frame appear over a transparent client area
                // for the duration of the WebView's HTML-parse + CSS
                // load + first React commit.
                //
                // Safety net: if the frontend never signals (broken
                // bundle, JS error before mount, etc.), show the window
                // after 3 s on Windows/Linux. macOS keeps the window hidden
                // until app_ready: showing its unpainted transparent webview
                // exposes the desktop. A delayed frontend is logged below.
                let app_handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(3000));
                    if let Some(w) = app_handle.get_webview_window("main") {
                        if !w.is_visible().unwrap_or(true) {
                            log::warn!("[setup] frontend has not invoked app_ready within 3 s");
                            // A transparent WKWebView has nothing to display
                            // before first paint. Keep macOS hidden until the
                            // handshake instead of exposing the desktop.
                            #[cfg(not(target_os = "macos"))]
                            let _ = w.show();
                        }
                    }
                });

                #[cfg(target_os = "macos")]
                {
                    player::macos_compositor::install(&window, app.handle().clone());
                    let handle = app.handle().clone();
                    window.on_window_event(move |event| {
                        if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                            handle.state::<player::PlayerState>().report_stopped_on_close();
                            player::macos_compositor::shutdown(&handle);
                        }
                    });
                }

                // Linux native player (prexu-axj4.3): reparent wry's webview
                // under a GtkOverlay with an mpv-render GtkGLArea beneath it,
                // and make the webview background transparent so the video shows
                // through. Runs here on the GTK main thread (setup hook), before
                // any playback. Failures fall back to HTML5 (engine-failed).
                #[cfg(target_os = "linux")]
                {
                    if std::env::var_os("PREXU_NO_COMPOSITOR").is_some()
                        || std::env::var_os("PREXU_STOCK_WEBVIEW").is_some()
                    {
                        // Diagnostic mode: no reparent/GLArea. attach_mpv later
                        // logs "compositor not installed" and emits
                        // player://engine-failed, so playback falls back to
                        // HTML5 — browsing works, native player disabled.
                        log::warn!(
                            "[player:linux] compositor install SKIPPED (PREXU_NO_COMPOSITOR/PREXU_STOCK_WEBVIEW) — native player disabled"
                        );
                        log::warn!(
                            "[player:linux] explicit-sync guard (prexu-nfx6): __NV_DISABLE_EXPLICIT_SYNC={:?}",
                            std::env::var("__NV_DISABLE_EXPLICIT_SYNC").ok()
                        );
                    } else {
                        player::linux_compositor::install(&window, app.handle().clone());
                    }

                    // Hung web-process watchdog (prexu-eokk): WebKitGTK 2.54
                    // can deadlock the WebProcess main thread; this pings the
                    // page and reloads it to Home when it stops answering.
                    // After the compositor install so it sees the final view.
                    webview_watchdog::install(&window);

                    // BAD-725: after the compositor install so it can wait
                    // for the prexu-jlqt boot size guard to finish.
                    window_fit::install_linux_boot_fit(&window);

                    // Close-time Plex timeline report (prexu-50f), same as the
                    // Windows path: on window close mid-playback the JS unmount
                    // cleanup is unreliable, so Rust fires the final
                    // `state=stopped` report from the live mpv position. mpv is
                    // still alive at CloseRequested (fires before teardown).
                    let report_handle = app.handle().clone();
                    window.on_window_event(move |event| {
                        // prexu-41cw probe: window://resized on Linux. The
                        // Windows host handler (player/events.rs) emits this
                        // on every WM_SIZE, but no Linux code did — so the
                        // frontend resize-latency probe (AppLayout) had no
                        // OS-truth size target and logged all-zero bursts.
                        // Payload shape matches the Windows emitter:
                        // (physical width, physical height).
                        if let tauri::WindowEvent::Resized(size) = event {
                            log::debug!(
                                "[window] resized {}x{} → window://resized (linux)",
                                size.width, size.height
                            );
                            let _ = report_handle.emit("window://resized", (size.width, size.height));
                        }
                        if matches!(
                            event,
                            tauri::WindowEvent::CloseRequested { .. }
                                | tauri::WindowEvent::Destroyed
                        ) {
                            report_handle
                                .state::<player::PlayerState>()
                                .report_stopped_on_close();
                        }
                    });
                }

                #[cfg(target_os = "windows")]
                {
                    let app_handle = app.handle().clone();
                    // Wire the five window-event concerns (move sync,
                    // resize/maximize-restore, DPI/scale, focus reassert,
                    // teardown) via the extracted handler (prexu-bgz.30).
                    player::events::attach_window_handlers(&window, app_handle);

                    // Path C3c: attach the DComp tree to the (already
                    // composition-hosted) main webview. HWND is passed as isize
                    // because the with_webview closure must be Send (HWND is not).
                    match window.hwnd() {
                        Ok(hwnd) => {
                            let hwnd_isize = hwnd.0 as isize;
                            let res = window.with_webview(move |pw| {
                                let hwnd =
                                    windows::Win32::Foundation::HWND(hwnd_isize as *mut _);
                                let controller = pw.controller();
                                if let Err(e) =
                                    player::composition_host::install(hwnd, &controller)
                                {
                                    log::error!("[player:comp] install failed: {:?}", e);
                                }
                            });
                            if let Err(e) = res {
                                log::error!("[player:comp] with_webview failed: {:?}", e);
                            }
                        }
                        Err(e) => log::error!("[player:comp] main hwnd unavailable: {:?}", e),
                    }
                }
            }
            Ok(())
        })
        .run(context)
        .unwrap_or_else(|e| {
            log::error!("Failed to run tauri application: {}", e);
        });
}

// ── Explicit-sync guard decision (prexu-nfx6) ────────────────────────────────

/// True when the KWin+NVIDIA explicit-sync guard should force
/// `__NV_DISABLE_EXPLICIT_SYNC=1`: a stock/no-compositor diagnostic mode is
/// requested AND the user has not already set the variable themselves — an
/// explicit user value (including "0" to force the crash repro) always wins.
#[cfg(any(target_os = "linux", test))]
fn needs_explicit_sync_guard(diagnostic_mode: bool, user_set_override: bool) -> bool {
    diagnostic_mode && !user_set_override
}

#[cfg(test)]
mod explicit_sync_guard_tests {
    use super::needs_explicit_sync_guard;

    #[test]
    fn guards_only_diagnostic_modes_and_respects_user_override() {
        assert!(needs_explicit_sync_guard(true, false), "diagnostic mode gets the guard");
        assert!(!needs_explicit_sync_guard(true, true), "user's own value must win (incl. =0 repro)");
        assert!(!needs_explicit_sync_guard(false, false), "normal mode untouched — GLArea path is immune");
        assert!(!needs_explicit_sync_guard(false, true));
    }
}

// ── Per-session log rotation (prexu-0pkf) ────────────────────────────────────

/// Default tauri `app_log_dir` for this platform, resolved WITHOUT an
/// AppHandle — the rotation must run before the app (and its path resolver)
/// exists. Mirrors tauri's convention: linux/windows put logs under the
/// local-data dir, macOS under ~/Library/Logs.
fn app_log_dir(identifier: &str) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    {
        dirs::home_dir().map(|h| h.join("Library").join("Logs").join(identifier))
    }
    #[cfg(not(target_os = "macos"))]
    {
        dirs::data_local_dir().map(|d| d.join(identifier).join("logs"))
    }
}

/// Move the previous session's `<name>.log` to `<name>.prev.log` so the
/// current file contains only this run; the older `.prev.log` is replaced.
/// Returns whether a rotation happened. Best-effort by design: failures must
/// never block boot, and the logger is not up yet — the caller logs the
/// outcome once it is.
fn rotate_session_log(logs_dir: &std::path::Path, name: &str) -> bool {
    let current = logs_dir.join(format!("{name}.log"));
    if !current.exists() {
        return false;
    }
    let previous = logs_dir.join(format!("{name}.prev.log"));
    // Remove first — renaming onto an existing file is platform-dependent.
    let _ = std::fs::remove_file(&previous);
    std::fs::rename(&current, &previous).is_ok()
}

#[cfg(test)]
mod session_log_tests {
    use super::rotate_session_log;

    #[test]
    fn rotates_current_log_and_replaces_previous() {
        let dir = std::env::temp_dir().join(format!("prexu-logrot-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let current = dir.join("Prexu.log");
        let previous = dir.join("Prexu.prev.log");
        std::fs::write(&current, "this session").unwrap();
        std::fs::write(&previous, "two sessions ago").unwrap();
        assert!(rotate_session_log(&dir, "Prexu"));
        assert!(!current.exists(), "current log must start fresh");
        assert_eq!(
            std::fs::read_to_string(&previous).unwrap(),
            "this session",
            "previous slot must hold the last session, not accumulate"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_op_when_no_log_exists() {
        let dir = std::env::temp_dir().join(format!("prexu-logrot-none-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!rotate_session_log(&dir, "Prexu"));
        assert!(!dir.join("Prexu.prev.log").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

// ── Boot size guard (prexu-jlqt) ─────────────────────────────────────────────
// Must match tauri.conf.json's main-window minWidth/minHeight.

const BOOT_MIN_SIZE: (u32, u32) = (800, 600);

/// True when the current logical size is below the configured floor in either
/// dimension — i.e. something (the GTK reparent renegotiation) overrode our
/// size. Used by the GTK-layer guard in `player::linux_compositor::install`.
///
/// The only runtime caller is Linux-gated, and Windows CI clippy runs
/// `-D warnings` (prexu-tejj); `test` stays in the cfg so the pure-function
/// tests below keep running on every platform.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn boot_size_needs_guard(current: (u32, u32), min: (u32, u32)) -> bool {
    current.0 < min.0 || current.1 < min.1
}

#[cfg(test)]
mod boot_size_tests {
    use super::{boot_size_needs_guard, BOOT_MIN_SIZE};

    #[test]
    fn below_min_width_triggers_guard() {
        assert!(boot_size_needs_guard((710, 660), BOOT_MIN_SIZE));
    }

    #[test]
    fn below_min_height_only_triggers_guard() {
        assert!(boot_size_needs_guard((1280, 599), BOOT_MIN_SIZE));
    }

    #[test]
    fn at_exact_min_does_not_trigger() {
        assert!(!boot_size_needs_guard((800, 600), BOOT_MIN_SIZE));
    }

    #[test]
    fn configured_size_does_not_trigger() {
        assert!(!boot_size_needs_guard((1280, 800), BOOT_MIN_SIZE));
    }
}

// ── Proxy helper tests (pure — no sockets, no files) ─────────────────────────

#[cfg(test)]
mod proxy_tests {
    use super::{parse_range, stream_body};

    // parse_range — the (start, end) contract against a 1000-byte file.

    #[test]
    fn range_open_ended_runs_to_last_byte() {
        assert_eq!(parse_range("bytes=200-", 1000), Some((200, 999)));
    }

    #[test]
    fn range_explicit_end_is_honored_not_eof() {
        // The prexu-0szx.2 defect: the old parser ignored the end entirely.
        assert_eq!(parse_range("bytes=200-499", 1000), Some((200, 499)));
    }

    #[test]
    fn range_end_clamped_to_file_size() {
        assert_eq!(parse_range("bytes=200-5000", 1000), Some((200, 999)));
    }

    #[test]
    fn range_suffix_serves_last_n_bytes() {
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        // Suffix larger than the file = whole file.
        assert_eq!(parse_range("bytes=-5000", 1000), Some((0, 999)));
    }

    #[test]
    fn range_unsatisfiable_or_malformed_is_none() {
        assert_eq!(parse_range("bytes=1000-", 1000), None); // start == size
        assert_eq!(parse_range("bytes=500-200", 1000), None); // end < start
        assert_eq!(parse_range("bytes=-0", 1000), None); // empty suffix
        assert_eq!(parse_range("bytes=-", 1000), None);
        assert_eq!(parse_range("items=0-", 1000), None); // wrong unit
        assert_eq!(parse_range("bytes=abc-", 1000), None);
        assert_eq!(parse_range("bytes=-5", 0), None); // empty file
    }

    #[test]
    fn range_first_and_last_single_bytes() {
        assert_eq!(parse_range("bytes=0-0", 1000), Some((0, 0)));
        assert_eq!(parse_range("bytes=999-999", 1000), Some((999, 999)));
    }

    // stream_body — bounded-copy contract.

    #[test]
    fn stream_body_caps_at_len() {
        let src = vec![7u8; 4096];
        let mut out = Vec::new();
        let copied = stream_body(&mut src.as_slice(), &mut out, Some(1000)).unwrap();
        assert_eq!(copied, 1000);
        assert_eq!(out.len(), 1000);
    }

    #[test]
    fn stream_body_stops_at_eof_before_len() {
        // Truncated source: copies what exists, reports the short count.
        let src = vec![7u8; 300];
        let mut out = Vec::new();
        let copied = stream_body(&mut src.as_slice(), &mut out, Some(1000)).unwrap();
        assert_eq!(copied, 300);
    }

    #[test]
    fn stream_body_none_copies_to_eof() {
        // Spans multiple buffer fills (buffer is 256 KiB).
        let src = vec![0u8; 600 * 1024];
        let mut out = Vec::new();
        let copied = stream_body(&mut src.as_slice(), &mut out, None).unwrap();
        assert_eq!(copied, 600 * 1024);
        assert_eq!(out.len(), 600 * 1024);
    }

    #[test]
    fn stream_body_empty_source_is_zero() {
        let mut out = Vec::new();
        assert_eq!(stream_body(&mut (&[] as &[u8]), &mut out, None).unwrap(), 0);
    }
}

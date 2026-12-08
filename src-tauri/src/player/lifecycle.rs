//! Player lifecycle helpers extracted from `mod.rs` (prexu-nlqf.8).
//!
//! These are the cohesive, self-contained steps of player init/teardown that
//! `PlayerState::ensure_init` and `PlayerState::destroy` orchestrate:
//!
//! - [`configure_mpv_properties`] — construct the `Mpv` handle with the baseline
//!   playback config (hwdec, vo, cache tuning, OSD off).
//! - [`spawn_teardown_task`] — background thread that joins the event pump and
//!   releases the final `Arc<Mpv>`.
//!
//! Extracting them keeps `mod.rs` focused on `PlayerState` orchestration and
//! state, and keeps each step independently readable.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use libmpv2::Mpv;
use tauri::AppHandle;

use super::Inner;

/// Force `LC_NUMERIC=C` exactly once, before the first `mpv_create()` on Linux/macOS.
/// libmpv aborts initialization under any locale whose numeric formatting uses
/// a non-'.' decimal separator; the C locale is the one it mandates.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn ensure_c_numeric_locale() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // SAFETY: `setlocale` is a libc call with a static category constant and
        // a `'static` NUL-terminated locale string; it returns the previous
        // locale (ignored) and mutates only process-global locale state.
        unsafe {
            libc::setlocale(libc::LC_NUMERIC, c"C".as_ptr());
        }
        log::info!("[player:lifecycle] setlocale(LC_NUMERIC, \"C\") applied before mpv_create");
    });
}

/// mpv `ao` list used on Linux when no PipeWire socket is reachable.
///
/// mpv's default audio-output probe starts with `pipewire`. When no PipeWire
/// daemon is running (headless/Xvfb hosts, ALSA-only or PulseAudio-only
/// systems), the PipeWire AO fails to connect and then tears down its loop
/// thread with `pw_thread_loop_stop`; that join has been observed to never
/// return, wedging mpv's core thread and every later mpv API call (BAD-689).
/// Skipping `pipewire` avoids starting a client that has nothing to talk to.
/// `null` keeps A/V timing working when no real sink opens either.
#[cfg(target_os = "linux")]
const AO_WITHOUT_PIPEWIRE: &str = "pulse,alsa,null";

/// Whether a PipeWire server socket exists, using libpipewire's own lookup:
/// the socket name is `$PIPEWIRE_REMOTE` (default `pipewire-0`); an absolute
/// name is used as-is, otherwise it is resolved against
/// `$PIPEWIRE_RUNTIME_DIR`, then `$XDG_RUNTIME_DIR`. A socket-activated
/// (systemd) PipeWire counts as present because its socket file exists.
#[cfg(target_os = "linux")]
fn pipewire_socket_present(env: impl Fn(&str) -> Option<std::ffi::OsString>) -> bool {
    use std::path::{Path, PathBuf};
    let remote = env("PIPEWIRE_REMOTE")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "pipewire-0".into());
    if Path::new(&remote).is_absolute() {
        return Path::new(&remote).exists();
    }
    ["PIPEWIRE_RUNTIME_DIR", "XDG_RUNTIME_DIR"]
        .iter()
        .filter_map(|k| env(k).filter(|v| !v.is_empty()))
        .any(|dir| PathBuf::from(dir).join(&remote).exists())
}

/// Construct the `Mpv` handle with our baseline playback config.
///
/// `wid` is the host HWND (as i64) mpv renders into — `Some` on Windows where a
/// native host window backs the player, `None` on other platforms. All other
/// properties (hwdec, vo, keep-open, OSD-off, cache tuning) are platform
/// independent and match the inline `ensure_init` config exactly.
///
/// `composition` (Path C3d) selects the render path:
///   - `false` (default): `vo=gpu-next` rendering into the host `wid` window.
///   - `true`: `vo=libmpv`, no `wid` — frames are pulled by a libmpv2
///     `RenderContext` on the video render thread and composited into the DComp
///     video visual. The `wid` argument is ignored in this mode.
///
/// Every other property (hwdec, keep-open, OSD, cursor, cache, af, subs) is
/// identical across both paths — only the video-output backend changes.
///
/// Splitting this out keeps the (long, comment-heavy) property block readable in
/// isolation; the perf-tuning rationale lives with the properties it explains.
pub(super) fn configure_mpv_properties(wid: Option<i64>, composition: bool) -> Result<Mpv, String> {
    // libmpv refuses `mpv_create()` under a non-C `LC_NUMERIC` (it requires the
    // '.' decimal separator). On Linux/macOS force `LC_NUMERIC=C` process-wide, once,
    // before the handle is created (prexu-axj4.3 / spike gotcha #4). Windows
    // ships a C locale by default and links a vendored libmpv, so this is a
    // Unix desktop guard.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    ensure_c_numeric_locale();

    let mpv = Mpv::with_initializer(|init| {
        // Host GPU verification must never open the owner's speakers.
        #[cfg(all(target_os = "macos", debug_assertions))]
        if std::env::var_os("PREXU_QA_SILENT").is_some() {
            init.set_option("ao", "null")?;
            // Keep codec verification scoped to decoder diagnostics. Other mpv
            // modules can include authenticated media URLs in verbose output.
            if std::env::var_os("PREXU_QA_DECODER_LOG").is_some() {
                init.set_option("terminal", "yes")?;
                init.set_option("msg-level", "all=no,vd=debug,ad=debug,ao=debug")?;
            }
        }

        #[cfg(target_os = "linux")]
        if !pipewire_socket_present(|k| std::env::var_os(k)) {
            init.set_option("ao", AO_WITHOUT_PIPEWIRE)?;
            log::info!("[player:lifecycle] no PipeWire socket found; ao={AO_WITHOUT_PIPEWIRE}");
        }

        if composition {
            // Render-context path: mpv outputs through libmpv (no OS window).
            init.set_property("vo", "libmpv")?;
        } else {
            if let Some(wid) = wid {
                init.set_property("wid", wid)?;
            }
            init.set_property("vo", "gpu-next")?;
        }
        // QA override (prexu-wl3b.19): `PREXU_MPV_HWDEC=no` forces software
        // decoding so the dropped-frame fallback can be exercised on a machine
        // whose GPU would otherwise decode the test fixture. Unset in normal use.
        let hwdec = std::env::var("PREXU_MPV_HWDEC")
            .ok()
            .filter(|v| {
                !v.is_empty()
                    && v.chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == ',')
            })
            .unwrap_or_else(|| "auto-safe".to_string());
        if hwdec != "auto-safe" {
            log::warn!(
                "[player:init] hwdec overridden by PREXU_MPV_HWDEC={}",
                hwdec
            );
        }
        init.set_property("hwdec", hwdec.as_str())?;
        // Native playback keeps the original multichannel track. Normalize
        // downmixing to prevent clipping on stereo sinks, while auto-safe
        // preserves the sink's real layout on surround setups.
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        {
            init.set_property("audio-channels", "auto-safe")?;
            init.set_property("audio-normalize-downmix", "yes")?;
        }
        init.set_property("keep-open", "always")?;
        init.set_property("force-window", "no")?;
        init.set_property("volume-max", 200_i64)?;
        // Disable mpv's built-in OSD — we render our own UI in React.
        // Default osd-level=1 + osd-bar=yes draws a horizontal progress
        // bar in the middle of the video on every seek, which shows
        // through the transparent webview alongside our custom seek bar.
        init.set_property("osd-level", 0_i64)?;
        init.set_property("osd-bar", "no")?;
        // Never let mpv hide the OS cursor. mpv's `cursor-autohide` (default
        // 1000ms) calls ShowCursor(FALSE) on idle, driving the GLOBAL cursor
        // visibility counter negative. Under composition hosting (Path C) the
        // mpv host window never receives mouse moves, so it hides the cursor
        // once and never restores it — and our WebView2 SetCursor only sets the
        // cursor SHAPE, which cannot override ShowCursor visibility. The React
        // UI owns cursor show/hide (CSS `cursor: none`), so mpv must not touch it.
        init.set_property("cursor-autohide", "no")?;

        // ── Playback perf tuning ──
        // Bigger forward demuxer cache absorbs network hiccups on
        // remote Plex / mediocre Wi-Fi without re-buffering. Plex
        // direct-play streams over HTTP, so deeper read-ahead costs
        // only RAM, not CPU.
        //   - cache=yes              : explicit (default is already yes)
        //   - demuxer-readahead-secs : read 20s of video ahead
        //   - cache-secs             : keep 30s in the forward cache
        //   - cache-pause=no         : don't yank playback to paused
        //                              if the cache momentarily dips
        init.set_property("cache", "yes")?;
        init.set_property("demuxer-readahead-secs", 20_i64)?;
        init.set_property("cache-secs", 30_i64)?;
        init.set_property("cache-pause", "no")?;

        Ok(())
    })
    .map_err(|e| format!("mpv init failed: {:?}", e))?;

    #[cfg(any(target_os = "linux", target_os = "windows"))]
    log::info!(
        "[player:lifecycle] audio init: audio-channels={:?}, audio-normalize-downmix={:?}",
        mpv.get_property::<String>("audio-channels"),
        mpv.get_property::<bool>("audio-normalize-downmix")
    );
    Ok(mpv)
}

/// Request mpv shutdown, then release the pump even if the command failed.
/// The closure keeps command failure injectable without a GUI or render context.
pub(super) fn quit_and_stop_pump(
    stop: &AtomicBool,
    quit: impl FnOnce() -> Result<(), libmpv2::Error>,
) {
    let result = quit();
    stop.store(true, Ordering::Release);
    if let Err(e) = result {
        log::warn!("[player:lifecycle] destroy: quit failed: {:?}", e);
    }
    log::debug!("[player:lifecycle] destroy: event pump stop requested");
}

/// Spawn the background teardown thread for a taken `Inner`.
///
/// `destroy()` silences mpv synchronously (mute/pause/stop/quit) and then hands
/// `inner` to this thread so the slow parts run off the caller's await: joining
/// the event pump (which can take up to ~1s to break out of its
/// `wait_event(1.0)` loop after Shutdown or cancellation) and dropping `Inner`
/// — releasing the final `Arc<Mpv>` and triggering `mpv_terminate_destroy`
/// from the background.
///
/// `app` is retained for call-site symmetry; under composition hosting there is
/// no native host window to dispatch a teardown for.
#[allow(unused_variables)]
pub(super) fn spawn_teardown_task(mut inner: Inner, app: AppHandle) {
    std::thread::spawn(move || {
        if let Some(handle) = inner.event_pump.take() {
            log::info!("[player] destroy:bg joining event pump (unbounded)");
            let start = Instant::now();
            let _ = handle.join();
            log::info!(
                "[player] destroy:bg event pump joined in {}ms",
                start.elapsed().as_millis()
            );
        }
        log::info!(
            "[player] destroy:bg dropping Inner (Arc strong_count={})",
            Arc::strong_count(&inner.mpv)
        );
        // `inner` drops at end of closure. If pump released its Arc,
        // this is the last ref → mpv_terminate_destroy runs here.
    });
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::pipewire_socket_present;
    use std::collections::HashMap;
    use std::ffi::OsString;

    fn env_of(pairs: &[(&str, &std::path::Path)]) -> impl Fn(&str) -> Option<OsString> {
        let map: HashMap<String, OsString> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.as_os_str().to_owned()))
            .collect();
        move |k| map.get(k).cloned()
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("prexu-pw-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn no_runtime_dir_means_no_pipewire() {
        assert!(!pipewire_socket_present(|_| None));
    }

    #[test]
    fn missing_socket_in_xdg_runtime_dir() {
        let dir = scratch("missing");
        assert!(!pipewire_socket_present(env_of(&[(
            "XDG_RUNTIME_DIR",
            &dir
        )])));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn default_socket_in_xdg_runtime_dir() {
        let dir = scratch("default");
        std::fs::write(dir.join("pipewire-0"), b"").unwrap();
        assert!(pipewire_socket_present(env_of(&[(
            "XDG_RUNTIME_DIR",
            &dir
        )])));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pipewire_runtime_dir_and_custom_remote() {
        let dir = scratch("custom");
        std::fs::write(dir.join("pw-test"), b"").unwrap();
        let remote = std::path::Path::new("pw-test");
        assert!(pipewire_socket_present(env_of(&[
            ("PIPEWIRE_RUNTIME_DIR", &dir),
            ("PIPEWIRE_REMOTE", remote),
        ])));
        let abs = dir.join("pw-test");
        assert!(pipewire_socket_present(env_of(&[(
            "PIPEWIRE_REMOTE",
            &abs
        )])));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

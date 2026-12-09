//! WebKitGTK deadlock mitigations (Linux) — prexu-eokk / BAD-631.
//!
//! Two WebProcess deadlocks were captured on webkit2gtk 2.54.2 (NVIDIA,
//! DMABUF renderer, Wayland):
//!
//! 1. Scrolling: the main thread blocks in `LayerTreeHost::attachLayer`, the
//!    threaded scrolling tree in `CoordinatedPlatformLayer::flushPendingState`,
//!    both in `Lock::lockSlow`. Mitigation: turn off threaded/async scrolling
//!    so no `ScrollingTreeCoordinated` thread exists to take the other lock.
//! 2. Memory pressure: `MemoryPressureHandler::measurementTimerFired` →
//!    `WebPage::releaseMemory` → `ThreadedCompositor::releaseMemory`
//!    (`dispatchSync`) while the compositor waits on the Skia GL context lock.
//!    It fires once the web process footprint passes WebKit's default
//!    thresholds (fractions of a limit capped near 3 GB). Mitigation: set the
//!    limit to physical RAM with high thresholds so the release path only runs
//!    under real memory exhaustion.
//!
//! Both are applied through hooks in the vendored wry before any webview
//! exists (the memory settings are construct-only on `WebKitWebContext`).
//! No fixed upstream version is known yet, so they apply to every WebKitGTK
//! version that has the APIs. Opt-outs for A/B measurement:
//! `PREXU_WEBKIT_THREADED_SCROLLING=1`, `PREXU_WEBKIT_DEFAULT_MEMORY_PRESSURE=1`;
//! `PREXU_WEBKIT_MEMORY_LIMIT_MB=<n>` replaces the RAM-sized limit (QA only).
//!
//! Disk cache (prexu-wl3b.9 / BAD-729): WebKitGTK's default cache model
//! (`WebBrowser`) gives the network process an HTTP body cache under
//! `<data>/WebKitCache/` sized from free disk space (hundreds of MB), so it
//! grew without a practical bound. Prexu is an app over one Plex server on
//! the LAN, not a browser: `DocumentViewer` sets the disk cache capacity to
//! zero. WebKitGTK has no disk-cache size setting, so the model is the only
//! cap available. The same model also turns off the back/forward page cache
//! (unused: the app is one page with client-side routing) and keeps less dead
//! data in the in-memory object cache. `PREXU_WEBKIT_DEFAULT_CACHE_MODEL=1`
//! keeps the WebKit default (A/B measurement).

use std::ffi::{c_char, c_void, CStr};

use glib::translate::ToGlibPtr;

/// WebKit feature identifiers that enable the threaded scrolling tree.
pub(crate) const DISABLED_SCROLLING_FEATURES: &[&str] = &[
    "ThreadedScrolling",
    "AsyncFrameScrolling",
    "AsyncOverflowScrolling",
];

/// Thresholds are fractions of the memory limit. WebKit requires
/// 0 < conservative < strict < 1.
pub(crate) const CONSERVATIVE_THRESHOLD: f64 = 0.90;
pub(crate) const STRICT_THRESHOLD: f64 = 0.95;
/// Used when physical RAM cannot be read.
const FALLBACK_MEMORY_LIMIT_MB: u32 = 16 * 1024;

pub fn install() {
    let keep_threaded = std::env::var_os("PREXU_WEBKIT_THREADED_SCROLLING").is_some();
    let keep_memory = std::env::var_os("PREXU_WEBKIT_DEFAULT_MEMORY_PRESSURE").is_some();
    log::info!(
        "[webkit:stability] WebKitGTK {}.{}.{}; threaded scrolling {}; memory-pressure override {}",
        unsafe { webkit2gtk::ffi::webkit_get_major_version() },
        unsafe { webkit2gtk::ffi::webkit_get_minor_version() },
        unsafe { webkit2gtk::ffi::webkit_get_micro_version() },
        if keep_threaded {
            "kept (env)"
        } else {
            "disabled"
        },
        if keep_memory { "off (env)" } else { "on" },
    );
    apply_software_gl_rendering();
    if !keep_memory {
        wry::set_web_context_builder_hook(apply_memory_pressure);
    }
    if !keep_threaded {
        wry::set_webview_settings_hook(disable_threaded_scrolling);
    }
    if std::env::var_os("PREXU_WEBKIT_DEFAULT_CACHE_MODEL").is_none() {
        wry::set_web_context_hook(apply_cache_model);
    } else {
        log::info!("[webkit:stability] cache model left at the WebKit default (env)");
    }
}

/// The cache model applied to the app's web context (see module docs).
pub(crate) const CACHE_MODEL: webkit2gtk::CacheModel = webkit2gtk::CacheModel::DocumentViewer;

fn apply_cache_model(context: &webkit2gtk::WebContext) {
    use webkit2gtk::WebContextExt;
    let before = context.cache_model();
    context.set_cache_model(CACHE_MODEL);
    log::info!(
        "[webkit:stability] cache model {before:?} -> {:?} (HTTP disk cache off)",
        context.cache_model()
    );
}

/// Software GL (BAD-686): with no GPU, Skia's GL path runs on Mesa
/// llvmpipe, so every decoded poster and tile it keeps as a texture sits in
/// the web process's own RAM, plus llvmpipe's JIT. Measured on the 520-item
/// QA grid (Xvfb, release build): Home 492 → 349 MiB and retained growth
/// after a 3-minute scroll +396 → +116 MiB with WebKit's CPU renderer.
/// Hardware GL keeps WebKit's default. `WEBKIT_SKIA_ENABLE_CPU_RENDERING`
/// set by the user wins; `PREXU_WEBKIT_GPU_RENDERING=1` opts out (A/B).
fn apply_software_gl_rendering() {
    if std::env::var_os("WEBKIT_SKIA_ENABLE_CPU_RENDERING").is_some()
        || std::env::var_os("PREXU_WEBKIT_GPU_RENDERING").is_some()
    {
        return;
    }
    let has_render_node = std::fs::read_dir("/dev/dri")
        .map(|dir| {
            dir.flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with("renderD"))
        })
        .unwrap_or(false);
    let software = software_gl_session(
        std::env::var("LIBGL_ALWAYS_SOFTWARE").ok().as_deref(),
        std::env::var("GALLIUM_DRIVER").ok().as_deref(),
        has_render_node,
    );
    if software {
        // Runs before any webview exists, beside the other pre-GTK env setup;
        // the web process inherits it when WebKit spawns it.
        std::env::set_var("WEBKIT_SKIA_ENABLE_CPU_RENDERING", "1");
        log::info!("[webkit:stability] software GL session: WebKit CPU rendering");
    }
}

/// True when Mesa is forced to, or can only, render in software.
pub(crate) fn software_gl_session(
    libgl_always_software: Option<&str>,
    gallium_driver: Option<&str>,
    has_render_node: bool,
) -> bool {
    let forced =
        libgl_always_software.is_some_and(|v| !matches!(v.trim(), "" | "0" | "false" | "no"));
    let software_driver =
        gallium_driver.is_some_and(|d| matches!(d.trim(), "llvmpipe" | "softpipe" | "swrast"));
    forced || software_driver || !has_render_node
}

/// Physical RAM in MiB, clamped to what `guint` holds.
fn physical_ram_mb() -> Option<u32> {
    // SAFETY: sysinfo only writes into the zeroed struct we pass.
    let mut info: libc::sysinfo = unsafe { std::mem::zeroed() };
    if unsafe { libc::sysinfo(&mut info) } != 0 {
        return None;
    }
    let bytes = (info.totalram as u128) * (info.mem_unit.max(1) as u128);
    let mb = bytes / (1024 * 1024);
    (mb > 0).then(|| mb.min(u32::MAX as u128) as u32)
}

pub(crate) fn memory_limit_mb(ram_mb: Option<u32>) -> u32 {
    ram_mb.unwrap_or(FALLBACK_MEMORY_LIMIT_MB)
}

fn apply_memory_pressure(builder: webkit2gtk::WebContextBuilder) -> webkit2gtk::WebContextBuilder {
    // Test/QA override (e.g. a deliberately low limit to exercise the path).
    let limit = std::env::var("PREXU_WEBKIT_MEMORY_LIMIT_MB")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|&mb| mb > 0)
        .unwrap_or_else(|| memory_limit_mb(physical_ram_mb()));
    let mut settings = webkit2gtk::MemoryPressureSettings::new();
    settings.set_memory_limit(limit);
    // Raise strict first so conservative < strict holds at every step.
    settings.set_strict_threshold(STRICT_THRESHOLD);
    settings.set_conservative_threshold(CONSERVATIVE_THRESHOLD);
    log::info!(
        "[webkit:stability] web-process memory limit {limit} MiB, conservative {:.2}, strict {:.2}",
        settings.conservative_threshold(),
        settings.strict_threshold(),
    );
    builder.memory_pressure_settings(&settings)
}

type GetAllFeatures = unsafe extern "C" fn() -> *mut c_void;
type ListLen = unsafe extern "C" fn(*mut c_void) -> usize;
type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
type ListUnref = unsafe extern "C" fn(*mut c_void);
type FeatureId = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type SetEnabled = unsafe extern "C" fn(*mut c_void, *mut c_void, i32);

/// Resolve a symbol from the already-loaded libwebkit2gtk. The feature API is
/// 2.42+, so it is looked up at run time rather than linked.
unsafe fn sym<T: Copy>(name: &CStr) -> Option<T> {
    let p = libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
    (!p.is_null()).then(|| std::mem::transmute_copy::<*mut c_void, T>(&p))
}

fn disable_threaded_scrolling(settings: &webkit2gtk::Settings) {
    // SAFETY: signatures match the WebKitGTK 2.42+ C API; every pointer comes
    // from WebKit and the list is unreffed exactly once.
    unsafe {
        let (Some(all), Some(len), Some(get), Some(unref), Some(ident), Some(set)) = (
            sym::<GetAllFeatures>(c"webkit_settings_get_all_features"),
            sym::<ListLen>(c"webkit_feature_list_get_length"),
            sym::<ListGet>(c"webkit_feature_list_get"),
            sym::<ListUnref>(c"webkit_feature_list_unref"),
            sym::<FeatureId>(c"webkit_feature_get_identifier"),
            sym::<SetEnabled>(c"webkit_settings_set_feature_enabled"),
        ) else {
            log::warn!("[webkit:stability] feature API unavailable (WebKitGTK < 2.42); threaded scrolling left as is");
            return;
        };
        let raw: *mut webkit2gtk::ffi::WebKitSettings = settings.to_glib_none().0;
        let list = all();
        if list.is_null() {
            return;
        }
        let mut disabled = Vec::new();
        let mut available = Vec::new();
        for i in 0..len(list) {
            let feature = get(list, i);
            let id = ident(feature);
            if feature.is_null() || id.is_null() {
                continue;
            }
            let id = CStr::from_ptr(id).to_string_lossy();
            if id.contains("Scroll") || id.contains("Thread") {
                available.push(id.to_string());
            }
            if DISABLED_SCROLLING_FEATURES.contains(&id.as_ref()) {
                set(raw.cast(), feature, 0);
                disabled.push(id.into_owned());
            }
        }
        unref(list);
        log::info!("[webkit:stability] disabled WebKit features: {disabled:?}");
        log::debug!("[webkit:stability] scrolling/thread features exposed: {available:?}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // WebKit silently ignores thresholds outside 0 < conservative < strict < 1.
    const _: () = assert!(
        0.0 < CONSERVATIVE_THRESHOLD
            && CONSERVATIVE_THRESHOLD < STRICT_THRESHOLD
            && STRICT_THRESHOLD < 1.0
    );

    #[test]
    fn memory_limit_uses_ram_or_fallback() {
        assert_eq!(memory_limit_mb(Some(65_536)), 65_536);
        assert_eq!(memory_limit_mb(None), FALLBACK_MEMORY_LIMIT_MB);
        assert!(physical_ram_mb().is_some_and(|mb| mb > 0));
    }

    #[test]
    fn software_gl_session_detection() {
        assert!(software_gl_session(Some("1"), None, true));
        assert!(software_gl_session(Some("true"), None, true));
        assert!(software_gl_session(None, Some("llvmpipe"), true));
        assert!(software_gl_session(None, None, false));
        assert!(!software_gl_session(None, None, true));
        assert!(!software_gl_session(Some("0"), Some("iris"), true));
    }

    #[test]
    fn cache_model_is_document_viewer() {
        // DocumentViewer is the only WebKitGTK model with a zero-byte disk cache.
        assert_eq!(CACHE_MODEL, webkit2gtk::CacheModel::DocumentViewer);
    }

    #[test]
    fn threaded_scrolling_feature_set_is_stable() {
        assert!(DISABLED_SCROLLING_FEATURES.contains(&"ThreadedScrolling"));
    }
}

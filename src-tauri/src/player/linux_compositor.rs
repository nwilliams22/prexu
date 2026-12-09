//! Linux render-API compositor (prexu-axj4.3).
//!
//! Implements the architecture proven by the `prexu-axj4.1` spike and recorded
//! in `docs/adr-native-player-render-api.md`: composite decoded mpv frames
//! UNDERNEATH the transparent WebKitWebView on Wayland/X11, with no `--wid`
//! embedding and no `wl_subsurface`.
//!
//! Widget tree after [`install`] reparents wry's webview:
//! ```text
//! GtkApplicationWindow                 (Tauri/tao toplevel — one wl_surface)
//!   └─ GtkOverlay
//!        ├─ (base)    GtkGLArea        ← mpv_render_context_render() target
//!        └─ (overlay) WebKitWebView    ← moved OUT of wry's vbox, bg RGBA(0,0,0,0)
//! ```
//!
//! The WebKitWebView is placed DIRECTLY in the overlay, NOT inside wry's vbox:
//! `tauri-runtime-wry`'s `undecorated_resizing::attach_resize_handler` connects
//! button-press/touch handlers on the webview that do
//! `webview.parent().parent().downcast::<gtk::Window>().unwrap()`. With the vbox
//! nested inside the overlay, the webview's grandparent was the GtkOverlay and
//! EVERY left-click aborted the process (the panic cannot unwind across the GTK
//! signal trampoline → SIGABRT). With the webview as a direct overlay child its
//! grandparent is the GtkApplicationWindow again, the downcast succeeds, and the
//! handler no-ops (our window is decorated). wry's now-empty vbox is left
//! unparented; Prexu adds no GTK menus to it.
//!
//! ## Threading rules
//! - ALL GTK/GL work (reparent, render-context create/free, `render`,
//!   `queue_render`) runs on the GTK main thread. The compositor state lives in
//!   a `thread_local!` and is only touched there.
//! - Tauri commands run on tokio worker threads and only touch the thread-safe
//!   `Mpv` handle. [`attach_mpv`] / [`detach_mpv`] marshal onto the main thread
//!   via `run_on_main_thread`.
//! - mpv's render update-callback fires on an mpv-internal thread; it only flips
//!   a `Send` atomic that the main-thread 60 Hz pump polls (no widget access
//!   off-thread, and no deprecated `glib::MainContext::channel`).
//!
//! ## Fail-soft — GTK signal closures are panic-free by construction
//! A panic inside a GTK signal handler cannot unwind across the `extern "C"`
//! trampoline and aborts the whole process, so every closure here is written
//! like `extern "C"` code: no `unwrap`/`expect`, `try_borrow*` with a logged
//! early-return instead of `borrow*`, and no assumption that state exists.
//! Any GL / render-context / EGL failure is logged, recorded for
//! [`engine_failure_reason`], and emitted as `player://engine-failed` so the TS
//! side falls back to the HTML5 `<video>` engine.

use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_void, CString};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use gtk::glib;
use gtk::prelude::*;
use libmpv2::render::{OpenGLInitParams, RenderContext, RenderParam, RenderParamApiType};
use libmpv2::Mpv;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use webkit2gtk::WebViewExt;

use crate::player::PlayerState;

// ── GL constants / fn-pointer types ───────────────────────────────────────────

/// `GL_FRAMEBUFFER_BINDING` — the *queryable* enum for the currently bound
/// framebuffer. NOT `0x8CA9` (`GL_DRAW_FRAMEBUFFER`, a bind target), which
/// `glGetIntegerv` rejects with `GL_INVALID_ENUM`, leaving fbo=0 → mpv renders
/// into a framebuffer GtkGLArea discards → black video. (spike gotcha #1)
const GL_FRAMEBUFFER_BINDING: u32 = 0x8CA6;
const GL_FRAMEBUFFER: u32 = 0x8D40;
const GL_COLOR_BUFFER_BIT: u32 = 0x0000_4000;
const GL_SCISSOR_TEST: u32 = 0x0C11;
const GL_BLEND: u32 = 0x0BE2;

type GlGetIntegervFn = unsafe extern "C" fn(u32, *mut i32);
type GlClearColorFn = unsafe extern "C" fn(f32, f32, f32, f32);
type GlClearFn = unsafe extern "C" fn(u32);
type GlColorMaskFn = unsafe extern "C" fn(u8, u8, u8, u8);
type GlBindFramebufferFn = unsafe extern "C" fn(u32, u32);
type GlDisableFn = unsafe extern "C" fn(u32);
type EglGetProcFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GlxGetProcFn = unsafe extern "C" fn(*const u8) -> *mut c_void;

/// The handful of core-GL entry points the render handler drives around mpv's
/// draw. Resolved once (when the render context is created, with the GLArea
/// context current) and cached — `Copy` so it lives in a `Cell`.
#[derive(Clone, Copy)]
struct GlFns {
    get_integerv: GlGetIntegervFn,
    clear_color: GlClearColorFn,
    clear: GlClearFn,
    color_mask: GlColorMaskFn,
    bind_framebuffer: GlBindFramebufferFn,
    disable: GlDisableFn,
}

impl GlFns {
    /// Resolve all entry points; `None` (with a log) if any is missing.
    fn resolve() -> Option<Self> {
        // SAFETY: each pointer is non-null (checked) and transmuted to the
        // canonical prototype of the core-GL function it names.
        unsafe {
            Some(Self {
                get_integerv: std::mem::transmute::<*mut c_void, GlGetIntegervFn>(
                    non_null_proc("glGetIntegerv")?,
                ),
                clear_color: std::mem::transmute::<*mut c_void, GlClearColorFn>(non_null_proc(
                    "glClearColor",
                )?),
                clear: std::mem::transmute::<*mut c_void, GlClearFn>(non_null_proc("glClear")?),
                color_mask: std::mem::transmute::<*mut c_void, GlColorMaskFn>(non_null_proc(
                    "glColorMask",
                )?),
                bind_framebuffer: std::mem::transmute::<*mut c_void, GlBindFramebufferFn>(
                    non_null_proc("glBindFramebuffer")?,
                ),
                disable: std::mem::transmute::<*mut c_void, GlDisableFn>(non_null_proc(
                    "glDisable",
                )?),
            })
        }
    }
}

/// Resolve one GL proc, logging on failure. Helper for [`GlFns::resolve`].
fn non_null_proc(name: &str) -> Option<*mut c_void> {
    let p = resolve_gl_proc(name);
    if p.is_null() {
        log::error!("[player:linux] GL proc '{name}' unresolved");
        None
    } else {
        Some(p)
    }
}

// ── GL proc-address resolver ───────────────────────────────────────────────────
//
// mpv resolves GL entry points through `OpenGLInitParams.get_proc_address`, a
// plain `fn` pointer with no captured state, so the resolver must be
// process-global. Primary path is `eglGetProcAddress` (Wayland + modern X11;
// NVIDIA exposes core GL via EGL_KHR_get_all_proc_addresses). `glXGetProcAddressARB`
// is the fallback for legacy X11/GLX sessions. Swappable + logged per the brief.

struct GlResolver {
    egl_get_proc: Option<EglGetProcFn>,
    glx_get_proc: Option<GlxGetProcFn>,
    /// Keeps the dlopen'd libEGL/libGL handles alive for the process lifetime so
    /// the cached fn pointers above stay valid. Never read directly.
    #[allow(dead_code)]
    libs: Vec<libloading::Library>,
}

// SAFETY: only the (Copy, thread-safe) fn pointers are ever called; the loaded
// libraries are read-only OS handles kept alive for the process. The resolver is
// initialized once and only read afterwards.
unsafe impl Send for GlResolver {}
unsafe impl Sync for GlResolver {}

static RESOLVER: OnceLock<GlResolver> = OnceLock::new();

/// dlopen libEGL (and libGL for the GLX fallback) once and cache their
/// proc-address resolvers. Idempotent.
fn init_gl_resolver() {
    if RESOLVER.get().is_some() {
        return;
    }
    let mut libs: Vec<libloading::Library> = Vec::new();
    let mut egl_get_proc: Option<EglGetProcFn> = None;
    let mut glx_get_proc: Option<GlxGetProcFn> = None;

    // Primary: EGL (Wayland-backed GtkGLArea, and X11 under GDK_GL=egl).
    if let Ok(lib) = unsafe { libloading::Library::new("libEGL.so.1") } {
        match unsafe { lib.get::<EglGetProcFn>(b"eglGetProcAddress\0") }.map(|s| *s) {
            Ok(f) => egl_get_proc = Some(f),
            Err(e) => log::warn!("[player:linux] eglGetProcAddress unresolved: {e}"),
        }
        libs.push(lib);
    } else {
        log::warn!("[player:linux] libEGL.so.1 not loaded — will try GLX");
    }

    // Fallback: GLX (legacy X11 sessions where GtkGLArea uses GLX).
    if let Ok(lib) = unsafe { libloading::Library::new("libGL.so.1") } {
        match unsafe { lib.get::<GlxGetProcFn>(b"glXGetProcAddressARB\0") }.map(|s| *s) {
            Ok(f) => glx_get_proc = Some(f),
            Err(e) => log::debug!("[player:linux] glXGetProcAddressARB unresolved: {e}"),
        }
        libs.push(lib);
    } else {
        log::debug!("[player:linux] libGL.so.1 not loaded (GLX fallback unavailable)");
    }

    let primary = if egl_get_proc.is_some() {
        "eglGetProcAddress"
    } else if glx_get_proc.is_some() {
        "glXGetProcAddressARB"
    } else {
        "none"
    };
    log::info!(
        "[player:linux] GL proc resolver ready: primary={primary} (egl={}, glx={})",
        egl_get_proc.is_some(),
        glx_get_proc.is_some()
    );
    let _ = RESOLVER.set(GlResolver {
        egl_get_proc,
        glx_get_proc,
        libs,
    });
}

/// Resolve a GL entry point by name. Tries EGL first, then GLX. Returns null if
/// unresolved (mpv treats null as "extension unavailable").
fn resolve_gl_proc(name: &str) -> *mut c_void {
    let Some(r) = RESOLVER.get() else {
        log::error!("[player:linux] resolve_gl_proc('{name}') before resolver init");
        return std::ptr::null_mut();
    };
    let Ok(cname) = CString::new(name) else {
        return std::ptr::null_mut();
    };
    if let Some(f) = r.egl_get_proc {
        let p = unsafe { f(cname.as_ptr()) };
        if !p.is_null() {
            return p;
        }
    }
    if let Some(f) = r.glx_get_proc {
        let p = unsafe { f(cname.as_ptr() as *const u8) };
        if !p.is_null() {
            return p;
        }
    }
    std::ptr::null_mut()
}

/// mpv's `OpenGLInitParams.get_proc_address` (no captured state → process-global
/// resolver). Called on the thread with the current GL context (the GTK main
/// thread inside the GLArea signals).
fn get_proc_address(_ctx: &(), name: &str) -> *mut c_void {
    resolve_gl_proc(name)
}

// ── Engine-failure reporting (HTML5 fallback contract) ─────────────────────────

static ENGINE_FAILURE: Mutex<Option<String>> = Mutex::new(None);

/// Record a fatal render-path failure, log it, and emit `player://engine-failed`
/// so the frontend falls back to HTML5. Fail-soft: no panic, no crash.
fn record_engine_failure(app: &AppHandle, reason: String) {
    log::error!("[player:linux] engine init failed (HTML5 fallback): {reason}");
    if let Ok(mut g) = ENGINE_FAILURE.lock() {
        *g = Some(reason.clone());
    }
    let _ = app.emit("player://engine-failed", reason);
}

/// The recorded native-engine failure reason, if any. Read by
/// `player_engine_status` to answer the TS availability probe.
pub fn engine_failure_reason() -> Option<String> {
    ENGINE_FAILURE.lock().ok().and_then(|g| g.clone())
}

// ── First-frame reveal (prexu-91t8) ─────────────────────────────────────────
//
// On the Windows HWND path the first PlaybackRestart coincides with mpv
// compositing a frame, so events.rs emits `player://host-window-ready` there.
// On the render-API path mpv composites nothing itself — a frame is only on
// screen once the GLArea `render` handler has drawn it, which can lag
// PlaybackRestart by ~0.5-1s (render-context attach races the first load).
// So on Linux the event pump ARMS this one-shot instead, and the render
// handler emits host-window-ready after the first successfully rendered frame
// of that load. Per-LOAD, not per-context: episode handoff soft-stop keeps
// the render context alive, so the pump re-arms on each file's first
// PlaybackRestart and disarms any stale arm on FileLoaded.

static FIRST_FRAME_READY_ARMED: AtomicBool = AtomicBool::new(false);


/// Arm the one-shot first-frame reveal for the current file load. Called from
/// the mpv event-pump thread on the first PlaybackRestart per file. Also
/// nudges one `queue_render` pass so the arm is consumed even when nothing
/// else queues a redraw (e.g. playback restored straight into pause: the
/// 60 Hz pump is gated off and mpv's update callback may already have fired
/// for the frame that preceded the arm).
pub(crate) fn arm_first_frame_ready(app: &AppHandle) {
    FIRST_FRAME_READY_ARMED.store(true, Ordering::Release);
    log::info!("[player:linux] first-frame reveal armed — host-window-ready on next rendered frame");
    if let Err(e) = app.run_on_main_thread(|| {
        let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()));
        match comp {
            Some(comp) => comp.gl_area.queue_render(),
            None => log::warn!("[player:linux] arm_first_frame_ready: compositor not installed"),
        }
    }) {
        log::warn!("[player:linux] arm_first_frame_ready: queue_render nudge failed: {e:?}");
    }
}

/// Drop any un-consumed arm. Called on FileLoaded (a stale arm from a
/// previous aborted load must not fire on this load's first — possibly still
/// black — frame) and on detach.
pub(crate) fn disarm_first_frame_ready() {
    if FIRST_FRAME_READY_ARMED.swap(false, Ordering::AcqRel) {
        log::debug!("[player:linux] stale first-frame reveal arm dropped");
    }
}

/// One-shot consume, called from the GLArea render handler after a successful
/// mpv draw. True at most once per arm.
fn consume_first_frame_ready() -> bool {
    FIRST_FRAME_READY_ARMED.swap(false, Ordering::AcqRel)
}

// ── Overlay quiescence (prexu-ertt Phase 1) ─────────────────────────────────
//
// The prexu-41cw cost-isolation matrix showed the overlay stack owns a share
// of the ~2s WebKitGTK relayout lag on large 4K resizes even with no video on
// screen: a visible GLArea makes GTK realloc + blit its buffer on every
// damage/drag frame (it draws even with no render context), and holding the
// webview's opaque region EMPTY app-wide forces the compositor to alpha-blend
// the whole (opaque) React UI instead of taking the opaque fast path. Both
// costs only buy anything while mpv frames are being composited, so they are
// scoped to file-loaded-ness: the overlay wakes on the idle-active=false edge
// (events.rs) and sleeps on idle-active=true / detach. NOT keyed on
// attach_mpv — the boot warmup attaches a parked idle mpv and the app must
// stay quiescent for dashboard resize speed.

static OVERLAY_ACTIVE: AtomicBool = AtomicBool::new(false);

/// True while the overlay must composite video (file loaded). Read by the
/// webview size-allocate handler on the GTK main thread.
fn overlay_active() -> bool {
    OVERLAY_ACTIVE.load(Ordering::Relaxed)
}

/// Flip the overlay flag, returning true only on a real edge (state changed).
/// Callers schedule GTK work exclusively on edges, so repeated idle-active
/// reports and the detach backstop stay no-ops.
fn overlay_flag_transition(active: bool) -> bool {
    OVERLAY_ACTIVE.swap(active, Ordering::Relaxed) != active
}

// ── Pure helpers (unit-tested; no GTK/GL required) ─────────────────────────────

/// Physical-pixel FBO size from the GLArea's logical allocation and the DPI
/// scale factor. Re-read every frame — this alone handles live resize + HiDPI
/// (the mpv render API rebuilds its target when the size changes). (ADR)
pub(crate) fn fbo_dimensions(allocated_width: i32, allocated_height: i32, scale_factor: i32) -> (i32, i32) {
    (allocated_width * scale_factor, allocated_height * scale_factor)
}

/// Subtitle compensation for the margin-based mini mode (prexu-91k4).
/// Returns `(sub-scale, sub-use-margins)` for a given margin-ratio tuple.
///
/// mpv's subtitle/OSD layer ignores `video-margin-ratio-*`: it keeps sizing
/// text against the full render surface (`sub-scale-with-window`) and may
/// render into the margins (`sub-use-margins`, default yes). On Windows the
/// mini player is a genuinely small host window so subs scale naturally; the
/// Linux parity factor is the mini video's HEIGHT fraction of the surface
/// (`1 - top - bottom`) — exactly what `sub-scale-with-window` would apply if
/// the window itself were mini-height. Width margins don't matter: mpv sizes
/// text by height. `sub-use-margins=no` keeps the (now correctly small) text
/// inside the video rect instead of the surface-bottom margin.
///
/// Zero ratios (not minimized / cleared) restore mpv defaults `(1.0, yes)`.
/// The floor mirrors `MAX_MARGIN_RATIO` in `commands::minimize`: axis sums
/// are clamped to 0.99 there, so the height fraction is never below 0.01 —
/// the clamp here only guards against a degenerate tuple reaching us anyway.
pub(crate) fn sub_compensation(ratios: (f64, f64, f64, f64)) -> (f64, bool) {
    let (_left, _right, top, bottom) = ratios;
    if ratios == (0.0, 0.0, 0.0, 0.0) {
        return (1.0, true);
    }
    ((1.0 - top - bottom).clamp(0.01, 1.0), false)
}

/// Clear (empty) the opaque region of a widget's GdkWindow so GDK and the
/// compositor alpha-blend the whole widget instead of fast-pathing "opaque"
/// areas from a retained buffer. Called on the webview at realize and after
/// every size-allocate (WebKit re-computes its opaque region there). `verbose`
/// logs the observable compositing state once (realize) instead of per-resize.
/// Panic-free: runs inside GTK signal closures.
fn clear_opaque_region(widget: &gtk::Widget, verbose: bool) {
    let Some(gdk_window) = widget.window() else {
        if verbose {
            log::warn!("[player:linux] clear_opaque_region: widget has no GdkWindow yet");
        }
        return;
    };
    // An EMPTY region (not None — None means "let GTK compute") = nothing opaque.
    let empty = gtk::cairo::Region::create();
    gdk_window.set_opaque_region(Some(&empty));
    if verbose {
        // GDK exposes no opaque-region getter; log the adjacent observable state.
        log::info!(
            "[player:linux] webview opaque region cleared (realize) — app_paintable={} screen_composited={:?} visual_depth={:?}",
            widget.is_app_paintable(),
            widget.screen().map(|s| s.is_composited()),
            widget.visual().map(|v| v.depth())
        );
    } else {
        log::trace!("[player:linux] webview opaque region re-cleared (size-allocate)");
    }
}

/// Hand opaque-region control back to GTK/WebKit (`None` = "compute it").
/// Called on overlay sleep so the quiescent dashboard regains the
/// compositor's opaque fast path immediately, instead of waiting for the
/// next size-allocate (where WebKit recomputes and re-sets its own region).
fn restore_opaque_region(widget: &gtk::Widget) {
    let Some(gdk_window) = widget.window() else {
        return;
    };
    gdk_window.set_opaque_region(None);
    log::info!("[player:linux] webview opaque region restored to GTK-computed (quiescent)");
}

// ── Compositor state (GTK-main-thread only) ────────────────────────────────────

thread_local! {
    static COMPOSITOR: RefCell<Option<Rc<Compositor>>> = const { RefCell::new(None) };
}

struct Compositor {
    app: AppHandle,
    /// The window's child; the GLArea joins it as main child on first playback.
    overlay: gtk::Overlay,
    gl_area: gtk::GLArea,
    /// The mpv render context — created on first `realize`+`attach_mpv`, freed on
    /// `unrealize`/`detach_mpv`. `None` until both the GL context and mpv exist.
    render: RefCell<Option<RenderContext>>,
    /// Keeps mpv alive for as long as the render context references it; dropped
    /// in `detach_mpv` (after the render context is freed).
    mpv: RefCell<Option<Arc<Mpv>>>,
    realized: Cell<bool>,
    /// Cached core-GL entry points for the per-frame FBO query + clears
    /// (resolved once the GL context is current).
    gl_fns: Cell<Option<GlFns>>,
    /// The 60 Hz `queue_render` pump source; removed on teardown.
    pump_source: RefCell<Option<glib::SourceId>>,
    /// The composited webview widget (`None` under PREXU_NO_WEBVIEW). Held for
    /// the overlay wake/sleep opaque-region policy (prexu-ertt Phase 1).
    webview: Option<gtk::Widget>,
    /// Margin ratios last written to the attached mpv by `apply_margin_ratios`
    /// (BAD-719). The GLArea resize handler skips the six property writes when
    /// the recomputed ratios equal these — the pop-out's bottom-ratio margin
    /// is the same at every size. Cleared on mpv attach/detach.
    applied_margins: Cell<Option<(f64, f64, f64, f64)>>,
}

// ── Public entry points ────────────────────────────────────────────────────────

/// Reparent wry's webview under a GtkOverlay with an mpv-render GtkGLArea
/// beneath it, and make the webview background transparent. Runs on the GTK main
/// thread (Tauri `setup` hook), before any playback. Fail-soft.
pub fn install(window: &WebviewWindow, app: AppHandle) {
    log::info!("[player:linux] installing render-API compositor");
    // The WebKit DMABUF renderer is REQUIRED for correct transparent-webview
    // compositing (the fallback renderer accumulates stale composites —
    // progressive dimming/ghosting; see lib.rs). Log the effective state so a
    // user-set disable is visible in defect reports.
    match std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER") {
        Ok(v) if v != "0" => log::warn!(
            "[player:linux] WEBKIT_DISABLE_DMABUF_RENDERER={v} is set — transparent-webview \
             compositing WILL degrade (progressive dimming); native player not recommended"
        ),
        _ => log::info!("[player:linux] WebKit DMABUF renderer enabled (default)"),
    }
    init_gl_resolver();

    // (1) Webview transparency — belt-and-braces. The LOAD-BEARING call is the
    // creation-time opt-in in lib.rs (`wry::set_pending_webview_transparency`,
    // consumed by the vendored fork BEFORE the WebKitWebView was built): only a
    // pre-creation transparent background fixes WebKit's compositing /
    // opaque-region state, so GTK truly alpha-blends the webview over the
    // GLArea instead of re-blending a stale opaque-retained surface
    // (progressive video dimming). This runtime call merely re-asserts the page
    // background. Safe app-wide: the React UI paints its own opaque backgrounds
    // and goes transparent during native playback.
    if let Err(e) = window.with_webview(|pw| {
        let webview = pw.inner();
        webview.set_background_color(&gtk::gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
        log::info!("[player:linux] WebKitWebView background re-asserted transparent (RGBA 0,0,0,0)");
    }) {
        log::error!("[player:linux] with_webview (transparency) failed: {e:?}");
    }

    // (2) Reparent. The window's single child is wry's vbox, which holds the
    // WebKitWebView. Pull the WEBVIEW out of the vbox and stack it directly over
    // our GtkGLArea in a GtkOverlay (see the module docs for why the webview
    // must be a DIRECT overlay child: tauri-runtime-wry's resize handler
    // downcasts `webview.parent().parent()` to `gtk::Window` and aborts the
    // process on every click otherwise).
    let gtk_window = match window.gtk_window() {
        Ok(w) => w,
        Err(e) => {
            record_engine_failure(&app, format!("gtk_window() unavailable: {e:?}"));
            return;
        }
    };
    // prexu-wl3b.18: frame-drop telemetry must stop while the window is
    // minimised (ICONIFIED) or hidden / unmapped (WITHDRAWN) — mpv keeps
    // counting drops for frames nobody can see. GTK's own window state is the
    // signal; render cadence is not, because a CPU-starved render loop is
    // exactly what the telemetry has to measure. Panic-free signal closure.
    gtk_window.connect_window_state_event(|_, ev| {
        let state = ev.new_window_state();
        crate::player::perf::set_window_hidden(
            state.intersects(gtk::gdk::WindowState::ICONIFIED | gtk::gdk::WindowState::WITHDRAWN),
        );
        glib::Propagation::Proceed
    });
    // prexu-jlqt: capture the real (GTK-layer) window size BEFORE the reparent
    // below — this reflects tauri-plugin-window-state's restored size. The
    // reparent makes GTK renegotiate the toplevel down to its natural size
    // (~710x660) while tao keeps reporting the pre-shrink size, so the shrink
    // is invisible to tauri APIs and silently clobbers the restored state on
    // every boot. The guard after install re-asserts THIS size.
    let pre_reparent_size = gtk_window.size();
    log::info!(
        "[player:linux] pre-reparent window size {}x{}",
        pre_reparent_size.0, pre_reparent_size.1
    );
    let vbox = match window.default_vbox() {
        Ok(v) => v,
        Err(e) => {
            record_engine_failure(&app, format!("default_vbox() unavailable: {e:?}"));
            return;
        }
    };
    let children = vbox.children();
    let Some(webview_widget) = children
        .iter()
        .find(|w| w.dynamic_cast_ref::<webkit2gtk::WebView>().is_some())
        .cloned()
    else {
        // Leave the original tree untouched — the app keeps working on HTML5.
        record_engine_failure(&app, "WebKitWebView not found in default vbox".to_string());
        return;
    };
    if children.len() > 1 {
        log::warn!(
            "[player:linux] default vbox has {} children; only the webview is moved into the overlay",
            children.len()
        );
    }

    let overlay = gtk::Overlay::new();
    let gl_area = gtk::GLArea::new();
    gl_area.set_required_version(3, 3);
    gl_area.set_has_depth_buffer(false);
    gl_area.set_has_stencil_buffer(false);
    gl_area.set_hexpand(true);
    gl_area.set_vexpand(true);

    vbox.remove(&webview_widget); // webview out of wry's vbox
    gtk_window.remove(&vbox); // empty vbox out of the window (left unparented)
    // PREXU_NO_WEBVIEW=1: diagnostic isolation — render mpv only, no webview
    // (discriminates GL-layer bugs from webview-compositing bugs on hardware).
    let webview_composited = std::env::var_os("PREXU_NO_WEBVIEW").is_none();
    if webview_composited {
        webview_widget.set_hexpand(true);
        webview_widget.set_vexpand(true);
        overlay.add_overlay(&webview_widget); // overlay child = webview (transparent bg)
    } else {
        log::warn!("[player:linux] PREXU_NO_WEBVIEW set — webview NOT composited (diagnostic mode)");
        overlay.add(&gl_area); // nothing else to show — keep the boot-time video layer
    }
    gtk_window.add(&overlay); // overlay is now the window's child
    // Show the overlay subtree (GLArea + webview). Does NOT show the toplevel —
    // window visibility stays `visible:false` until the frontend calls app_ready.
    overlay.show_all();
    log::info!(
        "[player:linux] reparent done — webview direct overlay child; GtkGLArea deferred until playback"
    );
    // prexu-41cw / prexu-v6pr: the GLArea is NOT parented at boot. Realizing
    // any GtkGLArea gives the toplevel's GdkWindow a paint GL context, and
    // GTK3 then composites every frame of the whole window through GL for the
    // rest of the window's life (gdk_window_begin_paint → use_gl). At 4K that
    // delayed buffer commits during an interactive drag-resize: KWin drew the
    // new frame ~3 motion steps (144 px) ahead of the client, exposing black,
    // while the stock webview and PREXU_NO_COMPOSITOR=1 showed none (BAD-622,
    // RTX 5090 KWin 3840x2160). `ensure_gl_area_attached` adds it as the
    // overlay's main (bottom) child on the first playback request. It stays
    // hidden until the idle-active=false edge shows it (set_overlay_active,
    // prexu-ertt Phase 1). Size negotiation is unaffected: a GLArea requests
    // ~0px, so the overlay's request never depended on it (prexu-jlqt).
    gl_area.hide();

    // Fix B (belt-and-braces on top of the creation-time transparency): clear
    // the webview GdkWindow's opaque region so GDK/the compositor never treat
    // any part of it as opaque-retained. GDK has no opaque-region GETTER, so
    // the observable state (app-paintable, RGBA visual depth, composited) is
    // logged instead. WebKit re-computes the region on every size-allocate, so
    // re-assert there too (our handler runs after WebKit's class handler).
    {
        webview_widget.connect_realize(|w| {
            clear_opaque_region(w, true);
        });
        // Log webview allocations (deduped on change) with a millis marker —
        // paired with popout.rs's "exit geometry applied t=" line, the
        // hw-probe allocation-gap verdict measures how far the webview's
        // layout lags a programmatic window resize (prexu-uf4m).
        let last_alloc = std::cell::Cell::new((0i32, 0i32));
        webview_widget.connect_size_allocate(move |w, alloc| {
            let dims = (alloc.width(), alloc.height());
            if dims != last_alloc.get() {
                last_alloc.set(dims);
                log::debug!(
                    "[player:linux] webview allocated {}x{} t={}",
                    dims.0,
                    dims.1,
                    crate::util::epoch_ms()
                );
            }
            // prexu-ertt Phase 1: re-assert only while the overlay is awake.
            // Quiescent, WebKit's freshly computed opaque region is exactly
            // what restores the compositor's opaque fast path for the
            // (opaque) React UI — one of the measured 4K resize-lag shares.
            if overlay_active() {
                clear_opaque_region(w, false);
            }
        });
        // Already realized (unlikely at setup, the toplevel is still hidden) —
        // apply now rather than waiting for a realize that already happened.
        if webview_widget.is_realized() {
            clear_opaque_region(&webview_widget, true);
        }
    }

    // (3) Wire the render lifecycle and store the compositor.
    // (Resolved before `app` moves into the Compositor below; used by the
    // prexu-jlqt boot size guard after install.)
    let saved_state_path = app
        .path()
        .app_config_dir()
        .ok()
        .map(|d| d.join(".window-state.json"));
    let comp = Rc::new(Compositor {
        app,
        overlay,
        gl_area,
        render: RefCell::new(None),
        mpv: RefCell::new(None),
        realized: Cell::new(false),
        gl_fns: Cell::new(None),
        pump_source: RefCell::new(None),
        webview: webview_composited.then(|| webview_widget.clone()),
        applied_margins: Cell::new(None),
    });
    wire_gl_area(&comp);
    COMPOSITOR.with(|c| *c.borrow_mut() = Some(comp));

    // prexu-jlqt: the reparent above kills the in-flight window-state restore
    // (tauri-plugin-window-state re-applies the saved size via tao at window
    // creation; the configure hasn't completed by the time GTK renegotiates
    // the toplevel down to its ~710x660 natural size, and tao never notices —
    // no Resized event, inner_size keeps the stale value). The plugin's
    // tao-level restore_state ALSO gets mangled when re-run after the
    // reparent (2010x2250 requested -> 800x798 materialized, verified
    // 2026-07-12), so read the plugin's saved size ourselves and re-apply it
    // at the GTK layer — the layer where resizes demonstrably stick. Position
    // is compositor-controlled on Wayland (cannot be honored app-side); GTK
    // move is attempted only under X11. Falls back to the tauri.conf.json
    // size when no usable saved state exists (first run). One-shot with a
    // short retry window so a user resize is never fought.
    {
        const MIN: (i32, i32) = (800, 600); // tauri.conf.json minWidth/minHeight
        const CONFIGURED: (i32, i32) = (1280, 800); // tauri.conf.json width/height
        let win = gtk_window.clone();
        let mut checks = 0;
        let mut attempted = false;
        // BAD-725: the monitor work-area fit waits until this guard is done.
        crate::window_fit::LINUX_BOOT_GUARD_ACTIVE
            .store(true, std::sync::atomic::Ordering::Release);
        let guard_done = || {
            crate::window_fit::LINUX_BOOT_GUARD_ACTIVE
                .store(false, std::sync::atomic::Ordering::Release);
        };
        glib::timeout_add_local(std::time::Duration::from_millis(300), move || {
            checks += 1;
            let (w, h) = win.size();
            let below_min = crate::boot_size_needs_guard(
                (w.max(0) as u32, h.max(0) as u32),
                (MIN.0 as u32, MIN.1 as u32),
            );
            if below_min && !attempted {
                attempted = true;
                // Saved size from the plugin's file; None on first run or parse issues.
                let saved: Option<(i32, i32, i32, i32)> = saved_state_path
                    .as_ref()
                    .and_then(|p| std::fs::read_to_string(p).ok())
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                    .and_then(|v| {
                        let m = v.get("main")?;
                        Some((
                            m.get("width")?.as_i64()? as i32,
                            m.get("height")?.as_i64()? as i32,
                            m.get("x")?.as_i64()? as i32,
                            m.get("y")?.as_i64()? as i32,
                        ))
                    })
                    .filter(|(sw, sh, _, _)| *sw >= MIN.0 && *sh >= MIN.1);
                let (tw, th) = saved.map(|(sw, sh, _, _)| (sw, sh)).unwrap_or(CONFIGURED);
                log::info!(
                    "[player:linux] boot size guard: {w}x{h} below min — GTK-layer restore to {tw}x{th} (saved-state={})",
                    saved.is_some()
                );
                win.resize(tw, th);
                if let Some((_, _, sx, sy)) = saved {
                    // Position restore only works where the app controls
                    // placement (X11); Wayland compositors ignore/forbid it.
                    let is_x11 = std::env::var("XDG_SESSION_TYPE")
                        .map(|v| v == "x11")
                        .unwrap_or(false);
                    if is_x11 {
                        win.move_(sx, sy);
                        log::info!("[player:linux] boot position restore (X11): {sx},{sy}");
                    } else {
                        log::debug!(
                            "[player:linux] boot position restore skipped — Wayland placement is compositor-controlled"
                        );
                    }
                }
                return glib::ControlFlow::Continue;
            }
            if below_min && checks >= 5 {
                log::info!(
                    "[player:linux] boot size guard fallback: still {w}x{h} — resizing to {}x{}",
                    CONFIGURED.0, CONFIGURED.1
                );
                win.resize(CONFIGURED.0, CONFIGURED.1);
                guard_done();
                return glib::ControlFlow::Break;
            }
            if !below_min && (attempted || checks >= 10) {
                log::info!(
                    "[player:linux] boot size guard settled: {w}x{h} (gtk-restore-attempted={attempted})"
                );
                guard_done();
                return glib::ControlFlow::Break;
            }
            if checks >= 12 {
                guard_done();
                return glib::ControlFlow::Break;
            }
            glib::ControlFlow::Continue
        });
    }

    log::info!("[player:linux] compositor installed");
}

/// Hand the live mpv handle to the compositor (called from `ensure_init` on a
/// tokio worker). Marshals onto the main thread to create the render context.
pub fn attach_mpv(app: &AppHandle, mpv: Arc<Mpv>) {
    log::info!("[player:linux] attach_mpv — scheduling render-context bind on main thread");
    let app_err = app.clone();
    if let Err(e) = app.run_on_main_thread(move || {
        let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()));
        match comp {
            Some(comp) => {
                comp.applied_margins.set(None);
                match comp.mpv.try_borrow_mut() {
                    Ok(mut g) => *g = Some(mpv),
                    Err(e) => {
                        log::error!("[player:linux] attach_mpv: mpv slot busy: {e}");
                        return;
                    }
                }
                // NOTE: no overlay wake here (prexu-ertt Phase 1) — attach
                // also fires for the boot warmup's parked idle mpv, and boot
                // must stay quiescent. Wake rides the idle-active=false edge
                // in events.rs (set_overlay_active).
                try_create_render_context(&comp);
            }
            None => {
                log::error!("[player:linux] attach_mpv: compositor not installed");
                let _ = app_err.emit(
                    "player://engine-failed",
                    "compositor not installed".to_string(),
                );
            }
        }
    }) {
        log::error!("[player:linux] attach_mpv: run_on_main_thread failed: {e:?}");
    }
}

/// Wait for the GTK render context before issuing loadfile. `attach_mpv`
/// queues its bind on the main thread; publishing PlayerState does not mean
/// that bind has run. A local file can reach vo=libmpv before GTK gets a turn.
/// Network startup usually hides this race. Keep the idle overlay hidden and
/// propagate initialization failures instead of retrying a failed load.
pub(crate) async fn prepare_for_load(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let result = (|| {
            let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()))
                .ok_or("Native compositor is not installed")?;
            ensure_gl_area_attached(&comp);
            // Realize a hidden GLArea without waking the overlay. Its parent
            // is already realized when playback is requested from the UI.
            if !comp.gl_area.is_realized() {
                comp.gl_area.realize();
            }
            try_create_render_context(&comp);
            let ready = comp.render.try_borrow()
                .map_err(|_| "Native render context is busy")?.is_some();
            if !ready {
                return Err("Native render context is not ready");
            }
            log::debug!("[player:linux] render context ready before loadfile");
            Ok(())
        })().map_err(str::to_string);
        let _ = tx.send(result);
    }).map_err(|e| format!("Cannot prepare native render context: {e}"))?;
    rx.await.map_err(|_| "Native render preparation was cancelled".to_string())?
}

/// Parent the GLArea under the overlay as its main (bottom) child, once.
/// Deferred from `install` so browsing never puts the toplevel into GTK's
/// GL paint path (prexu-41cw). Adding to the realized overlay realizes the
/// GLArea, which runs the realize handler; it stays hidden (not drawn).
fn ensure_gl_area_attached(comp: &Compositor) {
    if comp.gl_area.parent().is_some() {
        return;
    }
    comp.gl_area.hide();
    comp.overlay.add(&comp.gl_area);
    log::info!(
        "[player:linux] GtkGLArea attached under the webview (first playback) realized={}",
        comp.gl_area.is_realized()
    );
}

/// Edge-triggered overlay wake/sleep (prexu-ertt Phase 1). Called from the
/// mpv event-pump thread on idle-active flips — a file is loaded ⇔ the
/// overlay must composite video — and force-slept from `detach_mpv` as a
/// teardown backstop. While asleep the GLArea is hidden (GTK skips its
/// per-damage buffer work) and the webview keeps WebKit's own opaque region
/// (compositor fast-paths the opaque React UI).
pub(crate) fn set_overlay_active(app: &AppHandle, active: bool) {
    if !overlay_flag_transition(active) {
        return;
    }
    log::info!(
        "[player:linux] overlay {} — scheduling GTK transition",
        if active { "wake" } else { "sleep" }
    );
    if let Err(e) = app.run_on_main_thread(move || {
        let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()));
        let Some(comp) = comp else {
            log::warn!("[player:linux] overlay transition: compositor not installed");
            return;
        };
        if active {
            ensure_gl_area_attached(&comp);
            // Show first: on a mapped toplevel this realizes the GLArea
            // synchronously, so the realize handler's render-context create
            // runs before the first frame is due.
            comp.gl_area.show();
            if let Some(wv) = comp.webview.as_ref() {
                // WebKit recomputed a real opaque region while quiescent —
                // empty it again so GTK alpha-blends the webview over video.
                clear_opaque_region(wv, false);
            }
            log::info!("[player:linux] overlay awake — GLArea shown, webview opaque region cleared");
        } else {
            comp.gl_area.hide();
            if let Some(wv) = comp.webview.as_ref() {
                restore_opaque_region(wv);
            }
            log::info!("[player:linux] overlay quiescent — GLArea hidden, opaque region GTK-computed");
        }
    }) {
        log::error!("[player:linux] overlay transition: run_on_main_thread failed: {e:?}");
    }
}

/// Free the mpv render context on the main thread and drop the compositor's
/// `Arc<Mpv>` clone. Blocks until the main thread confirms, so the caller
/// (`PlayerState::destroy`) only runs `mpv_terminate_destroy` AFTER the render
/// context is freed (ordering requirement — prexu-60mz.4 bug class).
pub fn detach_mpv(app: &AppHandle) {
    log::info!("[player:linux] detach_mpv — freeing render context on main thread (blocking)");
    // No renders will follow — an un-consumed reveal arm must not leak into
    // the next session's first (pre-PlaybackRestart) frame.
    disarm_first_frame_ready();
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let dispatched = app.run_on_main_thread(move || {
        let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()));
        if let Some(comp) = comp {
            if let Some(src) = comp.pump_source.try_borrow_mut().ok().and_then(|mut g| g.take()) {
                src.remove();
            }
            // mpv render API contract: the SAME GL context that created the
            // render context must be current for every mpv_render_* call,
            // INCLUDING mpv_render_context_free (which the drop below runs).
            // The create path (try_create_render_context) makes it current;
            // without doing so here the free executes against whatever context
            // is current on the main thread — none, or GDK's own paint
            // context — and mpv deletes its GL objects inside GDK's context.
            // That corrupts GTK's compositing state: the toplevel stops
            // committing frames and the window freezes on its last composite
            // (black after resize) even though every thread stays healthy
            // (prexu-3iv3). Skip when unrealized — the GL context is gone and
            // the unrealize handler already freed the render context there.
            if comp.realized.get() {
                comp.gl_area.make_current();
                if let Some(err) = comp.gl_area.error() {
                    log::error!("[player:linux] detach_mpv: make_current failed: {err}");
                }
            } else {
                log::warn!("[player:linux] detach_mpv: GLArea not realized — freeing without context");
            }
            let freed = match comp.render.try_borrow_mut() {
                Ok(mut g) => g.take().is_some(),
                Err(e) => {
                    log::error!("[player:linux] detach_mpv: render slot busy: {e}");
                    false
                }
            };
            if let Ok(mut g) = comp.mpv.try_borrow_mut() {
                let _ = g.take();
            }
            comp.applied_margins.set(None);
            // Teardown backstop (prexu-ertt Phase 1): the idle-active=true
            // edge may never arrive from an mpv that is being destroyed —
            // force the overlay quiescent here. Edge-guarded: a no-op when
            // the idle edge already slept it.
            if overlay_flag_transition(false) {
                comp.gl_area.hide();
                if let Some(wv) = comp.webview.as_ref() {
                    restore_opaque_region(wv);
                }
                log::info!("[player:linux] overlay quiescent (detach) — GLArea hidden, opaque region GTK-computed");
            }
            if freed {
                log::info!("[player:linux] mpv render context freed (detach)");
            }
        }
        let _ = tx.send(());
    });
    match dispatched {
        Ok(()) => {
            if rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .is_err()
            {
                log::warn!("[player:linux] detach_mpv: main-thread teardown not confirmed within 2s");
            }
        }
        Err(e) => log::error!("[player:linux] detach_mpv: run_on_main_thread failed: {e:?}"),
    }
}

// ── In-window minimize: video-margin-ratio application (prexu-axj4.5) ──────────
//
// There is no separate host window to reposition on Linux (see the module
// docs) — the mini-corner inset is achieved by insetting mpv's own video area
// with `video-margin-ratio-left/right/top/bottom`. `commands::minimize`
// computes the four ratios (pure, unit-tested); the functions below apply
// them to the live mpv handle from the GTK main thread.

/// Apply mpv's `video-margin-ratio-*` properties plus the matching subtitle
/// compensation (`sub-scale` / `sub-use-margins`, prexu-91k4), if attached.
/// Panic-free (`try_borrow`, logged early-return) — called both from a
/// main-thread dispatch (`apply_margins_now`/`clear_margins_now`) and
/// directly from the GLArea `resize` signal handler below, both of which
/// already run on the GTK main thread.
fn apply_margin_ratios(comp: &Compositor, ratios: (f64, f64, f64, f64)) {
    let Ok(mb) = comp.mpv.try_borrow() else {
        log::warn!("[player:linux] apply_margin_ratios: mpv slot busy, skipped");
        return;
    };
    let Some(mpv) = mb.as_ref() else {
        log::debug!("[player:linux] apply_margin_ratios: mpv not attached, skipped");
        return;
    };
    let started = std::time::Instant::now();
    let (left, right, top, bottom) = ratios;
    for (name, value) in [
        ("video-margin-ratio-left", left),
        ("video-margin-ratio-right", right),
        ("video-margin-ratio-top", top),
        ("video-margin-ratio-bottom", bottom),
    ] {
        if let Err(e) = mpv.set_property(name, value) {
            log::error!("[player:linux] set_property({name}, {value:.4}) failed: {e:?}");
        }
    }
    // prexu-91k4: margins move the video but NOT mpv's subtitle layer, which
    // keeps rendering at full-surface scale (and into the margins). Scale
    // subs to the mini video height and pin them inside the video rect;
    // zero ratios restore the defaults. Composes with the user's sub style:
    // apply_sub_style drives sub-font-size, this multiplies via sub-scale.
    let (sub_scale, use_margins) = sub_compensation(ratios);
    if let Err(e) = mpv.set_property("sub-scale", sub_scale) {
        log::error!("[player:linux] set_property(sub-scale, {sub_scale:.4}) failed: {e:?}");
    }
    if let Err(e) = mpv.set_property("sub-use-margins", use_margins) {
        log::error!("[player:linux] set_property(sub-use-margins, {use_margins}) failed: {e:?}");
    }
    comp.applied_margins.set(Some(ratios));
    let elapsed_us = started.elapsed().as_micros();
    log::debug!(
        "[player:linux] video-margin-ratio applied left={left:.4} right={right:.4} top={top:.4} bottom={bottom:.4} sub-scale={sub_scale:.4} sub-use-margins={use_margins} in {elapsed_us} us"
    );
    if elapsed_us > 16_000 {
        log::warn!("[player:linux] margin/sub property writes blocked the main thread for {elapsed_us} us");
    }
}

/// Recompute margins from the current `PlayerState::margin_ratios()` (either
/// the in-window minimize inset OR the pop-out's bottom-ratio margin — see
/// `player::MarginState`, prexu-fgrt) against the GLArea's CURRENT logical
/// allocation, then apply them to mpv. Called by `player_enter_minimize` /
/// `player_update_mini_geometry` / `player_enter_popout` after they store the
/// new margin state.
///
/// Dispatches onto the GTK main thread and blocks (bounded by a timeout) so
/// the command stays synchronous — mirroring the Windows `resync_host` call,
/// which likewise applies the new geometry before the command returns.
pub(crate) fn apply_margins_now(app: &AppHandle) {
    let app2 = app.clone();
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let dispatched = app.run_on_main_thread(move || {
        let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()));
        let Some(comp) = comp else {
            log::warn!("[player:linux] apply_margins_now: compositor not installed");
            let _ = tx.send(());
            return;
        };
        let w = comp.gl_area.allocated_width();
        let h = comp.gl_area.allocated_height();
        let Some(ratios) = app2.state::<PlayerState>().margin_ratios(w, h) else {
            log::debug!("[player:linux] apply_margins_now: no margin state, skipping");
            let _ = tx.send(());
            return;
        };
        log::info!(
            "[player:linux] apply_margins_now: allocation={w}x{h} ratios={:?}",
            ratios
        );
        apply_margin_ratios(&comp, ratios);
        let _ = tx.send(());
    });
    match dispatched {
        Ok(()) => {
            if rx.recv_timeout(std::time::Duration::from_secs(1)).is_err() {
                log::warn!("[player:linux] apply_margins_now: main-thread apply not confirmed within 1s");
            }
        }
        Err(e) => log::error!("[player:linux] apply_margins_now: run_on_main_thread failed: {e:?}"),
    }
}

/// Reset all four `video-margin-ratio-*` properties to 0.0 so mpv fills the
/// whole GLArea again. Called by `player_exit_minimize`. Same blocking
/// main-thread dispatch pattern as `apply_margins_now`.
pub(crate) fn clear_margins_now(app: &AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let dispatched = app.run_on_main_thread(move || {
        let comp = COMPOSITOR.with(|c| c.try_borrow().ok().and_then(|g| g.clone()));
        match comp {
            Some(comp) => {
                log::info!("[player:linux] clear_margins_now: resetting video-margin-ratio to 0");
                apply_margin_ratios(&comp, (0.0, 0.0, 0.0, 0.0));
            }
            None => log::warn!("[player:linux] clear_margins_now: compositor not installed"),
        }
        let _ = tx.send(());
    });
    match dispatched {
        Ok(()) => {
            if rx.recv_timeout(std::time::Duration::from_secs(1)).is_err() {
                log::warn!("[player:linux] clear_margins_now: main-thread clear not confirmed within 1s");
            }
        }
        Err(e) => log::error!("[player:linux] clear_margins_now: run_on_main_thread failed: {e:?}"),
    }
}

// ── Render lifecycle ───────────────────────────────────────────────────────────

/// Connect the GtkGLArea `realize` / `render` / `unrealize` signals. Each
/// closure holds only a `Weak<Compositor>` so the widget→compositor edge does
/// not form a reference cycle with the compositor→widget edge.
fn wire_gl_area(comp: &Rc<Compositor>) {
    // realize: GL context becomes current here — create the render context if
    // mpv is already attached, else defer until attach_mpv.
    {
        let weak = Rc::downgrade(comp);
        comp.gl_area.connect_realize(move |area| {
            area.make_current();
            if let Some(err) = area.error() {
                if let Some(c) = weak.upgrade() {
                    record_engine_failure(&c.app, format!("GtkGLArea realize error: {err}"));
                }
                return;
            }
            log::info!("[player:linux] GtkGLArea realized (GL context current)");
            if let Some(c) = weak.upgrade() {
                c.realized.set(true);
                try_create_render_context(&c);
            }
        });
    }

    // render: draw the current mpv frame into the GLArea's own FBO.
    // Panic-free: try_borrow + no unwraps (GTK signal closure = extern "C").
    {
        let weak = Rc::downgrade(comp);
        comp.gl_area.connect_render(move |area, _ctx| {
            let Some(c) = weak.upgrade() else {
                return glib::Propagation::Stop;
            };
            let Ok(rb) = c.render.try_borrow() else {
                log::warn!("[player:linux] render skipped — render slot busy");
                return glib::Propagation::Stop;
            };
            let (Some(render), Some(fns)) = (rb.as_ref(), c.gl_fns.get()) else {
                return glib::Propagation::Stop;
            };
            // Bind the GLArea's FBO/texture BEFORE reading the binding.
            area.attach_buffers();
            let mut fbo_id: i32 = 0;
            // SAFETY: cached core-GL fns; the GLArea context is current inside
            // the render signal. Scissor must be off or glClear is clipped to
            // whatever scissor rect mpv left behind.
            unsafe {
                (fns.get_integerv)(GL_FRAMEBUFFER_BINDING, &mut fbo_id);
                // Fresh, fully-opaque base every frame. Without this the buffer
                // keeps prior contents and GTK's composite accumulates a dim
                // layer pass-over-pass (video "gets darker and darker"; resize
                // reset it by reallocating the buffer) and resize shows stale
                // bands from the old allocation.
                (fns.disable)(GL_SCISSOR_TEST);
                // GTK can leave blending enabled between paints. libmpv's
                // render API requires default GL state: blending its YUV
                // conversion passes can produce near-black output even when
                // render() succeeds. Reset before every draw (including seeks).
                (fns.disable)(GL_BLEND);
                (fns.clear_color)(0.0, 0.0, 0.0, 1.0);
                (fns.clear)(GL_COLOR_BUFFER_BIT);
            }
            let (w, h) =
                fbo_dimensions(area.allocated_width(), area.allocated_height(), area.scale_factor());
            // render_no_block (vendored libmpv2 addition): render() with
            // MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME=0. The default blocking
            // render parks THIS (GTK main) thread in an untimed cond wait for
            // the vo thread's flip_page; a video-margin-ratio reconfig during
            // playback deadlocks that pair circularly and freezes the whole
            // main loop — black video, starved Tauri IPC responses — until
            // any mpv core wakeup (prexu-skr2, diagnosed via live eu-stack).
            // Pacing is ours anyway: the 60 Hz pump + GTK vsync drive frame
            // timing, so target-time blocking buys nothing here.
            let render_started = std::time::Instant::now();
            let rendered = render.render_no_block::<()>(fbo_id, w, h, true);
            match rendered {
                // Success is silent: this fires on every GTK repaint of the
                // overlay (UI animation damage included), so even trace level
                // floods dev logs. Only the error path logs.
                Ok(()) => {
                    // BAD-685: frame-time samples for the [player:stats] line.
                    crate::player::perf::record_frame(render_started, std::time::Instant::now());
                    // prexu-91t8: the load reveal fires HERE — a frame is now
                    // actually in the GLArea buffer (on screen within one GTK
                    // frame-clock cycle) — not on PlaybackRestart. Only on a
                    // successful draw; an errored render leaves the arm set
                    // for the next attempt.
                    if consume_first_frame_ready() {
                        log::info!(
                            "[player:linux] first frame rendered after arm → player://host-window-ready"
                        );
                        let _ = c.app.emit("player://host-window-ready", ());
                    }
                }
                Err(e) => log::trace!("[player:linux] render error: {e:?}"),
            }
            // Force the alpha channel fully opaque AFTER mpv's draw: mpv's GL
            // output does not guarantee alpha=1, and GTK blends the GLArea
            // buffer over the previous window composite using that alpha —
            // any alpha < 1 re-blends (accumulates) instead of replacing.
            // SAFETY: same cached fns; re-bind our FBO first (mpv may have
            // left another framebuffer bound) and re-disable scissor.
            unsafe {
                (fns.bind_framebuffer)(GL_FRAMEBUFFER, fbo_id as u32);
                (fns.disable)(GL_SCISSOR_TEST);
                (fns.color_mask)(0, 0, 0, 1);
                (fns.clear_color)(0.0, 0.0, 0.0, 1.0);
                (fns.clear)(GL_COLOR_BUFFER_BIT);
                (fns.color_mask)(1, 1, 1, 1);
            }
            glib::Propagation::Stop
        });
    }

    // resize: GTK reallocates the GLArea buffers at the new size — queue an
    // immediate repaint so a paused player (pump gated off) still redraws the
    // current frame at the new allocation instead of leaving stale content.
    //
    // Also recompute + re-apply video-margin-ratio-* here (prexu-axj4.5):
    // the minimize inset is a FIXED px rect, so its ratios of the surface
    // change on every resize while minimized — without this the mini region
    // would drift out of the requested corner as soon as the user resized
    // the main window. `margin_ratios()` returns `None` when no margin is
    // active, so this is a no-op during normal playback. For the pop-out's
    // bottom-ratio margin (prexu-fgrt), the ratio is independent of `w`/`h`
    // entirely — see `player::MarginState::PopoutBottomRatio` — so a resize
    // here can never drift it out of sync or warn, unlike the fixed-rect
    // minimize case. Runs on the GTK main thread (this is a GTK signal
    // handler) — panic-free per the module invariant: `weak.upgrade()`
    // early-returns if the compositor is gone, and `apply_margin_ratios`
    // itself uses `try_borrow`.
    {
        let weak = Rc::downgrade(comp);
        comp.gl_area.connect_resize(move |area, w, h| {
            log::debug!("[player:linux] GLArea resize {w}x{h} — queueing repaint");
            area.queue_render();
            let Some(c) = weak.upgrade() else { return };
            if let Some(ratios) = c.app.state::<PlayerState>().margin_ratios(w, h) {
                // BAD-719: unchanged ratios (always the case for the pop-out's
                // bottom-ratio margin) need no mpv writes; each write takes
                // mpv's core lock on this, the render, thread.
                if c.applied_margins.get() == Some(ratios) {
                    log::trace!("[player:linux] resize while margin active — ratios unchanged, no writes");
                    return;
                }
                log::debug!(
                    "[player:linux] resize while margin active — recomputed ratios={:?}",
                    ratios
                );
                apply_margin_ratios(&c, ratios);
            }
        });
    }

    // unrealize: free the render context BEFORE the GL context is destroyed.
    // Panic-free: try_borrow_mut with logged early-return.
    {
        let weak = Rc::downgrade(comp);
        comp.gl_area.connect_unrealize(move |_area| {
            let Some(c) = weak.upgrade() else { return };
            c.realized.set(false);
            if let Some(src) = c.pump_source.try_borrow_mut().ok().and_then(|mut g| g.take()) {
                src.remove();
            }
            match c.render.try_borrow_mut() {
                Ok(mut g) => {
                    if g.take().is_some() {
                        log::info!("[player:linux] GtkGLArea unrealize — mpv render context freed");
                    }
                }
                Err(e) => log::error!("[player:linux] unrealize: render slot busy — context NOT freed: {e}"),
            };
        });
    }
}

/// Create the mpv render context and start the frame pump, if both the GL
/// context (realized) and mpv (attached) are ready. Idempotent; called from both
/// the `realize` handler and `attach_mpv`. Fail-soft.
fn try_create_render_context(comp: &Rc<Compositor>) {
    // Panic-free (runs inside GTK signal / main-thread closures): try_borrow
    // everywhere, logged early-returns, no unwraps.
    match comp.render.try_borrow() {
        Ok(g) if g.is_some() => return,
        Ok(_) => {}
        Err(e) => {
            log::error!("[player:linux] render-context create skipped — render slot busy: {e}");
            return;
        }
    }
    if !comp.realized.get() {
        log::debug!("[player:linux] render-context create deferred — GLArea not realized yet");
        return;
    }
    let mpv = match comp.mpv.try_borrow().map(|g| g.clone()) {
        Ok(Some(m)) => m,
        Ok(None) => {
            log::debug!("[player:linux] render-context create deferred — mpv not attached yet");
            return;
        }
        Err(e) => {
            log::error!("[player:linux] render-context create skipped — mpv slot busy: {e}");
            return;
        }
    };

    comp.gl_area.make_current();
    if let Some(err) = comp.gl_area.error() {
        record_engine_failure(&comp.app, format!("GLArea error before render-context create: {err}"));
        return;
    }

    // RenderContext over the live mpv handle (OpenGL backend). The handle is
    // internally synchronized and `mpv` outlives this context (our Arc clone
    // keeps it alive; detach frees this context before the final Arc drops), so
    // aliasing it here is sound — same pattern as the Windows video_render path.
    let handle = unsafe { &mut *mpv.ctx.as_ptr() };
    let render = match RenderContext::new(
        handle,
        vec![
            RenderParam::ApiType(RenderParamApiType::OpenGl),
            RenderParam::InitParams(OpenGLInitParams {
                get_proc_address,
                ctx: (),
            }),
        ],
    ) {
        Ok(r) => r,
        Err(e) => {
            record_engine_failure(&comp.app, format!("mpv_render_context_create failed: {e:?}"));
            return;
        }
    };

    // Resolve + cache the core-GL entry points the render handler needs (FBO
    // query, clears, colour-mask, framebuffer re-bind).
    let Some(fns) = GlFns::resolve() else {
        record_engine_failure(&comp.app, "core GL entry points unresolved".to_string());
        return;
    };
    comp.gl_fns.set(Some(fns));

    // mpv update-callback (mpv thread) → flip a Send atomic that the 60 Hz pump
    // polls. Avoids the deprecated glib channel and the spike's leaked sender:
    // the callback closure owns its `needs_render` clone, freed when the render
    // context drops.
    let needs_render = Arc::new(AtomicBool::new(true));
    let mut render = render;
    {
        let nr = Arc::clone(&needs_render);
        render.set_update_callback(move || {
            nr.store(true, Ordering::Relaxed);
        });
    }
    match comp.render.try_borrow_mut() {
        Ok(mut g) => *g = Some(render),
        Err(e) => {
            // `render` drops here (frees the mpv render context) — safe, mpv is
            // still alive; the next attach_mpv retries.
            log::error!("[player:linux] render slot busy — created context dropped: {e}");
            return;
        }
    }
    log::info!("[player:linux] mpv render context created (OpenGL backend); starting 60 Hz frame pump");

    // Poll frame notifications at 60 Hz, but only redraw when mpv requests it.
    // Unconditional redraws while playing can saturate GTK/WebKit dispatch on
    // software rendering and delay IPC replies until EOF. Seek/subtitle changes
    // also signal this callback; GTK resize/damage still triggers its own draws.
    let weak = Rc::downgrade(comp);
    // Yield to WebKit/GTK dispatch before scheduling another video repaint.
    // A default-priority timer can keep the main context continuously busy
    // under software rendering, delaying IPC replies until the clip reaches EOF.
    let source = glib::timeout_add_local_full(
        std::time::Duration::from_millis(16),
        glib::Priority::LOW,
        move || {
            let Some(c) = weak.upgrade() else {
                return glib::ControlFlow::Break;
            };
            let signalled = needs_render.swap(false, Ordering::Relaxed);
            if signalled {
                c.gl_area.queue_render();
            }
            glib::ControlFlow::Continue
        },
    );
    match comp.pump_source.try_borrow_mut() {
        Ok(mut g) => {
            // Never leak a previous pump source (idempotence guard).
            if let Some(old) = g.replace(source) {
                old.remove();
            }
        }
        Err(e) => log::error!("[player:linux] pump-source slot busy — pump not stored: {e}"),
    }
}

// ── Unit tests (pure logic only — GTK/GL cannot run headless) ──────────────────

#[cfg(test)]
mod tests {
    use super::{
        engine_failure_reason, fbo_dimensions, overlay_active, overlay_flag_transition,
        sub_compensation,
    };

    #[test]
    fn overlay_flag_edges_and_levels() {
        // One test exercises the whole sequence: the flag is a shared static,
        // so splitting these asserts across tests would race under the
        // parallel runner.
        assert!(!overlay_active(), "boot default must be quiescent");
        assert!(overlay_flag_transition(true), "false→true is an edge");
        assert!(overlay_active());
        assert!(!overlay_flag_transition(true), "true→true must not re-trigger GTK work");
        assert!(overlay_flag_transition(false), "true→false is an edge");
        assert!(!overlay_active());
        assert!(!overlay_flag_transition(false), "false→false must be a no-op (detach after idle-edge sleep)");
    }

    #[test]
    fn fbo_dimensions_scale_1_is_identity() {
        assert_eq!(fbo_dimensions(1920, 1080, 1), (1920, 1080));
    }

    #[test]
    fn fbo_dimensions_hidpi_multiplies_by_scale() {
        // 1280×720 logical @ 2× DPI → 2560×1440 physical.
        assert_eq!(fbo_dimensions(1280, 720, 2), (2560, 1440));
    }

    #[test]
    fn fbo_dimensions_zero_allocation_is_zero() {
        // Pre-allocation (GLArea not yet laid out) must not underflow/negate.
        assert_eq!(fbo_dimensions(0, 0, 1), (0, 0));
    }

    #[test]
    fn fbo_dimensions_fractional_scale_rounds_via_gtk() {
        // GTK reports scale_factor as an integer (1 on a 150% display where the
        // font scale, not the surface scale, carries the .5), so the physical
        // size is a clean integer multiple.
        assert_eq!(fbo_dimensions(1000, 500, 3), (3000, 1500));
    }

    #[test]
    fn sub_compensation_defaults_when_not_minimized() {
        // Zero ratios = not minimized (or margins just cleared): mpv defaults.
        assert_eq!(sub_compensation((0.0, 0.0, 0.0, 0.0)), (1.0, true));
    }

    #[test]
    fn sub_compensation_scales_by_mini_height_fraction() {
        // 1600×900 window, 480×270 mini, 16px padding, bottom-right corner:
        // top = (900-270-16)/900, bottom = 16/900 → video height 270/900 = 0.3.
        let top = (900.0 - 270.0 - 16.0) / 900.0;
        let bottom = 16.0 / 900.0;
        let (scale, use_margins) = sub_compensation((0.69, 0.01, top, bottom));
        assert!((scale - 0.3).abs() < 1e-9);
        assert!(!use_margins);
    }

    #[test]
    fn sub_compensation_ignores_width_margins() {
        // mpv sizes subtitle text by height; only the height axis matters.
        let (scale, _) = sub_compensation((0.9, 0.05, 0.25, 0.25));
        assert!((scale - 0.5).abs() < 1e-9);
    }

    #[test]
    fn sub_compensation_clamps_degenerate_height_margins() {
        // Height margins summing past 1.0 (can't happen via MAX_MARGIN_RATIO,
        // guarded anyway) must not produce a non-positive scale.
        let (scale, use_margins) = sub_compensation((0.0, 0.0, 0.7, 0.7));
        assert!((scale - 0.01).abs() < 1e-9);
        assert!(!use_margins);
    }

    #[test]
    fn engine_failure_reason_default_none() {
        // No failure recorded in a fresh process (record_engine_failure needs an
        // AppHandle and is never called in unit tests).
        assert!(engine_failure_reason().is_none());
    }

    #[test]
    fn first_frame_reveal_is_one_shot_and_disarmable() {
        use std::sync::atomic::Ordering;
        // The whole arm/consume/disarm sequence lives in ONE test: the flag is
        // a process-global static and parallel tests would race it.
        // (arm_first_frame_ready needs an AppHandle for the queue_render
        // nudge, so the arm side is exercised via the static directly.)
        super::disarm_first_frame_ready();
        assert!(!super::consume_first_frame_ready(), "un-armed consume must be false");

        super::FIRST_FRAME_READY_ARMED.store(true, Ordering::Release);
        assert!(super::consume_first_frame_ready(), "armed consume fires once");
        assert!(!super::consume_first_frame_ready(), "second consume must not re-fire");

        super::FIRST_FRAME_READY_ARMED.store(true, Ordering::Release);
        super::disarm_first_frame_ready();
        assert!(
            !super::consume_first_frame_ready(),
            "disarm drops a stale arm before it can fire"
        );
    }
}

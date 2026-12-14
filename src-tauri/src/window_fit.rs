//! Keep the restored main window inside the monitor it opens on, and keep a
//! tiled / pop-out / fullscreen geometry out of the saved window state
//! (BAD-725).
//!
//! `tauri-plugin-window-state` restores the last saved inner size verbatim.
//! It only checks that the saved *position* intersects a monitor; the size is
//! never compared with anything. Two things then go wrong on a multi-monitor
//! desktop:
//!
//! - A size saved on a big monitor (or a half-screen tile of one, e.g.
//!   1920x2132 on a 3840x2160 panel) is re-applied when the window opens on a
//!   smaller monitor. On Wayland the compositor picks the monitor and the
//!   position, so the app cannot even move the window back to where the size
//!   came from. The bottom of the window ends up below the screen.
//! - The plugin saves the size on every `Resized` that is not "maximized".
//!   A compositor edge tile, the player pop-out and (on some backends)
//!   fullscreen are not maximized, so their geometry is saved as if it were
//!   the user's normal window size.
//!   The pop-out and fullscreen sizes are replaced with the normal size. A
//!   tile the user closed the window from is kept (as a normal window, since
//!   no client can ask KWin to re-tile it), so the next launch reopens where
//!   the user snapped it instead of at the pre-tile size (BAD-755).
//!
//! The boot fit runs once the window is mapped and its monitor is known. A
//! saved size that fits the monitor's work area is kept untouched. One that
//! does not fit is replaced by [`FALLBACK_FRACTION`] of the work area, never
//! below the configured minimum size. A maximized or fullscreen window is left
//! to the window manager (the plugin re-maximizes it; its saved size is the
//! un-maximized one).
//!
//! Windows has its own boot fit, `window_work_area::fit` (Win32 work area,
//! shrink-and-translate), which predates this module and stays.
//!
//! Position: under X11 and on macOS the app can place its window, so an
//! out-of-bounds window is also centred in the work area. Under Wayland the
//! compositor places toplevels and ignores client positions; this module does
//! not try to work around that. GDK also reports the full monitor geometry as
//! the work area on Wayland (there is no protocol for panel struts), so a
//! saved size can still overlap a panel there by up to the panel's height.
//!
//! Window-manager rules: the fit never moves a window and only shrinks one
//! that does not fit the monitor the compositor actually put it on, so a KWin
//! rule that places and sizes the window on a monitor where that size fits is
//! left exactly as the rule made it (checked in a nested KWin 6.6 with an
//! "apply initially" size + position rule). Note that KWin matches the
//! window class *case-sensitively* under "Exact match": Prexu's Wayland
//! app_id is `Prexu` (it must match `Prexu.desktop`), so a rule for `prexu`
//! never applies.

// Windows uses `window_work_area::fit` for the boot fit, so there only the
// saved-size tracker is live; the fit helpers are exercised by the tests.
// macOS never reports a compositor tile (`WindowMode::Tiled`).
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Share of the work area used when the saved size does not fit.
pub(crate) const FALLBACK_FRACTION: f64 = 0.8;

/// How long after the window leaves the player's fullscreen or pop-out its
/// mode changes are the compositor settling, not the user (BAD-755). KWin can
/// send the un-fullscreen configure and a maximize as two configures a few
/// milliseconds apart; no user maximizes a window that quickly.
pub(crate) const PLAYER_EXIT_SETTLE: Duration = Duration::from_secs(2);

/// tauri.conf.json minWidth/minHeight (matches `BOOT_MIN_SIZE` in lib.rs).
pub(crate) const MIN_SIZE: (u32, u32) = (800, 600);

/// What the window manager says about the window right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WindowMode {
    /// A free-floating window whose size is the user's choice.
    Normal,
    Maximized,
    Fullscreen,
    /// Compositor edge/quick tile (GDK `TILED` / `*_TILED` state bits).
    Tiled,
    /// The player's compact always-on-top pop-out.
    PopOut,
}

impl WindowMode {
    fn is_normal(self) -> bool {
        self == WindowMode::Normal
    }
}

/// Boot-time decision for a restored window. `None` = leave it as it is.
///
/// `size` and `work` must be in the same unit (both GTK logical, or both
/// physical).
pub(crate) fn boot_fit_size(
    mode: WindowMode,
    size: (u32, u32),
    work: (u32, u32),
    min: (u32, u32),
) -> Option<(u32, u32)> {
    if !mode.is_normal() {
        return None;
    }
    if work.0 == 0 || work.1 == 0 {
        return None;
    }
    if size.0 <= work.0 && size.1 <= work.1 {
        return None;
    }
    let axis = |work: u32, min: u32| -> u32 {
        let target = (work as f64 * FALLBACK_FRACTION).round() as u32;
        // The minimum wins over the fraction, but never beyond the work area
        // itself (an 800x600 floor on a smaller screen would be off-screen).
        target.max(min).min(work)
    };
    Some((axis(work.0, min.0), axis(work.1, min.1)))
}

/// Where to put a window of `size` so that it lies inside `work`
/// (`(x, y, width, height)`). A window already fully inside keeps its
/// position; any other window is centred.
pub(crate) fn position_in_work_area(
    pos: (i32, i32),
    size: (u32, u32),
    work: (i32, i32, u32, u32),
) -> (i32, i32) {
    let (wx, wy, ww, wh) = work;
    let inside = pos.0 >= wx
        && pos.1 >= wy
        && pos.0 as i64 + size.0 as i64 <= wx as i64 + ww as i64
        && pos.1 as i64 + size.1 as i64 <= wy as i64 + wh as i64;
    if inside {
        return pos;
    }
    let centre = |origin: i32, span: u32, len: u32| -> i32 {
        origin + ((span as i64 - len as i64) / 2).max(0) as i32
    };
    (centre(wx, ww, size.0), centre(wy, wh, size.1))
}

// ── Saved-size tracking ─────────────────────────────────────────────────────

/// What the window was doing the last time we looked, and the last size and
/// position it had while it was a normal window. Fed from
/// `WindowEvent::Resized` / `Moved`, and seeded once at registration.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct NormalSizeTracker {
    last_normal: Option<(u32, u32)>,
    last_normal_pos: Option<(i32, i32)>,
    mode: WindowMode,
    /// Whether the user's own (non-fullscreen) state is maximized, or `None`
    /// before anything is known. Leaving fullscreen can hand the window back
    /// as maximized when the user never maximized it (KDE Plasma Wayland,
    /// BAD-755), so that maximize must not change it.
    user_maximized: Option<bool>,
    /// When the window last left fullscreen or the pop-out.
    player_exit_at: Option<Instant>,
    /// Last size and position the window had while tiled by the compositor.
    last_tile: Option<(u32, u32)>,
    last_tile_pos: Option<(i32, i32)>,
    /// Whether the user's own (non-fullscreen) state is a compositor tile:
    /// closing then saves the tile's geometry so the next launch reopens
    /// where the user snapped it, as a normal window (BAD-755).
    user_tiled: bool,
}

impl Default for NormalSizeTracker {
    fn default() -> Self {
        Self::new()
    }
}

/// What the exit plugin rewrites in the `main` window-state entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StatePatch {
    pub(crate) size: Option<(u32, u32)>,
    pub(crate) position: Option<(i32, i32)>,
    /// `maximized` to write back, or `None` to keep the plugin's value.
    pub(crate) maximized: Option<bool>,
}

impl NormalSizeTracker {
    pub(crate) const fn new() -> Self {
        Self {
            last_normal: None,
            last_normal_pos: None,
            mode: WindowMode::Normal,
            user_maximized: None,
            player_exit_at: None,
            last_tile: None,
            last_tile_pos: None,
            user_tiled: false,
        }
    }

    /// Record a mode the window is in at `now`. Normal and tiled are the
    /// user's un-maximized states. Maximized counts as the user's choice only
    /// when the window was a normal or tiled window just before. Fullscreen
    /// and the pop-out are the player's and never change it, and neither does
    /// anything in the [`PLAYER_EXIT_SETTLE`] after the window leaves them:
    /// that is the compositor handing the window back, possibly maximized
    /// (BAD-755), and the state from before the player took it still holds.
    fn set_mode(&mut self, mode: WindowMode, now: Instant) {
        let player = |m: WindowMode| matches!(m, WindowMode::Fullscreen | WindowMode::PopOut);
        if player(self.mode) && !player(mode) {
            self.player_exit_at = Some(now);
        }
        let settling = self
            .player_exit_at
            .is_some_and(|t| now.saturating_duration_since(t) < PLAYER_EXIT_SETTLE);
        if !settling {
            match mode {
                WindowMode::Normal | WindowMode::Tiled => {
                    self.user_maximized = Some(false);
                    self.user_tiled = mode == WindowMode::Tiled;
                }
                WindowMode::Maximized
                    if matches!(self.mode, WindowMode::Normal | WindowMode::Tiled) =>
                {
                    self.user_maximized = Some(true)
                }
                _ => {}
            }
        }
        self.mode = mode;
    }

    fn abnormal(&self) -> bool {
        !self.mode.is_normal()
    }

    pub(crate) fn observe(&mut self, mode: WindowMode, inner: (u32, u32)) {
        self.observe_at(mode, inner, Instant::now());
    }

    pub(crate) fn observe_at(&mut self, mode: WindowMode, inner: (u32, u32), now: Instant) {
        if inner.0 > 0 && inner.1 > 0 {
            match mode {
                WindowMode::Normal => self.last_normal = Some(inner),
                WindowMode::Tiled => self.last_tile = Some(inner),
                _ => {}
            }
        }
        self.set_mode(mode, now);
    }

    /// Outer position while the window is in `mode`. Only a normal window's
    /// position is kept: the pop-out sits in a screen corner, and a tile or
    /// fullscreen window sits at the monitor origin.
    pub(crate) fn observe_position(&mut self, mode: WindowMode, pos: (i32, i32)) {
        match mode {
            WindowMode::Normal => self.last_normal_pos = Some(pos),
            WindowMode::Tiled => self.last_tile_pos = Some(pos),
            _ => {}
        }
        self.set_mode(mode, Instant::now());
    }

    /// Fill in the normal geometry from the window-state file the session was
    /// restored from, where nothing has been observed yet. A session that
    /// opens fullscreen or maximized never sees a normal `Resized`, and the
    /// plugin's saved width/height/x/y are the normal geometry (BAD-737).
    /// A later normal observation still wins.
    pub(crate) fn seed_saved(
        &mut self,
        size: Option<(u32, u32)>,
        pos: Option<(i32, i32)>,
        maximized: Option<bool>,
    ) {
        if self.user_maximized.is_none() {
            self.user_maximized = maximized;
        }
        if self.last_normal.is_none() {
            self.last_normal = size.filter(|s| s.0 > 0 && s.1 > 0);
        }
        if self.last_normal_pos.is_none() {
            self.last_normal_pos = pos;
        }
    }

    /// Mode change without a resize (e.g. the window is closed while tiled).
    pub(crate) fn observe_mode(&mut self, mode: WindowMode) {
        self.observe_mode_at(mode, Instant::now());
    }

    pub(crate) fn observe_mode_at(&mut self, mode: WindowMode, now: Instant) {
        self.set_mode(mode, now);
    }

    /// The size the window-state file must hold instead of what the plugin
    /// wrote, or `None` when the plugin's value is already the normal size.
    /// Maximized is handled by the plugin itself (it never saves a maximized
    /// size), but correcting it too is harmless: both are the last normal size.
    pub(crate) fn correction(&self) -> Option<(u32, u32)> {
        if self.abnormal() {
            self.last_normal
        } else {
            None
        }
    }

    /// Like [`Self::correction`], but also when the window was normal: on
    /// Linux the plugin's own value is the GTK configure size, which includes
    /// client-side-decoration margins, so the tracked content size always wins.
    pub(crate) fn correction_always(&self) -> Option<(u32, u32)> {
        self.last_normal
    }

    /// Everything the exit plugin rewrites. The position is only replaced
    /// when the window closed outside its normal mode: the plugin saved the
    /// pop-out corner (or the tile / monitor origin), and the next launch
    /// would open the normal-size window there (BAD-735).
    ///
    /// A window the user left in a compositor tile (with or without a player
    /// fullscreen round trip since) saves the tile's size, and its position
    /// when known, as the normal geometry: no client can ask KWin to re-tile
    /// it, so the next launch reopens as a normal window the size of the tile
    /// instead of at the pre-tile size (BAD-755).
    pub(crate) fn exit_patch(&self, always_size: bool) -> StatePatch {
        if self.user_tiled && self.user_maximized != Some(true) {
            if let Some(tile) = self.last_tile {
                return StatePatch {
                    size: Some(tile),
                    position: self.last_tile_pos,
                    maximized: self.user_maximized,
                };
            }
        }
        StatePatch {
            size: if always_size {
                self.correction_always()
            } else {
                self.correction()
            },
            position: if self.abnormal() {
                self.last_normal_pos
            } else {
                None
            },
            maximized: self.user_maximized,
        }
    }
}

static TRACKER: Mutex<NormalSizeTracker> = Mutex::new(NormalSizeTracker::new());

pub(crate) fn record_resize(mode: WindowMode, inner: (u32, u32)) {
    if let Ok(mut t) = TRACKER.lock() {
        let was = *t;
        t.observe(mode, inner);
        if was.mode != t.mode {
            log::debug!("[window] fit: mode {mode:?} at {}x{}", inner.0, inner.1);
        }
    }
}

pub(crate) fn record_position(mode: WindowMode, pos: (i32, i32)) {
    if let Ok(mut t) = TRACKER.lock() {
        t.observe_position(mode, pos);
    }
}

/// Size, position and `maximized` read from the window-state file.
pub(crate) type SavedGeometry = (Option<(u32, u32)>, Option<(i32, i32)>, Option<bool>);

/// Normal size and position stored in the `main` entry of the window-state
/// file JSON. The plugin never writes a maximized size there, and the exit
/// plugin replaces a fullscreen / pop-out / tile one, so these are the last
/// normal geometry.
pub(crate) fn saved_normal_geometry(json: &str) -> SavedGeometry {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else {
        return (None, None, None);
    };
    let main = &v["main"];
    let uint = |k: &str| main[k].as_u64().and_then(|n| u32::try_from(n).ok());
    let int = |k: &str| main[k].as_i64().and_then(|n| i32::try_from(n).ok());
    let size = uint("width").zip(uint("height"));
    let pos = int("x").zip(int("y"));
    (size, pos, main["maximized"].as_bool())
}

fn seed_from_state_file(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let Ok(dir) = window.app_handle().path().app_config_dir() else {
        return;
    };
    let path = dir.join(tauri_plugin_window_state::DEFAULT_FILENAME);
    let Ok(json) = std::fs::read_to_string(&path) else {
        return;
    };
    let (size, pos, maximized) = saved_normal_geometry(&json);
    if let Ok(mut t) = TRACKER.lock() {
        t.seed_saved(size, pos, maximized);
    }
    log::debug!("[window] fit: saved normal geometry {size:?} at {pos:?}, maximized {maximized:?}");
}

pub(crate) fn record_mode(mode: WindowMode) {
    if let Ok(mut t) = TRACKER.lock() {
        t.observe_mode(mode);
    }
}

/// Rewrite the `main` entry of the window-state file JSON. Returns the new
/// JSON, or `None` if the document has no usable `main` entry.
///
/// `decorated` is always written back as `true`: Prexu never leaves its main
/// window undecorated on purpose, only the pop-out drops the title bar, and
/// the plugin saves `DECORATIONS` from whatever the window is at close. A
/// saved `false` opens the next launch as a frameless window (BAD-735).
///
/// On Windows and Linux `fullscreen` is always written back as `false`: there
/// the main window is only ever fullscreen for the player, which leaves it
/// when it unmounts, so a saved `true` reopened the library fullscreen over
/// the taskbar (BAD-736). macOS keeps the plugin's value, because the user
/// can put the whole window into native fullscreen from the title bar.
///
/// `maximized` is replaced by the user's own state from before fullscreen
/// when it is known: on KDE Plasma Wayland the window can come back from the
/// player's fullscreen as maximized, and the plugin saved that (BAD-755).
pub(crate) fn patch_state_json(json: &str, patch: &StatePatch) -> Option<String> {
    patch_state_json_for(json, patch, !cfg!(target_os = "macos"))
}

fn patch_state_json_for(json: &str, patch: &StatePatch, clear_fullscreen: bool) -> Option<String> {
    let mut v: serde_json::Value = serde_json::from_str(json).ok()?;
    let main = v.get_mut("main")?.as_object_mut()?;
    if let Some((w, h)) = patch.size {
        main.insert("width".into(), w.into());
        main.insert("height".into(), h.into());
    }
    if let Some((x, y)) = patch.position {
        main.insert("x".into(), x.into());
        main.insert("y".into(), y.into());
    }
    if let Some(maximized) = patch.maximized {
        main.insert("maximized".into(), maximized.into());
    }
    main.insert("decorated".into(), true.into());
    if clear_fullscreen {
        main.insert("fullscreen".into(), false.into());
    }
    serde_json::to_string(&v).ok()
}

/// A plugin that must be registered AFTER `tauri-plugin-window-state`.
/// Plugins receive `RunEvent::Exit` in registration order, so this runs right
/// after the window-state plugin has written its file and replaces a tiled /
/// pop-out / fullscreen size with the last normal size. On Linux it always
/// writes the tracked content size (see [`restorable_size`]).
pub(crate) fn exit_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri::Manager;
    tauri::plugin::Builder::new("prexu-window-fit")
        .on_event(|app, event| {
            if !matches!(event, tauri::RunEvent::Exit) {
                return;
            }
            let always = cfg!(target_os = "linux");
            let Some(patch) = TRACKER.lock().ok().map(|t| t.exit_patch(always)) else {
                return;
            };
            let Ok(dir) = app.path().app_config_dir() else {
                return;
            };
            let path = dir.join(tauri_plugin_window_state::DEFAULT_FILENAME);
            let Ok(original) = std::fs::read_to_string(&path) else {
                log::debug!("[window] fit: no window-state file to correct");
                return;
            };
            match patch_state_json(&original, &patch) {
                Some(json) if json != original => match std::fs::write(&path, json) {
                    Ok(()) => log::info!(
                        "[window] fit: corrected saved window state (size {:?}, position {:?}, maximized {:?}, frame/fullscreen flags)",
                        patch.size,
                        patch.position,
                        patch.maximized
                    ),
                    Err(e) => log::warn!("[window] fit: could not rewrite window state: {e}"),
                },
                Some(_) => {}
                None => log::debug!("[window] fit: no window-state entry to correct"),
            }
        })
        .build()
}

/// Current mode of the main window from tauri's cross-platform state
/// (Windows, macOS). Edge snap on Windows is not visible here; the Win32
/// work-area fit at boot covers a snapped size that was saved.
#[cfg(not(target_os = "linux"))]
pub(crate) fn tauri_mode(window: &tauri::WebviewWindow) -> WindowMode {
    #[cfg(target_os = "windows")]
    let popout = {
        use tauri::Manager;
        window
            .app_handle()
            .try_state::<crate::player::PlayerState>()
            .map(|s| s.is_in_popout())
            .unwrap_or(false)
    };
    #[cfg(not(target_os = "windows"))]
    let popout = false;
    if window.is_fullscreen().unwrap_or(false) {
        WindowMode::Fullscreen
    } else if window.is_maximized().unwrap_or(false) {
        WindowMode::Maximized
    } else if popout {
        WindowMode::PopOut
    } else {
        WindowMode::Normal
    }
}

/// Current mode of the main window on this platform. Main thread only.
pub(crate) fn current_mode(window: &tauri::WebviewWindow) -> WindowMode {
    #[cfg(target_os = "linux")]
    return linux_mode(window);
    #[cfg(not(target_os = "linux"))]
    return tauri_mode(window);
}

/// The size that, handed back to `set_size` by tauri-plugin-window-state at
/// the next start, reproduces the window's current content size (physical px).
///
/// On Linux tao's `inner_size()` is the GTK `configure-event` size, which
/// under client-side decorations includes GTK's shadow margins and header bar
/// (+52x+89 logical px measured in a nested KWin 6.6 without a decoration
/// plugin), while the restore resizes the GTK *content*. Saving the former and
/// restoring it as the latter grows the window on every launch, so on Linux
/// the content size from `GtkWindow::size()` is used. Main thread only.
fn restorable_size(win: &tauri::WebviewWindow) -> Option<(u32, u32)> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::*;
        let gtk_window = win.gtk_window().ok()?;
        let (w, h) = gtk_window.size();
        let scale = win.scale_factor().unwrap_or(1.0);
        Some((
            (w.max(0) as f64 * scale).round() as u32,
            (h.max(0) as f64 * scale).round() as u32,
        ))
    }
    #[cfg(not(target_os = "linux"))]
    {
        win.inner_size().ok().map(|s| (s.width, s.height))
    }
}

/// Feed the saved-size tracker from the main window's events. Register once.
pub(crate) fn track_main_window(window: &tauri::WebviewWindow) {
    // A session restored fullscreen or maximized has no normal geometry to
    // observe; start from the one in the file it was restored from, so
    // closing it again does not save the fullscreen size (BAD-737). The file
    // is only rewritten at exit, so it still holds the restored values here.
    seed_from_state_file(window);
    // Seed with the geometry the window has now. On Windows and macOS the
    // restore and the boot fit run before this listener exists, and a window
    // the user never resizes emits no further normal `Resized`: closing it
    // from the pop-out then had no normal size to put back, and the plugin's
    // pop-out size stayed in the file (BAD-735). Not on Linux: there the GTK
    // size before the boot size guard is the reparent's natural size, and
    // the always-on correction would save it; Linux gets its normal
    // `Resized` events when the window maps.
    #[cfg(not(target_os = "linux"))]
    {
        let mode = current_mode(window);
        if let Some(inner) = restorable_size(window) {
            record_resize(mode, inner);
        }
        if let Ok(pos) = window.outer_position() {
            record_position(mode, (pos.x, pos.y));
        }
    }
    let win = window.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Resized(size) => {
            let inner = restorable_size(&win).unwrap_or((size.width, size.height));
            record_resize(current_mode(&win), inner);
        }
        // A minimized window is parked off-screen (-32000,-32000 on Windows).
        tauri::WindowEvent::Moved(pos) if !win.is_minimized().unwrap_or(false) => {
            record_position(current_mode(&win), (pos.x, pos.y));
        }
        tauri::WindowEvent::CloseRequested { .. } => {
            let mode = current_mode(&win);
            log::debug!("[window] fit: close requested in mode {mode:?}");
            // The last Resized can predate GTK's final allocation; measure again.
            match restorable_size(&win) {
                Some(inner) if matches!(mode, WindowMode::Normal | WindowMode::Tiled) => {
                    record_resize(mode, inner)
                }
                _ => record_mode(mode),
            }
        }
        _ => {}
    });
}

// ── Linux (GTK) ─────────────────────────────────────────────────────────────

/// A window that is tiled to some edges but not to all four is a half or
/// quarter tile, whatever else its state says. A real maximize carries no
/// tiled edges (or all four), so `MAXIMIZED` together with a partial tile is
/// read as the tile: saving it as maximized reopens a half-screen snap as a
/// full-screen window (BAD-755).
#[cfg(target_os = "linux")]
fn gdk_mode(state: gtk::gdk::WindowState, popout: bool) -> WindowMode {
    use gtk::gdk::WindowState as S;
    let edges = [S::LEFT_TILED, S::RIGHT_TILED, S::TOP_TILED, S::BOTTOM_TILED];
    let tiled_edges = edges.iter().filter(|e| state.contains(**e)).count();
    let partial_tile = (1..4).contains(&tiled_edges);
    if state.contains(S::FULLSCREEN) {
        WindowMode::Fullscreen
    } else if state.contains(S::MAXIMIZED) && !partial_tile {
        WindowMode::Maximized
    } else if state.contains(S::MAXIMIZED) || tiled_edges > 0 || state.contains(S::TILED) {
        WindowMode::Tiled
    } else if popout {
        WindowMode::PopOut
    } else {
        WindowMode::Normal
    }
}

/// Current mode of the main window. Main thread only (GTK).
#[cfg(target_os = "linux")]
pub(crate) fn linux_mode(window: &tauri::WebviewWindow) -> WindowMode {
    use gtk::prelude::*;
    use tauri::Manager;
    let popout = window
        .app_handle()
        .try_state::<crate::player::PlayerState>()
        .map(|s| s.is_in_popout())
        .unwrap_or(false);
    let state = window
        .gtk_window()
        .ok()
        .and_then(|w| w.window())
        .map(|g| g.state())
        .unwrap_or_else(gtk::gdk::WindowState::empty);
    gdk_mode(state, popout)
}

/// Set by the prexu-jlqt boot size guard while it may still resize the
/// window. The boot fit waits for it so the two never fight.
#[cfg(target_os = "linux")]
pub(crate) static LINUX_BOOT_GUARD_ACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Fit the restored main window into its monitor's work area once it is
/// mapped and its monitor is known. Polls on the GTK main loop; gives up after
/// ~15 s so a late user resize is never fought.
#[cfg(target_os = "linux")]
pub(crate) fn install_linux_boot_fit(window: &tauri::WebviewWindow) {
    use gtk::prelude::*;
    use std::sync::atomic::Ordering;
    let gtk_window = match window.gtk_window() {
        Ok(w) => w,
        Err(e) => {
            log::warn!("[window] fit: gtk_window unavailable: {e:?}");
            return;
        }
    };
    let win = window.clone();
    let mut ticks = 0u32;
    // Size seen on the previous tick while mapped. The fit only measures once
    // the window has been mapped for a full tick at a steady size: on Wayland
    // GDK learns the window's monitor from wl_surface.enter, which arrives
    // after the compositor has placed it. Before that, monitor_at_window()
    // falls back to the (meaningless) client position 0,0 and can name the
    // wrong monitor, which would shrink a window a KWin rule just put on a
    // bigger one.
    let mut settled_size: Option<(i32, i32)> = None;
    glib::timeout_add_local(std::time::Duration::from_millis(250), move || {
        ticks += 1;
        if ticks > 60 {
            log::info!("[window] fit: gave up waiting for a mapped window with a monitor");
            return glib::ControlFlow::Break;
        }
        if LINUX_BOOT_GUARD_ACTIVE.load(Ordering::Acquire) || !gtk_window.is_visible() {
            settled_size = None;
            return glib::ControlFlow::Continue;
        }
        let Some(gdk_win) = gtk_window.window() else {
            return glib::ControlFlow::Continue;
        };
        let (w, h) = gtk_window.size();
        if crate::boot_size_needs_guard((w.max(0) as u32, h.max(0) as u32), MIN_SIZE) {
            // Still at the reparent's natural size; the guard is not done.
            settled_size = None;
            return glib::ControlFlow::Continue;
        }
        if settled_size != Some((w, h)) {
            settled_size = Some((w, h));
            return glib::ControlFlow::Continue;
        }
        let display = gdk_win.display();
        let Some(monitor) = display.monitor_at_window(&gdk_win) else {
            return glib::ControlFlow::Continue;
        };
        let wa = monitor.workarea();
        let mode = linux_mode(&win);
        let work = (wa.width().max(0) as u32, wa.height().max(0) as u32);
        let model = monitor.model().map(|m| m.to_string()).unwrap_or_default();
        match boot_fit_size(mode, (w as u32, h as u32), work, MIN_SIZE) {
            None => log::info!(
                "[window] fit: {w}x{h} fits monitor '{model}' work area {}x{} (mode {mode:?}) — kept",
                work.0,
                work.1
            ),
            Some((tw, th)) => {
                log::info!(
                    "[window] fit: {w}x{h} exceeds monitor '{model}' work area {}x{} — resizing to {tw}x{th}",
                    work.0,
                    work.1
                );
                gtk_window.resize(tw as i32, th as i32);
                // The GDK backend decides, not the session type: an X11
                // backend under XWayland can still be placed by the app.
                let is_x11 = display.type_().name().contains("X11");
                if is_x11 {
                    let (x, y) = gtk_window.position();
                    let (nx, ny) = position_in_work_area(
                        (x, y),
                        (tw, th),
                        (wa.x(), wa.y(), work.0, work.1),
                    );
                    if (nx, ny) != (x, y) {
                        gtk_window.move_(nx, ny);
                        log::info!("[window] fit: moved {x},{y} -> {nx},{ny} (X11)");
                    }
                } else {
                    log::debug!("[window] fit: position left to the Wayland compositor");
                }
            }
        }
        glib::ControlFlow::Break
    });
}

// ── macOS ───────────────────────────────────────────────────────────────────

/// Fit the restored main window into the work area of its monitor (or the
/// primary monitor while it has none). Physical pixels throughout.
#[cfg(target_os = "macos")]
pub(crate) fn fit_macos(window: &tauri::WebviewWindow) {
    let result = (|| -> tauri::Result<()> {
        let mode = if window.is_fullscreen()? {
            WindowMode::Fullscreen
        } else if window.is_maximized()? {
            WindowMode::Maximized
        } else {
            WindowMode::Normal
        };
        let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) else {
            return Ok(());
        };
        let wa = *monitor.work_area();
        let work = (wa.size.width, wa.size.height);
        let outer = window.outer_size()?;
        let inner = window.inner_size()?;
        let frame = (
            outer.width.saturating_sub(inner.width),
            outer.height.saturating_sub(inner.height),
        );
        let min = (
            (MIN_SIZE.0 as f64 * monitor.scale_factor()).round() as u32,
            (MIN_SIZE.1 as f64 * monitor.scale_factor()).round() as u32,
        );
        let mut size = (outer.width, outer.height);
        if let Some((tw, th)) = boot_fit_size(mode, size, work, min) {
            log::info!(
                "[window] fit: {}x{} exceeds work area {}x{} — resizing to {tw}x{th}",
                size.0,
                size.1,
                work.0,
                work.1
            );
            window.set_size(tauri::PhysicalSize::new(
                tw.saturating_sub(frame.0),
                th.saturating_sub(frame.1),
            ))?;
            size = (tw, th);
        }
        if mode.is_normal() {
            let pos = window.outer_position()?;
            let (nx, ny) = position_in_work_area(
                (pos.x, pos.y),
                size,
                (wa.position.x, wa.position.y, work.0, work.1),
            );
            if (nx, ny) != (pos.x, pos.y) {
                window.set_position(tauri::PhysicalPosition::new(nx, ny))?;
                log::info!("[window] fit: moved {},{} -> {nx},{ny}", pos.x, pos.y);
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        log::warn!("[window] fit failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DP4: (u32, u32) = (3440, 1440);

    #[test]
    fn saved_size_taller_than_work_area_falls_back_to_80_percent() {
        // The owner's case: a 1920x2132 half-tile of a 4K panel restored on
        // the 3440x1440 primary.
        assert_eq!(
            boot_fit_size(WindowMode::Normal, (1920, 2132), DP4, MIN_SIZE),
            Some((2752, 1152))
        );
    }

    #[test]
    fn saved_size_wider_than_work_area_falls_back() {
        assert_eq!(
            boot_fit_size(WindowMode::Normal, (3840, 1000), (1920, 1040), MIN_SIZE),
            Some((1536, 832))
        );
    }

    #[test]
    fn saved_size_that_fits_is_kept() {
        assert_eq!(
            boot_fit_size(WindowMode::Normal, (1920, 1080), DP4, MIN_SIZE),
            None
        );
        // Exactly the work area still fits.
        assert_eq!(boot_fit_size(WindowMode::Normal, DP4, DP4, MIN_SIZE), None);
    }

    #[test]
    fn maximized_and_fullscreen_are_left_to_the_window_manager() {
        for mode in [WindowMode::Maximized, WindowMode::Fullscreen] {
            assert_eq!(boot_fit_size(mode, (1920, 2132), DP4, MIN_SIZE), None);
        }
    }

    #[test]
    fn tiled_and_popout_are_not_resized() {
        for mode in [WindowMode::Tiled, WindowMode::PopOut] {
            assert_eq!(boot_fit_size(mode, (1920, 2132), DP4, MIN_SIZE), None);
        }
    }

    #[test]
    fn fallback_keeps_minimum_size() {
        // 80% of 900x700 is 720x560, below 800x600.
        assert_eq!(
            boot_fit_size(WindowMode::Normal, (1920, 1080), (900, 700), MIN_SIZE),
            Some((800, 600))
        );
    }

    #[test]
    fn minimum_never_exceeds_a_smaller_work_area() {
        assert_eq!(
            boot_fit_size(WindowMode::Normal, (1920, 1080), (780, 560), MIN_SIZE),
            Some((780, 560))
        );
    }

    #[test]
    fn empty_work_area_is_ignored() {
        assert_eq!(
            boot_fit_size(WindowMode::Normal, (1920, 1080), (0, 0), MIN_SIZE),
            None
        );
    }

    #[test]
    fn position_inside_is_kept() {
        assert_eq!(
            position_in_work_area((100, 50), (1280, 800), (0, 0, 1920, 1040)),
            (100, 50)
        );
    }

    #[test]
    fn position_off_screen_is_centred_on_the_target_monitor() {
        // DP-4 at 2238,2160; window left at the 4K panel's origin.
        assert_eq!(
            position_in_work_area((0, 0), (2752, 1152), (2238, 2160, 3440, 1440)),
            (2238 + 344, 2160 + 144)
        );
    }

    #[test]
    fn position_partly_off_bottom_is_centred() {
        assert_eq!(
            position_in_work_area((0, 500), (1280, 800), (0, 0, 1920, 1040)),
            (320, 120)
        );
    }

    #[test]
    fn tracker_keeps_normal_size_through_a_tile() {
        let mut t = NormalSizeTracker::default();
        t.observe(WindowMode::Normal, (1600, 1000));
        t.observe(WindowMode::Tiled, (1920, 2132));
        assert_eq!(t.correction(), Some((1600, 1000)));
        // Untiled again: the plugin's own value is right.
        t.observe(WindowMode::Normal, (1600, 1000));
        assert_eq!(t.correction(), None);
    }

    #[test]
    fn tracker_keeps_normal_size_through_popout_and_fullscreen() {
        let mut t = NormalSizeTracker::default();
        t.observe(WindowMode::Normal, (1400, 900));
        t.observe(WindowMode::PopOut, (480, 270));
        assert_eq!(t.correction(), Some((1400, 900)));
        t.observe(WindowMode::Fullscreen, (3440, 1440));
        assert_eq!(t.correction(), Some((1400, 900)));
    }

    #[test]
    fn tracker_mode_change_without_resize() {
        let mut t = NormalSizeTracker::default();
        t.observe(WindowMode::Normal, (1400, 900));
        t.observe_mode(WindowMode::Tiled);
        assert_eq!(t.correction(), Some((1400, 900)));
        t.observe_mode(WindowMode::Normal);
        assert_eq!(t.correction(), None);
    }

    #[test]
    fn tracker_without_a_normal_size_corrects_nothing() {
        let mut t = NormalSizeTracker::default();
        t.observe(WindowMode::Tiled, (1920, 2132));
        assert_eq!(t.correction(), None);
    }

    #[test]
    fn correction_always_uses_the_tracked_normal_size() {
        let mut t = NormalSizeTracker::default();
        assert_eq!(t.correction_always(), None);
        t.observe(WindowMode::Normal, (1600, 1000));
        assert_eq!(t.correction_always(), Some((1600, 1000)));
        t.observe(WindowMode::Tiled, (1920, 2132));
        assert_eq!(t.correction_always(), Some((1600, 1000)));
    }

    #[test]
    fn tracker_ignores_zero_sizes() {
        let mut t = NormalSizeTracker::default();
        t.observe(WindowMode::Normal, (1400, 900));
        t.observe(WindowMode::Normal, (0, 0));
        t.observe_mode(WindowMode::Tiled);
        assert_eq!(t.correction(), Some((1400, 900)));
    }

    /// BAD-755: a window closed from a half tile, directly or after a player
    /// fullscreen round trip, reopens at the tile's size, not the pre-tile one.
    #[test]
    fn closing_from_a_tile_saves_the_tile_geometry() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut t = NormalSizeTracker::new();
        t.observe_at(WindowMode::Normal, (1600, 1000), ms(0));
        t.observe_position(WindowMode::Normal, (100, 100));
        t.observe_at(WindowMode::Tiled, (1920, 2132), ms(10_000));
        t.observe_position(WindowMode::Tiled, (1920, 0));
        let direct = t.exit_patch(true);
        assert_eq!(direct.size, Some((1920, 2132)));
        assert_eq!(direct.position, Some((1920, 0)));
        assert_eq!(direct.maximized, Some(false));
        t.observe_at(WindowMode::Fullscreen, (3840, 2160), ms(20_000));
        assert_eq!(t.exit_patch(true), direct);
        t.observe_at(WindowMode::Tiled, (1920, 2132), ms(30_000));
        t.observe_at(WindowMode::Maximized, (3840, 2132), ms(30_004));
        assert_eq!(t.exit_patch(true), direct);
    }

    #[test]
    fn untiling_or_maximizing_drops_the_tile_geometry() {
        let mut t = NormalSizeTracker::new();
        t.observe(WindowMode::Normal, (1600, 1000));
        t.observe(WindowMode::Tiled, (1920, 2132));
        t.observe(WindowMode::Normal, (1600, 1000));
        assert_eq!(t.exit_patch(true).size, Some((1600, 1000)));
        t.observe(WindowMode::Tiled, (1920, 2132));
        t.observe(WindowMode::Maximized, (3840, 2132));
        let patch = t.exit_patch(true);
        assert_eq!(patch.maximized, Some(true));
        assert_eq!(patch.size, Some((1600, 1000)));
    }

    fn size_only(size: (u32, u32)) -> StatePatch {
        StatePatch {
            size: Some(size),
            position: None,
            maximized: None,
        }
    }

    #[test]
    fn patch_state_json_rewrites_main_size_only() {
        let json = r#"{"main":{"width":1920,"height":2132,"x":0,"y":0,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false}}"#;
        let out = patch_state_json(json, &size_only((1600, 1000))).unwrap();
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["main"]["width"], 1600);
        assert_eq!(v["main"]["height"], 1000);
        assert_eq!(v["main"]["x"], 0);
        assert_eq!(v["main"]["decorated"], true);
    }

    #[test]
    fn patch_state_json_without_main_is_none() {
        assert_eq!(patch_state_json("{}", &size_only((1, 1))), None);
        assert_eq!(patch_state_json("not json", &size_only((1, 1))), None);
    }

    /// BAD-735, as measured on win11-test: the boot fit sized the window
    /// before any listener existed, the user never resized it, played, popped
    /// out, and closed from the pop-out. The plugin saved the pop-out's
    /// client size, corner position and `decorated: false`.
    #[test]
    fn close_from_popout_restores_seeded_normal_size_position_and_frame() {
        let mut t = NormalSizeTracker::new();
        // Seed at registration (after the Win32 boot fit).
        t.observe(WindowMode::Normal, (1264, 713));
        t.observe_position(WindowMode::Normal, (0, 0));
        // Pop-out: the stash is set before SetWindowPos, so the resize and
        // move it causes already read as PopOut.
        t.observe(WindowMode::PopOut, (464, 261));
        t.observe_position(WindowMode::PopOut, (800, 482));
        // CloseRequested while still popped out (the player teardown does
        // not clear the pop-out stash).
        t.observe_mode(WindowMode::PopOut);

        let patch = t.exit_patch(false);
        assert_eq!(patch.size, Some((1264, 713)));
        assert_eq!(patch.position, Some((0, 0)));

        let saved = r#"{"main":{"width":464,"height":261,"x":800,"y":482,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":false,"fullscreen":false}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json(saved, &patch).unwrap()).unwrap();
        assert_eq!(v["main"]["width"], 1264);
        assert_eq!(v["main"]["height"], 713);
        assert_eq!(v["main"]["x"], 0);
        assert_eq!(v["main"]["y"], 0);
        assert_eq!(v["main"]["decorated"], true);
        assert_eq!(v["main"]["fullscreen"], false);
    }

    #[test]
    fn close_from_fullscreen_restores_normal_size_and_position() {
        let mut t = NormalSizeTracker::new();
        t.observe(WindowMode::Normal, (1264, 713));
        t.observe_position(WindowMode::Normal, (40, 30));
        t.observe(WindowMode::Fullscreen, (1280, 800));
        t.observe_position(WindowMode::Fullscreen, (0, 0));
        t.observe_mode(WindowMode::Fullscreen);
        let patch = t.exit_patch(false);
        assert_eq!(patch.size, Some((1264, 713)));
        assert_eq!(patch.position, Some((40, 30)));

        // BAD-736 on win11-test: the plugin saved `fullscreen: true`, and the
        // next launch opened the library fullscreen over the taskbar.
        let saved = r#"{"main":{"width":1264,"height":713,"x":0,"y":0,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":true}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json_for(saved, &patch, true).unwrap()).unwrap();
        assert_eq!(v["main"]["fullscreen"], false);
        assert_eq!(v["main"]["width"], 1264);
        assert_eq!(v["main"]["x"], 40);
        // macOS keeps the user's native fullscreen.
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json_for(saved, &patch, false).unwrap()).unwrap();
        assert_eq!(v["main"]["fullscreen"], true);
    }

    #[test]
    fn close_from_normal_keeps_the_plugins_geometry_but_forces_the_frame() {
        let mut t = NormalSizeTracker::new();
        t.observe(WindowMode::Normal, (1264, 713));
        t.observe_position(WindowMode::Normal, (40, 30));
        let patch = t.exit_patch(false);
        assert_eq!(
            patch,
            StatePatch {
                size: None,
                position: None,
                maximized: Some(false)
            }
        );
        let saved = r#"{"main":{"width":1264,"height":713,"x":41,"y":30,"decorated":false}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json(saved, &patch).unwrap()).unwrap();
        assert_eq!(v["main"]["width"], 1264);
        assert_eq!(v["main"]["x"], 41);
        assert_eq!(v["main"]["decorated"], true);
    }

    /// BAD-737, as measured in the mac VM: the previous session quit from
    /// fullscreen, so this one opens fullscreen and never sees a normal
    /// window. The plugin saves the fullscreen size at the monitor origin.
    #[test]
    fn session_that_starts_fullscreen_keeps_the_previous_normal_geometry() {
        let restored = r#"{"main":{"width":1638,"height":1200,"x":204,"y":138,"prev_x":204,"prev_y":138,"maximized":false,"visible":true,"decorated":true,"fullscreen":true}}"#;
        let (size, pos, maximized) = saved_normal_geometry(restored);
        assert_eq!(size, Some((1638, 1200)));
        assert_eq!(pos, Some((204, 138)));
        assert_eq!(maximized, Some(false));

        let mut t = NormalSizeTracker::new();
        t.seed_saved(size, pos, maximized);
        // Registration seed: already fullscreen.
        t.observe(WindowMode::Fullscreen, (2048, 1536));
        t.observe_position(WindowMode::Fullscreen, (0, 0));
        t.observe_mode(WindowMode::Fullscreen);

        let patch = t.exit_patch(false);
        assert_eq!(patch.size, Some((1638, 1200)));
        assert_eq!(patch.position, Some((204, 138)));
        let saved = r#"{"main":{"width":2048,"height":1536,"x":0,"y":0,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":true}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json(saved, &patch).unwrap()).unwrap();
        assert_eq!(v["main"]["width"], 1638);
        assert_eq!(v["main"]["height"], 1200);
        assert_eq!(v["main"]["x"], 204);
        assert_eq!(v["main"]["y"], 138);
        // Same on Linux, where the size is always rewritten.
        assert_eq!(t.exit_patch(true).size, Some((1638, 1200)));
    }

    #[test]
    fn a_normal_observation_overrides_the_saved_geometry() {
        let mut t = NormalSizeTracker::new();
        t.seed_saved(Some((1638, 1200)), Some((204, 138)), Some(false));
        t.observe(WindowMode::Fullscreen, (2048, 1536));
        // User leaves fullscreen and resizes / moves.
        t.observe(WindowMode::Normal, (1400, 1000));
        t.observe_position(WindowMode::Normal, (10, 60));
        t.observe(WindowMode::Fullscreen, (2048, 1536));
        let patch = t.exit_patch(false);
        assert_eq!(patch.size, Some((1400, 1000)));
        assert_eq!(patch.position, Some((10, 60)));
        // Seeding later never replaces what was observed.
        t.seed_saved(Some((1, 1)), Some((0, 0)), Some(true));
        assert_eq!(t.exit_patch(false).size, Some((1400, 1000)));
    }

    #[test]
    fn saved_normal_geometry_tolerates_missing_or_bad_entries() {
        assert_eq!(saved_normal_geometry("{}"), (None, None, None));
        assert_eq!(saved_normal_geometry("not json"), (None, None, None));
        assert_eq!(
            saved_normal_geometry(r#"{"main":{"width":-5,"height":10,"x":-20,"y":5,"maximized":1}}"#),
            (None, Some((-20, 5)), None)
        );
        let mut t = NormalSizeTracker::new();
        t.seed_saved(Some((0, 600)), None, None);
        t.observe_mode(WindowMode::Fullscreen);
        assert_eq!(t.exit_patch(false).size, None);
    }

    #[test]
    fn popout_and_tile_positions_are_never_kept_as_normal() {
        let mut t = NormalSizeTracker::new();
        t.observe_position(WindowMode::PopOut, (800, 482));
        t.observe_position(WindowMode::Tiled, (1920, 0));
        assert_eq!(t.exit_patch(false).position, None);
    }

    /// BAD-755, the owner's report on KDE Plasma 6 Wayland: a normal window
    /// went into player fullscreen, came back from it reported as maximized,
    /// and was closed. The plugin saved `maximized: true` and the next launch
    /// opened maximized.
    #[test]
    fn close_after_fullscreen_hands_back_maximized_saves_not_maximized() {
        let mut t = NormalSizeTracker::new();
        t.seed_saved(Some((1920, 2132)), Some((3840, 0)), Some(false));
        t.observe(WindowMode::Normal, (1920, 2132));
        t.observe_position(WindowMode::Normal, (0, 0));
        t.observe(WindowMode::Fullscreen, (3840, 2160));
        // Fullscreen exit: the compositor hands the window back maximized.
        t.observe(WindowMode::Maximized, (3840, 2132));
        t.observe_mode(WindowMode::Maximized);

        let patch = t.exit_patch(true);
        assert_eq!(patch.size, Some((1920, 2132)));
        assert_eq!(patch.position, Some((0, 0)));
        assert_eq!(patch.maximized, Some(false));

        let saved = r#"{"main":{"decorated":true,"fullscreen":false,"height":2132,"maximized":true,"prev_x":0,"prev_y":0,"visible":true,"width":1920,"x":0,"y":0}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json(saved, &patch).unwrap()).unwrap();
        assert_eq!(v["main"]["maximized"], false);
        assert_eq!(v["main"]["fullscreen"], false);
        assert_eq!(v["main"]["width"], 1920);
        assert_eq!(v["main"]["height"], 2132);
    }

    /// The same, as measured in a nested KWin 6.6.7 that hands the window
    /// back maximized on fullscreen exit: GTK sees the un-fullscreen
    /// configure (normal size) and the maximize as two steps, milliseconds
    /// apart.
    #[test]
    fn maximize_right_after_fullscreen_exit_is_not_the_users() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut t = NormalSizeTracker::new();
        t.seed_saved(Some((1920, 2124)), Some((0, 0)), Some(false));
        t.observe_at(WindowMode::Normal, (1920, 2124), ms(0));
        t.observe_at(WindowMode::Fullscreen, (3840, 2160), ms(8_000));
        t.observe_at(WindowMode::Normal, (1920, 2124), ms(13_000));
        t.observe_at(WindowMode::Maximized, (3840, 2124), ms(13_005));
        t.observe_at(WindowMode::Maximized, (3840, 2124), ms(13_010));
        // Closed minutes later, still maximized.
        t.observe_mode_at(WindowMode::Maximized, ms(140_000));
        let patch = t.exit_patch(true);
        assert_eq!(patch.maximized, Some(false));
        assert_eq!(patch.size, Some((1920, 2124)));
    }

    #[test]
    fn a_window_the_user_maximized_before_fullscreen_stays_maximized() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut t = NormalSizeTracker::new();
        t.observe_at(WindowMode::Normal, (1400, 900), ms(0));
        t.observe_at(WindowMode::Maximized, (3440, 1412), ms(1_000));
        t.observe_at(WindowMode::Fullscreen, (3440, 1440), ms(5_000));
        t.observe_at(WindowMode::Maximized, (3440, 1412), ms(9_000));
        t.observe_mode_at(WindowMode::Maximized, ms(60_000));
        let patch = t.exit_patch(true);
        assert_eq!(patch.maximized, Some(true));
        assert_eq!(patch.size, Some((1400, 900)));
        // Also when the fullscreen exit passes through a plain window first.
        t.observe_at(WindowMode::Fullscreen, (3440, 1440), ms(70_000));
        t.observe_at(WindowMode::Normal, (1400, 900), ms(75_000));
        t.observe_at(WindowMode::Maximized, (3440, 1412), ms(75_004));
        assert_eq!(t.exit_patch(true).maximized, Some(true));
        // Closed while still fullscreen.
        t.observe_at(WindowMode::Fullscreen, (3440, 1440), ms(80_000));
        t.observe_mode_at(WindowMode::Fullscreen, ms(90_000));
        assert_eq!(t.exit_patch(true).maximized, Some(true));
    }

    #[test]
    fn a_session_restored_maximized_keeps_maximized_through_fullscreen() {
        let mut t = NormalSizeTracker::new();
        t.seed_saved(Some((1400, 900)), Some((10, 10)), Some(true));
        // Linux: no seed observation; the first event is already fullscreen.
        t.observe(WindowMode::Fullscreen, (3440, 1440));
        t.observe(WindowMode::Maximized, (3440, 1412));
        assert_eq!(t.exit_patch(true).maximized, Some(true));
    }

    #[test]
    fn the_users_own_changes_after_the_settle_time_count() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut t = NormalSizeTracker::new();
        t.observe_at(WindowMode::Normal, (1400, 900), ms(0));
        t.observe_at(WindowMode::Fullscreen, (3440, 1440), ms(1_000));
        t.observe_at(WindowMode::Normal, (1400, 900), ms(5_000));
        // The user maximizes later.
        t.observe_at(WindowMode::Maximized, (3440, 1412), ms(9_000));
        assert_eq!(t.exit_patch(true).maximized, Some(true));
        // Un-maximized, then tiled: not maximized.
        t.observe_at(WindowMode::Normal, (1400, 900), ms(12_000));
        assert_eq!(t.exit_patch(true).maximized, Some(false));
        t.observe_at(WindowMode::Tiled, (1720, 1412), ms(13_000));
        assert_eq!(t.exit_patch(true).maximized, Some(false));
        // The pop-out and its exit leave it alone.
        t.observe_at(WindowMode::PopOut, (480, 270), ms(20_000));
        t.observe_at(WindowMode::Maximized, (3440, 1412), ms(30_000));
        assert_eq!(t.exit_patch(true).maximized, Some(false));
    }

    /// BAD-755 reopen: the owner's window was restored maximized, snapped to
    /// the left half of the monitor, went through player fullscreen and was
    /// closed. The tile is the user's un-maximized state and must be saved as
    /// not maximized, at the tile's size.
    #[test]
    fn a_maximized_window_snapped_to_a_tile_saves_not_maximized() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut t = NormalSizeTracker::new();
        t.seed_saved(Some((1920, 2132)), Some((0, 0)), Some(true));
        t.observe_at(WindowMode::Maximized, (3840, 2132), ms(0));
        assert_eq!(t.exit_patch(true).maximized, Some(true));
        // Quick-tile left (KWin un-maximizes the window as it tiles it).
        t.observe_at(WindowMode::Tiled, (1920, 2132), ms(60_000));
        assert_eq!(t.exit_patch(true).maximized, Some(false));
        // Player fullscreen round trip; KWin may hand it back maximized.
        t.observe_at(WindowMode::Fullscreen, (3840, 2160), ms(120_000));
        t.observe_at(WindowMode::Tiled, (1920, 2132), ms(3_000_000));
        t.observe_at(WindowMode::Maximized, (3840, 2132), ms(3_000_004));
        // Closed while fullscreen, too.
        t.observe_at(WindowMode::Fullscreen, (3840, 2160), ms(3_100_000));
        t.observe_mode_at(WindowMode::Fullscreen, ms(3_200_000));
        let patch = t.exit_patch(true);
        assert_eq!(patch.maximized, Some(false));
        assert_eq!(patch.size, Some((1920, 2132)));
        let saved = r#"{"main":{"decorated":true,"fullscreen":false,"height":2132,"maximized":true,"prev_x":0,"prev_y":0,"visible":true,"width":1920,"x":0,"y":0}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json(saved, &patch).unwrap()).unwrap();
        assert_eq!(v["main"]["maximized"], false);
    }

    /// A half or quarter tile is a tile even if the compositor also reports
    /// it as maximized; a real maximize is still maximized (BAD-755).
    #[cfg(target_os = "linux")]
    #[test]
    fn tiled_is_not_maximized() {
        use gtk::gdk::WindowState as S;
        let left = S::TILED | S::LEFT_TILED | S::TOP_TILED | S::BOTTOM_TILED;
        let quarter = S::TILED | S::LEFT_TILED | S::TOP_TILED;
        assert_eq!(gdk_mode(left, false), WindowMode::Tiled);
        assert_eq!(gdk_mode(quarter, false), WindowMode::Tiled);
        assert_eq!(gdk_mode(left | S::MAXIMIZED, false), WindowMode::Tiled);
        assert_eq!(gdk_mode(quarter | S::MAXIMIZED | S::FOCUSED, false), WindowMode::Tiled);
        assert_eq!(gdk_mode(S::MAXIMIZED, false), WindowMode::Maximized);
        assert_eq!(gdk_mode(S::MAXIMIZED | S::FOCUSED, false), WindowMode::Maximized);
        let all = S::TILED | S::LEFT_TILED | S::RIGHT_TILED | S::TOP_TILED | S::BOTTOM_TILED;
        assert_eq!(gdk_mode(all | S::MAXIMIZED, false), WindowMode::Maximized);
        assert_eq!(gdk_mode(left | S::FULLSCREEN, false), WindowMode::Fullscreen);
        assert_eq!(gdk_mode(S::empty(), false), WindowMode::Normal);
        assert_eq!(gdk_mode(S::empty(), true), WindowMode::PopOut);
    }

    #[test]
    fn unknown_maximized_state_leaves_the_plugins_value() {
        let t = NormalSizeTracker::new();
        let patch = t.exit_patch(false);
        assert_eq!(patch.maximized, None);
        let saved = r#"{"main":{"width":1400,"height":900,"x":0,"y":0,"maximized":true}}"#;
        let v: serde_json::Value =
            serde_json::from_str(&patch_state_json(saved, &patch).unwrap()).unwrap();
        assert_eq!(v["main"]["maximized"], true);
    }
}

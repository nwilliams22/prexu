//! Playback performance telemetry (prexu-wl3b.18): mpv's dropped / delayed
//! frame counters, the active hardware decoder and the estimated output frame
//! rate, sampled at most once a second while video is actually playing and on
//! screen, and emitted to the frontend as `player://perf`.
//!
//! This is the native half of the CPU-starvation fallback: the frontend
//! (prexu-wl3b.19) decides what to do about sustained drops; this module only
//! measures and logs them.
//!
//! Sampling is driven by the event pump's existing tick (after every mpv event
//! and after each 1 s `wait_event` timeout), so it adds no wake-ups: while
//! playing, mpv's own property events already wake the pump many times a
//! second; while paused, hidden or idle the tick returns before reading any
//! property. Counters are read with `get_property` rather than observed, so a
//! burst of dropped frames does not turn into a burst of pump wake-ups.
//!
//! Rules (pure, unit-tested below):
//! - Only sample while `core-idle=false` (not paused, buffering or idle) and
//!   the window is not minimised / hidden.
//! - The first sample after any gap (pause, buffering, hidden, new file) is a
//!   baseline and is not emitted, so drops mpv counted while nothing was on
//!   screen never reach the frontend as a spike.
//! - Counters that go backwards (mpv resets them per file) start a new baseline.
//! - Drops are *sustained* after [`SUSTAINED_SAMPLES`] consecutive samples with
//!   new drops, and clear after the same number of consecutive clean samples.
//!   The transition is logged at WARN / INFO; every sample is logged at debug.
//!
//! The hardware-decode fallback WARN stays in `events.rs` (prexu-wl3b.13);
//! this module only carries `hwdec-current` in the payload.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Frontend event name. Payload: [`PerfSample`].
pub(crate) const PERF_EVENT: &str = "player://perf";

/// Minimum spacing between samples (and therefore between emits): ≤ 1 Hz.
pub(crate) const PERF_SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

/// Consecutive samples with new drops before drops count as sustained, and
/// consecutive clean samples before they clear again.
pub(crate) const SUSTAINED_SAMPLES: u32 = 3;

/// Set while the main window is minimised or hidden. Windows: from the
/// `Resized` handler (`is_minimized`). Linux: from the GtkWindow's
/// `window-state-event` (ICONIFIED or WITHDRAWN). mpv keeps decoding while the
/// window is not visible, and frames it cannot present count as drops that the
/// user never sees.
static WINDOW_HIDDEN: AtomicBool = AtomicBool::new(false);

pub(crate) fn set_window_hidden(hidden: bool) {
    if WINDOW_HIDDEN.swap(hidden, Ordering::Relaxed) != hidden {
        log::debug!("[player:perf] window hidden={}", hidden);
    }
}

/// `true` when the video is not on screen, so frame counters do not describe
/// what the user sees.
pub(crate) fn video_obscured() -> bool {
    WINDOW_HIDDEN.load(Ordering::Relaxed)
}

/// Cumulative mpv counters for the current file.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct FrameCounters {
    /// `frame-drop-count`: frames dropped at the video output.
    pub frame_drops: i64,
    /// `decoder-frame-drop-count`: frames dropped by the decoder.
    pub decoder_drops: i64,
    /// `vo-delayed-frame-count`: frames presented late.
    pub vo_delayed: i64,
}

impl FrameCounters {
    fn went_backwards(&self, prev: &FrameCounters) -> bool {
        self.frame_drops < prev.frame_drops
            || self.decoder_drops < prev.decoder_drops
            || self.vo_delayed < prev.vo_delayed
    }
}

/// `player://perf` payload. Field names are camelCase on the wire; the
/// TypeScript mirror is `PlayerPerfSample` in `src/types/player-perf.ts`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PerfSample {
    pub frame_drop_count: i64,
    pub decoder_frame_drop_count: i64,
    pub vo_delayed_frame_count: i64,
    /// New dropped frames (output + decoder) since the previous sample.
    pub dropped_delta: i64,
    /// New late frames since the previous sample.
    pub delayed_delta: i64,
    /// Time covered by the deltas, in milliseconds.
    pub interval_ms: u64,
    /// mpv `hwdec-current` (`"no"` = software decoding).
    pub hwdec_current: String,
    /// mpv `estimated-vf-fps`; `None` while mpv has no estimate yet.
    pub estimated_vf_fps: Option<f64>,
    /// Drops have been continuous for [`SUSTAINED_SAMPLES`] samples.
    pub sustained_drops: bool,
}

/// Change in the sustained-drop state produced by a sample, for logging.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SustainedEdge {
    None,
    Began,
    Cleared,
}

/// What a sample produced.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum SampleOutcome {
    /// First sample after a gap or a counter reset; nothing to emit.
    Baseline,
    /// Deltas since the previous sample, ready to emit.
    Sample(PerfSample, SustainedEdge),
}

/// Per-pump sampling state.
#[derive(Debug, Default)]
pub(crate) struct PerfMonitor {
    last: Option<(Instant, FrameCounters)>,
    drop_streak: u32,
    clean_streak: u32,
    sustained: bool,
}

impl PerfMonitor {
    /// `true` when a sample should be taken now. `active` is "playing and on
    /// screen". When not active the baseline is dropped so the next active
    /// sample starts fresh; the caller reads no properties in that case.
    pub(crate) fn due(&mut self, now: Instant, active: bool) -> bool {
        if !active {
            self.gap();
            return false;
        }
        match self.last {
            None => true,
            Some((at, _)) => now.duration_since(at) >= PERF_SAMPLE_INTERVAL,
        }
    }

    /// Playback stopped being observable (pause, buffering, hidden): forget
    /// the baseline and the streaks. The sustained flag is kept, so a pause
    /// in the middle of a bad stretch does not log a spurious clear.
    fn gap(&mut self) {
        self.last = None;
        self.drop_streak = 0;
        self.clean_streak = 0;
    }

    /// New file: forget everything, including the sustained state.
    pub(crate) fn reset(&mut self) {
        *self = PerfMonitor::default();
    }

    pub(crate) fn sustained(&self) -> bool {
        self.sustained
    }

    /// Record counters read at `now`. `hwdec_current` and `fps` are passed
    /// through into the payload.
    pub(crate) fn record(
        &mut self,
        now: Instant,
        counters: FrameCounters,
        hwdec_current: String,
        estimated_vf_fps: Option<f64>,
    ) -> SampleOutcome {
        let prev = self.last.replace((now, counters));
        let Some((prev_at, prev_counters)) = prev else {
            return SampleOutcome::Baseline;
        };
        if counters.went_backwards(&prev_counters) {
            self.drop_streak = 0;
            self.clean_streak = 0;
            return SampleOutcome::Baseline;
        }
        let dropped_delta = (counters.frame_drops - prev_counters.frame_drops)
            + (counters.decoder_drops - prev_counters.decoder_drops);
        let delayed_delta = counters.vo_delayed - prev_counters.vo_delayed;
        let edge = self.update_streaks(dropped_delta > 0);
        let sample = PerfSample {
            frame_drop_count: counters.frame_drops,
            decoder_frame_drop_count: counters.decoder_drops,
            vo_delayed_frame_count: counters.vo_delayed,
            dropped_delta,
            delayed_delta,
            interval_ms: now.duration_since(prev_at).as_millis() as u64,
            hwdec_current,
            estimated_vf_fps,
            sustained_drops: self.sustained,
        };
        SampleOutcome::Sample(sample, edge)
    }

    fn update_streaks(&mut self, dropped: bool) -> SustainedEdge {
        if dropped {
            self.drop_streak += 1;
            self.clean_streak = 0;
            if !self.sustained && self.drop_streak >= SUSTAINED_SAMPLES {
                self.sustained = true;
                return SustainedEdge::Began;
            }
        } else {
            self.clean_streak += 1;
            self.drop_streak = 0;
            if self.sustained && self.clean_streak >= SUSTAINED_SAMPLES {
                self.sustained = false;
                return SustainedEdge::Cleared;
            }
        }
        SustainedEdge::None
    }
}

/// Log a sample: debug always, WARN when drops become sustained, INFO when
/// they clear.
pub(crate) fn log_sample(sample: &PerfSample, edge: SustainedEdge) {
    let fps = sample
        .estimated_vf_fps
        .map(|f| format!("{:.2}", f))
        .unwrap_or_else(|| "n/a".into());
    log::debug!(
        "[player:perf] +{} dropped (vo={} dec={}) +{} delayed (total {}) in {} ms fps={} hwdec={} sustained={}",
        sample.dropped_delta,
        sample.frame_drop_count,
        sample.decoder_frame_drop_count,
        sample.delayed_delta,
        sample.vo_delayed_frame_count,
        sample.interval_ms,
        fps,
        sample.hwdec_current,
        sample.sustained_drops
    );
    match edge {
        SustainedEdge::Began => log::warn!(
            "[player:perf] sustained frame drops: {} consecutive samples with drops; last +{} in {} ms (vo={} dec={}) fps={} hwdec={}",
            SUSTAINED_SAMPLES,
            sample.dropped_delta,
            sample.interval_ms,
            sample.frame_drop_count,
            sample.decoder_frame_drop_count,
            fps,
            sample.hwdec_current
        ),
        SustainedEdge::Cleared => log::info!(
            "[player:perf] frame drops cleared: {} consecutive clean samples (vo={} dec={}) hwdec={}",
            SUSTAINED_SAMPLES,
            sample.frame_drop_count,
            sample.decoder_frame_drop_count,
            sample.hwdec_current
        ),
        SustainedEdge::None => {}
    }
}

// ---------------------------------------------------------------------------
// Periodic stats line (BAD-685, for the BAD-673 lab measurements)
// ---------------------------------------------------------------------------
//
// Every [`STATS_INTERVAL`] while playing and on screen the pump logs one
// `[player:stats]` line at debug (the release build logs `app_lib::player` at
// debug, so it is in the default session log). It carries mpv's cumulative
// per-file counters plus frame-time percentiles over the window since the
// previous line:
//
// - `render-ms-p50/p95`: wall time of one `mpv_render_context_render` call on
//   the GTK main thread (Linux GLArea path) — how long mpv's GL passes take to
//   draw a frame. Under CPU starvation (llvmpipe) this is what grows.
// - `frame-interval-ms-p50/p95`: time between the starts of consecutive
//   successful renders, i.e. the presented-frame period. At steady 23.976 fps
//   on a 60 Hz display it sits near 16.7 ms because GTK also repaints the
//   GLArea for vsync / UI damage; when the main thread is starved it grows past
//   the source frame period.
//
// Percentiles are nearest-rank over every render in the window. Windows and
// macOS render elsewhere and report `frames=0` and `n/a` percentiles.
//
// Cost: two `Instant::now()` and one uncontended mutex push per rendered
// frame; the sort runs on the pump thread once per 5 s over at most
// [`FRAME_TIMES_CAP`] values.

/// Spacing between `[player:stats]` lines.
pub(crate) const STATS_INTERVAL: Duration = Duration::from_secs(5);

/// Upper bound on samples kept per window, so a window that is never drained
/// (paused with UI repaints, Windows) cannot grow without bound.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // only the Linux GLArea path records frames
pub(crate) const FRAME_TIMES_CAP: usize = 4096;

/// Render-path frame timings collected between two stats lines.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // only the Linux GLArea path records frames
#[derive(Debug, Default)]
pub(crate) struct FrameTimes {
    last_start: Option<Instant>,
    render_us: Vec<u32>,
    interval_us: Vec<u32>,
}

impl FrameTimes {
    const fn new() -> Self {
        FrameTimes { last_start: None, render_us: Vec::new(), interval_us: Vec::new() }
    }

    #[cfg_attr(not(target_os = "linux"), allow(dead_code))] // only the Linux GLArea path records frames
    fn record(&mut self, started: Instant, finished: Instant) {
        if let Some(prev) = self.last_start.replace(started) {
            if self.interval_us.len() < FRAME_TIMES_CAP {
                self.interval_us.push(micros(started.saturating_duration_since(prev)));
            }
        }
        if self.render_us.len() < FRAME_TIMES_CAP {
            self.render_us.push(micros(finished.saturating_duration_since(started)));
        }
    }

    /// Take the window's samples. The interval chain is kept, so the first
    /// interval of the next window spans the boundary correctly.
    fn drain(&mut self) -> (Vec<u32>, Vec<u32>) {
        (std::mem::take(&mut self.render_us), std::mem::take(&mut self.interval_us))
    }

    /// Forget everything, including the interval chain (gap, new file).
    fn clear(&mut self) {
        *self = FrameTimes::new();
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // only the Linux GLArea path records frames
fn micros(d: Duration) -> u32 {
    d.as_micros().min(u32::MAX as u128) as u32
}

static FRAME_TIMES: std::sync::Mutex<FrameTimes> = std::sync::Mutex::new(FrameTimes::new());

/// Record one successful mpv render: `started` just before the render call,
/// `finished` just after. Called from the render path (GTK main thread on
/// Linux). Never blocks on a poisoned or contended lock for long: the pump
/// holds it only to swap two vectors out.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // only the Linux GLArea path records frames
pub(crate) fn record_frame(started: Instant, finished: Instant) {
    if let Ok(mut ft) = FRAME_TIMES.lock() {
        ft.record(started, finished);
    }
}

fn drain_frame_times() -> (Vec<u32>, Vec<u32>) {
    FRAME_TIMES.lock().map(|mut ft| ft.drain()).unwrap_or_default()
}

fn clear_frame_times() {
    if let Ok(mut ft) = FRAME_TIMES.lock() {
        ft.clear();
    }
}

/// Nearest-rank percentile (`p` in 0..=100) of `sorted`, in milliseconds.
fn percentile_ms(sorted: &[u32], p: u32) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let rank = ((p as usize * sorted.len()).div_ceil(100)).clamp(1, sorted.len());
    Some(sorted[rank - 1] as f64 / 1000.0)
}

/// p50 / p95 of a window's samples, in milliseconds.
pub(crate) fn p50_p95(mut v: Vec<u32>) -> (Option<f64>, Option<f64>) {
    v.sort_unstable();
    (percentile_ms(&v, 50), percentile_ms(&v, 95))
}

/// Everything one `[player:stats]` line reports.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct StatsLine {
    /// mpv's raw counters. mpv zeroes them whenever the video chain is
    /// re-initialised (hwdec retry, track switch), not only per file.
    pub counters: FrameCounters,
    /// Per-file totals that survive those resets (see [`CounterTotals`]).
    pub totals: FrameCounters,
    pub estimated_vf_fps: Option<f64>,
    pub display_fps: Option<f64>,
    pub hwdec_current: String,
    pub render_ms: (Option<f64>, Option<f64>),
    pub interval_ms: (Option<f64>, Option<f64>),
    pub frames: usize,
    pub window: Duration,
}

fn opt2(v: Option<f64>) -> String {
    v.map(|f| format!("{:.2}", f)).unwrap_or_else(|| "n/a".into())
}

impl StatsLine {
    /// The exact log line. Keys are mpv property names where one exists.
    /// Contains no URL, path or token.
    pub(crate) fn format(&self) -> String {
        format!(
            "[player:stats] frame-drop-count={} decoder-frame-drop-count={} vo-delayed-frame-count={} \
             estimated-vf-fps={} display-fps={} hwdec-current={} \
             render-ms-p50={} render-ms-p95={} frame-interval-ms-p50={} frame-interval-ms-p95={} \
             frames={} window-ms={} \
             file-frame-drop-total={} file-decoder-frame-drop-total={} file-vo-delayed-frame-total={}",
            self.counters.frame_drops,
            self.counters.decoder_drops,
            self.counters.vo_delayed,
            opt2(self.estimated_vf_fps),
            opt2(self.display_fps),
            self.hwdec_current,
            opt2(self.render_ms.0),
            opt2(self.render_ms.1),
            opt2(self.interval_ms.0),
            opt2(self.interval_ms.1),
            self.frames,
            self.window.as_millis(),
            self.totals.frame_drops,
            self.totals.decoder_drops,
            self.totals.vo_delayed,
        )
    }
}

/// Per-file running totals of mpv's frame counters. A counter that went
/// backwards was reset by mpv, so its new value is all new; otherwise the
/// increase is added. Events between the last read and a reset are lost (at
/// most one stats window), so totals are a lower bound in that case.
#[derive(Debug, Default)]
pub(crate) struct CounterTotals {
    last: Option<FrameCounters>,
    total: FrameCounters,
}

impl CounterTotals {
    pub(crate) fn update(&mut self, now: FrameCounters) -> FrameCounters {
        fn step(total: &mut i64, prev: Option<i64>, now: i64) {
            *total += match prev {
                Some(p) if now >= p => now - p,
                _ => now.max(0),
            };
        }
        let p = self.last;
        step(&mut self.total.frame_drops, p.map(|c| c.frame_drops), now.frame_drops);
        step(&mut self.total.decoder_drops, p.map(|c| c.decoder_drops), now.decoder_drops);
        step(&mut self.total.vo_delayed, p.map(|c| c.vo_delayed), now.vo_delayed);
        self.last = Some(now);
        self.total
    }
}

/// Pump-side scheduler for the stats line.
#[derive(Debug, Default)]
pub(crate) struct StatsClock {
    window_start: Option<Instant>,
    pub(crate) totals: CounterTotals,
}

impl StatsClock {
    /// `Some(window)` when a line is due now. Inactive (paused, buffering,
    /// hidden) discards the open window and its frame timings, so a line only
    /// ever describes uninterrupted, visible playback.
    pub(crate) fn due(&mut self, now: Instant, active: bool) -> Option<Duration> {
        if !active {
            if self.window_start.take().is_some() {
                clear_frame_times();
            }
            return None;
        }
        match self.window_start {
            None => {
                clear_frame_times();
                self.window_start = Some(now);
                None
            }
            Some(start) if now.duration_since(start) >= STATS_INTERVAL => {
                self.window_start = Some(now);
                Some(now.duration_since(start))
            }
            Some(_) => None,
        }
    }

    /// New file: start over.
    pub(crate) fn reset(&mut self) {
        self.window_start = None;
        self.totals = CounterTotals::default();
        clear_frame_times();
    }

    /// Take the frame timings of the window that just closed.
    pub(crate) fn take_frame_times(&self) -> (Vec<u32>, Vec<u32>) {
        drain_frame_times()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(frame: i64, dec: i64, delayed: i64) -> FrameCounters {
        FrameCounters { frame_drops: frame, decoder_drops: dec, vo_delayed: delayed }
    }

    fn sample(m: &mut PerfMonitor, at: Instant, counters: FrameCounters) -> SampleOutcome {
        m.record(at, counters, "no".into(), Some(23.976))
    }

    fn emitted(out: SampleOutcome) -> (PerfSample, SustainedEdge) {
        match out {
            SampleOutcome::Sample(s, e) => (s, e),
            SampleOutcome::Baseline => panic!("expected a sample, got a baseline"),
        }
    }

    #[test]
    fn first_sample_is_a_baseline_then_due_at_one_hz() {
        let t0 = Instant::now();
        let mut m = PerfMonitor::default();
        assert!(m.due(t0, true));
        assert_eq!(sample(&mut m, t0, c(5, 0, 0)), SampleOutcome::Baseline);
        assert!(!m.due(t0 + Duration::from_millis(250), true));
        assert!(!m.due(t0 + Duration::from_millis(999), true));
        assert!(m.due(t0 + Duration::from_millis(1000), true));
        let (s, _) = emitted(sample(&mut m, t0 + Duration::from_millis(1000), c(9, 1, 2)));
        assert_eq!(s.dropped_delta, 5);
        assert_eq!(s.delayed_delta, 2);
        assert_eq!(s.interval_ms, 1000);
        assert_eq!(s.frame_drop_count, 9);
    }

    #[test]
    fn nothing_is_due_while_inactive_and_resuming_starts_a_new_baseline() {
        let t0 = Instant::now();
        let mut m = PerfMonitor::default();
        assert!(m.due(t0, true));
        sample(&mut m, t0, c(0, 0, 0));
        // Paused / hidden for a long time: never due, however long it lasts.
        for secs in 1..30 {
            assert!(!m.due(t0 + Duration::from_secs(secs), false));
        }
        // Drops mpv counted while hidden must not show up as a spike.
        let t1 = t0 + Duration::from_secs(30);
        assert!(m.due(t1, true));
        assert_eq!(sample(&mut m, t1, c(400, 0, 0)), SampleOutcome::Baseline);
        let (s, _) = emitted(sample(&mut m, t1 + Duration::from_secs(1), c(401, 0, 0)));
        assert_eq!(s.dropped_delta, 1);
    }

    #[test]
    fn counters_going_backwards_rebaseline() {
        let t0 = Instant::now();
        let mut m = PerfMonitor::default();
        sample(&mut m, t0, c(50, 3, 7));
        let out = sample(&mut m, t0 + Duration::from_secs(1), c(0, 0, 0));
        assert_eq!(out, SampleOutcome::Baseline);
        let (s, _) = emitted(sample(&mut m, t0 + Duration::from_secs(2), c(2, 0, 1)));
        assert_eq!((s.dropped_delta, s.delayed_delta), (2, 1));
    }

    #[test]
    fn sustained_begins_after_three_drop_samples_and_clears_after_three_clean() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut m = PerfMonitor::default();
        sample(&mut m, at(0), c(0, 0, 0));
        assert_eq!(emitted(sample(&mut m, at(1), c(3, 0, 0))).1, SustainedEdge::None);
        assert_eq!(emitted(sample(&mut m, at(2), c(6, 0, 0))).1, SustainedEdge::None);
        let (s, e) = emitted(sample(&mut m, at(3), c(9, 0, 0)));
        assert_eq!(e, SustainedEdge::Began);
        assert!(s.sustained_drops);
        // A single clean second does not clear it.
        let (s, e) = emitted(sample(&mut m, at(4), c(9, 0, 0)));
        assert_eq!(e, SustainedEdge::None);
        assert!(s.sustained_drops);
        assert_eq!(emitted(sample(&mut m, at(5), c(9, 0, 0))).1, SustainedEdge::None);
        let (s, e) = emitted(sample(&mut m, at(6), c(9, 0, 0)));
        assert_eq!(e, SustainedEdge::Cleared);
        assert!(!s.sustained_drops);
    }

    #[test]
    fn an_interrupted_streak_does_not_become_sustained() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut m = PerfMonitor::default();
        sample(&mut m, at(0), c(0, 0, 0));
        sample(&mut m, at(1), c(1, 0, 0));
        sample(&mut m, at(2), c(2, 0, 0));
        // Pause between the second and third drop sample resets the streak.
        assert!(!m.due(at(3), false));
        sample(&mut m, at(10), c(2, 0, 0)); // baseline
        let (s, e) = emitted(sample(&mut m, at(11), c(3, 0, 0)));
        assert_eq!(e, SustainedEdge::None);
        assert!(!s.sustained_drops);
    }

    #[test]
    fn decoder_drops_count_as_drops_and_reset_clears_sustained() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut m = PerfMonitor::default();
        sample(&mut m, at(0), c(0, 0, 0));
        for s in 1..=3 {
            sample(&mut m, at(s), c(0, s as i64, 0));
        }
        assert!(m.sustained());
        m.reset();
        assert!(!m.sustained());
        assert!(m.due(at(4), true));
    }

    #[test]
    fn payload_serialises_camel_case_for_the_frontend() {
        let t0 = Instant::now();
        let mut m = PerfMonitor::default();
        sample(&mut m, t0, c(0, 0, 0));
        let (s, _) = emitted(m.record(t0 + Duration::from_secs(1), c(1, 2, 3), "nvdec".into(), None));
        let v = serde_json::to_value(&s).unwrap();
        for key in [
            "frameDropCount",
            "decoderFrameDropCount",
            "voDelayedFrameCount",
            "droppedDelta",
            "delayedDelta",
            "intervalMs",
            "hwdecCurrent",
            "estimatedVfFps",
            "sustainedDrops",
        ] {
            assert!(v.get(key).is_some(), "missing {key} in {v}");
        }
        assert_eq!(v["droppedDelta"], 3);
        assert_eq!(v["hwdecCurrent"], "nvdec");
        assert!(v["estimatedVfFps"].is_null());
    }
    #[test]
    fn percentiles_are_nearest_rank_in_ms() {
        let v: Vec<u32> = (1..=100).map(|i| i * 1000).collect();
        assert_eq!(p50_p95(v), (Some(50.0), Some(95.0)));
        assert_eq!(p50_p95(vec![16_700]), (Some(16.7), Some(16.7)));
        assert_eq!(p50_p95(vec![]), (None, None));
        // 20 samples: p95 is the 19th, so one outlier does not own it.
        let mut v = vec![10_000u32; 19];
        v.push(900_000);
        assert_eq!(p50_p95(v), (Some(10.0), Some(10.0)));
    }

    #[test]
    fn frame_times_chain_intervals_across_a_drain_and_cap() {
        let t0 = Instant::now();
        let ms = |m: u64| t0 + Duration::from_millis(m);
        let mut ft = FrameTimes::new();
        ft.record(ms(0), ms(2));
        ft.record(ms(17), ms(20));
        let (r, i) = ft.drain();
        assert_eq!(r, vec![2000, 3000]);
        assert_eq!(i, vec![17_000]);
        ft.record(ms(40), ms(41));
        let (r, i) = ft.drain();
        assert_eq!((r, i), (vec![1000], vec![23_000]));
        ft.clear();
        ft.record(ms(100), ms(101));
        assert!(ft.drain().1.is_empty(), "no interval across a clear");
        for k in 0..(FRAME_TIMES_CAP as u64 + 10) {
            ft.record(ms(200 + k), ms(200 + k));
        }
        let (r, i) = ft.drain();
        assert_eq!((r.len(), i.len()), (FRAME_TIMES_CAP, FRAME_TIMES_CAP));
    }

    #[test]
    fn stats_clock_is_due_every_five_seconds_of_active_playback_only() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        let mut c = StatsClock::default();
        assert_eq!(c.due(at(0), true), None, "opening a window emits nothing");
        assert_eq!(c.due(at(4), true), None);
        assert_eq!(c.due(at(5), true), Some(Duration::from_secs(5)));
        assert_eq!(c.due(at(7), false), None);
        assert_eq!(c.due(at(20), true), None, "pause restarts the window");
        assert_eq!(c.due(at(24), true), None);
        assert_eq!(c.due(at(25), true), Some(Duration::from_secs(5)));
    }

    #[test]
    fn stats_line_format_is_stable() {
        let line = StatsLine {
            counters: c(12, 3, 40),
            totals: c(112, 3, 40),
            estimated_vf_fps: Some(23.976),
            display_fps: Some(60.0),
            hwdec_current: "vaapi".into(),
            render_ms: (Some(1.234), Some(4.5)),
            interval_ms: (Some(16.7), None),
            frames: 300,
            window: Duration::from_millis(5003),
        };
        assert_eq!(
            line.format(),
            "[player:stats] frame-drop-count=12 decoder-frame-drop-count=3 vo-delayed-frame-count=40 \
             estimated-vf-fps=23.98 display-fps=60.00 hwdec-current=vaapi \
             render-ms-p50=1.23 render-ms-p95=4.50 frame-interval-ms-p50=16.70 frame-interval-ms-p95=n/a \
             frames=300 window-ms=5003 \
             file-frame-drop-total=112 file-decoder-frame-drop-total=3 file-vo-delayed-frame-total=40"
        );
    }

    #[test]
    fn totals_survive_mpv_counter_resets() {
        let mut t = CounterTotals::default();
        assert_eq!(t.update(c(5, 0, 1)), c(5, 0, 1));
        assert_eq!(t.update(c(92, 1, 1)), c(92, 1, 1));
        // hwdec re-init: mpv zeroes the counters mid-file.
        assert_eq!(t.update(c(0, 0, 0)), c(92, 1, 1));
        assert_eq!(t.update(c(101, 0, 4)), c(193, 1, 5));
    }
}

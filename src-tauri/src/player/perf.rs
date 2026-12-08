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
}

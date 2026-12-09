/**
 * CPU-starvation policy (prexu-wl3b.19).
 *
 * Decides when sustained dropped frames mean the machine cannot keep up with
 * the current source, and which lower server-transcode preset to offer
 * instead. Pure and timer-free: callers feed it per-second frame samples
 * (native: `player://perf`; HTML5: `getVideoPlaybackQuality()` deltas) and
 * tell it about starts, seeks and resumes. Unit-tested in
 * `starvationPolicy.test.ts`; the numbers are documented in
 * `docs/performance.md`.
 */

import { QUALITY_PRESETS } from "../../services/plex-playback";

/** Tunables. Exported so tests and docs refer to one source. */
export const STARVATION_POLICY = {
  /** Drop ratio (dropped / expected frames) that counts as starving. */
  dropRatio: 0.05,
  /** Length of the sliding window the ratio is computed over. */
  windowMs: 10_000,
  /** Minimum span the window must cover before it can trigger (1 Hz samples). */
  minCoverageMs: 8_000,
  /** Ignore samples this long after a new source starts. */
  startGraceMs: 5_000,
  /** Ignore samples this long after a seek or a resume from pause. */
  settleGraceMs: 3_000,
  /**
   * After a window resize or a pop-out / mini player / fullscreen change,
   * samples that overlap the change or this long after it are left out of
   * the window (BAD-719). They are skipped, not reset, so the rest of the
   * window still counts.
   */
  disturbanceGraceMs: 1_500,
  /**
   * At most this much sample time may be skipped for disturbances in any
   * `disturbanceBudgetWindowMs` span. Past it, samples count again, so a
   * stream of small resizes cannot hide real starvation for good.
   */
  disturbanceBudgetMs: 10_000,
  disturbanceBudgetWindowMs: 30_000,
} as const;

export interface FrameSample {
  /** Monotonic timestamp of the sample (ms). */
  atMs: number;
  /** Frames dropped since the previous sample. */
  dropped: number;
  /** Frames that should have been shown since the previous sample. */
  expected: number;
  /** Time covered by this sample (ms). */
  intervalMs: number;
}

export interface StarvationDetector {
  /** A new source started (first load or quality switch). Resets the window. */
  noteStart(atMs: number): void;
  /** A seek or resume happened. Resets the window and starts the settle grace. */
  noteSettle(atMs: number): void;
  /**
   * The video surface changed size or mode (resize, pop-out, mini player,
   * fullscreen). Samples overlapping it, plus a short grace, are skipped
   * within a bounded budget. Does not reset the window.
   */
  noteDisturbance(atMs: number): void;
  /** Feed one sample. Returns the window drop ratio when it crosses the threshold, else null. */
  feed(sample: FrameSample): number | null;
  /** Current window ratio (for logging); null if the window is empty. */
  ratio(): number | null;
}

export function createStarvationDetector(
  policy: typeof STARVATION_POLICY = STARVATION_POLICY,
): StarvationDetector {
  let window: FrameSample[] = [];
  let ignoreUntil = Number.POSITIVE_INFINITY; // nothing counts before noteStart
  let disturbedUntil = Number.NEGATIVE_INFINITY;
  let skipped: { atMs: number; intervalMs: number }[] = [];

  const totals = () => {
    let dropped = 0;
    let expected = 0;
    let covered = 0;
    for (const s of window) {
      dropped += s.dropped;
      expected += s.expected;
      covered += s.intervalMs;
    }
    return { dropped, expected, covered };
  };

  return {
    noteStart(atMs) {
      window = [];
      skipped = [];
      disturbedUntil = Number.NEGATIVE_INFINITY;
      ignoreUntil = atMs + policy.startGraceMs;
    },
    noteSettle(atMs) {
      window = [];
      ignoreUntil = Math.max(ignoreUntil, atMs + policy.settleGraceMs);
    },
    noteDisturbance(atMs) {
      disturbedUntil = Math.max(disturbedUntil, atMs + policy.disturbanceGraceMs);
    },
    feed(sample) {
      if (sample.atMs < ignoreUntil) return null;
      if (!(sample.expected > 0) || sample.intervalMs <= 0) return null;
      // A sample covers (atMs - intervalMs, atMs]; skip it when that span
      // starts before the disturbance grace ends and the budget allows.
      if (sample.atMs - sample.intervalMs < disturbedUntil) {
        const since = sample.atMs - policy.disturbanceBudgetWindowMs;
        skipped = skipped.filter((s) => s.atMs > since);
        const used = skipped.reduce((sum, s) => sum + s.intervalMs, 0);
        if (used + sample.intervalMs <= policy.disturbanceBudgetMs) {
          skipped.push({ atMs: sample.atMs, intervalMs: sample.intervalMs });
          return null;
        }
      }
      window.push(sample);
      const cutoff = sample.atMs - policy.windowMs;
      window = window.filter((s) => s.atMs - s.intervalMs >= cutoff - 1);
      const { dropped, expected, covered } = totals();
      if (covered < policy.minCoverageMs || expected <= 0) return null;
      const r = dropped / expected;
      return r > policy.dropRatio ? r : null;
    },
    ratio() {
      const { dropped, expected } = totals();
      return expected > 0 ? dropped / expected : null;
    },
  };
}

/** Preset keys from highest to lowest resolution. */
export function presetLadder(): string[] {
  return Object.entries(QUALITY_PRESETS)
    .sort((a, b) => presetHeight(b[1].resolution) - presetHeight(a[1].resolution))
    .map(([key]) => key);
}

function presetHeight(resolution: string): number {
  const h = Number(resolution.split("x")[1]);
  return Number.isFinite(h) ? h : 0;
}

/** Plex `videoResolution` ("4k", "1080", "720", "sd") → pixel height. */
export function sourceHeight(videoResolution: string | undefined, height?: number): number | null {
  if (height && height > 0) return height;
  const v = (videoResolution ?? "").toLowerCase();
  if (v === "4k") return 2160;
  if (v === "sd") return 480;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Next lower transcode preset to offer, or null when there is nothing lower.
 *
 * - Direct play / local file: the highest preset strictly below the source
 *   height (4K → 1080p, 1080p → 720p). If the source is already at or below
 *   the lowest preset, that lowest preset (an H.264 transcode is still far
 *   cheaper to decode than e.g. HEVC 10-bit). Unknown height → highest preset.
 * - Transcode at preset P: the preset one rung below P; null at the bottom.
 */
export function nextLowerPreset(current: {
  sourceKind: "local" | "direct" | "transcode";
  transcodeQuality?: string | null;
  sourceHeightPx: number | null;
}): string | null {
  const ladder = presetLadder();
  if (current.sourceKind === "transcode") {
    const idx = ladder.indexOf(current.transcodeQuality ?? "");
    // Unknown/"original" quality on a transcode: start at the top rung.
    if (idx < 0) return ladder[0] ?? null;
    return ladder[idx + 1] ?? null;
  }
  const h = current.sourceHeightPx;
  if (h == null) return ladder[0] ?? null;
  const below = ladder.find((k) => presetHeight(QUALITY_PRESETS[k]!.resolution) < h);
  return below ?? ladder[ladder.length - 1] ?? null;
}

/** Native `player://perf` sample → detector input. Null when mpv has no fps estimate yet. */
export function frameSampleFromPerf(
  perf: { droppedDelta: number; intervalMs: number; estimatedVfFps: number | null },
  atMs: number,
): FrameSample | null {
  if (!perf.estimatedVfFps || perf.estimatedVfFps <= 0 || perf.intervalMs <= 0) return null;
  return {
    atMs,
    dropped: Math.max(0, perf.droppedDelta),
    expected: (perf.estimatedVfFps * perf.intervalMs) / 1000,
    intervalMs: perf.intervalMs,
  };
}

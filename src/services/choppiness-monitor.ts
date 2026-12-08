/**
 * In-use choppiness monitor for Auto visual effects (prexu-6blw.3).
 *
 * Cheap by construction: it samples `requestAnimationFrame` only while
 * something is scrolling or animating (callers report that with
 * `notifyActivity()`), and stops by itself after a short idle gap. There is no
 * permanent rAF loop.
 *
 * Frame deltas are grouped into windows of ~1 s of active time. A window is
 * choppy when most of its frames miss 30 fps. Only `requiredChoppyWindows`
 * consecutive choppy windows count as sustained; a smooth window resets the
 * run. Short spikes are ignored:
 * - the first `startupGraceMs` after creation (startup work);
 * - single long frames over `stallMs` (another app busy, a resize, a hidden
 *   window) are dropped, not counted;
 * - `pause(ms)` discards the window in progress (e.g. around a window resize).
 *
 * The verdict fires once; the monitor then stops for good.
 */

export interface FrameSource {
  request(cb: (time: number) => void): number;
  cancel(id: number): void;
}

export interface ChoppinessConfig {
  startupGraceMs: number;
  idleStopMs: number;
  windowMs: number;
  minFramesPerWindow: number;
  choppyFrameMs: number;
  choppyFrameFraction: number;
  requiredChoppyWindows: number;
  stallMs: number;
}

export const DEFAULT_CHOPPINESS_CONFIG: ChoppinessConfig = {
  startupGraceMs: 5000,
  idleStopMs: 300,
  windowMs: 1000,
  minFramesPerWindow: 6,
  // Slower than 30 fps (33.3 ms) with a little tolerance.
  choppyFrameMs: 36,
  choppyFrameFraction: 0.5,
  requiredChoppyWindows: 3,
  stallMs: 250,
};

export interface ChoppinessStats {
  sampling: boolean;
  windowsMeasured: number;
  choppyRun: number;
  triggered: boolean;
}

export interface ChoppinessMonitor {
  /** Something scrolled or animated; sample frames for a little while. */
  notifyActivity(): void;
  /** Ignore frames for `ms` and drop the window in progress. */
  pause(ms: number): void;
  dispose(): void;
  stats(): ChoppinessStats;
}

export interface ChoppinessMonitorOptions {
  now: () => number;
  frames: FrameSource;
  onSustainedChoppiness: (summary: { windows: number; medianFrameMs: number }) => void;
  config?: Partial<ChoppinessConfig>;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const hi = sorted[mid] ?? 0;
  return sorted.length % 2 ? hi : ((sorted[mid - 1] ?? hi) + hi) / 2;
}

export function createChoppinessMonitor(options: ChoppinessMonitorOptions): ChoppinessMonitor {
  const cfg = { ...DEFAULT_CHOPPINESS_CONFIG, ...options.config };
  const { now, frames } = options;
  const createdAt = now();

  let disposed = false;
  let triggered = false;
  let frameId: number | null = null;
  let lastFrameTime: number | null = null;
  let lastActivity = -Infinity;
  let pausedUntil = -Infinity;

  let windowDeltas: number[] = [];
  let windowTime = 0;
  let windowsMeasured = 0;
  let choppyRun = 0;
  let runMedians: number[] = [];

  function resetWindow() {
    windowDeltas = [];
    windowTime = 0;
  }

  function stopSampling() {
    if (frameId !== null) frames.cancel(frameId);
    frameId = null;
    lastFrameTime = null;
  }

  function closeWindow() {
    if (windowDeltas.length >= cfg.minFramesPerWindow) {
      windowsMeasured += 1;
      const choppyFrames = windowDeltas.filter((d) => d > cfg.choppyFrameMs).length;
      const choppy = choppyFrames / windowDeltas.length > cfg.choppyFrameFraction;
      if (choppy) {
        choppyRun += 1;
        runMedians.push(median(windowDeltas));
      } else {
        choppyRun = 0;
        runMedians = [];
      }
    }
    resetWindow();
    if (choppyRun >= cfg.requiredChoppyWindows) {
      triggered = true;
      stopSampling();
      options.onSustainedChoppiness({ windows: choppyRun, medianFrameMs: median(runMedians) });
    }
  }

  function onFrame(time: number) {
    frameId = null;
    if (disposed || triggered) return;
    const t = now();
    const prev = lastFrameTime;
    lastFrameTime = time;
    const inGrace = t - createdAt < cfg.startupGraceMs || t < pausedUntil;
    if (prev !== null && !inGrace) {
      const delta = time - prev;
      if (delta > 0 && delta <= cfg.stallMs) {
        windowDeltas.push(delta);
        windowTime += delta;
        if (windowTime >= cfg.windowMs) closeWindow();
      }
      // A stall is a spike: dropped, not counted either way.
    }
    if (triggered) return;
    if (t - lastActivity > cfg.idleStopMs) {
      // Idle: stop. The partial window carries over to the next burst; the
      // gap itself is never measured because lastFrameTime is cleared.
      stopSampling();
      return;
    }
    frameId = frames.request(onFrame);
  }

  return {
    notifyActivity() {
      if (disposed || triggered) return;
      lastActivity = now();
      if (frameId === null) frameId = frames.request(onFrame);
    },
    pause(ms: number) {
      pausedUntil = Math.max(pausedUntil, now() + ms);
      resetWindow();
      lastFrameTime = null;
    },
    dispose() {
      disposed = true;
      stopSampling();
    },
    stats() {
      return { sampling: frameId !== null, windowsMeasured, choppyRun, triggered };
    },
  };
}

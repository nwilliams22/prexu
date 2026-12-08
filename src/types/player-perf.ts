import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/**
 * Native player frame-drop telemetry (prexu-wl3b.18).
 *
 * Emitted by the Linux and Windows libmpv backends as `player://perf`, at most
 * once a second, only while video is playing and on screen. Nothing is emitted
 * while paused, buffering, minimised or hidden, and the first sample after any
 * such gap is a silent baseline, so `droppedDelta` never includes frames mpv
 * dropped while nothing was visible.
 *
 * Mirrors `PerfSample` in `src-tauri/src/player/perf.rs`.
 */
export interface PlayerPerfSample {
  /** mpv `frame-drop-count`: frames dropped at the video output (this file). */
  frameDropCount: number;
  /** mpv `decoder-frame-drop-count`: frames dropped by the decoder (this file). */
  decoderFrameDropCount: number;
  /** mpv `vo-delayed-frame-count`: frames presented late (this file). */
  voDelayedFrameCount: number;
  /** New dropped frames (output + decoder) since the previous sample. */
  droppedDelta: number;
  /** New late frames since the previous sample. */
  delayedDelta: number;
  /** Time covered by the deltas, in milliseconds (≥ 1000). */
  intervalMs: number;
  /** mpv `hwdec-current`; `"no"` means software decoding. */
  hwdecCurrent: string;
  /** mpv `estimated-vf-fps`; `null` until mpv has an estimate. */
  estimatedVfFps: number | null;
  /**
   * Drops seen in 3 consecutive samples; clears after 3 consecutive clean
   * samples. Logged natively as `[player:perf]` WARN / INFO on each edge.
   */
  sustainedDrops: boolean;
}

export const PLAYER_PERF_EVENT = "player://perf";

/** Subscribe to `player://perf`. Resolves to the unlisten function. */
export function listenPlayerPerf(
  handler: (sample: PlayerPerfSample) => void,
): Promise<UnlistenFn> {
  return listen<PlayerPerfSample>(PLAYER_PERF_EVENT, (e) => handler(e.payload));
}

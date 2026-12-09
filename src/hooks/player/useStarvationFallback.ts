/**
 * CPU-starvation fallback (prexu-wl3b.19): watches per-second frame samples
 * from the active backend and, when the machine sustainably cannot keep up,
 * offers (or with `autoLowerQuality`, performs) a switch to the next lower
 * server-transcode preset at the current position.
 *
 * The thresholds live in `starvationPolicy.ts`. This hook owns only the
 * lifecycle: start / seek / resume grace, the one-offer-at-a-time prompt
 * state, and remembering a dismiss for the rest of the item.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { logger } from "../../services/logger";
import { PLAYER_GEOMETRY_EVENT } from "../../services/player";
import {
  createStarvationDetector,
  nextLowerPreset,
  type FrameSample,
} from "./starvationPolicy";

export interface QualityFallbackOffer {
  /** QUALITY_PRESETS key to switch to, e.g. "1080p". */
  preset: string;
  /** Window drop ratio that triggered the offer (0–1). */
  dropRatio: number;
}

export interface QualityFallbackState {
  offer: QualityFallbackOffer | null;
  accept: () => void;
  dismiss: () => void;
}

export interface FallbackSource {
  /** Changes on every load (new item, retry, quality switch). */
  loadId: number;
  sourceKind: "local" | "direct" | "transcode";
  transcodeQuality?: string | null;
  sourceHeightPx: number | null;
}

export interface UseStarvationFallbackArgs {
  ratingKey: string;
  /** Current source, or null while loading / errored. */
  source: FallbackSource | null;
  isPlaying: boolean;
  autoSwitch: boolean;
  /** Backend sample feed. Returns an unsubscribe function. */
  subscribe: (onSample: (sample: FrameSample) => void) => () => void;
  /** Reload the item at the current position on a transcode at `preset`. */
  onSwitch: (preset: string) => void;
  now?: () => number;
}

const TAG = "player:perf";

export function useStarvationFallback(
  args: UseStarvationFallbackArgs,
): QualityFallbackState & { noteSeek: () => void } {
  const { ratingKey, source, isPlaying, autoSwitch, subscribe, onSwitch } = args;
  const now = args.now ?? (() => performance.now());
  const nowRef = useRef(now);
  nowRef.current = now;

  const detectorRef = useRef(createStarvationDetector());
  const [offer, setOffer] = useState<QualityFallbackOffer | null>(null);
  const offerRef = useRef(offer);
  offerRef.current = offer;
  const dismissedRef = useRef(false);
  const switchingRef = useRef(false);
  const lowestLoggedRef = useRef(false);

  const latest = useRef({ source, autoSwitch, onSwitch, isPlaying });
  latest.current = { source, autoSwitch, onSwitch, isPlaying };

  // New item: forget a dismiss.
  useEffect(() => {
    dismissedRef.current = false;
  }, [ratingKey]);

  // New load: restart the window with the start grace and drop any offer.
  const loadId = source?.loadId ?? null;
  useEffect(() => {
    setOffer(null);
    switchingRef.current = false;
    lowestLoggedRef.current = false;
    if (loadId != null) detectorRef.current.noteStart(nowRef.current());
  }, [loadId]);

  // Resume from pause: settle grace.
  const wasPlayingRef = useRef(isPlaying);
  useEffect(() => {
    if (isPlaying && !wasPlayingRef.current) detectorRef.current.noteSettle(nowRef.current());
    wasPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Window resize, pop-out, mini player or fullscreen change (BAD-719): a
  // short drop burst while the surface reallocates is not starvation.
  useEffect(() => {
    const onDisturbance = () => detectorRef.current.noteDisturbance(nowRef.current());
    window.addEventListener("resize", onDisturbance);
    window.addEventListener(PLAYER_GEOMETRY_EVENT, onDisturbance);
    return () => {
      window.removeEventListener("resize", onDisturbance);
      window.removeEventListener(PLAYER_GEOMETRY_EVENT, onDisturbance);
    };
  }, []);

  const noteSeek = useCallback(() => {
    detectorRef.current.noteSettle(nowRef.current());
  }, []);

  const doSwitch = useCallback((preset: string, reason: "accepted" | "automatic") => {
    const cur = latest.current;
    switchingRef.current = true;
    setOffer(null);
    logger.info(TAG, "switching to lower quality", {
      ratingKey,
      reason,
      from: cur.source?.sourceKind === "transcode" ? cur.source.transcodeQuality : cur.source?.sourceKind,
      to: preset,
    });
    cur.onSwitch(preset);
  }, [ratingKey]);

  useEffect(() => {
    if (loadId == null) return;
    return subscribe((sample) => {
      const cur = latest.current;
      if (!cur.isPlaying || !cur.source || switchingRef.current) return;
      const ratio = detectorRef.current.feed(sample);
      if (ratio == null || offerRef.current || dismissedRef.current) return;
      const preset = nextLowerPreset(cur.source);
      if (!preset) {
        if (!lowestLoggedRef.current) {
          lowestLoggedRef.current = true;
          logger.info(TAG, "starving at the lowest preset; nothing lower to offer", {
            ratingKey, dropRatio: Number(ratio.toFixed(3)),
          });
        }
        return;
      }
      logger.warn(TAG, "sustained dropped frames: playback cannot keep up", {
        ratingKey,
        dropRatio: Number(ratio.toFixed(3)),
        sourceKind: cur.source.sourceKind,
        transcodeQuality: cur.source.transcodeQuality ?? null,
        sourceHeightPx: cur.source.sourceHeightPx,
        offer: preset,
        auto: cur.autoSwitch,
      });
      if (cur.autoSwitch) {
        doSwitch(preset, "automatic");
      } else {
        setOffer({ preset, dropRatio: ratio });
      }
    });
  }, [loadId, subscribe, ratingKey, doSwitch]);

  const accept = useCallback(() => {
    const o = offerRef.current;
    if (o) doSwitch(o.preset, "accepted");
  }, [doSwitch]);

  const dismiss = useCallback(() => {
    if (!offerRef.current) return;
    dismissedRef.current = true;
    logger.info(TAG, "lower-quality offer dismissed for this item", { ratingKey });
    setOffer(null);
  }, [ratingKey]);

  return useMemo(() => ({ offer, accept, dismiss, noteSeek }), [offer, accept, dismiss, noteSeek]);
}

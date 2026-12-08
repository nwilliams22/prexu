/**
 * Feeds the visual effects store (prexu-6blw.3):
 * - the Auto first guess from local hardware hints, read after mount (no
 *   benchmark, no startup delay; nothing leaves the device);
 * - the in-use choppiness verdict, sampled only while something scrolls or
 *   animates, and only while Auto is in charge. On sustained choppiness Auto
 *   switches to Reduced once, remembered across restarts, with one message.
 *
 * Renders nothing. Must sit inside ToastProvider.
 */

import { useEffect } from "react";
import { getHardwareHints } from "../services/hardware-hints";
import { createChoppinessMonitor } from "../services/choppiness-monitor";
import { guessAutoLevel } from "../services/visual-effects";
import { logger } from "../services/logger";
import { useToast } from "../hooks/useToast";
import {
  reportSustainedChoppiness,
  setAutoGuess,
  setOsReduceMotion,
  useVisualEffects,
} from "../hooks/useVisualEffects";

export const EFFECTS_REDUCED_MESSAGE =
  "Visual effects reduced to keep things smooth. Change in Settings.";
const MESSAGE_DURATION_MS = 8000;
const RESIZE_PAUSE_MS = 1000;

export default function VisualEffectsController() {
  const { toast } = useToast();
  const { monitorChoppiness } = useVisualEffects();

  useEffect(() => {
    let cancelled = false;
    void getHardwareHints().then((hints) => {
      if (cancelled) return;
      const hardwareConcurrency =
        typeof navigator !== "undefined" ? navigator.hardwareConcurrency ?? null : null;
      const guess = guessAutoLevel({ hints, hardwareConcurrency });
      void logger.info("ui:effects", "auto first guess", {
        level: guess.level,
        reasons: guess.reasons,
        totalMemoryMb: hints?.totalMemoryMb ?? null,
        logicalCores: hints?.logicalCores ?? null,
        hardwareConcurrency,
        gpuAccelerated: hints?.gpuAccelerated ?? null,
        gpuRenderer: hints?.gpuRenderer ?? null,
        reduceMotion: hints?.reduceMotion ?? null,
      });
      setAutoGuess(guess);
      // WebKitGTK does not always surface the desktop's reduce-motion setting
      // through the media query; the native hint fills that gap.
      if (hints?.reduceMotion === true) setOsReduceMotion(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!monitorChoppiness || typeof window === "undefined" || typeof requestAnimationFrame !== "function") {
      return;
    }
    const monitor = createChoppinessMonitor({
      now: () => performance.now(),
      frames: {
        request: (cb) => requestAnimationFrame(cb),
        cancel: (id) => cancelAnimationFrame(id),
      },
      onSustainedChoppiness: ({ windows, medianFrameMs }) => {
        void logger.info("ui:effects", "auto switched to reduced after sustained choppiness", {
          windows,
          medianFrameMs: Math.round(medianFrameMs * 10) / 10,
        });
        if (reportSustainedChoppiness()) toast(EFFECTS_REDUCED_MESSAGE, "info", MESSAGE_DURATION_MS);
      },
    });
    const onActivity = () => monitor.notifyActivity();
    const onResize = () => monitor.pause(RESIZE_PAUSE_MS);
    document.addEventListener("scroll", onActivity, { capture: true, passive: true });
    document.addEventListener("animationstart", onActivity, { capture: true, passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      document.removeEventListener("scroll", onActivity, { capture: true });
      document.removeEventListener("animationstart", onActivity, { capture: true });
      window.removeEventListener("resize", onResize);
      monitor.dispose();
    };
  }, [monitorChoppiness, toast]);

  return null;
}

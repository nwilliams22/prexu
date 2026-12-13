import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { logger } from "../../services/logger";

/** mpv's default `sub-margin-y` (scaled px against a 720-tall OSD). */
export const SUB_MARGIN_Y_DEFAULT = 22;
/** Gap between the top of the seek bar and the subtitle baseline, in mpv scaled px. */
export const SUB_MARGIN_Y_GAP = 12;
/** mpv scales subtitle margins against a 720 px tall OSD (`sub-scale-with-window`). */
const MPV_OSD_REFERENCE_HEIGHT = 720;

/** Selector for the bottom chrome block (seek bar + button row). */
export const BOTTOM_CHROME_SELECTOR = "[data-player-bottom-chrome]";

/**
 * Convert the bottom chrome's height (CSS px from the window bottom to the top
 * of the seek bar) into an mpv `sub-margin-y` value. Returns the default when
 * the measurement is unusable.
 */
export function chromeHeightToSubMargin(chromeHeightPx: number, viewportHeightPx: number): number {
  if (!(chromeHeightPx > 0) || !(viewportHeightPx > 0)) return SUB_MARGIN_Y_DEFAULT;
  const scaled = (chromeHeightPx / viewportHeightPx) * MPV_OSD_REFERENCE_HEIGHT;
  return Math.max(SUB_MARGIN_Y_DEFAULT, Math.round(scaled + SUB_MARGIN_Y_GAP));
}

/** Height from the window bottom to the top of the seek bar, or 0 if absent. */
function measureBottomChrome(): number {
  const area = document.querySelector<HTMLElement>(BOTTOM_CHROME_SELECTOR);
  if (!area) return 0;
  // The area carries a tall gradient padding above the seek bar; measure the
  // seek bar itself (the area's first child) so subs sit just above it.
  const target = (area.firstElementChild as HTMLElement | null) ?? area;
  const top = target.getBoundingClientRect().top;
  return Math.max(0, window.innerHeight - top);
}

/**
 * Keep native (mpv) text subtitles clear of the in-window control bar
 * (prexu-yox2): while the chrome is visible, raise `sub-margin-y` to sit above
 * the seek bar; when it hides, restore mpv's default.
 *
 * `enabled` is false for HTML5 playback and for pop-out / minimize, which own
 * their own subtitle placement — the default margin is restored there.
 * `ready` gates on a loaded mpv instance; `layoutKey` re-measures on resize.
 */
export function useSubtitleChromeMargin(opts: {
  enabled: boolean;
  ready: boolean;
  chromeVisible: boolean;
  layoutKey?: unknown;
}): void {
  const { enabled, ready, chromeVisible, layoutKey } = opts;
  const appliedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!ready) {
      appliedRef.current = null;
      return;
    }
    if (!enabled && appliedRef.current === null) return;
    const margin =
      enabled && chromeVisible
        ? chromeHeightToSubMargin(measureBottomChrome(), window.innerHeight)
        : SUB_MARGIN_Y_DEFAULT;
    if (appliedRef.current === margin) return;
    appliedRef.current = margin;
    logger.debug("player", "sub-margin-y update", { margin, chromeVisible, enabled });
    invoke("player_set_sub_margin_y", { margin }).catch((err) => {
      appliedRef.current = null;
      logger.warn("player", "player_set_sub_margin_y failed", String(err));
    });
  }, [enabled, ready, chromeVisible, layoutKey]);
}

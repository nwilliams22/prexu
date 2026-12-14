/**
 * Single-click (play/pause) vs double-click (fullscreen) detection for the video element.
 *
 * The decision comes from the click event itself, not from a wall-clock timer
 * started in the first handler. In the built app the main thread can stall
 * for hundreds of milliseconds between two clicks arriving and their handlers
 * running; a timer started by the first handler would already have expired by
 * the time the second one ran, so a real double-click was counted as two
 * single clicks (prexu-buxn). `event.detail` is the platform's own click count
 * and `event.timeStamp` is when the input happened, so both are immune to
 * handler latency.
 */

import { useRef, useCallback } from "react";

const DOUBLE_CLICK_MS = 250;

/** The parts of a click event the decision needs. */
export type VideoClickEvent = Pick<MouseEvent, "detail" | "timeStamp">;

export function useVideoClickHandling(
  togglePlay: () => void,
  toggleFullscreen: () => void,
  resetHideTimer: () => void,
): (event?: VideoClickEvent) => void {
  // Input time of the last click that counted as a single click, when the
  // platform did not report a click count.
  const lastSingleRef = useRef<number | null>(null);

  return useCallback(
    (event?: VideoClickEvent) => {
      const stamp = event?.timeStamp ?? Date.now();
      const detail = event?.detail ?? 0;
      let isDouble: boolean;
      if (detail > 0) {
        // Platform click count: 2 is a double-click; 4, 6… pair up the same way.
        isDouble = detail % 2 === 0;
      } else {
        // No click count (synthetic or programmatic click): compare input times.
        const last = lastSingleRef.current;
        isDouble = last !== null && stamp - last >= 0 && stamp - last <= DOUBLE_CLICK_MS;
      }

      togglePlay();
      if (isDouble) {
        // The first click toggled playback optimistically; the togglePlay above
        // restores it before entering fullscreen.
        lastSingleRef.current = null;
        toggleFullscreen();
      } else {
        lastSingleRef.current = stamp;
      }
      resetHideTimer();
    },
    [togglePlay, toggleFullscreen, resetHideTimer],
  );
}

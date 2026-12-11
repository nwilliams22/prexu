import { useEffect, useState } from "react";
import { BACKDROP_MAX_WIDTH, backdropWidthFor } from "../services/plex-library/images";

/**
 * Largest backdrop width needed so far in this session (BAD-677). It only
 * grows: shrinking the window keeps the sharper image already loaded instead
 * of fetching a smaller one, and growing it fetches the next size up once.
 */
let sessionMax = 0;

function measure(): number {
  if (typeof window === "undefined") return BACKDROP_MAX_WIDTH;
  const w = backdropWidthFor(window.innerWidth, window.innerHeight, window.devicePixelRatio);
  sessionMax = Math.max(sessionMax, w);
  return sessionMax;
}

/** Width (px) to request full-window backdrop art at; see `backdropWidthFor`. */
export function useBackdropWidth(): number {
  const [width, setWidth] = useState(measure);
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setWidth(measure()));
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
    };
  }, []);
  return width;
}

/** Test hook: forget the session maximum. */
export function resetBackdropWidthForTests(): void {
  sessionMax = 0;
}

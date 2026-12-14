/**
 * Hook for responsive poster sizing based on breakpoint and user preferences.
 *
 * Centralizes the POSTER_SIZES logic from Dashboard and other pages.
 */

import { useState, useEffect } from "react";
import { useBreakpoint, type Breakpoint } from "./useBreakpoint";
import { usePreferences } from "./usePreferences";

type PosterSize = "small" | "medium" | "large";

/** Poster widths for standard breakpoints (mobile/tablet/desktop). */
const POSTER_SIZES = { small: 150, medium: 190, large: 230 } as const;

/** Poster widths for large breakpoint. */
const POSTER_SIZES_LARGE = { small: 190, medium: 230, large: 280 } as const;

export interface PosterSizeResult {
  /** Poster width in pixels, based on breakpoint and user preference. */
  posterWidth: number;
  /** Poster height in pixels (posterWidth × aspectRatio). */
  posterHeight: number;
  /** The raw user preference value. */
  preference: PosterSize;
}

/**
 * Get responsive poster dimensions based on breakpoint and user preference.
 *
 * @param aspectRatio  Height-to-width ratio (default 1.5 for standard 2:3 posters).
 */
export function usePosterSize(aspectRatio = 1.5): PosterSizeResult {
  const bp = useBreakpoint();
  const { preferences } = usePreferences();

  const preference = preferences.appearance.posterSize;
  const sizeMap = bp === "large" ? POSTER_SIZES_LARGE : POSTER_SIZES;
  const posterWidth = sizeMap[preference];
  const posterHeight = Math.round(posterWidth * aspectRatio);

  return { posterWidth, posterHeight, preference };
}

/**
 * Minimum library-grid column width (px) by breakpoint and Poster Size.
 * Cards fill their column, so this sets the column count: Medium gives the
 * A · Cinema grid of 8 per row at 1920x1080 and 6 at 1280x800 (BAD-663);
 * Small fits more, Large fewer (Settings › Poster Size, ST-23).
 */
export const LIBRARY_GRID_MIN_WIDTH: Record<Breakpoint, Record<PosterSize, number>> = {
  mobile: { small: 120, medium: 150, large: 180 },
  tablet: { small: 145, medium: 170, large: 200 },
  desktop: { small: 125, medium: 150, large: 185 },
  large: { small: 160, medium: 190, large: 230 },
};

/** Library grid column width for the current breakpoint and Poster Size. */
export function useLibraryGridMinWidth(): number {
  const bp = useBreakpoint();
  const { preferences } = usePreferences();
  return LIBRARY_GRID_MIN_WIDTH[bp][preferences.appearance.posterSize];
}

/**
 * Home sizing reference (BAD-839): the window Home was designed at. Above it
 * Home grows by one factor, the smaller of width / 1920 and height / 1080, so
 * the hero text, the row headings and the posters keep the proportions they
 * have at 1920x1080 on a 4K or an ultrawide window at 100% display scaling,
 * the same picture a 4K screen at 200% scaling already shows. Height usually
 * decides (21:9 3440x1440 gives 1.35, 16:9 3840x2160 gives 2), so a short,
 * wide window does not get posters too tall for its height. Never below 1:
 * 1920x1080 and smaller windows keep their sizes.
 */
export const HOME_REFERENCE = { width: 1920, height: 1080 } as const;

/** Home scale for a window size, in steps of 0.05 so a resize rarely re-renders. */
export function homeScale(width: number, height: number): number {
  const raw = Math.min(width / HOME_REFERENCE.width, height / HOME_REFERENCE.height);
  return Math.max(1, Math.round(raw * 20) / 20);
}

/**
 * Current Home scale. One passive resize listener, coalesced to one read per
 * frame; reading innerWidth/innerHeight forces no layout, and the state only
 * changes when the 0.05 step does, so a drag-resize re-renders Home a few
 * times, not once per event.
 */
export function useHomeScale(): number {
  const [scale, setScale] = useState(() => homeScale(window.innerWidth, window.innerHeight));
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setScale(homeScale(window.innerWidth, window.innerHeight));
      });
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return scale;
}

/**
 * Home poster width (BAD-839): the Poster Size setting at the 1920x1080
 * reference (Small 150, Medium 190, Large 230), times the Home scale. With
 * Medium the whole Continue Watching row (heading, art and its text lines)
 * fits under the 60%-of-window hero at 1920x1080, 3840x2160 and 3440x1440
 * (measured in the real app, home-fit-driver.js); the old 230 px left it cut
 * off at 1920x1080. Small (150 at the reference) is the floor: Settings offers
 * nothing smaller, and fitting all three rows under a 60% hero would need
 * posters under 60 px wide at the reference. The wide-window breakpoint sizes (190/230/280) are not used here:
 * they jumped at 1441 px instead of following the window.
 */
export function homePosterWidth(preference: PosterSize, scale: number): number {
  return Math.round(POSTER_SIZES[preference] * scale);
}

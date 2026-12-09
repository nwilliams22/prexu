/**
 * Shared hero-section styles for detail pages (CollectionDetail, ItemDetail).
 *
 * These define the full-bleed background art, gradient overlay, and
 * poster + info hero layout used across detail pages.
 *
 * Usage:
 *   import { detailStyles } from "../utils/detail-styles";
 *   const styles = { ...detailStyles, ...pageSpecificStyles };
 *   // or spread individual keys: { ...detailStyles.heroPoster, width: 280 }
 */

export const detailStyles: Record<string, React.CSSProperties> = {
  /* ---------- Background Art ---------- */

  /** Full-bleed background image (art available) */
  pageBgArt: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100vh",
    objectFit: "cover",
    objectPosition: "center 20%",
    filter: "blur(4px) brightness(0.35)",
    transform: "scale(1.02)",
    pointerEvents: "none",
  },

  /** Fallback: blurred poster when no art is available */
  pageBgArtFallback: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100vh",
    objectFit: "cover",
    objectPosition: "center 30%",
    filter: "blur(30px) brightness(0.3) saturate(1.4)",
    transform: "scale(1.1)",
    pointerEvents: "none",
  },

  /** Gradient overlay that fades background into page color */
  pageBgOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    background:
      "linear-gradient(to bottom, rgba(0,0,0,0.2) 0%, rgba(0,0,0,0.3) 30%, var(--bg-primary) 85%)",
    pointerEvents: "none",
  },

  /* ---------- Hero Layout ---------- */

  /** Flex container: poster left, info right */
  heroContent: {
    position: "relative",
    display: "flex",
    gap: "2.5rem",
    padding: "2.5rem 2.5rem 2rem",
    width: "100%",
    zIndex: 1,
  },

  /**
   * Poster image (240px wide, rounded, shadow). aspectRatio reserves the
   * box at the requested 300x450 dimensions (see plex-library/images.ts
   * getImageUrl callers) so the poster's own arrival never grows the hero
   * row's height and pushes content below it — width alone doesn't reserve
   * height until the image's natural dimensions are known (prexu-xl4l).
   */
  heroPoster: {
    width: "240px",
    aspectRatio: "2 / 3",
    borderRadius: "10px",
    boxShadow: "0 6px 30px rgba(0,0,0,0.6)",
    flexShrink: 0,
    objectFit: "cover",
  },

  /** Info column to the right of the poster */
  heroInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "0.6rem",
    justifyContent: "flex-start",
  },

  /** Page title (h1) */
  heroTitle: {
    fontSize: "2.4rem",
    fontWeight: 700,
    lineHeight: 1.2,
  },

  /** Horizontal metadata row (year, rating, duration, etc.) */
  metaRow: {
    display: "flex",
    gap: "0.85rem",
    fontSize: "1rem",
    color: "var(--text-secondary)",
    flexWrap: "wrap",
    alignItems: "center",
  },

  /* ---------- A · Cinema details hero (ItemDetail, BAD-664) ---------- */

  /**
   * Backdrop filling the top 72 % of the window. Sharp art, no blur: the
   * hero scrolls with the page and BAD-639 keeps blur off scrolling content,
   * so the Full and Reduced effect levels render this identically.
   */
  cinemaBackdrop: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "72vh",
    objectFit: "cover",
    objectPosition: "center 25%",
    pointerEvents: "none",
  },

  /** No art: the poster stands in, darkened (still no blur). */
  cinemaBackdropFallback: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "72vh",
    objectFit: "cover",
    objectPosition: "center 30%",
    filter: "brightness(0.3) saturate(1.2)",
    pointerEvents: "none",
  },

  /**
   * Left scrim for the title block, bottom fade into the page colour. It
   * stays dark across the whole info column (up to 60 % of the width at
   * 1280 px) so breadcrumbs and badges keep AA contrast over bright art
   * (BAD-716 note 3).
   */
  cinemaScrim: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "72vh",
    background: [
      "linear-gradient(90deg, color-mix(in srgb, var(--bg-0) 92%, transparent) 0%, color-mix(in srgb, var(--bg-0) 78%, transparent) 45%, color-mix(in srgb, var(--bg-0) 30%, transparent) 65%, transparent 82%)",
      "linear-gradient(to bottom, color-mix(in srgb, var(--bg-0) 45%, transparent) 0%, transparent 22%, transparent 50%, var(--bg-primary) 100%)",
    ].join(", "),
    pointerEvents: "none",
  },

  /** No art: the darkened poster stand-in only needs the fade at the bottom. */
  cinemaScrimNoArt: {
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "72vh",
    background:
      "linear-gradient(to bottom, color-mix(in srgb, var(--bg-0) 30%, transparent) 0%, var(--bg-primary) 100%)",
    pointerEvents: "none",
  },

  /**
   * Title block over the art: fills the backdrop height and sits at its
   * lower left. The top padding keeps everything clear of the floating
   * back/forward and search pills at every window size.
   */
  cinemaHero: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "flex-end",
    gap: "var(--space-6)",
    minHeight: "72vh",
    padding: "var(--shell-float-clear) var(--space-7) var(--space-6)",
    width: "100%",
    boxSizing: "border-box",
  },

  /**
   * Same title block when the item has no art: no 72 % minimum height, so
   * the poster and title start just under the floating pills instead of
   * below an empty band (BAD-716 note 1).
   */
  cinemaHeroNoArt: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "flex-end",
    gap: "var(--space-6)",
    padding: "var(--shell-float-clear) var(--space-7) var(--space-6)",
    width: "100%",
    boxSizing: "border-box",
  },

  /** Info column in the cinema hero: readable line length over the art. */
  cinemaInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-3)",
    minWidth: 0,
    // Wide enough for the whole button row on one line at 1920 px
    // (BAD-664 board note 1); the summary keeps its own reading width.
    maxWidth: "min(1160px, 64%)",
  },

  cinemaTitle: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-title)",
    fontWeight: 800,
    lineHeight: 1.1,
    letterSpacing: "-0.01em",
    maxWidth: "760px",
  },

  /* ---------- Responsive (mobile) ---------- */

  heroContentMobile: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: "1.25rem",
    padding: "1.5rem 1rem 1rem",
    width: "100%",
    zIndex: 1,
  },

  heroPosterMobile: {
    width: "160px",
    borderRadius: "8px",
    boxShadow: "0 4px 20px rgba(0,0,0,0.5)",
    flexShrink: 0,
    objectFit: "cover",
  },

  heroTitleMobile: {
    fontSize: "1.6rem",
    fontWeight: 700,
    lineHeight: 1.2,
  },

  metaRowMobile: {
    display: "flex",
    gap: "0.5rem",
    fontSize: "0.85rem",
    color: "var(--text-secondary)",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
  },

  /* ---------- Responsive (large) ---------- */

  heroPosterLarge: {
    width: "280px",
    borderRadius: "10px",
    boxShadow: "0 6px 30px rgba(0,0,0,0.6)",
    flexShrink: 0,
    objectFit: "cover",
  },

  heroTitleLarge: {
    fontSize: "2.8rem",
    fontWeight: 700,
    lineHeight: 1.2,
  },
};

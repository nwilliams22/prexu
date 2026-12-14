import { useState, useEffect, useLayoutEffect, useRef, useCallback, memo } from "react";
import { useNavigate } from "react-router-dom";
import { logger } from "../services/logger";
import { useBreakpoint, isMobile, isTabletOrBelow } from "../hooks/useBreakpoint";
import { useVisualEffects } from "../hooks/useVisualEffects";

export interface HeroSlide {
  ratingKey: string;
  title: string;
  subtitle?: string;
  backdropUrl: string;
  summary?: string;
  progress?: number;
  year?: string;
  rating?: number;
  /** Category label shown above the title, e.g. "Continue Watching" */
  category?: string;
}

interface HeroSlideshowProps {
  slides: HeroSlide[];
  /** Called when user dismisses a recommendation (ratingKey) */
  onDismiss?: (ratingKey: string) => void;
  /** Called when user clicks Play/Continue — receives ratingKey and click event */
  onPlay?: (ratingKey: string, e: React.MouseEvent) => void;
}

const AUTO_ROTATE_MS = 8000;
/**
 * A fixed size scaled with Home (BAD-839). Dashboard sets --home-scale above
 * 1920x1080; everywhere else it is unset and this is the size itself. Type and
 * spacing tokens are rescaled in styles.css, so only literal sizes need this.
 */
const k = (size: string) => `calc(${size} * var(--home-scale, 1))`;
/** Unmounts the outgoing backdrop if its fade never reports an end. */
const LEAVING_FALLBACK_MS = 1000;

function HeroSlideshow({ slides, onDismiss, onPlay }: HeroSlideshowProps) {
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  const tablet = isTabletOrBelow(bp);
  const navigate = useNavigate();

  const [activeIndex, setActiveIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [showArrows, setShowArrows] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Timing instrumentation (prexu-200v): Dashboard's "phase 2" commit (the
  // one that stages the shelves in) also carries the hero's first backdrop,
  // since this component mounts unconditionally on Dashboard's very first
  // commit and previously re-rendered on every one of the shelf-staging
  // commits too (see the `memo()` wrap below). These two marks separate "was
  // HeroSlideshow's own commit expensive" from "was the backdrop image slow
  // to decode" — both tagged "dashboard" so they show up alongside
  // Dashboard.tsx's per-section marks in the same log.
  const mountStartRef = useRef<number | null>(null);
  if (mountStartRef.current === null) {
    mountStartRef.current = performance.now();
  }
  const loggedFirstImageLoadRef = useRef(false);

  useLayoutEffect(() => {
    logger.debug("dashboard", "hero backdrop committed", {
      ms: Math.round(performance.now() - (mountStartRef.current ?? performance.now())),
    });
  }, []);

  const handleFirstBackdropLoad = useCallback(() => {
    if (loggedFirstImageLoadRef.current) return;
    loggedFirstImageLoadRef.current = true;
    logger.debug("dashboard", "hero backdrop image loaded", {
      ms: Math.round(performance.now() - (mountStartRef.current ?? performance.now())),
    });
  }, []);

  // Backdrops are expensive to paint (each is a full-window decoded image).
  // Only two are ever mounted: the active slide and, for one cross-fade, the
  // slide it replaces (BAD-677). Earlier every slide visited so far stayed
  // mounted at opacity 0 (prexu-r56j), so after one rotation of the
  // dashboard's 10 slides the hero held 10 full-window decoded bitmaps and
  // 10 composited layers for the rest of the visit, which is real memory and
  // compositing cost on integrated graphics. The "preload next" effect below
  // warms the upcoming image with `new Image()`, so the incoming slide mounts
  // cache-warm underneath the outgoing one, and the outgoing one fades out on
  // top: the same cross-fade, one extra layer for 240 ms instead of N forever.
  const [leavingIndex, setLeavingIndex] = useState<number | null>(null);
  const shownIndexRef = useRef(activeIndex);
  useEffect(() => {
    const prev = shownIndexRef.current;
    shownIndexRef.current = activeIndex;
    if (prev === activeIndex) return;
    setLeavingIndex(prev);
    // Fallback for when the fade does not run (animations off sets
    // `transition: none`, so no transitionend fires).
    const t = setTimeout(() => setLeavingIndex(null), LEAVING_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [activeIndex]);

  // Rotation stops while nobody can see it (BAD-677): window hidden or
  // minimised, or the hero scrolled out of view. Each rotation decodes and
  // composites a full-window image; doing that every 8 s off-screen is pure
  // cost on a slow machine.
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pageHidden, setPageHidden] = useState(
    () => typeof document !== "undefined" && document.visibilityState === "hidden",
  );
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    const onVis = () => setPageHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  const hasSlides = slides.length > 0;
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1];
      if (e) setOffscreen(!e.isIntersecting);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasSlides]);

  // Preload next image
  useEffect(() => {
    if (slides.length <= 1) return;
    const nextIdx = (activeIndex + 1) % slides.length;
    const nextSlide = slides[nextIdx];
    if (!nextSlide) return;
    const img = new Image();
    img.src = nextSlide.backdropUrl;
  }, [activeIndex, slides]);

  // Auto-rotation. With the "large moving backdrops" effect off (prexu-6blw.3)
  // the backdrop holds still; the dots and arrows still change slides.
  const movingBackdrops = useVisualEffects().switches.backdrops;
  const scheduleNext = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (isPaused || pageHidden || offscreen || !movingBackdrops || slides.length <= 1) return;
    timerRef.current = setTimeout(() => {
      setActiveIndex((prev) => (prev + 1) % slides.length);
    }, AUTO_ROTATE_MS);
  }, [isPaused, pageHidden, offscreen, movingBackdrops, slides.length]);

  useEffect(() => {
    scheduleNext();
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [scheduleNext, activeIndex]);

  // Clamp activeIndex if slides shrink
  useEffect(() => {
    if (activeIndex >= slides.length) setActiveIndex(0);
  }, [slides.length, activeIndex]);

  if (slides.length === 0) return null;

  const slide = slides[activeIndex];
  if (!slide) return null;
  // Full-bleed Cinema hero (BAD-663): 60% of the window on every desktop
  // size (BAD-839). The old 680 px cap held it to 47% of a 3440x1440 window
  // and 31% of 3840x2160, while 1920x1080 and 1280x800 already got 60%. The
  // 45vw limit only matters on a window taller than it is wide.
  const heroHeight = mobile ? 380 : tablet ? 500 : "max(440px, min(60vh, 45vw))";

  const goTo = (idx: number) => {
    setActiveIndex(idx);
    if (timerRef.current) clearTimeout(timerRef.current);
  };

  const goPrev = () => goTo((activeIndex - 1 + slides.length) % slides.length);
  const goNext = () => goTo((activeIndex + 1) % slides.length);

  // Truncate summary
  const maxSummaryLen = mobile ? 100 : 200;
  const summary =
    slide.summary && slide.summary.length > maxSummaryLen
      ? slide.summary.slice(0, maxSummaryLen).replace(/\s+\S*$/, "") + "…"
      : slide.summary;

  return (
    <div
      ref={containerRef}
      style={{ ...styles.container, height: heroHeight }}
      onMouseEnter={() => {
        setIsPaused(true);
        setShowArrows(true);
      }}
      onMouseLeave={() => {
        setIsPaused(false);
        setShowArrows(false);
      }}
      role="region"
      aria-label="Featured content slideshow"
      aria-roledescription="carousel"
    >
      {/* Backdrop images: the active slide, plus the slide it replaced while
          that one fades out on top (BAD-677). A real <img> (rather than a CSS
          background-image div) so decoding="async" can hint the browser to
          never let this image's decode block a commit/paint (prexu-200v). */}
      {/* Active first, outgoing after it, so the outgoing one paints on top
          of the incoming art but still under the gradient and the text. */}
      {(leavingIndex === null || leavingIndex === activeIndex
        ? [activeIndex]
        : [activeIndex, leavingIndex]
      ).map((i) => {
        const s = slides[i];
        if (!s) return null;
        const active = i === activeIndex;
        return (
          <img
            key={s.ratingKey}
            src={s.backdropUrl}
            alt=""
            decoding="async"
            loading="eager"
            data-testid="hero-backdrop"
            className="hero-backdrop"
            onLoad={i === 0 ? handleFirstBackdropLoad : undefined}
            onTransitionEnd={active ? undefined : () => setLeavingIndex(null)}
            style={{ ...styles.backdrop, opacity: active ? 1 : 0 }}
            aria-hidden={!active}
          />
        );
      })}

      {/* Gradient overlay */}
      <div style={styles.gradient} />

      {/* Content overlay */}
      <div
        style={{
          ...styles.content,
          padding: mobile
            ? "1rem 1rem 2.5rem"
            : "var(--space-6) var(--page-gutter) var(--space-7)",
        }}
      >
        {slide.category && (
          <div style={styles.categoryRow}>
            <span style={styles.category}>{slide.category}</span>
          </div>
        )}

        <div
          onClick={() => navigate(`/item/${slide.ratingKey}`)}
          style={styles.clickableArea}
          role="link"
          aria-label={`View details for ${slide.title}`}
        >
          <h2
            style={{
              ...styles.title,
              fontSize: mobile
                ? "var(--fs-section)"
                : tablet
                  ? "var(--fs-title)"
                  : "clamp(var(--fs-title), 3.75vw, var(--fs-display-xl))",
            }}
          >
            {slide.title}
          </h2>

          {slide.subtitle && (
            <p style={styles.subtitle}>{slide.subtitle}</p>
          )}

          {summary && (
            <p
              style={{
                ...styles.summary,
                maxWidth: mobile ? "100%" : `min(${k("620px")}, 50%)`,
              }}
            >
              {summary}
            </p>
          )}
        </div>

        <div style={styles.actions}>
          {/* Play / View button */}
          <button
            onClick={(e) => {
              if (onPlay) {
                onPlay(slide.ratingKey, e);
              } else {
                navigate(`/item/${slide.ratingKey}`);
              }
            }}
            style={styles.playButton}
          >
            <svg
              width={18}
              height={18}
              style={styles.playIcon}
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <polygon points="6,3 21,12 6,21" />
            </svg>
            <span>{slide.progress ? "Continue" : "Play"}</span>
          </button>

          {/* "Not interested" (Recommended slides only; saved) */}
          {slide.category === "Recommended for You" && onDismiss && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                // Advance to next slide before removing
                if (slides.length > 1) {
                  setActiveIndex((prev) =>
                    prev >= slides.length - 1 ? 0 : prev,
                  );
                }
                onDismiss(slide.ratingKey);
              }}
              style={styles.dismissButton}
              aria-label="Dismiss recommendation"
            >
              <svg width={16} height={16} style={styles.dismissIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
              <span>Not interested</span>
            </button>
          )}

          {/* Rating */}
          {slide.rating !== undefined && slide.rating > 0 && (
            <span style={styles.rating}>
              ★ {slide.rating.toFixed(1)}
            </span>
          )}
        </div>

        {/* Progress bar (for continue watching items) */}
        {slide.progress !== undefined && slide.progress > 0 && (
          <div style={styles.progressTrack}>
            <div
              style={{
                ...styles.progressBar,
                width: `${Math.min(slide.progress * 100, 100)}%`,
              }}
            />
          </div>
        )}
      </div>

      {/* Navigation arrows (desktop only, on hover) */}
      {!mobile && slides.length > 1 && (
        <>
          <button
            onClick={goPrev}
            style={{
              ...styles.arrow,
              ...styles.arrowLeft,
              opacity: showArrows ? 1 : 0,
              pointerEvents: showArrows ? "auto" : "none",
            }}
            aria-label="Previous slide"
          >
            <svg
              width={24}
              height={24}
              style={styles.arrowIcon}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
            >
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <button
            onClick={goNext}
            style={{
              ...styles.arrow,
              ...styles.arrowRight,
              opacity: showArrows ? 1 : 0,
              pointerEvents: showArrows ? "auto" : "none",
            }}
            aria-label="Next slide"
          >
            <svg
              width={24}
              height={24}
              style={styles.arrowIcon}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
            >
              <polyline points="9 6 15 12 9 18" />
            </svg>
          </button>
        </>
      )}

      {/* Pagination dots */}
      {slides.length > 1 && (
        <div style={styles.dots}>
          {slides.map((_, i) => (
            <button
              key={i}
              onClick={() => goTo(i)}
              style={{
                ...styles.dot,
                background:
                  i === activeIndex
                    ? "var(--accent)"
                    : "rgba(255,255,255,0.4)",
                width: k(i === activeIndex ? "24px" : "8px"),
              }}
              aria-label={`Go to slide ${i + 1}`}
              aria-current={i === activeIndex ? "true" : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "relative",
    width: "100%",
    overflow: "hidden",
    marginBottom: "var(--space-5)",
  },
  backdrop: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
    objectPosition: "center top",
    transition: "opacity var(--motion-fade) ease",
  },
  gradient: {
    position: "absolute",
    inset: 0,
    // Art fades into the page at the bottom and is washed toward --bg-0
    // behind the text column on the left, in both themes. The two layers
    // stack to >= ~0.9 coverage where the eyebrow label sits, which keeps the
    // small --accent-2 label AA (4.5:1) over any backdrop, light art in dark
    // theme and dark art in light theme alike (prexu-dy1a).
    background:
      "linear-gradient(to top, var(--bg-0) 0%, color-mix(in srgb, var(--bg-0) 85%, transparent) 40%, color-mix(in srgb, var(--bg-0) 55%, transparent) 55%, transparent 78%), linear-gradient(to right, color-mix(in srgb, var(--bg-0) 90%, transparent) 0%, color-mix(in srgb, var(--bg-0) 70%, transparent) 35%, color-mix(in srgb, var(--bg-0) 30%, transparent) 55%, transparent 75%)",
  },
  content: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    display: "flex",
    flexDirection: "column",
    gap: k("0.5rem"),
    zIndex: 2,
  },
  categoryRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
  },
  category: {
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.14em",
    color: "var(--accent-2)",
  },
  dismissButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: k("0.35rem"),
    // Solid, no blur: the hero scrolls with the page (BAD-639).
    padding: `${k("0.6rem")} ${k("1.1rem")}`,
    borderRadius: "var(--r-btn)",
    background: "var(--bg-2)",
    color: "var(--text-1)",
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    border: "1px solid var(--border)",
    cursor: "pointer",
    transition: "background 0.15s ease, color 0.15s ease",
  },
  title: {
    fontFamily: "var(--font-display)",
    fontWeight: "var(--fw-display)",
    letterSpacing: "-0.02em",
    color: "var(--text-1)",
    margin: 0,
    lineHeight: 1.05,
  },
  subtitle: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
    margin: 0,
  },
  summary: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
    lineHeight: 1.6,
    margin: 0,
  },
  clickableArea: {
    cursor: "pointer",
    display: "flex",
    flexDirection: "column" as const,
    gap: k("0.5rem"),
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: "var(--space-3)",
    marginTop: "var(--space-3)",
  },
  playButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: k("0.5rem"),
    padding: `${k("0.6rem")} ${k("1.5rem")}`,
    borderRadius: "var(--r-btn)",
    background: "var(--accent-grad)",
    color: "var(--on-accent)",
    fontWeight: 700,
    fontSize: "var(--fs-body)",
    border: "none",
    cursor: "pointer",
  },
  playIcon: { width: k("18px"), height: k("18px") },
  dismissIcon: { width: k("16px"), height: k("16px") },
  arrowIcon: { width: k("24px"), height: k("24px") },
  rating: {
    fontSize: k("1rem"),
    fontWeight: 600,
    color: "var(--accent)",
  },
  progressTrack: {
    width: k("200px"),
    maxWidth: "50%",
    height: k("4px"),
    background: "rgba(255,255,255,0.2)",
    borderRadius: "2px",
    overflow: "hidden",
  },
  progressBar: {
    height: "100%",
    background: "var(--accent)",
    borderRadius: "2px",
  },
  arrow: {
    position: "absolute",
    top: "50%",
    transform: "translateY(-50%)",
    width: k("48px"),
    height: k("48px"),
    borderRadius: "50%",
    background: "var(--bg-2)",
    color: "var(--text-1)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    border: "1px solid var(--border)",
    cursor: "pointer",
    transition: "opacity 0.2s ease",
    zIndex: 3,
  },
  arrowLeft: {
    left: "12px",
  },
  arrowRight: {
    right: "12px",
  },
  dots: {
    position: "absolute",
    bottom: k("12px"),
    left: "50%",
    transform: "translateX(-50%)",
    display: "flex",
    gap: k("6px"),
    alignItems: "center",
    zIndex: 3,
  },
  dot: {
    height: k("8px"),
    borderRadius: k("4px"),
    border: "none",
    padding: 0,
    cursor: "pointer",
    // No transition on purpose (BAD-677). Under a CPU renderer every frame of
    // a paint-driven dot transition repaints the hero under it (backdrop and
    // both gradients): idle Home at Full went from ~9% to ~4% CPU without it.
    // Width-only, colour-only, an own-layer hint and an opacity overlay were
    // all measured and none was cheaper. The dots look the same at rest.
  },
};

// Memoized (prexu-200v): Dashboard's staged shelf reveal now flips
// `shelfStage` 3 times after mount. HeroSlideshow's props (slides,
// onDismiss, onPlay) are stable across those transitions (useMemo /
// useCallback upstream in Dashboard.tsx), so without memo() this component
// re-rendered — and re-diffed its whole SVG/button tree — on every one of
// those shelf commits for no visible change. memo() isolates its cost to
// its own commits (mount, slide changes, dismiss) instead.
export default memo(HeroSlideshow);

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

  // Backdrops are expensive to paint (each is a full 1920x1080 image), and
  // this component used to mount a <div> for EVERY slide up front (up to
  // 10 for the dashboard's hero) just to get an instant opacity-crossfade
  // between them — all of those images started downloading/decoding on the
  // very first commit. That first commit is exactly what React Router's
  // startTransition-wrapped navigation waits on before it can show the new
  // route at all (see Dashboard.tsx), so paying for 10 backdrops instead of
  // 1 directly added to the route-transition stall (prexu-r56j).
  //
  // Fix: only ever mount a backdrop element for slides the user has actually
  // reached (`visitedIndices`), which starts as just the first slide. The
  // "preload next" effect below still warms the upcoming slide's image via
  // `new Image()` (a plain network+decode fetch, no DOM/paint cost), so by
  // the time rotation/dot-click actually advances to it, its backdrop
  // mounts already-cache-warm and still crossfades smoothly against
  // whichever slides are already visited. The only visible trade-off: the
  // very first time a given slide is reached, it appears via a plain
  // mount (no fade-IN) while the outgoing slide still fades out normally —
  // once visited, a slide crossfades both ways for the rest of the mount.
  const [visitedIndices, setVisitedIndices] = useState<Set<number>>(
    () => new Set([0]),
  );
  useEffect(() => {
    setVisitedIndices((prev) =>
      prev.has(activeIndex) ? prev : new Set(prev).add(activeIndex),
    );
  }, [activeIndex]);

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
    if (isPaused || !movingBackdrops || slides.length <= 1) return;
    timerRef.current = setTimeout(() => {
      setActiveIndex((prev) => (prev + 1) % slides.length);
    }, AUTO_ROTATE_MS);
  }, [isPaused, movingBackdrops, slides.length]);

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
  // Full-bleed Cinema hero (BAD-663): tall enough to read as the page's
  // art, short enough that the Continue row shows at 1280x800.
  const heroHeight = mobile ? 380 : tablet ? 500 : "clamp(440px, 60vh, 680px)";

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
      {/* Backdrop images — only slides actually visited so far are mounted
          (prexu-r56j); the active one is visible, the rest are kept
          around at opacity 0 so crossfades stay smooth on repeat visits.
          A real <img> (rather than a CSS background-image div) so
          decoding="async" can hint the browser to never let this image's
          decode block a commit/paint (prexu-200v) — object-fit:cover +
          absolute positioning reproduce the same full-bleed backdrop look. */}
      {slides.map((s, i) =>
        visitedIndices.has(i) ? (
          <img
            key={s.ratingKey}
            src={s.backdropUrl}
            alt=""
            decoding="async"
            loading={i === activeIndex ? "eager" : "lazy"}
            data-testid="hero-backdrop"
            className="hero-backdrop"
            onLoad={i === 0 ? handleFirstBackdropLoad : undefined}
            style={{
              ...styles.backdrop,
              opacity: i === activeIndex ? 1 : 0,
            }}
            aria-hidden={i !== activeIndex}
          />
        ) : null,
      )}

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
                maxWidth: mobile ? "100%" : "min(620px, 50%)",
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
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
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
                width: i === activeIndex ? 24 : 8,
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
    gap: "0.5rem",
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
    gap: "0.35rem",
    // Solid, no blur: the hero scrolls with the page (BAD-639).
    padding: "0.6rem 1.1rem",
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
    gap: "0.5rem",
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
    gap: "0.5rem",
    padding: "0.6rem 1.5rem",
    borderRadius: "var(--r-btn)",
    background: "var(--accent-grad)",
    color: "var(--on-accent)",
    fontWeight: 700,
    fontSize: "var(--fs-body)",
    border: "none",
    cursor: "pointer",
  },
  rating: {
    fontSize: "1rem",
    fontWeight: 600,
    color: "var(--accent)",
  },
  progressTrack: {
    width: "200px",
    maxWidth: "50%",
    height: "4px",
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
    width: "48px",
    height: "48px",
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
    bottom: "12px",
    left: "50%",
    transform: "translateX(-50%)",
    display: "flex",
    gap: "6px",
    alignItems: "center",
    zIndex: 3,
  },
  dot: {
    height: "8px",
    borderRadius: "4px",
    border: "none",
    padding: 0,
    cursor: "pointer",
    transition: "width 0.3s ease, background 0.3s ease",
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

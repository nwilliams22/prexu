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
  const heroHeight = mobile ? 380 : tablet ? 500 : 620;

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
          padding: mobile ? "1rem 1rem 2.5rem" : "2rem 3rem 3rem",
        }}
      >
        {slide.category && (
          <div style={styles.categoryRow}>
            <span style={styles.category}>{slide.category}</span>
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
                <svg width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
                <span>Not interested</span>
              </button>
            )}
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
              fontSize: mobile ? "1.5rem" : tablet ? "2rem" : "2.5rem",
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
                maxWidth: mobile ? "100%" : "50%",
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
    borderRadius: "12px",
    marginBottom: "1.5rem",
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
    background:
      "linear-gradient(to top, var(--bg-primary) 0%, rgba(0,0,0,0.3) 40%, transparent 70%)",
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
    fontSize: "0.8rem",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    color: "var(--accent)",
    textShadow: "0 1px 4px rgba(0,0,0,0.5)",
  },
  dismissButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.35rem",
    padding: "0.2rem 0.6rem",
    borderRadius: "4px",
    background: "rgba(255,255,255,0.12)",
    color: "rgba(255,255,255,0.7)",
    fontSize: "0.75rem",
    fontWeight: 500,
    border: "none",
    cursor: "pointer",
    backdropFilter: "blur(4px)",
    transition: "background 0.15s ease, color 0.15s ease",
  },
  title: {
    fontWeight: 700,
    color: "#fff",
    textShadow: "0 2px 8px rgba(0,0,0,0.6)",
    margin: 0,
    lineHeight: 1.15,
  },
  subtitle: {
    fontSize: "1rem",
    color: "rgba(255,255,255,0.8)",
    margin: 0,
  },
  summary: {
    fontSize: "0.9rem",
    color: "rgba(255,255,255,0.7)",
    lineHeight: 1.5,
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
    gap: "1rem",
    marginTop: "0.25rem",
  },
  playButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.5rem",
    padding: "0.6rem 1.5rem",
    borderRadius: "8px",
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontWeight: 600,
    fontSize: "0.95rem",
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
    background: "rgba(0,0,0,0.6)",
    color: "#fff",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    border: "none",
    cursor: "pointer",
    transition: "opacity 0.2s ease",
    zIndex: 3,
    backdropFilter: "blur(4px)",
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

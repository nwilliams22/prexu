import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { logger } from "../services/logger";
import { usePlayerSession } from "../contexts/PlayerContext";
import { useAuth } from "../hooks/useAuth";
import { usePreferences } from "../hooks/usePreferences";
import { useParentalControls } from "../hooks/useParentalControls";
import { useScrollRestoration } from "../hooks/useScrollRestoration";
import { useDashboard } from "../hooks/useDashboard";
import { useMediaContextMenu } from "../hooks/useMediaContextMenu";
import { usePlayAction } from "../hooks/usePlayAction";
import { useStableItemCallback } from "../hooks/useStableItemCallback";
import { useDetailPrefetch } from "../hooks/useDetailPrefetch";
import {
  getImageUrl,
  getPlaceholderUrl,
  getImageSrcSet,
  markAsWatched,
} from "../services/plex-library";
import {
  getDismissedRecommendations,
  saveDismissedRecommendations,
} from "../services/storage";
import HeroSlideshow from "../components/HeroSlideshow";
import { watchlistGuid } from "../services/plex-watchlist";
import type { HeroSlide } from "../components/HeroSlideshow";
import HorizontalRow from "../components/HorizontalRow";
import PosterCard from "../components/PosterCard";
import SkeletonCard from "../components/SkeletonCard";
import EpisodeExpander from "../components/EpisodeExpander";
import EmptyState from "../components/EmptyState";
import { useBreakpoint, isMobile } from "../hooks/useBreakpoint";
import { homePosterWidth, useHomeScale } from "../hooks/usePosterSize";
import {
  getMediaSubtitleShort as getSubtitle,
  getContinueWatchingPoster,
  getMediaSubtitle,
  getProgress,
  getTimeLeftLabel,
  isWatched,
} from "../utils/media-helpers";
import type {
  PlexMediaItem,
  PlexEpisode,
  GroupedRecentItem,
} from "../types/library";
import { getItemMediaBadges } from "../utils/media-badges";
import { useBackdropWidth } from "../hooks/useBackdropWidth";
import { backdropHeightFor } from "../services/plex-library/images";

/** Inline error state for a single dashboard section. */
function SectionError({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <section style={{ marginBottom: "1.75rem" }}>
      <h3 style={{ fontSize: "1.15rem", fontWeight: 600, marginBottom: "0.75rem" }}>
        {title}
      </h3>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.75rem",
          padding: "0.75rem 1rem",
          borderRadius: "0.5rem",
          background: "var(--bg-secondary)",
          border: "1px solid var(--border)",
        }}
      >
        <span style={{ fontSize: "0.85rem", color: "var(--text-secondary)", flex: 1 }}>
          {message}
        </span>
        <button
          onClick={onRetry}
          style={{
            padding: "0.35rem 0.75rem",
            borderRadius: "0.35rem",
            border: "1px solid var(--border)",
            background: "var(--bg-primary)",
            color: "var(--text-primary)",
            cursor: "pointer",
            fontSize: "0.8rem",
          }}
        >
          Retry
        </button>
      </div>
    </section>
  );
}

/** Pure helper — season label prefix for a grouped show (e.g. "Season 3 · ") */
function getSeasonLabel(group: GroupedRecentItem): string {
  // Episode-level data
  if (group.episodes.length > 0) {
    const seasons = new Set(group.episodes.map((e) => e.parentIndex));
    if (seasons.size === 1) {
      return `Season ${seasons.values().next().value} · `;
    }
    return "";
  }
  // Season-level data
  if (group.seasonIndices.length > 0) {
    const unique = new Set(group.seasonIndices);
    if (unique.size === 1) {
      return `Season ${unique.values().next().value} · `;
    }
    return "";
  }
  return "";
}

/** Pure helper — subtitle for a grouped show card */
function getGroupSubtitle(group: GroupedRecentItem): string {
  const seasonLabel = getSeasonLabel(group);
  if (group.episodes.length === 1) {
    const ep = group.episodes[0]!;
    return `S${String(ep.parentIndex).padStart(2, "0")}E${String(ep.index).padStart(2, "0")} · ${ep.title}`;
  }
  if (group.episodes.length > 1) {
    return `${seasonLabel}${group.episodes.length} new episodes`;
  }
  if (group.episodeCount > 0) {
    return `${seasonLabel}${group.episodeCount} episodes`;
  }
  return "Recently Added";
}

function Dashboard() {
  // Two-phase mount (prexu-r56j): React Router v7 wraps navigation state
  // updates in React.startTransition (verified against the installed
  // react-router package — dom-export.js / chunk-2YMDXNOJ.js both call
  // React.startTransition around the data router's setState), so the OLD
  // route stays visible and interactive until the NEW route's first render
  // COMMITS. useDashboard() seeds every shelf synchronously from the warm
  // cache (prexu-6qi5.3), so before this change the first (and only)
  // commit rendered HeroSlideshow plus every shelf's full PosterCard tree
  // in one shot. On slow hardware that commit alone took seconds — the
  // transition simply never committed during that time, so the previous
  // LibraryView sat frozen on screen instead of anything "loading".
  //
  // Fix: gate real shelf content behind a staged counter (see below), which
  // starts at 0 and advances via `requestAnimationFrame` — all local
  // setState, NOT wrapped in the router's startTransition. The first commit
  // therefore always renders only the page frame + skeleton rows, which is
  // cheap regardless of cache warmth, so it's what the transition commits —
  // quickly. Subsequent frames then mount the real shelves one at a time
  // (prexu-200v — see "Staged shelf reveal" below for why one boolean
  // wasn't enough).
  //
  // useDeferredValue was considered and rejected: the shelf arrays are
  // already fully populated by useDashboard's cache-seeded useState
  // initializers before the first render even runs, so there is no stale
  // value for useDeferredValue to keep showing while a fresh one computes —
  // deferring `onDeck` on the very first render just returns `onDeck`. The
  // problem here isn't stale-vs-fresh data (useDeferredValue's use case);
  // it's that the mount's first commit is unconditionally expensive. A
  // boolean gate that starts false is the direct way to make it cheap.
  const mountStartRef = useRef<number | null>(null);
  if (mountStartRef.current === null) {
    mountStartRef.current = performance.now();
    logger.debug("dashboard", "first render start");
  }
  const elapsedMs = () =>
    Math.round(performance.now() - (mountStartRef.current ?? performance.now()));

  useLayoutEffect(() => {
    logger.debug("dashboard", "first commit", { ms: elapsedMs() });
  }, []);

  // Staged shelf reveal (prexu-200v): PR #62's single `shelvesReady` boolean
  // fixed the route-transition stall (the FIRST commit is now always the
  // cheap skeleton frame), but flipping all three shelves + hero on together
  // just moved the expensive work to a SECOND commit that mounts up to ~80
  // PosterCards in one shot — hardware timing showed 1.8-2.9s for that single
  // commit, well past the point where it reads as instant. Users act on the
  // "Continue Watching" shelf specifically after back-navigating from a
  // detail page, so it should win the render budget first.
  //
  // Fix: replace the boolean with a small ordered stage counter (deck ->
  // movies -> shows), advanced one step per `requestAnimationFrame` tick
  // instead of a single passive effect. Each `setShelfStage` call is its own
  // React commit; chaining the next step's rAF from *inside* the previous
  // step's callback (rather than scheduling all three up front) guarantees
  // the browser gets a chance to actually paint the previous stage before the
  // next stage's JS runs — a plain effect-per-stage doesn't guarantee that,
  // since React can flush several passive effects back-to-back within the
  // same frame with no paint in between.
  //
  // Hero is deliberately NOT added as a 4th gated stage here: PR #62 made it
  // render unconditionally on the very first commit ("render as soon as we
  // have any slides", below) specifically so the primary visual shows up
  // immediately rather than waiting on shelf data — gating it further would
  // undo that. What HeroSlideshow.tsx does instead to keep its cost isolated
  // from these three stage transitions: it's wrapped in `memo()` so it no
  // longer re-renders on every `shelfStage` bump (its props are stable
  // across these transitions), and its first backdrop's `<img>` uses
  // `decoding="async"` so decode is never on the critical path of any commit.
  type ShelfStage = 0 | 1 | 2 | 3;
  const [shelfStage, setShelfStage] = useState<ShelfStage>(0);
  const deckReady = shelfStage >= 1;
  const moviesReady = shelfStage >= 2;
  const showsReady = shelfStage >= 3;

  useEffect(() => {
    let rafId: number | null = null;
    const advance = (next: ShelfStage) => {
      rafId = requestAnimationFrame(() => {
        setShelfStage(next);
        if (next < 3) advance((next + 1) as ShelfStage);
      });
    };
    advance(1);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  useLayoutEffect(() => {
    if (!deckReady) return;
    logger.debug("dashboard", "deck shelf committed", { ms: elapsedMs() });
  }, [deckReady]);

  useLayoutEffect(() => {
    if (!moviesReady) return;
    logger.debug("dashboard", "movies shelf committed", { ms: elapsedMs() });
  }, [moviesReady]);

  useLayoutEffect(() => {
    if (!showsReady) return;
    logger.debug("dashboard", "shows shelf committed", { ms: elapsedMs() });
    logger.debug("dashboard", "all shelves committed", { ms: elapsedMs() });
  }, [showsReady]);

  const { server } = useAuth();
  const { preferences } = usePreferences();
  useScrollRestoration();
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  const { filterByRating } = useParentalControls();
  const dashData = useDashboard();
  const { loading, errors, refresh } = dashData;

  // A row is paintable only after BOTH its data and staged shelf are ready.
  const paintedRows = useRef(new Set<string>());
  useEffect(() => {
    const frames: number[] = [];
    for (const [row, ready] of [["deck", deckReady], ["movies", moviesReady], ["shows", showsReady]] as const) {
      if (!ready || loading[row] || paintedRows.current.has(row)) continue;
      frames.push(requestAnimationFrame(() => {
        frames.push(requestAnimationFrame(() => {
          paintedRows.current.add(row);
          logger.info("dashboard", "row first paint opportunity", {
            row, ms: Math.round(performance.now() - (mountStartRef.current ?? performance.now())),
          });
        }));
      }));
    }
    return () => frames.forEach(cancelAnimationFrame);
  }, [deckReady, moviesReady, showsReady, loading]);

  // Apply parental controls to dashboard data
  const onDeck = useMemo(
    () => filterByRating(dashData.onDeck as (PlexMediaItem & { contentRating?: string })[]),
    [dashData.onDeck, filterByRating],
  );
  const recentMovies = useMemo(
    () => filterByRating(dashData.recentMovies as (PlexMediaItem & { contentRating?: string })[]),
    [dashData.recentMovies, filterByRating],
  );
  const recentShows = useMemo(
    () => filterByRating(dashData.recentShows as (GroupedRecentItem & { contentRating?: string })[]),
    [dashData.recentShows, filterByRating],
  );
  // Home follows the window size above 1920x1080 (BAD-839): posters, hero
  // text and spacing grow by one factor instead of jumping at a breakpoint.
  const homeScale = useHomeScale();
  const posterWidth = homePosterWidth(preferences.appearance.posterSize, homeScale);
  const sections = preferences.appearance.dashboardSections;
  const navigate = useNavigate();
  const { play } = usePlayerSession();
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);
  const [expanderClosing, setExpanderClosing] = useState(false);
  const { openContextMenu, editItem, overlays: menuOverlays } = useMediaContextMenu({
    onRefresh: refresh,
  });
  const { getPlayHandler, playOverlay } = usePlayAction();
  // Hover-intent prefetch (prexu-0szx.15): every shelf card's onClick
  // routes to /item/<its own ratingKey>, so the card-supplied key warms
  // exactly the detail bundle the click will render.
  const prefetchDetail = useDetailPrefetch();

  // Stable per-ratingKey onClick/onContextMenu handlers (prexu-0szx.13) —
  // these shelves render ~80 PosterCards total and are NOT virtualized, so
  // an inline `onClick={() => navigate(...)}` per item (a fresh closure
  // every render) defeated PosterCard's memo() on every Dashboard
  // re-render. One cache per shelf keeps ratingKeys from different shelves
  // from sharing a namespace.
  const stableDeckNavigate = useStableItemCallback<PlexMediaItem, () => void>();
  const stableDeckContextMenu = useStableItemCallback<
    PlexMediaItem,
    (e: React.MouseEvent) => void
  >();
  const stableMovieNavigate = useStableItemCallback<PlexMediaItem, () => void>();
  const stableMovieContextMenu = useStableItemCallback<
    PlexMediaItem,
    (e: React.MouseEvent) => void
  >();
  const stableShowNavigate = useStableItemCallback<GroupedRecentItem, () => void>();
  const stableShowContextMenu = useStableItemCallback<
    GroupedRecentItem,
    (e: React.MouseEvent) => void
  >();

  const stableDeckEdit = useStableItemCallback<PlexMediaItem, () => void>();
  const stableMovieEdit = useStableItemCallback<PlexMediaItem, () => void>();
  const stableShowEdit = useStableItemCallback<GroupedRecentItem, () => void>();

  // Map ratingKey → PlexMediaItem for hero slide play handler
  const heroItemMap = useMemo(() => {
    const map = new Map<string, PlexMediaItem>();
    for (const item of onDeck) map.set(item.ratingKey, item);
    for (const movie of recentMovies) map.set(movie.ratingKey, movie);
    return map;
  }, [onDeck, recentMovies]);

  const handleHeroPlay = useCallback(
    (ratingKey: string, e: React.MouseEvent) => {
      const item = heroItemMap.get(ratingKey);
      if (item) {
        const handler = getPlayHandler(item);
        if (handler) {
          handler(e);
        } else {
          play(ratingKey);
        }
      } else {
        play(ratingKey);
      }
    },
    [heroItemMap, getPlayHandler, play],
  );

  // Dismissed recommendations
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(new Set());
  const dismissedInitRef = useRef(false);

  useEffect(() => {
    if (dismissedInitRef.current) return;
    dismissedInitRef.current = true;
    getDismissedRecommendations().then((keys) => {
      if (keys.length > 0) setDismissedKeys(new Set(keys));
    });
  }, []);

  const handleDismissRecommendation = useCallback((ratingKey: string) => {
    setDismissedKeys((prev) => {
      const next = new Set(prev);
      next.add(ratingKey);
      saveDismissedRecommendations([...next]);
      return next;
    });
  }, []);

  // Pull-to-refresh (mobile only)
  //
  // pullDistanceRef drives the visual indicator via direct DOM style writes
  // instead of state, eliminating a re-render storm on every touchmove frame
  // (prexu-bgz.16). isRefreshing remains state because it gates a visible
  // loading spinner that React needs to mount/unmount.
  const containerRef = useRef<HTMLDivElement>(null);
  const pullIndicatorRef = useRef<HTMLDivElement>(null);
  const pullSpinnerRef = useRef<HTMLDivElement>(null);
  const pullDistanceRef = useRef(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const touchStartY = useRef(0);
  const isPulling = useRef(false);

  /** Apply pullDistance to the indicator DOM node directly (no state update). */
  const applyPullIndicatorStyle = (dist: number) => {
    const indicator = pullIndicatorRef.current;
    if (!indicator) return;
    if (dist > 0) {
      indicator.style.display = "flex";
      indicator.style.padding = `${dist * 0.3}px 0`;
      const spinner = pullSpinnerRef.current;
      if (spinner) {
        spinner.style.opacity = String(dist > 50 ? 1 : dist / 50);
        spinner.style.transform = `rotate(${dist * 4}deg)`;
      }
    } else {
      indicator.style.display = "none";
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!mobile || isRefreshing) return;
    const touch = e.touches[0];
    if (touch && containerRef.current && containerRef.current.scrollTop <= 0) {
      touchStartY.current = touch.clientY;
      isPulling.current = true;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isPulling.current) return;
    const touch = e.touches[0];
    if (!touch) return;
    const delta = touch.clientY - touchStartY.current;
    if (delta > 0) {
      pullDistanceRef.current = Math.min(delta * 0.5, 80);
      applyPullIndicatorStyle(pullDistanceRef.current);
    }
  };

  const handleTouchEnd = () => {
    if (!isPulling.current) return;
    isPulling.current = false;
    const dist = pullDistanceRef.current;
    pullDistanceRef.current = 0;
    applyPullIndicatorStyle(0);
    if (dist > 50) {
      setIsRefreshing(true);
      refresh();
      setTimeout(() => {
        setIsRefreshing(false);
      }, 1000);
    }
  };

  // Reset expansion when data changes (e.g., server switch)
  useEffect(() => {
    setExpandedGroupKey(null);
  }, [recentShows]);

  const expandedGroup =
    expandedGroupKey
      ? recentShows.find(
          (g) => g.groupKey === expandedGroupKey && g.kind === "show-group"
        ) ?? null
      : null;

  // Hero art at display size, not a fixed 1920x1080 (BAD-677).
  const backdropW = useBackdropWidth();

  if (!server) return null;

  const posterUrl = (thumb: string) =>
    getImageUrl(server.uri, server.accessToken, thumb, 300, 450);
  const posterPlaceholder = (thumb: string) =>
    getPlaceholderUrl(server.uri, server.accessToken, thumb);
  const posterSrcSet = (thumb: string) =>
    getImageSrcSet(server.uri, server.accessToken, thumb, 300);

  const backdropUrl = (art: string) =>
    getImageUrl(server.uri, server.accessToken, art, backdropW, backdropHeightFor(backdropW));

  // Build hero slides: Continue Watching items + top-rated unwatched movies.
  // Memoised so the filter+sort does not re-run on every render (prexu-bgz.16).
  const heroSlides = useMemo<HeroSlide[]>(() => {
    const slides: HeroSlide[] = [];

    // Continue watching (first 5 — prefer backdrop art, fall back to poster thumb)
    for (const item of onDeck) {
      if (slides.length >= 5) break;
      const isEpisode = item.type === "episode";
      const ep = isEpisode ? (item as PlexEpisode) : null;
      const art = ep?.grandparentArt || item.art || ep?.grandparentThumb || item.thumb;
      if (!art) continue;
      slides.push({
        ratingKey: item.ratingKey,
        title: ep?.grandparentTitle || item.title,
        subtitle: ep
          ? `S${String(ep.parentIndex).padStart(2, "0")}E${String(ep.index).padStart(2, "0")} · ${ep.title}`
          : getSubtitle(item),
        backdropUrl: backdropUrl(art),
        summary: item.summary,
        progress: getProgress(item),
        rating: item.rating,
        category: "Continue Watching",
      });
    }

    // Top-rated unwatched movies (fill up to 10 total)
    const unwatchedMovies = recentMovies
      .filter((m) => !isWatched(m) && (m.art || m.thumb) && !dismissedKeys.has(m.ratingKey))
      .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
    for (const movie of unwatchedMovies) {
      if (slides.length >= 10) break;
      slides.push({
        ratingKey: movie.ratingKey,
        title: movie.title,
        subtitle: movie.year ? String(movie.year) : undefined,
        backdropUrl: backdropUrl((movie.art || movie.thumb)!),
        summary: movie.summary,
        rating: movie.rating,
        category: "Recommended for You",
      });
    }

    return slides;
  }, [onDeck, recentMovies, dismissedKeys, backdropW]);

  /** Build onDeck-specific extra items (Remove from Continue Watching). */
  const onDeckExtras = (item: PlexMediaItem) => {
    if (!server) return [];
    const hasView = (item as { viewCount?: number }).viewCount;
    if (hasView) return [];
    return [
      {
        label: "Remove from Continue Watching",
        onClick: async () => {
          await markAsWatched(server.uri, server.accessToken, item.ratingKey);
          refresh();
        },
      },
    ];
  };

  const anyLoading = loading.movies || loading.shows || loading.deck;
  const hasContent =
    (sections.continueWatching && onDeck.length > 0) ||
    (sections.recentMovies && recentMovies.length > 0) ||
    (sections.recentShows && recentShows.length > 0);

  return (
    <div
      ref={containerRef}
      style={{
        ...styles.container,
        ...(mobile ? { padding: "1rem" } : {}),
        ...(homeScale > 1 ? { "--home-scale": String(homeScale) } : {}),
      }}
      data-home-scaled={homeScale > 1 ? "" : undefined}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Pull-to-refresh indicator (mobile) — driven via ref to avoid re-renders */}
      {mobile && (
        <div
          ref={pullIndicatorRef}
          style={{
            display: "none",
            justifyContent: "center",
            transition: "padding 0.2s ease",
          }}
        >
          <div
            ref={pullSpinnerRef}
            className="loading-spinner"
          />
        </div>
      )}
      {mobile && isRefreshing && (
        <div style={{ display: "flex", justifyContent: "center", padding: "0.5rem 0" }}>
          <div className="loading-spinner" />
        </div>
      )}

      {/* Hero slideshow — render as soon as we have any slides */}
      {heroSlides.length > 0 && (
        // Full-bleed: cancel the page padding so the art runs edge to edge
        // under the floating search/back pills (Cinema home, BAD-663).
        <div style={mobile ? styles.heroBleedMobile : styles.heroBleed}>
          <HeroSlideshow slides={heroSlides} onDismiss={handleDismissRecommendation} onPlay={handleHeroPlay} />
        </div>
      )}

      {/* Continue Watching */}
      {sections.continueWatching && (
        !deckReady || (loading.deck && onDeck.length === 0) ? (
          <section style={styles.section}>
            <h3 style={styles.sectionTitle}>Continue Watching</h3>
            <div style={styles.skeletonRow}>
              {Array.from({ length: 8 }).map((_, i) => (
                <SkeletonCard key={i} index={i} />
              ))}
            </div>
          </section>
        ) : errors.deck && onDeck.length === 0 ? (
          <SectionError
            title="Continue Watching"
            message={errors.deck}
            onRetry={() => refresh("deck")}
          />
        ) : (
          onDeck.length > 0 && (
            <HorizontalRow title="Continue Watching" meta={onDeck.length}>
              {onDeck.map((item, index) => {
                const isEpisode = item.type === "episode";
                const ep = isEpisode ? (item as PlexEpisode) : null;
                // Portrait show/movie poster like the other Home rows
                // (BAD-717), not the episode still.
                const poster = getContinueWatchingPoster(item);
                return (
                  <PosterCard
                    key={item.ratingKey}
                    index={index}
                    ratingKey={item.ratingKey}
                    imageUrl={posterUrl(poster)}
                    placeholderUrl={posterPlaceholder(poster)}
                    srcSet={posterSrcSet(poster)}
                    title={ep?.grandparentTitle || item.title}
                    subtitle={getMediaSubtitle(item)}
                    caption={getTimeLeftLabel(item)}
                    progress={getProgress(item)}
                    width={posterWidth}
                    onClick={stableDeckNavigate(item.ratingKey, item, (it) =>
                      navigate(`/item/${it.ratingKey}`),
                    )}
                    onHoverIntent={prefetchDetail}
                    onPlay={getPlayHandler(item)}
                    mediaBadges={getItemMediaBadges(item)}
                    showMoreButton
                    watchlistGuid={watchlistGuid(item)}
                    onEdit={editItem && stableDeckEdit(item.ratingKey, item, (it) =>
                      editItem(it.ratingKey, it.title),
                    )}
                    onContextMenu={stableDeckContextMenu(item.ratingKey, item, (it, e) =>
                      openContextMenu(e, it, onDeckExtras(it)),
                    )}
                    onMoreClick={stableDeckContextMenu(item.ratingKey, item, (it, e) =>
                      openContextMenu(e, it, onDeckExtras(it)),
                    )}
                  />
                );
              })}
            </HorizontalRow>
          )
        )
      )}

      {/* Recently Added in Movies */}
      {sections.recentMovies && (
        !moviesReady || (loading.movies && recentMovies.length === 0) ? (
          <section style={styles.section}>
            <h3 style={styles.sectionTitle}>Recently Added in Movies</h3>
            <div style={styles.skeletonRow}>
              {Array.from({ length: 8 }).map((_, i) => (
                <SkeletonCard key={i} index={i} />
              ))}
            </div>
          </section>
        ) : errors.movies && recentMovies.length === 0 ? (
          <SectionError
            title="Recently Added in Movies"
            message={errors.movies}
            onRetry={() => refresh("movies")}
          />
        ) : (
          recentMovies.length > 0 && (
            <HorizontalRow title="Recently Added in Movies">
              {recentMovies.map((item, index) => (
                <PosterCard
                  key={item.ratingKey}
                  index={index}
                  ratingKey={item.ratingKey}
                  imageUrl={posterUrl(item.thumb)}
                  placeholderUrl={posterPlaceholder(item.thumb)}
                  srcSet={posterSrcSet(item.thumb)}
                  title={item.title}
                  subtitle={getSubtitle(item)}
                  width={posterWidth}
                  watched={isWatched(item)}
                  onClick={stableMovieNavigate(item.ratingKey, item, (it) =>
                    navigate(`/item/${it.ratingKey}`),
                  )}
                  onHoverIntent={prefetchDetail}
                  onPlay={getPlayHandler(item)}
                  mediaBadges={getItemMediaBadges(item)}
                  showMoreButton
                  watchlistGuid={watchlistGuid(item)}
                  onEdit={editItem && stableMovieEdit(item.ratingKey, item, (it) =>
                    editItem(it.ratingKey, it.title),
                  )}
                  onContextMenu={stableMovieContextMenu(item.ratingKey, item, (it, e) =>
                    openContextMenu(e, it),
                  )}
                  onMoreClick={stableMovieContextMenu(item.ratingKey, item, (it, e) =>
                    openContextMenu(e, it),
                  )}
                />
              ))}
            </HorizontalRow>
          )
        )
      )}

      {/* Recently Added in TV Shows */}
      {sections.recentShows && (
        !showsReady || (loading.shows && recentShows.length === 0) ? (
          <section style={styles.section}>
            <h3 style={styles.sectionTitle}>Recently Added in TV Shows</h3>
            <div style={styles.skeletonRow}>
              {Array.from({ length: 8 }).map((_, i) => (
                <SkeletonCard key={i} index={i} />
              ))}
            </div>
          </section>
        ) : errors.shows && recentShows.length === 0 ? (
          <SectionError
            title="Recently Added in TV Shows"
            message={errors.shows}
            onRetry={() => refresh("shows")}
          />
        ) : (
          recentShows.length > 0 && (
          <HorizontalRow title="Recently Added in TV Shows">
            {recentShows.map((group, index) => {
              const isShowGroup = group.kind === "show-group";
              const isActive = expandedGroupKey === group.groupKey;

              return (
                <div
                  key={group.groupKey}
                  style={isActive ? styles.activeCardWrapper : undefined}
                >
                  <PosterCard
                    index={index}
                    ratingKey={group.groupKey}
                    imageUrl={posterUrl(group.thumb)}
                    placeholderUrl={posterPlaceholder(group.thumb)}
                    srcSet={posterSrcSet(group.thumb)}
                    title={group.title}
                    subtitle={getGroupSubtitle(group)}
                    width={posterWidth}
                    badge={
                      group.episodeCount > 1
                        ? `+${group.episodeCount}`
                        : "NEW"
                    }
                    onClick={stableShowNavigate(group.groupKey, group, (g) =>
                      navigate(`/item/${g.groupKey}`),
                    )}
                    onHoverIntent={prefetchDetail}
                    onExpand={
                      isShowGroup
                        ? () => {
                            if (isActive) {
                              setExpanderClosing(true);
                              setTimeout(() => {
                                setExpandedGroupKey(null);
                                setExpanderClosing(false);
                              }, 250);
                            } else {
                              setExpandedGroupKey(group.groupKey);
                            }
                          }
                        : undefined
                    }
                    isExpanded={isActive}

                    showMoreButton
                    watchlistGuid={watchlistGuid(group.representativeItem)}
                    onEdit={editItem && stableShowEdit(group.groupKey, group, (g) =>
                      editItem(g.groupKey, g.title),
                    )}
                    onContextMenu={stableShowContextMenu(group.groupKey, group, (g, e) =>
                      openContextMenu(e, g.representativeItem),
                    )}
                    onMoreClick={stableShowContextMenu(group.groupKey, group, (g, e) =>
                      openContextMenu(e, g.representativeItem),
                    )}
                  />
                </div>
              );
            })}
          </HorizontalRow>
          )
        )
      )}

      {/* Episode expansion panel */}
      {expandedGroup && server && (
        <EpisodeExpander
          group={expandedGroup}
          serverUri={server.uri}
          serverToken={server.accessToken}
          closing={expanderClosing}
          onClose={() => {
            setExpanderClosing(true);
            setTimeout(() => {
              setExpandedGroupKey(null);
              setExpanderClosing(false);
            }, 250);
          }}
          onPlayEpisode={(ratingKey) => play(ratingKey)}
          onViewShow={(groupKey) => navigate(`/item/${groupKey}`)}
          onViewEpisode={(ratingKey) => navigate(`/item/${ratingKey}`)}
        />
      )}

      {/* Empty state — only show after all sections have settled */}
      {!anyLoading && !hasContent && (
        <EmptyState
          icon={
            <svg width={48} height={48} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
              <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
              <polyline points="9 22 9 12 15 12 15 22" />
            </svg>
          }
          title="No recent activity"
          subtitle="Add some media to your Plex libraries to see it here."
        />
      )}

      {menuOverlays}
      {playOverlay}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    padding: "var(--space-5) var(--page-gutter)",
  },
  heroBleed: {
    margin: "calc(-1 * var(--space-5)) calc(-1 * var(--page-gutter)) 0",
  },
  heroBleedMobile: {
    margin: "-1rem -1rem 0",
  },
  section: {
    marginBottom: "var(--space-6)",
  },
  sectionTitle: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-subsection)",
    fontWeight: 700,
    marginBottom: "0.75rem",
  },
  skeletonRow: {
    display: "flex",
    gap: "0.75rem",
    overflow: "hidden",
  },
  activeCardWrapper: {
    flexShrink: 0,
  },
};

export default Dashboard;

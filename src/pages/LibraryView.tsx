import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useParams, useNavigate, useSearchParams, useNavigationType } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { useLibraryGridMinWidth } from "../hooks/usePosterSize";
import { useDetailPrefetch } from "../hooks/useDetailPrefetch";
import { usePaginatedLibrary } from "../hooks/usePaginatedLibrary";
import { useLibrary } from "../hooks/useLibrary";
import { useFilterOptions } from "../hooks/useFilterOptions";
import { useConstrainedFilterOptions } from "../hooks/useConstrainedFilterOptions";
import { useMediaContextMenu } from "../hooks/useMediaContextMenu";
import { usePlayAction } from "../hooks/usePlayAction";
import { useStableItemCallback } from "../hooks/useStableItemCallback";
import { useSectionCollections } from "../hooks/useCollections";
import { useBreakpoint, isMobile } from "../hooks/useBreakpoint";
import { usePreferences } from "../hooks/usePreferences";
import { useParentalControls } from "../hooks/useParentalControls";
import { useScrollRestoration, type ScrollAnchorAdapter } from "../hooks/useScrollRestoration";
import { getImageUrl, getImageSrcSet } from "../services/plex-library";
import VirtualizedLibraryGrid from "../components/VirtualizedLibraryGrid";
import { watchlistGuid } from "../services/plex-watchlist";
import type { LibraryGridHandle } from "../components/VirtualizedLibraryGrid";
import FilterBar from "../components/FilterBar";
import PosterCard from "../components/PosterCard";
import SkeletonCard from "../components/SkeletonCard";
import ShowExpansionPanel from "../components/ShowExpansionPanel";
import AlphaJumpBar, { ALPHA_JUMP_GUTTER } from "../components/AlphaJumpBar";
import SegmentedControl from "../components/SegmentedControl";
import EmptyState from "../components/EmptyState";
import ErrorState from "../components/ErrorState";
import {
  getMediaSubtitle,
  isWatched,
  getUnwatchedCount,
} from "../utils/media-helpers";
import type { PlexMediaItem, PlexCollection, LibraryFilters } from "../types/library";
import { getItemMediaBadges } from "../utils/media-badges";
import { STORAGE_KEYS } from "../services/storage/backends";
import {
  getLibrarySortBucket,
  findFirstIndexForLetter,
} from "../utils/library-sort";
import { useFirstCharacter, computeLetterOffsets } from "../hooks/useFirstCharacter";
import { logger } from "../services/logger";

const LIBRARY_POSTER_WIDTH = 190;

interface PersistedLibraryState {
  sort?: string;
  genre?: string;
  /** @deprecated legacy single-year filter — migrated to yearMin/yearMax on read */
  year?: string;
  yearMin?: string;
  yearMax?: string;
  contentRating?: string;
  resolution?: string;
  unwatched?: boolean;
}

function getPersistedFilters(sectionId: string): PersistedLibraryState | null {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEYS.LIBRARY_FILTERS}:${sectionId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function persistFilters(sectionId: string, state: PersistedLibraryState): void {
  const hasValues = state.sort || state.genre || state.yearMin || state.yearMax || state.contentRating || state.resolution || state.unwatched;
  if (hasValues) {
    localStorage.setItem(`${STORAGE_KEYS.LIBRARY_FILTERS}:${sectionId}`, JSON.stringify(state));
  } else {
    localStorage.removeItem(`${STORAGE_KEYS.LIBRARY_FILTERS}:${sectionId}`);
  }
}

/**
 * Static placeholder for a slot that IS fetched but masked by parental
 * controls. Deliberately NOT a SkeletonCard: the shimmer animation signals
 * "loading, resolves soon", and a restricted slot never resolves — a
 * permanently-shimmering card reads as a broken grid. Mirrors SkeletonCard's
 * geometry (160×240 poster, 8px radius) so masked and loading slots occupy
 * identical space with zero layout shift, but renders as a muted, motionless
 * empty poster with a lock glyph.
 */
function RestrictedPlaceholder() {
  return (
    <div role="img" aria-label="Restricted content" style={restrictedStyles.card}>
      <div style={restrictedStyles.poster}>
        <svg
          width={28}
          height={28}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          aria-hidden="true"
        >
          <rect x={5} y={11} width={14} height={9} rx={2} />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
      </div>
    </div>
  );
}

const restrictedStyles: Record<string, React.CSSProperties> = {
  card: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    width: "100%",
    opacity: 0.45,
  },
  poster: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    aspectRatio: "2 / 3",
    borderRadius: "var(--r-card)",
    background: "var(--bg-secondary)",
    border: "1px solid var(--border)",
    color: "var(--text-secondary)",
  },
};

function LibraryView() {
  const { sectionId } = useParams<{ sectionId: string }>();

  // Route-transition timing instrumentation (prexu-5f12). React Router v7
  // wraps every navigation's state update in React.startTransition (verified
  // for Dashboard's equivalent freeze, PRs #62/#71/#75), so the OLD route
  // stays visible/interactive until THIS route's first render commits. The
  // reported bug is specific to POP (browser back button) from a detail
  // page: the destination URL restores the exact previous sort/filters, so
  // usePaginatedLibrary's cache-hit branch fires on the very first pass,
  // whereas a PUSH (e.g. the sidebar library link) starts without those URL
  // params and only matches the cache after a real fetch — which
  // incidentally forces a paint in between. These markers are tagged with
  // the navigation action so a hardware run can show which path is slow and
  // by how much; left in shipped code since that's how the fix gets
  // verified against real timing rather than just this diagnosis.
  const navigationType = useNavigationType();
  const mountStartRef = useRef<number | null>(null);
  if (mountStartRef.current === null) {
    mountStartRef.current = performance.now();
    logger.debug("library", "route entry start", { action: navigationType, sectionId });
  }
  const elapsedMs = () =>
    Math.round(performance.now() - (mountStartRef.current ?? performance.now()));

  useLayoutEffect(() => {
    logger.debug("library", "first commit", { action: navigationType, ms: elapsedMs() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { server } = useAuth();
  const { sections } = useLibrary();
  const navigate = useNavigate();
  const prefetchDetail = useDetailPrefetch();
  const [searchParams, setSearchParams] = useSearchParams();
  const section = sections.find((s) => s.key === sectionId);

  // Restore persisted filters into URL when entering a section (when URL has no filter params)
  const restoredSectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (restoredSectionRef.current === sectionId || !sectionId) return;
    restoredSectionRef.current = sectionId;

    // If URL already has filter/sort params, don't override — user navigated with explicit params
    const hasUrlFilters = searchParams.has("genre") || searchParams.has("year") ||
      searchParams.has("yearMin") || searchParams.has("yearMax") ||
      searchParams.has("contentRating") || searchParams.has("resolution") ||
      searchParams.has("unwatched") || searchParams.has("sort");
    if (hasUrlFilters) return;

    const persisted = getPersistedFilters(sectionId);
    if (!persisted) return;

    const updates: Record<string, string> = {};
    if (persisted.sort && persisted.sort !== "titleSort:asc") updates.sort = persisted.sort;
    if (persisted.genre) updates.genre = persisted.genre;
    // Migrate a legacy single-year persisted filter (pre-range) to the new
    // yearMin/yearMax fields — an old exact-year selection becomes a
    // single-year range.
    const persistedYearMin = persisted.yearMin ?? persisted.year;
    const persistedYearMax = persisted.yearMax ?? persisted.year;
    if (persistedYearMin) updates.yearMin = persistedYearMin;
    if (persistedYearMax) updates.yearMax = persistedYearMax;
    if (persisted.contentRating) updates.contentRating = persisted.contentRating;
    if (persisted.resolution) updates.resolution = persisted.resolution;
    if (persisted.unwatched) updates.unwatched = "1";

    if (Object.keys(updates).length > 0) {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(updates)) {
          next.set(key, value);
        }
        return next;
      }, { replace: true });
    }
  }, [sectionId, searchParams, setSearchParams]);

  // Initialize sort & filters from URL params
  const sort = searchParams.get("sort") || "titleSort:asc";
  const filters = useMemo<LibraryFilters>(() => {
    const f: LibraryFilters = {};
    const genre = searchParams.get("genre");
    // Legacy single-year param (pre-range) — a bookmarked/shared URL from
    // before ranges existed. Migrated to an exact yearMin===yearMax range
    // unless the URL already carries the new yearMin/yearMax params.
    const legacyYear = searchParams.get("year");
    const yearMin = searchParams.get("yearMin") ?? legacyYear;
    const yearMax = searchParams.get("yearMax") ?? legacyYear;
    const contentRating = searchParams.get("contentRating");
    const resolution = searchParams.get("resolution");
    const unwatched = searchParams.get("unwatched");
    if (genre) f.genre = genre;
    if (yearMin) f.yearMin = yearMin;
    if (yearMax) f.yearMax = yearMax;
    if (contentRating) f.contentRating = contentRating;
    if (resolution) f.resolution = resolution;
    if (unwatched === "1") f.unwatched = true;
    if (section) f.sectionType = section.type as LibraryFilters["sectionType"];
    return f;
  }, [searchParams, section]);

  // Declared early so it can be referenced by both shouldLoadAll and useFirstCharIndex
  // (both of which must be computed before usePaginatedLibrary is called).
  const hasActiveFilters =
    !!filters.genre || !!filters.yearMin || !!filters.yearMax || !!filters.contentRating || !!filters.resolution || !!filters.unwatched;

  // Whether alpha-jump bar is applicable for the current sort
  const isAlphaSortable =
    (section?.type === "movie" || section?.type === "show") &&
    sort.startsWith("titleSort:");

  // Fetch the per-letter bucket index from Plex when on a titleSort view.
  // This replaces the previous strategy of loading all items just to build
  // the AlphaJumpBar letter set.
  const {
    letters: firstCharLetters,
    buckets: firstCharBuckets,
    error: firstCharError,
  } = useFirstCharacter(sectionId, isAlphaSortable);

  // Whether the firstCharacter index is available and usable.
  // Falls back to old behaviour (load all) when the endpoint fails or
  // when any filter is active (offsets from the raw index won't match a
  // filtered result set).
  const useFirstCharIndex =
    isAlphaSortable && !firstCharError && !hasActiveFilters;

  // Force-load every item whenever any filter is active, regardless of sort.
  // Originally this only applied on alpha-sortable (titleSort) views — but
  // client-side cross-filtered facets (prexu-hb1p) need the full filtered
  // result set in memory to derive "which years/ratings/resolutions actually
  // occur" for the OTHER dropdowns, and that only works if loadAll ran. Any
  // active filter already pays this same loadAll cost on titleSort views, so
  // extending it to every sort is the same cost class, just applied more
  // broadly.
  const shouldLoadAll = hasActiveFilters;

  const { items, isLoading, isStale, totalSize, error, isFillComplete, ensureRange, retry, updateItem } =
    usePaginatedLibrary(sectionId, sort, filters, {
      loadAll: shouldLoadAll,
      type: section?.type === "show" ? 2 : section?.type === "movie" ? 1 : undefined,
    });

  // Logged once, the first time the sparse item store actually gets
  // populated (from usePaginatedLibrary's deferred cache-hit apply, or the
  // first chunk fetch resolving) — the moment the grid has real geometry
  // (totalSize) to work with, ahead of scroll restoration's own jump and any
  // range-driven fill for the landing rows (prexu-5f12).
  const sparseStoreLoggedRef = useRef(false);
  useEffect(() => {
    if (sparseStoreLoggedRef.current || totalSize <= 0) return;
    sparseStoreLoggedRef.current = true;
    logger.debug("library", "sparse store ready", {
      action: navigationType,
      ms: elapsedMs(),
      totalSize,
      populated: items.filter((item) => item !== undefined).length,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalSize, items, navigationType]);

  const {
    genres: serverGenres,
    years: serverYears,
    contentRatings: serverContentRatings,
    resolutions: serverResolutions,
    isLoading: filtersLoading,
  } = useFilterOptions(sectionId);

  // Section-wide server options are memoized as a single object so
  // useConstrainedFilterOptions gets a stable reference when nothing about
  // them has actually changed (they're re-derived from four separate
  // useState values on every useFilterOptions render).
  const serverFilterOptions = useMemo(
    () => ({
      genres: serverGenres,
      years: serverYears,
      contentRatings: serverContentRatings,
      resolutions: serverResolutions,
    }),
    [serverGenres, serverYears, serverContentRatings, serverResolutions],
  );

  // Client-side cross-filtered ("faceted") dropdown options (prexu-hb1p) —
  // see useConstrainedFilterOptions for the full contract. Falls back to
  // serverFilterOptions untouched whenever no filter is active or the
  // background fill hasn't finished yet.
  const { genres, years, contentRatings, resolutions } = useConstrainedFilterOptions({
    serverOptions: serverFilterOptions,
    items,
    hasActiveFilters,
    isFillComplete,
    filters,
  });
  const { restrictionsEnabled, isItemAllowed } = useParentalControls();
  const { openContextMenu, editItem, overlays: menuOverlays } = useMediaContextMenu({
    onEdited: updateItem,
  });
  const { getPlayHandler, playOverlay } = usePlayAction();
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const gridApiRef = useRef<LibraryGridHandle>(null);

  // Clear expanded state when switching sections
  useEffect(() => {
    setExpandedKey(null);
  }, [sectionId]);

  // Apply parental controls client-side filtering. `items` is a sparse-by-
  // index store spanning the whole section (prexu-6qi5.1) — masking a
  // disallowed item to `undefined` (instead of the shared `filterByRating`'s
  // `.filter()`, which REMOVES entries) preserves index alignment with the
  // grid's fixed geometry. A masked item renders as a placeholder card
  // rather than disappearing, which also avoids the section's displayed
  // totalSize (server-derived) drifting from what's actually shown.
  const filteredItems = useMemo(() => {
    if (!restrictionsEnabled) return items;
    return items.map((item) => (item && isItemAllowed(item.contentRating) ? item : undefined));
  }, [items, restrictionsEnabled, isItemAllowed]);

  // --- Collections view state ---
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  const { preferences } = usePreferences();
  const minCollectionSize = preferences.appearance.minCollectionSize;
  // onRestore fires the moment the remembered scroll offset is actually
  // applied — the last leg of the POP-path timeline (prexu-5f12): route
  // entry -> first commit -> sparse store ready -> scroll restoration
  // applied -> (if the alpha jump bar is subsequently used) scroll
  // convergence settled, logged separately in VirtualizedLibraryGrid.
  // Back restores by item anchor, not pixel offset (BAD-638): the grid's
  // unmeasured rows use estimated heights, so a saved pixel value lands rows
  // away from the item that was actually at the top of the viewport.
  const itemsRef = useRef(filteredItems);
  itemsRef.current = filteredItems;
  const scrollAnchor = useMemo<ScrollAnchorAdapter>(
    () => ({
      capture: () => {
        const top = gridApiRef.current?.getTopAnchor();
        if (!top) return null;
        return {
          index: top.index,
          offset: top.offset,
          key: itemsRef.current[top.index]?.ratingKey,
        };
      },
      restore: (anchor) =>
        gridApiRef.current?.restoreAnchor(anchor.index, anchor.offset ?? 0) ?? false,
    }),
    [],
  );
  useScrollRestoration({
    anchor: scrollAnchor,
    onRestore: ({ restoredTo, anchor }) => {
      logger.debug("library", "scroll restoration applied", {
        action: navigationType,
        ms: elapsedMs(),
        restoredTo,
        anchorKey: anchor?.key,
      });
    },
  });
  const showViewToggle = section?.type === "movie";
  const viewMode = searchParams.get("view") === "collections" ? "collections" : "library";
  const {
    collections: sectionCollections,
    watchedMap: collectionWatchedMap,
    isLoading: collectionsLoading,
    error: collectionsError,
    retry: collectionsRetry,
  } = useSectionCollections(showViewToggle ? sectionId : undefined);

  const [collectionSearch, setCollectionSearch] = useState("");
  const [collectionSort, setCollectionSort] = useState<
    "alpha-asc" | "alpha-desc" | "items-desc" | "items-asc"
  >("alpha-asc");
  const [collectionsUnwatchedOnly, setCollectionsUnwatchedOnly] = useState(false);

  const filteredCollections = useMemo(() => {
    let list = sectionCollections.filter((c) => (c.childCount ?? 0) >= minCollectionSize);
    if (collectionSearch) {
      const q = collectionSearch.toLowerCase();
      list = list.filter((c) => c.title.toLowerCase().includes(q));
    }
    if (collectionsUnwatchedOnly) {
      list = list.filter((c) => {
        // Hide collections where all items are watched
        const fullyWatched = collectionWatchedMap[c.ratingKey];
        return fullyWatched !== true;
      });
    }
    const sorted = [...list];
    switch (collectionSort) {
      case "alpha-asc":
        sorted.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case "alpha-desc":
        sorted.sort((a, b) => b.title.localeCompare(a.title));
        break;
      case "items-desc":
        sorted.sort((a, b) => (b.childCount ?? 0) - (a.childCount ?? 0));
        break;
      case "items-asc":
        sorted.sort((a, b) => (a.childCount ?? 0) - (b.childCount ?? 0));
        break;
    }
    return sorted;
  }, [sectionCollections, collectionSearch, collectionSort, collectionsUnwatchedOnly, collectionWatchedMap, minCollectionSize]);

  // Compute available first-letters for the alpha jump bar.
  //
  // When the firstCharacter index is available (default sort, no filters),
  // use it directly — no items need to be loaded for this.
  // When filters are active (shouldLoadAll path) or the endpoint failed,
  // fall back to scanning the loaded items as before.
  const availableLetters = useMemo(() => {
    if (useFirstCharIndex && firstCharLetters.size > 0) {
      return firstCharLetters;
    }
    // Fallback: derive from whatever items are currently loaded. `filteredItems`
    // is a sparse-by-index store (prexu-6qi5.1) — this best-effort scan (used
    // only when filters are active or the firstCharacter endpoint failed,
    // tracked for a proper fix in prexu-6qi5.2) already only ever "saw"
    // whatever had loaded so far; it just needs to skip unfetched slots now
    // instead of assuming every index holds an item.
    const letters = new Set<string>();
    for (const item of filteredItems) {
      if (!item) continue;
      letters.add(getLibrarySortBucket(item));
    }
    return letters;
  }, [useFirstCharIndex, firstCharLetters, filteredItems]);

  // Precompute letter→offset map from the firstCharacter buckets.
  // Used by the fast-path jump handler to scroll without scanning items.
  const letterOffsets = useMemo(
    () => (useFirstCharIndex ? computeLetterOffsets(firstCharBuckets) : new Map<string, number>()),
    [useFirstCharIndex, firstCharBuckets],
  );

  // Scroll the grid (virtualized or not) to the first item whose normalized
  // sort key starts with `letter`. Querying the DOM directly fails under
  // virtualization because off-screen rows aren't mounted, so we drive the
  // grid via its imperative scrollToIndex handle instead.
  //
  // Fast path: when the firstCharacter index is available, the offset for
  // each letter is derived from cumulative bucket sizes — no item scan needed
  // and no items need to be loaded.
  //
  // Fallback path: scan the loaded items array (pre-existing behaviour,
  // used when filters are active or the firstCharacter endpoint failed).
  const handleAlphaJump = useCallback(
    (letter: string) => {
      if (useFirstCharIndex && letterOffsets.size > 0) {
        const offset = letterOffsets.get(letter);
        if (offset === undefined) {
          void logger.debug("library:scrubber", "alpha jump miss (firstChar)", { letter });
          return;
        }
        void logger.debug("library:scrubber", "alpha jump (firstChar)", { letter, offset });
        gridApiRef.current?.scrollToIndex(offset);
        return;
      }

      // Fallback: linear scan of loaded items
      const index = findFirstIndexForLetter(filteredItems, letter);
      if (index < 0) {
        void logger.debug("library:scrubber", "alpha jump miss", { letter });
        return;
      }
      void logger.debug("library:scrubber", "alpha jump", {
        letter,
        index,
        title: filteredItems[index]?.title,
      });
      gridApiRef.current?.scrollToIndex(index);
    },
    [useFirstCharIndex, letterOffsets, filteredItems],
  );

  // Show alpha jump bar for movie and show libraries when sorted alphabetically.
  // When using the firstCharacter index we can show it as soon as the index
  // is ready (even before any items are loaded). When falling back to item
  // scanning we need at least one loaded item.
  const showAlphaJump =
    !isLoading &&
    isAlphaSortable &&
    (useFirstCharIndex ? firstCharLetters.size > 0 : items.length > 0);

  useEffect(() => {
    if (section) {
      document.title = viewMode === "collections"
        ? `${section.title} Collections - Prexu`
        : `${section.title} - Prexu`;
    }
  }, [section, viewMode]);

  const updateSearchParams = useCallback(
    (updates: Record<string, string | undefined>) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(updates)) {
          if (value) {
            next.set(key, value);
          } else {
            next.delete(key);
          }
        }
        return next;
      }, { replace: true });
    },
    [setSearchParams]
  );

  const handleSortChange = useCallback(
    (newSort: string) => {
      updateSearchParams({ sort: newSort === "titleSort:asc" ? undefined : newSort });
      if (sectionId) {
        const persisted = getPersistedFilters(sectionId) || {};
        persistFilters(sectionId, { ...persisted, sort: newSort });
      }
    },
    [updateSearchParams, sectionId]
  );

  const handleFiltersChange = useCallback(
    (newFilters: LibraryFilters) => {
      logger.debug("library", "filters changed", {
        sectionId,
        genre: newFilters.genre,
        yearMin: newFilters.yearMin,
        yearMax: newFilters.yearMax,
        contentRating: newFilters.contentRating,
        resolution: newFilters.resolution,
        unwatched: newFilters.unwatched,
      });
      updateSearchParams({
        genre: newFilters.genre || undefined,
        yearMin: newFilters.yearMin || undefined,
        yearMax: newFilters.yearMax || undefined,
        // Clear any legacy single-year param the moment the user touches
        // filters again — yearMin/yearMax are now the source of truth.
        year: undefined,
        contentRating: newFilters.contentRating || undefined,
        resolution: newFilters.resolution || undefined,
        unwatched: newFilters.unwatched ? "1" : undefined,
      });
      if (sectionId) {
        const persisted = getPersistedFilters(sectionId) || {};
        persistFilters(sectionId, {
          sort: persisted.sort,
          genre: newFilters.genre,
          yearMin: newFilters.yearMin,
          yearMax: newFilters.yearMax,
          contentRating: newFilters.contentRating,
          resolution: newFilters.resolution,
          unwatched: newFilters.unwatched,
        });
      }
    },
    [updateSearchParams, sectionId]
  );

  const posterUrl = useCallback(
    (thumb: string) =>
      server ? getImageUrl(server.uri, server.accessToken, thumb, LIBRARY_POSTER_WIDTH, LIBRARY_POSTER_WIDTH * 1.5) : "",
    [server],
  );

  const srcSetForPoster = useCallback(
    (thumb: string) =>
      server ? getImageSrcSet(server.uri, server.accessToken, thumb, LIBRARY_POSTER_WIDTH) : "",
    [server],
  );

  // Stabilize the per-item handlers PosterCard receives (prexu-9f4s.1).
  // Previously each `renderLibraryItem` call minted fresh inline arrows
  // (onClick/onContextMenu/onMoreClick/onExpand) — a new identity every grid
  // render — which defeated PosterCard's React.memo across the whole
  // virtualized grid. useStableItemCallback caches one handler PER ratingKey,
  // reading the freshest item + latest `run` at click time (see Dashboard.tsx
  // for the established pattern).
  const stableNavigate = useStableItemCallback<PlexMediaItem, () => void>();
  const stableContextMenu = useStableItemCallback<
    PlexMediaItem,
    (e: React.MouseEvent) => void
  >();
  const stableEdit = useStableItemCallback<PlexMediaItem, () => void>();
  const stableExpand = useStableItemCallback<PlexMediaItem, () => void>();
  const stableCollectionNavigate = useStableItemCallback<
    PlexCollection,
    () => void
  >();

  const gridMinWidth = useLibraryGridMinWidth();
  const renderLibraryItem = useCallback(
    (item: PlexMediaItem) => (
      <PosterCard
        width="fill"
        sizesHint={gridMinWidth + 24}
        animateEntrance={false}
        ratingKey={item.ratingKey}
        imageUrl={posterUrl(item.thumb)}
        srcSet={srcSetForPoster(item.thumb)}
        title={item.title}
        subtitle={getMediaSubtitle(item, { showEpisodeCount: true })}
        watched={isWatched(item)}
        unwatchedCount={getUnwatchedCount(item)}
        onClick={stableNavigate(item.ratingKey, item, (it) =>
          navigate(`/item/${it.ratingKey}`),
        )}
        onHoverIntent={prefetchDetail}
        onPlay={getPlayHandler(item)}
        mediaBadges={getItemMediaBadges(item)}
        showMoreButton
        watchlistGuid={watchlistGuid(item)}
        onEdit={editItem && stableEdit(item.ratingKey, item, (it) =>
          editItem(it.ratingKey, it.title),
        )}
        onContextMenu={stableContextMenu(item.ratingKey, item, (it, e) =>
          openContextMenu(e, it),
        )}
        onMoreClick={stableContextMenu(item.ratingKey, item, (it, e) =>
          openContextMenu(e, it),
        )}
        onExpand={
          item.type === "show"
            ? stableExpand(item.ratingKey, item, (it) =>
                setExpandedKey((prev) =>
                  prev === it.ratingKey ? null : it.ratingKey,
                ),
              )
            : undefined
        }
        isExpanded={expandedKey === item.ratingKey}
      />
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      expandedKey,
      navigate,
      openContextMenu,
      editItem,
      getPlayHandler,
      posterUrl,
      srcSetForPoster,
      prefetchDetail,
      stableNavigate,
      stableContextMenu,
      stableEdit,
      stableExpand,
      gridMinWidth,
    ],
  );

  const renderExpansion = useCallback(
    (item: PlexMediaItem) => (
      <ShowExpansionPanel
        ratingKey={item.ratingKey}
        onClose={() => setExpandedKey(null)}
        onNavigateToShow={(key) => navigate(`/item/${key}`)}
        onNavigateToSeason={(key) => navigate(`/item/${key}`)}
      />
    ),
    [navigate],
  );

  const getItemKey = useCallback((item: PlexMediaItem, _index: number) => item.ratingKey, []);

  // Collections sub-view render callback (prexu-0szx.7) — hundreds of
  // collections previously all mounted at once via a plain LibraryGrid.
  const renderCollectionCard = useCallback(
    (c: PlexCollection) => (
      <PosterCard
        ratingKey={c.ratingKey}
        imageUrl={c.thumb ? posterUrl(c.thumb) : ""}
        title={c.title}
        subtitle={`${c.childCount ?? 0} item${(c.childCount ?? 0) !== 1 ? "s" : ""}`}
        onClick={stableCollectionNavigate(c.ratingKey, c, (col) =>
          navigate(`/collection/${col.ratingKey}`),
        )}
      />
    ),
    [posterUrl, navigate, stableCollectionNavigate],
  );

  const getCollectionCardKey = useCallback((c: PlexCollection) => c.ratingKey, []);

  // Per-index placeholder for a grid slot with no renderable item
  // (prexu-6qi5.1) — replaces the old bottom-of-list "loading more" footer
  // batch. Fetching is now range-driven (see ensureRange/onRangeChange
  // below), so any slot in the section, not just the tail, can be unfetched
  // at a given moment.
  //
  // Two distinct cases share the "no item at this index" slot state, told
  // apart by consulting the RAW store (`items`, pre-parental-masking):
  //  - unfetched (raw slot is undefined): loading skeleton — resolves soon.
  //  - fetched but masked by parental controls (raw slot holds an item that
  //    filteredItems blanked): a STATIC restricted placeholder. Rendering
  //    the shimmer skeleton here would look like the grid is permanently
  //    stuck loading, since a restricted slot never resolves.
  const renderLibraryPlaceholder = useCallback(
    (index: number) =>
      items[index] !== undefined ? (
        <RestrictedPlaceholder />
      ) : (
        // Fills the cell like the PosterCard it becomes, so a skeleton row
        // is the height of the real row (the grid also pins it, BAD-668).
        <SkeletonCard width="fill" index={index} />
      ),
    [items],
  );

  if (!server) return null;

  const getLabel = (): string => {
    if (!section) return "items";
    switch (section.type) {
      case "movie":
        return "movies";
      case "show":
        return "shows";
      case "artist":
        return "artists";
      case "photo":
        return "photos";
      default:
        return "items";
    }
  };

  return (
    <div style={{
      ...styles.container,
      paddingRight: viewMode === "library" && showAlphaJump ? ALPHA_JUMP_GUTTER : "var(--page-gutter)",
    }}>
      <div style={styles.eyebrow}>Library</div>
      <div style={styles.titleRow}>
        <h2 style={styles.title}>{section?.title ?? `Library ${sectionId}`}</h2>
        {viewMode === "library" && !error && (
          <span style={{ ...styles.count, visibility: isLoading ? "hidden" : "visible" }}>
            {totalSize.toLocaleString()} {getLabel()}
          </span>
        )}
      </div>

      {/* Segmented control: Library / Collections */}
      {showViewToggle && (
        <SegmentedControl
          options={[
            { label: "Library", value: "library" },
            { label: "Collections", value: "collections" },
          ]}
          value={viewMode}
          onChange={(v) => updateSearchParams({ view: v === "library" ? undefined : v })}
          style={{ marginBottom: "1rem" }}
        />
      )}

      {/* ========= LIBRARY VIEW ========= */}
      {viewMode === "library" && (
        <>
          {error && <ErrorState message={error} onRetry={retry} />}

          {!error && (
            <>
              <FilterBar
                filters={filters}
                onFiltersChange={handleFiltersChange}
                genres={genres}
                years={years}
                contentRatings={contentRatings}
                resolutions={resolutions}
                isLoading={isLoading || filtersLoading}
                hideContentRating={restrictionsEnabled}
                currentSort={sort}
                onSortChange={handleSortChange}
              />
            </>
          )}

          {/* aria-busy + dim while a filter/sort/section change is refetching —
              the grid keeps showing the previous results (isStale) instead of
              blanking to a skeleton until the new page resolves. */}
          <div aria-busy={isStale} style={isStale ? styles.staleGrid : undefined}>
            <VirtualizedLibraryGrid
              ref={gridApiRef}
              items={filteredItems}
              itemCount={totalSize}
              rowSizeCacheKey="library-items"
              minItemWidth={gridMinWidth}
              renderItem={renderLibraryItem}
              renderPlaceholder={renderLibraryPlaceholder}
              onRangeChange={ensureRange}
              getKey={getItemKey}
              expandedKey={expandedKey}
              renderExpansion={renderExpansion}
              header={
                isLoading && totalSize === 0
                  ? Array.from({ length: 24 }).map((_, i) => <SkeletonCard key={i} width="fill" />)
                  : undefined
              }
            />
          </div>

          {showAlphaJump && (
            <AlphaJumpBar
              onJump={handleAlphaJump}
              availableLetters={availableLetters}
            />
          )}

          {!isLoading && !error && items.length === 0 && (
            <EmptyState
              icon={
                <svg width={48} height={48} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
                  <path d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4M4 7l8 4M4 7v10l8 4m0-10v10" />
                </svg>
              }
              title={hasActiveFilters ? "No items match your filters" : "No items in this library"}
              subtitle={
                hasActiveFilters
                  ? "Try adjusting or clearing your filters to see more results."
                  : "Add some media to this library section in Plex to see it here."
              }
              action={
                hasActiveFilters
                  ? { label: "Clear Filters", onClick: () => handleFiltersChange({}) }
                  : undefined
              }
            />
          )}
        </>
      )}

      {/* ========= COLLECTIONS VIEW ========= */}
      {viewMode === "collections" && (
        <>
          {collectionsError && (
            <ErrorState message={collectionsError} onRetry={collectionsRetry} />
          )}

          {!collectionsLoading && !collectionsError && (
            <div style={{ ...styles.collectionsToolbar, ...(mobile ? { flexDirection: "column" as const } : {}) }}>
              <input
                type="text"
                placeholder="Search collections..."
                value={collectionSearch}
                onChange={(e) => setCollectionSearch(e.target.value)}
                style={{ ...styles.collectionsSearchInput, ...(mobile ? { width: "100%" } : {}) }}
              />
              <div style={styles.collectionsSortGroup}>
                <label htmlFor="collection-sort" style={styles.collectionsSortLabel}>
                  Sort:
                </label>
                <select
                  id="collection-sort"
                  value={collectionSort}
                  onChange={(e) =>
                    setCollectionSort(
                      e.target.value as typeof collectionSort
                    )
                  }
                  style={styles.collectionsSortSelect}
                >
                  <option value="alpha-asc">A–Z</option>
                  <option value="alpha-desc">Z–A</option>
                  <option value="items-desc">Most Items</option>
                  <option value="items-asc">Fewest Items</option>
                </select>
              </div>
              <button
                onClick={() => setCollectionsUnwatchedOnly((v) => !v)}
                style={collectionsUnwatchedOnly ? styles.unwatchedToggleActive : styles.unwatchedToggle}
                aria-pressed={collectionsUnwatchedOnly}
                title="Show only collections with unwatched items"
              >
                Unwatched
              </button>
              <span style={styles.collectionsCount}>
                {filteredCollections.length} collection{filteredCollections.length !== 1 ? "s" : ""}
              </span>
            </div>
          )}

          <VirtualizedLibraryGrid
            items={filteredCollections}
            renderItem={renderCollectionCard}
            getKey={getCollectionCardKey}
            header={
              collectionsLoading
                ? Array.from({ length: 12 }).map((_, i) => <SkeletonCard key={i} />)
                : undefined
            }
          />

          {!collectionsLoading && !collectionsError && filteredCollections.length === 0 && (
            <EmptyState
              icon={
                <svg width={48} height={48} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
                  <rect x={3} y={3} width={7} height={7} rx={1} />
                  <rect x={14} y={3} width={7} height={7} rx={1} />
                  <rect x={3} y={14} width={7} height={7} rx={1} />
                  <rect x={14} y={14} width={7} height={7} rx={1} />
                </svg>
              }
              title={
                collectionSearch
                  ? "No collections match your search"
                  : "No collections in this library"
              }
              subtitle={
                collectionSearch
                  ? "Try a different search term."
                  : "Create collections in Plex to organize your media."
              }
              action={
                collectionSearch
                  ? { label: "Clear Search", onClick: () => setCollectionSearch("") }
                  : undefined
              }
            />
          )}
        </>
      )}

      {menuOverlays}
      {playOverlay}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    // 48 px sides at 1920 like the A mockup, narrowing on small windows.
    padding: "var(--space-5) var(--page-gutter)",
  },
  eyebrow: {
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "var(--accent-2)",
    marginBottom: "var(--space-1)",
  },
  titleRow: {
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: "var(--space-4)",
    marginBottom: "var(--space-4)",
  },
  title: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-title)",
    fontWeight: "var(--fw-display)",
    letterSpacing: "-0.02em",
    lineHeight: 1.1,
    margin: 0,
  },
  count: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
  },
  /** Dims the grid while it's showing the previous filter/sort's items during a refetch. */
  staleGrid: {
    opacity: 0.5,
    transition: "opacity 0.15s ease",
  },
  /* --- Collections toolbar --- */
  collectionsToolbar: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    marginBottom: "1rem",
    flexWrap: "wrap",
  },
  collectionsSearchInput: {
    width: "220px",
    padding: "0.4rem 0.75rem",
    borderRadius: "6px",
    border: "1px solid var(--border)",
    background: "var(--bg-secondary)",
    color: "var(--text-primary)",
    fontSize: "0.85rem",
    outline: "none",
  },
  collectionsSortGroup: {
    display: "flex",
    alignItems: "center",
    gap: "0.35rem",
  },
  collectionsSortLabel: {
    fontSize: "0.8rem",
    color: "var(--text-secondary)",
  },
  collectionsSortSelect: {
    padding: "0.4rem 0.5rem",
    borderRadius: "6px",
    border: "1px solid var(--border)",
    background: "var(--bg-secondary)",
    color: "var(--text-primary)",
    fontSize: "0.85rem",
    outline: "none",
    cursor: "pointer",
  },
  unwatchedToggle: {
    padding: "0.35rem 0.75rem",
    borderRadius: "6px",
    border: "1px solid var(--border)",
    background: "transparent",
    color: "var(--text-secondary)",
    fontSize: "0.8rem",
    cursor: "pointer",
    transition: "background 0.15s, color 0.15s, border-color 0.15s",
  },
  unwatchedToggleActive: {
    padding: "0.35rem 0.75rem",
    borderRadius: "6px",
    border: "1px solid var(--accent)",
    background: "rgb(var(--accent-rgb) / 0.12)",
    color: "var(--accent)",
    fontSize: "0.8rem",
    fontWeight: 600,
    cursor: "pointer",
    transition: "background 0.15s, color 0.15s, border-color 0.15s",
  },
  collectionsCount: {
    fontSize: "0.8rem",
    color: "var(--text-secondary)",
    marginLeft: "auto",
  },
};

export default LibraryView;

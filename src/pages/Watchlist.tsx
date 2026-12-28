/**
 * The account's Plex watchlist: movies and shows saved to watch, whether or
 * not the selected server has them. Titles it has open their normal details
 * page; the rest open the Discover page, where they can be requested.
 */

import { useCallback, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Bookmark } from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import { useMediaContextMenu } from "../hooks/useMediaContextMenu";
import { useParentalControls } from "../hooks/useParentalControls";
import { usePlayAction } from "../hooks/usePlayAction";
import { useScrollRestoration } from "../hooks/useScrollRestoration";
import { useServerMatches } from "../hooks/useServerMatches";
import { useWatchlist } from "../hooks/useWatchlist";
import { getImageUrl } from "../services/plex-library";
import { refreshWatchlist, toggleWatchlist } from "../services/watchlist-store";
import type { WatchlistEntry } from "../services/plex-watchlist";
import ContextMenu from "../components/ContextMenu";
import EmptyState from "../components/EmptyState";
import ErrorState from "../components/ErrorState";
import LibraryGrid from "../components/LibraryGrid";
import PosterCard from "../components/PosterCard";
import SkeletonCard from "../components/SkeletonCard";
import VirtualizedLibraryGrid from "../components/VirtualizedLibraryGrid";
import { getUnwatchedCount, isWatched } from "../utils/media-helpers";
import type { MediaBadge } from "../utils/media-badges";

const TYPES = { all: "Movies & TV", movie: "Movies", show: "TV Shows" } as const;
const PLACES = { all: "All titles", server: "On your server", missing: "Not on your server" } as const;
const SORTS = { added: "Date Added", title: "Title", release: "Release Date" } as const;

const ON_SERVER: MediaBadge[] = [{ label: "On Server", type: "resolution" }];

function pick<T extends Record<string, string>>(options: T, value: string | null, fallback: keyof T): keyof T {
  return value !== null && Object.hasOwn(options, value) ? value : fallback;
}

const released = (e: WatchlistEntry) => e.releaseDate ?? (e.year ? String(e.year) : "");

function Watchlist() {
  const { server } = useAuth();
  const navigate = useNavigate();
  const { filterByRating } = useParentalControls();
  const { status, entries: allEntries, error } = useWatchlist();
  // Kept in the URL so Back from a details page returns to the same view.
  const [params, setParams] = useSearchParams();
  const type = pick(TYPES, params.get("type"), "all");
  const place = pick(PLACES, params.get("place"), "all");
  const sort = pick(SORTS, params.get("sort"), "added");
  useScrollRestoration();

  const entries = useMemo(() => filterByRating([...allEntries]), [allEntries, filterByRating]);
  const { matches, isChecking, failed, resolve, recheck } = useServerMatches(entries, server);
  const { openContextMenu, overlays } = useMediaContextMenu({
    onEdited: (item) => item && recheck(item.ratingKey),
  });
  const { getPlayHandler, playOverlay } = usePlayAction();
  const [menu, setMenu] = useState<{ position: { x: number; y: number }; entry: WatchlistEntry } | null>(null);

  const setParam = (key: string, value: string, fallback: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === fallback) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  };

  const shown = useMemo(() => {
    const list = entries.filter((e) => {
      if (type !== "all" && e.type !== type) return false;
      if (place === "server") return !!matches.get(e.id);
      if (place === "missing") return matches.get(e.id) === null;
      return true;
    });
    // "added" is the order Plex returned.
    if (sort === "title") list.sort((a, b) => a.title.localeCompare(b.title));
    if (sort === "release") list.sort((a, b) => released(b).localeCompare(released(a)));
    return list;
  }, [entries, matches, type, place, sort]);

  const open = useCallback(
    async (entry: WatchlistEntry) => {
      let item = matches.get(entry.id);
      if (item === undefined) item = await resolve(entry).catch(() => null);
      navigate(item ? `/item/${item.ratingKey}` : `/discover/plex/${entry.type}/${entry.id}`);
    },
    [matches, resolve, navigate],
  );

  const renderItem = useCallback(
    (entry: WatchlistEntry) => {
      const item = matches.get(entry.id) ?? undefined;
      const art = item?.thumb || entry.thumb;
      const openMenu = (e: React.MouseEvent) => {
        if (item) openContextMenu(e, item);
        else setMenu({ position: { x: e.clientX, y: e.clientY }, entry });
      };
      return (
        <PosterCard
          ratingKey={item?.ratingKey}
          imageUrl={art && server ? getImageUrl(server.uri, server.accessToken, art, 300, 450) : ""}
          title={entry.title}
          subtitle={entry.year ? String(entry.year) : undefined}
          mediaBadges={item ? ON_SERVER : undefined}
          watched={item ? isWatched(item) : undefined}
          unwatchedCount={item ? getUnwatchedCount(item) : undefined}
          watchlistGuid={`plex://${entry.type}/${entry.id}`}
          onClick={() => void open(entry)}
          onPlay={item && getPlayHandler(item)}
          showMoreButton
          onContextMenu={openMenu}
          onMoreClick={openMenu}
        />
      );
    },
    [matches, server, open, openContextMenu, getPlayHandler],
  );

  if (!server) return null;

  const loading = status === "idle" || status === "loading";
  const filtered = type !== "all" || place !== "all";

  const select = (label: string, key: string, options: Record<string, string>, value: string, fallback: string) => (
    <label style={styles.field}>
      {label}
      <select value={value} onChange={(e) => setParam(key, e.target.value, fallback)} style={styles.select}>
        {Object.entries(options).map(([v, name]) => (
          <option key={v} value={v}>{name}</option>
        ))}
      </select>
    </label>
  );

  return (
    <div style={styles.container}>
      <h2 style={styles.title}>Watchlist</h2>

      {status === "error" && (
        <ErrorState message={error ?? "Plex could not load your watchlist."} onRetry={() => void refreshWatchlist()} />
      )}

      {loading && (
        <LibraryGrid>
          {Array.from({ length: 18 }).map((_, i) => <SkeletonCard key={i} />)}
        </LibraryGrid>
      )}

      {status === "ready" && entries.length > 0 && (
        <div style={styles.toolbar}>
          {select("Show:", "type", TYPES, type, "all")}
          {select("Availability:", "place", PLACES, place, "all")}
          {select("Sort:", "sort", SORTS, sort, "added")}
          <span style={styles.count} role="status">
            {isChecking ? "Checking your server… " : failed ? "Some titles could not be checked on your server. " : ""}
            {shown.length} title{shown.length !== 1 ? "s" : ""}
          </span>
        </div>
      )}

      {status === "ready" && shown.length > 0 && (
        <VirtualizedLibraryGrid items={shown} renderItem={renderItem} getKey={(entry) => entry.id} />
      )}

      {status === "ready" && entries.length === 0 && (
        <EmptyState
          icon={<Bookmark size={48} strokeWidth={1.5} />}
          title="Your Watchlist is empty"
          subtitle="Use the bookmark on a poster or Add to Watchlist on a details page. Titles you add in other Plex apps appear here too."
        />
      )}

      {status === "ready" && entries.length > 0 && shown.length === 0 && !isChecking && (
        <EmptyState
          icon={<Bookmark size={48} strokeWidth={1.5} />}
          title="Nothing matches"
          subtitle="No titles on your Watchlist match these filters."
          action={filtered ? { label: "Clear Filters", onClick: () => setParams({}, { replace: true }) } : undefined}
        />
      )}

      {menu && (
        <ContextMenu
          position={menu.position}
          onClose={() => setMenu(null)}
          items={[
            { label: "Remove from Watchlist", onClick: () => void toggleWatchlist(menu.entry) },
            { label: "Open Details", dividerAbove: true, onClick: () => void open(menu.entry) },
          ]}
        />
      )}
      {overlays}
      {playOverlay}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: "1.5rem" },
  title: { fontSize: "1.5rem", fontWeight: 600, marginBottom: "1rem" },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem 1rem",
    marginBottom: "1.25rem",
    flexWrap: "wrap",
  },
  field: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.4rem",
    fontSize: "0.85rem",
    color: "var(--text-secondary)",
  },
  select: {
    padding: "0.4rem 0.5rem",
    borderRadius: "6px",
    border: "1px solid var(--border)",
    background: "var(--bg-primary)",
    color: "var(--text-primary)",
    fontSize: "0.85rem",
  },
  count: { fontSize: "0.85rem", color: "var(--text-secondary)", marginLeft: "auto" },
};

export default Watchlist;

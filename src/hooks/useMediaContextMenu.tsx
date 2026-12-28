/**
 * Shared hook for poster-card context menus.
 *
 * Encapsulates menu item construction and all overlay state
 * (ContextMenu, SessionCreator, PlaylistPicker, FixMatchDialog, FileInfoDialog)
 * so each page only needs `openContextMenu` + rendering `{overlays}`.
 */

import { useState, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "./useAuth";
import { useDownloads } from "./useDownloads";
import { useToast } from "./useToast";
import { markAsWatched, markAsUnwatched } from "../services/plex-library";
import { emitWatchStateChanged } from "../services/watch-state-events";
import { logger } from "../services/logger";
import { buildDownloadItem } from "../components/detail/DownloadButton";
import ContextMenu from "../components/ContextMenu";
import type { ContextMenuItem } from "../components/ContextMenu";
import SessionCreator from "../components/SessionCreator";
import PlaylistPicker from "../components/PlaylistPicker";
import FixMatchDialog from "../components/FixMatchDialog";
import FileInfoDialog from "../components/FileInfoDialog";
import EditMetadataDialog from "../components/EditMetadataDialog";
import { isEditableType } from "../services/plex-metadata-edit";
import { watchlistTarget } from "../services/plex-watchlist";
import { getWatchlistState, isOnWatchlist, toggleWatchlist } from "../services/watchlist-store";
import type { PlexMediaItem, PlexEpisode, PlexSeason } from "../types/library";

// ── Watched-toggle logic ──

/**
 * Which watched-toggle actions to offer for an item, in display order.
 *
 * An item with a resume point (`viewOffset` > 0, i.e. it's in Continue
 * Watching) offers BOTH actions regardless of whether it was already fully
 * watched — so a re-watched movie can be marked complete or reset, same as a
 * first-time-in-progress one. Otherwise only the single toggle for the item's
 * current watched state is shown. The action matching the current state is
 * listed first (prexu-i5dq).
 */
export function watchedToggleActions(item: {
  viewCount?: number;
  viewOffset?: number;
}): ("watched" | "unwatched")[] {
  const watched = !!item.viewCount;
  const inProgress = !!item.viewOffset;
  if (watched) {
    return inProgress ? ["unwatched", "watched"] : ["unwatched"];
  }
  return inProgress ? ["watched", "unwatched"] : ["watched"];
}

/**
 * Apply a manual watched/unwatched toggle and propagate it to the app-wide
 * cache-invalidation chain (prexu-9f4s.2).
 *
 * Both `/:/scrobble` (watched) and `/:/unscrobble` (unwatched) clear the
 * item's resume marker server-side, so we emit an authoritative "no resume
 * point" — `viewOffsetMs: 0` with `reset: true`. Without this event the deck
 * and item-detail caches keep serving the pre-toggle watched/progress state,
 * because the whole invalidation chain (cache-invalidators.ts, useDashboard,
 * useItemDetailData) is driven exclusively by watch-state-changed events.
 */
export async function applyWatchedToggle(
  action: "watched" | "unwatched",
  server: { uri: string; accessToken: string },
  ratingKey: string,
): Promise<void> {
  const mark = action === "watched" ? markAsWatched : markAsUnwatched;
  logger.debug("api", "applyWatchedToggle", { action, ratingKey });
  await mark(server.uri, server.accessToken, ratingKey);
  emitWatchStateChanged(ratingKey, { viewOffsetMs: 0, reset: true });
}

// ── Internal state shapes ──

interface ContextMenuState {
  position: { x: number; y: number };
  item: PlexMediaItem;
  extraItems: ContextMenuItem[];
}

interface SessionCreatorState {
  ratingKey: string;
  title: string;
  mediaType: "movie" | "episode";
}

interface PlaylistPickerState {
  ratingKey: string;
  title: string;
}

interface FixMatchTarget {
  ratingKey: string;
  title: string;
  year?: string;
  mediaType: string;
}

// ── Public API ──

export interface UseMediaContextMenuOptions {
  /** Called after data changes (watched toggle, match applied) so the page can refresh */
  onRefresh?: () => void;
  /**
   * Called after a metadata edit, with the edited item if it could be reread.
   * Defaults to onRefresh; for pages that can update the one card in place.
   */
  onEdited?: (item: PlexMediaItem | null) => void;
  /** Show "Add to Playlist…" option. Default: true */
  showAddToPlaylist?: boolean;
}

export function useMediaContextMenu(options: UseMediaContextMenuOptions = {}) {
  const { showAddToPlaylist = true } = options;
  const { server, activeUser } = useAuth();
  const { isDownloaded, isDownloading, queueDownload } = useDownloads();
  const { toast } = useToast();
  const isAdmin = activeUser?.isAdmin ?? false;
  const navigate = useNavigate();

  // Use ref for onRefresh to keep getMenuItems stable
  const onRefreshRef = useRef(options.onRefresh);
  onRefreshRef.current = options.onRefresh;
  const onEditedRef = useRef(options.onEdited);
  onEditedRef.current = options.onEdited;

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [sessionCreator, setSessionCreator] =
    useState<SessionCreatorState | null>(null);
  const [playlistPicker, setPlaylistPicker] =
    useState<PlaylistPickerState | null>(null);
  const [fixMatchTarget, setFixMatchTarget] =
    useState<FixMatchTarget | null>(null);
  const [fileInfoTarget, setFileInfoTarget] =
    useState<{ ratingKey: string; title: string } | null>(null);
  const [editTarget, setEditTarget] =
    useState<{ ratingKey: string; title: string } | null>(null);

  const editItem = useCallback(
    (ratingKey: string, title: string) => setEditTarget({ ratingKey, title }),
    [],
  );

  /**
   * Open the context menu for a media item.
   * Optionally pass extra items (e.g. "Remove from Continue Watching")
   * that are inserted after the watched toggle.
   */
  const openContextMenu = useCallback(
    (
      e: React.MouseEvent,
      item: PlexMediaItem,
      extraItems?: ContextMenuItem[],
    ) => {
      setContextMenu({
        position: { x: e.clientX, y: e.clientY },
        item,
        extraItems: extraItems ?? [],
      });
    },
    [],
  );

  /** Build the full menu for the given item. */
  const getMenuItems = useCallback(
    (item: PlexMediaItem, extraItems: ContextMenuItem[]): ContextMenuItem[] => {
      if (!server) return [];
      const items: ContextMenuItem[] = [];

      // ── Watched / Unwatched toggle ──
      const watchedToggleItem = (
        action: "watched" | "unwatched",
      ): ContextMenuItem => ({
        label: action === "watched" ? "Mark as Watched" : "Mark as Unwatched",
        onClick: async () => {
          await applyWatchedToggle(action, server, item.ratingKey);
          onRefreshRef.current?.();
        },
      });
      for (const action of watchedToggleActions(
        item as { viewCount?: number; viewOffset?: number },
      )) {
        items.push(watchedToggleItem(action));
      }

      // ── Watchlist (movies and shows; episodes and seasons act on the show) ──
      // Read when the menu opens, so pages need not re-render on every change.
      const watchTarget = watchlistTarget(item);
      if (watchTarget && getWatchlistState().status === "ready") {
        const what = watchTarget.viaShow ? "Show " : "";
        items.push({
          label: isOnWatchlist(watchTarget.id) ? `Remove ${what}from Watchlist` : `Add ${what}to Watchlist`,
          onClick: () => void toggleWatchlist(watchTarget),
        });
      }

      // ── Page-specific extra items ──
      if (extraItems.length > 0) {
        items.push(...extraItems);
      }

      // ── Watch Together (movies & episodes) ──
      if (item.type === "movie" || item.type === "episode") {
        items.push({
          label: "Watch Together...",
          dividerAbove: true,
          onClick: () => {
            setSessionCreator({
              ratingKey: item.ratingKey,
              title:
                item.type === "episode"
                  ? `${(item as PlexEpisode).grandparentTitle} - ${item.title}`
                  : item.title,
              mediaType: item.type as "movie" | "episode",
            });
          },
        });
      }

      // ── Add to Playlist (movies & episodes) ──
      if (
        showAddToPlaylist &&
        (item.type === "movie" || item.type === "episode")
      ) {
        items.push({
          label: "Add to Playlist...",
          onClick: () =>
            setPlaylistPicker({
              ratingKey: item.ratingKey,
              title: item.title,
            }),
        });
      }

      // ── Download (movies & episodes) ──
      if (
        (item.type === "movie" || item.type === "episode") &&
        server
      ) {
        const alreadyDownloaded = isDownloaded(item.ratingKey);
        const currentlyDownloading = isDownloading(item.ratingKey);
        if (!alreadyDownloaded && !currentlyDownloading) {
          items.push({
            label: "Download",
            onClick: () => {
              const dlItem = buildDownloadItem(
                item as import("../types/library").PlexMovie | import("../types/library").PlexEpisode,
                server.uri,
              );
              if (dlItem) {
                queueDownload(dlItem);
                toast("Download started", "success");
              }
            },
          });
        }
      }

      // ── Fix Match (admin — movies, shows, episodes, seasons → parent show) ──
      if (isAdmin && (item.type === "movie" || item.type === "show")) {
        items.push({
          label: "Fix Match...",
          dividerAbove: true,
          onClick: () =>
            setFixMatchTarget({
              ratingKey: item.ratingKey,
              title: item.title,
              year: (item as { year?: number }).year
                ? String((item as { year?: number }).year)
                : undefined,
              mediaType: item.type,
            }),
        });
      } else if (isAdmin && item.type === "episode") {
        const ep = item as PlexEpisode;
        items.push({
          label: "Fix Match...",
          dividerAbove: true,
          onClick: () =>
            setFixMatchTarget({
              ratingKey: ep.grandparentRatingKey,
              title: ep.grandparentTitle,
              year: ep.year ? String(ep.year) : undefined,
              mediaType: "show",
            }),
        });
      } else if (isAdmin && item.type === "season") {
        const season = item as PlexSeason;
        items.push({
          label: "Fix Match...",
          dividerAbove: true,
          onClick: () =>
            setFixMatchTarget({
              ratingKey: season.parentRatingKey,
              title: season.parentTitle,
              mediaType: "show",
            }),
        });
      }

      // ── Edit metadata (admin) ──
      // Cards for episodes and seasons often show the show's own title and
      // poster, so those offer the show as well, and each entry says which.
      if (isAdmin && isEditableType(item.type)) {
        const child = item.type === "episode" || item.type === "season";
        items.push({
          label: item.type === "episode" ? "Edit Episode..." : item.type === "season" ? "Edit Season..." : "Edit...",
          onClick: () => editItem(item.ratingKey, item.title),
        });
        const showKey = item.type === "episode" ? item.grandparentRatingKey : item.parentRatingKey;
        const showTitle = item.type === "episode" ? item.grandparentTitle : item.parentTitle;
        if (child && showKey) {
          items.push({
            label: "Edit Show...",
            onClick: () => editItem(showKey, showTitle ?? "Show"),
          });
        }
      }

      // ── File info + Open details (always last) ──
      // "Get Info" used to navigate to the details page, which never showed
      // the file — so the navigation entry says what it does, and File info
      // (path, streams, match) is its own entry for items backed by files.
      const hasFixMatch =
        isAdmin &&
        (item.type === "movie" ||
          item.type === "show" ||
          item.type === "episode" ||
          item.type === "season");
      const hasFileInfo = item.type === "movie" || item.type === "episode";
      if (hasFileInfo) {
        items.push({
          label: "File Info",
          dividerAbove: !hasFixMatch,
          onClick: () =>
            setFileInfoTarget({ ratingKey: item.ratingKey, title: item.title }),
        });
      }
      items.push({
        label: "Open Details",
        dividerAbove:
          item.type !== "movie" &&
          item.type !== "episode" &&
          !hasFixMatch,
        onClick: () => navigate(`/item/${item.ratingKey}`),
      });

      return items;
    },
    [server, isAdmin, navigate, showAddToPlaylist, isDownloaded, isDownloading, queueDownload, toast, editItem],
  );

  // ── Overlays (render at the bottom of the page component) ──

  const overlays = (
    <>
      {contextMenu && (
        <ContextMenu
          items={getMenuItems(contextMenu.item, contextMenu.extraItems)}
          position={contextMenu.position}
          onClose={() => setContextMenu(null)}
        />
      )}

      {sessionCreator && (
        <SessionCreator
          ratingKey={sessionCreator.ratingKey}
          title={sessionCreator.title}
          mediaType={sessionCreator.mediaType}
          onClose={() => setSessionCreator(null)}
        />
      )}

      {playlistPicker && (
        <PlaylistPicker
          ratingKey={playlistPicker.ratingKey}
          title={playlistPicker.title}
          onClose={() => setPlaylistPicker(null)}
        />
      )}

      {fileInfoTarget && server && (
        <FileInfoDialog
          serverUri={server.uri}
          serverToken={server.accessToken}
          ratingKey={fileInfoTarget.ratingKey}
          title={fileInfoTarget.title}
          onClose={() => setFileInfoTarget(null)}
        />
      )}

      {editTarget && (
        <EditMetadataDialog
          key={editTarget.ratingKey}
          ratingKey={editTarget.ratingKey}
          title={editTarget.title}
          onClose={() => setEditTarget(null)}
          onSaved={(item) => {
            if (onEditedRef.current) onEditedRef.current(item);
            else onRefreshRef.current?.();
          }}
        />
      )}

      {fixMatchTarget && (
        <FixMatchDialog
          ratingKey={fixMatchTarget.ratingKey}
          currentTitle={fixMatchTarget.title}
          currentYear={fixMatchTarget.year}
          mediaType={fixMatchTarget.mediaType}
          onClose={() => setFixMatchTarget(null)}
          onMatchApplied={() => onRefreshRef.current?.()}
        />
      )}
    </>
  );

  return {
    openContextMenu,
    /** Opens the metadata editor; undefined when the user may not edit. */
    editItem: isAdmin ? editItem : undefined,
    overlays,
  };
}

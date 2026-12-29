import type { PlexEpisode } from "../types/library";
import type { QueueItem } from "../types/queue";

/** Queue entry for a Plex episode: "Show" / "S01E02 · Episode title". */
export function episodeToQueueItem(e: PlexEpisode): QueueItem {
  return {
    ratingKey: e.ratingKey,
    title: e.grandparentTitle || e.title,
    subtitle: `S${String(e.parentIndex).padStart(2, "0")}E${String(e.index).padStart(2, "0")} · ${e.title}`,
    thumb: e.grandparentThumb || e.thumb,
    episodeThumb: e.thumb || undefined,
    art: e.art || e.grandparentArt || undefined,
    viewed: (e.viewCount ?? 0) > 0,
    duration: e.duration,
    type: "episode",
  };
}

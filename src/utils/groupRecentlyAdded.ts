import type {
  PlexMediaItem,
  PlexMovie,
  PlexEpisode,
  PlexSeason,
  PlexShow,
  GroupedRecentItem,
} from "../types/library";

/**
 * Groups recently added items so that TV episodes/seasons from the same show
 * are collapsed into a single card, while movies remain individual.
 *
 * Handles `type === "episode"` (episode-level data), `type === "season"`
 * (the default from /library/recentlyAdded) and `type === "show"` (a whole
 * show, which /hubs/home/recentlyAdded returns after a bulk add). A show that
 * appears more than once still yields one card.
 *
 * The group's position in the list is determined by the first item
 * encountered (preserves recency ordering from the API).
 */
export function groupRecentlyAdded(
  items: PlexMediaItem[]
): GroupedRecentItem[] {
  const result: GroupedRecentItem[] = [];
  const showGroupMap = new Map<string, GroupedRecentItem>();

  for (const item of items) {
    if (item.type === "movie") {
      result.push({
        kind: "movie",
        representativeItem: item as PlexMovie,
        groupKey: item.ratingKey,
        title: item.title,
        thumb: item.thumb,
        episodes: [],
        episodeCount: 0,
        seasonIndices: [],
        itemRatingKeys: [item.ratingKey],
      });
    } else if (item.type === "episode") {
      const episode = item as PlexEpisode;
      const showKey = episode.grandparentRatingKey;

      if (showGroupMap.has(showKey)) {
        const group = showGroupMap.get(showKey)!;
        group.episodes.push(episode);
        group.episodeCount = group.episodes.length;
        group.itemRatingKeys.push(episode.ratingKey);
      } else {
        const group: GroupedRecentItem = {
          kind: "show-group",
          representativeItem: episode,
          groupKey: showKey,
          title: episode.grandparentTitle,
          thumb: episode.grandparentThumb || episode.thumb,
          episodes: [episode],
          episodeCount: 1,
          seasonIndices: [],
          itemRatingKeys: [episode.ratingKey],
        };
        showGroupMap.set(showKey, group);
        result.push(group);
      }
    } else if (item.type === "season") {
      // /library/recentlyAdded returns seasons (not episodes) for TV content.
      // Group them by show using parentRatingKey.
      const season = item as PlexSeason;
      const showKey = season.parentRatingKey;

      if (showGroupMap.has(showKey)) {
        const group = showGroupMap.get(showKey)!;
        // Accumulate episode count from this season's leafCount
        group.episodeCount += season.leafCount || 0;
        if (season.index !== undefined) {
          group.seasonIndices.push(season.index);
        }
        group.itemRatingKeys.push(item.ratingKey);
      } else {
        const group: GroupedRecentItem = {
          kind: "show-group",
          representativeItem: season,
          groupKey: showKey,
          title: season.parentTitle || item.title,
          thumb: season.parentThumb || item.thumb,
          episodes: [], // No episode-level data from season items
          episodeCount: season.leafCount || 0,
          seasonIndices: season.index !== undefined ? [season.index] : [],
          itemRatingKeys: [item.ratingKey],
        };
        showGroupMap.set(showKey, group);
        result.push(group);
      }
    } else if (item.type === "show") {
      // /hubs/home/recentlyAdded returns a whole show as one `show` item
      // when several of its seasons were added together (BAD-705).
      // leafCount is the show's total, so it replaces rather than adds to
      // any count already gathered, and the season filter is dropped so
      // EpisodeExpander lists every season.
      const show = item as PlexShow;
      const showKey = show.ratingKey;
      const existing = showGroupMap.get(showKey);

      if (existing) {
        existing.episodeCount = Math.max(existing.episodeCount, show.leafCount || 0);
        existing.seasonIndices = [];
        existing.itemRatingKeys.push(show.ratingKey);
      } else {
        const group: GroupedRecentItem = {
          kind: "show-group",
          representativeItem: show,
          groupKey: showKey,
          title: show.title,
          thumb: show.thumb,
          episodes: [],
          episodeCount: show.leafCount || 0,
          seasonIndices: [],
          itemRatingKeys: [show.ratingKey],
        };
        showGroupMap.set(showKey, group);
        result.push(group);
      }
    }
    // Skip clips and other types
  }

  return result;
}

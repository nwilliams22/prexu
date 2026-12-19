import { getPlexTvHeaders, timedFetch } from "./plex-api";
import { getTmdbMovieDetail, getTmdbTvDetail, getTmdbImageUrl, isTmdbAvailable } from "./tmdb";
import type { PlexMediaItem } from "../types/library";

export interface DiscoverTitle {
  title: string;
  type: "movie" | "tv";
  year: string;
  overview: string;
  tagline: string;
  genres: string[];
  posterUrl: string | null;
  posterPath: string | null;
  backdropUrl: string | null;
  runtime: number | null;
  seasons: number | null;
  episodes: number | null;
  status: string;
  voteAverage: number;
  ratingSource: string;
  tmdbId: number | null;
  cast: { id: string; name: string; character: string; imageUrl: string | null }[];
  directors: string[];
}

/** Plex identity is authoritative; no relay or TMDb lookup is on this path. */
export async function getPlexDiscoverTitle(token: string, id: string, type: string): Promise<DiscoverTitle> {
  const headers = await getPlexTvHeaders(token);
  const response = await timedFetch(`https://discover.provider.plex.tv/library/metadata/${encodeURIComponent(id)}`, { headers, retries: 0 });
  if (!response.ok) throw new Error(`Plex details could not be loaded (${response.status}).`);
  const data = await response.json() as { MediaContainer?: { Metadata?: (Partial<PlexMediaItem> & { Guid?: { id: string }[] })[] } };
  const item = data.MediaContainer?.Metadata?.[0];
  if (!item?.title || item.ratingKey !== id || item.type !== type || !["movie", "show"].includes(type)) {
    throw new Error("Plex did not return the requested title.");
  }
  const tmdb = item.Guid?.map(g => /^tmdb:\/\/(\d+)$/.exec(g.id)?.[1]).find(Boolean);
  return {
    title: item.title, type: type === "show" ? "tv" : "movie", year: item.year?.toString() ?? "",
    overview: item.summary ?? "", tagline: item.tagline ?? "", genres: item.Genre?.map(g => g.tag) ?? [],
    posterUrl: item.thumb ?? null, posterPath: null, backdropUrl: item.art ?? null,
    runtime: item.duration ? Math.round(item.duration / 60000) : null,
    seasons: item.childCount ?? null, episodes: item.leafCount ?? null, status: "",
    voteAverage: 0, ratingSource: "", tmdbId: tmdb ? Number(tmdb) : null,
    cast: (item.Role ?? []).slice(0, 20).map((r, i) => ({ id: String(r.id ?? i), name: r.tag, character: r.role, imageUrl: r.thumb ?? null })),
    directors: item.Director?.map(d => d.tag) ?? [],
  };
}

export async function getTmdbDiscoverTitle(id: number, type: string): Promise<DiscoverTitle> {
  if (!Number.isSafeInteger(id) || id <= 0 || !["movie", "tv"].includes(type)) throw new Error("Invalid media ID or type.");
  if (!await isTmdbAvailable()) throw new Error("Details for this title need a Prexu relay, and none is set up.");
  const d = type === "movie" ? await getTmdbMovieDetail(id) : await getTmdbTvDetail(id);
  if (!d) throw new Error("Title not found.");
  return {
    title: "title" in d ? d.title : d.name, type: type === "movie" ? "movie" : "tv",
    year: ("release_date" in d ? d.release_date : d.first_air_date)?.slice(0, 4) ?? "",
    overview: d.overview, tagline: d.tagline, genres: d.genres.map(g => g.name),
    posterUrl: getTmdbImageUrl(d.poster_path, "w500"), posterPath: d.poster_path, backdropUrl: getTmdbImageUrl(d.backdrop_path, "original"),
    runtime: "runtime" in d ? d.runtime : null,
    seasons: "number_of_seasons" in d ? d.number_of_seasons : null,
    episodes: "number_of_episodes" in d ? d.number_of_episodes : null,
    status: d.status, voteAverage: d.vote_average, ratingSource: "TMDB", tmdbId: id,
    cast: (d.credits?.cast ?? []).slice(0, 20).map(c => ({ id: String(c.id), name: c.name, character: c.character, imageUrl: getTmdbImageUrl(c.profile_path, "w185") })),
    directors: d.credits?.crew?.filter(c => c.job === "Director").map(c => c.name) ?? [],
  };
}

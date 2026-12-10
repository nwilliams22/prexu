import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import type { QueueItem } from "../../types/queue";
import { Check, Play, Square } from "lucide-react";
import { logger } from "../../services/logger";
import "./PostPlayScreen.css";

/** One row of the season list in the post-play side panel. */
export interface PostPlaySeasonEpisode {
  ratingKey: string;
  /** Episode number within the season. */
  index: number;
  title: string;
  summary?: string;
  /** Episode still path (passed through posterUrl). */
  thumb?: string;
  /** Milliseconds. */
  duration?: number;
  watched: boolean;
}

/** One related title in the post-play side panel. */
export interface PostPlayRelatedTitle {
  ratingKey: string;
  title: string;
  /** Poster path (passed through posterUrl). */
  thumb?: string;
  year?: number;
}

/**
 * Optional progress info for episodes — "Episode 5 of 13 in Season 2".
 * Parent should pass this when known (e.g. via Plex episode-nav metadata).
 */
export interface PostPlayEpisodeProgress {
  /** 1-indexed episode number within the season. */
  episodeNumber: number;
  /** Total episode count for the season. */
  totalEpisodes: number;
  /** Optional season number — when present we render "in Season N". */
  seasonNumber?: number;
}

/**
 * Optional progress info for playlists — "Item 3 of 7 in Playlist Foo".
 */
export interface PostPlayPlaylistContext {
  /** Display name of the playlist. */
  name: string;
  /** 1-indexed position of the next item within the playlist. */
  position: number;
  /** Total item count in the playlist. */
  total: number;
}

interface PostPlayScreenProps {
  nextItem: QueueItem;
  onPlayNext: () => void;
  onStop: () => void;
  /** Build an image URL; width/height are a size hint for the transcoder. */
  posterUrl: (path: string, width?: number, height?: number) => string;
  countdownSeconds?: number;
  /** Persisted preference: when true, countdown auto-fires onPlayNext. */
  autoPlayEnabled: boolean;
  /** Persist a change to the auto-play toggle (writes to user prefs). */
  onAutoPlayChange: (enabled: boolean) => void;

  // ── Optional rich context (parent passes when available) ──
  /** The item that just finished — used to detect cross-show/season transitions. */
  currentItem?: QueueItem;
  /**
   * Explicit "S2 E5" badge string. If omitted we attempt to parse it from
   * `nextItem.subtitle` (the existing convention is "S01E02 · Title").
   */
  seasonEpisodeBadge?: string;
  /** "Episode N of M in Season K" context line. */
  episodeProgress?: PostPlayEpisodeProgress;
  /** "Item N of M in Playlist X" context line — mutually exclusive with episodeProgress. */
  playlistContext?: PostPlayPlaylistContext;
  /** 1–2 line truncated synopsis. */
  synopsis?: string;
  /** Episode air date (ISO YYYY-MM-DD or display-formatted). */
  airDate?: string;
  /** True when the user has already seen the next item (Plex viewCount > 0). */
  watched?: boolean;
  /** Director name(s) — rendered as a "Directed by X" line when present. */
  directors?: string[];
  /** Top cast names — rendered as a "Starring X, Y, Z" line when present. */
  cast?: string[];
  /** Upcoming queue items shown below the main row as a "Coming up" preview. */
  upNext?: QueueItem[];

  // ── Side panel (split layout, BAD-665) ──
  /** Season number of the next episode ("Season N" heading). */
  seasonNumber?: number | null;
  /** The next episode's season, in order; the next one is highlighted. */
  seasonEpisodes?: PostPlaySeasonEpisode[];
  /** Show summary (episodes) for "About the show". */
  showSummary?: string;
  /** Related titles for "Because you watched …". */
  related?: PostPlayRelatedTitle[];
  /** Title named in "Because you watched …". */
  relatedFor?: string | null;
}

/**
 * Parse "S01E02 · Episode Title" → "S1 E2". Returns null on no match.
 * Used as a graceful fallback when the parent does not pass an explicit badge.
 */
function parseSeasonEpisodeBadge(subtitle: string | undefined): string | null {
  if (!subtitle) return null;
  const match = subtitle.match(/S(\d+)\s*E(\d+)/i);
  if (!match) return null;
  // Strip leading zeros for a cleaner badge ("S01E02" → "S1 E2").
  const season = String(parseInt(match[1] ?? "0", 10));
  const episode = String(parseInt(match[2] ?? "0", 10));
  return `S${season} E${episode}`;
}

/**
 * Strip the "S01E02 · " prefix from an episode subtitle so we can show the
 * raw episode title alongside an explicit badge without duplication.
 */
function stripBadgePrefix(subtitle: string | undefined): string {
  if (!subtitle) return "";
  return subtitle.replace(/^S\d+\s*E\d+\s*[·•\-–—]\s*/i, "").trim();
}

/**
 * Detect a cross-show or new-season transition. Returns a short banner
 * string like "Starting Season 3" or "New Show: Foo" when relevant.
 * Falls back to null when no transition is detected.
 */
function getTransitionBanner(
  current: QueueItem | undefined,
  next: QueueItem,
  nextProgress: PostPlayEpisodeProgress | undefined,
): string | null {
  if (!current || current.type !== "episode" || next.type !== "episode") return null;

  const currentBadge = parseSeasonEpisodeBadge(current.subtitle);
  const nextBadge = parseSeasonEpisodeBadge(next.subtitle);

  // Compare grandparent (show) titles via the prefix of each subtitle is unreliable;
  // QueueItem doesn't carry showTitle directly. For now we surface season changes
  // (when both badges parse and the season number differs).
  if (currentBadge && nextBadge) {
    const curSeason = currentBadge.match(/S(\d+)/i)?.[1];
    const nextSeason = nextBadge.match(/S(\d+)/i)?.[1];
    if (curSeason && nextSeason && curSeason !== nextSeason) {
      const seasonNum = nextProgress?.seasonNumber ?? parseInt(nextSeason, 10);
      return `Starting Season ${seasonNum}`;
    }
  }
  return null;
}

/**
 * Full-window post-play overlay shown when an episode/item ends (A · Cinema
 * split layout): the next item's art and details fill the left with the
 * auto-play countdown; the season, show info and related titles sit on the
 * right, and ultrawide windows give related titles their own column.
 */
export default function PostPlayScreen({
  nextItem,
  onPlayNext,
  onStop,
  posterUrl,
  countdownSeconds = 10,
  autoPlayEnabled,
  onAutoPlayChange,
  currentItem,
  seasonEpisodeBadge,
  episodeProgress,
  playlistContext,
  synopsis,
  airDate,
  watched,
  directors,
  cast,
  upNext,
  seasonNumber,
  seasonEpisodes,
  showSummary,
  related,
  relatedFor,
}: PostPlayScreenProps) {
  const [countdown, setCountdown] = useState(countdownSeconds);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    logger.debug("postplay", "mount", {
      nextRatingKey: nextItem.ratingKey,
      type: nextItem.type,
      autoPlayEnabled,
      hasEpisodeProgress: !!episodeProgress,
      hasPlaylistContext: !!playlistContext,
    });
    // Intentionally only logging on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoPlayEnabled) return;
    intervalRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          if (intervalRef.current) clearInterval(intervalRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [autoPlayEnabled]);

  // Auto-play when countdown reaches 0
  useEffect(() => {
    if (countdown === 0 && autoPlayEnabled) {
      logger.debug("postplay", "countdown_fire_autoplay");
      onPlayNext();
    }
  }, [countdown, autoPlayEnabled, onPlayNext]);

  const handleToggleAutoPlay = useCallback(() => {
    if (autoPlayEnabled && intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    logger.debug("postplay", "toggle_autoplay", { next: !autoPlayEnabled });
    onAutoPlayChange(!autoPlayEnabled);
  }, [autoPlayEnabled, onAutoPlayChange]);

  // Keyboard: Enter to play now, Escape to stop.
  // Guard: do not intercept while the user is typing in an input-like element.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // A checkbox (the AUTO PLAY toggle) or other non-text input is not
      // typing: after a click on the toggle, Enter and Escape must still work.
      const textInput =
        target instanceof HTMLInputElement &&
        !["checkbox", "radio", "button", "submit", "reset", "range"].includes(target.type);
      if (
        textInput ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        // isContentEditable reflects the computed state; the contentEditable
        // attribute check covers environments (e.g. jsdom) that don't implement
        // the computed property.
        target?.isContentEditable ||
        target?.contentEditable === "true"
      ) {
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        onPlayNext();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onStop();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onPlayNext, onStop]);

  const progressPct = ((countdownSeconds - countdown) / countdownSeconds) * 100;

  // Derive episode badge: prefer explicit prop, else parse from subtitle.
  const badge = useMemo(
    () => seasonEpisodeBadge ?? parseSeasonEpisodeBadge(nextItem.subtitle),
    [seasonEpisodeBadge, nextItem.subtitle],
  );

  // For episodes, derive the cleaner "episode title" line by stripping the
  // S/E prefix. For movies/other we just use the subtitle as-is.
  const cleanSubtitle = useMemo(() => {
    if (nextItem.type !== "episode") return nextItem.subtitle;
    return stripBadgePrefix(nextItem.subtitle) || nextItem.subtitle;
  }, [nextItem.type, nextItem.subtitle]);

  const transitionBanner = useMemo(
    () => getTransitionBanner(currentItem, nextItem, episodeProgress),
    [currentItem, nextItem, episodeProgress],
  );

  const progressLine = useMemo<string | null>(() => {
    if (playlistContext) {
      return `Item ${playlistContext.position} of ${playlistContext.total} in ${playlistContext.name}`;
    }
    if (episodeProgress) {
      const { episodeNumber, totalEpisodes, seasonNumber } = episodeProgress;
      const season = seasonNumber != null ? ` in Season ${seasonNumber}` : "";
      return `Episode ${episodeNumber} of ${totalEpisodes}${season}`;
    }
    return null;
  }, [episodeProgress, playlistContext]);

  const durationMin = Math.round(nextItem.duration / 60000);
  const heroImage = pickHeroImage(nextItem);
  const backdropPath = nextItem.art || heroImage.path;

  // Episodes: the episode title is the headline and the show name sits above
  // it. Movies keep their own title as the headline.
  const headline =
    nextItem.type === "episode" ? cleanSubtitle || nextItem.title : nextItem.title;
  const eyebrow =
    nextItem.type === "episode" && headline !== nextItem.title
      ? nextItem.title
      : null;
  const movieSubtitle = nextItem.type === "episode" ? null : cleanSubtitle;

  // Queue items that the season list does not already show (another show,
  // a playlist, or movies) stay visible as "Coming up".
  const comingUp = useMemo(() => {
    if (!upNext || upNext.length === 0) return [];
    if (!seasonEpisodes || seasonEpisodes.length === 0) return upNext;
    const inSeason = new Set(seasonEpisodes.map((e) => e.ratingKey));
    return upNext.filter((item) => !inSeason.has(item.ratingKey));
  }, [upNext, seasonEpisodes]);

  // Keep the next episode in view in long seasons (no smooth scroll: it is
  // the first paint, and Reduced must not move).
  const currentEpisodeRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    currentEpisodeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [seasonEpisodes]);

  const hasSeason = !!seasonEpisodes && seasonEpisodes.length > 0;
  const hasRelated = !!related && related.length > 0;
  const seasonHeading =
    seasonNumber != null ? `Season ${seasonNumber}` : "This season";

  return (
    <div
      className="postplay cinema-dark"
      data-testid="postplay"
      role="dialog"
      aria-modal="true"
      aria-label="Playing next"
    >
      {backdropPath && (
        <div
          data-testid="postplay-backdrop"
          aria-hidden="true"
          className="postplay-backdrop fx-blur-layer fx-dim-when-sharp"
          style={{ backgroundImage: `url("${posterUrl(backdropPath, 960, 540)}")` }}
        />
      )}

      <section className="postplay-hero" aria-label="Next up">
        <img
          src={posterUrl(heroImage.path, 1920, 1080)}
          alt=""
          className="postplay-hero-art"
          data-testid="postplay-hero-image"
          data-fallback={heroImage.fallback ? "true" : "false"}
        />
        <div className="postplay-hero-scrim" aria-hidden="true" />

        <div className="postplay-hero-top">
          <span className="postplay-pill">PLAYING NEXT</span>
          {transitionBanner && (
            <span className="postplay-pill postplay-pill--accent">
              {transitionBanner}
            </span>
          )}
          {watched && (
            <span
              className="postplay-pill postplay-pill--watched"
              aria-label="Already watched"
            >
              <Check size={16} aria-hidden="true" />
              WATCHED
            </span>
          )}
        </div>

        <div className="postplay-details">
          {(badge && nextItem.type === "episode") || progressLine ? (
            <div className="postplay-badge-row">
              {badge && nextItem.type === "episode" && (
                <span className="postplay-badge">{badge}</span>
              )}
              {progressLine && <span>{progressLine}</span>}
            </div>
          ) : null}
          {eyebrow && <div className="postplay-eyebrow">{eyebrow}</div>}
          <h2 className="postplay-title">{headline}</h2>
          {movieSubtitle && <div className="postplay-subtitle">{movieSubtitle}</div>}
          {(durationMin > 0 || airDate) && (
            <div className="postplay-meta">
              {durationMin > 0 && <span>{durationMin} min</span>}
              {airDate && durationMin > 0 && <span aria-hidden="true">·</span>}
              {airDate && <span>{airDate}</span>}
            </div>
          )}
          {synopsis && <p className="postplay-synopsis">{synopsis}</p>}
          {directors && directors.length > 0 && (
            <div className="postplay-credit">
              <span className="postplay-credit-label">Directed by</span>{" "}
              {directors.join(", ")}
            </div>
          )}
          {cast && cast.length > 0 && (
            <div className="postplay-credit">
              <span className="postplay-credit-label">Starring</span>{" "}
              {cast.join(", ")}
            </div>
          )}

          {autoPlayEnabled && (
            <div className="postplay-countdown" aria-live="polite">
              <span>Auto-playing in {countdown}s</span>
              <div className="postplay-countdown-track">
                <div
                  className="postplay-countdown-fill"
                  style={{ width: `${progressPct}%` }}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={countdownSeconds}
                  aria-valuenow={countdownSeconds - countdown}
                  aria-label="Auto-play countdown"
                />
              </div>
            </div>
          )}

          <div className="postplay-actions">
            <button
              type="button"
              onClick={onPlayNext}
              className="postplay-btn postplay-btn--primary"
            >
              <Play size={18} aria-hidden="true" fill="currentColor" />
              Play Now
            </button>
            <button type="button" onClick={onStop} className="postplay-btn">
              <Square size={16} aria-hidden="true" />
              Stop
            </button>
          </div>
          <div className="postplay-footer">
            <label className="postplay-autoplay">
              <input
                type="checkbox"
                checked={autoPlayEnabled}
                onChange={handleToggleAutoPlay}
              />
              AUTO PLAY ON
            </label>
            <span>Enter to play · Esc to stop</span>
          </div>
        </div>

        {autoPlayEnabled && (
          <div className="postplay-hero-countdown-track" aria-hidden="true">
            <div
              className="postplay-countdown-fill"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </section>

      {(hasSeason || comingUp.length > 0 || showSummary || hasRelated) && (
        <div className="postplay-side" data-testid="postplay-side">
          {(hasSeason || comingUp.length > 0 || showSummary) && (
          <div className="postplay-panel" data-testid="postplay-panel">
            {hasSeason && (
              <section className="postplay-section" aria-label={seasonHeading}>
                <div className="postplay-section-head">
                  <h3 className="postplay-section-title">{seasonHeading}</h3>
                  <span className="postplay-section-caption">
                    {seasonEpisodes!.length}{" "}
                    {seasonEpisodes!.length === 1 ? "episode" : "episodes"}
                  </span>
                </div>
                <ul className="postplay-ep-list">
                  {seasonEpisodes!.map((ep) => {
                    const isNext = ep.ratingKey === nextItem.ratingKey;
                    const epMin = ep.duration ? Math.round(ep.duration / 60000) : 0;
                    return (
                      <li
                        key={ep.ratingKey}
                        ref={isNext ? currentEpisodeRef : undefined}
                        className="postplay-ep"
                        data-current={isNext ? "true" : "false"}
                        data-testid="postplay-season-episode"
                        aria-current={isNext ? "true" : undefined}
                      >
                        <div className="postplay-ep-thumb">
                          {ep.thumb && (
                            <img
                              src={posterUrl(ep.thumb, 480, 270)}
                              alt=""
                              loading="lazy"
                            />
                          )}
                          {ep.watched && (
                            <span className="postplay-ep-check" aria-label="Watched">
                              <Check size={14} strokeWidth={3} aria-hidden="true" />
                            </span>
                          )}
                        </div>
                        <div className="postplay-ep-info">
                          <span className="postplay-ep-caption">
                            {isNext ? "Up next · " : ""}Episode {ep.index}
                            {epMin > 0 ? ` · ${epMin} min` : ""}
                          </span>
                          <span className="postplay-ep-title">{ep.title}</span>
                          {ep.summary && (
                            <span className="postplay-ep-summary">{ep.summary}</span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {comingUp.length > 0 && (
              <section className="postplay-section" aria-label="Coming up">
                <div className="postplay-section-head">
                  <h3 className="postplay-section-title">Coming up</h3>
                  <span className="postplay-section-caption">In your queue</span>
                </div>
                <ul className="postplay-ep-list">
                  {comingUp.map((item) => {
                    const itemBadge =
                      item.type === "episode"
                        ? parseSeasonEpisodeBadge(item.subtitle)
                        : null;
                    const tileImage = pickTileImage(item);
                    const tileMin = Math.round(item.duration / 60000);
                    return (
                      <li
                        key={item.ratingKey}
                        className="postplay-ep"
                        data-testid="postplay-upnext-tile"
                      >
                        <div className="postplay-ep-thumb">
                          <img
                            src={posterUrl(tileImage.path, 480, 270)}
                            alt=""
                            data-fallback={tileImage.fallback ? "true" : "false"}
                            loading="lazy"
                          />
                          {item.viewed && (
                            <span className="postplay-ep-check" aria-label="Watched">
                              <Check size={14} strokeWidth={3} aria-hidden="true" />
                            </span>
                          )}
                        </div>
                        <div className="postplay-ep-info">
                          <span className="postplay-ep-caption">
                            {[itemBadge, tileMin > 0 ? `${tileMin} min` : null]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <span className="postplay-ep-title">{tileTitle(item)}</span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {showSummary && (
              <section className="postplay-section" aria-label="About">
                <h3 className="postplay-section-title">
                  {nextItem.type === "episode" ? "About the show" : "About"}
                </h3>
                <p className="postplay-about">{showSummary}</p>
              </section>
            )}
          </div>
          )}
          {hasRelated && (
            <div className="postplay-panel postplay-panel--related">
              <section className="postplay-section" aria-label="Related titles">
                <h3 className="postplay-section-title">
                  {relatedFor ? `Because you watched ${relatedFor}` : "More like this"}
                </h3>
                <ul className="postplay-related-grid">
                  {related!.map((r) => (
                    <li
                      key={r.ratingKey}
                      className="postplay-related"
                      data-testid="postplay-related"
                    >
                      {r.thumb && (
                        <img src={posterUrl(r.thumb, 300, 450)} alt="" loading="lazy" />
                      )}
                      <span className="postplay-related-title">
                        {r.title}
                        {r.year ? ` (${r.year})` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Hero image for the next item. Episodes use their own still and fall back
 * to the show poster (`thumb`) only when the still is missing. Movies prefer
 * landscape `art` over the portrait poster.
 */
export function pickHeroImage(item: QueueItem): { path: string; fallback: boolean } {
  if (item.type === "episode") {
    if (item.episodeThumb) return { path: item.episodeThumb, fallback: false };
    return { path: item.thumb, fallback: true };
  }
  if (item.art) return { path: item.art, fallback: false };
  return { path: item.thumb, fallback: true };
}

/** Tile image: episode still, else the queue thumb (show/movie poster). */
export function pickTileImage(item: QueueItem): { path: string; fallback: boolean } {
  if (item.type === "episode" && item.episodeThumb) {
    return { path: item.episodeThumb, fallback: false };
  }
  if (item.type === "movie" && item.art) return { path: item.art, fallback: false };
  return { path: item.thumb, fallback: true };
}

/** Tile label: the episode title for episodes, the item title otherwise. */
export function tileTitle(item: QueueItem): string {
  if (item.type !== "episode") return item.title;
  return stripBadgePrefix(item.subtitle) || item.title;
}

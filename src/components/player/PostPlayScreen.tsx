import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import type { QueueItem } from "../../types/queue";
import { logger } from "../../services/logger";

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
 * Full-screen post-play overlay shown when an episode/item ends.
 * Displays the next item info with a countdown timer that auto-plays.
 * Similar to Plex's "Playing Next" screen.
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
      if (
        target instanceof HTMLInputElement ||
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
  const stacked = useStackedLayout();

  // Episodes: the episode title is the headline and the show name sits above
  // it. Movies keep their own title as the headline.
  const headline =
    nextItem.type === "episode" ? cleanSubtitle || nextItem.title : nextItem.title;
  const eyebrow =
    nextItem.type === "episode" && headline !== nextItem.title
      ? nextItem.title
      : null;
  const movieSubtitle = nextItem.type === "episode" ? null : cleanSubtitle;

  return (
    <div
      style={styles.container}
      role="dialog"
      aria-modal="true"
      aria-label="Playing next"
    >
      {backdropPath && (
        <div
          data-testid="postplay-backdrop"
          aria-hidden="true"
          className="fx-blur-layer fx-dim-when-sharp"
          style={{
            ...styles.backdrop,
            backgroundImage: `url("${posterUrl(backdropPath, 960, 540)}")`,
          }}
        />
      )}
      <div style={styles.scrim} aria-hidden="true" />

      <div style={styles.content}>
        <div style={styles.header}>
          {transitionBanner && (
            <div style={styles.transitionBanner}>{transitionBanner}</div>
          )}
          <div style={styles.headerLabel}>PLAYING NEXT</div>
        </div>

        <div
          style={{
            ...styles.hero,
            ...(stacked ? styles.heroStacked : null),
          }}
        >
          <div
            style={{
              ...styles.heroArtWrap,
              ...(stacked ? styles.heroArtWrapStacked : null),
            }}
          >
            <img
              src={posterUrl(heroImage.path, 1920, 1080)}
              alt=""
              data-testid="postplay-hero-image"
              data-fallback={heroImage.fallback ? "true" : "false"}
              style={{
                ...styles.heroArt,
                objectFit: heroImage.fallback ? "contain" : "cover",
              }}
            />
            {watched && (
              <div style={styles.watchedChip} aria-label="Already watched">
                WATCHED
              </div>
            )}
            {autoPlayEnabled && (
              <div style={styles.heroCountdownTrack} aria-hidden="true">
                <div
                  style={{ ...styles.countdownFill, width: `${progressPct}%` }}
                />
              </div>
            )}
          </div>

          <div style={styles.details}>
            <div style={styles.badgeRow}>
              {badge && nextItem.type === "episode" && (
                <span style={styles.seasonEpisodeBadge}>{badge}</span>
              )}
              {progressLine && (
                <span style={styles.progressLine}>{progressLine}</span>
              )}
            </div>
            {eyebrow && <div style={styles.eyebrow}>{eyebrow}</div>}
            <h2 style={styles.title}>{headline}</h2>
            {movieSubtitle && <div style={styles.subtitle}>{movieSubtitle}</div>}
            <div style={styles.metaRow}>
              {durationMin > 0 && <span>{durationMin} min</span>}
              {airDate && durationMin > 0 && <span style={styles.metaDot}>·</span>}
              {airDate && <span>{airDate}</span>}
            </div>
            {synopsis && <p style={styles.synopsis}>{synopsis}</p>}
            {directors && directors.length > 0 && (
              <div style={styles.creditLine}>
                <span style={styles.creditLabel}>Directed by</span>{" "}
                {directors.join(", ")}
              </div>
            )}
            {cast && cast.length > 0 && (
              <div style={styles.creditLine}>
                <span style={styles.creditLabel}>Starring</span>{" "}
                {cast.join(", ")}
              </div>
            )}

            {autoPlayEnabled && (
              <div style={styles.countdownSection} aria-live="polite">
                <span style={styles.countdownLabel}>
                  Auto-playing in {countdown}s
                </span>
                <div style={styles.countdownTrack}>
                  <div
                    style={{ ...styles.countdownFill, width: `${progressPct}%` }}
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={countdownSeconds}
                    aria-valuenow={countdownSeconds - countdown}
                    aria-label="Auto-play countdown"
                  />
                </div>
              </div>
            )}

            <div style={styles.buttonRow}>
              <button
                type="button"
                onClick={onPlayNext}
                style={styles.playNowButton}
              >
                Play Now
              </button>
              <button type="button" onClick={onStop} style={styles.stopButton}>
                Stop
              </button>
            </div>
            <div style={styles.actionsFooter}>
              <label style={styles.autoPlayToggle}>
                <input
                  type="checkbox"
                  checked={autoPlayEnabled}
                  onChange={handleToggleAutoPlay}
                  style={styles.autoPlayCheckbox}
                />
                AUTO PLAY ON
              </label>
              <span style={styles.shortcutHint}>
                Enter to play · Esc to stop
              </span>
            </div>
          </div>
        </div>

        {/* Coming up — full-width grid. Column count follows the window
            width; rows past the first collapse to zero height, so the
            number of tiles shown grows with the space available. */}
        {upNext && upNext.length > 0 && (
          <section style={styles.upNextSection} aria-label="Coming up">
            <div style={styles.upNextLabel}>COMING UP</div>
            <ul style={styles.upNextGrid}>
              {upNext.map((item) => {
                const itemBadge =
                  item.type === "episode"
                    ? parseSeasonEpisodeBadge(item.subtitle)
                    : null;
                const tileImage = pickTileImage(item);
                const tileMin = Math.round(item.duration / 60000);
                return (
                  <li
                    key={item.ratingKey}
                    style={styles.upNextCard}
                    data-testid="postplay-upnext-tile"
                  >
                    <div style={styles.upNextThumbWrap}>
                      <img
                        src={posterUrl(tileImage.path, 480, 270)}
                        alt=""
                        style={{
                          ...styles.upNextThumb,
                          objectFit: tileImage.fallback ? "contain" : "cover",
                        }}
                        data-fallback={tileImage.fallback ? "true" : "false"}
                        loading="lazy"
                      />
                      {item.viewed && (
                        <span style={styles.upNextWatched} aria-label="Watched">
                          ✓
                        </span>
                      )}
                    </div>
                    <div style={styles.upNextInfo}>
                      <div style={styles.upNextMetaRow}>
                        {itemBadge && (
                          <span style={styles.upNextBadge}>{itemBadge}</span>
                        )}
                        {tileMin > 0 && (
                          <span style={styles.upNextRuntime}>{tileMin} min</span>
                        )}
                      </div>
                      <span style={styles.upNextTitle}>{tileTitle(item)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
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

/**
 * Tall windows (portrait or near-square, e.g. 1780×2000) stack the hero art
 * above the details so the art can use the full width; landscape windows
 * place them side by side.
 */
function useStackedLayout(): boolean {
  const query = "(max-aspect-ratio: 11/10)";
  const get = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false;
  const [stacked, setStacked] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = () => setStacked(mql.matches);
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return stacked;
}

// Post-play is a dark, cinematic surface in both themes (like the player
// chrome), so its text colours are fixed rather than theme variables — the
// light theme's dark text is unreadable over the blurred backdrop.
const TEXT_PRIMARY = "#ffffff";
const TEXT_SECONDARY = "rgba(255,255,255,0.72)";

const styles: Record<string, React.CSSProperties> = {
  container: {
    // Full-screen overlay. A blurred, dimmed copy of the next item's art
    // fills the window behind the content. Player chrome (seek bar,
    // transport controls) remains above this layer's z-index so scrubbing
    // past EOF still works.
    position: "absolute",
    inset: 0,
    background: "#07090d",
    zIndex: 30,
    animation: "fadeIn 0.3s ease-out",
    overflow: "hidden",
  },
  backdrop: {
    position: "absolute",
    inset: "-60px",
    backgroundSize: "cover",
    backgroundPosition: "center",
    filter: "blur(36px) saturate(1.15)",
    opacity: 0.5,
    transform: "scale(1.08)",
  },
  scrim: {
    position: "absolute",
    inset: 0,
    background:
      "linear-gradient(180deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.45) 45%, rgba(0,0,0,0.85) 100%)",
  },
  content: {
    position: "relative",
    height: "100%",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "clamp(1rem, 2.5vh, 2.5rem)",
    padding: "clamp(1.5rem, 3.5vw, 8.4rem)",
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    gap: "1rem",
    flexShrink: 0,
  },
  transitionBanner: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "clamp(0.7rem, 0.8vw, 1.92rem)",
    fontWeight: 700,
    letterSpacing: "0.1em",
    padding: "0.3rem 0.65rem",
    borderRadius: "999px",
    textTransform: "uppercase",
  },
  headerLabel: {
    fontSize: "clamp(0.8rem, 0.9vw, 2.16rem)",
    fontWeight: 700,
    color: TEXT_SECONDARY,
    letterSpacing: "0.12em",
  },
  hero: {
    flex: "1 1 auto",
    minHeight: 0,
    display: "flex",
    alignItems: "center",
    gap: "clamp(1.5rem, 3.5vw, 8.4rem)",
  },
  heroStacked: {
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "center",
  },
  heroArtWrap: {
    position: "relative",
    flex: "0 0 48%",
    maxHeight: "100%",
    aspectRatio: "16 / 9",
    borderRadius: "clamp(8px, 0.8vw, 16px)",
    overflow: "hidden",
    background: "rgba(0,0,0,0.35)",
    boxShadow: "0 20px 60px rgba(0,0,0,0.6)",
  },
  heroArtWrapStacked: {
    flex: "0 1 auto",
    width: "100%",
    minHeight: 0,
  },
  heroArt: {
    display: "block",
    width: "100%",
    height: "100%",
  },
  heroCountdownTrack: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: "clamp(5px, 0.25vw, 10px)",
    background: "rgba(255,255,255,0.15)",
  },
  watchedChip: {
    position: "absolute",
    top: "0.75rem",
    left: "0.75rem",
    background: "rgba(0,0,0,0.75)",
    color: TEXT_PRIMARY,
    fontSize: "clamp(0.65rem, 0.7vw, 1.68rem)",
    fontWeight: 700,
    letterSpacing: "0.08em",
    padding: "0.25rem 0.55rem",
    borderRadius: "4px",
  },
  details: {
    display: "flex",
    flexDirection: "column",
    gap: "clamp(0.4rem, 0.8vh, 0.9rem)",
    flex: "1 1 0",
    minWidth: 0,
    // The column's own font size scales with the window so its 70ch measure
    // grows with the type instead of staying ~600 px wide at 4K.
    fontSize: "clamp(1rem, 1vw, 2.4rem)",
    maxWidth: "70ch",
  },
  badgeRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    flexWrap: "wrap",
  },
  seasonEpisodeBadge: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "clamp(0.85rem, 0.9vw, 2.16rem)",
    fontWeight: 700,
    padding: "0.2rem 0.55rem",
    borderRadius: "4px",
    letterSpacing: "0.02em",
  },
  progressLine: {
    fontSize: "clamp(0.8rem, 0.85vw, 2.04rem)",
    fontWeight: 600,
    color: TEXT_SECONDARY,
    letterSpacing: "0.02em",
  },
  eyebrow: {
    fontSize: "clamp(0.95rem, 1.1vw, 2.64rem)",
    fontWeight: 600,
    color: TEXT_SECONDARY,
  },
  title: {
    fontSize: "clamp(1.75rem, 2.6vw, 6.24rem)",
    fontWeight: 700,
    color: TEXT_PRIMARY,
    margin: 0,
    lineHeight: 1.15,
  },
  subtitle: {
    fontSize: "clamp(1rem, 1.1vw, 2.64rem)",
    color: TEXT_SECONDARY,
  },
  synopsis: {
    fontSize: "clamp(0.95rem, 1vw, 2.4rem)",
    color: TEXT_PRIMARY,
    opacity: 0.85,
    lineHeight: 1.55,
    margin: 0,
    display: "-webkit-box",
    WebkitLineClamp: 4,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  metaRow: {
    display: "flex",
    gap: "0.4rem",
    fontSize: "clamp(0.85rem, 0.9vw, 2.16rem)",
    color: TEXT_SECONDARY,
    alignItems: "center",
  },
  metaDot: {
    opacity: 0.6,
  },
  creditLine: {
    fontSize: "clamp(0.85rem, 0.9vw, 2.16rem)",
    color: TEXT_SECONDARY,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  creditLabel: {
    fontWeight: 600,
    color: TEXT_PRIMARY,
    opacity: 0.7,
  },
  countdownSection: {
    marginTop: "clamp(0.5rem, 1.5vh, 1.5rem)",
    display: "flex",
    flexDirection: "column",
    gap: "0.45rem",
  },
  countdownLabel: {
    fontSize: "clamp(0.85rem, 0.95vw, 2.28rem)",
    fontWeight: 600,
    color: TEXT_PRIMARY,
    letterSpacing: "0.03em",
  },
  countdownTrack: {
    width: "100%",
    height: "clamp(6px, 0.3vw, 12px)",
    background: "rgba(255,255,255,0.15)",
    borderRadius: "999px",
    overflow: "hidden",
  },
  countdownFill: {
    height: "100%",
    background: "var(--accent)",
    borderRadius: "999px",
    transition: "width 1s linear",
  },
  buttonRow: {
    display: "flex",
    gap: "0.75rem",
    marginTop: "clamp(0.4rem, 1vh, 1rem)",
  },
  playNowButton: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "clamp(1rem, 1.05vw, 2.52rem)",
    fontWeight: 700,
    padding: "0.7em 1.8em",
    borderRadius: "8px",
    border: "none",
    cursor: "pointer",
  },
  stopButton: {
    background: "rgba(255,255,255,0.12)",
    color: TEXT_PRIMARY,
    fontSize: "clamp(1rem, 1.05vw, 2.52rem)",
    fontWeight: 500,
    padding: "0.7em 1.8em",
    borderRadius: "8px",
    border: "1px solid rgba(255,255,255,0.2)",
    cursor: "pointer",
  },
  actionsFooter: {
    display: "flex",
    alignItems: "center",
    gap: "1.5rem",
    flexWrap: "wrap",
  },
  autoPlayToggle: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    fontSize: "clamp(0.75rem, 0.8vw, 1.92rem)",
    fontWeight: 700,
    color: "var(--accent)",
    letterSpacing: "0.05em",
    cursor: "pointer",
  },
  autoPlayCheckbox: {
    accentColor: "var(--accent)",
    width: "1.15em",
    height: "1.15em",
    margin: 0,
  },
  shortcutHint: {
    fontSize: "clamp(0.75rem, 0.8vw, 1.92rem)",
    color: TEXT_SECONDARY,
    letterSpacing: "0.04em",
    opacity: 0.8,
  },
  upNextSection: {
    flexShrink: 0,
  },
  upNextLabel: {
    fontSize: "clamp(0.75rem, 0.85vw, 2.04rem)",
    fontWeight: 700,
    color: TEXT_SECONDARY,
    letterSpacing: "0.12em",
    marginBottom: "0.75rem",
  },
  upNextGrid: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(clamp(200px, 15vw, 640px), 1fr))",
    gridTemplateRows: "auto",
    gridAutoRows: 0,
    columnGap: "clamp(0.75rem, 1.2vw, 2.88rem)",
    rowGap: 0,
    overflow: "hidden",
  },
  upNextCard: {
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
    minWidth: 0,
    overflow: "hidden",
  },
  upNextThumbWrap: {
    position: "relative",
    aspectRatio: "16 / 9",
    borderRadius: "8px",
    overflow: "hidden",
    background: "rgba(0,0,0,0.35)",
  },
  upNextThumb: {
    display: "block",
    width: "100%",
    height: "100%",
  },
  upNextWatched: {
    position: "absolute",
    top: "0.4rem",
    right: "0.4rem",
    width: "1.5rem",
    height: "1.5rem",
    borderRadius: "50%",
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "0.8rem",
    fontWeight: 700,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  upNextInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "0.3rem",
    minWidth: 0,
  },
  upNextMetaRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  upNextBadge: {
    background: "rgb(var(--accent-rgb) / 0.18)",
    color: "var(--accent)",
    fontSize: "clamp(0.65rem, 0.7vw, 1.68rem)",
    fontWeight: 700,
    padding: "0.1rem 0.4rem",
    borderRadius: "3px",
    letterSpacing: "0.04em",
  },
  upNextRuntime: {
    fontSize: "clamp(0.7rem, 0.75vw, 1.8rem)",
    color: TEXT_SECONDARY,
  },
  upNextTitle: {
    fontSize: "clamp(0.85rem, 0.95vw, 2.28rem)",
    fontWeight: 600,
    color: TEXT_PRIMARY,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
};

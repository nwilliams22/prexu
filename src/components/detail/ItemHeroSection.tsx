import { useState, useRef, useCallback, useLayoutEffect, memo } from "react";
import { createPortal } from "react-dom";
import { Pencil } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useBreakpoint, isMobile } from "../../hooks/useBreakpoint";
import { usePlayerSession } from "../../contexts/PlayerContext";
import WatchTogetherButton from "../WatchTogetherButton";
import WatchedToggleButton from "../WatchedToggleButton";
import WatchlistButton from "../WatchlistButton";
import { useWatchlistReady } from "../../hooks/useWatchlist";
import { watchlistTarget } from "../../services/plex-watchlist";
import DownloadButton from "./DownloadButton";
import HeroPoster from "./HeroPoster";
import SubtitleSearchPanel from "../player/SubtitleSearchPanel";
import FileInfoDialog from "../FileInfoDialog";
import { setSelectedSubtitleStream } from "../../services/subtitle-search";
import { getItemMetadata } from "../../services/plex-library";
import { logger } from "../../services/logger";
import { formatResumeTime, decodeHtmlEntities } from "../../utils/media-helpers";
import { detailStyles } from "../../utils/detail-styles";
import {
  buildRatingBadges,
  TomatoIcon,
  PopcornIcon,
  ImdbIcon,
  TmdbIcon,
} from "../../utils/rating-badges";
import type {
  PlexMovie,
  PlexShow,
  PlexSeason,
  PlexEpisode,
  PlexRating,
  PlexStream,
} from "../../types/library";
import {
  getResolutionBadge,
  getHdrBadge,
  getAudioBadge,
  formatBitrate,
  extractStreamsForBadges,
} from "../../utils/media-badges";

type HeroItem = PlexMovie | PlexShow | PlexSeason | PlexEpisode;

interface ItemHeroSectionProps {
  item: HeroItem;
  artUrl: (path: string) => string;
  posterUrl: (path: string) => string;
  isAdmin: boolean;
  onFixMatch: () => void;
  /** Opens the metadata editor for an item; absent when not allowed. */
  onEdit?: (ratingKey: string, title: string) => void;
  refreshItem: () => void;
  /** For season detail: fade during season switch */
  seasonFading?: boolean;
  /** For season: parent show info */
  parentShow?: PlexShow | null;
  /**
   * For season: the show has only this season, so the season page stands in
   * for the show page and leads with the show's title, year, rating, genres
   * and summary (BAD-711).
   */
  singleSeason?: boolean;
  /** Server connection for subtitle search */
  serverUri?: string;
  serverToken?: string;
}

function ItemHeroSection({
  item,
  artUrl,
  posterUrl,
  isAdmin,
  onFixMatch,
  onEdit,
  refreshItem,
  seasonFading,
  parentShow,
  singleSeason,
  serverUri,
  serverToken,
}: ItemHeroSectionProps) {
  const navigate = useNavigate();
  const editButton = (target: { ratingKey: string; title: string }, label = "Edit") => onEdit && (
    <button
      type="button"
      onClick={() => onEdit(target.ratingKey, target.title)}
      style={styles.fixMatchButton}
      title="Edit metadata and artwork"
    >
      <Pencil size={16} aria-hidden="true" />
      {label}
    </button>
  );
  // Null when Plex cannot list the item, or the list has not loaded, so rows
  // holding only this button are not drawn empty.
  const watchlistReady = useWatchlistReady();
  const listTarget = watchlistReady ? watchlistTarget(item) : null;
  const watchlistButton = listTarget && <WatchlistButton target={listTarget} />;
  const { play } = usePlayerSession();
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  // Phones stack poster over info; the top padding still clears the
  // floating back/forward pill.
  const heroMobile: React.CSSProperties = {
    ...detailStyles.heroContent,
    flexDirection: "column",
    alignItems: "center",
    paddingTop: "var(--shell-float-clear)",
  };
  const [showSubtitleSearch, setShowSubtitleSearch] = useState(false);
  const [showFileInfo, setShowFileInfo] = useState(false);
  // Optimistic selection while the subtitle modal is open. refreshItem()
  // remounts the whole detail page (setItem(null)), which would close the
  // modal — so selection is tracked locally and the page refreshes only
  // when the modal closes.
  const [subtitleOverride, setSubtitleOverride] = useState<
    number | null | undefined
  >(undefined);
  // Fresh subtitle streams fetched after an on-demand download. The item prop
  // is stale until the page refetches, which only happens on modal close.
  const [tracksOverride, setTracksOverride] = useState<PlexStream[] | null>(null);

  // Timing instrumentation (prexu-xl4l): the backdrop below is the prime
  // suspect for the "flash shortly after cached content paints" perceived on
  // hardware after PRs #63/#73 fixed the two other mechanisms. mountStartRef
  // stands in for entry time (this component mounts in the same commit as
  // the page's core content, so its own mount is a close proxy) — pairing
  // "hero committed" (was *this* render/commit itself slow) against "hero
  // backdrop image loaded" (was the image decode/paint slow) lets a future
  // hardware repro's [detail] log lines pinpoint which one, if either,
  // coincides with any remaining visible flash.
  const mountStartRef = useRef<number | null>(null);
  if (mountStartRef.current === null) {
    mountStartRef.current = performance.now();
  }
  const loggedBackdropLoadRef = useRef(false);

  useLayoutEffect(() => {
    logger.debug("detail", "ItemHeroSection: hero committed", {
      ratingKey: item.ratingKey,
      deltaMs: Math.round(performance.now() - (mountStartRef.current ?? performance.now())),
    });
    // Re-arm the "first image load" log on navigation to a different item —
    // otherwise a same-mount-instance season switch (seasonFading) or
    // similar in-place item swap would keep the stale ref from a prior item.
    loggedBackdropLoadRef.current = false;
  }, [item.ratingKey]);

  const handleBackdropLoad = useCallback(() => {
    if (loggedBackdropLoadRef.current) return;
    loggedBackdropLoadRef.current = true;
    logger.debug("detail", "ItemHeroSection: hero backdrop image loaded", {
      deltaMs: Math.round(performance.now() - (mountStartRef.current ?? performance.now())),
    });
  }, []);

  const openSubtitleSearch = () => {
    setSubtitleOverride(undefined);
    setTracksOverride(null);
    setShowSubtitleSearch(true);
  };

  const closeSubtitleSearch = () => {
    setShowSubtitleSearch(false);
    setSubtitleOverride(undefined);
    setTracksOverride(null);
    refreshItem();
  };

  const displayedSubtitleTracks = (itemTracks: PlexStream[]): PlexStream[] =>
    tracksOverride ?? itemTracks;

  /**
   * After the server downloads an on-demand subtitle, poll metadata until the
   * new stream appears, then select it. Selection is mandatory, not cosmetic:
   * Plex deletes an on-demand downloaded subtitle as soon as a different
   * stream (or None) is selected, so an unselected download silently vanishes.
   * Plex Web applies the download immediately for the same reason.
   */
  const handleSubtitleDownloaded = async (
    ratingKey: string,
    partId: number | undefined,
    prevTracks: PlexStream[],
  ) => {
    if (!serverUri || !serverToken || partId === undefined) {
      logger.warn("api", "subtitle refresh skipped — missing server or partId", { partId });
      return;
    }
    const prevIds = new Set(prevTracks.map((t) => t.id));
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const fresh = await getItemMetadata<PlexMovie | PlexEpisode>(
          serverUri,
          serverToken,
          ratingKey,
        );
        const part =
          fresh.Media?.[0]?.Part?.find((p) => p.id === partId) ??
          fresh.Media?.[0]?.Part?.[0];
        const tracks = part?.Stream?.filter((s) => s.streamType === 3) ?? [];
        const added = tracks.find((t) => !prevIds.has(t.id));
        if (added) {
          setTracksOverride(tracks);
          setSubtitleOverride(added.id);
          await setSelectedSubtitleStream(serverUri, serverToken, partId, added.id);
          logger.info("api", "downloaded subtitle applied", {
            ratingKey,
            streamId: added.id,
          });
          return;
        }
        logger.debug("api", "downloaded subtitle not in metadata yet", { attempt });
      } catch (err) {
        logger.warn("api", "subtitle refresh poll failed", {
          attempt,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    logger.warn("api", "downloaded subtitle never appeared in metadata", {
      ratingKey,
      partId,
    });
  };

  /** Persist the chosen subtitle track as the part's default on the server. */
  const handleSelectSubtitleTrack = async (
    partId: number | undefined,
    streamId: number | null,
  ) => {
    if (!serverUri || !serverToken || partId === undefined) {
      logger.warn("api", "subtitle select skipped — missing server or partId", { partId });
      return;
    }
    setSubtitleOverride(streamId);
    try {
      await setSelectedSubtitleStream(serverUri, serverToken, partId, streamId);
    } catch (err) {
      setSubtitleOverride(undefined);
      logger.error("api", "subtitle select failed", {
        partId,
        streamId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const resolveSelectedSubtitleId = (
    tracks: { id: number; selected?: boolean }[],
  ): number | null =>
    subtitleOverride !== undefined
      ? subtitleOverride
      : tracks.find((t) => t.selected)?.id ?? null;

  // The art the hero shows for this item type. Without it the hero drops
  // the 72 % height so no empty band sits above the title (BAD-716 note 1).
  const heroArt: string | undefined =
    item.type === "season"
      ? parentShow?.art
      : item.type === "episode"
        ? (item as PlexEpisode).grandparentArt || (item as PlexEpisode).art
        : (item as PlexMovie | PlexShow).art;
  const heroStyle = heroArt ? styles.cinemaHero : styles.cinemaHeroNoArt;

  const renderBackdrop = (art: string | undefined, thumb: string | undefined) => {
    const src = art ? artUrl(art) : thumb ? posterUrl(thumb) : "";
    return (
      <>
        {src && (
          <img
            src={src}
            alt=""
            loading="eager"
            decoding="async"
            data-testid="hero-backdrop"
            onLoad={handleBackdropLoad}
            style={art ? styles.cinemaBackdrop : styles.cinemaBackdropFallback}
          />
        )}
        <div
          style={art ? styles.cinemaScrim : styles.cinemaScrimNoArt}
          data-testid="hero-scrim"
        />
      </>
    );
  };

  type Fact = { label: string; value: string };
  // Beside the title block only on wide windows; below ~1440 px it would
  // squeeze the buttons (and cover Fix Match), so it joins the column.
  const factsBeside = bp === "large";

  /** Phones: label/value lines under the summary. */
  const renderFactsInline = (facts: Fact[]) =>
    facts.length > 0 && (
      <div style={styles.factsInline}>
        {facts.map((d) => (
          <span key={d.label} style={styles.factInline}>
            <span style={styles.factInlineLabel}>{d.label}:</span> {d.value}
          </span>
        ))}
      </div>
    );

  /**
   * A · Cinema facts panel at the lower right of the hero: media facts Plex
   * returned (video, audio, directors, writers). Solid panel, no blur: it
   * scrolls with the page (BAD-639).
   */
  const renderFactsPanel = (facts: Fact[], inColumn = false) =>
    facts.length > 0 && (
      <aside
        aria-label="Media facts"
        data-testid="hero-facts"
        style={inColumn ? { ...styles.factsPanel, ...styles.factsPanelInColumn } : styles.factsPanel}
      >
        <dl style={styles.factsList}>
          {facts.map((d) => (
            <div key={d.label} style={styles.factRow}>
              <dt style={styles.factLabel}>{d.label}</dt>
              <dd style={styles.factValue}>{d.value}</dd>
            </div>
          ))}
        </dl>
      </aside>
    );

  const formatDuration = (ms: number): string => {
    const mins = Math.round(ms / 60000);
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  };

  const renderRatings = (
    ratings: PlexRating[] | undefined,
    rating: number,
    audienceRating: number,
    ratingImage?: string,
    audienceRatingImage?: string
  ) => {
    const badges = buildRatingBadges(ratings, rating, audienceRating, ratingImage, audienceRatingImage);
    return badges.map((b) => (
      <span key={b.source} style={styles.ratingBadge} title={`${b.label} rating`}>
        {b.source === "rt-critic" && <TomatoIcon />}
        {b.source === "rt-audience" && <PopcornIcon />}
        {b.source === "imdb" && <ImdbIcon />}
        {b.source === "tmdb" && <TmdbIcon />}
        {b.source === "generic" && <span style={styles.ratingLabel}>{b.label}</span>}
        {" "}{b.display}
      </span>
    ));
  };

  const buildMovieMediaDetails = (movie: PlexMovie) => {
    const details: { label: string; value: string }[] = [];
    const mediaInfo = movie.Media?.[0];
    if (!mediaInfo) return details;
    const { videoStream, audioStream } = extractStreamsForBadges(mediaInfo);
    if (mediaInfo.videoResolution || mediaInfo.videoCodec) {
      const parts = [];
      const resBadge = mediaInfo.videoResolution ? getResolutionBadge(mediaInfo.videoResolution) : null;
      if (resBadge) parts.push(resBadge);
      else if (mediaInfo.videoResolution) parts.push(mediaInfo.videoResolution.toUpperCase());
      if (mediaInfo.videoCodec) parts.push(mediaInfo.videoCodec.toUpperCase());
      const hdrBadge = getHdrBadge(videoStream, mediaInfo.videoProfile);
      if (hdrBadge) parts.push(hdrBadge);
      if (mediaInfo.bitrate) parts.push(formatBitrate(mediaInfo.bitrate));
      details.push({ label: "Video", value: parts.join(" \u00b7 ") });
    }
    if (mediaInfo.audioCodec) {
      const channelStr = mediaInfo.audioChannels > 0
        ? ` \u00b7 ${mediaInfo.audioChannels === 6 ? "5.1" : mediaInfo.audioChannels === 8 ? "7.1" : `${mediaInfo.audioChannels}ch`}`
        : "";
      const audioBadge = getAudioBadge(mediaInfo.audioCodec, mediaInfo.audioChannels, mediaInfo.audioProfile, audioStream);
      const audioLabel = audioBadge
        ? `${mediaInfo.audioCodec.toUpperCase()}${channelStr} \u00b7 ${audioBadge}`
        : `${mediaInfo.audioCodec.toUpperCase()}${channelStr}`;
      details.push({ label: "Audio", value: audioLabel });
    }
    return details;
  };

  // ── Movie ──
  if (item.type === "movie") {
    const movie = item as PlexMovie;
    const movieMediaDetails = buildMovieMediaDetails(movie);
    return (
      <>
        {renderBackdrop(movie.art, movie.thumb)}

        <div style={{
          ...(mobile ? heroMobile : heroStyle),
        }}>
          {/* A · Cinema: the backdrop carries the page; the poster only
              stands in when there is no art (and on phones). */}
          {(mobile || !movie.art) && (
            <HeroPoster
              src={posterUrl(movie.thumb)}
              title={movie.title}
              style={{
                ...styles.heroPoster,
                width: mobile ? "160px" : bp === "large" ? "280px" : "240px",
                ...(mobile ? { alignSelf: "center" } : {}),
              }}
            />
          )}
          <div style={{
            ...styles.heroInfo,
            ...(mobile ? { alignItems: "center" } : styles.cinemaInfo),
          }}>
            <h1 style={{
              ...styles.heroTitle,
              ...(mobile ? { fontSize: "1.6rem" } : styles.cinemaTitle),
              ...(mobile ? { textAlign: "center" } : {}),
            }}>{movie.title}</h1>
            <div
              data-testid="hero-meta-row"
              style={{
                ...styles.metaRow,
                ...(mobile ? { justifyContent: "center" } : {}),
              }}
            >
              {movie.year && <span>{String(movie.year)}</span>}
              {movie.contentRating && typeof movie.contentRating === "string" && (
                <span style={styles.rating}>{movie.contentRating}</span>
              )}
              {movie.duration && <span>{formatDuration(movie.duration)}</span>}
              {renderRatings(
                movie.Rating,
                movie.rating,
                movie.audienceRating,
                movie.ratingImage,
                movie.audienceRatingImage
              )}
            </div>
            {movie.Genre && movie.Genre.length > 0 && (
              <div data-testid="hero-genre-row" style={styles.genreRow}>
                {movie.Genre.map((g) => (
                  <span key={g.tag} style={styles.genreTag}>{g.tag}</span>
                ))}
              </div>
            )}
            {movie.tagline && typeof movie.tagline === "string" && (
              <p style={styles.tagline}>{movie.tagline}</p>
            )}
            <div style={{
              ...styles.buttonRow,
              ...(mobile ? { justifyContent: "center" } : {}),
            }}>
              {movie.viewOffset && movie.viewOffset > 0 ? (
                <>
                  <button
                    onClick={() => play(movie.ratingKey)}
                    style={styles.playButton}
                  >
                    &#9654; Resume from {formatResumeTime(movie.viewOffset)}
                  </button>
                  <button
                    onClick={() => play(movie.ratingKey, { offset: 0 })}
                    style={styles.secondaryButton}
                  >
                    Play from Beginning
                  </button>
                </>
              ) : (
                <button
                  onClick={() => play(movie.ratingKey)}
                  style={styles.playButton}
                >
                  &#9654; Play
                </button>
              )}
              <WatchTogetherButton
                ratingKey={movie.ratingKey}
                title={movie.title}
                mediaType="movie"
              />
              <WatchedToggleButton
                ratingKey={movie.ratingKey}
                isWatched={(movie.viewCount ?? 0) > 0}
                onToggled={refreshItem}
              />
              {watchlistButton}
              <DownloadButton item={movie} />
              {serverUri && serverToken && (
                <button
                  type="button"
                  onClick={() => setShowFileInfo(true)}
                  style={styles.fixMatchButton}
                  title="File path, streams and Plex match"
                >
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                  File Info
                </button>
              )}
              {showFileInfo && serverUri && serverToken && createPortal(
                <FileInfoDialog
                  serverUri={serverUri}
                  serverToken={serverToken}
                  ratingKey={movie.ratingKey}
                  title={movie.title}
                  onClose={() => setShowFileInfo(false)}
                />,
                document.body,
              )}
              {editButton(movie)}
              {isAdmin && (
                <button
                  onClick={onFixMatch}
                  style={styles.fixMatchButton}
                  title="Fix Match"
                >
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    <circle cx={11} cy={11} r={8} />
                    <line x1={21} y1={21} x2={16.65} y2={16.65} />
                  </svg>
                  Fix Match
                </button>
              )}
            </div>
            {movie.summary && (
              <p style={{
                ...styles.summary,
                maxWidth: bp === "large" ? "1000px" : "800px",
                marginTop: "0.25rem",
              }}>{decodeHtmlEntities(movie.summary)}</p>
            )}
            {mobile ? renderFactsInline(movieMediaDetails) : !factsBeside && renderFactsPanel(movieMediaDetails, true)}
            {serverUri && serverToken && (
              <button
                onClick={openSubtitleSearch}
                style={styles.subtitleSearchButton}
              >
                <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  <circle cx={11} cy={11} r={8} />
                  <line x1={21} y1={21} x2={16.65} y2={16.65} />
                </svg>
                Search &amp; Download Subtitles
              </button>
            )}
            {showSubtitleSearch && serverUri && serverToken && createPortal(
              <div style={styles.subtitlePanelOverlay} onClick={closeSubtitleSearch}>
                <div style={styles.subtitlePanelContainer} onClick={(e) => e.stopPropagation()}>
                  <SubtitleSearchPanel
                    variant="modal"
                    serverUri={serverUri}
                    serverToken={serverToken}
                    ratingKey={movie.ratingKey}
                    subtitleTracks={displayedSubtitleTracks(movie.Media?.[0]?.Part?.[0]?.Stream?.filter((s) => s.streamType === 3) ?? [])}
                    onSelectTrack={(id) => handleSelectSubtitleTrack(movie.Media?.[0]?.Part?.[0]?.id, id)}
                    selectedSubtitleId={resolveSelectedSubtitleId(displayedSubtitleTracks(movie.Media?.[0]?.Part?.[0]?.Stream?.filter((s) => s.streamType === 3) ?? []))}
                    onSubtitleDownloaded={() => handleSubtitleDownloaded(movie.ratingKey, movie.Media?.[0]?.Part?.[0]?.id, displayedSubtitleTracks(movie.Media?.[0]?.Part?.[0]?.Stream?.filter((s) => s.streamType === 3) ?? []))}
                    onClose={closeSubtitleSearch}
                  />
                </div>
              </div>,
              document.body,
            )}
          </div>
          {!mobile && factsBeside && renderFactsPanel(movieMediaDetails)}
        </div>
      </>
    );
  }

  // ── Show ──
  if (item.type === "show") {
    const show = item as PlexShow;
    return (
      <>
        {renderBackdrop(show.art, show.thumb)}

        <div style={{
          ...(mobile ? heroMobile : heroStyle),
        }}>
          {/* A · Cinema: the backdrop carries the page; the poster only
              stands in when there is no art (and on phones). */}
          {(mobile || !show.art) && (
            <HeroPoster
              src={posterUrl(show.thumb)}
              title={show.title}
              style={{
                ...styles.heroPoster,
                width: mobile ? "160px" : bp === "large" ? "280px" : "240px",
                ...(mobile ? { alignSelf: "center" } : {}),
              }}
            />
          )}
          <div style={{
            ...styles.heroInfo,
            ...(mobile ? { alignItems: "center" } : styles.cinemaInfo),
          }}>
            <h1 style={{
              ...styles.heroTitle,
              ...(mobile ? { fontSize: "1.6rem" } : styles.cinemaTitle),
              ...(mobile ? { textAlign: "center" } : {}),
            }}>{show.title}</h1>
            <div
              data-testid="hero-meta-row"
              style={{
                ...styles.metaRow,
                ...(mobile ? { justifyContent: "center" } : {}),
              }}
            >
              {show.year && <span>{String(show.year)}</span>}
              {show.contentRating && typeof show.contentRating === "string" && (
                <span style={styles.rating}>{show.contentRating}</span>
              )}
              <span>
                {show.childCount} season{show.childCount !== 1 ? "s" : ""}
              </span>
              <span>{show.leafCount} episodes</span>
              {renderRatings(
                show.Rating,
                show.rating,
                show.audienceRating,
                show.ratingImage,
                show.audienceRatingImage
              )}
            </div>
            {show.Genre && show.Genre.length > 0 && (
              <div data-testid="hero-genre-row" style={styles.genreRow}>
                {show.Genre.map((g) => (
                  <span key={g.tag} style={styles.genreTag}>{g.tag}</span>
                ))}
              </div>
            )}
            {(isAdmin || watchlistButton) && (
              <div style={{
                ...styles.buttonRow,
                ...(mobile ? { justifyContent: "center" } : {}),
              }}>
                {watchlistButton}
                {editButton(show)}
                {isAdmin && <button
                  onClick={onFixMatch}
                  style={styles.fixMatchButton}
                  title="Fix Match"
                >
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    <circle cx={11} cy={11} r={8} />
                    <line x1={21} y1={21} x2={16.65} y2={16.65} />
                  </svg>
                  Fix Match
                </button>}
              </div>
            )}
            {show.summary && (
              <p style={{
                ...styles.summary,
                maxWidth: bp === "large" ? "1000px" : "800px",
                marginTop: "0.25rem",
              }}>{decodeHtmlEntities(show.summary)}</p>
            )}
          </div>
        </div>
      </>
    );
  }

  // ── Season ──
  if (item.type === "season") {
    const season = item as PlexSeason;
    const bgArt = parentShow?.art;
    return (
      <>
        {renderBackdrop(bgArt, season.parentThumb || season.thumb)}

        <div style={{
          ...(mobile ? heroMobile : heroStyle),
          opacity: seasonFading ? 0 : 1,
          transition: "opacity 0.15s ease",
        }}>
          <HeroPoster
            src={posterUrl(season.thumb)}
            title={season.title}
            style={{
              ...styles.heroPoster,
              width: mobile ? "160px" : bp === "large" ? "240px" : "200px",
              ...(mobile ? { alignSelf: "center" } : {}),
            }}
          />
          {singleSeason && parentShow ? (
            <div style={{
              ...styles.heroInfo,
              ...(mobile ? { alignItems: "center" } : styles.cinemaInfo),
            }}>
              <h1 style={{
                ...styles.heroTitle,
                ...(mobile ? { fontSize: "1.6rem" } : styles.cinemaTitle),
                ...(mobile ? { textAlign: "center" } : {}),
              }}>{parentShow.title}</h1>
              <div
                data-testid="hero-meta-row"
                style={{
                  ...styles.metaRow,
                  ...(mobile ? { justifyContent: "center" } : {}),
                }}
              >
                {parentShow.year && <span>{String(parentShow.year)}</span>}
                {parentShow.contentRating && typeof parentShow.contentRating === "string" && (
                  <span style={styles.rating}>{parentShow.contentRating}</span>
                )}
                <span>{season.title}</span>
                <span>{season.leafCount} episode{season.leafCount !== 1 ? "s" : ""}</span>
                {season.viewedLeafCount > 0 && (
                  <span>
                    {season.viewedLeafCount === season.leafCount
                      ? "All watched"
                      : `${season.viewedLeafCount} watched`}
                  </span>
                )}
                {renderRatings(
                  parentShow.Rating,
                  parentShow.rating,
                  parentShow.audienceRating,
                  parentShow.ratingImage,
                  parentShow.audienceRatingImage
                )}
              </div>
              {parentShow.Genre && parentShow.Genre.length > 0 && (
                <div data-testid="hero-genre-row" style={styles.genreRow}>
                  {parentShow.Genre.map((g) => (
                    <span key={g.tag} style={styles.genreTag}>{g.tag}</span>
                  ))}
                </div>
              )}
              {(onEdit || watchlistButton) && (
                <div style={{ ...styles.buttonRow, ...(mobile ? { justifyContent: "center" } : {}) }}>
                  {watchlistButton}
                  {editButton(parentShow, "Edit Show")}
                  {editButton(season, "Edit Season")}
                </div>
              )}
              {(parentShow.summary || season.summary) && (
                <p style={{
                  ...styles.summary,
                  maxWidth: bp === "large" ? "1000px" : "800px",
                  marginTop: "0.25rem",
                  ...(mobile ? { textAlign: "center" } : {}),
                }}>{decodeHtmlEntities(parentShow.summary || season.summary)}</p>
              )}
            </div>
          ) : (
          <div style={{
            ...styles.heroInfo,
            ...(mobile ? { alignItems: "center" } : styles.cinemaInfo),
          }}>
            <button
              onClick={() => navigate(`/item/${season.parentRatingKey}`)}
              style={styles.showLink}
            >
              {season.parentTitle}
            </button>
            <h1 style={{
              ...styles.heroTitle,
              fontSize: mobile ? "1.6rem" : bp === "large" ? "2.4rem" : "2rem",
              ...(mobile ? { textAlign: "center" } : {}),
            }}>
              {season.title}
            </h1>
            <div style={{
              ...styles.metaRow,
              ...(mobile ? { justifyContent: "center" } : {}),
            }}>
              <span>{season.leafCount} episode{season.leafCount !== 1 ? "s" : ""}</span>
              {season.viewedLeafCount > 0 && (
                <span>
                  {season.viewedLeafCount === season.leafCount
                    ? "All watched"
                    : `${season.viewedLeafCount} watched`}
                </span>
              )}
            </div>
            {(onEdit || watchlistButton) && (
              <div style={{ ...styles.buttonRow, ...(mobile ? { justifyContent: "center" } : {}) }}>
                {watchlistButton}
                {editButton(season)}
              </div>
            )}
            {season.summary && (
              <p style={{
                ...styles.summary,
                maxWidth: bp === "large" ? "800px" : "650px",
                ...(mobile ? { textAlign: "center" } : {}),
              }}>{decodeHtmlEntities(season.summary)}</p>
            )}
          </div>
          )}
        </div>
      </>
    );
  }

  // ── Episode ──
  if (item.type === "episode") {
    const ep = item as PlexEpisode;
    const mediaInfo = ep.Media?.[0];
    const epThumbSrc = ep.thumb ? posterUrl(ep.thumb) : ""; // caller can override if needed

    const mediaDetails: { label: string; value: string }[] = [];
    if (ep.Director && ep.Director.length > 0) {
      mediaDetails.push({ label: "Directed by", value: ep.Director.map((d) => d.tag).join(", ") });
    }
    if (ep.Writer && ep.Writer.length > 0) {
      mediaDetails.push({ label: "Written by", value: ep.Writer.map((w) => w.tag).join(", ") });
    }
    if (mediaInfo) {
      const { videoStream, audioStream } = extractStreamsForBadges(mediaInfo);
      if (mediaInfo.videoResolution || mediaInfo.videoCodec) {
        const parts = [];
        const resBadge = mediaInfo.videoResolution ? getResolutionBadge(mediaInfo.videoResolution) : null;
        if (resBadge) parts.push(resBadge);
        else if (mediaInfo.videoResolution) parts.push(mediaInfo.videoResolution.toUpperCase());
        if (mediaInfo.videoCodec) parts.push(mediaInfo.videoCodec.toUpperCase());
        const hdrBadge = getHdrBadge(videoStream, mediaInfo.videoProfile);
        if (hdrBadge) parts.push(hdrBadge);
        if (mediaInfo.bitrate) parts.push(formatBitrate(mediaInfo.bitrate));
        mediaDetails.push({ label: "Video", value: parts.join(" \u00b7 ") });
      }
      if (mediaInfo.audioCodec) {
        const channelStr = mediaInfo.audioChannels > 0
          ? ` \u00b7 ${mediaInfo.audioChannels === 6 ? "5.1" : mediaInfo.audioChannels === 8 ? "7.1" : `${mediaInfo.audioChannels}ch`}`
          : "";
        const audioBadge = getAudioBadge(mediaInfo.audioCodec, mediaInfo.audioChannels, mediaInfo.audioProfile, audioStream);
        const audioLabel = audioBadge
          ? `${mediaInfo.audioCodec.toUpperCase()}${channelStr} \u00b7 ${audioBadge}`
          : `${mediaInfo.audioCodec.toUpperCase()}${channelStr}`;
        mediaDetails.push({ label: "Audio", value: audioLabel });
      }
    }

    return (
      <>
        {renderBackdrop(ep.grandparentArt || ep.art, ep.thumb)}

        <div style={{
          ...(mobile ? heroMobile : heroStyle),
        }}>
          <HeroPoster
            src={epThumbSrc}
            title={ep.title}
            style={{
              ...styles.episodeHeroThumb,
              width: mobile ? "100%" : bp === "large" ? "480px" : "420px",
              maxWidth: mobile ? "100%" : undefined,
            }}
          />
          <div style={{
            ...styles.heroInfo,
            gap: "0.75rem",
            minWidth: 0,
            flex: 1,
            ...(mobile ? { alignItems: "center" } : styles.cinemaInfo),
          }}>
            <div style={{
              display: "flex",
              gap: "0.25rem",
              alignItems: "center",
              ...(mobile ? { justifyContent: "center" } : {}),
            }}>
              <button
                onClick={() => navigate(`/item/${ep.grandparentRatingKey}`)}
                style={styles.showLink}
              >
                {ep.grandparentTitle}
              </button>
              <span style={{ color: "var(--text-secondary)", fontSize: "0.9rem" }}>&rsaquo;</span>
              <button
                onClick={() => navigate(`/item/${ep.parentRatingKey}`)}
                style={styles.showLink}
              >
                {ep.parentTitle}
              </button>
            </div>
            <h1 style={{
              ...styles.heroTitle,
              ...(mobile ? { fontSize: "1.6rem" } : styles.cinemaTitle),
              ...(mobile ? { textAlign: "center" } : {}),
            }}>{ep.title}</h1>
            <div style={{
              ...styles.metaRow,
              ...(mobile ? { justifyContent: "center" } : {}),
            }}>
              <span>
                S{String(ep.parentIndex).padStart(2, "0")}E
                {String(ep.index).padStart(2, "0")}
              </span>
              {ep.originallyAvailableAt && typeof ep.originallyAvailableAt === "string" && (
                <span>{ep.originallyAvailableAt}</span>
              )}
              {ep.duration && <span>{formatDuration(ep.duration)}</span>}
              {ep.contentRating && typeof ep.contentRating === "string" && (
                <span style={styles.rating}>{ep.contentRating}</span>
              )}
              {renderRatings(
                ep.Rating,
                ep.rating ?? 0,
                ep.audienceRating ?? 0,
                ep.ratingImage,
                ep.audienceRatingImage
              )}
            </div>

            {ep.summary && (
              <p style={{
                ...styles.summary,
                maxWidth: bp === "large" ? "800px" : "650px",
              }}>{decodeHtmlEntities(ep.summary)}</p>
            )}

            <div style={{
              ...styles.buttonRow,
              marginTop: "0.5rem",
              flexWrap: "wrap",
              ...(mobile ? { justifyContent: "center" } : {}),
            }}>
              {ep.viewOffset && ep.viewOffset > 0 ? (
                <>
                  <button
                    onClick={() => play(ep.ratingKey)}
                    style={styles.playButton}
                  >
                    &#9654; Resume from {formatResumeTime(ep.viewOffset)}
                  </button>
                  <button
                    onClick={() => play(ep.ratingKey, { offset: 0 })}
                    style={styles.secondaryButton}
                  >
                    Play from Beginning
                  </button>
                </>
              ) : (
                <button
                  onClick={() => play(ep.ratingKey)}
                  style={styles.playButton}
                >
                  &#9654; Play
                </button>
              )}
              <WatchTogetherButton
                ratingKey={ep.ratingKey}
                title={`${ep.grandparentTitle} \u2014 ${ep.title}`}
                mediaType="episode"
              />
              <WatchedToggleButton
                ratingKey={ep.ratingKey}
                isWatched={(ep.viewCount ?? 0) > 0}
                onToggled={refreshItem}
              />
              {watchlistButton}
              <DownloadButton item={ep} />
              {serverUri && serverToken && (
                <button
                  type="button"
                  onClick={() => setShowFileInfo(true)}
                  style={styles.fixMatchButton}
                  title="File path, streams and Plex match"
                >
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                  File Info
                </button>
              )}
              {editButton(ep)}
              {showFileInfo && serverUri && serverToken && createPortal(
                <FileInfoDialog
                  serverUri={serverUri}
                  serverToken={serverToken}
                  ratingKey={ep.ratingKey}
                  title={ep.title}
                  onClose={() => setShowFileInfo(false)}
                />,
                document.body,
              )}
            </div>

            {mobile ? renderFactsInline(mediaDetails) : !factsBeside && renderFactsPanel(mediaDetails, true)}
            {serverUri && serverToken && (
              <button
                onClick={openSubtitleSearch}
                style={styles.subtitleSearchButton}
              >
                <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                  <circle cx={11} cy={11} r={8} />
                  <line x1={21} y1={21} x2={16.65} y2={16.65} />
                </svg>
                Search &amp; Download Subtitles
              </button>
            )}
            {showSubtitleSearch && serverUri && serverToken && createPortal(
              <div style={styles.subtitlePanelOverlay} onClick={closeSubtitleSearch}>
                <div style={styles.subtitlePanelContainer} onClick={(e) => e.stopPropagation()}>
                  <SubtitleSearchPanel
                    variant="modal"
                    serverUri={serverUri}
                    serverToken={serverToken}
                    ratingKey={ep.ratingKey}
                    subtitleTracks={displayedSubtitleTracks(ep.Media?.[0]?.Part?.[0]?.Stream?.filter((s) => s.streamType === 3) ?? [])}
                    onSelectTrack={(id) => handleSelectSubtitleTrack(ep.Media?.[0]?.Part?.[0]?.id, id)}
                    selectedSubtitleId={resolveSelectedSubtitleId(displayedSubtitleTracks(ep.Media?.[0]?.Part?.[0]?.Stream?.filter((s) => s.streamType === 3) ?? []))}
                    onSubtitleDownloaded={() => handleSubtitleDownloaded(ep.ratingKey, ep.Media?.[0]?.Part?.[0]?.id, displayedSubtitleTracks(ep.Media?.[0]?.Part?.[0]?.Stream?.filter((s) => s.streamType === 3) ?? []))}
                    onClose={closeSubtitleSearch}
                  />
                </div>
              </div>,
              document.body,
            )}
          </div>
          {!mobile && factsBeside && renderFactsPanel(mediaDetails)}
        </div>
      </>
    );
  }

  return null;
}

const styles: Record<string, React.CSSProperties> = {
  ...detailStyles,
  // aspectRatio matches the 780x440 dimensions requested via the episode
  // branch's posterUrl override (ItemDetail.tsx) — reserves the box so the
  // thumb's arrival doesn't grow the hero row height (prexu-xl4l).
  episodeHeroThumb: {
    width: "360px",
    aspectRatio: "780 / 440",
    borderRadius: "10px",
    boxShadow: "0 6px 30px rgba(0,0,0,0.6)",
    flexShrink: 0,
    objectFit: "cover",
  },
  factsInline: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "var(--space-1)",
    marginTop: "var(--space-2)",
  },
  factInline: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
  },
  factInlineLabel: {
    fontWeight: 600,
    color: "var(--text-1)",
  },
  factsPanel: {
    marginLeft: "auto",
    alignSelf: "flex-end",
    width: "320px",
    flexShrink: 0,
    padding: "var(--space-4)",
    background: "color-mix(in srgb, var(--bg-1) 92%, transparent)",
    border: "1px solid var(--border)",
    borderRadius: "var(--r-card)",
    boxSizing: "border-box",
  },
  factsPanelInColumn: {
    marginLeft: 0,
    alignSelf: "flex-start",
    width: "auto",
    minWidth: "260px",
    maxWidth: "420px",
  },
  factsList: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-3)",
    margin: 0,
  },
  factRow: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  factLabel: {
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "var(--text-3)",
  },
  factValue: {
    margin: 0,
    fontSize: "var(--fs-body)",
    color: "var(--text-1)",
    overflowWrap: "anywhere",
  },
  rating: {
    border: "1px solid var(--text-secondary)",
    padding: "1px 6px",
    borderRadius: "3px",
    fontSize: "0.9rem",
  },
  genreRow: {
    display: "flex",
    gap: "0.5rem",
    flexWrap: "wrap",
  },
  genreTag: {
    background: "rgba(255,255,255,0.1)",
    color: "var(--text-secondary)",
    fontSize: "0.85rem",
    padding: "4px 12px",
    borderRadius: "14px",
  },
  tagline: {
    fontStyle: "italic",
    color: "var(--text-secondary)",
    fontSize: "1rem",
  },
  buttonRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "0.85rem",
    marginTop: "0.75rem",
    alignItems: "center",
  },
  playButton: {
    whiteSpace: "nowrap",
    flexShrink: 0,
    background: "var(--accent)",
    color: "var(--on-accent)",
    fontSize: "1rem",
    fontWeight: 600,
    padding: "0.6rem 1.5rem",
    borderRadius: "8px",
    width: "fit-content",
  },
  secondaryButton: {
    whiteSpace: "nowrap",
    flexShrink: 0,
    background: "rgba(255,255,255,0.12)",
    color: "var(--text-primary)",
    fontSize: "0.9rem",
    fontWeight: 500,
    padding: "0.5rem 1.25rem",
    borderRadius: "8px",
    border: "1px solid rgba(255,255,255,0.15)",
    cursor: "pointer",
    width: "fit-content",
  },
  fixMatchButton: {
    whiteSpace: "nowrap",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "0.35rem",
    background: "transparent",
    color: "var(--text-secondary)",
    border: "1px solid var(--border)",
    fontSize: "0.8rem",
    padding: "0.4rem 0.75rem",
    borderRadius: "8px",
    cursor: "pointer",
  },
  showLink: {
    background: "transparent",
    color: "var(--accent)",
    fontSize: "0.9rem",
    padding: 0,
    textAlign: "left",
  },
  summary: {
    color: "var(--text-secondary)",
    fontSize: "0.95rem",
    lineHeight: 1.6,
    maxWidth: "800px",
  },
  ratingBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    background: "rgba(255,255,255,0.1)",
    padding: "4px 12px",
    borderRadius: "4px",
    fontSize: "0.85rem",
  },
  ratingLabel: {
    fontWeight: 600,
    color: "var(--accent)",
    fontSize: "0.85rem",
  },
  subtitleSearchButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.4rem",
    padding: "0.4rem 0.8rem",
    borderRadius: "6px",
    border: "1px solid var(--border)",
    background: "rgba(255,255,255,0.08)",
    color: "var(--text-secondary)",
    fontSize: "0.85rem",
    cursor: "pointer",
    marginTop: "0.5rem",
    width: "fit-content",
  },
  subtitlePanelOverlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    zIndex: 100,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  subtitlePanelContainer: {
    width: "500px",
    maxWidth: "90vw",
    maxHeight: "80vh",
    overflow: "auto",
    borderRadius: "12px",
    background: "var(--bg-primary)",
    border: "1px solid var(--border)",
    boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
  },
};

// Memoized (prexu-xl4l), mirroring HeroSlideshow's PR #71 treatment:
// ItemDetail re-renders on every shelvesLoading/collectionLoading flip
// (PR #73's reserved-space skeletons), and ItemHeroSection's own props
// (item, artUrl, posterUrl, onFixMatch) are otherwise unchanged across
// those commits once ItemDetail.tsx stabilizes its callbacks with
// useCallback — memo() skips re-rendering (and re-diffing the whole
// hero subtree, including the subtitle modal portal) for those commits.
export default memo(ItemHeroSection);

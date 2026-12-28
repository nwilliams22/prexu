/**
 * DiscoverDetail — detail page for media NOT on the server.
 * Shows Plex metadata (or legacy TMDb details) with a request button.
 * Routes: /discover/plex/:mediaType/:plexId and /discover/:mediaType/:tmdbId
 */

import { useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useBreakpoint, isMobile, isTabletOrBelow } from "../hooks/useBreakpoint";
import { useAsyncData } from "../hooks/useAsyncData";
import { useDelayedFlag } from "../hooks/useDelayedFlag";
import { getPlexDiscoverTitle, getTmdbDiscoverTitle } from "../services/discover-detail";
import { useAuth } from "../hooks/useAuth";
import ContentRequestForm from "../components/ContentRequestForm";
import WatchlistButton from "../components/WatchlistButton";
import HorizontalRow from "../components/HorizontalRow";
import ErrorState from "../components/ErrorState";
import { detailStyles } from "../utils/detail-styles";

/** Loading/error gap before the skeleton is allowed to show — a fast,
 *  cache-warm load never flashes it (prexu-0szx.17). */
const LOADING_SKELETON_DELAY_MS = 150;

/** Format runtime in hours and minutes */
function formatRuntime(minutes: number | null): string {
  if (!minutes) return "";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function DiscoverDetail() {
  const { mediaType, tmdbId, plexId } = useParams();
  return <DiscoverDetailView key={`${plexId ? "plex" : "tmdb"}:${mediaType}:${plexId ?? tmdbId}`} />;
}

function DiscoverDetailView() {
  const { mediaType, tmdbId, plexId } = useParams<{
    mediaType: string;
    tmdbId: string;
    plexId: string;
  }>();
  const navigate = useNavigate();
  const { authToken } = useAuth();
  const [requestOpen, setRequestOpen] = useState(false);
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  const tablet = isTabletOrBelow(bp) && !mobile;

  const [hoveredCast, setHoveredCast] = useState<string | null>(null);

  const isMovie = mediaType === "movie";

  const { data: detail, isLoading, error, refresh } = useAsyncData(
    async () => {
      if (plexId && !authToken) throw new Error("Sign in to load Plex details.");
      const result = plexId
        ? await getPlexDiscoverTitle(authToken!, plexId, mediaType ?? "")
        : await getTmdbDiscoverTitle(Number(tmdbId), mediaType ?? "");
      document.title = `${result.title} - Prexu`;
      return result;
    },
    [tmdbId ?? "", plexId ?? "", mediaType ?? "", authToken ?? ""],
  );

  // Pre-show delay so a fast/cache-warm load never flashes the skeleton
  // (same pattern as ActorDetail and the AppLayout transition spinner,
  // prexu-0szx.17 / prexu-0szx.8).
  const showLoadingSkeleton = useDelayedFlag(isLoading, LOADING_SKELETON_DELAY_MS);

  if (isLoading) {
    if (!showLoadingSkeleton) return null;
    return (
      <div style={styles.container}>
        <div style={styles.skeletonHero}>
          <div className="shimmer" style={styles.skeletonPoster} />
          <div style={styles.skeletonHeroText}>
            <div className="shimmer" style={styles.skeletonTitleLine} />
            <div className="shimmer" style={styles.skeletonMetaLine} />
          </div>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div style={styles.container}>
        <ErrorState message={error ?? "Not found"} onRetry={refresh} />
      </div>
    );
  }

  const { title, overview, tagline, voteAverage, posterUrl, backdropUrl, year, seasons, episodes, status, cast, directors } = detail;
  const genres = detail.genres.join(", ");
  const runtime = formatRuntime(detail.runtime);
  const initialSelection = detail.tmdbId ? {
    id: detail.tmdbId, title, name: title, original_title: title, original_name: title,
    media_type: detail.type, release_date: year, first_air_date: year,
    overview, poster_path: detail.posterPath, backdrop_path: null, vote_average: voteAverage, popularity: 0,
  } : undefined;

  const posterWidth = mobile ? 180 : tablet ? 220 : 260;
  const artUrl = backdropUrl ?? posterUrl;
  const metaParts = [
    year,
    runtime || null,
    seasons !== null ? `${seasons} season${seasons !== 1 ? "s" : ""}` : null,
    episodes !== null ? `${episodes} episode${episodes !== 1 ? "s" : ""}` : null,
    status || null,
  ].filter(Boolean) as string[];

  return (
    <div style={styles.container}>
      {requestOpen && <ContentRequestForm
        onClose={() => setRequestOpen(false)}
        initialQuery={title}
        initialMediaType={detail.type}
        initialYear={year}
        initialSelection={initialSelection}
      />}
      {/* A · Cinema: sharp art behind the title block. It scrolls with the
          page, so no blur (BAD-639). The poster stands in, darkened, when
          TMDb has no backdrop. No art at all → no tall empty band. */}
      {artUrl && (
        <>
          <img
            src={artUrl}
            alt=""
            loading="eager"
            decoding="async"
            data-testid="discover-backdrop"
            style={
              backdropUrl
                ? detailStyles.cinemaBackdrop
                : detailStyles.cinemaBackdropFallback
            }
          />
          <div style={detailStyles.cinemaScrim} />
        </>
      )}

      <div
        data-testid="discover-hero"
        style={{
          ...styles.hero,
          ...(artUrl && !mobile ? styles.heroOverArt : {}),
          flexDirection: mobile ? "column" : "row",
          alignItems: mobile ? "center" : "flex-end",
          ...(mobile ? { textAlign: "center" as const } : {}),
        }}
      >
        {posterUrl && (
          <img
            src={posterUrl}
            alt={title}
            style={{
              ...styles.poster,
              width: posterWidth,
              height: Math.round(posterWidth * 1.5),
            }}
          />
        )}

        <div style={styles.heroInfo}>
          <p style={styles.eyebrow}>
            {isMovie ? "Movie" : "TV show"} · not on your server
          </p>
          <h1 style={styles.title}>{title}</h1>

          {tagline && <p style={styles.tagline}>{tagline}</p>}

          {(metaParts.length > 0 || voteAverage > 0) && (
            <div
              style={{
                ...styles.metaRow,
                ...(mobile ? { justifyContent: "center" } : {}),
              }}
            >
              {metaParts.map((part, i) => (
                <span key={part}>
                  {i > 0 && <span aria-hidden="true" style={styles.metaDot}>·</span>}
                  {part}
                </span>
              ))}
              {voteAverage > 0 && (
                <span style={styles.ratingBadge} aria-label={`${detail.ratingSource} rating ${voteAverage.toFixed(1)}`}>
                  ★ {voteAverage.toFixed(1)} <span style={styles.ratingLabel}>{detail.ratingSource}</span>
                </span>
              )}
            </div>
          )}

          {genres && <p style={styles.genres}>{genres}</p>}

          {directors.length > 0 && (
            <p style={styles.directorsHero}>
              Directed by {directors.join(", ")}
            </p>
          )}

          <div style={{ ...styles.actions, ...(mobile ? { justifyContent: "center" } : {}) }}>
          <button style={styles.requestButton} onClick={() => setRequestOpen(true)}>
            <svg
              width={20}
              height={20}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
            {isMovie ? "Request this movie" : "Request this show"}
          </button>
          {/* Only Plex ids can be listed; the older TMDb links carry none. */}
          {plexId && (
            <WatchlistButton
              target={{
                id: plexId,
                type: isMovie ? "movie" : "show",
                title,
                year: Number(year) || undefined,
                thumb: posterUrl ?? undefined,
              }}
            />
          )}
          </div>
        </div>
      </div>

      {/* Body content */}
      <div style={styles.body}>
        {/* Synopsis */}
        {overview && (
          <div style={styles.section}>
            <h2 style={styles.sectionTitle}>Synopsis</h2>
            <p style={styles.overview}>{overview}</p>
          </div>
        )}

        {/* Cast — horizontal scroll row like ItemDetail */}
        {cast.length > 0 && (
          <div style={styles.section}>
            <HorizontalRow title="Cast">
              {cast.map((person) => {
                const imgUrl = person.imageUrl;
                const key = `${person.id}-${person.character}`;
                const isHovered = hoveredCast === key;
                return (
                  <div
                    key={key}
                    style={styles.castCard}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      navigate(
                        `/actor/${encodeURIComponent(person.name)}`
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        navigate(
                          `/actor/${encodeURIComponent(person.name)}`
                        );
                      }
                    }}
                    onMouseEnter={() => setHoveredCast(key)}
                    onMouseLeave={() => setHoveredCast(null)}
                    onFocus={() => setHoveredCast(key)}
                    onBlur={() => setHoveredCast(null)}
                  >
                    {imgUrl ? (
                      <img
                        src={imgUrl}
                        alt={person.name}
                        loading="lazy"
                        style={{
                          ...styles.castPhoto,
                          border: isHovered ? "3px solid var(--accent)" : "3px solid transparent",
                          transform: isHovered ? "scale(1.05)" : "scale(1)",
                          transition: "border-color 0.2s ease, transform 0.2s ease",
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          ...styles.castPhotoFallback,
                          border: isHovered ? "3px solid var(--accent)" : "1px solid var(--border)",
                          transform: isHovered ? "scale(1.05)" : "scale(1)",
                          transition: "border-color 0.2s ease, transform 0.2s ease",
                        }}
                      >
                        <span style={styles.castInitials}>
                          {person.name
                            .split(/\s+/)
                            .map((p) => p[0])
                            .join("")
                            .toUpperCase()
                            .slice(0, 2)}
                        </span>
                      </div>
                    )}
                    <span style={styles.castName}>{person.name}</span>
                    {person.character && (
                      <span style={styles.castRole}>{person.character}</span>
                    )}
                  </div>
                );
              })}
            </HorizontalRow>
          </div>
        )}

        {/* Not on server notice */}
        <div style={styles.noticeBox}>
          <svg
            width={24}
            height={24}
            viewBox="0 0 24 24"
            fill="none"
            stroke="var(--text-secondary)"
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ flexShrink: 0, marginTop: 2 }}
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
          <p style={styles.noticeText}>
            This {isMovie ? "movie" : "TV show"} is not on your selected server. You can request it to be added.
          </p>
        </div>
      </div>
    </div>
  );
}

export default DiscoverDetail;

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "relative",
    width: "100%",
  },
  hero: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    gap: "var(--space-6)",
    padding: "var(--shell-float-clear) var(--page-gutter) var(--space-6)",
    boxSizing: "border-box",
  },
  /** Over art: fill the backdrop and sit at its lower edge. */
  heroOverArt: {
    minHeight: "72vh",
  },
  poster: {
    borderRadius: "var(--r-card)",
    objectFit: "cover",
    boxShadow: "0 12px 40px rgb(0 0 0 / 0.5)",
    border: "1px solid var(--border)",
    flexShrink: 0,
  },
  heroInfo: {
    flex: 1,
    minWidth: 0,
    maxWidth: "760px",
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-3)",
  },
  eyebrow: {
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "var(--accent)",
    margin: 0,
  },
  title: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-title)",
    fontWeight: "var(--fw-display)",
    letterSpacing: "-0.01em",
    lineHeight: 1.1,
    margin: 0,
    color: "var(--text-1)",
  },
  tagline: {
    fontSize: "var(--fs-body)",
    fontStyle: "italic",
    color: "var(--text-2)",
    margin: 0,
  },
  metaRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "var(--space-2)",
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
  },
  metaDot: {
    marginRight: "var(--space-2)",
    color: "var(--text-3)",
  },
  ratingBadge: {
    display: "inline-flex",
    alignItems: "center",
    gap: "var(--space-1)",
    padding: "var(--space-1) var(--space-2)",
    borderRadius: "var(--r-sm)",
    background: "var(--bg-3)",
    border: "1px solid var(--border)",
    color: "var(--text-1)",
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
  },
  ratingLabel: {
    color: "var(--text-2)",
    fontWeight: 600,
  },
  genres: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
    margin: 0,
  },
  directorsHero: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
    margin: 0,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "var(--space-3)",
    marginTop: "var(--space-2)",
  },
  requestButton: {
    display: "inline-flex",
    alignItems: "center",
    gap: "var(--space-2)",
    padding: "var(--space-3) var(--space-5)",
    fontSize: "var(--fs-body)",
    fontWeight: 700,
    whiteSpace: "nowrap",
    borderRadius: "var(--r-btn)",
    border: "none",
    background: "var(--accent)",
    color: "var(--on-accent)",
    cursor: "pointer",
  },
  body: {
    position: "relative",
    zIndex: 1,
    padding: "var(--space-5) var(--page-gutter) var(--space-7)",
  },
  section: {
    marginBottom: "var(--space-7)",
  },
  sectionTitle: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-section)",
    fontWeight: "var(--fw-display)",
    color: "var(--text-1)",
    margin: "0 0 var(--space-4) 0",
  },
  overview: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
    lineHeight: 1.7,
    maxWidth: "760px",
    margin: 0,
  },
  // Cast — matching ItemDetail sizes
  castCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    width: "200px",
    cursor: "pointer",
    flexShrink: 0,
    gap: "var(--space-2)",
  },
  castPhoto: {
    width: "180px",
    height: "180px",
    borderRadius: "50%",
    objectFit: "cover",
    background: "var(--bg-secondary)",
  },
  castPhotoFallback: {
    width: "180px",
    height: "180px",
    borderRadius: "50%",
    background: "var(--bg-card)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  castInitials: {
    fontSize: "var(--fs-section)",
    fontWeight: 600,
    color: "var(--text-secondary)",
  },
  castName: {
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    color: "var(--text-1)",
    textAlign: "center",
    lineHeight: 1.3,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical" as never,
    maxWidth: "100%",
  },
  castRole: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-secondary)",
    textAlign: "center",
    lineHeight: 1.3,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical" as never,
    maxWidth: "100%",
  },
  noticeBox: {
    display: "flex",
    alignItems: "flex-start",
    gap: "var(--space-3)",
    padding: "var(--space-4) var(--space-5)",
    background: "var(--bg-card)",
    borderRadius: "var(--r-card)",
    border: "1px solid var(--border)",
    marginTop: "var(--space-4)",
  },
  noticeText: {
    fontSize: "var(--fs-body)",
    color: "var(--text-2)",
    margin: 0,
    lineHeight: 1.5,
  },
  skeletonHero: {
    display: "flex",
    gap: "var(--space-6)",
    padding: "var(--shell-float-clear) var(--page-gutter) var(--space-6)",
  },
  skeletonPoster: {
    width: 260,
    height: 390,
    borderRadius: "var(--r-card)",
    flexShrink: 0,
  },
  skeletonHeroText: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-4)",
    justifyContent: "flex-end",
  },
  skeletonTitleLine: {
    height: "var(--fs-title)",
    width: "60%",
    borderRadius: "var(--r-sm)",
  },
  skeletonMetaLine: {
    height: "var(--fs-subsection)",
    width: "40%",
    borderRadius: "var(--r-sm)",
  },
};

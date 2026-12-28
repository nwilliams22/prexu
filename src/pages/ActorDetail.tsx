import { useState, useMemo } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { useBreakpoint, isMobile, isTabletOrBelow } from "../hooks/useBreakpoint";
import { useScrollRestoration } from "../hooks/useScrollRestoration";
import { useTmdbPersonData } from "../hooks/useTmdbPersonData";
import { usePlexActorMedia } from "../hooks/usePlexActorMedia";
import { usePlexPersonData } from "../hooks/usePlexPersonData";
import { pickKnownFor } from "../services/plex-people";
import { useFrequentCollaborators } from "../hooks/useFrequentCollaborators";
import { useDelayedFlag } from "../hooks/useDelayedFlag";
import { findActorServerItem } from "../utils/actor-server-match";
import { calcAge, getYear } from "../utils/actor-helpers";
import { getImageUrl } from "../services/plex-library";
import { useBackdropWidth } from "../hooks/useBackdropWidth";
import { backdropHeightFor } from "../services/plex-library/images";
import { getTmdbImageUrl, type TmdbCreditEntry } from "../services/tmdb";
import HorizontalRow from "../components/HorizontalRow";
import PosterCard from "../components/PosterCard";
import { watchlistGuid } from "../services/plex-watchlist";
import SkeletonCard from "../components/SkeletonCard";
import ErrorState from "../components/ErrorState";
import ActorCreditsSection, { type FilmographyEntry } from "../components/actor/ActorCreditsSection";
import ActorCollaboratorsSection from "../components/actor/ActorCollaboratorsSection";
import type { PlexMediaItem } from "../types/library";
import { getInitials, formatDate } from "../utils/text-format";
import { isWatched } from "../utils/media-helpers";
import { detailStyles } from "../utils/detail-styles";

/** Loading/error gap before the skeleton is allowed to show — a fast,
 *  cache-warm load never flashes it (prexu-0szx.17). */
const LOADING_SKELETON_DELAY_MS = 150;

function ActorDetail() {
  const { actorName } = useParams<{ actorName: string }>();
  // None of the actor data hooks expose a retry/refresh
  // callback — bumping this key remounts ActorDetailView from scratch,
  // which re-runs both hooks' fetch effects as a full retry.
  const [retryNonce, setRetryNonce] = useState(0);

  if (!actorName) return null;

  return (
    <ActorDetailView
      // Keyed on the name too: navigating from one actor to another reuses
      // this route element, and every hook must start clean for the new
      // person instead of keeping the previous person's credits.
      key={`${actorName}\u0000${retryNonce}`}
      actorName={actorName}
      onRetry={() => setRetryNonce((n) => n + 1)}
    />
  );
}

function ActorDetailView({
  actorName,
  onRetry,
}: {
  actorName: string;
  onRetry: () => void;
}) {
  const { server, authToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const bp = useBreakpoint();
  const mobile = isMobile(bp);
  const tablet = isTabletOrBelow(bp) && !mobile;
  useScrollRestoration();
  // Hero art at display size, not a fixed 1920x1080 (BAD-677).
  const backdropW = useBackdropWidth();

  const thumbPath = (location.state as { thumb?: string } | null)?.thumb;

  const [bioExpanded, setBioExpanded] = useState(false);

  // Set document title
  document.title = `${actorName} - Prexu`;

  // ── Data hooks ──
  // Plex first: the server's own items and Plex's person metadata need no
  // relay. TMDb (via the relay) only fills gaps when it is configured.
  const tmdb = useTmdbPersonData(actorName);
  const plexPerson = usePlexPersonData(authToken, actorName);
  const plexKnownFor = useMemo(() => pickKnownFor(plexPerson.credits), [plexPerson.credits]);
  const extraTitles = useMemo(
    () =>
      plexKnownFor.length > 0
        ? plexKnownFor.map((c) => c.title)
        : tmdb.knownFor.map((c) => c.title ?? c.name ?? ""),
    [plexKnownFor, tmdb.knownFor],
  );
  const plex = usePlexActorMedia(
    server?.uri,
    server?.accessToken,
    actorName,
    extraTitles,
    // Plex's filmography is preferred, so once it has answered with credits
    // the follow-up title searches need nothing from TMDb. Waiting on the
    // relay here held them back by up to its 5 s probe timeout (BAD-712).
    !plexPerson.isLoading && (plexKnownFor.length > 0 || !tmdb.isLoading),
  );
  const collaborators = useFrequentCollaborators(
    actorName,
    tmdb.knownFor,
    plex.serverItemMap,
    !plex.isLoading,
  );

  // Only the on-server query gates the page; person details fill in later.
  const isLoading = plex.isLoading;
  const hasServerItems = plex.movies.length > 0 || plex.shows.length > 0;
  const error = hasServerItems ? null : plex.error;
  const detailsLoading = plexPerson.isLoading || tmdb.isLoading;
  const showLoadingSkeleton = useDelayedFlag(isLoading, LOADING_SKELETON_DELAY_MS);

  const person = plexPerson.person;
  const tmdbDetail = tmdb.personDetail;

  // Photo: the role-tag thumb we were linked with (it is known at once, and
  // is the same Plex person image the cast card showed), then the Plex
  // person photo, then TMDb. Preferring the lookup result instead swapped
  // the photo in place once plex.tv answered (BAD-712).
  // External Plex/TMDb image URLs go through the server's photo transcoder,
  // as role-tag thumbs already do, so they load like every other image.
  const viaServer = (url: string | null, w: number, h: number) =>
    url ? (server ? getImageUrl(server.uri, server.accessToken, url, w, h) : url) : null;
  const plexPersonPhoto = viaServer(person?.thumb ?? null, 440, 440);
  const plexPhotoUrl =
    thumbPath && server
      ? getImageUrl(server.uri, server.accessToken, thumbPath, 440, 440)
      : null;
  const tmdbPhotoUrl = tmdbDetail?.profile_path
    ? getTmdbImageUrl(tmdbDetail.profile_path, "w500")
    : null;
  const photoUrl = plexPhotoUrl ?? plexPersonPhoto ?? tmdbPhotoUrl;

  const posterUrl = (path?: string) =>
    path && server
      ? getImageUrl(server.uri, server.accessToken, path, 300, 450)
      : "";

  const photoSize = mobile ? 140 : tablet ? 200 : 260;

  const findServerItem = (title: string, type: string, year: number | null, plexId?: string) =>
    findActorServerItem(plex.serverIdMap, [...plex.movies, ...plex.shows], { title, type, year, plexId });

  // Filmography: Plex's credits when Plex knows the person, else TMDb's.
  const filmography = useMemo<FilmographyEntry[]>(() => {
    const serverItem = (title: string, type: string, year: number | null, plexId?: string) =>
      findActorServerItem(plex.serverIdMap, [...plex.movies, ...plex.shows], { title, type, year, plexId });
    if (plexPerson.credits.length > 0) {
      return plexPerson.credits.map((c) => ({
        key: `plex-${c.id}`,
        title: c.title,
        year: c.year ?? 0,
        role: c.role,
        serverItem: serverItem(c.title, c.type, c.year, c.id),
        discoverPath: `/discover/plex/${c.type}/${encodeURIComponent(c.id)}`,
      }));
    }
    const seen = new Set<string>();
    return tmdb.credits
      .filter((c) => c.character)
      .filter((c) => {
        const key = `${c.media_type}-${c.id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((c) => {
        const title = c.title ?? c.name ?? "";
        return {
          key: `tmdb-${c.id}-${c.media_type}`,
          title,
          year: getYear(c.release_date ?? c.first_air_date),
          role: c.character ?? null,
          serverItem: serverItem(title, c.media_type, getYear(c.release_date ?? c.first_air_date)),
          discoverPath: `/discover/${c.media_type}/${c.id}`,
        };
      });
  }, [plexPerson.credits, tmdb.credits, plex.serverIdMap, plex.movies, plex.shows]);
  const filmographyCount = filmography.length;

  // Known For: Plex's most-rated credits, else TMDb's most popular.
  const knownForCards = useMemo<KnownForCard[]>(() => {
    if (plexKnownFor.length > 0) {
      return plexKnownFor.map((c) => ({
        key: `kf-plex-${c.id}`,
        title: c.title,
        subtitle: (c.role ?? (c.type === "show" ? "TV" : "")) + (c.year ? ` · ${c.year}` : ""),
        imageUrl: viaServer(c.thumb, 300, 450) ?? "",
        target: (() => {
          const item = findServerItem(c.title, c.type, c.year, c.id);
          return item ? `/item/${item.ratingKey}` : `/discover/plex/${c.type}/${encodeURIComponent(c.id)}`;
        })(),
      }));
    }
    return tmdb.knownFor.map((c) => {
      const title = c.title ?? c.name ?? "";
      const year = getYear(c.release_date ?? c.first_air_date);
      const item = findServerItem(title, c.media_type, year);
      return {
        key: `kf-${c.id}-${c.media_type}`,
        title,
        subtitle:
          (c.character ? c.character : c.media_type === "tv" ? "TV" : "") +
          (year ? ` · ${year}` : ""),
        imageUrl: getTmdbImageUrl(c.poster_path, "w342") ?? "",
        target: item ? `/item/${item.ratingKey}` : `/discover/${c.media_type}/${c.id}`,
      };
    });
    // findServerItem reads the identity map and item lists listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plexKnownFor, tmdb.knownFor, plex.serverIdMap, plex.movies, plex.shows, server]);

  const bio = person?.summary ?? tmdbDetail?.biography ?? null;
  const bioTruncated = bio && bio.length > 400 && !bioExpanded;
  const bioText = bioTruncated ? bio.slice(0, 400) + "..." : bio;

  const birthday = person?.bornAt ?? tmdbDetail?.birthday ?? null;
  const deathday = person?.diedAt ?? tmdbDetail?.deathday ?? null;
  const birthPlace = person?.birthPlace ?? tmdbDetail?.place_of_birth ?? null;
  const age = birthday ? calcAge(birthday, deathday) : null;
  const knownForDept = person?.knownFor ?? tmdbDetail?.known_for_department ?? null;
  const department = !knownForDept || knownForDept === "Acting" ? "Actor" : knownForDept;
  const noPersonDetails = !detailsLoading && !bio && !birthday;

  // Featured role: highest-rated server item from TMDb credits (TMDb only).
  const featuredItem = useMemo(() => {
    if (tmdb.credits.length === 0) return null;
    const items = [...plex.movies, ...plex.shows];
    return tmdb.credits
      .filter((c) => c.character)
      .map((credit) => {
        const title = credit.title ?? credit.name ?? "";
        const plexItem = findActorServerItem(plex.serverIdMap, items, {
          title, type: credit.media_type, year: getYear(credit.release_date ?? credit.first_air_date),
        });
        return { credit, title, plexItem };
      })
      .filter((entry): entry is typeof entry & { plexItem: PlexMediaItem } => entry.plexItem !== null)
      .sort((a, b) => (b.credit.vote_average ?? 0) - (a.credit.vote_average ?? 0))[0] ?? null;
  }, [tmdb.credits, plex.serverIdMap, plex.movies, plex.shows]);

  // A · Cinema: the actor has no art of their own, so the hero borrows the
  // backdrop of their first title on this server (sharp, no blur: it scrolls
  // with the page, BAD-639). No server art → no backdrop and no tall band.
  const heroArtItem = [...plex.movies, ...plex.shows].find((i) => i.art);
  const heroArtUrl =
    heroArtItem && server
      ? getImageUrl(server.uri, server.accessToken, heroArtItem.art, backdropW, backdropHeightFor(backdropW))
      : null;

  return (
    <div style={styles.container}>
      {heroArtUrl && (
        <>
          <img
            src={heroArtUrl}
            alt=""
            loading="eager"
            decoding="async"
            data-testid="actor-backdrop"
            style={styles.backdrop}
          />
          <div style={detailStyles.cinemaScrim} />
        </>
      )}
      {/* Hero -- photo + name/bio + facts panel */}
      <div
        data-testid="actor-hero"
        style={{
          ...styles.hero,
          ...(heroArtUrl && !mobile ? styles.heroOverArt : {}),
          flexDirection: mobile ? "column" : "row",
          ...(mobile ? { alignItems: "center", textAlign: "center" } : {}),
        }}
      >
        {photoUrl ? (
          <img
            src={photoUrl}
            alt={actorName}
            style={{ ...styles.photo, width: photoSize, height: photoSize }}
          />
        ) : (
          <div
            style={{
              ...styles.photoFallback,
              width: photoSize,
              height: photoSize,
              fontSize: photoSize * 0.35,
            }}
          >
            {getInitials(actorName)}
          </div>
        )}

        <div style={styles.heroInfo}>
          <h1 style={styles.name}>{actorName}</h1>
          <p style={styles.department}>{department}</p>

          {birthday && (
            <p style={styles.metaLine}>
              Born {formatDate(birthday)}
              {age !== null && ` (${age} years old)`}
              {birthPlace && ` · ${birthPlace}`}
            </p>
          )}

          {deathday && <p style={styles.metaLine}>Died {formatDate(deathday)}</p>}

          {bioText && (
            <div style={styles.bioContainer}>
              <p style={styles.bio}>{bioText}</p>
              {bio && bio.length > 400 && (
                <button
                  style={styles.moreButton}
                  onClick={() => setBioExpanded(!bioExpanded)}
                >
                  {bioExpanded ? "Show Less" : "Read More"}
                </button>
              )}
            </div>
          )}

          {noPersonDetails && (
            <p style={styles.mutedNote} data-testid="actor-details-unavailable">
              More details unavailable.
            </p>
          )}
        </div>

        {/* Right sidebar -- stats + featured + collaborators (desktop only) */}
        {!mobile && !isLoading && (
          <aside style={styles.sidePanel} aria-label="Facts">
            {/* Quick stats */}
            <div style={styles.statsGrid}>
              {plex.movies.length > 0 && (
                <div style={styles.statCard}>
                  <span style={styles.statNumber}>{plex.movies.length}</span>
                  <span style={styles.statLabel}>
                    {plex.movies.length === 1 ? "Movie" : "Movies"} on Server
                  </span>
                </div>
              )}
              {plex.shows.length > 0 && (
                <div style={styles.statCard}>
                  <span style={styles.statNumber}>{plex.shows.length}</span>
                  <span style={styles.statLabel}>
                    {plex.shows.length === 1 ? "Show" : "Shows"} on Server
                  </span>
                </div>
              )}
              {filmographyCount > 0 && (
                <div style={styles.statCard}>
                  <span style={styles.statNumber}>{filmographyCount}</span>
                  <span style={styles.statLabel}>Acting Credits</span>
                </div>
              )}
              {knownForCards.length > 0 && plex.movies.length === 0 && plex.shows.length === 0 && (
                <div style={styles.statCard}>
                  <span style={styles.statNumber}>{knownForCards.length}</span>
                  <span style={styles.statLabel}>Known For</span>
                </div>
              )}
            </div>

            {/* Featured role */}
            {featuredItem && (
              <FeaturedRoleCard featuredItem={featuredItem} navigate={navigate} />
            )}

            {/* Frequent Collaborators */}
            <ActorCollaboratorsSection collaborators={collaborators} />
          </aside>
        )}
      </div>

      <div style={styles.body}>
      {/* Loading — delayed skeleton so a fast/cached load never flashes it */}
      {isLoading && showLoadingSkeleton && (
        <div style={styles.skeletonRow}>
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonCard key={i} width={200} aspectRatio={1.5} index={i} />
          ))}
        </div>
      )}

      {/* Error */}
      {error && !isLoading && (
        <ErrorState message={error} onRetry={onRetry} />
      )}

      {/* Content */}
      {!isLoading && !error && (
        <>
          {/* Known For (Plex, else TMDb) */}
          {knownForCards.length > 0 && (
            <KnownForRow cards={knownForCards} navigate={navigate} />
          )}

          {/* Movies on Server */}
          {plex.movies.length > 0 && (
            <div style={styles.section}>
              <HorizontalRow title={`Movies on Server (${plex.movies.length})`}>
                {plex.movies.map((m) => {
                  const year = m.year;
                  return (
                    <PosterCard
                      key={m.ratingKey}
                      ratingKey={m.ratingKey}
                      imageUrl={posterUrl(m.thumb)}
                      title={m.title}
                      subtitle={year ? String(year) : ""}
                      watched={isWatched(m)}
                      watchlistGuid={watchlistGuid(m)}
                      width={200}
                      onClick={() => navigate(`/item/${m.ratingKey}`)}
                    />
                  );
                })}
              </HorizontalRow>
            </div>
          )}

          {/* TV Shows on Server */}
          {plex.shows.length > 0 && (
            <div style={styles.section}>
              <HorizontalRow title={`TV Shows on Server (${plex.shows.length})`}>
                {plex.shows.map((s) => {
                  let subtitle = "";
                  if (s.childCount) {
                    subtitle = `${s.childCount} season${s.childCount !== 1 ? "s" : ""}`;
                  } else if (s.year) {
                    subtitle = String(s.year);
                  }
                  return (
                    <PosterCard
                      key={s.ratingKey}
                      ratingKey={s.ratingKey}
                      imageUrl={posterUrl(s.thumb)}
                      title={s.title}
                      subtitle={subtitle}
                      watched={isWatched(s)}
                      watchlistGuid={watchlistGuid(s)}
                      width={200}
                      onClick={() => navigate(`/item/${s.ratingKey}`)}
                    />
                  );
                })}
              </HorizontalRow>
            </div>
          )}

          {/* Filmography (Plex, else TMDb) */}
          <ActorCreditsSection entries={filmography} />

          {/* Empty state */}
          {plex.movies.length === 0 &&
            plex.shows.length === 0 &&
            knownForCards.length === 0 &&
            filmographyCount === 0 &&
            !detailsLoading && (
              <div style={styles.emptyContainer}>
                <p style={{ color: "var(--text-secondary)" }}>
                  No information found for {actorName}.
                </p>
              </div>
            )}
        </>
      )}
      </div>
    </div>
  );
}

export default ActorDetail;

// ── Small inline sub-components ──

interface KnownForCard {
  key: string;
  title: string;
  subtitle: string;
  imageUrl: string;
  /** In-app route, or null when the title has nowhere to go. */
  target: string | null;
}

function KnownForRow({
  cards,
  navigate,
}: {
  cards: KnownForCard[];
  navigate: ReturnType<typeof useNavigate>;
}) {
  return (
    <div style={styles.section}>
      <HorizontalRow title="Known For">
        {cards.map((c) => (
          <PosterCard
            key={c.key}
            imageUrl={c.imageUrl}
            title={c.title}
            subtitle={c.subtitle}
            width={200}
            onClick={c.target ? () => navigate(c.target!) : undefined}
          />
        ))}
      </HorizontalRow>
    </div>
  );
}

function FeaturedRoleCard({
  featuredItem,
  navigate,
}: {
  featuredItem: {
    credit: TmdbCreditEntry;
    title: string;
    plexItem: PlexMediaItem | undefined;
  };
  navigate: ReturnType<typeof useNavigate>;
}) {
  return (
    <div
      style={styles.featuredCard}
      role="button"
      tabIndex={0}
      onClick={() =>
        featuredItem.plexItem
          ? navigate(`/item/${featuredItem.plexItem.ratingKey}`)
          : undefined
      }
      onKeyDown={(e) => {
        if (
          (e.key === "Enter" || e.key === " ") &&
          featuredItem.plexItem
        ) {
          e.preventDefault();
          navigate(`/item/${featuredItem.plexItem.ratingKey}`);
        }
      }}
    >
      <div style={styles.featuredHeader}>Top Rated Role</div>
      <div style={styles.featuredBody}>
        {featuredItem.credit.poster_path && (
          <img
            src={getTmdbImageUrl(featuredItem.credit.poster_path, "w92") ?? ""}
            alt=""
            style={styles.featuredPoster}
          />
        )}
        <div style={styles.featuredInfo}>
          <span style={styles.featuredTitle}>{featuredItem.title}</span>
          {featuredItem.credit.character && (
            <span style={styles.featuredRole}>
              as {featuredItem.credit.character}
            </span>
          )}
          {featuredItem.credit.vote_average > 0 && (
            <span style={styles.featuredRating}>
              ★ {featuredItem.credit.vote_average.toFixed(1)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Styles ──

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "relative",
    width: "100%",
    boxSizing: "border-box",
    paddingBottom: "var(--space-7)",
  },
  backdrop: {
    ...detailStyles.cinemaBackdrop,
  },
  hero: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "flex-start",
    gap: "var(--space-7)",
    padding: "var(--shell-float-clear) var(--space-7) var(--space-6)",
    boxSizing: "border-box",
  },
  /** Over borrowed art: fill the backdrop and sit at its lower edge. */
  heroOverArt: {
    minHeight: "72vh",
    alignItems: "flex-end",
  },
  body: {
    position: "relative",
    zIndex: 1,
    padding: "0 var(--space-7)",
  },
  photo: {
    borderRadius: "50%",
    objectFit: "cover",
    background: "var(--bg-2)",
    border: "3px solid var(--bg-3)",
    boxShadow: "0 0 0 1px var(--border), 0 12px 40px rgb(0 0 0 / 0.5)",
    flexShrink: 0,
  },
  photoFallback: {
    borderRadius: "50%",
    background: "linear-gradient(160deg, var(--bg-3), var(--bg-1))",
    border: "3px solid var(--bg-3)",
    boxShadow: "0 0 0 1px var(--border), 0 12px 40px rgb(0 0 0 / 0.5)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: "var(--font-display)",
    fontWeight: 800,
    color: "var(--text-2)",
    flexShrink: 0,
  },
  heroInfo: {
    flex: 1,
    minWidth: 0,
    maxWidth: "760px",
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-2)",
  },
  /** Facts panel: solid card (no blur on scrolling content, BAD-639). */
  sidePanel: {
    width: "300px",
    flexShrink: 0,
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-3)",
    padding: "var(--space-4)",
    background: "color-mix(in srgb, var(--bg-1) 92%, transparent)",
    border: "1px solid var(--border)",
    borderRadius: "var(--r-card)",
    boxSizing: "border-box",
  },
  statsGrid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: "var(--space-2)",
  },
  statCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    padding: "var(--space-3) var(--space-2)",
    background: "var(--bg-2)",
    borderRadius: "var(--r-md)",
    border: "1px solid var(--border)",
  },
  statNumber: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-section)",
    fontWeight: 800,
    color: "var(--accent)",
    lineHeight: 1.1,
  },
  statLabel: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
    textAlign: "center",
    marginTop: "var(--space-1)",
  },
  featuredCard: {
    background: "var(--bg-2)",
    borderRadius: "var(--r-md)",
    border: "1px solid var(--border)",
    overflow: "hidden",
    cursor: "pointer",
    transition: "border-color 0.2s ease",
  },
  featuredHeader: {
    fontSize: "0.7rem",
    fontWeight: 600,
    color: "var(--text-secondary)",
    textTransform: "uppercase",
    letterSpacing: "0.05em",
    padding: "0.5rem 0.75rem",
    borderBottom: "1px solid var(--border)",
  },
  featuredBody: {
    display: "flex",
    gap: "0.6rem",
    padding: "0.6rem 0.75rem",
  },
  featuredPoster: {
    width: "46px",
    height: "69px",
    borderRadius: "4px",
    objectFit: "cover",
    flexShrink: 0,
  },
  featuredInfo: {
    display: "flex",
    flexDirection: "column",
    gap: "0.15rem",
    overflow: "hidden",
    flex: 1,
  },
  featuredTitle: {
    fontSize: "0.85rem",
    fontWeight: 600,
    color: "var(--text-primary)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  featuredRole: {
    fontSize: "0.75rem",
    color: "var(--text-secondary)",
  },
  featuredRating: {
    fontSize: "0.75rem",
    color: "var(--accent)",
    fontWeight: 600,
    marginTop: "0.1rem",
  },
  name: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-title)",
    fontWeight: 800,
    letterSpacing: "-0.01em",
    margin: 0,
    color: "var(--text-1)",
    lineHeight: 1.1,
  },
  department: {
    fontSize: "var(--fs-caption)",
    fontWeight: 700,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: "var(--accent)",
    margin: "0 0 var(--space-2) 0",
  },
  metaLine: {
    fontSize: "0.9rem",
    color: "var(--text-secondary)",
    margin: "0.25rem 0",
    lineHeight: 1.5,
  },
  mutedNote: {
    fontSize: "0.85rem",
    color: "var(--text-secondary)",
    margin: "0.75rem 0 0",
    opacity: 0.8,
  },
  bioContainer: {
    marginTop: "0.75rem",
  },
  bio: {
    fontSize: "0.95rem",
    color: "var(--text-primary)",
    lineHeight: 1.7,
    margin: 0,
    opacity: 0.9,
  },
  moreButton: {
    background: "none",
    border: "none",
    color: "var(--accent)",
    fontSize: "0.9rem",
    cursor: "pointer",
    padding: "0.25rem 0",
    marginTop: "0.25rem",
    fontWeight: 600,
  },
  section: {
    marginBottom: "var(--space-7)",
  },
  skeletonRow: {
    display: "flex",
    gap: "1rem",
    marginBottom: "2rem",
    overflow: "hidden",
  },
  emptyContainer: {
    display: "flex",
    justifyContent: "center",
    padding: "2rem 0",
  },
};

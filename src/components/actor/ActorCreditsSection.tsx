import type React from "react";
import { useNavigate } from "react-router-dom";
import type { PlexMediaItem } from "../../types/library";

/** One filmography row, from Plex's credits or (optionally) TMDb's. */
export interface FilmographyEntry {
  key: string;
  title: string;
  year: number;
  role: string | null;
  /** The matching item on the user's server, if any. */
  serverItem: PlexMediaItem | null;
  /** In-app page for titles not on the server (Plex or TMDb metadata), if any. */
  discoverPath: string | null;
}

interface ActorCreditsSectionProps {
  entries: FilmographyEntry[];
}

/** Filmography table: acting credits newest first, with "On Server" badges. */
function ActorCreditsSection({ entries }: ActorCreditsSectionProps) {
  const navigate = useNavigate();
  const filmography = [...entries].sort((a, b) => b.year - a.year);

  if (filmography.length === 0) return null;

  return (
    <div style={styles.section}>
      <h2 style={styles.sectionTitle}>Filmography</h2>
      <div style={styles.filmographyList}>
        {filmography.map((c) => {
          const { title, year, serverItem } = c;
          const onServer = !!serverItem;
          const target = serverItem ? `/item/${serverItem.ratingKey}` : c.discoverPath;
          const handleClick = target ? () => navigate(target) : undefined;
          return (
            <div
              key={c.key}
              style={{ ...styles.filmographyRow, cursor: handleClick ? "pointer" : "default" }}
              onClick={handleClick}
              role={handleClick ? "button" : undefined}
              tabIndex={handleClick ? 0 : undefined}
              onKeyDown={
                handleClick
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleClick();
                      }
                    }
                  : undefined
              }
            >
              <span style={styles.filmYear}>{year || "\u2014"}</span>
              <span style={styles.filmTitle}>{title}</span>
              {c.role && <span style={styles.filmRole}> · as {c.role}</span>}
              {onServer ? (
                <span style={styles.onServerBadge}>On Server</span>
              ) : c.discoverPath ? (
                <span style={styles.requestBadge}>Request</span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default ActorCreditsSection;

const styles: Record<string, React.CSSProperties> = {
  section: {
    marginBottom: "2rem",
  },
  sectionTitle: {
    fontSize: "1.25rem",
    fontWeight: 600,
    color: "var(--text-primary)",
    margin: "0 0 1rem 0",
  },
  filmographyList: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    maxWidth: "800px",
  },
  filmographyRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    padding: "0.6rem 0.75rem",
    borderRadius: "6px",
    fontSize: "0.9rem",
    transition: "background 0.15s",
  },
  filmYear: {
    width: "40px",
    flexShrink: 0,
    color: "var(--text-secondary)",
    fontWeight: 500,
    fontSize: "0.85rem",
  },
  filmTitle: {
    color: "var(--text-primary)",
    fontWeight: 500,
  },
  filmRole: {
    color: "var(--text-secondary)",
    fontSize: "0.85rem",
  },
  onServerBadge: {
    marginLeft: "auto",
    fontSize: "0.75rem",
    fontWeight: 600,
    color: "var(--accent)",
    flexShrink: 0,
  },
  requestBadge: {
    marginLeft: "auto",
    fontSize: "0.75rem",
    fontWeight: 600,
    color: "var(--text-secondary)",
    flexShrink: 0,
    opacity: 0.6,
  },
};

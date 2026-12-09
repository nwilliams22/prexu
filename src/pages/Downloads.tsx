import { useState } from "react";
import { ChevronRight, Download, FolderOpen, Play, RotateCw, Trash2, X } from "lucide-react";
import StorageSummary from "../components/downloads/StorageSummary";
import DownloadQueue from "../components/downloads/DownloadQueue";
import { formatBytes } from "../components/downloads/format";
import { groupShows, groupSeasons, downloadSize, watchedDownloads } from "../components/downloads/groups";
import DeleteDownloadsDialog from "../components/downloads/DeleteDownloadsDialog";
import type { PlexEpisode } from "../types/library";
import { invoke } from "@tauri-apps/api/core";
import { useAuth } from "../hooks/useAuth";
import { useDownloads } from "../hooks/useDownloads";
import { useNavigate } from "react-router-dom";
import { usePlayerSession } from "../contexts/PlayerContext";
import { getItemMetadata, getImageUrl } from "../services/plex-library";
import { logger } from "../services/logger";
import EmptyState from "../components/EmptyState";
import "./Downloads.css";
import type { DownloadItem } from "../types/downloads";

function openDownloadsFolder() {
  logger.info("downloads", "open_downloads_dir");
  invoke("open_downloads_dir").catch((err) => {
    logger.error("downloads", "open_downloads_dir failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  });
}

function OpenFolderButton() {
  return (
    <button
      onClick={openDownloadsFolder}
      style={styles.openFolderBtn}
      title="Open the downloads folder in your file manager"
    >
      <FolderOpen size={15} aria-hidden="true" />
      Open folder
    </button>
  );
}

function DownloadItemRow({ item, serverUri, serverToken }: {
  item: DownloadItem;
  serverUri: string;
  serverToken: string;
}) {
  const { cancelDownload, deleteDownload, retryDownload } = useDownloads();
  const navigate = useNavigate();
  const { play } = usePlayerSession();
  const progress = item.fileSize > 0 ? item.bytesDownloaded / item.fileSize : 0;
  const thumbUrl = item.artworkDataUrl ?? getImageUrl(item.serverUri, item.serverUri === serverUri ? serverToken : "", item.thumb, 80, 120);

  return (
    <div style={styles.row}>
      <img
        src={thumbUrl}
        alt=""
        style={styles.thumb}
        onClick={() => navigate(`/item/${item.ratingKey}`)}
      />
      <div style={styles.info}>
        <span style={styles.itemTitle}>{item.title}</span>
        <span style={styles.itemSubtitle}>
          {item.grandparentTitle
            ? `${item.grandparentTitle} \u2014 ${item.subtitle}`
            : item.subtitle}
        </span>
        <span style={styles.itemMeta}>
          {item.status === "downloading"
            ? `${formatBytes(item.bytesDownloaded)} / ${formatBytes(item.fileSize)} \u2014 ${Math.round(progress * 100)}%`
            : item.status === "complete"
              ? formatBytes(item.fileSize)
              : item.status === "error"
                ? item.errorMessage ?? "Download failed"
                : item.status === "queued"
                  ? "Waiting..."
                  : "Cancelled"}
        </span>
        {(item.status === "downloading" || item.status === "queued") && (
          <div style={styles.progressTrack}>
            <div
              style={{
                ...styles.progressBar,
                width: `${Math.round(progress * 100)}%`,
              }}
            />
          </div>
        )}
      </div>
      <div style={styles.actions}>
        {(item.status === "downloading" || item.status === "queued") && (
          <button
            onClick={() => cancelDownload(item.ratingKey)}
            style={styles.actionBtn}
            title="Cancel download"
            aria-label={`Cancel download: ${item.title}`}
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
        {item.status === "complete" && (
          <button
            onClick={() => play(item.ratingKey)}
            style={styles.playBtn}
            title="Play"
            aria-label={`Play: ${item.title}`}
          >
            <Play size={16} fill="currentColor" aria-hidden="true" />
          </button>
        )}
        {(item.status === "error" || item.status === "cancelled") && (
          <button
            onClick={() => retryDownload(item.ratingKey)}
            style={styles.actionBtn}
            title="Retry download"
            aria-label={`Retry download: ${item.title}`}
          >
            <RotateCw size={16} aria-hidden="true" />
          </button>
        )}
        <button
          onClick={() => deleteDownload(item.ratingKey)}
          style={styles.actionBtn}
          title="Delete download"
            aria-label={`Delete download: ${item.title}`}
        >
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function Downloads() {
  const { server } = useAuth();
  const { downloads, deleteDownload } = useDownloads();
  const [selection, setSelection] = useState<DownloadItem[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");

  async function selectWatched(items: DownloadItem[]) {
    if (!server || checking) return;
    setChecking(true);
    setMessage("");
    try {
      const watched = new Set<string>();
      // Use fresh metadata at the user's request, never infer watched from a resume offset.
      for (const item of items) {
        if (item.status !== "complete") continue;
        if (item.serverUri !== server.uri) throw new Error("Server unavailable");
        const metadata = await getItemMetadata<PlexEpisode>(server.uri, server.accessToken, item.ratingKey);
        if ((metadata.viewCount ?? 0) > 0) watched.add(item.ratingKey);
      }
      const selected = watchedDownloads(items, watched);
      if (selected.length) setSelection(selected);
      else setMessage("No watched downloads in this show.");
    } catch {
      setMessage("Could not check watched status. No downloads were deleted. Connect to the show's server and try again.");
    } finally {
      setChecking(false);
    }
  }

  if (!server) return null;

  const completed = downloads.filter((d) => d.status === "complete");
  const movies = completed.filter((item) => item.type === "movie");
  const shows = groupShows(completed.filter((item) => item.type === "episode"));
  const failed = downloads.filter(
    (d) => d.status === "error" || d.status === "cancelled",
  );

  if (downloads.length === 0) {
    return (
      <div style={styles.container}>
        <div style={styles.headerRow}>
          <h2 style={styles.title}>Downloads</h2>
          <OpenFolderButton />
        </div>
        <StorageSummary />
        <div style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}>
          <div style={{ pointerEvents: "auto" }}>
            <EmptyState
              icon={
                <Download size={64} strokeWidth={1.5} color="var(--text-2)" aria-hidden="true" />
              }
              title="No downloads"
              subtitle="Right-click any movie or episode to download it for offline viewing."
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.container}>
      <div style={styles.headerRow}>
        <h2 style={styles.title}>Downloads</h2>
        <OpenFolderButton />
      </div>

      <StorageSummary />
      <DownloadQueue />

      {failed.length > 0 && (
        <section style={styles.section}>
          <h3 style={styles.sectionTitle}>Failed</h3>
          {failed.map((item) => (
            <DownloadItemRow
              key={item.ratingKey}
              item={item}
              serverUri={server.uri}
              serverToken={server.accessToken}
            />
          ))}
        </section>
      )}

      {movies.length > 0 && (
        <section style={styles.section}>
          <h3 style={styles.sectionTitle}>
            Movies ({movies.length})
          </h3>
          {movies.map((item) => (
            <DownloadItemRow
              key={item.ratingKey}
              item={item}
              serverUri={server.uri}
              serverToken={server.accessToken}
            />
          ))}
        </section>
      )}
      {shows.length > 0 && (
        <section style={styles.section}>
          <h3 style={styles.sectionTitle}>TV shows</h3>
          {shows.map((show) => (
            <section key={show.key} aria-label={show.title} style={styles.section}>
              <div style={{ ...styles.headerRow, marginBottom: "0.5rem", flexWrap: "wrap", gap: "0.75rem" }}>
                <h4 style={{ margin: 0 }}>{show.title} <span style={styles.itemMeta}>— {formatBytes(downloadSize(show.items))}</span></h4>
                <div style={{ display: "flex", gap: "0.5rem" }}>
                  <button style={styles.openFolderBtn} disabled={checking} onClick={() => setSelection(show.items)}>Delete all</button>
                  <button style={styles.openFolderBtn} disabled={checking} onClick={() => void selectWatched(show.items)}>Delete watched</button>
                </div>
              </div>
              {groupSeasons(show.items).map((season) => (
                <details key={season.index ?? "unknown"} open className="downloads-season" style={{ marginBottom: "0.75rem" }}>
                  <summary>
                    <ChevronRight className="downloads-season-chevron" size={16} strokeWidth={2} aria-hidden="true" />
                    {season.title} ({season.items.length})
                  </summary>
                  {season.items.map((item) => <DownloadItemRow key={item.ratingKey} item={item} serverUri={server.uri} serverToken={server.accessToken} />)}
                </details>
              ))}
            </section>
          ))}
        </section>
      )}
      <p role="status">{checking ? "Checking watched status…" : message}</p>
      {selection && (
        <DeleteDownloadsDialog items={selection} onCancel={() => setSelection(null)} onConfirm={() => {
          // Membership can change while the confirmation is open.
          for (const selected of selection) {
            if (downloads.some((item) => item.ratingKey === selected.ratingKey && item.serverUri === selected.serverUri && item.status === "complete")) {
              deleteDownload(selected.ratingKey);
            }
          }
          setSelection(null);
        }} />
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    padding: "var(--space-5) var(--page-gutter)",
    maxWidth: "960px",
  },
  headerRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "var(--space-4)",
    marginBottom: "var(--space-5)",
  },
  title: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-title)",
    fontWeight: "var(--fw-display)",
    letterSpacing: "-0.02em",
    lineHeight: 1.1,
    margin: 0,
  },
  openFolderBtn: {
    display: "flex",
    alignItems: "center",
    gap: "var(--space-2)",
    padding: "var(--space-2) var(--space-4)",
    borderRadius: "var(--r-btn)",
    border: "1px solid var(--border)",
    background: "var(--bg-2)",
    color: "var(--text-1)",
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    cursor: "pointer",
  },
  section: {
    marginBottom: "var(--space-6)",
  },
  sectionTitle: {
    fontFamily: "var(--font-display)",
    fontSize: "var(--fs-subsection)",
    fontWeight: "var(--fw-display)",
    color: "var(--text-1)",
    margin: "0 0 var(--space-3)",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: "var(--space-3)",
    padding: "var(--space-3) 0",
    borderBottom: "1px solid var(--border)",
  },
  thumb: {
    width: 48,
    height: 72,
    borderRadius: "var(--r-sm)",
    objectFit: "cover",
    flexShrink: 0,
    cursor: "pointer",
  },
  info: {
    flex: 1,
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-1)",
    minWidth: 0,
  },
  itemTitle: {
    fontSize: "var(--fs-body)",
    fontWeight: 600,
    color: "var(--text-1)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  itemSubtitle: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-2)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  itemMeta: {
    fontSize: "var(--fs-caption)",
    color: "var(--text-3)",
  },
  progressTrack: {
    height: 4,
    background: "var(--bg-3)",
    borderRadius: "var(--r-sm)",
    marginTop: "var(--space-1)",
    overflow: "hidden",
  },
  progressBar: {
    height: "100%",
    background: "var(--accent-grad, var(--accent))",
    borderRadius: "var(--r-sm)",
    transition: "width calc(0.3s * var(--fx-motion, 1)) ease",
  },
  actions: {
    display: "flex",
    gap: "var(--space-2)",
    flexShrink: 0,
  },
  actionBtn: {
    background: "transparent",
    color: "var(--text-2)",
    border: "1px solid var(--border)",
    borderRadius: "var(--r-sm)",
    width: 36,
    height: 36,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    padding: 0,
  },
  playBtn: {
    background: "var(--accent)",
    color: "var(--on-accent)",
    border: "none",
    borderRadius: "var(--r-sm)",
    width: 36,
    height: 36,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    padding: 0,
  },
};

export default Downloads;

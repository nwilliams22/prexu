/**
 * File info dialog: what file(s) a library item is backed by, next to what
 * Plex matched it to — so a mismatch is obvious from the file name.
 *
 * Lists every Media version and every Part (not only Media[0]) with the full
 * path (selectable, with a Copy button), size, container, duration and the
 * video/audio/subtitle streams. Fetches fresh metadata itself, so it works
 * the same from the context menu and from the details page. Path visibility
 * is whatever Plex returns to the signed-in account.
 */

import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { getItemFileInfo } from "../services/plex-library";
import { logger } from "../services/logger";
import { formatTimeMs } from "../utils/time-format";
import type { PlexMediaInfo, PlexMediaItem, PlexMediaPart, PlexStream } from "../types/library";

// ── Pure helpers (exported for tests) ──

export function formatFileSize(bytes: number | undefined): string | undefined {
  if (!bytes || bytes <= 0) return undefined;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`;
}

/** Last path segment; handles both `/` and `\` separators. */
export function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

function formatChannels(channels: number | undefined): string | undefined {
  if (!channels) return undefined;
  if (channels === 1) return "Mono";
  if (channels === 2) return "Stereo";
  if (channels === 6) return "5.1";
  if (channels === 8) return "7.1";
  return `${channels} ch`;
}

function formatBitrate(kbps: number | undefined): string | undefined {
  if (!kbps || kbps <= 0) return undefined;
  return kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${kbps} kbps`;
}

/** One-line technical description of a stream: codec, resolution, bitrate, channels, language. */
export function describeStream(stream: PlexStream): string {
  const bits: (string | undefined)[] = [stream.codec?.toUpperCase()];
  if (stream.streamType === 1) {
    if (stream.width && stream.height) bits.push(`${stream.width}x${stream.height}`);
    if (stream.bitDepth) bits.push(`${stream.bitDepth}-bit`);
    if (stream.DOVIPresent) bits.push("Dolby Vision");
    bits.push(formatBitrate(stream.bitrate));
  } else if (stream.streamType === 2) {
    bits.push(formatChannels(stream.channels));
    bits.push(formatBitrate(stream.bitrate));
    bits.push(stream.language);
  } else if (stream.streamType === 3) {
    bits.push(stream.language);
    if (stream.forced) bits.push("forced");
    if (stream.hearingImpaired) bits.push("SDH");
    bits.push(stream.key ? "external" : "embedded");
  }
  return bits.filter(Boolean).join(" · ");
}

/** "Version 1 of 2 · 1080p · 12.0 Mbps" (or "File · …" for a single version). */
export function versionHeading(m: PlexMediaInfo, index: number, total: number): string {
  const res = m.videoResolution
    ? /^\d+$/.test(m.videoResolution) ? `${m.videoResolution}p` : m.videoResolution.toUpperCase()
    : undefined;
  return [total > 1 ? `Version ${index + 1} of ${total}` : "File", res, formatBitrate(m.bitrate)]
    .filter(Boolean)
    .join(" · ");
}

const STREAM_KIND: Record<number, string> = { 1: "Video", 2: "Audio", 3: "Subtitle" };

export interface MatchInfo {
  /** "Title (Year)" or "Show — S01E02 — Episode" */
  label: string;
  /** Plex agent guid, e.g. `plex://movie/…` */
  guid?: string;
  /** External ids from `Guid[]`, e.g. `imdb://tt…`, `tmdb://…` */
  externalIds: string[];
}

type FileInfoItem = PlexMediaItem & {
  guid?: string;
  Guid?: { id: string }[];
  grandparentTitle?: string;
  grandparentGuid?: string;
  parentIndex?: number;
  index?: number;
  Media?: PlexMediaInfo[];
};

export function matchInfoOf(item: FileInfoItem): MatchInfo {
  let label = item.year ? `${item.title} (${item.year})` : item.title;
  if (item.type === "episode") {
    const s = item.parentIndex != null ? `S${String(item.parentIndex).padStart(2, "0")}` : "";
    const e = item.index != null ? `E${String(item.index).padStart(2, "0")}` : "";
    label = [item.grandparentTitle, `${s}${e}` || undefined, item.title]
      .filter(Boolean)
      .join(" — ");
  }
  return {
    label,
    guid: item.guid,
    externalIds: (item.Guid ?? []).map((g) => g.id).filter(Boolean),
  };
}

// ── Component ──

interface FileInfoDialogProps {
  serverUri: string;
  serverToken: string;
  ratingKey: string;
  /** Shown in the heading while metadata loads. */
  title: string;
  onClose: () => void;
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; item: FileInfoItem };

export default function FileInfoDialog({
  serverUri,
  serverToken,
  ratingKey,
  title,
  onClose,
}: FileInfoDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, true);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [copyStatus, setCopyStatus] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    logger.debug("ui", "FileInfoDialog load", { ratingKey });
    getItemFileInfo<FileInfoItem>(serverUri, serverToken, ratingKey, controller.signal)
      .then((item) => {
        if (!controller.signal.aborted) setState({ status: "ready", item });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        logger.warn("ui", "FileInfoDialog load failed", { ratingKey, error: String(err) });
        setState({ status: "error", message: "Could not load file info from the server." });
      });
    return () => controller.abort();
  }, [serverUri, serverToken, ratingKey]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const copyPath = async (path: string) => {
    try {
      // Native clipboard in the desktop app (same as the Watch Together
      // invite link); the web clipboard API elsewhere.
      if (isTauri()) await writeText(path);
      else await navigator.clipboard.writeText(path);
      setCopyStatus(`Copied path: ${fileNameOf(path)}`);
    } catch {
      setCopyStatus("Could not copy the path. Select the text and copy it instead.");
    }
  };

  const item = state.status === "ready" ? state.item : null;
  const media = item?.Media ?? [];
  const match = item ? matchInfoOf(item) : null;

  return (
    <div style={styles.backdrop} onClick={onClose}>
      <div
        ref={panelRef}
        style={styles.panel}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="file-info-title"
        data-testid="file-info-dialog"
      >
        <div style={styles.header}>
          <h2 id="file-info-title" style={styles.title}>
            File info — {item?.title ?? title}
          </h2>
          <button type="button" onClick={onClose} style={styles.closeButton} aria-label="Close file info">
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
              <line x1={18} y1={6} x2={6} y2={18} />
              <line x1={6} y1={6} x2={18} y2={18} />
            </svg>
          </button>
        </div>

        <div style={styles.body}>
          {state.status === "loading" && <p style={styles.statusText} role="status">Loading file info…</p>}
          {state.status === "error" && <p style={styles.errorText} role="alert">{state.message}</p>}

          {match && (
            <section aria-labelledby="file-info-match" style={styles.section}>
              <h3 id="file-info-match" style={styles.sectionTitle}>Plex match</h3>
              <dl style={styles.grid}>
                <dt style={styles.dt}>Matched as</dt>
                <dd style={styles.dd} data-testid="file-info-match-label">{match.label}</dd>
                {match.guid && (
                  <>
                    <dt style={styles.dt}>Plex guid</dt>
                    <dd style={{ ...styles.dd, ...styles.mono }}>{match.guid}</dd>
                  </>
                )}
                {match.externalIds.length > 0 && (
                  <>
                    <dt style={styles.dt}>External ids</dt>
                    <dd style={{ ...styles.dd, ...styles.mono }}>{match.externalIds.join("  ")}</dd>
                  </>
                )}
              </dl>
            </section>
          )}

          {item && media.length === 0 && (
            <p style={styles.statusText}>The server returned no media files for this item.</p>
          )}

          {media.map((m, mi) => (
            <section
              key={m.id ?? mi}
              aria-labelledby={`file-info-version-${mi}`}
              style={styles.section}
              data-testid="file-info-version"
            >
              <h3 id={`file-info-version-${mi}`} style={styles.sectionTitle}>
                {versionHeading(m, mi, media.length)}
              </h3>
              {(m.Part ?? []).map((part, pi) => (
                <PartBlock
                  key={part.id ?? pi}
                  part={part}
                  partLabel={(m.Part?.length ?? 0) > 1 ? `Part ${pi + 1}` : undefined}
                  onCopy={copyPath}
                />
              ))}
            </section>
          ))}
        </div>

        <p style={styles.srOnly} role="status" aria-live="polite">{copyStatus}</p>
        {copyStatus && <p style={styles.copyStatus} aria-hidden="true">{copyStatus}</p>}
      </div>
    </div>
  );
}

function PartBlock({
  part,
  partLabel,
  onCopy,
}: {
  part: PlexMediaPart;
  partLabel?: string;
  onCopy: (path: string) => void;
}) {
  const streams = part.Stream ?? [];
  const size = formatFileSize(part.size);
  const duration = part.duration ? formatTimeMs(part.duration) : undefined;
  return (
    <div style={styles.part}>
      {partLabel && <div style={styles.partLabel}>{partLabel}</div>}
      <dl style={styles.grid}>
        <dt style={styles.dt}>File name</dt>
        <dd style={{ ...styles.dd, fontWeight: 600 }} data-testid="file-info-name">
          {part.file ? fileNameOf(part.file) : "Not available to this account"}
        </dd>
        <dt style={styles.dt}>Path</dt>
        <dd style={styles.dd}>
          {part.file ? (
            <div style={styles.pathRow}>
              <code style={styles.path} data-testid="file-info-path">{part.file}</code>
              <button
                type="button"
                style={styles.copyButton}
                onClick={() => onCopy(part.file)}
                aria-label={`Copy path of ${fileNameOf(part.file)}`}
              >
                Copy
              </button>
            </div>
          ) : (
            <span style={styles.muted}>Plex did not return a path for this account.</span>
          )}
        </dd>
        {size && (
          <>
            <dt style={styles.dt}>Size</dt>
            <dd style={styles.dd}>{size}</dd>
          </>
        )}
        {part.container && (
          <>
            <dt style={styles.dt}>Container</dt>
            <dd style={styles.dd}>{part.container.toUpperCase()}</dd>
          </>
        )}
        {duration && (
          <>
            <dt style={styles.dt}>Duration</dt>
            <dd style={styles.dd}>{duration}</dd>
          </>
        )}
        {streams.map((s) => (
          <StreamRow key={s.id} stream={s} />
        ))}
      </dl>
    </div>
  );
}

function StreamRow({ stream }: { stream: PlexStream }) {
  const kind = STREAM_KIND[stream.streamType];
  if (!kind) return null;
  const extra = stream.extendedDisplayTitle ?? stream.displayTitle;
  return (
    <>
      <dt style={styles.dt}>{kind}</dt>
      <dd style={styles.dd} data-testid={`file-info-stream-${kind.toLowerCase()}`}>
        {describeStream(stream)}
        {extra && <span style={styles.muted}> — {extra}</span>}
      </dd>
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  backdrop: {
    position: "fixed",
    inset: 0,
    background: "rgba(0,0,0,0.6)",
    zIndex: 100,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "1rem",
  },
  panel: {
    background: "var(--bg-card)",
    border: "1px solid var(--border)",
    borderRadius: "12px",
    padding: "1.25rem 1.5rem",
    width: "100%",
    maxWidth: "760px",
    maxHeight: "85vh",
    display: "flex",
    flexDirection: "column",
    gap: "0.75rem",
    boxShadow: "0 12px 40px rgba(0,0,0,0.5)",
  },
  header: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "1rem",
  },
  title: {
    fontSize: "1.1rem",
    fontWeight: 600,
    color: "var(--text-primary)",
    margin: 0,
  },
  closeButton: {
    background: "transparent",
    border: "none",
    color: "var(--text-secondary)",
    cursor: "pointer",
    padding: "0.25rem",
    display: "inline-flex",
    borderRadius: "6px",
  },
  body: {
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "1rem",
    paddingRight: "0.25rem",
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
  },
  sectionTitle: {
    fontSize: "0.8rem",
    fontWeight: 600,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    color: "var(--text-secondary)",
    margin: 0,
  },
  part: {
    border: "1px solid var(--border)",
    borderRadius: "8px",
    padding: "0.75rem",
    background: "rgba(255,255,255,0.02)",
  },
  partLabel: {
    fontSize: "0.75rem",
    fontWeight: 600,
    color: "var(--text-secondary)",
    marginBottom: "0.4rem",
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "max-content 1fr",
    gap: "0.35rem 1rem",
    margin: 0,
  },
  dt: {
    fontSize: "0.8rem",
    color: "var(--text-secondary)",
    textAlign: "right",
  },
  dd: {
    fontSize: "0.85rem",
    color: "var(--text-primary)",
    margin: 0,
    minWidth: 0,
    overflowWrap: "anywhere",
    userSelect: "text",
    WebkitUserSelect: "text",
  },
  mono: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: "0.8rem",
  },
  pathRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: "0.5rem",
  },
  path: {
    flex: 1,
    minWidth: 0,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: "0.8rem",
    background: "var(--bg-primary)",
    border: "1px solid var(--border)",
    borderRadius: "6px",
    padding: "0.35rem 0.5rem",
    wordBreak: "break-all",
    userSelect: "text",
    WebkitUserSelect: "text",
    cursor: "text",
  },
  copyButton: {
    padding: "0.35rem 0.75rem",
    fontSize: "0.8rem",
    fontWeight: 600,
    borderRadius: "6px",
    background: "var(--accent)",
    color: "var(--on-accent)",
    border: "none",
    cursor: "pointer",
    flexShrink: 0,
  },
  muted: {
    color: "var(--text-secondary)",
  },
  statusText: {
    fontSize: "0.85rem",
    color: "var(--text-secondary)",
    margin: 0,
  },
  errorText: {
    fontSize: "0.85rem",
    color: "var(--error)",
    margin: 0,
  },
  copyStatus: {
    fontSize: "0.8rem",
    color: "var(--text-secondary)",
    margin: 0,
  },
  srOnly: {
    position: "absolute",
    width: 1,
    height: 1,
    padding: 0,
    margin: -1,
    overflow: "hidden",
    clip: "rect(0,0,0,0)",
    whiteSpace: "nowrap",
    border: 0,
  },
};

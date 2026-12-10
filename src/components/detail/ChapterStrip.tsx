import { useState } from "react";
import HorizontalRow from "../HorizontalRow";
import type { PlexChapter, PlexMediaItem } from "../../types/library";

/**
 * Chapters for a movie or episode. Plex returns them at the top level of the
 * metadata when the request has `includeChapters=1`; older responses (and the
 * player's play queue) nest them under the first part, so read both.
 */
export function itemChapters(item: PlexMediaItem): PlexChapter[] {
  return item.Chapter ?? item.Media?.[0]?.Part?.[0]?.Chapter ?? [];
}

/** Chapter start as a clock: "4:05", or "1:02:03" past the hour. */
export function formatChapterStart(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

interface ChapterStripProps {
  chapters: PlexChapter[];
  /** Builds a sized image URL for a chapter still (`/library/media/…/chapterImages/n`). */
  stillUrl: (path: string) => string;
}

/**
 * Chapters as a row of stills (A · Cinema details, DT-06). Plex only sends a
 * chapter `tag` when the file names its chapters, so unnamed chapters read
 * "Chapter n". A chapter without a generated still keeps the same card size
 * with its number in place of the picture, so the row never jumps.
 */
export default function ChapterStrip({ chapters, stillUrl }: ChapterStripProps) {
  const [failed, setFailed] = useState<Set<number>>(new Set());
  if (chapters.length === 0) return null;

  return (
    <section style={styles.section} aria-label="Chapters">
      <HorizontalRow title="Chapters">
        {chapters.map((ch, i) => {
          const n = ch.index ?? i + 1;
          const name = ch.tag?.trim() || `Chapter ${n}`;
          const showStill = !!ch.thumb && !failed.has(ch.id);
          return (
            <figure key={ch.id} style={styles.card} data-testid="chapter-card">
              <div style={styles.still}>
                {showStill ? (
                  <img
                    src={stillUrl(ch.thumb!)}
                    alt=""
                    loading="lazy"
                    style={styles.img}
                    onError={() => setFailed((prev) => new Set(prev).add(ch.id))}
                  />
                ) : (
                  <span style={styles.number} aria-hidden="true">
                    {n}
                  </span>
                )}
              </div>
              <figcaption style={styles.caption}>
                <span style={styles.name}>{name}</span>
                <span style={styles.time}>{formatChapterStart(ch.startTimeOffset)}</span>
              </figcaption>
            </figure>
          );
        })}
      </HorizontalRow>
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  section: {
    position: "relative",
    zIndex: 1,
    padding: "var(--space-4) var(--page-gutter)",
  },
  card: {
    flexShrink: 0,
    width: 240,
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-2)",
  },
  still: {
    width: "100%",
    aspectRatio: "16 / 9",
    borderRadius: "var(--r-card)",
    overflow: "hidden",
    background: "var(--bg-secondary)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  img: {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  },
  number: {
    fontSize: "var(--fs-subsection)",
    fontWeight: 700,
    color: "var(--text-secondary)",
  },
  caption: {
    display: "flex",
    justifyContent: "space-between",
    gap: "var(--space-2)",
    fontSize: "var(--fs-caption)",
  },
  name: {
    color: "var(--text-primary)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  time: {
    color: "var(--text-secondary)",
    flexShrink: 0,
    fontVariantNumeric: "tabular-nums",
  },
};

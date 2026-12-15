/**
 * Seek bar UI (A · Cinema, BAD-665): a full-width timeline with chapter
 * ticks, the elapsed time and current chapter on the left, the remaining
 * time and "Ends HH:MM" on the right, a draggable thumb, the buffered range,
 * and a lazy scrub preview on hover using the selected part's Plex index,
 * with the time and chapter name.
 */

import type { UseSeekBarResult } from "../../hooks/useSeekBar";
import type { PlexChapter } from "../../types/library";
import { formatTime, getEndsAt } from "../../utils/time-format";
import "./PlayerChrome.css";
import ScrubPreviewImage from "./ScrubPreviewImage";

interface SeekBarProps {
  seekBar: UseSeekBarResult;
  currentTime: number;
  duration: number;
  mobile: boolean;
  chapters?: PlexChapter[];
  previewIndexPath?: string | null;
  /** Builds an index image URL; width/height are a size hint. */
  stillUrl?: (path: string, width?: number, height?: number) => string;
}

/** Chapter containing `seconds`, or null when there are no chapters. */
export function chapterAt(
  chapters: PlexChapter[] | undefined,
  seconds: number,
): PlexChapter | null {
  if (!chapters || chapters.length === 0) return null;
  const ms = seconds * 1000;
  let found: PlexChapter | null = null;
  for (const ch of chapters) {
    if (ch.startTimeOffset <= ms) found = ch;
    else break;
  }
  return found;
}

/** "Chapter 3 · The Oude Kerk", or "Chapter 3" when Plex has no name. */
export function chapterLabel(ch: PlexChapter): string {
  const name = ch.tag?.trim();
  return name && !/^chapter\s*\d+$/i.test(name)
    ? `Chapter ${ch.index} · ${name}`
    : `Chapter ${ch.index}`;
}

/** Preview card width in px; used to keep the card inside the bar. */
const PREVIEW_W = 176;

function SeekBar({
  seekBar,
  currentTime,
  duration,
  mobile,
  chapters,
  stillUrl,
  previewIndexPath,
}: SeekBarProps) {
  const current = chapterAt(chapters, currentTime);
  const hovered =
    seekBar.hoverTime !== null ? chapterAt(chapters, seekBar.hoverTime) : null;
  const ticks =
    duration > 0 && chapters && chapters.length > 1
      ? chapters
          .slice(1)
          .map((ch) => (ch.startTimeOffset / 1000 / duration) * 100)
          .filter((pct) => pct > 0 && pct < 100)
      : [];
  const barWidth = seekBar.seekBarRef.current?.clientWidth ?? 0;
  const previewLeft =
    barWidth > PREVIEW_W
      ? Math.min(Math.max(seekBar.hoverX, PREVIEW_W / 2), barWidth - PREVIEW_W / 2)
      : seekBar.hoverX;
  // Millisecond offsets are relative to the selected media part. Round down
  // to one second so subpixel pointer movement does not create new requests.
  const previewStill = previewIndexPath && stillUrl && seekBar.hoverTime !== null
    && Number.isFinite(seekBar.hoverTime)
    ? stillUrl(`${previewIndexPath}/${Math.max(0, Math.floor(seekBar.hoverTime)) * 1000}`, 320, 180)
    : null;

  return (
    <div className="pc-seek" data-mobile={mobile || undefined}>
      <div className="pc-seek-labels">
        <span className="pc-seek-time">
          {formatTime(currentTime)}
          {current && (
            <span className="pc-seek-chapter" data-testid="seek-chapter">
              {" · "}
              {chapterLabel(current)}
            </span>
          )}
        </span>
        <span className="pc-seek-right">
          {duration > 0 && (
            <span className="pc-seek-ends">Ends {getEndsAt(currentTime, duration)}</span>
          )}
          <span className="pc-seek-time">-{formatTime(duration - currentTime)}</span>
        </span>
      </div>
      <div
        ref={seekBar.seekBarRef}
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.floor(duration)}
        aria-valuenow={Math.floor(currentTime)}
        aria-valuetext={
          current
            ? `${formatTime(currentTime)}, ${chapterLabel(current)}`
            : formatTime(currentTime)
        }
        tabIndex={0}
        className="pc-seek-bar"
        onMouseDown={seekBar.handleSeekMouseDown}
        onMouseMove={seekBar.handleSeekHover}
        onMouseLeave={seekBar.clearHover}
        onTouchStart={seekBar.handleTouchStart}
        onTouchMove={seekBar.handleTouchMove}
        onTouchEnd={seekBar.handleTouchEnd}
      >
        {/* Full-length track (BAD-624): without it only the buffered and
            played ranges are painted, so the bar looked like it spanned
            just the readahead window instead of the whole row. */}
        <div data-testid="seek-track" className="pc-seek-track" />
        <div
          className="pc-seek-buffered"
          style={{ width: `${seekBar.bufferedPercent}%` }}
        />
        <div
          className="pc-seek-progress"
          style={{ width: `${seekBar.progressPercent}%` }}
        />
        {ticks.map((pct) => (
          <span
            key={pct}
            className="pc-seek-tick"
            data-testid="seek-chapter-tick"
            style={{ left: `${pct}%` }}
            aria-hidden="true"
          />
        ))}
        <div
          className="pc-seek-thumb"
          style={{ left: `${seekBar.progressPercent}%` }}
        />
        {seekBar.hoverTime !== null && (
          <div
            className="pc-seek-preview"
            data-testid="seek-preview"
            data-still={previewStill ? "" : undefined}
            style={{ left: `${previewLeft}px` }}
          >
            <ScrubPreviewImage
              key={previewIndexPath && stillUrl ? stillUrl(previewIndexPath, 320, 180) : "none"}
              url={previewStill}
            />
            <span className="pc-seek-preview-label">
              {formatTime(seekBar.hoverTime)}
              {hovered && (
                <span className="pc-seek-preview-chapter">{chapterLabel(hovered)}</span>
              )}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export default SeekBar;

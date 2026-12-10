/**
 * Transport skip buttons — previous/next episode, chapter skip,
 * and hold-to-accelerate 10s skip with play/pause in the center.
 *
 * Memoized: nothing here displays the playhead, so the subtree skips
 * the 4 Hz time-pos re-renders. The live position is read at interaction
 * time through `currentTimeRef`, which the per-tick-rendering
 * PlayerControls keeps fresh.
 */

import { ChevronsLeft, ChevronsRight, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, Square } from "lucide-react";
import { memo, useRef, useCallback, useState } from "react";
import type { PlexChapter } from "../../types/library";
import { chapterLabel } from "./SeekBar";
import { useHoldToSkip } from "../../hooks/useHoldToSkip";

const SKIP_SECONDS = 10;

interface SkipButtonsProps {
  isPlaying: boolean;
  togglePlay: () => void;
  duration: number;
  /** Live playhead position (seconds), kept fresh by an ancestor that
   *  re-renders per time-pos tick. Read at interaction time only. */
  currentTimeRef: React.RefObject<number>;
  chapters?: PlexChapter[];
  seekFn: (time: number) => void;
  onActivity?: () => void;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  /** Stop playback and leave the player route — leftmost transport button. */
  onStop?: () => void;
  mobile: boolean;
  iconSmall: number;
  iconLarge: number;
  /** Viewport-resize nudge counter, forwarded from ControlsBottomBar
   *  (prexu-trbl). This component is independently memoized (see docblock
   *  above) with no prop tied to window size, so a plain resize otherwise
   *  never reconciles it — rendered as a `data-*` attribute on the
   *  Play/Pause button (always mounted) so the tick change is a real DOM
   *  mutation the WebView can key a repaint off, not just an inert prop. */
  reflowTick?: number;
  /** Drop prev/next-episode buttons at narrow widths (prexu-52ky). Computed
   *  by ControlsBottomBar from its measured row width — see
   *  `controlsCompaction.ts`. Play/pause and stop are never gated by this. */
  hideEpisodeNav?: boolean;
  /** Drop the prev/next-chapter (or 30s rewind/forward fallback) buttons at
   *  narrow widths (prexu-52ky), same source as `hideEpisodeNav`. */
  hideChapterNav?: boolean;
}

function SkipButtons({
  isPlaying,
  togglePlay,
  duration,
  currentTimeRef,
  chapters,
  seekFn,
  onActivity,
  onNextEpisode,
  onPrevEpisode,
  onStop,
  mobile,
  iconSmall,
  iconLarge,
  reflowTick = 0,
  hideEpisodeNav = false,
  hideChapterNav = false,
}: SkipButtonsProps) {
  const [skipIndicator, setSkipIndicator] = useState<string | null>(null);
  const skipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Refs for latest values so hold-to-skip callbacks always read current state
  const seekFnRef = useRef(seekFn);
  seekFnRef.current = seekFn;
  const durationRef = useRef(duration);
  durationRef.current = duration;

  const showSkipIndicator = useCallback(
    (label: string) => {
      if (skipTimerRef.current) clearTimeout(skipTimerRef.current);
      setSkipIndicator(label);
      skipTimerRef.current = setTimeout(() => setSkipIndicator(null), 600);
      onActivity?.();
    },
    [onActivity],
  );

  const skipBackward = useHoldToSkip({
    direction: "backward",
    onSkip: useCallback((seconds: number) => {
      seekFnRef.current(Math.max(0, currentTimeRef.current - seconds));
    }, [currentTimeRef]),
    onSkipLabel: showSkipIndicator,
  });

  const skipForward = useHoldToSkip({
    direction: "forward",
    onSkip: useCallback((seconds: number) => {
      seekFnRef.current(Math.min(durationRef.current, currentTimeRef.current + seconds));
    }, [currentTimeRef]),
    onSkipLabel: showSkipIndicator,
  });

  const handleChapterSkip = useCallback(
    (direction: "next" | "prev") => {
      const currentTime = currentTimeRef.current;
      if (chapters && chapters.length > 0) {
        const currentMs = currentTime * 1000;
        if (direction === "next") {
          const next = chapters.find((c) => c.startTimeOffset > currentMs + 1000);
          if (next) {
            seekFn(next.startTimeOffset / 1000);
            showSkipIndicator(chapterLabel(next));
            return;
          }
        } else {
          const sorted = [...chapters].sort((a, b) => b.startTimeOffset - a.startTimeOffset);
          const prev = sorted.find((c) => c.startTimeOffset < currentMs - 2000);
          if (prev) {
            seekFn(prev.startTimeOffset / 1000);
            showSkipIndicator(chapterLabel(prev));
            return;
          }
        }
      }
      const delta = direction === "next" ? 30 : -30;
      const target = Math.max(0, Math.min(duration, currentTime + delta));
      seekFn(target);
      showSkipIndicator(direction === "next" ? "+30" : "-30");
    },
    [chapters, duration, currentTimeRef, seekFn, showSkipIndicator],
  );

  const btnStyle = {
    ...styles.controlButton,
    ...(mobile ? { padding: "0.5rem" } : {}),
  };

  return (
    <>
      {/* Skip indicator overlay */}
      {skipIndicator && (
        <div style={styles.skipOverlay} key={skipIndicator + Date.now()}>
          <span
            style={
              skipIndicator.length > 5
                ? styles.skipOverlayChapter
                : styles.skipOverlayText
            }
          >
            {skipIndicator}
          </span>
        </div>
      )}

      {/* Previous episode — dropped first at narrow widths (prexu-52ky):
          "extras" relative to the core stop/skip/play-pause transport. */}
      {onPrevEpisode && !hideEpisodeNav && (
        <button onClick={onPrevEpisode} style={btnStyle} aria-label="Previous episode">
          <SkipBack size={iconSmall} aria-hidden="true" />
        </button>
      )}

      {/* Chapter back / 30s — also an "extra" dropped alongside episode nav
          at narrow widths (prexu-52ky). */}
      {!hideChapterNav && (
        <button
          onClick={() => handleChapterSkip("prev")}
          style={btnStyle}
          aria-label={chapters && chapters.length > 0 ? "Previous chapter" : "Rewind 30 seconds"}
        >
          <ChevronsLeft size={iconSmall} aria-hidden="true" />
        </button>
      )}

      {/* 10s back — hold to accelerate */}
      <button
        onPointerDown={skipBackward.onPointerDown}
        onPointerUp={skipBackward.onPointerUp}
        onPointerLeave={skipBackward.onPointerUp}
        onContextMenu={(e) => e.preventDefault()}
        style={btnStyle}
        aria-label={`Rewind ${SKIP_SECONDS} seconds`}
      >
        <RotateCcw size={iconSmall} aria-hidden="true" />
      </button>

      {/* Stop — leaves the player route entirely. Sits immediately left of
          Play/Pause to match the classic transport layout (⏹ ⏯). */}
      {onStop && (
        <button onClick={onStop} style={btnStyle} aria-label="Stop" title="Stop">
          <Square size={iconSmall} fill="currentColor" aria-hidden="true" />
        </button>
      )}

      {/* Play / Pause */}
      <button
        onClick={togglePlay}
        style={mobile ? { ...styles.playButton, width: "44px", height: "44px" } : styles.playButton}
        aria-label={isPlaying ? "Pause" : "Play"}
        data-reflow-tick={reflowTick}
      >
        {isPlaying ? (
          <Pause size={iconLarge} fill="currentColor" aria-hidden="true" />
        ) : (
          <Play size={iconLarge} fill="currentColor" aria-hidden="true" />
        )}
      </button>

      {/* 10s forward — hold to accelerate */}
      <button
        onPointerDown={skipForward.onPointerDown}
        onPointerUp={skipForward.onPointerUp}
        onPointerLeave={skipForward.onPointerUp}
        onContextMenu={(e) => e.preventDefault()}
        style={btnStyle}
        aria-label={`Forward ${SKIP_SECONDS} seconds`}
      >
        <RotateCw size={iconSmall} aria-hidden="true" />
      </button>

      {/* Chapter forward / 30s */}
      {!hideChapterNav && (
        <button
          onClick={() => handleChapterSkip("next")}
          style={btnStyle}
          aria-label={chapters && chapters.length > 0 ? "Next chapter" : "Forward 30 seconds"}
        >
          <ChevronsRight size={iconSmall} aria-hidden="true" />
        </button>
      )}

      {/* Next episode */}
      {onNextEpisode && !hideEpisodeNav && (
        <button onClick={onNextEpisode} style={btnStyle} aria-label="Next episode">
          <SkipForward size={iconSmall} aria-hidden="true" />
        </button>
      )}
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  // A · Cinema: round, transparent button inside a glass pill (BAD-665).
  controlButton: {
    background: "transparent",
    color: "var(--player-overlay-text)",
    minWidth: "40px",
    height: "40px",
    padding: "0 0.5rem",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "999px",
  },
  // Play/Pause: the one solid accent button in the bar.
  playButton: {
    background: "var(--accent-grad)",
    color: "var(--on-accent)",
    width: "52px",
    height: "52px",
    margin: "0 0.25rem",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: "50%",
    flexShrink: 0,
  },
  skipOverlay: {
    position: "absolute",
    top: "50%",
    left: "50%",
    transform: "translate(-50%, -50%)",
    zIndex: 20,
    pointerEvents: "none",
  },
  skipOverlayText: {
    fontSize: "3rem",
    fontWeight: 700,
    color: "rgba(255,255,255,0.85)",
    textShadow: "0 2px 12px rgba(0,0,0,0.6)",
    fontVariantNumeric: "tabular-nums",
  },
  skipOverlayChapter: {
    fontSize: "1.5rem",
    fontWeight: 600,
    color: "rgba(255,255,255,0.9)",
    textShadow: "0 2px 12px rgba(0,0,0,0.6)",
    background: "rgba(0,0,0,0.5)",
    padding: "0.35rem 1rem",
    borderRadius: "8px",
    whiteSpace: "nowrap" as const,
  },
};

export default memo(SkipButtons);

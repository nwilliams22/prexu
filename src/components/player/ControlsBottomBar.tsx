/**
 * Bottom controls row — transport buttons left, utility buttons right,
 * plus the track/enhancement/subtitle popup panels.
 *
 * Memoized over the tick-stable `PlayerChrome` slice: nothing rendered
 * here displays the playhead position, so the whole subtree skips the
 * 4 Hz time-pos re-renders. The seek bar (which does display time) lives
 * in PlayerControls above. Interaction-time position reads (chapter
 * skip, hold-to-skip) go through `currentTimeRef`.
 *
 * Responsive compaction (prexu-52ky): a ResizeObserver on the row measures
 * its own width and drives `computeControlsCompaction` (controlsCompaction.ts)
 * to shrink icons, then collapse the right cluster's secondary buttons into
 * an overflow "more" menu, then finally collapse subtitles too — pop-out and
 * fullscreen are NEVER collapsed so pop-out stays reachable in the row at any
 * width. This measurement is independent of the `reflowTick` prop below (a
 * real ResizeObserver fires on actual DOM size changes regardless of parent
 * re-renders), so it does not reintroduce the 4 Hz time-pos re-renders this
 * component is memoized to avoid.
 */

import { AudioLines, Captions, ChevronDown, Ellipsis, ListVideo, Maximize, Minimize, Minimize2, PictureInPicture, PictureInPicture2, SlidersHorizontal, Volume1, Volume2, VolumeX } from "lucide-react";
import { memo, useState, useEffect, useRef, useCallback } from "react";
import type { PlayerChrome } from "../../hooks/usePlayer";
import type { AudioEnhancementsResult } from "../../hooks/useAudioEnhancements";
import type { NormalizationPreset } from "../../types/preferences";
import type { PlexChapter } from "../../types/library";
import SkipButtons from "./SkipButtons";
import TrackMenu from "../TrackMenu";
import AudioEnhancementsPanel from "../AudioEnhancementsPanel";
import SubtitleSearchPanel from "./SubtitleSearchPanel";
import ControlsOverflowMenu, { type ControlsOverflowItem } from "./ControlsOverflowMenu";
import { computeControlsCompaction } from "./controlsCompaction";
import { logger } from "../../services/logger";
import { PLAYER_VOLUME_MAX, PLAYER_VOLUME_MIN } from "../../constants/playerLimits";

interface ControlsBottomBarProps {
  player: PlayerChrome;
  /** Live playhead position, kept fresh by PlayerControls (which re-renders
   *  per time-pos tick). Read at interaction time so this memoized tree
   *  doesn't need `currentTime` as a prop. */
  currentTimeRef: React.RefObject<number>;
  seekFn: (time: number) => void;
  mobile: boolean;
  syncIndicator?: React.ReactNode;
  chapters?: PlexChapter[];
  onActivity?: () => void;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  /** Stop button (leftmost transport) — leaves the player route. */
  onStop?: () => void;
  audioEnhancements?: AudioEnhancementsResult;
  onAudioEnhancementChange?: (changes: {
    volumeBoost?: number;
    normalizationPreset?: NormalizationPreset;
    audioOffsetMs?: number;
  }) => void;
  /** Picture-in-Picture (or pop-out on native — same button, different
   *  semantics per platform). On native the aria-label is overridden to
   *  "Pop out" via `isPopOutMode` so the button label matches the
   *  Win32-native floating-window behaviour. */
  isPiPActive?: boolean;
  isPiPSupported?: boolean;
  onTogglePiP?: () => void;
  /** Fullscreen toggle that hides the chrome synchronously before the
   *  resize (prexu-ngsa); falls back to player.toggleFullscreen. */
  onToggleFullscreen?: () => void;
  /** When true, the PiP/Pop-out button shows pop-out semantics ("Pop out"
   *  label and tooltip) instead of browser PiP. Set on the native player
   *  path (7il.4). */
  isPopOutMode?: boolean;
  /** In-window minimize support (7il.4). Currently Windows-only; the
   *  button only renders when both `isMinimizeSupported` and `onMinimize`
   *  are provided so HTML5/macOS paths show only the PiP button. */
  isMinimizeSupported?: boolean;
  isMinimizeActive?: boolean;
  onMinimize?: () => void;
  /** Queue */
  queueCount?: number;
  onToggleQueue?: () => void;
  /** Subtitle search */
  serverUri?: string;
  serverToken?: string;
  ratingKey?: string;
  onSubtitleDownloaded?: () => void;
  /** Fired with true while any popup (track menu, enhancements, subtitle
   *  panel) is open so the parent can pin the controls visible — OS-native
   *  widgets like the color picker emit no mousemove, and the auto-hide
   *  timer would otherwise unmount the popup mid-interaction. */
  onPanelPinChange?: (pinned: boolean) => void;
  /** Viewport-resize nudge counter forwarded from Player.tsx (prexu-0p3 /
   *  prexu-trbl). This component is memoized specifically to skip the 4 Hz
   *  time-pos re-renders (see docblock above), and none of its other props
   *  change on a plain window resize — so without this, a popout-exit/
   *  fullscreen-enter resize never reconciles this subtree and the button
   *  row visually keeps its old (e.g. popout-era) width for seconds until
   *  some unrelated prop happens to change. Rendered as a `data-*` attribute
   *  purely so the tick change is a real DOM mutation, not just an unused
   *  prop — mirrors how Player.tsx's own `data-render-tick` forces its
   *  fixed/absolute root to repaint at the new size. Optional/defaulted so
   *  callers that never resize (most tests) can ignore it. */
  reflowTick?: number;
  onTogglePlay?: () => void;
}

function ControlsBottomBar({
  player,
  onTogglePlay,
  currentTimeRef,
  seekFn,
  mobile,
  syncIndicator,
  chapters,
  onActivity,
  onNextEpisode,
  onPrevEpisode,
  onStop,
  audioEnhancements,
  onAudioEnhancementChange,
  isPiPActive,
  isPiPSupported,
  onTogglePiP,
  onToggleFullscreen,
  isPopOutMode,
  isMinimizeSupported,
  isMinimizeActive,
  onMinimize,
  queueCount,
  onToggleQueue,
  serverUri,
  serverToken,
  ratingKey,
  onSubtitleDownloaded,
  onPanelPinChange,
  reflowTick = 0,
}: ControlsBottomBarProps) {
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [subtitleMenuOpen, setSubtitleMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [enhancementsOpen, setEnhancementsOpen] = useState(false);
  const [subtitleSearchOpen, setSubtitleSearchOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  // True only while the native speed <select> popup is believed open
  // (BAD-624). The pin used to follow focus, but a native select keeps
  // focus after a pick, and neither window blur nor the pointer leaving
  // the window moves element focus — so the chrome stayed up for good.
  // The popup emits no page events, so "open" is inferred: set on the
  // opening mousedown / keyboard-open key, cleared on change, blur,
  // Escape/Enter, window blur, or the next genuine pointer movement over
  // the page (which only arrives once the popup has released the pointer).
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const speedOpenPointRef = useRef<{ x: number; y: number } | null>(null);
  // How the popup was last opened. After a pointer pick the select gives
  // focus back so player shortcuts (Space = pause) work as before the pick;
  // a keyboard pick keeps focus where the keyboard user left it.
  const speedOpenedByPointerRef = useRef(false);

  const anyPanelOpen =
    subtitleMenuOpen ||
    audioMenuOpen ||
    enhancementsOpen ||
    subtitleSearchOpen ||
    speedMenuOpen;

  useEffect(() => {
    if (!speedMenuOpen) return;
    const release = (reason: string) => {
      logger.debug("player", "speed menu pin released", { reason });
      speedOpenPointRef.current = null;
      setSpeedMenuOpen(false);
    };
    const onWindowBlur = () => release("window-blur");
    const onPointerMove = (e: MouseEvent) => {
      const origin = speedOpenPointRef.current;
      if (origin && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < 5) return;
      release("pointer-move");
    };
    const onLeave = () => release("pointer-left-window");
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("mousemove", onPointerMove);
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("mousemove", onPointerMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
    };
  }, [speedMenuOpen]);
  useEffect(() => {
    onPanelPinChange?.(anyPanelOpen);
    return () => onPanelPinChange?.(false);
  }, [anyPanelOpen, onPanelPinChange]);

  // Responsive compaction (prexu-52ky) — measure the row's own width with a
  // ResizeObserver rather than threading pixel values down from Player.tsx,
  // so this stays self-contained and fires on real layout changes even when
  // nothing re-renders this (memoized) subtree from above. `0` means
  // "not measured yet" and is treated as full width (see
  // computeControlsCompaction) so the bar never flashes a compacted layout
  // before the observer reports back.
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowWidth, setRowWidth] = useState(0);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = entry.contentRect.width;
      setRowWidth((prev) => {
        if (Math.round(prev) === Math.round(width)) return prev;
        logger.debug("player", "controls bar width changed", { width });
        return width;
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const compaction = computeControlsCompaction(rowWidth);

  useEffect(() => {
    logger.debug("player", "controls compaction level", {
      rowWidth,
      ...compaction,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    compaction.iconCompact,
    compaction.rightOverflow,
    compaction.hideSubtitlesInline,
    compaction.hideTransportExtras,
  ]);

  const baseIconSmall = mobile ? 26 : 22;
  const baseIconLarge = mobile ? 32 : 28;
  const iconSmall = compaction.iconCompact ? Math.max(16, baseIconSmall - 6) : baseIconSmall;
  const iconLarge = compaction.iconCompact ? Math.max(20, baseIconLarge - 6) : baseIconLarge;

  // Auto-close the overflow menu if a resize back to full width removes its
  // trigger button, rather than leaving an orphaned popup only closable via
  // Escape/backdrop-click.
  useEffect(() => {
    if (!compaction.rightOverflow) setMoreMenuOpen(false);
  }, [compaction.rightOverflow]);

  const openSubtitles = useCallback(() => {
    if (serverUri && serverToken && ratingKey) {
      setSubtitleSearchOpen((o) => !o);
    } else {
      setSubtitleMenuOpen((o) => !o);
    }
    setAudioMenuOpen(false);
    setEnhancementsOpen(false);
  }, [serverUri, serverToken, ratingKey]);

  const openAudio = useCallback(() => {
    setAudioMenuOpen((o) => !o);
    setSubtitleMenuOpen(false);
    setEnhancementsOpen(false);
  }, []);

  const openEnhancements = useCallback(() => {
    setEnhancementsOpen((o) => !o);
    setSubtitleMenuOpen(false);
    setAudioMenuOpen(false);
  }, []);

  const activateQueue = useCallback(() => {
    onToggleQueue?.();
    setSubtitleMenuOpen(false);
    setAudioMenuOpen(false);
    setEnhancementsOpen(false);
  }, [onToggleQueue]);

  // Items collapsed into the overflow "more" menu (prexu-52ky). Built every
  // render (cheap — a handful of plain objects) rather than memoized, since
  // this component only re-renders on real state/prop changes, never on the
  // 4 Hz time-pos ticks it's memoized against.
  const overflowItems: ControlsOverflowItem[] = [];

  if (compaction.hideSubtitlesInline) {
    overflowItems.push({
      key: "subtitles",
      label: "Subtitles",
      icon: (
        <Captions size={16} aria-hidden="true" />
      ),
      onClick: openSubtitles,
      active: player.selectedSubtitleId !== null,
    });
  }

  if (compaction.rightOverflow) {
    for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
      overflowItems.push({
        key: `rate-${rate}`,
        label: `Playback speed ${rate}×`,
        icon: <span aria-hidden="true">×</span>,
        onClick: () => player.setPlaybackRate(rate),
        active: player.playbackRate === rate,
      });
    }
    overflowItems.push({
      key: "audio",
      label: "Audio",
      icon: (
        <AudioLines size={16} aria-hidden="true" />
      ),
      onClick: openAudio,
    });

    if (audioEnhancements && !mobile) {
      overflowItems.push({
        key: "enhancements",
        label: "Audio enhancements",
        icon: (
          <SlidersHorizontal size={16} aria-hidden="true" />
        ),
        onClick: openEnhancements,
        active:
          audioEnhancements.volumeBoost > 1 ||
          audioEnhancements.normalizationPreset !== "off",
      });
    }

    if (onToggleQueue) {
      overflowItems.push({
        key: "queue",
        label: "Playback queue",
        icon: (
          <ListVideo size={16} aria-hidden="true" />
        ),
        onClick: activateQueue,
        badge: queueCount,
      });
    }

    if (isMinimizeSupported && onMinimize) {
      overflowItems.push({
        key: "minimize",
        label: isMinimizeActive ? "Restore from minimize" : "Minimize player to corner",
        icon: (
          <Minimize2 size={16} aria-hidden="true" />
        ),
        onClick: onMinimize,
        active: isMinimizeActive,
      });
    }
  }

  return (
    <>
      {/* Controls row */}
      <div
        ref={rowRef}
        style={styles.controlsRow}
        data-reflow-tick={reflowTick}
        data-compact={compaction.iconCompact || undefined}
      >
          {/* Left controls — transport */}
          <div
            style={{
              ...styles.controlsLeft,
              ...(mobile ? { gap: "0.25rem" } : {}),
            }}
          >
            <SkipButtons
              isPlaying={player.isPlaying}
              togglePlay={onTogglePlay ?? player.togglePlay}
              duration={player.duration}
              currentTimeRef={currentTimeRef}
              chapters={chapters}
              seekFn={seekFn}
              onActivity={onActivity}
              onNextEpisode={onNextEpisode}
              onPrevEpisode={onPrevEpisode}
              onStop={onStop}
              mobile={mobile}
              iconSmall={iconSmall}
              iconLarge={iconLarge}
              reflowTick={reflowTick}
              hideEpisodeNav={compaction.hideTransportExtras}
              hideChapterNav={compaction.hideTransportExtras}
            />

            {/* Volume — hidden on mobile */}
            {!mobile && (
              <div
                style={styles.volumeContainer}
                onMouseEnter={() => setVolumeOpen(true)}
                onMouseLeave={() => setVolumeOpen(false)}
              >
                <button
                  onClick={player.toggleMute}
                  style={styles.controlButton}
                  aria-label={player.isMuted ? "Unmute" : "Mute"}
                >
                  {player.isMuted || player.volume === 0 ? (
                    <VolumeX size={iconSmall} aria-hidden="true" />
                  ) : (
                    player.volume > 0.5 ? <Volume2 size={iconSmall} aria-hidden="true" color={player.volume > 1 ? "var(--accent)" : undefined} /> : <Volume1 size={iconSmall} aria-hidden="true" />
                  )}
                </button>
                {volumeOpen && (
                  <div style={styles.volumeSliderContainer}>
                    <input
                      type="range"
                      aria-label="Volume"
                      min={PLAYER_VOLUME_MIN}
                      max={PLAYER_VOLUME_MAX}
                      step={0.05}
                      value={player.isMuted ? 0 : player.volume}
                      onChange={(e) => player.setVolume(parseFloat(e.target.value))}
                      style={styles.volumeSlider}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right controls */}
          <div style={styles.controlsRight}>
            {syncIndicator}
            {!compaction.rightOverflow && <span className="pc-speed"><select
              className="pc-speed-select"
              aria-label="Playback speed"
              value={player.playbackRate}
              onChange={(event) => {
                player.setPlaybackRate(Number(event.target.value));
                setSpeedMenuOpen(false);
                if (speedOpenedByPointerRef.current) event.currentTarget.blur();
                speedOpenedByPointerRef.current = false;
                // Restart the normal idle countdown from the pick.
                onActivity?.();
              }}
              onMouseDown={(event) => {
                if (event.button !== 0) return;
                speedOpenPointRef.current = { x: event.clientX, y: event.clientY };
                speedOpenedByPointerRef.current = true;
                // A mousedown on an open select closes its popup.
                setSpeedMenuOpen((open) => !open);
                onActivity?.();
              }}
              onKeyDown={(event) => {
                const opens =
                  (event.altKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) ||
                  event.key === "F4" ||
                  event.key === " ";
                if (opens) {
                  speedOpenPointRef.current = null;
                  speedOpenedByPointerRef.current = false;
                  setSpeedMenuOpen(true);
                } else if (event.key === "Escape" || event.key === "Enter" || event.key === "Tab") {
                  setSpeedMenuOpen(false);
                }
                onActivity?.();
              }}
              onBlur={() => setSpeedMenuOpen(false)}
            >
              {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                <option key={rate} value={rate}>{rate}×</option>
              ))}
            </select><ChevronDown className="pc-speed-chevron" size={14} aria-hidden="true" /></span>}

            {/* Subtitle button — opens the full tabbed panel (tracks /
                search / style) directly. The compact TrackMenu is only the
                fallback when no server connection is available (local
                playback) since search needs the server.
                Priority tier 2 (prexu-52ky): collapses into the overflow
                menu only at the deepest compaction tier — pop-out and
                fullscreen (below) never do. */}
            {!compaction.hideSubtitlesInline && (
              <button
                onClick={openSubtitles}
                style={{
                  ...styles.controlButton,
                  ...(player.selectedSubtitleId !== null ? { color: "var(--accent)" } : {}),
                }}
                aria-label="Subtitles"
              >
                <Captions size={iconSmall} aria-hidden="true" />
              </button>
            )}

            {/* Audio / enhancements / queue / minimize — priority tier 3
                (prexu-52ky): the first group to collapse into the overflow
                "more" menu as the row narrows. */}
            {!compaction.rightOverflow && (
              <>
                <button
                  onClick={openAudio}
                  style={{
                    ...styles.controlButton,
                    ...(mobile ? { padding: "0.5rem" } : {}),
                  }}
                  aria-label="Audio"
                >
                  <AudioLines size={iconSmall} aria-hidden="true" />
                </button>

                {audioEnhancements && !mobile && (
                  <button
                    onClick={openEnhancements}
                    style={{
                      ...styles.controlButton,
                      ...(audioEnhancements.volumeBoost > 1 ||
                      audioEnhancements.normalizationPreset !== "off"
                        ? { color: "var(--accent)" }
                        : {}),
                    }}
                    aria-label="Audio enhancements"
                  >
                    <SlidersHorizontal size={iconSmall} aria-hidden="true" />
                  </button>
                )}

                {onToggleQueue && (
                  <button
                    onClick={activateQueue}
                    style={{
                      ...styles.controlButton,
                      position: "relative",
                    }}
                    aria-label="Playback queue"
                  >
                    <ListVideo size={iconSmall} aria-hidden="true" />
                    {queueCount !== undefined && queueCount > 0 && (
                      <span style={styles.queueBadge}>{queueCount}</span>
                    )}
                  </button>
                )}

                {isMinimizeSupported && onMinimize && (
                  <button
                    onClick={onMinimize}
                    style={{
                      ...styles.controlButton,
                      ...(isMinimizeActive ? { color: "var(--accent)" } : {}),
                      ...(mobile ? { padding: "0.5rem" } : {}),
                    }}
                    aria-label={
                      isMinimizeActive
                        ? "Restore from minimize"
                        : "Minimize player to corner"
                    }
                    title={
                      isMinimizeActive
                        ? "Restore player"
                        : "Minimize player to corner"
                    }
                  >
                    {/* "Window-restore-down" style: small box inside large box */}
                    <Minimize2 size={iconSmall} aria-hidden="true" />
                  </button>
                )}
              </>
            )}

            {/* Overflow "more" menu trigger (prexu-52ky) — only rendered once
                the row is narrow enough that something has actually been
                collapsed into it. */}
            {compaction.rightOverflow && (
              <button
                onClick={() => setMoreMenuOpen((o) => !o)}
                style={{
                  ...styles.controlButton,
                  ...(moreMenuOpen ? { color: "var(--accent)" } : {}),
                }}
                aria-label="More controls"
                title="More controls"
                aria-haspopup="menu"
                aria-expanded={moreMenuOpen}
              >
                <Ellipsis size={iconSmall} aria-hidden="true" />
              </button>
            )}

            {/* Pop-out (native) / Picture-in-Picture (HTML5) — priority
                tier 1 (prexu-52ky): NEVER collapses. In pop-out mode this
                is the primary action (the only way back to windowed mode
                short of PopoutExitButton's top-overlay affordance), so it
                must always be reachable directly in the row. */}
            {isPiPSupported && onTogglePiP && (
              <button
                onClick={onTogglePiP}
                style={{
                  ...styles.controlButton,
                  ...(isPiPActive ? { color: "var(--accent)" } : {}),
                  ...(mobile ? { padding: "0.5rem" } : {}),
                }}
                aria-label={
                  isPopOutMode
                    ? isPiPActive
                      ? "Exit pop-out"
                      : "Pop out floating player"
                    : isPiPActive
                      ? "Exit picture-in-picture"
                      : "Picture-in-picture"
                }
                title={
                  isPopOutMode
                    ? isPiPActive
                      ? "Exit pop-out"
                      : "Pop out floating player"
                    : isPiPActive
                      ? "Exit picture-in-picture"
                      : "Picture-in-picture"
                }
              >
                {isPiPActive ? (
                  <PictureInPicture2 size={iconSmall} aria-hidden="true" />
                ) : (
                  <PictureInPicture size={iconSmall} aria-hidden="true" />
                )}
              </button>
            )}

            {/* Fullscreen — priority tier 1 (prexu-52ky), same as pop-out:
                NEVER collapses. */}
            <button
              onClick={onToggleFullscreen ?? player.toggleFullscreen}
              style={{
                ...styles.controlButton,
                ...(mobile ? { padding: "0.5rem" } : {}),
              }}
              aria-label={player.isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            >
              {player.isFullscreen ? (
                <Minimize size={iconSmall} aria-hidden="true" />
              ) : (
                <Maximize size={iconSmall} aria-hidden="true" />
              )}
            </button>
          </div>
      </div>

      {/* Overflow "more" menu (prexu-52ky) — holds whatever the priority
          rules collapsed out of the row at the current width. */}
      {moreMenuOpen && compaction.rightOverflow && (
        <ControlsOverflowMenu
          items={overflowItems}
          onClose={() => setMoreMenuOpen(false)}
        />
      )}

      {/* Track selection menus */}
      {subtitleMenuOpen && (
        <TrackMenu
          label="Subtitles"
          tracks={player.subtitleTracks}
          selectedId={player.selectedSubtitleId}
          onSelect={player.selectSubtitleTrack}
          allowNone={player.subtitleTracks.length > 0}
          emptyMessage="No subtitle tracks available"
          onClose={() => setSubtitleMenuOpen(false)}
        />
      )}

      {audioMenuOpen && (
        <TrackMenu
          label="Audio"
          tracks={player.audioTracks}
          selectedId={player.selectedAudioId}
          onSelect={(id) => {
            if (id !== null) player.selectAudioTrack(id);
          }}
          emptyMessage="No other audio tracks available"
          onClose={() => setAudioMenuOpen(false)}
        />
      )}

      {enhancementsOpen && audioEnhancements && onAudioEnhancementChange && (
        <AudioEnhancementsPanel
          enhancements={audioEnhancements}
          onClose={() => setEnhancementsOpen(false)}
          onPersist={onAudioEnhancementChange}
        />
      )}

      {subtitleSearchOpen && serverUri && serverToken && ratingKey && (
        <SubtitleSearchPanel
          serverUri={serverUri}
          serverToken={serverToken}
          ratingKey={ratingKey}
          subtitleTracks={player.subtitleTracks}
          onSelectTrack={player.selectSubtitleTrack}
          selectedSubtitleId={player.selectedSubtitleId}
          onSubtitleDownloaded={onSubtitleDownloaded ?? (() => {})}
          onClose={() => setSubtitleSearchOpen(false)}
        />
      )}
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  controlsRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.75rem",
  },
  // Glass pills (A · Cinema): the controls are a fixed overlay, the one
  // place blur is allowed (BAD-639). Two grouped pills keep the number of
  // blurred layers over video small; Reduced makes them solid.
  controlsLeft: {
    display: "flex",
    alignItems: "center",
    gap: "0.25rem",
    padding: "4px",
    borderRadius: "999px",
    background: "var(--player-overlay-bg)",
    backdropFilter: "var(--overlay-blur)",
    WebkitBackdropFilter: "var(--overlay-blur)",
    border: "1px solid var(--player-overlay-border)",
  },
  controlsRight: {
    display: "flex",
    alignItems: "center",
    gap: "0.25rem",
    padding: "4px",
    borderRadius: "999px",
    background: "var(--player-overlay-bg)",
    backdropFilter: "var(--overlay-blur)",
    WebkitBackdropFilter: "var(--overlay-blur)",
    border: "1px solid var(--player-overlay-border)",
  },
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
  volumeContainer: {
    position: "relative",
    display: "flex",
    alignItems: "center",
  },
  volumeSliderContainer: {
    display: "flex",
    alignItems: "center",
    marginLeft: "0.25rem",
  },
  volumeSlider: {
    width: "80px",
    height: "4px",
    accentColor: "var(--accent)",
    cursor: "pointer",
  },
  queueBadge: {
    position: "absolute",
    top: "2px",
    right: "0px",
    fontSize: "0.55rem",
    fontWeight: 700,
    background: "var(--accent)",
    color: "var(--on-accent)",
    padding: "0px 4px",
    borderRadius: "6px",
    lineHeight: "1.4",
    pointerEvents: "none",
  },
};

export default memo(ControlsBottomBar);

/**
 * Full-page video player overlay.
 *
 * Mounted by PlayerOverlay (App.tsx) when PlayerContext has an active
 * session — never rendered as a route directly. Position-fixed full
 * viewport, so it visually replaces whatever's underneath while open
 * and instantly reveals it on stop.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import {
  usePlayerBrowserPiP,
  usePlayerSession,
  usePlayerMinimize,
  type PlayerWatchTogether,
} from "../contexts/PlayerContext";
import { getImageUrl } from "../services/plex-library";
import { usePlayer } from "../hooks/usePlayer";
import { SUPPORTS_PLAYER_MINIMIZE, SUPPORTS_PLAYER_POPOUT } from "../hooks/player/engineResolution";
import { useWatchTogether } from "../hooks/useWatchTogether";
import { useAudioEnhancements } from "../hooks/useAudioEnhancements";
import { usePreferences } from "../hooks/usePreferences";
import { useSkipSegments, clampSkipTarget } from "../hooks/player/useSkipSegments";
import { useShowCreditsLength } from "../hooks/player/useShowCreditsLength";
import { useSubtitleChromeMargin } from "../hooks/player/useSubtitleChromeMargin";
import { usePlayerControlsVisibility } from "../hooks/player/usePlayerControlsVisibility";
import { useVideoClickHandling } from "../hooks/player/useVideoClickHandling";
import { useEpisodeNavigation } from "../hooks/player/useEpisodeNavigation";
import { useQueueAutoPopulate } from "../hooks/player/useQueueAutoPopulate";
import { useQueue } from "../contexts/QueueContext";
import { useNextEpisodeDetection } from "../hooks/player/useNextEpisodeDetection";
import { usePlayerKeyboardShortcuts } from "../hooks/player/usePlayerKeyboardShortcuts";
import { useFocusPlayerOnOpen } from "../hooks/player/useFocusPlayerOnOpen";
import { usePictureInPicture } from "../hooks/player/usePictureInPicture";
import { usePopOutPlayer } from "../hooks/player/usePopOutPlayer";
import { usePlayerLifecycle } from "../hooks/player/usePlayerLifecycle";
import { usePostPlay } from "../hooks/player/usePostPlay";
import { usePostPlayContext } from "../hooks/player/usePostPlayContext";
import PlayerControls from "../components/PlayerControls";
import WatchTogetherMediaDetails from "../components/WatchTogetherMediaDetails";
import { ArrowLeft, Users } from "lucide-react";
import WatchTogetherLobby from "../components/WatchTogetherLobby";
import ParticipantOverlay from "../components/ParticipantOverlay";
import SyncIndicator from "../components/SyncIndicator";
import ErrorOverlay from "../components/player/ErrorOverlay";
import PopoutDragStrip from "../components/player/PopoutDragStrip";
import PopoutExitButton from "../components/player/PopoutExitButton";
import PopoutResizeZones from "../components/player/PopoutResizeZones";
import SkipSegmentButton from "../components/player/SkipSegmentButton";
import QualityFallbackPrompt from "../components/player/QualityFallbackPrompt";
import QueuePanel from "../components/player/QueuePanel";
import PostPlayScreen from "../components/player/PostPlayScreen";
import KeyboardShortcutsOverlay from "../components/player/KeyboardShortcutsOverlay";
import MinimizedPlayer from "../components/player/MinimizedPlayer";
import type { NormalizationPreset } from "../types/preferences";
import { logger } from "../services/logger";
import { hasNextItem as computeHasNextItem } from "./player-postplay-gate";
import { activeQueueFor, queueRelation, remainingIn } from "../utils/queue-relation";
import {
  derivePostPlayDetailProps,
  derivePostPlaySidePanelProps,
  deriveUpNextSlice,
} from "./player-postplay-props";
import { playQueueItem } from "./player-queue-navigation";
import { episodeToQueueItem } from "../utils/episode-queue-item";
import { probeLive } from "../services/probe-live";
import { playerStyles as styles } from "./Player.styles";

interface PlayerProps {
  ratingKey: string;
  /** ?offset=N override — null means use saved viewOffset. */
  offset: number | null;
  /** Watch Together session info — undefined for solo playback. */
  watchTogether?: PlayerWatchTogether;
}

function Player({ ratingKey, offset, watchTogether }: PlayerProps) {
  const { isAuthenticated, serverSelected, server } = useAuth();
  const playerSession = usePlayerSession();
  const playerMinimize = usePlayerMinimize();

  const player = usePlayer(ratingKey, watchTogether ? 0 : offset, { initiallyPaused: !!watchTogether });
  // Resolved once per mount by usePlayer (see engineResolution.ts) — safe
  // to read every render since it never changes for the lifetime of this
  // component instance. Window-management affordances gate on
  // SUPPORTS_PLAYER_MINIMIZE / SUPPORTS_PLAYER_POPOUT instead — native on
  // Linux has minimize IPC (prexu-axj4.5) but not pop-out yet (prexu-axj4.10).
  const isNativeEngine = player.engine === "native";

  // Watch Together — derive props from the session bundle (was previously
  // pulled from URL query params). useWatchTogether tolerates null inputs
  // for solo playback.
  const wt = useWatchTogether(
    player,
    watchTogether?.sessionId ?? null,
    watchTogether?.isHost ?? false,
    watchTogether?.relayUrl ?? null,
  );

  const [showSessionRoster, setShowSessionRoster] = useState(false);
  const inLobby = wt.isInSession && wt.lobby?.phase !== "playback";

  const { preferences, updatePreferences } = usePreferences();
  const pb = preferences.playback;

  // Subtitle styling — dispatched to the active backend (native uses libass
  // via invoke + ready-gated retry; HTML5 maintains a <style id="prexu-
  // subtitle-style"> tag with ::cue CSS derived from prefs). Player.tsx
  // doesn't know which is active — the hook contract does.
  //
  // Depend on `applySubtitleStyle` (a stable useCallback) rather than the
  // whole `player` object — `player` is a useMemo whose identity changes
  // on every time-pos tick (currentTime is in its deps). Using `player`
  // here would re-fire this effect ~4 times per second and pump the IPC
  // on every tick, which mpv's gpu-next vo cannot keep up with on the
  // main thread and the video stalls. (prexu-7tk)
  const { applySubtitleStyle, applyAudioEnhancement } = player;
  useEffect(() => {
    applySubtitleStyle({ size: pb.subtitleSize, style: pb.subtitleStyle });
  }, [applySubtitleStyle, pb.subtitleSize, pb.subtitleStyle]);

  // Body-transparency for the native-mpv path is owned by
  // useTransparentWindow inside PlayerOverlay (see hooks/player/
  // useTransparentWindow.ts).

  // Audio enhancements — Web Audio API processing graph
  const audioEnhancements = useAudioEnhancements(
    player.videoRef,
    pb.volumeBoost,
    pb.normalizationPreset,
    pb.audioOffsetMs,
  );

  const handleAudioEnhancementChange = useCallback(
    (changes: {
      volumeBoost?: number;
      normalizationPreset?: NormalizationPreset;
      audioOffsetMs?: number;
    }) => {
      // Web Audio side — authoritative for HTML5, additional layer on native.
      if (changes.volumeBoost !== undefined) {
        audioEnhancements.setVolumeBoost(changes.volumeBoost);
      }
      if (changes.normalizationPreset !== undefined) {
        audioEnhancements.setNormalizationPreset(changes.normalizationPreset);
      }
      if (changes.audioOffsetMs !== undefined) {
        audioEnhancements.setAudioOffsetMs(changes.audioOffsetMs);
      }
      // Backend IPC bridge — native dispatches to mpv; HTML5 is a no-op.
      applyAudioEnhancement({
        normalizationPreset: changes.normalizationPreset,
        audioOffsetMs: changes.audioOffsetMs,
      });
      updatePreferences({ playback: changes });
    },
    [audioEnhancements, updatePreferences, applyAudioEnhancement],
  );

  // Prime the native backend with current audio-enhancement prefs once.
  // useNativePlayer caches the latest applyAudioEnhancement call and
  // flushes it on player://ready, so persisted normalization/delay settings
  // survive cold start. HTML5's applyAudioEnhancement is a no-op (Web
  // Audio constructor args already covered initial values). Only fires
  // on mount — subsequent user changes go through handleAudioEnhancementChange.
  useEffect(() => {
    applyAudioEnhancement({
      normalizationPreset: pb.normalizationPreset,
      audioOffsetMs: pb.audioOffsetMs,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only prime
  }, []);

  // Sync main volume's above-1.0 boost to the audio graph's GainNode
  const { setMainBoost } = audioEnhancements;
  useEffect(() => {
    setMainBoost(Math.max(player.volume, 1));
  }, [player.volume, setMainBoost]);

  // Picture-in-Picture vs pop-out. On the native (mpv) path there's no
  // <video> element so the browser PiP API silently fails — we route the
  // PiP slot to our Win32-native floating pop-out window on Tauri, and
  // to the standard browser PiP everywhere else. The Rust side owns the
  // pop-out geometry (corner + size) and reads it from the persisted
  // store; user-driven resizes round-trip across sessions.
  //
  // The native path has a separate button for in-window minimize (the small
  // corner mode). The two modes are mutually exclusive — `handleMinimize`
  // exits pop-out first when needed, and `togglePiP` exits minimize first.
  // prexu-ngsa: forward declaration for the synchronous chrome-hide (the
  // real callback is defined with the resize machinery below; callbacks up
  // here call through the ref). Frontend-initiated transitions must hide the
  // chrome BEFORE invoking the Rust command — the host-window-busy event is
  // only a backstop, and its IPC delivery can lag by up to ~1s when the web
  // process is congested (observed live), leaving wrong-sized chrome visible.
  const beginHostTransitionRef = useRef<() => void>(() => {});

  const pip = usePictureInPicture(player.videoRef);
  const { setIsBrowserPiPActive } = usePlayerBrowserPiP();
  const browserPiPActive = !SUPPORTS_PLAYER_POPOUT && !isNativeEngine && pip.isPiPActive;
  useEffect(() => {
    setIsBrowserPiPActive(browserPiPActive);
    return () => setIsBrowserPiPActive(false);
  }, [browserPiPActive, setIsBrowserPiPActive]);
  const popOut = usePopOutPlayer();
  // Pop-out is native window management (Windows + Linux since
  // prexu-axj4.10) — gate on SUPPORTS_PLAYER_POPOUT, not the engine flag.
  // On native-but-no-popout platforms there's also no <video> element for
  // browser PiP, so the PiP slot is simply unsupported there. In-window
  // minimize (prexu-axj4.5) is a separate affordance rendered from
  // SUPPORTS_PLAYER_MINIMIZE below.
  const pipActive = SUPPORTS_PLAYER_POPOUT
    ? popOut.isPopOut
    : !isNativeEngine && pip.isPiPActive;
  const pipSupported = SUPPORTS_PLAYER_POPOUT
    ? popOut.isPopOutSupported
    : !isNativeEngine && pip.isPiPSupported;
  // Individual fields as deps — the pip/popOut result objects are rebuilt
  // each render, and using them whole would recreate these callbacks (and
  // break memoized chrome children downstream) on every render.
  const { isPopOut, togglePopOut } = popOut;
  const { togglePiP: toggleBrowserPiP } = pip;
  const togglePiP = useCallback(() => {
    if (SUPPORTS_PLAYER_POPOUT) {
      // Mutual exclusion with minimize: if currently minimized, restore
      // to full first, then pop out.
      if (playerMinimize.isMinimized) {
        playerMinimize.restoreFromMinimize();
      }
      // Exit direction only (prexu-ngsa): the enlarge back to full size is
      // where stale-viewport chrome is glaring. Enter (shrink) stays
      // un-hidden — hiding there only delayed the popout controls.
      if (isPopOut) beginHostTransitionRef.current();
      togglePopOut();
    } else if (!isNativeEngine) {
      toggleBrowserPiP();
    }
    // Native-but-no-popout (Linux, prexu-axj4.10): neither path applies —
    // pipSupported is already false there so the button isn't shown. Linux
    // native's window-management affordance is minimize instead, rendered
    // separately below via SUPPORTS_PLAYER_MINIMIZE.
  }, [togglePopOut, toggleBrowserPiP, playerMinimize, isNativeEngine, isPopOut]);

  const handleMinimize = useCallback(() => {
    // Mutual exclusion with pop-out: if currently popped out, exit
    // pop-out first, then minimize. isPopOut can only be true when
    // SUPPORTS_PLAYER_POPOUT is (Windows), so this is a no-op on Linux.
    if (SUPPORTS_PLAYER_POPOUT && isPopOut) {
      beginHostTransitionRef.current(); // exit-popout enlarge (prexu-ngsa)
      togglePopOut();
    }
    playerMinimize.minimize();
  }, [isPopOut, togglePopOut, playerMinimize]);

  // Controls visibility (auto-hide on inactivity)
  const { controlsVisible, resetHideTimer, handleMouseMove } =
    usePlayerControlsVisibility(player.isPlaying);
  // Pinned while a bottom-bar popup (subtitle panel, track menu, audio
  // enhancements) is open. OS-native widgets like the color picker generate
  // no mousemove, so without the pin the auto-hide timer would unmount the
  // popup mid-interaction.
  const [panelPinned, setPanelPinned] = useState(false);
  const recoveryVisible = wt.isInSession && (wt.resyncing || wt.struggling || wt.lobby?.hostAway || wt.participants.some((p) => p.state === "reconnecting"));
  const chromeVisible = controlsVisible || panelPinned || !!recoveryVisible;
  // CPU-starvation offer (prexu-wl3b.19): non-blocking, playback continues.
  const qualityFallbackPrompt = (stacked: boolean) =>
    player.qualityFallback?.offer && !player.isLoading && !player.playbackError ? (
      <QualityFallbackPrompt
        offer={player.qualityFallback.offer}
        onAccept={player.qualityFallback.accept}
        onDismiss={player.qualityFallback.dismiss}
        stacked={stacked}
      />
    ) : null;

  // Force chrome reflow when the WebView viewport changes (e.g. popout-exit,
  // fullscreen-enter). WebView2 + tao resize → CSS reflow is lazy; the fixed/
  // absolute chrome stays stale until the next repaint. A ResizeObserver on the
  // document root fires synchronously after layout, so bumping a counter here
  // triggers React to re-render the container, which forces the browser to
  // recalculate inset: 0 against the new viewport dimensions (prexu-0p3).
  //
  // This alone does NOT reach ControlsBottomBar/SkipButtons — both are
  // React.memo'd on tick-stable props (by design, so they skip the 4 Hz
  // time-pos churn — see PlayerControls.tickrender.test.tsx) and neither
  // depends on renderTick, so a bump here never touches their props and
  // React bails before reconciling them. Their DOM subtree stays visually
  // stale (WebKitGTK/Linux popout-exit: the button row keeps its
  // popout-era width for seconds) until something UNRELATED changes
  // `player.chrome` identity and finally forces a real commit. Threading
  // renderTick down as `reflowTick` (below) gives them the same nudge the
  // outer container gets, without reintroducing the per-tick churn they
  // were memoized to avoid — renderTick only changes on real resizes
  // (prexu-trbl).
  const [renderTick, setRenderTick] = useState(0);
  useEffect(() => {
    const el = document.documentElement;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      logger.debug("player", "viewport resize — nudging chrome reflow", { width, height });
      setRenderTick((t) => t + 1);
    });
    observer.observe(el);
    logger.debug("player", "chrome reflow observer attached");
    return () => {
      observer.disconnect();
      logger.debug("player", "chrome reflow observer detached");
    };
  }, []);

  // Native subs sit above the control bar while it is shown (prexu-yox2).
  // Pop-out and minimize own their own subtitle placement.
  useSubtitleChromeMargin({
    enabled: isNativeEngine && !isPopOut && !playerMinimize.isMinimized,
    ready: isNativeEngine && player.duration > 0,
    chromeVisible,
    layoutKey: renderTick,
  });

  // Hide the player chrome (controls + gradient) WHILE the window is actively
  // being resized. The mpv host (a native Win32 HWND) tracks the new size
  // instantly, but the WebView2-composited chrome repaints a frame or more
  // behind during a fast drag, so any *visible* controls appear to lag the
  // video edge. Dragging the window edge isn't a controls interaction, so
  // hiding the chrome for the duration removes the only thing that can look
  // out-of-sync — the video resizes natively-smooth. (This is also why a
  // resize with controls already auto-hidden looked perfect: nothing on top
  // to lag.) Does NOT touch the reflow effect above.
  //
  // Drag-START is detected from the browser `resize` event. Drag-END is the
  // tricky part: under a heavy 4K resize the webview saturates and any
  // resize-derived "it stopped" signal (ResizeObserver, Tauri window://resized)
  // arrives SECONDS late and backlogs, which made the controls take seconds to
  // return. Instead we clear on the first real pointer interaction — the user
  // moving the mouse to reach for the controls is a signal the webview delivers
  // promptly — with a timeout fallback so the chrome never stays stuck hidden.
  const [isResizing, setIsResizing] = useState(false);
  const resizeFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endResize = useCallback(() => {
    if (resizeFallbackRef.current) {
      clearTimeout(resizeFallbackRef.current);
      resizeFallbackRef.current = null;
    }
    setIsResizing((r) => (r ? false : r));
  }, []);
  useEffect(() => {
    const onResize = () => {
      setIsResizing(true);
      if (resizeFallbackRef.current) clearTimeout(resizeFallbackRef.current);
      // Safety net: if the user never moves the mouse after the drag, reveal
      // the chrome anyway shortly after resize events stop.
      resizeFallbackRef.current = setTimeout(endResize, 400);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (resizeFallbackRef.current) clearTimeout(resizeFallbackRef.current);
    };
  }, [endResize]);

  // prexu-uf4m: popout enter/exit is a programmatic mega-resize, and
  // WebKitGTK's layout — and with it the browser `resize` event the drag
  // path above keys on — lags it by up to ~1s at 4K. Waiting for that event
  // hides the chrome only AFTER it was already visibly wrong-sized. Rust
  // brackets host-window transitions with player://host-window-busy/-ready,
  // so hide at busy (T0, before the resize even starts) and reveal on the
  // first viewport reflow that follows (the renderTick effect below): the
  // chrome reappears the moment its layout is actually correct. Pointer
  // movement and the fallback timer below still reveal it early if the
  // reflow signal never comes.
  const hostTransitionRef = useRef(false);
  const beginHostTransition = useCallback(() => {
    logger.debug("player", "host transition begin — hiding chrome");
    hostTransitionRef.current = true;
    setIsResizing(true);
    if (resizeFallbackRef.current) clearTimeout(resizeFallbackRef.current);
    resizeFallbackRef.current = setTimeout(endResize, 1500);
  }, [endResize]);
  // Frontend-initiated transitions (popout exit, fullscreen) call this
  // synchronously at the invoke site via the ref declared above — before the
  // Rust command even runs. The busy listener below is the backstop for any
  // transition initiated elsewhere.
  beginHostTransitionRef.current = beginHostTransition;
  useEffect(() => {
    // Native shell only — the browser/e2e builds never emit these events.
    if (!SUPPORTS_PLAYER_POPOUT) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const un = await listen("player://host-window-busy", () => {
          logger.debug("player", "host-window-busy — hiding chrome for host transition");
          beginHostTransition();
        });
        if (cancelled) un();
        else unlisten = un;
      } catch (err) {
        logger.warn("player", "host-window-busy listen failed", String(err));
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [beginHostTransition]);
  // Fullscreen resizes the window as violently as popout exit — hide first,
  // synchronously, for every entry point (double-click, keyboard, the
  // bottom-bar button via the onToggleFullscreen prop).
  const toggleFullscreenWithTransition = useCallback(() => {
    beginHostTransition();
    player.toggleFullscreen();
  }, [beginHostTransition, player.toggleFullscreen]);
  const exitPopOutWithTransition = useCallback(() => {
    beginHostTransition();
    togglePopOut();
  }, [beginHostTransition, togglePopOut]);
  useEffect(() => {
    if (hostTransitionRef.current) {
      hostTransitionRef.current = false;
      logger.debug("player", "viewport reflow after host transition — revealing chrome");
      endResize();
    }
  }, [renderTick, endResize]);

  // Sync-aware play/seek
  const togglePlay = wt.isInSession ? wt.syncTogglePlay : player.togglePlay;
  const seek = wt.isInSession ? wt.syncSeek : player.seek;

  // Click-to-pause / double-click-fullscreen
  const handleVideoClick = useVideoClickHandling(
    togglePlay,
    toggleFullscreenWithTransition,
    resetHideTimer,
  );

  // Playback queue
  const { queue: savedQueue, playNext: queuePlayNext, playPrev: queuePlayPrev } = useQueue();
  // Only the part of the saved queue that belongs to the playing item drives
  // Up Next, Next/Previous and PostPlay. A leftover episode queue or an old
  // Play All that does not contain this item is "detached" and ignored here
  // (BAD-718).
  const queueIsActive = queueRelation(savedQueue, ratingKey) !== "detached";
  const queue = useMemo(() => activeQueueFor(savedQueue, ratingKey), [savedQueue, ratingKey]);
  const remainingCount = remainingIn(queue);
  const playNext = useCallback(() => (queueIsActive ? queuePlayNext() : null), [queueIsActive, queuePlayNext]);
  const playPrev = useCallback(() => (queueIsActive ? queuePlayPrev() : null), [queueIsActive, queuePlayPrev]);
  const [queuePanelOpen, setQueuePanelOpen] = useState(false);
  const toggleQueuePanel = useCallback(() => setQueuePanelOpen((v) => !v), []);

  // Auto-populate queue for episodes
  useQueueAutoPopulate(server?.uri, server?.accessToken, ratingKey, player.itemType);

  // Episode navigation — uses queue when available, falls back to Plex API
  const episodeNav = useEpisodeNavigation(
    server,
    ratingKey,
    player.itemType,
  );

  const { seek: seekQueue, isPlaying: queueIsPlaying, togglePlay: toggleQueuePlay } = player;
  const canChangeItem = !wt.isInSession || wt.isHost;
  const handleNextEpisode = useCallback(() => {
    if (!canChangeItem) return;
    const next = playNext();
    if (next && wt.isInSession) {
      wt.loadNextEpisode(next.ratingKey, next.title, next.type);
      return;
    }
    if (next) {
      // Mutate ratingKey in place — usePlayer's ratingKey effect re-inits
      // playback. AppLayout + the page underneath stay mounted.
      playQueueItem(next.ratingKey, ratingKey, { seek: seekQueue, isPlaying: queueIsPlaying, togglePlay: toggleQueuePlay }, playerSession.replaceRatingKey);
    } else if (!wt.isInSession && episodeNav.handleNextEpisode) {
      episodeNav.handleNextEpisode();
    }
  }, [canChangeItem, wt.isInSession, wt.loadNextEpisode, playNext, episodeNav.handleNextEpisode, playerSession, ratingKey, seekQueue, queueIsPlaying, toggleQueuePlay]);

  const handlePrevEpisode = useCallback(() => {
    if (!canChangeItem) return;
    const prev = playPrev();
    if (prev && wt.isInSession) {
      wt.loadNextEpisode(prev.ratingKey, prev.title, prev.type);
      return;
    }
    if (prev) {
      playQueueItem(prev.ratingKey, ratingKey, { seek: seekQueue, isPlaying: queueIsPlaying, togglePlay: toggleQueuePlay }, playerSession.replaceRatingKey);
    } else if (!wt.isInSession && episodeNav.handlePrevEpisode) {
      episodeNav.handlePrevEpisode();
    }
  }, [canChangeItem, wt.isInSession, wt.loadNextEpisode, playPrev, episodeNav.handlePrevEpisode, playerSession, ratingKey, seekQueue, queueIsPlaying, toggleQueuePlay]);

  // "Logical next" — there is a real successor to the currently playing
  // item. Used by:
  //   - PostPlayScreen trigger (only auto-prompt when there's a real next;
  //     standalone movies and final-episodes-with-empty-queue should NOT)
  //   - SkipSegmentButton's "Next Episode" vs "Skip Credits" label
  //   - useSkipSegments synthetic-credits gate (see hasNextEpisode arg)
  //
  // Decision lives in player-postplay-gate.ts so it can be unit-tested
  // directly. See that file's docblock for the rules.
  const hasNextItem = canChangeItem && computeHasNextItem({
    itemType: player.itemType,
    ratingKey,
    queue,
    hasPlexNextEpisode: episodeNav.handleNextEpisode != null,
  });

  // Keep a ref to isFullscreen so lifecycle callbacks (useCallback with
  // stable deps) always read the latest value at click time.
  const playerIsFullscreenRef = useRef(player.isFullscreen);
  playerIsFullscreenRef.current = player.isFullscreen;

  // Player lifecycle — exit/prepareNavAway/navAwayPreservingMount.
  const lifecycle = usePlayerLifecycle({
    player,
    popOut,
    playerSession,
    isFullscreenRef: playerIsFullscreenRef,
  });

  const fallbackNextItem = useMemo(
    () => (episodeNav.nextEpisode ? episodeToQueueItem(episodeNav.nextEpisode) : null),
    [episodeNav.nextEpisode],
  );

  // Post-play overlay state + EOF handling + mini-mode handoff.
  const postPlay = usePostPlay({
    player,
    queue,
    ratingKey,
    itemType: player.itemType,
    hasNextItem,
    fallbackNextItem,
    wtInSession: wt.isInSession,
    isMinimized: playerMinimize.isMinimized,
    autoPlayEnabled: pb.autoPlayEnabled,
    server,
    onAdvanceNext: handleNextEpisode,
    onExit: lifecycle.exit,
    onRestoreFromMinimize: playerMinimize.restoreFromMinimize,
  });

  // Skip intro/credits segments. ratingKey passed as the reset trigger so
  // dismissals + last-active state clear cleanly on every episode change
  // (Player.tsx stays mounted across same-route param navigations).
  // duration + hasNextItem fuel the synthetic "Next Episode" prompt for
  // episodes Plex didn't provide a credits marker for. The estimated
  // credits-window length comes from useShowCreditsLength which medians
  // sibling episodes' credits markers — usually a tighter fit than the
  // hard-coded 90s default. Falls back to 90s when fewer than 3 siblings
  // have markers (i.e. the parent season is too sparse to be useful).
  // hasNextItem is declared earlier — see comment near PostPlayScreen.
  const estimatedCreditsLengthMs = useShowCreditsLength(
    server,
    player.itemType === "episode" ? player.parentRatingKey : undefined,
  );
  const { activeSegment, dismissSegment } = useSkipSegments(
    player.markers,
    player.chapters,
    player.currentTime,
    { intro: pb.skipIntroEnabled, credits: pb.skipCreditsEnabled },
    ratingKey,
    player.duration,
    hasNextItem,
    estimatedCreditsLengthMs,
  );

  const handleSkipSegment = useCallback(() => {
    if (!activeSegment) return;
    // Skip Credits with no continuation = "I'm done watching". Exit the
    // player immediately rather than seeking to a paused-at-EOF black
    // frame. mpv's eof-reached property is unreliable on the seek-past-
    // end path anyway (movie test, 2026-05-03), so we don't even rely on
    // the EOF event firing — go straight to lifecycle.exit.
    if (activeSegment.type === "credits" && !hasNextItem && !wt.isInSession) {
      logger.info("player", "Skip Credits with no continuation — exiting player");
      lifecycle.exit();
      return;
    }
    // Clamp seek target away from exact file end (prexu-7fe.2). When
    // the synthetic credits segment is in play, activeSegment.endTime
    // equals player.duration; seeking to duration parks the playhead
    // at EOF without playback consuming the final frame, so mpv's
    // eof-reached property never flips and postplay autoplay never
    // fires. See clampSkipTarget docs for rationale.
    seek(clampSkipTarget(activeSegment.endTime, player.duration));
    // Force-resume play on Skip Credits (prexu-7fe.2 follow-up): if
    // the user paused mid-credits and then clicked Skip Credits, the
    // clamp alone leaves playback parked at duration-0.5s with no
    // forward motion, so eof-reached never fires and postplay never
    // shows. Skip Credits is an explicit "I'm done with this ep, move
    // on" gesture — resuming play matches that intent and lets the
    // 0.5s tail roll naturally to EOF. Only applies to credits skips;
    // intro skips leave the user's pause state alone (paused at intro
    // is a "let me read this" gesture, not "advance me").
    if (activeSegment.type === "credits" && !player.isPlaying) {
      togglePlay();
    }
  }, [
    activeSegment,
    seek,
    hasNextItem,
    wt.isInSession,
    lifecycle,
    player.duration,
    player.isPlaying,
    togglePlay,
  ]);

  // Next episode detection for Watch Together host
  const nextEp = useNextEpisodeDetection(
    wt.isInSession,
    wt.isHost,
    server,
    ratingKey,
  );

  // The host alone advances the group. The relay resets readiness and both
  // clients prepare the new episode behind the shared lobby before starting.
  useEffect(() => {
    if (wt.hostReachedEof && wt.isHost && nextEp) {
      wt.loadNextEpisode(nextEp.ratingKey, nextEp.title);
    }
  }, [wt.hostReachedEof, wt.isHost, wt.loadNextEpisode, nextEp]);

  // Keyboard shortcuts overlay
  const [showShortcuts, setShowShortcuts] = useState(false);
  const toggleShortcuts = useCallback(() => setShowShortcuts((v) => !v), []);

  // Cold-start affordance — first play after install can take ~30s before
  // first frame (libmpv-2.dll page-in, AV first-execution scan, hwdec
  // probing). Spinner alone leaves the user wondering if the app is hung.
  // After 1.5s of isLoading we surface explanatory text. Warm second-plays
  // resolve in <1s so the message never appears in normal use.
  const [showLoadingMsg, setShowLoadingMsg] = useState(false);
  useEffect(() => {
    if (!player.isLoading) {
      setShowLoadingMsg(false);
      return;
    }
    const id = window.setTimeout(() => setShowLoadingMsg(true), 1500);
    return () => window.clearTimeout(id);
  }, [player.isLoading]);

  // Previous-button handler: uses lifecycle.navAwayPreservingMount which
  // drops fullscreen but deliberately does NOT prepareNavAway (Player
  // stays mounted across the ratingKey swap — see the hook's docblock).
  const handlePreviousFromTopBar = useCallback(
    () => lifecycle.navAwayPreservingMount(handlePrevEpisode),
    [lifecycle, handlePrevEpisode],
  );

  // Whether the top-left "Previous" button should appear. True if the queue
  // has an item before the current index, or Plex's adjacent-episode API
  // returned a previous episode. Hidden otherwise (first episode of season,
  // single movie, etc.) — Exit is always available.
  const hasPrevious =
    canChangeItem && (queue.currentIndex > 0 || (!wt.isInSession && episodeNav.handlePrevEpisode != null));

  usePlayerKeyboardShortcuts({
    enabled: !browserPiPActive && !inLobby && !showSessionRoster,
    togglePlay,
    seek,
    currentTime: player.currentTime,
    duration: player.duration,
    volume: player.volume,
    setVolume: player.setVolume,
    toggleFullscreen: toggleFullscreenWithTransition,
    toggleMute: player.toggleMute,
    isFullscreen: player.isFullscreen,
    panelOpen: panelPinned || (queuePanelOpen && !wt.isInSession),
    shortcutsOpen: showShortcuts,
    onBack: lifecycle.exit,
    resetHideTimer,
    chapters: player.chapters,
    volumeBoost: audioEnhancements.volumeBoost,
    normalizationPreset: audioEnhancements.normalizationPreset,
    onAudioEnhancementChange: handleAudioEnhancementChange,
    onNextEpisode: handleNextEpisode,
    onPrevEpisode: handlePrevEpisode,
    togglePiP,
    onToggleShortcuts: toggleShortcuts,
  });

  useEffect(() => {
    if (wt.sessionEnded) void lifecycle.exit();
  }, [wt.sessionEnded, lifecycle.exit]);

  // Publish the same committed handlers used by the visible controls. The
  // bridge is mounted only in a native-authorized probe run.
  useEffect(() => {
    const live = {
      player, stop: lifecycle.exit, toggleFullscreen: toggleFullscreenWithTransition,
      togglePopout: togglePiP, minimize: handleMinimize,
      restore: playerMinimize.restoreFromMinimize, mini: playerMinimize.isMinimized,
      popout: isPopOut, supportsMini: SUPPORTS_PLAYER_MINIMIZE,
      supportsPopout: SUPPORTS_PLAYER_POPOUT,
    };
    probeLive.player = live;
    return () => { if (probeLive.player === live) probeLive.player = null; };
  }, [player, lifecycle.exit, toggleFullscreenWithTransition, togglePiP,
    handleMinimize, playerMinimize.restoreFromMinimize, playerMinimize.isMinimized, isPopOut]);

  // Set document title
  useEffect(() => {
    if (player.title) document.title = `${player.title} - Prexu`;
  }, [player.title]);

  // Tick-stable props for the controls tree. PlayerControls re-renders per
  // time-pos tick by design (it owns the seek bar), but its memoized
  // ControlsBottomBar child must only see identity-stable props — inline
  // arrows / fresh JSX here would defeat that memo every render.
  const { refreshSubtitlesAfterDownload } = player;
  const handleSubtitleDownloaded = useCallback(
    () => void refreshSubtitlesAfterDownload(),
    [refreshSubtitlesAfterDownload],
  );
  const syncIndicator = useMemo(
    () =>
      wt.isInSession ? (
        <SyncIndicator
          waitingForHost={wt.lobby?.hostAway || (wt.isHost && wt.syncStatus === "disconnected")}
          resyncing={wt.resyncing}
          struggling={wt.struggling}
          catchingUp={wt.catchingUp}
          syncStatus={wt.syncStatus}
          participantCount={wt.lobby ? wt.participants.length : wt.participants.length + 1}
        />
      ) : undefined,
    [wt.isInSession, wt.syncStatus, wt.participants.length, wt.catchingUp, wt.lobby, wt.isHost, wt.resyncing, wt.struggling],
  );

  // Memoized URL builders and derived post-play props — stable across the
  // per-tick re-renders driven by currentTime, so the PostPlayScreen and
  // QueuePanel memo boundaries aren't pierced by inline lambdas or fresh
  // object references on every render. (prexu-bgz.35)
  const postPlayPosterUrl = useCallback(
    (path: string, width = 480, height = 270) =>
      server
        ? getImageUrl(server.uri, server.accessToken, path, width, height)
        : "",
    [server?.uri, server?.accessToken],
  );
  const queuePanelPosterUrl = useCallback(
    (path: string) =>
      server
        ? getImageUrl(server.uri, server.accessToken, path, 100, 68)
        : "",
    [server?.uri, server?.accessToken],
  );
  const postPlayDetailProps = useMemo(
    () => derivePostPlayDetailProps(postPlay.postPlayDetail),
    [postPlay.postPlayDetail],
  );
  const postPlayContext = usePostPlayContext(
    postPlay.showPostPlay ? server : null,
    postPlay.showPostPlay ? postPlay.postPlayDetail : null,
  );
  const postPlaySidePanelProps = useMemo(
    () => derivePostPlaySidePanelProps(postPlayContext),
    [postPlayContext],
  );
  const upNextSlice = useMemo(
    () => deriveUpNextSlice(queue),
    [queue],
  );

  // Focus the full player when it opens so the first Tab lands on a player
  // control, not on the (now inert) page that launched playback (BAD-782).
  const containerRef = useRef<HTMLDivElement>(null);
  useFocusPlayerOnOpen(
    containerRef,
    !browserPiPActive && !(SUPPORTS_PLAYER_MINIMIZE && playerMinimize.isMinimized),
  );

  // Auth guards — placed after all hooks to respect React rules of hooks
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!serverSelected) return <Navigate to="/servers" replace />;

  // Minimized branch — render just the mini corner region with MiniChrome.
  // All hooks above still run (so playback, WT, timeline reporting, etc.
  // continue) but the full-viewport chrome, PostPlayScreen,
  // KeyboardShortcutsOverlay, etc. are suppressed so the routes underneath
  // remain interactive. The mpv host has already been shrunk by the
  // Rust-side player_enter_minimize call from PlayerContext.minimize();
  // this just makes the React chrome match.
  // SUPPORTS_PLAYER_MINIMIZE gate is belt-and-suspenders here: isMinimized
  // can only be true if handleMinimize's UI affordance was rendered (which
  // already gates on this same constant) AND PlayerContext.minimize()
  // itself let the call through — see engineResolution.ts.
  if (SUPPORTS_PLAYER_MINIMIZE && playerMinimize.isMinimized) {
    return (
      <MinimizedPlayer
        player={player}
        playerMinimize={playerMinimize}
        togglePlay={togglePlay}
        seek={seek}
        onExit={lifecycle.exit}
        controlsVisible={controlsVisible}
        resetHideTimer={resetHideTimer}
        handleMouseMove={handleMouseMove}
        activeSegment={activeSegment}
        onSkipSegment={handleSkipSegment}
        hasNextItem={hasNextItem}
        onNextEpisode={canChangeItem ? handleNextEpisode : undefined}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      data-testid="player-root"
      data-render-tick={renderTick}
      inert={browserPiPActive}
      aria-hidden={browserPiPActive || undefined}
      style={{
        ...styles.container,
        // Keep the same video mounted and laid out so WebKit continues PiP.
        // Opacity hides its placeholder; inert releases keyboard focus to the library.
        opacity: browserPiPActive ? 0 : 1,
        pointerEvents: browserPiPActive ? "none" : "auto",
        // On the native player path the actual video lives in a sibling
        // Win32 HWND BEHIND this transparent webview. Painting black here
        // would occlude it. HTML5 path keeps black so the <video> letterbox
        // stays cinema-style.
        background: isNativeEngine ? "transparent" : styles.container?.background,
        cursor: inLobby || showSessionRoster || chromeVisible ? "default" : "none",
      }}
      onMouseMove={(e) => {
        // A real pointer move means the drag-resize is over and the user is
        // reaching for the chrome — reveal it immediately (see isResizing).
        // endResize stays unconditional (pre-axj4.4 behavior); the event is
        // forwarded so the hook's synthetic-mousemove guard can distinguish
        // genuine pointer displacement from engine-dispatched moves fired
        // when layout changes under a stationary cursor (Linux/WebKitGTK —
        // see usePlayerControlsVisibility's docblock).
        endResize();
        handleMouseMove(e);
      }}
    >
      {/* Video element — only used on the HTML5 path. On native path
          videoRef is never populated, so we hide the element entirely so
          its default black box doesn't occlude the host window. */}
      {isNativeEngine ? (
        /* Transparent click target for the native path — click to
           play/pause, double-click to fullscreen, same as the HTML5
           <video> element. */
        <div
          style={styles.nativeClickTarget}
          onClick={handleVideoClick}
        />
      ) : (
        <video
          // Web Audio must have CORS access or it silently zeros direct-file audio.
          crossOrigin="anonymous"
          ref={player.videoRef}
          style={styles.video}
          playsInline
          onClick={handleVideoClick}
        />
      )}

      <div inert={inLobby || showSessionRoster} aria-hidden={inLobby || showSessionRoster || undefined}>
      {/* Pop-out drag strip (prexu-6qz): hover-reveal handle for the
          borderless floating window. Native popout path only; follows the
          controls auto-hide state. See PopoutDragStrip for the rationale.

          PopoutExitButton (prexu-f4o4) is a sibling of the strip — a
          small always-reachable exit affordance so the pop-out toggle is
          never stranded off-screen behind ControlsBottomBar's cropped
          button row at small popout sizes. PopoutResizeZones (prexu-f4o4)
          adds cursor-only feedback at the window edges/corners so the
          already-working edge drag-resize is discoverable — see that
          component's docblock for why the compositor never shows resize
          cursors here on its own. */}
      {SUPPORTS_PLAYER_POPOUT && popOut.isPopOut && (
        <>
          <PopoutDragStrip visible={chromeVisible} />
          <PopoutExitButton visible={chromeVisible} onExit={exitPopOutWithTransition} />
          <PopoutResizeZones />
        </>
      )}

      {/* Loading overlay */}
      {player.isLoading && (
        <div style={styles.centerOverlay}>
          <button
            onClick={lifecycle.exit}
            style={styles.loadingBackButton}
            aria-label="Go back"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <div style={styles.loadingStack}>
            <div className="loading-spinner" />
            {wt.catchingUp && <div role="status">Catching up…</div>}
            {showLoadingMsg && !wt.catchingUp && (
              <div style={styles.loadingMessage}>
                <div style={styles.loadingTitle}>Preparing playback…</div>
                <div style={styles.loadingHint}>
                  First play after install can take a moment.
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Buffering overlay */}
      {!player.isLoading && player.isBuffering && (
        <div style={styles.bufferingOverlay}>
          <div className="loading-spinner" />
          {wt.catchingUp && <div role="status">Catching up…</div>}
        </div>
      )}

      {/* Error overlay */}
      {player.playbackError && (
        <ErrorOverlay
          error={player.playbackError}
          onRetry={player.retry}
          onBack={lifecycle.exit}
        />
      )}

      {/* Skip intro/credits button. hasNextEpisode gates the "Next Episode"
          label — must reflect a *logical* next (not just the existence of
          handleNextEpisode, which is always defined). hasNextItem already
          encodes the rule: itemType==="episode" AND (queue has next OR Plex
          episode-nav has next). For movies and last-episodes-with-empty-
          queue this drops the button to "Skip Credits" instead. */}
      {activeSegment && !player.isLoading && !player.playbackError && (
        <SkipSegmentButton
          segment={activeSegment}
          onSkip={handleSkipSegment}
          onDismiss={dismissSegment}
          hasNextEpisode={hasNextItem}
          onNextEpisode={canChangeItem ? handleNextEpisode : undefined}
          chromeVisible={chromeVisible && !isResizing}
        />
      )}

      {/* Watch Together: participant avatars and the CPU-starvation offer
          share one top-right column, so the offer stacks below the avatars
          instead of covering them (prexu-ktct). */}
      {wt.isInSession ? (
        <div className="wt-top-stack" data-testid="wt-top-stack">
          <ParticipantOverlay
            participants={wt.participants}
            visible={chromeVisible}
          />
          {qualityFallbackPrompt(true)}
        </div>
      ) : qualityFallbackPrompt(false)}

      {/* Keyboard shortcuts overlay */}
      <KeyboardShortcutsOverlay
        visible={showShortcuts}
        onClose={toggleShortcuts}
      />

      {/* Player controls overlay */}
      {!player.isLoading && !player.playbackError && (
        <PlayerControls
          player={player}
          stillUrl={postPlayPosterUrl}
          onTogglePlay={togglePlay}
          onExit={lifecycle.exit}
          onPrevious={hasPrevious ? handlePreviousFromTopBar : undefined}
          visible={chromeVisible && !isResizing}
          suppressTransition={isResizing}
          chapters={player.chapters}
          onSeek={seek}
          onActivity={resetHideTimer}
          onNextEpisode={canChangeItem ? handleNextEpisode : undefined}
          onPrevEpisode={canChangeItem ? handlePrevEpisode : undefined}
          audioEnhancements={audioEnhancements}
          onAudioEnhancementChange={handleAudioEnhancementChange}
          pip={{
            isActive: pipActive,
            isSupported: pipSupported,
            onToggle: togglePiP,
            isPopOutMode: SUPPORTS_PLAYER_POPOUT,
          }}
          minimize={SUPPORTS_PLAYER_MINIMIZE ? {
            isSupported: SUPPORTS_PLAYER_MINIMIZE,
            isActive: playerMinimize.isMinimized,
            onMinimize: handleMinimize,
          } : undefined}
          queue={wt.isInSession ? undefined : {
            count: remainingCount,
            onToggle: toggleQueuePanel,
          }}
          subtitleSearch={{
            serverUri: server?.uri,
            serverToken: server?.accessToken,
            ratingKey,
            onDownloaded: handleSubtitleDownloaded,
          }}
          onPanelPinChange={setPanelPinned}
          onToggleFullscreen={toggleFullscreenWithTransition}
          syncIndicator={syncIndicator}
          reflowTick={renderTick}
        />
      )}

      {/* Post-play screen. Detail-derived fields come from
          derivePostPlayDetailProps so the JSX stays render-shaped.
          upNext is items AFTER the next one (currentIndex+2 onward,
          capped at 4) — the next one itself is already the hero card. */}
      {postPlay.showPostPlay && postPlay.nextQueueItem && server && (
        <PostPlayScreen
          nextItem={postPlay.nextQueueItem}
          onPlayNext={postPlay.onPlayNext}
          onStop={postPlay.onStop}
          posterUrl={postPlayPosterUrl}
          autoPlayEnabled={pb.autoPlayEnabled}
          onAutoPlayChange={(enabled) =>
            updatePreferences({ playback: { autoPlayEnabled: enabled } })
          }
          {...postPlayDetailProps}
          {...postPlaySidePanelProps}
          upNext={upNextSlice}
        />
      )}

      {/* Queue panel */}
      {queuePanelOpen && server && !wt.isInSession && (
        <QueuePanel
          playingRatingKey={ratingKey}
          onClose={() => setQueuePanelOpen(false)}
          posterUrl={queuePanelPosterUrl}
        />
      )}
      </div>
      {wt.isInSession && !inLobby && !showSessionRoster && chromeVisible && (
        <button type="button" className="wt-glass wt-pill-btn"
          onClick={() => setShowSessionRoster(true)}><Users size={16} aria-hidden="true" />Manage session</button>
      )}
      {(inLobby || showSessionRoster) && (
        <div className="watch-lobby-layer">
          {!inLobby && <button type="button" className="wt-btn wt-btn-ghost watch-lobby-back"
            onClick={() => setShowSessionRoster(false)}><ArrowLeft size={16} aria-hidden="true" />Back to playback</button>}
          <WatchTogetherLobby
            snapshot={wt.lobby ?? {
              sessionId: wt.sessionId ?? "", phase: "lobby", hostAway: false,
              mediaTitle: player.title || "Watch Together", mediaRatingKey: ratingKey,
              mediaType: player.itemType, participants: [],
            }}
            mediaDetails={<WatchTogetherMediaDetails ratingKey={ratingKey} />}
            isHost={wt.isHost}
            connected={wt.syncStatus !== "disconnected" && !!wt.lobby}
            error={wt.sessionError ?? player.playbackError}
            onStartNow={wt.startNow}
            onResendInvite={wt.resendInvite}
            onRemoveParticipant={wt.removeParticipant}
            onLeave={lifecycle.exit}
          />
        </div>
      )}
    </div>
  );
}

export default Player;

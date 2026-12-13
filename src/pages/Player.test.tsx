/**
 * Tests for Player page — chrome reflow nudge on viewport resize.
 *
 * The ResizeObserver on document.documentElement bumps `renderTick` so React
 * re-renders the container, forcing inset:0 to be recalculated against the
 * new WebView viewport size (fixes stale chrome after popout-exit / fullscreen-enter).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import React from "react";

// ---------------------------------------------------------------------------
// Mocks — all required so the Player component tree can render
// ---------------------------------------------------------------------------

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({
    isAuthenticated: true,
    serverSelected: true,
    server: { uri: "https://plex.test", accessToken: "tok" },
  }),
}));

const loadState = vi.hoisted(() => ({ isLoading: false, isBuffering: false, qualityFallback: undefined as undefined | { offer: { preset: string; dropRatio: number } | null; accept: () => void; dismiss: () => void } }));
vi.mock("../hooks/usePlayer", () => ({
  usePlayer: () => ({
    engine: "html5",
    videoRef: React.useRef<HTMLVideoElement | null>(null),
    isPlaying: false,
    ...loadState,
    playbackError: null,
    currentTime: 0,
    duration: 0,
    volume: 1,
    buffered: 0,
    title: "Test Movie",
    subtitle: "",
    itemType: "movie",
    markers: [],
    chapters: [],
    isFullscreen: false,
    togglePlay: vi.fn(),
    toggleFullscreen: vi.fn(),
    toggleMute: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    retry: vi.fn(),
    parentRatingKey: null,
    applySubtitleStyle: vi.fn(),
    applyAudioEnhancement: vi.fn(),
  }),
}));

const episodeEnd = vi.hoisted(() => ({ ended: false, next: null as { ratingKey: string; title: string } | null, load: vi.fn() }));
const sharedControls = vi.hoisted(() => ({ togglePlay: vi.fn(), seek: vi.fn() }));
const chromeState = vi.hoisted(() => ({ visible: true }));
const watchState = vi.hoisted(() => ({ participants: [] as import("../types/watch-together").WatchParticipant[], resyncing: false, struggling: false, isInSession: false, isHost: false, catchingUp: false, lobby: { phase: "playback" as "playback" | "lobby", sessionId: "room", mediaTitle: "QA movie", mediaRatingKey: "123", mediaType: "movie", hostAway: false, participants: [] } }));
vi.mock("../hooks/useWatchTogether", () => ({
  useWatchTogether: () => ({
    lobby: { phase: "playback" },
    ...watchState,
    syncStatus: "idle",
    syncTogglePlay: sharedControls.togglePlay,
    syncSeek: sharedControls.seek,
    hostReachedEof: episodeEnd.ended,
    loadNextEpisode: episodeEnd.load,
    leaveSession: vi.fn(),
  }),
}));

vi.mock("../hooks/useAudioEnhancements", () => ({
  useAudioEnhancements: () => ({
    volumeBoost: 1,
    normalizationPreset: "none",
    audioOffsetMs: 0,
    setVolumeBoost: vi.fn(),
    setNormalizationPreset: vi.fn(),
    setAudioOffsetMs: vi.fn(),
    setMainBoost: vi.fn(),
  }),
}));

vi.mock("../hooks/usePreferences", () => ({
  usePreferences: () => ({
    preferences: {
      playback: {
        subtitleStyle: {},
        volumeBoost: 1,
        normalizationPreset: "none",
        audioOffsetMs: 0,
        skipIntroEnabled: false,
        skipCreditsEnabled: false,
      },
    },
    updatePreferences: vi.fn(),
  }),
}));

vi.mock("../hooks/player/useSkipSegments", () => ({
  useSkipSegments: () => ({ activeSegment: null, dismissSegment: vi.fn() }),
}));

vi.mock("../hooks/player/usePlayerControlsVisibility", () => ({
  usePlayerControlsVisibility: () => ({
    controlsVisible: chromeState.visible,
    resetHideTimer: vi.fn(),
    handleMouseMove: vi.fn(),
  }),
}));

vi.mock("../hooks/player/useVideoClickHandling", () => ({
  useVideoClickHandling: () => vi.fn(),
}));

vi.mock("../hooks/player/useEpisodeNavigation", () => ({
  useEpisodeNavigation: () => ({
    handleNextEpisode: vi.fn(),
    handlePrevEpisode: vi.fn(),
  }),
}));

vi.mock("../hooks/player/useQueueAutoPopulate", () => ({
  useQueueAutoPopulate: () => undefined,
}));

vi.mock("../hooks/player/useNextEpisodeDetection", () => ({
  useNextEpisodeDetection: () => episodeEnd.next,
}));

vi.mock("../hooks/player/usePlayerKeyboardShortcuts", () => ({
  usePlayerKeyboardShortcuts: () => undefined,
}));



const queueState = vi.hoisted(() => ({
  queue: { items: [], currentIndex: -1 } as import("../types/queue").PlaybackQueue,
  playNext: vi.fn(() => null),
  playPrev: vi.fn(() => null),
}));
vi.mock("../contexts/QueueContext", () => ({
  useQueue: () => ({
    queue: queueState.queue,
    remainingCount: 0,
    playNext: queueState.playNext,
    playPrev: queueState.playPrev,
  }),
}));

vi.mock("../hooks/useBreakpoint", () => ({
  useBreakpoint: () => "desktop",
  isMobile: () => false,
}));

vi.mock("../components/WatchTogetherMediaDetails", () => ({ default: () => null }));

vi.mock("../services/plex-library", () => ({
  getImageUrl: vi.fn(() => "http://img.test/poster.jpg"),
}));

vi.mock("../utils/subtitle-css", () => ({
  buildSubtitleCss: () => "",
}));

vi.mock("../services/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
  },
}));

// Renders the received `reflowTick` prop as a data attribute so tests can
// assert Player.tsx actually forwards its renderTick down (prexu-trbl) —
// ControlsBottomBar/SkipButtons need this to escape their own memoization
// on a plain viewport resize; see PlayerControls.tickrender.test.tsx for
// the deeper memo-defeat behavior with the real component stack.
vi.mock("../components/PlayerControls", () => ({
  default: ({
    onTogglePlay,
    onSeek,
    reflowTick,
    visible,
    suppressTransition,
    onNextEpisode,
    onPrevEpisode,
    queue,
    pip,
  }: {
    onTogglePlay: () => void;
    onSeek: (time: number) => void;
    reflowTick?: number;
    visible?: boolean;
    suppressTransition?: boolean;
    onNextEpisode?: () => void;
    onPrevEpisode?: () => void;
    queue?: { count?: number };
    pip?: { onToggle?: () => void };
  }) => (
    <div
      data-testid="player-controls"
      data-next={String(Boolean(onNextEpisode))}
      data-prev={String(Boolean(onPrevEpisode))}
      data-queue={String(Boolean(queue))}
      data-queue-count={String(queue?.count ?? "")}
      data-reflow-tick={reflowTick}
      data-visible={String(visible)}
      data-suppress-transition={String(suppressTransition)}
    >
      <button data-testid="transport-toggle" onClick={onTogglePlay} />
      <button data-testid="transport-seek" onClick={() => onSeek(30)} />
      <button data-testid="pip-toggle" onClick={() => pip?.onToggle?.()} />
      <button data-testid="next-item" onClick={() => onNextEpisode?.()} />
      <button data-testid="prev-item" onClick={() => onPrevEpisode?.()} />
    </div>
  ),
}));

// prexu-uf4m: the host-transition chrome hide listens for
// player://host-window-busy, but only when the popout capability exists —
// force it on in jsdom, keeping everything else from the real module.
const platformState = vi.hoisted(() => ({ supportsPopOut: true }));
vi.mock("../hooks/player/engineResolution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/player/engineResolution")>()),
  get SUPPORTS_PLAYER_POPOUT() { return platformState.supportsPopOut; },
}));

// Captures the Player's tauri event subscriptions so tests can fire
// player://host-window-busy like the Rust popout enter/exit paths do.
const tauriEventHandlers = vi.hoisted(
  () => ({}) as Record<string, (evt: unknown) => void>,
);
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, cb: (evt: unknown) => void) => {
    tauriEventHandlers[event] = cb;
    return () => {
      delete tauriEventHandlers[event];
    };
  }),
}));

vi.mock("../components/ParticipantOverlay", () => ({
  default: ({ visible }: { visible: boolean }) => <div data-testid="participant-overlay" data-visible={String(visible)} />,
}));

vi.mock("../components/SyncIndicator", () => ({
  default: () => <div data-testid="sync-indicator" />,
}));

vi.mock("../components/player/ErrorOverlay", () => ({
  default: () => <div data-testid="error-overlay" />,
}));

vi.mock("../components/player/SkipSegmentButton", () => ({
  default: () => <div data-testid="skip-segment-button" />,
}));

vi.mock("../components/player/QueuePanel", () => ({
  default: () => <div data-testid="queue-panel" />,
}));

vi.mock("../components/player/PostPlayScreen", () => ({
  default: () => <div data-testid="post-play-screen" />,
}));

vi.mock("../components/player/KeyboardShortcutsOverlay", () => ({
  default: () => <div data-testid="keyboard-shortcuts-overlay" />,
}));

vi.mock("../components/player/MinimizedPlayer", () => ({
  default: () => <div data-testid="minimized-player" />,
}));

// PlayerContext split (prexu-ii3): Player consumes the session + minimize
// slices directly. Stub both so the component renders the full-player path.
const browserPiPState = vi.hoisted(() => ({ setActive: vi.fn() }));
vi.mock("../contexts/PlayerContext", () => ({
  usePlayerBrowserPiP: () => ({
    isBrowserPiPActive: false,
    setIsBrowserPiPActive: browserPiPState.setActive,
  }),
  usePlayerSession: () => ({ session: null, replaceRatingKey: vi.fn() }),
  usePlayerMinimize: () => ({
    isMinimized: false,
    minimize: vi.fn(),
    restoreFromMinimize: vi.fn(),
  }),
}));

vi.mock("../hooks/player/useShowCreditsLength", () => ({
  useShowCreditsLength: () => 0,
}));

// Stateful so the prexu-ngsa suite can flip isPopOut per test.
const popOutState = vi.hoisted(() => ({
  isPopOut: false,
  togglePopOut: vi.fn(),
}));
vi.mock("../hooks/player/usePopOutPlayer", () => ({
  usePopOutPlayer: () => ({
    isPopOut: popOutState.isPopOut,
    isPopOutSupported: false,
    togglePopOut: popOutState.togglePopOut,
  }),
}));

vi.mock("../hooks/player/usePlayerLifecycle", () => ({
  usePlayerLifecycle: () => ({
    exit: vi.fn(),
    navAwayPreservingMount: vi.fn(),
  }),
}));

vi.mock("../hooks/player/usePostPlay", () => ({
  usePostPlay: () => ({
    showPostPlay: false,
    nextQueueItem: null,
    onPlayNext: vi.fn(),
    onStop: vi.fn(),
    postPlayDetail: null,
  }),
}));

// ---------------------------------------------------------------------------
// ResizeObserver test double
// ---------------------------------------------------------------------------

type ROCallback = (entries: ResizeObserverEntry[]) => void;

class MockResizeObserver {
  private cb: ROCallback;
  private static instances: MockResizeObserver[] = [];

  constructor(cb: ROCallback) {
    this.cb = cb;
    MockResizeObserver.instances.push(this);
  }

  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();

  /** Simulate a viewport resize by invoking the callback with fake entries */
  simulateResize(width: number, height: number) {
    this.cb([
      {
        contentRect: { width, height } as DOMRectReadOnly,
      } as ResizeObserverEntry,
    ]);
  }

  static reset() {
    MockResizeObserver.instances = [];
  }

  static getLatest(): MockResizeObserver {
    return MockResizeObserver.instances[MockResizeObserver.instances.length - 1];
  }

  static getAll(): MockResizeObserver[] {
    return [...MockResizeObserver.instances];
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

import Player from "./Player";

describe("Player – chrome reflow nudge on viewport resize", () => {
  let originalResizeObserver: typeof globalThis.ResizeObserver;

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    MockResizeObserver.reset();
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
  });

  function renderPlayer() {
    return render(
      <MemoryRouter initialEntries={["/play/123"]}>
        <Player ratingKey="123" offset={null} />
      </MemoryRouter>,
    );
  }

  it("requests CORS access for direct media before Web Audio connects", () => {
    const { container } = renderPlayer();
    expect(container.querySelector("video")).toHaveAttribute("crossorigin", "anonymous");
  });

  it("attaches a ResizeObserver to document.documentElement on mount", () => {
    renderPlayer();

    const observer = MockResizeObserver.getLatest();
    expect(observer).toBeDefined();
    expect(observer.observe).toHaveBeenCalledWith(document.documentElement);
  });

  it("increments data-render-tick when the viewport resizes", async () => {
    const { container } = renderPlayer();

    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.renderTick).toBe("0");

    const observer = MockResizeObserver.getLatest();

    await act(async () => {
      observer.simulateResize(1920, 1080);
    });

    expect(root.dataset.renderTick).toBe("1");
  });

  it("increments render tick again on a second viewport resize (covers back-to-back events)", async () => {
    const { container } = renderPlayer();

    const root = container.firstElementChild as HTMLElement;
    const observer = MockResizeObserver.getLatest();

    await act(async () => {
      observer.simulateResize(1280, 720);
    });
    await act(async () => {
      observer.simulateResize(1920, 1080);
    });

    expect(root.dataset.renderTick).toBe("2");
  });

  it("does not re-render when the ResizeObserver fires with an empty entries array", async () => {
    const { container } = renderPlayer();

    const root = container.firstElementChild as HTMLElement;
    const observer = MockResizeObserver.getLatest();

    await act(async () => {
      // Simulate callback with no entries (guard branch)
      (observer as unknown as { cb: ROCallback }).cb([]);
    });

    expect(root.dataset.renderTick).toBe("0");
  });

  it("disconnects the observer on unmount", () => {
    const { unmount } = renderPlayer();

    const observer = MockResizeObserver.getLatest();
    expect(observer.disconnect).not.toHaveBeenCalled();

    unmount();

    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it("creates exactly one ResizeObserver per Player mount", () => {
    renderPlayer();
    expect(MockResizeObserver.getAll()).toHaveLength(1);
  });

  it("forwards renderTick to PlayerControls as reflowTick within the same act() flush (prexu-trbl)", async () => {
    const { getByTestId } = renderPlayer();

    // Baseline: no resize yet.
    expect(getByTestId("player-controls").dataset.reflowTick).toBe("0");

    const observer = MockResizeObserver.getLatest();

    // Simulate the popout-exit → full-size resize sequence: an intermediate
    // size (mid-transition) followed by the final dimensions, exactly as
    // the hardware-observed bug report describes multiple viewport-resize
    // log lines during the transition.
    await act(async () => {
      observer.simulateResize(900, 600);
    });
    expect(getByTestId("player-controls").dataset.reflowTick).toBe("1");

    await act(async () => {
      observer.simulateResize(1920, 1080);
    });
    // Both the outer container's data-render-tick (asserted above) and the
    // PlayerControls prop must track together, in the same flush — nothing
    // here is debounced or deferred to a later tick.
    expect(getByTestId("player-controls").dataset.reflowTick).toBe("2");
  });
});

// ---------------------------------------------------------------------------
// prexu-uf4m: host-transition chrome hide. Popout enter/exit is a
// programmatic mega-resize whose browser-side signals (resize event,
// ResizeObserver) lag by up to ~1s on WebKitGTK at 4K — so the chrome must
// hide when Rust announces the transition (player://host-window-busy) and
// reveal on the first viewport reflow that follows, when its layout is
// actually correct against the new dimensions.
// ---------------------------------------------------------------------------

describe("Player – host-transition chrome hide (prexu-uf4m)", () => {
  let originalResizeObserver: typeof globalThis.ResizeObserver;

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    MockResizeObserver.reset();
    for (const key of Object.keys(tauriEventHandlers)) delete tauriEventHandlers[key];
    popOutState.isPopOut = false;
    popOutState.togglePopOut = vi.fn();
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
    vi.useRealTimers();
  });

  function renderPlayer() {
    return render(
      <MemoryRouter initialEntries={["/play/123"]}>
        <Player ratingKey="123" offset={null} />
      </MemoryRouter>,
    );
  }

  async function renderAndFlushListeners() {
    const utils = renderPlayer();
    // The busy listener registers through a dynamic import — flush it.
    await act(async () => {});
    expect(tauriEventHandlers["player://host-window-busy"]).toBeDefined();
    return utils;
  }

  it("hides the chrome the moment host-window-busy fires — before any viewport resize arrives", async () => {
    const { getByTestId } = await renderAndFlushListeners();

    expect(getByTestId("player-controls").dataset.visible).toBe("true");

    await act(async () => {
      tauriEventHandlers["player://host-window-busy"](null);
    });

    expect(getByTestId("player-controls").dataset.visible).toBe("false");
    expect(getByTestId("player-controls").dataset.suppressTransition).toBe("true");
  });

  it("reveals the chrome on the first viewport reflow after the transition", async () => {
    const { getByTestId } = await renderAndFlushListeners();

    await act(async () => {
      tauriEventHandlers["player://host-window-busy"](null);
    });
    expect(getByTestId("player-controls").dataset.visible).toBe("false");

    const observer = MockResizeObserver.getLatest();
    await act(async () => {
      observer.simulateResize(1920, 2112);
    });

    expect(getByTestId("player-controls").dataset.visible).toBe("true");
    expect(getByTestId("player-controls").dataset.suppressTransition).toBe("false");
    // The same reflow also nudged the memoized chrome (prexu-trbl contract).
    expect(getByTestId("player-controls").dataset.reflowTick).toBe("1");
  });

  it("falls back to revealing the chrome after 1500ms if no reflow ever arrives", async () => {
    const { getByTestId } = await renderAndFlushListeners();

    vi.useFakeTimers();
    await act(async () => {
      tauriEventHandlers["player://host-window-busy"](null);
    });
    expect(getByTestId("player-controls").dataset.visible).toBe("false");

    await act(async () => {
      vi.advanceTimersByTime(1499);
    });
    expect(getByTestId("player-controls").dataset.visible).toBe("false");

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(getByTestId("player-controls").dataset.visible).toBe("true");
  });

  it("a plain viewport reflow without a host transition never touches visibility", async () => {
    const { getByTestId } = await renderAndFlushListeners();

    const observer = MockResizeObserver.getLatest();
    await act(async () => {
      observer.simulateResize(1280, 720);
    });

    expect(getByTestId("player-controls").dataset.visible).toBe("true");
    expect(getByTestId("player-controls").dataset.suppressTransition).toBe("false");
  });

  // prexu-ngsa: frontend-initiated transitions must hide synchronously at
  // the invoke site — the busy event's IPC delivery can lag ~1s when the
  // web process is congested, which left wrong-sized chrome visible.
  it("exiting popout hides the chrome synchronously, without any event round-trip", async () => {
    popOutState.isPopOut = true;
    const { getByTestId } = await renderAndFlushListeners();

    expect(getByTestId("player-controls").dataset.visible).toBe("true");

    await act(async () => {
      getByTestId("pip-toggle").click();
    });

    // No busy event was fired and no reflow simulated — the hide must have
    // come from the synchronous path in togglePiP.
    expect(getByTestId("player-controls").dataset.visible).toBe("false");
    expect(popOutState.togglePopOut).toHaveBeenCalledOnce();
    popOutState.isPopOut = false;
  });

  it("entering popout does NOT hide the chrome (shrink direction stays live)", async () => {
    popOutState.isPopOut = false;
    const { getByTestId } = await renderAndFlushListeners();

    await act(async () => {
      getByTestId("pip-toggle").click();
    });

    expect(getByTestId("player-controls").dataset.visible).toBe("true");
    expect(popOutState.togglePopOut).toHaveBeenCalledOnce();
  });
});

describe("browser PiP player shell", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    platformState.supportsPopOut = false;
    browserPiPState.setActive.mockClear();
  });
  afterEach(() => {
    platformState.supportsPopOut = true;
    vi.unstubAllGlobals();
  });

  it("does not change native popout shell behavior on browser PiP events", () => {
    platformState.supportsPopOut = true;
    const { container } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    const root = container.firstElementChild as HTMLElement;
    act(() => container.querySelector("video")!.dispatchEvent(new Event("enterpictureinpicture")));
    expect(root.style.opacity).toBe("1");
    expect(root).not.toHaveAttribute("inert");
    expect(browserPiPState.setActive).not.toHaveBeenCalledWith(true);
  });

  it.each(["standard", "webkit"])("preserves video and releases the library through %s enter/exit", (api) => {
    const { container, unmount } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    const root = container.firstElementChild as HTMLElement;
    const video = container.querySelector("video")!;
    const change = (active: boolean) => act(() => {
      if (api === "webkit") {
        Object.defineProperty(video, "webkitPresentationMode", { configurable: true, value: active ? "picture-in-picture" : "inline" });
        video.dispatchEvent(new Event("webkitpresentationmodechanged"));
      } else {
        video.dispatchEvent(new Event(active ? "enterpictureinpicture" : "leavepictureinpicture"));
      }
    });
    change(true);
    expect(browserPiPState.setActive).toHaveBeenLastCalledWith(true);
    expect(root.style.opacity).toBe("0");
    expect(root.style.pointerEvents).toBe("none");
    expect(root).toHaveAttribute("inert");
    expect(container.querySelector("video")).toBe(video);
    change(false);
    expect(browserPiPState.setActive).toHaveBeenLastCalledWith(false);
    expect(root.style.opacity).toBe("1");
    expect(root).not.toHaveAttribute("inert");
    expect(container.querySelector("video")).toBe(video);
    change(true);
    unmount();
    expect(browserPiPState.setActive).toHaveBeenLastCalledWith(false);
  });
});

 it("hides item changes and queue controls from a session guest", () => {
  watchState.isInSession = true;
  try {
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    const controls = getByTestId("player-controls");
    expect(controls).toHaveAttribute("data-next", "false");
    expect(controls).toHaveAttribute("data-prev", "false");
    expect(controls).toHaveAttribute("data-queue", "false");
  } finally { watchState.isInSession = false; }
});

it.each(["isLoading", "isBuffering"] as const)("keeps catch-up status visible during %s", (flag) => {
  loadState[flag] = true;
  watchState.isInSession = true;
  watchState.catchingUp = true;
  try {
    const { getByRole } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByRole("status")).toHaveTextContent("Catching up…");
  } finally {
    loadState[flag] = false;
    watchState.isInSession = false;
    watchState.catchingUp = false;
  }
});

it("keeps the same video mounted while the authoritative lobby becomes playback", () => {
  watchState.isInSession = true;
  watchState.lobby.phase = "lobby";
  try {
    const props = { ratingKey: "123", offset: null, watchTogether: { sessionId: "room", isHost: true } };
    const { container, queryByRole, rerender } = render(<MemoryRouter><Player {...props} /></MemoryRouter>);
    const video = container.querySelector("video");
    expect(queryByRole("heading", { name: "QA movie" })).toBeInTheDocument();
    watchState.lobby.phase = "playback";
    rerender(<MemoryRouter><Player {...props} /></MemoryRouter>);
    expect(queryByRole("heading", { name: "QA movie" })).not.toBeInTheDocument();
    expect(container.querySelector("video")).toBe(video);
  } finally {
    watchState.isInSession = false;
    watchState.lobby.phase = "playback";
  }
});

it.each(["resyncing", "struggling"] as const)("keeps %s visible while controls would auto-hide", (flag) => {
  chromeState.visible = false;
  watchState.isInSession = true;
  watchState[flag] = true;
  try {
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("player-controls")).toHaveAttribute("data-visible", "true");
  } finally { chromeState.visible = true; watchState.isInSession = false; watchState[flag] = false; }
});

it("shows reconnecting participants even after the playback controls auto-hide", () => {
  chromeState.visible = false;
  watchState.isInSession = true;
  watchState.participants = [{ plexUsername: "Guest", plexThumb: "", isHost: false, state: "reconnecting" }];
  try {
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("participant-overlay")).toHaveAttribute("data-visible", "true");
  } finally { chromeState.visible = true; watchState.isInSession = false; watchState.participants = []; }
});

it("stacks the quality-fallback offer below the participant avatars in a session (prexu-ktct)", () => {
  watchState.isInSession = true;
  loadState.qualityFallback = { offer: { preset: "1080p", dropRatio: 0.2 }, accept: vi.fn(), dismiss: vi.fn() };
  try {
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    const stack = getByTestId("wt-top-stack");
    const children = [...stack.children].map((e) => e.getAttribute("data-testid"));
    expect(children).toEqual(["participant-overlay", "quality-fallback-prompt"]);
    expect(getByTestId("quality-fallback-prompt").style.position).toBe("relative");
  } finally { watchState.isInSession = false; loadState.qualityFallback = undefined; }
});

it("keeps the quality-fallback offer pinned top-right outside a session", () => {
  loadState.qualityFallback = { offer: { preset: "1080p", dropRatio: 0.2 }, accept: vi.fn(), dismiss: vi.fn() };
  try {
    const { getByTestId, queryByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(queryByTestId("wt-top-stack")).toBeNull();
    expect(getByTestId("quality-fallback-prompt").style.position).toBe("absolute");
  } finally { loadState.qualityFallback = undefined; }
});

it("routes transport controls through shared playback actions", () => {
  watchState.isInSession = true;
  sharedControls.togglePlay.mockClear();
  sharedControls.seek.mockClear();
  try {
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    act(() => getByTestId("transport-toggle").click());
    act(() => getByTestId("transport-seek").click());
    expect(sharedControls.togglePlay).toHaveBeenCalledOnce();
    expect(sharedControls.seek).toHaveBeenCalledWith(30);
  } finally { watchState.isInSession = false; }
});

it("advances the host at EOF once next-episode metadata arrives without a confirmation prompt", () => {
  watchState.isInSession = true;
  watchState.isHost = true;
  episodeEnd.ended = true;
  episodeEnd.load.mockClear();
  try {
    const { rerender, queryByRole } = render(<MemoryRouter><Player ratingKey="18" offset={null} /></MemoryRouter>);
    expect(episodeEnd.load).not.toHaveBeenCalled();
    episodeEnd.next = { ratingKey: "19", title: "Next QA episode" };
    rerender(<MemoryRouter><Player ratingKey="18" offset={null} /></MemoryRouter>);
    expect(episodeEnd.load).toHaveBeenCalledExactlyOnceWith("19", "Next QA episode");
    expect(queryByRole("alertdialog", { name: "Next episode" })).not.toBeInTheDocument();
    episodeEnd.ended = false;
    rerender(<MemoryRouter><Player ratingKey="19" offset={null} /></MemoryRouter>);
    expect(episodeEnd.load).toHaveBeenCalledOnce();
  } finally {
    watchState.isInSession = false; watchState.isHost = false;
    episodeEnd.ended = false; episodeEnd.next = null;
  }
});

describe("Player – saved queue that does not belong to the playing movie (BAD-718)", () => {
  const ep = (rk: string) => ({
    ratingKey: rk, title: "Bag of Bones", subtitle: `S01E0${rk}`, thumb: "/t",
    duration: 1, type: "episode" as const,
  });
  const movie = (rk: string) => ({
    ratingKey: rk, title: `Movie ${rk}`, subtitle: "", thumb: "/t",
    duration: 1, type: "movie" as const,
  });

  afterEach(() => {
    queueState.queue = { items: [], currentIndex: -1 };
    queueState.playNext.mockClear();
    queueState.playPrev.mockClear();
  });

  it("ignores an old episode queue: no Up Next count, Next/Previous do not touch it", () => {
    queueState.queue = { items: [ep("1"), ep("2")], currentIndex: 0, source: "auto-episodes" };
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("player-controls")).toHaveAttribute("data-queue-count", "0");
    act(() => getByTestId("next-item").click());
    act(() => getByTestId("prev-item").click());
    expect(queueState.playNext).not.toHaveBeenCalled();
    expect(queueState.playPrev).not.toHaveBeenCalled();
  });

  it("ignores a source-less queue saved by an older build", () => {
    queueState.queue = { items: [ep("1"), ep("2")], currentIndex: 0 };
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("player-controls")).toHaveAttribute("data-queue-count", "0");
    act(() => getByTestId("next-item").click());
    expect(queueState.playNext).not.toHaveBeenCalled();
  });

  it("follows a user-built queue the movie is part of", () => {
    queueState.queue = { items: [movie("123"), movie("124"), movie("125")], currentIndex: 0, source: "user-built" };
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("player-controls")).toHaveAttribute("data-queue-count", "2");
    act(() => getByTestId("next-item").click());
    expect(queueState.playNext).toHaveBeenCalledOnce();
  });

  it("offers items the user queued during the movie as Up Next", () => {
    queueState.queue = { items: [movie("200")], currentIndex: -1, source: "user-built" };
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("player-controls")).toHaveAttribute("data-queue-count", "1");
    act(() => getByTestId("next-item").click());
    expect(queueState.playNext).toHaveBeenCalledOnce();
  });

  it("keeps an old user-built queue without the movie, but does not play from it", () => {
    queueState.queue = { items: [movie("300"), movie("301")], currentIndex: 0, source: "user-built" };
    const { getByTestId } = render(<MemoryRouter><Player ratingKey="123" offset={null} /></MemoryRouter>);
    expect(getByTestId("player-controls")).toHaveAttribute("data-queue-count", "0");
    act(() => getByTestId("next-item").click());
    expect(queueState.playNext).not.toHaveBeenCalled();
  });
});

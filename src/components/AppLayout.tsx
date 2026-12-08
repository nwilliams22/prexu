import { useState, useRef, useEffect, useCallback } from "react";
import { Outlet, Navigate, useNavigate, useLocation } from "react-router-dom";
import { logger } from "../services/logger";
import { useAuth } from "../hooks/useAuth";
import { usePlayerLayerStyle } from "../hooks/player/usePlayerLayerStyle";
import { usePreferences } from "../hooks/usePreferences";
import { useThemeEffect } from "../hooks/useTheme";
import { useWatchSync } from "../hooks/useWatchSync";
import { useBreakpoint, isMobile, isTabletOrBelow, isDesktopOrAbove } from "../hooks/useBreakpoint";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useRouteAnnouncer } from "../hooks/useRouteAnnouncer";
import { useNewContent } from "../hooks/useNewContent";
import { createLeadingTrailingGate } from "../utils/resize-tick";
import { createResizeLatencyTracker } from "../utils/resize-latency";
import BrandMark from "./BrandMark";

// Quiet time after the last resize event before the trailing React commit
// (prexu-v3j5). Long enough to sit out a continuous drag, short enough that
// the settle commit is imperceptible after release.
const RESIZE_SETTLE_MS = 150;
import { useRouteTransitionSpinner } from "../hooks/useRouteTransitionSpinner";
import Sidebar from "./Sidebar";
import NavButtons from "./NavButtons";
import SearchBar from "./SearchBar";
import UserSwitcher from "./UserSwitcher";
import RequestBell from "./RequestBell";
import ActivityButton from "./ActivityButton";
import PendingInvites from "./PendingInvites";
import InviteNotification from "./InviteNotification";
import ErrorBoundary from "./ErrorBoundary";
import BottomNav from "./BottomNav";
import OfflineRoute, { OfflineBanner } from "./OfflineRoute";

function AppLayout() {
  const auth = useAuth();
  const { isAuthenticated, serverSelected } = auth;
  const playerLayerStyle = usePlayerLayerStyle();
  const { preferences } = usePreferences();
  useThemeEffect(preferences.appearance.theme);
  useWatchSync(auth.server ?? null);
  const bp = useBreakpoint();
  const navigate = useNavigate();
  const newContent = useNewContent();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => preferences.appearance.sidebarCollapsed
  );
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarOverlayRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Force a React commit on every window resize so WebView2 (which under
  // Tauri's `transparent: true` defers paint after a window-resize)
  // re-flows the dashboard content to fill the new client area
  // immediately, instead of the user seeing a 1-2 second gap between
  // the new window edge and the content (prexu-uzk).
  //
  // Two signals feed the tick:
  //   1. `window.addEventListener('resize')` — browser-side, may be batched
  //      by WebView2 under transparent-window mode.
  //   2. Tauri 'window://resized' event emitted from the Rust
  //      `WindowEvent::Resized` handler — fires on every OS-level WM_SIZE
  //      so we always get a kick even when the browser swallows the resize.
  //
  // Inside the rAF callback we ALSO read `document.body.offsetHeight`
  // before the setState. The read forces WebView2 to perform synchronous
  // layout at this exact moment instead of deferring until the next idle.
  // Reading the value is the side effect; the value itself is discarded.
  // rAF-throttled so a continuous drag-resize doesn't fire more than one
  // tick per browser frame.
  const [, setResizeTick] = useState(0);
  useEffect(() => {
    let raf = 0;
    // prexu-v3j5: the React commit fires on burst EDGES only (leading +
    // trailing) — committing per frame re-rendered the entire routed tree
    // on every drag frame, the "shelf arrows re-rendering" jitter share of
    // prexu-41cw, and each of those renders lengthened WebKit's serial
    // relayout queue (the stale-direction repaints). The DOM-level nudges
    // below stay per-frame: they are what actually fight the WebView paint
    // lag (prexu-uzk); React only needs to bracket the burst so anything
    // render-derived from layout is correct at rest.
    // prexu-41cw probe: how far does WebKit's layout lag the OS window during
    // a burst, and how many STALE sizes does it commit (direction-reversal
    // signature)? Targets come from the Tauri window://resized payload — the
    // browser's own innerWidth IS the laggy layout viewport. Summary logged
    // once per burst at the trailing edge; grep "[layout] resize burst".
    const latency = createResizeLatencyTracker(() => performance.now());
    const layoutObserver = new ResizeObserver((entries) => {
      const rect = entries[entries.length - 1]?.contentRect;
      if (!rect) return;
      const armedBefore = latency.armedTargetWidth();
      const lateCatchupMs = latency.onLayoutObserved(rect.width);
      if (lateCatchupMs === null && armedBefore >= 0) {
        // A late layout landed but didn't match the armed target — the
        // silent case that hid the v2 tolerance bug. Visible so a probe
        // mis-calibration never costs another measurement round.
        logger.debug("layout", "late layout observation while armed (no match)", {
          observed: Math.round(rect.width),
          target: Math.round(armedBefore),
        });
      }
      if (lateCatchupMs !== null) {
        // The 41cw headline number: last resize event → layout finally at
        // the final size. Measured on-hardware that this lands AFTER the
        // settle window almost every time (WebKit commits ~no layouts
        // mid-drag), so it gets its own line rather than dying with the
        // burst summary.
        logger.info("layout", "resize late catch-up", {
          lagMs: Math.round(lateCatchupMs),
        });
      }
    });
    layoutObserver.observe(document.documentElement);
    const gate = createLeadingTrailingGate(RESIZE_SETTLE_MS, (edge) => {
      logger.debug("layout", "resize tick", { edge });
      if (edge === "trailing") {
        logger.info("layout", "resize burst settled", { ...latency.summarize() });
      }
      setResizeTick((t) => t + 1);
    });
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // Force synchronous layout — WebView2 may otherwise defer reflow
        // until the next idle, which leaves the dashboard content lagging
        // behind the new window size for ~1–2s during fast drag-resize.
        void document.body.offsetHeight;
        // Layout alone is not enough — WebView2 with transparent: true
        // can compute the new layout but STILL defer the paint commit,
        // so the newly-uncovered area on a grow-resize stays navy
        // (main HWND background) for up to a second. Reading
        // documentElement.scrollLeft after writing it forces a paint
        // commit on the next frame instead of waiting for idle. The
        // write+read pair is the trick: a no-op scrollBy gets
        // optimized away.
        const root = document.documentElement;
        const sx = root.scrollLeft;
        root.scrollLeft = sx + 1;
        // eslint-disable-next-line @typescript-eslint/no-unused-expressions
        root.scrollLeft;
        root.scrollLeft = sx;
        gate.poke();
      });
    };
    window.addEventListener("resize", onResize);

    // Tauri-side signal: the Rust window-event handler also fires this
    // on every WM_SIZE so we don't depend on the browser's resize event
    // alone. Webview-side `window.resize` can be batched under
    // transparent-window mode; the Tauri event always lands.
    // cancelled-flag pattern (same as Player.tsx's event subscriptions):
    // listen() resolves async, so under StrictMode's mount→unmount→mount the
    // first effect's cleanup runs BEFORE the promise lands and the leaked
    // listener kept feeding a dead tracker — every burst was double-logged,
    // once with a disconnected observer (events:N, observations:0).
    let cancelled = false;
    let tauriUnlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        // The payload is the OS-truth physical size from Rust's
        // WindowEvent::Resized — the probe's authoritative target (CSS px).
        // The browser resize listener deliberately does NOT feed the
        // tracker: its innerWidth is the lagging layout viewport, and using
        // it as the target would fake instant catch-ups.
        const un = await listen<[number, number]>("window://resized", (event) => {
          const physicalWidth = event.payload?.[0];
          if (typeof physicalWidth === "number") {
            latency.onResizeEvent(physicalWidth / window.devicePixelRatio);
          }
          onResize();
        });
        if (cancelled) un();
        else tauriUnlisten = un;
      } catch (err) {
        logger.warn(
          "layout",
          "listen(window://resized) failed",
          String(err),
        );
      }
    })();

    return () => {
      cancelled = true;
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(raf);
      gate.dispose();
      layoutObserver.disconnect();
      tauriUnlisten?.();
    };
  }, []);

  const handleScroll = useCallback(() => {
    const el = mainRef.current;
    if (!el) return;
    el.classList.add("scrolling");
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      el.classList.remove("scrolling");
    }, 1200);
  }, []);

  const mobile = isMobile(bp);
  const tabletOrBelow = isTabletOrBelow(bp);
  const desktopOrAbove = isDesktopOrAbove(bp);

  useFocusTrap(sidebarOverlayRef, sidebarOpen && tabletOrBelow);
  useRouteAnnouncer();

  // Route-transition spinner — see useRouteTransitionSpinner for the full
  // rationale (prexu-0szx.8, tightened in prexu-xb3h). Scoped ONLY to the
  // PlayBridge (/play/:ratingKey) exit gap — every other in-app navigation
  // (including detail -> dashboard back-nav) never activates this overlay;
  // destination pages render their own skeleton/loading UI instead.
  const location = useLocation();
  const showTransitionSpinner = useRouteTransitionSpinner(location.pathname);

  // Close sidebar overlay on Escape
  useEffect(() => {
    if (!sidebarOpen || !tabletOrBelow) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [sidebarOpen, tabletOrBelow]);

  // Auth guards
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!serverSelected) return <Navigate to="/servers" replace />;

  return (
    <div
      style={{
        ...styles.container,
        ...playerLayerStyle,
      }}
    >
      <OfflineBanner />
      {/* Header */}
      <header style={styles.header}>
        {/* Left: logo/hamburger area — matches sidebar width below */}
        {tabletOrBelow ? (
          <button
            onClick={() => setSidebarOpen((o) => !o)}
            style={styles.hamburgerButton}
            aria-label="Toggle menu"
          >
            <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
              <line x1={3} y1={6} x2={21} y2={6} />
              <line x1={3} y1={12} x2={21} y2={12} />
              <line x1={3} y1={18} x2={21} y2={18} />
            </svg>
          </button>
        ) : (
          <div style={{
            ...styles.logoArea,
            width: sidebarCollapsed ? 60 : 220,
          }}>
            <button
              onClick={() => navigate("/")}
              style={styles.logoButton}
              aria-label="Prexu home"
            >
              <BrandMark height={22} />
              {!sidebarCollapsed && <span>Prexu</span>}
            </button>
          </div>
        )}

        {/* Back/Forward — aligned above main content start */}
        <NavButtons />

        <div style={styles.headerCenter}>
          <SearchBar />
        </div>

        <div style={styles.headerRight}>
          <ActivityButton />
          <RequestBell />
          <PendingInvites />
          <UserSwitcher />
        </div>
      </header>

      {/* Body: Sidebar + Main Content */}
      <div style={styles.body}>
        {/* Desktop: inline sidebar */}
        {desktopOrAbove && (
          <Sidebar
            collapsed={sidebarCollapsed}
            onToggle={() => setSidebarCollapsed((c) => !c)}
            newSections={newContent.newSections}
            onMarkSectionSeen={newContent.markSectionSeen}
          />
        )}

        {/* Tablet/Mobile: overlay sidebar */}
        {tabletOrBelow && sidebarOpen && (
          <>
            <div
              aria-hidden="true"
              style={styles.sidebarBackdrop}
              onClick={() => setSidebarOpen(false)}
            />
            <div
              ref={sidebarOverlayRef}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              style={styles.sidebarOverlay}
            >
              <Sidebar
                collapsed={false}
                onToggle={() => setSidebarOpen(false)}
                onNavigate={() => setSidebarOpen(false)}
                newSections={newContent.newSections}
                onMarkSectionSeen={newContent.markSectionSeen}
              />
            </div>
          </>
        )}

        <main
          ref={mainRef}
          className="auto-hide-scrollbar"
          onScroll={handleScroll}
          style={{
            ...styles.main,
            ...(mobile ? { paddingBottom: "56px" } : {}),
          }}
        >
          <InviteNotification />
          <div style={styles.pageTransition}>
            <ErrorBoundary>
              <OfflineRoute><Outlet /></OfflineRoute>
            </ErrorBoundary>
          </div>
          {showTransitionSpinner && (
            <div
              style={styles.transitionSpinner}
              aria-hidden
              data-testid="route-transition-spinner"
            >
              <div className="loading-spinner" />
            </div>
          )}
        </main>
      </div>

      {/* Mobile: bottom navigation */}
      {mobile && <BottomNav />}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    overflow: "hidden",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "0 1.25rem",
    height: "52px",
    background: "var(--bg-secondary)",
    borderBottom: "1px solid var(--border)",
    flexShrink: 0,
  },
  logoArea: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    transition: "width 0.2s ease",
  },
  logoButton: {
    background: "transparent",
    color: "var(--accent)",
    fontSize: "1.25rem",
    fontWeight: 700,
    padding: 0,
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  hamburgerButton: {
    background: "transparent",
    color: "var(--text-primary)",
    padding: "0.25rem",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  headerCenter: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.5rem",
    minWidth: 0,
  },
  headerRight: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    flexShrink: 0,
  },
  body: {
    display: "flex",
    flex: 1,
    overflow: "hidden",
  },
  main: {
    flex: 1,
    overflowY: "auto",
    overflowX: "hidden",
    display: "flex",
    flexDirection: "column",
    // Owns the background for the route content area so the post-Player-
    // unmount transition doesn't show body navy through a transparent
    // Outlet. Same colour as body bg, so no visual change in steady state.
    background: "var(--bg-primary)",
    // Required for the absolutely-positioned transition spinner overlay.
    position: "relative",
  },
  transitionSpinner: {
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "var(--bg-primary)",
    zIndex: 5,
    pointerEvents: "none",
  },
  pageTransition: {
    animation: "pageEnter 0.2s ease-out",
    flex: 1,
  },
  sidebarBackdrop: {
    position: "fixed",
    top: "52px",
    left: 0,
    right: 0,
    bottom: 0,
    background: "rgba(0,0,0,0.5)",
    zIndex: 999,
  },
  sidebarOverlay: {
    position: "fixed",
    top: "52px",
    left: 0,
    bottom: 0,
    width: "220px",
    zIndex: 1000,
    animation: "slideRight 0.2s ease-out",
  },
};

export default AppLayout;

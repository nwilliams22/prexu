import { lazy, Suspense, useState, useEffect } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import AppLayout from "./components/AppLayout";
import PlayerOverlay from "./components/PlayerOverlay";
import InviteLinkBridge from "./components/InviteLinkBridge";
import PlayBridge from "./components/PlayBridge";
import ProbeBridge from "./components/ProbeBridge";
import SplashScreen from "./components/SplashScreen";
import { useAutoUpdate } from "./hooks/useAutoUpdate";
import { useAuth, useAuthState, AuthProvider, type AuthContextValue } from "./hooks/useAuth";
import AppProviders from "./contexts/AppProviders";
import { prefetchDashboardData } from "./utils/dashboardPrefetch";
import { dashboardCacheKey } from "./utils/dashboardCacheKeys";
import { logger } from "./services/logger";
import { cacheGet } from "./services/api-cache";

// Lazy-loaded page components
const Login = lazy(() => import("./pages/Login"));
const ServerSelect = lazy(() => import("./pages/ServerSelect"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const LibraryView = lazy(() => import("./pages/LibraryView"));
const ItemDetail = lazy(() => import("./pages/ItemDetail"));
const SearchResults = lazy(() => import("./pages/SearchResults"));
const Settings = lazy(() => import("./pages/Settings"));
const WatchHistory = lazy(() => import("./pages/WatchHistory"));
const CollectionsBrowser = lazy(() => import("./pages/CollectionsBrowser"));
const CollectionDetail = lazy(() => import("./pages/CollectionDetail"));
const Watchlist = lazy(() => import("./pages/Watchlist"));
const PlaylistsBrowser = lazy(() => import("./pages/PlaylistsBrowser"));
const PlaylistDetail = lazy(() => import("./pages/PlaylistDetail"));
const Requests = lazy(() => import("./pages/Requests"));
const ActorDetail = lazy(() => import("./pages/ActorDetail"));
const DiscoverDetail = lazy(() => import("./pages/DiscoverDetail"));
const Downloads = lazy(() => import("./pages/Downloads"));

function LoadingScreen({ reason = "lazy-route" }: { reason?: "lazy-route" | "redirect" | "auth" }) {
  // Instrumentation (prexu-xb3h): this is the top-level Suspense fallback
  // for the entire <Routes> tree — if a lazy route chunk (re-)suspends
  // (e.g. a stale dynamic import promise after an HMR chunk invalidation
  // in dev, or an unresolved import()), this replaces AppLayout wholesale,
  // taking the sidebar/header down with it. Logged on mount so a report of
  // "the sidebar disappeared too" during a route transition names this as
  // the culprit instead of the /play/*-scoped overlay in
  // useRouteTransitionSpinner (which never touches the sidebar).
  useEffect(() => {
    logger.debug("router", reason === "lazy-route"
      ? "suspense fallback mounted: a lazy route chunk is (re-)suspending"
      : "loading screen mounted", { reason,
      pathname: window.location.pathname,
    });
  }, [reason]);

  return (
    <div className="loading-screen">
      <div className="loading-spinner" />
      <p>Loading...</p>
    </div>
  );
}

/** Route guard for unauthenticated routes */
function PublicRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  if (isAuthenticated) return <><LoadingScreen reason="redirect" /><Navigate to="/servers" replace /></>;
  return <>{children}</>;
}

/** Route guard for server selection */
function ServerRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, serverSelected } = useAuth();
  if (!isAuthenticated) return <><LoadingScreen reason="redirect" /><Navigate to="/login" replace /></>;
  if (serverSelected) return <><LoadingScreen reason="redirect" /><Navigate to="/" replace /></>;
  return <>{children}</>;
}

/** sessionStorage key holding the last route the user was on before
 *  entering /play/*. The Player's Exit button reads this to restore the
 *  user's pre-playback context (typically an item-detail page) instead of
 *  walking back through every auto-advanced episode in history. */
export const LAST_NON_PLAYER_ROUTE_KEY = "prexu.lastNonPlayerRoute";

function AppRoutes() {
  const { isLoading, isAuthenticated, serverSelected, server, serverUnreachable } = useAuth();
  const { installing: updaterInstalling, downloadProgress: updaterProgress } = useAutoUpdate();
  const [appReady, setAppReady] = useState(false);
  const location = useLocation();

  // Track the most recent non-player route so the Exit button in Player
  // can restore the user's pre-playback context. Auto-advancing through
  // multiple episodes piles /play/* entries onto history, which used to
  // trap the user on Back; persisting a single "where were you before
  // playback" pointer in sessionStorage sidesteps that entirely.
  useEffect(() => {
    if (!location.pathname.startsWith("/play/")) {
      sessionStorage.setItem(
        LAST_NON_PLAYER_ROUTE_KEY,
        location.pathname + location.search,
      );
    }
  }, [location.pathname, location.search]);

  // Wait for auth AND initial data before dismissing the splash screen.
  // When authenticated with a server, prefetch library sections so the
  // sidebar renders instantly instead of showing skeleton placeholders.
  useEffect(() => {
    if (isLoading) return; // auth still resolving

    if (!isAuthenticated || !serverSelected || !server || serverUnreachable) {
      // Login/server selection or local downloads need no dashboard quorum.
      setAppReady(true);
      return;
    }

    // Restore persisted payloads before waiting on the network quorum. Keep
    // prefetching in the background; cacheGet preserves the original age so
    // useDashboard can still revalidate stale data.
    const hasDashboardCache = (["movies", "shows", "deck"] as const).every(
      (section) => cacheGet(dashboardCacheKey(server.uri, section)) !== null,
    );
    if (hasDashboardCache) {
      setAppReady(true);
      prefetchDashboardData(server);
      return;
    }

    // Authenticated with server — prefetch library sections + dashboard data
    // independently. Dismiss the splash as soon as a "quorum" of dashboard
    // sections has settled (≥2 of 3 movies/shows/deck) so a single slow
    // section doesn't strand the user on the splash for 30+ seconds.
    let cancelled = false;
    const QUORUM = 2;
    const HARD_CAP_MS = 20000;
    let settledCount = 0;

    const dismissIfQuorum = () => {
      if (cancelled) return;
      if (settledCount >= QUORUM) {
        // Cancel the hard cap — without this it always fires at 20s and
        // logs a misleading "hard cap reached" warning even when the splash
        // was dismissed at quorum long before (harmless but poisons logs).
        clearTimeout(hardCapTimer);
        setAppReady(true);
      }
    };

    const trackSettled = (label: string) => () => {
      if (cancelled) return;
      settledCount++;
      logger.debug("splash", `section settled: ${label}`, {
        settled: settledCount,
        of: 3,
      });
      dismissIfQuorum();
    };

    // Hard cap: dismiss splash after HARD_CAP_MS no matter what so the user
    // is not stranded on the splash if every fetch hangs.
    const hardCapTimer = setTimeout(() => {
      if (cancelled) return;
      logger.warn("splash", "hard cap reached, dismissing", { capMs: HARD_CAP_MS });
      setAppReady(true);
    }, HARD_CAP_MS);

    // Shared with useAuth's optimistic boot-time prefetch (prexu-0szx.9) —
    // if that already kicked off (or finished) this exact fetch while the
    // plex.tv token validation was still in flight, this reuses the same
    // in-flight/settled promises instead of hitting the Plex server twice.
    const handle = prefetchDashboardData(server);

    handle.sectionsSettled.then((ok) => {
      if (cancelled) return;
      if (!ok) {
        // Sections failed entirely — dismiss splash, dashboard will retry
        setAppReady(true);
      }
    });
    handle.movies.then(trackSettled("movies"));
    handle.shows.then(trackSettled("shows"));
    handle.deck.then(trackSettled("deck"));

    return () => {
      cancelled = true;
      clearTimeout(hardCapTimer);
    };
  }, [isLoading, isAuthenticated, serverSelected, server, serverUnreachable]);

  return (
    <>
      <SplashScreen ready={appReady} updating={updaterInstalling} updateProgress={updaterProgress} />
      <Suspense fallback={<LoadingScreen />}>
        {isLoading ? <LoadingScreen reason="auth" /> : <Routes>
        {/* Unauthenticated */}
        <Route
          path="/login"
          element={
            <PublicRoute>
              <Login />
            </PublicRoute>
          }
        />

        {/* Server selection */}
        <Route
          path="/servers"
          element={
            <ServerRoute>
              <ServerSelect />
            </ServerRoute>
          }
        />

        {/* Authenticated app shell with sidebar */}
        <Route element={<AppLayout />}>
          <Route index element={<Dashboard />} />
          <Route path="/library/:sectionId" element={<LibraryView />} />
          <Route path="/item/:ratingKey" element={<ItemDetail />} />
          {/* Bridge for legacy /play/:ratingKey URLs (Watch Together
              invite links, external deep-links). Hands off to the
              PlayerContext + replaces history with the prior route. */}
          <Route path="/play/:ratingKey" element={<PlayBridge />} />
          <Route path="/history" element={<WatchHistory />} />
          <Route path="/collections" element={<CollectionsBrowser />} />
          <Route path="/collection/:collectionKey" element={<CollectionDetail />} />
          <Route path="/watchlist" element={<Watchlist />} />
          <Route path="/playlists" element={<PlaylistsBrowser />} />
          <Route path="/playlist/:playlistKey" element={<PlaylistDetail />} />
          <Route path="/search" element={<SearchResults />} />
          <Route path="/actor/:actorName" element={<ActorDetail />} />
          <Route path="/discover/plex/:mediaType/:plexId" element={<DiscoverDetail />} />
          <Route path="/discover/:mediaType/:tmdbId" element={<DiscoverDetail />} />
          <Route path="/requests" element={<Requests />} />
          <Route path="/downloads" element={<Downloads />} />
          <Route path="/settings/*" element={<Settings />} />
        </Route>

        {/* Catch-all */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>}
      </Suspense>
      {/* Player overlay sits at top level, outside the route tree. When
          PlayerContext has an active session it renders Player.tsx as a
          full-viewport fixed overlay; the underlying route stays mounted
          underneath. Stop click → context.stop() → instant reveal. */}
      <PlayerOverlay />
    </>
  );
}

function NormalApp() {
  const auth = useAuthState();
  return <AppWithAuth auth={auth} />;
}

function App({ probeAuth = null }: { probeAuth?: AuthContextValue | null }) {
  return probeAuth ? <AppWithAuth auth={probeAuth} probe /> : <NormalApp />;
}

function AppWithAuth({ auth, probe = false }: { auth: AuthContextValue; probe?: boolean }) {

  // Signal the Tauri shell that React has painted its first frame so it
  // can show the main window. The window is created with `visible: false`
  // in tauri.conf.json; without this handshake the OS frame would appear
  // over a transparent client area before the splash/AppLayout paint.
  // Hidden WKWebView suspends animation frames. First order the macOS
  // window in at zero alpha, cross paint boundaries, then reveal its body.
  useEffect(() => {
    if (!navigator.userAgent.includes("Mac")) {
      void invoke("app_ready").catch(() => {});
      return;
    }
    let cancelled = false;
    let frame: number | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let revealed = false;
    const reveal = (painted: true | null) => {
      if (cancelled || revealed) return;
      revealed = true;
      if (fallback !== undefined) clearTimeout(fallback);
      void invoke("app_ready", { painted }).catch(() => {});
    };
    void invoke("app_ready", { painted: false }).then(() => {
      if (cancelled) return;
      // Background macOS desktops can suppress rAF even at zero opacity.
      // Bound that wait after React has committed; report it separately
      // from an observed paint boundary in the native log.
      fallback = setTimeout(() => reveal(null), 1000);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          reveal(true);
        });
      });
    }).catch(() => {
      // Native startup logs diagnose a missing handshake.
    });
    return () => {
      cancelled = true;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (fallback !== undefined) clearTimeout(fallback);
    };
  }, []);

  return (
    <AuthProvider value={auth}>
      <AppProviders>
        <InviteLinkBridge />
        <AppRoutes />
        {probe && <ProbeBridge />}
      </AppProviders>
    </AuthProvider>
  );
}

export default App;

import { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from "react";
import { parseInvite, watchSync } from "../services/watch-sync";
import { getPlexUser } from "../services/plex-api";
import { getRelayUrl, relayTokenFor } from "../services/storage";
import { refreshRelaySuggestion } from "../services/relay-suggestion";
import { resetTmdbRelayCache } from "../services/tmdb";
import type { ServerData } from "../types/plex";
import { playNotificationSound } from "../utils/notificationSound";
import { logger } from "../services/logger";
import { inviteTimeLeft } from "../services/watch-invites";
import type { WatchInvite } from "../types/watch-together";

export interface InviteContextValue {
  invites: WatchInvite[];
  isRelayConnected: boolean;
  connectToRelay: () => void;
  dismissInvite: (sessionId: string) => void;
  refreshInvites: () => void;
}

const InviteContext = createContext<InviteContextValue | null>(null);

export const InviteProvider = InviteContext.Provider;

export function useInvites(): InviteContextValue {
  const ctx = useContext(InviteContext);
  if (!ctx) {
    throw new Error("useInvites must be used within InviteProvider");
  }
  return ctx;
}

/**
 * Manages relay connection and invite state at the app level.
 * Returns a value suitable for InviteProvider.
 */
export function useInviteState(
  authToken: string | null,
  server: ServerData | null = null,
  /** Called once when the server's suggested relay is newly applied. */
  onRelaySuggested?: (serverName: string) => void,
): InviteContextValue {
  const [invites, setInvites] = useState<WatchInvite[]>([]);
  const [isRelayConnected, setIsRelayConnected] = useState(false);
  const onRelaySuggestedRef = useRef(onRelaySuggested);
  useEffect(() => { onRelaySuggestedRef.current = onRelaySuggested; }, [onRelaySuggested]);

  // Depend on the server's fields, not the object, so a re-created but equal
  // server object does not reconnect the relay.
  const serverName = server?.name, serverId = server?.clientIdentifier;
  const serverToken = server?.accessToken, serverUri = server?.uri ?? null;
  const connectToRelay = useCallback(async () => {
    if (!authToken) return;
    const server = serverName !== undefined && serverId && serverToken && serverUri
      ? { name: serverName, clientIdentifier: serverId, accessToken: serverToken, uri: serverUri }
      : null;

    try {
      if (server) {
        // Pick up the server's advertised relay (bounded; never throws).
        const applied = await refreshRelaySuggestion(server).catch(() => false);
        if (applied) {
          resetTmdbRelayCache();
          onRelaySuggestedRef.current?.(server.name);
        }
      }
      const [user, relayUrl] = await Promise.all([
        getPlexUser(authToken),
        getRelayUrl(serverUri),
      ]);
      const relayToken = await relayTokenFor(relayUrl, authToken);

      watchSync.connect(relayUrl, relayToken, user.username, user.thumb);
    } catch {
      void logger.error("watch:invite", "failed to connect to relay");
    }
  }, [authToken, serverName, serverId, serverToken, serverUri]);

  const dismissInvite = useCallback((sessionId: string) => {
    setInvites((prev) => prev.filter((inv) => inv.sessionId !== sessionId));
  }, []);

  const refreshInvites = useCallback(() => {
    watchSync.disconnect();
    // Small delay to let the disconnect complete
    setTimeout(() => {
      connectToRelay();
    }, 500);
  }, [connectToRelay]);

  // Expire all pending invites, including ones whose popup is not visible.
  useEffect(() => {
    const timer = setInterval(() => setInvites((previous) => {
      const live = previous.filter((invite) => inviteTimeLeft(invite.sentAt) > 0);
      return live.length === previous.length ? previous : live;
    }), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => { setInvites([]); }, [authToken]);

  // Connect to relay on mount when authenticated
  useEffect(() => {
    if (!authToken) return;
    connectToRelay();
    return () => {
      watchSync.disconnect();
    };
  }, [authToken, connectToRelay]);

  // Subscribe to relay events
  useEffect(() => {
    const unsubConnected = watchSync.on("connected", () => {
      setIsRelayConnected(true);
    });

    const unsubDisconnected = watchSync.on("disconnected", () => {
      setIsRelayConnected(false);
    });

    const unsubInviteReceived = watchSync.on(
      "invite_received",
      (data) => {
        const invite = parseInvite(data);
        if (inviteTimeLeft(invite.sentAt) === 0) return;
        setInvites((prev) => {
          // Avoid duplicate invites for same session
          if (prev.some((i) => i.sessionId === invite.sessionId)) return prev;
          return [...prev, invite];
        });
      }
    );

    const unsubRevoked = watchSync.on("invite_revoked", (data) => {
      setInvites((prev) => prev.filter((invite) => invite.sessionId !== data.session_id));
    });

    const unsubPendingInvites = watchSync.on(
      "pending_invites",
      (data) => {
        const parsed: WatchInvite[] = (data.invites ?? []).map(parseInvite).filter((invite: WatchInvite) => inviteTimeLeft(invite.sentAt) > 0);
        setInvites((prev) => {
          const existingIds = new Set(prev.map((i) => i.sessionId));
          const newInvites = parsed.filter(
            (i) => !existingIds.has(i.sessionId)
          );
          if (newInvites.length > 0) {
            return [...prev, ...newInvites];
          }
          return prev;
        });
      }
    );

    return () => {
      unsubConnected();
      unsubDisconnected();
      unsubInviteReceived();
      unsubRevoked();
      unsubPendingInvites();
    };
  }, []);

  // The one place the invite sound is played (prexu-31ql). It runs after a
  // commit, never inside a state updater (StrictMode runs updaters twice),
  // and plays once per commit that adds a session not shown before, so one
  // live invite or one batch of pending invites makes exactly one sound.
  const announcedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const announced = announcedRef.current;
    const fresh = invites.filter((invite) => !announced.has(invite.sessionId)).length;
    announcedRef.current = new Set(invites.map((invite) => invite.sessionId));
    if (fresh === 0) return;
    void logger.info("watch:invite", `${fresh} new invite(s) shown; playing notification sound once`);
    void playNotificationSound();
  }, [invites]);

  // Memoize so AppProviders' high-frequency re-renders don't hand a new
  // object to every Invite consumer. Identity changes only when invite state
  // changes (callbacks are stable via useCallback).
  return useMemo(
    () => ({
      invites,
      isRelayConnected,
      connectToRelay,
      dismissInvite,
      refreshInvites,
    }),
    [invites, isRelayConnected, connectToRelay, dismissInvite, refreshInvites],
  );
}

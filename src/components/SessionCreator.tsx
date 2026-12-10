import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { getPlexFriends, getPlexUser } from "../services/plex-api";
import type { PlexFriend } from "../services/plex-api";
import { watchSync } from "../services/watch-sync";
import { getRelayUrl } from "../services/storage";
import { logger } from "../services/logger";
import { Check, RotateCw, Search, Users, X } from "lucide-react";
import "./WatchTogether.css";

const WATCH_TOGETHER_NOT_SET_UP =
  "Watch Together isn't set up on this server. It needs a Prexu relay; the server owner can set one up, or you can enter a relay address in Settings.";

interface SessionCreatorProps {
  ratingKey: string;
  title: string;
  mediaType: "movie" | "episode";
  onClose: () => void;
}

function SessionCreator({
  ratingKey,
  title,
  mediaType,
  onClose,
}: SessionCreatorProps) {
  const { authToken, server } = useAuth();
  const navigate = useNavigate();

  const [friends, setFriends] = useState<PlexFriend[]>([]);
  const [selectedUsernames, setSelectedUsernames] = useState<Set<string>>(
    new Set()
  );
  const [filter, setFilter] = useState("");
  const [failedAvatars, setFailedAvatars] = useState<Set<number>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  useFocusTrap(modalRef, true);

  const [relayUnavailable, setRelayUnavailable] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const update = async () => {
      if (watchSync.isConnected) { setRelayUnavailable(null); return; }
      try {
        // Log only the origin: overrides may contain credentials.
        const relay = new URL(await getRelayUrl(server?.uri));
        logger.info("watch:ui", "Relay not connected", { relay: relay.origin });
      } catch {
        logger.info("watch:ui", "Relay not connected (no valid relay address)");
      }
      if (active) setRelayUnavailable(watchSync.refusal ?? WATCH_TOGETHER_NOT_SET_UP);
    };
    void update();
    const offConnected = watchSync.on("connected", () => { setRelayUnavailable(null); });
    const offDisconnected = watchSync.on("disconnected", () => { void update(); });
    return () => { active = false; offConnected(); offDisconnected(); };
  }, [server?.uri]);

  // Fetch friends on mount
  useEffect(() => {
    if (!authToken) return;
    (async () => {
      try {
        const friendsList = await getPlexFriends(authToken);
        setFriends(friendsList);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load friends"
        );
      } finally {
        setIsLoading(false);
      }
    })();
  }, [authToken]);

  // Close on Escape
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const toggleFriend = (username: string) => {
    setSelectedUsernames((prev) => {
      const next = new Set(prev);
      if (next.has(username)) {
        next.delete(username);
      } else {
        next.add(username);
      }
      return next;
    });
  };

  const filteredFriends = friends.filter((f) => {
    const search = filter.toLowerCase();
    return (
      f.username.toLowerCase().includes(search) ||
      f.friendlyName.toLowerCase().includes(search)
    );
  });

  const handleStart = async () => {
    if (!authToken || selectedUsernames.size === 0) return;
    setIsCreating(true);
    setError(null);

    try {
      const user = await getPlexUser(authToken);
      const sessionId = crypto.randomUUID().slice(0, 8).toUpperCase();

      // Ensure relay is connected
      if (!watchSync.isConnected) {
        throw new Error(watchSync.refusal ?? WATCH_TOGETHER_NOT_SET_UP);
      }

      // Wait for session_created confirmation
      const sessionCreated = new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timeout);
          unsub();
          unsubErr();
        };
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error("Session creation timed out"));
        }, 5000);
        const unsub = watchSync.on("session_created", (data) => {
          if (data.session_id !== sessionId) return;
          cleanup();
          resolve();
        });
        const unsubErr = watchSync.on("session_error", (data) => {
          cleanup();
          reject(new Error(data.reason));
        });
      });

      // Create session
      watchSync.send({
        type: "create_session",
        protocol_version: 2,
        session_id: sessionId,
        media_title: title,
        media_rating_key: ratingKey,
        media_type: mediaType,
      });

      await sessionCreated;

      // Send invites to selected friends (include relay URL so they can auto-connect)
      const relayUrl = await getRelayUrl(server?.uri);
      for (const username of selectedUsernames) {
        watchSync.send({
          type: "invite",
          target_username: username,
          session_id: sessionId,
          media_title: title,
          media_rating_key: ratingKey,
          media_type: mediaType,
          sender_username: user.username,
          sender_thumb: user.thumb,
          relay_url: relayUrl,
        });
      }

      // Navigate to player with session
      onClose();
      navigate(`/play/${ratingKey}?session=${sessionId}&host=true`);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create session"
      );
      setIsCreating(false);
    }
  };

  // Portalled: the details hero is a containing block for fixed children,
  // which clipped the modal to the hero.
  return createPortal(
    <div className="wt-scrim" onClick={onClose}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-creator-title"
        className="wt-panel"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="wt-panel-header">
          <div>
            <h2 id="session-creator-title" className="wt-eyebrow"><Users size={14} aria-hidden="true" />Watch Together</h2>
            <p className="wt-panel-title">{title}</p>
          </div>
          <button type="button" onClick={onClose} className="wt-icon-btn" aria-label="Close">
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {/* Search */}
        <label className="wt-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="text"
            placeholder="Search friends..."
            aria-label="Search friends"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            autoFocus
          />
        </label>

        {/* Friends list */}
        <div className="wt-friends">
          {isLoading && (
            <p className="wt-friends-empty">Loading friends...</p>
          )}
          {!isLoading && filteredFriends.length === 0 && (
            <p className="wt-friends-empty">
              {friends.length === 0
                ? "No Plex friends found"
                : "No matches"}
            </p>
          )}
          {filteredFriends.map((friend) => {
            const isSelected = selectedUsernames.has(friend.username);
            return (
              <button
                type="button"
                key={friend.id}
                role="checkbox"
                aria-checked={isSelected}
                className="wt-friend"
                onClick={() => toggleFriend(friend.username)}
              >
                <span className="wt-avatar">
                  {friend.thumb && !failedAvatars.has(friend.id) ? (
                    <img
                      src={friend.thumb}
                      alt=""
                      onError={() =>
                        setFailedAvatars((prev) => new Set(prev).add(friend.id))
                      }
                    />
                  ) : (
                    <span className="wt-avatar-initial">
                      {(friend.friendlyName || friend.username)[0]?.toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="wt-friend-name">
                  <span>{friend.friendlyName || friend.username}</span>
                  {friend.friendlyName && friend.username !== friend.friendlyName && (
                    <span>@{friend.username}</span>
                  )}
                </span>
                <span className="wt-check" aria-hidden="true">
                  {isSelected && <Check size={14} strokeWidth={3} />}
                </span>
              </button>
            );
          })}
        </div>

        {relayUnavailable && <div role="status" className="wt-relay">
          <p className="wt-muted">{relayUnavailable}</p>
          <button type="button" className="wt-btn wt-btn-sm" onClick={() => watchSync.retryConnection()}>
            <RotateCw size={14} aria-hidden="true" />Retry connection
          </button>
        </div>}
        {/* Error */}
        {error && <p className="wt-error" role="alert">{error}</p>}

        {/* Footer */}
        <div className="wt-panel-footer">
          <span className="wt-muted">
            {selectedUsernames.size} friend
            {selectedUsernames.size !== 1 ? "s" : ""} selected
          </span>
          <button
            type="button"
            className="wt-btn wt-btn-primary"
            onClick={handleStart}
            disabled={selectedUsernames.size === 0 || isCreating}
          >
            {isCreating ? "Creating..." : "Start Session"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default SessionCreator;

import { useEffect, useState, useCallback, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useInvites } from "../hooks/useInvites";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { playNotificationSound } from "../utils/notificationSound";
import type { WatchInvite } from "../types/watch-together";
import { ChevronLeft, ChevronRight, Clock, Play, Users } from "lucide-react";
import "./WatchTogether.css";

import { INVITE_TTL_MS, inviteTimeLeft } from "../services/watch-invites";

function InviteNotification() {
  const { invites: pendingInvites, dismissInvite } = useInvites();
  const [hidden, setHidden] = useState<string[]>([]);
  const invites = pendingInvites.filter((invite) => !hidden.includes(`${invite.sessionId}:${invite.sentAt}`));
  const hideInvite = (invite: WatchInvite) => setHidden((prev) => [...prev, `${invite.sessionId}:${invite.sentAt}`]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const hasInvites = invites.length > 0;
  useFocusTrap(cardRef, hasInvites);

  // Keep index in bounds
  const safeIndex = Math.min(currentIndex, Math.max(invites.length - 1, 0));

  // Play sound when a new invite arrives
  const [prevCount, setPrevCount] = useState(invites.length);
  useEffect(() => {
    if (invites.length > prevCount) {
      playNotificationSound();
      // Show the newest invite
      setCurrentIndex(invites.length - 1);
    }
    setPrevCount(invites.length);
  }, [invites.length, prevCount]);

  const handleDismiss = useCallback(
    (sessionId: string) => {
      dismissInvite(sessionId);
      setCurrentIndex((i) => Math.max(i - 1, 0));
    },
    [dismissInvite]
  );

  // Dismiss on Escape
  useEffect(() => {
    if (invites.length === 0) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const inv = invites[Math.min(currentIndex, invites.length - 1)];
        if (inv) hideInvite(inv);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [invites, currentIndex, handleDismiss]);

  if (invites.length === 0) return null;

  const invite = invites[safeIndex];
  if (!invite) return null;

  return (
    <div className="wt-scrim wt-scrim-invite">
      <div
        ref={cardRef}
        role="alertdialog"
        aria-modal="true"
        aria-label={`Watch invite from ${invite.senderUsername}`}
        className="wt-panel wt-invite"
      >
        <InviteCard
          key={invite.sessionId}
          invite={invite}
          onDismiss={() => handleDismiss(invite.sessionId)}
          onLater={() => hideInvite(invite)}
        />

        {/* Multi-invite navigation */}
        {invites.length > 1 && (
          <div className="wt-invite-nav">
            <button
              type="button"
              className="wt-icon-btn"
              aria-label="Previous invite"
              onClick={() => setCurrentIndex((i) => Math.max(i - 1, 0))}
              disabled={safeIndex === 0}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <span className="wt-muted">
              {safeIndex + 1} of {invites.length} invites
            </span>
            <button
              type="button"
              className="wt-icon-btn"
              aria-label="Next invite"
              onClick={() =>
                setCurrentIndex((i) => Math.min(i + 1, invites.length - 1))
              }
              disabled={safeIndex === invites.length - 1}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function InviteCard({
  invite,
  onDismiss,
  onLater,
}: {
  invite: WatchInvite;
  onDismiss: () => void;
  onLater: () => void;
}) {
  const navigate = useNavigate();
  const [remaining, setRemaining] = useState(INVITE_TTL_MS);

  // Countdown timer
  useEffect(() => {
    const update = () => {
      const next = inviteTimeLeft(invite.sentAt);
      setRemaining(next);
      if (next === 0) onDismiss();
    };
    update();
    const interval = setInterval(update, 1000);

    return () => clearInterval(interval);
  }, [invite.sentAt, onDismiss]);

  const handleJoin = () => {
    const params = new URLSearchParams({ session: invite.sessionId });
    if (invite.relayUrl) {
      params.set("relay", invite.relayUrl);
    }
    navigate(`/play/${invite.mediaRatingKey}?${params.toString()}`);
    onDismiss();
  };

  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  const timeStr = `${minutes}:${String(seconds).padStart(2, "0")}`;

  return (
    <>
      <p className="wt-eyebrow"><Users size={14} aria-hidden="true" />Watch Together</p>
      {/* Avatar + sender info */}
      <span className="wt-avatar wt-avatar-ring">
        {invite.senderThumb ? (
          <img src={invite.senderThumb} alt="" />
        ) : (
          <span className="wt-avatar-initial">
            {invite.senderUsername[0]?.toUpperCase()}
          </span>
        )}
      </span>
      <div className="wt-invite-from">
        <span>{invite.senderUsername}</span>
        <span className="wt-muted">invited you to watch</span>
      </div>

      {/* Media title */}
      <p className="wt-invite-title">{invite.mediaTitle}</p>

      {/* Countdown */}
      <p className="wt-muted wt-countdown">
        <Clock size={14} aria-hidden="true" />
        Invite expires in {timeStr}
      </p>

      {/* Actions */}
      <div className="wt-invite-actions">
        <button type="button" onClick={handleJoin} className="wt-btn wt-btn-primary">
          <Play size={16} fill="currentColor" aria-hidden="true" />
          Join Session
        </button>
        <button type="button" onClick={onLater} className="wt-btn">
          Later
        </button>
        <button type="button" onClick={onDismiss} className="wt-btn wt-btn-ghost">
          Decline
        </button>
      </div>
    </>
  );
}

export default InviteNotification;

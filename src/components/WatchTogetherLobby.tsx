import { useId, useState, type ReactNode } from "react";
import { Clock, Crown, Hourglass, Link, LogOut, Play, Send, UserMinus, Users, WifiOff, X } from "lucide-react";
import type { WatchLobbySnapshot, WatchLobbyParticipantState } from "../types/watch-together";
import "./WatchTogether.css";
import { isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { createInviteLink } from "../services/watch-invites";

const participantLabels: Record<WatchLobbyParticipantState, string> = {
  invited: "Invited",
  "joined-buffering": "Joined · buffering",
  ready: "Ready",
  reconnecting: "Reconnecting",
};

export interface WatchTogetherLobbyProps {
  snapshot: WatchLobbySnapshot;
  mediaDetails?: ReactNode;
  isHost: boolean;
  connected: boolean;
  error?: string | null;
  onStartNow: () => void;
  onResendInvite: (username: string) => void;
  onRemoveParticipant: (username: string) => void;
  onLeave: () => void;
}

/** Shared host/guest view. Only a relay snapshot may dismiss the lobby. */
export default function WatchTogetherLobby({
  snapshot, isHost, connected, error, mediaDetails,
  onStartNow, onResendInvite, onRemoveParticipant, onLeave,
}: WatchTogetherLobbyProps) {
  const [copyMessage, setCopyMessage] = useState("");
  const titleId = useId();
  const participantsId = useId();
  const canManage = isHost && connected && !snapshot.hostAway;
  const [StatusIcon, status] = !connected ? [WifiOff, "Reconnecting to the session…"]
    : snapshot.hostAway ? [Hourglass, "Waiting for the host to reconnect…"]
    : snapshot.phase === "playback" ? [Play, "Session in progress."]
    : [Clock, "Playback starts when everyone is ready."];

  return (
    <section className="watch-lobby" aria-labelledby={titleId}>
      <div className="watch-lobby-inner">
        <div>
          <header>
            <p className="wt-eyebrow"><Users size={14} aria-hidden="true" />Watch Together</p>
            <h1 id={titleId}>{snapshot.mediaTitle}</h1>
            <p className="watch-lobby-status" role="status">
              <StatusIcon size={16} aria-hidden="true" />{status}
            </p>
          </header>
          {mediaDetails}
        </div>
        <section className="watch-lobby-card" aria-labelledby={participantsId}>
          <h2 id={participantsId}>Participants <span aria-hidden="true">{snapshot.participants.length}</span></h2>
          <ul className="watch-lobby-participants" aria-live="polite" aria-relevant="all">
            {snapshot.participants.map((participant) => (
              <li key={participant.plexUsername}>
                <div className="watch-lobby-person">
                  <span className="wt-avatar">
                    {participant.plexThumb
                      ? <img src={participant.plexThumb} alt="" />
                      : <span className="wt-avatar-initial" aria-hidden="true">{participant.plexUsername[0]?.toUpperCase()}</span>}
                  </span>
                  <div>
                    <span className="watch-lobby-name">
                      {participant.plexUsername}
                      {participant.isHost && <span className="wt-chip wt-chip-host"><Crown size={12} aria-hidden="true" />Host</span>}
                    </span>
                    <span className={`wt-chip wt-state-${participant.state}`}>
                      <span className="wt-dot" aria-hidden="true" />
                      <span className="watch-lobby-state">{participantLabels[participant.state]}</span>
                    </span>
                  </div>
                </div>
                {isHost && !participant.isHost && (
                  <div className="watch-lobby-actions">
                    {participant.state === "invited" && (
                      <button type="button" className="wt-btn wt-btn-sm" disabled={!canManage}
                        aria-label={`Resend invite to ${participant.plexUsername}`}
                        onClick={() => onResendInvite(participant.plexUsername)}>
                        <Send size={14} aria-hidden="true" />Resend invite
                      </button>
                    )}
                    <button type="button" className="wt-btn wt-btn-sm wt-btn-ghost" disabled={!canManage}
                      aria-label={`${participant.state === "invited" ? "Cancel invite for" : "Remove"} ${participant.plexUsername}`}
                      onClick={() => onRemoveParticipant(participant.plexUsername)}>
                      {participant.state === "invited"
                        ? <><X size={14} aria-hidden="true" />Cancel invite</>
                        : <><UserMinus size={14} aria-hidden="true" />Remove</>}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {(error || copyMessage) && (
            <div className="watch-lobby-messages">
              {error && <p role="alert">{error}</p>}
              {copyMessage && <p role="status">{copyMessage}</p>}
            </div>
          )}
          <footer className="watch-lobby-footer">
            {isHost && snapshot.phase === "lobby" && (
              <button type="button" className="wt-btn wt-btn-primary watch-lobby-start" disabled={!canManage} onClick={onStartNow}>
                <Play size={16} fill="currentColor" aria-hidden="true" />Start now
              </button>
            )}
            {isHost && <button type="button" className="wt-btn" disabled={!canManage} onClick={async () => {
              try {
                const link = createInviteLink(snapshot.sessionId, snapshot.mediaRatingKey);
                if (isTauri()) await writeText(link);
                else await navigator.clipboard.writeText(link);
                setCopyMessage("Invite link copied. It works while this session exists.");
              } catch { setCopyMessage("Could not copy the invite link. Please try again."); }
            }}><Link size={16} aria-hidden="true" />Copy invite link</button>}
            <button type="button" className="wt-btn wt-btn-ghost" onClick={onLeave}>
              <LogOut size={16} aria-hidden="true" />{isHost ? "Cancel session" : "Leave session"}
            </button>
          </footer>
        </section>
      </div>
    </section>
  );
}

import { Crown } from "lucide-react";
import type { WatchParticipant } from "../types/watch-together";
import "./WatchTogether.css";

interface ParticipantOverlayProps {
  participants: WatchParticipant[];
  visible: boolean;
}

/** Glass pill over the player (a fixed layer, so it may blur). */
function ParticipantOverlay({
  participants,
  visible,
}: ParticipantOverlayProps) {
  if (!visible || participants.length === 0) return null;

  return (
    <div role="status" aria-label="Watch Together participants" className="wt-participants wt-glass">
      {participants.map((p) => (
        <div
          key={p.plexUsername}
          className={`wt-participant wt-state-${p.state}`}
          title={p.plexUsername}
        >
          <span className="wt-avatar">
            {p.plexThumb ? (
              <img src={p.plexThumb} alt={p.plexUsername} />
            ) : (
              <span className="wt-avatar-initial">{p.plexUsername[0]?.toUpperCase()}</span>
            )}
            {p.isHost && (
              <span className="wt-host-badge" role="img" aria-label="Host">
                <Crown size={10} strokeWidth={2.5} aria-hidden="true" />
              </span>
            )}
          </span>
          {p.state === "reconnecting" && <span className="wt-participant-note">Reconnecting</span>}
        </div>
      ))}
    </div>
  );
}

export default ParticipantOverlay;

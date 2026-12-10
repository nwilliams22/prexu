import "./PendingInvites.css";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Users } from "lucide-react";
import { useInvites } from "../hooks/useInvites";
import { inviteTimeLeft, parseInviteLink } from "../services/watch-invites";

export default function PendingInvites() {
  const { invites, dismissInvite } = useInvites();
  const navigate = useNavigate();
  const [link, setLink] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [now, setNow] = useState(Date.now());
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // Escape closes the open panel from anywhere inside it and hands focus back
  // to the pill, matching the account menu in the same shell.
  const closeOnEscape = (event: React.KeyboardEvent<HTMLDetailsElement>) => {
    const details = detailsRef.current;
    if (event.key !== "Escape" || !details?.open) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    summaryRef.current?.focus();
  };
  return <details ref={detailsRef} className="pending-invites" onKeyDown={closeOnEscape}>
    <summary ref={summaryRef} aria-label={invites.length > 0 ? `Watch Together, ${invites.length} pending invite${invites.length === 1 ? "" : "s"}` : "Watch Together"}>
      <span className="pending-invites-icon">
        <Users size={18} strokeWidth={2} aria-hidden="true" />
        {invites.length > 0 && <span className="pending-invites-badge" aria-hidden="true">{invites.length}</span>}
      </span>
      <span>Watch Together</span>
    </summary>
    <section aria-label="Pending Watch Together invites" className="pending-invites-panel">
      <form onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseInviteLink(link);
        setInvalid(!parsed);
        if (parsed) {
          dismissInvite(parsed.sessionId);
          navigate(`/play/${parsed.ratingKey}?session=${parsed.sessionId}`);
          setLink("");
        }
      }}>
        <label>Paste invite link <input value={link} onChange={(event) => setLink(event.target.value)} /></label>
        <button type="submit">Join by link</button>
        {invalid && <p role="alert">Invalid invite link. Ask the host for a new link.</p>}
      </form>
      {invites.length === 0 && <p>No pending invites.</p>}
      {invites.map((invite) => <article key={invite.sessionId}>
        <p><strong>{invite.senderUsername}</strong> invited you to {invite.mediaTitle}</p>
        <p>{Math.ceil(inviteTimeLeft(invite.sentAt, now) / 1000)} seconds left</p>
        <div className="pending-invites-actions"><button disabled={inviteTimeLeft(invite.sentAt, now) === 0} onClick={() => {
          navigate(`/play/${invite.mediaRatingKey}?${new URLSearchParams({ session: invite.sessionId, relay: invite.relayUrl })}`);
          dismissInvite(invite.sessionId);
        }}>Join {invite.mediaTitle}</button>
        <button onClick={() => dismissInvite(invite.sessionId)}>Decline</button></div>
      </article>)}
    </section>
  </details>;
}

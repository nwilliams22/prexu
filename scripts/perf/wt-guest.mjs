// Protocol-level Watch Together guest for perf runs. NOT a Prexu client: it speaks the relay WebSocket
// protocol (relay-server/src/messages.rs) with the QA guest account (PREXU_QA_PLEX_GUEST_AUTH, never
// printed or written), accepts the host's invite, joins, and sends periodic Ready/Pause/Play/Seek so the
// host handles real sync traffic. It renders nothing, so only the host process tree is measured.
export function startGuest(relayUrl, { log = () => {} } = {}) {
  const token = process.env.PREXU_QA_PLEX_GUEST_AUTH;
  if (!token) throw new Error('PREXU_QA_PLEX_GUEST_AUTH not set');
  const ws = new WebSocket(relayUrl);
  const g = { events: [], joined: false, authed: false, username: null, sessionId: null, phase: null, closed: false, sent: 0 };
  const send = m => { if (ws.readyState === 1) { ws.send(JSON.stringify(m)); g.sent++; } };
  ws.addEventListener('open', () => send({ type: 'auth', plex_token: token }));
  ws.addEventListener('close', () => { g.closed = true; });
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    g.events.push(m.type);
    if (m.type === 'auth_ok') { g.authed = true; g.username = m.plex_username; }
    if (m.type === 'invite_received') { g.sessionId = m.session_id; send({ type: 'join_session', session_id: m.session_id }); }
    if (m.type === 'session_joined') { g.joined = true; send({ type: 'ready', current_time: 0 }); }
    if (m.type === 'session_state') g.phase = m.phase;
    log(m.type);
  });
  g.send = send; g.close = () => { try { ws.close(); } catch {} };
  const ping = setInterval(() => send({ type: 'ping' }), 20000); ping.unref?.();
  const origClose = g.close; g.close = () => { clearInterval(ping); origClose(); };
  return g;
}

/**
 * Run-owned forward proxy that stands in for the app's network link (BAD-732).
 *
 * The app is started with http(s)_proxy pointing here and loopback exempt, so
 * every off-host connection (plex.tv, the QA server's own addresses) passes
 * through. `cut()` refuses new connections and drops open ones, which is what
 * losing the network looks like to the app: closing only the run-owned server
 * route is not enough, because the app re-discovers the server through plex.tv.
 * Only counts by kind are kept: a plex.direct host name carries the server hash
 * and an address, so neither the name nor the address is recorded.
 */
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';

export function hostKind(host) {
  if (host === 'plex.tv' || host.endsWith('.plex.tv')) return 'plex.tv';
  if (host.endsWith('.plex.direct')) return 'plex.direct';
  if (/^[0-9.]+$/.test(host) || host.includes(':')) return 'address';
  return 'other';
}

export async function networkGate() {
  let open = true;
  const counts = { passed: 0, refusedWhileCut: 0 };
  const refusedByKind = {};
  const refuse = host => { counts.refusedWhileCut++; const kind = hostKind(host); refusedByKind[kind] = (refusedByKind[kind] || 0) + 1; };
  const sockets = new Set();
  const track = socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); return socket; };
  const server = createServer((req, res) => {
    // Plain-HTTP requests arrive in absolute form.
    let target;
    try { target = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    if (target.protocol !== 'http:') { res.writeHead(400).end(); return; }
    if (!open) { refuse(target.hostname); res.writeHead(502).end(); return; }
    counts.passed++;
    const upstream = request(target, { method: req.method, headers: req.headers }, answer => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.once('socket', track);
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  server.on('connection', track);
  server.on('connect', (req, client, head) => {
    const match = /^([^:\s]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(req.url || '');
    if (!match) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    if (!open) { refuse(match[1]); client.destroy(); return; }
    counts.passed++;
    const upstream = track(connect(Number(match[2]), match[1].replace(/^\[|\]$/g, ''), () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(client); client.pipe(upstream);
    }));
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    counts,
    refusedByKind,
    cut() { open = false; for (const socket of sockets) socket.destroy(); },
    restore() { open = true; },
    async close() { open = false; for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); },
  };
}

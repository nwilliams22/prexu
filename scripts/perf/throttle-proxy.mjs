#!/usr/bin/env node
// Counting + throttling forward proxy for perf scenarios (HTTP proxy env: http_proxy/https_proxy).
// Counts requests and response bytes per host+path (plain HTTP) or per host (CONNECT tunnels), and throttles
// server->client bytes for connections to --throttle-port (default 32500, the QA Plex server) to --rate bytes/s
// per connection. Range requests pass through unchanged. Stats are written to --stats on SIGTERM/SIGINT and every 5 s.
// Usage: node throttle-proxy.mjs --port 18920 --rate 1500000 --stats out.json
import http from 'node:http';
import net from 'node:net';
import { writeFileSync } from 'node:fs';

const a = process.argv.slice(2);
const opt = (k, d) => { const i = a.indexOf('--' + k); return i < 0 ? d : a[i + 1]; };
const port = Number(opt('port', 18920)), rate = Number(opt('rate', 1500000)), tport = String(opt('throttle-port', 32500));
const statsFile = opt('stats', null);
const stats = { rate_bytes_per_s: rate, throttle_port: tport, started: new Date().toISOString(), endpoints: {} };
const bump = (key, req, down, up) => { const e = (stats.endpoints[key] ??= { requests: 0, bytes_down: 0, bytes_up: 0 }); e.requests += req; e.bytes_down += down; e.bytes_up += up; };
const strip = p => p.replace(/X-Plex-Token=[^&]*/gi, 'X-Plex-Token=REDACTED').replace(/[?&]X-Plex-[^&]*/g, '').slice(0, 160);
// Never record a plex.direct host: its labels carry the server's address and identifier.
// Private (RFC 1918) addresses are recorded as "lan" for the same reason.
const hostLabel = h => h.replace(/^[^:]*\.plex\.direct/i, 'server.plex.direct')
  .replace(/^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+/, 'lan');

// Pipe src->dst at <= rate bytes/s (token bucket via pause/resume); 0 = unthrottled.
function throttledPipe(src, dst, bps, onBytes) {
  let allowance = bps, last = Date.now(), timer = null;
  src.on('data', chunk => {
    onBytes(chunk.length);
    const ok = dst.write(chunk);
    if (!bps) { if (!ok) { src.pause(); dst.once('drain', () => src.resume()); } return; }
    const now = Date.now(); allowance = Math.min(bps, allowance + (now - last) * bps / 1000); last = now; allowance -= chunk.length;
    if (allowance < 0 || !ok) { src.pause(); const wait = Math.max(0, -allowance / bps * 1000); timer = setTimeout(() => src.resume(), wait); }
  });
  src.on('end', () => dst.end()); src.on('error', () => dst.destroy()); dst.on('error', () => src.destroy());
  dst.on('close', () => { clearTimeout(timer); src.destroy(); });
}

const server = http.createServer((creq, cres) => {
  let u; try { u = new URL(creq.url); } catch { cres.writeHead(400).end(); return; }
  const key = `${hostLabel(u.host)}${strip(u.pathname)}`;
  const up = http.request({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: creq.method, headers: creq.headers }, ures => {
    cres.writeHead(ures.statusCode, ures.headers);
    throttledPipe(ures, cres, u.port === tport ? rate : 0, n => bump(key, 0, n, 0));
  });
  bump(key, 1, 0, 0);
  up.on('error', () => cres.destroy());
  creq.pipe(up);
});
server.on('connect', (req, csock, head) => {
  const [host, p] = req.url.split(':'); const key = `CONNECT ${hostLabel(host)}:${p}`;
  const usock = net.connect(Number(p || 443), host, () => {
    csock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) usock.write(head);
    throttledPipe(usock, csock, p === tport ? rate : 0, n => bump(key, 0, n, 0));
    csock.on('data', c => bump(key, 0, 0, c.length)); csock.pipe(usock);
  });
  bump(key, 1, 0, 0);
  usock.on('error', () => csock.destroy()); csock.on('error', () => usock.destroy());
});
const dump = () => { if (statsFile) writeFileSync(statsFile, JSON.stringify({ ...stats, written: new Date().toISOString() }, null, 2)); };
setInterval(dump, 5000).unref();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { dump(); process.exit(0); });
server.listen(port, '127.0.0.1', () => console.log(`throttle-proxy on 127.0.0.1:${port} rate=${rate} B/s port ${tport}`));

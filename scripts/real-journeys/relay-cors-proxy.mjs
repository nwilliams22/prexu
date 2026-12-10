#!/usr/bin/env node
/**
 * Loopback forwarder in front of a local test relay for journeys that serve
 * the frontend from Vite (BAD-664, BAD-721). The relay's CORS allows only the
 * packaged app's tauri:// origins, so a debug build on http://localhost:<port>
 * cannot read /tmdb/* directly. This adds CORS for loopback origins only and
 * passes WebSocket upgrades (/ws) through unchanged.
 *
 *   node scripts/real-journeys/relay-cors-proxy.mjs <listen-port> <relay-port>
 *   node scripts/real-journeys/relay-cors-proxy.mjs <listen-port> https://<host>[:port]
 *
 * The second form fronts an already-deployed relay over verified TLS
 * (deploy acceptance, BAD-746); the debug app still talks plain loopback.
 *
 * It logs nothing about requests: no paths, queries, headers or bodies.
 */
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';

const listenPort = Number(process.argv[2]);
const target = process.argv[3] || '';
const remote = /^https:\/\/[^/@]+$/.test(target) ? new URL(target) : null;
const relayPort = remote ? Number(remote.port || 443) : Number(target);
const upstreamHost = remote ? remote.hostname : '127.0.0.1';
const hostHeader = remote ? remote.host : `127.0.0.1:${relayPort}`;
const request = remote ? httpsRequest : httpRequest;
const connect = (port, host, ready) => remote ? tlsConnect({ port, host, servername: host }, ready) : netConnect(port, host, ready);
if (!Number.isInteger(listenPort) || !Number.isInteger(relayPort)) {
  console.error('usage: relay-cors-proxy.mjs <listen-port> <relay-port|https://host[:port]>');
  process.exit(2);
}
const loopback = origin => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin || '');

const server = createServer((req, res) => {
  const origin = req.headers.origin;
  if (loopback(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || '');
    res.writeHead(204).end();
    return;
  }
  if (req.method !== 'GET' || !req.url.startsWith('/')) { res.writeHead(405).end(); return; }
  const headers = { ...req.headers, host: hostHeader };
  delete headers.origin;
  const upstream = request({ host: upstreamHost, port: relayPort, path: req.url, method: 'GET', headers }, up => {
    res.writeHead(up.statusCode || 502, Object.fromEntries(Object.entries(up.headers).filter(([k]) => !k.startsWith('access-control-'))));
    up.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  upstream.end();
});

server.on('upgrade', (req, socket, head) => {
  const up = connect(relayPort, upstreamHost, () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${/^host$/i.test(req.rawHeaders[i]) ? hostHeader : req.rawHeaders[i + 1]}`);
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  const end = () => { up.destroy(); socket.destroy(); };
  up.on('error', end); socket.on('error', end);
});

server.listen(listenPort, '127.0.0.1', () => console.log(`relay-cors-proxy ready on 127.0.0.1:${listenPort}`));

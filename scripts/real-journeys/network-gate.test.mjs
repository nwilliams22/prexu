import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { once } from 'node:events';
import { networkGate, hostKind } from './network-gate.mjs';

function viaProxy(gate, target) {
  return new Promise((resolve, reject) => {
    const proxy = new URL(gate.url);
    const req = request({ agent: false, host: proxy.hostname, port: proxy.port, path: target, headers: { Host: target.startsWith('http') ? new URL(target).host : 'localhost' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function tunnel(gate, host) {
  return new Promise(resolve => {
    const proxy = new URL(gate.url);
    const socket = connect(Number(proxy.port), proxy.hostname, () => socket.write(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`));
    let head = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => { head += chunk; if (head.includes('\r\n\r\n')) { socket.destroy(); resolve(head.split('\r\n')[0]); } });
    socket.on('close', () => resolve(head.split('\r\n')[0] || 'closed'));
    socket.on('error', () => {});
  });
}

test('network gate passes traffic until cut, refuses while cut, and passes again after restore', async () => {
  const upstream = createServer((req, res) => res.end('ok'));
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const target = `http://127.0.0.1:${upstream.address().port}/identity`;
  const host = `127.0.0.1:${upstream.address().port}`;
  const gate = await networkGate();
  try {
    assert.deepEqual(await viaProxy(gate, target), { status: 200, body: 'ok' });
    assert.match(await tunnel(gate, host), /^HTTP\/1\.1 200/);
    gate.cut();
    assert.equal((await viaProxy(gate, target)).status, 502);
    assert.equal(await tunnel(gate, host), 'closed');
    gate.restore();
    assert.deepEqual(await viaProxy(gate, target), { status: 200, body: 'ok' });
    assert.deepEqual(gate.counts, { passed: 3, refusedWhileCut: 2 });
    assert.deepEqual(gate.refusedByKind, { address: 2 });
    assert.equal((await viaProxy(gate, '/relative')).status, 400);
  } finally {
    await gate.close();
    upstream.close();
  }
});

test('host kinds never carry the host', () => {
  assert.equal(hostKind('plex.tv'), 'plex.tv');
  assert.equal(hostKind('clients.plex.tv'), 'plex.tv');
  assert.equal(hostKind('10-0-0-2.0123abcd.plex.direct'), 'plex.direct');
  assert.equal(hostKind('172.17.0.1'), 'address');
  assert.equal(hostKind('[::1]'), 'address');
  assert.equal(hostKind('example.com'), 'other');
  assert.equal(hostKind('notplex.tv'), 'other');
});

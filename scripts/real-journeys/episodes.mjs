/** Two real native clients, QA-only identities/media, production relay and UI actions. */
import { nativeClient } from './native-client.mjs';
import { createServer } from 'vite';
import { createServer as socketServer } from 'node:net';
import { spawn } from 'node:child_process';
import { writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const rows = [], accounts = [], clients = [];
const cacheDir = resolve(`.journey-cache/node_modules/.vite-${randomUUID()}`);
let diagnostic, operation = "setup";
let vite, relay, stage = 'prerequisites', active = 0, touched = false, applicationSha256;
// Snapshot every episode: the production player can advance across seasons.
const mediaKeys = ['27', '28', '29', '23', '24', '25', '19', '20', '21'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const check = value => { if (!value) throw Error('assertion'); };
const add = (journey, status) => { rows.push({ journey, status }); process.stderr.write(`${journey}: ${status}\n`); };
async function until(fn, timeout = 65000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(200); }
  throw Error('deadline');
}
async function request(url, token) {
  const r = await fetch(url, { headers: { Accept: 'application/json', 'X-Plex-Token': token, 'X-Plex-Client-Identifier': 'prexu-lobby-journey' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  check(r.ok); return r.json();
}
async function rejectsInvalidCredential(url) {
  const socket = new WebSocket(url);
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 15000);
      const done = value => { clearTimeout(timer); resolve(value); };
      socket.onopen = () => socket.send(JSON.stringify({ type: 'auth', plex_token: 'prexu-qa-invalid-credential' }));
      socket.onmessage = event => {
        try { const data = JSON.parse(event.data); if (data.type === 'auth_error') done(true); else if (data.type === 'auth_ok') done(false); }
        catch { done(false); }
      };
      socket.onerror = () => done(false);
    });
  } finally { socket.close(); }
}
async function observe(page) {
  return page.evaluate(async () => {
    const p = (await import('/src/services/probe-live.ts')).probeLive.player?.player;
    return { boundaryStop: !!window.boundaryStop, nativeEofCount: window.nativeEofCount || 0, nativeTrace: window.nativeTrace || [], lobby: !!document.querySelector('.watch-lobby'), prepared: !!p?.isPrepared,
      title: p?.title, subtitle: p?.subtitle, sessionHistory: window.sessionHistory || [], liveHistory: window.liveHistory || [],
      ratingKey: window.sessionHistory?.filter(e => e.key).at(-1)?.key || location.pathname.match(/^\/(?:play|item)\/(\d+)/)?.[1] || null,
      relayConnected: (await import('/src/services/watch-sync.ts')).watchSync.isConnected,
      creatorOpen: !!document.querySelector('[aria-labelledby="session-creator-title"]'),
      friendCount: document.querySelectorAll('[role="checkbox"]').length,
      errorWords: ['timed out', 'not connected', 'failed', 'session not found'].filter(t => document.body.textContent.toLowerCase().includes(t)),
      playing: !!p?.isPlaying, nativePaused: window.nativePaused, time: window.nativeTime ?? 0, reactTime: p?.currentTime ?? 0, error: !!p?.playbackError, inviteEvents: window.lobbyInviteEvents || 0,
      invited: [...document.querySelectorAll('.watch-lobby-state')].some(e => e.textContent === 'Invited'),
      recoveryLabels: window.recoveryLabels || [],
      rosterHistory: window.rosterHistory || [],
      reconnectingText: document.body.textContent.includes("Reconnecting"),
      controlTrace: window.controlTrace || [],
      ready: [...document.querySelectorAll('.watch-lobby-state')].filter(e => e.textContent === 'Ready').length };
  });
}
async function screenshot(index, name) {
  // DOM acknowledgment can precede WebKitGTK's next composited frame.
  await sleep(750);
  if (process.env.PREXU_JOURNEY_SCREENSHOTS) {
    await mkdir(process.env.PREXU_JOURNEY_SCREENSHOTS, { recursive: true });
    await clients[index].screenshot(resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, `${name}.png`));
  }
}
async function createLobby() {
  const host = clients[0].page;
  await host.getByRole('button', { name: 'Watch Together' }).click();
  await until(() => host.evaluate(target => {
    const b = [...document.querySelectorAll('[role="checkbox"]')].find(e => e.textContent.includes(target));
    if (!b) return false; b.click(); return true;
  }, accounts[1].user.username));
  await host.getByRole('button', { name: 'Start Session' }).click();
  touched = true;
  await until(async () => { const s = await observe(host); check(!s.error); return s.lobby && s.prepared && s.invited && s.ready === 1 && s.time < .1; });
}
try {
  check(!process.env.DEBUG && process.env.PREXU_QA_PLEX_AUTH && process.env.PREXU_QA_PLEX_GUEST_AUTH);
  applicationSha256 = createHash('sha256').update(await readFile(resolve(process.env.PREXU_JOURNEY_APP || 'src-tauri/target/debug/prexu'))).digest('hex');
  for (const token of [process.env.PREXU_QA_PLEX_AUTH, process.env.PREXU_QA_PLEX_GUEST_AUTH]) {
    const resources = (await request('https://plex.tv/api/v2/resources?includeHttps=1', token)).filter(r => r.provides.split(',').includes('server'));
    check(resources.length === 1 && resources[0].name === 'Prexu QA Test Server');
    const resource = resources[0]; let server, baseline;
    for (const c of resource.connections) {
      try {
        const u = new URL(c.uri); check(['http:', 'https:'].includes(u.protocol) && !u.username && !u.password);
        const items = {};
        for (const key of mediaKeys) {
          const d = await request(`${u.origin}/library/metadata/${key}`, resource.accessToken);
          const item = d.MediaContainer.Metadata?.[0];
          check(item?.type === 'episode' && item.grandparentRatingKey === '17' && item.grandparentTitle === 'Prexu QA Seasons' && item.ratingKey === key);
          items[key] = { offset: item.viewOffset || 0, duration: item.duration, watched: Boolean(item.viewCount) };
        }
        baseline = items;
        server = { uri: u.origin, token: resource.accessToken }; break;
      } catch { /* Only the QA resource's connections are eligible. */ }
    }
    check(server); accounts.push({ server, baseline, token, user: await request('https://plex.tv/api/v2/user', token) });
  }
  check(accounts[0].user.id !== accounts[1].user.id);
  if (process.env.PREXU_JOURNEY_REPORT) await writeFile(process.env.PREXU_JOURNEY_REPORT + '.baseline.json', JSON.stringify(accounts.map((a, client) => ({ client, episodes: a.baseline })), null, 2), { mode: 0o600 });
  stage = 'qa-service-idle';
  const sessions = await request(`${accounts[0].server.uri}/status/sessions`, accounts[0].server.token);
  check(!(sessions.MediaContainer.Metadata || []).some(i => i.Player?.state !== 'stopped'));
  const socket = socketServer(); await new Promise(ok => socket.listen(0, '127.0.0.1', ok));
  const port = socket.address().port; await new Promise(ok => socket.close(ok));
  const relayUrl = `ws://127.0.0.1:${port}/ws`;
  relay = spawn(resolve(process.env.PREXU_JOURNEY_RELAY || 'relay-server/target/debug/prexu-relay'), ['--host', '127.0.0.1', '--port', String(port), '--public-url', relayUrl], { env: { PATH: process.env.PATH, RUST_LOG: 'off' }, stdio: 'ignore' });
  relay.on('error', () => {});
  await until(async () => { try { return (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch { return false; } });
  stage = 'relay-production-auth';
  check(await rejectsInvalidCredential(relayUrl)); add(stage, 'PASS');
  accounts.forEach(a => clients.push(nativeClient(a.token, relayUrl)));
  vite = await createServer({ logLevel: 'silent', cacheDir, plugins: clients.map((client, i) => ({
    ...client.plugin, name: `native-lobby-${i}`,
    transformIndexHtml: () => active === i ? client.plugin.transformIndexHtml() : [],
  })), server: { host: '127.0.0.1', port: 1420, strictPort: true, open: false } });
  await vite.listen();
  stage = 'native-two-client-login';
  for (let i = 0; i < clients.length; i++) {
    active = i;
    await clients[i].start();
    add(`native-client-${i + 1}-login`, 'PASS');
    await clients[i].page.goto(`http://127.0.0.1:1420/item/${mediaKeys[0]}`);
    await until(() => clients[i].page.evaluate(async () => (await import('/src/services/watch-sync.ts')).watchSync.isConnected));
    add(`native-client-${i + 1}-relay`, 'PASS');
    check(await clients[i].page.evaluate(async expected => {
      const auth = await (await import('/src/services/storage/index.ts')).getAuth();
      const user = await (await import('/src/services/plex-api.ts')).getPlexUser(auth.authToken);
      const { watchSync } = await import('/src/services/watch-sync.ts');
      window.nativeTrace = []; window.nativeEofCount = 0;
      window.sessionHistory = []; window.liveHistory = [];
      for (const event of ['session_state', 'new_media', 'session_started']) watchSync.on(event, data => {
        window.sessionHistory.push({ event, at: Date.now(), key: data.media_rating_key,
          phase: data.phase, playing: data.playing, time: data.current_time,
          participants: data.participants?.map(p => ({ host: p.is_host, state: p.state })) });
      });
      const { probeLive } = await import('/src/services/probe-live.ts');
      let last = ''; let boundaryAt = 0; window.boundaryStop = false;
      setInterval(() => {
        const p = probeLive.player?.player;
        const key = window.sessionHistory.filter(e => e.key).at(-1)?.key;
        if (key === '29' && !boundaryAt) boundaryAt = Date.now();
        if (key && (!['27', '28', '29'].includes(key) || (boundaryAt && Date.now() - boundaryAt > 20000))) {
          if (!window.boundaryStop) { window.boundaryStop = true; void probeLive.player?.stop(); }
        }
        const row = { title: p?.title, subtitle: p?.subtitle, lobby: !!document.querySelector('.watch-lobby'),
          playing: p?.isPlaying, prepared: p?.isPrepared,
          labels: [...document.querySelectorAll('.watch-lobby-state')].map(e => e.textContent) };
        const value = JSON.stringify(row);
        if (value !== last) { window.liveHistory.push({ ...row, at: Date.now(), time: p?.currentTime }); last = value; }
      }, 25);
      const { listen } = await import('/node_modules/@tauri-apps/api/event.js');
      for (const name of ['time-pos', 'paused', 'buffering', 'eof', 'ready']) {
        await listen('player://' + name, e => {
          if (name === 'eof') window.nativeEofCount++;
          if (name === 'time-pos') window.nativeTime = e.payload;
          if (name === 'paused') window.nativePaused = e.payload;
          if (window.nativeTrace.length >= 800) window.nativeTrace.shift();
          window.nativeTrace.push({ event: name, value: e.payload, at: Date.now() });
        });
      }
      window.lobbyInviteEvents = 0;
      watchSync.on('invite_received', () => { window.lobbyInviteEvents++; });
      return String(user.id) === String(expected);
    }, accounts[i].user.id));
    add(`native-client-${i + 1}-identity`, 'PASS');
  }
  {
    const [host, guest] = clients.map(c => c.page);
    const waitPlayback = key => until(async () => {
      const a = await observe(host), b = await observe(guest);
      return a.ratingKey === key && b.ratingKey === key && a.playing && b.playing && !a.lobby && !b.lobby;
    });
    const transition = async (from, to, counts) => {
      await until(async () => {
        const pair = await Promise.all([observe(host), observe(guest)]);
        for (let i = 0; i < pair.length; i++) {
          if (process.env.PREXU_JOURNEY_SCREENSHOTS && pair[i].lobby && pair[i].ratingKey === to) await clients[i].screenshot(resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, `episode-${to}-client-${i}-lobby.png`));
        }
        return pair.every((s, i) => s.ratingKey === to && s.playing &&
          s.sessionHistory.some(e => e.key === to && e.phase === 'lobby') &&
          s.sessionHistory.some(e => e.key === to && e.phase === 'playback')) && pair[0].nativeEofCount > counts[0];
      });
      const pair = await Promise.all([observe(host), observe(guest)]);
      diagnostic ??= []; diagnostic.push({ transition: { from, to, beforeEof: counts, clients: pair } });
      check(pair.every(s => s.liveHistory.some(e => e.lobby && e.at >= s.sessionHistory.find(e => e.key === to && e.phase === 'lobby').at)));
    };
    const baselineFor = key => accounts[0].baseline[key];
    stage = 'episode-27-lobby-create'; operation = 'create-lobby'; await createLobby();
    await host.getByRole('button', { name: `Resend invite to ${accounts[1].user.username}` }).click();
    await guest.getByRole('button', { name: 'Join Session' }).waitFor();
    await guest.getByRole('button', { name: 'Join Session' }).click();
    stage = 'episode-27-all-ready-auto-start'; await waitPlayback('27');
    await screenshot(0, 'episode-27-host-playback'); await screenshot(1, 'episode-27-guest-playback'); add(stage, 'PASS');

    stage = 'paused-near-eof-does-not-advance'; operation = 'wait-real-near-eof';
    await until(async () => (await observe(host)).time >= baselineFor('27').duration / 1000 - 9);
    operation = 'pause-key-at-native-position';
    await clients[0].pressKey('space');
    await until(async () => (await Promise.all([observe(host), observe(guest)]))
      .every(s => !s.playing && s.nativePaused === true));
    // The UI toggles optimistically before the native pause command settles.
    // Establish a stopped native baseline, not a pre-command time-pos sample.
    let paused = await Promise.all([observe(host), observe(guest)]);
    await until(async () => {
      await sleep(400);
      const next = await Promise.all([observe(host), observe(guest)]);
      const settled = next.every((s, i) => !s.playing && s.nativePaused === true && Math.abs(s.time - paused[i].time) < .01);
      paused = next;
      return settled;
    }, 5000);
    const hold = { paused, still: [] };
    diagnostic ??= []; diagnostic.push(hold);
    check(paused.every(s => s.ratingKey === '27' && s.time >= baselineFor('27').duration / 1000 - 10 && s.time < baselineFor('27').duration / 1000));
    await sleep(10000);
    const still = await Promise.all([observe(host), observe(guest)]);
    hold.still = still;
    check(still.every((s, i) => s.ratingKey === '27' && !s.playing && s.nativePaused === true && s.nativeEofCount === paused[i].nativeEofCount && Math.abs(s.time - paused[i].time) < .1));
    await screenshot(0, 'episode-27-host-paused-near-eof'); await screenshot(1, 'episode-27-guest-paused-near-eof'); add(stage, 'PASS');
    await clients[0].pressKey('space');
    stage = 'episode-27-to-28-eof-reset-lobby'; operation = 'first-eof';
    await transition('27', '28', still.map(s => s.nativeEofCount)); add(stage, 'PASS');
    stage = 'episode-28-all-ready-auto-start'; await waitPlayback('28');
    await screenshot(0, 'episode-28-host-auto-playback'); await screenshot(1, 'episode-28-guest-auto-playback'); add(stage, 'PASS');
    const beforeSecond = await Promise.all([observe(host), observe(guest)]);
    stage = 'episode-28-to-29-second-eof-reset-lobby'; operation = 'second-eof';
    await transition('28', '29', beforeSecond.map(s => s.nativeEofCount)); add(stage, 'PASS');
    stage = 'episode-29-all-ready-auto-start'; await waitPlayback('29');
    await screenshot(0, 'episode-29-host-auto-playback'); await screenshot(1, 'episode-29-guest-auto-playback'); add(stage, 'PASS');
    stage = 'host-stop-both-clients';
    await clients[0].pressKey('Escape');
    await until(async () => (await Promise.all(clients.map(c => c.page.evaluate(async () => !(await import('/src/services/probe-live.ts')).probeLive.player)))).every(Boolean));
    await screenshot(0, 'host-stop'); await screenshot(1, 'guest-stop'); add(stage, 'PASS');
    // A fresh invited guest remains unready until joining through its real UI.
    // Stop returns to the originating item; create the next lobby there.
    stage = 'start-now-with-guest-unready'; operation = 'create-unready-lobby';
    await createLobby();
    await screenshot(0, 'host-guest-unready'); await screenshot(1, 'guest-unready');
    await host.getByRole('button', { name: 'Start now' }).click();
    await until(async () => { const s = await observe(host); return s.playing && !s.lobby; });
    check(!(await observe(guest)).playing);
    await screenshot(0, 'host-start-now'); await screenshot(1, 'guest-after-start-now'); add(stage, 'PASS');
    await clients[0].pressKey('Escape');
    await until(async () => !(await observe(host)).playing);
  }
} catch {
  add(stage, 'NOT_VERIFIED');
  diagnostic ??= [];
  for (let i = 0; i < clients.length; i++) {
    diagnostic.push({ client: i, startup: clients[i].diagnostics() });
    if (!clients[i].diagnostics().authenticated) {
      try { await screenshot(i, `startup-incomplete-${i}`); } catch { /* A process may have exited before its window opened. */ }
      continue;
    }
      try { diagnostic.push({ client: i, ...await observe(clients[i].page) }); await screenshot(i, `incomplete-${i}`); } catch { /* No raw errors or identities in reports. */ }
  }
}
finally {
  let clean = true;
  for (const client of clients) {
    try { if (client.diagnostics().authenticated) await client.page.evaluate(async () => { const p = (await import('/src/services/probe-live.ts')).probeLive.player; if (p) await p.stop(); }); } catch { /* Startup may not have reached the driver. */ }
    try { await client.close(); } catch { add("client-cleanup", "NOT_VERIFIED"); clean = false; }
  }
  if (touched) {
    for (let i = 0; i < accounts.length; i++) {
      try {
        const { server, baseline } = accounts[i];
        const sessions = await request(`${accounts[0].server.uri}/status/sessions`, accounts[0].server.token);
        check(!(sessions.MediaContainer.Metadata || []).some(s => s.Player?.state !== 'stopped' && !clients.some(c => c.clientIdentifier() === s.Player?.machineIdentifier)));
        const saved = baseline;
        for (const [key, original] of Object.entries(saved)) {
          // Plex ignores a zero-position timeline for clearing an existing
          // resume marker; unscrobble clears it, then restore watched state.
          if (original.offset === 0) {
            const cleared = await fetch(`${server.uri}/:/unscrobble?key=${key}&identifier=com.plexapp.plugins.library`, {
              headers: { 'X-Plex-Token': server.token }, redirect: 'error', signal: AbortSignal.timeout(15000),
            });
            check(cleared.ok);
          }
          const current = (await request(`${server.uri}/library/metadata/${key}`, server.token)).MediaContainer.Metadata[0];
          if (Boolean(current.viewCount) !== original.watched) {
            const action = original.watched ? 'scrobble' : 'unscrobble';
            const response = await fetch(`${server.uri}/:/${action}?key=${key}&identifier=com.plexapp.plugins.library`, {
              headers: { 'X-Plex-Token': server.token }, redirect: 'error', signal: AbortSignal.timeout(15000),
            });
            check(response.ok);
          }
          const q = new URLSearchParams({ ratingKey: key, key: `/library/metadata/${key}`, state: 'stopped', time: String(original.offset), duration: String(original.duration) });
          const r = await fetch(`${server.uri}/:/timeline?${q}`, { headers: { 'X-Plex-Token': server.token, 'X-Plex-Client-Identifier': clients[i].clientIdentifier() }, redirect: 'error', signal: AbortSignal.timeout(15000) });
          check(r.ok);
          const d = await request(`${server.uri}/library/metadata/${key}`, server.token), item = d.MediaContainer.Metadata[0];
          const comparison = { client: i, ratingKey: key, beforeOffset: original.offset, afterOffset: item.viewOffset || 0,
            beforeWatched: original.watched, afterWatched: Boolean(item.viewCount) };
          diagnostic ??= []; diagnostic.push({ restoration: comparison });
          check(comparison.afterOffset === comparison.beforeOffset && comparison.afterWatched === original.watched);
        }
      } catch { add(`restore-client-${i}`, "NOT_VERIFIED"); clean = false; }
    }
  }
  if (relay?.exitCode === null) { const ended = new Promise(ok => relay.once('close', ok)); relay.kill('SIGKILL'); await ended; }
  await vite?.close(); await rm(cacheDir, { recursive: true, force: true });
  add('cleanup-and-restore', clean ? 'PASS' : 'NOT_VERIFIED');
}
const report = { schema: 1, applicationSha256, operation, diagnostic, scope: `Two real native clients, UI creator/invite/join/start/stop, QA fixture Prexu QA Seasons: test 27-29, snapshot/restore all nine, production relay`, rows };
const output = JSON.stringify(report, null, 2) + '\n';
if (process.env.PREXU_JOURNEY_REPORT) await writeFile(process.env.PREXU_JOURNEY_REPORT, output, { mode: 0o600 });
process.stdout.write(output);
process.exitCode = rows.some(r => r.status !== 'PASS') ? 1 : 0;

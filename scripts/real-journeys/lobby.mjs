/** Two real native clients, QA-only identities/media, production relay and UI actions. */
import { verifyWatchWake } from './wake-lobby.mjs';
import { nativeClient, screenSize } from './native-client.mjs';
import { createServer } from 'vite';
import { createServer as socketServer } from 'node:net';
import { spawnRelay } from './relay-health.mjs';
import { writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const rows = [], accounts = [], clients = [];
const wakeMode = process.env.PREXU_JOURNEY_WATCH_WAKE === '1';
const wakeFacts = [];
const cacheDir = resolve(`.journey-cache/node_modules/.vite-${randomUUID()}`);
let diagnostic, operation = "setup";
let vite, relay, stage = 'prerequisites', active = 0, touched = false, applicationSha256;
// PREXU_JOURNEY_LOBBY_EFFECTS=full|reduced sets the in-app Visual effects
// level on both clients; screenshots are then prefixed <size>-<level>-.
const effectsLevel = process.env.PREXU_JOURNEY_LOBBY_EFFECTS || '';
if (effectsLevel && !['full', 'reduced'].includes(effectsLevel)) throw Error('PREXU_JOURNEY_LOBBY_EFFECTS');
const shotPrefix = effectsLevel ? `${screenSize()}-${effectsLevel}-` : '';
let creatorCaptured = false;
// PREXU_JOURNEY_RELAY_URL=wss://host/ws targets an already-deployed production
// relay instead of spawning a loopback one (deploy acceptance, BAD-746).
const deployedRelay = process.env.PREXU_JOURNEY_RELAY_URL || '';
if (deployedRelay && !/^wss:\/\/[^/@]+\/ws$/.test(deployedRelay)) throw Error('PREXU_JOURNEY_RELAY_URL');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const check = value => { if (!value) throw Error('assertion'); };
const add = (journey, status) => { rows.push({ journey, status }); process.stderr.write(`${journey}: ${status}\n`); };
async function until(fn, timeout = 60000) {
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
    return { lobby: !!document.querySelector('.watch-lobby'), prepared: !!p?.isPrepared,
      creatorOpen: !!document.querySelector('[aria-labelledby="session-creator-title"]'),
      friendCount: document.querySelectorAll('[role="checkbox"]').length,
      errorWords: ['timed out', 'not connected', 'failed', 'session not found'].filter(t => document.body.textContent.toLowerCase().includes(t)),
      playing: !!p?.isPlaying, time: p?.currentTime ?? 0, error: !!p?.playbackError, inviteEvents: window.lobbyInviteEvents || 0,
      invited: [...document.querySelectorAll('.watch-lobby-state')].some(e => e.textContent === 'Invited'),
      recoveryLabels: window.recoveryLabels || [],
      lobbyStates: window.lobbyStates || [],
      rosterHistory: window.rosterHistory || [],
      reconnectingText: document.body.textContent.includes("Reconnecting"),
      controlTrace: window.controlTrace || [],
      ready: [...document.querySelectorAll('.watch-lobby-state')].filter(e => e.textContent === 'Ready').length };
  });
}
// With PREXU_JOURNEY_LOBBY_EFFECTS, every capture must carry the chosen level's
// data-fx-* attributes and, in Reduced, no element may still blur (BAD-807).
const effectsFacts = [];
async function assertEffects(index, name) {
  const facts = await clients[index].page.evaluate(() => ({
    fx: ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on'),
    blurred: [...document.querySelectorAll('body *')].filter(el => { const cs = getComputedStyle(el); return (cs.backdropFilter || cs.webkitBackdropFilter || 'none') !== 'none'; })
      .map(el => `${el.tagName.toLowerCase()}.${typeof el.className === 'string' ? el.className.split(' ')[0] : ''}`).slice(0, 8),
  }));
  effectsFacts.push({ name, level: effectsLevel, ...facts });
  process.stderr.write(`effects ${shotPrefix}${name}: fx=${facts.fx} blurred=${facts.blurred.length}\n`);
  if (effectsLevel === 'reduced') check(facts.fx.every(v => v !== 'on') && facts.blurred.length === 0);
  else check(facts.fx.every(v => v === 'on'));
}
async function screenshot(index, name) {
  // DOM acknowledgment can precede WebKitGTK's next composited frame.
  await sleep(750);
  if (effectsLevel) await assertEffects(index, name);
  if (process.env.PREXU_JOURNEY_SCREENSHOTS) {
    await mkdir(process.env.PREXU_JOURNEY_SCREENSHOTS, { recursive: true });
    await clients[index].screenshot(resolve(process.env.PREXU_JOURNEY_SCREENSHOTS, `${shotPrefix}${name}.png`));
  }
}
async function createLobby() {
  const host = clients[0].page;
  await host.getByRole('button', { name: 'Watch Together' }).click();
  await until(() => host.evaluate(target => {
    const b = [...document.querySelectorAll('[role="checkbox"]')].find(e => e.textContent.includes(target));
    if (!b) return false; b.click(); return true;
  }, accounts[1].user.username));
  if (!creatorCaptured) {
    // Under software GL the first blurred (Full) frame of the scrim can take
    // over a second; give it time so the capture shows the dialog.
    creatorCaptured = true; await sleep(2500); await screenshot(0, 'host-session-creator');
  }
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
        const d = await request(`${u.origin}/library/metadata/2`, resource.accessToken);
        const item = d.MediaContainer.Metadata?.[0]; check(item?.title === 'Prexu QA Pattern');
        baseline = { offset: item.viewOffset || 0, duration: item.duration, watched: Boolean(item.viewCount) };
        server = { uri: u.origin, token: resource.accessToken }; break;
      } catch { /* Only the QA resource's connections are eligible. */ }
    }
    check(server); accounts.push({ server, baseline, token, user: await request('https://plex.tv/api/v2/user', token) });
  }
  check(accounts[0].user.id !== accounts[1].user.id);
  stage = 'qa-service-idle';
  const sessions = await request(`${accounts[0].server.uri}/status/sessions`, accounts[0].server.token);
  check(!(sessions.MediaContainer.Metadata || []).some(i => i.Player?.state !== 'stopped'));
  let relayUrl, port, relayProbe = null;
  if (deployedRelay) {
    // An already-running deployed relay: its stdout (session/connection
    // counts) is not observable, so those counts are reported as skipped.
    relayUrl = deployedRelay;
    stage = 'relay-deployed-health';
    const health = await fetch(new URL('/health', relayUrl.replace(/^ws/, 'http')), { redirect: 'error', signal: AbortSignal.timeout(15000) });
    check(health.ok); add(stage, 'PASS');
  } else {
    const socket = socketServer(); await new Promise(ok => socket.listen(0, '127.0.0.1', ok));
    port = socket.address().port; await new Promise(ok => socket.close(ok));
    relayUrl = `ws://127.0.0.1:${port}/ws`;
    ({ child: relay, probe: relayProbe } = spawnRelay(resolve(process.env.PREXU_JOURNEY_RELAY || 'relay-server/target/debug/prexu-relay'), ['--host', '127.0.0.1', '--port', String(port), '--public-url', relayUrl]));
    relay.on('error', () => {});
    await until(async () => { try { return await relayProbe(port) !== null; } catch { return false; } });
  }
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
    let inviteLink;
    if (i === 1 && process.env.PREXU_JOURNEY_WATCH_COLD_LINK === '1') {
      await createLobby();
      await clients[0].page.getByRole('button', { name: 'Copy invite link' }).click();
      await until(() => clients[0].page.evaluate(() => document.body.textContent.includes('Invite link copied.')));
      inviteLink = await clients[0].clipboardText();
      check(/^prexu:\/\/join\/[0-9A-F]{8}\?media=2$/.test(inviteLink));
    }
    await clients[i].start(inviteLink);
    if (!inviteLink) await clients[i].page.goto('http://127.0.0.1:1420/item/2');
    await until(() => clients[i].page.evaluate(async () => (await import('/src/services/watch-sync.ts')).watchSync.isConnected));
    check(await clients[i].page.evaluate(async expected => {
      const auth = await (await import('/src/services/storage/index.ts')).getAuth();
      const user = await (await import('/src/services/plex-api.ts')).getPlexUser(auth.authToken);
      const { watchSync } = await import('/src/services/watch-sync.ts');
      window.lobbyStates = [];
      new MutationObserver(() => {
        for (const node of document.querySelectorAll('.watch-lobby-state')) {
          if (!window.lobbyStates.includes(node.textContent)) window.lobbyStates.push(node.textContent);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
      window.lobbyInviteEvents = 0;
      watchSync.on('invite_received', () => { window.lobbyInviteEvents++; });
      return user.username === expected;
    }, accounts[i].user.username));
    if (effectsLevel) await clients[i].page.evaluate(async level => {
      (await import('/src/hooks/useVisualEffects.ts')).setEffectsLevel(level);
      return document.documentElement.getAttribute('data-fx-blur');
    }, effectsLevel);
  }
  if (process.env.PREXU_JOURNEY_WATCH_COLD_LINK === '1') {
    stage = 'linux-cold-deep-link-through-sign-in';
    await until(async () => (await observe(clients[0].page)).playing && (await observe(clients[1].page)).playing);
    await screenshot(1, 'guest-os-link-after-sign-in');
    add(stage, 'PASS');
    add('lobby-all-ready-auto-start', 'PASS');
  } else {
  if (relayProbe) { const counts = await relayProbe(port); check(counts?.sessions === 0 && counts?.connections === 2); }
  add(stage, 'PASS');
  const [host, guest] = clients.map(c => c.page);
  stage = 'lobby-stopped-no-show';
  operation = 'create-lobby'; await createLobby();
  operation = 'measure-stopped';
  const before = await observe(host); await sleep(3000); const after = await observe(host);
  check(!before.playing && !after.playing && Math.abs(after.time - before.time) < .1 && after.lobby);
  operation = 'capture-host-lobby'; await screenshot(0, 'host-lobby-no-show'); add(stage, 'PASS');
  if (wakeMode) for (const client of clients) check((await client.wakeState()).active === 0);
  stage = 'lobby-resend';
  await host.getByRole('button', { name: `Resend invite to ${accounts[1].user.username}` }).click();
  await guest.getByRole('button', { name: 'Join Session' }).waitFor();
  await screenshot(1, 'guest-invite-notification'); add(stage, 'PASS');
  if (process.env.PREXU_JOURNEY_WATCH_INVITES === '1') {
    stage = 'pending-invite-join';
    await guest.getByRole('button', { name: 'Later' }).click();
    await guest.evaluate(() => document.querySelector('summary')?.click());
    await screenshot(1, 'guest-pending-invites');
    await guest.getByRole('button', { name: 'Join Prexu QA Pattern' }).click();
  } else {
    await guest.getByRole('button', { name: 'Join Session' }).click();
  }
  stage = 'lobby-all-ready-auto-start';
  await until(async () => {
    const a = await observe(host), b = await observe(guest); check(!a.error && !b.error);
    return a.playing && b.playing && !a.lobby && !b.lobby && a.time > 1 && b.time > 1;
  });
  await screenshot(0, 'host-auto-playback'); await screenshot(1, 'guest-auto-playback');
  // Guest subtitles with the chrome shown must sit above the bar (prexu-yox2).
  await clients[1].revealControls(); await screenshot(1, 'guest-controls-shown');
  await clients[0].revealControls(); await screenshot(0, 'host-participant-overlay'); add(stage, 'PASS');
  if (wakeMode) {
    await verifyWatchWake({ clients, observe, until, check, screenshot, createLobby, facts: wakeFacts,
      setStage: value => { stage = value; operation = value; }, add });
  } else {
  if (process.env.PREXU_JOURNEY_LOBBY_QUALITY_PROMPT === '1') {
    // prexu-ktct: force the dropped-frame offer up with synthetic player://perf
    // samples (half the frames dropped) and require it to stack below the
    // participant avatars instead of covering them. Dismissed afterwards.
    stage = 'lobby-quality-prompt-stacked';
    const host = clients[0].page;
    const end = Date.now() + 45000;
    while (!(await host.evaluate(() => !!document.querySelector('[data-testid="quality-fallback-prompt"]')))) {
      check(Date.now() < end);
      await host.evaluate(async () => {
        const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
        await emit('player://perf', { frameDropCount: 0, decoderFrameDropCount: 0, voDelayedFrameCount: 0, droppedDelta: 12,
          delayedDelta: 0, intervalMs: 1000, hwdecCurrent: 'no', estimatedVfFps: 24, sustainedDrops: true });
      });
      await sleep(1000);
    }
    await clients[0].revealControls();
    // Pointer input reaches React asynchronously; wait for the avatar row
    // before measuring the stack on a newly revealed playback chrome.
    await until(() => host.evaluate(() => !!document.querySelector('.wt-participants')));
    const layout = await host.evaluate(() => {
      const box = el => { const r = el?.getBoundingClientRect(); return r && { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      return { avatars: box(document.querySelector('.wt-participants')), prompt: box(document.querySelector('[data-testid="quality-fallback-prompt"]')),
        width: innerWidth, height: innerHeight };
    });
    process.stderr.write(`quality-prompt layout ${JSON.stringify(layout)}\n`);
    const { avatars: a, prompt: q } = layout;
    check(a && q && q.top >= a.bottom && q.bottom <= layout.height && q.right <= layout.width && a.right <= layout.width);
    await screenshot(0, 'host-participant-overlay-quality-prompt');
    await host.getByRole('button', { name: 'Keep current quality' }).click();
    add(stage, 'PASS');
  }
  stage = 'lobby-participant-states';
  const states = (await observe(host)).lobbyStates;
  check(['Invited', 'Joined · buffering', 'Ready'].every(state => states.includes(state)));
  add(stage, 'PASS');
  if (process.env.PREXU_JOURNEY_WATCH_INVITES === '1') add('pending-invite-join', 'PASS');
  if (process.env.PREXU_JOURNEY_SHARED_CONTROL === '1') {
    const attributed = action => host.evaluate(({ username, action }) =>
      document.body.textContent.includes(`${username} ${action}`), { username: accounts[1].user.username, action });
    for (const page of [host, guest]) await page.evaluate(async () => {
      window.controlTrace = [];
      const { watchSync } = await import('/src/services/watch-sync.ts');
      for (const event of ['remote_pause', 'remote_play', 'remote_seek', 'session_state']) watchSync.on(event, data => {
        if (window.controlTrace.length < 30) window.controlTrace.push({ event, playing: data.playing, time: data.current_time });
      });
    });
    stage = 'guest-pause-attributed'; operation = 'guest-pause-click';
    await clients[1].revealControls();
    await guest.getByRole('button', { name: 'Pause' }).click();
    operation = 'guest-pause-observe';
    await until(async () => !(await observe(host)).playing && !(await observe(guest)).playing && await attributed('paused'), 10000);
    const paused = await observe(host); await sleep(1000);
    check(Math.abs((await observe(host)).time - paused.time) < .2);
    await screenshot(0, 'host-guest-pause'); add(stage, 'PASS');
    stage = 'guest-seek-attributed';
    await guest.getByRole('button', { name: 'Forward 30 seconds' }).click();
    await until(async () => (await observe(host)).time > paused.time + 25 && await attributed('sought to'));
    check(Math.abs((await observe(host)).time - (await observe(guest)).time) < 2);
    await screenshot(0, 'host-guest-seek'); add(stage, 'PASS');
    stage = 'guest-resume-attributed';
    await guest.getByRole('button', { name: 'Play' }).click();
    await until(async () => (await observe(host)).playing && (await observe(guest)).playing && await attributed('resumed playback'));
    await screenshot(0, 'host-guest-resume'); add(stage, 'PASS');
    stage = 'guest-item-controls-hidden';
    check(await guest.evaluate(() => ![...document.querySelectorAll('button')].some(b =>
      !b.disabled && ['Next episode', 'Previous episode', 'Next Episode'].includes(b.getAttribute('aria-label')))));
    await screenshot(1, 'guest-shared-controls'); add(stage, 'PASS');
  }
  if (process.env.PREXU_JOURNEY_WATCH_CONNECTIONS === '1') {
    const text = (page, label) => page.evaluate(label => document.body.textContent.includes(label), label);
    const drop = (page, delay) => page.evaluate(async delay => {
      const { watchSync } = await import('/src/services/watch-sync.ts');
      // Close a real socket and defer its first retry to exercise both grace
      // windows. The production authentication/rejoin path remains unchanged.
      watchSync.reconnectDelay = delay;
      watchSync.ws.close();
    }, delay);
    await guest.evaluate(() => {
      window.recoveryLabels = [];
      new MutationObserver(() => {
        for (const label of ['Re-syncing', 'Having trouble keeping up']) {
          if (document.body.textContent.includes(label) && !window.recoveryLabels.includes(label)) window.recoveryLabels.push(label);
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    stage = 'drift-viewer-only';
    for (let i = 0; i < 3; i++) {
      await until(async () => (await observe(host)).time > 10);
      operation = `drift-${i + 1}-inject`;
      const before = await observe(host);
      await guest.evaluate(async () => {
        window.recoveryLabels = [];
        const p = (await import('/src/services/probe-live.ts')).probeLive.player.player;
        p.seek(Math.max(0, p.currentTime - 8));
      });
      await until(async () => (await observe(host)).time - (await observe(guest)).time > 4);
      operation = `drift-${i + 1}-badge`;
      await until(() => guest.evaluate(label => window.recoveryLabels.includes(label), i === 2 ? 'Having trouble keeping up' : 'Re-syncing'));
      const after = await observe(host);
      check(after.time >= before.time && after.time - before.time < 6);
      await until(async () => Math.abs((await observe(host)).time - (await observe(guest)).time) < 2);
      if (i < 2) await until(async () => !await text(guest, 'Re-syncing'));
    }
    await clients[1].revealControls();
    await screenshot(1, 'guest-repeated-correction'); add(stage, 'PASS');
    stage = 'host-grace-return'; operation = 'host-drop-waiting';
    await drop(host, 8000);
    await clients[1].revealControls();
    await until(async () => await text(guest, 'Waiting for host...') && !(await observe(guest)).playing);
    await screenshot(1, 'guest-waiting-for-host'); operation = 'host-return-resume';
    await until(async () => (await observe(host)).playing && (await observe(guest)).playing);
    await until(async () => Math.abs((await observe(host)).time - (await observe(guest)).time) < 2);
    add(stage, 'PASS');
    stage = 'guest-grace-rejoin'; operation = 'guest-drop-label';
    await host.evaluate(async () => {
      window.rosterHistory = [];
      (await import('/src/services/watch-sync.ts')).watchSync.on('session_state', state => {
        if (window.rosterHistory.length < 12) window.rosterHistory.push(state.participants.map(p => ({ host: p.is_host, state: p.state })));
      });
    });
    await drop(guest, 20000);
    await clients[0].revealControls();
    await until(() => text(host, 'Reconnecting'));
    await screenshot(0, 'host-guest-reconnecting'); operation = 'guest-auto-rejoin';
    check((await observe(host)).playing);
    await until(async () => (await observe(guest)).playing && !await text(host, 'Reconnecting'));
    await until(async () => Math.abs((await observe(host)).time - (await observe(guest)).time) < 2);
    add(stage, 'PASS');
    stage = 'host-grace-expiry'; operation = 'host-timeout';
    await drop(host, 70000);
    await until(async () => await text(guest, 'Waiting for host...') && !(await observe(guest)).playing);
    await until(() => text(guest, 'Session ended - host left'), 75000);
    await screenshot(1, 'guest-host-left');
    check(!(await observe(guest)).playing); add(stage, 'PASS');
  } else if (process.env.PREXU_JOURNEY_WATCH_GUEST_EXPIRY === '1') {
    stage = 'guest-grace-expiry'; operation = 'guest-timeout';
    await host.evaluate(async () => {
      window.rosterHistory = [];
      (await import('/src/services/watch-sync.ts')).watchSync.on('session_state', state => {
        window.rosterHistory.push(state.participants.map(p => ({ host: p.is_host, state: p.state })));
      });
    });
    await guest.evaluate(async () => {
      const { watchSync } = await import('/src/services/watch-sync.ts');
      watchSync.reconnectDelay = 150000;
      watchSync.ws.close();
    });
    const droppedAt = Date.now();
    await until(() => host.evaluate(() => window.rosterHistory.some(ps => ps.some(p => !p.host && p.state === 'reconnecting'))));
    await screenshot(0, 'host-guest-grace'); await screenshot(1, 'guest-grace');
    await until(async () => {
      const state = await observe(host);
      check(state.playing && !state.error);
      // Keep the short QA movie away from EOF through the real transport UI;
      // wall-clock relay grace is never shortened or replaced.
      if (state.time > 60) {
        await clients[0].revealControls();
        await host.getByRole('button', { name: 'Rewind 30 seconds' }).click();
      }
      return state.rosterHistory.some(ps => ps.every(p => p.host));
    }, 140000);
    check(Date.now() - droppedAt >= 115000);
    await screenshot(0, 'host-guest-grace-expired'); add(stage, 'PASS');
    await clients[0].revealControls();
    await host.getByRole('button', { name: 'Stop' }).click();
  } else {
  stage = 'session-remove-guest';
  // The controls (and Manage session with them) auto-hide; reveal again
  // until the button takes the click.
  await until(async () => {
    await clients[0].revealControls();
    try { await host.evaluate(() => { const b = [...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'Manage session'); if (!b) throw Error('hidden'); b.click(); }); return true; } catch { return false; }
  }, 20000);
  await host.getByRole('button', { name: `Remove ${accounts[1].user.username}` }).waitFor();
  await screenshot(0, 'host-manage-session');
  await host.getByRole('button', { name: `Remove ${accounts[1].user.username}` }).click();
  await until(() => guest.evaluate(async () => !(await import('/src/services/probe-live.ts')).probeLive.player));
  await screenshot(0, 'host-removed-guest'); add(stage, 'PASS');
  await host.getByRole('button', { name: 'Cancel session' }).click();
  await until(() => guest.evaluate(async () => !(await import('/src/services/probe-live.ts')).probeLive.player));
  if (process.env.PREXU_JOURNEY_WATCH_INVITES === '1') {
    stage = 'pasted-invite-link-join'; operation = 'copy-host-link';
    await createLobby();
    await host.getByRole('button', { name: 'Copy invite link' }).click();
    await until(() => host.evaluate(() => document.body.textContent.includes('Invite link copied.')));
    const link = await clients[0].clipboardText();
    check(/^prexu:\/\/join\/[0-9A-F]{8}\?media=2$/.test(link));
    await screenshot(0, 'host-copied-link');
    await guest.getByRole('button', { name: 'Later' }).click();
    operation = 'paste-guest-link';
    await guest.evaluate(link => {
      const summary = [...document.querySelectorAll('summary')].find(e => e.textContent.includes('Watch Together'));
      if (!summary.parentElement.open) summary.click();
      const input = [...document.querySelectorAll('input')].find(e => e.parentElement.textContent.includes('Paste invite link'));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, link);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, link);
    await screenshot(1, 'guest-pasted-link');
    await guest.getByRole('button', { name: 'Join by link' }).click();
    await until(async () => (await observe(host)).playing && (await observe(guest)).playing);
    await screenshot(1, 'guest-link-playback'); add(stage, 'PASS');
    await clients[0].revealControls();
    await host.getByRole('button', { name: 'Stop' }).click();
    await until(() => guest.evaluate(async () => !(await import('/src/services/probe-live.ts')).probeLive.player));
  }
  stage = 'lobby-start-now-no-show';
  await createLobby();
  await host.getByRole('button', { name: 'Start now' }).click();
  await until(async () => { const s = await observe(host); return !s.lobby && s.playing && s.time > 1; });
  await screenshot(0, 'host-start-now'); add(stage, 'PASS');
  if (process.env.PREXU_JOURNEY_SHARED_CONTROL === '1') {
    stage = 'late-join-position-no-host-pause';
    await until(async () => (await observe(host)).time > 12);
    await guest.evaluate(() => {
      window.sawCatchUp = false;
      new MutationObserver(() => { if (document.body.textContent.includes('Catching up')) window.sawCatchUp = true; })
        .observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    const before = await observe(host);
    await host.evaluate(async () => {
      window.joinPausedHost = false;
      window.joinWatch = setInterval(async () => {
        const p = (await import('/src/services/probe-live.ts')).probeLive.player?.player;
        if (p && !p.isPlaying) window.joinPausedHost = true;
      }, 50);
    });
    await guest.getByRole('button', { name: 'Join Session' }).click();
    await until(async () => (await observe(guest)).playing && Math.abs((await observe(host)).time - (await observe(guest)).time) < 2);
    check((await observe(guest)).time >= before.time);
    check(await host.evaluate(() => { clearInterval(window.joinWatch); return !window.joinPausedHost; }));
    check(await guest.evaluate(() => window.sawCatchUp));
    await screenshot(1, 'guest-late-join'); add(stage, 'PASS');
  }

  await host.getByRole('button', { name: 'Stop' }).click();
  stage = 'lobby-cancel-invite';
  await createLobby();
  await guest.getByRole('button', { name: 'Join Session' }).waitFor();
  await host.getByRole('button', { name: `Cancel invite for ${accounts[1].user.username}` }).click();
  await guest.getByRole('button', { name: 'Join Session' }).waitFor({ state: 'detached' });
  await until(async () => { const s = await observe(host); return !s.lobby && s.playing; });
  add(stage, 'PASS');
  await clients[0].revealControls();
  await host.getByRole('button', { name: 'Stop' }).click();
  }
  }
  }
} catch {
  add(stage, 'NOT_VERIFIED');
  diagnostic = [];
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
    try { if (!wakeMode || !(await client.wakeState()).events.some(e => e.action === 'app-exit')) await client.page.evaluate(async () => { const p = (await import('/src/services/probe-live.ts')).probeLive.player; if (p) await p.stop(); }); } catch { /* Startup may not have reached the driver. */ }
    if (wakeMode) { try { wakeFacts.push({ stage: 'final-before-process-cleanup', client: clients.indexOf(client), ...await client.wakeState() }); } catch { /* Startup may not have created the portal. */ } }
    try { await client.close(); } catch { add("client-cleanup", "NOT_VERIFIED"); clean = false; }
  }
  if (touched) {
    for (let i = 0; i < accounts.length; i++) {
      try {
        const { server, baseline } = accounts[i];
        const sessions = await request(`${accounts[0].server.uri}/status/sessions`, accounts[0].server.token);
        check(!(sessions.MediaContainer.Metadata || []).some(s => s.Player?.state !== 'stopped' && !clients.some(c => c.clientIdentifier() === s.Player?.machineIdentifier)));
        // Plex ignores a zero-position timeline for clearing an existing
        // resume marker; unscrobble clears it, then restore watched state.
        if (baseline.offset === 0) {
          const cleared = await fetch(`${server.uri}/:/unscrobble?key=2&identifier=com.plexapp.plugins.library`, {
            headers: { 'X-Plex-Token': server.token }, redirect: 'error', signal: AbortSignal.timeout(15000),
          });
          check(cleared.ok);
        }
        const current = (await request(`${server.uri}/library/metadata/2`, server.token)).MediaContainer.Metadata[0];
        if (Boolean(current.viewCount) !== baseline.watched) {
          const action = baseline.watched ? 'scrobble' : 'unscrobble';
          const response = await fetch(`${server.uri}/:/${action}?key=2&identifier=com.plexapp.plugins.library`, {
            headers: { 'X-Plex-Token': server.token }, redirect: 'error', signal: AbortSignal.timeout(15000),
          });
          check(response.ok);
        }
        const q = new URLSearchParams({ ratingKey: '2', key: '/library/metadata/2', state: 'stopped', time: String(baseline.offset), duration: String(baseline.duration) });
        const r = i === 1 && !rows.some(row => row.journey === 'lobby-all-ready-auto-start') ? { ok: true } : await fetch(`${server.uri}/:/timeline?${q}`, { headers: { 'X-Plex-Token': server.token, 'X-Plex-Client-Identifier': clients[i].clientIdentifier() }, redirect: 'error', signal: AbortSignal.timeout(15000) });
        check(r.ok);
        const d = await request(`${server.uri}/library/metadata/2`, server.token), item = d.MediaContainer.Metadata[0];
        const comparison = { client: i, beforeOffset: baseline.offset, afterOffset: item.viewOffset || 0,
          beforeWatched: baseline.watched, afterWatched: Boolean(item.viewCount) };
        diagnostic ??= []; diagnostic.push({ restoration: comparison });
        check(comparison.afterOffset === comparison.beforeOffset && comparison.afterWatched === comparison.beforeWatched);
      } catch { add(`restore-client-${i}`, "NOT_VERIFIED"); clean = false; }
    }
  }
  if (relay?.exitCode === null) { const ended = new Promise(ok => relay.once('close', ok)); relay.kill('SIGKILL'); await ended; }
  await vite?.close(); await rm(cacheDir, { recursive: true, force: true });
  add('cleanup-and-restore', clean ? 'PASS' : 'NOT_VERIFIED');
}
const report = { schema: 1, applicationSha256, wake: wakeFacts, effects: effectsFacts, relay: deployedRelay ? 'deployed' : 'loopback', operation, diagnostic, scope: wakeMode ? 'Two real native clients, QA host/guest PIN sign-in, production relay, real UI Watch Together playback/pause/resume/seek/stop/EOF/exit with isolated idle+suspend portals' : 'Two real native clients, UI creator/invite/join/start/stop, QA fixture 2, production relay', rows };
const output = JSON.stringify(report, null, 2) + '\n';
if (process.env.PREXU_JOURNEY_REPORT) await writeFile(process.env.PREXU_JOURNEY_REPORT, output, { mode: 0o600 });
process.stdout.write(output);
process.exitCode = rows.some(r => r.status !== 'PASS') ? 1 : 0;

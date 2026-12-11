// Isolated release-app session for perf runs: private Xvfb, private HOME/XDG dirs,
// dbus-run-session, and an xdg-open shim that links the app's Plex PIN with the QA
// credential (PREXU_QA_PLEX_AUTH, never written to disk or printed).
// Pattern borrowed from scripts/real-journeys/native.mjs.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
const PIN_RE = /^[a-zA-Z0-9]{4,64}$/;

// Every process group a session starts is detached (its own group), so nothing kills it when node
// dies. Track them here and kill them on any way out: a throw during startup, a normal exit, or a
// signal (node's default SIGTERM/SIGINT handling skips the callers' `finally { s.stop() }`).
// A leaked Xvfb here once blocked a whole batch whose quiet gate waits for no Xvfb (BAD-677).
const liveGroups = new Set();
const killGroups = (sig, pids = liveGroups) => { for (const pid of pids) { try { process.kill(-pid, sig); } catch {} } };
process.on('exit', () => killGroups('SIGKILL'));
for (const [sig, n] of [['SIGTERM', 15], ['SIGINT', 2], ['SIGHUP', 1]]) {
  process.on(sig, () => { killGroups('SIGTERM'); setTimeout(() => process.exit(128 + n), 1000).unref(); });
}

export async function startSession({ app, size = '1600x1000', login = true } = {}) {
  const token = process.env.PREXU_QA_PLEX_AUTH;
  if (login && !token) throw new Error('PREXU_QA_PLEX_AUTH not set');
  const appPath = resolve(app || process.env.PERF_APP || 'src-tauri/target/release/prexu');
  const root = await mkdtemp(join(tmpdir(), 'prexu-perf-'));
  for (const d of ['bin', 'config', 'data', 'cache']) await mkdir(join(root, d), { recursive: true });
  const children = [];
  const cleanups = [];
  const spawnDet = (cmd, args, opts) => {
    const c = spawn(cmd, args, { detached: true, ...opts });
    children.push(c); if (c.pid) liveGroups.add(c.pid);
    c.once('exit', () => liveGroups.delete(c.pid));
    return c;
  };
  try { return await setup(); }
  catch (e) {
    for (const f of cleanups) { try { f(); } catch {} }
    killGroups('SIGTERM', children.map(c => c.pid)); await sleep(500); killGroups('SIGKILL', children.map(c => c.pid));
    if (!process.env.PERF_KEEP_ROOT) await rm(root, { recursive: true, force: true, maxRetries: 3 });
    throw e;
  }
  async function setup() {

  // Display: let Xvfb pick a free number.
  const dispFile = join(root, 'display');
  const fh = await open(dispFile, 'wx', 0o600);
  const xvfb = spawnDet('Xvfb', ['-displayfd', '3', '-screen', '0', `${size}x24`, '-nolisten', 'tcp', '-ac'],
    { stdio: ['ignore', 'ignore', 'ignore', fh.fd] });
  await fh.close();
  let num = '';
  // Up to 30 s: a cold CI runner under CPUQuota=200% has taken over 5 s (BAD-643).
  for (let i = 0; i < 300; i++) { num = (await readFile(dispFile, 'utf8')).trim(); if (/^\d+$/.test(num)) break; await sleep(100); }
  if (!/^\d+$/.test(num)) throw new Error('Xvfb did not report a display');
  const display = `:${num}`;

  // PIN-link bridge.
  let linked = false;
  const bridge = createServer(async (req, res) => {
    try {
      let body = ''; for await (const c of req) { body += c; if (body.length > 4096) throw new Error('size'); }
      const url = new URL(body);
      if (url.origin !== 'https://app.plex.tv' || url.pathname !== '/auth') throw new Error('origin');
      const code = new URLSearchParams(url.hash.slice(2)).get('code');
      if (!PIN_RE.test(code || '') || linked) throw new Error('pin');
      const r = await fetch('https://plex.tv/api/v2/pins/link', { method: 'PUT', signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json', 'X-Plex-Token': token, 'X-Plex-Client-Identifier': 'prexu-perf-harness',
          'X-Plex-Product': 'Plex Web', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code }) });
      if (!r.ok) throw new Error('plex-' + r.status);
      linked = true; res.end('ok');
    } catch (e) { res.statusCode = 400; res.end('failed'); }
  });
  cleanups.push(() => bridge.close());
  await new Promise(r => bridge.listen(0, '127.0.0.1', r));
  const port = bridge.address().port;
  await writeFile(join(root, 'bin/xdg-open'),
    `#!/usr/bin/python3\nimport sys, urllib.request\ntry:\n urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:${port}/', data=sys.argv[1].encode(), method='POST'), timeout=20).read()\nexcept Exception:\n sys.exit(1)\n`,
    { mode: 0o700 });

  const env = { PATH: `${root}/bin:${process.env.PATH}`, LANG: process.env.LANG || 'C.UTF-8', HOME: root,
    XDG_CONFIG_HOME: `${root}/config`, XDG_DATA_HOME: `${root}/data`, XDG_CACHE_HOME: `${root}/cache`, XDG_RUNTIME_DIR: root,
    DISPLAY: display, GDK_BACKEND: 'x11', LIBGL_ALWAYS_SOFTWARE: '1' };
  if (process.env.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH;
  const logFd = await open(join(root, 'app.log'), 'a');
  cleanups.push(() => { logFd.close().catch(() => {}); });
  let launcher = spawnDet('dbus-run-session', ['--', appPath], { env, stdio: ['ignore', logFd.fd, logFd.fd] });
  let t0 = Date.now();

  const x = (cmd, ...args) => spawnSync(cmd, args, { env: { PATH: process.env.PATH, DISPLAY: display }, encoding: 'utf8', timeout: 10000 });
  const windowId = async (timeout = 60000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const w = x('xdotool', 'search', '--onlyvisible', '--name', '^Prexu$').stdout.trim().split('\n').filter(Boolean).at(-1);
      if (w) return w;
      await sleep(250);
    }
    return null;
  };
  const s = {
    root, display, env, appPath, get launcher() { return launcher; }, get t0() { return t0; }, x,
    // Kill the app and start it again on the same profile (persisted sign-in) = a true cold start.
    async relaunch(whileStopped) {
      try { process.kill(-launcher.pid, 'SIGTERM'); } catch {}
      await sleep(2000);
      try { process.kill(-launcher.pid, 'SIGKILL'); } catch {}
      if (whileStopped) await whileStopped();
      await writeFile(join(root, 'app.log'), '');
      launcher = spawnDet('dbus-run-session', ['--', appPath], { env, stdio: ['ignore', logFd.fd, logFd.fd] });
      t0 = Date.now();
    }, windowId, get linked() { return linked; },
    appPid: () => { // the app process is the dbus-run-session child whose exe is the app
      const r = spawnSync('pgrep', ['-f', '-o', `^${appPath}$`], { encoding: 'utf8' }).stdout.trim().split('\n')[0];
      return r ? Number(r) : null;
    },
    shot: file => spawnSync('import', ['-display', display, '-window', 'root', file], { timeout: 15000 }).status === 0,
    async stop() {
      for (const c of children.reverse()) { try { process.kill(-c.pid, 'SIGTERM'); } catch {} }
      await sleep(1500);
      for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} }
      bridge.close(); try { await logFd.close(); } catch {}
      spawnSync('fusermount3', ['-u', `${root}/doc`], { stdio: 'ignore' });
      if (!process.env.PERF_KEEP_ROOT) await rm(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
  return s;
  }
}

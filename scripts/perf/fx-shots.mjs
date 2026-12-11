#!/usr/bin/env node
// Before/after screenshots of the release app at a given screen size and Visual effects level (BAD-677).
// Usage: PERF_APP=<binary> node scripts/perf/fx-shots.mjs --size 1920x1080 --fx full --out DIR
// Signs in with PREXU_QA_PLEX_AUTH (QA server), relaunches with the level stored, fills the screen with the
// window, then shoots Home (first hero slide), the TV Shows grid and the first show's detail page.
import { mkdirSync } from 'node:fs';
import { startSession, sleep } from './session.mjs';
import { setFxLevel } from './fx-level.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
const size = opt('size', '1920x1080'), fx = opt('fx', 'full'), out = opt('out', 'scripts/perf/results-fx');
const [W, H] = size.split('x').map(Number);
mkdirSync(out, { recursive: true });

const s = await startSession({ size });
let code = 0;
try {
  await s.windowId(); await sleep(2500);
  // Sign-in button sits at the window centre, 96 px below it (same spot as scenarios.mjs on a 1280x800 window).
  const fit = async () => { const w = await s.windowId(); s.x('xdotool', 'windowmove', w, '0', '0'); s.x('xdotool', 'windowsize', w, String(W), String(H)); await sleep(1500); };
  await fit();
  s.x('xdotool', 'mousemove', String(W / 2), String(H / 2 + 96), 'click', '1');
  for (let i = 0; i < 60 && !s.linked; i++) await sleep(500);
  if (!s.linked) throw new Error('PIN never linked');
  await sleep(8000);
  await s.relaunch(async () => { setFxLevel(s.root, fx); });
  await fit();
  await sleep(6000); // home settles; the first hero slide stays for 8 s after load
  s.shot(`${out}/home.png`);
  const click = async (x, y, ms) => { s.x('xdotool', 'mousemove', String(x), String(y), 'click', '1'); await sleep(ms); };
  await click(83, 392, 8000); s.shot(`${out}/tv-grid.png`);   // sidebar: TV Shows
  await click(340, 340, 6000); s.shot(`${out}/detail.png`);   // first show
} catch (e) { console.error(String(e?.message || e)); code = 1; }
finally { await s.stop(); }
process.exit(code);

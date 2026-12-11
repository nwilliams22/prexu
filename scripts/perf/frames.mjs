// Frame-time metric (BAD-799): records every screen update on a session's Xvfb display with
// xframes.c (X DAMAGE on the root window) and summarises the intervals between them.
//
//   const rec = await startFrames(display, workDir);  ...drive the app...  const stats = await rec.stop();
//   node scripts/perf/frames.mjs <timestamps.txt>     # summarise a saved recording
//
// An interval longer than GAP_MS is the screen sitting still, not a slow frame, so it splits the
// recording into bursts; frame times are the intervals inside bursts. There is no vsync under Xvfb, so
// these are delivered-update intervals of WebKit's (and mpv's) software rendering, not GPU frame times.
import { spawn, spawnSync } from 'node:child_process';
import { openSync, closeSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GAP_MS = 250; // same idle split as the app's choppiness monitor (stallMs)
const here = dirname(fileURLToPath(import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const pct = (sorted, p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null;
const r1 = v => v == null ? null : Math.round(v * 10) / 10;

/** Summarise monotonic-ms timestamps (one per screen update). */
export function summarise(ts, gapMs = GAP_MS) {
  const frames = [];
  let bursts = ts.length ? 1 : 0;
  for (let i = 1; i < ts.length; i++) {
    const d = ts[i] - ts[i - 1];
    if (d > gapMs) bursts++; else frames.push(d);
  }
  const sorted = [...frames].sort((a, b) => a - b);
  const activeMs = frames.reduce((a, b) => a + b, 0);
  const over = ms => frames.length ? r1((100 * frames.filter(d => d > ms).length) / frames.length) : null;
  return {
    updates: ts.length, bursts, frames: frames.length,
    spanS: ts.length > 1 ? r1((ts.at(-1) - ts[0]) / 1000) : 0,
    activeS: r1(activeMs / 1000),
    fpsActive: activeMs > 0 ? r1(frames.length / (activeMs / 1000)) : null,
    frameMs: { p50: r1(pct(sorted, 50)), p90: r1(pct(sorted, 90)), p95: r1(pct(sorted, 95)), p99: r1(pct(sorted, 99)), max: r1(sorted.at(-1) ?? null) },
    slowPct: { over16_7: over(1000 / 60), over33_3: over(1000 / 30), over50: over(50) },
    gapMs,
    note: 'X DAMAGE updates on the Xvfb root (software rendering, no vsync). Intervals > gapMs split bursts and are not frames.',
  };
}

/** Build xframes into workDir (once per session) and start recording on `display`. */
export async function startFrames(display, workDir) {
  const bin = join(workDir, 'xframes');
  const cc = spawnSync('cc', ['-O2', '-o', bin, join(here, 'xframes.c'), '-lX11', '-lXdamage', '-lXfixes'], { encoding: 'utf8' });
  if (cc.status !== 0) throw new Error('xframes build failed: ' + (cc.stderr || cc.error?.message));
  const outFile = join(workDir, 'frames.txt');
  const fd = openSync(outFile, 'w');
  const child = spawn(bin, [], { env: { DISPLAY: display }, stdio: ['ignore', fd, 'pipe'], detached: true });
  closeSync(fd);
  let err = ''; child.stderr.on('data', c => { err += c; });
  const exited = new Promise(r => child.once('exit', c => r(c)));
  await sleep(300);
  if (child.exitCode != null) throw new Error('xframes exited: ' + err.trim());
  return {
    pid: child.pid, file: outFile,
    async stop() {
      try { process.kill(child.pid, 'SIGTERM'); } catch {}
      await Promise.race([exited, sleep(2000)]);
      return summarise(readTimestamps(outFile));
    },
  };
}

export const readTimestamps = f => readFileSync(f, 'utf8').split('\n').filter(Boolean).map(Number).filter(Number.isFinite);

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(summarise(readTimestamps(process.argv[2])), null, 2));
}

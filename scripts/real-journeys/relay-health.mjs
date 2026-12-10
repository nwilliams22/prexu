import { spawn } from 'node:child_process';

// Public /health answers liveness only ("OK"). Session and connection counts
// come from the relay's own debug log line, which only this harness reads:
//   [relay:health] probe sessions=N connections=M
// Only the server module logs at debug; everything else stays off.
const PROBE = /\[relay:health\] probe sessions=(\d+) connections=(\d+)/;
const ANSI = /\x1b\[[0-9;]*m/g;

export function spawnRelay(bin, args) {
  // Explicit allowlist: never pass protected credentials to the subprocess environment.
  const env = { PATH: process.env.PATH, RUST_LOG: 'off,prexu_relay::server=debug', NO_COLOR: '1' };
  const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
  let seen = 0, last = null, partial = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const lines = (partial + chunk).split('\n'); partial = lines.pop();
    for (const line of lines) {
      const m = PROBE.exec(line.replace(ANSI, ''));
      if (m) { seen++; last = { sessions: Number(m[1]), connections: Number(m[2]) }; }
    }
  });
  // One /health request: the body must be exactly "OK", and the counts are the
  // probe line that request produced. Null when either is missing.
  async function probe(port) {
    const before = seen;
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok || await r.text() !== 'OK') return null;
    const deadline = Date.now() + 1000;
    while (seen === before && Date.now() < deadline) await new Promise(ok => setTimeout(ok, 10));
    return seen === before ? null : last;
  }
  return { child, probe };
}

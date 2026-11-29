/** Sequential service runs prevent one slice from invalidating another's state. */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { assess, startupRetryReason } from './full-contract.mjs';
const root = await mkdtemp(`${tmpdir()}/prexu-full-journeys-`);
const reports = {}, startupRetries = [];
try {
  for (const [slice, file, mode] of [['browser','run.mjs'], ['native','native.mjs'], ['relay','relay.mjs'], ['downloadQueue','native.mjs','DOWNLOAD_QUEUE'], ['downloadStorage','native.mjs','DOWNLOAD_STORAGE'], ['downloadMove','native.mjs','DOWNLOAD_MOVE'], ['downloadCleanup','native.mjs','DOWNLOAD_CLEANUP'], ['watchLobby','lobby.mjs'], ['watchInvites','lobby.mjs','WATCH_INVITES'], ['watchColdLink','lobby.mjs','WATCH_COLD_LINK'], ['watchControls','lobby.mjs','SHARED_CONTROL'], ['watchConnections','lobby.mjs','WATCH_CONNECTIONS'], ['watchGuestExpiry','lobby.mjs','WATCH_GUEST_EXPIRY'], ['watchEpisodes','episodes.mjs']]) {
    const path = `${root}/${slice}.json`;
    const env = { ...process.env, PREXU_JOURNEY_REPORT: path };
    for (const flag of ['OFFLINE_ONLY', 'QUEUE_ONLY', 'SEARCH_SELECTION', 'PAUSED_LOAD', 'DOWNLOAD_QUEUE', 'DOWNLOAD_STORAGE', 'DOWNLOAD_MOVE', 'DOWNLOAD_CLEANUP', 'WATCH_INVITES', 'WATCH_COLD_LINK', 'SHARED_CONTROL', 'WATCH_CONNECTIONS', 'WATCH_GUEST_EXPIRY', 'NEXT_EPISODE', 'CONTROLS_ONLY']) delete env[`PREXU_JOURNEY_${flag}`];
    if (mode) env[`PREXU_JOURNEY_${mode}`] = '1';
    const screenshots = env.PREXU_JOURNEY_SCREENSHOTS;
    for (let attempt = 1; attempt <= 2; attempt++) {
      await rm(path, { force: true });
      if (screenshots) env.PREXU_JOURNEY_SCREENSHOTS = `${screenshots}/${slice}/attempt-${attempt}`;
      const child = spawn(process.execPath, [`scripts/real-journeys/${file}`], { env, stdio: ['ignore','ignore','inherit'] });
      await new Promise(resolve => { child.once('error', resolve); child.once('close', resolve); });
      try { reports[slice] = JSON.parse(await readFile(path, 'utf8')); } catch { reports[slice] = { rows: [] }; }
      const reason = attempt === 1 ? startupRetryReason(slice, reports[slice]) : null;
      if (!reason) break;
      startupRetries.push({ slice, reason, report: reports[slice] });
      process.stderr.write(`${slice}: retrying isolated setup once (${reason}); first attempt retained in report\n`);
    }
  }
} finally { await rm(root, { recursive: true, force: true }); }
const report = { ...assess(reports), sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), startupRetries, reports };
const output = JSON.stringify(report, null, 2) + '\n';
if (process.env.PREXU_JOURNEY_REPORT) await writeFile(process.env.PREXU_JOURNEY_REPORT, output, { mode: 0o600 });
process.stdout.write(output);
process.exitCode = report.status === 'PASS' ? 0 : 1;

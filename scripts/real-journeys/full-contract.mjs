/** Required rows are explicit: omission, duplicate success or partial slices cannot pass. */
export const REQUIRED = {
  browser: ['qa-fixture', 'session-restore', 'browse-search-detail', 'settings-persistence', 'cleanup'],
  native: ['native-login', 'native-session-restore', 'native-play-advance', 'native-play-pause', 'native-early-stop-watch-state', 'native-resume', 'native-resume-completion', 'native-download', 'native-queue-start', 'native-queue-eof', 'native-queue-postplay', 'native-offline', 'native-offline-missing-file', 'native-driver', 'service-state-restored', 'cleanup'],
  downloadQueue: ['native-login', 'download-queue-paused', 'download-queue-reordered', 'download-queue-restart', 'download-queue-range-resume', 'download-queue-resume-item', 'download-queue-resume-all', 'download-queue-complete', 'download-grouping', 'download-artwork-evicted', 'download-queue-delete', 'download-queue-settings', 'native-driver', 'service-state-restored', 'cleanup'],
  downloadStorage: ['native-login', 'download-storage-summary', 'download-storage-warning-cancel', 'native-driver', 'cleanup'],
  downloadMove: ['native-login', 'native-download', 'download-move-confirm', 'download-move-complete', 'download-move-open-folder', 'download-move-playback', 'download-move-folders-cleaned', 'native-driver', 'cleanup'],
  downloadCleanup: ['native-login', 'download-movie-grouping', 'cleanup-download-on', 'cleanup-playback-on', 'cleanup-current-session-on', 'cleanup-enabled-relaunch', 'cleanup-download-off', 'cleanup-playback-off', 'cleanup-current-session-off', 'cleanup-disabled-relaunch', 'native-driver', 'service-state-restored', 'cleanup'],
  watchLobby: ['relay-production-auth', 'native-two-client-login', 'lobby-stopped-no-show', 'lobby-participant-states', 'lobby-resend', 'lobby-all-ready-auto-start', 'session-remove-guest', 'lobby-start-now-no-show', 'lobby-cancel-invite', 'cleanup-and-restore'],
  watchInvites: ['relay-production-auth', 'native-two-client-login', 'pending-invite-join', 'pasted-invite-link-join', 'cleanup-and-restore'],
  watchColdLink: ['relay-production-auth', 'linux-cold-deep-link-through-sign-in', 'lobby-all-ready-auto-start', 'cleanup-and-restore'],
  watchControls: ['relay-production-auth', 'native-two-client-login', 'guest-pause-attributed', 'guest-seek-attributed', 'guest-resume-attributed', 'guest-item-controls-hidden', 'late-join-position-no-host-pause', 'cleanup-and-restore'],
  watchConnections: ['relay-production-auth', 'native-two-client-login', 'drift-viewer-only', 'host-grace-return', 'guest-grace-rejoin', 'host-grace-expiry', 'cleanup-and-restore'],
  watchGuestExpiry: ['relay-production-auth', 'native-two-client-login', 'guest-grace-expiry', 'cleanup-and-restore'],
  watchEpisodes: ['relay-production-auth', 'native-client-1-login', 'native-client-2-login', 'native-client-1-relay', 'native-client-2-relay', 'native-client-1-identity', 'native-client-2-identity', 'episode-27-all-ready-auto-start', 'paused-near-eof-does-not-advance', 'episode-27-to-28-eof-reset-lobby', 'episode-28-all-ready-auto-start', 'episode-28-to-29-second-eof-reset-lobby', 'episode-29-all-ready-auto-start', 'host-stop-both-clients', 'start-now-with-guest-unready', 'cleanup-and-restore'],
  relay: ['relay-guest-login', 'relay-production-auth', 'relay-identities', 'relay-auth', 'relay-invite', 'relay-join', 'relay-leave', 'relay-disconnect', 'relay-reconnect', 'relay-network-failure', 'relay-service-state-restored', 'cleanup'],
};
const delegated = new Set(['login', 'play-resume-watch-state', 'queue-postplay', 'downloads-offline', 'two-client-relay']);
export function assess(reports) {
  const rows = [];
  for (const [slice, required] of Object.entries(REQUIRED)) {
    const source = reports[slice]?.rows || [];
    for (const journey of required) {
      const matches = source.filter(r => r.journey === journey);
      rows.push({ slice, journey, status: matches.length === 1 && matches[0].status === 'PASS' ? 'PASS' : matches.length === 0 ? 'NOT_RUN' : 'FAIL' });
    }
    // Ignore only known cross-slice placeholders. Unknown failures always fail.
    for (const row of source) if (!required.includes(row.journey) && !(delegated.has(row.journey) && ['NOT_RUN', 'SKIP', 'UNSUPPORTED'].includes(row.status)) && row.status !== 'PASS') rows.push({ slice, journey: 'unexpected-failure', status: 'FAIL' });
  }
  return { schema: 1, scope: 'full required real-service journey gate', status: rows.every(r => r.status === 'PASS') ? 'PASS' : 'FAIL', rows };
}

/** Retry setup once, never a scenario assertion, auth rejection, or dirty cleanup. */
export function startupRetryReason(slice, report) {
  const rows = report?.rows || [];
  const exactlyPass = name => rows.filter(r => r.journey === name).length === 1 && rows.find(r => r.journey === name).status === 'PASS';
  const failures = rows.filter(r => r.status !== 'PASS');
  if (failures.length !== 1) return null;
  const failure = failures[0];
  const nativeSlices = ['native', 'downloadQueue', 'downloadStorage', 'downloadMove', 'downloadCleanup'];
  if (nativeSlices.includes(slice) && /^bridge-service-5[0-9]{2}$/.test(failure.journey) && failure.status === 'FAIL' &&
      exactlyPass('cleanup') && exactlyPass('service-state-restored') &&
      rows.every(r => r === failure || ['download-login-button', 'cleanup', 'service-state-restored'].includes(r.journey))) return 'plex-pin-link-5xx-before-login';
  // Cold-link sign-in is itself the scenario, so it must not be retried here.
  const watchSlices = ['watchLobby', 'watchInvites', 'watchControls', 'watchConnections', 'watchGuestExpiry', 'watchEpisodes'];
  const setupRows = ['relay-production-auth', 'native-two-client-login', 'cleanup-and-restore',
    ...[1, 2].flatMap(i => [`native-client-${i}-login`, `native-client-${i}-relay`, `native-client-${i}-identity`])];
  if (watchSlices.includes(slice) && report.operation === 'setup' &&
      failure.journey === 'native-two-client-login' && failure.status === 'NOT_VERIFIED' &&
      exactlyPass('relay-production-auth') && exactlyPass('cleanup-and-restore') &&
      rows.every(r => setupRows.includes(r.journey)) &&
      report.diagnostic?.some(d => d.startup?.authenticated === false) &&
      report.diagnostic.every(d => !d.startup || !(d.startup.linkStatus >= 400 && d.startup.linkStatus < 500))) return 'native-client-startup-before-scenario';
  return null;
}

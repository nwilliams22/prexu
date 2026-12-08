/** The shell handoff accepts only a Plex auth PIN, never an arbitrary URL. */
export function pinCode(value) {
  const url = new URL(value);
  if (url.origin !== 'https://app.plex.tv' || url.pathname !== '/auth' ||
      url.username || url.password || url.search || !url.hash.startsWith('#?')) throw new Error('origin');
  const codes = new URLSearchParams(url.hash.slice(2)).getAll('code');
  if (codes.length !== 1 || !/^[a-zA-Z0-9]{4,64}$/.test(codes[0])) throw new Error('pin');
  return codes[0];
}

export const JOURNEYS = ['mixed-session', 'home-top', 'home-continue-menu', 'home-rows', 'home-library', 'home-poster-size', 'home-collections', 'home-playlists', 'home-history', 'shell-signin', 'shell-home', 'shell-rail-expanded', 'shell-account-menu', 'shell-activity-panel', 'shell-empty-state', 'shell-error-state', 'shell-keyboard', 'shell-library', 'shell-signout', 'shell-signin-copy', 'shell-signin-cancel', 'shell-section-menu', 'shell-update-badge', 'shell-downloads-badge', 'shell-offline-banner', 'shell-offline-recovered', 'effects-first-guess', 'effects-auto-switched', 'effects-notice-once', 'effects-persisted-after-restart', 'effects-full-screens', 'effects-reduced-screens', 'effects-manual-not-overridden', 'controls-hide-after-mouse-speed', 'controls-hide-after-keyboard-speed', 'controls-hide-after-blur', 'native-season-cast-single-skip-on', 'native-season-cast-back', 'native-season-cast-anthology', 'native-season-cast-single-skip-off', 'native-actor-plex-person', 'native-actor-on-server', 'native-watch-together-not-set-up', 'native-watch-together-relay-up', 'native-library-back-anchor', 'native-library-fresh-top', 'native-library-deep-fill', 'native-grid-memory', 'native-home-recent-tv', 'download-movie-grouping', 'cleanup-download', 'cleanup-settings', 'cleanup-playback', 'cleanup-current-session-kept', 'cleanup-download-on', 'cleanup-download-off', 'cleanup-playback-on', 'cleanup-playback-off', 'cleanup-current-session-on', 'cleanup-current-session-off', 'cleanup-enabled-relaunch', 'cleanup-disabled-relaunch', 'download-queue-restart', 'download-grouping', 'native-search-selection', 'download-queue-resume-item', 'download-queue-resume-all', 'download-move-confirm', 'download-move-complete', 'download-move-playback', 'download-storage-summary', 'download-storage-warning-cancel', 'native-paused-prepare', 'native-perf-playing', 'native-perf-paused', 'native-perf-resumed', 'native-perf-hidden', 'starvation-offer', 'starvation-switch', 'starvation-h264-clean', 'starvation-restore', 'native-prepared-explicit-start', 'native-solo-autoplay', 'download-queue-first-paused', 'download-queue-search', 'download-queue-second-detail', 'download-card-match', 'download-card-visible', 'download-card-image', 'download-login-button', 'download-login-token', 'download-login-server', 'download-queue-paused', 'download-queue-reordered', 'download-queue-complete', 'download-queue-delete', 'download-queue-settings', 'native-login', 'native-session-restore',
  'native-play-advance', 'native-play-pause', 'native-early-stop-watch-state',
  'native-resume', 'native-resume-completion', 'native-queue-start', 'native-queue-eof', 'native-queue-postplay', 'native-download', 'native-offline', 'native-offline-missing-file', 'native-driver'];
export function validEvent(event) {
  return event && Object.keys(event).length === 2 && JOURNEYS.includes(event.journey) &&
    (['PASS', 'FAIL'].includes(event.status) ||
      (event.journey === 'native-resume' && event.status === 'UNSUPPORTED'));
}

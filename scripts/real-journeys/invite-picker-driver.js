/**
 * Watch Together invite picker (prexu-9a2z), in the real Tauri webview as the
 * QA host. The picker must list the QA guest, who is the host's accepted Plex
 * friend, from community.plex.tv `allFriendsV2` (plus Plex Home members) —
 * the same set the relay admits an invite for — and the app must never call
 * plex.tv `/api/v2/friends`, which answers 410 Gone. Nothing is mocked.
 *
 * The harness resolves the guest's username from PREXU_QA_PLEX_GUEST_AUTH and
 * injects it; the driver reports plex.tv request paths (no query strings) from
 * Resource Timing so the evidence shows which endpoints were called.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const guest = __INVITE_GUEST__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error('deadline');
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function shot(name) {
  const response = await fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
  if (!response.ok) throw new Error('screenshot');
}
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
const mainText = () => document.querySelector('main')?.textContent ?? '';
const buttons = () => [...document.querySelectorAll('button,[role="button"],[role="menuitem"]')];
/** plex.tv requests made so far, as `host + path` (query strings dropped). */
function plexRequests() {
  return performance.getEntriesByType('resource')
    .map(e => { try { const u = new URL(e.name); return { host: u.host, path: u.pathname, type: e.initiatorType }; } catch { return null; } })
    .filter(r => r && /(^|\.)plex\.tv$/.test(r.host))
    .map(r => `${r.host}${r.path} (${r.type})`);
}

let step = '';
async function run() {
  let stage = 'native-login';
  performance.setResourceTimingBufferSize(10000);
  try {
    // The picker loads friends whether or not a relay answers.
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await until(() => buttons().some(b => b.textContent.includes('Sign in with Plex')));
    buttons().find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = buttons().find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    const resized = await fetch(`${endpoint}/resize`, { method: 'POST' });
    if (!resized.ok) throw new Error('resize');
    await sleep(2000);

    stage = 'native-invite-picker';
    step = 'library';
    go('/library/1');
    let card;
    // A visible poster card on the loaded library page (hidden earlier pages can carry the same titles).
    await until(() => /\d+ movies/.test(mainText()) && (card = [...document.querySelectorAll('main [role="button"], main button')]
      .find(el => el.offsetParent !== null && el.getBoundingClientRect().width > 0 && el.textContent.includes('Prexu QA Pattern'))));
    step = 'context-menu';
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    await until(() => buttons().some(b => b.textContent.includes('Watch Together')), 10000);
    step = 'open-picker';
    buttons().find(b => b.textContent.includes('Watch Together')).click();
    await until(() => document.getElementById('session-creator-title'), 10000);
    step = 'friends';
    const listed = () => [...document.querySelectorAll('.wt-friend')].map(el => el.textContent.trim());
    await until(() => !document.querySelector('.wt-friends')?.textContent.includes('Loading friends'), 30000);
    const names = listed();
    const requests = plexRequests();
    const error = document.querySelector('.wt-error, [role="alert"]')?.textContent ?? '';
    await fetch(`${endpoint}/invite`, { method: 'POST', body: JSON.stringify({ guest, listed: names, error, plexRequests: requests }) });
    if (!names.some(n => n.toLowerCase().includes(guest.toLowerCase()))) throw new Error('guest-not-listed');
    if (requests.some(r => r.includes('/api/v2/friends'))) throw new Error('v2-friends-called');
    if (!requests.some(r => r.startsWith('community.plex.tv/api'))) throw new Error('community-not-called');
    await sleep(3000); // let avatars paint
    await shot('invite-picker');
    await emit(stage);
    await emit('native-driver');
  } catch (error) {
    console.error('[journey:invite]', stage, error?.message);
    try {
      await fetch(`${endpoint}/invite`, { method: 'POST', body: JSON.stringify({
        failed: `${stage}: ${error?.message}`, step,
        controls: buttons().map(b => b.textContent.trim()).filter(Boolean).slice(0, 60),
        dialog: Boolean(document.getElementById('session-creator-title')),
        friendsText: document.querySelector('.wt-friends')?.textContent.slice(0, 300) ?? null,
      }) });
    } catch { /* best effort */ }
    try { await shot('failure'); } catch { /* best effort */ }
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();

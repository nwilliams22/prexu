/**
 * App shell rows not covered by shell-driver.js, in the real Tauri webview
 * against the QA server (BAD-699, for BAD-662). Window size comes from
 * PREXU_JOURNEY_EFFECTS_SIZE.
 *
 *   - SI-02/03: the first sign-in attempt's PIN is held by the runner (the
 *     browser "opened", nobody signs in). A real click copies the link (the
 *     runner compares the X clipboard with the held URL), a real click on
 *     Cancel returns to the sign-in button, and no token is stored.
 *   - SH-09: a real right-click (X button 3) on a rail library entry opens
 *     the section menu; a real Escape closes it.
 *   - SH-19: with PREXU_JOURNEY_EXPECT_UPDATE=1 (a binary built with an older
 *     version), the rail update badge from the real release feed.
 *   - SH-05: the selected server's address is the runner's throttled proxy in
 *     front of the QA server; a real click on "Download for offline" for a QA
 *     Seasons episode puts the count badge on the rail Downloads entry.
 *   - ER-01: the runner closes that proxy mid-download. The offline banner
 *     must appear on its own; the time and route are recorded, and recovery
 *     (discovery re-resolving the QA server's real address) is recorded too.
 */
import { getAuth, getServer, saveServer, getDownloadItems } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const fixtures = __QUEUE_FIXTURES__;
const queueProxy = __QUEUE_PROXY__;
const expectUpdate = __EXPECT_UPDATE__;
const PHASE = 'shell-extra-phase';
const REPORT = 'shell-extra-report';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label} path=${location.pathname}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body = '') {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
  return response;
}
const shot = name => post('screenshot', `shell-${size}-${name}`);
const key = async k => { await post('input', JSON.stringify({ action: 'key', key: k, x: 0, y: 0 })); await sleep(250); };
const pointer = async (action, el) => {
  const r = el.getBoundingClientRect();
  await post('input', JSON.stringify({ action, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }));
  await sleep(400);
};
const click = el => pointer('click', el);
const rail = () => document.querySelector('nav.rail[aria-label="Main navigation"]');
const button = text => [...document.querySelectorAll('button')].find(b => !b.disabled && (b.textContent.trim() === text || b.getAttribute('aria-label') === text || b.title === text));
const banner = () => [...document.querySelectorAll('[role="status"]')].find(el => el.textContent.includes('your Plex server is unavailable'));
let stage = 'shell-signin-copy';
const report = { size, checks: {}, ...JSON.parse(localStorage.getItem(REPORT) || '{}') };
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name}`);
}
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

async function signedOutPhase() {
  stage = 'shell-signin-copy';
  await until(() => button('Sign in with Plex'), 60000, 'signin');
  await sleep(1500);
  await click(button('Sign in with Plex'));
  await until(() => button('Copy sign-in link'), 30000, 'copy-button');
  await click(button('Copy sign-in link'));
  await until(() => [...document.querySelectorAll('[role="status"]')].some(el => el.textContent.includes('Sign-in link copied.')), 10000, 'copied-status');
  const clip = await (await post('clipboard')).json();
  report.signinCopy = { status: 'Sign-in link copied.', clipboardMatchesPinUrl: clip.matches, clipboardLength: clip.length };
  check('clipboard-is-pin-url', clip.matches === true, report.signinCopy);
  await shot('signin-copied');
  await emit(stage);

  stage = 'shell-signin-cancel';
  await click(button('Cancel'));
  await until(() => button('Sign in with Plex'), 5000, 'cancelled');
  // The abandoned attempt must not keep polling into a session.
  await sleep(4000);
  report.signinCancel = { backToIdle: Boolean(button('Sign in with Plex')), copyButtonGone: !button('Copy sign-in link'), stored: Boolean((await getAuth())?.authToken) };
  check('cancel-idle', report.signinCancel.backToIdle && report.signinCancel.copyButtonGone && !report.signinCancel.stored, report.signinCancel);
  await shot('signin-cancelled');
  await emit(stage);

  // Second attempt: the runner links this PIN with the QA account.
  stage = 'native-login';
  await click(button('Sign in with Plex'));
  await until(async () => Boolean((await getAuth())?.authToken), 120000, 'token');
  await until(async () => {
    const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
    if (server) server.click();
    return (await getServer())?.name === 'Prexu QA Test Server';
  });
  await emit(stage);
  await post('resize');
  await sleep(2000);

  go('/settings/appearance');
  await until(() => document.querySelector('input[type="radio"][value="dark"]'), 30000, 'theme-radio');
  await click(document.querySelector('input[type="radio"][value="dark"]'));
  await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');
  setEffectsLevel('full');

  stage = 'shell-section-menu';
  go('/');
  await until(() => rail()?.querySelector('[data-section-key]'), 60000, 'rail-sections');
  await sleep(3000);
  const entry = rail().querySelector('[data-section-key]');
  await pointer('rightclick', entry);
  await until(() => document.querySelector('[role="menu"]'), 5000, 'section-menu');
  const menu = document.querySelector('[role="menu"]');
  const mr = menu.getBoundingClientRect();
  report.sectionMenu = {
    entry: entry.getAttribute('aria-label'),
    items: [...menu.querySelectorAll('[role="menuitem"]')].map(i => i.textContent.trim()),
    rect: { left: Math.round(mr.left), top: Math.round(mr.top), right: Math.round(mr.right), bottom: Math.round(mr.bottom) },
    window: { w: innerWidth, h: innerHeight },
  };
  check('section-menu-items', ['Scan Library Files', 'Refresh All Metadata', 'Empty Trash'].every(i => report.sectionMenu.items.includes(i)), report.sectionMenu.items);
  check('section-menu-on-screen', mr.left >= 0 && mr.top >= 0 && mr.right <= innerWidth && mr.bottom <= innerHeight, report.sectionMenu.rect);
  await shot('section-menu');
  await key('Escape');
  check('section-menu-escape', !document.querySelector('[role="menu"]'));
  await emit(stage);

  // The updater checks 3 s after launch against the real release feed.
  const update = () => rail()?.querySelector('[aria-label^="Update available"]');
  await until(update, expectUpdate ? 60000 : 8000).catch(() => {});
  report.update = { expected: expectUpdate, label: update()?.getAttribute('aria-label') ?? null };
  if (expectUpdate) {
    stage = 'shell-update-badge';
    check('update-badge', Boolean(update()), report.update);
    await shot('update-badge');
    await emit(stage);
  }

  // Route the selected server through the runner's proxy, then reload so
  // every consumer (auth reachability loop, downloads) uses it.
  await saveServer({ ...await getServer(), uri: queueProxy });
  localStorage.setItem(REPORT, JSON.stringify(report));
  localStorage.setItem(PHASE, 'proxy');
  location.assign(`/item/${fixtures[0].key}`);
}

async function proxyPhase() {
  stage = 'shell-downloads-badge';
  await until(() => rail(), 60000, 'rail');
  await post('resize');
  check('proxy-selected', (await getServer())?.uri === queueProxy);
  await until(() => location.pathname === `/item/${fixtures[0].key}` && button('Download for offline'), 60000, 'download-button');
  await click(button('Download for offline'));
  await until(async () => (await getDownloadItems()).some(d => d.ratingKey === fixtures[0].key && ['downloading', 'queued'].includes(d.status)), 30000, 'downloading');
  const downloadsEntry = () => [...rail().querySelectorAll('a, button')].find(el => el.getAttribute('aria-label') === 'Downloads');
  await until(() => downloadsEntry()?.querySelector('.rail-badge'), 10000, 'badge');
  report.downloadsBadge = { text: downloadsEntry().querySelector('.rail-badge').textContent, items: (await getDownloadItems()).map(d => ({ status: d.status, bytes: d.bytesDownloaded, size: d.fileSize })) };
  check('badge-count', report.downloadsBadge.text === '1', report.downloadsBadge);
  await shot('downloads-badge');
  check('still-downloading', (await getDownloadItems()).some(d => d.ratingKey === fixtures[0].key && d.status === 'downloading'));
  await emit(stage);

  // ER-01: stop reaching the server mid-session (and mid-download).
  stage = 'shell-offline-banner';
  const timeline = [];
  let started = 0;
  let seen = false;
  // Read the banner inside the observer: it may be gone by the next poll.
  const observer = new MutationObserver(() => {
    const el = banner();
    if (Boolean(el) === seen) return;
    seen = Boolean(el);
    timeline.push({ atMs: Date.now() - started, banner: seen, path: location.pathname, ...(el ? { text: el.textContent.trim(), changeServer: Boolean([...el.querySelectorAll('button')].find(b => b.textContent.trim() === 'Change Server')) } : {}) });
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  // The runner starts a screen recording, then closes the proxy.
  await post('cut');
  started = Date.now() - 500;
  try {
    // The reachability loop runs every 15 s; two probes must fail first.
    await until(() => timeline.some(t => t.banner), 90000, 'offline-banner');
    const shown = timeline.find(t => t.banner);
    report.offline = { bannerAfterCutMs: shown.atMs, text: shown.text, changeServer: shown.changeServer, path: shown.path };
    check('offline-banner', shown.changeServer && /^Offline — your Plex server is unavailable/.test(shown.text || ''), report.offline);
    await emit(stage);

    // Discovery can still reach the QA server by its real address, so the app
    // is expected to re-resolve and clear the banner on its own.
    stage = 'shell-offline-recovered';
    await until(async () => !banner() && (await getServer())?.uri !== queueProxy, 120000, 'recovered');
    const cleared = timeline.find(t => !t.banner && t.atMs >= shown.atMs);
    report.recovered = { bannerVisibleMs: cleared ? cleared.atMs - shown.atMs : null, serverRouteChanged: true };
    await sleep(2500);
    report.recovered.path = location.pathname;
    await shot('offline-recovered');
    await emit(stage);
    // Let the 15 s recording finish before the run ends.
    await until(() => Date.now() - started > 16000, 30000);
  } finally {
    observer.disconnect();
    report.offlineTimeline = timeline;
    report.downloadAfterCut = (await getDownloadItems()).map(d => ({ status: d.status, bytes: d.bytesDownloaded, size: d.fileSize }));
  }
}

async function run() {
  try {
    await post('resize');
    if (localStorage.getItem(PHASE) === 'proxy') {
      stage = 'shell-downloads-badge';
      await proxyPhase();
    } else {
      if ((await getAuth())?.authToken) throw new Error('profile-not-fresh');
      await signedOutPhase();
      return;
    }
    await post('effects', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.failure = { stage, message: String(error?.message || error) };
    await post('effects', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();

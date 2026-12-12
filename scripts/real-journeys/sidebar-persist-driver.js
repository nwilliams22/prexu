/**
 * Rail collapse persistence across real process restarts (prexu-0vvj / BAD-814).
 *
 * Launch 1 (fresh profile): the rail starts collapsed (the BAD-662 default).
 *   The driver clicks the real "Expand navigation" button with X input, waits
 *   until the stored preference says expanded, then restarts the app.
 * Launch 2: the rail must come up expanded. The driver clicks "Collapse
 *   navigation", waits until the stored preference says collapsed, then
 *   restarts again.
 * Launch 3: the rail must come up collapsed.
 *
 * Each state is screenshotted. The rail width is read from the DOM (76 px
 * collapsed); the stored value is read through the real preference store.
 */
import { getAuth, getServer, getPreferences, getUserPreferences, getActiveUser } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const launch = __JOURNEY_RESTART_COUNT__ + 1;
const size = __EFFECTS_SIZE__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const nav = () => document.querySelector('nav[aria-label="Main navigation"]');
const toggle = () => [...(nav()?.querySelectorAll('button[aria-label]') ?? [])]
  .find(b => /^(Collapse|Expand) navigation$/.test(b.getAttribute('aria-label')));
const railWidth = () => Math.round(nav()?.getBoundingClientRect().width ?? 0);
const shown = () => (toggle()?.getAttribute('aria-label') === 'Expand navigation' ? 'collapsed' : 'expanded');
// Same scope as AppProviders: the active Plex Home user, else the account.
const stored = async () => {
  const user = await getActiveUser();
  const prefs = user?.id ? await getUserPreferences(user.id) : await getPreferences();
  return prefs.appearance.sidebarCollapsed ? 'collapsed' : 'expanded';
};
const report = { launch };

async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(100); }
  throw new Error(`deadline ${label} shown=${shown()} width=${railWidth()} path=${location.pathname}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const shot = name => post('screenshot', `sidebar-${size}-${name}`);

/** Click the rail toggle with real X input at its on-screen centre. */
async function clickToggle() {
  const r = toggle().getBoundingClientRect();
  await post('input', JSON.stringify({ action: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }));
}

async function observe(expected) {
  // Let the async preference load settle before judging the first paint.
  await until(() => toggle(), 30000, 'toggle');
  await sleep(3000);
  const seen = { shown: shown(), width: railWidth(), stored: await stored() };
  report[`launch${launch}`] = seen;
  if (seen.shown !== expected || seen.stored !== expected) throw new Error(`launch${launch}-${seen.shown}-${seen.stored}-${seen.width}`);
}

async function flip(to) {
  await clickToggle();
  await until(async () => shown() === to && (await stored()) === to, 15000, `flip-${to}`);
  await sleep(1500); // the width transition
  report[`flipped${launch}`] = { shown: shown(), width: railWidth(), stored: await stored() };
}

async function run() {
  let stage = 'native-login';
  try {
    if (!(await getAuth())?.authToken) {
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    if (launch === 1) await emit(stage);
    await post('resize', '');
    await sleep(2000);

    if (launch === 1) {
      stage = 'sidebar-expand-saved';
      await observe('collapsed');
      await shot('1-fresh-collapsed');
      await flip('expanded');
      await shot('1-expanded-by-click');
      await emit(stage);
      await post('sidebar', JSON.stringify(report));
      await post('restart', '');
      return;
    }
    if (launch === 2) {
      stage = 'sidebar-expanded-after-restart';
      await observe('expanded');
      await shot('2-expanded-after-restart');
      await emit(stage);
      stage = 'sidebar-collapse-saved';
      await flip('collapsed');
      await shot('2-collapsed-by-click');
      await emit(stage);
      await post('sidebar', JSON.stringify(report));
      await post('restart', '');
      return;
    }
    stage = 'sidebar-collapsed-after-restart';
    await observe('collapsed');
    await shot('3-collapsed-after-restart');
    await emit(stage);
    await post('sidebar', JSON.stringify(report));
    await emit('native-driver');
  } catch (error) {
    report.error = { stage, message: String(error?.message || error) };
    await post('sidebar', JSON.stringify(report)).catch(() => {});
    await emit(stage, 'FAIL').catch(() => {});
    await emit('native-driver', 'FAIL');
  }
}
void run();

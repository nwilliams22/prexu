/**
 * Search, Settings, Downloads and Requests in the real Tauri webview against
 * the QA server (BAD-666). Window size comes from PREXU_JOURNEY_EFFECTS_SIZE
 * (1920x1080 or 1280x800). Every screen is captured in Full and Reduced:
 *
 *   - every Settings category (the feature inventory's ST rows), with the
 *     Visual effects section on Appearance picked through real clicks
 *     (Reduced, Full, one switch, back to Auto is NOT done: a pick is a
 *     manual choice by design, so the profile is thrown away afterwards);
 *   - search results for a QA fixture title, typed into the real search box;
 *   - Downloads and Requests.
 *
 * Read-only on the server.
 */
import { getAuth, getServer } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const size = __EFFECTS_SIZE__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 60000, label = '') {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(50); }
  throw new Error(`deadline ${label} path=${location.pathname}`);
}
async function emit(journey, status = 'PASS') {
  await fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
}
async function post(path, body) {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', body });
  if (!response.ok) throw new Error(path);
}
const shot = name => post('screenshot', `shell-${size}-${name}`);
const key = async k => { await post('input', JSON.stringify({ action: 'key', key: k, x: 0, y: 0 })); await sleep(250); };
const center = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; };
const click = async el => { await post('input', JSON.stringify({ action: 'click', ...center(el) })); await sleep(400); };
const move = async (x, y) => { await post('input', JSON.stringify({ action: 'move', x, y })); await sleep(500); };
const main = () => document.querySelector('main');
const rail = () => document.querySelector('nav.rail[aria-label="Main navigation"]');
const fx = () => ['animations', 'blur', 'backdrops'].map(n => document.documentElement.getAttribute(`data-fx-${n}`) ?? 'on').join(',');
const report = { size, checks: {} };
function go(path) {
  history.pushState({}, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function level(l) {
  setEffectsLevel(l);
  await until(() => fx() === (l === 'full' ? 'on,on,on' : 'off,off,off'), 5000, `fx-${l}`);
  await sleep(400);
}
/** Record a fact without stopping the run (the before-build fails some). */
function note(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
}
function check(name, ok, detail) {
  report.checks[name] = detail === undefined ? ok : { ok, detail };
  if (!ok) throw new Error(`check ${name}`);
}
/** Wait for the page's artwork to finish loading (software GL is slow). */
async function settle(label = location.pathname) {
  await sleep(1500);
  const inView = el => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; };
  const end = Date.now() + 45000;
  let pending = 0;
  while (Date.now() < end) {
    const imgs = [...(main()?.querySelectorAll('img') || [])].filter(inView);
    pending = [...document.querySelectorAll('main .shimmer')].filter(inView).length + imgs.filter(i => !i.complete).length;
    if (!pending) break;
    await sleep(250);
  }
  (report.settle ||= {})[label] = { pending };
  await sleep(2000);
}
/** Elements inside the scrolling page that blur what is behind them (BAD-639). */
function blurredInPage() {
  return [...main().querySelectorAll('*')].filter(el => {
    const cs = getComputedStyle(el);
    const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
    return bf !== 'none';
  }).map(el => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} "${(el.textContent || '').trim().slice(0, 20)}"`).slice(0, 8);
}
async function both(name, facts) {
  await level('full');
  await settle();
  if (facts) report[`${name}-full`] = await facts();
  await shot(`${name}-full`);
  await level('reduced');
  await sleep(600);
  if (facts) report[`${name}-reduced`] = await facts();
  await shot(`${name}-reduced`);
  await level('full');
}
const pageFacts = () => ({ title: main().querySelector('h1, h2')?.textContent?.trim(), blurred: blurredInPage(), labels: [...main().querySelectorAll('legend, label, h3')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 80) });
function typeInto(input, text) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function run() {
  let stage = 'native-login';
  try {
    await post('resize', '');
    if (!(await getAuth())?.authToken) {
      await until(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Sign in with Plex'), 60000, 'signin');
      const { clickSignIn } = await import('/scripts/real-journeys/driver-ui.js');
      await clickSignIn();
    }
    await until(async () => Boolean((await getAuth())?.authToken));
    await until(async () => {
      const server = [...document.querySelectorAll('button')].find(b => b.textContent.includes('Prexu QA Test Server'));
      if (server) server.click();
      return (await getServer())?.name === 'Prexu QA Test Server';
    });
    await emit(stage);
    await post('resize', '');
    await sleep(2000);

    go('/settings/appearance');
    await until(() => document.querySelector('input[type="radio"][value="dark"]'), 30000, 'theme-radio');
    await click(document.querySelector('input[type="radio"][value="dark"]'));
    await until(() => document.documentElement.getAttribute('data-theme') === 'dark', 5000, 'dark');

    // Settings > Visual effects through real clicks (BAD-678).
    stage = 'screens-settings-effects';
    {
      const section = () => document.getElementById('visual-effects');
      await until(() => section(), 10000, 'fx-section');
      section().scrollIntoView({ block: 'start' });
      await sleep(500);
      report.fxAutoHelp = document.getElementById('fx-level-help')?.textContent;
      check('fx-default-auto', document.querySelector('#fx-level input[value="auto"]')?.checked === true);
      await shot('settings-effects-auto');
      await click(document.querySelector('#fx-level input[value="reduced"]'));
      await until(() => fx() === 'off,off,off', 5000, 'fx-reduced');
      check('fx-reduced-switches', ['fx-animations', 'fx-blur', 'fx-backdrops'].every(id => !document.getElementById(id).checked));
      await shot('settings-effects-reduced');
      await click(document.querySelector('#fx-level input[value="full"]'));
      await until(() => fx() === 'on,on,on', 5000, 'fx-full');
      await click(document.getElementById('fx-blur'));
      await until(() => fx() === 'on,off,on', 5000, 'fx-blur-off');
      report.fxStored = JSON.parse(localStorage.getItem('prexu.visualEffects.v1') || 'null');
      check('fx-manual-stored', report.fxStored?.userChose === true && report.fxStored?.level === 'full' && report.fxStored?.overrides?.blur === false, report.fxStored);
      await shot('settings-effects-switch');
      await click(document.getElementById('fx-blur'));
      await until(() => fx() === 'on,on,on', 5000, 'fx-blur-on');
    }
    await emit(stage);

    stage = 'screens-settings';
    for (const cat of ['playback', 'audio', 'subtitles', 'appearance', 'connections', 'parental-controls', 'about']) {
      go(`/settings/${cat}`);
      await sleep(800);
      main().scrollTop = 0;
      await both(`settings-${cat}`, pageFacts);
      if (main().scrollHeight > main().clientHeight + 40) {
        main().scrollTop = main().scrollHeight;
        await sleep(500);
        await shot(`settings-${cat}-end`);
        main().scrollTop = 0;
      }
    }
    await emit(stage);

    stage = 'screens-search';
    {
      const box = () => document.querySelector('input[type="search"], input[aria-label*="Search" i]');
      if (!box()) {
        const opener = document.querySelector('button[aria-label*="Search" i]');
        if (opener) await click(opener);
      }
      await until(() => box(), 10000, 'search-box');
      box().focus();
      typeInto(box(), 'Prexu QA');
      await key('Return');
      await until(() => location.pathname === '/search' || main().querySelector('.poster-card'), 20000, 'search-results').catch(() => go('/search'));
      await until(() => main().querySelector('.poster-card'), 30000, 'search-cards');
      await both('search', () => ({ ...pageFacts(), cards: main().querySelectorAll('.poster-card').length }));
      // Leave the search active state (it dims the page) before the next screen.
      await key('Escape');
      document.activeElement?.blur?.();
      await sleep(400);
    }
    await emit(stage);

    for (const [name, path] of [['downloads', '/downloads'], ['requests', '/requests']]) {
      stage = `screens-${name}`;
      go(path);
      await sleep(1500);
      await both(name, pageFacts);
      if (name === 'requests') {
        // RQ-02: the request form opens from the page (nothing is submitted).
        const open = [...main().querySelectorAll('button')].find(b => /Request Something/i.test(b.textContent));
        if (open) {
          await click(open);
          await sleep(800);
          report.requestForm = { fields: [...document.querySelectorAll('[role="dialog"] label, form label')].map(l => l.textContent.trim()).filter(Boolean).slice(0, 20) };
          await shot('requests-form');
          await key('Escape');
        } else note('request-form-button', false);
      }
      await emit(stage);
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

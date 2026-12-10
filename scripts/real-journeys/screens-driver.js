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
 * With PREXU_JOURNEY_ACTOR_RELAY_URL set to a local relay that has a TMDb key
 * (RQ-02), the request form is used end to end: a real TMDb search, the
 * results, the confirm step, Submit, "Request Submitted!" and the request in
 * the list. The request goes only to that local relay and the app's own store.
 *
 * Read-only on the server.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { setEffectsLevel } from '/src/hooks/useVisualEffects.ts';
import { resetTmdbRelayCache } from '/src/services/tmdb.ts';
import { watchSync } from '/src/services/watch-sync.ts';
import { getPlexUser } from '/src/services/plex-api.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const relayUp = __ACTOR_RELAY__;
const REQUEST_QUERY = 'Fight Club';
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
/** Bring an element to the middle of the screen by scrolling its pane directly (no smooth scroll). */
async function reveal(el) {
  for (let pane = el.parentElement; pane; pane = pane.parentElement) {
    if (pane.scrollHeight > pane.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(pane).overflowY)) {
      const r = el.getBoundingClientRect(), p = pane.getBoundingClientRect();
      pane.scrollTop += (r.top + r.height / 2) - (p.top + p.height / 2);
    }
  }
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight) {
    const panes = [];
    for (let pane = el.parentElement; pane; pane = pane.parentElement) panes.push(`${pane.tagName}.${typeof pane.className === 'string' ? pane.className.split(' ')[0] : ''}:${pane.scrollHeight}/${pane.clientHeight}/${getComputedStyle(pane).overflowY}`);
    (report.reveal ||= []).push({ top: r.top, innerHeight, panes });
    document.scrollingElement.scrollTop += (r.top + r.height / 2) - innerHeight / 2;
  }
  await sleep(600);
}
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

const dialog = label => document.querySelector(`[role="dialog"][aria-label="${label}"]`);
const dialogButtons = d => [...(d?.querySelectorAll('button') || [])];
const dialogFacts = d => () => ({ title: d()?.querySelector('h2')?.textContent?.trim(), buttons: dialogButtons(d()).map(b => b.textContent.trim().slice(0, 60)).filter(Boolean).slice(0, 12), images: [...(d()?.querySelectorAll('img') || [])].filter(i => i.complete && i.naturalWidth > 0).length });

/** RQ-02 end to end against the local relay: search, pick, confirm, submit. */
async function requestSubmit() {
  const form = () => dialog('Request content');
  await until(() => form()?.querySelector('input[type="text"]'), 20000, 'request-form-ready');
  check('request-form-tmdb-ready', !/aren.t set up/i.test(document.querySelector('[role="dialog"]')?.textContent || ''));
  const input = form().querySelector('input[type="text"]');
  input.focus();
  typeInto(input, REQUEST_QUERY);
  const results = () => dialogButtons(form()).filter(b => b.querySelector('img') || /\b(19|20)\d\d\b/.test(b.textContent));
  await until(() => results().some(b => b.textContent.includes(REQUEST_QUERY)), 30000, 'request-results');
  report.requestResults = results().slice(0, 8).map(b => b.textContent.trim().replace(/\s+/g, ' ').slice(0, 80));
  await both('requests-results', dialogFacts(form));
  await click(results().find(b => b.textContent.includes(REQUEST_QUERY)));
  const confirm = () => dialog('Confirm request');
  await until(() => confirm(), 10000, 'request-confirm');
  check('request-confirm-title', confirm().querySelector('strong')?.textContent?.trim() === REQUEST_QUERY, confirm().querySelector('strong')?.textContent);
  await both('requests-confirm', dialogFacts(confirm));
  const picker = confirm().querySelector('select');
  note('request-server-picker', Boolean(picker), picker ? [...picker.options].length : 0);
  const submit = dialogButtons(confirm()).find(b => /Submit Request/.test(b.textContent));
  check('request-submit-enabled', submit && !submit.disabled);
  await click(submit);
  const done = () => [...document.querySelectorAll('h2')].find(h => /Request Submitted!/.test(h.textContent));
  await until(() => done(), 10000, 'request-submitted');
  const doneBox = () => dialog('Request submitted');
  report.requestSubmitted = { text: doneBox()?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 200) };
  await both('requests-submitted', () => ({ title: done()?.textContent?.trim(), text: doneBox()?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 200) }));
  const close = [...document.querySelectorAll('button')].find(b => /^(Done|Close|OK)$/i.test(b.textContent.trim()));
  if (close) await click(close); else await key('Escape');
  await until(() => !done(), 10000, 'request-closed');
  await until(() => main().textContent.includes(REQUEST_QUERY), 10000, 'request-listed');
  await both('requests-listed', pageFacts);
  check('request-listed', main().textContent.includes(REQUEST_QUERY));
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

    // ST-01..ST-05: category picker, settings search, per-row save status,
    // the discard guard and the colour picker, all through real input. Every
    // change is put back, and the profile is thrown away afterwards anyway.
    stage = 'screens-settings-controls';
    {
      go('/settings/playback');
      await until(() => document.getElementById('settings-search'), 10000, 'settings-search');
      main().scrollTop = 0;
      const mobileNav = document.querySelector('.settings-mobile-nav');
      const narrow = mobileNav && getComputedStyle(mobileNav).display !== 'none';
      report.settingsNav = { narrow, select: [...document.querySelectorAll('#settings-category option')].map(o => o.textContent), side: [...document.querySelectorAll('nav.settings-nav a')].map(a => a.textContent) };
      check('settings-nav', narrow ? report.settingsNav.select.length >= 6 : report.settingsNav.side.length >= 6, report.settingsNav);
      if (narrow) await shot('settings-narrow-nav');

      const search = document.getElementById('settings-search');
      await click(search);
      typeInto(search, 'subtitle');
      await until(() => document.getElementById('settings-results-heading'), 5000, 'settings-results');
      await sleep(500);
      report.settingsSearch = { url: location.search, results: [...document.querySelectorAll('[aria-labelledby="settings-results-heading"] a, [aria-labelledby="settings-results-heading"] button')].map(e => e.textContent.trim().slice(0, 60)).slice(0, 10) };
      check('settings-search-results', /q=subtitle/.test(location.search) && report.settingsSearch.results.length > 0, report.settingsSearch);
      await both('settings-search', pageFacts);
      await click(document.getElementById('settings-search'));
      await key('Escape');
      await until(() => !document.getElementById('settings-results-heading'), 5000, 'settings-search-cleared');

      const skipIntro = () => [...main().querySelectorAll('label')].find(l => /Show Skip Intro button/.test(l.textContent));
      const box = () => skipIntro()?.htmlFor ? document.getElementById(skipIntro().htmlFor) : null;
      await until(() => box(), 10000, 'skip-intro');
      const before = box().checked;
      await reveal(box());
      await click(box());
      await until(() => [...main().querySelectorAll('.preference-save-status [role="status"]')].some(s => s.textContent === 'Saved'), 10000, 'saved');
      check('settings-row-saved', box().checked !== before);
      await shot('settings-row-saved');
      await click(box());
      await until(() => box().checked === before, 5000, 'skip-intro-restored');
      await sleep(1500);

      go('/settings/subtitles');
      const colour = () => main().querySelector('button.settings-color');
      await until(() => colour(), 10000, 'colour-button');
      await sleep(1500); // let the route's scroll restoration finish first
      await reveal(colour());
      if (center(colour()).y > innerHeight) await reveal(colour());
      const colourBefore = colour().value;
      const at = center(colour());
      const hit = document.elementFromPoint(at.x, at.y);
      report.colourHit = { innerHeight, scrollTop: main().scrollTop, at, hit: `${hit?.tagName}.${hit?.className}`, inside: colour().contains(hit), disabled: colour().disabled };
      await click(colour());
      const colourDialog = () => [...document.querySelectorAll('dialog.settings-color-dialog')].find(d => d.open);
      await until(() => colourDialog(), 5000, 'colour-dialog');
      report.colourDialog = { title: colourDialog().querySelector('h3')?.textContent, hex: colourDialog().querySelector('input[type="text"]')?.value, buttons: [...colourDialog().querySelectorAll('button')].map(b => b.textContent) };
      check('settings-colour-dialog', report.colourDialog.title === 'Choose color' && report.colourDialog.buttons.join() === 'Cancel,Apply', report.colourDialog);
      await both('settings-colour', () => report.colourDialog);
      await click([...colourDialog().querySelectorAll('button')].find(b => b.textContent === 'Cancel'));
      await until(() => !colourDialog(), 5000, 'colour-closed');
      check('settings-colour-unchanged', colour().value === colourBefore);

      go('/settings/connections');
      await until(() => document.getElementById('relay-edit'), 10000, 'relay-edit');
      await sleep(1500);
      await reveal(document.getElementById('relay-edit'));
      await click(document.getElementById('relay-edit'));
      const relayInput = () => document.getElementById('N1');
      await until(() => relayInput(), 5000, 'relay-input');
      await click(relayInput());
      typeInto(relayInput(), 'wss://relay.invalid');
      await sleep(400);
      const playbackLink = [...document.querySelectorAll('nav.settings-nav a')].find(a => /Playback/.test(a.textContent));
      if (playbackLink && getComputedStyle(playbackLink).display !== 'none') await click(playbackLink); else go('/settings/playback');
      const discard = () => [...document.querySelectorAll('dialog.settings-discard-dialog')].find(d => d.open);
      await until(() => discard(), 5000, 'discard-dialog');
      report.discardDialog = { title: discard().querySelector('h2')?.textContent, buttons: [...discard().querySelectorAll('button')].map(b => b.textContent), path: location.pathname };
      check('settings-discard-guard', report.discardDialog.title === 'Discard unsaved changes?' && location.pathname === '/settings/connections', report.discardDialog);
      await both('settings-discard', () => report.discardDialog);
      await click([...discard().querySelectorAll('button')].find(b => b.textContent === 'Keep editing'));
      await until(() => !discard(), 5000, 'discard-kept');
      check('settings-discard-kept', relayInput()?.value === 'wss://relay.invalid' && location.pathname === '/settings/connections');
      await click([...relayInput().form.querySelectorAll('button')].find(b => b.textContent.trim() === 'Cancel'));
      await until(() => !relayInput(), 5000, 'relay-cancelled');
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

    // ST-40 with the QA account's managed Home user "QA Kid" (BAD-731). The
    // restrictions are stored by the app on this device, not on plex.tv, and
    // the run ends with the user back on "No restrictions".
    stage = 'screens-parental';
    {
      go('/settings/parental-controls');
      const editBtn = () => document.querySelector('button[aria-label="Edit QA Kid"]');
      const section = () => editBtn()?.closest('section');
      const summary = () => section()?.querySelector('.settings-user-summary p')?.textContent?.trim();
      const enable = () => document.getElementById('C1');
      const rating = () => document.getElementById('C2');
      const formButton = label => [...(section()?.querySelectorAll('form button') || [])].find(b => b.textContent.trim() === label);
      const parentalFacts = () => ({
        users: [...main().querySelectorAll('#parental-controls-section section h3')].map(h => h.textContent.trim()),
        badges: [...main().querySelectorAll('.settings-user-summary > span:not(.settings-user-initial)')].map(s => s.textContent.trim()),
        summary: summary(),
        form: section()?.querySelector('form') ? { enabled: enable()?.checked, rating: rating()?.value, ratingDisabled: rating()?.disabled, save: formButton('Save changes')?.disabled === false, cancel: Boolean(formButton('Cancel')) } : null,
        blurred: blurredInPage(),
      });
      await until(() => editBtn(), 30000, 'parental-qa-kid');
      check('parental-managed-user', summary() === 'No restrictions', parentalFacts());
      await both('parental-list', parentalFacts);

      // Pick a rating through the keyboard: the checkbox by click, then Tab to
      // the select and arrow keys (a native select popup is outside the webview).
      const pickRating = async () => {
        await reveal(enable());
        await click(enable());
        await until(() => enable().checked && !rating().disabled, 5000, 'parental-enabled');
        await key('Tab');
        await until(() => document.activeElement === rating(), 5000, 'parental-rating-focus');
        const start = rating().selectedIndex;
        for (let i = start; i > 1; i--) await key('Up');
        if (rating().selectedIndex > 1) report.ratingByKeys = false;
        return rating().value;
      };

      await click(editBtn());
      await until(() => enable(), 5000, 'parental-form');
      await both('parental-edit', parentalFacts);
      const cancelled = await pickRating();
      report.parentalCancelledPick = cancelled;
      await both('parental-edit-rating', parentalFacts);
      check('parental-save-enabled', formButton('Save changes')?.disabled === false, parentalFacts());
      await click(formButton('Cancel'));
      await until(() => !enable(), 5000, 'parental-cancelled');
      check('parental-cancel-keeps', summary() === 'No restrictions', parentalFacts());

      await click(editBtn());
      await until(() => enable(), 5000, 'parental-form-2');
      const picked = await pickRating();
      await click(formButton('Save changes'));
      await until(() => !enable() && /^Maximum rating/.test(summary() || ''), 10000, 'parental-saved');
      check('parental-saved', summary().includes(picked), { picked, ...parentalFacts() });
      await both('parental-saved', parentalFacts);

      // Put the user back to "No restrictions".
      await click(editBtn());
      await until(() => enable(), 5000, 'parental-form-3');
      await reveal(enable());
      await click(enable());
      await until(() => !enable().checked, 5000, 'parental-disabled');
      await click(formButton('Save changes'));
      await until(() => !enable() && summary() === 'No restrictions', 10000, 'parental-reverted');
      check('parental-reverted', true, parentalFacts());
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

    if (relayUp) {
      // Point the app at the local relay before Requests mounts, so the TMDb
      // status probe and the Watch Together socket both use it.
      await saveRelayUrl(relayUp);
      resetTmdbRelayCache();
      const auth = await getAuth();
      const user = await getPlexUser(auth.authToken);
      watchSync.connect(relayUp, auth.authToken, user.username, user.thumb);
      await until(() => watchSync.isConnected, 20000, 'relay-connected').catch(() => {});
      note('relay-connected', watchSync.isConnected);
    }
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
          if (relayUp) {
            await emit(stage);
            stage = 'screens-request-submit';
            await requestSubmit();
          } else await key('Escape');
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

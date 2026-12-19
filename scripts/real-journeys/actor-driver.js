/**
 * Actor pages and Watch Together with no relay (BAD-645), in the real Tauri
 * webview against the QA server and Plex's own metadata provider.
 *
 * Relay down (default): the relay address points at a closed loopback port,
 * which is what a user with no relay deployed has. Relay up: the harness
 * passes a real local relay (no TMDb key); the actor page must look the same
 * and Watch Together must connect instead. Nothing is mocked.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const relayUp = __ACTOR_RELAY__;
const detailsOnly = __ACTOR_DETAILS_ONLY__;
const suffix = relayUp ? '-relay-up' : '';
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
// No user-facing text may name the relay's address or any URL.
function assertNoInternals() {
  if (/https?:\/\/|wss?:\/\/|127\.0\.0\.1|relay URL/i.test(mainText())) throw new Error('internal-url-shown');
}

async function run() {
  let stage = 'native-login';
  try {
    await saveRelayUrl(relayUp || 'ws://127.0.0.1:1/ws');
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

    // 1. A real person Plex knows: bio, birth details and filmography come
    //    from Plex's metadata provider; no relay involved.
    stage = 'native-actor-plex-person';
    go('/actor/Jermaine%20Fowler');
    await until(() => mainText().includes('Filmography') && /born/i.test(mainText()));
    if (!mainText().includes('American actor')) throw new Error('no-bio');
    if (buttons().some(b => /retry/i.test(b.textContent))) throw new Error('error-page');
    assertNoInternals();
    await sleep(4000); // let lazy photos and posters load and paint
    await shot('actor-plex-person' + suffix);
    await emit(stage);

    // Exact reported regression: both actor surfaces open Plex details with
    // the relay disconnected. Open the confirmation, never submit a request.
    for (const surface of ['Known For', 'Filmography']) {
      stage = surface === 'Known For' ? 'native-actor-off-server-known' : 'native-actor-off-server-filmography';
      go('/actor/David%20Hasselhoff');
      let credit;
      await until(() => {
        const heading = [...document.querySelectorAll('main h2,main h3')]
          .find(el => el.offsetParent !== null && el.textContent === surface);
        const section = surface === 'Known For' ? heading?.parentElement?.parentElement : heading?.parentElement;
        credit = [...(section?.querySelectorAll('[role="button"]') ?? [])]
          .find(el => el.textContent.includes('Knight Rider (2008)'));
        return Boolean(credit);
      });
      credit.click();
      await until(() => location.pathname === '/discover/plex/show/5d9c0860ba6eb9001fba2048' &&
        [...document.querySelectorAll('main h1')].some(el => el.offsetParent !== null && el.textContent === 'Knight Rider (2008)'));
      if (!mainText().includes('2008') || !mainText().includes('Knight Industries Three Thousand')) throw new Error('wrong-title-details');
      await sleep(1500);
      await shot(surface === 'Known For' ? 'actor-off-server-details' : 'actor-off-server-filmography');
      buttons().find(b => b.offsetParent !== null && b.textContent.includes('Request this show')).click();
      await until(() => document.querySelector('[role="dialog"][aria-label="Confirm request"]'));
      const dialog = document.querySelector('[role="dialog"][aria-label="Confirm request"]');
      if (!dialog.textContent.includes('Knight Rider (2008)') || !dialog.textContent.includes('2008 · TV Show')) throw new Error('request-not-prefilled');
      if (!relayUp && (!dialog.textContent.includes('Requests are unavailable') || ![...dialog.querySelectorAll('button')].find(b => b.textContent.includes('Submit Request'))?.disabled)) throw new Error('unavailable-not-explained');
      await shot('actor-off-server-request');
      [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Close').click();
      await emit(stage);
    }

    // 2. A name only the QA server knows: on-server rows render and are
    //    clickable; the missing details are a muted note, not an error.
    stage = 'native-actor-on-server';
    go('/actor/Prexu%20QA');
    await until(() => /Movies on Server \(\d+\)/.test(mainText()));
    await until(() => mainText().includes('More details unavailable.'));
    if (buttons().some(b => /retry/i.test(b.textContent))) throw new Error('error-page');
    // Nothing from the previous person may survive the route change.
    if (/Filmography|Known For|Acting Credits/.test(mainText())) throw new Error('stale-person');
    assertNoInternals();
    await sleep(4000);
    await shot('actor-on-server' + suffix);
    const poster = [...document.querySelectorAll('main [role="button"], main button')]
      .find(el => el.textContent.includes('Prexu QA') && !/retry/i.test(el.textContent));
    if (!poster) throw new Error('no-poster');
    poster.click();
    await until(() => location.pathname.startsWith('/item/'), 10000);
    await emit(stage);

    if (detailsOnly) {
      await emit('native-driver');
      return;
    }

    // 3. Watch Together entry point: a clear not-set-up state.
    stage = 'native-watch-together-not-set-up';
    go('/library/1');
    let card;
    // PosterCard's root carries .card-enter and owns the context menu.
    // Only a visible card on the loaded library page: earlier pages can stay
    // mounted (hidden) and carry the same titles.
    await until(() => /\d+ movies/.test(mainText()) && (card = [...document.querySelectorAll('main .card-enter')]
      .find(el => el.offsetParent !== null && el.getBoundingClientRect().width > 0 && el.textContent.includes('Prexu QA'))));
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    await until(() => buttons().some(b => b.textContent.includes('Watch Together')), 10000);
    buttons().find(b => b.textContent.includes('Watch Together')).click();
    const notSetUp = () => [...document.querySelectorAll('[role="status"]')]
      .some(el => el.textContent.includes("Watch Together isn't set up on this server"));
    if (relayUp) {
      stage = 'native-watch-together-relay-up';
      await until(() => document.getElementById('session-creator-title'), 10000);
      // Connected: the not-set-up state must not appear (or must clear).
      await until(() => !notSetUp(), 20000);
      await sleep(3000);
      if (notSetUp()) throw new Error('not-set-up-with-relay');
      await shot('watch-together-relay-up');
    } else {
      await until(notSetUp, 20000);
      const status = [...document.querySelectorAll('[role="status"]')].map(el => el.textContent).join(' ');
      if (/wss?:\/\/|127\.0\.0\.1/.test(status)) throw new Error('internal-url-shown');
      await sleep(500);
      await shot('watch-together-not-set-up');
    }
    await emit(stage);
    await emit('native-driver');
  } catch (error) {
    console.error('[journey:actor]', stage, error?.message);
    try { await shot('failure'); } catch { /* best effort */ }
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();

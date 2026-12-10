/**
 * Season pages (BAD-711) in the real Tauri webview against the QA server.
 *
 * Needs the cast fixture: `python3 -I scripts/qa/seed-cast-fixture.py`.
 * Plex trims the season's episode list to bare names, exactly as on a real
 * library, so this exercises the production data shape. Nothing is mocked.
 *
 * 1. Skip on (default): "Prexu QA Show" (one season) opens on its season
 *    page, which leads with the show's title, year, rating, genres, summary,
 *    full cast with photos and character names, and studio. Back leaves it.
 * 2. Anthology: "Prexu QA Seasons" Season 2 and Season 3 list only that
 *    season's people, with photos; a person with no photo shows initials.
 * 3. Skip off (set through Settings): the show page stays, and its season
 *    page still carries the show's information.
 */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
const endpoint = __JOURNEY_ENDPOINT__;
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
const heading = () => document.querySelector('main h1')?.textContent ?? '';
const castSection = () => document.querySelector('main section[aria-label="Cast & Crew"]');

/** Visible cast cards as { name, role, photo } — photo is true once the image has really decoded. */
function castCards() {
  const section = castSection();
  if (!section) return [];
  return [...section.querySelectorAll('[role="button"]')].map(card => {
    const spans = [...card.querySelectorAll(':scope > span')];
    const img = card.querySelector('img');
    return {
      name: spans[0]?.textContent ?? '',
      role: spans[1]?.textContent ?? '',
      photo: Boolean(img && img.complete && img.naturalWidth > 0),
      initials: !img,
    };
  });
}

/** Wait until the cast is exactly `people` (name -> character), photos decoded except `noPhoto`. */
async function expectCast(people, noPhoto = []) {
  await until(() => castSection(), 30000);
  castSection().scrollIntoView({ block: 'center' });
  try {
    await until(() => {
      const cards = castCards();
      return cards.length === Object.keys(people).length &&
        cards.every(c => people[c.name] === c.role && (noPhoto.includes(c.name) ? c.initials : c.photo));
    }, 30000);
  } catch {
    console.error('[journey:season-cast] cast was', JSON.stringify(castCards()));
    throw new Error('cast-mismatch');
  }
}

const SINGLE = {
  'Hana Fixture': 'Signal Keeper', 'Ivo Fixture': 'Ferryman', 'June Fixture': 'Lighthouse Clerk',
  'Kit Fixture': 'Radio Voice', 'Gus Fixture': 'Night Porter',
};

async function expectSingleSeasonPage() {
  // Wait for the season page itself (episode rows), not the outgoing show page.
  await until(() => heading() === 'Prexu QA Show' && /Episode 1/.test(mainText()), 30000);
  const text = mainText();
  for (const want of ['2021', 'TV-PG', 'Season 1', 'Drama', 'Mystery', 'A lighthouse town keeps a radio signal alive']) {
    if (!text.includes(want)) throw new Error('missing-show-info:' + want);
  }
  await expectCast(SINGLE, ['Gus Fixture']);
  // The studio line sits under the cast row, outside its <section>.
  if (!castSection().parentElement.textContent.includes('Studio: Prexu QA Studio')) throw new Error('no-studio');
}

async function run() {
  let stage = 'native-login';
  try {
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

    // 1. Skip on (the default): the single-season show opens on its season page.
    stage = 'native-season-cast-single-skip-on';
    go('/');
    await sleep(1500);
    go('/item/4');
    await until(() => location.pathname === '/item/5', 30000);
    await expectSingleSeasonPage();
    document.querySelector('main')?.scrollTo?.(0, 0);
    await sleep(3000);
    await shot('season-single-skip-on');
    castSection().scrollIntoView({ block: 'center' });
    await sleep(1500);
    await shot('season-single-skip-on-cast');
    await emit(stage);

    // Back leaves the show entirely (the show page was replaced by the redirect).
    stage = 'native-season-cast-back';
    history.back();
    await until(() => location.pathname === '/', 10000);
    await emit(stage);

    // 2. Anthology: each season lists only its own people.
    stage = 'native-season-cast-anthology';
    go('/item/22');
    await until(() => heading() === 'Season 2', 30000);
    await expectCast({ 'Dev Fixture': 'Captain Oduya', 'Eli Fixture': 'The Archivist' });
    if (/Ada Fixture|Fay Fixture/.test(castSection().textContent)) throw new Error('other-season-cast');
    if (mainText().includes('Related Shows')) throw new Error('show-shelves-on-multi-season');
    await sleep(1500);
    await shot('season-anthology-s2');
    go('/item/18');
    await until(() => heading() === 'Season 3', 30000);
    await expectCast(
      { 'Fay Fixture': 'Mayor Quill', 'Ada Fixture': 'Inspector Hale', 'Gus Fixture': 'Night Porter' },
      ['Gus Fixture'],
    );
    await sleep(1500);
    await shot('season-anthology-s3');
    await emit(stage);

    // 3. Skip off, through the real Settings control.
    stage = 'native-season-cast-single-skip-off';
    go('/settings/appearance');
    const skipBox = () => [...document.querySelectorAll('.settings-row')]
      .find(row => !row.closest('[hidden]') && row.textContent.includes('Skip seasons page for single-season shows'))
      ?.querySelector('input[type="checkbox"]');
    await until(() => skipBox(), 15000);
    if (skipBox().checked) skipBox().click();
    await until(() => !skipBox().checked, 5000);
    await sleep(1500);
    go('/item/4');
    await until(() => heading() === 'Prexu QA Show' && mainText().includes('Seasons'), 30000);
    if (location.pathname !== '/item/4') throw new Error('redirected-with-skip-off');
    await sleep(2000);
    await shot('season-single-skip-off-show');
    const seasonCard = [...document.querySelectorAll('main .card-enter')].find(el => el.textContent.includes('Season 1'));
    if (!seasonCard) throw new Error('no-season-card');
    seasonCard.click();
    await until(() => location.pathname === '/item/5', 10000);
    await expectSingleSeasonPage();
    await sleep(2000);
    await shot('season-single-skip-off-season');
    history.back();
    await until(() => location.pathname === '/item/4', 10000);
    // Restore the default for whoever uses this profile next.
    go('/settings/appearance');
    await until(() => skipBox(), 15000);
    if (!skipBox().checked) skipBox().click();
    await emit(stage);
    await emit('native-driver');
  } catch (error) {
    console.error('[journey:season-cast]', stage, error?.message);
    try { await shot('failure'); } catch { /* best effort */ }
    await emit(stage, 'FAIL');
    await emit('native-driver', 'FAIL');
  }
}
void run();

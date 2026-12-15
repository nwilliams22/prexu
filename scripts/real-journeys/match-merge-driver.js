/** Real QA-only Fix Match apply/merge journey. Restores the two test copies. */
import { getAuth, getServer, saveRelayUrl } from '/src/services/storage/index.ts';
import { getServerHeaders, timedFetch } from '/src/services/plex-api.ts';
const endpoint = __JOURNEY_ENDPOINT__;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(100); }
  throw new Error(`deadline ${label}`);
}
const buttons = () => [...document.querySelectorAll('button')];
const dialog = () => document.querySelector('[role="dialog"][aria-label="Fix match"]');
const emit = (journey, status = 'PASS') => fetch(endpoint, { method: 'POST', body: JSON.stringify({ journey, status }) });
const shot = name => fetch(`${endpoint}/screenshot`, { method: 'POST', body: name });
const guid = 'plex://movie/5d7769b351dd69001fe1a85f';
let server, headers;
const report = { cases: [], restored: false };
async function request(path, method = 'GET') {
  const response = await timedFetch(`${server.uri}${path}`, { method, headers });
  if (!response.ok) throw new Error(`QA request ${response.status}`);
  return method === 'GET' ? (await response.json()).MediaContainer : null;
}
const metadata = async key => (await request(`/library/metadata/${key}`)).Metadata[0];
function go(key) {
  history.pushState({}, '', `/item/${key}`);
  dispatchEvent(new PopStateEvent('popstate'));
}
async function apply(key, destination, stage, title) {
  go(key);
  await until(() => document.querySelector('h1')?.textContent === title && buttons().some(b => b.textContent.trim() === 'Fix Match'), 'fix-match');
  buttons().find(b => b.textContent.trim() === 'Fix Match').click();
  await until(() => dialog(), 'dialog');
  for (const [label, value] of [['Title', 'Dark Skies'], ['Year', '2013']]) {
    const input = dialog().querySelector(`input[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  await sleep(200);
  [...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === 'Search').click();
  await until(() => dialog()?.querySelectorAll('[data-testid="fix-match-result"]').length, 'results');
  const row = [...dialog().querySelectorAll('[data-testid="fix-match-result"]')]
    .find(li => li.textContent.includes('Dark Skies') && li.textContent.includes('2013'));
  if (!row) throw new Error('candidate missing');
  const button = row.querySelector('button');
  button.click(); button.click();
  await until(() => !dialog() || dialog().querySelector('[role="alert"]'), 'apply');
  if (dialog()) throw new Error('apply error');
  await until(() => location.pathname === `/item/${destination}` && buttons().some(b => b.textContent.trim() === 'Fix Match'), 'destination');
  await sleep(1500);
  if (document.body.textContent.includes('404')) throw new Error('false 404');
  const item = await metadata(destination);
  if (item.guid !== guid) throw new Error('match not persisted');
  report.cases.push({ stage, source: key, destination, guid: item.guid, mediaCount: item.Media.length });
  await shot(stage === 'native-match-normal' ? 'match-normal' : 'match-merged');
  await emit(stage);
}
async function run() {
  let originals = [], touched = false, stage = 'native-login', failed = false;
  try {
    await saveRelayUrl('ws://127.0.0.1:1/ws');
    await until(() => buttons().some(b => b.textContent.includes('Sign in with Plex')), 'login');
    buttons().find(b => b.textContent.includes('Sign in with Plex')).click();
    await until(async () => Boolean((await getAuth())?.authToken), 'auth');
    await until(async () => {
      buttons().find(b => b.textContent.includes('Prexu QA Test Server'))?.click();
      server = await getServer();
      return server?.name === 'Prexu QA Test Server';
    }, 'qa-server');
    headers = await getServerHeaders(server.accessToken);
    await emit(stage);
    await fetch(`${endpoint}/resize`, { method: 'POST' });
    // Select by synthetic title, not unstable ratingKey (split assigns new keys).
    const items = (await request('/library/sections/5/all')).Metadata;
    for (const suffix of ['2199', '2200']) {
      const candidate = items.find(x => x.title === `Prexu QA Detail ${suffix} (2002)`);
      if (!candidate || !candidate.guid.startsWith('com.plexapp.agents.none://')) throw new Error('fixture not pristine');
      const item = await metadata(candidate.ratingKey);
      if (item.Media.length !== 1) throw new Error('fixture media count');
      originals.push(item);
    }
    touched = true;
    stage = 'native-match-normal';
    await apply(originals[0].ratingKey, originals[0].ratingKey, stage, originals[0].title);
    stage = 'native-match-merged';
    await apply(originals[1].ratingKey, originals[0].ratingKey, stage, originals[1].title);
    const old = await timedFetch(`${server.uri}/library/metadata/${originals[1].ratingKey}`, { headers });
    if (old.status !== 404 || (await metadata(originals[0].ratingKey)).Media.length !== 2) throw new Error('server did not merge');
  } catch (error) {
    report.failure = { stage, reason: /^(deadline |QA request |fixture |candidate missing|apply error|false 404|match not persisted|server did not merge)/.test(error.message) ? error.message : 'unexpected error' };
    failed = true;
    await emit(stage, 'FAIL');
  } finally {
    if (touched) {
      try {
        const survivor = await metadata(originals[0].ratingKey);
        if (survivor.Media.length > 1) await request(`/library/metadata/${survivor.ratingKey}/split`, 'PUT');
        const items = (await request('/library/sections/5/all')).Metadata;
        for (const original of originals) {
          // Resolve by media identity after split, where the old key was deleted.
          let restored;
          for (const candidate of items.filter(x => x.guid === guid || x.ratingKey === original.ratingKey || x.title === original.title)) {
            const item = await metadata(candidate.ratingKey);
            if (item.Media.some(media => media.Part?.[0]?.file === original.Media[0].Part[0].file)) { restored = item; break; }
          }
          if (!restored) throw new Error('restore item missing');
          await request(`/library/metadata/${restored.ratingKey}/unmatch`, 'PUT');
          const params = new URLSearchParams({ type: '1', id: restored.ratingKey, 'title.value': original.title, 'title.locked': '1', 'year.value': String(original.year ?? 2002), 'year.locked': '1' });
          await request(`/library/sections/5/all?${params}`, 'PUT');
          const check = await metadata(restored.ratingKey);
          if (check.title !== original.title || check.Media.length !== 1) throw new Error('restore verification');
        }
        report.restored = true;
        await emit('native-match-restored');
      } catch { failed = true; await emit('native-match-restored', 'FAIL'); }
    }
    await fetch(`${endpoint}/fixmatch`, { method: 'POST', body: JSON.stringify(report) });
    await emit('native-driver', failed ? 'FAIL' : 'PASS');
  }
}
run();

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assess, REQUIRED, startupRetryReason } from './full-contract.mjs';
const complete = () => Object.fromEntries(Object.entries(REQUIRED).map(([slice, journeys]) => [slice, { rows: journeys.map(journey => ({ journey, status: 'PASS' })) }]));
test('full gate requires every row and rejects failures and duplicate results', () => {
  assert.equal(assess(complete()).status, 'PASS');
  for (const slice of Object.keys(REQUIRED)) {
    const missing = complete(); missing[slice].rows.pop(); assert.equal(assess(missing).status, 'FAIL');
    const duplicate = complete(); duplicate[slice].rows.push(duplicate[slice].rows[0]); assert.equal(assess(duplicate).status, 'FAIL');
    for (const status of ['FAIL','SKIP','NOT_RUN','UNSUPPORTED']) {
      const partial = complete(); partial[slice].rows[0].status = status; assert.equal(assess(partial).status, 'FAIL');
    }
  }
  const extra = complete(); extra.relay.rows.push({ journey: 'setup', status: 'FAIL' }); assert.equal(assess(extra).status, 'FAIL');
  const hidden = complete(); hidden.browser.rows.push({ journey: 'login', status: 'FAIL' }); assert.equal(assess(hidden).status, 'FAIL');
  assert.equal(assess({}).status, 'FAIL');
});

// Each Downloads behaviour must remain a gate, even when every other slice passes.
test('every Downloads acceptance row is mandatory', () => {
  for (const slice of ['downloadQueue', 'downloadStorage', 'downloadMove', 'downloadCleanup']) {
    for (const journey of REQUIRED[slice]) {
      const report = complete();
      report[slice].rows = report[slice].rows.filter(row => row.journey !== journey);
      assert.equal(assess(report).status, 'FAIL', `${slice}/${journey}`);
    }
  }
});

// A green basic relay run cannot substitute for any design behaviour.
test('every Watch Together acceptance row is mandatory', () => {
  for (const slice of ['watchLobby', 'watchInvites', 'watchColdLink', 'watchControls', 'watchConnections', 'watchGuestExpiry', 'watchEpisodes']) {
    for (const journey of REQUIRED[slice]) {
      const report = complete();
      report[slice].rows = report[slice].rows.filter(row => row.journey !== journey);
      assert.equal(assess(report).status, 'FAIL', `${slice}/${journey}`);
    }
  }
});


test('only clean pre-scenario startup failures permit a recorded fresh attempt', () => {
  const login = { operation: 'setup', diagnostic: [{ startup: { authenticated: false } }], rows: [
    { journey: 'relay-production-auth', status: 'PASS' },
    { journey: 'native-two-client-login', status: 'NOT_VERIFIED' },
    { journey: 'cleanup-and-restore', status: 'PASS' },
  ] };
  assert.equal(startupRetryReason('watchLobby', login), 'native-client-startup-before-scenario');
  assert.equal(startupRetryReason('watchColdLink', login), null);
  for (const linkStatus of [400, 401, 403, 429]) {
    const denied = structuredClone(login); denied.diagnostic[0].startup.linkStatus = linkStatus;
    assert.equal(startupRetryReason('watchLobby', denied), null);
  }
  assert.equal(startupRetryReason('watchLobby', { ...login, operation: 'host-timeout' }), null);
  assert.equal(startupRetryReason('watchLobby', { ...login, diagnostic: [] }), null);
  for (const journey of ['relay-production-auth', 'cleanup-and-restore']) {
    const dirty = structuredClone(login); dirty.rows.find(r => r.journey === journey).status = 'FAIL';
    assert.equal(startupRetryReason('watchLobby', dirty), null);
  }
  const scenario = structuredClone(login); scenario.rows.push({ journey: 'lobby-stopped-no-show', status: 'PASS' });
  assert.equal(startupRetryReason('watchLobby', scenario), null);
  const service = { rows: [
    { journey: 'download-login-button', status: 'PASS' }, { journey: 'bridge-service-500', status: 'FAIL' },
    { journey: 'service-state-restored', status: 'PASS' }, { journey: 'cleanup', status: 'PASS' },
  ] };
  assert.equal(startupRetryReason('downloadQueue', service), 'plex-pin-link-5xx-before-login');
  for (const status of [401, 403, 429]) {
    const denied = structuredClone(service); denied.rows[1].journey = `bridge-service-${status}`;
    assert.equal(startupRetryReason('downloadQueue', denied), null);
  }
  service.rows.push({ journey: 'native-login', status: 'PASS' });
  assert.equal(startupRetryReason('downloadQueue', service), null);
  assert.equal(startupRetryReason('watchLobby', { rows: [] }), null);
});

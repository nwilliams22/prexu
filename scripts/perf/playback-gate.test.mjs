// Player-overlay playback gate: node --test scripts/perf/playback-gate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mpvStats, playbackInvalidReason, playerLogTail } from './playback-gate.mjs';

test('a run that restarted the clip and logged stats is valid', () => {
  assert.equal(playbackInvalidReason({ plays: 34, samples: 67 }), null);
});

test('BAD-790 Full runs 2-3: one play, no stats => invalid', () => {
  const r = playbackInvalidReason({ plays: 1, samples: 0 });
  assert.match(r, /^playback: /);
  assert.match(r, /no \[player:stats\]/);
  assert.match(r, /started 1 time/);
});

test('plays <= 1 is invalid even with stats (played, then stalled)', () => {
  assert.match(playbackInvalidReason({ plays: 1, samples: 3 }), /started 1 time/);
  assert.match(playbackInvalidReason({ plays: 0, samples: 3 }), /started 0 time/);
});

test('missing counts are invalid, not valid', () => {
  assert.notEqual(playbackInvalidReason({}), null);
});

test('mpvStats parses [player:stats] lines', () => {
  const log = 'x\n[player:stats] frame-drop-count=4 foo=1 render-ms-p50=25.5 render-ms-p95=56.1\n[player:cmd] load\n'
    + '[player:stats] frame-drop-count=0 render-ms-p50=20 render-ms-p95=30\n';
  assert.deepEqual(mpvStats(log), [{ drops: 4, p50: 25.5, p95: 56.1 }, { drops: 0, p50: 20, p95: 30 }]);
  assert.deepEqual(mpvStats(''), []);
});

test('playerLogTail keeps player lines only and blanks tokens', () => {
  const log = '[ui] hi\n[player:cmd] load http://h/x?a=1&X-Plex-Token=SECRET&b=2\n[player:events] pause\n';
  const t = playerLogTail(log);
  assert.equal(t.length, 2);
  assert.ok(!t.join('\n').includes('SECRET'));
  assert.match(t[0], /X-Plex-Token=<redacted>&b=2/);
});

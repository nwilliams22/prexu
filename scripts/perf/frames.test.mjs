// Frame-time summary: node --test scripts/perf/frames.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarise } from './frames.mjs';

test('intervals inside a burst are frames; gaps over gapMs split bursts', () => {
  // burst 1: 5 updates 16 ms apart; 2 s still; burst 2: 3 updates 40 ms apart
  const ts = [0, 16, 32, 48, 64, 2064, 2104, 2144];
  const s = summarise(ts);
  assert.equal(s.updates, 8);
  assert.equal(s.bursts, 2);
  assert.equal(s.frames, 6); // 4 + 2, the 2000 ms gap is not a frame
  assert.equal(s.frameMs.max, 40);
  assert.equal(s.frameMs.p50, 16);
  assert.equal(s.slowPct.over33_3, 33.3);
  assert.equal(s.activeS, 0.1); // 4*16 + 2*40 = 144 ms
});

test('no updates and a single update are empty, not errors', () => {
  assert.equal(summarise([]).frames, 0);
  assert.equal(summarise([]).fpsActive, null);
  const one = summarise([5]);
  assert.equal(one.bursts, 1);
  assert.equal(one.frameMs.p95, null);
});

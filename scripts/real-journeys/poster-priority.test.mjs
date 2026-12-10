import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizePosterLog } from './poster-priority.mjs';

test('separates on-screen requests from stale ones after the stop', () => {
  const numberByKey = new Map([['1', 1], ['2', 2], ['3', 3]]);
  const metrics = { fastStartAt: 0, stopAt: 100, slowStartAt: 1000, slowEndAt: 2000, stopVisibleNumbers: [3] };
  const events = [
    { event: 'start', at: 10, key: '1' }, { event: 'start', at: 20, key: '2' },
    { event: 'end', at: 150, key: '1' }, { event: 'abort', at: 160, key: '2' },
    { event: 'start', at: 170, key: '3' }, { event: 'end', at: 300, key: '3' },
    { event: 'start', at: 1500, key: '1' }, { event: 'end', at: 1600, key: '1' },
  ];
  const s = summarizePosterLog(events, metrics, numberByKey);
  assert.equal(s.started, 4);
  assert.equal(s.maxLive, 2);
  assert.deepEqual(s.fast, { started: 2, ended: 0, aborted: 0 });
  assert.equal(s.afterStop.endedOffScreenBeforeLastVisible, 1);
  assert.equal(s.afterStop.aborted, 1);
  assert.equal(s.afterStop.lastOnScreenEndMs, 200);
  assert.deepEqual(s.normal, { started: 1, ended: 1, aborted: 0 });
});

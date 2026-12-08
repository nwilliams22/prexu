/**
 * Summarise the proxy's poster request log against what the driver saw on
 * screen (BAD-707). Events carry only a rating key, requested width and time.
 */
export function summarizePosterLog(events, metrics, numberByKey) {
  const visible = new Set(metrics?.stopVisibleNumbers ?? []);
  const isVisible = e => visible.has(numberByKey.get(e.key));
  const within = (e, from, to) => e.at >= from && (to === undefined || e.at < to);
  const count = (list, event) => list.filter(e => e.event === event).length;
  let live = 0, maxLive = 0;
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    live += e.event === 'start' ? 1 : -1;
    maxLive = Math.max(maxLive, live);
  }
  const out = {
    started: count(events, 'start'), ended: count(events, 'end'), aborted: count(events, 'abort'),
    distinctItems: new Set(events.map(e => e.key)).size, maxLive,
  };
  if (!metrics?.stopAt) return out;
  const fast = events.filter(e => within(e, metrics.fastStartAt, metrics.stopAt));
  out.fast = { started: count(fast, 'start'), ended: count(fast, 'end'), aborted: count(fast, 'abort') };
  const after = events.filter(e => within(e, metrics.stopAt, metrics.slowStartAt));
  const visibleEnds = after.filter(e => e.event === 'end' && isVisible(e));
  const lastVisibleEnd = visibleEnds.length ? Math.max(...visibleEnds.map(e => e.at)) : undefined;
  out.afterStop = {
    started: count(after, 'start'),
    startedOffScreen: after.filter(e => e.event === 'start' && !isVisible(e)).length,
    ended: count(after, 'end'),
    aborted: count(after, 'abort'),
    endedOnScreen: visibleEnds.length,
    // Requests for items that were no longer on screen, finishing before the
    // last on-screen poster did: the queue the visible posters waited behind.
    endedOffScreenBeforeLastVisible: lastVisibleEnd === undefined ? 0
      : after.filter(e => e.event === 'end' && !isVisible(e) && e.at <= lastVisibleEnd).length,
    lastOnScreenEndMs: lastVisibleEnd === undefined ? null : lastVisibleEnd - metrics.stopAt,
  };
  // Fast-scroll requests by where their item was when the request started:
  // behind (already scrolled past), on screen, or ahead of the viewport.
  // Grid index = title number - 1 (the fixture sorts by its zero-padded number).
  const ranges = metrics.fastRanges ?? [];
  if (ranges.length) {
    const where = { behind: 0, onScreen: 0, ahead: 0 };
    for (const e of fast.filter(e => e.event === 'start')) {
      const range = [...ranges].reverse().find(r => r[0] <= e.at) ?? ranges[0];
      const index = (numberByKey.get(e.key) ?? NaN) - 1;
      if (index < range[1]) where.behind++; else if (index > range[2]) where.ahead++; else where.onScreen++;
    }
    out.fast.startedWhere = where;
  }
  if (metrics.slowStartAt) {
    const slow = events.filter(e => within(e, metrics.slowStartAt, metrics.slowEndAt));
    out.normal = { started: count(slow, 'start'), ended: count(slow, 'end'), aborted: count(slow, 'abort') };
  }
  return out;
}

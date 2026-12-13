import { expect, test } from '@playwright/test';
import { compareFrom, interrupt, observe, tracks, initialHistory, MAX_POINTS } from '../src/lib/keel-history';
import { changes, markerSeconds, WINDOW } from '../src/lib/keel-types';
import { projectRoster } from '../src/lib/keel-model';
import { at, sample, card, ready } from './keel-sample';

const a = card('a'),
  b = card('b');
const model = (cards = [a], time = at, asks: ReturnType<typeof ready>[] = []) =>
  projectRoster(sample(cards, asks), time);
const first = () => observe(initialHistory(), model(), at);

test('a subsecond update leaves End reachable and the exact boundary excludes it', () => {
  const now = at + 120;
  const next = observe(first(), model([{ ...a, chip: 'blocked' }], now), now);
  const series = tracks(next, now).get(a.id);
  expect(markerSeconds(now, at)).toBe(1799);
  expect(markerSeconds(now, now - 1)).toBe(1799);
  expect(markerSeconds(now, now)).toBe(1800);
  expect(markerSeconds(now, now - WINDOW)).toBe(0);
  expect(changes(series, at)).toHaveLength(1);
  expect(changes(series, now)).toHaveLength(0);
});

test('a first read has no backfill and heartbeat, context or lease churn makes no tick', () => {
  const data = first();
  const updated = { ...a, ctxPct: 99, heartbeatSecondsAgo: 11, liveSecondsAgo: 0, stateAgeSeconds: 0 };
  const second = observe(data, model([updated], at + 5000), at + 5000);
  const s = tracks(second, at + 5000).get(a.id)!;
  expect(s.events).toHaveLength(1);
  expect(s.events[0].at).toBe(at);
  expect(changes(s, at - 1)).toHaveLength(0);
  expect(s.until).toBe(at + 5000);
  expect(compareFrom(second, null, at + 5000).at).toBe(at);
});
test('only strict changes after the mark count, presence and number of asks both matter', () => {
  const asked = observe(first(), model([a], at + 5000, [ready(a, 20)]), at + 5000);
  const next = observe(asked, model([a], at + 10000, [{ ...ready(a, 25), openAsks: 3 }]), at + 10000);
  const events = tracks(next, at + 10000).get(a.id)!;
  expect(changes(events, at + 4999)).toHaveLength(2);
  expect(changes(events, at + 5000)).toHaveLength(1);
  expect(changes(events, at + 10000)).toHaveLength(0);
  expect(changes(events, at - 1)).toHaveLength(2);
});
test('roster loss creates a gap, never a departure. Recovery shows net difference only', () => {
  const interrupted = interrupt(first(), 'error');
  const track = tracks(interrupted, at + 30000).get(a.id)!;
  expect(track.until).toBe(at);
  expect(track.gaps).toEqual([{ start: at, end: at + 30000 }]);
  expect(track.events).toHaveLength(1);
  const recovered = observe(interrupted, model([{ ...a, chip: 'blocked' }], at + 40000), at + 40000);
  const point = tracks(recovered, at + 40000)
    .get(a.id)!
    .events.at(-1)!;
  expect(point.gap).toBe(true);
  expect(point.text).toContain('Working');
  expect(point.text).toContain('Blocked');
  expect(point.at).toBe(at + 40000);
  expect(recovered.entries.get(a.id)?.left).toBe(false);
});
test('an unchanged gap stays hatched. Resuming anchors the marker before hiding', () => {
  const paused = interrupt(first(), 'hidden');
  const recovered = observe(paused, model([a], at + 75000), at + 75000);
  expect(recovered.resumeAt).toBe(at);
  expect(tracks(recovered, at + 75000).get(a.id)?.gaps).toHaveLength(1);
  expect(changes(tracks(recovered, at + 75000).get(a.id), at)).toHaveLength(0);
  expect(compareFrom(recovered, at, at + 75000).at).toBe(at);
});
test('return after a long break keeps the before and after summary outside the plot', () => {
  const paused = interrupt(first(), 'hidden');
  const t = at + WINDOW + 31000;
  const restored = observe(paused, model([{ ...a, chip: 'blocked' }, b], t), t);
  expect(restored.breakSummary?.changes).toHaveLength(2);
  expect(restored.breakSummary?.start).toBe(at);
  expect(tracks(restored, t).get(a.id)?.events[0].at).toBe(t);
  expect(compareFrom(restored, at, t).clamped).toBe(true);
});
test('only healthy input can add or remove identities. Expired departures are discarded', () => {
  const joined = observe(first(), model([a, b], at + 1000), at + 1000);
  expect(joined.entries.get(b.id)?.events.at(-1)?.text).toContain('Appeared');
  let left = observe(joined, model([b], at + 6000), at + 6000);
  expect(left.entries.get(a.id)?.events.at(-1)?.text).toBe('Left live view');
  expect(left.entries.get(a.id)?.left).toBe(true);
  expect(tracks(left, at + 10000).get(a.id)?.until).toBe(at + 6000);
  left = observe(left, model([b], at + WINDOW + 7000), at + WINDOW + 7000);
  expect(left.entries.has(a.id)).toBe(false);
});
test('many transitions are bounded, old and duplicate receipts cannot move the clock backwards', () => {
  let h = first();
  for (let n = 1; n <= MAX_POINTS + 25; n++) {
    const t = at + n * 1000;
    h = observe(h, model([{ ...a, planDone: n % 4 }], t), t);
  }
  expect(h.entries.get(a.id)!.events.length).toBeLessThanOrEqual(MAX_POINTS);
  expect(observe(h, model(), at)).toBe(h);
  expect(observe(h, model(), h.latest!)).toBe(h);
});
test('stable lane membership ignores ordering, a changed identity creates an event', () => {
  const lanes = [
    { id: 'alpha', leaseSecondsLeft: 155, title: null, claimedAtEpoch: null },
    { id: 'beta', leaseSecondsLeft: 55, title: null, claimedAtEpoch: null },
  ];
  const h = observe(initialHistory(), model([{ ...a, lanes }]), at);
  const h2 = observe(
    h,
    model([{ ...a, lanes: [...lanes].reverse().map((l) => ({ ...l, leaseSecondsLeft: 1 })) }]),
    at + 5000,
  );
  expect(changes(tracks(h2, at + 5000).get(a.id), at)).toHaveLength(0);
  const h3 = observe(h2, model([a]), at + 10000);
  expect(changes(tracks(h3, at + 10000).get(a.id), at)).toHaveLength(1);
});

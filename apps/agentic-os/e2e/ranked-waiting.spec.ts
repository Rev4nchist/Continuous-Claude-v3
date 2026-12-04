import { expect, test } from '@playwright/test';

import { heatOf, rankWaiting } from '../src/lib/ranked-waiting';
import type { WaitingGroup, WaitingItem, WaitingList } from '../src/lib/waiting-list';

/**
 * Card agentic-os-ranked-list (card 2 of the nine, design round 2, Dave's taps 2026-12-03): the ranked list model of the new Ready-for-Dave list.
 * Pure function over the WaitingList that buildWaitingList makes: no server, no database, no page.
 *
 * Dave's rule: band, then age. P0 before P1 before P2 before no band. Within a band the oldest ask first. Inside "no band" the groups keep
 * their order (lane asks, open taps, Finish Line decisions). Heat: 1 tick from 7 days, 2 ticks from 14 days.
 *
 * Ways the unit can fail (one test each):
 *   1 the order is not band first, then oldest first
 *   2 inside "no band" the groups are mixed up, or an item with no age sorts before one with an age
 *   3 two asks of the same band and age swap places between runs (the order must be stable)
 *   4 the heat steps are off by one (6, 7, 13, 14 days) or a missing, negative or NaN age gets a tick
 *   5 a band cell shows the wrong count or the wrong oldest age
 *   6 a lane export that was not read makes the P0, P1 and P2 cells say "0" instead of "not checked"
 *   7 a band value the page does not know ("P3", "p1", "") drops the ask instead of listing it under no band
 *   8 the ranked list loses or doubles an item, or its total differs from the list total
 *   9 ranking changes the list it was given
 *   10 140 lanes: the counts are right and the call is fast
 */

const item = (id: string, band: string | null, ageDays: number | null): WaitingItem => ({ id, title: `Title of ${id}`, band, ageDays });
const group = (id: WaitingGroup['id'], items: WaitingItem[], checked = true): WaitingGroup => ({ id, title: id, checked, items });
const list = (lane: WaitingItem[], taps: WaitingItem[] = [], decisions: WaitingItem[] = [], laneChecked = true): WaitingList => {
  const groups = [group('lane-asks', lane, laneChecked), group('open-taps', taps), group('finish-decisions', decisions)];
  return { groups, total: groups.reduce((n, g) => (g.checked ? n + g.items.length : n), 0) };
};
const ids = (l: WaitingList) => rankWaiting(l).items.map((i) => i.id);

test('1 band first, then the oldest ask first', () => {
  const l = list([item('p2-old', 'P2', 30), item('p1-new', 'P1', 1), item('p0-mid', 'P0', 9), item('p1-old', 'P1', 20), item('p0-old', 'P0', 24)]);
  expect(ids(l)).toEqual(['p0-old', 'p0-mid', 'p1-old', 'p1-new', 'p2-old']);
});

test('2 no band: lane asks, then open taps, then decisions; an ask with no age comes after one with an age', () => {
  const l = list(
    [item('lane-none-aged', null, 3), item('lane-none-noage', null, null), item('lane-p2', 'P2', 1)],
    [item('tap-1', null, null)],
    [item('dec-1', null, null)],
  );
  expect(ids(l)).toEqual(['lane-p2', 'lane-none-aged', 'lane-none-noage', 'tap-1', 'dec-1']);
});

test('3 equal band and age keep the order of the list', () => {
  const l = list([item('a', 'P1', 5), item('b', 'P1', 5), item('c', 'P1', 5)]);
  expect(ids(l)).toEqual(['a', 'b', 'c']);
  expect(ids(l)).toEqual(['a', 'b', 'c']);
});

test('4 heat: none under 7 days, one tick from 7, two ticks from 14, none for a missing or bad age', () => {
  expect([0, 6, 7, 13, 14, 29].map(heatOf)).toEqual([0, 0, 1, 1, 2, 2]);
  expect([null, -3, Number.NaN, Number.POSITIVE_INFINITY].map((a) => heatOf(a as number | null))).toEqual([0, 0, 0, 0]);
  const ranked = rankWaiting(list([item('x', 'P0', 14), item('y', 'P0', 7), item('z', 'P0', 2)]));
  expect(ranked.items.map((i) => i.heat)).toEqual([2, 1, 0]);
});

test('5 band cells carry the count and the oldest age', () => {
  const l = list([item('a', 'P0', 24), item('b', 'P0', 9), item('c', 'P1', 4), item('d', null, 2)], [item('t', null, null)], [item('f', null, null)]);
  const cells = rankWaiting(l).cells;
  expect(cells.map((c) => c.cell)).toEqual(['P0', 'P1', 'P2', 'NB']);
  expect(cells[0]).toMatchObject({ label: 'P0', checked: true, count: 2, oldestDays: 24 });
  expect(cells[1]).toMatchObject({ count: 1, oldestDays: 4 });
  expect(cells[2]).toMatchObject({ checked: true, count: 0, oldestDays: null });
  expect(cells[3]).toMatchObject({ label: 'No band', count: 3, oldestDays: null });
  expect(rankWaiting(l).noBandParts).toEqual({ 'lane-asks': 1, 'open-taps': 1, 'finish-decisions': 1 });
});

test('6 a lane export that was not read makes the band cells "not checked", never zero', () => {
  const l = list([], [item('t', null, null)], [], false);
  const ranked = rankWaiting(l);
  expect(ranked.cells.slice(0, 3).map((c) => c.checked)).toEqual([false, false, false]);
  expect(ranked.cells[3]).toMatchObject({ checked: true, count: 1 });
  expect(ranked.unchecked).toEqual(['lane-asks']);
  expect(ranked.noBandParts['lane-asks']).toBeNull();
});

test('7 an unknown band value is listed under no band, not dropped', () => {
  const l = list([item('p3', 'P3', 4), item('lower', 'p1', 4), item('empty', '', 4), item('ok', 'P1', 4)]);
  const ranked = rankWaiting(l);
  expect(ranked.items.map((i) => i.id)).toEqual(['ok', 'p3', 'lower', 'empty']);
  expect(ranked.items.filter((i) => i.cell === 'NB').map((i) => i.id)).toEqual(['p3', 'lower', 'empty']);
  expect(ranked.cells[3].count).toBe(3);
});

test('8 every item appears once and the total is the total of the list', () => {
  const l = list([item('a', 'P0', 3), item('b', null, null)], [item('t1', null, null), item('t2', null, null)], [item('f', null, null)]);
  const ranked = rankWaiting(l);
  expect(ranked.items).toHaveLength(5);
  expect(new Set(ranked.items.map((i) => i.id)).size).toBe(5);
  expect(ranked.total).toBe(l.total);
  expect(ranked.items.find((i) => i.id === 't2')?.group).toBe('open-taps');
});

test('9 ranking leaves the given list as it was', () => {
  const l = list([item('late', 'P2', 1), item('early', 'P0', 9)]);
  const before = JSON.stringify(l);
  rankWaiting(l);
  expect(JSON.stringify(l)).toBe(before);
});

test('10 140 lanes: right counts, in well under a second', () => {
  const lanes: WaitingItem[] = [];
  for (let i = 0; i < 140; i++) lanes.push(item(`lane-${i}`, i < 4 ? 'P0' : i < 26 ? 'P1' : 'P2', (i * 7) % 30));
  const started = performance.now();
  const ranked = rankWaiting(list(lanes));
  expect(performance.now() - started).toBeLessThan(250);
  expect(ranked.cells.map((c) => c.count)).toEqual([4, 22, 114, 0]);
  expect(ranked.items).toHaveLength(140);
  const ages = ranked.items.filter((i) => i.cell === 'P1').map((i) => i.ageDays as number);
  expect(ages).toEqual([...ages].sort((a, b) => b - a));
});

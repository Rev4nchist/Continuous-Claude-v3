/**
 * kanban-place.test -- the card helpers of kanban-place.mjs, and board-columns.mjs: the one rule that says in which column of the board an open card sits, and why.
 *
 * How the rule can fail, one test each:
 *   - a card is in no column or in two (the totals stop adding up)
 *   - a deferred card (the later list) sits in Blocked or in Waiting on Dave and hides the real ones
 *   - a parked card (state review) is not in Next, so planned work is hidden again
 *   - Waiting on Dave takes a card that does not ask Dave: the seat's "/compact" wait, "Needs Dave: no", an old ask kept after a park or a kanban note
 *   - a blocked card has no reason, or shows the wrong one (open dependency, WAITS ON text, last blocked reason, in that order)
 *   - an active card that nobody holds shows as current work
 *   - the run order does not win over the state: a held (active) card that waits its turn stays in In progress, or a card marked now stays in Next
 *   - the order keeps a done or blocked card in Next, or a repeated or unknown id breaks the numbering
 *   - the claimable count differs from what lane.mjs next offers
 *   - an old row shape (no waits_on key, no held_now, no note) throws
 *   - the SQL reads the reason of a park, of another board, or of a done lane
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_COLUMNS, ORDER_STALE_HOURS, askOf, blockedReasonSql, columnOf, isClaimable, isDeferred, orderFromEvent, orderLine, placeBoard } from './board-columns.mjs';
import { boardMismatch, boardWriteKind } from './kanban-place.mjs';
import * as place from './kanban-place.mjs';

// ---- the board guard and the write kind (the page save) ---------------------------------

test('boardMismatch: a doc stamped with another board is foreign; the same board, no stamp and no doc are fine', () => {
  assert.equal(boardMismatch({ board: 'zz-a', columns: {} }, 'zz-b'), true);
  assert.equal(boardMismatch({ board: 'zz-a', columns: {} }, 'zz-a'), false);
  // An old doc has no board field: it is allowed, and the next save stamps it.
  assert.equal(boardMismatch({ columns: {}, updatedAt: 'x' }, 'zz-a'), false);
  for (const doc of [null, undefined, 'junk', 7]) assert.equal(boardMismatch(doc, 'zz-a'), false);
});

test('boardMismatch fails closed on a stamp that is not a board key (null, number, empty, other case)', () => {
  for (const stamp of [null, 7, '', 'ZZ-A', ['zz-a'], {}]) assert.equal(boardMismatch({ board: stamp }, 'zz-a'), true, JSON.stringify(stamp));
});

test('boardWriteKind: update when a doc exists (it keeps appliedColumns and syncedAt), set only when there is none', () => {
  assert.equal(boardWriteKind({ columns: {} }), 'update');
  assert.equal(boardWriteKind({}), 'update');
  for (const doc of [null, undefined]) assert.equal(boardWriteKind(doc), 'set');
});

// The Done chip. Read through the namespace so a missing export fails one test, not the whole file.
const NOW = '2026-11-06T10:00:00.000Z';
const BEFORE = '2026-11-06T09:00:00.000Z';
const AFTER = '2026-11-06T11:00:00.000Z';

test('doneChip: shows only for a pending done card on a lane that is not done yet', () => {
  assert.equal(place.doneChip({ status: 'done', updatedAt: NOW }, 'ready'), true, 'pending done on an open lane');
  assert.equal(place.doneChip({ status: 'done', updatedAt: NOW, syncedAt: BEFORE }, 'backlog'), true, 'edited after the sync is pending');
});

test('doneChip: not after the sync, not on a done lane, not for another status, not without a doc', () => {
  assert.equal(place.doneChip({ status: 'done', updatedAt: NOW, syncedAt: AFTER }, 'ready'), false, 'synced');
  assert.equal(place.doneChip({ status: 'done', updatedAt: NOW }, 'done'), false, 'lane already done');
  assert.equal(place.doneChip({ status: 'ready', updatedAt: NOW }, 'backlog'), false, 'another status');
  assert.equal(place.doneChip({ status: null, updatedAt: NOW }, 'ready'), false, 'status null after Undo');
  assert.equal(place.doneChip(null, 'ready'), false);
  assert.equal(place.doneChip(undefined, 'ready'), false);
});

// ---- the columns (board-columns.mjs) ---------------------------------------------------------------

const L = (id, state, o = {}) => ({ id, state, priority: 50, band: 'P2', note: null, waits_on: [], held_now: state === 'active', ...o });
const CUT = '2027 later list (Dave cut list 12-17)';
const col = (lane, order = null) => columnOf(lane, order).column;

test('the five open columns, In progress first and Later last', () => {
  assert.deepEqual(BOARD_COLUMNS.map(([k]) => k), ['progress', 'next', 'waiting', 'blocked', 'later']);
  assert.equal(new Map(BOARD_COLUMNS).get('blocked'), 'Blocked');
});

test('each state goes to its column with no run order', () => {
  assert.equal(col(L('a', 'active')), 'progress');
  assert.equal(col(L('r', 'ready')), 'next');
  assert.equal(col(L('v', 'review')), 'next');
  assert.equal(col(L('b', 'blocked')), 'blocked');
  assert.equal(col(L('k', 'backlog')), 'later');
});

test('a deferred card goes to Later, by its last blocked reason or by its note, also when the note asks Dave', () => {
  assert.equal(col(L('a', 'blocked', { blocked_reason: CUT })), 'later');
  assert.equal(col(L('b', 'blocked', { blocked_reason: 'later: after the January review' })), 'later');
  assert.equal(col(L('c', 'blocked', { note: 'Seeded 11-05. | 11-11 seat: deferred: the trigger that brings this lane back' })), 'later');
  assert.equal(col(L('d', 'blocked', { blocked_reason: CUT, note: 'Needs Dave: approve 60 runs' })), 'later');
  assert.equal(columnOf(L('a', 'blocked', { blocked_reason: CUT })).deferred, true);
});

test('deferred needs state blocked, and "later" inside a sentence is not the marker', () => {
  assert.equal(isDeferred(L('a', 'review', { note: 'deferred: x' })), false);
  assert.equal(isDeferred(L('b', 'blocked', { blocked_reason: 'prove on a heavy day later' })), false);
  assert.equal(columnOf(L('k', 'backlog')).deferred, false);
});

test('a "deferred:" in the middle of a note is not the marker, and a note that waits on something now is not deferred', () => {
  assert.equal(col(L('a', 'blocked', { note: 'Deferred: 2 low findings. WAITS ON: Dave picks A or B' })), 'waiting');
  assert.equal(col(L('b', 'blocked', { note: 'WAITS ON: load proof. Fixes deferred: two' })), 'blocked');
  assert.equal(col(L('c', 'blocked', { note: 'review done, two findings deferred: x and y' })), 'blocked');
  assert.equal(col(L('d', 'blocked', { note: 'DEFERRED: Dave 2026-12-21 in session: later list. NEXT when he reopens it: resume' })), 'later');
  assert.equal(col(L('e', 'blocked', { note: 'Needs Dave: Approve 60 runs. | 11-11 seat: deferred: the trigger' })), 'later', 'the review engine cards');
  assert.equal(col(L('f', 'blocked', { note: 'WAITS ON: Dave picks', blocked_reason: CUT })), 'later', 'the cut list is a decision, a note is not');
});

test('Waiting on Dave: the ask is read from the note, cut before NEXT', () => {
  assert.equal(askOf(L('a', 'review', { note: "PR 1153 ready. WAITS ON: Dave's pick and Land tap. NEXT: land." })), "Dave's pick and Land tap.");
  assert.equal(askOf(L('b', 'blocked', { note: 'Needs Dave: Approve ~60 Cursor runs (P4).' })), 'Approve ~60 Cursor runs (P4).');
  assert.equal(askOf(L('c', 'blocked', { note: 'Waiting on Dave (kanban) || before: old' })), 'Marked on the board as waiting on Dave');
  assert.equal(askOf(L('d', 'backlog', { remind_state: 'needs_dave' })), 'A reminder that needs Dave');
  for (const s of ['active', 'review', 'blocked', 'backlog', 'ready']) assert.equal(col(L('x', s, { note: 'WAITS ON: Dave picks A or B' })), 'waiting', s);
});

test('Waiting on Dave: a wait that is not an ask stays out', () => {
  for (const note of ['WAITS ON: Dave /compact.', 'WAITS ON: Dave typing /compact', 'WAITS ON: seat SLOT word, then Dave', 'WAITS ON: auto /compact (ctx-cycle)', 'Needs Dave: no', 'Needs Dave: none.', 'Needs Dave: n/a', 'Needs Dave: no; MS: x', 'Dave said yes 12-06', null]) {
    assert.equal(askOf(L('a', 'active', { note })), null, String(note));
  }
});

test('an ask that starts with "No" is an ask; a blocked "WAITS ON: nothing" shows the blocked reason', () => {
  assert.equal(askOf(L('a', 'blocked', { note: 'Needs Dave: No PR until you pick A or B' })), 'No PR until you pick A or B');
  assert.equal(columnOf(L('b', 'blocked', { note: 'WAITS ON: nothing. NEXT: x', blocked_reason: 'the real reason' })).why, 'the real reason');
});

test('Waiting on Dave: an ask in the text kept after a park or a kanban note is history', () => {
  assert.equal(askOf(L('a', 'review', { note: 'PARKED until Tue 12-22 17:56 CST -- seat slot word || PR open. WAITS ON: Dave taps Land.' })), null);
  assert.equal(askOf(L('b', 'review', { note: 'PARKED until Tue 12-22 17:56 CST -- WAITS ON: Dave login || old' })), 'Dave login');
  assert.equal(askOf(L('c', 'blocked', { note: 'Dave (kanban): do it || before: WAITS ON: Dave picks' })), null);
});

test('a blocked card shows one reason: the open dependency, else WAITS ON, else the last blocked reason, else that none is recorded', () => {
  const why = (o) => columnOf(L('a', 'blocked', o)).why;
  assert.equal(why({ waits_on: ['x', 'y'], note: 'WAITS ON: z', blocked_reason: 'r' }), 'Waits on x, y');
  assert.equal(why({ note: 'WAITS ON: load proof. NEXT: run it', blocked_reason: 'r' }), 'load proof.');
  assert.equal(why({ blocked_reason: 'code landed; load proof not met' }), 'code landed; load proof not met');
  assert.equal(why({}), 'No reason recorded');
  assert.ok(why({ blocked_reason: 'x'.repeat(900) }).length <= 200, 'a long reason is cut');
});

test('an active card with no live holder is Blocked and says so; a missing held_now counts as held', () => {
  const r = columnOf(L('a', 'active', { held_now: false }));
  assert.equal(r.column, 'blocked');
  assert.match(r.why, /No live session/);
  const old = L('b', 'active'); delete old.held_now;
  assert.equal(col(old), 'progress');
});

test('the run order wins over the state: a held card that waits its turn is in Next, a card marked now is in In progress', () => {
  const order = { now: ['run'], next: ['held', 'parked', 'idle'] };
  assert.equal(col(L('run', 'review'), order), 'progress');
  assert.deepEqual([columnOf(L('held', 'active'), order).column, columnOf(L('held', 'active'), order).place], ['next', 1]);
  assert.equal(columnOf(L('parked', 'review'), order).place, 2);
  assert.equal(col(L('idle', 'active', { held_now: false }), order), 'next', 'a planned card whose session sleeps is still planned');
  assert.equal(col(L('other', 'active'), order), 'progress', 'an active card that is not in the order stays');
});

test('a card marked now whose session is gone is Blocked, not current work; a parked card marked now has no lease test', () => {
  const order = { now: ['dead', 'parked'], next: [] };
  assert.equal(col(L('dead', 'active', { held_now: false }), order), 'blocked');
  assert.match(columnOf(L('dead', 'active', { held_now: false }), order).why, /No live session/);
  assert.equal(col(L('parked', 'review', { held_now: false }), order), 'progress');
});

test('the order never puts a blocked or a Dave card in Next, and never revives a done one', () => {
  const order = { now: [], next: ['b', 'd', 'x', 'n'] };
  const p = placeBoard([L('b', 'blocked'), L('d', 'review', { note: 'WAITS ON: Dave picks' }), L('x', 'done'), L('n', 'review')], order);
  assert.deepEqual(p.columns.next, ['n']);
  assert.equal(p.facts.get('n').place, 1, 'places are counted over the cards that are shown');
  assert.deepEqual(p.columns.blocked, ['b']);
  assert.deepEqual(p.columns.waiting, ['d']);
  assert.equal(p.facts.has('x'), false);
});

test('Next lists the run order first, then parked and ready cards by band; a repeated or unknown id takes no place', () => {
  const lanes = [L('p2', 'review', { band: 'P2' }), L('p1', 'ready', { band: 'P1' }), L('o1', 'active'), L('o2', 'review')];
  const p = placeBoard(lanes, { now: [], next: ['ghost', 'o2', 'o2', 'o1'] });
  assert.deepEqual(p.columns.next, ['o2', 'o1', 'p1', 'p2']);
  assert.deepEqual(p.columns.next.map((id) => p.facts.get(id).place), [1, 2, null, null]);
});

test('Later lists the cards that can start first, then the deferred ones', () => {
  const p = placeBoard([L('d', 'blocked', { band: 'P0', blocked_reason: CUT }), L('k', 'backlog', { band: 'P2' })], null);
  assert.deepEqual(p.columns.later, ['k', 'd']);
  assert.equal(p.deferred, 1);
});

test('every open card is in exactly one column, over every state, note, reason, holder and order', () => {
  const lanes = [];
  let n = 0;
  for (const state of ['backlog', 'ready', 'active', 'blocked', 'review', 'done', 'weird']) {
    for (const note of [null, 'WAITS ON: Dave picks', 'WAITS ON: seat', 'deferred: x']) {
      for (const blocked_reason of [null, CUT, 'x']) for (const held_now of [true, false, undefined]) lanes.push(L(`l${n++}`, state, { note, blocked_reason, held_now }));
    }
  }
  for (const order of [null, { now: ['l1', 'l40'], next: lanes.map((l) => l.id).filter((_, i) => i % 3 === 0) }]) {
    const p = placeBoard(lanes, order);
    const all = Object.values(p.columns).flat();
    assert.equal(all.length, lanes.filter((l) => l.state !== 'done').length);
    assert.equal(new Set(all).size, all.length);
  }
});

test('rows of an old shape do not throw', () => {
  assert.equal(columnOf({ id: 'a', state: 'blocked' }).column, 'blocked');
  assert.deepEqual(placeBoard([], null).columns, { progress: [], next: [], waiting: [], blocked: [], later: [] });
});

test('orderFromEvent reads the newest order row; junk, a cleared order and no row give null', () => {
  const at = new Date('2026-12-21T20:00:00Z');
  const row = { session_id: 's', occurred_at: at, detail: { now: ['a'], order: ['b', 7, ''], reason: 'tonight' } };
  assert.deepEqual(orderFromEvent(row), { now: ['a'], next: ['b'], reason: 'tonight', by: 's', at: at.toISOString() });
  for (const bad of [null, undefined, { detail: null }, { detail: {} }, { detail: { cleared: true, now: [], order: [] } }, { detail: { order: 'x' } }]) assert.equal(orderFromEvent(bad), null);
});

test('orderLine says that no order is set, or who set it and when, and turns stale after the limit', () => {
  const now = Date.parse('2026-12-22T20:00:00Z');
  assert.deepEqual(orderLine(null, now, ''), { text: 'No run order set. Shows parked and ready.', stale: false });
  const o = { now: [], next: ['a'], by: 's', at: '2026-12-22T19:00:00Z' };
  assert.equal(orderLine(o, now, 'Seat').stale, false);
  assert.match(orderLine(o, now, 'Seat').text, /^Run order by Seat, /);
  assert.equal(orderLine({ ...o, at: new Date(now - (ORDER_STALE_HOURS * 3600e3 + 1000)).toISOString() }, now, 'Seat').stale, true);
});

test('blockedReasonSql takes a plain alias only', () => {
  assert.match(blockedReasonSql('l'), /l\.id/);
  assert.throws(() => blockedReasonSql('l; drop table x'), /bad alias/);
});

test('isClaimable is the rule of lane.mjs next: ready or backlog, not held, no open dependency, not a reminder, not before its due time', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  const ok = (o, state = 'backlog') => isClaimable(L('a', state, o), now);
  assert.equal(ok({}), true);
  assert.equal(ok({}, 'ready'), true);
  for (const s of ['active', 'review', 'blocked', 'done']) assert.equal(ok({}, s), false, s);
  assert.equal(ok({ held_now: true }), false);
  assert.equal(ok({ waits_on: ['x'] }), false);
  assert.equal(ok({ track: 'reminders' }), false);
  assert.equal(ok({ due_at: '2026-12-23T00:00:00Z' }), false);
  assert.equal(ok({ due_at: '2026-12-21T00:00:00Z' }), true);
});

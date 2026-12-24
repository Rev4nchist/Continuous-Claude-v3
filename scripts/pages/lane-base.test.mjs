// Card pages-v2-data-run-export, step 4: one lane base for every number on Today and on Lane Progress, and parked lanes apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedSplit, isDroppedDone, isHeld, laneState, mapParkedIds, onLaterList } from './lane-base.mjs';

const AT = Date.parse('2026-12-23T14:15:16Z');
const lane = (id, o = {}) => ({ id, state: 'blocked', track: 'ops', held: false, later: false, ...o });
const LATER = '2026-12-24T00:00:00Z';
const ENDED = '2026-12-23T10:00:00Z';

test('LB1 map park list: the bullet lines of the Parked to 2027 section only, to the next section', () => {
  const map = ['## Waves', '- `w-one`', '## Parked to 2027 (Dave, 2026-12-05)', 'The `re-named-in-prose` lane is named here.', '- `re-a`', '', '- `re-b`', 'Not parked: `re-done`.', '## Shared contracts', '- `re-after`'].join('\n');
  assert.deepEqual([...mapParkedIds(map)], ['re-a', 're-b']);
  assert.equal(mapParkedIds('## Waves\n- `w-one`\n').size, 0);
  assert.equal(mapParkedIds(undefined).size, 0);
});

test('LB2 on the 2027 list: by its flag or by the map, never a done lane and never a lane that a session holds', () => {
  const ids = new Set(['mapped']);
  assert.equal(onLaterList(lane('a', { later: true }), ids, AT), true);
  assert.equal(onLaterList(lane('mapped', { state: 'backlog' }), ids, AT), true, 'the map parks a lane in any open state');
  assert.equal(onLaterList(lane('b'), ids, AT), false);
  assert.equal(onLaterList(lane('mapped', { state: 'done' }), ids, AT), false);
  assert.equal(onLaterList(lane('mapped', { held: true, lease_expires_at: LATER }), ids, AT), false, 'a held lane is in work');
});

test('LB3 held: an owner whose lease has not ended; the master card is kept apart', () => {
  assert.equal(isHeld(lane('a', { held: true, lease_expires_at: LATER }), AT), true);
  assert.equal(isHeld(lane('a', { held: true }), AT), true, 'no lease time: not known as ended');
  assert.equal(isHeld(lane('a', { held: true, lease_expires_at: ENDED }), AT), false);
  assert.equal(laneState(lane('a', { held: true, lease_expires_at: LATER }), AT), 'held', 'held wins over blocked');
  assert.equal(laneState(lane('a', { state: 'active', held: true, lease_expires_at: ENDED }), AT), 'active');
  assert.equal(laneState(lane('re-program', { held: true, lease_expires_at: LATER }), AT), 'master');
  assert.equal(laneState(lane('re-program', { state: 'done' }), AT), 'done');
});

test('LB4 blocked split: reminders, the master card and held lanes are out, and parked is apart from waiting', () => {
  const rows = [
    lane('parked-flag', { later: true }), lane('parked-map'), lane('stuck'), lane('stuck-ask', { dave_ask_at: '2026-12-20T10:00:00Z' }),
    lane('reminder', { track: 'reminders', later: true }), lane('re-program'), lane('held', { held: true, lease_expires_at: LATER }), lane('open', { state: 'ready' }),
  ];
  assert.deepEqual(blockedSplit(rows, new Set(['parked-map']), AT), { blocked: 4, on_list: 2, waiting: 2, waiting_no_ask: 1 });
});

test('LB5 dropped: the note of the done event starts with DROPPED, with or without the landed part', () => {
  assert.equal(isDroppedDone('x -> done (DROPPED: cut list 12-17) [reason: apply all]'), true);
  assert.equal(isDroppedDone('x -> done (merged 0123456789ab) (DROPPED: superseded)'), true);
  assert.equal(isDroppedDone('x -> done (merged 0123456789ab) (the DROPPED list is empty)'), false);
  assert.equal(isDroppedDone('x -> done (merged 0123456789ab)'), false);
  assert.equal(isDroppedDone(null), false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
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

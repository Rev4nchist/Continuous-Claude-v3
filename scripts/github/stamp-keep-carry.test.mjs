// The carry moves the stamp, the review pick and the Land tap: SK9 to SK11, SK22 to SK26, SK29.
// Part of the stamp-keep tests (card stamp-keep-test-speed). The shared helpers are in stamp-keep-fixture.mjs; the failure list is in stamp-keep.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { PR_BODY, CARD_FILE, BASE_TEXT, keep, KEY, PRICED, spec, stampPath, readText, tapRow, carrySetup, carry, bound } from './stamp-keep-fixture.mjs';
import * as Fixture from './stamp-keep-fixture.mjs';

// Card stamp-keep-carry-flake. SK9 and SK10 failed in the pre-pr github-tests suite (2026-12-21, 54 to 66 s a row against 14 s alone) with
// "git cannot list refs/replace/" and "the local fork/main ref (null) moved". Both are the in-lock deadline of the carry (IN_LOCK_DEADLINE_MS, 8 s)
// running out: the in-lock phase takes about 1.5 s alone, and a 1400 ms deadline gives the same text (.claudedocs/e2e-stamp-keep-carry-flake/).
// Production keeps 8 s. The fixture helpers give the rows a load-safe budget; a row that tests the deadline still sets its own.
test('SK-L1: the carry helpers give the in-lock phase a load-safe deadline, and a row can still set its own', async () => {
  assert.ok((Fixture.TEST_IN_LOCK_DEADLINE_MS ?? 0) >= 60_000, `the fixture in-lock deadline is ${Fixture.TEST_IN_LOCK_DEADLINE_MS} ms`);
  const { s } = await carrySetup();
  // CLI review of 103ed633: check the deadline the helpers really pass, not only the constant. Both helpers build their seams with carryDeps.
  assert.equal(Fixture.carryDeps?.(s).inLockDeadlineMs, Fixture.TEST_IN_LOCK_DEADLINE_MS, 'carryDeps does not pass the load-safe deadline');
  assert.equal(Fixture.carryDeps(s, { inLockDeadlineMs: 1 }).inLockDeadlineMs, 1, 'a row value must win over the default');
  for (const helper of [Fixture.carry, Fixture.dcall]) assert.match(String(helper), /deps: carryDeps\(s, deps\)/, `a helper builds its seams without carryDeps: ${String(helper).slice(0, 120)}`);
  const r = await carry(s, { inLockDeadlineMs: 1 });
  assert.equal(r.ok, false, 'an own 1 ms deadline must still win');
  assert.match(String(r.why), /deadline/);
});

test('SK9: the carry (folder only) moves the stamp and the unused review pick and Land tap to the new head', async () => {
  const { s, d, store, log } = await carrySetup();
  const before = JSON.parse(readText(stampPath(s.dir)));
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual([...r.carried].sort(), ['land', 'review']);
  const out = JSON.parse(readText(stampPath(s.dir)));
  assert.equal(out.head, s.newHead);
  assert.equal(out.kept_from, s.stampHead);
  assert.equal(out.kept_via, 'stamp-keep');
  assert.equal(out.at, before.at, 'the stamp time is not renewed');
  assert.deepEqual(out.results, before.results);
  for (const step of ['review', 'land']) {
    assert.ok(bound(d, step, s.newHead), `${step} is bound to the new head`);
    assert.equal(bound(d, step, s.stampHead), null, `${step} is gone from the old head`);
  }
  assert.ok(readText(store).length > 0 && readText(log).includes('"kind":"carry"'), 'one carry line is in the decision log');
});

test('SK9b: a carried pick and Land tap keep the card they name, so the land step still checks the text that Dave read (card prflow-one-tap, PR 2)', async () => {
  const { s, d } = await carrySetup();
  const card = `card:${'c'.repeat(64)}`;
  for (const step of ['review', 'land']) {
    assert.equal(d.offerWrite({ step, key: KEY, head: s.stampHead, spec: spec('Keep open'), tree: card, cwd: '/x' }).ok, true);
    assert.equal(d.decisionRecord({ step, key: KEY, head: s.stampHead, label: 'Keep open', entry: 'cli' }).ok, true);
  }
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  for (const step of ['review', 'land']) assert.equal(d.decisionRowRead({ step, key: KEY, head: s.newHead })?.tree, card, step);
});

test('SK10: open-pr, paid-round, cli-skip and a used row are not carried', async () => {
  const { s, d } = await carrySetup();
  const BRANCH = 'Rev4nchist/Continuous-Claude-v3@card';
  tapRow(d, { step: 'paid-round', head: s.stampHead, label: 'Keep open' });
  tapRow(d, { step: 'open-pr', key: BRANCH, head: s.stampHead, label: 'Keep open' });
  tapRow(d, { step: 'cli-skip', key: BRANCH, head: s.stampHead, label: 'Keep open' });
  assert.equal(d.decisionUse({ step: 'land', key: KEY, head: s.stampHead }).ok, true, 'the Land tap is used up before the carry');
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.carried, ['review'], 'only the unused review pick moves');
  assert.ok(d.decisionRead({ step: 'paid-round', key: KEY, head: s.stampHead }), 'the paid tap stays at the old head');
  assert.ok(d.decisionRead({ step: 'open-pr', key: BRANCH, head: s.stampHead }));
  assert.ok(d.decisionRead({ step: 'cli-skip', key: BRANCH, head: s.stampHead }));
  assert.equal(bound(d, 'land', s.newHead), null, 'a used row stays deleted');
});

test('SK10b: a not-ok predicate carries nothing and writes nothing (stamp, store and log are byte equal)', async () => {
  const { s, store, log } = await carrySetup({ mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') } });
  const files = [stampPath(s.dir), store, log]; // the log too (CodeRabbit stamp-keep.test.mjs:258): a refused carry appends nothing to it
  const before = files.map(readText);
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.deepEqual(files.map(readText), before);
  assert.equal(existsSync(log) ? readText(log).includes('"kind":"carry"') : false, false);
});

test('SK11: a second carry finds nothing to carry and writes nothing (stamp, store and log are byte equal)', async () => {
  const { s, store, log } = await carrySetup();
  assert.equal((await carry(s)).ok, true);
  const files = [stampPath(s.dir), store, log];
  const before = files.map(readText);
  const r = await carry(s);
  assert.equal(r.ok, true);
  assert.deepEqual(r.carried, []);
  assert.deepEqual(files.map(readText), before);
});

test('SK22: a priced review pick is never carried', async () => {
  const { s, d } = await carrySetup();
  tapRow(d, { step: 'review', head: s.stampHead, label: PRICED });
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  assert.equal(r.carried.includes('review'), false);
  assert.ok(bound(d, 'review', s.stampHead), 'the priced pick stays at the old head');
  assert.equal(bound(d, 'review', s.newHead), null);
});

test('SK23: a newer refusal and an open offer at the new head are not overwritten', async () => {
  const { s, d } = await carrySetup();
  tapRow(d, { step: 'land', head: s.newHead, label: 'Return to draft' });
  assert.equal(d.offerWrite({ step: 'review', key: KEY, head: s.newHead, spec: spec(), tree: 't'.repeat(40), cwd: '/x' }).ok, true);
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.carried, [], 'neither row is carried');
  assert.equal(bound(d, 'land', s.newHead).label, 'Return to draft');
  assert.ok(bound(d, 'review', s.stampHead) && bound(d, 'land', s.stampHead), 'the old rows stay where they were');
});

test('SK24: after a carry the old rows sit in a separate carries section, not in decisions; the log holds the carry line; every reader returns null for the old head', async () => {
  const { s, d, store, log } = await carrySetup();
  assert.equal((await carry(s)).ok, true);
  const raw = JSON.parse(readText(store));
  assert.equal(Object.keys(raw.carries ?? {}).length, 2, 'both old rows are kept in carries');
  assert.equal(Object.values(raw.decisions).some((r) => r.carried !== undefined), false, 'no carried mark inside decisions');
  const lines = readText(log).trim().split('\n').map((l) => JSON.parse(l));
  const c = lines.filter((l) => l.kind === 'carry');
  assert.equal(c.length, 1);
  assert.equal(c[0].from, s.stampHead);
  assert.equal(c[0].to, s.newHead);
  assert.equal(d.decisionRead({ step: 'review', key: KEY, head: s.stampHead }), null);
  assert.equal(d.decisionRowRead({ step: 'land', key: KEY, head: s.stampHead }), null);
  assert.equal(d.decisionUse({ step: 'land', key: KEY, head: s.stampHead }).ok, false);
  const taps = lines.filter((l) => l.kind === 'tap');
  assert.equal(taps.length, 2, 'the two original taps are still the only tap lines');
  assert.equal(taps.some((l) => l.head === s.newHead), false, 'a carry never writes a tap line at the new head');
  // The TS readers (decisionRows in decisions-store.ts, standing-open.ts) are covered by the vitest rows SK29 in decision-gate-app-repos.test.ts (GREEN step).
});

// One update() holds the re-check, the log line and the row move (critic 4), so the crash point is after the store and before the stamp rename.
// The re-run finds the rows at the new head, writes the stamp only, and dedupes the log line on (from, to).
test('SK25: a crash after the store update: the re-run writes the stamp, moves nothing twice and adds no second carry line', async () => {
  const { s, d, log } = await carrySetup();
  const r1 = await carry(s, { crashAfter: 'store' });
  assert.equal(r1.ok, false);
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.stampHead, 'the stamp was not written yet');
  const r2 = await carry(s);
  assert.equal(r2.ok, true, r2.why);
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.newHead);
  assert.ok(bound(d, 'review', s.newHead));
  assert.equal(readText(log).split('\n').filter((l) => l.includes('"kind":"carry"')).length, 1);
});

test('SK26: neither the stamp time nor the tap time is renewed', async () => {
  const { s, d } = await carrySetup();
  const row = d.decisionRowRead({ step: 'review', key: KEY, head: s.stampHead });
  assert.equal((await carry(s)).ok, true);
  const moved = d.decisionRowRead({ step: 'review', key: KEY, head: s.newHead });
  assert.equal(moved.tapAt, row.tapAt);
  assert.equal(moved.entry, row.entry);
  assert.equal(moved.at, row.at, 'the row time, which the prune ages on, is not renewed either');
});

test('SK29: no PR for the branch, or a PR whose head is neither the old nor the new head: not ok, nothing written', async () => {
  const { s, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const none = await carry(s, { findPr: () => null });
  assert.equal(none.ok, false);
  assert.match(none.why, /PR/);
  const other = await carry(s, { findPr: () => ({ number: 900, headSha: 'e'.repeat(40), body: PR_BODY }) });
  assert.equal(other.ok, false);
  assert.match(other.why, /head/i);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

// Tests for lib/decisions.mjs: the store of offers and decisions behind the pathway-flow-v2 questions.
// Run: node --test scripts/github/decisions.test.mjs
// Every test points CCV3_DECISIONS_FILE at a temp folder, so the live store under ~/.claude/state is never read or written.
//
// How the unit can fail, and the test that catches it:
//   a label that is not an exact label of the open offer records a decision (case, prefix, space, free text)  -> D1
//   a record with no offer, or for another step, key or head, is accepted                                      -> D2
//   a decision is read for another head, key or step than the one it was recorded for                           -> D3
//   decisionUse leaves the decision, so one tap pays twice                                                     -> D4
//   the offer stays open after a record, so a second answer overwrites the first tap                           -> D5
//   a tap on a question that was replaced meanwhile counts for the new question                                -> D23
//   a new offer keeps an old decision (no fresh tap), or resets the miss counter (the 2 re-asks never end)     -> D6
//   the miss counter stops at the wrong count, or survives a record                                            -> D7
//   two processes write at once and one update is lost                                                         -> D8
//   a corrupt store file crashes a read, or blocks every later write                                           -> D9
//   a malformed offer is stored                                                                                -> D10
//   an offer older than a week still counts                                                                    -> D11
//   the tree of a ship tap is read as a card, or the card of a tap is lost on the way                          -> D19
//   the push gate takes the tap on a card for a ship tap, or the other way round                               -> D20
//   the built gate of D20 writes its deny and crash rows into the guard log of the user                        -> D20
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULE = path.join(HERE, 'lib', 'decisions.mjs');
const load = () => import(pathToFileURL(MODULE).href);

const HEAD = 'a'.repeat(40);
const KEY = 'Rev4nchist/Continuous-Claude-v3#349';
const OPTIONS = [{ label: 'Land now (Recommended)', description: 'Runs land-pr.ps1.' }, { label: 'Keep open', description: 'Nothing runs.' }];
const spec = (options = OPTIONS) => ({ header: 'Land', question: 'Land it?', options });
const fresh = () => { process.env.CCV3_DECISIONS_FILE = path.join(mkdtempSync(path.join(os.tmpdir(), 'decisions-')), 'decisions.json'); return process.env.CCV3_DECISIONS_FILE; };
const triple = (over = {}) => ({ step: 'land', key: KEY, head: HEAD, ...over });
const offer = (d, over = {}) => d.offerWrite({ ...triple(), spec: spec(), tree: 't'.repeat(40), cwd: '/x', ...over });

test('D1: only an exact label of the open offer records', async () => {
  fresh();
  const d = await load();
  assert.equal(offer(d).ok, true);
  for (const bad of ['land now (Recommended)', 'Land now', 'Land now (Recommended) ', ' Land now (Recommended)', 'yes', '', 'Keep', 7, null, undefined]) {
    const r = d.decisionRecord({ ...triple(), label: bad });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(typeof r.reason, 'string');
  }
  assert.equal(d.decisionRead(triple()), null, 'nothing was recorded');
  assert.deepEqual(d.decisionRecord({ ...triple(), label: 'Keep open' }), { ok: true });
  assert.equal(d.decisionRead(triple()).label, 'Keep open');
});

test('D2: no offer, or an offer for another step, key or head, records nothing', async () => {
  fresh();
  const d = await load();
  assert.equal(d.decisionRecord({ ...triple(), label: 'Keep open' }).ok, false, 'no offer at all');
  offer(d);
  for (const over of [{ step: 'open-pr' }, { key: `${KEY}0` }, { head: 'b'.repeat(40) }]) {
    assert.equal(d.decisionRecord({ ...triple(over), label: 'Keep open' }).ok, false, JSON.stringify(over));
  }
  assert.equal(d.decisionRecord({ ...triple({ head: HEAD.toUpperCase() }), label: 'Keep open' }).ok, true, 'a head is compared without case');
});

test('D3: a decision is bound to its step, key and head', async () => {
  fresh();
  const d = await load();
  offer(d);
  d.decisionRecord({ ...triple(), label: 'Land now (Recommended)' });
  assert.equal(d.decisionRead(triple({ head: 'b'.repeat(40) })), null);
  assert.equal(d.decisionRead(triple({ key: 'x#1' })), null);
  assert.equal(d.decisionRead(triple({ step: 'review' })), null);
  const got = d.decisionRead(triple());
  assert.equal(got.label, 'Land now (Recommended)');
  assert.ok(!Number.isNaN(Date.parse(got.at)), 'at is an ISO time');
});

test('D4: decisionUse uses the decision up', async () => {
  fresh();
  const d = await load();
  offer(d);
  d.decisionRecord({ ...triple(), label: 'Land now (Recommended)' });
  assert.deepEqual(d.decisionUse(triple()), { ok: true });
  assert.equal(d.decisionRead(triple()), null);
  assert.equal(d.decisionUse(triple()).ok, false, 'nothing left to use');
});

test('D5: a record closes the offer, so a second answer cannot replace the first tap', async () => {
  fresh();
  const d = await load();
  offer(d);
  assert.equal(d.decisionRecord({ ...triple(), label: 'Land now (Recommended)' }).ok, true);
  assert.equal(d.decisionRecord({ ...triple(), label: 'Keep open' }).ok, false);
  assert.equal(d.decisionRead(triple()).label, 'Land now (Recommended)');
});

test('D23: a tap that names the question it answers is refused when another question took its place, and the new question stays open; with no name the tap records as before', async () => {
  fresh();
  const d = await load();
  const first = offer(d, { tree: `card:${'1'.repeat(64)}` });
  const second = offer(d, { tree: `card:${'2'.repeat(64)}` });
  const label = 'Land now (Recommended)';
  assert.deepEqual(d.decisionRecord({ ...triple(), label, nonce: first.nonce }), { ok: false, reason: 'question-changed' });
  assert.equal(d.decisionRead(triple()), null, 'the tap on the first card is no tap on the second one');
  assert.equal(d.decisionLogRead().rows.length, 0, 'a refused tap is not in the log');
  assert.equal(d.offerRead(triple()).open, true);
  assert.deepEqual(d.decisionRecord({ ...triple(), label, nonce: second.nonce }), { ok: true });
  assert.equal(d.decisionRowRead(triple()).tree, `card:${'2'.repeat(64)}`);
  offer(d);
  assert.deepEqual(d.decisionRecord({ ...triple(), label }), { ok: true }, 'a caller that names no question');
});

test('D6: a new offer clears an old decision and keeps the miss count', async () => {
  fresh();
  const d = await load();
  offer(d);
  d.decisionRecord({ ...triple(), label: 'Land now (Recommended)' });
  offer(d);
  assert.equal(d.decisionRead(triple()), null, 'a new question needs a new tap');
  d.missBump(triple());
  offer(d);
  assert.equal(d.missCount(triple()), 1, 'a re-ask of the same question does not reset the count');
});

test('D7: the miss counter runs 1, 2, 3 and a record or a use resets it', async () => {
  fresh();
  const d = await load();
  assert.equal(d.MAX_REASKS, 2);
  assert.equal(d.missCount(triple()), 0);
  assert.deepEqual([d.missBump(triple()), d.missBump(triple()), d.missBump(triple())], [1, 2, 3]);
  assert.equal(d.missCount(triple()), 3);
  assert.equal(d.missCount(triple({ head: 'b'.repeat(40) })), 0, 'another head has its own count');
  offer(d);
  d.decisionRecord({ ...triple(), label: 'Keep open' });
  assert.equal(d.missCount(triple()), 0, 'a record resets it');
  d.missBump(triple());
  d.decisionUse(triple());
  assert.equal(d.missCount(triple()), 0, 'a use resets it');
});

test('D7b: a miss count older than an hour is dropped, so a stop does not block the PR for good', async () => {
  const file = fresh();
  const d = await load();
  d.missBump(triple());
  d.missBump(triple());
  d.missBump(triple());
  const store = JSON.parse(readFileSync(file, 'utf8'));
  for (const m of Object.values(store.misses)) m.at = new Date(Date.now() - 61 * 60 * 1000).toISOString();
  writeFileSync(file, JSON.stringify(store));
  assert.equal(d.missCount(triple()), 0);
  assert.equal(d.missBump(triple()), 1, 'the next miss starts a new count');
});

test('D8: parallel writers lose no update', async () => {
  const file = fresh();
  const code = `import(${JSON.stringify(pathToFileURL(MODULE).href)}).then((d) => { const r = d.offerWrite({ step: 'land', key: 'k#' + process.argv[1], head: ${JSON.stringify(HEAD)}, spec: ${JSON.stringify(spec())}, tree: 't', cwd: '/x' }); process.exit(r.ok ? 0 : 1); });`;
  const run = (n) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['-e', code, String(n)], { env: { ...process.env, CCV3_DECISIONS_FILE: file }, stdio: 'ignore', windowsHide: true });
    p.on('exit', (c) => resolve(c));
  });
  const codes = await Promise.all(Array.from({ length: 8 }, (_, i) => run(i)));
  assert.deepEqual(codes, Array(8).fill(0));
  const d = await load();
  assert.equal(d.offerList().length, 8, 'all eight offers are in the store');
});

test('D9: a corrupt store reads as empty and the next write repairs it', async () => {
  const file = fresh();
  const d = await load();
  writeFileSync(file, '{ not json');
  assert.equal(d.decisionRead(triple()), null);
  assert.equal(d.missCount(triple()), 0);
  assert.equal(offer(d).ok, true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 1);
});

test('D13: a store whose sections are not plain objects is corrupt: it reads as empty and the next write repairs it', async () => {
  const file = fresh();
  const d = await load();
  for (const bad of [[], 'x', null, 7]) {
    for (const section of ['offers', 'decisions', 'misses']) {
      writeFileSync(file, JSON.stringify({ version: 1, offers: {}, decisions: {}, misses: {}, [section]: bad }));
      assert.equal(d.decisionRead(triple()), null, `${section}=${JSON.stringify(bad)}: read`);
      assert.deepEqual(d.offerList(), [], `${section}=${JSON.stringify(bad)}: list`);
      assert.equal(d.missCount(triple()), 0, `${section}=${JSON.stringify(bad)}: misses`);
      assert.equal(offer(d).ok, true, `${section}=${JSON.stringify(bad)}: the next write works`);
      const repaired = JSON.parse(readFileSync(file, 'utf8'));
      for (const s of ['offers', 'decisions', 'misses']) assert.ok(repaired[s] && typeof repaired[s] === 'object' && !Array.isArray(repaired[s]), `${section}=${JSON.stringify(bad)}: ${s} repaired`);
    }
  }
  // A whole-store array or string is corrupt too.
  for (const whole of ['[]', '"x"', 'null']) {
    writeFileSync(file, whole);
    assert.equal(offer(d).ok, true, `whole store ${whole}`);
  }
});

test('D10: a malformed offer is refused and stored nowhere', async () => {
  fresh();
  const d = await load();
  const one = [OPTIONS[0]];
  const five = Array.from({ length: 5 }, (_, i) => ({ label: `o${i}`, description: '' }));
  for (const over of [{ step: 'push' }, { key: '' }, { head: '' }, { spec: null }, { spec: spec(one) }, { spec: spec(five) }, { spec: spec([{ label: 'a' }, { label: 'a' }]) }, { spec: spec([{ label: 'a' }, { label: 7 }]) }]) {
    assert.equal(offer(d, over).ok, false, JSON.stringify(over));
  }
  assert.deepEqual(d.offerList(), []);
  for (const step of ['ship', 'open-pr', 'review', 'land', 'paid-round']) assert.equal(offer(d, { step }).ok, true, step);
});

// Lane app-pr-ready-land (seat ruling 2026-11-30): `ready` is the step of the tap that marks an app PR ready. Change that breaks it: drop ready from STEPS.
test('D14: the step ready is a store step: an offer and a tap bound to it work, and a tap for the land step of the same key does not read it', async () => {
  fresh();
  const d = await load();
  assert.ok(d.STEPS.includes('ready'), 'STEPS lists ready');
  const key = 'acme/app#7';
  assert.equal(offer(d, { step: 'ready', key }).ok, true);
  assert.deepEqual(d.decisionRecord({ ...triple({ step: 'ready', key }), label: 'Keep open' }), { ok: true });
  assert.equal(d.decisionRead(triple({ step: 'ready', key })).label, 'Keep open');
  assert.equal(d.decisionRead(triple({ step: 'land', key })), null, 'a ready tap is not a land tap');
});

// Lane t3-guard-send-flow, step 1 (design note E3, revision 2; design counsel T1 and T2). `t3-brief` is the step of Dave's tap on a T3 brief at the seat.
// Change that breaks D15: drop t3-brief from STEPS. D16: stop storing the session of the tap. D17: let a tap from another session or entry pass the check.
test('D15: the step t3-brief is a store step: an offer and a tap bound to it work, and a land tap of the same key does not read it', async () => {
  fresh();
  const d = await load();
  assert.ok(d.STEPS.includes('t3-brief'), 'STEPS lists t3-brief');
  const key = '.claudedocs/adversarial/2026-12-16-brief.md';
  const head = 'c'.repeat(64);
  const o = { step: 't3-brief', key, head };
  assert.equal(d.offerWrite({ ...o, spec: { header: 'T3 brief', question: 'Approve?', options: [{ label: 'Approve this brief (Recommended)' }, { label: 'Not yet' }] } }).ok, true);
  assert.deepEqual(d.decisionRecord({ ...o, label: 'Approve this brief (Recommended)' }), { ok: true });
  assert.equal(d.decisionRead(o).label, 'Approve this brief (Recommended)');
  assert.equal(d.decisionRead({ step: 'land', key, head }), null, 'a brief tap is not a land tap');
});

test('D16: decisionRecord stores the full session id of the tap on the row, and a row recorded without one has no sessionId key', async () => {
  const file = fresh();
  const d = await load();
  const SESSION = '45a61c13-7739-4f3e-b80f-55c082105b49';
  assert.equal(offer(d).ok, true);
  assert.deepEqual(d.decisionRecord({ ...triple(), label: 'Keep open', session: SESSION }), { ok: true });
  const row = Object.values(JSON.parse(readFileSync(file, 'utf8')).decisions)[0];
  assert.equal(row.sessionId, SESSION, 'the row carries the whole session id');
  assert.equal(offer(d, { key: `${KEY}1` }).ok, true);
  assert.deepEqual(d.decisionRecord({ ...triple({ key: `${KEY}1` }), label: 'Keep open' }), { ok: true });
  const rows = Object.entries(JSON.parse(readFileSync(file, 'utf8')).decisions);
  const plain = rows.find(([id]) => id.includes(`${KEY}1`))[1];
  assert.equal('sessionId' in plain, false, 'an old call shape leaves the row as it was');
  for (const bad of [7, {}, ['x'], '']) {
    assert.equal(offer(d, { key: `${KEY}2` }).ok, true);
    assert.deepEqual(d.decisionRecord({ ...triple({ key: `${KEY}2` }), label: 'Keep open', session: bad }), { ok: true });
    const r = Object.entries(JSON.parse(readFileSync(file, 'utf8')).decisions).find(([id]) => id.includes(`${KEY}2`))[1];
    assert.equal('sessionId' in r, false, `a session value that is no text is never stored: ${JSON.stringify(bad)}`);
  }
});

test('D17: decisionUse with a seat check refuses a tap of another session or entry and keeps the row; the right tap is used once', async () => {
  fresh();
  const d = await load();
  const SEAT = '45a61c13-7739-4f3e-b80f-55c082105b49';
  const OTHER = '9f8e7d6c-0000-4000-8000-000000000000';
  const o = { step: 't3-brief', key: '.claudedocs/adversarial/b.md', head: 'd'.repeat(64) };
  const label = 'Approve this brief (Recommended)';
  const seatCheck = (row) => row.sessionId === SEAT && row.entry === 'cli';
  const tapped = (session, entry) => {
    assert.equal(d.offerWrite({ ...o, spec: { header: 'T3 brief', question: 'Approve?', options: [{ label }, { label: 'Not yet' }] } }).ok, true);
    assert.equal(d.decisionRecord({ ...o, label, entry, session }).ok, true);
  };
  tapped(OTHER, 'cli');
  assert.deepEqual(d.decisionUse({ ...o, label, check: seatCheck }), { ok: false, reason: 'slot-changed' });
  assert.equal(d.decisionRead(o).label, label, 'a refused check keeps the row');
  tapped(SEAT, 'sdk-ts');
  assert.deepEqual(d.decisionUse({ ...o, label, check: seatCheck }), { ok: false, reason: 'slot-changed' }, 'a non-terminal entry is refused');
  tapped(SEAT, null);
  assert.deepEqual(d.decisionUse({ ...o, label, check: seatCheck }), { ok: false, reason: 'slot-changed' }, 'no entry stamp is refused');
  tapped(SEAT, 'cli');
  assert.deepEqual(d.decisionUse({ ...o, label, check: seatCheck }), { ok: true });
  assert.deepEqual(d.decisionUse({ ...o, label, check: seatCheck }), { ok: false, reason: 'no-decision' }, 'a second use finds no row');
});

// Step 2, item 5 (atomic use): the accept run read the tap first and used it second, so a tap that landed between the two calls was not covered. keepOfferOnMiss does both in one lock.
// Change that breaks D18: drop the option, or let it also keep the offer when a row exists (a used tap must still close its offer).
test('D18: decisionUse with keepOfferOnMiss and no tap returns no-decision and keeps the open offer; the default still closes it; a tap is used and closes the offer', async () => {
  fresh();
  const d = await load();
  const o = { step: 't3-brief', key: '.claudedocs/adversarial/c.md', head: 'e'.repeat(64) };
  const label = 'Approve this brief (Recommended)';
  const spec = { header: 'T3 brief', question: 'Approve?', options: [{ label }, { label: 'Not yet' }] };
  assert.equal(d.offerWrite({ ...o, spec }).ok, true);
  assert.deepEqual(d.decisionUse({ ...o, label, keepOfferOnMiss: true }), { ok: false, reason: 'no-decision' });
  assert.equal(d.offerRead(o)?.open, true, 'the offer is still open, so Dave’s later tap records');
  assert.deepEqual(d.decisionUse({ ...o, label }), { ok: false, reason: 'no-decision' }, 'the default call keeps its old behaviour');
  assert.equal(d.offerRead(o), null, 'the default call removes the offer even with no tap');
  assert.equal(d.offerWrite({ ...o, spec }).ok, true);
  assert.equal(d.decisionRecord({ ...o, label }).ok, true);
  assert.notEqual(d.offerRead(o), null, 'the offer is still on record after the tap, so the next check can fail');
  assert.deepEqual(d.decisionUse({ ...o, label, keepOfferOnMiss: true }), { ok: true });
  assert.equal(d.offerRead(o), null, 'a used tap removes its offer');
});

test('D19: decisionRowRead names the card of a tap and never the git tree of a ship tap; every other answer keeps its old shape', async () => {
  const d = await load();
  const card = `card:${'c'.repeat(64)}`;
  for (const [step, tree, want] of [['land', card, card], ['review', card, card], ['land', null, undefined], ['ship', 't'.repeat(40), undefined], ['ship', 'c'.repeat(64), undefined]]) {
    fresh();
    assert.equal(offer(d, { step, tree }).ok, true);
    assert.equal(d.decisionRecord({ ...triple({ step }), label: 'Keep open', entry: 'cli' }).ok, true);
    const row = d.decisionRowRead(triple({ step }));
    assert.equal(row.tree, want, `${step} ${tree}`);
    assert.deepEqual(Object.keys(row), ['label', 'at', 'tapAt', 'entry', 'sessionId', ...(want ? ['tree'] : [])]);
    assert.equal(JSON.parse(readFileSync(path.join(path.dirname(process.env.CCV3_DECISIONS_FILE), 'decision-log.jsonl'), 'utf8')).tree, tree, 'the log keeps what the tap was bound to');
  }
});

// Card app-one-click: the ready step of an app pull request reads Dave's newest word over every head.
// Ways it can fail: an older yes wins over a later "Keep open"; an open question is not seen, so the answer it dropped is lost; a torn time is skipped.
const setTime = (file, group, id, at) => {
  const store = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(store[group][id], { at, ...(group === 'decisions' ? { tapAt: at } : {}) });
  writeFileSync(file, JSON.stringify(store));
};
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

test('D21: decisionNewest gives the newest word on a key over the steps and every head: an answer, or an open question; nothing when a time cannot be read', async () => {
  const d = await load();
  const file = fresh();
  const newest = (steps = ['land', 'ready']) => d.decisionNewest({ steps, key: KEY });
  const ask = (head, h, over = {}) => { assert.equal(offer(d, { head, ...over }).ok, true); setTime(file, 'offers', [over.step ?? 'land', over.key ?? KEY, head].join('\n'), hoursAgo(h)); };
  const put = (head, label, h, over = {}) => {
    ask(head, h, over);
    assert.equal(d.decisionRecord({ ...triple({ head, ...over }), label }).ok, true);
    setTime(file, 'decisions', [over.step ?? 'land', over.key ?? KEY, head].join('\n'), hoursAgo(h));
  };
  const OLD = 'b'.repeat(40);
  assert.equal(newest(), null, 'an empty store');
  put(HEAD, 'Land now (Recommended)', 9);
  put(OLD, 'Keep open', 8);
  assert.deepEqual([newest().step, newest().label, newest().head], ['land', 'Keep open', OLD]);
  ask(OLD, 7); // the same question once more: offerWrite drops the "Keep open"
  assert.deepEqual([newest().label, newest().head], [null, OLD], 'the open question, never the older yes');
  put(HEAD, 'Land now (Recommended)', 6);
  assert.equal(newest().label, 'Land now (Recommended)');
  put(HEAD, 'Keep open', 5, { step: 'ready' });
  assert.equal(newest().step, 'ready');
  assert.equal(newest(['land']).label, 'Land now (Recommended)', 'only the steps that were asked for count');
  put(HEAD, 'Land now (Recommended)', 4);
  put('c'.repeat(40), 'Keep open', 1, { key: `${KEY}0` });
  put('c'.repeat(40), 'Keep open', 1, { step: 'review' });
  assert.deepEqual([newest().step, newest().head], ['land', HEAD], 'another key and another step do not count');
  setTime(file, 'decisions', `ready\n${KEY}\n${HEAD}`, 'no time');
  assert.equal(newest(), null, 'nobody can say which word is the newest');
  setTime(file, 'decisions', `ready\n${KEY}\n${HEAD}`, hoursAgo(5));
  assert.equal(newest().step, 'land', 'the control');
  ask('d'.repeat(40), 3);
  setTime(file, 'offers', `land\n${KEY}\n${'d'.repeat(40)}`, 'no time');
  assert.equal(newest(), null, 'the same for an open question');
  writeFileSync(file, '{torn');
  assert.equal(newest(), null, 'a broken store');
});

test('D22: decisionHeld is true for an open question, an answer that is no yes and a store that cannot be read, at this head and for one of the keys', async () => {
  const d = await load();
  const file = fresh();
  const held = (keys = [KEY, `${KEY}:main`], head = HEAD) => d.decisionHeld({ step: 'land', keys, head, isYes: (label) => label.startsWith('Land now') });
  assert.equal(held(), false, 'no store file');
  for (const key of [KEY, `${KEY}:main`]) {
    fresh();
    assert.equal(offer(d, { key }).ok, true);
    assert.equal(held(), true, `${key}: the question is open`);
    assert.equal(held(undefined, 'b'.repeat(40)), false, 'another head');
    assert.equal(d.decisionRecord({ ...triple({ key }), label: 'Keep open' }).ok, true);
    assert.equal(held(), true, `${key}: the answer is no yes`);
    assert.equal(offer(d, { key }).ok, true);
    assert.equal(held(), true, `${key}: the question is asked again`);
    assert.equal(offer(d, { key, head: 'c'.repeat(40) }).ok, true);
    assert.equal(held(), true, `${key}: a question at another head closed it, and there is still no yes`);
    assert.equal(offer(d, { key }).ok, true);
    assert.equal(d.decisionRecord({ ...triple({ key }), label: 'Land now (Recommended)' }).ok, true);
    assert.equal(held(), false, `${key}: a yes`);
  }
  process.env.CCV3_DECISIONS_FILE = file;
  for (const text of ['{torn', '[]', '{"decisions":[]}']) { writeFileSync(file, text); assert.equal(held(), true, text); }
});
test('D20: the built push gate takes a ship tap for the tree of the push and nothing else: a tap on a card, or a ship tap that names a card, opens no push', async () => {
  const d = await load();
  const repo = makeTempDir('decisions-push-');
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q', '-b', 'feat/x');
  git('remote', 'add', 'fork', 'https://github.com/Rev4nchist/Continuous-Claude-v3.git');
  writeFileSync(path.join(repo, 'review-router.config.json'), JSON.stringify({ decisions: { enforce: true, enforcePush: true } }));
  git('add', '.');
  git('commit', '-q', '-m', 'one');
  git('update-ref', 'refs/remotes/fork/main', 'HEAD'); // the gate reads the commits after main, and denies a push when it cannot
  writeFileSync(path.join(repo, 'note.txt'), 'two\n');
  git('add', '.');
  git('commit', '-q', '-m', 'two');
  const head = git('rev-parse', 'HEAD');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const card = `card:${'c'.repeat(64)}`;
  const label = 'Commit and push (Recommended)';
  const gate = path.join(HERE, '..', '..', '.claude', 'hooks', 'dist', 'decision-gate.mjs');
  // A git read that runs out of time, as on a busy machine: call N of the gate takes longer than its limit. The limit of that one call is its
  // own (500 ms), and a marker file says that the call was made.
  const slowDir = makeTempDir('decisions-slow-');
  const injected = (n) => path.join(slowDir, `slow-${n}.ran`);
  const slow = (n) => {
    const file = path.join(slowDir, `slow-${n}.cjs`);
    writeFileSync(file, [
      "const cp = require('node:child_process');",
      'const real = cp.spawnSync;',
      'let n = 0;',
      'cp.spawnSync = function (cmd, args, opts) {',
      `  if (cmd === 'git' && ++n === ${n}) { require('node:fs').writeFileSync(${JSON.stringify(injected(n))}, ''); return real.call(cp, process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { ...opts, timeout: 500 }); }`,
      '  return real.apply(cp, arguments);',
      '};',
      "require('node:module').syncBuiltinESMExports();",
    ].join('\n'));
    return ['--require', file];
  };
  // The texts of the gate for a time limit: a read, the whole hook, or the start of a git call. Every other deny is a deny of a rule.
  const CLOCK = /the time of the hook ran out before its reads could run|did not finish inside its time limit of|passed before git .* could run|(could not verify Dave's tap|the push check could not run) \(spawnSync .* ETIMEDOUT\)/;
  const clocks = []; // the reason of each deny of the clock that a try ended on
  // The gate runs with a scratch home, so the guard log it would use by default is a file of this test and never the one of the user.
  const home = makeTempDir('decisions-home-');
  const userLog = path.join(home, '.claude', 'logs', 'guard-decisions.jsonl');
  const ownLog = path.join(makeTempDir('decisions-log-'), 'gate-rows.jsonl');
  const logRows = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  // The cases here test a rule, so the gate reads no real clock: its clock stands still, its reads have no limit and its long timers wait.
  // The gate and its limits do not change. A deny of the clock then comes only from a stand-in of this test.
  const calm = path.join(slowDir, 'calm.cjs');
  writeFileSync(calm, [
    "const cp = require('node:child_process');",
    "for (const name of ['spawnSync', 'execFileSync']) {",
    '  const real = cp[name];',
    '  cp[name] = function (...a) { const last = a[a.length - 1]; if (last && last.timeout) a[a.length - 1] = { ...last, timeout: undefined }; return real.apply(cp, a); };',
    '}',
    "require('node:module').syncBuiltinESMExports();",
    'const now = Number(process.env.D20_NOW);',
    'Date.now = () => now;',
    'const later = global.setTimeout;',
    'global.setTimeout = (fn, ms, ...a) => later(fn, ms >= 1000 ? 600000 : ms, ...a);',
  ].join('\n'));
  const denied = (rows, hook = gate, nodeArgs = () => [], tries = 1) => {
    fresh();
    for (const [step, value] of rows) {
      const key = step === 'ship' ? d.decisionKey({ branch: 'feat/x' }) : KEY;
      assert.equal(d.offerWrite({ step, key, head, spec: spec([{ label }, { label: 'Keep open' }]), tree: value, cwd: repo }).ok, true);
      assert.equal(d.decisionRecord({ step, key, head, label, entry: 'cli' }).ok, true);
    }
    const payload = { session_id: '45a61c13-7739-4f3e-b80f-55c082105b49', cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push fork feat/x' } };
    const { CLAUDE_AGENT_ID: _agent, CCV3_GUARD_DECISIONS_LOG: _log, ...base } = process.env; // a push of a subagent is judged by another rule
    const env = { ...base, HOME: home, USERPROFILE: home, CCV3_GUARD_DECISIONS_LOG: ownLog, D20_NOW: String(Date.now()) };
    // `calm` loads last, so it also holds over a busy or slow stand-in. The limit of 2 minutes here is only for a gate that hangs.
    const before = logRows(ownLog).length;
    const r = spawnSync(process.execPath, [...nodeArgs(tries), '--require', calm, hook], { cwd: repo, input: JSON.stringify(payload), encoding: 'utf8', env, timeout: 120000 });
    assert.deepEqual([r.error, r.status], [undefined, 0], `the gate did not run: ${r.stderr}`); // a gate that stops gives no answer, and no answer reads as "allowed"
    const broke = logRows(ownLog).slice(before).find((row) => /^gate-(worker|deadline):/.test(row.message ?? ''));
    assert.equal(broke, undefined, `the gate broke: ${broke?.message}`); // it answers {} or a clock deny, and {} reads as "allowed"
    if (!/"permissionDecision":\s*"deny"/.test(r.stdout)) return false;
    if (!CLOCK.test(r.stdout)) return true;
    const why = /"permissionDecisionReason":\s*"((?:[^"\\]|\\.)*)"/.exec(r.stdout)?.[1] ?? r.stdout;
    console.error(`D20: a deny of the clock, try ${tries} of 3: ${why}`);
    clocks.push(why);
    assert.ok(tries < 3, `3 tries ended on the clock: ${why}`);
    return denied(rows, hook, nodeArgs, tries + 1);
  };
  // A busy computer, made: every read of the clock is 3 s later than the last one, so each budget of the gate is soon gone.
  const busy = path.join(slowDir, 'busy.cjs');
  writeFileSync(busy, 'const real = Date.now; let jump = 0;\nDate.now = () => real() + (jump += 3000);\n');
  assert.equal(denied([['ship', tree]], gate, () => ['--require', busy]), false, 'the calm preload replaces a fast clock, so a busy computer decides no rule row');
  // A gate whose worker breaks answers {} and logs one row. That answer is no "allowed" of a rule.
  const crash = path.join(slowDir, 'crash.cjs');
  writeFileSync(crash, "if (!require('node:worker_threads').isMainThread) throw new Error('made crash of the worker');\n");
  assert.throws(() => denied([['ship', tree]], gate, () => ['--require', crash]), /the gate broke/, 'a gate that crashes is no "allowed"');
  assert.throws(() => denied([['ship', tree]], path.join(repo, 'no-gate.mjs')), /the gate did not run/, 'a gate that is not there is no "allowed"');
  assert.equal(denied([['ship', tree]]), false, 'control: a ship tap for this tree opens the push');
  assert.equal(denied([]), true, 'control: no tap');
  assert.equal(denied([['land', card], ['review', card]]), true, 'taps on a card');
  assert.equal(denied([['land', tree]]), true, 'a land tap that holds the tree of the push');
  assert.equal(denied([['ship', card]]), true, 'a ship tap that names a card');
  // The first call of the gate and the second end on two different clock texts.
  const seen = [1, 2].map((n) => {
    clocks.length = 0;
    assert.equal(denied([['ship', tree]], gate, (tries) => (tries === 1 ? slow(n) : [])), false, `git call ${n} too slow once: the push is tried again`);
    assert.ok(existsSync(injected(n)) && clocks.length >= 1, `git call ${n} too slow once: the injected read ran and the first try ended on the clock`);
    return clocks[0];
  });
  assert.notEqual(seen[0], seen[1], 'the two slow calls end on two texts');
  assert.throws(() => denied([], gate, () => slow(1)), /3 tries ended on the clock/, 'a deny of the clock is no deny of a rule');
  // The other texts of the gate for a time limit. A stand-in gate gives each one once, then no deny.
  for (const [i, text] of [
    'BLOCKED (decision-gate): the gate did not finish inside its time limit of 8500 ms, so this call is refused unread.',
    'BLOCKED (decision-gate): the push check could not run (spawnSync git ETIMEDOUT), so this push was not judged.',
    "BLOCKED (decision-gate): could not verify Dave's tap (the time limit of the hook (8 s) passed before git rev-parse could run).",
  ].entries()) {
    const fake = path.join(slowDir, `fake-gate-${i}.cjs`);
    const out = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: text } });
    writeFileSync(fake, `const fs = require('node:fs'); const mark = __filename + '.ran';\nif (fs.existsSync(mark)) process.stdout.write('{}'); else { fs.writeFileSync(mark, ''); process.stdout.write(${JSON.stringify(out)}); }\n`);
    clocks.length = 0;
    assert.equal(denied([], fake), false, `a deny of the clock is tried again: ${text}`);
    assert.equal(clocks.length, 1, `the stand-in gate denied the first try: ${text}`); // no deny at all also reads as false
  }
  // Every run of the built gate is over. Its rows are in the named file, and the log of its home stays empty.
  assert.deepEqual(logRows(userLog), [], 'the gate wrote to the guard log of its home, the live log of a user');
  const own = logRows(ownLog);
  assert.ok(own.some((row) => row.decision === 'deny') && own.some((row) => row.kind === 'error'), 'the named log holds the deny rows and the crash rows of this run');
  assert.deepEqual(own.filter((row) => row.source === 'live'), [], 'no row of a test reads as live');
});

test('D11: an offer older than a week is dropped on the next write', async () => {
  const file = fresh();
  const d = await load();
  offer(d);
  const store = JSON.parse(readFileSync(file, 'utf8'));
  for (const o of Object.values(store.offers)) o.at = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
  writeFileSync(file, JSON.stringify(store));
  offer(d, { step: 'review' });
  assert.deepEqual(d.offerList().map((o) => o.step), ['review']);
});

// A re-ask at a new head (a fix push) must not leave the old head's offer open: a stale tap would record for a head nobody asked about.
//   an older open offer of the same step and key stays open beside the new one      -> D12
//   a tap for the old head records after the new offer is written                   -> D12
//   the new offer closes an offer of another step or key                            -> D12
test('D12: offerWrite at a new head closes the older open offers of the same step and key, and only those', async () => {
  fresh();
  const d = await load();
  const B = 'b'.repeat(40);
  assert.equal(offer(d).ok, true);
  assert.equal(offer(d, { step: 'review' }).ok, true, 'another step, same key');
  assert.equal(offer(d, { key: 'x#1' }).ok, true, 'same step, another key');
  assert.equal(d.offerList().length, 3);
  assert.equal(offer(d, { head: B }).ok, true);
  const open = d.offerList().map((o) => `${o.step}|${o.key}|${o.head}`).sort();
  assert.deepEqual(open, [`land|${KEY}|${B}`, `land|x#1|${HEAD}`, `review|${KEY}|${HEAD}`].sort(), 'the land offer at HEAD is closed; the other two stay open');
  assert.deepEqual(d.decisionRecord({ ...triple(), label: 'Keep open' }), { ok: false, reason: 'no-open-offer' });
  assert.equal(d.decisionRead(triple()), null, 'the old tap records nothing');
  assert.deepEqual(d.decisionRecord({ ...triple({ head: B }), label: 'Keep open' }), { ok: true });
});

// ---- dropKey (card prflow-paid-run-guard, PR 1 taps) -------------------------------------------------------------------------------------
// How dropKey can fail, and the test that catches it:
//   it leaves a decision, an offer or a miss of a listed step and the key, at any head                              -> DK1
//   it takes the rows of another key (a prefix: PR 7 against PR 70), of another step, or of another head's key      -> DK1
//   a bad call (no step, an unknown step, no key) deletes something                                                  -> DK2
//   it needs more than one store update, so a crash between two leaves half a drop                                   -> DK3
test('DK1: dropKey removes decisions, offers and misses of the listed steps for the key at every head, and nothing else', async () => {
  const file = fresh();
  const d = await load();
  const seed = (over, label) => { assert.equal(offer(d, over).ok, true); if (label) assert.equal(d.decisionRecord({ ...triple(over), label }).ok, true); };
  const PR7 = 'Rev4nchist/Continuous-Claude-v3#7';
  const PR70 = 'Rev4nchist/Continuous-Claude-v3#70';
  for (const step of ['review', 'paid-round']) for (const head of [HEAD, 'b'.repeat(40)]) seed({ step, key: PR7, head }, 'Keep open');
  d.missBump(triple({ step: 'review', key: PR7 }));
  d.missBump(triple({ step: 'paid-round', key: PR7 }));
  seed({ step: 'review', key: PR70 }, 'Keep open');
  seed({ step: 'land', key: PR7 }, 'Keep open');
  seed({ step: 'review', key: PR7, head: 'c'.repeat(40) }); // an open offer with no tap yet
  const r = d.dropKey({ steps: ['review', 'paid-round'], key: PR7 });
  assert.equal(r.ok, true);
  const store = JSON.parse(readFileSync(file, 'utf8'));
  const left = (group) => Object.keys(store[group]).map((id) => id.split('\n').slice(0, 2).join(' '));
  for (const group of ['offers', 'decisions', 'misses']) {
    assert.ok(!left(group).some((id) => id === `review ${PR7}` || id === `paid-round ${PR7}`), `${group}: nothing of the key is left`);
  }
  assert.ok(left('decisions').includes(`review ${PR70}`), 'PR 70 keeps its tap');
  assert.ok(left('decisions').includes(`land ${PR7}`), 'the land step keeps its tap');
  assert.ok(left('offers').includes(`review ${PR70}`) && left('offers').includes(`land ${PR7}`));
  assert.equal(d.dropKey({ steps: ['review', 'paid-round'], key: PR7 }).ok, true, 'a second drop of an empty key is fine');
});

test('DK2: a bad call deletes nothing: no steps, an unknown step, no key', async () => {
  const file = fresh();
  const d = await load();
  assert.equal(offer(d).ok, true);
  assert.equal(d.decisionRecord({ ...triple(), label: 'Keep open' }).ok, true);
  const before = readFileSync(file, 'utf8');
  for (const bad of [{ steps: [], key: KEY }, { steps: ['nope'], key: KEY }, { steps: ['land'], key: '' }, { steps: 'land', key: KEY }, { key: KEY }, {}]) {
    const r = d.dropKey(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.reason, /bad-drop/);
  }
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('DK3: dropKey is one locked update: with the lock held it returns lock and changes nothing', async () => {
  const file = fresh();
  const d = await load();
  assert.equal(offer(d).ok, true);
  assert.equal(d.decisionRecord({ ...triple(), label: 'Keep open' }).ok, true);
  const before = readFileSync(file, 'utf8');
  writeFileSync(`${file}.lock`, `${process.pid} held-by-test`);
  try {
    assert.deepEqual(d.dropKey({ steps: ['land'], key: KEY }), { ok: false, reason: 'lock', detail: `the lock ${file}.lock is held by another session` });
  } finally { unlinkSync(`${file}.lock`); }
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(d.dropKey({ steps: ['land'], key: KEY }), { ok: true, dropped: 2 });
});

// ---- decisionUse: the tap that was read, and the slot at the use (fix round of PR 1 taps, CodeRabbit CLI findings F6 and F10) ------------------
// How it can fail, and the test that catches it:
//   a newer tap with the SAME label is used up by the call that read the older one (the label check cannot tell them apart)      -> DU1
//   a `check` that says no still uses the tap up, or runs outside the lock on a row that is not the stored one                   -> DU2
//   the old call shapes (no label, a label only) change: they must behave as before                                               -> DU3
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tapped = async (d, label) => { assert.equal(offer(d).ok, true); assert.equal(d.decisionRecord({ ...triple(), label }).ok, true); return d.decisionRead(triple()); };

test('DU1: decisionUse with `at` refuses a newer tap of the same label (tap-changed) and keeps it; the tap that was read is used up', async () => {
  fresh();
  const d = await load();
  const first = await tapped(d, 'Keep open');
  await sleep(15); // the tap time has millisecond resolution: the second tap must differ
  const second = await tapped(d, 'Keep open');
  assert.notEqual(second.at, first.at, 'the two taps differ in time');
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Keep open', at: first.at }), { ok: false, reason: 'tap-changed' });
  assert.deepEqual(d.decisionRead(triple()), second, 'the newer tap stays');
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Keep open', at: second.at }), { ok: true });
  assert.equal(d.decisionRead(triple()), null);
});

test('DU2: decisionUse with `check` refuses when it says no (slot-changed) and keeps the tap; check gets the stored row', async () => {
  fresh();
  const d = await load();
  const row = await tapped(d, 'Keep open');
  const seen = [];
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Keep open', check: (r) => { seen.push(r); return false; } }), { ok: false, reason: 'slot-changed' });
  assert.deepEqual(d.decisionRead(triple()), row, 'the tap stays');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].label, 'Keep open');
  assert.equal(seen[0].at, row.at);
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Keep open', at: row.at, check: () => true }), { ok: true });
  assert.equal(d.decisionRead(triple()), null);
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Keep open', check: () => false }), { ok: false, reason: 'no-decision' }, 'no row: no-decision, and check is not asked');
});

// ---- dropKey on a store that cannot be read (card prflow-paid-run-guard, PR 2 group A, item 3) ---------------------------------------------
// How it can fail, and the test that catches it (C = control: it passes before the change and pins what must stay):
//   a store that exists but cannot be read or parsed is replaced by an empty one: the taps of every other PR are lost       -> DK4
//   a store that is not there is refused (it is a good empty drop)                                                          -> DK4b (C)
//   the refusal leaks to the other writers: a corrupt store must still be repaired by the next offer (documented design D9) -> DK4c (C)
test('DK4: dropKey on a store file that exists but cannot be read, parsed or used refuses and leaves the file as it was', async () => {
  const file = fresh();
  const d = await load();
  const PR70 = 'Rev4nchist/Continuous-Claude-v3#70';
  assert.equal(offer(d, { step: 'review', key: PR70 }).ok, true);
  const good = readFileSync(file, 'utf8');
  for (const [name, text] of [['malformed JSON', '{"version":1,"decisions":'], ['an empty file', ''], ['a JSON array', '[]'], ['a section that is not an object', JSON.stringify({ version: 1, offers: [], decisions: {}, misses: {} })]]) {
    writeFileSync(file, text);
    const r = d.dropKey({ steps: ['review', 'paid-round'], key: 'Rev4nchist/Continuous-Claude-v3#7' });
    assert.equal(r.ok, false, name);
    assert.equal(r.reason, 'unreadable-store', name);
    assert.equal(readFileSync(file, 'utf8'), text, `${name}: nothing was written`);
  }
  writeFileSync(file, good);
  assert.equal(d.dropKey({ steps: ['review'], key: 'Rev4nchist/Continuous-Claude-v3#7' }).ok, true, 'a readable store drops');
  assert.equal(d.offerRead({ step: 'review', key: PR70, head: HEAD })?.open, true, 'the offer of PR 70 stays');
});

// Card coord-decisions-delete-advice: the reason of an unreadable store must not tell the reader to delete it (PR 704 removed the other such texts).
//   the detail advises deleting the store, or does not say who decides              -> DK4d
test('DK4d: the unreadable-store detail names the file, advises no delete, and says the seat or Dave decides', async () => {
  const file = fresh();
  const d = await load();
  writeFileSync(file, '{"version":1,"decisions":');
  const r = d.dropKey({ steps: ['review'], key: KEY });
  assert.equal(r.reason, 'unreadable-store');
  assert.ok(r.detail.includes(file), 'the detail names the file');
  const advice = r.detail.split(file).join(''); // the path is a temp name: a word in it must not decide the check
  assert.doesNotMatch(advice, /delet|remov|rm\b|unlink/i, 'the detail advises no delete');
  assert.match(r.detail, /repair/i, 'the detail says to repair the file');
  assert.match(r.detail, /move it aside/i, 'the detail says to move the file aside');
  assert.match(r.detail, /seat or Dave/, 'the detail says who decides');
});

test('DK4b (control): a store file that is not there is a good empty drop', async () => {
  const file = fresh();
  const d = await load();
  assert.deepEqual(d.dropKey({ steps: ['review'], key: KEY }), { ok: true, dropped: 0 });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 1);
});

test('DK4c (control): the other writers still repair a corrupt store (an offer opens on it)', async () => {
  const file = fresh();
  const d = await load();
  writeFileSync(file, '{"version":1,"decisions":');
  assert.equal(offer(d).ok, true);
  assert.equal(d.offerRead(triple())?.open, true);
});

// ---- a read error is no empty store (card one-tap-follow-up, point 2, 2026-12-27) ------------------------------------------------------------
// A scanner or a backup can hold the file for a moment: the read then throws EBUSY or EPERM, and the text of the file is good. How it can fail:
//   a writer takes one failed read for an empty store and saves that: the taps of every other PR are gone      -> D24
//   a writer gives up on the retry and saves an empty store after all, or says nothing about the refusal        -> D25
//   a reader takes one failed read for "no tap", so Dave gets a question that he answered already               -> D26
//   a caller that saw no tap (a failed read, or a tap made since) writes a new question and deletes the tap     -> D27
//   the hook asks "could it be read?" in a second read, which is good again, so a failed list looks like none    -> D28
/** Makes the next `times` reads of `file` throw `code`, for this process only. Returns the count of reads that failed and the way back. */
function failReads(file, times, code) {
  const real = fs.readFileSync;
  const state = { failed: 0, back: () => { fs.readFileSync = real; syncBuiltinESMExports(); } };
  fs.readFileSync = (target, ...rest) => {
    if (target === file && state.failed < times) { state.failed += 1; throw Object.assign(new Error(`${code}: resource busy or locked, open`), { code }); }
    return real(target, ...rest);
  };
  syncBuiltinESMExports();
  return state;
}
const OTHER = 'Rev4nchist/Continuous-Claude-v3#350';
/** A store with one tap of another PR: { d, file }. */
async function withOtherTap() {
  const file = fresh();
  const d = await load();
  assert.equal(offer(d, { key: OTHER }).ok, true);
  assert.equal(d.decisionRecord({ ...triple({ key: OTHER }), label: 'Keep open' }).ok, true);
  return { d, file };
}

test('D24: a writer whose first read fails tries again, and the tap of another PR stays', async () => {
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    const { d, file } = await withOtherTap();
    const reads = failReads(file, 1, code);
    let wrote;
    try { wrote = offer(d); } finally { reads.back(); }
    assert.equal(reads.failed, 1, `${code}: the read failed one time`);
    assert.equal(wrote.ok, true, code);
    assert.equal(d.decisionRead(triple({ key: OTHER }))?.label, 'Keep open', `${code}: the tap of the other PR stays`);
    assert.equal(d.offerRead(triple())?.open, true, `${code}: the new question is open`);
  }
});

test('D25: a writer whose reads all fail writes nothing and says why; a miss count then stops the re-asks', async () => {
  const { d, file } = await withOtherTap();
  const before = readFileSync(file, 'utf8');
  const reads = failReads(file, Infinity, 'EPERM');
  let wrote; let misses;
  try { wrote = offer(d); misses = d.missBump(triple()); } finally { reads.back(); }
  assert.equal(wrote.ok, false);
  assert.equal(wrote.reason, 'unreadable-store');
  assert.match(wrote.detail, /could not be read/);
  assert.match(wrote.detail, /try again/i, 'a lock is over in a moment');
  assert.equal(misses, d.MAX_REASKS + 1, 'fail closed');
  assert.equal(readFileSync(file, 'utf8'), before, 'the file is byte for byte the same');
});

test('D26: a reader whose first read fails tries again and finds the tap; when every read fails there is no tap and no error', async () => {
  const { d, file } = await withOtherTap();
  let reads = failReads(file, 1, 'EBUSY');
  try { assert.equal(d.decisionRead(triple({ key: OTHER }))?.label, 'Keep open'); } finally { reads.back(); }
  reads = failReads(file, Infinity, 'EBUSY');
  try {
    assert.equal(d.decisionRead(triple({ key: OTHER })), null);
    assert.deepEqual(d.offerList(), []);
  } finally { reads.back(); }
  assert.ok(reads.failed <= 6, `two readers try at most three times each, and they tried ${reads.failed} times`);
});

test('D27: a new question that names the tap its caller saw never deletes another tap; a call that names none replaces the tap as before', async () => {
  const file = fresh();
  const d = await load();
  offer(d);
  assert.equal(d.decisionRecord({ ...triple(), label: 'Keep open' }).ok, true);
  const tap = d.decisionRead(triple());
  const before = readFileSync(file, 'utf8');
  for (const seen of [null, { label: tap.label, at: '2026-01-01T00:00:00.000Z' }, { label: 'Land now (Recommended)', at: tap.at }]) {
    assert.deepEqual(offer(d, { seen }), { ok: false, reason: 'tap-changed' }, JSON.stringify(seen));
    assert.equal(readFileSync(file, 'utf8'), before, 'the tap and its closed question stay');
  }
  assert.equal(offer(d, { seen: tap }).ok, true, 'the caller judged this tap');
  assert.equal(d.decisionRead(triple()), null);
  assert.equal(offer(d, { seen: null }).ok, true, 'no tap was seen and none is there');
  assert.equal(d.decisionRecord({ ...triple(), label: 'Keep open' }).ok, true);
  assert.equal(offer(d).ok, true, 'control: the old call');
  assert.equal(d.decisionRead(triple()), null);
});

test('D28: one read gives the open questions and the reason why there are none', async () => {
  const file = fresh();
  const d = await load();
  assert.deepEqual(d.openOffers(), { offers: [], unreadable: null }, 'no store is no error');
  offer(d);
  const reads = failReads(file, 3, 'EBUSY');
  let busy; let next;
  try { busy = d.openOffers(); next = d.openOffers(); } finally { reads.back(); }
  assert.deepEqual([reads.failed, busy], [3, { offers: [], unreadable: 'read' }], 'each of the three tries failed');
  assert.deepEqual([next.offers.length, next.unreadable], [1, null], 'control: the next read is good');
  writeFileSync(file, '{"version":1,"offers":{');
  assert.deepEqual(d.openOffers(), { offers: [], unreadable: 'text' });
});

test('DU3: the old call shapes work as before: no label, a label only, a changed label', async () => {
  fresh();
  const d = await load();
  await tapped(d, 'Keep open');
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Land now (Recommended)' }), { ok: false, reason: 'label-changed' });
  assert.deepEqual(d.decisionUse({ ...triple(), label: 'Keep open' }), { ok: true });
  await tapped(d, 'Land now (Recommended)');
  assert.deepEqual(d.decisionUse(triple()), { ok: true });
  assert.deepEqual(d.decisionUse(triple()), { ok: false, reason: 'no-decision' });
});

// Card pick-ledger-key-repo (finding c of the CLI review of PR 1057, code of PR 1047): GitHub reads an owner/name in any case as one repo,
// so one factory app PR must have one key, however the --repo text is spelled. How the unit can fail, and the test that catches it:
//   two spellings of one app repo give two keys, so the tap and the use read different rows   -> PK1
//   the fix changes the CCv3 key, so every stored CCv3 decision stops matching                 -> PK2
//   the fix covers PR keys but not the branch keys of an app repo push                          -> PK3
test('PK1: one app repo spelled in two cases gives one PR key', async () => {
  const d = await load();
  const one = d.prKeyOf(12, 'Acme-Org/Shop-App');
  assert.equal(d.prKeyOf(12, 'acme-org/shop-app'), one);
  assert.equal(d.prKeyOf(12, 'ACME-ORG/SHOP-APP'), one);
  assert.equal(d.decisionKey({ repo: 'Acme-Org/Shop-App', pr: 12 }), d.decisionKey({ repo: 'acme-org/shop-app', pr: 12 }));
  assert.notEqual(d.prKeyOf(12, 'acme-org/shop-app'), d.prKeyOf(12, 'acme-org/other-app'), 'two repos stay two keys');
  assert.notEqual(d.prKeyOf(12, 'acme-org/shop-app'), d.prKeyOf(13, 'acme-org/shop-app'), 'two PRs stay two keys');
});

test('PK2: the CCv3 key is byte for byte the same, whatever the spelling or no repo', async () => {
  const d = await load();
  const KEY349 = 'Rev4nchist/Continuous-Claude-v3#349';
  for (const repo of [undefined, null, '', 'Rev4nchist/Continuous-Claude-v3', 'rev4nchist/continuous-claude-v3', 'REV4NCHIST/CONTINUOUS-CLAUDE-V3']) {
    assert.equal(d.prKeyOf(349, repo), KEY349, JSON.stringify(repo));
  }
  assert.equal(d.decisionKey({ pr: 349 }), KEY349);
  assert.equal(d.decisionKey({ repo: 'Rev4nchist/Continuous-Claude-v3', pr: 349 }), KEY349);
  assert.equal(d.decisionKey({ branch: 'card/x' }), 'Rev4nchist/Continuous-Claude-v3@card/x');
});

test('PK2b: decisionKey itself keeps the CCv3 key in every spelling, for a PR and for a branch (critic, round 1)', async () => {
  const d = await load();
  for (const repo of ['Rev4nchist/Continuous-Claude-v3', 'rev4nchist/continuous-claude-v3', 'REV4NCHIST/CONTINUOUS-CLAUDE-V3']) {
    assert.equal(d.decisionKey({ repo, pr: 349 }), 'Rev4nchist/Continuous-Claude-v3#349', repo);
    assert.equal(d.decisionKey({ repo, branch: 'card/x' }), 'Rev4nchist/Continuous-Claude-v3@card/x', repo);
  }
});

test('PK4: a local: key keeps its case, so two targets that differ only in case stay two keys (aegis, round 1)', async () => {
  const d = await load();
  assert.notEqual(d.decisionKey({ repo: 'local:App:/srv/Git/App.git', pr: 5 }), d.decisionKey({ repo: 'local:App:/srv/git/app.git', pr: 5 }));
  assert.notEqual(d.decisionKey({ repo: 'local:App', branch: 'feat' }), d.decisionKey({ repo: 'local:app', branch: 'feat' }));
  assert.equal(d.decisionKey({ repo: 'local:App:/srv/Git/App.git', pr: 5 }), 'local:App:/srv/Git/App.git#5', 'as given');
  assert.equal(d.repoSpelling('acme-org/Shop.App_1'), 'acme-org/shop.app_1');
  assert.equal(d.repoSpelling('acme/app/extra'), 'acme/app/extra', 'not a plain owner/name: as given');
  assert.equal(d.repoSpelling('acme/appK'), 'acme/appK', 'a non-ASCII name is not a plain owner/name: as given');
});

test('PK5: no repo is the CCv3 repo in decisionKey, as isCcv3Repo and prKeyOf read it (critic, round 1)', async () => {
  const d = await load();
  for (const repo of [null, '']) assert.equal(d.decisionKey({ repo, pr: 12 }), 'Rev4nchist/Continuous-Claude-v3#12', JSON.stringify(repo));
  assert.equal(d.decisionKey({ pr: 12 }), 'Rev4nchist/Continuous-Claude-v3#12');
});

test('PK6: the decision log joins a land to its merge sha when the ledger spells the repo in another case (critic, round 1)', async () => {
  fresh();
  const d = await load();
  const ledger = path.join(mkdtempSync(path.join(os.tmpdir(), 'plk-ledger-')), 'land-outcomes.jsonl');
  writeFileSync(ledger, `${JSON.stringify({ repo: 'Acme-Org/Shop-App', pr: 9, headSha: HEAD, mergeCall: 'ok', mergeSha: 'b'.repeat(40) })}\n`);
  const rows = [{ step: 'land', repo: 'acme-org/shop-app', pr: 9, head: HEAD }];
  assert.equal(d.decisionLogJoin(rows, { ledger })[0].mergeSha, 'b'.repeat(40));
});

test('PK3: the branch key of an app repo has one spelling too, and the branch keeps its case', async () => {
  const d = await load();
  assert.equal(d.decisionKey({ repo: 'Acme-Org/Shop-App', branch: 'Card/MyFeature' }), d.decisionKey({ repo: 'acme-org/shop-app', branch: 'Card/MyFeature' }));
  assert.notEqual(d.decisionKey({ repo: 'acme-org/shop-app', branch: 'Card/MyFeature' }), d.decisionKey({ repo: 'acme-org/shop-app', branch: 'card/myfeature' }), 'a branch name is case sensitive');
});

test('LK1: a vitest run with no store override refuses the live store path; an override and a plain run still resolve', async () => {
  const d = await load();
  assert.throws(() => d.decisionsPath({ VITEST: 'true' }), /CCV3_DECISIONS_FILE is not set in a vitest run/, 'VITEST and no override must throw, not name the live file');
  assert.equal(d.decisionsPath({ VITEST: 'true', CCV3_DECISIONS_FILE: '/x/store.json' }), '/x/store.json', 'the override still wins in a vitest run');
  assert.match(d.decisionsPath({}), /[\\/]\.claude[\\/]state[\\/]ccv3-mods[\\/]/, 'a plain run (the live hooks) still reads the live store folder');
});

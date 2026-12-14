// The store, the rollback and the clocks: SK58 to SK68, SK70 to SK75.
// Part of the stamp-keep tests (card stamp-keep-test-speed). The shared helpers are in stamp-keep-fixture.mjs; the failure list is in stamp-keep.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HERE, keepMod, decMod, CARD_FILE, mkdtempSync, git, put, commit, scenario, forkMain, keep, cardEdit, KEY, FREE, stampPath, readText, tapRow, carrySetup, carry, bound, dcall, gitMod, mainEditOfCard } from './stamp-keep-fixture.mjs';

// ---- counsel second read: rows SK58 to SK62 (T2-B local ref, T4-B, E-1, T5 lock bound) ----
test('SK58: the local fork/main ref is moved to a branch that is not on the remote, then the store function is called by hand: refused (T2-B)', async () => {
  const { s, d, store } = await carrySetup({ sideParent: true, fakeFork: true });
  assert.equal(forkMain(s) !== s.base, true, 'the local ref was moved to the side branch');
  const before = [stampPath(s.dir), store].map(readText);
  const r = dcall(d, s, { mainSha: forkMain(s) });
  assert.equal(r.ok, false, 'a caller main sha is not trusted: the remote and GitHub say main is the base');
  assert.match(r.reason, /local fork\/main ref|fork main|fork\/main/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

test('SK59: a stamp.void marker written after the check and before the rows move stops the carry (T4-B)', async () => {
  const { s, d, store } = await carrySetup();
  const before = readText(store);
  const r = dcall(d, s, { deps: { beforeLock: () => writeFileSync(`${stampPath(s.dir)}.void`, JSON.stringify({ void: true, at: new Date(Date.now() + 1000).toISOString() })) } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /stamp\.void|voided/);
  assert.equal(readText(store), before, 'no row moved');
  assert.equal(bound(d, 'review', s.newHead), null);
});

test('SK60: carried rows are tagged carriedFrom, and decisionDropCarried removes them at that head and nothing else (E-1)', async () => {
  const { s, d, store } = await carrySetup();
  assert.equal((await carry(s)).ok, true);
  const rowsNow = JSON.parse(readText(store)).decisions;
  assert.equal(rowsNow[`review\n${KEY}\n${s.newHead}`]?.carriedFrom, s.stampHead, 'the copy in the store names the head it came from');
  assert.equal(rowsNow[`land\n${KEY}\n${s.newHead}`]?.carriedFrom, s.stampHead);
  tapRow(d, { step: 'paid-round', head: s.newHead, label: 'Keep open' }); // a word of Dave at the new head: no carriedFrom
  const miss = d.decisionDropCarried({ head: 'a'.repeat(40) });
  assert.equal(miss.ok, true);
  assert.equal(miss.dropped, 0, 'another head: nothing dropped');
  const r = d.decisionDropCarried({ head: s.newHead });
  assert.equal(r.ok, true);
  assert.equal(r.dropped, 2, 'the review pick and the Land tap');
  assert.equal(bound(d, 'review', s.newHead), null);
  assert.equal(bound(d, 'land', s.newHead), null);
  assert.ok(d.decisionRead({ step: 'paid-round', key: KEY, head: s.newHead }), 'a tap that was not carried stays');
});

test('SK61: a store lock that runs past its bound refuses and is released: the next carry works (T5)', async () => {
  const { s, d, store } = await carrySetup();
  const before = readText(store);
  const r = dcall(d, s, { deps: { inLockDeadlineMs: 1, beforeLock: () => { const end = Date.now() + 20; while (Date.now() < end); } } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /deadline|timeout/);
  assert.equal(readText(store), before);
  const again = dcall(d, s);
  assert.equal(again.ok, true, `the lock was released: ${again.reason}`);
});

test('SK62: the seams of a direct call (findPr, ghMain, rootOfScript, beforeLock) are honored only inside node --test', async () => {
  const keepLib = await keepMod();
  const fake = { findPr: () => null, ghMain: () => null, rootOfScript: '/x', beforeLock: () => {} };
  assert.deepEqual(Object.keys(keepLib.seamsOf(fake)).sort(), Object.keys(fake).sort(), 'inside node --test the seams are honored');
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { assert.deepEqual(keepLib.seamsOf(fake), {}, 'outside node --test they are ignored'); } finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
});

// Counsel third read, optional cleanups E-4 and E-5.
test('SK63: a default attributes file in the user XDG config (merge=union) does not reach the carry, and a repo core.attributesFile is still refused (E-4)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard });
  const home = mkdtempSync(path.join(os.tmpdir(), 'gitxdg-'));
  mkdirSync(path.join(home, 'xdg', 'git'), { recursive: true });
  writeFileSync(path.join(home, 'xdg', 'git', 'attributes'), '* merge=union\n');
  const homeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
  const plain = execFileSync('git', ['-C', s.dir, 'check-attr', 'merge', '--', CARD_FILE], { encoding: 'utf8', env: { ...process.env, ...homeEnv } });
  assert.match(plain, /merge: union/, 'control: plain git applies the default attributes file of the user');
  const { makeGit, replaceRefusal } = await gitMod();
  const saved = Object.fromEntries(Object.keys(homeEnv).map((k) => [k, process.env[k]]));
  Object.assign(process.env, homeEnv);
  try {
    assert.match(makeGit(s.dir)(['check-attr', 'merge', '--', CARD_FILE]).stdout, /merge: unspecified/, 'the safe runner reads no default attributes file');
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  // The override must not hide the repo's own setting from replaceRefusal.
  git(s.dir, 'config', 'core.attributesFile', path.join(s.dir, 'my-attributes'));
  assert.match(replaceRefusal(makeGit(s.dir)) ?? '', /core\.attributesFile/);
});

test('SK64: a merge whose second parent does not descend from stamp.base_commit is refused (E-4)', async () => {
  // Breaks when: proveChain checks only that the second parent is an ancestor of main: an older side-branch commit of main passes with a base_commit that is later than it.
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const firstMerge = s.newHead; // the stamp is taken after the first merge (second parent: main's commit a)
  const a = forkMain(s);
  git(s.dir, 'checkout', '-q', '-b', 'side', s.base);
  put(s.dir, 'docs/notes/side.md', 'side\n');
  const side = commit(s.dir, 'a side branch of main that forks before a');
  git(s.dir, 'checkout', '-q', 'main');
  git(s.dir, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  git(s.dir, 'push', '-q', 'fork', 'main');
  git(s.dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  git(s.dir, 'checkout', '-q', 'card');
  git(s.dir, 'merge', '-q', '--no-ff', '--no-edit', side);
  const head = git(s.dir, 'rev-parse', 'HEAD');
  const stamp = { ...s.stamp, head: firstMerge };
  assert.equal((await keep(s, { stamp, head })).ok, true, 'control: with the honest base_commit the carry is kept');
  const r = await keep(s, { stamp: { ...stamp, base_commit: a }, head });
  assert.equal(r.ok, false, 'a base_commit later than the side branch');
  assert.match(r.why, /base_commit|descend/);
});

test('SK67: decisionDropCarried with nothing to drop neither locks nor rewrites the store, so a failing pre-pr test run cannot touch a live store (seat review, item A)', async () => {
  // Breaks when: the drop goes straight into update(): every failing pre-pr run creates a lock, rewrites the file (here the compact bytes become pretty ones) and makes a store that was missing.
  const root = mkdtempSync(path.join(os.tmpdir(), 'sk67-'));
  const file = path.join(root, 'decisions.json');
  const saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = file;
  try {
    const d = await decMod();
    assert.deepEqual(d.decisionDropCarried({ head: 'a'.repeat(40) }), { ok: true, dropped: 0 });
    assert.deepEqual(readdirSync(root), [], 'a missing store stays missing: no file, no lock, no temp file');
    const text = JSON.stringify({ offers: {}, decisions: { [`review\n${KEY}\n${'b'.repeat(40)}`]: { label: 'x', at: new Date().toISOString() } }, misses: {} });
    writeFileSync(file, text);
    assert.deepEqual(d.decisionDropCarried({ head: 'a'.repeat(40) }), { ok: true, dropped: 0 });
    assert.equal(readText(file), text, 'the bytes of the store are untouched');
    assert.deepEqual(readdirSync(root), ['decisions.json'], 'no lock file or temp file is left');
    writeFileSync(file, '{ not json');
    assert.equal(d.decisionDropCarried({ head: 'a'.repeat(40) }).ok, false, 'an unreadable store is still refused, not read as empty');
  } finally { if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved; }
});

test('SK68: --check says it does not check the PR body on GitHub (seat review, item G)', () => {
  // Breaks when: the --check line is dropped: a green --check reads as a full proof, but it hands the predicate the body hash of the stamp itself, so a PR body that changed on GitHub passes.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sk68-'));
  const r = spawnSync(process.execPath, [path.join(HERE, 'stamp-keep.mjs'), '--check'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 1, `not a checkout: the stamp is voided (${r.stderr})`);
  assert.match(r.stderr, /--check does not check the PR body on GitHub; --carry does/);
  const j = spawnSync(process.execPath, [path.join(HERE, 'stamp-keep.mjs'), '--check', '--json'], { cwd: dir, encoding: 'utf8' });
  assert.doesNotMatch(j.stderr, /does not check the PR body/, '--json output stays a clean answer');
});

test('SK66: a stamp write that fails after the rows moved puts the rows back at the old head and says to run --carry again (seat review, item D)', async () => {
  // Breaks when: decisionCarry moves the rows, then writeCarriedStamp throws and nothing undoes the move: the Land tap stands at the new head while the stamp stays at the old one.
  const { s, d } = await carrySetup();
  const bad = await carry(s, { failStampWrite: true });
  assert.equal(bad.ok, false, 'a failed stamp write is a failed carry');
  assert.match(bad.why, /run --carry again/);
  assert.equal(bound(d, 'land', s.newHead), null, 'no Land tap stands at the new head');
  assert.equal(bound(d, 'review', s.newHead), null, 'no review pick stands at the new head');
  assert.ok(bound(d, 'land', s.stampHead), 'the Land tap is back at the old head');
  assert.ok(bound(d, 'review', s.stampHead), 'the review pick is back at the old head');
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.stampHead, 'the stamp was not changed');
  const again = await carry(s);
  assert.equal(again.ok, true, again.why);
  assert.ok(bound(d, 'land', s.newHead), 'the second carry moves the rows');
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.newHead);
});

test('SK71: a tap recorded at the old head while the stamp write fails survives the rollback, and the reason names what is back and what is not (CodeRabbit decisions.mjs:646 and :654)', async () => {
  // Breaks when: undoCarry writes the archived row over the live row at the old head (a newer tap is lost), or says "the rows are back" after it skipped one.
  const { s, d } = await carrySetup();
  const newer = 'Land now (Recommended)';
  const bad = await carry(s, { failStampWrite: true, afterStore: () => tapRow(d, { step: 'land', head: s.stampHead, label: newer }) });
  assert.equal(bad.ok, false, 'a failed stamp write is a failed carry');
  assert.equal(d.decisionRowRead({ step: 'land', key: KEY, head: s.stampHead })?.label, newer, 'the newer tap at the old head is kept');
  assert.equal(bound(d, 'land', s.newHead), null, 'the copy of the failed carry at the new head is removed');
  assert.equal(bound(d, 'review', s.newHead), null, 'the review copy at the new head is removed');
  assert.equal(d.decisionRowRead({ step: 'review', key: KEY, head: s.stampHead })?.label, FREE, 'the review pick is back at the old head');
  assert.match(bad.why, /back at the old head: review/);
  assert.match(bad.why, /newer tap stands at the old head\): land/);
  assert.doesNotMatch(bad.why, /the rows are back at the old head/, 'it must not claim that every row is back');
});

test('SK73: a rollback does not put a tap back live when the carried copy at the new head was already gone (seat pre-slot review, must-fix 1)', async () => {
  // Breaks when: undoCarry restores the archived row at the old head although the copy at the new head is gone (a failing pre-pr dropped it, or Dave tapped again at the new head): the keep-less rule breaks, the tap is live again.
  const { s, d } = await carrySetup();
  const bad = await carry(s, { failStampWrite: true, afterStore: () => { assert.equal(d.decisionDropCarried({ head: s.newHead }).dropped, 2, 'a failing run drops both copies at the new head'); } });
  assert.equal(bad.ok, false);
  assert.equal(bound(d, 'land', s.stampHead), null, 'no Land tap is live at the old head');
  assert.equal(bound(d, 'review', s.stampHead), null, 'no review pick is live at the old head');
  assert.match(bad.why, /not restored \(the copy at the new head was already gone\): review, land/);
  assert.doesNotMatch(bad.why, /back at the old head/);
});

test('SK74: a rollback of a stamp-only carry (no row moved) says so in plain words (seat pre-slot review, should-fix)', async () => {
  // Breaks when: undoCarry builds its reason from an empty list: "...; ; run --carry again".
  const { s, d } = await carrySetup();
  for (const step of ['review', 'land']) assert.equal(d.decisionUse({ step, key: KEY, head: s.stampHead }).ok, true, `${step} is used up: nothing moves`);
  const bad = await carry(s, { failStampWrite: true });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /no row had moved: nothing to put back/);
  assert.doesNotMatch(bad.why, /; ;/);
});

test('SK75: a carry that cannot write its log leaves the store byte for byte as it was, with no empty carries section (seat re-review, nit 4)', async () => {
  // Breaks when: the carries section is created before the log line is written and the refusal does not remove it: update() then writes `"carries": {}` into a store the carry did not change.
  const { s, d, store } = await carrySetup();
  const storeBefore = readText(store);
  const savedLog = process.env.CCV3_DECISION_LOG_FILE;
  process.env.CCV3_DECISION_LOG_FILE = path.join(store, 'unwritable.jsonl'); // a path under a FILE: the log line cannot be written
  let bad;
  try { bad = await carry(s); } finally { process.env.CCV3_DECISION_LOG_FILE = savedLog; }
  assert.equal(bad.ok, false, 'a carry that cannot log its move is refused');
  assert.match(bad.why, /carry-log/);
  assert.equal(readText(store), storeBefore, 'the store is byte for byte as it was');
  assert.equal('carries' in JSON.parse(readText(store)), false, 'no empty carries section');
  assert.ok(bound(d, 'land', s.stampHead), 'the Land tap stays at the old head');
});

test('SK72: a rollback that finds the saved rows gone does not claim they are back (CodeRabbit decisions.mjs:654)', async () => {
  // Breaks when: undoCarry reports "back at the old head" for a step it could not restore. Here the `carries` section is gone when the rollback takes the lock (a prune or a cleanup), so nothing can be restored.
  const { s, d, store } = await carrySetup();
  const bad = await carry(s, { failStampWrite: true, afterStore: () => { const doc = JSON.parse(readText(store)); delete doc.carries; writeFileSync(store, JSON.stringify(doc)); } });
  assert.equal(bad.ok, false);
  assert.doesNotMatch(bad.why, /back at the old head/);
  assert.match(bad.why, /not restored \(the saved row is gone\): review, land/);
  assert.equal(bound(d, 'land', s.newHead), null, 'the copy of the failed carry at the new head is still removed');
  assert.equal(bound(d, 'land', s.stampHead), null, 'nothing is invented at the old head');
});

test('SK70: a stamp that turns 24 hours old while the carry waits for the locks is not carried; the same stamp with no wait is (CodeRabbit decisions.mjs:595)', async () => {
  // Breaks when: the age of the stamp is read only before the locks. A stamp 2 min under the limit passes the pre-lock read (and the control below, which runs a few seconds later); the in-lock clock
  // (the test-only seam `now`) is 200 s later, so the stamp is 80 s over.
  const base = Date.now();
  const at = new Date(base - (24 * 3600 * 1000 - 120_000)).toISOString();
  const { s, d, store } = await carrySetup({ at });
  const storeBefore = readText(store);
  const late = await carry(s, { now: () => base + 200_000 }); // a pinned in-lock clock: the stamp is 80 s over, however long the test takes
  assert.equal(late.ok, false, 'the stamp is over 24 hours old by the in-lock clock');
  assert.match(late.why, /turned 24 hours old while the carry waited for the locks/, 'the reason is the in-lock one, not the pre-lock one');
  assert.equal(readText(store), storeBefore, 'a refusal leaves the store byte for byte as it was (seat review: the age check sits above the carries section)');
  assert.equal(bound(d, 'land', s.newHead), null, 'no Land tap moved to the new head');
  assert.equal(bound(d, 'review', s.newHead), null, 'no review pick moved to the new head');
  assert.ok(bound(d, 'land', s.stampHead), 'the Land tap stays at the old head');
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.stampHead, 'the stamp file is unchanged');
  const control = await carry(s);
  assert.equal(control.ok, true, `control: the same stamp with no wait carries (${control.why})`);
  assert.ok(bound(d, 'land', s.newHead), 'control: the Land tap moved');
});

test('SK65: the inherited line-end config is read inside the deadline: a deadline in the past spawns no git config (E-5)', async () => {
  // Breaks when: inheritedConfigArgs ignores the deadline, so two 5 s git config calls run before the in-lock deadline of 8 s starts (a lock held for about 18 s).
  const { inheritedConfigArgs } = await gitMod();
  const home = mkdtempSync(path.join(os.tmpdir(), 'gitcfg-'));
  writeFileSync(path.join(home, '.gitconfig'), '[core]\n\tautocrlf = true\n');
  const homeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
  const saved = Object.fromEntries(Object.keys(homeEnv).map((k) => [k, process.env[k]]));
  Object.assign(process.env, homeEnv);
  try {
    assert.ok(inheritedConfigArgs(Date.now() + 60_000).includes('core.autocrlf=true'), 'control: with time left the global setting is passed on');
    assert.deepEqual(inheritedConfigArgs(Date.now() - 1), [], 'past the deadline nothing is spawned and nothing is passed');
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

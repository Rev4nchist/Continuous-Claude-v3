// Tests for lib/stamp-keep.mjs (card prepr-stamp-disjoint-merge): a pre-pr stamp and the review pick and Land tap of a card survive a merge of
// fork/main when the merged main commits touch none of the card's files and select none of the gates the stamp ran. Any overlap still voids.
// Run: node --test scripts/github/stamp-keep.test.mjs
// Each repo test builds a real throwaway git repo (main, refs/remotes/fork/main, a card branch, a real merge). No network, no live store.
//
// How the unit can fail, and the test that catches it:
//   a merge that brings in no overlapping file voids the stamp (the old behaviour)                  -> SK1, SK6
//   main touches a file of the card, and the stamp is kept                                           -> SK2
//   main touches a file that selects a gate the stamp ran, and the stamp is kept                     -> SK3, SK4
//   main touches an input of the always gate (context-budget), and the stamp is kept                 -> SK5
//   a card commit sits between the stamp head and the merge, and the stamp is kept                   -> SK7
//   the stamp is too old or its body hash changed, and the stamp is kept                             -> SK8
//   the merged second parent is not on fork/main, and the stamp is kept                              -> SK12
//   the carry misses the stamp or a tap, writes one of them only, or carries a row it must not       -> SK9, SK10, SK11
//
// Change that breaks each row (the mutation check):
//   SK1, SK6 stampKeep returns ok:false for any merge; SK2 the card-file test is removed; SK3 and SK4 the gate overlap test is removed;
//   SK5 the context-budget input test is removed; SK7 the merge chain test is removed; SK8 the age or body test is removed;
//   SK12 the fork/main ancestor test is removed; SK9 to SK11 decisionCarry or carryStamp is left empty, or carries every step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const keepMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep.mjs')).href);
const decMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'decisions.mjs')).href);
const { gatesFor } = await import(pathToFileURL(path.join(HERE, 'pre-pr.mjs')).href);

const CARD_FILE = 'scripts/github/lib/card-file.mjs';
const BASE_TEXT = `${['line one', '', '', '', '', '', '', '', '', 'last line'].join('\n')}\n`;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
const commit = (dir, message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };

/** A repo whose base has CARD_FILE. The card edits `cardEdits` (name -> text), main edits `mainEdits`; then main is merged into the card. */
function scenario({ cardEdits, mainEdits, between = false, sideParent = false, at = new Date().toISOString(), bodySha = 'b'.repeat(64) }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'commit.gpgsign', 'false');
  put(dir, CARD_FILE, BASE_TEXT);
  put(dir, 'README.md', 'base\n');
  const base = commit(dir, 'base');
  git(dir, 'update-ref', 'refs/remotes/fork/main', base);
  git(dir, 'checkout', '-q', '-b', 'card');
  for (const [name, text] of Object.entries(cardEdits)) put(dir, name, text);
  const stampHead = commit(dir, 'card work');
  if (between) { put(dir, 'scripts/github/lib/later.mjs', 'export const later = 1;\n'); commit(dir, 'card work after the stamp'); }
  if (sideParent) {
    git(dir, 'checkout', '-q', '-b', 'other', base);
    put(dir, 'docs/notes/side.md', 'side\n');
    commit(dir, 'a side branch that is not on fork/main');
    git(dir, 'checkout', '-q', 'card');
    git(dir, 'merge', '-q', '--no-edit', 'other');
  } else {
    git(dir, 'checkout', '-q', 'main');
    for (const [name, text] of Object.entries(mainEdits)) put(dir, name, text);
    commit(dir, 'main work');
    git(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
    git(dir, 'checkout', '-q', 'card');
    git(dir, 'merge', '-q', '--no-edit', 'refs/remotes/fork/main');
  }
  const newHead = git(dir, 'rev-parse', 'HEAD');
  const cardNames = Object.keys(cardEdits);
  const stamp = { head: stampHead, branch: 'card', at, body_sha256: bodySha, base_commit: base, results: gatesFor(cardNames).map((g) => ({ step: `gate:${g.id}`, status: 'PASS', detail: '' })) };
  return { dir, base, stampHead, newHead, stamp };
}
const keep = async (s, over = {}) => (await keepMod()).stampKeep({ stamp: s.stamp, head: s.newHead, cwd: s.dir, bodySha: 'b'.repeat(64), ...over });
const cardEdit = { [CARD_FILE]: BASE_TEXT.replace('line one', 'card line') };

test('SK1: a merge of main that touches no card file and selects no stamp gate keeps the stamp', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep(s);
  assert.equal(r.ok, true, r.why);
});

test('SK2: main touches a card file (a different part of it, so the merge is clean): the stamp is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /card file|card-file\.mjs/i);
});

test('SK3: main touches a file that selects a gate the stamp ran (a github test file): the stamp is voided and the reason names the gate', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'scripts/github/other.test.mjs': 'export {};\n' } });
  assert.ok(s.stamp.results.some((x) => x.step === 'gate:github-tests'), 'the stamp ran github-tests');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /github-tests/);
});

test('SK4: the card changed a hook source file and main changes another one: the hooks gates overlap and the stamp is voided', async () => {
  const s = scenario({ cardEdits: { '.claude/hooks/src/card-hook.ts': 'export const a = 1;\n' }, mainEdits: { '.claude/hooks/src/other-hook.ts': 'export const b = 2;\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /hooks/);
});

test('SK5: main touches an always-loaded rule file (an input of the context-budget gate): the stamp is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { '.claude/rules-src/new-rule.md': 'a rule\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /context-budget|rules-src/);
});

test('SK6: main touches only a path no surface owns: the stamp is kept', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'misc/unowned.txt': 'nothing owns this\n' } });
  const r = await keep(s);
  assert.equal(r.ok, true, r.why);
});

test('SK7: a card commit sits between the stamp head and the merge: the stamp is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, between: true });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /merge|commit/i);
});

test('SK8: a stamp older than 24 hours, or with another body hash, is voided', async () => {
  const old = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, at: new Date(Date.now() - 25 * 3600 * 1000).toISOString() });
  const a = await keep(old);
  assert.equal(a.ok, false);
  assert.match(a.why, /24 hours|older/i);
  const fresh = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const b = await keep(fresh, { bodySha: 'c'.repeat(64) });
  assert.equal(b.ok, false);
  assert.match(b.why, /body/i);
});

test('SK12: a merge whose second parent is not on fork/main is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: {}, sideParent: true });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /fork\/main/);
});

// ---- the carry: the stamp file and the unused pick and Land tap move to the new head, in one step ----
const OPTIONS = [{ label: 'No review, land on CI ($0)' }, { label: 'Keep open' }];
const spec = () => ({ header: 'Q', question: 'q?', options: OPTIONS });
const freshStore = () => { process.env.CCV3_DECISIONS_FILE = path.join(mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-store-')), 'decisions.json'); };
function tapRow(d, { step, key, head, label }) {
  assert.equal(d.offerWrite({ step, key, head, spec: spec(), tree: 't'.repeat(40), cwd: '/x' }).ok, true);
  assert.equal(d.decisionRecord({ step, key, head, label, entry: 'cli' }).ok, true);
}

test('SK9: the carry moves the stamp and the unused review pick and Land tap to the new head', async () => {
  freshStore();
  const d = await decMod();
  const k = await keepMod();
  const KEY = 'Rev4nchist/Continuous-Claude-v3#900';
  const H1 = 'a'.repeat(40);
  const H2 = 'd'.repeat(40);
  tapRow(d, { step: 'review', key: KEY, head: H1, label: 'No review, land on CI ($0)' });
  tapRow(d, { step: 'land', key: KEY, head: H1, label: 'Keep open' });
  const stampFile = path.join(mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-file-')), 'stamp.json');
  const stamp = { head: H1, branch: 'card', at: new Date().toISOString(), body_sha256: 'b'.repeat(64), base_commit: 'e'.repeat(40), results: [{ step: 'gate:github-tests', status: 'PASS', detail: '' }] };
  writeFileSync(stampFile, JSON.stringify(stamp));
  assert.equal(k.carryStamp({ stampFile, from: H1, head: H2 }).ok, true);
  const out = JSON.parse(readFileSync(stampFile, 'utf8'));
  assert.equal(out.head, H2);
  assert.equal(out.kept_from, H1);
  assert.equal(out.at, stamp.at, 'the stamp time is not renewed');
  assert.deepEqual(out.results, stamp.results);
  const r = d.decisionCarry({ key: KEY, fromHead: H1, toHead: H2 });
  assert.equal(r.ok, true);
  assert.deepEqual([...r.carried].sort(), ['land', 'review']);
  for (const step of ['review', 'land']) {
    assert.ok(d.decisionRead({ step, key: KEY, head: H2 }), `${step} is bound to the new head`);
    assert.equal(d.decisionRead({ step, key: KEY, head: H1 }), null, `${step} is gone from the old head`);
  }
});

test('SK10: the carry leaves the open-pr, paid-round and cli-skip rows alone, and carries nothing that is not there', async () => {
  freshStore();
  const d = await decMod();
  const KEY = 'Rev4nchist/Continuous-Claude-v3#901';
  const BRANCH = 'Rev4nchist/Continuous-Claude-v3@card/x';
  const H1 = 'a'.repeat(40);
  const H2 = 'd'.repeat(40);
  tapRow(d, { step: 'paid-round', key: KEY, head: H1, label: 'Keep open' });
  tapRow(d, { step: 'open-pr', key: BRANCH, head: H1, label: 'Keep open' });
  tapRow(d, { step: 'cli-skip', key: BRANCH, head: H1, label: 'Keep open' });
  const r = d.decisionCarry({ key: KEY, fromHead: H1, toHead: H2 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.carried, []);
  assert.ok(d.decisionRead({ step: 'paid-round', key: KEY, head: H1 }), 'the paid tap stays at the old head');
  assert.equal(d.decisionRead({ step: 'paid-round', key: KEY, head: H2 }), null);
  assert.ok(d.decisionRead({ step: 'open-pr', key: BRANCH, head: H1 }));
  assert.ok(d.decisionRead({ step: 'cli-skip', key: BRANCH, head: H1 }));
});

test('SK11: a second carry finds nothing to carry and writes nothing', async () => {
  freshStore();
  const d = await decMod();
  const KEY = 'Rev4nchist/Continuous-Claude-v3#902';
  const H1 = 'a'.repeat(40);
  const H2 = 'd'.repeat(40);
  tapRow(d, { step: 'review', key: KEY, head: H1, label: 'No review, land on CI ($0)' });
  assert.deepEqual(d.decisionCarry({ key: KEY, fromHead: H1, toHead: H2 }).carried, ['review']);
  const before = readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8');
  assert.deepEqual(d.decisionCarry({ key: KEY, fromHead: H1, toHead: H2 }).carried, []);
  assert.equal(readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8'), before, 'the store file is byte for byte the same');
});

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
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync as realMkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const keepMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep.mjs')).href);
const decMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'decisions.mjs')).href);
const { gatesFor } = await import(pathToFileURL(path.join(HERE, 'pre-pr.mjs')).href);

// The PR body that pre-pr checked: the stamp holds its hash and the carry demands that the PR body on GitHub hashes the same (counsel E4).
const PR_BODY = 'PR body\n';
const BODY_SHA = createHash('sha256').update(PR_BODY).digest('hex');
const REAL_CONFIG = readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8');
const CARD_FILE = 'scripts/github/lib/card-file.mjs';
const BASE_TEXT = `${['line one', '', '', '', '', '', '', '', '', 'last line'].join('\n')}\n`;
// Every temp folder of this file is made through this wrapper and removed once, after the last test (CodeRabbit stamp-keep.test.mjs:74): the scenarios copy a repository and a bare remote each.
const MADE = [];
const mkdtempSync = (prefix) => { const dir = realMkdtempSync(prefix); MADE.push(dir); return dir; };
after(() => { for (const dir of MADE) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a folder that stays is a temp folder */ } } });
// The fixture git calls run with no GIT_* variable of the caller (CodeRabbit stamp-keep.test.mjs:40): a suite that a git hook starts would aim `git add` and `git commit` at the hook's repository.
// The deliberate injection (SK42) goes to the code under test, which strips it again.
const cleanGitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() }).trim();
const put = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
const commit = (dir, message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };

/** A repo whose base has CARD_FILE. The card edits `cardEdits` (name -> text), main edits `mainEdits`; then main is merged into the card. */
// The base repo and its bare remote are built once and copied for every row: the git calls that build them cost seconds per row on this machine.
let BASE = null;
function baseRepo() {
  if (BASE) return BASE;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-base-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'commit.gpgsign', 'false');
  put(dir, CARD_FILE, BASE_TEXT);
  put(dir, 'README.md', 'base\n');
  put(dir, 'scripts/github/lib/helper.mjs', 'export const h = 1;\n'); // a module that a card file may import (SK38)
  put(dir, 'scripts/rules/context-budget-guard.mjs', 'export {};\n'); // the script of the always gate: its closure is read too (E3)
  put(dir, 'scripts/github/pre-pr.mjs', 'export const stub = 1;\n'); // the closure of the gate table starts here; a stamp head with no such file cannot be checked and voids
  put(dir, 'review-router.config.json', REAL_CONFIG); // the deny floor reads the control_plane and critical globs from this file AT THE STAMP HEAD (critic 1)
  const base = commit(dir, 'base');
  git(dir, 'update-ref', 'refs/remotes/fork/main', base);
  // The real fork/main is a bare remote. The predicate reads it with ls-remote, never the local ref (SK14).
  const remote = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-base-remote-'));
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(dir, 'remote', 'add', 'fork', remote);
  git(dir, 'push', '-q', 'fork', 'main');
  BASE = { dir, remote, base };
  return BASE;
}
// `driver`: 'both' sets merge.ours.driver=true and .git/info/attributes `* merge=ours` BEFORE the merge, so git keeps the card side of a file that both sides edited and drops main's edit
// with no conflict (counsel T1-B). 'config' and 'attributes' set only one half (the merge is then an ordinary one).
function scenario({ cardEdits, mainEdits, between = false, sideParent = false, fakeFork = false, evil = false, driver = null, at = new Date().toISOString(), bodySha = BODY_SHA }) {
  const b = baseRepo();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-'));
  const remote = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-remote-'));
  cpSync(b.dir, dir, { recursive: true });
  cpSync(b.remote, remote, { recursive: true });
  git(dir, 'remote', 'set-url', 'fork', remote);
  const base = b.base;
  git(dir, 'checkout', '-q', '-b', 'card');
  for (const [name, text] of Object.entries(cardEdits)) put(dir, name, text);
  const stampHead = commit(dir, 'card work');
  if (between) { put(dir, 'scripts/github/lib/later.mjs', 'export const later = 1;\n'); commit(dir, 'card work after the stamp'); }
  if (sideParent) {
    git(dir, 'checkout', '-q', '-b', 'other', base);
    put(dir, 'docs/notes/side.md', 'side\n');
    const side = commit(dir, 'a side branch that is not on fork/main');
    if (fakeFork) git(dir, 'update-ref', 'refs/remotes/fork/main', side); // the local ref lies; the bare remote still has base only
    git(dir, 'checkout', '-q', 'card');
    git(dir, 'merge', '-q', '--no-edit', 'other');
  } else {
    git(dir, 'checkout', '-q', 'main');
    for (const [name, text] of Object.entries(mainEdits)) put(dir, name, text);
    commit(dir, 'main work');
    git(dir, 'push', '-q', 'fork', 'main');
    git(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
    git(dir, 'checkout', '-q', 'card');
    if (driver === 'both' || driver === 'config') git(dir, 'config', 'merge.ours.driver', 'true');
    if (driver === 'both' || driver === 'attributes') { mkdirSync(path.join(dir, '.git', 'info'), { recursive: true }); writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '* merge=ours\n'); }
    git(dir, 'merge', '-q', '--no-edit', 'refs/remotes/fork/main');
  }
  let clean = null;
  if (evil) { clean = git(dir, 'rev-parse', 'HEAD'); put(dir, 'misc/evil.txt', 'an edit that neither parent has\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--amend', '--no-edit'); }
  const newHead = git(dir, 'rev-parse', 'HEAD');
  const cardNames = Object.keys(cardEdits);
  const stamp = { head: stampHead, branch: 'card', at, body_sha256: bodySha, base_commit: base, results: gatesFor(cardNames).map((g) => ({ step: `gate:${g.id}`, status: 'PASS', detail: '' })) };
  return { dir, remote, base, stampHead, newHead, stamp, clean };
}
// `rootOfScript` is the checkout the lib runs from. In production it is the lib's own checkout and must equal the top level of cwd (SK31). The tests run the
// lib from this worktree on a throwaway repo, so the helpers say the throwaway repo is the script root; SK31 overrides it.
// `ghMain` is what GitHub reports for main. The tests have no GitHub: it answers with the main of the ORIGINAL bare remote (s.remote), which the helper keeps fixed even when a test repoints `fork` (SK36).
const forkMain = (s) => git(s.dir, 'rev-parse', 'refs/remotes/fork/main');
const ghOf = (s) => () => git(s.dir, 'ls-remote', s.remote, 'refs/heads/main').split('\t')[0] || null;
const keep = async (s, over = {}) => (await keepMod()).stampKeep({ stamp: s.stamp, head: s.newHead, cwd: s.dir, bodySha: BODY_SHA, rootOfScript: s.dir, ghMain: ghOf(s), ...over });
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

// CodeRabbit round 1 on PR 1081, stamp-keep.mjs:286: `gatesFor(main files)` drops opc-pytest when main touches no OPC test file, so the stamp-gate check alone would keep a stamp that ran
// opc-pytest across a main change to OPC code. The card claims "main selects no gate the stamp ran". These rows run the real gate table and pin the outcome, whichever gate does the voiding.
const OPC_TEST = { 'opc/tests/unit/test_widget.py': 'def test_widget():\n    assert True\n' };
test('SK69: the stamp ran opc-pytest; main changes OPC production code, a non-code OPC file or an OPC test: the stamp is voided each time (CodeRabbit 286)', async () => {
  for (const [name, mainEdits] of [
    ['production code', { 'opc/scripts/core/widget.py': 'x = 1\n' }],
    ['a non-code OPC file', { 'opc/pyproject.toml': '[project]\nname = "opc"\n' }],
    ['an OPC test file', { 'opc/tests/unit/test_other.py': 'def test_other():\n    assert True\n' }],
  ]) {
    const s = scenario({ cardEdits: { ...cardEdit, ...OPC_TEST }, mainEdits });
    assert.ok(s.stamp.results.some((x) => x.step === 'gate:opc-pytest'), `${name}: the stamp ran opc-pytest`);
    const r = await keep(s);
    assert.equal(r.ok, false, `${name}: a main change under opc/ must void a stamp that ran opc-pytest`);
    assert.match(r.why, /main selects a gate the stamp ran: .*opc-/, name);
  }
});

test('SK69b: the same stamp, main changes only a doc: the stamp is kept, so the opc rule does not turn the carry off', async () => {
  const s = scenario({ cardEdits: { ...cardEdit, ...OPC_TEST }, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  assert.ok(s.stamp.results.some((x) => x.step === 'gate:opc-pytest'), 'the stamp ran opc-pytest');
  const r = await keep(s);
  assert.equal(r.ok, true, r.why);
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

// ---- the carry: ONE entry, the folder only (aegis item 1: no head, key, stamp or verdict flag; the carry runs the predicate itself) ----
// carryFromCwd({ cwd, deps }) reads the new head from HEAD, the old head and the branch from the stamp file under cwd, and the PR key through
// deps.findPr({ cwd, branch }) -> { key, headSha } (the real one asks GitHub; the tests inject it). deps.gatesFor stands in for the new head's gate table.
const KEY = 'Rev4nchist/Continuous-Claude-v3#900';
const FREE = 'No review, land on CI ($0)';
const PRICED = 'CodeRabbit review (may cost up to $4.75)';
const spec = (label = FREE) => ({ header: 'Q', question: 'q?', options: [{ label }, { label: label === 'Keep open' ? 'Other' : 'Keep open' }] });
const stampPath = (dir) => path.join(dir, '.claude', 'cache', 'pre-pr', 'stamp.json');
const readText = (f) => readFileSync(f, 'utf8');
function tapRow(d, { step, key = KEY, head, label }) {
  assert.equal(d.offerWrite({ step, key, head, spec: spec(label), tree: 't'.repeat(40), cwd: '/x' }).ok, true);
  assert.equal(d.decisionRecord({ step, key, head, label, entry: 'cli' }).ok, true);
}
/** A scenario plus a fresh store, a fresh log, a stamp file under the repo, and a free review pick and a Land tap at the stamp head. */
async function carrySetup(opts = {}) {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, ...opts });
  const root = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-store-'));
  process.env.CCV3_DECISIONS_FILE = path.join(root, 'decisions.json');
  process.env.CCV3_DECISION_LOG_FILE = path.join(root, 'decision-log.jsonl');
  const d = await decMod();
  (await keepMod()).setTestSeams({ rootOfScript: s.dir });
  tapRow(d, { step: 'review', head: s.stampHead, label: FREE });
  tapRow(d, { step: 'land', head: s.stampHead, label: 'Keep open' });
  mkdirSync(path.dirname(stampPath(s.dir)), { recursive: true });
  writeFileSync(stampPath(s.dir), JSON.stringify(s.stamp));
  return { s, d, store: process.env.CCV3_DECISIONS_FILE, log: process.env.CCV3_DECISION_LOG_FILE };
}
const findPrFor = (s) => ({ findPr: () => ({ number: 900, headSha: s.stampHead, body: PR_BODY }) }); // the key is read from the PR number: Rev4nchist/Continuous-Claude-v3#900 = KEY
const carry = async (s, deps = {}) => (await keepMod()).carryFromCwd({ cwd: s.dir, deps: { ...findPrFor(s), rootOfScript: s.dir, ghMain: ghOf(s), ...deps } });
const bound = (d, step, head) => d.decisionRead({ step, key: KEY, head });
// The store function takes the folder and two heads. It reads fork main, the PR and the body hash itself, before any lock (counsel T2-B, E4). `over.deps` are test seams.
const dcall = (d, s, over = {}) => { const { deps, ...rest } = over; return d.decisionCarry({ cwd: s.dir, fromHead: s.stampHead, toHead: s.newHead, ...rest, deps: { ...findPrFor(s), rootOfScript: s.dir, ghMain: ghOf(s), ...deps } }); };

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

test('SK13: an evil merge (an edit that neither parent has) is not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, evil: true });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /merge-tree|hand edit|neither parent/i);
});

test('SK14: the local fork/main ref lies (it points at a side commit; the bare remote does not): not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: {}, sideParent: true, fakeFork: true });
  assert.equal(git(s.dir, 'rev-parse', 'refs/remotes/fork/main') !== git(s.dir, 'ls-remote', 'fork', 'refs/heads/main').split('\t')[0], true, 'the lie is set up');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /ls-remote|remote main|fork\/main/i);
});

// The hard-coded part of the floor (critic 1: real paths; ship-ask and land-decision read the stamp or taps), plus one sample path per control_plane
// and critical glob of the config as it is at the stamp head. A glob with ** becomes a/b, a glob with * becomes x.
const FLOOR_FIXED = [
  '.claude/hooks/dist/decision-gate.mjs', '.github/workflows/ci.yml', 'package.json', 'package-lock.json', '.claude/hooks/tsconfig.json', '.claude/hooks/vitest.config.ts',
  'scripts/github/lib/decisions.mjs', '.claude/hooks/src/decision-gate.ts', '.claude/hooks/src/shared/standing-open.ts', '.claude/hooks/src/shared/decisions-store.ts',
  'scripts/coordination/v710-check.mjs', 'scripts/coordination/seat-facts.mjs', 'scripts/github/lib/stamp-keep.mjs', 'scripts/github/stamp-keep.mjs', 'scripts/github/lib/file-lock.mjs',
  'review-router.config.json', 'scripts/github/ship-ask.mjs', 'scripts/github/land-decision.mjs', 'scripts/github/pr-checkpoint.mjs', 'scripts/github/pre-pr.mjs',
];
const sampleOf = (glob) => glob.replace(/\*\*/g, 'a/b').replace(/\*/g, 'x');
const cfg = JSON.parse(REAL_CONFIG);
const FLOOR_GLOBS = [...new Set([...cfg.checkpoint.critical, ...cfg.checkpoint.parser, ...cfg.matrix.control_plane])].map(sampleOf);
for (const name of [...new Set([...FLOOR_FIXED, ...FLOOR_GLOBS])]) {
  test(`SK15: main touches ${name} (the deny floor): not ok`, async () => {
    const s = scenario({ cardEdits: cardEdit, mainEdits: { [name]: 'x\n' } });
    const r = await keep(s);
    assert.equal(r.ok, false);
    assert.match(r.why, /deny floor: \S+ matches \S+/, 'the floor names the glob it matched (the import closure has its own wording)');
  });
}

test('SK16: the new head\'s gate table adds a gate that covers a card file: not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const widened = (names) => [...gatesFor(names), ...(names.includes(CARD_FILE) ? [{ id: 'brand-new-gate' }] : [])];
  const r = await keep(s, { gatesFor: widened });
  assert.equal(r.ok, false);
  assert.match(r.why, /brand-new-gate/);
});

test('SK17: the stamp changes between the check and the write: the carry aborts and writes nothing', async () => {
  const { s, store } = await carrySetup();
  const storeBefore = readText(store);
  const r = await carry(s, { beforeWrite: () => writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, body_sha256: 'f'.repeat(64) })) });
  assert.equal(r.ok, false);
  assert.match(r.why, /changed/i);
  assert.equal(readText(store), storeBefore);
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.stampHead, 'the stamp is not rewritten');
});

// Pre-pr writes a stamp only after a full pass (critic 6), so this row is a defence in depth: a stamp with any row that is not PASS is never carried.
test('SK18: a stamp with a result row that is not PASS voids the carry', async () => {
  const { s } = await carrySetup();
  const stamp = JSON.parse(readText(stampPath(s.dir)));
  stamp.results.push({ step: 'gate:github-tests', status: 'FAIL', detail: 'x' });
  writeFileSync(stampPath(s.dir), JSON.stringify(stamp));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /FAIL/);
});

test('SK19: the stamp is for another branch: not ok', async () => {
  const { s } = await carrySetup();
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, branch: 'another-card' }));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /branch/i);
});

test('SK20: the stamp head is AHEAD of the current head (a rewound branch): not ok', async () => {
  const { s } = await carrySetup();
  git(s.dir, 'reset', '-q', '--hard', s.stampHead);
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, head: s.newHead }));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /ancestor|rewound|ahead/i);
});

test('SK21: a null base_commit in the stamp: not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep({ ...s, stamp: { ...s.stamp, base_commit: null } });
  assert.equal(r.ok, false);
  assert.match(r.why, /base_commit/);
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

test('SK30: the deny floor reads its globs at the STAMP head: main empties the config and touches a guard file, and the guard glob still stops it', async () => {
  // The config itself is on the fixed floor, so the config edit alone would void. The guard path sorts BEFORE the config in the name list, so the reason names the glob
  // only when the globs come from the stamp head. A floorGlobs that read the merged head would see an empty list and name the config instead.
  const s = scenario({ cardEdits: cardEdit, mainEdits: { '.claude/hooks/src/x-guard.ts': 'export {};\n', 'review-router.config.json': JSON.stringify({ checkpoint: { critical: [], parser: [] }, matrix: { control_plane: [] } }) } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /x-guard\.ts matches \.claude\/hooks\/src\/\*-guard\.ts/);
});

test('SK31: the script run from another checkout than the folder given is refused (the lib and its imports must be the folder\'s own)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep(s, { rootOfScript: path.join(os.tmpdir(), 'somewhere-else') });
  assert.equal(r.ok, false);
  assert.match(r.why, /checkout|root/i);
});

test('SK32: a dirty tracked file in the folder is refused (the import of the gate table would run uncommitted code)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  writeFileSync(path.join(s.dir, 'README.md'), 'changed after the merge\n');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /dirty|uncommitted/i);
});

// The CLI runs with a throwaway folder as cwd (critic 7): a wrong implementation must never touch the live stamp.
const runCli = (cwd, ...args) => {
  try { return { code: 0, out: execFileSync('node', [path.join(HERE, 'stamp-keep.mjs'), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }; }
};
test('SK27: the CLI takes the folder only and rejects a head, key, stamp or verdict flag', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-cli-'));
  for (const flag of ['--head', '--from', '--to', '--key', '--stamp', '--verdict']) {
    const r = runCli(tmp, '--carry', flag, 'x');
    assert.notEqual(r.code, 0, `${flag} is refused`);
    assert.match(r.out, /not allowed|folder only/i);
  }
});

test('SK27b: --carry alone is not refused as a flag (it fails later, for the folder is no git checkout)', () => {
  const r = runCli(mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-cli-')), '--carry');
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.out, /not allowed|folder only|Cannot find module/i);
  assert.match(r.out, /not a git checkout|no stamp/i);
});

test('SK28: the stamp lock is held by another process: the carry returns lock and writes nothing', async () => {
  const { s, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const lockFile = `${stampPath(s.dir)}.lock`;
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /lock/i);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

// ---- critic round on the code (12-12 about 16:00): rows SK33 to SK35 ----

test('SK33: a stamp that skipped the CLI review by a flag is not carried (its cli-skip tap is bound to the old head)', async () => {
  const { s, store } = await carrySetup();
  const stamp = JSON.parse(readText(stampPath(s.dir)));
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...stamp, cr_skipped: true, cr_skip_reason: 'flag' }));
  const before = [stampPath(s.dir), store].map(readText);
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /flag skip|cli-skip/i);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

test('SK34: decisionCarry called by hand with an ancestor head that is not the stamp head moves nothing', async () => {
  const { s, d, store } = await carrySetup();
  tapRow(d, { step: 'review', head: s.base, label: FREE });
  const before = readText(store);
  const r = dcall(d, s, { fromHead: s.base });
  assert.equal(r.ok, false);
  assert.match(r.reason, /stamp/);
  assert.equal(readText(store), before);
  assert.ok(bound(d, 'review', s.base), 'the row stays at the head it was');
  const forged = dcall(d, s, { fromHead: 'a'.repeat(40), toHead: 'b'.repeat(40) });
  assert.equal(forged.ok, false, 'made-up heads move nothing');
});

test('SK35: a second merge of main carries again (card files are counted from the first stamped head), and kept_from stays the first head', async () => {
  const { s, d } = await carrySetup();
  assert.equal((await carry(s)).ok, true);
  const first = JSON.parse(readText(stampPath(s.dir)));
  git(s.dir, 'checkout', '-q', 'main');
  put(s.dir, 'docs/notes/second.md', 'second note\n');
  commit(s.dir, 'main work 2');
  git(s.dir, 'push', '-q', 'fork', 'main');
  git(s.dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  git(s.dir, 'checkout', '-q', 'card');
  git(s.dir, 'merge', '-q', '--no-edit', 'refs/remotes/fork/main');
  const head2 = git(s.dir, 'rev-parse', 'HEAD');
  const r = await carry(s, { findPr: () => ({ number: 900, headSha: first.head, body: PR_BODY }) });
  assert.equal(r.ok, true, r.why);
  const out = JSON.parse(readText(stampPath(s.dir)));
  assert.equal(out.head, head2);
  assert.equal(out.kept_from, s.stampHead, 'kept_from stays the first stamped head');
  assert.equal(out.card_head, s.stampHead);
  assert.ok(bound(d, 'review', head2), 'the pick moved a second time');
});

// ---- aegis round on the code (12-12 about 16:05): rows SK36 to SK40 ----

test('SK36: the fork remote url is repointed at a repo whose main is the new head: ls-remote agrees with itself, GitHub does not: not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const evil = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-evil-'));
  git(evil, 'init', '-q', '--bare', '-b', 'main');
  git(s.dir, 'push', '-q', evil, `${s.newHead}:refs/heads/main`);
  git(s.dir, 'remote', 'set-url', 'fork', evil);
  assert.equal(git(s.dir, 'ls-remote', 'fork', 'refs/heads/main').split('\t')[0], s.newHead, 'the lie is set up: the repointed remote says main is the new head');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /GitHub/);
  const unreadable = await keep(s, { ghMain: () => null });
  assert.equal(unreadable.ok, false, 'a main that GitHub cannot report is not trusted');
  const promised = await keep(s, { ghMain: async () => s.newHead });
  assert.equal(promised.ok, false, 'an answer that is not a plain sha (a Promise) is unreadable, not a crash');
});

test('SK37: a card file imports a module that no file answers: the closure has a gap, not ok', async () => {
  const s = scenario({ cardEdits: { [CARD_FILE]: `import './nope.mjs';\n${BASE_TEXT}` }, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /import closure: .*cannot be resolved/);
});

test('SK38: main changes a module that a card file imports: the import closure voids (and a closure the card loads by a computed name voids too)', async () => {
  const s = scenario({ cardEdits: { [CARD_FILE]: `import { h } from './helper.mjs';\nexport const x = h;\n${BASE_TEXT}` }, mainEdits: { 'scripts/github/lib/helper.mjs': 'export const h = 2;\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /import closure: scripts\/github\/lib\/helper\.mjs is imported/);
  const dyn = scenario({ cardEdits: { [CARD_FILE]: `export const load = (n) => import(n);\n${BASE_TEXT}` }, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const d = await keep(dyn);
  assert.equal(d.ok, false);
  assert.match(d.why, /computed name/);
});

test('SK39: a stamp with a SKIP row (a skipped CodeRabbit run, reason cap) is carried; the stamp keeps its skip fields', async () => {
  const { s } = await carrySetup();
  const stamp = JSON.parse(readText(stampPath(s.dir)));
  stamp.results.push({ step: 'coderabbit', status: 'SKIP', detail: 'cap' });
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...stamp, cr_skipped: true, cr_skip_reason: 'cap' }));
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  const out = JSON.parse(readText(stampPath(s.dir)));
  assert.equal(out.cr_skip_reason, 'cap');
  assert.equal(out.head, s.newHead);
});

test('SK40: decisionCarry called by hand over a plain commit (a card edit after the stamp) moves nothing', async () => {
  const { s, d, store } = await carrySetup();
  put(s.dir, 'docs/notes/after.md', 'a card commit after the merge\n');
  git(s.dir, 'add', 'docs/notes/after.md'); // only this file: `commit()` adds all and would track the stamp file
  git(s.dir, 'commit', '-q', '-m', 'card work after the merge');
  const plain = git(s.dir, 'rev-parse', 'HEAD');
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, head: s.newHead }));
  tapRow(d, { step: 'review', head: s.newHead, label: FREE });
  const before = readText(store);
  const r = dcall(d, s, { fromHead: s.newHead, toHead: plain, deps: { findPr: () => ({ number: 900, headSha: s.newHead, body: PR_BODY }) } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /predicate: shape/);
  assert.equal(readText(store), before);
});

// ---- counsel round (12-12 about 16:56): rows SK41 to SK50 ----

test('SK41: git replace (T1): the real evil merge R is replaced by a clean merge F; the predicate and the carry refuse, and the safe git runner reads R, not F', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, evil: true });
  git(s.dir, 'replace', s.newHead, s.clean); // a ref under refs/replace/: plain git now shows F where HEAD still names R
  const plain = git(s.dir, 'rev-parse', `${s.newHead}^{tree}`);
  const safe = (await import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep-git.mjs')).href)).makeGit(s.dir)(['rev-parse', `${s.newHead}^{tree}`]).stdout.trim();
  assert.notEqual(plain, safe, 'the replace ref makes plain git lie about the tree; the safe runner does not');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /replace ref|cannot be trusted/);
});

test('SK42: GIT_DIR and GIT_WORK_TREE of the parent do not move the repository the predicate reads (T1)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const other = scenario({ cardEdits: cardEdit, mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'other last line') } });
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_NO_REPLACE_OBJECTS: process.env.GIT_NO_REPLACE_OBJECTS };
  process.env.GIT_DIR = path.join(other.dir, '.git');
  process.env.GIT_WORK_TREE = other.dir;
  try {
    const r = await keep(s);
    assert.equal(r.ok, true, `the predicate read its own folder, not the repo of GIT_DIR: ${r.why}`);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('SK43: an info/grafts file in the repository: not ok (T1)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  mkdirSync(path.join(s.dir, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(s.dir, '.git', 'info', 'grafts'), '');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /grafts/);
});

test('SK44: card_head set to another commit with no carry behind it (T3): not ok; a card_head that a real carry wrote stays ok (SK35)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') } });
  const tampered = { ...s.stamp, card_head: s.base }; // an empty card set would let a merge that touches the card file pass
  const r = await keep({ ...s, stamp: tampered });
  assert.equal(r.ok, false);
  const forged = await keep({ ...s, stamp: { ...tampered, kept_via: 'stamp-keep' } });
  assert.equal(forged.ok, false, 'kept_via alone is not enough: the chain from card_head to the stamp head must be merges of main');
});

test('SK45: a stamp.void marker newer than the stamp voids the carry (T4); a stamp written after the marker does not', async () => {
  const { s, store } = await carrySetup();
  writeFileSync(`${stampPath(s.dir)}.void`, JSON.stringify({ void: true, at: new Date(Date.now() + 1000).toISOString() }));
  const before = [stampPath(s.dir), store].map(readText);
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /stamp\.void|voided/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
  writeFileSync(`${stampPath(s.dir)}.void`, JSON.stringify({ void: true, at: new Date(Date.now() - 3600 * 1000).toISOString() }));
  assert.equal((await carry(s)).ok, true, 'an older marker does not void a newer stamp');
});

test('SK46: a stamp dated more than 5 minutes in the future is void (E2)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, at: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString() });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /future/);
});

test('SK47: a tap older than 24 hours is not carried and no clock is renewed (E1)', async () => {
  const { s, d, store } = await carrySetup();
  const raw = JSON.parse(readText(store));
  const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  for (const id of Object.keys(raw.decisions)) raw.decisions[id].tapAt = old;
  writeFileSync(store, JSON.stringify(raw));
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.carried, [], 'neither row is carried');
  assert.ok(bound(d, 'review', s.stampHead) && bound(d, 'land', s.stampHead), 'the old rows stay where they were');
  assert.equal(bound(d, 'review', s.newHead), null);
});

test('SK48: main changes the script of an always gate (context-budget) (E3): not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'scripts/rules/context-budget-guard.mjs': 'export const changed = 1;\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /import closure: scripts\/rules\/context-budget-guard\.mjs/);
});

test('SK49: fork/main moves between the pre-read and the lock (seat ruling: local re-check only): the store refuses and nothing moves', async () => {
  const { s, d, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const r = dcall(d, s, { deps: { beforeLock: () => git(s.dir, 'update-ref', 'refs/remotes/fork/main', s.base) } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /moved after the pre-read/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
  assert.equal(bound(d, 'review', s.newHead), null);
});

test('SK50: the PR body on GitHub is not the body pre-pr checked (E4): not ok, nothing written', async () => {
  const { s, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const r = await carry(s, { findPr: () => ({ number: 900, headSha: s.stampHead, body: 'a body that was edited after pre-pr\n' }) });
  assert.equal(r.ok, false);
  assert.match(r.why, /body hash/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

test('SK51: decisionCarry reads the key, the body hash and fork main itself: a wrong key or body hash of the caller refuses, a made-up main sha or verdict is ignored (E4, T2-B)', async () => {
  const { s, d, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const wrongKey = dcall(d, s, { key: 'Other/repo#1' });
  assert.equal(wrongKey.ok, false);
  assert.match(wrongKey.reason, /key/);
  const wrongBody = dcall(d, s, { bodySha: 'c'.repeat(64) });
  assert.equal(wrongBody.ok, false);
  assert.match(wrongBody.reason, /body/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before, 'a refused call writes nothing');
  const good = dcall(d, s, { mainSha: 'f'.repeat(40), verdict: { ok: true, merges: 99, mainSha: 'f'.repeat(40) } });
  assert.equal(good.ok, true, good.reason);
  const line = readText(process.env.CCV3_DECISION_LOG_FILE).trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.kind === 'carry');
  assert.equal(line.merges, 1, 'the merge count is the one the predicate computed');
  assert.equal(line.main, forkMain(s), 'the main sha is the one read from the remote, not the caller value');
  assert.equal(line.key, KEY, 'the key is the one of the open PR');
});

// ---- counsel second read (12-12 21:10): rows SK52 to SK56 (T1-B, T3-B, T5) ----
const gitMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep-git.mjs')).href);
const mainEditOfCard = { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') }; // both sides edit the card file: a merge driver is asked

test('SK52: a custom merge driver plus info/attributes drops fork/main\'s edit of a card file with no conflict (T1-B): the stamp is not kept', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard, driver: 'both' });
  // The forgery works: the merge kept the card side and main's edit is gone, so a plain diff of the stamp head to HEAD shows no change to the card file.
  assert.equal(git(s.dir, 'diff', '--name-only', s.stampHead, s.newHead), '', 'main\'s edit of the card file left no trace');
  const r = await keep(s);
  assert.equal(r.ok, false, 'the old predicate called this a disjoint merge');
  assert.match(r.why, /merge driver|attributes/i);
});

test('SK52b: either half alone is refused: a merge.*.driver config, and a .git/info/attributes file (T1-B)', async () => {
  for (const [driver, pattern] of [['config', /merge driver/i], ['attributes', /attributes/i]]) {
    const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, driver });
    const r = await keep(s);
    assert.equal(r.ok, false, `${driver} alone is refused`);
    assert.match(r.why, pattern);
  }
});

test('SK53: stamp.base_commit set to the stamp head empties the card file set (T3-B): not ok, and so is a base that is not an ancestor of main', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard });
  const tampered = { ...s.stamp, base_commit: s.stampHead };
  const a = await keep(s, { stamp: tampered });
  assert.equal(a.ok, false, 'with base_commit = stamp head the card set is empty and main touches the card file');
  assert.match(a.why, /base_commit/);
  // An object that exists but is on neither history: an orphan commit.
  const orphan = git(s.dir, 'commit-tree', '-m', 'orphan', git(s.dir, 'rev-parse', `${s.base}^{tree}`));
  const b = await keep(s, { stamp: { ...s.stamp, base_commit: orphan } });
  assert.equal(b.ok, false);
  assert.match(b.why, /base_commit/);
  // The honest stamp still passes on a disjoint merge.
  const good = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  assert.equal((await keep(good)).ok, true);
});

test('SK54: every git call has a timeout, and a call past the deadline is not started (T5)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const { makeGit } = await gitMod();
  const slow = makeGit(s.dir, { timeoutMs: 400 });
  const t0 = Date.now();
  const hung = slow(['-c', 'alias.hang=!node -e "setTimeout(()=>{},6000)"', 'hang']);
  assert.equal(hung.ok, false, 'a git call that runs past its timeout is a failure, not a wait');
  assert.ok(Date.now() - t0 < 4000, `the call returned after ${Date.now() - t0} ms`);
  const late = makeGit(s.dir, { deadline: Date.now() - 1 });
  const t1 = Date.now();
  const r = late(['rev-parse', 'HEAD']);
  assert.equal(r.ok, false);
  assert.match(r.err, /deadline/);
  assert.ok(Date.now() - t1 < 200, 'no process was started');
});

test('SK55: core.fsmonitor of the repository is never run by the carry\'s git reads (T5)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const marker = path.join(s.dir, 'fsmonitor-ran.txt');
  const hook = path.join(os.tmpdir(), `fsm-${path.basename(s.dir)}.mjs`);
  writeFileSync(hook, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker.replace(/\\/g, '/'))}, 'ran'); process.stdout.write('\\0');\n`);
  git(s.dir, 'config', 'core.fsmonitor', `node ${hook.replace(/\\/g, '/')}`);
  const { makeGit } = await gitMod();
  assert.equal(makeGit(s.dir)(['status', '--porcelain', '--untracked-files=no']).ok, true);
  assert.equal(existsSync(marker), false, 'the safe runner did not run the fsmonitor hook');
  try { git(s.dir, 'status', '--porcelain', '--untracked-files=no'); } catch { /* the plain call may fail on the hook output; only the marker matters */ }
  assert.equal(existsSync(marker), true, 'control: plain git does run it, so the row can fail');
});

test('SK56: a merge driver in the user HOME git config (global) does not reach the carry (T1-B)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard });
  const home = mkdtempSync(path.join(os.tmpdir(), 'gitglobal-'));
  writeFileSync(path.join(home, '.gitconfig'), '[merge "ours"]\n\tdriver = true\n');
  const { makeGit } = await gitMod();
  const homeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
  const viaPlain = execFileSync('git', ['-C', s.dir, 'config', '--get-regexp', '^merge\\..*\\.driver$'], { encoding: 'utf8', env: { ...process.env, ...homeEnv } }).trim();
  assert.match(viaPlain, /merge\.ours\.driver/, 'control: plain git sees the global driver');
  const saved = Object.fromEntries(Object.keys(homeEnv).map((k) => [k, process.env[k]]));
  Object.assign(process.env, homeEnv);
  try {
    const safe = makeGit(s.dir)(['config', '--get-regexp', '^merge\\..*\\.driver$'], { okStatus: [0, 1] });
    assert.equal(safe.stdout.trim(), '', 'the safe runner reads no global or system config');
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test('SK57: core.autocrlf=true in the user global git config does not make every file look modified to the carry (the safe runner reads no global config)', async () => {
  // Breaks when: the runner drops the global config and so also the line-end settings, so a Windows checkout with CRLF files reads as a dirty tree and the carry never runs.
  const home = mkdtempSync(path.join(os.tmpdir(), 'gitglobal-crlf-'));
  writeFileSync(path.join(home, '.gitconfig'), '[core]\n\tautocrlf = true\n');
  const homeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
  const saved = Object.fromEntries(Object.keys(homeEnv).map((k) => [k, process.env[k]]));
  Object.assign(process.env, homeEnv);
  try {
    const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
    assert.ok(readFileSync(path.join(s.dir, 'docs', 'notes', 'x.md'), 'utf8').includes('\r\n'), 'the merge wrote a CRLF file (autocrlf=true)');
    // A touched file has a stale stat in the index, so git must read its content again: a CRLF file against an LF blob is clean only when autocrlf is known.
    utimesSync(path.join(s.dir, 'docs', 'notes', 'x.md'), new Date(), new Date(Date.now() + 5000));
    assert.equal(git(s.dir, 'status', '--porcelain', '--untracked-files=no'), '', 'control: git with the user config calls the tree clean');
    const r = await keep(s);
    assert.equal(r.ok, true, r.why);
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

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

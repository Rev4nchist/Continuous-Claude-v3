// Tests for v710-check.mjs (rule V7.10: a head that is the GO head plus one merge of fork/main keeps the GO).
// Run: node --test scripts/coordination/v710-check.test.mjs
// Every test builds a real git repo in a temp folder: the check reads git, so a stub would test nothing.
//
// How the check can fail, and the test that catches it (written before the code):
//   main touched a card file in another place, and the check still fails the merge (the 2026-11-23 case, pre-pr.mjs on 1c814df4) -> V1
//   the old command (git diff <GO> <new> -- files) is the check, so V1 is not a real case                                           -> V1 asserts the old command prints
//   the merge changed one line the branch owns (a resolved conflict, a hand edit) and the check keeps the GO                        -> V2
//   a head that is not a merge of two parents keeps the GO                                                                         -> V3
//   a commit between the GO head and the merge (a style fix) keeps the GO: the seat must read it                                  -> V4
//   the second parent is not an ancestor of fork/main (a side branch merged in) keeps the GO                                       -> V5
//   a file that is not a card file, and not a dist counterpart, in the merge keeps the GO                                          -> V6
//   the dist files of a hook source card file fail check 2                                                                         -> V7
//   a missing argument or an unknown commit exits 0 or 1 instead of 2                                                              -> V8
//   a mismatch prints no line sets, so the seat cannot see what differs                                                            -> V2
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFLICT_LINE, v710Check } from './v710-check.mjs';
import { GIT } from './test-git.mjs';
import { crPaths } from '../github/pre-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'v710-check.mjs');
const TWENTY = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
const SRC = '.claude/hooks/src/h.ts';
const DIST = '.claude/hooks/dist/h.mjs';
const BUILD = '.claude/hooks/dist/.build-inputs.json';

// Card coord-tests-slowdown: every test started from the same 7 git calls (about 70 ms each). The start repository is built once and copied.
const gitIn = (dir, ...args) => execFileSync(GIT, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.autocrlf=false', '-c', 'core.fileMode=false', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
const putIn = (dir, rel, lines) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), `${lines.join('\n')}\n`); };
let template = null;
after(() => { if (template) rmSync(template.dir, { recursive: true, force: true }); });
function buildTemplate() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'v710-tpl-'));
  gitIn(dir, 'init', '-q', '-b', 'main', '--template=');
  putIn(dir, 'a.mjs', TWENTY);
  putIn(dir, 'b.mjs', TWENTY);
  putIn(dir, SRC, ['export const h = 1;']);
  putIn(dir, DIST, ['export const h = 1;', 'export const other = 0;']);
  putIn(dir, BUILD, ['{}']);
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'M0');
  const m0 = gitIn(dir, 'rev-parse', 'HEAD');
  gitIn(dir, 'checkout', '-q', '-b', 'card');
  gitIn(dir, 'update-ref', 'refs/remotes/fork/main', m0);
  return { dir, m0 };
}

/** A temp repo with main at M0 holding a.mjs (20 lines), b.mjs, the hook source and its two dist files. */
function makeRepo() {
  template ??= buildTemplate();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'v710-repo-'));
  cpSync(template.dir, dir, { recursive: true });
  const m0 = template.m0;
  const git = (...args) => gitIn(dir, ...args);
  const put = (rel, lines) => putIn(dir, rel, lines);
  const edit = (rel, n, text) => { const l = [...TWENTY]; l[n - 1] = text; put(rel, l); };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
  /** main moves to a new commit; fork/main points at it; back on the card branch. */
  const moveMain = (fn) => { git('checkout', '-q', 'main'); fn(); git('add', '-A'); git('commit', '-q', '-m', 'M1'); const m1 = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/fork/main', m1); git('checkout', '-q', 'card'); return m1; };
  return { dir, git, put, edit, commit, moveMain, m0, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('V1: main changed a card file in another place: the old command prints, the new check keeps the GO', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); r.put('c.mjs', ['new on main']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    assert.notEqual(r.git('diff', go, head, '--', 'a.mjs'), '', 'the old check 1 fails by its letter here');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
  } finally { r.done(); }
});

test('V2: the merge changed one line the branch owns: the check fails and prints both line sets', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
    r.edit('a.mjs', 2, 'own change at line 2, edited in the merge');
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge with a hand edit');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    const text = res.lines.join('\n');
    assert.match(text, /own change at line 2\b/);
    assert.match(text, /edited in the merge/);
  } finally { r.done(); }
});

test('V3: a head that is not a merge of two parents does not keep the GO', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.edit('a.mjs', 3, 'a later commit');
    const head = r.commit('not a merge');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /two parents|not a merge/i);
  } finally { r.done(); }
});

test('V4: a style commit between the GO head and the merge needs a seat read', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.edit('a.mjs', 3, 'a style fix');
    r.commit('style');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /first parent|GO head/i);
  } finally { r.done(); }
});

test('V5: a second parent that is not an ancestor of fork/main does not keep the GO', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.git('checkout', '-q', '-b', 'side', r.m0);
    r.edit('b.mjs', 7, 'a side commit that is not on fork/main');
    r.commit('side');
    r.git('checkout', '-q', 'card');
    r.git('merge', '-q', '--no-edit', 'side');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /fork\/main/);
  } finally { r.done(); }
});

test('V14 (prflow-one-tap): the base can be a sha: the merge is judged against that sha, not against the ref, which a session can move after the caller proved it', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    const m1 = r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); r.put('c.mjs', ['new on main']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    assert.equal(v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: m1 }).exitCode, 0, 'the proven sha is the main the merge took');
    const old = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: r.m0 });
    assert.equal(old.exitCode, 1, 'the ref says m1, the pinned sha is the older main: the merge is not kept');
    assert.match(old.lines.join('\n'), /fork\/main/);
  } finally { r.done(); }
});

test('V15 (prflow-one-tap): check 2 reads the pinned base too: an extra file in the merge fails even when the ref was moved onto the head', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    const m1 = r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); });
    r.git('merge', '-q', '--no-commit', '--no-ff', 'fork/main');
    r.put('x.mjs', ['not a card file']);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge main plus an extra file');
    const head = r.git('rev-parse', 'HEAD');
    r.git('update-ref', 'refs/remotes/fork/main', head);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: m1 });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /x\.mjs/);
  } finally { r.done(); }
});

test('V16 (prflow-one-tap): a forkMain that is not a full lowercase sha is a usage error, never a silent fall back to the ref; an empty one means no pin', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    for (const bad of ['abc1234', 'A'.repeat(40), 'MATCH', 'f'.repeat(64)]) assert.equal(v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: bad }).exitCode, 2, bad);
    assert.equal(v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: '' }).exitCode, 0, 'an empty pin is the ref');
  } finally { r.done(); }
});

test('V6: a file that is not a card file in the merge fails check 2 and is named', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
    r.put('d.mjs', ['a file the card does not own']);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge plus d');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /d\.mjs/);
  } finally { r.done(); }
});

test('V7: the dist files of a hook source card file pass check 2', () => {
  const r = makeRepo();
  try {
    r.put(SRC, ['export const h = 2;']);
    r.put(DIST, ['export const h = 2;']);
    r.put(BUILD, ['{"h":2}']);
    const go = r.commit('hook change and build');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
  } finally { r.done(); }
});

// ---- the CLI findings of 26d38ccb (seat ruling 2026-11-23 09:42 CST): each test below fails on that head ----
test('V9 (finding :74): --files is required: without it the check exits 2, and a card file the merge undid fails check 1', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change in a');
    r.edit('b.mjs', 2, 'own change in b');
    const go = r.commit('card changes in a and b');
    r.moveMain(() => { r.edit('b.mjs', 9, 'main change in b'); });
    r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
    r.put('a.mjs', TWENTY);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge that undoes the change in a');
    const head = r.git('rev-parse', 'HEAD');
    const without = v710Check({ cwd: r.dir, go, head });
    assert.equal(without.exitCode, 2, without.lines.join('\n'));
    assert.match(without.lines.join('\n'), /--files/);
    const withFiles = v710Check({ cwd: r.dir, go, head, files: ['a.mjs', 'b.mjs'] });
    assert.equal(withFiles.exitCode, 1, 'the undone change in a.mjs is in scope and shows');
    const cli = spawnSync(process.execPath, [SCRIPT, '--go', go, '--new', head], { cwd: r.dir, encoding: 'utf8', windowsHide: true });
    assert.equal(cli.status, 2, cli.stdout + cli.stderr);
  } finally { r.done(); }
});

test('V10 (finding :44): a file-mode change made in the merge fails check 1', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    r.git('add', '-A');
    r.git('update-index', '--chmod=+x', 'a.mjs');
    r.git('commit', '-q', '-m', 'card change with the executable bit');
    const go = r.git('rev-parse', 'HEAD');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
    r.git('update-index', '--chmod=-x', 'a.mjs');
    r.git('commit', '-q', '-m', 'merge that drops the executable bit');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /mode/);
  } finally { r.done(); }
});

test('V11 (finding :102): a permitted dist rebuild that takes in main\'s other hook keeps the GO: check 1 reads the card paths only', () => {
  const r = makeRepo();
  try {
    r.put(SRC, ['export const h = 2;']);
    r.put(DIST, ['export const h = 2;', 'export const other = 0;']);
    const go = r.commit('hook change and build');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
    r.put(DIST, ['export const h = 2;', 'export const other = 1;']);
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge plus a rebuild that includes main\'s other hook');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
  } finally { r.done(); }
});

// ---- the CLI findings of ecc5029e (seat ruling 2026-11-23 09:56 CST); V12 and V13 fail on that head. V10 above needed core.fileMode=false in the git helper:
// on Linux (core.filemode=true) an index-only chmod leaves the working file mode different and the checkout in moveMain refuses.
test('V12 (finding :96): a binary card file in the scope needs a seat read', () => {
  const r = makeRepo();
  try {
    writeFileSync(path.join(r.dir, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]));
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'base binary on card');
    r.git('update-ref', 'refs/remotes/fork/main', r.git('rev-parse', 'HEAD'));
    writeFileSync(path.join(r.dir, 'bin.dat'), Buffer.from([0, 9, 9, 9, 0, 254]));
    const go = r.commit('card changes the binary');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['bin.dat'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /binary/i);
  } finally { r.done(); }
});

test('V13 (finding :85): a card file with a non-ASCII name passes check 2 (git quotes it unless -z is used)', () => {
  const r = makeRepo();
  try {
    r.put('é.mjs', ['a card file with an accent']);
    const go = r.commit('card adds the accented file');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['é.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
  } finally { r.done(); }
});

test('V8: a missing argument and an unknown commit exit 2', () => {
  const none = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', windowsHide: true });
  assert.equal(none.status, 2, none.stderr);
  const r = makeRepo();
  try {
    const bad = spawnSync(process.execPath, [SCRIPT, '--go', 'f'.repeat(40), '--new', 'e'.repeat(40), '--files', 'a.mjs'], { cwd: r.dir, encoding: 'utf8', windowsHide: true });
    assert.equal(bad.status, 2, bad.stdout + bad.stderr);
  } finally { r.done(); }
});

// ---- card coord-seat-v710-renames (aegis pass on coord-seat-go-row): rename detection must not hide a name from check 2 ----

test('V9: a control-plane file renamed into a card file fails check 2 (rename detection off lists the old name)', () => {
  const r = makeRepo();
  try {
    r.moveMain(() => { r.put('ctl.mjs', TWENTY.map((l) => `control plane ${l}`)); }); // a control-plane file that lives on main
    r.git('merge', '-q', '--no-edit', 'fork/main');
    r.git('mv', 'ctl.mjs', 'card.mjs'); // the branch renames it into the card file: git shows only the new name with rename detection on
    const go = r.commit('rename ctl.mjs into the card file');
    assert.equal(r.git('diff', '--name-only', 'fork/main...' + go), 'card.mjs', 'with rename detection on, only the new name shows (the evasion)');
    r.moveMain(() => { r.put('c.mjs', ['new on main']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['card.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.ok(res.lines.join('\n').includes('ctl.mjs'), 'the output names the old file that disappeared');
  } finally { r.done(); }
});

test('V10: a rename between two card files still keeps the GO (both names are card files)', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    r.git('mv', 'a.mjs', 'a2.mjs');
    const go = r.commit('rename a.mjs to a2.mjs');
    r.moveMain(() => { r.put('c.mjs', ['new on main']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs', 'a2.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
  } finally { r.done(); }
});

test('V11: a card file renamed on the branch while main edits it elsewhere fails check 1 closed (the price of --no-renames; the seat reads it)', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    r.git('mv', 'a.mjs', 'a2.mjs');
    const go = r.commit('rename a.mjs to a2.mjs');
    r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); });
    r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
    r.git('add', '-A');
    r.git('commit', '-q', '-m', 'merge');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs', 'a2.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n')); // exit 1 means "read it": never a keep
  } finally { r.done(); }
});

// ---------- card prepr-test-list-one-per-line ----------
// How the card can fail, and the row that catches it (written before the code):
//   PART A (the three test lists of pre-pr.mjs)
//   two branches that each add one name at different places of COORDINATION_TESTS still conflict, because the list is one line   -> L1
//   a list is not one name per line (a name shares its line, or the list is one line)                                            -> L2
//   a name is doubled, or names a file that does not exist (a dropped name is caught by CO1, which compares with the CI job)    -> L3
//   PART B (v710-check says when the Open will be denied)
//   a capped branch with no finished PASS run and a conflicted merge gets no STOP line                                           -> L4
//   one finished PASS run, or an earned partial run, still gets the STOP line (a false alarm)                                    -> L5, L6
//   a branch under the cap, or a merge that keeps the GO, gets a cap line                                                        -> L7, L8
//   a counter that cannot be read, or a detached head, prints nothing (a failed read must say "not checked")                     -> L9, L10
const PRE_PR = path.join(HERE, '..', 'github', 'pre-pr.mjs');
const LISTS = ['COORDINATION_TESTS', 'COORDINATION_DB_TESTS', 'COORD_DRILL_TESTS'];

/** The text between the brackets of `const NAME = [ ... ]`, or null. */
const regionOf = (text, name) => new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]`).exec(text)?.[1] ?? null;
/** The quoted names of a list, in order. Comment lines inside the list are skipped. */
const namesOf = (text, name) => [...(regionOf(text, name) ?? '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').matchAll(/'([^']+)'/g)].map((m) => m[1]);
/** The text with `added` put right after the name `anchor` in list `name`, in the form the list has (one line or one name per line). */
function addAfter(text, name, anchor, added) {
  const region = regionOf(text, name);
  const line = region.split('\n').find((l) => l.includes(`'${anchor}'`));
  const indent = /^\s*/.exec(line)[0];
  const sep = region.includes('\n') ? `,\n${indent}` : ', ';
  return text.replace(region, region.replace(`'${anchor}'`, `'${anchor}'${sep}'${added}'`));
}

test('L1: two branches that each add one name at different places of COORDINATION_TESTS merge with no conflict', { timeout: 2 * 60 * 1000 }, () => {
  const r = makeRepo();
  try {
    const base = readFileSync(PRE_PR, 'utf8');
    r.git('checkout', '-q', 'main');
    r.put('scripts/github/pre-pr.mjs', base.split('\n'));
    r.git('add', '-A'); r.git('commit', '-q', '-m', 'pre-pr.mjs as it is in this checkout');
    const names = namesOf(base, 'COORDINATION_TESTS');
    const [first, near] = [names[2], names[names.length - 2]];
    r.git('checkout', '-q', '-b', 'one');
    r.put('scripts/github/pre-pr.mjs', addAfter(base, 'COORDINATION_TESTS', first, 'zz-added-one').split('\n'));
    r.git('add', '-A'); r.git('commit', '-q', '-m', 'one adds a name near the top');
    r.git('checkout', '-q', 'main'); r.git('checkout', '-q', '-b', 'two');
    r.put('scripts/github/pre-pr.mjs', addAfter(base, 'COORDINATION_TESTS', near, 'zz-added-two').split('\n'));
    r.git('add', '-A'); r.git('commit', '-q', '-m', 'two adds a name near the end');
    const tree = spawnSync(GIT, ['merge-tree', '--write-tree', 'one', 'two'], { cwd: r.dir, encoding: 'utf8' });
    assert.equal(tree.status, 0, `merge-tree exit ${tree.status}: ${tree.stdout.slice(0, 400)} (anchors ${first}, ${near})`);
  } finally { r.done(); }
});

test('L2: each of the three test lists holds one name per line', () => {
  const text = readFileSync(PRE_PR, 'utf8');
  for (const name of LISTS) {
    const region = regionOf(text, name);
    assert.ok(region !== null, `${name} is in pre-pr.mjs`);
    const rows = region.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'));
    assert.ok(region.includes('\n'), `${name} is on one line`);
    assert.ok(rows.length >= 2, `${name} has names`);
    for (const row of rows) assert.equal((row.match(/'[^']+'/g) ?? []).length, 1, `${name}: a line holds other than one name: ${row}`);
  }
});

test('L3: the three lists hold unique names and each name is a test file that exists', () => {
  const text = readFileSync(PRE_PR, 'utf8');
  const drill = (n) => path.join(HERE, 'coord-drill-2', `${n}.test.mjs`);
  for (const name of LISTS) {
    const names = namesOf(text, name);
    assert.ok(names.length >= 2, `${name} has names`);
    assert.equal(new Set(names).size, names.length, `${name} holds a name twice`);
    for (const n of names) assert.ok(existsSync(name === 'COORD_DRILL_TESTS' ? drill(n) : path.join(HERE, `${n}.test.mjs`)), `${name}: no test file for ${n}`);
  }
});

/** A card branch whose merge of main changed the branch's own line: check 1 fails. { r, go, head }. */
function conflictedMerge() {
  const r = makeRepo();
  r.edit('a.mjs', 2, 'own change at line 2');
  const go = r.commit('card change');
  r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
  r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
  r.edit('a.mjs', 2, 'own change at line 2, edited in the merge');
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'merge with a hand edit');
  return { r, go, head: r.git('rev-parse', 'HEAD') };
}
/** Write the CLI run counter of the branch `card` in the temp repo, where pre-pr.mjs reads it. */
function writeCounter(r, text) {
  const file = crPaths(r.dir, 'card').counter;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof text === 'string' ? text : JSON.stringify({ branch: 'card', runs: text }));
}
const counted = (head, extra = {}) => ({ head, at: '2026-11-29T03:20:04Z', outcome: 'finished', newCode: true, complete: true, ...extra });
const capLines = (res) => res.lines.filter((l) => /^STOP cap|^cap state not checked/.test(l));

// Card faster-test-runs: the file is split in three, so the gate waits on the longest part and not on all rows one after the other.
test('L13: the coordination list holds the three v710 test files', () => {
  const text = readFileSync(PRE_PR, 'utf8');
  for (const name of ['v710-check', 'v710-cap', 'v710-merges']) assert.ok(namesOf(text, 'COORDINATION_TESTS').includes(name), name);
});

test('L4: check 1 fails, the branch is at the cap and no CLI run finished with a PASS: a STOP line says the Open will be denied', () => {
  const { r, go, head } = conflictedMerge();
  try {
    writeCounter(r, [counted(go, { gateFailed: true }), counted(head, { gateFailed: true })]);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    const lines = capLines(res);
    assert.equal(lines.length, 1, res.lines.join('\n'));
    assert.match(lines[0], /^STOP cap/);
    assert.match(lines[0], /Open/);
  } finally { r.done(); }
});

test('L5: one CLI run finished with a PASS: no cap line, the gate opens that cap skip', () => {
  const { r, go, head } = conflictedMerge();
  try {
    writeCounter(r, [counted(go, { gateFailed: true }), counted(head)]);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.deepEqual(capLines(res), []);
  } finally { r.done(); }
});

test('L6: a partial CLI run earned the cap (every finding fixed): no cap line', () => {
  const { r, go, head } = conflictedMerge();
  try {
    const partial = { partial: true, reviewed: 1, unreviewed: 1, findings: [{ file: 'a.mjs', start: 2, end: 2 }], complete: false };
    writeCounter(r, [counted(go, { gateFailed: true }), counted(go, partial)]);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.deepEqual(capLines(res), [], res.lines.join('\n'));
  } finally { r.done(); }
});

test('L7: the branch is under the cap: no cap line', () => {
  const { r, go, head } = conflictedMerge();
  try {
    writeCounter(r, [counted(go, { gateFailed: true })]);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.deepEqual(capLines(res), []);
  } finally { r.done(); }
});

test('L8: check 1 passes on a capped branch: the GO stays and no cap line shows', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    writeCounter(r, [counted(go, { gateFailed: true }), counted(go, { gateFailed: true })]);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
    assert.deepEqual(capLines(res), []);
  } finally { r.done(); }
});

test('L9: a counter that cannot be read prints "cap state not checked", never silence', () => {
  const { r, go, head } = conflictedMerge();
  try {
    writeCounter(r, '{ this is not json');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    const lines = capLines(res);
    assert.equal(lines.length, 1, res.lines.join('\n'));
    assert.match(lines[0], /^cap state not checked: .*counter/);
  } finally { r.done(); }
});

test('L10: a detached head prints "cap state not checked", never silence', () => {
  const { r, go, head } = conflictedMerge();
  try {
    r.git('checkout', '-q', '--detach', head);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    const lines = capLines(res);
    assert.equal(lines.length, 1, res.lines.join('\n'));
    assert.match(lines[0], /^cap state not checked: .*detached/);
  } finally { r.done(); }
});

test('L11: the head is not on the branch of this checkout (the seat runs check-go in its own branch): "cap state not checked", never another branch\'s counter', () => {
  const { r, go, head } = conflictedMerge();
  try {
    writeCounter(r, [counted(go, { gateFailed: true }), counted(head, { gateFailed: true })]);
    r.git('checkout', '-q', '-b', 'other', 'main');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    const lines = capLines(res);
    assert.equal(lines.length, 1, res.lines.join('\n'));
    assert.match(lines[0], /^cap state not checked: .*not on other/);
  } finally { r.done(); }
});

test('L12: a counter row of a wrong shape does not turn the check into an error: exit 1 and "cap state not checked"', () => {
  const { r, go, head } = conflictedMerge();
  try {
    writeCounter(r, '{"branch":"card","runs":[null]}');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    const lines = capLines(res);
    assert.equal(lines.length, 1, res.lines.join('\n'));
    assert.match(lines[0], /^cap state not checked: /);
  } finally { r.done(); }
});

// ---- card v710-multi-merge: a GO head plus several merges of fork/main ----
// How the chain can fail, and the test that catches it (written before the code):
//   a GO head plus two clean merges of fork/main is refused, because the first parent of the head is a merge, not the GO head -> M1
//   the newest merge hand-edits a card line, and a chain check lets it pass                                                  -> M2
//   an older merge in the chain hand-edits a card line, and only the newest merge is read                                    -> M3
//   a commit that is not a merge sits between two merges                                                                      -> M4
//   an older merge brings in a side branch that is not on fork/main                                                          -> M5
function twoMerges(r, { editFirst, editSecond } = {}) {
  r.edit('a.mjs', 2, 'own change at line 2');
  const go = r.commit('card change');
  r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
  r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
  if (editFirst) r.edit('a.mjs', 2, 'own change at line 2, edited in merge 1');
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'merge 1');
  r.moveMain(() => { r.put('c.mjs', ['second main change']); });
  r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main');
  if (editSecond) r.edit('a.mjs', 2, 'own change at line 2, edited in merge 2');
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'merge 2');
  return { go, head: r.git('rev-parse', 'HEAD') };
}

test('M1: a GO head plus two clean merges of fork/main keeps the GO', () => {
  const r = makeRepo();
  try {
    const { go, head } = twoMerges(r);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /2 merges/);
  } finally { r.done(); }
});

test('M2: the newest of two merges hand-edits a card line: the check fails and prints the lines', () => {
  const r = makeRepo();
  try {
    const { go, head } = twoMerges(r, { editSecond: true });
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /edited in merge 2/);
  } finally { r.done(); }
});

test('M3: the older of two merges hand-edits a card line: the check fails', () => {
  const r = makeRepo();
  try {
    const { go, head } = twoMerges(r, { editFirst: true });
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /edited in merge 1/);
  } finally { r.done(); }
});

test('M4: a commit that is not a merge between two merges needs a seat read', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    r.edit('a.mjs', 3, 'a style fix between the merges');
    r.commit('style');
    r.moveMain(() => { r.put('c.mjs', ['second main change']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /not a merge|first parent|GO head/i);
  } finally { r.done(); }
});

test('E1 (v710-same-head-crash): --new equals --go: the GO stays, with a plain line and no crash', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    const res = v710Check({ cwd: r.dir, go, head: go, files: ['a.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
    const text = res.lines.join('\n');
    assert.doesNotMatch(text, /reading|undefined|second/i, 'no crash text');
    assert.match(text, /same head|equal|no merge/i, 'says why the GO stays');
    assert.match(text, /the GO stays/);
  } finally { r.done(); }
});

test('E2 (v710-same-head-crash): the CLI with equal heads exits 0, the full sha and a short sha of the same commit count as equal', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    for (const head of [go, go.slice(0, 8)]) {
      const run = spawnSync(process.execPath, [SCRIPT, '--go', go, '--new', head, '--files', 'a.mjs'], { cwd: r.dir, encoding: 'utf8', windowsHide: true });
      assert.equal(run.status, 0, `${head}: ${run.stdout}${run.stderr}`);
      assert.match(run.stdout, /the GO stays/);
    }
  } finally { r.done(); }
});

test('E3 (v710-same-head-crash): equal heads still need --files, and an unknown commit still exits 2', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    assert.equal(v710Check({ cwd: r.dir, go, head: go, files: [] }).exitCode, 2);
    assert.equal(v710Check({ cwd: r.dir, go: 'deadbeef', head: 'deadbeef', files: ['a.mjs'] }).exitCode, 2);
  } finally { r.done(); }
});

test('M5: an older merge brings a side branch that is not on fork/main: the check fails', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 2, 'own change at line 2');
    const go = r.commit('card change');
    r.git('checkout', '-q', '-b', 'side', r.m0);
    r.edit('b.mjs', 7, 'a side commit that is not on fork/main');
    r.commit('side');
    r.git('checkout', '-q', 'card');
    r.git('merge', '-q', '--no-edit', 'side');
    r.moveMain(() => { r.put('c.mjs', ['main change']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1);
    assert.match(res.lines.join('\n'), /fork\/main/);
  } finally { r.done(); }
});

// ---- check 3 (card coord-v710-merge-tree-proof): each merge of main must be the merge that git itself makes of its two parents.
//   the merge moves the branch's own lines to another place in the file: checks 1 and 2 compare no place                     -> T1
//   a real conflict was fixed by hand, and no line says so                                                                  -> T2
//   an older merge is edited, and only the newest is compared                                                               -> T3
//   a submodule-only change is hidden by diff.ignoreSubmodules                                                              -> T4
//   exit 1 of git merge-tree is read as a conflict when it is a git error (it prints no tree id then)                        -> T5
//   a git error in check 3 keeps the GO or asks for a seat read                                                             -> T6
//   a permitted dist rebuild loses the GO, or passes with no word about it                                                  -> T7
//   a conflict only in the dist file of the card's hook loses the GO                                                        -> T8
//   a dist rebuild hides a changed source line                                                                              -> T9
//   a clean merge prints nothing about check 3                                                                              -> T10
//   a dist file changes its mode, its type or goes away in the merge, and it counts as a rebuild                             -> T11
//   git settings of this machine change the merge and the control merge in the same way, so nothing differs (reviews of 48ebdf36):
//     a replace ref shows a clean merge in place of the edited one                                                           -> T12
//     a union rule in .git/info/attributes joins a real conflict in silence                                                  -> T13
//     merge.default=union in the repo config does the same with no driver and no attributes file                             -> T14
//     a grafts file, a merge driver or an attributes file in the repo config is not refused                                  -> T15
//     attr.tree in the repo config names a tree with a union rule                                                            -> T19
//     a .gitattributes file in the work tree, not committed, holds a union rule                                              -> T20
//     GIT_REPLACE_REF_BASE moves the replace refs to a place where the refusal does not look                                 -> T21
//     the same variable hides a second parent that is not on fork/main                                                       -> T22
//     a forged commit-graph file says that a side commit is a parent of an older commit of main                              -> T23
//     a replace ref turns a commit into a tag, and git follows the tag to another commit: the head, the GO head or main         -> T24
//   the FAIL line calls a silent edit beside a conflict a fixed conflict                                                     -> T16
//   a dist file of a hook that the card does not own counts as a rebuild                                                     -> T17
//   nobody knows that check 1 still judges a rebuilt dist file when the GO row lists it                                      -> T18
//   the check runs from a subfolder: git reads the card paths from there, check 1 compares nothing and says PASS             -> T34
//   core.worktree makes git name a subfolder of another checkout as the top folder: the same (aegis)                         -> T36
//   a conflict in a dist file of the card is committed as git left it, and it counts as a rebuild (engine major on eebe9c54)   -> T25
//   one of two dist files with a conflict was rebuilt, and the other one still holds its conflict                            -> T26
//   a dist file was edited but still holds marker lines                                                                      -> T27
//   main deleted the dist file and the card changed it: a conflict with no marker line, committed as git left it             -> T30
//   one form of a marker line is not known: start, base, separator or end                                                    -> T31
//   the card deleted the dist file, and the kept file was edited: no build made it, and it counts as a rebuild (aegis)       -> T32
//   main deleted the dist file, and the kept file was edited: the same from the other side (critic)                          -> T35
//   git cannot write markers into a binary file and keeps one side: committed as it is, it counts as a rebuild               -> T33
//   GIT_GRAFT_FILE gives a commit other parents, so check 2 compares with the wrong base and misses a file outside the card  -> T28
//   GIT_REPLACE_REF_BASE shows check 2 another head, with no word about the file outside the card (engine major on eebe9c54) -> T29
const treeLine = (res) => res.lines.find((l) => /check 3/.test(l)) ?? `no line of check 3 in:\n${res.lines.join('\n')}`;
/** Merge fork/main into the card, let `edit` change the tree before the commit, and commit exactly what is in the index after `edit`. */
function mergeWith(r, msg, edit) {
  try { r.git('merge', '-q', '--no-commit', '--no-edit', 'fork/main'); } catch { /* a conflict: `edit` fixes it */ }
  edit();
  r.git('commit', '-q', '-m', msg);
  return r.git('rev-parse', 'HEAD');
}
/** a.mjs with one line of the branch after line `after`, and with main's change at line 18 when `main` is true. */
const withOwn = (after, main = true) => { const l = [...TWENTY]; if (main) l[17] = 'main change at line 18'; l.splice(after, 0, 'own new line'); return l; };
/** The card adds a line after line 3; main changes line 18 of the same file. { go }. */
function cardAndMain(r) {
  r.put('a.mjs', withOwn(3, false));
  const go = r.commit('card change');
  r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); });
  return go;
}

test('T1: the merge moves the own line to another place in the file: check 1 passes, check 3 fails and names merge and file', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const head = mergeWith(r, 'merge that moves the own line', () => { r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.match(res.lines.join('\n'), /PASS check 1/, 'check 1 does not see it: that is the gap');
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(treeLine(res), new RegExp(`^FAIL check 3 .*${head.slice(0, 8)}.*a\\.mjs`));
    assert.doesNotMatch(treeLine(res), /conflict/);
  } finally { r.done(); }
});

test('T2: a real conflict that was fixed by hand says so, names the file and asks for a new GO, also when the fix keeps both edits', () => {
  const r = makeRepo();
  try {
    r.edit('a.mjs', 5, 'card at line 5');
    const go = r.commit('card change');
    r.moveMain(() => { r.edit('a.mjs', 6, 'main at line 6'); });
    const head = mergeWith(r, 'merge with a fixed conflict', () => { const l = [...TWENTY]; l[4] = 'card at line 5'; l[5] = 'main at line 6'; r.put('a.mjs', l); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(treeLine(res), /^FAIL check 3 .*conflict.*new GO.*a\.mjs/);
  } finally { r.done(); }
});

test('T3: the older of two merges is edited and the newest is clean: check 3 fails and names the older merge only', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const older = mergeWith(r, 'merge 1 moves the own line', () => { r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    r.moveMain(() => { r.put('c.mjs', ['second main change']); });
    r.git('merge', '-q', '--no-edit', 'fork/main');
    const head = r.git('rev-parse', 'HEAD');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    const fails = res.lines.filter((l) => /^FAIL check 3/.test(l));
    assert.equal(fails.length, 1, res.lines.join('\n'));
    assert.match(fails[0], new RegExp(`${older.slice(0, 8)}.*a\\.mjs`));
  } finally { r.done(); }
});

test('T4: a merge that changes only a submodule fails and is named, also with diff.ignoreSubmodules=all', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const head = mergeWith(r, 'merge plus a submodule', () => { r.git('update-index', '--add', '--cacheinfo', `160000,${r.m0},sub`); });
    r.git('config', 'diff.ignoreSubmodules', 'all');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(treeLine(res), /^FAIL check 3 .*\bsub\b/);
  } finally { r.done(); }
});

test('T5: what git merge-tree says: a tree with exit 0 is clean, a tree with exit 1 is a conflict, exit 1 with no tree is a git error', async () => {
  const { gitsOwnMerge, isolatedGit } = await import('./v710-check.mjs');
  const r = makeRepo();
  let iso;
  try {
    const go = cardAndMain(r);
    const main = r.git('rev-parse', 'fork/main'); // the isolated repository knows objects and no ref
    iso = isolatedGit(r.dir);
    const head = mergeWith(r, 'clean merge', () => {});
    assert.deepEqual(gitsOwnMerge(iso.git, go, main), { tree: r.git('rev-parse', `${head}^{tree}`), conflict: false, names: [] });
    r.git('checkout', '-q', '-b', 'other', r.m0);
    r.edit('a.mjs', 18, 'another change at line 18');
    const other = gitsOwnMerge(iso.git, r.commit('conflicting change'), main);
    assert.match(other.tree, /^[0-9a-f]{40}$/);
    assert.deepEqual([other.conflict, other.names], [true, ['a.mjs']]);
    const gone = 'deadbeef'.repeat(5);
    assert.equal(spawnSync(GIT, ['merge-tree', '--write-tree', gone, 'fork/main'], { cwd: r.dir, encoding: 'utf8', windowsHide: true }).stdout, '', 'git prints no tree for a commit that does not exist');
    assert.throws(() => gitsOwnMerge(iso.git, gone, main), /merge-tree/);
  } finally { iso?.close(); r.done(); }
});

test('T6: when check 3 cannot make its repository the exit is 2, never 0 or 1, and nothing is judged', () => {
  const r = makeRepo();
  const names = ['TEMP', 'TMP', 'TMPDIR']; // the folder of temporary files: Windows reads the first two, Linux the last
  const was = names.map((n) => process.env[n]);
  try {
    const go = cardAndMain(r);
    const head = mergeWith(r, 'clean merge', () => {});
    for (const n of names) process.env[n] = path.join(r.dir, 'no-such-folder');
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 2, res.lines.join('\n'));
    assert.doesNotMatch(res.lines.join('\n'), /PASS|FAIL|the GO stays/);
  } finally {
    names.forEach((n, i) => { if (was[i] === undefined) delete process.env[n]; else process.env[n] = was[i]; });
    r.done();
  }
});

/** A hook card: source, dist and build list changed on the branch. `onMain` is main's change. { go }. */
function hookCard(r, onMain) {
  r.put(SRC, ['export const h = 2;']);
  r.put(DIST, ['export const h = 2;', 'export const other = 0;']);
  r.put(BUILD, ['{"h":2}']);
  const go = r.commit('hook change and build');
  r.moveMain(onMain);
  return go;
}

test('T7: a dist rebuild in the merge keeps the GO, and the line names the dist file', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.edit('b.mjs', 5, 'main change in b'); });
    const head = mergeWith(r, 'merge plus a rebuild', () => { r.put(DIST, ['export const h = 2;', 'export const other = 1;']); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
    assert.equal(treeLine(res), `PASS check 3 with dist changes: ${DIST} (conflict: no); hooks-build in pre-pr and CI prove them`);
  } finally { r.done(); }
});

test('T8: a conflict only in the build list of the card\'s hook keeps the GO, and the line says that there was a conflict', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.put(BUILD, ['{"other":1}']); });
    const head = mergeWith(r, 'merge with a rebuilt list', () => { r.put(BUILD, ['{"h":2,"other":1}']); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
    assert.equal(treeLine(res), `PASS check 3 with dist changes: ${BUILD} (conflict: yes); hooks-build in pre-pr and CI prove them`);
  } finally { r.done(); }
});

/** The card's hook merge with a conflict in the dist file, and in the build list when `list` is true. `fix` edits the files before the commit. The result of the check. */
function distConflict(r, { list = false, fix = () => {}, marker = /^<<<<<<< /m }) {
  const go = hookCard(r, () => { r.put(DIST, ['export const h = 3;', 'export const other = 0;']); if (list) r.put(BUILD, ['{"other":1}']); });
  const head = mergeWith(r, 'merge with a dist conflict', () => { fix(); r.git('add', '-A'); });
  assert.match(r.git('show', `${head}:${DIST}`), marker, 'control: the committed dist file holds a marker');
  const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
  assert.match(res.lines.join('\n'), /PASS check 1[^]*PASS check 2/, 'checks 1 and 2 do not see it');
  return { res, head };
}
const stillOpen = (head) => `FAIL check 3 (merge tree): merge ${head.slice(0, 8)} has a dist conflict that is no rebuild (the conflict is still in the file, or one side has no such file): ${DIST}`;

test('T25: a conflict in the dist file that is committed with its markers is no rebuild: check 3 fails and names the file', () => {
  const r = makeRepo();
  try {
    const { res, head } = distConflict(r, {});
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T26: one of two dist files with a conflict is rebuilt and the other keeps its markers: check 3 fails and names only the other', () => {
  const r = makeRepo();
  try {
    const { res, head } = distConflict(r, { list: true, fix: () => { r.put(BUILD, ['{"h":2,"other":1}']); } });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T27: a dist file with a conflict was edited, and only the end marker is left: check 3 fails', () => {
  const r = makeRepo();
  try {
    const { res, head } = distConflict(r, { marker: /^>>>>>>> /m, fix: () => { r.put(DIST, ['export const h = 2;', '>>>>>>> fork/main', 'export const other = 1;']); } });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T30: main deleted the dist file that the card changed, a conflict with no marker line: keeping the file as git left it is no rebuild', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.git('rm', '-q', DIST); });
    const head = mergeWith(r, 'merge that keeps the deleted file', () => { r.git('add', '-A'); });
    assert.equal(r.git('rev-parse', `${head}:${DIST}`), r.git('rev-parse', `${go}:${DIST}`), 'control: the file is the one of the card, with no marker');
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T31: each form of a marker line is one, and code that only looks like it is none', () => {
  for (const line of ['<<<<<<< HEAD', '||||||| 1a2b3c4', '=======', '>>>>>>> fork/main', '<<<<<<<<< HEAD', '|||||||||', '=========', '>>>>>>>>> x', '=======\r', '>>>>>>>']) assert.ok(CONFLICT_LINE.test(`a\n${line}\nb\n`), JSON.stringify(line));
  for (const line of ['<<<<<< six', '  <<<<<<< indented', "const bar = '=======';", '======= title', '>>>>>>>x', 'a >>>>>>> b']) assert.ok(!CONFLICT_LINE.test(`a\n${line}\nb\n`), JSON.stringify(line));
});

test('T32: the card deleted the hook and main changed its dist file: an edited kept file is no rebuild, because no source is there to build it', () => {
  const r = makeRepo();
  try {
    r.git('rm', '-q', SRC, DIST);
    const go = r.commit('the card removes the hook');
    r.moveMain(() => { r.put(DIST, ['export const h = 1;', 'export const other = 5;']); });
    const head = mergeWith(r, 'merge that keeps and edits the dist file', () => { r.put(DIST, ['export const h = 1;', 'export const other = 6;']); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.match(res.lines.join('\n'), /PASS check 1[^]*PASS check 2/, 'checks 1 and 2 do not see it');
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T33: a conflict in a binary dist file gets no marker line: the side that git keeps is no rebuild', () => {
  const r = makeRepo();
  try {
    r.put(SRC, ['export const h = 2;']);
    r.put(DIST, ['card\0']);
    const go = r.commit('hook change and a binary build');
    r.moveMain(() => { r.put(DIST, ['main\0']); });
    const head = mergeWith(r, 'merge with a binary conflict', () => { r.git('add', '-A'); });
    assert.equal(r.git('rev-parse', `${head}:${DIST}`), r.git('rev-parse', `${go}:${DIST}`), 'control: git kept the file of the card');
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T35: main deleted the dist file and the merge keeps an edited copy: no build made it for both sides, so it is no rebuild', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.git('rm', '-q', DIST); });
    const head = mergeWith(r, 'merge that keeps and edits the deleted file', () => { r.put(DIST, ['export const h = 2;', 'export const other = 6;']); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
    assert.match(res.lines.join('\n'), /PASS check 1[^]*PASS check 2/, 'checks 1 and 2 do not see it');
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.equal(treeLine(res), stillOpen(head));
  } finally { r.done(); }
});

test('T9: a dist rebuild plus a moved source line fails and names both files', () => {
  const r = makeRepo();
  try {
    r.put('a.mjs', withOwn(3, false));
    const go = hookCard(r, () => { r.edit('a.mjs', 18, 'main change at line 18'); });
    const head = mergeWith(r, 'rebuild and a moved line', () => { r.put('a.mjs', withOwn(10)); r.put(DIST, ['export const h = 2;', 'export const other = 1;']); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC, 'a.mjs'] });
    assert.match(res.lines.join('\n'), /PASS check 1/);
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(treeLine(res), /^FAIL check 3/);
    for (const name of [DIST, 'a.mjs']) assert.ok(treeLine(res).includes(name), `${name} is not named: ${treeLine(res)}`);
  } finally { r.done(); }
});

test('T10: a clean merge prints the PASS line of check 3, with the number of merges', () => {
  const r = makeRepo();
  try {
    const { go, head } = twoMerges(r);
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 0, res.lines.join('\n'));
    assert.equal(treeLine(res), 'PASS check 3 (merge tree): 2 merge(s) equal the merge that git makes');
  } finally { r.done(); }
});

for (const [what, change, word] of [
  ['its mode', (r) => r.git('update-index', '--chmod=+x', DIST), /mode 100644>100755/],
  ['from a file to a link', (r) => r.git('update-index', '--cacheinfo', `120000,${r.git('rev-parse', `:${DIST}`)},${DIST}`), /mode 100644>120000/],
  ['to nothing (deleted)', (r) => r.git('update-index', '--force-remove', DIST), /deleted/],
]) {
  test(`T11: a dist file of the card changes ${what} in the merge: check 3 fails and says what changed`, () => {
    const r = makeRepo();
    try {
      const go = hookCard(r, () => { r.edit('b.mjs', 5, 'main change in b'); });
      const head = mergeWith(r, 'merge that is no rebuild', () => { change(r); });
      const res = v710Check({ cwd: r.dir, go, head, files: [SRC] });
      assert.equal(res.exitCode, 1, res.lines.join('\n'));
      assert.match(treeLine(res), /^FAIL check 3/);
      assert.match(treeLine(res), word);
      assert.ok(treeLine(res).includes(DIST));
    } finally { r.done(); }
  });
}

test('T12: a replace ref shows a clean merge in place of the edited one: exit 2, and the line names the ref', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const edited = mergeWith(r, 'merge that moves the own line', () => { r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    r.git('checkout', '-q', '-b', 'clean', go);
    const clean = mergeWith(r, 'clean merge', () => {});
    assert.notEqual(r.git('rev-parse', `${edited}^{tree}`), r.git('rev-parse', `${clean}^{tree}`), 'control: the two merges differ');
    r.git('replace', edited, clean); // from here plain git reads the clean merge at the sha of the edited one, and a push still sends the edited one
    const res = v710Check({ cwd: r.dir, go, head: edited, files: ['a.mjs'] });
    assert.equal(res.exitCode, 2, res.lines.join('\n'));
    assert.ok(res.lines.join('\n').includes(`refs/replace/${edited}`), res.lines.join('\n'));
  } finally { r.done(); }
});

/** The card and main each add a line at the same place, a real conflict. `rule` makes git join both lines with no word, so checks 1 and 2 pass. { go, head }. */
function silentJoin(r, rule) {
  r.put('a.mjs', withOwn(3, false));
  const go = r.commit('card change');
  r.moveMain(() => { const l = [...TWENTY]; l.splice(3, 0, 'main new line'); r.put('a.mjs', l); });
  assert.throws(() => r.git('merge-tree', '--write-tree', go, 'fork/main'), 'control: without the rule this is a conflict');
  rule();
  r.git('merge', '-q', '--no-edit', 'fork/main'); // throws on a conflict
  return { go, head: r.git('rev-parse', 'HEAD') };
}

test('T13: a union rule in .git/info/attributes joins a real conflict in silence: exit 2, and the line names the file', () => {
  const r = makeRepo();
  try {
    const { go, head } = silentJoin(r, () => { r.put('.git/info/attributes', ['a.mjs merge=union']); });
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
    assert.equal(res.exitCode, 2, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /info\/attributes/);
  } finally { r.done(); }
});

test('T14: merge.default=union in the repo config joins a real conflict in silence: check 3 still sees the conflict', () => {
  const r = makeRepo();
  try {
    const { go, head } = silentJoin(r, () => { r.git('config', 'merge.default', 'union'); });
    seesTheConflict(r, { go, head });
  } finally { r.done(); }
});

for (const [what, plant, word] of [
  ['a grafts file', (r) => r.put('.git/info/grafts', ['']), /info\/grafts/],
  ['a merge driver in the repo config', (r) => r.git('config', 'merge.keep.driver', 'true'), /merge\.keep\.driver/],
  ['an attributes file in the repo config', (r) => r.git('config', 'core.attributesFile', 'my-attributes'), /core\.attributesFile/],
]) {
  test(`T15: ${what} is refused with exit 2 and its name, also when the merge is clean`, () => {
    const r = makeRepo();
    try {
      const go = cardAndMain(r);
      const head = mergeWith(r, 'clean merge', () => {});
      plant(r);
      const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
      assert.equal(res.exitCode, 2, res.lines.join('\n'));
      assert.match(res.lines.join('\n'), word);
    } finally { r.done(); }
  });
}

test('T16: a silent edit beside a conflict: the line names the conflict file and the changed file apart', () => {
  const r = makeRepo();
  try {
    r.put('a.mjs', withOwn(3, false));
    const go = hookCard(r, () => { r.put(BUILD, ['{"other":1}']); r.edit('a.mjs', 18, 'main change at line 18'); });
    const head = mergeWith(r, 'fixed list and a moved line', () => { r.put(BUILD, ['{"h":2,"other":1}']); r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC, 'a.mjs'] });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.ok(treeLine(res).endsWith(`so it needs a new GO: ${BUILD}; changed with no conflict: a.mjs`), treeLine(res));
  } finally { r.done(); }
});

test('T17: a changed dist file of a hook that the card does not own is no rebuild: check 3 fails and names it', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.edit('b.mjs', 5, 'main change in b'); });
    const head = mergeWith(r, 'only the dist file changes', () => { r.put(DIST, ['export const h = 2;', 'export const other = 1;']); r.git('add', '-A'); });
    const line = treeLine(v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] })); // the hook source is not in the list, and no other file differs
    assert.match(line, /^FAIL check 3/);
    assert.ok(line.endsWith(`: ${DIST}`), line);
  } finally { r.done(); }
});

test('T18: with the full list of a GO row (source and dist files) a rebuild passes check 3, but check 1 compares its lines and the seat reads the head', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.edit('b.mjs', 5, 'main change in b'); });
    const head = mergeWith(r, 'merge plus a rebuild', () => { r.put(DIST, ['export const h = 2;', 'export const other = 1;']); r.git('add', '-A'); });
    const res = v710Check({ cwd: r.dir, go, head, files: [SRC, DIST, BUILD] });
    assert.match(treeLine(res), /^PASS check 3 with dist changes/);
    assert.match(res.lines.join('\n'), /FAIL check 1/);
    assert.equal(res.exitCode, 1, 'check 1 did not change with check 3');
  } finally { r.done(); }
});

/** What T14, T19 and T20 have in common: git joined a real conflict with no word, check 1 passes, and check 3 must still name the conflict. */
function seesTheConflict(r, { go, head }) {
  const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
  assert.match(res.lines.join('\n'), /PASS check 1/, 'check 1 does not see it');
  assert.equal(res.exitCode, 1, res.lines.join('\n'));
  assert.match(treeLine(res), /^FAIL check 3 .*conflict.*new GO: a\.mjs$/);
}

/** attr.tree came with git 2.43. An older git does not know the setting, so the case cannot happen there. */
const gitVersion = /(\d+)\.(\d+)/.exec(execFileSync(GIT, ['--version'], { encoding: 'utf8', windowsHide: true })).slice(1).map(Number);
const noAttrTree = gitVersion[0] * 1000 + gitVersion[1] < 2043 && 'attr.tree needs git 2.43';

test('T19: attr.tree in the repo config names a tree with a union rule: check 3 still sees the conflict', { skip: noAttrTree }, () => {
  const r = makeRepo();
  try {
    seesTheConflict(r, silentJoin(r, () => {
      r.put('.git/rule', ['a.mjs merge=union']);
      const blob = r.git('hash-object', '-w', '.git/rule');
      r.git('update-index', '--add', '--cacheinfo', `100644,${blob},.gitattributes`);
      const tree = r.git('write-tree');
      r.git('update-index', '--force-remove', '.gitattributes');
      r.git('config', 'attr.tree', tree);
    }));
  } finally { r.done(); }
});

test('T20: a .gitattributes file in the work tree that is not committed holds a union rule: check 3 still sees the conflict', () => {
  const r = makeRepo();
  try {
    seesTheConflict(r, silentJoin(r, () => { r.put('.gitattributes', ['a.mjs merge=union']); }));
  } finally { r.done(); }
});

test('T34: from a subfolder of the checkout the check gives the same answer as from the top folder', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.edit('b.mjs', 5, 'main change in b'); });
    const head = mergeWith(r, 'merge plus a rebuild', () => { r.put(DIST, ['export const h = 2;', 'export const other = 1;']); r.git('add', '-A'); });
    const from = (dir) => v710Check({ cwd: path.join(r.dir, dir), go, head, files: [SRC, DIST, BUILD] });
    const top = from('.');
    assert.equal(top.exitCode, 1, 'control: from the top folder check 1 sees the new dist line');
    assert.deepEqual(from('.claude/hooks'), top);
  } finally { r.done(); }
});

test('T36: core.worktree names a subfolder of another checkout: check 1 would compare nothing there, so the check ends with exit 2', () => {
  const r = makeRepo();
  try {
    const go = hookCard(r, () => { r.edit('b.mjs', 5, 'main change in b'); });
    const head = mergeWith(r, 'merge plus a rebuild', () => { r.put(DIST, ['export const h = 2;', 'export const other = 1;']); r.git('add', '-A'); });
    const check = () => v710Check({ cwd: r.dir, go, head, files: [SRC, DIST, BUILD] });
    assert.equal(check().exitCode, 1, 'control: check 1 sees the new dist line');
    r.git('worktree', 'add', '-q', '--detach', 'linked', head);
    r.git('config', 'core.worktree', path.join(r.dir, 'linked', '.claude', 'hooks').replaceAll('\\', '/'));
    const res = check();
    assert.equal(res.exitCode, 2, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), /core\.worktree names a subfolder/);
  } finally { r.done(); }
});

/** Plain git reads commit `shown` at the sha of `real` while `run` runs, and the refusal does not see it: it lists refs/replace/ only. */
function withHiddenReplace(r, real, shown, run) {
  const was = process.env.GIT_REPLACE_REF_BASE;
  r.git('update-ref', `refs/other/${real}`, shown);
  process.env.GIT_REPLACE_REF_BASE = 'refs/other/';
  try {
    assert.equal(r.git('rev-parse', `${real}^{tree}`), r.git('rev-parse', `${shown}^{tree}`), 'control: plain git shows the other commit');
    run();
  } finally { if (was === undefined) delete process.env.GIT_REPLACE_REF_BASE; else process.env.GIT_REPLACE_REF_BASE = was; }
}

test('T21: GIT_REPLACE_REF_BASE hides a replace ref from the refusal: check 3 still reads the edited merge', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const edited = mergeWith(r, 'merge that moves the own line', () => { r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    r.git('checkout', '-q', '-b', 'clean', go);
    const clean = mergeWith(r, 'clean merge', () => {});
    withHiddenReplace(r, edited, clean, () => {
      const res = v710Check({ cwd: r.dir, go, head: edited, files: ['a.mjs'] });
      assert.equal(res.exitCode, 1, res.lines.join('\n'));
      assert.match(treeLine(res), new RegExp(`^FAIL check 3 .*${edited.slice(0, 8)}.*a\\.mjs`));
    });
  } finally { r.done(); }
});

/** The card changes b.mjs, which is not a card file. Then a clean merge of main, which changed only the card file a.mjs. */
function outsideFile(r) {
  r.edit('b.mjs', 9, 'a change outside the card');
  const go = r.commit('card change');
  const m1 = r.moveMain(() => { r.edit('a.mjs', 18, 'main change at line 18'); });
  const head = mergeWith(r, 'clean merge of main', () => {});
  const check = () => v710Check({ cwd: r.dir, go, head, files: ['a.mjs'] });
  const plain = check();
  assert.equal(plain.exitCode, 1, 'control: with no variable the check fails');
  assert.ok(plain.lines.includes('FAIL check 2 (names): not card files: b.mjs'), plain.lines.join('\n'));
  return { go, m1, head, plain, check };
}

test('T28: GIT_GRAFT_FILE gives the merge and main other parents: check 2 still names the file outside the card', () => {
  const r = makeRepo();
  const was = process.env.GIT_GRAFT_FILE;
  try {
    const { go, m1, head, plain, check } = outsideFile(r);
    const grafts = path.join(r.dir, '.git', 'other-grafts');
    writeFileSync(grafts, `${m1} ${go}\n${head} ${go}\n`);
    process.env.GIT_GRAFT_FILE = grafts;
    assert.equal(r.git('merge-base', m1, head), go, 'control: plain git takes the parents from the file');
    assert.deepEqual(check(), plain);
  } finally { if (was === undefined) delete process.env.GIT_GRAFT_FILE; else process.env.GIT_GRAFT_FILE = was; r.done(); }
});

test('T29: GIT_REPLACE_REF_BASE shows a head without the file outside the card: check 2 still names the file', () => {
  const r = makeRepo();
  try {
    const { go, m1, head, plain, check } = outsideFile(r);
    const shown = r.git('commit-tree', `${m1}^{tree}`, '-p', go, '-p', m1, '-m', 'the merge without b.mjs');
    withHiddenReplace(r, head, shown, () => { assert.deepEqual(check(), plain); });
  } finally { r.done(); }
});

/** A new annotated tag object that points to `commit`. Its sha: a replace ref to it makes plain git read another commit at the replaced sha. */
function tagTo(r, commit) {
  const name = `t-${commit.slice(0, 12)}`;
  r.git('tag', '-a', '-m', 'a tag', name, commit);
  return r.git('rev-parse', name);
}

test('T24: a replace ref turns the edited merge into a tag of a clean merge: check 3 still reads the edited merge', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const edited = mergeWith(r, 'merge that moves the own line', () => { r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    r.git('checkout', '-q', '-b', 'clean', go);
    const clean = mergeWith(r, 'clean merge', () => {});
    withHiddenReplace(r, edited, tagTo(r, clean), () => {
      assert.equal(r.git('rev-parse', `${edited}^{commit}`), clean, 'control: plain git follows the tag');
      const res = v710Check({ cwd: r.dir, go, head: edited, files: ['a.mjs'] });
      assert.equal(res.exitCode, 1, res.lines.join('\n'));
      assert.match(treeLine(res), new RegExp(`^FAIL check 3 .*${edited.slice(0, 8)}.*a\\.mjs`));
    });
  } finally { r.done(); }
});

test('T24: a replace ref turns the new head into a tag of the GO head: exit 2, not "same head"', () => {
  const r = makeRepo();
  try {
    const go = cardAndMain(r);
    const edited = mergeWith(r, 'merge that moves the own line', () => { r.put('a.mjs', withOwn(10)); r.git('add', '-A'); });
    r.git('replace', '-f', edited, tagTo(r, go));
    assert.equal(r.git('rev-parse', `${edited}^{commit}`), go, 'control: plain git reads the GO head at the sha of the edited merge');
    const res = v710Check({ cwd: r.dir, go, head: edited, files: ['a.mjs'] });
    assert.equal(res.exitCode, 2, res.lines.join('\n'));
    assert.ok(res.lines.join('\n').includes(`refs/replace/${edited}`), res.lines.join('\n'));
  } finally { r.done(); }
});

test('T24: a replace ref turns the proven main into a tag of a side commit: the shape check still names the side commit', () => {
  const r = makeRepo();
  try {
    const { go, side } = cardAndSide(r);
    const main = r.moveMain(() => { r.put('c.mjs', ['main change']); });
    r.git('merge', '-q', '--no-edit', 'side');
    const head = r.git('rev-parse', 'HEAD');
    withHiddenReplace(r, main, tagTo(r, side), () => {
      const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: main });
      assert.equal(res.exitCode, 1, res.lines.join('\n'));
      assert.match(res.lines.join('\n'), new RegExp(`FAIL shape: the second parent ${side.slice(0, 8)}`));
    });
  } finally { r.done(); }
});

/** A card commit, and a side commit from M0 that is not on main and changes b.mjs. The side commit is older than main's next commit. { go, side }. */
function cardAndSide(r) {
  r.git('checkout', '-q', '-b', 'side', r.m0);
  r.edit('b.mjs', 9, 'a side change that main does not have');
  const side = r.commit('side');
  r.git('checkout', '-q', 'card');
  r.edit('a.mjs', 2, 'own change at line 2');
  return { go: r.commit('card change'), side };
}

test('T22: GIT_REPLACE_REF_BASE hides a second parent that is not on fork/main: the shape check still names it', () => {
  const r = makeRepo();
  try {
    const { go, side } = cardAndSide(r);
    r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    r.git('merge', '-q', '--no-edit', 'side');
    const bad = r.git('rev-parse', 'HEAD');
    r.git('checkout', '-q', '-b', 'clean', go);
    const clean = mergeWith(r, 'clean merge of main', () => {});
    withHiddenReplace(r, bad, clean, () => {
      const res = v710Check({ cwd: r.dir, go, head: bad, files: ['a.mjs'] });
      assert.equal(res.exitCode, 1, res.lines.join('\n'));
      assert.match(res.lines.join('\n'), new RegExp(`FAIL shape: the second parent ${side.slice(0, 8)}`));
    });
  } finally { r.done(); }
});

/** Write `parent` into the commit-graph file as the second parent of `child`. Git reads parents from that file and does not compare them with the commit. */
function forgeParent(dir, child, parent) {
  const file = path.join(dir, '.git', 'objects', 'info', 'commit-graph');
  const buf = readFileSync(file);
  const chunk = (id) => { for (let at = 8; at < 8 + buf[6] * 12; at += 12) if (buf.toString('latin1', at, at + 4) === id) return Number(buf.readBigUInt64BE(at + 4)); throw new Error(`no ${id} chunk`); };
  const [ids, data] = [chunk('OIDL'), chunk('CDAT')];
  const count = buf.readUInt32BE(chunk('OIDF') + 255 * 4);
  const place = (sha) => { for (let i = 0; i < count; i += 1) if (buf.toString('hex', ids + i * 20, ids + i * 20 + 20) === sha) return i; throw new Error(`${sha} is not in the graph`); };
  buf.writeUInt32BE(place(parent), data + place(child) * 36 + 24); // a row: tree 20 bytes, parent 1, parent 2, generation and date 8 bytes
  chmodSync(file, 0o644);
  writeFileSync(file, buf);
}

test('T23: a forged commit-graph says that a side commit is a parent of an older main commit: the shape check still names it', () => {
  const r = makeRepo();
  try {
    const { go, side } = cardAndSide(r);
    const m1 = r.moveMain(() => { r.edit('b.mjs', 5, 'main change in b'); });
    const m2 = r.moveMain(() => { r.put('c.mjs', ['second main change']); }); // git reads the tip from its object, so the forged commit lies below it
    r.git('merge', '-q', '--no-edit', 'side');
    const head = r.git('rev-parse', 'HEAD');
    r.git('commit-graph', 'write', '--reachable');
    forgeParent(r.dir, m1, side);
    r.git('merge-base', '--is-ancestor', side, m2); // control: plain git believes the file (it throws on "no")
    const res = v710Check({ cwd: r.dir, go, head, files: ['a.mjs'], forkMain: m2 });
    assert.equal(res.exitCode, 1, res.lines.join('\n'));
    assert.match(res.lines.join('\n'), new RegExp(`FAIL shape: the second parent ${side.slice(0, 8)}`));
  } finally { r.done(); }
});

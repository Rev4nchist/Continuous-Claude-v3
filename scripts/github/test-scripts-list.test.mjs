/**
 * test-scripts-list.test -- the one list of the Windows script tests (card coord-test-list-one-source).
 *
 * Why: package.json test:scripts and SCRIPTS_WINDOWS_TESTS in pre-pr.mjs each held the test names, so a card that added a test edited two
 * lists and met a merge conflict in both. Now scripts/github/test-scripts.list holds one path per line, sorted, and both read it.
 * A trailing " ci" marks the files that a CI step already runs: the runner runs them, the pre-pr gate does not.
 *
 * Ways it can fail (one test each):
 *   L1  the list has a line with two names, a duplicate, an unsorted line or a file that git does not track
 *   L1b the " ci" mark has more than one form, or the runner skips a marked file, or CRLF line ends change the names
 *   L2  package.json test:scripts names a test path again (a second source)
 *   L3  SCRIPTS_WINDOWS_TESTS is not the unmarked lines of the list, or the runner runs another set than the list
 *   L4  listProblems misses a two-name line, a duplicate, an unsorted line, an untracked name, a blank or comment line
 *   L5  two branches that each add one test conflict (sorted list: they must not; an unsorted append at the end: they do)
 *   L6  the runner hides a failing test (exit 0) or runs nothing
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const LIST_REL = 'scripts/github/test-scripts.list';
const lib = () => import('./test-scripts-list.mjs');
const RUNNER = join(HERE, 'run-test-scripts.mjs');
const tracked = () => new Set(execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0'));

/** A temp root with scripts/github/test-scripts.list holding `listText`, and stub test files `files` ({ relPath: source }). */
function stubRoot(listText, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tsl-'));
  mkdirSync(join(root, 'scripts', 'github'), { recursive: true });
  writeFileSync(join(root, LIST_REL), listText);
  for (const [rel, src] of Object.entries(files)) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), src); }
  return { root, done: () => rmSync(root, { recursive: true, force: true }) };
}
const PASS = "import { test } from 'node:test'; test('ok', () => {});\n";
const FAIL = "import { test } from 'node:test'; import assert from 'node:assert/strict'; test('bad', () => assert.equal(1, 2));\n";

test('L1: every line of the list is one path, sorted, unique and tracked by git', async () => {
  // Breaks if a card adds a name out of order, twice, with a second name on the line, or for a file that is not committed.
  const { parseList, listProblems } = await lib();
  const text = readFileSync(join(ROOT, LIST_REL), 'utf8');
  const entries = parseList(text);
  assert.ok(entries.length >= 70, `only ${entries.length} names: the check would be vacuous`);
  assert.deepEqual(listProblems(entries, tracked()), []);
});

test('L1b: the mark has one form, " ci" at the end of the line; the runner runs marked files too; CRLF line ends read the same', async () => {
  const { parseList, listProblems } = await lib();
  assert.deepEqual(parseList('a/x.test.mjs ci\nb/y.test.mjs\n'), [{ path: 'a/x.test.mjs', ci: true }, { path: 'b/y.test.mjs', ci: false }]);
  assert.deepEqual(parseList('a/x.test.mjs ci\r\nb/y.test.mjs\r\n'), parseList('a/x.test.mjs ci\nb/y.test.mjs\n'));
  const t = new Set(['a/x.test.mjs']);
  for (const bad of ['a/x.test.mjs  ci', 'a/x.test.mjs\tci', 'a/x.test.mjs CI', 'a/x.test.mjs # ci', 'a/x.test.mjs ci x', 'a/x.test.mjs ', 'a/x.test.mjs ci ']) {
    assert.ok(listProblems(parseList(`${bad}\n`), t).length > 0, `accepted: ${JSON.stringify(bad)}`);
  }
  const s = stubRoot('a.test.mjs ci\nb.test.mjs\n', { 'a.test.mjs': PASS, 'b.test.mjs': PASS });
  try {
    const r = spawnSync(process.execPath, [RUNNER, '--root', s.root, '--list-only'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split(/\r?\n/), ['a.test.mjs', 'b.test.mjs']);
  } finally { s.done(); }
});

test('L2: package.json test:scripts runs the runner and names no test path (one source, not two)', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['test:scripts'], 'node scripts/github/run-test-scripts.mjs');
  assert.ok(!/\.test\./.test(pkg.scripts['test:scripts']));
});

test('L3: SCRIPTS_WINDOWS_TESTS is the unmarked lines of the list, in order; the runner runs every line of the list', async () => {
  // Breaks if pre-pr.mjs keeps its own names, drops the CI mark rule, or the runner runs a different set than the list.
  const { parseList } = await lib();
  const PRE = await import('./pre-pr.mjs');
  const entries = parseList(readFileSync(join(ROOT, LIST_REL), 'utf8'));
  assert.deepEqual(PRE.SCRIPTS_WINDOWS_TESTS, entries.filter((e) => !e.ci).map((e) => e.path));
  const r = spawnSync(process.execPath, [RUNNER, '--list-only'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/), entries.map((e) => e.path));
  assert.ok(entries.some((e) => e.ci), 'no CI-run name is marked: the rule would be vacuous');
});

test('L4: listProblems reports a two-name line, a duplicate, an unsorted pair, an untracked name, a blank line and a comment line', async () => {
  const { parseList, listProblems } = await lib();
  const t = new Set(['a/a.test.mjs', 'b/b.test.mjs']);
  const kinds = (text) => listProblems(parseList(text), t).map((p) => p.kind);
  assert.deepEqual(kinds('a/a.test.mjs\nb/b.test.mjs\n'), []);
  assert.ok(kinds('a/a.test.mjs b/b.test.mjs\n').includes('line'), 'two names on one line');
  assert.ok(kinds('a/a.test.mjs\na/a.test.mjs\n').includes('duplicate'));
  assert.ok(kinds('b/b.test.mjs\na/a.test.mjs\n').includes('order'));
  assert.ok(kinds('a/a.test.mjs\nc/c.test.mjs\n').includes('untracked'));
  assert.ok(kinds('a/a.test.mjs\n\nb/b.test.mjs\n').includes('line'), 'a blank line');
  assert.ok(kinds('# a note\na/a.test.mjs\n').includes('line'), 'a comment line');
});

/** git in a temp repo; user and hooks are set on the command line so the real config is not touched. */
function git(cwd, ...args) {
  return spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.hooksPath=NUL', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
}
function twoBranches(listText, addA, addB) {
  const root = mkdtempSync(join(tmpdir(), 'tsl-git-'));
  try {
    git(root, 'init', '-q', '-b', 'main');
    mkdirSync(join(root, 'scripts', 'github'), { recursive: true });
    const file = join(root, LIST_REL);
    writeFileSync(file, listText);
    git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'base');
    for (const [name, edit] of [['a', addA], ['b', addB]]) {
      git(root, 'checkout', '-q', '-b', name, 'main');
      writeFileSync(file, edit(readFileSync(file, 'utf8')));
      git(root, 'commit', '-q', '-am', name);
    }
    return git(root, 'merge-tree', '--write-tree', 'a', 'b');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('L5: two branches that each add one test merge with no conflict on the sorted list, and conflict when both append to an unsorted one', async () => {
  // Breaks if the list is not one name per line in sorted order: then two cards that add a test meet the same lines again.
  const real = readFileSync(join(ROOT, LIST_REL), 'utf8').replace(/\r\n/g, '\n');
  const insert = (name) => (text) => {
    const lines = text.trimEnd().split('\n');
    const at = lines.findIndex((l) => l.split(' ')[0] > name);
    lines.splice(at < 0 ? lines.length : at, 0, name);
    return `${lines.join('\n')}\n`;
  };
  const sorted = twoBranches(real, insert('scripts/aaa/one.test.mjs'), insert('scripts/zzz/two.test.mjs'));
  assert.equal(sorted.status, 0, `sorted list conflicted: ${sorted.stdout}${sorted.stderr}`);
  const append = (name) => (text) => `${text.trimEnd()}\n${name}\n`;
  const unsorted = twoBranches(real, append('scripts/aaa/one.test.mjs'), append('scripts/zzz/two.test.mjs'));
  assert.notEqual(unsorted.status, 0, 'two appends at the end must conflict: the test would not show why the list is sorted');
});

test('L6: the runner passes a failing test through as a non-zero exit, and passes when all pass', () => {
  const bad = stubRoot('fail.test.mjs\npass.test.mjs\n', { 'pass.test.mjs': PASS, 'fail.test.mjs': FAIL });
  const good = stubRoot('pass.test.mjs\n', { 'pass.test.mjs': PASS });
  try {
    assert.notEqual(spawnSync(process.execPath, [RUNNER, '--root', bad.root], { encoding: 'utf8' }).status, 0);
    assert.equal(spawnSync(process.execPath, [RUNNER, '--root', good.root], { encoding: 'utf8' }).status, 0);
  } finally { bad.done(); good.done(); }
});

test('L7: readTestList throws on a blank, comment, CI-typo, conflict-marker or two-name line, on an empty list and on a listed file that is missing (node --test would skip them and exit 0)', async () => {
  // Breaks if a bad line reaches `node --test`: Node v22 runs the valid files, skips the bad argument and exits 0, so a test drops out unseen.
  const { readTestList } = await lib();
  const files = { 'ok.test.mjs': PASS, 'two.test.mjs': PASS };
  const bads = { blank: 'ok.test.mjs\n\ntwo.test.mjs\n', comment: 'ok.test.mjs\n# note\n', typo: 'ok.test.mjs\ntwo.test.mjs CI\n', conflict: '<<<<<<< HEAD\nok.test.mjs\n=======\ntwo.test.mjs\n>>>>>>> main\n',
    twoNames: 'ok.test.mjs two.test.mjs\n', empty: '', missingFile: 'ok.test.mjs\ngone.test.mjs\n' };
  for (const [kind, text] of Object.entries(bads)) {
    const s = stubRoot(text, files);
    try { assert.throws(() => readTestList(s.root), undefined, `${kind}: readTestList accepted it`); } finally { s.done(); }
  }
  const good = stubRoot('ok.test.mjs ci\ntwo.test.mjs\n', files);
  try { assert.deepEqual(readTestList(good.root).map((e) => e.path), ['ok.test.mjs', 'two.test.mjs']); } finally { good.done(); }
});

test('L8: windowsTests throws when no line is unmarked (pre-pr would run node --test with no path and find tests by itself)', async () => {
  const { windowsTests } = await lib();
  const s = stubRoot('ok.test.mjs ci\n', { 'ok.test.mjs': PASS });
  try { assert.throws(() => windowsTests(s.root)); } finally { s.done(); }
});

test('L9: the runner exits non-zero when one of two listed files is missing, or a line is bad, and runs nothing', () => {
  const missing = stubRoot('pass.test.mjs\ngone.test.mjs\n', { 'pass.test.mjs': PASS });
  const typo = stubRoot('pass.test.mjs\npass.test.mjs CI\n', { 'pass.test.mjs': PASS });
  try {
    for (const s of [missing, typo]) {
      assert.notEqual(spawnSync(process.execPath, [RUNNER, '--root', s.root], { encoding: 'utf8' }).status, 0);
      assert.notEqual(spawnSync(process.execPath, [RUNNER, '--root', s.root, '--list-only'], { encoding: 'utf8' }).status, 0);
    }
  } finally { missing.done(); typo.done(); }
});

test('L10: the live gate-coverage check passes with the list test in the tree (it names the test in ciGaps)', () => {
  const r = spawnSync(process.execPath, [join(HERE, 'gate-coverage.mjs')], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});

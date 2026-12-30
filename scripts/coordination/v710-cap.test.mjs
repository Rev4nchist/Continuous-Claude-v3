/** v710-check: rows L, the test lists and the CLI cap lines. The other rows: v710-check.test.mjs and v710-merges.test.mjs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { v710Check } from './v710-check.mjs';
import { GIT } from './test-git.mjs';
import { crPaths } from '../github/pre-pr.mjs';
import { HERE, makeRepo } from './v710-repo.mjs';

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

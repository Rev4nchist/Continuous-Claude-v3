// Card pre-pr-merge-main: `pre-pr.mjs --merge-base` merges fork/<base> into the branch by itself, as its own mode (no gates, no run lock, no CLI,
// no push). Rows MB1 to MB9 use real git in temp repos; the PR check is a seam. Row MB10 is the file-name line of a gate FAIL with no "not ok" line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeBase } from './lib/merge-base.mjs';
import { failNotes } from './pre-pr.mjs';

const PRE_PR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pre-pr.mjs');
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_TERMINAL_PROMPT: '0' };

const run = (cwd, args) => spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env: GIT_ENV, windowsHide: true });
const out = (cwd, args) => run(cwd, args).stdout.trim();
const gitIn = (cwd) => (args) => run(cwd, args);
const put = (cwd, name, text) => writeFileSync(path.join(cwd, name), text);
const commit = (cwd, name, text, msg) => { put(cwd, name, text); run(cwd, ['add', name]); run(cwd, ['commit', '-q', '-m', msg]); };

/** A bare "fork" with main, a clone `work` on card/x with one own commit, and a second clone `other` that pushes new main commits. */
function fixture({ ownCommit = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-'));
  const bare = path.join(dir, 'fork.git');
  const work = path.join(dir, 'work');
  const other = path.join(dir, 'other');
  run(dir, ['init', '-q', '--bare', '-b', 'main', bare]);
  run(dir, ['clone', '-q', bare, work]);
  run(work, ['checkout', '-q', '-b', 'main']);
  commit(work, 'a.txt', 'a\n', 'base');
  run(work, ['push', '-q', 'origin', 'main']);
  run(work, ['remote', 'rename', 'origin', 'fork']);
  run(work, ['checkout', '-q', '-b', 'card/x']);
  if (ownCommit) commit(work, 'own.txt', 'own\n', 'own');
  run(dir, ['clone', '-q', bare, other]);
  const pushMain = (name, text) => { commit(other, name, text, `main ${name}`); run(other, ['push', '-q', 'origin', 'main']); };
  return { dir, work, other, pushMain, bare };
}

const NO_PR = () => ({ open: false });

test('MB1: behind and clean: it merges fork/main, keeps the first own commit, prints the v710 line and pushes nothing', () => {
  const f = fixture();
  const firstOwn = out(f.work, ['rev-list', '--reverse', 'main..HEAD']).split('\n')[0];
  const old = out(f.work, ['rev-parse', 'HEAD']);
  f.pushMain('m1.txt', 'm1\n');
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, true, r.lines.join('\n'));
  const now = out(f.work, ['rev-parse', 'HEAD']);
  assert.notEqual(now, old);
  const parents = out(f.work, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ');
  assert.equal(parents.length, 3, 'a merge commit has two parents');
  assert.equal(parents[1], old);
  assert.equal(parents[2], out(f.work, ['rev-parse', 'fork/main']), 'the second parent is fork/main');
  assert.equal(out(f.work, ['merge-base', '--is-ancestor', firstOwn, 'HEAD']), '', 'the first own commit is still in the history');
  assert.equal(out(f.work, ['rev-list', '--reverse', 'fork/main..HEAD']).split('\n').includes(firstOwn), true, 'a merge keeps the own commit hash (a rebase rewrites it)');
  const text = r.lines.join('\n');
  assert.match(text, new RegExp(`v710-check\\.mjs --go ${old} --new ${now}`));
  assert.equal(out(f.work, ['ls-remote', 'fork', 'refs/heads/card/x']), '', 'nothing is pushed');
});

test('MB2: a dirty tree is refused and nothing merges', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  put(f.work, 'own.txt', 'changed\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /not clean|uncommitted/i);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
});

test('MB3: a detached head is refused', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  run(f.work, ['checkout', '-q', '--detach']);
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /detached|no branch/i);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
});

test('MB4: 0 commits behind: ok, "nothing to merge", the head stays and the PR check is not asked', () => {
  const f = fixture();
  const old = out(f.work, ['rev-parse', 'HEAD']);
  let asked = 0;
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: () => { asked += 1; return { open: true }; } });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /nothing to merge/i);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
  assert.equal(asked, 0);
});

test('MB5: a conflict aborts the merge, names the files and leaves the head and the tree as they were', () => {
  const f = fixture();
  f.pushMain('own.txt', 'from main\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /own\.txt/);
  assert.match(r.lines.join('\n'), /conflict/i);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
  assert.equal(existsSync(path.join(f.work, '.git', 'MERGE_HEAD')), false, 'the merge is aborted');
  assert.equal(out(f.work, ['status', '--porcelain']), '', 'the tree is clean again');
  assert.equal(readFileSync(path.join(f.work, 'own.txt'), 'utf8'), 'own\n');
});

test('MB6: an open PR on the branch is refused (a merge voids its pick and stamp), and so is a PR check that fails', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const open = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: () => ({ open: true, number: 9 }) });
  assert.equal(open.ok, false);
  assert.match(open.lines.join('\n'), /PR 9|pull request 9|#9/);
  const broken = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: () => { throw new Error('gh: no server'); } });
  assert.equal(broken.ok, false, 'a PR check that cannot answer fails closed');
  assert.match(broken.lines.join('\n'), /gh: no server/);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
});

test('MB7: a branch with no own commit fast-forwards to fork/main', () => {
  const f = fixture({ ownCommit: false });
  f.pushMain('m1.txt', 'm1\n');
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), out(f.work, ['rev-parse', 'fork/main']));
});

test('MB8: the base branch itself is refused (the mode is for a card branch)', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  run(f.work, ['checkout', '-q', 'main']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /base|main/i);
});

test('MB9: the CLI mode needs no --body, a dirty tree exits 1 with no merge, and --help names the flag', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  put(f.work, 'own.txt', 'changed\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const cli = spawnSync(process.execPath, [PRE_PR, '--merge-base'], { cwd: f.work, encoding: 'utf8', env: GIT_ENV, windowsHide: true });
  assert.equal(cli.status, 1, `${cli.stdout}\n${cli.stderr}`);
  assert.match(`${cli.stdout}${cli.stderr}`, /not clean|uncommitted/i);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
  const help = spawnSync(process.execPath, [PRE_PR, '--help'], { encoding: 'utf8', env: GIT_ENV, windowsHide: true });
  assert.match(help.stdout, /--merge-base/);
});

test('MB10: a gate FAIL with no "not ok" line names the last test file in the output', () => {
  const output = ['# tests 1574', '# pass 1573', '# fail 1', '    at TestContext.<anonymous> (file:///C:/repo/scripts/github/foo-bar.test.mjs:12:5)'].join('\n');
  const notes = failNotes(output, 'C:/repo');
  assert.equal(notes[0], 'no failing test line found');
  assert.ok(notes.some((n) => /foo-bar\.test\.mjs/.test(n) && /last test file/i.test(n)), notes.join('\n'));
  const named = failNotes('not ok 1 - a real one\n  ---\n  location: \'C:\\\\repo\\\\x.test.mjs:3:1\'\n', 'C:/repo');
  assert.ok(!named.some((n) => /last test file/i.test(n)), 'a named failure adds no file hint');
});

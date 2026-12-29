// Card pre-pr-merge-main: `pre-pr.mjs --merge-base` merges fork/<base> into the branch by itself, as its own mode (no gates, no run lock, no CLI,
// no push). Rows MB1 to MB9 use real git in temp repos; the PR check is a seam. Row MB10 is the file-name line of a gate FAIL with no "not ok" line.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeBase, defaultOpenPr } from './lib/merge-base.mjs';
import { failNotes } from './pre-pr.mjs';

const PRE_PR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pre-pr.mjs');
const TEMP_DIRS = [];
// An empty global config file: on Windows os.devNull is a device path that git rejects.
const CONFIG_DIR = mkdtempSync(path.join(os.tmpdir(), 'mb-cfg-'));
TEMP_DIRS.push(CONFIG_DIR);
const EMPTY_CONFIG = path.join(CONFIG_DIR, 'gitconfig');
writeFileSync(EMPTY_CONFIG, '');
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: EMPTY_CONFIG, GIT_CONFIG_NOSYSTEM: '1' };
after(() => { for (const d of TEMP_DIRS) { try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a read-only git object on Windows: the OS temp cleaner takes it */ } } });

const run = (cwd, args) => spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', env: GIT_ENV, windowsHide: true });
const out = (cwd, args) => run(cwd, args).stdout.trim();
const gitIn = (cwd) => (args) => run(cwd, args);
const put = (cwd, name, text) => writeFileSync(path.join(cwd, name), text);
const commit = (cwd, name, text, msg) => { put(cwd, name, text); run(cwd, ['add', name]); run(cwd, ['commit', '-q', '-m', msg]); };

/** A bare "fork" with main, a clone `work` on card/x with one own commit, and a second clone `other` that pushes new main commits. */
function fixture({ ownCommit = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mb-'));
  TEMP_DIRS.push(dir);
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
  assert.equal(run(f.work, ['merge-base', '--is-ancestor', firstOwn, 'HEAD']).status, 0, 'the first own commit is still in the history');
  assert.equal(out(f.work, ['rev-list', '--reverse', 'fork/main..HEAD']).split('\n').includes(firstOwn), true, 'a merge keeps the own commit hash (a rebase rewrites it)');
  const text = r.lines.join('\n');
  assert.match(text, new RegExp(`v710-check\\.mjs --go ${old} --new ${now} --files "own\\.txt"`), 'the files list is quoted: an unquoted comma list is an array in PowerShell');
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
  assert.match(r.lines.join('\n'), /is the base branch/);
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

// Card faster-test-runs: the error text of the 4th failed row was lost when the gate log was cut in the middle.
test('MB24: the notes hold the error text of each failed row that they name, and stay bounded', () => {
  const tap = (n, text) => Array.from({ length: n }, (_, i) => `not ok ${i + 1} - row ${i + 1}\n  ---\n  error: 'boom ${i + 1} ${text}'\n  ...`).join('\n');
  const five = failNotes(tap(5, ''), 'C:/repo').filter((l) => l.startsWith('error: '));
  assert.deepEqual(five.map((l) => /boom (\d+)/.exec(l)?.[1]), ['1', '2', '3', '4', '5'], five.join('\n'));
  const many = failNotes(tap(40, 'x'.repeat(2000)), 'C:/repo').filter((l) => l.startsWith('error: '));
  assert.equal(many.length, 10, 'one for each named row');
  assert.ok(many.join('').length <= 5000, String(many.join('').length));
});

test('MB11: defaultOpenPr reads the owner and repo from https, scp and ssh:// urls, encodes the branch in the query, and throws when gh or the url fails', () => {
  const remote = (url) => (args) => (args[0] === 'remote' ? { status: 0, stdout: `${url}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' });
  const seen = [];
  const gh = (answer) => (cmd, args) => { seen.push({ cmd, args }); return answer; };
  const none = { status: 0, stdout: '\n', stderr: '' };
  for (const url of ['https://github.com/Rev4nchist/Repo.git', 'git@github.com:Rev4nchist/Repo.git', 'ssh://git@github.com:22/Rev4nchist/Repo.git', 'https://github.com/Rev4nchist/Repo']) {
    seen.length = 0;
    assert.deepEqual(defaultOpenPr({ git: remote(url), fork: 'fork', branch: 'card/a+b&c#d%e', run: gh({ status: 0, stdout: '42\n', stderr: '' }) }), { open: true, number: 42 }, url);
    const endpoint = seen[0].args[1];
    assert.match(endpoint, /^repos\/Rev4nchist\/Repo\/pulls\?/, url);
    const q = new URLSearchParams(endpoint.split('?')[1]);
    assert.equal(q.get('head'), 'Rev4nchist:card/a+b&c#d%e', `the branch is one encoded value: ${endpoint}`);
    assert.equal(q.get('state'), 'open');
  }
  assert.deepEqual(defaultOpenPr({ git: remote('git@github.com:o/r.git'), fork: 'fork', branch: 'b', run: gh(none) }), { open: false });
  assert.throws(() => defaultOpenPr({ git: remote('git@github.com:o/r.git'), fork: 'fork', branch: 'b', run: gh({ status: 1, stdout: '', stderr: 'gh: not logged in' }) }), /not logged in/);
  assert.throws(() => defaultOpenPr({ git: remote('git@my-alias:o/r.git'), fork: 'fork', branch: 'b', run: gh(none) }), /cannot read the GitHub owner/);
});

test('MB12: a fetch that is not ok refuses before any merge (a stale ref could merge the wrong commit)', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  for (const state of ['failed', 'no-remote']) {
    const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR, fetch: () => ({ state, detail: 'timed out after 30 s' }) });
    assert.equal(r.ok, false, state);
    assert.match(r.lines.join('\n'), /timed out after 30 s/);
    assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
  }
  const ok = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR, fetch: ({ base }) => { run(f.work, ['fetch', '-q', 'fork', `+refs/heads/${base}:refs/remotes/fork/${base}`]); return { state: 'ok', detail: 'fetched' }; } });
  assert.equal(ok.ok, true, ok.lines.join('\n'));
});

test('MB13: a base that is not a plain branch name is refused before the first git call', () => {
  for (const base of ['-p', '--upload-pack=x', '+main:main', 'a b', 'main..other', 'main;x', '']) {
    const calls = [];
    const r = mergeBase({ git: (args) => { calls.push(args); return { status: 0, stdout: 'x', stderr: '' }; }, base, fork: 'fork', openPr: NO_PR });
    assert.equal(r.ok, false, JSON.stringify(base));
    assert.match(r.lines.join('\n'), /not a plain branch name/);
    assert.equal(calls.length, 0, `no git call for ${JSON.stringify(base)}`);
  }
});

test('MB14: an earlier merge in progress is refused and left alone (no abort that could discard work)', () => {
  const f = fixture();
  f.pushMain('own.txt', 'from main\n');
  run(f.work, ['fetch', '-q', 'fork']);
  assert.notEqual(run(f.work, ['merge', '--no-edit', 'fork/main']).status, 0, 'the setup merge conflicts');
  assert.equal(existsSync(path.join(f.work, '.git', 'MERGE_HEAD')), true);
  const before = readFileSync(path.join(f.work, 'own.txt'), 'utf8');
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false);
  assert.match(r.lines.join('\n'), /merge is already in progress/);
  assert.equal(existsSync(path.join(f.work, '.git', 'MERGE_HEAD')), true, 'the earlier merge is not aborted');
  assert.equal(readFileSync(path.join(f.work, 'own.txt'), 'utf8'), before);
});

test('MB15: a merge that fails before it starts does not say it aborted one', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  run(f.work, ['config', 'merge.ff', 'only']);
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false);
  const text = r.lines.join('\n');
  assert.match(text, /did not start/);
  assert.doesNotMatch(text, /is aborted/);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
});

test('MB16: the last test file of a no-name gate FAIL is a repo path for a POSIX file url and a Windows drive path, and a long token is cheap', () => {
  const posix = failNotes('# fail 1\n    at file:///repo/scripts/foo.test.mjs:12:5', '/repo');
  assert.ok(posix.includes('last test file named in the output: scripts/foo.test.mjs'), posix.join('\n'));
  const spaced = failNotes('at file:///repo/a%20b/x.test.mjs:3:1', '/repo');
  assert.ok(spaced.includes('last test file named in the output: a b/x.test.mjs'), spaced.join('\n'));
  const win = failNotes('at C:\\repo\\scripts\\w.test.mjs:3:1', 'C:/repo');
  assert.ok(win.some((n) => /last test file named in the output: .*w\.test\.mjs$/.test(n)), win.join('\n'));
  const t0 = Date.now();
  failNotes(`${'a'.repeat(30000)}\n# fail 1`, '/repo');
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
});

test('MB17: a local branch named fork/main does not win over the remote-tracking ref (CodeRabbit PR 920, merge-base.mjs:60)', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  run(f.work, ['branch', 'fork/main', 'HEAD']); // refs/heads/fork/main at the card head: the bare name fork/main now means this branch
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.doesNotMatch(r.lines.join('\n'), /nothing to merge/);
  assert.notEqual(out(f.work, ['rev-parse', 'HEAD']), old, 'the fetched main was merged');
  const parents = out(f.work, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ');
  assert.equal(parents[2], out(f.work, ['rev-parse', 'refs/remotes/fork/main']), 'the second parent is the remote-tracking ref');
});

test('MB18: a branch mergeOptions of --no-commit cannot leave a pending merge that reports success (CodeRabbit PR 920, merge-base.mjs:71)', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  run(f.work, ['config', 'branch.card/x.mergeOptions', '--no-commit']);
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, true, r.lines.join('\n'));
  assert.equal(existsSync(path.join(f.work, '.git', 'MERGE_HEAD')), false, 'no pending merge');
  const now = out(f.work, ['rev-parse', 'HEAD']);
  assert.notEqual(now, old, 'the head moved');
  assert.equal(out(f.work, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ').length, 3, 'a merge commit was made');
  assert.match(r.lines.join('\n'), new RegExp(`--new ${now}`));
});

test('MB19: a merge that exits 0 but made no commit is refused, not reported as a success', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const real = gitIn(f.work);
  const r = mergeBase({ git: (args) => (args[0] === 'merge' && args[1] !== '--abort' ? { status: 0, stdout: '', stderr: '' } : real(args)), base: 'main', fork: 'fork', openPr: NO_PR });
  assert.equal(r.ok, false, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /made no merge commit/);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
});

test('MB20: a checkout that switches branch during the PR check is refused, and nothing merges into the other branch (CodeRabbit PR 920, merge-base.mjs:71)', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  const mainBefore = out(f.work, ['rev-parse', 'main']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: () => { run(f.work, ['checkout', '-q', 'main']); return { open: false }; } });
  assert.equal(r.ok, false, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /changed while it ran/);
  assert.equal(out(f.work, ['rev-parse', 'main']), mainBefore, 'main is untouched');
});

test('MB21: a malformed percent sign in a file url does not break the failure note (CodeRabbit PR 920, pre-pr.mjs:1220)', () => {
  for (const bad of ['file:///repo/a%zz/x.test.mjs:1:1', 'file:///repo/%E0%A4%A/x.test.mjs:2:2']) {
    let notes;
    assert.doesNotThrow(() => { notes = failNotes(`# fail 1\n    at ${bad}`, '/repo'); }, bad);
    assert.ok(notes.some((n) => /last test file named in the output: .*x\.test\.mjs$/.test(n)), notes.join('\n'));
  }
});

test('MB22: --base=<name> reads like --base <name>; a --base with no name is a usage error', () => {
  const f = fixture();
  f.pushMain('m1.txt', 'm1\n');
  const old = out(f.work, ['rev-parse', 'HEAD']);
  for (const argv of [['--merge-base', '--base=zzz'], ['--merge-base', '--base', 'zzz']]) {
    const cli = spawnSync(process.execPath, [PRE_PR, ...argv], { cwd: f.work, encoding: 'utf8', env: GIT_ENV, windowsHide: true });
    assert.equal(cli.status, 1, `${argv.join(' ')}: ${cli.stdout}\n${cli.stderr}`);
    assert.match(`${cli.stdout}${cli.stderr}`, /fork\/zzz/, `${argv.join(' ')}: the named base is the one it tried`);
    assert.equal(out(f.work, ['rev-parse', 'HEAD']), old, 'nothing merged');
  }
  const bare = spawnSync(process.execPath, [PRE_PR, '--merge-base', '--base'], { cwd: f.work, encoding: 'utf8', env: GIT_ENV, windowsHide: true });
  assert.equal(bare.status, 2, `${bare.stdout}\n${bare.stderr}`);
  assert.equal(out(f.work, ['rev-parse', 'HEAD']), old);
});

test('MB23: a checkout that switches branch during the fetch is refused before the "nothing to merge" return (CodeRabbit CLI minor, merge-base.mjs:67)', () => {
  const f = fixture(); // no new main commit: after the switch to main, 0 commits are behind, which used to read as "nothing to merge" for card/x
  const old = out(f.work, ['rev-parse', 'HEAD']);
  const r = mergeBase({ git: gitIn(f.work), base: 'main', fork: 'fork', openPr: NO_PR, fetch: ({ base }) => { run(f.work, ['fetch', '-q', 'fork', `+refs/heads/${base}:refs/remotes/fork/${base}`]); run(f.work, ['checkout', '-q', 'main']); return { state: 'ok', detail: 'fetched' }; } });
  assert.equal(r.ok, false, r.lines.join('\n'));
  assert.match(r.lines.join('\n'), /changed while it ran/);
  assert.doesNotMatch(r.lines.join('\n'), /nothing to merge/);
  assert.notEqual(out(f.work, ['rev-parse', 'HEAD']), old, 'the setup did switch the checkout');
});

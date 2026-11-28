// Card prflow-merge-head-review: verifyMergeTail, the local-git half of the merge-tail carry. Real git, real temp repositories, no network.
// Seat rulings 2026-11-28 14:05, 14:08, 14:09 and 14:11. Run: node --test scripts/github/review-status-merge-tail.test.mjs
//
// How it can fail, one row each:
//   G1  a merge of main that git makes by itself carries (main changed a line NEXT to a branch line: the PR 649 shape)
//   G2  a merge edited by hand (a branch line moved or rewritten) carries
//   G3  a conflict in the merge carries (merge-tree exit 1)
//   G4  a second parent that is not on the base tip carries
//   G5  a chain whose parent 1 does not reach the reviewed commit carries
//   G6  a single-parent commit after the reviewed commit carries (row d)
//   G7  a hand-resolved merge never carries (G7a: a hand edit outside the PR files; G7b: the reviewed version of a PR file kept). Path (a) is dropped (seat 14:18)
//   G8  an old git carries
//   G9  a commit missing from the clone carries, or the fetch is not tried, or a failed fetch gives another reason
//   G10 a fetch that works lets the carry go on; the fetch names refs (the PR head ref and the base branch) and writes no local branch
//   G11 the ancestor test of each merge reads a different base tip (row k): the one tip given is used for all
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as RS from './review-status.mjs';

// Built, never spread from process.env: a GIT_DIR or GIT_CONFIG_* of the caller must not reach a fixture command (G21).
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SystemRoot|TEMP|TMP)$/i.test(k))), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'mt-'));
  const g = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV });
    if (r.status !== 0 && !String(args[0]).startsWith('merge')) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
  };
  const put = (file, text) => writeFileSync(path.join(dir, file), text);
  const lines = (n) => Array.from({ length: n }, (_, k) => `line ${k + 1}`).join('\n') + '\n';
  g('init', '-q', '-b', 'main');
  g('config', 'core.autocrlf', 'false');
  put('list.txt', lines(40));
  put('other.txt', 'x\n');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  const run = (args, opts = {}) => { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: GIT_ENV, timeout: opts.timeout }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
  return { dir, g, put, lines, run, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const sha = (r, rev) => r.g('rev-parse', rev).stdout;
/** The compare of R...H as GitHub lists it: every commit R..H with its parents (main's commits too). */
function compareOf(r, R, H) {
  const rows = r.g('rev-list', '--parents', '--reverse', `${R}..${H}`).stdout.split('\n').filter(Boolean).map((l) => l.split(' '));
  return { status: 'ahead', base_commit: { sha: R }, total_commits: rows.length, files: [], commits: rows.map(([s, ...p]) => ({ sha: s, parents: p.map((x) => ({ sha: x })) })) };
}
/** The PR's own commits: reachable from H and not from the base tip (what pulls/N/commits lists). */
const prCommitsOf = (r, H, baseTip) => r.g('rev-list', H, '--not', baseTip).stdout.split('\n').filter(Boolean).map((s) => ({ sha: s }));
function setup(r, { main = 'next', mergeMessage = 'merge main' } = {}) {
  r.g('checkout', '-q', '-b', 'feature');
  r.put('list.txt', r.lines(40).replace('line 20\n', 'line 20\nBRANCH LINE\n'));
  r.g('commit', '-q', '-am', 'branch change');
  const R = sha(r, 'HEAD');
  r.g('checkout', '-q', 'main');
  if (main === 'next') r.put('list.txt', r.lines(40).replace('line 18\n', 'line 18 CHANGED BY MAIN\n').replace('line 22\n', 'line 22 CHANGED BY MAIN\n')); // one unchanged line between each change and the branch line: git merges it alone
  if (main === 'same') r.put('list.txt', r.lines(40).replace('line 20\n', 'line 20 CHANGED BY MAIN\n'));
  if (main !== 'none') r.g('commit', '-q', '-am', 'main change');
  const baseTip = sha(r, 'HEAD');
  r.g('checkout', '-q', 'feature');
  return { R, baseTip };
}
const verify = (r, { R, baseTip, H, over = {} }) => RS.verifyMergeTail({
  run: r.run, reviewed: R, head: H, compare: compareOf(r, R, H), prCommits: prCommitsOf(r, H, baseTip), baseTip, prNumber: 649, baseRef: 'main', remote: 'fork', ...over,
});

test('G1: a merge of main that git makes by itself carries, though main changed lines next to the branch line (the PR 649 shape)', () => {
  const r = repo();
  try {
    const t = setup(r);
    assert.equal(r.g('merge', '-q', '--no-edit', 'main').status, 0);
    const H = sha(r, 'HEAD');
    const out = verify(r, { ...t, H });
    assert.deepEqual(out.reasons, []);
  } finally { r.done(); }
});

test('G2: a merge edited by hand (the branch line moved to another place) does not carry', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-commit', '--no-edit', 'main');
    const moved = readFileSync(path.join(r.dir, 'list.txt'), 'utf8').replace('BRANCH LINE\n', '').replace('line 35\n', 'line 35\nBRANCH LINE\n');
    r.put('list.txt', moved);
    r.g('commit', '-q', '-am', 'merge main (hand edit)');
    const out = verify(r, { ...t, H: sha(r, 'HEAD') });
    assert.ok(out.reasons.length > 0, 'a moved branch line must not carry');
    assert.match(out.reasons.join(' '), /not the automatic merge/);
  } finally { r.done(); }
});

test('G3: a merge with a conflict (main changed the branch line itself) does not carry', () => {
  const r = repo();
  try {
    const t = setup(r, { main: 'same' });
    // The branch line sits after line 20; main changed line 20: git merges these without a conflict. Make a real conflict on line 21.
    r.g('checkout', '-q', 'main'); r.g('checkout', '-q', 'feature');
    r.g('merge', '-q', '--no-commit', '--no-edit', 'main');
    r.put('list.txt', readFileSync(path.join(r.dir, 'list.txt'), 'utf8').replace('line 21\n', 'line 21 BY HAND\n'));
    r.g('commit', '-q', '-am', 'merge main (hand resolved)');
    const out = verify(r, { ...t, H: sha(r, 'HEAD') });
    assert.ok(out.reasons.length > 0);
  } finally { r.done(); }
});

test('G4: a second parent that is not on the base tip does not carry', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('checkout', '-q', '-b', 'side', 'main~1'); r.put('other.txt', 'side\n'); r.g('commit', '-q', '-am', 'side work');
    r.g('checkout', '-q', 'feature');
    r.g('merge', '-q', '--no-edit', 'side');
    const out = verify(r, { ...t, H: sha(r, 'HEAD') });
    // The side commit is a PR commit of its own (GitHub lists it) and has one parent, so row d may stop it first; the base-tip test stops it too.
    assert.match(out.reasons.join(' '), /not a merge|not on the base tip/);
    // With the side commit left out of the PR list (a branch that main also holds), the base-tip test itself says it.
    const only = verify(r, { ...t, H: sha(r, 'HEAD'), over: { prCommits: prCommitsOf(r, sha(r, 'HEAD'), sha(r, 'side')).filter((c) => c.sha !== sha(r, 'side')) } });
    assert.match(only.reasons.join(' '), /not on the base tip/);
  } finally { r.done(); }
});

test('G5: a chain whose parent 1 does not reach the reviewed commit does not carry', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    const H = sha(r, 'HEAD');
    const cmp = compareOf(r, t.R, H);
    cmp.commits[cmp.commits.length - 1].parents[0] = { sha: 'c'.repeat(40) };
    const out = RS.verifyMergeTail({ run: r.run, reviewed: t.R, head: H, compare: cmp, prCommits: prCommitsOf(r, H, t.baseTip), baseTip: t.baseTip, prNumber: 649, baseRef: 'main', remote: 'fork' });
    assert.match(out.reasons.join(' '), /chain/);
  } finally { r.done(); }
});

test('G6: a single-parent commit after the reviewed commit does not carry, even when the net trees match (row d)', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.put('other.txt', 'y\n'); r.g('commit', '-q', '-am', 'a real fix'); r.put('other.txt', 'x\n'); r.g('commit', '-q', '-am', 'undo it');
    r.g('merge', '-q', '--no-edit', 'main');
    const out = verify(r, { ...t, H: sha(r, 'HEAD') });
    assert.match(out.reasons.join(' '), /not a merge/);
  } finally { r.done(); }
});

test('G7a: a hand edit of a file the PR does not touch makes that file a PR file at H: the file sets differ and it does not carry', () => {
  const r = repo();
  try {
    const t = setup(r, { main: 'none' });
    r.g('checkout', '-q', 'main'); r.put('other.txt', 'main change\n'); r.g('commit', '-q', '-am', 'main other');
    const baseTip = sha(r, 'HEAD');
    r.g('checkout', '-q', 'feature');
    r.g('merge', '-q', '--no-commit', '--no-edit', 'main');
    r.put('other.txt', 'main change, edited by hand\n');
    r.g('commit', '-q', '-am', 'merge main (hand edit of a file that is not the PR\'s)');
    const out = verify(r, { R: t.R, baseTip, H: sha(r, 'HEAD') });
    assert.ok(out.reasons.length > 0);
    assert.match(out.reasons.join(' '), /not the automatic merge/);
  } finally { r.done(); }
});

test('G7b: a hand-resolved merge does not carry, even when it keeps the reviewed version of every PR file (seat ruling 14:18: path (a) is dropped, main\'s change in that file would be lost unseen)', () => {
  const r = repo();
  try {
    const t = setup(r, { main: 'none' });
    r.g('checkout', '-q', 'main');
    r.put('list.txt', r.lines(40).replace('line 5\n', 'line 5 CHANGED BY MAIN\n')); r.g('commit', '-q', '-am', 'main changes the PR file far away');
    const baseTip = sha(r, 'HEAD');
    r.g('checkout', '-q', 'feature');
    r.g('merge', '-q', '--no-commit', '--no-edit', 'main');
    r.g('checkout', t.R, '--', 'list.txt');
    r.g('commit', '-q', '-am', 'merge main (the reviewed version of the PR file kept)');
    const out = verify(r, { R: t.R, baseTip, H: sha(r, 'HEAD') });
    assert.ok(out.reasons.length > 0, 'the PR files are blob-equal at R and H, but only the automatic merge carries');
    assert.match(out.reasons.join(' '), /not the automatic merge/);
  } finally { r.done(); }
});

test('G8: a git older than 2.38 does not carry (merge-tree --write-tree is missing)', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    const old = (args, o) => (args[0] === '--version' ? { status: 0, stdout: 'git version 2.30.1\n', stderr: '' } : r.run(args, o));
    const out = verify(r, { ...t, H: sha(r, 'HEAD'), over: { run: old } });
    assert.match(out.reasons.join(' '), /git is older than 2\.38/);
  } finally { r.done(); }
});

test('G9: a commit missing from the clone, with a fetch that fails, gives no carry and the reason "a commit is not in the local clone"', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    const calls = [];
    const missing = (args, o) => {
      calls.push(args.join(' '));
      if (args[0] === 'cat-file') return { status: 128, stdout: '', stderr: 'fatal: Not a valid object name' };
      if (args[0] === 'fetch') return { status: 1, stdout: '', stderr: 'fatal: could not read from remote' };
      return r.run(args, o);
    };
    const out = verify(r, { ...t, H: sha(r, 'HEAD'), over: { run: missing } });
    assert.match(out.reasons.join(' '), /a commit is not in the local clone/);
    assert.equal(calls.filter((c) => c.startsWith('fetch')).length, 1, 'one fetch only');
  } finally { r.done(); }
});

test('G10: the fetch names refs (the PR head ref and the base branch), writes no branch and no FETCH_HEAD, has a 20 s limit; a fetch that works lets the carry go on', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    const seen = { fetch: null, timeout: null }; let fetched = false;
    const run = (args, o) => {
      if (args[0] === 'cat-file' && !fetched) return { status: 128, stdout: '', stderr: 'missing' };
      if (args[0] === 'fetch') { seen.fetch = args; seen.timeout = o?.timeout; fetched = true; return { status: 0, stdout: '', stderr: '' }; }
      return r.run(args, o);
    };
    const out = verify(r, { ...t, H: sha(r, 'HEAD'), over: { run } });
    assert.deepEqual(out.reasons, []);
    assert.deepEqual(seen.fetch, ['fetch', '--no-tags', '--quiet', '--no-write-fetch-head', 'fork', 'refs/pull/649/head', 'refs/heads/main']);
    assert.equal(seen.timeout, 20000);
  } finally { r.done(); }
});

test('G11: the ancestor test of every merge uses the ONE base tip given (row k): two merges, one tip, no new read', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    r.g('checkout', '-q', 'main'); r.put('other.txt', 'main two\n'); r.g('commit', '-q', '-am', 'main two');
    const baseTip = sha(r, 'HEAD');
    r.g('checkout', '-q', 'feature');
    assert.equal(r.g('merge', '-q', '--no-edit', 'main').status, 0);
    const asked = [];
    const run = (args, o) => { if (args[0] === 'merge-base') asked.push(args); return r.run(args, o); };
    const out = verify(r, { R: t.R, baseTip, H: sha(r, 'HEAD'), over: { run } });
    assert.deepEqual(out.reasons, []);
    assert.equal(asked.length, 2, 'one ancestor test for each of the two merges');
    for (const a of asked) assert.equal(a[a.length - 1], baseTip, 'the same base tip each time');
  } finally { r.done(); }
});

// ---- aegis pass (2026-11-28): git must read the clone's OBJECTS only ----
//   G12 a merge=union attribute makes a conflicted merge exit 0: the plain runner carries it, the isolated runner does not
//   G13 a replace graft that makes main an ancestor of R hides a `-s ours` merge: the plain runner carries it, the isolated runner does not
//   G14 remoteOfRepo takes only a (fetch) url on github.com that names this repo
function unionSetup(r) {
  r.g('checkout', '-q', '-b', 'feature');
  r.put('.gitattributes', 'list.txt merge=union\n');
  r.put('list.txt', r.lines(40).replace('line 20\n', 'PR LINE 20\n'));
  r.g('add', '-A'); r.g('commit', '-q', '-m', 'branch change with a union attribute');
  const R = sha(r, 'HEAD');
  r.g('checkout', '-q', 'main');
  r.put('list.txt', r.lines(40).replace('line 20\n', 'MAIN LINE 20\n')); r.g('commit', '-q', '-am', 'main changes the same line');
  const baseTip = sha(r, 'HEAD');
  r.g('checkout', '-q', 'feature');
  return { R, baseTip };
}

test('G12: a merge=union attribute turns a conflict into a clean merge; only the isolated runner refuses it', () => {
  const r = repo();
  let iso;
  try {
    const t = unionSetup(r);
    assert.equal(r.g('merge', '-q', '--no-edit', 'main').status, 0, 'union resolves the conflict');
    const H = sha(r, 'HEAD');
    assert.deepEqual(verify(r, { ...t, H }).reasons, [], 'precondition: the plain runner reads the attribute and carries (the hole)');
    iso = RS.isolatedGitRunner(r.run);
    const out = verify(r, { ...t, H, over: { run: iso } });
    assert.match(out.reasons.join(' '), /conflict|not the automatic merge/);
  } finally { iso?.close(); r.done(); }
});

test('G13: a replace graft hides a "-s ours" merge from the plain runner; the isolated runner reads the real history', () => {
  const r = repo();
  let iso;
  try {
    const t = setup(r);
    assert.equal(r.g('merge', '-q', '-s', 'ours', '--no-edit', 'main').status, 0);
    const H = sha(r, 'HEAD');
    assert.ok(verify(r, { ...t, H }).reasons.length > 0, 'before the graft the merge is refused');
    r.g('replace', '--graft', t.R, `${t.R}~1`, t.baseTip);
    assert.deepEqual(verify(r, { ...t, H }).reasons, [], 'precondition: the plain runner is fooled by the graft (the hole)');
    iso = RS.isolatedGitRunner(r.run);
    assert.ok(verify(r, { ...t, H, over: { run: iso } }).reasons.length > 0, 'the isolated runner ignores refs/replace');
  } finally { iso?.close(); r.done(); }
});

test('G14: remoteOfRepo takes only a (fetch) url on github.com that names this repo', () => {
  const lines = (text) => () => ({ status: 0, stdout: text, stderr: '' });
  const A = RS.remoteOfRepo;
  assert.equal(A(lines('fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (fetch)\nfork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n'), 'Rev4nchist', 'Continuous-Claude-v3'), 'fork');
  assert.equal(A(lines('origin\thttps://github.com/parcadei/Continuous-Claude-v3.git (fetch)\norigin\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n'), 'Rev4nchist', 'Continuous-Claude-v3'), '', 'a remote that fetches from another owner and pushes here');
  assert.equal(A(lines('x\thttps://evil.example/Rev4nchist/Continuous-Claude-v3.git (fetch)\n'), 'Rev4nchist', 'Continuous-Claude-v3'), '', 'another host');
  assert.equal(A(lines('x\thttps://github.com/Rev4nchist/Continuous-Claude-v3-fork.git (fetch)\n'), 'Rev4nchist', 'Continuous-Claude-v3'), '', 'a near-miss name');
  assert.equal(A(lines('s\tgit@github.com:Rev4nchist/Continuous-Claude-v3.git (fetch)\n'), 'Rev4nchist', 'Continuous-Claude-v3'), 's');
  assert.equal(A(() => ({ status: 1, stdout: '', stderr: '' }), 'a', 'b'), '');
});

// ---- PR 797 review round (critic 2026-11-28, seat ruling 16:11): git settings from OUTSIDE must not reach the checks ----
//   G15 GIT_CONFIG_PARAMETERS in the parent environment (a `git -c core.attributesFile=...` caller) turns a conflict into a clean merge
//   G16 XDG_CONFIG_HOME in the parent environment points at a user attributes file with merge=union (card prflow-merge-tail-xdg)
//   G17 a merge committed with its conflict markers does not carry (merge-tree exit 1 prints a tree, but it is no answer)
//   G18 the guards: a compare that does not start at R, a compare of 300 files, a chain commit that is not a PR commit
function conflictedPair(r) {
  r.g('checkout', '-q', '-b', 'feature');
  r.put('list.txt', r.lines(40).replace('line 20\n', 'PR LINE 20\n')); r.g('commit', '-q', '-am', 'branch change');
  const R = sha(r, 'HEAD');
  r.g('checkout', '-q', 'main');
  r.put('list.txt', r.lines(40).replace('line 20\n', 'MAIN LINE 20\n')); r.g('commit', '-q', '-am', 'main changes the same line');
  const baseTip = sha(r, 'HEAD');
  r.g('checkout', '-q', 'feature');
  return { R, baseTip };
}
/** A parent environment variable that makes git apply a merge=union attribute from OUTSIDE the repository. */
function unionFromOutside(envName, valueOf) {
  const r = repo();
  const outside = mkdtempSync(path.join(tmpdir(), 'mt-out-'));
  const was = process.env[envName];
  let iso;
  try {
    const attrs = path.join(outside, 'git', 'attributes');
    mkdirSync(path.dirname(attrs), { recursive: true });
    writeFileSync(attrs, 'list.txt merge=union\n');
    const fwd = attrs.split(path.sep).join('/');
    const value = valueOf(outside, fwd);
    const t = conflictedPair(r);
    assert.equal(r.g('-c', `core.attributesFile=${fwd}`, 'merge', '-q', '--no-edit', 'main').status, 0, 'union resolves the conflict');
    const H = sha(r, 'HEAD');
    const seen = spawnSync('git', ['merge-tree', '--write-tree', t.R, t.baseTip], { cwd: r.dir, encoding: 'utf8', env: { ...GIT_ENV, [envName]: value } });
    assert.equal(seen.status, 0, 'precondition: with this variable set, git merges the conflict away (the hole)');
    process.env[envName] = value;
    iso = RS.isolatedGitRunner(r.run);
    assert.match(verify(r, { ...t, H, over: { run: iso } }).reasons.join(' '), /conflict|not the automatic merge/, 'the isolated runner ignores the variable');
  } finally {
    if (was === undefined) delete process.env[envName]; else process.env[envName] = was;
    iso?.close(); rmSync(outside, { recursive: true, force: true }); r.done();
  }
}
test('G15: GIT_CONFIG_PARAMETERS in the parent environment does not reach the isolated runner', () => {
  unionFromOutside('GIT_CONFIG_PARAMETERS', (_, attrs) => `'core.attributesfile'='${attrs}'`);
});
test('G16: XDG_CONFIG_HOME in the parent environment (a user attributes file) does not reach the isolated runner', () => {
  unionFromOutside('XDG_CONFIG_HOME', (outside) => outside);
});

test('G17: a merge committed with its conflict markers does not carry (merge-tree exit 1)', () => {
  const r = repo();
  try {
    const t = conflictedPair(r);
    assert.equal(r.g('merge', '-q', '--no-edit', 'main').status, 1, 'precondition: a real conflict');
    r.g('add', '-A'); r.g('commit', '-q', '-m', 'merge main with its markers');
    assert.match(verify(r, { ...t, H: sha(r, 'HEAD') }).reasons.join(' '), /finds a conflict/);
  } finally { r.done(); }
});

test('G18: a compare that does not start at R, a compare of 300 files and a chain commit that is not a PR commit do not carry', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    const M1 = sha(r, 'HEAD');
    const cmp = compareOf(r, t.R, M1);
    assert.match(verify(r, { ...t, H: M1, over: { compare: { ...cmp, base_commit: { sha: 'c'.repeat(40) } } } }).reasons.join(' '), /does not start at the reviewed commit/);
    assert.match(verify(r, { ...t, H: M1, over: { compare: { ...cmp, files: Array.from({ length: 300 }, (_, k) => ({ filename: `f${k}.txt` })) } } }).reasons.join(' '), /300 files or more/);
    r.g('checkout', '-q', 'main'); r.put('other.txt', 'y\n'); r.g('commit', '-q', '-am', 'main again');
    const tip2 = sha(r, 'HEAD');
    r.g('checkout', '-q', 'feature'); r.g('merge', '-q', '--no-edit', 'main');
    const H = sha(r, 'HEAD');
    const own = prCommitsOf(r, H, tip2).filter((c) => c.sha !== M1);
    const out = RS.verifyMergeTail({ run: r.run, reviewed: t.R, head: H, compare: compareOf(r, t.R, H), prCommits: own, baseTip: tip2, prNumber: 649, baseRef: 'main', remote: 'fork' });
    assert.match(out.reasons.join(' '), /not a plain two-parent merge of the PR/);
  } finally { r.done(); }
});

// ---- PR 797, CLI run 2 (seat ruling 16:43): the last attribute source, a compare that was never sized, a caller GIT_DIR in the fixtures ----
//   G19 the isolated runner turns off system attributes (GIT_ATTR_NOSYSTEM=1: GIT_CONFIG_NOSYSTEM does not)
//   G20 a compare with no file list fails closed: the 300-file guard cannot be skipped by a missing list
//   G21 a GIT_DIR exported by the caller never reaches a fixture command of this file
test('G19: the isolated runner turns off system attributes', () => {
  const r = repo();
  let iso;
  try {
    iso = RS.isolatedGitRunner(r.run);
    const seen = iso(['-c', 'alias.seen=!echo "$GIT_ATTR_NOSYSTEM"', 'seen']);
    assert.equal(seen.stdout.trim(), '1', seen.stderr);
  } finally { iso?.close(); r.done(); }
});

test('G20: a compare with no file list does not carry (the 300-file guard needs a list to measure)', () => {
  const r = repo();
  try {
    const t = setup(r);
    r.g('merge', '-q', '--no-edit', 'main');
    const H = sha(r, 'HEAD');
    assert.deepEqual(verify(r, { ...t, H }).reasons, [], 'precondition: with a file list the merge carries');
    for (const files of [undefined, null, 'x']) {
      const out = verify(r, { ...t, H, over: { compare: { ...compareOf(r, t.R, H), files } } });
      assert.match(out.reasons.join(' '), /file list/, `files: ${String(files)}`);
    }
  } finally { r.done(); }
});

test('G21: a GIT_DIR exported by the caller does not reach a fixture command', () => {
  const decoy = mkdtempSync(path.join(tmpdir(), 'mt-decoy-'));
  try {
    assert.equal(spawnSync('git', ['init', '--bare', '-q', decoy], { encoding: 'utf8' }).status, 0);
    const child = spawnSync(process.execPath, ['--test', '--test-name-pattern=G1:', fileURLToPath(import.meta.url)], { encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), GIT_DIR: decoy } });
    const config = readFileSync(path.join(decoy, 'config'), 'utf8');
    assert.ok(!/autocrlf/.test(config), `the fixture wrote into the caller's GIT_DIR:\n${config}`);
    assert.equal(child.status, 0, child.stdout.slice(-600));
  } finally { rmSync(decoy, { recursive: true, force: true }); }
});

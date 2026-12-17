/**
 * Tests for land-combined-check.mjs (card land-combined-check, P0b).
 * Run: node --test scripts/github/land-combined-check.test.mjs
 *
 * Why the helper exists: two green PRs on disjoint files can break main once both are merged. The land step merges the PR
 * head into a throwaway worktree of the main tip, runs the fast checks there, and refuses when they fail. These tests use
 * real git (a temp repo with a bare remote `fork`) and a tiny check script, so the rename-and-call case of the card's DONE WHEN is real.
 *
 * Failure modes, one or more rows each:
 *   a PR that renames foo() while another PR (landed first) calls foo() merges green onto a broken main -> C1 (refused), C1b (CLI exit 1)
 *   a disjoint PR is refused, or the check costs a worktree for a PR that is already up to date           -> C2, C3
 *   warn mode refuses, or enforce mode only warns                                                           -> C4
 *   a textual conflict with main passes                                                                    -> C5
 *   "no check ran" counts as a pass                                                                        -> C6
 *   a hung check holds the land lock for ever, or leaves its worktree behind                               -> C7
 *   a docs-only PR is forced through the code checks (nothing would apply)                                 -> C8
 *   the check changes the repo, the PR head or any ref                                                     -> C9
 *   vitest is looked up inside the throwaway tree only, where no node_modules exists, so every PR that
 *   changes a hook test is refused in enforce mode (CLI run 1, major)                                      -> C10 (found in the shared store), C11 (not found: a loud error)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCombinedCheck, defaultChecks } from './land-combined-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'land-combined-check.mjs');
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args], { cwd, encoding: 'utf8' }).trim();

// A call to foo() is fine only while some file defines it.
const CHECK_JS = [
  "import { readdirSync, readFileSync } from 'node:fs';",
  "const files = readdirSync('.').filter((f) => f.endsWith('.js'));",
  'const text = files.map((f) => readFileSync(f, "utf8")).join("\\n");',
  'const calls = /(^|[^.\\w])foo\\(\\)/.test(text.replace(/function foo\\(\\)/g, ""));',
  'const defines = /function foo\\(\\)/.test(text);',
  'if (calls && !defines) { console.error("foo() is called but not defined"); process.exit(1); }',
].join('\n');

/** A repo on `main` with foo defined in a.js and a check script, pushed to a bare remote `fork`. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'land-combined-'));
  const repo = join(dir, 'repo');
  const remote = join(dir, 'fork.git');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.js'), 'function foo() { return 1; }\n');
  writeFileSync(join(repo, 'check.mjs'), `${CHECK_JS}\n`);
  mkdirSync(join(repo, 'docs'));
  writeFileSync(join(repo, 'docs', 'x.md'), 'notes\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git(repo, 'remote', 'add', 'fork', remote);
  git(repo, 'push', '-q', 'fork', 'main');
  return { dir, repo, remote };
}

/** Commit `files` on a new branch from `from`, push it to fork, return the head sha. Leaves the repo on main. */
function branch(repo, name, from, files, message = name) {
  git(repo, 'checkout', '-q', '-b', name, from);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  const sha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'push', '-q', 'fork', name);
  git(repo, 'checkout', '-q', 'main');
  return sha;
}

/** Land `files` on main directly (the PR that merged first). */
function landOnMain(repo, files, message = 'A landed') {
  for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  git(repo, 'push', '-q', 'fork', 'main');
}

/** The rename case of the card: A renames foo, B (cut from the old main) adds a call to foo. No textual conflict. */
function renameCase() {
  const r = makeRepo();
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, { 'c.js': 'foo();\n' });
  landOnMain(r.repo, { 'a.js': 'function bar() { return 1; }\n' });
  return { ...r, head };
}

const opts = (r, extra = {}) => ({ repoPath: r.repo, remote: 'fork', head: r.head, base: 'main', checkCmd: 'node check.mjs', mode: 'enforce', timeoutSec: 60, ...extra });
const tempTrees = (repo) => git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => /^worktree .*[\\/]_land-combined-/i.test(l));
const refs = (repo) => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)');

test('C1: a PR that is green alone is refused when main already renamed what it calls', () => {
  const r = renameCase();
  const out = runCombinedCheck(opts(r));
  assert.equal(out.ok, false, out.message);
  assert.equal(out.code, 1);
  assert.match(out.message, /refused/i);
  assert.match(out.message, /foo\(\) is called but not defined|check failed/i);
  assert.deepEqual(tempTrees(r.repo), [], 'the temp worktree is removed');
});

test('C1b: the command line gives exit 1 and a refusal line, and writes the log', () => {
  const r = renameCase();
  const log = join(r.dir, 'land-combined.log');
  const res = spawnSync(process.execPath, [SCRIPT, '--repo-path', r.repo, '--remote', 'fork', '--head', r.head, '--base', 'main', '--mode', 'enforce', '--check-cmd', 'node check.mjs', '--log', log], { encoding: 'utf8' });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /combined check: refused/i);
  assert.ok(existsSync(log), 'a log row is written');
});

test('C2: a PR on disjoint files passes with a PASS line', () => {
  const r = makeRepo();
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, { 'd.js': 'const d = 1;\n' });
  landOnMain(r.repo, { 'a.js': 'function foo() { return 2; }\n' });
  const out = runCombinedCheck(opts({ ...r, head }));
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /combined check: PASS/i);
  assert.ok(out.checksRun >= 1);
});

test('C3: a PR that is up to date with main runs no check and makes no worktree', () => {
  const r = makeRepo();
  const head = branch(r.repo, 'pr-b', 'main', { 'd.js': 'const d = 1;\n' });
  let made = 0;
  const out = runCombinedCheck(opts({ ...r, head }), { onWorktree: () => { made += 1; } });
  assert.equal(out.ok, true);
  assert.equal(out.skipped, true);
  assert.match(out.message, /up to date/i);
  assert.equal(made, 0);
});

test('C4: warn mode lets the broken combination through with a WARNING; enforce refuses the same input', () => {
  const r = renameCase();
  const warned = runCombinedCheck(opts(r, { mode: 'warn' }));
  assert.equal(warned.ok, true);
  assert.equal(warned.code, 0);
  assert.match(warned.message, /WARNING/);
  const enforced = runCombinedCheck(opts(r, { mode: 'enforce' }));
  assert.equal(enforced.ok, false);
});

test('C5: a textual conflict with main is refused and names the file', () => {
  const r = makeRepo();
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, { 'a.js': 'function foo() { return 3; }\n' });
  landOnMain(r.repo, { 'a.js': 'function foo() { return 2; }\n' });
  const out = runCombinedCheck(opts({ ...r, head }));
  assert.equal(out.ok, false);
  assert.match(out.message, /conflict/i);
  assert.match(out.message, /a\.js/);
  assert.deepEqual(tempTrees(r.repo), []);
});

test('C6: no check ran on a code change is a refusal, not a pass', () => {
  const r = makeRepo();
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, { 'scripts/tool.mjs': 'export const x = 1;\n' });
  landOnMain(r.repo, { 'a.js': 'function foo() { return 2; }\n' });
  const out = runCombinedCheck(opts({ ...r, head }, { checkCmd: '', checks: [] }));
  assert.equal(out.ok, false);
  assert.match(out.message, /checks_run 0|no check ran/i);
});

test('C7: a hung check is stopped at the time limit, refused, and its worktree is removed', () => {
  const r = renameCase();
  const start = Date.now();
  const out = runCombinedCheck(opts(r, { checkCmd: 'node -e "setTimeout(() => {}, 60000)"', timeoutSec: 2 }));
  assert.ok(Date.now() - start < 30000, 'it did not wait the full minute');
  assert.equal(out.ok, false);
  assert.match(out.message, /timed out/i);
  assert.deepEqual(tempTrees(r.repo), []);
});

test('C8: a docs-only PR has no code check to run: it passes with a "no code" line', () => {
  const r = makeRepo();
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, { 'docs/x.md': 'more notes\n' });
  landOnMain(r.repo, { 'a.js': 'function foo() { return 2; }\n' });
  const out = runCombinedCheck(opts({ ...r, head }, { checkCmd: '', checks: undefined }));
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /no code/i);
});

test('C9: the check moves no ref, leaves the working tree clean and leaves no temp folder', () => {
  const r = renameCase();
  const before = refs(r.repo);
  const head = git(r.repo, 'rev-parse', 'HEAD');
  runCombinedCheck(opts(r));
  assert.equal(refs(r.repo), before);
  assert.equal(git(r.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(git(r.repo, 'status', '--porcelain'), '');
  const leftovers = existsSync(join(r.repo, '.claude', 'worktrees')) ? readdirSync(join(r.repo, '.claude', 'worktrees')).filter((n) => /^_land-combined-/i.test(n)) : [];
  assert.deepEqual(leftovers, []);
});

/** A temp "repo" with .claude/worktrees/_land-combined-x (the throwaway tree) holding one hook test, as the real tree does. */
function hookTree(withStore) {
  const dir = mkdtempSync(join(tmpdir(), 'land-combined-vitest-'));
  const worktrees = join(dir, '.claude', 'worktrees');
  const tree = join(worktrees, '_land-combined-x');
  mkdirSync(join(tree, '.claude', 'hooks', 'src', '__tests__'), { recursive: true });
  writeFileSync(join(tree, '.claude', 'hooks', 'src', '__tests__', 'a.test.ts'), 'export {};\n');
  const vitest = join(worktrees, 'node_modules', 'vitest', 'vitest.mjs');
  if (withStore) { mkdirSync(dirname(vitest), { recursive: true }); writeFileSync(vitest, '// stub\n'); }
  return { tree, vitest };
}

test('C10: a hook test PR gets a vitest check that points at the shared store, not at a path inside the bare tree', () => {
  const { tree, vitest } = hookTree(true);
  const checks = defaultChecks(['.claude/hooks/src/__tests__/a.test.ts'], tree);
  const run = checks.find((c) => /vitest/.test(c.name));
  assert.ok(run, 'a vitest check is planned');
  assert.equal(run.argv[1], vitest);
  assert.ok(existsSync(run.argv[1]), 'the vitest file named by the check exists');
  assert.ok(run.argv.includes('src/__tests__/a.test.ts'));
});

test('C11: no vitest anywhere near the tree is a loud error, never a check that fails for a missing file', () => {
  const { tree } = hookTree(false);
  assert.throws(() => defaultChecks(['.claude/hooks/src/__tests__/a.test.ts'], tree), /vitest not found/);
});

// Card combined-check-all-surfaces, change B, slice 1. The log of 112 land checks held 2 rows that changed code no check covers (a non-test .mjs under scripts/).
// Under enforce each one is a refusal whose fix is a main join that voids the stamp. Every code surface gets a parse-only check or a named rule; no surface is a silent pass.
/** A throwaway tree folder holding the given files, as the real tree does. */
function treeWith(files) {
  const tree = join(mkdtempSync(join(tmpdir(), 'land-combined-surf-')), '.claude', 'worktrees', '_land-combined-x');
  for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(tree, file)), { recursive: true }); writeFileSync(join(tree, file), text); }
  return tree;
}
/** A PR cut from the old main that changes `files`, with main moved on after it. */
function behindWith(files) {
  const r = makeRepo();
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, files);
  landOnMain(r.repo, { 'a.js': 'function foo() { return 2; }\n' });
  return { ...r, head };
}
const defaults = (r) => opts(r, { checkCmd: '', checks: undefined });

test('C12: each changed non-test .mjs under scripts gets its own node --check (breaks if a script change is left with no check)', () => {
  const tree = treeWith({ 'scripts/tool.mjs': 'export const x = 1;\n', 'scripts/other.mjs': 'export const y = 2;\n' });
  const checks = defaultChecks(['scripts/tool.mjs', 'scripts/other.mjs'], tree);
  assert.equal(checks.length, 2);
  for (const c of checks) { assert.equal(c.argv[0], process.execPath); assert.equal(c.argv[1], '--check'); assert.equal(c.cwd, tree); }
  assert.deepEqual(checks.map((c) => c.argv[2]).sort(), ['scripts/other.mjs', 'scripts/tool.mjs']);
});

test('C13: a behind-main PR that only changes a valid non-test .mjs passes with one check run (was refused with checks_run 0)', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/tool.mjs': 'export const x = 1;\n' })));
  assert.equal(out.ok, true, out.message);
  assert.equal(out.checksRun, 1);
  assert.match(out.message, /PASS/);
});

test('C14: a non-test .mjs with a syntax error is refused and the line names the check and the file', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/tool.mjs': 'export const = ;\n' })));
  assert.equal(out.ok, false);
  assert.equal(out.code, 1);
  assert.match(out.message, /node --check scripts\/tool\.mjs/);
});

test('C15: .ps1, .sh, an extensionless .githooks file, .py and .json each get a parse-only check; doc files under scripts get none (breaks if a surface is left unchecked)', () => {
  const files = { 'scripts/a.ps1': 'Get-Date\n', 'scripts/b.sh': 'echo hi\n', '.githooks/pre-commit': '#!/bin/sh\nexit 0\n', 'scripts/c.py': 'x = 1\n', 'scripts/d.json': '{}\n', 'scripts/README.md': 'notes\n' };
  const tree = treeWith(files);
  const checks = defaultChecks(Object.keys(files), tree);
  const line = (c) => c.argv.join(' ');
  const find = (re) => checks.find((c) => re.test(line(c)));
  assert.ok(find(/ParseFile.*a\.ps1|a\.ps1.*ParseFile/s), 'a PowerShell parse check for a.ps1');
  assert.ok(find(/-n .*b\.sh/), 'bash -n for b.sh');
  assert.ok(find(/-n .*\.githooks\/pre-commit/), 'bash -n for the extensionless hook');
  assert.ok(find(/py_compile.*c\.py/), 'py_compile for c.py');
  assert.ok(find(/JSON\.parse.*d\.json|d\.json.*JSON\.parse/s), 'a JSON parse for d.json');
  assert.equal(checks.some((c) => /README/.test(line(c))), false, 'no check for a doc file');
});

test('C16: a PR that only changes a doc file under scripts passes as "no code" (breaks if a README under scripts needs a check)', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/README.md': 'notes\n' })));
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /no code/i);
});

test('C17: code with no known check is still a refusal, and the line names the file (a pass with nothing run is not a pass)', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/x.ts': 'export const x: number = 1;\n' })));
  assert.equal(out.ok, false);
  assert.match(out.message, /checks_run 0/);
  assert.match(out.message, /scripts\/x\.ts/);
});

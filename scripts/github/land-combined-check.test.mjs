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
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, chmodSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCombinedCheck, defaultChecks } from './land-combined-check.mjs';
import * as helper from './land-combined-check.mjs';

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

/** Tool lookup stub: every tool resolves to an absolute-looking path, so a planning row needs no real pwsh, bash, python or cmd. */
const STUB_WHICH = (name) => `/abs/${name}`;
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
  const checks = defaultChecks(['.claude/hooks/src/__tests__/a.test.ts'], tree, { which: STUB_WHICH });
  const run = checks.find((c) => /vitest/.test(c.name));
  assert.ok(run, 'a vitest check is planned');
  assert.equal(run.argv[1], vitest);
  assert.ok(existsSync(run.argv[1]), 'the vitest file named by the check exists');
  assert.ok(run.argv.includes('src/__tests__/a.test.ts'));
});

test('C11: no vitest anywhere near the tree is a loud error, never a check that fails for a missing file', () => {
  const { tree } = hookTree(false);
  assert.throws(() => defaultChecks(['.claude/hooks/src/__tests__/a.test.ts'], tree, { which: STUB_WHICH }), /vitest not found/);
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
  const checks = defaultChecks(Object.keys(files), tree, { which: STUB_WHICH, python: 'PY' });
  const line = (c) => c.argv.join(' ');
  const find = (re) => checks.find((c) => re.test(line(c)));
  assert.ok(checks.find((c) => /powershell parse scripts\/a\.ps1/.test(c.name) && /ParseFile/.test(line(c))), 'a PowerShell parse check for a.ps1');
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

// Slice 2: the opc surface. CI runs opc pytest against a baseline of known failures (scripts/ratchets/opc-pytest-baseline.json): only a failure that is
// NOT in the baseline fails. The land check runs the changed opc test files with CI's dead database urls and judges them the same way.
const junit = (cases) => `<?xml version="1.0"?><testsuites><testsuite>${cases.map((c) => `<testcase classname="${c.cls}" name="${c.name}">${c.kind === 'fail' ? '<failure message="x"/>' : c.kind === 'error' ? '<error message="x"/>' : c.kind === 'skip' ? '<skipped/>' : ''}</testcase>`).join('')}</testsuite></testsuites>`;
const BASE = { failing: [{ id: 'tests.test_old::test_known', reason: 'known' }] };

test('C18: the opc judge passes a failure that is in the baseline and refuses one that is not (breaks if a known failure blocks a land, or a new one passes)', () => {
  const known = junit([{ cls: 'tests.test_old', name: 'test_known', kind: 'fail' }, { cls: 'tests.test_new', name: 'test_ok' }]);
  assert.equal(helper.judgeOpcPytest(known, BASE).ok, true);
  const fresh = junit([{ cls: 'tests.test_new', name: 'test_breaks', kind: 'fail' }]);
  const r = helper.judgeOpcPytest(fresh, BASE);
  assert.equal(r.ok, false);
  assert.match(r.tail, /tests\.test_new::test_breaks/);
  assert.equal(helper.judgeOpcPytest(junit([{ cls: 'tests.test_new', name: 'test_err', kind: 'error' }]), BASE).ok, false, 'an error counts as a failure');
});

test('C19: the opc judge treats an empty report and an all-skipped report as not checked (breaks if a run that ran nothing passes)', () => {
  assert.equal(helper.judgeOpcPytest(junit([]), BASE).ok, false);
  const skipped = helper.judgeOpcPytest(junit([{ cls: 'tests.test_new', name: 'test_s', kind: 'skip' }]), BASE);
  assert.equal(skipped.ok, false, 'a report where every test skipped ran nothing');
  assert.match(skipped.tail, /no test ran|executed/i);
});

test('C20: a changed opc test file gets a pytest check with the dead database urls of CI and a junit report (breaks if a land check could reach a live database)', () => {
  const tree = treeWith({ 'opc/tests/test_x.py': 'def test_x():\n    pass\n' });
  const checks = defaultChecks(['opc/tests/test_x.py'], tree, { python: 'PY', baselineAt: () => '{"failing":[]}' });
  const run = checks.find((c) => /pytest/.test(c.name));
  assert.ok(run, 'a pytest check is planned');
  assert.equal(run.argv[0], 'PY');
  for (const w of ['-m', 'pytest', '-o', 'addopts=', 'tests/test_x.py']) assert.ok(run.argv.includes(w), `argv has ${w}`);
  assert.ok(run.argv.some((a) => a.startsWith('--junitxml=')), 'a junit report is written');
  assert.equal(run.cwd, join(tree, 'opc'));
  for (const k of ['OPC_POSTGRES_URL', 'CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'POSTGRES_URL', 'AGENTIC_OS_DATABASE_URL', 'AGENTICA_POSTGRES_URL']) assert.equal(run.env[k], 'postgresql://127.0.0.1:1/none', k);
  assert.equal(run.env.PGPORT, '1');
  assert.equal(run.env.PGHOST, '127.0.0.1');
});

test('C21: a changed opc .py that is not a test gets a py_compile only; opc config and lock files are not code (breaks if opc/pyproject.toml needs a check)', () => {
  const tree = treeWith({ 'opc/scripts/core/foo.py': 'x = 1\n', 'opc/pyproject.toml': '[project]\n', 'opc/uv.lock': 'v\n' });
  const checks = defaultChecks(['opc/scripts/core/foo.py', 'opc/pyproject.toml', 'opc/uv.lock'], tree, { python: 'PY', which: STUB_WHICH });
  assert.equal(checks.some((c) => /pytest/.test(c.name)), false);
  assert.ok(checks.some((c) => /py_compile opc\/scripts\/core\/foo\.py/.test(c.name)));
  assert.equal(checks.length, 1);
});

test('C22: a PR that only changes opc/pyproject.toml passes as no code (breaks if an opc config change is refused with checks_run 0)', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'opc/pyproject.toml': '[project]\nname = "x"\n' })));
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /no code/i);
});

test('C23: no python for opc anywhere is a loud error, never a check that fails for a missing file', () => {
  const tree = treeWith({ 'opc/tests/test_x.py': 'def test_x():\n    pass\n' });
  assert.throws(() => defaultChecks(['opc/tests/test_x.py'], tree, { python: null, repoRoot: join(tree, 'no-such-root'), baselineAt: () => '{"failing":[]}' }), /python for opc not found/);
});

/** A python with pytest, for the one row that really runs it. OPC_TEST_PYTHON wins; else the venv of this checkout or of the primary one. Null in CI, where the row skips. */
function realPytestPython() {
  const roots = [join(HERE, '..', '..'), join(HERE, '..', '..', '..', '..', '..')];
  const found = [process.env.OPC_TEST_PYTHON, ...roots.flatMap((r) => [join(r, 'opc', '.venv', 'Scripts', 'python.exe'), join(r, 'opc', '.venv', 'bin', 'python')])].filter(Boolean);
  return found.find((p) => existsSync(p) && spawnSync(p, ['-m', 'pytest', '--version'], { encoding: 'utf8' }).status === 0) ?? null;
}

// Slice 3: apps/agentic-os. It has no vitest; its tests are Playwright specs that need a browser-free node_modules the temp tree lacks. Seat ruling 12-17 (option 2):
// tsc only, with a temp tsconfig that maps bare packages to the PRIMARY checkout's node_modules (types folder first), and no junction into the throwaway tree.
// The Playwright pure specs are a later-list item.
/** The primary checkout: the folder that holds the common .git dir. On main that is this checkout; in a worktree it is the checkout the worktree hangs off. */
const PRIMARY = (() => { try { return dirname(resolve(HERE, git(HERE, 'rev-parse', '--git-common-dir'))); } catch { return join(HERE, '..', '..'); } })();
/** A stand-in primary checkout holding apps/agentic-os/node_modules/typescript/bin/tsc, so the planning rows need no real install. */
function fakePrimary(withTsc) {
  const root = mkdtempSync(join(tmpdir(), 'land-combined-primary-'));
  if (withTsc) { const tsc = join(root, 'apps', 'agentic-os', 'node_modules', 'typescript', 'bin', 'tsc'); mkdirSync(dirname(tsc), { recursive: true }); writeFileSync(tsc, '// stub\n'); }
  return root;
}

test('C25: a changed agentic-os .ts gets one tsc check on a temp tsconfig that maps packages to the primary node_modules, types first (breaks if the app is a silent pass or resolves packages from the bare tree)', () => {
  const root = fakePrimary(true);
  const tree = treeWith({ 'apps/agentic-os/tsconfig.json': '{}', 'apps/agentic-os/src/x.ts': 'export const x = 1;\n' });
  const checks = defaultChecks(['apps/agentic-os/src/x.ts'], tree, { repoRoot: root });
  const tsc = checks.find((c) => /tsc/.test(c.name));
  assert.ok(tsc, 'a tsc check is planned');
  const nm = join(root, 'apps', 'agentic-os', 'node_modules').replace(/\\/g, '/');
  assert.ok(tsc.argv[1].replace(/\\/g, '/').startsWith(nm), 'the compiler is the primary one');
  assert.equal(tsc.cwd, join(tree, 'apps', 'agentic-os'));
  const cfg = JSON.parse(readFileSync(join(tree, 'apps', 'agentic-os', 'tsconfig.land.json'), 'utf8'));
  assert.equal(cfg.extends, './tsconfig.json');
  assert.equal(cfg.compilerOptions.incremental, false);
  assert.deepEqual(cfg.compilerOptions.paths['*'], [`${nm}/@types/*`, `${nm}/*`], 'the types folder comes first, or a package resolves to its untyped js');
  assert.deepEqual(cfg.compilerOptions.typeRoots, [`${nm}/@types`]);
  assert.deepEqual(cfg.compilerOptions.paths['@/*'], ['./src/*'], 'the app alias is kept');
});

test('C26: no primary node_modules for agentic-os is one loud ENV error, never a check that fails for a missing file', () => {
  const tree = treeWith({ 'apps/agentic-os/tsconfig.json': '{}', 'apps/agentic-os/src/x.ts': 'export const x = 1;\n' });
  assert.throws(() => defaultChecks(['apps/agentic-os/src/x.ts'], tree, { repoRoot: fakePrimary(false) }), /node_modules for agentic-os not found/);
});

test('C27: agentic-os json, css and doc files are not code, and a changed agentic-os .mjs gets a node --check (breaks if package.json needs a check, or a script is left unchecked)', () => {
  const tree = treeWith({ 'apps/agentic-os/package.json': '{}', 'apps/agentic-os/src/app.css': 'a{}', 'apps/agentic-os/README.md': 'x', 'apps/agentic-os/scripts/s.mjs': 'export const s = 1;\n' });
  const checks = defaultChecks(['apps/agentic-os/package.json', 'apps/agentic-os/src/app.css', 'apps/agentic-os/README.md', 'apps/agentic-os/scripts/s.mjs'], tree, { repoRoot: fakePrimary(true) });
  assert.deepEqual(checks.map((c) => c.name), ['node --check apps/agentic-os/scripts/s.mjs']);
});

test('C28: a type error in a changed agentic-os .ts is refused and a clean one passes, with the real compiler of the primary checkout (skipped when it is not installed)', (t) => {
  const tsc = join(PRIMARY, 'apps', 'agentic-os', 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) { t.skip('the primary agentic-os node_modules is not installed'); return; }
  const tsconfig = JSON.stringify({ compilerOptions: { target: 'ES2022', lib: ['dom', 'ES2022'], strict: true, noEmit: true, module: 'esnext', moduleResolution: 'bundler', skipLibCheck: true, paths: { '@/*': ['./src/*'] } }, include: ['src/**/*.ts'] });
  const run = (src) => runCombinedCheck(opts(behindWith({ 'apps/agentic-os/tsconfig.json': tsconfig, 'apps/agentic-os/src/x.ts': src }), { checkCmd: '', checks: undefined, repoRoot: PRIMARY }));
  const bad = run("export const n: number = 'no';\n");
  assert.equal(bad.ok, false, bad.message);
  assert.match(bad.message, /tsc/);
  assert.match(bad.message, /TS2322/);
  const good = run('export const n: number = 1;\n');
  assert.equal(good.ok, true, good.message);
  assert.equal(good.checksRun, 1);
});

// Slice 4: --precheck. A builder runs the same check before pre-pr; the log row carries the FULL head and base sha so a later land can tell whether the row still fits.
const lastRow = (log) => JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1));

test('C29: every log row carries the full head and base sha and a precheck flag (breaks if a row names a head only by seven characters, or has no base)', () => {
  const r = renameCase();
  const log = join(r.dir, 'row.log');
  runCombinedCheck(opts(r, { log, precheck: true }));
  const row = lastRow(log);
  assert.equal(row.precheck, true);
  assert.equal(row.headSha, r.head);
  assert.match(row.headSha, /^[0-9a-f]{40}$/);
  assert.equal(row.baseSha, git(r.repo, 'rev-parse', 'fork/main'));
  runCombinedCheck(opts(r, { log }));
  assert.equal(lastRow(log).precheck, false, 'a land row is not a precheck');
});

test('C30: the command line takes --precheck, writes a precheck row, and keeps the exit code of the check', () => {
  const r = renameCase();
  const log = join(r.dir, 'cli.log');
  const res = spawnSync(process.execPath, [SCRIPT, '--repo-path', r.repo, '--remote', 'fork', '--head', r.head, '--base', 'main', '--precheck', '--check-cmd', 'node check.mjs', '--log', log], { encoding: 'utf8' });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.equal(lastRow(log).precheck, true);
  assert.equal(lastRow(log).mode, 'enforce');
});

test('C31: --precheck with --mode warn is a usage error (exit 2): a precheck that cannot refuse tells the builder nothing', () => {
  const r = renameCase();
  const res = spawnSync(process.execPath, [SCRIPT, '--repo-path', r.repo, '--remote', 'fork', '--head', r.head, '--precheck', '--mode', 'warn'], { encoding: 'utf8' });
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stderr, /--precheck runs in enforce mode/);
});

// Seat ruling on change B 12-17 (critic request changes, aegis three low): the rows below prove each must-fix item.
/** A repo whose BASE already holds the opc baseline (the land check reads the known failures from the base sha, never from the PR), then a PR that adds the given files, then main moves on. */
function opcRepo(baselineAtBase, prFiles) {
  const r = makeRepo();
  if (baselineAtBase !== null) landOnMain(r.repo, { 'scripts/ratchets/opc-pytest-baseline.json': JSON.stringify(baselineAtBase) });
  const base = git(r.repo, 'rev-parse', 'HEAD');
  const head = branch(r.repo, 'pr-b', base, prFiles);
  landOnMain(r.repo, { 'a.js': 'function foo() { return 2; }\n' });
  return { ...r, head };
}
const OPC_TEST_FILES = (body) => ({ 'opc/tests/__init__.py': '', 'opc/tests/test_new.py': body });

test('C24: a changed opc test that fails and is not in the baseline is refused; listed in the base baseline it passes; a passing one passes (real pytest, skipped when none)', (t) => {
  const python = realPytestPython();
  if (!python) { t.skip('no python with pytest found'); return; }
  const run = (baseline, body) => runCombinedCheck(opts(opcRepo(baseline, OPC_TEST_FILES(body)), { checkCmd: '', checks: undefined, python }));
  const bad = run({ failing: [] }, 'def test_new():\n    assert False\n');
  assert.equal(bad.ok, false, bad.message);
  assert.match(bad.message, /tests\.test_new::test_new/);
  const known = run({ failing: [{ id: 'tests.test_new::test_new', reason: 'known' }] }, 'def test_new():\n    assert False\n');
  assert.equal(known.ok, true, known.message);
  const good = run({ failing: [] }, 'def test_new():\n    assert True\n');
  assert.equal(good.ok, true, good.message);
  assert.ok(good.checksRun >= 1);
});

test('C32: a PR cannot list its own new failure in the baseline: the known failures are read from the BASE sha (breaks if a PR can approve its own failing test)', (t) => {
  const python = realPytestPython();
  if (!python) { t.skip('no python with pytest found'); return; }
  const r = opcRepo({ failing: [] }, { ...OPC_TEST_FILES('def test_new():\n    assert False\n'), 'scripts/ratchets/opc-pytest-baseline.json': JSON.stringify({ failing: [{ id: 'tests.test_new::test_new', reason: 'the PR lists itself' }] }) });
  const out = runCombinedCheck(opts(r, { checkCmd: '', checks: undefined, python }));
  assert.equal(out.ok, false, out.message);
  assert.match(out.message, /tests\.test_new::test_new/);
});

test('C33: no baseline at the base sha is "could not check" (exit 2), not a pass and not a file failure', (t) => {
  const python = realPytestPython();
  if (!python) { t.skip('no python with pytest found'); return; }
  const out = runCombinedCheck(opts(opcRepo(null, OPC_TEST_FILES('def test_new():\n    assert True\n')), { checkCmd: '', checks: undefined, python }));
  assert.equal(out.ok, false);
  assert.equal(out.code, 2);
  assert.match(out.message, /baseline/);
});

test('C34: a module whose every test skipped is refused unless the base baseline lists it in skippedWhole (as CI does); a report that ran nothing is refused', () => {
  const xml = junit([{ cls: 'tests.test_db', name: 'test_a', kind: 'skip' }, { cls: 'tests.test_db', name: 'test_b', kind: 'skip' }, { cls: 'tests.test_ok', name: 'test_c' }]);
  const r = helper.judgeOpcPytest(xml, BASE);
  assert.equal(r.ok, false);
  assert.match(r.tail, /tests\.test_db/);
  const listed = helper.judgeOpcPytest(xml, { ...BASE, skippedWhole: [{ module: 'tests.test_db', reason: 'needs a database' }] });
  assert.equal(listed.ok, true, listed.tail);
});

test('C35: pytest exit codes 2 to 5 mean it did not run the tests; 0 and 1 are judged by the baseline (breaks if a collection crash passes)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-combined-judge-'));
  const report = join(dir, 'r.xml');
  writeFileSync(report, junit([{ cls: 'tests.test_ok', name: 'test_c' }]));
  for (const status of [2, 3, 4, 5]) {
    const r = helper.judgeOpcRun({ status, stdout: '', stderr: 'boom' }, report, BASE);
    assert.equal(r.ok, false, `exit ${status}`);
    assert.match(r.tail, /did not run/);
  }
  assert.equal(helper.judgeOpcRun({ status: 0, stdout: '', stderr: '' }, report, BASE).ok, true);
  assert.equal(helper.judgeOpcRun({ status: 1, stdout: '', stderr: '' }, report, BASE).ok, true, 'exit 1 with no new failure is a pass');
});

test('C36: a mixed PR is refused: one .ts under scripts plus a good .mjs names the file no check covers (breaks if one covered file lets an uncovered one through)', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/x.ts': 'export const x: number = 1;\n', 'scripts/good.mjs': 'export const g = 1;\n' })));
  assert.equal(out.ok, false, out.message);
  assert.equal(out.code, 1);
  assert.match(out.message, /scripts\/x\.ts/);
  assert.doesNotMatch(out.message, /scripts\/good\.mjs/, 'the covered file is not named');
});

test('C37: a PR that only deletes a script passes as "no checkable code"; a deleted agentic-os .ts still plans tsc (breaks if a deletion counts as "no check applies")', () => {
  const r = makeRepo();
  landOnMain(r.repo, { 'a.js': 'function foo() { return 1; }\n', 'old.mjs': 'export const o = 1;\n' });
  git(r.repo, 'checkout', '-q', '-b', 'pr-del', 'main');
  mkdirSync(join(r.repo, 'scripts'), { recursive: true });
  writeFileSync(join(r.repo, 'scripts', 'old.mjs'), 'export const o = 1;\n');
  git(r.repo, 'add', '-A'); git(r.repo, 'commit', '-q', '-m', 'add');
  git(r.repo, 'push', '-q', 'fork', 'pr-del');
  const base = git(r.repo, 'rev-parse', 'HEAD');
  git(r.repo, 'rm', '-q', 'scripts/old.mjs'); git(r.repo, 'commit', '-q', '-m', 'delete');
  const head = git(r.repo, 'rev-parse', 'HEAD');
  git(r.repo, 'push', '-q', 'fork', 'pr-del');
  git(r.repo, 'checkout', '-q', 'main');
  landOnMain(r.repo, { 'a.js': 'function foo() { return 3; }\n' });
  const out = runCombinedCheck(defaults({ ...r, head }));
  assert.ok(base);
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /deletion/i);
  const tree = treeWith({ 'apps/agentic-os/tsconfig.json': '{}' });
  const checks = defaultChecks(['apps/agentic-os/src/gone.ts'], tree, { repoRoot: fakePrimary(true) });
  assert.ok(checks.some((c) => /tsc/.test(c.name)), 'a deleted .ts can break its importers: tsc still runs');
});

test('C38: a non-ASCII file name is checked, not lost to git quoting (breaks if core.quotePath turns it into "scripts/\\303\\274.mjs")', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/\u00fcn\u00ef.mjs': 'export const u = 1;\n' })));
  assert.equal(out.ok, true, out.message);
  assert.equal(out.checksRun, 1);
});

test('C39: a PowerShell file name goes in an env var, never into the command text (breaks if a name with a curly quote can become code)', () => {
  const name = 'scripts/it\u2019s \'x\'.ps1';
  const tree = treeWith({ [name]: 'Get-Date\n' });
  const checks = defaultChecks([name], tree, { which: STUB_WHICH });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].env.LAND_PS_FILE, name);
  assert.equal(checks[0].argv.join(' ').includes('it\u2019s'), false, 'the name is not in argv');
  assert.equal(checks[0].argv.join(' ').includes('x'), true);
  assert.match(checks[0].argv.at(-1), /\$env:LAND_PS_FILE/);
});

test('C40: every tool is an absolute path chosen when the checks are planned; py_compile uses the opc python with -I and the dead database env', () => {
  const tree = treeWith({ '.claude/hooks/package.json': '{}', 'scripts/a.ps1': 'Get-Date\n', 'scripts/b.sh': 'echo hi\n', 'scripts/c.py': 'x = 1\n' });
  const checks = defaultChecks(['.claude/hooks/package.json', 'scripts/a.ps1', 'scripts/b.sh', 'scripts/c.py'], tree, { which: STUB_WHICH, python: 'PY' });
  const by = (re) => checks.find((c) => re.test(c.name));
  assert.equal(by(/hooks build/).argv[0], '/abs/cmd');
  assert.equal(by(/powershell parse/).argv[0], '/abs/pwsh');
  assert.equal(by(/bash -n/).argv[0], '/abs/bash');
  const py = by(/py_compile/);
  assert.deepEqual(py.argv.slice(0, 4), ['PY', '-I', '-m', 'py_compile']);
  assert.equal(py.env.PGPORT, '1');
});

test('C41: a missing tool is one ENV error (exit 2 in a run), never a file failure, and there is no bare "bash" fallback', () => {
  const tree = treeWith({ 'scripts/a.ps1': 'Get-Date\n', 'scripts/b.sh': 'echo hi\n' });
  assert.throws(() => defaultChecks(['scripts/a.ps1'], tree, { which: () => null }), /ENV: pwsh not found/);
  assert.throws(() => defaultChecks(['scripts/b.sh'], tree, { which: () => null }), /ENV: bash not found/);
});

test('C42: every child process gets NoDefaultCurrentDirectoryInExePath=1, so a planted exe in the tree is never found by name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-combined-run-'));
  const one = helper.runOne({ argv: [process.execPath, '-e', 'process.stdout.write(process.env.NoDefaultCurrentDirectoryInExePath ?? "unset")'], cwd: dir }, 30);
  assert.equal(one.tail, '1');
});

/** A fake python for the opc check: it dumps the env pytest would see to FAKE_ENV_OUT and writes a junit report with one passing test. */
function fakePython() {
  const dir = mkdtempSync(join(tmpdir(), 'land-combined-fakepy-'));
  const dump = join(dir, 'dump.mjs');
  writeFileSync(dump, [
    "import { writeFileSync, readdirSync } from 'node:fs';",
    "const keys = ['OPC_POSTGRES_URL', 'DATABASE_URL', 'PGPORT', 'HOME', 'USERPROFILE', 'NoDefaultCurrentDirectoryInExePath'];",
    "const home = process.env.HOME ?? '';",
    "let entries = [];",
    "try { entries = readdirSync(home); } catch { entries = ['<missing>']; }",
    "writeFileSync(process.env.FAKE_ENV_OUT, JSON.stringify({ ...Object.fromEntries(keys.map((k) => [k, process.env[k]])), homeEntries: entries }));",
    "const report = process.argv.find((a) => a.startsWith('--junitxml='))?.slice(11);",
    "if (report) writeFileSync(report, '<testsuites><testsuite><testcase classname=\"tests.test_x\" name=\"test_x\"/></testsuite></testsuites>');",
  ].join('\n'));
  const exe = join(dir, process.platform === 'win32' ? 'fakepy.cmd' : 'fakepy');
  writeFileSync(exe, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${dump}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${dump}" "$@"\n`);
  if (process.platform !== 'win32') chmodSync(exe, 0o755);
  return exe;
}

test('C43: the dead database env reaches pytest, and HOME and USERPROFILE are an empty temp folder (breaks if the land check can read ~/.claude/.env or a live database url)', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'land-combined-envout-')), 'env.json');
  process.env.FAKE_ENV_OUT = out;
  const tree = treeWith({ 'opc/tests/test_x.py': 'def test_x():\n    pass\n' });
  const [check] = defaultChecks(['opc/tests/test_x.py'], tree, { python: fakePython(), baselineAt: () => '{"failing":[]}' });
  const one = helper.runOne(check, 60);
  delete process.env.FAKE_ENV_OUT;
  assert.equal(one.ok, true, one.tail);
  const seen = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(seen.OPC_POSTGRES_URL, 'postgresql://127.0.0.1:1/none');
  assert.equal(seen.DATABASE_URL, 'postgresql://127.0.0.1:1/none');
  assert.equal(seen.PGPORT, '1');
  assert.equal(seen.NoDefaultCurrentDirectoryInExePath, '1');
  assert.notEqual(seen.HOME, homedir());
  assert.equal(seen.USERPROFILE, seen.HOME);
  assert.deepEqual(seen.homeEntries, [], 'the home folder is empty');
});

test('C44: the junit folder does not exist until the check runs (breaks if planning leaves a temp folder behind for a check that never runs)', () => {
  const tree = treeWith({ 'opc/tests/test_x.py': 'def test_x():\n    pass\n' });
  const [check] = defaultChecks(['opc/tests/test_x.py'], tree, { python: 'PY', baselineAt: () => '{"failing":[]}' });
  const report = check.argv.find((a) => a.startsWith('--junitxml=')).slice(11);
  assert.equal(existsSync(dirname(report)), false);
});

test('C45: the real parse commands: a broken .ps1, .sh, .py and .json fails and a good one passes, for each tool that exists (always on where the tool is installed)', () => {
  const kinds = [
    ['scripts/ok.ps1', 'Get-Date\n', 'scripts/bad.ps1', 'if ($x { Get-Date\n'],
    ['scripts/ok.sh', 'echo hi\n', 'scripts/bad.sh', 'if then fi (\n'],
    ['scripts/ok.py', 'x = 1\n', 'scripts/bad.py', 'def (:\n'],
    ['scripts/ok.json', '{"a":1}\n', 'scripts/bad.json', '{"a":\n'],
  ];
  let ran = 0;
  for (const [good, goodText, bad, badText] of kinds) {
    const tree = treeWith({ [good]: goodText, [bad]: badText });
    let checks;
    try { checks = defaultChecks([good, bad], tree, { python: realPytestPython() ?? undefined }); } catch (err) { if (/^ENV:/.test(err.message)) continue; throw err; }
    for (const c of checks) {
      const one = helper.runOne(c, 60);
      assert.equal(one.ok, /ok\./.test(c.name), `${c.name}: ${one.tail}`);
      ran += 1;
    }
  }
  assert.ok(ran >= 2, 'at least the json and one more tool ran');
});

test('C46: a PowerShell file with a using module line for a module that does not exist still parses (the parser never resolves it)', (t) => {
  const tree = treeWith({ 'scripts/um.ps1': 'using module .\\no-such-module.psm1\nGet-Date\n' });
  let checks;
  try { checks = defaultChecks(['scripts/um.ps1'], tree, {}); } catch (err) { if (/^ENV:/.test(err.message)) { t.skip('no pwsh'); return; } throw err; }
  assert.equal(helper.runOne(checks[0], 60).ok, true);
});

test('C47: the log row holds the full head sha even when the head is given short (breaks if headSha is whatever the caller typed)', () => {
  const r = renameCase();
  const log = join(r.dir, 'short.log');
  runCombinedCheck(opts(r, { log, head: r.head.slice(0, 10) }));
  assert.equal(lastRow(log).headSha, r.head);
});

test('C48: runCombinedCheck itself rejects --precheck with warn mode (exit 2), not only the command line', () => {
  const r = renameCase();
  const out = runCombinedCheck(opts(r, { precheck: true, mode: 'warn' }));
  assert.equal(out.ok, false);
  assert.equal(out.code, 2);
  assert.match(out.message, /precheck/);
});

test('C49: tsconfig files hold comments, so they are config and not parsed as JSON; a *_test.py is not an opc test file CI collects', () => {
  const out = runCombinedCheck(defaults(behindWith({ 'scripts/tsconfig.json': '{ /* a comment */ "compilerOptions": {} }\n' })));
  assert.equal(out.ok, true, out.message);
  assert.match(out.message, /no code/i);
  const tree = treeWith({ 'opc/tests/foo_test.py': 'x = 1\n' });
  const checks = defaultChecks(['opc/tests/foo_test.py'], tree, { python: 'PY', which: STUB_WHICH });
  assert.equal(checks.some((c) => /pytest/.test(c.name)), false);
});

test('C50: a primary checkout is a fallback root for the opc python and the agentic-os compiler (breaks if a precheck from a worktree finds neither)', () => {
  const empty = mkdtempSync(join(tmpdir(), 'land-combined-empty-'));
  const withTsc = fakePrimary(true);
  const tree = treeWith({ 'apps/agentic-os/tsconfig.json': '{}', 'apps/agentic-os/src/x.ts': 'export const x = 1;\n' });
  const checks = defaultChecks(['apps/agentic-os/src/x.ts'], tree, { repoRoots: [empty, withTsc] });
  assert.ok(checks.some((c) => /tsc/.test(c.name)));
  const venv = mkdtempSync(join(tmpdir(), 'land-combined-venv-'));
  const py = join(venv, 'opc', '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  mkdirSync(dirname(py), { recursive: true });
  writeFileSync(py, '');
  const tree2 = treeWith({ 'opc/tests/test_x.py': 'def test_x():\n    pass\n' });
  const [pytest] = defaultChecks(['opc/tests/test_x.py'], tree2, { repoRoots: [empty, venv], baselineAt: () => '{"failing":[]}' });
  assert.equal(pytest.argv[0], py);
});

// Pins the time limits of the slow pre-pr gates (card test-globs-followups, item 12).
// Run: node --test scripts/github/pre-pr-gate-limits.test.mjs
//
// Way it can fail: the review-eval-tests gate keeps a limit below its run time. On 2026-11-15 the suite took 385 s alone (1899 of 1899
// pass) against a 5 minute limit, so every branch that touched scripts/eval/review-eval failed pre-pr with "timed out after 5 min".
//
// Card prepr-review-eval-ci-only. On 2026-11-29 the same gate could not finish on this Windows machine: six files start git many times
// (seed.cases.mjs line 72) and took 2 to 5+ min each, about 23 min in all, against the 10 minute gate limit. The Linux CI job runs the
// whole suite in about 30 s (ccv3-checks.yml, required before a land). So pre-pr leaves those six files to CI and names them, and gives
// every other file a per-file limit (5 min: node runs the files side by side, and engine-version.test.mjs went from 79 s alone to over
// 120 s beside the others), so a slow file fails with its own name. Ways the card can fail:
//   GL2 the gate still runs a git-heavy file;  GL3 a file has no per-file limit;  GL4 a named file is gone (the list went stale);
//   GL5 the run does not say which files went to CI;  GL6 CI stops running them (the premise of the skip);
//   GL7 the per-file limit does not stop a slow file by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as PrePr from './pre-pr.mjs';
import { SURFACES, runGate } from './pre-pr.mjs';

const MIN = 60_000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const gateById = (id) => SURFACES.flatMap((s) => s.gates ?? []).find((g) => g.id === id);
const GIT_HEAVY = ['fix-chains', 'mine-szz', 'seed-shard-1', 'seed-shard-2', 'seed-shard-3', 'seed-shard-4'].map((n) => `${n}.test.mjs`);
const reviewEvalFiles = () => [
  ...readdirSync(path.join(ROOT, 'scripts/eval/review-eval')).filter((f) => f.endsWith('.test.mjs')).map((f) => `scripts/eval/review-eval/${f}`),
  ...readdirSync(path.join(ROOT, 'scripts/eval/review-eval/rubrics')).filter((f) => f.endsWith('.test.mjs')).map((f) => `scripts/eval/review-eval/rubrics/${f}`),
];

test('GL1: the review-eval-tests gate allows 10 minutes (the suite took 385 s alone on 2026-11-15)', () => {
  const gate = gateById('review-eval-tests');
  assert.ok(gate, 'the gate exists');
  assert.equal(gate.timeoutMs, 10 * MIN, `review-eval-tests limit is ${gate.timeoutMs / MIN} min`);
});

// Card prepr-sync-gate-limit. Way it can fail: the sync-cursor-test gate keeps a limit below its run time. On 2026-12-17 the test took
// 7.7 min alone on main at load 47 against a 5 minute limit, so every branch that touched scripts/sync-to-active* failed pre-pr.
// The limit was 15 minutes. It is 40 minutes since 2026-12-21 (Dave): the CPU ran at under half of its rated clock that day.
test('GL8: the sync-cursor-test gate allows 40 minutes (the test took 7.7 min alone on 2026-12-17)', () => {
  const gate = gateById('sync-cursor-test');
  assert.ok(gate, 'the gate exists');
  assert.equal(gate.timeoutMs, 40 * MIN, `sync-cursor-test limit is ${gate.timeoutMs / MIN} min`);
});

// Card prepr-test-scripts-limit. Way it can fail: the test-scripts gate keeps a limit below its run time. On 2026-12-21 the 88-file
// Windows batch took 1258 s alone (load 52, 2034 pass, 0 fail) against a 10 minute limit, so every branch that selects the gate failed
// pre-pr on time (.claudedocs/e2e-fable-pass-second-opinion/test-scripts-alone.txt). The limit is 40 minutes (Dave, 12-21), room for load.
test('GL9: the test-scripts gate allows 40 minutes (the batch took 1258 s alone on 2026-12-21)', () => {
  const gate = gateById('test-scripts');
  assert.ok(gate, 'the gate exists');
  assert.equal(gate.timeoutMs, 40 * MIN, `test-scripts limit is ${gate.timeoutMs / MIN} min`);
});

// Card stamp-keep-carry-flake. Way it can fail: the github-lib-tests gate keeps a limit below its run time. On 2026-12-21 the gate passed
// 189 of 189 in 121.6 s inside a pre-pr against a 2 minute limit and failed on time; alone it took 104 s
// (.claudedocs/e2e-stamp-keep-carry-flake/lib-tests-alone.txt). The limit is 5 minutes, room for load.
test('GL10: the github-lib-tests gate allows 5 minutes (189 tests took 121.6 s in a pre-pr on 2026-12-21)', () => {
  const gate = gateById('github-lib-tests');
  assert.ok(gate, 'the gate exists');
  assert.equal(gate.timeoutMs, 5 * MIN, `github-lib-tests limit is ${gate.timeoutMs / MIN} min`);
});

// Card prepr-test-scripts-limit (joined with stamp-keep-carry-flake). Way it can fail: a slow gate keeps a limit that fits a full-speed
// CPU only. On 2026-12-21 the machine sampler showed the CPU at 45 to 48 percent of its rated clock in all five failed pre-pr runs.
test('GL11: the github-tests gate allows 45 minutes', () => {
  const gate = gateById('github-tests');
  assert.ok(gate, 'the gate exists');
  assert.equal(gate.timeoutMs, 45 * MIN, `github-tests limit is ${gate.timeoutMs / MIN} min`);
});

test('GL12: the mods-validate gate allows 28 minutes, and its own test step stops first (25 minutes)', async () => {
  const gate = gateById('mods-validate');
  assert.ok(gate, 'the gate exists');
  assert.equal(gate.timeoutMs, 28 * MIN, `mods-validate limit is ${gate.timeoutMs / MIN} min`);
  const src = readFileSync(path.join(ROOT, 'scripts/mods/validate-mods.mjs'), 'utf8');
  assert.ok(src.includes('export const TEST_LIMIT_MS = 25 * 60_000;'), 'the inner test step limit is not 25 min');
});

test('GL2: the gate runs every review-eval test file except the six git-heavy ones', () => {
  const gate = gateById('review-eval-tests');
  const args = gate.args.map((a) => a.replaceAll('\\', '/'));
  for (const name of GIT_HEAVY) assert.ok(!args.some((a) => a.endsWith(`/${name}`)), `${name} must be left to CI, the gate args are: ${args.join(' ')}`);
  assert.ok(!args.some((a) => a.includes('*')), `the gate names its files, a glob would bring the git-heavy files back: ${args.join(' ')}`);
  const expected = reviewEvalFiles().filter((f) => !GIT_HEAVY.includes(path.basename(f)));
  assert.deepEqual(args.filter((a) => a.endsWith('.test.mjs')).sort(), expected.sort());
  assert.equal(expected.length, reviewEvalFiles().length - GIT_HEAVY.length);
});

test('GL3: the gate gives each file a limit of 5 minutes (--test-timeout), under the 10 minute gate limit', () => {
  const gate = gateById('review-eval-tests');
  assert.ok(gate.args.includes('--test-timeout=300000'), `no per-file limit in: ${gate.args.join(' ')}`);
  assert.equal(PrePr.REVIEW_EVAL_FILE_LIMIT_MS, 5 * MIN);
  assert.ok(PrePr.REVIEW_EVAL_FILE_LIMIT_MS < gate.timeoutMs, 'a file limit at or above the gate limit names no file');
});

test('GL4: every file the gate leaves to CI exists (a rename must not leave a dead name)', () => {
  assert.deepEqual([...(PrePr.REVIEW_EVAL_CI_ONLY ?? [])].sort(), [...GIT_HEAVY].sort());
  for (const name of PrePr.REVIEW_EVAL_CI_ONLY ?? []) assert.ok(existsSync(path.join(ROOT, 'scripts/eval/review-eval', name)), `${name} is not in scripts/eval/review-eval`);
});

test('GL5: a passing gate says which files went to CI', () => {
  const gate = gateById('review-eval-tests');
  const exec = () => ({ status: 0, stdout: '# tests 12\n# pass 12\n# fail 0\n', stderr: '' });
  const r = runGate(gate, { root: ROOT, exec, git: () => ({ status: 0, stdout: '' }) });
  const detail = String(r.detail ?? r.notes?.join(' ') ?? JSON.stringify(r));
  assert.match(detail, /left to CI/);
  for (const name of GIT_HEAVY) assert.ok(detail.includes(name), `${name} is not named in: ${detail}`);
});

test('GL6: CI still runs every review-eval test file, so the skip drops nothing from the required checks', () => {
  const yml = readFileSync(path.join(ROOT, '.github/workflows/ccv3-checks.yml'), 'utf8');
  assert.ok(yml.includes("node --test 'scripts/eval/review-eval/*.test.mjs' 'scripts/eval/review-eval/rubrics/*.test.mjs'"), 'the CI job no longer runs the review-eval glob');
});

test('GL7: the per-file limit stops a slow file and names it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gl7-'));
  try {
    const slow = path.join(dir, 'slow-one.test.mjs');
    writeFileSync(slow, "import { test } from 'node:test'; test('spin', () => { const t = Date.now(); while (Date.now() - t < 8000) {} });\n");
    const args = typeof PrePr.reviewEvalGateArgs === 'function' ? PrePr.reviewEvalGateArgs([slow], 500) : ['--test', slow];
    const t0 = Date.now();
    // An outer `node --test` sets NODE_TEST_CONTEXT; a nested runner that inherits it runs as a child and exits 0. The gate runs with a clean env.
    const { NODE_TEST_CONTEXT: _outer, ...env } = process.env;
    const r = spawnSync('node', args, { encoding: 'utf8', timeout: 20_000, env });
    assert.notEqual(r.status, 0, 'a file over the limit must fail');
    assert.ok(Date.now() - t0 < 6000, `the slow file ran ${Date.now() - t0} ms, the limit did not stop it`);
    assert.ok(`${r.stdout}${r.stderr}`.includes('slow-one.test.mjs'), 'the failure must name the file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Card prepr-hooks-git-heavy. On 2026-11-30 the hooks-vitest gate failed for every hook PR on this Windows machine: ten git-heavy hook test
// files ran side by side with the rest, a row needed 45 to 70 s under load against a 30 s test limit, and the flake ledger fails the run on
// the second retry row in 7 days. Measured (.claudedocs/e2e-prepr-hooks-git-heavy/): the ten files run alone and one after another take
// 430 s with no test over 7 s; the other 257 files take 190 s. flake-ledger.test.ts (it starts real vitest runs, 15 s alone) took 29.0 s beside
// the others, so it joins the list. lane-context-end.test.ts fails 3 of 3 attempts beside two other pre-prs (the 7 s hook budget) and passes alone in
// 1.7 s, so it joins too (seat ruling 08:58): twelve files. The serial pass is for files that fail beside load, git or not. So pre-pr runs two passes
// of the same vitest args: the main pass without the twelve files, then the twelve files with --no-file-parallelism. CI keeps its one run. Ways the card can fail:
//   HG1 the main pass still runs a listed file;  HG2 no second pass, or it runs in parallel or with other args;  HG3 a listed name is gone;
//   HG4 the two passes together miss a test file or run one twice;  HG5 the flags do not select the files they claim (a real vitest list);
//   HG6 the CI step changes (the premise: CI runs one plain run).
const HOOKS_TESTS_DIR = path.join(ROOT, '.claude/hooks/src/__tests__');
// Recursive, like the vitest include 'src/__tests__/**/*.test.ts': a test in a subfolder must be counted by HG4 too (CodeRabbit CLI run 1, minor).
const hooksTestFiles = () => readdirSync(HOOKS_TESTS_DIR, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).filter((f) => f.endsWith('.test.ts')).map((f) => `src/__tests__/${f}`).sort();
// The second pass names each file as src/__tests__/<name>.test (no '.ts': gate-coverage.mjs reads a '*.test.ts' word as a tracked repo path); the exclude flags are globs '**/<name>'.
const serialNames = () => (PrePr.HOOKS_SERIAL_FILES ?? []).slice().sort();
const excludedNames = (args) => args.flatMap((a, i) => (args[i - 1] === '--exclude' ? [a.replace(/^\*\*\//, '')] : [])).sort();
const filterFiles = (args) => args.filter((a) => a.startsWith('src/__tests__/')).map((a) => `${a}.ts`);
const sharedArgs = (args) => args.filter((a) => a.startsWith('--retry=') || a.startsWith('--testTimeout=') || a.startsWith('--reporter=') || a === '--includeTaskLocation');
// null when vitest does not resolve from .claude/hooks: a worktree with no node_modules and no shared store link (.claude/worktrees/node_modules).
// CCV3_HG5_HOOKS_DIR (row HG5s only) moves the resolver to another folder, so a linked checkout can show the missing-link case.
const vitestMjs = () => {
  const base = process.env.CCV3_HG5_HOOKS_DIR || path.join(ROOT, '.claude/hooks');
  try { return path.join(path.dirname(createRequire(path.join(base, 'package.json')).resolve('vitest/package.json')), 'vitest.mjs'); } catch { return null; }
};
// HG5 skips, with one printed reason, only when vitest does not resolve. When it resolves, HG5 runs and still fails on a wrong list.
const HG5_SKIP = vitestMjs() ? false : 'vitest does not resolve from .claude/hooks (no node_modules and no shared store link): run node scripts/worktree/shared-deps.mjs --check';

test('HG1: the main hooks-vitest pass excludes the fourteen serial files and keeps its retry, time limit and reporters', () => {
  const g = gateById('hooks-vitest');
  const names = serialNames();
  assert.equal(names.length, 14, `HOOKS_SERIAL_FILES lists ${names.length} files`);
  assert.deepEqual(excludedNames(g.args), names, `exclude flags in: ${g.args.join(' ')}`);
  for (const a of ['--retry=2', '--testTimeout=30000', '--includeTaskLocation']) assert.ok(g.args.includes(a), `${a} is gone: ${g.args.join(' ')}`);
  assert.ok(g.args.includes('--reporter=./test-support/flake-ledger-reporter.mjs'), 'the flake ledger reporter is gone');
  assert.ok(!g.args.includes('--no-file-parallelism'), 'the main pass stays parallel');
});

test('HG2: a second pass hooks-vitest-git runs the fourteen files one after another with the same retry, time limit and reporters', () => {
  const main = gateById('hooks-vitest');
  const g = gateById('hooks-vitest-git');
  assert.ok(g, 'no gate hooks-vitest-git');
  assert.deepEqual([g.cmd, g.cwd], ['npx', '.claude/hooks']);
  assert.deepEqual(g.args.slice(0, 2), ['vitest', 'run']);
  assert.ok(g.args.includes('--no-file-parallelism'), `the second pass must be serial: ${g.args.join(' ')}`);
  assert.deepEqual(sharedArgs(g.args).sort(), sharedArgs(main.args).sort(), 'the passes must share retry, test limit and reporters');
  assert.ok(g.args.every((a) => a !== '--exclude'), 'the second pass excludes nothing');
  // 30 min: the serial pass took 921 s beside two other pre-prs against 430 s alone, and serial time grows with load (seat ruling 2026-11-30 08:58).
  assert.equal(g.timeoutMs, 30 * MIN, `second pass limit is ${g.timeoutMs / MIN} min`);
  assert.equal(main.timeoutMs, 20 * MIN, 'the main pass keeps 20 min');
  assert.ok(Boolean(g.alsoLine), 'the FLAKE LEDGER lines must reach the detail of this pass too');
});

test('HG3: every listed file exists (a rename must not leave a dead name that vitest skips without a word)', () => {
  assert.ok((PrePr.HOOKS_SERIAL_FILES ?? []).length > 0, 'HOOKS_SERIAL_FILES is missing');
  for (const n of PrePr.HOOKS_SERIAL_FILES ?? []) assert.ok(existsSync(path.join(HOOKS_TESTS_DIR, n)), `${n} is not in .claude/hooks/src/__tests__`);
});

test('HG4: the two passes together run every hooks test file exactly once', () => {
  const all = hooksTestFiles();
  const out = excludedNames(gateById('hooks-vitest').args);
  const main = new Set(all.filter((f) => !out.includes(path.posix.basename(f))));
  const git = filterFiles(gateById('hooks-vitest-git')?.args ?? []);
  assert.ok(git.length > 0, 'the second pass names no file');
  assert.equal(git.filter((f) => main.has(f)).length, 0, 'a file runs in both passes');
  assert.deepEqual([...main, ...git].sort(), all);
});

test('HG5: vitest selects what the flags claim (a real "vitest list"): the main pass drops the fourteen files, the second pass runs only them', { skip: HG5_SKIP }, () => {
  const hooks = path.join(ROOT, '.claude/hooks');
  const list = (args) => {
    const r = spawnSync('node', [vitestMjs(), 'list', '--filesOnly', ...args.filter((a) => a === '--exclude' || !a.startsWith('--') || a.endsWith('.test.ts'))], { cwd: hooks, encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split(/\r?\n/).map((l) => l.trim().replaceAll('\\', '/')).filter((l) => l.endsWith('.test.ts')).sort();
  };
  const all = hooksTestFiles();
  const mainFiles = list(gateById('hooks-vitest').args.slice(2));
  const gitFiles = list((gateById('hooks-vitest-git')?.args ?? ['x']).slice(2));
  const listed = serialNames().map((n) => `src/__tests__/${n}`);
  assert.deepEqual(gitFiles, listed, 'the second pass must run exactly the listed files');
  assert.deepEqual(mainFiles, all.filter((f) => !listed.includes(f)));
});

// Card hg5-no-store-link. In a worktree with no node_modules and no shared store link (.claude/worktrees/node_modules), vitest does not resolve from .claude/hooks and
// HG5 threw "Cannot find module 'vitest/package.json'", so the github-tests gate failed there. CCV3_HG5_HOOKS_DIR points the resolver at a folder with no
// node_modules, which is the same condition inside a linked checkout. HG5 must then skip with one printed reason and the file must still pass.
test('HG5s: HG5 skips with one printed reason when vitest does not resolve (no node_modules, no store link), and the file still passes', () => {
  const bare = mkdtempSync(path.join(tmpdir(), 'hg5-bare-'));
  try {
    writeFileSync(path.join(bare, 'package.json'), '{}');
    const env = { ...process.env, CCV3_HG5_HOOKS_DIR: bare };
    delete env.NODE_TEST_CONTEXT;
    // In a worktree with no install, the pre-pr executor appends the primary checkout's node_modules to NODE_PATH. Node then resolves vitest through it
    // from any folder, so the child would not see the missing link. The outer run keeps NODE_PATH, so ordinary HG5 still resolves vitest.
    delete env.NODE_PATH;
    // --test-reporter=tap: the default reporter is spec on Node 24, and the asserts below read TAP lines.
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern', '^HG5:', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, `status ${r.status} signal ${r.signal} error ${r.error?.message}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /# SKIP vitest does not resolve from \.claude\/hooks/);
    assert.match(r.stdout, /# skipped 1/);
    assert.match(r.stdout, /# fail 0/);
  } finally { rmSync(bare, { recursive: true, force: true }); }
});

// Card prepr-dg-serial-load. On 2026-11-30 (load window, run 2, .claudedocs/e2e-daemon-client-ping-load/02-window-summary.txt) decision-gate.test.ts line 1187 had 5 retry
// rows in 7 days (spawnSync git ETIMEDOUT), and rows in decision-gate.test.ts line 1220 and decision-gate-cap-override.test.ts line 285 timed out too. The flake ledger fails a
// whole pre-pr on the second retry row in 7 days, so these two files belong in the serial pass beside the other decision-gate files.
test('HG7: decision-gate and decision-gate-cap-override run in the serial pass, not in the main pass', () => {
  const names = (PrePr.HOOKS_SERIAL_FILES ?? []).map(String);
  for (const n of ['decision-gate.test.ts', 'decision-gate-cap-override.test.ts']) {
    assert.ok(names.includes(n), `${n} is not in HOOKS_SERIAL_FILES`);
    assert.ok(existsSync(path.join(HOOKS_TESTS_DIR, n)), `${n} is not in .claude/hooks/src/__tests__`);
  }
  const main = gateById('hooks-vitest').args.filter((a) => a.startsWith('**/'));
  const second = gateById('hooks-vitest-git').args;
  for (const n of ['decision-gate', 'decision-gate-cap-override']) {
    assert.ok(main.includes(`**/${n}.test.ts`), `the main pass does not exclude ${n}`);
    assert.ok(second.includes(`src/__tests__/${n}.test`), `the second pass does not run ${n}`);
  }
});

// Card trace-boot-spawn-serial. trace-boot-spawn.test.ts takes 79 s alone, and its beforeAll passed the 180000 ms hook timeout in a pre-pr beside other runs
// (log .claude/cache/e2e/2026-12-01-pre-pr-16513da-174124.log). A test timeout flag does not reach a hook timeout, so the file runs alone in the serial pass.
test('HG8: trace-boot-spawn runs in the serial pass, not in the main pass', () => {
  const n = 'trace-boot-spawn';
  assert.ok((PrePr.HOOKS_SERIAL_FILES ?? []).map(String).includes(`${n}.test.ts`), `${n}.test.ts is not in HOOKS_SERIAL_FILES`);
  assert.ok(existsSync(path.join(HOOKS_TESTS_DIR, `${n}.test.ts`)), `${n}.test.ts is not in .claude/hooks/src/__tests__`);
  assert.ok(gateById('hooks-vitest').args.includes(`**/${n}.test.ts`), `the main pass does not exclude ${n}`);
  assert.ok(gateById('hooks-vitest-git').args.includes(`src/__tests__/${n}.test`), `the second pass does not run ${n}`);
});

// Card lane-context-end-clock. lane-context-end.test.ts joined the serial pass because two of its rows raced real time (the process age over 3 s,
// a 4000 ms timer). Its rows now run on a test clock (uptime seam, fake setTimeout), so the file runs in the main pass again.
test('HG9: lane-context-end runs in the main pass, not in the serial pass (its rows run on a test clock)', () => {
  const n = 'lane-context-end';
  assert.ok(existsSync(path.join(HOOKS_TESTS_DIR, `${n}.test.ts`)), `${n}.test.ts is not in .claude/hooks/src/__tests__`);
  assert.ok(!(PrePr.HOOKS_SERIAL_FILES ?? []).map(String).includes(`${n}.test.ts`), `${n}.test.ts is still in HOOKS_SERIAL_FILES`);
  assert.ok(!gateById('hooks-vitest').args.includes(`**/${n}.test.ts`), `the main pass still excludes ${n}`);
  assert.ok(!gateById('hooks-vitest-git').args.includes(`src/__tests__/${n}.test`), `the second pass still runs ${n}`);
});

test('HG6: CI still runs one plain vitest run (no exclude, no second pass): the card changes pre-pr only', () => {
  const yml = readFileSync(path.join(ROOT, '.github/workflows/ccv3-checks.yml'), 'utf8');
  const line = yml.split('\n').find((l) => l.includes('vitest run'));
  assert.ok(line, 'the CI step is gone');
  assert.ok(!line.includes('--exclude') && !line.includes('--no-file-parallelism'), line);
  assert.equal(yml.split('\n').filter((l) => l.includes('vitest run')).length, 1, 'CI must have one vitest run');
});

// Card prepr-tap-table-check. On 2026-12-01 PR 882 (c9657a21) passed pre-pr and failed CI job coordination-db: tap-table.test.mjs R1 and R18 saw
// a drifted row of docs/coordination/seat-rules.md. The row is generated from STORE_STEP (scripts/github/ship-ask.mjs). tap-table.test.mjs ran in
// pre-pr only on the 'coordination' surface (scripts/coordination/**), and a ship-ask.mjs diff never selects it. Ways the card can fail:
//   TT1 a diff of a tap-table input (ship-ask.mjs, lib/decisions.mjs, seat-rules.md, tap-table.mjs itself) selects no tap-table gate;
//   TT2 an unrelated diff pays for the gate;  TT3 the gate is not the real check (it must run tap-table.mjs --check from the repo root).
const TAP_INPUTS = ['scripts/github/ship-ask.mjs', 'scripts/github/lib/decisions.mjs', 'docs/coordination/seat-rules.md', 'scripts/coordination/tap-table.mjs'];

test('TT1: a change to each input of the tap table selects the tap-table-check gate', () => {
  for (const file of TAP_INPUTS) {
    const ids = PrePr.gatesFor([file]).map((g) => g.id);
    assert.ok(ids.includes('tap-table-check'), `${file} selects: ${ids.join(', ')}`);
  }
});

test('TT2: a diff that touches no input does not select it', () => {
  const ids = PrePr.gatesFor(['scripts/github/pre-pr.mjs', 'docs/verify/README.md']).map((g) => g.id);
  assert.ok(!ids.includes('tap-table-check'), `selected for an unrelated diff: ${ids.join(', ')}`);
});

test('TT3: the gate runs the real check from the repo root, and the script exists', () => {
  const gate = gateById('tap-table-check');
  assert.ok(gate, 'no tap-table-check gate');
  assert.equal(gate.cmd, 'node');
  assert.deepEqual(gate.args, ['scripts/coordination/tap-table.mjs', '--check']);
  assert.equal(gate.cwd, '.');
  assert.ok(existsSync(path.join(ROOT, gate.args[0])), 'the script is gone');
});

// Card prepr-worker-caps (fleet card 1). A local pre-pr runs Vitest with one worker per core, so the hooks-vitest window peaks the whole
// machine (fleet brief, card 1). The card caps Vitest on this machine only. Ways it can fail:
//   WC1 vitest.config.ts has no local cap, or caps CI too, or adds a pool key (forks is the default and helpers/cpu-time.ts relies on it);
//   WC4 CI sets a worker count (CI keeps its own).
// A node --test file cap (WC2, WC3) was tried and removed on 12-14: the github-tests peak did not fall and the gate passed its time limit.
test('WC1: vitest.config.ts caps workers at 4 only when CI is unset, adds no pool key and keeps the hookTimeout line', () => {
  const cfg = readFileSync(path.join(ROOT, '.claude/hooks/vitest.config.ts'), 'utf8');
  const lines = cfg.split(/\r?\n/); // the tree mixes CRLF and LF
  const cap = lines.filter((l) => /maxWorkers/.test(l) && !l.trim().startsWith('//'));
  assert.equal(cap.length, 1, `maxWorkers lines: ${cap.length}`);
  assert.match(cap[0], /process\.env\.CI/, `the cap must test process.env.CI on its own line: ${cap[0]}`);
  assert.match(cap[0], /\b4\b/, `the cap is 4: ${cap[0]}`);
  assert.ok(!/^\s*pool\s*:/m.test(cfg), 'a pool key is added (forks is the default; helpers/cpu-time.ts relies on it)');
  assert.ok(lines.includes('    hookTimeout: 60_000,'),'the hookTimeout line changed (vitest-load-timeouts.test.ts reads it by name)');
});

test('WC4: CI sets no worker count (the cap is local only)', () => {
  const yml = readFileSync(path.join(ROOT, '.github/workflows/ccv3-checks.yml'), 'utf8');
  assert.ok(!/maxWorkers|--max-workers|--test-concurrency/.test(yml), 'ccv3-checks.yml sets a worker count');
});

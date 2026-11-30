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

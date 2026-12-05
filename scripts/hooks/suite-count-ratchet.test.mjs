// Tests for suite-count-ratchet.mjs in --from-report mode (card suite-floor-honest).
// Run: node --test scripts/hooks/suite-count-ratchet.test.mjs
//
// The ratchet reads the vitest JSON report of the CI step "Hooks tests (vitest)". It must not run vitest
// a second time. One test per way it can pass when it should fail: a floor that fell behind the suite,
// a test file that stopped being collected, a failing test, an empty or missing report, a workflow that
// stopped calling it.
//
// CI numbers: run 47557303262 on main 51792b3f, job hooks: 14667 passed | 61 skipped | 2 todo (14730).
// The largest planted drop is a real file: .claude/hooks/src/__tests__/t3-advisory-guard.test.ts holds 343 tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./suite-count-ratchet.mjs', import.meta.url));
const BASELINE = fileURLToPath(new URL('./suite-baseline.json', import.meta.url));
const WORKFLOW = fileURLToPath(new URL('../../.github/workflows/ccv3-checks.yml', import.meta.url));

const CI_PASSED = 14667;
const CI_TOTAL = 14730;
const T3_TEST_FILE = 343;

const report = (over = {}) => ({
  numPassedTests: CI_PASSED,
  numFailedTests: 0,
  numPendingTests: 61,
  numTodoTests: 2,
  numTotalTests: CI_TOTAL,
  numTotalTestSuites: 3000,
  success: true,
  ...over,
});

function ratchet(body, name = 'report.json') {
  const dir = mkdtempSync(join(tmpdir(), 'suite-ratchet-test-'));
  const file = join(dir, name);
  if (body !== null) writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  const res = spawnSync(process.execPath, [SCRIPT, '--from-report', file], { encoding: 'utf8', timeout: 20_000 });
  return { status: res.status, out: `${res.stdout}${res.stderr}`, file };
}

test('a report at the CI count passes', () => {
  const r = ratchet(report());
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /PASS/);
});

test('dropping one real test file (343 tests) fails, so the floor is not slack-wide', () => {
  const r = ratchet(report({ numPassedTests: CI_PASSED - T3_TEST_FILE, numTotalTests: CI_TOTAL - T3_TEST_FILE }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PASS COUNT DROPPED/);
  assert.match(r.out, /COLLECTED COUNT DROPPED/);
});

test('a failing test fails even when the count is at the floor', () => {
  const r = ratchet(report({ numFailedTests: 1 }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /1 failing test/);
});

test('an empty report fails as a vacuous run, not as a pass', () => {
  const r = ratchet(report({ numPassedTests: 0, numTotalTests: 0, numPendingTests: 0, numTodoTests: 0 }));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /VACUOUS RUN/);
});

test('a missing report exits 2 and names the path', () => {
  const r = ratchet(null, 'never-written.json');
  assert.equal(r.status, 2, r.out);
  assert.ok(r.out.includes('never-written.json'), r.out);
});

test('a report that is not JSON exits 2 and says the report is not JSON', () => {
  const r = ratchet('{not json');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /not valid JSON/i);
});

test('a report without the counts exits 2, it is not read as zero tests', () => {
  const r = ratchet({ success: true });
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /numPassedTests/);
});

test('the committed floor is an honest one: at least 14000 passed and collected, not the 2172 of 2026-10-06', () => {
  const b = JSON.parse(readFileSync(BASELINE, 'utf8'));
  assert.ok(b.passed >= 14000, `baseline.passed is ${b.passed}`);
  assert.ok(b.collected >= 14000, `baseline.collected is ${b.collected}`);
  assert.ok(b.passed <= CI_PASSED, `baseline.passed ${b.passed} is above the CI count ${CI_PASSED}: the floor would fail a green main`);
});

test('the workflow writes the vitest report and runs the ratchet on that same file', () => {
  const yml = readFileSync(WORKFLOW, 'utf8');
  const written = /--reporter=json[^\n]*--outputFile\.json=(\S+)/.exec(yml) ?? /--outputFile\.json=(\S+)[^\n]*--reporter=json/.exec(yml);
  const read = /suite-count-ratchet\.mjs --from-report (\S+)/.exec(yml);
  assert.ok(written, 'no vitest step writes a JSON report');
  assert.ok(read, 'no step runs suite-count-ratchet.mjs --from-report');
  assert.equal(read[1], written[1], 'the ratchet reads a different file than vitest writes');
  assert.ok(!/suite-count-ratchet\.mjs(?! --from-report)/.test(yml.replace(/#[^\n]*/g, '')), 'a step runs the ratchet without --from-report, which starts a second vitest run');
});

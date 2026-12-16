// opc-pytest-ratchet.mjs: the CI gate for the opc pytest suite (card ci-opc-pytest).
// Each test drives the real CLI on files in a temp folder. Ways the ratchet can fail, one test each:
//   a new failing test passes as "known"                          -> R1
//   a known failure that is fixed goes unannounced                  -> R2
//   a report with no test cases passes (a vacuous gate)             -> R3
//   a collection error is not counted as a failure                  -> R4
//   a baseline whose count and list disagree is accepted            -> R5
//   a baseline entry with no reason or "unclassified" is accepted   -> R6
//   the failure count rises against the base branch baseline        -> R7
//   a missing base baseline (the first PR) fails instead of skips   -> R8
//   record mode writes a baseline that the gate then accepts        -> R9
//   a test id with XML entities and brackets is read wrong          -> R10
//   a missing or unreadable report passes                           -> R11
//   a fixed test left in the baseline can break again, unseen       -> R2, R2b
//   a deleted or renamed test left in the baseline (GONE) passes    -> R12
//   a skipped or truncated run passes on one test case              -> R13 (executed floor), R13b (the floor is required)
//   the floor is lowered in the baseline and --prev accepts it      -> R14
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./opc-pytest-ratchet.mjs', import.meta.url));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** A pytest junit report. Each case: { cls, name, bad: 'failure' | 'error' | undefined, skipped }. */
const junit = (cases) => {
  const body = cases.map((c) => {
    const head = `<testcase classname="${esc(c.cls)}" name="${esc(c.name)}" time="0.01"`;
    if (c.bad) return `${head}><${c.bad} message="boom">trace</${c.bad}></testcase>`;
    if (c.skipped) return `${head}><skipped type="pytest.skip" message="s">s</skipped></testcase>`;
    return `${head} />`;
  }).join('\n');
  return `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" tests="${cases.length}">${body}</testsuite></testsuites>`;
};
const baselineOf = (entries, minExecuted = 1) => JSON.stringify({ count: entries.length, minExecuted, failing: entries, skippedWhole: [] });
const known = (id, reason = 'template changed') => ({ id, reason });

function run(files, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'opc-ratchet-'));
  try {
    const paths = {};
    for (const [k, v] of Object.entries(files)) { paths[k] = join(dir, k); writeFileSync(paths[k], v); }
    const argv = args.map((a) => (typeof a === 'function' ? a(paths, dir) : a));
    const r = spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, dir, paths, read: (k) => readFileSync(join(dir, k), 'utf8') };
  } finally {
    // Read what a test needs before this runs: the folder goes away at the end of run().
    rmSync(dir, { recursive: true, force: true });
  }
}
const gate = (report, baseline, extra = []) => run({ 'report.xml': report, 'baseline.json': baseline }, [
  '--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], ...extra]);

const A = { cls: 'tests.unit.test_a', name: 'test_one' };
const B = { cls: 'tests.unit.test_b', name: 'test_two' };
const idOf = (c) => `${c.cls}::${c.name}`;

test('R1: a failing test that is not in the baseline fails the gate and is named', () => {
  const r = gate(junit([{ ...A, bad: 'failure' }, { ...B, bad: 'failure' }]), baselineOf([known(idOf(A))]));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NEW FAILURE/);
  assert.match(r.out, /tests\.unit\.test_b::test_two/);
});

test('R1b: the same failures as the baseline pass', () => {
  const r = gate(junit([{ ...A, bad: 'failure' }, { ...B }]), baselineOf([known(idOf(A))]));
  assert.equal(r.status, 0, r.out);
});

test('R2: a baseline test that now passes FAILS the gate with a FIXED line until it is removed from the baseline', () => {
  // A fixed test left in the baseline could break again and stay green (counsel T2, 2026-12-06).
  const r = gate(junit([{ ...A }, { ...B, bad: 'failure' }]), baselineOf([known(idOf(A)), known(idOf(B))]));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FIXED: tests\.unit\.test_a::test_one/);
  assert.match(r.out, /remove it from/i);
  assert.doesNotMatch(r.out, /NEW FAILURE/);
});

test('R2b: once the fixed test is removed from the baseline the gate passes', () => {
  const r = gate(junit([{ ...A }, { ...B, bad: 'failure' }]), baselineOf([known(idOf(B))]));
  assert.equal(r.status, 0, r.out);
});

test('R3: a report with no test cases is "not checked", never a pass', () => {
  const r = gate(junit([]), baselineOf([]));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no test cases/i);
});

test('R4: a collection error counts as a failure', () => {
  const r = gate(junit([{ ...A, bad: 'error' }, { ...B }]), baselineOf([]));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /tests\.unit\.test_a::test_one/);
});

test('R4b: a skipped test is not a failure', () => {
  // A second case of the same file runs, so the file does not skip whole (that is R15).
  const r = gate(junit([{ ...A, skipped: true }, { cls: A.cls, name: 'test_other' }, { ...B }]), baselineOf([]));
  assert.equal(r.status, 0, r.out);
});

test('R5: a baseline whose count differs from its list is refused', () => {
  const bad = JSON.stringify({ count: 3, minExecuted: 1, failing: [known(idOf(A))] });
  const r = gate(junit([{ ...A, bad: 'failure' }, { ...B }]), bad);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /count/i);
});

test('R6: a baseline entry with no reason, or the word unclassified, is refused', () => {
  for (const reason of [undefined, '', '   ', 'unclassified']) {
    const entry = reason === undefined ? { id: idOf(A) } : known(idOf(A), reason);
    const r = gate(junit([{ ...A, bad: 'failure' }]), baselineOf([entry]));
    assert.equal(r.status, 1, `reason ${JSON.stringify(reason)}: ${r.out}`);
    assert.match(r.out, /reason/i);
  }
});

test('R7: a baseline with more failures than the base branch baseline fails; the same or fewer pass', () => {
  const report = junit([{ ...A, bad: 'failure' }, { ...B, bad: 'failure' }]);
  const now = baselineOf([known(idOf(A)), known(idOf(B))]);
  const grew = run({ 'report.xml': report, 'baseline.json': now, 'prev.json': baselineOf([known(idOf(A))]) },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  assert.equal(grew.status, 1, grew.out);
  assert.match(grew.out, /grew|rose|more than/i);
  const same = run({ 'report.xml': report, 'baseline.json': now, 'prev.json': now },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  assert.equal(same.status, 0, same.out);
});

test('R8: --prev that points at no file is skipped with a note, not a failure (the first PR has no base baseline)', () => {
  const r = gate(junit([{ ...A, bad: 'failure' }]), baselineOf([known(idOf(A))]), ['--prev', '/no/such/prev.json']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /no base baseline/i);
});

test('R9: --record writes a baseline skeleton of the current failures that the gate refuses until reasons are set', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opc-ratchet-rec-'));
  try {
    writeFileSync(join(dir, 'report.xml'), junit([{ ...A, bad: 'failure' }, { ...B }]));
    const out = join(dir, 'recorded.json');
    const rec = spawnSync(process.execPath, [SCRIPT, '--report', join(dir, 'report.xml'), '--record', out], { encoding: 'utf8' });
    assert.equal(rec.status, 0, rec.stdout + rec.stderr);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(doc.count, 1);
    assert.equal(doc.minExecuted, 1, 'the skeleton carries a floor of 90 percent of the 2 executed tests, rounded down');
    assert.deepEqual(doc.failing.map((e) => e.id), [idOf(A)]);
    const chk = spawnSync(process.execPath, [SCRIPT, '--report', join(dir, 'report.xml'), '--baseline', out], { encoding: 'utf8' });
    assert.equal(chk.status, 1, 'an unclassified skeleton must not pass the gate');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('R10: a test id with brackets, quotes and angle brackets is read back exactly', () => {
  const odd = { cls: 'tests.unit.test_c', name: 'test_p[a"b<c>&d]' };
  const r = gate(junit([{ ...odd, bad: 'failure' }]), baselineOf([known(idOf(odd))]));
  assert.equal(r.status, 0, r.out);
});

test('R12: a baseline test that is not in the report at all (GONE) fails the gate until it is removed', () => {
  // A deleted or renamed test left in the baseline would let a new test of the same id fail unseen (counsel T2).
  const r = gate(junit([{ ...A, bad: 'failure' }]), baselineOf([known(idOf(A)), known(idOf(B))]));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /GONE: tests\.unit\.test_b::test_two/);
  assert.match(r.out, /remove it from/i);
});

test('R13: a run that executed fewer tests than the baseline floor fails; skipped tests do not count as executed', () => {
  // A module-level skip or an -x style option can truncate the suite and still leave one passing case (counsel T3).
  // The skipped cases sit in test_a, a file that also runs a test (A), so no file skips whole here (that is R15).
  const skipped = (n) => Array.from({ length: n }, (_, i) => ({ cls: A.cls, name: `test_s${i}`, skipped: true }));
  const mostlySkipped = junit([{ ...A }, ...skipped(3)]);
  const low = gate(mostlySkipped, baselineOf([], 2));
  assert.equal(low.status, 1, low.out);
  assert.match(low.out, /EXECUTED FLOOR/);
  assert.match(low.out, /1 .*2/s, 'the message names the executed count and the floor');
  const enough = gate(junit([{ ...A }, { ...B, bad: 'failure' }, ...skipped(2)]), baselineOf([known(idOf(B))], 2));
  assert.equal(enough.status, 0, `a failing test counts as executed: ${enough.out}`);
  const exact = gate(junit([{ ...A }, { ...B }, ...skipped(1)]), baselineOf([], 2));
  assert.equal(exact.status, 0, `the floor itself passes: ${exact.out}`);
});

test('R13b: a baseline with no minExecuted, or one that is not a positive whole number, is refused', () => {
  const noFloor = JSON.stringify({ count: 0, failing: [] });
  const r0 = gate(junit([{ ...A }]), noFloor);
  assert.equal(r0.status, 1, r0.out);
  assert.match(r0.out, /minExecuted/);
  for (const v of [0, -3, 1.5, '10', null]) {
    const r = gate(junit([{ ...A }]), JSON.stringify({ count: 0, minExecuted: v, failing: [] }));
    assert.equal(r.status, 1, `minExecuted ${JSON.stringify(v)}: ${r.out}`);
    assert.match(r.out, /minExecuted/);
  }
});

test('R14: with --prev, a lower minExecuted than the base branch fails even when the failing ids are unchanged; the same or a higher one passes', () => {
  // CodeRabbit CLI finding on 6d974bb8: lowering the floor from 850 to 1 kept the ids equal, so --prev accepted it and a mass-skipped run passed.
  const entries = [known(idOf(A))];
  const report = junit([{ ...A, bad: 'failure' }, { ...B }]);
  const run1 = (nowMin, prevMin) => run({ 'report.xml': report, 'baseline.json': baselineOf(entries, nowMin), 'prev.json': baselineOf(entries, prevMin) },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  const lowered = run1(1, 2);
  assert.equal(lowered.status, 1, lowered.out);
  assert.match(lowered.out, /FLOOR LOWERED/);
  assert.match(lowered.out, /2.*1/s, 'the message names the old and the new floor');
  assert.equal(run1(2, 2).status, 0, 'the same floor passes');
  assert.equal(run1(2, 1).status, 0, 'a higher floor passes when the report meets it');
});

test('R11: a missing report fails the gate', () => {
  const r = run({ 'baseline.json': baselineOf([]) }, ['--report', '/no/such/report.xml', '--baseline', (p) => p['baseline.json']]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /report/i);
});

// Card opc-pytest-core-collect, E2-13: with CI's dead database url every database test skips, so a whole TEST FILE can start to skip and the run still
// meets minExecuted. A file whose every case is skipped must be on the baseline's skippedWhole list (with a reason), else the gate fails.
//   a non-baseline file that skips whole passes while executed stays at or above the floor           -> R15
//   a file on skippedWhole that skips whole passes                                                   -> R16
//   a skippedWhole entry whose file now runs a test is left in the list (stale: it hides a re-skip)  -> R17
//   a file with one case skipped and another run is flagged as whole                                 -> R18
//   skippedWhole grows against the base branch baseline (--prev), or an entry has no reason          -> R19
const S1 = { cls: 'scripts.core.tests.test_db_only', name: 'test_needs_db', skipped: true };
const S2 = { cls: 'scripts.core.tests.test_db_only', name: 'test_needs_db_too', skipped: true };
const skipBaseline = (whole, minExecuted = 1) => JSON.stringify({ count: 0, minExecuted, failing: [], skippedWhole: whole });
const wholeEntry = (module, reason = 'needs a database: CI has none (dead url)') => ({ module, reason });

test('R15: a file that skips whole and is not on the baseline list fails the gate, even above the executed floor', () => {
  const r = gate(junit([{ ...A }, { ...B }, S1, S2]), baselineOf([], 2));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /SKIPPED WHOLE/);
  assert.match(r.out, /scripts\.core\.tests\.test_db_only/);
});

test('R16: a file on the skippedWhole list that skips whole passes', () => {
  const r = gate(junit([{ ...A }, { ...B }, S1, S2]), skipBaseline([wholeEntry('scripts.core.tests.test_db_only')], 2));
  assert.equal(r.status, 0, r.out);
});

test('R17: a skippedWhole entry whose file now runs a test fails as STALE (remove it in the same pull request)', () => {
  const ran = { cls: 'scripts.core.tests.test_db_only', name: 'test_runs_now' };
  const r = gate(junit([{ ...A }, { ...B }, ran, S2]), skipBaseline([wholeEntry('scripts.core.tests.test_db_only')], 2));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /STALE/);
  assert.match(r.out, /scripts\.core\.tests\.test_db_only/);
});

test('R18: a file with one skipped case and one case that ran is not flagged', () => {
  const ran = { cls: 'scripts.core.tests.test_mixed', name: 'test_runs' };
  const skipped = { cls: 'scripts.core.tests.test_mixed', name: 'test_skips', skipped: true };
  const r = gate(junit([{ ...A }, { ...B }, ran, skipped]), baselineOf([], 2));
  assert.equal(r.status, 0, r.out);
});

test('R18b: a class name after the file name does not split one file into two (a class of skipped cases beside a function that ran)', () => {
  const ran = { cls: 'scripts.core.tests.test_mixed', name: 'test_runs' };
  const skippedInClass = { cls: 'scripts.core.tests.test_mixed.TestDb', name: 'test_skips', skipped: true };
  const r = gate(junit([{ ...A }, { ...B }, ran, skippedInClass]), baselineOf([], 2));
  assert.equal(r.status, 0, r.out);
});

test('R19: with --prev, a skippedWhole entry that is new to the list fails, and an entry with no reason fails the baseline', () => {
  const report = junit([{ ...A }, { ...B }, S1, S2]);
  const withEntry = skipBaseline([wholeEntry('scripts.core.tests.test_db_only')], 2);
  const grew = run({ 'report.xml': report, 'baseline.json': withEntry, 'prev.json': skipBaseline([], 2) },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  assert.equal(grew.status, 1, grew.out);
  assert.match(grew.out, /SKIPPED-WHOLE LIST GREW/);
  const same = run({ 'report.xml': report, 'baseline.json': withEntry, 'prev.json': withEntry },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  assert.equal(same.status, 0, same.out);
  const noReason = gate(report, skipBaseline([{ module: 'scripts.core.tests.test_db_only', reason: '  ' }], 2));
  assert.equal(noReason.status, 1, noReason.out);
  assert.match(noReason.out, /BASELINE/);
});

// CLI run 1 on 2c67471d (major, opc-pytest-baseline.json:54): the base branch baseline has no "skippedWhole" key before this card lands, so the first
// listing of 3 modules read as "new" and the first CI run failed with LIST GREW. A base file with no key is the first run of the list, like a missing base file.
test('R20: with --prev, a base baseline that has no skippedWhole key at all takes the first list; an explicit empty list on the base still fails growth', () => {
  const report = junit([{ ...A }, { ...B }, S1, S2]);
  const withEntry = skipBaseline([wholeEntry('scripts.core.tests.test_db_only')], 2);
  const oldBase = JSON.stringify({ count: 0, minExecuted: 2, failing: [] });
  const first = run({ 'report.xml': report, 'baseline.json': withEntry, 'prev.json': oldBase },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /first (run|list)|no skippedWhole/i);
  const again = run({ 'report.xml': report, 'baseline.json': withEntry, 'prev.json': skipBaseline([], 2) },
    ['--report', (p) => p['report.xml'], '--baseline', (p) => p['baseline.json'], '--prev', (p) => p['prev.json']]);
  assert.equal(again.status, 1, again.out);
  assert.match(again.out, /SKIPPED-WHOLE LIST GREW/);
});

// CLI run 2 on d28b43ee (major, ratchet.mjs:159): R20's first-list exemption could be used twice. One pull request deletes the skippedWhole key (a shrink),
// the next "adds the first list" with no growth check. The baseline itself must always declare the key, an empty list included.
test('R21: the baseline itself must declare skippedWhole (an empty list is fine), so the key cannot be deleted and the first-list exemption used again', () => {
  const noKey = JSON.stringify({ count: 0, minExecuted: 2, failing: [] });
  const r = gate(junit([{ ...A }, { ...B }]), noKey);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /skippedWhole/);
  const empty = gate(junit([{ ...A }, { ...B }]), skipBaseline([], 2));
  assert.equal(empty.status, 0, empty.out);
});

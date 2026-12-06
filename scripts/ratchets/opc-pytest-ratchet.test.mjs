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
const baselineOf = (entries) => JSON.stringify({ count: entries.length, failing: entries });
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

test('R2: a baseline test that now passes prints FIXED with the lower-the-baseline line, and still passes', () => {
  const r = gate(junit([{ ...A }, { ...B, bad: 'failure' }]), baselineOf([known(idOf(A)), known(idOf(B))]));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /FIXED: tests\.unit\.test_a::test_one/);
  assert.match(r.out, /lower the baseline/i);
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
  const r = gate(junit([{ ...A, skipped: true }, { ...B }]), baselineOf([]));
  assert.equal(r.status, 0, r.out);
});

test('R5: a baseline whose count differs from its list is refused', () => {
  const bad = JSON.stringify({ count: 3, failing: [known(idOf(A))] });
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

test('R11: a missing report fails the gate', () => {
  const r = run({ 'baseline.json': baselineOf([]) }, ['--report', '/no/such/report.xml', '--baseline', (p) => p['baseline.json']]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /report/i);
});

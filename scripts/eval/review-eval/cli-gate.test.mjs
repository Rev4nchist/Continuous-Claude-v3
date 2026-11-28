// Tests for cli-gate.mjs (re-label-two-family): rows 1 to 4 of the re-retire-prepr-cli bar. No git, no state file, no network: every reader is a fake.
// The PR numbers and heads are made up. They name no real set.
// How it can fail, and the row that catches it:
//   a pair counts with a void line, an old audit line, a failed run or a cut stream      -> GT1, GT2, GT3 (countsPair drops a fact)
//   a replay row counts with status not ok or a failed symlink check                     -> GT4 (replayRowOk drops a fact)
//   the lane re-audit file is ignored, or an older line from one file wins               -> GT5, GT6 (newestLines reads one file, or takes the first line)
//   a row has no source file, or a row is missing                                        -> GT7 (main output and row shape)
//   row 1 counts heads, not PRs, or reads the tie rule the wrong way                     -> GT8
//   row 1 passes for a band the sample does not cover                                    -> GT9
//   the band comes from the live bandOf, or a name like toString reads as a band         -> GT10 (frozenBandOf)
//   row 2 passes on the point estimate alone, on fewer than 30 labels, or counts a split -> GT11, GT12, GT13, GT14
//   row 3 is PASS with no link writer, or for a PR younger than 30 days, or at 30 days   -> GT15, GT16, GT17
//   row 3 passes with a linked escape                                                    -> GT18
//   row 4 passes below 60 labels or below 80% TPR or TNR, or for one family only         -> GT19
//   main stops with a non-zero exit when a row fails, or hides an uncovered band         -> GT20
//   a head with no stored stream is counted, or a stored stream is left out of the re-audit plan -> GT21
//   a matched CLI finding, or a Minor, is taken as a CLI-only Major                        -> GT22
//   the inputs file is read by a wrong path, a bad file is taken as empty, or inline labels lose -> GT23, GT24
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cliOnlyMajors, countsPair, defaultLoadInputs, frozenBandOf, main, newestLines, reauditPlan, replayRowOk, rowsOneToFour } from './cli-gate.mjs';

// ---------- fixtures ----------
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-30T00:00:00Z');
const OLD = '2026-11-20T00:00:00Z'; // 40 days before NOW
const head = (n) => `${String(n).padStart(2, '0')}`.padEnd(40, 'a');
const GOOD = { verdict: 'pass', runOk: true, resultEvents: 3, auditVersion: 2, runId: 'r1', ts: '2026-12-01T00:00:00Z' };

const lab = (findingId, by, verdict) => ({ findingId, by, verdict, judgeVersion: 'jv-test', labeledAt: '2026-12-01T00:00:00.000Z' });
/** Two CLI labels for one finding: opus and grok-4.7. */
const cliLabels = (id, a, b) => [lab(id, 'opus', a), lab(id, 'grok-4.7', b)];
/** Two engine labels for one finding: opus and composer-2.5. */
const engLabels = (id, a, b) => [lab(id, 'opus', a), lab(id, 'composer-2.5', b)];
const BANDS = ['LOW', 'MID', 'ELEVATED', 'HIGH', 'CRITICAL'];

const pair = (over = {}) => ({ pr: 9000101, head: head(1), mergedAt: OLD, cliOnlyMajors: [], engineFindings: [], escapes: 0, ...over });
const CAL_OK = { n: 60, byFamily: { opus: { tpr: 0.85, tnr: 0.8 }, 'grok-4.7': { tpr: 0.8, tnr: 0.9 } } };

const inputs = (over = {}) => ({
  pairs: [pair()], labels: [], judgeVersion: 'jv-test', bands: { [head(1)]: 'LOW' }, now: NOW, linkWriterRan: true, lastMergeAt: OLD, judgeCalibration: CAL_OK, ...over,
});
const rowOf = (rows, n) => rows.find((r) => r.row === n);

/** n engine findings in one pair: `real` of them with two real labels, the rest with two noise labels (or a split when split is true). */
function engineSample(n, real, { split = false } = {}) {
  const ids = Array.from({ length: n }, (_, i) => `e${i}`);
  const labels = ids.flatMap((id, i) => (i < real ? engLabels(id, 'real', 'real') : split ? engLabels(id, 'real', 'noise') : engLabels(id, 'noise', 'noise')));
  return { pairs: [pair({ engineFindings: ids })], labels };
}

// ---------- countsPair and replayRowOk ----------
test('GT1 a pass line of version 2 with runOk and a result event counts, and so does a later version', () => {
  assert.equal(countsPair(GOOD), true);
  assert.equal(countsPair({ ...GOOD, auditVersion: 3 }), true);
});

test('GT2 a pair does not count for: a void line, version 1, a missing field, runOk false, no result event, or no line (breaks if one fact is dropped)', () => {
  assert.equal(countsPair(GOOD), true);
  const { runOk, ...noRunOk } = GOOD;
  const { resultEvents, ...noEvents } = GOOD;
  const { auditVersion, ...noVersion } = GOOD;
  const v1 = { verdict: 'pass', auditVersion: 1, runId: 'r1' }; // a version 1 line holds neither runOk nor resultEvents
  for (const bad of [{ ...GOOD, verdict: 'void' }, v1, { ...GOOD, auditVersion: 1 }, noRunOk, noEvents, noVersion, { ...GOOD, runOk: false }, { ...GOOD, resultEvents: 0 }, null, undefined, {}]) {
    assert.equal(countsPair(bad), false, JSON.stringify(bad));
  }
});

test('GT3 runOk must be the value true and resultEvents a number of 1 or more (breaks if a truthy text value passes)', () => {
  assert.equal(countsPair(GOOD), true);
  assert.equal(countsPair({ ...GOOD, runOk: 'true' }), false);
  assert.equal(countsPair({ ...GOOD, runOk: 1 }), false);
  assert.equal(countsPair({ ...GOOD, resultEvents: '3' }), false);
  assert.equal(countsPair({ ...GOOD, resultEvents: 1 }), true);
});

test('GT4 a replay row counts only with status ok and symlinkCheck pass (breaks if either fact is dropped)', () => {
  const line = { ...GOOD, symlinkCheck: 'pass' };
  assert.equal(replayRowOk({ status: 'ok' }, line), true);
  for (const status of ['incomplete', 'failed', 'timeout', undefined]) assert.equal(replayRowOk({ status }, line), false, String(status));
  for (const symlinkCheck of ['void', 'not-run', undefined]) assert.equal(replayRowOk({ status: 'ok' }, { ...line, symlinkCheck }), false, String(symlinkCheck));
  assert.equal(replayRowOk({ status: 'ok' }, null), false);
});

// ---------- newestLines ----------
const fakeFiles = (map) => ({ readLines: (f) => map[f] ?? [] });
const L = (runId, ts, verdict) => ({ runId, ts, verdict });

test('GT5 a newer line in the lane re-audit file wins over an older sweep line, and runs from only one file stay (breaks if only the first file is read)', () => {
  const deps = fakeFiles({
    'sweep.jsonl': [L('r1', '2026-12-01T00:00:00Z', 'pass'), L('r2', '2026-12-01T00:00:00Z', 'pass')],
    'lane.jsonl': [L('r1', '2026-12-02T00:00:00Z', 'void'), L('r3', '2026-12-02T00:00:00Z', 'pass')],
  });
  const got = newestLines(['sweep.jsonl', 'lane.jsonl'], deps);
  assert.equal(got.get('r1').verdict, 'void');
  assert.equal(got.get('r2').verdict, 'pass');
  assert.equal(got.get('r3').verdict, 'pass');
  assert.equal(got.size, 3);
});

test('GT6 a newer sweep line wins over an older lane line, whatever the file order (breaks if the later file always wins)', () => {
  const deps = fakeFiles({
    'sweep.jsonl': [L('r1', '2026-12-05T00:00:00Z', 'pass')],
    'lane.jsonl': [L('r1', '2026-12-02T00:00:00Z', 'void')],
  });
  assert.equal(newestLines(['sweep.jsonl', 'lane.jsonl'], deps).get('r1').verdict, 'pass');
  assert.equal(newestLines(['lane.jsonl', 'sweep.jsonl'], deps).get('r1').verdict, 'pass');
  assert.equal(newestLines(['missing.jsonl'], deps).size, 0);
});

// ---------- shape ----------
test('GT7 rowsOneToFour gives rows 1 to 4, each with a status, n, byBand and a source file name', () => {
  const rows = rowsOneToFour(inputs());
  assert.deepEqual(rows.map((r) => r.row), [1, 2, 3, 4]);
  for (const r of rows) {
    assert.ok(['PASS', 'FAIL', 'NOTE'].includes(r.status), `row ${r.row}: ${r.status}`);
    assert.equal(typeof r.n, 'number');
    assert.equal(typeof r.byBand, 'object');
    assert.match(String(r.source), /\S+\.\w+/);
  }
});

// ---------- row 1 ----------
test('GT8 row 1 counts PRs, not heads: one event per PR; a split counts real, two noise labels do not (breaks if heads count, or the tie rule is reversed)', () => {
  const pairs = [
    pair({ pr: 9000101, head: head(1), cliOnlyMajors: ['a1', 'a2'] }), // a1 split -> real, a2 noise
    pair({ pr: 9000102, head: head(2), cliOnlyMajors: ['b1'] }), // noise
    pair({ pr: 9000104, head: head(5), cliOnlyMajors: ['d1'] }), // two heads of one PR, each with a real finding
    pair({ pr: 9000104, head: head(6), cliOnlyMajors: ['d2'] }),
    pair({ pr: 9000103, head: head(4), cliOnlyMajors: ['c1'] }), // MID
  ];
  const labels = [
    ...cliLabels('a1', 'real', 'noise'), ...cliLabels('a2', 'noise', 'noise'), ...cliLabels('b1', 'noise', 'noise'),
    ...cliLabels('d1', 'real', 'real'), ...cliLabels('d2', 'real', 'real'), ...cliLabels('c1', 'real', 'real'),
  ];
  const bands = { [head(1)]: 'LOW', [head(2)]: 'LOW', [head(5)]: 'LOW', [head(6)]: 'LOW', [head(4)]: 'MID' };
  const r1 = rowOf(rowsOneToFour(inputs({ pairs, labels, bands })), 1);
  assert.deepEqual({ n: r1.byBand.LOW.n, events: r1.byBand.LOW.events }, { n: 3, events: 2 });
  assert.deepEqual({ n: r1.byBand.MID.n, events: r1.byBand.MID.events }, { n: 1, events: 1 });
  assert.equal(r1.n, 4);
});

test('GT9 row 1 names a band the sample does not cover and does not pass for it (breaks if an empty band is skipped)', () => {
  const pairs = [pair({ head: head(1), cliOnlyMajors: ['a1'] }), pair({ pr: 9000102, head: head(2) })];
  const bands = { [head(1)]: 'LOW', [head(2)]: 'MID' };
  const r1 = rowOf(rowsOneToFour(inputs({ pairs, labels: cliLabels('a1', 'noise', 'noise'), bands })), 1);
  assert.notEqual(r1.status, 'PASS');
  assert.deepEqual([...r1.uncovered].sort(), ['CRITICAL', 'ELEVATED', 'HIGH']);
  assert.ok(BANDS.every((b) => b in r1.byBand));
  assert.deepEqual([r1.byBand.HIGH.n, r1.byBand.HIGH.events], [0, 0]);
});

// ---------- frozenBandOf ----------
test('GT10 frozenBandOf reads the frozen set only: a known head gives its band, an unknown head gives null, and a name from Object.prototype is no band', () => {
  const frozen = { [head(1)]: 'HIGH', [head(2)]: 'LOW' };
  assert.equal(frozenBandOf(head(1), frozen), 'HIGH');
  assert.equal(frozenBandOf(head(2), frozen), 'LOW');
  assert.equal(frozenBandOf(head(3), frozen), null);
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) assert.equal(frozenBandOf(name, frozen), null, name);
  assert.equal(frozenBandOf(head(1), {}), null);
});

// ---------- row 2 ----------
test('GT11 row 2 passes at 36 of 40 real (point 0.90, Wilson lower bound about 0.77, 40 labels)', () => {
  const s = engineSample(40, 36);
  const r2 = rowOf(rowsOneToFour(inputs(s)), 2);
  assert.equal(r2.status, 'PASS');
  assert.equal(r2.n, 40);
});

test('GT12 row 2 fails at 24 of 30 real: the point estimate 0.80 passes but the Wilson lower bound (about 0.63) does not (breaks if only the point estimate is read)', () => {
  const pass = rowOf(rowsOneToFour(inputs(engineSample(40, 36))), 2);
  assert.equal(pass.status, 'PASS');
  const r2 = rowOf(rowsOneToFour(inputs(engineSample(30, 24))), 2);
  assert.equal(r2.status, 'FAIL');
});

test('GT13 row 2 is not PASS on fewer than 30 labels, even with every finding real (breaks if the 30-label floor is dropped)', () => {
  assert.equal(rowOf(rowsOneToFour(inputs(engineSample(40, 36))), 2).status, 'PASS');
  const r2 = rowOf(rowsOneToFour(inputs(engineSample(20, 20))), 2);
  assert.notEqual(r2.status, 'PASS');
  assert.equal(r2.n, 20);
});

test('GT14 row 2 fails below point 0.78, and a split counts as not real for an engine finding (breaks if a split counts real)', () => {
  assert.equal(rowOf(rowsOneToFour(inputs(engineSample(50, 38))), 2).status, 'FAIL'); // 0.76
  const split = rowOf(rowsOneToFour(inputs(engineSample(30, 24, { split: true }))), 2);
  assert.equal(split.status, 'FAIL'); // 6 splits count not real: 24 of 30. If they counted real this would be 30 of 30 and pass.
});

// ---------- row 3 ----------
test('GT15 row 3 is NOTE when no link writer ran, and PASS with a writer, old PRs and no escape (breaks if the writer flag is ignored)', () => {
  assert.equal(rowOf(rowsOneToFour(inputs()), 3).status, 'PASS');
  assert.equal(rowOf(rowsOneToFour(inputs({ linkWriterRan: false })), 3).status, 'NOTE');
});

test('GT16 row 3 is NOTE when a counted PR merged less than 30 days before now (29 days 23 hours), and not NOTE at exactly 30 days (breaks if the line is off by one)', () => {
  const at = (ms) => new Date(NOW - ms).toISOString();
  const young = rowsOneToFour(inputs({ pairs: [pair(), pair({ pr: 9000102, head: head(2), mergedAt: at(30 * DAY - 3_600_000) })] }));
  assert.equal(rowOf(young, 3).status, 'NOTE');
  const exact = rowsOneToFour(inputs({ pairs: [pair(), pair({ pr: 9000102, head: head(2), mergedAt: at(30 * DAY) })], lastMergeAt: at(30 * DAY) }));
  assert.equal(rowOf(exact, 3).status, 'PASS');
});

test('GT17 row 3 is NOTE when the last merge of the counted set is younger than 30 days, even if every listed PR is old (breaks if only the pair dates are read)', () => {
  assert.equal(rowOf(rowsOneToFour(inputs()), 3).status, 'PASS');
  const young = new Date(NOW - 5 * DAY).toISOString();
  assert.equal(rowOf(rowsOneToFour(inputs({ lastMergeAt: young })), 3).status, 'NOTE');
});

test('GT18 row 3 fails when an old counted PR has an escape linked to a CLI-only finding (breaks if escapes are not summed)', () => {
  assert.equal(rowOf(rowsOneToFour(inputs()), 3).status, 'PASS');
  const r3 = rowOf(rowsOneToFour(inputs({ pairs: [pair(), pair({ pr: 9000102, head: head(2), escapes: 1 })] })), 3);
  assert.equal(r3.status, 'FAIL');
});

// ---------- row 4 ----------
test('GT19 row 4 passes at 60 labels with TPR and TNR of 0.80 or more in two families, and fails or notes below that (breaks if a floor or a family is dropped)', () => {
  const row4 = (cal) => rowOf(rowsOneToFour(inputs({ judgeCalibration: cal })), 4);
  assert.equal(row4(CAL_OK).status, 'PASS');
  assert.equal(row4(CAL_OK).n, 60);
  assert.notEqual(row4({ ...CAL_OK, n: 59 }).status, 'PASS');
  assert.equal(row4({ ...CAL_OK, byFamily: { ...CAL_OK.byFamily, 'grok-4.7': { tpr: 0.9, tnr: 0.79 } } }).status, 'FAIL');
  assert.equal(row4({ ...CAL_OK, byFamily: { ...CAL_OK.byFamily, opus: { tpr: 0.79, tnr: 0.9 } } }).status, 'FAIL');
  assert.notEqual(row4({ n: 80, byFamily: { opus: { tpr: 0.9, tnr: 0.9 } } }).status, 'PASS');
  assert.notEqual(row4(null).status, 'PASS');
});

// ---------- main ----------
test('GT20 main prints rows 1 to 4 with status and source, names an uncovered band, and exits 0 even when a row fails', () => {
  const given = inputs({ ...engineSample(30, 20), linkWriterRan: false });
  const want = rowsOneToFour(given);
  assert.equal(rowOf(want, 2).status, 'FAIL');
  const out = [];
  const code = main([], { out: (s) => out.push(String(s)), loadInputs: () => given, now: () => NOW });
  assert.equal(code, 0);
  const lines = out.join('').split('\n');
  for (const r of want) {
    assert.ok(lines.some((l) => l.includes(r.source) && l.includes(r.status) && l.includes(String(r.row))), `row ${r.row}`);
  }
  const text = out.join('');
  assert.match(text, /LOW/);
  assert.match(text, /HIGH/); // the band the sample does not cover
});

// ---------- re-audit plan, CLI-only Majors, inputs file (GT21 to GT24) ----------
test('GT21 reauditPlan lists every stored stream with the read-audit argv; a head with no stream is listed as missing and has no plan entry (breaks if a missing head is planned, or a second stream is dropped)', () => {
  const streams = { h1: 's1.gz', h2: ['s2a.gz', 's2b.gz'], h3: null, h4: [] };
  const got = reauditPlan({ strictHeads: ['h1', 'h2', 'h3', 'h4'], streamPathOf: (h) => streams[h], statePath: 'lane-reaudit.jsonl' });
  assert.deepEqual(got.plan.map((p) => [p.head, p.streamPath]), [['h1', 's1.gz'], ['h2', 's2a.gz'], ['h2', 's2b.gz']]);
  assert.deepEqual(got.plan[0].argv, ['s1.gz', '--kind', 'cli-gate', '--head', 'h1', '--state', 'lane-reaudit.jsonl']);
  assert.deepEqual(got.missing, ['h3', 'h4']);
  const bare = reauditPlan({ strictHeads: ['h1'], streamPathOf: () => 's1.gz' });
  assert.deepEqual(bare.plan[0].argv, ['s1.gz', '--kind', 'cli-gate', '--head', 'h1']);
  assert.deepEqual(reauditPlan({ strictHeads: [], streamPathOf: () => 'x' }), { plan: [], missing: [] });
});

test('GT22 cliOnlyMajors keeps the Majors with no engine match (a Critical too, and one that waits for a judge) and drops a matched one and every Minor (breaks if a matched finding, or a Minor, stays in)', () => {
  const cr = [
    { id: 'matched', file: 'a.mjs', start: 10, end: 10, sev: 'major' },
    { id: 'alone', file: 'b.mjs', start: 5, end: 5, sev: 'major' },
    { id: 'minor', file: 'b.mjs', start: 9, end: 9, sev: 'minor' },
    { id: 'nit', file: 'b.mjs', start: 20, end: 20, sev: 'nitpick' },
    { id: 'critical', file: 'd.mjs', start: 1, end: 1, sev: 'critical' },
    { id: 'judge', file: 'c.mjs', start: 90, end: 90, sev: 'major' },
  ];
  const eng = [{ id: 'e1', file: 'a.mjs', start: 10, end: 10, sev: 'major' }, { id: 'e2', file: 'c.mjs', start: 1, end: 1, sev: 'minor' }];
  assert.deepEqual(cliOnlyMajors(cr, eng).map((f) => f.id).sort(), ['alone', 'critical', 'judge']);
  assert.deepEqual(cliOnlyMajors([], eng), []);
});

test('GT23 defaultLoadInputs reads the --inputs file with the injected reader; labels come from the file, else from labelFile (breaks if the path is wrong, or the inline labels lose to labelFile)', () => {
  const seen = [];
  const readFile = (f) => { seen.push(f); return JSON.stringify({ pairs: [], bands: { h: 'LOW' }, labelFile: 'labels.jsonl', labels: [{ findingId: 'inline' }] }); };
  const readLines = () => { throw new Error('the labelFile must not be read when labels are inline'); };
  const got = defaultLoadInputs(['--other', 'x', '--inputs', 'in.json'], { readFile, readLines });
  assert.deepEqual(seen, ['in.json']);
  assert.deepEqual(got.labels, [{ findingId: 'inline' }]);
  assert.deepEqual(got.bands, { h: 'LOW' });
  const fromFile = defaultLoadInputs(['--inputs', 'in.json'], { readFile: () => '{"pairs":[],"labelFile":"labels.jsonl"}', readLines: (f) => (f === 'labels.jsonl' ? [{ findingId: 'f1' }] : []) });
  assert.deepEqual(fromFile.labels, [{ findingId: 'f1' }]);
  assert.deepEqual(defaultLoadInputs(['--inputs', 'in.json'], { readFile: () => '{"pairs":[]}' }).labels, []);
});

test('GT24 a missing --inputs flag or a bad inputs file throws, and main then prints nothing to out and returns 2 (breaks if a bad file reads as empty inputs)', () => {
  assert.deepEqual(defaultLoadInputs(['--inputs', 'in.json'], { readFile: () => '{"pairs":[]}' }).pairs, []);
  assert.throws(() => defaultLoadInputs([], { readFile: () => '{}' }), /--inputs/);
  assert.throws(() => defaultLoadInputs(['--inputs'], { readFile: () => '{}' }), /--inputs/);
  assert.throws(() => defaultLoadInputs(['--inputs', 'in.json'], { readFile: () => '{not json' }));
  assert.throws(() => defaultLoadInputs(['--inputs', 'in.json'], { readFile: () => { throw new Error('ENOENT'); } }), /ENOENT/);
  const out = [];
  const err = [];
  assert.equal(main(['--inputs', 'in.json'], { out: (s) => out.push(s), err: (s) => err.push(s), readFile: () => '{not json', now: () => NOW }), 2);
  assert.deepEqual(out, []);
  assert.match(err.join(''), /usage/);
});

test('GT25 only rows of the scored judgeVersion count: a finding with a v-old row and no row of the scored version for one family is unlabeled, not scored on the old label (breaks if newestLabels reads rows of every version)', () => {
  const pairs = [pair({ head: head(1), cliOnlyMajors: ['a1'] })];
  const old = { findingId: 'a1', by: 'grok-4.7', verdict: 'real', judgeVersion: 'jv-old', labeledAt: '2026-12-02T00:00:00.000Z' };
  const mixed = [lab('a1', 'opus', 'noise'), old];
  const r1 = rowOf(rowsOneToFour(inputs({ pairs, labels: mixed })), 1);
  assert.equal(r1.unlabeled, 1, 'the old grok row is not a label of this version');
  assert.equal(r1.byBand.LOW.events, 0, 'the old real verdict does not make an event');
  const none = rowOf(rowsOneToFour(inputs({ pairs, labels: cliLabels('a1', 'real', 'real'), judgeVersion: 'jv-other' })), 1);
  assert.equal(none.unlabeled, 1, 'rows of another version give no verdict at all');
  const full = rowOf(rowsOneToFour(inputs({ pairs, labels: [...mixed, lab('a1', 'grok-4.7', 'noise')] })), 1);
  assert.equal(full.unlabeled, 0, 'both rows of the scored version give a verdict');
});

test('GT26 with no judgeVersion named the gate scores the lane version, two-family-v4 (breaks if the default is dropped and every version counts)', () => {
  const pairs = [pair({ head: head(1), cliOnlyMajors: ['a1'] })];
  const v4 = (by, verdict) => ({ findingId: 'a1', by, verdict, judgeVersion: 'two-family-v4', labeledAt: '2026-12-01T00:00:00.000Z' });
  const r1 = rowOf(rowsOneToFour(inputs({ pairs, judgeVersion: undefined, labels: [v4('opus', 'noise'), v4('grok-4.7', 'noise'), lab('a1', 'grok-4.7', 'real')] })), 1);
  assert.equal(r1.unlabeled, 0);
  assert.equal(r1.byBand.LOW.events, 0, 'both v4 rows say noise; the jv-test row is not read');
});

test('GT27 row 4 is NOTE when the calibration has no label count or a count that is not a number (breaks if undefined < 60 reads as "not short", so a bar row passes vacuously)', () => {
  const byFamily = CAL_OK.byFamily;
  for (const cal of [{ byFamily }, { n: '60', byFamily }, { n: null, byFamily }, { n: NaN, byFamily }]) {
    assert.equal(rowOf(rowsOneToFour(inputs({ judgeCalibration: cal })), 4).status, 'NOTE', JSON.stringify(cal));
  }
  assert.equal(rowOf(rowsOneToFour(inputs({ judgeCalibration: { n: 60, byFamily } })), 4).status, 'PASS');
});

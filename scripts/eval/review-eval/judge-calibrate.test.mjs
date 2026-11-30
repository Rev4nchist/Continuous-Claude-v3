// Tests for judge-calibrate.mjs (re-judge-calibrate): TPR, TNR, bootstrap CI and Rogan-Gladen for the Opus judge, per rubric, per family and per slice.
// No model, no Cursor, no ledger file, no network: runJudge, the ledger and every file are fakes. The ids are made up (f1, f2 ...). They name no real PR.
// How it can fail, and the test that catches it:
//   a rate with a zero denominator is NaN or 0, not null                                  -> JC1 (rates)
//   TPR and TNR are swapped, or tp and fn are counted the wrong way                       -> JC2 (confusion, rates)
//   Rogan-Gladen divides by zero, or runs when sens + spec <= 1, or is not clamped         -> JC3, JC4
//   a cell under 60 labels is gating, or the 60 border is off by one                      -> JC5
//   a slice with no negatives shows a TNR number, or is gating                            -> JC6
//   the seeded and the real slice are pooled in the slice view                            -> JC7
//   an unclear or failed judge answer counts as noise, or is dropped without a count      -> JC8
//   the CI ignores the clusters (rows of one PR are taken as independent)                 -> JC9
//   a served model that is not Opus 5.5 (or missing) is trusted, or is not listed         -> JC10
//   the report lacks n or byFamily (the names cli-gate row 4 reads), or the version tags  -> JC11
//   the default run calls the judge, or writes a file                                     -> JC12
//   the dry-run text or the Cursor-run arithmetic is wrong                                -> JC13
//   --run without JUDGE_CALIBRATE_RUN_OK=1 calls the judge                                -> JC14
//   the 7th call of the Chicago day is made, the 6th is refused, or the count is wrong    -> JC15 (a row of another purpose or day must not count)
//   a judged row is judged again, or a verdict row is not written after each call         -> JC16
//   a served-model fault of a real run is hidden or counted as a verdict                  -> JC17
//   the report is not written to the default path, or it leaks the pair text              -> JC18
//   a bad flag, a bad row or a duplicate id runs on, or the error shows row content       -> JC19
//   the module reaches a Cursor path, or judgeRows calls anything but the injected judge  -> JC20, JC31
//   round 2 (critic review):
//   a per-rate Rogan-Gladen 'corrected' rate is reported, or correctedPrevalence is wrong -> JC21
//   a family under 60 labels or with a null rate keeps real numbers in byFamily (row 4)   -> JC22
//   --rows, --verdicts and --out share a path, or --out leaves .claude/cache/e2e          -> JC23
//   the day count runs outside the ledger lock, or a busy lock does not stop the run      -> JC24
//   a verdict from a wrong served model stays done, or a number servedModel throws        -> JC25, JC26
//   a truncated verdict line breaks the read, or an append glues onto it                  -> JC27
//   a PR id and a row id collide as one cluster, or one cluster gates                     -> JC28
//   coverage (judged, unclear, unjudged) is missing from a cell                           -> JC29
//   a flag value that starts with -- is taken as a value                                  -> JC30
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rowsOneToFour } from './cli-gate.mjs';
import { appendText, calibrate, confusion, joinVerdicts, main, rates, rogenGladen } from './judge-calibrate.mjs';

// ---------- fixtures ----------
const NOW = Date.parse('2026-12-03T02:00:00Z'); // 20:00 in Chicago: the Chicago day is 2026-12-02, the UTC day is 12-03
const ROOT = path.resolve('/fake/repo');
const E2E = path.join(ROOT, '.claude', 'cache', 'e2e');
const HUNK = 'SECRET-HUNK-TEXT-9f3';
const OPUS = 'claude-opus-5-5';

/** A joined row (a calibration row with its judge verdict). truth is real or noise. */
function row(id, { family = 'opus', rubric = 'false-positive', slice = 'real', truth, verdict, pr, served = OPUS, effort = 'high', version = 'jv1' }) {
  return { id, family, rubric, slice, truth, pair: { hunk: HUNK, eng: { title: 't', body: 'b' } }, ...(pr ? { pr } : {}), verdict, servedModel: served, effort, judgeVersion: version };
}

/** tp true positives, fn misses, tn true negatives, fp false alarms, for one family and slice. */
function cell({ tp = 0, fn = 0, tn = 0, fp = 0 }, o = {}) {
  const tag = `${o.family ?? 'opus'}-${o.slice ?? 'real'}-${o.rubric ?? 'false-positive'}-${o.salt ?? ''}`;
  const out = [];
  const add = (k, n, truth, verdict) => { for (let i = 0; i < n; i += 1) out.push(row(`${tag}-${k}${i}`, { ...o, truth, verdict })); };
  add('tp', tp, 'real', 'real'); add('fn', fn, 'real', 'noise'); add('tn', tn, 'noise', 'noise'); add('fp', fp, 'noise', 'real');
  return out;
}

const REAL_JSON = JSON.stringify({ sameIssue: 'no', real: 'real', confidence: 4, reason: 'r' });
const envelope = (inner) => JSON.stringify({ type: 'result', result: inner });
const OK_RES = (extra = {}) => ({ ok: true, stdout: envelope(REAL_JSON), servedModel: OPUS, ...extra });

/** A calibration row as the input file holds it (no verdict). */
const input = (id, o = {}) => ({ id, family: 'opus', rubric: 'false-positive', slice: 'real', truth: 'real', pair: { hunk: HUNK, eng: { title: 't', body: 'b' } }, ...o });
const ledgerRow = (id, o = {}) => ({ phase: 'start', id, ts: new Date(NOW).toISOString(), purpose: 'eval-judge', ...o });
const jsonl = (rows) => `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`;

/** Every main() test goes through here: nothing reaches the real judge, the real ledger or the disk. */
function harness({ rows = [], verdicts = null, ledger = [], runJudge, env = {}, lockResult, verdictsText = null } = {}) {
  const h = { calls: [], appended: [], written: [], events: [], outText: '', errText: '' };
  const files = { 'rows.jsonl': jsonl(rows), ...(verdictsText !== null ? { 'verdicts.jsonl': verdictsText } : verdicts ? { 'verdicts.jsonl': jsonl(verdicts) } : {}) };
  h.runJudge = runJudge ?? (async (prompt) => { h.calls.push(prompt); return OK_RES(); });
  h.deps = {
    out: (s) => { h.outText += s; }, err: (s) => { h.errText += s; }, env, now: () => NOW,
    readFile: (f) => { if (!(f in files)) throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); return files[f]; },
    runJudge: async (prompt, ...rest) => h.runJudge(prompt, ...rest),
    ledger: () => { h.events.push('ledger-read'); return ledger; },
    ledgerFile: 'ledger.jsonl', repoRoot: ROOT,
    withLock: (f, fn) => { h.events.push('lock-enter'); if (lockResult) return lockResult; try { return fn(); } finally { h.events.push('lock-exit'); } },
    append: (f, text) => { h.appended.push({ f, text }); },
    writeFile: (f, text) => { h.written.push({ f, text }); },
  };
  return h;
}
const RUN_ENV = { JUDGE_CALIBRATE_RUN_OK: '1' };

// ---------- pure functions ----------
test('JC1 a rate with a zero denominator is null, never NaN or 0 (breaks if rates divides without the guard)', () => {
  const r = rates({ tp: 0, fn: 0, tn: 3, fp: 1 });
  assert.equal(r.tpr, null);
  assert.equal(r.nPos, 0);
  assert.equal(r.tnr, 0.75);
  const r2 = rates({ tp: 2, fn: 2, tn: 0, fp: 0 });
  assert.equal(r2.tnr, null);
  assert.equal(r2.tpr, 0.5);
  assert.deepEqual(rates({ tp: 0, fn: 0, tn: 0, fp: 0 }), { tpr: null, tnr: null, nPos: 0, nNeg: 0 });
});

test('JC2 confusion counts real-truth rows into tp or fn and noise-truth rows into tn or fp (breaks if the pairs are swapped)', () => {
  const rows = [...cell({ tp: 3, fn: 1, tn: 4, fp: 2 })];
  assert.deepEqual(confusion(rows), { tp: 3, fn: 1, tn: 4, fp: 2 });
  assert.deepEqual(rates(confusion(rows)), { tpr: 0.75, tnr: 4 / 6, nPos: 4, nNeg: 6 });
});

test('JC3 Rogan-Gladen corrects with (apparent + spec - 1) / (sens + spec - 1) and refuses sens + spec <= 1 (breaks if the guard or the formula changes)', () => {
  assert.ok(Math.abs(rogenGladen(0.8, 0.9, 0.9) - (0.8 + 0.9 - 1) / (0.9 + 0.9 - 1)) < 1e-12);
  assert.equal(rogenGladen(0.8, 0.5, 0.5), null); // sum is exactly 1: divide by zero
  assert.equal(rogenGladen(0.8, 0.6, 0.4), null);
  assert.equal(rogenGladen(0.8, 0.3, 0.4), null); // sum below 1: a flipped sign
  assert.equal(rogenGladen(null, 0.9, 0.9), null); // no rate to correct
});

test('JC4 Rogan-Gladen clamps to [0, 1] (breaks if the clamp is removed)', () => {
  assert.equal(rogenGladen(0.99, 0.9, 0.9), 1);
  assert.equal(rogenGladen(0.05, 0.9, 0.9), 0);
});

// ---------- the report ----------
test('JC5 a cell under 60 labels is notGating with a reason, and 60 gates (breaks if the threshold moves)', () => {
  const big = calibrate(cell({ tp: 30, fn: 5, tn: 25, fp: 4 })); // 64 labels
  assert.equal(big.cells['false-positive/opus/real'].notGating, false);
  const under = calibrate(cell({ tp: 30, fn: 5, tn: 20, fp: 4 })); // 59 labels
  const c = under.cells['false-positive/opus/real'];
  assert.equal(c.n, 59);
  assert.equal(c.notGating, true);
  assert.match(c.reason, /fewer than 60 labels/);
  const edge = calibrate(cell({ tp: 30, fn: 5, tn: 21, fp: 4 })); // 60 labels
  assert.equal(edge.cells['false-positive/opus/real'].notGating, false);
});

test('JC6 a slice with no negatives gives TNR null and the reason "no negatives in slice", and does not gate (breaks if a negative is invented or the slice gates)', () => {
  const rep = calibrate(cell({ tp: 70 }, { slice: 'seeded' }));
  const s = rep.bySlice.seeded;
  assert.equal(s.tpr, 1);
  assert.equal(s.tnr, null);
  assert.equal(s.tnrReason, 'no negatives in slice');
  assert.equal(s.notGating, true);
  assert.match(s.reason, /no negatives in slice/);
  assert.equal(Number.isNaN(s.tnr), false);
});

test('JC7 the seeded slice and the real slice are reported apart (breaks if bySlice pools them)', () => {
  const rows = [...cell({ tp: 40 }, { slice: 'seeded' }), ...cell({ fn: 20, tn: 20, fp: 20 }, { slice: 'real' })];
  const rep = calibrate(rows);
  assert.equal(rep.bySlice.seeded.tpr, 1);
  assert.equal(rep.bySlice.seeded.n, 40);
  assert.equal(rep.bySlice.real.tpr, 0);
  assert.equal(rep.bySlice.real.tnr, 0.5);
  assert.equal(rep.bySlice.real.n, 60);
  assert.equal(rep.gateViews.realOnly.n, 60);
  assert.equal(rep.gateViews.pooled.n, 100);
  assert.equal(rep.gateViews.seededOnly.n, 40);
});

test('JC8 an unclear verdict or a missing verdict is kept out of the counts and shown as its own number (breaks if unclear counts as noise)', () => {
  const rows = [...cell({ tp: 2, tn: 2 }), row('u1', { truth: 'noise', verdict: 'unclear' }), row('u2', { truth: 'real', verdict: 'unclear' }), row('m1', { truth: 'real', verdict: null })];
  const rep = calibrate(rows);
  assert.equal(rep.n, 4);
  assert.equal(rep.unclear, 2);
  assert.equal(rep.unjudged, 1);
  const c = rep.cells['false-positive/opus/real'];
  assert.equal(c.tnr, 1); // unclear on a noise row is not a hit and not a miss
  assert.equal(c.nNeg, 2);
});

test('JC9 the CI resamples clusters: 60 rows in 2 PRs give a wider CI than 60 independent rows (breaks if clusters are ignored)', () => {
  const independent = [...cell({ tp: 15, fn: 15 }, { salt: 'a' }), ...cell({ tn: 15, fp: 15 }, { salt: 'b' })];
  const clustered = [
    ...cell({ tp: 30 }, { salt: 'c' }).map((r) => ({ ...r, pr: 'f1' })), ...cell({ fn: 30 }, { salt: 'd' }).map((r) => ({ ...r, pr: 'f2' })),
    ...cell({ tn: 30 }, { salt: 'e' }).map((r) => ({ ...r, pr: 'f3' })), ...cell({ fp: 30 }, { salt: 'f' }).map((r) => ({ ...r, pr: 'f4' })),
  ];
  const wide = calibrate(clustered).cells['false-positive/opus/real'].tprCI;
  const narrow = calibrate(independent).cells['false-positive/opus/real'].tprCI;
  assert.ok(wide.hi - wide.lo > narrow.hi - narrow.lo + 0.2, `wide ${wide.hi - wide.lo} narrow ${narrow.hi - narrow.lo}`);
  assert.ok(narrow.lo <= 0.5 && 0.5 <= narrow.hi);
  assert.deepEqual(calibrate(independent).cells['false-positive/opus/real'].tprCI, narrow); // a fixed seed: the same data gives the same bounds
});

test('JC10 a served model that is not Opus 5.5, or is missing, is listed as a fault and its verdict is not scored (breaks if joinVerdicts trusts any model)', () => {
  const inputRows = ['f1', 'f2', 'f3', 'f4'].map((id) => input(id));
  const verdicts = [
    { id: 'f1', verdict: 'real', judgeVersion: 'jv1', servedModel: OPUS, effort: 'high' },
    { id: 'f2', verdict: 'real', judgeVersion: 'jv1', servedModel: 'claude-opus-4-1', effort: 'high' },
    { id: 'f3', verdict: 'real', judgeVersion: 'jv1', effort: 'high' },
    { id: 'f4', verdict: null, error: 'served-model', servedModel: 'claude-sonnet-4-5', judgeVersion: 'jv1', effort: 'high' },
  ];
  const { rows, faults } = joinVerdicts(inputRows, verdicts);
  assert.deepEqual(faults.map((f) => f.id).sort(), ['f2', 'f3', 'f4']);
  assert.equal(faults.find((f) => f.id === 'f3').servedModel, null);
  assert.equal(faults.find((f) => f.id === 'f2').servedModel, 'claude-opus-4-1');
  const rep = calibrate(rows, { faults });
  assert.equal(rep.n, 1);
  assert.equal(rep.faults.length, 3);
  assert.equal(rep.cells['false-positive/opus/real'].nPos, 1);
});

test('JC11 the report has n and byFamily with tpr and tnr, the version tags, the served model and the effort (breaks if a name changes) and cli-gate row 4 reads it', () => {
  const rows = [...cell({ tp: 54, fn: 6, tn: 54, fp: 6 }, { family: 'opus' }), ...cell({ tp: 54, fn: 6, tn: 54, fp: 6 }, { family: 'grok-4.7' })];
  const rep = calibrate(rows);
  assert.equal(rep.n, 240);
  assert.equal(rep.byFamily.opus.tpr, 0.9);
  assert.equal(rep.byFamily['grok-4.7'].tnr, 0.9);
  assert.deepEqual(rep.servedModel, [OPUS]);
  assert.deepEqual(rep.effort, ['high']);
  assert.deepEqual(rep.judgeVersion, ['jv1']);
  const gate = rowsOneToFour({ pairs: [], labels: [], judgeVersion: 'x', bands: {}, now: NOW, linkWriterRan: true, lastMergeAt: '2026-01-01T00:00:00Z', judgeCalibration: rep });
  assert.equal(gate.find((r) => r.row === 4).status, 'PASS');
  assert.equal(gate.find((r) => r.row === 4).n, 240);
});

// ---------- main ----------
test('JC12 the default run is a dry run: runJudge is called 0 times, nothing is written, exit 0 (breaks if --run is not needed)', async () => {
  const h = harness({ rows: [input('f1'), input('f2')] });
  const code = await main(['--rows', 'rows.jsonl'], h.deps);
  assert.equal(code, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.appended.length, 0);
  assert.equal(h.written.length, 0);
  assert.match(h.outText, /dry run: nothing written, no model called/);
});

test('JC13 the dry run prints the Cursor-run count (20 missing grok labels -> 2 batches of 10; opus labels are not a Cursor run) and the judge slot line (breaks if the arithmetic or the text changes, or if opus counts as a Cursor run)', async () => {
  const real = (family, n) => Array.from({ length: n }, (_, i) => input(`${family}-${i}`, { family, slice: 'real' }));
  const rows = [...real('opus', 25), ...real('grok-4.7', 40), ...real('composer-2.5', 60), input('s1', { slice: 'seeded' })]; // a seeded row is not a real label
  const verdicts = [{ id: 'opus-0', verdict: 'real', judgeVersion: 'jv1', servedModel: OPUS, effort: 'high' }];
  const ledger = [ledgerRow('a'), ledgerRow('b'), ledgerRow('c', { purpose: 'other' }), ledgerRow('d', { ts: '2026-12-01T12:00:00Z' })];
  const h = harness({ rows, verdicts, ledger });
  const code = await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl'], h.deps);
  assert.equal(code, 0);
  assert.match(h.outText, /^Cursor runs needed: 2 \(cap 25\)$/m);
  assert.match(h.outText, /^judge calls needed: 125, slot today: used 2 of 6 \(ledger count of purpose eval-judge for today\)$/m);
  const empty = harness({ rows: [input('x1')] });
  await main(['--rows', 'rows.jsonl'], empty.deps);
  assert.match(empty.outText, /^Cursor runs needed: 12 \(cap 25\)$/m); // 0 labels: 6 batches each for grok and composer; opus is no Cursor run
});

test('JC14 --run without JUDGE_CALIBRATE_RUN_OK=1 exits 2 and calls nothing (breaks if the env check is dropped)', async () => {
  for (const env of [{}, { JUDGE_CALIBRATE_RUN_OK: '0' }, { JUDGE_CALIBRATE_RUN_OK: 'yes' }]) {
    const h = harness({ rows: [input('f1')], env });
    const code = await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps);
    assert.equal(code, 2);
    assert.equal(h.calls.length, 0);
    assert.equal(h.appended.length, 0);
    assert.match(h.errText, /JUDGE_CALIBRATE_RUN_OK=1/);
  }
});

test('JC15 the 6th call of the Chicago day is allowed and the 7th is refused with exit 3; other purposes and other days do not count (breaks if the limit moves or the filter is dropped)', async () => {
  const rows = ['f1', 'f2', 'f3'].map((id) => input(id));
  const four = [ledgerRow('a'), ledgerRow('b'), ledgerRow('c'), ledgerRow('d')];
  const h = harness({ rows, ledger: four, env: RUN_ENV });
  const code = await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps);
  assert.equal(code, 3);
  assert.equal(h.calls.length, 2); // 4 used: the 5th and the 6th calls run, the 7th is refused
  assert.equal(h.appended.length, 2);
  const three = harness({ rows: rows.slice(0, 2), ledger: four.slice(0, 3), env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], three.deps), 0);
  assert.equal(three.calls.length, 2); // 3 used: the 4th and the 5th run
  const six = harness({ rows, ledger: [...four, ledgerRow('e'), ledgerRow('f')], env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], six.deps), 3);
  assert.equal(six.calls.length, 0);
  const noise = [ledgerRow('p', { purpose: 'other' }), ledgerRow('q', { ts: '2026-12-01T12:00:00Z' }), ledgerRow('r', { phase: 'end' }), ledgerRow('s', { purpose: 'other' }), ledgerRow('t', { ts: '2026-12-01T01:00:00Z' }), ledgerRow('u', { ts: '2026-12-02T05:30:00Z' })]; // u: Chicago 12-01 23:30, UTC 12-02: must not count
  const other = harness({ rows: rows.slice(0, 2), ledger: noise, env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], other.deps), 0);
  assert.equal(other.calls.length, 2);
});

test('JC16 a row that has a verdict is not judged again, and each call writes one verdict row at once (breaks if resume is dropped or the write waits)', async () => {
  const rows = ['f1', 'f2', 'f3'].map((id) => input(id));
  const verdicts = [{ id: 'f1', verdict: 'noise', judgeVersion: 'jv1', servedModel: OPUS, effort: 'high' }];
  const h = harness({ rows, verdicts, env: RUN_ENV });
  let appendedBeforeSecondCall = null;
  h.runJudge = async (prompt) => { h.calls.push(prompt); if (h.calls.length === 2) appendedBeforeSecondCall = h.appended.length; return OK_RES(); };
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 0);
  assert.equal(h.calls.length, 2);
  assert.equal(appendedBeforeSecondCall, 1);
  const rowsWritten = h.appended.map((a) => JSON.parse(a.text));
  assert.deepEqual(rowsWritten.map((r) => r.id), ['f2', 'f3']);
  assert.equal(h.appended[0].f, 'verdicts.jsonl');
  assert.equal(rowsWritten[0].verdict, 'real');
  assert.equal(rowsWritten[0].servedModel, OPUS);
  assert.equal(rowsWritten[0].effort, 'high');
  assert.ok(rowsWritten[0].judgeVersion);
  assert.match(h.outText, /judge calls made: 2/);
});

test('JC17 a served-model failure of a run is written as an error row, listed as a fault in the report, and not scored (breaks if the failure is hidden or counted)', async () => {
  const h = harness({ rows: [input('f1'), input('f2')], env: RUN_ENV });
  h.runJudge = async (prompt) => {
    h.calls.push(prompt);
    return h.calls.length === 1 ? { ok: false, reason: 'served-model', servedModel: 'claude-opus-4-1', stdout: '' } : OK_RES();
  };
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run', '--out', '.claude/cache/e2e/out.json'], h.deps), 0);
  const first = JSON.parse(h.appended[0].text);
  assert.equal(first.verdict, null);
  assert.equal(first.error, 'served-model');
  assert.equal(first.servedModel, 'claude-opus-4-1');
  const rep = JSON.parse(h.written.find((w) => w.f === path.join(E2E, 'out.json')).text);
  assert.deepEqual(rep.faults.map((f) => f.id), ['f1']);
  assert.equal(rep.n, 1);
  assert.match(h.outText, /faults: 1/);
});

test('JC18 the report goes to .claude/cache/e2e/<Chicago date>-re-judge-calibrate.json by default and holds no pair text (breaks if the path changes or a row is spread into the report)', async () => {
  const h = harness({ rows: [input('f1')], env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 0);
  const rep = h.written.find((w) => w.f.endsWith('-re-judge-calibrate.json'));
  assert.ok(rep, 'no report written');
  assert.equal(rep.f, path.join(E2E, '2026-12-02-re-judge-calibrate.json')); // the Chicago day (12-02), not the UTC day (12-03)
  assert.ok(!rep.text.includes(HUNK));
  assert.ok(!h.outText.includes(HUNK));
  assert.equal(JSON.parse(rep.text).servedModel[0], OPUS);
});

test('JC19 a bad flag, a bad row, a duplicate id or a real run with no --verdicts exits 2 and the message shows no row content (breaks if validation is dropped)', async () => {
  const run = async (argv, rows, env = {}) => { const h = harness({ rows, env }); const code = await main(argv, h.deps); return { code, err: h.errText }; };
  assert.equal((await run(['--bogus'], [])).code, 2);
  assert.equal((await run([], [])).code, 2);
  assert.equal((await run(['--rows', 'rows.jsonl'], [input('f1', { family: 'opus-9' })])).code, 2);
  assert.equal((await run(['--rows', 'rows.jsonl'], [input('f1', { rubric: 'nope' })])).code, 2);
  assert.equal((await run(['--rows', 'rows.jsonl'], [input('f1', { slice: 'x' })])).code, 2);
  assert.equal((await run(['--rows', 'rows.jsonl'], [input('f1', { truth: 'unclear' })])).code, 2);
  const dup = await run(['--rows', 'rows.jsonl'], [input('f1'), input('f1')]);
  assert.equal(dup.code, 2);
  assert.match(dup.err, /duplicate id/);
  const noV = await run(['--rows', 'rows.jsonl', '--run'], [input('f1')], RUN_ENV);
  assert.equal(noV.code, 2);
  const leak = await run(['--rows', 'rows.jsonl'], [input('f1', { slice: 'x', pair: { hunk: HUNK } })]);
  assert.ok(!leak.err.includes(HUNK));
  assert.ok(!leak.err.includes('"x"'));
});

test('JC20 the module imports no Cursor path: the import list is exact, the source has no Cursor call, and a real run calls only the injected judge (breaks if an import or a Cursor call is added)', async () => {
  const src = readFileSync(fileURLToPath(new URL('./judge-calibrate.mjs', import.meta.url)), 'utf8');
  assert.ok(!/cursor-review|runCursor|cursor-agent/i.test(src.replace(/Cursor runs needed/g, '')));
  const specs = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]).sort();
  const allowed = ['node:fs', 'node:path', 'node:url', '../../github/lib/file-lock.mjs', '../../lib/headless.mjs', './bootstrap.mjs', './judge.mjs', './label-two-family.mjs', './rubrics/rubric-lint.mjs'].sort();
  assert.deepEqual(specs, allowed);
  const h = harness({ rows: [input('f1'), input('f2')], env: RUN_ENV });
  const poison = () => { throw new Error('a Cursor or label path was called'); };
  for (const k of ['runCursor', 'cursor', 'judge', 'runLabels', 'realDeps', 'label']) h.deps[k] = poison;
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 0);
  assert.equal(h.calls.length, 2); // only the injected runJudge ran
});

// ---------- round 2 ----------
test('JC21 correctedPrevalence is Rogan-Gladen of the judge real-rate with the judge own TPR and TNR; there is no per-rate corrected and no label flag (breaks if the formula or the inputs change)', async () => {
  const c = calibrate(cell({ tp: 27, fn: 3, tn: 56, fp: 14 })).bySlice.real; // prevalence 0.3, TPR 0.9, TNR 0.8
  assert.ok(Math.abs(c.apparentRealRate - 0.41) < 1e-12);
  assert.ok(Math.abs(c.correctedPrevalence - 0.3) < 1e-12);
  assert.equal('corrected' in c, false);
  assert.equal(calibrate(cell({ tp: 10, fn: 40, tn: 30, fp: 20 })).bySlice.real.correctedPrevalence, null); // TPR + TNR = 0.8 <= 1
  assert.equal(calibrate(cell({ tp: 70 }, { slice: 'seeded' })).bySlice.seeded.correctedPrevalence, null); // TNR is null
  for (const flag of ['--label-sens', '--label-spec']) {
    const h = harness({ rows: [input('f1')] });
    assert.equal(await main(['--rows', 'rows.jsonl', flag, '0.9'], h.deps), 2);
  }
});

test('JC22 a family under 60 labels, or with a null rate, has tpr null and tnr null in byFamily with its reason, so cli-gate row 4 fails it (breaks if byFamily keeps the real numbers)', () => {
  const rows = [...cell({ tp: 45, fn: 5, tn: 45, fp: 5 }, { family: 'opus' }), ...cell({ tp: 1, tn: 1 }, { family: 'grok-4.7' }), ...cell({ tp: 70 }, { family: 'composer-2.5' })];
  const rep = calibrate(rows);
  assert.equal(rep.byFamily.opus.tpr, 0.9);
  assert.equal(rep.byFamily.opus.notGating, false);
  const grok = rep.byFamily['grok-4.7'];
  assert.equal(grok.tpr, null);
  assert.equal(grok.tnr, null);
  assert.equal(grok.notGating, true);
  assert.match(grok.reason, /fewer than 60 labels/);
  assert.equal(grok.observed.tpr, 1); // the measured value stays visible
  const comp = rep.byFamily['composer-2.5'];
  assert.equal(comp.tpr, null); // 70 labels but no negatives: both rates are blanked
  assert.match(comp.reason, /no negatives in slice/);
  const gate = rowsOneToFour({ pairs: [], labels: [], judgeVersion: 'x', bands: {}, now: NOW, linkWriterRan: true, lastMergeAt: '2026-01-01T00:00:00Z', judgeCalibration: rep });
  assert.equal(gate.find((r) => r.row === 4).status, 'FAIL');
  assert.equal(rep.gateViews.pooled.byFamily['grok-4.7'].tpr, null);
});

test('JC23 equal paths among --rows, --verdicts and --out exit 2, and --out outside .claude/cache/e2e exits 2, with nothing written and no call (breaks if either check is dropped)', async () => {
  const same = path.join(E2E, 'x.jsonl');
  const confine = /\.claude\/cache\/e2e/;
  const refused = [
    [['--rows', 'a.jsonl', '--verdicts', './a.jsonl', '--run'], /same path/],
    [['--rows', same, '--verdicts', 'v.jsonl', '--out', same, '--run'], /same path/],
    [['--rows', 'rows.jsonl', '--verdicts', same, '--out', same, '--run'], /same path/],
    [['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--out', path.resolve('/elsewhere/out.json'), '--run'], confine],
    [['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--out', '../out.json', '--run'], confine],
    [['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--out', '.claude/cache/e2e/../../x.json', '--run'], confine],
    [['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--out', '.claude/cache/e2e', '--run'], confine],
  ];
  for (const [argv, why] of refused) {
    const h = harness({ rows: [input('f1')], env: RUN_ENV });
    assert.equal(await main(argv, h.deps), 2, argv.join(' '));
    assert.match(h.errText.replace(/\\/g, '/'), why);
    assert.equal(h.calls.length + h.appended.length + h.written.length, 0);
  }
  const ok = harness({ rows: [input('f1')], env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--out', '.claude/cache/e2e/sub/ok.json', '--run'], ok.deps), 0);
  assert.equal(ok.written[0].f, path.join(E2E, 'sub', 'ok.json'));
});

test('JC24 a real run counts the day inside the ledger lock; a busy lock stops it with exit 2; a dry run takes no lock (breaks if the count leaves the lock)', async () => {
  const h = harness({ rows: [input('f1')], ledger: [ledgerRow('a')], env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 0);
  assert.deepEqual(h.events, ['lock-enter', 'ledger-read', 'lock-exit']);
  assert.equal(h.calls.length, 1);
  const busy = harness({ rows: [input('f1')], env: RUN_ENV, lockResult: { ok: false, reason: 'lock' } });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], busy.deps), 2);
  assert.equal(busy.calls.length, 0);
  assert.match(busy.errText, /lock/);
  const dry = harness({ rows: [input('f1')] });
  assert.equal(await main(['--rows', 'rows.jsonl'], dry.deps), 0);
  assert.deepEqual(dry.events, ['ledger-read']);
});

test('JC25 a verdict row from a wrong served model is pending again, and stays a fault until a good answer replaces it (breaks if resume trusts any verdict row)', async () => {
  const bad = { id: 'f1', verdict: 'real', judgeVersion: 'jv1', servedModel: 'claude-opus-4-1', effort: 'high' };
  const good = { id: 'f2', verdict: 'real', judgeVersion: 'jv1', servedModel: OPUS, effort: 'high' };
  const dry = harness({ rows: [input('f1'), input('f2')], verdicts: [bad, good] });
  await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl'], dry.deps);
  assert.match(dry.outText, /judge calls needed: 1,/);
  const again = harness({ rows: [input('f1'), input('f2')], verdicts: [bad, good], env: RUN_ENV });
  again.runJudge = async (p) => { again.calls.push(p); return { ok: false, reason: 'served-model', servedModel: 'claude-sonnet-4-5', stdout: '' }; };
  await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run', '--out', '.claude/cache/e2e/a.json'], again.deps);
  assert.equal(again.calls.length, 1);
  assert.deepEqual(JSON.parse(again.written[0].text).faults.map((f) => f.id), ['f1']);
  const fixed = harness({ rows: [input('f1'), input('f2')], verdicts: [bad, good], env: RUN_ENV });
  await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], fixed.deps);
  const rep = JSON.parse(fixed.written[0].text);
  assert.equal(rep.faults.length, 0);
  assert.equal(rep.n, 2);
});

test('JC26 a servedModel that is not a string is treated as missing: a fault, never a throw (breaks if servedMatches gets the raw value)', async () => {
  const { rows, faults } = joinVerdicts([input('f1'), input('f2')], [{ id: 'f1', verdict: 'real', servedModel: 42 }, { id: 'f2', verdict: 'real', servedModel: { a: 1 } }]);
  assert.deepEqual(faults.map((f) => [f.id, f.servedModel, f.reason]), [['f1', null, 'served model missing'], ['f2', null, 'served model missing']]);
  assert.equal(rows.every((r) => r.verdict === null), true);
  const h = harness({ rows: [input('f1')], verdicts: [{ id: 'f1', verdict: 'real', servedModel: 42 }] });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl'], h.deps), 0);
  assert.match(h.outText, /judge calls needed: 1,/);
});

test('JC27 a truncated last verdict line is skipped and counted, an old cut line in the middle is too (the run never dead-ends), and an append starts a new line when the file does not end in one (breaks if either guard is dropped)', async () => {
  const text = `${jsonl([{ id: 'f1', verdict: 'real', servedModel: OPUS }])}{"id":"f2","verd`;
  const h = harness({ rows: [input('f1'), input('f2')], verdictsText: text });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl'], h.deps), 0);
  assert.match(h.outText, /judge calls needed: 1,/);
  assert.match(h.outText, /verdict lines skipped: 1/);
  const mid = harness({ rows: [input('f1'), input('f2')], verdictsText: `{"id":"f1","ve\n${jsonl([{ id: 'f2', verdict: 'real', servedModel: OPUS }])}` });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl'], mid.deps), 0);
  assert.match(mid.outText, /judge calls needed: 1,/);
  assert.match(mid.outText, /verdict lines skipped: 1/);
  const badRows = harness({ rows: [input('f1')] });
  badRows.deps.readFile = () => '{"id":"f1","fam\n';
  assert.equal(await main(['--rows', 'rows.jsonl'], badRows.deps), 2); // a cut line in the ROWS file is an error
  const dir = mkdtempSync(path.join(os.tmpdir(), 'jc-test-'));
  try {
    const f = path.join(dir, 'v.jsonl');
    writeFileSync(f, '{"id":"f1","verdict":"real"}\n{"id":"f2","ver');
    appendText(f, '{"id":"f3","verdict":"noise"}\n');
    const lines = readFileSync(f, 'utf8').split('\n');
    assert.equal(lines[1], '{"id":"f2","ver');
    assert.equal(JSON.parse(lines[2]).id, 'f3');
    appendText(f, '{"id":"f4"}\n');
    assert.equal(readFileSync(f, 'utf8').includes('\n\n'), false); // a file that ends in a newline gets no blank line
    appendText(path.join(dir, 'sub', 'new.jsonl'), '{"id":"f5"}\n'); // a new file in a new folder
    assert.equal(readFileSync(path.join(dir, 'sub', 'new.jsonl'), 'utf8'), '{"id":"f5"}\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('JC28 a PR id and a row id do not collide as one cluster, and a cell with one cluster is notGating with "under 2 clusters" (breaks if the key has no kind prefix or the check is dropped)', () => {
  const mixed = [row('x', { truth: 'real', verdict: 'real' }), ...Array.from({ length: 59 }, (_, i) => ({ ...row(`m${i}`, { truth: i % 2 ? 'real' : 'noise', verdict: i % 2 ? 'real' : 'noise' }), pr: 'x' }))];
  const c = calibrate(mixed).cells['false-positive/opus/real'];
  assert.equal(c.n, 60);
  assert.equal(c.clusters, 2);
  assert.equal(c.notGating, false);
  const one = calibrate(Array.from({ length: 70 }, (_, i) => ({ ...row(`o${i}`, { truth: i % 2 ? 'real' : 'noise', verdict: i % 2 ? 'real' : 'noise' }), pr: 'p1' }))).cells['false-positive/opus/real'];
  assert.equal(one.clusters, 1);
  assert.equal(one.notGating, true);
  assert.match(one.reason, /under 2 clusters/);
});

test('JC29 each cell has coverage { judged, unclear, unjudged, total }; unclear stays out of the rate denominators (breaks if coverage is missing or counts the wrong rows)', () => {
  const rows = [...cell({ tp: 2, tn: 2 }), row('u1', { truth: 'noise', verdict: 'unclear' }), row('u2', { truth: 'real', verdict: 'unclear' }), row('m1', { truth: 'real', verdict: null })];
  const rep = calibrate(rows);
  assert.deepEqual(rep.cells['false-positive/opus/real'].coverage, { judged: 4, unclear: 2, unjudged: 1, total: 7 });
  assert.deepEqual(rep.bySlice.real.coverage, { judged: 4, unclear: 2, unjudged: 1, total: 7 });
  assert.equal(rep.cells['false-positive/opus/real'].tpr, 1);
});

test('JC30 a flag value that starts with -- is a usage error, exit 2, no call (breaks if parseArgs takes the next flag as a value)', async () => {
  for (const argv of [['--rows', '--run'], ['--rows', 'rows.jsonl', '--out', '--run'], ['--rows', 'rows.jsonl', '--verdicts', '--run'], ['--rows', 'rows.jsonl', '--verdicts']]) {
    const h = harness({ rows: [input('f1')], env: RUN_ENV });
    assert.equal(await main(argv, h.deps), 2, argv.join(' '));
    assert.equal(h.calls.length + h.appended.length + h.written.length, 0);
  }
});

test('JC31 the shared headless cap stops the run with exit 3, writes no row for the capped call and does not count it in "judge calls made" (breaks if made counts before the cap check)', async () => {
  const h = harness({ rows: ['f1', 'f2', 'f3'].map((id) => input(id)), env: RUN_ENV });
  h.runJudge = async (p) => { h.calls.push(p); return h.calls.length === 1 ? OK_RES() : { ok: false, reason: 'cap' }; };
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 3);
  assert.equal(h.calls.length, 2);
  assert.equal(h.appended.length, 1);
  assert.match(h.outText, /judge calls made: 1\b/);
  assert.match(h.outText, /stopped: cap/);
  const first = harness({ rows: [input('f1')], env: RUN_ENV });
  first.runJudge = async (p) => { first.calls.push(p); return { ok: false, reason: 'cap' }; };
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], first.deps), 3);
  assert.match(first.outText, /judge calls made: 0\b/);
  assert.equal(first.appended.length, 0);
});

test('JC32 a second run that logs judge calls during this run counts: the day count is read again under the lock before each later call (breaks if the count is read once at the start)', async () => {
  const ledger = [];
  const h = harness({ rows: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map((id) => input(id)), ledger, env: RUN_ENV });
  h.runJudge = async (p) => {
    h.calls.push(p);
    if (h.calls.length === 1) for (const id of ['x1', 'x2', 'x3', 'x4', 'x5']) ledger.push(ledgerRow(id)); // another process logs five calls now
    return OK_RES();
  };
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 3);
  assert.equal(h.calls.length, 2); // 5 foreign + this run's own 1 = 6 after call 1 would pass 6 on a 3rd call: call 2 is the 6th, call 3 is refused
  assert.equal(h.appended.length, 2);
  assert.match(h.outText, /stopped: cap/);
  assert.equal(h.events.filter((e) => e === 'lock-enter').length, 3); // the start count, then one re-read before call 2 and one before call 3; none before call 1
});

test('JC34 only rows of the gate rubric are judged; rows of other rubrics stay unjudged and the dry report counts them by rubric (breaks if pendingRows takes any rubric)', async () => {
  const rows = [input('g1'), input('g2'), input('m1', { rubric: 'missed-bug' }), input('m2', { rubric: 'missed-bug' }), input('s1', { rubric: 'severity' })];
  const dry = harness({ rows });
  assert.equal(await main(['--rows', 'rows.jsonl'], dry.deps), 0);
  assert.match(dry.outText, /^judge calls needed: 2, slot today/m);
  assert.match(dry.outText, /^rows left unjudged, rubric is not false-positive: 3 \(missed-bug 2, severity 1\)$/m);
  const clean = harness({ rows: [input('g1')] });
  await main(['--rows', 'rows.jsonl'], clean.deps);
  assert.doesNotMatch(clean.outText, /left unjudged/);
  const run = harness({ rows, env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], run.deps), 0);
  assert.equal(run.calls.length, 2);
  assert.equal(run.appended.length, 2);
});

test('JC33 a busy ledger lock at a later count stops the run with exit 2 and keeps the rows it wrote (breaks if a busy re-read is read as a number or ignored)', async () => {
  const h = harness({ rows: ['f1', 'f2', 'f3'].map((id) => input(id)), env: RUN_ENV });
  const open = h.deps.withLock;
  let n = 0;
  h.deps.withLock = (f, fn) => { n += 1; return n === 1 ? open(f, fn) : { ok: false, reason: 'lock' }; };
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 2);
  assert.equal(h.calls.length, 1);
  assert.equal(h.appended.length, 1);
  assert.match(h.outText, /stopped: lock/);
});

test('JC35 a judge that logs its own call in the ledger, as the real runJudge does, stops the run after one local call (breaks if neither the own tally nor the ledger count raises the day count after a call)', async () => {
  const ledger = ['x1', 'x2', 'x3', 'x4', 'x5'].map((id) => ledgerRow(id)); // five calls of the day are already logged
  const h = harness({ rows: ['f1', 'f2', 'f3'].map((id) => input(id)), ledger, env: RUN_ENV });
  h.runJudge = async (p) => { h.calls.push(p); ledger.push(ledgerRow(`own${h.calls.length}`)); return OK_RES(); }; // the real call writes its start row
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 3);
  assert.equal(h.calls.length, 1); // 5 logged + 1 local = 6: the 2nd call would be the 7th
  assert.equal(h.appended.length, 1);
  assert.match(h.outText, /stopped: cap/);
});

test('JC36 a run that crosses Chicago midnight counts the new day from its own ledger rows: the old day count does not stop it (breaks if the tally keeps the old day maximum)', async () => {
  const BEFORE = Date.parse('2026-12-03T05:59:00Z'); // 23:59 in Chicago, day 2026-12-02
  const AFTER = Date.parse('2026-12-03T06:01:00Z'); // 00:01 in Chicago, day 2026-12-03
  const ledger = ['x1', 'x2', 'x3', 'x4', 'x5'].map((id) => ledgerRow(id, { ts: new Date(BEFORE).toISOString() })); // five calls of the old day
  const h = harness({ rows: ['f1', 'f2', 'f3', 'f4'].map((id) => input(id)), ledger, env: RUN_ENV });
  let clock = BEFORE;
  h.deps.now = () => clock;
  h.runJudge = async (p) => { h.calls.push(p); if (h.calls.length === 1) clock = AFTER; return OK_RES(); }; // the first call ends after midnight
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 0);
  assert.equal(h.calls.length, 4); // call 1 was the 6th of the old day; calls 2 to 4 are the 1st to 3rd of the new day
  assert.equal(h.appended.length, 4);
  assert.match(h.outText, /stopped: no/);
});

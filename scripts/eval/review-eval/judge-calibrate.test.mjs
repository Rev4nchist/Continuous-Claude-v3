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
//   the module reaches a Cursor path                                                      -> JC20
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rowsOneToFour } from './cli-gate.mjs';
import { calibrate, confusion, joinVerdicts, main, rates, rogenGladen } from './judge-calibrate.mjs';

// ---------- fixtures ----------
const NOW = Date.parse('2026-12-02T18:00:00Z'); // noon in Chicago: the Chicago day is 2026-12-02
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
function harness({ rows = [], verdicts = null, ledger = [], runJudge, env = {} } = {}) {
  const h = { calls: [], appended: [], written: [], outText: '', errText: '' };
  const files = { 'rows.jsonl': jsonl(rows), ...(verdicts ? { 'verdicts.jsonl': jsonl(verdicts) } : {}) };
  h.runJudge = runJudge ?? (async (prompt) => { h.calls.push(prompt); return OK_RES(); });
  h.deps = {
    out: (s) => { h.outText += s; }, err: (s) => { h.errText += s; }, env, now: () => NOW,
    readFile: (f) => { if (!(f in files)) throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); return files[f]; },
    runJudge: async (prompt, ...rest) => h.runJudge(prompt, ...rest),
    ledger: () => ledger,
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

test('JC13 the dry run prints the Cursor-run count (35 missing real labels -> 4 batches of 10) and the judge slot line (breaks if the arithmetic or the text changes)', async () => {
  const real = (family, n) => Array.from({ length: n }, (_, i) => input(`${family}-${i}`, { family, slice: 'real' }));
  const rows = [...real('opus', 25), ...real('grok-4.7', 60), ...real('composer-2.5', 60), input('s1', { slice: 'seeded' })]; // a seeded row is not a real label
  const verdicts = [{ id: 'opus-0', verdict: 'real', judgeVersion: 'jv1', servedModel: OPUS, effort: 'high' }];
  const ledger = [ledgerRow('a'), ledgerRow('b'), ledgerRow('c', { purpose: 'other' }), ledgerRow('d', { ts: '2026-12-01T12:00:00Z' })];
  const h = harness({ rows, verdicts, ledger });
  const code = await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl'], h.deps);
  assert.equal(code, 0);
  assert.match(h.outText, /^Cursor runs needed: 4 \(cap 25\)$/m);
  assert.match(h.outText, /^judge calls needed: 145, slot today: used 2 of 6 \(ledger count of purpose eval-judge for today\)$/m);
  const empty = harness({ rows: [input('x1')] });
  await main(['--rows', 'rows.jsonl'], empty.deps);
  assert.match(empty.outText, /^Cursor runs needed: 18 \(cap 25\)$/m); // 0 labels in 3 families: 6 batches each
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
  const noise = [ledgerRow('p', { purpose: 'other' }), ledgerRow('q', { ts: '2026-12-01T12:00:00Z' }), ledgerRow('r', { phase: 'end' }), ledgerRow('s', { purpose: 'other' }), ledgerRow('t', { ts: '2026-12-01T01:00:00Z' })];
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
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run', '--out', 'out.json'], h.deps), 0);
  const first = JSON.parse(h.appended[0].text);
  assert.equal(first.verdict, null);
  assert.equal(first.error, 'served-model');
  assert.equal(first.servedModel, 'claude-opus-4-1');
  const rep = JSON.parse(h.written.find((w) => w.f === 'out.json').text);
  assert.deepEqual(rep.faults.map((f) => f.id), ['f1']);
  assert.equal(rep.n, 1);
  assert.match(h.outText, /faults: 1/);
});

test('JC18 the report goes to .claude/cache/e2e/<Chicago date>-re-judge-calibrate.json by default and holds no pair text (breaks if the path changes or a row is spread into the report)', async () => {
  const h = harness({ rows: [input('f1')], env: RUN_ENV });
  assert.equal(await main(['--rows', 'rows.jsonl', '--verdicts', 'verdicts.jsonl', '--run'], h.deps), 0);
  const rep = h.written.find((w) => w.f.endsWith('-re-judge-calibrate.json'));
  assert.ok(rep, 'no report written');
  assert.equal(rep.f.replace(/\\/g, '/'), '.claude/cache/e2e/2026-12-02-re-judge-calibrate.json');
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

test('JC20 the module imports no Cursor path (breaks if a cursor import or runCursor call is added)', () => {
  const src = readFileSync(fileURLToPath(new URL('./judge-calibrate.mjs', import.meta.url)), 'utf8');
  assert.ok(!/cursor-review|runCursor|cursor-agent/i.test(src.replace(/Cursor runs needed/g, '')));
});

// Tests for label-two-family.mjs (re-label-two-family). No model, no Cursor, no network, no real path: every outside call is a fake.
// The PR numbers are made up (9000001 and up). They name no real set.
// How it can fail, and the test that catches it:
//   a holdout or reserve PR is labelled (or a PR in no list counts as dev)         -> LT1, LT2, LT3, LT21 (assertDevPr drops a set; setOf not used)
//   the error text holds the PR id                                                 -> LT2
//   an engine finding gets a Grok label (the reviewer family judges itself)         -> LT4, LT5, LT22 (familiesFor sends engine to grok-4.7)
//   the prompt names the source, the engine, CodeRabbit, the CLI or a label         -> LT7 (buildPrompt adds a field that leaks)
//   the prompt drops the file, line, text or hunk                                   -> LT6
//   the tie rule leans the wrong way                                                -> LT8, LT9, LT10
//   a row has no judgeVersion, or the lane writes an escape file                    -> LT12, LT13, LT25
//   a write replaces or drops an older row                                          -> LT14
//   report counts a one-label finding, or mixes engine into the CLI figure          -> LT15, LT16
//   the run cap counts another session, or counts a non-start line, or is off by 1  -> LT17, LT18, LT23, LT26
//   a batch holds more than 10, or two families                                     -> LT19, LT20, LT24
//   a holdout PR reaches a model before the refusal                                 -> LT21
//   the command line runs for real without --run and LABEL_RUN_OK=1, or writes in a dry run -> LT27, LT28
//   the command line labels a holdout or reserve PR                                 -> LT29
//   a reply line is read for an unknown item or an invalid word, or the second line for an item wins -> LT30
//   a Cursor model outside the lane list, auto, or a fast variant is accepted       -> LT31
//   the batch prompt carries a finding id (a hint of the source)                    -> LT32
//   a score mixes two judgeVersions, or the prompt clips the hunk too short            -> LT37, LT38
//   a live PR is judged without its merge time or the dataset PR list (cut-date rule, Dave 2026-11-28) -> LT33, LT34
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertDevPr, batchPrompt, cutHunk, LABEL_CAP, LABEL_VERSION, makeCursorRunner, liveOf, buildPrompt, familiesFor, labelModelFor, labelRunsUsed, main, makeOpusJudge, parseBatchAnswer, planBatches, readLabels, refuseAtCap, report, runLabels, verdictOf, writeLabel,
} from './label-two-family.mjs';

// ---------- fixtures ----------
const DEV = 9000001;
const RESERVE_AND_EXCLUDED = 9000002;
const RESERVE = 9000003;
const HOLDOUT = 9000004; // in no list: dataset.setOf calls a PR in no list a holdout
const CFG = { holdoutExclude: [DEV, RESERVE_AND_EXCLUDED], reserve: [{ pr: RESERVE, answerKeySource: 'x' }, { pr: RESERVE_AND_EXCLUDED, answerKeySource: 'x' }] };
const NOW = Date.parse('2026-12-01T10:00:00Z');
const SESSION = 'review-label';

const finding = (over = {}) => ({
  id: 'f1', pr: DEV, file: 'src/alpha/widget.mjs', line: 42, source: 'cli-only', sev: 'major',
  text: 'The loop reads one past the end of the buffer.', hunk: '@@ -40,3 +40,4 @@\n+  for (let i = 0; i <= buf.length; i += 1) {', ...over,
});
const lab = (a, b) => [{ by: 'opus', verdict: a }, { by: 'other', verdict: b }];

/** In-memory label store: only append and readLines exist, so a rewrite or a truncate cannot happen. */
function fakeStore() {
  const files = new Map();
  const calls = [];
  return {
    calls,
    append: (file, text) => { calls.push(file); files.set(file, `${files.get(file) ?? ''}${text}`); },
    readLines: (file) => (files.get(file) ?? '').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l)),
    text: (file) => files.get(file) ?? '',
    all: () => [...files.values()].flatMap((t) => t.split('\n')).filter((l) => l.trim() !== '').map((l) => JSON.parse(l)),
  };
}

/** Deps for runLabels. The fake Cursor runner adds a ledger start line, as the real runner does. */
function labelDeps(over = {}) {
  const store = fakeStore();
  const ledger = over.preload ?? [];
  const calls = { judge: [], cursor: [] };
  const answer = (req) => req.batch.map((b) => ({ findingId: b.findingId, verdict: 'real' }));
  const deps = {
    cfg: CFG, holdoutPrs: [], holdoutSource: 'test-dataset', sessionId: SESSION, judgeVersion: 'jv-test', now: () => NOW, append: store.append, readLines: store.readLines, ledger: () => ledger,
    judge: async (req) => { calls.judge.push(req); return answer(req); },
    runCursor: async (req) => { calls.cursor.push(req); ledger.push({ phase: 'start', sessionId: SESSION, id: `run-${ledger.length}` }); return answer(req); },
    ...over.deps,
  };
  return { deps, store, ledger, calls };
}

const starts = (n, sessionId = SESSION, from = 0) => Array.from({ length: n }, (_, i) => ({ phase: 'start', sessionId, id: `${sessionId}-${from + i}` }));
const FORBIDDEN = /engine|coderabbit|code rabbit|\bcli\b|cursor|opus|grok|composer|sonnet|claude/i;

// ---------- assertDevPr ----------
test('LT1 a dev PR passes; a holdout PR and a PR in no list throw (breaks if a set is dropped, or if "no list" counts as dev)', () => {
  assert.doesNotThrow(() => assertDevPr(DEV, CFG));
  assert.throws(() => assertDevPr(HOLDOUT, CFG), /holdout/);
});

test('LT2 a reserve PR throws, reserve wins over holdoutExclude, and the error text holds no PR id (breaks if the order of the checks changes, or the id leaks into a log)', () => {
  assert.doesNotThrow(() => assertDevPr(DEV, CFG));
  assert.throws(() => assertDevPr(RESERVE, CFG), /reserve/);
  assert.throws(() => assertDevPr(RESERVE_AND_EXCLUDED, CFG), /reserve/);
  for (const pr of [HOLDOUT, RESERVE]) {
    try { assertDevPr(pr, CFG); assert.fail('no throw'); } catch (e) { assert.doesNotMatch(String(e.message), new RegExp(String(pr))); }
  }
});

test('LT3 the injected setOf decides: only the answer dev passes; any other answer throws (breaks if the code calls the real setOf, or fails open on an unknown answer)', () => {
  const seen = [];
  const asDev = (pr, cfg) => { seen.push([pr, cfg]); return 'dev'; };
  assert.doesNotThrow(() => assertDevPr(HOLDOUT, CFG, asDev));
  assert.deepEqual(seen, [[HOLDOUT, CFG]]);
  assert.throws(() => assertDevPr(DEV, CFG, () => 'holdout'), /holdout/);
  assert.throws(() => assertDevPr(DEV, CFG, () => 'weird'), /dev|set/);
});

// ---------- familiesFor ----------
test('LT4 a CLI-only finding gets opus and grok-4.7', () => {
  assert.deepEqual(familiesFor(finding({ source: 'cli-only' })), ['opus', 'grok-4.7']);
});

test('LT5 an engine-only or both finding gets opus and composer-2.5, never grok-4.7; an unknown source throws (breaks if the engine family judges its own finding)', () => {
  for (const source of ['engine-only', 'both']) {
    const list = familiesFor(finding({ source }));
    assert.deepEqual(list, ['opus', 'composer-2.5']);
    assert.ok(!list.includes('grok-4.7'));
  }
  assert.throws(() => familiesFor(finding({ source: 'mystery' })), /source/);
});

// ---------- buildPrompt ----------
test('LT6 the prompt holds the file, the line, the finding text and the hunk text, and asks for real, noise or unclear', () => {
  const f = finding();
  const p = buildPrompt(f);
  for (const part of [f.file, String(f.line), f.text, f.hunk]) assert.ok(p.includes(part), part);
  assert.match(p, /real/);
  assert.match(p, /noise/);
  assert.match(p, /unclear/);
});

test('LT7 the prompt is blind: no engine, CodeRabbit, CLI, source, family or label words; the three sources give the same prompt (breaks if any finding field is copied into the prompt)', () => {
  const extra = { rationale: 'QQ-SECRET-MARK', priorLabels: [{ by: 'opus', verdict: 'noise' }], by: 'opus' };
  const prompts = ['cli-only', 'engine-only', 'both'].map((source) => buildPrompt(finding({ source, ...extra })));
  for (const p of prompts) {
    assert.doesNotMatch(p, FORBIDDEN);
    assert.ok(!p.includes('QQ-SECRET-MARK'));
    assert.ok(!p.includes('cli-only') && !p.includes('engine-only'));
  }
  assert.equal(prompts[0], prompts[1]);
  assert.equal(prompts[1], prompts[2]);
  assert.equal(prompts[0], buildPrompt(finding()));
});

// ---------- verdictOf ----------
test('LT8 CLI-only tie rule: real unless BOTH say noise; a split counts real (breaks if the rule needs both to say real)', () => {
  assert.equal(verdictOf(lab('real', 'real'), 'cli-only'), 'real');
  assert.equal(verdictOf(lab('real', 'noise'), 'cli-only'), 'real');
  assert.equal(verdictOf(lab('noise', 'real'), 'cli-only'), 'real');
  assert.equal(verdictOf(lab('noise', 'noise'), 'cli-only'), 'noise');
});

test('LT9 engine tie rule: real only when both say real; unclear is not noise (breaks if a split counts real, or unclear folds into noise)', () => {
  for (const source of ['engine-only', 'both']) {
    assert.equal(verdictOf(lab('real', 'real'), source), 'real');
    assert.notEqual(verdictOf(lab('real', 'noise'), source), 'real');
    assert.notEqual(verdictOf(lab('noise', 'real'), source), 'real');
    assert.equal(verdictOf(lab('real', 'unclear'), source), 'unclear');
    assert.equal(verdictOf(lab('noise', 'noise'), source), 'noise');
  }
});

test('LT10 a verdict needs exactly two labels (breaks if one label is enough, so a single noise label reads as "both noise")', () => {
  assert.equal(verdictOf(lab('real', 'real'), 'cli-only'), 'real');
  assert.throws(() => verdictOf([{ by: 'opus', verdict: 'noise' }], 'cli-only'), /two labels/);
  assert.throws(() => verdictOf([], 'engine-only'), /two labels/);
});

// ---------- writeLabel and readLabels ----------
const row = (over = {}) => ({ findingId: 'f1', by: 'opus', verdict: 'real', judgeVersion: 'jv-1', labeledAt: '2026-12-01T10:00:00.000Z', ...over });
const FILE = 'C:/fake/dir/label-two-family.labels.jsonl';

test('LT11 writeLabel appends one JSON line with the five fields, and readLabels returns the row', () => {
  const s = fakeStore();
  writeLabel(FILE, row(), s);
  const text = s.text(FILE);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['by', 'findingId', 'judgeVersion', 'labeledAt', 'verdict']);
  assert.deepEqual(readLabels(FILE, s), [row()]);
});

test('LT12 a row with no judgeVersion (empty, blank, missing, not text) is refused and nothing is written (breaks if the check is only "not undefined")', () => {
  const s = fakeStore();
  writeLabel(FILE, row(), s);
  for (const bad of ['', '   ', undefined, null, 2]) {
    assert.throws(() => writeLabel(FILE, row({ judgeVersion: bad }), s), /judgeVersion/);
  }
  assert.equal(s.all().length, 1);
});

test('LT13 the lane never writes an escape file: an escape file name is refused and nothing is written', () => {
  const s = fakeStore();
  writeLabel(FILE, row(), s);
  for (const f of ['C:/fake/gold/escapes.jsonl', 'C:/fake/escape-labels.jsonl', 'C:/fake/ESCAPE.json']) {
    assert.throws(() => writeLabel(f, row(), s), /escape/);
  }
  assert.deepEqual(s.calls, [FILE]);
});

test('LT14 the store is append-only: a second write for the same finding and labeller keeps the first line unchanged (breaks if a write dedupes or replaces)', () => {
  const s = fakeStore();
  writeLabel(FILE, row({ verdict: 'noise' }), s);
  const first = s.text(FILE);
  writeLabel(FILE, row({ verdict: 'real', judgeVersion: 'jv-2' }), s);
  assert.ok(s.text(FILE).startsWith(first));
  assert.deepEqual(readLabels(FILE, s).map((r) => r.verdict), ['noise', 'real']);
});

// ---------- report ----------
/** Two labels per finding. engine: opus + composer-2.5. CLI: opus + grok-4.7. */
function pairRows(prefix, other, pairs) {
  return pairs.flatMap(([a, b], i) => [row({ findingId: `${prefix}${i}`, by: 'opus', verdict: a }), row({ findingId: `${prefix}${i}`, by: other, verdict: b })]);
}
const ENGINE_PAIRS = [['real', 'real'], ['real', 'real'], ['real', 'noise'], ['noise', 'noise'], ['noise', 'noise']];
const CLI_PAIRS = [['real', 'real'], ['real', 'noise'], ['noise', 'noise'], ['noise', 'real'], ['real', 'real']];

test('LT15 report gives n, agreement and kappa over all findings, and the same three for the engine findings (breaks if the engine figure is the pooled one)', () => {
  const rows = [...pairRows('e', 'composer-2.5', ENGINE_PAIRS), ...pairRows('c', 'grok-4.7', CLI_PAIRS)];
  const got = report(rows);
  assert.equal(got.n, 10);
  assert.ok(Math.abs(got.agreement - 0.7) < 1e-12, String(got.agreement));
  assert.ok(Math.abs(got.kappa - 0.4) < 1e-12, String(got.kappa));
  assert.equal(got.engine.n, 5);
  assert.ok(Math.abs(got.engine.agreement - 0.8) < 1e-12, String(got.engine.agreement));
  assert.ok(Math.abs(got.engine.kappa - 8 / 13) < 1e-12, String(got.engine.kappa));
});

test('LT16 report counts only findings with two labels, and an empty list gives n 0 with null figures (breaks if a one-label finding counts, or if it divides by zero)', () => {
  const rows = [...pairRows('e', 'composer-2.5', ENGINE_PAIRS), ...pairRows('c', 'grok-4.7', CLI_PAIRS), row({ findingId: 'solo', by: 'opus', verdict: 'real' })];
  assert.equal(report(rows).n, 10);
  const none = report([]);
  assert.deepEqual([none.n, none.agreement, none.kappa, none.engine.n], [0, null, null, 0]);
});

// ---------- run cap ----------
test('LT17 labelRunsUsed counts start lines of the named session only (breaks if another session, or an end line, counts)', () => {
  const ledger = [...starts(20), ...starts(7, 'review-eval'), { phase: 'end', sessionId: SESSION, id: `${SESSION}-0` }, { phase: 'done', sessionId: SESSION, id: 'x' }];
  assert.equal(labelRunsUsed(ledger, SESSION), 20);
  assert.equal(labelRunsUsed(ledger, 'review-eval'), 7);
  assert.equal(labelRunsUsed([], SESSION), 0);
});

test('LT18 refuseAtCap: 19 of 20 is allowed, 20 throws, 21 throws, a custom cap is used (breaks if the test is > instead of >=)', () => {
  assert.doesNotThrow(() => refuseAtCap(LABEL_CAP - 1));
  assert.throws(() => refuseAtCap(LABEL_CAP), /cap/);
  assert.throws(() => refuseAtCap(LABEL_CAP + 1), /cap/);
  assert.doesNotThrow(() => refuseAtCap(4, 5));
  assert.throws(() => refuseAtCap(5, 5), /cap/);
  assert.equal(labelRunsUsed(starts(LABEL_CAP - 1), SESSION), LABEL_CAP - 1);
  assert.equal(labelRunsUsed(starts(LABEL_CAP), SESSION), LABEL_CAP);
});

// ---------- planBatches ----------
const mixed = () => [
  ...Array.from({ length: 12 }, (_, i) => finding({ id: `c${i}`, source: 'cli-only' })),
  ...Array.from({ length: 13 }, (_, i) => finding({ id: `e${i}`, source: i % 2 ? 'both' : 'engine-only' })),
];

test('LT19 planBatches gives groups of up to 10 of one family; grok gets only CLI-only findings, composer only engine ones (breaks if a family gets the other family\'s finding)', () => {
  const grok = planBatches(mixed(), 'grok-4.7');
  assert.deepEqual(grok.map((b) => b.length), [10, 2]);
  assert.ok(grok.flat().every((f) => f.id.startsWith('c')));
  const comp = planBatches(mixed(), 'composer-2.5');
  assert.deepEqual(comp.map((b) => b.length), [10, 3]);
  assert.ok(comp.flat().every((f) => f.id.startsWith('e')));
  assert.deepEqual(planBatches(mixed(), 'opus').map((b) => b.length), [10, 10, 5]);
});

test('LT20 planBatches: a custom size is used, an empty list gives no group, an unknown family throws', () => {
  assert.deepEqual(planBatches(mixed(), 'grok-4.7', 5).map((b) => b.length), [5, 5, 2]);
  assert.deepEqual(planBatches([], 'opus'), []);
  assert.throws(() => planBatches(mixed(), 'gpt-9'), /family/);
});

// ---------- runLabels ----------
test('LT21 a holdout PR in the list is refused before any call: no judge call, no Cursor run, no write (breaks if the check runs per batch, after the first call)', async () => {
  const ok = labelDeps();
  await runLabels({ findings: [finding({ id: 'd1' })], deps: ok.deps });
  assert.equal(ok.calls.judge.length, 1);
  const bad = labelDeps();
  await assert.rejects(runLabels({ findings: [finding({ id: 'd1' }), finding({ id: 'h1', pr: HOLDOUT })], deps: bad.deps }), /holdout/);
  assert.deepEqual([bad.calls.judge.length, bad.calls.cursor.length, bad.store.calls.length], [0, 0, 0]);
  const res = labelDeps();
  await assert.rejects(runLabels({ findings: [finding({ id: 'r1', pr: RESERVE })], deps: res.deps }), /reserve/);
  assert.deepEqual([res.calls.judge.length, res.calls.cursor.length, res.store.calls.length], [0, 0, 0]);
});

test('LT22 each finding gets a row from each family of familiesFor, with judgeVersion and labeledAt; an engine finding never gets grok; every prompt is blind', async () => {
  const fs = [finding({ id: 'c1' }), finding({ id: 'c2' }), finding({ id: 'e1', source: 'engine-only' }), finding({ id: 'b1', source: 'both' })];
  const { deps, store, calls } = labelDeps();
  const res = await runLabels({ findings: fs, deps });
  assert.equal(res.stopped, null);
  const by = (id) => store.all().filter((r) => r.findingId === id).map((r) => r.by).sort();
  assert.deepEqual(by('c1'), ['grok-4.7', 'opus']);
  assert.deepEqual(by('c2'), ['grok-4.7', 'opus']);
  assert.deepEqual(by('e1'), ['composer-2.5', 'opus']);
  assert.deepEqual(by('b1'), ['composer-2.5', 'opus']);
  assert.equal(res.written, 8);
  assert.ok(store.all().every((r) => r.judgeVersion === 'jv-test' && r.labeledAt === new Date(NOW).toISOString()));
  const grokIds = calls.cursor.filter((c) => c.family === 'grok-4.7').flatMap((c) => c.batch.map((b) => b.findingId));
  assert.deepEqual(grokIds.sort(), ['c1', 'c2']);
  const prompts = [...calls.judge, ...calls.cursor].flatMap((c) => c.batch.map((b) => b.prompt));
  assert.ok(prompts.length >= 8);
  for (const p of prompts) assert.doesNotMatch(p, FORBIDDEN);
});

test('LT23 the lane stops at the cap: with 19 runs used, one more Cursor run is made, then it stops cleanly and keeps the rows (breaks if the cap is checked once, or after the run)', async () => {
  const preload = [...starts(LABEL_CAP - 1), ...starts(25, 'review-eval-P6')];
  const fs = Array.from({ length: 25 }, (_, i) => finding({ id: `c${i}`, source: 'cli-only' }));
  const { deps, store, calls, ledger } = labelDeps({ preload });
  const res = await runLabels({ findings: fs, deps });
  assert.equal(res.stopped, 'cap');
  assert.equal(calls.cursor.length, 1);
  assert.equal(res.cursorRuns, 1);
  assert.equal(labelRunsUsed(ledger, SESSION), LABEL_CAP);
  assert.equal(store.all().filter((r) => r.by === 'grok-4.7').length, 10);
});

test('LT24 a Cursor batch holds up to 10 findings of one family: a mixed list never shares a batch across families', async () => {
  const { deps, calls } = labelDeps();
  const res = await runLabels({ findings: mixed(), deps });
  assert.equal(res.stopped, null);
  assert.ok(calls.cursor.length >= 4);
  for (const c of calls.cursor) {
    assert.ok(c.batch.length >= 1 && c.batch.length <= 10);
    const kinds = new Set(c.batch.map((b) => b.findingId[0]));
    assert.equal(kinds.size, 1);
    assert.equal(c.family === 'grok-4.7' ? 'c' : 'e', [...kinds][0]);
  }
});

test('LT25 the default label file is the lane\'s own: not an escape file and not under gold (breaks if rows go to an escape or answer-key path)', async () => {
  const { deps, store } = labelDeps();
  await runLabels({ findings: [finding({ id: 'c1' })], deps });
  assert.ok(store.calls.length > 0);
  for (const f of new Set(store.calls)) {
    assert.doesNotMatch(f, /escape/i);
    assert.doesNotMatch(f, /gold/i);
    assert.match(f, /label/);
  }
});

test('LT26 at the cap already (20 used) no Cursor run is made and the run stops cleanly (breaks if the first run is made before the cap check)', async () => {
  const { deps, calls } = labelDeps({ preload: starts(LABEL_CAP) });
  const res = await runLabels({ findings: [finding({ id: 'c1' })], deps });
  assert.equal(res.stopped, 'cap');
  assert.equal(calls.cursor.length, 0);
  assert.equal(res.cursorRuns, 0);
});

// ---------- command line, answers, models (LT27 to LT32) ----------
/** Deps for main. realDeps is a spy: a dry run or a refusal must never call it. */
function cliRun(findings, over = {}) {
  const out = [];
  const err = [];
  const spy = { real: 0 };
  const made = labelDeps();
  const deps = {
    out: (s) => out.push(String(s)), err: (s) => err.push(String(s)), readFile: () => JSON.stringify(findings), cfg: CFG, env: {},
    realDeps: async () => { spy.real += 1; return made.deps; }, holdoutPrs: [], ...over,
  };
  return { deps, out, err, spy, made };
}
const idle = (r) => r.spy.real === 0 && r.made.calls.judge.length === 0 && r.made.calls.cursor.length === 0 && r.made.store.calls.length === 0;
const THREE = () => [finding({ id: 'c1' }), finding({ id: 'c2' }), finding({ id: 'e1', source: 'engine-only' })];

test('LT27 main is a dry run by default: it prints the counts and writes nothing, calls no judge and no runner, even with LABEL_RUN_OK=1 (breaks if --run is not needed)', async () => {
  const r = cliRun(THREE());
  assert.equal(await main(['--findings', 'f.json'], r.deps), 0);
  const text = r.out.join('');
  assert.match(text, /dry run/);
  assert.match(text, /findings: 3/);
  assert.match(text, /grok-4\.7: 2 findings in 1 batch/);
  assert.match(text, /composer-2\.5: 1 findings in 1 batch/);
  assert.match(text, /Cursor runs needed: 2/);
  assert.ok(idle(r));
  const ok = cliRun(THREE(), { env: { LABEL_RUN_OK: '1' } });
  assert.equal(await main(['--findings', 'f.json'], ok.deps), 0);
  assert.ok(idle(ok));
});

test('LT28 --run without LABEL_RUN_OK=1 is refused and calls nothing; with both it runs and writes rows (breaks if the env check is "set" instead of "1", or is dropped)', async () => {
  const run = cliRun(THREE(), { env: { LABEL_RUN_OK: '1' } });
  assert.equal(await main(['--findings', 'f.json', '--run'], run.deps), 0);
  assert.ok(run.made.calls.judge.length > 0 && run.made.store.all().length > 0);
  for (const env of [{}, { LABEL_RUN_OK: '0' }, { LABEL_RUN_OK: 'yes' }, { LABEL_RUN_OK: '' }]) {
    const r = cliRun(THREE(), { env });
    assert.equal(await main(['--findings', 'f.json', '--run'], r.deps), 2, JSON.stringify(env));
    assert.match(r.err.join(''), /LABEL_RUN_OK/);
    assert.ok(idle(r));
  }
});

test('LT29 main refuses a holdout or reserve PR, for a dry run and for --run, and calls nothing (breaks if the check runs only for --run)', async () => {
  assert.equal(await main(['--findings', 'f.json'], cliRun(THREE()).deps), 0);
  for (const [pr, word] of [[HOLDOUT, /holdout/], [RESERVE, /reserve/]]) {
    const dry = cliRun([...THREE(), finding({ id: 'x', pr })]);
    assert.equal(await main(['--findings', 'f.json'], dry.deps), 2);
    assert.match(dry.err.join(''), word);
    const live = cliRun([...THREE(), finding({ id: 'x', pr })], { env: { LABEL_RUN_OK: '1' } });
    assert.equal(await main(['--findings', 'f.json', '--run'], live.deps), 2);
    assert.ok(idle(live));
  }
});

test('LT30 parseBatchAnswer maps item numbers to finding ids; an unknown item, an invalid word and a repeated item are skipped (breaks if the first line does not win, or a bad word is kept)', () => {
  const batch = [{ findingId: 'ZZ-1', prompt: 'p' }, { findingId: 'ZZ-2', prompt: 'p' }, { findingId: 'ZZ-3', prompt: 'p' }];
  assert.deepEqual(parseBatchAnswer('1: real\n3: noise\n2: unclear', batch), [
    { findingId: 'ZZ-1', verdict: 'real' }, { findingId: 'ZZ-3', verdict: 'noise' }, { findingId: 'ZZ-2', verdict: 'unclear' },
  ]);
  const got = parseBatchAnswer('1: real\n2: maybe\n7: noise\nItem 3: unclear\n1: noise\n0: real', batch);
  assert.deepEqual(got, [{ findingId: 'ZZ-1', verdict: 'real' }, { findingId: 'ZZ-3', verdict: 'unclear' }]);
  assert.deepEqual(parseBatchAnswer('no labels here', batch), []);
  assert.deepEqual(parseBatchAnswer(null, batch), []);
});

test('LT31 labelModelFor allows grok-4.7 and composer-2.5 only; auto, a fast variant and any other name are refused (breaks if the list grows or the fast check is dropped)', () => {
  assert.equal(labelModelFor('grok-4.7'), 'grok-4.7-high', 'the CLI has no bare grok-4.7 id');
  assert.equal(labelModelFor('composer-2.5'), 'composer-2.5');
  for (const bad of ['auto', 'Auto', 'grok-4.7-fast', 'composer-2.5-fast', 'grok-4.7-high', 'grok-4.7-high-fast', 'opus', 'gpt-9', '', undefined]) {
    assert.throws(() => labelModelFor(bad), /label-two-family/, String(bad));
  }
});

test('LT32 batchPrompt numbers the items, holds each prompt and the reply form, and holds no finding id (breaks if an id or a family name is copied into the text)', () => {
  const batch = [{ findingId: 'ZZ-SECRET-ID-1', prompt: 'PROMPT-ONE' }, { findingId: 'ZZ-SECRET-ID-2', prompt: 'PROMPT-TWO' }];
  const p = batchPrompt(batch);
  for (const part of ['PROMPT-ONE', 'PROMPT-TWO', 'Item 1', 'Item 2', 'real', 'noise', 'unclear']) assert.ok(p.includes(part), part);
  assert.ok(!p.includes('ZZ-SECRET-ID'));
  assert.doesNotMatch(p, FORBIDDEN);
});

// ---------- live PRs (cut-date rule) ----------
const cfgCut = { holdoutExclude: [], reserve: [], liveDev: { mergedOnOrBefore: '2026-11-28', timezone: 'America/Chicago' } };

test('LT33 the real setOf with live facts: a live PR merged before the cut passes; after the cut, in the dataset list, or with no merge time it throws (breaks if liveOf drops a fact)', () => {
  const live = (mergedAt, holdoutPrs = []) => liveOf({ mergedAt }, { holdoutPrs });
  assert.doesNotThrow(() => assertDevPr(9000500, cfgCut, undefined, live('2026-11-20T12:00:00Z')));
  assert.throws(() => assertDevPr(9000500, cfgCut, undefined, live('2026-12-01T12:00:00Z')), /holdout/);
  assert.throws(() => assertDevPr(9000500, cfgCut, undefined, live('2026-11-20T12:00:00Z', [9000500])), /holdout/);
  assert.throws(() => assertDevPr(9000500, cfgCut, undefined, live(undefined)), /holdout/);
});

test('LT34 runLabels hands setOf the merge time of each finding and the dataset PR list (breaks if runLabels calls setOf with two arguments)', async () => {
  const seen = [];
  const { deps } = labelDeps();
  deps.holdoutPrs = [9000600];
  deps.setOf = (pr, cfg, live) => { seen.push([pr, live]); return 'dev'; };
  await runLabels({ findings: [finding({ id: 'm1', mergedAt: '2026-11-20T12:00:00Z' })], deps });
  assert.deepEqual(seen[0][1], { mergedAt: '2026-11-20T12:00:00Z', holdoutPrs: [9000600] });
});

test('LT35 LT36 a real run needs the dataset PR list; a PR in the dataset file is refused as holdout, an unreadable file refuses (breaks if the list is skipped or fails open)', async () => {
  const noList = cliRun([finding({ id: 'c1' })], { holdoutPrs: undefined, env: { LABEL_RUN_OK: '1' } });
  assert.equal(await main(['--findings', 'f.json', '--run'], noList.deps), 2);
  assert.match(noList.err.join(''), /--dataset/);
  assert.ok(idle(noList));
  const inList = cliRun([finding({ id: 'c1' })], { holdoutPrs: undefined, env: { LABEL_RUN_OK: '1' }, setOf: undefined, cfg: { holdoutExclude: [], reserve: [], liveDev: { mergedOnOrBefore: '2026-11-28' } } });
  inList.deps.readFile = (f) => (f === 'ds.json' ? JSON.stringify({ prs: [{ pr: DEV }] }) : JSON.stringify([finding({ id: 'c1', mergedAt: '2026-11-01T12:00:00Z' })]));
  assert.equal(await main(['--findings', 'f.json', '--dataset', 'ds.json'], inList.deps), 2);
  assert.match(inList.err.join(''), /holdout/);
  const bad = cliRun([finding({ id: 'c1' })], { holdoutPrs: undefined });
  bad.deps.readFile = (f) => (f === 'ds.json' ? '{"nope":1}' : JSON.stringify([finding({ id: 'c1' })]));
  assert.equal(await main(['--findings', 'f.json', '--dataset', 'ds.json'], bad.deps), 2);
  assert.ok(idle(bad));
});

test('LT37 report never mixes two judgeVersions: with two in the rows it throws until one is named, then it counts only that version (breaks if a v1 row enters a v2 score)', () => {
  const pair = (id, version, v2 = 'real') => [row({ findingId: id, by: 'opus', verdict: 'real', judgeVersion: version }), row({ findingId: id, by: 'grok-4.7', verdict: v2, judgeVersion: version })];
  const rows = [...pair('a', 'jv-1'), ...pair('b', 'jv-2'), ...pair('c', 'jv-2')];
  assert.throws(() => report(rows), /judgeVersions/);
  assert.equal(report(rows, { judgeVersion: 'jv-2' }).n, 2);
  assert.equal(report(rows, { judgeVersion: 'jv-1' }).n, 1);
  assert.equal(report(pair('a', 'jv-1')).n, 1, 'one version in the rows needs no name');
});

test('LT38 the prompt keeps a hunk of 6000 characters whole (breaks if the clip goes back to 2000)', () => {
  const hunk = 'x'.repeat(6000);
  assert.ok(buildPrompt(finding({ id: 'h', hunk })).includes(hunk));
});

// ---------- v3: the cut hunk, the file batch, the version ----------
/** A diff hunk of n added lines, "@@ -0,0 +1,n @@", every body line carrying its own number: L1 ... Ln. Extra: lines to put in front as removed lines. */
const bigHunk = (n, pad = 0, removed = 0) => [`@@ -1,${removed} +1,${n} @@`, ...Array.from({ length: removed }, (_, i) => `-gone${i}`), ...Array.from({ length: n }, (_, i) => `+L${i + 1} ${'p'.repeat(pad)}`)].join('\n');

test('LT39 the prompt keeps 30 diff lines each side of the finding line and drops the rest (breaks if the cut is missing, off by one, or clips from the start)', () => {
  const p = buildPrompt(finding({ id: 'c', line: 100, hunk: bigHunk(200) }));
  for (const n of [70, 100, 130]) assert.ok(p.includes(`+L${n} `), `L${n}`);
  for (const n of [69, 131, 1, 200]) assert.ok(!p.includes(`+L${n} `), `L${n}`);
  assert.match(p, /@@ -1,0 \+1,200 @@/, 'the hunk header stays');
});

test('LT40 removed lines take no new-file number: the cut centres on the finding line, and a long hunk keeps the finding line (breaks if a "-" line counts, or the 8000 clip still drops the line)', () => {
  const p = buildPrompt(finding({ id: 'c', line: 40, hunk: bigHunk(100, 0, 20) }));
  assert.match(p, /\+L40\b/);
  assert.match(p, /\+L10\b/);
  assert.doesNotMatch(p, /\+L9\b/);
  assert.match(p, /\+L70\b/);
  assert.doesNotMatch(p, /\+L71\b/);
  const long = buildPrompt(finding({ id: 'c', line: 290, hunk: bigHunk(300, 120) }));
  assert.match(long, /\+L290 /, 'the finding line of a 36000 character hunk is in the prompt');
});

test('LT41 the cut at the edges: a finding near the start keeps lines 1 to 35; a line outside the hunk takes the nearest line; a text with no hunk header is kept whole (breaks if the window slides past the ends or a plain text is cut)', () => {
  const near = buildPrompt(finding({ id: 'c', line: 5, hunk: bigHunk(200) }));
  assert.match(near, /\+L1\b/);
  assert.match(near, /\+L35\b/);
  assert.doesNotMatch(near, /\+L36\b/);
  const out = buildPrompt(finding({ id: 'c', line: 9999, hunk: bigHunk(200) }));
  assert.match(out, /\+L200\b/);
  assert.equal(cutHunk('plain text, no header'), 'plain text, no header');
});

test('LT42 the Cursor batch goes in a file batch.md in the run folder and the command line is short, whatever the batch size (breaks if the prompt rides on the command line, or the file is written elsewhere)', async () => {
  const batch = Array.from({ length: 10 }, (_, i) => ({ findingId: `id${i}`, prompt: `BIGPROMPT${i} ${'z'.repeat(6000)}` }));
  let seen = null;
  const cursor = {
    resolveAgent: () => ({ cmd: 'fake-agent', prefixArgs: [] }), defaultLedgerPath: () => 'ledger.jsonl', reserveRun: () => ({ ok: true, id: 'r1' }), finishRun: () => {},
    buildAgentEnv: (e) => e, resultFromStream: () => JSON.stringify({ result: '1: real\n2: noise' }),
    runAgent: async ({ args, cwd }) => {
      const file = path.join(cwd, 'batch.md');
      seen = { args, existed: existsSync(file), body: existsSync(file) ? readFileSync(file, 'utf8') : '' };
      return { status: 0, stdout: 'x' };
    },
  };
  const out = await makeCursorRunner({ cursor, env: {}, ledgerPath: 'ledger.jsonl' })({ family: 'grok-4.7', batch });
  assert.ok(seen.existed, 'batch.md is in the run folder');
  assert.equal(seen.body, batchPrompt(batch));
  assert.ok(seen.args.join(' ').length < 2000, 'the command line is short');
  assert.ok(!seen.args.join(' ').includes('BIGPROMPT0'));
  assert.match(seen.args.at(-1), /batch\.md/);
  assert.deepEqual(out.map((o) => o.findingId), ['id0', 'id1']);
});

test('LT43 the judgeVersion of this prompt is two-family-v4 (breaks if v2 or v3 rows can join the v4 score)', () => {
  assert.equal(LABEL_VERSION, 'two-family-v4');
});

// ---------- v4: the finding body, blind ----------
const REASON = 'If a configured database URL uses postgres://, the scratch URL keeps its credentials, so the proof prints a password.';
const CLI_BODY = [
  '**`proof.mjs:41` does not mask `postgres://` passwords.**', '', '_⚠️ Potential issue_ | _🟠 Major_', '', REASON, '',
  '<details>', '<summary>📝 Committable suggestion</summary>', '', '```suggestion', 'const x = mask(url);', '```', '', '</details>', '',
  '<details>', '<summary>🤖 Prompt for AI agents</summary>', '', '```', 'Verify each finding against the current code.', '```', '', '</details>', '', '🤖 Generated with Claude Code',
].join('\n');
const ENGINE_BODY = ['### 🟠 Major: the proof prints a password', '', 'Severity: major | Confidence: 4/5', '', REASON, '', '— reviewed by the engine'].join('\n');
const SOURCE_MARKS = ['Potential issue', 'Major', 'Committable', 'Prompt for AI', 'suggestion', '🤖', '⚠️', '🟠', '📝', 'Generated with', 'Confidence', 'Severity', 'reviewed by', '<details', '```'];

test('LT44 the body goes in the prompt and keeps the reasoning (breaks if the body is dropped, so the model sees a title only)', () => {
  const p = buildPrompt(finding({ id: 'b', body: CLI_BODY }));
  assert.ok(p.includes('the scratch URL keeps its credentials'));
});

test('LT45 after the scrub neither a CLI-style nor an engine-style body shows its source: no severity tag, emoji header, suggestion block, agent prompt, sign-off (breaks if one marker survives)', () => {
  for (const body of [CLI_BODY, ENGINE_BODY]) {
    const p = buildPrompt(finding({ id: 'b', body }));
    for (const mark of SOURCE_MARKS) assert.ok(!p.includes(mark), `${mark} survived`);
    assert.ok(p.includes('the scratch URL keeps its credentials'));
  }
});

test('LT46 the same reasoning gives the same prompt whatever the source form of the body (breaks if the form of the prompt shows the source)', () => {
  assert.equal(buildPrompt(finding({ id: 'b', body: CLI_BODY, source: 'cli-only' })), buildPrompt(finding({ id: 'b', body: ENGINE_BODY, source: 'engine-only' })));
});

test('LT47 a long body is trimmed to the same limit for both forms (breaks if only one form is trimmed, or no limit holds)', () => {
  const long = `${REASON} ${'filler words. '.repeat(600)}`;
  const a = buildPrompt(finding({ id: 'b', body: `_⚠️ Potential issue_\n\n${long}` }));
  const b = buildPrompt(finding({ id: 'b', body: `Severity: major\n\n${long}` }));
  assert.equal(a, b);
  assert.ok(a.length < buildPrompt(finding({ id: 'b' })).length + 1700, 'the body adds at most about 1500 characters');
  assert.ok(a.includes(REASON));
});

test('LT48 the cut text never loses the finding line to the 8000 slice: 61 long lines shrink toward the finding line, never cut from the start (breaks if the slice drops the centre)', () => {
  const hunk = ['@@ -1,0 +1,200 @@', ...Array.from({ length: 200 }, (_, i) => `+L${i + 1} ${'q'.repeat(300)}`)].join('\n');
  const p = buildPrompt(finding({ id: 'c', line: 100, hunk }));
  assert.ok(p.includes('+L100 '), 'the finding line is in');
  assert.ok(p.includes('+L99 ') && p.includes('+L101 '), 'its neighbours are in');
  assert.ok(p.length < 8000 + 1500, 'the hunk fits the slice');
});

test('LT51 the scrub keeps a path that holds a tool name (.claude/hooks/x.ts) and an unclosed details block is dropped with bold marks (breaks if the path is mangled, or a half block survives)', () => {
  const p = buildPrompt(finding({ id: 'b', body: `The guard in .claude/hooks/src/x.ts skips **both** shapes.\n\n<details>\n<summary>Prompt for AI agents</summary>\nVerify it.` }));
  assert.ok(p.includes('.claude/hooks/src/x.ts'));
  assert.ok(!p.includes('<details') && !p.includes('Verify it') && !p.includes('**'));
  assert.ok(p.includes('skips both shapes'));
  assert.ok(!buildPrompt(finding({ id: 'b', body: 'Claude and CodeRabbit say this fails.' })).match(/claude|coderabbit/i));
});

test('LT49 parseBatchAnswer reads markdown forms of the reply: bold, bullet, code, dash, bold word (breaks if a decorated line is skipped, as two Grok rows were)', () => {
  const batch = Array.from({ length: 5 }, (_, i) => ({ findingId: `id${i}`, prompt: 'p' }));
  const got = parseBatchAnswer(['**1: real**', '- 2: noise', '`3: unclear`', '4 - real', 'Item 5: **noise**'].join('\n'), batch);
  assert.deepEqual(got.map((g) => `${g.findingId}=${g.verdict}`), ['id0=real', 'id1=noise', 'id2=unclear', 'id3=real', 'id4=noise']);
});

test('LT54 a reply of bare verdict words, one per line with no numbers, parses by position only when the count equals the batch size (breaks if the 20 rows of the two bare Composer batches are lost, or a wrong count is guessed)', () => {
  const batch = Array.from({ length: 3 }, (_, i) => ({ findingId: `id${i}`, prompt: 'p' }));
  assert.deepEqual(parseBatchAnswer('real\nnoise\nunclear', batch).map((g) => `${g.findingId}=${g.verdict}`), ['id0=real', 'id1=noise', 'id2=unclear']);
  assert.deepEqual(parseBatchAnswer('**real**\n- noise\n`unclear`', batch).map((g) => g.verdict), ['real', 'noise', 'unclear']);
  assert.deepEqual(parseBatchAnswer('real\nnoise', batch), [], 'two words for three items: no guess');
  assert.deepEqual(parseBatchAnswer('real\nnoise\nunclear\nreal', batch), [], 'four words for three items: no guess');
  assert.deepEqual(parseBatchAnswer('1: real\nnoise\nunclear', batch).map((g) => g.findingId), ['id0'], 'a numbered reply is never read by position');
});

test('LT53 the Cursor run cap of this lane is 25 (Dave, seat session tap, full stage 2): 24 used still allows one run, 25 stops (breaks if the cap stays 20 or the check is off by one)', () => {
  assert.equal(LABEL_CAP, 25);
  assert.doesNotThrow(() => refuseAtCap(24));
  assert.throws(() => refuseAtCap(25), /label-two-family/);
});

test('LT52 an item glued to a preamble sentence with no line break still parses: "...reply form.1: unclear" (breaks if item 1 is skipped, as in both Grok batches of the v4 run)', () => {
  const batch = [{ findingId: 'id0', prompt: 'p' }, { findingId: 'id1', prompt: 'p' }];
  const got = parseBatchAnswer("I'll read `batch.md` and follow its reply form exactly.1: unclear\n2: real", batch);
  assert.deepEqual(got.map((g) => `${g.findingId}=${g.verdict}`), ['id0=unclear', 'id1=real']);
  assert.deepEqual(parseBatchAnswer('See version 2: real values below.', batch), [], 'a number inside a sentence is not an item');
});

test('LT50 the Cursor runner and the Opus judge keep the raw reply, so a missing row can be read later (breaks if the reply is dropped)', async () => {
  const batch = [{ findingId: 'id0', prompt: 'p' }, { findingId: 'id1', prompt: 'p' }];
  const logged = [];
  const cursor = {
    resolveAgent: () => ({ cmd: 'x', prefixArgs: [] }), defaultLedgerPath: () => 'l.jsonl', reserveRun: () => ({ ok: true, id: 'r' }), finishRun: () => {},
    buildAgentEnv: (e) => e, resultFromStream: () => JSON.stringify({ result: '1: real\nweird line' }), runAgent: async () => ({ status: 0, stdout: 'x' }),
  };
  await makeCursorRunner({ cursor, env: {}, ledgerPath: 'l.jsonl', rawLog: (e) => logged.push(e) })({ family: 'grok-4.7', batch });
  assert.equal(logged.length, 1);
  assert.equal(logged[0].family, 'grok-4.7');
  assert.ok(logged[0].reply.includes('weird line'));
  const judge = makeOpusJudge({ headless: { runJudge: async () => ({ ok: true, result: '1: real\n2: noise' }) }, rawLog: (e) => logged.push(e) });
  await judge({ batch });
  assert.equal(logged.length, 2);
  assert.equal(logged[1].family, 'opus');
});

test('LT55 runLabels refuses to start without a holdout list read from the dataset (an array) and its named source, before any call (breaks if a missing list counts as empty, so every live PR before the cut day passes as dev)', async () => {
  const findings = [finding({ id: 'h1', mergedAt: '2026-11-20T12:00:00Z' })];
  const cut = { holdoutExclude: [], reserve: [], liveDev: { mergedOnOrBefore: '2026-11-28' } };
  for (const [name, over] of [['no list', { holdoutPrs: undefined }], ['list is not an array', { holdoutPrs: '9000600' }], ['no source', { holdoutSource: undefined }], ['blank source', { holdoutSource: '  ' }]]) {
    const { deps, calls, store } = labelDeps({ deps: { cfg: cut, ...over } });
    await assert.rejects(() => runLabels({ findings, deps }), /holdout/, name);
    assert.deepEqual([calls.judge.length, calls.cursor.length, store.all().length], [0, 0, 0], `${name}: nothing ran`);
  }
  const ok = labelDeps({ deps: { cfg: cut, holdoutPrs: [], holdoutSource: 'dataset.json' } });
  await runLabels({ findings, deps: ok.deps });
  assert.ok(ok.calls.judge.length > 0, 'a named list, even an empty one, starts the run');
});

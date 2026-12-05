// Failure modes (P0 F1, F2, F3, F6, F8, F9/F10 budget, shadow F10).
//  F1  sha unreachable after fetch      -> drop the cat-file check in ensureCommits
//  F2  round-1 base from today's main   -> use pull.base.sha in roundRange (a real merge repo proves merge^1)
//  F3  round k parent not an ancestor   -> drop the --is-ancestor branch
//  F6  open PR has no merge sha         -> dereference mergeSha^1 with no check
//  F8  prompt changed after the freeze  -> skip checkFreeze in replayRun
//  F9  budget used                      -> skip cursorBudget in replayRun
//  sF10 replay never writes under local-review/ -> let outDir or the runs file sit under state/local-review
//  build-only starts no agent and writes no ledger line -> call runReview in build-only mode
// Read audit (re-answer-key-audit), R1-R9 at the end (R7 and R8 per path, R7c the runOk seam):
//  R1  cursor-review path: a stream that read outside the tree -> a failed, void row that no score counts; drop the audit call in replayRun
//  R2  engine path: the same for <runId>.stream.jsonl.gz        -> drop the audit call in replayEngine
//  R3  a cap writes no verdict line                              -> audit every row, not only ok rows (breaks the shadow retry)
//  R4  an incomplete engine run is audited too                   -> gate the engine audit on ok only
//  R5  git reaches the symlink check on both paths               -> do not pass git to replayEngine
//  R6  an ok run with no stream is void                          -> a missing stream counts as pass
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { readLedger, reserveRun } from '../../github/cursor-review.mjs';

// A replay with no ledger path reads the live cursor ledger (defaultLedgerPath): point it at an empty scratch file, so no test reads or writes the real one.
process.env.CURSOR_REVIEW_LEDGER = path.join(mkdtempSync(path.join(os.tmpdir(), 'replay-live-ledger-')), 'cursor-review-ledger.jsonl');
import { main as auditMain, readLines, summarize } from './read-audit.mjs';
import { makeGit, replayRun, roundRange } from './replay.mjs';
import { promptSha256 } from './freeze.mjs';
import { evaluateRuns, scorecard } from './score.mjs';

const sha = (c) => c.repeat(40);
const tmp = () => mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'replay-'));
// replayReviewer pins the tests of the old path (runReview). The default, with no key, is the engine (see the engine tests at the end).
const cfg = { cursorEvalBudget: 40, cursorHeadroom: 60, shadow: { dailyMax: 6 }, freeze: { promptSha256: 'frozen' }, replayReviewer: 'cursor-review' };
const okFreeze = () => ({ ok: true, promptSha256: 'frozen' });

// A scripted git: records each call, answers merge-base with `base`.
function scriptedGit({ base = sha('0'), ancestor = true, have = true } = {}) {
  const calls = [];
  const git = (args) => {
    calls.push(args);
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return { status: ancestor ? 0 : 1, stdout: '' };
    if (args[0] === 'merge-base') return { status: 0, stdout: `${base}\n` };
    if (args[0] === 'cat-file') return { status: have ? 0 : 128, stdout: '' };
    return { status: 0, stdout: '' };
  };
  return { git, calls };
}

test('F2 round 1 of a merged PR takes its base from merge^1, never from pull.base.sha', () => {
  // Breaks when: roundRange uses pull.base.sha (BASEBASE) for a merged PR.
  const { git, calls } = scriptedGit({ base: sha('1') });
  const pull = { merged: true, mergeSha: sha('9'), baseSha: sha('b'), rounds: [{ sha40: sha('c') }] };
  const r = roundRange(5, 1, { git, pull });
  assert.equal(r.base, sha('1'));
  assert.equal(r.range, 'normal');
  const mb = calls.find((c) => c[0] === 'merge-base');
  assert.deepEqual(mb, ['merge-base', sha('c'), `${sha('9')}^1`]);
  assert.equal(calls.flat().includes(sha('b')), false);
});

test('F2 with a real merge repo: the base is merge-base(head, merge^1), not the PR base sha', () => {
  // Breaks when: roundRange uses pull.base.sha (the branch point c1) instead of merge-base(head, merge^1) (c2, where the PR merged main in).
  const dir = tmp();
  const run = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  mkdirSync(dir, { recursive: true });
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 't@t'); run('config', 'user.name', 't'); run('config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(dir, 'f.txt'), '1'); run('add', '.'); run('commit', '-qm', 'c1');
  const c1 = run('rev-parse', 'HEAD');
  run('checkout', '-qb', 'feat');
  writeFileSync(path.join(dir, 'g.txt'), '1'); run('add', '.'); run('commit', '-qm', 'feat1');
  run('checkout', '-q', 'main');
  writeFileSync(path.join(dir, 'f.txt'), '2'); run('commit', '-qam', 'c2');
  const c2 = run('rev-parse', 'HEAD');
  run('checkout', '-q', 'feat');
  run('merge', '--no-ff', '-qm', 'update from main', 'main');
  writeFileSync(path.join(dir, 'g.txt'), '2'); run('commit', '-qam', 'feat2');
  const head = run('rev-parse', 'HEAD');
  run('checkout', '-q', 'main');
  writeFileSync(path.join(dir, 'h.txt'), '3'); run('add', '.'); run('commit', '-qm', 'c3');
  run('merge', '--no-ff', '-qm', 'Merge PR', 'feat');
  const mergeSha = run('rev-parse', 'HEAD');
  const r = roundRange(1, 1, { git: makeGit(dir), pull: { merged: true, mergeSha, baseSha: c1, rounds: [{ sha40: head }] } });
  assert.equal(r.base, c2);
  assert.notEqual(r.base, c1);
});

test('F6 an open PR (no merge sha) uses pull.base.sha and does not throw', () => {
  // Breaks when: roundRange builds `${mergeSha}^1` from undefined.
  const { git, calls } = scriptedGit({ base: sha('2') });
  const r = roundRange(5, 1, { git, pull: { merged: false, mergeSha: null, baseSha: sha('b'), rounds: [{ sha40: sha('c') }] } });
  assert.equal(r.base, sha('2'));
  assert.deepEqual(calls.find((c) => c[0] === 'merge-base'), ['merge-base', sha('c'), sha('b')]);
  assert.equal(calls.flat().some((a) => String(a).includes('undefined') || String(a).includes('null')), false);
});

test('F3 round k uses the previous round sha when it is an ancestor, and range:rebased when it is not', () => {
  // Breaks when: the --is-ancestor branch is dropped (a force-pushed round would diff against a missing parent).
  const pull = { merged: true, mergeSha: sha('9'), baseSha: sha('b'), rounds: [{ sha40: sha('c') }, { sha40: sha('d') }] };
  const ok = roundRange(5, 2, { git: scriptedGit({ ancestor: true }).git, pull });
  assert.deepEqual([ok.range, ok.base], ['normal', sha('c')]);
  const { git, calls } = scriptedGit({ ancestor: false, base: sha('1') });
  const rebased = roundRange(5, 2, { git, pull });
  assert.deepEqual([rebased.range, rebased.base], ['rebased', sha('1')]);
  assert.ok(calls.some((c) => c[0] === 'merge-base' && c[1] !== '--is-ancestor' && c[2] === `${sha('9')}^1`));
});

// A planted stream built from the synthetic templates of read-audit. The tree sits under `dir`, so deps.auditOpts.tmpdir = dir matches the tree form.
// No machine path: TREE and PRIMARY are made from the temp folder of the test.
const FIX = new URL('./fixtures/read-audit/', import.meta.url);
const jsonText = (v) => JSON.stringify(v).slice(1, -1);
function plantedStream(dir, mode) {
  const vars = { TREE: jsonText(path.join(dir, 'cursor-review-abc123', 'tree')), PRIMARY: jsonText(path.join(dir, 'primary')) };
  const fill = (name) => Object.entries(vars).reduce((t, [k, v]) => t.split(`{{${k}}}`).join(v), readFileSync(new URL(`${name}.jsonl`, FIX), 'utf8').trimEnd());
  const lines = ['init', mode.startsWith('void') ? 'read-outside' : 'read', 'tail'].map(fill).join('\n').split('\n');
  return `${(mode.endsWith('-nores') ? lines.filter((l) => JSON.parse(l).type !== 'result') : lines).join('\n')}\n`;
}
/** mode: 'clean' (a read inside the tree) | 'void' (a read of a file outside it); with the suffix '-nores' the stream has no result event. A .gz name is gzipped. */
function writeStream(file, dir, mode) {
  mkdirSync(path.dirname(file), { recursive: true });
  const text = plantedStream(dir, mode);
  writeFileSync(file, file.endsWith('.gz') ? gzipSync(text) : text);
}

function baseDeps(dir, over = {}) {
  const calls = { runReview: [], prepare: 0, cleanup: 0, stream: 'clean' };
  const { git } = scriptedGit({ base: sha('1') });
  return {
    calls,
    deps: {
      root: dir, cfg, git, tmpRoot: dir,
      auditOpts: { statePath: path.join(dir, 'read-audit.jsonl'), tmpdir: dir },
      checkFreeze: okFreeze,
      fetchPrFn: async () => ({ merged: true, mergeSha: sha('9'), baseSha: sha('b'), headSha: sha('c'), rounds: [{ sha40: sha('c') }, { sha40: sha('d') }], set: 'holdout' }),
      ledgerPath: path.join(dir, 'cursor-ledger.jsonl'),
      runsPath: path.join(dir, 'e2e', 'review-eval', 'runs.jsonl'),
      outRoot: path.join(dir, 'e2e', 'review-eval'),
      prepare: async () => { calls.prepare += 1; return { ref: 'range-x', dir: path.join(dir, 'tree'), files: ['a.mjs'], cleanup: () => { calls.cleanup += 1; } }; },
      runReview: async (opts, d) => {
        calls.runReview.push({ opts, d });
        const rawPath = path.join(opts.outDir, 'run-1.raw.json');
        if (calls.stream) writeStream(rawPath, dir, calls.stream);
        return { exit: 0, runId: 'run-1', findingsPath: path.join(opts.outDir, 'run-1.findings.json'), ...(calls.stream ? { rawPath } : {}) };
      },
      readFindings: () => ({ findings: [{ file: 'a.mjs' }], usage: { in: 1 } }),
      now: () => Date.parse('2026-11-02T18:00:00Z'),
      ...over,
    },
  };
}

test('replayRun calls runReview with the grok model, band MID, session review-eval and an out dir under e2e/review-eval', async () => {
  // Breaks when: the session id is not review-eval (budget would not count the run) or the out dir leaves e2e/review-eval.
  const dir = tmp();
  const { deps, calls } = baseDeps(dir);
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.equal(r.status, 'ok');
  assert.equal(calls.runReview.length, 1);
  const { opts, d } = calls.runReview[0];
  assert.equal(opts.model, 'grok-4.7-high');
  assert.equal(opts.band, 'MID');
  assert.equal(d.env.CLAUDE_CODE_SESSION_ID, 'review-eval');
  assert.match(opts.input.range, new RegExp(`^${sha('1')}\\.\\.${sha('c')}$`));
  assert.ok(opts.outDir.startsWith(path.join(dir, 'e2e', 'review-eval')));
  const rec = JSON.parse(readFileSync(deps.runsPath, 'utf8').trim());
  assert.deepEqual([rec.schema, rec.pr, rec.round, rec.status, rec.sha40, rec.base40, rec.range], [1, 207, 1, 'ok', sha('c'), sha('1'), 'normal']);
  assert.equal(rec.cursorRunId, 'run-1');
  assert.equal(rec.findingCount, 1);
});

test('F1 a sha that is still missing after the fetch gives tree_unbuildable and no throw', async () => {
  // Breaks when: the cat-file check is dropped from ensureCommits (prepare would throw or run on a missing sha).
  const dir = tmp();
  const { git } = scriptedGit({ have: false });
  const { deps, calls } = baseDeps(dir, { git });
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.equal(r.status, 'tree_unbuildable');
  assert.equal(calls.runReview.length, 0);
  assert.equal(JSON.parse(readFileSync(deps.runsPath, 'utf8').trim()).status, 'tree_unbuildable');
});

test('F8 a changed prompt stops the replay with exit 2 and starts no agent', async () => {
  // Breaks when: replayRun skips checkFreeze.
  const dir = tmp();
  const { deps, calls } = baseDeps(dir, { checkFreeze: () => ({ ok: false, reason: 'prompt changed since the freeze' }) });
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.equal(r.exit, 2);
  assert.equal(r.status, 'frozen');
  assert.equal(calls.runReview.length, 0);
});

test('F9 a used eval budget stops the replay with exit 3 and status cap', async () => {
  // Breaks when: replayRun skips cursorBudget.
  const dir = tmp();
  const ledger = path.join(dir, 'cursor-ledger.jsonl');
  const lines = Array.from({ length: 40 }, (_, i) => JSON.stringify({ ts: '2026-11-02T10:00:00.000Z', phase: 'start', id: `i${i}`, ref: `r${i}`, sessionId: 'review-eval' }));
  writeFileSync(ledger, `${lines.join('\n')}\n`);
  const { deps, calls } = baseDeps(dir, { ledgerPath: ledger });
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.deepEqual([r.exit, r.status], [3, 'cap']);
  assert.equal(calls.runReview.length, 0);
});

test('sF10 replay refuses an out dir or runs file under a local-review folder and writes nothing there', async () => {
  // Breaks when: the guard on output paths is removed (a replay would write under state/local-review, where LR-PIN reads).
  const dir = tmp();
  const bad = path.join(dir, 'state', 'local-review', 'branch');
  const { deps, calls } = baseDeps(dir, { outRoot: bad, runsPath: path.join(bad, 'runs.jsonl') });
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.equal(r.exit, 2);
  assert.equal(calls.runReview.length, 0);
  assert.equal(existsSync(bad), false);
  // local-review-shadow is a different folder and stays allowed.
  const ok = path.join(dir, 'state', 'local-review-shadow', 'x');
  const { deps: d2 } = baseDeps(dir, { outRoot: ok, runsPath: path.join(ok, 'runs.jsonl') });
  assert.equal((await replayRun({ pr: 207, round: 1 }, d2)).status, 'ok');
});

test('--build-only builds and cleans the tree, starts no agent and writes no run line or ledger', async () => {
  // Breaks when: buildOnly still calls runReview, skips cleanup, or reserves a ledger run.
  const dir = tmp();
  const { deps, calls } = baseDeps(dir);
  const r = await replayRun({ pr: 207, round: 1, buildOnly: true }, deps);
  assert.equal(r.status, 'built');
  assert.equal(calls.prepare, 1);
  assert.equal(calls.cleanup, 1);
  assert.equal(calls.runReview.length, 0);
  assert.equal(existsSync(deps.ledgerPath), false);
  assert.equal(existsSync(deps.runsPath), false);
});

test('a prepare failure in build-only gives tree_unbuildable with the reason', async () => {
  // Breaks when: buildOnly lets the prepareReview error escape.
  const dir = tmp();
  const { deps } = baseDeps(dir, { prepare: async () => { throw new Error('the review tree is missing 1 changed file(s): x'); } });
  const r = await replayRun({ pr: 207, round: 1, buildOnly: true }, deps);
  assert.equal(r.status, 'tree_unbuildable');
  assert.match(r.reason, /missing 1 changed file/);
});

test('promptSha256 of the stubbed prompt is stable (guards the frozen compare used above)', () => {
  // Breaks when: promptSha256 stops being a pure hash of the build output.
  assert.equal(promptSha256({ build: () => 'a' }), promptSha256({ build: () => 'a' }));
});

// ---------- the engine as the replayed reviewer (phase 1, bridge) ----------
const engineRecord = (over = {}) => ({
  runId: 'eng-1', status: 'ok', trusted: false, model: 'grok-4.7-high', promptSha256: 'ENG', problems: [], coverage: { complete: true },
  funnel: { raw: 2, withdrawn: 3, dropped: { byReason: {} }, posted: 2 }, withdrawn: [{ id: 'w1', path: 'a.mjs', line: 5, severity: 'major', reason: 'x' }],
  runs: [{ durationMs: 777, usage: { inputTokens: 9 }, modelVerified: true }], findings: [{ id: 'f1', file: 'a.mjs', startLine: 5, endLine: 6, severity: 'major', title: 'T', status: 'open' }], ...over,
});

function engineDeps(dir, over = {}) {
  const { deps, calls } = baseDeps(dir, { checkEngineFreeze: () => ({ ok: true, promptSha256: 'ENG' }), readConfigText: () => '{"matrix":{}}', ...over });
  calls.engine = [];
  calls.recordPath = path.join(dir, 'engine-state', 'b', 'h', 'eng-1.json');
  deps.cfg = { cursorEvalBudget: 40, cursorHeadroom: 60, shadow: { dailyMax: 6 }, freeze: { promptSha256: 'frozen' } };
  deps.runEngine = async (a) => {
    calls.engine.push(a);
    if (calls.stream) writeStream(calls.recordPath.replace(/\.json$/, '.stream.jsonl.gz'), dir, calls.stream);
    return { status: 'ok', record: engineRecord(), recordPath: calls.recordPath, tracePath: path.join(dir, 'no-trace.json'), baseConfig: { source: 'current checkout', sha256: 'abc' } };
  };
  Object.assign(deps, over);
  return { deps, calls };
}

test('the default reviewer is the engine: runEngine gets the round sha and base, runReview is not called, and the run row says so (breaks if the default stays runReview)', async () => {
  const dir = tmp();
  const { deps, calls } = engineDeps(dir);
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.equal(r.status, 'ok');
  assert.equal(calls.runReview.length, 0);
  assert.equal(calls.engine.length, 1);
  const a = calls.engine[0];
  assert.deepEqual([a.pr, a.sha40, a.base40, a.configText], [207, sha('c'), sha('1'), '{"matrix":{}}']);
  assert.equal(a.env.CLAUDE_CODE_SESSION_ID, 'review-eval');
  assert.equal(a.ledgerPath, deps.ledgerPath);
  assert.ok(a.stateRoot.startsWith(deps.outRoot) && !/local-review/.test(a.stateRoot), a.stateRoot);
  const row = JSON.parse(readFileSync(deps.runsPath, 'utf8').trim());
  assert.deepEqual([row.reviewer, row.status, row.trusted, row.promptSha256, row.cursorRunId, row.findingCount, row.durationMs], ['engine', 'ok', false, 'ENG', 'eng-1', 1, 777]);
  assert.deepEqual(row.baseConfig, { source: 'current checkout', sha256: 'abc' });
  assert.deepEqual(row.funnel, engineRecord().funnel);
  assert.equal(row.withdrawnCount, 1);
  assert.equal(row.recordPath, calls.recordPath);
  assert.equal(row.modelVerified, true);
});

test('the engine run writes a findings file in the shape evaluateRuns reads and the row points at it (breaks if line is not the engine startLine)', async () => {
  const dir = tmp();
  const { deps } = engineDeps(dir);
  await replayRun({ pr: 207, round: 1 }, deps);
  const row = JSON.parse(readFileSync(deps.runsPath, 'utf8').trim());
  assert.ok(existsSync(row.findingsPath));
  assert.ok(row.findingsPath.startsWith(path.join(deps.outRoot, '207', sha('c').slice(0, 8))));
  const found = JSON.parse(readFileSync(row.findingsPath, 'utf8'));
  assert.deepEqual(found.findings.map((f) => [f.file, f.line, f.lineEnd, f.severity]), [['a.mjs', 5, 6, 'major']]);
  assert.equal(found.withdrawn.length, 1);
});

test('the old reviewer stays selectable by argument and by config, and the row says cursor-review (breaks if the selector is ignored)', async () => {
  const dir = tmp();
  const a = engineDeps(dir);
  await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review' }, a.deps);
  assert.deepEqual([a.calls.runReview.length, a.calls.engine.length], [1, 0]);
  assert.equal(JSON.parse(readFileSync(a.deps.runsPath, 'utf8').trim()).reviewer, 'cursor-review');
  const b = engineDeps(tmp());
  b.deps.cfg = { ...b.deps.cfg, replayReviewer: 'cursor-review' };
  await replayRun({ pr: 207, round: 1 }, b.deps);
  assert.deepEqual([b.calls.runReview.length, b.calls.engine.length], [1, 0]);
});

test('an engine replay checks the engine freeze, not the cursor-review freeze (breaks if checkFreeze guards the engine path or the engine check is skipped)', async () => {
  const dir = tmp();
  const stale = engineDeps(dir, { checkEngineFreeze: () => ({ ok: false, reason: 'the engine prompt changed since the freeze' }), checkFreeze: okFreeze });
  const r = await replayRun({ pr: 207, round: 1 }, stale.deps);
  assert.deepEqual([r.exit, r.status], [2, 'frozen']);
  assert.equal(stale.calls.engine.length, 0);
  const wrongFreeze = engineDeps(tmp(), { checkFreeze: () => ({ ok: false, reason: 'old prompt' }) });
  assert.equal((await replayRun({ pr: 207, round: 1 }, wrongFreeze.deps)).status, 'ok');
});

test('an engine failure is a failed row with the reason and no findings file; a cap stops with exit 3 (breaks if a failed run counts as ok)', async () => {
  const dir = tmp();
  const f = engineDeps(dir, {});
  f.deps.runEngine = async () => ({ status: 'failed', reason: 'TIMED OUT after 1200 s', record: null, recordPath: null, tracePath: null, baseConfig: { source: 'current checkout', sha256: 'abc' } });
  const r = await replayRun({ pr: 207, round: 1 }, f.deps);
  assert.deepEqual([r.exit, r.status], [1, 'failed']);
  const row = JSON.parse(readFileSync(f.deps.runsPath, 'utf8').trim());
  assert.deepEqual([row.status, row.reason, row.findingsPath, row.reviewer], ['failed', 'TIMED OUT after 1200 s', null, 'engine']);
  const c = engineDeps(tmp(), {});
  c.deps.runEngine = async () => ({ status: 'cap', reason: '8 reached', record: null, recordPath: null, tracePath: null, baseConfig: {} });
  assert.deepEqual([(await replayRun({ pr: 207, round: 1 }, c.deps)).exit], [3]);
});

test('an engine replay withholds the PR body by default, passes bodyMode through, and records it in the row (breaks if the default is full or the row omits bodyMode)', async () => {
  const dir = tmp();
  const a = engineDeps(dir);
  await replayRun({ pr: 207, round: 1 }, a.deps);
  assert.equal(a.calls.engine[0].bodyMode, 'withheld');
  assert.equal(JSON.parse(readFileSync(a.deps.runsPath, 'utf8').trim()).bodyMode, 'withheld');
  const b = engineDeps(tmp());
  await replayRun({ pr: 207, round: 1, bodyMode: 'full' }, b.deps);
  assert.equal(b.calls.engine[0].bodyMode, 'full');
  assert.equal(JSON.parse(readFileSync(b.deps.runsPath, 'utf8').trim()).bodyMode, 'full');
  const c = engineDeps(tmp());
  assert.equal((await replayRun({ pr: 207, round: 1, bodyMode: 'half' }, c.deps)).exit, 2);
});

test('an engine replay refuses when one run could reserve 1 + retry_max slots past the eval budget; retry_max comes from the engine config (breaks if only one slot is checked or retry_max is fixed)', async () => {
  const withEvalUsed = (n, retryMax) => {
    const dir = tmp();
    const ledger = path.join(dir, 'cursor-ledger.jsonl');
    writeFileSync(ledger, `${Array.from({ length: n }, (_, i) => JSON.stringify({ ts: '2026-11-02T10:00:00.000Z', phase: 'start', id: `i${i}`, ref: `eval-${i}`, sessionId: 'review-eval' })).join('\n')}\n`);
    const engineConfigPath = path.join(dir, 'engine-config.json');
    writeFileSync(engineConfigPath, JSON.stringify(retryMax === undefined ? {} : { local_review: { retry_max: retryMax } }));
    // Each case has its own live ledger: a replay on a scratch ledger copies its starts to the live one, and a shared one would carry them into the next case.
    return engineDeps(dir, { ledgerPath: ledger, engineConfigPath, liveLedgerPath: path.join(dir, 'live-ledger.jsonl') });
  };
  const go = async (n, retryMax) => {
    const { deps, calls } = withEvalUsed(n, retryMax);
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    return [r.exit, r.status, calls.engine.length];
  };
  assert.deepEqual(await go(38, 1), [0, 'ok', 1], '38 used + 2 = 40, within the budget of 40');
  assert.deepEqual(await go(39, 1), [3, 'cap', 0], '39 used + 2 = 41, over');
  assert.deepEqual(await go(39, undefined), [3, 'cap', 0], 'no local_review block: the engine default retry_max of 1 applies');
  assert.deepEqual(await go(36, 3), [0, 'ok', 1], '36 used + 4 = 40');
  assert.deepEqual(await go(37, 3), [3, 'cap', 0], '37 used + 4 = 41');
});

test('an engine cap carries its reason to the replay result, so the batch can tell a per-ref cap from the budget (breaks if the reason is dropped)', async () => {
  const c = engineDeps(tmp(), {});
  c.deps.runEngine = async () => ({ status: 'cap', reason: 'ref-cap reached (8)', record: null, recordPath: null, tracePath: null, baseConfig: {} });
  const r = await replayRun({ pr: 207, round: 1 }, c.deps);
  assert.deepEqual([r.exit, r.reason], [3, 'ref-cap reached (8)']);
});

// ---------- the read audit on both reviewer paths (re-answer-key-audit) ----------
const rowsOf = (file) => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const DATASET = [{ pr: 207, sha40: sha('c'), key: 'k1', path: 'a.mjs', startLine: 5, endLine: 6, severity: 'major', verdict: 'real', source: 'inline' }];
/** The way a scoring run reads the runs file: evaluateRuns, then scorecard. */
function scoreRuns(runsPath) {
  const ev = evaluateRuns({ runs: rowsOf(runsPath), dataset: DATASET, readFindings: () => ({ findings: [] }) });
  return { ev, card: scorecard({ runs: ev.runs, matches: ev.matches, sets: {} }) };
}
const PATHS = [
  ['R1 the cursor-review path', 'cursor-review', baseDeps, 'run-1'],
  ['R2 the engine path', 'engine', engineDeps, 'eng-1'],
];

for (const [title, kind, make, runId] of PATHS) {
  test(`${title}: a clean stream passes, writes a pass line and the round is counted (breaks if a clean run voids)`, async () => {
    const { deps } = make(tmp());
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    assert.deepEqual([r.exit, r.status, r.record.void], [0, 'ok', undefined]);
    const lines = readLines(deps.auditOpts.statePath);
    assert.deepEqual(lines.map((l) => [l.verdict, l.kind, l.runId, l.pr, l.round, l.head]), [['pass', kind, runId, 207, 1, sha('c')]]);
    assert.equal(scoreRuns(deps.runsPath).card.perMajorRecall.strict.total, 1);
  });

  test(`${title}: a stream that read outside the tree gives a failed, void row that no score counts, and no Cursor ledger line (breaks if the audit call is dropped)`, async () => {
    const dir = tmp();
    const { deps, calls } = make(dir);
    const priorLedger = JSON.stringify({ ts: '2026-11-02T10:00:00.000Z', phase: 'start', id: 'i0', ref: 'r0', sessionId: 'other' });
    writeFileSync(deps.ledgerPath, `${priorLedger}\n`);
    const ledgerBefore = sha256(deps.ledgerPath);
    calls.stream = 'void';
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    assert.deepEqual([r.exit, r.status, r.record.void], [1, 'failed', true]);
    assert.match(r.record.reason, /^read-audit: .*outside-path/);
    assert.match(r.record.reason, /answer-key/);
    assert.equal(r.record.reason.includes(dir), false, 'the reason holds rule names, never path text');
    const [row] = rowsOf(deps.runsPath);
    assert.deepEqual([row.status, row.void, row.reason], ['failed', true, r.record.reason]);
    const lines = readLines(deps.auditOpts.statePath);
    assert.deepEqual(lines.map((l) => [l.verdict, l.kind, l.runId]), [['void', kind, runId]]);
    assert.equal(sha256(deps.ledgerPath), ledgerBefore, 'the audit writes no line to the Cursor ledger');
    const { ev, card } = scoreRuns(deps.runsPath);
    assert.deepEqual(ev.matches, []);
    assert.deepEqual([card.perMajorRecall.strict.total, card.cost.grok.runs, card.excludedRuns], [0, 0, 0], 'the void round is neither a miss nor counted');
    const s = summarize({ runs: rowsOf(deps.runsPath), lines });
    assert.deepEqual([s.voids, s.replaced], [[`207|1|${sha('c')}`], []]);
  });

  test(`${title}: a clean re-run of a void round is named REPLACED by the summary (breaks if the summary reads status alone)`, async () => {
    const { deps, calls } = make(tmp());
    calls.stream = 'void';
    await replayRun({ pr: 207, round: 1 }, deps);
    calls.stream = 'clean';
    deps.now = () => Date.parse('2026-11-02T19:00:00Z');
    assert.equal((await replayRun({ pr: 207, round: 1 }, deps)).status, 'ok');
    const s = summarize({ runs: rowsOf(deps.runsPath), lines: readLines(deps.auditOpts.statePath) });
    assert.deepEqual([s.voids.length, s.replaced], [1, [`207|1|${sha('c')}`]]);
  });

  test(`${title}: a symlink in the head commit voids the run, so git reaches the audit (breaks if git is not passed)`, async () => {
    const { deps } = make(tmp());
    const inner = deps.git;
    deps.git = (args) => (args[0] === 'ls-tree' ? { status: 0, stdout: `120000 blob ${'a'.repeat(40)}\tlink\0` }
      : args[0] === 'cat-file' && args[1] === 'blob' ? { status: 0, stdout: '/outside/target' } : inner(args));
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    assert.deepEqual([r.exit, r.status, r.record.void], [1, 'failed', true]);
    assert.match(r.record.reason, /symlink/);
    assert.equal(readLines(deps.auditOpts.statePath)[0].symlinkCheck, 'void');
  });
}

test('R3 a cap writes no verdict line on either path (breaks if the audit runs on every row: the shadow retry reads cap)', async () => {
  const a = baseDeps(tmp());
  a.deps.runReview = async () => ({ exit: 3, reason: 'cap reached' });
  const ra = await replayRun({ pr: 207, round: 1 }, a.deps);
  assert.deepEqual([ra.exit, ra.status], [3, 'cap']);
  assert.equal(existsSync(a.deps.auditOpts.statePath), false);
  const b = engineDeps(tmp());
  b.deps.runEngine = async () => ({ status: 'cap', reason: 'ref-cap reached (8)', record: null, recordPath: null, tracePath: null, baseConfig: {} });
  const rb = await replayRun({ pr: 207, round: 1 }, b.deps);
  assert.deepEqual([rb.exit, rb.status], [3, 'cap']);
  assert.equal(existsSync(b.deps.auditOpts.statePath), false);
});

test('R3b a failed run writes no verdict line (breaks if the audit gate is not the ok status)', async () => {
  const a = baseDeps(tmp());
  a.deps.runReview = async () => ({ exit: 1, error: 'spawn failed' });
  assert.equal((await replayRun({ pr: 207, round: 1 }, a.deps)).status, 'failed');
  assert.equal(existsSync(a.deps.auditOpts.statePath), false);
});

test('R4 an incomplete engine run is audited, and a void one becomes a failed row (breaks if the engine gate is ok only)', async () => {
  const incomplete = (deps) => {
    const inner = deps.runEngine;
    deps.runEngine = async (a) => ({ ...(await inner(a)), status: 'incomplete' });
  };
  const { deps, calls } = engineDeps(tmp());
  incomplete(deps);
  calls.stream = 'void';
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.deepEqual([r.exit, r.status, r.record.void], [1, 'failed', true]);
  const clean = engineDeps(tmp());
  incomplete(clean.deps);
  const rc = await replayRun({ pr: 207, round: 1 }, clean.deps);
  assert.deepEqual([rc.status, rc.record.void], ['incomplete', undefined]);
  assert.equal(readLines(clean.deps.auditOpts.statePath)[0].verdict, 'pass');
});

test('R9 no-result voids only a run that reports success: an incomplete engine run with no result event keeps its status (breaks if runOk is not passed, or if it switches off the other rules)', async () => {
  const incomplete = (deps) => {
    const inner = deps.runEngine;
    deps.runEngine = async (a) => ({ ...(await inner(a)), status: 'incomplete' });
  };
  // An incomplete engine run, clean stream, no result event: the row keeps status incomplete and gets no void.
  const a = engineDeps(tmp());
  incomplete(a.deps);
  a.calls.stream = 'clean-nores';
  const ra = await replayRun({ pr: 207, round: 1 }, a.deps);
  assert.deepEqual([ra.status, ra.record.void, ra.record.reason], ['incomplete', undefined, undefined]);
  assert.equal(readLines(a.deps.auditOpts.statePath)[0].verdict, 'pass');
  // The same run with an outside read: the other rules still read the stream.
  const b = engineDeps(tmp());
  incomplete(b.deps);
  b.calls.stream = 'void-nores';
  const rb = await replayRun({ pr: 207, round: 1 }, b.deps);
  assert.deepEqual([rb.exit, rb.status, rb.record.void], [1, 'failed', true]);
  assert.match(rb.record.reason, /^read-audit: .*outside-path/);
  assert.doesNotMatch(rb.record.reason, /no-result/);
  // A run that reports success with no result event voids with no-result, on both paths.
  for (const make of [baseDeps, engineDeps]) {
    const c = make(tmp());
    c.calls.stream = 'clean-nores';
    const rc = await replayRun({ pr: 207, round: 1 }, c.deps);
    assert.deepEqual([rc.exit, rc.status, rc.record.void], [1, 'failed', true]);
    assert.match(rc.record.reason, /^read-audit: .*no-result/);
  }
});

test('R5 an ok run with no stream is void with the rule no-stream, on both paths (breaks if a missing stream counts as pass)', async () => {
  for (const make of [baseDeps, engineDeps]) {
    const { deps, calls } = make(tmp());
    calls.stream = null;
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    assert.deepEqual([r.exit, r.status, r.record.void], [1, 'failed', true]);
    assert.equal(r.record.reason, 'read-audit: no-stream');
  }
});

test('R6 the cursor-review stream is found beside the findings file when the result has no rawPath (breaks if the fallback is dropped)', async () => {
  const { deps } = baseDeps(tmp());
  const inner = deps.runReview;
  deps.runReview = async (opts, d) => { const { rawPath, ...res } = await inner(opts, d); return res; };
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.deepEqual([r.status, r.record.void], ['ok', undefined]);
  assert.equal(readLines(deps.auditOpts.statePath)[0].verdict, 'pass');
});

for (const [title, make] of [['cursor-review', baseDeps], ['engine', engineDeps]]) {
  test(`R7 ${title}: deps.auditOpts cannot override the stream, head, git or kind of the audit call (breaks if auditOpts is spread last)`, async () => {
    const dir = tmp();
    const { deps, calls } = make(dir);
    const clean = path.join(dir, 'other.raw.json');
    writeStream(clean, dir, 'clean');
    deps.auditOpts = { ...deps.auditOpts, streamPath: clean, head: null, git: undefined, kind: 'canary', runId: 'forged' };
    calls.stream = 'void';
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    assert.deepEqual([r.exit, r.status, r.record.void], [1, 'failed', true]);
    const [line] = readLines(deps.auditOpts.statePath);
    assert.deepEqual([line.kind === 'canary', line.runId === 'forged'], [false, false]);
  });
}


for (const [title, , make] of PATHS) {
  test(`R8 ${title}: the state line goes to the READ_AUDIT_LEDGER of deps.env, not of process.env (breaks if the audit call passes no env)`, async () => {
    const dir = tmp();
    const { deps } = make(dir);
    const mine = path.join(dir, 'deps-env-ledger.jsonl');
    const decoy = path.join(dir, 'process-env-ledger.jsonl');
    delete deps.auditOpts.statePath;
    deps.env = { READ_AUDIT_LEDGER: mine };
    const before = process.env.READ_AUDIT_LEDGER;
    process.env.READ_AUDIT_LEDGER = decoy; // a stand-in for the real home ledger: nothing of this test reaches the home folder
    try {
      await replayRun({ pr: 207, round: 1 }, deps);
    } finally {
      if (before === undefined) delete process.env.READ_AUDIT_LEDGER; else process.env.READ_AUDIT_LEDGER = before;
    }
    assert.equal(readLines(mine).length, 1);
    assert.equal(existsSync(decoy), false);
  });
}

// A failed state write (seat answer 3, E): the row is void with the reason read-audit: record-failed, because a run counts only when its newest line is pass.
for (const [title, , make, runId] of PATHS) {
  test(`E ${title}: a failed state write gives a failed, void row with read-audit: record-failed that no score counts (breaks if the catch in auditReplay leaves the patch empty)`, async () => {
    const dir = tmp();
    const { deps, calls } = make(dir);
    const blocker = path.join(dir, 'blocker');
    writeFileSync(blocker, 'x'); // a plain file where the state folder should be: mkdirSync fails in the real code
    deps.auditOpts = { ...deps.auditOpts, statePath: path.join(blocker, 'state', 'read-audit.jsonl') };
    const r = await replayRun({ pr: 207, round: 1 }, deps);
    assert.deepEqual([r.exit, r.status, r.record.void, r.record.reason], [1, 'failed', true, 'read-audit: record-failed']);
    const [row] = rowsOf(deps.runsPath);
    assert.deepEqual([row.status, row.void, row.reason, row.cursorRunId], ['failed', true, 'read-audit: record-failed', runId]);
    const { ev, card } = scoreRuns(deps.runsPath);
    assert.deepEqual(ev.matches, []);
    assert.deepEqual([card.perMajorRecall.strict.total, card.cost.grok.runs], [0, 0], 'the round is not counted');
    assert.equal(summarize({ runs: rowsOf(deps.runsPath), lines: [] }).voids.length, 1);
    calls.stream = 'void';
    deps.now = () => Date.parse('2026-11-02T19:00:00Z');
    const v = await replayRun({ pr: 207, round: 1 }, deps);
    assert.match(v.record.reason, /^read-audit: .*outside-path/);
    assert.match(v.record.reason, /record-failed/);
  });
}

// N1: auditReplay can throw (a git handle that throws on ls-tree, a clock that throws). The row is still written: failed, void, read-audit: audit-error.
const THROWERS = [
  ['a git handle that throws on ls-tree', (deps) => { const inner = deps.git; deps.git = (args) => { if (args[0] === 'ls-tree') throw new Error('boom-git'); return inner(args); }; }],
  ['a clock that throws', (deps) => { deps.auditOpts = { ...deps.auditOpts, now: () => { throw new Error('boom-clock'); } }; }],
];
for (const [title, , make, runId] of PATHS) {
  for (const [what, arm] of THROWERS) {
    test(`N1 ${title}: ${what} still writes a failed, void row with read-audit: audit-error that no score counts (breaks if auditReplay or its call site has no catch)`, async () => {
      const { deps } = make(tmp());
      arm(deps);
      let r;
      await assert.doesNotReject(async () => { r = await replayRun({ pr: 207, round: 1 }, deps); });
      assert.deepEqual([r.exit, r.status, r.record.void, r.record.reason], [1, 'failed', true, 'read-audit: audit-error']);
      const rows = rowsOf(deps.runsPath);
      assert.equal(rows.length, 1, 'the row exists');
      assert.deepEqual([rows[0].status, rows[0].void, rows[0].cursorRunId], ['failed', true, runId]);
      assert.match(rows[0].reason, /^read-audit: audit-error/);
      assert.equal(rows[0].reason.includes('boom'), false, 'the error text never reaches the row');
      const { ev, card } = scoreRuns(deps.runsPath);
      assert.deepEqual(ev.matches, []);
      assert.deepEqual([card.perMajorRecall.strict.total, card.cost.grok.runs, card.excludedRuns], [0, 0, 0], 'the round is not counted');
      assert.equal(summarize({ runs: rows, lines: readLines(deps.auditOpts.statePath) }).voids.length, 1);
    });
  }
}

// The summary mode (the CLI) over the runs file of a real replay: 1 void with its round, REPLACED after a clean re-run, exit 1 for a run with no audit line.
for (const [title, , make] of PATHS) {
  test(`S ${title}: the summary CLI over the replay runs file names the void round, names it REPLACED after a clean re-run, and exits 1 for a run with no audit line (breaks if summary mode reads another file or drops a count)`, async () => {
    const { deps, calls } = make(tmp());
    const summary = (state) => {
      const buf = [];
      const code = auditMain(['--summary', '--runs', deps.runsPath, '--state', state], { out: (s) => buf.push(s), err: (s) => buf.push(s), env: {}, tmpdir: os.tmpdir() });
      return { code, text: buf.join('') };
    };
    calls.stream = 'void';
    await replayRun({ pr: 207, round: 1 }, deps);
    const first = summary(deps.auditOpts.statePath);
    assert.equal(first.code, 1);
    assert.match(first.text, /void runs: 1\b/);
    assert.ok(first.text.includes(`VOID 207|1|${sha('c')}`), first.text);
    assert.equal(first.text.includes('REPLACED'), false);
    calls.stream = 'clean';
    deps.now = () => Date.parse('2026-11-02T19:00:00Z');
    await replayRun({ pr: 207, round: 1 }, deps);
    const second = summary(deps.auditOpts.statePath);
    assert.equal(second.code, 1);
    assert.ok(second.text.includes(`REPLACED 207|1|${sha('c')}`), second.text);
    const none = summary(path.join(tmp(), 'no-such-state.jsonl'));
    assert.equal(none.code, 1);
    assert.match(none.text, /unaudited: 1\b/);
  });
}

test('R7c cursor-review: deps.auditOpts cannot switch off no-result for a run with status ok (breaks if runOk comes from the spread)', async () => {
  const { deps, calls } = baseDeps(tmp());
  deps.auditOpts = { ...deps.auditOpts, runOk: false };
  calls.stream = 'clean-nores';
  const r = await replayRun({ pr: 207, round: 1 }, deps);
  assert.deepEqual([r.exit, r.status, r.record.void], [1, 'failed', true]);
  assert.match(r.record.reason, /^read-audit: .*no-result/);
  assert.deepEqual(readLines(deps.auditOpts.statePath).map((l) => [l.runOk, l.resultEvents]), [[true, 0]]);
});

// ---------- re-p4-harness: an arm, a {range} target and the no-files skip ----------
//  P1 an arm run is judged by the freeze of its own prompt version, carries the arm to runEngine and tags the row -> checkEngineFreeze judges every engine run, or the arm is dropped
//  P2 a stale arm freeze stops the run with exit 2                                                              -> the versioned check is not consulted
//  P3 a range target needs no PR, resolves its sides with git, is audited and has pr and round null              -> a range goes through fetchPr, or the audit is skipped
//  P4 a no-files run is a skipped row and writes no audit line                                                  -> a skip is written as failed
//  P5 an arm or a range with the old reviewer is refused                                                         -> the old path runs and ignores the arm
const ARM = { promptVersion: 'v2', model: 'grok-4.7-high', backend: 'cursor', armId: 'v2-grok-4.7-high-cursor' };

function armDeps(dir, over = {}) {
  const seen = { versioned: [] };
  const { deps, calls } = engineDeps(dir, {
    checkEngineFreeze: () => ({ ok: false, reason: 'an arm run must not read the v1 freeze' }),
    checkVersionedFreeze: (_cfg, o) => { seen.versioned.push(o.promptVersion); return { ok: true, promptVersion: o.promptVersion, promptSha256: 'ENG' }; },
    ...over,
  });
  return { deps, calls, seen };
}
const lastRow = (deps) => JSON.parse(readFileSync(deps.runsPath, 'utf8').trim().split('\n').at(-1));

test('P1 an arm run is judged by the freeze of its own prompt version, passes the arm to runEngine and tags the row; a run with no arm has no arm keys (breaks if the v1 freeze judges a v2 arm, the arm is dropped or a v1 row changes)', async () => {
  const { deps, calls, seen } = armDeps(tmp());
  const r = await replayRun({ pr: 207, round: 1, arm: ARM }, deps);
  assert.equal(r.status, 'ok');
  assert.deepEqual(seen.versioned, ['v2']);
  assert.deepEqual(calls.engine[0].arm, ARM);
  const row = lastRow(deps);
  assert.deepEqual([row.armId, row.promptVersion, row.model, row.backend, row.reviewer], ['v2-grok-4.7-high-cursor', 'v2', 'grok-4.7-high', 'cursor', 'engine']);
  const plain = engineDeps(tmp());
  await replayRun({ pr: 207, round: 1 }, plain.deps);
  const old = lastRow(plain.deps);
  for (const key of ['armId', 'promptVersion', 'backend', 'target']) assert.equal(Object.hasOwn(old, key), false, key);
});

test('P2 a stale freeze of the arm stops the run with exit 2 and starts no engine run (breaks if the versioned check is skipped)', async () => {
  const stale = armDeps(tmp(), { checkEngineFreeze: () => ({ ok: true, promptSha256: 'ENG' }), checkVersionedFreeze: () => ({ ok: false, reason: 'the v2 engine prompt changed since the freeze' }) });
  const r = await replayRun({ pr: 207, round: 1, arm: ARM }, stale.deps);
  assert.deepEqual([r.exit, r.status], [2, 'frozen']);
  assert.equal(stale.calls.engine.length, 0);
});

const RANGE_SHAS = { base: sha('1'), head: sha('c') };
const rangeGit = () => (args) => (args[0] === 'rev-parse' ? { status: 0, stdout: `${String(args.at(-1)).startsWith('refs/seed/base') ? RANGE_SHAS.base : RANGE_SHAS.head}\n` } : { status: 0, stdout: '' });

test('P3 a range target replays with no PR read: git resolves the sides, runEngine gets the range, the row has pr and round null, the findings file sits under range/, and the run is audited (breaks if a range goes through fetchPr, or the audit is skipped)', async () => {
  const dir = tmp();
  const { deps, calls } = armDeps(dir, { git: rangeGit(), fetchPrFn: async () => { throw new Error('a range run must not read a PR'); } });
  const r = await replayRun({ range: 'refs/seed/base..refs/seed/head', set: 'gold', arm: ARM }, deps);
  assert.equal(r.status, 'ok');
  const a = calls.engine[0];
  assert.deepEqual([a.range, a.sha40, a.base40, a.pr], [`${RANGE_SHAS.base}..${RANGE_SHAS.head}`, RANGE_SHAS.head, RANGE_SHAS.base, undefined]);
  const row = lastRow(deps);
  assert.deepEqual([row.pr, row.round, row.sha40, row.base40, row.set, row.target], [null, null, RANGE_SHAS.head, RANGE_SHAS.base, 'gold', { range: 'refs/seed/base..refs/seed/head' }]);
  assert.ok(row.findingsPath.startsWith(path.join(deps.outRoot, 'range', RANGE_SHAS.head.slice(0, 8))), row.findingsPath);
  assert.equal(readLines(deps.auditOpts.statePath).length, 1, 'the engine audit ran for the range run');
});

test('P3b a range side that git cannot resolve is tree_unbuildable and starts no engine run (breaks if an unknown ref reaches the engine)', async () => {
  const { deps, calls } = armDeps(tmp(), { git: (args) => (args[0] === 'rev-parse' ? { status: 128, stdout: '' } : { status: 0, stdout: '' }), fetchPrFn: async () => { throw new Error('no PR'); } });
  const r = await replayRun({ range: 'refs/seed/base..refs/seed/head', set: 'gold', arm: ARM }, deps);
  assert.deepEqual([r.exit, r.status], [1, 'tree_unbuildable']);
  assert.equal(calls.engine.length, 0);
});

test('P4 a no-files run is a skipped row with its code, exit 0, no findings file and no audit line (breaks if a skip is written as failed or audited)', async () => {
  const { deps } = armDeps(tmp());
  deps.runEngine = async () => ({ status: 'skipped', reasonCode: 'no-files', reason: 'no-files: every changed file is an excluded path', record: null, recordPath: null, tracePath: null, baseConfig: { source: 'current checkout', sha256: 'abc' } });
  const r = await replayRun({ pr: 207, round: 1, arm: ARM }, deps);
  assert.deepEqual([r.exit, r.status], [0, 'skipped']);
  const row = lastRow(deps);
  assert.deepEqual([row.status, row.reasonCode, row.findingsPath, row.findingCount], ['skipped', 'no-files', null, 0]);
  assert.match(row.reason, /^no-files/);
  assert.equal(existsSync(deps.auditOpts.statePath), false, 'a skip made no run to audit');
});

test('P5 an arm or a range target with the old reviewer is refused with exit 2 and runs nothing (breaks if the old path runs and ignores the arm)', async () => {
  for (const target of [{ pr: 207, round: 1, arm: ARM }, { range: 'refs/seed/base..refs/seed/head', set: 'gold' }]) {
    const { deps, calls } = armDeps(tmp(), { git: rangeGit() });
    const r = await replayRun({ ...target, reviewer: 'cursor-review' }, deps);
    assert.deepEqual([r.exit, r.status], [2, 'refused']);
    assert.match(r.reason, /engine/);
    assert.deepEqual([calls.runReview.length, calls.engine.length], [0, 0]);
  }
});

// ---------- re-p4-harness-followups, group 3: the ledger of an arm or range replay (item 6) ----------
// An arm or range run on the live cursor ledger is refused by liveClash, so it needs a ledger of its own. A scratch ledger must never take a run out of the budget gate:
//  M1 an arm or range replay with no ledger gets one under outRoot; a plain replay keeps the live ledger -> the arm run is left on the live ledger (refused) or the plain run moves
//  M2 the budget gate counts the live ledger beside the default scratch ledger                           -> a default-ledger replay ignores the live runs
//  M3 the budget gate counts the live ledger beside an explicit --ledger scratch (replay.mjs:132)        -> --ledger hides the live runs from the gate
//  M4 the starts of the scratch ledger are copied to the live ledger, once                               -> the live week never sees the run
//  M5 a start that sits in both ledgers counts once                                                      -> the union double-counts a mirrored start
const liveStarts = (file, n) => writeFileSync(file, Array.from({ length: n }, (_, i) => `${JSON.stringify({ ts: '2026-11-02T10:00:00.000Z', phase: 'start', id: `i${i}`, ref: `eval-${i}`, sessionId: 'review-eval' })}\n`).join(''));

function ledgerDeps(over = {}) {
  const dir = tmp();
  const engineConfigPath = path.join(dir, 'engine-config.json');
  writeFileSync(engineConfigPath, JSON.stringify({ local_review: { retry_max: 1 } }));
  const live = path.join(dir, 'live-ledger.jsonl');
  const { deps, calls } = armDeps(dir, { engineConfigPath, liveLedgerPath: live, ...over });
  return { dir, deps, calls, live };
}

test('M1 an arm or range replay with no ledger gets its own under outRoot, and a replay with no arm keeps the live ledger (breaks if an arm run is left on the live ledger, which liveClash refuses)', async () => {
  const a = ledgerDeps();
  delete a.deps.ledgerPath;
  assert.equal((await replayRun({ pr: 207, round: 1, arm: ARM }, a.deps)).status, 'ok');
  assert.equal(a.calls.engine[0].ledgerPath, path.join(a.deps.outRoot, 'ledger.jsonl'));
  const r = ledgerDeps({ git: rangeGit() });
  delete r.deps.ledgerPath;
  assert.equal((await replayRun({ range: 'refs/seed/base..refs/seed/head', set: 'gold', arm: ARM }, r.deps)).status, 'ok');
  assert.equal(r.calls.engine[0].ledgerPath, path.join(r.deps.outRoot, 'ledger.jsonl'));
  const plain = ledgerDeps({ checkEngineFreeze: () => ({ ok: true, promptSha256: 'ENG' }) });
  delete plain.deps.ledgerPath;
  await replayRun({ pr: 207, round: 1 }, plain.deps);
  assert.equal(plain.calls.engine[0].ledgerPath, plain.live, 'no arm and no range: the live ledger, as before');
});

test('M2 the budget gate counts the live ledger when an arm replay runs on its default scratch ledger (breaks if the default ledger hides the live runs, so an arm run could pass a full eval budget)', async () => {
  const go = async (n) => {
    const t = ledgerDeps();
    delete t.deps.ledgerPath;
    liveStarts(t.live, n);
    const r = await replayRun({ pr: 207, round: 1, arm: ARM }, t.deps);
    return [r.exit, r.status, t.calls.engine.length];
  };
  assert.deepEqual(await go(38), [0, 'ok', 1], '38 live + 2 = 40, within the budget of 40');
  assert.deepEqual(await go(39), [3, 'cap', 0], '39 live + 2 = 41, over');
});

test('M3 the budget gate counts the live ledger when --ledger names a scratch file (breaks if an explicit scratch ledger hides the live runs: replay.mjs:132)', async () => {
  const go = async (n) => {
    const t = ledgerDeps();
    t.deps.ledgerPath = path.join(t.dir, 'scratch.jsonl');
    liveStarts(t.live, n);
    const r = await replayRun({ pr: 207, round: 1, arm: ARM }, t.deps);
    return [r.exit, r.status, t.calls.engine.length];
  };
  assert.deepEqual(await go(38), [0, 'ok', 1]);
  assert.deepEqual(await go(39), [3, 'cap', 0]);
});

test('M4 the starts of an arm replay are copied to the live ledger by id, once (breaks if the live week never sees an arm run, or a rerun writes the start twice)', async () => {
  const t = ledgerDeps();
  delete t.deps.ledgerPath;
  t.deps.runEngine = async (a) => {
    t.calls.engine.push(a);
    reserveRun(a.ledgerPath, { ref: 'eval-arm', model: 'grok-4.7-high', band: null, sessionId: 'review-eval', repo: 'x', purpose: 'review' }, { now: () => Date.parse('2026-11-02T17:00:00Z') });
    return { status: 'ok', record: engineRecord(), recordPath: t.calls.recordPath, tracePath: path.join(t.dir, 'no-trace.json'), baseConfig: { source: 'current checkout', sha256: 'abc' } };
  };
  await replayRun({ pr: 207, round: 1, arm: ARM }, t.deps);
  const mine = () => readLedger(t.live).entries.filter((e) => e.phase === 'start' && e.sessionId === 'review-eval');
  assert.equal(mine().length, 1, 'the start is in the live ledger');
  await replayRun({ pr: 207, round: 1, arm: ARM }, t.deps);
  assert.equal(mine().length, 2, 'the second run adds its own start, and the first is not written again');
  assert.equal(new Set(mine().map((e) => e.id)).size, 2);
});

test('M5 a start that sits in both ledgers counts once (breaks if the union of the two ledgers counts a copied start twice, so a mirrored run uses two slots)', async () => {
  const t = ledgerDeps();
  delete t.deps.ledgerPath;
  liveStarts(t.live, 38);
  mkdirSync(t.deps.outRoot, { recursive: true });
  liveStarts(path.join(t.deps.outRoot, 'ledger.jsonl'), 1);
  const r = await replayRun({ pr: 207, round: 1, arm: ARM }, t.deps);
  assert.deepEqual([r.exit, r.status], [0, 'ok'], '38 live starts, one of them also in the scratch ledger: 38 + 2 = 40');
});

// ---------- re-p4-harness-followups, seat NO GO 2026-12-03: the Cursor path of replayRun (replay.mjs:188-204) ----------
// The Cursor reviewer takes no arm and no range, so the default ledger is the live one. An explicit scratch --ledger is the one case where it writes a start away from the live ledger.
//  C1 a Cursor replay on an explicit scratch ledger copies its start to the live ledger   -> the live week never sees the run (the engine path does mirror, replay.mjs:185)
//  C2 a Cursor replay of kind shadow copies nothing                                       -> a shadow run double-writes (shadow.mjs mirrors its own ledger)
//  C3 a Cursor replay on the live ledger copies nothing and leaves one start              -> the live ledger is copied onto itself
function cursorLedgerDeps(over = {}) {
  const dir = tmp();
  const live = path.join(dir, 'live-ledger.jsonl');
  const scratch = path.join(dir, 'scratch-ledger.jsonl');
  const { deps, calls } = baseDeps(dir, { liveLedgerPath: live, ledgerPath: scratch, ...over });
  const inner = deps.runReview;
  deps.runReview = async (opts, d) => {
    reserveRun(opts.ledgerPath, { ref: 'eval-cursor', model: 'grok-4.7-high', band: null, sessionId: 'review-eval', repo: 'x', purpose: 'review' }, { now: () => Date.parse('2026-11-02T17:00:00Z') });
    return inner(opts, d);
  };
  return { dir, deps, calls, live, scratch };
}
const startsOf = (file) => readLedger(file).entries.filter((e) => e.phase === 'start');

test('C1 a Cursor replay on an explicit scratch ledger leaves its start in the live ledger, once (breaks if the Cursor path skips the mirror, so the live week and the cap never see the run)', async () => {
  const t = cursorLedgerDeps();
  const r = await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([r.exit, r.status], [0, 'ok']);
  assert.equal(startsOf(t.scratch).length, 1, 'the run reserved its start on the scratch ledger');
  assert.equal(startsOf(t.live).length, 1, 'the start is copied to the live ledger');
  assert.equal(startsOf(t.live)[0].id, startsOf(t.scratch)[0].id);
});

test('C2 a Cursor replay of kind shadow copies nothing to the live ledger (breaks if the shadow kind is mirrored here as well as by shadow.mjs)', async () => {
  const t = cursorLedgerDeps();
  const r = await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review', kind: 'shadow' }, t.deps);
  assert.deepEqual([r.exit, r.status], [0, 'ok']);
  assert.equal(startsOf(t.scratch).length, 1);
  assert.equal(startsOf(t.live).length, 0);
});

test('M5c a Cursor start that sits in both ledgers counts once, and a second replay copies only its own start (breaks if the mirror copies a start twice or the budget union counts it twice)', async () => {
  const t = cursorLedgerDeps();
  await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.equal(startsOf(t.live).length, 1);
  const r = await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.equal(r.status, 'ok');
  assert.equal(startsOf(t.scratch).length, 2);
  assert.equal(startsOf(t.live).length, 2, 'the first start is not written again');
  assert.equal(new Set(startsOf(t.live).map((e) => e.id)).size, 2);
  const full = cursorLedgerDeps();
  liveStarts(full.live, 39);
  mkdirSync(path.dirname(full.scratch), { recursive: true });
  liveStarts(full.scratch, 1);
  const ok = await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review' }, full.deps);
  assert.deepEqual([ok.exit, ok.status], [0, 'ok'], '39 live starts, one of them also in the scratch ledger: 39 + 1 = 40, within the budget of 40');
});

test('C3 a Cursor replay on the live ledger itself leaves one start (breaks if the mirror copies a ledger onto itself)', async () => {
  const t = cursorLedgerDeps();
  t.deps.ledgerPath = t.live;
  const r = await replayRun({ pr: 207, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([r.exit, r.status], [0, 'ok']);
  assert.equal(startsOf(t.live).length, 1);
});

// ---------- re-demote-mechanism, carried finding of the p4 harness followups CLI run 1 (the mirror lines of replay.mjs) ----------
// The code comment says a failed mirror heals at the next replay. It does not when that replay uses another scratch ledger: the budget gate reads the live ledger and its own scratch ledger only.
//  PM1 a failed mirror is retried before the next replay's budget gate   -> the live week and the cap never count the run whose copy failed
test('PM1 a start whose copy to the live ledger failed still counts at the next replay on another scratch ledger (breaks if the mirror result is discarded and no retry runs before the budget gate)', async () => {
  const t = cursorLedgerDeps();
  liveStarts(t.live, 39);
  t.deps.mirror = async () => { throw new Error('ledger lock busy'); };
  const first = await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([first.exit, first.status], [0, 'ok'], '39 live starts and the run: 40, within the budget of 40');
  assert.equal(startsOf(t.live).length, 39, 'the copy failed, so the live ledger is one start short');
  delete t.deps.mirror;
  t.deps.ledgerPath = path.join(t.dir, 'scratch-ledger-b.jsonl');
  const second = await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([second.exit, second.status], [3, 'cap'], 'the first run is the 40th start, so the second is over the budget of 40');
  assert.equal(startsOf(t.live).length, 40, 'the pending copy is written once the mirror works again');
});

//  PM2 a copy still pending after the retry stops the next replay   -> the live week is unknown, so the cap cannot be checked
test('PM2 a copy that is still pending after the retry stops the next replay on another scratch ledger (breaks if the retry result is ignored and the budget gate reads the live ledger only)', async () => {
  const t = cursorLedgerDeps();
  liveStarts(t.live, 39);
  t.deps.mirror = async () => { throw new Error('ledger lock busy'); };
  const first = await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([first.exit, first.status], [0, 'ok']);
  t.deps.ledgerPath = path.join(t.dir, 'scratch-ledger-b.jsonl');
  const second = await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([second.exit, second.status], [3, 'cap'], 'the mirror still fails, so the first run is not in the live week');
  assert.match(second.reason, /pending/);
  assert.equal(startsOf(t.live).length, 39, 'a stopped replay starts nothing');
});

//  PM3 a path added to the pending file while the retry runs stays in it   -> the rewrite keeps what another replay appended
test('PM3 a path that another replay adds to the pending file during the retry is kept (breaks if the rewrite uses only the list read before the retry)', async () => {
  const t = cursorLedgerDeps();
  const pending = `${t.live}.pending-mirrors`;
  t.deps.mirror = async () => { throw new Error('ledger lock busy'); };
  await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.ok(existsSync(pending), 'the failed copy is in the pending file');
  let calls = 0;
  t.deps.mirror = async () => {
    calls += 1;
    if (calls === 1) writeFileSync(pending, `${readFileSync(pending, 'utf8')}${path.join(t.dir, 'added-during-retry.jsonl')}\n`);
    return { ok: true, copied: 0 };
  };
  t.deps.ledgerPath = path.join(t.dir, 'scratch-ledger-b.jsonl');
  await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.ok(existsSync(pending), 'the pending file is not deleted while a path added during the retry is still in it');
  assert.match(readFileSync(pending, 'utf8'), /added-during-retry\.jsonl/);
});

// ---------- re-demote-mechanism, counsel brief T1 and T2 on PR 949 ----------
//  T1a a pending copy whose source ledger is gone stays pending            -> the lost start would leave the live week for good
//  T1b a pending copy whose source ledger is unreadable stays pending      -> same
//  T1c a relative scratch path is stored absolute in the pending file      -> a retry from another folder would read another file
//  T1d a run that left no scratch ledger records no pending entry          -> guard: an entry for a ledger that never existed would stop every later replay
//  T2a the retry waits for the live ledger lock and fails closed           -> a rewrite outside the lock drops what another process appended
//  T2b a second read of the pending file that fails keeps the file        -> a failed read must never count as an empty list
const pendingOf = (t) => `${t.live}.pending-mirrors`;
const pendFirstRun = async (t) => {
  liveStarts(t.live, 5);
  t.deps.mirror = async () => { throw new Error('ledger lock busy'); };
  const first = await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.deepEqual([first.exit, first.status], [0, 'ok']);
  assert.ok(existsSync(pendingOf(t)), 'the failed copy is named in the pending file');
  delete t.deps.mirror;
  t.deps.ledgerPath = path.join(t.dir, 'scratch-ledger-b.jsonl');
};
const nextReplay = (t) => replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);

test('T1a a pending copy whose source ledger is gone stays pending and stops the next replay (breaks if a missing source counts as a finished copy, so the lost start leaves the live week)', async () => {
  const t = cursorLedgerDeps();
  await pendFirstRun(t);
  rmSync(t.scratch);
  const second = await nextReplay(t);
  assert.deepEqual([second.exit, second.status], [3, 'cap']);
  assert.match(readFileSync(pendingOf(t), 'utf8'), /scratch-ledger\.jsonl/, 'the entry is kept');
});

test('T1b a pending copy whose source ledger is unreadable stays pending and stops the next replay (breaks if an unreadable source counts as a finished copy)', async () => {
  const t = cursorLedgerDeps();
  await pendFirstRun(t);
  rmSync(t.scratch);
  mkdirSync(t.scratch); // a folder where the ledger was: it exists and cannot be read as a file
  const second = await nextReplay(t);
  assert.deepEqual([second.exit, second.status], [3, 'cap']);
  assert.match(readFileSync(pendingOf(t), 'utf8'), /scratch-ledger\.jsonl/, 'the entry is kept');
});

test('T1c a relative scratch ledger path is stored absolute in the pending file (breaks if the path is stored as given, so a retry from another folder reads another file)', async () => {
  const t = cursorLedgerDeps();
  liveStarts(t.live, 5);
  t.deps.ledgerPath = path.relative(process.cwd(), t.scratch);
  assert.ok(!path.isAbsolute(t.deps.ledgerPath), 'the setup path is relative');
  t.deps.mirror = async () => { throw new Error('ledger lock busy'); };
  await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  const lines = readFileSync(pendingOf(t), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 1);
  assert.ok(path.isAbsolute(lines[0]), `the stored path is absolute: ${lines[0]}`);
});

test('T1d a run that left no scratch ledger records no pending entry (breaks if a missing source at the first copy is recorded as pending, which would stop every later replay for good)', async () => {
  const t = cursorLedgerDeps();
  t.deps.runReview = async () => ({ exit: 1, error: 'no run was reserved' });
  await replayRun({ pr: 31, round: 1, reviewer: 'cursor-review' }, t.deps);
  assert.equal(existsSync(t.scratch), false, 'the setup left no scratch ledger');
  assert.equal(existsSync(pendingOf(t)), false, 'nothing to copy, nothing pending');
});

test('T2a the retry fails closed while another process holds the live ledger lock, and leaves the pending file as it was (breaks if the retry reads and rewrites the file outside the lock)', async () => {
  const t = cursorLedgerDeps();
  await pendFirstRun(t);
  const line = readFileSync(pendingOf(t), 'utf8').trim();
  const before = `${line}\n${line}\n`; // a duplicate line: any rewrite of the file (it writes each path once) shows as a change
  writeFileSync(pendingOf(t), before);
  const lock = `${t.live}.lock`;
  writeFileSync(lock, `${process.pid} held-by-the-test`); // a fresh lock of a live process
  try {
    const second = await nextReplay(t);
    assert.deepEqual([second.exit, second.status], [3, 'cap']);
    assert.match(second.reason, /pending/);
    assert.equal(readFileSync(pendingOf(t), 'utf8'), before, 'the pending file is untouched');
  } finally { rmSync(lock, { force: true }); }
});

test('T2b a second read of the pending file that fails keeps the file and stops the replay (breaks if a failed read counts as an empty list, so the file is removed and the pending starts are forgotten)', async () => {
  const t = cursorLedgerDeps();
  await pendFirstRun(t);
  const pending = pendingOf(t);
  t.deps.mirror = async () => { rmSync(pending); mkdirSync(pending); return { ok: true, copied: 1 }; }; // the first copy of the retry; then the pending file cannot be read
  const second = await nextReplay(t);
  assert.deepEqual([second.exit, second.status], [3, 'cap']);
  assert.ok(existsSync(pending), 'the unreadable pending file is kept');
});

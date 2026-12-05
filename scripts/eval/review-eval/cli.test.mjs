// Failure modes (P0 spec section 2 cli.mjs: exit codes 0 ok, 1 failed, 2 refused, 3 cap).
//  an unknown subcommand exits 1, not 0         -> default branch returns 0
//  replay with a changed prompt exits 2         -> main swallows the refusal
//  replay with a used budget exits 3            -> main maps cap to 1
//  replay needs --pr and --round (or --all-majors) -> missing args start a run
//  labels export over the week cap exits 2      -> main maps the refusal to 0
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { goldView, main } from './cli.mjs';
import * as realContext from '../../github/local-review/context.mjs';

// Every folder a test makes is recorded here and removed after the run: only folders this file created.
const made = [];
const tmp = () => {
  const dir = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'cli-'));
  made.push(dir);
  return dir;
};
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const quiet = () => { const out = []; return { out, stdout: (s) => out.push(String(s)), stderr: (s) => out.push(String(s)) }; };

test('an unknown subcommand exits 1', async () => {
  // Breaks when: the default branch of main returns 0.
  assert.equal(await main(['bogus'], quiet()), 1);
  assert.equal(await main([], quiet()), 1);
});

test('replay without --pr/--round and without --all-majors exits 2 and runs nothing', async () => {
  // Breaks when: missing arguments fall through to a run.
  let ran = 0;
  const io = { ...quiet(), replayRun: async () => { ran += 1; return { exit: 0 }; } };
  assert.equal(await main(['replay'], io), 2);
  assert.equal(ran, 0);
});

test('replay passes the replayRun exit code through: frozen is 2, cap is 3, ok is 0', async () => {
  // Breaks when: main maps every non-zero exit to 1.
  const run = (exit) => main(['replay', '--pr', '207', '--round', '1'], { ...quiet(), replayRun: async () => ({ exit }) });
  assert.deepEqual([await run(0), await run(2), await run(3)], [0, 2, 3]);
});

test('replay --all-majors --build-only runs one build per distinct (pr, round) and reports the count', async () => {
  // Breaks when: --all-majors replays each finding (duplicates) or starts agents.
  const calls = [];
  const io = {
    ...quiet(),
    loadFindings: async () => [{ pr: 1, round: 1 }, { pr: 1, round: 1 }, { pr: 2, round: 2 }],
    replayRun: async (a) => { calls.push(a); return { exit: 0, status: 'built' }; },
  };
  assert.equal(await main(['replay', '--all-majors', '--build-only'], io), 0);
  assert.equal(calls.length, 2);
  assert.equal(calls.every((c) => c.buildOnly === true), true);
});

test('labels export over the week cap exits 2', async () => {
  // Breaks when: main ignores the refusal from exportPairs.
  const dir = tmp();
  const file = path.join(dir, 'pairs.json');
  const pairs = Array.from({ length: 21 }, (_, i) => ({ kind: 'same_issue', pr: 1, sha: 's', file: 'f', line: i, engine: { title: `t${i}` }, cr: {}, judge: {} }));
  writeFileSync(file, JSON.stringify(pairs));
  assert.equal(await main(['labels', 'export', '--pairs', file, '--dir', dir], quiet()), 2);
});

test('score reads --linktype and report prints n, raw agreement, kappa, the NOTE status and per-class recall (breaks if the labels file is not passed to the scorecard or report drops a line)', async () => {
  // Breaks when: scoreCmd stops passing linkTypes, or the report table leaves out the agreement or per-class rows.
  const dir = tmp();
  const sha40 = 'a'.repeat(40);
  writeFileSync(path.join(dir, 'findings.json'), JSON.stringify({ findings: [{ file: 'src/a.mjs', line: 10, severity: 'major', title: 'bug' }] }));
  writeFileSync(path.join(dir, 'runs.jsonl'), `${JSON.stringify({ set: 'holdout', pr: 5, round: 1, sha40, status: 'ok', ts: '2026-11-04T00:00:00Z', promptSha256: 'P', findingsPath: path.join(dir, 'findings.json') })}\n`);
  const dataset = { findings: [{ key: '5:1', pr: 5, sha40, path: 'src/a.mjs', startLine: 10, endLine: 10, severity: 'Major', verdict: 'real', source: 'inline' }], zeroMajorPrs: [] };
  writeFileSync(path.join(dir, 'dataset-resolved.json'), JSON.stringify(dataset));
  const lt = path.join(dir, 'lt.json');
  writeFileSync(lt, JSON.stringify({ labels: { '5:1': { final: 'same-file' } } }));
  const cfg = { judgeModels: { grok: 'opus' }, freeze: { promptSha256: 'P' } };
  const io = quiet();
  assert.equal(await main(['report', '--dir', dir, '--linktype', lt], { ...io, cfg }), 0);
  const text = io.out.join('\n');
  assert.match(text, /Judge agreement \| n=0, raw n\/a, kappa n\/a, NOTE/);
  assert.match(text, /same-issue recall.*1\/1/i);
  assert.match(text, /same-file \| 100% \(1\/1\)/);
});

// ---------- phase 1 bridge: engine reviewer, run sets, engine freeze ----------

test('replay --only keeps one set, and --reviewer reaches replayRun; with no flag the reviewer is left to replayRun (breaks if --only is ignored or the reviewer is dropped)', async () => {
  const calls = [];
  const io = {
    ...quiet(),
    loadFindings: async () => [{ pr: 1, round: 1, set: 'holdout' }, { pr: 2, round: 1, set: 'dev' }, { pr: 3, round: 2, set: 'holdout' }],
    replayRun: async (a) => { calls.push(a); return { exit: 0, status: 'ok' }; },
  };
  assert.equal(await main(['replay', '--all-majors', '--only', 'holdout', '--reviewer', 'cursor-review'], io), 0);
  assert.deepEqual(calls.map((c) => [c.pr, c.set, c.reviewer]), [[1, 'holdout', 'cursor-review'], [3, 'holdout', 'cursor-review']]);
  calls.length = 0;
  await main(['replay', '--all-majors'], io);
  assert.equal(calls.length, 3);
  assert.equal(calls.every((c) => c.reviewer === undefined), true);
  assert.equal(await main(['replay', '--all-majors', '--only', 'nope'], io), 2);
});

test('freeze --engine records the engine prompt hashes in the config and leaves the old freeze (breaks if freeze --engine writes the cursor-review hash)', async () => {
  const file = path.join(tmp(), 'config.json');
  writeFileSync(file, JSON.stringify({ freeze: { promptSha256: 'old' } }));
  const io = quiet();
  assert.equal(await main(['freeze', '--engine', '--config', file, '--root', fileURLToPath(new URL('../../..', import.meta.url))], io), 0);
  const { buildEnginePrompt } = await import('../../github/local-review/prompt.mjs');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(cfg.engineFreeze.promptSha256.full, buildEnginePrompt({ mode: 'full' }).promptSha256);
  assert.equal(cfg.freeze.promptSha256, 'old');
});

test('score judges engine runs against the engine freeze, and report prints the funnel and the withdrawn misses (breaks if engine rows are checked against the old freeze or a line is missing)', async () => {
  const dir = tmp();
  const sha40 = 'b'.repeat(40);
  writeFileSync(path.join(dir, 'findings.json'), JSON.stringify({ findings: [{ file: 'src/other.mjs', line: 3, severity: 'minor', title: 'x' }], withdrawn: [{ id: 'w1', path: 'src/a.mjs', line: 11, severity: 'major', reason: 'r' }] }));
  const funnel = { raw: 1, withdrawn: 1, dropped: { byReason: { 'no-file': 1 } }, posted: 1 };
  writeFileSync(path.join(dir, 'runs.jsonl'), `${JSON.stringify({ reviewer: 'engine', set: 'holdout', pr: 5, round: 1, sha40, status: 'ok', ts: '2026-11-04T00:00:00Z', promptSha256: 'E1', funnel, findingsPath: path.join(dir, 'findings.json') })}\n`);
  writeFileSync(path.join(dir, 'dataset-resolved.json'), JSON.stringify({ findings: [{ key: '5:1', pr: 5, sha40, path: 'src/a.mjs', startLine: 10, endLine: 10, severity: 'Major', verdict: 'real', source: 'inline' }], zeroMajorPrs: [] }));
  const lt = path.join(dir, 'lt.json');
  writeFileSync(lt, JSON.stringify({ labels: { '5:1': { final: 'within-hunk' } } }));
  const cfg = { judgeModels: { grok: 'opus' }, freeze: { promptSha256: 'OLD' }, engineFreeze: { promptSha256: { full: 'E1', delta: 'D1' } } };
  const io = quiet();
  assert.equal(await main(['report', '--dir', dir, '--linktype', lt], { ...io, cfg }), 0);
  const text = io.out.join('\n');
  assert.match(text, /Strict Major recall \| 0% \(0\/1\)/);
  assert.match(text, /Funnel, 1 run\(s\) \| raw 1, withdrawn 1, dropped 1 \(no-file 1\), posted 1/);
  assert.match(text, /Holdout misses the reviewer withdrew \| 1 of 1 \(no data: 0\)/);
});

test('replay --body full reaches replayRun as bodyMode; with no flag bodyMode is left to replayRun (breaks if the flag is dropped)', async () => {
  const calls = [];
  const io = { ...quiet(), replayRun: async (a) => { calls.push(a); return { exit: 0, status: 'ok' }; } };
  await main(['replay', '--pr', '207', '--round', '1', '--body', 'full'], io);
  await main(['replay', '--pr', '207', '--round', '1'], io);
  assert.deepEqual(calls.map((c) => c.bodyMode), ['full', undefined]);
});

test('replay --all-majors goes on past a per-ref cap and stops on the eval budget or headroom; the end exit is 1 for a skipped ref-cap round, 3 for a budget stop (breaks if any exit 3 stops the batch)', async () => {
  const majors = [{ pr: 1, round: 1, set: 'holdout' }, { pr: 2, round: 1, set: 'holdout' }, { pr: 3, round: 1, set: 'holdout' }];
  const batch = async (answer) => {
    const calls = [];
    const io = { ...quiet(), loadFindings: async () => majors, replayRun: async (a) => { calls.push(a.pr); return answer(a.pr); } };
    const code = await main(['replay', '--all-majors'], io);
    return { calls, code };
  };
  const refCap = await batch((pr) => (pr === 1 ? { exit: 3, status: 'cap', reason: 'ref-cap reached (8)' } : { exit: 0, status: 'ok' }));
  assert.deepEqual([refCap.calls, refCap.code], [[1, 2, 3], 1]);
  for (const reason of ['eval-budget (eval 120, global 5)', 'headroom (eval 3, global 240)']) {
    const stopped = await batch((pr) => (pr === 2 ? { exit: 3, status: 'cap', reason } : { exit: 0, status: 'ok' }));
    assert.deepEqual([stopped.calls, stopped.code], [[1, 2], 3], reason);
  }
});

test('report prints the body-mode counts and the excluded runs (breaks if the report drops the line)', async () => {
  const dir = tmp();
  const sha40 = 'a'.repeat(40);
  const row = (pr, over) => JSON.stringify({ set: 'holdout', pr, round: 1, sha40, status: 'ok', ts: '2026-11-04T00:00:00Z', promptSha256: 'P', findingsPath: path.join(dir, 'findings.json'), ...over });
  writeFileSync(path.join(dir, 'findings.json'), JSON.stringify({ findings: [] }));
  writeFileSync(path.join(dir, 'runs.jsonl'), [row(5, { bodyMode: 'withheld' }), row(6, { bodyMode: 'full' }), row(7, {})].join('\n'));
  writeFileSync(path.join(dir, 'dataset-resolved.json'), JSON.stringify({ findings: [], zeroMajorPrs: [] }));
  const io = quiet();
  assert.equal(await main(['report', '--dir', dir], { ...io, cfg: { judgeModels: { grok: 'opus' }, freeze: { promptSha256: 'P' } } }), 0);
  assert.match(io.out.join('\n'), /Runs, 3 \(1 excluded\) \| body mode: withheld 1, full 1, unknown 1/);
});


test('score checks each run against the freeze of its own reviewer: engine and cursor-review rows in one archive both count (breaks if one freeze judges every row)', async () => {
  const dir = tmp();
  const find = path.join(dir, 'findings.json');
  writeFileSync(find, JSON.stringify({ findings: [] }));
  const row = (pr, extra) => ({ set: 'holdout', pr, round: 1, sha40: String(pr).repeat(40).slice(0, 40), status: 'ok', ts: '2026-11-04T00:00:00Z', findingsPath: find, ...extra });
  const runs = [row(5, { reviewer: 'engine', promptSha256: 'E1' }), row(6, { reviewer: 'cursor-review', promptSha256: 'OLD' }), row(7, { promptSha256: 'E1' }), row(8, { reviewer: 'engine', promptSha256: 'STALE' })];
  writeFileSync(path.join(dir, 'runs.jsonl'), `${runs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  writeFileSync(path.join(dir, 'dataset-resolved.json'), JSON.stringify({ findings: [], zeroMajorPrs: [] }));
  const cfg = { judgeModels: { grok: 'opus' }, freeze: { promptSha256: 'OLD' }, engineFreeze: { promptSha256: { full: 'E1', delta: 'D1' } } };
  const io = quiet();
  assert.equal(await main(['score', '--dir', dir, '--linktype', path.join(dir, 'none.json')], { ...io, cfg }), 0);
  assert.equal(JSON.parse(io.out.join('\n')).excludedRuns, 1, 'only the engine row with a stale hash leaves; the row with no reviewer uses the fallback freeze');
});

// ---------- eval contract (re-eval-contract): budget report, judge family, versioned freeze, holdout spend, config keys ----------
// Failure modes:
//  K1 the dead key judgeModel ("sonnet") comes back in config.json      -> no test reads the live file
//  K2 the reserve or suites list ships with a PR number in it          -> a list filled by hand
//  K3 P1 is not closed at 75 in the live config                        -> evalScopes missing
//  J1 a reviewer family with no judgeModels entry falls back to a judge -> judgeModelFor returns a default
//  J2 a judge of the reviewer's own family is accepted                 -> no family compare
//  J3 score runs a run whose reviewer family has no judge              -> score does not call judgeModelFor
//  B1 the budget report drops a scope, an input source or a cut case   -> one line missing
//  B2 the budget report writes something                               -> it is not read only
//  H1 plain score or report writes the holdout-spend ledger            -> write not behind --holdout-spend
//  H2 a spend line carries a PR number                                 -> the run row is copied
//  H3 a run of a stale (not frozen) arm writes a spend line           -> no frozen check
//  F1 freeze --engine --prompt-version v2 writes engineFreeze          -> the old path runs
//  F2 score mixes two engine prompt versions in one card               -> one frozen hash for all engine rows
import { existsSync } from 'node:fs';
import { familyOfModel, judgeModelFor, loadConfig } from './config.mjs';

test('K1 K2 K3 the live config.json: no judgeModel key, well-formed reserve and suites, P1 closed at 75, a valid judge for grok', () => {
  // Breaks when: the dead key comes back, a list entry is malformed, or a scope cap changes.
  // The list contents are not pinned: re-holdout-rotate owns config.json next and moves PRs between them.
  const cfg = loadConfig();
  assert.equal(Object.hasOwn(cfg, 'judgeModel'), false);
  assert.ok(Array.isArray(cfg.reserve) && cfg.reserve.every((r) => Number.isInteger(r.pr) && Object.hasOwn(r, 'answerKeySource')));
  assert.deepEqual(Object.keys(cfg.suites).sort(), ['capability', 'regression']);
  assert.ok(Object.values(cfg.suites).every((l) => Array.isArray(l) && l.every(Number.isInteger)));
  assert.deepEqual(cfg.evalScopes, { P1: 75, P4: 120, P6: 120 });
  assert.equal(familyOfModel(judgeModelFor(cfg, 'grok')), 'claude');
  assert.equal(cfg.p4.controlsMin, 15);
});

test('J1 J2 judgeModelFor refuses a family with no entry and a judge of the same family; familyOfModel reads the model name', () => {
  // Breaks when: a missing family falls back to a default judge, or a Claude judge is accepted for a Claude reviewer.
  assert.equal(judgeModelFor({ judgeModels: { grok: 'opus' } }, 'grok'), 'opus');
  assert.throws(() => judgeModelFor({ judgeModels: { grok: 'opus' } }, 'claude'), (e) => e.code === 'NO_JUDGE');
  assert.throws(() => judgeModelFor({}, 'grok'), (e) => e.code === 'NO_JUDGE');
  assert.throws(() => judgeModelFor({ judgeModels: { claude: 'sonnet' } }, 'claude'), (e) => e.code === 'SAME_FAMILY');
  assert.throws(() => judgeModelFor({ judgeModels: { grok: 'grok4x' } }, 'grok'), (e) => e.code === 'UNKNOWN_FAMILY');
  assert.deepEqual(['opus', 'claude-opus-5-5', 'sonnet', 'grok-4.7-high', 'composer-2.5', 'x'].map(familyOfModel), ['claude', 'claude', 'claude', 'grok', 'composer', null]);
});

const scoreDir = (rows) => {
  const dir = tmp();
  const find = path.join(dir, 'findings.json');
  writeFileSync(find, JSON.stringify({ findings: [] }));
  const runs = rows.map((r, i) => ({ set: 'holdout', pr: 5 + i, round: 1, sha40: 'c'.repeat(40), status: 'ok', ts: '2026-11-13T00:00:00Z', findingsPath: find, ...r }));
  writeFileSync(path.join(dir, 'runs.jsonl'), `${runs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  writeFileSync(path.join(dir, 'dataset-resolved.json'), JSON.stringify({ findings: [], zeroMajorPrs: [] }));
  return dir;
};
const freezeCfg = { judgeModels: { grok: 'opus' }, freeze: { promptSha256: 'OLD' }, engineFreeze: { promptSha256: { full: 'E1' } }, engineFreezes: { v2: { promptSha256: { full: 'E2' } } } };

test('J3 score refuses (exit 2) a run whose reviewer family has no judge entry', async () => {
  // Breaks when: scoreCmd does not check the judge of each reviewer family.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }, { reviewer: 'claude-backend', promptSha256: 'C1' }]);
  const io = quiet();
  assert.equal(await main(['score', '--dir', dir], { ...io, cfg: freezeCfg }), 2);
  assert.match(io.out.join('\n'), /no judge model for reviewer family/);
});

test('F2 score refuses engine runs of two prompt versions in one card; one version scores against its own freeze', async () => {
  // Breaks when: all engine rows are judged against engineFreeze, or two versions mix in one scorecard.
  const mixed = scoreDir([{ reviewer: 'engine', promptVersion: 'v1', promptSha256: 'E1' }, { reviewer: 'engine', promptVersion: 'v2', promptSha256: 'E2' }]);
  assert.equal(await main(['score', '--dir', mixed], { ...quiet(), cfg: freezeCfg }), 2);
  const v2 = scoreDir([{ reviewer: 'engine', promptVersion: 'v2', promptSha256: 'E2' }]);
  const io = quiet();
  assert.equal(await main(['score', '--dir', v2], { ...io, cfg: freezeCfg }), 0);
  assert.equal(JSON.parse(io.out.join('\n')).excludedRuns, 0);
});

test('score refuses engine runs of a prompt version with no freeze (they never count as clean holdout)', async () => {
  // Breaks when: a null frozen hash makes hashStale false and unfrozen rows score as holdout.
  const dir = scoreDir([{ reviewer: 'engine', promptVersion: 'v2', promptSha256: 'X' }]);
  const io = quiet();
  assert.equal(await main(['score', '--dir', dir], { ...io, cfg: { ...freezeCfg, engineFreezes: {} } }), 2);
  assert.match(io.out.join('\n'), /no engine freeze for v2/);
});

test('single replay: a reserve PR is refused and runs nothing; the default set comes from config (dev here), not holdout', async () => {
  // Breaks when: replay --pr skips setOf, so a reserve PR is replayed and scored as holdout.
  const calls = [];
  const cfg = { holdoutExclude: [217], reserve: [{ pr: 300, answerKeySource: null }] };
  const io = { ...quiet(), cfg, replayRun: async (a) => { calls.push(a); return { exit: 0 }; } };
  assert.equal(await main(['replay', '--pr', '300', '--round', '1'], io), 2);
  assert.equal(calls.length, 0);
  assert.equal(await main(['replay', '--pr', '217', '--round', '1'], io), 0);
  assert.equal(await main(['replay', '--pr', '5', '--round', '1'], io), 0);
  assert.deepEqual(calls.map((c) => c.set), ['dev', 'holdout']);
});

test('holdout spend counts only ok runs that score keeps: not a failed build, a full-body leak or incomplete coverage', async () => {
  // Breaks when: rows that score excludes (or that made no model call) are counted as holdout spend.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }, { reviewer: 'engine', promptSha256: 'E1', status: 'tree_unbuildable' }, { reviewer: 'engine', promptSha256: 'E1', bodyMode: 'full' }, { reviewer: 'engine', promptSha256: 'E1', coverageComplete: false }]);
  const ledger = path.join(tmp(), 'h.jsonl');
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  assert.equal(JSON.parse(readFileSync(ledger, 'utf8').trim()).holdoutRuns, 1);
});

test('holdout spend counts a re-run of one round once, as score keeps only the newest row (CodeRabbit CLI minor on 60570913)', async () => {
  // Breaks when: holdoutSpendLines reads the raw runs instead of the rows evaluateRuns keeps.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }]);
  const rows = readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim();
  const again = JSON.stringify({ ...JSON.parse(rows), ts: '2026-11-13T01:00:00Z' });
  writeFileSync(path.join(dir, 'runs.jsonl'), `${rows}\n${again}\n`);
  const ledger = path.join(tmp(), 'h.jsonl');
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  assert.equal(JSON.parse(readFileSync(ledger, 'utf8').trim()).holdoutRuns, 1);
});

test('holdout spend keeps both arms of one round: one line per reviewer (CodeRabbit CLI major on 90fb577)', async () => {
  // Breaks when: the spend dedupe keys a round without the reviewer, so one A/B arm replaces the other.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }, { reviewer: 'cursor-review', promptSha256: 'OLD' }]);
  const rows = readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => ({ ...JSON.parse(l), pr: 5 }));
  writeFileSync(path.join(dir, 'runs.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const ledger = path.join(tmp(), 'h.jsonl');
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  const lines = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.reviewer, l.holdoutRuns]).sort(), [['cursor-review', 1], ['engine', 1]]);
});

test('holdout spend judges a row with no reviewer by the same freeze as score: in a folder with engine runs, that is the engine freeze (CodeRabbit CLI minor on 90fb577)', async () => {
  // Breaks when: the spend helper maps a missing reviewer to the cursor-review freeze while score uses the engine hash.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }, { promptSha256: 'OLD' }, { promptSha256: 'E1' }]);
  const ledger = path.join(tmp(), 'h.jsonl');
  const io = quiet();
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...io, cfg: freezeCfg, spendLedger: ledger }), 0);
  const excluded = JSON.parse(io.out.filter((s) => s.startsWith('{')).join('\n')).excludedRuns;
  const lines = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(excluded, 1, 'score excludes the no-reviewer row with OLD');
  // The engine row and the no-reviewer row with E1 count; the no-reviewer row with OLD (excluded by score) does not.
  assert.deepEqual(lines.map((l) => [l.reviewer, l.promptSha256, l.holdoutRuns]).sort(), [['engine', 'E1', 1], ['none', 'E1', 1]]);
});

test('an invalid --scope exits 2 before any write (no --out card, no spend line)', async () => {
  // Breaks when: the scope is checked after the --out scorecard is written.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }]);
  const out = path.join(tmp(), 'card.json');
  const ledger = path.join(tmp(), 'h.jsonl');
  assert.equal(await main(['score', '--dir', dir, '--out', out, '--holdout-spend', '--scope', 'P9'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 2);
  assert.deepEqual([existsSync(out), existsSync(ledger)], [false, false]);
});

test('H1 H2 H3 score --holdout-spend writes one line per frozen arm, no PR id; plain score and report write nothing', async () => {
  // Breaks when: the write is not behind the flag, a PR number is copied, or a stale arm is counted.
  const dir = scoreDir([{ reviewer: 'engine', promptSha256: 'E1' }, { reviewer: 'engine', promptSha256: 'E1', set: 'dev' }, { reviewer: 'engine', promptSha256: 'E1' }]);
  const ledger = path.join(tmp(), 'spend', 'holdout-spend.jsonl');
  assert.equal(await main(['score', '--dir', dir], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  assert.equal(await main(['report', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  assert.equal(existsSync(ledger), false);
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger, now: () => Date.parse('2026-11-13T20:00:00Z') }), 0);
  const lines = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0], { ts: '2026-11-13T20:00:00.000Z', reviewer: 'engine', promptVersion: 'v1', promptSha256: 'E1', holdoutRuns: 2, scope: 'P4' });
  const stale = scoreDir([{ reviewer: 'engine', promptSha256: 'STALE' }]);
  const ledger2 = path.join(tmp(), 'h2.jsonl');
  await main(['score', '--dir', stale, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger2 });
  assert.equal(existsSync(ledger2), false);
});

test('F1 freeze --engine --prompt-version v2 writes engineFreezes.v2 and leaves engineFreeze; an unknown version exits 2', async () => {
  // Breaks when: the flag is ignored (engineFreeze is overwritten with the v2 hash) or v9 is accepted.
  const file = path.join(tmp(), 'config.json');
  writeFileSync(file, JSON.stringify({ engineFreeze: { promptSha256: { full: 'KEEP' } } }));
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  assert.equal(await main(['freeze', '--engine', '--prompt-version', 'v2', '--config', file, '--root', root], quiet()), 0);
  const { buildEnginePrompt } = await import('../../github/local-review/prompt.mjs');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(cfg.engineFreezes.v2.promptSha256.full, buildEnginePrompt({ mode: 'full', promptVersion: 'v2' }).promptSha256);
  assert.equal(cfg.engineFreeze.promptSha256.full, 'KEEP');
  assert.equal(await main(['freeze', '--engine', '--prompt-version', 'v9', '--config', file, '--root', root], quiet()), 2);
});

const budgetFixture = () => {
  const dir = tmp();
  const ledger = path.join(dir, 'ledger.jsonl');
  const row = (i, sessionId) => JSON.stringify({ ts: '2026-11-03T12:00:00Z', phase: 'start', id: `${sessionId}-${i}`, ref: 'r', sessionId });
  writeFileSync(ledger, `${[...Array.from({ length: 75 }, (_, i) => row(i, 'review-eval')), ...Array.from({ length: 4 }, (_, i) => row(i, 'review-shadow'))].join('\n')}\n`);
  const ds = path.join(dir, 'ds.json');
  const major = (pr) => ({ pr, severity: 'Major', verdict: 'real', round: 1, path: 'a.mjs' });
  writeFileSync(ds, JSON.stringify({ prs: [], findings: [...[1, 2, 3, 4, 5, 6, 7, 8].map(major), ...[217, 222, 225, 238].map(major)] }));
  const goldDir = path.join(dir, 'gold');
  const live = loadConfig();
  const cfg = { cursorEvalBudget: 120, cursorHeadroom: 60, evalScopes: { P1: 75, P4: 120, P6: 120 }, p4: live.p4, holdoutExclude: [217, 222, 225, 238], reserve: [], suites: { regression: [1, 2, 217], capability: [3] } };
  return { ledger, ds, goldDir, cfg };
};

test('B1 B2 budget --json on a fixture ledger: P1 75 used and closed, P4 120 free, inputs with their sources, four cut cases, reserve count', async () => {
  // Breaks when: a scope, an input source, a cut case or the reserve count is missing, or the verb writes a file.
  const f = budgetFixture();
  const io = quiet();
  const before = readFileSync(f.ledger, 'utf8');
  const spend = path.join(tmp(), 'spend.jsonl');
  assert.equal(await main(['budget', '--ledger', f.ledger, '--dataset', f.ds, '--gold-dir', f.goldDir, '--json'], { ...io, cfg: f.cfg, spendLedger: spend, now: () => Date.parse('2026-11-13T20:00:00Z') }), 0);
  assert.equal(readFileSync(f.ledger, 'utf8'), before);
  assert.equal(existsSync(spend), false);
  const r = JSON.parse(io.out.join('\n'));
  assert.deepEqual(r.scopes.P1, { used: 75, cap: 75, free: 0 });
  assert.deepEqual(r.scopes.P4, { used: 0, cap: 120, free: 120 });
  assert.deepEqual(r.inputs.sources, { holdout: 'dataset + config.json holdoutExclude', dev: 'dataset + config.json holdoutExclude', gold: 'gold loader', controls: 'planned (config.json p4.controlsMin; clean-controls.json has 0)' });
  assert.deepEqual([r.inputs.holdout, r.inputs.dev, r.inputs.gold, r.inputs.controls], [8, 4, 0, 15]);
  assert.equal(r.cases.length, 4);
  assert.deepEqual(r.reserve, { total: 0, noSource: 0, bySource: {} });
  assert.equal(existsSync(f.goldDir), false);
});

test('B1 budget text report: each case states the gold targets that get a call, and a case that does not fit states the shortfall', async () => {
  // Breaks when: the text drops the gold line or prints a negative case as a fit.
  const f = budgetFixture();
  const io = quiet();
  assert.equal(await main(['budget', '--ledger', f.ledger, '--dataset', f.ds, '--gold-dir', f.goldDir], { ...io, cfg: f.cfg, now: () => Date.parse('2026-11-13T20:00:00Z') }), 0);
  const text = io.out.join('\n');
  assert.match(text, /P1 75 used of 75 \(closed\)/);
  assert.match(text, /P4 0 used of 120, 120 free/);
  assert.match(text, /holdout 1 run per arm, winner evidence 32 starts: .*gold targets with a call 0 of 0/);
  assert.match(text, /holdout 2 runs per arm, winner evidence 32 starts: DOES NOT FIT, short by 7 engine calls/);
  assert.match(text, /holdout 2 runs per arm, winner evidence 40 starts: DOES NOT FIT, short by 14 engine calls/);
  assert.match(text, /reserve PRs 0, with no answer-key source 0/);
  assert.match(text, /dataset PRs with no suite in config\.json: 8 of 12 \(regression 3, capability 1\)/);
});

test('budget without --dataset exits 2 and names the flag', async () => {
  // Breaks when: a missing dataset gives counts of 0 that read as real.
  const io = quiet();
  assert.equal(await main(['budget', '--ledger', path.join(tmp(), 'l.jsonl')], { ...io, cfg: loadConfig() }), 2);
  assert.match(io.out.join('\n'), /--dataset/);
});

// ---------- pass-through commands, gold report, goldView (card re-gold-assemble phase 1) ----------

const fakeMains = (calls, exits) => Object.fromEntries(Object.entries(exits).map(([name, exit]) => [name, async (a) => { calls.push([name, a]); return exit; }]));

test('mine, seed and dispositions pass argv.slice(1) to their own main and return its exit code (breaks if the command name is passed along, the args are dropped, or the exit is mapped to 0)', async () => {
  const calls = [];
  const io = { ...quiet(), cfg: {}, mains: fakeMains(calls, { mine: 0, seed: 2, dispositions: 3 }) };
  assert.equal(await main(['mine', '--from', '1', '--flag'], io), 0);
  assert.equal(await main(['seed', 'create', '--x', 'y'], io), 2);
  assert.equal(await main(['dispositions', 'sweep', '--json'], io), 3);
  assert.deepEqual(calls, [['mine', ['--from', '1', '--flag']], ['seed', ['create', '--x', 'y']], ['dispositions', ['sweep', '--json']]]);
});

test('adjudicate-cr passes argv.slice(1) to its own main and returns its exit code (breaks if the command name is passed along, the args are dropped, or the exit is mapped to 0)', async () => {
  const calls = [];
  const io = { ...quiet(), cfg: {}, mains: fakeMains(calls, { 'adjudicate-cr': 2 }) };
  assert.equal(await main(['adjudicate-cr', 'run', '--limit', '3', '--confirm-headless'], io), 2);
  assert.deepEqual(calls, [['adjudicate-cr', ['run', '--limit', '3', '--confirm-headless']]]);
  io.mains = fakeMains(calls, { 'adjudicate-cr': 0 });
  assert.equal(await main(['adjudicate-cr', 'plan', '--json'], io), 0);
  assert.deepEqual(calls.at(-1), ['adjudicate-cr', ['plan', '--json']]);
});

const SHA = 'a'.repeat(40);
const goldRow = (i, over = {}) => ({ id: `fx-${i}`, source: 'A', suite: 'regression', split: 'dev', target: { pr: 900000 + i, round: 1, sha40: SHA }, file: 'src/a.mjs', severity: 'major', linkType: 'within-hunk', labels: [], provenance: { fx: true }, ...over });
const goldRun = (from, count, over = {}) => Array.from({ length: count }, (_, k) => goldRow(from + k, over));
const B_PROV = { test: 'node --test fx.test.mjs', failureSha256: 'b'.repeat(64) };
/** 20 A + 15 B + 15 C majors, one CR critical: majors 51, majors across A/B/C 50. Every done-when bar is met. */
function baseRows() {
  const c = goldRun(36, 15, { source: 'C', suite: 'capability', split: 'reserve' }).map((r) => ({ ...r, target: { ...r.target, repo: 'fx/repo' } }));
  return [...goldRun(1, 20), ...goldRun(21, 15, { source: 'B', suite: 'capability', split: 'holdout', provenance: { ...B_PROV } }), ...c, goldRow(51, { source: 'CR', severity: 'critical' })];
}
function goldDir(rows, controls = 30) {
  const dir = tmp();
  writeFileSync(path.join(dir, 'rows.json'), JSON.stringify(rows));
  const list = Array.from({ length: controls }, (_, i) => ({ id: `fx-c${i}`, split: 'dev', target: { pr: 800000 + i, round: 1, sha40: SHA }, provenance: { fx: true } }));
  writeFileSync(path.join(dir, 'clean-controls.json'), JSON.stringify(list));
  return dir;
}
/** records: the engine records the report reads (io.readEngineRecords); the default is none, so no test reads the real records folder. */
async function report(rows, { controls = 30, extra = [], io = {}, records = [] } = {}) {
  const sink = quiet();
  const code = await main(['gold', 'report', '--gold-dir', goldDir(rows, controls), ...extra], { ...sink, cfg: {}, readEngineRecords: () => records, ...io });
  return { code, text: sink.out.join('\n') };
}

test('gold report counts rows by source, suite, severity and split, majors by source, Gold B tests and controls (breaks if a count reads the wrong field or a zero key is dropped)', async () => {
  const { code, text } = await report(baseRows(), { extra: ['--json'] });
  const r = JSON.parse(text);
  assert.equal(code, 0);
  assert.deepEqual(r.bySource, { A: 20, B: 15, C: 15, CR: 1 });
  assert.deepEqual(r.bySuite, { regression: 21, capability: 30 });
  assert.deepEqual(r.bySeverity, { critical: 1, major: 50, minor: 0 });
  assert.deepEqual(r.bySplit, { dev: 21, holdout: 15, reserve: 15 });
  assert.deepEqual(r.majors, { total: 51, bySource: { A: 20, B: 15, C: 15, CR: 1 } });
  assert.deepEqual(r.goldB, { rows: 15, withBreakingTest: 15, missingBreakingTest: 0 });
  assert.equal(r.cleanControls, 30);
  const plain = (await report(baseRows())).text;
  assert.match(plain, /source A 20, B 15, C 15, CR 1/);
  assert.match(plain, /clean controls 30/);
});

test('gold report never prints a row id, a PR number or a sha, as text or JSON (breaks if the report lists rows or targets)', async () => {
  for (const extra of [[], ['--json']]) {
    const { code, text } = await report(baseRows(), { extra });
    assert.equal(code, 0);
    assert.match(text, extra.length ? /"rows": 51/ : /gold rows 51/);
    assert.doesNotMatch(text, /fx-/);
    assert.doesNotMatch(text, /9000\d\d|8000\d\d/);
    assert.equal(text.includes(SHA), false);
    assert.equal(text.includes('b'.repeat(64)), false);
  }
});

const BARS = { majors: 'majors across A/B/C >= 50', breaking: 'every Gold B row has a breaking test', regression: 'regression suite non-empty', capability: 'capability suite non-empty', controls: 'clean controls >= 30' };

test('gold report exits 0 and prints PASS on every done-when line when all bars are met (breaks if a bar is off by one or a PASS line is missing)', async () => {
  const { code, text } = await report(baseRows());
  assert.equal(code, 0);
  for (const name of Object.values(BARS)) assert.ok(text.split('\n').some((l) => l.startsWith(`PASS ${name}`)), name);
  assert.doesNotMatch(text, /FAIL/);
});

const edges = {
  majors: () => { const rows = baseRows(); rows[40] = { ...rows[40], severity: 'minor' }; return { rows }; },
  breaking: () => { const rows = baseRows(); rows[25] = { ...rows[25], provenance: { failureSha256: B_PROV.failureSha256 } }; return { rows }; },
  regression: () => ({ rows: baseRows().map((r) => ({ ...r, suite: 'capability' })) }),
  capability: () => ({ rows: baseRows().map((r) => ({ ...r, suite: 'regression' })) }),
  controls: () => ({ rows: baseRows(), controls: 29 }),
};

for (const [key, make] of Object.entries(edges)) {
  test(`gold report exits 3 when only "${BARS[key]}" is missed at its edge (breaks if the bar is off by one, reads the wrong field, or fails another line)`, async () => {
    const { rows, controls } = make();
    // One gold target has an engine record, so an empty regression suite is a real miss (map, re-gold-assemble Done when).
    const { code, text } = await report(rows, { controls, records: [{ pr: 900001, findings: [] }] });
    assert.equal(code, 3);
    const fails = text.split('\n').filter((l) => l.startsWith('FAIL'));
    assert.equal(fails.length, 1);
    assert.ok(fails[0].includes(BARS[key]), fails[0]);
  });
}

test('an empty regression suite with 0 gold targets that have an engine record prints NOT YET and does not fail the report (breaks if it still fails, or prints PASS)', async () => {
  const rows = baseRows().map((r) => ({ ...r, suite: 'capability' }));
  const { code, text } = await report(rows, { records: [{ pr: 123, findings: [] }] });
  assert.equal(code, 0);
  assert.ok(text.split('\n').includes('NOT YET regression suite non-empty (not yet possible: 0 gold targets have an engine record)'), text);
  assert.doesNotMatch(text, /FAIL/);
  const json = JSON.parse((await report(rows, { extra: ['--json'] })).text);
  const bar = json.bars.find((b) => b.name === BARS.regression);
  assert.deepEqual({ pass: bar.pass, state: bar.state, engineTargets: json.engineTargets }, { pass: true, state: 'not-yet', engineTargets: 0 });
});

test('the regression row prints the count of gold targets with an engine record, matched by pull request, and passes on a non-empty suite (breaks if the count reads the wrong field or a record of another PR counts)', async () => {
  const records = [{ pr: 900001, findings: [] }, { pr: 900002, findings: [] }, { pr: 900002, findings: [] }, { pr: 7, findings: [] }];
  const { code, text } = await report(baseRows(), { records });
  assert.equal(code, 0);
  assert.match(text, /PASS regression suite non-empty \(21; gold targets with an engine record 2\)/);
});

test('a Gold C row of another repository never counts as a target with an engine record, even when its number equals a record number; an A or CR row with that number counts (breaks if the match ignores target.repo)', async () => {
  const rows = baseRows().map((r) => ({ ...r, suite: 'capability' }));
  const cRow = rows.find((r) => r.source === 'C');
  const onlyC = await report(rows, { records: [{ pr: cRow.target.pr, findings: [] }] });
  assert.equal(onlyC.code, 0, 'the C number matches a record of this repository by chance: still 0 targets');
  assert.match(onlyC.text, /NOT YET regression suite non-empty \(not yet possible: 0 gold targets have an engine record\)/);
  const crRow = rows.find((r) => r.source === 'CR');
  const aRow = rows.find((r) => r.source === 'A');
  for (const t of [crRow, aRow]) {
    const hit = await report(rows, { records: [{ pr: t.target.pr, findings: [] }] });
    assert.equal(hit.code, 3, `${t.source} row counts`);
    assert.match(hit.text, /FAIL regression suite non-empty \(0; gold targets with an engine record 1\)/);
  }
  const range = rows.map((r) => (r === aRow ? { ...r, target: { range: `${'c'.repeat(40)}..${'d'.repeat(40)}` } } : r));
  assert.equal((await report(range, { records: [{ pr: aRow.target.pr, findings: [] }] })).code, 0, 'a range target has no pull request');
});

test('a failed read of the engine records is a FAIL of the regression row, never NOT YET (breaks if a read error counts as 0 targets)', async () => {
  const rows = baseRows().map((r) => ({ ...r, suite: 'capability' }));
  const { code, text } = await report(rows, { io: { readEngineRecords: () => { throw new Error('EACCES PR 900001'); } } });
  assert.equal(code, 3);
  assert.ok(text.split('\n').includes('FAIL regression suite non-empty (engine records cannot be read)'), text);
  assert.doesNotMatch(text, /NOT YET|EACCES|900001/);
  const full = await report(baseRows(), { io: { readEngineRecords: () => { throw new Error('x'); } } });
  assert.equal(full.code, 3, 'a failed read fails even with a non-empty suite: the count is unknown');
});

test('gold report reads the engine records of --records-dir; a missing folder is a failed read (breaks if the flag is ignored or a missing folder counts as no records)', async () => {
  const rows = baseRows().map((r) => ({ ...r, suite: 'capability' }));
  const sink = quiet();
  const recDir = tmp();
  const head = path.join(recDir, 'fx-branch', 'a'.repeat(40));
  mkdirSync(head, { recursive: true });
  writeFileSync(path.join(head, 'run.json'), JSON.stringify({ pr: 900001, head: 'a'.repeat(40), findings: [] }));
  const code = await main(['gold', 'report', '--gold-dir', goldDir(rows), '--records-dir', recDir], { ...sink, cfg: {} });
  assert.equal(code, 3, 'one target has a record and the suite is empty');
  assert.match(sink.out.join('\n'), /FAIL regression suite non-empty \(0; gold targets with an engine record 1\)/);
  const missing = quiet();
  assert.equal(await main(['gold', 'report', '--gold-dir', goldDir(rows), '--records-dir', path.join(recDir, 'nope')], { ...missing, cfg: {} }), 3);
  assert.match(missing.out.join('\n'), /FAIL regression suite non-empty \(engine records cannot be read\)/);
  const empty = quiet();
  assert.equal(await main(['gold', 'report', '--gold-dir', goldDir(rows), '--records-dir'], { ...empty, cfg: {} }), 2, '--records-dir needs a value');
});

test('gold report counts a Gold B row as tested only when provenance.test and provenance.failureSha256 are both present (breaks if one field is enough)', async () => {
  const rows = baseRows();
  rows[20] = { ...rows[20], provenance: { test: B_PROV.test } };
  rows[21] = { ...rows[21], provenance: { failureSha256: B_PROV.failureSha256 } };
  const r = JSON.parse((await report(rows, { extra: ['--json'] })).text);
  assert.deepEqual(r.goldB, { rows: 15, withBreakingTest: 13, missingBreakingTest: 2 });
});

test('gold D reports fixed over records with a disposition and never changes the exit (breaks if unlabeled records count, a verdict-only record is ignored, or the bars move)', async () => {
  const dispositions = [{ disposition: 'fixed' }, { disposition: 'fixed' }, { verdict: 'real' }, { disposition: 'wrong' }, { disposition: 'unlabeled' }];
  const text = await report(baseRows(), { io: { dispositions } });
  assert.equal(text.code, 0);
  assert.match(text.text, /gold D[^\n]*0\.75[^\n]*3\/4/);
  const json = JSON.parse((await report(baseRows(), { extra: ['--json'], io: { dispositions } })).text);
  assert.deepEqual(json.goldD, { value: 0.75, fixed: 3, withDisposition: 4 });
});

test('gold D with no records prints the no-records line and no number (breaks if it prints 0 or NaN)', async () => {
  for (const io of [{}, { dispositions: [] }]) {
    const { text } = await report(baseRows(), { io });
    assert.match(text, /gold D: no disposition records/);
    assert.doesNotMatch(text, /gold D[^\n]*\d/);
  }
  const json = JSON.parse((await report(baseRows(), { extra: ['--json'] })).text);
  assert.equal(json.goldD, null);
});

test('gold with no subcommand exits 2 and a bad gold folder exits 1 (breaks if a usage error or a load error maps to 0)', async () => {
  assert.equal(await main(['gold'], { ...quiet(), cfg: {} }), 2);
  const dir = tmp();
  writeFileSync(path.join(dir, 'rows.json'), '{ not json');
  assert.equal(await main(['gold', 'report', '--gold-dir', dir], { ...quiet(), cfg: {} }), 1);
});

test('goldView adds truth.note to a Gold B row with provenance.truthNote and changes nothing else (breaks if A or C rows get truth, a B row with no truthNote gets one, or the input is mutated)', () => {
  const b = goldRow(1, { source: 'B', provenance: { ...B_PROV, truthNote: 'the bound flips' } });
  const bNo = goldRow(2, { source: 'B', provenance: { ...B_PROV } });
  const bNum = goldRow(3, { source: 'B', provenance: { ...B_PROV, truthNote: 7 } });
  const a = goldRow(4, { provenance: { truthNote: 'not a B row' } });
  const c = goldRow(5, { source: 'C' });
  const rows = [b, bNo, bNum, a, c];
  const before = JSON.stringify(rows);
  const out = goldView(rows);
  assert.equal(JSON.stringify(rows), before);
  assert.deepEqual(out[0].truth, { note: 'the bound flips' });
  assert.deepEqual({ ...out[0], truth: undefined }, { ...b, truth: undefined });
  assert.deepEqual(out.slice(1), [bNo, bNum, a, c]);
  assert.equal(Object.hasOwn(out[1], 'truth'), false);
  assert.equal(Object.hasOwn(b, 'truth'), false);
});

test('the unknown-command usage lists mine, seed, dispositions and gold (breaks if a new command is missing from the usage line)', async () => {
  const io = quiet();
  assert.equal(await main(['bogus'], { ...io, cfg: {} }), 1);
  for (const name of ['mine', 'seed', 'dispositions', 'gold', 'adjudicate-cr']) assert.match(io.out.join('\n'), new RegExp(`\\b${name}\\b`));
});

// ---------- seat fix round (card re-gold-assemble phase 2) ----------

const TOOL_NAMES = ['mine', 'seed', 'dispositions', 'adjudicate-cr'];
const BOOM = 'boom PR 9001 comment 123456789 key 9001:123456789';

test('the Gold B bar fails when there is no Gold B row (breaks if zero rows count as "every row has a breaking test")', async () => {
  const rows = [...baseRows().filter((r) => r.source !== 'B'), ...goldRun(100, 15)];
  const { code, text } = await report(rows);
  assert.equal(code, 3);
  const fails = text.split('\n').filter((l) => l.startsWith('FAIL'));
  assert.equal(fails.length, 1);
  assert.ok(fails[0].includes(BARS.breaking), fails[0]);
});

const dispositionsFile = (content) => {
  const file = path.join(tmp(), 'dispositions.json');
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
};

test('gold report --dispositions reads a JSON array of records for Gold D (breaks if the flag is ignored or the file is not read)', async () => {
  const file = dispositionsFile([{ disposition: 'fixed' }, { disposition: 'wrong' }, { verdict: 'real' }, { disposition: 'wont_fix' }]);
  const { code, text } = await report(baseRows(), { extra: ['--json', '--dispositions', file] });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(text).goldD, { value: 0.5, fixed: 2, withDisposition: 4 });
});

test('gold report --dispositions accepts the sweep file shape { findings: [records], unparsed }, counts it, and prints no key or number; an object with no findings array is exit 1 (breaks if only a bare array is read)', async () => {
  const records = [{ key: '9001:123456789', pr: 9001, disposition: 'fixed', verdict: 'real' }, { key: '9001:123456790', disposition: 'wrong' }, { key: '9002:5', verdict: 'real' }, { key: '9002:6', disposition: 'wont_fix' }];
  const file = dispositionsFile({ generatedAt: 'x', findings: records, unparsed: [{ key: '9001:1', reason: 'bad_shape' }] });
  const { code, text } = await report(baseRows(), { extra: ['--json', '--dispositions', file] });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(text).goldD, { value: 0.5, fixed: 2, withDisposition: 4 });
  assert.doesNotMatch(text, /9001|123456789|9002/);
  for (const bad of [{ findings: 'x' }, { records }, { unparsed: [] }]) {
    const res = await report(baseRows(), { extra: ['--dispositions', dispositionsFile(bad)] });
    assert.equal(res.code, 1);
    assert.match(res.text, /--dispositions/);
  }
});

test('gold report --dispositions with no value, or a value that starts with --, is a usage error with exit 2 (breaks if the next flag is taken as the file)', async () => {
  for (const extra of [['--dispositions'], ['--dispositions', '--json']]) {
    const { code, text } = await report(baseRows(), { extra });
    assert.equal(code, 2, extra.join(' '));
    assert.match(text, /--dispositions/);
  }
});

test('gold report --dispositions with a file that does not parse, or is not an array, exits 1 with a fixed message that holds no file content (breaks if the parse error text is printed)', async () => {
  for (const content of ['SECRETCONTENT { not json 9001', '{"SECRETCONTENT": 9001}']) {
    const { code, text } = await report(baseRows(), { extra: ['--dispositions', dispositionsFile(content)] });
    assert.equal(code, 1);
    assert.match(text, /--dispositions/);
    assert.doesNotMatch(text, /SECRETCONTENT|9001|at position|token/i);
  }
});

test('Gold D counts only fixed, wont_fix and wrong, and maps a verdict through VERDICT_OF (breaks if unlabeled, an unknown word or an unknown verdict counts)', async () => {
  const dispositions = [{ disposition: 'fixed' }, { disposition: 'garbage' }, { disposition: 'unlabeled' }, { verdict: 'noise' }, { verdict: 'unclear' }, { verdict: 'bogus' }, { disposition: 'wont_fix' }];
  const json = JSON.parse((await report(baseRows(), { extra: ['--json'], io: { dispositions } })).text);
  assert.deepEqual(json.goldD, { value: 0.25, fixed: 1, withDisposition: 4 });
});

test('a tool that throws prints one fixed line, exit 1, and never the error text (breaks if e.message reaches stdout or stderr)', async () => {
  for (const name of TOOL_NAMES) {
    const io = { ...quiet(), cfg: {}, mains: { [name]: async () => { throw new Error(BOOM); } } };
    assert.equal(await main([name, 'x'], io), 1);
    assert.equal(io.out.join('\n'), `${name} failed (internal)`);
    for (const id of ['9001', '123456789', 'boom']) assert.equal(io.out.join('\n').includes(id), false, id);
  }
});

test('mine, seed, dispositions, gold and adjudicate-cr run before the config is read: a config that throws blocks none of them and its text is never printed (breaks if loadConfig runs first)', async () => {
  const calls = [];
  const io = { ...quiet(), loadConfig: () => { throw new Error('{ not json PR 9001'); }, mains: fakeMains(calls, { mine: 0, seed: 2, dispositions: 0, 'adjudicate-cr': 0 }) };
  assert.equal(await main(['seed', '--config', path.join(tmp(), 'bad.json'), 'plan'], io), 2);
  assert.deepEqual(calls, [['seed', ['--config', calls[0][1][1], 'plan']]]);
  for (const name of ['mine', 'dispositions', 'adjudicate-cr']) assert.equal(await main([name, '--x'], io), 0);
  assert.equal(calls.length, 4);
  const sink = quiet();
  assert.equal(await main(['gold', 'report', '--gold-dir', goldDir(baseRows())], { ...sink, loadConfig: io.loadConfig, readEngineRecords: () => [] }), 0);
  assert.match(sink.out.join('\n'), /gold rows 51/);
  assert.equal(io.out.join('\n').includes('9001'), false);
});

test('a config that fails to load for another command exits 2 with a fixed line and no parse text (breaks if e.message is printed)', async () => {
  const io = { ...quiet(), loadConfig: () => { throw new Error('Unexpected token SECRET at position 9001'); } };
  assert.equal(await main(['score', '--dir', tmp()], io), 2);
  assert.equal(io.out.join('\n').includes('SECRET'), false);
  assert.match(io.out.join('\n'), /cannot read the config/);
});

for (const [name, usage] of [['mine', /mine-szz\.mjs/], ['seed', /seed\.mjs <verb>/], ['dispositions', /dispositions\.mjs/], ['adjudicate-cr', /adjudicate-cr\.mjs/]]) {
  test(`${name} --help reaches the real module and its usage text comes through io.stdout or io.stderr (breaks if the tool is not given the output hooks, or the command name is passed along)`, async () => {
    const io = quiet();
    const code = await main([name, '--help'], { ...io });
    assert.equal(code, 0);
    assert.match(io.out.join('\n'), usage);
  });
}

test('--gold-dir with no value or a value that starts with -- is refused with exit 2, for gold report and budget (breaks if it falls back to the real gold folder)', async () => {
  const ds = path.join(tmp(), 'ds.json');
  writeFileSync(ds, JSON.stringify({ prs: [], findings: [] }));
  const cases = [['budget', '--dataset', ds, '--gold-dir'], ['budget', '--dataset', ds, '--gold-dir', '--json'], ['gold', 'report', '--gold-dir'], ['gold', 'report', '--gold-dir', '--json']];
  for (const argv of cases) {
    const io = quiet();
    assert.equal(await main(argv, { ...io, cfg: {} }), 2, argv.join(' '));
    assert.match(io.out.join('\n'), /--gold-dir needs a value/);
  }
});

test('a gold file that fails validateRow gives an error that holds no row id (breaks if the GoldError text carries an id or a value)', async () => {
  const dir = tmp();
  writeFileSync(path.join(dir, 'rows.json'), JSON.stringify([goldRow('x', { id: 'fx-secret-9001', severity: 'huge' })]));
  const io = quiet();
  assert.equal(await main(['gold', 'report', '--gold-dir', dir], { ...io, cfg: {} }), 1);
  assert.match(io.out.join('\n'), /severity/);
  assert.doesNotMatch(io.out.join('\n'), /fx-secret|9001|huge/);
});

// ---------- re-p4-harness: arms, range targets, the gold-range batch, the scorecard by arm, the context freeze ----------
//  L1 the arm flags build one arm for replayRun; none of them -> no arm       -> the flags are dropped, or a run with no flag gets an arm
//  L2 --range is a single target with no PR; a bad combination exits 2        -> --range falls into the PR path
//  L3 --gold-ranges runs each range target once; a skip does not stop         -> a skip stops the batch or counts as ok
//  L4 score gives one card per arm, each against its own freeze               -> two arms are refused as mixed versions, or share one freeze
//  L5 report prints one section per arm                                       -> the report reads one card only
//  L6 the holdout spend keeps two arms of one version apart                   -> the spend key has no arm id
//  L7 freeze --engine --prompt-version records the contextVersion             -> the entry has no contextVersion
const replayStub = (calls, answer = () => ({ exit: 0, status: 'ok' })) => ({ ...quiet(), cfg: {}, replayRun: async (a) => { calls.push(a); return answer(a); } });

test('L1 replay --prompt-version, --model and --backend build one arm for replayRun, --arm-id names it, no flag gives no arm, an unknown prompt version exits 2 (breaks if the flags are dropped or an arm-less run gets an arm)', async () => {
  const calls = [];
  const io = replayStub(calls);
  await main(['replay', '--pr', '5', '--round', '1', '--prompt-version', 'v2', '--model', 'grok-4.7-high', '--backend', 'cursor'], io);
  await main(['replay', '--pr', '5', '--round', '1', '--prompt-version', 'v1', '--arm-id', 'my-arm'], io);
  await main(['replay', '--pr', '5', '--round', '1'], io);
  assert.deepEqual(calls[0].arm, { promptVersion: 'v2', model: 'grok-4.7-high', backend: 'cursor', armId: 'v2-grok-4.7-high-cursor' });
  assert.deepEqual(calls[1].arm, { promptVersion: 'v1', model: 'grok-4.7-high', backend: 'cursor', armId: 'my-arm' });
  assert.equal(calls[2].arm, undefined);
  calls.length = 0;
  io.loadFindings = async () => [{ pr: 1, round: 1, set: 'dev' }, { pr: 2, round: 1, set: 'dev' }];
  await main(['replay', '--all-majors', '--prompt-version', 'v2'], io);
  assert.deepEqual(calls.map((c) => c.arm?.armId), ['v2-grok-4.7-high-cursor', 'v2-grok-4.7-high-cursor']);
  calls.length = 0;
  assert.equal(await main(['replay', '--pr', '5', '--round', '1', '--prompt-version', 'v9'], io), 2);
  assert.equal(calls.length, 0);
});

test('L2 replay --range runs one range target with no PR and the given set (gold by default); --range with --pr, or a range with no two sides, exits 2 and runs nothing (breaks if a range goes down the PR path)', async () => {
  const calls = [];
  const io = replayStub(calls);
  const range = `${'1'.repeat(40)}..${'2'.repeat(40)}`;
  const empty = goldDir([]);
  assert.equal(await main(['replay', '--range', range, '--set', 'dev', '--prompt-version', 'v2', '--gold-dir', empty], io), 0);
  assert.equal(await main(['replay', '--range', range, '--gold-dir', empty], io), 0);
  assert.deepEqual(calls.map((c) => [c.range, c.set, c.pr, c.round, c.arm?.promptVersion]), [[range, 'dev', undefined, undefined, 'v2'], [range, 'gold', undefined, undefined, undefined]]);
  calls.length = 0;
  assert.equal(await main(['replay', '--range', range, '--pr', '5', '--round', '1'], io), 2);
  assert.equal(await main(['replay', '--range', 'nope'], io), 2);
  assert.equal(calls.length, 0);
});

test('L3 replay --gold-ranges runs each distinct range target once with the split of its row, leaves PR-form rows alone, and a skipped run neither stops the batch nor counts as ok; a refusal stops it (breaks if a skip stops the batch or counts as ok)', async () => {
  const R1 = `${'1'.repeat(40)}..${'2'.repeat(40)}`;
  const R2 = `${'3'.repeat(40)}..${'4'.repeat(40)}`;
  const R3 = `${'5'.repeat(40)}..${'6'.repeat(40)}`;
  const rows = [goldRow(1, { target: { range: R1 } }), goldRow(2, { target: { range: R1 }, file: 'src/b.mjs' }), goldRow(3, { target: { range: R2 }, source: 'B', suite: 'capability', split: 'holdout', provenance: { ...B_PROV } }), goldRow(4), goldRow(5, { target: { range: R3 }, split: 'reserve' })];
  const dir = goldDir(rows);
  const calls = [];
  const io = replayStub(calls, (a) => (a.range === R1 ? { exit: 0, status: 'skipped', reason: 'no-files: every changed file is an excluded path' } : { exit: 0, status: 'ok' }));
  assert.equal(await main(['replay', '--gold-ranges', '--gold-dir', dir, '--prompt-version', 'v2'], io), 0);
  assert.deepEqual(calls.map((c) => [c.range, c.set, c.arm?.armId]), [[R1, 'dev', 'v2-grok-4.7-high-cursor'], [R2, 'holdout', 'v2-grok-4.7-high-cursor']]);
  const summary = JSON.parse(io.out.at(-1));
  assert.deepEqual([summary.rounds.total, summary.rounds.ok, summary.rounds.skipped], [2, 1, 1]);
  const stopped = [];
  const stop = replayStub(stopped, () => ({ exit: 2, status: 'frozen', reason: 'the v2 engine prompt changed since the freeze' }));
  assert.equal(await main(['replay', '--gold-ranges', '--gold-dir', dir, '--prompt-version', 'v2'], stop), 2);
  assert.equal(stopped.length, 1);
});

const armRows = (over = [{}, {}]) => over.map((o, i) => ({ reviewer: 'engine', promptVersion: i === 0 ? 'v1' : 'v2', armId: i === 0 ? 'a-v1' : 'a-v2', promptSha256: i === 0 ? 'E1' : 'E2', ...o }));

test('L4 score gives one card per arm, each judged by the freeze of its own prompt version, and writes the grouped card with --out (breaks if two arms are refused as mixed versions, share one freeze, or the card is not grouped)', async () => {
  const dir = scoreDir(armRows());
  const io = quiet();
  const out = path.join(tmp(), 'card.json');
  assert.equal(await main(['score', '--dir', dir, '--out', out], { ...io, cfg: freezeCfg }), 0);
  const card = JSON.parse(io.out.join('\n'));
  assert.deepEqual(card.arms, ['a-v1', 'a-v2']);
  assert.deepEqual([card.perArm['a-v1'].excludedRuns, card.perArm['a-v2'].excludedRuns], [0, 0]);
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).arms, ['a-v1', 'a-v2']);
  const stale = scoreDir(armRows([{}, { promptSha256: 'E1' }]));
  const io2 = quiet();
  assert.equal(await main(['score', '--dir', stale], { ...io2, cfg: freezeCfg }), 0);
  const c2 = JSON.parse(io2.out.join('\n'));
  assert.deepEqual([c2.perArm['a-v1'].excludedRuns, c2.perArm['a-v2'].excludedRuns], [0, 1], 'the v2 arm is stale against its own freeze');
});

test('L5 report prints one section per arm, each with its own recall line (breaks if the report reads one card only)', async () => {
  const dir = scoreDir(armRows());
  const io = quiet();
  assert.equal(await main(['report', '--dir', dir], { ...io, cfg: freezeCfg }), 0);
  const text = io.out.join('\n');
  assert.match(text, /## Arm a-v1/);
  assert.match(text, /## Arm a-v2/);
  assert.equal(text.match(/Strict Major recall/g).length, 2);
});

test('L6 the holdout spend keeps two arms of one prompt version apart, one line each with its arm id (breaks if the newest-row key or the line key has no arm id)', async () => {
  const dir = scoreDir(armRows([{ promptVersion: 'v2', armId: 'x1', promptSha256: 'E2', pr: 5 }, { promptVersion: 'v2', armId: 'x2', promptSha256: 'E2', pr: 5 }]));
  const ledger = path.join(tmp(), 'h.jsonl');
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  const lines = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.armId, l.holdoutRuns]).sort(), [['x1', 1], ['x2', 1]]);
});

test('L7 freeze --engine --prompt-version records the contextVersion in the entry (none while no CONTEXT_VERSION exists) (breaks if the entry has no contextVersion)', async () => {
  const file = path.join(tmp(), 'config.json');
  writeFileSync(file, '{}');
  const root = fileURLToPath(new URL('../../..', import.meta.url));
  assert.equal(await main(['freeze', '--engine', '--prompt-version', 'v2', '--config', file, '--root', root], quiet()), 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).engineFreezes.v2.contextVersion, String(realContext.CONTEXT_VERSION ?? 'none'), 'the entry holds the real context version: none until context.mjs exports CONTEXT_VERSION');
});

// ---------- re-p4-harness: the critic's items 2 to 4 (reserve range, skipped rows in score, one arm id one arm) ----------
const RES = `${'1'.repeat(40)}..${'2'.repeat(40)}`;
const OPEN = `${'3'.repeat(40)}..${'4'.repeat(40)}`;
const reserveFixture = () => goldDir([goldRow(1, { target: { range: RES }, split: 'reserve' }), goldRow(2, { target: { range: RES }, source: 'B', suite: 'capability', split: 'holdout', provenance: { ...B_PROV } }), goldRow(3, { target: { range: OPEN } })]);

test('L8 replay --gold-ranges and replay --range refuse a range that a reserve row also names (breaks if a range shared by a reserve row and a holdout row is replayed, so the reserve tree is reviewed)', async () => {
  const dir = reserveFixture();
  const calls = [];
  assert.equal(await main(['replay', '--gold-ranges', '--gold-dir', dir, '--prompt-version', 'v2'], replayStub(calls)), 0);
  assert.deepEqual(calls.map((c) => c.range), [OPEN]);
  calls.length = 0;
  assert.equal(await main(['replay', '--range', RES, '--gold-dir', dir, '--prompt-version', 'v2'], replayStub(calls)), 2);
  assert.equal(calls.length, 0);
  assert.equal(await main(['replay', '--range', OPEN, '--gold-dir', dir, '--prompt-version', 'v2'], replayStub(calls)), 0);
  assert.equal(calls.length, 1);
});

test('L9 score leaves skipped rows out of the card and reports their count (breaks if a no-files skip is scored as a failed run of its arm)', async () => {
  const dir = scoreDir(armRows([{}, { status: 'skipped', reasonCode: 'no-files' }]));
  const io = quiet();
  const out = path.join(tmp(), 'card.json');
  assert.equal(await main(['score', '--dir', dir, '--out', out], { ...io, cfg: freezeCfg }), 0);
  const card = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(card.arms, ['a-v1']);
  assert.equal(card.skippedRuns, 1);
});

test('L10 score refuses one arm id on two prompt versions with exit 2 (breaks if two prompts are pooled into one arm and one freeze is dropped)', async () => {
  const dir = scoreDir(armRows([{ armId: 'same' }, { armId: 'same' }]));
  const io = quiet();
  assert.equal(await main(['score', '--dir', dir], { ...io, cfg: freezeCfg }), 2);
  assert.match(io.out.join('\n'), /same/);
});

test('L11 replay --range and --gold-ranges exit 2 on a --gold-dir that does not exist, so a typo cannot hide a reserve range (breaks if a missing folder reads as a gold set with no reserve row)', async () => {
  const calls = [];
  const missing = path.join(tmp(), 'no-such-gold');
  assert.equal(await main(['replay', '--range', RES, '--gold-dir', missing, '--prompt-version', 'v2'], replayStub(calls)), 2);
  assert.equal(await main(['replay', '--gold-ranges', '--gold-dir', missing, '--prompt-version', 'v2'], replayStub(calls)), 2);
  assert.equal(calls.length, 0);
});

// ---------- re-p4-harness-followups, group 1 (cli.mjs): items 9 and 10 and the operand nit ----------
//  C1 the holdout spend key has the range target                           -> two range targets that share a head count as one run
//  C2 a replay flag with no value, or with a flag as its value, exits 2     -> a trailing --set reads as absent and a gold range runs as holdout
//  C3 the arm flags refuse a missing operand the same way                   -> --model with no value reads as absent, so the run gets no arm
test('C1 holdout spend counts two range targets that share one head as two runs (breaks if the spend key drops the range target, so the second range replaces the first)', async () => {
  const RA = `${'1'.repeat(40)}..${'3'.repeat(40)}`;
  const RB = `${'2'.repeat(40)}..${'3'.repeat(40)}`;
  const dir = scoreDir([
    { reviewer: 'engine', promptSha256: 'E1', pr: null, round: null, target: { range: RA } },
    { reviewer: 'engine', promptSha256: 'E1', pr: null, round: null, target: { range: RB } },
  ]);
  const ledger = path.join(tmp(), 'h.jsonl');
  assert.equal(await main(['score', '--dir', dir, '--holdout-spend'], { ...quiet(), cfg: freezeCfg, spendLedger: ledger }), 0);
  assert.equal(JSON.parse(readFileSync(ledger, 'utf8').trim()).holdoutRuns, 2);
});

test('C2 replay refuses a flag with no value or with a flag as its value: exit 2, nothing runs (breaks if a trailing --set reads as absent, so a gold range runs under the default set)', async () => {
  const calls = [];
  const io = replayStub(calls);
  const range = `${'1'.repeat(40)}..${'2'.repeat(40)}`;
  const empty = goldDir([]);
  assert.equal(await main(['replay', '--range', range, '--gold-dir', empty, '--set'], io), 2);
  assert.equal(await main(['replay', '--range', range, '--gold-dir', empty, '--set', '--prompt-version', 'v2'], io), 2);
  assert.equal(await main(['replay', '--pr', '5', '--round', '1', '--set'], io), 2);
  assert.equal(calls.length, 0, 'no run starts on a flag with no value');
  assert.equal(await main(['replay', '--pr', '5', '--round', '1', '--set', 'dev'], io), 0, 'a flag with a value still runs');
});

test('C3 the arm flags refuse a missing operand: --model, --backend, --prompt-version and --arm-id with no value exit 2 (breaks if a flag with no operand reads as absent, so the run gets no arm or the default arm)', async () => {
  const calls = [];
  const io = replayStub(calls);
  for (const f of ['--model', '--backend', '--prompt-version', '--arm-id']) {
    assert.equal(await main(['replay', '--pr', '5', '--round', '1', f], io), 2, f);
    assert.equal(await main(['replay', '--pr', '5', '--round', '1', f, '--set', 'dev'], io), 2, `${f} followed by a flag`);
  }
  assert.equal(calls.length, 0);
});

// ---------- re-p4-harness-followups, group 3: the reserve-range check compares resolved shas (item 7) ----------
//  C4 a reserve row that spells a range with refs also blocks the same two commits spelled as full shas -> the check compares range text
test('C4 replay --range and --gold-ranges refuse a range that a reserve row names with other spelling: the check compares the resolved commits (breaks if the same two commits as refs and as full shas read as two ranges, so the reserve tree is reviewed)', async () => {
  const B = 'a'.repeat(40);
  const H = 'b'.repeat(40);
  const asRefs = 'refs/seed/b..refs/seed/h';
  const asShas = `${B}..${H}`;
  const git = (args) => {
    const side = String(args.at(-1)).replace(/\^\{commit\}$/, '');
    const sha = { 'refs/seed/b': B, 'refs/seed/h': H, [B]: B, [H]: H }[side];
    return sha ? { status: 0, stdout: `${sha}\n` } : { status: 128, stdout: '' };
  };
  const dir = goldDir([goldRow(1, { target: { range: asRefs }, split: 'reserve' }), goldRow(2, { target: { range: asShas }, source: 'B', suite: 'capability', split: 'holdout', provenance: { ...B_PROV } }), goldRow(3, { target: { range: OPEN } })]);
  const calls = [];
  const io = { ...replayStub(calls), git };
  assert.equal(await main(['replay', '--range', asShas, '--gold-dir', dir, '--prompt-version', 'v2'], io), 2);
  assert.equal(calls.length, 0, 'the sha spelling of a reserve range is never replayed');
  assert.equal(await main(['replay', '--gold-ranges', '--gold-dir', dir, '--prompt-version', 'v2'], io), 0);
  assert.deepEqual(calls.map((c) => c.range), [OPEN], 'the batch leaves the sha-spelled reserve range out');
});

// ---------- re-demote-mechanism, carried finding of PR 939 CLI run 1 (cli.mjs:125, replayGoldRangesCmd) ----------
//  CM1 a ref-form range target moves after the reserve check -> the run resolves the text again and can reach a reserved pair
test('CM1 replay --gold-ranges hands each run the commit pair that the reserve check resolved, not the range text (breaks if a ref that moves after the check lets the run review other commits, possibly a reserved pair)', async () => {
  const B = 'a'.repeat(40);
  const H1 = 'b'.repeat(40);
  const H2 = 'c'.repeat(40);
  const G1 = 'd'.repeat(40);
  const G2 = 'e'.repeat(40);
  let moved = false;
  const git = (args) => {
    const side = String(args.at(-1)).replace(/\^\{commit\}$/, '');
    const sha = { 'refs/seed/b': B, 'refs/seed/h': moved ? H2 : H1, 'refs/seed/g': moved ? G2 : G1 }[side];
    return sha ? { status: 0, stdout: `${sha}\n` } : { status: 128, stdout: '' };
  };
  const dir = goldDir([goldRow(1, { target: { range: 'refs/seed/b..refs/seed/h' } }), goldRow(2, { target: { range: 'refs/seed/b..refs/seed/g' } })]);
  const calls = [];
  const io = { ...replayStub(calls, () => { moved = true; return { exit: 0, status: 'ok' }; }), git };
  assert.equal(await main(['replay', '--gold-ranges', '--gold-dir', dir, '--prompt-version', 'v2'], io), 0);
  assert.deepEqual(calls.map((c) => c.range), [`${B}..${H1}`, `${B}..${G1}`], 'each run gets the pair as it resolved at collection, before any ref moved');
});

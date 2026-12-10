// Tests for card coord-seat-run2-ask: pre-pr refuses a counted CLI review run 2 until Dave's tap for that branch and head is recorded.
// Run: node --test scripts/github/pre-pr-cli-run2.test.mjs
// The ship-ask half exists (card shipask-cli-run2-step, ship-ask.mjs step cli-run2: store step cli-skip, key `<branch key>!run2`, label "Run CLI review 2").
// This file tests the other half: pre-pr.mjs (reviewUnderLock) claims that tap, once, as the last step before the CLI starts.
// No network, no real CodeRabbit run, no real decision store: a temp store, a fake runner and a temp ledger.
//
// How the refusal can fail, and the test that catches it (written before the code):
//   run 2 starts with no tap                                                       -> RN1
//   the tap is not used up, or run 2 does not start after the tap                 -> RN2
//   a tap for another head lets run 2 start, or is used up by a refused run       -> RN3
//   the plain flag-skip tap of this branch (no !run2 suffix) lets run 2 start     -> RN4
//   run 1 asks, or a run with nothing to claim needs a tap                        -> RN5
//   the cap-override path (a run 3) needs the run-2 tap, or the cap skip asks     -> RN6
//   a counted run that never finished asks (accepted gap, pinned on purpose)      -> RN7
//   the tap is claimed before the head check, so a moved head wastes it           -> RN8
//   a refused run leaves a counter row                                            -> RN1
//   the constants moved into lib/cli-run2.mjs change the ship-ask question        -> RN9
//   the refusal text does not name the ship-ask line to run                       -> RN1
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DECISIONS_ENV, decisionKey, decisionRead, decisionRecord, offerWrite } from './lib/decisions.mjs';
import { CAP_LIFT_LABEL, capOverrideKey } from './lib/cap-override.mjs';
import { run2Needed } from './lib/cli-run2.mjs';
import { ANSWER_KEY_GLOBS, crPaths, peekCliRun2, run2BeforeLock, runCodeRabbit, runPreflight } from './pre-pr.mjs';
import { CLI_RUN2_LABEL, capOverrideSpec, planOf } from './ship-ask.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const BASE40 = 'c'.repeat(40);
const BRANCH = 'feat/x';

// ---------- a temp decision store: never Dave's real one ----------
const STORE = path.join(mkdtempSync(path.join(os.tmpdir(), 'run2-store-')), 'decisions.json');
process.env[DECISIONS_ENV] = STORE;

/** The data of the cli-run2 question for a head: what gatherCliRun2 gives for a branch with one finished run. */
const askData = (head) => ({ branch: BRANCH, head, lastReviewed: '1'.repeat(40), counted: 1, newCode: true, files: 4 });
/** Dave's tap on the cli-run2 question, written the way ship-ask writes the offer and the decision records it. */
function tapRun2({ head = HEAD, label = `${CLI_RUN2_LABEL} (Recommended)` } = {}) {
  const plan = planOf('cli-run2', askData(head), {});
  assert.equal(offerWrite({ step: 'cli-skip', key: plan.key, head, spec: plan.spec }).ok, true);
  assert.equal(decisionRecord({ step: 'cli-skip', key: plan.key, head, label }).ok, true);
  return plan.key;
}
const tapOf = (key, head = HEAD) => decisionRead({ step: 'cli-skip', key, head });

// ---------- the CLI step of pre-pr ----------

const ev = (...objs) => `${objs.map((o) => JSON.stringify(o)).join('\n')}\n`;
const CONTEXT = { type: 'review_context', workingDirectory: '/x', currentBranch: BRANCH, baseBranch: 'main', expectedDuration: 120 };
const DONE = { type: 'complete', status: 'review_completed', findings: 0, outcome: 'completed' };
const USAGE_OK = ev({ type: 'usage', remaining: 5, fullCapacityInMs: 0 });
const ledgerOf = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'run2-ledger-')), 'coderabbit-paid.jsonl');

/** A temp root with REVIEW.md, a fake cr runner, a temp ledger and a counter that holds `runs` counted runs (finished unless `finished` is false). */
function fixture({ runs = 0, finished = true } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'run2-run-'));
  writeFileSync(path.join(root, 'REVIEW.md'), readFileSync(path.join(REPO, 'REVIEW.md'), 'utf8'));
  const calls = [];
  const runner = (o) => {
    if (o.args[0] === 'usage') return { status: 0, stdout: USAGE_OK, stderr: '' };
    calls.push(o);
    return { status: 0, stdout: ev(CONTEXT, DONE), stderr: '' };
  };
  const counter = crPaths(root, BRANCH).counter;
  mkdirSync(path.dirname(counter), { recursive: true });
  writeFileSync(counter, JSON.stringify({ branch: BRANCH, runs: Array.from({ length: runs }, (_, i) => ({ head: String(i + 1).repeat(40), at: `2026-11-22T0${i}:00:00.000Z`, outcome: 'finished', complete: finished, newCode: true })) }));
  return { root, calls, runner, ledgerPath: ledgerOf(), now: new Date('2026-11-22T20:00:00Z'), counter };
}
const opts = (f, extra = {}) => ({ root: f.root, branch: BRANCH, head: HEAD, base: 'main', now: f.now, runner: f.runner, ledgerPath: f.ledgerPath, crStore: null, baseCommit: BASE40, guardPaths: ['src/clean.mjs'], cliCapUsd: 3, claimOverride: () => ({ ok: true, tapAt: '2026-11-22T19:00:00.000Z' }), ...extra });
const counterRows = (f) => JSON.parse(readFileSync(f.counter, 'utf8')).runs;

test('RN1: run 2 with no recorded tap is refused with the ship-ask line to run, starts no CLI and leaves the counter as it was', async () => {
  const f = fixture({ runs: 1 });
  const before = JSON.parse(readFileSync(f.counter, 'utf8'));
  const r = await runCodeRabbit(opts(f));
  assert.equal(r.status, 'FAIL', JSON.stringify(r));
  assert.match(r.detail, /node scripts\/github\/ship-ask\.mjs cli-run2 --branch <branch> --json/);
  assert.match(r.detail, /no (CLI )?(run|tap)|tap/i);
  assert.equal(f.calls.length, 0, 'no CLI call');
  assert.deepEqual(JSON.parse(readFileSync(f.counter, 'utf8')), before, 'no counter row is kept');
});

test('RN2: run 2 starts after the tap for that head, and the tap is used up', async () => {
  const f = fixture({ runs: 1 });
  const key = tapRun2();
  assert.notEqual(tapOf(key), null, 'the tap is in the store before the run');
  const r = await runCodeRabbit(opts(f));
  assert.equal(r.status, 'PASS', JSON.stringify(r));
  assert.equal(f.calls.length, 1);
  assert.equal(counterRows(f).length, 2);
  assert.equal(tapOf(key), null, 'the tap is single use');
  const again = fixture({ runs: 1 });
  const second = await runCodeRabbit(opts(again));
  assert.equal(second.status, 'FAIL', 'the used tap opens no second run');
  assert.equal(again.calls.length, 0);
});

test('RN3: a tap for another head does not count, and the refused run leaves that tap in the store', async () => {
  const f = fixture({ runs: 1 });
  const key = tapRun2({ head: OTHER });
  const r = await runCodeRabbit(opts(f));
  assert.equal(r.status, 'FAIL', JSON.stringify(r));
  assert.equal(f.calls.length, 0);
  assert.notEqual(tapOf(key, OTHER), null, 'the other head keeps its tap');
});

test('RN4: a tap of the plain branch key (the flag skip of pre-pr-gate) and a "Do not run it" answer do not open run 2', async () => {
  const plain = decisionKey({ branch: BRANCH });
  const plan = planOf('cli-run2', askData(HEAD), {});
  assert.equal(offerWrite({ step: 'cli-skip', key: plain, head: HEAD, spec: plan.spec }).ok, true);
  assert.equal(decisionRecord({ step: 'cli-skip', key: plain, head: HEAD, label: `${CLI_RUN2_LABEL} (Recommended)` }).ok, true);
  const f = fixture({ runs: 1 });
  assert.equal((await runCodeRabbit(opts(f))).status, 'FAIL', 'the plain key is a different decision');
  assert.equal(f.calls.length, 0);
  const keep = tapRun2({ label: 'Do not run it' });
  const g = fixture({ runs: 1 });
  assert.equal((await runCodeRabbit(opts(g))).status, 'FAIL', 'the keep answer is no tap');
  assert.equal(g.calls.length, 0);
  assert.notEqual(tapOf(keep), null);
});

test('RN5: run 1 and a plain run with the claim never asked: no tap is read or claimed', async () => {
  const f = fixture({ runs: 0 });
  let claimed = 0;
  const r = await runCodeRabbit(opts(f, { claimRun2: () => { claimed += 1; return { ok: true }; } }));
  assert.equal(r.status, 'PASS', JSON.stringify(r));
  assert.equal(f.calls.length, 1);
  assert.equal(claimed, 0, 'run 1 asks nothing');
});

test('RN6: at the cap a run 3 needs only the cap-override tap; with no flag the step SKIPs cap; neither reads the run-2 tap', async () => {
  const f = fixture({ runs: 2 });
  let claimed = 0;
  const claimRun2 = () => { claimed += 1; return { ok: false, reason: 'must not be called' }; };
  const capped = await runCodeRabbit(opts(f, { claimRun2 }));
  assert.equal(capped.status, 'SKIP');
  assert.equal(capped.skipReason, 'cap');
  const lifted = await runCodeRabbit(opts(f, { claimRun2, capOverride: { usd: null, extraRun: true } }));
  assert.equal(lifted.status, 'PASS', JSON.stringify(lifted));
  assert.equal(f.calls.length, 1);
  assert.equal(claimed, 0, 'the run-2 claim is never called at the cap');
});

test('RN7 (accepted gap, pinned on purpose): a counted run that never finished is not asked: run 2 starts with no tap', async () => {
  const f = fixture({ runs: 1, finished: false });
  let claimed = 0;
  const r = await runCodeRabbit(opts(f, { claimRun2: () => { claimed += 1; return { ok: false, reason: 'must not be called' }; } }));
  assert.equal(r.status, 'PASS', JSON.stringify(r));
  assert.equal(f.calls.length, 1);
  assert.equal(claimed, 0, 'planOf asks only after a finished run; pre-pr matches it, so the two never disagree');
});

test('RN8: a head that moves during the preflight stops the run before the run-2 tap is claimed', async () => {
  const f = fixture({ runs: 1 });
  let claimed = 0;
  const headGit = () => ({ status: 0, stdout: `${'d'.repeat(40)}\n` });
  const r = await runCodeRabbit(opts(f, { headGit, claimRun2: () => { claimed += 1; return { ok: true, tapAt: 'x' }; } }));
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /HEAD moved/);
  assert.equal(claimed, 0, 'the tap stays unused');
  assert.equal(f.calls.length, 0);
});

test('RN9: the cli-run2 question that ship-ask writes is byte for byte what it was before the constants moved into lib/cli-run2.mjs', () => {
  const GOLDEN_SPEC = '{"header":"CLI run 2","question":"CLI review run 2 of 2 for feat/x at aaaaaaa: new code since 1111111, the last reviewed head.\\npre-pr starts a real CLI run and uses the last counted run on this branch. Cost: 4 files x $0.25 = up to $1.00.\\nRun the CLI review now?","options":[{"label":"Run CLI review 2 (Recommended)","description":"pre-pr runs the CodeRabbit CLI on this head. A push voids this answer."},{"label":"Do not run it","description":"No CLI run starts. Nothing is spent."}]}';
  const GOLDEN_UNKNOWN = '{"header":"CLI run 2","question":"CLI review run 2 of 2 for feat/x at aaaaaaa: new code since 1111111, the last reviewed head.\\npre-pr starts a real CLI run and uses the last counted run on this branch. Cost: file count unknown, cost unknown.\\nRun the CLI review now?","options":[{"label":"Run CLI review 2 (Recommended)","description":"pre-pr runs the CodeRabbit CLI on this head. A push voids this answer."},{"label":"Do not run it","description":"No CLI run starts. Nothing is spent."}]}';
  const known = planOf('cli-run2', askData(HEAD), {});
  assert.equal(JSON.stringify(known.spec), GOLDEN_SPEC);
  assert.equal(JSON.stringify(planOf('cli-run2', { ...askData(HEAD), files: null }, {}).spec), GOLDEN_UNKNOWN);
  assert.equal(known.key, `${decisionKey({ branch: BRANCH })}!run2`, 'the key suffix is unchanged');
  assert.equal(known.head, HEAD);
  assert.equal(known.tree, null);
});

test('RN10: the cap-override tap key and the run-2 tap key are different decisions of one store step', () => {
  const run2 = planOf('cli-run2', askData(HEAD), {}).key;
  const cap = capOverrideKey({ branch: BRANCH, usd: null, extraRun: true });
  assert.notEqual(run2, cap);
  assert.equal(capOverrideSpec({ branch: BRANCH, head: HEAD, usd: null, extraRun: true, total: 3, cap: 3, files: 4, estimateUsd: 1 }).options.some((o) => o.label === CAP_LIFT_LABEL), true);
});

// ---------- card prepr-run2-peek: one rule for "this run will ask for the run-2 tap", read before the run lock ----------
// How it can fail: the rule and the claim disagree (a valid run is stopped, or the slot is held for a refusal) -> RN11, RN12;
// the peek uses up Dave's tap -> RN13; an unreadable counter stops a run before the lock -> RN14.

/** The peek over the same inputs as opts(f): the fixture is no git checkout, so the guard paths are given. */
const peekOf = (f) => peekCliRun2({ root: f.root, branch: BRANCH, head: HEAD, base: 'main', config: null, guardPaths: ['src/clean.mjs'] });

test('RN11: run2Needed says needed only for a finished run, new code, a counted slot left and no exit before the claim', () => {
  const done = [{ head: '1'.repeat(40), complete: true }];
  const base = { runs: done, newCode: true, counted: 1, limit: 2 };
  assert.equal(run2Needed(base).needed, true);
  for (const [name, over] of [['--skip-cr or app mode', { skip: true }], ['a saved review of this head', { savedHead: true }], ['no finished run', { runs: [{ head: '1'.repeat(40), complete: false }] }], ['no new code', { newCode: false }], ['no counted run', { counted: 0 }], ['at the cap', { counted: 2 }], ['the extra-run flag below the limit', { extraRun: true }], ['the usage read blocks the run', { usageBlocked: true }]]) {
    const got = run2Needed({ ...base, ...over });
    assert.equal(got.needed, false, name);
    assert.ok(got.reason, `${name}: a reason`);
  }
  assert.equal(run2Needed({ ...base, runs: null }).needed, 'unknown');
});

test('RN12: over counter fixtures the peek says needed exactly when the run calls the claim', async () => {
  for (const [name, spec] of [['no runs', { runs: 0 }], ['one finished', { runs: 1 }], ['one unfinished', { runs: 1, finished: false }], ['two finished', { runs: 2 }]]) {
    const f = fixture(spec);
    const peek = peekOf(f);
    let claimed = 0;
    await runCodeRabbit(opts(f, { claimRun2: () => { claimed += 1; return { ok: true, tapAt: 'x' }; } }));
    assert.equal(peek.needed, claimed === 1, `${name}: peek ${JSON.stringify(peek)}, claimed ${claimed}`);
  }
});

test('RN13: the peek reports a recorded tap and leaves it in the store', () => {
  const f = fixture({ runs: 1 });
  assert.equal(peekOf(f).tapped, false);
  const key = tapRun2();
  assert.equal(peekOf(f).tapped, true);
  assert.notEqual(tapOf(key), null, 'the tap is not used');
});

test('RN14: an unreadable run counter is unknown, so nothing stops before the lock', () => {
  const f = fixture({ runs: 1 });
  writeFileSync(f.counter, 'not json');
  assert.equal(peekOf(f).needed, 'unknown');
});

// How the stop and the note can fail: an exit before the claim that the peek misses stops a valid run -> RN15;
// the stop before the lock fires with a tap, or on 'unknown' -> RN16; preflight turns the note into a FAIL -> RN17.

test('RN15: an exit before the claim makes the peek say not needed, and the run does not claim', async () => {
  const CFG = { coderabbit: {} };
  const keyPath = ANSWER_KEY_GLOBS[0].replace(/\*\*/g, 'a/b').replace(/\*/g, 'x');
  const saveReview = (f) => { const dir = path.join(f.root, '.claude', 'cache', 'e2e'); mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, `2026-11-22-pre-pr-cr-${HEAD.slice(0, 7)}.txt`), ev(CONTEXT, DONE)); };
  for (const [name, spec] of [
    ['--skip-cr', { run: { skip: true } }],
    ['an answer-key path', { run: { guardPaths: [keyPath] } }],
    ['a saved review of this head', { before: saveReview }],
    ['the extra-run flag below the limit', { run: { capOverride: { usd: null, extraRun: true } } }],
    ['the daily cap', { run: { config: { coderabbit: { cli_daily_cap_usd: 0 } }, cliCapUsd: 0 } }],
  ]) {
    const f = fixture({ runs: 1 });
    spec.before?.(f);
    const over = spec.run ?? {};
    const peek = peekCliRun2({ root: f.root, branch: BRANCH, head: HEAD, base: 'main', config: CFG, guardPaths: ['src/clean.mjs'], now: f.now, ledgerPath: f.ledgerPath, ...over });
    let claimed = 0;
    await runCodeRabbit(opts(f, { config: CFG, claimRun2: () => { claimed += 1; return { ok: true, tapAt: 'x' }; }, ...over }));
    assert.equal(claimed, 0, `${name}: the run claims nothing`);
    assert.equal(peek.needed, false, `${name}: ${JSON.stringify(peek)}`);
  }
  const f = fixture({ runs: 1 });
  assert.equal(peekCliRun2({ root: f.root, branch: BRANCH, head: HEAD, base: 'main', config: CFG, guardPaths: ['src/clean.mjs'], now: f.now, ledgerPath: f.ledgerPath }).needed, true, 'the control: with no exit it is needed');
});

const fakeGit = (args) => ({ status: 0, stdout: args[0] === 'rev-parse' ? `${HEAD}\n` : args[0] === 'branch' ? `${BRANCH}\n` : '', stderr: '' });
const answers = (needed, tapped) => () => ({ needed, tapped, reason: 'x' });

test('RN16: the check before the lock fails only on a certain need with no tap', () => {
  const stop = (peek, extra = {}) => run2BeforeLock({ root: '/work/wt', git: fakeGit, config: {}, peek, ...extra });
  const r = stop(answers(true, false));
  assert.equal(r?.status, 'FAIL');
  assert.match(r.detail, /ship-ask\.mjs cli-run2 --branch <branch> --json/);
  for (const [needed, tapped] of [[true, true], [false, false], ['unknown', false]]) assert.equal(stop(answers(needed, tapped)), null, `needed ${needed}, tapped ${tapped}`);
  let seen;
  stop((o) => { seen = o; return { needed: false }; }, { skipCr: true });
  assert.equal(seen.skip, true, '--skip-cr reaches the peek');
  assert.equal(seen.branch, BRANCH);
  assert.equal(seen.head, HEAD);
});

test('RN17: preflight names the tap in a NOTE, and says nothing with a tap or no need', async () => {
  const run = (peek) => runPreflight({ root: mkdtempSync(path.join(os.tmpdir(), 'run2-pf-')), git: fakeGit, config: {}, bodyText: '', fetch: () => ({ state: 'ok' }), summaryCheck: () => ({ result: { step: 'summary', status: 'PASS', detail: '', notes: [] } }), envCheck: () => ({ gates: [], blocked: new Set() }), peek });
  const noted = (await run(answers(true, false))).results.find((x) => x.step === 'coderabbit:run2');
  assert.equal(noted?.status, 'NOTE');
  assert.match(noted.detail, /ask ship-ask cli-run2 before START/);
  for (const peek of [answers(true, true), answers(false, false), answers('unknown', false)]) assert.equal((await run(peek)).results.some((x) => x.step === 'coderabbit:run2'), false);
});

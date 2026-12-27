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
// Card prflow-one-tap, part 3B: with oneTap "on" on main, run 2 starts with no question.
//   the value is not read, Dave's tap is used up for nothing, or the row is not marked            -> RN18
//   the value of the branch counts                                                                 -> RN19
//   run 2 with no tap goes around the run limit, the daily cap or the cap-override tap             -> RN20
//   the new reason stands before another one, so a stop loses its own words                        -> RN21
//   the peek and the claim read the value in two ways                                              -> RN12, RN22
//   preflight asks for a tap that nobody reads, or a paid run comes with no word                   -> RN22
//   ship-ask gives Dave a question with no effect                                                  -> RN23
//   a config on main that cannot be read, or the main of a clone with no fork, counts as "on"      -> RN24
//   a rule text still says that run 2 always needs a tap, or the note of the value hides the cost  -> RN25
//   a run that died uses no slot, so paid runs start again and again with no question              -> RN18, RN21, RN26
//   a rebase or a local main that moves gives the counter another file, and the mark is lost       -> RN28
//   a skipped review that was billed gives the start with no question back                         -> RN29
//   Dave gets a run 2 question with "on" and nobody says why                                       -> RN23, RN26
//   nobody can see later which paid run had no tap                                                 -> RN18, RN27
// The package before "on": the value counts only when this run got main from GitHub.
//   an old copy of main says "on" after the value went back, and a paid run 2 starts with no tap     -> RN30, RN31
//   a caller forgets to say that main is new, or another base counts as main                       -> RN30, RN31
//   two runs of one branch start at the same time, and both start with no tap                      -> RN32
//   the run refuses and ship-ask says that no question is needed, so no tap can come               -> RN30, RN33
//   a run with a failed fetch finds out at the claim, after its gates took the slot, also with --keep-going -> RN31
//   a counter that is listed and cannot be opened reads as no run                                  -> RN28
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DECISIONS_ENV, decisionKey, decisionRead, decisionRecord, offerWrite } from './lib/decisions.mjs';
import { CAP_LIFT_LABEL, capOverrideKey } from './lib/cap-override.mjs';
import { run2Needed } from './lib/cli-run2.mjs';
import { ANSWER_KEY_GLOBS, countedRuns, crPaths, peekCliRun2, run2BeforeLock, runCodeRabbit, runPreflight, standingFor } from './pre-pr.mjs';
import { CLI_RUN2_LABEL, capOverrideSpec, gatherCliRun2, planOf } from './ship-ask.mjs';
import { WORD_ONLY } from '../coordination/tap-table.mjs';
import { crStep, git as gitRun, makeRepo, prePr } from './pre-pr-partial-run.fixtures.mjs';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();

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
const opts = (f, extra = {}) => ({ root: f.root, branch: BRANCH, head: HEAD, base: 'main', now: f.now, runner: f.runner, ledgerPath: f.ledgerPath, crStore: null, baseCommit: BASE40, guardPaths: ['src/clean.mjs'], cliCapUsd: 3, claimOverride: () => ({ ok: true, tapAt: '2026-11-22T19:00:00.000Z' }), mainFetched: true, ...extra });
const counterRows = (f) => JSON.parse(readFileSync(f.counter, 'utf8')).runs;

// ---------- the value of oneTap on main (card prflow-one-tap, part 3B) ----------

const ON = JSON.stringify({ oneTap: 'on' });
const SHADOW = JSON.stringify({ oneTap: 'shadow' });
const gitIn = (cwd) => (args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
/** One git folder for each pair of texts: made one time, then copied, because each git call costs time on Windows. */
const folders = new Map();
function folderOf(text, mine, ref) {
  const key = JSON.stringify([text, mine, ref]);
  if (folders.has(key)) return folders.get(key);
  const root = makeTempDir('run2-git-');
  const git = (...a) => { const r = gitIn(root)(['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a]); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const file = path.join(root, 'review-router.config.json');
  const commit = (name) => { git('add', '.'); git('commit', '-q', '-m', name); };
  git('init', '-q', '-b', BRANCH);
  writeFileSync(path.join(root, '.gitignore'), '.claude/\nREVIEW.md\n');
  if (text !== null) writeFileSync(file, text);
  commit('main');
  if (text !== null) git('update-ref', ref, 'HEAD');
  if (mine !== null) writeFileSync(file, mine);
  for (const name of ['a.mjs', 'b.mjs', 'c.mjs']) writeFileSync(path.join(root, name), 'export const x = 1;\n');
  commit('work');
  folders.set(key, { root, head: git('rev-parse', 'HEAD') });
  return folders.get(key);
}
const FORK_MAIN = 'refs/remotes/fork/main';
const LOCAL_MAIN = 'refs/heads/main';
/** Makes `root` a real git folder. `text` is the router config committed on main (`ref`), null for a folder with no main. `mine` is the file of the branch. */
function mainSays(root, text, { mine = text, ref = FORK_MAIN } = {}) {
  const made = folderOf(text, mine, ref);
  cpSync(made.root, root, { recursive: true });
  return { head: made.head, git: gitIn(root) };
}
/** An empty decision store, so no tap of an earlier row stands in the way. */
function freshStore() { process.env[DECISIONS_ENV] = path.join(makeTempDir('run2-store-'), 'decisions.json'); }
const USED = /oneTap is on, but this branch already had its one run 2 with no question, or a run counter of it cannot be read/;
const STALE = /oneTap is on, but this run did not get main from GitHub, so that value can be old/;
/** A claim that no row below may reach. */
const never = (seen) => () => { seen.claimed = (seen.claimed ?? 0) + 1; return { ok: false, reason: 'must not be called' }; };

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
const peekOf = (f) => peekCliRun2({ root: f.root, branch: BRANCH, head: HEAD, base: 'main', config: null, guardPaths: ['src/clean.mjs'], mainFetched: true });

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

test('RN12: over counter fixtures, for no main and for "on" on main, the peek says needed exactly when the run calls the claim', async () => {
  for (const main of [null, ON]) {
    for (const [name, spec] of [['no runs', { runs: 0 }], ['one finished', { runs: 1 }], ['one unfinished', { runs: 1, finished: false }], ['two finished', { runs: 2 }]]) {
      const f = fixture(spec);
      if (main) mainSays(f.root, main);
      const peek = peekOf(f);
      let claimed = 0;
      await runCodeRabbit(opts(f, { claimRun2: () => { claimed += 1; return { ok: true, tapAt: 'x' }; } }));
      assert.equal(peek.needed, claimed === 1, `${name}, main ${main}: peek ${JSON.stringify(peek)}, claimed ${claimed}`);
      assert.equal(claimed, name === 'one finished' && main !== ON ? 1 : 0, `${name}, main ${main}`);
    }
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

// ---------- card prflow-one-tap, part 3B: with "on" on main, run 2 starts with no question ----------

test('RN18: with "on" on main, run 2 starts one time with no claim; a tap in the store stays there; its row says standing and counts as run 2', async () => {
  freshStore();
  const f = fixture({ runs: 1 });
  mainSays(f.root, ON);
  const key = tapRun2();
  const seen = {};
  const said = [];
  const runner = (o) => { if (o.args[0] !== 'usage') seen.atStart = counterRows(f).at(-1); return f.runner(o); };
  const r = await runCodeRabbit(opts(f, { runner, claimRun2: never(seen), log: (line) => { said.push(line); } }));
  assert.deepEqual([seen.atStart?.outcome, seen.atStart?.standing], ['started', true], 'the mark is in the file before the CLI starts, so a run that dies keeps it');
  assert.equal(r.status, 'PASS', JSON.stringify(r));
  assert.deepEqual([f.calls.length, seen.claimed], [1, undefined]);
  assert.notEqual(tapOf(key), null, 'the tap is not used');
  assert.deepEqual(counterRows(f).map((row) => [row.outcome, row.newCode, row.standing]), [['finished', true, undefined], ['finished', true, true]]);
  assert.match(said.join('\n'), /CLI review run 2 starts with no question \(oneTap is on\)/);
  assert.equal(r.notes.filter((n) => /^CLI review run 2 starts with no question \(oneTap is on\)$/.test(n)).length, 1, 'the notes go into the saved log of the run');
  assert.equal((await runCodeRabbit(opts(f, { head: OTHER, claimRun2: never(seen) }))).skipReason, 'cap', 'it uses the last counted run');
});

test('RN19: only the value that is committed on main counts: "on" in the file of the branch opens nothing, "shadow" there closes nothing', async () => {
  freshStore();
  const mine = fixture({ runs: 1 });
  mainSays(mine.root, SHADOW, { mine: ON });
  const before = counterRows(mine);
  assert.equal((await runCodeRabbit(opts(mine))).status, 'FAIL');
  assert.equal(mine.calls.length, 0);
  assert.deepEqual(counterRows(mine), before, 'no counter row is kept');
  const main = fixture({ runs: 1 });
  mainSays(main.root, ON, { mine: SHADOW });
  assert.equal((await runCodeRabbit(opts(main))).status, 'PASS');
  assert.equal(main.calls.length, 1);
});

test('RN20: with "on" on main the run limit, the daily cap and the cap-override tap hold as before', async () => {
  freshStore();
  const on = (spec) => { const f = fixture(spec); mainSays(f.root, ON); return f; };
  const seen = {};
  const limit = on({ runs: 2 });
  assert.equal((await runCodeRabbit(opts(limit, { claimRun2: never(seen) }))).skipReason, 'cap');
  let lifts = 0;
  const lift = { capOverride: { usd: null, extraRun: true }, claimOverride: () => { lifts += 1; return { ok: false, reason: 'no-decision' }; } };
  const third = await runCodeRabbit(opts(limit, { claimRun2: never(seen), ...lift }));
  assert.equal(third.status, 'FAIL', 'a run 3 needs its own tap');
  assert.match(third.detail, /the cap override was refused/);
  const noMoney = on({ runs: 1 });
  assert.equal((await runCodeRabbit(opts(noMoney, { cliCapUsd: 0, claimRun2: never(seen) }))).skipReason, 'cli-cap');
  const dear = on({ runs: 1 });
  const runner = (o) => (o.args[0] === 'usage' ? { status: 0, stdout: '', stderr: '' } : dear.runner(o)); // no count: the run may bill
  const over = await runCodeRabbit(opts(dear, { runner, cliCapUsd: 0.5, changedPaths: ['a.mjs', 'b.mjs', 'c.mjs'], claimRun2: never(seen) }));
  assert.equal(over.skipReason, 'cli-cap', JSON.stringify(over));
  assert.deepEqual([limit.calls.length, lifts, noMoney.calls.length, dear.calls.length, seen.claimed], [0, 1, 0, 0, undefined]);
});

test('RN21: in run2Needed each reason of today keeps its words when the value is "on"; only the last case changes', () => {
  const base = { runs: [{ head: '1'.repeat(40), complete: true }], newCode: true, counted: 1, limit: 2 };
  for (const over of [{ skip: true }, { savedHead: true }, { runs: null }, { runs: [] }, { newCode: false }, { counted: 0 }, { counted: 2 }, { extraRun: true }, { usageBlocked: true }]) {
    assert.deepEqual(run2Needed({ ...base, ...over, standing: true }), run2Needed({ ...base, ...over }), JSON.stringify(over));
  }
  const last = run2Needed({ ...base, standing: true });
  assert.deepEqual([last.needed, last.standing], [false, true]);
  assert.match(last.reason, /oneTap is on/);
  for (const standing of [false, undefined, 'on', 1]) assert.equal(run2Needed({ ...base, standing }).needed, true, `only true counts: ${standing}`);
  const used = run2Needed({ ...base, standing: 'used' });
  assert.deepEqual([used.needed, used.used, used.standing], [true, true, undefined], 'an earlier start with no question brings the tap back');
  assert.match(used.reason, USED);
});

test('RN22: with "on" the check before the lock lets run 2 pass, and preflight says in one NOTE that it starts with no question and what it can cost at most', async () => {
  freshStore();
  const at = (main) => { const f = fixture({ runs: 1 }); return { root: f.root, ...mainSays(f.root, main) }; };
  const [on, shadow] = [at(ON), at(SHADOW)];
  const lock = ({ root, git }) => run2BeforeLock({ root, git, config: {} });
  assert.equal(lock(on), null);
  assert.equal(lock(shadow)?.status, 'FAIL', 'control: at shadow the same folder is stopped');
  const noteOf = async ({ root, git }, over = {}) => (await runPreflight({ root, git, config: {}, ...over, bodyText: '', fetch: () => ({ state: 'ok' }), summaryCheck: () => ({ result: { step: 'summary', status: 'PASS', detail: '', notes: [] } }), envCheck: () => ({ gates: [], blocked: new Set() }) })).results.filter((x) => x.step === 'coderabbit:run2');
  const [note, ...more] = await noteOf(on);
  assert.deepEqual([note?.status, more], ['NOTE', []]);
  assert.match(note.detail, /CLI review run 2 starts with no question \(oneTap is on\)/);
  assert.match(note.detail, /3 file\(s\) x \$0\.25 = up to \$0\.75; no daily cap is set$/);
  assert.doesNotMatch(note.detail, /tap: ask|ship-ask/);
  assert.match((await noteOf(shadow))[0].detail, /will need Dave's tap/, 'control');
  const [capped] = await noteOf(on, { config: { coderabbit: { cli_daily_cap_usd: 3 } }, peek: () => ({ needed: false, standing: true, tapped: false }) }); // no read of the real spend ledger
  assert.match(capped.detail, /; the daily cap is \$3\.00$/);
  const noList = (args) => (args[0] === 'diff' && args.includes('--name-only') ? { status: 128, stdout: '', stderr: 'fatal: no diff' } : on.git(args));
  const [blind] = await noteOf({ root: on.root, git: noList }, { peek: () => ({ needed: false, standing: true, tapped: false }) });
  assert.match(blind.detail, /: cost unknown, because the changes step failed; no daily cap is set$/);
});

test('RN23: with "on" ship-ask gives no run 2 question; its three refusals of today come first with their own words; without it the question is the one of RN9', async () => {
  const plan = (over) => planOf('cli-run2', { ...askData(HEAD), ...over }, {});
  assert.match(plan({ standing: true }).refuse ?? '', /^No question needed: .*oneTap is on/);
  for (const over of [{ lastReviewed: null }, { newCode: false }, { counted: 2 }]) {
    assert.ok(plan(over).refuse);
    assert.equal(plan({ ...over, standing: true }).refuse, plan(over).refuse, JSON.stringify(over));
  }
  assert.deepEqual(plan({ standing: false }), plan({}));
  const [today, again] = [plan({}).spec, plan({ standing: 'used' }).spec];
  assert.equal(again.question, today.question.replace('\nRun the CLI review now?', '\nThe plain card is on, but this branch already had its one second review with no question, or its record cannot be read.\nRun the CLI review now?'));
  assert.deepEqual({ ...again, question: '' }, { ...today, question: '' }, 'the same labels, so the same tap');
  const here = process.cwd();
  try {
    for (const [text, want] of [[ON, true], [SHADOW, false], ['{not json', false], [null, false]]) {
      const f = fixture({ runs: 1 });
      const { head } = mainSays(f.root, text, { mine: ON });
      process.chdir(f.root);
      const data = await gatherCliRun2({ branch: undefined });
      assert.deepEqual([data.head, data.counted, data.standing], [head, 1, want], String(text));
      assert.equal(Boolean(planOf('cli-run2', data, {}).refuse), want, String(text));
    }
  } finally { process.chdir(here); }
});

test('RN24: a config on main that cannot be read, a folder with no main, or "on" on a local main with no fork is not "on": run 2 needs the tap', async () => {
  freshStore();
  for (const [text, ref] of [['{not json', FORK_MAIN], ['[]', FORK_MAIN], [null, FORK_MAIN], [ON, LOCAL_MAIN]]) {
    const f = fixture({ runs: 1 });
    mainSays(f.root, text, { mine: ON, ref });
    const { counter } = crPaths(f.root, BRANCH); // a local main gives the counter file another name
    if (counter !== f.counter) cpSync(f.counter, counter);
    const peek = peekOf(f);
    assert.deepEqual([peek.needed, peek.reason], [true, 'run 2: new code since the last reviewed head'], `${text} on ${ref}`);
    const r = await runCodeRabbit(opts(f));
    assert.equal(r.status, 'FAIL', `${text} on ${ref}`);
    assert.match(r.detail, /no Dave tap for CLI review run 2/);
    assert.equal(f.calls.length, 0);
  }
});

test('RN25: each rule text that says that run 2 needs the tap also says what oneTap "on" changes, and the two copies of V7.11 are equal', () => {
  const read = (...p) => readFileSync(path.join(REPO, ...p), 'utf8');
  const only = (text, re, name) => { const hits = text.split(/\r?\n/).filter((line) => re.test(line)); assert.equal(hits.length, 1, `${name}: one line`); return hits[0]; };
  const ruleOf = (text, name) => { const [rule] = /CLI run 2 after a fix push is a code ask.*?Run 1 starts by default, with no question\./.exec(only(text, /^\| V7\.11 \|/, name)) ?? []; assert.ok(rule, name); return rule; };
  const standard = ruleOf(read('docs', 'coordination', 'standard.md'), 'standard.md');
  assert.equal(ruleOf(read('.claude', 'rules-ondemand', 'lane-board-reference.md'), 'lane-board-reference.md'), standard);
  const seat = read('docs', 'coordination', 'seat-rules.md');
  const texts = { 'V7.11': standard, 'seat-rules, by hand': only(seat, /^\| CLI run 2 \|/, 'by hand'), 'seat-rules, by the script': only(seat, /^\| cli-run-2 \|/, 'by the script'), 'tap-table': WORD_ONLY.find((row) => row.id === 'cli-run-2').tap };
  for (const [name, text] of Object.entries(texts)) {
    assert.match(text, /\btaps?\b/, name);
    assert.match(text, /oneTap/, name);
    assert.match(text, /A run that did not get main from GitHub needs the tap/, name);
  }
  const [flow] = /^### When oneTap is on\r?\n[\s\S]*?(?=^###? )/m.exec(read('.claude', 'rules-ondemand', 'pr-review-loop.md')) ?? [''];
  assert.match(flow, /run 2/, 'the ship flow says it too');
  assert.match(flow, /did not get main from GitHub.*--gate-denied/s, 'the ship flow says when the value does not count, and how the question comes');
  const [paid] = /^- Every paid action needs a tap[\s\S]*?(?=^- )/m.exec(read('.claude', 'rules-ondemand', 'pr-review-loop.md')) ?? [''];
  assert.match(paid, /CLI review.*run 1.*run 2.*one time for each branch.*oneTap/s, 'the rule about paid actions names the CLI review');
  const core = only(read('.claude', 'rules-ondemand', 'pr-review-loop-core.md'), /oneTap/, 'the core file');
  for (const [name, text] of Object.entries({ ...texts, 'the ship flow': flow, 'the core file': core })) assert.match(text, /one time for each branch/, name);
  assert.match(standard, /limit of 2 counted runs/);
  assert.doesNotMatch(standard, /the one exception/, 'the calls under the pool cap are an exception too');
  for (const file of [['docs', 'coordination', 'standard.md'], ['.claude', 'rules-ondemand', 'lane-board-reference.md']]) assert.match(only(read(...file), /^\| V7\.8 \|/, file.at(-1)), /paid CLI tap stays \(V7\.11 names the exception\)\./, file.at(-1));
  const [note] = JSON.parse(read('review-router.config.json'))._doc.filter((l) => l.startsWith('oneTap:'));
  assert.match(note, /CLI review run 2 .*no question.*one time for each branch.*up to \$0\.25 for each changed file.*cli_daily_cap_usd/, 'the note of the value says what "on" can cost');
});

/** What the three readers say about run 2 in a real git folder: the peek, the claim of the run and ship-ask. */
async function readersOf(f) {
  const here = process.cwd();
  try {
    process.chdir(f.root);
    const data = await gatherCliRun2({ branch: undefined });
    const peek = peekOf(f); // before the run: a finished run saves its output, and then no run is needed
    const seen = { claimed: 0 };
    const before = readFileSync(f.counter, 'utf8');
    const run = await runCodeRabbit(opts(f, { claimRun2: () => { seen.claimed += 1; return { ok: false, reason: 'no-decision' }; } }));
    if (seen.claimed === 0) writeFileSync(f.counter, before); // the run went on: put its row out again
    return { peek, claimed: seen.claimed === 1, detail: run.detail, asked: Boolean(planOf('cli-run2', data, {}).spec), standing: data.standing };
  } finally { process.chdir(here); }
}
/** All three readers need the tap (`tap` true) or none does. */
function agree(got, tap, name) {
  assert.deepEqual([got.peek.needed, got.peek.standing, got.claimed, got.asked, got.standing], [tap, tap ? undefined : true, tap, tap, tap ? 'used' : true], name);
  if (tap) for (const text of [got.peek.reason, got.detail]) assert.match(text, USED, `${name}: the reason is named`);
}

test('RN26: run 2 starts with no question one time for each branch: after such a run died, the next one needs the tap in the peek, the run and ship-ask; a failed gate, a run that reviewed nothing and a reused result do not give the start back', async () => {
  freshStore();
  const f = fixture({ runs: 1 });
  const { git } = mainSays(f.root, ON);
  const standing = () => standingFor({ counter: f.counter, branch: BRANCH, git, mainFetched: true });
  assert.equal(standing(), true, 'the start is there');
  const dies = (o) => { if (o.args[0] === 'usage') return f.runner(o); throw new Error('the CLI died'); };
  await assert.rejects(runCodeRabbit(opts(f, { runner: dies })), /the CLI died/);
  const rows = counterRows(f);
  assert.deepEqual([rows.length, countedRuns(rows)], [2, 1], 'the run that died uses no slot');
  agree(await readersOf(f), true, 'after a run that died');
  assert.deepEqual([f.calls.length, counterRows(f)], [0, rows], 'no CLI call, no new row');
  const says = (await runPreflight({ root: f.root, git, config: {}, bodyText: '', fetch: () => ({ state: 'ok' }), summaryCheck: () => ({ result: { step: 'summary', status: 'PASS', detail: '', notes: [] } }), envCheck: () => ({ gates: [], blocked: new Set() }) })).results.find((x) => x.step === 'coderabbit:run2');
  assert.match(says.detail, /will need Dave's tap/);
  assert.match(says.detail, USED);
  assert.equal((await runCodeRabbit(opts(f, { claimRun2: () => ({ ok: true, tapAt: 'x' }) }))).status, 'PASS', 'the tap opens it');
  assert.equal(counterRows(f).at(-1).standing, undefined, 'a run with a tap has no mark');
  const ends = { killed: { outcome: 'started' }, 'a test gate failed': { outcome: 'failed', complete: false, gateFailed: true }, 'nothing reviewed': { outcome: 'failed', complete: false, reviewedNothing: true }, reused: { outcome: 'reused', complete: false, reused: true } };
  for (const [name, end] of Object.entries(ends)) {
    const row = { head: OTHER, at: '2026-11-22T12:00:00.000Z', newCode: true, ...end };
    const put = (last) => writeFileSync(f.counter, JSON.stringify({ branch: BRANCH, runs: [rows[0], last] }));
    assert.equal(countedRuns([rows[0], row]), 1, `${name}: the row uses no slot`);
    put({ ...row, standing: true });
    assert.equal(standing(), 'used', name);
    put(row);
    assert.equal(standing(), true, `${name}, control: that run had a tap`);
  }
});

test('RN28: the start with no question counts for the branch name, not for one counter file: a rebase or a local main that moves does not bring it back', () => {
  const f = fixture({ runs: 1 });
  const { git } = mainSays(f.root, ON);
  const marked = { head: OTHER, at: '2026-11-22T12:00:00.000Z', outcome: 'started', newCode: true, standing: true };
  for (const [name, branch, text, want] of [
    ['the older file of this branch', BRANCH, JSON.stringify({ branch: BRANCH, runs: [marked] }), 'used'],
    ['an older file that cannot be read', BRANCH, 'not json', 'used'],
    ['an older file with no such run', BRANCH, JSON.stringify({ branch: BRANCH, runs: [{ ...marked, standing: undefined }] }), true],
    ['an older file that lost its branch name', BRANCH, JSON.stringify({ runs: [marked] }), 'used'],
    ['another branch with a longer name', `${BRANCH}2`, JSON.stringify({ branch: `${BRANCH}2`, runs: [marked] }), true],
    ['another branch with a longer name, a file that cannot be read', `${BRANCH}2`, 'not json', true],
    ['another branch that gives the same file name', BRANCH, JSON.stringify({ branch: BRANCH.replace('/', '_'), runs: [marked] }), true],
  ]) {
    const { counter } = crPaths(f.root, branch, FORK_MAIN); // another base gives another first commit, and so another file, as a rebase does
    assert.notEqual(counter, f.counter);
    writeFileSync(counter, text);
    assert.equal(standingFor({ counter: f.counter, branch: BRANCH, git, mainFetched: true }), want, name);
    rmSync(counter);
  }
  const { counter: broken } = crPaths(f.root, BRANCH, FORK_MAIN);
  symlinkSync(path.join(f.root, 'gone'), broken, 'junction'); // the folder lists it, and nothing can open it
  assert.equal(standingFor({ counter: f.counter, branch: BRANCH, git, mainFetched: true }), 'used', 'a file that is listed and cannot be opened');
  unlinkSync(broken);
  assert.equal(standingFor({ counter: path.join(f.root, 'gone', 'counter.json'), branch: BRANCH, git, mainFetched: true }), 'used', 'a folder that cannot be listed: a run 2 always has a counter');
});

test('RN29: a review that CodeRabbit skipped gives the start with no question back only when it was not billed', async () => {
  freshStore();
  const cost = { billedFilesCount: 2, costCents: 50, unitPriceCents: 25, billingMethod: 'usage_credits' };
  for (const [main, usageCost, rows] of [[ON, cost, 2], [ON, undefined, 1], [SHADOW, cost, 1]]) {
    const f = fixture({ runs: 1 });
    mainSays(f.root, main);
    const runner = (o) => (o.args[0] === 'usage' ? f.runner(o) : { status: 0, stdout: ev(CONTEXT, { type: 'complete', status: 'review_skipped', ...(usageCost ? { usageCost } : {}) }), stderr: '' });
    const r = await runCodeRabbit(opts(f, { runner, claimRun2: () => ({ ok: true, tapAt: 'x' }) }));
    assert.equal(r.skipReason, 'no-changes', JSON.stringify(r));
    assert.equal(counterRows(f).length, rows, `${main}, ${usageCost ? 'billed' : 'not billed'}`);
    if (main !== ON) continue;
    if (!usageCost) agree(await readersOf(f), false, 'not billed');
    else assert.deepEqual([counterRows(f).at(-1).standing, countedRuns(counterRows(f))], [true, 2], 'billed: the mark stays, and the last counted run is used');
  }
});

test('RN27: a billed run 2 with no question has the mark in the paid ledger; one with a tap has no such key and no such note', async () => {
  freshStore();
  const billed = { ...DONE, usageCost: { billedFilesCount: 2, costCents: 50, unitPriceCents: 25, billingMethod: 'usage_credits' } };
  for (const [main, want] of [[ON, true], [SHADOW, undefined]]) {
    const f = fixture({ runs: 1 });
    mainSays(f.root, main);
    const runner = (o) => (o.args[0] === 'usage' ? f.runner(o) : { status: 0, stdout: ev(CONTEXT, billed), stderr: '' });
    const r = await runCodeRabbit(opts(f, { runner, claimRun2: () => ({ ok: true, tapAt: 'x' }) }));
    assert.equal(r.status, 'PASS', JSON.stringify(r));
    const rows = readFileSync(f.ledgerPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((row) => [row.cost, row.standing, Object.hasOwn(row, 'standing')]), [[0.5, want, want === true]], String(main));
    assert.equal(r.notes.some((n) => /starts with no question/.test(n)), want === true, String(main));
  }
});

// ---------- the package before "on" (card prflow-one-tap): the value counts only when this run got main from GitHub ----------

/** Preflight in the folder of `at`: the rows about run 2. */
const run2NotesOf = async ({ root, git }, over = {}) => (await runPreflight({ root, git, config: {}, bodyText: '', fetch: () => ({ state: 'ok' }), summaryCheck: () => ({ result: { step: 'summary', status: 'PASS', detail: '', notes: [] } }), envCheck: () => ({ gates: [], blocked: new Set() }), ...over })).results.filter((x) => x.step === 'coderabbit:run2');

test('RN30: with "on" on the last known main, run 2 needs the tap when the run did not get main; a caller that does not say so is such a run; the refusal names the flag that gets the question', async () => {
  freshStore();
  const f = fixture({ runs: 1 });
  const { git } = mainSays(f.root, ON);
  const before = counterRows(f);
  for (const mainFetched of [false, undefined, 'ok', 1]) {
    const r = await runCodeRabbit(opts(f, { mainFetched }));
    assert.equal(r.status, 'FAIL', String(mainFetched));
    assert.match(r.detail, STALE, String(mainFetched));
    assert.match(r.detail, /ship-ask\.mjs cli-run2 --branch <branch> --gate-denied --json/, 'without the flag ship-ask says that no question is needed');
  }
  assert.deepEqual([f.calls.length, counterRows(f)], [0, before], 'no CLI call, no new row');
  assert.equal(standingFor({ counter: f.counter, branch: BRANCH, git }), 'stale', 'the default is the safe side');
  const key = tapRun2();
  assert.equal((await runCodeRabbit(opts(f, { mainFetched: false }))).status, 'PASS', 'the tap opens it');
  assert.deepEqual([tapOf(key), counterRows(f).at(-1).standing], [null, undefined], 'the tap is used, and the row has no mark');
  const base = { runs: [{ head: '1'.repeat(40), complete: true }], newCode: true, counted: 1, limit: 2 };
  const stale = run2Needed({ ...base, standing: 'stale' });
  assert.deepEqual([stale.needed, stale.stale, stale.used, stale.standing], [true, true, undefined, undefined]);
  writeFileSync(f.counter, JSON.stringify({ branch: BRANCH, runs: [before[0], { head: OTHER, at: '2026-11-22T12:00:00.000Z', outcome: 'started', newCode: true, standing: true }] }));
  assert.equal(standingFor({ counter: f.counter, branch: BRANCH, git }), 'used', 'a start that is used up is named first: a new fetch does not bring it back');
});

test('RN31: preflight, the check before the lock and the full run count main as new only after a good fetch of the base main', async () => {
  freshStore();
  const f = fixture({ runs: 1 });
  const at = { root: f.root, ...mainSays(f.root, ON) };
  assert.equal(at.git(['update-ref', 'refs/remotes/fork/release', FORK_MAIN]).status, 0);
  for (const [name, over] of [['the fetch failed', { fetch: () => ({ state: 'failed', detail: 'timed out' }) }], ['no fork remote', { fetch: () => ({ state: 'no-remote' }) }], ['no answer', { fetch: () => null }], ['another base', { base: 'release' }]]) {
    const [note, ...more] = await run2NotesOf(at, over);
    assert.deepEqual([note?.status, more], ['NOTE', []], name);
    assert.match(note.detail, /will need Dave's tap/, name);
    assert.match(note.detail, STALE, name);
    assert.match(note.detail, /cli-run2 --branch feat\/x --gate-denied --json/, name);
  }
  assert.match((await run2NotesOf(at))[0].detail, /starts with no question/, 'control: a good fetch of main');
  const lock = (base) => run2BeforeLock({ root: at.root, git: at.git, config: {}, base });
  assert.equal(lock('main'), null, 'the fetch comes later, so the base alone decides here');
  assert.match(lock('release')?.detail ?? '', STALE);

  const repo = makeRepo();
  gitRun(repo.dir, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo.dir, 'review-router.config.json'), ON);
  gitRun(repo.dir, 'add', '.');
  gitRun(repo.dir, 'commit', '-q', '-m', 'on');
  gitRun(repo.dir, 'branch', 'release', 'main');
  for (const name of ['main', 'release']) gitRun(repo.dir, 'update-ref', `refs/remotes/fork/${name}`, 'main');
  gitRun(repo.dir, 'checkout', '-q', 'feat/x');
  gitRun(repo.dir, 'merge', '-q', '--no-edit', 'main');
  const { counter } = crPaths(repo.dir, 'feat/x');
  mkdirSync(path.dirname(counter), { recursive: true });
  const [good, bad] = [() => ({ state: 'ok' }), () => ({ state: 'failed', detail: 'timed out' })];
  for (const [name, tap, starts, over] of [['the fetch failed', false, false, { fetch: bad }], ['another base', false, false, { fetch: good, base: 'release' }], ['the fetch failed, with the tap', true, true, { fetch: bad }], ['a good fetch of main', false, true, { fetch: good }]].flatMap(([name, tap, starts, over]) => [false, true].map((keepGoing) => [`${name}, keepGoing ${keepGoing}`, tap, starts, { ...over, keepGoing }]))) {
    writeFileSync(counter, JSON.stringify({ branch: BRANCH, runs: [{ head: '1'.repeat(40), at: '2026-11-22T00:00:00.000Z', outcome: 'finished', complete: true, newCode: true }] }));
    rmSync(path.join(repo.dir, '.claude', 'cache', 'e2e'), { recursive: true, force: true }); // the saved review of the case before
    freshStore();
    if (tap) tapRun2({ head: gitRun(repo.dir, 'rev-parse', 'HEAD') });
    const run = await prePr(repo, over);
    const stop = run.result.results.find((r) => r.step === 'coderabbit:run2');
    assert.deepEqual([stop?.status, crStep(run).status, run.crCalls.length], starts ? [undefined, 'PASS', 1] : ['FAIL', 'SKIP', 0], `${name}: ${run.result.lines.join('\n')}`);
    if (!starts) assert.match(stop.detail, STALE, name);
    if (!starts) assert.deepEqual([run.result.ok, run.result.stampPath], [false, null], `${name}: no stamp`);
    const gates = run.result.results.filter((r) => r.step.startsWith('gate:')).map((r) => r.status);
    assert.ok(gates.length > 0 && gates.every((s) => s === (starts ? 'PASS' : 'SKIP')), `${name}: the gates are ${gates}`);
  }
});

test('RN32: two runs of one branch that start at the same time: the one that finds the mark of the other after its own row gives its slot back and starts no CLI', async () => {
  freshStore();
  const f = fixture({ runs: 1 });
  mainSays(f.root, ON);
  const { counter: other } = crPaths(f.root, BRANCH, FORK_MAIN); // a local main that moves gives the other run another counter file, and another lock
  assert.notEqual(other, f.counter);
  const theirs = JSON.stringify({ branch: BRANCH, runs: [{ head: OTHER, at: '2026-11-22T19:59:59.000Z', outcome: 'started', newCode: true, standing: true }] });
  const before = counterRows(f);
  const seen = {};
  const headGit = () => { seen.atHead = counterRows(f).length; writeFileSync(other, theirs); return { status: 0, stdout: `${HEAD}\n` }; };
  const r = await runCodeRabbit(opts(f, { headGit, claimRun2: never(seen) }));
  assert.equal(seen.atHead, before.length + 1, 'the other mark comes after the row of this run');
  assert.equal(r.status, 'FAIL', JSON.stringify(r));
  assert.match(r.detail, /another run of this branch started at the same time.*wait for the end of that run/i);
  assert.doesNotMatch(r.detail, /ship-ask/, 'a tap now would pay for a second review beside the other one');
  assert.deepEqual([f.calls.length, seen.claimed, counterRows(f), readFileSync(other, 'utf8')], [0, undefined, before, theirs]);
});

test('RN33: after a run refused on an old main, ship-ask cli-run2 --gate-denied asks the question and says why; the flag opens no other refusal', () => {
  const plan = (over, args = { gateDenied: true }) => planOf('cli-run2', { ...askData(HEAD), ...over }, args);
  assert.ok(plan({ standing: true }, {}).refuse, 'control: without the flag nobody asks');
  const [today, asked] = [plan({}, {}).spec, plan({ standing: true }).spec];
  assert.equal(asked?.question, today.question.replace('\nRun the CLI review now?', '\nThe plain card is on, but the check did not get the newest main from GitHub, so that value can be old.\nRun the CLI review now?'));
  assert.deepEqual({ ...asked, question: '' }, { ...today, question: '' }, 'the same labels, so the same tap');
  assert.deepEqual(plan({ standing: true }).key, plan({}, {}).key);
  for (const standing of [false, 'used']) assert.deepEqual(plan({ standing }), plan({ standing }, {}), String(standing));
  for (const over of [{ lastReviewed: null }, { newCode: false }, { counted: 2 }]) assert.equal(plan({ ...over, standing: true }).refuse, plan(over, {}).refuse, JSON.stringify(over));
  const facts = path.join(makeTempDir('run2-facts-'), 'facts.json');
  writeFileSync(facts, JSON.stringify({ ...askData(HEAD), standing: true }));
  freshStore();
  const cli = (...flags) => spawnSync(process.execPath, [path.join(HERE, 'ship-ask.mjs'), 'cli-run2', '--branch', BRANCH, ...flags, '--json', '--facts', facts], { cwd: REPO, encoding: 'utf8', windowsHide: true, env: { ...process.env, SHIP_ASK_TEST: '1' } });
  assert.equal(cli().status, 1);
  const got = cli('--gate-denied');
  assert.equal(got.status, 0, got.stderr);
  assert.equal(JSON.parse(got.stdout).question, asked.question);
});

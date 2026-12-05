// Shadow failure modes (shadow spec section 8). The F-numbers are the shadow spec's, prefixed `s`.
//  sF1  CR at A, engine at B paired        -> compare 8 chars instead of 40 (fixture shas share the first 8)
//  sF2  thread reply as a round            -> covered in github.test.mjs (crRounds is the same function)
//  sF4  line:null after a push             -> crFindings reads `line`
//  sF5  notice as a clean round            -> pairState ignores round.notice
//  sF10 replay satisfies LR-PIN            -> engine record path under local-review/
//  sF13 unverified in precision            -> count unverified as noise
//  sF14 sample never ends                  -> ignore the TTL
//  sF15 eligible with a security escape    -> drop the row
//  sF16 eligible at 19 Majors              -> `>` vs `>=`
//  sF17 old version counted                -> drop the engineVersion filter
//  sF18 re-promotion window                -> change the 10-pair window
//  sF19 partial run paired                 -> drop the timedOut/failed/coverage check
//  sF20 waiver ignored                     -> drop the waiver row
//  sF21 starved sample passes              -> ignore sampleStarved
//  (sF3 summary round, sF6-sF9 match, sF11-sF12 judge: github/match/judge test files.)
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PAIR_STATES, crFindings, decideBand, engineRecordPath, main, mirrorLedger, pairState, scoreBand } from './shadow.mjs';
import { underLocalReview } from './config.mjs';
import { BAND_SET_FILES, REVIEWER_SET_FILES } from './engine-version.mjs';
import { readLedger, reserveRun } from '../../github/cursor-review.mjs';

// Card tool-followups-1203: the real engine and the retro read and now append to the LIVE cursor ledger (~/.claude/state/cursor-review-ledger.jsonl) unless a test names
// another path. Since the 12-03 retro runs that ledger holds real starts, and eight older tests (no liveLedgerPath) failed on its rows. An empty scratch ledger for the whole file.
process.env.CURSOR_REVIEW_LEDGER = path.join(mkdtempSync(path.join(os.tmpdir(), 'shadow-live-ledger-')), 'cursor-review-ledger.jsonl');
// The scorecard reads the frozen escape baseline from the review-engine state dir (card re-demote-mechanism): an empty scratch dir, so a live baseline never changes a result here.
process.env.REVIEW_ENGINE_STATE_DIR = mkdtempSync(path.join(os.tmpdir(), 'shadow-engine-state-'));

const here = path.dirname(fileURLToPath(import.meta.url));
const CR = { login: 'coderabbitai[bot]', type: 'Bot' };
const sha = (c) => c.repeat(40);
const HOUR = 3_600_000;
const bar = { holdoutRecall: 0.8, precision: 0.78, minMajors: 20, minLabels: 30 };

test('PAIR_STATES lists the seven states of the spec', () => {
  // Breaks when: a state is renamed (the scorecard keys would drift).
  assert.deepEqual([...PAIR_STATES].sort(), ['cr_pending', 'engine_pending', 'excluded', 'paired', 'skipped', 'void_partial', 'void_sha']);
});

test('sF1 a CR round at A and an engine record at B are not paired, even when 8 chars match', () => {
  // Breaks when: the sha compare uses 8 characters (these two share the first 8 hex).
  const A = `deadbeef${'1'.repeat(32)}`;
  const B = `deadbeef${'2'.repeat(32)}`;
  const round = { sha40: A };
  const engine = { sha40: B, coverage: { selected: 2, reviewed: 2 } };
  assert.equal(pairState({ round, engine, pr: {}, now: 0, ttlMs: HOUR }).state, 'engine_pending');
  assert.equal(pairState({ round, engine, pr: { shaGone: true }, now: 0, ttlMs: HOUR }).state, 'void_sha');
  assert.equal(pairState({ round, engine: { ...engine, sha40: A }, pr: {}, now: 0, ttlMs: HOUR }).state, 'paired');
});

test('sF5 a rate-limit notice round, "too many files" and dependabot are excluded', () => {
  // Breaks when: pairState ignores round.notice or the author check.
  assert.equal(pairState({ round: { sha40: sha('a'), notice: 'rate limited' }, engine: null, pr: {}, now: 0, ttlMs: HOUR }).state, 'excluded');
  assert.equal(pairState({ round: { sha40: sha('a'), tooManyFiles: true }, engine: null, pr: {}, now: 0, ttlMs: HOUR }).state, 'excluded');
  assert.equal(pairState({ round: { sha40: sha('a') }, engine: null, pr: { author: 'dependabot[bot]' }, now: 0, ttlMs: HOUR }).state, 'excluded');
});

test('sF14 a drawn sample with no CR round is skipped after the TTL, or when the PR merged first', () => {
  // Breaks when: the TTL compare is dropped (the sample would wait forever) or is >= (the edge case below).
  const pr = { drawnAt: 1_000_000 };
  assert.equal(pairState({ round: null, engine: null, pr, now: 1_000_000 + 12 * HOUR, ttlMs: 12 * HOUR }).state, 'cr_pending');
  const late = pairState({ round: null, engine: null, pr, now: 1_000_000 + 12 * HOUR + 1, ttlMs: 12 * HOUR });
  assert.deepEqual([late.state, late.reason], ['skipped', 'ttl']);
  assert.deepEqual(pairState({ round: null, engine: null, pr: { ...pr, merged: true }, now: 1_000_001, ttlMs: 12 * HOUR }), { state: 'skipped', reason: 'merged' });
  assert.deepEqual(pairState({ round: null, engine: null, pr: { ...pr, closed: true }, now: 1_000_001, ttlMs: 12 * HOUR }), { state: 'skipped', reason: 'closed' });
});

test('sF19 a timed-out, failed or part-covered engine run is void_partial', () => {
  // Breaks when: the timedOut/failed/coverage check is dropped.
  const round = { sha40: sha('a') };
  const at = (engine) => pairState({ round, engine: { sha40: sha('a'), coverage: { selected: 3, reviewed: 3 }, ...engine }, pr: {}, now: 0, ttlMs: HOUR });
  assert.equal(at({ timedOut: true }).state, 'void_partial');
  assert.equal(at({ failed: true }).state, 'void_partial');
  assert.equal(at({ coverage: { selected: 3, reviewed: 2 } }).state, 'void_partial');
  assert.equal(pairState({ round: { sha40: sha('a'), filesSelected: 4 }, engine: { sha40: sha('a'), coverage: { selected: 3, reviewed: 3 } }, pr: {}, now: 0, ttlMs: HOUR }).state, 'void_partial');
  assert.equal(at({}).state, 'paired');
});

test('sF4 crFindings reads original_start_line..original_line when line is null', () => {
  // Breaks when: crFindings reads `line`.
  const inline = [{ id: 7, user: CR, in_reply_to_id: null, original_commit_id: sha('a'), path: 'a.mjs', line: null, original_start_line: 130, original_line: 136, body: '**<picture><img alt=""></picture> Major** · title\n\nbody text' }];
  const f = crFindings({ round: { sha40: sha('a') }, review: { id: 1, user: CR, body: '' }, inline });
  assert.equal(f.length, 1);
  assert.deepEqual([f[0].file, f[0].start, f[0].end, f[0].sev, f[0].src], ['a.mjs', 130, 136, 'major', 'cr']);
});

test('crFindings drops thread replies and comments from another commit', () => {
  // Breaks when: the in_reply_to_id or original_commit_id filter is dropped.
  const mk = (over) => ({ id: 1, user: CR, in_reply_to_id: null, original_commit_id: sha('a'), path: 'a.mjs', original_line: 3, body: '<picture></picture> Minor x', ...over });
  const f = crFindings({ round: { sha40: sha('a') }, review: { id: 1, user: CR, body: '' }, inline: [mk({}), mk({ id: 2, in_reply_to_id: 1 }), mk({ id: 3, original_commit_id: sha('b') })] });
  assert.deepEqual(f.map((x) => x.id), ['1']);
});

test('crFindings reads outside-diff findings from a real CR review body', () => {
  // Breaks when: the codeRabbitOutsideFindings call is dropped (body findings would vanish).
  const body = readFileSync(path.join(here, '..', '..', 'github', 'fixtures', 'coderabbit-severity', 'pr221-review-5712203534-outside-only.md'), 'utf8');
  const f = crFindings({ round: { sha40: sha('a') }, review: { id: 5712203534, user: CR, body }, inline: [] });
  assert.ok(f.length >= 1);
  assert.equal(f.every((x) => x.src === 'cr' && x.inDiff === false), true);
  assert.ok(f.some((x) => x.file && x.start > 0));
});

test('sF10 the shadow engine record path is under the shadow root and never under local-review/', () => {
  // Breaks when: the root is changed to ~/.claude/state/local-review (LR-PIN would read a replay).
  const p = engineRecordPath({ pr: 251, sha40: sha('a') }, { root: path.join('C:', 'x', 'state', 'local-review-shadow') });
  assert.ok(p.endsWith(path.join('251', `${sha('a')}.json`)));
  assert.equal(/[\\/]local-review[\\/]/.test(p), false);
  assert.throws(() => engineRecordPath({ pr: 251, sha40: sha('a') }, { root: path.join('C:', 'x', 'state', 'local-review') }), /local-review/);
});

// ---- scoring ----
const f = (id, sev, inDiff = true) => ({ id, sev, inDiff });
let ts = 0;
const P = (over = {}) => ({ v: 1, ts: new Date(1_700_000_000_000 + (ts += 1000)).toISOString(), pr: 1, sha40: sha('a'), round: 1, kind: 'sample', band: 'MID', engineVersion: 'v1', state: 'paired', cr: [], eng: [], matches: [], ...over });
const real = (id) => ({ findingId: id, verdict: 'real', by: 'dave' });
const opts = (over = {}) => ({ band: 'MID', engineVersion: 'v1', holdout: { engineVersion: 'v1', majors: 10, found: 9, recall: 0.9 }, waivers4w: 0, securityEscapes4w: 0, ...over });

test('sF13 unverified engine findings stay out of precision: 3 unverified + 1 real is 1.0', () => {
  // Breaks when: unverified findings are counted as noise (or as real).
  const pairs = [P({ eng: [f('e1', 'major'), f('e2', 'minor'), f('e3', 'minor'), f('e4', 'minor')] })];
  const s = scoreBand(pairs, [real('e1')], opts());
  assert.deepEqual([s.precision.real, s.precision.noise, s.precision.unverified, s.precision.value], [1, 0, 3, 1]);
});

test('sF9 a CR Major matched by an engine Minor is a downgrade and does not count as engine recall', () => {
  // Breaks when: severity is ignored in the recall count.
  const pairs = [P({ cr: [f('c1', 'major')], eng: [f('e1', 'minor')], matches: [{ crId: 'c1', engId: 'e1', how: 'line' }] })];
  const s = scoreBand(pairs, [real('c1')], opts());
  assert.equal(s.severityDowngrades, 1);
  assert.equal(s.engineRecall, 0);
  assert.equal(s.crRecall, 1);
});

test('sF17 pairs from another engineVersion are out of every count', () => {
  // Breaks when: the engineVersion filter is dropped.
  const pairs = [P({ cr: [f('c1', 'major')], eng: [f('e1', 'major')], matches: [{ crId: 'c1', engId: 'e1' }] }), P({ engineVersion: 'v0', cr: [f('c2', 'major')], eng: [f('e2', 'major')], matches: [{ crId: 'c2', engId: 'e2' }] })];
  const s = scoreBand(pairs, [real('c1'), real('c2')], opts());
  assert.equal(s.majorsUnion, 1);
  assert.equal(s.pairs.paired, 1);
});

test('sF21 a skip rate above 0.5 for two weeks sets sampleStarved, and the Majors row fails', () => {
  // Breaks when: decideBand ignores sampleStarved.
  const skipped = (n) => Array.from({ length: n }, () => P({ state: 'skipped', reason: 'ttl' }));
  const s = scoreBand([...skipped(6), P(), P(), P(), P()], [], opts({ priorSkipRate: 0.6 }));
  assert.equal(s.skipRate, 0.6);
  assert.equal(s.sampleStarved, true);
  const d = decideBand({ ...good(), sampleStarved: true, majorsCumulative: 30 }, bar);
  assert.ok(d.failed.includes('minMajors'));
  const once = scoreBand([...skipped(6), P(), P(), P(), P()], [], opts({ priorSkipRate: 0.2 }));
  assert.equal(once.sampleStarved, false);
});

// An all-green score; each test breaks one field.
function good(over = {}) {
  return {
    holdoutRecall: 0.9, engineRecall: 0.9, crRecall: 0.8, precision: { real: 28, noise: 4, unverified: 0, value: 0.875 }, majorsCumulative: 20, sampleStarved: false,
    securityEscapes4w: 0, waivers4w: 0, escapeRate4w: null, escapeBaseline: 0.1, recentMisses: 0, ...over,
  };
}

test('an all-green score is eligible', () => {
  // Breaks when: a row in decideBand fails a good score.
  const { rows, ...rest } = decideBand(good(), bar);
  assert.deepEqual(rest, { verdict: 'eligible', failed: [], proposal: false }, 'verdict, failed and proposal keep their shape; rows is new (ND1)');
  assert.ok(Array.isArray(rows) && rows.every((r) => r.verdict !== 'FAIL'));
});

test('sF16 19 Majors hold with minMajors; 20 pass', () => {
  // Breaks when: the Majors row compares with `>` (20 would fail) or the floor moves.
  const d = decideBand(good({ majorsCumulative: 19 }), bar);
  assert.deepEqual([d.verdict, d.failed], ['hold', ['minMajors']]);
  assert.equal(decideBand(good({ majorsCumulative: 20 }), bar).verdict, 'eligible');
});

test('sF15 an eligible score with a security-tier escape is repromote', () => {
  // Breaks when: the securityEscapes4w row is dropped.
  assert.equal(decideBand(good({ securityEscapes4w: 1 }), bar).verdict, 'repromote');
});

test('sF20 one waiver on an engine-reviewed PR holds', () => {
  // Breaks when: the waiver row is dropped.
  const d = decideBand(good({ waivers4w: 1 }), bar);
  assert.deepEqual([d.verdict, d.failed], ['hold', ['waivers']]);
});

test('the other rows fail on their own: holdout recall, shadow recall, precision, labels floor, null holdout', () => {
  // Breaks when: a threshold or a null check is removed from decideBand.
  assert.ok(decideBand(good({ holdoutRecall: 0.79 }), bar).failed.includes('holdoutRecall'));
  assert.ok(decideBand(good({ holdoutRecall: null }), bar).failed.includes('holdoutRecall'));
  assert.ok(decideBand(good({ engineRecall: 0.7 }), bar).failed.includes('shadowRecall'));
  assert.ok(decideBand(good({ precision: { real: 20, noise: 12, unverified: 0, value: 0.625 } }), bar).failed.includes('precision'));
  assert.ok(decideBand(good({ precision: { real: 9, noise: 1, unverified: 0, value: 0.9 } }), bar).failed.includes('precision'));
  assert.ok(decideBand(good({ escapeRate4w: 0.3 }), bar).failed.includes('escapeRate'));
});

test('two eligible weeks in a row make a proposal', () => {
  // Breaks when: the prior verdict is ignored.
  assert.equal(decideBand(good(), bar, { verdict: 'eligible' }).proposal, true);
  assert.equal(decideBand(good(), bar, { verdict: 'hold' }).proposal, false);
});

test('sF18 two engine-missed Majors inside the last 10 paired sample pairs is repromote; at positions 1 and 11 it is hold', () => {
  // Breaks when: the window changes from 10 (position 11 would count, or position 10 would not).
  const miss = (n) => P({ pr: n, cr: [f(`c${n}`, 'major')], eng: [], matches: [] });
  const ok = (n) => P({ pr: n, cr: [], eng: [] });
  const labels = Array.from({ length: 30 }, (_, i) => real(`c${i}`));
  const build = (missAt) => {
    ts = 0;
    // oldest first; position 1 = newest.
    const arr = Array.from({ length: 12 }, (_, i) => (missAt.includes(12 - i) ? miss(i) : ok(i)));
    return arr;
  };
  const near = scoreBand(build([1, 10]), labels, opts());
  assert.equal(near.recentMisses, 2);
  assert.equal(decideBand({ ...good(), ...near, holdoutRecall: 0.9, engineRecall: 0.9, crRecall: 0.8 }, bar).verdict, 'repromote');
  const far = scoreBand(build([1, 11]), labels, opts());
  assert.equal(far.recentMisses, 1);
  assert.notEqual(decideBand({ ...good(), ...far, majorsCumulative: 20 }, bar).verdict, 'repromote');
});

test('scoreBand: holdoutRecall is null when the holdout was scored with another engine version', () => {
  // Breaks when: the version check on the holdout file is dropped (the row would pass on stale data).
  const s = scoreBand([], [], opts({ holdout: { engineVersion: 'v0', majors: 10, found: 9, recall: 0.9 } }));
  assert.equal(s.holdoutRecall, null);
  assert.equal(decideBand({ ...good(), holdoutRecall: s.holdoutRecall }, bar).failed.includes('holdoutRecall'), true);
});

test('scoreBand: the sample and required kinds are counted apart, and states are tallied', () => {
  // Breaks when: byKind merges kinds or states are not tallied.
  const s = scoreBand([P({ kind: 'sample' }), P({ kind: 'required' }), P({ state: 'engine_pending' }), P({ band: 'HIGH' })], [], opts());
  assert.deepEqual([s.byKind.sample, s.byKind.required], [2, 1]);
  assert.equal(s.pairs.engine_pending, 1);
  assert.equal(s.pairs.paired, 2);
});

test('sF10 decide writes band-state.json under the shadow root, never under local-review/', async () => {
  // Breaks when: the default band-state path goes back to ~/.claude/state/local-review/ (the folder LR-PIN reads).
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-decide-'));
  mkdirSync(root, { recursive: true });
  const row = (n, miss) => ({ v: 1, ts: new Date(1_700_000_000_000 + n * 1000).toISOString(), pr: n, sha40: sha('a'), round: 1, kind: 'sample', band: 'MID', engineVersion: 'v1', state: 'paired', cr: miss ? [{ id: `c${n}`, sev: 'major', inDiff: true }] : [], eng: [], matches: [] });
  writeFileSync(path.join(root, 'pairs.jsonl'), [row(1, true), row(2, true), row(3, false)].map((r) => `${JSON.stringify(r)}
`).join(''));
  writeFileSync(path.join(root, 'labels.jsonl'), [1, 2].map((n) => `${JSON.stringify({ findingId: `c${n}`, verdict: 'real', by: 'dave' })}
`).join(''));
  const code = await main(['decide', '--band', 'MID', '--engine-version', 'v1', '--root', root], { cfg: { shadow: { bar } }, stdout: () => {}, stderr: () => {}, now: () => 1_700_001_000_000 });
  assert.equal(code, 3);
  const file = path.join(root, 'band-state.json');
  assert.equal(existsSync(file), true);
  assert.equal(underLocalReview(file), false);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).MID.mode, 'full');
});

test('retro with no injected engine replays through replayRun (kind shadow, the non-notice rank) and writes under the shadow root', async () => {
  // Breaks when: main forwards deps.engine/git/runJudge as undefined (every round stays engine_pending, crBase null),
  // the default engine passes the raw round index (a notice round shifts it), or replay output leaves the shadow root.
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-default-'));
  const A = sha('a');
  const X = sha('c');
  const B = sha('b');
  const gh = async (args) => {
    const route = args[args.length - 1];
    if (route.includes('/reviews')) return [[
      { id: 10, user: CR, body: '> ## Review skipped\n> too many files', commit_id: X, submitted_at: '2026-11-01T00:00:00Z' },
      { id: 11, user: CR, body: '**Actionable comments posted: 1**', commit_id: A, submitted_at: '2026-11-01T01:00:00Z' },
    ]];
    if (route.includes('/issues/300/comments')) return [[]];
    if (route.includes('/commits')) return [[{ sha: X }, { sha: A }]];
    if (route.includes('/pulls/300/comments')) return [[{ id: 99, user: CR, in_reply_to_id: null, original_commit_id: A, original_line: 10, path: 'a.mjs', body: '**Bug**' }]];
    return { user: { login: 'dave' }, state: 'open', merged_at: null };
  };
  const git = (args) => (args[0] === 'merge-base' ? { status: 0, stdout: `${B}\n` } : { status: 0, stdout: '' });
  const findingsPath = path.join(root, 'f.json');
  writeFileSync(findingsPath, JSON.stringify({ timedOut: false, findings: [{ file: 'a.mjs', line: 10, lineEnd: null, severity: 'major', title: 't' }] }));
  const calls = [];
  const replayRun = async (args, deps) => { calls.push({ args, deps }); return { exit: 0, status: 'ok', pr: args.pr, round: args.round, record: { sha40: A }, findingsPath }; };
  const code = await main(['retro', '--from', '300', '--to', '300'], { root, cfg: { shadow: {}, freeze: { promptSha256: 'P' } }, gh, git, replayRun, checkout: () => ({ branch: 'main', primary: true }), engineVersion: 'v1', now: () => 1_700_000_000_000, stdout: () => {}, stderr: () => {} });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].args.pr, calls[0].args.round, calls[0].args.kind, calls[0].args.set], [300, 1, 'shadow', 'shadow']);
  for (const p of [calls[0].deps.outRoot, calls[0].deps.runsPath]) assert.ok(path.resolve(p).startsWith(path.resolve(root)), p);
  const rows = readFileSync(path.join(root, 'pairs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const row = rows.find((r) => r.sha40 === A);
  // crBase is round k-1 (here the notice round X): crRange's rule. Before the fix it was null (no git).
  assert.deepEqual([row.state, row.engineSource, row.crBase, row.matches.length], ['paired', 'shadow', X, 1]);
  const first = rows.find((r) => r.sha40 === X);
  assert.equal(first.crBase, B);
});

// PR 300 with two CR rounds, X then A. Each test gets a fresh root.
function twoRoundPr() {
  const X = sha('c');
  const A = sha('a');
  const gh = async (args) => {
    const route = args[args.length - 1];
    if (route.includes('/reviews')) return [[
      { id: 10, user: CR, body: '**Actionable comments posted: 0**', commit_id: X, submitted_at: '2026-11-01T00:00:00Z' },
      { id: 11, user: CR, body: '**Actionable comments posted: 0**', commit_id: A, submitted_at: '2026-11-01T01:00:00Z' },
    ]];
    if (route.includes('/issues/300/comments')) return [[]];
    if (route.includes('/commits')) return [[{ sha: X }, { sha: A }]];
    if (route.includes('/pulls/300/comments')) return [[]];
    return { user: { login: 'dave' }, state: 'open', merged_at: null };
  };
  const git = (args) => (args[0] === 'merge-base' ? { status: 0, stdout: `${sha('b')}\n` } : { status: 0, stdout: '' });
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-sync-'));
  const readRows = () => readFileSync(path.join(root, 'pairs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { X, A, gh, git, root, readRows };
}

test('sync skips a round with a final stored row: no engine call, no budget spent, the stored row kept', async () => {
  // Breaks when: pairsForPr stops reading pairs.jsonl (the budget goes to old round X, the cap refusal
  // turns its stored paired row into engine_pending, and new round A gets no engine call).
  const { X, A, gh, git, root, readRows } = twoRoundPr();
  const stored = { v: 1, ts: '2026-10-01T00:00:00.000Z', pr: 300, sha40: X, round: 1, kind: 'retro', band: 'MID', crBase: sha('b'), engineSource: 'shadow', engineVersion: 'v1', state: 'paired', reason: 'stored-marker', paid: false, cr: [], eng: [], matches: [], crOnly: [], engOnly: [], disputed: [] };
  writeFileSync(path.join(root, 'pairs.jsonl'), `${JSON.stringify(stored)}\n`);
  const calls = [];
  const engine = async ({ sha40 }) => { calls.push(sha40); return null; }; // a cap refusal
  const code = await main(['sync', '--force', '--from', '300', '--to', '300', '--max', '1'], { root, cfg: { shadow: {} }, gh, git, engine, runJudge: async () => null, engineVersion: 'v1', now: () => 1_700_000_000_000, stdout: () => {}, stderr: () => {} });
  assert.equal(code, 0);
  assert.deepEqual(calls, [A]);
  const rows = readRows();
  assert.deepEqual(rows.filter((r) => r.sha40 === X), [stored]);
  assert.equal(rows.find((r) => r.sha40 === A).state, 'engine_pending');
});

test('sync writes kind sample and retro writes kind retro', async () => {
  // Breaks when: sync rows are written as retro (scoreBand's re-promotion window reads kind sample only).
  for (const [cmd, kind] of [['sync', 'sample'], ['retro', 'retro']]) {
    const { A, gh, git, root, readRows } = twoRoundPr();
    const engine = async ({ sha40 }) => ({ sha40, timedOut: false, failed: false, findings: [] });
    const code = await main([cmd, '--force', '--from', '300', '--to', '300'], { root, cfg: { shadow: {} }, gh, git, engine, runJudge: async () => null, engineVersion: 'v1', now: () => 1_700_000_000_000, stdout: () => {}, stderr: () => {} });
    assert.equal(code, 0);
    const row = readRows().find((r) => r.sha40 === A);
    assert.deepEqual([cmd, row.state, row.kind], [cmd, 'paired', kind]);
  }
});

test('the default shadow engine maps a failed replay to void_partial and a cap refusal to engine_pending', async () => {
  // Breaks when: a failed replay is read as paired, or a cap/frozen refusal is read as a failed run.
  const { defaultShadowEngine } = await import('./shadow.mjs');
  const A = sha('a');
  const mk = (res) => defaultShadowEngine({ cfg: {}, gh: null, root: os.tmpdir(), repoRoot: os.tmpdir(), replayRun: async () => res });
  const failed = await mk({ exit: 1, status: 'failed', reason: 'TIMED OUT after 1500 s', record: { sha40: A } })({ pr: 1, rank: 1, sha40: A });
  assert.equal(pairState({ round: { sha40: A }, engine: failed, pr: {}, now: 0, ttlMs: HOUR }).state, 'void_partial');
  const cap = await mk({ exit: 3, status: 'cap', reason: 'headroom' })({ pr: 1, rank: 1, sha40: A });
  assert.equal(pairState({ round: { sha40: A }, engine: cap, pr: {}, now: 0, ttlMs: HOUR }).state, 'engine_pending');
});
test('a judge served by another model stops the batch: one judge call for 3 pairs, the model in the log, a non-zero exit', async () => {
  // Breaks when: shadow treats a served-model fault as one pending pair and goes on (every later judge call is spent for no verdict).
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-served-'));
  const A = sha('a');
  const gh = async (args) => {
    const route = args[args.length - 1];
    if (route.includes('/reviews')) return [[{ id: 11, user: CR, body: '**Actionable comments posted: 3**', commit_id: A, submitted_at: '2026-11-01T01:00:00Z' }]];
    if (route.includes('/issues/300/comments')) return [[]];
    if (route.includes('/commits')) return [[{ sha: A }]];
    if (route.includes('/pulls/300/comments')) return [[10, 50, 90].map((l, i) => ({ id: 90 + i, user: CR, in_reply_to_id: null, original_commit_id: A, original_line: l, path: 'a.mjs', body: `**Bug ${i}**` }))];
    return { user: { login: 'dave' }, state: 'open', merged_at: null };
  };
  const git = (args) => (args[0] === 'merge-base' ? { status: 0, stdout: `${sha('b')}\n` } : { status: 0, stdout: '' });
  const findingsPath = path.join(root, 'f.json');
  // Engine findings in the same file, 20 lines away: no line match, so all 3 CR findings go to the judge.
  writeFileSync(findingsPath, JSON.stringify({ timedOut: false, findings: [30, 70, 110].map((line) => ({ file: 'a.mjs', line, lineEnd: null, severity: 'major', title: 't' })) }));
  const replayRun = async (args) => ({ exit: 0, status: 'ok', pr: args.pr, round: args.round, record: { sha40: A }, findingsPath });
  let calls = 0;
  const runJudge = async () => { calls += 1; return { ok: false, reason: 'served-model', servedModel: 'claude-opus-4-1' }; };
  const errs = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], { root, cfg: { shadow: {}, freeze: { promptSha256: 'P' } }, gh, git, replayRun, runJudge, checkout: () => ({ branch: 'main', primary: true }), engineVersion: 'v1', now: () => 1_700_000_000_000, stdout: () => {}, stderr: (s) => errs.push(s) });
  assert.equal(calls, 1, 'one judge call, then stop');
  assert.notEqual(code, 0);
  assert.match(errs.join('\n'), /claude-opus-4-1/);
  const row = readFileSync(path.join(root, 'pairs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((r) => r.sha40 === A);
  assert.equal(row.state, 'engine_pending', 'no verdict is counted');
});

test('after a judge stop no later round of the same PR starts an engine run', async () => {
  // Breaks when: pairsForPr keeps its round loop after the served-model stop, so a later round spends a paid engine call.
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-served-rounds-'));
  const A = sha('a');
  const C = sha('c');
  const gh = async (args) => {
    const route = args[args.length - 1];
    if (route.includes('/reviews')) return [[
      { id: 11, user: CR, body: '**Actionable comments posted: 1**', commit_id: A, submitted_at: '2026-11-01T01:00:00Z' },
      { id: 12, user: CR, body: '**Actionable comments posted: 0**', commit_id: C, submitted_at: '2026-11-01T02:00:00Z' },
    ]];
    if (route.includes('/issues/300/comments')) return [[]];
    if (route.includes('/commits')) return [[{ sha: A }, { sha: C }]];
    if (route.includes('/pulls/300/comments')) return [[{ id: 90, user: CR, in_reply_to_id: null, original_commit_id: A, original_line: 10, path: 'a.mjs', body: '**Bug**' }]];
    return { user: { login: 'dave' }, state: 'open', merged_at: null };
  };
  const git = (args) => (args[0] === 'merge-base' ? { status: 0, stdout: `${sha('b')}\n` } : { status: 0, stdout: '' });
  const findingsPath = path.join(root, 'f.json');
  writeFileSync(findingsPath, JSON.stringify({ timedOut: false, findings: [{ file: 'a.mjs', line: 40, lineEnd: null, severity: 'major', title: 't' }] }));
  const engineRounds = [];
  const replayRun = async (args) => { engineRounds.push(args.round); return { exit: 0, status: 'ok', pr: args.pr, round: args.round, record: { sha40: args.round === 1 ? A : C }, findingsPath }; };
  let calls = 0;
  const runJudge = async () => { calls += 1; return { ok: false, reason: 'served-model', servedModel: 'claude-opus-4-1' }; };
  const code = await main(['retro', '--from', '300', '--to', '300'], { root, cfg: { shadow: {}, freeze: { promptSha256: 'P' } }, gh, git, replayRun, runJudge, checkout: () => ({ branch: 'main', primary: true }), engineVersion: 'v1', now: () => 1_700_000_000_000, stdout: () => {}, stderr: () => {} });
  assert.equal(calls, 1);
  assert.deepEqual(engineRounds, [1], 'no engine call for round 2');
  assert.notEqual(code, 0);
});
// ---------- re-shadow-retro: the engine path, the version, the no-files skip and the run caps ----------
const NOW = 1_700_000_000_000;
const MAIN_CHECKOUT = () => ({ branch: 'main', primary: true });
const runsRow = (over = {}) => ({ schema: 1, reviewer: 'engine', set: 'shadow', pr: 300, round: 1, status: 'ok', ts: new Date(NOW - HOUR).toISOString(), ...over });
const writeRuns = (root, rows) => writeFileSync(path.join(root, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
const retroDeps = (t, over = {}) => ({ root: t.root, cfg: { shadow: {} }, gh: t.gh, git: (a) => (a[0] === 'rev-parse' ? { status: 0, stdout: `${sha('d')}\n` } : t.git(a)), checkout: MAIN_CHECKOUT, computeVersions: () => ({ engineVersion: 'E-HEAD' }), runJudge: async () => null, now: () => NOW, stdout: () => {}, stderr: () => {}, ...over });

test('R1 the default shadow engine replays with the engine reviewer and the v1 Grok arm (breaks if the shadow retro stays on the cursor-review reviewer, so its rows are not engine rows)', async () => {
  const shadow = await import('./shadow.mjs');
  const seen = [];
  const engine = shadow.defaultShadowEngine({ cfg: {}, gh: null, root: os.tmpdir(), repoRoot: os.tmpdir(), replayRun: async (args) => { seen.push(args); return { exit: 3, status: 'cap' }; } });
  await engine({ pr: 1, rank: 1, sha40: sha('a') });
  assert.equal(seen[0].reviewer, 'engine');
  assert.deepEqual(seen[0].arm, { promptVersion: 'v1', model: 'grok-4.7-high', backend: 'cursor', armId: 'v1-grok-4.7-high-cursor' });
  assert.deepEqual(shadow.SHADOW_ARM, seen[0].arm);
});

test('R2 the retro version is the engine version of the checkout head, not the freeze hash alone (breaks if cfg.freeze is the only source)', async () => {
  const t = twoRoundPr();
  const engine = async ({ sha40 }) => ({ sha40, timedOut: false, failed: false, findings: [] });
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { engine, cfg: { shadow: {}, freeze: { promptSha256: 'P' } } }));
  assert.equal(code, 0);
  assert.equal(t.readRows().find((r) => r.sha40 === t.A).engineVersion, 'E-HEAD');
});

test('R3 a replay row with the reason code no-files is a skipped pair, never void_partial or a failure (breaks if an all-excluded round counts as an engine failure)', async () => {
  const t = twoRoundPr();
  const replayRun = async ({ round }) => ({ exit: 0, status: 'skipped', reason: 'no-files: every changed file is an excluded path', record: { sha40: round === 1 ? sha('c') : t.A, reasonCode: 'no-files' } }); // the shape replayRun returns: the code sits on the row, with the sha of its own round
  const out = [];
  const code = await main(['retro', '--from', '300', '--to', '300', '--json'], retroDeps(t, { replayRun, stdout: (s) => out.push(s) }));
  assert.equal(code, 0);
  const rows = t.readRows();
  assert.deepEqual(rows.map((r) => [r.state, r.reason]), [['skipped', 'no-files'], ['skipped', 'no-files']]);
  assert.equal(JSON.parse(out.join('')).counts.skipped, 2);
});

test('R4 a retro stops at 6 runs a Chicago day: with 6 shadow runs today no engine call is made and the exit is 2 (breaks if the day count is not read from runs.jsonl)', async () => {
  const t = twoRoundPr();
  writeRuns(t.root, Array.from({ length: 6 }, () => runsRow()));
  const calls = [];
  const engine = async ({ sha40 }) => { calls.push(sha40); return null; };
  const err = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { engine, stderr: (s) => err.push(s) }));
  assert.equal(code, 2);
  assert.equal(calls.length, 0);
  assert.match(err.join(' '), /6 a day/);
});

test('R5 a retro makes at most 10 runs in all: with 9 shadow runs before today only one of two rounds gets an engine call (breaks if the 10 run total is not counted, or the config retroMax of 40 is used)', async () => {
  const t = twoRoundPr();
  writeRuns(t.root, Array.from({ length: 9 }, (_, i) => runsRow({ ts: new Date(NOW - (3 + i) * 24 * HOUR).toISOString() })));
  const calls = [];
  const engine = async ({ sha40 }) => { calls.push(sha40); return null; };
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { engine, cfg: { shadow: { retroMax: 40 } } }));
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
});

test('R6 a retro with the real engine runs only from the primary checkout on main (breaks if a P4 worktree or another branch can start the paid runs)', async () => {
  const calls = [];
  for (const checkout of [{ branch: 're/re-p4-ab', primary: false }, { branch: 'main', primary: false }, { branch: 're/x', primary: true }]) {
    const t = twoRoundPr();
    const err = [];
    const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { checkout: () => checkout, replayRun: async (a) => { calls.push(a); return { exit: 3, status: 'cap' }; }, stderr: (s) => err.push(s) }));
    assert.equal(code, 2, JSON.stringify(checkout));
    assert.match(err.join(' '), /main/);
  }
  assert.equal(calls.length, 0);
  const t = twoRoundPr();
  assert.equal(await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { replayRun: async (a) => { calls.push(a); return { exit: 3, status: 'cap' }; } })), 0);
  assert.ok(calls.length > 0);
});

test('R7 precision reads calibrated judge labels of one judgeVersion and disposition labels, and leaves unclear out (breaks if only dave and dataset labels count, or an unclear disposition counts as noise)', () => {
  const engineF = ['e1', 'e2', 'e3', 'e4', 'e5'];
  const pair = P({ state: 'paired', eng: engineF.map((id) => f(id, 'major')), cr: [], matches: [] });
  const labels = [
    { findingId: 'e1', verdict: 'real', by: 'grok', judgeVersion: 'jv1', labeledAt: '2026-12-03T00:00:00Z' },
    { findingId: 'e2', verdict: 'noise', by: 'composer', judgeVersion: 'jv1', labeledAt: '2026-12-03T00:00:00Z' },
    { findingId: 'e3', verdict: 'real', by: 'disposition' },
    { findingId: 'e4', verdict: 'unclear', by: 'disposition' },
    { findingId: 'e5', verdict: 'real', by: 'grok', judgeVersion: 'jv0', labeledAt: '2026-12-03T00:00:00Z' },
  ];
  const s = scoreBand([pair], labels, opts({ judgeVersion: 'jv1' }));
  assert.deepEqual([s.precision.real, s.precision.noise, s.precision.unverified], [2, 1, 2]);
  assert.equal(s.precision.value, 2 / 3);
});

test('R8 live sync turns on only when the judge-calibrate report marks every family GATING, read at run time (breaks if a not-gating or missing report lets sync run, or the old judge-gate.json is still read)', async () => {
  const pairedRow = (i) => ({ v: 1, ts: '2026-12-01T00:00:00.000Z', pr: 100 + i, sha40: sha('9'), round: 1, kind: 'retro', band: 'MID', engineVersion: 'E-HEAD', state: 'paired' });
  const run = async (report) => {
    const t = twoRoundPr();
    writeFileSync(path.join(t.root, 'pairs.jsonl'), Array.from({ length: 20 }, (_, i) => `${JSON.stringify(pairedRow(i))}\n`).join(''));
    writeFileSync(path.join(t.root, 'judge-gate.json'), JSON.stringify({ pass: true })); // the old gate: it must not count
    const reportFile = path.join(t.root, 'report.json');
    if (report) writeFileSync(reportFile, JSON.stringify(report));
    const calls = [];
    const engine = async ({ sha40 }) => { calls.push(sha40); return { sha40, timedOut: false, failed: false, findings: [] }; };
    const out = [];
    const code = await main(['sync', '--from', '300', '--to', '300', '--calibrate-report', reportFile], retroDeps(t, { engine, stdout: (s) => out.push(s) }));
    return { code, calls: calls.length, out: out.join(' ') };
  };
  const gating = { n: 80, byFamily: { grok: { n: 80, notGating: false }, composer: { n: 70, notGating: false } } };
  const notGating = { n: 80, byFamily: { grok: { n: 80, notGating: false }, composer: { n: 10, notGating: true } } };
  assert.ok((await run(gating)).calls > 0, 'a gating report turns sync on');
  for (const report of [notGating, { n: 0, byFamily: {} }, null]) {
    const r = await run(report);
    assert.equal(r.calls, 0);
    assert.match(r.out, /sync is off/);
  }
});

test('R9 scorecard and decide default to the same engine version the retro writes (the checkout head), not the old freeze hash (breaks if the retro rows and the scorecard read two versions, so the card counts none of them)', async () => {
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-card-'));
  writeFileSync(path.join(root, 'pairs.jsonl'), `${JSON.stringify(P({ state: 'paired', engineVersion: 'E-HEAD', band: 'MID', eng: [], cr: [], matches: [] }))}\n`);
  const out = [];
  const deps = { cfg: { shadow: {}, freeze: { promptSha256: 'OLD' } }, git: (a) => (a[0] === 'rev-parse' ? { status: 0, stdout: `${sha('d')}\n` } : { status: 0, stdout: '' }), computeVersions: () => ({ engineVersion: 'E-HEAD' }), stdout: (s) => out.push(s), stderr: () => {}, now: () => NOW };
  assert.equal(await main(['scorecard', '--json', '--root', root], deps), 0);
  const card = JSON.parse(out.join(''));
  assert.deepEqual([card.engineVersion, card.bands.MID.pairs.paired], ['E-HEAD', 1]);
});

const retroOnce = async (t, over = {}) => { const out = []; const code = await main(['retro', '--from', '300', '--to', '300', '--json'], retroDeps(t, { stdout: (x) => out.push(x), ...over })); return { code, out: out.join('') }; };

test('R10 an incomplete engine run is a final void_partial row, so a later retro does not pay for the round again (breaks if incomplete returns no record and stays engine_pending)', async () => {
  const t = twoRoundPr();
  let calls = 0;
  const replayRun = async () => { calls += 1; return { exit: 1, status: 'incomplete', reason: 'coverage incomplete', record: {} }; };
  assert.equal((await retroOnce(t, { replayRun })).code, 0);
  assert.deepEqual(t.readRows().map((r) => r.state), ['void_partial', 'void_partial']);
  const first = calls;
  assert.equal((await retroOnce(t, { replayRun })).code, 0);
  assert.equal(calls, first, 'final rows are not run again');
});

test('R11 judge labels count only when every family agrees; a dave label beats a judge label; two judge versions with no --judge-version count none (breaks if the later family row wins or versions mix)', () => {
  const pair = P({ state: 'paired', eng: ['e1', 'e2', 'e3'].map((id) => f(id, 'major')), cr: [], matches: [] });
  const j = (findingId, verdict, by, judgeVersion = 'v4') => ({ findingId, verdict, by, judgeVersion, labeledAt: '2026-12-03T00:00:00Z' });
  const split = [j('e1', 'real', 'grok-4.7'), j('e1', 'noise', 'composer'), j('e2', 'noise', 'grok-4.7'), j('e2', 'real', 'composer'), j('e3', 'real', 'grok-4.7'), j('e3', 'real', 'composer')];
  const s = scoreBand([pair], split, opts({ judgeVersion: 'v4' }));
  assert.deepEqual([s.precision.real, s.precision.noise, s.precision.unverified], [1, 0, 2]);
  const dave = scoreBand([pair], [j('e1', 'real', 'grok-4.7'), { findingId: 'e1', verdict: 'noise', by: 'dave' }], opts({ judgeVersion: 'v4' }));
  assert.deepEqual([dave.precision.real, dave.precision.noise], [0, 1]);
  const two = scoreBand([pair], [j('e1', 'real', 'grok-4.7', 'v3'), j('e2', 'real', 'grok-4.7', 'v4')], opts());
  assert.deepEqual([two.precision.real, two.precision.noise], [0, 0]);
});

test('R12 live sync counts only retro pairs of the head version and needs no more than the 10 runs the retro makes (breaks if old cursor-review rows open it, or the default 20 can never be met)', async () => {
  const gating = { n: 80, byFamily: { grok: { n: 80, notGating: false } } };
  const run = async (version, n) => {
    const t = twoRoundPr();
    writeFileSync(path.join(t.root, 'pairs.jsonl'), Array.from({ length: n }, (_, i) => `${JSON.stringify({ v: 1, pr: 100 + i, sha40: sha('9'), kind: 'retro', state: 'paired', engineVersion: version })}\n`).join(''));
    writeFileSync(path.join(t.root, 'report.json'), JSON.stringify(gating));
    let calls = 0;
    const engine = async ({ sha40 }) => { calls += 1; return { sha40, timedOut: false, failed: false, findings: [] }; };
    await main(['sync', '--from', '300', '--to', '300', '--calibrate-report', path.join(t.root, 'report.json')], retroDeps(t, { engine }));
    return calls;
  };
  assert.ok((await run('E-HEAD', 10)) > 0, 'ten head-version pairs open the gate');
  assert.equal(await run('E-OLD', 10), 0, 'pairs of another version do not');
  assert.equal(await run('E-HEAD', 9), 0);
});

test('R13 a dependabot PR makes no engine call (breaks if a paid run is spent on a round that is always excluded)', async () => {
  const t = twoRoundPr();
  const gh = async (a) => { const r = await t.gh(a); return r && r.user ? { ...r, user: { login: 'dependabot[bot]' } } : r; };
  let calls = 0;
  const engine = async () => { calls += 1; return null; };
  assert.equal((await retroOnce(t, { gh, engine })).code, 0);
  assert.equal(calls, 0);
  assert.deepEqual([...new Set(t.readRows().map((r) => r.state))], ['excluded']);
});

test('R14 sync with the real engine has the same main-checkout guard as the retro (breaks if sync --force runs the paid engine from a P4 worktree)', async () => {
  const t = twoRoundPr();
  let calls = 0;
  const err = [];
  const code = await main(['sync', '--force', '--from', '300', '--to', '300'], retroDeps(t, { checkout: () => ({ branch: 're/re-p4-ab', primary: false }), replayRun: async () => { calls += 1; return { exit: 3, status: 'cap' }; }, stderr: (x) => err.push(x) }));
  assert.equal(code, 2);
  assert.equal(calls, 0);
  assert.match(err.join(' '), /main/);
});

test('R15 a real-engine retro refuses when the head version cannot be read, with the reason (breaks if it falls back to the old freeze hash and writes rows under two versions)', async () => {
  const t = twoRoundPr();
  let calls = 0;
  const err = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { computeVersions: () => { throw new Error('missing at abc: review-router.mjs'); }, replayRun: async () => { calls += 1; return { exit: 3, status: 'cap' }; }, stderr: (x) => err.push(x) }));
  assert.equal(code, 2);
  assert.equal(calls, 0);
  assert.match(err.join(' '), /missing at abc/);
});

test('R16 the run count reads only shadow rows that made a run, and a row with a bad ts counts as today (breaks if a cap, skipped, holdout or tree_unbuildable row is counted, or a bad ts stops the retro)', async () => {
  const t = twoRoundPr();
  const junk = [runsRow({ status: 'cap' }), runsRow({ status: 'skipped' }), runsRow({ status: 'tree_unbuildable' }), runsRow({ set: 'holdout' }), runsRow({ set: 'holdout' })];
  writeRuns(t.root, [...junk, ...Array.from({ length: 4 }, () => runsRow()), runsRow({ ts: 'not a time' })]);
  const calls = [];
  const engine = async ({ sha40 }) => { calls.push(sha40); return null; };
  assert.equal((await retroOnce(t, { engine })).code, 0);
  assert.equal(calls.length, 1, '4 real runs and 1 bad-ts run today leave 1 of 6');
});

// Item 1 of re-shadow-retro-followups (CodeRabbit CLI run 1, shadow.mjs:295). The arm is a flag run: local-review liveClash refuses it on the
// live cursor ledger. So the shadow engine hands replayRun its own ledger under the shadow root, and reads the live ledger itself for the headroom.
test('R17 the default shadow engine gives replayRun a ledger under the shadow root, never the live ledger (breaks if the arm run is left on the live cursor ledger, which liveClash refuses)', async () => {
  const shadow = await import('./shadow.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-r17-'));
  const live = path.join(dir, 'live', 'cursor-review-ledger.jsonl');
  const seen = [];
  const engine = shadow.defaultShadowEngine({ cfg: {}, gh: null, root: path.join(dir, 'shadow'), repoRoot: dir, liveLedgerPath: live, replayRun: async (args, deps) => { seen.push(deps); return { exit: 3, status: 'cap' }; } });
  await engine({ pr: 1, rank: 1, sha40: sha('a') });
  assert.equal(seen.length, 1, 'an empty live ledger leaves headroom, so the run goes on');
  assert.equal(seen[0].ledgerPath, path.join(dir, 'shadow', 'ledger.jsonl'));
  assert.notEqual(seen[0].ledgerPath, live);
});

const startLine = (id, over = {}) => ({ ts: new Date(NOW - HOUR).toISOString(), phase: 'start', id, ref: 'r', model: 'grok-4.7-high', band: null, sessionId: 'review-shadow', repo: 'x', purpose: 'review', ...over });
const writeLedger = (file, rows) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); };

test('R19 the weekly headroom counts the live ledger and the shadow ledger together: live plus shadow at the cap returns no record (breaks if the retro runs the live week cannot see are left out, so a later live run goes over the shared pool)', async () => {
  const shadow = await import('./shadow.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-r19-'));
  const live = path.join(dir, 'cursor-review-ledger.jsonl');
  const shadowRoot = path.join(dir, 'shadow');
  writeLedger(live, [startLine('live-1', { sessionId: 'live-review' })]);
  const calls = [];
  const mk = () => shadow.defaultShadowEngine({ cfg: { cursorHeadroom: 298 }, gh: null, root: shadowRoot, repoRoot: dir, liveLedgerPath: live, now: () => NOW, replayRun: async () => { calls.push(1); return { exit: 3, status: 'cap' }; } });
  await mk()({ pr: 1, rank: 1, sha40: sha('a') });
  assert.equal(calls.length, 1, 'one live start of two allowed: the replay goes on');
  writeLedger(path.join(shadowRoot, 'ledger.jsonl'), [startLine('shadow-1')]);
  assert.equal(await mk()({ pr: 1, rank: 1, sha40: sha('a') }), null, 'one live plus one shadow start reach the cap of 2');
  assert.equal(calls.length, 1, 'no replay at the combined cap');
});

test('R20 the 10 run total counts engine starts in the shadow ledger, not replay summaries (breaks if a retry attempt, one more start under one summary row, is not counted)', async () => {
  const t = twoRoundPr();
  writeRuns(t.root, Array.from({ length: 8 }, (_, i) => runsRow({ ts: new Date(NOW - (3 + i) * 24 * HOUR).toISOString() })));
  writeLedger(path.join(t.root, 'ledger.jsonl'), Array.from({ length: 10 }, (_, i) => startLine(`s-${i}`, { ts: new Date(NOW - (3 + i) * 24 * HOUR).toISOString() })));
  const calls = [];
  const err = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { engine: async ({ sha40 }) => { calls.push(sha40); return null; }, stderr: (s) => err.push(s) }));
  assert.equal(code, 2, '8 summaries but 10 starts: no run left');
  assert.equal(calls.length, 0);
  assert.match(err.join(' '), /10 of 10 in all/);
});

test('R21 the 6 a day cap counts engine starts of today in the shadow ledger (breaks if the day count reads summaries only)', async () => {
  const t = twoRoundPr();
  writeRuns(t.root, Array.from({ length: 4 }, () => runsRow()));
  writeLedger(path.join(t.root, 'ledger.jsonl'), Array.from({ length: 6 }, (_, i) => startLine(`d-${i}`)));
  const calls = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { engine: async ({ sha40 }) => { calls.push(sha40); return null; } }));
  assert.equal(code, 2);
  assert.equal(calls.length, 0);
});

test('R22 a start with a notStarted end line and a start of another session are not shadow runs (breaks if every ledger line counts)', async () => {
  const t = twoRoundPr();
  const rows = Array.from({ length: 5 }, (_, i) => startLine(`n-${i}`));
  const ended = rows.map((r) => ({ ts: r.ts, phase: 'end', id: r.id, notStarted: true }));
  const other = Array.from({ length: 6 }, (_, i) => startLine(`o-${i}`, { sessionId: 'live-review' }));
  writeLedger(path.join(t.root, 'ledger.jsonl'), [...rows, ...ended, ...other]);
  const calls = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { engine: async ({ sha40 }) => { calls.push(sha40); return null; } }));
  assert.equal(code, 0);
  assert.equal(calls.length, 2, 'both rounds still run');
});

test('R23 a skipped engine result for another sha is not a skip of this round: the round stays pending, or is void_sha when its sha is gone (breaks if the skip is final before the sha40 check, so a later attempt for the round never runs)', () => {
  const round = { sha40: sha('a') };
  const engine = { sha40: sha('b'), skipped: true, reason: 'no-files', failed: false };
  assert.equal(pairState({ round, engine, pr: {} }).state, 'engine_pending');
  assert.equal(pairState({ round, engine, pr: { shaGone: true } }).state, 'void_sha');
  assert.deepEqual(pairState({ round, engine: { ...engine, sha40: sha('a') }, pr: {} }), { state: 'skipped', reason: 'no-files' }, 'a skip for the same sha stays a skip');
});

test('R24 nine paired retro rows and one void row keep live sync off: the gate is the spend bar and a void is not made up (breaks if a void row lowers the gate, or counts as a pair)', async () => {
  const t = twoRoundPr();
  const row = (i, state) => ({ v: 1, pr: 100 + i, sha40: sha('9'), kind: 'retro', state, engineVersion: 'E-HEAD' });
  writeFileSync(path.join(t.root, 'pairs.jsonl'), [...Array.from({ length: 9 }, (_, i) => row(i, 'paired')), row(9, 'void_partial')].map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(path.join(t.root, 'report.json'), JSON.stringify({ n: 80, byFamily: { grok: { n: 80, notGating: false } } }));
  let calls = 0;
  const out = [];
  const engine = async ({ sha40 }) => { calls += 1; return { sha40, timedOut: false, failed: false, findings: [] }; };
  const code = await main(['sync', '--from', '300', '--to', '300', '--calibrate-report', path.join(t.root, 'report.json')], retroDeps(t, { engine, stdout: (s) => out.push(s) }));
  assert.equal(code, 0);
  assert.equal(calls, 0, 'no engine call: sync is off');
  assert.match(out.join(' '), /9 of 10 retro pairs/);
});

// The mirror (seat ruling 2026-12-03 11:41 CST). The shadow ledger exists because liveClash (local-review.mjs:686) refuses an arm run on the live ledger.
// liveClash keys on the run's non-default flags and on paths (the state root, the cursor ledger file), never on ledger rows: a mirrored row cannot trip it.
// The live readers (reserveRun cursor-review.mjs:162, the CLI cap :1065, the sweep liveStarts) count rows by id, so a mirrored start counts against the week.
const mirrorEngine = (dir, replayRun) => defaultShadowEngineFor(dir, replayRun);
async function defaultShadowEngineFor(dir, replayRun) {
  const shadow = await import('./shadow.mjs');
  return shadow.defaultShadowEngine({ cfg: {}, gh: null, root: path.join(dir, 'shadow'), repoRoot: dir, liveLedgerPath: path.join(dir, 'live.jsonl'), now: () => NOW, replayRun });
}

test('R25 a replay start is copied to the live ledger, and the live reserveRun counts it against the week (breaks if the retro starts stay in the shadow ledger, so a live run sees headroom that is not there)', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-r25-'));
  const live = path.join(dir, 'live.jsonl');
  const replayRun = async (args, deps) => { reserveRun(deps.ledgerPath, { ref: 'eval-x', model: 'grok-4.7-high', band: null, sessionId: 'review-shadow', repo: 'x', purpose: 'review' }, { now: () => NOW }); return { exit: 3, status: 'cap' }; };
  await (await mirrorEngine(dir, replayRun))({ pr: 1, rank: 1, sha40: sha('a') });
  const rows = readLedger(live).entries;
  assert.equal(rows.filter((r) => r.phase === 'start' && r.sessionId === 'review-shadow').length, 1, 'the start is in the live ledger');
  const got = reserveRun(live, { ref: 'r-live', model: 'grok-4.7-high', band: 'MID', sessionId: 'live-review', repo: 'x', purpose: 'review' }, { now: () => NOW, cap: 1 });
  assert.equal(got.ok, false, 'one mirrored start fills a cap of 1');
  assert.equal(got.reason, 'cap');
});

test('R26 catch-up: a shadow start with no live copy is copied at the start of the next call, once (breaks if a crash between a replay and its mirror leaves the live week blind, or a row is written twice)', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-r26-'));
  const live = path.join(dir, 'live.jsonl');
  writeLedger(path.join(dir, 'shadow', 'ledger.jsonl'), [startLine('crash-1')]);
  const replayRun = async () => ({ exit: 3, status: 'cap' });
  const engine = await mirrorEngine(dir, replayRun);
  await engine({ pr: 1, rank: 1, sha40: sha('a') });
  await engine({ pr: 1, rank: 1, sha40: sha('a') });
  assert.equal(readLedger(live).entries.filter((r) => r.id === 'crash-1').length, 1, 'copied once, not twice');
});

test('R27 the mirror only appends: live rows stay byte for byte, and an end line is copied with its start (breaks if a live row is edited, dropped or rewritten)', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-r27-'));
  const live = path.join(dir, 'live.jsonl');
  writeLedger(live, [startLine('live-1', { sessionId: 'live-review' })]);
  const before = readFileSync(live, 'utf8');
  writeLedger(path.join(dir, 'shadow', 'ledger.jsonl'), [startLine('s-1'), { ts: new Date(NOW).toISOString(), phase: 'end', id: 's-1', exit: 0 }]);
  await (await mirrorEngine(dir, async () => ({ exit: 3, status: 'cap' })))({ pr: 1, rank: 1, sha40: sha('a') });
  const after = readFileSync(live, 'utf8');
  assert.ok(after.startsWith(before), 'the old live rows are unchanged');
  const rows = readLedger(live).entries;
  assert.deepEqual(rows.slice(1).map((r) => [r.phase, r.id]), [['start', 's-1'], ['end', 's-1']]);
});

// Card re-demote-mechanism, counsel brief T1 on PR 949: a source ledger that is missing or unreadable is not a finished copy. The caller that retries (replay.mjs healPending)
// drops a pending entry on ok true, so an ok true for a start that was never copied loses it from the live week.
//  MS1 a source ledger that does not exist answers ok false with reason source-missing
//  MS2 a source ledger that cannot be read answers ok false with reason source-unreadable
test('MS1 mirrorLedger of a source ledger that does not exist answers ok false, source-missing (breaks if a missing source answers ok true copied 0, so a retry drops its pending entry)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-ms1-'));
  const got = mirrorLedger(path.join(dir, 'gone.jsonl'), path.join(dir, 'live.jsonl'));
  assert.deepEqual([got.ok, got.reason], [false, 'source-missing']);
  assert.equal(existsSync(path.join(dir, 'live.jsonl')), false, 'nothing is written to the live ledger');
});

test('MS2 mirrorLedger of a source ledger that cannot be read answers ok false, source-unreadable (breaks if an unreadable source answers ok true copied 0)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-ms2-'));
  const source = path.join(dir, 'folder-not-file.jsonl');
  mkdirSync(source); // exists, and readFileSync fails on it
  const got = mirrorLedger(source, path.join(dir, 'live.jsonl'));
  assert.deepEqual([got.ok, got.reason], [false, 'source-unreadable']);
});

// Card tool-followups-1203, item 6 (PR 924 comment). The last retro run can end with a failed post-replay mirror (the lock). The next retro call then stops
// at the 10 run cap in main, before the engine's catch-up mirror, so the live week stays short of that start for good.
test('R28 a retro that stops at the run cap still copies the shadow starts to the live ledger first (breaks if main returns at the cap before any mirror, so a failed post-replay mirror leaves the live week one start short)', async () => {
  const t = twoRoundPr();
  const live = path.join(t.root, 'live-ledger.jsonl');
  writeLedger(path.join(t.root, 'ledger.jsonl'), Array.from({ length: 10 }, (_, i) => startLine(`cap-${i}`, { ts: new Date(NOW - (3 + i) * 24 * HOUR).toISOString() })));
  const calls = [];
  const code = await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { liveLedgerPath: live, engine: async ({ sha40 }) => { calls.push(sha40); return null; } }));
  assert.equal(code, 2, '10 of 10 starts: no run left');
  assert.equal(calls.length, 0, 'no engine call at the cap');
  assert.equal(readLedger(live).entries.filter((e) => e.phase === 'start' && e.sessionId === 'review-shadow').length, 10, 'all 10 starts are in the live ledger');
});

test('R18 the shadow engine reads the live ledger for the weekly headroom and makes no replay when the live week is full (breaks if the scratch ledger hides the live runs, so a retro could eat the live review capacity)', async () => {
  const shadow = await import('./shadow.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shr-r18-'));
  const live = path.join(dir, 'cursor-review-ledger.jsonl');
  writeFileSync(live, `${JSON.stringify({ phase: 'start', id: 'live-1', sessionId: 'live-review', ts: new Date(NOW).toISOString() })}\n`);
  const calls = [];
  const engine = shadow.defaultShadowEngine({ cfg: { cursorHeadroom: 299 }, gh: null, root: path.join(dir, 'shadow'), repoRoot: dir, liveLedgerPath: live, now: () => NOW, replayRun: async () => { calls.push(1); return { exit: 0, status: 'ok' }; } });
  assert.equal(await engine({ pr: 1, rank: 1, sha40: sha('a') }), null, 'no engine record: the round stays pending');
  assert.equal(calls.length, 0, 'a full live week stops the replay before any run');
});

// ---------- re-demote-mechanism, carried seat note of 2026-12-03 (shadow.mjs:424 and :430) ----------
// main takes deps.liveLedgerPath for its catch-up mirror, but builds the default engine without it. The engine then mirrors to the default live ledger path, not the one the caller named.
//  LP1 the default engine of a retro mirrors the replay's start to the live ledger that main was given -> the start lands in another ledger, so the named live week stays one start short
test('LP1 a retro with the default engine copies the replay start to the live ledger named in deps (breaks if main builds the default engine without deps.liveLedgerPath, so the start goes to the default live ledger)', async () => {
  const t = twoRoundPr();
  const live = path.join(t.root, 'named-live-ledger.jsonl');
  const stray = process.env.CURSOR_REVIEW_LEDGER;
  const strayBefore = readLedger(stray).entries.length;
  let runs = 0;
  const replayRun = async (_args, d) => {
    runs += 1;
    reserveRun(d.ledgerPath, { ref: 'shadow-lp1', model: 'grok-4.7-high', band: null, sessionId: 'review-shadow', repo: 'x', purpose: 'review' }, { now: () => NOW });
    return { exit: 3, status: 'cap' };
  };
  await main(['retro', '--from', '300', '--to', '300'], retroDeps(t, { liveLedgerPath: live, replayRun }));
  assert.ok(runs >= 1, 'the retro made at least one replay');
  assert.equal(readLedger(live).entries.filter((e) => e.phase === 'start' && e.sessionId === 'review-shadow').length, runs, 'each start is in the live ledger that deps named');
  assert.equal(readLedger(stray).entries.length, strayBefore, 'nothing is written to the default live ledger');
});

// ---------- re-demote-mechanism: decide output as a stable row list; the escape baseline from fix-chains (map: shadow decide output contract) ----------
// decideBand keeps verdict, failed and proposal and adds rows: [{ name, value, verdict: 'PASS' | 'FAIL' | 'NOTE' }] in one fixed order, so the scoreboard reads it as a generic list.
//  ND1 the row list has the eight names in a fixed order, and a failed name is a FAIL row     -> no rows, or a row list that drifts
//  ND2 a null escape baseline gives a NOTE escapeRate row and never holds                      -> a null baseline compares with 0 and holds
//  ND3 a known baseline compares: over it is a FAIL row and holds, at or under it is PASS     -> the rate is never compared
//  ND4 the pairedBar row is NOTE while its item is open, whatever the value                    -> the paired bar gates the verdict early
//  ND5 scorecard reads escape-baseline.json: the band rate is escapes over prsMerged           -> decideBand never gets the baseline
const GOOD = { holdoutRecall: 0.9, engineRecall: 0.9, crRecall: 0.8, precision: { real: 30, noise: 2, unverified: 0, value: 30 / 32 }, majorsCumulative: 25, sampleStarved: false, securityEscapes4w: 0, waivers4w: 0, escapeRate4w: null, escapeBaseline: null, recentMisses: 0 };
const ROW_NAMES = ['holdoutRecall', 'shadowRecall', 'precision', 'minMajors', 'securityEscape', 'waivers', 'escapeRate', 'pairedBar'];

test('ND1 decideBand lists eight rows in a fixed order and a failed check is a FAIL row (breaks if the rows are missing or reorder, so the scoreboard reads a drifting list)', () => {
  const ok = decideBand(GOOD, bar);
  assert.deepEqual(ok.rows.map((r) => r.name), ROW_NAMES);
  assert.ok(ok.rows.every((r) => ['PASS', 'FAIL', 'NOTE'].includes(r.verdict) && 'value' in r));
  assert.equal(ok.verdict, 'eligible');
  const bad = decideBand({ ...GOOD, holdoutRecall: 0.5, waivers4w: 1 }, bar);
  assert.deepEqual(bad.rows.filter((r) => r.verdict === 'FAIL').map((r) => r.name), ['holdoutRecall', 'waivers']);
  assert.deepEqual(bad.failed, ['holdoutRecall', 'waivers'], 'failed stays as it was');
});

test('ND2 a null escape baseline is a NOTE row and holds nothing, even with a rate (breaks if a null baseline compares with 0, so any escape holds the band)', () => {
  const d = decideBand({ ...GOOD, escapeRate4w: 0.2, escapeBaseline: null }, bar);
  const row = d.rows.find((r) => r.name === 'escapeRate');
  assert.equal(row?.verdict, 'NOTE');
  assert.ok(!d.failed.includes('escapeRate'));
  assert.equal(d.verdict, 'eligible');
  assert.equal(decideBand({ ...GOOD, escapeRate4w: null, escapeBaseline: 0.1 }, bar).rows.find((r) => r.name === 'escapeRate')?.verdict, 'NOTE', 'no rate yet is a NOTE too');
});

test('ND3 a known escape baseline compares: over it is FAIL and holds, at or under it is PASS (breaks if the rate is never compared once the baseline exists)', () => {
  const over = decideBand({ ...GOOD, escapeRate4w: 0.2, escapeBaseline: 0.1 }, bar);
  assert.equal(over.rows.find((r) => r.name === 'escapeRate')?.verdict, 'FAIL');
  assert.ok(over.failed.includes('escapeRate'));
  const at = decideBand({ ...GOOD, escapeRate4w: 0.1, escapeBaseline: 0.1 }, bar);
  assert.equal(at.rows.find((r) => r.name === 'escapeRate')?.verdict, 'PASS');
  assert.equal(at.verdict, 'eligible');
});

test('ND4 the pairedBar row is NOTE while its open item is open, and never fails the band (breaks if the paired bar gates the verdict before re-p4-winner-evidence)', () => {
  for (const pairedBar of [undefined, null, { holdout: { delta: -1 } }]) {
    const d = decideBand({ ...GOOD, pairedBar }, bar);
    assert.equal(d.rows.find((r) => r.name === 'pairedBar')?.verdict, 'NOTE');
    assert.equal(d.verdict, 'eligible');
  }
});

test('ND5 scorecard reads escape-baseline.json and gives each band its rate, escapes over prsMerged, or null with no row (breaks if decide never sees the frozen baseline)', async () => {
  const root = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-baseline-'));
  const file = path.join(root, 'escape-baseline.json');
  writeFileSync(file, JSON.stringify([{ band: 'CRITICAL', prsMerged: 20, escapes: 3, escapeRows: 3, allRows: 4, window: 'w' }, { band: 'HIGH', prsMerged: 0, escapes: 0, escapeRows: 0, allRows: 0, window: 'w' }]));
  const out = [];
  const deps = { cfg: { shadow: {} }, git: (a) => (a[0] === 'rev-parse' ? { status: 0, stdout: `${sha('d')}\n` } : { status: 0, stdout: '' }), computeVersions: () => ({ engineVersion: 'E-HEAD' }), escapeBaselinePath: file, stdout: (s) => out.push(s), stderr: () => {}, now: () => NOW };
  assert.equal(await main(['scorecard', '--json', '--root', root], deps), 0);
  const card = JSON.parse(out.join(''));
  assert.equal(card.bands.CRITICAL.escapeBaseline, 0.15);
  assert.equal(card.bands.HIGH.escapeBaseline, null, 'a band with no merged PR has no rate');
  assert.equal(card.bands.MID.escapeBaseline, null, 'a band with no row has no rate');
  assert.deepEqual(card.bands.CRITICAL.rows.map((r) => r.name), ROW_NAMES, 'the card carries the row list');
});

// ---------- re-demote-mechanism: the shadow path of engineVersion (map.md:1144, seat ruling 2026-12-04) ----------
// The version the scorecard and the retro use comes from engine-version.mjs (the freeze set), read at the checkout head of a real temp repo.
//  EV1 a change to a coderabbit.* key does not move engineVersion          -> a flip edits a hashed file again, so the counted window resets (finding 6)
//  EV2 a change to a reviewer-set file moves engineVersion                 -> the version ignores the files that decide what the engine reviews
const GIT_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_')));
function versionRepo() {
  const dir = mkdtempSync(path.join(process.env.REVIEW_EVAL_TMP || os.tmpdir(), 'shadow-version-'));
  const run = (...a) => execFileSync('git', a, { cwd: dir, env: GIT_ENV, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  run('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@t'], ['user.name', 't'], ['commit.gpgsign', 'false'], ['core.autocrlf', 'false']]) run('config', k, v);
  const config = (critical) => `${JSON.stringify({ greptile: { tier: 'low' }, coderabbit: { enabled: true, demoted: { critical }, blind_sample_rate: 0 }, matrix: { weights: { x: 1 } }, local_review: { enabled: true, bands: ['MID'], retry_max: 1, timeout_min: 40 } }, null, 2)}\n`;
  const write = (rel, text) => { const abs = path.join(dir, ...rel.split('/')); mkdirSync(path.dirname(abs), { recursive: true }); writeFileSync(abs, text); };
  for (const f of [...REVIEWER_SET_FILES, ...BAND_SET_FILES]) write(f, `// synthetic ${f}\n`);
  write('review-router.config.json', config(false));
  run('add', '-A'); run('commit', '-q', '-m', 'base');
  const commit = (rel, text) => { write(rel, text); run('add', '-A'); run('commit', '-q', '-m', 'c'); };
  const git = (args) => spawnSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8', windowsHide: true });
  const version = async () => {
    const out = [];
    const code = await main(['scorecard', '--json', '--root', path.join(dir, 'shadow-root')], { cfg: { shadow: {} }, repoRoot: dir, git, stdout: (s) => out.push(s), stderr: () => {}, now: () => NOW });
    assert.equal(code, 0);
    return JSON.parse(out.join('')).engineVersion;
  };
  return { dir, commit, config, version };
}

test('EV1 a change to a coderabbit.* key does not change the engine version the scorecard uses (breaks if the version hashes the whole config, so every flip resets the counted window)', async () => {
  const r = versionRepo();
  const before = await r.version();
  r.commit('review-router.config.json', r.config(true));
  assert.equal(await r.version(), before);
});

test('EV2 a change to a reviewer-set file changes the engine version the scorecard uses (breaks if the version ignores the reviewer-set files)', async () => {
  const r = versionRepo();
  const before = await r.version();
  r.commit(REVIEWER_SET_FILES[0], `// synthetic changed ${REVIEWER_SET_FILES[0]}\n`);
  assert.notEqual(await r.version(), before);
});

/**
 * Tests of the two scripts in this folder. They use our own small search only: no `tla` package is needed.
 * Run: node --test scripts/models/models.test.mjs (Node 22.13 or later). No gate runs it.
 *
 * How a check here can be wrong and still look right, and the row that fails then:
 *   1. a model changes, or the search skips steps or rules        "case": the numbers come from the package, not from our search
 *   2. a rule gets too weak to catch its bug                      "break"
 *   3. a rule stands in a model and no bug ever breaks it         "every rule"
 *   4. a planted bug changes nothing, because its line is gone    "switch line"
 *   5. the search answers for another text with the same name     "two texts"
 *   6. an unfinished search or the wrong rule counts as a pass    "verdict"
 *   7. the package drops a rule or an action and says nothing     "missingExports"
 *   8. the two engines differ, or a row is missing                "cross-check"
 *   9. a case name with a typing error checks nothing             "check-models"
 *  10. --help crashes, or starts a run of minutes                 "usage"
 * Not covered: a run of the package itself. That is `npm run check`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CASES, missingExports, modelText, verdict } from './check-models.mjs';
import { search } from './cross-check.mjs';

const LANE = 'lane-claim.tla.ts';
const LOCK = 'run-lock.tla.ts';

/** Results of the package `tla` 0.0.20 (run of 2026-12-23). A model change on purpose needs a new package run first, then new numbers here. */
const EXPECTED = {
  'lane-claim': { broken: null, states: 136, depth: 10 },
  'lane-claim-lost-update': { broken: 'oneWinnerPerClaim', depth: 5 },
  'lane-claim-woken-holder': { broken: 'onlyOneAwakeThinksItHolds', depth: 6 },
  'run-lock': { broken: null, states: 631, depth: 25 },
  'run-lock-no-put-back': { broken: 'oneInsideTheGate', depth: 11 },
  'run-lock-third-run': { broken: 'neverOverTheLimit', depth: 14 },
};

/** One line of a model made wrong, and the rule that must answer: [what, file, from, to, rule]. */
const BREAKS = [
  ['lane: free when the lease ended or the owner is quiet', LANE, '(!leaseLive && quiet[owner])', '(!leaseLive || quiet[owner])', 'aLiveHolderKeepsTheLane'],
  ['lane: free when the lease ended, activity ignored', LANE, '(!leaseLive && quiet[owner])', '!leaseLive', 'aLiveHolderKeepsTheLane'],
  ['lane: free when the owner is quiet, lease ignored', LANE, '(!leaseLive && quiet[owner])', 'quiet[owner]', 'aLiveHolderKeepsTheLane'],
  ['lane: anyone may release', LANE, 'if (quiet[me] || owner !== me) return;\n  owner = "none";', 'if (quiet[me] || owner === "none") return;\n  owner = "none";', 'aLiveHolderKeepsTheLane'],
  ['lane: a claim does not raise the fence', LANE, 'take(me, fence + 1);', 'take(me, Math.max(fence, 1));', 'oneWinnerPerClaim'],
  ['lane: the winner gets the fence from before its claim', LANE, 'ticket[me] = newFence;', 'ticket[me] = newFence - 1;', 'ownerHasTheNewestClaim'],
  ['lock: the gate is taken with no exists test', LOCK, 'if (!asks(run) || gate !== "free") return;', 'if (!asks(run)) return;', 'oneInsideTheGate'],
  ['lock: a live holder is judged dead', LOCK, 'text === "old" || (text !== "free" && !alive[text])', 'text !== "free"', 'oneInsideTheGate'],
  ['lock: no count before a place is given', LOCK, 'step[run] = placesTaken() < LIMIT ? "granted" : "leaving";', 'step[run] = "granted";', 'neverOverTheLimit'],
];

test('case: the table names every case and no other', () => {
  assert.deepEqual(Object.keys(EXPECTED), CASES.map((c) => c.name));
});

for (const c of CASES) {
  test(`case ${c.name}: our search gives the answer of the package`, async () => {
    const { broken, states, depth } = EXPECTED[c.name];
    const got = await search(c);
    assert.equal(got.broken, broken);
    assert.equal(got.depth, depth);
    if (!broken) assert.equal(got.states, states);
  });
}

for (const [i, [what, file, from, to, rule]] of BREAKS.entries()) {
  test(`break ${what}: ${rule} answers`, async () => {
    assert.equal((await search({ name: `test-break-${i}`, file, set: [from, to] })).broken, rule);
  });
}

for (const c of CASES.filter((x) => x.kind === 'real')) {
  test(`every rule of ${c.file} is broken by a case or a break above`, async () => {
    const answered = [...CASES.filter((x) => x.file === c.file).map((x) => EXPECTED[x.name].broken), ...BREAKS.filter((b) => b[1] === c.file).map((b) => b[4])];
    const { rules } = await search(c);
    assert.deepEqual(rules.filter((r) => !answered.includes(r)), [], 'a rule with no bug that breaks it proves nothing: add a break');
  });
}

test('two texts with one name: each search answers for its own text', async () => {
  const [, file, from, to, rule] = BREAKS[0];
  assert.equal((await search({ name: 'test-two-texts', file })).broken, null);
  assert.equal((await search({ name: 'test-two-texts', file, set: [from, to] })).broken, rule);
});

test('switch line: not there, or there twice, is an error', () => {
  assert.throws(() => modelText({ file: LANE, set: ['const PLANT = "gone" as', 'x'] }), /found 0 times/);
  assert.throws(() => modelText({ file: LANE, set: ['ticket[me] = ', 'x'] }), /found 2 times/);
});

test('verdict: only a complete search and the right rule count', () => {
  const real = { expect: 'success' };
  const plant = { expect: 'oneInsideTheGate' };
  assert.equal(verdict(real, { status: 'success', queuedStates: 0, broken: null }), true);
  assert.equal(verdict(real, { status: 'success', queuedStates: 3, broken: null }), false, 'states were left in the queue');
  assert.equal(verdict(plant, { status: 'invariant-violation', broken: 'oneInsideTheGate' }), true);
  assert.equal(verdict(plant, { status: 'property-violation', broken: 'oneInsideTheGate' }), true);
  assert.equal(verdict(plant, { status: 'invariant-violation', broken: 'neverOverTheLimit' }), false, 'another rule answered');
  assert.equal(verdict(plant, { status: 'success', queuedStates: 0, broken: null }), false, 'the planted bug was not caught');
});

test('missingExports: names a rule that is not in the configuration and an action that is not in Next', () => {
  const text = ['claim', 'release', 'leaseEnds', 'oneWinnerPerClaim', 'ownerHasTheNewestClaim', 'aLiveHolderKeepsTheLane'].map((n) => `export const ${n} = () => {};`).join('\n');
  // The form that tla 0.0.20 writes for lane-claim.tla.ts, cut to two steps. `release` has a definition, but no step.
  const config = 'SPECIFICATION Spec\nINVARIANT oneWinnerPerClaim\nINVARIANT ownerHasTheNewestClaim\nPROPERTY aLiveHolderKeepsTheLane\nALIAS ModelAlias\n';
  const code = 'release(me_4) == heap\' \\in ApplyTo(Step6, <<heap, me_4>>)\nNext == \\/ \\E me \\in {"a", "b"} : claim(me)\n        \\/ leaseEnds\nSpec == /\\ Init\n        /\\ [][Next]_vars : release\n';
  assert.deepEqual(missingExports(text, config, code), ['release']);
  assert.deepEqual(missingExports(text, config.replace('INVARIANT ownerHasTheNewestClaim\n', ''), code), ['release', 'ownerHasTheNewestClaim']);
  assert.equal(missingExports(text, config, '').length, 3, 'no Next was read: no action counts as used');
});

const run = (script, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { encoding: 'utf8', timeout: 120_000, windowsHide: true });

/** Runs cross-check.mjs against a summary file with these rows. */
function crossCheck(rows) {
  const file = fileURLToPath(new URL('./cache/test-summary.json', import.meta.url)); // git ignores this folder
  mkdirSync(fileURLToPath(new URL('./cache/', import.meta.url)), { recursive: true });
  writeFileSync(file, JSON.stringify({ rows }));
  try { return run('./cross-check.mjs', file); } finally { rmSync(file, { force: true }); }
}

const packageRows = () => Object.entries(EXPECTED).map(([name, e]) => ({ name, broken: e.broken, distinctStates: e.states ?? 1, depth: e.depth, traceSteps: e.broken ? e.depth : 0 }));

test('cross-check: the numbers of the package agree, exit 0', () => {
  const r = crossCheck(packageRows());
  assert.match(r.stdout, /^6 of 6 cases agree$/m);
  assert.equal(r.status, 0, r.stderr);
});

test('cross-check: another state count, another rule and a missing row each give DIFF, exit 1', () => {
  const rows = packageRows().filter((r) => r.name !== 'run-lock-third-run');
  rows.find((r) => r.name === 'lane-claim').distinctStates += 1;
  rows.find((r) => r.name === 'run-lock-no-put-back').broken = 'neverOverTheLimit';
  const r = crossCheck(rows);
  assert.deepEqual([...r.stdout.matchAll(/^DIFF (\S+)/gm)].map((m) => m[1]), ['lane-claim', 'run-lock-no-put-back', 'run-lock-third-run']);
  assert.match(r.stdout, /^3 of 6 cases agree$/m);
  assert.equal(r.status, 1);
});

test('usage: --help and a missing summary file print the usage, with no crash and no run', () => {
  for (const [script, args, code] of [['./cross-check.mjs', [], 2], ['./cross-check.mjs', ['--help'], 0], ['./check-models.mjs', ['--help'], 0]]) {
    const r = run(script, ...args);
    assert.match(r.stdout + r.stderr, /^usage: /m, `${script} ${args}`);
    assert.equal(r.status, code, `${script} ${args}`);
  }
});

test('check-models: a case name that does not exist is an error, not a pass with no cases', () => {
  const r = run('./check-models.mjs', '--case', 'lane-clam');
  assert.match(r.stderr, /no case lane-clam/);
  assert.equal(r.status, 1);
});

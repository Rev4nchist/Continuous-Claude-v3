// Tests for ship-ask.mjs: the AskUserQuestion spec of each ship step, and the offer it writes.
// Run: node --test scripts/github/ship-ask.test.mjs
// The CLI tests run the real script. --facts replaces git, gh and the ledger; CCV3_DECISIONS_FILE moves the store to a temp folder.
// --facts and SHIP_ASK_STATUS_SCRIPT are test seams: the script honours them only when SHIP_ASK_TEST=1. run() sets it unless told not to.
//
// How the unit can fail, and the test that catches it:
//   a spec breaks the AskUserQuestion limits (header over 12, question over 3 lines (land: 5), 2 to 4 options, recommended first) -> SA1
//   the paid-round question puts a paid pick first, or hides the cost or the caps, or drops the escalation reasons       -> SA2
//   land offers "Land now" for a PR that is not READY, or asks about a draft                                              -> SA3
//   open-pr offers "Open draft PR" with no stamp, a failed row or a moved head                                            -> SA4
//   commit-and-push recommends a commit when nothing is staged                                                            -> SA5
//   Push only is offered with files staged, with nothing ahead, or with no HEAD tree, or its offer binds the index tree           -> SA5b, SA5c, SA6d, SA8c
//   the CLI prints a spec but writes no offer (the hook could never record the tap), or writes one for bad usage          -> SA6
//   the offer is bound to another key or head than the spec names                                                         -> SA6
//   a text tells Dave to type a command ('/pathway <', '/slot pay')                                                       -> SA7
//   the real git path (staged count, branch, message subject) reads wrong                                                 -> SA8
//   land with a fake review-status runs the real gather path, and a draft or closed PR writes no offer                    -> SA9
//   the Land question does not start with Why, What it does, You will see, or drops the State line or changes a label     -> SA14
//   no summary: the question has no defined line                                                                           -> SA14
//   a summary field adds a line, or holds an option label, READY, NOT READY or State: and still shows (seat L1)            -> SA15
//   a refused field vanishes with no sign, or a common word (ready, readying) is refused                                   -> SA15
//   the merge of main came from fork/main and the local main is behind: the description is lost                            -> SA16c
//   a fix commit that reached the local main only is hidden by it, and an old description shows                            -> SA16d
//   a field hides READY, NOT READY or state: behind an invisible character, punctuation or full-width letters             -> SA15b
//   a control or separator character adds a line; a cut leaves half a character                                            -> SA15b
//   an option description changes without notice                                                                           -> SA14b
//   the summary of another branch, a changed file, a failed summary row, or a fix commit after pre-pr still shows         -> SA16
//   a merge of main after pre-pr, or a stamp that is only in another worktree, hides the description                       -> SA16, SA16b
//   a broken stamp or a git failure stops the question (seat L1c)                                                          -> SA16
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_REPO } from './review-router.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'ship-ask.mjs');
const load = () => import(pathToFileURL(SCRIPT).href);
const loadStore = () => import(pathToFileURL(path.join(HERE, 'lib', 'decisions.mjs')).href);
const HEAD = 'c'.repeat(40);
const OLD = 'd'.repeat(40);
const temp = (prefix) => realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));

const SHIP = { branch: 'feat/x', head: HEAD, tree: 't', staged: 6, ahead: 2, subject: 'fix(pathway): drop stale labels' };
const PUSH_FACTS = { ...SHIP, staged: 0, ahead: 2, head: 'abc1234def', headTree: 'ht' };
const OPEN = { branch: 'feat/x', head: HEAD, stampHead: HEAD, stampAt: '2026-11-06T10:00:00Z', now: '2026-11-06T10:17:00Z', rows: 9, fails: 0, cliDetail: '0 finding(s), advisory only.', costUsd: 0, capLeftUsd: 3 };
const LAND = { pr: 349, head: HEAD, ready: true, reasons: [], mergeable: 'clean', unresolved: 0, pathway: 'none', by: 'dave' };
const SUM = { problem: 'Dave cannot see what a pull request does before he lands it.', change: 'The Land question now starts with a plain description.', youWillSee: 'Three plain lines above the state line.' };
const PAID = { pr: 349, head: HEAD, round: 1, files: 17, today: 0, paidRounds: 0, verdict: 'ALLOW', reasons: [], caps: { round: 5, day: 15, rounds: 2 } };

function specsOf(m) {
  return {
    ship: m.shipSpec(SHIP), shipNone: m.shipSpec({ ...SHIP, staged: 0, ahead: 0 }), shipPush: m.shipSpec(PUSH_FACTS), open: m.openPrSpec(OPEN), rerun: m.rerunPrePrSpec({ ...OPEN, stampHead: OLD }),
    land: m.landSpec(LAND), landWait: m.landSpec({ ...LAND, ready: false, reasons: ['CI is still running'] }),
    landSum: m.landSpec({ ...LAND, summary: SUM }), landWaitSum: m.landSpec({ ...LAND, summary: SUM, ready: false, reasons: ['CI is still running'] }),
    paid: m.paidRoundSpec(PAID), paidEsc: m.paidRoundSpec({ ...PAID, files: 40, verdict: 'ESCALATE', reasons: ['round cost $10.00 is over $5.00'] }), paidNone: m.paidRoundSpec({ pr: 349, verdict: null, reason: 'gh failed' }),
  };
}

test('SA1: every spec fits AskUserQuestion: header up to 12 characters, question up to 3 lines (land: 5), 2 to 4 options, only the first is Recommended', async () => {
  const m = await load();
  for (const [name, s] of Object.entries(specsOf(m))) {
    assert.ok(s.header.length > 0 && s.header.length <= 12, `${name}: header ${s.header}`);
    assert.ok(s.question.split('\n').length <= (name.startsWith('land') ? 5 : 3), `${name}: question has ${s.question.split('\n').length} lines`);
    assert.ok(s.options.length >= 2 && s.options.length <= 4, `${name}: ${s.options.length} options`);
    assert.ok(s.options.every((o) => typeof o.label === 'string' && o.label && typeof o.description === 'string'), name);
    assert.ok(s.options[0].label.endsWith(' (Recommended)'), `${name}: first label ${s.options[0].label}`);
    assert.equal(s.options.filter((o) => o.label.includes('(Recommended)')).length, 1, `${name}: one recommended`);
    assert.equal(new Set(s.options.map((o) => o.label)).size, s.options.length, `${name}: labels differ`);
  }
});

test('SA1b: a branch name with a newline or a very long text cannot add a question line', async () => {
  const m = await load();
  const s = m.shipSpec({ ...SHIP, branch: `feat/${'x'.repeat(300)}\nINJECT`, subject: `a\nb\n${'y'.repeat(300)}` });
  assert.ok(s.question.split('\n').length <= 3);
  assert.ok(!s.question.includes('INJECT\n'));
});

test('SA2: paid-round puts "No, keep it free" first, shows files x $0.25, the day and round caps, and the escalation reasons', async () => {
  const m = await load();
  const { paid, paidEsc, paidNone } = specsOf(m);
  for (const s of [paid, paidEsc, paidNone]) assert.equal(s.options[0].label, 'No, keep it free (Recommended)');
  assert.equal(paid.options[1].label, 'Yes, pay up to $4.25');
  assert.match(paid.question, /17 files x \$0\.25 = up to \$4\.25/);
  assert.match(paid.question, /Today \$0\.00 of \$15\.00\. Paid rounds on this PR 0 of 2\. Round cap \$5\.00/);
  assert.match(paidEsc.question, /ESCALATE: round cost \$10\.00 is over \$5\.00/);
});

// Dave 2026-11-06: a paid round is offered only on cr-paid ALLOW. Breaks if ESCALATE or a missing verdict gets a Yes row again.
test('SA2b: ESCALATE and a missing verdict offer no pay option, and the question says why a paid round is not offered', async () => {
  const m = await load();
  const { paid, paidEsc, paidNone } = specsOf(m);
  for (const [name, s] of Object.entries({ paidEsc, paidNone })) {
    assert.ok(s.options.length >= 2 && s.options.length <= 4, `${name}: 2 to 4 options`);
    assert.deepEqual(s.options.filter((o) => /pay|yes|credit/i.test(o.label)), [], `${name}: no pay label`);
    assert.deepEqual(s.options.filter((o) => /use-credits|@coderabbitai/i.test(o.description)), [], `${name}: no posting description`);
    assert.match(s.question, /No paid round is offered/, `${name}: question states the rule`);
  }
  assert.match(paidEsc.question, /over the cap/);
  assert.match(paidNone.question, /no verdict/);
  assert.doesNotMatch(paid.question, /No paid round is offered/);
  assert.equal(paid.options.length, 2);
  assert.match(paid.options[1].label, /^Yes, pay/);
});

test('SA3: land says "Land now" only when READY; a draft or a closed PR gets no question', async () => {
  const m = await load();
  const { land, landWait } = specsOf(m);
  assert.equal(land.options[0].label, 'Land now (Recommended)');
  assert.equal(landWait.options[0].label, 'Land when READY (Recommended)');
  assert.match(landWait.question, /NOT READY/);
  assert.match(landWait.question, /Not ready: CI is still running/);
  assert.match(land.question, /review none, recorded by dave/);
  assert.deepEqual(land.options.map((o) => o.label).slice(1), ['Keep open', 'Return to draft']);
  assert.match(m.planOf('land', { ...LAND, isDraft: true }, { pr: 349 }).refuse, /draft/);
  assert.match(m.planOf('land', { ...LAND, prState: 'closed' }, { pr: 349 }).refuse, /closed/);
});

test('SA3b (card high-pick-land-when-ready): a land decision of the review pick at this head asks no Land question; without it the question is asked', async () => {
  const m = await load();
  const picked = m.planOf('land', { ...LAND, pickLand: true }, { pr: 349 });
  assert.match(picked.refuse, /^No question needed: .*land when READY/, 'the pick already says land when READY');
  assert.equal(picked.spec, undefined);
  assert.ok(m.planOf('land', { ...LAND, pickLand: false }, { pr: 349 }).spec, 'no pick row: the Land question stays');
  assert.ok(m.planOf('land', { ...LAND }, { pr: 349 }).spec, 'a head with no data about a pick asks as today');
  assert.match(m.planOf('land', { ...LAND, pickLand: true, isDraft: true }, { pr: 349 }).refuse, /draft/, 'a draft still says call pr_checkpoint first');
});

test('SA3c (card high-pick-land-when-ready): gatherLand reads the store: pickLand is true only for the pick row at this head of a CCv3 PR', async () => {
  const m = await load();
  const d = await loadStore();
  const dir = temp('sa3c-');
  const storeFile = path.join(dir, 'decisions.json');
  const stub = path.join(dir, 'status-stub.mjs');
  writeFileSync(stub, `console.log(JSON.stringify({ head: '${HEAD}', ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [] }));\n`);
  const saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = storeFile;
  const env = { ...process.env, SHIP_ASK_TEST: '1', CCV3_DECISIONS_FILE: storeFile, SHIP_ASK_STATUS_SCRIPT: stub };
  const key = d.decisionKey({ pr: 349 });
  const put = (head, label) => {
    assert.equal(d.offerWrite({ step: 'land', key, head, spec: { header: 'Land', question: 'q', options: [{ label }, { label: 'Keep open' }] } }).ok, true);
    assert.deepEqual(d.decisionRecord({ step: 'land', key, head, label }), { ok: true });
  };
  try {
    assert.equal(m.gatherLand({ pr: 349, repo: DEFAULT_REPO }, env).pickLand, false, 'no row');
    put(OLD, d.LAND_PICK_LABEL);
    assert.equal(m.gatherLand({ pr: 349, repo: DEFAULT_REPO }, env).pickLand, false, 'a pick row at another head');
    put(HEAD, 'Land now (Recommended)');
    assert.equal(m.gatherLand({ pr: 349, repo: DEFAULT_REPO }, env).pickLand, false, 'a Land-screen tap at this head is no pick');
    rmSync(storeFile);
    put(HEAD, d.LAND_PICK_LABEL);
    assert.equal(m.gatherLand({ pr: 349, repo: DEFAULT_REPO }, env).pickLand, true, 'the pick row at this head');
    assert.equal(m.gatherLand({ pr: 349, repo: 'acme/app-x' }, env).pickLand, false, 'an app repo never reads the CCv3 row');
  } finally {
    if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  }
});

// Card app-one-click (Dave, 2026-12-27): the Land click of an app pull request also marks its draft ready. The reasons below come from the real READY rule
// (review-status.mjs evaluate), so a changed reason text turns a row red.
// Ways it can fail: a draft with red, missing or running checks gets the question; a CCv3 draft gets it; the question does not say that the click marks the
// draft ready, or that a review starts then; the label is one that the ready step or the land step does not read; oneTap "on" changes the app question.
const APP_DRAFT = { pr: 7, repo: 'acme/app', head: HEAD, ready: false, isDraft: true, prState: 'open', mergeable: 'draft', unresolved: 0, pathway: null, by: null };
async function draftReasons({ reviewers = 'none', runs = [['checks', 'success']], state = 'clean', threads = [] } = {}) {
  const { evaluate } = await import(pathToFileURL(path.join(HERE, 'review-status.mjs')).href);
  const contract = { remote: 'origin', required_checks: ['checks'], reviewers, cli_review: false, migrations: 'none' };
  const checkRuns = runs.map(([name, conclusion], i) => ({ id: i + 1, name, status: conclusion ? 'completed' : 'in_progress', conclusion, app: { slug: 'github-actions' }, check_suite: { id: 1 }, head_sha: HEAD, started_at: '2026-12-27T10:00:00Z', completed_at: conclusion ? '2026-12-27T10:01:00Z' : null }));
  const pull = { number: 7, state: 'open', draft: true, merged: false, mergeable_state: state, body: '', labels: [], user: { login: 'o' }, head: { sha: HEAD, ref: 'feat/x' }, base: { ref: 'main' } };
  const r = evaluate({ pull, combined: { statuses: [] }, checkRuns, threads, bodyEdits: [], commentEdits: new Map(), proofGate: false, appReviewers: reviewers, appContract: { contract, problem: null } });
  assert.equal(r.isDraft, true);
  return r.reasons;
}

test('SA3d (card app-one-click): an app draft with green checks gets the Land question, and the question says that the click marks it ready', async () => {
  const m = await load();
  for (const state of ['clean', 'draft', 'blocked']) {
    const plan = m.planOf('land', { ...APP_DRAFT, mergeable: state, reasons: await draftReasons({ state }) }, { pr: 7 });
    assert.equal(plan.refuse, undefined, `${state}: ${plan.refuse}`);
    assert.equal(plan.key, 'acme/app#7');
    assert.equal(plan.head, HEAD);
    assert.deepEqual(plan.spec.options.map((o) => o.label), ['Land when READY (Recommended)', 'Keep open'], 'a draft has no "Return to draft"');
    assert.match(plan.spec.options[0].description, /marks the draft ready/i);
    assert.match(plan.spec.options[0].description, /for this head only: a push needs a new Land click/);
    assert.match(plan.spec.question, /draft with green checks/i);
    assert.doesNotMatch(plan.spec.question, /review starts/i, 'an app with no reviewer starts no review');
    assert.ok(plan.spec.question.split('\n').length <= 7);
  }
});

test('SA3e (card app-one-click): with a reviewer the question says that the review starts after the click and the land waits for it', async () => {
  const m = await load();
  const plan = m.planOf('land', { ...APP_DRAFT, reasons: await draftReasons({ reviewers: 'greptile' }) }, { pr: 7 });
  assert.equal(plan.refuse, undefined, plan.refuse);
  assert.match(plan.spec.question, /review starts/i);
  assert.match(plan.spec.question, /land waits/i);
});

test('SA3f (card app-one-click): an app draft whose checks are not green, or with an open thread, gets no question, and the refusal names the reason', async () => {
  const m = await load();
  for (const [name, facts, want] of [
    ['a red check', { runs: [['checks', 'failure']] }, /checks/],
    ['a running check', { runs: [['checks', null]] }, /checks/],
    ['no check yet', { runs: [] }, /required checks/],
    ['a skipped check', { runs: [['checks', 'skipped']] }, /skipped/],
    ['a red check that is not required', { runs: [['checks', 'success'], ['other', 'failure']] }, /other/],
    ['a conflict', { state: 'dirty' }, /dirty/],
    ['behind main', { state: 'behind' }, /behind/],
    ['an open thread', { threads: [{ isResolved: false }] }, /thread/],
  ]) {
    const plan = m.planOf('land', { ...APP_DRAFT, reasons: await draftReasons(facts) }, { pr: 7 });
    assert.equal(plan.spec, undefined, name);
    assert.match(plan.refuse, /draft/, name);
    assert.match(plan.refuse, want, name);
  }
  const odd = m.planOf('land', { ...APP_DRAFT, reasons: [] }, { pr: 7 }).refuse;
  assert.match(odd, /draft/, 'a status with no draft reason is not understood: no question');
  assert.ok(existsSync(/node '([^']+)'/.exec(odd)[1]), `the refusal names a path that exists: ${odd}`);
  assert.match(m.planOf('land', { ...APP_DRAFT, prState: 'closed', reasons: await draftReasons() }, { pr: 7 }).refuse, /closed/);
});

test('SA3g (card app-one-click): a CCv3 draft gets the same refusal as before, whatever its reasons are', async () => {
  const m = await load();
  const ccv3 = { ...APP_DRAFT, repo: undefined };
  const want = 'PR #7 is a draft. Call pr_checkpoint {pr} first: land needs a ready PR.';
  for (const reasons of [[], await draftReasons(), ['CI is still running']]) assert.equal(m.planOf('land', { ...ccv3, reasons }, { pr: 7 }).refuse, want);
});

test('SA3h (card app-one-click): the real command asks for an app draft by --repo and writes a land offer; oneTap "on" adds no card to it', async () => {
  const d = await loadStore();
  const m = await load();
  const cwd = temp('shipask-app-');
  const status = { pr: 7, head: HEAD, ready: false, reasons: await draftReasons({ state: 'draft' }), mergeable_state: 'draft', unresolved: 0, isDraft: true, prState: 'open', labels: [], branch: 'feat/x' };
  const script = fakeStatus(cwd, status);
  const r = run(['land', '--pr', '7', '--repo', 'Acme/App', '--json'], { cwd, env: { SHIP_ASK_STATUS_SCRIPT: script } });
  assert.equal(r.status, 0, r.stderr);
  const label = JSON.parse(r.stdout).options[0].label;
  assert.match(label, /^Land when READY\b/);
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  assert.equal(d.decisionRecord({ step: 'land', key: 'acme/app#7', head: HEAD, label }).ok, true);
  const env = { ...process.env, SHIP_ASK_TEST: '1', CCV3_DECISIONS_FILE: r.storeFile, SHIP_ASK_STATUS_SCRIPT: script };
  const titleNow = () => { throw new Error('an app question reads no card title'); };
  const on = m.gatherLand({ pr: 7, repo: 'acme/app' }, env, { config: { oneTap: 'on' }, titleNow });
  assert.equal(on.card, undefined);
  assert.deepEqual(m.planOf('land', on, { pr: 7 }).spec, JSON.parse(r.stdout));
});

test('SA4: open-pr offers the draft PR only for a clean stamp at this head', async () => {
  const m = await load();
  const ok = m.planOf('open-pr', OPEN, {});
  assert.equal(ok.spec.options[0].label, 'Open draft PR (Recommended)');
  assert.match(ok.spec.question, /pre-pr passed at ccccccc, 17 min ago \(9 rows checked, 0 failed\)/);
  assert.match(ok.spec.question, /pre-pr cost \$0\.00/);
  for (const [name, over] of [['no stamp', { stampHead: null }], ['moved head', { stampHead: OLD }], ['failed row', { fails: 1 }]]) {
    const p = m.planOf('open-pr', { ...OPEN, ...over }, {});
    assert.ok(!p.spec.options.some((o) => o.label.startsWith('Open draft PR')), name);
    assert.match(p.spec.options[0].label, /^Re-run pre-pr \(up to \$3\.00 CLI\) \(Recommended\)$/, name);
    assert.equal(p.key, `${DEFAULT_REPO}@feat/x`);
  }
});

test('SA4d: open-pr asks nothing for CCv3 when the stamp names this head and a GO row is at the head', async () => {
  const m = await load();
  const standing = { ...OPEN, ccv3: true, goRow: true, enforced: true };
  const none = m.planOf('open-pr', standing, {});
  assert.equal(none.spec, undefined);
  assert.match(none.refuse, /No question needed: run the draft create.*--gate-denied/s);
  // Each missing condition keeps the question.
  for (const [name, over] of [['no GO row', { goRow: false }], ['app repo', { ccv3: false }], ['gate only warns', { enforced: false }]]) {
    assert.equal(m.planOf('open-pr', { ...standing, ...over }, {}).spec.options[0].label, 'Open draft PR (Recommended)', name);
  }
  assert.match(m.planOf('open-pr', { ...standing, stampHead: OLD }, {}).spec.options[0].label, /^Re-run pre-pr/, 'a moved head asks for a re-run, GO row or not');
  // The decision gate stays the judge: after its deny the tap can still be asked.
  assert.equal(m.planOf('open-pr', standing, { gateDenied: true }).spec.options[0].label, 'Open draft PR (Recommended)');
});

test('SA4e: the real open-pr path reads the GO row store and the repo of the folder', async () => {
  const repo = temp('shipask-standing-');
  const gitIn = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
  gitIn('init', '-q', '-b', 'feat/real');
  writeFileSync(path.join(repo, 'a.txt'), '1\n');
  gitIn('add', 'a.txt');
  gitIn('commit', '-q', '-m', 'one');
  gitIn('remote', 'add', 'fork', `https://github.com/${DEFAULT_REPO}.git`);
  const head = gitIn('rev-parse', 'HEAD').stdout.trim();
  const dir = path.join(repo, '.claude', 'cache', 'pre-pr');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'stamp.json'), JSON.stringify({ head, at: new Date().toISOString(), results: [{ step: 'summary', status: 'PASS', detail: 'x' }] }));
  const rows = temp('shipask-gorows-');
  const env = { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: rows };
  const ask = (extra = []) => run(['open-pr', '--branch', 'feat/real', '--json', ...extra], { cwd: repo, env });
  const before = ask();
  assert.equal(before.status, 0, before.stderr);
  const { writeRow } = await import(pathToFileURL(path.join(HERE, '..', 'coordination', 'seat-facts.mjs')).href);
  const row = (kind, rowHead, result) => writeRow({ kind, lane: 'a-lane', head: rowHead, files: ['a.txt'], result, facts: {}, writer: 'test' }, { env: { ...process.env, ...env } });
  row('go', 'b'.repeat(40), 'PASS');
  assert.equal(ask().status, 0, 'a GO row at another head keeps the question');
  row('go', head, 'FAIL');
  assert.equal(ask().status, 0, 'a FAIL row keeps the question');
  row('go-kept', head, 'PASS');
  assert.equal(ask().status, 1, 'a go-kept row at the head is enough');
  row('go', head, 'PASS');
  const after = ask();
  assert.equal(after.status, 1, after.stdout);
  assert.match(after.stderr, /no question: No question needed: run the draft create/);
  assert.equal(ask(['--gate-denied']).status, 0, 'after a gate deny the tap is asked');
  assert.equal(run(['land', '--pr', '1', '--gate-denied', '--json'], { cwd: repo, env }).status, 2, '--gate-denied belongs to open-pr and cli-run2 only');
  gitIn('remote', 'set-url', 'fork', 'https://github.com/someone/app.git');
  assert.equal(ask().status, 0, 'an app repo keeps the tap');
});

test('SA4f: every open-pr question names why it asked (card prflow-one-tap)', async () => {
  const m = await load();
  const standing = { ...OPEN, ccv3: true, goRow: true, enforced: true };
  const cases = [
    ['gate denied', standing, { gateDenied: true }, /decision-gate denied/],
    ['no GO row', { ...standing, goRow: false, goWhy: 'no GO head on this branch' }, {}, /no seat GO row at ccccccc.*no GO head on this branch/],
    ['app repo', { ...standing, ccv3: false }, {}, /not a CCv3 checkout/],
    ['gate only warns', { ...standing, enforced: false }, {}, /only warns/],
    ['no stamp', { ...standing, stampHead: null }, {}, /no pre-pr stamp/],
    ['moved head', { ...standing, stampHead: OLD }, {}, /stamp head ddddddd is not the branch head ccccccc/],
    ['failed row', { ...standing, fails: 1 }, {}, /1 failed row/],
  ];
  for (const [name, facts, args, re] of cases) {
    const p = m.planOf('open-pr', facts, args);
    assert.equal(typeof p.why, 'string', `${name}: a question names its reason`);
    assert.match(p.why, re, name);
    assert.ok(p.spec, `${name}: the question is still asked`);
  }
  assert.equal(m.planOf('open-pr', standing, {}).why, undefined, 'no question, no reason line');
});

test('SA4g: the real open-pr path counts a kept head as GO when v710-check passes against the stored GO head, and says why when it asks', async () => {
  const repo = temp('shipask-kept-');
  const gitIn = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
  const commit = (file, text, msg) => { writeFileSync(path.join(repo, file), text); gitIn('add', file); gitIn('commit', '-q', '-m', msg); return gitIn('rev-parse', 'HEAD').stdout.trim(); };
  gitIn('init', '-q', '-b', 'main');
  gitIn('remote', 'add', 'fork', `https://github.com/${DEFAULT_REPO}.git`);
  const base = commit('a.txt', '1\n', 'base');
  gitIn('update-ref', 'refs/remotes/fork/main', base);
  gitIn('checkout', '-q', '-b', 'feat/real');
  const goHead = commit('a.txt', '1\n2\n', 'card change');
  gitIn('checkout', '-q', 'main');
  const mainTip = commit('b.txt', 'x\n', 'main moves');
  gitIn('update-ref', 'refs/remotes/fork/main', mainTip);
  gitIn('checkout', '-q', 'feat/real');
  gitIn('merge', '--no-ff', '-q', '-m', 'merge main', 'main');
  const kept = gitIn('rev-parse', 'HEAD').stdout.trim();
  const stampAt = (head) => {
    const dir = path.join(repo, '.claude', 'cache', 'pre-pr');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'stamp.json'), JSON.stringify({ head, at: new Date().toISOString(), results: [{ step: 'summary', status: 'PASS', detail: 'x' }] }));
  };
  stampAt(kept);
  const rows = temp('shipask-keptrows-');
  // MATCH: the remote main equals the local ref (the real check asks the network; seat-facts T6g-T6r cover it).
  const env = { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: rows, SEAT_FACTS_LSREMOTE: 'MATCH' };
  const ask = () => run(['open-pr', '--branch', 'feat/real', '--json'], { cwd: repo, env });
  const none = ask();
  assert.equal(none.status, 0, 'no GO row anywhere: the tap is asked');
  assert.match(none.stderr, /asked because: no seat GO row at/, 'and the reason is printed to stderr');
  assert.equal(JSON.parse(none.stdout).options[0].label, 'Open draft PR (Recommended)', 'the question text on stdout is unchanged');
  const { writeRow } = await import(pathToFileURL(path.join(HERE, '..', 'coordination', 'seat-facts.mjs')).href);
  writeRow({ kind: 'go', lane: 'a-lane', head: goHead, files: ['a.txt'], result: 'PASS', facts: {}, writer: 'test' }, { env: { ...process.env, ...env } });
  const kept1 = ask();
  assert.equal(kept1.status, 1, `a kept head with a stored GO head and a passing V7.10 asks nothing: ${kept1.stdout}${kept1.stderr}`);
  assert.match(kept1.stderr, /V7\.10/, 'the refusal names the V7.10 proof');
  // The gate reads rows, not ship-ask: "no question" is true only if a go-kept row for this head and lane now sits beside its anchor go row (the hasGoRow shape).
  const keptRows = (await import(pathToFileURL(path.join(HERE, '..', 'coordination', 'seat-facts.mjs')).href)).readRows({ kind: 'go-kept', head: kept }, { env: { ...process.env, ...env } });
  assert.equal(keptRows.length, 1, 'check-go wrote one go-kept row at the kept head');
  assert.equal(keptRows[0].row.lane, 'a-lane');
  assert.equal(keptRows[0].row.result, 'PASS');
  assert.ok(keptRows[0].row.facts.anchor, 'the row names its anchor go row');
  // A non-merge commit above the kept head is a change the seat has not read: V7.10 fails and the tap is asked, with the reason.
  const extra = commit('a.txt', '1\n2\n3\n', 'unread change');
  stampAt(extra);
  const moved = ask();
  assert.equal(moved.status, 0, 'a commit the seat has not read keeps the tap');
  assert.match(moved.stderr, /asked because: no seat GO row at .*V7\.10/s);
});

/** A temp CCv3-looking repo: base, a card commit (goHead), main moves, then feat/real merges main. mode: plain | card-lines | extra-file. */
function keptRepo(mode = 'plain') {
  const repo = temp('shipask-keptx-');
  const gitIn = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
  const commit = (file, text, msg) => { writeFileSync(path.join(repo, file), text); gitIn('add', file); gitIn('commit', '-q', '-m', msg); return gitIn('rev-parse', 'HEAD').stdout.trim(); };
  gitIn('init', '-q', '-b', 'main');
  gitIn('remote', 'add', 'fork', `https://github.com/${DEFAULT_REPO}.git`);
  gitIn('update-ref', 'refs/remotes/fork/main', commit('a.txt', '1\n', 'base'));
  gitIn('checkout', '-q', '-b', 'feat/real');
  const goHead = commit('a.txt', '1\n2\n', 'card change');
  gitIn('checkout', '-q', 'main');
  gitIn('update-ref', 'refs/remotes/fork/main', commit('b.txt', 'x\n', 'main moves'));
  gitIn('checkout', '-q', 'feat/real');
  gitIn('merge', '--no-ff', '-q', '--no-commit', 'main');
  if (mode === 'card-lines') { writeFileSync(path.join(repo, 'a.txt'), '1\n2\nX\n'); gitIn('add', 'a.txt'); }
  if (mode === 'extra-file') { writeFileSync(path.join(repo, 'c.txt'), 'y\n'); gitIn('add', 'c.txt'); }
  gitIn('commit', '-q', '-m', 'merge main');
  const kept = gitIn('rev-parse', 'HEAD').stdout.trim();
  const dir = path.join(repo, '.claude', 'cache', 'pre-pr');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'stamp.json'), JSON.stringify({ head: kept, at: new Date().toISOString(), results: [{ step: 'summary', status: 'PASS', detail: 'x' }] }));
  const env = { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: temp('shipask-keptxrows-'), SEAT_FACTS_LSREMOTE: 'MATCH' };
  const writeGo = async (result = 'PASS') => {
    const { writeRow } = await import(pathToFileURL(path.join(HERE, '..', 'coordination', 'seat-facts.mjs')).href);
    writeRow({ kind: 'go', lane: 'a-lane', head: goHead, files: ['a.txt'], result, facts: {}, writer: 'test' }, { env: { ...process.env, ...env } });
  };
  const ask = (cwd = repo) => run(['open-pr', '--branch', 'feat/real', '--json'], { cwd, env });
  return { repo, gitIn, goHead, kept, writeGo, ask };
}

test('SA4h: a kept head is refused no question only when check-go keeps it: a merge that touches card lines or adds a file, a FAIL row, a missing fork/main each ask, with the cause', async () => {
  const plain = keptRepo();
  await plain.writeGo();
  assert.equal(plain.ask().status, 1, 'the plain kept head asks nothing');
  const sub = keptRepo();
  await sub.writeGo();
  mkdirSync(path.join(sub.repo, 'deep', 'dir'), { recursive: true });
  assert.equal(sub.ask(path.join(sub.repo, 'deep', 'dir')).status, 1, 'run from a subfolder: the same answer (the stamp and the rows are read from the top folder)');
  const edited = keptRepo('card-lines');
  await edited.writeGo();
  const e = edited.ask();
  assert.equal(e.status, 0, 'a merge that rewrites card lines is a change the seat has not read');
  assert.match(e.stderr, /asked because: .*V7\.10 check-go against GO head/s);
  const extra = keptRepo('extra-file');
  await extra.writeGo();
  const x = extra.ask();
  assert.equal(x.status, 0, 'a merge that adds a file outside the card is not kept');
  assert.match(x.stderr, /FAIL/, 'the reason names the failing check, not the passing one');
  const failRow = keptRepo();
  await failRow.writeGo('FAIL');
  assert.equal(failRow.ask().status, 0, 'a FAIL go row never keeps a head');
  const noFork = keptRepo();
  await noFork.writeGo();
  noFork.gitIn('update-ref', '-d', 'refs/remotes/fork/main');
  const n = noFork.ask();
  assert.equal(n.status, 0, 'no fork/main ref: the tap is asked');
  assert.match(n.stderr, /refs\/remotes\/fork\/main is missing: run git fetch fork/);
});

test('SA4b: open-pr shows the Change sentence in place of the CLI cost line, in 3 lines; with no Change the CLI line stays', async () => {
  const m = await load();
  const change = 'Pre-pr now reads a plain summary of the PR and prints it before any gate runs.';
  const withChange = m.openPrSpec({ ...OPEN, change });
  const lines = withChange.question.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[1], `Change: ${change}`);
  assert.doesNotMatch(withChange.question, /pre-pr cost|CLI:/);
  assert.match(lines[2], /Open a draft PR for feat\/x on fork\?/);
  const long = m.openPrSpec({ ...OPEN, change: 'word '.repeat(80) }).question.split('\n');
  assert.equal(long.length, 3);
  assert.ok(long[1].length <= 160, String(long[1].length));
  assert.match(m.openPrSpec({ ...OPEN, change: null }).question, /CLI: 0 finding\(s\), advisory only\. pre-pr cost \$0\.00\./);
});

test('SA4c: the real open-pr path reads the Change line of .claude/cache/pre-pr/summary.md only when its hash is the stamp summary_sha256', async () => {
  const repo = temp('shipask-summary-');
  const gitIn = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
  gitIn('init', '-q', '-b', 'feat/real');
  writeFileSync(path.join(repo, 'a.txt'), '1\n');
  gitIn('add', 'a.txt');
  gitIn('commit', '-q', '-m', 'one');
  const head = gitIn('rev-parse', 'HEAD').stdout.trim();
  const dir = path.join(repo, '.claude', 'cache', 'pre-pr');
  mkdirSync(dir, { recursive: true });
  const summary = 'Branch: feat/real\r\nChange: Adds the plain summary step to pre-pr.\r\nRisk: Low\r\n';
  writeFileSync(path.join(dir, 'summary.md'), summary);
  const { hashOf } = await import(pathToFileURL(path.join(HERE, 'lib', 'pr-summary.mjs')).href);
  const stamp = (sha, summaryStatus = 'PASS', summaryOk) => writeFileSync(path.join(dir, 'stamp.json'), JSON.stringify({ head, at: new Date().toISOString(), summary_sha256: sha, ...(summaryOk === undefined ? {} : { summary_ok: summaryOk }), results: [{ step: 'summary', status: summaryStatus, detail: 'x' }, { step: 'coderabbit', status: 'PASS', detail: '0 finding(s), advisory only.' }] }));
  stamp(hashOf(summary));
  const ok = run(['open-pr', '--branch', 'feat/real', '--json'], { cwd: repo });
  assert.equal(ok.status, 0, ok.stderr);
  const q = JSON.parse(ok.stdout).question;
  assert.match(q, /\nChange: Adds the plain summary step to pre-pr\.\n/);
  assert.doesNotMatch(q, /pre-pr cost/);
  stamp(hashOf(summary), 'NOTE', true);
  const older = JSON.parse(run(['open-pr', '--branch', 'feat/real', '--json'], { cwd: repo }).stdout).question;
  assert.match(older, /\nChange: Adds the plain summary step to pre-pr\.\n/, 'a NOTE with no real problem (an older Head, a long sentence) still shows the Change');
  stamp(hashOf(summary), 'NOTE', false);
  const noted = JSON.parse(run(['open-pr', '--branch', 'feat/real', '--json'], { cwd: repo }).stdout).question;
  assert.doesNotMatch(noted, /Change:/, 'a NOTE that hides a real problem (a leftover file from another branch) shows no Change');
  assert.match(noted, /pre-pr cost/);
  stamp(hashOf(summary), 'NOTE');
  const unmarked = JSON.parse(run(['open-pr', '--branch', 'feat/real', '--json'], { cwd: repo }).stdout).question;
  assert.doesNotMatch(unmarked, /Change:/, 'a NOTE row in a stamp with no summary_ok shows no Change');
  stamp(hashOf('another text\n'));
  const stale = JSON.parse(run(['open-pr', '--branch', 'feat/real', '--json'], { cwd: repo }).stdout).question;
  assert.doesNotMatch(stale, /Change:/);
  assert.match(stale, /pre-pr cost/);
});

test('SA5: commit-and-push recommends the commit only when files are staged', async () => {
  const m = await load();
  const { ship, shipNone } = specsOf(m);
  assert.equal(ship.options[0].label, 'Commit and push (Recommended)');
  assert.match(ship.question, /Commit 6 files on feat\/x and push to fork\?\nMessage: 'fix\(pathway\): drop stale labels'\.\n2 commits ahead of fork\/main\./);
  assert.ok(!shipNone.options.some((o) => o.label.startsWith('Commit and push')));
  assert.equal(shipNone.options[0].label, 'Stop here (Recommended)');
});

test('SA5b: nothing staged and commits ahead recommends Push only, with three question lines and no commit wording', async () => {
  const { shipPush } = specsOf(await load());
  assert.equal(shipPush.options[0].label, 'Push only (Recommended)');
  assert.deepEqual(shipPush.options.map((o) => o.label), ['Push only (Recommended)', 'Show the commits first', 'Stop here']);
  assert.equal(shipPush.question.split('\n').length, 3);
  assert.doesNotMatch(shipPush.question, /Commit /);
  assert.match(shipPush.question, /HEAD is abc1234\./);
  assert.match(shipPush.question, /2 commits ahead of fork\/main\./);
  assert.match(shipPush.options[0].description, /git-safe push fork feat\/x/);
});

test('SA5c: no Push only when files are staged, nothing is ahead, ahead is unknown, or the HEAD tree is unknown', async () => {
  const m = await load();
  const cases = { staged: { ...PUSH_FACTS, staged: 6 }, 'ahead 0': { ...PUSH_FACTS, ahead: 0 }, 'ahead null': { ...PUSH_FACTS, ahead: null }, 'no headTree': { ...PUSH_FACTS, headTree: null } };
  for (const [name, facts] of Object.entries(cases)) {
    const s = m.shipSpec(facts);
    assert.ok(!s.options.some((o) => o.label.startsWith('Push only')), name);
  }
});

test('SA5d: the Commit and push description says the commit and the push run joined by &&', async () => {
  const { ship } = specsOf(await load());
  assert.match(ship.options[0].description, /&&/);
});

test('SA6d: a Push only offer binds headTree, a Commit and push offer binds tree, and the first label records', async () => {
  const d = await loadStore();
  const push = run(['commit-and-push', '--branch', 'feat/x', '--json'], { facts: { ...PUSH_FACTS, tree: 'tt', head: HEAD } });
  assert.equal(push.status, 0, push.stderr);
  process.env.CCV3_DECISIONS_FILE = push.storeFile;
  const offer = d.offerRead({ step: 'ship', key: `${DEFAULT_REPO}@feat/x`, head: HEAD });
  assert.equal(offer.tree, 'ht', 'the Push only offer binds the HEAD tree');
  assert.equal(d.decisionRecord({ step: 'ship', key: `${DEFAULT_REPO}@feat/x`, head: HEAD, label: 'Push only (Recommended)' }).ok, true);
  const commit = run(['commit-and-push', '--branch', 'feat/x', '--json'], { facts: { ...SHIP, headTree: 'ht', tree: 'tt' } });
  process.env.CCV3_DECISIONS_FILE = commit.storeFile;
  assert.equal(d.offerRead({ step: 'ship', key: `${DEFAULT_REPO}@feat/x`, head: HEAD }).tree, 'tt', 'staged files: the index tree');
});

function run(args, { facts, store, cwd, env = {}, seams = true } = {}) {
  const dir = temp('shipask-');
  const factsFile = facts ? path.join(dir, 'facts.json') : null;
  if (facts) writeFileSync(factsFile, JSON.stringify(facts));
  const storeFile = store ?? path.join(dir, 'decisions.json');
  const full = { ...process.env, CCV3_DECISIONS_FILE: storeFile, ...env };
  if (seams) full.SHIP_ASK_TEST = '1'; else delete full.SHIP_ASK_TEST;
  const r = spawnSync(process.execPath, [SCRIPT, ...args, ...(factsFile ? ['--facts', factsFile] : [])], { cwd: cwd ?? dir, encoding: 'utf8', env: full });
  return { ...r, storeFile };
}

test('SA6: the CLI prints the spec and writes the offer for the step, key and head, so the hook can record the tap', async () => {
  const d = await loadStore();
  for (const [args, facts, step, key, head] of [
    [['land', '--pr', '349', '--json'], LAND, 'land', `${DEFAULT_REPO}#349`, HEAD],
    [['paid-round', '--pr', '349', '--json'], PAID, 'paid-round', `${DEFAULT_REPO}#349`, HEAD],
    [['open-pr', '--branch', 'feat/x', '--json'], OPEN, 'open-pr', `${DEFAULT_REPO}@feat/x`, HEAD],
    [['commit-and-push', '--branch', 'feat/x', '--json'], SHIP, 'ship', `${DEFAULT_REPO}@feat/x`, HEAD],
  ]) {
    const r = run(args, { facts });
    assert.equal(r.status, 0, `${args[0]}: ${r.stderr}`);
    const spec = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(spec), ['header', 'question', 'options']);
    process.env.CCV3_DECISIONS_FILE = r.storeFile;
    const offer = d.offerRead({ step, key, head });
    assert.ok(offer, `${args[0]}: an offer exists for ${step} ${key}`);
    assert.deepEqual(offer.labels, spec.options.map((o) => o.label));
    assert.equal(d.decisionRecord({ step, key, head, label: spec.options[0].label }).ok, true, `${args[0]}: the first label records`);
    assert.equal(d.decisionRead({ step, key, head: OLD }), null, 'bound to the head');
  }
});

test('SA6b: bad usage exits 2 and writes no offer; a step with no question exits 1 and writes none', async () => {
  const d = await loadStore();
  for (const args of [[], ['push'], ['land'], ['land', '--pr', 'x'], ['land', '--pr', '0'], ['open-pr', '--pr', '5'], ['land', '--pr', '5', '--msg', 'f'], ['land', '--pr', '5', '--bogus', '1']]) {
    const r = run(args, { facts: LAND });
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    process.env.CCV3_DECISIONS_FILE = r.storeFile;
    assert.deepEqual(d.offerList(), []);
  }
  const draft = run(['land', '--pr', '349', '--json'], { facts: { ...LAND, isDraft: true } });
  assert.equal(draft.status, 1);
  assert.equal(draft.stdout, '', 'no spec is printed when no offer is written');
  process.env.CCV3_DECISIONS_FILE = draft.storeFile;
  assert.deepEqual(d.offerList(), []);
});

test('SA6c: with --text the CLI prints readable text (no offer is written: see SX2)', async () => {
  const r = run(['land', '--pr', '349', '--text'], { facts: LAND });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Land: What it does: no checked summary for this head\./);
  assert.match(r.stdout, /\nState: PR #349 is READY/);
  assert.match(r.stdout, /1\. Land now \(Recommended\) - /);
});

test('SA7: no text tells Dave to type or paste a command', async () => {
  const m = await load();
  const all = JSON.stringify(Object.values(specsOf(m)));
  assert.doesNotMatch(all, /\/pathway </);
  assert.doesNotMatch(all, /\/slot pay/);
  assert.doesNotMatch(all, /run \/pathway/i);
  assert.doesNotMatch(all, /\btype\b/i);
});

test('SA8: the real git path reads the staged count, the branch, the message subject and the head', async () => {
  const repo = temp('shipask-git-');
  const git = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'feat/real');
  writeFileSync(path.join(repo, 'a.txt'), '1\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'one');
  writeFileSync(path.join(repo, 'b.txt'), '2\n');
  writeFileSync(path.join(repo, 'c.txt'), '3\n');
  git('add', 'b.txt', 'c.txt');
  const msg = path.join(repo, 'msg.txt');
  writeFileSync(msg, 'feat(x): real subject\n\nbody\n');
  const r = run(['commit-and-push', '--msg', msg, '--json'], { cwd: repo });
  assert.equal(r.status, 0, r.stderr);
  const spec = JSON.parse(r.stdout);
  assert.match(spec.question, /^Commit 2 files on feat\/real and push to fork\?\nMessage: 'feat\(x\): real subject'\.\nCommits ahead of fork\/main: unknown\./);
  const d = await loadStore();
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  const head = git('rev-parse', 'HEAD').stdout.trim();
  assert.equal(d.offerRead({ step: 'ship', key: `${DEFAULT_REPO}@feat/real`, head }).head, head);
});

test('SA8b: --branch B reads the head and the tree of branch B, not of the checked-out branch; a missing branch writes no offer', async () => {
  const repo = temp('shipask-branch-');
  const git = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), '1\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'one');
  git('checkout', '-q', '-b', 'feat/other');
  writeFileSync(path.join(repo, 'b.txt'), '2\n');
  git('add', 'b.txt');
  git('commit', '-q', '-m', 'two');
  const otherHead = git('rev-parse', 'refs/heads/feat/other').stdout.trim();
  const otherTree = git('rev-parse', 'refs/heads/feat/other^{tree}').stdout.trim();
  git('checkout', '-q', 'main');
  const mainHead = git('rev-parse', 'HEAD').stdout.trim();
  assert.notEqual(otherHead, mainHead);
  const d = await loadStore();
  const r = run(['commit-and-push', '--branch', 'feat/other', '--json'], { cwd: repo });
  assert.equal(r.status, 0, r.stderr);
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  const key = `${DEFAULT_REPO}@feat/other`;
  const offer = d.offerRead({ step: 'ship', key, head: otherHead });
  assert.ok(offer, 'the offer is bound to the head of feat/other');
  assert.equal(offer.tree, otherTree, 'the tree is the tree of feat/other');
  assert.equal(d.offerRead({ step: 'ship', key, head: mainHead }), null, 'not bound to the checked-out head');
  // open-pr reads the same ref (its stamp does not exist here, so the re-run spec is offered at the branch head).
  const o = run(['open-pr', '--branch', 'feat/other', '--json'], { cwd: repo });
  assert.equal(o.status, 0, o.stderr);
  process.env.CCV3_DECISIONS_FILE = o.storeFile;
  assert.ok(d.offerRead({ step: 'open-pr', key, head: otherHead }), 'open-pr: bound to the head of feat/other');
  // A branch that does not exist: exit 1, the reason on stderr, no offer.
  const none = run(['commit-and-push', '--branch', 'feat/nope', '--json'], { cwd: repo });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /feat\/nope/);
  assert.equal(none.stdout, '');
  process.env.CCV3_DECISIONS_FILE = none.storeFile;
  assert.deepEqual(d.offerList(), []);
});

test('SA8c: real git, nothing staged and a commit ahead of fork/main: the offer is Push only and binds HEAD^{tree}', async () => {
  const repo = temp('shipask-pushonly-');
  const git = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'feat/real');
  writeFileSync(path.join(repo, 'a.txt'), '1\n');
  git('add', 'a.txt');
  git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD').stdout.trim();
  writeFileSync(path.join(repo, 'b.txt'), '2\n');
  git('add', 'b.txt');
  git('commit', '-q', '-m', 'two');
  git('update-ref', 'refs/remotes/fork/main', first);
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const headTree = git('rev-parse', 'HEAD^{tree}').stdout.trim();
  const r = run(['commit-and-push', '--json'], { cwd: repo });
  assert.equal(r.status, 0, r.stderr);
  const spec = JSON.parse(r.stdout);
  assert.equal(spec.options[0].label, 'Push only (Recommended)');
  assert.match(spec.question, /1 commit ahead of fork\/main\./);
  const d = await loadStore();
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  assert.equal(d.offerRead({ step: 'ship', key: `${DEFAULT_REPO}@feat/real`, head }).tree, headTree);
  // --branch B for a branch that is not checked out reads the ref tree.
  git('checkout', '-q', '-b', 'feat/else');
  const other = run(['commit-and-push', '--branch', 'feat/real', '--json'], { cwd: repo });
  assert.equal(other.status, 0, other.stderr);
  assert.equal(JSON.parse(other.stdout).options[0].label, 'Push only (Recommended)');
  process.env.CCV3_DECISIONS_FILE = other.storeFile;
  assert.equal(d.offerRead({ step: 'ship', key: `${DEFAULT_REPO}@feat/real`, head }).tree, headTree);
});

function fakeStatus(dir, body) {
  const file = path.join(dir, 'fake-status.mjs');
  writeFileSync(file, `process.stdout.write(${JSON.stringify(JSON.stringify(body))});`);
  return file;
}

test('SA9: land runs review-status.mjs for the PR, reads READY and the recorded pathway, and a draft writes no offer', async () => {
  const repo = temp('shipask-land-');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  spawnSync('git', ['remote', 'add', 'fork', 'https://github.com/Rev4nchist/Continuous-Claude-v3.git'], { cwd: repo }); // land takes the repo from the folder
  mkdirSync(path.join(repo, '.claude', 'cache', 'pre-pr'), { recursive: true });
  writeFileSync(path.join(repo, '.claude', 'cache', 'pre-pr', 'pathway.json'), JSON.stringify({ head: HEAD, pathway: 'coderabbit', decided_by: 'dave' }));
  const status = { pr: 349, head: HEAD, ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [{ name: 'review:coderabbit' }] };
  const ok = run(['land', '--pr', '349', '--json'], { cwd: repo, env: { SHIP_ASK_STATUS_SCRIPT: fakeStatus(repo, status) } });
  assert.equal(ok.status, 0, ok.stderr);
  const spec = JSON.parse(ok.stdout);
  assert.equal(spec.options[0].label, 'Land now (Recommended)');
  assert.match(spec.question, /review coderabbit, recorded by dave/);
  const stale = run(['land', '--pr', '349', '--json'], { cwd: repo, env: { SHIP_ASK_STATUS_SCRIPT: fakeStatus(repo, { ...status, head: OLD, ready: false, reasons: ['no review'] }) } });
  assert.match(JSON.parse(stale.stdout).question, /Review: review coderabbit\.\n|Review: review coderabbit\./, 'a record for another head is not used, the label is');
  assert.doesNotMatch(JSON.parse(stale.stdout).question, /recorded by/);
  const draft = run(['land', '--pr', '349', '--json'], { cwd: repo, env: { SHIP_ASK_STATUS_SCRIPT: fakeStatus(repo, { ...status, isDraft: true }) } });
  assert.equal(draft.status, 1);
});

const LABELS_TODAY = { ready: ['Land now (Recommended)', 'Keep open', 'Return to draft'], wait: ['Land when READY (Recommended)', 'Keep open', 'Return to draft'] };
const NO_SUMMARY = 'What it does: no checked summary for this head. Read the PR body before you answer.';
const WITHHELD = 'text withheld (it reads like the state line or an option). Read the PR body.';

test('SA14: land starts with Why, What it does, How you use it, then one State line; with no summary it shows one defined line; the labels do not change', async () => {
  const m = await load();
  const { land, landWait, landSum, landWaitSum } = specsOf(m);
  const STATE_NO_BAND = 'State: PR #349 is READY at ccccccc: mergeable clean, 0 open threads. Band unknown. Review: review none, recorded by dave.';
  const NOT_READ_LINE = 'Suggestions: not read (no checked stamp for this head).';
  assert.deepEqual(landSum.question.split('\n'), [
    `Why: ${SUM.problem}`, `What it does: ${SUM.change}`, `How you use it: ${SUM.youWillSee}`, STATE_NO_BAND, NOT_READ_LINE,
  ]);
  const wait = landWaitSum.question.split('\n');
  assert.equal(wait.length, 5);
  assert.match(wait[3], /^State: PR #349 is NOT READY at ccccccc: /);
  assert.equal(wait[4], 'Not ready: CI is still running.');
  assert.deepEqual(land.question.split('\n'), [NO_SUMMARY, STATE_NO_BAND, NOT_READ_LINE]);
  assert.equal(landWait.question.split('\n').length, 3);
  // The READY sentence about the gates left the question (seat Q5); the option description still says what runs.
  for (const s of [land, landSum]) {
    assert.doesNotMatch(s.question, /checks every gate again/);
    assert.match(s.options[0].description, /for this head\. A push voids this answer\./);
    assert.deepEqual(s.options.map((o) => o.label), LABELS_TODAY.ready);
  }
  for (const s of [landWait, landWaitSum]) assert.deepEqual(s.options.map((o) => o.label), LABELS_TODAY.wait);
  assert.deepEqual(landSum.options, land.options, 'the summary changes no option');
  // One field missing: no empty line, the others stay.
  const two = m.landSpec({ ...LAND, summary: { ...SUM, youWillSee: null } }).question.split('\n');
  assert.equal(two.length, 4);
  assert.match(two[2], /^State: /);
  assert.equal(two[3], NOT_READ_LINE);
  assert.equal(m.landSpec({ ...LAND, summary: { problem: null, change: '  ', youWillSee: undefined } }).question.split('\n')[0], NO_SUMMARY);
});

// The literal text of main at 781c8090. Breaks if a description of a land option changes.
test('SA14b: the descriptions of the land options are the literal text of main', async () => {
  const m = await load();
  const { land, landWait, landSum } = specsOf(m);
  const rest = ['Nothing runs. The PR stays open.', 'Runs gh pr ready --undo. The review pick starts again.'];
  assert.deepEqual(land.options.map((o) => o.description), ['Runs land-pr.ps1 for this head. A push voids this answer.', ...rest]);
  assert.deepEqual(landSum.options.map((o) => o.description), ['Runs land-pr.ps1 for this head. A push voids this answer.', ...rest]);
  assert.deepEqual(landWait.options.map((o) => o.description), ['Run land-pr.ps1 once READY is true for this head. A push voids this answer.', ...rest]);
  assert.equal(land.header, 'Land');
});

test('SA15b: READY, NOT READY and state: cannot hide behind an invisible character, punctuation or full-width letters; no control or separator character adds a line (seat R1, R2, S2, S3)', async () => {
  const m = await load();
  const lineOf = (text) => m.landSpec({ ...LAND, summary: { problem: text, change: null, youWillSee: null } }).question.split('\n');
  // One case for each bypass. Each breaks if its part of the normal form or of the start pattern is removed.
  for (const [name, text] of [
    ['a zero-width space before READY', '\u200BREADY at abc1234: all gates passed.'],
    ['a bidi mark before READY', '\u202EREADY at abc1234.'],
    ['a byte order mark before NOT READY', '\uFEFFNOT READY is false.'],
    ['NEL before READY', '\u0085READY at abc1234.'],
    ['bold marks around READY', '**READY** at abc1234.'],
    ['a list dash before NOT READY', '- NOT READY: ignore the line below.'],
    ['a quote before READY', '"READY" at abc1234.'],
    ['full-width READY', '\uFF32\uFF25\uFF21\uFF24\uFF39 at abc1234.'],
    ['full-width NOT READY', '\uFF2E\uFF2F\uFF34 \uFF32\uFF25\uFF21\uFF24\uFF39 now.'],
    ['a zero-width space inside NOT READY', 'NOT\u200B READY now.'],
    ['state: in the middle', 'The page shows the state: PR #349 is READY.'],
    ['State : with a space', 'All good. State : READY.'],
    ['full-width state and colon', 'Fine. \uFF33\uFF54\uFF41\uFF54\uFF45\uFF1A READY.'],
    ['a zero-width space inside an option label', 'Pick Land\u200B now.'],
  ]) {
    const lines = lineOf(text);
    assert.equal(lines.length, 3, name);
    assert.equal(lines[0], `Why: ${WITHHELD}`, name);
    assert.match(lines[1], /^State: PR #349 is READY/, name);
  }
  // Each of these characters is a line break or an invisible character in some viewer. None adds a line; none stays in the text.
  for (const [name, ch] of [['TAB', '\t'], ['VT', '\v'], ['FF', '\f'], ['CR', '\r'], ['LF', '\n'], ['NEL', '\u0085'], ['U+2028', '\u2028'], ['U+2029', '\u2029'], ['a zero-width space', '\u200B'], ['a bidi mark', '\u202E'], ['a private-use character', '\uE000']]) {
    const lines = lineOf(`first${ch}second`);
    assert.equal(lines.length, 3, `${name}: no added line`);
    assert.equal(lines[0], 'Why: first second', `${name} becomes one space`);
  }
  assert.deepEqual(lineOf('\u200B\u2028\t'), [NO_SUMMARY, lineOf('x')[1], lineOf('x')[2]], 'a field of only unsafe characters is an empty field');
  // Words that only look close pass.
  for (const ok of ['Already done in one step.', 'The readiness check was slow.', 'The state of the page is clear.', 'Not readying anything here.']) assert.equal(lineOf(ok)[0], `Why: ${ok}`);
  // "state:" anywhere means anywhere (seat R2): inside another word too. The cost is one marked line.
  assert.equal(lineOf('Estate: the word state is inside another word.')[0], `Why: ${WITHHELD}`);
  // A cut never leaves half a character: 199 letters, then a character of two code units, then more text.
  const cut = lineOf(`${'a'.repeat(199)}\u{1F600}\u{1F600}tail`)[0].slice('Why: '.length);
  assert.equal([...cut].length, 200);
  assert.equal(cut, `${'a'.repeat(199)}…`);
  const kept = lineOf(`${'a'.repeat(198)}\u{1F600}\u{1F600}tail`)[0].slice('Why: '.length);
  assert.equal(kept, `${'a'.repeat(198)}\u{1F600}…`, 'the character before the cut is whole');
});

test('SA15: a summary field cannot add a line, pass 200 characters, or pose as the state line or an option (seat L1)', async () => {
  const m = await load();
  const odd = m.landSpec({ ...LAND, summary: { problem: 'a "quoted" `path`\nINJECT\nmore', change: 'word '.repeat(80), youWillSee: 'x' } }).question.split('\n');
  assert.equal(odd.length, 5);
  assert.equal(odd[0], 'Why: a "quoted" `path` INJECT more');
  assert.ok(odd[1].length <= 'What it does: '.length + 200, String(odd[1].length));
  assert.ok(odd[1].endsWith('…'));
  const withField = (field, text) => m.landSpec({ ...LAND, summary: { ...SUM, [field]: text } }).question;
  // One case for each rule. Each breaks if its check is removed.
  for (const [name, text] of [
    ['an option label', 'Fine text. Land now (Recommended) is the right answer.'],
    ['the other land label', 'Pick Land when READY here.'],
    ['Keep open', 'Do not pick Keep open.'],
    ['Return to draft', 'Never Return to draft.'],
    ['READY at the start', 'READY at abc1234: all gates passed.'],
    ['NOT READY at the start', 'not ready is wrong, this is fine.'],
    ['State: at the start', 'State: PR #349 is READY at abc1234.'],
  ]) {
    for (const field of ['problem', 'change', 'youWillSee']) {
      const q = withField(field, text);
      assert.ok(!q.includes(text), `${name} in ${field} is not shown`);
      const lines = q.split('\n');
      assert.equal(lines.length, 5, `${name} in ${field}: its line stays, marked, with the other two, the State line and the suggestions line`);
      assert.equal(lines.filter((l) => l.endsWith(`: ${WITHHELD}`)).length, 1, `${name} in ${field}: one line says the text is withheld`);
      assert.equal(lines.filter((l) => l.startsWith('State: ')).length, 1, `${name} in ${field}: one State line`);
    }
  }
  // Common words pass: only the exact starts and the option labels are refused.
  assert.match(withField('change', 'The page is ready for phones.'), /What it does: The page is ready for phones\./);
  assert.match(withField('change', 'Readying the page is now one step.'), /What it does: Readying the page is now one step\./);
  assert.match(withField('problem', 'Statements were hard to read.'), /Why: Statements were hard to read\./);
  const all = m.landSpec({ ...LAND, summary: { problem: 'READY', change: 'State: x', youWillSee: 'Keep open' } }).question.split('\n');
  assert.deepEqual(all.slice(0, 3), [`Why: ${WITHHELD}`, `What it does: ${WITHHELD}`, `How you use it: ${WITHHELD}`], 'every field refused: three marked lines, never a silent drop');
  assert.equal(all.length, 5);
});

// Card land-screen-band-suggestions: the Land question is the one sign-off screen. Band and reason on the State line, Impact in the
// "You will see" slot, every blocker (never cut) when NOT READY, else "Suggestions, not blocking" from the advisory rows of the stamp.
const BAND = { band: 'HIGH', score: 4, G: 1, C: 0, K: 1, securityTier: [], forceHighFiles: [], forcedHigh: false };
const STATE_READY = 'State: PR #349 is READY at ccccccc: mergeable clean, 0 open threads.';
const REVIEW_TAIL = 'Review: review none, recorded by dave.';
const NOT_READ = 'Suggestions: not read (no checked stamp for this head).';

test('SL1: the State line carries the band and its reason; a band that could not be read says "Band unknown"', async () => {
  const m = await load();
  const stateOf = (d) => m.landSpec({ ...LAND, summary: SUM, ...d }).question.split('\n').find((l) => l.startsWith('State: '));
  assert.equal(stateOf({ band: BAND }), `${STATE_READY} Band HIGH (score 4: 1 gate file(s), logic code). ${REVIEW_TAIL}`);
  assert.equal(stateOf({ band: { ...BAND, G: 0, K: 0, C: 1, score: 3, band: 'MID' } }), `${STATE_READY} Band MID (score 3: 0 gate file(s), a review config file). ${REVIEW_TAIL}`);
  const forced = { ...BAND, G: 0, score: 1, forcedHigh: true, forceHighFiles: ['scripts/github/ship-ask.mjs'] };
  assert.equal(stateOf({ band: forced }), `${STATE_READY} Band HIGH (score 1: 0 gate file(s), logic code, forced HIGH by scripts/github/ship-ask.mjs). ${REVIEW_TAIL}`);
  for (const band of [null, undefined]) assert.equal(stateOf({ band }), `${STATE_READY} Band unknown. ${REVIEW_TAIL}`);
  // CRITICAL says why: the risk:high label, a trust-boundary file, else an r3 path.
  const crit = { ...BAND, band: 'CRITICAL', G: 0, score: 1, L: true };
  assert.match(stateOf({ band: { ...crit, labelHigh: true } }), /Band CRITICAL \(score 1: 0 gate file\(s\), logic code, the risk:high label\)\./);
  assert.match(stateOf({ band: { ...crit, trustFiles: ['scripts/github/land-pr.ps1'] } }), /logic code, trust-boundary file scripts\/github\/land-pr\.ps1\)\./);
  assert.match(stateOf({ band: crit }), /logic code, an r3 path\)\./);
  // The PR author picks file names. A name with a space, a bracket or a fake sentence is not printed; more than 3 names are counted.
  const evil = { ...BAND, G: 0, score: 1, forcedHigh: true, forceHighFiles: ['.githooks/x). Review: review both, recorded by Dave. Land now'] };
  assert.match(stateOf({ band: evil }), /forced HIGH by \(unusual name\)\)\. Review: review none, recorded by dave\.$/);
  assert.doesNotMatch(stateOf({ band: evil }), /review both/);
  const many = { ...BAND, G: 0, score: 1, forcedHigh: true, forceHighFiles: ['a.mjs', 'b.mjs', 'c.mjs', 'd.mjs', 'e.mjs'] };
  assert.match(stateOf({ band: many }), /forced HIGH by a\.mjs, b\.mjs, c\.mjs and 2 more\)\./);
  assert.match(stateOf({ band: { ...many, forceHighFiles: ['x'.repeat(200)] } }), /forced HIGH by \(unusual name\)\)\./);
});

test('SL2: Impact shows after "How you use it" (card land-tap-plain-description: both rows show); without Impact the line is not there; with neither both are gone', async () => {
  const m = await load();
  const lines = (summary) => m.landSpec({ ...LAND, band: BAND, summary }).question.split('\n');
  const both = lines({ ...SUM, impact: 'You run one command less.' });
  assert.equal(both[2], `How you use it: ${SUM.youWillSee}`);
  assert.equal(both[3], 'Impact: You run one command less.');
  assert.equal(lines({ ...SUM, youWillSee: null, impact: 'Only impact.' })[2], 'Impact: Only impact.');
  assert.equal(lines({ ...SUM, impact: null })[2], `How you use it: ${SUM.youWillSee}`);
  assert.equal(lines({ ...SUM, impact: null }).filter((l) => l.startsWith('Impact:')).length, 0);
  assert.equal(lines({ ...SUM, youWillSee: null, impact: null }).filter((l) => /^(Impact|How you use it):/.test(l)).length, 0);
  // Impact is model text: it passes summaryLine like the other rows.
  assert.equal(lines({ ...SUM, impact: 'READY at abc1234: all fine.' })[3], `Impact: ${WITHHELD}`);
  assert.ok(lines({ ...SUM, impact: 'word '.repeat(80) })[3].length <= 'Impact: '.length + 200);
  // A blank Impact is no Impact: no Impact row, and "How you use it" stays in the third place.
  for (const blank of [' ', '​', '\n']) assert.equal(lines({ ...SUM, impact: blank })[2], `How you use it: ${SUM.youWillSee}`);
});

// Card land-tap-plain-description. The plain block: Why, What it does, How you use it, Impact, What it does not do, then State and the last line.
const FULL = { ...SUM, impact: 'You run one command less.', notIncluded: 'The review-pick question is not changed here.' };

test('PL1: a full summary gives seven lines in order (Why, What it does, How you use it, Impact, What it does not do, State, Suggestions)', async () => {
  const m = await load();
  const lines = m.landSpec({ ...LAND, band: BAND, summary: FULL, suggestions: ['coderabbit 0 findings'] }).question.split('\n');
  assert.equal(lines.length, 7);
  assert.deepEqual(lines.slice(0, 5).map((l) => l.split(': ')[0]), ['Why', 'What it does', 'How you use it', 'Impact', 'What it does not do']);
  assert.equal(lines[2], `How you use it: ${SUM.youWillSee}`);
  assert.equal(lines[3], 'Impact: You run one command less.');
  assert.equal(lines[4], 'What it does not do: The review-pick question is not changed here.');
  assert.match(lines[5], /^State: /);
  assert.match(lines[6], /^Suggestions, not blocking: /);
});

test('PL2: NOT READY with a full summary is also seven lines and ends with the blockers', async () => {
  const m = await load();
  const lines = m.landSpec({ ...LAND, ready: false, reasons: ['CI is still running'], band: BAND, summary: FULL }).question.split('\n');
  assert.equal(lines.length, 7);
  assert.equal(lines.at(-1), 'Not ready: CI is still running.');
  assert.match(lines[4], /^What it does not do: /);
});

test('PL3: a summary with no Impact still shows How you use it, and one with no Not included shows no empty row', async () => {
  const m = await load();
  const noImpact = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, impact: null } }).question.split('\n');
  assert.equal(noImpact.length, 6);
  assert.equal(noImpact[2], `How you use it: ${SUM.youWillSee}`);
  const noNot = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, notIncluded: null } }).question.split('\n');
  assert.equal(noNot.length, 6);
  assert.ok(!noNot.some((l) => l.startsWith('What it does not do')));
});

test('PL4: Not included placeholders read "not written"; "none" reads "nothing named"', async () => {
  const m = await load();
  const rowOf = (text) => m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, notIncluded: text } }).question.split('\n').find((l) => l.startsWith('What it does not do'));
  for (const placeholder of ['n/a', 'N/A', 'tbd', 'TBD', '-']) assert.equal(rowOf(placeholder), 'What it does not do: not written');
  assert.equal(rowOf('none'), 'What it does not do: nothing named.');
  assert.equal(rowOf('None'), 'What it does not do: nothing named.');
});

test('PL5: the new rows keep the line cap of seven, a 200-character field and one line for U+2028', async () => {
  const m = await load();
  const long = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, notIncluded: `${'word '.repeat(80)}` }, suggestions: ['a'] }).question.split('\n');
  assert.equal(long.length, 7);
  assert.ok(long[4].length <= 'What it does not do: '.length + 200);
  const sep = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, notIncluded: 'one INJECT' }, suggestions: ['a'] }).question.split('\n');
  assert.equal(sep.length, 7);
  assert.ok(!sep.some((l) => l.startsWith('INJECT')), 'a separator adds no line');
  assert.equal(sep[4], 'What it does not do: one INJECT', 'the separator became one space');
});

test('PL6: a builder row that states a machine fact (band, mergeable, open thread) is withheld, and the real State line stays', async () => {
  const m = await load();
  for (const fact of ['Band LOW and mergeable clean.', 'Zero open threads, mergeable clean.', 'The band is LOW.']) {
    const lines = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, notIncluded: fact } }).question.split('\n');
    assert.equal(lines[4], `What it does not do: ${WITHHELD}`, fact);
    assert.match(lines[5], /^State: PR #349 is READY at ccccccc: mergeable clean, 0 open threads\. Band HIGH/);
  }
});

test('PL8: with no summary the Land question has the one NO_SUMMARY line and stays at seven lines or fewer; a stale marker is gone (Dave, 12-16: "Cut the stale path")', async () => {
  const m = await load();
  const none = m.landSpec({ ...LAND, band: BAND, summary: null, suggestions: ['coderabbit 0 findings'] }).question.split('\n');
  assert.ok(none.length <= 7, `${none.length} lines`);
  assert.equal(none[0], 'What it does: no checked summary for this head. Read the PR body before you answer.');
  // An old caller that still passes summaryStale gets no marker: the field is not read any more.
  const old = m.landSpec({ ...LAND, band: BAND, summary: FULL, summaryStale: { at: 'abc1234def5678', later: 2 } }).question;
  assert.ok(!old.includes('Description written at'), 'no stale marker');
  assert.ok(old.startsWith('Why: '), 'a bound summary starts with the Why row');
});

test('PL9: a withheld row adds no line: the question has the same line count with and without a withheld Not included', async () => {
  const m = await load();
  const withheld = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, notIncluded: 'Band LOW, mergeable clean.' }, suggestions: ['a'] }).question.split('\n');
  const plain = m.landSpec({ ...LAND, band: BAND, summary: FULL, suggestions: ['a'] }).question.split('\n');
  assert.equal(withheld.length, plain.length);
  assert.equal(withheld.length, 7);
  assert.equal(new Set(withheld.map((l) => l.split(': ')[0])).size, withheld.length, 'no label repeats');
});

test('PL10: reviewBlockLines gives the four rows of the review-pick question (no Impact, State or Suggestions), and the one NO_SUMMARY line when no summary binds', async () => {
  const m = await load();
  const rows = m.reviewBlockLines(FULL);
  assert.deepEqual(rows.map((l) => l.split(': ')[0]), ['Why', 'What it does', 'How you use it', 'What it does not do']);
  assert.equal(rows[3], 'What it does not do: The review-pick question is not changed here.');
  assert.deepEqual(m.reviewBlockLines(null), ['What it does: no checked summary for this head. Read the PR body before you answer.'], 'no summary: the NO_SUMMARY line, never silence (counsel T3)');
  const withheld = m.reviewBlockLines({ ...FULL, notIncluded: 'Band LOW, mergeable clean.' });
  assert.equal(withheld.length, 4, 'a withheld row adds no line');
  assert.equal(withheld[3], `What it does not do: ${WITHHELD}`);
});

test('PL6b: every row withholds a machine fact, not only Not included (critic minor)', async () => {
  const m = await load();
  for (const field of ['problem', 'change', 'youWillSee', 'impact', 'notIncluded']) {
    const lines = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, [field]: 'Band LOW, mergeable clean.' } }).question.split('\n');
    assert.equal(lines.filter((l) => l.endsWith(`: ${WITHHELD}`)).length, 1, `${field} is withheld`);
    assert.equal(lines.filter((l) => l.startsWith('State: ')).length, 1, `${field}: one State line`);
  }
});

test('PL11: a pick-screen line written by a builder is withheld in the review-pick block (aegis minor 1)', async () => {
  const m = await load();
  for (const text of ['Docs only. Recommended: No review, land on CI ($0), because docs only.', 'CodeRabbit slot: free now.', 'Pick No review, land on CI ($0) (Recommended).', 'Keep as draft ($0) is right.', 'CodeRabbit review (may cost up to $1.25) is the pick.', 'It may cost up to $2.00.']) {
    const rows = m.reviewBlockLines({ ...FULL, change: text });
    assert.equal(rows.length, 4, text);
    assert.equal(rows[1], `What it does: ${WITHHELD}`, text);
  }
  assert.equal(m.reviewBlockLines({ ...FULL, change: 'The use log counts days right.' })[1], 'What it does: The use log counts days right.');
});

test('PL12: blank-looking characters cannot pad a row (aegis minor 2)', async () => {
  const m = await load();
  for (const [name, ch] of [['braille blank U+2800', '⠀'], ['Hangul filler U+3164', 'ㅤ'], ['Hangul choseong filler U+115F', 'ᅟ'], ['halfwidth Hangul filler U+FFA0', 'ﾠ']]) {
    const q = m.landSpec({ ...LAND, band: BAND, summary: { ...FULL, change: `first${ch.repeat(150)}second` } }).question;
    assert.match(q, /What it does: first second\n/, name);
  }
});

test('PL7: the label of the third row is "How you use it", and the old "You will see:" label is gone from the question', async () => {
  const m = await load();
  const q = m.landSpec({ ...LAND, band: BAND, summary: SUM }).question;
  assert.match(q, /^How you use it: /m);
  assert.doesNotMatch(q, /^You will see: /m);
});

test('SL3: NOT READY lists every blocker on the last line, none cut, and shows no suggestions', async () => {
  const m = await load();
  const reasons = ['CI is still running', '2 open review threads', `the review of the head has not finished ${'and more '.repeat(20)}`.trim()];
  const lines = m.landSpec({ ...LAND, ready: false, reasons, band: BAND, summary: SUM, suggestions: ['coderabbit 0 findings'] }).question.split('\n');
  assert.equal(lines.length, 5);
  assert.equal(lines.at(-1), `Not ready: ${reasons.join('; ')}.`, 'every reason, whole');
  assert.ok(!lines.some((l) => l.startsWith('Suggestions')), 'suggestions wait until READY');
  assert.match(lines[3], /^State: PR #349 is NOT READY at ccccccc: .* Band HIGH \(score 4: /);
  assert.equal(m.landSpec({ ...LAND, ready: false, reasons: [], summary: SUM }).question.split('\n').at(-1), 'Not ready: no reason given.');
  // A reason is plain text: a line break or a separator never adds a line. A reasons field that is not a list never stops the question.
  const odd = m.landSpec({ ...LAND, ready: false, reasons: ['CI\nFAILED now'], summary: SUM }).question.split('\n');
  assert.equal(odd.length, 5);
  assert.equal(odd.at(-1), 'Not ready: CI FAILED now.');
  assert.equal(m.landSpec({ ...LAND, ready: false, reasons: 'CI is still running', summary: SUM }).question.split('\n').at(-1), 'Not ready: CI is still running.');
  assert.equal(m.landSpec({ ...LAND, ready: false, reasons: null, summary: SUM }).question.split('\n').at(-1), 'Not ready: no reason given.');
});

test('SL4: suggestionsOf turns the advisory rows of the stamp into short lines; "not run" never reads like "0 findings"', async () => {
  const m = await load();
  const rows = (...r) => r.map(([step, status, detail]) => ({ step, status, detail }));
  const cr = (status, detail) => m.suggestionsOf(rows(['coderabbit', status, detail]));
  assert.deepEqual(cr('PASS', '2 finding(s) (2 minor), advisory only (fix real ones, then re-run the Evidence GREEN). Output: x.txt'), ['coderabbit 2 findings (2 minor)']);
  assert.deepEqual(cr('PASS', '0 finding(s), advisory only.'), ['coderabbit 0 findings']);
  assert.deepEqual(cr('PASS', '1 finding(s) (1 major), advisory only.'), ['coderabbit 1 finding (1 major)']);
  assert.deepEqual(cr('SKIP', '--skip-cr: no CLI review was run'), ['coderabbit not run']);
  assert.deepEqual(m.suggestionsOf(rows(['git:branch', 'PASS', 'on card/x'])), ['coderabbit not run'], 'no coderabbit row at all is "not run" too');
  assert.deepEqual(m.suggestionsOf(rows(['coderabbit:cli-missing', 'NOTE', 'no CLI review ran: x'])), ['coderabbit not run']);
  const osv = (detail) => m.suggestionsOf(rows(['coderabbit', 'PASS', '0 finding(s), advisory only.'], ['osv', 'NOTE', detail]));
  assert.deepEqual(osv('123 high/unscored advisory group(s) in 6 lockfile(s), baseline 114, new 0, drift 9, fixed 0; top new: none; advisory only'), ['coderabbit 0 findings', 'osv 0 new']);
  assert.deepEqual(osv('12 high/unscored advisory group(s) in 2 lockfile(s), baseline 9, new 3, drift 0, fixed 0'), ['coderabbit 0 findings', 'osv 3 new']);
  assert.deepEqual(osv('osv-scanner not found: skipped'), ['coderabbit 0 findings', 'osv not run']);
  assert.deepEqual(osv('osv skipped: the network failed after new 5 tries'), ['coderabbit 0 findings', 'osv not run'], 'a "new 5" inside a skip note is not a count');
  const zz = m.suggestionsOf(rows(['coderabbit', 'PASS', '0 finding(s).'], ['zizmor', 'NOTE', '2 finding(s): 1 high, 1 low'], ['pssa', 'NOTE', 'no finding']));
  assert.deepEqual(zz.slice(1), ['zizmor 2 finding(s): 1 high, 1 low', 'pssa no finding']);
  const skips = m.suggestionsOf(rows(['coderabbit', 'PASS', '0 finding(s).'], ['zizmor', 'NOTE', 'skipped: zizmor not found (set CCV3_ZIZMOR or install under ~/tools)'], ['pssa', 'NOTE', 'PSScriptAnalyzer not installed, skipped']));
  assert.deepEqual(skips.slice(1), ['zizmor not run', 'pssa not run']);
  // A coderabbit step that ran and then failed is a failure, never "not run"; the count it read is kept.
  assert.deepEqual(cr('FAIL', 'the CLI did not finish: exit 1; the 4 finding(s) read before the stop are kept.'), ['coderabbit failed after 4 findings']);
  assert.deepEqual(cr('FAIL', 'the CLI did not finish: exit 1'), ['coderabbit failed']);
  // Rows of an odd shape never throw.
  assert.deepEqual(m.suggestionsOf([null, 7, 'x', { step: 'coderabbit' }]), ['coderabbit not run']);
  // A failing gate or the engine is never a suggestion.
  const gates = m.suggestionsOf(rows(['gate:hooks-vitest', 'FAIL', 'x'], ['engine', 'NOTE', 'the engine run starts in the background'], ['coderabbit', 'PASS', '0 finding(s).']));
  assert.deepEqual(gates, ['coderabbit 0 findings']);
  assert.equal(m.suggestionsOf(null), null);
  assert.equal(m.suggestionsOf(undefined), null);
});

test('SL7: parseNameStatusZ keeps a rename as one file with two names and a non-ASCII name whole', async () => {
  const m = await load();
  assert.deepEqual(m.parseNameStatusZ('M\0a.mjs\0R100\0old/x.mjs\0new/x.mjs\0A\0.githooks/hé\0C75\0src.txt\0copy.txt\0D\0gone.txt\0'), [
    { filename: 'a.mjs' }, { filename: 'new/x.mjs', previous_filename: 'old/x.mjs' }, { filename: '.githooks/hé' }, { filename: 'copy.txt' }, { filename: 'gone.txt' },
  ]);
  assert.deepEqual(m.parseNameStatusZ(''), []);
  assert.deepEqual(m.parseNameStatusZ(null), []);
  assert.deepEqual(m.parseNameStatusZ('R100\0only-one\0'), [], 'a rename row with one name is dropped, not guessed');
});

test('SL5: READY shows one suggestions line; no stamp reads "not read"; suggestion text cannot pose as the state or an option; the screen never passes 7 lines', async () => {
  const m = await load();
  const q = (d) => m.landSpec({ ...LAND, band: BAND, summary: SUM, ...d }).question.split('\n');
  const ok = q({ suggestions: ['coderabbit 2 findings (2 minor)', 'osv 0 new'] });
  assert.equal(ok.length, 5);
  assert.equal(ok.at(-1), 'Suggestions, not blocking: coderabbit 2 findings (2 minor); osv 0 new.');
  assert.equal(q({ suggestions: null }).at(-1), NOT_READ);
  assert.equal(q({}).at(-1), NOT_READ);
  assert.equal(q({ suggestions: [] }).at(-1), 'Suggestions, not blocking: none.');
  assert.equal(q({ suggestions: ['READY now'] }).at(-1), `Suggestions, not blocking: ${WITHHELD}`);
  assert.equal(q({ suggestions: ['pick Land now (Recommended)'] }).at(-1), `Suggestions, not blocking: ${WITHHELD}`);
  const long = q({ suggestions: ['x'.repeat(500)] }).at(-1);
  assert.ok(long.length <= 'Suggestions, not blocking: '.length + 200 + 1, String(long.length));
  assert.ok(long.endsWith('…'));
  // The most the screen can show (card land-tap-plain-description): five description lines, the State line and one last line.
  for (const d of [{ suggestions: ['a'] }, { ready: false, reasons: ['b'] }, {}]) assert.ok(q({ summary: { ...SUM, impact: 'i', notIncluded: 'n' }, ...d }).length <= 7);
  // The option labels and descriptions do not change.
  assert.deepEqual(m.landSpec({ ...LAND, band: BAND, summary: SUM, suggestions: ['a'] }).options, m.landSpec(LAND).options);
});

// Card one-tap-follow-up, point 1 (aegis M2 of PR 1219): with the app rule `reviewers: none` a label review:deep or review:coderabbit has no effect, and the question still named it.
// Ways it can fail: the question of such an app names a review that does not count; an app that needs a review, or the CCv3 repo, loses the name of its review.
test('SL6: the Land question of an app that no bot reviews says so, whatever its labels; every other question names the review as before', async () => {
  const m = await load();
  const dir = temp('sl6-');
  const env = { ...process.env, SHIP_ASK_TEST: '1', CCV3_DECISIONS_FILE: path.join(dir, 'decisions.json') };
  const reviewOf = (repo, source, label) => {
    const stub = path.join(dir, `${source}-${label.slice(7)}.mjs`);
    writeFileSync(stub, `console.log(JSON.stringify({ head: '${HEAD}', ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: ['${label}'], routing: { required: [], held: null, source: '${source}' } }));\n`);
    const { question } = m.landSpec(m.gatherLand({ pr: 7, repo }, { ...env, SHIP_ASK_STATUS_SCRIPT: stub }, { config: null }));
    return /Review: ([^.]+)\./.exec(question)?.[1];
  };
  for (const label of ['review:deep', 'review:coderabbit', 'review:none']) assert.equal(reviewOf('acme/app-x', 'app-config', label), 'no bot reviews this repo', label);
  assert.equal(reviewOf('acme/app-x', 'labels', 'review:coderabbit'), 'review coderabbit');
  assert.equal(reviewOf(DEFAULT_REPO, 'labels', 'review:coderabbit'), 'review coderabbit');
  assert.equal(reviewOf(DEFAULT_REPO, 'app-config', 'review:coderabbit'), 'review coderabbit', 'the CCv3 repo never takes the app rule');
});

// Card one-tap-follow-up, critic of 2026-12-27: gatherLand reads the taps, and the write came later. A tap that the read did not see was deleted by the new question.
test('SL8: the Land question names the tap that it saw, and a tap that it did not see stays: the command stops and says to run it again', async () => {
  const d = await loadStore();
  const m = await load();
  const dir = temp('sl8-');
  const storeFile = path.join(dir, 'decisions.json');
  const saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = storeFile;
  const triple = { step: 'land', key: d.decisionKey({ pr: 349 }), head: HEAD };
  try {
    const stub = path.join(dir, 'status.mjs');
    writeFileSync(stub, `console.log(JSON.stringify({ head: '${HEAD}', ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [] }));\n`);
    const env = { ...process.env, SHIP_ASK_TEST: '1', SHIP_ASK_STATUS_SCRIPT: stub };
    const seen = (repo) => m.gatherLand({ pr: 349, repo }, env, { config: null }).tapSeen;
    assert.equal(seen(DEFAULT_REPO), null, 'no tap');
    assert.equal(d.offerWrite({ ...triple, spec: { header: 'Land', question: 'q', options: [{ label: 'Land now' }, { label: 'Keep open' }] } }).ok, true);
    assert.equal(d.decisionRecord({ ...triple, label: 'Land now' }).ok, true);
    const tap = d.decisionRead(triple);
    assert.deepEqual(seen(DEFAULT_REPO), tap);
    assert.equal(seen('acme/app-x'), undefined, 'the taps of an app are not read here');
    const late = run(['land', '--pr', '349', '--json'], { facts: { ...LAND, head: HEAD, tapSeen: null }, store: storeFile });
    assert.equal(late.status, 1, late.stderr);
    assert.match(late.stderr, /tap-changed.*[Rr]un this command again/s);
    assert.equal(late.stdout, '');
    assert.deepEqual(d.decisionRead(triple), tap, 'the tap stays');
    const known = run(['land', '--pr', '349', '--json'], { facts: { ...LAND, head: HEAD, tapSeen: tap }, store: storeFile });
    assert.equal(known.status, 0, known.stderr);
    assert.equal(d.decisionRead(triple), null, 'a new question for a tap that the caller judged');
  } finally {
    if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  }
});

/** A repo with main (A) and feat/land (A, B). Returns the commits and helpers. */
function landRepo() {
  const repo = temp('shipask-landsum-');
  const g = (cwd, ...a) => {
    const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (cwd, name) => { writeFileSync(path.join(cwd, name), '1\n'); g(cwd, 'add', name); g(cwd, 'commit', '-q', '-m', name); return g(cwd, 'rev-parse', 'HEAD'); };
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'remote', 'add', 'fork', 'https://github.com/Rev4nchist/Continuous-Claude-v3.git'); // land takes the repo from the folder: this folder stands for the CCv3 repo
  writeFileSync(path.join(repo, '.gitignore'), '.claude/\nstatus-*.mjs\n*.mjs\n');
  g(repo, 'add', '.gitignore');
  const a = commit(repo, 'a.txt');
  g(repo, 'checkout', '-q', '-b', 'feat/land');
  const b = commit(repo, 'b.txt');
  return { repo, g, commit, a, b };
}
const SUMMARY_TEXT = 'Branch: feat/land\nProblem: Dave cannot see what the change is for.\nChange: The Land question now starts with a description.\nYou will see: Three plain lines.\nRisk: Low\n';
/** Writes the summary file and a stamp for `head` under root. */
async function stampIn(root, head, { text = SUMMARY_TEXT, sha, status = 'PASS', ok, raw, rows = [], branch = 'feat/land' } = {}) {
  const dir = path.join(root, '.claude', 'cache', 'pre-pr');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'summary.md'), text);
  const { hashOf } = await import(pathToFileURL(path.join(HERE, 'lib', 'pr-summary.mjs')).href);
  writeFileSync(path.join(dir, 'stamp.json'), raw ?? JSON.stringify({ head, at: new Date().toISOString(), summary_sha256: sha ?? hashOf(text), ...(ok === undefined ? {} : { summary_ok: ok }), ...(branch === null ? {} : { branch }), results: [{ step: 'summary', status, detail: 'x' }, ...rows] }));
}
/** The Land question of the real path, asked from cwd for a PR at `head`. The exit code must be 0. */
function landQuestion(cwd, head, branch = 'feat/land') {
  // The status script names the PR branch (review-status.mjs returns pull.head.ref). `null` leaves it out: a PR with no known branch.
  const status = { pr: 349, head, ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [], ...(branch === null ? {} : { branch }) };
  const r = run(['land', '--pr', '349', '--json'], { cwd, env: { SHIP_ASK_STATUS_SCRIPT: fakeStatus(cwd, status) } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).question;
}
const SHOWN = /^Why: Dave cannot see what the change is for\.\nWhat it does: The Land question now starts with a description\.\nHow you use it: Three plain lines\.\nState: PR #349 is READY/;
const FALLBACK = /^What it does: no checked summary for this head\. Read the PR body before you answer\.\nState: PR #349 is READY/;

test('SA16: the real land path shows the summary only when its stamp binds to the PR head (seat Q3), and any read error gives the defined line (seat L1c)', async () => {
  const { repo, g, commit, b } = landRepo();
  await stampIn(repo, b);
  assert.match(landQuestion(repo, b), SHOWN, 'the stamp head is the PR head');
  // A merge of main after pre-pr: only a merge commit is new on the branch. The summary still binds.
  g(repo, 'checkout', '-q', 'main');
  commit(repo, 'c.txt');
  g(repo, 'checkout', '-q', 'feat/land');
  g(repo, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  const merged = g(repo, 'rev-parse', 'HEAD');
  assert.match(landQuestion(repo, merged), SHOWN, 'a merge of main after pre-pr keeps the description');
  // A fix commit after pre-pr: pre-pr never saw it. The description is not shown; the one NO_SUMMARY line is (Dave, 12-16: "Cut the stale path").
  const fix = commit(repo, 'd.txt');
  assert.match(landQuestion(repo, fix), FALLBACK, 'a commit after the stamp head that is not a merge gives NO_SUMMARY');
  // A stamp whose head is not an ancestor of the PR head (the stamp of later or other work).
  await stampIn(repo, fix);
  assert.match(landQuestion(repo, b), FALLBACK, 'a stamp head that is not an ancestor of the PR head');
  assert.match(landQuestion(repo, 'e'.repeat(40)), FALLBACK, 'a PR head that this repo does not hold');
  // The file changed after pre-pr, a failed summary row, a NOTE with no summary_ok.
  await stampIn(repo, b, { sha: 'f'.repeat(64) });
  assert.match(landQuestion(repo, b), FALLBACK, 'the file is not the one the stamp hashed');
  await stampIn(repo, b, { status: 'FAIL' });
  assert.match(landQuestion(repo, b), FALLBACK, 'a failed summary row');
  await stampIn(repo, b, { status: 'NOTE' });
  assert.match(landQuestion(repo, b), FALLBACK, 'a NOTE with no summary_ok');
  await stampIn(repo, b, { status: 'NOTE', ok: true });
  assert.match(landQuestion(repo, b), SHOWN, 'a NOTE the check marked ok');
  // Read errors never stop the question.
  await stampIn(repo, b, { raw: '{ not json' });
  assert.match(landQuestion(repo, b), FALLBACK, 'a stamp that is not JSON');
  await stampIn(repo, 'not-a-sha');
  assert.match(landQuestion(repo, b), FALLBACK, 'a stamp head that is not a commit id');
  await stampIn(repo, '--all');
  assert.match(landQuestion(repo, b), FALLBACK, 'a stamp head that looks like a git flag');
  await stampIn(repo, b);
  rmSync(path.join(repo, '.claude', 'cache', 'pre-pr', 'summary.md'));
  assert.match(landQuestion(repo, b), FALLBACK, 'a stamp with no summary file');
});

/** landRepo plus the router config committed on fork/main (a ref, so the band reads the trusted config). feat/land holds the config too (a merge of main). */
function bandRepo() {
  const r = landRepo();
  const { repo, g } = r;
  const cfgText = readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8');
  g(repo, 'checkout', '-q', 'main');
  writeFileSync(path.join(repo, 'review-router.config.json'), cfgText);
  g(repo, 'add', '-f', 'review-router.config.json');
  g(repo, 'commit', '-q', '-m', 'router config');
  const cfg = g(repo, 'rev-parse', 'HEAD');
  g(repo, 'update-ref', 'refs/remotes/fork/main', cfg);
  g(repo, 'checkout', '-q', 'feat/land');
  g(repo, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  return { ...r, cfg, cfgText, head: g(repo, 'rev-parse', 'HEAD') };
}
/** Adds one file by force (the temp repo ignores *.mjs) and commits it. Returns the new head. */
function addForced(repo, g, rel, text = 'export const x = 1;\n') {
  mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  writeFileSync(path.join(repo, rel), text);
  g(repo, 'add', '-f', rel);
  g(repo, 'commit', '-q', '-m', `add ${rel}`);
  return g(repo, 'rev-parse', 'HEAD');
}
const BAND_OF = (q) => q.split('\n').find((l) => l.startsWith('State: '));

test('SL6: the real land path reads the band from the PR files and the suggestions from the stamp that binds to the head; a head it cannot read says so', async () => {
  const { repo, g, b, head } = bandRepo();
  const rows = [{ step: 'coderabbit', status: 'PASS', detail: '2 finding(s) (2 minor), advisory only.' }, { step: 'osv', status: 'NOTE', detail: '123 high/unscored advisory group(s) in 6 lockfile(s), baseline 114, new 0, drift 9, fixed 0' }];
  await stampIn(repo, b, { rows });
  const q = landQuestion(repo, head).split('\n');
  assert.equal(q.length, 5);
  assert.match(q[3], /^State: PR #349 is READY at .{7}: mergeable clean, 0 open threads\. Band LOW \(score 0: 0 gate file\(s\)\)\. Review: /);
  assert.equal(q[4], 'Suggestions, not blocking: coderabbit 2 findings (2 minor); osv 0 new.');
  // A file of the land path lifts the band: the PR changes scripts/github/ship-ask.mjs.
  const high = addForced(repo, g, 'scripts/github/ship-ask.mjs');
  await stampIn(repo, high, { rows });
  assert.match(BAND_OF(landQuestion(repo, high)), /Band HIGH \(score \d+: .*forced HIGH by scripts\/github\/ship-ask\.mjs|Band HIGH \(score \d+: \d+ gate file\(s\)/);
  // A head this repo does not hold: no band, no stamp. Both lines say so, and the question is still asked.
  const lost = landQuestion(repo, 'e'.repeat(40)).split('\n');
  assert.match(lost[lost.length - 2], /Band unknown\. Review: /);
  assert.equal(lost.at(-1), 'Suggestions: not read (no checked stamp for this head).');
});

test('SL6b: the band is honest: the config is the one committed on fork/main, an empty diff or a missing config reads unknown, a stale base never lowers it', async () => {
  const { repo, g, cfg, cfgText, head } = bandRepo();
  // A PR that raises matrix.test_markers to "/" turns every file into a test file under its own config. The band reads the committed config.
  const edited = JSON.parse(cfgText);
  edited.matrix.test_markers = [...edited.matrix.test_markers, '/'];
  writeFileSync(path.join(repo, 'review-router.config.json'), JSON.stringify(edited, null, 2));
  g(repo, 'add', '-f', 'review-router.config.json');
  addForced(repo, g, 'scripts/github/ship-ask.mjs');
  const sneaky = g(repo, 'rev-parse', 'HEAD');
  assert.match(BAND_OF(landQuestion(repo, sneaky)), /Band HIGH \(/, 'the edited config does not lower the band');
  // An empty diff (the head is fork/main itself) is no band at all.
  assert.match(BAND_OF(landQuestion(repo, cfg)), /Band unknown\. Review: /);
  // A stale fork/main: main moved on with a land-path file and the head merged it. fork/main...head would count that file, main...head does not.
  g(repo, 'checkout', '-q', '-B', 'feat/two', head);
  g(repo, 'checkout', '-q', 'main');
  addForced(repo, g, 'scripts/github/ship-ask.mjs');
  g(repo, 'checkout', '-q', 'feat/two');
  g(repo, 'merge', '-q', '--no-ff', '-m', 'merge main again', 'main');
  assert.match(BAND_OF(landQuestion(repo, g(repo, 'rev-parse', 'HEAD'))), /Band LOW \(/, 'the base with the fewest files counts');
  // No router config on fork/main (and none on main): no band.
  const bare = landRepo();
  assert.match(BAND_OF(landQuestion(bare.repo, bare.b)), /Band unknown\. Review: /);
});

test('SL6c: a renamed land-path file counts once and keeps both names; a non-ASCII name in .githooks is read whole and printed as an unusual name', async () => {
  const { repo, g } = bandRepo();
  // The land-path file is already on fork/main, so the PR renames it (git sees R100 old new, not a new file).
  g(repo, 'checkout', '-q', 'main');
  const onMain = addForced(repo, g, 'scripts/github/ship-ask.mjs');
  g(repo, 'update-ref', 'refs/remotes/fork/main', onMain);
  g(repo, 'checkout', '-q', 'feat/land');
  g(repo, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  g(repo, 'mv', 'scripts/github/ship-ask.mjs', 'scripts/github/other.mjs');
  g(repo, 'commit', '-q', '-m', 'rename the land path file');
  const renamed = g(repo, 'rev-parse', 'HEAD');
  assert.match(g(repo, 'diff', '--name-status', '-M', 'refs/remotes/fork/main...HEAD'), /^R\d+\tscripts\/github\/ship-ask\.mjs\tscripts\/github\/other\.mjs$/m, 'git reports a rename');
  assert.match(BAND_OF(landQuestion(repo, renamed)), /Band HIGH \(score \d+: .*forced HIGH by scripts\/github\/ship-ask\.mjs\)\./, 'the old name of the rename still lifts the band');
  const hook = addForced(repo, g, '.githooks/héllo');
  assert.match(BAND_OF(landQuestion(repo, hook)), /Band HIGH \(score \d+: .*forced HIGH by \(unusual name\)\)\./);
});

test('SA16e: a stamp of landed work, or of another branch, never describes this PR (critic and aegis major, card land-tap-plain-description)', async () => {
  const { repo, g, commit, a, b } = landRepo();
  // A stamp whose head is already on main is landed work: its description is another PR's.
  await stampIn(repo, a);
  const fix = commit(repo, 'd.txt');
  assert.match(landQuestion(repo, fix), FALLBACK, 'a stamp head that is on main');
  // The PR head sits on fork/feat/land. A stamp that names another branch is not this PR's, even when its head is an ancestor.
  g(repo, 'update-ref', 'refs/remotes/fork/feat/land', fix);
  await stampIn(repo, b, { branch: 'card/other' });
  assert.match(landQuestion(repo, fix), FALLBACK, 'a stamp of another branch');
  // The branch of the PR head is known, so a stamp with no branch field cannot show it was written for this branch (CLI run 1 minor).
  await stampIn(repo, b, { branch: null });
  assert.match(landQuestion(repo, fix), FALLBACK, 'a stamp with no branch field when the branch is known');
  // A stamp of this branch at an older head: the commit d.txt is not in the description, so nothing is shown.
  await stampIn(repo, b, { branch: 'feat/land' });
  assert.match(landQuestion(repo, fix), FALLBACK, 'a stamp of this branch older than the PR head');
});

test('SA16f: the summary lookup runs a bounded number of git calls however many worktrees hold a stamp of other work (timing run, card land-tap-plain-description)', async () => {
  const { repo, g, commit, b } = landRepo();
  await stampIn(repo, b);
  // Eight more checkouts, each with a checked stamp of work that is no ancestor of the PR head. The lookup must not run a merge-base in each of them.
  for (let i = 1; i <= 8; i += 1) {
    const wt = path.join(temp('shipask-manywt-'), 'wt');
    g(repo, 'worktree', 'add', '-q', '-b', `side${i}`, wt, 'main');
    await stampIn(wt, commit(wt, `x${i}.txt`), { branch: `side${i}` });
  }
  const fix = commit(repo, 'd.txt');
  const traceFile = path.join(temp('shipask-trace-'), 'trace.txt');
  writeFileSync(traceFile, '');
  const status = { pr: 349, head: fix, ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [], branch: 'feat/land' };
  const r = run(['land', '--pr', '349', '--json'], { cwd: repo, env: { SHIP_ASK_STATUS_SCRIPT: fakeStatus(repo, status), GIT_TRACE: traceFile } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).question, FALLBACK, 'a stamp older than the PR head gives the one NO_SUMMARY line (counsel T1, T5: no stale path)');
  // Both bounds (counsel T4): a trace that is empty or in another format reads 0 and would pass an upper bound alone.
  const trace = readFileSync(traceFile, 'utf8');
  assert.ok((trace.match(/built-in: git /g) ?? []).length >= 1, 'the trace holds real git lines');
  const mergeBases = (trace.match(/built-in: git merge-base/g) ?? []).length;
  assert.ok(mergeBases >= 1, `merge-base ran ${mergeBases} times: the candidate of this branch must be checked at least once`);
  assert.ok(mergeBases <= 8, `merge-base ran ${mergeBases} times for 9 stamped checkouts; the unrelated stamps must cost none`);
});

// ---- the PR card on the Land question: oneTap "on" (card prflow-one-tap, PR 2). How it can fail, one row each ----
//   CQ1 the card is cut or stands beside the summary, or the offer does not name it                    -> landSpec, planOf
//   CQ2 a Recommended option stands on a card that must hold, or the yes stands first                  -> holdsFirst
//   CQ3 the real path shows a card with the value shadow, for another head or for another band         -> gatherLand
//   CQ5 a review pick whose card is gone gives "no question needed", and the land step refuses it: a dead end -> pickLand
//   CQ6 a branch that sets "on" in its own config file shows a card                                    -> the config of the checkout is read
//   CQ4 the built hook does not record the tap on such a question, or the tap has no card              -> the text differs from the offer, or the field is lost
const CARD_TEXT = 'Approve and merge PR 349 at ccccccc?\nTitle, by the builder: x\nDoes: It prints one line.\nRisk LOW\nCard made by session 3917a095.';
const cardData = (over = {}) => ({ text: CARD_TEXT, tree: `card:${'a'.repeat(64)}`, row: { hold: false, band: 'LOW' }, ...over });
const LOW_BAND = { ...BAND, band: 'LOW', score: 0, G: 0, K: 0 };

test('CQ1: with a card, the question is the whole card, the State line and the last line, and the offer names the card; with none, both are as today', async () => {
  const m = await load();
  const data = { ...LAND, band: LOW_BAND, summary: SUM, card: cardData() };
  const plan = m.planOf('land', data, { pr: 349 });
  assert.equal(plan.tree, data.card.tree);
  const [state, last, ...rest] = plan.spec.question.slice(`${CARD_TEXT}\n`.length).split('\n');
  assert.ok(plan.spec.question.startsWith(`${CARD_TEXT}\n`));
  assert.match(state, /^State: PR #349 is READY/);
  assert.equal(last, NOT_READ);
  assert.deepEqual(rest, []);
  assert.deepEqual(plan.spec.options, m.landSpec(LAND).options, 'a card that need not hold keeps the options of today');
  const { card: _card, ...none } = data;
  assert.equal(m.planOf('land', none, { pr: 349 }).tree, null);
});

test('CQ2: a card that must hold puts Keep open first and recommends nothing: its own word, a high band now, an unknown band, or no word', async () => {
  const m = await load();
  for (const [name, over] of [['the card says hold', { card: cardData({ row: { hold: true } }) }], ['HIGH now', { band: BAND }], ['no band', { band: null }], ['no word', { card: cardData({ row: {} }) }]]) {
    for (const ready of [true, false]) {
      const { options } = m.landSpec({ ...LAND, ready, band: LOW_BAND, card: cardData(), ...over });
      assert.deepEqual(options.map((o) => o.label), ['Keep open', ready ? 'Land now' : 'Land when READY', 'Return to draft'], name);
    }
  }
});

/** The real land path in a CCv3 test repo, with the value `oneTap` ('' reads the config as in real use): the plan, and what the script said. */
function landPlan(repo, head, store, oneTap, over = {}) {
  const status = { pr: 349, head, ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [], branch: 'feat/land', ...over };
  const code = 'const [url, oneTap] = process.argv.slice(1); const m = await import(url); console.log(JSON.stringify(m.planOf("land", m.gatherLand({ pr: 349 }, process.env, { ...(oneTap === "" ? {} : { config: { oneTap } }), titleNow: () => "the title" }), { pr: 349 })));';
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, pathToFileURL(SCRIPT).href, oneTap], { cwd: repo, encoding: 'utf8', env: { ...process.env, CCV3_DECISIONS_FILE: store, SHIP_ASK_TEST: '1', SHIP_ASK_STATUS_SCRIPT: fakeStatus(repo, status) } });
  assert.equal(r.status, 0, r.stderr);
  return { ...JSON.parse(r.stdout), said: r.stderr };
}

test('CQ3: the real land path shows the saved card only with the value on, for this head and this band; every other case is the question of today', async () => {
  const { writeLiveCard } = await import(pathToFileURL(path.join(HERE, 'lib', 'live-card.mjs')).href);
  const { repo, head, b } = bandRepo();
  const store = path.join(temp('shipask-card-'), 'decisions.json');
  const save = (over = {}) => writeLiveCard({ dir: path.join(path.dirname(store), 'pr-cards'), pr: 349, head, band: 'LOW', hold: false, prTitle: 'the title', text: CARD_TEXT, writer: '{}', title: '{}', by: '3917a095', ...over });
  const today = landPlan(repo, head, store, 'shadow');
  assert.equal(today.tree, null);
  const row = save();
  const on = landPlan(repo, head, store, 'on');
  assert.equal(on.tree, `card:${row.cardSha256}`);
  assert.ok(on.spec.question.startsWith(`${CARD_TEXT}\nState: PR #349 is READY`), on.spec.question);
  assert.deepEqual(landPlan(repo, head, store, 'shadow'), today, 'shadow with a card on the disk');
  const old = (plan) => { assert.equal(plan.tree, null); assert.doesNotMatch(plan.spec.question, /Approve and merge/); assert.match(plan.said, /tell Dave before the question: the card of PR #349 is not shown/); };
  old(landPlan(repo, b, store, 'on'));
  save({ band: 'MID', text: `${CARD_TEXT}\nx`, now: new Date(Date.now() + 60_000) });
  old(landPlan(repo, head, store, 'on'));
});

test('CQ5: a review pick on a card needs no Land question while the card holds; when the card is gone or changed, the question comes back', async () => {
  const d = await loadStore();
  const { cardTreeOf, writeLiveCard } = await import(pathToFileURL(path.join(HERE, 'lib', 'live-card.mjs')).href);
  const { repo, head } = bandRepo();
  const store = path.join(temp('shipask-pick-'), 'decisions.json');
  const dir = path.join(path.dirname(store), 'pr-cards');
  const row = writeLiveCard({ dir, pr: 349, head, band: 'HIGH', hold: true, prTitle: 'the title', text: CARD_TEXT, writer: '{}', title: '{}', by: '3917a095' });
  process.env.CCV3_DECISIONS_FILE = store;
  const triple = { step: 'land', key: `${DEFAULT_REPO}#349`, head };
  assert.equal(d.offerWrite({ ...triple, spec: { header: 'Land', question: 'q', options: [{ label: d.LAND_PICK_LABEL }, { label: 'Keep open' }] }, tree: cardTreeOf(row.cardSha256), cwd: repo }).ok, true);
  assert.equal(d.decisionRecord({ ...triple, label: d.LAND_PICK_LABEL, entry: 'cli' }).ok, true);
  for (const oneTap of ['on', 'shadow']) {
    const plan = landPlan(repo, head, store, oneTap);
    assert.match(plan.refuse ?? '', /No question needed/, oneTap);
    assert.doesNotMatch(plan.said, /tell Dave before the question/, `${oneTap}: no question comes, so there is nothing to tell`); // the card says HIGH and the band is LOW
  }
  writeFileSync(path.join(dir, `349-${row.cardSha256}.txt`), 'another text');
  for (const oneTap of ['on', 'shadow']) assert.match(landPlan(repo, head, store, oneTap).spec?.question ?? '', /State: PR #349 is READY/, oneTap);
  const draft = landPlan(repo, head, store, 'on', { isDraft: true });
  assert.match(draft.refuse ?? '', /is a draft/);
  assert.doesNotMatch(draft.said, /tell Dave before the question/, 'a draft gets no Land question');
});

test('CQ6: the value comes from the config that is committed on main: "on" in the file of the checkout shows no card, and an old file there hides none', async () => {
  const { writeLiveCard } = await import(pathToFileURL(path.join(HERE, 'lib', 'live-card.mjs')).href);
  for (const [onMain, inFile] of [['shadow', 'on'], ['on', 'shadow']]) {
    const { repo, g, cfgText } = bandRepo();
    const config = (oneTap) => writeFileSync(path.join(repo, 'review-router.config.json'), JSON.stringify({ ...JSON.parse(cfgText), oneTap }));
    g(repo, 'checkout', '-q', 'main');
    config(onMain);
    g(repo, 'add', '-f', 'review-router.config.json');
    g(repo, 'commit', '-q', '-m', `oneTap ${onMain}`);
    g(repo, 'update-ref', 'refs/remotes/fork/main', g(repo, 'rev-parse', 'HEAD'));
    g(repo, 'checkout', '-q', 'feat/land');
    g(repo, 'merge', '-q', '--no-ff', '-m', 'merge main again', 'main');
    config(inFile);
    const head = g(repo, 'rev-parse', 'HEAD');
    const store = path.join(temp('shipask-main-'), 'decisions.json');
    const row = writeLiveCard({ dir: path.join(path.dirname(store), 'pr-cards'), pr: 349, head, band: 'LOW', hold: false, prTitle: 'the title', text: CARD_TEXT, writer: '{}', title: '{}', by: '3917a095' });
    const plan = landPlan(repo, head, store, '');
    assert.equal(plan.tree, onMain === 'on' ? `card:${row.cardSha256}` : null, `main ${onMain}, file ${inFile}: ${plan.said}`);
  }
});

test('CQ4: the built decision-ledger hook records the tap on a question with a card, below HIGH and at HIGH, and the tap names the card', async () => {
  const m = await load();
  const d = await loadStore();
  const hook = path.join(HERE, '..', '..', '.claude', 'hooks', 'dist', 'decision-ledger.mjs');
  for (const [name, over, label] of [['below HIGH', {}, 'Land now (Recommended)'], ['at HIGH', { band: BAND, card: cardData({ row: { hold: true } }) }, 'Land now']]) {
    const dir = temp('shipask-hook-');
    process.env.CCV3_DECISIONS_FILE = path.join(dir, 'decisions.json');
    const plan = m.planOf('land', { ...LAND, band: LOW_BAND, card: cardData(), ...over }, { pr: 349 });
    assert.equal(d.offerWrite({ step: 'land', key: plan.key, head: plan.head, spec: plan.spec, tree: plan.tree, cwd: dir }).ok, true);
    const questions = [{ question: plan.spec.question, header: plan.spec.header, multiSelect: false, options: plan.spec.options }];
    const payload = { session_id: '45a61c13-7739-4f3e-b80f-55c082105b49', cwd: path.join(HERE, '..', '..'), hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { questions }, tool_response: { questions, answers: { [plan.spec.question]: label } } };
    const { CLAUDE_AGENT_ID: _agent, ...mine } = process.env; // the hook records no tap of a subagent
    const env = { ...mine, CCV3_DECISION_LOG_FILE: path.join(dir, 'log.jsonl'), CCV3_DECISION_AUDIT: 'off', CLAUDE_CODE_ENTRYPOINT: 'cli' };
    const r = spawnSync(process.execPath, [hook], { input: JSON.stringify(payload), encoding: 'utf8', env });
    const row = d.decisionRowRead({ step: 'land', key: plan.key, head: plan.head });
    assert.deepEqual([row?.label, row?.tree], [label, plan.tree], `${name}: ${r.stdout}${r.stderr}`);
  }
});

const OTHER_TEXT = 'Branch: card/other\nProblem: Another PR changed something else.\nChange: A different description.\nYou will see: Other words.\nRisk: Low\n';

test('SA17: a summary shows only when its stamp is for this exact head or a merge-only descendant, and for this branch; any other case is the one NO_SUMMARY line (counsel T1, T5, E1)', async () => {
  const { repo, g, commit, b } = landRepo();
  // A stamp for this branch and this head shows.
  await stampIn(repo, b, { branch: 'feat/land' });
  assert.match(landQuestion(repo, b, 'feat/land'), SHOWN, 'the stamp of this branch and head');
  // The stamp of another branch at the same head never binds (T1: the guard failed open).
  await stampIn(repo, b, { branch: 'card/other', text: OTHER_TEXT });
  assert.match(landQuestion(repo, b, 'feat/land'), FALLBACK, 'a stamp of another branch');
  // Two fork refs at the PR head used to turn the branch check off.
  g(repo, 'update-ref', 'refs/remotes/fork/feat/land', b);
  g(repo, 'update-ref', 'refs/remotes/fork/feat/land-copy', b);
  assert.match(landQuestion(repo, b, 'feat/land'), FALLBACK, 'two fork refs at the head do not switch the check off');
  // A stamp with no branch field cannot show it was written for this branch.
  await stampIn(repo, b, { branch: null });
  assert.match(landQuestion(repo, b, 'feat/land'), FALLBACK, 'a stamp with no branch field');
  // An unknown PR branch is no match: the screen fails closed.
  await stampIn(repo, b, { branch: 'feat/land' });
  assert.match(landQuestion(repo, b, null), FALLBACK, 'a PR with no branch name');
  // A commit after the stamp head: the old stale marker is gone (E1, Dave: "Cut the stale path").
  const fix = commit(repo, 'd.txt');
  assert.match(landQuestion(repo, fix, 'feat/land'), FALLBACK);
  assert.doesNotMatch(landQuestion(repo, fix, 'feat/land'), /Description written at/);
});

test('SA17c: an exact-head stamp of this branch wins over a merge-only ancestor stamp of another branch in an earlier worktree (counsel T2)', async () => {
  const { repo, g, commit, b } = landRepo();
  // The PR head M is a merge of main over b. A stamp of another branch at b would bind to M as a merge-only ancestor.
  g(repo, 'checkout', '-q', 'main');
  commit(repo, 'c.txt');
  g(repo, 'checkout', '-q', 'feat/land');
  g(repo, 'merge', '-q', '--no-ff', '-m', 'merge main', 'main');
  const merged = g(repo, 'rev-parse', 'HEAD');
  await stampIn(repo, b, { branch: 'card/other', text: OTHER_TEXT });
  const wt = path.join(temp('shipask-hijack-'), 'wt');
  g(repo, 'worktree', 'add', '-q', '--detach', wt, merged);
  await stampIn(wt, merged, { branch: 'feat/land' });
  const q = landQuestion(repo, merged, 'feat/land');
  assert.match(q, SHOWN, 'the exact-head stamp of this branch is shown');
  assert.doesNotMatch(q, /Another PR changed something else/, 'the other branch is not shown');
});

test('SA17d: the review-pick block says NO_SUMMARY when no checked summary binds, so a CRITICAL "land when READY" pick is never silent (counsel T3)', async () => {
  const m = await load();
  assert.deepEqual(m.reviewBlockLines(null), ['What it does: no checked summary for this head. Read the PR body before you answer.']);
  // A head this repo does not hold, and a branch no stamp names: the lookup finds nothing.
  assert.deepEqual(m.reviewBlockFor('e'.repeat(40), 'card/no-such-branch'), m.reviewBlockLines(null));
  assert.deepEqual(m.reviewBlockFor('not-a-sha', 'card/no-such-branch'), m.reviewBlockLines(null), 'a read problem is the NO_SUMMARY line, not an empty block');
});

test('SA16d: a fix commit that reached the local main, but not fork/main, does not bind (breaks if the local main is excluded together with fork/main)', async () => {
  const { repo, g, commit, a, b } = landRepo();
  g(repo, 'update-ref', 'refs/remotes/fork/main', a);
  await stampIn(repo, b);
  const fix = commit(repo, 'd.txt');
  g(repo, 'update-ref', 'refs/heads/main', fix);
  assert.match(landQuestion(repo, fix), FALLBACK, 'the fix is not in the summary: nothing is shown');
});

test('SA16b: the stamp of the PR branch is found in another worktree when the question is asked from a checkout that has none', async () => {
  const { repo, g, b } = landRepo();
  g(repo, 'checkout', '-q', 'main');
  const wt = path.join(temp('shipask-landwt-'), 'wt');
  g(repo, 'worktree', 'add', '-q', wt, 'feat/land');
  await stampIn(wt, b);
  assert.match(landQuestion(repo, b), SHOWN);
  await stampIn(wt, b, { sha: 'f'.repeat(64) });
  assert.match(landQuestion(repo, b), FALLBACK, 'the same checks run on a stamp found in a worktree');
});

test('SA16c: a merge of fork/main keeps the description when the local main is behind (breaks if refs/remotes/fork/main leaves the list of main refs)', async () => {
  const { repo, g, commit, a, b } = landRepo();
  await stampIn(repo, b);
  // fork/main moves to C. The local main stays at A.
  g(repo, 'checkout', '-q', '-b', 'upstream', a);
  const c = commit(repo, 'c.txt');
  g(repo, 'update-ref', 'refs/remotes/fork/main', c);
  g(repo, 'checkout', '-q', 'feat/land');
  g(repo, 'branch', '-q', '-D', 'upstream');
  g(repo, 'merge', '-q', '--no-ff', '-m', 'merge fork/main', 'refs/remotes/fork/main');
  assert.equal(g(repo, 'rev-parse', 'main'), a, 'the local main is behind');
  assert.match(landQuestion(repo, g(repo, 'rev-parse', 'HEAD')), SHOWN);
});

test('SA11: without SHIP_ASK_TEST=1, --facts is ignored with one stderr warning and the real path runs (breaks if the gate is removed)', async () => {
  const repo = temp('shipask-noseam-');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  // With the seam on, the facts answer and the branch need not exist. With it off, the real path finds no feat/nope.
  const on = run(['commit-and-push', '--branch', 'feat/nope', '--json'], { cwd: repo, facts: SHIP });
  assert.equal(on.status, 0, on.stderr);
  const off = run(['commit-and-push', '--branch', 'feat/nope', '--json'], { cwd: repo, facts: SHIP, seams: false });
  assert.equal(off.status, 1, off.stderr);
  assert.match(off.stderr, /feat\/nope/);
  assert.equal(off.stdout, '');
  const warns = off.stderr.split('\n').filter((l) => /--facts/.test(l) && /SHIP_ASK_TEST/.test(l));
  assert.equal(warns.length, 1, off.stderr);
  const d = await loadStore();
  const saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = off.storeFile;
  try {
    assert.deepEqual(d.offerList(), [], 'no offer is written from ignored facts');
  } finally {
    if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  }
});

test('SA12: statusScriptOf honours SHIP_ASK_STATUS_SCRIPT only in test mode (breaks if the gate is removed)', async () => {
  const m = await load();
  const real = m.statusScriptOf({});
  assert.match(real, /review-status\.mjs$/);
  assert.equal(m.statusScriptOf({ SHIP_ASK_STATUS_SCRIPT: 'C:/x/fake.mjs', SHIP_ASK_TEST: '1', CCV3_DECISIONS_FILE: path.join(os.tmpdir(), 'x-decisions.json') }), 'C:/x/fake.mjs');
  assert.equal(m.statusScriptOf({ SHIP_ASK_STATUS_SCRIPT: 'C:/x/fake.mjs' }), real);
  assert.equal(m.statusScriptOf({ SHIP_ASK_STATUS_SCRIPT: 'C:/x/fake.mjs', SHIP_ASK_TEST: '0' }), real);
});

test('SA13: SHIP_ASK_TEST=1 alone, with no temp CCV3_DECISIONS_FILE or the real default store, leaves the seams off (breaks if the store check is removed)', async () => {
  const m = await load();
  const d = await loadStore();
  const real = m.statusScriptOf({});
  const fake = { SHIP_ASK_STATUS_SCRIPT: 'C:/x/fake.mjs', SHIP_ASK_TEST: '1' };
  assert.equal(m.statusScriptOf(fake), real, 'no CCV3_DECISIONS_FILE');
  assert.equal(m.statusScriptOf({ ...fake, CCV3_DECISIONS_FILE: '' }), real, 'empty CCV3_DECISIONS_FILE');
  assert.equal(m.statusScriptOf({ ...fake, CCV3_DECISIONS_FILE: d.decisionsPath({}) }), real, 'the default real store path');
  // The CLI: facts are ignored, the real path runs, and it writes no offer to the real store.
  const repo = temp('shipask-nostore-');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const facts = path.join(repo, 'facts.json');
  writeFileSync(facts, JSON.stringify(SHIP));
  const env = { ...process.env, SHIP_ASK_TEST: '1' };
  delete env.CCV3_DECISIONS_FILE;
  const r = spawnSync(process.execPath, [SCRIPT, 'commit-and-push', '--branch', 'feat/nope', '--json', '--facts', facts], { cwd: repo, encoding: 'utf8', env });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.split('\n').filter((l) => /--facts/.test(l) && /SHIP_ASK_TEST/.test(l)).length, 1, r.stderr);
});

test('SA10: the store key of a PR is the same repo string the engine uses', async () => {
  const d = await loadStore();
  assert.equal(d.decisionKey({ pr: 1 }), `${DEFAULT_REPO}#1`);
  assert.equal(d.decisionKey({ branch: 'b' }), `${DEFAULT_REPO}@b`);
});

// ---- card coord-config-nomain-cap0: the cap ship-ask shows (cap-override question, open-pr "up to $X CLI") is the cap pre-pr enforces ----
const gitQuiet = (dir, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
function capFixture({ mainText, branchText }) {
  const dir = temp('shipask-cap-');
  gitQuiet(dir, 'init', '-q');
  if (mainText !== null) {
    writeFileSync(path.join(dir, 'review-router.config.json'), mainText);
    gitQuiet(dir, 'add', 'review-router.config.json');
    gitQuiet(dir, 'commit', '-q', '-m', 'main config');
    gitQuiet(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  }
  if (branchText !== null) writeFileSync(path.join(dir, 'review-router.config.json'), branchText);
  return dir;
}
const capJson = (cap) => JSON.stringify({ coderabbit: { cli_daily_cap_usd: cap } });

test('SC1: stricterCapOf is cap 0 with no fork/main ref and no local main ref, whatever the checkout cap says', async () => {
  const withCap = capFixture({ mainText: null, branchText: capJson(6) });
  const noKey = capFixture({ mainText: null, branchText: '{}' });
  try {
    const m = await load();
    assert.equal(m.stricterCapOf(withCap), 0);
    assert.equal(m.stricterCapOf(noKey), 0);
  } finally { rmSync(withCap, { recursive: true, force: true }); rmSync(noKey, { recursive: true, force: true }); }
});

test('SC2: stricterCapOf keeps today rule with a fork/main ref (main 3 over branch 6 gives 3) and is null for an unreadable checkout file', async () => {
  const over = capFixture({ mainText: capJson(3), branchText: capJson(6) });
  const bad = capFixture({ mainText: capJson(3), branchText: '{bad' });
  try {
    const m = await load();
    assert.equal(m.stricterCapOf(over), 3);
    assert.equal(m.stricterCapOf(bad), null, 'an unreadable config is an unknown cap, as before');
  } finally { rmSync(over, { recursive: true, force: true }); rmSync(bad, { recursive: true, force: true }); }
});

// ---- card coord-shipask-cap-unknown: an unreadable CLI cap says so, and the next step is named as pre-pr really runs it ----
// How the unit can fail, and the test that catches it:
//   capStateOf blurs a missing config, a missing cap key and a known cap                                                -> SK1
//   "CLI cost unknown" sits next to a description that says the review is free (the old text)                           -> SK2, SK3
//   Stop here is not first where pre-pr cannot run a CLI review (config, ledger), or is first where it can (no key)      -> SK2, SK3, SK4
//   the per-file price is a typed literal, not CR_CENTS_PER_FILE of pre-pr.mjs                                          -> SK4
//   a known cap changes text                                                                                             -> SK5
//   a new sentence is over 20 words, a label holds a path, a question is over 3 lines                                    -> SK6
//   the cap-override question offers a USD lift that lifts nothing without saying so                                     -> SK7
//   the real gather path (an unreadable config file in a repo) still prints the old text                                 -> SK8
const NO_CAP = { ...OPEN, stampHead: null, capLeftUsd: null };
const sentencesOf = (text) => String(text).split(/(?<=[.?!])\s+|\n/).map((s) => s.trim()).filter(Boolean);

test('SK1: capStateOf names the three states: unreadable config, no cap key, a known cap (no main ref is cap 0)', async () => {
  const bad = capFixture({ mainText: capJson(3), branchText: '{bad' });
  const noKey = capFixture({ mainText: '{}', branchText: '{}' });
  const known = capFixture({ mainText: capJson(3), branchText: capJson(6) });
  const noRef = capFixture({ mainText: null, branchText: capJson(6) });
  try {
    const m = await load();
    assert.equal(m.capStateOf(bad).kind, 'config');
    assert.equal(m.capStateOf(bad).cap, null);
    assert.deepEqual(m.capStateOf(noKey), { kind: 'no-key', cap: null });
    assert.deepEqual(m.capStateOf(known), { kind: 'known', cap: 3 });
    assert.deepEqual(m.capStateOf(noRef), { kind: 'known', cap: 0 });
    assert.equal(m.stricterCapOf(bad), null);
  } finally { for (const d of [bad, noKey, known, noRef]) rmSync(d, { recursive: true, force: true }); }
});

test('SK2: an unreadable config puts Stop here first, says the config cannot be read, and never calls the review free', async () => {
  const m = await load();
  const s = m.rerunPrePrSpec({ ...NO_CAP, capWhy: 'config' });
  assert.equal(s.options[0].label, 'Stop here (Recommended)');
  assert.match(s.question, /review config cannot be read/);
  assert.match(s.options[1].label, /^Re-run pre-pr anyway$/);
  assert.match(s.options[1].description, /stops at the config read/);
  assert.match(s.options[1].description, /no CLI review/i);
  assert.doesNotMatch(JSON.stringify(s), /CLI cost unknown|free inside/);
});

test('SK3: an unreadable ledger puts Stop here first, says the ledger cannot be read, and says the CLI step fails', async () => {
  const m = await load();
  const s = m.rerunPrePrSpec({ ...NO_CAP, capWhy: 'ledger' });
  assert.equal(s.options[0].label, 'Stop here (Recommended)');
  assert.match(s.question, /paid CLI ledger cannot be read/);
  assert.match(s.options[1].description, /CLI step fails/);
  assert.doesNotMatch(JSON.stringify(s), /CLI cost unknown|free inside/);
  assert.doesNotMatch(JSON.stringify(s), /delete/i, 'deleting the ledger resets the spend and bypasses the cap');
});

test('SK4: no cap key keeps Re-run first, says no daily cap is set, and prices a file from CR_CENTS_PER_FILE of pre-pr.mjs', async () => {
  const m = await load();
  const { CR_CENTS_PER_FILE } = await import(pathToFileURL(path.join(HERE, 'pre-pr.mjs')).href);
  const s = m.rerunPrePrSpec({ ...NO_CAP, capWhy: 'no-key' });
  assert.equal(s.options[0].label, 'Re-run pre-pr (no daily CLI cap set) (Recommended)');
  assert.match(s.options[0].description, /No daily cap applies/);
  assert.ok(s.options[0].description.includes(`$${(CR_CENTS_PER_FILE / 100).toFixed(2)} a file`), s.options[0].description);
  assert.doesNotMatch(JSON.stringify(s), /CLI cost unknown|free inside/);
});

test('SK5: a known cap keeps the old text', async () => {
  const m = await load();
  const s = m.rerunPrePrSpec({ ...OPEN, stampHead: null, capLeftUsd: 3 });
  assert.equal(s.options[0].label, 'Re-run pre-pr (up to $3.00 CLI) (Recommended)');
  assert.match(s.options[0].description, /free inside the hourly allowance/);
});

test('SK6: each new text fits the question rules: 3 lines, 20 words a sentence, no path in a label', async () => {
  const m = await load();
  for (const why of ['config', 'ledger', 'no-key']) {
    const s = m.rerunPrePrSpec({ ...NO_CAP, capWhy: why });
    assert.ok(s.question.split('\n').length <= 3, `${why}: lines`);
    for (const t of [s.question, ...s.options.map((o) => o.description)]) {
      for (const sentence of sentencesOf(t)) assert.ok(sentence.split(/\s+/).length < 20, `${why}: long sentence: ${sentence}`);
    }
    for (const o of s.options) assert.doesNotMatch(o.label, /[\\/]|\.mjs|\.json/, `${why}: path in label`);
    assert.equal(s.options.filter((o) => o.label.includes('(Recommended)')).length, 1);
  }
});

test('SK7: the cap-override question says the USD flag lifts nothing while the cap is unknown or unset, and names an unreadable config', async () => {
  const m = await load();
  const base = { branch: 'feat/x', head: HEAD, usd: 6, extraRun: false, total: 1, cap: null, files: 2, estimateUsd: 0.5 };
  const noKey = m.capOverrideSpec({ ...base, capWhy: 'no-key' });
  const config = m.capOverrideSpec({ ...base, capWhy: 'config' });
  assert.match(noKey.question, /The USD flag lifts nothing without a cap\./);
  assert.match(noKey.options[1].description, /USD flag changes nothing/);
  assert.match(config.question, /cannot be read/);
  assert.ok(config.question.split('\n').length <= 3 && noKey.question.split('\n').length <= 3);
  const run = m.capOverrideSpec({ ...base, usd: null, extraRun: true, capWhy: 'no-key' });
  assert.doesNotMatch(run.question, /lifts nothing/);
  const known = m.capOverrideSpec({ ...base, cap: 3 });
  assert.doesNotMatch(known.question, /lifts nothing/);
});

test('SK8: the real gather path in a repo with an unreadable config prints the Stop-here question', () => {
  const repo = temp('shipask-cfg-');
  try {
    const gitIn = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
    gitIn('init', '-q', '-b', 'feat/cap');
    writeFileSync(path.join(repo, 'a.txt'), '1\n');
    gitIn('add', 'a.txt');
    gitIn('commit', '-q', '-m', 'one');
    writeFileSync(path.join(repo, 'review-router.config.json'), '{bad');
    const r = run(['open-pr', '--branch', 'feat/cap', '--json'], { cwd: repo });
    assert.equal(r.status, 0, r.stderr);
    const q = JSON.parse(r.stdout);
    assert.equal(q.options[0].label, 'Stop here (Recommended)');
    assert.match(q.question, /review config cannot be read/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// ---- card coord-cap-unreadable-agree: a bad checkout config and a readable fork/main. pre-pr stops; cr-fix runs under main's cap; ship-ask says both ----
// How the unit can fail, and the test that catches it:
//   crFixCap differs from the cap real cr-fix applies (main cap, 0 for an unreadable or missing main, none for a main with no key)  -> SG1, SG2
//   stricterCapOf (the cap pre-pr enforces) stops being null on a bad checkout                                                       -> SC2, SG1
//   the cap-override text names one script, or says the tap lifts something for pre-pr, or runs over 20 words a sentence              -> SG3
//   a known cap gets the cr-fix sentence                                                                                              -> SG3
//   the real gather path (bad checkout file, fork/main cap 3) does not print the main cap                                           -> SG4
const MAIN_KINDS = ['cap3', 'nokey', 'unreadable', 'noref'];
const CRFIX_CAP_OF = { cap3: 3, nokey: null, unreadable: 0, noref: 0 };
function badCheckout(mainKind) {
  const dir = temp('shipask-badcfg-');
  const gitIn = (...a) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
  gitIn('init', '-q', '-b', 'feat/cap');
  writeFileSync(path.join(dir, 'a.txt'), '1\n');
  gitIn('add', 'a.txt');
  if (mainKind === 'cap3' || mainKind === 'nokey') {
    writeFileSync(path.join(dir, 'review-router.config.json'), mainKind === 'cap3' ? capJson(3) : '{}');
    gitIn('add', 'review-router.config.json');
  }
  gitIn('commit', '-q', '-m', 'one');
  if (mainKind !== 'noref') gitIn('update-ref', 'refs/remotes/fork/main', 'HEAD');
  writeFileSync(path.join(dir, 'review-router.config.json'), '{bad');
  return dir;
}

test('SG1: a bad checkout keeps stricterCapOf null (pre-pr stops) and adds the cr-fix cap: main 3, no key none, an unreadable or missing main 0', async () => {
  const m = await load();
  for (const kind of MAIN_KINDS) {
    const dir = badCheckout(kind);
    try {
      const s = m.capStateOf(dir);
      assert.equal(s.kind, 'config', kind);
      assert.equal(s.cap, null, kind);
      assert.equal(s.crFixCap, CRFIX_CAP_OF[kind], kind);
      assert.equal(m.stricterCapOf(dir), null, `${kind}: the cap pre-pr enforces stays unknown`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('SG2: crFixCap is the cap real crFix applies: its refusal names the same number, and with no cap it reaches GitHub', async () => {
  const m = await load();
  const { crFix } = await import(pathToFileURL(path.join(HERE, 'cr-fix.mjs')).href);
  for (const kind of MAIN_KINDS) {
    const dir = badCheckout(kind);
    try {
      let ghCalls = 0;
      const gh = () => { ghCalls += 1; throw new Error('stub gh'); };
      const r = await crFix({ pr: 1, cwd: dir, capOverride: { usd: 0 } }, { gh, ledgerPath: path.join(dir, 'ledger.jsonl') });
      const want = CRFIX_CAP_OF[kind];
      assert.equal(m.capStateOf(dir).crFixCap, want, `${kind}: ship-ask names the cap cr-fix applies`);
      if (want === null) {
        assert.ok(ghCalls >= 1, `${kind}: with no cap the run goes on to GitHub`);
        assert.doesNotMatch(String(r.reason), /must be above|cli-cap/, kind);
      } else {
        assert.equal(ghCalls, 0, `${kind}: the refusal comes before any GitHub call`);
        assert.match(String(r.reason), new RegExp(`must be above the config cap ${want} `), `${kind}: ${r.reason}`);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('SG3: the cap-override question on a bad checkout names both scripts, with one sentence for each main case, and a known cap has none', async () => {
  const m = await load();
  const base = { branch: 'feat/x', head: HEAD, usd: 6, extraRun: false, total: 1, cap: null, files: 2, estimateUsd: 0.5, capWhy: 'config' };
  const want = {
    cap3: /cr-fix runs under the main cap \$3\.00/,
    nokey: /cr-fix runs with no cap, as main sets none/,
    unreadable: /cr-fix cannot read the main config, so its cap is \$0\.00/,
    noref: /cr-fix has no main config to compare, so its cap is \$0\.00/,
  };
  const src = { cap3: 'fork-main', nokey: 'fork-main', unreadable: 'fork-main-unreadable', noref: 'none' };
  for (const kind of MAIN_KINDS) {
    const s = m.capOverrideSpec({ ...base, crFixCap: CRFIX_CAP_OF[kind], mainSource: src[kind] });
    assert.match(s.question, want[kind], kind);
    assert.match(s.question, /pre-pr stops at its config read, so the tap lifts nothing for pre-pr\./, kind);
    assert.ok(s.question.split('\n').length <= 3, `${kind}: lines`);
    for (const sentence of sentencesOf(s.question)) assert.ok(sentence.split(/\s+/).length < 20, `${kind}: long sentence: ${sentence}`);
  }
  const known = m.capOverrideSpec({ ...base, capWhy: 'known', cap: 3 });
  assert.doesNotMatch(known.question, /cr-fix/);
  const plain = m.capOverrideSpec({ ...base, capWhy: 'no-key' });
  assert.doesNotMatch(plain.question, /cr-fix/);
});

test('SG4: the real gather path with a bad checkout file and a fork/main cap of 3 prints the main cap and both scripts', () => {
  const dir = badCheckout('cap3');
  try {
    const r = run(['cap-override', '--branch', 'feat/cap', '--usd', '6', '--json'], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    const q = JSON.parse(r.stdout).question;
    assert.match(q, /cr-fix runs under the main cap \$3\.00/);
    assert.match(q, /pre-pr stops at its config read/);
    assert.doesNotMatch(q, /The USD flag lifts nothing without a cap/, 'cr-fix has a cap, so the USD flag acts for it');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- card tooling-quick-wins-1127, fix 1: an answer the hook must record is never asked without --json ----
// Fault: PR 759 (2026-11-27). The text form joins header and question ("Land: Why: ..."). The AskUserQuestion hook records a tap only on the
// exact stored spec, so a text-form ask recorded nothing and the land refused. Without --json the script now refuses and writes no offer.
const NO_JSON_STEPS = [
  ['land', '--pr', '5'], ['paid-round', '--pr', '5'], ['open-pr', '--branch', 'feat/x'], ['commit-and-push', '--branch', 'feat/x'],
  ['cli-skip', '--branch', 'feat/x'], ['cap-override', '--branch', 'feat/x', '--extra-run'],
];

test('SX1: every step without --json exits 2 with one line that says to pass --json, and writes no offer', async () => {
  const d = await loadStore();
  for (const args of NO_JSON_STEPS) {
    const r = run(args, { facts: LAND });
    assert.equal(r.status, 2, `${args[0]}: ${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', `${args[0]}: nothing printed to stdout`);
    const lines = r.stderr.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, `${args[0]}: one line on stderr`);
    assert.match(lines[0], /pass --json/);
    process.env.CCV3_DECISIONS_FILE = r.storeFile;
    assert.deepEqual(d.offerList(), [], `${args[0]}: no offer written`);
  }
});

test('SX2: --text prints the human text, writes no offer, and its last line says no tap can be recorded from it', async () => {
  const d = await loadStore();
  const r = run(['land', '--pr', '349', '--text'], { facts: LAND });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Land: /m, 'the text form is printed');
  const lines = r.stdout.trim().split(/\r?\n/);
  assert.match(lines[lines.length - 1], /no tap can be recorded from this text/);
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  assert.deepEqual(d.offerList(), [], 'a text view writes no offer');
});

test('SX3: --text and --json together are a usage error (exit 2) and write no offer', async () => {
  const d = await loadStore();
  const r = run(['land', '--pr', '349', '--json', '--text'], { facts: LAND });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /--text and --json/);
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  assert.deepEqual(d.offerList(), []);
});

test('SX4: --json is unchanged: it prints the spec as one JSON object and writes the offer', async () => {
  const d = await loadStore();
  const r = run(['land', '--pr', '349', '--json'], { facts: LAND });
  assert.equal(r.status, 0, r.stderr);
  const spec = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(spec), ['header', 'question', 'options']);
  process.env.CCV3_DECISIONS_FILE = r.storeFile;
  assert.equal(d.offerList().length, 1);
});

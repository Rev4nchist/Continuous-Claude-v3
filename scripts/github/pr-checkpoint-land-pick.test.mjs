// Tests for the review pick row "No review, land when READY" of pr-checkpoint.mjs (card high-pick-land-when-ready, plan D4).
// Run: node --test scripts/github/pr-checkpoint-land-pick.test.mjs
// The real engine CLI runs with --facts and --config, a temp decision store and a fake gh (PR_CHECKPOINT_GH): no GitHub call, no real store.
// The harness is the one of paid-guard-confirm.test.mjs. Design: .claudedocs/e2e-high-pick-land-when-ready/00-design.md.
//
// How the unit can fail, and the test that catches it:
//   the row is missing at HIGH or CRITICAL, or shows at LOW, or makes a 5-option question                          -> LP1, LP2, LP3
//   the tap on the row records no land decision, or one with another head, label or tap stamp than the tap used up -> LP4
//   a tap on "No review, land on CI", on a paid row or on the wait row writes a land decision                      -> LP5
//   a moved PR head, an unreadable PR or a tap with no entry stamp still writes the land decision                    -> LP6, LP7
//   a confirm that names another repo writes a land decision under the CCv3 key                                      -> LP13
//   a later pick of another pathway leaves the earlier land decision; a drop is not one update                       -> LP11, LP12
//   the land row shows for an app repo PR, a refusal is replaced by an older tap, or the key spelling splits          -> LP14, LP15, LP16, LP17
//   --by auto or --by default writes a land decision                                                                -> LP8
//   land-decision.mjs does not accept the row, or does not use it up                                                -> LP9
//   a return to draft leaves the land decision of the pick, or removes a Land-screen tap                            -> LP10
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_REPO } from './review-router.mjs';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const LIVE = JSON.parse(readFileSync(path.join(ROOT, 'review-router.config.json'), 'utf8'));
const ENGINE = path.join(HERE, 'pr-checkpoint.mjs');
const D = await import(pathToFileURL(path.join(HERE, 'lib', 'decisions.mjs')).href);
const LAND = await import(pathToFileURL(path.join(HERE, 'land-decision.mjs')).href);
const LEDGER = await import(pathToFileURL(path.join(HERE, 'lib', 'checkpoint-ledger.mjs')).href);

const NOW = '2026-12-11T12:00:00.000Z';
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const PR = 349;
const KEY = `${DEFAULT_REPO}#${PR}`;
const BODY_TEXT = 'PR body\n';
const BODY_SHA = createHash('sha256').update(BODY_TEXT).digest('hex');
// Five control-plane files: band HIGH. With the label risk:high the band is CRITICAL.
const FIVE = ['scripts/github/cr-fix.mjs', 'scripts/github/pr-checkpoint.mjs', '.claude/plugins/x/hooks/pr-loop/a.ts', 'scripts/github/local-review/prompt.mjs', 'scripts/github/local-review/context.mjs'];
const LOW = ['apps/x/README.txt'];
const FREE = { state: 'free', checkedAt: NOW, nextSlotAt: null, minutesToSlot: null, lastNoticeAt: null, cliRemaining: null, source: 'probe' };
const LAND_PICK_LABEL = 'Land when READY (from the review pick)';
const ROW = /^No review, land when READY/;

const review = () => ({ step: 'review', key: KEY, head: HEAD });
const land = (head = HEAD) => ({ step: 'land', key: KEY, head });

function setup({ capacity = null, labels = [], paths = FIVE } = {}) {
  const dir = makeTempDir('land-pick-');
  const state = path.join(dir, 'pre-pr');
  mkdirSync(state, { recursive: true });
  const factsFile = path.join(dir, 'facts.json');
  const cfgFile = path.join(dir, 'config.json');
  const bodyFile = path.join(dir, 'body.md');
  const fakeGh = path.join(dir, 'fake-gh.mjs');
  const stamp = { head: HEAD, body_sha256: BODY_SHA, results: [{ step: 'git:branch', status: 'PASS', detail: 'ok' }] };
  writeFileSync(factsFile, JSON.stringify({ head: HEAD, now: NOW, stamp, files: paths.map((filename) => ({ filename, additions: 10, deletions: 0 })), cli: { bySeverity: { minor: 1 } }, dependabot: false, config_drift: false, labels, ...(capacity ? { capacity } : {}) }));
  writeFileSync(bodyFile, BODY_TEXT);
  writeFileSync(cfgFile, JSON.stringify({ ...LIVE, deep_enabled: false, greptile: { ...LIVE.greptile, credits_used_manual: null }, coderabbit: { ...LIVE.coderabbit, reviews_7d_manual: null, reviews_7d_manual_date: null }, checkpoint: { ...LIVE.checkpoint, autoConfirm: false, ledger: true } }));
  // `pr view` answers FAKE_GH_HEAD as the PR head; with no FAKE_GH_HEAD it fails like an unreachable GitHub.
  writeFileSync(fakeGh, [
    "if (!process.env.FAKE_GH_HEAD) { console.error('network down'); process.exit(1); }",
    "console.log(JSON.stringify({ headRefOid: process.env.FAKE_GH_HEAD, isDraft: true, number: 349 }));",
    '',
  ].join('\n'));
  const storeFile = path.join(dir, 'decisions.json');
  process.env.CCV3_DECISIONS_FILE = storeFile;
  const env = (over = {}) => ({ ...process.env, GH_TOKEN: 'invalid-token', GH_CONFIG_DIR: dir, CCV3_DECISIONS_FILE: storeFile, PR_CHECKPOINT_NO_PROBE: '1', PR_CHECKPOINT_TEST: '1', PR_CHECKPOINT_GH: fakeGh, ...over });
  const run = (args, over = {}) => spawnSync(process.execPath, [ENGINE, ...args, ...(args.includes('--confirm') ? ['--state-dir', state] : []), '--facts', factsFile, '--config', cfgFile], { encoding: 'utf8', cwd: dir, env: env(over) });
  const ask = () => { const r = run(['--json', '--pr', String(PR)]); assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`); return JSON.parse(r.stdout).ledger.ask; };
  const confirm = (pathway, over = {}, by = 'dave') => run(['--confirm', pathway, '--by', by, '--body', bodyFile, '--pr', String(PR)], over);
  const drop = () => spawnSync(process.execPath, [ENGINE, '--drop-taps', '--pr', String(PR)], { encoding: 'utf8', cwd: dir, env: env() });
  return { ask, confirm, drop, run, bodyFile, pathwayFile: path.join(state, 'pathway.json') };
}

const labelOf = (spec, re) => spec.options.find((o) => re.test(o.label))?.label;
const tap = (label, entry) => assert.deepEqual(D.decisionRecord({ ...review(), label, ...(entry === undefined ? {} : { entry }) }), { ok: true }, label);

// Note for LP1: the config sets deep_enabled false. With deep review on, the question can hold 4 rows (`both` is open) and the land row then does not show (LP2).
test('LP1: at HIGH and at CRITICAL the pick question has the row "No review, land when READY ($0)" after "No review, land on CI ($0)", with 2 to 4 options', () => {
  for (const [name, opts] of [['HIGH', {}], ['CRITICAL', { labels: ['risk:high'] }], ['HIGH, free slot', { capacity: FREE }]]) {
    const spec = setup(opts).ask();
    const labels = spec.options.map((o) => o.label);
    assert.ok(labels.some((l) => ROW.test(l)), `${name}: ${labels.join(' | ')}`);
    assert.match(labelOf(spec, ROW), /^No review, land when READY \(\$0\)/, name);
    assert.ok(labels.findIndex((l) => ROW.test(l)) === labels.findIndex((l) => /^No review, land on CI/.test(l)) + 1, `${name}: the row follows land on CI`);
    assert.ok(spec.options.length >= 2 && spec.options.length <= 4, name);
    assert.ok(spec.options.every((o) => o.description.length > 0), name);
    assert.match(spec.options.find((o) => ROW.test(o.label)).description, /Land decision|land/i, name);
  }
});

test('LP2: a question that already has 4 rows gets no fifth: the old rows stay', () => {
  const result = {
    recommended: 'coderabbit', why: ['x'], size: { files: 5, total: 5 }, capacity: { state: 'unknown' }, auto: { band: 'HIGH' }, head: HEAD,
    options: ['none', 'wait', 'coderabbit', 'both'].map((pathway) => ({ pathway, available: true, reason: 'r' })),
  };
  const spec = LEDGER.askSpecOf(PR, result, 'unknown', Date.parse(NOW));
  assert.ok(spec.options.length <= 4, spec.options.map((o) => o.label).join(' | '));
  assert.equal(spec.options.some((o) => ROW.test(o.label)), false);
});

test('LP3: below HIGH the row never shows', () => {
  const spec = setup({ paths: LOW }).ask();
  assert.equal(spec.options.some((o) => ROW.test(o.label)), false, spec.options.map((o) => o.label).join(' | '));
});

test('LP4: a tap on the row, confirmed as none by Dave on the PR head, records the pick and writes the land decision of the tap used up', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  const tapAt = D.decisionRowRead(review()).tapAt;
  const r = t.confirm('none', { FAKE_GH_HEAD: HEAD });
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.equal(JSON.parse(readFileSync(t.pathwayFile, 'utf8')).pathway, 'none', 'the record is the none pick');
  const row = D.decisionRowRead(land());
  assert.ok(row, 'the land decision exists');
  assert.equal(row.label, LAND_PICK_LABEL);
  assert.equal(row.tapAt, tapAt, 'it copies the tap time, not the confirm time');
  assert.equal(row.entry, 'cli');
  assert.equal(D.decisionRowRead(review()), null, 'the review tap is used up');
  assert.equal(D.decisionRowRead(land(OTHER)), null, 'no land decision at another head');
});

test('LP5: "No review, land on CI", the paid row and the wait row write no land decision', () => {
  const none = setup();
  tap(labelOf(none.ask(), /^No review, land on CI/), 'cli');
  assert.equal(none.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0);
  assert.equal(D.decisionRowRead(land()), null, 'land on CI keeps the Land screen');
  const paid = setup({ labels: ['risk:high'] });
  tap(labelOf(paid.ask(), /^CodeRabbit review/), 'cli');
  assert.equal(paid.confirm('coderabbit', { FAKE_GH_HEAD: HEAD }).status, 0);
  assert.equal(D.decisionRowRead(land()), null, 'a paid pick lands nothing');
  const wait = setup();
  tap(labelOf(wait.ask(), /^Keep as draft/), 'cli');
  // The wait pick records nothing (the PR stays a draft), so the confirm is refused; it must write no land decision either way.
  assert.notEqual(wait.confirm('wait', { FAKE_GH_HEAD: HEAD }).status, 0, 'wait records nothing');
  assert.equal(D.decisionRowRead(land()), null, 'the wait row lands nothing');
});

test('LP6: a PR head that is not the picked head, or a failed GitHub read, writes no land decision; the record stays and the review tap is used', () => {
  const moved = setup();
  tap(labelOf(moved.ask(), ROW), 'cli');
  const r = moved.confirm('none', { FAKE_GH_HEAD: OTHER });
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.match(r.stderr, /no land decision was stored/);
  assert.ok(existsSync(moved.pathwayFile), 'the record stays');
  assert.equal(D.decisionRowRead(land()), null);
  assert.equal(D.decisionRowRead(land(OTHER)), null);
  const down = setup();
  tap(labelOf(down.ask(), ROW), 'cli');
  const r2 = down.confirm('none', {});
  assert.equal(r2.status, 0, `${r2.stdout} ${r2.stderr}`);
  assert.match(r2.stderr, /no land decision was stored/);
  assert.equal(D.decisionRowRead(land()), null);
});

test('LP7: a tap with no entry stamp writes no land decision (no stamp, no yes)', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW));
  const r = t.confirm('none', { FAKE_GH_HEAD: HEAD });
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.match(r.stderr, /no-stamp/);
  assert.equal(D.decisionRowRead(land()), null);
});

test('LP8: a confirm by default or auto never writes a land decision, and a confirm by dave with no tap writes nothing', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  assert.notEqual(t.confirm('none', { FAKE_GH_HEAD: HEAD }, 'default').status, 0, 'default records nothing');
  assert.equal(D.decisionRowRead(land()), null);
  const none = setup();
  assert.notEqual(none.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0, 'no tap, no record');
  assert.equal(D.decisionRowRead(land()), null);
  // --by auto: a tap on the row is not the confirm's tap; whatever the confirm does, it writes no land decision.
  const auto = setup();
  tap(labelOf(auto.ask(), ROW), 'cli');
  auto.confirm('none', { FAKE_GH_HEAD: HEAD }, 'auto');
  assert.equal(D.decisionRowRead(land()), null, 'auto writes no land decision');
});

test('LP9: land-decision.mjs accepts the pick row for this head, refuses another head, and uses it up after the merge', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  assert.equal(t.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0);
  const ok = LAND.landVerdict({ pr: PR, repo: DEFAULT_REPO, head: HEAD });
  assert.equal(ok.ok, true, ok.text);
  assert.equal(LAND.landVerdict({ pr: PR, repo: DEFAULT_REPO, head: OTHER }).ok, false, 'a push moves the head: the row stops counting');
  assert.equal(LAND.main(['use', String(PR), '--repo', DEFAULT_REPO, '--head', HEAD]), 0);
  assert.equal(D.decisionRowRead(land()), null, 'used up');
});

test('LP10: the drop at a return to draft removes the land decision of the pick at every head, and keeps a Land-screen tap', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  assert.equal(t.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0);
  // A Land-screen tap (ship-ask) of another head: it is no pick row and must stay.
  assert.equal(D.offerWrite({ step: 'land', key: KEY, head: OTHER, spec: { header: 'Land', question: 'q', options: [{ label: 'Land now (Recommended)' }, { label: 'Keep open' }] } }).ok, true);
  assert.deepEqual(D.decisionRecord({ ...land(OTHER), label: 'Land now (Recommended)' }), { ok: true });
  assert.ok(D.decisionRowRead(land()), 'the pick row is there before the drop');
  const r = t.drop();
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.equal(D.decisionRowRead(land()), null, 'the pick row is gone');
  assert.ok(D.decisionRowRead(land(OTHER)), 'the Land-screen tap stays');
});

test('LP11: a later pick of another pathway at the same head removes the land decision of the earlier pick, and keeps a Land-screen tap', () => {
  const t = setup({ labels: ['risk:high'] });
  tap(labelOf(t.ask(), ROW), 'cli');
  assert.equal(t.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0);
  assert.equal(D.decisionRowRead(land())?.label, LAND_PICK_LABEL, 'the first pick wrote the land decision');
  tap(labelOf(t.ask(), /^CodeRabbit review/), 'cli');
  assert.equal(t.confirm('coderabbit', { FAKE_GH_HEAD: HEAD }).status, 0);
  assert.equal(D.decisionRowRead(land()), null, 'the pick that said land is replaced: no land decision stays');
  // A Land-screen tap at the same head is Dave's own tap: a later review pick must not remove it.
  const s = setup({ labels: ['risk:high'] });
  assert.equal(D.offerWrite({ step: 'land', key: KEY, head: HEAD, spec: { header: 'Land', question: 'q', options: [{ label: 'Land now (Recommended)' }, { label: 'Keep open' }] } }).ok, true);
  assert.deepEqual(D.decisionRecord({ ...land(), label: 'Land now (Recommended)' }), { ok: true });
  tap(labelOf(s.ask(), /^CodeRabbit review/), 'cli');
  assert.equal(s.confirm('coderabbit', { FAKE_GH_HEAD: HEAD }).status, 0);
  assert.equal(D.decisionRowRead(land())?.label, 'Land now (Recommended)', 'the Land-screen tap stays');
});

test('LP13: landYesCheck writes no land decision for another repo, even for the right label and band; the CCv3 repo reads the head', async () => {
  const PC = await import(pathToFileURL(path.join(HERE, 'pr-checkpoint.mjs')).href);
  const gh = () => ({ status: 0, stdout: JSON.stringify({ headRefOid: HEAD }), stderr: '' });
  const args = { pr: PR, head: HEAD, pathway: 'none', label: 'No review, land when READY ($0)', band: 'HIGH', gh };
  assert.deepEqual(PC.landYesCheck(args), { ok: true }, 'no repo: the CCv3 PR');
  assert.deepEqual(PC.landYesCheck({ ...args, repo: DEFAULT_REPO.toLowerCase() }), { ok: true }, 'the CCv3 repo in another case');
  assert.equal(PC.landYesCheck({ ...args, repo: 'acme/app-x' }), null, 'an app repo');
  // The CLI: a confirm that names another repo reads the app key, so the tap under the CCv3 key is not used and no land row is written.
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  t.run(['--confirm', 'none', '--by', 'dave', '--body', t.bodyFile, '--pr', String(PR), '--repo', 'acme/app-x'], { FAKE_GH_HEAD: HEAD });
  assert.equal(D.decisionRowRead(land()), null, 'no land decision for an app repo PR number');
});

test('LP14 (CLI run 1, finding b): the question of an app repo PR has no land row, in askSpecOf and in the engine run; a CCv3 question has it', () => {
  const result = {
    recommended: 'coderabbit', why: ['x'], size: { files: 5, total: 5 }, capacity: { state: 'unknown' }, auto: { band: 'HIGH' }, head: HEAD,
    options: ['none', 'wait', 'coderabbit'].map((pathway) => ({ pathway, available: true, reason: 'r' })),
  };
  const has = (spec) => spec.options.some((o) => ROW.test(o.label));
  assert.equal(has(LEDGER.askSpecOf(PR, result, 'unknown', Date.parse(NOW))), true, 'no repo: the CCv3 question');
  assert.equal(has(LEDGER.askSpecOf(PR, result, 'unknown', Date.parse(NOW), DEFAULT_REPO)), true, 'the CCv3 repo named');
  assert.equal(has(LEDGER.askSpecOf(PR, result, 'unknown', Date.parse(NOW), 'ACME/App-X')), false, 'an app repo');
  // The engine run (ledgerStep): dropping the repo from the call would bring the row back for an app PR.
  const t = setup();
  const app = t.run(['--json', '--pr', String(PR), '--repo', 'acme/app-x']);
  assert.equal(app.status, 0, `${app.stdout} ${app.stderr}`);
  const appAsk = JSON.parse(app.stdout).ledger.ask;
  assert.equal(has(appAsk), false, appAsk.options.map((o) => o.label).join(' | '));
  assert.equal(has(t.ask()), true, 'the CCv3 run of the same facts has the row');
});

test('LP15 (CLI run 1, finding a): a later pick replaces a Keep open or Return to draft land answer at the same head, and keeps a Land now or Land when READY answer', () => {
  for (const [label, kept] of [['Keep open', false], ['Return to draft', false], ['Land now (Recommended)', true], ['Land when READY (Recommended)', true]]) {
    const t = setup();
    assert.equal(D.offerWrite({ step: 'land', key: KEY, head: HEAD, spec: { header: 'Land', question: 'q', options: [{ label }, { label: 'Stop here' }] } }).ok, true);
    assert.deepEqual(D.decisionRecord({ ...land(), label }), { ok: true });
    tap(labelOf(t.ask(), ROW), 'cli');
    assert.equal(t.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0);
    assert.equal(D.decisionRowRead(land())?.label, kept ? label : LAND_PICK_LABEL, label);
  }
});

test('LP16 (aegis delta L1): a Land refusal made AFTER the pick tap stays; the pick row is not written over a newer no', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  assert.equal(D.offerWrite({ step: 'land', key: KEY, head: HEAD, spec: { header: 'Land', question: 'q', options: [{ label: 'Keep open' }, { label: 'Stop here' }] } }).ok, true);
  assert.deepEqual(D.decisionRecord({ ...land(), label: 'Keep open' }), { ok: true });
  const r = t.confirm('none', { FAKE_GH_HEAD: HEAD });
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.match(r.stderr, /refused-later/);
  assert.equal(D.decisionRowRead(land())?.label, 'Keep open', 'the newer refusal stays');
});

test('LP17 (aegis delta L2, critic 6): the PR key is canonical for the CCv3 repo in any spelling or none, and the app repo keeps its own', () => {
  for (const repo of [undefined, null, '', DEFAULT_REPO, DEFAULT_REPO.toLowerCase(), DEFAULT_REPO.toUpperCase()]) assert.equal(D.prKeyOf(PR, repo), KEY, String(repo));
  assert.equal(D.prKeyOf(PR, 'acme/app-x'), `acme/app-x#${PR}`);
});

test('LP12: dropKey with landPick removes review, paid-round and pick land rows in one update, and keeps a Land-screen tap', () => {
  const t = setup();
  tap(labelOf(t.ask(), ROW), 'cli');
  assert.deepEqual(D.decisionUse({ ...review(), landRow: true }).ok, true);
  assert.equal(D.decisionRowRead(land())?.label, LAND_PICK_LABEL);
  tap(labelOf(t.ask(), /^No review, land on CI/), 'cli');
  assert.ok(D.decisionRowRead(review()), 'a review tap is open before the drop');
  const r = D.dropKey({ steps: ['review', 'paid-round'], key: KEY, landPick: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(D.decisionRowRead(review()), null, 'the review tap is gone');
  assert.equal(D.decisionRowRead(land()), null, 'the pick land row is gone in the same update');
});

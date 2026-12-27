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
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function setup({ capacity = null, labels = [], paths = FIVE, oneTap = 'shadow' } = {}) {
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
  writeFileSync(cfgFile, JSON.stringify({ ...LIVE, oneTap, deep_enabled: false, greptile: { ...LIVE.greptile, credits_used_manual: null }, coderabbit: { ...LIVE.coderabbit, reviews_7d_manual: null, reviews_7d_manual_date: null }, checkpoint: { ...LIVE.checkpoint, autoConfirm: false, ledger: true } }));
  // `pr view` answers FAKE_GH_HEAD as the PR head; with no FAKE_GH_HEAD it fails like an unreachable GitHub.
  // `pr view --json title` (the PR card, oneTap "on") answers the title of the saved cards, or FAKE_GH_TITLE.
  writeFileSync(fakeGh, [
    "if (process.argv.includes('title')) { console.log(JSON.stringify({ title: process.env.FAKE_GH_TITLE ?? 'the title' })); process.exit(0); }",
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
  const step = () => { const r = run(['--json', '--pr', String(PR)]); assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`); return JSON.parse(r.stdout).ledger; };
  const runIn = (cwd) => spawnSync(process.execPath, [ENGINE, '--json', '--pr', String(PR), '--facts', factsFile], { encoding: 'utf8', cwd, env: env() });
  return { ask, confirm, drop, run, runIn, step, cards: path.join(dir, 'pr-cards'), bodyFile, pathwayFile: path.join(state, 'pathway.json') };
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

// ---- the PR card on this question: oneTap "on" (card prflow-one-tap, PR 2). How it can fail, one row each ----
//   LP18 the question keeps the summary, recommends something, or its offer holds no card      -> the card is not read, or its tree is not written
//   LP19 the land row of the pick has no card, or the review tap stays                         -> runConfirm uses the old use for a card tap
//   LP20 a tap on any row is asked again, because its label is judged against the old labels   -> the check does not know that the question showed a card
//   LP21 the value shadow changes the question, the offer or the land row                      -> the value is not read
//   LP22 landPickFromCard drops a guard of decisionUse, or takes a tap with no card            -> a newer tap or a gone slot is used up
//   LP23 below HIGH, or for an app repo, the review question shows a card                      -> the band or the repo is not read
//   LP24 the reason for a missing card never reaches Dave                                      -> it stands in the text only, which the mod does not show
//   LP25 a pick on a card leaves an older Land yes with another card, or takes a newer one     -> the times are not compared
//   LP26 a branch that sets "on" in its own config file shows a card                           -> the config of the checkout is read
//   LP27 the land starts to read the title, so a new title stops a land that Dave approved     -> the pick or the land asks GitHub for the title
//   LP29 one bad read of the store loses the card of the tap, so the land row names none       -> the question is read more than one time (counsel T2 of the switch)
//   LP30 two file counts stand on one question, or Dave takes each option as a yes to merge   -> the line below the card does not know the card (critic and aegis of the switch)
//   LP28 the brief of the mod stores the tap on a card question a second time                  -> a script changed a label, and brief.ts does not know the new one
const CARD = await import(pathToFileURL(path.join(HERE, 'lib', 'live-card.mjs')).href);
// The band of the five files comes from the live config, so it is read here and not written down: a card for another band is not shown.
const BAND = JSON.parse(setup().run(['--json', '--no-ledger', '--pr', String(PR)]).stdout).auto.band;
const CARD_TEXT = `Approve and merge PR ${PR} at aaaaaaa?\nDoes: It prints one line.\nRisk ${BAND}\nCard made by session 3917a095.`;
const saveCard = (t, over = {}) => CARD.cardTreeOf(CARD.writeLiveCard({ dir: t.cards, pr: PR, head: HEAD, band: BAND, hold: true, prTitle: 'the title', text: CARD_TEXT, writer: '{}', title: '{}', by: '3917a095', ...over }).cardSha256);
const RECOMMENDED = / \(Recommended\)$/;

test('LP18: with the value on and a card at HIGH or CRITICAL, the question starts with the whole card, recommends nothing, puts Keep as draft first, and its offer names the card', () => {
  const t = setup({ oneTap: 'on' });
  const tree = saveCard(t);
  const old = setup().ask();
  process.env.CCV3_DECISIONS_FILE = path.join(t.cards, '..', 'decisions.json');
  const spec = t.ask();
  assert.ok(['HIGH', 'CRITICAL'].includes(BAND), `control: the band of the five files is ${BAND}`);
  assert.ok(spec.question.startsWith(`${CARD_TEXT}\nPR #${PR}, band ${BAND}, 5 files.\n`), spec.question);
  assert.doesNotMatch(`${spec.question}\n${spec.options.map((o) => o.label).join('\n')}`, /recommended/i);
  assert.match(spec.options[0].label, /^Keep as draft/);
  assert.deepEqual(spec.options.map((o) => o.label).sort(), old.options.map((o) => o.label.replace(RECOMMENDED, '')).sort(), 'the rows are the rows of today');
  assert.equal(D.offerRead(review()).tree, tree);
});

test('LP19: the pick "No review, land when READY" on a card gives a land row with the same card; the land needs that card on the disk, also after the value went back', () => {
  const t = setup({ oneTap: 'on' });
  const tree = saveCard(t);
  tap(labelOf(t.ask(), ROW), 'cli');
  const tapAt = D.decisionRowRead(review()).tapAt;
  const r = t.confirm('none', { FAKE_GH_HEAD: HEAD });
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.equal(D.decisionRowRead(review()), null, 'the review tap is used up');
  const row = D.decisionRowRead(land());
  assert.deepEqual([row.label, row.tapAt, row.entry, row.tree], [LAND_PICK_LABEL, tapAt, 'cli', tree]);
  const verdict = () => LAND.landVerdict({ pr: PR, repo: DEFAULT_REPO, head: HEAD });
  assert.equal(verdict().ok, true, verdict().text);
  writeFileSync(path.join(t.cards, `${PR}-${tree.slice('card:'.length)}.txt`), 'another text');
  assert.equal(verdict().ok, false, 'this checkout has oneTap shadow, and the card is still checked');
});

test('LP20: each row of a card question is taken with its label, also when the card is gone, or a new one was saved or refused, between the tap and the second call', () => {
  const labels = setup({ oneTap: 'on' });
  saveCard(labels);
  for (const { label } of labels.ask().options) {
    for (const change of ['none', 'gone', 'newer', 'refused']) {
      const t = setup({ oneTap: 'on' });
      const tree = saveCard(t);
      t.ask();
      assert.equal(D.offerRead(review()).tree, tree, 'control: the question shows the card');
      tap(label, 'cli');
      if (change === 'gone') rmSync(t.cards, { recursive: true });
      if (change === 'refused') CARD.writeRefusal({ dir: t.cards, pr: PR, head: HEAD, by: '3917a095', rules: ['title'] });
      if (change === 'newer') saveCard(t, { text: `${CARD_TEXT}\nnewer`, now: new Date(Date.now() + 60_000) });
      const { state, note } = t.step();
      assert.equal(state, /^Keep as draft/.test(label) ? 'kept-draft' : 'record', `${label}, card ${change}: ${note ?? ''}`);
    }
  }
});

test('LP21: the value shadow with a card on the disk gives the question, the offer and the land row of today', () => {
  const plain = setup();
  const before = plain.ask();
  const t = setup();
  saveCard(t);
  const spec = t.ask();
  assert.deepEqual(spec, before);
  assert.equal(D.offerRead(review()).tree, null);
  tap(labelOf(spec, ROW), 'cli');
  assert.equal(t.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0);
  assert.equal(Object.hasOwn(D.decisionRowRead(land()), 'tree'), false);
});

test('LP22: landPickFromCard takes only the tap that was read: another label, a newer tap, a check that says no, or a tap with no card changes nothing', () => {
  const t = setup({ oneTap: 'on' });
  saveCard(t);
  const label = labelOf(t.ask(), ROW);
  tap(label, 'cli');
  const { at } = D.decisionRowRead(review());
  const good = { key: KEY, head: HEAD, label, at, check: () => true };
  const store = () => { const { decisions, offers, misses } = JSON.parse(readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8')); return { decisions, offers, misses }; };
  const before = store();
  for (const [reason, over] of [['label-changed', { label: 'Keep as draft ($0)' }], ['tap-changed', { at: '2026-01-01T00:00:00.000Z' }], ['slot-changed', { check: () => false }], ['no-decision', { head: OTHER }], ['no-decision', { check: undefined }]]) {
    assert.deepEqual(D.landPickFromCard({ ...good, ...over }), { ok: false, reason });
    assert.deepEqual(store(), before, reason);
  }
  assert.equal(D.landPickFromCard(good).land.ok, true, 'control');
  const none = setup();
  tap(labelOf(none.ask(), ROW), 'cli');
  assert.match(D.landPickFromCard({ ...good, label: D.decisionRowRead(review()).label, at: D.decisionRowRead(review()).at }).reason, /^no-card/);
  assert.ok(D.decisionRowRead(review()), 'a tap with no card stays');
});

test('LP23: the review question shows a card at HIGH and CRITICAL of a CCv3 PR only; a card for another band is not shown', async () => {
  const { reviewCardOf } = await import(pathToFileURL(ENGINE).href);
  const t = setup({ oneTap: 'on' });
  saveCard(t, { band: 'HIGH' });
  const lines = [];
  const of = (band, over = {}) => reviewCardOf({ head: HEAD, auto: { band } }, { pr: PR, configOf: () => ({ oneTap: 'on' }), titleNow: () => 'the title', say: (line) => lines.push(line), ...over });
  assert.equal(of('HIGH').text, CARD_TEXT, 'control');
  for (const band of ['LOW', 'MID', 'ELEVATED', undefined]) assert.equal(of(band), null, String(band));
  assert.equal(of('HIGH', { repo: 'acme/app-one' }), null);
  assert.deepEqual(lines, []);
  assert.equal(of('CRITICAL'), null);
  assert.match(lines[0], /it says band HIGH and the question says CRITICAL/);
});

test('LP24: with the value on and no card, the question is the one of today and its note says why (the mod shows the note, not the text); with a new title the old card is not shown', () => {
  const plain = setup().step();
  assert.equal(Object.hasOwn(plain, 'note'), false, 'control: no note at shadow');
  const t = setup({ oneTap: 'on' });
  const none = t.step();
  assert.deepEqual(none.ask, plain.ask);
  assert.equal(none.note, `The card of PR #${PR} is not shown: no card is saved for this head.`);
  assert.equal(none.text, `${none.note} ${plain.text}`);
  saveCard(t, { prTitle: 'the title before' });
  assert.match(t.step().note, /the title of the PR changed after the card was made/);
  assert.equal(D.offerRead(review()).tree, null);
  // A note that the question has already stays beside the reason: here his tap was made before the PR went back to draft.
  tap(labelOf(t.ask(), ROW), 'cli');
  const again = JSON.parse(t.run(['--json', '--pr', String(PR), '--repick-since', new Date(Date.now() + 60_000).toISOString()]).stdout).ledger;
  assert.match(again.note, /^The card of PR #349 is not shown: [^.]+\. The PR went back to draft\. Your earlier tap was not recorded\.$/);
  assert.ok(again.text.startsWith(again.note), again.text);
});

test('LP26: the value comes from the config that is committed on main: a branch that sets "on" in its own file shows no card, and an old file on the branch hides none', () => {
  for (const [onMain, inBranch] of [['shadow', 'on'], ['on', 'shadow']]) {
    const t = setup();
    const tree = saveCard(t);
    const repo = makeTempDir('land-pick-main-');
    const git = (...a) => { const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    const config = (oneTap) => writeFileSync(path.join(repo, 'review-router.config.json'), JSON.stringify({ ...LIVE, oneTap }));
    git('init', '-q', '-b', 'main');
    config(onMain);
    git('add', '.');
    git('commit', '-q', '-m', 'config');
    git('update-ref', 'refs/remotes/fork/main', 'HEAD');
    config(inBranch);
    // The whole engine, with no --config: that flag would take the place of the config on main.
    const r = t.runIn(repo);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).ledger.state, 'ask', r.stdout);
    assert.equal(D.offerRead(review()).tree, onMain === 'on' ? tree : null, `main ${onMain}, branch ${inBranch}`);
  }
});

test('LP25: a pick on a card takes the place of an older Land yes at this head, so the land checks the card of his last word; a Land yes made after the pick stays', () => {
  for (const [name, landFirst] of [['an older Land yes', true], ['a newer Land yes', false]]) {
    const t = setup({ oneTap: 'on' });
    const tree = saveCard(t);
    const old = CARD.cardTreeOf('0'.repeat(64));
    const landYes = () => {
      assert.equal(D.offerWrite({ ...land(), spec: { header: 'Land', question: 'q', options: [{ label: 'Land now' }, { label: 'Keep open' }] }, tree: old }).ok, true);
      assert.deepEqual(D.decisionRecord({ ...land(), label: 'Land now', entry: 'cli' }), { ok: true });
    };
    const wait = () => { const t0 = Date.now(); while (Date.now() - t0 < 5) { /* two taps have two times */ } };
    const label = labelOf(t.ask(), ROW);
    if (landFirst) { landYes(); wait(); tap(label, 'cli'); } else { tap(label, 'cli'); wait(); landYes(); }
    assert.equal(t.confirm('none', { FAKE_GH_HEAD: HEAD }).status, 0, name);
    const row = D.decisionRowRead(land());
    assert.deepEqual([row.label, row.tree], landFirst ? [LAND_PICK_LABEL, tree] : ['Land now', old], name);
  }
});

test('LP29: a store read that fails in the middle of the confirm never turns the tap on a card into a tap with no card: it is refused, or the card is known', () => {
  const t = setup({ oneTap: 'on' });
  saveCard(t);
  tap(labelOf(t.ask(), ROW), 'cli');
  const seen = [];
  for (let bad = 1; bad <= 4; bad += 1) {
    let reads = 0;
    const read = (name) => (triple) => { reads += 1; return reads === bad ? null : D[name](triple); };
    const d = { ...D, offerRead: read('offerRead'), decisionRead: read('decisionRead'), decisionRowRead: read('decisionRowRead') };
    const check = LEDGER.ledgerConfirmCheck({ pr: PR, repo: DEFAULT_REPO, head: HEAD, pathway: 'none', by: 'dave', d });
    seen.push(check.problem !== null ? 'refused' : check.card === true ? 'card' : 'no card');
  }
  assert.equal(seen.includes('no card'), false, seen.join(', '));
  assert.equal(seen[0], 'refused', 'control: the first read is needed');
  assert.equal(seen.at(-1), 'card', 'control: no read failed');
});

test('LP30: with a card, the line below it counts all files as the card does, and one line says which option approves the merge; with no card the question is the one of today', () => {
  const paths = [...FIVE, 'docs/notes.md'];
  const plain = setup({ paths }).ask().question;
  assert.match(plain, / 5 files\.\n/, 'control: today the docs file is left out');
  assert.doesNotMatch(plain, /approves the merge/);
  const t = setup({ paths, oneTap: 'on' });
  saveCard(t);
  const lines = t.ask().question.split('\n');
  assert.ok(lines.includes(`PR #${PR}, band ${BAND}, 6 files.`), lines.join(' | '));
  assert.ok(lines.includes('Only "No review, land when READY" approves the merge. With another option you get the Land question later.'), lines.join(' | '));
  // Four rows are the limit of a question. When they are taken, the row that approves the merge is not there, and the line must not name it.
  const result = { recommended: 'none', why: ['x'], size: { files: 1, total: 1 }, capacity: { state: 'unknown' }, auto: { band: 'HIGH' }, head: HEAD, options: ['none', 'wait', 'coderabbit', 'both'].map((pathway) => ({ pathway, available: true, reason: 'r' })) };
  const full = LEDGER.askSpecOf(PR, result, 'unknown', Date.parse(NOW), DEFAULT_REPO, [CARD_TEXT], true);
  assert.equal(full.options.some((o) => ROW.test(o.label)), false, 'control: no such row');
  assert.ok(full.question.split('\n').includes('No option here approves the merge. You get the Land question later.'), full.question);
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

test('LP27: a title that is reworded after the pick "No review, land when READY" does not stop the land: the pick approves the code of one commit and the card that Dave read (accepted, 2026-12-24)', () => {
  const t = setup({ oneTap: 'on' });
  const tree = saveCard(t);
  tap(labelOf(t.ask(), ROW), 'cli');
  const r = t.confirm('none', { FAKE_GH_HEAD: HEAD, FAKE_GH_TITLE: 'a new title' });
  assert.equal(r.status, 0, `${r.stdout} ${r.stderr}`);
  assert.equal(D.decisionRowRead(land())?.tree, tree);
  assert.equal(LAND.landVerdict({ pr: PR, repo: DEFAULT_REPO, head: HEAD }).ok, true);
  const fresh = t.run(['--json', '--pr', String(PR)], { FAKE_GH_TITLE: 'a new title' });
  assert.match(JSON.parse(fresh.stdout).ledger.note, /the title of the PR changed after the card was made/, 'control: the new title is there, and the next question does read it');
});

test('LP28: the brief of the mod knows the card questions of both scripts by the first line of the card and by their labels, so it does not store the tap a second time; with one other label or another first line it does', async () => {
  const { landSpec } = await import(pathToFileURL(path.join(HERE, 'ship-ask.mjs')).href);
  const { cardText } = await import(pathToFileURL(path.join(HERE, 'pr-card-lint.mjs')).href);
  const none = { title: '', does: '', effect: '', surfaces: [], renames: [], critical: [], counts: { files: 0, plus: 0, minus: 0, tests: null, checks: { total: 0, green: 0 } }, readAt: NOW, notChecked: '', rollback: '', options: [] };
  assert.equal(cardText({ ...none, pr: PR, head: HEAD, risk: { band: BAND } }).split('\n')[0], CARD_TEXT.split('\n')[0], 'control: the first line of this test is the one that the script writes');
  const t = setup({ oneTap: 'on' });
  saveCard(t);
  const review = t.ask();
  const card = { text: CARD_TEXT, row: { hold: true } };
  const landAsk = (ready) => landSpec({ pr: PR, head: HEAD, ready, reasons: [], card, band: { band: BAND } });
  const asks = [review, landAsk(true), landAsk(false)];
  for (const ask of asks) assert.ok(ask.options.every((o) => !RECOMMENDED.test(o.label)), 'control: no option has the mark that the mod looks for');
  const other = [...asks.map((ask) => ({ ...ask, options: ask.options.map((o, i) => (i === 0 ? { ...o, label: 'Wait' } : o)) })), ...asks.map((ask) => ({ ...ask, question: `Delete the old store?\n${ask.question}` }))];
  // brief.ts is TypeScript, and it imports with no file ending. Node 22.13 needs a flag for the first and a resolver for the second, so a child loads it.
  const child = [
    "import { register } from 'node:module';",
    "register('data:text/javascript,' + encodeURIComponent('export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(\".\")) return next(s + \".ts\", c); throw e; } }'));",
    'const { tapDecisions } = await import(process.argv[1]);',
    'const stored = (q) => tapDecisions({ questions: [{ ...q, multiSelect: false }], answers: { [q.question]: q.options[1].label } });',
    'console.log(JSON.stringify(JSON.parse(process.argv[2]).map(stored)));',
  ].join('\n');
  const brief = pathToFileURL(path.join(ROOT, '.claude', 'plugins', 'ccv3-mods', 'hooks', 'agentic-os', 'brief.ts')).href;
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', child, brief, JSON.stringify([...asks, ...other])], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const stored = JSON.parse(r.stdout);
  assert.deepEqual(stored.slice(0, 3), [[], [], []], 'the decision ledger has these taps already');
  assert.deepEqual(stored.slice(3).map((rows) => rows.length), [1, 1, 1, 1, 1, 1], 'a question with another label or another first line is a question of the model');
});

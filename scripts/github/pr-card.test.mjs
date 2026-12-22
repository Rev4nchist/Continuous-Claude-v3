// Tests for pr-card.mjs: the one-tap PR card in SHADOW (card prflow-one-tap, part two). It reads GitHub, fills in a card, lints it and saves a row. It asks
// Dave nothing and gates nothing. No network and no model here: `gh` is a fake that answers a path. Run: node --test scripts/github/pr-card.test.mjs
//
// How the card can be wrong, and the row that catches it (written before the code):
//   the flag says "on" (or a typo) and the script acts as if the card were live                       -> PC1
//   a head that is not a full sha, or a file list that GitHub cut short, still gives a card           -> PC2, PC3
//   a rename loses its old name, so the band is too low                                               -> PC4
//   the risk:high label is not read, so the band is too low                                           -> PC5
//   a skipped check counts as green, a running one counts as done, or page 2 of the checks is lost    -> PC6
//   a listed (holdout) PR gets a card, or the refusal prints the id                                   -> PC7
//   the agent writes more than Does and Effect (a band, a count, an option)                           -> PC8
//   the card says a number that GitHub does not have (test counts), or hides a check that is not green -> PC9, PC9b
//   the Rollback line says a revert is enough when the PR changes the database                        -> PC10
//   a HIGH or CRITICAL card offers a Recommended option                                               -> PC11
//   the head moves between the read and the save, and the card is saved as good                       -> PC12
//   a FAIL card is not saved, or a second save rewrites the first row                                 -> PC13
//   the report passes with too few PRs, with the same PR counted twice, or with a card nobody judged  -> PC14, PC15
//   the report passes when a planted wrong card was not caught, or was never made                     -> PC16
//   one wrong fact on a real card does not stop the pass                                              -> PC17
//   a later change to the card files is below HIGH, so it needs no tap of Dave's                      -> PC18
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8'));
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'ab'.repeat(20);
const LISTED = '987654321';
const card = () => import('./pr-card.mjs'); // inside each row, so a missing export fails its own row

const FILES = [
  { filename: 'scripts/github/ship-ask.mjs', status: 'modified', additions: 40, deletions: 5 },
  { filename: 'docs/coordination/standard.md', status: 'modified', additions: 2, deletions: 1 },
];
const check = (name, status = 'completed', conclusion = 'success') => ({ name, status, conclusion });
/** A fake GitHub: `gh(path)` gives the parsed answer. It takes a path and nothing else, so the reader has no way to ask for a write. */
function fakeGh({ pull = {}, files = FILES, checks = [check('hooks'), check('trivy')] } = {}) {
  const page = (list, url) => { const n = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1); return list.slice((n - 1) * 100, n * 100); };
  return (url) => {
    if (url.includes('/check-runs')) return { total_count: checks.length, check_runs: page(checks, url) };
    if (url.includes('/files')) return page(files, url);
    return { number: 42, title: 'ship-ask says why it asks', state: 'open', draft: false, head: { sha: HEAD }, changed_files: files.length, labels: [], ...pull };
  };
}
const gather = async (gh = {}, over = {}) => (await card()).gatherFacts({ pr: 42, repo: REPO, gh: fakeGh(gh), config: CONFIG, listedIds: [LISTED], ...over });
const TEXT = { does: 'When ship-ask asks the Open PR question, it prints one line with the reason.', effect: 'You see why a question comes.' };

const rowsIn = (dir) => readFileSync(path.join(dir, 'cards.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('PC1: only the word shadow turns the card on; "on", a typo and a missing key read as off', async () => {
  const { modeOf } = await card();
  assert.equal(modeOf({ oneTap: 'shadow' }), 'shadow');
  for (const v of ['on', 'Shadow ', true, null, undefined, {}]) assert.equal(modeOf({ oneTap: v }), 'off', String(v));
  assert.equal(modeOf(null), 'off');
});

test('PC2: a head that is not a full 40-character sha gives no facts', async () => {
  await assert.rejects(() => gather({ pull: { head: { sha: HEAD.slice(0, 7) } } }), /head/i);
  await assert.rejects(() => gather({ pull: { head: null } }), /head/i);
});

test('PC3: every page of the file list is read, and a list that is shorter than changed_files gives no facts', async () => {
  const many = Array.from({ length: 130 }, (_, i) => ({ filename: `docs/n${i}.md`, status: 'added', additions: 1, deletions: 0 }));
  assert.equal((await gather({ files: many })).files.length, 130);
  await assert.rejects(() => gather({ pull: { changed_files: 3 } }), /2 of 3/);
});

test('PC4: a rename out of a tap path keeps the HIGH band, because the old name counts too', async () => {
  const renamed = [{ filename: 'docs/old-land-check.md', previous_filename: 'scripts/github/land-recheck.mjs', status: 'renamed', additions: 0, deletions: 0 }];
  assert.equal((await gather({ files: renamed })).band, 'HIGH');
});

test('PC5: the risk:high label of the PR raises the band to CRITICAL', async () => {
  assert.equal((await gather()).band, 'HIGH');
  assert.equal((await gather({ pull: { labels: [{ name: 'risk:high' }] } })).band, 'CRITICAL');
});

test('PC6: a skipped check is left out, a failed or running one is not green, and page 2 counts', async () => {
  const checks = [check('a'), check('b', 'completed', 'skipped'), check('c', 'completed', 'failure'), check('d', 'in_progress', null)];
  assert.deepEqual((await gather({ checks })).checks, { total: 3, green: 1 });
  assert.deepEqual((await gather({ checks: Array.from({ length: 120 }, (_, i) => check(`c${i}`)) })).checks, { total: 120, green: 120 });
  assert.deepEqual((await gather({ checks: [] })).checks, { total: 0, green: 0 });
});

test('PC7: a listed PR gets no facts, and the refusal does not print the id', async () => {
  const { gatherFacts } = await card();
  let err = null;
  try { await gatherFacts({ pr: Number(LISTED), repo: REPO, gh: fakeGh(), config: CONFIG, listedIds: [LISTED] }); } catch (e) { err = e; }
  assert.ok(err instanceof Error, 'a listed PR must be refused');
  assert.ok(!err.message.includes(LISTED), 'the id is never printed');
});

test('PC8: the agent may write Does and Effect only: another key, a missing one or an empty one is refused', async () => {
  const { buildCard } = await card();
  const facts = await gather();
  assert.equal(buildCard({ facts, text: TEXT }).does, TEXT.does);
  for (const bad of [{ ...TEXT, band: 'LOW' }, { does: TEXT.does }, { ...TEXT, effect: '  ' }, null, 'text']) {
    assert.throws(() => buildCard({ facts, text: bad }), /does|effect/i, JSON.stringify(bad));
  }
});

test('PC9: a built card passes the lint with no test counts, and the Not checked line says so', async () => {
  const { buildCard } = await card();
  const { lintCard } = await import('./pr-card-lint.mjs');
  const facts = await gather();
  assert.equal(facts.tests, null, 'GitHub holds no test counts, so none are made up');
  const built = buildCard({ facts, text: TEXT });
  assert.equal(built.counts.tests, null);
  assert.match(built.notChecked, /test counts/i);
  assert.deepEqual(lintCard({ card: built, facts }).fails, []);
});

test('PC9b: checks that are not all green, and a PR with no checks, are named on the Not checked line', async () => {
  const { buildCard } = await card();
  const some = await gather({ checks: [check('a'), check('b', 'in_progress', null)] });
  assert.match(buildCard({ facts: some, text: TEXT }).notChecked, /1 of 2 checks/i);
  assert.match(buildCard({ facts: await gather({ checks: [] }), text: TEXT }).notChecked, /no checks/i);
});

test('PC10: a PR with a migration says that a revert does not undo the database change', async () => {
  const { buildCard } = await card();
  const db = await gather({ files: [{ filename: 'apps/agentic-os/drizzle/0042_x.sql', status: 'added', additions: 3, deletions: 0 }] });
  assert.match(buildCard({ facts: db, text: TEXT }).rollback, /database/i);
  assert.doesNotMatch(buildCard({ facts: await gather(), text: TEXT }).rollback, /database/i);
});

test('PC11: Hold comes first and nothing is Recommended at HIGH and CRITICAL; a LOW card recommends Approve', async () => {
  const { buildCard } = await card();
  const labels = async (gh) => buildCard({ facts: await gather(gh), text: TEXT }).options.map((o) => o.label);
  for (const gh of [{}, { pull: { labels: [{ name: 'risk:high' }] } }]) {
    const l = await labels(gh);
    assert.equal(l[0], 'Hold');
    assert.ok(l.every((x) => !/recommended/i.test(x)), l.join(' | '));
  }
  assert.equal((await labels({ files: [FILES[1]] }))[0], 'Approve and merge (Recommended)');
});

test('PC12: a head that moved after the read is saved as a FAIL with rule L5', async () => {
  const { saveCard } = await card();
  const row = saveCard({ dir: makeTempDir('pr-card-'), facts: await gather(), text: TEXT, headNow: 'cd'.repeat(20) });
  assert.equal(row.lint, 'FAIL');
  assert.deepEqual(row.lintFails, ['L5']);
});

test('PC13: each save adds one row, a FAIL too; no row is rewritten, and the hash binds the text of the card', async () => {
  const { saveCard } = await card();
  const dir = makeTempDir('pr-card-');
  const facts = await gather();
  saveCard({ dir, facts, text: { ...TEXT, effect: 'It also changes scripts/github/land-recheck.mjs for you.' }, headNow: HEAD });
  const first = readFileSync(path.join(dir, 'cards.jsonl'), 'utf8');
  saveCard({ dir, facts, text: TEXT, headNow: HEAD });
  assert.ok(readFileSync(path.join(dir, 'cards.jsonl'), 'utf8').startsWith(first), 'the first row stays byte for byte');
  const rows = rowsIn(dir);
  assert.deepEqual(rows.map((r) => [r.pr, r.head, r.lint, r.lintFails]), [[42, HEAD, 'FAIL', ['L1']], [42, HEAD, 'PASS', []]]);
  assert.notEqual(rows[0].textSha256, rows[1].textSha256);
  assert.notEqual(rows[0].file, rows[1].file, 'the second text does not replace the first');
  assert.ok(rows.every((r) => existsSync(path.join(dir, r.file))), 'the text that the judge reads is on disk');
});

// ---- the report: 20 judged PRs, 0 wrong facts and both planted cards caught (the DONE WHEN of the card) ----

const sha = (i) => i.toString(16).padStart(40, 'a');
const real = (i, over = {}) => ({ pr: i, head: sha(i), planted: null, lint: 'PASS', lintFails: [], ...over });
const said = (i, over = {}) => ({ pr: i, head: sha(i), planted: null, wrongFacts: 0, ...over });
const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
const PLANTED = [real(901, { planted: 'wrong-path', lint: 'FAIL', lintFails: ['L1'] }), real(902, { planted: 'wrong-effect' })];
const PLANTED_SAID = [said(902, { planted: 'wrong-effect', wrongFacts: 1 })];
const good = () => ({ cards: [...range(20).map((i) => real(i)), ...PLANTED], verdicts: [...range(20).map((i) => said(i)), ...PLANTED_SAID] });
const swap = (list, pr, over) => list.map((x) => (x.pr === pr ? { ...x, ...over } : x));

test('PC14: 20 judged PRs with 0 wrong facts and both planted cards caught pass; 19 do not, and one PR counts once', async () => {
  const { reportOf } = await card();
  assert.equal(reportOf(good()).pass, true);
  const g = good();
  assert.equal(reportOf({ ...g, cards: g.cards.filter((c) => c.pr !== 20) }).pass, false, '19 PRs');
  const twice = reportOf({ ...g, cards: [...g.cards.filter((c) => c.pr !== 20), real(1)] });
  assert.deepEqual([twice.pass, twice.judged], [false, 19], 'the same PR and head two times is one card');
  assert.equal(reportOf({ cards: [], verdicts: [] }).pass, false, 'no rows is no pass');
});

test('PC15: a card with no verdict, a verdict for another head, or a card that failed the lint does not count as judged', async () => {
  const { reportOf } = await card();
  const g = good();
  assert.equal(reportOf({ ...g, verdicts: g.verdicts.filter((v) => v.pr !== 7) }).judged, 19);
  assert.equal(reportOf({ ...g, verdicts: swap(g.verdicts, 7, { head: sha(8) }) }).judged, 19);
  assert.equal(reportOf({ ...g, cards: swap(g.cards, 7, { lint: 'FAIL', lintFails: ['L7'] }) }).judged, 19);
});

test('PC16: a planted card that was not caught, or was never made, stops the pass', async () => {
  const { reportOf } = await card();
  const g = good();
  assert.equal(reportOf({ ...g, cards: swap(g.cards, 901, { lint: 'PASS', lintFails: [] }) }).pass, false, 'the lint missed the wrong path');
  assert.equal(reportOf({ ...g, verdicts: swap(g.verdicts, 902, { wrongFacts: 0 }) }).pass, false, 'the judge missed the wrong effect');
  assert.equal(reportOf({ ...g, cards: g.cards.filter((c) => c.pr !== 902) }).pass, false, 'no wrong-effect card was made');
});

test('PC17: one wrong fact on one real card stops the pass, and the report names that PR', async () => {
  const { reportOf } = await card();
  const g = good();
  const r = reportOf({ ...g, verdicts: swap(g.verdicts, 7, { wrongFacts: 1 }) });
  assert.equal(r.pass, false);
  assert.deepEqual(r.wrong, [7]);
});

test('PC18: a later change to the card check or the card writer is HIGH by name (Dave 2026-12-22); a change to its tests is not', async () => {
  const { bandOf } = await import('./review-router.mjs');
  assert.equal(bandOf(['scripts/github/pr-card.test.mjs'], CONFIG).band, 'LOW');
  for (const f of ['scripts/github/pr-card.mjs', 'scripts/github/pr-card-lint.mjs']) {
    const b = bandOf([f], CONFIG);
    assert.equal(b.band, 'HIGH', f);
    assert.deepEqual(b.forceHighFiles, [f]);
    assert.ok(existsSync(path.join(HERE, '..', '..', f)), `${f} is not in the checkout: a dead list entry`);
  }
});

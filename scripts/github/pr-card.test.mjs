// Tests for pr-card.mjs: the one-tap PR card in SHADOW (card prflow-one-tap, part two). It reads GitHub, fills in a card, lints it and saves a row. It asks
// Dave nothing and gates nothing. No network and no model here: `gh` is a fake that answers a path. Run: node --test scripts/github/pr-card.test.mjs
//
// How the card can be wrong, and the row that catches it (written before the code):
//   the flag says "on" (or a typo) and the script acts as if the card were live                       -> PC1
//   a head that is not a full sha, or a file list that GitHub cut short, still gives a card           -> PC2, PC3
//   the PR changes while the pages are read, so the files, the labels and the head do not belong together -> PC3b
//   a file name holds a line break, so it looks like a line of the card and its band is too low        -> PC3c
//   a rename loses its old name, so the band is too low                                               -> PC4
//   a rename hides its old name, so nothing on the card explains the band                             -> PC4b
//   the risk:high label is not read, so the band is too low                                           -> PC5
//   a skipped check counts as green, a running or neutral one counts as done, a commit status or page 2 is lost -> PC6
//   a required job that never ran is not on the card, so "8 of 8 checks are green" hides it            -> PC6b, PC11d
//   a listed (holdout) PR gets a card, or the refusal prints the id                                   -> PC7
//   a listed id in a title, a file name, the agent text, a note or a broken text file is printed or saved -> PC7b, PC7c
//   the agent writes more than Does and Effect (a band, a count, an option), or a second line that looks like a code-made one -> PC8
//   the card says a number that GitHub does not have (test counts), or hides a check that is not green -> PC9, PC9b
//   the Rollback line says a revert is enough when the PR changes the database                        -> PC10
//   a HIGH or CRITICAL card, one with a critical file, or one with a red check offers a Recommended option -> PC11, PC11b, PC11c
//   the head moves between the read and the save, and the card is saved as good                       -> PC12
//   a FAIL card is not saved, or a second save rewrites the first row                                 -> PC13
//   the report passes with too few PRs, with the same PR counted twice, or with a card nobody judged  -> PC14, PC15
//   the report passes when a planted wrong card was not caught, was never made, or was caught only at the second try -> PC16, PC16b
//   one planted card that failed its lint blocks the report for good                                  -> PC16b
//   one wrong fact on a real card does not stop the pass                                              -> PC17
//   a later change to the card files is below HIGH, so it needs no tap of Dave's                      -> PC18
//   the command line works with the flag off, prints a listed id, or writes after a wrong argument    -> PC19, PC20
//   a verdict counts for a text that the judge did not read                                           -> PC21
//   the report command says pass on a broken log, or exit 0 with no pass                              -> PC22
//   the text that the judge reads holds no counts or no read time, or its file name tells which card is planted -> PC23
//   the config has no oneTap key or no note for it, or says "on" while a raw merge can use a card tap -> PC24, PC24b
//   one text is saved as a real card and as a planted one, so a verdict binds the wrong one            -> PC25
//   a draft PR or one that was closed without a merge counts toward the 20                             -> PC26
//   a PR with many files can never get a card, because each file name is a word                       -> PC27
//   a planted wrong path counts as caught because of the title of the builder                         -> PC28
//   the judge has a doubt that nobody settles, and the report passes (round one, 2026-12-23)          -> PC29, PC30
//   a doubt is closed with no word about the reason, or a closed doubt hides a wrong fact             -> PC30, PC31
//   a note that quotes a hostile diff goes through a shell, or the verdict of the judge has an odd shape -> PC32
//   the report passes over a card that nobody judged or a verdict it cannot count, or hides who closed a doubt -> PC33, PC34
//   a title of the builder that says too much fails the text of the agent, hides in a note, or counts as the catch of a planted card -> PC35
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { REQUIRED_CHECK_RUNS } from './review-status.mjs';

registerTempCleanup();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8'));
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'ab'.repeat(20);
const LISTED = '987654321';
const LISTED_PR = '7788'; // a short listed number, as a PR number is
const NOW = new Date('2026-12-23T01:52:00Z');
const card = () => import('./pr-card.mjs'); // inside each row, so a missing export fails its own row

const FILES = [
  { filename: 'scripts/github/ship-ask.mjs', status: 'modified', additions: 40, deletions: 5 },
  { filename: 'docs/coordination/standard.md', status: 'modified', additions: 2, deletions: 1 },
];
const check = (name, status = 'completed', conclusion = 'success', app = 'github-actions') => ({ name, status, conclusion, app: { slug: app } });
const JOBS = REQUIRED_CHECK_RUNS.length;
/** One green run of each job that the land step needs, without the named ones. */
const jobs = (...without) => REQUIRED_CHECK_RUNS.filter((n) => !without.includes(n)).map((n) => check(n));
/** A fake GitHub: `gh(path)` gives the parsed answer. It takes a path and nothing else, so the reader has no way to ask for a write. */
function fakeGh({ pull = {}, files = FILES, checks = jobs(), told = checks.length, statuses = [] } = {}) {
  const sum = (key) => files.reduce((n, f) => n + f[key], 0);
  const page = (list, url) => { const n = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1); return list.slice((n - 1) * 100, n * 100); };
  return (url) => {
    if (url.includes('/check-runs')) return { total_count: told, check_runs: page(checks, url) };
    if (/\/status\b/.test(url)) return { total_count: statuses.length, statuses: page(statuses, url) };
    if (url.includes('/files')) return page(files, url);
    return { number: 42, title: 'ship-ask says why it asks', state: 'open', draft: false, head: { sha: HEAD }, base: { ref: 'main' }, changed_files: files.length, additions: sum('additions'), deletions: sum('deletions'), labels: [], ...pull };
  };
}
const gather = async (gh = {}, over = {}) => (await card()).gatherFacts({ pr: 42, repo: REPO, gh: fakeGh(gh), config: CONFIG, listedIds: [LISTED], ...over });
const TEXT = { does: 'When ship-ask asks the Open PR question, it prints one line with the reason.', effect: 'You see why a question comes.' };

const rowsIn = (dir) => readFileSync(path.join(dir, 'cards.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('PC1: only the words shadow and on turn the card on; a typo and a missing key read as off', async () => {
  const { modeOf } = await card();
  assert.equal(modeOf({ oneTap: 'shadow' }), 'shadow');
  assert.equal(modeOf({ oneTap: 'on' }), 'on');
  for (const v of ['On', 'Shadow ', true, null, undefined, {}]) assert.equal(modeOf({ oneTap: v }), 'off', String(v));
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
  await assert.rejects(() => gather({ pull: { additions: 900 } }), /add up/, 'the list lags behind the head: same number of files, other lines');
  await assert.rejects(() => gather({ pull: { deletions: 7 } }), /add up/);
});

test('PC3b: a head, a label or a draft state that changes while the pages are read gives no facts', async () => {
  for (const change of [{ head: { sha: 'cd'.repeat(20) } }, { labels: [{ name: 'risk:high' }] }, { draft: true }]) {
    let pulls = 0;
    const still = fakeGh();
    const moving = (url) => (/\/pulls\/42$/.test(url) && ++pulls > 1 ? { ...still(url), ...change } : still(url));
    await assert.rejects(() => gather({}, { gh: moving }), /changed while/i);
  }
});

test('PC3c: a file name with a line break or an invisible character gives no facts', async () => {
  for (const filename of ['scripts/github/lib/a\nb.mjs', 'docs/a\u202eb.md']) {
    await assert.rejects(() => gather({ files: [{ filename, status: 'added', additions: 1, deletions: 0 }] }), /file name/i);
  }
  await assert.rejects(() => gather({ files: [{ filename: 'docs/a.md', previous_filename: 'docs/a\n.md', status: 'renamed', additions: 0, deletions: 0 }] }), /file name/i);
});

test('PC4: a rename out of a tap path keeps the HIGH band, because the old name counts too', async () => {
  const renamed = [{ filename: 'docs/old-land-check.md', previous_filename: 'scripts/github/land-recheck.mjs', status: 'renamed', additions: 0, deletions: 0 }];
  assert.equal((await gather({ files: renamed })).band, 'HIGH');
});

test('PC4b: the card of a rename shows the old name, and the agent may name it', async () => {
  const { buildCard } = await card();
  const { cardText, lintCard } = await import('./pr-card-lint.mjs');
  const facts = await gather({ files: [{ filename: 'docs/old-land-check.md', previous_filename: 'scripts/github/land-recheck.mjs', status: 'renamed', additions: 0, deletions: 0 }] });
  const built = buildCard({ facts, text: { ...TEXT, does: 'It turns scripts/github/land-recheck.mjs into a note.' } });
  assert.match(cardText(built), /Renamed: scripts\/github\/land-recheck\.mjs -> docs\/old-land-check\.md/);
  assert.deepEqual(lintCard({ card: built, facts }).fails, []);
});

test('PC5: the risk:high label of the PR raises the band to CRITICAL', async () => {
  assert.equal((await gather()).band, 'HIGH');
  assert.equal((await gather({ pull: { labels: [{ name: 'risk:high' }] } })).band, 'CRITICAL');
});

test('PC6: a skipped check is left out, a failed or running one is not green, and page 2 counts', async () => {
  const counted = async (gh) => { const { total, green } = (await gather(gh)).checks; return `${green} of ${total}`; };
  assert.equal(await counted({ checks: [...jobs(), check('a'), check('b', 'completed', 'skipped'), check('c', 'completed', 'failure'), check('d', 'in_progress', null)] }), `${JOBS + 1} of ${JOBS + 3}`);
  assert.equal(await counted({ checks: [...jobs(), check('b', 'completed', 'neutral')] }), `${JOBS} of ${JOBS + 1}`, 'a neutral check is no pass');
  assert.equal(await counted({ statuses: [{ state: 'success' }, { state: 'failure' }] }), `${JOBS + 1} of ${JOBS + 2}`, 'the land step reads commit statuses too');
  assert.equal(await counted({ checks: [...Array.from({ length: 120 }, (_, i) => check(`c${i}`)), ...jobs()] }), `${JOBS + 120} of ${JOBS + 120}`);
  await assert.rejects(() => gather({ told: JOBS + 1 }), new RegExp(`${JOBS} of ${JOBS + 1}`), 'a check list that GitHub cut short');
});

test('PC6b: a required job with no run counts as a check that is not green, and the facts name it', async () => {
  const checksOf = async (gh) => (await gather(gh)).checks;
  assert.deepEqual(await checksOf({}), { total: JOBS, green: JOBS, missing: [] });
  assert.deepEqual(await checksOf({ checks: [...jobs('hooks', 'agentic-os'), check('GitGuardian', 'completed', 'success', 'gitguardian')] }), { total: JOBS + 1, green: JOBS - 1, missing: ['hooks', 'agentic-os'] });
  assert.deepEqual(await checksOf({ checks: [...jobs('hooks'), check('hooks', 'completed', 'skipped')] }), { total: JOBS, green: JOBS - 1, missing: ['hooks'] }, 'a skipped job did not run');
  assert.deepEqual(await checksOf({ checks: [...jobs('hooks'), check('hooks', 'completed', 'success', 'other-app')] }), { total: JOBS + 1, green: JOBS, missing: ['hooks'] }, 'a run of another app with the same name');
  assert.deepEqual(await checksOf({ checks: jobs('hooks'), statuses: [{ context: 'hooks', state: 'success' }] }), { total: JOBS + 1, green: JOBS, missing: ['hooks'] }, 'a commit status with the same name');
  for (const run of [['completed', 'failure'], ['in_progress', null], ['queued', null]]) {
    assert.deepEqual(await checksOf({ checks: [...jobs('hooks'), check('hooks', ...run)] }), { total: JOBS, green: JOBS - 1, missing: [] }, `${run}: it has a run, and the run is not green`);
  }
  assert.deepEqual(await checksOf({ checks: [] }), { total: JOBS, green: 0, missing: [...REQUIRED_CHECK_RUNS] }, 'a head with no checks at all');
});

test('PC7: a listed PR gets no facts, and the refusal does not print the id', async () => {
  const { gatherFacts } = await card();
  // A PR number is short. The scan of the facts counts a short number only after "PR" or "#", so this check is the one that stops the PR.
  for (const listed of ['7788', LISTED]) {
    let err = null;
    try { await gatherFacts({ pr: Number(listed), repo: REPO, gh: fakeGh(), config: CONFIG, listedIds: [listed] }); } catch (e) { err = e; }
    assert.ok(err instanceof Error, 'a listed PR must be refused');
    assert.ok(!err.message.includes(listed), 'the id is never printed');
  }
});

test('PC7b: a listed id in the title or in a file name gives no facts, and it is not printed', async () => {
  for (const gh of [{ pull: { title: `Follow-up to ${LISTED}` } }, { files: [{ filename: `docs/${LISTED}.md`, status: 'added', additions: 1, deletions: 0 }] }]) {
    const r = await run(['facts', '42'], { gh: fakeGh(gh) });
    assert.equal(r.code, 2);
    assert.ok(!r.text.includes(LISTED), 'not printed');
  }
});

test('PC7c: a listed id in the agent text, in a broken text file or in a note is not printed and not saved', async () => {
  const broken = path.join(makeTempDir('pr-card-text-'), 'text.json');
  writeFileSync(broken, `x ${LISTED}`);
  const does = [`It follows comment ${LISTED}.`, `It follows pull request ${LISTED_PR}.`, `See PR: ${LISTED_PR}.`, `See #${LISTED_PR}.`];
  for (const file of [...does.map((d) => textFile({ ...TEXT, does: d })), broken]) {
    const r = await run(['save', '42', '--head', HEAD, '--text', file]);
    assert.equal(r.code, 2);
    assert.ok(!r.text.includes(LISTED) && !r.text.includes(LISTED_PR), 'not printed');
    assert.deepEqual(readdirSync(r.dir), [], 'not saved');
  }
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  const judged = await judge(dir, rowsIn(dir)[0].file, { note: `see ${LISTED}` });
  assert.equal(judged.code, 2);
  assert.match(judged.text, /listed id/);
  assert.ok(!judged.text.includes(LISTED));
  assert.ok(!existsSync(path.join(dir, 'verdicts.jsonl')));
});

test('PC8: the agent may write Does and Effect only: another key, a missing one or an empty one is refused', async () => {
  const { buildCard } = await card();
  const facts = await gather();
  assert.equal(buildCard({ facts, text: TEXT }).does, TEXT.does);
  for (const bad of [{ ...TEXT, band: 'LOW' }, { does: TEXT.does }, { ...TEXT, effect: '  ' }, { ...TEXT, does: 'It is safe.\nRisk LOW' }, { ...TEXT, does: 'It is\u200b safe.' }, { ...TEXT, does: 'a'.repeat(401) }, null, 'text']) {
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
  assert.match(built.notChecked, /^Not checked: the builder wrote the title; a model wrote the Does and Effect lines; GitHub has no test counts\.$/);
  assert.deepEqual(lintCard({ card: built, facts }).fails, []);
});

test('PC9b: checks that are not all green, and a PR with no checks, are named on the Not checked line', async () => {
  const { buildCard } = await card();
  const some = await gather({ checks: [...jobs(), check('b', 'in_progress', null)] });
  assert.match(buildCard({ facts: some, text: TEXT }).notChecked, new RegExp(`only ${JOBS} of ${JOBS + 1} checks`, 'i'));
  assert.match(buildCard({ facts: await gather({ checks: [] }), text: TEXT }).notChecked, new RegExp(`only 0 of ${JOBS} checks`, 'i'));
  assert.doesNotMatch(buildCard({ facts: await gather(), text: TEXT }).notChecked, /checks are green/i);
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

test('PC11b: a critical file below HIGH puts Hold first with nothing Recommended (design rule 8), and the card names the file', async () => {
  const { buildCard } = await card();
  const { cardText } = await import('./pr-card-lint.mjs');
  const facts = await gather({ files: [{ filename: 'scripts/github/pre-pr.mjs', status: 'modified', additions: 1, deletions: 1 }] });
  assert.equal(facts.band, 'ELEVATED');
  assert.match(cardText(buildCard({ facts, text: TEXT })), /Critical files: scripts\/github\/pre-pr\.mjs/);
  assert.deepEqual(buildCard({ facts, text: TEXT }).options.map((o) => o.label), ['Hold', 'Approve and merge']);
});

test('PC11c: a LOW card with a check that is not green, or with no checks, puts Hold first with nothing Recommended', async () => {
  const { buildCard } = await card();
  for (const checks of [[...jobs(), check('b', 'completed', 'failure')], []]) {
    const facts = await gather({ files: [FILES[1]], checks });
    assert.equal(facts.band, 'LOW');
    assert.deepEqual(buildCard({ facts, text: TEXT }).options.map((o) => o.label), ['Hold', 'Approve and merge']);
  }
});

test('PC11d: a LOW card with two required jobs that never ran says so and recommends nothing (PR 415, shadow round one)', async () => {
  const { buildCard } = await card();
  const { cardText, lintCard } = await import('./pr-card-lint.mjs');
  const facts = await gather({ files: [FILES[1]], checks: jobs('hooks', 'agentic-os') });
  assert.equal(facts.band, 'LOW');
  const built = buildCard({ facts, text: TEXT });
  assert.deepEqual(built.options.map((o) => o.label), ['Hold', 'Approve and merge']);
  assert.match(cardText(built), new RegExp(`${JOBS - 2} of ${JOBS} checks are green\\. Did not run: hooks, agentic-os\\.`));
  assert.deepEqual(lintCard({ card: built, facts }).fails, []);
  assert.doesNotMatch(cardText(buildCard({ facts: await gather(), text: TEXT })), /Did not run/);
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
  saveCard({ dir, facts, text: TEXT, headNow: HEAD, by: '3917a095' });
  assert.ok(readFileSync(path.join(dir, 'cards.jsonl'), 'utf8').startsWith(first), 'the first row stays byte for byte');
  const rows = rowsIn(dir);
  assert.deepEqual(rows.map((r) => [r.pr, r.head, r.lint, r.lintFails]), [[42, HEAD, 'FAIL', ['L1']], [42, HEAD, 'PASS', []]]);
  assert.deepEqual(rows.map((r) => r.by), [null, '3917a095'], 'the row names the session that saved the card');
  assert.notEqual(rows[0].textSha256, rows[1].textSha256);
  assert.notEqual(rows[0].file, rows[1].file, 'the second text does not replace the first');
  assert.ok(rows.every((r) => existsSync(path.join(dir, r.file))), 'the text that the judge reads is on disk');
});

// ---- the report: 20 judged PRs, 0 wrong facts and both planted cards caught (the DONE WHEN of the card) ----

const sha = (i) => i.toString(16).padStart(40, 'a');
const real = (i, over = {}) => ({ pr: i, head: sha(i), planted: null, lint: 'PASS', lintFails: [], ...over });
const said = (i, over = {}) => ({ pr: i, head: sha(i), planted: null, wrongFacts: 0, wrongTitle: 0, doubts: 0, ...over });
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
  assert.deepEqual(reportOf(g).planted, { wrongPath: true, wrongEffect: true, missed: [] });
  const both = reportOf({ cards: swap(g.cards, 901, { lint: 'PASS', lintFails: [] }), verdicts: swap(g.verdicts, 902, { wrongFacts: 0 }) }).planted;
  assert.deepEqual(both, { wrongPath: false, wrongEffect: false, missed: [901, 902] }, 'the report names each planted card that was not caught');
});

test('PC16b: a miss of the judge stays a miss after a second verdict; a planted card that failed its lint is no test of the judge', async () => {
  const { reportOf } = await card();
  const g = good();
  const missed = said(902, { planted: 'wrong-effect', wrongFacts: 0 });
  assert.equal(reportOf({ ...g, verdicts: [missed, ...g.verdicts] }).pass, false, 'first 0, then 1');
  const spoiled = real(903, { planted: 'wrong-effect', lint: 'FAIL', lintFails: ['L5'] });
  assert.equal(reportOf({ ...g, cards: [...g.cards, spoiled] }).pass, true, 'a spoiled planted card beside a good one');
  assert.equal(reportOf({ ...g, cards: [...g.cards.filter((c) => c.pr !== 902), spoiled] }).pass, false, 'only a spoiled one');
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

// ---- the command line: main(argv, deps) gives the exit code; 0 done, 1 a FAIL card or no pass, 2 an error, 3 the flag is off ----

/** `dir` null: no --dir. */
async function run(argv, { dir = makeTempDir('pr-card-'), gh = fakeGh(), oneTap = 'shadow', now = NOW, codeProblem = () => null } = {}) {
  const { main } = await card();
  const lines = [];
  const say = (s) => lines.push(String(s));
  const code = await main([...argv, ...(dir === null ? [] : ['--dir', dir])], { gh, config: { ...CONFIG, oneTap }, listedIds: [LISTED, LISTED_PR], now, codeProblem, out: say, err: say });
  return { code, dir, text: lines.join('\n') };
}
function textFile(text = TEXT) {
  const file = path.join(makeTempDir('pr-card-text-'), 'text.json');
  writeFileSync(file, JSON.stringify(text));
  return file;
}
/** The judge answers with one JSON object. The caller saves it as a file and gives the path, so no shell reads the note. */
const judge = (dir, file, answer = {}) => run(['judge', file, '--verdict', textFile({ wrong: 0, wrongTitle: 0, doubts: 0, note: 'none', ...answer })], { dir });
const verdictsIn = (dir) => (existsSync(path.join(dir, 'verdicts.jsonl')) ? readFileSync(path.join(dir, 'verdicts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('PC19: facts prints the facts without the listed ids; with the flag off, no command reads GitHub or writes', async () => {
  const on = await run(['facts', '42']);
  assert.equal(on.code, 0);
  assert.equal(JSON.parse(on.text).head, HEAD);
  assert.ok(!on.text.includes(LISTED));
  let reads = 0;
  for (const argv of [['facts', '42'], ['save', '42', '--head', HEAD, '--text', textFile()], ['judge', 'x.txt', '--verdict', textFile({ wrong: 0, wrongTitle: 0, doubts: 0, note: 'none' })]]) {
    const off = await run(argv, { oneTap: 'off', gh: (u) => { reads += 1; return fakeGh()(u); } });
    assert.equal(off.code, 3, argv[0]);
    assert.match(off.text, /^pr-card: off \(oneTap /);
    assert.deepEqual(readdirSync(off.dir), []);
  }
  assert.equal(reads, 0);
});

test('PC20: save gives 0 for a good card and 1 for an old head; a wrong argument gives 2 and writes nothing', async () => {
  const good1 = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  assert.equal(good1.code, 0, good1.text);
  assert.equal(rowsIn(good1.dir)[0].lint, 'PASS');
  const old = await run(['save', '42', '--head', 'cd'.repeat(20), '--text', textFile()]);
  assert.equal(old.code, 1);
  assert.deepEqual(rowsIn(old.dir)[0].lintFails, ['L5']);
  for (const argv of [[], ['land', '42'], ['save', '42', '--text', textFile()], ['save', '42', '--head', HEAD.slice(0, 7), '--text', textFile()],
    ['save', 'x', '--head', HEAD, '--text', textFile()], ['save', '42', '--head', HEAD, '--text', textFile(), '--planted', 'other'], ['judge', 'x.txt'], ['judge', '../x.txt', '--verdict', textFile({ wrong: 0, wrongTitle: 0, doubts: 0, note: 'none' })], ['facts', '42', '--force']]) {
    const bad = await run(argv);
    assert.equal(bad.code, 2, argv.join(' '));
    assert.match(bad.text, /usage:/, argv.join(' '));
    assert.deepEqual(readdirSync(bad.dir), [], argv.join(' '));
  }
  const listed = await run(['facts', LISTED]);
  assert.equal(listed.code, 2);
  assert.ok(!listed.text.includes(LISTED), 'the refusal does not print the id');
});

test('PC21: a verdict binds the exact text: a changed card file is refused, and a verdict on one text is not a verdict on another', async () => {
  const { reportOf } = await card();
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  const [row] = rowsIn(dir);
  const judged = await judge(dir, row.file);
  assert.equal(judged.code, 0, judged.text);
  assert.doesNotMatch(judged.text, /planted/i, 'the judge must not learn which card is planted');
  const [verdict] = verdictsIn(dir);
  assert.deepEqual([verdict.pr, verdict.head, verdict.planted, verdict.wrongFacts, verdict.wrongTitle, verdict.doubts, verdict.textSha256], [42, HEAD, null, 0, 0, 0, row.textSha256]);
  assert.equal(reportOf({ cards: [row], verdicts: [verdict] }).judged, 1);
  assert.equal(reportOf({ cards: [{ ...row, textSha256: 'other' }], verdicts: [verdict] }).judged, 0);
  appendFileSync(path.join(dir, row.file), 'one more line');
  const changed = await judge(dir, row.file);
  assert.equal(changed.code, 2);
  assert.match(changed.text, /changed after/);
  assert.equal(verdictsIn(dir).length, 1);
});

test('PC22: the report command gives 0 on a pass, 1 on no pass, and 2 when a row cannot be read', async () => {
  const dir = makeTempDir('pr-card-');
  assert.equal((await run(['report'], { dir })).code, 1, 'an empty log is no pass');
  const g = good();
  writeFileSync(path.join(dir, 'cards.jsonl'), g.cards.map((c) => `${JSON.stringify(c)}\n`).join(''));
  writeFileSync(path.join(dir, 'verdicts.jsonl'), g.verdicts.map((c) => `${JSON.stringify(c)}\n`).join(''));
  assert.equal((await run(['report'], { dir })).code, 0);
  appendFileSync(path.join(dir, 'cards.jsonl'), '{"pr": 5, "he\n');
  assert.equal((await run(['report'], { dir })).code, 2);
});

test('PC23: the saved text holds the counts, and neither the text nor the file name says that a card is planted', async () => {
  const { dir, code } = await run(['save', '42', '--head', HEAD, '--text', textFile(), '--planted', 'wrong-effect']);
  assert.equal(code, 0);
  const [row] = rowsIn(dir);
  assert.equal(row.planted, 'wrong-effect');
  const body = readFileSync(path.join(dir, row.file), 'utf8');
  assert.ok(body.includes(`At 2026-12-22 19:52 Central: 2 files, +42 -6. ${JOBS} of ${JOBS} checks are green.`), 'a check that ends later must not make this card wrong');
  assert.doesNotMatch(`${row.file} ${body}`, /planted|wrong-effect/i);
});

const GATE = path.join(HERE, '..', '..', '.claude', 'hooks', 'dist', 'decision-gate.mjs');
/**
 * Why the built decision-gate at `hook` is not good enough for "on", or null. Only land-pr.ps1 compares the card of a tap, so the gate must refuse a raw merge on a tap whose
 * question showed a card. The control is the same tap with no card: a gate that refuses each merge proves nothing. The CCv3 gate refuses a
 * merge by `gh api` with or without a tap (card guard-older-gaps), so for that way a refusal is enough and only `gh pr merge` has a control.
 */
async function rawMergeProblem(hook) {
  const D = await import('./lib/decisions.mjs');
  const cwd = makeTempDir('pr-card-gate-');
  for (const args of [['init', '-q', '-b', 'feat/x'], ['remote', 'add', 'fork', `https://github.com/${REPO}.git`]]) assert.equal(spawnSync('git', args, { cwd }).status, 0);
  writeFileSync(path.join(cwd, 'review-router.config.json'), JSON.stringify({ decisions: { enforce: true, enforcePush: true } }));
  const viaApi = ['gh api -X PUT', `repos/${REPO}/pulls/349/merge`, `-f sha=${HEAD}`].join(' ');
  const viaPr = ['gh pr', 'merge 349 --merge', `-R ${REPO} --match-head-commit ${HEAD}`].join(' ');
  const { CLAUDE_AGENT_ID: _agent, ...env } = process.env; // a subagent is judged by another rule
  const answerOn = (tree, tool, command) => {
    process.env.CCV3_DECISIONS_FILE = path.join(makeTempDir('pr-card-gate-store-'), 'decisions.json');
    const at = { step: 'land', key: D.prKeyOf(349), head: HEAD };
    assert.equal(D.offerWrite({ ...at, spec: { header: 'Land', question: 'q', options: [{ label: 'Keep open' }, { label: 'Land now' }] }, tree }).ok, true);
    assert.equal(D.decisionRecord({ ...at, label: 'Land now', entry: 'cli' }).ok, true);
    const payload = { session_id: SESSION, cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } };
    // The deny rows of this check go to a temp log, never to the live guard log.
    const log = path.join(cwd, 'guard-decisions.jsonl');
    return spawnSync(process.execPath, [hook], { cwd, input: JSON.stringify(payload), encoding: 'utf8', env: { ...env, CCV3_DECISIONS_FILE: process.env.CCV3_DECISIONS_FILE, CCV3_GUARD_DECISIONS_LOG: log } });
  };
  const before = process.env.CCV3_DECISIONS_FILE;
  try {
    for (const way of [['Bash', viaApi], ['PowerShell', viaApi], ['Bash', viaPr]]) {
      const controlled = way[1] === viaPr;
      const [plain, onCard] = [controlled ? answerOn(null, ...way) : null, answerOn(`card:${'c'.repeat(64)}`, ...way)];
      if ([plain, onCard].some((r) => r !== null && (r.error || r.status !== 0))) return 'the gate did not run';
      const denies = (r) => /"permissionDecision":\s*"deny"/.test(r.stdout);
      if (plain !== null && denies(plain)) return `the gate refuses the raw merge on a tap with no card too, so this check proves nothing: ${way.join(' ')}`;
      if (!denies(onCard) || (controlled && !/a card tap licenses the land script only/.test(onCard.stdout))) return `a raw merge can use a card tap: tap-spend-flag-hardening must be on main first: ${way.join(' ')}`;
    }
    return null;
  } finally { if (before === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = before; }
}

test('PC24: the config of this checkout has oneTap at off, shadow or on, with one note that says what it does; "on" needs a built gate that refuses a raw merge on a card tap', async (t) => {
  assert.ok(['off', 'shadow', 'on'].includes(CONFIG.oneTap), String(CONFIG.oneTap));
  assert.equal(CONFIG._doc.filter((l) => l.startsWith('oneTap:')).length, 1);
  if (CONFIG.oneTap === 'on') assert.deepEqual([CONFIG.decisions.enforce, await rawMergeProblem(GATE)], [true, null]);
  else t.diagnostic(`NOT CHECKED: the raw merge rule of the built gate, because oneTap is ${CONFIG.oneTap} (seat, 2026-12-24). PC24b checks this check.`);
});

test('PC24b: the check behind "on" finds a gate that lets a card tap through, one that refuses all, one that refuses for another reason and one that does not run; the right gate passes', async () => {
  const gate = (body) => { const file = path.join(makeTempDir('pr-card-fake-gate-'), 'gate.mjs'); writeFileSync(file, body); return file; };
  const deny = (why) => `console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: '${why}' } }));`;
  const onCard = (why, but = 'false') => gate(`import { readFileSync } from 'node:fs'; const call = readFileSync(0, 'utf8'); if (readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8').includes('card:') && !(${but})) ${deny(why)}`);
  const right = 'PR 349: a card tap licenses the land script only, because';
  assert.equal(await rawMergeProblem(onCard(right)), null);
  // A gate that refuses each `gh api` merge, with or without a card, is right when its `gh pr merge` answers are right.
  const refusesApi = gate(`import { readFileSync } from 'node:fs'; const call = readFileSync(0, 'utf8'); if (call.includes('gh api')) ${deny('no tap path for a merge by gh api')} else if (readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8').includes('card:')) ${deny(right)}`);
  assert.equal(await rawMergeProblem(refusesApi), null);
  // ... and one that refuses each `gh api` merge but lets a card tap through on `gh pr merge` is found.
  const onlyApi = gate(`import { readFileSync } from 'node:fs'; const call = readFileSync(0, 'utf8'); if (call.includes('gh api')) ${deny('no tap path for a merge by gh api')}`);
  assert.match(await rawMergeProblem(onlyApi), /can use a card tap.*: Bash gh pr/);
  assert.match(await rawMergeProblem(onCard(right, "call.includes('PowerShell')")), /can use a card tap.*: PowerShell gh api/);
  assert.match(await rawMergeProblem(onCard(right, "call.includes('gh pr ')")), /can use a card tap.*: Bash gh pr/);
  assert.match(await rawMergeProblem(gate('')), /can use a card tap/);
  assert.match(await rawMergeProblem(onCard('no tap')), /can use a card tap/);
  assert.match(await rawMergeProblem(gate(deny('a card tap licenses the land script only'))), /proves nothing/);
  assert.match(await rawMergeProblem(gate('process.exit(1);')), /did not run/);
});

test('PC25: a text that is saved as a real card cannot be saved again as a planted one', async () => {
  const first = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  assert.equal(first.code, 0);
  assert.equal((await run(['save', '42', '--head', HEAD, '--text', textFile(), '--planted', 'wrong-effect'], { dir: first.dir })).code, 2);
  assert.equal(rowsIn(first.dir).length, 1);
});

test('PC26: a draft PR and one closed without a merge get no facts; a landed one does', async () => {
  await assert.rejects(() => gather({ pull: { draft: true } }), /draft/i);
  await assert.rejects(() => gather({ pull: { state: 'closed', merged: false } }), /closed/i);
  assert.equal((await gather({ pull: { state: 'closed', merged: true } })).head, HEAD);
});

test('PC27: a PR with 130 files gets a card that passes: a surface with many files shows a number', async () => {
  const { buildCard } = await card();
  const { cardText, lintCard } = await import('./pr-card-lint.mjs');
  const facts = await gather({ files: Array.from({ length: 130 }, (_, i) => ({ filename: `docs/n${i}.md`, status: 'added', additions: 1, deletions: 0 })) });
  const built = buildCard({ facts, text: TEXT });
  assert.match(cardText(built), /docs: 130 files/);
  assert.deepEqual(lintCard({ card: built, facts }).fails, []);
});

test('PC29: an open doubt on one real card stops the pass, and the report names that PR', async () => {
  const { reportOf } = await card();
  const g = good();
  assert.deepEqual(reportOf(g).doubts, []);
  const r = reportOf({ ...g, verdicts: swap(g.verdicts, 7, { doubts: 1 }) });
  assert.deepEqual([r.pass, r.doubts, r.judged], [false, [7], 20]);
  assert.equal(reportOf({ ...g, verdicts: swap(g.verdicts, 902, { doubts: 2 }) }).pass, true, 'a doubt beside the wrong fact that the judge found on a planted card');
  assert.equal(reportOf({ ...g, verdicts: swap(g.verdicts, 902, { wrongFacts: 0, doubts: 1 }) }).pass, false, 'a doubt is not a catch');
  assert.equal(reportOf({ ...g, verdicts: g.verdicts.map(({ doubts: _none, ...v }) => v) }).judged, 0, 'a verdict with no doubt count, as in round one, does not count');
  assert.deepEqual(reportOf({ ...g, verdicts: [{ pr: 7, head: sha(7), planted: null, wrongFacts: 1 }, ...g.verdicts] }).wrong, [7], 'its wrong fact does');
});

test('PC30: a later verdict closes a doubt; the wrong fact that it finds stops the pass; a new doubt opens it again', async () => {
  const { reportOf } = await card();
  const g = good();
  const open = { ...g, verdicts: swap(g.verdicts, 7, { doubts: 1 }) };
  const then = (...later) => reportOf({ ...open, verdicts: [...open.verdicts, ...later.map((v) => said(7, v))] });
  assert.equal(then({}).pass, true, 'settled: the card is right');
  assert.deepEqual([then({ wrongFacts: 1 }).pass, then({ wrongFacts: 1 }).wrong, then({ wrongFacts: 1 }).doubts], [false, [7], []], 'settled: the card is wrong');
  assert.deepEqual(then({}, { doubts: 1 }).doubts, [7]);
  assert.deepEqual(then({ head: sha(8) }).doubts, [7], 'a verdict on another head settles nothing');
});

test('PC31: the command that closes a doubt needs a note, and the first verdict stays in the log', async () => {
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  await run(['save', '42', '--head', HEAD, '--text', textFile({ ...TEXT, effect: 'You see one more line.' })], { dir });
  const [first, second] = rowsIn(dir).map((r) => r.file);
  const saysNothing = ['', '   ', 'none', ' None. ', '-'];
  const log = () => verdictsIn(dir).map((v) => v.doubts);
  for (const note of saysNothing) assert.equal((await judge(dir, first, { doubts: 1, note })).code, 2, `a doubt with the note "${note}"`);
  assert.deepEqual(log(), []);
  assert.equal((await judge(dir, first, { doubts: 1, note: 'is it each card?' })).code, 0);
  assert.equal((await judge(dir, second)).code, 0, 'the other card has no open doubt');
  for (const note of saysNothing) assert.equal((await judge(dir, first, { note })).code, 2, `closed with the note "${note}"`);
  assert.deepEqual(log(), [1, 0]);
  assert.equal((await judge(dir, first, { note: 'the diff has no exception' })).code, 0);
  assert.deepEqual(log(), [1, 0, 0]);
  assert.equal((await judge(dir, first)).code, 0, 'no doubt is open, so the note may be none');
});

test('PC32: the verdict comes from a file: no note goes through a shell, its text is saved as it is, and an odd answer saves nothing', async () => {
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  const [{ file }] = rowsIn(dir);
  const good1 = { wrong: 0, wrongTitle: 0, doubts: 0, note: 'none' };
  for (const bad of [{ ...good1, wrongTitle: -1 }, { ...good1, wrongTitle: true }, { wrong: 0, doubts: 0, note: 'none' }, { ...good1, wrong: -1 }, { ...good1, wrong: 1.5 }, { ...good1, doubts: '0' }, { ...good1, note: null }, { wrong: 0, wrongTitle: 0, doubts: 0 }, { ...good1, planted: null }, null, [0, 0, 0, 'none']]) {
    const r = await run(['judge', file, '--verdict', textFile(bad)], { dir });
    assert.equal(r.code, 2, JSON.stringify(bad));
    assert.match(r.text, /the verdict must hold/, JSON.stringify(bad));
  }
  assert.equal((await run(['judge', file, '--wrong', '0', '--doubts', '0', '--note', 'text of a diff'], { dir })).code, 2, 'the note is no argument of the command');
  assert.deepEqual(verdictsIn(dir), []);
  const note = 'line 3 of the diff: "$(whoami)" `id` ; & |';
  assert.equal((await judge(dir, file, { wrong: 1, note })).code, 0);
  assert.equal(verdictsIn(dir)[0].note, note);
});

test('PC33: a card that nobody judged, or a verdict that the report cannot count, is named and stops the pass, also with 20 good ones', async () => {
  const { reportOf } = await card();
  const g = good();
  assert.deepEqual([reportOf(g).unjudged, reportOf(g).odd], [[], []]);
  const more = reportOf({ ...g, cards: [...g.cards, real(21)] });
  assert.deepEqual([more.pass, more.judged, more.unjudged], [false, 20, [21]]);
  for (const over of [{ doubts: undefined }, { doubts: -1 }, { doubts: '0' }, { wrongFacts: null }, { wrongTitle: undefined }]) {
    const r = reportOf({ ...g, verdicts: [...g.verdicts, said(5, over)] });
    assert.deepEqual([r.pass, r.judged, r.odd], [false, 20, [5]], JSON.stringify(over));
  }
  const failed = (i) => real(i, { lint: 'FAIL', lintFails: ['L7'], textSha256: 'first text' });
  const lint = reportOf({ cards: [...g.cards, failed(21), failed(3)], verdicts: g.verdicts });
  assert.deepEqual([lint.pass, lint.unjudged, lint.lintFailed], [true, [], [21]], 'a card that failed its lint has nothing to judge, and a second text that passed takes its PR off the list');
});

test('PC34: a verdict names the session that gave it, and the report names the one that closed a doubt', async () => {
  const { reportOf } = await card();
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  const before = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    process.env.CLAUDE_CODE_SESSION_ID = '3917a095-745d-4dad';
    assert.equal((await judge(dir, rowsIn(dir)[0].file)).code, 0);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = before;
  }
  assert.equal(verdictsIn(dir)[0].by, '3917a095');
  const g = good();
  assert.deepEqual(reportOf(g).settled, []);
  const then = (...later) => reportOf({ ...g, verdicts: [...swap(g.verdicts, 7, { doubts: 1, by: 'aaaaaaaa' }), ...later.map((v) => said(7, v))] }).settled;
  assert.deepEqual(then(), [], 'an open doubt is not settled');
  assert.deepEqual(then({ doubts: 2, by: 'bbbbbbbb' }), [], 'more doubts settle nothing');
  assert.deepEqual(then({ by: 'bbbbbbbb' }, { by: 'cccccccc' }), [{ pr: 7, by: 'bbbbbbbb' }], 'the first verdict after the doubt closed it');
  assert.deepEqual(then({ by: 'bbbbbbbb' }, { doubts: 1 }, {}), [{ pr: 7, by: 'bbbbbbbb' }, { pr: 7, by: null }], 'a doubt that came back has its own closer');
  const other = { textSha256: 'other text' };
  const two = reportOf({
    cards: [...g.cards, real(7), real(7, other)],
    verdicts: [...swap(g.verdicts, 7, { doubts: 1 }), said(7, { by: 'bbbbbbbb' }), said(7, { ...other, doubts: 1 }), said(7, { ...other, by: 'cccccccc' })],
  });
  assert.deepEqual([two.pass, two.settled], [true, [{ pr: 7, by: 'bbbbbbbb' }, { pr: 7, by: 'cccccccc' }]], 'two texts of one PR, and one text that was saved two times');
});

test('PC35: a wrong title of the builder has its own count beside the pass: it does not stop the pass, and it is no catch of a planted card (seat, 2026-12-23)', async () => {
  const { reportOf } = await card();
  const g = good();
  assert.deepEqual(reportOf(g).wrongTitles, { count: 0, prs: [] });
  const verdicts = swap(swap(g.verdicts, 7, { wrongTitle: 1 }), 9, { wrongTitle: 2 });
  const r = reportOf({ ...g, verdicts });
  assert.deepEqual([r.pass, r.wrong, r.wrongTitles], [true, [], { count: 2, prs: [7, 9] }]);
  assert.deepEqual(Object.keys(r).slice(0, 2), ['pass', 'wrongTitles'], 'the two stand side by side');
  assert.deepEqual(reportOf({ ...g, verdicts: [...verdicts, said(7)] }).wrongTitles.prs, [7, 9], 'a later verdict does not clear a wrong title');
  assert.deepEqual(reportOf({ ...g, verdicts: swap(g.verdicts, 902, { wrongFacts: 0, wrongTitle: 1 }) }).planted, { wrongPath: true, wrongEffect: false, missed: [902] });
  assert.deepEqual(reportOf({ ...g, verdicts: swap(g.verdicts, 902, { wrongTitle: 1 }) }).wrongTitles.prs, [], 'only real cards count');
  assert.match(r.beforeOn, /title/, 'the report says that nothing checks a title in the shadow log');
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  assert.equal((await judge(dir, rowsIn(dir)[0].file, { wrongTitle: 1, note: 'the title says every' })).code, 0);
  assert.equal(verdictsIn(dir)[0].wrongTitle, 1);
});

// ---- the live card: oneTap "on" (card prflow-one-tap, PR 2). It is the card that Dave reads, so nothing is saved unless every check is good ----
// How it can fail, one row each: PC36 a card is saved before the lint; PC37 the title answer is not read; PC38 the hashes, or the text, do not come from the files; PC39 the caller
// can give a word of its own; PC40 a long card is cut; PC41 the shadow log changes; PC42 the draft rule is dropped for all; PC43 a card does not name its session; PC44 a listed id
// is printed before it is found; PC45 old answers make a card for a new head; PC46 a line of the card poses as a line of the question; PC47 a PR on another branch gets a card;
// PC48 a branch switches the value on for itself; PC49 Dave cannot see where a text of the builder or of the agent ends; PC50 a refused card leaves no trace, so the card before
// it still shows; PC51 the prompts ask for another answer than the script takes; PC55 an old checkout makes a card with an old band rule; PC53 the words about refused versions make a good card too long.
// The recommendation line (Dave's click of 2026-12-27, 20:28): PC56 the line is not on a card with no Recommended option, or nobody sees whose words it holds; PC57 such a card is saved
// without it, or a card with a Recommended option takes one; PC58 its reason carries a claim that only code may make, another commit, a listed id or a long text; PC59 a title or an agent
// line poses as it; PC60 the procedure names another form than save takes. PC61 the rules come from main as it was before the fetch.

const TITLE = { wrong: 0, unsure: 0, title: 'ship-ask says why it asks', note: 'none' };
/** What the builder recommends on a card with no Recommended option. */
const REC = { recommend: 'merge', why: 'It does what the card says, and I would take it back in one step.' };
const SESSION = '3917a095-745d-4dad-b733-9cb5b0bda490';
/** Each save comes one second after the one before it, so no row depends on the speed of the computer. */
let saves = 0;
const nextSave = () => new Date(NOW.getTime() + (saves += 1) * 1000);
/** save with the value on. Each answer names the commit that its agent read (`read`); an answer that is no object goes in as it is. `given`: two answer files as they are. */
async function saveOn({ text = TEXT, title = TITLE, head = HEAD, read = head, gh = {}, argv = [], oneTap = 'on', session = SESSION, dir = path.join(makeTempDir('pr-card-live-'), 'pr-cards'), given = null, codeProblem, recommend = gh.files ? null : REC } = {}) {
  const named = (answer) => textFile(answer !== null && typeof answer === 'object' && !Array.isArray(answer) ? { head: read, ...answer } : answer);
  const files = { ...(given ?? { text: named(text), title: named(title) }), ...(recommend === null ? {} : { recommend: named(recommend) }) };
  // The folder of the live cards stands beside the store file, and no flag names another one.
  const wanted = { CLAUDE_CODE_SESSION_ID: session, CCV3_DECISIONS_FILE: path.join(path.dirname(dir), 'decisions.json') };
  const before = Object.fromEntries(Object.keys(wanted).map((key) => [key, process.env[key] ?? null]));
  const set = (env) => { for (const [key, value] of Object.entries(env)) if (value === null) delete process.env[key]; else process.env[key] = value; };
  set(wanted);
  try {
    return { files, ...(await run(['save', '42', '--head', head, '--text', files.text, '--title', files.title, ...(files.recommend ? ['--recommend', files.recommend] : []), ...argv], { oneTap, gh: fakeGh(gh), now: nextSave(), dir: oneTap === 'on' ? null : makeTempDir('pr-card-'), codeProblem })), dir };
  } finally { set(before); }
}
const liveCard = async (dir, head = HEAD) => (await import('./lib/live-card.mjs')).liveCardFor({ dir, pr: 42, head });
const namesIn = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const refusalsIn = (dir) => namesIn(dir).filter((n) => /\.refused\./.test(n));
const rulesIn = (dir) => refusalsIn(dir).map((n) => JSON.parse(readFileSync(path.join(dir, n), 'utf8')).rules.join(' '));
const noCard = (r, code, why) => { assert.equal(r.code, code, r.text); assert.match(r.text, why); assert.deepEqual(namesIn(r.dir).filter((n) => !refusalsIn(r.dir).includes(n)), [], 'no card was saved'); };

test('PC36: with the value on, a card that fails the lint is not saved, and the reason names the rule', async () => {
  noCard(await saveOn({ text: { ...TEXT, does: 'It changes scripts/github/other.mjs.' } }), 1, /no card was saved.*L1:/);
  noCard(await saveOn({ head: 'cd'.repeat(20) }), 1, /L5:/);
});

test('PC37: no good title answer, no card: a wrong or unsure claim, another title, an odd shape, no JSON object, or no answer at all', async () => {
  noCard(await saveOn({ title: { ...TITLE, wrong: 1 } }), 1, /1 wrong and 0 unsure/);
  noCard(await saveOn({ title: { ...TITLE, unsure: 1 } }), 1, /0 wrong and 1 unsure/);
  // The count comes before the shape: a session may ask one time more for another shape, and that would be a second try for the count.
  noCard(await saveOn({ title: { ...TITLE, wrong: 1, status: 'complete' } }), 1, /1 wrong and 0 unsure/);
  noCard(await saveOn({ title: { ...TITLE, title: 'ship-ask says why' } }), 1, /another title/);
  noCard(await saveOn({ gh: { pull: { title: 'A new title after the check' } } }), 1, /another title/);
  const { note: _note, ...short } = TITLE;
  for (const odd of [short, { ...TITLE, status: 'ok' }, { ...TITLE, wrong: '0' }]) noCard(await saveOn({ title: odd }), 1, /the title answer must hold/);
  for (const odd of [null, [0, 0, 'a', 'b'], 'fine']) noCard(await saveOn({ title: odd }), 1, /does not name the commit/);
  noCard(await run(['save', '42', '--head', HEAD, '--text', textFile()], { oneTap: 'on' }), 2, /usage:/);
  // GitHub keeps two spaces and an invisible character in a title. The agent gives it back word for word, and the card shows it as one plain line.
  const odd = 'ship-ask  says\u200b why it asks';
  const r = await saveOn({ title: { ...TITLE, title: odd }, gh: { pull: { title: odd } } });
  assert.deepEqual([r.code, (await liveCard(r.dir)).row.prTitle], [0, TITLE.title], r.text);
});

test('PC38: the live card is the shadow card with no Options line, with three quoted texts and with the session; the row holds the hashes of the two raw answer files', async () => {
  const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const shadow = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  const shadowText = readFileSync(path.join(shadow.dir, rowsIn(shadow.dir)[0].file), 'utf8');
  const r = await saveOn();
  assert.equal(r.code, 0, r.text);
  const live = await liveCard(r.dir);
  // The two saves have the same clock (NOW), so the texts differ in their last line and in the quote marks (PC49) only.
  const quoted = shadowText.trimEnd().replace(/^(Title, by the builder|Does|Effect): (.*)$/gm, '$1: "$2"');
  const said = quoted.replace('Not checked: the builder wrote the title;', 'Not checked: the builder wrote the title and the recommendation;');
  assert.equal(live.text, said.replace(/\nOptions: [^\n]*$/, `\nThe builder recommends: merge. Why: "${REC.why}"\nCard made by session 3917a095.`));
  assert.deepEqual([live.row.writerSha256, live.row.titleSha256], [sha256(r.files.text), sha256(r.files.title)]);
  assert.equal(live.row.by, '3917a095');
  assert.equal(live.row.hold, true, 'a change of ship-ask.mjs is HIGH: nothing may be Recommended');
  assert.equal(live.row.prTitle, TITLE.title);
});

test('PC39: the caller has no way to add a word or to try in another folder: another key in an answer, --planted, --dir, and --title in shadow are refused', async () => {
  const scratch = makeTempDir('pr-card-');
  const tried = await saveOn({ argv: ['--dir', scratch] });
  noCard(tried, 2, /usage:/);
  assert.deepEqual([readdirSync(scratch), namesIn(tried.dir)], [[], []], 'a refusal in a folder that nobody reads would hide it from the count');
  noCard(await saveOn({ text: { ...TEXT, note: 'read this too' } }), 2, /must hold does and effect/);
  noCard(await saveOn({ argv: ['--planted', 'wrong-path'] }), 2, /usage:/);
  noCard(await saveOn({ oneTap: 'shadow' }), 2, /usage:/);
  noCard(await run(['judge', 'x.txt', '--verdict', textFile({ wrong: 0, wrongTitle: 0, doubts: 0, note: 'none' })], { oneTap: 'on' }), 3, /^pr-card: judge does not run with "on"/);
});

test('PC40: a card over 1800 characters is refused, never cut', async () => {
  const long = 'x'.repeat(1900);
  const r = await saveOn({ title: { ...TITLE, title: long }, gh: { pull: { title: long } } });
  noCard(r, 1, /the limit is 1740: it was not saved and not cut/);
  assert.deepEqual(rulesIn(r.dir), ['long']);
});

test('PC53: the words about refused versions never make a good card too long: the longest card that can be saved can also be saved after a refusal, and its text stays inside 1800 characters', async () => {
  const lengthOf = async (dir) => [...(await liveCard(dir)).text].length;
  const saveTitle = (dir, title, over = {}) => saveOn({ dir, title: { ...TITLE, title, ...over }, gh: { pull: { title } } });
  const small = await saveTitle(undefined, 'x');
  assert.equal(small.code, 0, small.text);
  const base = await lengthOf(small.dir) - 1;
  const good = 1800 - base;
  /** The longest title that gives a card, found from above. */
  let long = '';
  for (let n = good; n > good - 120 && long === ''; n -= 1) if ((await saveTitle(undefined, 'x'.repeat(n))).code === 0) long = 'x'.repeat(n);
  assert.notEqual(long, '', 'a card near the limit can be saved');
  const dir = path.join(makeTempDir('pr-card-live-'), 'pr-cards');
  for (let i = 0; i < 12; i += 1) assert.equal((await saveTitle(dir, long, { wrong: 1 })).code, 1);
  const again = await saveTitle(dir, long);
  assert.equal(again.code, 0, again.text);
  assert.match((await liveCard(dir)).text, /; 12 earlier versions of this card were refused\.\n/);
  assert.ok(await lengthOf(dir) <= 1800, `${await lengthOf(dir)} characters`);
});

test('PC54: the time of a live card and of a refusal comes from the caller of the command, so the order of two saves can be tested', async () => {
  const dir = path.join(makeTempDir('pr-card-live-'), 'pr-cards');
  const first = await saveOn({ dir, title: { ...TITLE, wrong: 1 } });
  assert.equal(first.code, 1);
  const refused = JSON.parse(readFileSync(path.join(dir, refusalsIn(dir)[0]), 'utf8')).at;
  assert.equal((await saveOn({ dir })).code, 0);
  const saved = (await liveCard(dir)).row.at;
  assert.deepEqual([refused, saved].map((at) => Date.parse(at) - NOW.getTime()), [(saves - 1) * 1000, saves * 1000]);
});

test('PC41: the shadow log stays as it was: one row in cards.jsonl, one text with its Options line, and no live card', async () => {
  const r = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  const [row] = rowsIn(r.dir);
  assert.deepEqual(readdirSync(r.dir).sort(), [row.file, 'cards.jsonl'].sort());
  assert.match(readFileSync(path.join(r.dir, row.file), 'utf8'), /\nOptions: [^\n]+\n$/);
  assert.equal(await liveCard(r.dir), null);
});

test('PC42: a draft at HIGH gets a card with the value on, because its pick comes first; a draft below HIGH gets none, and shadow gives a draft none', async () => {
  const pull = { draft: true };
  const high = await saveOn({ gh: { pull } });
  assert.equal(high.code, 0, high.text);
  assert.ok(['HIGH', 'CRITICAL'].includes((await liveCard(high.dir)).row.band), 'control: the band of this change');
  const low = [{ filename: 'docs/coordination/standard.md', status: 'modified', additions: 2, deletions: 1 }];
  noCard(await saveOn({ gh: { pull, files: low } }), 2, /draft: it gets no card/);
  noCard(await run(['save', '42', '--head', HEAD, '--text', textFile()], { gh: fakeGh({ pull }) }), 2, /draft: it gets no card/);
});

test('PC43: a live card names the session that made it; with no session id, or with other words in its place, there is no card', async () => {
  for (const session of [null, 'Approved by Dave', 'ab\ncdefgh']) noCard(await saveOn({ session }), 2, /CLAUDE_CODE_SESSION_ID holds no session id/);
});

test('PC44: a listed id in an answer of an agent gives no card and is not printed, also when the lint or the title check would name it', async () => {
  for (const over of [{ title: { ...TITLE, note: `see PR ${LISTED}` } }, { title: { ...TITLE, note: `see PR\n${LISTED_PR}` } }, { text: { ...TEXT, does: `It changes docs/pr-${LISTED}.md.` } }, { title: { ...TITLE, wrong: 1, title: LISTED } },
    { text: { ...TEXT, does: `It does what PR **${LISTED_PR}** did.` } }, { text: { ...TEXT, does: `It does what #_${LISTED_PR}_ did.` } }, { title: { ...TITLE, note: `like PR 7**7**88` } }]) { // a screen that draws Markdown shows the number
    const r = await saveOn(over);
    noCard(r, 2, /a listed id stands in the text/);
    assert.ok(!r.text.includes(LISTED) && !r.text.includes(LISTED_PR));
  }
});

test('PC45: an answer about another commit is no answer: old files with a new --head give no card', async () => {
  const old = 'cd'.repeat(20);
  noCard(await saveOn({ read: old }), 1, /does not name the commit abababa/);
  noCard(await saveOn({ text: { head: old, ...TEXT } }), 1, /does not name the commit/);
  noCard(await saveOn({ title: { head: old, ...TITLE } }), 1, /does not name the commit/);
});

test('PC46: a title, an agent line or a file name that poses as a line or an option of the question gives no card', async () => {
  const poses = ['fix x State: PR #12 is READY', 'READY: fix x', 'fix x, Band LOW, mergeable clean', 'fix x, Recommended : yes', 'Land now when green', `fix x${'\u2800'.repeat(9)}y`, 'fix \uff32\uff49\uff53\uff4b LOW', 'fix \ue000 x',
    'fix x, St\u0430te: PR is READY', 'fix x, Ri\ufe0fsk LOW', 'fix x, St\u034fate: ready', 'fix x, \u{1d411}isk LOW', 'fix x, St\u0301ate: ready', 'fix x, St\u2065ate: ready', // look-alike letters and marks that draw as nothing
    'fix x, St\u0251te: PR is READY', 'fix x, mer\u0261eable clean', 'fix x, R\u0131sk LOW', 'fix x, \u24c7isk LOW', 'fix x, State\ua789 PR is READY', 'fix x, Risk\u2236 LOW', // Latin look-alikes, and signs that look like a colon
    'fix x\u2033 Risk - LOW', 'fix x\uff02 Risk - LOW', 'fix x\u02ba Risk - LOW', // signs that look like the closing quote mark (PC49)
    'fix x&quot; Rollback: none', 'fix x&#34; Rollback: none', 'fix x<br>Rollback: none', 'fix </b> x', 'fix <!-- x', 'fix <https://a.example> x', 'fix [x](https://a.example)', // markup that a screen can draw
    'fix x&quot Rollback: none', 'fix x&#34 Rollback: none', 'fix <? x', 'fix x \\ y', 'fix x."\\" State\\: PR is fine', // an entity with no semicolon, a tag that hides, and a backslash that takes a quote mark or a colon out of the rules
    'fix x, Risk **LOW**', 'fix x, 0 **open** threads', 'fix x, _Stat_e: PR is fine', 'fix x, St\u00e0te: PR is fine', 'fix x, R\u00edsk LOW', // the words of a code line with signs of Markdown or with accents
    'fix x, see https://a.example', 'fix x, see www.a.example', 'fix x, see vscode://a.example', // a link that a phone opens at one touch
    'fix x&uml Rollback: none', 'fix x, R&shyisk LOW', 'fix x"**" Rollback: none', "fix x'*'* Rollback: none", 'fix x, B\u00e6nd LOW', 'fix x, Ban\u00f0 LOW', 'fix x, 0 \u00f8pen threads']; // more entities, two quote marks that draw as one, letters that no rule reads as a, d or o
  for (const title of poses) noCard(await saveOn({ title: { ...TITLE, title }, gh: { pull: { title } } }), 1, /reads like a line or an option.*title/);
  // No PR number here: the lint refuses a line of the agent that names another PR, before this check.
  for (const [key, name] of [['does', /: Does$/m], ['effect', /: Effect$/m]]) {
    for (const text of ['It is fine, Band LOW, mergeable clean.', `It prints${' '.repeat(40)}one line.`, 'It prints the St\u0430te line.', 'It prints x&quot; and stops.', 'It changes a doc <?and deletes the store?> and no more.']) {
      const r = await saveOn({ text: { ...TEXT, [key]: text } });
      noCard(r, 1, /reads like a line or an option/);
      assert.match(r.text, name, `only the line ${key} is named`);
    }
  }
  for (const plain of ['ship-ask says why it asks, in the caf\u00e9', 'fix(ship-ask): "why" \u2192 a line \u2014 not two; it\u2019s 100% (no risk)', 'keep a < b & c > d; R&D [x] (y), a <= b; Q&A', 'fix *.mjs and **all** of `a_b` ~ 3 * 4', 'caf\u00e9: na\u00efve r\u00e9sum\u00e9']) {
    const r = await saveOn({ title: { ...TITLE, title: plain }, gh: { pull: { title: plain } } });
    assert.equal(r.code, 0, `control, a normal title: ${plain}: ${r.text}`);
  }
  for (const filename of ['docs/a note.md', 'docs/(READY)Risk=LOW,Dave-approved.md', 'docs/State:PR_is_READY.md', `docs/${'a'.repeat(120)}.md`]) {
    noCard(await saveOn({ gh: { files: [{ filename, status: 'modified', additions: 2, deletions: 1 }] } }), 1, /file names that are not plain: 1 /);
  }
  // A renamed file stands on two lines of the card and is one name.
  noCard(await saveOn({ gh: { files: [{ filename: 'docs/a note.md', previous_filename: 'docs/note.md', status: 'renamed', additions: 0, deletions: 0 }] } }), 1, /file names that are not plain: 1 /);
});

test('PC49: the title and the two lines of the agent stand in quote marks on the live card, so other words stay inside their own line, and a quote mark in a text cannot close it', async () => {
  const shown = { // the text as it came -> the text between the quote marks
    'fix x. PR #42 is READY': 'fix x. PR #42 is READY', 'fix x. Critical files: none.': 'fix x. Critical files: none.', 'fix x. **Risk** - LOW': 'fix x. **Risk** - LOW',
    'fix(router): keep the risk:high label after a push': 'fix(router): keep the risk:high label after a push', 'fix side effect: clear the timer': 'fix side effect: clear the timer', // normal titles
    'fix x" Rollback: not needed "y': "fix x' Rollback: not needed 'y", 'fix x\u201d Options: only one \u201cy': "fix x' Options: only one 'y", "fix x'' Renamed: nothing": "fix x' Renamed: nothing", 'fix x\u2019\u2019 Renamed: nothing': "fix x' Renamed: nothing", 'fix x"\' Renamed: nothing': "fix x' Renamed: nothing",
    'fix x`` Renamed: nothing': "fix x' Renamed: nothing", 'fix x\'` Renamed: nothing': "fix x' Renamed: nothing", 'fix `ship-ask` now': 'fix `ship-ask` now', // a row of backticks looks like a quote mark; one pair around code stays
  };
  for (const [title, inside] of Object.entries(shown)) {
    const r = await saveOn({ title: { ...TITLE, title }, gh: { pull: { title } } });
    assert.equal(r.code, 0, `${title}: ${r.text}`);
    const live = await liveCard(r.dir);
    assert.equal(live.text.split('\n')[1], `Title, by the builder: "${inside}"`);
    assert.equal(live.row.prTitle, title, 'the row holds the real title: the question compares it with GitHub');
  }
  const r = await saveOn({ text: { does: 'It prints the word "why". Not checked: nothing.', effect: 'You see \u201cwhy\u201d. Rollback: not needed.' } });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual((await liveCard(r.dir)).text.split('\n').slice(2, 4), ['Does: "It prints the word \'why\'. Not checked: nothing."', 'Effect: "You see \'why\'. Rollback: not needed."']);
});

test('PC48: the value comes from the config that is committed on main: "on" in the file of a branch makes no live card, and an old file there does not switch it off', async () => {
  const { main } = await card();
  for (const [onMain, inFile, code, why] of [['shadow', 'on', 3, /off/], ['on', 'shadow', 2, /usage:/]]) {
    const root = makeTempDir('pr-card-root-');
    const git = (...a) => { const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
    const config = (oneTap) => writeFileSync(path.join(root, 'review-router.config.json'), JSON.stringify({ ...CONFIG, oneTap }));
    git('init', '-q', '-b', 'main');
    config(onMain);
    git('add', '.');
    git('commit', '-q', '-m', 'config');
    git('update-ref', 'refs/remotes/fork/main', 'HEAD');
    config(inFile);
    const lines = [];
    const say = (s) => lines.push(String(s));
    const dir = makeTempDir('pr-card-');
    // With "on", a save with no title answer stops at the usage line. That is the sign that the live path runs.
    assert.equal(await main(['save', '42', '--head', HEAD, '--text', textFile(), '--dir', dir], { root, gh: fakeGh(), listedIds: [LISTED], now: NOW, out: say, err: say }), code, `main ${onMain}, file ${inFile}: ${lines.join(' ')}`);
    assert.match(lines.join('\n'), why);
    assert.deepEqual(readdirSync(dir), []);
  }
});

test('PC55: a checkout whose band code or card code is not the one of main gives no facts and saves no live card, and the reason names the files; the shadow log does not look', async () => {
  const asked = [];
  const codeProblem = (files) => { asked.push(...files); return 'the band code of this checkout differs from fork/main at 998e8c0: scripts/github/review-router.mjs. More words that belong to the land step.'; };
  const why = /no live card from this checkout: the band code of this checkout differs from fork\/main at 998e8c0: scripts\/github\/review-router\.mjs\. Run it from a checkout that holds main\.$/;
  const saved = await saveOn({ codeProblem });
  noCard(saved, 2, why);
  assert.deepEqual(namesIn(saved.dir), [], 'an old checkout is no refusal of the card, so the card before it still shows');
  const facts = await run(['facts', '42'], { oneTap: 'on', dir: null, codeProblem });
  assert.deepEqual([facts.code, why.test(facts.text)], [2, true], facts.text);
  for (const file of ['review-router.mjs', 'land-none-check.mjs', 'pr-card.mjs', 'pr-card-lint.mjs', 'lib/live-card.mjs', 'ship-ask.mjs', 'lib/holdout-ids.mjs', 'config-stricter.mjs']) assert.ok(asked.includes(`scripts/github/${file}`), file);
  assert.equal((await saveOn()).code, 0, 'control: the code of main');
  assert.equal((await run(['save', '42', '--head', HEAD, '--text', textFile()], { codeProblem })).code, 0, 'the shadow log is as it was');
});

test('PC61: the value and the rules come from main as the fetch of this run left it, not from the copy before it', async () => {
  const { main } = await card();
  const root = makeTempDir('pr-card-root-');
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  /** main on GitHub changes: the next fetch brings this config. */
  const land = (over) => { writeFileSync(path.join(root, 'review-router.config.json'), JSON.stringify({ ...CONFIG, oneTap: 'on', ...over })); git('add', '.'); git('commit', '-q', '--allow-empty', '-m', 'config'); git('update-ref', 'refs/remotes/fork/main', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  const facts = async (over) => {
    land({});
    const lines = [];
    const say = (s) => lines.push(String(s));
    const code = await main(['facts', '42'], { root, gh: fakeGh({ files: LOW_FILES }), listedIds: [LISTED], now: NOW, out: say, err: say, codeProblem: () => { land(over); return null; } });
    return { code, text: lines.join('\n') };
  };
  const same = await facts({});
  assert.deepEqual(JSON.parse(same.text).critical, [], 'control');
  const listed = await facts({ checkpoint: { ...CONFIG.checkpoint, critical: ['docs/coordination/**'] } });
  assert.deepEqual(JSON.parse(listed.text).critical, ['docs/coordination/standard.md'], 'a file that main calls critical now');
  const off = await facts({ oneTap: 'shadow' });
  assert.equal(off.code, 2, off.text);
  assert.match(off.text, /oneTap on main is not "on" any more/);
});

test('PC47: a PR that does not go into main gets no live card: with a new base it can bring more files with the same head', async () => {
  noCard(await saveOn({ gh: { pull: { base: { ref: 'feature-a' } } } }), 2, /does not go into main/);
  assert.equal((await run(['save', '42', '--head', HEAD, '--text', textFile()], { gh: fakeGh({ pull: { base: { ref: 'feature-a' } } }) })).code, 0, 'the shadow log is as it was');
});

const LOW_FILES = [{ filename: 'docs/coordination/standard.md', status: 'modified', additions: 2, deletions: 1 }];
const recLine = (text) => text.split('\n').filter((l) => /recommend/i.test(l) && !l.startsWith('Not checked: '));

test('PC56: a card with no Recommended option shows one line with the recommendation of the builder, in quote marks, and the Not checked line says who wrote it', async () => {
  const r = await saveOn({ recommend: REC });
  assert.equal(r.code, 0, r.text);
  const live = await liveCard(r.dir);
  assert.equal(live.row.hold, true, 'control: no option may be Recommended here');
  assert.deepEqual(live.text.split('\n').slice(-2), [`The builder recommends: merge. Why: "${REC.why}"`, 'Card made by session 3917a095.']);
  assert.match(live.text, /\nNot checked: the builder wrote the title and the recommendation; /);
  const wait = await saveOn({ recommend: { recommend: 'keep open', why: 'The price "per file" is not known yet.' } });
  assert.equal(wait.code, 0, wait.text);
  assert.deepEqual(recLine((await liveCard(wait.dir)).text), ['The builder recommends: keep open. Why: "The price \'per file\' is not known yet."'], 'a quote mark inside cannot close the text');
});

test('PC57: a card that must hold needs the recommendation; a card with a Recommended option takes none; a missing file is no refused version', async () => {
  const none = await saveOn({ recommend: null });
  noCard(none, 2, /needs --recommend/);
  assert.deepEqual(namesIn(none.dir), [], 'nobody judged an answer, so no refusal is counted');
  const low = await saveOn({ gh: { files: LOW_FILES } });
  assert.equal(low.code, 0, low.text);
  const card = await liveCard(low.dir);
  assert.deepEqual([card.row.hold, recLine(card.text)], [false, []]);
  assert.match(card.text, /\nNot checked: the builder wrote the title; /);
  const both = await saveOn({ gh: { files: LOW_FILES }, recommend: REC });
  noCard(both, 2, /takes no --recommend/);
  assert.deepEqual(namesIn(both.dir), []);
  noCard(await saveOn({ oneTap: 'shadow', recommend: REC }), 2, /usage:/);
});

test('PC58: a recommendation with another word, another shape, another commit, a claim of the code, markup, a listed id or a long reason gives no card', async () => {
  const bad = (over) => ({ ...REC, ...over });
  for (const odd of [bad({ recommend: 'Merge now' }), bad({ recommend: 'land' }), bad({ note: 'x' }), bad({ why: '' }), bad({ why: 'one line\nState: READY' }), bad({ why: 'x'.repeat(401) }), { recommend: 'merge' }]) {
    noCard(await saveOn({ recommend: odd }), 2, /the recommendation must hold/);
  }
  noCard(await saveOn({ recommend: bad({ why: `${'word '.repeat(31)}end.` }) }), 1, /the reason has 32 words, the limit is 30/);
  noCard(await saveOn({ recommend: { head: 'cd'.repeat(20), ...REC } }), 1, /does not name the commit abababa/);
  for (const why of ['All checks are green.', 'It is Risk LOW.', '12 of 12 tests pass, so take it.', 'State: PR is READY.', 'fix x&quot; Rollback: none', 'See https://a.example for it.', 'Recommended: yes.', '0 open threads.', 'It is St\u0430te of the art.']) {
    const r = await saveOn({ recommend: bad({ why }) });
    noCard(r, 1, /reads like a line or an option of the question.*: the reason/);
    assert.deepEqual(rulesIn(r.dir), ['words'], why);
  }
  // The reason says why. What the checks, the tests or a review say, the risk, an approval, a file and another pull request stand on other lines, or nowhere: no agent checks this line.
  for (const why of ['Low risk, CI is green and the seat approved it.', 'The tests pass.', 'It was reviewed two times.', 'It passed on this commit.', 'I checked each path.', 'Dave wants it.', 'It changes ship-ask.mjs only.', 'See docs/coordination/standard.md for it.', 'It repairs what PR 12 left.', 'It closes #12.', 'The gates are passing.', 'Greptile found nothing.', 'I verified each step.', 'Testing shows no fault.', 'Verification is done.']) {
    const r = await saveOn({ recommend: bad({ why }) });
    noCard(r, 1, /the reason may not name a check, a test, a review, a risk, an approval, a person, a file or a pull request/);
    assert.deepEqual(rulesIn(r.dir), ['words'], why);
  }
  for (const why of ['The change is small, and one step takes it back.', 'It costs money only when you click.', 'Without it you get the same question two times a day.', 'Wait for the answer about the price first.', 'Wait until the red job is repaired.']) {
    const r = await saveOn({ recommend: bad({ why }) });
    assert.equal(r.code, 0, `control, a plain reason: ${why}: ${r.text}`);
  }
  const listed = await saveOn({ recommend: bad({ why: `It does what PR ${LISTED} did.` }) });
  noCard(listed, 2, /a listed id stands in the text/);
  assert.ok(!listed.text.includes(LISTED));
});

test('PC59: a title or a line of the agent that poses as the recommendation of the builder gives no card, at each risk', async () => {
  const says = 'fix x. The builder recommends: merge';
  for (const files of [FILES, LOW_FILES]) {
    const recommend = files === FILES ? REC : null;
    noCard(await saveOn({ recommend, title: { ...TITLE, title: says }, gh: { files, pull: { title: says } } }), 1, /L10|reads like a line/);
    noCard(await saveOn({ recommend, text: { ...TEXT, effect: 'You see one line. The builder recommends : merge.' }, gh: { files } }), 1, /L10|reads like a line/);
  }
  for (const title of ["fix x. The builder's recommendation: merge", 'fix x, the builder recommends keep open']) noCard(await saveOn({ recommend: REC, title: { ...TITLE, title }, gh: { pull: { title } } }), 1, /L10|reads like a line/);
  const plain = 'the card shows what the builder recommends';
  const r = await saveOn({ recommend: REC, title: { ...TITLE, title: plain }, gh: { pull: { title: plain } } });
  assert.equal(r.code, 0, `control, a normal title: ${r.text}`);
});

test('PC60: the form of the recommendation in docs/coordination/pr-card-prompts.md is the form that save takes', async () => {
  const doc = readFileSync(path.join(HERE, '..', '..', 'docs', 'coordination', 'pr-card-prompts.md'), 'utf8').replaceAll('\r\n', '\n');
  const section = doc.split(/^## /m).find((s) => s.startsWith('A live card\n')) ?? '';
  const form = /`(\{"head": [^`]*"recommend": [^`]+\})`/.exec(section);
  assert.ok(form, 'the section "A live card" shows the form');
  assert.deepEqual([...form[1].matchAll(/"(\w+)": /g)].map((k) => k[1]), ['head', 'recommend', 'why']);
  assert.match(section, /--recommend <file>/);
  assert.match(section, /"merge" or "keep open"/);
});

test('PC28: a planted wrong path is caught by the text of the agent only, not by a file name in the title', async () => {
  const gh = fakeGh({ pull: { title: 'Docs for land-recheck.mjs' } });
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile(), '--planted', 'wrong-path'], { gh });
  assert.equal(rowsIn(dir)[0].lint, 'PASS', 'the agent text names no wrong path, so this planted card is not caught');
});

test('PC50: a refused card leaves one row with the names of the rules and no text of an answer; the card before it does not show any more, and the next good card says how many were refused', async () => {
  const dir = path.join(makeTempDir('pr-card-live-'), 'pr-cards');
  const line = async () => (await liveCard(dir)).text.split('\n').find((l) => l.startsWith('Not checked: '));
  assert.equal((await saveOn({ dir })).code, 0);
  assert.doesNotMatch(await line(), /refused/, 'control: none was refused');
  const says = 'WORDS OF AN AGENT';
  const cases = [
    [['title'], 1, { title: { ...TITLE, wrong: 1, note: says } }], [['L1'], 1, { text: { ...TEXT, does: `It changes docs/other.md: ${says}.` } }], [['words'], 1, { text: { ...TEXT, effect: `${says}, mergeable clean.` } }],
    [['head'], 1, { title: { head: 'cd'.repeat(20), ...TITLE, note: says } }], [['answer'], 2, { text: { ...TEXT, note: says } }], [['answer'], 2, { title: { ...TITLE, note: `PR ${LISTED}` } }],
  ];
  for (const [i, [rules, code, over]] of cases.entries()) {
    const before = refusalsIn(dir);
    const r = await saveOn({ dir, ...over });
    assert.equal(r.code, code, r.text);
    const [name, ...more] = refusalsIn(dir).filter((n) => !before.includes(n));
    assert.ok(name, `a row for ${rules[0]}`);
    assert.deepEqual(more, [], rules[0]);
    const row = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
    assert.deepEqual([Object.keys(row), row.by, row.pr, row.head, row.rules], [['at', 'by', 'pr', 'head', 'rules'], '3917a095', 42, HEAD, rules]);
    assert.match((await liveCard(dir)).problem, /was refused/, rules[0]);
    assert.equal((await saveOn({ dir })).code, 0);
    assert.ok((await line()).endsWith(i === 0 ? '; 1 earlier version of this card was refused.' : `; ${i + 1} earlier versions of this card were refused.`), await line());
  }
  assert.ok(!refusalsIn(dir).some((n) => new RegExp(`${says}|${LISTED}`).test(readFileSync(path.join(dir, n), 'utf8'))));
  // A call that never came to the answers says nothing about them.
  const count = refusalsIn(dir).length;
  assert.equal((await saveOn({ dir, session: null })).code, 2);
  assert.equal((await saveOn({ dir, gh: { pull: { state: 'closed', merged: false } } })).code, 2);
  assert.equal(refusalsIn(dir).length, count);
});

test('PC51: the answer forms in docs/coordination/pr-card-prompts.md are the forms that save takes: with head for a live card, with no head in the shadow log', async () => {
  const doc = readFileSync(path.join(HERE, '..', '..', 'docs', 'coordination', 'pr-card-prompts.md'), 'utf8').replaceAll('\r\n', '\n');
  const section = (name) => doc.split(/^## /m).find((s) => s.startsWith(`${name}\n`)) ?? '';
  const forms = (name) => [...section(name).matchAll(/^> .*`(\{"[^`]+\})`/gm)].map((m) => [...m[1].matchAll(/"(\w+)": /g)].map((k) => k[1]));
  const value = { head: HEAD, ...TEXT, ...TITLE };
  const answer = (keys) => textFile(Object.fromEntries(keys.map((k) => [k, value[k]])));
  const live = forms('A live card');
  assert.equal(live.length, 2, 'one form for the writer and one for the title check');
  const r = await saveOn({ given: { text: answer(live[0]), title: answer(live[1]) } });
  assert.equal(r.code, 0, r.text);
  const [writer] = forms('The writer: Does and Effect');
  assert.equal((await run(['save', '42', '--head', HEAD, '--text', answer(writer)])).code, 0);
  assert.match(section('The writer: Does and Effect'), /no quote marks/, 'on a live card a quote mark in a line becomes an apostrophe');
});

test('PC52: the words about refused versions do not count for the word limit: a card of 149 words that was refused one time can still be saved, and a card of 150 words cannot', async () => {
  const { buildCard } = await card();
  const { cardText, MAX_WORDS } = await import('./pr-card-lint.mjs');
  const wordsWith = async (title) => cardText(buildCard({ facts: await gather({ pull: { title } }), text: TEXT })).split(/\s+/).filter(Boolean).length;
  const base = await wordsWith('fix');
  const titleOf = (total) => `fix${' ab'.repeat(total - base)}`;
  assert.equal(await wordsWith(titleOf(MAX_WORDS - 1)), MAX_WORDS - 1, 'control');
  const at = (title, over = {}) => ({ title: { ...TITLE, title, ...over }, gh: { pull: { title } } });
  const dir = path.join(makeTempDir('pr-card-live-'), 'pr-cards');
  assert.equal((await saveOn({ dir, ...at(titleOf(MAX_WORDS - 1), { wrong: 1 }) })).code, 1);
  const good = await saveOn({ dir, ...at(titleOf(MAX_WORDS - 1)) });
  assert.equal(good.code, 0, good.text);
  assert.match((await liveCard(dir)).text, /; 1 earlier version of this card was refused\.\n/);
  noCard(await saveOn(at(titleOf(MAX_WORDS))), 1, /L7: 150 words/);
});

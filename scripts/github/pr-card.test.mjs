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
//   the config has no oneTap key, has "on", or has no note for it                                     -> PC24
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
    return { number: 42, title: 'ship-ask says why it asks', state: 'open', draft: false, head: { sha: HEAD }, changed_files: files.length, additions: sum('additions'), deletions: sum('deletions'), labels: [], ...pull };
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

async function run(argv, { dir = makeTempDir('pr-card-'), gh = fakeGh(), oneTap = 'shadow' } = {}) {
  const { main } = await card();
  const lines = [];
  const say = (s) => lines.push(String(s));
  const code = await main([...argv, '--dir', dir], { gh, config: { ...CONFIG, oneTap }, listedIds: [LISTED, LISTED_PR], now: NOW, out: say, err: say });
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
    const off = await run(argv, { oneTap: 'on', gh: (u) => { reads += 1; return fakeGh()(u); } });
    assert.equal(off.code, 3, argv[0]);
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

test('PC24: the config of this checkout has oneTap at off or shadow, with one note that says what it does', () => {
  assert.ok(['off', 'shadow'].includes(CONFIG.oneTap), String(CONFIG.oneTap));
  assert.equal(CONFIG._doc.filter((l) => l.startsWith('oneTap:')).length, 1);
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
  assert.match(r.beforeOn, /title/, 'the report says that nothing checks a title on a live card');
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile()]);
  assert.equal((await judge(dir, rowsIn(dir)[0].file, { wrongTitle: 1, note: 'the title says every' })).code, 0);
  assert.equal(verdictsIn(dir)[0].wrongTitle, 1);
});

test('PC28: a planted wrong path is caught by the text of the agent only, not by a file name in the title', async () => {
  const gh = fakeGh({ pull: { title: 'Docs for land-recheck.mjs' } });
  const { dir } = await run(['save', '42', '--head', HEAD, '--text', textFile(), '--planted', 'wrong-path'], { gh });
  assert.equal(rowsIn(dir)[0].lint, 'PASS', 'the agent text names no wrong path, so this planted card is not caught');
});

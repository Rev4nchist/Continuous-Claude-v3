#!/usr/bin/env node
/**
 * pr-card.mjs -- one plain card for one PR (card prflow-one-tap, part two; Dave 2026-12-17 and 2026-12-22). It asks Dave nothing, gates nothing, writes nothing to
 * GitHub and calls no model. In SHADOW it logs cards: after 20 judged cards, `report` says if the card is right often enough to replace questions.
 *
 * Usage, from a checkout of main (the risk band comes from the router and the config beside this file). The prompts for the agent and the judge:
 * docs/coordination/pr-card-prompts.md.
 *   node scripts/github/pr-card.mjs facts <pr>
 *       prints the facts from GitHub as JSON. A read-only agent then reads the diff of that head and writes { "does": "...", "effect": "..." }, no more.
 *   node scripts/github/pr-card.mjs save <pr> --head <the 40-character head the agent read> --text <file.json> [--planted wrong-path|wrong-effect]
 *       reads GitHub again, fills in every other line, lints the card (pr-card-lint.mjs), saves the text and adds one row to cards.jsonl, a FAIL too.
 *       After a FAIL, ask the agent one time for a new text. After a second FAIL the PR gets no card, and Dave gets the old questions.
 *   node scripts/github/pr-card.mjs judge <card file> --verdict <file.json>
 *       adds the verdict of the judge on one saved text to verdicts.jsonl. The file holds its answer: { "wrong": <facts that are wrong, without
 *       the title>, "wrongTitle": <wrong claims in the title>, "doubts": <facts it is not sure about>, "note": "..." }. A note can quote a hostile diff, so it
 *       never goes on a command line. The judge reads a copy of the card and the saved
 *       GitHub answers of the PR, never the log folder. A doubt needs a note that says what it is. One more verdict on the same text settles it: doubts 0, the
 *       wrong facts it found, and a note that says why.
 *   node scripts/github/pr-card.mjs report
 *       pass = 20 judged PRs, 0 wrong facts, no open doubt, no card without a verdict, every verdict with both counts, each planted wrong path caught by the
 *       lint and each planted wrong effect caught by the judge. The report names the PRs that stop the pass, and who settled a doubt. A wrong title does not
 *       stop the pass, because the builder wrote it: the number of wrong titles and their PRs stand beside the pass (seat, 2026-12-23).
 *   --dir <folder>  the log folder (default: .claudedocs/e2e-prflow-one-tap/shadow of the primary checkout, git-ignored). That one holds round one, whose
 *                   verdicts have no doubt count, so it never passes: give each new round its own folder.
 * Exit 0 done, 1 the card failed its lint or the report is no pass, 2 an error (nothing saved; a live card can leave a refusal row), 3 the command does not run with the
 * value of the flag.
 *
 * The flag: oneTap in review-router.config.json. `shadow` is the log above. `on` (Dave's own tap) makes live cards, the ones that Dave reads on his question:
 *   node scripts/github/pr-card.mjs save <pr> --head <sha> --text <writer answer> --title <title answer> [--recommend <file>]
 *       --text and --title are the raw answer files of two read-only agents. Each answer also holds `head`, the full sha that the agent read: the section "A live card" in
 *       docs/coordination/pr-card-prompts.md asks for it. A session never adds it by hand.
 *       The card is saved only when the lint passes, no line poses as a line of the question, and the title answer is good: wrong 0, unsure 0, and the title of the PR
 *       now. The caller gives one text of its own: --recommend, the file { "head", "recommend": "merge" or "keep open", "why" }. A card with no Recommended option (HIGH, CRITICAL,
 *       a critical file, a check that is not green) needs it, and a card with one takes none (Dave, 2026-12-27). Exit 1 = no card, and Dave gets the old questions. Each refused save leaves a row with the names of the rules
 *       (lib/live-card.mjs): then the card before it does not show any more, and the next good card says how many were refused. A draft gets a card at HIGH and
 *       CRITICAL only, because its review pick comes before it is ready. A PR that does not go into main gets none. judge does not run with `on`. save takes no --dir
 *       then: a refusal in another folder would not be counted.
 * Every other value is off. `on` counts only in the config that is committed on main: a branch that changes the value makes no live card.
 * A listed (holdout) PR gets no card. A text that holds a listed id is refused before anything is printed or saved. Tests: pr-card.test.mjs.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIdList } from '../coordination/board-mask.mjs';
import { primaryRoot } from '../lib/resolve-deps.mjs';
import { matchGlob } from './lib/answer-paths.mjs';
import { countIdsIn } from './lib/holdout-ids.mjs';
import { MAX_CARD, ODD_CHAR, refusalCount, titleLine, tooLongProblem, writeLiveCard, writeRefusal } from './lib/live-card.mjs';
import { readMainConfig } from './config-stricter.mjs';
import { BAND_CODE_FILES, baseCodeProblem } from './land-none-check.mjs';
import { CODE_CLAIM, MAX_LINE_WORDS, bareOf, cardText, lintCard, mustHold, reasonClaims, surfaceOf, wordsIn } from './pr-card-lint.mjs';
import { DEFAULT_REPO, bandOf, changedPaths, classify, makeGh } from './review-router.mjs';
import { REQUIRED_CHECK_RUNS, pullLabelNames } from './review-status.mjs';
import { posesOnScreen } from './ship-ask.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SHADOW_DIR = ['.claudedocs', 'e2e-prflow-one-tap', 'shadow'];
/** The code that decides what stands on a live card: the band and the card itself. An old checkout has an old rule, so it makes no card that Dave reads. */
const CARD_CODE_FILES = [...BAND_CODE_FILES, 'scripts/github/pr-card.mjs', 'scripts/github/pr-card-lint.mjs', 'scripts/github/lib/live-card.mjs', 'scripts/github/ship-ask.mjs', 'scripts/github/lib/holdout-ids.mjs',
  'scripts/github/config-stricter.mjs'];
const CARDS = 'cards.jsonl';
const VERDICTS = 'verdicts.jsonl';
const NEED = 20;
const PAGE = 100;
const MAX_PAGES = 40; // GitHub lists at most 3000 files of a PR
const MAX_LINE = 400;
const PLANTED = ['wrong-path', 'wrong-effect'];
const FULL_SHA = /^[0-9a-f]{40}$/;

/** shadow, on or off. Every other value is off. */
export const modeOf = (config) => (['shadow', 'on'].includes(config?.oneTap) ? config.oneTap : 'off');

const sumOf = (files, key) => files.reduce((n, f) => n + f[key], 0);
/** countIdsIn finds a short number only after "PR" or "#", so the two longer ways to write that are made short first. The bare text counts too: "PR **12**" draws as "PR 12". */
const refuseListed = (text, listedIds) => { if ([text, bareOf(text)].some((t) => countIdsIn(t.replace(/\b(?:pull\s+request|PR\s*:)\s*#?\s*/gi, 'PR '), listedIds) > 0)) throw new Error('a listed id stands in the text: nothing was printed or saved'); };

// ---------- facts: read from GitHub, never from the builder ----------

/** Every row of a paged GitHub list. `rowsOf` takes the rows out of one answer. */
async function readPages(gh, url, rowsOf) {
  const out = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const rows = rowsOf(await gh(`${url}?per_page=${PAGE}&page=${page}`));
    if (!Array.isArray(rows)) throw new Error('GitHub gave no list');
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
  throw new Error(`GitHub gave more than ${MAX_PAGES} pages`);
}

/** The changed files, only when the list is the whole list of this head: same number of files, same lines. The list names no head and can lag behind it. */
async function readFiles(gh, pullUrl, pull) {
  const files = await readPages(gh, `${pullUrl}/files`, (r) => r);
  const paths = changedPaths(files, pull);
  if (paths.some((p) => ODD_CHAR.test(p))) throw new Error('a file name holds a control character or an invisible one');
  for (const key of ['additions', 'deletions']) if (sumOf(files, key) !== pull[key]) throw new Error(`the file list does not add up to the ${key} of the PR: run it again`);
  return { files, paths };
}

/**
 * { total, green, missing } of the check runs and the commit statuses of one head. A skipped check is left out. Only a success is green: a neutral check is no
 * pass. `missing` names the jobs that the land step needs and that did not run. They are in the total, so the card never says that all checks are green.
 */
async function readChecks(gh, repo, head) {
  const readAll = async (name, key) => {
    let told = 0;
    const rows = await readPages(gh, `repos/${repo}/commits/${head}/${name}`, (r) => { told = r?.total_count; return r?.[key]; });
    if (rows.length !== told) throw new Error(`check list incomplete (${rows.length} of ${told})`);
    return rows;
  };
  const runs = (await readAll('check-runs', 'check_runs')).filter((r) => r.conclusion !== 'skipped');
  const statuses = await readAll('status', 'statuses');
  const green = runs.filter((r) => r.status === 'completed' && r.conclusion === 'success').length + statuses.filter((s) => s.state === 'success').length;
  const missing = REQUIRED_CHECK_RUNS.filter((name) => !runs.some((r) => r.name === name && r.app?.slug === 'github-actions'));
  return { total: runs.length + statuses.length + missing.length, green, missing };
}

const DRAFT = 'the PR is a draft: it gets no card';
function refusePull(pull, live) {
  if (!FULL_SHA.test(String(pull?.head?.sha))) throw new Error('the head of the PR is not a full sha');
  if (pull.draft === true && !live) throw new Error(DRAFT);
  if (pull.state !== 'open' && pull.merged !== true) throw new Error('the PR was closed without a merge: it gets no card');
  // A PR on another branch lists only its own files. After a change of its base to main, with the same head, it can bring more.
  if (live && pull.base?.ref !== 'main') throw new Error('the PR does not go into main: it gets no card');
}

/** The parts of a PR that must stay the same while the pages are read. */
const stampOf = (pull) => JSON.stringify([pull?.head?.sha, pull?.base?.ref, pull?.state, pull?.draft, pull?.changed_files, pull?.additions, pull?.deletions, pullLabelNames(pull).sort()]);
const criticalOf = (paths, config) => paths.filter((p) => (config.checkpoint?.critical ?? []).some((g) => matchGlob(g.toLowerCase(), p.toLowerCase())));

/**
 * The facts of one PR. `gh(path)` gives the parsed answer of a GET. Throws when a fact is not certain, and when a listed id stands in one of them.
 * tests is null: GitHub holds no test counts, so none are made up. `live` (oneTap on): a draft at HIGH or CRITICAL gets facts too,
 * and a PR that does not go into main gets none.
 */
export async function gatherFacts({ pr, repo, gh, config, listedIds, now = new Date(), live = false }) {
  if (!Array.isArray(listedIds)) throw new Error('the listed ids are missing');
  if (listedIds.includes(String(pr))) throw new Error('this PR is on the listed set: it gets no card');
  const pullUrl = `repos/${repo}/pulls/${pr}`;
  const pull = await gh(pullUrl);
  refusePull(pull, live);
  const { files, paths } = await readFiles(gh, pullUrl, pull);
  const checks = await readChecks(gh, repo, pull.head.sha);
  if (stampOf(await gh(pullUrl)) !== stampOf(pull)) throw new Error('the PR changed while its facts were read: run it again');
  const band = bandOf(files, config, { labels: pullLabelNames(pull) });
  if (!band) throw new Error('the config gives no risk band');
  if (pull.draft === true && !['HIGH', 'CRITICAL'].includes(band.band)) throw new Error(DRAFT);
  const facts = {
    pr, title: titleLine(pull.title), head: pull.head.sha, band: band.band,
    readAt: now.toISOString(), critical: criticalOf(paths, config), database: classify(paths, config).class === 'r3',
    files: files.map((f) => ({ path: f.filename, ...(f.previous_filename ? { was: f.previous_filename } : {}), additions: f.additions, deletions: f.deletions })),
    checks, tests: null,
  };
  refuseListed(JSON.stringify(facts), listedIds);
  return { ...facts, listedIds };
}

// ---------- the card: the agent writes two lines, code writes the rest ----------

const isLine = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_LINE && !ODD_CHAR.test(v);

function agentText(text) {
  const keys = text !== null && typeof text === 'object' ? Object.keys(text) : [];
  if (keys.length !== 2 || !isLine(text.does) || !isLine(text.effect)) throw new Error(`the card text must hold does and effect, each one plain line of at most ${MAX_LINE} characters, and nothing else`);
  return { does: text.does.trim(), effect: text.effect.trim() };
}

/** `refused`: how many versions of a live card were refused for this head. The shadow log has no such number. `recommended`: the card shows the recommendation of the builder. */
function notCheckedOf({ tests, checks }, { refused = 0, recommended = false } = {}) {
  const out = [recommended ? 'the builder wrote the title and the recommendation' : 'the builder wrote the title', 'a model wrote the Does and Effect lines'];
  if (tests === null) out.push('GitHub has no test counts');
  if (checks.green < checks.total) out.push(`only ${checks.green} of ${checks.total} checks are green`);
  if (refused > 0) out.push(refused === 1 ? '1 earlier version of this card was refused' : `${refused} earlier versions of this card were refused`);
  return `Not checked: ${out.join('; ')}.`;
}

const rollbackOf = ({ database }) => (database
  ? 'Rollback: revert the merge commit. That does not undo the database change: undo the migration by hand.'
  : 'Rollback: revert the merge commit.');

const optionsOf = (facts) => (mustHold(facts)
  ? [{ label: 'Hold' }, { label: 'Approve and merge' }]
  : [{ label: 'Approve and merge (Recommended)' }, { label: 'Hold' }]);

function surfacesOf(files) {
  const out = new Map();
  for (const { path: file } of files) out.set(surfaceOf(file), [...(out.get(surfaceOf(file)) ?? []), file]);
  return [...out].map(([surface, list]) => ({ surface, files: list }));
}

/** The card of one PR. `text` is the answer of the agent: exactly { does, effect }. */
export function buildCard({ facts, text }) {
  const { files } = facts;
  return {
    pr: facts.pr, head: facts.head, band: facts.band, title: facts.title, ...agentText(text),
    readAt: facts.readAt, critical: facts.critical, surfaces: surfacesOf(files), renames: files.filter((f) => f.was).map((f) => ({ from: f.was, to: f.path })),
    counts: { files: files.length, plus: sumOf(files, 'additions'), minus: sumOf(files, 'deletions'), tests: facts.tests, checks: facts.checks },
    risk: { band: facts.band }, notChecked: notCheckedOf(facts), rollback: rollbackOf(facts), options: optionsOf(facts),
  };
}

// ---------- the shadow log: append only ----------

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const append = (dir, name, row) => appendFileSync(path.join(dir, name), `${JSON.stringify(row)}\n`);

/** The rows of a log file, [] when it does not exist. A line that is no JSON object throws: a report on a broken log is no report. */
function readRows(dir, name) {
  let text;
  try { text = readFileSync(path.join(dir, name), 'utf8'); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  return text.split('\n').flatMap((line, i) => {
    if (line.trim() === '') return [];
    let row = null;
    try { row = JSON.parse(line); } catch { /* the check below names the line */ }
    if (row === null || typeof row !== 'object') throw new Error(`${name} line ${i + 1} cannot be read`);
    return [row];
  });
}

const kindOf = (row) => row.planted ?? null;

/**
 * Build, lint and save one card. `headNow` is the head of the PR now: another head than the facts gives a FAIL row (L5). `by` names the session that saves.
 * The file name does not say that a card is planted, because the judge reads that file. So one text cannot be a real card and a planted one. Returns the row.
 */
export function saveCard({ dir, facts, text, headNow, planted = null, by = null, now = new Date() }) {
  const card = buildCard({ facts, text });
  const body = `${cardText(card)}\n`;
  refuseListed(body, facts.listedIds);
  const { ok, fails } = lintCard({ card, facts: { ...facts, head: headNow } });
  const textSha256 = sha256(body);
  const file = `${facts.pr}-${facts.head.slice(0, 7)}-${textSha256.slice(0, 8)}.txt`;
  if (readRows(dir, CARDS).some((c) => c.file === file && kindOf(c) !== planted)) throw new Error('this text is saved already as a card of another kind');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, file), body);
  const row = { at: now.toISOString(), by, pr: facts.pr, head: facts.head, band: facts.band, planted, lint: ok ? 'PASS' : 'FAIL', lintFails: fails.map((f) => f.rule), why: fails.map((f) => f.msg), textSha256, file };
  append(dir, CARDS, row);
  return row;
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

// ---------- the live card: oneTap on ----------

/**
 * The raw answers as { head, answer }, each without its `head`. Each answer names the commit whose diff was read (`head`), so an answer about an older commit is
 * no answer for this one. Throws when a listed id stands in a value: that is judged before any part of an answer is printed.
 */
function liveAnswers({ raws, listedIds }) {
  const answers = raws.map((raw) => { const v = parseAnswer(raw); return v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {}; });
  refuseListed([...raws, ...answers.flatMap(Object.values)].map(String).join('\n'), listedIds);
  return answers.map(({ head, ...answer }) => ({ head, answer }));
}

/**
 * Why the answer of the title check is not good for this PR, or null. The answer is exactly { wrong, unsure, title, note }. With no wrong claim the agent gives the
 * title back word for word, so another title there means that the check was for another title. The count comes before the shape, because a session may ask for another shape,
 * and that must not give a wrong title a second try.
 */
function titleProblem(answer, title) {
  if ([answer.wrong, answer.unsure].every(isCount) && answer.wrong + answer.unsure > 0) return `the title check found ${answer.wrong} wrong and ${answer.unsure} unsure claims in the title`;
  if (Object.keys(answer).length !== 4 || ![answer.wrong, answer.unsure].every(isCount) || ![answer.title, answer.note].every((v) => typeof v === 'string')) return 'the title answer must hold head, wrong and unsure, each a whole number, and title and note, each a text, and nothing else';
  return titleLine(answer.title) === title ? null : 'the title check was for another title than the title of the PR now';
}

/**
 * Text that nobody may put on Dave's question, or null. The lines of the builder and of the agent follow the rules of the builder rows on the old question, where such a row
 * reads "text withheld". A card is refused, because it must be whole. PLAIN_TEXT lists what may stand there, because letters and signs that look like an "a", a colon or a
 * quote mark are too many to list: "State" with one of them passes every word rule. A file name with a space, a bracket or a colon could carry a sentence. Other words that
 * read like a line of the card are not refused: the quote marks of liveText show whose words they are. Measured on main, 2026-12-24: PLAIN_TEXT refuses 2 of the lines in
 * three months of commit messages, not counting tabs, and PLAIN_NAME 15 of 4869 files.
 * A screen can draw Markdown or HTML, and then Dave would read another text than the one that is saved. So a backslash is not plain, and MARKUP is refused: an entity (some
 * need no semicolon), a tag, "<?" (all after it is hidden), a link, two quote marks with only Markdown signs between them. "a < b & c" and "R&D" are no markup. Letters such as
 * "æ" are not plain: no rule reads them as an "a". The word rules also read the text without the signs of Markdown and without
 * accents (bareOf), because "Risk **LOW**" and "Stàte:" look like a line of the code. Together they refuse 7 more of the 5402 titles on main.
 */
const PLAIN_TEXT = /^[\x20-\x5b\x5d-\x7e\u00c0-\u00c5\u00c7-\u00cf\u00d1-\u00d6\u00d9-\u00dd\u00e0-\u00e5\u00e7-\u00ef\u00f1-\u00f6\u00f9-\u00fd\u00ff·→…—–‘’“”≈✓]*$/;
const PLAIN_NAME = /^[A-Za-z0-9._\-/@+]{1,120}$/;
const MARKUP = /&(?:#|[a-z]{2})|<[a-z!/?]|\]\(|:\/\/|www\.|["“”'‘’`][*_~]+["“”'‘’`]/i;
const odd = (text) => !PLAIN_TEXT.test(text) || MARKUP.test(text) || CODE_CLAIM.test(bareOf(text)) || [text, bareOf(text)].some(posesOnScreen);
function posing(card) {
  const lines = Object.entries({ title: card.title, Does: card.does, Effect: card.effect }).filter(([, text]) => odd(text)).map(([name]) => name);
  const names = new Set([...card.surfaces.flatMap((s) => s.files), ...card.renames.flatMap((r) => [r.from, r.to])].filter((f) => !PLAIN_NAME.test(f)));
  if (lines.length > 0) return `reads like a line or an option of the question, or holds an odd character or markup: ${lines.join(', ')}`;
  return names.size > 0 ? `file names that are not plain: ${names.size} (only letters, digits and . _ - / @ + are plain, at most 120 characters)` : null;
}

/** In quote marks, so Dave sees where a text that code did not write starts and ends. A quote mark inside, or a row of marks that looks like one, becomes one apostrophe. One backtick stays. */
const quoted = (text) => `"${text.replace(/["“”'‘’`]{2,}|["“”]/g, "'")}"`;

/**
 * The recommendation of the builder: { recommend, why }, or null for a card with a Recommended option. Dave asked for it on the first HIGH card (2026-12-27): no option there may be
 * marked, so he had to ask in words. It names the builder, because the builder judges its own work. Only two words can stand there, and code writes the start of the line.
 */
const CHOICES = ['merge', 'keep open'];
function recommendOf(answer) {
  if (Object.keys(answer).length !== 2 || !CHOICES.includes(answer.recommend) || !isLine(answer.why)) throw new Error(`the recommendation must hold head, recommend ("merge" or "keep open") and why, one plain line of at most ${MAX_LINE} characters, and nothing else`);
  return { recommend: answer.recommend, why: answer.why.trim() };
}
/** Why the reason may not stand on the card, as { rule, why }, or null. The rules are those of the other lines that code did not write. */
function reasonProblem({ why }) {
  if (wordsIn(why) > MAX_LINE_WORDS) return { rule: 'long', why: `the reason has ${wordsIn(why)} words, the limit is ${MAX_LINE_WORDS}` };
  if (odd(why)) return { rule: 'words', why: 'reads like a line or an option of the question, or holds an odd character or markup: the reason of the recommendation' };
  return reasonClaims(why) ? { rule: 'words', why: 'the reason may not name a check, a test, a review, a risk, an approval, a person, a file or a pull request: the other lines of the card hold those' } : null;
}

/**
 * The text on Dave's question: the card with the title and the two lines of the agent in quote marks, with no Options line, because the real options stand below it, with the
 * recommendation of the builder when there is one, and with the session that made it.
 */
function liveText(card, by, advice) {
  const lines = cardText({ ...card, title: quoted(card.title), does: quoted(card.does), effect: quoted(card.effect) }).split('\n');
  if (!lines.pop().startsWith('Options: ')) throw new Error('the last line of the card is not its Options line');
  return [...lines, ...(advice ? [`The builder recommends: ${advice.recommend}. Why: ${quoted(advice.why)}`] : []), `Card made by session ${by}.`].join('\n');
}

/** Characters that each card leaves free for the words about refused versions. */
const REFUSED_ROOM = 60;

/**
 * The text of one live card: { text }, or { rules, why } when an answer is not good. `rules` are the names for the refusal row. Throws when an answer has an odd shape or holds
 * a listed id. The number of refused versions goes on the card after the lint and after the length check: its words must not take a good card over a limit, because that
 * would be one more refusal. So each card leaves REFUSED_ROOM free, also one that was never refused. The longest card of the test rounds had 1506 characters.
 */
function liveTextOf({ facts, refused, writer, title, recommend, headNow, by }) {
  const no = (rules, ...why) => ({ rules, why });
  const answers = liveAnswers({ raws: [writer, title, ...(recommend === null ? [] : [recommend])], listedIds: facts.listedIds });
  if (answers.some((a) => a.head !== facts.head)) return no(['head'], `an answer does not name the commit ${facts.head.slice(0, 7)} as the head that was read`);
  const [wrote, checked, advised] = answers;
  const wrongTitle = titleProblem(checked.answer, facts.title);
  if (wrongTitle) return no(['title'], wrongTitle);
  const card = buildCard({ facts, text: wrote.answer });
  const { ok, fails } = lintCard({ card, facts: { ...facts, head: headNow } });
  if (!ok) return no(fails.map((f) => f.rule), ...fails.map((f) => `${f.rule}: ${f.msg}`));
  const pose = posing(card);
  if (pose) return no(['words'], pose);
  const advice = advised ? recommendOf(advised.answer) : null;
  const badReason = advice && reasonProblem(advice);
  if (badReason) return no([badReason.rule], badReason.why);
  const textWith = (count) => liveText({ ...card, notChecked: notCheckedOf(facts, { refused: count, recommended: advice !== null }) }, by, advice);
  const text = textWith(refused);
  refuseListed(text, facts.listedIds);
  const tooLong = tooLongProblem(textWith(0), MAX_CARD - REFUSED_ROOM);
  return tooLong ? no(['long'], tooLong) : { text };
}

/**
 * Checks and saves one live card. `writer` and `title` are the raw bytes of the two answer files: the same bytes are read, hashed and saved. `recommend` is the raw file with the
 * recommendation of the builder, or null: its words stand whole on the card, so the hash of the card holds them. The caller gives no other word of its own.
 * Returns { ok: true, row } or { ok: false, why }. Each refused card, also one that throws, leaves a refusal row and no card. A missing recommendation, or one that this card does
 * not take, is a wrong call and no refused card.
 */
export function saveLive({ dir, facts, writer, title, recommend = null, headNow, by, now = new Date() }) {
  // The value stands on the card, so it must have the shape of an id: any other words there would be words of the caller.
  if (!/^[0-9a-f]{8}$/.test(String(by))) throw new Error('a live card names the session that made it, and CLAUDE_CODE_SESSION_ID holds no session id');
  const hold = mustHold(facts);
  if (hold && recommend === null) throw new Error('this card has no Recommended option, so it needs --recommend <file> with the recommendation of the builder (docs/coordination/pr-card-prompts.md, "A live card")');
  if (!hold && recommend !== null) throw new Error('this card has a Recommended option, so it takes no --recommend');
  const at = { dir, pr: facts.pr, head: facts.head, by, now };
  const refused = refusalCount(at);
  let made;
  try { made = liveTextOf({ facts, refused, writer, title, recommend, headNow, by }); } catch (err) { writeRefusal({ ...at, rules: ['answer'] }); throw err; }
  if (made.why) { writeRefusal({ ...at, rules: made.rules }); return { ok: false, why: made.why }; }
  return { ok: true, row: writeLiveCard({ ...at, band: facts.band, hold, prTitle: facts.title, text: made.text, writer, title }) };
}

/** What the shadow log does not check. It stands in the report, so that Dave sees it before he decides on the on step. */
const BEFORE_ON = 'Nothing checks the title of a card in this log. With "on", save takes the answer of a title check for each PR and refuses a card whose title says too much. The builder then rewords the title.';
/** A note that says nothing: empty, only marks, or the word none, which the prompt asks for when there is nothing to say. */
const saysNothing = (note) => /^[^\p{L}\p{N}]*(?:none[^\p{L}\p{N}]*)?$/iu.test(note);

/** The answer of the judge: exactly { wrong, wrongTitle, doubts, note }. */
function judgeAnswer(answer) {
  const keys = answer !== null && typeof answer === 'object' ? Object.keys(answer) : [];
  if (keys.length !== 4 || ![answer.wrong, answer.wrongTitle, answer.doubts].every(isCount) || typeof answer.note !== 'string') throw new Error('the verdict must hold wrong, wrongTitle and doubts, each a whole number, and note, a text, and nothing else');
  return { wrongFacts: answer.wrong, wrongTitle: answer.wrongTitle, doubts: answer.doubts, note: answer.note };
}

/** Save the verdict of the judge on one saved text. The text must still be the text of its row. Returns what the judge may see: not the kind of the card. */
function saveVerdict({ dir, file, answer, listedIds, by = null, now = new Date() }) {
  const verdict = judgeAnswer(answer);
  const { doubts, note } = verdict;
  refuseListed(note, listedIds);
  const card = readRows(dir, CARDS).findLast((c) => c.file === file);
  if (!card) throw new Error('no saved card has this file name');
  if (card.lint !== 'PASS') throw new Error('this card failed its lint: there is nothing to judge');
  if (sha256(readFileSync(path.join(dir, card.file), 'utf8')) !== card.textSha256) throw new Error('the card text changed after it was saved');
  const before = readRows(dir, VERDICTS).findLast((v) => sameCard(card, v));
  if (saysNothing(note) && (doubts > 0 || before?.doubts > 0)) throw new Error('a doubt needs a note: what it is, or how it was settled');
  append(dir, VERDICTS, { at: now.toISOString(), by, pr: card.pr, head: card.head, planted: kindOf(card), textSha256: card.textSha256, ...verdict });
  return { file, ...verdict };
}

/** Same PR, same head, same text, same kind: a verdict on one text says nothing about another text of the same head. */
const sameCard = (c, v) => c.pr === v.pr && c.head === v.head && kindOf(c) === kindOf(v) && (c.textSha256 ?? null) === (v.textSha256 ?? null);
const prsOf = (list) => [...new Set(list.map((c) => c.pr))];

/**
 * The lint must stop every planted wrong path. The judge must find every planted wrong effect that the lint let through, each time it was asked.
 * `missed` lists the PRs of the planted cards that were not caught.
 */
function plantedCaught(cards, verdictsOn) {
  const all = (list, isCaught) => list.length > 0 && list.every(isCaught);
  const stopped = (c) => c.lint === 'FAIL' && (c.lintFails ?? []).includes('L1');
  const judgedWrong = (c) => all(verdictsOn(c), (v) => v.wrongFacts > 0);
  const paths = cards.filter((c) => kindOf(c) === 'wrong-path');
  const effects = cards.filter((c) => kindOf(c) === 'wrong-effect' && c.lint === 'PASS');
  return {
    wrongPath: all(paths, stopped), wrongEffect: all(effects, judgedWrong),
    missed: prsOf([...paths.filter((c) => !stopped(c)), ...effects.filter((c) => !judgedWrong(c))]),
  };
}

/** The verdicts on one text that closed a doubt: each one with no doubt that comes right after one with a doubt. */
const closersIn = (list) => list.filter((v, i) => v.doubts === 0 && list[i - 1]?.doubts > 0);

/**
 * The shadow report. One PR counts once. A card that failed its lint is never shown to Dave, so it does not count as judged; lintFailed lists those PRs.
 * A wrong fact stays in the count after a later verdict. A doubt is open until the last verdict on the same text has none. `settled` names the session of
 * each verdict that closed a doubt. `wrongTitles` counts the titles that say too much: they do not stop the pass, and they catch no planted card. `unjudged` and `odd` list what the counts leave out: a card with no verdict, and a verdict with no whole numbers.
 */
export function reportOf({ cards, verdicts }) {
  const isWhole = (v) => [v.wrongFacts, v.wrongTitle, v.doubts].every(isCount);
  const verdictsOn = (c) => verdicts.filter((v) => isWhole(v) && sameCard(c, v));
  const real = cards.filter((c) => kindOf(c) === null);
  const passed = real.filter((c) => c.lint === 'PASS');
  const judged = prsOf(passed.filter((c) => verdictsOn(c).length > 0)).length;
  const withAny = (key) => prsOf(passed.filter((c) => verdicts.some((v) => sameCard(c, v) && v[key] > 0)));
  const wrong = withAny('wrongFacts');
  const titles = withAny('wrongTitle');
  const doubts = prsOf(passed.filter((c) => verdictsOn(c).at(-1)?.doubts > 0));
  const texts = passed.filter((c, i) => passed.findIndex((d) => sameCard(d, c)) === i); // one text can be saved two times
  const settled = texts.flatMap((c) => closersIn(verdictsOn(c))).map((v) => ({ pr: v.pr, by: v.by ?? null }));
  const unjudged = prsOf(passed.filter((c) => verdictsOn(c).length === 0));
  const odd = prsOf(verdicts.filter((v) => !isWhole(v)));
  const planted = plantedCaught(cards, verdictsOn);
  const lintFailed = prsOf(real.filter((c) => c.lint !== 'PASS')).filter((pr) => !passed.some((c) => c.pr === pr));
  const pass = judged >= NEED && [wrong, doubts, unjudged, odd].every((list) => list.length === 0) && planted.wrongPath && planted.wrongEffect;
  return { pass, wrongTitles: { count: titles.length, prs: titles }, judged, need: NEED, wrong, doubts, settled, unjudged, odd, planted, lintFailed, beforeOn: BEFORE_ON };
}

// ---------- command line ----------

const USAGE = 'usage: pr-card.mjs facts <pr> | save <pr> --head <sha> --text <file> [--planted wrong-path|wrong-effect] (oneTap on: --title <file> [--recommend <file>], no --planted, no --dir) | judge <card file> --verdict <file> | report  [--dir <folder>]';
const isPr = (v) => /^[1-9]\d{0,8}$/.test(v);
const isAny = (v) => v !== '';
/** For each command: the check of its one argument (null: none), the options it needs and the options it may have. */
const COMMANDS = {
  facts: { arg: isPr, need: {}, may: {} },
  save: { arg: isPr, need: { head: (v) => FULL_SHA.test(v), text: isAny }, may: { planted: (v) => PLANTED.includes(v), title: isAny, recommend: isAny } },
  judge: { arg: (v) => /^[\w-]+\.txt$/.test(v), need: { verdict: isAny }, may: {} },
  report: { arg: null, need: {}, may: {} },
};

function parseArgs([cmd, ...rest]) {
  const spec = Object.hasOwn(COMMANDS, String(cmd)) ? COMMANDS[cmd] : null;
  const bad = () => { throw new Error(USAGE); };
  if (!spec) bad();
  const a = { cmd };
  if (spec.arg) { a.arg = rest.shift(); if (typeof a.arg !== 'string' || !spec.arg(a.arg)) bad(); }
  const known = { ...spec.need, ...spec.may, dir: isAny };
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i].slice(2);
    const value = rest[i + 1];
    if (!rest[i].startsWith('--') || !Object.hasOwn(known, key) || Object.hasOwn(a, key) || typeof value !== 'string' || !known[key](value)) bad();
    a[key] = value;
  }
  if (Object.keys(spec.need).some((k) => !Object.hasOwn(a, k))) bad();
  return a;
}

/** The answer of an agent. The parse error of JSON quotes the file, so it is not passed on. */
function parseAnswer(raw) {
  try { return JSON.parse(String(raw)); } catch { throw new Error('the answer file is no JSON'); }
}
const readAnswer = (file) => parseAnswer(readFileSync(file, 'utf8'));
/** The session that saves a row: the first 8 characters of its id. */
const sessionNow = () => (process.env.CLAUDE_CODE_SESSION_ID ?? '').slice(0, 8) || null;

const reportCommand = ({ dir, out }) => {
  const r = reportOf({ cards: readRows(dir, CARDS), verdicts: readRows(dir, VERDICTS) });
  out(JSON.stringify(r, null, 2));
  return r.pass ? 0 : 1;
};
const judgeCommand = ({ a, dir, listedIds, out }) => {
  out(JSON.stringify(saveVerdict({ dir, file: a.arg, answer: readAnswer(a.verdict), listedIds: listedIds(), by: sessionNow() })));
  return 0;
};
const factsCommand = async ({ live, out }) => {
  const { listedIds: _hidden, ...facts } = await live();
  out(JSON.stringify(facts, null, 2));
  return 0;
};
const saveCommand = async ({ a, dir, live, out }) => {
  const text = readAnswer(a.text);
  const now = await live();
  const row = saveCard({ dir, facts: { ...now, head: a.head }, text, headNow: now.head, planted: a.planted ?? null, by: sessionNow() });
  out(JSON.stringify(row));
  return row.lint === 'PASS' ? 0 : 1;
};
const saveLiveCommand = async ({ a, live, now: clock, out, err }) => {
  const [writer, title] = [a.text, a.title].map((file) => readFileSync(file));
  const recommend = a.recommend === undefined ? null : readFileSync(a.recommend);
  const now = await live();
  const saved = saveLive({ facts: { ...now, head: a.head }, writer, title, recommend, headNow: now.head, by: sessionNow(), now: clock });
  if (saved.ok) out(JSON.stringify(saved.row));
  else err(`pr-card: no card was saved, so Dave gets the old questions: ${saved.why.join(' | ')}`);
  return saved.ok ? 0 : 1;
};
const RUN = { report: reportCommand, judge: judgeCommand, facts: factsCommand, save: saveCommand };
const RUN_ON = { report: reportCommand, facts: factsCommand, save: saveLiveCommand };

/** Why `cmd` does not run with this value, or null. Only `report` runs at every value. */
function offReason(cmd, mode) {
  if (cmd === 'report') return null;
  if (mode === 'off') return 'off (oneTap in review-router.config.json is not shadow, and the config on main does not say on)';
  return mode === 'on' && !Object.hasOwn(RUN_ON, cmd) ? `${cmd} does not run with "on": it belongs to the shadow log` : null;
}

/** The router config committed on main, as the checkout `root` knows it. No main at all: {}. */
const mainConfig = (root) => readMainConfig({ git: (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }) }).config ?? {};

/** Throws when the card code of the checkout that runs is not the one of main (a fresh fetch). The first sentence of the answer names the files; the rest is about the land step. */
function refuseOldCode(codeProblem) {
  const problem = codeProblem(CARD_CODE_FILES);
  if (problem) throw new Error(`no live card from this checkout: ${problem.split('. ')[0]}. Run it from a checkout that holds main.`);
}

/** Runs one command and returns the exit code. `deps` holds fakes for the tests: gh, config, root (the checkout that holds the config), listedIds, now, codeProblem, out, err. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? ((line) => console.log(line));
  const err = deps.err ?? ((line) => console.error(line));
  try {
    const a = parseArgs(argv);
    const root = deps.root ?? REPO_ROOT;
    const main = deps.config ?? mainConfig(root);
    const on = modeOf(main) === 'on';
    const config = on ? main : deps.config ?? JSON.parse(readFileSync(path.join(root, 'review-router.config.json'), 'utf8'));
    const mode = !on && modeOf(config) === 'on' ? 'off' : modeOf(config);
    const off = offReason(a.cmd, mode);
    if (off) { err(`pr-card: ${off}. Nothing was read or saved.`); return 3; }
    // --title belongs to a live card, --planted and --dir to the shadow log. A live card with no title answer is refused, never saved.
    if (a.cmd === 'save' && (on ? a.title === undefined || a.planted !== undefined || a.dir !== undefined : a.title !== undefined || a.recommend !== undefined)) throw new Error(USAGE);
    const dir = a.dir ? path.resolve(a.dir) : path.join(primaryRoot(REPO_ROOT), ...SHADOW_DIR);
    const listedIds = () => deps.listedIds ?? readIdList(primaryRoot(REPO_ROOT));
    const live = () => {
      if (on) refuseOldCode(deps.codeProblem ?? ((files) => baseCodeProblem({ root: REPO_ROOT, baseRef: 'main', files })));
      // The check above fetched main, so its config can be newer than the one that was read before it.
      const rules = on && !deps.config ? mainConfig(root) : config;
      if (on && modeOf(rules) !== 'on') throw new Error('the value of oneTap on main is not "on" any more: no live card is made');
      const run = deps.gh ? null : makeGh(); // the reader gets a path, so it can only GET
      return gatherFacts({ pr: Number(a.arg), repo: DEFAULT_REPO, gh: deps.gh ?? ((url) => run(['api', url])), config: rules, listedIds: listedIds(), now: deps.now, live: on });
    };
    return await (on ? RUN_ON : RUN)[a.cmd]({ a, dir, listedIds, live, now: deps.now, out, err });
  } catch (e) {
    err(`pr-card: ${String(e?.message).split('\n')[0]}`);
    return 2;
  }
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exitCode = await main(process.argv.slice(2));

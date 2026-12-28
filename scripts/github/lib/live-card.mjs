// live-card: the card that Dave reads on his question (card prflow-one-tap, value `on`). pr-card.mjs writes it; ship-ask.mjs and pr-checkpoint.mjs show it;
// land-decision.mjs checks it. It asks nothing, calls no model and reads no GitHub (the callers pass the title of the PR). Tests: live-card.test.mjs.
//
// Files, in the folder pr-cards beside the decision store (a temp store gives temp cards), all named <pr>-<sha256 of the card text>:
//   .txt          the card text, byte for byte the text of the question
//   .writer.json  the raw answer of the agent that wrote Does and Effect
//   .title.json   the raw answer of the agent that checked the title
//   .json         { at, by, pr, head, band, hold, prTitle, cardSha256, writerSha256, titleSha256 }: written last, so a save that stops in the middle leaves no card
// and <pr>.refused.<random>.json for each refused save: { at, by, pr, head, rules }. `rules` are names of rules, never a text of an answer. While a refusal is the newest row
// of a head, the question shows no card. It does not void a tap that Dave gave on the card before it: he read that text, and it passed each check (seat, 2026-12-24).
//
// The binding: the offer of the question holds "card:<sha256>" in its field `tree`, the hook copies that field to the tap, and the land step reads the file with
// that hash again. The name holds the hash and not the head, so a card stays good when a carry (stamp-keep.mjs) moves the tap to a head that main only added to.
// Every other new head has no tap, so its question needs a new card. These files stop a mistake. They do not stop a session that writes a file and a tap by hand.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { UNREADABLE_MAIN } from '../config-stricter.mjs';
import { CARD_PREFIX, decisionsPath, isCardTree } from './decisions.mjs';

const SHA256 = /^[0-9a-f]{64}$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const RULE_NAME = /^[A-Za-z0-9]{1,12}$/;
/**
 * The longest card of the three test rounds had 1506 characters, and the recommendation of the builder adds up to about 230. A longer card than this is refused, never cut: a cut card
 * hides a fact.
 */
export const MAX_CARD = 1800;
/** A line break, another control character or an invisible one: it could make one line look like two, or hide a letter. */
export const ODD_CHAR = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
/** The title of a PR as one plain line. The card and the check of the title now use this one form. */
export const titleLine = (title) => String(title ?? '').split(ODD_CHAR).join(' ').replace(/\s+/g, ' ').trim();

export const cardsDir = (env = process.env) => path.join(path.dirname(decisionsPath(env)), 'pr-cards');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const fileOf = (dir, pr, sha, ext) => path.join(dir, `${pr}-${sha}${ext}`);
/** The `tree` value of an offer that shows this card. */
export const cardTreeOf = (sha) => `${CARD_PREFIX}${sha}`;

/** A file is there whole or not at all: a cut row would stop every card of its PR. */
function writeWhole(file, data) {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, data);
  renameSync(temp, file);
}

const isPr = (pr) => Number.isInteger(pr) && pr >= 1;
const isText = (v) => typeof v === 'string' && v.trim() !== '';

/** Why this text is too long for a card, or null. */
export function tooLongProblem(text, limit = MAX_CARD) {
  const length = [...text].length;
  return length > limit ? `the card has ${length} characters, the limit is ${limit}: it was not saved and not cut` : null;
}

/**
 * Saves one card. `text` is the finished card text, `prTitle` the title of the PR as titleLine gives it, `writer` and `title` are the raw bytes of the two answers, `hold`
 * says that no option may be Recommended. The caller checked the lint and the title first. Throws when a value has the wrong shape or the text is too long; nothing is
 * written then. Returns the row. When the same card stands whole already, only its row is written, with the new time: Dave can tap on it at that moment, so its text and its
 * answers stay as they are, and it must be the newest card. Another head, band, hold word or title is not the same card.
 */
export function writeLiveCard({ dir = cardsDir(), pr, head, band, hold, prTitle, text, writer, title, by, now = new Date() }) {
  if (!isPr(pr) || !FULL_SHA.test(String(head)) || typeof hold !== 'boolean' || ![band, prTitle, by, text].every(isText)) throw new Error('a live card needs a PR number, a full head, a band, a hold word, the title of the PR, a text and the session that saves it');
  const tooLong = tooLongProblem(text);
  if (tooLong) throw new Error(tooLong);
  const row = { at: now.toISOString(), by, pr, head, band, hold, prTitle, cardSha256: sha256(text), writerSha256: sha256(writer), titleSha256: sha256(title) };
  const { row: saved } = readCard(dir, pr, row.cardSha256);
  if (saved && ['head', 'band', 'hold', 'prTitle'].every((key) => saved[key] === row[key])) Object.assign(row, saved, { at: row.at });
  else {
    mkdirSync(dir, { recursive: true });
    for (const [ext, data] of [['.txt', text], ['.writer.json', writer], ['.title.json', title]]) writeWhole(fileOf(dir, pr, row.cardSha256, ext), data);
  }
  writeWhole(fileOf(dir, pr, row.cardSha256, '.json'), `${JSON.stringify(row, null, 2)}\n`);
  return row;
}

/** Saves that a card was refused. `rules` names what refused it. A text in it is an error, so no word of an answer gets into a file that nobody checks for listed ids. */
export function writeRefusal({ dir = cardsDir(), pr, head, by, rules, now = new Date() }) {
  if (!isPr(pr) || !FULL_SHA.test(String(head)) || !isText(by) || !Array.isArray(rules) || rules.length === 0 || !rules.every((r) => typeof r === 'string' && RULE_NAME.test(r))) throw new Error('a refusal needs a PR number, a full head, a session and names of rules');
  mkdirSync(dir, { recursive: true });
  writeWhole(path.join(dir, `${pr}.refused.${randomUUID()}.json`), `${JSON.stringify({ at: now.toISOString(), by, pr, head, rules })}\n`);
}

/** The files of one saved card against its row: { text, row } or { problem }. The name, the row and the bytes must all give the same hash. */
function readCard(dir, pr, sha) {
  try {
    const row = JSON.parse(readFileSync(fileOf(dir, pr, sha, '.json'), 'utf8'));
    if (row?.pr !== pr || row.cardSha256 !== sha || !FULL_SHA.test(String(row.head))) return { problem: 'its row names another card' };
    const text = readFileSync(fileOf(dir, pr, sha, '.txt'));
    if (sha256(text) !== sha) return { problem: 'its text was changed after it was saved' };
    if (sha256(readFileSync(fileOf(dir, pr, sha, '.writer.json'))) !== row.writerSha256) return { problem: 'the answer of the writer was changed after it was saved' };
    if (sha256(readFileSync(fileOf(dir, pr, sha, '.title.json'))) !== row.titleSha256) return { problem: 'the answer of the title check was changed after it was saved' };
    return { text: text.toString('utf8'), row };
  } catch (err) { return { problem: `it cannot be read (${err?.code ?? 'no JSON'})` }; }
}

/**
 * The rows of this PR at this head, the newest first: { rows: [{ sha, row }] }, or { problem }. `sha` is null for a refusal, and a refusal stands before a card of the same
 * time. One row that cannot be read is a problem for the whole PR, because it may be the newest one.
 */
function rowsAt({ dir, pr, head }) {
  let names;
  try { names = readdirSync(dir); } catch (err) { return err?.code === 'ENOENT' ? { rows: [] } : { problem: `the card folder cannot be read (${err?.code})` }; }
  const name = new RegExp(`^${Number(pr)}(?:-([0-9a-f]{64})|\\.refused\\.[0-9a-f-]{36})\\.json$`);
  const found = names.flatMap((n) => {
    const hit = name.exec(n);
    if (!hit) return [];
    let row = null;
    try { row = JSON.parse(readFileSync(path.join(dir, n), 'utf8')); } catch { /* judged below */ }
    return [{ sha: hit[1] ?? null, row }];
  });
  if (found.some((r) => !Number.isFinite(Date.parse(r.row?.at)))) return { problem: 'a card row of this PR cannot be read' };
  const rows = found.filter((r) => r.row.head === String(head).toLowerCase());
  return { rows: rows.sort((a, b) => Date.parse(b.row.at) - Date.parse(a.row.at) || Number(a.sha !== null) - Number(b.sha !== null)) };
}

/**
 * The newest card of this PR at this head: { text, tree, row }, { problem } when that card is broken or was refused, or null when there is none.
 * A broken or refused newest card is a problem, not a reason to show an older one: the older text can hold what the newer one put right.
 */
export function liveCardFor({ dir = cardsDir(), pr, head }) {
  const { rows, problem } = rowsAt({ dir, pr, head });
  if (problem) return { problem };
  if (rows.length === 0) return null;
  const [{ sha }] = rows;
  if (sha === null) return { problem: 'the newest version of it was refused' };
  const card = readCard(dir, Number(pr), sha);
  return card.problem ? { problem: card.problem } : { text: card.text, tree: cardTreeOf(sha), row: card.row };
}

/** How many versions of the card were refused for this head. Throws when a row cannot be read: a number that is too low would hide one. */
export function refusalCount({ dir = cardsDir(), pr, head }) {
  const { rows, problem } = rowsAt({ dir, pr, head });
  if (problem) throw new Error(problem);
  return rows.filter((r) => r.sha === null).length;
}

/** Why this card does not fit the PR now, or null. A label can move the band, and the builder can reword the title, both with no new head. */
function misfitOf(card, { band, titleNow }) {
  if (card === null) return 'no card is saved for this head';
  if (card.problem) return card.problem;
  if (card.row.band !== band) return `it says band ${card.row.band} and the question says ${band ?? 'unknown'}`;
  let title;
  try { title = titleLine(titleNow()); } catch { title = ''; }
  if (title === '') return 'the title of the PR could not be read from GitHub';
  return title === card.row.prTitle ? null : 'the title of the PR changed after the card was made';
}

/**
 * The card that a question may show, or null for the question with no card. `config` is the router config committed on main, never the one of a branch: a branch that sets
 * oneTap to `on` must not show a card before Dave approved that change. `titleNow()` gives the title of the PR from GitHub; it is called only when a card is there.
 * `say(line)` gets the reason when oneTap is `on` and no card is shown, and when the config on main cannot be read: then nobody knows the value, and Dave gets the plain
 * question.
 */
export function cardForQuestion({ config, pr, head, band, titleNow, say = () => {}, dir }) {
  if (config === UNREADABLE_MAIN) say(`the card of PR #${pr} is not shown: the value of oneTap on main cannot be read`);
  if (config?.oneTap !== 'on') return null;
  const card = liveCardFor({ dir, pr, head });
  const misfit = misfitOf(card, { band, titleNow });
  if (misfit === null) return card;
  say(`the card of PR #${pr} is not shown: ${misfit}`);
  return null;
}

/**
 * Why a tap with this `tree` cannot land, or null. A tap with no card (no tree, a git tree) is null: it lands as before. A tap that names a card needs the file
 * with the full hash, unchanged. It never falls back to "no card". The value of oneTap is not read: a card tap is checked also after the value went back.
 */
export function cardTapProblem({ dir, pr, tree }) {
  if (!isCardTree(tree)) return null;
  const sha = tree.slice(CARD_PREFIX.length);
  if (!SHA256.test(sha)) return 'the tap names a card with no full hash';
  const card = readCard(dir ?? cardsDir(), Number(pr), sha);
  return card.problem ? `the card that Dave read (${sha.slice(0, 8)}) does not hold: ${card.problem}` : null;
}

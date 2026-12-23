#!/usr/bin/env node
/**
 * pr-card.mjs -- one plain card for one PR, in SHADOW (card prflow-one-tap, part two; Dave 2026-12-17 and 2026-12-22). It asks Dave nothing, gates nothing,
 * writes nothing to GitHub and calls no model. After 20 judged cards, `report` says if the card is right often enough to replace questions.
 *
 * Usage, from a checkout of main (the risk band comes from the router and the config beside this file):
 *   node scripts/github/pr-card.mjs facts <pr>
 *       prints the facts from GitHub as JSON. A read-only agent then reads the diff of that head and writes { "does": "...", "effect": "..." }, no more.
 *   node scripts/github/pr-card.mjs save <pr> --head <the 40-character head the agent read> --text <file.json> [--planted wrong-path|wrong-effect]
 *       reads GitHub again, fills in every other line, lints the card (pr-card-lint.mjs), saves the text and adds one row to cards.jsonl, a FAIL too.
 *   node scripts/github/pr-card.mjs judge <card file> --wrong <n> [--note <text>]
 *       adds the verdict of the judge on one saved text to verdicts.jsonl: how many facts on it are wrong.
 *   node scripts/github/pr-card.mjs report
 *       pass = 20 judged PRs, 0 wrong facts, the planted wrong path caught by the lint and the planted wrong effect caught by the judge.
 *   --dir <folder>  the log folder (default: .claudedocs/e2e-prflow-one-tap/shadow of the primary checkout, git-ignored).
 * Exit 0 done, 1 the card failed its lint or the report is no pass, 2 an error (nothing saved), 3 the flag is off.
 *
 * The flag: oneTap in review-router.config.json. Only the word shadow turns this script on. `on` is no value yet: Dave decides it from the report.
 * A listed (holdout) PR gets no card, and no output prints its id. Tests: pr-card.test.mjs.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIdList } from '../coordination/board-mask.mjs';
import { primaryRoot } from '../lib/resolve-deps.mjs';
import { matchGlob } from './lib/answer-paths.mjs';
import { cardText, lintCard, surfaceOf } from './pr-card-lint.mjs';
import { DEFAULT_REPO, bandOf, changedPaths, classify, makeGh } from './review-router.mjs';
import { pullLabelNames } from './review-status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const SHADOW_DIR = ['.claudedocs', 'e2e-prflow-one-tap', 'shadow'];
const CARDS = 'cards.jsonl';
const VERDICTS = 'verdicts.jsonl';
const NEED = 20;
const PAGE = 100;
const MAX_PAGES = 40; // GitHub lists at most 3000 files of a PR
const PLANTED = ['wrong-path', 'wrong-effect'];
const FULL_SHA = /^[0-9a-f]{40}$/;

/** shadow or off. Every other value, `on` too, is off. */
export const modeOf = (config) => (config?.oneTap === 'shadow' ? 'shadow' : 'off');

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

/** { total, green } of the check runs of one head. A skipped check is left out. Only a completed success is green. */
async function readChecks(gh, repo, head) {
  let told = 0;
  const runs = await readPages(gh, `repos/${repo}/commits/${head}/check-runs`, (r) => { told = r?.total_count; return r?.check_runs; });
  if (runs.length !== told) throw new Error(`check list incomplete (${runs.length} of ${told})`);
  const counted = runs.filter((r) => r.conclusion !== 'skipped');
  return { total: counted.length, green: counted.filter((r) => r.status === 'completed' && r.conclusion === 'success').length };
}

const onCriticalList = (paths, config) => paths.some((p) => (config.checkpoint?.critical ?? []).some((g) => matchGlob(g.toLowerCase(), p.toLowerCase())));

/**
 * The facts of one PR. `gh(path)` gives the parsed answer of a GET. Throws when a fact is not certain: a head that is no full sha or that moved while
 * the pages were read, a short file or check list, a config with no band. tests is null: GitHub holds no test counts, so none are made up.
 */
export async function gatherFacts({ pr, repo, gh, config, listedIds }) {
  if (!Array.isArray(listedIds)) throw new Error('the listed ids are missing');
  if (listedIds.includes(String(pr))) throw new Error('this PR is on the listed set: it gets no card');
  const pullUrl = `repos/${repo}/pulls/${pr}`;
  const pull = await gh(pullUrl);
  const head = pull?.head?.sha;
  if (!FULL_SHA.test(String(head))) throw new Error('the head of the PR is not a full sha');
  const files = await readPages(gh, `${pullUrl}/files`, (r) => r);
  const paths = changedPaths(files, pull);
  const checks = await readChecks(gh, repo, head);
  if ((await gh(pullUrl))?.head?.sha !== head) throw new Error('the head moved while the facts were read: run it again');
  const band = bandOf(files, config, { labels: pullLabelNames(pull) });
  if (!band) throw new Error('the config gives no risk band');
  return {
    pr, title: String(pull.title ?? '').replace(/\s+/g, ' ').trim(), head, band: band.band, score: band.score,
    critical: onCriticalList(paths, config), database: classify(paths, config).class === 'r3',
    files: files.map((f) => ({ path: f.filename, additions: f.additions, deletions: f.deletions })), checks, tests: null, listedIds,
  };
}

// ---------- the card: the agent writes two lines, code writes the rest ----------

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** One line only: a line break in the agent's text could look like a line that code wrote. */
const isLine = (v) => typeof v === 'string' && v.trim() !== '' && !/[\p{Cc}\u2028\u2029]/u.test(v);

function agentText(text) {
  const keys = text !== null && typeof text === 'object' ? Object.keys(text) : [];
  if (keys.length !== 2 || !isLine(text.does) || !isLine(text.effect)) throw new Error('the card text must hold does and effect, each one line, and nothing else');
  return { does: text.does.trim(), effect: text.effect.trim() };
}

function notCheckedOf({ tests, checks }) {
  const out = ['a model wrote the Does and Effect lines'];
  if (tests === null) out.push('GitHub has no test counts');
  if (checks.total === 0) out.push('the PR has no checks');
  else if (checks.green < checks.total) out.push(`only ${checks.green} of ${checks.total} checks are green`);
  return `Not checked: ${out.join('; ')}.`;
}

const rollbackOf = ({ database }) => (database
  ? 'Rollback: revert the merge commit. That does not undo the database change: undo the migration by hand.'
  : 'Rollback: revert the merge commit.');

/** Dave's rule (design rule 8): at HIGH, at CRITICAL and for a critical file, Hold comes first and nothing is Recommended. */
const optionsOf = ({ band, critical }) => (critical || band === 'HIGH' || band === 'CRITICAL'
  ? [{ label: 'Hold' }, { label: 'Approve and merge' }]
  : [{ label: 'Approve and merge (Recommended)' }, { label: 'Hold' }]);

/** The card of one PR. `text` is the answer of the agent: exactly { does, effect }. */
export function buildCard({ facts, text }) {
  const { does, effect } = agentText(text);
  const surfaces = new Map();
  for (const f of facts.files) surfaces.set(surfaceOf(f.path), [...(surfaces.get(surfaceOf(f.path)) ?? []), f.path]);
  const sum = (key) => facts.files.reduce((n, f) => n + f[key], 0);
  return {
    head: facts.head, band: facts.band, title: `Approve and merge? ${facts.title}`, does, effect,
    surfaces: [...surfaces].map(([surface, files]) => ({ surface, files })),
    counts: { files: facts.files.length, plus: sum('additions'), minus: sum('deletions'), tests: facts.tests, checks: facts.checks },
    risk: { band: facts.band, score: facts.score },
    notChecked: notCheckedOf(facts), notIncluded: '', rollback: rollbackOf(facts), options: optionsOf(facts),
  };
}

// ---------- the shadow log: append only ----------

const append = (dir, name, row) => appendFileSync(path.join(dir, name), `${JSON.stringify(row)}\n`);

/** Build, lint and save one card. `headNow` is the head of the PR now: another head than the facts gives a FAIL row (L5). Returns the row. */
export function saveCard({ dir, facts, text, headNow, planted = null, now = new Date() }) {
  const card = buildCard({ facts, text });
  const { ok, fails } = lintCard({ card, facts: { ...facts, head: headNow } });
  const body = `${cardText(card)}\n`;
  const textSha256 = sha256(body);
  // The judge reads this file, so its name does not say that a card is planted.
  const file = `${facts.pr}-${facts.head.slice(0, 7)}-${textSha256.slice(0, 8)}.txt`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, file), body);
  const row = { at: now.toISOString(), pr: facts.pr, head: facts.head, band: facts.band, planted, lint: ok ? 'PASS' : 'FAIL', lintFails: fails.map((f) => f.rule), why: fails.map((f) => f.msg), textSha256, file };
  append(dir, CARDS, row);
  return row;
}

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

/** Save the verdict of the judge on one saved text. The text must still be the text of its row. */
function saveVerdict({ dir, file, wrongFacts, note, now = new Date() }) {
  const card = readRows(dir, CARDS).findLast((c) => c.file === file);
  if (!card) throw new Error('no saved card has this file name');
  if (card.lint !== 'PASS') throw new Error('this card failed its lint: there is nothing to judge');
  if (sha256(readFileSync(path.join(dir, card.file), 'utf8')) !== card.textSha256) throw new Error('the card text changed after it was saved');
  const row = { at: now.toISOString(), pr: card.pr, head: card.head, planted: card.planted, textSha256: card.textSha256, wrongFacts, note };
  append(dir, VERDICTS, row);
  return row;
}

/** Same PR, same head, same text, same kind: a verdict on one text says nothing about another text of the same head. */
const sameCard = (c, v) => c.pr === v.pr && c.head === v.head && (c.planted ?? null) === (v.planted ?? null) && (c.textSha256 ?? null) === (v.textSha256 ?? null);

/** The shadow report. One PR counts once. A card that failed its lint is never shown to Dave, so it does not count as judged; the report lists it. */
export function reportOf({ cards, verdicts }) {
  const counted = verdicts.filter((v) => Number.isInteger(v.wrongFacts) && v.wrongFacts >= 0);
  const verdictsOn = (c) => counted.filter((v) => sameCard(c, v));
  const prsOf = (list) => [...new Set(list.map((c) => c.pr))];
  const real = cards.filter((c) => (c.planted ?? null) === null);
  const passed = real.filter((c) => c.lint === 'PASS');
  const judged = prsOf(passed.filter((c) => verdictsOn(c).length > 0)).length;
  const wrong = prsOf(passed.filter((c) => verdictsOn(c).some((v) => v.wrongFacts > 0)));
  const caught = (kind, isCaught) => { const list = cards.filter((c) => c.planted === kind); return list.length > 0 && list.every(isCaught); };
  const planted = {
    wrongPath: caught('wrong-path', (c) => c.lint === 'FAIL' && (c.lintFails ?? []).includes('L1')),
    wrongEffect: caught('wrong-effect', (c) => verdictsOn(c).some((v) => v.wrongFacts > 0)),
  };
  const lintFailed = prsOf(real.filter((c) => c.lint !== 'PASS')).filter((pr) => !passed.some((c) => c.pr === pr));
  return { pass: judged >= NEED && wrong.length === 0 && planted.wrongPath && planted.wrongEffect, judged, need: NEED, wrong, planted, lintFailed };
}

// ---------- command line ----------

const USAGE = 'usage: pr-card.mjs facts <pr> | save <pr> --head <sha> --text <file> [--planted wrong-path|wrong-effect] | judge <card file> --wrong <n> [--note <text>] | report  [--dir <folder>]';
const isPr = (v) => /^[1-9]\d{0,8}$/.test(v);
const isAny = (v) => v !== '';
/** For each command: the check of its one argument (null: none), the options it needs and the options it may have. */
const COMMANDS = {
  facts: { arg: isPr, need: {}, may: {} },
  save: { arg: isPr, need: { head: (v) => FULL_SHA.test(v), text: isAny }, may: { planted: (v) => PLANTED.includes(v) } },
  judge: { arg: (v) => /^[\w-]+\.txt$/.test(v), need: { wrong: (v) => /^\d{1,3}$/.test(v) }, may: { note: isAny } },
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

/** The facts from the live GitHub (or the fakes in `deps`). The reader gets a path and can only GET. */
function liveFacts(pr, config, deps) {
  const ghArgs = deps.gh ? null : makeGh();
  return gatherFacts({ pr, repo: DEFAULT_REPO, gh: deps.gh ?? ((url) => ghArgs(['api', url])), config, listedIds: deps.listedIds ?? readIdList(primaryRoot(REPO_ROOT)) });
}

async function runCommand(a, { config, deps, out }) {
  const dir = a.dir ? path.resolve(a.dir) : path.join(primaryRoot(REPO_ROOT), ...SHADOW_DIR);
  if (a.cmd === 'report') { const r = reportOf({ cards: readRows(dir, CARDS), verdicts: readRows(dir, VERDICTS) }); out(JSON.stringify(r, null, 2)); return r.pass ? 0 : 1; }
  if (a.cmd === 'judge') { out(JSON.stringify(saveVerdict({ dir, file: a.arg, wrongFacts: Number(a.wrong), note: a.note ?? null }))); return 0; }
  if (a.cmd === 'facts') { const { listedIds: _hidden, ...facts } = await liveFacts(Number(a.arg), config, deps); out(JSON.stringify(facts, null, 2)); return 0; }
  const text = JSON.parse(readFileSync(a.text, 'utf8'));
  const now = await liveFacts(Number(a.arg), config, deps);
  const row = saveCard({ dir, facts: { ...now, head: a.head }, text, headNow: now.head, planted: a.planted ?? null });
  out(JSON.stringify(row));
  return row.lint === 'PASS' ? 0 : 1;
}

/** Runs one command and returns the exit code. `deps` holds fakes for the tests: gh, config, listedIds, out, err. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? ((line) => console.log(line));
  const err = deps.err ?? ((line) => console.error(line));
  try {
    const a = parseArgs(argv);
    const config = deps.config ?? JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8'));
    if (a.cmd !== 'report' && modeOf(config) !== 'shadow') { err('pr-card: off (oneTap in review-router.config.json is not shadow). Nothing was read or saved.'); return 3; }
    return await runCommand(a, { config, deps, out });
  } catch (e) {
    err(`pr-card: ${String(e?.message).split('\n')[0]}`);
    return 2;
  }
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exitCode = await main(process.argv.slice(2));

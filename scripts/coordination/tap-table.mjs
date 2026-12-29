#!/usr/bin/env node
// tap-table.mjs: the "needs Dave's tap" table of docs/coordination/seat-rules.md, generated from the code and checked against it.
// Card coord-seat-rules-a (wave 1 of .claudedocs/coordination/seat-scale/plan-v2.md).
//
// Why: the seat read an old version of its rules and sent a wrong CLI run 2 word to four builders (re-program.md:9100). No tool compared
// the taps in the text with the taps in the code. This script does.
//
// What it reads (read only, never writes them): STORE_STEP of scripts/github/ship-ask.mjs (the ship-ask words and their store steps) and
// STEPS of scripts/github/lib/decisions.mjs (the steps of the decision store; `review` is asked by pr_checkpoint). Each store step is one
// "code" row. WORD_ONLY below is a hand list of taps that have no code step: Dave's word is the only gate. A word-only row stays in the
// doc whether or not the code has a step for it; the check never drops one.
//
// Verbs:
//   --print            print the generated table.
//   --write [--file F] write the table between the two marker lines of F (default docs/coordination/seat-rules.md). Text outside the
//                      markers is not touched. The line endings of the file are kept (the tree mixes CRLF and LF).
//   --check [--file F] exit 1 when the table in F differs from the generated one. It names each row: missing row, drift in row, unexpected
//                      row, duplicate row.
// Exits: 0 ok, 1 drift, 2 usage or format error (no file, no markers, unknown flag).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STORE_STEP } from '../github/ship-ask.mjs';
import { STEPS } from '../github/lib/decisions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_DOC = path.join(ROOT, 'docs', 'coordination', 'seat-rules.md');
export const START_MARK = '<!-- tap-table:start -->';
export const END_MARK = '<!-- tap-table:end -->';

const SHIP_ASK_SRC = 'scripts/github/ship-ask.mjs STORE_STEP';
const STEPS_SRC = 'scripts/github/lib/decisions.mjs STEPS';
/** Decision steps that no ship-ask word asks: pr_checkpoint asks them. */
const CHECKPOINT_STEPS = Object.freeze(['review']);
/** Decision steps that only app-ask.mjs asks (an app repo, not ship-ask): step -> asker text. Lane app-pr-ready-land. */
const APP_ASK_STEPS = Object.freeze({ ready: 'app-ask ready', 't3-brief': 't3-brief-ask' });

const SEAT_STANDING = '.claudedocs/coordination/seat-standing-rules.md';
/** Taps that have no code step. Each row: id (the row key), tap (what Dave taps or says), source (file:line that holds the rule). */
export const WORD_ONLY = Object.freeze([
  { id: 'new-card', tap: 'A new card: card and band in one question to Dave', source: '.claude/rules-ondemand/seat-role.md, section Must not' },
  { id: 'band', tap: 'Set or change a band', source: '.claude/rules-ondemand/seat-role.md, section Must not' },
  { id: 'wrap', tap: 'Wrap: Dave taps "Go: wrap all", which also confirms each outcome', source: `${SEAT_STANDING}, Version 22 item 6` },
  { id: 'cli-run-2', tap: 'CLI run 2 after a fix push: Dave taps; ship-ask cli-run2 asks it (decision D1, built). No tap when main says oneTap on, one time for each branch. A run that did not get main from GitHub needs the tap', source: 'docs/coordination/standard.md, rule V7.11' },
  { id: 'headless-run', tap: 'A headless run: his tap in the session that spends', source: `${SEAT_STANDING}, Version 7 line on offline work` },
  { id: 'spend', tap: 'Every paid step (CodeRabbit CLI, paid review, headless run). Exceptions: CLI run 2 only in the case that row cli-run-2 names; the check of a repair (row cr-fix); calls through scripts/lib/api-credits.mjs under the pool cap need no per-call tap', source: 'docs/coordination/standard.md, rule O3.5' },
  { id: 'cr-fix', tap: 'The check of a repair with cr-fix.mjs: no tap (Dave, 2026-12-27). It is free up to 10 runs an hour, then $0.25 for each file, and each billed run is logged', source: '.claude/rules-ondemand/coderabbit-cli.md, section Run budget and timeouts' },
  { id: 'greptile', tap: 'Greptile is not used (Dave, 2026-12-27): request none. A change of that is his word', source: '.claude/rules-src/on-demand-rules.md, decision list' },
]);

/** The code steps, read from the real code: [{ step, askedBy: [text], source }]. Order: decision STEPS first, then any other STORE_STEP value. */
export function codeSteps() {
  const words = new Map();
  for (const [word, step] of Object.entries(STORE_STEP)) words.set(step, [...(words.get(step) ?? []), `ship-ask ${word}`]);
  const order = [...new Set([...STEPS, ...words.keys()])];
  return order.map((step) => {
    const askedBy = words.get(step) ?? (CHECKPOINT_STEPS.includes(step) ? ['pr_checkpoint'] : APP_ASK_STEPS[step] ? [APP_ASK_STEPS[step]] : ['no asker known: name it in tap-table.mjs']);
    const sources = [words.has(step) ? SHIP_ASK_SRC : null, STEPS.includes(step) ? STEPS_SRC : null].filter(Boolean);
    return { step, askedBy, source: sources.join('; ') };
  });
}

const HEADER = '| step | kind | asked by | source |';
const SEPARATOR = '| --- | --- | --- | --- |';
const cell = (text) => String(text).replace(/\s+/g, ' ').replace(/\|/g, '/').trim();

/** The expected rows as [key, line] pairs. */
function expectedRows(steps, words) {
  return [
    // " or ", never a comma: ship-ask-texts.test.mjs reads "ship-ask cli-skip," as a mention with no --json.
    ...steps.map((s) => [s.step, `| ${cell(s.step)} | code | ${cell(s.askedBy.join(' or '))} | ${cell(s.source)} |`]),
    ...words.map((w) => [w.id, `| ${cell(w.id)} | word | ${cell(w.tap)} | ${cell(w.source)} |`]),
  ];
}

/** The generated table: a header, a separator and one row for each step. */
export function renderTable(steps = codeSteps(), words = WORD_ONLY) {
  return [HEADER, SEPARATOR, ...expectedRows(steps, words).map(([, line]) => line)].join('\n');
}

const keyOf = (line) => line.split('|')[1]?.trim() ?? '';

/** The marker positions and the trimmed lines between them (a CR is trimmed), or null when a marker is missing or the end comes first. */
function regionOf(text) {
  const a = text.indexOf(START_MARK);
  const b = text.indexOf(END_MARK);
  if (a < 0 || b < 0 || b < a) return null;
  return { a, b, lines: text.slice(a + START_MARK.length, b).split('\n').map((l) => l.trim()).filter(Boolean) };
}

/**
 * checkDoc(text, { steps, words }) -> { ok, problems }. A problem is one line: `missing row: X`, `drift in row: X`, `unexpected row: X`,
 * `duplicate row: X`, or `format: ...` (no markers; the CLI exits 2 for it).
 */
export function checkDoc(text, { steps = codeSteps(), words = WORD_ONLY } = {}) {
  const region = regionOf(String(text));
  if (!region) return { ok: false, problems: [`format: the doc needs the lines ${START_MARK} and ${END_MARK}, in that order`] };
  const want = new Map(expectedRows(steps, words));
  const seen = new Map();
  const problems = [];
  if (region.lines[0] !== HEADER) problems.push('missing header row');
  if (region.lines[1] !== SEPARATOR) problems.push('missing separator row');
  for (const line of region.lines) {
    if (!line.startsWith('|') || line === HEADER || /^\|[\s:|-]+\|$/.test(line)) continue;
    const key = keyOf(line);
    if (seen.has(key)) { problems.push(`duplicate row: ${key}`); continue; }
    seen.set(key, line);
  }
  for (const [key, line] of want) {
    if (!seen.has(key)) problems.push(`missing row: ${key}`);
    else if (seen.get(key) !== line) problems.push(`drift in row: ${key}`);
  }
  for (const key of seen.keys()) if (!want.has(key)) problems.push(`unexpected row: ${key}`);
  return { ok: problems.length === 0, problems };
}

/**
 * writeDoc(text, opts) -> the text with the generated table between the markers. Null: no markers. Every byte outside the markers stays as it
 * was. The region takes the line ending that follows the start marker (CRLF or LF), so a doc with mixed endings keeps each part as it was.
 */
export function writeDoc(text, { steps = codeSteps(), words = WORD_ONLY } = {}) {
  const original = String(text);
  const region = regionOf(original);
  if (!region) return null;
  const eol = original.startsWith('\r\n', region.a + START_MARK.length) ? '\r\n' : '\n';
  const table = renderTable(steps, words).replace(/\n/g, eol);
  return `${original.slice(0, region.a)}${START_MARK}${eol}${table}${eol}${original.slice(region.b)}`;
}

function usage(why) {
  process.stderr.write(`tap-table: ${why}\nusage: node scripts/coordination/tap-table.mjs --print | --check [--file F] | --write [--file F]\n`);
  return 2;
}

export function run(argv) {
  const verbs = argv.filter((a) => ['--print', '--check', '--write'].includes(a));
  const rest = argv.filter((a) => !verbs.includes(a));
  const at = rest.indexOf('--file');
  const file = at >= 0 ? rest[at + 1] : DEFAULT_DOC;
  const consumed = at >= 0 ? new Set([at, at + 1]) : new Set();
  const leftover = rest.filter((a, i) => !consumed.has(i));
  if (verbs.length !== 1) return usage('give exactly one of --print, --check, --write');
  if (leftover.length > 0 || (at >= 0 && !file)) return usage(`unknown or incomplete argument: ${leftover.join(' ') || '--file'}`);
  if (verbs[0] === '--print') { process.stdout.write(`${renderTable()}\n`); return 0; }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { return usage(`cannot read ${file}: ${err.code ?? err.message}`); }
  if (verbs[0] === '--write') {
    const next = writeDoc(text);
    if (next === null) return usage(`${file} has no ${START_MARK} and ${END_MARK} lines`);
    if (next !== text) fs.writeFileSync(file, next);
    process.stdout.write(`tap-table: wrote ${codeSteps().length} code rows and ${WORD_ONLY.length} word-only rows to ${file}\n`);
    return 0;
  }
  const result = checkDoc(text);
  const fatal = result.problems.find((p) => p.startsWith('format: '));
  if (fatal) return usage(`${file}: ${fatal.slice(8)}`);
  if (!result.ok) {
    process.stdout.write(`tap-table: DRIFT in ${file}\n${result.problems.map((p) => `  ${p}`).join('\n')}\nFix: node scripts/coordination/tap-table.mjs --write --file ${file}\n`);
    return 1;
  }
  process.stdout.write(`tap-table: OK (${codeSteps().length} code rows, ${WORD_ONLY.length} word-only rows) ${file}\n`);
  return 0;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) process.exitCode = run(process.argv.slice(2));

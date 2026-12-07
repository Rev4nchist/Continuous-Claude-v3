/**
 * Reader check of the tracking pages guide (card pages-guide). The guide is a Notion page; this reads a saved copy.
 * It proves that the three questions have answers with links to the live pages and that no page count was copied in.
 * It does not prove that an answer is true.
 *
 * Usage: node scripts/pages/guide-check.mjs <saved guide .md> [--artifacts <artifacts.json>]
 * Exit: 0 pass, 1 problems (one line each), 2 bad input.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const QUESTIONS = ['How to read each page', 'What /pages-update does', 'How to fix a wrong count'];
const PAGE_IDS = { today: 'pages-today', done: 'ccv3-v1-done', progress: 'pages-lane-progress' };
const DEFAULT_ARTIFACTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude', 'artifacts.json');
const COUNTED = '(?:(?:open|held|new|blocked|done|v1|flagged)\\s+)?(?:tests?|lands?|lanes?|asks?)\\b';
// A PR reference is not a count: it is removed before the count rules read the text. A list stops before a number that counts something.
const PR_REFERENCE = new RegExp(`\\bPRs?\\s*#?\\d+(?:\\s*(?:,|and|to)\\s*#?\\d+(?!\\d|\\s+${COUNTED}))*`, 'gi');
// Narrow on purpose. A number after a letter, '#', '.' or '-' (a date, a version, a card id) never matches.
const COUNT_RULES = [
  new RegExp(`(?<![\\w#.-])\\d+\\s+${COUNTED}`, 'gi'),
  /(?<![\w#.-])\d+\s+of\s+\d+\s+(?:tests?\s+)?met\b/gi,
  // The label first: "Open asks: 13". A date or a time after the label is not a count.
  new RegExp(`\\b${COUNTED}\\s*[:=]\\s*\\d+(?![\\w:-]|\\.\\d)`, 'gi'),
];

/** { today, done, progress } from the parsed artifacts.json. A missing entry throws. */
export function pageUrls(registry) {
  return Object.fromEntries(Object.entries(PAGE_IDS).map(([key, id]) => {
    const url = (registry.artifacts || []).find((a) => a && a.id === id)?.url;
    if (typeof url !== 'string' || !url) throw new Error(`artifacts.json has no url for ${id}`);
    return [key, url];
  }));
}

const headingOf = (line) => /^(#{1,6})\s+(.*)$/.exec(line);
const plain = (title) => title.replace(/[`*]/g, '').trim().toLowerCase();

/** The text under the heading, up to the next heading of the same or a higher level. null when the heading is absent. */
function sectionOf(lines, question) {
  const start = lines.findIndex((l) => { const h = headingOf(l); return h && plain(h[2]).endsWith(plain(question)); });
  if (start < 0) return null;
  const level = headingOf(lines[start])[1].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => { const h = headingOf(l); return h && h[1].length <= level; });
  return rest.slice(0, end < 0 ? rest.length : end).join('\n');
}

const urlsIn = (text) => new Set(text.match(/https:\/\/claude\.ai\/[A-Za-z0-9/_-]+/g) || []);
const hasWords = (text) => /[A-Za-z]{3}/.test(text.replace(/\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|<[^>]+>|^#.*$/gm, ''));

function answerProblems(lines, question, urls) {
  const body = sectionOf(lines, question);
  if (body === null) return [`no heading "${question}"`];
  if (!hasWords(body)) return [`"${question}" has no answer text`];
  const found = urlsIn(body);
  if (question === QUESTIONS[0]) {
    return Object.values(urls).filter((u) => !found.has(u)).map((u) => `"${question}" misses the link ${u}`);
  }
  return Object.values(urls).some((u) => found.has(u)) ? [] : [`"${question}" links to no live page`];
}

/** One line per problem of the saved guide text. Empty when it passes. */
export function checkGuide(text, urls) {
  const lines = String(text).split(/\r?\n/);
  const answers = QUESTIONS.flatMap((question) => answerProblems(lines, question, urls));
  const counted = String(text).replace(PR_REFERENCE, 'PR');
  const counts = COUNT_RULES.flatMap((rule) => counted.match(rule) || []).map((hit) => `copied page count: "${hit}"`);
  return [...answers, ...counts];
}

export function main(argv, log = console.log) {
  const at = argv.indexOf('--artifacts');
  const artifactsFile = at >= 0 ? argv[at + 1] : DEFAULT_ARTIFACTS;
  const files = argv.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
  if (files.length !== 1 || !artifactsFile) { log('usage: node scripts/pages/guide-check.mjs <guide.md> [--artifacts <file>]'); return 2; }
  let text;
  let urls;
  try {
    text = fs.readFileSync(files[0], 'utf8');
    urls = pageUrls(JSON.parse(fs.readFileSync(artifactsFile, 'utf8')));
  } catch (err) { log(`guide-check: cannot read the input: ${err.message}`); return 2; }
  const problems = checkGuide(text, urls);
  for (const problem of problems) log(`  ${problem}`);
  log(problems.length ? `guide-check: FAIL (${problems.length})` : 'guide-check: PASS');
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

#!/usr/bin/env node
/**
 * memory-index-audit.mjs: a read-only check of the project memory folder and its MEMORY.md index (card memory-index-upkeep).
 *
 * Claude Code loads the index up to 200 lines or 25 KB and drops the rest without a word, so a long index loses its newest entries.
 * No model runs here. The memory folder is never written. The output holds file names, line numbers and check codes only, never memory text.
 *
 * Audit:  node scripts/memory/memory-index-audit.mjs [--memory <dir>] [--repo <dir>] [--board <json>] [--report-dir <dir>] [--today YYYY-MM-DD]
 *   --memory      the memory folder (default: ~/.claude/projects/<the repo path as Claude Code writes it>/memory)
 *   --repo        the repo that cited paths are checked against (default: this repo). A worktree has another memory folder: name the primary checkout.
 *   --board       a saved `lane.mjs board --all --json` (default: ask the lane shim, only when a file holds an "until <card>" phrase)
 *   --report-dir  also write <today>.md there. A folder inside the memory folder is refused.
 * Fresh:  node scripts/memory/memory-index-audit.mjs --fresh <report dir> [--today YYYY-MM-DD]
 *   Exit 1 when the newest weekly report is missing, older than 8 days, dated in the future, not readable, of another memory folder, or a FAIL.
 *   --settle-ms   wait before the second look (default 3000). A session can write a file and its index line while the audit reads, so a FAIL counts
 *                 only when a second look finds one too.
 *
 * FAIL    ROOT_MISSING, REPO_MISSING, INDEX_MISSING, INDEX_EMPTY, READ_ERROR, BROKEN_LINK, MANY_ORPHANS (6 or more), INDEX_LINES (175 or more),
 *         INDEX_BYTES (over 22,000)
 * WARN    INDEX_LINES (140 or more), INDEX_BYTES (over 18,000), ORPHAN_FILE, ENTRY_NO_LINK, NAME_DIFFERS, BOARD_NOT_READ
 * REVIEW  WIKILINK_OPEN (allowed: a note worth writing later), UNTIL_CARD_DONE, UNTIL_CARD_UNKNOWN, PATH_GONE, FIXED_IN_PR
 * A REVIEW row asks a person to read the file. It never says that a memory may go: old incidents often hold a rule that is still in force.
 *
 * Exit 0 = no FAIL row. 1 = a FAIL row. 2 = wrong use, or the audit itself broke.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const INDEX = 'MEMORY.md';
const LINES = { warn: 140, fail: 175 };
const BYTES = { warn: 18_000, fail: 22_000 };
const MANY_ORPHANS = 6;
const FRESH_DAYS = 8;
const SETTLE_MS = 3_000;
const LEVELS = ['FAIL', 'WARN', 'REVIEW'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FLAGS = { '--memory': 'memory', '--repo': 'repo', '--board': 'board', '--report-dir': 'reportDir', '--today': 'today', '--fresh': 'fresh', '--settle-ms': 'settleMs' };

// The target of a link: the text up to a .md that ends it. An #anchor or a title in any form may follow; it is not read, but a ")" must come after it.
// A quote after a space starts a title. (?!\s): the target starts with no space, so a long run of spaces costs one step for each space.
const LINK = /\]\(\s*(?:<\s*)?(?!\s)((?:[^()<>#\s]|\s(?!["']))*?\.md)(?=\s*(?:>\s*)?(?:["'(#].*)?\))/gi;
const WIKILINK = /\[\[([^\]|#]+)[^\]]*\]\]/g;
const UNTIL = /\buntil\s+(?:the\s+)?(card\s+|lane\s+)?`?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?(\s+(?:(?:is|has)\s+)?(?:lands?|landed|done|merges?|merged|ships?|shipped)\b)?/gi;
const FIXED = /\bfixed\s+(?:in|by|with)\s+(?:(?:the\s+|a\s+)?PR\b|#\d+)/i;
// A repo path starts after a space, a quote or a bracket, so ~/.claude/x and C:/x/scripts/y never match. repoRelative() first cuts the repo root off a
// full path. The runtime folders of .claude are not in the repo.
const REPO_PATH = /(?:^|[\s`"'([*])((?:\.claude|\.claudedocs|\.github|scripts|docs|opc|machine|apps|tests)\/[\w./-]+\.[a-z0-9]{1,8})(?=$|[\s`"'),:;\]*#]|\.(?:\s|$))/gi;
const RUNTIME = /^\.claude\/(?:state|logs|cache|projects|worktrees)\//i;

class Usage extends Error {}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = Object.hasOwn(FLAGS, argv[i]) ? FLAGS[argv[i]] : null;
    if (!key) throw new Usage(`unknown flag ${argv[i]}`);
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Usage(`${argv[i]} needs a value`);
    a[key] = argv[i + 1];
  }
  a.today ??= new Date().toLocaleDateString('sv-SE');
  if (!DATE.test(a.today) || Number.isNaN(Date.parse(a.today))) throw new Usage('--today is YYYY-MM-DD');
  a.settleMs = Number(a.settleMs ?? SETTLE_MS);
  if (!Number.isInteger(a.settleMs) || a.settleMs < 0) throw new Usage('--settle-ms is a number of milliseconds');
  a.repo = resolve(a.repo ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  a.memory = resolve(a.memory ?? join(homedir(), '.claude', 'projects', a.repo.replace(/[^A-Za-z0-9]/g, '-'), 'memory'));
  if (a.reportDir && isInside(realOf(a.memory), realOf(resolve(a.reportDir)))) throw new Usage('--report-dir may not be inside the memory folder');
  return a;
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The real path of p. For a path that does not exist yet: the real path of its nearest existing parent plus the rest, so a link cannot hide the target. */
function realOf(p) {
  if (existsSync(p) || dirname(p) === p) return existsSync(p) ? realpathSync.native(p) : p;
  return join(realOf(dirname(p)), basename(p));
}

const isFolder = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
/** Lines of a text. The line end at the end of the file is not one more line. */
const linesOf = (text) => text.replace(/\r?\n$/, '').split(/\r?\n/);

/** One finding per file and code; `at` holds its line numbers. */
function collector() {
  const rows = new Map();
  return {
    add(level, code, file, at) {
      const key = `${level} ${code} ${file}`;
      const row = rows.get(key) ?? { level, code, file, at: new Set() };
      if (at) row.at.add(at);
      rows.set(key, row);
    },
    list: () => [...rows.values()].map((r) => ({ level: r.level, code: r.code, where: r.at.size ? `${r.file}:${[...r.at].join(',')}` : r.file }))
      .sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || a.where.localeCompare(b.where) || a.code.localeCompare(b.code)),
  };
}

function checkSize(value, limit, code, over, found) {
  const reached = (n) => (over ? value > n : value >= n);
  if (reached(limit.fail)) found.add('FAIL', code, INDEX);
  else if (reached(limit.warn)) found.add('WARN', code, INDEX);
}

/** The memory files that a line links: no code spans, no web links, and without a leading ./ */
const targetsOf = (line) => [...line.replace(/`[^`]*`/g, '').matchAll(LINK)].map(([, target]) => target.replace(/^\.\//, ''))
  .filter((target) => !/^[a-z]+:\/\//i.test(target));

/** The index: size, entries, broken links. Returns the names it links and the counts for the report. */
function checkIndex(text, names, found) {
  const lines = linesOf(text);
  const linked = new Set();
  lines.forEach((line, i) => {
    const targets = targetsOf(line);
    if (!targets.length && /^\s*[-*+]\s/.test(line)) found.add('WARN', 'ENTRY_NO_LINK', INDEX, i + 1);
    for (const target of targets) {
      linked.add(target);
      if (!names.has(target)) found.add('FAIL', 'BROKEN_LINK', INDEX, i + 1);
    }
  });
  if (!linked.size) found.add('FAIL', 'INDEX_EMPTY', INDEX);
  const bytes = Buffer.byteLength(text, 'utf8');
  checkSize(lines.length, LINES, 'INDEX_LINES', false, found);
  checkSize(bytes, BYTES, 'INDEX_BYTES', true, found);
  return { linked, lines: lines.length, bytes };
}

function checkName(file, text, found) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const name = /^name:[ \t]*(.*?)[ \t]*\r?$/m.exec(front)?.[1].replace(/^(["'])(.*)\1$/, '$2');
  if (name !== file.slice(0, -3)) found.add('WARN', 'NAME_DIFFERS', file);
}

/** The line with forward slashes, and with the repo root cut off a full path into the repo (C:/x/repo/scripts/y and ~/repo/scripts/y become scripts/y). */
function repoRelative(line, repo) {
  const roots = [`${repo.replaceAll('\\', '/')}/`, `~/${basename(repo)}/`];
  return roots.reduce((text, root) => text.split(new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')).join(''), line.replaceAll('\\', '/'));
}

function checkPaths(line, file, at, ctx) {
  for (const [, path] of repoRelative(line, ctx.repo).matchAll(REPO_PATH)) {
    if (RUNTIME.test(path)) continue;
    ctx.paths += 1;
    if (!existsSync(join(ctx.repo, path))) ctx.found.add('REVIEW', 'PATH_GONE', file, at);
  }
}

/** The text checks of one file. Phrases that name a card go to `cards`, because they need the lane board. */
function checkText(file, text, ctx) {
  linesOf(text).forEach((line, i) => {
    const at = i + 1;
    for (const [, target] of line.matchAll(WIKILINK)) if (!ctx.names.has(`${target.trim()}.md`)) ctx.found.add('REVIEW', 'WIKILINK_OPEN', file, at);
    checkPaths(line, file, at, ctx);
    if (FIXED.test(line)) ctx.found.add('REVIEW', 'FIXED_IN_PR', file, at);
    for (const [, word, card, ends] of line.matchAll(UNTIL)) ctx.cards.push({ file, at, card: card.toLowerCase(), sure: Boolean(word || ends) });
  });
}

/** Map of lane id to state, or null when the board cannot be read. An empty board counts as not read. */
function readBoard(a) {
  try {
    const text = a.board ? readFileSync(a.board, 'utf8')
      // --as with a neutral id: the weekly task has no session id, and lane.mjs refuses a read with neither. board is a read verb.
      : spawnSync(process.execPath, [join(homedir(), '.claude', 'scripts', 'lane.mjs'), 'board', '--all', '--json', '--as', '00000000-0000-0000-0000-000000000000'],
        { cwd: a.repo, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }).stdout;
    const lanes = JSON.parse(text).lanes;
    return lanes.length ? new Map(lanes.map((l) => [l.id, l.state])) : null;
  } catch { return null; }
}

function checkCards(cards, a, found) {
  if (!cards.length) return 'not needed';
  const board = readBoard(a);
  if (!board) { found.add('WARN', 'BOARD_NOT_READ', 'lane board'); return 'NOT READ'; }
  for (const { file, at, card, sure } of cards) {
    if (board.get(card) === 'done') found.add('REVIEW', 'UNTIL_CARD_DONE', file, at);
    else if (!board.has(card) && sure) found.add('REVIEW', 'UNTIL_CARD_UNKNOWN', file, at);
  }
  return `${board.size} lanes`;
}

function readMemory(a, file, found) {
  try { return readFileSync(join(a.memory, file), 'utf8'); } catch { found.add('FAIL', 'READ_ERROR', file); return null; }
}

function auditFolder(a) {
  const found = collector();
  const counts = { lines: 0, bytes: 0, entries: 0, files: 0, paths: 0, board: 'not needed' };
  if (!isFolder(a.repo)) found.add('FAIL', 'REPO_MISSING', 'repo folder');
  if (!isFolder(a.memory)) { found.add('FAIL', 'ROOT_MISSING', 'memory folder'); return { rows: found.list(), counts }; }
  const names = new Set(readdirSync(a.memory).filter((f) => f.endsWith('.md')));
  if (!names.has(INDEX)) { found.add('FAIL', 'INDEX_MISSING', INDEX); return { rows: found.list(), counts }; }
  const ctx = { names, repo: a.repo, found, cards: [], paths: 0 };
  const indexText = readMemory(a, INDEX, found);
  if (indexText === null) return { rows: found.list(), counts };
  const index = checkIndex(indexText, names, found);
  checkText(INDEX, indexText, ctx);
  const files = [...names].filter((f) => f !== INDEX).sort();
  const orphans = files.filter((f) => !index.linked.has(f));
  for (const file of orphans) found.add('WARN', 'ORPHAN_FILE', file);
  if (orphans.length >= MANY_ORPHANS) found.add('FAIL', 'MANY_ORPHANS', INDEX);
  for (const file of files) {
    const text = readMemory(a, file, found);
    if (text === null) continue;
    checkName(file, text, found);
    checkText(file, text, ctx);
  }
  const board = checkCards(ctx.cards, a, found);
  return { rows: found.list(), counts: { lines: index.lines, bytes: index.bytes, entries: index.linked.size, files: files.length, paths: ctx.paths, board } };
}

/** A FAIL counts only when a second look finds one too: a session may be writing the folder during the first. */
function auditTwice(a) {
  const first = auditFolder(a);
  if (verdictOf(first.rows) !== 'FAIL') return first;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, a.settleMs);
  return auditFolder(a);
}

const verdictOf = (rows) => LEVELS.slice(0, 2).find((level) => rows.some((r) => r.level === level)) ?? 'PASS';

function reportText(a, { rows, counts }) {
  const table = rows.length ? ['| Level | Code | Where |', '|---|---|---|', ...rows.map((r) => `| ${r.level} | ${r.code} | ${r.where} |`)] : ['No findings.'];
  return [`# Memory index audit ${a.today}`, '', `verdict: ${verdictOf(rows)}`, `memory folder: ${a.memory}`,
    `index lines: ${counts.lines}, bytes: ${counts.bytes}, entries: ${counts.entries}, memory files: ${counts.files}`, `cited repo paths: ${counts.paths}, lane board: ${counts.board}`, '', ...table, ''].join('\n');
}

function writeReport(dir, today, text) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${today}.md`);
  writeFileSync(`${file}.${process.pid}.tmp`, text);
  renameSync(`${file}.${process.pid}.tmp`, file);
}

/** The text of a report, or '' when it cannot be read: no verdict in it, so the caller reports it as not readable. */
function reportTextOf(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** [level, code, where] of the newest weekly report. FAIL is a blocker for the seat; a WARN verdict is named, so it cannot stay unseen. */
function freshState(dir, a) {
  const newest = isFolder(dir) ? readdirSync(dir).filter((f) => DATE.test(f.slice(0, -3)) && f.endsWith('.md')).sort().at(-1) : null;
  if (!newest) return ['FAIL', 'REPORT_MISSING', 'report folder'];
  const days = (Date.parse(a.today) - Date.parse(newest.slice(0, -3))) / 86_400_000;
  if (days < 0) return ['FAIL', 'REPORT_FUTURE', newest];
  if (days > FRESH_DAYS) return ['FAIL', 'REPORT_STALE', newest];
  const text = reportTextOf(join(dir, newest));
  const verdict = /^verdict: (PASS|WARN|FAIL)$/m.exec(text)?.[1];
  if (!verdict || !Number.isFinite(days)) return ['FAIL', 'REPORT_UNREADABLE', newest];
  // The disk says if two spellings are one folder: upper and lower case differ on Linux and not on Windows.
  const folder = /^memory folder: (.+)$/m.exec(text)?.[1];
  if (!folder || realOf(folder) !== realOf(a.memory)) return ['FAIL', 'REPORT_OTHER_FOLDER', newest];
  return verdict === 'FAIL' ? ['FAIL', 'LAST_AUDIT_FAILED', newest] : [verdict, verdict === 'WARN' ? 'LAST_AUDIT_WARNS' : 'REPORT_FRESH', newest];
}

function main(argv) {
  const a = parseArgs(argv);
  if (a.fresh) {
    const state = freshState(resolve(a.fresh), a);
    console.log(state.join(' '));
    return state[0] === 'FAIL' ? 1 : 0;
  }
  const result = auditTwice(a);
  const text = reportText(a, result);
  if (a.reportDir) writeReport(resolve(a.reportDir), a.today, text);
  console.log(text);
  return verdictOf(result.rows) === 'FAIL' ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  // A read error can carry a path; the message of an unexpected error stays out of the output, its code is enough to find it.
  console.error(`memory-index-audit: ${e instanceof Usage ? e.message : `broke (${e.code ?? e.name})`}`);
  process.exitCode = 2;
}

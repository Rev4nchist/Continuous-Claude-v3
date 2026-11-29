#!/usr/bin/env node
/**
 * plain-lines.mjs -- the plain line store of the Work tab (card aos-plain-lines; seat ruling of 2026-11-28).
 *
 * One plain sentence for each open lane, written once by a batch that runs inside a Claude Code session (no headless `claude -p`, no paid API).
 * The store is a side file, ~/.claude/state/plain-lines/lines.json, never committed:
 *   { "version": 1, "lines": { "<lane id>": { "hash": "<16 letters a-p>", "line": "<= 25 words" | null, "keep": true?, "at": "<ISO>", "by": "batch" | "holder" } } }
 * The hash is the first 16 hex of sha256 over title, NUL, scope (the done-when text sits inside the scope). It says whether the lane text moved
 * since the line was written. The Work tab reads the file by lane id and shows the line whether or not the hash still matches.
 *
 *   node scripts/coordination/plain-lines.mjs plan  [--file F] [--lanes-file J]
 *       Lists the open lanes that need a line: new, or whose hash moved. Prints one JSON document { todo, holderStale, current }. Reads only.
 *   node scripts/coordination/plain-lines.mjs apply <batch.json> (--file F | --live) [--lanes-file J]
 *       The batch is an array of { id, hash, line } or { id, hash, keep: true } (keep = the title says it already). Each row is checked: the lane
 *       exists and is open, the hash is the lane's current hash, a holder line is never replaced, the line is one plain line of 25 words or fewer,
 *       and it holds no listed id. A bad row is refused with its reason; the good rows still write. A rerun of the same batch writes nothing.
 *       Without --file or --live it exits 2: the live file is written only with --live (the seat's word comes first).
 *
 * The lanes come from `node ~/.claude/scripts/lane.mjs board --json` run as a child process (one read path to the lane DB, no credentials here).
 * Only the id, title and scope of a lane are used. The note, the holder and the rationale are never read into a plan.
 * Exits: 0 done, 1 error, 2 usage, 3 the lanes or the listed-id list could not be read (nothing is stored).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countListed, readIdList } from './board-mask.mjs';

export const MAX_WORDS = 25;
const LOCK_STALE_MS = 5 * 60_000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FILE = path.join(os.homedir(), '.claude', 'state', 'plain-lines', 'lines.json');
const EMPTY = () => ({ version: 1, lines: {} });

/**
 * First 16 hex digits of sha256 over title, NUL, scope, written as the letters a to p (a for 0, p for 15). A missing scope is the empty text.
 * Letters only: a digit run in a stored hash could equal a listed number and fail the strict scan of the file.
 */
export function lineHash(title, scope) {
  const hex = createHash('sha256').update(`${title ?? ''}\u0000${scope ?? ''}`).digest('hex').slice(0, 16);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
}

/** One plain line: not empty, no line break or control character, at most 25 words, no listed id. The reason never holds the id. */
export function checkLine(line, ids) {
  if (typeof line !== 'string' || line.trim() === '') return { ok: false, reason: 'empty' };
  if (/[\u0000-\u001f\u007f]/.test(line)) return { ok: false, reason: 'not one plain line' };
  if (line.trim().split(/\s+/).length > MAX_WORDS) return { ok: false, reason: 'too long' };
  if (countListed(line, ids) > 0) return { ok: false, reason: 'listed id' };
  return { ok: true };
}

const own = (object, key) => Object.hasOwn(object, key);
const isOpen = (lane) => lane && typeof lane.id === 'string' && lane.state !== 'done';

/** The open lanes that need a line. A holder line whose hash moved is only named, never planned. */
export function planLanes(lanes, store) {
  const todo = [];
  const holderStale = [];
  let current = 0;
  for (const lane of Array.isArray(lanes) ? lanes : []) {
    if (!isOpen(lane)) continue;
    const hash = lineHash(lane.title, lane.scope);
    const record = own(store.lines, lane.id) ? store.lines[lane.id] : null;
    if (record === null) {
      todo.push({ id: lane.id, title: lane.title ?? '', scope: lane.scope ?? null, hash, why: 'new' });
    } else if (record.hash === hash) {
      current += 1;
    } else if (record.by === 'holder') {
      holderStale.push(lane.id);
    } else {
      todo.push({ id: lane.id, title: lane.title ?? '', scope: lane.scope ?? null, hash, why: 'changed' });
    }
  }
  return { todo, holderStale, current };
}

/** Pure: returns a new store and the lists. Only id, hash, line and keep of a row count; the writer and the time are set here. */
export function applyBatch(rows, lanes, store, ids, now) {
  const next = structuredClone(store);
  const byId = new Map((Array.isArray(lanes) ? lanes : []).filter(isOpen).map((lane) => [lane.id, lane]));
  const written = [];
  const skipped = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row === null || typeof row !== 'object' || typeof row.id !== 'string') {
      skipped.push({ id: null, reason: 'bad row' });
      continue;
    }
    const lane = byId.get(row.id);
    if (!lane) {
      skipped.push({ id: row.id, reason: 'no such lane' });
      continue;
    }
    const record = own(next.lines, row.id) ? next.lines[row.id] : null;
    if (record?.by === 'holder') {
      skipped.push({ id: row.id, reason: 'holder line' });
      continue;
    }
    const hash = lineHash(lane.title, lane.scope);
    if (row.hash !== hash) {
      skipped.push({ id: row.id, reason: 'lane changed' });
      continue;
    }
    let candidate;
    if (row.keep === true) {
      candidate = { hash, line: null, keep: true, at: now, by: 'batch' };
    } else {
      const check = checkLine(row.line, ids);
      if (!check.ok) {
        skipped.push({ id: row.id, reason: check.reason });
        continue;
      }
      candidate = { hash, line: row.line.trim(), at: now, by: 'batch' };
    }
    if (record && record.hash === hash && record.line === candidate.line && Boolean(record.keep) === Boolean(candidate.keep)) {
      skipped.push({ id: row.id, reason: 'unchanged' });
      continue;
    }
    next.lines[row.id] = candidate;
    written.push(row.id);
  }
  return { store: next, written, skipped };
}

/** A missing file is an empty store. A corrupt file or another version throws: it is never read as empty, so a write cannot wipe the lines. */
export function readStore(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return EMPTY();
    throw new Error('plain lines file is unreadable');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('plain lines file is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('plain lines file is not valid');
  if (parsed.version !== 1) throw new Error('plain lines file version is not 1');
  if (parsed.lines === null || typeof parsed.lines !== 'object' || Array.isArray(parsed.lines)) throw new Error('plain lines file is not valid');
  return parsed;
}

/** Atomic: a temp file in the same folder, then a rename. */
export function writeStore(file, store) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(store, null, 2)}\n`);
  fs.renameSync(temp, file);
}

/** One writer at a time. A lock older than 5 minutes is dead and is taken over. The lock is released when the work throws. */
export function withLock(file, work) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const take = () => fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
  try {
    take();
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    let age = 0;
    try {
      age = Date.now() - Number(JSON.parse(fs.readFileSync(lock, 'utf8')).at);
    } catch {
      age = Infinity;
    }
    if (!(age > LOCK_STALE_MS)) throw new Error('plain lines file is locked');
    fs.rmSync(lock, { force: true });
    take();
  }
  try {
    return work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// --- command line ---------------------------------------------------------------------------------------------------------------------------

function usage(message) {
  process.stderr.write(`plain-lines: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, positional: [], file: null, lanesFile: null, live: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--live') options.live = true;
    else if (arg === '--file') options.file = rest[++i] ?? usage('--file needs a path');
    else if (arg === '--lanes-file') options.lanesFile = rest[++i] ?? usage('--lanes-file needs a path');
    else if (arg.startsWith('--')) usage(`unknown option ${arg}`);
    else options.positional.push(arg);
  }
  return options;
}

function readLanes(lanesFile) {
  if (lanesFile) {
    const parsed = JSON.parse(fs.readFileSync(lanesFile, 'utf8'));
    return Array.isArray(parsed) ? parsed : parsed.lanes;
  }
  const cli = (process.env.PLAIN_LINES_TEST === '1' && process.env.LANE_CLI) || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
  const run = spawnSync(process.execPath, [cli, 'board', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error('the lane board could not be read');
  return JSON.parse(run.stdout).lanes;
}

function primaryRoot() {
  const run = spawnSync('git', ['-C', HERE, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  return run.status === 0 ? path.dirname(run.stdout.trim()) : path.resolve(HERE, '..', '..');
}

/** The listed ids. The test seam works only with PLAIN_LINES_TEST=1. An unreadable list stops the run: nothing is stored without the scan. */
function readListed() {
  if (process.env.PLAIN_LINES_TEST === '1' && process.env.PLAIN_LINES_LISTED_IDS) return JSON.parse(process.env.PLAIN_LINES_LISTED_IDS);
  for (const root of [path.resolve(HERE, '..', '..'), primaryRoot()]) {
    try {
      return readIdList(root);
    } catch {
      // try the next root
    }
  }
  throw new Error('the listed id list could not be read');
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.command !== 'plan' && options.command !== 'apply') usage('usage: plan [--file F] [--lanes-file J] | apply <batch.json> (--file F | --live) [--lanes-file J]');
  const file = options.file ?? DEFAULT_FILE;
  if (options.command === 'plan') {
    try {
      process.stdout.write(`${JSON.stringify(planLanes(readLanes(options.lanesFile), readStore(file)))}\n`);
      return 0;
    } catch (error) {
      process.stderr.write(`plain-lines: ${error.message}\n`);
      return 3;
    }
  }
  if (!options.file && !options.live) usage('apply needs --file <path> or --live (the live file is written only with --live)');
  if (options.file && options.live) usage('give --file or --live, not both');
  const batchPath = options.positional[0] ?? usage('apply needs a batch file');
  let rows;
  try {
    rows = JSON.parse(fs.readFileSync(batchPath, 'utf8'));
  } catch {
    usage('the batch file is not valid JSON');
  }
  if (!Array.isArray(rows)) usage('the batch file must be an array of rows');
  let lanes;
  let ids;
  try {
    lanes = readLanes(options.lanesFile);
    ids = readListed();
  } catch (error) {
    process.stderr.write(`plain-lines: ${error.message}; nothing stored\n`);
    return 3;
  }
  try {
    const result = withLock(file, () => {
      // No milliseconds: one batch writes one value to every row, and 3 digits can equal a listed number (strict scan).
      const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
      const outcome = applyBatch(rows, lanes, readStore(file), ids, now);
      if (outcome.written.length > 0) writeStore(file, outcome.store);
      return outcome;
    });
    process.stdout.write(`${JSON.stringify({ written: result.written, skipped: result.skipped })}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`plain-lines: ${error.message}\n`);
    return 1;
  }
}

const isMain = Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) process.exit(main(process.argv.slice(2)));

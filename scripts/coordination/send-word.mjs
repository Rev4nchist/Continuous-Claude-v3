#!/usr/bin/env node
/**
 * send-word.mjs -- card coord-clock-send. A seat or builder word with a time that comes from a clock read, never from typing.
 *
 * Usage: node scripts/coordination/send-word.mjs --file <text> --to <name> [--to <name2> ...] --lane <lane id> [--log <milestone file>] [--no-time] [--allow-typed]
 *
 *   --file         a text file with the token TIME (HH:MM and zone, e.g. "14:06 CST") and optionally TIME_S (HH:MM:SS and zone).
 *   --to           a receiver, one or more. Each gets one `lane.mjs say "<text>" --to <name> --lane <lane>` call.
 *                  --to holders      the owners of open lanes on the board (lane.mjs board --json, field owner_name), without the sender (me_name).
 *                  --to owner-of ID  the owner of lane ID. A lane that is not on the board is a refusal (exit 2). A lane on the board with no owner is skipped with one stderr line; when no receiver is left, the send is a refusal.
 *                  A group can sit next to named receivers; one name gets one call. The log line names every receiver.
 *                  A board that cannot be read, or no receiver left, is a refusal (exit 2): nothing sent.
 *   --kind K [--head H] [--reply-to EVENT_ID]  also appends one GATE line (gate-lines.mjs form) to --log, at column 0, after the log line, from
 *                  the same clock read as TIME. to= is the receiver, or "all" for more than one. head= is H or "-". ask= is the occurred_at of
 *                  \`lane.mjs inbox --id EVENT_ID --json\`, or "-" with no --reply-to. --kind needs --log; --head and --reply-to need --kind. A bad
 *                  value, or an event that cannot be read, is a refusal (exit 2) with nothing sent. A word that reached nobody writes no GATE line.
 *   A receiver on the board is addressed by the first 8 hex of its owner_session_id when the board gives one (two live sessions can share a
 *                  name). Names are compared the way lane.mjs reads them (trimmed, lower case): Alpha and alpha are one receiver.
 *   Flag words.laneDmOnlyWhenWatched in ~/.claude/state/seat-flags.json (off unless it is exactly true): a receiver whose DM was sent and whose
 *                  wake-watch heartbeat is live (lib/heartbeat.mjs) needs no SendMessage copy. stderr names who gets the lane DM only and who needs
 *                  SendMessage; with every receiver watched the text block is not printed. The lane DM itself always goes to every receiver.
 *   SRCTIME{HH:MM} in the text marks one time read from a source (a GitHub merge time). It passes the typed-time check, only that time, and the sent
 *                  text holds the plain HH:MM. A bare time elsewhere, also the same time, still exits 2. A token that is not HH:MM exits 2.
 *   A scan stop prints the scan rule names and the hit count only: never a line, a column or the token (the scan runs with --json).
 *   --lane         your lane id, passed to every say call.
 *   --log          a milestone file. One line is appended after the sends, never after a stop.
 *   --no-time      allow a text with no TIME token.
 *   --allow-typed  allow a typed clock time (HH:MM) in the text, for a time read from a source (a GitHub merge time). The log line records the flag.
 *
 * Order: refuse a text with no token (exit 2), refuse a typed clock time (exit 2), read the clock ONCE, fill every token from that one reading,
 * scan the filled text with scan-listed.mjs on stdin (exit 0 is the only pass; anything else stops: exit 1, nothing sent, no log, no text printed),
 * send one say call per receiver, append the log line, print the marker line and the filled text whole as the LAST output.
 * Status and errors go to stderr, before the text. The SendMessage copy is pasted from the block after the marker, never typed.
 *
 * Exit 0 sent, also when every unconfirmed receiver is QUIET (a known session id with no live wake-watch) and at least one receiver is confirmed.
 * Exit 1 the scan stopped the send, or a say failed, or a receiver that is not quiet is UNCONFIRMED, or nobody confirmed, or the log write failed after the sends (the receivers or the log
 * error are named on stderr; the scanned text is still printed). UNCONFIRMED: the say exited 1 (lane.mjs M4.1 "not confirmed") or timed out; the DM may
 * already be on the board, so check it before you resend. FAILED: the say could not start or exited with another code.
 * Exit 2 a refusal: wrong flags, a missing file, no TIME token, a typed clock time, a text that starts with two hyphens, a say command line over 32000
 * UTF-16 units as Windows quotes it (the margin under the 32767 limit is 767).
 *
 * Test seams, read ONLY when SEND_WORD_ALLOW_ENV is exactly "1" (a stray variable in a real shell does nothing):
 *   SEND_WORD_NOW_SEQ   a file with one ISO instant per line; each clock read consumes the first line.
 *   SEND_WORD_LANE_CLI  a script that stands in for lane.mjs.
 *   SEND_WORD_SCAN_CLI  a script that stands in for scan-listed.mjs.
 *   SEND_WORD_SAY_TIMEOUT_MS  a shorter say timeout in ms (default 60000).
 *   SEND_WORD_FLAGS     a JSON file that stands in for seat-flags.json.
 *   SEND_WORD_HEARTBEAT_DIR  a folder that stands in for ~/.claude/state/wake-watch.
 *
 * It never edits lane.mjs or scan-listed.mjs: both run as child processes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { KINDS, formatLine, formatTime } from './gate-lines.mjs';
import { defaultDir, isLive } from './lib/heartbeat.mjs';
import { markPath } from './wake-watch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MARKER = '=== SEND-WORD TEXT (copy this into SendMessage, nothing else) ===';
const ZONE = 'America/Chicago';
// One Windows command line holds 32767 UTF-16 units. The limit here is 32000: a margin of 767 units for what the count cannot see (the shell,
// the environment is separate, the quoting of a name with a space is counted but a future flag is not). The text is one argument of the say call.
// The count is the command line as Windows quoting writes it (card coord-followups-1127): each quote gets a backslash, a run of backslashes before
// a quote doubles, the argument is wrapped in quotes. Raw bytes are the wrong unit: 17000 quotes are 17 KB and 34000 units.
export const MAX_COMMAND_UNITS = 32000;
const SAY_TIMEOUT_MS = 60000;
const TYPED_TIME = /(?<!\d)\d{1,2}:\d{2}(?!\d)/;

const USAGE = 'usage: node scripts/coordination/send-word.mjs --file <text> --to <name> [--to <name2> ...] --lane <lane> [--log <file>] [--no-time] [--allow-typed]';

class Refusal extends Error {}

const seamsOn = (env) => env.SEND_WORD_ALLOW_ENV === '1';

/** The one clock read. The sequence seam consumes one line per read. */
export function readClock(env = process.env) {
  const seq = seamsOn(env) ? env.SEND_WORD_NOW_SEQ : '';
  if (!seq) return new Date();
  const lines = fs.readFileSync(seq, 'utf8').split('\n').filter(Boolean);
  if (lines.length === 0) throw new Refusal('send-word: the clock sequence is empty');
  fs.writeFileSync(seq, lines.length > 1 ? `${lines.slice(1).join('\n')}\n` : '');
  const d = new Date(lines[0]);
  if (Number.isNaN(d.getTime())) throw new Refusal('send-word: the clock sequence holds a bad instant');
  return d;
}

export const laneCliPath = (env = process.env) =>
  (seamsOn(env) && env.SEND_WORD_LANE_CLI) || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
export const scanCliPath = (env = process.env) =>
  (seamsOn(env) && env.SEND_WORD_SCAN_CLI) || path.join(HERE, 'scan-listed.mjs');

/** The say timeout in ms. A test seam shortens it, read only when SEND_WORD_ALLOW_ENV is "1". */
export function sayTimeoutMs(env = process.env) {
  const n = Number(seamsOn(env) ? env.SEND_WORD_SAY_TIMEOUT_MS : '');
  return Number.isInteger(n) && n > 0 ? n : SAY_TIMEOUT_MS;
}

/** UTF-16 units one argument takes on a Windows command line, quoted as Node and libuv quote it. */
export function escapedUnits(arg) {
  const s = String(arg);
  if (s !== '' && !/[ \t"]/.test(s)) return s.length; // libuv wraps only on a space, a tab or a quote
  let units = 2; // the wrapping quotes
  let slashes = 0;
  for (const ch of s) {
    if (ch === '\\') { slashes += 1; continue; }
    if (ch === '"') units += slashes * 2 + 2; // the run doubles, the quote gets its own backslash, then the quote
    else units += slashes;
    if (ch !== '"') units += ch.length;
    slashes = 0;
  }
  return units + slashes * 2; // a run before the closing quote doubles
}

/** The whole say command line: node, lane.mjs, say, the text, --to <longest name>, --lane <lane>, with the spaces between. */
export function commandUnits(text, names, lane, env = process.env) {
  const longest = names.reduce((a, b) => (escapedUnits(b) > escapedUnits(a) ? b : a), '');
  const parts = [process.execPath, laneCliPath(env), 'say', text, '--to', longest, '--lane', lane];
  return parts.reduce((n, p) => n + escapedUnits(p), 0) + parts.length - 1;
}

/** Chicago wall time of one instant: date, HH:MM, HH:MM:SS and the zone label (CST or CDT). */
export function chicago(d) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
    }).formatToParts(d).map((p) => [p.type, p.value]),
  );
  const hm = `${parts.hour}:${parts.minute}`;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hm, hms: `${hm}:${parts.second}`, zone: parts.timeZoneName };
}

export function fillTokens(text, d) {
  const c = chicago(d);
  return text.replace(/\bTIME_S\b/g, `${c.hms} ${c.zone}`).replace(/\bTIME\b/g, `${c.hm} ${c.zone}`);
}

function parseArgs(argv) {
  const a = { file: null, to: [], holders: false, ownerOf: [], lane: null, log: null, noTime: false, allowTyped: false, kind: null, head: null, replyTo: null };
  const value = (i) => {
    if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Refusal(USAGE);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--file') a.file = value(i++);
    else if (k === '--to') {
      const v = value(i++);
      if (v === 'holders') a.holders = true;
      else if (v === 'owner-of') { a.ownerOf.push(value(i)); i += 1; }
      else a.to.push(v);
    } else if (k === '--lane') a.lane = value(i++);
    else if (k === '--log') a.log = value(i++);
    else if (k === '--kind') a.kind = value(i++);
    else if (k === '--head') a.head = value(i++);
    else if (k === '--reply-to') a.replyTo = value(i++);
    else if (k === '--no-time') a.noTime = true;
    else if (k === '--allow-typed') a.allowTyped = true;
    else throw new Refusal(USAGE);
  }
  if (!a.file || (a.to.length === 0 && !a.holders && a.ownerOf.length === 0) || !a.lane) throw new Refusal(USAGE);
  checkKindFlags(a);
  return a;
}

/** --kind writes one GATE line into --log; --head and --reply-to only describe that line. Every bad value is a refusal before any send. */
function checkKindFlags(a) {
  if (a.kind === null) {
    if (a.head !== null || a.replyTo !== null) throw new Refusal('send-word: --head and --reply-to go with --kind');
    return;
  }
  if (!KINDS.includes(a.kind)) throw new Refusal(`send-word: unknown --kind: use ${KINDS.join(', ')}`);
  if (!a.log) throw new Refusal('send-word: --kind writes a GATE line into the log: give --log <the seat log>');
  if (a.head !== null && !/^[0-9a-f]{7,40}$/i.test(a.head)) throw new Refusal('send-word: --head must be 7 to 40 hex characters');
  if (a.replyTo !== null && !/^[1-9]\d{0,17}$/.test(a.replyTo)) throw new Refusal('send-word: --reply-to must be an event id (a whole number)');
}

/** When the builder's request arrived: occurred_at of `lane.mjs inbox --id N --json`. A read that fails is a refusal: no GATE line is guessed. */
function askTimeMs(eventId, env) {
  const r = spawnSync(process.execPath, [laneCliPath(env), 'inbox', '--id', eventId, '--json'], { encoding: 'utf8', timeout: 60000 });
  if (r.error || r.status !== 0) throw new Refusal('send-word: the event of --reply-to cannot be read (lane.mjs inbox --id failed): nothing sent');
  try {
    const ms = Date.parse(JSON.parse(r.stdout).occurred_at);
    if (Number.isNaN(ms)) throw new Error('time');
    return ms;
  } catch { throw new Refusal('send-word: the event of --reply-to has no readable occurred_at: nothing sent'); }
}

/** Offset of America/Chicago from UTC at one instant, in minutes (a GATE time is written in the seat's zone, never the machine's). */
function chicagoOffsetMin(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60000);
}

/** The one GATE line of this word. It uses the clock read of the word, so the word and the line agree. Throws on a bad field (a refusal, before any send). */
function gateLineFor(a, receivers, now, env) {
  const nowMs = now.getTime();
  const offsetAt = chicagoOffsetMin;
  // The receiver of the line is its handle (#sid8) when the board gave one: a session name can hold a colon or a comma, which a GATE field refuses.
  const to = receivers.length === 1 ? (receivers[0].sid8 ? `#${receivers[0].sid8}` : receivers[0].name) : 'all';
  const askMs = a.replyTo === null ? null : askTimeMs(a.replyTo, env);
  const ask = askMs === null ? undefined : formatTime(askMs, offsetAt(askMs));
  try {
    return formatLine({ kind: a.kind, to, head: a.head ?? undefined, ask }, { nowMs, offsetMin: offsetAt(nowMs), offsetAt });
  } catch (err) {
    const hint = /^bad receiver/.test(err.message) ? ' (the board gave no session id for this name: give the receiver as its handle, --to #<first 8 hex of the session id>)' : '';
    throw new Refusal(`send-word: the GATE line cannot be written: ${err.message}${hint}`);
  }
}

/** The board as lane.mjs prints it (`board --json`). A board that cannot be read is a refusal: no group target is guessed. */
function readBoard(env) {
  const r = spawnSync(process.execPath, [laneCliPath(env), 'board', '--json'], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Refusal('send-word: the board cannot be read (lane.mjs board --json failed): no group target resolved, nothing sent');
  try {
    const board = JSON.parse(r.stdout);
    if (!board || !Array.isArray(board.lanes)) throw new Error('shape');
    return board;
  } catch { throw new Refusal('send-word: the board output is not the expected JSON: no group target resolved, nothing sent'); }
}

/** lane.mjs trims and lowercases a name before it looks the session up, so two spellings of a name are one receiver. */
const foldName = (name) => String(name).trim().toLowerCase();
const SID_PREFIX = /^[0-9a-f]{8}/i;

/** The first 8 hex of the one session that owns an open lane under this folded name, or null (no lane, or two sessions share the name). */
function sessionIdOfName(board, key) {
  if (!board) return null;
  const ids = new Set(board.lanes
    .filter((l) => l.state !== 'done' && l.owner_name && foldName(l.owner_name) === key && typeof l.owner_session_id === 'string' && SID_PREFIX.test(l.owner_session_id))
    .map((l) => l.owner_session_id.slice(0, 8).toLowerCase()));
  return ids.size === 1 ? [...ids][0] : null;
}

/**
 * The receivers, as { name, address, sid8 }: the named ones, then `holders` (the owners of open lanes, without the sender) and `owner-of <lane>`.
 * A board entry is addressed by the first 8 hex of owner_session_id when the board gives one (two live sessions can share a name), else by name.
 * A named receiver whose folded name a board entry already carries is covered by that entry. One receiver once, in first-seen order; the first
 * spelling of a named receiver is the one addressed. An open lane has an owner name and a state other than done.
 */
export function resolveReceivers(a, env, { needIds = false } = {}) {
  const named = a.to.map((n) => ({ name: n.trim(), address: n.trim(), sid8: null, key: foldName(n) }));
  const fromBoard = [];
  const skippedLanes = [];
  if (needIds && named.length > 0 && !a.holders && a.ownerOf.length === 0) {
    // Only the watch flag needs the id of a named receiver, so a board that cannot be read here is not a refusal: the receiver is just not watched.
    let board = null;
    try { board = readBoard(env); } catch { /* not watched */ }
    for (const n of named) n.sid8 = sessionIdOfName(board, n.key);
  }
  if (a.holders || a.ownerOf.length > 0) {
    const board = readBoard(env);
    if (needIds) for (const n of named) n.sid8 = sessionIdOfName(board, n.key);
    const entry = (l) => {
      const sid8 = typeof l.owner_session_id === 'string' && SID_PREFIX.test(l.owner_session_id) ? l.owner_session_id.slice(0, 8).toLowerCase() : null;
      return { name: String(l.owner_name), address: sid8 ?? String(l.owner_name), sid8, key: sid8 ? `id:${sid8}` : foldName(l.owner_name) };
    };
    if (a.holders) {
      const me = board.me_name ? foldName(board.me_name) : null;
      for (const l of board.lanes) {
        if (!l.owner_name || l.state === 'done') continue;
        if (foldName(l.owner_name) === me || (board.me && l.owner_session_id === board.me)) continue;
        fromBoard.push(entry(l));
      }
    }
    for (const id of a.ownerOf) {
      const l = board.lanes.find((x) => x.id === id);
      // A lane that is not on the board is a typo: refuse the whole send. A lane on the board with no owner (a landed lane after `lane done`) has nobody to send to: skip it.
      if (!l) throw new Refusal('send-word: owner-of names a lane that is not on the board: nothing sent');
      if (!l.owner_name) { skippedLanes.push(id); continue; }
      fromBoard.push(entry(l));
    }
  }
  const coveredNames = new Set(fromBoard.filter((e) => e.sid8).map((e) => foldName(e.name)));
  const seen = new Set();
  const out = [];
  for (const e of [...named.filter((n) => !coveredNames.has(n.key)), ...fromBoard]) {
    if (seen.has(e.key)) continue;
    seen.add(e.key);
    out.push({ name: e.name, address: e.address, sid8: e.sid8 });
  }
  if (out.length === 0) {
    const why = skippedLanes.length ? `owner-of lane ${skippedLanes.join(', ')} has no owner` : 'holders names no one besides you';
    throw new Refusal(`send-word: no receiver (${why}): nothing sent`);
  }
  out.skipped = skippedLanes; // the caller says which lanes had no owner
  return out;
}

/** The heartbeat folder (seam SEND_WORD_HEARTBEAT_DIR); undefined means the default folder of lib/heartbeat.mjs. */
const heartbeatDir = (env) => (seamsOn(env) && env.SEND_WORD_HEARTBEAT_DIR) || undefined;

/** The flag words.laneDmOnlyWhenWatched, from ~/.claude/state/seat-flags.json (seam SEND_WORD_FLAGS). Off unless the file says exactly true. */
export function laneDmOnlyWhenWatched(env = process.env) {
  const file = (seamsOn(env) && env.SEND_WORD_FLAGS) || path.join(os.homedir(), '.claude', 'state', 'seat-flags.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8'))?.words?.laneDmOnlyWhenWatched === true; } catch { return false; }
}

// ---- the 10-minute no-ack rule (card coord-seat-wake-watch, ALSO point 2; D3) ----
const PENDING_FILE = 'dm-only-pending.jsonl';
/** D3: a receiver that got the lane DM only, with no sign of its watcher after this long, needs the SendMessage copy. */
export const NO_ACK_MS = 10 * 60_000;
const SID8_ONLY = /^[0-9a-f]{8}$/i;
const pendingPath = (env) => path.join(heartbeatDir(env) ?? defaultDir(), PENDING_FILE);

/** One line in the pending file for a lane-DM-only receiver. Returns null, or the reason when the line could not be written. */
export function recordPending(env, rec) {
  try {
    const file = pendingPath(env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(rec)}\n`);
    return null;
  } catch (err) { return err.message; }
}

/** The mark of the watcher of one session changed after `sinceMs`: it saw an event after the word was sent. */
function markMovedSince(env, sid8, sinceMs) {
  try { return fs.statSync(markPath(sid8, heartbeatDir(env) ?? defaultDir())).mtimeMs > sinceMs; } catch { return false; }
}

/** A claimed file of an earlier run is a leftover only after this long; a younger one belongs to a run that may still work on it. */
export const LEFTOVER_MIN_AGE_MS = 60_000;
const CLAIMED_NAME = /^dm-only-pending\.jsonl\.claimed-[0-9a-z-]+$/;
let claimSeq = 0;
/** A claim name no earlier call can hold: pid, time and a counter. A rename onto an existing claim would delete the records kept in it. */
const newClaimName = (file) => `${file}.claimed-${process.pid}-${Date.now().toString(36)}-${(claimSeq++).toString(36)}`;

/**
 * Takes a file as this run's own claim by one atomic rename. A rename keeps the old time of the file, and an old time marks a leftover, so the time is set to
 * now BEFORE the rename: the claim is never visible with an old time (CodeRabbit CLI run 2, minor). Throws when the file is gone or the rename fails.
 */
function takeClaim(file, from, hooks = {}) {
  const to = newClaimName(file);
  try { const now = new Date(); fs.utimesSync(from, now, now); } catch (err) {
    if (err.code === 'ENOENT') throw err; // nothing to take; any other error only risks an early read of the claim: a repeat, never a loss
  }
  fs.renameSync(from, to);
  if (typeof hooks.afterRename === 'function') hooks.afterRename(to);
  return to;
}

/** The claimed files in the pending folder that no live run can hold (older than LEFTOVER_MIN_AGE_MS) and that this run does not hold, as full paths. Throws when the folder cannot be scanned (a missing folder gives none). */
function leftoverClaims(file, own, readdir = fs.readdirSync) {
  const dir = path.dirname(file);
  let names = [];
  try { names = readdir(dir); } catch (err) {
    if (err.code === 'ENOENT') return []; // no folder yet: the normal first run
    throw err;
  }
  return names.filter((n) => CLAIMED_NAME.test(n)).map((n) => path.join(dir, n)).filter((p) => {
    if (own.includes(p)) return false;
    try { return Date.now() - fs.statSync(p).mtimeMs >= LEFTOVER_MIN_AGE_MS; } catch { return false; }
  });
}

/** The records that stay could not be appended to the pending file: keep them alone in the first readable claimed file and drop the other readable claims. If that fails too, every claimed file stays as it is. */
function keepInClaim(readable, keep) {
  try {
    const tmp = `${readable[0]}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, keep.map((l) => `${l}\n`).join(''));
    fs.renameSync(tmp, readable[0]);
    for (const claim of readable.slice(1)) fs.rmSync(claim, { force: true });
  } catch { /* every claimed file stays whole */ }
}

/**
 * `send-word.mjs --due-acks`: names each lane-DM-only receiver that is 10 minutes old with no ack. A record is read once: an acked record, a due one
 * and a damaged line are removed; a younger one stays. Exit 0 nothing due, exit 4 something due (one line each on stdout), exit 1 a failure: the pending
 * file cannot be claimed, a claimed file cannot be read or removed, or the records that stay cannot be given back. A failure never loses a record: the
 * claimed file stays on disk, and the next run reads it as a leftover once it is 60 s old. Every claim has its own name and is taken by one rename, so two
 * runs never hold one file. Never throws on a bad file.
 */
export function dueAcks(env, io, hooks = {}) {
  const file = pendingPath(env);
  // The file is claimed by a rename: a record that send-word appends from now on goes to a NEW file, so it can never be overwritten by the write-back
  // below (CodeRabbit CLI run 1, major). The records that stay are appended back to the pending file at the end.
  const claims = [];
  let failed = false;
  try { claims.push(takeClaim(file, file, hooks)); } catch (err) {
    if (err.code !== 'ENOENT') {
      io.err(`send-word: the pending file cannot be claimed (${err.message}): nothing was checked\n`);
      return 1;
    }
  }
  let leftovers = [];
  try { leftovers = leftoverClaims(file, claims, hooks.readdir); } catch (err) {
    failed = true;
    io.err(`send-word: the claim folder cannot be scanned (${err.message}): leftovers were not looked for
`);
  }
  if (typeof hooks.afterScan === 'function') hooks.afterScan();
  for (const left of leftovers) {
    // A leftover is taken by an atomic rename to this run's own name: when two runs see it, one rename wins and the other finds nothing.
    try { claims.push(takeClaim(file, left, hooks)); } catch (err) {
      if (err.code === 'ENOENT') continue;
      failed = true;
      io.err(`send-word: the leftover ${path.basename(left)} cannot be taken (${err.message}): it stays on disk and nothing in it was checked\n`);
    }
  }
  if (claims.length === 0) return failed ? 1 : 0;
  const readable = [];
  let lines = [];
  for (const claim of claims) {
    try { lines = lines.concat(fs.readFileSync(claim, 'utf8').split('\n').filter(Boolean)); readable.push(claim); } catch (err) {
      failed = true;
      io.err(`send-word: the claimed file ${path.basename(claim)} cannot be read (${err.message}): it is kept on disk and nothing in it was checked\n`);
    }
  }
  if (typeof hooks.afterRead === 'function') hooks.afterRead();
  const nowMs = readClock(env).getTime();
  const keep = [];
  const due = [];
  for (const line of lines) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec) || typeof rec.sid8 !== 'string' || !SID8_ONLY.test(rec.sid8) || typeof rec.name !== 'string' || !Number.isFinite(rec.sentAtMs)) continue;
    if (nowMs - rec.sentAtMs < NO_ACK_MS) { keep.push(line); continue; }
    if (!markMovedSince(env, rec.sid8, rec.sentAtMs)) due.push(rec);
  }
  let appended = true;
  try {
    if (keep.length > 0) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, keep.map((l) => `${l}\n`).join('')); }
  } catch (err) {
    appended = false;
    failed = true;
    keepInClaim(readable, keep);
    io.err(`send-word: the records that stay could not be given back (${err.message}); they are kept in ${path.basename(readable[0])}, and the next run reads that file\n`);
  }
  if (appended) {
    if (typeof hooks.afterAppend === 'function') hooks.afterAppend();
    // The records are back in the pending file. A removal error now never requeues them: the claim stays, and the next run may name a due record again (a repeat, never a loss).
    for (const claim of readable) {
      try { fs.rmSync(claim, { force: true }); } catch (err) {
        failed = true;
        io.err(`send-word: the claimed file ${path.basename(claim)} could not be removed (${err.message}): its records went back already, so a due record can be named again\n`);
      }
    }
  }
  for (const rec of due) io.out(`send-word: no ack from ${rec.name} 10 min after the lane DM (lane ${rec.lane ?? '-'}): send the SendMessage copy now\n`);
  return failed ? 1 : due.length > 0 ? 4 : 0;
}

const SRC_TIME = /SRCTIME\{([^}]*)\}/g;
const SRC_TIME_VALUE = /^(?:[01]?\d|2[0-3]):[0-5]\d$/;

/** SRCTIME{HH:MM} marks one time read from a source. Every token must hold a valid time. Returns the text with each token cut out, for the typed-time check. */
function checkSourceTimes(template) {
  for (const m of template.matchAll(SRC_TIME)) {
    if (!SRC_TIME_VALUE.test(m[1])) throw new Refusal('send-word: SRCTIME{...} must hold one time as HH:MM (for example SRCTIME{14:03})');
  }
  return template.replace(SRC_TIME, '');
}

/** The scan stop line: the rule names and the hit count only. A place, a context or a name that is not a plain rule word is never printed. */
function scanStopLine(scan) {
  const base = `send-word: the scan stopped the send (${scan.status})`;
  const tail = ': nothing sent, no log line, no text printed';
  if (scan.status !== 'exit 1') return `${base}${tail}\n`;
  try {
    const hits = JSON.parse(scan.stdout).files.flatMap((f) => (Array.isArray(f.hits) ? f.hits : []));
    const rules = [...new Set(hits.map((h) => h.rule).filter((r) => typeof r === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(r)))];
    return `${base}; rules ${rules.length ? rules.join(', ') : 'unnamed'}; ${hits.length} ${hits.length === 1 ? 'hit' : 'hits'}${tail}\n`;
  } catch { return `${base}${tail}\n`; }
}

/** The first words of the text, cut at a space so no number is split. */
function snippet(text) {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= 80) return one;
  const cut = one.slice(0, 80);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 1));
}

function scanAllows(filled, env) {
  const r = spawnSync(process.execPath, [scanCliPath(env), '--json', '-'], { input: filled, encoding: 'utf8', timeout: 60000 });
  return { ok: r.status === 0, status: r.error ? 'could not start' : `exit ${r.status}`, stdout: r.stdout ?? '' };
}

/**
 * One say call. 'sent', 'unconfirmed' or 'failed'. lane.mjs (M4.1) exits 1 with "not confirmed" when its insert failed, and the DM may already be on the
 * board. A timeout is the same: the insert may have run. Only a spawn that could not start, or an exit other than 1, is a plain failure.
 */
function say(name, lane, text, env) {
  const r = spawnSync(process.execPath, [laneCliPath(env), 'say', text, '--to', name, '--lane', lane], { encoding: 'utf8', timeout: sayTimeoutMs(env) });
  if (r.error) return r.error.code === 'ETIMEDOUT' ? 'unconfirmed' : 'failed';
  if (r.status === 0) return 'sent';
  return r.status === 1 ? 'unconfirmed' : 'failed';
}

export function main(argv, env = process.env, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  try {
    if (argv.includes('--due-acks')) {
      if (argv.length !== 1) throw new Refusal('send-word: --due-acks takes no other flag');
      return dueAcks(env, io);
    }
    const a = parseArgs(argv);
    let raw;
    try { raw = fs.readFileSync(a.file, 'utf8'); } catch { throw new Refusal(`send-word: cannot read ${a.file}`); }
    const template = raw.replace(/\n+$/, '');
    if (!a.noTime && !/\bTIME(_S)?\b/.test(template)) throw new Refusal('send-word: no TIME token in the text (add TIME, or pass --no-time)');
    const withoutSource = checkSourceTimes(template);
    if (!a.allowTyped && TYPED_TIME.test(withoutSource)) throw new Refusal('send-word: a typed clock time is in the text: use TIME, or SRCTIME{HH:MM} for one time read from a source, or pass --allow-typed for every time');
    const watchFlag = laneDmOnlyWhenWatched(env);
    // --kind writes a GATE line named by the handle, so it needs the session id of a named receiver too.
    const receivers = resolveReceivers(a, env, { needIds: watchFlag || a.kind !== null });
    for (const id of receivers.skipped ?? []) process.stderr.write(`send-word: lane ${id} has no owner: skipped\n`);

    const now = readClock(env);
    const filled = fillTokens(template, now).replace(SRC_TIME, '$1');
    const units = commandUnits(filled, receivers.map((r) => r.address), a.lane, env);
    if (units > MAX_COMMAND_UNITS) throw new Refusal(`send-word: the say command line would be ${units} units, over ${MAX_COMMAND_UNITS} (one Windows command line holds 32767, quotes and backslashes count extra): shorten the text`);

    // A text that starts with two hyphens would be the first word after `say` and could read as a flag.
    if (filled.startsWith('--')) throw new Refusal('send-word: the text starts with two hyphens (the say command could read it as a flag): change the first words');

    // The GATE line is built before any send, so a bad field or an unreadable event refuses with nothing sent.
    const gateLine = a.kind === null ? null : gateLineFor(a, receivers, now, env);

    const scan = scanAllows(filled, env);
    if (!scan.ok) {
      io.err(scanStopLine(scan));
      return 1;
    }

    const sent = [];
    const failed = [];
    const unconfirmed = [];
    for (const r of receivers) {
      const result = say(r.address, a.lane, filled, env);
      (result === 'sent' ? sent : result === 'unconfirmed' ? unconfirmed : failed).push(r);
    }
    const names = (list) => list.map((r) => r.name).join(', ');

    // The sends are done. A log write that fails must not lose their result: name the error, still print the text, exit 1.
    let logError = null;
    if (a.log) {
      try {
        const c = chicago(now);
        const line = `- ${c.date} ${c.hm} ${c.zone} send-word to ${names(receivers)} lane ${a.lane}: ${snippet(filled)}`
          + `${a.allowTyped ? ' [typed-time allowed]' : ''}${failed.length ? ` FAILED: ${names(failed)}` : ''}`
          + `${unconfirmed.length ? ` UNCONFIRMED: ${names(unconfirmed)}` : ''}`;
        fs.mkdirSync(path.dirname(path.resolve(a.log)), { recursive: true });
        fs.appendFileSync(a.log, `\n${line}\n`);
        // One GATE line at column 0, only for a word that reached someone.
        if (gateLine && sent.length > 0) fs.appendFileSync(a.log, `${gateLine}\n`);
      } catch (err) { logError = err.message; }
    }

    const sentText = sent.length ? names(sent) : 'nobody';
    if (failed.length) io.err(`send-word: say failed for ${names(failed)}; sent to ${sentText}\n`);
    // Card sendword-quiet-receiver: a QUIET receiver (its session id is known and it has no live wake-watch) that does not confirm is not a reason to fail
    // a word the others confirmed. It is named, it may already have the DM, and it is never resent. A receiver with no known session id counts as live.
    const quiet = unconfirmed.filter((r) => r.sid8 && !isLive(r.sid8, { dir: heartbeatDir(env) }).live);
    const loud = unconfirmed.filter((r) => !quiet.includes(r));
    if (loud.length) io.err(`send-word: say unconfirmed for ${names(loud)}: it may already be on the board, so check the board before you resend; sent to ${sentText}\n`);
    if (quiet.length) io.err(`send-word: say unconfirmed for ${names(quiet)} (quiet: no live wake-watch): it may already be on the board; not resent; sent to ${sentText}\n`);
    if (!failed.length && !unconfirmed.length) io.err(`send-word: sent to ${names(sent)}\n`);
    if (logError) io.err(`send-word: the log line was NOT written (${logError}); the sends above are done\n`);

    // Flag words.laneDmOnlyWhenWatched (off unless the flag file says true): a receiver whose DM was sent and whose heartbeat is live gets the lane DM only.
    // Everyone else, a failed or unconfirmed send included, still needs the SendMessage copy. With every receiver watched the block is left out.
    const liveReceivers = watchFlag ? sent.filter((r) => r.sid8 && isLive(r.sid8, { dir: heartbeatDir(env) }).live) : [];
    // The 10-minute no-ack rule (D3): each lane-DM-only receiver is recorded, and `--due-acks` names the ones with no ack after 10 minutes.
    // A receiver whose record cannot be written has no such fallback, so it keeps the SendMessage copy (CodeRabbit CLI run 1).
    const watched = liveReceivers.filter((r) => {
      const why = recordPending(env, { sid8: r.sid8, name: r.name, sentAtMs: now.getTime(), lane: a.lane });
      if (why) io.err(`send-word: the no-ack record for ${r.name} was NOT written (${why}): send the SendMessage copy to them\n`);
      return !why;
    });
    const needsMessage = receivers.filter((r) => !watched.includes(r));
    if (watched.length > 0) {
      io.err(`send-word: lane DM only: ${names(watched)}\n`);
      io.err(needsMessage.length ? `send-word: SendMessage: ${names(needsMessage)}\n` : 'send-word: no SendMessage needed: every receiver has a live heartbeat\n');
    }
    if (needsMessage.length > 0) io.out(`${MARKER}\n${filled}\n`);
    // A word that nobody confirmed still fails, even when every receiver is quiet.
    return failed.length || loud.length || logError || (quiet.length && sent.length === 0) ? 1 : 0;
  } catch (err) {
    if (!(err instanceof Refusal)) { io.err(`send-word: internal error: ${err.message}\n`); return 1; }
    io.err(`${err.message}\n`);
    return 2;
  }
}

const isMain = (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exitCode = main(process.argv.slice(2));

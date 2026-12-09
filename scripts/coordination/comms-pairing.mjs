#!/usr/bin/env node
/**
 * comms-pairing -- card comms-latency, part (3). A read-only script that measures how fast a word reaches the receiver and how fast the receiver acts.
 * Plan: .claudedocs/coordination/comms/2026-12-09-comms-plan.md, section 4. Stage method: .claudedocs/card-latency/report.md.
 *
 * It reads session transcripts (~/.claude/projects/<repo>/*.jsonl) and the lane board. It writes nothing, not even a cache.
 *
 * Three kinds of row are read from a transcript:
 *   send     an assistant tool_use named SendMessage, or a PowerShell/Bash call that runs `lane.mjs say` (the --to value is the receiver).
 *   arrival  a `user` row that starts "Another Claude session sent a message:" (the receiver was idle), or an `attachment` row of type
 *            queued_command (the message came in mid-turn: busy). Both carry `<cross-session-message from-name="...">`.
 *   act      the next assistant row with a tool_use after the arrival: the first thing the receiver did.
 * A send pairs with the nearest arrival whose from-name is the sender's name, whose text holds the first 60 characters of the send, and that
 * is not older than the send. Each arrival pairs once. A `say --to` has no arrival row: it pairs with the first row of the receiver that holds
 * the first 40 characters of the say text (the lane banner), via 'say'.
 * Times: arriveS = arrival - send, actS = act - arrival, totalS = act - send. An arrival with no later tool call has no actS (null).
 * Path: builder-to-seat, seat-to-builder or builder-to-builder. A session is the seat when its name has "Program Seat".
 *
 * Counts also: sends with no arrival (unpaired), lane says in all, with --to, and "seat word no --to" (a say that starts with a seat word
 * and has no --to; a heuristic, named in the output). WAITS ON lanes with no live wake-watch heartbeat now (lib/heartbeat.mjs isLive): a count
 * at run time, not a history.
 *
 * The output holds counts and times only: no session id, pipe name, label or message text.
 *
 * Usage: node scripts/coordination/comms-pairing.mjs [--day YYYY-MM-DD] [--dir <transcript folder>] [--tz-offset-min N] [--json] [--no-lanes]
 * Exit: 0 ok | 1 usage | 2 no transcript in the folder | 4 internal error.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isLive } from './lib/heartbeat.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_BYTES = 300 * 1024 * 1024;
const SEND_KEY = 60;
const BANNER_KEY = 40;
const SEAT_RE = /Program Seat/i;
const SEAT_WORD = /^(START|END|READY|SLOT ASK|HANDOFF DONE|SYNC DONE|SYNC NOW|LAND|GO ASK|CLAIMED|BLOCKED|WRAP)\b/i;
const IDLE_HEAD = 'Another Claude session sent a message:';
const FROM_NAME = /<cross-session-message[^>]*\bfrom-name="([^"]*)"[^>]*>\n?([\s\S]*?)(?:\n<\/cross-session-message>|$)/;
const SAY_CMD = /lane\.mjs["']?\s+say\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')([\s\S]*)$/;
const TO_FLAG = /--to\s+(?:"([^"]*)"|'([^']*)'|(\S+))/;

class Usage extends Error {}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const tsOf = (o) => { const t = Date.parse(o.timestamp); return Number.isFinite(t) ? t : null; };

/** Parse one transcript. Never throws on a bad line: it counts it in `skipped`. */
export function parseSession(text, file = '') {
  const s = { file, sid: path.basename(file, '.jsonl'), label: '', sends: [], says: [], arrivals: [], acts: [], skipped: 0, lines: [] };
  for (const line of text.split('\n')) {
    if (!line) continue;
    s.lines.push(line);
    if (line.startsWith('{"type":"api-')) continue; // the large request records: no message rows
    let o;
    try { o = JSON.parse(line); } catch { s.skipped += 1; continue; }
    if (o.type === 'custom-title' && typeof o.customTitle === 'string') { s.label = o.customTitle; continue; }
    const ts = tsOf(o);
    if (ts === null) continue;
    if (o.type === 'assistant') {
      const content = Array.isArray(o.message?.content) ? o.message.content : [];
      const uses = content.filter((b) => b && b.type === 'tool_use');
      if (uses.length) s.acts.push(ts);
      for (const b of uses) {
        if (b.name === 'SendMessage' && typeof b.input?.message === 'string') s.sends.push({ ts, to: String(b.input.to ?? ''), text: b.input.message });
        else if ((b.name === 'PowerShell' || b.name === 'Bash') && typeof b.input?.command === 'string') {
          const say = sayOf(b.input.command);
          if (say) s.says.push({ ts, ...say });
        }
      }
      continue;
    }
    const arrival = arrivalOf(o);
    if (arrival) s.arrivals.push({ ts, ...arrival, used: false });
  }
  return s;
}

function sayOf(command) {
  const m = SAY_CMD.exec(command);
  if (!m) return null;
  const text = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2];
  const t = TO_FLAG.exec(m[3] ?? '');
  return { text, to: t ? (t[1] ?? t[2] ?? t[3]) : null };
}

function arrivalOf(o) {
  let raw = null;
  let kind = null;
  if (o.type === 'user' && typeof o.message?.content === 'string' && o.message.content.startsWith(IDLE_HEAD)) { raw = o.message.content; kind = 'idle'; }
  else if (o.type === 'attachment' && o.attachment?.type === 'queued_command' && typeof o.attachment.prompt === 'string') { raw = o.attachment.prompt; kind = 'busy'; }
  if (!raw) return null;
  const m = FROM_NAME.exec(raw);
  return m ? { kind, from: m[1], body: norm(m[2]) } : null;
}

const isSeat = (label) => SEAT_RE.test(label || '');
const pathOf = (fromLabel, toLabel) => (isSeat(toLabel) ? 'builder-to-seat' : isSeat(fromLabel) ? 'seat-to-builder' : 'builder-to-builder');

/** The first tool call of the receiver after `ts`, or null. `acts` is in file order, so it is sorted. */
function firstAct(acts, ts) { for (const a of acts) if (a > ts) return a; return null; }

/** Pair every SendMessage and every `say --to` with the receiver's row. Returns { pairs, unpaired, sayStats, skipped }.
 *  `inDay(ms)` limits the lane say counts to one day (the sends are filtered by the caller). */
export function pairSends(sessions, { inDay = () => true } = {}) {
  const pairs = [];
  const unpaired = [];
  const sayStats = { total: 0, withTo: 0, seatWordNoTo: 0, unpaired: 0 };
  const byLabel = (name) => sessions.filter((x) => x.label && (x.label === name || name.startsWith(x.label)));
  for (const sender of sessions) {
    for (const send of sender.sends) {
      const key = norm(send.text).slice(0, SEND_KEY);
      let best = null;
      let bestSess = null;
      for (const r of sessions) {
        if (r === sender) continue;
        for (const a of r.arrivals) {
          if (a.used || a.from !== sender.label || a.ts < send.ts - 1000 || !a.body.includes(key)) continue;
          if (!best || a.ts < best.ts) { best = a; bestSess = r; }
        }
      }
      if (!best) { unpaired.push({ sendAt: send.ts, path: pathOf(sender.label, send.to) }); continue; }
      best.used = true;
      const act = firstAct(bestSess.acts, best.ts);
      pairs.push({ via: 'send', path: pathOf(sender.label, bestSess.label), kind: best.kind, sendAt: send.ts,
        arriveS: (best.ts - send.ts) / 1000, actS: act === null ? null : (act - best.ts) / 1000, totalS: act === null ? null : (act - send.ts) / 1000 });
    }
    for (const say of sender.says) {
      if (!inDay(say.ts)) continue;
      sayStats.total += 1;
      if (say.to) sayStats.withTo += 1;
      else if (!isSeat(sender.label) && SEAT_WORD.test(norm(say.text))) sayStats.seatWordNoTo += 1;
      if (!say.to) continue;
      const needle = JSON.stringify(norm(say.text).slice(0, BANNER_KEY)).slice(1, -1);
      let hit = null;
      let hitSess = null;
      for (const r of byLabel(say.to)) {
        if (r === sender) continue;
        for (const line of r.lines) {
          if (!line.includes(needle)) continue;
          const m = /"timestamp":"([^"]+)"/.exec(line);
          const ts = m ? Date.parse(m[1]) : NaN;
          if (Number.isFinite(ts) && ts >= say.ts && (hit === null || ts < hit)) { hit = ts; hitSess = r; }
        }
      }
      if (hit === null) { sayStats.unpaired += 1; continue; }
      const act = firstAct(hitSess.acts, hit);
      pairs.push({ via: 'say', path: pathOf(sender.label, hitSess.label), kind: 'banner', sendAt: say.ts,
        arriveS: (hit - say.ts) / 1000, actS: act === null ? null : (act - hit) / 1000, totalS: act === null ? null : (act - say.ts) / 1000 });
    }
  }
  return { pairs, unpaired, sayStats, skipped: sessions.reduce((n, x) => n + x.skipped, 0) };
}

/** Nearest rank percentile (p in 1..100) of a list of numbers, or null for an empty list. Does not change its input. */
export function percentile(values, p) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.max(1, Math.ceil((p / 100) * v.length)) - 1];
}

const stat = (vals) => ({ median: percentile(vals, 50), p90: percentile(vals, 90), n: vals.filter((x) => Number.isFinite(x)).length });

/** The local day (YYYY-MM-DD) of an epoch ms, for a timezone offset in minutes east of UTC. */
const dayOf = (ms, tzOffsetMin) => new Date(ms + tzOffsetMin * 60_000).toISOString().slice(0, 10);

/** One row per path, via and kind: n, and median and p90 of arrive, act and total. Filters by local day when `day` is set. */
export function summarize(pairs, { day = null, tzOffsetMin = 0 } = {}) {
  const groups = new Map();
  for (const p of pairs) {
    if (day && dayOf(p.sendAt, tzOffsetMin) !== day) continue;
    const key = `${p.path}|${p.via ?? 'send'}|${p.kind}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, g]) => {
    const [pathName, via, kind] = key.split('|');
    return { path: pathName, via, kind, n: g.length, arrive: stat(g.map((x) => x.arriveS)), act: stat(g.map((x) => x.actS)), total: stat(g.map((x) => x.totalS)) };
  });
}

// Same rule as the Stop nudge (.claude/hooks/src/shared/wait-nudge.ts): the WAITS ON value ends at "NEXT:". "nothing", "none", "n/a" and an empty value are no wait.
const WAITS_VALUE = /\bWAITS\s+ON\s*:\s*([\s\S]*?)(?=\bNEXT\s*:|$)/i;
const NO_WAIT = /^(?:nothing|none|n\/a)\b/i;
function waitsOnSomething(note) {
  const m = WAITS_VALUE.exec(note || '');
  const value = m ? m[1].replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, '') : '';
  return value !== '' && !NO_WAIT.test(value);
}

/** Lanes that say WAITS ON a real thing and are held (state active): how many, and how many have no live wake-watch heartbeat. */
export function countWaitsOnNoWatcher(lanes, live = (sid8) => isLive(sid8)) {
  const waiting = lanes.filter((l) => l.state === 'active' && l.owner_session_id && waitsOnSomething(l.note));
  const bad = waiting.filter((l) => !live(String(l.owner_session_id).slice(0, 8)).live);
  return { waiting: waiting.length, noWatcher: bad.length, lanes: bad.map((l) => l.id) };
}

const fmt = (x) => (x === null || x === undefined ? '-' : String(Math.round(x * 10) / 10));
const cell = (s) => `${fmt(s.median)}/${fmt(s.p90)}`;

export function report({ rows, unpaired, sayStats, skipped, waits, day, files = 0, tooBig = 0 }) {
  const out = [`comms-pairing ${day ?? 'all days'}: seconds, median/p90 (n). arrive = send to arrival, act = arrival to first tool call, total = send to first tool call`];
  for (const r of rows) out.push(`${r.path.padEnd(18)} ${r.via.padEnd(4)} ${r.kind.padEnd(6)} n=${String(r.n).padEnd(3)} arrive ${cell(r.arrive)} act ${cell(r.act)} (${r.act.n}) total ${cell(r.total)} (${r.total.n})`);
  if (!rows.length) out.push('no paired word in this window');
  out.push(`unpaired sends (no arrival row found): ${unpaired}`);
  out.push(`lane say: ${sayStats.total} in all, ${sayStats.withTo} with --to, seat word with no --to (heuristic by the first word): ${sayStats.seatWordNoTo}, say --to with no banner found: ${sayStats.unpaired}`);
  if (waits) out.push(`WAITS ON lanes held: ${waits.waiting}, with no live wake-watch now: ${waits.noWatcher}`);
  out.push(`transcripts read: ${files}${tooBig ? `, skipped as too large: ${tooBig}` : ''}`);
  if (skipped) out.push(`damaged transcript lines skipped: ${skipped}`);
  return out.join('\n');
}

function parseArgs(argv) {
  const a = { day: null, dir: null, tz: null, json: false, lanes: true };
  for (let i = 0; i < argv.length; i += 1) {
    const f = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Usage(`comms-pairing: ${f} needs a value`); i += 1; return argv[i]; };
    if (f === '--day') a.day = val();
    else if (f === '--dir') a.dir = val();
    else if (f === '--tz-offset-min') a.tz = Number(val());
    else if (f === '--json') a.json = true;
    else if (f === '--no-lanes') a.lanes = false;
    else throw new Usage(`comms-pairing: unknown flag ${f}`);
  }
  if (a.day !== null && !/^\d{4}-\d{2}-\d{2}$/.test(a.day)) throw new Usage('comms-pairing: --day is YYYY-MM-DD');
  if (a.tz !== null && !Number.isFinite(a.tz)) throw new Usage('comms-pairing: --tz-offset-min is a number');
  return a;
}

const defaultDir = () => path.join(os.homedir(), '.claude', 'projects', 'C--Users-dkhay-continuous-claude');

function boardLanes() {
  try {
    const shim = path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
    return JSON.parse(execFileSync(process.execPath, [shim, 'board', '--json'], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })).lanes ?? [];
  } catch { return null; }
}

export function run(argv) {
  let a;
  try { a = parseArgs(argv); } catch (e) { return { code: 1, out: '', err: e.message }; }
  try {
    const dir = a.dir ?? defaultDir();
    const tz = a.tz ?? -new Date().getTimezoneOffset();
    const dayStart = a.day ? Date.parse(`${a.day}T00:00:00.000Z`) - tz * 60_000 : 0;
    const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')) : [];
    if (!all.length) return { code: 2, out: '', err: 'comms-pairing: no transcript (.jsonl) in the folder' };
    // A transcript last written before the day began holds no send of that day. A file over MAX_BYTES is skipped and counted: one string cannot hold it.
    const stats = all.map((f) => ({ f, st: fs.statSync(path.join(dir, f)) })).filter((x) => x.st.mtimeMs >= dayStart);
    const big = stats.filter((x) => x.st.size > MAX_BYTES).length;
    const sessions = stats.filter((x) => x.st.size <= MAX_BYTES).map((x) => parseSession(fs.readFileSync(path.join(dir, x.f), 'utf8'), x.f));
    const inDay = (ms) => !a.day || dayOf(ms, tz) === a.day;
    const { pairs, unpaired, sayStats, skipped } = pairSends(sessions, { inDay });
    const lanes = a.lanes ? boardLanes() : null;
    const waits = lanes ? countWaitsOnNoWatcher(lanes) : null;
    const rows = summarize(pairs, { day: a.day, tzOffsetMin: tz });
    const data = { rows, unpaired: unpaired.filter((u) => inDay(u.sendAt)).length, sayStats, skipped, waits, day: a.day, files: sessions.length, tooBig: big };
    return { code: 0, out: a.json ? JSON.stringify(data, null, 2) : report(data), err: '' };
  } catch (e) { return { code: 4, out: '', err: `comms-pairing: internal error: ${e.message}` }; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exit(r.code);
}
void HERE;

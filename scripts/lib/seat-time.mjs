/**
 * seat-time: one reader for the times in the seat history (card si-keep-and-time).
 *
 *   readLogTimes(text)  one row for each line of a seat log that carries a stamp: { line, ms, day, from } or { line, ms: null, reason }.
 *   stampFromName(name) the time in a file name: { ms, day } or null.
 *   centralDay(ms)      the Central calendar day of an instant, 'YYYY-MM-DD', or null.
 *
 * Central time is America/Chicago by the zone rules, never the zone of the machine. A CST or CDT label only settles the hour
 * that repeats in the fall: people write "CST" all year. A year or a day that a line does not carry comes from the line
 * above it, never from the clock. The year is the one nearest to that instant. The day follows file order: the first time the
 * clock comes round after it, so a pause moves the day on. A pause of over 24 hours with no dated line cannot be seen.
 * A line with nothing to lean on is unknown. GATE lines go through parseGateLine, the reader that owns their form; a line
 * inside a ``` fence is an example and is skipped, as in gate-lines.
 */
import { parseGateLine } from '../coordination/gate-lines.mjs';

const MIN = 60_000;
const DAY = 86_400_000;
/** How far a time-only line may stand behind the line above it. Dated lines in the real log step back 8 minutes at most. */
const LATE = 60 * MIN;
const chicago = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** The Central wall clock of an instant, written as if it were UTC. */
function wallOf(ms) {
  const p = Object.fromEntries(chicago.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** A real date and clock as a UTC number, else null: 02-30 and 25:10 are refused, not rolled over. */
function wallClock(year, month, day, hour, minute, second = 0) {
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const d = new Date(ms);
  const same = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
    && d.getUTCHours() === hour && d.getUTCMinutes() === minute && d.getUTCSeconds() === second;
  return same ? ms : null;
}

/** The instant of a Central wall clock. Two instants share a clock in the fall: CST is the later one. */
function fromCentral(wall, label) {
  if (wall === null) return null;
  const hits = [5, 6].map((h) => wall + h * 60 * MIN).filter((ms) => wallOf(ms) === wall);
  if (hits.length === 0) return wall + 6 * 60 * MIN; // the hour that the spring change skips
  return label === 'CST' ? hits[hits.length - 1] : hits[0];
}

export function centralDay(ms) {
  return Number.isFinite(ms) ? new Date(wallOf(ms)).toISOString().slice(0, 10) : null;
}

const nearest = (values, anchor) => values.filter((v) => v !== null).sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor))[0] ?? null;

const CLOCK = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?(?!\d)`;
const DATE = String.raw`(\d{4})-(\d{2})-(\d{2})`;
const ZONE = String.raw`(?: (C[SD]T|CT)\b)?`;
/** A dated stamp: it leads a bullet, or stands anywhere in a heading. */
const DATED = [new RegExp(`^\\s*- ${DATE}[ T]${CLOCK}${ZONE}`), new RegExp(`^#{2,} .*?${DATE}[ T]${CLOCK}${ZONE}`)];
/** A bullet that starts with a clock, with or without MM-DD. */
const CLOCKED = new RegExp(`^\\s*- ${CLOCK}${ZONE}(?: (\\d{2})-(\\d{2})\\b)?`);
/** A list or heading line with a clock near its start that no form reads: it is counted, never guessed. */
const UNREAD = new RegExp(`^(?:#{2,}|\\s*-) .{0,40}?${CLOCK}`);

function readLine(line, anchor) {
  if (/^GATE\s+\d{4}-/.test(line)) {
    const gate = parseGateLine(line);
    return gate.ok ? { ms: gate.line.timeMs, from: 'line' } : { ms: null, reason: `bad GATE line: ${gate.reason}` };
  }
  for (const form of DATED) {
    const m = form.exec(line);
    if (!m) continue;
    const ms = fromCentral(wallClock(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] ?? 0)), m[7]);
    return ms === null ? { ms, reason: 'not a real date or clock' } : { ms, from: 'line' };
  }
  const m = CLOCKED.exec(line);
  if (!m) return UNREAD.test(line) ? { ms: null, reason: 'no leading stamp' } : null;
  const [, hour, minute, second = '0', label, month, day] = m;
  if (anchor === null) return { ms: null, reason: month ? 'no year: no dated line before this line' : 'no date before this line' };
  const at = new Date(wallOf(anchor));
  const year = at.getUTCFullYear();
  const clock = [+hour, +minute, +second];
  const candidates = month
    ? [year - 1, year, year + 1].map((y) => wallClock(y, +month, +day, ...clock))
    : [-1, 0, 1].map((n) => {
      const d = new Date(at.getTime() + n * DAY);
      return wallClock(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), ...clock);
    });
  const found = candidates.map((w) => fromCentral(w, label));
  const ms = month ? nearest(found, anchor) : found.find((v) => v !== null && v >= anchor - LATE) ?? null;
  return ms === null ? { ms, reason: 'not a real date or clock' } : { ms, from: month ? 'year-inferred' : 'date-inferred' };
}

export function readLogTimes(text) {
  const rows = [];
  let anchor = null;
  let fenced = false;
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (/^\s*```/.test(line)) { fenced = !fenced; return; }
    if (fenced) return;
    const hit = readLine(line, anchor);
    if (!hit) return;
    if (hit.ms !== null) anchor = hit.ms;
    rows.push({ line: i + 1, ...hit, ...(hit.ms === null ? {} : { day: centralDay(hit.ms) }) });
  });
  return rows;
}

const stamp = (ms) => (ms === null ? null : { ms, day: centralDay(ms) });
const local = (y, mo, d, h, mi, s = 0) => stamp(fromCentral(wallClock(+y, +mo, +d, +h, +mi, +s)));

export function stampFromName(name) {
  const text = String(name);
  let m = /(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:\.(\d{3}))?Z/.exec(text);
  if (m) {
    const wall = wallClock(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
    return stamp(wall === null ? null : wall + Number(m[7] ?? 0));
  }
  m = /^0(\d{13})-/.exec(text); // seat-facts row names: the epoch in milliseconds
  if (m) return stamp(Number(m[1]));
  m = /(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})/.exec(text);
  if (m) return local(m[1], m[2], m[3], m[4], m[5]);
  m = /(\d{4})-(\d{2})-(\d{2})-pre-pr-[0-9a-f]+-(\d{2})(\d{2})(\d{2})\b/.exec(text);
  if (m) return local(m[1], m[2], m[3], m[4], m[5], m[6]);
  m = /(\d{4})-(\d{2})-(\d{2})-counsel-(\d{2})(\d{2})\b/.exec(text);
  return m ? local(m[1], m[2], m[3], m[4], m[5]) : null;
}

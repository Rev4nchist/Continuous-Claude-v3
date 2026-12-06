/**
 * v1-render -- the counts, the join and the notes check of the v1 Done page (card pages-v1-join-count).
 * Pure: no file, no clock, no network. The data is the output of extract-check.mjs (git-ignored); the notes are v1-notes.json:
 * { tests: { "<id>": { status, evidence_ref, evidence_at } } }. The id rule lives in extract-check.mjs (testId, joinTests): this file imports it.
 */
import { joinTests, SCHEMA } from './extract-check.mjs';

const STATUS_KEYS = SCHEMA.statuses;

/** The tests of the data joined by id, with the status a note sets laid over the status of the data. */
export function joinById(data, notes) {
  const overrides = (notes && notes.tests) || {};
  return joinTests(data.arrays).map((t) => {
    const o = overrides[t.id];
    return o ? { ...t, default_status: t.status, status: o.status, evidence_ref: o.evidence_ref, evidence_at: o.evidence_at } : { ...t };
  });
}

/** The one count function. Every count on the page comes from here. */
export function countTests(data, notes) {
  const counted = { met: 0, partial: 0, not_met: 0, total: 0 };
  for (const t of joinById(data, notes)) {
    if (STATUS_KEYS.includes(t.status)) counted[t.status] += 1;
    counted.total += 1;
  }
  return counted;
}

/** One line per typed number that differs from the count. `typed` holds only the numbers a page types (met, partial, not_met, total). */
export function checkCounts(typed, counted) {
  const problems = [];
  for (const k of ['met', 'partial', 'not_met', 'total']) {
    if (typed[k] !== undefined && typed[k] !== counted[k]) problems.push(`heading says ${typed[k]} ${k}, the data counts ${counted[k]}`);
  }
  return problems;
}

/** One line per problem of the notes, against the data. Empty when the notes are good. The clock-time rule runs in saveV1Notes (one rule, build-pages typedTimes). */
export function checkV1Notes(notes, data) {
  if (notes === null || typeof notes !== 'object' || Array.isArray(notes)) return ['the v1 notes are not a JSON object'];
  if (notes.tests === undefined) return [];
  if (notes.tests === null || typeof notes.tests !== 'object' || Array.isArray(notes.tests)) return ['tests must be an object of testId: { status, evidence_ref, evidence_at }'];
  const ids = new Set(data.tests.map((t) => t.id));
  const problems = [];
  for (const [id, o] of Object.entries(notes.tests)) {
    if (!ids.has(id)) { problems.push(`${id}: not a test id in the data`); continue; }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) { problems.push(`${id}: must be { status, evidence_ref, evidence_at }`); continue; }
    if (!STATUS_KEYS.includes(o.status)) problems.push(`${id}: status must be one of ${STATUS_KEYS.join(', ')}`);
    if (typeof o.evidence_ref !== 'string' || o.evidence_ref.trim() === '') problems.push(`${id}: evidence_ref is missing`);
    if (typeof o.evidence_at !== 'number' || !Number.isFinite(o.evidence_at)) problems.push(`${id}: evidence_at is missing (save-notes stamps it from the facts clock)`);
  }
  return problems;
}

/** A copy of the notes with evidence_at of every test set from the facts clock, as epoch milliseconds. A typed evidence_at is replaced. */
export function stampV1Notes(notes, facts) {
  const asof = facts && facts.asof && Date.parse(facts.asof.iso);
  const tests = {};
  for (const [id, o] of Object.entries((notes && notes.tests) || {})) {
    const entry = { ...o };
    delete entry.evidence_at;
    if (Number.isFinite(asof)) entry.evidence_at = asof;
    tests[id] = entry;
  }
  return { ...notes, tests };
}

// copy of finish-line-render.mjs; the original goes in A7
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const zoneName = (ms, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? 'CT';

// copy of finish-line-render.mjs; the original goes in A7 (same fault in the original: data-id and data-type pass as id and type; A7 deletes it)
/** The data element of a page: a script tag with a JSON type and id="data", the two attributes in either order. Whole attribute names only. */
export function findDataBlock(html) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (/(?:^|\s)id="data"/.test(m[1]) && /(?:^|\s)type="application\/json"/.test(m[1])) return m;
  }
  return null;
}

// copy of finish-line-render.mjs; the original goes in A7
/** The as-of line of a page header, from the clock of the facts: weekday, date, time and the zone name of that day. */
export function asofText(facts) {
  const a = facts && facts.asof;
  const m = a && /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(a.chicago || '');
  if (!m || !Number.isFinite(Date.parse(a.iso))) return 'Time not checked';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const weekday = WEEKDAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  return `${weekday} ${d} ${MONTHS[mo - 1]} ${y} · as of ${m[4]}:${m[5]} ${zoneName(Date.parse(a.iso), a.tz || 'America/Chicago')}`;
}

/** Data as JSON text that is safe inside a script tag: no closing tag, no line separator. */
export function forScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .split(String.fromCharCode(0x2028)).join('\\u2028')
    .split(String.fromCharCode(0x2029)).join('\\u2029');
}

// STUBS in the RED commit of card pages-v1-template: empty answers.
export function dueDay() { return null; }
export function makeDayScale() { return () => ''; }
export function buildView() { return {}; }
export function renderV1() { return ''; }

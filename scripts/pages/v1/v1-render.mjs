/**
 * v1-render -- the counts, the join and the notes check of the v1 Done page (card pages-v1-join-count).
 * Pure: no file, no clock, no network. The data is the output of extract-check.mjs (git-ignored); the notes are v1-notes.json:
 * { tests: { "<id>": { status, evidence_ref, evidence_at } }, wins: { "<row>": { title, test_ids, basis } },
 *   decisions: { "<row>": { title, ruled_at, ruling } }, roadmap: { "<phase>.<item>": { title, test_id | lane_id, basis } },
 *   history: { old: "YYYY-MM-DD", rev: "YYYY-MM-DD" }, written: { roadmap: "YYYY-MM-DD", evidence: "YYYY-MM-DD" }, reopen: "<text>", verdict: "<text>" }.
 * A row number is the 1-based place in the data; the title must equal the title of that row, so a new extract cannot move a link in silence.
 * The id rule lives in extract-check.mjs (testId, joinTests): this file imports it.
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
export function checkV1Notes(notes, data, mask = (s) => s) {
  if (!isObject(notes)) return ['the v1 notes are not a JSON object'];
  const rows = (key, array, problemsOf) => checkRows(notes, data, key, array, problemsOf, mask);
  return [...checkOverrides(notes, data), ...rows('wins', 'wins', winProblems), ...rows('decisions', 'dec', rulingProblems), ...checkRoadmap(notes, data, mask), ...checkDates(notes, 'history', HISTORY), ...checkDates(notes, 'written', WRITTEN)];
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
/** A real calendar date written YYYY-MM-DD. */
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(Date.parse(v)).toISOString().slice(0, 10) === v;
const BASES = ['record', 'reading'];

function winProblems(link, data) {
  const out = [];
  const ids = new Set(data.tests.map((t) => t.id));
  if (!Array.isArray(link.test_ids) || !link.test_ids.length) out.push('test_ids must name at least one test');
  else if (!link.test_ids.every(isText)) out.push('test_ids must hold test ids as text');
  else for (const id of link.test_ids) if (!ids.has(id)) out.push(`${id} is not a test id in the data`);
  if (!BASES.includes(link.basis)) out.push(`basis must be one of ${BASES.join(', ')}`);
  return out;
}

function rulingProblems(ruling) {
  const out = [];
  if (!isDate(ruling.ruled_at)) out.push('ruled_at must be a date, YYYY-MM-DD');
  if (!isText(ruling.ruling)) out.push('ruling is missing');
  return out;
}

/** The title as written, or as the mask writes it when only one title of the list masks to that text. */
const sameTitle = (given, title, all, mask) => given === title || (given === mask(title) && all.filter((t) => mask(t) === given).length === 1);

/**
 * The notes block `key`: one entry per row of the data array `array`, keyed by the row number and carrying the row title.
 * A saved title went through the listed-id mask, so the title of the row passes as written or as `mask` writes it.
 */
function checkRows(notes, data, key, array, problemsOf, mask) {
  if (notes[key] === undefined) return [];
  if (!isObject(notes[key])) return [`${key} must be an object keyed by the row number`];
  const rows = data.arrays?.[array] ?? [];
  return Object.entries(notes[key]).flatMap(([n, entry]) => {
    const row = /^[1-9]\d*$/.test(n) ? rows[Number(n) - 1] : undefined;
    if (!row) return [`${key}.${n}: not a row of the data`];
    if (!isObject(entry)) return [`${key}.${n}: must be an object`];
    const title = sameTitle(entry.title, row[0], rows.map((r) => r[0]), mask) ? [] : ['title differs from the title of that row in the data'];
    return [...title, ...problemsOf(entry, data)].map((p) => `${key}.${n}: ${p}`);
  });
}

/** The blocks of the closed history and their headings. A key is the data array of the block. */
const HISTORY = {
  old: { title: 'Re-review of the earlier card', columns: ['Verdict', 'New form', 'Why'] },
  rev: { title: 'Where the plan goes against an earlier word', columns: ['When', 'Now'] },
};
/** The text blocks of the data that read as current unless the page dates them. */
const WRITTEN = { roadmap: true, evidence: true };
const LANE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

/** The lane ids the roadmap notes name, for the check against the lane export. */
export const roadmapLaneIds = (notes) => Object.values(notes?.roadmap ?? {}).map((e) => e?.lane_id).filter((id) => typeof id === 'string');

function linkProblems(entry, data) {
  const out = [];
  const [test, lane] = [entry.test_id !== undefined, entry.lane_id !== undefined];
  if (test === lane) out.push('name one of test_id or lane_id');
  else if (test && !data.tests.some((t) => t.id === entry.test_id)) out.push(isText(entry.test_id) ? `${entry.test_id} is not a test id in the data` : 'test_id must be text');
  else if (lane && !(typeof entry.lane_id === 'string' && LANE_ID.test(entry.lane_id))) out.push('lane_id must be a lane id: lower case words joined by hyphens');
  if (!BASES.includes(entry.basis)) out.push(`basis must be one of ${BASES.join(', ')}`);
  return out;
}

/** Roadmap notes are keyed "<phase>.<item>", both counted from 1; the item title is the second cell of its row. */
function checkRoadmap(notes, data, mask) {
  if (notes.roadmap === undefined) return [];
  if (!isObject(notes.roadmap)) return ['roadmap must be an object keyed by phase.item'];
  return Object.entries(notes.roadmap).flatMap(([key, entry]) => {
    const m = /^([1-9]\d*)\.([1-9]\d*)$/.exec(key);
    const row = m ? data.arrays?.phases?.[Number(m[1]) - 1]?.i?.[Number(m[2]) - 1] : undefined;
    if (!row) return [`roadmap.${key}: not an item of the data`];
    if (!isObject(entry)) return [`roadmap.${key}: must be an object`];
    const all = data.arrays.phases.flatMap((p) => p.i.map((r) => r[1]));
    const title = sameTitle(entry.title, row[1], all, mask) ? [] : ['title differs from the title of that item in the data'];
    return [...title, ...linkProblems(entry, data)].map((p) => `roadmap.${key}: ${p}`);
  });
}

/** The notes block `name`: one real date per known block. */
function checkDates(notes, name, blocks) {
  if (notes[name] === undefined) return [];
  if (!isObject(notes[name])) return [`${name} must be an object of block: date`];
  return Object.entries(notes[name]).flatMap(([key, date]) => {
    if (!Object.hasOwn(blocks, key)) return [`${name}.${key}: not a ${name} block`];
    return isDate(date) ? [] : [`${name}.${key}: must be a date, YYYY-MM-DD`];
  });
}

function checkOverrides(notes, data) {
  if (notes.tests === undefined) return [];
  if (!isObject(notes.tests)) return ['tests must be an object of testId: { status, evidence_ref, evidence_at }'];
  const ids = new Set(data.tests.map((t) => t.id));
  const problems = [];
  for (const [id, o] of Object.entries(notes.tests)) {
    if (!ids.has(id)) { problems.push(`${id}: not a test id in the data`); continue; }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) { problems.push(`${id}: must be { status, evidence_ref, evidence_at }`); continue; }
    if (!STATUS_KEYS.includes(o.status)) problems.push(`${id}: status must be one of ${STATUS_KEYS.join(', ')}`);
    if (typeof o.evidence_ref !== 'string' || o.evidence_ref.trim() === '') problems.push(`${id}: evidence_ref is missing`);
    if (typeof o.evidence_at !== 'number' || Number.isNaN(new Date(o.evidence_at).getTime())) problems.push(`${id}: evidence_at is missing or not a date (save-notes stamps it from the facts clock)`);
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

// from the retired finish-line-render.mjs (deleted in card pages-v1-build-publish)
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const zoneName = (ms, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? 'CT';

// from the retired finish-line-render.mjs (deleted in card pages-v1-build-publish)
/** The data element of a page: a script tag with a JSON type and id="data", the two attributes in either order. Whole attribute names only. */
export function findDataBlock(html) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (/(?:^|\s)id="data"/.test(m[1]) && /(?:^|\s)type="application\/json"/.test(m[1])) return m;
  }
  return null;
}

// from the retired finish-line-render.mjs (deleted in card pages-v1-build-publish)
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

// --- card pages-v1-template: the view of the page and the fragment ---

const MARKER = '@@DATA@@';
const DAY_MS = 86400000;
const isoDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY_MS); };
const dayIso = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/**
 * The date a due text names, as YYYY-MM-DD, or null. A due text starts with MM-DD ("12-12", "12-12 [S]", "12-31 re-read") or is "Today".
 * The year comes from the facts clock (asofDate, YYYY-MM-DD): the year that puts the MM-DD nearest the as-of date. A month more than 6 months
 * before the as-of month is in the next year; a month more than 6 months after it is in the year before.
 */
export function dueDay(due, asofDate) {
  const text = String(due ?? '');
  if (/^\s*today\b/i.test(text)) return asofDate;
  const m = /^\s*(\d{1,2})-(\d{1,2})(?!\d)/.exec(text);
  if (!m) return null;
  const [month, day] = [Number(m[1]), Number(m[2])];
  const [asofYear, asofMonth] = asofDate.split('-').map(Number);
  let year = asofYear;
  if (asofMonth - month > 6) year += 1;
  else if (month - asofMonth > 6) year -= 1;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return check.toISOString().slice(0, 10);
}

/** The one day scale of the page. Day numbers in, a percent text out (clamped to 0..100); the calendar pins and the today marker all use it. */
export function makeDayScale(startDay, endDay) {
  const span = endDay - startDay;
  return (day) => `${(span > 0 ? Math.min(100, Math.max(0, ((day - startDay) / span) * 100)) : 0).toFixed(2)}%`;
}

/** The calendar day of a moment in the time zone of the page, YYYY-MM-DD. */
const dayOf = (ms, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

/** P3: one test of the area drawer. `evidence` is the evidence text of the data, only with its written date and no note; `proof` exists only when a note set the status. */
const drawerTest = (t, tz, written) => ({
  id: t.id, name: t.name, status: t.status, due: t.due, definition: t.definition, baseline: t.baseline, evidence: written && t.evidence_ref === undefined ? t.evidence : null,
  proof: t.evidence_ref === undefined ? null : { ref: t.evidence_ref, date: Number.isFinite(t.evidence_at) ? dayOf(t.evidence_at, tz) : null },
});

const sourceState = (s) =>(s.ok ? (s.stale ? 'stale' : 'ok') : 'not checked');

/** P4: each win with the state its linked tests give. No link reads "not_linked". The proof sentence of the data is not drawn: it types dates. */
function winsView(data, notes, tests) {
  const byId = new Map(tests.map((t) => [t.id, t]));
  return data.arrays.wins.map((row, i) => {
    const link = notes?.wins?.[i + 1];
    const mine = (link?.test_ids ?? []).map((id) => byId.get(id)).filter(Boolean);
    const state = !mine.length ? 'not_linked' : mine.every((t) => t.status === 'met') ? 'met' : mine.some((t) => t.status !== 'not_met') ? 'partial' : 'not_met';
    return { n: i + 1, title: row[0], why: row[1], state, basis: link?.basis ?? null, tests: mine.map((t) => ({ id: t.id, name: t.name, status: t.status })) };
  });
}

/** P6: a decision with a ruling in the notes is a dated line; every other one is open. */
function decisionsView(data, notes) {
  const open = [];
  const ruled = [];
  data.arrays.dec.forEach((row, i) => {
    const r = notes?.decisions?.[i + 1];
    if (r) ruled.push({ n: i + 1, title: row[0], ruled_at: r.ruled_at, ruling: r.ruling });
    else open.push({ n: i + 1, title: row[0], detail: row[1], recommended: row[2] });
  });
  return { open, ruled };
}

/** The link of one roadmap item. A test gives its status; a lane gives only found, not found or not checked (null). */
function roadmapLink(entry, tests, lanes) {
  if (!entry) return null;
  if (entry.test_id !== undefined) return { kind: 'test', id: entry.test_id, status: tests.find((t) => t.id === entry.test_id)?.status, basis: entry.basis };
  return { kind: 'lane', id: entry.lane_id, found: lanes?.export_at ? !lanes.not_found.includes(entry.lane_id) : null, basis: entry.basis };
}

/** P5: the phases of the data. The status the data types (first cell of an item) and its "now" flag are never drawn. */
function roadmapView(data, notes, tests, lanes) {
  const text = (v) => (notes?.written?.roadmap ? v : null);
  return data.arrays.phases.map((p, i) => ({
    name: p.n, when: p.w, goal: text(p.g), exit: text(p.x),
    items: p.i.map((r, k) => ({ title: r[1], owner: text(r[2]), detail: text(r[3]), date: r[4], link: roadmapLink(notes?.roadmap?.[`${i + 1}.${k + 1}`], tests, lanes) })),
  }));
}

/** P8: closed history. A block shows its rows only with a date in the notes. No number of it feeds a count. */
function historyView(data, notes) {
  return Object.entries(HISTORY).map(([key, { title, columns }]) => {
    const date = notes?.history?.[key] ?? null;
    return { key, title, date, columns, rows: date ? data.arrays[key] : [] };
  });
}

/**
 * Everything the page draws, as plain data: P1 answer strip, P2 areas with pins and the calendar scale, P4 wins, P6 decisions, P7 reopen
 * rule with the link of All lane progress (`links.progress`), P3 drawer tests, P5 roadmap (`links.lanes`: the lane export check), P8 history,
 * P9 footer. Pure.
 * The day comes from facts.asof (a typed date in the notes changes nothing). Counts come from countTests only.
 */
export function buildView(facts, data, notes, links = {}) {
  const chicago = facts && facts.asof && /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}$/.exec(facts.asof.chicago || '');
  if (!chicago) throw new Error('the facts have no clock (facts.asof.chicago): the page cannot place today');
  const today = chicago[1];
  const tests = joinById(data, notes);
  const dues = tests.map((t) => dueDay(t.due, today)).filter(Boolean);
  let start = dueDay(SCHEMA.startDay, today);
  if (start > today) start = `${Number(start.slice(0, 4)) - 1}${start.slice(4)}`;
  const startDay = isoDay(start);
  const todayDay = isoDay(today);
  const endDay = Math.max(todayDay, ...dues.map(isoDay), startDay);
  const pct = makeDayScale(startDay, endDay);
  const ticks = [];
  for (let d = startDay; d <= endDay; d += 7) ticks.push({ date: dayIso(d), pct: pct(d) });
  const areas = data.arrays.garea.map((g) => {
    const mine = tests.filter((t) => t.area === g.k);
    const counts = { met: 0, partial: 0, not_met: 0, total: mine.length };
    for (const t of mine) if (t.status in counts) counts[t.status] += 1;
    const openDays = mine.filter((t) => t.status !== 'met').map((t) => dueDay(t.due, today)).filter(Boolean).map(isoDay);
    const pinDay = openDays.length ? Math.max(...openDays) : null;
    // met: every test met. open: an open test has a date (the pin). open_undated: an open test, or no test, and no date to draw.
    const state = counts.total > 0 && counts.met === counts.total ? 'met' : pinDay === null ? 'open_undated' : 'open';
    return {
      key: g.k, name: g.n, color: g.c, counts, state,
      pin: pinDay === null ? null : { date: dayIso(pinDay), pct: pct(pinDay), overdue: pinDay < todayDay },
      tests: mine.map((t) => drawerTest(t, facts.asof.tz || 'America/Chicago', notes?.written?.evidence)),
    };
  });
  const nextReads = tests
    .filter((t) => t.status !== 'met')
    .map((t) => ({ id: t.id, name: t.name, due: t.due, date: dueDay(t.due, today) }))
    .filter((t) => t.date && t.date >= today)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .slice(0, 3);
  return {
    asof_date: today,
    verdict: notes && typeof notes.verdict === 'string' ? notes.verdict : '',
    counts: countTests(data, notes),
    days_left: Math.max(0, endDay - todayDay),
    scale: { start_date: start, end_date: dayIso(endDay), ticks },
    today_pct: pct(todayDay),
    areas,
    next_reads: nextReads,
    wins: winsView(data, notes, tests),
    decisions: decisionsView(data, notes),
    roadmap: roadmapView(data, notes, tests, links.lanes),
    history: historyView(data, notes),
    written: { roadmap: notes?.written?.roadmap ?? null, evidence: notes?.written?.evidence ?? null },
    reopen: { text: notes && typeof notes.reopen === 'string' ? notes.reopen : '', progress_url: links.progress ?? null },
    footer: {
      built: asofText(facts),
      sources: (facts.sources || []).map((s) => ({ name: s.name, state: sourceState(s), ...(s.read_at ? { read_at: s.read_at } : {}) })),
    },
  };
}

/** The page fragment: the template with its one data marker replaced by the view. No file, no clock: everything is passed in. */
export function renderV1(facts, data, notes, template, links = {}) {
  if (template.split(MARKER).length - 1 !== 1) throw new Error(`the v1 template needs exactly one data marker (${MARKER})`);
  const block = findDataBlock(template);
  if (!block || !block[2].includes(MARKER)) throw new Error(`the v1 template needs the data marker (${MARKER}) inside its data element (a script tag with type application/json and id data)`);
  return template.replace(MARKER, () => forScript(buildView(facts, data, notes, links)));
}

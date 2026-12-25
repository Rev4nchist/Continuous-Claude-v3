/**
 * today-render -- the Today page as one HTML string, from facts.json and today-notes.json. Pure: no file, no clock, no network.
 * Every time on the page comes from the facts (the clock of the collector). The notes carry text only; the build rejects a typed time in them.
 * Phone first: stale banner, one headline, the v1 lines, four tiles, a Stuck line only when true, the Waits on you list, lands, sessions, Not today.
 * The v1 input is null (no v1 data: no line), { broken: true } (one "not checked" line) or { counted, tests, url } of loadV1.
 */
import { chicago, LANE_EXPORT_STALE_HOURS } from './collect-facts.mjs';
import { dueDay } from './v1/v1-render.mjs';

export const PAGE_TITLE = 'Today';
const STALE_HOURS = 18;

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hhmm = (iso) => { const c = chicago(Date.parse(iso)); return `${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`; };
/** A time with its date when it falls outside the page day, so an old event never reads as today. */
const stamp = (iso, day) => { const c = chicago(Date.parse(iso)); return c.date === day ? hhmm(iso) : `${c.date.slice(5)} ${hhmm(iso)}`; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const STUCK_TEXT = {
  'asks-over-limit': (n) => `${plural(n, 'ask is', 'asks are')} older than 21 days`,
  'blocked-no-ask': (n) => `${plural(n, 'blocked lane waits', 'blocked lanes wait')} with no ask to you`,
  'lapsed-lease': (n) => `${plural(n, 'lane has', 'lanes have')} a lapsed lease`,
  'idle-live-lease': (n) => `${plural(n, 'lane is', 'lanes are')} idle with a live lease`,
  'fail-rate': (n) => `pre-pr FAIL rate is ${n} percent`,
  'export-stale': (n) => `the lane export is ${n} hours old, so the asks, sessions and lease numbers may be old`,
};
const NO_BOARD = 'Not checked: the lane export failed, so no lane fact is shown.';

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const BAND_RANK = { P0: 0, P1: 1, P2: 2 };
/** A session holds a live lease unless its lease time is known and past. collect-facts sets lapsed false when the lease time is missing. */
export const liveSessions = (board) => (board ? board.sessions.filter((s) => !s.lapsed) : []);
/** The lanes held: the live sessions without the master card and the reminders (collect-facts marks them `apart`). */
const heldLanes = (board) => liveSessions(board).filter((s) => !s.apart).length;
/** The age past which an ask is stuck. The same limit collect-facts counts with. */
const ASK_LIMIT_DAYS = 21;

/** The Stuck entries of the facts. An old ask that the notes mark "none" is answered, so it is not stuck. */
function stuckEntries(facts, notes) {
  const answered = facts.board ? facts.board.asks.rows.filter((r) => r.age_days > ASK_LIMIT_DAYS && notes.decisions?.[r.id]?.action === 'none').length : 0;
  return (facts.stuck || []).map((s) => (s.kind === 'asks-over-limit' ? { ...s, n: s.n - answered } : s)).filter((s) => s.n !== 0);
}

/**
 * The decide list of the page, or null when the notes carry no `decisions` map (the old asks-map page then renders as before).
 * An ask with no entry is a decide row: only an entry marked "none" hides it, and the raw flagged count always prints beside the decide count.
 * Rows run band first (P0, P1, P2, none), then oldest. A key that is no lane ask of the facts is listed in `unknown`.
 */
export function decideModel(facts, notes) {
  const d = notes.decisions;
  if (!isRecord(d) || !facts.board) return null;
  const rows = facts.board.asks.rows;
  // A decision is about a flagged ask: a key must be a lane with an ask row. A held session with no ask has nothing to decide, so it is not on the list.
  const ids = new Set(rows.map((r) => r.id));
  const rank = (r) => BAND_RANK[r.band] ?? 3;
  return {
    decide: rows.filter((r) => d[r.id]?.action !== 'none').sort((a, b) => rank(a) - rank(b) || b.age_days - a.age_days),
    noAction: rows.filter((r) => d[r.id]?.action === 'none'),
    unknown: Object.keys(d).filter((k) => !ids.has(k)),
    flagged: facts.board.asks.count,
  };
}

const WORDS = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ').map((w, i) => [w, i]));
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ONES = 'one two three four five six seven eight nine'.split(' ');
/** A compound number word, "twenty-one" or "twenty one", is one count (21 to 99). */
const COMPOUND = new RegExp(`\\b(${Object.keys(TENS).join('|')})[- ](${ONES.join('|')})\\b`, 'gi');

/** The counts the page computes, as { number: label }. A count of 0 is left out: a headline may say "no lands". */
function heldCounts(facts, notes, v1) {
  const out = new Map();
  const add = (n, label) => { if (Number.isInteger(n) && n > 0 && !out.has(n)) out.set(n, label); };
  add((facts.lands || []).length, 'lands');
  if (facts.board) {
    add(facts.board.asks.count, 'lane asks');
    add(heldLanes(facts.board), 'lanes held');
    add(facts.board.new_cards, 'new cards');
  }
  add(facts.taps?.count, 'PR taps');
  add(facts.runs?.starts, 'pre-pr starts');
  add(facts.runs?.fail, 'pre-pr FAIL');
  // The open taps are typed by the seat in the notes: they are not a count of the facts, so a headline may name them.
  const m = decideModel(facts, notes);
  if (m) add(m.decide.length, 'decide today');
  add(v1?.counted?.met, 'v1 tests met');
  add(v1?.counted?.total, 'v1 tests');
  return out;
}

/**
 * The problems of a typed headline: a whole number (digits, or a word from zero to twenty) that equals a count the facts hold. The page computes
 * those counts, so a typed one can go stale. A number inside a date, a sha or a decimal is not a whole number here. Returns a list of one-line strings.
 */
export function headlineProblems(notes, facts, v1 = null) {
  const h = isRecord(notes) && typeof notes.headline === 'string' ? notes.headline : '';
  if (!h || !isRecord(facts)) return [];
  const held = heldCounts(facts, notes, v1);
  const found = [];
  for (const m of h.matchAll(/(?<![\w.:/-])(\d+)(?![\w:/-]|\.\d)/g)) found.push(Number(m[1]));
  // Compound words first (21 to 99); they are cut out so "twenty-one" is not read again as twenty and one.
  const plain = h.replace(COMPOUND, (_, tens, ones) => { found.push(TENS[tens.toLowerCase()] + ONES.indexOf(ones.toLowerCase()) + 1); return ' '; });
  for (const m of plain.matchAll(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/gi)) found.push(WORDS[m[1].toLowerCase()]);
  const seen = new Set();
  return found.filter((n) => held.has(n) && !seen.has(n) && seen.add(n)).map((n) => `the headline types ${n}, the count of ${held.get(n)} that the facts hold; the page computes it, so write the sentence without the number`);
}

const CSS = `
:root{--bg:#fff;--ink:#1c2a1f;--muted:#5b675e;--line:#dfe5df;--surface:#f4f7f4;--moss:#2d6a3a;--warn:#a4401a;--warn-bg:#fbeee8}
@media(prefers-color-scheme:dark){:root{--bg:#10150f;--ink:#e8efe8;--muted:#9aa89c;--line:#2a352b;--surface:#182018;--moss:#7fc28b;--warn:#f0a07c;--warn-bg:#2d1d16}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
.wrap{max-width:960px;margin:0 auto;padding:16px}
h1{font-size:1.4rem;margin:0 0 4px}h2{font-size:1.05rem;margin:24px 0 8px}
.sub{color:var(--muted);font-size:.85rem}
.banner{background:var(--warn-bg);color:var(--warn);border:1px solid var(--warn);border-radius:8px;padding:8px 12px;margin:0 0 12px}
.headline{font-size:1.1rem;margin:8px 0 12px}
.tiles{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}
@media(min-width:640px){.tiles{grid-template-columns:repeat(4,1fr)}}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.tile b{display:block;font-size:1.6rem;line-height:1.1}.tile span{color:var(--muted);font-size:.82rem}
.stuck{background:var(--warn-bg);color:var(--warn);border-left:4px solid var(--warn);padding:8px 12px;margin:12px 0;border-radius:4px}
ol,ul{padding-left:20px;margin:6px 0}li{margin:4px 0}
.group{margin:8px 0 2px;font-weight:600}.rec{color:var(--moss)}
table{border-collapse:collapse;width:99.9%;font-size:.88rem}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}.scroll{overflow-x:auto}
code{font:.8rem ui-monospace,monospace}
footer{margin-top:28px;color:var(--muted);font-size:.8rem}
`;

function tiles(f) {
  if (!f.board) {
    // The open taps come from the notes file, not from the lane export, so they still count when the export failed.
    const typed = (f.notes.open_taps || []).length;
    const waitTile = typed ? [typed, 'wait on you', 'open taps only, lane export failed'] : ['not checked', 'wait on you', 'lane export failed'];
    return [[f.lands.length, 'lands', f.day.date], waitTile, ['not checked', 'new cards', 'lane export failed'], ['not checked', 'lanes held', 'lane export failed']]
      .map(([n, label, sub]) => `<div class="tile"><b>${esc(n)}</b>${esc(label)}<br><span>${esc(sub)}</span></div>`).join('');
  }
  const waits = f.board.asks.count + ((f.notes.open_taps || []).length);
  const taps = (f.notes.open_taps || []).length;
  const oldest = f.board.asks.count ? `oldest ${f.board.asks.oldest_days} d` : taps ? `${taps} open tap${taps === 1 ? '' : 's'}, no lane ask` : 'none waiting';
  const running = heldLanes(f.board);
  // The held lanes are of the export's minute, which is not the page's when an older export is read.
  const exported = (f.sources || []).find((s) => s.name === 'lane-export' && s.ok && Number.isFinite(Date.parse(s.read_at)));
  const readAt = exported ? stamp(exported.read_at, f.day.date) : String(f.asof?.chicago || '').slice(11, 16);
  const model = decideModel(f, f.notes);
  // With a decisions map the tile counts the decide rows and prints the raw flagged count beside them.
  const waitTile = model
    ? [model.decide.length + taps, 'open taps and asks', `flagged ${model.flagged}${taps ? `, ${taps} open tap${taps === 1 ? '' : 's'}` : ''}`]
    : [waits, 'wait on you', oldest];
  return [
    [f.lands.length, 'lands', f.day.date],
    waitTile,
    [f.board.new_cards ?? 'not checked', 'new cards', f.day.date],
    [running, 'lanes held', readAt ? `at ${readAt}` : f.day.date],
  ].map(([n, label, sub]) => `<div class="tile"><b>${esc(n)}</b>${esc(label)}<br><span>${esc(sub)}</span></div>`).join('');
}

/** The form of an id that the seat types: "land:1201", "todo:defender". The Agentic OS home reads the same form (TAP_ID of apps/agentic-os/src/lib/waiting-list.ts). */
const TAP_ID = /^[A-Za-z][A-Za-z0-9-]{0,39}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,79})?$/;
/** A row that waits longer than a week is no row for today: the seat types it again. */
const TAP_HOURS_MAX = 168;
const filled = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * What is wrong with the optional fields of one open tap, or null (card app-home-page): id, kind, when, condition and ends_after_hours. The seat types a
 * length, never a time: `until` comes from the clock of save-notes.mjs, so a typed one is refused.
 */
function tapProblem(tap) {
  if (tap.id !== undefined && !(typeof tap.id === 'string' && TAP_ID.test(tap.id))) return 'id must be a word, or a word, a colon and a name, such as land:1201';
  if (tap.kind !== undefined && !['question', 'todo'].includes(tap.kind)) return 'kind must be "question" or "todo"';
  if (tap.when !== undefined && !['now', 'later'].includes(tap.when)) return 'when must be "now" or "later"';
  if (tap.condition !== undefined && !filled(tap.condition)) return 'condition must be text';
  if (tap.until !== undefined) return 'until is not typed: type a length in hours as ends_after_hours, and the save makes the time';
  const hours = tap.ends_after_hours;
  if (hours !== undefined && !(typeof hours === 'number' && hours > 0 && hours <= TAP_HOURS_MAX)) return `ends_after_hours must be a number of hours above 0, at most ${TAP_HOURS_MAX}`;
  return null;
}

/** One line for the first bad field of the open taps, or null. Two rows with one id are refused: an id names one row. */
export function openTapsProblem(taps) {
  const ids = new Set();
  for (const [i, tap] of taps.entries()) {
    const problem = tapProblem(tap);
    if (problem) return `open_taps[${i}]: ${problem}`;
    if (tap.id !== undefined && ids.has(tap.id)) return `open_taps[${i}]: another row has this id already`;
    ids.add(tap.id);
  }
  return null;
}

/** "Now", "Later", or the condition in words. Nothing for a row of the old form. */
const tapWhen = (tap) => {
  const word = { now: 'Now', later: 'Later' }[tap.when] ?? '';
  const condition = filled(tap.condition) ? tap.condition.trim() : '';
  const line = word && condition ? `${word}: ${condition}` : word || condition;
  return line ? `<br><span class="sub">${esc(line)}</span>` : '';
};

function waits(f, notes) {
  const recs = notes.asks || {};
  const taps = (notes.open_taps || []).map((t) => `<li>${esc(t.text)}${tapWhen(t)}${t.recommendation ? `<br><span class="rec">Recommended: ${esc(t.recommendation)}</span>` : ''}</li>`);
  const head = (label, n) => `<p class="group">${esc(label)} (${n})</p>`;
  // The lane asks need the lane export; the open taps do not. Without the export only the lane-ask group reads not checked.
  let lane = `<p class="group">Lane asks, oldest first: not checked</p><p>${NO_BOARD}</p>`;
  const model = decideModel(f, notes);
  if (model) {
    const d = notes.decisions;
    const row = (r) => { const rec = d[r.id]?.text || recs[r.id]; return `<li><code>${esc(r.id)}</code> ${esc(r.title)} <span class="sub">${r.age_days} d${r.band ? `, ${esc(r.band)}` : ''}</span>${rec ? `<br><span class="rec">Recommended: ${esc(rec)}</span>` : ''}</li>`; };
    const none = model.noAction.length ? `<p class="sub">${plural(model.noAction.length, 'old flag', 'old flags')}, no action: ${model.noAction.map((r) => esc(r.id)).join(', ')}</p>` : '';
    const unknown = model.unknown.map((k) => `<p class="stuck">Not on the board: ${esc(k)}</p>`).join('');
    lane = `<p class="group">Decide today (${model.decide.length}) <span class="sub">flagged ${model.flagged}</span></p><ol>${model.decide.map(row).join('')}</ol>${none}${unknown}`;
  } else if (f.board) {
    const asks = f.board.asks.rows.map((r) => `<li><code>${esc(r.id)}</code> ${esc(r.title)} <span class="sub">${r.age_days} d${r.band ? `, ${esc(r.band)}` : ''}</span>${recs[r.id] ? `<br><span class="rec">Recommended: ${esc(recs[r.id])}</span>` : ''}</li>`);
    lane = `${head('Lane asks, oldest first', asks.length)}<ol>${asks.join('')}</ol>`;
  }
  return `${lane}${head('Open taps the seat typed', taps.length)}<ol>${taps.join('') || '<li>The seat has typed none for this day.</li>'}</ol>`;
}

function landsTable(f) {
  if (!f.lands.length) return '<p>No lands on this day.</p>';
  const rows = f.lands.map((l) => `<tr><td>${stamp(l.merged_at, f.day.date)}</td><td>${l.pr ?? ''}</td><td>${esc(l.lanes.join(', '))}</td><td>${esc(l.ci)}</td><td><code>${esc(String(l.sha ?? '').slice(0, 8))}</code></td></tr>`);
  return `<div class="scroll"><table><thead><tr><th>Merged (Chicago)</th><th>PR</th><th>Card</th><th>Main CI</th><th>Commit</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

/** The newer of the last work and the last note, or null: a session that wrote a note is not quiet. */
const lastEvent = (s) => [s.last_work_at, s.last_note_at].filter((t) => Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
/** The seat's typed next wins. "no NEXT in note" needs a real false: an export without the flag says nothing. */
const nextCell = (s, typed) => typed || (s.has_next === false ? 'no NEXT in note' : '');

/** What a listed lane does now. A row that the held count leaves out says why; then a park note, work, or a wait (review, blocked). */
const laneWord = (s) => (s.apart ? 'not counted' : s.lapsed ? 'lease lapsed' : s.parked_note ? 'parked' : s.state === 'active' ? 'working' : s.state ? 'waits' : '');
const WORD_ORDER = ['working', 'waits', 'parked', '', 'lease lapsed', 'not counted'];
/** The title counts what the "lanes held" tile counts, and the named sessions that hold those lanes. */
const heldTitle = (board) => {
  const counted = liveSessions(board).filter((s) => !s.apart);
  const sessions = new Set(counted.map((s) => s.holder).filter(Boolean)).size;
  return `Held lanes (${counted.length}, by ${sessions} session${sessions === 1 ? '' : 's'}), CCv3 board only`;
};

function sessionsTable(f, notes) {
  const by = notes.sessions || {};
  // The lanes in work come first, and the rows that the count leaves out come last.
  const ordered = [...f.board.sessions].sort((a, b) => WORD_ORDER.indexOf(laneWord(a)) - WORD_ORDER.indexOf(laneWord(b)));
  const rows = ordered.map((s) => {
    const at = lastEvent(s);
    return `<tr><td>${esc(s.holder || 'no holder')}</td><td><code>${esc(s.lane)}</code></td><td>${laneWord(s)}</td><td>${esc((by[s.lane] || {}).goal || s.goal || s.title)}</td><td>${at ? stamp(at, f.day.date) : 'not checked'}</td><td>${esc(nextCell(s, (by[s.lane] || {}).next))}</td></tr>`;
  });
  return `<div class="scroll"><table><thead><tr><th>Session</th><th>Lane</th><th>State</th><th>Goal</th><th>Last event</th><th>Next</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

/** The day's pre-pr runs in one line, each start accounted for. */
function runsLine(runs) {
  if (!runs) return 'not checked';
  const p = runs.pair;
  if (!p) return `${runs.starts} starts, ${runs.fail} FAIL of ${runs.ends} ended`;
  return `${p.starts} starts: ${p.pass} PASS, ${p.fail} FAIL, ${p.running} still on${p.error ? `, ${p.error} ERROR` : ''}${p.lost ? `, ${p.lost} lost` : ''}${p.carried ? `; ${p.carried} more ended from the day before` : ''}`;
}

/**
 * The one dated v1 read: the oldest overdue open test, else the next one due. A tie takes the lowest id. Null when no open test has a date.
 * One line only, never a list. The day is the day of the facts clock, as on the v1 page.
 */
function datedRead(tests, facts) {
  const today = String(facts.asof?.chicago || '').slice(0, 10);
  if (!today) return null;
  const open = tests.filter((t) => t.status !== 'met').map((t) => ({ ...t, date: dueDay(t.due, today) })).filter((t) => t.date)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id, 'en', { numeric: true }));
  const first = open[0];
  return first ? { ...first, overdue: first.date < today, past: open.filter((t) => t.date < today).length } : null;
}

/** The link colour of the theme, written with the v1 lines only: they hold the one link style of the page. */
const V1_STYLE = '<style>p a{color:var(--moss)}</style>';

/** The v1 count and the dated read under the headline. Each links to the top of the v1 page; the test id prints as plain text. */
function v1Lines(facts, v1) {
  if (!v1) return '';
  if (v1.broken) return '<p>v1 tests: not checked</p>';
  const link = (text) => `<a href="${esc(v1.url)}">${esc(text)}</a>`;
  const read = datedRead(v1.tests, facts);
  const lead = !read ? '' : read.overdue ? `${read.past} dated ${read.past === 1 ? 'read is' : 'reads are'} past, the oldest is ${esc(read.date.slice(5))}: ` : `Next dated read: ${esc(read.date.slice(5))}, `;
  const line = read ? `<p>${lead}${esc(read.name)} (${esc(read.id)}). ${link('Path to done')}</p>` : '';
  // The count is as old as its evidence: the v1 notes say the day it was written.
  const dated = v1.written ? ` (evidence text of ${esc(String(v1.written).slice(5))})` : '';
  return `${V1_STYLE}<p>${link(`v1 tests met ${v1.counted.met} of ${v1.counted.total}`)}${dated}</p>${line}\n`;
}

/**
 * The page. `facts` is facts.json; `notes` is today-notes.json (or {}).
 * `v1` is the third argument of render and headlineProblems (see the file header). With null the page holds no v1 text.
 */
export function renderToday(facts, notes = {}, v1 = null) {
  const f = { ...facts, notes };
  const stuck = stuckEntries(facts, notes).map((s) => (STUCK_TEXT[s.kind] || (() => s.kind))(s.n));
  const stuckBox = stuck.length ? `<div class="stuck"><b>Stuck:</b> ${esc(stuck.join('; '))}.${notes.stuck_cause ? ` ${esc(notes.stuck_cause)}` : ''}</div>` : '';
  // Parked lanes are put aside on purpose: a plain line, never part of the red box.
  const parkedLine = facts.board?.parked ? `<p class="sub">On the 2027 list: ${esc(facts.board.parked)} open lanes, parked on purpose.</p>` : '';
  const notToday = (notes.not_today || []).slice(0, 5).map((t) => `<li>${esc(t)}</li>`).join('');
  // A day with no land reads no gh data: that is "nothing to read", not a failed source.
  const nothingToRead = (s) => s.name === 'gh' && !s.ok && !facts.lands.length;
  const bad = (facts.sources || []).filter((s) => !s.ok && !nothingToRead(s)).map((s) => s.name);
  // The lane export is refreshed by a /pages-update run (collect --export) or the nightly snapshot, so its own read time prints: one clock stamp would hide an old export.
  const src = (facts.sources || []).map((s) => (nothingToRead(s) ? 'gh: nothing to read' : `${s.name} ${s.ok ? `${s.stale ? 'stale' : 'ok'}${s.name === 'lane-export' && s.read_at ? ` (exported ${stamp(s.read_at, facts.day.date)})` : ''}` : 'not checked'}`)).concat(v1 ? [`v1 ${v1.broken ? 'not checked' : 'ok'}`] : []).join(', ');
  // The time of the read stands beside the date: the numbers below are of that minute, not of now.
  const readAt = facts.asof?.iso ? stamp(facts.asof.iso, facts.day.date) : String(facts.asof?.chicago || '').slice(11, 16);
  // The T0 banner keys on the age of the lane export, not only on the build age: it shows at build time when the source is stale, and the page
  // script raises it when an open page passes the export limit.
  const laneSrc = (facts.sources || []).find((s) => s.name === 'lane-export' && s.ok && Number.isFinite(Date.parse(s.read_at)));
  const exportMs = laneSrc ? Date.parse(laneSrc.read_at) : null;
  const EXPORT_BANNER = (hours) => `The lane export is ${hours} hours old, so the asks, sessions and lease numbers may be old. Run /pages-update.`;
  const exportOld = laneSrc && laneSrc.stale;
  const exportBanner = `<div class="banner" id="stale-export"${exportOld ? '' : ' hidden'}>${exportOld ? EXPORT_BANNER(Math.floor((Date.parse(facts.asof.iso) - exportMs) / 3600000)) : ''}</div>`;
  // A fragment: the host wraps the page in its own document skeleton (doctype, head, body), so the page holds none of those tags.
  return `<title>${PAGE_TITLE}</title>
<style>${CSS}</style>
<div class="wrap">
<div class="banner" id="stale" hidden>This page is older than ${STALE_HOURS} hours. Run /pages-update.</div>
${exportBanner}
<h1>${PAGE_TITLE}</h1><div class="sub">${esc(facts.day.date)}${readAt ? `, as of ${readAt}` : ''}${facts.day.why !== 'today' && facts.day.why !== 'given' ? ` (${esc(facts.day.why)})` : ''}</div>
<p class="headline">${esc(notes.headline || (f.board ? `${facts.lands.length} lands on ${facts.day.date}. ${f.board.asks.count} lane asks wait on you.` : `${facts.lands.length} lands on ${facts.day.date}. Lane facts are not checked.`))}</p>
${v1Lines(facts, v1)}<div class="tiles">${tiles(f)}</div>${stuckBox}${parkedLine}
<h2>Waits on you</h2>${waits(f, notes)}
<h2>Lands</h2>${landsTable(f)}<p class="sub">PR taps${readAt ? ` by ${readAt}` : ''}: ${facts.taps ? facts.taps.count : 'not checked'}. Pre-pr: ${runsLine(facts.runs)}.</p>
<h2>${f.board ? esc(heldTitle(f.board)) : 'Sessions'}</h2>${f.board ? sessionsTable(f, notes) : `<p>${NO_BOARD}</p>`}
${notToday ? `<h2>Not today</h2><ul>${notToday}</ul>` : ''}
<footer>Read at ${esc(facts.asof.chicago)} Chicago from the clock. Sources: ${esc(src)}.${bad.length ? ` Not checked: ${esc(bad.join(', '))}.` : ''}</footer>
</div><script>var a=${JSON.stringify(Date.parse(facts.asof.iso))};var L=${STALE_HOURS * 3600000};var e=${exportMs === null ? 'null' : exportMs};var EL=${LANE_EXPORT_STALE_HOURS * 3600000};function chk(){var n=Date.now();if(n-a>L)document.getElementById('stale').hidden=false;if(e!==null&&n-e>EL){var x=document.getElementById('stale-export');x.hidden=false;x.textContent='The lane export is '+Math.floor((n-e)/3600000)+' hours old, so the asks, sessions and lease numbers may be old. Run /pages-update.';}}chk();setTimeout(chk,Math.max(0,a+L-Date.now())+1000);if(e!==null)setTimeout(chk,Math.max(0,e+EL-Date.now())+1000);document.addEventListener('visibilitychange',chk);</script>`;
}

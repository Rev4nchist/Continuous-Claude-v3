/**
 * v2-rules -- the pure rules of build-v2-data.mjs that the five older defects lived in. No file, no clock, no git.
 * build-v2-data.mjs is a script with side effects (it reads the export and runs program.mjs), so a test cannot import it.
 */
const DAY_MS = 864e5;
const dayNo = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The Chicago days of the pull requests landed on main. `lines` are "<iso>\t<subject>" of the first-parent commits: a merge of the fork
 * owner, or a squash land, whose subject ends in "(#N)", from the first such merge on (older ones are the history of the project that was
 * forked). With the fork owner unreadable the filter would drop every merge and print zero pull requests, a false fact: the first-parent
 * merges of main are the pull requests landed, so any owner counts then.
 */
export function prDaysOf(lines, owner, chiDay) {
  const prRe = new RegExp(`^Merge pull request #\\d+ from ${owner ? `${escapeRe(owner)}/` : '[^/\\s]+/'}`, 'i');
  const rows = lines.map((x) => { const [t, parents, ...s] = x.split('\t'); return [t, s.join('\t'), parents.includes(' ')]; });
  const first = Math.min(...rows.filter(([, s, merge]) => merge && prRe.test(s)).map(([t]) => Date.parse(t)));
  const landed = ([t, s, merge]) => (merge ? prRe.test(s) : /\(#\d+\)\s*$/.test(s) && Date.parse(t) > first);
  return rows.filter(landed).map(([t]) => chiDay(t));
}

/** The best day of a series: the latest of the tied days, and how many days tie. `rows` are in day order. */
export function bestDay(rows, key) {
  const value = Math.max(...rows.map((r) => r[key]));
  const tied = rows.filter((r) => r[key] === value);
  return { value, day: tied.at(-1).day, tied: tied.length };
}

/** The longest run of days over 0, the later one on a tie. `end` is the index of its last day, -1 with no such day. */
export function longestStreak(values) {
  let length = 0, end = -1, run = 0;
  for (let i = 0; i < values.length; i += 1) {
    run = values[i] > 0 ? run + 1 : 0;
    if (run && run >= length) { length = run; end = i; }
  }
  return { length, end };
}

/** The week windows, oldest first, `count` back from day number `to0`. A window that ends before the history start is left out. */
export function weekWindows(to0, hstartNo, count = 5) {
  const out = [];
  for (let w = count - 1; w >= 0; w--) {
    const to = to0 - w * 7;
    if (to < hstartNo) continue;
    out.push({ to, from: Math.max(to - 6, hstartNo) });
  }
  return out;
}

/**
 * The dependency counts of one gate. `deps` are lane ids (the closure); `laneById` has the lanes on the board.
 * A dependency with no lane on the board counts in the total: it is not done, so the gate must not read as nearer than it is.
 */
export function gateDeps(deps, laneById, stateOf) {
  const lanes = [...deps].map((d) => laneById.get(d)).filter(Boolean);
  return {
    total: new Set(deps).size,
    done: lanes.filter((d) => d.state === 'done').length,
    blocked: lanes.filter((d) => d.state === 'blocked').length,
    inwork: lanes.filter((d) => ['held', 'active'].includes(stateOf(d))).length,
  };
}

/** The goal key whose finish lanes name `finish`, as a whole id. `projects` rows carry `terminal_lanes`, a comma list. */
export function goalOfFinish(projects, finish) {
  const ids = (p) => String(p.terminal_lanes ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return projects.find((p) => ids(p).includes(finish))?.key ?? '';
}

/** Idle days of a held lane: the shown value (one decimal) and the raw value the alert compares. A rounded value must not decide an alert. */
export function idleDays(lane, now) {
  if (!lane.held || !lane.last_work_at) return { shown: '', raw: null };
  const raw = (now - Date.parse(lane.last_work_at)) / DAY_MS;
  return { shown: Math.round(raw * 10) / 10, raw };
}

/**
 * The one clock and ref of a run. `facts` is the facts.json that collect-facts.mjs wrote: Today reads its `asof` too, so both pages print
 * the same minute. `ref` is the git ref the run reads history from; it goes into git arguments, so it must not read as an option.
 * Returns { asof: ISO, ms, day, ref }. Throws on facts with no usable asof or a bad ref (a run must stop, not fall back to its own clock).
 */
export function clockAndRef(facts, ref = 'fork/main') {
  const iso = facts?.asof?.iso;
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) throw new Error('the facts file has no usable asof.iso: run collect-facts first');
  if (typeof ref !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(ref)) throw new Error(`the ref ${JSON.stringify(ref)} is not a plain git ref`);
  return { asof: new Date(ms).toISOString(), ms, day: facts.day?.date ?? '', ref };
}

/** The run name stamped in `updated.by` and in the csv record: the run and its day, not a role. */
export const runName = (clock) => `pages-update${clock.day ? ` ${clock.day}` : ''}`;

/** The stale limit of the datasets is the export's own value. A missing or bad value stops the run: a typed limit would hide a change. */
export function staleAfterHours(meta) {
  const h = meta?.stale_after_hours;
  if (typeof h !== 'number' || !Number.isFinite(h) || h <= 0) throw new Error('the export meta has no usable stale_after_hours');
  return h;
}

/**
 * The park of the review engine lives in docs/review-engine/map.md (Dave, 2026-12-05), as the section heading below. If it moves to a config
 * flag later, this constant and isParked change and nothing else. A missing, renamed or unreadable heading is NOT parked, so the alert shows.
 */
export const PARKED_HEADING = '## Parked to 2027';
export const isParked = (mapText) => typeof mapText === 'string' && mapText.split(/\r?\n/).some((l) => l.startsWith(PARKED_HEADING));

/** The go-idle alert: GO is set, nothing is active or in review, the cap is unused. It is off while the map is parked. */
export function goIdleAlert(program, parked) {
  if (parked) return false;
  const bs = program?.counts?.byState ?? {};
  return program?.go === true && (bs.active ?? 0) + (bs.review ?? 0) === 0 && (program?.cap?.used ?? 0) === 0;
}

// ---- the lane-to-area map (card progress-regions-cut) ------------------------------------------------------------------------------------
/** The 8 areas of the v1 plan (v1-schema.json areaKeys), then the later bucket and the row for lanes the seat has not mapped yet. */
export const AREA_KEYS = Object.freeze(['guards', 'context', 'continuity', 'coord', 'pr', 'review', 'apps', 't3']);
export const LATER = '2027';
export const UNMAPPED = 'unmapped';
const AREA_VALUES = new Set([...AREA_KEYS, LATER]);

/**
 * The seat-owned map .claudedocs/ccv3-done-2026-12-05/lane-areas.json: {"schema":1,"lanes":{"<lane id>":"<area key>"|"2027"}}. Exact lane ids only.
 * Returns a Map. Throws on bad JSON, a wrong schema, a lanes value that is not an object, or an area value outside the 8 keys and 2027: the build must
 * stop, because a typo would put a lane in a wrong area silently. "unmapped" is not a value the seat writes: it is the answer for a lane with no row.
 */
export function parseAreaMap(text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error(`lane-areas.json is not JSON: ${e.message}`); }
  if (!j || j.schema !== 1) throw new Error('lane-areas.json: schema must be 1');
  if (!j.lanes || typeof j.lanes !== 'object' || Array.isArray(j.lanes)) throw new Error('lane-areas.json: lanes must be an object of lane id to area');
  const m = new Map();
  for (const [id, area] of Object.entries(j.lanes)) {
    if (typeof area !== 'string' || !AREA_VALUES.has(area)) throw new Error(`lane-areas.json: lane ${JSON.stringify(id)} has the area ${JSON.stringify(area)}, not one of ${[...AREA_VALUES].join(', ')}`);
    m.set(id, area);
  }
  return m;
}

/** The area of a lane: its map row, or "unmapped". Never a guess. A null map (no file) leaves every lane unmapped. */
export const areaOf = (laneId, map) => map?.get(laneId) ?? UNMAPPED;

/** How many rows of the map name a lane that is not on the board. A count, not an error: the seat adds and drops rows by hand. */
export function staleMapRows(map, laneIds) {
  if (!map) return 0;
  let n = 0;
  for (const id of map.keys()) if (!laneIds.has(id)) n += 1;
  return n;
}

/** An export flag as a cell: y, n, or empty when the export holds no boolean (an export from before the flag existed). Empty is "not checked". */
export const flagOf = (row, key) => (row?.[key] === true ? 'y' : row?.[key] === false ? 'n' : '');

/**
 * The by-area table: one row per area in the fixed order, then 2027, then unmapped, which is always present, at zero too.
 * `lanes` are built lane rows: { area, state, ask_day, has_done_when: y|n, has_next: y|n|'' }. A done lane is not open. In work is held or active,
 * the same two states the gate counts use. An unknown NEXT flag counts in next_unchecked and never in no_next. An area outside the known set is unmapped.
 */
export function areaRollup(lanes) {
  const order = [...AREA_KEYS, LATER, UNMAPPED];
  const rows = new Map(order.map((area) => [area, { area, open: 0, in_work: 0, blocked: 0, asks: 0, no_done_when: 0, no_next: 0, next_unchecked: 0 }]));
  for (const l of lanes) {
    if (l.state === 'done') continue;
    const r = rows.get(rows.has(l.area) ? l.area : UNMAPPED);
    r.open += 1;
    if (l.state === 'held' || l.state === 'active') r.in_work += 1;
    if (l.state === 'blocked') r.blocked += 1;
    if (l.ask_day) r.asks += 1;
    if (l.has_done_when === 'n') r.no_done_when += 1;
    if (l.has_next === 'n') r.no_next += 1; else if (l.has_next !== 'y') r.next_unchecked += 1;
  }
  return order.map((a) => rows.get(a));
}

// ---- the export of this run, and the windows (card pages-v2-data-run-export) -------------------------------------------------------------
const chiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
const RUN_SKEW_MS = 10 * 60_000;
// The export time is the database clock and asof is the Node clock: the two can drift by some seconds on this machine.
const CLOCK_DRIFT_MS = 60_000;

/**
 * The lane export must come from this run: the same Chicago day as the facts clock, and not more than 10 minutes after it. The collector reads
 * the clock before it starts the export, so an export from before the clock is the export of another run. Throws one line.
 */
export function requireExportOfRun(exportedAt, asof) {
  const at = Date.parse(exportedAt), clock = Date.parse(asof);
  if (!Number.isFinite(at) || !Number.isFinite(clock)) throw new Error(`the export time ${exportedAt} or the facts clock ${asof} is not a time`);
  const off = chiDate.format(at) !== chiDate.format(clock) ? 'another day' : at - clock > RUN_SKEW_MS ? 'more than 10 minutes after the facts clock' : clock - at > CLOCK_DRIFT_MS ? 'from before this run' : '';
  if (off) throw new Error(`the lane export is not the export of this run (${off}): exported_at ${exportedAt}, facts asof ${asof}`);
}

/** The window of `w` days that ends on the last full day, the day before `todayNo`. `off` 1 is the window before it. Day numbers, both ends in. */
export function dayWindow(todayNo, w, off = 0) {
  const to = todayNo - 1 - off * w;
  return { from: to - w + 1, to };
}

/** The running streak of days over 0. The last value is the data day, which is not over: a zero there does not end a streak. */
export function currentStreak(values) {
  let i = values.length - 1;
  if (values[i] <= 0) i -= 1;
  let n = 0;
  for (; i >= 0 && values[i] > 0; i -= 1) n += 1;
  return n;
}

// ---- parked apart from waiting, goal states and the open line (card pages-v2-data-run-export, steps 4 and 5) ----------------------------
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A day as the page words it: "8 Dec". */
export const niceDay = (day) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

/**
 * Open lanes at the end of `day`. A lane is closed then when it is done now and its last close is on or before the day, or when the day is
 * inside a span that a reopen ended. A done lane with no done day was created as done: it was never open.
 */
export function openAtEndOf(lanes, day) {
  let n = 0;
  for (const l of lanes) {
    if (!(l.created_day <= day)) continue;
    const closed = (l.state === 'done' && (l.done_day || l.created_day) <= day) || (l.reopened ?? []).some((s) => s.done_day <= day && day < s.reopen_day);
    if (!closed) n += 1;
  }
  return n;
}

/** The blocked lanes of the open rows: all, the parked ones of them, the waiting rest, and the waiting ones with no ask. on_list: every state. */
export function boardSplit(openLanes) {
  const onList = openLanes.filter((l) => l.on_2027_list === 'y');
  const blocked = openLanes.filter((l) => l.state === 'blocked');
  const waiting = blocked.filter((l) => l.on_2027_list !== 'y');
  return { blocked: blocked.length, on_list: onList.length, blocked_2027: blocked.length - waiting.length, waiting: waiting.length, noask: waiting.filter((l) => !l.ask_day).length };
}

/** The lanes of the two lane alerts. A parked lane is not "never started and old", and a lane its holder parked is not idle. */
export function alertLanes(openLanes, limits) {
  return {
    unbanded: openLanes.filter((l) => l.on_2027_list !== 'y' && !l.band && l.never_claimed && l.age_d > limits.unbanded_days),
    idle: openLanes.filter((l) => l.state === 'held' && l.lease_live && !l.parked_note && l.idle_raw > limits.idle_alert_days),
  };
}

/** The earlier blocked value of a window: the waiting count of that day's snapshot, or no number and the reason. Never "held back". */
export function blockedPrior(snapshot, day) {
  if (!snapshot) return { value: '', text: `no snapshot for ${niceDay(day)}` };
  if (typeof snapshot.blocked_waiting !== 'number') return { value: '', text: `no earlier count: the snapshot of ${niceDay(snapshot.day)} has no parked split` };
  return { value: snapshot.blocked_waiting, text: `snapshot of ${niceDay(snapshot.day)}` };
}

/** A goal's typed next step: shown with the day it was typed while its card is open, gone when the card is done, parked or unknown. */
export function nextGoal(rule, laneById) {
  const lane = rule?.next_goal_card ? laneById.get(rule.next_goal_card) : undefined;
  if (!rule?.next_goal || !lane || lane.state === 'done' || lane.on_list) return '';
  return rule.next_goal_day ? `${rule.next_goal} (typed ${niceDay(rule.next_goal_day)})` : rule.next_goal;
}

/** The open lanes that a session can work on: not parked, not blocked and not the master card. */
export const openForWork = (lanes) => lanes.filter((l) => l.on_2027_list !== 'y' && !['done', 'blocked', 'master'].includes(l.state)).length;

/** The state of one goal. `open` counts its open lanes and `onList` the parked ones; `mapParked` is the map's park of the program goal,
 * which holds only while none of its lanes is open for work (`working`). */
export function goalStatus({ closedDay, parkedProject, mapParked, replaced, gates, fDone, fTotal, open, onList, working = 0 }) {
  const is = (code, status, why) => ({ code, status, why });
  if (closedDay) return is('closed', `Closed ${niceDay(closedDay)}`, 'Closed on that day. No work is planned.');
  if (parkedProject)return is('parked', 'Parked', 'Parked on the board. No work is planned now.');
  if (open > 0 && onList === open) return is('parked', 'Parked to 2027', 'Every open lane of this goal waits for 2027. No forecast is made.');
  if (mapParked && !working) return is('parked', 'Parked to 2027', 'The map parks this program to 2027. No forecast is made.');
  if (replaced) return is('replaced', 'Finish line replaced', `The map replaced its finish lane with ${gates} gates. The project config still names the old lane, so it is not met.`);
  if (!fTotal) return is('no_end', 'No finish line', 'No finish lanes are set, so this goal shows counts only.');
  if (fDone >= fTotal && open) return is('finish_open', 'Finish lanes done, done-when not checked', 'All finish lanes are done on the board. The done-when text of this goal is not checked. The lane count is not readiness.');
  if (fDone >= fTotal) return is('met', 'Met (close reason not recorded)', 'All finish lanes are done and no lane is open.');
  return is('progress', 'In progress', 'Finish lanes are still open.');
}

/**
 * The export's `later` flag depends on the words of a block reason. When the map still parks the program and no lane carries the flag,
 * the words changed: the map's own list would still park some lanes, so a count of parked lanes would not show it.
 */
export const splitLost = (rows, mapText) => isParked(mapText) && !rows.some((l) => l.later === true);

/** The state a finish or gate row shows: a lane parked to 2027 reads parked, whatever its board state says. */
export const rowState = (lane, state) => (lane?.on_list ? 'parked' : state);

/** Weeks to the end at the 14-day pace, over the lanes that are not parked. No number for a closed, parked or replaced goal, or with no pace. */
export function weeksLeft({ code, left, net14w }) {
  return !['closed', 'parked', 'replaced'].includes(code) && net14w > 0 && left > 0 ? Math.round((10 * left) / net14w) / 10 : '';
}

/** The area of a lane. The 2027 row holds the parked lanes and no other: a lane the area map files there but that is not parked is unmapped. */
export function areaFor(laneId, map, onList) {
  if (onList) return LATER;
  const area = areaOf(laneId, map);
  return area === LATER ? UNMAPPED : area;
}

/** The goal counts of the lede and the quick card. In work is a goal with a lane that a session holds, not a status. Unassigned is no goal. */
export function goalTallies(all) {
  const goals = all.filter((g) => g.key !== 'unassigned');
  const n = (test) => goals.filter(test).length;
  return { met: n((g) => g.code === 'met'), working: n((g) => g.held > 0), finish_open: n((g) => g.code === 'finish_open'), no_end: n((g) => g.code === 'no_end') };
}

export { dayNo, dayOf };

#!/usr/bin/env node
/**
 * reconcile -- recounts the Lane Progress data from git before any publish, and stops a wrong page (card pages-v2-data-run-export, step 3).
 * It imports nothing from the build rules: a wrong rule in the build must not be wrong here too.
 *
 *   node scripts/pages/reconcile.mjs --facts <facts.json> --progress <run folder>/progress [--ref <git ref>] [--repo <dir>]
 *   node scripts/pages/reconcile.mjs --facts <facts.json> --today-only     mode v1 builds no Lane Progress data: the Today lands only
 *
 * It reads facts.json (asof, day, ref_sha, lands), <progress>/data/{history,rollup,freshness}.csv, <progress>/held.json and git.
 * The commit is facts.ref_sha, the one the build read. --ref is for proof runs on facts from before ref_sha.
 * R1  the page was built from the export of this run.
 * R2  commits and pull requests landed: the last 8 days, the totals, the 1, 7 and 14 day windows and the Today lands.
 * R3  lanes created, closed and open at the day end for the last 8 full days, replayed from the lane events up to the export time.
 *     Its own read-only query. --events <file> stands in for the database in the tests only (RECONCILE_TEST=1).
 * R4  lanes held, blocked with no ask, new cards and lands are the same on Today and on Lane Progress.
 * R5  blocked is parked to 2027 plus waiting.
 * R6  the age of each typed source (printed only).
 * A cell the listed-id scan blanked (held.json) is "held back, not compared". Its value is never printed.
 * held.json excuses a blank number only: a held name over a shown value fails.
 * Exit 0 all pass | 1 a check failed: publish nothing | 2 it cannot check: publish nothing.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// The connection only, never a counting rule: the replay below must be its own.
import { openReadOnly } from '../coordination/export-dash-data.mjs';
// What "parked" means has one definition, the phone board's and the map's. The lanes it is applied to are read here.
import { blockedReasonSql, isDeferred } from '../coordination/board-columns.mjs';
import { mapParkedIds, MAP_SPEC } from './lane-base.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY_MS = 864e5;
const FROM = '2026-01-09'; // the first day of the history on the page
const WINDOWS = [1, 7, 14];
const EXPORT_AFTER_MS = 10 * 60_000, EXPORT_BEFORE_MS = 60_000;
const MAX_LINES = 20;
const TYPED = ['scripts/coordination/lane-projects.json', '.claudedocs/ccv3-done-2026-12-05/v1-data.json', '.claudedocs/ccv3-done-2026-12-05/v1-notes.json', '.claudedocs/ccv3-done-2026-12-05/lane-areas.json'];

const chicago = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = (iso) => chicago.format(new Date(iso));
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };
const sum = (list) => list.reduce((a, b) => a + b, 0);

const argOf = (name) => { const i = process.argv.indexOf(name); const v = i >= 0 ? process.argv[i + 1] : undefined; return v && !v.startsWith('--') ? v : undefined; };

/** A CSV text as objects by header name. Quoted fields may hold commas, quotes and line ends. */
function parseCsv(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1).push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
    else cell += c;
  }
  if (cell !== '') rows.at(-1).push(cell);
  const [head, ...body] = rows.filter((r) => r.length);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

function readFacts(factsFile, refArg) {
  const facts = JSON.parse(readFileSync(factsFile, 'utf8'));
  const asof = facts?.asof?.iso;
  if (!Number.isFinite(Date.parse(asof))) throw new Error('the facts file has no usable asof.iso');
  const sha = refArg ?? facts.ref_sha;
  if (!sha) throw new Error('the facts file names no commit (ref_sha): run collect-facts again');
  return { facts, asof, sha };
}

function readInputs(factsFile, progress, refArg) {
  const { facts, asof, sha } = readFacts(factsFile, refArg);
  const table =(name) => parseCsv(readFileSync(join(progress, 'data', `${name}.csv`), 'utf8'));
  const heldFile = join(progress, 'held.json');
  return {
    facts, asof, sha,
    history: new Map(table('history').map((r) => [r.day, r])),
    rollup: new Map(table('rollup').map((r) => [r.id, r])),
    exportedAt: table('freshness')[0]?.exported_at,
    held: new Set(existsSync(heldFile) ? JSON.parse(readFileSync(heldFile, 'utf8')) : []),
  };
}

/** Commit days and land times of one commit, from a full walk (no --since: git stops early on old branches). A squash land is a land. */
function readGit(repo, sha) {
  const git = (args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = (args) => git(args).split('\n').filter(Boolean);
  let owner = '';
  try { owner = /github\.com[:/]([^/]+)\//.exec(git(['remote', 'get-url', 'fork']))?.[1] ?? ''; } catch { owner = ''; }
  // A land of main: a pull request merge (two parents), or one squash commit whose subject ends in "(#N)".
  const merges = lines(['log', sha, '--first-parent', '--format=%cI%x09%P%x09%s']).map((l) => {
    const [at, parents, ...rest] = l.split('\t');
    const subject = rest.join('\t'), two = parents.includes(' ');
    return { at: Date.parse(at), from: two ? /^Merge pull request #\d+ from ([^/\s]+)\//.exec(subject)?.[1] : undefined, squash: !two && /\(#\d+\)\s*$/.test(subject) };
  }).filter((m) => m.from || m.squash);
  const tally = (days) => days.reduce((m, d) => m.set(d, (m.get(d) ?? 0) + 1), new Map());
  const ours = (m) => !!m.from && (!owner || m.from.toLowerCase() === owner.toLowerCase());
  // A squash commit from before our first merge is the history of the project that was forked, not a land of ours.
  const firstOwn = Math.min(...merges.filter(ours).map((m) => m.at));
  return {
    merges,
    commits: tally(lines(['log', sha, '--format=%cI']).map(dayOf)),
    // The lands of one day, for Today: a squash land, or a merge of the fork owner.
    todays: merges.filter((m) => m.squash || ours(m)),
    prs:tally(merges.filter((m) => ours(m) || (m.squash && m.at > firstOwn)).map((m) => dayOf(m.at))),
  };
}

/** The page's export time is cut to whole seconds, so the lower bound takes one second more than the build's. */
function checkExport({ asof, exportedAt }, fail) {
  const off = Date.parse(exportedAt) - Date.parse(asof);
  const ok = Number.isFinite(off) && dayOf(exportedAt) === dayOf(asof) && off <= EXPORT_AFTER_MS && off >= -(EXPORT_BEFORE_MS + 1000);
  if (!ok) fail(`R1 FAIL freshness.exported_at: the page was built from the export of ${exportedAt || 'no time'}, the facts are of ${asof}`);
}

/** A held name excuses a blank cell only. A value shown under it is a fault, and neither number is printed. */
const heldCell = (name, shown, { fail, note }) => (shown === '' ? note(`R2 ${name}: held back, not compared`) : fail(`R2 FAIL ${name}: named as held back, but the cell shows a value`));

/** The history rows of the last 8 days: each day has a row, and each cell agrees or is named as held back. */
function checkDays(input, git, days, { fail, note }) {
  const { history, held } = input;
  for (const day of days) {
    const row = history.get(day);
    if (!row) { fail(`R2 FAIL history.csv ${day}: no row, git has ${git.prs.get(day) ?? 0} lands and ${git.commits.get(day) ?? 0} commits`); continue; }
    for (const col of ['commits', 'prs']) {
      const name = `history.${col}[${day}]`, want = git[col].get(day) ?? 0;
      if (held.has(name)) heldCell(name, row[col], { fail, note });
      else if (row[col] === '') { if (isFaultBlank(input, git, col, day)) fail(`R2 FAIL history.csv ${day} ${col}: blank, and the build did not name it as held back`); }
      else if (Number(row[col]) !== want) fail(`R2 FAIL history.csv ${day} ${col}: page ${row[col]}, git ${want}`);
    }
  }
}

/** A day whose history cell gives no number: named as held back, or blank although git counts something. */
const isHidden = ({ history, held }, git, col, d) => held.has(`history.${col}[${d}]`) || (history.get(d)?.[col] === '' && (git[col].get(d) ?? 0) > 0);

/** A blank cell that is a fault unless held.json names it. The one legitimate blank: pull requests before the first day that has one. */
const isFaultBlank = ({ history }, git, col, d) => history.get(d)?.[col] === '' && !(col === 'prs' && d < ([...git.prs.keys()].sort()[0] ?? '9999'));

/** One rollup count against git over `days`. With a hidden day in the range no number is printed: the two would give its value away. */
function checkCount(input, git, id, col, days, { fail, note }) {
  const cell = input.rollup.get(id);
  const want = sum(days.map((d) => git[col].get(d) ?? 0));
  const hidden = days.some((d) => isHidden(input, git, col, d));
  if (cell && input.held.has(`rollup.value[${id}]`)) heldCell(`rollup.value[${id}]`, cell.value, { fail, note });
  else if (!cell || cell.value === '') fail(`R2 FAIL rollup ${id}: missing or blank, and the build did not name it as held back`);
  else if (Number(cell.value) !== want) fail(hidden ? `R2 FAIL rollup ${id}: differs from git (no values: the days hold a held-back cell)` : `R2 FAIL rollup ${id}: page ${cell.value}, git ${want}`);
}

/** Totals since the first day. The column sum leaves the hidden days out on both sides. Days older than the last 8 are checked only here. */
function checkTotals(input, git, days, out) {
  const recent = addDays(days.at(-1), -7);
  // A missing row of the last 8 days has its own line already.
  const older = days.filter((d) => !input.history.has(d) && d < recent);
  if (older.length) out.fail(`R2 FAIL history.csv: no row for ${older.length} older day(s), the first is ${older[0]}`);
  for (const col of ['commits', 'prs']) {
    const rows = days.filter((d) => input.history.has(d) && !input.held.has(`history.${col}[${d}]`));
    const unnamed = rows.filter((d) => d < recent && isFaultBlank(input, git, col, d));
    if (unnamed.length) out.fail(`R2 FAIL history.csv ${col}: ${unnamed.length} blank cells are not named as held back, the first is ${unnamed[0]}`);
    // A named cell is left out of both sums below, so a value that it still shows is checked here.
    const loud = days.filter((d) => d < recent && input.held.has(`history.${col}[${d}]`) && (input.history.get(d)?.[col] ?? '') !== '');
    if (loud.length) out.fail(`R2 FAIL history.csv ${col}: ${loud.length} older cells are named as held back but show a value, the first is ${loud[0]}`);
    const shown = rows.filter((d) => !isHidden(input, git, col, d));
    const page = sum(shown.map((d) => Number(input.history.get(d)[col]))), want = sum(shown.map((d) => git[col].get(d) ?? 0));
    if (page !== want) out.fail(`R2 FAIL history.csv ${col} total: page ${page}, git ${want} over the days that show a value`);
    checkCount(input, git, `lens.${col}.total`, col, days, out);
  }
}

function checkWindows(input, git, today, out) {
  for (const col of ['commits', 'prs']) checkCount(input, git, `today.${col}`, col, [today], out);
  for (const w of WINDOWS) {
    const from = addDays(today, -w), to = addDays(today, -1);
    for (const [end, want] of [['from', from], ['to', to]]) {
      const name = `rollup.text[w${w}.${end}]`, page = input.rollup.get(`w${w}.${end}`)?.text;
      if (input.held.has(name)) out.note(`R2 ${name}: held back, not compared`);
      else if (page !== want) out.fail(`R2 FAIL rollup w${w}.${end}: page ${page || 'no value'}, git ${want}`);
    }
    for (const col of ['commits', 'prs']) checkCount(input, git, `w${w}.now.${col}`, col, daysBetween(from, to), out);
  }
}

const BOARD = 'continuous-claude';
const MASTER = 're-program';
// silent: no done and no state signal ever, so a lane that is done now was created as done.
const LANES_SQL = `SELECT l.id, l.state, l.track, l.created_at, l.note, l.owner_session_id, l.lease_expires_at, ${blockedReasonSql('l')} AS blocked_reason,
  NOT EXISTS (SELECT 1 FROM agentic_os.lane_event e WHERE e.lane_id = l.id AND (e.kind IN ('done', 'state_changed') OR (e.kind = 'kanban' AND e.detail->>'kind' = 'state'))) AS silent
FROM agentic_os.lane l WHERE l.project_key = $1 AND l.created_at <= $2`;
// A done signal, or a sign that the lane is open again. The same two kinds as the exporter's rework rows, read here on their own.
const EVENTS_SQL = `SELECT e.lane_id, e.occurred_at, (e.kind = 'done' OR (e.kind = 'kanban' AND e.detail->>'to' = 'done')) AS done
FROM agentic_os.lane_event e JOIN agentic_os.lane l ON l.id = e.lane_id
WHERE l.project_key = $1 AND e.occurred_at <= $2 AND (e.kind IN ('done', 'state_changed') OR (e.kind = 'kanban' AND e.detail->>'kind' = 'state'))
ORDER BY e.occurred_at, e.id`;

async function readLaneBoard(asofOfExport, eventsFile) {
  if (eventsFile) return JSON.parse(readFileSync(eventsFile, 'utf8'));
  const client = await openReadOnly();
  try {
    return { lanes: (await client.query(LANES_SQL, [BOARD, asofOfExport])).rows, events: (await client.query(EVENTS_SQL, [BOARD, asofOfExport])).rows };
  } finally { await client.end().catch(() => {}); }
}

/** Per lane: its created day and its signals in order. Reminder lanes are on no page. */
function replay({ lanes, events }) {
  const signals = new Map();
  for (const e of events) signals.set(e.lane_id, [...(signals.get(e.lane_id) ?? []), { day: dayOf(e.occurred_at), done: e.done === true }]);
  return lanes.filter((l) => l.track !== 'reminders').map((l) => {
    const own = signals.get(l.id) ?? [];
    // Done with no signal at all, also none after the export: created as done, so never open.
    return { created: dayOf(l.created_at), signals: own, bornDone: l.state === 'done' && l.silent === true };
  });
}

/** created, closed (the last close of a lane that is done at the export) and open at the end of `day`. */
function countsOn(lanes, day) {
  let created = 0, closed = 0, open = 0;
  for (const l of lanes) {
    if (l.created === day) created += 1;
    const last = l.signals.at(-1);
    if (last?.done && last.day === day) closed += 1;
    if (l.created > day || l.bornDone) continue;
    if (!l.signals.filter((s) => s.day <= day).at(-1)?.done) open += 1;
  }
  return { created, closed, open_eod: open };
}

/** R3: the last 8 full days of history.csv against the replay, and the closes of today so far. A held value is never printed. */
function checkLanes(input, lanes, today, { fail, note }) {
  const compare = (day, cols) => {
    const row = input.history.get(day);
    const want = countsOn(lanes, day);
    for (const col of cols) {
      const name = `history.${col}[${day}]`;
      if (input.held.has(name)) { if (row?.[col] === '') note(`R3 ${name}: held back, not compared`); else fail(`R3 FAIL ${name}: named as held back, but the cell shows a value`); }
      else if (row?.[col] === undefined || row[col] === '') fail(`R3 FAIL history.csv ${day} ${col}: blank or missing, and the build did not name it as held back`);
      else if (Number(row[col]) !== want[col]) fail(`R3 FAIL history.csv ${day} ${col}: page ${row[col]}, events ${want[col]}`);
    }
  };
  for (const day of daysBetween(addDays(today, -8), addDays(today, -1))) compare(day, ['created', 'closed', 'open_eod']);
  // The closes of today are on no other check: new cards and lands of today are R4 pairs.
  compare(today, ['closed']);
}

/** R4: Today counts from facts.json, Lane Progress from its own cells. New cards and lands are of the facts day. */
function checkPages({ facts, history, rollup, held }, { fail }) {
  const board = facts.board;
  if (!board) throw new Error('the facts file holds no lane board: Today and Lane Progress cannot be compared');
  const day = history.get(facts.day?.date);
  const pairs = [
    ['lanes held', (board.sessions ?? []).filter((s) => !s.lapsed && !s.apart).length, rollup.get('board.held')?.value, 'rollup.value[board.held]'],
    ['blocked with no ask', board.blocked_no_ask, rollup.get('board.noask')?.value, 'rollup.value[board.noask]'],
    ['new cards', board.new_cards, day?.created, `history.created[${facts.day?.date}]`],
    ['parked lanes', board.parked, rollup.get('board.on_2027_list')?.value, 'rollup.value[board.on_2027_list]'],
    ['lands', (facts.lands ?? []).filter((l) => l.pr !== null).length, day?.prs, `history.prs[${facts.day?.date}]`],
  ];
  for (const [label, todayCount, cell, name] of pairs) {
    if (held.has(name)) { if ((cell ?? '') !== '') fail(`R4 FAIL ${name}: named as held back, but the cell shows a value`); continue; }
    if (cell === undefined || cell === '' || Number(cell) !== todayCount) fail(`R4 FAIL ${label}: Today ${todayCount}, Lane Progress ${cell === undefined || cell === '' ? 'no value' : cell}`);
  }
}

/** The blocked lanes that are parked, from the lanes read here: no reminder, not the master card, not held at the export. */
function parkedBlocked(lanes, mapIds, atMs) {
  const held = (l) => !!l.owner_session_id && !(Date.parse(l.lease_expires_at) <= atMs);
  return lanes.filter((l) => l.state === 'blocked' && l.track !== 'reminders' && l.id !== MASTER && !held(l))
    .filter((l) => mapIds.has(l.id) || isDeferred({ state: l.state, blocked_reason: l.blocked_reason, note: l.note })).length;
}

/**
 * R5: the parked count is the one counted here, and parked plus waiting is blocked. The sum alone proves nothing: the build takes
 * parked as blocked minus waiting. A held cell leaves both unprovable, so no number is printed.
 */
function checkSplit({ rollup, held }, own, { fail, note }) {
  const ids = ['board.blocked', 'board.blocked_2027', 'board.waiting'];
  const named = ids.filter((id) => held.has(`rollup.value[${id}]`));
  if (named.length) {
    for (const id of named) if ((rollup.get(id)?.value ?? '') !== '') fail(`R5 FAIL rollup.value[${id}]: named as held back, but the cell shows a value`);
    note('R5 a part of the parked split is held back, not compared');
    return;
  }
  const [blocked, parked, waiting] = ids.map((id) => rollup.get(id)?.value);
  if ([blocked, parked, waiting].some((v) => v === undefined || v === '')) { fail('R5 FAIL blocked: the parked split is missing'); return; }
  if (Number(parked) !== own) fail(`R5 FAIL parked and blocked: page ${parked}, the board has ${own}`);
  if (Number(blocked) !== Number(parked) + Number(waiting)) fail(`R5 FAIL blocked: ${blocked} is not ${parked} parked and ${waiting} waiting`);
}

/** The park list of the map, read from the ref the pages read. A repo with no such file parks nothing by map. */
function parkList(repo) {
  // Unreadable is unknown, never an empty list: the parked count cannot be checked then.
  try { return mapParkedIds(execFileSync('git', ['-C', repo, 'show', MAP_SPEC], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { throw new Error(`cannot read the park list of the map (${MAP_SPEC})`); }
}

/** The lands on Today: the merges of the fork owner and the squash lands of the facts day. Another owner's merge has no number there. */
function checkTodayLands({ facts }, git, { fail }) {
  const start = Date.parse(facts.day?.start), end = Date.parse(facts.day?.end);
  const shown = (facts.lands ?? []).filter((l) => l.pr !== null).length;
  const want = git.todays.filter((m) => m.at >= start && m.at < end).length;
  if (!Number.isFinite(start) || shown !== want) fail(`R2 FAIL facts.lands: Today has ${shown}, git has ${want}`);
}

/** The age of each typed source: the last commit of a tracked file, else the file time. It stops nothing. */
function typedAges(repo, asof) {
  return TYPED.map((rel) => {
    const file = join(repo, rel);
    if (!existsSync(file)) return `R6 ${rel}: not found`;
    let at = '';
    try { at = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%cI', '--', rel], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { at = ''; }
    const changed = at ? new Date(at) : statSync(file).mtime;
    return `R6 ${rel}: changed ${dayOf(changed)}, ${Math.max(0, Math.round((Date.parse(asof) - changed.getTime()) / DAY_MS))} days old`;
  });
}

/** Mode v1 builds no Lane Progress data, so only the Today lands can be recounted. */
function checkTodayOnly(factsFile, repo, refArg) {
  const { facts, sha } = readFacts(factsFile, refArg);
  const failures = [];
  checkTodayLands({ facts }, readGit(repo, sha), { fail: (l) => failures.push(l) });
  for (const line of failures) console.log(line);
  if (!failures.length) console.log('R2 ok: the Today lands agree with git; Lane Progress not checked');
  return failures.length ? 1 : 0;
}

async function main() {
  const factsFile = argOf('--facts'), progress = argOf('--progress'), events = argOf('--events');
  if (events && process.env.RECONCILE_TEST !== '1') { console.error('reconcile: --events is for the tests: a run reads the database'); return 2; }
  // Exactly one of the two: a lost --progress must not pass as a smaller check.
  const todayOnly = process.argv.includes('--today-only');
  if (!factsFile || Boolean(progress) === todayOnly) { console.error('usage: reconcile.mjs --facts <facts.json> (--progress <run folder>/progress | --today-only) [--ref <git ref>] [--repo <dir>]'); return 2; }
  const repo = resolve(argOf('--repo') ?? join(HERE, '..', '..'));
  if (todayOnly) return checkTodayOnly(resolve(factsFile), repo, argOf('--ref'));
  const input = readInputs(resolve(factsFile), resolve(progress), argOf('--ref'));
  const git = readGit(repo, input.sha);
  const failures = [], notes = [];
  const out = { fail: (l) => failures.push(l), note: (l) => notes.push(l) };
  const today = dayOf(input.asof);
  checkExport(input, out.fail);
  const r1 = failures.length;
  checkDays(input, git, daysBetween(addDays(today, -7), today), out);
  checkTotals(input, git, daysBetween(FROM, today), out);
  checkWindows(input, git, today, out);
  checkTodayLands(input, git, out);
  const board = await readLaneBoard(input.exportedAt, events && resolve(events));
  checkLanes(input, replay(board), today, out);
  checkPages(input, out);
  checkSplit(input, parkedBlocked(board.lanes, parkList(repo), Date.parse(input.exportedAt)), out);
  if (!r1) console.log('R1 ok: the page was built from the export of this run');
  for (const line of notes) console.log(line);
  for (const line of failures.slice(0, MAX_LINES)) console.log(line);
  if (failures.length > MAX_LINES) console.log(`and ${failures.length - MAX_LINES} more failures`);
  const clean = (rule) => !failures.some((l) => l.startsWith(`${rule} FAIL`));
  if (clean('R2')) console.log(`R2 ok: commits and lands agree with git to ${today}`);
  if (clean('R3')) console.log('R3 ok: lanes created, closed and open agree with the lane events for the last 8 full days');
  if (clean('R4')) console.log('R4 ok: Today and Lane Progress hold the same counts');
  if (clean('R5')) console.log('R5 ok: blocked is parked plus waiting');
  for (const line of typedAges(repo, input.asof)) console.log(line);
  return failures.length ? 1 : 0;
}

try { process.exitCode = await main(); } catch (e) { console.error(`reconcile: cannot check: ${String(e.message).split('\n')[0]}`); process.exitCode = 2; }

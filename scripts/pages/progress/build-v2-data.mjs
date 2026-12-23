// build-v2.mjs: builds the data of the lane progress dashboard v2 (CSV datasets, store-doc JSON, index.html). Local files only.
// Reads (all read only): the lane export folder, `program.mjs status --json`, `lane.mjs board --json`, the committed review engine map,
// git history of main, and the upgrades-status builder (imported, its own command is never run). Writes only into this folder.
// Every lane text is masked (maskLaneRows, then maskListed on the fields it does not cover) and cleaned (no PR numbers, no hex runs).
// Prints counts only. Exit 3: the listed-id list is not usable, or a listed id is left in an output file.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prDaysOf, weekWindows, gateDeps, goalOfFinish, idleDays, clockAndRef, runName, staleAfterHours, isParked, goIdleAlert, parseAreaMap, staleMapRows, flagOf, areaRollup, requireExportOfRun, dayWindow, currentStreak, areaFor, openAtEndOf, boardSplit, alertLanes, blockedPrior, goalStatus, goalTallies, weeksLeft, rowState, splitLost, bestDay, longestStreak, nextGoal } from './v2-rules.mjs';
import { canonicalFolder } from '../collect-facts.mjs';
import { laneState, mapParkedIds, onLaterList } from '../lane-base.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// Output goes to a per-run folder: --out <dir> (required), so the bytes scanned are the bytes that upload.
// --facts <facts.json> (required) is the file collect-facts.mjs wrote for this run: its asof is the one clock of the run, the same one Today prints,
// and its ref_sha is the one commit the run reads git history and ROADMAP.md from. --ref <git ref> overrides it (proof runs on older facts).
// --export <run folder>/lane-dash (required) is the lane export collect-facts wrote for this run. The live lane-dash folder is refused: the nightly
// task writes it, so it can be hours behind the facts. The review engine map is main's (see mapText).
const argOf = (name) => { const i = process.argv.indexOf(name); return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : undefined; };
const USAGE = 'usage: node build-v2-data.mjs --out <run folder> --facts <facts.json> --export <run folder>/lane-dash [--ref <git ref>]';
const stop = (line) => { console.error(`build-v2: ${line}; nothing written`); process.exit(2); };
// A flag with no value (or the next flag as its value) is a usage error: a --ref with no value must not fall back to another ref.
if (!argOf('--out') || !argOf('--facts') || (process.argv.includes('--ref') && !argOf('--ref'))) { console.error(USAGE); process.exit(2); }
if (!argOf('--export')) stop('--export <run folder>/lane-dash is required (the lane export of this run)');
const OUT = resolve(argOf('--out'));
const EXPORT = resolve(argOf('--export'));
if (canonicalFolder(EXPORT) === canonicalFolder(join(homedir(), '.claude', 'state', 'lane-dash'))) stop('--export names the live lane-dash folder, not the export of this run');
let CLOCK, meta, REF_NAME;
try {
  const facts = JSON.parse(readFileSync(resolve(argOf('--facts')), 'utf8'));
  const ref = argOf('--ref') ?? facts.ref_sha;
  if (!ref) throw new Error('the facts file names no commit (ref_sha): run collect-facts again');
  CLOCK = clockAndRef(facts, ref);
  REF_NAME = argOf('--ref') ?? facts.ref ?? 'fork/main';
  meta = JSON.parse(readFileSync(join(EXPORT, 'meta.json'), 'utf8')).rows[0];
  requireExportOfRun(meta?.exported_at, CLOCK.asof);
} catch (e) { stop(e.message.split('\n')[0]); }
const REF = CLOCK.ref;
const ROOT = 'C:/Users/dkhay/continuous-claude';
// --areas <file> is for tests and proof runs only: it needs PAGES_V2_TEST=1, so a real run reads the seat map.
if (process.argv.includes('--areas') && process.env.PAGES_V2_TEST !== '1') { console.error('build-v2: --areas is for tests only (set PAGES_V2_TEST=1)'); process.exit(2); }
// The seat-owned lane-to-area map beside the v1 data (git-excluded, in the primary checkout). A missing file leaves every lane unmapped; a bad file stops the build.
const AREAS_FILE = argOf('--areas') ? resolve(argOf('--areas')) : join(ROOT, '.claudedocs', 'ccv3-done-2026-12-05', 'lane-areas.json');
let AREAS = null;
try { AREAS = parseAreaMap(readFileSync(AREAS_FILE, 'utf8')); } catch (e) { if (e?.code !== 'ENOENT') { console.error(`build-v2: ${e.message}; nothing written`); process.exit(3); } }
const LANE_SHIM = join(homedir(), '.claude', 'scripts', 'lane.mjs');
const HISTORY_FROM = '2026-01-09';
const CUT_GOAL = 15 * 16; // longest goal text kept, in characters
const TZ = 'America/Chicago';
// The fixed references the page names in its words (one place each; the page draws them from the rollup cells).
const LIMITS = { ask_alert_days: 21, idle_alert_days: 3, idle_mark_days: 1, unbanded_days: 14, churn_claims: 3, ask_mark_days: 7, done_tab_days: 7 };

const mod = (p) => import(pathToFileURL(join(ROOT, p)).href);
const { maskLaneRows, maskListed, countListed, readIdList } = await mod('scripts/coordination/board-mask.mjs');
const { buildUpgradesPage } = await mod('scripts/reports/upgrades-status.mjs');
const { parseMap } = await mod('scripts/review-engine/lib/map-parse.mjs');
// The seat scanner's own set (scan-prefix.mjs): lint-ids forbiddenSet over the eval config, the dataset and the gold rows.
const lint = await mod('scripts/eval/review-eval/rubrics/lint-ids.mjs');
const gold = await mod('scripts/eval/review-eval/gold.mjs');
// scan-listed.mjs is the scan of record (same lists, NFKC fold, shape check): the final fail-closed check below also counts with it (card tooling-quick-wins-1127, fix 3).
const scanListed = await mod('scripts/coordination/scan-listed.mjs');

let IDS;
try { IDS = readIdList(ROOT); } catch { console.error('build-v2: the listed-id list is not usable; nothing written'); process.exit(3); }
if (!Array.isArray(IDS) || IDS.length === 0) { console.error('build-v2: the listed-id list is empty; nothing written'); process.exit(3); }
let SCAN_LISTS;
try { SCAN_LISTS = scanListed.loadLists(ROOT); } catch { console.error('build-v2: the scan-listed lists are not usable; nothing written'); process.exit(3); }
let SEAT;
try {
  SEAT = lint.forbiddenSet({ cfg: JSON.parse(readFileSync(join(ROOT, 'scripts/eval/review-eval/config.json'), 'utf8')), dataset: JSON.parse(readFileSync(join(ROOT, '.claudedocs/2026-11-01-pr-review-dataset.json'), 'utf8')), goldRows: gold.loadGold(gold.GOLD_DIR).rows });
} catch { console.error('build-v2: the seat scanner set is not usable; nothing written'); process.exit(3); }
const SEAT_HEX = [...SEAT].map(String).filter((s) => /^[0-9a-f]{7,}$/i.test(s)).map((s) => s.toLowerCase());
// A run the seat scanner counts: a digit run of MIN_INT_DIGITS or more in its set, or a hex run of 7+ that matches a listed hex either way.
const seatRun = (r) => (/^\d+$/.test(r) ? r.length >= lint.MIN_INT_DIGITS && SEAT.has(r) : SEAT.has(r.toLowerCase()) || SEAT.has(r) || SEAT_HEX.some((id) => id.startsWith(r.toLowerCase()) || r.toLowerCase().startsWith(id)));
const SEAT_RE = /(?<!\d)\d+(?!\d)|(?<![0-9a-f])[0-9a-f]{7,}(?![0-9a-f])/gi;
const seatHits = (text) => [...String(text).matchAll(SEAT_RE)].filter((m) => seatRun(m[0])).length;

// ---- helpers -------------------------------------------------------------------------------------------------------------------------------
const readJson = (f) => JSON.parse(readFileSync(join(EXPORT, f), 'utf8'));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const chiDay = (iso) => (iso ? dayFmt.format(new Date(iso)) : '');
const dayNo = (day) => Math.round(Date.parse(`${day}T00:00:00Z`) / 864e5);
const dayOf = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
const stamp = (iso) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.hour}:${p.minute} ${p.timeZoneName}`;
};
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r1 = (x) => (x == null || !Number.isFinite(x) ? '' : Math.round(x * 10) / 10);
let maskedN = 0;
const mask = (s) => { if (typeof s !== 'string' || s === '') return s ?? ''; const m = maskListed(s, IDS); maskedN += m.masked; return m.text; };
// A text for a reader: masked, no code ticks, no PR or issue number, no long digit run (a date stays), no hex run, one line, cut at a word.
const clean = (s, max = 140) => {
  let t = mask(String(s ?? '')).replace(/`/g, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/\b(?:PRs?|pull\/|issues?\/)\s*#?\s*\d+/gi, 'a PR').replace(/#\s*\d+/g, '#…');
  t = t.replace(/\b(\d{4}-\d{2}-\d{2})\b|\d{3,}(?:,\d{3})*/g, (m, d) => d ?? '…');
  t = t.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{5,}\b/gi, '…'); // a sha, also a short one
  return t.length > max ? `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : t;
};
const q = (v) => { const s = v === true ? 'y' : v === false ? 'n' : String(v ?? ''); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const dropped = new Map();
// All three matchers decide, the same three the final check uses: countListed (the push gate), seatHits (the seat scanner) and scan-listed strict.
const cellHits = (s) => countListed(s, IDS) + seatHits(s) + scanListed.scanText(s, SCAN_LISTS).strict;
const cleanText = (s) => {
  let t = s.replace(SEAT_RE, (m) => (seatRun(m) ? '…' : m));
  t = maskListed(t, IDS).text;
  return cellHits(t) ? t.replace(/\d{3,}/g, '…').replace(/\b[0-9a-f]{7,}\b/gi, '…') : t;
};
const safeCell = (id, col, v, row) => {
  const s = v === true ? 'y' : v === false ? 'n' : String(v ?? '');
  if (!cellHits(s)) return s;
  { const name = `${id}.${col}${id === 'rollup' || id === 'history' ? `[${row}]` : ''}`; dropped.set(name, (dropped.get(name) ?? 0) + 1); }
  return /^-?[\d.]+$/.test(s) ? '' : cleanText(s);
};
const csv = (id, cols, rows) => [cols.join(','), ...rows.map((r) => cols.map((c) => q(safeCell(id, c, r[c], id === 'history' ? r.day : r.id))).join(','))].join('\n') + '\n';

// ---- sources --------------------------------------------------------------------------------------------------------------------------------
const projects = readJson('projects.json').rows;
// The typed fields the export does not carry: the day a goal was closed, and the card and day of its typed next step.
const RULE_OF = new Map(JSON.parse(readFileSync(join(ROOT, 'scripts', 'coordination', 'lane-projects.json'), 'utf8')).projects.map((p) => [p.key, p]));
// lane-export-retention: assignments.json holds the recent days only; assignments-all.json holds every row (local). Fall back to the capped file when the archive is not there yet.
const assignments = (() => { try { return readJson('assignments-all.json').rows; } catch (e) { if (e?.code !== 'ENOENT') throw e; return readJson('assignments.json').rows; } })();
const snapshots = readJson('snapshots.json').rows;
const targets = Object.fromEntries(readJson('targets.json').rows.map((t) => [t.key, t.value]));
const NOW = Date.parse(meta.exported_at);
const TODAY = meta.today;
const T = dayNo(TODAY);
const HSTART = meta.history_start;
const programRaw = run(process.execPath, ['scripts/review-engine/program.mjs', 'status', '--json']);
const program = JSON.parse(programRaw);
const programReadAt = new Date().toISOString();
// The map is read from main, not REF: program.mjs status (above) reads main's map and has no ref flag, so lanes, waves, waits_on and the
// park (isParked) must come from that one file. --ref moves the history reads and ROADMAP.md only.
const mapText = run('git', ['show', 'main:docs/review-engine/map.md']);

// ---- lanes (reminders left out before the mask: the mask rewrites track) ------------------------------------------------------------------
const allRows = readJson('lanes-all.json').rows;
const remindersOut = allRows.filter((l) => l.track === 'reminders').length;
const raw = allRows.filter((l) => l.track !== 'reminders').map((l) => ({ ...l }));
// Parked to 2027 is read before the mask: the map names lanes by their full id.
const PARK_IDS = mapParkedIds(mapText);
for (const l of raw) l.on_list = onLaterList(l, PARK_IDS, NOW);
// A split that reads nobody as put aside while the map still parks the program is a broken split, not a cleared list.
if (splitLost(allRows, mapText)) { console.error('build-v2: no lane of the export is flagged as later while the map is parked; nothing written'); process.exit(2); }
console.log(`parked to 2027: ${raw.filter((l) => l.on_list).length} open lanes`);
maskedN += maskLaneRows({ lanes: raw }, IDS);
raw.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : 1));
// The lane key holds no digit: a 3-digit key would collide with listed numbers (the seat scan counts every 3+ digit run).
const ABC = 'abcdefghijklmnopqrstuvwxyz';
const keyOf = (i) => { let s = ''; let n = i; do { s = ABC[n % 26] + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s.length < 2 ? `a${s}` : s; };
const kOf = new Map(raw.map((l, i) => [l.id, keyOf(i + 26)]));
// A time as a reader reads it: ISO to the minute, UTC (the page formats it in Chicago time).
const isoMin = (iso) => (iso ? new Date(iso).toISOString().slice(0, 16) + 'Z' : '');
const progLane = new Map(program.lanes.map((l) => [l.id, l]));
const reassignedN = new Map();
for (const a of assignments) if (a.reassigned) reassignedN.set(a.lane_id, (reassignedN.get(a.lane_id) ?? 0) + 1);

// The committed map, parsed by the program's own parser (map-parse.mjs): the Waves table (each lane's Depends on) and the first
// Dropped table. A finish lane whose change there is Replaced, Split or Moved is not met; the lanes named in the first sentence of its
// "Where its work went" cell are the gates that replace it.
const MAP = parseMap(mapText, 'main');
const mapDeps = new Map(MAP.lanes.map((l) => [l.id, l.deps]));
const REPLACED = new Map();
for (const d of MAP.dropped) {
  if (!/^(Replaced|Split|Moved)\b/.test(d.what)) continue;
  const first = d.where.split(/\.\s/)[0];
  REPLACED.set(d.id, [...first.matchAll(/`([^`]+)`\s*(?:\(([^)]*)\))?/g)].map((g) => ({ id: g[1], label: g[2] ?? '' })));
}
// The full dependency closure of a lane, through the map's Depends on cells (a lane with no map row is a leaf).
function closure(id) {
  const seen = new Set(); const stack = [...(mapDeps.get(id) ?? [])];
  while (stack.length) { const x = stack.pop(); if (seen.has(x)) continue; seen.add(x); for (const y of mapDeps.get(x) ?? []) stack.push(y); }
  return seen;
}
const laneById = new Map(raw.map((l) => [l.id, l]));
const gateList = [];
const FINISH = new Set(projects.flatMap((p) => String(p.terminal_lanes ?? '').split(',').map((x) => x.trim()).filter(Boolean)));
for (const [finish, gates] of REPLACED) for (const g of gates) {
  if (!FINISH.has(finish)) continue;
  const pl = progLane.get(g.id); const ln = laneById.get(g.id);
  if (!pl && !ln) continue;
  gateList.push({ finish, id: g.id, label: g.label, wave: pl?.wave ?? '', deps: closure(g.id) });
}
const gatePath = new Map();
for (const g of gateList) for (const d of g.deps) gatePath.set(d, [...(gatePath.get(d) ?? []), String(g.wave)]);

// One state rule for every count (lane-base.mjs): a program's master card is "master" (never held or in work), and held is a live lease.
const dstate = (l) => laneState(l, NOW);
const lanes = raw.map((l) => {
  const open = l.state !== 'done';
  const ask = open && l.dave_ask_at ? chiDay(l.dave_ask_at) : '';
  const pl = progLane.get(l.id);
  return {
    k: kOf.get(l.id), lane: clean(l.id, 60), title: clean(l.title, 140), project: l.project, band: l.band ?? '', state: dstate(l),
    rank: l.priority ?? '', created_day: l.created_day, age_d: T - dayNo(l.created_day),
    first_claim_day: chiDay(l.first_claim_at), never_claimed: !l.first_claim_at, last_work_day: chiDay(l.last_work_at),
    idle_d: idleDays(l, NOW).shown, idle_raw: idleDays(l, NOW).raw,
    lease_live: !!(l.held && l.lease_expires_at && Date.parse(l.lease_expires_at) > NOW),
    goal: l.held ? clean(l.goal ?? '', 120) : '',
    ask_day: ask, ask_age_d: ask ? T - dayNo(ask) : '', has_done_when: !!l.has_done_when, terminal: !!l.terminal,
    claims: l.claims ?? 0, reassigned_n: reassignedN.get(l.id) ?? 0,
    done_day: l.done_day ?? '', first_claim_at: isoMin(l.first_claim_at), done_at: l.done_at ? isoMin(l.done_at) : '',
    on_2027_list: l.on_list ? 'y' : 'n', area: areaFor(l.id, AREAS, l.on_list), has_next: flagOf(l, 'has_next'), has_waits_on: flagOf(l, 'has_waits_on'),
    // Read by the counts below, written to no dataset.
    parked_note: l.parked === true, dropped: l.dropped === true, reopened: l.reopened ?? [],
    wave: pl ? pl.wave : '', gate_path: [...new Set(gatePath.get(l.id) ?? [])].join(' '),
    waits_on: pl ? pl.waitsOn.map((x) => kOf.get(x)).filter(Boolean).join(' ') : '',
    waits_on_n: pl ? pl.waitsOn.map((x) => kOf.get(x)).filter(Boolean).length : '',
  };
});
const byK = new Map(lanes.map((l) => [l.k, l]));
const openL = lanes.filter((l) => l.state !== 'done');
const doneL = lanes.filter((l) => l.state === 'done');
// A window ends on the last full day (the day before TODAY): the data day is not over, so it is shown apart as "today so far".
const inWin = (day, w, off = 0) => { if (!day) return false; const n = dayNo(day), { from, to } = dayWindow(T, w, off); return n >= from && n <= to; };

// ---- rollup: every count the page prints that is not a row cell (the page adds nothing up for its words) -----------------------------------
const roll = [];
const put = (id, value, text = '') => roll.push({ id, value: value ?? '', text });
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nice = (d) => `${Number(d.slice(8))} ${months[Number(d.slice(5, 7)) - 1]}`;
for (const [k, v] of Object.entries(LIMITS)) put(`limit.${k}`, v);
put('limit.p0_cap', targets.p0_cap ?? '');

// git history of main: committer day in Chicago; PRs landed = first-parent merges of fork pull requests.
const remote = (() => { try { return run('git', ['remote', 'get-url', 'fork']).trim(); } catch { return ''; } })();
const owner = (/github\.com[:/]([^/]+)\//.exec(remote) ?? [])[1] ?? '';
const commitDays = run('git', ['log', REF, `--since=${HISTORY_FROM}T00:00:00-06:00`, '--format=%cI']).split(/\r?\n/).filter(Boolean).map(chiDay);
const mergeLines = run('git', ['log', REF, '--first-parent', `--since=${HISTORY_FROM}T00:00:00-06:00`, '--format=%cI%x09%s']).split(/\r?\n/).filter(Boolean);
// An unreadable fork owner counts every pull request merge of main, not zero (v2-rules.mjs).
const prDays = prDaysOf(mergeLines, owner, chiDay);
const tally = (days) => { const m = new Map(); for (const d of days) m.set(d, (m.get(d) ?? 0) + 1); return m; };
const cDay = tally(commitDays), pDay = tally(prDays), closedDay = tally(doneL.map((l) => l.done_day)), createdDay = tally(lanes.map((l) => l.created_day));
// "by" is a role word: session, or owner (the board owner's own placements in Now or Next).
const claimRows = assignments.map((a) => ({ k: kOf.get(a.lane_id), day: a.day, how: a.how.startsWith('placed') ? (a.how.includes('Now') ? 'now' : 'next') : a.how, by: a.who === 'session' ? 'session' : 'owner', reassigned: !!a.reassigned })).filter((a) => a.k);
const sessionClaim = (a) => a.by === 'session';
const claimDay = tally(claimRows.filter((a) => sessionClaim(a) && a.how === 'claim').map((a) => a.day));
const reclaimDay = tally(claimRows.filter((a) => a.how === 'reclaim').map((a) => a.day));
const placeDay = tally(claimRows.filter((a) => a.by === 'owner').map((a) => a.day));

const history = [];
const firstPr = prDays.length ? prDays.reduce((a, b) => (a < b ? a : b)) : TODAY;
for (let n = dayNo(HISTORY_FROM); n <= T; n++) {
  const d = dayOf(n); const lane = d >= HSTART;
  history.push({ day: d, commits: cDay.get(d) ?? 0, prs: d >= firstPr ? (pDay.get(d) ?? 0) : '', closed: lane ? (closedDay.get(d) ?? 0) : '', created: lane ? (createdDay.get(d) ?? 0) : '',
    claims: lane ? (claimDay.get(d) ?? 0) : '', reclaims: lane ? (reclaimDay.get(d) ?? 0) : '', placements: lane ? (placeDay.get(d) ?? 0) : '', open_eod: lane ? openAtEndOf(lanes, d) : '' });
}
// The day-end count of the data day is the open pile itself: a difference means the replay lost a lane, and no page is written.
if (history.at(-1).open_eod !== openL.length) { console.error(`build-v2: open at the end of ${TODAY} is ${history.at(-1).open_eod} by the replay and ${openL.length} on the board; nothing written`); process.exit(2); }
// Lens: per series, total, best month and day, streaks, and the heat level of each day (quartile breaks of active days).
for (const s of ['prs', 'commits', 'closed']) {
  const rows = history.filter((h) => h[s] !== '');
  const nz = rows.map((h) => h[s]).filter((v) => v > 0).sort((a, b) => a - b);
  const qn = (p) => (nz.length ? nz[Math.min(nz.length - 1, Math.floor(p * nz.length))] : 0);
  const [q1, q2, q3] = [qn(0.25), qn(0.5), qn(0.75)];
  for (const h of history) h[`lv_${s}`] = h[s] === '' ? '' : h[s] <= 0 ? 0 : h[s] <= q1 ? 1 : h[s] <= q2 ? 2 : h[s] <= q3 ? 3 : 4;
  const byMonth = new Map(); for (const h of rows) byMonth.set(h.day.slice(0, 7), (byMonth.get(h.day.slice(0, 7)) ?? 0) + h[s]);
  const bm = [...byMonth].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const best = bestDay(rows, s);
  const { length: longest, end } = longestStreak(rows.map((h) => h[s]));
  const lEnd = end < 0 ? '' : rows[end].day;
  const current = currentStreak(rows.map((h) => h[s]));
  put(`lens.${s}.total`, rows.reduce((a, h) => a + h[s], 0), nice(rows[0].day));
  put(`lens.${s}.best_month`, bm[1], bm[0] ? months[Number(bm[0].slice(5)) - 1] : '');
  put(`lens.${s}.best_day`, best.value, best.day); put(`lens.${s}.best_ties`, best.tied - 1);
  put(`lens.${s}.longest`, longest, longest ? `${dayOf(dayNo(lEnd) - longest + 1)} ${lEnd}` : '');
  put(`lens.${s}.current`, current);
  put(`lens.${s}.today`, history[history.length - 1][s] === '' ? 0 : history[history.length - 1][s]);
}
const openPeak = history.filter((h) => h.open_eod !== '').reduce((a, h) => (h.open_eod > a.open_eod ? h : a), { open_eod: -1, day: '' });
put('board.open_peak', openPeak.open_eod, openPeak.day);

// Windows of 1, 7 and 14 days, each against the window of the same length before it.
const snapAt = (n) => snapshots.find((s) => s.day === dayOf(n));
// Blocked is two things: parked to 2027, and waiting. Only waiting is compared, alerted and called worse.
const split = boardSplit(openL);
const hrs = (l) => (l.first_claim_at && l.done_at ? (Date.parse(l.done_at) - Date.parse(l.first_claim_at)) / 36e5 : null);
for (const w of [1, 7, 14]) {
  const v = { now: {}, prior: {} };
  for (const off of [0, 1]) {
    const o = v[off ? 'prior' : 'now'];
    const closed = doneL.filter((l) => inWin(l.done_day, w, off));
    o.closed = closed.length; o.closed_unclaimed = closed.filter((l) => l.never_claimed).length;
    // Net is the difference of the two day-end open counts, so a reopened lane counts.
    const { from, to } = dayWindow(T, w, off);
    o.created = lanes.filter((l) => inWin(l.created_day, w, off)).length; o.net = openAtEndOf(lanes, dayOf(to)) - openAtEndOf(lanes, dayOf(from - 1));
    o.claimed = claimRows.filter((a) => sessionClaim(a) && inWin(a.day, w, off)).length;
    o.prs = prDays.filter((d) => inWin(d, w, off)).length; o.commits = commitDays.filter((d) => inWin(d, w, off)).length;
    const hh = closed.map(hrs).filter((x) => x !== null); o.cycle = r1(median(hh)); o.cycle_n = hh.length;
    const prior = off ? blockedPrior(snapAt(T - w), dayOf(T - w)) : { value: split.waiting, text: '' };
    o.blocked = prior.value; o.blocked_day = prior.text;
  }
  for (const side of ['now', 'prior']) for (const [m, x] of Object.entries(v[side])) if (m !== 'blocked_day') put(`w${w}.${side}.${m}`, x, m === 'blocked' ? v[side].blocked_day : '');
  // The change in percent, only where it reads plainly (an earlier value above 0, a count, and under 100 percent).
  for (const m of ['closed', 'prs', 'blocked', 'cycle']) {
    const a = Number(v.now[m]), b = Number(v.prior[m]);
    const pct = v.now[m] !== '' && v.prior[m] !== '' && b > 0 ? Math.round((100 * (a - b)) / b) : null;
    put(`w${w}.pct.${m}`, pct !== null && Math.abs(pct) < 100 ? pct : '');
  }
  const { from, to } = dayWindow(T, w);
  put(`w${w}.from`, '', dayOf(from)); put(`w${w}.to`, '', dayOf(to)); put(`w${w}.range`, '', `${dayOf(from)} ${dayOf(to)}`);
}
// Today so far: the data day up to the export. No percent: the day is not over.
const todayRow = history[history.length - 1];
for (const s of ['closed', 'created', 'prs', 'commits']) put(`today.${s}`, todayRow[s] === '' ? 0 : todayRow[s]);
put('today.claimed', claimRows.filter((a) => sessionClaim(a) && a.day === TODAY).length);
// Board counts.
const asks = openL.filter((l) => l.ask_day);
put('board.lanes', lanes.length); put('board.open', openL.length); put('board.done', doneL.length); put('board.share', Math.round((100 * doneL.length) / Math.max(1, lanes.length)));
put('board.blocked', split.blocked); put('board.blocked_share', Math.round((100 * split.blocked) / Math.max(1, openL.length)));
put('board.waiting', split.waiting); put('board.waiting_share', Math.round((100 * split.waiting) / Math.max(1, openL.length)));
put('board.blocked_2027', split.blocked_2027); put('board.on_2027_list', split.on_list);
put('board.held', openL.filter((l) => l.state === 'held').length); put('board.lapsed', openL.filter((l) => l.state === 'active').length);
put('board.p0_open', openL.filter((l) => l.band === 'P0').length); put('board.older7', openL.filter((l) => l.age_d > 7).length);
put('board.never', openL.filter((l) => l.never_claimed).length);
put('board.asks', asks.length); put('board.asks_blocked', asks.filter((l) => l.state === 'blocked').length);
put('board.ask_oldest_d', asks.length ? Math.max(...asks.map((l) => l.ask_age_d)) : 0);
put('board.noask', split.noask);
put('board.churn', openL.filter((l) => l.claims >= LIMITS.churn_claims || l.reassigned_n > 0).length);
put('board.claims_week', claimRows.filter((a) => sessionClaim(a) && inWin(a.day, 7, 0)).length);
for (const [d, n] of tally(asks.map((l) => l.ask_day))) put(`ask.${d}`, n, n * 2 > asks.length ? 'set together' : '');
// Alerts: the only pink-red marks.
const bs = program.counts.byState;
// The park of the review engine is the map.md section (v2-rules.mjs PARKED_HEADING); a missing heading is not parked, so the alert shows.
const goIdle = goIdleAlert(program, isParked(mapText));
const { idle: idleHeld, unbanded: unbandedOld } = alertLanes(openL, LIMITS);
const oldAsks = asks.filter((l) => l.ask_age_d > LIMITS.ask_alert_days);
put('alert.go_idle', goIdle ? 1 : 0); put('alert.idle', idleHeld.length, idleHeld[0]?.k ?? '');
put('alert.idle_d', idleHeld.length ? Math.max(...idleHeld.map((l) => Number(l.idle_d))) : 0);
put('alert.old_asks', oldAsks.length); put('alert.unbanded', unbandedOld.length);
// The by-area table (LP2). The map is the seat's: a lane with no row is unmapped, and that row is always there. The ids hold area keys, never a lane id.
const areaRows = areaRollup(lanes.map((l) => ({ area: l.area, state: l.state, ask_day: l.ask_day, has_done_when: l.has_done_when ? 'y' : 'n', has_next: l.has_next })));
for (const r of areaRows) {
  for (const k of ['open', 'in_work', 'blocked', 'asks', 'no_done_when', 'no_next', 'next_unchecked']) put(`area.${r.area}.${k}`, r[k]);
}
// Board hygiene totals (the sums of the area rows) and the program cells the page reads.
for (const k of ['no_done_when', 'no_next', 'next_unchecked']) put(`board.${k}`, areaRows.reduce((s, r) => s + r[k], 0));
put('area.map_file', AREAS ? 1 : 0); put('area.stale_rows', staleMapRows(AREAS, new Set(raw.map((l) => l.id))));
put('alert.count', [goIdle, idleHeld.length, oldAsks.length, unbandedOld.length].filter(Boolean).length);
// Never-started grid: open lanes no session claimed, by goal and band.
let gridMax = 0;
for (const p of projects) for (const b of ['P0', 'P1', 'P2', '']) {
  const n = openL.filter((l) => l.project === p.key && l.band === b && l.never_claimed).length;
  if (n) { put(`grid.${p.key}.${b || 'none'}`, n); gridMax = Math.max(gridMax, n); }
}
put('grid.max', gridMax);
// Program (review engine) state.
put('prog.go', program.go ? 1 : 0, program.go ? 'GO' : 'HOLD');
put('prog.lanes', program.counts.lanes); put('prog.parked', isParked(mapText) ? 1 : 0);
put('prog.in_work', (bs.active ?? 0) + (bs.review ?? 0)); put('prog.ready', bs.ready ?? 0); put('prog.blocked', bs.blocked ?? 0);
put('prog.done', bs.done ?? 0); put('prog.planned', (bs.backlog ?? 0) + (bs.ready ?? 0)); put('prog.open', program.counts.lanes - (bs.done ?? 0));
put('prog.units_used', program.cap?.used ?? ''); put('prog.units_cap', program.cap?.limit ?? '');
put('prog.dp_open', program.nextDecisionPoint?.open?.length ?? '', clean(program.nextDecisionPoint?.id ?? '', 20));

// ---- goals ----------------------------------------------------------------------------------------------------------------------------------
const ORDER = ['review-engine', 'lane-board', 'agentic-os-bridge', 'coordination', 'guard-hardening', 'pr-flow', 'toolchain-gates', 'memory-and-skills', 'trex', 'unassigned'];
const goals = ORDER.map((k) => projects.find((p) => p.key === k)).filter(Boolean).concat(projects.filter((p) => !ORDER.includes(p.key))).map((p, i) => {
  const mine = lanes.filter((l) => l.project === p.key); const open = mine.filter((l) => l.state !== 'done');
  const finish = String(p.terminal_lanes ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const replaced = finish.filter((f) => REPLACED.has(f));
  const gates = gateList.filter((g) => replaced.includes(g.finish));
  const gatesDone = gates.filter((g) => laneById.get(g.id)?.state === 'done').length;
  const fDone = Number(p.terminal_done) || 0, fTotal = Number(p.terminal_total) || 0;
  const c = (w, off, f) => mine.filter((l) => inWin(l[f], w, off)).length;
  const net = (w) => (c(w, 0, 'done_day') - c(w, 0, 'created_day')) / (w / 7);
  const parkedL = open.filter((l) => l.on_2027_list === 'y'), activeL = open.filter((l) => l.on_2027_list !== 'y');
  const inState = (...s) => activeL.filter((l) => s.includes(l.state)).length;
  const { code, status, why } = goalStatus({ closedDay: RULE_OF.get(p.key)?.closed_day, parkedProject: !!p.parked,mapParked: p.key === 'review-engine' && isParked(mapText), replaced: replaced.length, gates: gates.length, fDone, fTotal, open: open.length, onList: parkedL.length });
  const net14w = net(14);
  const dropped = mine.filter((l) => l.state === 'done' && l.dropped).length;
  return {
    key: p.key, ord: i + 1, name: clean(p.name.replace(' (parked)', ''), 60), status, code, why, proposed: !!p.proposed, parked: !!p.parked,
    finish_done: fDone, finish_total: fTotal, gates_done: gatesDone, gates_total: gates.length,
    created: mine.length, done: mine.length - open.length, open: open.length, pct: Math.round((100 * (mine.length - open.length)) / Math.max(1, mine.length)),
    built: mine.length - open.length - dropped, dropped,
    // The state parts do not overlap: parked lanes and the master card stand apart from in work, ready, backlog and blocked.
    inwork: inState('held', 'active'), ready: inState('ready'), backlog: inState('backlog'), blocked: inState('blocked'),
    held: inState('held'), on_list: parkedL.length, master: inState('master'),
    asks: open.filter((l) => l.ask_day).length, done7: c(LIMITS.done_tab_days, 0, 'done_day'), created14: c(14, 0, 'created_day'), done14: c(14, 0, 'done_day'),
    growing: c(14, 0, 'created_day') > c(14, 0, 'done_day'), never: open.filter((l) => l.never_claimed).length,
    net7w: r1(net(7)), net14w: r1(net14w), net28w: r1(net(28)),
    weeks_left: weeksLeft({ code, left: activeL.length, net14w }),
    gap_nodw: activeL.filter((l) => ['ready', 'held', 'active'].includes(l.state) && !l.has_done_when).length,
    gap_noask: activeL.filter((l) => l.state === 'blocked' && !l.ask_day).length, gap_noband: activeL.filter((l) => !l.band).length,
    program_done: p.key === 'review-engine' ? (bs.done ?? 0) : '', program_open: p.key === 'review-engine' ? program.counts.lanes - (bs.done ?? 0) : '',
    goal: clean(p.goal, CUT_GOAL), next_goal: clean(nextGoal(RULE_OF.get(p.key), laneById), CUT_GOAL),
  };
});
const tallies = goalTallies(goals);
for (const [k, v] of Object.entries(tallies)) put(`goals.${k}`, v);

// Finish lanes and gates, one row each.
const finishRows = [];
for (const p of projects) for (const f of String(p.terminal_lanes ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  const ln = laneById.get(f); const rep = REPLACED.has(f);
  // A dropped finish lane still counts as done on the board (a done-when may allow it), so the row says that it was dropped.
  const note = ln?.dropped ? 'dropped, not built' : rep ? 'replaced in the map' : '';
  finishRows.push({ goal: p.key, kind: 'finish', k: ln ? kOf.get(f) : `x${keyOf(finishRows.length)}`, lane: clean(f, 60), state: ln ? rowState(ln, dstate(ln)) : 'not on board', note, wave: '', deps_done: '', deps_total: '', deps_blocked: '', deps_inwork: '' });
}
for (const g of gateList) {
  const dp = gateDeps(g.deps, laneById, dstate);
  const ln = laneById.get(g.id);
  finishRows.push({ goal: goalOfFinish(projects, g.finish), kind: 'gate', k: kOf.get(g.id) ?? '', lane: clean(g.id, 60),
    state: ln ? rowState(ln, dstate(ln)) : '', note: clean(g.label, 60), wave: g.wave, deps_done: dp.done, deps_total: dp.total,
    deps_blocked: dp.blocked, deps_inwork: dp.inwork });
}

// Lanes created and closed per day of the lane era and per goal (the page builds burn-up, weekly bars and lens counts from it).
const daily = [];
for (let n = dayNo(HSTART); n <= T; n++) {
  const d = dayOf(n);
  for (const p of projects) {
    const cr = lanes.filter((l) => l.project === p.key && l.created_day === d).length, cl = doneL.filter((l) => l.project === p.key && l.done_day === d).length;
    if (cr || cl) daily.push({ day: d, goal: p.key, created: cr, closed: cl });
  }
}

// Lanes closed per week and goal, 5 weeks back from the last full day; goal "_all" holds the week total.
const weekly = [];
for (const { to, from } of weekWindows(T - 1, dayNo(HSTART), 5)) {
  const inWk = (l) => l.done_day && dayNo(l.done_day) >= from && dayNo(l.done_day) <= to;
  for (const p of projects) weekly.push({ key: `${dayOf(to)}~${p.key}`, week_end: dayOf(to), week_start: dayOf(from), goal: p.key, closed: doneL.filter((l) => l.project === p.key && inWk(l)).length });
  weekly.push({ key: `${dayOf(to)}~_all`, week_end: dayOf(to), week_start: dayOf(from), goal: '_all', closed: doneL.filter(inWk).length });
}

// Waves.
const firstOpen = program.waves.find((w) => w.done < w.lanes)?.wave;
const waves = program.waves.map((w) => {
  const mine = lanes.filter((l) => l.wave === w.wave);
  return { wave: w.wave, done: w.done, in_work: w.inWork, blocked: w.blocked, rest: Math.max(0, w.lanes - w.done - w.inWork - w.blocked), size: w.lanes,
    needs_dave: mine.filter((l) => l.ask_day).length, held: mine.filter((l) => l.state === 'held').length,
    phase: w.done >= w.lanes ? 'done' : w.wave === firstOpen ? 'now' : 'waiting', gate: gateList.filter((g) => g.wave === w.wave).map((g) => clean(g.label, 40)).join('; ') };
});

// ---- upgrades (the upgrades-status builder, fed the same read-only inputs its main() reads) -------------------------------------------
let upgrades = [];
let upgNotChecked = [];
let m0 = null;
try {
  const board = (() => { try { return JSON.parse(run(process.execPath, [LANE_SHIM, 'board', '--json'])); } catch { return null; } })();
  const roadmap = (() => { try { return run('git', ['show', `${REF}:ROADMAP.md`]); } catch { return null; } })();
  const brief = (() => { try { return readFileSync(join(ROOT, '.claudedocs', 'agentic-os-redesign', '10-rethink-brief.md'), 'utf8'); } catch { return null; } })();
  const built = buildUpgradesPage({ now: new Date(), program, board, roadmap, roadmapDate: null, brief, ids: IDS });
  const m = built.model; m0 = m; upgNotChecked = built.notChecked;
  if (m.program) upgrades.push({ section: 'program', ord: 1, item: 'Review engine program', priority: '', planned: (m.program.byState.backlog ?? 0) + (m.program.byState.ready ?? 0), in_work: (m.program.byState.active ?? 0) + (m.program.byState.review ?? 0), blocked: m.program.byState.blocked ?? 0, done: m.program.byState.done ?? 0 });
  (m.tracks ?? []).filter((t) => t.track !== 'reminders').forEach((t, i) => upgrades.push({ section: 'track', ord: i + 1, item: clean(t.track, 60), priority: '', planned: t.planned, in_work: t.inWork, blocked: t.blocked, done: '' }));
  (m.roadmap ?? []).filter((r) => !/\bCLOSED\b/.test(r.title)).forEach((r, i) => upgrades.push({ section: 'roadmap', ord: i + 1, item: clean(r.title, 100), priority: r.priority, planned: '', in_work: '', blocked: '', done: '' }));
  (m.phases ?? []).forEach((r, i) => upgrades.push({ section: 'phase', ord: i + 1, item: clean(r.title, 100), priority: '', planned: '', in_work: '', blocked: '', done: '' }));
} catch { upgNotChecked = ['review engine program', 'lane board', 'roadmap planned items', 'redesign brief']; }
put('upg.sources', 4);
put('upg.not_checked', upgNotChecked.length, upgNotChecked.join(', '));
put('upg.roadmap_n', upgrades.filter((u) => u.section === 'roadmap').length);
put('upg.roadmap_closed', (m0?.roadmap ?? []).filter((r) => /\bCLOSED\b/.test(r.title)).length);
put('upg.phase_n', upgrades.filter((u) => u.section === 'phase').length);

// ---- freshness ------------------------------------------------------------------------------------------------------------------------------
// Times to the second: a 3-digit millisecond run can collide with a listed number.
const noMs = (iso) => new Date(iso).toISOString().slice(0, 19) + 'Z';
const builtAt = noMs(CLOCK.ms); // the run's one clock (facts.asof), not this script's own read of the clock
const freshness = [{ exported_at: noMs(meta.exported_at), export_shown: stamp(meta.exported_at), program_shown: stamp(programReadAt), built_shown: stamp(builtAt),
  ref: REF_NAME, today: TODAY, window_end: dayOf(T - 1), lane_era_day: HSTART, lane_era_from: nice(HSTART), history_from: nice(HISTORY_FROM), reminders_out: remindersOut, stale_after_h: meta.stale_after_hours }];

// ---- write ----------------------------------------------------------------------------------------------------------------------------------
const LANE_COLS = ['k', 'lane', 'title', 'project', 'band', 'state', 'rank', 'created_day', 'age_d', 'first_claim_day', 'never_claimed', 'last_work_day', 'idle_d', 'lease_live', 'goal', 'ask_day', 'ask_age_d', 'has_done_when', 'terminal', 'claims', 'reassigned_n', 'done_day', 'first_claim_at', 'done_at', 'wave', 'gate_path', 'waits_on', 'waits_on_n', 'area', 'has_next', 'has_waits_on', 'on_2027_list'];
const STALE_H = staleAfterHours(meta); // the export's own limit (meta.stale_after_hours), not a typed 36
const DATASETS = {
  lanes: { cols: LANE_COLS, rows: lanes, title: 'Lanes of the board', description: 'One row per lane of the continuous-claude lane board, reminder lanes left out. Titles are masked and cut. k is a key in created order.' },
  claims: { cols: ['k', 'day', 'how', 'by', 'reassigned'], rows: claimRows, title: 'Claims and placements', description: 'One row per claim, reclaim or placement in Now or Next. "by" is only session or owner: the export holds no session name.' },
  goals: { cols: ['key', 'ord', 'name', 'status', 'code', 'why', 'proposed', 'parked', 'finish_done', 'finish_total', 'gates_done', 'gates_total', 'created', 'done', 'open', 'pct', 'inwork', 'ready', 'backlog', 'blocked', 'asks', 'done7', 'created14', 'done14', 'growing', 'never', 'net7w', 'net14w', 'net28w', 'weeks_left', 'gap_nodw', 'gap_noask', 'gap_noband', 'program_done', 'program_open', 'goal', 'next_goal', 'built', 'dropped', 'held', 'on_list', 'master'], rows: goals, title: 'Project goals', description: 'One row per project goal with the status rule applied (a finish lane the map replaced is not met). Net pace is lanes per week.' },
  finish: { cols: ['goal', 'kind', 'k', 'lane', 'state', 'note', 'wave', 'deps_done', 'deps_total', 'deps_blocked', 'deps_inwork'], rows: finishRows, title: 'Finish lanes and gates', description: 'Finish lanes of each goal, and the gates that replace a finish lane, with their dependency lanes done of total.' },
  rollup: { cols: ['id', 'value', 'text'], rows: roll, title: 'Counts', description: 'Every count the page prints that is not a row cell: board counts, alerts, the 1, 7 and 14 day windows against the window before each, the never-started grid, lens stats, the review engine program state, the fixed limits and the upgrades source check. A cell the listed-id scan would count is left blank.' },
  history: { cols: ['day', 'commits', 'prs', 'closed', 'created', 'claims', 'reclaims', 'placements', 'open_eod', 'lv_prs', 'lv_commits', 'lv_closed'], rows: history, title: 'Daily history', description: 'Per Chicago day since 9 Jan: commits on main, pull requests merged on main (first-parent merges of fork pull requests), and lane counts of the lane board (empty before it): lanes closed and created, session claims and reclaims, owner placements, open lanes at the end of the day. lv_ columns are each series heat level (0 to 4, quartiles of active days). A cell the listed-id scan would count is left blank.' },
  weekly: { cols: ['key', 'week_end', 'week_start', 'goal', 'closed'], rows: weekly, title: 'Lanes closed per week', description: 'Lanes closed per goal in each of the last 5 weeks, counted back from the last full day; goal "_all" is the week total.' },
  daily: { cols: ['day', 'goal', 'created', 'closed'], rows: daily, title: 'Lanes per day and goal', description: 'Per day of the lane era and goal: lanes created and lanes closed that day (a reopened lane counts at its last close). Days with neither are left out.' },
  waves: { cols: ['wave', 'done', 'in_work', 'blocked', 'rest', 'size', 'needs_dave', 'held', 'phase', 'gate'], rows: waves, title: 'Review engine waves', description: 'Per wave of the review engine map: lanes done, in work, blocked and the rest, from program.mjs status.' },
  upgrades: { cols: ['section', 'ord', 'item', 'priority', 'planned', 'in_work', 'blocked', 'done'], rows: upgrades, title: 'Planned upgrades', description: 'The CCv3 Upgrades page as rows: the review engine program, other tracks (open lanes), roadmap planned items and plan phases.' },
  freshness: { cols: Object.keys(freshness[0]), rows: freshness, title: 'Freshness', description: 'When each source was read, and the counting base.' },
};
// The look: purple series, slate ground, orange highlight, pinkish red critical.
const look = {
  system: { name: 'CCv3 slate violet' },
  dark: { ground: '#0F172A', card: '#1E293B', text: '#E2E8F0', muted: '#94A3B8', border: '#334155', good: '#A78BFA', warning: '#FB923C', bad: '#FB5A7E', charts: ['#A78BFA', '#5B45C9', '#E2D9FF', '#8B9CC0', '#7E63E8'] },
  light: { ground: '#F6F5FB', card: '#FFFFFF', text: '#1E1B2E', muted: '#575470', border: '#DDD8EA', good: '#6D28D9', warning: '#C2410C', bad: '#D61F4F', charts: ['#6D28D9', '#B49CF7', '#33206E', '#64748B', '#8B5CF6'] },
  corners: '10px',
};
// Every output is built in memory and counted first; nothing is written when a listed id is left (fail closed).
const out = new Map();
const written = [];
for (const [id, d] of Object.entries(DATASETS)) {
  const text = csv(id, d.cols, d.rows);
  out.set(join('data', `${id}.csv`), text);
  written.push({ id, rows: d.rows.length, bytes: Buffer.byteLength(text), cols: d.cols.length });
  // The stamp is the export time, not the build time: the page must show how old the data is.
  const doc = { title: d.title, description: d.description, source: { kind: 'file', url: `__BLOB_${id}__`, name: `${id}.csv`, format: 'csv' }, staleAfterHours: STALE_H, updated: { at: noMs(meta.exported_at), by: runName(CLOCK) } };
  out.set(`datasets-${id}.json`, `${JSON.stringify(doc, null, 2)}\n`);
}
// The names (never the values) of the cells the listed-id scan blanked: reconcile.mjs fails a blank cell that is not on this list.
out.set('held.json', `${JSON.stringify([...dropped.keys()], null, 2)}\n`);
out.set('dash-look.json', `${JSON.stringify(look, null, 2)}\n`);
out.set('dash-meta.json', `${JSON.stringify({ title: 'CCv3 Lane Progress', lang: 'en' }, null, 2)}\n`);
// The page: page-src.html with page-css.css in its one style block and page-script.js after the markup.
// Phase 1 builds the data only. The page code (page-src.html, page-css.css, page-script.js) is the phase 3 card and is not in the repo: it is never re-uploaded here.
const pageParts = ['page-src.html', 'page-css.css', 'page-script.js'].map((f) => join(HERE, f));
const page = pageParts.every((f) => existsSync(f))
  ? readFileSync(pageParts[0], 'utf8').replace('/*@CSS@*/', () => readFileSync(pageParts[1], 'utf8').trim()).replace('/*@SCRIPT@*/', () => readFileSync(pageParts[2], 'utf8').trim())
  : '';
let left = 0;
for (const [rel, text] of out) { const n = cellHits(text); if (n) console.error(`hits ${n} in ${rel}`); left += n; }
if (left > 0) { console.error('build-v2: listed ids left in the output; nothing written, nothing may upload'); process.exit(3); }
mkdirSync(join(OUT, 'data'), { recursive: true });
for (const [rel, text] of out) writeFileSync(join(OUT, rel), text);
if (dropped.size) console.log(`cells left blank (listed-value collision): ${[...dropped].map(([k, n]) => `${k} x${n}`).join(', ')}`); else console.log('cells left blank (listed-value collision): none');
const FIRST_SCREEN = ['board.lanes', 'board.done', 'board.open'];
const heldFirst = [...dropped.keys()].filter((k) => k.startsWith('rollup.') && FIRST_SCREEN.some((n) => k.includes(`[${n}]`)));
if (heldFirst.length) console.log(`FIRST SCREEN HELD BACK: ${heldFirst.join(', ')}`);
for (const w of written) console.log(`${w.id.padEnd(10)} rows ${String(w.rows).padStart(4)}  cols ${String(w.cols).padStart(2)}  bytes ${String(w.bytes).padStart(7)}`);
console.log(`page bytes ${Buffer.byteLength(page)}; masked ${maskedN}; listed ids left 0; reminders left out ${remindersOut}; export ${stamp(meta.exported_at)}; upgrades not checked ${upgNotChecked.length}`);

#!/usr/bin/env node
/**
 * seat-assign.mjs (card coord-seat-assign): pick a card for a builder, send the claim word, and write the file the Builders tab reads.
 *
 *   node scripts/coordination/seat-assign.mjs pick [--for NAME]      list the lanes that fit, in the shared order, and why each other lane was dropped
 *   node scripts/coordination/seat-assign.mjs word --to NAME --lane LANE   send the claim word (send-word.mjs) and write one assign row (seat-facts)
 *   node scripts/coordination/seat-assign.mjs view [--json]          one row per live holder session; writes ~/.claude/state/seat-view/builders.json
 *
 * It claims, adds, bands, seeds and releases nothing: the builder claims, and a new card or a band is Dave's tap. It reads the board through
 * `lane.mjs board --json`, the review-engine map through `program.mjs ready --as NAME --json`, and the queue snapshot (seat-view/snapshot.json)
 * that seat-exceptions.mjs writes. Child processes only: no import of lane.mjs or program.mjs.
 *
 * heartbeat is "live" when the board peers list the session (active in the last 5 minutes), else "quiet": a builder inside a long pre-pr is quiet, not gone.
 * builders.json holds named fields only (name, board, lane, otherLanes, title, band, step, age, wait, heartbeat, openTaps) plus the top-level
 * generatedAt and schemaVersion. It never holds a lane note, a scope, a message or a "working on" text. scan-listed.mjs reads the exact text
 * before the write; a hit, or a scan that cannot run, stops the write (exit 1) and leaves no file.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareLanes } from './lane-sort.mjs';

export const SCHEMA_VERSION = 1;
export const BOARD_KEY = 'continuous-claude';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const SNAPSHOT_MAX_MIN = 30; // an older snapshot is "not checked": the page would show a stale step as fact
const NEW_CARD_BAND = 'P2';

// ---------------- pure: paths and overlap ----------------

/** The backticked tokens of a scope that look like a path (a "/" or a file extension). Ids and flags are not paths. An empty list is "prose". */
export function pathsOf(scope) {
  const out = [];
  for (const m of String(scope ?? '').matchAll(/`([^`\s]+)`/g)) {
    let t = m[1].replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    if (t.startsWith('-')) continue;
    if (!(t.includes('/') || /\.[A-Za-z0-9]{1,6}$/.test(t))) continue;
    // A glob names the folder before its first wildcard: `a/b/*.mjs` is the folder a/b. A glob with no folder names nothing we can compare.
    const g = t.search(/[*?[{]/);
    if (g >= 0) t = t.slice(0, g).replace(/[^/]*$/, '');
    t = t.replace(/\/+$/, '');
    if (t) out.push(t);
  }
  return out;
}

const norm = (p) => p.replace(/\/+$/, '').toLowerCase();
const base = (p) => p.slice(p.lastIndexOf('/') + 1);
/**
 * Two paths overlap when they are equal or one is a folder that holds the other. A bare file name (no folder) matches any path that ends in it:
 * the scope did not say which folder, so the safe answer is "overlap".
 */
const pathsTouch = (a, b) => {
  const x = norm(a); const y = norm(b);
  if (!x.includes('/') || !y.includes('/')) return base(x) === base(y);
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
};
/** The first pair of paths of two lists that overlap: the path of the second list (the one already held), or null. */
function overlapOf(mine, theirs) {
  for (const p of mine) for (const q of theirs) if (pathsTouch(p, q)) return p.length >= q.length ? p : q;
  return null;
}

// ---------------- pure: the pick ----------------

const isHeld = (l) => Boolean(l.owner_session_id) && l.state !== 'done';
const isRe = (l) => l.id.startsWith('re-');

/**
 * pickOf({ lanes, programReady, memory, builders }) -> { picks, dropped, lines }.
 * lanes: board rows. programReady: the ids that `program.mjs ready` names for the builder, or null when it could not be read.
 * A pick is a lane with no holder, not done or blocked, no open wait and no path in common with a held lane or an earlier pick.
 * A lane whose scope names no path prints "overlap unknown", never "overlap none".
 */
export function pickOf({ lanes, programReady = null, memory = null, builders = null }) {
  const heldLanes = lanes.filter(isHeld);
  const taken = heldLanes.map((l) => ({ id: l.id, paths: pathsOf(l.scope) })).filter((t) => t.paths.length);
  // A held lane that names no path may own any file: every pick is then "overlap unknown", never "none".
  const proseHeld = [...new Set(heldLanes.filter((l) => pathsOf(l.scope).length === 0).map((l) => l.id))];
  const open = lanes.filter((l) => !isHeld(l) && l.state !== 'done' && l.state !== 'blocked' && l.track !== 'reminders').sort(compareLanes);
  const picks = []; const dropped = []; const lines = [];
  if (programReady === null && open.some(isRe)) lines.push('not checked: program.mjs ready could not be read; every re- lane is dropped');
  for (const l of open) {
    if (isRe(l) && !(programReady ?? []).includes(l.id)) {
      if (programReady !== null) dropped.push({ id: l.id, reason: 'not ready' });
      lines.push(programReady === null ? `DROP ${l.id}: re- lane, program.mjs ready not checked` : `DROP ${l.id}: not ready in the review-engine map`);
      continue;
    }
    // No waits_on field: the board ran without the dependency table. "No waits" is not known, so the lane is not offered.
    if (!('waits_on' in l)) { dropped.push({ id: l.id, reason: 'waits not checked' }); lines.push(`DROP ${l.id}: waits not checked (the board gave no waits_on)`); continue; }
    const waits = l.waits_on ?? [];
    if (waits.length) { dropped.push({ id: l.id, reason: 'waits' }); lines.push(`DROP ${l.id}: waits on ${waits.join(', ')}`); continue; }
    const paths = pathsOf(l.scope);
    const clash = paths.length ? taken.map((t) => ({ t, p: overlapOf(paths, t.paths) })).find((x) => x.p) : null;
    if (clash) { dropped.push({ id: l.id, reason: 'overlap' }); lines.push(`DROP ${l.id}: overlaps ${clash.t.id} on ${clash.p}`); continue; }
    const known = paths.length > 0 && proseHeld.length === 0;
    picks.push({ id: l.id, title: l.title, band: l.band ?? null, overlap: known ? 'none' : `unknown${proseHeld.length && paths.length ? ` (held prose scope: ${proseHeld.slice(0, 3).join(', ')}${proseHeld.length > 3 ? ', ...' : ''})` : ''}` });
    if (paths.length) taken.push({ id: l.id, paths });
  }
  const out = [];
  for (const p of picks) out.push(`PICK ${p.id} [${p.band ?? '--'}] ${p.title} | overlap ${p.overlap}`);
  out.push(...lines);
  if (!picks.length) out.push(`NO FIT: no lane fits. Ask Dave for a new card (a new card is Dave's tap) with a band: recommended band ${NEW_CARD_BAND}. Name the goal, the files it owns and the lanes it waits on.`);
  const m = memory ?? {};
  out.push(`free ${m.freeGB ?? 'not checked'} GB, heavy runs ${m.heavyRuns ?? 'not checked'}, builders ${builders ?? 'not checked'}`);
  return { picks, dropped, lines: out };
}

// ---------------- pure: the view ----------------

const sid8 = (id) => String(id).slice(0, 8);
const ageMin = (nowMs, iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? Math.max(0, Math.round((nowMs - t) / 60_000)) : null; };

/**
 * buildersOf({ board, snapshot, nowMs, boardKey }) -> the builders.json object. One row per holder session: its first lane in the shared
 * order, and the count of its other lanes. Only named fields are copied. step, wait and openTaps are null (not checked) without a fresh snapshot.
 */
export function buildersOf({ board, snapshot = null, nowMs, boardKey = BOARD_KEY }) {
  const lanes = (board?.lanes ?? []).filter(isHeld).sort(compareLanes);
  const live = new Set((board?.peers ?? []).map((p) => p.id));
  const snapOk = snapshot && ageMin(nowMs, snapshot.exportedAt) !== null && ageMin(nowMs, snapshot.exportedAt) <= SNAPSHOT_MAX_MIN;
  const bySession = new Map();
  for (const l of lanes) { if (!bySession.has(l.owner_session_id)) bySession.set(l.owner_session_id, []); bySession.get(l.owner_session_id).push(l); }
  const rows = [...bySession.entries()].map(([sid, mine]) => {
    const l = mine[0];
    const s = snapOk ? (snapshot.builders ?? []).find((b) => b.lane === l.id) ?? null : null;
    const step = !snapOk ? null : !s ? 'none' : s.openRun ? 'run' : s.lastFact?.kind ?? 'none';
    return {
      name: `${l.owner_name ?? 'session'} #${sid8(sid)}`, board: boardKey, lane: l.id, otherLanes: mine.length - 1, title: l.title, band: l.band ?? null,
      step, age: ageMin(nowMs, l.claimed_at), wait: snapOk ? s?.waitsOnAgeMin ?? null : null, heartbeat: live.has(sid) ? 'live' : 'quiet',
      openTaps: snapOk ? s?.taps ?? 0 : null,
    };
  });
  return { schemaVersion: SCHEMA_VERSION, generatedAt: new Date(nowMs).toISOString(), builders: rows };
}

// ---------------- commands (every input is a seam) ----------------

const defaultDir = () => path.join(os.homedir(), '.claude', 'state', 'seat-view');

/** The count of distinct sessions that hold an open lane, read straight off the raw board lanes (not off the builders rows). */
export function holdersOf(lanes) {
  const ids = new Set();
  for (const l of lanes ?? []) if (l && l.owner_session_id && l.state !== 'done') ids.add(l.owner_session_id);
  return ids.size;
}

const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** On Windows a reader that holds builders.json makes the rename fail for a moment. Try up to 5 times, 50 ms apart; any other error stops at once. */
export async function renameWithRetry(from, to, deps = {}) {
  const renameFn = deps.renameFn ?? renameSync;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 1; ; i++) {
    try { return renameFn(from, to); } catch (err) {
      if (i >= 5 || !RENAME_RETRY_CODES.has(err?.code)) throw err;
      await sleep(50);
    }
  }
}

/** The arguments of the board read: --project only when a board key is given, so the board follows the caller's key and not the folder. */
export const boardArgs = (project) => ['board', '--json', ...(project ? ['--project', project] : [])];

/** pick: print the picks. A failed memory read never stops the picks: the memory line then says "not checked". */
export async function pickCmd(flags, deps) {
  const out = deps.out ?? ((l) => console.log(l));
  const lanes = deps.board?.lanes ?? [];
  const programReady = flags.name && deps.programReady ? deps.programReady(callerOf(deps.board, flags.name)) : null;
  let memory = null;
  try { memory = await (deps.memoryRead ?? realMemoryRead)(); } catch { memory = null; }
  const r = pickOf({ lanes, programReady, memory, builders: holdersOf(lanes) });
  for (const l of r.lines) out(l);
  return 0;
}

/** view: build, scan the exact text, then write by temp file and rename. A scan that hits or cannot run writes nothing. */
export async function viewCmd(flags, deps) {
  const nowMs = (deps.now ?? Date.now)();
  // The board JSON names its own board (`board`); the default key is the last resort.
  const obj = buildersOf({ board: deps.board, snapshot: deps.snapshot ?? null, nowMs, boardKey: deps.board?.board ?? deps.boardKey ?? BOARD_KEY });
  const text = `${JSON.stringify(obj, null, 2)}\n`;
  const out = deps.out ?? ((l) => console.log(l));
  const scan = (deps.scan ?? realScan)(text);
  if (scan.code !== 0) { out(scan.code === 1 ? 'seat-assign: the scan found a listed id in builders.json; nothing was written' : 'seat-assign: the scan could not run; nothing was written'); return 1; }
  const dir = deps.dir ?? defaultDir();
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'builders.json');
  const tmp = `${file}.${process.pid}.tmp`;
  try { writeFileSync(tmp, text); await renameWithRetry(tmp, file, deps); } catch (err) { rmSync(tmp, { force: true }); out(`seat-assign: cannot write builders.json: ${err.message}`); return 1; }
  // The count of holders comes from its own pass over the raw board (deps.holders), not from the set the rows came from: the same set would always say N of N.
  const holders = (deps.holders ?? (() => holdersOf(deps.board?.lanes)))();
  if (flags.json) out(text.trimEnd());
  else for (const b of obj.builders) out(`${b.name} | ${b.lane}${b.otherLanes ? ` +${b.otherLanes}` : ''} [${b.band ?? '--'}] step ${b.step ?? 'not checked'} age ${b.age ?? '?'}m wait ${b.wait ?? '-'} ${b.heartbeat} taps ${b.openTaps ?? 'not checked'}`);
  out(`${obj.builders.length} of ${holders} holders shown (${file}). live: listed by the board peers; quiet means no activity in 5 minutes (a builder inside a long pre-pr is quiet, not gone).`);
  return 0;
}

/** word: refuse a lane that is held, done, blocked, unknown or waiting; fill the template; send once; write one assign row after the send. */
export async function wordCmd(flags, deps) {
  const err = deps.err ?? ((l) => console.error(l));
  const l = (deps.lanes ?? []).find((x) => x.id === flags.laneId);
  if (!l) { err(`seat-assign: no lane ${flags.laneId} on the board`); return 1; }
  if (isHeld(l)) { err(`seat-assign: ${l.id} is held; nothing sent`); return 1; }
  if (l.state === 'done' || l.state === 'blocked') { err(`seat-assign: ${l.id} is ${l.state}; nothing sent`); return 1; }
  if (!('waits_on' in l)) { err(`seat-assign: ${l.id} waits not checked (the board gave no waits_on); nothing sent`); return 1; }
  if ((l.waits_on ?? []).length) { err(`seat-assign: ${l.id} waits on ${l.waits_on.join(', ')}; nothing sent`); return 1; }
  const tpl = deps.template ?? readFileSync(path.join(HERE, 'words', 'assign.txt'), 'utf8');
  const paths = pathsOf(l.scope);
  const fill = { LANE: l.id, TITLE: l.title, PATHS: paths.length ? paths.join(', ') : 'none named in the scope: read it', DONE_WHEN: l.done_when ?? 'read the lane scope',
    WAITS_ON: 'none', CLAIM: `node C:/Users/dkhay/.claude/scripts/lane.mjs claim ${l.id}`, MS: `.claudedocs/coordination/milestones/${l.id}.md` };
  const text = tpl.replace(/\{([A-Z_]+)\}/g, (m, k) => (k in fill ? fill[k] : m));
  const dir = deps.tempDir ?? mkdtempSync(path.join(os.tmpdir(), 'seat-assign-'));
  const file = path.join(dir, `assign-${l.id}.txt`);
  writeFileSync(file, text);
  const sent = (deps.send ?? realSend)({ file, to: flags.to, lane: flags.fromLane ?? 're-program', log: fill.MS });
  rmSync(file, { force: true });
  if (sent.code !== 0) { err(`seat-assign: the word was not sent (send-word exit ${sent.code}); no assign row written`); return 1; }
  const head = (deps.mainHead ?? realMainHead)();
  try {
    await (deps.writeRow ?? realWriteRow)({ kind: 'assign', lane: l.id, head, files: paths, result: 'PASS', facts: { to: flags.to, band: l.band ?? null }, writer: 'seat-assign word' });
  } catch (e) {
    err(`seat-assign: the word was sent, but the assign row was NOT written (assign row NOT written: ${e.message})`);
    return 1;
  }
  (deps.out ?? ((x) => console.log(x)))(`WORD SENT ${l.id} to ${flags.to}; one assign row written`);
  return 0;
}

// ---------------- real inputs (child processes) ----------------

const laneCli = () => path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
function runNode(args, opts = {}) {
  return spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, ...opts });
}
function realBoard(project = null) {
  const r = runNode([laneCli(), ...boardArgs(project)]);
  if (r.status !== 0) throw new Error('the board could not be read (lane.mjs board --json)');
  return JSON.parse(r.stdout);
}
/** The ids `program.mjs ready --as NAME` names, or null when it cannot be read. It runs only from the primary checkout (live mode). */
function realProgramReady(caller) {
  const primary = realPrimary();
  const r = runNode([path.join(primary, 'scripts', 'review-engine', 'program.mjs'), 'ready', '--as', caller, '--json'], { cwd: primary });
  return r.status === 0 || r.status === 1 ? readyIdsOf(r.stdout) : null;
}

/** The ids of `program.mjs ready --json` output: [] when no lane is ready, null for a refusal ({ok:false}) or text that is not JSON. */
export function readyIdsOf(stdout) {
  try {
    const j = JSON.parse(stdout);
    if (!j || j.ok === false) return null;
    const ready = j.ready ? (Array.isArray(j.ready) ? j.ready : [j.ready]) : [];
    return ready.map((x) => x.id);
  } catch { return null; }
}

/** program.mjs compares --as with the holder's session id. A builder name gives its session id (a lane it holds); an unknown name stays as typed. */
export function callerOf(board, name) {
  const l = (board?.lanes ?? []).find((x) => x.owner_name === name && x.owner_session_id);
  return l ? l.owner_session_id : name;
}
function realPrimary() {
  const r = spawnSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? path.dirname(r.stdout.trim()) : REPO;
}
function realMemoryRead() {
  let heavy = null;
  return import('./heavy-slot-sampler.mjs').then((s) => {
    try { heavy = s.heavyRuns({ lockDir: path.join(os.homedir(), '.claude', 'state', 'run-locks') }).length; } catch { heavy = null; }
    return { freeGB: Math.round((os.freemem() / 2 ** 30) * 10) / 10, heavyRuns: heavy };
  });
}
function realScan(text) {
  const r = runNode([path.join(HERE, 'scan-listed.mjs'), '--json', '-'], { input: text, cwd: realPrimary() });
  return { code: r.status ?? 2 };
}
function realSend({ file, to, lane, log }) {
  const r = runNode([path.join(HERE, 'send-word.mjs'), '--file', file, '--to', to, '--lane', lane, '--log', path.join(realPrimary(), log)], { stdio: ['ignore', 'inherit', 'inherit'] });
  return { code: r.status ?? 2 };
}
function realMainHead() {
  const r = spawnSync('git', ['-C', REPO, 'rev-parse', 'fork/main'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : '0'.repeat(40);
}
async function realWriteRow(row) { const { writeRow } = await import('./seat-facts.mjs'); return writeRow(row); }
function readSnapshot(dir) {
  try { return JSON.parse(readFileSync(path.join(dir, 'snapshot.json'), 'utf8')); } catch { return null; }
}

// ---------------- command line ----------------

const USAGE = 'usage: node scripts/coordination/seat-assign.mjs pick [--for NAME] | word --to NAME --lane LANE | view [--json]  (each takes --project KEY)';
function flagOf(argv, name) { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null; }
/** `--project KEY`: { value } (null when the flag is absent) or { error } when the flag has no key or a flag in its place. A silent null would read the default board. */
function projectOf(argv) {
  const i = argv.indexOf('--project');
  if (i < 0) return { value: null };
  return argv[i + 1] && !argv[i + 1].startsWith('--') ? { value: argv[i + 1] } : { error: true };
}

/** `deps` is a test seam: realBoard (the board reader), pick and view (merged into the deps of pickCmd and viewCmd), snapshot. */
export async function main(argv = process.argv.slice(2), deps = {}) {
  const [verb, ...rest] = argv;
  const boardOf = deps.realBoard ?? realBoard;
  try {
    const projectArg = projectOf(rest);
    if (projectArg.error) { console.error('seat-assign: --project needs a board key'); console.error(USAGE); return 2; }
    const project = projectArg.value;
    if (verb === 'pick') {
      const board = boardOf(project);
      return await pickCmd({ name: flagOf(rest, '--for') }, { board, programReady: realProgramReady, ...deps.pick });
    }
    if (verb === 'word') {
      const to = flagOf(rest, '--to'); const laneId = flagOf(rest, '--lane');
      if (!to || !laneId) { console.error(USAGE); return 2; }
      const board = boardOf(project);
      return await wordCmd({ to, laneId }, { lanes: board.lanes });
    }
    if (verb === 'view') {
      const board = boardOf(project);
      // The holders count is its own pass over the raw lanes of the SAME read: a second read after builders.json is written could fail and turn a good run into exit 1.
      return await viewCmd({ json: rest.includes('--json') }, { board, snapshot: deps.snapshot ?? readSnapshot(defaultDir()), holders: () => holdersOf(board.lanes), ...deps.view });
    }
  } catch (err) { console.error(`seat-assign: ${err.message}`); return 1; }
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && existsSync(process.argv[1]) && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) main().then((c) => process.exit(c));

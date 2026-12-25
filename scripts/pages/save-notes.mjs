/**
 * save-notes -- keep the notes of a /pages-update run where the Agentic OS home reads them (card pages-today-notes-file).
 *
 * /pages-update writes today-notes.json only in its run folder. The home reads a fixed path (apps/agentic-os pages-inputs.ts:
 * AGENTIC_OS_NOTES_FILE, else ~/.claude/state/pages/today-notes.json), so its Open taps group read "not checked". This script copies the notes
 * there after the build passed, and it checks them first with the build's own rules:
 *   - a clock time typed in a field stops the save (typedTimes of build-pages.mjs): every time on a page comes from the facts;
 *   - open_taps is a list of { text, recommendation? } objects, the shape scripts/pages/today-render.mjs reads, and asks is a map. A row may also hold
 *     id, kind, when and condition (openTapsProblem of today-render.mjs), and ends_after_hours, a length. The save turns the length into `until`,
 *     epoch milliseconds from its own clock: the model types no time, so a typed `until` is refused;
 *   - every string passes the listed-id mask (scrubDeep, readIdList): a listed id never reaches the file;
 *   - the file carries `day`, the day of the facts (facts.day.date). The model cannot set it: a typed day is replaced. The home reads notes
 *     as current only when their day equals the day of the facts it shows, so yesterday's taps never read as today's.
 * The write is atomic (temp file, then rename). On any failure the old file stays byte for byte.
 *
 *   - the bytes about to be saved pass the strict scan of every built page (scanText of scan-listed.mjs, gate 0, strict 0) before the rename.
 *
 * Usage: node scripts/pages/save-notes.mjs --notes <run>/today-notes.json --facts <run>/facts.json [--out <path>] [--root <primary checkout>]
 *   --out     an explicit path may be relative to the current folder. Without it the file is AGENTIC_OS_NOTES_FILE (absolute only) or
 *             ~/.claude/state/pages/today-notes.json.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readIdList } from '../coordination/board-mask.mjs';
import { loadLists, scanText } from '../coordination/scan-listed.mjs';
import { primaryRoot, scrubDeep, typedTimes, loadV1 } from './build-pages.mjs';
import { headlineProblems, openTapsProblem } from './today-render.mjs';
import { checkV1Notes, stampV1Notes } from './v1/v1-render.mjs';

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * The file the home reads. The env name is the one the app uses. The app resolves a relative value against apps/agentic-os and this script
 * against its own folder: two different files, so a relative value is refused. Returns { out } or { err }.
 */
export function defaultOut(env = process.env) {
  const named = env.AGENTIC_OS_NOTES_FILE;
  if (!named) return { out: path.join(os.homedir(), '.claude', 'state', 'pages', 'today-notes.json') };
  if (!path.isAbsolute(named)) return { err: 'save-notes: AGENTIC_OS_NOTES_FILE must be an absolute path (the app reads a relative one from its own folder, not from here)' };
  return { out: named };
}

/** A real calendar day written YYYY-MM-DD, nothing else. */
function isDay(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** One line for the first problem of the notes, or null. */
function shapeProblem(notes) {
  if (!isRecord(notes)) return 'the notes are not a JSON object';
  if (!Array.isArray(notes.open_taps)) return 'open_taps must be a list (an empty list is fine)';
  for (const [i, tap] of notes.open_taps.entries()) {
    if (!isRecord(tap) || typeof tap.text !== 'string' || tap.text.trim() === '') return `open_taps[${i}] must be an object with a text`;
    if (tap.recommendation !== undefined && typeof tap.recommendation !== 'string') return `open_taps[${i}].recommendation must be text`;
  }
  if (notes.asks !== undefined && !isRecord(notes.asks)) return 'asks must be an object of laneId: recommendation';
  return openTapsProblem(notes.open_taps);
}

/** An open tap with its typed length turned into the time when the row ends. A row with no length has no end. */
function withEnd(tap, nowMs) {
  const { ends_after_hours: hours, ...row } = tap;
  return hours === undefined ? row : { ...row, until: Math.round(nowMs + hours * 3_600_000) };
}

/**
 * One line for the first problem of notes.decisions, or null. The shape is { laneId: { action: "decide" | "none", text } }.
 * A key must be a lane with an ask row in the facts: a decision is about a flagged ask. A held session with no ask has nothing to decide
 * and the page would not show it, so it is refused like any other lane the board does not flag.
 */
function decisionsProblem(notes, facts) {
  if (notes.decisions === undefined) return null;
  if (!isRecord(notes.decisions)) return 'decisions must be an object of laneId: { action, text }';
  for (const [id, d] of Object.entries(notes.decisions)) {
    if (!isRecord(d) || !['decide', 'none'].includes(d.action) || typeof d.text !== 'string' || d.text.trim() === '') return `decisions[${id}] must be { action: "decide" or "none", text }`;
  }
  const board = isRecord(facts.board) ? facts.board : null;
  const ids = new Set((board?.asks?.rows || []).map((r) => r.id));
  const bad = Object.keys(notes.decisions).filter((k) => !ids.has(k));
  return bad.length ? `decisions: ${bad.join(', ')} not a lane ask on the board (a lane with an ask row in the facts is needed; no lane export means no decisions)` : null;
}

/**
 * Check the notes and save them. { notes, facts, out } are file paths; `ids` is the listed-id list (a test passes its own; a run reads it). `nowMs` is the
 * clock of the save: the end of a row with a typed length counts from it.
 * Returns { code: 0, out, taps, day, masked } or { code: 1, err }, err one line. Nothing is written on code 1.
 */
export function saveNotes({ notes: notesFile, facts: factsFile, out, ids, lists, root, env = process.env, v1 = null, nowMs = Date.now() }) {
  let notes; let facts;
  try { notes = readJson(notesFile); } catch { return { code: 1, err: 'save-notes: the notes file is missing or not JSON' }; }
  try { facts = readJson(factsFile); } catch { return { code: 1, err: 'save-notes: the facts file is missing or not JSON' }; }
  const day = isRecord(facts) && isRecord(facts.day) ? facts.day.date : undefined;
  if (!isDay(day)) return { code: 1, err: 'save-notes: the facts have no day (facts.day.date, YYYY-MM-DD): the notes could not be dated' };
  const problem = shapeProblem(notes);
  if (problem) return { code: 1, err: `save-notes: ${problem}` };
  const typed = typedTimes(notes);
  if (typed.length) return { code: 1, err: `save-notes: a clock time is typed in the notes (${typed.join(', ')}); the page takes times from the facts` };
  const decisions = decisionsProblem(notes, facts);
  if (decisions) return { code: 1, err: `save-notes: ${decisions}` };
  const headline = headlineProblems(notes, facts, v1);
  if (headline.length) return { code: 1, err: `save-notes: ${headline[0]}` };
  // An explicit `out` may be relative to the folder of the run; the environment value may not (see defaultOut).
  let named = { out };
  if (!out) named = defaultOut(env);
  if (named.err) return { code: 1, err: named.err };
  // The mask list and the scan lists: a test passes its own; a run reads both from the primary checkout (the scan needs the rubric set too).
  let scanLists = lists;
  let list = ids;
  try {
    if (scanLists === undefined && list === undefined) scanLists = loadLists(path.resolve(root || primaryRoot()));
    if (scanLists === undefined) scanLists = { listA: list, setB: new Set(), minInt: 7, hide: null };
    if (list === undefined) list = readIdList(path.resolve(root || primaryRoot()));
  } catch { return { code: 1, err: 'save-notes: the listed-id list could not be read; nothing saved' }; }
  // The facts clock stamps the notes. A typed as-of is replaced, like a typed day. It is stored as epoch milliseconds, a number with no clock
  // text, so a saved file that goes back into the build does not trip the typed-time check. A saved file with a row that has an end cannot be
  // saved again: `until` is refused as typed, and the seat types the length again, because the old length would start a second time.
  const stamped = { ...notes, open_taps: notes.open_taps.map((tap) => withEnd(tap, nowMs)), day };
  delete stamped.asof;
  const asofMs = isRecord(facts.asof) ? Date.parse(facts.asof.iso) : NaN;
  if (Number.isFinite(asofMs)) stamped.asof = asofMs;
  const scrubbed = scrubDeep(stamped, list);
  const target = path.resolve(named.out);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify(scrubbed.value, null, 2)}\n`);
    // The strict scan of every built page (gate 0, strict 0) runs on the bytes about to be saved, before the rename: a hit keeps the old file.
    const scan = scanText(fs.readFileSync(temp, 'utf8'), scanLists);
    if (scan.gate > 0 || scan.strict > 0) {
      fs.rmSync(temp, { force: true });
      return { code: 1, err: `save-notes: the strict scan found a listed id in the notes (gate ${scan.gate}, strict ${scan.strict}); nothing saved` };
    }
    fs.renameSync(temp, target);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    return { code: 1, err: `save-notes: could not write ${target}: ${e.code || 'error'}` };
  }
  return { code: 0, out: target, taps: notes.open_taps.length, day, masked: scrubbed.masked };
}

/**
 * The v1 notes branch (card pages-v1-join-count). { notes, data, facts, out } are file paths. Own branch: the today-notes path above is not used.
 * The clock-time rule is typedTimes, the same one as the today notes. The facts clock stamps evidence_at of every test. Returns { code: 0, out, tests }
 * or { code: 1, err }. Nothing is written on code 1.
 */
export function saveV1Notes({ notes: notesFile, data: dataFile, facts: factsFile, out, ids, lists, root }) {
  let notes; let data; let facts;
  try { notes = readJson(notesFile); } catch { return { code: 1, err: 'save-notes: the v1 notes file is missing or not JSON' }; }
  try { data = readJson(dataFile); } catch { return { code: 1, err: 'save-notes: the v1 data file is missing or not JSON' }; }
  try { facts = readJson(factsFile); } catch { return { code: 1, err: 'save-notes: the facts file is missing or not JSON' }; }
  if (!out) return { code: 1, err: 'save-notes: --out is required for the v1 notes' };
  if (!isRecord(data) || !Array.isArray(data.tests)) return { code: 1, err: 'save-notes: the v1 data file has no tests list' };
  if (data.tests.some((t) => !isRecord(t) || typeof t.id !== 'string')) return { code: 1, err: 'save-notes: the v1 data file has an entry in tests that is not an object with a string id' };
  if (!isRecord(notes)) return { code: 1, err: 'save-notes: the v1 notes are not a JSON object' };
  if (notes.tests !== undefined && !isRecord(notes.tests)) return { code: 1, err: 'save-notes: tests must be an object of testId: { status, evidence_ref, evidence_at }' };
  const typed = typedTimes(notes);
  if (typed.length) return { code: 1, err: `save-notes: a clock time is typed in the v1 notes (${typed.join(', ')}); the page takes times from the facts` };
  const stamped = stampV1Notes(notes, facts);
  // The mask list and the scan lists, as in saveNotes: a test passes its own; a run reads both from the primary checkout.
  // They load before the notes check: a title saved earlier is the masked one.
  let scanLists = lists;
  let list = ids;
  try {
    if (scanLists === undefined && list === undefined) scanLists = loadLists(path.resolve(root || primaryRoot()));
    if (scanLists === undefined) scanLists = { listA: list, setB: new Set(), minInt: 7, hide: null };
    if (list === undefined) list = readIdList(path.resolve(root || primaryRoot()));
  } catch { return { code: 1, err: 'save-notes: the listed-id list could not be read; nothing saved' }; }
  const problems = checkV1Notes(stamped, data, (s) => scrubDeep(s, list).value);
  if (problems.length) return { code: 1, err: `save-notes: ${problems[0]}` };
  const scrubbed = scrubDeep(stamped, list);
  const target = path.resolve(out);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify(scrubbed.value, null, 2)}\n`);
    // The strict scan runs on the bytes about to be saved, before the rename: a hit keeps the old file.
    const scan = scanText(fs.readFileSync(temp, 'utf8'), scanLists);
    if (scan.gate > 0 || scan.strict > 0) {
      fs.rmSync(temp, { force: true });
      return { code: 1, err: `save-notes: the strict scan found a listed id in the v1 notes (gate ${scan.gate}, strict ${scan.strict}); nothing saved` };
    }
    fs.renameSync(temp, target);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    return { code: 1, err: `save-notes: could not write ${target}: ${e.code || 'error'}` };
  }
  return { code: 0, out: target, tests: Object.keys(stamped.tests || {}).length, masked: scrubbed.masked };
}

function mainV1(argv) {
  const [notes, data, facts, out] = ['--v1-notes', '--v1-data', '--facts', '--out'].map((f) => arg(argv, f));
  if (!notes || !data || !facts || !out) { console.error('save-notes: --v1-notes, --v1-data, --facts and --out are required'); return 2; }
  const r = saveV1Notes({ notes, data, facts, out });
  if (r.err) { console.error(r.err); return r.code; }
  console.log(`save-notes: wrote ${r.out} (${r.tests} v1 test ${r.tests === 1 ? 'note' : 'notes'})`);
  return 0;
}

/** The v1 counts the headline rule reads, from the same files as the build. No data or bad data gives null: the build says it then. */
function todayV1(argv) {
  try {
    const loaded = loadV1(argv, path.resolve(arg(argv, '--root') || primaryRoot()));
    return loaded.err ? null : loaded;
  } catch { return null; }
}

export function main(argv) {
  if (argv.includes('--v1-notes')) return mainV1(argv);
  const notes = arg(argv, '--notes');
  const facts = arg(argv, '--facts');
  if (!notes || !facts) { console.error('save-notes: --notes and --facts are required'); return 2; }
  const r = saveNotes({ notes, facts, out: arg(argv, '--out'), root: arg(argv, '--root'), v1: todayV1(argv) });
  if (r.err) { console.error(r.err); return r.code; }
  console.log(`save-notes: wrote ${r.out} (${r.taps} open ${r.taps === 1 ? 'tap' : 'taps'}, day ${r.day}, masked ${r.masked})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

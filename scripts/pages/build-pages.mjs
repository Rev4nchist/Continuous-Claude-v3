#!/usr/bin/env node
/**
 * build-pages -- builds the page files of /pages-update into one per-run folder, scrubs them and scans them.
 * Builds the Today page. The Lane Progress data has its own builder (scripts/pages/progress/).
 *
 * Usage: node scripts/pages/build-pages.mjs --facts <facts.json> --out <run folder> [--notes <today-notes.json>] [--pages today[,v1]]
 *        [--root <repo root of the id list>] [--v1-data <v1-data.json>] [--v1-notes <v1-notes.json>] [--artifacts <artifacts.json>] [--lanes <lanes-all.json>]
 * --pages v1 (card pages-v1-build-publish) builds the v1 fragment into v1.html from the git-excluded v1 data and notes (see loadV1).
 * The v1 value of loadV1 is the third argument of render and headlineProblems. Today reads it in every mode (see v1OfRun).
 * The Finish Line page is retired (Dave, 2026-12-05): its artifact holds a pointer to CCv3 v1 Done, and a build would overwrite it with the
 * old scorecard. --pages finish exits 1 with one line and builds nothing. The old renderer and its loader are deleted (card pages-v1-build-publish).
 * Steps: read facts and notes, reject a typed time in a notes field, scrub every string with the listed-id mask, render, write into the run folder,
 *        then run scan-listed on every written file (gate 0, strict 0). One hit exits 1 and the run folder keeps the files for a look.
 * The bytes that publish are the bytes in the run folder: the scan reads them and the publish reads them.
 * Exit: 0 ok | 1 a stop (typed time, scan hit, missing input) | 2 usage.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readIdList, maskListed } from '../coordination/board-mask.mjs';
import { renderToday, headlineProblems } from './today-render.mjs';
import { verifyData } from './v1/extract-check.mjs';
import { renderV1, joinById, countTests, checkV1Notes, roadmapLaneIds, findDataBlock as findV1Block } from './v1/v1-render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const SCAN = path.join(REPO, 'scripts', 'coordination', 'scan-listed.mjs');
const TYPED_TIME = /\b([01]?\d|2[0-3]):[0-5]\d\b/;
const V1_TEMPLATE = path.join(HERE, 'v1', 'v1-template.html');
const V1_ARTIFACT_ID = 'ccv3-v1-done';
const PROGRESS_ARTIFACT_ID = 'pages-lane-progress';
const isTestEntry = (t) => t !== null && typeof t === 'object' && !Array.isArray(t) && typeof t.id === 'string';
/** A wins or decisions row: three texts. The page draws them, so another shape is a broken data file. */
const isTextRow = (r, cells) => Array.isArray(r) && r.length >= cells && r.slice(0, cells).every((c) => typeof c === 'string');
const ROW_CELLS = { wins: 3, dec: 3, old: 4, rev: 3 };
const ROW_LISTS = { wins: 'wins', dec: 'decisions', old: 'old', rev: 'rev' };
const isItemRow = (r) => Array.isArray(r) && r.length >= 5 && r.slice(0, 5).every((c) => typeof c === 'string');
const isPhase = (p) => p !== null && typeof p === 'object' && ['n', 'w', 'g', 'x'].every((k) => typeof p[k] === 'string') && Array.isArray(p.i) && p.i.every(isItemRow);
/** The v1 page of a run: the A6 fragment drawn from the v1 data and notes of loadV1. */
const renderV1Page = (facts, _notes, v1) => renderV1(facts, v1.data, v1.notes, fs.readFileSync(V1_TEMPLATE, 'utf8'), { progress: v1.progress, lanes: v1.lanes });
const PAGES = {
  today: { file: 'today.html', render: renderToday },
  v1: { file: 'v1.html', render: renderV1Page },
};
/** Pages that no longer build. Each name maps to the one line the build prints. */
const RETIRED = {
  finish: 'build-pages: the Finish Line page is retired (2026-12-05); its artifact points to CCv3 v1 Done (BHZ3CL52bwUeEAC4zo2Fzw), and a build would overwrite that pointer. Nothing built.',
};

/** Notes text must hold no clock time: every time on a page comes from the facts. Returns the dotted paths that hold one. */
export function typedTimes(value, trail = 'notes') {
  if (typeof value === 'string') return TYPED_TIME.test(value) ? [trail] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => typedTimes(v, `${trail}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => typedTimes(v, `${trail}.${k}`));
  return [];
}

/** A copy of the value with every string run through the listed-id mask. Returns { value, masked }. Keys stay as they are. */
export function scrubDeep(value, ids) {
  let masked = 0;
  const walk = (v) => {
    if (typeof v === 'string') { const r = maskListed(v, ids); masked += r.masked; return r.text; }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { value: walk(value), masked };
}

const HELD = 'held back';

/**
 * The place a scan hit at 1-based column `col` holds back on `line`, or null.
 * A hit inside a `<code>...</code>` cell (the Commit cell of the Lands table) takes the whole cell, whatever its first character:
 * a replaced run in the middle of a sha reads like a broken word. A hit elsewhere takes the digit run that starts at the column.
 */
function holdRange(line, col) {
  const at = col - 1;
  const open = line.lastIndexOf('<code>', at);
  if (open >= 0 && at >= open + 6 && line.lastIndexOf('</code>', at) < open) {
    const close = line.indexOf('</code>', at);
    if (close >= 0) return { start: open + 6, end: close, cell: true };
  }
  const m = /^\d+/.exec(line.slice(at));
  return m ? { start: at, end: at + m[0].length, cell: false } : null;
}

/**
 * One line with every hit held back. `cols` are the 1-based columns of the scan hits on that line.
 * Every place is computed on the original line, so an earlier edit never moves the column of a later one:
 * a cell hit twice is held once, a digit run inside a held cell is dropped, and the edits apply right to left.
 * Returns { line, n }, n = the places held back.
 */
export function holdLine(line, cols) {
  const found = cols.map((c) => holdRange(line, c)).filter(Boolean);
  const cells = found.filter((r) => r.cell);
  const places = found.filter((r) => r.cell || !cells.some((c) => r.start >= c.start && r.end <= c.end));
  const unique = [...new Map(places.map((r) => [`${r.start}:${r.end}`, r])).values()].sort((a, b) => b.start - a.start);
  let out = line;
  for (const r of unique) out = out.slice(0, r.start) + HELD + out.slice(r.end);
  return { line: out, n: unique.length };
}

/** One line with the single hit at `col` held back, or null when nothing holds there. */
export function holdSpan(line, col) {
  const r = holdLine(line, [col]);
  return r.n ? r.line : null;
}

/**
 * A bare number that equals a listed id (a PR number of the holdout set, say) cannot print. The scan names each place (line, column, rule).
 * A place in the page body becomes "held back"; a place in the style block is a code error and stays, so the final scan stops the run.
 * Up to 3 passes, because a replaced run moves the columns of the same line. Returns how many places were held back.
 */
export function holdBack(file, root) {
  let total = 0;
  for (let pass = 0; pass < 3; pass += 1) {
    const r = spawnSync(process.execPath, [SCAN, '--root', root, '--json', file], { encoding: 'utf8' });
    let hits = [];
    try { hits = JSON.parse(r.stdout).files[0].hits; } catch { return total; }
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    const styleEnd = lines.findIndex((l) => l.includes('</style>'));
    const todo = hits.filter((h) => h.line - 1 > styleEnd);
    if (!todo.length) return total;
    const byLine = new Map();
    for (const h of todo) byLine.set(h.line, [...(byLine.get(h.line) ?? []), h.col]);
    for (const [ln, cols] of byLine) {
      const r2 = holdLine(lines[ln - 1], cols);
      lines[ln - 1] = r2.line;
      total += r2.n;
    }
    fs.writeFileSync(file, lines.join('\n'));
  }
  return total;
}

/** The primary checkout holds the git-ignored id list files; a worktree has none. */
export function primaryRoot() {
  const r = spawnSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  return r.status === 0 ? path.resolve(r.stdout.trim(), '..') : REPO;
}

const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const LANE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

/** The lane ids the v1 data names: the hyphenated ids in the first cell of each `work` row, comma separated. */
export function laneIdsOf(data) {
  const ids = new Set();
  for (const row of data.arrays.work || []) {
    for (const part of String(Array.isArray(row) ? row[0] ?? '' : '').split(',')) if (LANE_ID.test(part.trim())) ids.add(part.trim());
  }
  return [...ids];
}

/** The problems of the data block of a built v1 page: it must be there and parse as JSON. Run after the hold-back, which rewrites text. */
export function v1DataBlockProblems(html) {
  const block = findV1Block(html);
  if (!block) return ['the page has no data block'];
  try { JSON.parse(block[2]); } catch { return ['the data block does not parse as JSON after the hold-back']; }
  return [];
}

const v1DataFile = (argv, root) => arg(argv, '--v1-data') || path.join(root, '.claudedocs', 'ccv3-done-2026-12-05', 'v1-data.json');
const readOptional = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

/**
 * The v1 inputs of a run: { data, notes, counted, tests, url, progress, lanes } or { err }, err one line. progress is the url of the
 * All lane progress page, or null.
 * data is v1-data.json (--v1-data, default .claudedocs/ccv3-done-2026-12-05/v1-data.json of the primary checkout, git-excluded).
 * notes is v1-notes.json beside it (--v1-notes); a missing notes file reads as no notes. url is the ccv3-v1-done entry of artifacts.json (--artifacts).
 * lanes: the lane ids of the data checked against the lane export (--lanes, default ~/.claude/state/lane-dash/lanes-all.json). A missing or
 * unreadable export reads "not checked" (checked 0, export_at null); the report never prints lane state, only found or not found.
 */
export function loadV1(argv, root) {
  const dataFile = v1DataFile(argv, root);
  const notesFile = arg(argv, '--v1-notes') || path.join(path.dirname(dataFile), 'v1-notes.json');
  const artifactsFile = arg(argv, '--artifacts') || path.join(root, '.claude', 'artifacts.json');
  const lanesFile = arg(argv, '--lanes') || path.join(os.homedir(), '.claude', 'state', 'lane-dash', 'lanes-all.json');
  let data;
  try { data = readJson(dataFile); } catch { return { err: `build-pages: the v1 data file is missing or not JSON: ${dataFile}` }; }
  if (!data || typeof data !== 'object' || typeof data.arrays !== 'object' || !data.arrays || !Array.isArray(data.tests)) return { err: `build-pages: the v1 data file has no arrays or tests: ${dataFile}` };
  if (!data.tests.every(isTestEntry)) return { err: `build-pages: the v1 data file has a test entry that is not an object with a string id: ${dataFile}` };
  const badList = Object.keys(ROW_LISTS).find((k) => !Array.isArray(data.arrays[k]) || !data.arrays[k].every((r) => isTextRow(r, ROW_CELLS[k])));
  if (badList) return { err: `build-pages: the v1 data file has no good ${ROW_LISTS[badList]} list: ${dataFile}` };
  if (!Array.isArray(data.arrays.phases) || !data.arrays.phases.every(isPhase)) return { err: `build-pages: the v1 data file has no good phases list: ${dataFile}` };
  // No date yet is null or absent. Any other type would break the date read.
  if (joinById(data, {}).some((t) => t.due != null && typeof t.due !== 'string')) return { err: `build-pages: the v1 data file has a test due that is not text: ${dataFile}` };
  let notes = {};
  try {
    const text = readOptional(notesFile);
    if (text !== null) notes = JSON.parse(text);
  } catch { return { err: `build-pages: the v1 notes file is not JSON: ${notesFile}` }; }
  const typed = typedTimes(notes, 'v1-notes');
  if (typed.length) return { err: `build-pages: a clock time is typed in the v1 notes (${typed.join(', ')}); the page takes times from the facts` };
  // An unreadable list masks nothing here: build() reads it again and stops the run.
  let listed = [];
  try { listed = readIdList(root); } catch { listed = []; }
  const problems = checkV1Notes(notes, data, (s) => scrubDeep(s, listed).value);
  if (problems.length) return { err: `build-pages: the v1 notes are not good: ${problems[0]}` };
  let entries = [];
  try { entries = readJson(artifactsFile).artifacts || []; } catch { entries = []; }
  const urlOf = (id) => entries.find((a) => a && a.id === id)?.url ?? null;
  const url = urlOf(V1_ARTIFACT_ID);
  if (typeof url !== 'string' || !url) return { err: `build-pages: ${artifactsFile} has no ${V1_ARTIFACT_ID} entry with a url` };
  let lanes = { checked: 0, export_at: null, not_found: [] };
  try {
    const exp = JSON.parse(readOptional(lanesFile) ?? 'null');
    if (exp && Array.isArray(exp.rows) && typeof exp.exportedAt === 'string') {
      const held = new Set(exp.rows.map((r) => r && r.id));
      const ids = [...new Set([...laneIdsOf(data), ...roadmapLaneIds(notes)])];
      lanes = { checked: ids.length, export_at: exp.exportedAt, not_found: ids.filter((id) => !held.has(id)) };
    }
  } catch { /* an unreadable export reads not checked */ }
  return { data, notes, counted: countTests(data, notes), tests: joinById(data, notes), url, progress: urlOf(PROGRESS_ARTIFACT_ID), lanes, written: notes.written?.evidence ?? null };
}

/**
 * The v1 value of a run, or { err } that stops it. Mode v1 stops on any bad input. A run without the v1 page still draws the v1 line on
 * Today: no data file means null (the page is unchanged), a bad file means { broken: true } and `note` says why.
 */
function v1OfRun(argv, root, pages) {
  if (pages.includes('v1')) return loadV1(argv, root);
  if (!fs.existsSync(v1DataFile(argv, root))) return null;
  let loaded;
  try { loaded = loadV1(argv, root); } catch (e) { loaded = { err: `build-pages: the v1 data could not be read: ${e.message}` }; }
  return loaded.err ? { broken: true, note: `v1 on Today: not checked (${loaded.err.replace(/^build-pages: /, '')})` } : loaded;
}

/** The one line the build prints about the v1 lane ids. */
function v1Line(lanes) {
  if (!lanes.export_at) return 'v1: lane ids: lane export: not checked';
  const gone = lanes.not_found.map((id) => `${id}: not found (lane export read ${lanes.export_at})`);
  return `v1: lane ids checked ${lanes.checked}; ${gone.length ? gone.join('; ') : 'all found'}`;
}

export function build(argv) {
  const factsFile = arg(argv, '--facts');
  const outDir = arg(argv, '--out');
  if (!factsFile || !outDir) return { code: 2, err: 'build-pages: --facts and --out are required' };
  const pages = (arg(argv, '--pages') || 'today').split(',');
  const retired = pages.find((p) => Object.hasOwn(RETIRED, p));
  if (retired) return { code: 1, err: RETIRED[retired] };
  const unknown = pages.filter((p) => !Object.hasOwn(PAGES, p));
  if (unknown.length) return { code: 2, err: `build-pages: unknown page: ${unknown.join(', ')} (builds: ${Object.keys(PAGES).join(', ')})` };
  let facts; let notes = {};
  try { facts = readJson(factsFile); } catch { return { code: 1, err: 'build-pages: facts file is missing or not JSON' }; }
  const notesFile = arg(argv, '--notes');
  if (notesFile) { try { notes = readJson(notesFile); } catch { return { code: 1, err: 'build-pages: notes file is missing or not JSON' }; } }
  const typed = typedTimes(notes);
  if (typed.length) return { code: 1, err: `build-pages: a clock time is typed in the notes (${typed.join(', ')}); the page takes times from the facts` };
  const root = path.resolve(arg(argv, '--root') || primaryRoot());
  let v1;
  try { v1 = v1OfRun(argv, root, pages); } catch (e) { return { code: 1, err: `build-pages: the v1 data could not be read: ${e.message}` }; }
  if (v1?.err) return { code: 1, err: v1.err };
  const headline = headlineProblems(notes, facts, v1);
  if (headline.length) return { code: 1, err: `build-pages: ${headline[0]}` };
  let ids;
  try { ids = readIdList(root); } catch { return { code: 1, err: 'build-pages: the listed-id list could not be read; nothing built' }; }
  const sf = scrubDeep(facts, ids);
  const sn = scrubDeep(notes, ids);
  // Every part a page prints from: data and notes (v1 page), tests (the dated read on Today).
  const sv = v1 && !v1.broken ? scrubDeep({ data: v1.data, notes: v1.notes, tests: v1.tests }, ids) : null;
  // The page draws masked lane ids, so the not-found list is masked the same way. A masked id is never drawn as found.
  const drawnLanes = () => {
    const mask = (s) => scrubDeep(s, ids).value;
    const hidden = roadmapLaneIds(v1.notes).filter((id) => mask(id) !== id).map(mask);
    return { ...v1.lanes, not_found: [...v1.lanes.not_found.map(mask), ...hidden] };
  };
  const v1Scrubbed = sv ? { ...v1, ...sv.value, lanes: drawnLanes() } : v1;
  const masked = sf.masked + sn.masked + (sv ? sv.masked : 0);
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const p of pages) {
    const html = PAGES[p].render(sf.value, sn.value, v1Scrubbed);
    const target = path.join(outDir, PAGES[p].file);
    fs.writeFileSync(target, html);
    files.push({ page: p, file: target, bytes: Buffer.byteLength(html), sha256: sha(Buffer.from(html)) });
  }
  let held = 0;
  for (const f of files) held += holdBack(f.file, root);
  for (const f of files) { const buf = fs.readFileSync(f.file); f.bytes = buf.length; f.sha256 = sha(buf); }
  const scan = spawnSync(process.execPath, [SCAN, '--root', root, ...files.map((x) => x.file)], { encoding: 'utf8' });
  const manifest = { built_from: path.basename(factsFile), masked, held_back: held, files, scan: { exit: scan.status, text: (scan.stdout || '').trim().split('\n').pop() } };
  const v1Page = pages.includes('v1');
  if (v1Page) manifest.v1 = { counted: v1.counted, lanes: v1.lanes };
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const blockProblems = files.filter((f) => f.page === 'v1').flatMap((f) => v1DataBlockProblems(fs.readFileSync(f.file, 'utf8')));
  if (blockProblems.length) return { code: 1, manifest, err: `build-pages: the v1 page is not good: ${blockProblems[0]}; no page may publish` };
  if (scan.status !== 0) return { code: 1, manifest, err: `build-pages: scan-listed stopped the run (${manifest.scan.text}); no page may publish` };
  return { code: 0, manifest, line: v1Page ? v1Line(v1.lanes) : v1?.note };
}

/**
 * --check --data <v1-data.json> --src <page.html> (card pages-v1-template): the data file against the source page FILE (the seat's file in
 * .claudedocs). It compares the array counts, nested counts, values and a content hash of the 14 arrays, nothing else. It never reads
 * claude.ai and never compares live page text. Exit 0 pass, 1 fail, 2 a flag is missing.
 */
function mainCheck(argv) {
  const dataFile = arg(argv, '--data');
  const srcFile = arg(argv, '--src');
  if (!dataFile || !srcFile) { console.error('build-pages: --check needs --data and --src'); return 2; }
  let data; let html;
  try { data = readJson(dataFile); } catch { console.error(`build-pages: the data file is missing or not JSON: ${dataFile}`); return 1; }
  try { html = fs.readFileSync(srcFile, 'utf8'); } catch { console.error(`build-pages: the source page file is missing: ${srcFile}`); return 1; }
  const r = verifyData(data, html, { arraysOnly: true });
  if (r.ok) { console.log('PASS check: the data counts equal the source array counts'); return 0; }
  console.log(`FAIL check: ${r.problems.map((p) => `${p.array}: ${p.what}`).join('; ')}`);
  return 1;
}

export function main(argv) {
  if (argv.includes('--check')) return mainCheck(argv);
  const r = build(argv);
  if (r.err) console.error(r.err);
  if (r.manifest) {
    for (const f of r.manifest.files) console.log(`${f.page}: ${f.bytes} bytes sha256 ${f.sha256.slice(0, 12)}`);
    console.log(`masked ${r.manifest.masked}; ${r.manifest.scan.text}`);
  }
  if (r.line) console.log(r.line);
  return r.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

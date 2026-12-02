#!/usr/bin/env node
/**
 * build-pages -- builds the page files of /pages-update into one per-run folder, scrubs them and scans them.
 * Builds the Today page and the Finish Line page. The Lane Progress data has its own builder (scripts/pages/progress/).
 *
 * Usage: node scripts/pages/build-pages.mjs --facts <facts.json> --out <run folder> [--notes <today-notes.json>] [--pages today,finish]
 *        [--criteria <criteria.json>] [--template <template.html>] [--root <repo root of the id list>]
 * The Finish Line page reads the hand-kept criteria and its template from .claudedocs/finish-line of the primary checkout (git-excluded: the repo is
 * public and the criteria are research notes), and lays the facts over them. A missing file is one error line.
 * Steps: read facts and notes, reject a typed time in a notes field, scrub every string with the listed-id mask, render, write into the run folder,
 *        then run scan-listed on every written file (gate 0, strict 0). One hit exits 1 and the run folder keeps the files for a look.
 * The bytes that publish are the bytes in the run folder: the scan reads them and the publish reads them.
 * Exit: 0 ok | 1 a stop (typed time, scan hit, missing input) | 2 usage.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readIdList, maskListed } from '../coordination/board-mask.mjs';
import { renderToday } from './today-render.mjs';
import { renderFinish, applyFacts, findDataBlock, MARKER } from './finish-line-render.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const SCAN = path.join(REPO, 'scripts', 'coordination', 'scan-listed.mjs');
const TYPED_TIME = /\b([01]?\d|2[0-3]):[0-5]\d\b/;
const PAGES = {
  today: { file: 'today.html', render: renderToday },
  finish: { file: 'finish-line.html', render: (facts, notes, ctx) => renderFinish(facts, ctx.criteria, ctx.template) },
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

/**
 * The Finish Line criteria and template for a run. Returns { criteria, template } or { err }, err one line.
 * Both files are kept out of the repo (the repo is public, and the criteria are research notes): the default is
 * .claudedocs/finish-line of the primary checkout, which git excludes. --criteria and --template point elsewhere.
 */
export function loadFinishInputs(argv, root) {
  const dir = path.join(root, '.claudedocs', 'finish-line');
  const criteriaFile = arg(argv, '--criteria') || path.join(dir, 'criteria.json');
  const templateFile = arg(argv, '--template') || path.join(dir, 'template.html');
  const missing = (what, file) => `build-pages: the Finish Line ${what} file is missing: ${file}. It is kept out of the repo (.claudedocs is git-excluded): restore it there or pass --${what}.`;
  if (!fs.existsSync(criteriaFile)) return { err: missing('criteria', criteriaFile) };
  if (!fs.existsSync(templateFile)) return { err: missing('template', templateFile) };
  let criteria;
  try { criteria = readJson(criteriaFile); } catch { return { err: `build-pages: the Finish Line criteria file is not valid JSON: ${criteriaFile}` }; }
  const template = fs.readFileSync(templateFile, 'utf8');
  if (template.split(MARKER).length - 1 !== 1) return { err: `build-pages: the Finish Line template needs exactly one data marker (${MARKER}): ${templateFile}` };
  const block = findDataBlock(template);
  if (!block || !block[2].includes(MARKER)) return { err: `build-pages: the Finish Line template needs the data marker (${MARKER}) inside its data element, a script tag with type application/json and id data: ${templateFile}` };
  return { criteria, template };
}

export function build(argv) {
  const factsFile = arg(argv, '--facts');
  const outDir = arg(argv, '--out');
  if (!factsFile || !outDir) return { code: 2, err: 'build-pages: --facts and --out are required' };
  const pages = (arg(argv, '--pages') || 'today').split(',');
  const unknown = pages.filter((p) => !Object.hasOwn(PAGES, p));
  if (unknown.length) return { code: 2, err: `build-pages: unknown page: ${unknown.join(', ')} (builds: ${Object.keys(PAGES).join(', ')})` };
  let facts; let notes = {};
  try { facts = readJson(factsFile); } catch { return { code: 1, err: 'build-pages: facts file is missing or not JSON' }; }
  const notesFile = arg(argv, '--notes');
  if (notesFile) { try { notes = readJson(notesFile); } catch { return { code: 1, err: 'build-pages: notes file is missing or not JSON' }; } }
  const typed = typedTimes(notes);
  if (typed.length) return { code: 1, err: `build-pages: a clock time is typed in the notes (${typed.join(', ')}); the page takes times from the facts` };
  const root = path.resolve(arg(argv, '--root') || primaryRoot());
  // The Finish Line files are checked first: a missing file is the clearest error, and it needs no id list.
  let finishIn = null;
  if (pages.includes('finish')) {
    finishIn = loadFinishInputs(argv, root);
    if (finishIn.err) return { code: 1, err: finishIn.err };
  }
  let ids;
  try { ids = readIdList(root); } catch { return { code: 1, err: 'build-pages: the listed-id list could not be read; nothing built' }; }
  const sf = scrubDeep(facts, ids);
  const sn = scrubDeep(notes, ids);
  let ctx = {}; let masked = sf.masked + sn.masked;
  if (finishIn) {
    const sc = scrubDeep(finishIn.criteria, ids);
    ctx = { criteria: sc.value, template: finishIn.template };
    masked += sc.masked;
  }
  fs.mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const p of pages) {
    const html = PAGES[p].render(sf.value, sn.value, ctx);
    const target = path.join(outDir, PAGES[p].file);
    fs.writeFileSync(target, html);
    files.push({ page: p, file: target, bytes: Buffer.byteLength(html), sha256: sha(Buffer.from(html)) });
  }
  let held = 0;
  for (const f of files) held += holdBack(f.file, root);
  for (const f of files) { const buf = fs.readFileSync(f.file); f.bytes = buf.length; f.sha256 = sha(buf); }
  // A hold back can land on a JSON number of the data block and break it: fail closed, the page script would read nothing.
  const finishFile = files.find((f) => f.page === 'finish');
  if (finishFile) {
    const m = findDataBlock(fs.readFileSync(finishFile.file, 'utf8'));
    let ok = false;
    try { ok = !!m && typeof JSON.parse(m[2]) === 'object'; } catch { ok = false; }
    if (!ok) return { code: 1, err: 'build-pages: the Finish Line data block no longer parses after the hold back; no page may publish' };
  }
  const scan = spawnSync(process.execPath, [SCAN, '--root', root, ...files.map((x) => x.file)], { encoding: 'utf8' });
  const manifest = { built_from: path.basename(factsFile), masked, held_back: held, files, scan: { exit: scan.status, text: (scan.stdout || '').trim().split('\n').pop() } };
  if (finishFile) manifest.goals_not_checked = applyFacts(ctx.criteria, sf.value).notChecked;
  fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (scan.status !== 0) return { code: 1, manifest, err: `build-pages: scan-listed stopped the run (${manifest.scan.text}); no page may publish` };
  return { code: 0, manifest };
}

export function main(argv) {
  const r = build(argv);
  if (r.err) console.error(r.err);
  if (r.manifest) {
    for (const f of r.manifest.files) console.log(`${f.page}: ${f.bytes} bytes sha256 ${f.sha256.slice(0, 12)}`);
    console.log(`masked ${r.manifest.masked}; ${r.manifest.scan.text}`);
    if (r.manifest.goals_not_checked) console.log(`finish line goals not checked: ${r.manifest.goals_not_checked.length ? r.manifest.goals_not_checked.join(', ') : 'none'}`);
  }
  return r.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

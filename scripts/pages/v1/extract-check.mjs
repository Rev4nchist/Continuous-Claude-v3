/**
 * extract-check -- lossless extract of the 14 data arrays of the v1 Done page (card pages-v1-extract).
 * Reads the page file and never writes it. Each array is found by name, cut out with a string-aware bracket scanner and
 * evaluated alone in an empty vm context (no globals, no eval): a literal that names a variable or calls a function fails
 * with the array name. The v1 text goes only to a git-ignored data file; this repo holds the schema and this code.
 * Usage: node scripts/pages/v1/extract-check.mjs --src <page.html> --out <v1-data.json> [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA = JSON.parse(fs.readFileSync(path.join(HERE, 'v1-schema.json'), 'utf8'));
export const ARRAY_NAMES = Object.keys(SCHEMA.arrays);

export class ExtractError extends Error {
  constructor(array, message) { super(`${array}: ${message}`); this.array = array; }
}

const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');

function skipString(s, i, name) {
  const q = s[i];
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (q === '`' && s[j] === '$' && s[j + 1] === '{') throw new ExtractError(name, 'template expression in a literal');
    if (s[j] === q) return j;
  }
  throw new ExtractError(name, 'string not closed');
}

/** True when position idx sits in a line comment, a block comment or a string that opened earlier on its line. */
function inCommentOrString(s, idx) {
  const lineStart = s.lastIndexOf('\n', idx - 1) + 1;
  let q = null;
  for (let i = lineStart; i < idx; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; continue; }
    if (c === '/' && s[i + 1] === '/') return true;
  }
  if (q) return true;
  return s.lastIndexOf('/*', idx) > s.lastIndexOf('*/', idx);
}

/** The text of the array literal named `name` and its top-level element count, counted apart from the evaluator. */
export function findLiteral(html, name) {
  const re = new RegExp(`(?:^|[\\s;{}])const\\s+${name}\\s*=\\s*\\[`, 'g');
  const found = [];
  for (let m = re.exec(html); m; m = re.exec(html)) if (!inCommentOrString(html, m.index + m[0].indexOf('const'))) found.push(m);
  if (!found.length) throw new ExtractError(name, 'array not found');
  if (found.length > 1) throw new ExtractError(name, 'array declared twice');
  const m = found[0];
  const start = m.index + m[0].length - 1;
  let depth = 0; let count = 0; let pending = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (c === "'" || c === '"' || c === '`') { if (depth === 1) pending = true; i = skipString(html, i, name); continue; }
    if (c === '/' && html[i + 1] === '/') { while (i < html.length && html[i] !== '\n') i++; continue; }
    if (c === '/' && html[i + 1] === '*') {
      const e = html.indexOf('*/', i + 2);
      if (e < 0) throw new ExtractError(name, 'comment not closed');
      i = e + 1; continue;
    }
    if (c === '(') throw new ExtractError(name, 'call or group in a literal');
    if (c === '=' && html[i + 1] === '>') throw new ExtractError(name, 'arrow function in a literal');
    if (c === 'f' && html.startsWith('function', i) && !/[\w$]/.test(html[i - 1] || '') && !/[\w$]/.test(html[i + 8] || '')) throw new ExtractError(name, 'function in a literal');
    if (c === '[' || c === '{') { if (depth === 1) pending = true; depth++; continue; }
    if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) { if (pending) count++; return { text: html.slice(start, i + 1), scanCount: count }; }
      continue;
    }
    if (depth === 1 && c === ',') { if (pending) count++; pending = false; continue; }
    if (depth === 1 && !/\s/.test(c)) pending = true;
  }
  throw new ExtractError(name, 'array not closed');
}

function evalLiteral(name, text) {
  const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  let v;
  try { v = vm.runInContext(`(${text})`, ctx, { timeout: 1000 }); } catch (e) {
    throw new ExtractError(name, `literal does not evaluate on its own (${e && e.name})`);
  }
  return JSON.parse(JSON.stringify(v));
}

function typeOk(v, t, where) {
  if (t === 's') return typeof v === 'string' || `${where}: want a string`;
  if (t === 'n') return (typeof v === 'number' && Number.isFinite(v)) || `${where}: want a number`;
  if (t.tuple) {
    if (!Array.isArray(v) || v.length !== t.tuple.length) return `${where}: want a row of ${t.tuple.length}`;
    for (let i = 0; i < t.tuple.length; i++) { const r = typeOk(v[i], t.tuple[i], `${where}[${i}]`); if (r !== true) return r; }
    return true;
  }
  if (t.list) {
    if (!Array.isArray(v)) return `${where}: want a list`;
    for (let i = 0; i < v.length; i++) { const r = typeOk(v[i], t.list, `${where}[${i}]`); if (r !== true) return r; }
    return true;
  }
  if (t.object) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return `${where}: want an object`;
    const opt = t.optional || [];
    for (const k of Object.keys(t.object)) {
      if (!(k in v)) { if (opt.includes(k)) continue; return `${where}.${k}: missing`; }
      const r = typeOk(v[k], t.object[k], `${where}.${k}`); if (r !== true) return r;
    }
    for (const k of Object.keys(v)) if (!(k in t.object)) return `${where}.${k}: not in the schema`;
    return true;
  }
  return `${where}: bad schema`;
}

/** rows, nested arrays and leaf values of one array, plus the hash of its canonical JSON. */
export function countOf(rows) {
  let arrays = 0; let leaves = 0;
  const walk = (v) => { if (Array.isArray(v)) { arrays++; v.forEach(walk); } else if (v && typeof v === 'object') Object.values(v).forEach(walk); else leaves++; };
  rows.forEach(walk);
  return { rows: rows.length, arrays, leaves, sha256: sha(JSON.stringify(rows)) };
}

/** The one id rule (see idRule in v1-schema.json): <areaKey>.<n>, n from 1 in garea order. v1-render.mjs imports it. */
export const testId = (areaKey, n) => `${areaKey}.${n}`;

/**
 * The tests of the page, joined: ids and status from garea (its order makes the id), definition and baseline from areas, matched by test
 * name inside the area. A name used twice in an area, or a name in one array and not the other, fails.
 */
export function joinTests(arrays) {
  const { areas, garea } = arrays;
  const keys = SCHEMA.areaKeys;
  if (areas.length !== keys.length) throw new ExtractError('areas', `want ${keys.length} areas, found ${areas.length}`);
  if (garea.length !== keys.length) throw new ExtractError('garea', `want ${keys.length} areas, found ${garea.length}`);
  const tests = [];
  garea.forEach((g, i) => {
    if (g.k !== keys[i]) throw new ExtractError('garea', `area ${i + 1} key is not ${keys[i]}`);
    const byName = new Map();
    for (const t of areas[i].t) {
      if (byName.has(t[0])) throw new ExtractError('areas', `two tests have one name in area ${g.k}`);
      byName.set(t[0], t);
    }
    if (new Set(g.t.map((t) => t[0])).size !== g.t.length) throw new ExtractError('garea', `two tests have one name in area ${g.k}`);
    if (byName.size !== g.t.length || g.t.some((t) => !byName.has(t[0]))) throw new ExtractError('areas', `test names differ from garea in area ${g.k}`);
    g.t.forEach((t, j) => {
      if (!SCHEMA.statuses.includes(t[1])) throw new ExtractError('garea', `${testId(g.k, j + 1)} has an unknown status`);
      const a = byName.get(t[0]);
      tests.push({ id: testId(g.k, j + 1), area: g.k, name: t[0], status: t[1], due: t[2], evidence: t[3], definition: a[1], baseline: a[3] });
    });
  });
  return tests;
}

/** The 14 arrays of a page text, with counts, hashes and the joined test list. Throws ExtractError with the array name. */
export function extractV1(html, source = {}) {
  const arrays = {}; const counts = {};
  for (const name of ARRAY_NAMES) {
    const { text, scanCount } = findLiteral(html, name);
    const rows = evalLiteral(name, text);
    if (!Array.isArray(rows)) throw new ExtractError(name, 'not an array');
    if (rows.length !== scanCount) throw new ExtractError(name, `evaluator found ${rows.length} rows, scanner found ${scanCount}`);
    const bad = typeOk(rows, SCHEMA.arrays[name], name);
    if (bad !== true) throw new ExtractError(name, bad);
    arrays[name] = rows;
    counts[name] = countOf(rows);
  }
  return { schema: SCHEMA.version, source: { ...source, sha256: sha(html), bytes: Buffer.byteLength(html) }, counts, arrays, tests: joinTests(arrays) };
}

/**
 * Compare a data object with the page it came from. { ok, problems:[{array, what}] }.
 * arraysOnly (build-pages --check): the 14 arrays and their stored counts only. The derived test list and the source hash are skipped,
 * because a prose edit outside the arrays must not fail the check. runExtract keeps the full check.
 */
export function verifyData(data, html, { arraysOnly = false } = {}) {
  const problems = [];
  const add = (array, what) => problems.push({ array, what });
  let fresh;
  try { fresh = extractV1(html); } catch (e) { return { ok: false, problems: [{ array: e.array || '-', what: e.message }] }; }
  if (!data || !data.arrays || !data.counts) return { ok: false, problems: [{ array: '-', what: 'data file has no arrays or counts' }] };
  for (const name of ARRAY_NAMES) {
    const rows = data.arrays[name];
    if (!Array.isArray(rows)) { add(name, 'missing from the data file'); continue; }
    const have = countOf(rows); const want = fresh.counts[name];
    if (have.rows !== want.rows) add(name, `rows ${have.rows}, page has ${want.rows}`);
    else if (have.arrays !== want.arrays) add(name, `nested rows ${have.arrays}, page has ${want.arrays}`);
    else if (have.leaves !== want.leaves) add(name, `values ${have.leaves}, page has ${want.leaves}`);
    else if (have.sha256 !== want.sha256) add(name, 'content differs from the page');
    const stored = data.counts[name];
    if (!stored || ['rows', 'arrays', 'leaves', 'sha256'].some((f) => stored[f] !== want[f])) add(name, 'stored counts differ from the page');
  }
  if (arraysOnly) return { ok: problems.length === 0, problems };
  if (JSON.stringify(data.tests) !== JSON.stringify(fresh.tests)) add('tests', 'test list differs from the page');
  if (data.source && data.source.sha256 !== fresh.source.sha256) add('source', 'the page changed since the extract');
  return { ok: problems.length === 0, problems };
}

function isIgnored(out) {
  const dir = path.dirname(path.resolve(out));
  const r = spawnSync('git', ['check-ignore', '-q', path.resolve(out)], { cwd: dir, encoding: 'utf8' });
  return r.status === 0;
}

function realTarget(p) {
  const abs = path.resolve(p);
  let real;
  try { real = fs.realpathSync.native(abs); } catch { real = path.join(fs.realpathSync.native(path.dirname(abs)), path.basename(abs)); }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/** Read the page, extract, verify, then read it again just before the write (a seat edit in between fails). The page is never written. */
export function runExtract({ src, out, write = true, hooks = {} }) {
  if (write) {
    // lstat, not existsSync: existsSync follows a link, so a dangling link looks absent. Only ENOENT means no output file yet.
    let outStat = null;
    try { outStat = fs.lstatSync(out); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (outStat && outStat.isSymbolicLink()) throw new ExtractError('out', 'the output path is a symbolic link: a write would land on its target');
    if (realTarget(out) === realTarget(src)) throw new ExtractError('out', 'the output path is the page itself (same file)');
    if (fs.existsSync(out)) {
      const o = fs.statSync(out, { bigint: true }); const s = fs.statSync(src, { bigint: true });
      if (o.ino !== 0n && o.ino === s.ino && o.dev === s.dev) throw new ExtractError('out', 'the output path is the page itself (same file: one device and inode, a hard link)');
    }
    if (/\.html?$/i.test(out)) throw new ExtractError('out', 'the output path has an .html extension: that is a page, not a data file');
  }
  const first = fs.readFileSync(src);
  const html = first.toString('utf8');
  const data = extractV1(html, { path: path.basename(src) });
  const v = verifyData(data, html);
  if (!v.ok) throw new ExtractError(v.problems[0].array, v.problems[0].what);
  if (write) {
    if (!isIgnored(out)) throw new ExtractError('out', 'the output path is not git-ignored: v1 text must not reach a tracked path');
    if (hooks.beforeWrite) hooks.beforeWrite();
    if (sha(fs.readFileSync(src)) !== sha(first)) throw new ExtractError('source', 'the page changed since it was read');
    fs.writeFileSync(out, `${JSON.stringify(data, null, 1)}\n`);
  }
  return data;
}

function main(argv) {
  const get = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const src = get('--src'); const out = get('--out');
  if (!src || !out) { process.stderr.write('usage: extract-check.mjs --src <page.html> --out <v1-data.json> [--check]\n'); return 2; }
  try {
    if (argv.includes('--check')) {
      const r = verifyData(JSON.parse(fs.readFileSync(out, 'utf8')), fs.readFileSync(src, 'utf8'));
      process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} check ${r.problems.map((p) => `${p.array}: ${p.what}`).join('; ')}\n`);
      return r.ok ? 0 : 1;
    }
    const data = runExtract({ src, out });
    const c = ARRAY_NAMES.map((n) => `${n}=${data.counts[n].rows}`).join(' ');
    process.stdout.write(`PASS extract ${data.tests.length} tests, source sha256 ${data.source.sha256}, ${data.source.bytes} bytes\n${c}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`FAIL ${e.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

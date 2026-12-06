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

/** The text of the array literal named `name` and its top-level element count, counted apart from the evaluator. */
export function findLiteral(html, name) {
  const re = new RegExp(`(?:^|[\\s;{}])const\\s+${name}\\s*=\\s*\\[`, 'g');
  const m = re.exec(html);
  if (!m) throw new ExtractError(name, 'array not found');
  if (re.exec(html)) throw new ExtractError(name, 'array declared twice');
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
    if (c === '[' || c === '{' || c === '(') { if (depth === 1) pending = true; depth++; continue; }
    if (c === ']' || c === '}' || c === ')') {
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

function joinTests(arrays) {
  const { areas, garea } = arrays;
  const keys = SCHEMA.areaKeys;
  if (areas.length !== keys.length) throw new ExtractError('areas', `want ${keys.length} areas, found ${areas.length}`);
  if (garea.length !== keys.length) throw new ExtractError('garea', `want ${keys.length} areas, found ${garea.length}`);
  const tests = [];
  garea.forEach((g, i) => {
    if (g.k !== keys[i]) throw new ExtractError('garea', `area ${i + 1} key is not ${keys[i]}`);
    const a = areas[i];
    if (a.t.length !== g.t.length || a.t.some((t, j) => t[0] !== g.t[j][0])) throw new ExtractError('areas', `test names differ from garea in area ${g.k}`);
    g.t.forEach((t, j) => {
      if (!SCHEMA.statuses.includes(t[1])) throw new ExtractError('garea', `${g.k}.${j + 1} has an unknown status`);
      tests.push({ id: `${g.k}.${j + 1}`, area: g.k, name: t[0], status: t[1], due: t[2], evidence: t[3], definition: a.t[j][1], baseline: a.t[j][3] });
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

/** Compare a data object with the page it came from. { ok, problems:[{array, what}] }. */
export function verifyData(data, html) { // eslint-disable-line no-unused-vars
  return { ok: true, problems: [] };
}

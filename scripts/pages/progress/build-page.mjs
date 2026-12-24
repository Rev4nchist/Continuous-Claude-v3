#!/usr/bin/env node
/**
 * build-page -- joins the Lane Progress page code of this folder into the one text of the store document files/index.html.
 *
 *   page-src.html   the markup, with three marker lines: css, script-1, script-2
 *   page-css.css    the text of the one <style> element
 *   page-script.js  the text of the two <script> elements, split by the one line SCRIPT_BREAK
 *   store-copy.json what the store held when the files were exported: artifact, doc, version, chars, sha256 and one sha256 per file.
 *                   "pending" {sha256, parts} names a built page that waits for its publish (Dave publishes after the land).
 *
 *   node build-page.mjs --check [--dir <d>]  exit 0 when the built page is the store copy or the named pending page, exit 1 and the file names when not
 *   node build-page.mjs --pending [--dir <d>] name the page that the files build now as waiting for publish. The store record does not change.
 *   node build-page.mjs --out <file>         write the built page text
 *   node build-page.mjs --record <version> --sha <sha256> [--dir <d>]
 *                                            write store-copy.json from the files now, after a store write that you made at <version>.
 *                                            <sha256> is the sha256 of the page that write held (publish-page.mjs printed it): the record refuses when the files now build another page
 *   --dir <d>                                work on a temp copy of the page files and store-copy.json, so a differing page is checked without touching the repo files
 *
 * It never reads or writes the store: a script cannot reach it (ArtifactData is a session tool). The compare against the live store is
 * a session step: read files/index.html, compare its version and sha256 with store-copy.json. The write pins if_version (publish-page.mjs).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const FILES = Object.freeze(['page-src.html', 'page-css.css', 'page-script.js']);
export const MARK_CSS = '<!--@@css@@-->';
export const MARK_SCRIPT_1 = '<!--@@script-1@@-->';
export const MARK_SCRIPT_2 = '<!--@@script-2@@-->';
export const SCRIPT_BREAK = '\n/*@@script-break@@*/\n';

/** A file as text with LF line ends: a Windows checkout may turn the LF of a committed file into CRLF, and the store text holds no CR. */
export const readText = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const once = (text, mark, file) => {
  const n = text.split(mark).length - 1;
  if (n !== 1) throw new Error(`${file} must hold the marker ${mark} exactly once (found ${n})`);
};

/** The built page text of `dir`. Throws when a file is missing or a marker count is wrong. */
export function buildPage(dir = HERE) {
  const read = (f) => {
    const p = join(dir, f);
    if (!existsSync(p)) throw new Error(`${f} is missing in ${dir}`);
    return readText(p);
  };
  const src = read(FILES[0]);
  const css = read(FILES[1]);
  const script = read(FILES[2]);
  for (const m of [MARK_CSS, MARK_SCRIPT_1, MARK_SCRIPT_2]) once(src, m, FILES[0]);
  const parts = script.split(SCRIPT_BREAK);
  if (parts.length !== 2) throw new Error(`${FILES[2]} must hold the script break line exactly once (found ${parts.length - 1})`);
  // One pass over the markup: a text that holds a marker string (the css or a script) is never read as a marker again.
  // A function replacer: the text of a part holds "$&" or "$'" and a string replacement would read it.
  const fill = { [MARK_CSS]: `<style>${css}</style>`, [MARK_SCRIPT_1]: `<script>${parts[0]}</script>`, [MARK_SCRIPT_2]: `<script>${parts[1]}</script>` };
  const markRe = new RegExp([MARK_CSS, MARK_SCRIPT_1, MARK_SCRIPT_2].map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return src.replace(markRe, (m) => fill[m]);
}

export const readRecord = (dir = HERE) => JSON.parse(readFileSync(join(dir, 'store-copy.json'), 'utf8'));

const partsOf = (dir) => Object.fromEntries(FILES.map((f) => [f, sha256(readText(join(dir, f)))]));
const writeRecord = (dir, rec) => writeFileSync(join(dir, 'store-copy.json'), `${JSON.stringify(rec, null, 2)}\n`);

/**
 * { ok, builtSha, pending, files }. The page wanted is the named pending one when the record holds one, else the store copy.
 * files: the names whose own sha256 differs from that page.
 */
export function checkPage(dir = HERE) {
  const rec = readRecord(dir);
  const want = rec.pending ?? rec;
  const parts = partsOf(dir);
  const files = FILES.filter((f) => parts[f] !== want.parts?.[f]);
  const builtSha = sha256(buildPage(dir));
  return { ok: files.length === 0 && builtSha === want.sha256, builtSha, pending: Boolean(rec.pending), files };
}

/** Name the page the files build now as waiting for publish. A page equal to the store copy clears the name. */
export function markPending(dir) {
  const rec = readRecord(dir);
  const builtSha = sha256(buildPage(dir));
  delete rec.pending;
  if (builtSha !== rec.sha256) rec.pending = { sha256: builtSha, parts: partsOf(dir) };
  writeRecord(dir, rec);
  return rec;
}

/**
 * store-copy.json for the files of `dir`, as the store holds them at `version`.
 * `sha` is the sha256 of the page that the store accepted. The files may have changed since that write: a record of another page would
 * say the store holds text it does not hold, so a mismatch throws and writes nothing.
 */
export function recordPage(dir, version, sha) {
  const text = buildPage(dir);
  if (sha !== sha256(text)) throw new Error(`the files now build sha256 ${sha256(text)}, not the accepted page ${sha}; nothing recorded`);
  const prev = readRecord(dir);
  const rec = { artifact: prev.artifact, doc: prev.doc, version, chars: text.length, sha256: sha256(text), parts: partsOf(dir) };
  writeRecord(dir, rec);
  return rec;
}

const USAGE = 'usage: build-page.mjs --check [--dir <folder>] | --pending [--dir <folder>] | --out <file> | --record <store version> --sha <sha256 of the accepted page> [--dir <folder>]';

/** The folder of the run: the folder of this file, or the one named by a trailing --dir <folder> (a temp copy). Returns { dir, rest } or null on a bad --dir. */
function withDir(argv) {
  const i = argv.indexOf('--dir');
  if (i < 0) return { dir: HERE, rest: argv };
  if (i !== argv.length - 2 || !argv[i + 1] || argv[i + 1].startsWith('--')) return null;
  return { dir: resolve(argv[i + 1]), rest: argv.slice(0, i) };
}

function main(args) {
  const parsed = withDir(args);
  if (!parsed) { console.error(USAGE); return 2; }
  const { dir, rest: argv } = parsed;
  if (argv[0] === '--check' && argv.length === 1) {
    const r = checkPage(dir);
    const named = r.pending ? 'the pending page' : 'the store copy';
    if (r.ok) { console.log(`page code equals ${named} (sha256 ${r.builtSha})`); return 0; }
    console.error(`page code differs from ${named}: ${r.files.length ? r.files.join(', ') : 'built text'} (built sha256 ${r.builtSha})`);
    return 1;
  }
  if (argv[0] === '--pending' && argv.length === 1) {
    const r = markPending(dir);
    console.log(r.pending ? `pending publish: sha256 ${r.pending.sha256} (the store holds version ${r.version})` : 'the page equals the store copy: nothing is pending');
    return 0;
  }
  if (argv[0] === '--out' && argv.length === 2) { writeFileSync(resolve(argv[1]), buildPage(dir)); return 0; }
  if (argv[0] === '--record' && argv.length === 4 && argv[2] === '--sha' && /^[1-9]\d*$/.test(argv[1]) && /^[0-9a-f]{64}$/.test(argv[3])) {
    const r = recordPage(dir, Number(argv[1]), argv[3]);
    console.log(`recorded store version ${r.version}, sha256 ${r.sha256}`);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`build-page: ${e.message}`); process.exitCode = 1; }
}

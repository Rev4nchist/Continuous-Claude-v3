#!/usr/bin/env node
/**
 * build-page -- joins the Lane Progress page code of this folder into the one text of the store document files/index.html.
 *
 *   page-src.html   the markup, with three marker lines: css, script-1, script-2
 *   page-css.css    the text of the one <style> element
 *   page-script.js  the text of the two <script> elements, split by the one line SCRIPT_BREAK
 *   store-copy.json what the store held when the files were exported: artifact, doc, version, chars, sha256 and one sha256 per file
 *
 *   node build-page.mjs --check              exit 0 when the built page is the store copy, exit 1 and the file names when not
 *   node build-page.mjs --out <file>         write the built page text
 *   node build-page.mjs --record <version>   write store-copy.json from the files now (after a store write that you made at <version>)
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
  // A function replacer: the text of a part holds "$&" or "$'" and a string replacement would read it.
  return src
    .replace(MARK_CSS, () => `<style>${css}</style>`)
    .replace(MARK_SCRIPT_1, () => `<script>${parts[0]}</script>`)
    .replace(MARK_SCRIPT_2, () => `<script>${parts[1]}</script>`);
}

export const readRecord = (dir = HERE) => JSON.parse(readFileSync(join(dir, 'store-copy.json'), 'utf8'));

/** { ok, builtSha, files: names whose own sha256 differs from the record }. */
export function checkPage(dir = HERE) {
  const rec = readRecord(dir);
  const files = FILES.filter((f) => sha256(readText(join(dir, f))) !== rec.parts?.[f]);
  const builtSha = sha256(buildPage(dir));
  return { ok: files.length === 0 && builtSha === rec.sha256, builtSha, files };
}

/** store-copy.json for the files of `dir`, as the store holds them at `version`. */
export function recordPage(dir, version) {
  const text = buildPage(dir);
  const prev = readRecord(dir);
  const parts = Object.fromEntries(FILES.map((f) => [f, sha256(readText(join(dir, f)))]));
  const rec = { artifact: prev.artifact, doc: prev.doc, version, chars: text.length, sha256: sha256(text), parts };
  writeFileSync(join(dir, 'store-copy.json'), `${JSON.stringify(rec, null, 2)}\n`);
  return rec;
}

function main(argv) {
  const dir = HERE;
  if (argv[0] === '--check' && argv.length === 1) {
    const r = checkPage(dir);
    if (r.ok) { console.log(`page code equals the store copy (sha256 ${r.builtSha})`); return 0; }
    console.error(`page code differs from the store copy: ${r.files.length ? r.files.join(', ') : 'built text'} (built sha256 ${r.builtSha})`);
    return 1;
  }
  if (argv[0] === '--out' && argv.length === 2) { writeFileSync(resolve(argv[1]), buildPage(dir)); return 0; }
  if (argv[0] === '--record' && argv.length === 2 && /^[1-9]\d*$/.test(argv[1])) {
    const r = recordPage(dir, Number(argv[1]));
    console.log(`recorded store version ${r.version}, sha256 ${r.sha256}`);
    return 0;
  }
  console.error('usage: build-page.mjs --check | --out <file> | --record <store version>');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`build-page: ${e.message}`); process.exitCode = 1; }
}

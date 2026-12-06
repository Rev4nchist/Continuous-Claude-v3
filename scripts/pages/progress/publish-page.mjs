#!/usr/bin/env node
/**
 * publish-page -- prepares the ONE store write of the Lane Progress page. It never calls the store and it is not part of /pages-update.
 *
 *   node publish-page.mjs --i-have-daves-yes [--out <file under <repo>/.claudedocs/>]
 *
 * It refuses without the flag (exit 2). It writes one JSON file, {"text": <built page>}, only under <repo>/.claudedocs/, and prints the
 * ArtifactData call that a session runs after Dave's yes: action set, collection files, doc_id index.html, if_version = the version in
 * store-copy.json. A store edit made since the snapshot makes that write fail (nothing is written). After it succeeds, run
 * build-page.mjs --record <the new version> --sha <the sha256 it prints>. --out is checked on its real path: a link or junction that leaves .claudedocs is refused. artifacts.json lines 49-51: a Dashboard store takes no page file; this writes a store document.
 */
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage, readRecord, sha256 } from './build-page.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
const DOCS = join(REPO, '.claudedocs');
const FLAG = '--i-have-daves-yes';
const DEFAULT_OUT = join(DOCS, 'e2e-progress-page-code-path', 'page-doc.json');

/** True when `p` is a file path inside the .claudedocs folder of the repo. */
export function insideDocs(p) {
  const rel = relative(DOCS, resolve(p));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The real path of `p` as far as it exists: the deepest existing ancestor goes through realpath (links and junctions resolved), the rest is appended. */
export function realOf(p) {
  const rest = [];
  let cur = resolve(p);
  for (;;) {
    try { return join(realpathSync(cur), ...rest.reverse()); } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
      const up = dirname(cur);
      if (up === cur) throw e;
      rest.push(basename(cur)); cur = up;
    }
  }
}

/** True when `p` is a file inside .claudedocs once every link on the way is followed, and `p` itself is not a link. */
export function realInsideDocs(p) {
  if (!insideDocs(p)) return false;
  let leaf = null;
  try { leaf = lstatSync(resolve(p)); } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  if (leaf?.isSymbolicLink()) return false;
  const rel = relative(realOf(DOCS), realOf(p));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function main(argv) {
  const rest = argv.filter((a) => a !== FLAG);
  if (rest.length === argv.length) {
    console.error(`REFUSED: this prepares a write to the Lane Progress store. Run it only after Dave's yes, with ${FLAG}; nothing written`);
    return 2;
  }
  let out = DEFAULT_OUT;
  if (rest.length === 2 && rest[0] === '--out') out = resolve(rest[1]);
  else if (rest.length !== 0) { console.error('usage: publish-page.mjs --i-have-daves-yes [--out <file under .claudedocs/>]'); return 2; }
  if (!realInsideDocs(out)) { console.error('REFUSED: --out must be a file inside the .claudedocs folder of the repo, with no link or junction on the way out; nothing written'); return 2; }
  const rec = readRecord();
  mkdirSync(dirname(out), { recursive: true });
  if (!realInsideDocs(out)) { console.error('REFUSED: --out must be a file inside the .claudedocs folder of the repo, with no link or junction on the way out; nothing written'); return 2; }
  const text = buildPage();
  writeFileSync(out, JSON.stringify({ text }));
  console.log(`wrote ${out}`);
  console.log('Run next (after Dave\'s yes), the ArtifactData tool:');
  console.log(JSON.stringify({ action: 'set', url: `https://claude.ai/artifact/${rec.artifact}`, collection: 'files', doc_id: 'index.html', file_path: out, if_version: rec.version }));
  console.log(`Then: node scripts/pages/progress/build-page.mjs --record <the version the set returns> --sha ${sha256(text)}`);
  return 0;
}

try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`publish-page: ${e.message}`); process.exitCode = 1; }

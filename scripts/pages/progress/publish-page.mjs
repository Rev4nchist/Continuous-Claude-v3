#!/usr/bin/env node
/**
 * publish-page -- prepares the ONE store write of the Lane Progress page. It never calls the store and it is not part of /pages-update.
 *
 *   node publish-page.mjs --i-have-daves-yes [--out <file under <repo>/.claudedocs/>]
 *
 * It refuses without the flag (exit 2). It writes one JSON file, {"text": <built page>}, only under <repo>/.claudedocs/, and prints the
 * ArtifactData call that a session runs after Dave's yes: action set, collection files, doc_id index.html, if_version = the version in
 * store-copy.json. A store edit made since the snapshot makes that write fail (nothing is written). After it succeeds, run
 * build-page.mjs --record <the new version>. artifacts.json lines 49-51: a Dashboard store takes no page file; this writes a store document.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage, readRecord } from './build-page.mjs';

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

function main(argv) {
  const rest = argv.filter((a) => a !== FLAG);
  if (rest.length === argv.length) {
    console.error(`REFUSED: this prepares a write to the Lane Progress store. Run it only after Dave's yes, with ${FLAG}; nothing written`);
    return 2;
  }
  let out = DEFAULT_OUT;
  if (rest.length === 2 && rest[0] === '--out') out = resolve(rest[1]);
  else if (rest.length !== 0) { console.error('usage: publish-page.mjs --i-have-daves-yes [--out <file under .claudedocs/>]'); return 2; }
  if (!insideDocs(out)) { console.error('REFUSED: --out must be a file inside the .claudedocs folder of the repo; nothing written'); return 2; }
  const rec = readRecord();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ text: buildPage() }));
  console.log(`wrote ${out}`);
  console.log('Run next (after Dave\'s yes), the ArtifactData tool:');
  console.log(JSON.stringify({ action: 'set', url: `https://claude.ai/artifact/${rec.artifact}`, collection: 'files', doc_id: 'index.html', file_path: out, if_version: rec.version }));
  console.log('Then: node scripts/pages/progress/build-page.mjs --record <the version the set returns>');
  return 0;
}

try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`publish-page: ${e.message}`); process.exitCode = 1; }

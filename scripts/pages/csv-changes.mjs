#!/usr/bin/env node
/**
 * csv-changes -- which Lane Progress CSVs changed since the last accepted upload, so a run uploads only those.
 * Usage: node scripts/pages/csv-changes.mjs --dir <run folder>/data [--baseline <file>]            prints CHANGED or UNCHANGED per file, writes nothing
 *        node scripts/pages/csv-changes.mjs --dir <run folder>/data [--baseline <file>] --record <ids>   records the hashes of the named files, after their upload was accepted
 * The baseline (default ~/.claude/state/pages/csv-hashes.json) is written only by --record. A check run never writes it, so the next real run still sees the change.
 * Exit: 0 ok | 1 a file or baseline error | 2 usage.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const hashOf = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function readBaseline(file) {
  if (!fs.existsSync(file)) return {};
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('baseline is not an object');
  return j;
}

/** [{ id, hash, state }] for each .csv in the folder: CHANGED when the hash differs from the baseline or the file is new. */
export function compare(dir, baseline) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort().map((f) => {
    const id = f.slice(0, -4);
    const hash = hashOf(path.join(dir, f));
    return { id, hash, state: baseline[id] === hash ? 'UNCHANGED' : 'CHANGED' };
  });
}

/** The baseline with the named ids set to the hashes in the folder. An id with no file is an error. */
export function record(dir, baseline, ids) {
  const next = { ...baseline };
  for (const id of ids) {
    const file = path.join(dir, `${id}.csv`);
    if (!fs.existsSync(file)) throw new Error(`no file for ${id}`);
    next[id] = hashOf(file);
  }
  return next;
}

const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

export function main(argv, home = os.homedir()) {
  const dir = arg(argv, '--dir');
  if (!dir) { console.error('csv-changes: --dir is required'); return 2; }
  const baseFile = arg(argv, '--baseline') || path.join(home, '.claude', 'state', 'pages', 'csv-hashes.json');
  try {
    const baseline = readBaseline(baseFile);
    const ids = arg(argv, '--record');
    if (ids !== undefined) {
      const next = record(dir, baseline, ids.split(',').filter(Boolean));
      fs.mkdirSync(path.dirname(baseFile), { recursive: true });
      fs.writeFileSync(baseFile, `${JSON.stringify(next, null, 2)}\n`);
      console.log(`recorded ${ids.split(',').filter(Boolean).length}`);
      return 0;
    }
    for (const r of compare(dir, baseline)) console.log(`${r.id}: ${r.state}`);
    return 0;
  } catch (e) { console.error(`csv-changes: ${e.message}`); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

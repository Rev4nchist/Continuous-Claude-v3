#!/usr/bin/env node
/**
 * csv-changes -- which Lane Progress CSVs changed since the last accepted upload, so a run uploads only those.
 * Usage: node scripts/pages/csv-changes.mjs --dir <run folder>/data [--baseline <file>]            prints CHANGED or UNCHANGED per file, writes nothing
 *        node scripts/pages/csv-changes.mjs --dir <run folder>/data [--baseline <file>] --record <ids> [--by <run name>]   records the named files, after their upload was accepted
 * The baseline (default ~/.claude/state/pages/csv-hashes.json) holds one entry per id: {hash, at, by} (the accepted upload, its time to the second, its run). The older plain hash string still reads. It is written only by --record. A check run never writes it, so the next real run still sees the change.
 * Exit: 0 ok | 1 a file or baseline error | 2 usage.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const hashOf = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The baseline as an object with no prototype, so an id such as `__proto__` is an own data property like any other. */
export function readBaseline(file) {
  if (!fs.existsSync(file)) return Object.create(null);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('baseline is not an object');
  return Object.assign(Object.create(null), j);
}

/** Writes the baseline to a temp file in its folder and renames it over the old one, so a failed write never leaves a cut file. */
export function writeBaseline(file, baseline) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(baseline, null, 2)}\n`);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* no temp file to remove */ }
    throw e;
  }
}

/** The hash of one baseline entry: the {hash, at, by} form or the older plain hash string. */
const hashOfEntry = (e) => (typeof e === 'string' ? e : e && typeof e === 'object' && typeof e.hash === 'string' ? e.hash : undefined);

/** [{ id, hash, state }] for each .csv in the folder: CHANGED when the hash differs from the baseline or the file is new. */
export function compare(dir, baseline) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort().map((f) => {
    const id = f.slice(0, -4);
    const hash = hashOf(path.join(dir, f));
    return { id, hash, state: hashOfEntry(baseline[id]) === hash ? 'UNCHANGED' : 'CHANGED' };
  });
}

/** A time to the second: a millisecond digit run can collide with a listed number in a page that shows it. */
const toSecond = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** The baseline with the named ids set to {hash, at, by} for the files in the folder. An id with no file is an error. `stamp` is { at, by }. */
export function record(dir, baseline, ids, stamp = { at: toSecond(Date.now()), by: 'pages-update' }) {
  const next = Object.assign(Object.create(null), baseline);
  for (const id of ids) {
    const file = path.join(dir, `${id}.csv`);
    if (!fs.existsSync(file)) throw new Error(`no file for ${id}`);
    next[id] = { hash: hashOf(file), at: stamp.at, by: stamp.by };
  }
  return next;
}

const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

export function main(argv, home = os.homedir(), nowMs = Date.now()) {
  const dir = arg(argv, '--dir');
  if (!dir) { console.error('csv-changes: --dir is required'); return 2; }
  const baseFile = arg(argv, '--baseline') || path.join(home, '.claude', 'state', 'pages', 'csv-hashes.json');
  try {
    const baseline = readBaseline(baseFile);
    if (argv.includes('--record')) {
      const list = (arg(argv, '--record') || '').split(',').filter((x) => x && !x.startsWith('--'));
      if (!list.length) { console.error('csv-changes: --record needs a comma list of ids'); return 2; }
      const by = arg(argv, '--by') || 'pages-update';
      writeBaseline(baseFile, record(dir, baseline, list, { at: toSecond(nowMs), by }));
      console.log(`recorded ${list.length}`);
      return 0;
    }
    for (const r of compare(dir, baseline)) console.log(`${r.id}: ${r.state}`);
    return 0;
  } catch (e) { console.error(`csv-changes: ${e.message}`); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

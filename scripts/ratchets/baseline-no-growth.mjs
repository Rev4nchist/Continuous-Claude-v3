#!/usr/bin/env node
/**
 * baseline-no-growth.mjs: a { files: { path: count } } baseline may not grow against the base branch (card guards-wire-ci).
 * A guard that reads only the checkout's own baseline lets one pull request raise a limit and the next one use it.
 *
 * Usage: node scripts/ratchets/baseline-no-growth.mjs --base <json> --own <json>
 * Exit 0 = every count of --own is at or under --base. Exit 1 = a count grew, a file is new, or a baseline cannot be read.
 */
import { readFileSync } from 'node:fs';

function filesOf(flag) {
  const at = process.argv.indexOf(flag);
  const file = at < 0 ? undefined : process.argv[at + 1];
  try {
    const files = JSON.parse(readFileSync(file, 'utf8')).files;
    if (!files || typeof files !== 'object') throw new Error('no "files" object');
    return files;
  } catch (e) {
    console.error(`baseline-no-growth: not checked: ${flag} ${file}: ${e.message}`);
    return process.exit(1);
  }
}

const base = filesOf('--base');
const own = filesOf('--own');
const grew = Object.entries(own).filter(([file, n]) => !(Number(n) <= Number(base[file] ?? 0)));
for (const [file, n] of grew) console.error(`GREW: ${file} (${n}, base ${base[file] ?? 0}): a baseline may only shrink`);
console.log(`baseline-no-growth: ${Object.keys(own).length} file(s) in the baseline, ${grew.length} grew`);
process.exit(grew.length ? 1 : 0);

#!/usr/bin/env node
/**
 * publish-count -- accepted Artifact page publishes of today (UTC day), all sessions on this machine.
 * It only reads the budget files that the lane-board hooks write (lane-board-stop-gate.ts, "Publish budget"). It keeps no ledger of its own and adds nothing.
 * Usage: node scripts/pages/publish-count.mjs [--dir <budget dir>] [--now <iso>] [--cap 150]
 * Exit: 0 below the cap | 3 at or above the cap (stop the run) | 1 the folder cannot be read.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BYTES = 65_536;

/** Sum of `n` over the budget files whose `day` is the given UTC day. A bad or oversize file is skipped, as the hook does. */
export function countToday(dir, day) {
  let total = 0; let files = 0; let skipped = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).size > MAX_BYTES) { skipped += 1; continue; }
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && j.day === day && Number.isInteger(j.n) && j.n >= 0) { total += j.n; files += 1; }
    } catch { skipped += 1; }
  }
  return { total, files, skipped };
}

const arg = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

export function main(argv) {
  const dir = arg(argv, '--dir') || path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), '.claude', 'state', 'lane-board-pending', 'budget');
  const now = argv.includes('--now') ? new Date(arg(argv, '--now')) : new Date();
  if (Number.isNaN(now.getTime())) { console.error('publish-count: --now is not a time'); return 1; }
  const cap = argv.includes('--cap') ? Number(arg(argv, '--cap')) : 150;
  if (!Number.isInteger(cap) || cap < 1) { console.error('publish-count: --cap is a whole number of 1 or more'); return 1; }
  const day = now.toISOString().slice(0, 10);
  try {
    const r = countToday(dir, day);
    console.log(`publishes today (UTC ${day}): ${r.total} of ${cap} (files ${r.files}, skipped ${r.skipped})`);
    return r.total >= cap ? 3 : 0;
  } catch (e) { console.error(`publish-count: ${e.message}`); return 1; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

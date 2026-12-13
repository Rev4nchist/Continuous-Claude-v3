#!/usr/bin/env node
// stamp-keep CLI (card prepr-stamp-disjoint-merge). Run it in the card's folder, after a merge of fork/main and before the push.
//   node scripts/github/stamp-keep.mjs --check    read only: the verdict of the predicate, and why
//   node scripts/github/stamp-keep.mjs --carry    run the predicate, then move the stamp, the review pick and the Land tap to the new head
// It takes the FOLDER only. A head, key, stamp path or verdict never comes from a flag: any other flag or word is refused (aegis 12-12).
// Exit: 0 ok, 1 not ok (the old rule stands: the merge voids the stamp), 2 usage.
import { carryFromCwd, stampKeep } from './lib/stamp-keep.mjs';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const modes = args.filter((a) => a === '--check' || a === '--carry');
const rest = args.filter((a) => a !== '--check' && a !== '--carry' && a !== '--json');
if (rest.length > 0 || modes.length !== 1) {
  console.error(`stamp-keep: ${rest.length ? `${rest[0]} is not allowed: the carry takes the folder only (no head, key, stamp or verdict flag)` : 'use exactly one of --check or --carry (the folder only)'}`);
  process.exit(2);
}
const json = args.includes('--json');
const say = (obj) => (json ? console.log(JSON.stringify(obj)) : console.log(obj.ok ? `stamp-keep: ok${obj.noop ? ' (no merge since the stamp)' : ''}${obj.carried ? `, carried: ${obj.carried.join(', ') || 'nothing'}` : ''}` : `stamp-keep: the stamp is voided: ${obj.why}`));

try {
  const cwd = process.cwd();
  let out;
  if (modes[0] === '--carry') out = await carryFromCwd({ cwd });
  else {
    const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', windowsHide: true });
    if (top.status !== 0) out = { ok: false, why: 'not a git checkout' };
    else {
      let stamp = null;
      try { stamp = JSON.parse(readFileSync(path.join(top.stdout.trim(), '.claude', 'cache', 'pre-pr', 'stamp.json'), 'utf8')); } catch { /* no stamp */ }
      const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', windowsHide: true }).stdout.trim().toLowerCase();
      out = stamp ? await stampKeep({ stamp, head, cwd, bodySha: stamp.body_sha256 }) : { ok: false, why: 'no stamp file' };
    }
  }
  // Seat review, item G: --check passes the body hash of the stamp itself, so it cannot see a PR body that changed on GitHub. Only --carry reads the body there.
  if (modes[0] === '--check' && !json) console.error('stamp-keep: --check does not check the PR body on GitHub; --carry does');
  if (!out.ok) { if (json) say(out); else console.error(`stamp-keep: the stamp is voided: ${out.why}`); process.exit(1); }
  say(out);
} catch (err) {
  console.error(`stamp-keep: ${String(err?.message ?? err).split('\n')[0]}`);
  process.exit(2);
}

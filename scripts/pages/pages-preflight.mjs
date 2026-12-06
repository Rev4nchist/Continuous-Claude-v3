#!/usr/bin/env node
/**
 * pages-preflight -- step 1 of /pages-update as code. It fails closed before any publish.
 * It reads no claude.ai page and sends nothing. The seat saves each Artifact read output as a byte copy in the run folder; this script parses the copies.
 *
 * Usage: node scripts/pages/pages-preflight.mjs --base <iso> [--page <name>=<saved read file>]... [--budget-dir <dir>] [--now <iso>]
 *   --base   the as-of of the build base (facts.asof.iso). A live page whose as-of is newer stops the run.
 *   --page   a pinned page name (today, progress) and its saved read. At least one is required. A name with no pin, or a repeated name, is a usage error.
 *   --now    tests only: it needs the env flag PAGES_PREFLIGHT_TEST=1, else exit 2. The run takes the clock from the machine.
 * Prints one clock line, one line per check, the publish count line of publish-count.mjs, and a last line "preflight: PASS" or "preflight: STOP".
 * Exit: 0 pass | 1 a stop (newer as-of, title not pinned, missing title or marker, unreadable file, retired page, budget folder unreadable)
 *       | 2 usage | 3 the publish budget is at the cap. Exit 3 comes only from the publish-count budget check (countToday), never from a parse error.
 * The budget is read, never recounted: publish-count.mjs main does the count and picks the exit.
 * The pin table is the only page-specific data. A8 moves it to .claude/artifacts.json: the checks here read the table, not the page name.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chicago, pickDay } from './collect-facts.mjs';
import { main as budgetMain } from './publish-count.mjs';

/**
 * Pinned pages. `checks` lists what the saved read must satisfy: 'title' (one of `titles`), 'asof' (the Today marker, not newer than --base).
 * `refused` is a retired page: any saved read of it stops the run.
 * Lane Progress data is a Dashboard-type store: a page read returns the type's page, not our data, so it has no as-of marker.
 * Its as-of check comes with one shared clock (card B5). "Builder Day Plan" is the old Today title until the first Today publish.
 */
export const PINS = {
  today: { id: 'Kce9uoo2xouCuPoTFtM5hW', titles: ['Today', 'Builder Day Plan'], checks: ['title', 'asof'] },
  progress: { id: 'KfZaHmiWeLjGdX9x1Niggi', titles: ['CCv3 Lane Progress'], checks: ['title'] },
  finish: { id: 'EdBj6CPaGXx4PrvhBP2Nkj', refused: 'the Finish Line page is retired (2026-12-05); its artifact points to CCv3 v1 Done. Never publish to it.' },
};

const TITLE = /<title>([\s\S]*?)<\/title>/i;
const ASOF = /\bvar a=(\d{13})\b/; // today-render.mjs: the build time in epoch ms

/** The checks of one saved read. Returns { lines, ok }. */
export function checkPage(name, pin, text, baseMs) {
  const lines = []; let ok = true;
  const stop = (s) => { lines.push(`STOP ${name}: ${s}`); ok = false; };
  if (pin.refused) { stop(pin.refused); return { lines, ok }; }
  if (pin.checks.includes('title')) {
    const m = TITLE.exec(text);
    const title = m ? m[1].trim() : '';
    if (!title) stop('no title in the saved read');
    else if (!pin.titles.includes(title)) stop(`title "${title.slice(0, 60)}" is not one of: ${pin.titles.join(', ')}`);
    else lines.push(`ok ${name}: title "${title}"`);
  }
  if (pin.checks.includes('asof')) {
    const m = ASOF.exec(text);
    if (!m) stop('no as-of marker in the saved read');
    else {
      const asof = Number(m[1]);
      const iso = new Date(asof).toISOString();
      if (asof > baseMs) stop(`live as-of ${iso} is newer than the base ${new Date(baseMs).toISOString()}`);
      else lines.push(`ok ${name}: as-of ${iso} is not newer than the base`);
    }
  }
  return { lines, ok };
}

const usage = (why) => { console.error(`pages-preflight: ${why}`); return 2; };

export function main(argv) {
  const opts = { pages: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]; const v = argv[i + 1];
    if (a === '--base' || a === '--now' || a === '--budget-dir') { if (v === undefined) return usage(`${a} needs a value`); opts[a.slice(2)] = v; i += 1; }
    else if (a === '--page') { if (v === undefined) return usage('--page needs name=file'); opts.pages.push(v); i += 1; }
    else return usage(`unknown argument ${a}`);
  }
  const baseMs = Date.parse(opts.base ?? '');
  if (!opts.base || Number.isNaN(baseMs)) return usage('--base is required and must be an ISO time');
  if (opts.now !== undefined && process.env.PAGES_PREFLIGHT_TEST !== '1') return usage('--now is for tests only (set PAGES_PREFLIGHT_TEST=1); the run takes the clock from the machine');
  if (!opts.pages.length) return usage('give at least one --page name=file (SKILL.md step 1 needs the Today and Lane Progress reads)');
  const nowMs = opts.now === undefined ? Date.now() : Date.parse(opts.now);
  if (Number.isNaN(nowMs)) return usage('--now is not a time');
  const seen = new Set(); const jobs = [];
  for (const p of opts.pages) {
    const eq = p.indexOf('=');
    const name = eq > 0 ? p.slice(0, eq) : '';
    if (!name || eq === p.length - 1) return usage(`--page ${p}: use name=file`);
    if (!Object.hasOwn(PINS, name)) return usage(`--page ${name}: no pin (pinned: ${Object.keys(PINS).join(', ')})`);
    if (seen.has(name)) return usage(`--page ${name} is given twice`);
    seen.add(name); jobs.push({ name, file: p.slice(eq + 1) });
  }

  const c = chicago(nowMs); const d = pickDay(nowMs);
  console.log(`clock: ${new Date(nowMs).toISOString()} | Chicago ${c.date} ${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')} | day ${d.day} (${d.why})`);

  let stopped = false;
  for (const { name, file } of jobs) {
    let text;
    try { text = fs.readFileSync(path.resolve(file), 'utf8'); } catch { console.log(`STOP ${name}: the saved read is missing or unreadable: ${file}`); stopped = true; continue; }
    const r = checkPage(name, PINS[name], text, baseMs);
    r.lines.forEach((l) => console.log(l));
    if (!r.ok) stopped = true;
  }

  const budgetArgs = ['--now', new Date(nowMs).toISOString(), ...(opts['budget-dir'] ? ['--dir', opts['budget-dir']] : [])];
  const budget = budgetMain(budgetArgs); // 0 below the cap | 3 at or over it | 1 the folder cannot be read
  if (budget === 1) stopped = true;
  const code = stopped ? 1 : budget === 3 ? 3 : 0;
  console.log(code === 0 ? 'preflight: PASS' : 'preflight: STOP');
  return code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

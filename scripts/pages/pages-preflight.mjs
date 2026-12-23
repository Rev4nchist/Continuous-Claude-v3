#!/usr/bin/env node
/**
 * pages-preflight -- step 1 of /pages-update as code. It fails closed before any publish.
 * It reads no claude.ai page and sends nothing. The seat saves each Artifact read output as a byte copy in the run folder; this script parses the copies.
 *
 * Usage: node scripts/pages/pages-preflight.mjs --base <iso> [--page <name>=<saved read file>]... [--store-meta <name>=<saved store record>]... [--budget-dir <dir>] [--now <iso>] [--artifacts <file>]
 *   --base   the as-of of the build base (facts.asof.iso). A live page whose as-of is newer stops the run.
 *   --page   a pinned page name (today, progress) and its saved read. At least one is required. A name with no pin, or a repeated name, is a usage error.
 *   --store-meta  for a page whose entry has content_model dashboard-store: the store record dash/meta as ArtifactData saves it (get with out_dir).
 *            A read of such a page holds the title of the type ("Dashboard"), so the check takes the title from that file. A record that cannot
 *            be read, or that holds no title, stops the run.
 *   --now    tests only: it needs the env flag PAGES_PREFLIGHT_TEST=1, else exit 2. The run takes the clock from the machine.
 *   --artifacts  tests only, same flag: a registry file in place of .claude/artifacts.json.
 * Prints one clock line, one line per check, the publish count line of publish-count.mjs, and a last line "preflight: PASS" or "preflight: STOP".
 * Exit: 0 pass | 1 a stop (newer as-of, title not pinned, missing title or marker, unreadable file, retired page, budget folder unreadable)
 *       | 2 usage (also: a page name with no pin in the registry, or a pin with no checks list) | 3 the publish budget is at the cap. Exit 3 comes only from the publish-count budget check (countToday), never from a parse error.
 * The budget is read, never recounted: publish-count.mjs main does the count and picks the exit.
 * The pins live in .claude/artifacts.json (card pages-pins-one-source): an entry with a `pin` block {name, titles, checks}, or a `deny` text for a retired page.
 * The checks here read the pin, not the page name. A second pin list is a defect.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chicago, pickDay } from './collect-facts.mjs';
import { main as budgetMain } from './publish-count.mjs';

const DEFAULT_REGISTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude', 'artifacts.json');
const CHECKS = new Set(['title', 'asof']);

/**
 * The pins, read from the registry file. An entry with a `pin` block is a pinned page. `checks` lists what the saved read must satisfy:
 * 'title' (one of `titles`), 'asof' (the Today marker, not newer than --base). A `deny` text on the entry is a retired page: any saved read of it stops the run.
 * Lane Progress data is a Dashboard-type store: a page read returns the type's page, not our data, so its pin holds no 'asof'.
 * Returns { pins, error }. A file that cannot be read or parsed, a repeated name or a pin that is not whole is an error.
 */
export function loadPins(file = DEFAULT_REGISTRY) {
  let entries;
  try { entries = JSON.parse(fs.readFileSync(file, 'utf8')).artifacts; } catch (err) { return { pins: {}, error: `the registry ${file} cannot be read: ${err.message}` }; }
  if (!Array.isArray(entries)) return { pins: {}, error: `the registry ${file} has no artifacts list` };
  const pins = {};
  for (const e of entries) {
    if (!e || !e.pin) continue;
    const name = e.pin.name;
    if (typeof name !== 'string' || !name) return { pins: {}, error: `entry ${e.id}: pin.name is missing` };
    if (Object.hasOwn(pins, name)) return { pins: {}, error: `pin ${name} is in the registry twice` };
    if (typeof e.deny === 'string' && e.deny) { pins[name] = { id: e.url, refused: e.deny }; continue; }
    const { titles, checks } = e.pin;
    if (!Array.isArray(checks) || !checks.length || !checks.every((c) => CHECKS.has(c))) return { pins: {}, error: `entry ${e.id}: pin.checks must list title and asof only, at least one` };
    if (checks.includes('title') && (!Array.isArray(titles) || !titles.length)) return { pins: {}, error: `entry ${e.id}: pin.titles is missing` };
    pins[name] = { id: e.url, titles, checks, store: e.content_model === 'dashboard-store' };
  }
  return { pins, error: null };
}

const TITLE = /<title>([\s\S]*?)<\/title>/i;
const ASOF = /\bvar a=(\d{13})\b/; // today-render.mjs: the build time in epoch ms

// The <title> a saved read of a Dashboard-type page holds: the type's, not the page's own.
const STORE_TYPE_TITLE = 'Dashboard';

/** The checks of one saved read. Returns { lines, ok }. */
export function checkPage(name, pin, text, baseMs, storeTitle) {
  const lines = []; let ok = true;
  const stop = (s) => { lines.push(`STOP ${name}: ${s}`); ok = false; };
  if (pin.refused) { stop(pin.refused); return { lines, ok }; }
  if (pin.checks.includes('title')) {
    const m = TITLE.exec(text);
    let title = m ? m[1].trim() : '';
    // Both must hold: the saved read is a Dashboard-type page, and the store title is a pinned one. Any other saved title is judged as it is.
    if (pin.store && title === STORE_TYPE_TITLE && storeTitle !== undefined) title = storeTitle.trim();
    // Page and store text is written by people and this output is read by a model: the printed copy never starts a new line.
    // The pin check reads the title as it is, so a control character cannot turn a wrong title into a pinned one.
    const shown = title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
    if (!title) stop('no title in the saved read');
    else if (!pin.titles.includes(title)) stop(`title "${shown.slice(0, 60)}" is not one of: ${pin.titles.join(', ')}`);
    else lines.push(`ok ${name}: title "${shown}"`);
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
  const opts = { pages: [], storeMetas: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]; const v = argv[i + 1];
    if (a === '--base' || a === '--now' || a === '--budget-dir' || a === '--artifacts') { if (v === undefined) return usage(`${a} needs a value`); opts[a.slice(2)] = v; i += 1; }
    else if (a === '--store-meta') { if (v === undefined) return usage('--store-meta needs name=file'); opts.storeMetas.push(v); i += 1; }
    else if (a === '--page') { if (v === undefined) return usage('--page needs name=file'); opts.pages.push(v); i += 1; }
    else return usage(`unknown argument ${a}`);
  }
  const baseMs = Date.parse(opts.base ?? '');
  if (!opts.base || Number.isNaN(baseMs)) return usage('--base is required and must be an ISO time');
  if (opts.now !== undefined && process.env.PAGES_PREFLIGHT_TEST !== '1') return usage('--now is for tests only (set PAGES_PREFLIGHT_TEST=1); the run takes the clock from the machine');
  if (!opts.pages.length) return usage('give at least one --page name=file (SKILL.md step 1 needs the Today and Lane Progress reads)');
  if (opts.artifacts !== undefined && process.env.PAGES_PREFLIGHT_TEST !== '1') return usage('--artifacts is for tests only (set PAGES_PREFLIGHT_TEST=1); the run reads .claude/artifacts.json');
  const nowMs = opts.now === undefined ? Date.now() : Date.parse(opts.now);
  if (Number.isNaN(nowMs)) return usage('--now is not a time');
  const { pins, error } = loadPins(opts.artifacts);
  if (error) return usage(error);
  const seen = new Set(); const jobs = [];
  for (const p of opts.pages) {
    const eq = p.indexOf('=');
    const name = eq > 0 ? p.slice(0, eq) : '';
    if (!name || eq === p.length - 1) return usage(`--page ${p}: use name=file`);
    if (!Object.hasOwn(pins, name)) return usage(`--page ${name}: no pin in artifacts.json (pinned: ${Object.keys(pins).join(', ')})`);
    if (seen.has(name)) return usage(`--page ${name} is given twice`);
    seen.add(name); jobs.push({ name, file: p.slice(eq + 1) });
  }
  const storeMetas = new Map();
  for (const s of opts.storeMetas) {
    const eq = s.indexOf('=');
    const name = eq > 0 ? s.slice(0, eq) : '';
    if (!name || eq === s.length - 1) return usage(`--store-meta ${s}: use name=file`);
    if (!seen.has(name) || !pins[name].store) return usage(`--store-meta ${name}: give it only with --page ${name}, for a dashboard-store page`);
    if (storeMetas.has(name)) return usage(`--store-meta ${name} is given twice`);
    storeMetas.set(name, s.slice(eq + 1));
  }

  const c = chicago(nowMs); const d = pickDay(nowMs);
  console.log(`clock: ${new Date(nowMs).toISOString()} | Chicago ${c.date} ${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')} | day ${d.day} (${d.why})`);

  let stopped = false;
  for (const { name, file } of jobs) {
    let text;
    try { text = fs.readFileSync(path.resolve(file), 'utf8'); } catch { console.log(`STOP ${name}: the saved read is missing or unreadable: ${file}`); stopped = true; continue; }
    let storeTitle;
    if (storeMetas.has(name)) {
      const meta = storeMetas.get(name);
      try { storeTitle = JSON.parse(fs.readFileSync(path.resolve(meta), 'utf8'))?.title; } catch { console.log(`STOP ${name}: the store record is missing or unreadable: ${meta}`); stopped = true; continue; }
      if (typeof storeTitle !== 'string' || !storeTitle.trim()) { console.log(`STOP ${name}: no title in the store record: ${meta}`); stopped = true; continue; }
    }
    const r = checkPage(name, pins[name], text, baseMs, storeTitle);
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

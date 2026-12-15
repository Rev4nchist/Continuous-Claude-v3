#!/usr/bin/env node
/**
 * One-time migration (card t3-old-approvals; aegis R2 on t3-guard-send-flow).
 *
 * Before the shared header rule, the T3 seat could change its own brief header to "Dave-Reviewed: yes", and the sender
 * sent any brief with that line. Nothing tells a seat approval from a Dave approval. This script marks every approved
 * brief "Dave-Reviewed: old-approval". The sender then refuses it until Dave changes the word back to "yes" by hand.
 *
 * It reads the header with the same rule as the guard and the sender (brief-header.mjs) and changes exactly one line of
 * each approved brief. A summary file, a pending brief, a brief with no header and a file that is not .md stay as they are.
 * A dry run (the default) lists and writes nothing. --apply runs once: it writes a ledger, and a second --apply refuses,
 * so a "yes" that Dave typed after the migration is never marked again.
 *
 *   node scripts/coordination/t3-old-approvals.mjs            list the approved briefs
 *   node scripts/coordination/t3-old-approvals.mjs --apply    mark them, once
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isApproved, isSummaryName, reviewLines } from './brief-header.mjs';

export const OLD_WORD = 'old-approval';
const MARKED_LINE = `Dave-Reviewed: ${OLD_WORD}`;

function stop(code, message) {
  const err = new Error(message);
  err.exitCode = code;
  throw err;
}

/** The text with its one approved review line replaced, or null when the line cannot be found exactly once in the header. */
export function markText(text) {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const body = text.slice(bom.length);
  const [line] = reviewLines(body);
  const parts = body.split(/(\r?\n)/);
  const at = parts.findIndex((part, i) => i % 2 === 0 && part === line);
  if (at === -1) return null;
  parts[at] = MARKED_LINE;
  const next = bom + parts.join('');
  return !isApproved(next) && reviewLines(next).length === 1 ? next : null;
}

function writeWhole(path, text) {
  const tmp = join(dirname(path), `.t3-old-approvals-${process.pid}.tmp`);
  try {
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, path);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* nothing to remove */ }
    throw err;
  }
}

/**
 * List (and with apply, mark) the approved briefs in one folder.
 * @param {string} dir the carrier folder, flat .md files
 * @param {{apply?: boolean, ledger?: string}} [opts] ledger: a file that proves the run happened; apply refuses when it exists
 * @returns {{found: string[], changed: string[]}}
 */
export function markOldApprovals(dir, { apply = false, ledger } = {}) {
  if (apply && ledger && existsSync(ledger)) {
    stop(1, 'REFUSED: the old-approval migration already ran (ledger found); a yes Dave typed since then must stay; nothing changed');
  }
  const found = [];
  const changed = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.md') || isSummaryName(name)) continue;
    const path = join(dir, name);
    if (!lstatSync(path).isFile()) continue;
    const text = readFileSync(path, 'utf8');
    if (!isApproved(text)) continue;
    found.push(name);
    if (!apply) continue;
    const next = markText(text);
    if (next === null) continue;
    writeWhole(path, next);
    changed.push(name);
  }
  if (apply && ledger) {
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, `${JSON.stringify({ found, changed }, null, 2)}\n`, 'utf8');
  }
  return { found, changed };
}

async function main() {
  const { repoPath } = await import('./canon-home.mjs');
  const apply = process.argv.includes('--apply');
  const primary = repoPath();
  const dir = join(primary, '.claudedocs', 'adversarial');
  const ledger = join(primary, '.claudedocs', 'e2e-t3-old-approvals', 'applied.json');
  const { found, changed } = markOldApprovals(dir, { apply, ledger });
  console.log(apply ? `marked ${changed.length} of ${found.length} approved briefs as ${OLD_WORD}` : `${found.length} approved briefs would be marked (dry run, nothing written)`);
  for (const name of apply ? changed : found) console.log(`  ${name}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(err.exitCode ?? 2);
  });
}

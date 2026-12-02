#!/usr/bin/env node
/**
 * A fake of scripts/pages/collect-facts.mjs for the e2e server (card aos-home-poll-cache). The server runs it when AGENTIC_OS_COLLECT_SCRIPT
 * names this file and the pages folder holds no facts.json. Same arguments as the real collector: `--no-gh --out <file>`.
 *
 * It reads `collector.json` from the pages folder (AGENTIC_OS_PAGES_DIR): { delayMs, facts }. It waits `delayMs`, writes `facts` to the
 * --out file and exits 0. With no `collector.json` it writes nothing and exits 2, as the real collector does when a source failed.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const outIndex = argv.indexOf('--out');
const out = outIndex >= 0 ? argv[outIndex + 1] : null;
const dir = process.env.AGENTIC_OS_PAGES_DIR;
const file = dir ? join(dir, 'collector.json') : null;

if (!out || !file || !existsSync(file)) process.exit(2);
const { delayMs = 0, facts } = JSON.parse(readFileSync(file, 'utf8'));
setTimeout(() => {
  writeFileSync(out, JSON.stringify(facts));
  process.exit(0);
}, delayMs);

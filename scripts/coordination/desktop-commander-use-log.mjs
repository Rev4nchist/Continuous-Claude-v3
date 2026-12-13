#!/usr/bin/env node
// desktop-commander use log (card mcp-and-embedding-trim, 2026-12-13).
// Counts desktop-commander tool calls from the session transcripts Claude Code already writes.
// Read only. It registers no hook and writes nothing unless --out is given.
//
//   node scripts/coordination/desktop-commander-use-log.mjs [--days N] [--since YYYY-MM-DD]
//        [--root <projects dir>] [--out <file.json>]
//
// A call is one tool_use block whose name starts with the desktop-commander prefix.
// Day 14 of the trial: run with --days 14 and show Dave the totals before any pin or disable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export const PREFIX = 'mcp__plugin_desktop-commander_desktop-commander__';

export function parseArgs(argv) {
  const a = { days: null, since: null, root: path.join(os.homedir(), '.claude', 'projects'), out: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--days') a.days = Number(argv[++i]);
    else if (k === '--since') a.since = argv[++i];
    else if (k === '--root') a.root = argv[++i];
    else if (k === '--out') a.out = argv[++i];
  }
  return a;
}

/** Day key in local time, so the day matches Dave's clock. */
export function dayKey(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The desktop-commander tool names called in one transcript line. */
export function callsInLine(line) {
  if (!line.includes(PREFIX)) return [];
  let rec;
  try {
    rec = JSON.parse(line);
  } catch {
    return [];
  }
  const content = rec?.message?.content;
  if (!Array.isArray(content)) return [];
  return content
    .filter((b) => b?.type === 'tool_use' && typeof b.name === 'string' && b.name.startsWith(PREFIX))
    .map((b) => b.name.slice(PREFIX.length));
}

function* transcriptFiles(root) {
  let dirs;
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith('.jsonl')) yield path.join(dir, f.name);
      else if (f.isDirectory()) {
        const sub = path.join(dir, f.name, 'subagents');
        if (fs.existsSync(sub)) {
          for (const s of fs.readdirSync(sub)) if (s.endsWith('.jsonl')) yield path.join(sub, s);
        }
      }
    }
  }
}

export async function scan({ root, since }) {
  const byDay = {};
  const byTool = {};
  const sessions = new Set();
  let total = 0;
  let files = 0;
  for (const file of transcriptFiles(root)) {
    files++;
    const sid = path.basename(file, '.jsonl');
    const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
    for await (const line of rl) {
      const names = callsInLine(line);
      if (!names.length) continue;
      let ts = null;
      try {
        ts = JSON.parse(line).timestamp;
      } catch {
        /* callsInLine parsed it already */
      }
      const day = ts ? dayKey(ts) : null;
      if (!day || (since && day < since)) continue;
      for (const n of names) {
        total++;
        byDay[day] = (byDay[day] ?? 0) + 1;
        byTool[n] = (byTool[n] ?? 0) + 1;
        sessions.add(sid);
      }
    }
  }
  return { total, sessions: sessions.size, filesScanned: files, byDay, byTool };
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  let since = a.since;
  if (!since && a.days) since = dayKey(Date.now() - (a.days - 1) * 86400000);
  const result = { since: since ?? null, ...(await scan({ root: a.root, since })) };
  const text = JSON.stringify(result, null, 2);
  if (a.out) fs.writeFileSync(a.out, text + '\n');
  console.log(text);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))) {
  main();
}

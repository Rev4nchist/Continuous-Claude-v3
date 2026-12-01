#!/usr/bin/env node
// Compact metrics probe. Read-only: reads session transcripts, writes nothing unless --out is given.
// Reproduces the compaction baseline (count, per day, context at compact, first-turn cache write
// and hit rate) and splits it by role (seat, builder). It also attributes the first turn after a
// compact to blocks (summary, instructions, skills, deferred tools, hooks, system prompt, tool schemas).
//
// Usage: node scripts/reports/compact-metrics.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD]
//          [--dir <transcript folder>] [--utc-offset -6] [--json] [--out <file>]
// Defaults: window 2026-11-24 to 2026-11-30 (the baseline week), offset -6 (Central, as in the report).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const BLOCKS = [
  'summary', 'instructions', 'reread_files', 'skills_invoked', 'skill_listing', 'deferred_tools',
  'agent_listing', 'mcp_instructions', 'hooks', 'other_attachments',
];
const ATTACHMENT_BLOCK = {
  instructions: 'instructions', file: 'reread_files', compact_file_reference: 'reread_files',
  invoked_skills: 'skills_invoked', skill_listing: 'skill_listing',
  deferred_tools_delta: 'deferred_tools', deferred_tools_record: 'deferred_tools',
  agent_listing_delta: 'agent_listing', mcp_instructions_delta: 'mcp_instructions',
  hook_success: 'hooks', hook_additional_context: 'hooks', hook_system_message: 'hooks',
};
// Records that carry no model-visible text, or only describe the request: never counted.
const IGNORED_TYPES = new Set([
  'prompt_snapshot', 'api-request-shape', 'api-request-blob', 'api-request', 'data-flow-records',
  'file-history-snapshot', 'last-prompt', 'custom-title', 'agent-name', 'mode', 'permission-mode',
  'session-owner', 'atis-latch', 'frame-link', 'bridge-session',
]);
const CHARS_PER_TOKEN = 4;

export const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const percentile = (a, p) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

export function localDay(ts, utcOffsetHours) {
  return new Date(Date.parse(ts) + utcOffsetHours * 3600e3).toISOString().slice(0, 10);
}
// Window edges as UTC instants: local day start of `from`, local day end of `to`.
export function windowEdges(from, to, utcOffsetHours) {
  const edge = (day, plusDays) => Date.parse(`${day}T00:00:00.000Z`) + plusDays * 864e5 - utcOffsetHours * 3600e3;
  return { start: edge(from, 0), end: edge(to, 1) };
}

// One streaming pass over one transcript. Returns the facts the report needs.
export async function scanTranscript(file) {
  const sid = path.basename(file, '.jsonl');
  const sid8 = sid.slice(0, 8);
  const S = { sid, role: 'builder', bounds: [], turns: new Map(), shapes: new Map(), apiShape: [] };
  let open = null; // the boundary whose first turn is still to come
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    if (line.includes('You are RE program seat #' + sid8)) S.role = 'seat';
    const wanted = line.includes('"type":"assistant"') || line.includes('compact_boundary') ||
      open || line.startsWith('{"type":"api-request');
    if (!wanted) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (r.type === 'system' && r.subtype === 'compact_boundary') {
      const m = r.compactMetadata || {};
      open = { uuid: r.uuid, ts: r.timestamp, trigger: m.trigger, pre: m.preTokens, post: m.postTokens, dur: m.durationMs, blocks: {}, shapeHash: null, first: null };
      S.bounds.push(open);
      continue;
    }
    if (r.type === 'api-request-shape' && r.shapeHash) {
      S.shapes.set(r.shapeHash, { toolsChars: JSON.stringify(r.shape?.tools ?? '').length, systemChars: JSON.stringify(r.shape?.system ?? '').length });
      continue;
    }
    if (r.type === 'api-request') { if (open && !open.shapeHash) open.shapeHash = r.shapeHash || null; continue; }
    if (r.type === 'assistant' && !r.isSidechain) {
      const m = r.message || {}, u = m.usage;
      if (u && m.id && m.model !== '<synthetic>' && !S.turns.has(m.id)) {
        const total = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
        if (total > 0) {
          const t = { ts: r.timestamp, i: u.input_tokens || 0, cc: u.cache_creation_input_tokens || 0, cr: u.cache_read_input_tokens || 0 };
          S.turns.set(m.id, t);
          if (open && !open.first) { open.first = t; open = null; }
        }
      }
      continue;
    }
    if (open) addBlock(open, r);
  }
  return S;
}

function addBlock(b, r) {
  if (IGNORED_TYPES.has(r.type)) return;
  let name = null, payload = null;
  if (r.type === 'user' && r.isCompactSummary) { name = 'summary'; payload = r.message?.content; }
  else if (r.type === 'attachment' && r.attachment) {
    name = ATTACHMENT_BLOCK[r.attachment.type] || 'other_attachments';
    payload = r.attachment;
  }
  if (!name) return;
  b.blocks[name] = (b.blocks[name] || 0) + JSON.stringify(payload ?? '').length;
}

const ratio = (t) => t.cr / (t.cr + t.cc + t.i);

// Facts about each deduplicated boundary inside the window.
export function collect(sessions, win, utcOffsetHours) {
  const seen = new Set();
  const rows = [];
  for (const S of sessions) {
    const all = S.bounds.map((b) => b.ts).sort();
    const turns = [...S.turns.values()].sort((a, b) => (a.ts < b.ts ? -1 : 1));
    for (const b of S.bounds) {
      const t = Date.parse(b.ts);
      if (seen.has(b.uuid) || t <= win.start || t >= win.end) continue;
      seen.add(b.uuid);
      const prev = all.filter((x) => x < b.ts).pop() || '';
      const next = all.find((x) => x > b.ts) || '9';
      const before = turns.filter((x) => x.ts < b.ts && x.ts > prev).slice(-5);
      const after = turns.filter((x) => x.ts > b.ts && x.ts < next).slice(0, 5);
      const shape = b.shapeHash ? S.shapes.get(b.shapeHash) : null;
      rows.push({
        sid: S.sid, role: S.role, day: localDay(b.ts, utcOffsetHours), trigger: b.trigger, pre: b.pre, post: b.post, dur: b.dur,
        hitBefore: before.length ? mean(before.map(ratio)) : null,
        hitAfter: after.length ? mean(after.map(ratio)) : null,
        first: b.first, blocks: b.blocks, shape,
      });
    }
  }
  return rows;
}

const nums = (rows, f) => rows.map(f).filter((x) => typeof x === 'number' && !Number.isNaN(x));
const estTok = (chars) => Math.round(chars / CHARS_PER_TOKEN);

export function summarize(rows) {
  const perDay = {};
  for (const r of rows) perDay[r.day] = (perDay[r.day] || 0) + 1;
  const withFirst = rows.filter((r) => r.first);
  // The baseline row counts only compacts with turns on both sides, so the rates match the report.
  const paired = withFirst.filter((r) => r.hitBefore != null && r.hitAfter != null);
  const total = (r) => r.first.i + r.first.cc + r.first.cr;
  const block = {};
  for (const n of BLOCKS) block[n] = median(withFirst.filter((r) => r.blocks[n]).map((r) => estTok(r.blocks[n]))) ?? 0;
  const withShape = withFirst.filter((r) => r.shape);
  return {
    compacts: rows.length,
    triggers: rows.reduce((a, r) => ((a[r.trigger] = (a[r.trigger] || 0) + 1), a), {}),
    per_day: perDay,
    per_day_median: median(Object.values(perDay)),
    context_at_compact: { median: median(nums(rows, (r) => r.pre)), p90: percentile(nums(rows, (r) => r.pre), 0.9) },
    context_after_compact: { median: median(nums(rows, (r) => r.post)) },
    duration_seconds_median: (median(nums(rows, (r) => r.dur)) ?? 0) / 1000,
    first_turn: {
      n: paired.length,
      cache_creation_median: median(paired.map((r) => r.first.cc)),
      cache_read_median: median(paired.map((r) => r.first.cr)),
      hit_rate_mean: mean(paired.map((r) => ratio(r.first))),
      hit_rate_median: median(paired.map((r) => ratio(r.first))),
    },
    hit_rate_five_turns: { before: mean(paired.map((r) => r.hitBefore)), after: mean(paired.map((r) => r.hitAfter)) },
    first_turn_blocks_est_tokens_median: {
      ...block,
      system_prompt: withShape.length ? median(withShape.map((r) => estTok(r.shape.systemChars))) : null,
      tool_schemas: withShape.length ? median(withShape.map((r) => estTok(r.shape.toolsChars))) : null,
      first_turn_total_input_median: median(withFirst.map(total)),
      boundaries_with_shape: withShape.length,
    },
  };
}

export function buildReport(sessions, opts) {
  const win = windowEdges(opts.from, opts.to, opts.utcOffset);
  const rows = collect(sessions, win, opts.utcOffset);
  const roles = {};
  for (const role of ['seat', 'builder']) {
    const sub = rows.filter((r) => r.role === role);
    roles[role] = { sessions: new Set(sub.map((r) => r.sid)).size, ...summarize(sub) };
  }
  return {
    window: { from: opts.from, to: opts.to, utc_offset_hours: opts.utcOffset },
    method: 'Compacts are deduplicated by boundary uuid. Role is seat when the transcript shows "You are RE program seat #<own sid8>", else builder. Block sizes are chars/4 estimates of the records between the boundary and the first assistant turn; system_prompt and tool_schemas come from api-request-shape records when present.',
    all: { sessions: new Set(rows.map((r) => r.sid)).size, ...summarize(rows) },
    by_role: roles,
  };
}

const f = (n) => (n == null ? 'n/a' : Math.round(n).toLocaleString('en-US'));
const p = (n) => (n == null ? 'n/a' : n.toFixed(3));

export function renderText(rep) {
  const out = [`Compact metrics ${rep.window.from} to ${rep.window.to} (UTC${rep.window.utc_offset_hours})`];
  const section = (name, s) => {
    out.push('', `== ${name}: ${s.compacts} compacts in ${s.sessions} sessions, triggers ${JSON.stringify(s.triggers)}`);
    out.push(`median per day ${s.per_day_median}; context at compact median ${f(s.context_at_compact.median)} (p90 ${f(s.context_at_compact.p90)}); after ${f(s.context_after_compact.median)}; ${s.duration_seconds_median.toFixed(1)} s each`);
    out.push(`first turn after: cache write median ${f(s.first_turn.cache_creation_median)}, read ${f(s.first_turn.cache_read_median)}, hit ${p(s.first_turn.hit_rate_mean)} (n ${s.first_turn.n})`);
    out.push(`hit rate over 5 turns: before ${p(s.hit_rate_five_turns.before)}, after ${p(s.hit_rate_five_turns.after)}`);
    out.push('first-turn blocks (estimated tokens, median of the boundaries that have the block):');
    for (const [k, v] of Object.entries(s.first_turn_blocks_est_tokens_median)) out.push(`  ${k.padEnd(28)} ${f(v)}`);
  };
  section('all', rep.all);
  section('seat', rep.by_role.seat);
  section('builder', rep.by_role.builder);
  out.push('', rep.method);
  return out.join('\n');
}

export function parseArgs(argv) {
  const o = { from: '2026-11-24', to: '2026-11-30', utcOffset: -6, dir: null, json: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--from') { o.from = v; i++; } else if (a === '--to') { o.to = v; i++; }
    else if (a === '--utc-offset') { o.utcOffset = Number(v); i++; } else if (a === '--dir') { o.dir = v; i++; }
    else if (a === '--out') { o.out = v; i++; } else if (a === '--json') o.json = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const k of ['from', 'to']) if (!/^\d{4}-\d{2}-\d{2}$/.test(o[k] || '')) throw new Error(`--${k} needs YYYY-MM-DD`);
  if (Number.isNaN(o.utcOffset)) throw new Error('--utc-offset needs a number');
  return o;
}

export function defaultDir() {
  return path.join(os.homedir(), '.claude', 'projects', 'C--Users-dkhay-continuous-claude');
}

export async function run(argv) {
  const o = parseArgs(argv);
  const dir = o.dir || defaultDir();
  const win = windowEdges(o.from, o.to, o.utcOffset);
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl'))
    .filter((n) => fs.statSync(path.join(dir, n)).mtimeMs > win.start);
  const sessions = [];
  for (const n of files) sessions.push(await scanTranscript(path.join(dir, n)));
  const rep = buildReport(sessions, o);
  rep.files_scanned = files.length;
  if (o.out) fs.writeFileSync(o.out, JSON.stringify(rep, null, 1));
  return o.json ? JSON.stringify(rep, null, 1) : renderText(rep);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).then((t) => console.log(t)).catch((e) => { console.error(`compact-metrics: ${e.message}`); process.exit(1); });
}

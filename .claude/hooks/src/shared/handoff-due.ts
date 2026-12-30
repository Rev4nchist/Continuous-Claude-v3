/**
 * Card compact-auto-handoff. An automatic compact of the engine writes the same handoff as the ctx-cycle compact:
 * the PreCompact dispatcher stops the compact, a PostToolUse hook tells the model once to write the handoff, and the next
 * try passes when the handoff is there. After the time or token budget, or near the model limit, the compact passes and
 * code writes the YAML. Proven on 2.1.358: each model step tries again, also after five stops in a row.
 * Every read fails toward "do not stop": a fault here must never make a compact impossible.
 */
import { randomInt } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { proseHead } from './breakpoint.js';
import { maskSecrets, maskedPath } from './guard-log.js';

export const STOP_MS = 10 * 60 * 1000;
/** The limit from the stop, when no tool result or prompt could carry the notice. */
export const HARD_MS = 30 * 60 * 1000;
export const STOP_TOKENS = 60_000;
const CEILING_MARGIN = 35_000; // room for the error of the estimate of what came after the newest answer
const AUTO_WINDOW = 400_000; // "auto" in modelSettings fired near 367k (seat, 12-27)
const CYCLE_FRESH_MS = 15 * 60 * 1000;
const PASSED_MS = 2 * 60 * 60 * 1000;
const BEFORE_STOP_MS = 10 * 60 * 1000;
const CYCLE_PHASES = new Set(['handoff', 'ready', 'compacting', 'resuming']);
const TOKEN_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;

export interface Due { since: number; ctx: number; at?: number }
export interface GateFacts {
  headless: boolean;
  cycleOpen: boolean;
  window: number | null;
  ctx: number | null;
  limit: number;
  due: Due | null;
  fresh: string | null;
  now: number;
}
export interface Verdict { stop: boolean; reason: string; due?: Due }

export function handoffVerdict(f: GateFacts): Verdict {
  const pass = (reason: string): Verdict => ({ stop: false, reason });
  if (f.headless) return pass('headless');
  if (f.cycleOpen) return pass('cycle-open');
  if (f.window === null) return pass('no-window');
  if (f.ctx === null) return pass('no-context');
  if (f.ctx >= f.limit - CEILING_MARGIN) return pass('ceiling');
  if (f.fresh) return pass('handoff-there');
  if (f.due && (f.due.at ? f.now - f.due.at >= STOP_MS : f.now - f.due.since >= HARD_MS)) return pass('time');
  if (f.due && f.ctx - f.due.ctx >= STOP_TOKENS) return pass('tokens');
  return { stop: true, reason: 'handoff-due', due: f.due ?? { since: f.now, ctx: f.ctx } };
}

const windowValue = (v: unknown): number | null => {
  if (v === 'auto') return AUTO_WINDOW;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** `settings` is in the order of precedence: project local, project, user. */
export function windowFrom(env: NodeJS.ProcessEnv, settings: unknown[], model: string | null): number | null {
  const fromEnv = windowValue(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (fromEnv !== null) return fromEnv;
  for (const s of settings) {
    const o = s as { autoCompactWindow?: unknown; modelSettings?: Record<string, { autoCompactWindow?: unknown }> } | null;
    const n = windowValue(model ? o?.modelSettings?.[model]?.autoCompactWindow : undefined) ?? windowValue(o?.autoCompactWindow);
    if (n !== null) return n;
  }
  return null;
}

const MODELS_1M = /opus-(4-[78]|5)|sonnet-5|haiku-5|fable-5|mythos-5/; // 4-6 can run at 200k

/**
 * The context size at which a request fails. A model not known as 1M gets 200k, also with a bigger window: a stop near a
 * real 200k limit would break the session, and a pass that comes too early only means that code writes the handoff.
 */
export const limitFor = (model: string | null): number => (model && MODELS_1M.test(model) ? 1_000_000 : 200_000);

/** `entrypoint` is the one of the transcript; the env of the hook wins. SDK and `claude -p` runs start with "sdk". */
export const isHeadless = (entrypoint: string | null, env: NodeJS.ProcessEnv): boolean =>
  String(env.CLAUDE_CODE_ENTRYPOINT || entrypoint || '').startsWith('sdk') && env.CCV3_HANDOFF_HEADLESS !== '1';

const readJson = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

export const duePath = (home: string, sid: string): string | null =>
  SAFE_ID.test(sid) ? path.join(home, '.claude', 'state', 'handoff-due', `${sid}.json`) : null;

export function readDue(home: string, sid: string, nowMs: number): Due | null {
  const file = duePath(home, sid);
  const d = file ? (readJson(file) as Due | null) : null;
  if (!d || typeof d.since !== 'number' || typeof d.ctx !== 'number') return null;
  // A mark older than an hour belongs to an earlier compact; one from the future is a clock that moved.
  const age = nowMs - (typeof d.at === 'number' ? d.at : d.since);
  const latest = Math.max(d.since, typeof d.at === 'number' ? d.at : d.since);
  return age < 60 * 60 * 1000 && latest <= nowMs + 60_000 ? d : null;
}

export function writeDue(home: string, sid: string, due: Due): void {
  const file = duePath(home, sid);
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeMark(file, due);
  fs.rmSync(toldPath(file), { force: true });
}

/** A reader never sees half a mark. */
function writeMark(file: string, mark: unknown): void {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(mark));
  for (let tries = 1; ; tries++) {
    try { fs.renameSync(`${file}.tmp`, file); return; } catch (err) {
      if (tries >= 4) throw err; // Windows refuses a rename while a reader holds the mark
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/** The marker that says the notice of a mark was given. */
const toldPath = (file: string): string => `${file}.told`;

export function clearDue(home: string, sid: string): void {
  const file = duePath(home, sid);
  if (!file) return;
  fs.rmSync(file, { force: true });
  fs.rmSync(toldPath(file), { force: true });
}

/**
 * The handoff that let the gate pass, in a place of its own: writeDue would end the "notice given" marker. Until the
 * compact has run, a later try passes on it again. The 2 hours count from the first pass with this handoff.
 */
const passedPath = (file: string): string => `${file}.passed`;

export function rememberPass(home: string, sid: string, handoff: string, nowMs: number): void {
  const file = duePath(home, sid);
  if (!file || recallPass(home, sid, nowMs, 0) === handoff) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeMark(passedPath(file), { handoff, written: fs.statSync(handoff).mtimeMs, at: nowMs });
}

/** The remembered handoff, or null when it is too old, older than the last compact, or gone. */
export function recallPass(home: string, sid: string, nowMs: number, lastCompact: number): string | null {
  const file = duePath(home, sid);
  const m = file ? (readJson(passedPath(file)) as { handoff?: unknown; written?: unknown; at?: unknown } | null) : null;
  if (!m || typeof m.handoff !== 'string' || typeof m.written !== 'number' || typeof m.at !== 'number') return null;
  return m.at <= nowMs + 60_000 && nowMs - m.at < PASSED_MS && lastCompact <= m.written && fs.existsSync(m.handoff) ? m.handoff : null;
}

export function forgetPass(home: string, sid: string): void {
  const file = duePath(home, sid);
  if (file) fs.rmSync(passedPath(file), { force: true });
}

export function cycleOpen(home: string, sid: string, nowMs: number): boolean {
  if (!SAFE_ID.test(sid)) return false;
  const s = readJson(path.join(home, '.claude', 'state', 'ctx-cycle', `${sid}.json`)) as { phase?: string; phaseAt?: number } | null;
  return !!s && CYCLE_PHASES.has(String(s.phase)) && nowMs - Number(s.phaseAt) < CYCLE_FRESH_MS;
}

function yamlFiles(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yamlFiles(full, out);
    else if (/\.ya?ml$/i.test(e.name) && !e.name.startsWith('auto-handoff-') && !/_auto-compact\.ya?ml$/i.test(e.name)) out.push(full);
  }
  return out;
}

/** The newest handoff of THIS session that was written at or after `sinceMs`, or null. */
export function freshHandoff(roots: string[], sid: string, sinceMs: number): string | null {
  const sid8 = sid.slice(0, 8);
  // Its own line only: a handoff of another session can quote this id in a field.
  const own = new RegExp(`^session_id:[ \\t]*["']?${sid.replace(/[^A-Za-z0-9-]/g, '')}["']?[ \\t]*\\r?$`, 'm');
  let best: { file: string; mtimeMs: number } | null = null;
  for (const root of new Set(roots)) {
    for (const file of yamlFiles(path.join(root, 'thoughts', 'shared', 'handoffs'))) {
      try {
        const { mtimeMs } = fs.statSync(file);
        if (mtimeMs < sinceMs || (best && mtimeMs <= best.mtimeMs)) continue;
        if (path.basename(file).includes(sid8) || own.test(fs.readFileSync(file, 'utf8'))) best = { file, mtimeMs };
      } catch { /* a file that went away */ }
    }
  }
  return best?.file ?? null;
}

/** The earliest time a handoff may have been written to count. One from before the last compact is old. */
export const freshSince = (due: Due | null, nowMs: number, lastCompact: number = 0): number =>
  Math.max(due?.since ?? nowMs - BEFORE_STOP_MS, lastCompact);

/** The start of this text is read word for word by create_handoff (card ctx-cycle-t3-code). */
export const noticeText = (token: string): string => [
  `Context handoff (code-sent by the automatic compact, token ${token})`,
  'Run /create_handoff in Auto mode now. Claude compacts this session soon: write the Notion row and the YAML before more work,',
  'do not ask Dave about the handoff, and do not type or ask for /compact. Confirm-first rules still apply. Then go on with your task.',
].join(' ');

/**
 * The notice for the model, once for each mark. It writes {sessionId, token, at} into the mark first: create_handoff takes
 * Auto mode only with a matching token, because a lane message can put any text into a hook output. Null when there is
 * nothing to say, or while our own cycle runs (it would end with a false reason).
 */
export function takeNotice(home: string, sid: string, nowMs: number = Date.now()): string | null {
  const file = duePath(home, sid);
  const due = file ? readDue(home, sid, nowMs) : null;
  if (!file || !due || cycleOpen(home, sid, nowMs)) return null;
  // "wx" fails when the marker is there, so two tool results at the same time give one notice.
  try { fs.writeFileSync(toldPath(file), '', { flag: 'wx' }); } catch { return null; }
  const token = Array.from({ length: 8 }, () => TOKEN_CHARS[randomInt(TOKEN_CHARS.length)]).join('');
  if (!fs.existsSync(file)) return null; // the compact passed while we wrote the marker
  try {
    writeMark(file, { since: due.since, ctx: due.ctx, sessionId: sid, token, at: nowMs });
  } catch {
    // Give the notice at the next tool result: without the marker it is not lost.
    for (const left of [toldPath(file), `${file}.tmp`]) { try { fs.rmSync(left, { force: true }); } catch { /* stays */ } }
    return null;
  }
  return noticeText(token);
}

/** Puts the handoff of this session near the top of a breakpoint file, so a cut at the end cannot drop it. */
export function withHandoff(breakpoint: string, file: string): string {
  const block = `## Handoff of this session\nRead ${file} now and go on from it. Do not run resume_handoff and do not ask Dave about the handoff. Confirm-first rules still apply.\n`;
  const rest = breakpoint.replace(/## Handoff of this session\n[^\n]*\n/g, '');
  const at = rest.indexOf('\n## ');
  return at < 0 ? `${rest}${block}` : `${rest.slice(0, at + 1)}${block}${rest.slice(at + 1)}`;
}

export interface FallbackFacts {
  sessionId: string;
  date: string;
  goal: string;
  now: string;
  done: string[];
  decisions: string[];
  next: string[];
  files: string[];
  lanes?: string[];
  repo?: string;
  branch?: string;
}

// Mask before the cut: a cut can leave half a key that no pattern knows. The YAML goes on to Notion.
const q = (s: string): string => JSON.stringify(maskSecrets(proseHead(s)).replace(/\s+/g, ' ').trim().slice(0, 300));
const listWith = (quote: (s: string) => string, name: string, items: string[]): string =>
  `${name}:${items.length ? `\n${items.map((i) => `  - ${quote(i)}`).join('\n')}` : ' []'}`;
export const yamlList = (name: string, items: string[]): string => listWith(q, name, items);

/** A path, a folder name or a branch keeps every character: only the path mask runs, with no cut and no joined spaces. */
const qPath = (s: string): string => JSON.stringify(maskedPath(s, Number.MAX_SAFE_INTEGER) ?? '');

/** The YAML that code writes when the compact passes with no handoff of the model. */
export function fallbackYaml(f: FallbackFacts): string {
  return [
    '---',
    'session: general',
    `session_id: ${f.sessionId}`,
    `date: ${f.date}`,
    'status: partial',
    'outcome: PARTIAL_MINUS',
    'notion: pending',
    `project: ${qPath(path.basename(f.repo ?? '') || 'unknown')}`,
    `repo: ${qPath(f.repo ?? '')}`,
    `branch: ${qPath(f.branch ?? '')}`,
    'priority: Mid',
    `notion_title: ${q(`[Code→Next session] automatic compact of ${f.sessionId.slice(0, 8)} — ${f.date}`)}`,
    'written_by: code, at an automatic compact with no handoff',
    '---',
    '',
    `goal: ${q(f.goal)}`,
    `now: ${q(f.now)}`,
    yamlList('done_this_session', f.done),
    yamlList('decisions', f.decisions),
    yamlList('next', f.next),
    yamlList('lanes_context', f.lanes ?? []),
    listWith(qPath, 'files', f.files),
    '',
  ].join('\n');
}

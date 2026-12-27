/**
 * Card compact-auto-handoff: the real reads of the handoff rule, for pre-compact-dispatcher.ts. The rule itself is in
 * shared/handoff-due.ts. A fault throws to the dispatcher, which then allows the compact.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { FRESH_MS, breakpointPath, buildBreakpoint, carriedDecisionLines, parseTranscriptTail } from './shared/breakpoint.js';
import { contextTokensOf } from './shared/precompact-signals.js';
import {
  clearDue, cycleOpen, duePath, fallbackYaml, freshHandoff, freshSince, handoffVerdict, isHeadless, limitFor, readDue, windowFrom, withHandoff, writeDue,
} from './shared/handoff-due.js';

export interface GateInput { session_id?: string; transcript_path?: string; cwd?: string }
export interface GateDeps { home: string; env: NodeJS.ProcessEnv; tail: string | null; now?: number }
export interface GateResult { stop: boolean; first: boolean; after?: () => void }

/** The model and the entrypoint of the newest transcript lines. */
export function sessionFactsOf(tail: string): { model: string | null; entrypoint: string | null } {
  const lines = tail.split('\n');
  let model: string | null = null;
  let entrypoint: string | null = null;
  for (let i = lines.length - 1; i >= 0 && (model === null || entrypoint === null); i--) {
    try {
      const e = JSON.parse(lines[i]) as { type?: string; isSidechain?: boolean; entrypoint?: string; message?: { model?: string } };
      if (e.isSidechain) continue;
      entrypoint ??= e.entrypoint ?? null;
      if (e.type === 'assistant' && e.message?.model && !e.message.model.startsWith('<')) model ??= e.message.model;
    } catch { /* a partial line */ }
  }
  return { model, entrypoint };
}

interface Work { last: string; done: string[]; open: string[]; files: string[] }
interface Block { type?: string; text?: string; name?: string; input?: { file_path?: string; items?: unknown; todos?: unknown } }

/** The last text, the task list and the edited files of the main session, from real transcript lines. */
function workOf(tail: string): Work {
  const work: Work = { last: '', done: [], open: [], files: [] };
  const files = new Set<string>();
  for (const line of tail.split('\n')) {
    try {
      const e = JSON.parse(line) as { type?: string; isSidechain?: boolean; message?: { content?: unknown } };
      if (e.type !== 'assistant' || e.isSidechain || !Array.isArray(e.message?.content)) continue;
      for (const b of e.message.content as Block[]) {
        if (b.type === 'text' && b.text?.trim()) work.last = b.text;
        if (b.type !== 'tool_use') continue;
        if (/^(Edit|Write|NotebookEdit)$/.test(b.name ?? '') && b.input?.file_path) files.add(b.input.file_path);
        const list = /TodoWrite|update_plan/.test(b.name ?? '') ? b.input?.todos ?? b.input?.items : null;
        if (!Array.isArray(list)) continue;
        const items = list as { content?: string; status?: string }[];
        work.done = items.filter((t) => t.status === 'completed').map((t) => String(t.content));
        work.open = items.filter((t) => t.status !== 'completed').map((t) => String(t.content));
      }
    } catch { /* a partial line */ }
  }
  work.files = [...files];
  return work;
}

const readSettings = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

const gitLines = (cwd: string, args: string[]): string[] => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 3000, windowsHide: true });
  return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
};

/** Code writes the YAML from the transcript, git and the breakpoint file. Returns its path. */
function writeFallback(input: GateInput, deps: GateDeps, nowMs: number): string {
  const sid = String(input.session_id);
  const cwd = input.cwd || process.cwd();
  const work = workOf(deps.tail ?? '');
  const typed = deps.tail ? parseTranscriptTail(deps.tail) : { decisions: [], typed: [] };
  const bp = breakpointPath(deps.home, sid);
  let lanes: string[] = [];
  try {
    lanes = bp ? (fs.readFileSync(bp, 'utf8').split('## Lanes held\n')[1]?.split('\n## ')[0] ?? '').split('\n').filter(Boolean) : [];
  } catch { /* no breakpoint file */ }
  const at = new Date(nowMs).toISOString();
  const file = path.join(cwd, 'thoughts', 'shared', 'handoffs', 'general', `${at.slice(0, 10)}_${at.slice(11, 16).replace(':', '-')}_${sid.slice(0, 8)}_auto-compact.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, fallbackYaml({
    sessionId: sid,
    date: at.slice(0, 10),
    repo: gitLines(cwd, ['rev-parse', '--show-toplevel'])[0] ?? cwd,
    branch: gitLines(cwd, ['branch', '--show-current'])[0] ?? '',
    goal: typed.typed[0]?.text ?? 'See the transcript: no typed line in its tail',
    now: work.last || 'Go on with the running task',
    done: work.done,
    next: [...work.open, ...lanes],
    decisions: typed.decisions.map((d) => `${d.question} -> ${d.answer}`),
    files: [...new Set([...work.files, ...gitLines(cwd, ['status', '--porcelain'])])].slice(0, 40),
  }));
  return file;
}

/**
 * Names the handoff in the breakpoint file. A file that session-start still reads keeps its time. An older or missing one
 * holds stale lanes and lines, so a new file replaces it and keeps only the decisions.
 */
function nameHandoff(home: string, sid: string, handoff: string, nowMs: number): void {
  const bp = breakpointPath(home, sid);
  if (!bp) return;
  let old: string | null = null;
  let stat: fs.Stats | null = null;
  try { stat = fs.statSync(bp); old = fs.readFileSync(bp, 'utf8'); } catch { /* no file yet */ }
  const recent = !!stat && Date.now() - stat.mtimeMs < FRESH_MS - 60_000;
  const base = recent && old !== null ? old : buildBreakpoint({
    sessionId: sid, branch: null, now: new Date(nowMs), trigger: 'auto', lanes: [], decisions: [], typed: [], carried: carriedDecisionLines(old),
  });
  fs.mkdirSync(path.dirname(bp), { recursive: true });
  fs.writeFileSync(bp, withHandoff(base, handoff.split(path.sep).join('/')));
  if (recent && stat) fs.utimesSync(bp, stat.atime, stat.mtime);
}

/** A mark left over must not shorten the budget of the next compact. */
export function handoffClear(input: GateInput, home: string): void {
  clearDue(home, String(input.session_id ?? ''));
}

export function handoffGate(input: GateInput, deps: GateDeps): GateResult {
  const sid = String(input.session_id ?? '');
  const now = deps.now ?? Date.now();
  // Without a mark the time and token passes never fire, so a session id that cannot hold one is never stopped.
  if (!duePath(deps.home, sid)) return { stop: false, first: false };
  const cwd = input.cwd || process.cwd();
  const projectDir = deps.env.CLAUDE_PROJECT_DIR || cwd;
  const { model, entrypoint } = sessionFactsOf(deps.tail ?? '');
  const window = windowFrom(deps.env, [
    readSettings(path.join(projectDir, '.claude', 'settings.local.json')),
    readSettings(path.join(projectDir, '.claude', 'settings.json')),
    readSettings(path.join(deps.home, '.claude', 'settings.json')),
  ], model);
  const due = readDue(deps.home, sid, now);
  const verdict = handoffVerdict({
    headless: isHeadless(entrypoint, deps.env),
    cycleOpen: cycleOpen(deps.home, sid, now),
    window,
    ctx: deps.tail ? contextTokensOf(deps.tail) : null,
    limit: limitFor(model),
    due,
    fresh: freshHandoff([cwd, projectDir], sid, freshSince(due, now)),
    now,
  });
  if (verdict.stop) {
    if (!due && verdict.due) writeDue(deps.home, sid, verdict.due);
    return { stop: true, first: !due };
  }
  if (['headless', 'cycle-open', 'no-window', 'no-context'].includes(verdict.reason)) {
    clearDue(deps.home, sid);
    return { stop: false, first: false };
  }
  return {
    stop: false,
    first: false,
    after: () => {
      clearDue(deps.home, sid);
      const handoff = freshHandoff([cwd, projectDir], sid, freshSince(due, now)) ?? writeFallback(input, deps, now);
      nameHandoff(deps.home, sid, handoff, now);
    },
  };
}

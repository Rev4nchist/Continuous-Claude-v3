/**
 * Card compact-auto-handoff: the real reads of the handoff rule, for pre-compact-dispatcher.ts. The rule itself is in
 * shared/handoff-due.ts. A fault throws to the dispatcher, which then allows the compact.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { FRESH_MS, asAuto, breakpointPath, buildBreakpoint, carriedDecisionLines, parseTranscriptTail } from './shared/breakpoint.js';
import {
  clearDue, cycleOpen, duePath, fallbackYaml, forgetPass, freshHandoff, freshSince, handoffVerdict, isHeadless, limitFor, readDue, recallPass,
  rememberPass, windowFrom, withHandoff, writeDue, yamlList,
} from './shared/handoff-due.js';

export interface GateInput { session_id?: string; transcript_path?: string; cwd?: string }
export interface GateDeps { home: string; env: NodeJS.ProcessEnv; tail: string | null; now?: number }
/** `forget` ends the memory of a passed handoff. The dispatcher calls it when it allows the compact. */
export interface GateResult { stop: boolean; first: boolean; reason: string; after?: () => void; forget?: () => void }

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
interface Input { file_path?: string; notebook_path?: string; subject?: unknown; taskId?: unknown; status?: unknown; items?: unknown; todos?: unknown }
interface Block { type?: string; id?: string; text?: string; name?: string; tool_use_id?: string; is_error?: boolean; input?: Input }
interface Entry { type?: string; isSidechain?: boolean; message?: { model?: string; content?: unknown }; toolUseResult?: { task?: { id?: unknown }; success?: unknown } }
interface Task { subject: string; status: string }
interface Tasks { pending: Map<string, string>; byId: Map<string, Task> }
/** What a call got back: "refused" is is_error, "failed" is success false. A call with no answer in the tail has none. */
type Answer = 'good' | 'refused' | 'failed';

/** A TaskUpdate. An update for a task that the tail does not create, and that names no subject, is skipped. */
function updateTask(tasks: Tasks, input: Input): void {
  if (typeof input.taskId !== 'string') return;
  const subject = typeof input.subject === 'string' ? input.subject : null;
  const task = tasks.byId.get(input.taskId) ?? (subject === null ? null : { subject, status: 'pending' });
  if (!task) return;
  tasks.byId.set(input.taskId, { subject: subject ?? task.subject, status: typeof input.status === 'string' ? input.status : task.status });
}

/** The id of a new task comes with its tool result, in the next user line. */
function createdTask(tasks: Tasks, e: Entry, blocks: Block[]): void {
  const id = e.toolUseResult?.task?.id;
  if (typeof id !== 'string') return;
  for (const b of blocks) {
    const subject = b.type === 'tool_result' ? tasks.pending.get(b.tool_use_id ?? '') : undefined;
    if (subject !== undefined) tasks.byId.set(id, { subject, status: 'pending' });
  }
}

/**
 * One call of the main session. A TaskUpdate counts only with a good answer: a task that wrongly says done makes the next
 * session skip open work. A task list counts unless it was refused: a lost list hurts more than one with no answer.
 */
function toolUse(b: Block, work: Work, tasks: Tasks, files: Set<string>, answer: Answer | undefined): void {
  const name = b.name ?? '';
  const input = b.input ?? {};
  if (/^(Edit|Write|NotebookEdit)$/.test(name)) {
    const file = input.file_path || input.notebook_path;
    // Added again at the end: the order is by the last edit, so a cut keeps the newest.
    if (file) { files.delete(file); files.add(file); }
  }
  if (name === 'TaskCreate' && typeof input.subject === 'string' && b.id) tasks.pending.set(b.id, input.subject);
  if (name === 'TaskUpdate' && answer === 'good') updateTask(tasks, input);
  const list = /TodoWrite|update_plan/.test(name) && answer !== 'refused' ? input.todos ?? input.items : null;
  if (!Array.isArray(list)) return;
  const items = list as { content?: string; status?: string }[];
  work.done = items.filter((t) => t.status === 'completed').map((t) => String(t.content));
  work.open = items.filter((t) => t.status !== 'completed').map((t) => String(t.content));
}

/** The last todo list and the tasks together, each text one time. A text that is open in one list stays open. */
function withTasks(work: Work, tasks: Tasks): void {
  const all = [...tasks.byId.values()];
  const open = new Set([...work.open, ...all.filter((t) => t.status !== 'completed' && t.status !== 'deleted').map((t) => t.subject)]);
  const done = new Set([...work.done, ...all.filter((t) => t.status === 'completed').map((t) => t.subject)]);
  work.open = [...open];
  work.done = [...done].filter((s) => !open.has(s));
}

/** The lines of the main session that hold content, from real transcript lines. */
function entriesOf(tail: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of tail.split('\n')) {
    try {
      const e = JSON.parse(line) as Entry;
      // An error line of the engine ("<synthetic>") is not something the session said.
      if (!e.isSidechain && !e.message?.model?.startsWith('<') && Array.isArray(e.message?.content)) entries.push(e);
    } catch { /* a partial line */ }
  }
  return entries;
}

const blocksOf = (e: Entry): Block[] => (e.message?.content as Block[]).filter(Boolean);

/** The answer of each call, by the id of the call. It stands in a user line after the call. */
function answersOf(entries: Entry[]): Map<string, Answer> {
  const answers = new Map<string, Answer>();
  for (const e of entries.filter((x) => x.type === 'user')) {
    for (const b of blocksOf(e)) {
      if (b.type !== 'tool_result' || !b.tool_use_id) continue;
      answers.set(b.tool_use_id, b.is_error ? 'refused' : e.toolUseResult?.success === false ? 'failed' : 'good');
    }
  }
  return answers;
}

/** The last text, the task lists and the edited files of the main session. */
function workOf(tail: string): Work {
  const work: Work = { last: '', done: [], open: [], files: [] };
  const tasks: Tasks = { pending: new Map(), byId: new Map() };
  const files = new Set<string>();
  const entries = entriesOf(tail);
  const answers = answersOf(entries);
  for (const e of entries) {
    try {
      if (e.type === 'user') createdTask(tasks, e, blocksOf(e));
      if (e.type !== 'assistant') continue;
      for (const b of blocksOf(e)) {
        if (b.type === 'text' && b.text?.trim()) work.last = b.text;
        if (b.type === 'tool_use') toolUse(b, work, tasks, files, answers.get(b.id ?? ''));
      }
    } catch { /* an odd line costs only that line */ }
  }
  withTasks(work, tasks);
  work.files = [...files];
  return work;
}

interface Line { type?: string; subtype?: string; isSidechain?: boolean; timestamp?: string; message?: { model?: string; usage?: Record<string, unknown>; content?: unknown } }

/**
 * What came after the newest answer: a "too long" error means the limit is passed, and tool results count at about four
 * characters a token. Base64 data (images) is left out: its length says nothing about its tokens.
 */
function addedAfter(lines: string[]): number {
  let chars = 0;
  for (const line of lines) {
    try {
      const e = JSON.parse(line) as Line;
      if (e.isSidechain) continue;
      const text = JSON.stringify(e.message?.content ?? '', (k, v: unknown) => (k === 'data' ? undefined : v));
      if (e.type === 'assistant' && e.message?.model?.startsWith('<') && /too long/i.test(text)) return Number.MAX_SAFE_INTEGER;
      if (e.type === 'user') chars += text.length;
    } catch { /* a partial line */ }
  }
  return Math.round(chars / 4);
}

/**
 * The size of the next request as far as the transcript shows it: input, cache and output of the newest real answer of the
 * main session. An error line has zero usage and a subagent line has its own context, so neither counts.
 */
function sizeOf(tail: string): number | null {
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    try {
      const e = JSON.parse(lines[i]) as Line;
      const u = e.message?.usage;
      if (e.type !== 'assistant' || e.isSidechain || !u || e.message?.model?.startsWith('<')) continue;
      const parts = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].map((k) => u[k]);
      if (!parts.some((n) => typeof n === 'number')) return null;
      return [...parts, u.output_tokens].reduce<number>((sum, n) => sum + (typeof n === 'number' ? n : 0), addedAfter(lines.slice(i + 1)));
    } catch { /* a partial line */ }
  }
  return null;
}

/** The time of the last compact in the tail, or 0. */
function lastCompactOf(tail: string): number {
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('compact_boundary')) continue;
    try {
      const e = JSON.parse(lines[i]) as Line;
      if (e.type === 'system' && e.subtype === 'compact_boundary') return Date.parse(e.timestamp ?? '') || 0;
    } catch { /* a partial line */ }
  }
  return 0;
}

const readSettings = (file: string): unknown => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

const gitLines = (cwd: string, args: string[]): string[] => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 1500, windowsHide: true });
  return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [];
};

/**
 * The changed files that Git names, from the top of the checkout, and the old paths of renames. A record with R or C has a
 * second field, the old path. Git with no answer gives nothing.
 */
function gitChanges(cwd: string): { files: string[]; renamed: string[] } {
  // No optional lock: a status that the timeout stops must not leave index.lock behind. No fsmonitor: the config of
  // the checkout must not start a program from this hook.
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '--no-optional-locks', 'status', '--porcelain=v1','-z', '--untracked-files=all'], { cwd, encoding: 'utf8', timeout: 1500, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const out = { files: [] as string[], renamed: [] as string[] };
  if (r.status !== 0) return out;
  const fields = r.stdout.split('\0');
  for (let i = 0; i < fields.length; i++) {
    if (fields[i].length < 4) continue;
    const status = fields[i].slice(0, 2);
    out.files.push(fields[i].slice(3));
    if (!/[RC]/.test(status)) continue;
    const old = fields[++i];
    if (status.includes('R') && old) out.renamed.push(old);
  }
  return out;
}

/** Each file one time, from the top of the checkout with "/". The own edits come first, and the cut at 40 comes last.
 * With more than 40 own edits, the newest 40 stay. */
function filesOf(cwd: string, top: string | undefined, edited: string[]): string[] {
  const base = path.resolve(top ?? cwd);
  const short = (abs: string): string => {
    const rel = path.relative(base, abs);
    const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    return (outside ? abs : rel).split(path.sep).join('/');
  };
  const key = (file: string): string => (process.platform === 'win32' ? file.toLowerCase() : file);
  const git = top ? gitChanges(cwd) : { files: [], renamed: [] };
  const gone = new Set(git.renamed.map((f) => key(short(path.resolve(base, f)))));
  const own = edited.map((f) => short(path.resolve(cwd, f))).filter((f) => !gone.has(key(f)));
  const seen = new Map<string, string>();
  const add = (file: string): void => { if (!seen.has(key(file))) seen.set(key(file), file); };
  // Two spellings of one file: the later one counts, so the cut goes by the last edit.
  own.forEach((file) => { seen.delete(key(file)); seen.set(key(file), file); });
  if (seen.size > 40) return [...seen.values()].slice(-40);
  git.files.forEach((f) => add(short(path.resolve(base, f))));
  return [...seen.values()].slice(0, 40);
}

/** The lane lines of the breakpoint file of this session. */
function lanesOf(home: string, sid: string): string[] {
  const bp = breakpointPath(home, sid);
  try {
    return bp ? (fs.readFileSync(bp, 'utf8').split('## Lanes held\n')[1]?.split('\n## ')[0] ?? '').split('\n').filter(Boolean) : [];
  } catch { return []; /* no breakpoint file */ }
}

/** The breakpoint hook of this compact runs after the YAML is written, so its lanes go in now. */
function fillLanes(file: string, home: string, sid: string, gateStart: number): void {
  const bp = breakpointPath(home, sid);
  // Only a file written by this compact: an older one holds lanes the session may have released.
  if (!bp || !fs.existsSync(bp) || fs.statSync(bp).mtimeMs < gateStart - 2000) return;
  const lanes = lanesOf(home, sid);
  if (!lanes.length) return;
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace(/^lanes_context:.*(\r?\n {2}- .*)*/m, () => yamlList('lanes_context', lanes)));
}

/** The newest typed line that is a sentence: "yes" or "continue" says nothing about the goal. */
const goalOf = (typed: { text: string }[]): string | undefined =>
  ([...typed].reverse().find((t) => t.text.split(' ').length >= 4) ?? typed[typed.length - 1])?.text;

/** A mark that stays must not cost the reason of the pass. */
function spend(home: string, sid: string): void {
  try { clearDue(home, sid); } catch { /* the mark ages out after an hour */ }
}

/** Code writes the YAML from the transcript, git and the breakpoint file. Returns its path. */
function writeFallback(input: GateInput, deps: GateDeps, nowMs: number): string {
  const sid = String(input.session_id);
  const cwd = input.cwd || process.cwd();
  const work = workOf(deps.tail ?? '');
  const typed = deps.tail ? parseTranscriptTail(deps.tail, Number.MAX_SAFE_INTEGER) : { decisions: [], typed: [] };
  const d = new Date(nowMs);
  const two = (n: number): string => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  // The project root, not a subfolder the shell is in: the push of pending handoffs and session start read it there.
  const top = gitLines(cwd, ['rev-parse', '--show-toplevel'])[0];
  const root = deps.env.CLAUDE_PROJECT_DIR || top || cwd;
  const file = path.join(root, 'thoughts', 'shared', 'handoffs', 'general', `${day}_${two(d.getHours())}-${two(d.getMinutes())}_${sid.slice(0, 8)}_auto-compact.yaml`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, fallbackYaml({
    sessionId: sid,
    date: day,
    repo: top ?? cwd,
    branch: gitLines(cwd, ['branch', '--show-current'])[0] ?? '',
    goal: goalOf(typed.typed) ?? 'See the transcript: no typed line in its tail',
    now: work.last || 'Go on with the running task',
    done: work.done,
    next: work.open,
    decisions: typed.decisions.map((d) => `${d.question} -> ${d.answer}`),
    files: filesOf(cwd, top, work.files),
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
  fs.writeFileSync(bp, withHandoff(asAuto(base), handoff.split(path.sep).join('/')));
  if (recent && stat) fs.utimesSync(bp, stat.atime, stat.mtime);
}

/** A memory that stays must not cost the pass. */
function forget(home: string, sid: string): void {
  try { forgetPass(home, sid); } catch { /* it ends after 2 hours */ }
}

/** A mark left over must not shorten the budget of the next compact, and the handoff of this one is used up. */
export function handoffClear(input: GateInput, home: string): void {
  const sid = String(input.session_id ?? '');
  clearDue(home, sid);
  forget(home, sid);
}

export function handoffGate(input: GateInput, deps: GateDeps): GateResult {
  const sid = String(input.session_id ?? '');
  const now = deps.now ?? Date.now();
  // Without a mark the time and token passes never fire, so a session id that cannot hold one is never stopped.
  if (!duePath(deps.home, sid)) return { stop: false, first: false, reason: 'no-session' };
  const cwd = input.cwd || process.cwd();
  const projectDir = deps.env.CLAUDE_PROJECT_DIR || cwd;
  const { model, entrypoint } = sessionFactsOf(deps.tail ?? '');
  const window = windowFrom(deps.env, [
    readSettings(path.join(projectDir, '.claude', 'settings.local.json')),
    readSettings(path.join(projectDir, '.claude', 'settings.json')),
    readSettings(path.join(deps.home, '.claude', 'settings.json')),
  ], model);
  // The model can write at the top of its checkout while the shell is in a subfolder.
  const roots = [cwd, projectDir, ...gitLines(cwd, ['rev-parse', '--show-toplevel']).slice(0, 1)];
  const due = readDue(deps.home, sid, now);
  const lastCompact = lastCompactOf(deps.tail ?? '');
  const since = freshSince(due, now, lastCompact);
  const found = (): string | null => freshHandoff(roots, sid, since) ?? recallPass(deps.home, sid, now, lastCompact);
  const fresh = found();
  const end = (): void => forget(deps.home, sid);
  const verdict = handoffVerdict({
    headless: isHeadless(entrypoint, deps.env),
    cycleOpen: cycleOpen(deps.home, sid, now),
    window,
    ctx: deps.tail ? sizeOf(deps.tail) : null,
    limit: limitFor(model),
    due,
    fresh,
    now,
  });
  if (verdict.stop) {
    if (!due && verdict.due) writeDue(deps.home, sid, verdict.due);
    return { stop: true, first: !due, reason: verdict.reason };
  }
  if (['headless', 'cycle-open', 'no-window', 'no-context'].includes(verdict.reason)) {
    spend(deps.home, sid);
    return { stop: false, first: false, reason: verdict.reason, forget: end };
  }
  // Now, not after the four hooks: a timeout of this hook must not leave the mark or lose the YAML.
  spend(deps.home, sid);
  // The memory is for a retry. A pass for another reason takes only a fresh file, so code writes down the later work.
  const written = verdict.reason === 'handoff-there' ? found() : freshHandoff(roots, sid, since);
  if (written && verdict.reason === 'handoff-there') {
    try { rememberPass(deps.home, sid, written, now); } catch { /* the next try stops again */ }
  }
  let handoff: string;
  // The mark is spent: a failed write must still tell the dispatcher why the compact passes.
  try { handoff = written ?? writeFallback(input, deps, now); } catch { return { stop: false, first: false, reason: verdict.reason, forget: end }; }
  return {
    stop: false,
    first: false,
    reason: verdict.reason,
    forget: end,
    after: () => {
      try { if (!written) fillLanes(handoff, deps.home, sid, now); } catch { /* the YAML keeps no lanes */ }
      try { nameHandoff(deps.home, sid, handoff, now); } catch { /* the YAML is on disk */ }
    },
  };
}

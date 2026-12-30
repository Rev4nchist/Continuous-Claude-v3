import 'server-only';

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseStepFields } from '@/lib/open-question';
import { cutOutsideNumber, recentSkips, type SkipCounts, type SkippedFile } from '@/lib/reader-sources';

import { parseResetsAt } from './hud-parse';
import { redact } from './redact';
import { scrubPathsInText, stripControl } from './safe-message';

/**
 * Reader for the per-session state files the ccv3-mods plugin writes.
 *
 * Writer: .claude/plugins/ccv3-mods/hooks/agentic-os/index.tsx (writeSnapshot), one
 * `<sessionId>.json` per session. Types: .claude/plugins/ccv3-mods/types/index.d.ts
 * (OsBrief, OsTask, PrWatch). The app does not import them (they live outside the app root).
 * This module copies only the fields the fleet view needs into StateSnapshot.
 *
 * Rules:
 *   - Every key is optional except `sessionId` (string) and `at` (epoch ms). A key with the
 *     wrong type is treated as absent. A file that is not JSON, or lacks either required
 *     key, counts as `unreadable`. Nothing here throws.
 *   - Every string that leaves this module is stripped of invisible characters FIRST, redacted
 *     SECOND and clipped LAST. Redacting before the strip would miss a secret split by a
 *     zero-width character. Clipping first could cut a token in half and leave a tail the
 *     patterns no longer match.
 *   - At most MAX_FILES files (newest first), each at most MAX_BYTES. Others are counted.
 */

const MAX_FILES = 200;
const MAX_BYTES = 1024 * 1024;
/** So many files are read side by side. At most this many texts are in memory at one time. */
const READ_AT_ONCE = 8;
/** A string longer than this is cut BEFORE redaction, only to bound regex work. */
const PRE_REDACT_CAP = 20_000;

export const CLIP = {
  title: 120,
  goal: 200,
  stopAt: 200,
  ask: 240,
  step: 240,
  id: 120,
  short: 120,
  label: 160,
  kind: 60,
  decision: 240,
  by: 40,
  artifact: 200,
};

export type StateTaskStatus = 'pending' | 'in_progress' | 'completed';
export type StatePlanStatus = 'todo' | 'doing' | 'done' | 'blocked';
export type StateAskKind = 'question' | 'approval' | 'decision' | 'block';

export type StateAsk = {
  kind: StateAskKind;
  text: string;
  recommend: string | null;
  answered: boolean;
  source: 'brief_set' | 'parsed';
};

export type StateBrief = {
  title: string | null;
  goal: string | null;
  /** Who set the goal: `brief.sources.goal` (brief_set tool or the turn-end parser). Null when the file records none. */
  goalSource: 'brief_set' | 'parsed' | null;
  stopAt: string | null;
  plan: { id: string; text: string; status: StatePlanStatus }[];
  ask: StateAsk[];
  proofs: { id: string; subject: string; kind: 'task' | 'plan'; artifact: string }[];
  decisions: { text: string; by: string; at: number }[];
  /** Epoch milliseconds, or null when the file has none. */
  updatedAt: number | null;
};

export type StateSnapshot = {
  sessionId: string;
  /** Epoch milliseconds the file was written. */
  at: number;
  /**
   * Epoch milliseconds the session ended, from the final snapshot the writer makes at session.end
   * (it equals `at` there). Null for every other file. Only a fallback for a session the database
   * has no ended row for; see fleet-sessions.ts `endedByFile`.
   */
  endedAt: number | null;
  chip: string | null;
  repo: string | null;
  branch: string | null;
  worktree: string | null;
  ctx: number | null;
  tasks: { id: string; subject: string; status: StateTaskStatus }[];
  prs: { pr: number; state: string | null }[];
  brief: StateBrief | null;
  /** The newest running tool call (epoch ms start). */
  step: {
    tool: string; label: string; startedAt: number;
    /** AskUserQuestion only: how many questions the dialog holds. Null or absent: not known. */
    questions?: number | null;
  } | null;
  agents: { id: string; description: string; type: string; status: string }[];
  agentRuns: {
    id: string;
    type: string | null;
    model: string | null;
    status: string | null;
    tokens: number;
    costUsd: number;
    /** True only when the ledger wrote `true`: the run used a model with no price, so `costUsd` leaves it out. */
    hasUnknownModelCost: boolean;
    /** Advisor floor from the ledger (written only above 0). Under 0, a wrong type or absent reads 0. */
    advised: number;
    /** The effort the run asked for (a string level). Null when absent or numeric (a thinking budget). */
    effort: string | null;
    /** Why the run breaks its agent spec (ledger `driftOf`), or null: on spec, or the spec names nothing. */
    drift: string | null;
    /** True when the run's `spec` has a non-empty `model` or `effort` string: drift could be checked. */
    hasSpec: boolean;
    startedAt: number | null;
    endedAt: number | null;
  }[];
  /** `input` is kept beside the design's fields: the hit rate needs it (hud/cache.ts hitRate). */
  cache: {
    requests: number;
    input: number;
    read: number;
    write: number;
    savedUsd: number;
    /** Epoch ms of the last cache use. The newest one picks the file that reports the quota. */
    lastUsedAt: number | null;
    /** True only when the file wrote `true`: the session was resumed or forked, so `hud.costUsd` counts since resume. */
    resumed: boolean;
  } | null;
  /** The HUD's session cost and rate-limit windows (writer: `hud` in writeSnapshot). Null when the file has none. */
  hud: { costUsd: number | null; limits: { kind: string; percentUsed: number; resetsAtMs: number | null }[] } | null;
};

export type StateFileStats = {
  dir: string;
  filesSeen: number;
  unreadable: number;
  oversize: number;
  tooMany: number;
  /** The same three counts for the skipped files younger than 24 hours: only these make the read partial (stateFilesPartial). */
  recent?: SkipCounts;
  /** The directory exists but cannot be listed (not ENOENT). A missing directory is zero files. */
  dirUnreadable: boolean;
};

export type StateFiles = { snapshots: StateSnapshot[]; stats: StateFileStats };

// --- Field helpers (a wrong type is absent) ----------------------------------------------------

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The mask of the listed ids comes later, on the cut text: so a cut never leaves a part of a number (cutOutsideNumber). */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${cutOutsideNumber(text, Math.max(0, max - 3))}...`;
}

/**
 * Strip invisible characters, redact, then clip. Null when the value is not a string or is empty
 * after stripping and trimming. The strip comes FIRST: a secret split by a zero-width character
 * ("sk-<U+200B>ant-...") matches no redact pattern, and a strip after redact would show it whole.
 * Redact, scrub and clip add only fixed ASCII markers or cut the text, so no second strip is needed.
 */
export function str(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = stripControl(value.slice(0, PRE_REDACT_CAP)).trim();
  if (trimmed === '') return null;
  return clip(redact(trimmed).text, max);
}

/** Strip, redact, scrub absolute paths to `<path>`, then clip. For values that can hold a path or command output. */
function strScrubbed(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = stripControl(value.slice(0, PRE_REDACT_CAP)).trim();
  if (trimmed === '') return null;
  return clip(scrubPathsInText(redact(trimmed).text), max);
}

/**
 * A name that may arrive as a path (a repo, a worktree): keep the last segment, never the path.
 * Absolute, home-relative and relative inputs all reduce the same way, so one repo written as
 * "owner/name" and as "name" is one value. The leaf is scrubbed again, then clipped.
 */
function strLeaf(value: unknown, max: number): string | null {
  const text = str(value, PRE_REDACT_CAP);
  if (text === null) return null;
  const leaf = text.split(/[\\/]/).filter((part) => part !== '').pop() ?? '';
  const scrubbed = scrubPathsInText(leaf);
  return scrubbed === '' ? null : clip(scrubbed, max);
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

function list(value: unknown, max: number): unknown[] {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

const TASK_STATUS = ['pending', 'in_progress', 'completed'] as const;
const PLAN_STATUS = ['todo', 'doing', 'done', 'blocked'] as const;
const ASK_KIND = ['question', 'approval', 'decision', 'block'] as const;
const PROOF_KIND = ['task', 'plan'] as const;
const GOAL_SOURCE = ['brief_set', 'parsed'] as const;

// --- Parsing ------------------------------------------------------------------------------------

function parseAsk(value: unknown): StateAsk[] {
  const out: StateAsk[] = [];
  for (const item of list(value, 50)) {
    if (!isRecord(item)) continue;
    const text = strScrubbed(item.text, CLIP.ask);
    if (text === null) continue;
    out.push({
      kind: oneOf(item.kind, ASK_KIND) ?? 'question',
      text,
      recommend: strScrubbed(item.recommend, CLIP.ask),
      answered: item.answered === true,
      source: item.source === 'parsed' ? 'parsed' : 'brief_set',
    });
  }
  return out;
}

function parsePlan(value: unknown): StateBrief['plan'] {
  const out: StateBrief['plan'] = [];
  list(value, 200).forEach((item, index) => {
    if (!isRecord(item)) return;
    const text = strScrubbed(item.text, CLIP.step);
    if (text === null) return;
    out.push({
      id: str(item.id, CLIP.id) ?? String(index),
      text,
      status: oneOf(item.status, PLAN_STATUS) ?? 'todo',
    });
  });
  return out;
}

function parseProofs(value: unknown): StateBrief['proofs'] {
  const out: StateBrief['proofs'] = [];
  for (const item of list(value, 400)) {
    if (!isRecord(item)) continue;
    const id = str(item.id, CLIP.id);
    const subject = strScrubbed(item.subject, CLIP.step);
    const kind = oneOf(item.kind, PROOF_KIND);
    const artifact = strScrubbed(item.artifact, CLIP.artifact) ?? '';
    if (id !== null && subject !== null && kind !== null) out.push({ id, subject, kind, artifact });
  }
  return out;
}

function parseDecisions(value: unknown): StateBrief['decisions'] {
  const out: StateBrief['decisions'] = [];
  for (const item of list(value, 50)) {
    if (!isRecord(item)) continue;
    const text = strScrubbed(item.text, CLIP.decision);
    const at = num(item.at);
    if (text === null || at === null) continue;
    out.push({ text, by: strScrubbed(item.by, CLIP.by) ?? '-', at });
  }
  return out;
}

function parseBrief(value: unknown): StateBrief | null {
  if (!isRecord(value)) return null;
  return {
    title: strScrubbed(value.title, CLIP.title),
    goal: strScrubbed(value.goal, CLIP.goal),
    goalSource: isRecord(value.sources) ? oneOf(value.sources.goal, GOAL_SOURCE) : null,
    stopAt: strScrubbed(value.stopAt, CLIP.stopAt),
    plan: parsePlan(value.plan),
    ask: parseAsk(value.ask),
    proofs: parseProofs(value.proofs),
    decisions: parseDecisions(value.decisions),
    updatedAt: num(value.updatedAt),
  };
}

function parseTasks(value: unknown): StateSnapshot['tasks'] {
  const out: StateSnapshot['tasks'] = [];
  for (const item of list(value, 200)) {
    if (!isRecord(item)) continue;
    const id = str(item.id, CLIP.id);
    const subject = strScrubbed(item.subject, CLIP.step);
    if (id === null || subject === null) continue;
    out.push({ id, subject, status: oneOf(item.status, TASK_STATUS) ?? 'pending' });
  }
  return out;
}

function parsePrs(value: unknown): StateSnapshot['prs'] {
  const out: StateSnapshot['prs'] = [];
  for (const item of list(value, 50)) {
    if (!isRecord(item)) continue;
    const pr = num(item.pr);
    if (pr === null) continue;
    out.push({ pr, state: strScrubbed(item.state, 40) });
  }
  return out;
}

function parseStep(value: unknown): StateSnapshot['step'] {
  if (!isRecord(value)) return null;
  const tool = str(value.tool, CLIP.kind);
  const startedAt = num(value.startedAt);
  if (tool === null || startedAt === null) return null;
  return { tool, label: strScrubbed(value.label, CLIP.label) ?? '', startedAt, questions: parseStepFields(value)?.questions ?? null };
}

function parseAgents(value: unknown): StateSnapshot['agents'] {
  const out: StateSnapshot['agents'] = [];
  list(value, 20).forEach((item, index) => {
    if (!isRecord(item)) return;
    out.push({
      id: str(item.id, CLIP.id) ?? String(index),
      description: strScrubbed(item.description, CLIP.label) ?? '',
      type: str(item.type, CLIP.kind) ?? 'agent',
      status: str(item.status, CLIP.kind) ?? 'unknown',
    });
  });
  return out;
}

/** A run's `spec` names a model or an effort (a non-empty string). An empty `{}` spec checks nothing. */
function hasSpec(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return str(value.model, CLIP.kind) !== null || str(value.effort, CLIP.kind) !== null;
}

function parseAgentRuns(value: unknown): StateSnapshot['agentRuns'] {
  const out: StateSnapshot['agentRuns'] = [];
  list(value, 100).forEach((item, index) => {
    if (!isRecord(item)) return;
    out.push({
      id: str(item.id, CLIP.id) ?? String(index),
      type: str(item.type, CLIP.kind),
      model: str(item.model, CLIP.kind),
      status: str(item.status, CLIP.kind),
      tokens: num(item.tokens) ?? 0,
      costUsd: num(item.costUsd) ?? 0,
      hasUnknownModelCost: item.hasUnknownModelCost === true,
      advised: Math.max(0, num(item.advised) ?? 0),
      effort: str(item.effort, CLIP.kind),
      drift: str(item.drift, CLIP.kind),
      hasSpec: hasSpec(item.spec),
      startedAt: num(item.startedAt),
      endedAt: num(item.endedAt),
    });
  });
  return out;
}

function parseCache(value: unknown): StateSnapshot['cache'] {
  if (!isRecord(value)) return null;
  return {
    requests: num(value.requests) ?? 0,
    input: num(value.input) ?? 0,
    read: num(value.read) ?? 0,
    write: num(value.write) ?? 0,
    savedUsd: num(value.savedUsd) ?? 0,
    lastUsedAt: num(value.lastUsedAt),
    resumed: value.resumed === true,
  };
}

function parseHud(value: unknown): StateSnapshot['hud'] {
  if (!isRecord(value)) return null;
  const limits: { kind: string; percentUsed: number; resetsAtMs: number | null }[] = [];
  for (const item of list(value.limits, 8)) {
    if (!isRecord(item)) continue;
    const kind = str(item.kind, CLIP.kind);
    const percentUsed = num(item.percentUsed);
    if (kind !== null && percentUsed !== null) limits.push({ kind, percentUsed, resetsAtMs: parseResetsAt(item.resetsAt) });
  }
  return { costUsd: num(value.costUsd), limits };
}

/** Null when the text is not a valid state file. */
function parseSnapshot(text: string): StateSnapshot | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  const at = num(raw.at);
  if (sessionId === '' || sessionId.length > 200 || at === null) return null;

  return {
    sessionId,
    at,
    endedAt: num(raw.endedAt),
    chip: str(raw.chip, CLIP.short),
    repo: strLeaf(raw.repo, CLIP.short),
    branch: str(raw.branch, CLIP.short),
    worktree: strLeaf(raw.worktree, CLIP.short),
    ctx: num(raw.ctx),
    tasks: parseTasks(raw.tasks),
    prs: parsePrs(raw.prs),
    brief: parseBrief(raw.brief),
    step: parseStep(raw.step),
    agents: parseAgents(raw.agents),
    agentRuns: parseAgentRuns(raw.agentRuns),
    cache: parseCache(raw.cache),
    hud: parseHud(raw.hud),
  };
}

// --- Directory ----------------------------------------------------------------------------------

function stateDir(): string {
  const fromEnv = process.env.AGENTIC_OS_STATE_DIR;
  if (fromEnv) return fromEnv;
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return join(home, '.claude', 'state', 'agentic-os');
}

type Entry = { name: string; size: number; mtimeMs: number; link: boolean };

type Listing = { entries: Entry[]; dirUnreadable: boolean };

/**
 * `<name>.json` entries of the state dir. A symbolic link is listed but flagged: the caller
 * counts it as unreadable and never opens it, so a link cannot point the reader at another
 * file. A missing directory (ENOENT) is zero files. Any other readdir error (EACCES, ENOTDIR)
 * sets `dirUnreadable`.
 */
async function listEntries(dir: string): Promise<Listing> {
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return { entries: [], dirUnreadable: !missing };
  }
  const entries = await Promise.all(
    dirents
      .filter((dirent) => dirent.name.endsWith('.json'))
      .map(async (dirent): Promise<Entry | null> => {
        try {
          const info = await lstat(join(dir, dirent.name)); // of a link: the time of the link itself
          if (info.isSymbolicLink()) return { name: dirent.name, size: 0, mtimeMs: info.mtimeMs, link: true };
          return info.isFile()
            ? { name: dirent.name, size: info.size, mtimeMs: info.mtimeMs, link: false }
            : null;
        } catch {
          return null;
        }
      }),
  );
  return { entries: entries.filter((entry): entry is Entry => entry !== null), dirUnreadable: false };
}

/** The first 8 characters of a session id: all that Home gives (card app-home-page). */
const SHORT_ID = /^[0-9a-f]{8}$/i;
/** A state file that is named after a session id, in the format of SESSION_ID_FORMAT in queries/session-detail.ts. */
const SESSION_FILE = /^[0-9a-f-]{8,64}\.json$/i;

/**
 * The full id for the first 8 characters of a session id, when exactly one state file name starts with them. With none or two, and for any other text, the
 * text comes back as it is: the page says "not available" then. Only names are read, no file is opened.
 */
export async function fullSessionId(id: string | null): Promise<string | null> {
  if (id === null || !SHORT_ID.test(id)) return id;
  const names = await readdir(stateDir()).catch((): string[] => []);
  const found = names.filter((name) => SESSION_FILE.test(name) && name.toLowerCase().startsWith(id.toLowerCase()));
  return found.length === 1 ? found[0].slice(0, -'.json'.length) : id;
}

/** The text of each file, in the order of the list. Null: a link or a file over the size limit (never opened), or one that cannot be read. */
function readTexts(dir: string, entries: Entry[]): Promise<(string | null)[]> {
  return Promise.all(entries.map(({ name, size, link }) => (link || size > MAX_BYTES ? null : readFile(join(dir, name), 'utf8').catch(() => null))));
}

/**
 * Read every state file in the state dir. Never throws: a missing directory is zero files,
 * an unlistable one sets `dirUnreadable`, a broken file or a symbolic link is `unreadable`.
 */
export async function readStateFiles(nowMs: number = Date.now()): Promise<StateFiles> {
  const dir = stateDir();
  const { entries, dirUnreadable } = await listEntries(dir);
  // Newest first, so a pile of old files cannot push a live session out of the cap.
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));

  const chosen = entries.slice(0, MAX_FILES);
  const stats: StateFileStats = {
    dir,
    filesSeen: entries.length,
    unreadable: 0,
    oversize: 0,
    tooMany: entries.length - chosen.length,
    dirUnreadable,
  };

  const snapshots: StateSnapshot[] = [];
  const bySession = new Map<string, StateSnapshot>();
  const skipped: SkippedFile[] = entries.slice(MAX_FILES).map(({ mtimeMs }) => ({ why: 'tooMany', mtimeMs }));
  const skip = (why: 'unreadable' | 'oversize', { mtimeMs }: Entry): void => {
    stats[why] += 1;
    skipped.push({ why, mtimeMs });
  };

  const take = (entry: Entry, text: string | null): void => {
    if (!entry.link && entry.size > MAX_BYTES) return skip('oversize', entry);
    const snapshot = text === null ? null : parseSnapshot(text);
    if (snapshot === null) return skip('unreadable', entry);
    // Two files for one session (a copy, a leftover): keep the newer write. At the same time the first one stays, which is the newest file.
    const previous = bySession.get(snapshot.sessionId);
    if (previous === undefined || snapshot.at > previous.at) bySession.set(snapshot.sessionId, snapshot);
  };
  for (let from = 0; from < chosen.length; from += READ_AT_ONCE) {
    const group = chosen.slice(from, from + READ_AT_ONCE);
    const texts = await readTexts(dir, group);
    group.forEach((entry, i) => take(entry, texts[i]));
  }
  snapshots.push(...bySession.values());
  stats.recent = recentSkips(skipped, nowMs);

  return { snapshots, stats };
}

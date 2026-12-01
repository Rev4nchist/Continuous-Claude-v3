/**
 * Readers for the PreCompact dispatcher guard (card precompact-dispatcher-guard).
 * Pure functions: each takes text or parsed data and returns a verdict. The dispatcher does the file reads.
 * Design: .claudedocs/compact-investigation/2026-12-01-precompact-dispatcher-design.md, section 5.
 */

import * as fs from 'fs';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';
// (node: fs and path: the only I/O here is runLockStateFor)

const PENDING_TAP_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const LAND_LOCK_MAX_AGE_MS = 30 * 60 * 1000;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const isNum = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);

/**
 * The context size of the session: the last assistant line's usage, input + cache read + cache creation.
 * A partial or corrupt line is skipped. Null when no assistant line carries a usage, and null when the LAST usage block has none of
 * the three token fields (unknown, not 0: an older block would be stale). Card precompact-guard-tighten, gap 4.
 */
export function contextTokensOf(text: string): number | null {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"usage"')) continue;
    try {
      const e = JSON.parse(l) as { type?: string; message?: { usage?: Record<string, unknown> } };
      if (e?.type !== 'assistant') continue;
      const u = e.message?.usage;
      if (!u) continue;
      if (!isNum(u.input_tokens) && !isNum(u.cache_read_input_tokens) && !isNum(u.cache_creation_input_tokens)) return null;
      return num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    } catch { /* a partial or corrupt line: look one line up */ }
  }
  return null;
}

/** The text of a tool_result part: a string, or a list of text parts. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('\n');
}

const CALL_NAMES = /"name":"(Bash|PowerShell|Agent|Task)"/;

/**
 * Background work still open, read line by line. A START must match the tool call that launched it (card precompact-guard-tighten, gap 2),
 * so a result that only QUOTES a start line (a Read or Grep of a log, a foreground Bash) never counts:
 *   - a Bash or PowerShell call with `run_in_background: true`, and its tool_result says `with ID: <id>`;
 *   - an Agent or Task call, and its tool_result says `Async agent launched` and `agentId: <id>`.
 * An END is a harness notification: a queue-operation line, or a user line whose content is a string that holds `<task-notification>`,
 * with `<task-id>` and a status of completed, failed, killed or stopped. A corrupt or partial line is skipped. A copy of the whole
 * request (`api-request-blob`) repeats the conversation and is skipped.
 */
export class BackgroundScanner {
  private readonly calls = new Map<string, { name: string; background: boolean }>();
  private readonly started = new Set<string>();
  private readonly ended = new Set<string>();

  feed(raw: string): void {
    if (raw.startsWith('{"type":"api-request-blob"')) return;
    const isCall = raw.includes('"tool_use"') && CALL_NAMES.test(raw);
    const isResult = raw.includes('with ID:') || raw.includes('agentId:');
    const isNote = raw.includes('<task-id>');
    if (!isCall && !isResult && !isNote) return;
    let e: { type?: string; content?: unknown; message?: { content?: unknown } };
    try { e = JSON.parse(raw); } catch { return; }
    if (isCall && e?.type === 'assistant' && Array.isArray(e.message?.content)) {
      for (const part of e.message.content as Array<{ type?: string; id?: unknown; name?: unknown; input?: { run_in_background?: unknown } }>) {
        if (part?.type !== 'tool_use' || typeof part.id !== 'string' || typeof part.name !== 'string') continue;
        if (!/^(Bash|PowerShell|Agent|Task)$/.test(part.name)) continue;
        this.calls.set(part.id, { name: part.name, background: part.input?.run_in_background === true });
      }
    }
    if (isResult && e?.type === 'user' && Array.isArray(e.message?.content)) {
      for (const part of e.message.content as Array<{ type?: string; tool_use_id?: unknown; content?: unknown }>) {
        if (part?.type !== 'tool_result' || typeof part.tool_use_id !== 'string') continue;
        const call = this.calls.get(part.tool_use_id);
        if (!call) continue;
        const t = resultText(part.content);
        if ((call.name === 'Bash' || call.name === 'PowerShell') && call.background) {
          for (const m of t.matchAll(/with ID: ([A-Za-z0-9_-]+)/g)) this.started.add(m[1]);
        } else if ((call.name === 'Agent' || call.name === 'Task') && t.includes('Async agent launched')) {
          for (const m of t.matchAll(/agentId: ([A-Za-z0-9_-]+)/g)) this.started.add(m[1]);
        }
      }
    }
    if (isNote) {
      let note = '';
      if (e?.type === 'queue-operation' && typeof e.content === 'string') note = e.content;
      else if (e?.type === 'user' && typeof e.message?.content === 'string') note = e.message.content;
      if (note.includes('<task-notification>')) {
        for (const m of note.matchAll(/<task-id>([A-Za-z0-9_-]+)<\/task-id>[\s\S]{0,400}?<status>(completed|failed|killed|stopped)<\/status>/g)) this.ended.add(m[1]);
      }
    }
  }

  count(): number {
    let open = 0;
    for (const id of this.started) if (!this.ended.has(id)) open += 1;
    return open;
  }
}

/** Open background work in a block of transcript text (lines in order). */
export function openBackgroundCount(text: string): number {
  const s = new BackgroundScanner();
  for (const raw of text.split('\n')) s.feed(raw);
  return s.count();
}

const SCAN_CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * Open background work in the WHOLE transcript file, read in 8 MB chunks (card precompact-guard-tighten, gap 1: the old 8 MB tail
 * missed a job started earlier). Null (unreadable) when the file cannot be read or the time budget runs out: never a guess.
 * Measured 2026-12-01: 18 MB in 62 ms, 543 MB in about 2 s.
 */
export function openBackgroundCountInFile(file: string, budgetMs: number): number | null {
  const t0 = Date.now();
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(SCAN_CHUNK_BYTES);
    const decoder = new StringDecoder('utf8');
    const scanner = new BackgroundScanner();
    let rest = '';
    let pos = 0;
    while (pos < size) {
      if (Date.now() - t0 >= budgetMs) return null;
      const n = fs.readSync(fd, buf, 0, SCAN_CHUNK_BYTES, pos);
      if (n <= 0) break;
      pos += n;
      const parts = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = parts.pop() ?? '';
      for (const raw of parts) scanner.feed(raw);
    }
    if (Date.now() - t0 >= budgetMs && size > 0) return null;
    rest += decoder.end();
    if (rest) scanner.feed(rest);
    return scanner.count();
  } catch {
    return null;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
  }
}

const START_WORD = /\b(PRE-PR|HOOK BUILD|HEAVY) START\b/i;
const END_WORD = /\b(PRE-PR|HOOK BUILD|HEAVY) END\b/i;
const VOID_WORD = /\bVOID\b/;

/**
 * True when a lane this session holds has a current note with a START word and no END or VOID. A new note replaces the old one,
 * so the END note clears it. A board with no lanes list gives null (unreadable), never false: it must not read as safe
 * (CLI review of pre-pr ac3c7ff, finding 4).
 */
export function startWithoutEnd(board: unknown, sessionId: string): boolean | null {
  const lanes = (board as { lanes?: unknown } | null)?.lanes;
  if (!Array.isArray(lanes)) return null;
  for (const l of lanes) {
    const lane = l as { owner_session_id?: unknown; state?: unknown; note?: unknown } | null;
    if (!lane || lane.owner_session_id !== sessionId || lane.state === 'done') continue;
    const note = typeof lane.note === 'string' ? lane.note : '';
    if (START_WORD.test(note) && !END_WORD.test(note) && !VOID_WORD.test(note)) return true;
  }
  return false;
}

const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** An open offer younger than 2 hours whose folder equals this session's folder, or contains it, or sits under it. */
export function pendingTapFor(offers: unknown[], cwd: string, nowMs: number): boolean {
  const mine = norm(cwd);
  for (const o of offers) {
    const offer = o as { open?: unknown; cwd?: unknown; at?: unknown } | null;
    if (!offer || offer.open !== true || typeof offer.cwd !== 'string' || !offer.cwd) continue;
    const at = typeof offer.at === 'string' ? Date.parse(offer.at) : NaN;
    if (!Number.isFinite(at) || nowMs - at >= PENDING_TAP_MAX_AGE_MS) continue;
    const theirs = norm(offer.cwd);
    if (mine === theirs || mine.startsWith(`${theirs}/`) || theirs.startsWith(`${mine}/`)) return true;
  }
  return false;
}

/** A run lock that has not expired and whose session label holds this session's #sid8. A label with no #sid8 cannot be attributed and is ignored. */
export function runLockLiveFor(records: unknown[], sid8: string, nowMs: number): boolean {
  if (!sid8) return false;
  for (const r of records) {
    const rec = r as { session?: unknown; expiresAt?: unknown } | null;
    if (!rec || typeof rec.session !== 'string' || typeof rec.expiresAt !== 'number') continue;
    if (rec.expiresAt > nowMs && rec.session.includes(`#${sid8}`)) return true;
  }
  return false;
}

/**
 * The run-locks folder, read from disk: 'unsafe' when a live lock of this session is there, 'safe' when none is or the folder is missing,
 * 'unreadable' when the folder cannot be read or a lock file cannot be parsed. A file that does not end in .lock, and gate.lock,
 * are not locks. A lock file that cannot be parsed is NOT skipped: signals fail closed (CLI review of pre-pr ac3c7ff, finding 2).
 */
export function runLockStateFor(dir: string, sid8: string, nowMs: number): 'safe' | 'unsafe' | 'unreadable' {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'safe' : 'unreadable'; }
  const records: unknown[] = [];
  for (const n of names) {
    if (!n.endsWith('.lock') || n === 'gate.lock') continue;
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) as { session?: unknown; expiresAt?: unknown } | null;
      // A file that parses but is not a lock record (no session text, no expiry number) is unreadable too (gap 3).
      if (!rec || typeof rec !== 'object' || Array.isArray(rec) || typeof rec.session !== 'string' || typeof rec.expiresAt !== 'number') return 'unreadable';
      records.push(rec);
    } catch { return 'unreadable'; }
  }
  return runLockLiveFor(records, sid8, nowMs) ? 'unsafe' : 'safe';
}

/** The land lock file: live when it exists and is younger than 30 minutes. */
export function landLockLive(mtimeMs: number | null, nowMs: number): boolean {
  return mtimeMs !== null && nowMs - mtimeMs < LAND_LOCK_MAX_AGE_MS;
}

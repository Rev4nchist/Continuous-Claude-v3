/**
 * Readers for the PreCompact dispatcher guard (card precompact-dispatcher-guard).
 * Pure functions: each takes text or parsed data and returns a verdict. The dispatcher does the file reads.
 * Design: .claudedocs/compact-investigation/2026-12-01-precompact-dispatcher-design.md, section 5.
 */

import * as fs from 'fs';
import * as path from 'path';
// (the scan reads bytes and decodes whole lines: a newline is ASCII, so a cut never splits a character)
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
export interface ScannerState { calls: Record<string, string>; started: string[]; ended: string[] }

export class BackgroundScanner {
  // Only calls whose result can start a job are kept: a background Bash or PowerShell call, and every Agent or Task call.
  private readonly calls = new Map<string, { name: string; background: boolean }>();
  private readonly started = new Set<string>();
  private readonly ended = new Set<string>();

  /** The open-start set, the ended set and the kept call ids, for the scan cache. */
  toState(): ScannerState {
    const calls: Record<string, string> = {};
    for (const [id, c] of this.calls) calls[id] = c.name;
    return { calls, started: [...this.started], ended: [...this.ended] };
  }

  static fromState(s: ScannerState): BackgroundScanner {
    const sc = new BackgroundScanner();
    for (const [id, name] of Object.entries(s.calls)) sc.calls.set(id, { name, background: true });
    for (const id of s.started) sc.started.add(id);
    for (const id of s.ended) sc.ended.add(id);
    return sc;
  }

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
        const background = part.input?.run_in_background === true;
        if ((part.name === 'Bash' || part.name === 'PowerShell') && !background) continue; // a foreground call can never start a job
        this.calls.set(part.id, { name: part.name, background });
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
        } else if ((call.name === 'Agent' || call.name === 'Task') && /^\s*Async agent launched/.test(t)) { // the launch message opens the result text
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
/** A record longer than this is dropped by the scan (a start or end record is under 64 KB); it keeps the pending buffer and the memory bounded. */
export const MAX_RECORD_BYTES = 16 * 1024 * 1024;

export interface BackgroundScanResult { count: number | null; scannedBytes: number }
interface CacheFile extends ScannerState { version: 1; file: string; offset: number; tail: string }

const TAIL_BYTES = 256;
/** The up to 256 bytes that end at the cursor, as base64: a different file at the same path will not match them (card precompact-guard-tighten-2, gap 3). */
function tailAt(fd: number, offset: number): string {
  const start = Math.max(0, offset - TAIL_BYTES);
  const b = Buffer.alloc(offset - start);
  const n = b.length ? fs.readSync(fd, b, 0, b.length, start) : 0;
  return b.subarray(0, n).toString('base64');
}

/** One saved cursor of a scan: the cache file text, or null when it is missing or not ours. */
function readCache(stateFile: string, file: string, size: number, fd: number): { offset: number; scanner: BackgroundScanner } | null {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Partial<CacheFile>;
    if (s.version !== 1 || s.file !== file || typeof s.offset !== 'number' || !Number.isInteger(s.offset) || s.offset < 0 || s.offset > size) return null;
    if (!s.calls || typeof s.calls !== 'object' || Array.isArray(s.calls) || !Array.isArray(s.started) || !Array.isArray(s.ended)) return null;
    // Every id and call name must be a string: a number or object in a damaged cache would count as an open job.
    if (!Object.values(s.calls).every((v) => typeof v === 'string') || !s.started.every((v) => typeof v === 'string') || !s.ended.every((v) => typeof v === 'string')) return null;
    if (s.offset > 0) {
      const b = Buffer.alloc(1);
      if (fs.readSync(fd, b, 0, 1, s.offset - 1) !== 1 || b[0] !== 0x0a) return null; // the cursor must follow a newline
    }
    if (typeof s.tail !== 'string' || s.tail !== tailAt(fd, s.offset)) return null; // the bytes before the cursor must be the ones saved: the file was not replaced
    return { offset: s.offset, scanner: BackgroundScanner.fromState({ calls: s.calls, started: s.started, ended: s.ended }) };
  } catch { return null; }
}

function writeCache(stateFile: string, c: CacheFile): void {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(c));
    fs.renameSync(tmp, stateFile);
  } catch { /* a cache fault never changes the answer: the next call scans in full */ }
}

/**
 * Open background work in the WHOLE transcript file, in 8 MB chunks (card precompact-guard-tighten, gap 1: the old 8 MB tail missed a
 * job started earlier). With a state file, a retry reads only the bytes added since the last complete line (a blocked auto compact is
 * tried again every model turn: measured 3.6 s per retry on a 543 MB transcript without it). A missing, corrupt, foreign or shorter-than-
 * cursor state, or a cursor that does not follow a newline, means a full scan. A last line with no newline yet is not consumed.
 * Null (unreadable) when the file cannot be read or the time budget runs out; a budget stop saves its progress first, so the next call
 * finishes the rest. `now` is a test seam.
 */
export function openBackgroundCountCached(file: string, stateFile: string | null, budgetMs: number, now: () => number = Date.now, includeTrailing = false): BackgroundScanResult {
  const t0 = now();
  let fd: number | null = null;
  let scannedBytes = 0;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const cached = stateFile ? readCache(stateFile, file, size, fd) : null;
    const scanner = cached?.scanner ?? new BackgroundScanner();
    let offset = cached?.offset ?? 0; // bytes through the last complete line
    let pos = offset;
    let pending: Buffer = Buffer.alloc(0);
    let skipping = false; // inside a record over MAX_RECORD_BYTES: its bytes are dropped up to the next newline
    const buf = Buffer.alloc(SCAN_CHUNK_BYTES);
    const save = (): void => { if (stateFile) writeCache(stateFile, { version: 1, file, offset, tail: tailAt(fd as number, offset), ...scanner.toState() }); };
    while (pos < size) {
      if (now() - t0 >= budgetMs) { save(); return { count: null, scannedBytes }; }
      const n = fs.readSync(fd, buf, 0, SCAN_CHUNK_BYTES, pos);
      if (n <= 0) break;
      const chunkStart = pos;
      pos += n;
      scannedBytes += n;
      let chunk = buf.subarray(0, n);
      if (skipping) {
        const nl = chunk.indexOf(0x0a);
        if (nl === -1) continue; // still inside the oversize record
        offset = chunkStart + nl + 1;
        chunk = chunk.subarray(nl + 1);
        skipping = false;
      }
      const joined = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
      const lastNl = joined.lastIndexOf(0x0a);
      if (lastNl === -1) {
        if (joined.length > MAX_RECORD_BYTES) { pending = Buffer.alloc(0); skipping = true; } else pending = joined;
        continue;
      }
      for (const raw of joined.toString('utf8', 0, lastNl).split('\n')) if (raw.length <= MAX_RECORD_BYTES) scanner.feed(raw); // a complete record over the cap is dropped, like a skipped one
      offset += lastNl + 1;
      pending = joined.subarray(lastNl + 1);
      if (pending.length > MAX_RECORD_BYTES) { pending = Buffer.alloc(0); skipping = true; }
    }
    if (includeTrailing && pending.length) scanner.feed(pending.toString('utf8'));
    save();
    return { count: scanner.count(), scannedBytes };
  } catch {
    return { count: null, scannedBytes };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* already closed */ } }
  }
}

/** The same scan with no cache. */
export function openBackgroundCountInFile(file: string, budgetMs: number): number | null {
  return openBackgroundCountCached(file, null, budgetMs, Date.now, true).count;
}

const END_WORD = /\b(PRE-PR|HOOK BUILD|HEAVY) END\b/i;
const VOID_WORD = /\bVOID\b/;

// A note says a start in a few shapes. A note that only talks about one ("after HOOK BUILD START", "START word") has none of
// them: such a note deferred a compact with no run open (live 12-22 09:33). Every repeat is bounded, because a note can be long.
const START_AT = String.raw`\b(?:PRE-PR|HOOK BUILD|HEAVY) START\b`;
// "START word" asks for one or waits for one. A clock time in the same sentence still holds it.
const NOT_WORD = String.raw`(?!\s{1,3}word\b)`;
const CLOCK = String.raw`\b(?:[01]?\d|2[0-3]):[0-5]\d`;
const START_SHAPES = [
  // It opens a line, a sentence or a "|" part. A date, a clock time or "PR A" may lead it.
  String.raw`(?:^[-* ]{0,3}|[.;!|]\s{1,3})(?:(?:\d{1,2}-\d{1,2}|${CLOCK}(?::\d{2})?|C[SD]T|PR [A-Z])[\s,:]{1,3}){0,4}${START_AT}${NOT_WORD}`,
  // A clock time stands just after it in the same sentence,
  String.raw`${START_AT}[^\n.;!|]{0,12}?${CLOCK}`,
  // or before it in the same sentence,
  String.raw`${CLOCK}[^\n.;!|]{0,45}?${START_AT}`,
].map((shape) => new RegExp(shape, 'im'));
// These read what follows the word. A wait or a plan quotes heads and reads too, so they skip an awaited START (below).
const REPORT_SHAPES = [
  // A head sha follows the word, at once or after "on", "at" or "head",
  String.raw`${START_AT}${NOT_WORD}(?:[^\n.;,|]{0,40}?\b(?:on|at|head))?\s{1,3}(?=[a-f]{0,39}\d)[0-9a-f]{7,40}\b`,
  // or a bracket after it names the head,
  String.raw`${START_AT}${NOT_WORD}[^\n.;,(|]{0,40}?\([^\n.;)|]{0,60}?\bhead (?=[a-f]{0,39}\d)[0-9a-f]{7,40}\b`,
  // or the run facts that rule V7.2 puts in a start note: free memory, load, the end time, a pid, the wait for the lock.
  String.raw`${START_AT}${NOT_WORD}[^\n.;|]{0,60}?\b(?:(?:free|load)[ :=~]{1,3}\d|\d{1,3}(?:\.\d{1,2})? ?GB free|ends? (?:at )?\d{1,2}:\d{2}|pid \d|waiting for the lock)`,
].map((shape) => new RegExp(shape, 'im'));
// A START in the first clause of "WAITS ON:" or "NEXT:" is awaited or planned. A comma, a stop or "|" ends that clause.
const AWAITED = /((?:WAITS ON|NEXT):[^\n.;!|,]{0,60}?)\b(?:PRE-PR|HOOK BUILD|HEAVY) START\b/gi;

function saysStart(note: string): boolean {
  const report = note.replace(AWAITED, '$1');
  return START_SHAPES.some((shape) => shape.test(note)) || REPORT_SHAPES.some((shape) => shape.test(report));
}

/**
 * True when a lane this session holds has a current note that says a start, and no END or VOID. A new note replaces the old one,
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
    if (saysStart(note) && !END_WORD.test(note) && !VOID_WORD.test(note)) return true;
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
      // A file that parses but is not a lock record (no session key, no expiry number) is unreadable too (gap 3).
      // A lock taken with no session (session: null, a run that no session started) is a record: it can never match this session.
      if (!rec || typeof rec !== 'object' || Array.isArray(rec) || !('session' in rec) || (typeof rec.session !== 'string' && rec.session !== null) || typeof rec.expiresAt !== 'number') return 'unreadable';
      records.push(rec);
    } catch { return 'unreadable'; }
  }
  return runLockLiveFor(records, sid8, nowMs) ? 'unsafe' : 'safe';
}

/** The land lock file: live when it exists and is younger than 30 minutes. */
export function landLockLive(mtimeMs: number | null, nowMs: number): boolean {
  return mtimeMs !== null && nowMs - mtimeMs < LAND_LOCK_MAX_AGE_MS;
}

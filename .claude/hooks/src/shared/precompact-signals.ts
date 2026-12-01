/**
 * Readers for the PreCompact dispatcher guard (card precompact-dispatcher-guard).
 * Pure functions: each takes text or parsed data and returns a verdict. The dispatcher does the file reads.
 * Design: .claudedocs/compact-investigation/2026-12-01-precompact-dispatcher-design.md, section 5.
 */

const PENDING_TAP_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const LAND_LOCK_MAX_AGE_MS = 30 * 60 * 1000;

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * The context size of the session: the last assistant line's usage, input + cache read + cache creation.
 * A partial or corrupt line is skipped. Null when no assistant line carries a usage.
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
      return num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
    } catch { /* a partial or corrupt line: look one line up */ }
  }
  return null;
}

/**
 * Background work still open: a shell (`with ID: <id>`) or an agent (`agentId: <id>`) that started and has no notification with
 * its <task-id> and a status of completed, failed, killed or stopped.
 */
export function openBackgroundCount(text: string): number {
  const started = new Set<string>();
  for (const m of text.matchAll(/with ID: ([A-Za-z0-9_-]+)/g)) started.add(m[1]);
  for (const m of text.matchAll(/agentId: ([A-Za-z0-9_-]+)/g)) started.add(m[1]);
  const ended = new Set<string>();
  for (const m of text.matchAll(/<task-id>([A-Za-z0-9_-]+)<\/task-id>[\s\S]{0,400}?<status>(completed|failed|killed|stopped)<\/status>/g)) ended.add(m[1]);
  let open = 0;
  for (const id of started) if (!ended.has(id)) open += 1;
  return open;
}

const START_WORD = /\b(PRE-PR|HOOK BUILD|HEAVY) START\b/i;
const END_WORD = /\b(PRE-PR|HOOK BUILD|HEAVY) END\b/i;
const VOID_WORD = /\bVOID\b/;

/**
 * True when a lane this session holds has a current note with a START word and no END or VOID. A new note replaces the old one,
 * so the END note clears it. Bad board JSON gives false: the caller marks a failed read as unreadable.
 */
export function startWithoutEnd(board: unknown, sessionId: string): boolean {
  const lanes = (board as { lanes?: unknown } | null)?.lanes;
  if (!Array.isArray(lanes)) return false;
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

/** The land lock file: live when it exists and is younger than 30 minutes. */
export function landLockLive(mtimeMs: number | null, nowMs: number): boolean {
  return mtimeMs !== null && nowMs - mtimeMs < LAND_LOCK_MAX_AGE_MS;
}

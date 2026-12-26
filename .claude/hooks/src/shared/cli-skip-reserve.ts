/**
 * A reservation of Dave's cli-skip tap (card tap-spend-after-create, seat ruling 12-15 17:31 and 17:37).
 *
 * pre-pr-gate reserves the tap at the PreToolUse allow. The tap is spent at PostToolUse, when the create ran
 * and made a PR; a failed create releases it. A refused create fires no PostToolUse, so its reservation stays until
 * the next create finds it void (a hook logged a deny for its tool_use_id). After ten minutes another create may
 * reserve the same tap, but the old row stays: a create that waited at a permission prompt still spends the tap.
 * A spend the store refused leaves the row `owed`: the next reserve pays it and is refused.
 * A settle that cannot take the reservation lock leaves a note file for its call. The next reserve applies the notes first.
 *
 * The rows live in their own file beside the decision store, one per tool_use_id: the store format does not change.
 * The tap itself is still spent through decisions.mjs decisionUse, so single use stays one code path.
 */
import { basename, dirname, join } from 'path';
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
// @ts-ignore TS7016: file-lock.mjs has no declaration file.
import { withLock } from '../../../../scripts/github/lib/file-lock.mjs';
import { decisionRead, decisionUse, decisionsPath, type Step } from './decisions-store.js';

export const RESERVE_TTL_MS = 10 * 60_000;
const LOCK_WAIT_MS = 1500;

interface Row { toolUseId: string; at: number; step: Step; key: string; head: string; label?: string; owed?: boolean }
type Rows = Record<string, Row>;

export const reservePath = (env: NodeJS.ProcessEnv = process.env): string => join(dirname(decisionsPath(env)), 'cli-skip-reservations.json');
const idOf = (t: { step: string; key: string; head: string }): string => `${t.step}\n${t.key}\n${t.head.toLowerCase()}`;

/** A missing file is an empty list. Any other problem is a throw: the caller then refuses (fail closed). */
function readRows(file: string): Rows {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch (err) { if ((err as { code?: string }).code === 'ENOENT') return {}; throw err; }
  const parsed = JSON.parse(text) as { rows?: unknown } | null;
  const rows = parsed?.rows;
  if (typeof rows !== 'object' || rows === null || Array.isArray(rows)) throw new Error('reservation file is corrupt');
  return rows as Rows;
}

function writeRows(file: string, rows: Rows): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ rows }), { mode: 0o600 });
  renameSync(tmp, file);
}

/** What a settle without the reservation lock decided for its row: remove it, or keep it as a debt. */
interface Note { toolUseId: string; outcome: 'drop' | 'owed' }

/** One note per call, named after the reservation file. A note has its own name, so writing it needs no lock. */
const notePrefix = (file: string): string => `${basename(file)}.settle-`;

function writeNote(file: string, note: Note): void {
  const path = join(dirname(file), `${notePrefix(file)}${createHash('sha256').update(note.toolUseId).digest('hex').slice(0, 32)}`);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(note), { mode: 0o600 });
  renameSync(tmp, path);
}

/** A note that cannot be read or applied. It carries the file, so the refusal can name it. */
class BadNote extends Error {
  constructor(readonly note: string) { super('unreadable settle note'); }
}

/** Applies the notes to the rows and returns the note files read. A note that cannot be read is a BadNote (fail closed). */
function applyNotes(file: string, rows: Rows): string[] {
  const dir = dirname(file);
  const found = readdirSync(dir).filter((n) => n.startsWith(notePrefix(file)) && !n.endsWith('.tmp')).map((n) => join(dir, n));
  for (const path of found) {
    try {
      const note = JSON.parse(readFileSync(path, 'utf8')) as Note;
      const row = rows[note.toolUseId];
      if (!row) continue;
      if (note.outcome === 'drop') delete rows[note.toolUseId];
      else rows[note.toolUseId] = { ...row, owed: true };
    } catch {
      throw new BadNote(path);
    }
  }
  return found;
}

export interface ReserveArgs { step: Step; key: string; head: string; label?: string; toolUseId: string; now: number; voidIf?: (toolUseId: string) => boolean; env?: NodeJS.ProcessEnv }

const useTap = (r: Row): boolean => decisionUse({ step: r.step, key: r.key, head: r.head, ...(r.label ? { label: r.label } : {}) }).ok === true;

/** Reserves the tap for this call. Refused while a live reservation for the same tap exists, unless it is void or ten minutes old. */
export function decisionReserve(a: ReserveArgs): { ok: boolean; reason?: string; note?: string } {
  const file = reservePath(a.env);
  try {
    const out = withLock(file, { lockWaitMs: LOCK_WAIT_MS }, () => {
      const rows = readRows(file);
      const notes = applyNotes(file, rows);
      if (notes.length > 0) {
        writeRows(file, rows);
        for (const note of notes) rmSync(note, { force: true });
      }
      // The tap must still exist now: a create that read it before another call spent it must not reserve (critic H1, one tap one PR).
      if (decisionRead({ step: a.step, key: a.key, head: a.head }) === null) return { ok: false, reason: 'no-decision' };
      const same = Object.entries(rows).filter(([, r]) => idOf(r) === idOf(a));
      // A create that ran could not spend the tap. Pay that now: the tap serves no second create.
      const owed = same.find(([, r]) => r.owed);
      if (owed) {
        if (useTap(owed[1])) { delete rows[owed[0]]; writeRows(file, rows); }
        return { ok: false, reason: 'no-decision' };
      }
      for (const [id, r] of same) {
        if (r.toolUseId === a.toolUseId) continue;
        // A refused call never runs: its row goes. Another row holds the tap for ten minutes and stays after that, for its own PostToolUse.
        if (a.voidIf?.(r.toolUseId) ?? false) delete rows[id];
        else if (a.now - r.at < RESERVE_TTL_MS) return { ok: false, reason: 'reserved' };
      }
      rows[a.toolUseId] = { toolUseId: a.toolUseId, at: a.now, step: a.step, key: a.key, head: a.head, ...(a.label ? { label: a.label } : {}) };
      writeRows(file, rows);
      return { ok: true };
    }) as { ok: boolean; reason?: string };
    return out.ok === true ? { ok: true } : { ok: false, reason: out.reason ?? 'lock' };
  } catch (err) {
    // A bad note blocks every later reserve until someone removes it, so the caller gets its path.
    return err instanceof BadNote ? { ok: false, reason: 'note', note: err.note } : { ok: false, reason: 'store' };
  }
}

export interface SettleArgs { toolUseId: string; outcome: 'spend' | 'release' }

/** Ends the reservation of this call. `spend` uses the tap up through decisionUse; `release` frees it. Another call's reservation is never touched. Paths come from the process env (decisionsPath), as decisionUse does. */
export function decisionSettle(a: SettleArgs): { ok: boolean; reason?: string } {
  const file = reservePath();
  const own = (rows: Rows): [string, Row] | undefined => Object.entries(rows).find(([, r]) => r.toolUseId === a.toolUseId);
  try {
    const out = withLock(file, { lockWaitMs: LOCK_WAIT_MS }, () => {
      const rows = readRows(file);
      const hit = own(rows);
      if (!hit) return { ok: false, reason: 'no-reservation' };
      const [id, row] = hit;
      // The create ran and the tap is still there (a busy store): the row keeps the debt, so the tap serves no second create.
      if (a.outcome === 'spend' && !useTap(row) && decisionRead(row) !== null) {
        rows[id] = { ...row, owed: true };
        writeRows(file, rows);
        return { ok: false, reason: 'owed' };
      }
      delete rows[id];
      writeRows(file, rows);
      return { ok: true };
    }) as { ok: boolean; reason?: string };
    // Another process holds the reservation lock. This call does not wait: a spend goes through decisionUse, which has its own lock,
    // and the end of the row is written as a note. A spend the store refused stays owed, and a release frees the tap.
    if (out.reason === 'lock') {
      const hit = own(readRows(file));
      if (hit) {
        const [, row] = hit;
        const owed = a.outcome === 'spend' && !useTap(row) && decisionRead(row) !== null;
        writeNote(file, { toolUseId: a.toolUseId, outcome: owed ? 'owed' : 'drop' });
        return owed ? { ok: false, reason: 'owed' } : { ok: true };
      }
    }
    return out.ok === true ? { ok: true } : { ok: false, reason: out.reason ?? 'lock' };
  } catch {
    return { ok: false, reason: 'store' };
  }
}

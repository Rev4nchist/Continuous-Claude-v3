/**
 * A reservation of Dave's cli-skip tap (card tap-spend-after-create, seat ruling 12-15 17:31 and 17:37).
 *
 * pre-pr-gate reserves the tap at the PreToolUse allow. The tap is spent at PostToolUse, when the create ran
 * and made a PR; a failed create releases it. A refused create fires no PostToolUse, so its reservation stays until
 * the next create finds it void (a hook logged a deny for its tool_use_id) or old (ten minutes).
 *
 * The rows live in their own file beside the decision store: the store format does not change. The tap itself is
 * still spent through decisions.mjs decisionUse, so single use stays one code path.
 */
import { dirname, join } from 'path';
import { readFileSync, renameSync, writeFileSync } from 'fs';
// @ts-ignore TS7016: file-lock.mjs has no declaration file.
import { withLock } from '../../../../scripts/github/lib/file-lock.mjs';
import { decisionRead, decisionUse, decisionsPath, type Step } from './decisions-store.js';

export const RESERVE_TTL_MS = 10 * 60_000;
const LOCK_WAIT_MS = 1500;

interface Row { toolUseId: string; at: number; step: Step; key: string; head: string; label?: string }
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

export interface ReserveArgs { step: Step; key: string; head: string; label?: string; toolUseId: string; now: number; voidIf?: (toolUseId: string) => boolean; env?: NodeJS.ProcessEnv }

/** Reserves the tap for this call. Refused while a live reservation for the same tap exists, unless it is void or ten minutes old. */
export function decisionReserve(a: ReserveArgs): { ok: boolean; reason?: string } {
  const file = reservePath(a.env);
  try {
    const out = withLock(file, { lockWaitMs: LOCK_WAIT_MS }, () => {
      const rows = readRows(file);
      const id = idOf(a);
      // The tap must still exist now: a create that read it before another call spent it must not reserve (critic H1, one tap one PR).
      if (decisionRead({ step: a.step, key: a.key, head: a.head }) === null) return { ok: false, reason: 'no-decision' };
      const held = rows[id];
      if (held && held.toolUseId !== a.toolUseId && a.now - held.at < RESERVE_TTL_MS && !(a.voidIf?.(held.toolUseId) ?? false)) return { ok: false, reason: 'reserved' };
      rows[id] = { toolUseId: a.toolUseId, at: a.now, step: a.step, key: a.key, head: a.head, ...(a.label ? { label: a.label } : {}) };
      writeRows(file, rows);
      return { ok: true };
    }) as { ok: boolean; reason?: string };
    return out.ok === true ? { ok: true } : { ok: false, reason: out.reason ?? 'lock' };
  } catch {
    return { ok: false, reason: 'store' };
  }
}

export interface SettleArgs { toolUseId: string; outcome: 'spend' | 'release' }

/** Ends the reservation of this call. `spend` uses the tap up through decisionUse; `release` frees it. Another call's reservation is never touched. Paths come from the process env (decisionsPath), as decisionUse does. */
export function decisionSettle(a: SettleArgs): { ok: boolean; reason?: string } {
  const file = reservePath();
  try {
    const out = withLock(file, { lockWaitMs: LOCK_WAIT_MS }, () => {
      const rows = readRows(file);
      const hit = Object.entries(rows).find(([, r]) => r.toolUseId === a.toolUseId);
      if (!hit) return { ok: false, reason: 'no-reservation' };
      const [id, row] = hit;
      if (a.outcome === 'spend') {
        const used = decisionUse({ step: row.step, key: row.key, head: row.head, ...(row.label ? { label: row.label } : {}) });
        if (used.ok !== true) return { ok: false, reason: 'no-decision' };
      }
      delete rows[id];
      writeRows(file, rows);
      return { ok: true };
    }) as { ok: boolean; reason?: string };
    return out.ok === true ? { ok: true } : { ok: false, reason: out.reason ?? 'lock' };
  } catch {
    return { ok: false, reason: 'store' };
  }
}

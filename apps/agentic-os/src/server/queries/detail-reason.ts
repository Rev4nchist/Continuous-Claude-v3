import { QUIET_MAX_SECONDS } from './fleet-join';

/** Why a session has no detail panel, as pure code. session-detail.ts and mission-control.ts pass in what they read. */
export type UnavailableReason = 'unknown id' | 'no state file' | 'ended' | 'older than 24 h' | 'not checked';

/** What the session table says about an id. `undefined`: the lookup failed. Null: the row lets the detail show. */
export function rowReason(row: { hasEnded: boolean; quietSeconds: number | null } | null | undefined): UnavailableReason | null {
  if (row === undefined) return 'not checked';
  if (row === null) return 'unknown id';
  if (row.hasEnded) return 'ended';
  if (row.quietSeconds === null || row.quietSeconds > QUIET_MAX_SECONDS) return 'older than 24 h';
  return null;
}

/** The session is listed and has no snapshot. A folder that was not read cannot say that the file is missing. */
export function snapshotReason(folder: { dirUnreadable: boolean }): UnavailableReason {
  return folder.dirUnreadable ? 'not checked' : 'no state file';
}

/** The "not available" answer of one poll: null when no detail was asked for, or when it is there. */
export function unavailableOf(
  result: { ok: true; value: { unavailable: { id: string; reason: UnavailableReason } | null } } | { ok: false } | null,
  id: string | null,
): { id: string; reason: UnavailableReason } | null {
  if (!result) return null;
  // A detail read that throws still answers, so the panel never waits on it forever.
  return result.ok ? result.value.unavailable : { id: id as string, reason: 'not checked' };
}

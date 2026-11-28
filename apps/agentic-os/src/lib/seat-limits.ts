/**
 * The weekly limit of the seat (card agentic-os-redesign, PR 2, seat ruling 2026-11-28 15:19). PURE: no imports, no I/O, no clock.
 * The seat's session state file holds hud.limits[] (writer: writeSnapshot in the plugin). This reads the `seven_day` window of the file of the
 * SEAT session only: the percent used and the reset time (parseResetsAt, src/server/sources/hud-parse.ts). A missing file, a missing window,
 * a percent outside 0 to 100 or a missing reset time is null, which the page shows as [not checked]. A missing value is never 0.
 */

export const WEEK_KIND = 'seven_day';

/** The slice of a state snapshot this reads. A full StateSnapshot fits. */
export type LimitSnapshot = {
  sessionId: string;
  hud: { limits: { kind: string; percentUsed: number; resetsAtMs: number | null }[] } | null;
};

export type SeatWeekly = { pct: number | null; resetsAtMs: number | null };

const NOT_CHECKED: SeatWeekly = { pct: null, resetsAtMs: null };

export function seatWeekly(snapshots: readonly LimitSnapshot[] | null, seatSid: string): SeatWeekly {
  const mine = snapshots?.find((snap) => snap.sessionId === seatSid);
  const week = mine?.hud?.limits.find((limit) => limit.kind === WEEK_KIND);
  if (week === undefined) return NOT_CHECKED;
  const pct = Number.isFinite(week.percentUsed) && week.percentUsed >= 0 && week.percentUsed <= 100 ? week.percentUsed : null;
  return { pct, resetsAtMs: week.resetsAtMs };
}

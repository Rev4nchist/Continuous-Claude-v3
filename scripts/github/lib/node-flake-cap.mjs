// Card node-flake-ledger (E1 of the prepr-rerun-alone counsel). A node --test file that FLAKEs a second time in 7 days fails the gate,
// with the same numbers as the hooks-vitest flake ledger: limit 2 in 7 days, this run counts. The record is the gate log
// (pre-pr-gates.jsonl): each step row already names its `flakes`. The hooks-vitest ledger itself is not touched.
import { readRows } from '../pre-pr-gate-stats.mjs';

export const FLAKE_LIMIT = 2;
export const FLAKE_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * The files of `flakes` that fail the cap: [{ file, count }]. count = the earlier runs in the window whose rows name the file,
 * counted by distinct run_id, plus this run. A row of `runId` is not an earlier run. A file that did not flake in this run never fails.
 */
export function flakeCap({ flakes, rows, runId, now = new Date() }) {
  const since = now.getTime() - FLAKE_WINDOW_DAYS * DAY_MS;
  const runsOf = new Map();
  for (const row of rows) {
    if (row.run_id === runId || !Array.isArray(row.flakes) || !(Date.parse(row.ts) >= since)) continue;
    for (const file of row.flakes) runsOf.set(file, (runsOf.get(file) ?? new Set()).add(row.run_id));
  }
  return (flakes ?? []).flatMap((file) => {
    const count = (runsOf.get(file)?.size ?? 0) + 1;
    return count >= FLAKE_LIMIT ? [{ file, count }] : [];
  });
}

/**
 * `result` is a gate result after rerunAlone. A PASS that names flakes and hits the cap becomes a FAIL that names each file.
 * An unreadable log leaves the result as it is and adds one warning note: the cap only adds fails.
 */
export function applyFlakeCap(result, { logFile, runId, now = new Date() }) {
  if (result.status !== 'PASS' || !result.flakes?.length) return result;
  let rows;
  try { rows = readRows(logFile); } catch (err) {
    return { ...result, notes: [...(result.notes ?? []), `flake cap: the gate log cannot be read (${String(err?.code ?? err?.message ?? err).split('\n')[0]}); the cap is not applied`] };
  }
  const hits = flakeCap({ flakes: result.flakes, rows, runId, now });
  if (hits.length === 0) return result;
  const named = hits.map((h) => `${h.file} (${h.count} in ${FLAKE_WINDOW_DAYS} days)`).join(', ');
  return { ...result, status: 'FAIL', detail: `FLAKE LEDGER FAIL ${named}; ${result.detail}` };
}

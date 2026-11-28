/**
 * Pure rule for the weekly limit reset time (card agentic-os-redesign, Phase D card 1). No imports, no I/O, no clock.
 * The session state file holds hud.limits[].resetsAt as an ISO time with a zone (writer: writeSnapshot in the plugin).
 * state-files.ts imports `server-only`, so the rule lives here and a pure spec reaches it (e2e/hud-parse.spec.ts).
 */

const MAX_LENGTH = 40;
const FIRST_YEAR = 2020;
const LAST_YEAR = 2100;
/** ISO 8601 with an explicit zone: Z or an offset. A time with no zone is refused, because Date.parse would read it in the server zone. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Epoch milliseconds of a reset time, or null when the value is missing, not a string, not a time, or far from now. */
export function parseResetsAt(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > MAX_LENGTH) return null;
  const text = value.trim();
  if (!ISO_WITH_ZONE.test(text)) return null;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  return year >= FIRST_YEAR && year <= LAST_YEAR ? ms : null;
}

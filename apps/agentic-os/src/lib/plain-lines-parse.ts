/**
 * The plain line file of the Work tab (card aos-plain-lines). Pure: no imports, no file access.
 * The file is written by scripts/coordination/plain-lines.mjs: { version: 1, lines: { <lane id>: { hash, line | null, keep?, at, by } } }.
 * The result maps a lane id to its plain line, or to null when the lane keeps its title ("the title says it"). A record with a blank, non-string or
 * over-long line, or a key that is not a plain lane id, is left out. A missing file is normal (no batch ran yet): an empty map and no problem.
 * An unreadable or bad file is a problem line and an empty map: the page says so and never reads a bad file as an empty store in silence.
 */

const LANE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_LINE = 400;
const MAX_RECORDS = 5000;

export type PlainLinesRead = {
  lines: Map<string, string | null>;
  problem: string | null;
};

const NOT_READ = 'The plain lines file could not be read.';
const NOT_VALID = 'The plain lines file is not valid.';

/** `text` is null when the file does not exist, '' when it exists and cannot be used, else the file text. */
export function parsePlainLines(text: string | null): PlainLinesRead {
  const lines = new Map<string, string | null>();
  if (text === null) return { lines, problem: null };
  if (text === '') return { lines, problem: NOT_READ };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { lines, problem: NOT_VALID };
  }
  const root = parsed as { version?: unknown; lines?: unknown } | null;
  if (root === null || typeof root !== 'object' || Array.isArray(root) || root.version !== 1) return { lines, problem: NOT_VALID };
  const records = root.lines;
  if (records === null || typeof records !== 'object' || Array.isArray(records)) return { lines, problem: NOT_VALID };
  for (const [id, record] of Object.entries(records as Record<string, unknown>)) {
    if (lines.size >= MAX_RECORDS) break;
    if (!LANE_ID.test(id) || record === null || typeof record !== 'object') continue;
    const { line, keep } = record as { line?: unknown; keep?: unknown };
    if (keep === true) {
      lines.set(id, null);
    } else if (typeof line === 'string' && line.trim() !== '' && line.length <= MAX_LINE && !/[\u0000-\u001f\u007f]/.test(line)) {
      lines.set(id, line.trim());
    }
  }
  return { lines, problem: null };
}

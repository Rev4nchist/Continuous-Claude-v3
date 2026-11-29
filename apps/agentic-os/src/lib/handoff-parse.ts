/**
 * The handoff check of the Seat page (card agentic-os-redesign, Phase D card 3). Pure: no imports, no file access.
 * A handoff file is YAML with a front matter block between the first two `---` lines. Only three fields leave it:
 * session_id, outcome, and a time. The front matter `date` has no time of day, so the time comes from the file name
 * (YYYY-MM-DD_HH-MM_<sid8>_<topic>.yaml, local time). The body is free text and is never read or returned.
 */

export const HANDOFF_OUTCOMES = ['SUCCEEDED', 'PARTIAL_PLUS', 'PARTIAL_MINUS', 'FAILED'] as const;
export type HandoffOutcome = (typeof HANDOFF_OUTCOMES)[number];

export interface HandoffFile {
  name: string;
  text: string;
}

export interface HandoffInfo {
  sessionId: string;
  outcome: HandoffOutcome;
  /** Epoch milliseconds from the file name, or null when the name has no valid time. */
  atMs: number | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_TIME = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})_/;
const MAX_FRONT_LINES = 40;

/** The lines between the first two `---` lines, or null when the file does not start with a front matter block. */
function frontMatter(text: string): string[] | null {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  if (end < 0 || end > MAX_FRONT_LINES) return null;
  return lines.slice(1, end);
}

function field(lines: string[], key: string): string | null {
  for (const line of lines) {
    const m = new RegExp(`^${key}:\\s*(\\S+)\\s*$`).exec(line);
    if (m) return m[1] ?? null;
  }
  return null;
}

/** Local time from the file name. A value that does not roll over cleanly (25:99, month 13) is null, never a guess. */
export function handoffTimeFromName(name: string): number | null {
  const m = NAME_TIME.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1, 6).map(Number) as [number, number, number, number, number];
  const date = new Date(y, mo - 1, d, h, mi);
  const same = date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d && date.getHours() === h && date.getMinutes() === mi;
  return same ? date.getTime() : null;
}

export function parseHandoff(text: string, fileName: string): HandoffInfo | null {
  const lines = frontMatter(text);
  if (!lines) return null;
  const sessionId = field(lines, 'session_id');
  const outcome = field(lines, 'outcome');
  if (!sessionId || !UUID.test(sessionId)) return null;
  if (!outcome || !(HANDOFF_OUTCOMES as readonly string[]).includes(outcome)) return null;
  return { sessionId, outcome: outcome as HandoffOutcome, atMs: handoffTimeFromName(fileName) };
}

/** The newest readable handoff of one session. The id in the file must equal the full session id; a bad file is skipped. */
export function pickNewestHandoff(files: HandoffFile[], sessionId: string): HandoffInfo | null {
  let best: HandoffInfo | null = null;
  for (const file of files) {
    const info = parseHandoff(file.text, file.name);
    if (!info || info.sessionId.toLowerCase() !== sessionId.toLowerCase()) continue;
    if (!best || (info.atMs ?? -Infinity) > (best.atMs ?? -Infinity)) best = info;
  }
  return best;
}

/**
 * The files of one session to open: .yaml files whose name holds _<sid8>_ in any case, newest name first, cut to `limit` AFTER the filter.
 * The name starts with the date, so a descending sort of the names is newest first.
 */
export function handoffCandidates(names: string[], sid8: string, limit: number): string[] {
  const needle = `_${sid8.toLowerCase()}_`;
  return names
    .filter((name) => name.endsWith('.yaml') && name.toLowerCase().includes(needle))
    .sort()
    .reverse()
    .slice(0, limit);
}

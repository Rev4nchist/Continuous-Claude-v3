/**
 * Card agentic-os-app-health: the health strip of the cockpit. PURE: no 'server-only', no '@/' import, no spawn, no clock read.
 *
 * Inputs (all injected): the reader rows of reader-sources.ts, the auto-start answer, the app start time and the clock.
 * A reader is stale when its status is not ok, or its age is over STALE_SEC, or its age is not a number >= 0.
 * Auto-start is read only (seat ruling 2026-12-02): "set", "not set", and "not checked" for anything else.
 */

/** A reader whose data is older than this is stale. The poll is 30 s, so a stopped reader shows within one refresh after the limit. */
export const STALE_SEC = 1800;

export type AutoStartWord = 'set' | 'not set' | 'not checked';
export type StripReader = { id: string; label: string; ageMin: number | null; stale: boolean; status: 'ok' | 'degraded' | 'error'; detail: string };
export type HealthStrip = {
  app: { up: true; upMin: number | null };
  autoStart: AutoStartWord;
  readers: StripReader[];
  /** null when there is no reader to count: "not checked", never 0. */
  staleCount: number | null;
  summary: string;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

function toReader(raw: unknown): StripReader | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '') return null;
  const status = raw.status === 'ok' || raw.status === 'degraded' || raw.status === 'error' ? raw.status : 'error';
  const age = raw.ageSec;
  const ageOk = typeof age === 'number' && Number.isFinite(age) && age >= 0;
  return {
    id: raw.id.slice(0, 40),
    label: text(raw.label, 80) || raw.id.slice(0, 40),
    ageMin: ageOk ? Math.floor(age / 60) : null,
    stale: status !== 'ok' || !ageOk || age > STALE_SEC,
    status,
    detail: text(raw.detail, 160),
  };
}

/**
 * The auto-start word from two read-only answers: the exit code of `schtasks /Query /TN <name>` (null: it could not run, or timed out)
 * and whether a startup-folder entry exists (null: the folder could not be read). "not set" needs both reads to answer and find nothing:
 * schtasks exits 1 for a task that does not exist. Any other failure without a find reads "not checked".
 */
export function autoStartWord(input: unknown): AutoStartWord {
  if (!isRecord(input)) return 'not checked';
  const { taskExit, startupEntry } = input;
  if (taskExit === 0 || startupEntry === true) return 'set';
  if (taskExit === 1 && startupEntry === false) return 'not set';
  return 'not checked';
}

export function buildHealthStrip(input: unknown): HealthStrip {
  const src = isRecord(input) ? input : {};
  const rows = Array.isArray(src.readers) ? src.readers : [];
  const readers = rows.map(toReader).filter((r): r is StripReader => r !== null);
  const autoStart: AutoStartWord = src.autoStart === 'set' || src.autoStart === 'not set' ? src.autoStart : 'not checked';
  const nowMs = typeof src.nowMs === 'number' && Number.isFinite(src.nowMs) ? src.nowMs : null;
  const since = typeof src.appUpSinceMs === 'number' && Number.isFinite(src.appUpSinceMs) ? src.appUpSinceMs : null;
  const upMin = nowMs !== null && since !== null && nowMs >= since ? Math.floor((nowMs - since) / 60_000) : null;
  const staleCount = readers.length === 0 ? null : readers.filter((r) => r.stale).length;
  const summary = staleCount === null ? 'not checked' : staleCount === 0 ? 'all fresh' : `${staleCount} stale`;
  return { app: { up: true, upMin }, autoStart, readers, staleCount, summary };
}

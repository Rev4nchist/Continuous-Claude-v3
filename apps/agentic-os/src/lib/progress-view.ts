/**
 * The Progress view of the cockpit (card agentic-os-progress-view): one row per project of the lane export, each with its lanes.
 * A pure function: no file, no clock, no server. The reader (src/server/sources/progress-inputs.ts) opens the files and passes `nowMs`.
 *
 * Inputs, both read-only, each `{ exportedAt, rows }` (scripts/coordination/export-dash-data.mjs):
 *   projects.json  one row per project of scripts/coordination/lane-projects.json (plus "unassigned")
 *   lanes.json     one row per open lane, with `project`, `state`, `band`, `held`, `holder` (a name)
 *
 * Seat ruling 2026-12-02:
 *   - no waves in this card (they are not in the export; a later card);
 *   - holder NAME only: `holder_label` (name plus session handle) is never read, so no handle can reach the page;
 *   - a missing, unreadable or stale file (older than STALE_MS) reads "not checked", never "none" or 0. A missing projects file gives no
 *     rows at all. A missing lanes file keeps the project rows and marks each lane list `checked: false`.
 * A malformed row is skipped and counted. Nothing here throws.
 */

export type ProgressLane = {
  id: string;
  title: string;
  state: string;
  band: string | null;
  held: boolean;
  holder: string | null;
};

export type ProgressProject = {
  key: string;
  name: string;
  goal: string | null;
  doneWhen: string | null;
  statusWord: 'Done' | 'Parked' | 'Open' | 'No end set' | 'Unknown';
  /** Terminal lanes done and in all; null when the row has no usable count. */
  terminal: { done: number; total: number } | null;
  lanes: { checked: boolean; items: ProgressLane[] };
};

export type ProgressView = {
  /** False when the projects file is missing, bad or stale: there are no rows then. */
  checked: boolean;
  /** The older `exportedAt` of the files that were read and fresh; null when none. */
  asOf: string | null;
  /** Why the view is not checked, when the files themselves disagree ('mixed export'); null for a missing or stale file and for a checked view. */
  reason: string | null;
  projects: ProgressProject[];
  /** Rows of either file that were malformed and left out. */
  skipped: number;
  /** Valid lanes whose project is not in the projects file. */
  unmatched: number;
};

/** A file older than this is not trusted. The lane export runs at least once a day (CCv3-Lane-Snapshot, 23:55), plus on every FleetOps refresh. */
/** The reason a view is not checked when the two files disagree. */
export const MIXED_EXPORT = 'mixed export';

export const STALE_MS = 36 * 3_600_000;

const CLIP = { id: 160, name: 120, title: 200, goal: 300 } as const;
const STATE_RANK: Record<string, number> = { active: 0, review: 1, ready: 1, blocked: 2, backlog: 3 };
const BAND_RANK: Record<string, number> = { P0: 0, P1: 1, P2: 2 };

type Raw = Record<string, unknown>;
const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const clip = (v: string, max: number): string => (v.length > max ? `${v.slice(0, max - 1)}…` : v);
const word = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' ? clip(v.trim(), max) : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/** The rows of a file when it is fresh and well formed, else null ("not checked"). */
function readFile(raw: unknown, nowMs: number): { exportedAt: string; rows: unknown[] } | null {
  if (!isRecord(raw) || !Array.isArray(raw.rows) || typeof raw.exportedAt !== 'string') return null;
  const at = Date.parse(raw.exportedAt);
  if (!Number.isFinite(at) || nowMs - at > STALE_MS) return null;
  return { exportedAt: raw.exportedAt, rows: raw.rows };
}

function statusWord(row: Raw): ProgressProject['statusWord'] {
  if (row.status === 'done') return 'Done';
  if (row.parked === true) return 'Parked';
  if (row.status === 'open') return 'Open';
  if (row.status === 'no_end') return 'No end set';
  return 'Unknown';
}

function toProject(raw: unknown): Omit<ProgressProject, 'lanes'> | null {
  if (!isRecord(raw)) return null;
  const key = word(raw.key, CLIP.id);
  const name = word(raw.name, CLIP.name);
  if (key === null || name === null) return null;
  const done = count(raw.terminal_done);
  const total = count(raw.terminal_total);
  return {
    key,
    name,
    goal: word(raw.goal, CLIP.goal),
    doneWhen: word(raw.done_when, CLIP.goal),
    statusWord: statusWord(raw),
    terminal: done !== null && total !== null ? { done, total } : null,
  };
}

function toLane(raw: unknown): (ProgressLane & { project: string }) | null {
  if (!isRecord(raw)) return null;
  const id = word(raw.id, CLIP.id);
  const title = word(raw.title, CLIP.title);
  const project = word(raw.project, CLIP.id);
  const state = word(raw.state, CLIP.name);
  if (id === null || title === null || project === null || state === null) return null;
  return { id, title, project, state, band: word(raw.band, 8), held: raw.held === true, holder: word(raw.holder, CLIP.name) };
}

const rankOf = (l: ProgressLane): number => (l.held ? 0 : (STATE_RANK[l.state] ?? 4));

function order(a: ProgressLane, b: ProgressLane): number {
  const byState = rankOf(a) - rankOf(b);
  if (byState !== 0) return byState;
  const byBand = (BAND_RANK[a.band ?? ''] ?? 3) - (BAND_RANK[b.band ?? ''] ?? 3);
  return byBand !== 0 ? byBand : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function buildProgressView(input: { projects: unknown; lanes: unknown; nowMs: number }): ProgressView {
  const projectsFile = readFile(input.projects, input.nowMs);
  if (projectsFile === null) return { checked: false, asOf: null, reason: null, projects: [], skipped: 0, unmatched: 0 };
  const lanesFile = readFile(input.lanes, input.nowMs);
  // Two files of two different exports are never joined (CLI run 1 finding, seat ruling 2026-12-02): that is "not checked", with its reason.
  if (lanesFile !== null && Date.parse(lanesFile.exportedAt) !== Date.parse(projectsFile.exportedAt)) {
    return { checked: false, asOf: null, reason: MIXED_EXPORT, projects: [], skipped: 0, unmatched: 0 };
  }

  let skipped = 0;
  const projects = new Map<string, ProgressProject>();
  for (const raw of projectsFile.rows) {
    const p = toProject(raw);
    if (p === null) skipped += 1;
    else if (projects.has(p.key)) skipped += 1; // a duplicate key: the first row stays, the second is counted
    else projects.set(p.key, { ...p, lanes: { checked: lanesFile !== null, items: [] } });
  }

  let unmatched = 0;
  for (const raw of lanesFile?.rows ?? []) {
    const lane = toLane(raw);
    if (lane === null) {
      skipped += 1;
      continue;
    }
    const owner = projects.get(lane.project);
    if (owner === undefined) unmatched += 1;
    else owner.lanes.items.push({ id: lane.id, title: lane.title, state: lane.state, band: lane.band, held: lane.held, holder: lane.holder });
  }
  for (const p of projects.values()) p.lanes.items.sort(order);

  const times = [projectsFile.exportedAt, lanesFile?.exportedAt].filter((t): t is string => t !== undefined);
  const asOf = times.reduce((oldest, t) => (Date.parse(t) < Date.parse(oldest) ? t : oldest));
  return { checked: true, asOf, reason: null, projects: [...projects.values()], skipped, unmatched };
}

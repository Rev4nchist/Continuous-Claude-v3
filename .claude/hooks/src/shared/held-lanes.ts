/**
 * Card push-gate-warn-faults (seat ruling 2026-12-02, option B). 95 percent of the 556 ship warnings of 7 days were a session pushing the branch of its
 * OWN card (guard-decisions.jsonl). The push rule of decision-gate lets such a push pass with no ship decision. The hook has no local record of which lane a
 * session holds (the identity file keeps none), so it asks the lane shim, read-only: `mine --json --as <session>`. The shim reads the live database. A failure,
 * a timeout, bad JSON or an empty answer is "unknown": the caller keeps today's ship rule (fail closed to the old behaviour). No state file, no pg client here.
 */
import { spawnSync } from 'node:child_process';
import { laneShimPath } from './lane-board.js';

/** The longest the shim may take. The caller passes less when the hook has less time left. */
export const HELD_LANES_TIMEOUT_MS = 3000;
/** A session id the hook reads from the payload: one argument, no shell, but kept to the shape of a uuid or a test name. */
const SESSION_ID = /^[\w.-]{1,80}$/;

/**
 * True when `branch` is `<prefix>/<lane>` or `<prefix>/<lane>-<n>` of a lane in `held`. A `re-` lane never counts, and neither does the `re/` prefix: a review
 * engine card keeps Dave's tap (and the holdout scan) until the scan is live. A lane id that only STARTS the branch name does not count (`app-pr` is not
 * `app-pr-ready-land`), and a suffix must be digits.
 */
export function ownCardBranch(branch: string, held: readonly string[]): boolean {
  const m = /^([^/]+)\/([^/]+)$/.exec(branch);
  if (m === null || m[1] === 're') return false;
  const name = m[2];
  return held.some((id) => {
    if (id === '' || id.startsWith('re-')) return false;
    if (name === id) return true;
    return name.startsWith(`${id}-`) && /^\d+$/.test(name.slice(id.length + 1));
  });
}

/**
 * The ids of the open lanes this session holds, or null when they cannot be read. `shim` and `timeoutMs` are test seams; the default is the lane shim of the
 * home folder and 3 s. A lane whose owner is another session is left out (a stale answer or a shim that ignores --as holds nothing for us).
 */
export function readHeldLanes(sessionId: string, env: NodeJS.ProcessEnv, opts: { shim?: string; timeoutMs?: number } = {}): string[] | null {
  try {
    if (!SESSION_ID.test(sessionId)) return null;
    const shim = opts.shim ?? laneShimPath(env);
    const r = spawnSync('node', [shim, 'mine', '--json', '--as', sessionId, '--project', 'continuous-claude'], {
      encoding: 'utf8',
      timeout: opts.timeoutMs ?? HELD_LANES_TIMEOUT_MS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env,
    });
    if (r.error || r.status !== 0 || typeof r.stdout !== 'string' || r.stdout.trim() === '') return null;
    const rows: unknown = JSON.parse(r.stdout);
    if (!Array.isArray(rows)) return null;
    const ids: string[] = [];
    for (const row of rows) {
      if (row === null || typeof row !== 'object') continue;
      const { id, owner_session_id: owner } = row as { id?: unknown; owner_session_id?: unknown };
      if (typeof id !== 'string' || id === '') continue;
      if (owner !== undefined && owner !== sessionId) continue;
      ids.push(id);
    }
    return ids;
  } catch {
    return null;
  }
}

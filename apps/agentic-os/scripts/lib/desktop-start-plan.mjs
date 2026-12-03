/**
 * Card agentic-os-run-desktop: the decisions of the desktop start command, as pure functions (no server, no build, no spawn).
 * The launcher (scripts/start-desktop.mjs) reads the facts and acts on the answer. Rows: e2e/desktop-start.spec.ts.
 */

/** The logon task name. src/server/sources/auto-start.ts reads the same name for the health strip. */
export const AUTOSTART_TASK_NAME = 'AgenticOS';

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * What to do before the server starts.
 * - the port already answers: leave it alone (a second server would clash on the port and crash at every logon)
 * - no build, or a build older than the newest source: build first
 * - a time that is missing or not a number: build (never start on a guess)
 */
export function planStart({ portAnswers, buildMtimeMs, newestSourceMtimeMs }) {
  if (portAnswers === true) return { action: 'already-running' };
  if (!finite(buildMtimeMs) || !finite(newestSourceMtimeMs)) return { action: 'build-then-start' };
  return buildMtimeMs < newestSourceMtimeMs ? { action: 'build-then-start' } : { action: 'start' };
}

/** What to do after the build step. An old build still serves, so a failed build with one in place starts it. */
export function afterBuild({ buildOk, buildExists }) {
  if (buildOk === true) return { action: 'start' };
  if (buildExists === true) return { action: 'start-old-build' };
  return { action: 'fail', exitCode: 2 };
}

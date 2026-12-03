/**
 * Card agentic-os-run-desktop: the decisions of the desktop start command, as pure functions (no server, no build, no spawn).
 * The launcher (scripts/start-desktop.mjs) reads the facts and acts on the answer. Rows: e2e/desktop-start.spec.ts.
 */

/** The logon task name. src/server/sources/auto-start.ts reads the same name for the health strip. */
export const AUTOSTART_TASK_NAME = 'AgenticOS';

import { existsSync, mkdirSync, openSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Where the old build waits during a build. It MUST sit outside the reach of the build's own checks: `npm run build` runs `eslint .`
 * first and tsc includes every **.ts, so a backup folder directly in the app folder is linted and type-checked, the build fails, and the
 * app falls back to the old build for good (found by the live task run after PR 919). Both tools skip node_modules.
 * A clean install (npm ci) deletes node_modules and the backup with it: a missing backup is normal, never an error.
 */
export const backupPath = (appDir) => join(appDir, 'node_modules', '.cache', 'aos-next-prev');

/**
 * Run a build and keep the old one when it fails. `next build` clears .next BEFORE it compiles (cleanDistDir, CLI run 1 major),
 * so a compile error leaves no build at all. This moves .next to backupPath(appDir), runs the build, and
 * - on success removes the backup,
 * - on failure removes the partial .next and moves the backup back (only a folder this call moved, or a leftover backup of a crashed run
 *   that has no .next beside it). A backup that is gone by then (npm ci) leaves no build and is not an error.
 * A move or restore that throws is returned as restoreError, never swallowed: the caller stops with a clear line. The backup stays where it is.
 * fsOps.renameSync is a test seam. Returns { ok, restored, restoreError? }.
 */
export function buildKeepingOld({ appDir, runBuild, fsOps = {} }) {
  const rename = fsOps.renameSync ?? renameSync;
  const next = join(appDir, '.next');
  const backup = backupPath(appDir);
  try {
    if (existsSync(backup)) {
      if (existsSync(next)) rmSync(backup, { recursive: true, force: true });
      else rename(backup, next);
    }
    const moved = existsSync(next);
    if (moved) {
      mkdirSync(dirname(backup), { recursive: true });
      rename(next, backup);
    }
    const ok = runBuild() === true;
    if (ok) {
      if (moved) rmSync(backup, { recursive: true, force: true });
      return { ok: true, restored: false };
    }
    rmSync(next, { recursive: true, force: true });
    if (!moved || !existsSync(backup)) return { ok: false, restored: false };
    rename(backup, next);
    return { ok: false, restored: true };
  } catch (error) {
    return { ok: false, restored: false, restoreError: error instanceof Error ? error.message : String(error) };
  }
}

/** Open the server log for append. The folder is made first: append mode makes the file, never its parent folders (CLI run 1 minor). */
export function openServerLog(logDir, logFile) {
  mkdirSync(logDir, { recursive: true });
  return openSync(logFile, 'a');
}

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

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { AUTOSTART_TASK_NAME, afterBuild, planStart } from '../scripts/lib/desktop-start-plan.mjs';

/**
 * Card agentic-os-run-desktop: one start command for the desktop app, and the logon task that runs it.
 * Pure functions: no server, no build, no spawn, no schtasks. The live proof (the app answers on 127.0.0.1:3010 after a task run) is a saved
 * artifact of the card, not a row here.
 *
 * DONE WHEN (card): after a logon the app answers on 127.0.0.1:3010 with no hand step, and the health strip shows auto-start on.
 * Dave's taps 2026-12-03: a scheduled task named AgenticOS; the start command builds first when the sources are newer than the build.
 *
 * Ways the unit can fail (one test each):
 *   1 the port already answers, and the command starts a second server (a port clash, a crash loop at every logon)
 *   2 there is no build, and the command starts without building (next start dies)
 *   3 the build is older than the newest source, and the command starts the old build (the app shows old code)
 *   4 a build exactly as new as the newest source, or newer, is rebuilt (a slow logon for nothing)
 *   5 a build that fails with an old build in place stops the app (no app at all, when an old one would serve)
 *   6 a build that fails with no build starts anyway (next start dies) or exits 0 (the task looks fine)
 *   7 a missing or non-finite time reads as fresh (an unreadable folder hides a stale build)
 *   8 the task name differs from the name the health strip looks for (the strip says "not set" for a task that exists)
 */

const T = 1_700_000_000_000;
const plan = (over: Record<string, unknown> = {}) =>
  planStart({ portAnswers: false, buildMtimeMs: T, newestSourceMtimeMs: T - 1000, ...over });

test('1 a port that answers means already running: no build, no second server', () => {
  expect(plan({ portAnswers: true })).toEqual({ action: 'already-running' });
  expect(plan({ portAnswers: true, buildMtimeMs: null })).toEqual({ action: 'already-running' });
});

test('2 no build means build, then start', () => {
  expect(plan({ buildMtimeMs: null })).toEqual({ action: 'build-then-start' });
});

test('3 a build older than the newest source means build, then start', () => {
  expect(plan({ buildMtimeMs: T, newestSourceMtimeMs: T + 1 })).toEqual({ action: 'build-then-start' });
});

test('4 a build as new as the newest source, or newer, starts with no build', () => {
  expect(plan({ buildMtimeMs: T, newestSourceMtimeMs: T })).toEqual({ action: 'start' });
  expect(plan({ buildMtimeMs: T + 5000, newestSourceMtimeMs: T })).toEqual({ action: 'start' });
});

test('5 a failed build with an old build in place starts the old build', () => {
  expect(afterBuild({ buildOk: false, buildExists: true })).toEqual({ action: 'start-old-build' });
  expect(afterBuild({ buildOk: true, buildExists: true })).toEqual({ action: 'start' });
});

test('6 a failed build with no build is a failure with a non-zero exit', () => {
  const out = afterBuild({ buildOk: false, buildExists: false });
  expect(out.action).toBe('fail');
  expect(out.exitCode).not.toBe(0);
});

test('7 a missing or non-finite time builds, never starts on a guess', () => {
  expect(plan({ newestSourceMtimeMs: null })).toEqual({ action: 'build-then-start' });
  expect(plan({ newestSourceMtimeMs: Number.NaN })).toEqual({ action: 'build-then-start' });
  expect(plan({ buildMtimeMs: Number.NaN })).toEqual({ action: 'build-then-start' });
});

test('8 the task name is the one the health strip reads', () => {
  expect(AUTOSTART_TASK_NAME).toBe('AgenticOS');
  const source = readFileSync(fileURLToPath(new URL('../src/server/sources/auto-start.ts', import.meta.url)), 'utf8');
  expect(source).toContain(`|| '${AUTOSTART_TASK_NAME}'`);
});

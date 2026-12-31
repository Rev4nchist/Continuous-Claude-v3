import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { constants, getPriority, setPriority, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { AUTOSTART_TASK_NAME, afterBuild, backupPath, buildKeepingOld, openServerLog, planStart } from '../scripts/lib/desktop-start-plan.mjs';

/**
 * Card agentic-os-run-desktop: one start command for the desktop app, and the logon task that runs it.
 * Pure functions: no server, no build, no schtasks. Only row 18 starts the real command, with --plan-only. The live proof (the app answers on 127.0.0.1:3010 after a task run) is a saved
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
 * CLI run 1 findings (real folders in a temp dir):
 *   9 a build that succeeds leaves the old build in place, or leaves the new build without its backup folder
 *  10 a build that fails deletes the old build (next build clears .next first), so the fallback has nothing to start
 *  11 a build that fails with no old build leaves a partial .next or a backup folder behind
 *  12 the restore fails and the launcher hides it (a silent half state)
 *  13 a leftover backup from a crashed run, with no .next, is never recovered (the app has no build at all)
 *  14 the log folder is missing on a first run and the log open throws ENOENT before the server starts
 * Live run after PR 919 (the build failed at logon because eslint . linted the backup inside the app folder):
 *  15 the backup folder is inside the reach of eslint or tsc, so the build of an app that has an old build always fails
 *  16 the backup folder cannot be made when node_modules is missing (a clean checkout), and the build step throws
 *  17 the backup is gone when the build fails (npm ci wiped node_modules), and the launcher calls that an error and exits 4
 * Measured 2026-12-29 on a full computer: "/" gave no answer in 28 s below the normal priority, and 200 in 3.5 s at the normal one:
 *  18 a scheduled task starts the command below the normal priority, and the server keeps it
 * Measured 2026-12-30 on the running server, on a full computer: the first answer after a rest took 52.7 s at the low priorities of a task for files and memory,
 * and 2.8 to 5.1 s at the normal ones. No call of Node lifts these two, so the task itself must have the normal priority:
 *  19 the task is registered with no priority of its own (Windows takes 7), so its program reads files at a low priority; or with 5 or 6, which are normal for the
 *     processor and for files, but lower for memory (Microsoft, Task Scheduler schema, element Priority)
 */

const OLD_FILE = 'BUILD_ID';
const withApp = (run: (appDir: string) => void) => {
  const appDir = mkdtempSync(join(tmpdir(), 'aos-build-'));
  try {
    run(appDir);
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
};
const oldBuild = (appDir: string, text = 'old') => {
  mkdirSync(join(appDir, '.next'), { recursive: true });
  writeFileSync(join(appDir, '.next', OLD_FILE), text);
};
// next build clears .next first, then writes the new output (or a partial one when it fails).
const fakeBuild = (appDir: string, ok: boolean) => () => {
  rmSync(join(appDir, '.next'), { recursive: true, force: true });
  mkdirSync(join(appDir, '.next'), { recursive: true });
  writeFileSync(join(appDir, '.next', ok ? OLD_FILE : 'partial.txt'), ok ? 'new' : 'half');
  return ok;
};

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

test('9 a build that succeeds keeps the new build and removes the backup folder', () => {
  withApp((appDir) => {
    oldBuild(appDir);
    const out = buildKeepingOld({ appDir, runBuild: fakeBuild(appDir, true) });
    expect(out).toEqual({ ok: true, restored: false });
    expect(readFileSync(join(appDir, '.next', OLD_FILE), 'utf8')).toBe('new');
    expect(existsSync(backupPath(appDir))).toBe(false);
  });
});

test('10 a build that fails brings the old build back and drops the partial output', () => {
  withApp((appDir) => {
    oldBuild(appDir, 'old-good');
    const out = buildKeepingOld({ appDir, runBuild: fakeBuild(appDir, false) });
    expect(out).toEqual({ ok: false, restored: true });
    expect(readFileSync(join(appDir, '.next', OLD_FILE), 'utf8')).toBe('old-good');
    expect(existsSync(join(appDir, '.next', 'partial.txt'))).toBe(false);
    expect(existsSync(backupPath(appDir))).toBe(false);
  });
});

test('11 a build that fails with no old build leaves nothing behind', () => {
  withApp((appDir) => {
    const out = buildKeepingOld({ appDir, runBuild: fakeBuild(appDir, false) });
    expect(out).toEqual({ ok: false, restored: false });
    expect(existsSync(join(appDir, '.next'))).toBe(false);
    expect(existsSync(backupPath(appDir))).toBe(false);
  });
});

test('12 a restore that fails is reported, and the backup stays where it is', () => {
  withApp((appDir) => {
    oldBuild(appDir, 'old-good');
    const fsOps = {
      renameSync: (from: string, to: string) => {
        if (to.endsWith('.next')) throw new Error('EPERM: rename blocked');
        renameSync(from, to);
      },
    };
    const out = buildKeepingOld({ appDir, runBuild: fakeBuild(appDir, false), fsOps });
    expect(out.ok).toBe(false);
    expect(out.restored).toBe(false);
    expect(out.restoreError).toContain('EPERM');
    expect(readFileSync(join(backupPath(appDir), OLD_FILE), 'utf8')).toBe('old-good');
  });
});

test('13 a leftover backup of a crashed run is recovered when there is no .next', () => {
  withApp((appDir) => {
    mkdirSync(backupPath(appDir), { recursive: true });
    writeFileSync(join(backupPath(appDir), OLD_FILE), 'crashed-run-good');
    const out = buildKeepingOld({ appDir, runBuild: fakeBuild(appDir, false) });
    expect(out).toEqual({ ok: false, restored: true });
    expect(readFileSync(join(appDir, '.next', OLD_FILE), 'utf8')).toBe('crashed-run-good');
  });
});

test('14 the log folder is made before the log opens', () => {
  withApp((appDir) => {
    const logDir = join(appDir, 'logs', 'deeper');
    const fd = openServerLog(logDir, join(logDir, 'agentic-os-desktop.log'));
    expect(typeof fd).toBe('number');
    expect(existsSync(join(logDir, 'agentic-os-desktop.log'))).toBe(true);
  });
});

test('15 the backup folder is outside the reach of eslint and tsc', () => {
  const appDir = join(tmpdir(), 'aos-reach');
  expect(relative(appDir, backupPath(appDir)).replaceAll('\\', '/').startsWith('node_modules/')).toBe(true);
  const root = fileURLToPath(new URL('..', import.meta.url));
  expect(readFileSync(join(root, 'eslint.config.mjs'), 'utf8')).toContain("'node_modules/**'");
  expect(JSON.parse(readFileSync(join(root, 'tsconfig.json'), 'utf8')).exclude).toContain('node_modules');
});

test('16 a build keeps and restores the old build when node_modules does not exist yet', () => {
  withApp((appDir) => {
    oldBuild(appDir, 'old-good');
    expect(existsSync(join(appDir, 'node_modules'))).toBe(false);
    const out = buildKeepingOld({ appDir, runBuild: fakeBuild(appDir, false) });
    expect(out).toEqual({ ok: false, restored: true });
    expect(readFileSync(join(appDir, '.next', OLD_FILE), 'utf8')).toBe('old-good');
  });
});

test('17 a backup wiped during a failed build (npm ci) is not an error', () => {
  withApp((appDir) => {
    oldBuild(appDir, 'old-good');
    const runBuild = () => {
      rmSync(backupPath(appDir), { recursive: true, force: true });
      return fakeBuild(appDir, false)();
    };
    const out = buildKeepingOld({ appDir, runBuild });
    expect(out).toEqual({ ok: false, restored: false });
    expect(existsSync(join(appDir, '.next'))).toBe(false);
  });
});

test('19 the task gives its program the normal priority', () => {
  // Breaks when register-autostart.ps1 sets no priority, or another one than 4. -WhatIf registers nothing; the script refuses a worktree, so a copy of it runs.
  test.skip(process.platform !== 'win32', 'scheduled tasks are a part of Windows');
  withApp((appDir) => {
    mkdirSync(join(appDir, 'scripts'));
    const script = join(appDir, 'scripts', 'register-autostart.ps1');
    writeFileSync(script, readFileSync(new URL('../scripts/register-autostart.ps1', import.meta.url)));
    writeFileSync(join(appDir, 'scripts', 'start-desktop.mjs'), '');
    const run = spawnSync('pwsh', ['-NoProfile', '-File', script, '-WhatIf'], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('What if');
    expect(Number(/task priority (\d+)/.exec(run.stdout)?.[1]), 'only 4 is normal for the processor, for files and for memory').toBe(4);
  });
});

test('18 the command lifts itself to the normal priority', () => {
  // Breaks when start-desktop.mjs no longer raises its priority. The task has none of its own, so Windows starts it below normal.
  test.skip(process.platform !== 'win32', 'only Windows starts the command from a task, and Linux refuses a raise without root');
  const own = getPriority();
  const { PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = constants.priority;
  const say = (...args: string[]) => spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30_000, windowsHide: true }).stdout;
  setPriority(PRIORITY_BELOW_NORMAL);
  try {
    expect(Number(say('-e', 'process.stdout.write(String(os.getPriority()))')), 'control: a program under this one starts below normal').toBe(PRIORITY_BELOW_NORMAL);
    const plan = JSON.parse(say(fileURLToPath(new URL('../scripts/start-desktop.mjs', import.meta.url)), '--plan-only')) as { priority?: number };
    expect(plan.priority).toBe(PRIORITY_NORMAL);
  } finally {
    setPriority(own);
  }
});

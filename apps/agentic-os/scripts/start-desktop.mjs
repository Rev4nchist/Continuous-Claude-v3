#!/usr/bin/env node
/**
 * start-desktop.mjs: the one start command of the desktop Agentic OS (card agentic-os-run-desktop). Plain Node, no dependency.
 *
 *   node scripts/start-desktop.mjs [--plan-only]
 *
 * What it does, in order:
 *   1 asks 127.0.0.1:3010 whether anything answers. If yes it exits 0: the app is already up (no second server).
 *   2 builds (`npm run build`) when .next is missing or older than the newest source file.
 *   3 runs `next start -H 127.0.0.1 --port 3010` and stays in the foreground until the server ends, so a logon task shows Running
 *     and can restart it. A failed build with an old build in place starts the old build.
 * It reads the app folder from its own location, so it runs the same from the primary checkout or a worktree. It installs nothing:
 * without node_modules it stops with exit 3 and says to run `npm ci` in the app folder. Output goes to ~/.claude/logs/agentic-os-desktop.log.
 * --plan-only prints the plan as one JSON line and exits 0. It builds nothing and starts nothing.
 * It first lifts itself to the normal priority, and the build and the server inherit that (card app-home-page, package B).
 *
 * Exit codes: 0 already running (or plan-only), 2 the build failed with no build in place, 3 node_modules missing,
 * 4 the old build could not be moved aside or put back (the line names the folder), else the server's own code.
 * The decisions are pure functions in scripts/lib/desktop-start-plan.mjs (rows: e2e/desktop-start.spec.ts).
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { constants, getPriority, homedir, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterBuild, backupPath, buildKeepingOld, openServerLog, planStart } from './lib/desktop-start-plan.mjs';

const HOST = '127.0.0.1';
const PORT = 3010;
const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG_DIR = join(homedir(), '.claude', 'logs');
const LOG = join(LOG_DIR, 'agentic-os-desktop.log');
const SOURCES = ['src', 'public', 'package.json', 'package-lock.json', 'next.config.ts', 'postcss.config.mjs', 'tsconfig.json'];

function log(line) {
  mkdirSync(LOG_DIR, { recursive: true });
  appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
}

/** Windows starts a scheduled task below the normal priority. On a full computer the app then gets almost no time: no answer in 28 s, at the normal one 3.5 s. */
function toNormalPriority() {
  try {
    if (getPriority() > constants.priority.PRIORITY_NORMAL) setPriority(constants.priority.PRIORITY_NORMAL);
  } catch (error) {
    log(`the priority stays as it is: ${error.code}`);
  }
}

/** Any HTTP answer counts: the app answers 404 on an unknown path without a database read. */
function portAnswers() {
  return new Promise((resolve) => {
    const req = request({ host: HOST, port: PORT, path: '/__aos_probe', method: 'GET', timeout: 2000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const name of readdirSync(path)) newest = Math.max(newest, newestMtime(join(path, name)));
  return newest;
}

function facts() {
  const buildId = join(APP, '.next', 'BUILD_ID');
  return {
    buildMtimeMs: existsSync(buildId) ? statSync(buildId).mtimeMs : null,
    newestSourceMtimeMs: Math.max(...SOURCES.map((name) => newestMtime(join(APP, name)))),
  };
}

function startServer() {
  const out = openServerLog(LOG_DIR, LOG);
  const next = join(APP, 'node_modules', 'next', 'dist', 'bin', 'next');
  log(`starting: next start on ${HOST}:${PORT}`);
  const child = spawn(process.execPath, [next, 'start', '-H', HOST, '--port', String(PORT)], { cwd: APP, stdio: ['ignore', out, out], windowsHide: true });
  child.on('exit', (code) => { log(`server ended, exit ${code}`); process.exit(code ?? 1); });
}

toNormalPriority();
const planOnly = process.argv.includes('--plan-only');
const answers = await portAnswers();
const plan = planStart({ portAnswers: answers, ...facts() });
if (planOnly) {
  console.log(JSON.stringify({ ...plan, portAnswers: answers, app: APP, priority: getPriority() }));
  process.exit(0);
}
if (plan.action === 'already-running') {
  log(`already running: ${HOST}:${PORT} answers, nothing started`);
  console.log(`already running on ${HOST}:${PORT}`);
  process.exit(0);
}
if (!existsSync(join(APP, 'node_modules', 'next'))) {
  log('node_modules missing: run npm ci in the app folder');
  console.error(`node_modules is missing in ${APP}: run npm ci there, then start again.`);
  process.exit(3);
}
if (plan.action === 'build-then-start') {
  log('build: sources are newer than the build, or there is no build');
  // The old .next is moved aside for the build and put back if the build fails (next build clears .next before it compiles).
  const result = buildKeepingOld({
    appDir: APP,
    runBuild: () => {
      const build = spawnSync('cmd', ['/c', 'npm', 'run', 'build'], { cwd: APP, windowsHide: true, encoding: 'utf8', timeout: 20 * 60_000 });
      log(`build exit ${build.status}\n${(build.stdout ?? '').slice(-2000)}${(build.stderr ?? '').slice(-2000)}`);
      return build.status === 0;
    },
  });
  if (result.restoreError) {
    log(`build folder step failed: ${result.restoreError}. The old build may be in ${backupPath(APP)}.`);
    console.error(`The build folder could not be moved or restored: ${result.restoreError}. The old build may be in ${backupPath(APP)}. See ${LOG}`);
    process.exit(4);
  }
  if (result.restored) log('build failed: the old build is back in .next');
  const after = afterBuild({ buildOk: result.ok, buildExists: existsSync(join(APP, '.next', 'BUILD_ID')) });
  if (after.action === 'fail') {
    console.error('The build failed and no build is in place. See ' + LOG);
    process.exit(after.exitCode);
  }
  if (after.action === 'start-old-build') log('build failed: starting the old build');
}
startServer();

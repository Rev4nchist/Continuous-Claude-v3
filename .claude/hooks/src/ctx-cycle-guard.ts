#!/usr/bin/env node
/**
 * ctx-cycle-guard: card ctx-auto-cycle (plan v2, 3.7). The one source of the lock checks before the ctx-cycle mod asks or compacts.
 *
 *   node dist/ctx-cycle-guard.mjs --session <id> --cwd <dir> [--home <dir>]   prints one JSON line {deferred, reasons[]}
 *
 * It is a CLI, not a registered hook. It fails closed: an unreadable run lock, land lock, publish lock or offers file, an unknown
 * lane board and any thrown error all give deferred true. (handoff-ask-run.ts realDeps().deferred fails open and is not used here.)
 * There is no background-agent scan: the mod already requires session status idle, which covers background agents.
 * The caller treats a reject, a non-zero exit, a timeout and unparsable output as deferred too.
 */
import * as fs from 'node:fs';
import { execFile } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { landLockLive, pendingTapFor, runLockStateFor, startWithoutEnd } from './shared/precompact-signals.js';

export interface GuardDeps {
  runLockState: (sid8: string, now: number) => 'safe' | 'unsafe' | 'unreadable';
  landLock: (now: number) => 'none' | 'live' | 'error';
  publishLock: (sid8: string, now: number) => 'none' | 'live' | 'error';
  offers: (cwd: string, now: number) => 'none' | 'pending' | 'error';
  startWithoutEnd: (sessionId: string) => boolean | null | Promise<boolean | null>;
}

export interface GuardResult { deferred: boolean; reasons: string[] }

/** Every check runs; every reason is reported. A thrown dependency gives only the guard-error reason. */
export async function evaluateGuard(deps: GuardDeps, args: { sessionId: string; cwd?: string }, now: number): Promise<GuardResult> {
  try {
    const sid8 = args.sessionId.slice(0, 8);
    const reasons: string[] = [];
    const run = deps.runLockState(sid8, now);
    if (run === 'unsafe') reasons.push('run-lock live');
    else if (run === 'unreadable') reasons.push('run-lock unreadable');
    const land = deps.landLock(now);
    if (land === 'live') reasons.push('land-lock live');
    else if (land === 'error') reasons.push('land-lock unreadable');
    const pub = deps.publishLock(sid8, now);
    if (pub === 'live') reasons.push('publish-lock live');
    else if (pub === 'error') reasons.push('publish-lock unreadable');
    const offers = deps.offers(args.cwd ?? '', now);
    if (offers === 'pending') reasons.push('ship-ask offer pending');
    else if (offers === 'error') reasons.push('offers unreadable');
    const start = await deps.startWithoutEnd(args.sessionId);
    if (start === true) reasons.push('start word without an end');
    else if (start === null) reasons.push('lane board unreadable');
    return { deferred: reasons.length > 0, reasons };
  } catch {
    return { deferred: true, reasons: ['guard-error'] };
  }
}

const PUBLISH_LOCK_MAX_AGE_MS = 20 * 60 * 1000;
const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

export function realGuardDeps(home: string, env: NodeJS.ProcessEnv = process.env): GuardDeps {
  const state = (...p: string[]): string => path.join(home, '.claude', 'state', ...p);
  const laneCli = path.join(home, '.claude', 'scripts', 'lane.mjs');
  return {
    runLockState: (sid8, now) => runLockStateFor(env.RUN_LOCK_DIR || state('run-locks'), sid8, now),
    landLock: (now) => {
      try { return landLockLive(fs.statSync(env.CCV3_LAND_LOCK || state('land.lock')).mtimeMs, now) ? 'live' : 'none'; } catch (e) { return isMissing(e) ? 'none' : 'error'; }
    },
    publishLock: (sid8, now) => {
      let text: string;
      try { text = fs.readFileSync(env.WRAP_ALL_PUBLISH_LOCK || state('lane-dash', 'publish.lock'), 'utf8'); } catch (e) { return isMissing(e) ? 'none' : 'error'; }
      try {
        const rec = JSON.parse(text) as { session?: unknown; at?: unknown };
        if (typeof rec.session !== 'string' || !rec.session.startsWith(sid8)) return 'none';
        const at = typeof rec.at === 'number' ? rec.at : typeof rec.at === 'string' ? Date.parse(rec.at) : NaN;
        if (!Number.isFinite(at)) return 'error';
        return now - at < PUBLISH_LOCK_MAX_AGE_MS ? 'live' : 'none';
      } catch { return 'error'; }
    },
    offers: (cwd, now) => {
      let text: string;
      try { text = fs.readFileSync(env.CCV3_DECISIONS_FILE || state('ccv3-mods', 'decisions.json'), 'utf8'); } catch (e) { return isMissing(e) ? 'none' : 'error'; }
      try {
        const offers = (JSON.parse(text) as { offers?: Record<string, unknown> }).offers ?? {};
        return cwd !== '' && pendingTapFor(Object.values(offers), cwd, now) ? 'pending' : 'none';
      } catch { return 'error'; }
    },
    startWithoutEnd: (sessionId) => new Promise((resolve, reject) => {
      execFile('node', [laneCli, 'board', '--json'], { timeout: 4000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, CLAUDE_CODE_SESSION_ID: sessionId } }, (err, stdout) => {
        if (err) { reject(err); return; }
        try { resolve(startWithoutEnd(JSON.parse(stdout), sessionId)); } catch (e) { reject(e); }
      });
    }),
  };
}

function argOf(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<GuardResult> {
  const sessionId = argOf(argv, '--session') ?? '';
  if (sessionId === '') return { deferred: true, reasons: ['no session id'] };
  const home = argOf(argv, '--home') || env.HOME || env.USERPROFILE || os.homedir();
  return evaluateGuard(realGuardDeps(home, env), { sessionId, cwd: argOf(argv, '--cwd') }, Date.now());
}

const isMain = ((): boolean => {
  try { return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href; } catch { return false; }
})();
if (isMain) {
  main(process.argv.slice(2)).then((r) => { process.stdout.write(`${JSON.stringify(r)}\n`); }, () => { process.stdout.write('{"deferred":true,"reasons":["guard-error"]}\n'); });
}

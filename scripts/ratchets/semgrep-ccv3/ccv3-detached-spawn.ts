// Fixtures for ccv3-detached-spawn.yml. Wrong on purpose; the ratchet scan excludes this folder.
import { spawn } from 'node:child_process';
import { spawnDetachedHidden } from './lib/spawn-hidden.js';

export function bad(cmd: string, args: string[]) {
  // ruleid: ccv3-detached-spawn
  spawn(cmd, args, { detached: true, stdio: 'ignore' });
}

// The shapes a plain spawn match missed (critic and security review of 165d06c0): an injected spawner, a member call, fork, a computed value.
export function viaInjected(spawnFn: typeof spawn, cmd: string, args: string[]) {
  // ruleid: ccv3-detached-spawn
  spawnFn(cmd, args, { detached: true, stdio: 'ignore' });
}

export function viaMember(cp: any, cmd: string) {
  // ruleid: ccv3-detached-spawn
  cp.fork(cmd, { detached: !process.env.CI });
}

// Card semgrep-ccv3-followups, gap 1 (counsel on llm-rules-to-semgrep): an options object built before the call, and a call with a fourth argument (execFile's callback).
export function viaPrebuiltConst(cmd: string, args: string[]) {
  const opts = { detached: true, stdio: 'ignore' as const };
  // ruleid: ccv3-detached-spawn
  spawn(cmd, args, opts);
}

export function viaPrebuiltLet(spawnFn: typeof spawn, cmd: string, args: string[]) {
  let options: any;
  options = { stdio: 'ignore', detached: !process.env.CI };
  // ruleid: ccv3-detached-spawn
  spawnFn(cmd, args, options);
}

export function viaFourArgs(cp: any, cmd: string, args: string[], done: () => void) {
  // ruleid: ccv3-detached-spawn
  cp.execFile(cmd, args, { detached: true }, done);
}

export function viaHiddenLookalike(cmd: string, args: string[]) {
  const hiddenSpawn = spawn;
  // ruleid: ccv3-detached-spawn
  hiddenSpawn(cmd, args, { detached: true });
}

export function goodPrebuilt(cmd: string, args: string[]) {
  const opts = { stdio: 'ignore' as const };
  // ok: ccv3-detached-spawn
  spawn(cmd, args, opts);
  const off = { detached: false };
  // ok: ccv3-detached-spawn
  spawn(cmd, args, off);
}

export function good(cmd: string, args: string[]) {
  // ok: ccv3-detached-spawn
  spawn(cmd, args, { stdio: 'ignore' });
  // ok: ccv3-detached-spawn
  spawn(cmd, args, { detached: false, stdio: 'ignore' });
  // ok: ccv3-detached-spawn
  spawnDetachedHidden(cmd, args, { stdio: 'ignore' });
}

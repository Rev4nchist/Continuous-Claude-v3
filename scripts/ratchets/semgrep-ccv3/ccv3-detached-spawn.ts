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

export function good(cmd: string, args: string[]) {
  // ok: ccv3-detached-spawn
  spawn(cmd, args, { stdio: 'ignore' });
  // ok: ccv3-detached-spawn
  spawn(cmd, args, { detached: false, stdio: 'ignore' });
  // ok: ccv3-detached-spawn
  spawnDetachedHidden(cmd, args, { stdio: 'ignore' });
}

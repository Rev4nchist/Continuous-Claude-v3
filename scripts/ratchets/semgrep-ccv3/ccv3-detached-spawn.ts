// Fixtures for ccv3-detached-spawn.yml. Wrong on purpose; the ratchet scan excludes this folder.
import { spawn } from 'node:child_process';
import { spawnDetachedHidden } from './lib/spawn-hidden.js';

export function bad(cmd: string, args: string[]) {
  // ruleid: ccv3-detached-spawn
  spawn(cmd, args, { detached: true, stdio: 'ignore' });
}

export function good(cmd: string, args: string[]) {
  // ok: ccv3-detached-spawn
  spawn(cmd, args, { stdio: 'ignore' });
  // ok: ccv3-detached-spawn
  spawnDetachedHidden(cmd, args, { stdio: 'ignore' });
}

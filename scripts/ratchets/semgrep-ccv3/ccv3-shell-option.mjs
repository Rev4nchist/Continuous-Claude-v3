// Fixtures for ccv3-shell-option.yml. Wrong on purpose; the ratchet scan excludes this folder.
import { spawn, spawnSync } from 'node:child_process';

export function bad(cmd, args, useShell) {
  // ruleid: ccv3-shell-option
  spawnSync(cmd, args, { shell: true });
  // ruleid: ccv3-shell-option
  spawn(cmd, args, { cwd: '.', shell: useShell });
}

// The shapes a call-only match missed (critic and security review of 165d06c0).
export function viaWrapper(realSpawn, cmd, args) {
  // ruleid: ccv3-shell-option
  realSpawn(cmd, args, { shell: true });
}

export function viaOptionsObject(cmd, args, choice) {
  // ruleid: ccv3-shell-option
  const opts = { cwd: '.', shell: choice };
  return spawnSync(cmd, args, opts);
}

export function viaMemberExec(cp, cmd) {
  // ruleid: ccv3-shell-option
  cp.execSync(cmd, { shell: process.env.SHELL });
}

export function good(cmd, args, win) {
  // ok: ccv3-shell-option
  spawnSync(cmd, args, { shell: false });
  // ok: ccv3-shell-option
  spawn(cmd, args, { shell: win ? 'cmd.exe' : undefined });
  // ok: ccv3-shell-option
  spawn(cmd, args, { shell: win ? 'cmd.exe' : false });
}

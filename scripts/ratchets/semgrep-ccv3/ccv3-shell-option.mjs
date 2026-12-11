// Fixtures for ccv3-shell-option.yml. Wrong on purpose; the ratchet scan excludes this folder.
import { spawn, spawnSync } from 'node:child_process';

export function bad(cmd, args, useShell) {
  // ruleid: ccv3-shell-option
  spawnSync(cmd, args, { shell: true });
  // ruleid: ccv3-shell-option
  spawn(cmd, args, { cwd: '.', shell: useShell });
}

export function good(cmd, args, win) {
  // ok: ccv3-shell-option
  spawnSync(cmd, args, { shell: false });
  // ok: ccv3-shell-option
  spawn(cmd, args, { shell: win ? 'cmd.exe' : undefined });
}

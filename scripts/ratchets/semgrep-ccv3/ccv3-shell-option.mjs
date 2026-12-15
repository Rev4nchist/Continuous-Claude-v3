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
  // ruleid: ccv3-shell-option-const
  const opts = { cwd: '.', shell: choice };
  // ruleid: ccv3-shell-option
  return spawnSync(cmd, args, opts);
}

export function viaMemberExec(cp, cmd) {
  // ruleid: ccv3-shell-option
  cp.execSync(cmd, { shell: process.env.SHELL });
}

// Card semgrep-ccv3-followups, gap 2 (counsel on llm-rules-to-semgrep): let, var, reassignment and any variable name. The rule follows the object to the call.
export function viaLet(cmd, args, choice) {
  let settings = { cwd: '.', shell: choice };
  // ruleid: ccv3-shell-option
  return spawnSync(cmd, args, settings);
}

export function viaReassigned(cp, cmd, args, choice) {
  var o = {};
  o = { shell: choice };
  // ruleid: ccv3-shell-option
  return cp.execFileSync(cmd, args, o);
}

export function viaSecondArgument(execFile, cmd, choice) {
  const cfg = { shell: choice, timeout: 5 };
  // ruleid: ccv3-shell-option
  return execFile(cmd, cfg);
}

// Critic and aegis on bd58b541: the taint rule alone dropped this shape, which the first version flagged by the variable name.
export function viaWrapperAndName(runGit, args, choice) {
  // ruleid: ccv3-shell-option-const
  const execOpts = { shell: choice };
  return runGit(args, execOpts);
}

// An object with a shell key that never reaches a child process is not a finding (the hook files that made the first draft too wide).
export function notAChildProcess(render, choice) {
  const theme = { shell: choice };
  // ok: ccv3-shell-option
  return render(theme);
}

export function fixedViaVariable(cmd, args) {
  const opts = { shell: false };
  // ok: ccv3-shell-option
  return spawnSync(cmd, args, opts);
}

export function good(cmd, args, win) {
  // ok: ccv3-shell-option
  spawnSync(cmd, args, { shell: false });
  // ok: ccv3-shell-option
  spawn(cmd, args, { shell: win ? 'cmd.exe' : undefined });
  // ok: ccv3-shell-option
  spawn(cmd, args, { shell: win ? 'cmd.exe' : false });
}

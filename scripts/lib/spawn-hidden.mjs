/**
 * The .mjs twin of .claude/hooks/src/lib/spawn-hidden.ts, for scripts that run without the hooks build. Change both together.
 *
 * Starts a fire-and-forget background command without a console window popping up. On Windows `detached` makes the child
 * ignore `windowsHide`, so every console program it starts gets a new visible window. So a detached Node relay starts the
 * real command hidden and NOT detached, and waits for it (a non-detached child ends with its parent: libuv job object).
 * A caller's 'error' listener sees only relay failures. When the real command cannot start, the relay writes the reason to
 * its stderr, appends it to RELAY_ERROR_LOG (override: CCV3_SPAWN_HIDDEN_LOG) and exits 127.
 * Other platforms: a plain detached spawn.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Where the relay records commands it could not start. */
export const RELAY_ERROR_LOG = path.join(tmpdir(), 'ccv3-spawn-hidden.log');

/** Exit code of the relay when the real command cannot start. */
export const RELAY_LAUNCH_FAILED = 127;

/** Relay body for `node -e`. argv after `--` is the real command and its args. */
export const RELAY_SCRIPT =
  "const{spawn}=require('child_process');" +
  'const[c,...a]=process.argv.slice(1);' +
  "const p=spawn(c,a,{stdio:'inherit',windowsHide:true});" +
  "p.on('error',(e)=>{" +
  "const m='['+new Date().toISOString()+'] spawn-hidden: cannot start '+c+': '+(e.code||'')+' '+e.message+'\\n';" +
  'try{process.stderr.write(m)}catch{}' +
  "try{require('fs').appendFileSync(process.env.CCV3_SPAWN_HIDDEN_LOG||" +
  "require('path').join(require('os').tmpdir(),'ccv3-spawn-hidden.log'),m)}catch{}" +
  `process.exit(${RELAY_LAUNCH_FAILED})});` +
  "p.on('exit',(code)=>process.exit(code??1));";

export function spawnDetachedHidden(cmd, args, options = {}, spawnFn = spawn, platform = process.platform) {
  const opts = { ...options, detached: true, windowsHide: true };
  if (platform !== 'win32') return spawnFn(cmd, [...args], opts);
  return spawnFn(process.execPath, ['-e', RELAY_SCRIPT, '--', cmd, ...args], opts);
}

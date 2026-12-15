// Test preload for guard-deadline.test.ts, loaded only with `node --import <this file>`.
// It plants lateness and slowness from OUTSIDE the built hook. No hook source reads any of these values.
//   GUARD_TEST_UPTIME_S   seconds added to process.uptime(): the hook looks late. It can only add time.
//   GUARD_TEST_SPIN_MARK  every regex run on a text holding this mark busy-loops for GUARD_TEST_SPIN_MS (synchronous work).
//   GUARD_TEST_STALL_OPEN after a file whose path holds this mark is opened with 'wx', busy-loop for GUARD_TEST_SPIN_MS.
//   GUARD_TEST_GIT_MS     every git spawnSync takes this long, and honours its own `timeout` option.
//   GUARD_TEST_GIT_LOG    a file that gets one line per git call.
import { appendFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const env = process.env;

const realUptime = process.uptime.bind(process);
const added = Number(env.GUARD_TEST_UPTIME_S ?? 0);
process.uptime = () => realUptime() + added;

const mark = env.GUARD_TEST_SPIN_MARK;
if (mark) {
  const realExec = RegExp.prototype.exec;
  RegExp.prototype.exec = function exec(text) {
    if (typeof text === 'string' && text.includes(mark)) {
      const end = Date.now() + Number(env.GUARD_TEST_SPIN_MS ?? 20000);
      while (Date.now() < end) { /* synchronous work that no timer can interrupt */ }
    }
    return realExec.call(this, text);
  };
}

const stall = env.GUARD_TEST_STALL_OPEN;
if (stall) {
  const fsModule = createRequire(import.meta.url)('node:fs');
  const realOpenSync = fsModule.openSync;
  fsModule.openSync = function openSync(path, flags, mode) {
    const fd = realOpenSync.call(this, path, flags, mode);
    if (flags === 'wx' && String(path).includes(stall)) {
      const end = Date.now() + Number(env.GUARD_TEST_SPIN_MS ?? 20000);
      while (Date.now() < end) { /* the hook holds a marker and has printed nothing */ }
    }
    return fd;
  };
  syncBuiltinESMExports();
}

const gitMs = Number(env.GUARD_TEST_GIT_MS ?? 0);
if (gitMs) {
  const childProcess = createRequire(import.meta.url)('node:child_process');
  const realSpawnSync = childProcess.spawnSync;
  childProcess.spawnSync = function spawnSync(file, args, options) {
    if (!/(^|[\\/])git(\.exe)?$/i.test(String(file))) return realSpawnSync.call(this, file, args, options);
    if (env.GUARD_TEST_GIT_LOG) appendFileSync(env.GUARD_TEST_GIT_LOG, 'git\n');
    const limit = options?.timeout;
    const cut = typeof limit === 'number' && limit > 0 && limit < gitMs;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, cut ? limit : gitMs);
    if (cut) return { status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    return realSpawnSync.call(this, file, args, options);
  };
  syncBuiltinESMExports();
}

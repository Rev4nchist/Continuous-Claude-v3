// Tests for scripts/lib/spawn-hidden.mjs: the .mjs twin of .claude/hooks/src/lib/spawn-hidden.ts (card re-gate-shadow-run, plan section 1).
// Run: node --test scripts/lib/spawn-hidden.test.mjs
// The module is loaded inside each case, so a missing file or export fails that case and not the whole file.
import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

const made = [];
const tmp = (label) => { const d = mkdtempSync(path.join(os.tmpdir(), `spawn-hidden-${label}-`)); made.push(d); return d; };
after(() => { for (const d of made) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* a child may still hold its log */ } } });

async function load() {
  try { return await import('./spawn-hidden.mjs'); } catch (err) { return assert.fail(`scripts/lib/spawn-hidden.mjs cannot be loaded: ${err.code ?? err.message}`); }
}

const recorder = () => {
  const calls = [];
  return { calls, spawnFn: (cmd, args, options) => { calls.push({ cmd, args, options }); return { pid: 1 }; } };
};
const exitOf = (child) => new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', (code) => resolve(code)); });

test('FX-H1: on win32 the command goes through a node relay that is detached and hidden, whatever the caller asks for', async () => {
  const { spawnDetachedHidden, RELAY_SCRIPT } = await load();
  const { calls, spawnFn } = recorder();
  spawnDetachedHidden('tool.exe', ['a b', '--x'], { cwd: 'C:\\somewhere', detached: false, windowsHide: false }, spawnFn, 'win32');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.deepEqual(calls[0].args, ['-e', RELAY_SCRIPT, '--', 'tool.exe', 'a b', '--x']);
  assert.deepEqual(calls[0].options, { cwd: 'C:\\somewhere', detached: true, windowsHide: true });
});

test('FX-H2: on another platform the command is started itself, detached, with no relay', async () => {
  const { spawnDetachedHidden } = await load();
  const { calls, spawnFn } = recorder();
  spawnDetachedHidden('tool', ['a'], { cwd: '/x' }, spawnFn, 'linux');
  assert.equal(calls[0].cmd, 'tool');
  assert.deepEqual(calls[0].args, ['a']);
  assert.equal(calls[0].options.detached, true);
});

test('FX-H3: the relay starts the real command hidden and NOT detached, so its children share one hidden console', async () => {
  const { RELAY_SCRIPT } = await load();
  const seen = [];
  const fakeRequire = () => ({ spawn: (cmd, args, options) => { seen.push({ cmd, args, options }); return { on: () => {} }; } });
  new Function('require', 'process', RELAY_SCRIPT)(fakeRequire, { argv: ['node', 'tool', 'a'], env: {}, exit: () => {} });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].cmd, 'tool');
  assert.deepEqual(seen[0].args, ['a']);
  assert.equal(seen[0].options.windowsHide, true);
  assert.notEqual(seen[0].options.detached, true);
});

test('FX-H4: through the relay the arguments arrive intact, the output reaches the given file and the exit code passes through', async () => {
  const { spawnDetachedHidden } = await load();
  const dir = tmp('run');
  const log = path.join(dir, 'out.log');
  const fd = openSync(log, 'a');
  const child = spawnDetachedHidden(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1))); process.exitCode = 7;', '--', 'two words', 'x..y'], { cwd: dir, stdio: ['ignore', fd, fd] }, undefined, 'win32');
  const code = await exitOf(child);
  closeSync(fd);
  assert.equal(code, 7);
  assert.equal(readFileSync(log, 'utf8'), JSON.stringify(['two words', 'x..y']));
});

test('FX-H5: a command that cannot start ends the relay with 127 and leaves one line in CCV3_SPAWN_HIDDEN_LOG', async () => {
  const { spawnDetachedHidden, RELAY_LAUNCH_FAILED } = await load();
  const dir = tmp('fail');
  const log = path.join(dir, 'relay.log');
  const missing = path.join(dir, 'no-such-command.exe');
  const child = spawnDetachedHidden(missing, [], { stdio: 'ignore', env: { ...process.env, CCV3_SPAWN_HIDDEN_LOG: log } }, undefined, 'win32');
  const code = await exitOf(child);
  assert.equal(RELAY_LAUNCH_FAILED, 127);
  assert.equal(code, 127);
  const text = readFileSync(log, 'utf8');
  assert.match(text, /spawn-hidden: cannot start/);
  assert.ok(text.includes('no-such-command'), text);
});

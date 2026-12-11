// Card node-gate-tap-fail (Dave tap 12-08 18:1x, found by Memory read on the prepr-rerun-alone CLI minor).
// node v22.13.1 exits 0 when only a describe() body or an after() hook throws: the TAP output holds a top-level "not ok" line and "# fail 0".
// runGate passed a node --test gate on the exit code alone, so a test file that fails every time passed pre-pr.
//
// Failure list, one row each:
//   N1 a describe() body that throws passes the gate (exit 0, a top-level "not ok").
//   N2 an after() hook that throws passes the gate.
//   N3 a "# fail N" count above 0 with exit 0 and no "not ok" line passes the gate.
//   N4 the fix fails a plain passing file, a SKIP or a TODO line (a failing TODO test), or a "not ok" text inside an error block.
//   N5 the fix reads a gate that is not node --test (a vitest or other node script prints "not ok" text and passes).
//   N6 the FAIL goes to the rerun-alone path as a plain exit failure and is "rerun": it must stay FAIL, with no rerun.
//   N7 a plain failing leaf test (exit 1) keeps its old detail text, so the rerun-alone path is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as PRE from './pre-pr.mjs';
import { rerunAlone } from './lib/rerun-alone.mjs';

const git = () => ({ status: 0, stdout: '', stderr: '' });
const dirs = [];
function makeDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepr-tap-'));
  dirs.push(dir);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
process.on('exit', () => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

// Under node --test this process holds NODE_TEST_CONTEXT, and a child that inherits it prints the parent's wire format, not TAP.
// A real pre-pr run has no such variable, so it is taken away for the spawn only.
function realChild(spec) {
  const held = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return PRE.defaultExecAsync(spec); } finally { if (held !== undefined) process.env.NODE_TEST_CONTEXT = held; }
}
const gateOf = (...args) => ({ id: 'g', cmd: 'node', args, cwd: '.', timeoutMs: 60_000 });
const run = (dir, gate, exec = realChild) => PRE.runGate(gate, { root: dir, exec, git });
const stub = (stdout, status = 0) => () => ({ status, stdout, stderr: '' });

const DESCRIBE_THROW = "import { describe } from 'node:test';\ndescribe('suite', () => { throw new Error('boom'); });\n";
const AFTER_THROW = "import { describe, it, after } from 'node:test';\ndescribe('suite', () => { it('ok', () => {}); after(() => { throw new Error('hook'); }); });\n";
const PLAIN_PASS = "import { describe, it } from 'node:test';\ndescribe('suite', () => { it('ok', () => {}); });\n";
const SKIP_FILE = "import { it } from 'node:test';\nit('skipped', { skip: true }, () => {});\nit('ok', () => {});\n";
const TODO_FAIL = "import { it } from 'node:test';\nit('todo that fails', { todo: true }, () => { throw new Error('known'); });\nit('ok', () => {});\n";
const LEAF_FAIL = "import { it } from 'node:test';\nit('always fails', () => { throw new Error('real'); });\n";

test('N1: a describe() body that throws fails the gate', async () => {
  const dir = makeDir({ 'd.test.mjs': DESCRIBE_THROW });
  const r = await run(dir, gateOf('--test', 'd.test.mjs'));
  assert.equal(r.status, 'FAIL', r.detail);
  assert.match(r.detail, /TAP/);
});

test('N2: an after() hook that throws fails the gate', async () => {
  const dir = makeDir({ 'a.test.mjs': AFTER_THROW });
  const r = await run(dir, gateOf('--test', 'a.test.mjs'));
  assert.equal(r.status, 'FAIL', r.detail);
  assert.match(r.detail, /TAP/);
});

test('N3: a fail count above 0 with exit 0 and no "not ok" line fails the gate', async () => {
  const r = await run(os.tmpdir(), gateOf('--test', 'x.test.mjs'), stub('ok 1 - a\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n'));
  assert.equal(r.status, 'FAIL', r.detail);
  assert.match(r.detail, /TAP/);
});

test('N4: a plain pass, a SKIP, a failing TODO test and an error-block text keep the gate PASS', async () => {
  const dir = makeDir({ 'p.test.mjs': PLAIN_PASS, 's.test.mjs': SKIP_FILE, 't.test.mjs': TODO_FAIL });
  for (const f of ['p.test.mjs', 's.test.mjs', 't.test.mjs']) {
    const r = await run(dir, gateOf('--test', f));
    assert.equal(r.status, 'PASS', `${f}: ${r.detail}`);
  }
  // A "not ok" text inside a YAML error block (an indented line of a failure message) is no result line.
  const block = 'ok 1 - a\n  ---\n  error: |-\n    not ok 1 - fake\n  ...\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n';
  assert.equal((await run(os.tmpdir(), gateOf('--test', 'x.test.mjs'), stub(block))).status, 'PASS');
});

test('N5: a gate that is not node --test is not read as TAP', async () => {
  const r = await run(os.tmpdir(), gateOf('script.mjs'), stub('not ok 1 - fake\n# fail 3\n'));
  assert.equal(r.status, 'PASS', r.detail);
});

test('N6: the TAP FAIL gets no rerun alone', async () => {
  const dir = makeDir({ 'd.test.mjs': DESCRIBE_THROW });
  const gate = gateOf('--test', 'd.test.mjs');
  const first = await run(dir, gate);
  assert.equal(first.status, 'FAIL', first.detail);
  const calls = [];
  const out = await rerunAlone({ gate, first, root: dir, exec: (spec) => { calls.push(spec); return realChild(spec); } });
  assert.equal(out.status, 'FAIL');
  assert.equal(calls.length, 0, 'no alone run starts');
});

test('N6b: a failed leaf with exit 0 is no FLAKE: the rerun path never sees it', async () => {
  // A leaf test that passes alone, with a TAP output that says it failed and an exit 0. A detail that starts with "exit 0: " would let rerunAlone run it alone and pass it as FLAKE.
  const dir = makeDir({ 'leaf.test.mjs': "import { it } from 'node:test';\nit('leaf', () => {});\n" });
  const loc = path.join(dir, 'leaf.test.mjs').replace(/\\/g, '\\\\');
  const tap = `not ok 1 - leaf\n  ---\n  location: '${loc}:1:1'\n  ...\n# tests 1\n# pass 0\n# fail 1\n# cancelled 0\n`;
  const gate = gateOf('--test', 'leaf.test.mjs');
  const first = await run(dir, gate, stub(tap));
  assert.equal(first.status, 'FAIL', first.detail);
  const calls = [];
  const out = await rerunAlone({ gate, first, root: dir, exec: (spec) => { calls.push(spec); return realChild(spec); } });
  assert.equal(out.status, 'FAIL', out.detail);
  assert.equal(calls.length, 0, 'no alone run starts');
});

test('N8: an indented "not ok" line under a passing top-level line is no result of the file', async () => {
  const nested = 'ok 1 - parent\n    not ok 1 - nested\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n';
  assert.equal((await run(os.tmpdir(), gateOf('--test', 'x.test.mjs'), stub(nested))).status, 'PASS');
});

test('N7: a plain failing leaf test keeps the old exit detail', async () => {
  const dir = makeDir({ 'l.test.mjs': LEAF_FAIL });
  const r = await run(dir, gateOf('--test', 'l.test.mjs'));
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /^exit 1: /);
});

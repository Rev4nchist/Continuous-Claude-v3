// Tests for scripts/lib/run-temp.mjs (card temp-run-owned, PR A): one Temp folder per gate run, removed after the run.
// Every test works in a scratch base made with makeTempDir. No test reads or writes the real Temp or the real ~/.claude/state.
//
// How the helper can fail, one test each:
//   RT1  the owner record sits inside the root, lacks pid, start time or identity, or is left behind after a clean close  (R7)
//   RT2  a live child (live > 0) does not keep the root, or the record does not say why                                     (R4)
//   RT3  a process that still holds a folder of the root is not kept: the root is called gone, or the record is deleted     (R4, Windows)
//   RT4  the root became a link before close and the remove follows it into the target                                      (R5)
//   RT5  a signal exit removes the root, or does not mark the record                                                        (R8)
//   RT6  a nested run makes a second root, writes a second record, or its close removes the parent's root                   (R6)
//   RT7  an unwritable record folder fails the run, or leaves a half made root behind                                       (R12)
//   RT8  the env lacks one of TEMP, TMP, TMPDIR or the marker, or the root is not inside the base
//   RT9  removeTree follows a link inside the tree into its target
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { makeTempDir, registerTempCleanup, removeTree } from './temp-tracker.mjs';
import { openRunTemp } from './run-temp.mjs';

registerTempCleanup();

/** A scratch layout: <dir>/base is the fake Temp, <dir>/rec holds the owner records, <dir>/target is a folder a link points at. */
function scratch() {
  const dir = makeTempDir('run-temp-test-');
  const layout = { dir, base: join(dir, 'base'), rec: join(dir, 'rec'), target: join(dir, 'target') };
  for (const d of [layout.base, layout.rec, layout.target]) mkdirSync(d);
  return layout;
}
const open = (s, extra = {}) => openRunTemp({ label: 'test', base: s.base, recordsDir: s.rec, env: {}, ...extra });
const recordOf = (s, run) => JSON.parse(readFileSync(join(s.rec, `${basename(run.root)}.json`), 'utf8'));
const link = (target, path) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');

test('RT1: the owner record is outside the root, names pid, label, start time and identity, and is deleted on a clean close', () => {
  const s = scratch();
  const run = open(s);
  const rec = recordOf(s, run);
  assert.equal(rec.pid, process.pid);
  assert.equal(rec.label, 'test');
  assert.equal(rec.state, 'running');
  assert.ok(Number.isFinite(Date.parse(rec.startedAt)), 'startedAt is a date');
  assert.equal(rec.root, run.root);
  assert.equal(rec.realRoot, realpathSync(run.root));
  assert.ok(rec.dev !== undefined && rec.ino !== undefined, 'dev and ino are recorded');
  assert.deepEqual(readdirSync(run.root), [], 'nothing of the record is inside the root');
  writeFileSync(join(run.root, 'leak.txt'), 'x');
  run.close({ live: 0 });
  assert.equal(existsSync(run.root), false, 'the root is removed');
  assert.deepEqual(readdirSync(s.rec), [], 'the record is deleted too');
  assert.deepEqual(readdirSync(s.base), []);
});

test('RT2: a live child keeps the root and the record says kept: live; nothing in the root is touched', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(run.root, 'held.txt'), 'x');
  run.close({ live: 1 });
  assert.equal(readFileSync(join(run.root, 'held.txt'), 'utf8'), 'x');
  assert.equal(recordOf(s, run).state, 'kept: live');
});

test('RT3: a process that holds a folder of the root keeps it: the record says kept: busy', { skip: process.platform !== 'win32' && 'a process can hold a folder only on Windows (a Linux remove succeeds)' }, async () => {
  const s = scratch();
  const run = open(s);
  const held = join(run.root, 'held');
  mkdirSync(held);
  const holder = spawn(process.execPath, ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'], { cwd: held, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    run.close({ live: 0 });
    assert.equal(existsSync(held), true, 'the held folder is still there');
    assert.equal(recordOf(s, run).state, 'kept: busy');
  } finally {
    holder.kill();
    await new Promise((resolve) => holder.once('exit', resolve));
  }
});

test('RT4: a root that became a link before close loses the link only; the target keeps its files; the record says kept: identity', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(s.target, 'precious.txt'), 'keep me');
  rmSync(run.root, { recursive: true });
  link(s.target, run.root);
  run.close({ live: 0 });
  assert.equal(existsSync(run.root), false, 'the link is gone');
  assert.equal(readFileSync(join(s.target, 'precious.txt'), 'utf8'), 'keep me', 'the target keeps its files');
  assert.equal(recordOf(s, run).state, 'kept: identity');
});

test('RT5: a signal exit keeps the root and marks the record kept: signal; a second close changes nothing', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(run.root, 'half.txt'), 'x');
  run.close({ signal: true });
  assert.equal(existsSync(join(run.root, 'half.txt')), true);
  assert.equal(recordOf(s, run).state, 'kept: signal');
  run.close({ live: 0 });
  assert.equal(existsSync(run.root), true, 'a later clean close does not remove a kept root');
  assert.equal(recordOf(s, run).state, 'kept: signal');
});

test('RT6: a nested run reuses the parent root: one root, one record, and its close removes nothing', () => {
  const s = scratch();
  const parent = open(s);
  const child = openRunTemp({ label: 'nested', base: parent.root, recordsDir: s.rec, env: parent.env });
  assert.equal(child.reused, true);
  assert.equal(child.root, parent.root);
  assert.deepEqual(readdirSync(parent.root), [], 'no second root inside the first');
  assert.equal(readdirSync(s.rec).length, 1, 'one record');
  writeFileSync(join(parent.root, 'f.txt'), 'x');
  child.close({ live: 0 });
  assert.equal(existsSync(join(parent.root, 'f.txt')), true, 'the nested close removes nothing');
  assert.equal(readdirSync(s.rec).length, 1);
  parent.close({ live: 0 });
  assert.deepEqual(readdirSync(s.base), []);
  assert.deepEqual(readdirSync(s.rec), []);
});

test('RT7: a record folder that cannot be written gives no override and one note; no half made root is left', () => {
  const s = scratch();
  const notAFolder = join(s.dir, 'rec-is-a-file');
  writeFileSync(notAFolder, 'x');
  const run = open(s, { recordsDir: join(notAFolder, 'inside') });
  assert.deepEqual(run.env, {}, 'no override');
  assert.equal(run.root, null);
  assert.match(run.note, /\S/, 'one note says why');
  assert.doesNotMatch(run.note, /\n/);
  assert.deepEqual(readdirSync(s.base), [], 'the root made before the failure is removed');
  assert.doesNotThrow(() => run.close({ live: 0 }), 'close on a run with no root is a no-op');
});

test('RT8: the env sets TEMP, TMP, TMPDIR and the marker to a ccv3-run-<pid>- folder inside the base', () => {
  const s = scratch();
  const run = open(s);
  assert.equal(dirname(run.root), s.base);
  assert.ok(basename(run.root).startsWith(`ccv3-run-${process.pid}-`), basename(run.root));
  assert.ok(lstatSync(run.root).isDirectory());
  for (const key of ['TEMP', 'TMP', 'TMPDIR', 'CCV3_RUN_TEMP_ROOT']) assert.equal(run.env[key], run.root, key);
  run.close({ live: 0 });
});

test('RT9: removeTree unlinks a link inside the tree and never follows it into its target', () => {
  const s = scratch();
  const tree = join(s.dir, 'tree');
  mkdirSync(join(tree, 'sub'), { recursive: true });
  writeFileSync(join(s.target, 'precious.txt'), 'keep me');
  link(s.target, join(tree, 'sub', 'lnk'));
  removeTree(tree);
  assert.equal(existsSync(tree), false, 'the tree is gone');
  assert.equal(readFileSync(join(s.target, 'precious.txt'), 'utf8'), 'keep me');
});

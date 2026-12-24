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
//   RT10 a root that was renamed away and replaced by a new real folder is removed (the new folder must stay: kept: identity)
//   RT11 a marker that names a folder other than the current Temp makes a nested run reuse the wrong root
//   RT12 a child that timed out, died by a signal or failed to run does not keep the root (a grandchild may still write)
//   RT13 an exit, an error or a timeout of the run removes the root
//   RT14 Node's own recursive remove follows a link inside a tree (a Node upgrade that changes this must fail here, not in a user's folder)
//   RT15 a run under node --test with no records seam makes a folder or a record, or says nothing
//   RT16 the env does not name the real Temp, so a detached worker cannot go back to it
//   RT17 a replacement folder put at the root path after the identity check is renamed and then removed (TIGER 6)
//   RT18 a seam runs on a root in the real Temp
//   RT21 a folder that was not the root stays at a tombstone path although the root path is free, or a taken root path loses its folder
//   RT22 a nested run that must keep the root cannot say so, and the parent removes it (ELEPHANT 1)
//   RT23 the parent cannot read its root for a keep mark and removes it anyway
//   RT24 a test that nests a run under node --test marks the real root of the gate run, which then stays in Temp
//   RT25 a nested keep mark writes over a file at its name
//   RT26 a nested keep mark that fails to write is lost, and the parent removes the root
//   RT19 the rename to the tombstone replaces a file that already has that name (a Windows rename replaces a file)
//   RT20 a run that dies between the rename and the next record write leaves a record that does not name the tombstone
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { makeTempDir, registerTempCleanup, removeTree } from './temp-tracker.mjs';
import * as RUN_TEMP from './run-temp.mjs';

const { openRunTemp } = RUN_TEMP;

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
  const st = lstatSync(run.root, { bigint: true });
  assert.equal(rec.dev, String(st.dev), 'dev is recorded');
  assert.equal(rec.ino, String(st.ino), 'ino is recorded');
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

test('RT3: a process that holds a folder of the root keeps the root whole: the record says kept: busy and no sibling is deleted', { skip: process.platform !== 'win32' && 'a process can hold a folder only on Windows (a Linux remove succeeds)' }, async () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(run.root, 'a-evidence.txt'), 'x');
  mkdirSync(join(run.root, 'b-dir'));
  writeFileSync(join(run.root, 'b-dir', 'f.txt'), 'x');
  const held = join(run.root, 'held');
  mkdirSync(held);
  writeFileSync(join(run.root, 'z-after.txt'), 'x');
  const holder = spawn(process.execPath, ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'], { cwd: held, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    run.close({ live: 0 });
    assert.deepEqual(readdirSync(run.root).sort(), ['a-evidence.txt', 'b-dir', 'held', 'z-after.txt'], 'nothing of the root is deleted');
    assert.equal(existsSync(join(run.root, 'b-dir', 'f.txt')), true);
    assert.equal(recordOf(s, run).state, 'kept: busy');
    assert.equal(recordOf(s, run).tombstone, undefined, 'a failed rename names no tombstone');
    assert.equal(recordOf(s, run).tombstonePending, undefined);
    assert.deepEqual(readdirSync(s.base), [basename(run.root)], 'a failed rename leaves no empty tombstone folder');
  } finally {
    holder.kill();
    await new Promise((resolve) => holder.once('exit', resolve));
  }
});

test('RT4: a link planted at the root path is not unlinked: the target keeps its files and the record says kept: identity', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(s.target, 'precious.txt'), 'keep me');
  rmSync(run.root, { recursive: true });
  link(s.target, run.root);
  run.close({ live: 0 });
  assert.equal(lstatSync(run.root).isSymbolicLink(), true, 'the link is left as it is');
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

test('RT10: a root that was renamed away and replaced by a new folder at the same path is left alone: kept: identity', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(run.root, 'mine.txt'), 'x');
  const moved = `${run.root}.moved`;
  renameSync(run.root, moved);
  mkdirSync(run.root);
  writeFileSync(join(run.root, 'theirs.txt'), 'keep me');
  run.close({ live: 0 });
  assert.equal(readFileSync(join(run.root, 'theirs.txt'), 'utf8'), 'keep me', 'the new folder is untouched');
  assert.equal(existsSync(join(moved, 'mine.txt')), true, 'the old folder is untouched');
  assert.equal(recordOf(s, run).state, 'kept: identity');
});

test('RT11: a marker that names a folder other than the current Temp makes a new root, not a reuse', () => {
  const s = scratch();
  const other = join(s.dir, 'some-other-folder');
  mkdirSync(other);
  const run = open(s, { env: { CCV3_RUN_TEMP_ROOT: other } });
  assert.equal(run.reused, false);
  assert.equal(dirname(run.root), s.base);
  run.close({ live: 0 });
});

test('RT12: a child that timed out, died by a signal or failed to run keeps the root; a clean exit removes it', () => {
  const cases = [
    [{ error: { code: 'ETIMEDOUT' }, status: null }, 'kept: timeout'],
    [{ signal: 'SIGKILL', status: null }, 'kept: signal'],
    [{ error: { code: 'ENOENT' }, status: null }, 'kept: error'],
    [{ status: null }, 'kept: error'],
  ];
  for (const [result, state] of cases) {
    const s = scratch();
    const run = open(s);
    writeFileSync(join(run.root, 'f.txt'), 'x');
    assert.equal(RUN_TEMP.closeAfterChild(run, result), state);
    assert.equal(existsSync(join(run.root, 'f.txt')), true, `${state}: nothing is removed`);
    assert.equal(recordOf(s, run).state, state);
  }
  const s = scratch();
  const run = open(s);
  assert.equal(RUN_TEMP.closeAfterChild(run, { status: 1 }), 'removed', 'a failing test (exit 1) is a normal end');
  assert.deepEqual(readdirSync(s.base), []);
});

test('RT13: close with keep exit, error or timeout removes nothing and records that state', () => {
  for (const keep of ['exit', 'error', 'timeout']) {
    const s = scratch();
    const run = open(s);
    writeFileSync(join(run.root, 'f.txt'), 'x');
    run.close({ keep });
    assert.equal(existsSync(join(run.root, 'f.txt')), true, keep);
    assert.equal(recordOf(s, run).state, `kept: ${keep}`);
  }
});

test('RT14: rmSync recursive on a tree that holds a link removes the link and never the target (Node behaviour that the helper relies on)', () => {
  const s = scratch();
  const tree = join(s.dir, 'tree');
  mkdirSync(join(tree, 'sub'), { recursive: true });
  writeFileSync(join(s.target, 'precious.txt'), 'keep me');
  link(s.target, join(tree, 'sub', 'lnk'));
  rmSync(tree, { recursive: true, force: true });
  assert.equal(existsSync(tree), false);
  assert.equal(readFileSync(join(s.target, 'precious.txt'), 'utf8'), 'keep me');
});

test('RT15: under node --test with no records seam there is no folder, no record and one note that says why', () => {
  const s = scratch();
  const run = openRunTemp({ label: 'test', base: s.base, env: { NODE_TEST_CONTEXT: 'child-v8' } });
  assert.equal(run.root, null);
  assert.deepEqual(run.env, {});
  assert.match(run.note, /node --test/);
  assert.deepEqual(readdirSync(s.base), []);
});

test('RT16: the env names the real Temp, so a detached worker can go back to it', () => {
  const s = scratch();
  const run = open(s);
  assert.equal(run.env.CCV3_REAL_TEMP, s.base);
  run.close({ live: 0 });
});

test('RT17: a replacement that appears right after the identity check is never removed: it goes back to the root path (TIGER 6, aegis P2 2)', (t) => {
  const s = scratch();
  const events = [];
  const ino = (p) => String(lstatSync(p, { bigint: true }).ino);
  const saved = {};
  let run;
  run = open(s, {
    seams: {
      afterIdentity() {
        events.push('paused after the identity check');
        saved.owned = ino(run.root);
        renameSync(run.root, `${run.root}.moved`);
        mkdirSync(run.root);
        writeFileSync(join(run.root, 'replacement.txt'), 'REPLACEMENT');
        saved.replacement = ino(run.root);
        events.push('owned folder moved aside, a second folder put at the old path');
      },
    },
  });
  writeFileSync(join(run.root, 'owned.txt'), 'OWNED');
  const state = run.close({ live: 0 });
  events.push(`close resumed, result: ${state}`);
  const rec = recordOf(s, run);
  const moved = `${run.root}.moved`;
  t.diagnostic(`TIGER6 events: ${events.join(' | ')}`);
  t.diagnostic(`TIGER6 identities (saved outside the folders): owned ino ${saved.owned}, replacement ino ${saved.replacement}; owned is now at ${basename(moved)} (ino ${ino(moved)}), replacement is now at ${basename(run.root)} (ino ${existsSync(run.root) ? ino(run.root) : 'none'})`);
  t.diagnostic(`TIGER6 sentinels: owned.txt=${existsSync(join(moved, 'owned.txt'))}, replacement.txt=${existsSync(join(run.root, 'replacement.txt'))}; record state=${rec.state}`);
  assert.notEqual(state, 'removed');
  assert.equal(state, 'kept: identity');
  assert.equal(rec.state, 'kept: identity');
  assert.equal(rec.tombstone, undefined, 'the folder is back, so no tombstone is named');
  assert.equal(rec.tombstonePending, undefined);
  assert.deepEqual(readdirSync(s.base).sort(), [basename(run.root), basename(moved)].sort(), 'no tombstone folder is left');
  assert.equal(ino(moved), saved.owned, 'the owned folder is where it was moved');
  assert.equal(readFileSync(join(moved, 'owned.txt'), 'utf8'), 'OWNED');
  assert.equal(ino(run.root), saved.replacement, 'the replacement folder is at the root path again');
  assert.equal(readFileSync(join(run.root, 'replacement.txt'), 'utf8'), 'REPLACEMENT');
});

test('RT17b: the control: with no replacement the owned folder and its record are removed', (t) => {
  const s = scratch();
  const run = open(s, { seams: { afterIdentity() {} } });
  writeFileSync(join(run.root, 'owned.txt'), 'OWNED');
  const state = run.close({ live: 0 });
  t.diagnostic(`TIGER6 control: result ${state}; root exists ${existsSync(run.root)}; records ${readdirSync(s.rec).length}; base entries ${readdirSync(s.base).length}`);
  assert.equal(state, 'removed');
  assert.deepEqual(readdirSync(s.base), []);
  assert.deepEqual(readdirSync(s.rec), []);
});

test('RT19: a file that already sits at a tombstone name survives the close (aegis P2 3)', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(run.root, 'owned.txt'), 'OWNED');
  const bystander = `${run.root}.rm-00000000`;
  writeFileSync(bystander, 'NOT MINE');
  // The tombstone now sits in its own new folder. This patch makes the case fail if the code goes back to a random name beside the root.
  const real = crypto.randomBytes;
  let state;
  crypto.randomBytes = (n) => Buffer.alloc(n);
  syncBuiltinESMExports();
  try {
    state = run.close({ live: 0 });
  } finally {
    crypto.randomBytes = real;
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(bystander) && readFileSync(bystander, 'utf8'), 'NOT MINE', 'the file is untouched');
  assert.equal(state, 'removed');
  assert.deepEqual(readdirSync(s.base), [basename(bystander)]);
});

test('RT20: the record names the tombstone before the rename, marked pending (seat ruling, for the reaper)', () => {
  const s = scratch();
  let seen = 0;
  const run = open(s, { seams: { beforeRename() { seen += 1; throw new Error('the run stops here'); } } });
  writeFileSync(join(run.root, 'owned.txt'), 'OWNED');
  try { run.close({ live: 0 }); } catch { /* the stop */ }
  assert.equal(seen, 1, 'the seam between the record write and the rename ran');
  const rec = recordOf(s, run);
  assert.equal(rec.tombstonePending, true);
  assert.equal(dirname(dirname(rec.tombstone)), s.base);
  assert.ok(basename(dirname(rec.tombstone)).startsWith(`${basename(run.root)}.rm-`), rec.tombstone);
  assert.equal(basename(rec.tombstone), 'root');
  assert.equal(readFileSync(join(run.root, 'owned.txt'), 'utf8'), 'OWNED', 'the root is still at its path');
  assert.equal(existsSync(rec.tombstone), false);
});

test('RT21: when the root path is taken again, the other folder stays at the tombstone and the record names it', () => {
  const s = scratch();
  let taken = 0;
  let run;
  run = open(s, {
    seams: {
      afterIdentity() {
        renameSync(run.root, `${run.root}.moved`);
        mkdirSync(run.root);
        writeFileSync(join(run.root, 'first.txt'), 'FIRST');
      },
      afterRename() {
        taken += 1;
        mkdirSync(run.root);
        writeFileSync(join(run.root, 'second.txt'), 'SECOND');
      },
    },
  });
  const state = run.close({ live: 0 });
  assert.equal(taken, 1, 'the seam after the rename ran');
  assert.equal(state, 'kept: identity');
  const rec = recordOf(s, run);
  assert.equal(readFileSync(join(run.root, 'second.txt'), 'utf8'), 'SECOND', 'the newest folder is untouched');
  assert.equal(readFileSync(join(rec.tombstone, 'first.txt'), 'utf8'), 'FIRST', 'the record names the folder that was moved');
});

test('RT22: a nested run that must keep the root leaves a mark, and the parent keeps it as kept: nested (ELEPHANT 1)', () => {
  for (const opts of [{ keep: 'timeout' }, { keep: 'exit' }, { signal: true }, { live: 1 }]) {
    const s = scratch();
    const parent = open(s);
    writeFileSync(join(parent.root, 'evidence.txt'), 'x');
    const child = openRunTemp({ label: 'nested', base: parent.root, recordsDir: s.rec, env: parent.env });
    assert.equal(child.close(opts), 'reused');
    assert.equal(parent.close({ live: 0 }), 'kept: nested', JSON.stringify(opts));
    assert.equal(existsSync(join(parent.root, 'evidence.txt')), true, 'nothing is removed');
    assert.equal(recordOf(s, parent).state, 'kept: nested');
  }
});

test('RT23: a root that cannot be read for a keep mark is kept', () => {
  const s = scratch();
  const run = open(s);
  writeFileSync(join(run.root, 'evidence.txt'), 'x');
  const real = fs.readdirSync;
  let state;
  fs.readdirSync = (path, ...rest) => {
    if (path === run.root) throw Object.assign(new Error('not allowed'), { code: 'EPERM' });
    return real(path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    state = run.close({ live: 0 });
  } finally {
    fs.readdirSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(state, 'kept: nested');
  assert.equal(existsSync(join(run.root, 'evidence.txt')), true);
});

test('RT24: under node --test with no records seam a nested keep writes no mark', () => {
  const s = scratch();
  const parent = open(s);
  const child = openRunTemp({ label: 'nested', base: parent.root, env: { ...parent.env, NODE_TEST_CONTEXT: 'child-v8' } });
  child.close({ keep: 'timeout' });
  assert.deepEqual(readdirSync(parent.root), []);
  assert.equal(parent.close({ live: 0 }), 'removed');
});

test('RT25: a nested keep mark never writes over a file that is already at its name (review F3)', () => {
  const s = scratch();
  const parent = open(s);
  const mark = join(parent.root, `.ccv3-keep-${process.pid}`);
  writeFileSync(mark, 'PLANTED');
  openRunTemp({ label: 'nested', base: parent.root, recordsDir: s.rec, env: parent.env }).close({ keep: 'timeout' });
  assert.equal(readFileSync(mark, 'utf8'), 'PLANTED');
  assert.equal(parent.close({ live: 0 }), 'kept: nested', 'the root is kept all the same');
});

test('RT26: a nested keep mark that fails to write is written at a second name', () => {
  const s = scratch();
  const parent = open(s);
  const real = fs.writeFileSync;
  let failed = 0;
  fs.writeFileSync = (path, ...rest) => {
    if (String(path).endsWith(`.ccv3-keep-${process.pid}`)) {
      failed += 1;
      throw Object.assign(new Error('not allowed'), { code: 'EPERM' });
    }
    return real(path, ...rest);
  };
  syncBuiltinESMExports();
  try {
    openRunTemp({ label: 'nested', base: parent.root, recordsDir: s.rec, env: parent.env }).close({ keep: 'timeout' });
  } finally {
    fs.writeFileSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(failed, 1, 'the first name was tried one time');
  assert.equal(existsSync(join(parent.root, `.ccv3-keep-${process.pid}-2`)), true, 'the mark is at the second name');
  assert.equal(parent.close({ live: 0 }), 'kept: nested');
});

test('RT18: seams are for tests only: on the real Temp as base they are ignored (aegis P2 5)', () => {
  const s = scratch();
  let ran = false;
  const run = openRunTemp({ label: 'test', base: tmpdir(), recordsDir: s.rec, env: {}, seams: { afterIdentity() { ran = true; } } });
  try {
    assert.equal(run.close({ live: 0 }), 'removed');
    assert.equal(ran, false, 'a seam ran on a run root in the real Temp');
  } finally {
    removeTree(run.root); // a failed close must not leave a folder in the real Temp
  }
});

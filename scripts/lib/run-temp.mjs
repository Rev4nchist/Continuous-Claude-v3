// A Temp folder that one gate run owns (card temp-run-owned, PR A).
// A gate run points TEMP, TMP and TMPDIR of its children at one new folder, then removes the folder when the run ends.
// So a test that forgets to clean up leaves nothing in the system Temp. Only the folder this module made is ever removed.
//
//   const run = openRunTemp({ label: 'pre-pr' });          // before the first child
//   spawnSync(cmd, args, { env: { ...process.env, ...run.env } });  // children only: the caller's own process.env stays
//   closeAfterChild(run, result);                            // after the last child has ended (keeps the root when the child did not end cleanly)
//
// An owner record sits OUTSIDE the folder (default ~/.claude/state/temp-runs/<folder>.json, seam CCV3_TEMP_RUNS_DIR).
// It names the pid, the start time and the identity of the folder. A folder that is kept stays on disk with its record, for the Temp report.
// The state says why: kept: live (a child may still run), kept: timeout, kept: signal, kept: exit, kept: error (the run ended badly),
// kept: nested (a nested run needs the root, or the root cannot be read for its mark), kept: identity (the path is a link now, or another folder) and kept: busy (a process holds a part of it: the folder is renamed first,
// so a busy root loses nothing). A removed folder takes its record along.
// A record that cannot be written means no override at all: the run goes on in the system Temp, as before. The gate never fails for it.
// A process that runs under node --test (NODE_TEST_CONTEXT) and has no records seam makes no run folder: a test never writes the real state folder.
// Nested runs reuse the parent root: a nested close never removes anything. A nested close that would have kept the root writes a mark file
// (.ccv3-keep-<pid>) into it, and the parent keeps a root that holds a mark. A test with no records seam writes no mark into a gate run's root.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { removeTree } from './temp-tracker.mjs';

/** The env variable that tells a nested run which root its parent made. */
export const RUN_TEMP_MARKER = 'CCV3_RUN_TEMP_ROOT';
/** The env variable that holds the real Temp a run root was made in, so a detached child can go back to it. */
export const REAL_TEMP_VAR = 'CCV3_REAL_TEMP';

/** The name of the file that a nested run writes into the root when it must be kept. */
const KEEP_MARK = '.ccv3-keep-';

const recordsDirOf = (env) => env.CCV3_TEMP_RUNS_DIR || join(homedir(), '.claude', 'state', 'temp-runs');
const key = (p) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
const envOf = (root, real) => ({ TEMP: root, TMP: root, TMPDIR: root, [RUN_TEMP_MARKER]: root, ...(real ? { [REAL_TEMP_VAR]: real } : {}) });

function realKey(p) {
  try { return key(realpathSync(p)); } catch { return key(p); }
}

/** The parent's root when this process already runs inside one: the marker names a folder that exists and is this process's Temp (the base). */
function parentRoot(env, base) {
  const marked = env[RUN_TEMP_MARKER];
  if (!marked || !existsSync(marked)) return null;
  return key(marked) === key(base) || realKey(marked) === realKey(base) ? marked : null;
}

/** The identity of the new root, or a thrown error: it must be a real folder (not a link) that sits inside the base. */
function identityOf(root, base) {
  const st = lstatSync(root, { bigint: true });
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the new folder is not a plain folder');
  const real = realpathSync(root);
  const rel = relative(realpathSync(base), real);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('the new folder is not inside the base');
  return { realRoot: real, dev: String(st.dev), ino: String(st.ino) };
}

function writeRecord(ctx, state) {
  ctx.record.state = state;
  try { writeFileSync(ctx.file, JSON.stringify(ctx.record, null, 2)); } catch { /* a record that cannot be updated never changes the run */ }
  return state;
}

function dropRecord(ctx) {
  try { unlinkSync(ctx.file); } catch { /* already gone */ }
}

const sameIdentity = (st, record) => st.isDirectory() && String(st.dev) === record.dev && String(st.ino) === record.ino;

/** True when the renamed folder still has the dev and ino of the record (a plain folder, not a link). */
function tombstoneIsOurs(tomb, record) {
  try { return sameIdentity(lstatSync(tomb, { bigint: true }), record); } catch { return false; }
}

function linkOrFolderExists(path) {
  try { lstatSync(path); return true; } catch { return false; }
}

/** Remove the empty folder that holds a tombstone. rmdir only: a folder with content stays. */
function dropHolder(holder) {
  try { rmdirSync(holder); } catch { /* not empty, or already gone */ }
}

/**
 * Move the root to its tombstone. The record names it BEFORE the rename (tombstonePending until the rename returns), so a run that dies here
 * never leaves a folder that no record names; a reader checks that the path exists. A record that cannot be written does not stop the move.
 * Returns { holder, tomb }, or null when the folder cannot be moved: the record then names no tombstone and no empty folder stays.
 * Known limit: a kill between the making of the holder folder and the record write leaves one empty folder that no record names.
 */
function moveToTombstone(ctx) {
  let holder;
  try { holder = mkdtempSync(`${ctx.root}.rm-`); } catch { return null; }
  const tomb = join(holder, 'root');
  ctx.record.tombstone = tomb;
  ctx.record.tombstonePending = true;
  writeRecord(ctx, 'running');
  ctx.seams.beforeRename?.(ctx.root); // a test seam: the run stops between the record write and the rename
  try { renameSync(ctx.root, tomb); } catch {
    delete ctx.record.tombstone;
    delete ctx.record.tombstonePending;
    dropHolder(holder);
    return null;
  }
  delete ctx.record.tombstonePending;
  writeRecord(ctx, 'running');
  return { holder, tomb };
}

/** Put a folder that is not the root back at the root path, when nothing is there (lstat: a link counts). False when it stays at the tombstone.
 * Known limit: a file made at the root path between the check and the rename is replaced on Windows. */
function putBack(ctx, { holder, tomb }) {
  if (linkOrFolderExists(ctx.root)) return false;
  try { renameSync(tomb, ctx.root); } catch { return false; }
  dropHolder(holder);
  delete ctx.record.tombstone;
  return true;
}

/**
 * The clean close: remove the root, and its record with it.
 * A root that is a link now, or another folder than the one made, is never touched (kept: identity).
 * The root is moved into a new folder of its own beside it first (<root>.rm-XXXXXX/root): a Windows rename replaces a file, so the target never
 * exists before. A rename that fails means a process holds a part of the tree: kept: busy, and NOTHING is deleted. After the rename the tombstone's dev and ino are checked against the record: a folder that is not the one made
 * (a replacement that came after the first check) is kept: identity and nothing is removed: it goes back to the root path when that path is free,
 * else it stays at the tombstone and the record names it.
 * A tombstone that will not go away completely is kept: busy too, and the record names it.
 */
function finish(ctx) {
  let st;
  try { st = lstatSync(ctx.root, { bigint: true }); } catch (e) {
    if (e?.code !== 'ENOENT') return writeRecord(ctx, 'kept: identity');
    dropRecord(ctx); // nothing left to remove
    return 'gone';
  }
  if (st.isSymbolicLink() || !sameIdentity(st, ctx.record)) return writeRecord(ctx, 'kept: identity');
  ctx.seams.afterIdentity?.(ctx.root); // a test seam: the pause between the first identity check and the rename
  if (holdsKeepMark(ctx.root)) return writeRecord(ctx, 'kept: nested');
  const moved = moveToTombstone(ctx);
  if (!moved) return writeRecord(ctx, 'kept: busy');
  const { holder, tomb } = moved;
  ctx.seams.afterRename?.(ctx.root); // a test seam: the pause between the rename and the second identity check
  if (!tombstoneIsOurs(tomb, ctx.record)) {
    putBack(ctx, moved);
    return writeRecord(ctx, 'kept: identity');
  }
  removeTree(tomb);
  if (linkOrFolderExists(tomb)) return writeRecord(ctx, 'kept: busy');
  dropHolder(holder);
  dropRecord(ctx);
  return 'removed';
}

const KEEP_WHY = new Set(['signal', 'exit', 'error', 'timeout']);

/** Why a close must keep the root, or null for a clean close. */
function whyKeep({ live = 0, signal = false, keep = null } = {}) {
  if (signal) return 'signal';
  if (KEEP_WHY.has(keep)) return keep;
  return live > 0 ? 'live' : null;
}

/** The close of a reused root: it removes nothing. It marks the root when the parent must keep it. */
function closeReused(root, opts, mayMark) {
  const why = whyKeep(opts);
  if (why && mayMark) {
    writeKeepMark(join(root, `${KEEP_MARK}${process.pid}`), why);
  }
  return 'reused';
}

/**
 * 'wx': never write over a file or through a link that is already at this name. A name that is taken keeps the root all the same (EEXIST).
 * Another error gets one more try at a second name. Known limit: when both writes fail there is no mark, and the parent removes the root.
 */
function writeKeepMark(mark, why) {
  for (const name of [mark, `${mark}-2`]) {
    try { writeFileSync(name, why, { flag: 'wx' }); return; } catch (e) {
      if (e?.code === 'EEXIST') return; // a mark that cannot be written never changes the run
    }
  }
}

/** True when a nested run marked the root, or the root cannot be read: then it is kept. */
function holdsKeepMark(root) {
  try { return readdirSync(root).some((name) => name.startsWith(KEEP_MARK)); } catch { return true; }
}

/**
 * The close of a new root. The first call decides; a later call returns the same answer and does nothing.
 * keep ('signal', 'exit', 'error' or 'timeout') or live > 0 keeps the root and removes nothing; signal: true is keep: 'signal'.
 */
function closeRoot(ctx, opts) {
  if (ctx.state) return ctx.state;
  const why = whyKeep(opts);
  ctx.state = why ? writeRecord(ctx, `kept: ${why}`) : finish(ctx);
  return ctx.state;
}

/**
 * Close after a child process ended. A child that timed out, ended by a signal or failed to run may have left a grandchild that still writes to
 * the root: the root is kept (kept: timeout, kept: signal, kept: error) and nothing is removed. `r` is a spawnSync result or { error, signal, status }.
 */
export function closeAfterChild(run, r) {
  const keep = r?.error?.code === 'ETIMEDOUT' ? 'timeout' : r?.signal ? 'signal' : r?.error || r?.status === null || r?.status === undefined ? 'error' : null;
  return run.close(keep ? { keep } : { live: 0 });
}

function noOverride(note) {
  return { root: null, env: {}, reused: false, note, close: () => 'none' };
}

/** Make the root and its record. Throws when either cannot be made; a root that was made is removed with rmdir only (it is empty). */
function makeRoot({ label, base, dir, seams }) {
  const root = mkdtempSync(join(base, `ccv3-run-${process.pid}-`));
  try {
    const ident = identityOf(root, base);
    mkdirSync(dir, { recursive: true });
    const record = { pid: process.pid, label, startedAt: new Date().toISOString(), root, ...ident, state: 'running' };
    const file = join(dir, `${basename(root)}.json`);
    writeFileSync(file, JSON.stringify(record, null, 2), { flag: 'wx' }); // never overwrite a record
    return { root, file, record, state: null, seams: seams ?? {} };
  } catch (err) {
    try { rmdirSync(root); } catch { /* not empty, not ours, or already gone: leave it, never remove a tree here */ }
    throw err;
  }
}

/**
 * Open the run Temp. Returns { root, env, reused, note, close({ live, signal, keep }) }.
 *  - env: TEMP, TMP, TMPDIR, the marker and the real Temp, for CHILD processes only. It is {} (and root null) when no folder could be made: run as before.
 *  - reused: this process already runs inside a parent's root (the marker names the current Temp). One root per run tree; close removes nothing.
 *  - close: keeps the root for a live child, a signal, an exit, an error, a timeout, a changed identity or a folder a process still holds.
 *    Otherwise it removes the root and its record.
 * `base`, `env`, `recordsDir` and `seams` ({ afterIdentity(root) } after the identity check, { beforeRename(root) } after the record names the tombstone, { afterRename(root) } after the rename) are seams for tests (the defaults are the real Temp, the real environment and the real state folder).
 * `seams` are ignored when `base` is the real Temp.
 */
export function openRunTemp({ label = 'run', base = tmpdir(), env = process.env, recordsDir, seams } = {}) {
  const parent = parentRoot(env, base);
  const testWithNoSeam = !recordsDir && !env.CCV3_TEMP_RUNS_DIR && Boolean(env.NODE_TEST_CONTEXT);
  if (parent) return { root: parent, env: envOf(parent, env[REAL_TEMP_VAR]), reused: true, note: '', close: (opts) => closeReused(parent, opts, !testWithNoSeam) };
  if (testWithNoSeam) {
    return noOverride('run Temp: off under node --test with no CCV3_TEMP_RUNS_DIR (a test never writes the real state folder); this run uses the system Temp');
  }
  try {
    // The seams are for tests only: a test works in its own base. A root in the real Temp never runs one.
    const ctx = makeRoot({ label, base, dir: recordsDir ?? recordsDirOf(env), seams: realKey(base) === realKey(tmpdir()) ? undefined : seams });
    return { root: ctx.root, env: envOf(ctx.root, base), reused: false, note: '', close: (opts) => closeRoot(ctx, opts) };
  } catch (err) {
    return noOverride(`run Temp: no run folder (${String(err?.message ?? err).split('\n')[0]}); this run uses the system Temp`);
  }
}

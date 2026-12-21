#!/usr/bin/env node
/**
 * reap-worktrees.mjs: removes finished, clean, unowned worktree folders under <primary>/.claude/worktrees (card worktree-reaper).
 * Plan: .claudedocs/coordination/cleanup/2026-12-09-auto-cleanup-proposal.md sections 3 and 5.
 *
 * DRY RUN BY DEFAULT. Only --apply removes. Run by the hourly task CCv3-Worktree-Reaper; the task passes --apply only when
 * ~/.claude/state/reaper/MODE says "apply" (the seat checks a dry run and Dave gives the standing yes first).
 *
 * A folder named in reaper-keep.json (next to this file) is always kept, before any proof. A missing or malformed file ends the run
 * with exit 1, in a dry run and at --apply: it is never read as an empty list.
 *
 * Every folder must pass every proof. The first failure keeps the folder and names the proof. The order runs the cheap checks first
 * (scope, lane, finished, clean) and walks the whole tree only for a folder that passed them (a tree can hold 100k files):
 *   code     --apply runs only committed reaper code on main (checked by the CLI; run() takes codeOk)
 *   scope    a real direct child of <root>/.claude/worktrees (or a worktree of the repo named land-pr-sync-* / blocklist-update-* in %TEMP%);
 *            not the primary, not node_modules, not a link, not locked
 *   lane     no open lane on the board matches the folder name, the branch, or the id after card/. An unreadable board keeps every folder.
 *   finished HEAD is an ancestor of main (or fork/main), or every line of `git cherry main HEAD` starts with "-"
 *   clean    no tracked or untracked change; the only ignored files are node_modules, .venv, __pycache__, .pytest_cache, .ruff_cache,
 *            .mypy_cache, .tldr, .claude/cache/**, a .claude/settings.local.json that holds only what local-settings.mjs writes, and the
 *            apps/agentic-os build output (.next, .next-e2e*, test-results, playwright-report, next-env.d.ts, and an AGENTS.md that starts with the Next.js rules marker)
 *   saved    .claude/cache/e2e is copied to <root>/.claudedocs/e2e-<name>; an existing copy keeps the folder unless it holds every
 *            source file byte for byte (then nothing is copied). A link at .claudedocs or at the destination keeps the folder
 *   quiet    the newest file is 24 h old, or a land marker (~/.claude/state/reaper/pending/<name>.json) names the folder
 *   process  no process command line names the folder (one process list per run; an unreadable list keeps every folder)
 *   land     no land runs (the land lock is not held)
 *   hold     git worktree lock, rename the folder away and back, unlock. A folder a process holds fails the rename: kept as held.
 *            It runs before any change to the folder.
 *   links    each junction or symlink is unlinked with a NON-recursive delete (a tracked symlink is left to git), then the folder is scanned again
 *   copy     the e2e copy of the saved proof runs here
 *   remove   plain `git worktree remove` (no --force), then `git worktree prune`. An unregistered folder: only empty folders, bottom-up,
 *            non-recursive; a file or a link keeps the whole folder.
 * Each removal writes one row with the HEAD sha to ~/.claude/logs/worktree-reaper.jsonl.
 *
 * NEVER: --force, a recursive delete, a branch delete, a process kill, SKIP_DESTRUCTIVE_GUARD. The links step and the empty-folder step use
 * rmdir/unlink on one entry at a time. A dry run writes nothing except ~/.claude/state/reaper/last-run.json.
 *
 * Usage: node scripts/worktree/reap-worktrees.mjs [--apply] [--root <primary>] [--home <dir>] [--lanes-file <file>] [--json] | --help
 * Exit: 0 done, 10 an error row or a folder held for over 48 h, 11 the worktree list could not be read (nothing removed), 1 the keep list is missing
 * or malformed (nothing removed), 2 usage.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { primaryRoot } from '../lib/resolve-deps.mjs';
import { fetchLanes, laneInfo, parseLanes } from './orphans.mjs';

const OWN_CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOUR = 3600 * 1000;
const QUIET_MS = 24 * HOUR;
const HELD_ALERT_MS = 48 * HOUR;
const TMP_NAMES = /^(land-pr-sync-|blocklist-update-)/;
// The plan's list, plus build and test output of apps/agentic-os (seen on aph1base in the real dry run, 12-09): .next, .next-e2e*, test-results, playwright-report, next-env.d.ts.
const ALLOWED_SEGMENTS = new Set(['node_modules', '.venv', '__pycache__', '.pytest_cache', '.ruff_cache', '.mypy_cache', '.tldr', '.next', 'test-results', 'playwright-report']);
const ALLOWED_NAMES = /^(\.next-e2e.*|next-env\.d\.ts)$/;
const NEXT_RULES_MARK = '<!-- BEGIN:nextjs-agent-rules -->'; // the first line of the AGENTS.md that Next.js generates in apps/agentic-os (gitignored there)
const SETTINGS_LOCAL = '.claude/settings.local.json';
const LOCAL_SETTINGS_DENY = 'mcp__claude_ai_Vercel';
const KEEP_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'reaper-keep.json');
class KeepListError extends Error {}

const realOr = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const keyOf = (p) => { const k = realOr(p).replace(/[\\/]+$/, ''); return process.platform === 'win32' ? k.toLowerCase() : k; };
const fwd = (p) => p.replace(/\\/g, '/');
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function git(cwd, args) {
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k];
  const r = spawnSync('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, env });
  return { ok: r.status === 0, status: r.status, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
}

/** Entries of `git worktree list --porcelain`: { path, head, branch, locked }. */
export function parseWorktrees(text) {
  const out = [];
  let cur = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), head: null, branch: null, locked: false }; out.push(cur); }
    else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (cur && line.startsWith('locked')) cur.locked = true;
  }
  return out;
}

/** The names a lane could use for a folder: the folder, the branch, and the id after "card/". */
export const laneNames = (leaf, branch) => [...new Set([leaf, branch, branch?.replace(/^card\//, '')].filter(Boolean))];

/** { dirty, ignored: [paths] } from `git status --porcelain --ignored`, or null when git cannot answer. */
export function statusOf(dir) {
  const r = git(dir, ['status', '--porcelain', '--ignored']);
  if (!r.ok) return null;
  const lines = r.out.split(/\r?\n/).filter(Boolean);
  return { dirty: lines.filter((l) => !l.startsWith('!!')).length, ignored: lines.filter((l) => l.startsWith('!!')).map((l) => l.slice(3).replace(/\/+$/, '')) };
}

/** Does this ignored path belong to the allowlist? The settings file is allowed only when it holds exactly what local-settings.mjs writes. */
export function ignoredAllowed(rel, dir) {
  const p = fwd(rel);
  if (p === '.claude/cache' || p.startsWith('.claude/cache/')) return true;
  if (p === SETTINGS_LOCAL) {
    try {
      const j = JSON.parse(readFileSync(path.join(dir, SETTINGS_LOCAL), 'utf8'));
      return JSON.stringify(Object.keys(j)) === '["permissions"]' && JSON.stringify(Object.keys(j.permissions ?? {})) === '["deny"]' && JSON.stringify(j.permissions.deny) === JSON.stringify([LOCAL_SETTINGS_DENY]);
    } catch { return false; }
  }
  if (p.split('/').some((seg) => ALLOWED_SEGMENTS.has(seg) || ALLOWED_NAMES.test(seg))) return true;
  if (p.endsWith('/AGENTS.md') || p === 'AGENTS.md') { try { return readFileSync(path.join(dir, p), 'utf8').startsWith(NEXT_RULES_MARK); } catch { return false; } }
  // git collapses a directory that holds only ignored files to one line (".claude"): look inside it. Every entry must be allowed; a link is never entered.
  const full = path.join(dir, p);
  let st;
  try { st = lstatSync(full); } catch { return false; }
  if (!st.isDirectory()) return false;
  const kids = readdirSync(full);
  return kids.length > 0 && kids.every((k) => ignoredAllowed(`${p}/${k}`, dir));
}

/** The newest mtime of the files and folders in a tree. A link is not counted and not entered (it is unlinked before the removal). */
export function newestMs(dir) {
  let newest = lstatSync(dir).mtimeMs;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return Number.POSITIVE_INFINITY; } // unreadable: counts as just changed
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      try { newest = Math.max(newest, lstatSync(full).mtimeMs); } catch { return Number.POSITIVE_INFINITY; }
      if (e.isDirectory()) stack.push(full);
    }
  }
  return newest;
}

/** Links in a folder (symlinks and junctions), never entered. `skip` is a Set of full paths to leave alone (tracked symlinks). */
export function findLinks(dir, skip = new Set()) {
  const links = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) { if (!skip.has(keyOf(full))) links.push(full); } else if (e.isDirectory()) stack.push(full);
    }
  }
  return links;
}

/** Unlinks ONE link, non-recursively: unlink first, then rmdir (a directory junction). Never follows the link. */
export function unlinkOne(p) {
  try { unlinkSync(p); } catch { rmdirSync(p); }
}

const trackedSymlinks = (dir) => {
  const r = git(dir, ['ls-files', '-s', '-z']);
  const set = new Set();
  if (r.ok) for (const rec of r.out.split('\0')) { const m = /^120000 [0-9a-f]+ \d\t(.+)$/.exec(rec); if (m) set.add(keyOf(path.join(dir, m[1]))); }
  return set;
};

/** Empty-folder walk of an unregistered folder: { ok, dirs (deepest first), why }. A file or a link makes ok false. */
export function emptyTree(dir) {
  const dirs = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) return `a link: ${e.name}`;
      if (!e.isDirectory()) return `a file: ${e.name}`;
      const why = walk(full);
      if (why) return why;
    }
    dirs.push(d);
    return null;
  };
  const why = walk(dir);
  return why ? { ok: false, dirs: [], why } : { ok: true, dirs, why: null };
}

const readJson = (f, fallback) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fallback; } };
const stateDir = (home) => path.join(home, '.claude', 'state', 'reaper');
const markerOf = (home, leaf) => path.join(stateDir(home), 'pending', `${leaf}.json`);

/** True when every file under `src` is in `dest` as a regular file with the same bytes. A link or any read error is false. */
function holdsAll(src, dest) {
  try {
    return readdirSync(src, { withFileTypes: true }).every((e) => {
      const from = path.join(src, e.name);
      const to = path.join(dest, e.name);
      if (e.isSymbolicLink()) return false;
      if (e.isDirectory()) return lstatSync(to).isDirectory() && holdsAll(from, to);
      return lstatSync(to).isFile() && readFileSync(from).equals(readFileSync(to));
    });
  } catch { return false; }
}

/**
 * True when `dest` (<root>/.claudedocs/e2e-<name>) can stand for saved evidence: neither it nor .claudedocs is a link, so it is a real place
 * under the primary checkout. A link could lead into a worktree that a run removes, or to nothing.
 */
function ownDocs(dest) {
  const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
  return !isLink(path.dirname(dest)) && !isLink(dest);
}

/** Map of lower-cased folder name to reason. Throws KeepListError for a file that cannot be read or has any other shape. */
export function readKeepList(file) {
  let rows;
  try { rows = JSON.parse(readFileSync(file, 'utf8')).keep; } catch (err) { throw new KeepListError(`keep list ${file} cannot be read (${err.code ?? 'not valid JSON'})`); }
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  const folder = (v) => text(v) && v === v.trim() && !/[\\/]/.test(v); // a padded name or a path would protect nothing
  if (!Array.isArray(rows) || !rows.every((r) => folder(r?.name) && text(r?.reason))) throw new KeepListError(`keep list ${file} is malformed: "keep" must be a list of { name, reason }`);
  return new Map(rows.map((r) => [r.name.toLowerCase(), r.reason]));
}

/** One folder through the proofs. Returns a row. `ctx` carries everything read once per run. */
function reapOne(ctx, c) {
  const row = { name: c.leaf, kind: c.entry ? 'worktree' : 'orphan', path: c.dir, branch: c.entry?.branch ?? null, head: c.entry?.head ?? null, action: 'keep', proof: null, reason: '' };
  const keep = (proof, reason) => Object.assign(row, { action: 'keep', proof, reason });
  const listed = ctx.keepList.get(c.leaf.toLowerCase());
  if (listed) return keep(`keep list: ${listed}`, 'listed in reaper-keep.json');
  if (ctx.apply && !ctx.codeOk) return keep('code', 'the reaper code is not committed on main: --apply is refused');
  // scope
  let lst;
  try { lst = lstatSync(c.dir); } catch { return keep('scope', 'cannot read the folder'); }
  if (lst.isSymbolicLink()) return keep('scope', 'the folder is a link');
  if (c.leaf === 'node_modules' || keyOf(c.dir) === keyOf(ctx.root)) return keep('scope', 'not a worktree folder');
  if (c.entry?.locked) return keep('scope', 'the worktree is locked');
  // lane
  if (ctx.lanes === null) return keep('lane', 'the lane board cannot be read: every folder is kept');
  const open = laneNames(c.leaf, c.entry?.branch).map((n) => laneInfo(ctx.lanes, n)).find((l) => l.open);
  if (open) return keep('lane', `open ${open.text}`);
  const marker = markerOf(ctx.home, c.leaf);
  if (!c.entry) return reapOrphan(ctx, c, row, keep);
  // finished
  if (!c.entry.head) return keep('finished', 'no HEAD');
  if (!git(ctx.root, ['cat-file', '-e', `${c.entry.head}^{commit}`]).ok) return keep('finished', 'the commit is not in the primary repo');
  const merged = ['main', 'fork/main'].some((ref) => git(ctx.root, ['rev-parse', '--verify', '-q', ref]).ok && git(ctx.root, ['merge-base', '--is-ancestor', c.entry.head, ref]).ok);
  const cherry = merged ? null : git(ctx.root, ['cherry', 'main', c.entry.head]);
  if (!merged && !(cherry?.ok && cherry.out.split(/\r?\n/).filter(Boolean).every((l) => l.startsWith('-')))) return keep('finished', 'commits that are not in main');
  // clean
  const top = git(c.dir, ['rev-parse', '--show-toplevel']);
  if (!top.ok || keyOf(top.out) !== keyOf(c.dir)) return keep('clean', 'git does not answer for this folder alone');
  const st = statusOf(c.dir);
  if (!st) return keep('clean', 'git status failed');
  if (st.dirty > 0) return keep('clean', `${st.dirty} uncommitted change(s)`);
  const bad = st.ignored.filter((p) => !ignoredAllowed(p, c.dir));
  if (bad.length) return keep('clean', `ignored file(s) outside the allowlist: ${bad.slice(0, 3).join(', ')}`);
  // saved (check now; the copy happens at apply)
  const e2eSrc = path.join(c.dir, '.claude', 'cache', 'e2e');
  const e2eDest = path.join(ctx.root, '.claudedocs', `e2e-${c.leaf}`);
  const hasE2e = existsSync(e2eSrc) && readdirSync(e2eSrc).length > 0;
  const copied = hasE2e && existsSync(e2eDest);
  if (hasE2e && !ownDocs(e2eDest)) return keep('saved', `${path.relative(ctx.root, e2eDest)} or .claudedocs is a link: nothing is removed`);
  if (copied && !holdsAll(e2eSrc, e2eDest)) return keep('saved', `${path.relative(ctx.root, e2eDest)} exists and differs: not overwritten`);
  // quiet
  const landed = existsSync(marker);
  if (!landed && ctx.now - newestMs(c.dir) < QUIET_MS) return keep('quiet', 'the newest file is under 24 h old and no land marker names the folder');
  // process, land
  if (ctx.procLines === null) return keep('process', 'the process list cannot be read');
  const needles = [fwd(c.dir).toLowerCase(), c.dir.toLowerCase()];
  if (ctx.procLines.some((l) => needles.some((n) => l.toLowerCase().includes(n)))) return keep('process', 'a process command line names the folder');
  if (ctx.landRunning) return keep('land', 'a land runs');
  // hold: before any change, so a held folder stays as it is and is tried again
  if (ctx.apply) {
    const held = holdProbe(ctx, c.dir);
    if (held) return held.error ? Object.assign(row, { action: 'error', proof: 'hold', reason: held.error }) : keep('hold', held.reason);
  }
  // links
  const skip = trackedSymlinks(c.dir);
  const links = findLinks(c.dir, skip);
  if (!ctx.apply) { Object.assign(row, { action: 'would-remove', reason: `${links.length} link(s) would be unlinked; the hold probe runs at --apply` }); return row; }
  for (const l of links) { try { ctx.deps.unlink(l); } catch { /* the rescan below finds it */ } }
  const left = findLinks(c.dir, skip);
  if (left.length) return keep('links', `${left.length} link(s) could not be unlinked`);
  // saved (copy)
  if (hasE2e && !copied) {
    try { mkdirSync(path.dirname(e2eDest), { recursive: true }); cpSync(e2eSrc, e2eDest, { recursive: true, errorOnExist: true, force: false }); } catch (err) { return keep('saved', `the e2e copy failed: ${err.message}`); }
  }
  // remove
  const rm = git(ctx.root, ['worktree', 'remove', c.dir]);
  if (!rm.ok) return Object.assign(row, { action: 'error', proof: 'remove', reason: `git worktree remove refused: ${rm.err.split(/\r?\n/)[0]}` });
  git(ctx.root, ['worktree', 'prune']);
  if (existsSync(c.dir)) return Object.assign(row, { action: 'error', proof: 'remove', reason: 'git removed the worktree but the folder is still there' });
  try { unlinkSync(marker); } catch { /* no marker */ }
  return Object.assign(row, { action: 'removed', reason: hasE2e ? `removed; e2e copied to .claudedocs/e2e-${c.leaf}` : 'removed' });
}

/** The unregistered-folder path: only empty folders go. */
function reapOrphan(ctx, c, row, keep) {
  const tree = emptyTree(c.dir);
  if (!tree.ok) return keep(tree.why.startsWith('a link') ? 'links' : 'clean', `not empty: ${tree.why}`);
  if (ctx.now - newestMs(c.dir) < QUIET_MS) return keep('quiet', 'the folder changed in the last 24 h');
  if (!ctx.apply) return Object.assign(row, { action: 'would-remove', reason: 'an empty folder tree' });
  for (const d of tree.dirs) { try { rmdirSync(d); } catch (err) { return Object.assign(row, { action: 'error', proof: 'remove', reason: `rmdir failed: ${err.code}` }); } }
  return Object.assign(row, { action: 'removed', reason: 'empty folder tree removed bottom-up' });
}

/** Lock, rename away and back, unlock. null when the folder is free; { reason } when held; { error } when the folder could not be put back. */
function holdProbe(ctx, dir) {
  const probe = `${dir}.reaper-probe`;
  const lock = git(ctx.root, ['worktree', 'lock', '--reason', 'worktree-reaper hold probe', dir]);
  if (!lock.ok) return { reason: `git worktree lock failed: ${lock.err.split(/\r?\n/)[0]}` };
  try {
    try { ctx.deps.rename(dir, probe); } catch (err) { return { reason: `held: the folder cannot be renamed (${err.code ?? err.message})` }; }
    let back = null;
    for (let i = 0; i < 4; i++) { try { ctx.deps.rename(probe, dir); back = null; break; } catch (err) { back = err; sleepMs(250); } }
    if (back) return { error: `ERROR: the probe renamed the folder to ${probe} and could not rename it back (${back.code ?? back.message})` };
    return null;
  } finally {
    git(ctx.root, ['worktree', 'unlock', dir]);
  }
}

/** Candidate folders: the entries of the worktrees folder, plus registered worktrees named land-pr-sync-* or blocklist-update-* in the temp folder. */
function candidates(ctx, listed) {
  const known = new Map(listed.map((e) => [keyOf(e.path), e]));
  const out = [];
  if (existsSync(ctx.wtDir)) {
    for (const e of readdirSync(ctx.wtDir, { withFileTypes: true })) {
      const dir = path.join(ctx.wtDir, e.name);
      if (e.isSymbolicLink()) { out.push({ leaf: e.name, dir, entry: null, isLink: true }); continue; }
      if (e.isDirectory()) out.push({ leaf: e.name, dir, entry: known.get(keyOf(dir)) ?? null });
    }
  }
  for (const e of listed) {
    const leaf = path.basename(e.path);
    if (TMP_NAMES.test(leaf) && keyOf(path.dirname(e.path)) === keyOf(ctx.tmpDir)) out.push({ leaf, dir: e.path, entry: e });
  }
  return out;
}

/** Runs the reaper. Returns { rows, removed, kept, errors, alerts }. Every input that could be read from the machine is a parameter. */
export function run(o) {
  const root = path.resolve(o.root);
  const home = o.home ?? os.homedir();
  const ctx = {
    root, home, wtDir: path.join(root, '.claude', 'worktrees'), tmpDir: o.tmpDir ?? os.tmpdir(), apply: o.apply === true, codeOk: o.codeOk !== false,
    now: o.now ?? Date.now(), lanes: o.lanes ?? null, procLines: o.procLines === undefined ? null : o.procLines, landRunning: o.landRunning === true,
    deps: { rename: renameSync, unlink: unlinkOne, ...(o.deps ?? {}) },
    keepList: readKeepList(o.keepFile ?? KEEP_FILE),
  };
  const wl = git(root, ['worktree', 'list', '--porcelain']);
  if (!wl.ok) throw new Error(`git worktree list failed in ${root}`);
  const rows = candidates(ctx, parseWorktrees(wl.out)).sort((a, b) => a.leaf.localeCompare(b.leaf)).map((c) => {
    if (c.isLink) return { name: c.leaf, kind: 'link', path: c.dir, branch: null, head: null, action: 'keep', proof: 'scope', reason: 'the entry is a link' };
    try { return reapOne(ctx, c); } catch (err) { return { name: c.leaf, kind: c.entry ? 'worktree' : 'orphan', path: c.dir, branch: c.entry?.branch ?? null, head: c.entry?.head ?? null, action: 'error', proof: 'run', reason: String(err.message).split('\n')[0] }; }
  });
  if (ctx.apply) bookkeeping(ctx, rows);
  const alerts = rows.filter((r) => r.action === 'error').map((r) => `${r.name}: ${r.reason}`);
  if (ctx.apply) for (const [leaf, v] of Object.entries(readJson(path.join(stateDir(home), 'kept.json'), {}))) if (v.proof === 'hold' && ctx.now - v.since > HELD_ALERT_MS) alerts.push(`${leaf}: held for over 48 h`);
  const summary = { removed: rows.filter((r) => r.action === 'removed').length, wouldRemove: rows.filter((r) => r.action === 'would-remove').length, kept: rows.filter((r) => r.action === 'keep').length, errors: rows.filter((r) => r.action === 'error').length };
  try { mkdirSync(stateDir(home), { recursive: true }); writeFileSync(path.join(stateDir(home), 'last-run.json'), JSON.stringify({ at: new Date(ctx.now).toISOString(), apply: ctx.apply, ...summary })); } catch { /* the doctor then warns */ }
  return { rows, ...summary, alerts };
}

/** --apply only: one audit row per removal, and the first-kept time of each kept folder (the doctor reads it). */
function bookkeeping(ctx, rows) {
  const log = path.join(ctx.home, '.claude', 'logs', 'worktree-reaper.jsonl');
  try { mkdirSync(path.dirname(log), { recursive: true }); } catch { /* append fails below */ }
  for (const r of rows.filter((x) => x.action === 'removed')) {
    try { appendFileSync(log, `${JSON.stringify({ ts: new Date(ctx.now).toISOString(), name: r.name, kind: r.kind, path: r.path, branch: r.branch, head: r.head, reason: r.reason })}\n`); } catch { /* never stops a removal */ }
  }
  const f = path.join(stateDir(ctx.home), 'kept.json');
  const old = readJson(f, {});
  const next = {};
  for (const r of rows.filter((x) => x.action === 'keep' || x.action === 'error')) next[r.name] = { since: old[r.name]?.since ?? ctx.now, proof: r.proof, reason: r.reason };
  try { mkdirSync(stateDir(ctx.home), { recursive: true }); writeFileSync(f, JSON.stringify(next, null, 1)); } catch { /* the doctor then warns */ }
}

// ---- machine reads (CLI only) ----
function processLines() {
  if (process.platform !== 'win32') { const r = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.split('\n') : null; }
  const r = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }'], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
}
function landIsRunning(home, env = process.env) {
  const lock = env.CCV3_LAND_LOCK || path.join(home, '.claude', 'state', 'land.lock');
  if (!existsSync(lock)) return false;
  const m = /"?pid"?\s*[:=]\s*(\d+)/i.exec(readFileSync(lock, 'utf8'));
  if (!m) return true; // a lock file with no readable pid: fail closed
  try { process.kill(Number(m[1]), 0); return true; } catch (err) { return err.code === 'EPERM'; }
}
export function codeIsCommitted(checkout = OWN_CHECKOUT) {
  const branch = git(checkout, ['branch', '--show-current']).out;
  return branch === 'main' && git(checkout, ['diff', '--quiet', 'HEAD', '--', 'scripts/worktree/reap-worktrees.mjs', 'scripts/worktree/orphans.mjs', 'scripts/worktree/reaper-keep.json']).ok;
}

export function format(res, apply) {
  const L = [`WORKTREE REAPER (${apply ? 'APPLY' : 'dry run: nothing is removed'})`];
  for (const r of res.rows) L.push(`  ${r.action.toUpperCase().padEnd(12)} ${r.name} [${r.kind}]${r.proof ? ` proof ${r.proof}` : ''}: ${r.reason}`);
  L.push(`SUMMARY: ${apply ? `${res.removed} removed` : `${res.wouldRemove} would be removed`}, ${res.kept} kept, ${res.errors} error(s).`);
  for (const a of res.alerts) L.push(`ALERT: ${a}`);
  return `${L.join('\n')}\n`;
}

const USAGE = 'usage: node scripts/worktree/reap-worktrees.mjs [--apply] [--root <primary>] [--home <dir>] [--lanes-file <file>] [--json] | --help';

export function main(argv = process.argv.slice(2)) {
  const o = { apply: false, json: false, root: null, home: null, lanesFile: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { console.log(USAGE); return 0; }
    if (a === '--apply') o.apply = true;
    else if (a === '--json') o.json = true;
    else if (['--root', '--home', '--lanes-file'].includes(a) && argv[i + 1]) o[a === '--lanes-file' ? 'lanesFile' : a.slice(2)] = argv[++i];
    else { console.error(USAGE); return 2; }
  }
  const root = path.resolve(o.root ?? primaryRoot(OWN_CHECKOUT));
  const home = o.home ?? os.homedir();
  const lanes = o.lanesFile ? parseLanes(readFileSync(o.lanesFile, 'utf8')) : fetchLanes(root, home);
  let res;
  // Fail closed: a root with no readable git worktree list (a copy with no .git, a broken checkout) removes nothing. One line, exit 11, no stack.
  try { res = run({ root, home, apply: o.apply, lanes, procLines: processLines(), landRunning: landIsRunning(home), codeOk: o.apply ? codeIsCommitted() : true }); }
  catch (err) { console.error(`reap-worktrees: ${String(err?.message ?? err).split('\n')[0]}; nothing was removed`); return err instanceof KeepListError ? 1 : 11; }
  process.stdout.write(o.json ? `${JSON.stringify(res, null, 2)}\n` : format(res, o.apply));
  return res.alerts.length ? 10 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());

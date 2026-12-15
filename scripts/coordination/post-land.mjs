#!/usr/bin/env node
/**
 * post-land.mjs: the recheck after a land, as code (card coord-seat-land-tail, part 2; plan .claudedocs/coordination/seat-scale/plan-v2.md).
 *
 * Why: the seat's scratch recheck hashed the primary work tree, mapped only .claude/ paths, read no main CI and skipped the guard payload of row V7.4.
 *
 * Usage: post-land.mjs recheck --pr N --lane L [--repo o/r] [--wait SECONDS] [--send] [--sender-lane ID]
 *   Six checks, all run (a failed one does not hide the others):
 *   1 merged        the PR is merged on GitHub and names a merge commit.
 *   2 fork/main     after one `git fetch fork`, the merge commit is an ancestor of refs/remotes/fork/main.
 *   3 sync cursor   ~/.claude/state/sync-cursor names a commit that is the merge commit or a descendant of it.
 *   4 synced files  each file of the PR that the sync script copies (PATH_TABLE, with a drift test against sync-to-active.sh): the blob at the cursor
 *                   commit equals the live file under ~/.claude, with CR stripped at each line end (text files only, as eol_only_diff does). The primary
 *                   work tree is never read, so a local edit there changes nothing. A removed file is not compared. A live file that is missing fails.
 *                   A file that the merge commit held and a later commit deleted (the cursor holds the merge, the file is gone at the cursor) is skipped and counted.
 *   5 main CI       every check-run of the merge commit (all pages; a list shorter than total_count fails closed) and the combined commit status.
 *                   Each REQUIRED_WORKFLOWS name (ccv3-checks) must have a finished, passing Actions run on the merge commit: a missing run is not finished.
 *                   When every hard cause is a cancelled run (a later push to main cancels the run of the land sha), the later commits on fork/main that contain the
 *                   merge are read, oldest first: the first with a finished CI decides and the line names it; none, or a cancelled-only tail, stays a FAIL.
 *                   No check-run and no commit status at all fails (missing CI fails closed; --wait polls it). A completed failure fails at once. A check that is not complete fails, unless --wait SECONDS: then it is polled every 20 s.
 *   6 guard payload for a PR file of a guard hook (REQUIRES_FIXTURE in scripts/github/hook-payload.mjs): `hook-payload.mjs --paths <files>` as a child on a clean temp copy of the hooks at the merge commit (never the primary tree)
 *                   exits 0. A guard with no fixture fails; the FAIL line names the guard.
 *   It writes one land-recheck row in the seat facts store (head = the PR head, so land-word matches its land-go row), and on PASS prints the LAND DONE text
 *   (words/land-done.txt). The flag seat.builderRecheck in seat-flags.json (off unless exactly true) lets the builder's PASS row stand in for the seat's
 *   recheck: only with the flag on and --send is the text sent, through send-word.mjs to every holder, with --kind LAND-DONE. Off: the seat sends it.
 * Exits: 0 PASS, 1 a FAIL, 2 usage or an unreadable fact (gh or git error; no row is written).
 * It never merges or pushes and writes nothing but the seat facts row. It reads GitHub and git, and runs hook-payload.mjs and send-word.mjs as children.
 *
 * Known limits: skills that the machine profile skips (SKIP_SKILLS in the sync script) are not known here and show as "not in the live folder".
 * Test seams, read ONLY when POST_LAND_ALLOW_ENV is exactly "1": POST_LAND_CURSOR (the cursor file), POST_LAND_LIVE (stands in for ~/.claude),
 * POST_LAND_FLAGS (stands in for seat-flags.json), POST_LAND_LOG (the milestone log). postLand(opts, deps) takes gh, git, run, sleep, env and now.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ciFacts } from './land-word.mjs';
import { readRows, writeRow } from './seat-facts.mjs';
import { affectedOf } from './land-cascade.mjs';
import { REQUIRES_FIXTURE } from '../github/hook-payload.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const DEFAULT_REPO = 'Rev4nchist/Continuous-Claude-v3';
const USAGE = 'usage: node scripts/coordination/post-land.mjs recheck --pr N --lane L [--repo o/r] [--wait SECONDS] [--send] [--sender-lane ID]';
const POLL_SECONDS = 20;
const FILES_PER_PAGE = 100;
const MAX_FILE_PAGES = 30;
const MILESTONE_LOG = path.join('.claudedocs', 'coordination', 'milestones', 're-program.md');
const NEVER_SYNC = ['CLAUDE.md', 'RULES.md', '.env', '.credentials.json', 'settings.json', 'history.jsonl', 'knowledge-tree.json'];

const seamsOn = (env) => env.POST_LAND_ALLOW_ENV === '1';
const seam = (env, name) => (seamsOn(env) ? env[name] || '' : '');
const short = (sha) => String(sha).slice(0, 8);

// ---------- the sync path table ----------

const stripPrefix = (p, prefix) => p.slice(prefix.length);
const topLevel = (rest) => (rest.includes('/') ? null : rest);

/**
 * The cases of changed_map_target in scripts/sync-to-active.sh, in the script's order (the first case that matches wins: a bash glob `*` spans `/`).
 * cases: the label text of the script, verbatim. map(path): the destination under ~/.claude, or null (the script echoes nothing).
 * excluded: the script runs changed_is_excluded for this case. The drift test (driftProblems) fails when the script gets a case this table lacks.
 */
export const PATH_TABLE = [
  { cases: ['.claude/rules-src/*'], excluded: true, map: (p) => `rules/${stripPrefix(p, '.claude/rules-src/')}` },
  { cases: ['.claude/commands-src/*'], excluded: true, map: (p) => `commands/${stripPrefix(p, '.claude/commands-src/')}` },
  {
    cases: ['.claude/agents/*', '.claude/skills/*', '.claude/scripts/*', '.claude/docs/*', '.claude/rules-ondemand/*', '.claude/plugins/claude-hud/*', '.claude/plugins/ccv3-mods/*'],
    excluded: true,
    map: (p) => stripPrefix(p, '.claude/'),
  },
  {
    cases: ['.claude/hooks/dist/*.mjs', '.claude/hooks/dist/sh-syntax.wasm', '.claude/hooks/dist/sh-syntax-wasm_exec.cjs', '.claude/hooks/dist/shell-ast-walk.ps1', '.claude/hooks/dist/malicious-packages.json'],
    map: (p) => { const rest = topLevel(stripPrefix(p, '.claude/hooks/dist/')); return rest && `hooks/dist/${rest}`; },
  },
  {
    cases: ['.claude/hooks/*.sh', '.claude/hooks/*.py', '.claude/hooks/*.mjs', '.claude/hooks/*.ps1', '.claude/hooks/package.json', '.claude/hooks/package-lock.json', '.claude/hooks/tsconfig.json'],
    map: (p) => { const rest = topLevel(stripPrefix(p, '.claude/hooks/')); return rest && `hooks/${rest}`; },
  },
  { cases: ['.claude/templates/ralph/*'], map: (p) => { const rest = topLevel(stripPrefix(p, '.claude/templates/ralph/')); return rest && `templates/ralph/${rest}`; } },
  { cases: ['.claude/*.md'], map: (p) => { const rest = topLevel(stripPrefix(p, '.claude/')); return rest && !NEVER_SYNC.includes(rest) ? rest : null; } },
  { cases: ['opc/scripts/core/project_memory.py'], map: () => 'scripts/core/project_memory.py' },
  { cases: ['.claude/project-registry.json'], map: () => 'project-registry.json' },
  { cases: ['.claude/templates/CLAUDE.md.template', '.claude/templates/RULES.md.template'], map: (p) => stripPrefix(p, '.claude/templates/').replace(/\.template$/, '') },
];

const globToRegExp = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*')}$`);

/** changed_is_excluded of the script: the files that a sync of a mapped case still skips. */
function isExcluded(p) {
  const base = p.split('/').pop();
  if (/\.(pid|lock)$/.test(base) || NEVER_SYNC.includes(base)) return true;
  if (['_eval-progress.json', '_parse-validation.js'].includes(base)) return true;
  const slashed = `/${p}/`;
  const parts = ['/.tldr/', '/node_modules/', '/cache/', '/dist/', '/.claude-plugin/types/', '/skills/_snapshots/', '/skills/_archive/', '/skills/.archive/', '/skills/archive/', '/skills/_eval/', '/skills/_sandbox/', '/hooks/archive/'];
  return parts.some((part) => slashed.includes(part));
}

/** The live path of a repo-relative path under liveDir, or null when the sync script does not copy it. */
export function mapToLive(repoPath, liveDir) {
  const p = repoPath.replace(/\\/g, '/');
  for (const entry of PATH_TABLE) {
    if (!entry.cases.some((c) => globToRegExp(c).test(p))) continue;
    if (entry.excluded && isExcluded(p)) return null;
    const dest = entry.map(p);
    return dest ? path.join(liveDir, dest) : null;
  }
  return null;
}

/**
 * The drift test: the sync script (its text) against PATH_TABLE. Returns a list of problems (empty: they agree). Checks that every folder of SYNC_DIRS
 * and SYNC_SUBDIRS has a case in the table, and that the case labels of changed_map_target equal the labels of the table, both ways.
 */
export function driftProblems(scriptText) {
  const problems = [];
  const tableCases = new Set(PATH_TABLE.flatMap((e) => e.cases));
  const list = (name) => { const m = new RegExp(`^${name}="([^"]*)"`, 'm').exec(scriptText); return m ? m[1].split(/\s+/).filter(Boolean) : null; };
  for (const name of ['SYNC_DIRS', 'SYNC_SUBDIRS']) {
    const dirs = list(name);
    if (!dirs) { problems.push(`${name} was not found in the sync script`); continue; }
    for (const d of dirs) if (![...tableCases].some((c) => c.startsWith(`.claude/${d}/`))) problems.push(`${name} folder ${d} has no case in PATH_TABLE`);
  }
  const start = scriptText.indexOf('changed_map_target() {');
  if (start < 0) return [...problems, 'changed_map_target was not found in the sync script'];
  const body = scriptText.slice(start).split(/\r?\n/);
  const end = body.findIndex((l, i) => i > 0 && /^ {4}\}\s*$/.test(l));
  const scriptCases = new Set();
  for (const line of body.slice(0, end < 0 ? body.length : end)) {
    const m = /^ {12}(\S.*)\)\s*$/.exec(line);
    if (m && !m[1].startsWith('#')) for (const c of m[1].split('|')) scriptCases.add(c.trim());
  }
  if (!scriptCases.size) problems.push('no case line was read from changed_map_target');
  for (const c of scriptCases) if (!tableCases.has(c)) problems.push(`the sync script has the case ${c} that PATH_TABLE lacks`);
  for (const c of tableCases) if (!scriptCases.has(c)) problems.push(`PATH_TABLE has the case ${c} that the sync script no longer has`);
  return problems;
}

// ---------- reads ----------

class Unreadable extends Error {}

function primaryRoot() {
  const r = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common ? path.dirname(common) : REPO_ROOT;
}

function realGit(args, { okStatus = [0] } = {}) {
  const r = spawnSync('git', args, { cwd: primaryRoot(), encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
  if (r.error || !okStatus.includes(r.status)) throw new Unreadable(`git ${args[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
  return { status: r.status, stdout: r.stdout };
}

function realGh(endpoint) {
  const personal = path.join(os.homedir(), '.config', 'gh-personal');
  const env = fs.existsSync(personal) ? { ...process.env, GH_CONFIG_DIR: personal } : process.env;
  const r = spawnSync('gh', ['api', endpoint], { encoding: 'utf8', windowsHide: true, env, maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
  if (r.error || r.status !== 0) throw new Unreadable(`gh api ${endpoint.split('?')[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
  return JSON.parse(r.stdout);
}

const realRun = (file, args) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', windowsHide: true, timeout: 180_000 });
const realSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const cursorPath = (env) => seam(env, 'POST_LAND_CURSOR') || path.join(os.homedir(), '.claude', 'state', 'sync-cursor');
const liveDir = (env) => seam(env, 'POST_LAND_LIVE') || path.join(os.homedir(), '.claude');
const flagsPath = (env) => seam(env, 'POST_LAND_FLAGS') || path.join(os.homedir(), '.claude', 'state', 'seat-flags.json');
const milestoneLog = (env) => seam(env, 'POST_LAND_LOG') || path.join(primaryRoot(), MILESTONE_LOG);

/** seat.builderRecheck from seat-flags.json: off unless the file says exactly true. */
export function builderRecheckOn(env = process.env) {
  try { return JSON.parse(fs.readFileSync(flagsPath(env), 'utf8'))?.seat?.builderRecheck === true; } catch { return false; }
}

/** seat.landDoneTargeted from seat-flags.json: off unless the file says exactly true (card coord-seat-cascade; Dave's D4 and D8 come first). */
export function landDoneTargetedOn(env = process.env) {
  try { return JSON.parse(fs.readFileSync(flagsPath(env), 'utf8'))?.seat?.landDoneTargeted === true; } catch { return false; }
}

/** An open-prs.json older than this is not a list of the open branches now: a branch opened or merged since is wrong in it (card cascade-target-fixes). */
export const OPEN_PRS_MAX_AGE_MIN = 10;

/**
 * The rows of open-prs.json. A snapshot that the export cut short (capped, deadline hit), that has no export time, or that is older than the limit
 * throws: cascadeSection then prints NOT CHECKED and sends to every holder, the same as for an unreadable file.
 */
const defaultCascadeRows = (env, now = new Date()) => {
  const file = seam(env, 'POST_LAND_OPEN_PRS') || path.join(os.homedir(), '.claude', 'state', 'lane-dash', 'open-prs.json');
  const name = path.basename(file);
  const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(snap?.rows)) throw new Error(`${name} has no rows`);
  if (snap.capped === true || snap.deadlineHit === true) throw new Error(`${name} is incomplete (${snap.capped === true ? 'capped' : 'deadline hit'})`);
  const at = Date.parse(snap.exportedAt);
  if (!Number.isFinite(at)) throw new Error(`${name} has no export time`);
  const ageMs = now.getTime() - at; // compared in ms: rounding to minutes first would let 10 min 59 s pass a 10 minute limit
  if (ageMs > OPEN_PRS_MAX_AGE_MIN * 60_000) throw new Error(`${name} is ${Math.ceil(ageMs / 60_000)} min old (limit ${OPEN_PRS_MAX_AGE_MIN})`);
  return snap.rows;
};

const laneCli = (env) => seam(env, 'POST_LAND_LANE_CLI') || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');

/** The lane board as lane.mjs prints it. Throws when it cannot be read: the waits rule cannot run, so the section is NOT CHECKED. */
function defaultBoard(env) {
  const r = spawnSync(process.execPath, [laneCli(env), 'board', '--json'], { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.error || r.status !== 0) throw new Error('the lane board cannot be read');
  const board = JSON.parse(r.stdout);
  if (!Array.isArray(board?.lanes)) throw new Error('the lane board has no lanes');
  return board;
}

/** The lane of a head from the seat-facts rows (go and go-kept carry lane and head). Read only. A failed read, no row, or rows of more than one lane is "no lane". */
const defaultLaneOfHead = (env) => (head) => {
  try {
    const lanes = new Set(readRows({ head }, { env }).map(({ row }) => row.lane));
    return lanes.size === 1 ? [...lanes][0] : null;
  } catch { return null; }
};

/**
 * The LAND DONE target section. Returns { lines, to }: the CASCADE lines and the send arguments for the receivers.
 * The landed lane's owner and the owner of each NOW branch get the word. Any NOW or NOT-CHECKED branch with no known lane,
 * or a failed read, sends to every holder: a builder is never dropped.
 */
/**
 * The lane of each open branch and the lanes it waits on, from the lane board (lane.branch, waits_on) and, for a branch with no lane.branch, the
 * seat-facts go row of its head. A seam branchLanes overrides both. A branch with no lane is not in the map: it falls to every holder.
 */
function laneMaps(rows, d) {
  const board = (d.cascadeBoard ?? (() => defaultBoard(d.env)))();
  const byBranch = {};
  const waitsOf = {};
  for (const l of board.lanes) {
    waitsOf[l.id] = Array.isArray(l.waits_on) ? l.waits_on : [];
    if (l.branch && l.state !== 'done') byBranch[l.branch] = l.id;
  }
  const laneOfHead = d.laneOfHead ?? defaultLaneOfHead(d.env);
  const onBoard = new Set(board.lanes.map((l) => l.id));
  const lanes = {};
  const waits = {};
  for (const r of rows) {
    // A go-row lane that the board does not list is unknown: as an owner-of target it would make send-word refuse the whole word.
    const headLane = laneOfHead(r.head);
    const id = d.branchLanes?.[r.headRef] ?? byBranch[r.headRef] ?? (onBoard.has(headLane) ? headLane : null);
    if (!id) continue;
    lanes[r.headRef] = id;
    waits[r.headRef] = waitsOf[id] ?? [];
  }
  // A board lane with no owner is no receiver: send-word skips it. A lane the board does not list is not here, so it stays a target.
  const ownerless = new Set(board.lanes.filter((l) => !l.owner_name).map((l) => l.id));
  return { lanes, waits, ownerless, landed: board.lanes.find((l) => l.id === d.landedLaneId) };
}

function cascadeSection({ mergeSha, lane }, d) {
  const everyone = ['--to', 'holders'];
  try {
    const rows = (d.cascadeRows ?? (() => defaultCascadeRows(d.env, d.now())))();
    const maps = laneMaps(rows, { ...d, landedLaneId: lane });
    const out = affectedOf({ repo: d.cascadeRepo ?? REPO_ROOT, mergeSha, rows, waits: { ...maps.waits, ...(d.cascadeWaits ?? {}) }, landedLane: lane });
    const lanes = maps.lanes;
    const lines = [];
    // A landed lane that is on the board with no owner (done, cleared) has nobody to send to: it is no target. One not on the board stays a target and send-word refuses it loud.
    const landedNoOwner = maps.landed && !maps.landed.owner_name;
    const owners = new Set(landedNoOwner ? [] : [lane]);
    if (landedNoOwner) lines.push(`CASCADE note: lane ${lane} has no owner: not a receiver`);
    let fallback = false;
    const tapHeld = new Set(rows.filter((x) => x.lastTap?.step === 'land' && x.lastTap.headMatches === true).map((x) => x.headRef));
    for (const r of out) {
      // LATER without a lane is unchecked: the waits rule needs the lane, and it may wait on the landed lane. A Land tap hold needs no lane.
      const unknownLater = r.verdict === 'LATER' && !lanes[r.headRef] && !tapHeld.has(r.headRef);
      const verdict = r.verdict === 'NOT-CHECKED' || unknownLater ? 'NOT CHECKED' : r.verdict;
      let line = `CASCADE ${verdict} ${r.headRef} (PR ${r.pr}): ${r.reason}`;
      if (r.verdict === 'NOW' || r.verdict === 'NOT-CHECKED' || unknownLater) {
        if (lanes[r.headRef]) { if (!maps.ownerless.has(lanes[r.headRef])) owners.add(lanes[r.headRef]); }
        else { fallback = true; line += ` (lane not known for ${r.headRef}: sent to every holder)`; }
      }
      lines.push(line);
    }
    if (!out.length) lines.push('CASCADE none: no open branch');
    // No receiver left (an ownerless landed lane and no NOW branch): the word goes to every holder, never to nobody.
    return { lines, to: fallback || owners.size === 0 ? everyone : [...owners].flatMap((l) => ['--to', 'owner-of', l]) };
  } catch (err) {
    return { lines: [`CASCADE NOT CHECKED: ${String(err.message).split('\n')[0]} (sent to every holder)`], to: everyone };
  }
}

/** Every file of a PR, all pages. */
function prFiles(gh, repo, pr) {
  const all = [];
  for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
    const got = gh(`repos/${repo}/pulls/${pr}/files?per_page=${FILES_PER_PAGE}&page=${page}`);
    all.push(...got);
    if (got.length < FILES_PER_PAGE) break;
  }
  return all;
}

// ---------- the checks: each returns { ok, detail } ----------

const check1 = (pr, pull) => (pull.merged && /^[0-9a-f]{40}$/.test(pull.merge_commit_sha ?? '')
  ? { ok: true, detail: `PR ${pr} is merged as ${short(pull.merge_commit_sha)}` }
  : { ok: false, detail: `PR ${pr} is not merged` });

function check2(git, mergeSha) {
  const onMain = git(['merge-base', '--is-ancestor', mergeSha, 'refs/remotes/fork/main'], { okStatus: [0, 1] }).status === 0;
  return onMain ? { ok: true, detail: `${short(mergeSha)} is on fork/main` } : { ok: false, detail: `${short(mergeSha)} is not an ancestor of fork/main` };
}

/** { ok, detail, cursor }: the cursor file, its commit, and whether the merge commit is the cursor or an ancestor of it. */
function check3(git, mergeSha, env) {
  let raw;
  try { raw = fs.readFileSync(cursorPath(env), 'utf8').trim().split(/\s+/)[0]; } catch (err) { return { ok: false, detail: `the sync cursor file cannot be read (${err.code ?? err.message})` }; }
  const r = raw ? git(['rev-parse', '--verify', '--quiet', `${raw}^{commit}`], { okStatus: [0, 1, 128] }) : { status: 1, stdout: '' };
  if (r.status !== 0) return { ok: false, detail: `the sync cursor ${JSON.stringify(raw).slice(0, 24)} is not a commit of this repo` };
  const cursor = r.stdout.trim();
  const reached = git(['merge-base', '--is-ancestor', mergeSha, cursor], { okStatus: [0, 1] }).status === 0;
  return reached ? { ok: true, detail: `cursor ${short(cursor)} holds the merge`, cursor } : { ok: false, detail: `cursor ${short(cursor)} is behind the merge ${short(mergeSha)}`, cursor };
}

const normalize = (text) => text.replace(/\r$/gm, '');

function sameContent(blob, live) {
  if (blob.includes('\0') || live.includes('\0')) return blob === live;
  return normalize(blob) === normalize(live);
}

function check4({ files, git, cursor, env, changedFiles, mergeSha }) {
  const dir = liveDir(env);
  let checked = 0;
  let notMapped = 0;
  let deletedLater = 0;
  const problems = [];
  // A file that is absent at the cursor is "deleted by a later commit" only when the cursor holds the merge (a cursor behind it has not reached the file) and the merge held it.
  const cursorHoldsMerge = git(['merge-base', '--is-ancestor', mergeSha, cursor], { okStatus: [0, 1] }).status === 0;
  for (const f of files) {
    if (f.status === 'removed') continue;
    const live = mapToLive(f.filename, dir);
    if (!live) { notMapped += 1; continue; }
    const blob = git(['show', `${cursor}:${f.filename}`], { okStatus: [0, 128] });
    if (blob.status !== 0 && cursorHoldsMerge && git(['cat-file', '-e', `${mergeSha}:${f.filename}`], { okStatus: [0, 128] }).status === 0) { deletedLater += 1; continue; }
    checked += 1;
    if (blob.status !== 0) { problems.push(`${f.filename} is not in the cursor commit`); continue; }
    if (!fs.existsSync(live)) { problems.push(`${f.filename} is not in the live folder`); continue; }
    if (!sameContent(blob.stdout, fs.readFileSync(live, 'utf8'))) problems.push(`${f.filename} differs from the live copy`);
  }
  // A files list shorter than the PR's own count leaves files unchecked: fail closed (critic finding).
  if (Number.isInteger(changedFiles) && files.length < changedFiles) problems.push(`file list is incomplete (read ${files.length} of ${changedFiles})`);
  const tail = `${checked} checked, ${notMapped} not in the sync map${deletedLater ? `, ${deletedLater} deleted by a later commit` : ''}`;
  return problems.length ? { ok: false, detail: `${problems.join('; ')} (${tail})` } : { ok: true, detail: tail };
}

/** Workflows that must have run on the merge commit (name of the workflow file's `name:`). A missing one is not finished (seat ruling): another app's passing check-run must not stand in for it. */
const REQUIRED_WORKFLOWS = ['ccv3-checks'];

/** Cause lists for the required workflows of a head, read from the Actions runs by head_sha: { hard, running }. strict: only `success` passes (skipped and neutral do not). */
function workflowFacts(gh, repo, mergeSha, strict = false) {
  const body = gh(`repos/${repo}/actions/runs?head_sha=${mergeSha}&per_page=100`);
  const runs = body.workflow_runs ?? [];
  const passing = strict ? ['success'] : ['success', 'skipped', 'neutral'];
  const hard = [];
  const running = [];
  for (const name of REQUIRED_WORKFLOWS) {
    const mine = runs.filter((r) => r.name === name);
    if (!mine.length) { running.push(`required workflow ${name} has no run on the merge commit yet`); continue; }
    for (const r of mine) {
      if (r.status !== 'completed') running.push(`workflow ${name} is still ${r.status}`);
      else if (!passing.includes(r.conclusion)) hard.push(`workflow ${name} concluded ${r.conclusion}`);
    }
  }
  return { hard, running };
}

/** The facts of one commit: check-runs, commit status and the required workflows. `label` names the commit in the missing-CI cause ("merge commit", "later commit"). */
function ciOf(gh, repo, sha, label, strict = false) {
  const ci = ciFacts(gh, repo, sha);
  // Missing CI fails closed (seat ruling): no check-run and no commit status is not a pass. It can clear while CI registers, so --wait polls it.
  if (!ci.runs.length && !ci.statuses) ci.running.push(`no CI recorded for the ${label} (0 check-runs, 0 commit statuses)`);
  const wf = workflowFacts(gh, repo, sha, strict);
  ci.hard.push(...wf.hard);
  ci.running.push(...wf.running);
  return ci;
}

const MAX_LATER_COMMITS = 20;
const CANCELLED_CAUSE = /^(check-run|workflow) (.+) concluded cancelled$/;
const isCancelled = (cause) => CANCELLED_CAUSE.test(cause);

/** Extra FAIL causes of a later commit that would otherwise decide: it edits the workflows, or something between the merge and it reverts the merge. */
function laterTrustCauses(git, mergeSha, sha) {
  const causes = [];
  const files = git(['diff', '--name-only', `${mergeSha}..${sha}`]).stdout.split(/\r?\n/);
  if (files.some((f) => f.startsWith('.github/workflows/'))) causes.push('changes .github/workflows, so its own CI is not the CI of the land');
  if (git(['log', '--format=%B', `${mergeSha}..${sha}`]).stdout.includes(`This reverts commit ${mergeSha}`)) causes.push('reverts the merge commit');
  return causes;
}

/**
 * A push to main cancels the ccv3-checks run of the commit before it (concurrency group), so the land sha can show only cancelled runs although CI held.
 * Only when the merge commit has NO running cause and its hard causes are all cancelled runs, with the required workflow itself among them (a lone cancelled
 * check-run is a manual or runner cancel), are the later commits on fork/main that contain it read: first-parent history, oldest first, at most 20. A later
 * commit whose own runs were cancelled is passed over. The first with a finished CI decides: a failure is a FAIL naming the commit, a running one waits, and a
 * clean one passes only when its required workflow concluded success, every cancelled check-run name has a passing run on it, it does not edit the workflows
 * and nothing before it reverts the merge. No later commit, or none with a finished CI: the cancelled run stays a FAIL.
 * Limit (the PASS carries a NOTE): the push run diffs from the commit before it, so the later scans cover only the later commit's own changes.
 */
function ciFactsOrLater({ gh, git, repo, mergeSha }) {
  const own = ciOf(gh, repo, mergeSha, 'merge commit');
  const workflowCancelled = REQUIRED_WORKFLOWS.some((n) => own.hard.includes(`workflow ${n} concluded cancelled`));
  if (own.running.length || !own.hard.length || !own.hard.every(isCancelled) || !workflowCancelled) return own;
  const cancelledRuns = own.hard.map((c) => CANCELLED_CAUSE.exec(c)).filter((m) => m[1] === 'check-run').map((m) => m[2]);
  const later = git(['rev-list', '--reverse', '--first-parent', '--ancestry-path', `${mergeSha}..refs/remotes/fork/main`]).stdout.split(/\r?\n/).filter(Boolean).slice(0, MAX_LATER_COMMITS);
  for (const sha of later) {
    const ci = ciOf(gh, repo, sha, 'later commit', true);
    if (ci.hard.length && ci.hard.every(isCancelled)) continue;
    const name = short(sha);
    const prefixed = (list) => list.map((c) => `later commit ${name}: ${c}`);
    if (ci.hard.length) return { ...own, hard: [...own.hard, ...prefixed(ci.hard)], running: [] };
    if (ci.running.length) return { ...own, hard: [], running: prefixed(ci.running) };
    const missing = cancelledRuns.filter((n) => !ci.runs.some((r) => r.name === n && r.status === 'completed' && r.conclusion === 'success'));
    const untrusted = [...laterTrustCauses(git, mergeSha, sha), ...missing.map((n) => `has no passing check-run ${n} (the merge commit's was cancelled)`)];
    if (untrusted.length) return { ...own, hard: [...own.hard, ...prefixed(untrusted)], running: [] };
    return {
      ...own, hard: [], running: [], runs: ci.runs,
      via: `the run of the merge commit ${short(mergeSha)} was cancelled; the later commit ${name} on fork/main holds it and its CI passed`,
      note: `NOTE main CI of the merge commit ${short(mergeSha)} was cancelled by a later push; the deciding commit is ${name} (${ci.runs.length} check-runs counted). The scans of the merge commit did not finish, so their cover is the PR head CI: the later scans cover only the later commit's own changes (a push run diffs from the commit before it)`,
    };
  }
  return own;
}

/** Check 5: polls only while checks run (--wait). A hard cause (a failure, a short list, a failed status) ends it at once. */
function check5({ gh, git, repo, mergeSha, wait, sleep }) {
  let waited = 0;
  for (;;) {
    const ci = ciFactsOrLater({ gh, git, repo, mergeSha });
    if (ci.hard.length) return { ok: false, detail: [...ci.hard, ...ci.running].join('; ') };
    if (!ci.running.length) return { ok: true, detail: ci.via ? `${ci.via} (${ci.runs.length} check-runs complete)` : `${ci.runs.length} check-runs complete, none failed, combined status success`, runs: ci.runs.length, note: ci.note };
    if (waited >= wait) return { ok: false, detail: `${ci.running.join('; ')}${wait ? ` after ${wait} s` : ''}` };
    sleep(POLL_SECONDS * 1000);
    waited += POLL_SECONDS;
  }
}

function guardOf(file) {
  const m = /^\.claude\/hooks\/(?:src\/(.+)\.ts|dist\/(.+)\.mjs|fixtures\/([^/]+)\/.+)$/.exec(file.replace(/\\/g, '/'));
  const name = m && (m[1] ?? m[2] ?? m[3]);
  return name && REQUIRES_FIXTURE.includes(name) ? name : null;
}

/**
 * A clean copy of the hooks of the merge commit in a new temp folder: only dist and fixtures, which is all hook-payload reads.
 * `git archive` reads the object store and writes no ref, index or worktree entry. Throws with the cause when it cannot.
 */
function checkoutHooks(git, mergeSha) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'post-land-guard-'));
  try {
    // dist must exist at the merge commit. fixtures may be missing: hook-payload then names "requires a fixture", which is the true cause.
    for (const [sub, required] of [['dist', true], ['src', true], ['fixtures', false]]) {
      const tarName = `${sub}.tar`;
      try { git(['archive', '--format=tar', '-o', path.join(tmp, tarName), mergeSha, `.claude/hooks/${sub}`]); } catch (err) { if (required) throw err; continue; }
      const x = spawnSync('tar', ['-xf', tarName], { cwd: tmp, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
      if (x.error || x.status !== 0) throw new Error(`tar failed: ${String(x.stderr || x.error?.message || '').split('\n')[0]}`);
      fs.rmSync(path.join(tmp, tarName), { force: true });
    }
    return tmp;
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

/** Check 6 tests the guard of the merge commit (a clean temp copy), never the primary tree, which may hold local edits or another branch. */
function check6({ files, run, git, mergeSha }) {
  const changed = files.filter((f) => guardOf(f.filename));
  const guards = [...new Set(changed.map((f) => guardOf(f.filename)))];
  if (!guards.length) return { ok: true, detail: 'no guard hook changed' };
  let root;
  try { root = checkoutHooks(git, mergeSha); } catch (err) {
    return { ok: false, detail: `${guards.join(', ')}: no clean checkout of the merge commit ${short(mergeSha)} (${String(err.message).split('\n')[0]})` };
  }
  try {
    const r = run(path.join(REPO_ROOT, 'scripts', 'github', 'hook-payload.mjs'), ['--root', root, '--paths', changed.map((f) => f.filename).join(',')]);
    return r.status === 0
      ? { ok: true, detail: `PASS ${guards.join(', ')} (hook-payload exit 0 on the merge commit ${short(mergeSha)})` }
      : { ok: false, detail: `${guards.join(', ')} fixture failed (hook-payload exit ${r.status})` };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

// ---------- the word ----------

function renderDone(fields) {
  const file = path.join(HERE, 'words', 'land-done.txt');
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().replace(/\{(PR|LANE|MERGE8|CURSOR8|WHO|CIN)\}/g, (_, k) => String(fields[k]));
}

function sendDone(text, { merge8, senderLane, to = ['--to', 'holders'] }, deps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-land-send-'));
  try {
    const file = path.join(dir, 'word.txt');
    fs.writeFileSync(file, text);
    const r = deps.run(path.join(HERE, 'send-word.mjs'), ['--file', file, ...to, '--lane', senderLane || 're-program', '--log', milestoneLog(deps.env), '--kind', 'LAND-DONE', '--head', merge8]);
    return { ok: r.status === 0, detail: `send-word exit ${r.status}`, out: r.stdout, err: r.stderr };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const blockLines = (out) => String(out ?? '').split(/\r?\n/).filter((l, i, all) => l !== '' || i < all.length - 1);

// ---------- the recheck ----------

function runChecks(o, d, pull, mergeSha) {
  const results = [{ n: 1, name: 'merged', ...check1(o.pr, pull) }];
  if (!results[0].ok) return { results, files: [], cursor: null };
  d.git(['fetch', 'fork']);
  results.push({ n: 2, name: 'fork/main', ...check2(d.git, mergeSha) });
  const c3 = check3(d.git, mergeSha, d.env);
  results.push({ n: 3, name: 'sync cursor', ...c3 });
  const files = prFiles(d.gh, o.repo, o.pr);
  if (c3.cursor) results.push({ n: 4, name: 'synced files', ...check4({ files, git: d.git, cursor: c3.cursor, env: d.env, changedFiles: pull.changed_files, mergeSha }) });
  else results.push({ n: 4, name: 'synced files', ok: false, detail: 'not compared: the cursor is unusable' });
  results.push({ n: 5, name: 'main CI', ...check5({ gh: d.gh, git: d.git, repo: o.repo, mergeSha, wait: o.wait ?? 0, sleep: d.sleep }) });
  results.push({ n: 6, name: 'guard payload', ...check6({ files, run: d.run, git: d.git, mergeSha }) });
  return { results, files, cursor: c3.cursor ?? null };
}

const lineOf = (r) => `${r.ok ? 'PASS' : 'FAIL'} check ${r.n} (${r.name}): ${r.detail}`;

/** { exitCode, lines }. opts: { pr, lane, repo, wait, send, senderLane }. deps: { gh, git, run, sleep, env, now }. */
export function postLand(opts, deps) {
  const o = { repo: DEFAULT_REPO, ...opts };
  const d = { gh: realGh, git: realGit, run: realRun, sleep: realSleep, env: process.env, now: () => new Date(), ...deps };
  try {
    const pull = d.gh(`repos/${o.repo}/pulls/${o.pr}`);
    const mergeSha = pull.merge_commit_sha ?? '';
    const { results, cursor } = runChecks(o, d, pull, mergeSha);
    const ok = results.length === 6 && results.every((r) => r.ok);
    const head = pull.head.sha;
    const on = builderRecheckOn(d.env);
    // No row for a PR that is not merged: land-word counts any land-recheck row as the end of a land, so a FAIL row would release an open PR's block.
    if (results[0].ok) writeRow({ kind: 'land-recheck', lane: o.lane, head, files: [], result: ok ? 'PASS' : 'FAIL', facts: { pr: o.pr, mergeSha, builder: true, standsIn: on, failed: results.filter((r) => !r.ok).map((r) => r.n) }, writer: `post-land recheck PR ${o.pr}` }, { env: d.env, now: d.now().toISOString() });
    const lines = [ok ? `PASS recheck PR ${o.pr}: merge ${short(mergeSha)}, all six checks hold` : `FAIL recheck PR ${o.pr}: ${results.filter((r) => !r.ok).map((r) => `check ${r.n}`).join(', ')}`, ...results.map(lineOf)];
    if (results.length < 6) lines.push(`SKIP checks ${results.length + 1} to 6: the merge commit is not known`);
    if (!ok) return { exitCode: 1, lines };
    const ci = results[4];
    let text = renderDone({ PR: o.pr, LANE: o.lane, MERGE8: short(mergeSha), CURSOR8: short(cursor), WHO: on ? 'builder recheck and main CI' : 'seat recheck and main CI', CIN: ci.runs ?? '' });
    const cascade = landDoneTargetedOn(d.env) ? cascadeSection({ mergeSha, lane: o.lane }, d) : null;
    if (cascade) text = `${text}\n${cascade.lines.join('\n')}`;
    if (!on) lines.push("NOTE builder recheck, not the seat's: seat.builderRecheck is off, so the seat sends LAND DONE (send-word fills TIME)");
    if (ci.note) lines.push(ci.note);
    lines.push(text);
    if (on && o.send) {
      const sent = sendDone(text, { merge8: short(mergeSha), senderLane: o.senderLane, to: cascade?.to }, d);
      // A send that fails after one holder got the word is a partial send: keep everything send-word printed, so the seat can send to the rest.
      if (!sent.ok) return { exitCode: 1, lines: [...lines, `FAIL LAND DONE not sent: ${sent.detail}`, ...blockLines(sent.out), ...blockLines(sent.err)] };
      lines.push(cascade ? 'SENT LAND DONE to the targets of the cascade section' : 'SENT LAND DONE to every holder', ...blockLines(sent.out));
    }
    return { exitCode: 0, lines };
  } catch (err) {
    return { exitCode: 2, lines: [`post-land: ${err.message}`] };
  }
}

/** Command line to options. A bad line throws Error (exit 2). */
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    const value = () => { if (i + 1 >= rest.length) throw new Error(`${a} needs a value`); i += 1; return rest[i]; };
    if (a === '--pr') o.pr = Number(value());
    else if (a === '--lane') o.lane = value();
    else if (a === '--repo') o.repo = value();
    else if (a === '--wait') o.wait = Number(value());
    else if (a === '--sender-lane') o.senderLane = value();
    else if (a === '--send') o.send = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (mode !== 'recheck') throw new Error(`unknown mode ${JSON.stringify(mode)}`);
  if (!Number.isInteger(o.pr) || o.pr < 1) throw new Error('--pr N is required');
  if (!o.lane) throw new Error('--lane is required');
  if (o.wait !== undefined && (!Number.isInteger(o.wait) || o.wait < 0)) throw new Error('--wait takes whole seconds');
  return o;
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) { console.error(`post-land: ${err.message}\n${USAGE}`); process.exit(2); }
  const r = postLand(opts, {});
  for (const l of r.lines) console.log(l);
  process.exit(r.exitCode);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();

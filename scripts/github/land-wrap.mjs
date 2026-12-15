#!/usr/bin/env node
/**
 * land-wrap.mjs: one builder command for a LOW or MID pull request (card land-wrapper-low-mid; throughput plan item 4).
 *
 * Usage: node scripts/github/land-wrap.mjs --pr N --lane L
 *        node scripts/github/land-wrap.mjs --open-runs
 *   --open-runs only reads the run store: exit 0 when no run is open, else exit 1 and one line that names the runs. The land step
 *   calls it right before its sync (card land-sync-reread).
 *
 * In order, and each refusal stops the run:
 *   0 this shell does not stand under .claude/worktrees (it would hold the folder the land removes).
 *   1 the PR is open, and bandOf (review-router.mjs) on its full file list says LOW or MID. The config is main's, never the PR's.
 *   2 the seat's go: the newest land-go row of this lane and PR names the PR head. A push after the go refuses.
 *   3 Dave's Land tap is on record for this head (land-decision.mjs check). The land step checks it again.
 *   4 the run store (run-locks): a live pre-pr or hook-build lock file, or a start row in runs.jsonl with no end row and a live process, means the land
 *     runs with -NoSync (seat rules v27). A run store that cannot be read counts as open. A lane note with a START word only prints a WARN line.
 *   5 the land step (land-pr.ps1). This script never changes it and never passes -IgnoreReview.
 *   6 with sync: post-land.mjs recheck --send, which sends LAND DONE only with seat.builderRecheck on.
 *     with -NoSync: only "merged on GitHub" and "merge on fork/main"; the sync is still pending, so no sync check runs.
 * Exits: 0 done, 1 a refusal or a failed step, 2 usage or an unreadable fact.
 * Test seams: landWrap(opts, deps) takes gh, git, run, readRows, board, config, recheckOn, env, runDir and pidAlive.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bandOf } from './review-router.mjs';
import { readRows } from '../coordination/seat-facts.mjs';
import { builderRecheckOn } from '../coordination/post-land.mjs';
import { defaultDir as runLockDir } from '../coordination/run-lock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const DEFAULT_REPO = 'Rev4nchist/Continuous-Claude-v3';
const USAGE = 'usage: node scripts/github/land-wrap.mjs --pr N --lane L | --open-runs';
const ALLOWED_BANDS = new Set(['LOW', 'MID']);
const FILES_PER_PAGE = 100;
const MAX_FILE_PAGES = 30;
const CI_WAIT_SECONDS = 1200;
const LAND_TIMEOUT_MS = 20 * 60 * 1000;
// A start row older than this is not a run: a crash leaves the row, and Windows gives its pid to another process later.
const RUN_ROW_MAX_MS = 4 * 60 * 60 * 1000;
const KIND_NAMES = { 'pre-pr': 'pre-pr', 'hook-build': 'hook build' };

const short = (sha) => String(sha).slice(0, 8);

class Refused extends Error {}

// ---------- the real reads and children ----------

function primaryRoot() {
  const r = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 && r.stdout.trim() ? path.dirname(r.stdout.trim()) : REPO_ROOT;
}

function realGh(endpoint) {
  const personal = path.join(os.homedir(), '.config', 'gh-personal');
  const env = fs.existsSync(personal) ? { ...process.env, GH_CONFIG_DIR: personal } : process.env;
  const r = spawnSync('gh', ['api', endpoint], { encoding: 'utf8', windowsHide: true, env, maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
  if (r.error || r.status !== 0) throw new Error(`gh api ${endpoint.split('?')[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
  return JSON.parse(r.stdout);
}

function realGit(args) {
  const r = spawnSync('git', args, { cwd: primaryRoot(), encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 });
  if (r.error) throw new Error(`git ${args[0]} failed: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout };
}

/** The router config of main: a pull request cannot lower its own band by editing the config. A failed fetch stops: an old copy can name a lower band. */
function mainConfig(git) {
  if (git(['fetch', 'fork', 'main']).status !== 0) throw new Error('git fetch of fork/main failed, so the router config may be old');
  const r = git(['show', 'refs/remotes/fork/main:review-router.config.json']);
  if (r.status !== 0) throw new Error('review-router.config.json of fork/main cannot be read');
  return JSON.parse(r.stdout);
}

function realBoard() {
  const cli = path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
  const r = spawnSync(process.execPath, [cli, 'board', '--json'], { cwd: primaryRoot(), encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  if (r.error || r.status !== 0) throw new Error('the lane board cannot be read');
  const board = JSON.parse(r.stdout);
  if (!Array.isArray(board?.lanes)) throw new Error('the lane board has no lanes');
  return board;
}

/** The child for each step name. `args` are the step's own arguments. */
function realRun(what, ...rest) {
  const args = rest.flat();
  const root = primaryRoot();
  const node = (file, extra, timeout = 180_000) => spawnSync(process.execPath, [path.join(root, 'scripts', file), ...extra], { cwd: root, encoding: 'utf8', windowsHide: true, timeout });
  if (what === 'tap') return node(path.join('github', 'land-decision.mjs'), ['check', ...args]);
  if (what === 'recheck') return node(path.join('coordination', 'post-land.mjs'), ['recheck', ...args], (CI_WAIT_SECONDS + 300) * 1000);
  if (what === 'send') return node(path.join('coordination', 'send-word.mjs'), args);
  const script = path.join(root, 'scripts', 'github', ['land', 'pr'].join('-') + '.ps1');
  return spawnSync('pwsh', ['-NoProfile', '-File', script, ...args], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: LAND_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
}

// ---------- the gates ----------

function prFiles(gh, repo, pr) {
  const all = [];
  for (let page = 1; page <= MAX_FILE_PAGES; page += 1) {
    const got = gh(`repos/${repo}/pulls/${pr}/files?per_page=${FILES_PER_PAGE}&page=${page}`);
    all.push(...got);
    if (got.length < FILES_PER_PAGE) break;
  }
  return all;
}

function checkBand({ pr, repo }, pull, d) {
  const files = prFiles(d.gh, repo, pr);
  if (!files.length || files.length < pull.changed_files) throw new Refused(`file list is incomplete (read ${files.length} of ${pull.changed_files}), so the risk band is unknown`);
  const band = bandOf(files, d.config(), { labels: (pull.labels ?? []).map((l) => l.name ?? l) })?.band;
  if (!ALLOWED_BANDS.has(band)) throw new Refused(`risk band ${band ?? 'unknown'}: this command lands LOW and MID only`);
  return band;
}

function checkGo({ pr, lane }, head, d) {
  const rows = d.readRows({ kind: 'land-go', lane }, { env: d.env }).map(({ row }) => row).filter((row) => row.facts?.pr === pr);
  if (!rows.length) throw new Refused(`no land-go row for PR ${pr} of lane ${lane}: ask the seat for its go`);
  const newest = rows.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a));
  if (newest.head !== head) throw new Refused(`the newest go names head ${short(newest.head)} and the PR head is ${short(head)} (a push after the go): ask the seat again`);
}

function checkTap({ pr, repo }, head, d) {
  const r = d.run('tap', String(pr), '--repo', repo, '--head', head);
  if (r.status !== 0) throw new Refused(`no Land tap on record for head ${short(head)} (land-decision exit ${r.status})`);
}

const RUN_KINDS = ['PRE-PR', 'HOOK BUILD'];

/**
 * The runs a lane note reports as started and not ended, one entry per kind. A kind is open when its last word is START: the END of one
 * kind closes no START of the other. Text after WAITS ON: or NEXT: is a plan, not a run.
 */
export function openStarts(lanes) {
  return lanes.flatMap((lane) => {
    if (lane.state === 'done') return [];
    const report = String(lane.note ?? '').split(/\b(?:WAITS ON:|NEXT:)/)[0];
    return RUN_KINDS.flatMap((kind) => {
      const last = [...report.matchAll(new RegExp(`\\b${kind} (START|END)\\b`, 'g'))].at(-1);
      return last?.[1] === 'START' ? [{ lane: lane.id, text: report.slice(last.index).split('.')[0].trim() }] : [];
    });
  });
}

/** Signal 0 only asks. EPERM means the process is there and belongs to another user. */
function realPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** The start rows of runs.jsonl with no end row after them, by kind and pid. A pre-pr row has no kind. A torn line is skipped. Throws when the file cannot be read. */
function unendedRows(dir, now) {
  const open = new Map();
  for (const line of fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const kind = row?.kind ?? 'pre-pr';
    if (row?.event === 'start') open.set(`${kind} ${row.pid}`, { kind, pid: row.pid, ts: row.ts, head: row.head });
    else if (row?.event === 'end') open.delete(`${kind} ${row.pid}`);
  }
  return [...open.values()].filter((r) => now - r.ts < RUN_ROW_MAX_MS);
}

// run-lock.mjs names a lock <kind>-<pid>-<start>.lock.
const LOCK_NAME = /^([a-z][a-z-]*?)-(\d+)-[^.]*\.lock$/;
// A lock whose name does not say whose it is holds the sync only while it is this fresh.
const NAMELESS_LOCK_HOLD_MS = 2 * 60 * 1000;

/**
 * The lock files of runs that hold the machine. A queued waiter (phase wait) has not started. run-lock.mjs does not write a new lock
 * in one step, so a file can be read empty or half written (fail closed): then the file name says whose it is, and the run is live while
 * that process is. A kill in the middle of a write leaves such a file for good, and its dead pid does not hold the sync. Only a file that
 * is gone ran to its end. A name that is not <kind>-<pid>-<start>.lock holds the sync while the file is under 2 minutes old.
 */
function lockRuns(dir, now, stat = fs.statSync) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.lock') && f !== 'gate.lock').flatMap((f) => {
    let l = null;
    try {
      l = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return []; // removed between the list and the read: that run ended
    }
    if (typeof l?.kind === 'string' && Number.isInteger(l.pid)) return l.phase === 'wait' ? [] : [{ kind: l.kind, pid: l.pid, head: l.head }];
    const named = LOCK_NAME.exec(f);
    if (named) return KIND_NAMES[named[1]] ? [{ kind: named[1], pid: Number(named[2]) }] : [];
    // Only a missing file ended. A stat that fails for another reason (EACCES, EBUSY) has not shown the lock is stale: it holds.
    try { return now - stat(path.join(dir, f)).mtimeMs < NAMELESS_LOCK_HOLD_MS ? [{ unread: f }] : []; } catch (err) { return err.code === 'ENOENT' ? [] : [{ unread: f }]; }
  });
}

/** The pre-pr and hook-build runs that are open now, one per kind and pid. Read only: it sweeps nothing. */
export function openRuns({ dir, pidAlive = realPidAlive, now = Date.now(), stat }) {
  const all = [...unendedRows(dir, now), ...lockRuns(dir, now, stat)].filter((r) => r.unread || (KIND_NAMES[r.kind] && pidAlive(r.pid)));
  return [...new Map(all.map((r) => [r.unread ?? `${r.kind} ${r.pid}`, r.unread ? { unread: r.unread } : { kind: r.kind, pid: r.pid, head: r.head }])).values()];
}

/** The lane notes only warn: a note stays at START after a failed run until its holder writes it again. */
function noteWarnings(d) {
  try {
    return openStarts(d.board().lanes).map((o) => `WARN a lane note still says ${o.text} (lane ${o.lane}). The run store decides.`);
  } catch (err) {
    return [`WARN the lane board cannot be read (${String(err.message).split('\n')[0]}). The run store decides.`];
  }
}

/** A head from the run store goes to the output: keep letters and digits only, so a planted newline or escape cannot reshape the line. */
const cleanHead = (head) => String(head ?? '').replace(/[^0-9A-Za-z]/g, '').slice(0, 12) || 'not named';

/**
 * null when no run is open; else why the land must not sync. `text` is for the output. `word` is for the sent message and holds no pid and no sha:
 * send-word.mjs refuses a long digit run.
 */
function syncHold(d) {
  try {
    const open = openRuns({ dir: d.runDir, pidAlive: d.pidAlive });
    if (!open.length) return null;
    return {
      text: open.map((o) => (o.unread ? `unreadable lock file ${o.unread}` : `${KIND_NAMES[o.kind]} pid ${o.pid} head ${cleanHead(o.head)}`)).join('; '),
      word: [...new Set(open.map((o) => (o.unread ? 'unreadable lock file' : `open ${KIND_NAMES[o.kind]} run`)))].join('; '),
    };
  } catch (err) {
    return { text: `the run store cannot be read (${String(err.code ?? err.message).split('\n')[0]})`, word: 'the run store cannot be read' };
  }
}

// ---------- after the land ----------

const outputOf = (r) => String(r.stdout ?? '').split(/\r?\n/).filter(Boolean);

function fullRecheck({ pr, lane, repo }, d) {
  const r = d.run('recheck', '--pr', String(pr), '--lane', lane, '--repo', repo, '--wait', String(CI_WAIT_SECONDS), '--send');
  return { ok: r.status === 0, lines: outputOf(r) };
}

function sendWord(text, lane, mergeSha, d) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-wrap-'));
  try {
    const file = path.join(dir, 'word.txt');
    fs.writeFileSync(file, text);
    const log = path.join(primaryRoot(), '.claudedocs', 'coordination', 'milestones', 're-program.md');
    return d.run('send', '--file', file, '--to', 'holders', '--lane', 're-program', '--log', log, '--kind', 'LAND-DONE', '--head', short(mergeSha));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** The -NoSync recheck: the merge is real and is on fork/main. The sync checks wait for SYNC NOW. */
function partialRecheck({ pr, lane }, mergeSha, hold, d) {
  const failed = (why) => ({ ok: false, lines: [`FAIL partial recheck PR ${pr}: ${why}. No LAND DONE.`] });
  // The merge is done, so nothing here may throw out of this function: the land lines must stay in the output.
  try {
    if (d.git(['fetch', 'fork']).status !== 0) return { ...failed(`git fetch failed after the merge ${short(mergeSha)}`), exitCode: 2 };
    if (d.git(['merge-base', '--is-ancestor', mergeSha, 'refs/remotes/fork/main']).status !== 0) return failed(`${short(mergeSha)} is not on fork/main`);
  } catch (err) {
    return { ...failed(`${String(err.message).split('\n')[0]} after the merge ${short(mergeSha)}`), exitCode: 2 };
  }
  // send-word.mjs fills TIME from its own clock read and refuses a word without it. The sha is named by its last two characters:
  // the listed-id scan reads any run of three or more digits, inside a sha too.
  const done = `LAND DONE PR ${pr} lane ${lane} at TIME: merge sha ends in ${mergeSha.slice(-2)}, merged and on fork/main. NOT synced: SYNC NOW pending (${hold.word}). Main CI not read.`;
  const lines = [`PASS partial recheck PR ${pr}: merged, ${short(mergeSha)} on fork/main`, `SYNC NOW pending, open: ${hold.text}`, done,
    `After the run ends: sync from main, then node scripts/coordination/post-land.mjs recheck --pr ${pr} --lane ${lane}`];
  if (!d.recheckOn(d.env)) return { ok: true, lines: [...lines, 'NOTE seat.builderRecheck is off: the seat sends LAND DONE'] };
  const sent = sendWord(done, lane, mergeSha, d);
  // send-word prints the filled word on stdout and the SendMessage line for the receivers on stderr: both go to the builder.
  const said = [...outputOf(sent), ...String(sent.stderr ?? '').split(/\r?\n/).filter(Boolean)];
  return { ok: sent.status === 0, lines: [...lines, ...said, sent.status === 0 ? 'SENT LAND DONE to every holder' : `FAIL LAND DONE not sent (send-word exit ${sent.status})`] };
}

/**
 * land-pr.ps1 takes no head argument and stays unchanged, so the head is read again just before it runs, and the merged head is compared after.
 * The tap check inside land-pr.ps1 binds the head too; the seat go is the fact only this command holds.
 */
function landAndRecheck(o, d, head) {
  const warnings = noteWarnings(d);
  const hold = syncHold(d);
  const now = d.gh(`repos/${o.repo}/pulls/${o.pr}`).head.sha;
  if (now !== head) throw new Refused(`the PR head moved from ${short(head)} to ${short(now)} after the go and tap were checked: ask the seat again`);
  const land = d.run('land', '-Pr', String(o.pr), ...(hold ? ['-NoSync'] : []));
  const lines = [...warnings, ...outputOf(land)];
  let after;
  try {
    after = d.gh(`repos/${o.repo}/pulls/${o.pr}`);
  } catch (err) {
    return { exitCode: 2, lines: [...lines, `FAIL the read of PR ${o.pr} failed after the land step (exit ${land.status}): ${String(err.message).split('\n')[0]}. The PR may have merged. Check: node scripts/coordination/post-land.mjs recheck --pr ${o.pr} --lane ${o.lane}`] };
  }
  if (!after.merged) return { exitCode: 1, lines: [...lines, `FAIL PR ${o.pr} is not merged (land exit ${land.status}). Nothing more runs.`] };
  if (after.head.sha !== head) {
    return { exitCode: 1, lines: [...lines, `FAIL PR ${o.pr} merged head ${short(after.head.sha)} is not the checked head ${short(head)}: the go and tap named ${short(head)}. No LAND DONE. Read the merge ${short(after.merge_commit_sha)} and tell the seat.`] };
  }
  // The land step re-reads the open runs right before its own sync (card land-sync-reread). A hold it made is the same state as a -NoSync land.
  // Only the land step's own lines count: a lane note warning in `lines` can say anything, and a failed land must never read as a hold.
  const heldByLand = !hold && land.status !== 0 && outputOf(land).some((l) => /^SYNC NOW pending:/.test(l.trim()));
  const holdNow = hold ?? (heldByLand ? (syncHold(d) ?? { text: 'the land step held the sync', word: 'sync held by the land step' }) : null);
  const check = holdNow ? partialRecheck(o, after.merge_commit_sha, holdNow, d) : fullRecheck(o, d);
  if (land.status !== 0 && !heldByLand) lines.push(`WARN the land step exited ${land.status} after the merge: read its lines above`);
  return { exitCode: check.exitCode ?? (check.ok && (land.status === 0 || heldByLand) ? 0 : 1), lines: [...lines, ...check.lines] };
}

/** { exitCode, lines }. opts: { pr, lane, repo }. */
export function landWrap(opts, deps = {}) {
  const o = { repo: DEFAULT_REPO, ...opts };
  const d = { gh: realGh, git: realGit, run: realRun, readRows, board: realBoard, recheckOn: builderRecheckOn, env: process.env, runDir: runLockDir(), pidAlive: realPidAlive, ...deps };
  d.config ??= () => mainConfig(d.git);
  try {
    const pull = d.gh(`repos/${o.repo}/pulls/${o.pr}`);
    if (pull.merged || pull.state !== 'open') throw new Refused(`PR ${o.pr} is not open`);
    const band = checkBand(o, pull, d);
    checkGo(o, pull.head.sha, d);
    checkTap(o, pull.head.sha, d);
    const result = landAndRecheck(o, d, pull.head.sha);
    return { ...result, lines: [`land-wrap PR ${o.pr}: band ${band}, go and tap hold for head ${short(pull.head.sha)}`, ...result.lines] };
  } catch (err) {
    if (err instanceof Refused) return { exitCode: 1, lines: [`REFUSED PR ${o.pr}: ${err.message}. Nothing was landed.`] };
    return { exitCode: 2, lines: [`land-wrap: ${err.message}`] };
  }
}

/** Only --pr and --lane. There is no flag to skip a gate. */
export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--pr') o.pr = Number(argv[i + 1]);
    else if (argv[i] === '--lane') o.lane = argv[i + 1];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(o.pr) || o.pr < 1) throw new Error('--pr N is required');
  if (!o.lane) throw new Error('--lane is required');
  return o;
}

/**
 * Card land-held-defer: true when `cwd` is inside a .claude/worktrees folder. A shell that stands in a worktree holds that folder on Windows,
 * so the land step cannot remove it. This catches only the foreground shell: a convenience, not a proof (the land step probes the hold itself).
 */
export function insideWorktrees(cwd) {
  return /[\\/]\.claude[\\/]worktrees([\\/]|$)/i.test(path.resolve(cwd));
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === '--open-runs') {
    const hold = syncHold({ runDir: runLockDir(), pidAlive: realPidAlive });
    console.log(hold ? hold.text : 'no open run');
    process.exit(hold ? 1 : 0);
  }
  let opts;
  try { opts = parseArgs(argv); } catch (err) { console.error(`land-wrap: ${err.message}\n${USAGE}`); process.exit(2); }
  if (insideWorktrees(process.cwd())) {
    console.log(`REFUSED PR ${opts.pr}: this shell stands inside ${process.cwd()} (under .claude/worktrees), which holds that folder open. cd to the primary checkout first, then run again. Nothing was landed.`);
    process.exit(1);
  }
  const r = landWrap(opts);
  for (const line of r.lines) console.log(line);
  process.exit(r.exitCode);
}

// Real paths, as run-lock.mjs compares them: a junction in the path must not turn the entry into a silent no-op that exits 0.
const isEntry = () => {
  try { return fs.realpathSync(process.argv[1]).toLowerCase() === fs.realpathSync(fileURLToPath(import.meta.url)).toLowerCase(); } catch { return false; }
};
if (process.argv[1] && isEntry()) main();

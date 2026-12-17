#!/usr/bin/env node
/**
 * land-word.mjs: the seat's pre-land read and the land words, as code (card coord-seat-land-tail, plan .claudedocs/coordination/seat-scale/plan-v2.md).
 *
 * Why: a scratchpad script did both reads. It took the head as typed text, typed policy text into the word, read one page of check-runs and no
 * commit status. This tool reads the facts and renders the text from files in words/.
 *
 * Usage:
 *   land-word.mjs precheck --pr N --lane L [--repo o/r]
 *       PASS only when: the PR is open and not merged; its head is a GO head of lane L (a go or go-kept row in the seat facts store); mergeable_state is
 *       clean; every check-run of the head (all pages, per_page 100) is completed with success or skipped; the combined commit status is success, or
 *       has no statuses at all; and the review:none pick check (land-none-check.mjs, a child) holds for an open PR: its exit 1 is a cause, any other
 *       non-zero exit fails closed. It writes a land-precheck row (PASS or FAIL). A PR that gh cannot read is exit 2 and writes no row.
 *   land-word.mjs word --pr N --lane L [--pr M --lane K ...] [--repo o/r] [--sender-lane ID]
 *       One action for several READY PRs: a precheck for each, then words/land-word.txt to the owner of the lane (send-word, owner-of). A PR that
 *       fails its precheck gets no word and is named. Exit 1 when any PR failed.
 *   land-word.mjs go --pr N --lane L [--to NAME ...] [--self] [--ignore-review] [--repo o/r] [--sender-lane ID]
 *       A fresh precheck, then a Land tap on record for this head (land-decision.mjs check, run as a child), then no land in flight (a live land lock,
 *       or a land-go row with no land-recheck row for its head). Else FAIL, or WAIT (exit 3) naming the land in flight. It sends words/land-go.txt
 *       and writes a land-go row. The go text holds the retry rule: wait 60 s and try again, at most three times, on "another land is in progress".
 *       That is safe because the tap is used only after a merge.
 *       --self is the builder's own go. It needs the flag seat.builderSelfGo, exactly true in seat-flags.json (off: WARN, nothing sent, exit 0), and it
 *       never covers a land with -IgnoreReview: that always needs the seat go.
 * Exits: 0 ok (or WARN), 1 a FAIL or a failed send, 2 usage or an unreadable fact, 3 WAIT.
 * It never merges, pushes or writes a tap. It reads GitHub and git only, and runs land-decision.mjs, send-word.mjs and
 * land-none-check.mjs (which fetches the base branch) as child processes.
 *
 * Test seams, read ONLY when LAND_WORD_ALLOW_ENV is exactly "1": LAND_WORD_LOCK (the land lock path), LAND_WORD_FLAGS (stands in for seat-flags.json).
 * landWord(opts, deps) takes the gh function, the child runner, the env and the clock as deps. The seat facts store has its own seams.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readRows, writeRow } from './seat-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const DEFAULT_REPO = 'Rev4nchist/Continuous-Claude-v3';
const USAGE = 'usage: node scripts/coordination/land-word.mjs <precheck|word|go> --pr N --lane L [--pr M --lane K ...] [--to NAME ...] [--self] [--ignore-review] [--repo o/r] [--sender-lane ID]';
const GOOD_RUN = new Set(['success', 'skipped']);
const PER_PAGE = 100;
const MAX_PAGES = 30;
const IN_FLIGHT_MS = 30 * 60 * 1000;
const MILESTONE_LOG = path.join('.claudedocs', 'coordination', 'milestones', 're-program.md');

class Unreadable extends Error {}

const seam = (env, name) => (env.LAND_WORD_ALLOW_ENV === '1' ? env[name] || '' : '');
const lockPath = (env) => seam(env, 'LAND_WORD_LOCK') || env.CCV3_LAND_LOCK || path.join(os.homedir(), '.claude', 'state', 'land.lock');
const flagsPath = (env) => seam(env, 'LAND_WORD_FLAGS') || path.join(os.homedir(), '.claude', 'state', 'seat-flags.json');
const runLocksDir = (env) => seam(env, 'LAND_WORD_RUN_LOCKS') || env.RUN_LOCK_DIR || path.join(os.homedir(), '.claude', 'state', 'run-locks');

/** True when a process with this pid runs. EPERM means it runs under another user. A pid that is not a whole number is not checked: the caller fails closed. */
function pidRuns(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** seat.<name> from seat-flags.json: off unless the file says exactly true. */
export function seatFlag(name, env = process.env) {
  try { return JSON.parse(fs.readFileSync(flagsPath(env), 'utf8'))?.seat?.[name] === true; } catch { return false; }
}

/** The real gh: one `gh api` call, parsed. A failure throws Unreadable with the first line of stderr. */
function realGh(endpoint) {
  const personal = path.join(os.homedir(), '.config', 'gh-personal');
  const env = fs.existsSync(personal) ? { ...process.env, GH_CONFIG_DIR: personal } : process.env;
  const r = spawnSync('gh', ['api', endpoint], { encoding: 'utf8', windowsHide: true, env, maxBuffer: 32 * 1024 * 1024, timeout: 60_000 });
  if (r.error || r.status !== 0) throw new Unreadable(`gh api ${endpoint.split('?')[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
  return JSON.parse(r.stdout);
}

const realRun = (file, args) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });

const short = (sha) => String(sha).slice(0, 8);

/** All check-runs of a head, every page: { runs, total }. The loop stops at the total or an empty page; runs shorter than total is an incomplete read. */
export function allCheckRuns(gh, repo, head) {
  const runs = [];
  let total = 0;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = gh(`repos/${repo}/commits/${head}/check-runs?per_page=${PER_PAGE}&page=${page}`);
    const got = body.check_runs ?? [];
    total = body.total_count ?? 0;
    runs.push(...got);
    if (!got.length || runs.length >= total) break;
  }
  return { runs, total };
}

/**
 * The CI facts of a head, shared with post-land.mjs: { hard, running }. hard: causes that never clear by waiting (a completed failure, a check-run
 * list shorter than total_count, a failed commit status). A missing run could be a failing one, so an incomplete list fails closed (seat ruling).
 * running: causes that clear when a check ends (a run not completed, a pending commit status that has statuses).
 */
export function ciFacts(gh, repo, head) {
  const { runs, total } = allCheckRuns(gh, repo, head);
  const hard = [];
  const running = [];
  if (runs.length < total) hard.push(`check-run list is incomplete (read ${runs.length} of ${total})`);
  for (const run of runs) {
    if (run.status !== 'completed') running.push(`check-run ${run.name} is still ${run.status}`);
    else if (!GOOD_RUN.has(run.conclusion)) hard.push(`check-run ${run.name} concluded ${run.conclusion}`);
  }
  const status = gh(`repos/${repo}/commits/${head}/status`);
  if (status.total_count !== 0 && status.state === 'pending') running.push('commit status is pending');
  else if (status.total_count !== 0 && status.state !== 'success') hard.push(`commit status is ${status.state}`);
  return { runs, hard, running, statuses: status.total_count ?? 0 };
}

const isGoHead = (env, lane, head) => ['go', 'go-kept'].some((kind) => readRows({ kind, lane, head }, { env }).length > 0);

/**
 * The review:none pick check, run before the Land tap (card land-precheck-none-pick). It ran only inside the land step, so a stale or missing pick
 * stopped a land after Dave had tapped. It spawns the land-none-check.mjs entry and never imports its core: the entry checks the band code against
 * the base before any of it loads. The entry decides the band: below HIGH it needs no record and exits 0. Gate D of the land step stays.
 * Returns a cause text, or null. Exit 1 is a refusal; every other non-zero exit (2, a spawn that died) fails closed.
 */
function nonePickCause({ pr, repo, head }, deps) {
  const args = [String(pr), '--repo', repo, '--head', head];
  // A PR of another repo has the app's base branch; the band code lives on CCv3's main.
  if (repo.toLowerCase() !== DEFAULT_REPO.toLowerCase()) args.push('--band-base', 'main');
  // The entry of the primary checkout, which runs main: a card worktree behind main would be refused for its own band code.
  const r = deps.run(path.join(primaryRoot(), 'scripts', 'github', 'land-none-check.mjs'), args);
  if (r.status === 0) return null;
  const said = [r.stdout, r.stderr].join('\n').split(/\r?\n/).find((l) => l.trim())?.trim() ?? 'no output';
  // Exit 1 is also what node gives for a crash: only the REFUSED line is a refusal.
  if (r.status !== 1 || !said.startsWith('REFUSED:')) return `review:none pick check could not decide (exit ${r.status}): ${said}`;
  const remedy = said.includes('band code differs')
    ? 'Bring the primary checkout of main up to date with fork/main, then run the precheck again; a new pick does not clear this'
    : 'The builder calls pr_checkpoint for this head, then the precheck runs again';
  return `review:none pick check refused: ${said}. ${remedy}`;
}

/**
 * The causes (a list of short texts) that stop a land for this pull, read from GitHub: empty means every fact holds. With the
 * seat waiver (go --ignore-review) the pick check goes to `warns`: land-pr -IgnoreReview only warns on it too.
 */
function causesOf({ pull, pr, lane, repo, ignoreReview, warns }, deps) {
  const { gh, env } = deps;
  if (pull.merged) return [`PR ${pr} is already merged`];
  if (pull.state !== 'open') return [`PR ${pr} is not open (${pull.state})`];
  const head = pull.head.sha;
  const causes = [];
  if (!isGoHead(env, lane, head)) causes.push(`head ${short(head)} is not a GO head for lane ${lane} (no go or go-kept row)`);
  if (pull.mergeable_state !== 'clean') causes.push(`mergeable_state is ${pull.mergeable_state}, not clean`);
  const ci = ciFacts(gh, repo, head);
  causes.push(...ci.hard, ...ci.running);
  const pick = nonePickCause({ pr, repo, head }, deps);
  if (pick) (ignoreReview ? warns : causes).push(pick);
  return causes;
}

/** { ok, head, causes, lines }: one precheck, and its land-precheck row. Throws Unreadable when gh cannot answer. */
export function precheck({ pr, lane, repo, ignoreReview = false }, deps) {
  const { gh, env } = deps;
  const pull = gh(`repos/${repo}/pulls/${pr}`);
  const head = pull.head.sha;
  const warns = [];
  const causes = causesOf({ pull, pr, lane, repo, ignoreReview, warns }, deps);
  const ok = causes.length === 0;
  writeRow({ kind: 'land-precheck', lane, head, files: [], result: ok ? 'PASS' : 'FAIL', facts: { pr, causes, warns }, writer: `land-word precheck PR ${pr}` }, { env, now: deps.now().toISOString() });
  const lines = ok ? [`PASS precheck PR ${pr} at head ${short(head)} (lane ${lane})`] : [`FAIL precheck PR ${pr}: ${causes.join('; ')}`];
  lines.push(...warns.map((w) => `WARN ${w}`));
  return { ok, head, causes, lines };
}

/** The text of a word file with its {PR}, {HEAD8} and {LANE} fields filled. TIME stays: send-word fills it from one clock read. */
function renderWord(name, fields) {
  const file = path.join(HERE, 'words', name);
  // The tree mixes CRLF and LF: the sent text never carries a carriage return or a trailing newline.
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().replace(/\{(PR|HEAD8|LANE|NOSYNC|NOSYNCNOTE)\}/g, (_, k) => String(fields[k] ?? ''));
}

/** The primary checkout: the milestone log lives there, not in a worktree. */
function primaryRoot() {
  const r = spawnSync('git', ['-C', REPO_ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common ? path.dirname(common) : REPO_ROOT;
}

const milestoneLog = (env) => seam(env, 'LAND_WORD_LOG') || path.join(primaryRoot(), MILESTONE_LOG);

/** The send-word text block (marker line and text), kept whole: the seat pastes it into SendMessage for an idle builder. */
const blockLines = (out) => String(out ?? '').split(/\r?\n/).filter((l, i, all) => l !== '' || i < all.length - 1);

/**
 * Sends one text through send-word.mjs (a child), with --log and --kind so the word writes its GATE line from the same clock read.
 * Returns { ok, detail, out }: out is the stdout of send-word (the text block).
 */
function sendText(text, { to, lane, senderLane, kind, head }, deps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-word-send-'));
  try {
    const file = path.join(dir, 'word.txt');
    fs.writeFileSync(file, text);
    const receivers = to?.length ? to.flatMap((n) => ['--to', n]) : ['--to', 'owner-of', lane];
    const gate = ['--log', milestoneLog(deps.env), '--kind', kind, '--head', head];
    const r = deps.run(path.join(HERE, 'send-word.mjs'), ['--file', file, ...receivers, '--lane', senderLane || 're-program', ...gate]);
    return { ok: r.status === 0, detail: `send-word exit ${r.status}${r.stderr ? `: ${String(r.stderr).split('\n')[0]}` : ''}`, out: r.stdout };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * The land in flight, as text, or null: a live land lock first, then a land-go row that blocks. A land-go row blocks only when ALL hold: its head has
 * no land-recheck row, it is under 30 minutes old, and its PR is still open and not merged on GitHub (seat ruling): a land that failed or finished
 * never blocks a later go for ever.
 */
function landInFlight(deps, pr, head, repo, notes = []) {
  const lock = lockPath(deps.env);
  if (fs.existsSync(lock)) {
    let who = '';
    try {
      const l = JSON.parse(fs.readFileSync(lock, 'utf8'));
      // A land lock of THIS machine whose pid is gone is a land that was stopped: it holds nothing (card land-word-nosync). Any other lock keeps the wait:
      // another machine, no pid or an unreadable file cannot be checked, so the check fails closed.
      if (Number.isInteger(l.pid) && l.pid > 0 && String(l.host ?? '').toLowerCase() === os.hostname().toLowerCase() && !deps.alive(l.pid)) {
        notes.push(`NOTE the land lock of PR ${l.pr ?? '?'} (pid ${l.pid}) is not running: a stopped land, so it is not a land in flight`);
      } else who = ` (PR ${l.pr ?? '?'}, ${l.who ?? 'unknown'})`;
    } catch { who = ' (lock file present)'; }
    if (who) return `another land is in flight${who}`;
  }
  const rechecked = new Set(readRows({ kind: 'land-recheck' }, { env: deps.env }).map(({ row }) => row.head));
  const blocks = (row) => {
    if (rechecked.has(row.head) || row.head === head || row.facts?.pr === pr) return false;
    if (!(deps.now().getTime() - Date.parse(row.at) <= IN_FLIGHT_MS)) return false;
    const other = deps.gh(`repos/${repo}/pulls/${row.facts?.pr}`);
    return other.state === 'open' && !other.merged;
  };
  const open = readRows({ kind: 'land-go' }, { env: deps.env }).map(({ row }) => row).find(blocks);
  return open ? `another land is in flight (PR ${open.facts?.pr ?? '?'}, a land-go row under 30 minutes old with no land-recheck row)` : null;
}

/**
 * The run locks held now, as a count (card land-word-nosync). A pre-pr or build run holds one file `*.lock` in the run-lock store. A file whose pid runs,
 * and a file that cannot be read, count as held: -NoSync is the safe side, it only moves the sync to the seat's SYNC NOW. No store folder means none.
 * A wait record (phase "wait") is not a run and counts for none.
 */
function heldRunLocks(deps) {
  const dir = runLocksDir(deps.env);
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.lock')); } catch { return 0; }
  let held = 0;
  for (const n of names) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      // A pre-pr --wait-lock waiter holds a record, phase "wait", under the name of its future lock. It runs nothing and holds no place, so it must not stop a land's sync (counsel E1).
      if (rec.phase === 'wait') continue;
      if (!Number.isInteger(rec.pid) || rec.pid < 1 || deps.alive(rec.pid)) held += 1;
    } catch { held += 1; }
  }
  return held;
}

function tapOnRecord({ pr, repo, head }, deps) {
  const r = deps.run(path.join(REPO_ROOT, 'scripts', 'github', 'land-decision.mjs'), ['check', String(pr), '--repo', repo, '--head', head]);
  return r.status;
}

function goMode(o, deps) {
  const { pr, lane, repo } = o;
  if (o.self && !seatFlag('builderSelfGo', deps.env)) return { exitCode: 0, lines: ['WARN go --self: seat.builderSelfGo is off; nothing sent (the seat sends the go)'] };
  if (o.self && o.ignoreReview) return { exitCode: 1, lines: [`FAIL go --self: a land with -IgnoreReview always needs the seat go`] };
  const pre = precheck({ pr, lane, repo, ignoreReview: Boolean(o.ignoreReview) }, deps);
  if (!pre.ok) return { exitCode: 1, lines: pre.lines };
  const warned = pre.lines.filter((l) => l.startsWith('WARN '));
  const tap = tapOnRecord({ pr, repo, head: pre.head }, deps);
  if (tap === 2) throw new Unreadable('land-decision check could not read the tap store');
  if (tap !== 0) return { exitCode: 1, lines: [`FAIL go PR ${pr}: no Land tap on record for this head ${short(pre.head)}`, ...warned] };
  const lockNotes = [];
  const flight = landInFlight(deps, pr, pre.head, repo, lockNotes);
  if (flight) return { exitCode: 3, lines: [`WAIT go PR ${pr}: ${flight}`, ...warned] };
  warned.push(...lockNotes);
  const held = heldRunLocks(deps);
  // The row goes first: the go is given once the precheck and the tap pass, so a failed send must still show a land in flight (card coord-word-receiver-fix).
  writeRow({ kind: 'land-go', lane, head: pre.head, files: [], result: 'PASS', facts: { pr }, writer: `land-word go PR ${pr}` }, { env: deps.env, now: deps.now().toISOString() });
  const goText = renderWord('land-go.txt', { PR: pr, HEAD8: short(pre.head), LANE: lane, NOSYNC: held ? ' -NoSync' : '', NOSYNCNOTE: held ? ` ${held} run lock${held === 1 ? ' is' : 's are'} held, so the land skips the sync (-NoSync): the seat sends SYNC NOW after the runs END.` : '' });
  if (held) warned.push(`NOTE ${held} run lock${held === 1 ? '' : 's'} held: the go text says -NoSync`);
  const sent = sendText(goText, { ...o, kind: 'GO', head: pre.head }, deps);
  if (!sent.ok) {
    const block = blockLines(sent.out);
    // Only a text that send-word itself printed (it passed the scan) goes out. A refusal, such as a scan stop, never prints the raw text: that would route around the scan.
    if (block.length) return { exitCode: 1, lines: [`SEND FAILED go PR ${pr}: ${sent.detail}. The land-go row is written. Send the go text by SendMessage.`, ...warned, ...block] };
    return { exitCode: 1, lines: [`SEND REFUSED go PR ${pr}: ${sent.detail}. The land-go row is written. No go text: the seat writes the go by hand.`, ...warned] };
  }
  return { exitCode: 0, lines: [`PASS go PR ${pr}: the go was sent for head ${short(pre.head)}`, ...warned, ...blockLines(sent.out)] };
}

/** One PR of a word action: its lines and its result ('ok', 'failed'). A read error is the caller's: it becomes that PR's UNREADABLE line only. */
function wordOne(item, o, deps) {
  const pre = precheck({ pr: item.pr, lane: item.lane, repo: o.repo }, deps);
  if (!pre.ok) return { failed: true, lines: [`PR ${item.pr}: FAIL ${pre.causes.join('; ')}`] };
  const sent = sendText(renderWord('land-word.txt', { PR: item.pr, HEAD8: short(pre.head), LANE: item.lane }), { lane: item.lane, senderLane: o.senderLane, kind: 'LAND-WORD', head: pre.head }, deps);
  return { failed: !sent.ok, lines: [`PR ${item.pr}: ${sent.ok ? 'PASS word sent' : `FAIL ${sent.detail}`}`, ...(sent.ok ? blockLines(sent.out) : [])] };
}

/**
 * One action for several PRs. A failed read of one PR is that PR's UNREADABLE line (exit 2 at the end): the text blocks of the PRs sent before it
 * are kept, and the PRs after it still go (seat ruling, CLI run 1 minor on part 1).
 */
function wordMode(o, deps) {
  const lines = [];
  let failed = false;
  let unreadable = false;
  for (const item of o.items) {
    try {
      const one = wordOne(item, o, deps);
      failed = failed || one.failed;
      lines.push(...one.lines);
    } catch (err) {
      unreadable = true;
      lines.push(`PR ${item.pr}: UNREADABLE ${err.message}`);
    }
  }
  return { exitCode: unreadable ? 2 : failed ? 1 : 0, lines };
}

/** { exitCode, lines }. opts: { mode, pr, lane, repo, to, self, ignoreReview, senderLane, items }. deps: { gh, run, env, now }. */
export function landWord(opts, deps) {
  const o = { repo: DEFAULT_REPO, ...opts };
  const d = { gh: realGh, run: realRun, env: process.env, now: () => new Date(), alive: pidRuns, ...deps };
  try {
    if (o.mode === 'precheck') { const p = precheck({ pr: o.pr, lane: o.lane, repo: o.repo }, d); return { exitCode: p.ok ? 0 : 1, lines: p.lines }; }
    if (o.mode === 'go') return goMode(o, d);
    if (o.mode === 'word') return wordMode(o, d);
    return { exitCode: 2, lines: [`land-word: unknown mode ${JSON.stringify(o.mode)}`, USAGE] };
  } catch (err) {
    return { exitCode: 2, lines: [`land-word: ${err.message}`] };
  }
}

/** Command line to options. A bad line throws Error (exit 2). --pr and --lane pair up in order. */
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const o = { mode, to: [], items: [] };
  const prs = [];
  const lanes = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    const value = () => { if (i + 1 >= rest.length) throw new Error(`${a} needs a value`); i += 1; return rest[i]; };
    if (a === '--pr') prs.push(Number(value()));
    else if (a === '--lane') lanes.push(value());
    else if (a === '--repo') o.repo = value();
    else if (a === '--to') o.to.push(value());
    else if (a === '--sender-lane') o.senderLane = value();
    else if (a === '--self') o.self = true;
    else if (a === '--ignore-review') o.ignoreReview = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!['precheck', 'word', 'go'].includes(mode)) throw new Error(`unknown mode ${JSON.stringify(mode)}`);
  if (!prs.length || prs.some((n) => !Number.isInteger(n) || n < 1)) throw new Error('--pr N is required');
  if (lanes.length !== prs.length) throw new Error('each --pr needs one --lane');
  if (mode !== 'word' && prs.length !== 1) throw new Error(`${mode} takes one --pr`);
  if (o.ignoreReview && mode !== 'go') throw new Error('--ignore-review is a go option only');
  if (o.repo !== undefined && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(o.repo)) throw new Error('--repo must be owner/name');
  o.pr = prs[0];
  o.lane = lanes[0];
  o.items = prs.map((pr, i) => ({ pr, lane: lanes[i] }));
  return o;
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) { console.error(`land-word: ${err.message}\n${USAGE}`); process.exit(2); }
  const r = landWord(opts, {});
  for (const l of r.lines) console.log(l);
  process.exit(r.exitCode);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();

#!/usr/bin/env node
/**
 * seat-facts.mjs: the seat facts store and the GO row (card coord-seat-go-row, plan .claudedocs/coordination/seat-scale/plan-v2.md section 3).
 *
 * Why: no code stored the GO head. The seat typed it into a scratchpad helper, and a head after two merges of main failed V7.10, because
 * v710-check takes the GO head as the first parent. Nine sessions write rows at the same time, so one append-only file would tear.
 *
 * Store: ~/.claude/state/seat-facts/rows/ (seam SEAT_FACTS_DIR). One JSON file per row, written to a temp file and renamed (the run-lock.mjs pattern).
 *   Row: { schema, kind, lane, head (40 hex), files[], result (PASS|FAIL|WARN), facts{}, writer, at (ISO), script, digest }.
 *   digest: sha256 over the canonical JSON of every other field. A digest catches drift and typing errors, not forgery: any session that can write
 *   the folder can write a row with a right digest. Only kind "go" is limited, to the holder of lane re-program. Kinds are an open list.
 *   go-kept rows are written by check-go (any session). Their facts name the anchor go row, the previous kept head and the way (v7.10 or next-commit).
 *   The store is cooperative, like the lane board: any session can write a row file by hand, and the exported writeRow does not test the holder
 *   (only the go verb does). Rule V7.8 rests on the seat and the builders using the verbs, not on this file keeping a forger out.
 *
 * Verbs (a bare command, run in the checkout that holds the heads; go and check-go take --repo <folder>: a factory app repo whose heads the
 * CCv3 checkout does not have. The seat check still reads the CCv3 board):
 *   go --lane L --head <40 hex> --files a,b [--repo <folder>] [--next-files x,y --next-max-lines N] [--allow-control-plane]
 *       The seat records GO for a head and the exact card files. Exit 4 for a session that does not hold re-program (nothing written).
 *       --files must equal the card diff, fork/main...<head> of that checkout (card seat-approval-checks): else exit 1 with the missing
 *       and the extra names. Exit 2 with no fork/main ref. --next-files are files of a later commit and stay outside the compare.
 *       A go row names no next files by default. --next-files needs --next-max-lines. A control-plane or critical file in --next-files is
 *       refused (exit 3) without --allow-control-plane. So is a non-test file of TRUST_BOUNDARY (review-router.mjs), the code list that raises the band.
 *   check-go --lane L --head <40 hex>
 *       GO HELD (a go row for the head), GO KEPT <via> (a go-kept row, or a new one written now) or NO GO with the cause (exit 1).
 *       It walks the first-parent line from the head and starts at the first commit that holds a row (a go row over a go-kept row, the newest of
 *       its kind): a late row at an older head never overrides a re-GO, and a row at a lost head or on a side branch is never asked about. A merge
 *       must pass v710Check against the previous kept head with the files of the go row plus its next files; a git error inside v710Check is exit 2.
 *       The next-commit diffs do not detect renames (a moved control-plane file is a delete and an add). Git runs from the top of the checkout.
 *       A next commit never covers review-router.config.json, seat-facts.mjs or v710-check.mjs, whatever the config lists say. Control-plane
 *       matches ignore letter case and backslashes. The unknown-head exit is 2 from the command line (the head is checked first) and NO GO from checkGo. One commit after a kept head is kept only when the go row named next files and a line
 *       limit, the commit stays inside them and the limit, and it touches no control-plane or critical file (the go row's allow flag never covers
 *       a kept commit). One next-commit keep per go row: when a next-commit row of the same anchor is already an ancestor, the next plain commit
 *       is NO GO ("the go row allows one next commit"); a merge of main on top is still kept by V7.10. A new go row starts a new allowance.
 *       A go-kept row counts only with its anchor: the anchor go row must exist, pass its digest and match the lane.
 *       Before it writes a go-kept row for a merge it asks the real remote for main (remoteMainTruth: the GitHub API for CCv3, git ls-remote with the
 *       config isolated for another repo): refs/remotes/fork/main, a local ref any session can move, must equal it, else NO GO ("run git fetch fork"),
 *       and v710Check judges the merge against that proven sha. GO HELD, a head that already has its row and a next commit need no network.
 *       Offline, a new merge is NO GO. Only that one request runs outside the checkout; every other git call here runs in the checkout.
 *       It reads and writes rows only: it never calls a lane verb, writes a note or sends a message.
 *   read [--kind K] [--lane L] [--head H] [--json]     verify     (exit 1 on any row that fails its digest or cannot be parsed)
 * Exits: 0 ok, 1 NO GO or a failed check, 2 usage or git error, 3 control-plane refusal, 4 not the holder.
 *
 * Test seams, read ONLY when SEAT_FACTS_ALLOW_ENV is exactly "1" (the send-word.mjs pattern; a stray variable in a real shell does nothing):
 *   SEAT_FACTS_DIR (the row store), SEAT_FACTS_LANE_CLI (a script that stands in for lane.mjs), SEAT_FACTS_SESSION_ID (the writer's session id).
 *   SEAT_FACTS_LSREMOTE (MATCH, ERROR or a 40-hex sha): stands in for git ls-remote on the remote main, which check-go compares with
 *   refs/remotes/fork/main before it writes a go-kept row (a session can move the local ref). Without the seam it asks the network and fails closed.
 *   SEAT_FACTS_LSREMOTE, SEAT_FACTS_LANE_CLI and SEAT_FACTS_SESSION_ID count only when SEAT_FACTS_DIR is set outside ~/.claude/state/seat-facts: a stand-in never
 *   decides who writes into the real store. A UNC folder (\\host\share, //host/share) is never scratch, and writeRow checks the folder again
 *   just before it writes (a stand-in lane CLI that links the folder to the real store after the first check writes nothing).
 *   Not stopped: code that imports writeRow, the seat's CLAUDE_CODE_SESSION_ID set on the real go verb, a program that writes the folder
 *   by a path built in code, and a junction made after the last check. The decision-gate lock (a tool write, plain shell text) is a guard
 *   against mistakes, not against code written to get round it. A row never expires and has no revoke kind.
 * Exports for the later cards: writeRow, readRows, verifyRow, checkGo, holderOf, storeDir.
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v710Check } from './v710-check.mjs';
import { bandOf, DEFAULT_REPO, matchGlob } from '../github/review-router.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_NAME = 'seat-facts.mjs';
const SCHEMA = 1;
const RESULTS = ['PASS', 'FAIL', 'WARN'];
const HEAD40 = /^[0-9a-f]{40}$/;
const KIND = /^[a-z0-9][a-z0-9._-]*$/;
const MASTER_LANE = 're-program';
const RENAME_TRIES = 8;
const GIT_TIMEOUT_MS = 120_000;
const WALK_MAX = 5000;
/** A next commit never covers these, whatever the config lists say (the files that decide the check itself). */
const FIXED_REFUSE = Object.freeze(['review-router.config.json', 'scripts/coordination/seat-facts.mjs', 'scripts/coordination/v710-check.mjs']);

class UsageError extends Error {}

// ---------- seams and paths ----------

const seamsOn = (env) => env.SEAT_FACTS_ALLOW_ENV === '1';
const seam = (env, name) => (seamsOn(env) ? env[name] || '' : '');

/** The row store: the seam folder when the seams are on, else ~/.claude/state/seat-facts/rows. */
export function storeDir(env = process.env) {
  return seam(env, 'SEAT_FACTS_DIR') || path.join(os.homedir(), '.claude', 'state', 'seat-facts', 'rows');
}

/** The path with links resolved as far as it exists, so a junction or a .. cannot hide where it points. */
function realOf(p) {
  let current = path.resolve(p);
  const tail = [];
  for (;;) {
    try { return path.join(realpathSync.native(current), ...tail); } catch { /* not there yet: try the parent */ }
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(p);
    tail.unshift(path.basename(current));
    current = parent;
  }
}

/** The home folders whose store is real: the one the environment names and the account's own (a changed HOME does not move the second). */
function homes() {
  const list = [os.homedir()];
  try { list.push(os.userInfo().homedir); } catch { /* no passwd entry: the environment home alone */ }
  return list;
}

const isInside = (root, p) => {
  const rel = path.relative(root, p);
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
};

/** True only when SEAT_FACTS_DIR is set and lies outside every real store: only then may a stand-in decide who the seat is. */
function scratchStore(env) {
  const dir = seam(env, 'SEAT_FACTS_DIR');
  if (!dir) return false;
  // A UNC path (\\host\share or //host/share) can name the real store through an admin share, and path.relative cannot compare it with a drive path.
  if (/^[\\/]{2}/.test(dir)) return false;
  const target = realOf(dir);
  // A drive letter that maps to an admin share resolves to a UNC path: the text test above saw only the letter.
  if (/^[\\/]{2}/.test(target)) return false;
  return homes().every((home) => !isInside(realOf(path.join(home, '.claude', 'state', 'seat-facts')), target));
}

const standIn = (env, name) => (scratchStore(env) ? env[name] || '' : '');
const laneCliPath = (env) => standIn(env, 'SEAT_FACTS_LANE_CLI') || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
const sessionIdOf = (env) => standIn(env, 'SEAT_FACTS_SESSION_ID') || env.CLAUDE_CODE_SESSION_ID || '';

// ---------- rows ----------

/** Canonical JSON: object keys sorted at every level, so the digest does not depend on the key order. */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const digestOf = (row) => { const { digest, ...rest } = row; return createHash('sha256').update(canon(rest)).digest('hex'); };

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** One line of printable text: control characters of a stored value never reach the terminal (and a newline never starts a fake line). */
const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
/** Output text: control characters other than a newline and a tab are replaced. */
const printable = (s) => String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '?');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The refusals of a row's shape, as a list of short texts (empty: the shape is right). */
function shapeProblems(row) {
  if (!isObject(row)) return ['the row is not an object'];
  const out = [];
  if (typeof row.kind !== 'string' || !KIND.test(row.kind)) out.push('kind is required (letters, digits, . _ -)');
  if (typeof row.lane !== 'string') out.push('lane must be a string');
  if (typeof row.head !== 'string' || !HEAD40.test(row.head)) out.push('head must be 40 hex characters');
  if (!Array.isArray(row.files) || row.files.some((f) => typeof f !== 'string')) out.push('files must be a list of strings');
  if (!RESULTS.includes(row.result)) out.push(`result must be PASS, FAIL or WARN`);
  if (!isObject(row.facts)) out.push('facts must be an object');
  if (typeof row.writer !== 'string' || row.writer === '') out.push('writer is required');
  return out;
}

/** { ok, problems } for one stored row: the shape and the digest. */
export function verifyRow(row) {
  const problems = shapeProblems(row);
  if (isObject(row)) {
    if (row.schema !== SCHEMA) problems.push(`schema ${JSON.stringify(row.schema)} is not ${SCHEMA}`);
    if (typeof row.digest !== 'string' || row.digest !== digestOf(row)) problems.push('digest does not match the row (edited by hand, or a typing error)');
  }
  return { ok: problems.length === 0, problems };
}

/**
 * Writes one row: validates it, adds schema, at, script and digest, writes a temp file and renames it into place.
 * Returns { name, path, row }. Throws on a bad row. opts.env, opts.now (ISO text) are for tests and callers.
 */
export function writeRow(input, opts = {}) {
  const env = opts.env ?? process.env;
  const bad = shapeProblems(input);
  if (bad.length) throw new Error(`seat-facts: ${bad.join('; ')}`);
  // The digest is of the JSON that is stored (a key with an undefined value is dropped by JSON, so it must not count).
  const base = JSON.parse(JSON.stringify({ schema: SCHEMA, kind: input.kind, lane: input.lane, head: input.head, files: input.files, result: input.result, facts: input.facts, writer: input.writer, at: opts.now ?? new Date().toISOString(), script: SCRIPT_NAME }));
  const row = { ...base, digest: digestOf(base) };
  const dir = storeDir(env);
  // The check at the go verb ran before the lane CLI stand-in did. A stand-in may have linked the seam folder to the real store since.
  // A seam folder is used only while it is still scratch; the default store (no seam folder) is not affected.
  if (seam(env, 'SEAT_FACTS_DIR') && !scratchStore(env)) throw new Error('seat-facts: the seam folder is not a scratch folder (it is, or now resolves into, the real store or a UNC path); nothing written');
  mkdirSync(dir, { recursive: true });
  const nonce = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const stamp = String(Date.now()).padStart(14, '0');
  const name = `${stamp}-${row.kind}-${row.head.slice(0, 8)}-${nonce}.json`;
  const tmp = path.join(dir, `.tmp-${nonce}`);
  writeFileSync(tmp, `${JSON.stringify(row, null, 2)}\n`);
  const rename = opts.renameFn ?? renameSync;
  for (let i = 1; ; i += 1) {
    try { rename(tmp, path.join(dir, name)); break; } catch (err) {
      if (i >= RENAME_TRIES) { rmSync(tmp, { force: true }); throw err; }
      sleepMs(20 * i);
    }
  }
  return { name, path: path.join(dir, name), row };
}

/** Every row file of the store, oldest name first: { good: [{ name, row }], bad: [{ name, problems }] }. A bad file never throws. */
function scanStore(env) {
  const dir = storeDir(env);
  const out = { good: [], bad: [] };
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    let row;
    try { row = JSON.parse(readFileSync(path.join(dir, name), 'utf8')); } catch (err) { out.bad.push({ name, problems: [`cannot be parsed: ${String(err.message).split('\n')[0]}`] }); continue; }
    let v;
    try { v = verifyRow(row); } catch (err) { v = { ok: false, problems: [`cannot be checked: ${String(err.message).split('\n')[0]}`] }; }
    if (v.ok) out.good.push({ name, row }); else out.bad.push({ name, problems: v.problems, row: isObject(row) ? row : undefined });
  }
  return out;
}

/** Rows that pass verify and match the filter ({ kind, lane, head }): [{ name, row }]. Bad files are skipped; readStore lists them. */
export function readRows(filter = {}, opts = {}) {
  const { good } = scanStore(opts.env ?? process.env);
  return good.filter(({ row }) => (!filter.kind || row.kind === filter.kind) && (!filter.lane || row.lane === filter.lane) && (!filter.head || row.head === filter.head));
}

// ---------- git and lane CLI ----------

function gitRunner(cwd) {
  return (args, okStatus = [0]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: GIT_TIMEOUT_MS });
    if (r.error || !okStatus.includes(r.status)) throw new Error(`git ${args[0]} failed: ${String(r.stderr || r.error?.message || '').split('\n')[0]}`);
    return { status: r.status, stdout: r.stdout };
  };
}

const runLaneCli = (env, args) => spawnSync(process.execPath, [laneCliPath(env), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env });

/** { sessionId, holderId, isHolder } from the lane CLI (board --json: the owner of lane re-program) and the writer's session id. Throws on a CLI failure. */
export function holderOf(env = process.env) {
  const sessionId = sessionIdOf(env);
  const r = runLaneCli(env, ['board', '--json']);
  if (r.error || r.status !== 0) throw new Error(`the lane board cannot be read: ${String(r.stderr || r.error?.message || `exit ${r.status}`).split('\n')[0]}`);
  let data;
  try { data = JSON.parse(r.stdout); } catch { throw new Error('the lane board output is not JSON'); }
  const lane = (Array.isArray(data) ? data : data.lanes ?? []).find((l) => l?.id === MASTER_LANE);
  const holderId = lane?.owner_session_id ?? null;
  return { sessionId, holderId, isHolder: Boolean(sessionId) && holderId === sessionId };
}

/** The writer label: the first line of `lane.mjs whoami` ("name #sid8"), else a label from the session id. */
function writerLabel(env, sessionId) {
  const r = runLaneCli(env, ['whoami']);
  const first = r.status === 0 ? String(r.stdout).split('\n')[0].trim() : '';
  return first || `session #${sessionId.slice(0, 8)}`;
}

// ---------- control plane ----------

const routerConfig = () => JSON.parse(readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8'));

/** The control-plane and critical globs of review-router.config.json (read only). controlHits also takes the protected files of the code list (TRUST_BOUNDARY), as the band reads them. */
const controlGlobs = (cfg) => [...new Set([...(cfg.matrix?.control_plane ?? []), ...(cfg.checkpoint?.critical ?? [])])];

/** Letter case and backslashes never hide a file: both the glob and the path are lower case with forward slashes (review-router lowercases paths too). */
const norm = (s) => String(s).replaceAll('\\', '/').toLowerCase();

const controlHits = (files) => {
  const cfg = routerConfig();
  const globs = [...controlGlobs(cfg), ...FIXED_REFUSE].map(norm);
  return files.filter((f) => globs.some((g) => matchGlob(g, norm(f))) || bandOf([f], cfg)?.tapFiles.length);
};

// ---------- args ----------

const FLAGS = { value: ['--lane', '--head', '--files', '--next-files', '--next-max-lines', '--kind', '--repo'], bool: ['--allow-control-plane', '--json'] };

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (FLAGS.bool.includes(a)) opts[a.slice(2)] = true;
    else if (FLAGS.value.includes(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
      opts[a.slice(2)] = v; i += 1;
    } else throw new UsageError(`unknown argument: ${a}`);
  }
  return opts;
}

const listOf = (text) => [...new Set(String(text ?? '').split(',').map((s) => s.trim()).filter(Boolean))];
/** A file name as git prints it: forward slashes, no leading ./ */
const gitPaths = (names) => [...new Set(names.map((f) => f.replaceAll('\\', '/').replace(/^(\.\/)+/, '')))];

/** The full commit sha of a 40-hex head in this checkout, or throws a UsageError. */
function fullHead(git, head) {
  if (typeof head !== 'string' || !HEAD40.test(head)) throw new UsageError('--head must be a full 40-character sha');
  const r = git(['rev-parse', '--verify', '--quiet', `${head}^{commit}`], [0, 1]);
  const sha = r.stdout.trim();
  if (!sha) throw new UsageError(`head ${head.slice(0, 8)} is not a commit in this checkout`);
  return sha;
}

// ---------- the card diff ----------

const FORK_MAIN = 'refs/remotes/fork/main';

/** Why the list is not the card diff (empty: it is). The diff is the one v710-check.mjs reads: fork/main...head, renames as delete and add. */
function listProblems(git, head, files) {
  if (!git(['rev-parse', '--verify', '--quiet', FORK_MAIN], [0, 1]).stdout.trim()) throw new UsageError('this checkout has no fork/main ref, so the file list cannot be checked (git fetch fork main)');
  const diff = git(['diff', '--no-renames', '--no-relative', '--ignore-submodules=none', '--name-only', '-z', `${FORK_MAIN}...${head}`]).stdout.split('\0').filter(Boolean);
  if (!diff.length) return [`head ${head.slice(0, 8)} has no change against fork/main`];
  const missing = diff.filter((f) => !files.includes(f));
  const extra = files.filter((f) => !diff.includes(f));
  const out = [];
  if (missing.length) out.push(`missing from --files: ${missing.join(', ')}`);
  if (extra.length) out.push(`not in the card diff: ${extra.join(', ')}`);
  if (out.length) out.push('If main was merged into this branch, run "git fetch fork main", then run go again.');
  return out;
}

// ---------- verbs ----------

function goVerb(opts, ctx) {
  const lane = opts.lane;
  const files = gitPaths(listOf(opts.files));
  if (!lane) throw new UsageError('go needs --lane');
  if (!files.length) throw new UsageError('go needs --files a,b (the exact card files)');
  const nextFiles = listOf(opts['next-files']);
  const magic = [...files, ...nextFiles].filter((f) => f.startsWith(':'));
  if (magic.length) throw new UsageError(`a file name that starts with a colon is a git pathspec, not a file: ${magic.join(', ')}`);
  const maxLines = opts['next-max-lines'] === undefined ? null : Number(opts['next-max-lines']);
  if (nextFiles.length && !(Number.isInteger(maxLines) && maxLines > 0)) throw new UsageError('--next-files needs --next-max-lines N (a whole number above 0)');
  if (!nextFiles.length && maxLines !== null) throw new UsageError('--next-max-lines needs --next-files');
  const head = fullHead(ctx.git, opts.head);
  const holder = holderOf(ctx.env);
  if (!holder.isHolder) return { exitCode: 4, lines: [`go refused: this session does not hold the lane ${MASTER_LANE}; only the seat records a GO. Nothing was written.`] };
  const control = controlHits(nextFiles);
  if (control.length && !opts['allow-control-plane']) {
    return { exitCode: 3, lines: [`go refused: control-plane or critical file(s) in --next-files: ${control.join(', ')}. Add --allow-control-plane to name them; a commit on them still needs a new GO. Nothing was written.`] };
  }
  const wrong = listProblems(ctx.git, head, files);
  if (wrong.length) return { exitCode: 1, lines: [`go refused: --files is not the diff of ${head.slice(0, 8)} against fork/main. Nothing was written.`, ...wrong.map((w) => `  ${w}`)] };
  const written = writeRow({
    kind: 'go', lane, head, files, result: 'PASS', writer: writerLabel(ctx.env, holder.sessionId),
    facts: { sessionId: holder.sessionId, nextFiles, nextMaxLines: maxLines, allowControlPlane: Boolean(opts['allow-control-plane']) },
  }, { env: ctx.env });
  return { exitCode: 0, lines: [`GO recorded: ${lane} ${head.slice(0, 8)} (${files.length} file(s)${nextFiles.length ? `, next: ${nextFiles.join(',')} up to ${maxLines} line(s)` : ''}) ${written.name}`] };
}

/** The anchor go row of a chain row: the row itself for kind go, else the go row that its facts.anchor names (it must verify and match the lane). */
function anchorOf(entry, all) {
  if (entry.row.kind === 'go') return entry;
  return all.find((e) => e.row.kind === 'go' && e.row.result === 'PASS' && e.name === entry.row.facts.anchor && e.row.lane === entry.row.lane) ?? null;
}

/** One next-commit step: the causes it fails with (empty: kept) and its changed line count. Renames are not detected: a moved file counts as a delete and an add. */
function nextCommitProblems(git, step, goRow) {
  const nextFiles = goRow.facts.nextFiles ?? [];
  const max = goRow.facts.nextMaxLines;
  if (!nextFiles.length || !Number.isInteger(max)) return { problems: [`${step.commit.slice(0, 8)} is not a merge, and the go row names no next files: the seat must read it`] };
  const changed = git(['diff', '--no-renames', '--name-only', '-z', step.prev, step.commit]).stdout.split('\0').filter(Boolean);
  const problems = [];
  const control = controlHits(changed);
  if (control.length) problems.push(`the commit touches control-plane or critical file(s): ${control.join(', ')} (a kept commit never covers them)`);
  const outside = changed.filter((f) => !nextFiles.includes(f));
  if (outside.length) problems.push(`file(s) outside the named next files (${nextFiles.join(', ')}): ${outside.join(', ')}`);
  const numstat = git(['diff', '--no-renames', '--numstat', step.prev, step.commit]).stdout.split('\n').filter(Boolean);
  let lines = 0;
  for (const l of numstat) {
    const [a, d] = l.split('\t');
    if (a === '-' || d === '-') { problems.push('a binary file changed: its lines cannot be counted'); continue; }
    lines += Number(a) + Number(d);
  }
  if (lines > max) problems.push(`over the line limit: ${lines} changed line(s), the go row allows ${max}`);
  return { problems, lines };
}

const newestFirst = (a, b) => b.name.localeCompare(a.name);

// ---------- the remote main: refs/remotes/fork/main is a local ref, so any session can move it (card prflow-one-tap, seat ruling 12-17) ----------

const OWN_ROOT = path.resolve(HERE, '..', '..');
const gitLine = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return r.status === 0 ? String(r.stdout).trim() : '';
};
const commonDirOf = (cwd) => {
  const d = gitLine(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  try { return d ? realpathSync(d).toLowerCase() : null; } catch { return null; }
};
const oneLineText = (s, n) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, n);

/**
 * The sha of main on the real remote: { ok, sha } or { ok: false, why }. A CCv3 checkout or worktree (the same git common dir as this script)
 * always asks the fixed CCv3 URL: the fork remote URL is a setting a session can change. Another repo (a factory app repo) asks its fork
 * remote, which must be an https github.com URL. A local path, a missing remote, a failed ls-remote or an unreadable answer is not a proof.
 * Seam SEAT_FACTS_LSREMOTE (counts only with SEAT_FACTS_ALLOW_ENV=1 and a scratch SEAT_FACTS_DIR, as the lane CLI seam does): MATCH (equal to the local ref),
 * ERROR, or a 40-hex sha. `run` and `ownRoot` are for tests. A CCv3 head is proved through the GitHub API (a node child, a bare environment, a fresh folder):
 * no git runs, so no git config can change the answer. Another repo asks `git ls-remote` of its fork remote with git config out of reach.
 */
export function remoteMainTruth(top, env = process.env, run = spawnSync, ownRoot = OWN_ROOT) {
  // standIn, not seam: the stand-in counts only with a scratch store dir, so it never skips the proof for a write into the real store.
  const s = standIn(env, 'SEAT_FACTS_LSREMOTE');
  if (s === 'MATCH') return { ok: true, sha: 'MATCH' };
  if (s === 'ERROR') return { ok: false, why: 'the test seam says the remote is unreachable' };
  if (HEAD40.test(s)) return { ok: true, sha: s };
  // A CCv3 checkout is the same repo as this script's: the same git common dir (a worktree) or the same root commit (a clone). A clone of CCv3 is CCv3
  // whatever its fork URL says, because that URL is a setting a session can change. Only an unrelated repo (a factory app repo) asks its own fork remote.
  const topDir = commonDirOf(top);
  const topRoots = rootsOf(top);
  const own = (topDir !== null && topDir === commonDirOf(ownRoot)) || (topRoots !== '' && topRoots === rootsOf(ownRoot));
  // A fresh empty folder as cwd, made just before the one spawn and removed after it.
  const inFresh = (fn) => {
    const fresh = mkdtempSync(path.join(os.tmpdir(), 'seat-remote-'));
    try { return fn(fresh); } finally { try { rmSync(fresh, { recursive: true, force: true }); } catch { /* an empty folder left in TEMP is harmless */ } }
  };
  // CCv3: the GitHub API of the fixed repo (public), asked by this same node by absolute path, in a fresh folder with a bare environment.
  // No git runs, so no repo config (url.insteadOf), no git.exe in the cwd, no NODE_OPTIONS, proxy or CA variable can change the answer.
  if (own) {
    const bare = Object.fromEntries(Object.entries(env).filter(([k]) => /^(SystemRoot|windir)$/i.test(k)));
    return inFresh((fresh) => {
      const r = run(process.execPath, ['-e', FETCH_MAIN_JS, `https://api.github.com/repos/${DEFAULT_REPO}/git/ref/heads/main`], { cwd: fresh, encoding: 'utf8', windowsHide: true, timeout: 30_000, env: bare });
      if (r.status !== 0) return { ok: false, why: `the GitHub API did not answer: ${oneLineText(r.stderr, 60) || (r.error?.code ? String(r.error.code) : 'no reply')}` };
      const m = /^([0-9a-f]{40})\s*$/m.exec(String(r.stdout));
      return m ? { ok: true, sha: m[1] } : { ok: false, why: 'the GitHub API gave no main sha' };
    });
  }
  // Another repo: its fork remote, an https github.com URL, asked by git with the config out of reach of the session: the cwd is a fresh folder and
  // git may not look above it (GIT_CEILING_DIRECTORIES), no system or global config, no GIT_*, proxy or CA variable, no credential prompt.
  const url = httpsOf(gitLine(top, ['remote', 'get-url', 'fork']));
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(url)) return { ok: false, why: `the fork remote is not a github.com URL${url ? '' : ' (there is no fork remote)'}` };
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(GIT_|ALL_PROXY$|HTTPS?_PROXY$|NO_PROXY$|SSL_CERT_|CURL_CA_BUNDLE$)/i.test(k)));
  return inFresh((fresh) => {
    const r = run('git', ['ls-remote', url, 'refs/heads/main'], {
      cwd: fresh, encoding: 'utf8', windowsHide: true, timeout: 30_000,
      env: { ...clean, GIT_CEILING_DIRECTORIES: path.dirname(fresh), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    if (r.status !== 0) return { ok: false, why: `git ls-remote failed: ${oneLineText(r.stderr, 120) || (r.error?.code ? String(r.error.code) : 'no answer')}` };
    const m = /^([0-9a-f]{40})\trefs\/heads\/main$/m.exec(String(r.stdout));
    return m ? { ok: true, sha: m[1] } : { ok: false, why: 'git ls-remote gave no main' };
  });
}
/** The root commit(s) of a checkout, sorted: the identity of a repo that a clone keeps whatever its remotes say. '' when git cannot say. */
const rootsOf = (cwd) => gitLine(cwd, ['rev-list', '--max-parents=0', 'HEAD']).split(/\r?\n/).filter(Boolean).sort().join(',');
/** The child of the CCv3 proof: one GET of the ref API, prints the sha, exit 1 on any error (stderr says "HTTP <status>" for a status but 200). One line: it goes to node -e. */
export const FETCH_MAIN_JS = "const https=require('node:https');const q=https.get(process.argv[1],{headers:{'User-Agent':'seat-facts','Accept':'application/vnd.github+json'},timeout:20000},(s)=>{let b='';s.on('data',(d)=>{b+=d});s.on('end',()=>{if(s.statusCode!==200){console.error('HTTP '+s.statusCode);process.exit(1)}try{console.log(JSON.parse(b).object.sha)}catch{process.exit(1)}})});q.on('timeout',()=>{q.destroy();process.exit(1)});q.on('error',()=>process.exit(1));";
/** An scp-like ssh URL (git@github.com:o/r.git) as https, and a slash at the end cut. Any other text stays as it is. */
const httpsOf = (u) => String(u).replace(/^git@github\.com:/, 'https://github.com/').replace(/\/+$/, '');

/**
 * The check of one head. Returns { exitCode, lines }. Reads and writes rows only (env: the store seam). cwd: the checkout with the heads.
 * The walk follows the first-parent line from the head and starts at the first commit that holds a row (a go row over a go-kept row, the newest
 * row of that kind), so a late row at an older head never overrides a re-GO and a row at a lost head or on a side branch is never asked about.
 * A git error inside v710Check throws (exit 2): it is no answer about the head.
 */
export function checkGo({ lane, head: headIn, cwd = process.cwd(), env = process.env, v710 = v710Check }) {
  if (!lane) throw new UsageError('check-go needs --lane');
  if (typeof headIn !== 'string' || !HEAD40.test(headIn)) throw new UsageError('--head must be a full 40-character sha');
  // One working folder for every git call: the top of the checkout, so a diff.relative setting or a subfolder cannot hide a changed path.
  const top = gitRunner(cwd)(['rev-parse', '--show-toplevel']).stdout.trim() || cwd;
  const git = gitRunner(top);
  const store = scanStore(env);
  const mine = store.good.filter((e) => e.row.lane === lane && (e.row.kind === 'go' || e.row.kind === 'go-kept') && e.row.result === 'PASS');
  const badText = store.bad.filter((b) => !b.row || b.row.lane === lane).map((b) => `row ${b.name} fails its checks (${b.problems.join('; ')}) and is ignored`);
  const noGo = (...causes) => ({ exitCode: 1, lines: [`NO GO ${lane} ${headIn.slice(0, 8)}`, ...causes.map((c) => `  cause: ${c}`), ...badText.map((c) => `  cause: ${c}`)] });
  const commit = git(['rev-parse', '--verify', '--quiet', `${headIn}^{commit}`], [0, 1]).stdout.trim();
  if (!commit) return noGo(`${headIn.slice(0, 8)} is not a commit in this checkout`);
  const line = git(['rev-list', '--first-parent', `--max-count=${WALK_MAX}`, commit]).stdout.split('\n').filter(Boolean);
  const rowsAt = new Map();
  for (const e of mine) rowsAt.set(e.row.head, [...(rowsAt.get(e.row.head) ?? []), e]);
  const at = line.findIndex((c) => rowsAt.has(c));
  if (at < 0) return noGo(`no go row of ${lane} is at this head or on its first-parent line`);
  const here = [...rowsAt.get(line[at])];
  const pick = here.filter((e) => e.row.kind === 'go').sort(newestFirst)[0] ?? here.sort(newestFirst)[0];
  const anchor = anchorOf(pick, store.good);
  if (!anchor) return noGo(`the anchor go row of ${pick.name} is missing, fails its digest or belongs to another lane`);
  if (at === 0) {
    return { exitCode: 0, lines: [pick.row.kind === 'go' ? `GO HELD ${lane} ${headIn.slice(0, 8)} (${pick.name})` : `GO KEPT ${pick.row.facts.via} ${lane} ${headIn.slice(0, 8)} (${pick.name})`] };
  }
  const onLine = new Set(line);
  let used = mine.find((e) => e.row.kind === 'go-kept' && e.row.facts.via === 'next-commit' && e.row.facts.anchor === anchor.name && onLine.has(e.row.head)) ?? null;
  const mergeFiles = [...new Set([...anchor.row.files, ...(anchor.row.facts.nextFiles ?? [])])];
  const forkMain = git(['rev-parse', '--verify', '--quiet', 'refs/remotes/fork/main'], [0, 1]).stdout.trim();
  // A merge is judged against refs/remotes/fork/main, a local ref any session can move: before the first merge it must be the remote's main
  // (one remote proof, once: the GitHub API for CCv3). A next commit never reads that ref, so a walk with no merge needs no network. Fail closed.
  // A missing local ref is a git error (exit 2, test C4b), thrown before v710Check can read a ref that came back meanwhile: it writes no row either.
  let remoteChecked = false;
  const remoteProblem = () => {
    if (remoteChecked) return null;
    const truth = remoteMainTruth(top, env);
    if (!truth.ok) return `refs/remotes/fork/main could not be checked against the remote: ${truth.why}`;
    if (truth.sha !== 'MATCH' && truth.sha !== forkMain) return `refs/remotes/fork/main (${forkMain.slice(0, 8)}) is not the remote main (${truth.sha.slice(0, 8)}): run git fetch fork`;
    remoteChecked = true;
    return null;
  };
  const lines = [];
  let prev = pick.row.head;
  for (const c of line.slice(0, at).reverse()) {
    const parents = git(['rev-list', '--parents', '-n', '1', c]).stdout.trim().split(/\s+/).slice(1);
    const step = { commit: c, parents, prev };
    let facts;
    if (parents.length === 2) {
      if (!forkMain) throw new Error('v710Check could not run: refs/remotes/fork/main is missing: run git fetch fork');
      const problem = remoteProblem();
      if (problem) return noGo(problem);
      // forkMain is the sha the remote proof covered: the merge is judged against it, never against the ref a session can move.
      const r = v710({ cwd: top, go: prev, head: c, files: mergeFiles, forkMain });
      if (r.exitCode === 2) throw new Error(`v710Check could not run: ${r.lines.join(' ')}`);
      if (r.exitCode !== 0) return noGo(`${c.slice(0, 8)} is a merge that V7.10 does not keep`, ...r.lines);
      facts = { via: 'v7.10', previous: prev, anchor: anchor.name, forkMain };
    } else if (parents.length === 1) {
      if (used) return noGo(`the go row allows one next commit, and ${used.row.head.slice(0, 8)} already used it (${used.name}): the seat records a new GO for more`);
      const n = nextCommitProblems(git, step, anchor.row);
      if (n.problems.length) return noGo(...n.problems);
      facts = { via: 'next-commit', previous: prev, anchor: anchor.name, lines: n.lines, forkMain };
    } else return noGo(`${c.slice(0, 8)} has ${parents.length} parents: only a merge of two or a plain commit can be kept`);
    const written = writeRow({ kind: 'go-kept', lane, head: c, files: anchor.row.files, result: 'PASS', facts, writer: `${SCRIPT_NAME} check-go` }, { env });
    if (facts.via === 'next-commit') used = { name: written.name, row: written.row };
    prev = c;
    lines.push(`GO KEPT ${facts.via} ${lane} ${c.slice(0, 8)} (from ${step.prev.slice(0, 8)}, ${written.name})`);
  }
  return { exitCode: 0, lines };
}

function readVerb(opts, ctx) {
  const { good, bad } = scanStore(ctx.env);
  const rows = good.filter(({ row }) => (!opts.kind || row.kind === opts.kind) && (!opts.lane || row.lane === opts.lane) && (!opts.head || row.head === opts.head));
  const warn = bad.map((b) => `skipped ${b.name}: ${b.problems.join('; ')}`);
  if (opts.json) return { exitCode: 0, lines: [JSON.stringify(rows.map((r) => r.row), null, 2)], warn };
  return { exitCode: 0, lines: rows.map(({ name, row }) => [name, row.kind, row.lane, row.head.slice(0, 8), row.result, row.writer].map(oneLine).join('  ')), warn };
}

function verifyVerb(ctx) {
  const { good, bad } = scanStore(ctx.env);
  const lines = bad.map((b) => `FAIL ${b.name}: ${b.problems.join('; ')}`);
  lines.push(`verify: ${good.length} row(s) ok, ${bad.length} bad`);
  return { exitCode: bad.length ? 1 : 0, lines };
}

/**
 * Card decision-gate-origin-repo-aware (part 3): the folder whose commits a head is looked up in. --repo <folder> names a factory app repo
 * (its heads are no commits of the CCv3 checkout); without it the cwd, as before. A folder that is no git checkout is a usage error.
 * The seat check (the holder of re-program, read from the CCv3 board) does not depend on this folder.
 */
function workDir(opts, cwd) {
  if (opts.repo === undefined) return cwd;
  let top = '';
  try { top = gitRunner(path.resolve(cwd, opts.repo))(['rev-parse', '--show-toplevel']).stdout.trim(); } catch { /* named below */ }
  if (!top) throw new UsageError(`--repo ${opts.repo} is not a git checkout`);
  return top;
}

/** { exitCode, lines, warn? } of one command line. Throws UsageError for a bad command (the CLI prints it and exits 2). */
export function run(argv, { cwd = process.cwd(), env = process.env } = {}) {
  const [verb, ...rest] = argv;
  if (!['go', 'check-go', 'read', 'verify'].includes(verb)) throw new UsageError(`usage: seat-facts.mjs go|check-go|read|verify (see the file header); got ${verb ?? 'nothing'}`);
  const opts = parseArgs(rest);
  if (opts.repo !== undefined && !['go', 'check-go'].includes(verb)) throw new UsageError(`--repo is a go and check-go flag, not a ${verb} flag`);
  const work = workDir(opts, cwd);
  const ctx = { env, git: gitRunner(work) };
  if (verb === 'go') return goVerb(opts, ctx);
  if (verb === 'check-go') {
    const head = fullHead(ctx.git, opts.head);
    return checkGo({ lane: opts.lane, head, cwd: work, env });
  }
  if (verb === 'read') return readVerb(opts, ctx);
  return verifyVerb(ctx);
}

function main() {
  let r;
  try { r = run(process.argv.slice(2)); } catch (err) {
    console.error(`seat-facts: ${err.message}`);
    process.exit(2);
  }
  for (const w of r.warn ?? []) console.error(printable(w));
  for (const l of r.lines) console.log(printable(l));
  process.exit(r.exitCode);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) main();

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
 * Verbs (a bare command, run in the checkout that holds the heads):
 *   go --lane L --head <40 hex> --files a,b [--next-files x,y --next-max-lines N] [--allow-control-plane]
 *       The seat records GO for a head and the exact card files. Exit 4 for a session that does not hold re-program (nothing written).
 *       A go row names no next files by default. --next-files needs --next-max-lines. A control-plane or critical file in --next-files is
 *       refused (exit 3) without --allow-control-plane.
 *   check-go --lane L --head <40 hex>
 *       GO HELD (a go row for the head), GO KEPT <via> (a go-kept row, or a new one written now) or NO GO with the cause (exit 1).
 *       It walks the first-parent chain from the newest go or go-kept row that is an ancestor of the head. A merge must pass v710Check against the
 *       previous kept head with the files of the go row. One commit after a kept head is kept only when the go row named next files and a line
 *       limit, the commit stays inside them and the limit, and it touches no control-plane or critical file (the go row's allow flag never covers
 *       a kept commit). One next-commit keep per go row: when a next-commit row of the same anchor is already an ancestor, the next plain commit
 *       is NO GO ("the go row allows one next commit"); a merge of main on top is still kept by V7.10. A new go row starts a new allowance.
 *       A go-kept row counts only with its anchor: the anchor go row must exist, pass its digest and match the lane.
 *       It reads and writes rows only: it never calls a lane verb, writes a note or sends a message.
 *   read [--kind K] [--lane L] [--head H] [--json]     verify     (exit 1 on any row that fails its digest or cannot be parsed)
 * Exits: 0 ok, 1 NO GO or a failed check, 2 usage or git error, 3 control-plane refusal, 4 not the holder.
 *
 * Test seams, read ONLY when SEAT_FACTS_ALLOW_ENV is exactly "1" (the send-word.mjs pattern; a stray variable in a real shell does nothing):
 *   SEAT_FACTS_DIR (the row store), SEAT_FACTS_LANE_CLI (a script that stands in for lane.mjs), SEAT_FACTS_SESSION_ID (the writer's session id).
 * Exports for the later cards: writeRow, readRows, verifyRow, checkGo, holderOf, storeDir.
 */
import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { v710Check } from './v710-check.mjs';
import { matchGlob } from '../github/review-router.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_NAME = 'seat-facts.mjs';
const SCHEMA = 1;
const RESULTS = ['PASS', 'FAIL', 'WARN'];
const HEAD40 = /^[0-9a-f]{40}$/;
const KIND = /^[a-z0-9][a-z0-9._-]*$/;
const MASTER_LANE = 're-program';
const RENAME_TRIES = 8;

class UsageError extends Error {}

// ---------- seams and paths ----------

const seamsOn = (env) => env.SEAT_FACTS_ALLOW_ENV === '1';
const seam = (env, name) => (seamsOn(env) ? env[name] || '' : '');

/** The row store: the seam folder when the seams are on, else ~/.claude/state/seat-facts/rows. */
export function storeDir(env = process.env) {
  return seam(env, 'SEAT_FACTS_DIR') || path.join(os.homedir(), '.claude', 'state', 'seat-facts', 'rows');
}

const laneCliPath = (env) => seam(env, 'SEAT_FACTS_LANE_CLI') || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
const sessionIdOf = (env) => (seamsOn(env) && env.SEAT_FACTS_SESSION_ID) || env.CLAUDE_CODE_SESSION_ID || '';

// ---------- rows ----------

/** Canonical JSON: object keys sorted at every level, so the digest does not depend on the key order. */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const digestOf = (row) => { const { digest, ...rest } = row; return createHash('sha256').update(canon(rest)).digest('hex'); };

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
  const base = { schema: SCHEMA, kind: input.kind, lane: input.lane, head: input.head, files: [...input.files], result: input.result, facts: input.facts, writer: input.writer, at: opts.now ?? new Date().toISOString(), script: SCRIPT_NAME };
  const row = { ...base, digest: digestOf(base) };
  const dir = storeDir(env);
  mkdirSync(dir, { recursive: true });
  const nonce = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const stamp = String(Date.now()).padStart(14, '0');
  const name = `${stamp}-${row.kind}-${row.head.slice(0, 8)}-${nonce}.json`;
  const tmp = path.join(dir, `.tmp-${nonce}`);
  writeFileSync(tmp, `${JSON.stringify(row, null, 2)}\n`);
  for (let i = 1; ; i += 1) {
    try { renameSync(tmp, path.join(dir, name)); break; } catch (err) { if (i >= RENAME_TRIES) throw err; }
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
    const v = verifyRow(row);
    if (v.ok) out.good.push({ name, row }); else out.bad.push({ name, problems: v.problems, row });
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
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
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

/** The control-plane and critical globs of review-router.config.json (read only). */
function controlGlobs() {
  const cfg = JSON.parse(readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8'));
  return [...new Set([...(cfg.matrix?.control_plane ?? []), ...(cfg.checkpoint?.critical ?? [])])];
}

const controlHits = (files) => { const globs = controlGlobs(); return files.filter((f) => globs.some((g) => matchGlob(g, f))); };

// ---------- args ----------

const FLAGS = { value: ['--lane', '--head', '--files', '--next-files', '--next-max-lines', '--kind'], bool: ['--allow-control-plane', '--json'] };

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

/** The full commit sha of a 40-hex head in this checkout, or throws a UsageError. */
function fullHead(git, head) {
  if (typeof head !== 'string' || !HEAD40.test(head)) throw new UsageError('--head must be a full 40-character sha');
  const r = git(['rev-parse', '--verify', '--quiet', `${head}^{commit}`], [0, 1]);
  const sha = r.stdout.trim();
  if (!sha) throw new UsageError(`head ${head.slice(0, 8)} is not a commit in this checkout`);
  return sha;
}

// ---------- verbs ----------

function goVerb(opts, ctx) {
  const lane = opts.lane;
  const files = listOf(opts.files);
  if (!lane) throw new UsageError('go needs --lane');
  if (!files.length) throw new UsageError('go needs --files a,b (the exact card files)');
  const nextFiles = listOf(opts['next-files']);
  const maxLines = opts['next-max-lines'] === undefined ? null : Number(opts['next-max-lines']);
  if (nextFiles.length && !(Number.isInteger(maxLines) && maxLines > 0)) throw new UsageError('--next-files needs --next-max-lines N (a whole number above 0)');
  if (!nextFiles.length && maxLines !== null) throw new UsageError('--next-max-lines needs --next-files');
  const head = fullHead(ctx.git, opts.head);
  const holder = holderOf(ctx.env);
  if (!holder.isHolder) return { exitCode: 4, lines: [`go refused: this session does not hold the lane ${MASTER_LANE}; only the seat records a GO. Nothing was written.`] };
  const control = controlHits(nextFiles);
  if (control.length && !opts['allow-control-plane']) {
    return { exitCode: 3, lines: [`go refused: control-plane or critical file(s) in --next-files: ${control.join(', ')}. Add --allow-control-plane to name them. Nothing was written.`] };
  }
  const written = writeRow({
    kind: 'go', lane, head, files, result: 'PASS', writer: writerLabel(ctx.env, holder.sessionId),
    facts: { sessionId: holder.sessionId, nextFiles, nextMaxLines: maxLines, allowControlPlane: Boolean(opts['allow-control-plane']) },
  }, { env: ctx.env });
  return { exitCode: 0, lines: [`GO recorded: ${lane} ${head.slice(0, 8)} (${files.length} file(s)${nextFiles.length ? `, next: ${nextFiles.join(',')} up to ${maxLines} line(s)` : ''}) ${written.name}`] };
}

/** The anchor go row of a chain row: the row itself for kind go, else the go row that its facts.anchor names (it must verify and match the lane). */
function anchorOf(entry, all) {
  if (entry.row.kind === 'go') return entry;
  return all.find((e) => e.row.kind === 'go' && e.name === entry.row.facts.anchor && e.row.lane === entry.row.lane) ?? null;
}

const isAncestor = (git, a, b) => git(['merge-base', '--is-ancestor', a, b], [0, 1]).status === 0;

/** The kept steps from `from` (a kept head) to `head`, first-parent chain, oldest first. Returns { steps } or { problem }. */
function chainSteps(git, from, head) {
  const list = git(['rev-list', '--first-parent', '--reverse', `${from}..${head}`]).stdout.split('\n').filter(Boolean);
  if (!list.length) return { problem: 'the head is the kept head itself' };
  let prev = from;
  const steps = [];
  for (const c of list) {
    const parents = git(['rev-list', '--parents', '-n', '1', c]).stdout.trim().split(/\s+/).slice(1);
    if (parents[0] !== prev) return { problem: `the first-parent chain does not reach the kept head ${from.slice(0, 8)}` };
    steps.push({ commit: c, parents, prev });
    prev = c;
  }
  return { steps };
}

/** One next-commit step: the causes it fails with (empty: kept) and its changed line count. */
function nextCommitProblems(git, step, goRow) {
  const nextFiles = goRow.facts.nextFiles ?? [];
  const max = goRow.facts.nextMaxLines;
  if (!nextFiles.length || !Number.isInteger(max)) return { problems: [`${step.commit.slice(0, 8)} is not a merge, and the go row names no next files: the seat must read it`] };
  const changed = git(['diff', '--name-only', '-z', step.prev, step.commit]).stdout.split('\0').filter(Boolean);
  const problems = [];
  const control = controlHits(changed);
  if (control.length) problems.push(`the commit touches control-plane or critical file(s): ${control.join(', ')} (a kept commit never covers them)`);
  const outside = changed.filter((f) => !nextFiles.includes(f));
  if (outside.length) problems.push(`file(s) outside the named next files (${nextFiles.join(', ')}): ${outside.join(', ')}`);
  const numstat = git(['diff', '--numstat', step.prev, step.commit]).stdout.split('\n').filter(Boolean);
  let lines = 0;
  for (const l of numstat) {
    const [a, d] = l.split('\t');
    if (a === '-' || d === '-') { problems.push('a binary file changed: its lines cannot be counted'); continue; }
    lines += Number(a) + Number(d);
  }
  if (lines > max) problems.push(`over the line limit: ${lines} changed line(s), the go row allows ${max}`);
  return { problems, lines };
}

/**
 * The check of one head. Returns { exitCode, lines }. Reads and writes rows only (env: the store seam). cwd: the checkout with the heads.
 */
export function checkGo({ lane, head: headIn, cwd = process.cwd(), env = process.env }) {
  const git = gitRunner(cwd);
  if (!lane) throw new UsageError('check-go needs --lane');
  if (typeof headIn !== 'string' || !HEAD40.test(headIn)) throw new UsageError('--head must be a full 40-character sha');
  const store = scanStore(env);
  const mine = store.good.filter((e) => e.row.lane === lane && (e.row.kind === 'go' || e.row.kind === 'go-kept'));
  const badLane = store.bad.filter((b) => b.row?.lane === lane || !b.row);
  const badText = badLane.map((b) => `row ${b.name} fails its checks (${b.problems.join('; ')}) and is ignored`);
  const noGo = (...causes) => ({ exitCode: 1, lines: [`NO GO ${lane} ${headIn.slice(0, 8)}`, ...causes.map((c) => `  cause: ${c}`), ...badText.map((c) => `  cause: ${c}`)] });
  const direct = mine.find((e) => e.row.head === headIn && e.row.kind === 'go') ?? mine.find((e) => e.row.head === headIn);
  if (direct?.row.kind === 'go') return { exitCode: 0, lines: [`GO HELD ${lane} ${headIn.slice(0, 8)} (${direct.name})`] };
  if (direct) {
    if (!anchorOf(direct, store.good)) return noGo(`the anchor go row of ${direct.name} is missing, fails its digest or belongs to another lane`);
    return { exitCode: 0, lines: [`GO KEPT ${direct.row.facts.via} ${lane} ${headIn.slice(0, 8)} (${direct.name})`] };
  }
  const commit = git(['rev-parse', '--verify', '--quiet', `${headIn}^{commit}`], [0, 1]).stdout.trim();
  if (!commit) return noGo(`${headIn.slice(0, 8)} is not a commit in this checkout`);
  const ancestors = mine.filter((e) => isAncestor(git, e.row.head, commit)).sort((a, b) => a.name.localeCompare(b.name));
  if (!ancestors.length) return noGo(`no go row of ${lane} is at this head or at an ancestor of it`);
  let from = ancestors.at(-1);
  const anchor = anchorOf(from, store.good);
  if (!anchor) return noGo(`the anchor go row of ${from.name} is missing or fails its digest`);
  const walked = chainSteps(git, from.row.head, commit);
  if (walked.problem) return noGo(walked.problem);
  const lines = [];
  for (const step of walked.steps) {
    const isLast = step.commit === commit;
    let facts;
    if (step.parents.length === 2) {
      const r = v710Check({ cwd, go: step.prev, head: step.commit, files: anchor.row.files });
      if (r.exitCode !== 0) return noGo(`${step.commit.slice(0, 8)} is a merge that V7.10 does not keep`, ...r.lines);
      facts = { via: 'v7.10', previous: step.prev, anchor: anchor.name };
    } else if (step.parents.length === 1) {
      if (!isLast) return noGo(`more than one commit after the kept head ${step.prev.slice(0, 8)}: a named next commit is one commit`);
      const used = mine.find((e) => e.row.kind === 'go-kept' && e.row.facts.via === 'next-commit' && e.row.facts.anchor === anchor.name && isAncestor(git, e.row.head, step.prev));
      if (used) return noGo(`the go row allows one next commit, and ${used.row.head.slice(0, 8)} already used it (${used.name}): the seat records a new GO for more`);
      const n = nextCommitProblems(git, step, anchor.row);
      if (n.problems.length) return noGo(...n.problems);
      facts = { via: 'next-commit', previous: step.prev, anchor: anchor.name, lines: n.lines };
    } else return noGo(`${step.commit.slice(0, 8)} has no parent to keep from`);
    const written = writeRow({ kind: 'go-kept', lane, head: step.commit, files: anchor.row.files, result: 'PASS', facts, writer: `${SCRIPT_NAME} check-go` }, { env });
    from = { name: written.name, row: written.row };
    lines.push(`GO KEPT ${facts.via} ${lane} ${step.commit.slice(0, 8)} (from ${step.prev.slice(0, 8)}, ${written.name})`);
  }
  return { exitCode: 0, lines };
}

function readVerb(opts, ctx) {
  const { good, bad } = scanStore(ctx.env);
  const rows = good.filter(({ row }) => (!opts.kind || row.kind === opts.kind) && (!opts.lane || row.lane === opts.lane) && (!opts.head || row.head === opts.head));
  const warn = bad.map((b) => `skipped ${b.name}: ${b.problems.join('; ')}`);
  if (opts.json) return { exitCode: 0, lines: [JSON.stringify(rows.map((r) => r.row), null, 2)], warn };
  return { exitCode: 0, lines: rows.map(({ name, row }) => `${name}  ${row.kind}  ${row.lane}  ${row.head.slice(0, 8)}  ${row.result}  ${row.writer}`), warn };
}

function verifyVerb(ctx) {
  const { good, bad } = scanStore(ctx.env);
  const lines = bad.map((b) => `FAIL ${b.name}: ${b.problems.join('; ')}`);
  lines.push(`verify: ${good.length} row(s) ok, ${bad.length} bad`);
  return { exitCode: bad.length ? 1 : 0, lines };
}

/** { exitCode, lines, warn? } of one command line. Throws UsageError for a bad command (the CLI prints it and exits 2). */
export function run(argv, { cwd = process.cwd(), env = process.env } = {}) {
  const [verb, ...rest] = argv;
  if (!['go', 'check-go', 'read', 'verify'].includes(verb)) throw new UsageError(`usage: seat-facts.mjs go|check-go|read|verify (see the file header); got ${verb ?? 'nothing'}`);
  const opts = parseArgs(rest);
  const ctx = { env, git: gitRunner(cwd) };
  if (verb === 'go') return goVerb(opts, ctx);
  if (verb === 'check-go') {
    const head = fullHead(ctx.git, opts.head);
    return checkGo({ lane: opts.lane, head, cwd, env });
  }
  if (verb === 'read') return readVerb(opts, ctx);
  return verifyVerb(ctx);
}

function main() {
  let r;
  try { r = run(process.argv.slice(2)); } catch (err) {
    console.error(`seat-facts: ${err.message}`);
    process.exit(err instanceof UsageError ? 2 : 2);
  }
  for (const w of r.warn ?? []) console.error(w);
  for (const l of r.lines) console.log(l);
  process.exit(r.exitCode);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) main();

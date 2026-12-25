#!/usr/bin/env node
/**
 * local-review.mjs: the local review engine core (spec .claudedocs/2026-11-02-review-engine-p1-engine-core-spec.md, sections 1 and 2,
 * with section 13 of .claudedocs/2026-11-02-local-review-engine-spec.md overriding it).
 *
 * Usage: node scripts/github/local-review.mjs (--pr <n> | --range <base>..<head>) [--fresh] [--gates <pre-pr log>] [--facts <catchers.md>] [--json] [--engine-here] [--repo owner/name]
 *          [--prompt-version v1|v2] [--model <id>] [--backend cursor] [--arm <id>]
 * A flag run (any of --range, --prompt-version, --model, --backend or --arm, whatever its value) is an eval run: fresh, an eval- ledger ref with its arm key
 * (--arm, else <prompt version>-<model>-<backend>), and for a --range its own record folder range-<base12>-<arm key>. It is refused (exit 2), before any pin,
 * git, gh or ledger work (main: before the repo root lookup too), when its records root and the live root are one folder or one holds the other, its slots or
 * ledgers sit beside the live root, or its cursor ledger sits under the live root or is the live one (set LOCAL_REVIEW_STATE_DIR and CURSOR_REVIEW_LEDGER).
 * Once the arm key is known, a final record folder that resolves into the live root (a link) is refused too, before the model call. Paths in the refusal read ~/... (homeRel). A run with none of the five flags is the default path and is unchanged.
 *
 * --range <base>..<head> --live-range --branch <name> is the one range run that is LIVE: the shadow run pre-pr starts after its stamp. It runs from a pinned engine,
 * takes no eval flag, needs the head at the tip of the branch and the base at merge-base(fork/main, head), applies an open PR of the branch (draft, author, labels),
 * reserves each attempt as a shadow start, and appends a finish line to cli-pairs/sweep-runs.jsonl after its record.
 * It reads its shadow quota (it reserves nothing) before it pins and again before it takes a slot. At most 2 shadow runs wait for a slot at one time:
 * the next one exits 3. After the wait a head that is no longer the branch tip is refused.
 *
 * Run without LOCAL_REVIEW_PINNED, it pins the engine first: it extracts scripts/ and review-router.config.json at fork/main to
 * <state>/local-review/engine/<sha>/ and starts that copy as a child process. The pinned process refuses (exit 2) when its own file is
 * not under engine/<sha>/. --engine-here (tests only) runs from the current tree and writes trusted:false.
 *
 * One review of one PR head or one --range base..head (reviewHead): skip rules, band route, full or delta range, a slot, the review tree, CONTEXT.md and
 * PROMPT.md, a cap-checked agent run with one retry, the S5 filter, then an append-only record and the ledger end line.
 * P1 records `escalate` only. It posts no label and starts no critic or CodeRabbit run. It never writes coderabbit-paid.jsonl.
 *
 * Exit codes: 0 ok or skip, 1 failed, 2 refused, 3 cap or busy.
 *
 * Known limits:
 * - The fetch lock sits in aux (local-review-fetch beside the records root), so an eval --pr run and the live sweep, each with its own aux, can fetch in one
 *   repository at the same time. Follow-up: put the lock under the git common dir.
 * - A records lock (records.lock in a head folder) is stale only after 30 s with a dead pid. A reused pid keeps it alive: delete that head folder's
 *   records.lock by hand (per head, never a global delete).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
  utimesSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BAND_MODEL, DEFAULT_REPO, EXIT, MODEL_ALLOWLIST, buildAgentEnv, checkShadowRun, defaultLedgerPath, finishRun, isExcluded, prepareReview, reserveRun,
  resolveAgent, runAgent,
} from './cursor-review.mjs';
import { pidAlive, withLock } from './lib/file-lock.mjs';
import { resolveWaitMs as grokWaitMs } from './lib/grok-slots.mjs';
import { run as cursorBackend } from './local-review/backends/cursor.mjs';
import { buildContext, readAtSha } from './local-review/context.mjs';
import { buildEnginePrompt, lastJsonBlock, majorThreshold, PROMPT_PATH, PROMPT_VERSION, PROMPT_VERSIONS } from './local-review/prompt.mjs';
import { buildTrace, condense, contextSha, cursorAgentVersion, writeTraceFiles } from './local-review/trace.mjs';
import { verifyFindings } from './local-review/verify.mjs';
import {
  RECORD_SCHEMA, branchSlug, buildFunnel, homeRel, listRecords, lastReviewedSha, settlePrior, stateRoot as recordsRoot, writeRecord,
} from './local-review/record.mjs';
import {
  SEVERITY_RANK, filterFindings, findingId, isIgnoreFile, isStrippedFile, mapLine, parseHunks, rangeTouched, stripIgnoreFiles,
} from './review-filter.mjs';
import { bandOf } from './review-router.mjs';

const MIN = 60_000;
const SLOT_POLL_MS = 15_000;
/** A review that waits for a slot logs when it starts to wait, then at most once per this many ms. */
const SLOT_LOG_EVERY_MS = 60_000;
/** How long a review waits for one of its slots before it exits 3. local_review.slot_wait_min in review-router.config.json overrides it. */
export const DEFAULT_SLOT_WAIT_MIN = 60;
const SLOT_GRACE_MS = 10 * MIN;
/** How many --live-range (shadow) runs may wait for a slot at one time. A waiting worker holds processes and memory. */
const SHADOW_MAX_WAITING = 2;
const TMP_GRACE_MS = 30 * MIN;
const KEEP_ENGINES = 3;
const SHA40 = /^[0-9a-f]{40}$/;
/** An eval run withholds the PR body: the body of a merged PR now holds the review findings and their fixes. A live review never does. */
export const BODY_WITHHELD = '(PR body withheld for evaluation)';
const RESERVED_SLUGS = new Set(['engine']);
/** Windows folds case and drops trailing dots from a folder name, so Engine and engine. are the engine/ folder there. */
const foldSlug = (slug) => slug.toLowerCase().replace(/\.+$/, '');
const ENV_DROP = Object.freeze(['ANTHROPIC_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'CLAUDE_CODE_MESSAGING_TOKEN']);

/** Engine files whose blob must equal fork/main:<path> for trusted:true (13.3). Paths are relative to the engine root. */
export const ENGINE_FILES = Object.freeze([
  'scripts/github/local-review.mjs', 'scripts/github/cursor-review.mjs', 'scripts/github/review-filter.mjs', 'scripts/github/review-router.mjs',
  'scripts/github/review-status.mjs', 'scripts/github/local-review/context.mjs', 'scripts/github/local-review/prompt.mjs',
  'scripts/github/local-review/record.mjs', 'scripts/github/local-review/trace.mjs', 'scripts/github/lib/file-lock.mjs', 'scripts/github/lib/proc.mjs',
  'scripts/ratchets/review-skip-sync.mjs', 'review-router.config.json',
  'scripts/github/local-review/backends/cursor.mjs', 'scripts/github/lib/grok-slots.mjs', 'scripts/github/lib/findings-repair.mjs',
  'scripts/github/lib/answer-paths.mjs', 'scripts/ratchets/lib/review-md.mjs', 'scripts/github/lib/answer-key.mjs',
  'scripts/github/local-review/verify.mjs', 'scripts/github/local-review/backends/claude.mjs',
]);

/**
 * The landed local_review block (review-router.config.json). A missing block uses these.
 * weekly_live_cap is the weekly cap of live review starts. local-review-sweep.mjs enforces it with its own reader; this file holds only a --live-range run to it.
 */
export const LOCAL_REVIEW_DEFAULTS = Object.freeze({
  enabled: true, bands: ['MID', 'ELEVATED', 'HIGH', 'CRITICAL'], max_concurrent: 2, per_branch_cap: 8, retry_max: 1, slot_wait_min: DEFAULT_SLOT_WAIT_MIN,
  timeout_min: 20, thread_min_confidence: 3, context_cap_kb: 48, skip_authors: ['dependabot[bot]'], headless_daily_cap: 30, weekly_live_cap: 100,
});
const KINDS = {
  enabled: 'bool', bands: 'strings', skip_authors: 'strings', max_concurrent: 'pos', per_branch_cap: 'pos', retry_max: 'nonneg',
  slot_wait_min: 'nonneg', timeout_min: 'pos', thread_min_confidence: 'pos', context_cap_kb: 'pos', headless_daily_cap: 'pos', weekly_live_cap: 'pos',
};
const KIND_OK = {
  bool: (v) => typeof v === 'boolean',
  strings: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  pos: (v) => Number.isInteger(v) && v > 0,
  nonneg: (v) => Number.isInteger(v) && v >= 0,
};

const DEFAULT_BACKEND = 'cursor';
/** The review backends by name. `run` is the agent call (backends/*.mjs). A null run is a reserved name that is not wired: re-p4-wire adds one line. */
export const BACKENDS = Object.freeze({
  cursor: Object.freeze({ run: cursorBackend }),
  claude: Object.freeze({ run: null, refusal: 'backend claude is not wired yet (re-claude-backend, re-p4-wire)' }),
});
/** Lower case only and no trailing dot: Windows folds both in a folder name, so Arm-A and arm-a. would share the record folder of arm-a. */
const ARM_ID = /^[a-z0-9._-]{1,40}$/;
/** An arm id is a folder and ledger name part. Tighter than the seat regex on purpose: no leading "-" (a flag, or an option to git) and no "..". */
const armOk = (arm) => typeof arm === 'string' && ARM_ID.test(arm) && !arm.startsWith('-') && !arm.endsWith('.') && !arm.includes('..');
const modelRefusal = (reason) => ({ ok: false, reason });

/**
 * The model gate, pure: { ok:true, model } or { ok:false, reason }. For every backend it refuses an empty id, auto in any case, a fast variant
 * (-fast suffix or -fast- inside) and any id with haiku. For cursor the id must also be in MODEL_ALLOWLIST (cursor-review.mjs).
 */
export function checkModel(backend, model) {
  const m = typeof model === 'string' ? model : '';
  const low = m.trim().toLowerCase();
  if (!Object.hasOwn(BACKENDS, backend)) return modelRefusal(`unknown backend ${JSON.stringify(backend)}`);
  if (low === '') return modelRefusal('the model id is empty');
  if (low === 'auto') return modelRefusal('model auto is refused: pass an explicit model id');
  if (low.endsWith('-fast') || low.includes('-fast-')) return modelRefusal(`model ${JSON.stringify(m)} is a fast variant: reviews never run in fast mode`);
  if (low.includes('haiku')) return modelRefusal(`model ${JSON.stringify(m)} is refused: reviews never use haiku`);
  if (backend === 'cursor' && !MODEL_ALLOWLIST.has(m)) return modelRefusal(`model ${JSON.stringify(m)} is not allowed: use ${[...MODEL_ALLOWLIST].join(' or ')}`);
  return { ok: true, model: m };
}

/** { base, head } of "<base>..<head>", or { error }. Exactly one "..", two non-empty sides, no "...", no side that starts with "-" or holds a space. */
export function parseRange(text) {
  const t = String(text ?? '');
  const parts = t.split('..');
  const bad = parts.length !== 2 || t.includes('...') || parts.some((x) => !/^[^\s-]\S*$/.test(x));
  return bad ? { error: `--range needs <base>..<head> (one "..", two refs, no "..."), got ${JSON.stringify(t)}` } : { base: parts[0], head: parts[1] };
}

const V2_NEEDS_VERIFY = 'promptVersion v2 needs the verify stage: a run of v2 with verify switched off or missing is refused';

/** The first problem in the target and run flags of a run (parseArgs and reviewHead share it), or null. Runs before any git, gh or ledger call. */
function checkRunOpts(o) {
  const backend = o.backend ?? DEFAULT_BACKEND;
  if (!Object.hasOwn(BACKENDS, backend)) return `--backend needs one of ${Object.keys(BACKENDS).join(', ')}, got ${JSON.stringify(backend)}`;
  if (!BACKENDS[backend].run) return BACKENDS[backend].refusal;
  if (o.promptVersion === 'v2' && o.verify === false) return V2_NEEDS_VERIFY;
  if (o.pr !== undefined && o.range !== undefined) return 'pass --pr or --range, not both';
  if (o.range !== undefined && parseRange(o.range).error) return parseRange(o.range).error;
  if (o.promptVersion !== undefined && !PROMPT_VERSIONS.includes(o.promptVersion)) return `--prompt-version needs ${PROMPT_VERSIONS.join(' or ')}, got ${JSON.stringify(o.promptVersion)}`;
  if (o.arm !== undefined && !armOk(o.arm)) return `--arm needs 1 to 40 characters of [a-z0-9._-], not starting with "-", not ending with "." and not holding "..", got ${JSON.stringify(o.arm)}`;
  // Card re-gate-shadow-run: --live-range makes a --range run a LIVE run (the pre-pr shadow run, before or after the PR exists). It names its branch and takes no eval flag.
  if (o.liveRange !== undefined || o.branch !== undefined) {
    if (o.range === undefined) return '--live-range needs --range <base>..<head>';
    if (o.liveRange !== true) return '--branch is only for --live-range: pass --live-range as well';
    if (typeof o.branch !== 'string' || o.branch === '') return '--live-range needs --branch <name>: the branch whose record folder the run writes';
    if (o.engineHere) return '--live-range runs from a pinned engine only: it takes no --engine-here';
    if (o.evalRun) return '--live-range is a live run: it is never an eval run (evalRun)';
    const evalFlag = ['promptVersion', 'model', 'backend', 'arm'].find((k) => o[k] !== undefined);
    if (evalFlag) return `--live-range is a live run: it takes none of --prompt-version, --model, --backend or --arm (got ${evalFlag})`;
  }
  const model = o.model === undefined ? { ok: true } : checkModel(backend, o.model);
  return model.ok ? null : model.reason;
}

const NON_DEFAULT_FLAGS = Object.freeze([['range', '--range'], ['promptVersion', '--prompt-version'], ['model', '--model'], ['backend', '--backend'], ['arm', '--arm']]);

/**
 * Why a run is not the default path, or null. Decided from the flags alone, before any pin, git, gh or ledger work: a run is non-default when
 * any of --range, --prompt-version, --model, --backend or --arm is present, whatever its value (a flag that repeats the default is still a flag run).
 */
function nonDefaultWhy(o) {
  const hit = NON_DEFAULT_FLAGS.find(([key]) => o[key] !== undefined && !(key === 'range' && o.liveRange === true)); // --live-range: a range run on the live path
  return hit ? `a run with ${hit[1]}` : null;
}

const badInput = (msg) => Object.assign(new Error(msg), { code: 'BAD_INPUT' });
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 3)}...` : String(s));
const splitZ = (t) => String(t ?? '').split('\0').filter(Boolean);

// ---------- config ----------

/** { ok, cfg, full } or { ok:false, reason }. A missing local_review block uses the defaults; a wrong type is refused. */
export function loadConfig(file, read = (f) => readFileSync(f, 'utf8')) {
  let full;
  try { full = JSON.parse(read(file)); } catch (err) { return { ok: false, reason: `cannot read ${file}: ${err.message}` }; }
  const block = full?.local_review ?? {};
  if (block === null || typeof block !== 'object' || Array.isArray(block)) return { ok: false, reason: 'local_review must be an object' };
  for (const [key, kind] of Object.entries(KINDS)) {
    if (key in block && !KIND_OK[kind](block[key])) return { ok: false, reason: `local_review.${key} has the wrong type (${kind})` };
  }
  return { ok: true, cfg: { ...LOCAL_REVIEW_DEFAULTS, ...block }, full };
}

// ---------- state paths, git, gh ----------

/** Every state path. records = the injectable root (record.mjs stateRoot); the other files sit next to it so a slug folder never collides. */
function statePaths(deps, env) {
  const records = recordsRoot({ stateRoot: deps.stateRoot, env });
  const aux = deps.stateDir ?? path.dirname(records);
  return {
    records, aux, engineRoot: path.join(records, 'engine'),
    slots: path.join(aux, 'local-review-slots.json'),
    ledger: path.join(aux, 'local-review-ledger.jsonl'),
    fetchLock: path.join(aux, 'local-review-fetch'),
    cursorLedger: deps.cursorLedger ?? env.CURSOR_REVIEW_LEDGER ?? path.join(aux, 'cursor-review-ledger.jsonl'),
  };
}

function defaultGit(root) {
  return (args, { input, env } = {}) => {
    const r = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
      cwd: root, input, encoding: 'utf8', windowsHide: true, maxBuffer: 512 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env,
    });
    if (r.error) return { status: null, stdout: '', stderr: r.error.message };
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

function gitOut(git, args, opts) {
  const r = git(args, opts);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr ?? '').trim()}`);
  return r.stdout;
}

function defaultGh(repo) {
  return (args) => {
    const personal = path.join(os.homedir(), '.config', 'gh-personal');
    const dir = process.env.GH_CONFIG_DIR || (existsSync(personal) ? personal : undefined);
    const env = { ...process.env, ...(dir ? { GH_CONFIG_DIR: dir } : {}) };
    const out = execFileSync('gh', args, { encoding: 'utf8', env, timeout: 60_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    return JSON.parse(out);
  };
}

/** Fetch under the fetch lock; one retry when git reports index.lock. Returns the git result, or { status:null, stderr } on a lock refusal. */
function fetchLocked(d, args) {
  mkdirSync(path.dirname(d.fetchLock), { recursive: true });
  const attempt = () => d.withLock(d.fetchLock, { lockWaitMs: 120_000, lockStaleMs: 120_000 }, () => d.git(['fetch', '--quiet', ...args]));
  let r = attempt();
  if (r?.ok === false) return { status: null, stderr: r.detail ?? 'the fetch lock is held' };
  if (r.status !== 0 && /index\.lock/.test(r.stderr ?? '')) r = attempt();
  return r?.ok === false ? { status: null, stderr: r.detail ?? 'the fetch lock is held' } : r;
}

// ---------- pinEngine ----------

const blobSha = (file) => {
  try {
    const buf = readFileSync(file);
    return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
  } catch { return null; }
};

/** Every file under dir as Map<"rel/path", git blob sha>. */
function blobMap(dir, rel = '', out = new Map()) {
  for (const ent of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) blobMap(dir, childRel, out);
    else out.set(childRel, blobSha(path.join(dir, childRel)));
  }
  return out;
}

/**
 * True when dir holds exactly the engine files of commit `sha`: same paths, same blobs (`git ls-tree -r`). A pinned folder that someone edited,
 * trimmed or added to is not intact (13.3), so the code that runs is always the fork/main blob.
 */
function engineIntact({ git, sha, dir }) {
  const r = git(['ls-tree', '-r', '-z', sha, '--', 'scripts', 'review-router.config.json']);
  if (r.status !== 0) return false;
  const want = new Map(splitZ(r.stdout).map((e) => /^\d+ blob ([0-9a-f]{40})\t([\s\S]+)$/.exec(e)).map((m) => (m ? [m[2], m[1]] : [null, null])));
  try {
    const have = blobMap(dir);
    return have.size === want.size && [...want].every(([p, b]) => b !== null && have.get(p) === b);
  } catch { return false; }
}

/** Puts the staged engine at dir. A folder already there is kept when it is intact (another run won the race), else moved aside into work. */
function placeEngine({ stage, dir, work, intact }) {
  if (existsSync(dir)) {
    if (intact()) return;
    renameSync(dir, path.join(work, 'replaced'));
  }
  try { renameSync(stage, dir); } catch (err) { if (!(existsSync(dir) && intact())) throw err; }
}

function extractEngine({ git, sha, dir, engineRoot }) {
  mkdirSync(engineRoot, { recursive: true });
  const work = mkdtempSync(path.join(engineRoot, '.tmp-'));
  const stage = path.join(work, 'tree');
  try {
    const env = { GIT_INDEX_FILE: path.join(work, 'index') };
    gitOut(git, ['read-tree', sha], { env });
    const list = gitOut(git, ['ls-files', '-z', '--', 'scripts', 'review-router.config.json'], { env });
    if (!splitZ(list).includes('scripts/github/local-review.mjs')) return { ok: false, reason: `fork/main (${sha}) holds no review engine` };
    gitOut(git, ['checkout-index', '-f', '-z', '--stdin', `--prefix=${stage.replaceAll('\\', '/')}/`], { env, input: list });
    placeEngine({ stage, dir, work, intact: () => engineIntact({ git, sha, dir }) });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `engine extract failed: ${err.message}` };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Keeps the newest `keep` engine folders (and `current`). Folders are named by sha; temp folders start with a dot.
 * Only a folder that holds an engine copy is a candidate: a record head folder can share this directory on a case-folding disk.
 */
function pruneEngines(engineRoot, keep, current) {
  let names = [];
  const isCopy = (n) => existsSync(path.join(engineRoot, n, ENGINE_FILES[0]));
  try { names = readdirSync(engineRoot).filter((n) => SHA40.test(n) && isCopy(n)); } catch { return; }
  const aged = names.map((n) => ({ n, t: statSync(path.join(engineRoot, n)).mtimeMs })).sort((a, b) => b.t - a.t);
  const keepSet = new Set([current, ...aged.slice(0, keep).map((x) => x.n)]);
  for (const { n } of aged) if (!keepSet.has(n)) rmSync(path.join(engineRoot, n), { recursive: true, force: true });
}

/**
 * Pins the engine: fetch fork main (under the fetch lock), extract scripts/ + review-router.config.json at fork/main into
 * <engineRoot>/<sha>/, keep 3 folders. { ok, engineSha, dir, warning? } or { ok:false, reason }.
 * deps (tests): { git, withLock, stateRoot, stateDir, remote }.
 */
export function pinEngine({ root, env = process.env } = {}, deps = {}) {
  const P = statePaths(deps, env);
  const d = { git: deps.git ?? defaultGit(root), withLock: deps.withLock ?? withLock, fetchLock: P.fetchLock };
  const remote = deps.remote ?? 'fork';
  const fetched = fetchLocked(d, [remote, 'main']);
  const warning = fetched.status === 0 ? undefined : `fetch ${remote} main failed, the last fetched ref is used: ${clip(String(fetched.stderr ?? '').trim(), 200)}`;
  const sha = String(d.git(['rev-parse', '--verify', '--quiet', `${remote}/main^{commit}`]).stdout ?? '').trim();
  if (!SHA40.test(sha)) return { ok: false, reason: `cannot resolve ${remote}/main` };
  const dir = path.join(P.engineRoot, sha);
  if (existsSync(dir) && engineIntact({ git: d.git, sha, dir })) {
    try { const t = new Date(); utimesSync(dir, t, t); } catch { /* best effort */ }
  } else {
    const x = extractEngine({ git: d.git, sha, dir, engineRoot: P.engineRoot });
    if (!x.ok) return x;
  }
  pruneEngines(P.engineRoot, KEEP_ENGINES, sha);
  return { ok: true, engineSha: sha, dir, ...(warning ? { warning } : {}) };
}

/** The real path of p, with the part below the deepest existing folder kept as written (a folder not made yet has no real path). */
function realDeep(p) {
  const abs = path.resolve(p);
  try { return realpathSync(abs); } catch {
    const up = path.dirname(abs);
    return up === abs ? abs : path.join(realDeep(up), path.basename(abs));
  }
}

const realOr = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };

/** True when selfPath sits strictly under <engineRoot>/<sha>/. */
function underPinned(selfPath, engineRoot, sha) {
  const rel = path.relative(realOr(path.join(engineRoot, sha)), realOr(selfPath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * The pin rule. LOCAL_REVIEW_PINNED=<sha> needs selfPath under engine/<sha>/ (else refused). With no pin, only --engine-here runs (trusted:false).
 * { ok, pinned, engineSha } or { ok:false, reason }.
 */
export function checkPin({ env = process.env, selfPath, engineRoot, engineHere = false }) {
  const sha = env.LOCAL_REVIEW_PINNED;
  if (sha) {
    if (!SHA40.test(sha)) return { ok: false, reason: `LOCAL_REVIEW_PINNED is not a 40-character sha: ${clip(sha, 60)}` };
    if (!underPinned(selfPath, engineRoot, sha)) return { ok: false, reason: `this process runs from ${selfPath}, not from ${path.join(engineRoot, sha)}: refused` };
    return { ok: true, pinned: true, engineSha: sha };
  }
  if (engineHere) return { ok: true, pinned: false, engineSha: null };
  return { ok: false, reason: 'not started from a pinned engine copy: run without LOCAL_REVIEW_PINNED so the engine pins itself, or pass --engine-here (tests only)' };
}

/**
 * trusted:true needs every engine file blob to equal `<sha>:<path>` (13.3), where sha is `<remote>/main` resolved ONCE here. That sha is mainSha, and the
 * record stores it as engineMainSha, so the record names the commit the blobs were compared with. When it does not resolve to 40 hex, nothing is compared:
 * { trusted:false, mismatched: every file, mainSha: null }.
 */
export function computeTrust({ selfRoot, git, remote = 'fork', files = ENGINE_FILES }) {
  const m = git(['rev-parse', '--verify', '--quiet', `${remote}/main^{commit}`]);
  const resolved = String(m.stdout ?? '').trim();
  const mainSha = m.status === 0 && SHA40.test(resolved) ? resolved : null;
  if (mainSha === null) return { trusted: false, mismatched: [...files], mainSha: null };
  const r = git(['rev-parse', ...files.map((f) => `${mainSha}:${f}`)]);
  const want = r.status === 0 ? String(r.stdout).split(/\r?\n/).filter(Boolean) : [];
  const mismatched = files.filter((f, i) => {
    const have = blobSha(path.join(selfRoot, f));
    return have === null || have !== want[i];
  });
  return { trusted: mismatched.length === 0, mismatched, mainSha };
}

// ---------- resolveTarget ----------

/** [{ filename, previous_filename? }] from `git diff --name-status -M -z`. */
export function parseNameStatus(text) {
  const t = String(text ?? '').split('\0');
  const out = [];
  for (let i = 0; i < t.length && t[i] !== '';) {
    const status = t[i++];
    if (/^[RC]/.test(status)) { const oldName = t[i++]; out.push({ filename: t[i++], previous_filename: oldName }); } else out.push({ filename: t[i++] });
  }
  return out.filter((f) => f.filename);
}

function ensureCommit(d, sha, refs) {
  const have = () => d.git(['cat-file', '-e', `${sha}^{commit}`]).status === 0;
  for (const ref of refs) {
    if (have()) return;
    fetchLocked(d, [d.remote, ref]);
  }
  if (!have()) throw badInput(`commit ${sha} is not available after fetch`);
}

function fetchDeps(root, deps, env) {
  const P = statePaths(deps, env);
  return { git: deps.git ?? defaultGit(root), withLock: deps.withLock ?? withLock, fetchLock: P.fetchLock, remote: deps.remote ?? 'fork' };
}

/** A changed file stays in the review when its new or its old name is outside TREE_EXCLUDES: a rename into an excluded folder still changes the old path. */
const keepFile = (f) => !isExcluded(f.filename) || (Boolean(f.previous_filename) && !isExcluded(f.previous_filename));

/**
 * One gh read of the PR, then the commits (fetched under the fetch lock when missing), the merge base and the changed files
 * (`git diff --name-status -M -z`, minus TREE_EXCLUDES). Throws BAD_INPUT when gh returns no head or base.
 * -> { pr, head, pullBaseSha, mergeBase, pull, files, branch }
 */
export async function resolveTarget({ root, pr, gh, repo = DEFAULT_REPO }, deps = {}) {
  const d = fetchDeps(root, deps, deps.env ?? process.env);
  const pull = await gh(['api', `repos/${repo}/pulls/${pr}`]);
  const head = pull?.head?.sha;
  const pullBaseSha = pull?.base?.sha;
  const baseRef = pull?.base?.ref;
  if (!SHA40.test(String(head)) || !SHA40.test(String(pullBaseSha)) || !baseRef) throw badInput(`PR ${pr}: gh returned no usable head sha, base sha or base ref`);
  ensureCommit(d, head, [`pull/${pr}/head`]);
  ensureCommit(d, pullBaseSha, [baseRef, pullBaseSha]);
  const mergeBase = gitOut(d.git, ['merge-base', pullBaseSha, head]).trim();
  const files = parseNameStatus(gitOut(d.git, ['diff', '--name-status', '-M', '-z', mergeBase, head])).filter(keepFile);
  return { pr, head, pullBaseSha, mergeBase, pull, files, branch: pull.head.ref };
}

function revParseCommit(git, side) {
  const r = git(['rev-parse', '--verify', '--end-of-options', `${side}^{commit}`]);
  const sha = String(r.stdout ?? '').trim();
  if (r.status !== 0 || !SHA40.test(sha)) throw badInput(`range side ${JSON.stringify(side)} is not a commit in this repository (nothing is fetched)`);
  return sha;
}

/**
 * The target of --range <base>..<head>: both sides resolved to commits with local git only (no fetch, no gh: seed refs are local), the merge base and
 * the changed files (the same diff and exclude rule as resolveTarget). The pull is a synthetic one with no body and no labels.
 * Throws BAD_INPUT for a malformed range, an unknown ref or no merge base. -> the resolveTarget shape with pr null and range '<base40>..<head40>'
 */
export function resolveRangeTarget({ root, range }, deps = {}) {
  const parsed = parseRange(range);
  if (parsed.error) throw badInput(parsed.error);
  const git = deps.git ?? defaultGit(root);
  const base = revParseCommit(git, parsed.base);
  const head = revParseCommit(git, parsed.head);
  const mb = git(['merge-base', base, head]);
  const mergeBase = String(mb.stdout ?? '').trim();
  if (mb.status !== 0 || !SHA40.test(mergeBase)) throw badInput(`range ${base.slice(0, 8)}..${head.slice(0, 8)} has no merge base`);
  const files = parseNameStatus(gitOut(git, ['diff', '--name-status', '-M', '-z', mergeBase, head])).filter(keepFile);
  const pull = { title: `range ${base.slice(0, 8)}..${head.slice(0, 8)}`, body: '', labels: [], draft: false, user: null };
  return { pr: null, range: `${base}..${head}`, head, pullBaseSha: base, mergeBase, pull, files, branch: `range-${base.slice(0, 12)}` };
}

// ---------- routeBand ----------

/** { band, detail, model|null, escalate } from the landed bandOf. HIGH or CRITICAL escalate to the critic; a security-tier file adds coderabbit. */
export function routeBand({ files, configAtBase, labels = [] }) {
  const detail = bandOf(files, configAtBase, { labels });
  if (!detail) return { band: null, detail: null, model: null, escalate: [] };
  const escalate = [];
  if (detail.band === 'HIGH' || detail.band === 'CRITICAL') escalate.push('critic');
  if (detail.securityTier?.length > 0) escalate.push('coderabbit');
  return { band: detail.band, detail, model: BAND_MODEL[detail.band] ?? null, escalate };
}

// ---------- resolveRange ----------

const isComplete = (rec) => rec?.status === 'ok' && rec?.coverage?.complete === true;

/**
 * 'done' when a complete record exists at this head, 'delta' from the newest complete record whose head is an ancestor, else 'full'.
 * --fresh is always 'full'. trustedOnly skips records with trusted:false.
 * deps: { stateRoot, env, isAncestor(candidate, head) }.
 */
export function resolveRange({ branch, head, fresh = false, trustedOnly = false }, deps = {}) {
  if (fresh) return { mode: 'full', from: null };
  const rec = { stateRoot: deps.stateRoot, env: deps.env };
  const here = listRecords({ branch, head }, rec).records.some(({ record }) => isComplete(record) && (!trustedOnly || record.trusted === true));
  if (here) return { mode: 'done', from: head };
  const from = lastReviewedSha({ branch, head, isAncestor: deps.isAncestor, trustedOnly }, rec);
  return from && from !== head ? { mode: 'delta', from } : { mode: 'full', from: null };
}

// ---------- slots ----------

function readSlots(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(j?.active) ? j.active.filter((e) => e && typeof e === 'object') : [];
  } catch { return []; }
}

function writeSlots(file, active) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ active }, null, 2)}\n`);
  renameSync(tmp, file);
}

function slotDeps(deps) {
  return {
    now: deps.now ?? Date.now, pidAlive: deps.pidAlive ?? pidAlive, pid: deps.pid ?? process.pid,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), lockWaitMs: deps.lockWaitMs ?? 5000, pollMs: deps.pollMs ?? SLOT_POLL_MS, log: deps.log ?? (() => {}),
  };
}

/** The waiting list sits beside slots.json, in its own file: an older engine copy rewrites slots.json with the active list only. */
const waitingFile = (file) => `${file.replace(/\.json$/, '')}.waiting.json`;

/**
 * Call under the slot lock. True when runKey holds a waiting place (it takes a free one). A waiter with a dead pid, or older than its own wait limit,
 * holds none. An entry with no stored limit (an older engine copy wrote it) is judged by the caller's.
 */
function holdPlace(file, runKey, { maxWaiting, waitMs }, d, t) {
  const list = waitingFile(file);
  const live = readSlots(list).filter((e) => d.pidAlive(e.pid) && t - Date.parse(e.startedAt) <= (e.waitMs ?? waitMs) + SLOT_GRACE_MS);
  if (live.some((e) => e.runKey === runKey)) return true;
  if (live.length >= maxWaiting) return false;
  writeSlots(list, [...live, { runKey, pid: d.pid, startedAt: new Date(t).toISOString(), waitMs }]);
  return true;
}

/**
 * Takes runKey off the waiting list, under the slot lock. A held lock or a failed write leaves the entry (it stops counting when this process ends)
 * and never throws: the caller may hold a slot by now.
 */
function leavePlace(file, runKey, d) {
  try {
    withLock(file, { lockWaitMs: d.lockWaitMs, lockStaleMs: 30_000 }, () => {
      const list = waitingFile(file);
      writeSlots(list, readSlots(list).filter((e) => e.runKey !== runKey));
    });
  } catch (err) {
    d.log(`waiting list not updated: ${err.message}`);
  }
}

function tryTake({ file, runKey, max, timeoutMs, sole, queue }, d) {
  mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file, { lockWaitMs: d.lockWaitMs, lockStaleMs: 30_000 }, () => {
    const t = d.now();
    const alive = (e) => d.pidAlive(e.pid) && t - Date.parse(e.startedAt) <= timeoutMs + SLOT_GRACE_MS;
    const live = readSlots(file).filter(alive);
    if (sole && live.some((e) => String(e.runKey).startsWith(sole))) return { ok: false, reason: 'same-head' };
    if (live.length >= max) {
      if (queue && !holdPlace(file, runKey, queue, d, t)) return { ok: false, reason: 'queue-full' };
      return { ok: false, reason: 'busy', active: live.length };
    }
    writeSlots(file, [...live, { runKey, pid: d.pid, startedAt: new Date(t).toISOString() }]);
    return { ok: true };
  });
}

/**
 * Takes one of `max` slots in slots.json ({active:[{runKey,pid,startedAt}]}), under the lock only for the take. Entries with a dead pid or an age
 * over timeoutMs + 10 min are dropped. At the limit it polls every 15 s until waitMs has passed and logs when it starts to wait and then about once a minute.
 * With `sole` (a runKey prefix) a live holder of that prefix refuses at once.
 * With `maxWaiting` the run waits only while it holds one of that many places on the waiting list (all callers with maxWaiting share the list), and it
 * leaves the list when this call ends. No free place: reason 'queue-full' at once.
 * -> { ok:true } | { ok:false, reason:'busy'|'lock'|'same-head'|'queue-full' }. deps (tests): { now, pidAlive, pid, sleep, lockWaitMs, pollMs, log }.
 */
export async function takeSlot({ runKey, max, timeoutMs, waitMs, file, sole, maxWaiting }, deps = {}) {
  const d = slotDeps(deps);
  const began = d.now();
  const deadline = began + waitMs;
  const queue = maxWaiting !== undefined && waitMs > 0 ? { maxWaiting, waitMs } : null;
  let lastLogAt = -Infinity;
  let waits = false;
  try {
    for (;;) {
      const r = tryTake({ file, runKey, max, timeoutMs, sole, queue }, d);
      if (r.ok || r.reason !== 'busy') return r;
      waits = true;
      const left = deadline - d.now();
      if (left <= 0) return r;
      const waited = d.now() - began;
      if (waited - lastLogAt >= SLOT_LOG_EVERY_MS) {
        lastLogAt = waited;
        d.log(`waiting for a review slot: ${r.active} of ${max} slots busy; waited ${Math.round(waited / 1000)} s of ${Math.round(waitMs / 1000)} s`);
      }
      await d.sleep(Math.min(d.pollMs, left));
    }
  } finally {
    if (queue && waits) leavePlace(file, runKey, d);
  }
}

/** Removes the runKey from slots.json under the lock. { ok:true } or { ok:false, reason:'lock' } (the entry then ages out). */
export function releaseSlot({ runKey, file }, deps = {}) {
  const d = slotDeps(deps);
  mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file, { lockWaitMs: d.lockWaitMs, lockStaleMs: 30_000 }, () => {
    writeSlots(file, readSlots(file).filter((e) => e.runKey !== runKey));
    return { ok: true };
  });
}

// ---------- env and sweep ----------

/** The agent env: buildAgentEnv (drops ANTHROPIC_API_KEY, GH_TOKEN, GITHUB_TOKEN) minus CLAUDE_CODE_MESSAGING_TOKEN. */
export function buildEngineEnv(base = process.env, platform = process.platform) {
  const env = buildAgentEnv(base, platform);
  for (const k of ENV_DROP) delete env[k];
  return env;
}

/** Removes tmpRoot/cursor-review-* folders older than maxAgeMs. Returns the names removed. Never throws. */
export function sweepTmp({ tmpRoot = os.tmpdir(), maxAgeMs, now = Date.now() }) {
  const removed = [];
  let names = [];
  try { names = readdirSync(tmpRoot); } catch { return removed; }
  for (const n of names.filter((x) => x.startsWith('cursor-review-'))) {
    const p = path.join(tmpRoot, n);
    try {
      const st = lstatSync(p);
      if (!st.isDirectory() || now - st.mtimeMs <= maxAgeMs) continue;
      rmSync(p, { recursive: true, force: true });
      removed.push(n);
    } catch { /* best effort */ }
  }
  return removed;
}

// ---------- reviewHead ----------

/** The open-PR read of --live-range: the first open pull of <owner>:<branch>, or null for an empty list. Throws when gh gives no list, or an empty first entry. */
const openPrReader = (gh) => async ({ branch, repo }) => {
  const head = encodeURIComponent(`${repo.split('/')[0]}:${branch}`);
  const list = await gh(['api', `repos/${repo}/pulls?head=${head}&state=open`]);
  if (!Array.isArray(list)) throw new Error('gh gave no list of pulls');
  if (list.length === 0) return null;
  if (!list[0]) throw new Error('gh gave a list entry that is not a pull');
  return list[0];
};

function makeDeps(opts, deps) {
  const env = deps.env ?? process.env;
  const root = opts.root ?? deps.root ?? process.cwd();
  const selfPath = deps.selfPath ?? fileURLToPath(import.meta.url);
  const P = statePaths(deps, env);
  const git = deps.git ?? defaultGit(root);
  const gh = deps.gh ?? defaultGh(opts.repo ?? DEFAULT_REPO);
  return {
    env, root, P, git, selfPath, platform: deps.platform ?? process.platform, now: deps.now ?? Date.now, grep: deps.grep,
    selfRoot: deps.selfRoot ?? path.resolve(path.dirname(selfPath), '..', '..'),
    configPath: deps.configPath ?? path.resolve(path.dirname(selfPath), '..', '..', 'review-router.config.json'),
    gh, repo: opts.repo ?? DEFAULT_REPO, readOpenPr: deps.readOpenPr ?? openPrReader(gh),
    withLock: deps.withLock ?? withLock, fetchLock: P.fetchLock, remote: deps.remote ?? 'fork',
    backend: deps.backend ?? BACKENDS[opts.backend ?? DEFAULT_BACKEND]?.run, stages: deps.stages ?? RUN_STAGES, live: liveOf(deps), runAgent: deps.runAgent ?? runAgent, reserveRun: deps.reserveRun ?? reserveRun, finishRun: deps.finishRun ?? finishRun,
    writeRecord: deps.writeRecord ?? writeRecord, prepareReview: deps.prepareReview ?? prepareReview,
    readAtSha: deps.readAtSha ?? ((r, s, p) => readAtSha(r, s, p)), agent: deps.agent, agentVersion: deps.agentVersion ?? cursorAgentVersion, writeTraceFiles: deps.writeTraceFiles ?? writeTraceFiles,
    slotDeps: { now: deps.now, pidAlive: deps.pidAlive, pid: deps.pid, sleep: deps.sleep, lockWaitMs: deps.lockWaitMs, pollMs: deps.pollMs, log: deps.stderr ? (m) => deps.stderr(`local-review: ${m}`) : undefined },
    tmpRoot: deps.tmpRoot ?? os.tmpdir(),
    log: deps.stderr ?? (() => {}),
  };
}

function refuse(d, exit, reason) {
  d.log(`local-review: ${reason}`);
  return { exit, recordPath: null, skipReason: null, reason };
}

function skip(d, row) {
  mkdirSync(d.P.aux, { recursive: true });
  appendFileSync(d.P.ledger, `${JSON.stringify({ ts: new Date(d.now()).toISOString(), phase: 'skip', ...row })}\n`);
  d.log(`local-review: skip ${row.reason}`);
  return { exit: EXIT.OK, recordPath: null, skipReason: row.reason };
}

/** A skip row of this run. A flag run never reaches the live ledger (runHead refuses it first), so a skip row needs no guard of its own. */
const skipRow = (s, reason) => skip(s.d, { pr: s.opts.pr, ...(s.opts.range === undefined ? {} : { range: s.opts.range }), head: s.target?.head ?? null, branch: s.target?.branch ?? null, reason });

function baseConfig(s) {
  const { d, target } = s;
  try {
    const text = d.readAtSha(d.root, target.mergeBase, 'review-router.config.json');
    if (text !== null && text !== undefined) return JSON.parse(text);
    s.problems.push('review-router.config.json not found at the merge base: the pinned copy sets the band rules');
  } catch (err) {
    s.problems.push(`review-router.config.json at the merge base is unusable (${clip(err.message, 120)}): the pinned copy sets the band rules`);
  }
  return s.full;
}

const labelReadable = (l) => typeof (typeof l === 'string' ? l : l?.name) === 'string';

/** True when head is the commit refs/heads/<branch> names now. */
function atTip(d, branch, head) {
  const tip = d.git(['show-ref', '--verify', '--hash', `refs/heads/${branch}`]);
  return tip.status === 0 && String(tip.stdout).trim() === head;
}

const OPEN_PR_RETRY_MS = 2000;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * The open-PR read, tried a second time after a short wait: one network stop must not end the run. When both reads fail, a skip row
 * names the head, so the lists show a head with no review, and the run is still refused.
 */
async function readOpenPrTwice(s, target) {
  const { d, opts: { branch } } = s;
  const read = () => d.readOpenPr({ branch, repo: d.repo });
  try { return await read(); } catch { await (d.slotDeps.sleep ?? pause)(OPEN_PR_RETRY_MS); }
  try { return await read(); } catch (err) {
    const why = clip(err?.message ?? err, 120);
    skip(d, { pr: s.opts.pr, range: s.opts.range, head: target.head, branch, reason: `open-pr-unreadable: ${why}` });
    throw badInput(`--live-range: the open PR of ${branch} cannot be read (${why})`);
  }
}

/**
 * The guards of --live-range, and what an open PR adds to the synthetic pull (draft, author, labels). The record folder is the branch's, where READY reads it.
 * Throws BAD_INPUT (exit 2) when the head is not the tip of refs/heads/<branch>, the range base is not merge-base(<remote>/main, head), or the open PR, its
 * author or its labels cannot be read.
 */
async function liveTarget(s, target) {
  const { d, opts: { branch } } = s;
  if (!atTip(d, branch, target.head)) throw badInput(`--live-range: ${target.head.slice(0, 8)} is not the tip of refs/heads/${branch}`);
  const base = d.git(['merge-base', target.head, `refs/remotes/${d.remote}/main`]);
  if (base.status !== 0 || String(base.stdout).trim() !== target.pullBaseSha) throw badInput(`--live-range: the range base ${target.pullBaseSha.slice(0, 8)} is not merge-base(${d.remote}/main, head)`);
  const pr = await readOpenPrTwice(s, target);
  if (pr === null) return { ...target, branch };
  const login = pr?.user?.login;
  if (typeof login !== 'string' || login === '' || !Array.isArray(pr.labels) || !pr.labels.every(labelReadable)) throw badInput(`--live-range: the author or the labels of the open PR of ${branch} cannot be read`);
  return { ...target, branch, pull: { ...target.pull, draft: pr.draft === true, user: pr.user, labels: pr.labels } };
}

/** The target of the run: a --range from local git, else the PR through gh. */
async function loadTarget(s) {
  const { d, opts } = s;
  if (opts.range !== undefined) {
    const target = resolveRangeTarget({ root: d.root, range: opts.range }, { git: d.git });
    return opts.liveRange === true ? liveTarget(s, target) : target;
  }
  return resolveTarget({ root: d.root, pr: opts.pr, gh: d.gh, repo: d.repo }, { git: d.git, withLock: d.withLock, stateDir: d.P.aux, stateRoot: d.P.records, env: d.env, remote: d.remote });
}

async function stepTarget(s) {
  const { d } = s;
  try {
    s.target = await loadTarget(s);
    s.slug = branchSlug(s.target.branch);
  } catch (err) {
    return refuse(d, err.code === 'BAD_INPUT' || /branch name/.test(err.message) ? EXIT.REFUSED : EXIT.FAILED, err.message);
  }
  if (RESERVED_SLUGS.has(foldSlug(s.slug))) return refuse(d, EXIT.REFUSED, `branch name "${s.target.branch}" collides with the engine folder`);
  const { pull } = s.target;
  if (pull.draft === true) return skipRow(s, 'draft');
  if (s.cfg.skip_authors.includes(pull.user?.login)) return skipRow(s, `author ${pull.user.login} is on the skip list`);
  return null;
}

function stepBand(s) {
  const labels = (s.target.pull.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
  s.route = routeBand({ files: s.target.files, configAtBase: baseConfig(s), labels });
  if (!s.route.band) return refuse(s.d, EXIT.REFUSED, 'no matrix block in the band config: the band cannot be set');
  if (!s.cfg.bands.includes(s.route.band) || !s.route.model) return skipRow(s, `band ${s.route.band} is not reviewed`);
  return null;
}

/** True when dir is the live root or sits under it. Real paths (the deepest folder that exists), so a short name or a link cannot hide it. */
function underRoot(dir, live) {
  const rel = path.relative(realDeep(live), realDeep(dir));
  // Only '..' or '../...' leaves the root: a child folder may be named '..eval'.
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

const sameDir = (a, b) => path.relative(realDeep(a), realDeep(b)) === '';

/** True when a and b name the same file once links are resolved (path.relative folds case on Windows). */
const sameFile = (a, b) => path.relative(realDeep(a), realDeep(b)) === '';

/** True when a and b are one folder or one holds the other (real paths), so neither can sit inside the other. */
const nested = (a, b) => underRoot(a, b) || underRoot(b, a);

/**
 * The reason a flag run may not use these state paths, or null. They are live when the records root and the live root are one folder or one holds
 * the other (a parent root can make a final folder inside the live root), when the cursor ledger sits under the live root, when the slots and ledgers
 * folder is the live root's parent (design note 3a), when the cursor ledger file sits in that parent folder, or when the cursor ledger is the live default ledger (`live.cursorLedger`, defaultLedgerPath with
 * no override: the cap and the usage report read it). live = { root, cursorLedger }. Paths in the reason are written ~/... (homeRel).
 */
function liveClash(why, P, live) {
  if (!why) return null;
  const root = homeRel(live.root);
  if (nested(P.records, live.root) || sameDir(P.aux, path.dirname(live.root))) return `${why} would write in or around the live state root ${root}: set LOCAL_REVIEW_STATE_DIR to another folder`;
  if (underRoot(P.cursorLedger, live.root)) return `${why} would write its cursor ledger under the live state root ${root}: set CURSOR_REVIEW_LEDGER to another file`;
  if (sameDir(path.dirname(P.cursorLedger), path.dirname(live.root))) return `${why} would write its cursor ledger in the live state folder ${homeRel(path.dirname(live.root))}, beside the live root: set CURSOR_REVIEW_LEDGER to another file`;
  if (sameFile(P.cursorLedger, live.cursorLedger)) return `${why} would write to the live cursor ledger ${homeRel(live.cursorLedger)}: set CURSOR_REVIEW_LEDGER to another file`;
  return null;
}

/** The live paths of a run: the injected ones (tests), else the real defaults with no environment override. */
const liveOf = (deps) => ({ root: deps.liveStateRoot ?? recordsRoot({ env: {} }), cursorLedger: deps.liveCursorLedger ?? defaultLedgerPath({}) });

/** The cap ref of a live run on a branch folder name. */
const branchRef = (slug) => `branch-${slug}`;

/** The result of a start the ledger refuses: a lock or an unreadable ledger is a failure (exit 1), every limit is exit 3. */
const refuseStart = (d, stopped) => refuse(d, ['lock', 'ledger-unreadable'].includes(stopped.reason) ? EXIT.FAILED : EXIT.CAP, stopped.detail ?? `${stopped.reason} reached (${stopped.count})`);

/**
 * The shadow quota of a --live-range run, read only (card re-gate-shadow-run, E6): the refusal result, or null when a start has room now. It is read
 * before the costly work (the pin, the open-PR read, the slot wait, the review tree). reserveRun stays the authority.
 */
function shadowQuotaStop(d, branch, liveCap) {
  let ref;
  try { ref = branchRef(branchSlug(branch)); } catch { return null; } // the target step refuses a bad branch name
  const r = checkShadowRun(d.P.cursorLedger, ref, { now: d.now, liveCap });
  return r.ok ? null : refuseStart(d, r);
}

/**
 * The cap ref of a run. An eval run (evalRun) has its own ref, so it neither eats the live per-branch cap nor meets it. The eval budget caps it
 * (review-eval/budget.mjs). A flag run adds its arm key, so two arms on one head or range have two refs.
 */
function refOf(s) {
  const { target } = s;
  const arm = s.armKey === null ? '' : `-${s.armKey}`;
  if (target.range && s.opts.liveRange !== true) return `eval-range-${target.pullBaseSha.slice(0, 8)}-${target.head.slice(0, 8)}${arm}`;
  return s.evalRun ? `eval-${target.pr}-${target.head.slice(0, 8)}${arm}` : branchRef(s.slug);
}

/**
 * The record folder of a flag run: range-<base12>-<arm key> for a range, <PR branch>-<arm key> for a PR, so each arm has its own folder and the
 * stored majorsOpen (the union at a head) counts one arm only. Set here, not in the target step: the default arm key needs the model.
 */
function armBranch(s) {
  const branch = s.target.range ? `range-${s.target.pullBaseSha.slice(0, 12)}-${s.armKey}` : `${s.target.branch}-${s.armKey}`;
  s.target = { ...s.target, branch };
  s.slug = branchSlug(branch);
  // The final head folder as it resolves now (writeRecord adds <head40>): a link inside the records root may lead into the live root.
  const finalDir = path.join(s.d.P.records, s.slug, s.target.head.toLowerCase());
  if (nested(finalDir, s.d.live.root)) throw badInput(`${s.why} would write the record folder ${homeRel(finalDir)} in or around the live state root ${homeRel(s.d.live.root)}`);
}

/**
 * The model of this run: --model, else the band's. The gate runs on the default too. A flag run (nonDefault, set from the flags in runHead) is fresh and has an
 * eval ref with its arm key: --arm when given, else <prompt version>-<model>-<backend>. A range run also takes its record folder from the arm key.
 */
function stepModel(s) {
  const chosen = s.opts.model ?? s.route.model;
  const checked = checkModel(s.backend, chosen);
  if (!checked.ok) return refuse(s.d, EXIT.REFUSED, `band ${s.route.band}: ${checked.reason}`);
  s.route = { ...s.route, model: chosen };
  s.armKey = s.nonDefault ? (s.opts.arm ?? `${s.promptVersion}-${chosen}-${s.backend}`) : null;
  s.fresh = Boolean(s.opts.fresh) || s.nonDefault;
  s.evalRun = Boolean(s.opts.evalRun) || s.nonDefault;
  try { if (s.nonDefault) armBranch(s); } catch (err) { return refuse(s.d, EXIT.REFUSED, err.message); }
  s.ref = refOf(s);
  return null;
}

const isAncestorOf = (d) => (a, b) => d.git(['merge-base', '--is-ancestor', a, b]).status === 0;

function loadPrior(s) {
  const byId = new Map();
  for (const { record } of listRecords({ branch: s.target.branch, head: s.range.from }, s.rec).records) {
    for (const f of record.findings ?? []) if (f.id) byId.set(f.id, f);
  }
  return [...byId.values()].filter((f) => (f.status ?? 'open') === 'open');
}

/** A prior finding whose lines the diff touched (or grew) goes to the model; the others are re-lined and stay open. */
function relinePrior(prior, hunks) {
  const touchedIds = new Set();
  const relined = prior.map((f) => {
    const end = f.endLine ?? f.startLine;
    const a = mapLine(hunks, f.file, f.startLine);
    const b = mapLine(hunks, f.file, end);
    const moved = a.touched || b.touched || b.line - a.line !== end - f.startLine;
    // The endpoints can sit still while a line between them was replaced one for one, so the range is checked too.
    if (moved || rangeTouched(hunks, f.file, f.startLine, end)) { touchedIds.add(f.id); return f; }
    return { ...f, startLine: a.line, endLine: b.line };
  });
  return { relined, touchedIds };
}

// git diff has no --pathspec-from-file, so the names go after '--'. --literal-pathspecs keeps '*' and ':' literal.
const ARGV_MAX = 30000; // Windows caps a command line at 32767 characters.
export function pathspecDiffArgv(args, names) {
  const argv = ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', ...args, '--', ...names];
  if (argv.join(' ').length > ARGV_MAX) throw new Error(`pathspec diff: ${names.length} names exceed the ${ARGV_MAX}-character command line`);
  return argv;
}
const pathspecDiff = (d, args, names) => gitOut(d.git, pathspecDiffArgv(args, names));

/** Map<old name, new name> of the files the delta from..head renamed. */
function deltaRenames(d, from, head) {
  const list = parseNameStatus(gitOut(d.git, ['diff', '--name-status', '-M', '-z', from, head]));
  return new Map(list.filter((f) => f.previous_filename).map((f) => [f.previous_filename, f.filename]));
}

/** The prior findings with a renamed file moved to its new name (never to an excluded one: it stays on the old, gone path), and the pathspec names (new and old) for the rename-aware diff. */
function priorUnderRenames(prior, renames) {
  const moved = prior.map((f) => (renames.has(f.file) && !isExcluded(renames.get(f.file)) ? { ...f, file: renames.get(f.file) } : f));
  const files = new Set(moved.map((f) => f.file));
  const olds = [...renames].filter(([, to]) => files.has(to)).map(([from]) => from);
  return { moved, names: [...files, ...olds] };
}

/** Delta files = from..head intersect mergeBase..head (a main merge adds none). Also the prior findings and their touched set. */
function stepDelta(s) {
  const { d, target, range } = s;
  const changed = new Set(splitZ(gitOut(d.git, ['diff', '--name-only', '--no-renames', '-z', range.from, target.head])));
  // target.files keeps a file renamed into an excluded folder for the band and the coverage; the delta never reads or names it (main dropped it).
  s.deltaFiles = target.files.filter((f) => changed.has(f.filename) && !isExcluded(f.filename));
  if (s.deltaFiles.length === 0) return skipRow(s, 'delta is empty (only main merge changes since the last review)');
  s.deltaDiff = pathspecDiff(d, [range.from, target.head], s.deltaFiles.map((f) => f.filename));
  const { moved, names } = priorUnderRenames(loadPrior(s), deltaRenames(d, range.from, target.head));
  s.prior = moved;
  const hunks = names.length ? parseHunks(pathspecDiff(d, ['-M', range.from, target.head], names)) : null;
  const { relined, touchedIds } = relinePrior(s.prior, hunks);
  s.priorRelined = relined;
  s.touchedIds = touchedIds;
  return null;
}

async function stepRange(s) {
  const { d, target } = s;
  const trustedOnly = s.trust.trusted;
  s.range = resolveRange({ branch: target.branch, head: target.head, fresh: s.fresh, trustedOnly }, { stateRoot: d.P.records, env: d.env, isAncestor: isAncestorOf(d) });
  if (s.range.mode === 'done') return skipRow(s, 'range done: a complete record exists at this head');
  s.prior = []; s.priorRelined = []; s.touchedIds = new Set();
  return s.range.mode === 'delta' ? stepDelta(s) : null;
}

/** The changed files as the context builder sees them: an excluded name (a rename into or out of an excluded folder) is dropped, so it is never read or listed. */
function contextFiles(files) {
  const clean = ({ filename, previous_filename: prev, ...rest }) => ({ ...rest, ...(!isExcluded(filename) && { filename }), ...(prev && !isExcluded(prev) && { previous_filename: prev }) });
  return files.map(clean).filter((f) => f.filename || f.previous_filename);
}

function writeReviewDir(s, prep) {
  const { d, target, cfg } = s;
  const dir = path.join(prep.dir, '.review');
  rmSync(dir, { recursive: true, force: true }); // a PR may carry its own .review/ or DELTA.diff: nothing of it stays
  rmSync(path.join(prep.dir, 'DELTA.diff'), { force: true });
  mkdirSync(dir, { recursive: true });
  // cursor-agent hides what .gitignore and .cursorignore list. A PR could list PR.diff and .review/, so these files go like the agent files.
  stripIgnoreFiles(prep.dir, d.platform);
  const agentFiles = [...new Set([...(prep.agentFiles ?? []), ...prep.files.filter((f) => isIgnoreFile(f, d.platform))])];
  const diffText = readFileSync(path.join(prep.dir, 'PR.diff'), 'utf8');
  const input = { root: d.root, mergeBase: target.mergeBase, head: target.head, pull: s.opts.withholdBody ? { ...target.pull, body: BODY_WITHHELD } : target.pull, files: contextFiles(target.files), gates: s.opts.gatesText, facts: s.opts.factsText, capKb: cfg.context_cap_kb };
  const ctx = buildContext(input, { readAtSha: d.readAtSha });
  writeFileSync(path.join(dir, 'CONTEXT.md'), ctx.text);
  const delta = s.range.mode === 'delta';
  const files = delta ? s.deltaFiles.map((f) => f.filename) : prep.files;
  const prompt = buildEnginePrompt({ mode: s.range.mode, files, agentFiles, promptVersion: s.promptVersion });
  writeFileSync(path.join(prep.dir, PROMPT_PATH), prompt.promptText);
  if (delta) writeDeltaFiles(s, prep, dir);
  return { ctx, prompt, diffText };
}

function writeDeltaFiles(s, prep, dir) {
  writeFileSync(path.join(prep.dir, 'DELTA.diff'), s.deltaDiff);
  const send = s.priorRelined.filter((f) => s.touchedIds.has(f.id) && !isExcluded(f.file))
    .map((f) => ({ id: f.id, file: f.file, startLine: f.startLine, endLine: f.endLine, severity: f.severity, title: clip(f.title ?? '', 300), body: clip(f.body ?? '', 1500) }));
  writeFileSync(path.join(dir, 'PRIOR.json'), `${JSON.stringify(send, null, 2)}\n`);
}

function runError(run, parsed, timeoutMs, model) {
  if (run.timedOut) return `TIMED OUT after ${Math.round(timeoutMs / 1000)} s: the agent and its process tree were stopped; no findings were read`;
  if (run.error) return `the agent did not start or crashed: ${run.error}`;
  if (run.status !== 0) return `the agent exited with status ${run.status}${run.stderr ? `: ${clip(run.stderr.trim(), 200)}` : ''}`;
  if (parsed.modelMismatch) return `model check failed: the output names a model other than ${model}; the run is void`;
  if (!parsed.ok) return parsed.problems.join('; ');
  return null;
}

/**
 * Retry when the backend names a run error (Dave 2026-11-02, main spec: a spawn error). That includes the not-started results (grok-busy,
 * hook-bash-hang, cli-config-race, the last with a non-zero exit). Never on a time-out, a model mismatch, notRun, or a non-zero exit with no run error.
 */
const retryable = (cur) => !cur.run.timedOut && !cur.parsed.modelMismatch && !cur.parsed.notRun && Boolean(cur.run.error);

async function runOnce(s, prep, plan, runId, attempt) {
  const { d, route } = s;
  // The backend makes the agent call. The engine reads only run and parsed of its result (the backend contract).
  const input = { promptPath: path.join(prep.dir, PROMPT_PATH), reviewDir: prep.dir, model: route.model, effort: null, timeoutMs: s.timeoutMs };
  const { run, parsed } = await d.backend(input, { agent: s.agent, env: buildEngineEnv(d.env, d.platform), promptArgv: plan.prompt.argv, runAgent: d.runAgent, now: d.now });
  return { runId, attempt, run, parsed, error: runError(run, parsed, s.timeoutMs, route.model) };
}

/** The ledger end line of one attempt, once: an attempt that is already ended gets no second line. notStarted frees its start in every count. */
function endLine(s, cur, extra = {}) {
  const { d, route } = s;
  if (cur.ended) return;
  d.finishRun(d.P.cursorLedger, cur.runId, {
    ref: s.ref, model: route.model, band: route.band, sessionId: d.env.CLAUDE_CODE_SESSION_ID || null, durationMs: cur.run.durationMs ?? null, spawnedAt: cur.run.spawnedAt ? new Date(cur.run.spawnedAt).toISOString() : null,
    exit: cur.error ? EXIT.FAILED : EXIT.OK, timedOut: Boolean(cur.run.timedOut), modelVerified: cur.parsed.modelVerified, usage: cur.parsed.usage, ...(cur.run.notStarted ? { notStarted: true } : {}),
    ...(cur.error ? { error: clip(cur.error, 300) } : {}), repo: d.repo, purpose: 'review', pr: s.target.pr, ...(s.target.range ? { range: s.target.range } : {}), head: s.target.head, mode: s.range.mode, engineSha: s.pin.engineSha, ...extra,
  }, { now: d.now });
  cur.ended = true;
}

/** The ledger reservation of one agent call. A --live-range run is a shadow start: reserveRun holds it to its own limits and to weekly_live_cap. */
function reserveCall(s) {
  const { d, route, cfg } = s;
  const live = s.opts.liveRange === true;
  const entry = { ref: s.ref, model: route.model, band: route.band, sessionId: d.env.CLAUDE_CODE_SESSION_ID || null, repo: d.repo, purpose: 'review', ...(live ? { shadow: true } : {}) };
  return d.reserveRun(d.P.cursorLedger, entry, { now: d.now, perRefCap: cfg.per_branch_cap, ...(live ? { liveCap: cfg.weekly_live_cap } : {}) });
}

/**
 * Reserve (cap keyed on the branch), run, and retry once. A superseded attempt gets its end line when the next attempt is reserved. An attempt that
 * never started gets it before that reservation, so the retry does not count it.
 */
async function runAttempts(s, prep, plan) {
  const { d, route, cfg } = s;
  const runs = [];
  let prev = null;
  for (let n = 1; n <= 1 + cfg.retry_max; n += 1) {
    const reserved = reserveCall(s);
    if (!reserved.ok) return { stopped: reserved, prev, runs };
    if (prev) endLine(s, prev);
    prev = await runOnce(s, prep, plan, reserved.id, n);
    runs.push({ runId: prev.runId, attempt: n, model: route.model, exit: prev.run.status, timedOut: Boolean(prev.run.timedOut), durationMs: prev.run.durationMs ?? null, usage: prev.parsed.usage, modelVerified: Boolean(prev.parsed.modelVerified) });
    if (!retryable(prev)) break;
    if (prev.run.notStarted && n <= cfg.retry_max) endLine(s, prev);
  }
  return { stopped: null, prev, runs };
}

const runComplete = (run, parsed, answer) => run.status === 0 && !run.timedOut && parsed.ok && !parsed.notRun && !parsed.modelMismatch && answer !== null;

const normPath = (p) => String(p).replaceAll('\\', '/').replace(/^\.\//, '');

/** The names the model sees for these changed files: the new name, or the old one when the new name is excluded (a rename into an excluded folder). Both excluded: none. */
const seenNames = (files) => files.map((f) => (isExcluded(f.filename) ? f.previous_filename : f.filename)).filter((n) => n && !isExcluded(n));

const rankOf = (f) => SEVERITY_RANK[f.severity] ?? 0;

/** One log line per raw answer finding, before the S5 filter, so a dropped finding can still be found in the run log. */
function logRaw(d, findings) {
  for (const f of findings) d.log(`local-review: raw finding ${f?.file}:${f?.startLine} ${f?.severity} ${clip(f?.title ?? '', 80)}`);
}

/** A new finding with the id of a still-open prior finding: the prior stays open, with the higher severity. The model cannot close or downgrade it (13.3). */
function mergeSame(old, f) {
  const top = rankOf(f) > rankOf(old) ? f : old;
  return { ...top, id: old.id, status: 'open', firstSeenSha: old.firstSeenSha ?? f.firstSeenSha, thread: Boolean(old.thread || f.thread) };
}

function settleAndFilter(s, prep, plan, answer) {
  logRaw(s.d, answer.findings);
  const r = filterFindings(answer.findings, { treeDir: prep.dir, hunks: parseHunks(plan.diffText), prior: s.priorRelined, threadMin: s.cfg.thread_min_confidence, ...(s.d.grep ? { grep: s.d.grep } : {}) });
  const kept = r.kept.map((f) => ({ ...f, firstSeenSha: f.firstSeenSha ?? s.target.head }));
  const exists = (rel) => existsSync(path.join(prep.dir, rel)) || isStrippedFile(rel);
  const settled = s.range.mode === 'delta' ? settlePrior(s.priorRelined, answer.prior, { touches: (f) => s.touchedIds.has(f.id), exists }) : [];
  const openPrior = settled.filter((f) => f.status === 'open');
  const open = new Map(openPrior.map((f) => [f.id, f]));
  // A re-lined prior keeps its old id; a re-report at the new line gets a new id. Match on the re-lined location too.
  const atLine = new Map(openPrior.map((f) => [findingId(f), f]));
  const priorFor = (f) => open.get(f.id) ?? atLine.get(f.id);
  const merged = kept.map((f) => (priorFor(f) ? mergeSame(priorFor(f), f) : f));
  const ids = new Set(merged.map((f) => f.id));
  return { findings: [...settled.filter((f) => !ids.has(f.id)), ...merged], kept, dropped: r.dropped, problems: r.problems };
}

/** The schema 2 fields (RECORD_FIELDS minus promptVersion). A field no lane fills yet holds its fixed empty value; verify and uncertainMajors come from the verify stage (v2). */
function schema2Fields(s, out, filtered) {
  return {
    contextVersion: null, armId: s.opts.arm ?? null, verify: filtered.verify ?? [], uncertainMajors: filtered.uncertainMajors ?? 0, impactRows: [], overallCorrectness: null,
    runIds: [...out.runs.map((r) => r.runId), ...(filtered.verifyRunIds ?? [])], cursorRunId: out.prev.runId, engineMainSha: s.engineMainSha, backend: s.backend,
    target: s.target.range ? { range: s.target.range } : { pr: s.target.pr },
  };
}

function buildRecord(s, plan, out, answer, filtered, error) {
  const { target, route } = s;
  const final = out.prev;
  const { band, score, G, C, K, L, securityTier } = route.detail;
  const problems = [...s.problems, ...final.parsed.problems, ...filtered.problems, ...(error ? [error] : [])];
  if (out.stopped) problems.push(`the retry was not reserved (${out.stopped.reason}): the first failed attempt stands`);
  const selectedFiles = s.range.mode === 'delta' ? s.deltaFiles : target.files;
  const seen = seenNames(selectedFiles);
  const selected = selectedFiles.length;
  // Only a claimed path that is in the selected set counts: the prompt's example path, echoed back, reviews nothing.
  const inSet = new Set(seen.map(normPath));
  const claimedReviewed = (answer?.reviewed ?? []).filter((p) => inSet.has(normPath(p))).length;
  // An answer that claims no selected file reviewed is not complete when files were selected: a hidden or unreadable tree gives that answer.
  const complete = runComplete(final.run, final.parsed, answer) && (selected === 0 || claimedReviewed > 0);
  return {
    schema: RECORD_SCHEMA, runId: final.runId, pr: target.pr, branch: target.branch, head: target.head, mergeBase: target.mergeBase, pullBaseSha: target.pullBaseSha,
    engineSha: s.pin.engineSha, trusted: s.trust.trusted, model: route.model, cursorAgentVersion: s.agentVersion, contextSha: contextSha(plan.ctx.text), promptVersion: plan.prompt.promptVersion, promptSha256: plan.prompt.promptSha256,
    mode: s.range.mode, from: s.range.from, band: { band, score, G, C, K, L, securityTier }, status: error ? 'failed' : 'ok', skipReason: null,
    escalate: route.escalate, runs: out.runs,
    coverage: { selected, ignoredByFilter: filtered.dropped.length, claimedReviewed, complete },
    contextMissing: plan.ctx.contextMissing, findings: filtered.findings, dropped: filtered.dropped, problems,
    bodyMode: s.opts.withholdBody ? 'withheld' : 'full',
    funnel: buildFunnel({ answer: error ? null : answer, dropped: filtered.dropped, kept: filtered.kept }), withdrawn: error ? [] : (answer?.withdrawn ?? []), ts: new Date(s.d.now()).toISOString(),
    ...schema2Fields(s, out, filtered),
  };
}

/**
 * The finish line of a --live-range record in cli-pairs/sweep-runs.jsonl (via "pre-pr"): READY counts the record at a head that holds a sweep start mark.
 * An append problem is logged: it never changes the review.
 */
function writeFinishLine(s, record, recordPath) {
  const { d } = s;
  const file = path.join(d.P.records, 'cli-pairs', 'sweep-runs.jsonl');
  const line = {
    v: 1, ts: new Date(d.now()).toISOString(), pr: null, kind: 'pre-pr', head: record.head, runId: record.runId, recordPath, engineSha: record.engineSha,
    status: record.status, counted: false, audit: 'not-run', pinned: false, band: record.band.band, via: 'pre-pr',
  };
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch (err) {
    d.log(`local-review: finish line not written: ${homeRel(err.message)}`);
  }
}

/** Writes the record first, then the ledger end line with the record's path and sha256. An attempt that is already ended (never started, no retry reserved) keeps its early line. */
function persist(s, final, record, error) {
  const { d } = s;
  let written;
  try {
    written = d.writeRecord(record, { stateRoot: d.P.records, env: d.env, now: d.now });
  } catch (err) {
    const msg = homeRel(`record write failed: ${err.message}`);
    endLine(s, { ...final, error: msg }, { findingCount: 0 });
    return refuse(d, EXIT.FAILED, msg);
  }
  endLine(s, final, { findingCount: record.findings.length, recordPath: written.path, recordSha256: written.sha256 });
  if (s.opts.liveRange === true) writeFinishLine(s, record, written.path);
  return { exit: error ? EXIT.FAILED : EXIT.OK, recordPath: written.path, skipReason: null, runId: final.runId, status: record.status, findingCount: record.findings.length, mode: record.mode, trusted: record.trusted, ...(error ? { reason: error } : {}) };
}

/** Writes the trace files beside the record, while the review tree still exists. A write error is logged: it never changes the review. */
function saveTrace(s, { prep, final, record, dir, verifyRuns = [] }) {
  const { d, target } = s;
  const raw = final.run.stdout ?? '';
  try {
    const trace = buildTrace({
      raw, treeDir: prep.dir, runId: record.runId, pr: target.pr, headSha: target.head, engineSha: record.engineSha, promptSha256: record.promptSha256,
      contextSha: record.contextSha, armId: record.armId, model: record.model, cursorAgentVersion: record.cursorAgentVersion, durationMs: final.run.durationMs, toolStats: final.run.toolStats ?? undefined,
      funnel: record.funnel, findings: record.findings, diffFiles: seenNames(s.range.mode === 'delta' ? s.deltaFiles : target.files),
    });
    d.writeTraceFiles({ dir, runId: record.runId, trace, raw, condensed: condense(raw, { treeDir: prep.dir }) });
  } catch (err) {
    d.log(`local-review: trace not written: ${err.message}`);
  }
  // A verify call is a run of its own that reads the review tree: its stream is kept like the review's, so the answer-key audit can read it.
  for (const v of verifyRuns) {
    if (v.raw === '') continue;
    try {
      const trace = buildTrace({
        raw: v.raw, treeDir: prep.dir, runId: v.runId, pr: target.pr, headSha: target.head, engineSha: record.engineSha, armId: record.armId, model: record.model,
        cursorAgentVersion: record.cursorAgentVersion, durationMs: v.durationMs, funnel: null, findings: [], diffFiles: [],
      });
      d.writeTraceFiles({ dir, runId: v.runId, trace, raw: v.raw, condensed: condense(v.raw, { treeDir: prep.dir }) });
    } catch (err) {
      d.log(`local-review: verify stream of ${v.runId} not written: ${err.message}`);
    }
  }
}

/** Stage run: the reserved, capped agent run with its retry. A cap or lock stop before any attempt ends the review. */
async function stageRun(s, c) {
  const { d } = s;
  c.out = await runAttempts(s, c.prep, c.plan);
  if (c.out.stopped && !c.out.prev) return refuseStart(d, c.out.stopped);
  c.final = c.out.prev;
  return null;
}

/** Stage settle: the final json block, the run error, then the S5 filter and the prior settle. */
function stageSettle(s, c) {
  const { final } = c;
  c.answer = lastJsonBlock(final.parsed.text);
  c.error = final.error ?? (c.answer ? null : 'the answer has no final json block with findings, reviewed and prior');
  c.filtered = c.error ? { findings: [], dropped: [], problems: [] } : settleAndFilter(s, c.prep, c.plan, c.answer);
  if (c.error && !final.error) final.error = c.error;
  return null;
}

/**
 * The verify call of one finding, bound to the backend: one ledger reserve and one backend call, with its own end line.
 * A cap, a throw or a failed run is an error to verifyFindings, which keeps the finding (UNCERTAIN, unverified) and adds a problem.
 */
function verifyCaller(s, c, kept) {
  const { d, route } = s;
  return async (prompt, finding) => {
    const reserved = reserveCall(s);
    if (!reserved.ok) throw new Error(`no ledger slot for a verify call (${reserved.reason})`);
    // Kept at once, before the call: a run that throws still has a run id in the record. The stream is added when the call returns.
    const mine = { runId: reserved.id, findingId: finding?.id ?? null, raw: '', durationMs: null };
    kept.push(mine);
    const input = { promptPath: path.join(c.prep.dir, PROMPT_PATH), reviewDir: c.prep.dir, model: route.model, effort: null, timeoutMs: s.timeoutMs };
    let cur;
    try {
      const { run, parsed } = await d.backend(input, { agent: s.agent, env: buildEngineEnv(d.env, d.platform), promptArgv: [prompt], runAgent: d.runAgent, now: d.now });
      // A verify answer holds no findings block, so parsed.ok (a findings check) does not apply: the run, the exit and the model decide.
      mine.raw = run.stdout ?? '';
      mine.durationMs = run.durationMs ?? null;
      cur = { runId: reserved.id, run, parsed, error: runError(run, { ...parsed, ok: true }, s.timeoutMs, route.model) };
    } catch (err) {
      endLine(s, { runId: reserved.id, run: {}, parsed: {}, error: String(err?.message ?? err) });
      throw err;
    }
    endLine(s, cur);
    return { text: cur.error ? '' : cur.parsed.text, exitCode: cur.error ? EXIT.FAILED : EXIT.OK };
  };
}

/**
 * Stage verify (v2 only): the majorThreshold cut (prompt.mjs) on each new Major, then one verify call for each new Major or Critical.
 * REFUTED drops the finding, UNCERTAIN and a failed call keep it. v2 is reachable only through --prompt-version, which makes the run a fresh
 * eval run (nonDefaultWhy): it reads no prior record, so every finding here is new and none merges a prior one (13.3).
 */
async function stageVerify(s, c) {
  if (s.promptVersion !== 'v2' || c.error) return null;
  const f = c.filtered;
  const cut = f.findings.map((x) => (x.severity === 'major' && !majorThreshold(x.pReal) ? { ...x, severity: 'minor' } : x));
  c.verifyRuns = [];
  const out = await verifyFindings(cut, { call: verifyCaller(s, c, c.verifyRuns), reviewDir: c.prep.dir });
  const refutedBy = new Map(out.dropped.map((x) => [x.finding.id, x.finding]));
  const refuted = new Set(refutedBy.keys());
  // Each verify row names the run of its call, so a reader joins the row, the ledger start line and the stream (<runId>.stream.jsonl.gz beside the record).
  const runOf = new Map(c.verifyRuns.map((v) => [v.findingId, v.runId]));
  c.filtered = {
    ...f, findings: cut.filter((x) => !refuted.has(x.id)), kept: f.kept.filter((x) => !refuted.has(x.id)), dropped: f.dropped, // a refutation is a verify row, not a filter drop: the funnel list names only the filter reasons
    problems: [...f.problems, ...out.problems], uncertainMajors: out.uncertainMajors,
    // A refuted row also holds the whole finding (the answer-key audit and verify-replay read its text); no other row does.
    verify: out.verify.map((row) => ({ ...row, ...(runOf.has(row.findingId) ? { runId: runOf.get(row.findingId) } : {}), ...(refutedBy.has(row.findingId) ? { finding: refutedBy.get(row.findingId) } : {}) })), verifyRunIds: c.verifyRuns.map((v) => v.runId),
  };
  return null;
}

/** Stage record: build and persist the record, then the trace beside it. */
function stageRecord(s, c) {
  const record = buildRecord(s, c.plan, c.out, c.answer, c.filtered, c.error);
  const result = persist(s, c.final, record, c.error);
  if (result.recordPath) saveTrace(s, { prep: c.prep, final: c.final, record, dir: path.dirname(result.recordPath), verifyRuns: c.verifyRuns ?? [] });
  return result;
}

/**
 * The stages of one review run, in order. A stage returns the review result to stop, or null to go on. verify (re-p4-wire) sits between settle and record and runs for v2 only.
 * Only run may return a result before record: after run, persist in record writes the ledger end line of the reserved run.
 */
export const RUN_STAGES = Object.freeze([
  Object.freeze({ name: 'run', run: stageRun }),
  Object.freeze({ name: 'settle', run: stageSettle }),
  Object.freeze({ name: 'verify', run: stageVerify }),
  Object.freeze({ name: 'record', run: stageRecord }),
]);

async function stepRun(s) {
  const { d, target } = s;
  const prep = await d.prepareReview({ root: d.root, input: { range: `${target.pullBaseSha}..${target.head}` }, tmpRoot: d.tmpRoot, platform: d.platform });
  try {
    let plan;
    try { plan = writeReviewDir(s, prep); } catch (err) { return refuse(d, err.code === 'PROMPT_TOO_LONG' ? EXIT.REFUSED : EXIT.FAILED, err.message); }
    const c = { prep, plan };
    for (const stage of d.stages) {
      const result = await stage.run(s, c);
      if (result) return result;
    }
    // record always returns a result. A stage list that ends without one is a bug: reviewHead turns this throw into a refuse with exit 1.
    throw new Error('local-review: no stage returned a result');
  } finally {
    prep.cleanup();
  }
}

async function withSlot(s) {
  const { d, cfg } = s;
  const lead = `${s.ref}@${s.target.head.slice(0, 12)}-`;
  const runKey = `${lead}${d.slotDeps.pid ?? process.pid}-${randomUUID().slice(0, 8)}`;
  const live = s.opts.liveRange === true;
  const sole = live ? lead : undefined; // card re-gate-shadow-run: one shadow run for a head at a time
  const slot = await takeSlot({ runKey, max: cfg.max_concurrent, timeoutMs: (s.timeoutMs + grokWaitMs({}, d.env)) * (1 + cfg.retry_max), waitMs: cfg.slot_wait_min * MIN, file: d.P.slots, sole, maxWaiting: live ? SHADOW_MAX_WAITING : undefined }, d.slotDeps);
  if (slot.reason === 'same-head') return refuse(d, EXIT.CAP, 'a review of the same head already holds a slot');
  if (slot.reason === 'queue-full') return refuse(d, EXIT.CAP, `${SHADOW_MAX_WAITING} shadow runs already wait for a review slot: this head gets no shadow run`);
  if (!slot.ok) return refuse(d, EXIT.CAP, slot.reason === 'busy' ? `all ${cfg.max_concurrent} review slots are busy after ${cfg.slot_wait_min} min` : slot.detail ?? 'the slot lock is held');
  try {
    // The wait can be long: a newer commit on the branch makes this head superseded, and its review would spend a start for nothing.
    if (live && !atTip(d, s.opts.branch, s.target.head)) return refuse(d, EXIT.REFUSED, `--live-range: ${s.target.head.slice(0, 8)} is no longer the tip of refs/heads/${s.opts.branch}: a newer head superseded it`);
    return await stepRun(s);
  } finally { releaseSlot({ runKey, file: d.P.slots }, d.slotDeps); }
}

const noTarget = (o) => (o.range === undefined && (!Number.isInteger(o.pr) || o.pr <= 0) ? 'a PR number or a range is required (--pr <n> or --range <base>..<head>)' : null);

async function runHead(opts, d) {
  const bad = checkRunOpts(opts) ?? noTarget(opts) ?? ((opts.promptVersion ?? PROMPT_VERSION) === 'v2' && !d.stages.some((x) => x.name === 'verify') ? V2_NEEDS_VERIFY : null);
  if (bad) return refuse(d, EXIT.REFUSED, bad);
  // Decided from the flags, before any pin, git, gh, config or ledger work: a flag run aimed at the live root or the live cursor ledger ends here.
  const why = nonDefaultWhy(opts);
  const clash = liveClash(why, d.P, d.live);
  if (clash) return refuse(d, EXIT.REFUSED, clash);
  const pin = checkPin({ env: d.env, selfPath: d.selfPath, engineRoot: d.P.engineRoot, engineHere: opts.engineHere });
  if (!pin.ok) return refuse(d, EXIT.REFUSED, pin.reason);
  const loaded = loadConfig(d.configPath);
  if (!loaded.ok) return refuse(d, EXIT.REFUSED, loaded.reason);
  d.sweepAgeMs = loaded.cfg.timeout_min * MIN + TMP_GRACE_MS;
  const trust = pin.pinned ? computeTrust({ selfRoot: d.selfRoot, git: d.git, remote: d.remote }) : { trusted: false, mismatched: ['--engine-here'], mainSha: null };
  const s = {
    d, opts, pin, trust, cfg: loaded.cfg, full: loaded.full, problems: [], rec: { stateRoot: d.P.records, env: d.env }, timeoutMs: loaded.cfg.timeout_min * MIN,
    backend: opts.backend ?? DEFAULT_BACKEND, promptVersion: opts.promptVersion ?? PROMPT_VERSION, engineMainSha: trust.mainSha, nonDefault: why !== null, why, armKey: null,
  };
  if (!s.cfg.enabled) return skip(d, { pr: opts.pr ?? null, ...(opts.range ? { range: opts.range } : {}), reason: 'local_review.enabled is false' });
  const full = opts.liveRange === true ? shadowQuotaStop(d, opts.branch, s.cfg.weekly_live_cap) : null; // before the open-PR read and the slot
  if (full) return full;
  const early = (await stepTarget(s)) ?? stepBand(s) ?? stepModel(s) ?? (await stepRange(s));
  if (early) return early;
  s.agent = d.agent ?? resolveAgent({ env: d.env });
  if (s.agent.error) return refuse(d, EXIT.FAILED, s.agent.error);
  s.agentVersion = d.agentVersion(s.agent);
  return withSlot(s);
}

/**
 * One review of one PR head, or of a --range. opts: { pr | range, fresh, gatesText, factsText, engineHere, withholdBody (eval runs only), evalRun (eval runs: own cap ref), root, repo,
 *   promptVersion, model, backend, arm, liveRange, branch }. A flag run (see the file header) is fresh, uses an eval- ref with its arm key and refuses the live state root and the live cursor ledger. deps (tests) also: liveStateRoot, liveCursorLedger.
 * deps (tests): { git, gh, backend (default: backends/cursor.mjs run), runAgent, reserveRun, finishRun, writeRecord, prepareReview, readAtSha, agent, now, pidAlive, sleep, env, stateRoot,
 *   stateDir, cursorLedger, selfPath, selfRoot, configPath, tmpRoot, grep, stderr, readOpenPr({ branch, repo }) -> the open pull or null }.
 * -> { exit, recordPath|null, skipReason|null, ... }
 */
export async function reviewHead(opts, deps = {}) {
  const d = makeDeps(opts, deps);
  try {
    return await runHead(opts, d);
  } catch (err) {
    return refuse(d, err.code === 'BAD_INPUT' ? EXIT.REFUSED : EXIT.FAILED, err.message);
  } finally {
    if (d.sweepAgeMs !== undefined) sweepTmp({ tmpRoot: d.tmpRoot, maxAgeMs: d.sweepAgeMs, now: d.now() });
  }
}

// ---------- command line ----------

/** The command line as options. Values are only read here; checkRunOpts judges them after the loop, so the flag order does not matter. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case '--pr': { const v = argv[++i]; if (!/^\d+$/.test(v ?? '') || Number(v) <= 0) return { error: `--pr needs a PR number, got ${JSON.stringify(v)}` }; out.pr = Number(v); break; }
      case '--gates': out.gates = argv[++i]; if (!out.gates) return { error: '--gates needs a file' }; break;
      case '--facts': out.facts = argv[++i]; if (!out.facts) return { error: '--facts needs a file' }; break;
      case '--repo': out.repo = argv[++i]; if (!/^[\w.-]+\/[\w.-]+$/.test(out.repo ?? '')) return { error: '--repo needs owner/name' }; break;
      case '--range': out.range = argv[++i]; if (out.range === undefined) return { error: '--range needs <base>..<head>' }; break;
      case '--prompt-version': out.promptVersion = argv[++i]; if (out.promptVersion === undefined) return { error: '--prompt-version needs a version' }; break;
      case '--model': out.model = argv[++i]; if (out.model === undefined) return { error: '--model needs a model id' }; break;
      case '--backend': out.backend = argv[++i]; if (out.backend === undefined) return { error: '--backend needs a name' }; break;
      case '--arm': out.arm = argv[++i]; if (out.arm === undefined) return { error: '--arm needs an id' }; break;
      case '--live-range': out.liveRange = true; break;
      case '--branch': out.branch = argv[++i]; if (out.branch === undefined) return { error: '--branch needs a branch name' }; break;
      case '--fresh': out.fresh = true; break;
      case '--json': out.json = true; break;
      case '--engine-here': out.engineHere = true; break;
      default: return { error: `unknown argument ${JSON.stringify(a)}` };
    }
  }
  const bad = checkRunOpts(out);
  if (bad) return { error: bad };
  if (out.pr === undefined && out.range === undefined) return { error: 'pass --pr <n> or --range <base>..<head>' };
  return out;
}

function repoRoot() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : process.cwd();
}

/** Starts the pinned copy as a child process and passes its output through. Exit 2 when the pin fails. */
async function relaunch(argv, ctx) {
  const { root, env, out, err, deps } = ctx;
  const pin = (deps.pinEngine ?? pinEngine)({ root, env }, deps);
  if (!pin.ok) { err(`local-review: ${pin.reason}`); return EXIT.REFUSED; }
  if (pin.warning) err(`local-review: ${pin.warning}`);
  const conf = loadConfig(path.join(pin.dir, 'review-router.config.json'));
  const cfg = conf.ok ? conf.cfg : LOCAL_REVIEW_DEFAULTS;
  const timeoutMs = (cfg.slot_wait_min + cfg.timeout_min * (1 + cfg.retry_max) + 5) * MIN + grokWaitMs({}, env) * (1 + cfg.retry_max); // each attempt may also wait for the grok gate
  const script = path.join(pin.dir, 'scripts', 'github', 'local-review.mjs');
  // The engine process is not a grok run: only its cursor-agent child takes a gate slot. gateEnv is not passed to the child.
  const spec = { command: process.execPath, args: [script, ...argv], cwd: root, timeoutMs, env: { ...env, LOCAL_REVIEW_PINNED: pin.engineSha } };
  const r = await (deps.runAgent ?? runAgent)(spec, { gateEnv: { CCV3_GROK_GATE: 'off' } });
  if (r.stdout) out(r.stdout.replace(/\r?\n$/, ''));
  if (r.stderr) err(r.stderr.replace(/\r?\n$/, ''));
  if (r.timedOut) { err('local-review: the pinned engine timed out'); return EXIT.FAILED; }
  return r.status ?? EXIT.FAILED;
}

function readTextArg(flag, file) {
  try { return { text: readFileSync(file, 'utf8') }; } catch (e) { return { error: `cannot read ${flag} ${file}: ${e.message}` }; }
}

function report(r, json, out) {
  if (json) { out(JSON.stringify(r)); return; }
  if (r.skipReason) out(`local-review: skipped (${r.skipReason})`);
  else if (r.recordPath) out(`local-review: ${r.status}, ${r.findingCount} finding(s), ${r.mode}${r.trusted ? '' : ', untrusted'}\nrecord: ${r.recordPath}`);
  else if (r.reason) out(`local-review: ${r.reason}`);
}

/**
 * The shadow quota before the pin: the exit code of a refusal (written to the output), or null. No pinned copy exists yet, so the live cap comes from
 * this checkout's config (an unreadable one leaves the default of reserveRun). The pinned engine reads the quota again with its own config.
 */
function quotaBeforePin(args, deps, out) {
  const d = makeDeps(args, deps);
  const conf = loadConfig(d.configPath);
  const stop = shadowQuotaStop(d, args.branch, conf.ok ? conf.cfg.weekly_live_cap : undefined);
  if (!stop) return null;
  report(stop, args.json, out);
  return stop.exit;
}

/** Returns the exit code. deps (tests): reviewHead deps plus stdout, stderr, env, root, repoRoot (a function, default: git rev-parse), pinEngine, runAgent. */
export async function main(argv, deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  const args = parseArgs(argv);
  if (args.error) { err(`local-review: ${args.error}`); return EXIT.REFUSED; }
  const env = deps.env ?? process.env;
  const relaunching = !env.LOCAL_REVIEW_PINNED && !args.engineHere;
  // A flag run aimed at the live root or the live cursor ledger is refused first: before repoRoot() (a git spawn) and before the engine is pinned (pinEngine fetches and writes under that root).
  const clash = liveClash(nonDefaultWhy(args), statePaths(deps, env), liveOf(deps));
  if (clash) { err(`local-review: ${clash}`); return EXIT.REFUSED; }
  const root = deps.root ?? (deps.repoRoot ?? repoRoot)();
  if (relaunching) {
    const full = args.liveRange === true ? quotaBeforePin({ ...args, root }, { ...deps, env, stderr: err }, out) : null;
    return full ?? relaunch(argv, { root, env, out, err, deps });
  }
  const gates = args.gates ? readTextArg('--gates', args.gates) : {};
  if (gates.error) { err(`local-review: ${gates.error}`); return EXIT.REFUSED; }
  const facts = args.facts ? readTextArg('--facts', args.facts) : {};
  if (facts.error) { err(`local-review: ${facts.error}`); return EXIT.REFUSED; }
  const r = await (deps.reviewHead ?? reviewHead)({ ...args, root, gatesText: gates.text, factsText: facts.text }, { ...deps, env, stderr: err });
  report(r, args.json, out);
  return r.exit;
}

function isMain() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}

if (isMain()) {
  process.exitCode = await main(process.argv.slice(2));
}

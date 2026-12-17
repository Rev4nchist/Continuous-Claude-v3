#!/usr/bin/env node
/**
 * land-combined-check.mjs - the land step checks the MERGED tree before it merges (card land-combined-check, P0b).
 *
 * Why: two PRs that are green alone, on disjoint files, can break main once both are merged (one renames foo(), the other
 * calls it). GitHub shows "mergeable clean" because git sees no textual conflict. This helper joins the PR head into a
 * throwaway worktree of the remote main tip, runs the fast checks there, and refuses when they fail.
 * It never touches the PR head, a branch or a ref: the READY check, the Land tap and the stamp stay valid.
 *
 * Usage: node scripts/github/land-combined-check.mjs --repo-path <dir> --remote <name> --head <sha> [--base main]
 *          [--mode enforce|warn] [--check-cmd "<command>"] [--timeout-sec N] [--log <file>]
 *   --mode        enforce (default): a failed check refuses (exit 1). warn: the same finding prints a WARNING and exits 0 (rollback).
 *   --precheck    a builder runs the same check before pre-pr. The log row says precheck true and carries the full head (headSha) and base (baseSha) sha, so a later
 *                 land can tell whether the row still fits. It runs in enforce mode only: with --mode warn it is a usage error (exit 2).
 *   --check-cmd   one command run in the merged tree instead of the default checks (tests, or a repo with its own check).
 *   --timeout-sec the limit for each check (default 600). A hung check is stopped and refused: the land lock is not held for ever.
 *   --log         one JSON row per run (default ~/.claude/logs/land-combined.log).
 *
 * The default checks look at the files the PR changes in the merged tree:
 *   .claude/hooks/**   hooks build, then vitest on the changed hook test files
 *   any *.test.mjs     node --test on the changed test files
 *   opc/**: a changed opc test file (tests/ or scripts/core/) runs under pytest with CI's dead database urls, judged by scripts/ratchets/opc-pytest-baseline.json:
 *     only a failure that is NOT in the baseline fails. Another opc .py gets py_compile. opc toml, lock and sql files are not code. The python is the opc venv
 *     of the repo or the primary checkout; a miss is one ENV error (no install).
 *   any other changed code file: one parse-only check each, never a run: node --check (.mjs .cjs .js), the PowerShell parser (.ps1),
 *     bash -n (.sh, extensionless .githooks files), py_compile (.py), JSON.parse (.json). See parseChecks.
 *   no file under .claude/hooks, scripts or .githooks (docs, opc, data), or only a doc file there (.md .txt .yml .yaml .csv): "no code", it passes with nothing to run
 *   a code change with no check that applies (checks_run 0) is a REFUSAL: a pass with nothing run is not a pass.
 *
 * Exit: 0 = pass, skipped, or a warn-mode finding. 1 = refused (conflict, a failed or hung check, checks_run 0).
 *       2 = could not check (a git error). In enforce mode the land stops on 2 as well; in warn mode it only warns.
 *
 * The temp worktree lives in <repo>/.claude/worktrees/_land-combined-*, so the shared store link (node_modules) serves it.
 * It is removed with git worktree remove. A link inside it keeps it (a link must never be followed by a remove).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJunit } from '../ratchets/opc-pytest-ratchet.mjs';

const CODE_PREFIXES = ['.claude/hooks/', 'scripts/', '.githooks/'];
// A doc or data file under a code folder is not code: a README in scripts/ needs no check (named pass rule, card combined-check-all-surfaces).
const DOC_EXT = /\.(md|txt|ya?ml|csv)$/i;
// opc is code only for its .py files: its toml, lock and sql files are config and data (named pass rule), as CI scopes the opc job by folder.
// apps/agentic-os is code for its ts, tsx and script files only: its json, css and sql are config and data.
const isCode = (file) => (CODE_PREFIXES.some((p) => file.startsWith(p)) && !DOC_EXT.test(file)) || /^opc\/.+\.py$/.test(file) || /^apps\/agentic-os\/.+\.(ts|tsx|mjs|cjs|js)$/.test(file);
// The opc test files CI collects (opc/pyproject.toml testpaths: tests and scripts/core).
const OPC_TEST = /^opc\/(tests|scripts\/core)\/(.*\/)?(test_[^/]*|[^/]*_test)\.py$/;
// CI runs opc pytest with these dead database urls so every database test skips (ccv3-checks.yml, opc pytest step). The land check must never reach a live database.
const DEAD_DB = 'postgresql://127.0.0.1:1/none';
const OPC_ENV = {
  OPC_POSTGRES_URL: DEAD_DB, CONTINUOUS_CLAUDE_DB_URL: DEAD_DB, DATABASE_URL: DEAD_DB, POSTGRES_URL: DEAD_DB, AGENTIC_OS_DATABASE_URL: DEAD_DB, AGENTICA_POSTGRES_URL: DEAD_DB,
  PGHOST: '127.0.0.1', PGPORT: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
};
const GITQ = ['-c', 'user.name=land-combined-check', '-c', 'user.email=land-combined-check@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL'];

const git = (cwd, args, opts = {}) => execFileSync('git', [...GITQ, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const short = (sha) => String(sha).slice(0, 7);

/** A command line to an argument list: words and "double quoted" groups. No shell, so a kill reaches the program itself. */
export function tokenize(line) {
  const out = [];
  for (const m of String(line).matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

/**
 * vitest for the throwaway tree. The tree has no node_modules of its own: the hooks packages are reached through the shared store link
 * (<repo>/.claude/worktrees/node_modules), one folder above the tree. Walk up from the tree's hooks folder to that folder, no further:
 * a stray vitest higher up must not stand in. Returns the vitest.mjs path or null.
 */
export function findVitest(tree) {
  const stop = dirname(tree);
  let dir = join(tree, '.claude', 'hooks');
  for (;;) {
    const found = join(dir, 'node_modules', 'vitest', 'vitest.mjs');
    if (existsSync(found)) return found;
    const up = dirname(dir);
    if (dir === stop || up === dir) return null;
    dir = up;
  }
}

/** The checks that apply to the changed files. Each is { name, argv, cwd }. No shell is ever used (see runOne). Throws when vitest is needed and not found. */
export function defaultChecks(changed, tree, deps = {}) {
  const checks = [];
  const hookFiles = changed.filter((f) => f.startsWith('.claude/hooks/'));
  if (hookFiles.length) {
    checks.push({ name: 'hooks build', argv: ['cmd', '/c', 'npm', 'run', 'build'], cwd: join(tree, '.claude', 'hooks') });
    const tests = hookFiles.filter((f) => /\/__tests__\/.+\.test\.ts$/.test(f) && existsSync(join(tree, f)));
    if (tests.length) {
      const vitest = findVitest(tree);
      if (!vitest) throw new Error(`vitest not found from ${join(tree, '.claude', 'hooks')} up to ${dirname(tree)} (the shared store link .claude/worktrees/node_modules is missing: run scripts/worktree/shared-deps.mjs --check)`);
      checks.push({ name: 'vitest on changed hook tests', argv: [process.execPath, vitest, 'run', ...tests.map((f) => f.replace(/^\.claude\/hooks\//, ''))], cwd: join(tree, '.claude', 'hooks') });
    }
  }
  const nodeTests = changed.filter((f) => /\.test\.mjs$/.test(f) && existsSync(join(tree, f)));
  if (nodeTests.length) checks.push({ name: 'node --test on changed tests', argv: [process.execPath, '--test', ...nodeTests], cwd: tree });
  checks.push(...opcChecks(changed, tree, deps));
  checks.push(...agenticOsChecks(changed, tree, deps));
  checks.push(...parseChecks(changed, tree));
  return checks;
}

/**
 * tsc on apps/agentic-os (seat ruling 12-17, option 2). The throwaway tree has no node_modules and gets no link into the primary's (a remove that follows
 * a junction deletes the primary's packages). So the check writes tsconfig.land.json next to the app's tsconfig.json: it extends it and maps every bare package
 * to the primary checkout's node_modules, the @types folder FIRST (a package listed first would resolve to its untyped js and fail with TS7016).
 * The Playwright pure specs need a real node_modules and are a later-list item. A missing primary node_modules is one ENV error.
 */
function agenticOsChecks(changed, tree, deps) {
  if (!changed.some((f) => /^apps\/agentic-os\/.+\.(ts|tsx)$/.test(f) && existsSync(join(tree, f)))) return [];
  const root = deps.repoRoot ?? resolve(tree, '..', '..', '..');
  const nm = join(root, 'apps', 'agentic-os', 'node_modules');
  const tsc = join(nm, 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) throw new Error(`ENV: node_modules for agentic-os not found (no ${tsc}). Fix: run npm ci in apps/agentic-os of the primary checkout.`);
  const dir = join(tree, 'apps', 'agentic-os');
  const mod = nm.replace(/\\/g, '/');
  const config = { extends: './tsconfig.json', compilerOptions: { baseUrl: '.', incremental: false, paths: { '@/*': ['./src/*'], '*': [`${mod}/@types/*`, `${mod}/*`] }, typeRoots: [`${mod}/@types`] } };
  writeFileSync(join(dir, 'tsconfig.land.json'), `${JSON.stringify(config, null, 2)}\n`);
  return [{ name: 'tsc --noEmit on apps/agentic-os', argv: [process.execPath, tsc, '--noEmit', '-p', join(dir, 'tsconfig.land.json')], cwd: dir }];
}

/** The python of the opc venv: the repo's own, then the primary checkout's (a worktree has no venv). A miss throws ONE ENV-style error, never a check that fails for a missing file. */
export function findOpcPython(repoRoot) {
  const tried = [join(repoRoot, 'opc', '.venv', 'Scripts', 'python.exe'), join(repoRoot, 'opc', '.venv', 'bin', 'python')];
  const found = tried.find((p) => existsSync(p));
  if (!found) throw new Error(`ENV: python for opc not found (tried ${tried.join(', ')}). Fix: run uv sync --frozen --extra dev in opc of the primary checkout.`);
  return found;
}

/** The verdict on a pytest junit report, as CI judges it: a failing test that is NOT in the baseline fails; a baseline failure is known. { ok, tail }. */
export function judgeOpcPytest(xml, baseline) {
  const cases = parseJunit(xml);
  if (!cases.length) return { ok: false, tail: 'pytest wrote no test case: not checked' };
  const known = new Set((baseline?.failing ?? []).map((e) => e.id));
  const fresh = cases.filter((c) => c.bad && !known.has(c.id)).map((c) => c.id);
  return fresh.length ? { ok: false, tail: `new failure(s) not in the opc baseline: ${fresh.slice(0, 5).join(', ')}` } : { ok: true, tail: '' };
}

/** After the run: exit 0 or 1 means pytest ran (a failure is judged by the baseline); any other exit means it did not run the tests. */
function judgeOpcRun(res, report, baselineFile) {
  if (res.status !== 0 && res.status !== 1) return { ok: false, tail: `pytest did not run the tests (exit ${res.status}) ${`${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ').slice(0, 200)}` };
  let baseline;
  try { baseline = JSON.parse(readFileSync(baselineFile, 'utf8')); } catch (err) { return { ok: false, tail: `the opc baseline ${baselineFile} cannot be read (${String(err.message).split('\n')[0]})` }; }
  let xml;
  try { xml = readFileSync(report, 'utf8'); } catch { return { ok: false, tail: 'pytest wrote no junit report: not checked' }; }
  return judgeOpcPytest(xml, baseline);
}

/** pytest on the changed opc test files, with CI's dead database urls. Other changed opc .py files get a py_compile in parseChecks. */
function opcChecks(changed, tree, deps) {
  const tests = changed.filter((f) => OPC_TEST.test(f) && existsSync(join(tree, f)));
  if (!tests.length) return [];
  const python = deps.python ?? findOpcPython(deps.repoRoot ?? resolve(tree, '..', '..', '..'));
  const reportDir = mkdtempSync(join(tmpdir(), 'land-combined-junit-'));
  const report = join(reportDir, 'opc-junit.xml');
  const baselineFile = join(tree, 'scripts', 'ratchets', 'opc-pytest-baseline.json');
  return [{
    name: 'pytest on changed opc tests',
    argv: [python, '-m', 'pytest', '-o', 'addopts=', '--maxfail=0', '-p', 'no:cacheprovider', `--junitxml=${report}`, ...tests.map((f) => f.replace(/^opc\//, ''))],
    cwd: join(tree, 'opc'),
    env: OPC_ENV,
    judge: (res) => judgeOpcRun(res, report, baselineFile),
    cleanup: () => rmSync(reportDir, { recursive: true, force: true }),
  }];
}

/** Git Bash for `bash -n`: the env path, the usual install folders, then bash on PATH (on this machine that is WSL, which cannot read a C: tree). */
function bashPath() {
  const env = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (env && existsSync(env)) return env;
  for (const p of ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe']) if (existsSync(p)) return p;
  return 'bash';
}

/** The PowerShell parser on one file. It parses and never runs the file. */
const psParse = (file) => `$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath '${file.replace(/'/g, "''")}').Path,[ref]$t,[ref]$e);if($e -and $e.Count){$e|ForEach-Object{$_.Message};exit 1}`;

/**
 * Parse-only checks for code the test checks above do not cover, one check per changed file (a script change must not pass with nothing run).
 * Each check parses the file and never runs it: node --check (.mjs .cjs .js, not a .test.mjs: node --test runs that), the PowerShell parser (.ps1),
 * bash -n (.sh and the extensionless .githooks files), py_compile (.py) and JSON.parse (.json). A code file of another kind gets no check and is named in the refusal.
 */
export function parseChecks(changed, tree) {
  const code = changed.filter((f) => isCode(f) && existsSync(join(tree, f)) && !OPC_TEST.test(f)); // an opc test file is parsed by pytest itself
  const checks = [];
  const add = (name, argv) => checks.push({ name, argv, cwd: tree });
  for (const f of code) {
    if (/\.(mjs|cjs|js)$/.test(f) && !/\.test\.mjs$/.test(f)) add(`node --check ${f}`, [process.execPath, '--check', f]);
    else if (/\.ps1$/.test(f)) add(`powershell parse ${f}`, ['pwsh', '-NoProfile', '-NonInteractive', '-Command', psParse(f)]);
    else if (/\.sh$/.test(f) || (f.startsWith('.githooks/') && !/\.[^/]+$/.test(f))) add(`bash -n ${f}`, [bashPath(), '-n', f]);
    else if (/\.py$/.test(f)) add(`py_compile ${f}`, ['python', '-m', 'py_compile', f]);
    else if (/\.json$/.test(f)) add(`json parse ${f}`, [process.execPath, '-e', 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))', f]);
  }
  return checks;
}

function fetchWithRetry(repoPath, remote, ref, tries = 3) {
  let last = null;
  for (let n = 0; n < tries; n += 1) {
    try { git(repoPath, ['fetch', '-q', remote, ref]); return null; } catch (err) { last = err; }
  }
  return last;
}

/** True when a link (junction, symlink) sits in the first levels of the tree: a remove would follow it. */
function holdsLink(dir, depth = 3) {
  if (depth < 0) return false;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return true; }
  for (const e of entries) {
    if (e.name === '.git') continue;
    const p = join(dir, e.name);
    let st;
    try { st = lstatSync(p); } catch { return true; }
    if (st.isSymbolicLink()) return true;
    if (e.isDirectory() && holdsLink(p, depth - 1)) return true;
  }
  return false;
}

/** Remove our own temp worktree. Only a folder named _land-combined-* under <repo>/.claude/worktrees is ever touched. Returns a note or ''. */
function removeTempTree(repoPath, tree) {
  const root = resolve(repoPath, '.claude', 'worktrees') + sep;
  const full = resolve(tree);
  if (!full.startsWith(root) || !/^_land-combined-/.test(basename(full))) return `kept ${full}: not one of our temp folders`;
  if (!existsSync(full)) { try { git(repoPath, ['worktree', 'prune']); } catch { /* nothing to prune */ } return ''; }
  if (holdsLink(full)) return `kept ${full}: it holds a link, remove it by hand`;
  try {
    // Our own throwaway tree: a hook build or the join leaves changed files, so the plain remove would refuse.
    git(repoPath, ['worktree', 'remove', '--force', full]);
  } catch (err) {
    return `kept ${full}: ${String(err.message).split('\n')[0]}`;
  }
  try { git(repoPath, ['worktree', 'prune']); } catch { /* the folder is gone: a stale record is harmless */ }
  return '';
}

function runOne(check, timeoutSec) {
  const [cmd, ...args] = check.argv;
  const res = spawnSync(cmd, args, { cwd: check.cwd, env: check.env ? { ...process.env, ...check.env } : process.env, encoding: 'utf8', timeout: timeoutSec * 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
  const timedOut = res.error?.code === 'ETIMEDOUT' || (res.signal === 'SIGKILL' && res.status === null);
  const tail = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-6).join(' | ').slice(0, 400);
  if (check.judge && !timedOut && !res.error) {
    // A check with its own verdict (pytest against the opc baseline): exit 1 is "some test failed", and the judge decides if that failure is new.
    let verdict;
    try { verdict = check.judge(res); } catch (err) { verdict = { ok: false, tail: `the verdict could not be read: ${String(err.message).split('\n')[0]}` }; }
    try { check.cleanup?.(); } catch { /* a temp report folder left behind is harmless */ }
    return { ok: verdict.ok, timedOut: false, status: res.status, tail: verdict.tail || tail, error: '' };
  }
  try { check.cleanup?.(); } catch { /* as above */ }
  return { ok: !timedOut && res.status === 0 && !res.error, timedOut, status: res.status, tail, error: res.error && !timedOut ? res.error.message : '' };
}

/**
 * The check. Synchronous: the land step waits for it under the land lock.
 * deps.onWorktree(path) is called when the temp worktree exists (tests count it).
 */
export function runCombinedCheck(opts, deps = {}) {
  const { repoPath, remote, head, base = 'main', mode = 'enforce', timeoutSec = 600 } = opts;
  const started = Date.now();
  const enforce = mode !== 'warn';
  let baseShaFull = '';
  const finish = (r) => {
    const out = { checksRun: 0, ...r };
    if (!out.ok && !enforce) { out.ok = true; out.code = 0; out.message = out.message.replace('combined check: refused:', 'combined check: WARNING (warn mode, not refused):').replace('combined check: could not check:', 'combined check: WARNING (warn mode, could not check):'); }
    out.seconds = Math.round((Date.now() - started) / 100) / 10;
    if (opts.log) {
      try {
        mkdirSync(dirname(opts.log), { recursive: true });
        appendFileSync(opts.log, `${JSON.stringify({ at: new Date().toISOString(), head: short(head), headSha: String(head), baseSha: baseShaFull, precheck: Boolean(opts.precheck), base, mode, ok: out.ok, code: out.code, skipped: Boolean(out.skipped), checksRun: out.checksRun, seconds: out.seconds, message: out.message })}\n`);
      } catch { /* a log that cannot be written never changes the verdict */ }
    }
    return out;
  };
  const cannot = (why) => finish({ ok: false, code: 2, message: `combined check: could not check: ${why}` });
  const refuse = (why, extra = {}) => finish({ ok: false, code: 1, message: `combined check: refused: ${why}`, ...extra });

  const fetchError = fetchWithRetry(repoPath, remote, base);
  if (fetchError) return cannot(`git fetch ${remote} ${base} failed (${String(fetchError.message).split('\n')[0]})`);
  let baseSha;
  try { baseSha = git(repoPath, ['rev-parse', `${remote}/${base}^{commit}`]); } catch (err) { return cannot(`no ${remote}/${base}: ${String(err.message).split('\n')[0]}`); }
  baseShaFull = baseSha;
  try { git(repoPath, ['cat-file', '-e', `${head}^{commit}`]); } catch {
    if (fetchWithRetry(repoPath, remote, head)) return cannot(`the PR head ${short(head)} is not in this checkout and could not be fetched`);
  }
  try { git(repoPath, ['merge-base', '--is-ancestor', baseSha, head]); return finish({ ok: true, code: 0, skipped: true, message: `combined check: skipped (the PR head is up to date with ${remote}/${base} ${short(baseSha)})` }); } catch { /* behind: check the merged tree */ }

  const tree = join(repoPath, '.claude', 'worktrees', `_land-combined-${process.pid}-${Date.now().toString(36)}`);
  let result;
  try {
    mkdirSync(dirname(tree), { recursive: true });
    git(repoPath, ['worktree', 'add', '--detach', '-q', tree, baseSha]);
    deps.onWorktree?.(tree);
    try {
      git(tree, ['merge', '--no-commit', '--no-ff', head]);
    } catch (err) {
      let files = '';
      try { files = git(tree, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean).join(', '); } catch { /* none readable */ }
      result = refuse(`the PR conflicts with ${remote}/${base} ${short(baseSha)}${files ? ` in ${files}` : ` (${String(err.message).split('\n')[0]})`}`);
      return result;
    }
    const changed = git(tree, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
    let checks;
    if (Array.isArray(opts.checks)) checks = opts.checks;
    else if (opts.checkCmd) checks = [{ name: opts.checkCmd, argv: tokenize(opts.checkCmd).map((w, i) => (i === 0 && w === 'node' ? process.execPath : w)), cwd: tree }];
    else if (!changed.some(isCode)) return (result = finish({ ok: true, code: 0, skipped: true, message: `combined check: skipped (no code in the PR: ${changed.length} file(s) outside .claude/hooks, scripts and .githooks)` }));
    else checks = defaultChecks(changed, tree, { python: opts.python, repoRoot: opts.repoRoot ?? repoPath });
    if (!checks.length) return (result = refuse(`checks_run 0: the PR changes code and no check applies, so no check ran (code files: ${changed.filter(isCode).slice(0, 5).join(', ')}). A pass with nothing run is not a pass`, { checksRun: 0 }));
    let run = 0;
    for (const check of checks) {
      const one = runOne(check, timeoutSec);
      run += 1;
      if (one.timedOut) return (result = refuse(`check "${check.name}" timed out after ${timeoutSec} s on the merged tree of ${short(baseSha)} and ${short(head)}`, { checksRun: run }));
      if (!one.ok) return (result = refuse(`check failed on the merged tree of ${remote}/${base} ${short(baseSha)} and the PR head ${short(head)}: "${check.name}" (exit ${one.status ?? one.error}) ${one.tail}`.trim(), { checksRun: run }));
    }
    return (result = finish({ ok: true, code: 0, checksRun: run, message: `combined check: PASS (${run} check(s) on the merged tree of ${remote}/${base} ${short(baseSha)} and ${short(head)})` }));
  } catch (err) {
    return (result = cannot(String(err.message).split('\n')[0]));
  } finally {
    const note = existsSync(tree) ? removeTempTree(repoPath, tree) : '';
    if (note && result) result.message += ` [${note}]`;
  }
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => { i += 1; return argv[i]; };
    if (a === '--repo-path') o.repoPath = value();
    else if (a === '--remote') o.remote = value();
    else if (a === '--head') o.head = value();
    else if (a === '--base') o.base = value();
    else if (a === '--mode') o.mode = value();
    else if (a === '--check-cmd') o.checkCmd = value();
    else if (a === '--precheck') o.precheck = true;
    else if (a === '--timeout-sec') o.timeoutSec = Number(value());
    else if (a === '--log') o.log = value();
    else throw new Error(`unknown argument ${a}`);
  }
  for (const k of ['repoPath', 'remote', 'head']) if (!o[k]) throw new Error(`--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required`);
  if (o.mode && !['enforce', 'warn'].includes(o.mode)) throw new Error('--mode is enforce or warn');
  if (o.precheck && o.mode === 'warn') throw new Error('--precheck runs in enforce mode: drop --mode warn (a precheck that cannot refuse tells the builder nothing)');
  if (o.timeoutSec !== undefined && !(o.timeoutSec > 0)) throw new Error('--timeout-sec takes a positive number');
  return o;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) {
    console.error(`land-combined-check: ${err.message}\nusage: node scripts/github/land-combined-check.mjs --repo-path <dir> --remote <name> --head <sha> [--base main] [--mode enforce|warn] [--check-cmd "<cmd>"] [--timeout-sec N] [--log <file>]`);
    process.exit(2);
  }
  const out = runCombinedCheck({ log: join(homedir(), '.claude', 'logs', 'land-combined.log'), ...opts });
  console.log(out.message);
  process.exit(out.code);
}

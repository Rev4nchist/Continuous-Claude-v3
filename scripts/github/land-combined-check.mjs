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
 *          [--mode enforce|warn] [--precheck] [--check-cmd "<command>"] [--timeout-sec N] [--log <file>]
 *   --mode        enforce (default): a failed check refuses (exit 1). warn: the same finding prints a WARNING and exits 0 (rollback).
 *   --precheck    a builder runs the same check before pre-pr. The log row says precheck true and carries the full head (headSha) and base (baseSha) sha, so a later
 *                 land can tell whether the row still fits. It runs in enforce mode only: with --mode warn it is a usage error (exit 2).
 *   --check-cmd   one command run in the merged tree instead of the default checks (tests, or a repo with its own check).
 *   --timeout-sec the limit for each check (default 600). A hung check is stopped and refused: the land lock is not held for ever.
 *   --log         one JSON row per run (default ~/.claude/logs/land-combined.log).
 *
 * Code is judged by extension (and without regard to case) inside scripts/, .githooks/, .claude/hooks|scripts|skills|plugins|servers/: mjs cjs js ts tsx ps1 psm1 sh py json bat cmd, plus an
 * extensionless .githooks file. A .list, .jsonl, .html, .css, .sql, .xml, .state, .gitignore, a doc and anything under fixtures/ is data. A plugin or server .ts has no checker here (carried).
 * The default checks look at the files the PR changes in the merged tree (names read with git diff -z and core.quotePath=false, so a non-ASCII name stays itself):
 *   .claude/hooks/**   hooks build (.ts .tsx .json .mjs only), then vitest from the shared store on the changed hook test files; a hook .mjs also gets node --check and a hook .json a JSON parse; another hook file is parsed
 *   any *.test.mjs     node --test on the changed test files, with CI's dead database urls. A file with its own import of scratch-db.mjs runs apart: it gets the server of
 *     this machine with a database name that does not exist (an address that is not on this machine is not given out). Limit: only that direct import, at the start of its line, is seen. A test that reaches scratch-db.mjs through a helper, or starts it as a
 *     program, keeps the dead address; its failure names the file. Such a test is still PR code: it can write its own address and reach any database of this machine.
 *   opc/**: a changed opc test file (tests/ or scripts/core/) runs under pytest with CI's dead database urls and an empty HOME, judged by the opc baseline AT THE BASE SHA
 *     (a PR cannot list its own new failure): only a failure that is NOT in the baseline fails; a report that ran nothing, or a module that skipped whole and is not in
 *     the baseline skippedWhole list, fails too. Another opc .py gets py_compile. opc toml, lock and sql files are not code.
 *   apps/agentic-os/**.ts, .tsx: tsc on a temp tsconfig that maps packages to the primary checkout's node_modules (no link into the tree).
 *   any other changed code file: one parse-only check each, never a run: node --check (.mjs .cjs .js), the PowerShell parser (.ps1, the file name in an env var),
 *     bash -n (.sh, extensionless .githooks files), py_compile (.py), JSON.parse (.json). See parseChecks. They run FIRST: the hooks build rewrites dist, and a parse after it reads the rebuilt file.
 *   a changed code file that none of these covers is a REFUSAL that names it, also when other files of the PR were checked (a covered file must not hide an uncovered one).
 *   a PR that only deletes code has nothing to parse: "no checkable code" (a deleted agentic-os .ts still runs tsc, its importers can break).
 *   no code file at all (docs, data, opc and agentic-os config, tsconfig files, or only doc files under a code folder): "no code", it passes with nothing to run.
 *
 * Every tool (python, pwsh, bash, git, cmd) is an absolute path chosen when the checks are planned. A missing tool is one ENV error (exit 2), never a file failure.
 * Every child process gets NoDefaultCurrentDirectoryInExePath=1, so a planted program in the tree is never found by name.
 *
 * Exit: 0 = pass, skipped, or a warn-mode finding. 1 = refused (conflict, a failed or hung check, a code file with no check).
 *       2 = could not check (a git error, a missing tool or baseline, a usage error). In enforce mode the land stops on 2 as well; in warn mode it only warns.
 *
 * The CLI makes one Temp folder for the run (TEMP, TMP, TMPDIR; card temp-run-owned) and removes it at the end. The pytest junit and home folders live
 * in it, and every check gets it as its Temp. A caller of runCombinedCheck that passes no opts.runTemp keeps the system Temp, as before.
 * The temp worktree lives in <repo>/.claude/worktrees/_land-combined-*, so the shared store link (node_modules) serves it.
 * It is removed with git worktree remove. A link inside it keeps it (a link must never be followed by a remove).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { executedOf, parseJunit, skippedWhole } from '../ratchets/opc-pytest-ratchet.mjs';
import { openRunTemp } from '../lib/run-temp.mjs';
import { assertLocalHost, scratchUrlFor } from '../coordination/scratch-db.mjs';

const CODE_PREFIXES = ['.claude/hooks/', 'scripts/', '.githooks/', '.claude/scripts/', '.claude/skills/', '.claude/plugins/', '.claude/servers/'];
// Code is judged by EXTENSION inside a code folder (card combined-check-all-surfaces, seat ruling round 2): test-scripts.list, .jsonl, .html, .css, .sql, .xml, .state, .gitignore, docs
// and anything under fixtures/ are data, so they need no check. An extensionless file is code only under .githooks/.
const CODE_EXT = /\.(mjs|cjs|js|ts|tsx|ps1|psm1|sh|py|json|bat|cmd)$/;
const DATA_DIR = /(^|\/)fixtures\//;
// A plugin or server .ts has no checker here (its own CI job runs it): it is carried, not refused for ever. Named in the PR body.
const NO_TS_PREFIXES = ['.claude/plugins/', '.claude/servers/'];
// A tsconfig holds comments (JSONC), so it is config, not JSON to parse. Under .claude/hooks the hooks build covers it.
const TSCONFIG = /(^|\/)tsconfig[^/]*\.json$/;
// What the hooks build covers under .claude/hooks. Any other hook file goes through the parse checks.
const HOOK_BUILD_EXT = /\.(ts|tsx|json|mjs)$/;
// Every path test compares a lower-case copy: with core.ignorecase on (Windows) Scripts/x.mjs is the folder scripts/.
// opc is code only for its .py files: its toml, lock and sql files are config and data (named pass rule), as CI scopes the opc job by folder.
// apps/agentic-os is code for its ts, tsx and script files only: its json, css and sql are config and data.
export function isCode(file) {
  const f = String(file).toLowerCase();
  if (/^opc\/.+\.py$/.test(f) || /^apps\/agentic-os\/.+\.(ts|tsx|mjs|cjs|js)$/.test(f)) return true;
  const prefix = CODE_PREFIXES.find((p) => f.startsWith(p));
  if (!prefix || DATA_DIR.test(f)) return false;
  if (prefix === '.githooks/' && !/\.[^/]+$/.test(f)) return true;
  if (!CODE_EXT.test(f)) return false;
  if (NO_TS_PREFIXES.includes(prefix) && /\.tsx?$/.test(f)) return false;
  return !(TSCONFIG.test(f) && !f.startsWith('.claude/hooks/'));
}
const isHookBuild = (file) => file.toLowerCase().startsWith('.claude/hooks/') && HOOK_BUILD_EXT.test(file.toLowerCase());
// The opc test files CI collects (opc/pyproject.toml testpaths: tests and scripts/core; pytest's default file pattern test_*.py).
const OPC_TEST = /^opc\/(tests|scripts\/core)\/(.*\/)?test_[^/]*\.py$/i;
// CI runs opc pytest with these dead database urls so every database test skips (ccv3-checks.yml, opc pytest step). The land check must never reach a live database.
const DEAD_DB = 'postgresql://127.0.0.1:1/none';
const OPC_ENV = {
  OPC_POSTGRES_URL: DEAD_DB, CONTINUOUS_CLAUDE_DB_URL: DEAD_DB, DATABASE_URL: DEAD_DB, POSTGRES_URL: DEAD_DB, AGENTIC_OS_DATABASE_URL: DEAD_DB, AGENTICA_POSTGRES_URL: DEAD_DB,
  PGHOST: '127.0.0.1', PGPORT: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
};
// A program is found by its full path only, never by a name that a folder of the tree could answer.
// GIT_LFS_SKIP_SMUDGE: a PR .gitattributes must not start an lfs download inside a child.
const CHILD_ENV = { NoDefaultCurrentDirectoryInExePath: '1', GIT_LFS_SKIP_SMUDGE: '1' };
// The opc child gets this allowlist and nothing else from the caller (no token, no session id): the program lookup and the system folders it needs.
const ALLOWED_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'TEMP', 'TMP', 'ComSpec', 'COMSPEC', 'LANG', 'LC_ALL', 'TZ', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'];
const GITQ = ['-c', 'user.name=land-combined-check', '-c', 'user.email=land-combined-check@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', '-c', 'core.quotePath=false'];

/** An executable by name from PATH folders only (never the current folder). Returns an absolute path or null. */
export function which(name, env = process.env) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(delimiter).filter((d) => d && isAbsolute(d));
  // PATHEXT names first: a bare file named like the tool is not a program on Windows. statSync follows a link, as an app-execution alias (WindowsApps pwsh) needs.
  const exts = process.platform === 'win32' ? [...String(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean), ''] : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const p = join(d, `${name}${e}`);
      try { if (statSync(p).isFile()) return p; } catch { /* not here */ }
    }
  }
  return null;
}
let gitPath = null;
function gitBin() {
  gitPath ??= which('git');
  if (!gitPath) throw new Error('ENV: git not found on PATH');
  return gitPath;
}
const git = (cwd, args, opts = {}) => execFileSync(gitBin(), [...GITQ, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...CHILD_ENV }, ...opts }).trim();
const short = (sha) => String(sha).slice(0, 7);

/** A tool as an absolute path, or one ENV error. deps.which replaces the lookup in tests. */
function tool(deps, name, fix) {
  const found = (deps.which ?? which)(name);
  if (!found) throw new Error(`ENV: ${name} not found on PATH. Fix: ${fix}`);
  return found;
}
/** Git Bash for `bash -n`: the env path or the usual install folders. Never the bash on PATH: on this machine that is WSL, which cannot read a C: tree. */
function bashTool(deps) {
  if (deps.which) return tool(deps, 'bash', 'install Git for Windows');
  const env = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  if (env && existsSync(env)) return env;
  for (const p of ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe']) if (existsSync(p)) return p;
  throw new Error('ENV: bash not found (no CLAUDE_CODE_GIT_BASH_PATH and no Git for Windows in Program Files). Fix: install Git for Windows.');
}
function pwshTool(deps) {
  const find = deps.which ?? which;
  const found = find('pwsh') ?? (deps.which ? null : find('powershell'));
  if (!found) throw new Error('ENV: pwsh not found on PATH. Fix: install PowerShell 7.');
  return found;
}

/** The primary checkout of a repo or worktree: the folder that holds the common .git dir. Null when it cannot be told. */
export function primaryRoot(repoPath) {
  try {
    const common = resolve(repoPath, git(repoPath, ['rev-parse', '--git-common-dir']));
    return basename(common) === '.git' ? dirname(common) : null;
  } catch { return null; }
}
/** The roots a dependency is looked up in: given roots, else the repo (and the primary checkout when the repo is a worktree). */
const rootsOf = (deps, tree) => deps.repoRoots ?? [deps.repoRoot ?? resolve(tree, '..', '..', '..')];

/** A command line to an argument list: words and "double quoted" groups. No shell, so a kill reaches the program itself. */
export function tokenize(line) {
  const out = [];
  for (const m of String(line).matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

// An import statement or an awaited import(), at the start of its line. The words in a line comment or a one-line string do not count.
const SCRATCH_DB_IMPORT = /^(?:import\b[^'"\n]*|[\w$ \t,]*\}\s*from\s*|\s*(?:(?:const|let|var)\b[^'"\n=]*=\s*)?await\s+import\s*\(\s*)['"](?:[^'"\n]*\/)?scratch-db\.mjs['"]/m;
// scratch-db.mjs uses the server of the address only. A test that connects with the address as given finds no database.
const NO_LIVE_DB = 'no_live_database';
/** The environment of a test with a scratch database, or null when the address of this process cannot be read or names another machine. PGHOST and PGPORT stay dead: psql without an address reaches nothing. */
function serverOnlyEnv() {
  let url;
  try {
    url = new URL(scratchUrlFor(NO_LIVE_DB));
    // pg reads these query keys over the path, so they could put the live name back.
    for (const key of [...url.searchParams.keys()]) if (/^(db|dbname|database)$/i.test(key)) url.searchParams.delete(key);
    // pg takes a missing port from PGPORT, which is dead here.
    if (!url.port) url.port = '5432';
    assertLocalHost(url.toString());
  } catch { return null; }
  return { ...OPC_ENV, ...Object.fromEntries(Object.keys(OPC_ENV).filter((k) => k.endsWith('_URL')).map((k) => [k, url.toString()])), PGDATABASE: NO_LIVE_DB };
}

const NO_DATABASE = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|password authentication failed|database "[^"]*" does not exist/;

/** The verdict of a node --test check: a failure names the test files, because the counters alone ("fail 0, cancelled 36") name none. */
function nodeTestJudge(files, needsDb) {
  return (res) => {
    if (res.status === 0) return { ok: true, tail: '' };
    const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
    // node prints a Windows path with one or two backslashes. The whole path from the tree root is matched, not the base name.
    const marked = out.split('\n').filter((l) => /location:|^\s*not ok /.test(l)).join('\n').replace(/\\+/g, '/');
    // The longest path first, and its text is taken out: scripts/x.test.mjs sits inside .claude/scripts/x.test.mjs.
    let rest = marked;
    const named = [...files].sort((a, b) => b.length - a.length).filter((f) => {
      const found = rest.includes(f);
      rest = rest.split(f).join('');
      return found;
    });
    const what = needsDb && NO_DATABASE.test(out) ? 'needs a database (the database of this machine refused or did not answer)' : 'failed or cancelled tests in';
    const counts = out.trim().split('\n').filter((l) => /^# (pass|fail|cancelled) /.test(l.trim())).join(' | ');
    return { ok: false, tail: `${what}: ${(named.length ? named : files).join(', ')}${counts ? ` | ${counts}` : ''}`.slice(0, 600) };
  };
}

/** The retry count and the test time limit of pre-pr.mjs and ccv3-checks.yml (C76). The verbose reporter is the one that names a retried test. */
const HOOKS_VITEST_OPTIONS = ['--retry=2', '--testTimeout=30000', '--reporter=verbose'];

/** The line for tests that passed only on a retry: with retries alone such a pass is silent. */
function retryNote(res) {
  const names = String(res.stdout ?? '').replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter((l) => /^\s*✓ .*\(retry x\d+\)/.test(l)).map((l) => l.replace(/^\s*✓\s*/, '').replace(/[\x00-\x1f\x7f]/g, '').trim()); // a test name is PR text: no control character reaches the terminal
  return names.length ? `${names.length} test(s) passed only on a retry: ${names.join('; ').slice(0, 600)}` : '';
}

/**
 * vitest for the throwaway tree. The tree has no node_modules of its own: the hooks packages are reached through the shared store link
 * (<repo>/.claude/worktrees/node_modules), one folder above the tree. Look there and nowhere else: a vitest the PR put inside the tree
 * (.claude/hooks/node_modules) is PR code and must never be the runner. Returns the vitest.mjs path or null.
 */
export function findVitest(tree) {
  const found = join(dirname(tree), 'node_modules', 'vitest', 'vitest.mjs');
  return existsSync(found) ? found : null;
}

/**
 * The plan for the changed files: { checks, unchecked, deleted }. checks is a list of { name, argv, cwd, env?, prepare?, judge?, cleanup? }, no shell is ever used (see runOne).
 * unchecked names the code files that exist in the tree and that no check covers; deleted names the deleted code files (nothing to parse).
 * Throws one ENV error when a tool or dependency is missing (vitest, python, pwsh, bash, cmd, the agentic-os node_modules, the opc baseline).
 */
export function planChecks(changed, tree, deps = {}) {
  const checks = [];
  const covered = new Set();
  const present = (f) => existsSync(join(tree, f));
  const code = changed.filter(isCode);
  const hookFiles = changed.filter(isHookBuild); // the hooks build covers .ts, .tsx, .json and .mjs only; another hook file (.sh, .cjs) is parsed
  if (hookFiles.length) {
    checks.push({ name: 'hooks build', argv: [tool(deps, 'cmd', 'this check runs on Windows'), '/c', 'npm', 'run', 'build'], cwd: join(tree, '.claude', 'hooks') });
    hookFiles.forEach((f) => covered.add(f));
    const tests = hookFiles.filter((f) => /\/__tests__\/.+\.test\.ts$/i.test(f) && present(f));
    if (tests.length) {
      const vitest = findVitest(tree);
      if (!vitest) throw new Error(`vitest not found from ${join(tree, '.claude', 'hooks')} up to ${dirname(tree)} (the shared store link .claude/worktrees/node_modules is missing: run scripts/worktree/shared-deps.mjs --check)`);
      checks.push({ name: 'vitest on changed hook tests', argv: [process.execPath, vitest, 'run', ...HOOKS_VITEST_OPTIONS, ...tests.map((f) => f.replace(/^\.claude\/hooks\//i, ''))], cwd: join(tree, '.claude', 'hooks'), note: retryNote });
    }
  }
  const nodeTests = changed.filter((f) => /\.test\.mjs$/i.test(f) && present(f));
  // The changed tests run with CI's dead database urls (a test must not reach a live database). The empty HOME is carried: a test that reads ~/.claude would fail for the wrong reason.
  // A test that imports scratch-db.mjs makes its own database and dies on the dead address, so it runs apart (serverOnlyEnv).
  const imports = nodeTests.filter((f) => SCRATCH_DB_IMPORT.test(readFileSync(join(tree, f), 'utf8')));
  const dbEnv = imports.length ? serverOnlyEnv() : null;
  const withDb = dbEnv ? imports : [];
  for (const [name, files, env, needsDb] of [
    ['node --test on changed tests', nodeTests.filter((f) => !withDb.includes(f)), { ...OPC_ENV }, false],
    ['node --test on changed tests with a database', withDb, dbEnv, true],
  ]) {
    if (files.length) { checks.push({ name, argv: [process.execPath, '--test', ...files], cwd: tree, env, judge: nodeTestJudge(files, needsDb) }); files.forEach((f) => covered.add(f)); }
  }
  const opc = opcChecks(changed, tree, deps);
  checks.push(...opc.checks); opc.covered.forEach((f) => covered.add(f));
  const aos = agenticOsChecks(changed, tree, deps);
  checks.push(...aos.checks); aos.covered.forEach((f) => covered.add(f));
  const parse = parseChecksPlan(changed, tree, deps);
  parse.covered.forEach((f) => covered.add(f));
  // The parse checks go first: the hooks build rewrites .claude/hooks/dist, so a node --check after it would read the rebuilt file, not the merged one.
  return { checks: [...parse.checks, ...checks], unchecked: code.filter((f) => present(f) && !covered.has(f)), deleted: code.filter((f) => !present(f)) };
}

/** The checks alone (the plan without the verdict on uncovered files). */
export function defaultChecks(changed, tree, deps = {}) {
  return planChecks(changed, tree, deps).checks;
}

/**
 * tsc on apps/agentic-os (seat ruling 12-17, option 2). The throwaway tree has no node_modules and gets no link into the primary's (a remove that follows
 * a junction deletes the primary's packages). So the check writes tsconfig.land.json next to the app's tsconfig.json: it extends it and maps every bare package
 * to the primary checkout's node_modules, the @types folder FIRST (a package listed first would resolve to its untyped js and fail with TS7016).
 * A deleted .ts runs it too: its importers can break. The Playwright pure specs need a real node_modules and are a later-list item. A missing primary node_modules is one ENV error.
 */
function agenticOsChecks(changed, tree, deps) {
  const tsFiles = changed.filter((f) => /^apps\/agentic-os\/.+\.(ts|tsx)$/i.test(f));
  if (!tsFiles.length) return { checks: [], covered: [] };
  const roots = rootsOf(deps, tree);
  const nm = roots.map((r) => join(r, 'apps', 'agentic-os', 'node_modules')).find((d) => existsSync(join(d, 'typescript', 'bin', 'tsc')));
  if (!nm) throw new Error(`ENV: node_modules for agentic-os not found (no typescript/bin/tsc under ${roots.map((r) => join(r, 'apps', 'agentic-os', 'node_modules')).join(' or ')}). Fix: run npm ci in apps/agentic-os of the primary checkout.`);
  const dir = join(tree, 'apps', 'agentic-os');
  const mod = nm.replace(/\\/g, '/');
  // composite and incremental are pinned off here AND on the command line: a PR tsconfig with composite and tsBuildInfoFile would make tsc write a file at a path the PR chose.
  const config = { extends: './tsconfig.json', compilerOptions: { baseUrl: '.', incremental: false, composite: false, paths: { '@/*': ['./src/*'], '*': [`${mod}/@types/*`, `${mod}/*`] }, typeRoots: [`${mod}/@types`] } };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'tsconfig.land.json'), `${JSON.stringify(config, null, 2)}\n`);
  return { checks: [{ name: 'tsc --noEmit on apps/agentic-os', argv: [process.execPath, join(nm, 'typescript', 'bin', 'tsc'), '--noEmit', '--composite', 'false', '--incremental', 'false', '-p', join(dir, 'tsconfig.land.json')], cwd: dir }], covered: tsFiles };
}

/** The python of the opc venv: the first root that has one (a worktree has no venv, so the primary checkout comes next). A miss throws ONE ENV error, never a check that fails for a missing file. */
export function findOpcPython(roots) {
  const list = Array.isArray(roots) ? roots : [roots];
  const tried = list.flatMap((r) => [join(r, 'opc', '.venv', 'Scripts', 'python.exe'), join(r, 'opc', '.venv', 'bin', 'python')]);
  const found = tried.find((p) => existsSync(p));
  if (!found) throw new Error(`ENV: python for opc not found (tried ${tried.join(', ')}). Fix: run uv sync --frozen --extra dev in opc of the primary checkout.`);
  return found;
}

/**
 * The verdict on a pytest junit report, as CI judges it. baseline is the baseline document AT THE BASE SHA: { failing: [{ id, reason }], skippedWhole?: [{ module, reason }] }.
 * A failing test that is NOT in it fails. A report with no test case, a report where nothing executed (all skipped), and a module that skipped whole and is not listed fail too. { ok, tail }.
 */
export function judgeOpcPytest(xml, baseline) {
  const cases = parseJunit(xml);
  if (!cases.length) return { ok: false, tail: 'pytest wrote no test case: not checked' };
  const listed = new Set((baseline?.skippedWhole ?? []).map((e) => e.module));
  const wholeAll = [...skippedWhole(cases).keys()];
  if (!executedOf(cases)) {
    // Under the dead database every test of a database module skips. CI names such a module in skippedWhole; when EVERY skipped module is named there, nothing ran and the baseline says so.
    if (wholeAll.length && wholeAll.every((m) => listed.has(m))) return { ok: true, tail: `every test skipped, and every skipped module is named in the baseline skippedWhole (${wholeAll.slice(0, 5).join(', ')}): nothing ran, as the baseline expects` };
    return { ok: false, tail: `no test ran (all ${cases.length} skipped): not checked` };
  }
  const whole = wholeAll.filter((m) => !listed.has(m));
  if (whole.length) return { ok: false, tail: `SKIPPED WHOLE (every test of the module skipped, and the baseline does not list it): ${whole.slice(0, 5).join(', ')}` };
  const known = new Set((baseline?.failing ?? []).map((e) => e.id));
  const fresh = cases.filter((c) => c.bad && !known.has(c.id)).map((c) => c.id);
  return fresh.length ? { ok: false, tail: `new failure(s) not in the opc baseline: ${fresh.slice(0, 5).join(', ')}` } : { ok: true, tail: '' };
}

/** After the run: exit 0 or 1 means pytest ran (a failure is judged by the baseline); any other exit (2 to 5) means it did not run the tests. */
export function judgeOpcRun(res, report, baseline) {
  if (res.status !== 0 && res.status !== 1) return { ok: false, tail: `pytest did not run the tests (exit ${res.status}) ${`${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ').slice(0, 200)}` };
  let xml;
  try { xml = readFileSync(report, 'utf8'); } catch { return { ok: false, tail: 'pytest wrote no junit report: not checked' }; }
  return judgeOpcPytest(xml, baseline);
}

/**
 * pytest on the changed opc test files, with CI's dead database urls and an empty HOME (so ~/.claude/.env and a user profile are out of reach). The known failures come from
 * deps.baselineAt(), the baseline text AT THE BASE SHA: a PR cannot approve its own failing test. The temp folders are made just before the run and removed after it.
 */
function opcChecks(changed, tree, deps) {
  const tests = changed.filter((f) => OPC_TEST.test(f) && existsSync(join(tree, f)));
  if (!tests.length) return { checks: [], covered: [] };
  const python = deps.python ?? findOpcPython(rootsOf(deps, tree));
  if (typeof deps.baselineAt !== 'function') throw new Error('ENV: no source for the opc baseline (the caller passes baselineAt)');
  let baseline;
  try { baseline = JSON.parse(deps.baselineAt()); } catch (err) { throw new Error(`the opc baseline at the base sha cannot be read (${String(err.message).split('\n')[0]})`); }
  const id = randomBytes(4).toString('hex');
  const tempBase = deps.tempRoot ?? tmpdir(); // the run Temp when the CLI made one
  const reportDir = join(tempBase, `land-combined-junit-${id}`);
  const homeDir = join(tempBase, `land-combined-home-${id}`);
  const report = join(reportDir, 'opc-junit.xml');
  return {
    checks: [{
      name: 'pytest on changed opc tests',
      argv: [python, '-m', 'pytest', '-o', 'addopts=', '--maxfail=0', '-p', 'no:cacheprovider', `--junitxml=${report}`, ...tests.map((f) => f.replace(/^opc\//i, ''))],
      cwd: join(tree, 'opc'),
      cleanEnv: true, // an allowlist env: nothing of the caller (token, session id) reaches the PR's tests
      env: { ...OPC_ENV, ...(deps.tempRoot ? { TEMP: tempBase, TMP: tempBase, TMPDIR: tempBase } : {}), HOME: homeDir, USERPROFILE: homeDir, APPDATA: homeDir, LOCALAPPDATA: homeDir },
      // An empty .env at the tree root and in opc/ replaces any .env the PR carries, so a dotenv loader finds no value.
      prepare: () => { mkdirSync(reportDir, { recursive: true }); mkdirSync(homeDir, { recursive: true }); writeFileSync(join(tree, '.env'), ''); writeFileSync(join(tree, 'opc', '.env'), ''); },
      judge: (res) => judgeOpcRun(res, report, baseline),
      // A run root that this run made owns both folders: they go with the root, or stay with it when it is kept (a grandchild may still use them).
      // A reused root belongs to a parent that may keep it, so the check removes its own two folders there, but only when the child left no doubt.
      ...(deps.tempRoot && !deps.tempReused ? {} : { cleanup: (doubt) => { if (doubt && deps.tempRoot) return; rmSync(reportDir, { recursive: true, force: true }); rmSync(homeDir, { recursive: true, force: true }); } }),
    }],
    covered: tests,
  };
}

/** The PowerShell parser on one file. It parses and never runs the file. The file name arrives in LAND_PS_FILE, never inside this text. */
const PS_PARSE = "$ErrorActionPreference='Stop';$f=$env:LAND_PS_FILE;$e=$null;$t=$null;[void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $f).Path,[ref]$t,[ref]$e);if($e -and $e.Count){$e|ForEach-Object{$_.Message};exit 1}";

/**
 * Parse-only checks for code the test checks above do not cover, one check per changed file (a script change must not pass with nothing run).
 * Each check parses the file and never runs it: node --check (.mjs .cjs .js, not a .test.mjs: node --test runs that), the PowerShell parser (.ps1),
 * bash -n (.sh and the extensionless .githooks files), py_compile (.py, with the opc python, -I and the dead database env) and JSON.parse (.json, not a tsconfig).
 * Returns { checks, covered }. A code file of another kind is in neither: planChecks names it as unchecked.
 */
function parseChecksPlan(changed, tree, deps) {
  // pytest parses an opc test; the hooks build covers its own file kinds, except a hook .mjs or .json: the build does not read every one, so each gets its own parse too.
  const code = changed.filter((f) => isCode(f) && existsSync(join(tree, f)) && !OPC_TEST.test(f) && (!isHookBuild(f) || /\.(mjs|json)$/i.test(f)));
  const checks = [];
  const covered = [];
  const add = (f, name, argv, extra = {}) => { checks.push({ name, argv, cwd: tree, ...extra }); covered.push(f); };
  for (const f of code) {
    if (/\.(mjs|cjs|js)$/i.test(f) && !/\.test\.mjs$/i.test(f)) add(f, `node --check ${f}`, [process.execPath, '--check', f]);
    else if (/\.(ps1|psm1)$/i.test(f)) add(f, `powershell parse ${f}`, [pwshTool(deps), '-NoProfile', '-NonInteractive', '-Command', PS_PARSE], { env: { LAND_PS_FILE: f } });
    else if (/\.sh$/i.test(f) || (f.toLowerCase().startsWith('.githooks/') && !/\.[^/]+$/.test(f))) add(f, `bash -n ${f}`, [bashTool(deps), '-n', f]);
    else if (/\.py$/i.test(f)) add(f, `py_compile ${f}`, [deps.python ?? findOpcPython(rootsOf(deps, tree)), '-I', '-m', 'py_compile', f], { env: OPC_ENV });
    else if (/\.json$/i.test(f) && !TSCONFIG.test(f.toLowerCase())) add(f, `json parse ${f}`, [process.execPath, '-e', 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))', f]);
  }
  return { checks, covered };
}
/** The parse-only checks for the changed files, as a list. */
export function parseChecks(changed, tree, deps = {}) {
  return parseChecksPlan(changed, tree, deps).checks;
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

/**
 * Run one check. A check may carry prepare() (made just before the run), judge(res) (its own verdict) and cleanup(doubt) (after the run).
 * runEnv (TEMP, TMP, TMPDIR of the run Temp) is added to the child env, also for a check with an allowlist env; the check's own env wins.
 * `doubt` is true when the child ended by a time-out, a signal, a spawn error or with no exit status: a descendant may still write to the run Temp. It never changes `ok`.
 * `spawn` replaces spawnSync, only under node --test (NODE_TEST_CONTEXT); any other process always spawns for real.
 */
export function runOne(check, timeoutSec, runEnv = {}, testSpawn = undefined) {
  const spawn = (process.env.NODE_TEST_CONTEXT && testSpawn) || spawnSync;
  const [cmd, ...args] = check.argv;
  try { check.prepare?.(); } catch (err) {
    try { check.cleanup?.(); } catch { /* a half-made temp folder left behind is harmless */ }
    return { ok: false, timedOut: false, status: null, tail: '', error: `prepare failed: ${String(err.message).split('\n')[0]}` };
  }
  const base = check.cleanEnv ? Object.fromEntries(ALLOWED_ENV.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])) : process.env;
  // The default output limit of spawnSync is 1 MB, and the verbose reporter of vitest prints one line for each test.
  const res = spawn(cmd, args, { cwd: check.cwd, env: { ...base, ...CHILD_ENV, ...runEnv, ...(check.env ?? {}) }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutSec * 1000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
  // Node also stops a child with the kill signal for another reason (the output limit): the error then names it, and it is no time-out.
  const timedOut = res.error ? res.error.code === 'ETIMEDOUT' : res.signal === 'SIGKILL' && res.status === null;
  const doubt = Boolean(timedOut || res.error || res.signal || res.status === null || res.status === undefined);
  const tail = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n').slice(-6).join(' | ').slice(0, 400);
  let verdict = null;
  if (check.judge && !timedOut && !res.error) {
    // A check with its own verdict (pytest against the opc baseline): exit 1 is "some test failed", and the judge decides if that failure is new.
    try { verdict = check.judge(res); } catch (err) { verdict = { ok: false, tail: `the verdict could not be read: ${String(err.message).split('\n')[0]}` }; }
  }
  try { check.cleanup?.(doubt); } catch { /* a temp folder left behind is harmless */ }
  if (verdict) return { ok: verdict.ok, timedOut: false, status: res.status, tail: verdict.tail || tail, error: '', doubt };
  return { ok: !timedOut && res.status === 0 && !res.error, timedOut, status: res.status, tail, error: res.error && !timedOut ? res.error.message : '', doubt, note: check.note?.(res) ?? '' };
}

/**
 * The files the merge changes, read the way git hands them over safely: NUL-separated, no quoting of non-ASCII names.
 * --no-renames: a rename is its source (a deletion) and its target (an addition), so a code file moved out of the code folders still counts.
 */
function changedFiles(tree) {
  return execFileSync(gitBin(), [...GITQ, 'diff', '--cached', '--name-only', '--no-renames', '-z'], { cwd: tree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...CHILD_ENV } }).split('\0').filter(Boolean);
}

/**
 * The check. Synchronous: the land step waits for it under the land lock.
 * deps.onWorktree(path) is called when the temp worktree exists (tests count it).
 */
export function runCombinedCheck(opts, deps = {}) {
  const { repoPath, remote, head, base = 'main', mode = 'enforce', timeoutSec = 600 } = opts;
  const started = Date.now();
  const enforce = mode !== 'warn';
  if (opts.precheck && !enforce) return { ok: false, code: 2, checksRun: 0, message: 'combined check: could not check: --precheck runs in enforce mode (a precheck that cannot refuse tells the builder nothing)' };
  let baseShaFull = '';
  let headFull = String(head);
  const finish = (r) => {
    const out = { checksRun: 0, ...r };
    if (!out.ok && !enforce) { out.ok = true; out.code = 0; out.message = out.message.replace('combined check: refused:', 'combined check: WARNING (warn mode, not refused):').replace('combined check: could not check:', 'combined check: WARNING (warn mode, could not check):'); }
    out.seconds = Math.round((Date.now() - started) / 100) / 10;
    if (opts.log) {
      try {
        mkdirSync(dirname(opts.log), { recursive: true });
        appendFileSync(opts.log, `${JSON.stringify({ at: new Date().toISOString(), head: short(headFull), headSha: headFull, baseSha: baseShaFull, precheck: Boolean(opts.precheck), base, mode, ok: out.ok, code: out.code, skipped: Boolean(out.skipped), checksRun: out.checksRun, seconds: out.seconds, message: out.message })}\n`);
      } catch { /* a log that cannot be written never changes the verdict */ }
    }
    return out;
  };
  const cannot = (why) => finish({ ok: false, code: 2, message: `combined check: could not check: ${why}` });
  const refuse = (why, extra = {}) => finish({ ok: false, code: 1, message: `combined check: refused: ${why}`, ...extra });

  const fetchError = fetchWithRetry(repoPath, remote, base);
  if (fetchError) return cannot(`git fetch ${remote} ${base} failed (${String(fetchError.message).split('\n')[0]})`);
  let baseSha;
  // The full ref name: a local branch or tag called fork/main must never stand in for the remote main.
  try { baseSha = git(repoPath, ['rev-parse', `refs/remotes/${remote}/${base}^{commit}`]); } catch (err) { return cannot(`no ${remote}/${base}: ${String(err.message).split('\n')[0]}`); }
  baseShaFull = baseSha;
  try { git(repoPath, ['cat-file', '-e', `${head}^{commit}`]); } catch {
    if (fetchWithRetry(repoPath, remote, head)) return cannot(`the PR head ${short(head)} is not in this checkout and could not be fetched`);
  }
  try { headFull = git(repoPath, ['rev-parse', `${head}^{commit}`]); } catch (err) { return cannot(`the PR head ${short(head)} is not a commit: ${String(err.message).split('\n')[0]}`); }
  try { git(repoPath, ['merge-base', '--is-ancestor', baseSha, headFull]); return finish({ ok: true, code: 0, skipped: true, message: `combined check: skipped (the PR head is up to date with ${remote}/${base} ${short(baseSha)})` }); } catch { /* behind: check the merged tree */ }

  const tree = join(repoPath, '.claude', 'worktrees', `_land-combined-${process.pid}-${Date.now().toString(36)}`);
  let result;
  try {
    mkdirSync(dirname(tree), { recursive: true });
    git(repoPath, ['worktree', 'add', '--detach', '-q', tree, baseSha]);
    deps.onWorktree?.(tree);
    try {
      git(tree, ['merge', '--no-commit', '--no-ff', headFull]);
    } catch (err) {
      let files = '';
      try { files = git(tree, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean).join(', '); } catch { /* none readable */ }
      result = refuse(`the PR conflicts with ${remote}/${base} ${short(baseSha)}${files ? ` in ${files}` : ` (${String(err.message).split('\n')[0]})`}`);
      return result;
    }
    const changed = changedFiles(tree);
    let checks;
    if (Array.isArray(opts.checks)) checks = opts.checks;
    else if (opts.checkCmd) checks = [{ name: opts.checkCmd, argv: tokenize(opts.checkCmd).map((w, i) => (i === 0 && w === 'node' ? process.execPath : w)), cwd: tree }];
    else if (!changed.some(isCode)) return (result = finish({ ok: true, code: 0, skipped: true, message: `combined check: skipped (no code in the PR: ${changed.length} file(s) outside the code folders, or only config, data and doc files)` }));
    else {
      const roots = [...new Set([opts.repoRoot, repoPath, primaryRoot(repoPath)].filter(Boolean))];
      const plan = planChecks(changed, tree, { python: opts.python, which: deps.which, tempRoot: opts.runTemp?.root ?? undefined, tempReused: opts.runTemp?.reused, repoRoots: roots, baselineAt: () => git(repoPath, ['show', `${baseSha}:scripts/ratchets/opc-pytest-baseline.json`]) });
      if (plan.unchecked.length) return (result = refuse(`${plan.checks.length ? '' : 'checks_run 0: '}the PR changes code and no check applies to ${plan.unchecked.length} file(s) (code files: ${plan.unchecked.slice(0, 5).join(', ')}). A pass with nothing run on a file is not a pass`, { checksRun: 0 }));
      if (!plan.checks.length) return (result = finish({ ok: true, code: 0, skipped: true, message: `combined check: skipped (no checkable code: ${plan.deleted.length} deletion(s), nothing left to parse)` }));
      checks = plan.checks;
    }
    if (!checks.length) return (result = refuse(`checks_run 0: the PR changes code and no check applies, so no check ran (code files: ${changed.filter(isCode).slice(0, 5).join(', ')}). A pass with nothing run is not a pass`, { checksRun: 0 }));
    let run = 0;
    const notes = [];
    for (const check of checks) {
      const one = runOne(check, timeoutSec, opts.runTemp?.env ?? {}, deps.spawn);
      run += 1;
      if (one.timedOut) return (result = refuse(`check "${check.name}" timed out after ${timeoutSec} s on the merged tree of ${short(baseSha)} and ${short(headFull)}`, { checksRun: run, tempDoubt: true })); // a grandchild may still write to the run Temp
      if (!one.ok) return (result = refuse(`check failed on the merged tree of ${remote}/${base} ${short(baseSha)} and the PR head ${short(headFull)}: "${check.name}" (exit ${one.status ?? one.error}) ${one.tail}`.trim(), { checksRun: run, ...(one.doubt ? { tempDoubt: true } : {}) }));
      if (one.note) notes.push(one.note);
    }
    return (result = finish({ ok: true, code: 0, checksRun: run, message: `combined check: PASS (${run} check(s) on the merged tree of ${remote}/${base} ${short(baseSha)} and ${short(headFull)})${notes.map((n) => ` [${n}]`).join('')}` }));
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
    console.error(`land-combined-check: ${err.message}\nusage: node scripts/github/land-combined-check.mjs --repo-path <dir> --remote <name> --head <sha> [--base main] [--mode enforce|warn] [--precheck] [--check-cmd "<cmd>"] [--timeout-sec N] [--log <file>]`);
    process.exit(2);
  }
  const runTemp = openRunTemp({ label: 'land-combined-check' });
  if (runTemp.note) console.error(`land-combined-check: ${runTemp.note}`);
  let out;
  try {
    out = runCombinedCheck({ log: join(homedir(), '.claude', 'logs', 'land-combined.log'), ...opts, runTemp });
  } finally {
    try { runTemp.close(out?.tempDoubt || !out ? { keep: out ? 'timeout' : 'error' } : { live: 0 }); } catch { /* a folder that stays is reported by the Temp report; it never changes the verdict */ }
  }
  console.log(out.message);
  process.exit(out.code);
}

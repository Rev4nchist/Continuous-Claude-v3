// Tests for the wiring of the run-owned Temp folder (card temp-run-owned, PR A): pre-pr, run-test-scripts, land-combined-check and the pf9 case.
// Each test starts the real entry point in a child process whose TEMP, TMP and TMPDIR are a scratch base, then reads the base.
// A leak shows as a folder left in the base. No test reads or writes the real Temp or the real ~/.claude/state.
//
// How the wiring can fail, one test each:
//   R1a  a gate child that leaves a temp folder leaves it in the base (defaultExecAsync)
//   R1b  the same through the sync exec (defaultExec)
//   R1c  the CodeRabbit review child does not get the run Temp (defaultCrRunner)
//   R2   npm run test:scripts (run-test-scripts.mjs) leaves a test's temp folder in the base
//   R3a  land-combined-check leaves a check's temp folder in the base
//   R3b  the opc junit and home folders are made outside the run root, or the check env lacks TEMP
//   R3c  runOne drops the run env for a check that gets an allowlist env (cleanEnv)
//   R6   run-test-scripts under a parent run makes a second root or removes the parent's root
//   R8a  a handled signal removes the root, or does not mark the record
//   R8b  an error exit (the exit handler) removes the root, or does not mark the record
//   R10  the pf9 case leaves prepr-pf9-* or its body file in the base
//   R11a a bash gate that uses mktemp -d leaves a folder in the base
//   R11b a PowerShell gate that uses GetTempPath() leaves a folder in the base
//   R12  a records folder that cannot be written fails the gate, or the gate gets a half made root instead of the system Temp
//   R13  the engine shadow worker (detached, outlives the run) gets the run root
//   R13b a worker started inside a nested run keeps the run root as its Temp, or the marker
//   R15  a throw in main() after the root is open removes the root
//   R16  a gate that timed out (its grandchild may still write) does not keep the root
//   R17  a review child that has not exited (a time-out clears the runner's own pointer first) does not keep the root
//   R18  land-combined-check removes the root after a timed out check although a grandchild still writes to it
//   R19  run-test-scripts removes the root after a runner that died by a signal
//   R20  a review child that timed out and then exited lets close remove the root while a writer survives (TIGER 1)
//   R21  a check child that ended by a signal with a null status lets the CLI remove the root (TIGER 2)
//   R22  the per-check pytest cleanup removes the home and junit folders of a root that the run owner keeps (TIGER 3)
//   R24  a review child that a signal ended does not keep the root
//   R14a a real run (no test context) does not use the default state folder under the home
//   R14b a run under node --test with no records seam writes the real state folder
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { defaultChecks, runCombinedCheck, runOne } from './land-combined-check.mjs';

registerTempCleanup();

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const PRE_PR = join(REPO, 'scripts', 'github', 'pre-pr.mjs');
const PRE_PR_URL = pathToFileURL(PRE_PR).href;
const CASES = join(REPO, 'scripts', 'github', 'pre-pr.cases.mjs');
const RUN_TEST_SCRIPTS = join(REPO, 'scripts', 'github', 'run-test-scripts.mjs');
const LAND_CHECK = join(REPO, 'scripts', 'github', 'land-combined-check.mjs');
const GIT_BASH = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash';

/** <dir>/base is the fake Temp the process under test sees; <dir>/rec holds the owner records; <dir>/work holds fixtures. */
function scratch() {
  const dir = makeTempDir('run-temp-wire-');
  const s = { dir, base: join(dir, 'base'), rec: join(dir, 'rec'), work: join(dir, 'work'), lock: join(dir, 'lock') };
  for (const d of [s.base, s.rec, s.work, s.lock]) mkdirSync(d);
  return s;
}
/** The env of a process under test: the scratch base is its Temp. A parent's run marker and test context never leak in. */
function envOf(s, extra = {}) {
  const env = { ...process.env, TEMP: s.base, TMP: s.base, TMPDIR: s.base, CCV3_TEMP_RUNS_DIR: s.rec, RUN_LOCK_DIR: s.lock };
  delete env.CCV3_RUN_TEMP_ROOT;
  delete env.CCV3_REAL_TEMP; // under pre-pr the outer run root sets it: the test picks its own
  delete env.NODE_TEST_CONTEXT;
  return { ...env, ...extra };
}
const run = (args, opts) => spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 120_000, ...opts });
const same = (a, b) => realpathSync(a).toLowerCase() === realpathSync(b).toLowerCase();

/** A gate child that makes a folder in its Temp, leaves it, and prints where its Temp is. */
const LEAKER = [
  "import { mkdtempSync, writeFileSync } from 'node:fs';",
  "import { tmpdir } from 'node:os';",
  "import { join } from 'node:path';",
  "const d = mkdtempSync(join(tmpdir(), 'leak-'));",
  "writeFileSync(join(d, 'f.txt'), 'x');",
  'process.stdout.write(tmpdir());',
].join('\n');

/** A driver that opens pre-pr's run Temp the way main() does, runs gate specs through the real exec functions, and closes. A missing export is undefined, not an import error. */
const DRIVER = `
import * as PRE from ${JSON.stringify(PRE_PR_URL)};
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const mode = process.argv[2];
const spec = JSON.parse(process.argv[3]);
const opened = PRE.openPreprRunTemp?.({ label: 'driver' });
const out = { root: opened?.root ?? null, note: opened?.note ?? null };
if (mode === 'async') out.result = await PRE.defaultExecAsync(spec);
if (mode === 'sync') out.result = PRE.defaultExec(spec);
if (mode === 'cr') out.result = await PRE.defaultCrRunner({ cwd: spec.cwd, args: ['review'], timeoutMs: 60000 }, { command: process.execPath, prefixArgs: ['-e', spec.script] });
if (mode === 'linger') {
  const fake = Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  out.result = await PRE.defaultCrRunner({ cwd: spec.cwd, args: ['review'], timeoutMs: 300 }, { spawnFn: () => fake, killer() {}, killGraceMs: 50, tickMs: 100000 });
}
if (mode === 'signalled') {
  const fake = Object.assign(new EventEmitter(), { pid: 1, stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  const spawnFn = () => { setImmediate(() => { fake.emit('exit', null, 'SIGTERM'); fake.emit('close', null, 'SIGTERM'); }); return fake; };
  out.result = await PRE.defaultCrRunner({ cwd: spec.cwd, args: ['review'], timeoutMs: 60000 }, { spawnFn, killer() {}, tickMs: 100000 });
}
out.closed = PRE.closePreprRunTemp?.() ?? null;
process.stdout.write(JSON.stringify(out));
`;

function drive(s, mode, spec, extraEnv = {}) {
  const driver = join(s.work, 'driver.mjs');
  writeFileSync(driver, DRIVER);
  const r = run([driver, mode, JSON.stringify(spec)], { cwd: s.work, env: envOf(s, extraEnv) });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

function leakSpec(s) {
  const file = join(s.work, 'leak.mjs');
  writeFileSync(file, LEAKER);
  return { cmd: 'node', args: [file], cwd: s.work, timeoutMs: 60_000 };
}

/** The gate child saw a Temp that is one folder inside the base, named for the run, and the base holds nothing afterwards. */
function assertOwnedAndEmpty(s, childTmp) {
  assert.ok(basename(childTmp).startsWith('ccv3-run-'), `the gate child's Temp is ${childTmp}, not a ccv3-run folder`);
  assert.equal(realpathSync(dirname(childTmp)).toLowerCase(), realpathSync(s.base).toLowerCase(), 'the run root is directly inside the base');
  assert.deepEqual(readdirSync(s.base), [], 'the base holds nothing after the run');
  assert.deepEqual(readdirSync(s.rec), [], 'no owner record is left');
}

test('R1a: a gate child that leaves a temp folder leaves nothing in the base (defaultExecAsync)', () => {
  const s = scratch();
  const out = drive(s, 'async', leakSpec(s));
  assert.equal(out.result.status, 0, out.result.stderr);
  assertOwnedAndEmpty(s, out.result.stdout);
});

test('R1b: the same through the sync exec (defaultExec)', () => {
  const s = scratch();
  const out = drive(s, 'sync', leakSpec(s));
  assert.equal(out.result.status, 0, out.result.stderr);
  assertOwnedAndEmpty(s, out.result.stdout);
});

test('R1c: the CodeRabbit review child gets the run Temp (defaultCrRunner)', () => {
  const s = scratch();
  const body = "const os = require('os'), fs = require('fs'), path = require('path'); const d = fs.mkdtempSync(path.join(os.tmpdir(), 'leak-')); fs.writeFileSync(path.join(d, 'f'), 'x'); process.stdout.write(os.tmpdir());";
  const out = drive(s, 'cr', { cwd: s.work, script: body });
  assert.equal(out.result.status, 0, out.result.stderr);
  assertOwnedAndEmpty(s, out.result.stdout);
});

test('R2: run-test-scripts leaves a test\'s temp folder nowhere in the base', () => {
  const s = scratch();
  mkdirSync(join(s.work, 'scripts', 'github'), { recursive: true });
  writeFileSync(join(s.work, 'scripts', 'github', 'leak.test.mjs'), `import { test } from 'node:test';\nimport { mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\ntest('leaks a folder', () => { mkdtempSync(join(tmpdir(), 'r2-leak-')); });\n`);
  writeFileSync(join(s.work, 'scripts', 'github', 'test-scripts.list'), 'scripts/github/leak.test.mjs\n');
  const r = run([RUN_TEST_SCRIPTS, '--root', s.work], { env: envOf(s) });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.deepEqual(readdirSync(s.base), [], 'the base holds nothing after the run');
  assert.deepEqual(readdirSync(s.rec), [], 'no owner record is left');
});

test('R6: run-test-scripts under a parent run reuses the parent root and removes nothing of it', async () => {
  const { openRunTemp } = await import('../lib/run-temp.mjs'); // imported here, so a missing module fails this test only
  const s = scratch();
  mkdirSync(join(s.work, 'scripts', 'github'), { recursive: true });
  writeFileSync(join(s.work, 'scripts', 'github', 'leak.test.mjs'), `import { test } from 'node:test';\nimport { mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\ntest('leaks a folder', () => { mkdtempSync(join(tmpdir(), 'r6-leak-')); });\n`);
  writeFileSync(join(s.work, 'scripts', 'github', 'test-scripts.list'), 'scripts/github/leak.test.mjs\n');
  const parent = openRunTemp({ label: 'parent', base: s.base, recordsDir: s.rec, env: {} });
  const r = run([RUN_TEST_SCRIPTS, '--root', s.work], { env: envOf(s, parent.env) });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(existsSync(parent.root), true, 'the nested run did not remove the parent root');
  const inside = readdirSync(parent.root);
  assert.deepEqual(inside.filter((n) => n.startsWith('ccv3-run-')), [], 'no second root inside the first');
  assert.equal(inside.filter((n) => n.startsWith('r6-leak-')).length, 1, 'the test made its folder in the parent root');
  assert.equal(readdirSync(s.rec).length, 1, 'one record: the parent');
  parent.close({ live: 0 });
  assert.deepEqual(readdirSync(s.base), []);
  assert.deepEqual(readdirSync(s.rec), []);
});

/** A repo with a check script, a remote `fork`, a PR branch cut from the first main, and main one commit ahead: the merged tree is checked. */
function behindRepo(s) {
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...a], { cwd, encoding: 'utf8' }).trim();
  const repo = join(s.work, 'repo');
  const remote = join(s.work, 'fork.git');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'leak.mjs'), LEAKER);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  git(repo, 'remote', 'add', 'fork', remote);
  git(repo, 'push', '-q', 'fork', 'main');
  git(repo, 'checkout', '-q', '-b', 'pr');
  writeFileSync(join(repo, 'pr.txt'), 'pr\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'pr');
  const head = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'push', '-q', 'fork', 'pr');
  git(repo, 'checkout', '-q', 'main');
  writeFileSync(join(repo, 'main.txt'), 'main\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'main moves');
  git(repo, 'push', '-q', 'fork', 'main');
  return { repo, head };
}

test('R3a: land-combined-check leaves a check\'s temp folder nowhere in the base', () => {
  const s = scratch();
  const { repo, head } = behindRepo(s);
  const r = run([LAND_CHECK, '--repo-path', repo, '--remote', 'fork', '--head', head, '--check-cmd', 'node leak.mjs', '--log', join(s.work, 'land.log')], { env: envOf(s) });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /PASS/);
  assert.deepEqual(readdirSync(s.base), [], 'the base holds nothing after the run');
  assert.deepEqual(readdirSync(s.rec), [], 'no owner record is left');
});

test('R3b: the opc junit and home folders are made under the run root and the check env names it', () => {
  const s = scratch();
  const root = join(s.dir, 'root');
  mkdirSync(root);
  const tree = join(s.dir, 'tree');
  mkdirSync(join(tree, 'opc', 'tests'), { recursive: true });
  writeFileSync(join(tree, 'opc', 'tests', 'test_x.py'), 'def test_x():\n    pass\n');
  const [check] = defaultChecks(['opc/tests/test_x.py'], tree, { python: 'PY', baselineAt: () => '{"failing":[]}', tempRoot: root });
  const report = check.argv.find((a) => a.startsWith('--junitxml=')).slice(11).replace(/\\/g, '/');
  assert.ok(report.startsWith(`${root.replace(/\\/g, '/')}/land-combined-junit-`), report);
  assert.ok(check.env.HOME.replace(/\\/g, '/').startsWith(`${root.replace(/\\/g, '/')}/land-combined-home-`), check.env.HOME);
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(check.env[key], root, key);
});

test('R3c: a check with an allowlist env still gets the run Temp', () => {
  const s = scratch();
  const want = join(s.dir, 'want');
  mkdirSync(want);
  const env = { TEMP: want, TMP: want, TMPDIR: want };
  const one = runOne({ argv: [process.execPath, '-e', 'process.stdout.write(require("os").tmpdir())'], cwd: s.work, cleanEnv: true }, 30, env);
  assert.equal(one.ok, true, one.tail);
  assert.ok(same(one.tail, want), `the check saw ${one.tail}, not ${want}`);
});

/** A driver for the signal and exit tests: it opens the run Temp, then ends the way the test asks. */
const END_DRIVER = `
import * as PRE from ${JSON.stringify(PRE_PR_URL)};
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const how = process.argv[2];
const opened = PRE.openPreprRunTemp?.({ label: 'driver' });
const state = () => {
  const dir = process.env.CCV3_TEMP_RUNS_DIR;
  const names = readdirSync(dir);
  return names.length ? JSON.parse(readFileSync(join(dir, names[0]), 'utf8')).state : null;
};
if (how === 'signal') {
  let released = 0; let exited = null;
  PRE.handleRunSignal(130, { stopChildren() {}, endRow() {}, release() { released += 1; }, killTrees() {}, exit(c) { exited = c; } });
  PRE.closePreprRunTemp?.();
  process.stdout.write(JSON.stringify({ root: opened?.root ?? null, released, exited, state: state() }));
} else {
  PRE.installRunLockHandlers();
  process.exit(3);
}
`;

test('R8a: a handled signal keeps the root, marks the record kept: signal and frees the lock as before', () => {
  const s = scratch();
  const driver = join(s.work, 'end-driver.mjs');
  writeFileSync(driver, END_DRIVER);
  const r = run([driver, 'signal'], { cwd: s.work, env: envOf(s) });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.released, 1, 'the lock is released');
  assert.equal(out.exited, 130);
  assert.equal(out.state, 'kept: signal');
  assert.equal(existsSync(out.root), true, 'the root stays, even after a later close');
});

test('R8b: an exit with the root open keeps the root and marks the record kept: exit', () => {
  const s = scratch();
  const driver = join(s.work, 'end-driver.mjs');
  writeFileSync(driver, END_DRIVER);
  const r = run([driver, 'exit'], { cwd: s.work, env: envOf(s) });
  assert.equal(r.status, 3, `${r.stdout}\n${r.stderr}`);
  const names = readdirSync(s.rec);
  assert.equal(names.length, 1, 'one record is left');
  assert.equal(JSON.parse(readFileSync(join(s.rec, names[0]), 'utf8')).state, 'kept: exit');
  assert.equal(readdirSync(s.base).length, 1, 'the root stays');
});

test('R10: the pf9 case (PFL9), run alone, leaves no prepr-pf9-* folder and no pf9-body file in its Temp', { skip: process.platform !== 'win32' && 'the pre-pr cases run in the Windows pre-pr gate; CI has no step for them' }, () => {
  const s = scratch();
  const r = run(['--test', '--test-name-pattern=^PFL9:', CASES], { cwd: REPO, env: envOf(s), timeout: 280_000 });
  assert.equal(r.status, 0, `${r.stdout.slice(-1500)}\n${r.stderr.slice(-500)}`);
  assert.match(r.stdout, /# pass 1\b/, 'PFL9 ran');
  const left = readdirSync(s.base).filter((n) => /^(prepr-pf9-|pf9-body-)/.test(n));
  assert.deepEqual(left, []);
});

test('R11a: a bash gate that makes a folder with mktemp -d leaves nothing in the base', { skip: (() => { try { return spawnSync(GIT_BASH, ['-c', 'true']).status === 0 ? false : 'bash is not available'; } catch { return 'bash is not available'; } })() }, () => {
  const s = scratch();
  const out = drive(s, 'async', { cmd: 'bash', args: ['-c', 'mktemp -d > /dev/null && echo "$TMPDIR"'], cwd: s.work, timeoutMs: 60_000 });
  assert.equal(out.result.status, 0, out.result.stderr);
  assert.match(out.result.stdout, /ccv3-run-/, `the bash gate's TMPDIR was the run root: ${out.result.stdout}`);
  assert.deepEqual(readdirSync(s.base), [], 'the base holds nothing after the run');
  assert.ok(out.root, 'a run root was opened');
});

test('R11b: a PowerShell gate that uses GetTempPath() leaves nothing in the base', { skip: process.platform !== 'win32' && 'the PowerShell gate rows run on Windows' }, () => {
  const s = scratch();
  const ps = 'New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("leak-" + [guid]::NewGuid())) | Out-Null; [IO.Path]::GetTempPath()';
  const out = drive(s, 'async', { cmd: 'pwsh', args: ['-NoProfile', '-NonInteractive', '-Command', ps], cwd: s.work, timeoutMs: 60_000 });
  assert.equal(out.result.status, 0, out.result.stderr);
  assert.match(out.result.stdout, /ccv3-run-/, `GetTempPath() was the run root: ${out.result.stdout}`);
  assert.deepEqual(readdirSync(s.base), [], 'the base holds nothing after the run');
  assert.ok(out.root, 'a run root was opened');
});

/** A driver that opens the run Temp and starts the engine shadow worker with a fake spawn, to read the env the worker would get. */
const SHADOW_DRIVER = `
import * as PRE from ${JSON.stringify(PRE_PR_URL)};
const opened = PRE.openPreprRunTemp?.({ label: 'driver' });
let seen = null;
const spawn = (cmd, args, o) => { seen = o.env; return { pid: 4242, on() {}, unref() {} }; };
PRE.spawnShadowWorker({ root: process.argv[2], head: 'a'.repeat(40), branch: 'feat/x', baseCommit: 'b'.repeat(40), recordsRoot: process.argv[3], spawn });
PRE.closePreprRunTemp?.();
process.stdout.write(JSON.stringify({ root: opened?.root ?? null, env: { TEMP: seen?.TEMP, TMP: seen?.TMP, TMPDIR: seen?.TMPDIR, marker: seen?.CCV3_RUN_TEMP_ROOT ?? null, real: seen?.CCV3_REAL_TEMP ?? null } }));
`;

test('R13: the engine shadow worker keeps the real Temp: no run root, no marker', () => {
  const s = scratch();
  const repo = join(s.work, 'primary');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const driver = join(s.work, 'shadow-driver.mjs');
  writeFileSync(driver, SHADOW_DRIVER);
  const r = run([driver, repo, join(s.work, 'records')], { cwd: s.work, env: envOf(s) });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.ok(out.root, 'a run root was open while the worker started');
  assert.equal(out.env.marker, null, 'no run marker');
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(out.env[key], s.base, `${key} is the real Temp of the process`);
});

test('R12: a records folder that cannot be written gives the gate no override: it runs as before, with one note', () => {
  const s = scratch();
  const notAFolder = join(s.work, 'rec-is-a-file');
  writeFileSync(notAFolder, 'x');
  const out = drive(s, 'async', leakSpec(s), { CCV3_TEMP_RUNS_DIR: join(notAFolder, 'inside') });
  assert.equal(out.result.status, 0, 'the verdict of the gate does not change');
  assert.ok(same(out.result.stdout, s.base), `the gate child kept the system Temp: ${out.result.stdout}`);
  assert.match(out.note, /^run Temp: no run folder/);
  assert.equal(out.root, null);
  assert.deepEqual(readdirSync(s.base).filter((n) => n.startsWith('ccv3-run-')), [], 'no half made root');
});

/** A scratch home, so the default state folder of a process under test is inside the scratch. */
function homeOf(s) {
  const home = join(s.dir, 'home');
  mkdirSync(home);
  return { home, stateRuns: join(home, '.claude', 'state', 'temp-runs'), env: { HOME: home, USERPROFILE: home } };
}
function runCliWithHome(s, h, { testContext }) {
  mkdirSync(join(s.work, 'scripts', 'github'), { recursive: true });
  writeFileSync(join(s.work, 'scripts', 'github', 'ok.test.mjs'), "import { test } from 'node:test';\ntest('ok', () => {});\n");
  writeFileSync(join(s.work, 'scripts', 'github', 'test-scripts.list'), 'scripts/github/ok.test.mjs\n');
  const env = envOf(s, h.env);
  delete env.CCV3_TEMP_RUNS_DIR;
  if (testContext) env.NODE_TEST_CONTEXT = 'child-v8';
  return run([RUN_TEST_SCRIPTS, '--root', s.work], { env });
}

test('R14a: a real run, with no seam, keeps its record in the state folder under the home and deletes it at the end', () => {
  const s = scratch();
  const h = homeOf(s);
  const r = runCliWithHome(s, h, { testContext: false });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(existsSync(h.stateRuns), true, 'the default records folder was used');
  assert.deepEqual(readdirSync(h.stateRuns), [], 'the record is gone with the folder');
  assert.deepEqual(readdirSync(s.base), []);
});

test('R14b: a process under node --test with no records seam makes no run folder and writes nothing under the home', () => {
  const s = scratch();
  const h = homeOf(s);
  const r = runCliWithHome(s, h, { testContext: true });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.equal(existsSync(join(h.home, '.claude')), false, 'nothing under the home');
  assert.match(r.stderr, /run Temp: off under node --test/, 'the run says so on stderr');
});

test('R13b: a worker started inside a nested run goes back to the real Temp, or drops TEMP when it is not known, and loses the marker', () => {
  const s = scratch();
  const repo = join(s.work, 'primary');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  const driver = join(s.work, 'shadow-driver.mjs');
  writeFileSync(driver, SHADOW_DRIVER);
  const nested = join(s.dir, 'nested-root');
  mkdirSync(nested);
  const inRoot = { TEMP: nested, TMP: nested, TMPDIR: nested, CCV3_RUN_TEMP_ROOT: nested };
  const withReal = run([driver, repo, join(s.work, 'records')], { cwd: s.work, env: envOf(s, { ...inRoot, CCV3_REAL_TEMP: s.base }) });
  assert.equal(withReal.status, 0, `${withReal.stdout}\n${withReal.stderr}`);
  const a = JSON.parse(withReal.stdout);
  assert.equal(a.env.marker, null, 'no marker');
  assert.equal(a.env.real, null, 'no real-Temp variable');
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(a.env[key], s.base, `${key} is the real Temp again`);
  const noReal = run([driver, repo, join(s.work, 'records2')], { cwd: s.work, env: envOf(s, inRoot) });
  assert.equal(noReal.status, 0, `${noReal.stdout}\n${noReal.stderr}`);
  const b = JSON.parse(noReal.stdout);
  assert.equal(b.env.marker, null);
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(b.env[key], undefined, `${key} is dropped, so the OS default applies`);
});

/** A repo with no review-router.config.json: the run throws inside pre-pr's run, after the run Temp is open (the X1 case of pre-pr.cases.mjs). */
function plainRepo(s) {
  const dir = join(s.work, 'plain');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...a], { cwd: dir, encoding: 'utf8' });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), 'root\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat/x');
  writeFileSync(join(dir, 'docs', 'a.md'), 'hello\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'work');
  const body = join(s.work, 'body.md');
  writeFileSync(body, 'Proof type: docs\n');
  return { cwd: dir, body };
}

const rootsIn = (base) => readdirSync(base).filter((n) => n.startsWith('ccv3-run-'));
const onlyRecord = (s) => JSON.parse(readFileSync(join(s.rec, readdirSync(s.rec)[0]), 'utf8'));

test('R15: a throw in main() after the root is open keeps the root and records kept: error', () => {
  const s = scratch();
  const { cwd, body } = plainRepo(s);
  const samples = JSON.stringify({ free: [8, 8, 8], load: [10, 10, 10] });
  const r = run([PRE_PR, '--body', body, '--skip-cr'], { cwd, env: envOf(s, { RUN_LOCK_TEST_SAMPLES: samples, PRE_PR_NET_CHECK: 'off' }) });
  assert.equal(r.status, 3, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /stopped by an error/);
  assert.equal(readdirSync(s.rec).length, 1, 'one record is left');
  assert.equal(onlyRecord(s).state, 'kept: error');
  assert.equal(rootsIn(s.base).length, 1, 'the root stays');
});

test('R16: a gate that timed out keeps the root (its grandchild may still write): kept: timeout', () => {
  const s = scratch();
  const sleeper = join(s.work, 'sleeper.mjs');
  writeFileSync(sleeper, "import { mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport { join } from 'node:path';\nmkdtempSync(join(tmpdir(), 'slow-'));\nsetInterval(() => {}, 1000);\n");
  const out = drive(s, 'async', { cmd: 'node', args: [sleeper], cwd: s.work, timeoutMs: 1500 });
  assert.equal(out.result.timedOut, true);
  assert.equal(out.closed, 'kept: timeout');
  assert.equal(rootsIn(s.base).length, 1, 'the root stays');
  assert.equal(onlyRecord(s).state, 'kept: timeout');
});

test('R17: a review child that has not exited keeps the root after its time-out (kept: timeout; the timeout is recorded before the stop)', () => {
  const s = scratch();
  const out = drive(s, 'linger', { cwd: s.work });
  assert.equal(out.result.timedOut, true, 'the review timed out');
  assert.equal(out.closed, 'kept: timeout');
  assert.equal(rootsIn(s.base).length, 1, 'the root stays');
});

test('R24: a review child that a signal ended keeps the root (its grandchild may still write): kept: timeout', () => {
  const s = scratch();
  const out = drive(s, 'signalled', { cwd: s.work });
  assert.equal(out.result.status, null);
  assert.equal(out.closed, 'kept: timeout');
  assert.equal(rootsIn(s.base).length, 1, 'the root stays');
  assert.equal(onlyRecord(s).state, 'kept: timeout');
});

/**
 * A child that starts a detached grandchild and never ends. The grandchild writes into its own Temp every 100 ms. When the release file is there it makes 3 more writes and reports.
 * It lives until the test releases it, and not for a fixed time.
 */
const SLEEPY_CHILD = [
  "const { spawn } = require('node:child_process');",
  "const { writeFileSync } = require('node:fs');",
  'const [gc, out, pidFile, release] = process.argv.slice(2);',
  "const c = spawn(process.execPath, [gc, out, release], { detached: true, stdio: 'ignore', windowsHide: true, cwd: require('node:path').dirname(out) });",
  'writeFileSync(pidFile, String(c.pid));',
  'c.unref();',
  'setInterval(() => {}, 1000);',
].join('\n');
const WRITING_GRANDCHILD = [
  "const { existsSync, renameSync, writeFileSync } = require('node:fs');",
  "const { join } = require('node:path');",
  "const os = require('node:os');",
  'const [out, release] = process.argv.slice(2);',
  'const seen = { tmp: os.tmpdir(), before: 0, after: 0, fail: 0, first: "" };',
  'const t = setInterval(() => {',
  '  const late = existsSync(release);',
  '  try { writeFileSync(join(seen.tmp, `gc-${seen.before + seen.after + seen.fail}.txt`), "x"); seen[late ? "after" : "before"] += 1; } catch (e) { seen.fail += 1; seen.first ||= e.code; }',
  '  if (!late || seen.after + seen.fail < 3) return;',
  '  clearInterval(t);',
  '  writeFileSync(`${out}.tmp`, JSON.stringify(seen));',
  '  renameSync(`${out}.tmp`, out); // the test never reads half a report',
  '  process.exit(0);',
  '}, 100);',
  'setTimeout(() => process.exit(2), 120000);',
].join('\n');

test('R18: land-combined-check keeps the root after a timed out check, and the grandchild that outlives it still writes there', async () => {
  const s = scratch();
  const { repo, head } = behindRepo(s);
  const at = (name) => join(s.work, name).replace(/\\/g, '/');
  const [child, gc, out, pidFile, release] = [at('child.cjs'), at('gc.cjs'), at('gc-result.json'), at('gc.pid'), at('release')];
  writeFileSync(child, SLEEPY_CHILD);
  writeFileSync(gc, WRITING_GRANDCHILD);
  try {
    // The child never ends, so each limit times out. This one leaves time to start two programs on a busy PC.
    const r = run([LAND_CHECK, '--repo-path', repo, '--remote', 'fork', '--head', head, '--timeout-sec', '15', '--check-cmd', `node "${child}" "${gc}" "${out}" "${pidFile}" "${release}"`, '--log', join(s.work, 'land.log')], { env: envOf(s) });
    assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /timed out/);
    assert.equal(rootsIn(s.base).length, 1, 'the root stays');
    assert.equal(onlyRecord(s).state, 'kept: timeout');
    assert.ok(existsSync(pidFile), 'the child started its grandchild before the limit');
    writeFileSync(release, '');
    for (let i = 0; i < 300 && !existsSync(out); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(existsSync(out), 'the grandchild lives after the check and reports');
    const seen = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual([seen.after, seen.fail], [3, 0], `the grandchild's writes into its Temp all worked after the check ended: ${JSON.stringify(seen)}`);
    assert.ok(basename(seen.tmp).startsWith('ccv3-run-'), 'its Temp was the run root');
  } finally {
    try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* it ended on its own */ }
  }
});

test('R19: run-test-scripts keeps the root after a runner that died by a signal', { skip: process.platform === 'win32' && 'Windows reports no signal for a killed process (RT12 covers the logic)' }, () => {
  const s = scratch();
  mkdirSync(join(s.work, 'scripts', 'github'), { recursive: true });
  writeFileSync(join(s.work, 'scripts', 'github', 'kill.test.mjs'), "import { test } from 'node:test';\ntest('kills its runner', () => { process.kill(process.ppid, 'SIGKILL'); });\n");
  writeFileSync(join(s.work, 'scripts', 'github', 'test-scripts.list'), 'scripts/github/kill.test.mjs\n');
  const r = run([RUN_TEST_SCRIPTS, '--root', s.work], { env: envOf(s) });
  assert.notEqual(r.status, 0);
  assert.equal(rootsIn(s.base).length, 1, 'the root stays');
  assert.equal(onlyRecord(s).state, 'kept: signal');
});

// ---------- counsel fix round (TIGER 1, 2, 3) ----------

/** The direct review child: makes a sentinel in its Temp, starts a detached writer, then waits to be stopped. */
const CR_DIRECT_CHILD = [
  "const { spawn } = require('node:child_process');",
  "const fs = require('node:fs'), os = require('node:os'), path = require('node:path');",
  'const [gc, out, ack, release] = process.argv.slice(2);',
  "fs.writeFileSync(path.join(os.tmpdir(), 'sentinel.txt'), 'before-timeout');",
  "spawn(process.execPath, [gc, out, ack, release], { detached: true, stdio: 'ignore', windowsHide: true }).unref();",
  'setInterval(() => {}, 1000);',
].join('\n');
/** A review child that ends on its own, as a normal review does. */
const CR_NORMAL_CHILD = [
  "const fs = require('node:fs'), os = require('node:os'), path = require('node:path');",
  "fs.writeFileSync(path.join(os.tmpdir(), 'sentinel.txt'), 'normal');",
].join('\n');
/** The surviving writer: acknowledges its first write (outside the run root), waits for the release file, then makes three writes into its own Temp. */
const CR_WRITER = [
  "const fs = require('node:fs'), os = require('node:os'), path = require('node:path');",
  'const [out, ack, release] = process.argv.slice(2);',
  "fs.writeFileSync(ack, 'first write, outside the root');",
  'const t = setInterval(() => {',
  '  if (!fs.existsSync(release)) return;',
  '  clearInterval(t);',
  "  let ok = 0, fail = 0, first = '';",
  "  for (let i = 0; i < 3; i += 1) { try { fs.writeFileSync(path.join(os.tmpdir(), `after-close-${i}.txt`), 'x'); ok += 1; } catch (e) { fail += 1; first ||= e.code; } }",
  '  fs.writeFileSync(out, JSON.stringify({ tmp: os.tmpdir(), ok, fail, first }));',
  '  process.exit(0);',
  '}, 50);',
  'setTimeout(() => process.exit(2), 30000);',
].join('\n');

/** The TIGER 1 driver: the real review runner with a killer seam that stops only the direct child, then the real close, then the writer is released. */
const TIGER1_DRIVER = `
import * as PRE from ${JSON.stringify(PRE_PR_URL)};
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [work, mode] = process.argv.slice(2);
const events = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (test, ms) => { for (let i = 0; i < ms / 50 && !test(); i += 1) await sleep(50); return test(); };
const opened = PRE.openPreprRunTemp({ label: 'tiger1' });
const [ack, release, result] = ['ack.txt', 'release.txt', 'gc-result.json'].map((n) => join(work, n));
let childExited = false;
const spawnFn = (cmd, args, o) => { const c = spawn(cmd, args, o); c.on('exit', () => { childExited = true; events.push('direct-child-exited'); }); return c; };
const script = mode === 'writer' ? 'direct.cjs' : 'normal.cjs';
const r = await PRE.defaultCrRunner({ cwd: work, args: ['review'], timeoutMs: mode === 'writer' ? 2500 : 20000 }, { command: process.execPath, prefixArgs: [join(work, script), join(work, 'gc.cjs'), result, ack, release], spawnFn, killer() {}, killGraceMs: 200, tickMs: 100000 });
events.push('runner-timedOut=' + r.timedOut);
events.push('writer-first-write-acknowledged=' + existsSync(ack));
await waitFor(() => childExited, 5000);
events.push('closing');
const closed = PRE.closePreprRunTemp?.() ?? null;
events.push('closed=' + closed);
let writer = null;
if (mode === 'writer') {
  writeFileSync(release, '1');
  events.push('writer-released-after-close');
  await waitFor(() => existsSync(result), 15000);
  writer = existsSync(result) ? JSON.parse(readFileSync(result, 'utf8')) : null;
}
const recDir = process.env.CCV3_TEMP_RUNS_DIR;
const records = readdirSync(recDir).map((n) => JSON.parse(readFileSync(join(recDir, n), 'utf8')));
process.stdout.write(JSON.stringify({ events, closed, root: opened?.root ?? null, rootExists: opened?.root ? existsSync(opened.root) : false, sentinel: opened?.root ? existsSync(join(opened.root, 'sentinel.txt')) : false, writer, records: records.map((x) => ({ state: x.state, root: x.root })) }));
`;

function tiger1(s, mode) {
  writeFileSync(join(s.work, 'direct.cjs'), CR_DIRECT_CHILD);
  writeFileSync(join(s.work, 'normal.cjs'), CR_NORMAL_CHILD);
  writeFileSync(join(s.work, 'gc.cjs'), CR_WRITER);
  const driver = join(s.work, 'tiger1-driver.mjs');
  writeFileSync(driver, TIGER1_DRIVER);
  const r = run([driver, s.work, mode], { cwd: s.work, env: envOf(s), timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

test('R20: a review-child timeout keeps the root after the direct child has exited: a surviving writer still writes into it (TIGER 1)', (t) => {
  const s = scratch();
  const out = tiger1(s, 'writer');
  t.diagnostic(`TIGER1 writer events: ${out.events.join(' | ')}`);
  t.diagnostic(`TIGER1 writer writes after close: ${JSON.stringify(out.writer)}; closed=${out.closed}; root kept=${out.rootExists}; sentinel kept=${out.sentinel}; records=${JSON.stringify(out.records.map((x) => x.state))}`);
  assert.ok(out.events.includes('runner-timedOut=true'), 'the runner reports a timeout');
  assert.ok(out.events.includes('writer-first-write-acknowledged=true'), 'the writer wrote once outside the root before the timeout');
  assert.ok(out.events.indexOf('direct-child-exited') >= 0 && out.events.indexOf('direct-child-exited') < out.events.indexOf('closing'), 'the direct child had exited before close');
  assert.ok(out.events.indexOf('closed=kept: timeout') > out.events.indexOf('closing'), `close said ${out.closed}`);
  assert.deepEqual({ ok: out.writer?.ok, fail: out.writer?.fail }, { ok: 3, fail: 0 }, `the writer's three writes after close all worked: ${JSON.stringify(out.writer)}`);
  assert.ok(basename(out.writer.tmp).startsWith('ccv3-run-'), 'its Temp was the original root');
  assert.equal(rootsIn(s.base).length, 1, 'one retained root');
  assert.equal(out.sentinel, true, 'the pre-timeout sentinel is still there');
  assert.equal(out.records.length, 1, 'one record');
  assert.equal(out.records[0].state, 'kept: timeout');
  assert.equal(basename(out.records[0].root), rootsIn(s.base)[0], 'the record names the retained root');
});

test('R20b: the control: a review child that ends normally leaves no root and no record', (t) => {
  const s = scratch();
  const out = tiger1(s, 'normal');
  t.diagnostic(`TIGER1 control events: ${out.events.join(' | ')}; closed=${out.closed}; roots=${rootsIn(s.base).length}; records=${out.records.length}`);
  assert.ok(out.events.includes('runner-timedOut=false'));
  assert.equal(out.closed, 'removed');
  assert.deepEqual(rootsIn(s.base), []);
  assert.deepEqual(readdirSync(s.rec), []);
});

test('R21: a check child that ended by a signal (null status, no timeout, no error) keeps the root; the verdict is unchanged (TIGER 2)', () => {
  const signalled = () => ({ status: null, signal: 'SIGTERM', stdout: '', stderr: '' });
  const one = runOne({ argv: [process.execPath, '-e', '0'], cwd: REPO }, 30, {}, signalled);
  assert.equal(one.ok, false, 'the check still fails');
  assert.equal(one.doubt, true, 'a descendant may still write to the root');
  assert.equal(runOne({ argv: [process.execPath, '-e', '0'], cwd: REPO }, 30, {}, () => ({ status: 1, stdout: '', stderr: '' })).doubt, false, 'a plain failure is no doubt');
  assert.equal(runOne({ argv: [process.execPath, '-e', '0'], cwd: REPO }, 30, {}, () => ({ status: 0, stdout: '', stderr: '' })).doubt, false);
  const s = scratch();
  const { repo, head } = behindRepo(s);
  const check = (spawn) => runCombinedCheck({ repoPath: repo, remote: 'fork', head, log: join(s.work, 'l.log'), checks: [{ name: 'sig', argv: [process.execPath, '-e', '0'], cwd: s.work }] }, { spawn });
  const refused = check(signalled);
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 1, 'the verdict is a refusal, as before');
  assert.equal(refused.tempDoubt, true);
  const plain = check(() => ({ status: 1, stdout: '', stderr: '' }));
  assert.equal(plain.code, 1);
  assert.equal(plain.tempDoubt, undefined);
});

test('R22: with a run root, the pytest home and junit folders stay for the run owner; without one, the check cleans them (TIGER 3)', () => {
  const s = scratch();
  const tree = join(s.dir, 'tree');
  mkdirSync(join(tree, 'opc', 'tests'), { recursive: true });
  writeFileSync(join(tree, 'opc', 'tests', 'test_x.py'), 'def test_x():\n    pass\n');
  const timedOut = () => ({ status: null, error: { code: 'ETIMEDOUT' }, signal: 'SIGKILL', stdout: '', stderr: '' });
  const root = join(s.dir, 'root');
  mkdirSync(root);
  const [owned] = defaultChecks(['opc/tests/test_x.py'], tree, { python: 'PY', baselineAt: () => '{"failing":[]}', tempRoot: root });
  const ownedReport = owned.argv.find((a) => a.startsWith('--junitxml=')).slice(11);
  runOne(owned, 30, {}, timedOut);
  assert.equal(existsSync(owned.env.HOME), true, 'the home folder survives the check');
  assert.equal(existsSync(dirname(ownedReport)), true, 'the junit folder survives the check');
  const [plain] = defaultChecks(['opc/tests/test_x.py'], tree, { python: 'PY', baselineAt: () => '{"failing":[]}' });
  runOne(plain, 30, {}, timedOut);
  assert.equal(existsSync(plain.env.HOME), false, 'with no run root the check removes its home folder, as before');
});

test('R23: runOne ignores a spawn seam outside node --test (aegis P2 5)', () => {
  const s = scratch();
  const driver = join(s.work, 'seam.mjs');
  writeFileSync(driver, [
    `import { runOne } from ${JSON.stringify(pathToFileURL(LAND_CHECK).href)};`,
    'let faked = false;',
    "const one = runOne({ argv: [process.execPath, '-e', '0'], cwd: process.cwd() }, 30, {}, () => { faked = true; return { status: 1, stdout: '', stderr: '' }; });",
    'process.stdout.write(JSON.stringify({ faked, ok: one.ok }));',
  ].join('\n'));
  const r = run([driver], { cwd: s.work, env: envOf(s) });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { faked: false, ok: true });
});

// End-to-end tests for .claude/scripts/scheduled/scheduled-escape-miner.ps1 (card escape-miner-weekly, step 3).
// Each test runs the real wrapper the way Task Scheduler runs a .ps1 (powershell.exe -NoProfile -ExecutionPolicy Bypass -File) against
// a fake repo. The fake repo holds two STUB scripts: a fix-chains stub and an escape-causes stub. They record their argv, pid and
// environment keys, and exit with a chosen code. No test calls the real fix-chains.mjs, so no test calls gh or the network. The real
// gh run is the one saved run after the task is registered. RED step: the wrapper does not exist yet, so each test fails on
// "wrapper not written". No test touches the real ~/.claude, the real escapes.jsonl or the primary checkout, and no test registers a task.
//
// Linux CI pattern, copied from scheduled-open-prs.test.mjs: every test that starts powershell.exe carries { skip: !onWindows }
// (the `win` option below). A test that only reads JSON files (the tasks.json entry, the package.json list) runs on every platform.
// ccv3-checks.yml does not run test:scripts today; the skip keeps the file safe if a Linux job ever does.
//
// The wrapper contract these tests pin (the writer builds to it):
//   env: CCV3_ESCAPE_MINER_REPO_ROOT, _LOG (the dated log file), _TIMEOUT_SEC (fix-chains, default 1500; the report has 120), _NODE, _MUTEX,
//        _FIX_CHAINS and _CAUSES (script paths, default <repo>\scripts\eval\review-eval\fix-chains.mjs and escape-causes.mjs),
//        _STATE_DIR (when set, passed to both as --state-dir <dir>; when unset, no --state-dir).
//   run 1: node <fix-chains> --since <Get-Date minus 14 days> --until <Get-Date> --write   (never --baseline)
//   run 2: node <escape-causes> --since <Get-Date minus 28 days>                          (the escapes per 4 weeks, by cause class)
//   both dates come from the clock inside the wrapper (ISO 8601 with offset). The log has one line "window: ..." naming them.
//   exit: 0 ok; 10 fix-chains failed (or printed "git failures: N", N > 0), the old ledger is kept and the report does not run on a
//         failed write; 1 the report failed, node would not start, or any other error; 3 a script is missing (nothing runs);
//         124 time limit. A second copy exits 0 on the mutex Local\CCv3-Escape-Miner.
//
// How the wrapper can fail, one test each below (the source change that breaks each test is named in its comment):
//   E1 window from a typed date or the wrong window, --baseline added      E2 state dir not passed or passed by default
//   E3 window not logged                                                    E4 failed write: exit code lost, ledger touched, report runs
//   E5 partial git failures read as success                                 E6 report failure hidden
//   E7 overlap                                                              E8 hung child not killed, no 124
//   E9 missing script runs something                                        E10 API key to a child
//   E11 default log folder, prune                                           E12 temp files in %TEMP% or left behind
//   E13 node start failure hidden                                           E14 registration (real tasks.json)
//   E15 the exact tasks.json entry                                          E16 test file not in the test:scripts list
//   E17 the scripts run in the wrong folder (fix-chains reads git from process.cwd())
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const WRAPPER = join(ROOT, '.claude', 'scripts', 'scheduled', 'scheduled-escape-miner.ps1');
const TREE_HELPER = join(ROOT, 'scripts', 'lib', 'Stop-ProcessTree.ps1');
const REGISTRAR = join(ROOT, '.claude', 'scripts', 'scheduled', 'register-ccv3-tasks.ps1');
const TASKS = join(ROOT, 'scripts', 'scheduled', 'tasks.json');
const PACKAGE = join(ROOT, 'package.json');
const onWindows = process.platform === 'win32';
const win = { skip: !onWindows };
const DAY = 86_400_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A stub records its call, appends its name to the order file, prints one line and exits with a chosen code.
// FAKE_FC_PARTIAL: a path where the stub leaves a partial row set before it fails (the real writer renames a temp file at the end).
const stub = (name) => `
import { writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
const list = (d) => { try { return readdirSync(d); } catch { return []; } };
const P = '${name}';
const K = P === 'fix-chains' ? 'FC' : 'CA';
appendFileSync(process.env.FAKE_ORDER_FILE, P + '\\n');
let grandchild = null;
if (process.env['FAKE_' + K + '_GRANDCHILD']) grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }).pid;
writeFileSync(process.env['FAKE_' + K + '_CALL'], JSON.stringify({
  argv: process.argv.slice(2), cwd: process.cwd(), pid: process.pid, grandchild, envKeys: Object.keys(process.env), script: process.argv[1],
  tempTmp: list(process.env.TEMP).filter((f) => /^tmp.*\\.tmp$/i.test(f)), logDirFiles: list(process.env.FAKE_LOG_DIR),
}));
if (K === 'FC' && process.env.FAKE_FC_PARTIAL) writeFileSync(process.env.FAKE_FC_PARTIAL, 'partial row\\n');
console.log(process.env['FAKE_' + K + '_OUT'] ?? (K === 'FC' ? 'rows written: 3 added, 0 skipped\\ngit failures: 0' : 'escape rows: 3 (primary 1)'));
console.error('fake ' + P + ' stderr line');
if (process.env['FAKE_' + K + '_HANG']) setInterval(() => {}, 1000);
else process.exit(Number(process.env['FAKE_' + K + '_EXIT'] ?? 0));
`;

function fixture({ withFc = true, withCa = true, withTree = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ccv3-escape-miner-wrapper-'));
  const repo = join(root, 'repo');
  const evalDir = join(repo, 'scripts', 'eval', 'review-eval');
  mkdirSync(evalDir, { recursive: true });
  if (withFc) writeFileSync(join(evalDir, 'fix-chains.mjs'), stub('fix-chains'));
  if (withCa) writeFileSync(join(evalDir, 'escape-causes.mjs'), stub('escape-causes'));
  if (withTree) { mkdirSync(join(repo, 'scripts', 'lib'), { recursive: true }); copyFileSync(TREE_HELPER, join(repo, 'scripts', 'lib', 'Stop-ProcessTree.ps1')); }
  const tempDir = join(root, 'temp');
  mkdirSync(tempDir, { recursive: true });
  const stateDir = join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  const logDir = join(root, 'logs');
  // A unique mutex name per fixture: a live Local\CCv3-Escape-Miner run must not make a test exit 0 with no child.
  const mutex = `Local\\CCv3-Escape-Miner-test-${basename(root)}`;
  return {
    root, repo, tempDir, stateDir, logDir, mutex, log: join(logDir, '2026-12-06.log'), order: join(root, 'order.txt'),
    fc: join(root, 'fc-call.json'), ca: join(root, 'ca-call.json'), partial: join(stateDir, 'escapes.jsonl.partial'), ledger: join(stateDir, 'escapes.jsonl'),
  };
}

function envFor(fx, extraEnv = {}) {
  // Inherited CCV3_ESCAPE_MINER_* values are dropped first: one in the caller's shell must not send a test to a real script or the live ledger.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CCV3_ESCAPE_MINER_/i.test(k)));
  const env = {
    ...inherited, CCV3_ESCAPE_MINER_REPO_ROOT: fx.repo, CCV3_ESCAPE_MINER_LOG: fx.log, CCV3_ESCAPE_MINER_MUTEX: fx.mutex,
    FAKE_ORDER_FILE: fx.order, FAKE_FC_CALL: fx.fc, FAKE_CA_CALL: fx.ca, FAKE_LOG_DIR: fx.logDir, TEMP: fx.tempDir, TMP: fx.tempDir, ...extraEnv,
  };
  for (const k of Object.keys(extraEnv)) if (extraEnv[k] === undefined) delete env[k];
  return env;
}
const PS_ARGS = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WRAPPER];
const guard = () => assert.ok(existsSync(WRAPPER), `wrapper not written yet: ${WRAPPER}`);

function run(fx, extraEnv = {}, cwd = undefined) {
  guard();
  const started = Date.now();
  const r = spawnSync('powershell.exe', PS_ARGS, { env: envFor(fx, extraEnv), cwd, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  return { status: r.status, ms: Date.now() - started, log: existsSync(fx.log) ? readFileSync(fx.log, 'utf8') : '', out: r.stdout ?? '', err: r.stderr ?? '' };
}
const called = (file) => JSON.parse(readFileSync(file, 'utf8'));
const order = (fx) => (existsSync(fx.order) ? readFileSync(fx.order, 'utf8').split(/\r?\n/).filter(Boolean) : []);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(fn, ms = 40000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(200); } return false; }
const killQuietly = (pid) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } };
const flag = (argv, name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

test('E1 fix-chains runs first with --since (now minus 14 days) --until (now) --write and never --baseline; the report follows with --since (now minus 28 days)', win, () => {
  // Breaks when a date is typed into the wrapper (the window then drifts), the window length changes, --baseline is added
  // (a baseline write needs --window-to-sha), --write is dropped (the ledger would not grow), or the report runs first.
  const fx = fixture();
  const before = Date.now();
  const r = run(fx);
  const after = Date.now();
  assert.equal(r.status, 0, r.log + r.err);
  assert.deepEqual(order(fx), ['fix-chains', 'escape-causes']);
  const a = called(fx.fc).argv;
  const c = called(fx.ca).argv;
  assert.ok(a.includes('--write'), a.join(' '));
  assert.ok(!a.includes('--baseline'), a.join(' '));
  assert.match(flag(a, '--since'), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  const slack = 120_000;
  const since = Date.parse(flag(a, '--since'));
  const until = Date.parse(flag(a, '--until'));
  assert.ok(Math.abs(since - (before - 14 * DAY)) < 10 * 60_000 + slack, `fix-chains --since ${flag(a, '--since')}`);
  assert.ok(until >= before - slack && until <= after + slack + 60_000, `fix-chains --until ${flag(a, '--until')}`);
  const reportSince = Date.parse(flag(c, '--since'));
  assert.ok(Math.abs(reportSince - (before - 28 * DAY)) < 10 * 60_000 + slack, `escape-causes --since ${flag(c, '--since')}`);
  assert.ok(!c.includes('--write'), 'the report only reads');
});

test('E2 CCV3_ESCAPE_MINER_STATE_DIR reaches both scripts as --state-dir; with it unset neither gets --state-dir', win, () => {
  // Breaks when the override is ignored (a test or a second machine would write the live ledger) or a default state dir is passed.
  const fx = fixture();
  const r1 = run(fx, { CCV3_ESCAPE_MINER_STATE_DIR: fx.stateDir });
  assert.equal(r1.status, 0, r1.log + r1.err);
  assert.equal(flag(called(fx.fc).argv, '--state-dir'), fx.stateDir);
  assert.equal(flag(called(fx.ca).argv, '--state-dir'), fx.stateDir);
  const fx2 = fixture();
  const r2 = run(fx2);
  assert.equal(r2.status, 0, r2.log + r2.err);
  assert.ok(!called(fx2.fc).argv.includes('--state-dir'));
  assert.ok(!called(fx2.ca).argv.includes('--state-dir'));
});

test('E3 the log names the window that ran, and carries the stdout and stderr of both scripts', win, () => {
  // Breaks when the window line is missing or shows no dates (a run cannot then be read back), or the child output is not copied into the log.
  const fx = fixture();
  const r = run(fx);
  assert.equal(r.status, 0, r.log + r.err);
  const a = called(fx.fc).argv;
  assert.match(r.log, /window: fix-chains since \S+ until \S+; report since \S+/);
  const line = r.log.split(/\r?\n/).find((l) => l.includes('window:'));
  assert.ok(line.includes(flag(a, '--since')) && line.includes(flag(a, '--until')) && line.includes(flag(called(fx.ca).argv, '--since')), line);
  for (const t of ['rows written: 3 added', 'fake fix-chains stderr line', 'escape rows: 3', 'fake escape-causes stderr line']) assert.match(r.log, new RegExp(t));
});

test('E4 a failed write exits 10, leaves the old ledger as it was, and does not run the report', win, () => {
  // Breaks when the exit code is lost, the wrapper moves a partial row set over escapes.jsonl, or the report runs on a failed write.
  const fx = fixture();
  writeFileSync(fx.ledger, 'old row\n');
  const r = run(fx, { CCV3_ESCAPE_MINER_STATE_DIR: fx.stateDir, FAKE_FC_EXIT: '2', FAKE_FC_PARTIAL: fx.partial });
  assert.equal(r.status, 10, r.log + r.err);
  assert.equal(readFileSync(fx.ledger, 'utf8'), 'old row\n');
  assert.ok(existsSync(fx.partial), 'the stub left its partial rows beside the ledger');
  assert.deepEqual(order(fx), ['fix-chains']);
  assert.match(r.log, /fix-chains finished, exit 2/);
});

test('E5 fix-chains that exits 0 but prints "git failures: N" with N above 0 exits 10; "git failures: 0" exits 0', win, () => {
  // Breaks when partial git failures read as a clean run (the ledger would miss rows and the doctor would stay green).
  const fx = fixture();
  const bad = run(fx, { FAKE_FC_OUT: 'rows written: 3 added, 0 skipped\ngit failures: 2' });
  assert.equal(bad.status, 10, bad.log + bad.err);
  assert.match(bad.log, /git failures: 2/);
  const fx2 = fixture();
  const ok = run(fx2, { FAKE_FC_OUT: 'rows written: 3 added, 0 skipped\ngit failures: 0' });
  assert.equal(ok.status, 0, ok.log + ok.err);
});

test('E6 a failed report exits 1 with its exit code in the log', win, () => {
  // Breaks when a report failure is hidden behind exit 0 (the weekly read would be empty with no sign).
  const fx = fixture();
  const r = run(fx, { FAKE_CA_EXIT: '2' });
  assert.equal(r.status, 1, r.log + r.err);
  assert.match(r.log, /escape-causes finished, exit 2/);
  assert.deepEqual(order(fx), ['fix-chains', 'escape-causes']);
});

test('E7 a copy whose mutex is held elsewhere exits 0 at once, logs "already running", and starts no child', win, async () => {
  // Breaks when the mutex is missing or ignores CCV3_ESCAPE_MINER_MUTEX (two runs would write the ledger at once), or the second copy still starts a child.
  guard();
  const fx = fixture();
  const holdScript = '$m = New-Object System.Threading.Mutex($false, $env:HOLD_NAME); $null = $m.WaitOne(0); "held"; Start-Sleep -Seconds 60';
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', holdScript], { env: { ...process.env, HOLD_NAME: fx.mutex }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise((res) => holder.stdout.once('data', res));
    const blocked = run(fx);
    assert.equal(blocked.status, 0, blocked.log + blocked.err);
    assert.match(blocked.log, /already running, exiting/);
    assert.deepEqual(order(fx), []);
    const free = run(fx, { CCV3_ESCAPE_MINER_MUTEX: `${fx.mutex}-other` });
    assert.equal(free.status, 0, free.log + free.err);
    assert.deepEqual(order(fx), ['fix-chains', 'escape-causes']);
  } finally { killQuietly(holder.pid); }
});

test('E8 a hung fix-chains with a hung grandchild is killed at CCV3_ESCAPE_MINER_TIMEOUT_SEC: exit 124, TIMEOUT logged, both pids gone, no report', win, async () => {
  // Breaks when only the node pid is killed (a gh child lives on), the limit is not enforced, the code is not 124, or the report still runs.
  guard();
  const fx = fixture();
  let info = null;
  try {
    const r = run(fx, { FAKE_FC_HANG: '1', FAKE_FC_GRANDCHILD: '1', CCV3_ESCAPE_MINER_TIMEOUT_SEC: '3' });
    info = existsSync(fx.fc) ? called(fx.fc) : null;
    assert.equal(r.status, 124, r.log + r.err);
    assert.match(r.log, /TIMEOUT/);
    assert.ok(r.ms < 60000, `wrapper waited ${r.ms} ms`);
    assert.ok(info?.pid && info?.grandchild, 'the stub must have started a child and a grandchild');
    assert.ok(await waitFor(() => !alive(info.pid) && !alive(info.grandchild), 8000), `child alive ${alive(info.pid)}, grandchild alive ${alive(info.grandchild)}`);
    assert.deepEqual(order(fx), ['fix-chains']);
  } finally { if (info) { killQuietly(info.pid); killQuietly(info.grandchild); } }
});

test('E9 a missing script exits 3 with an ERROR line and runs nothing, even when the other script exists', win, () => {
  // Breaks when the wrapper checks only one script (fix-chains would then write rows that the missing report never reads), or a missing script is a silent 0.
  for (const missing of ['withFc', 'withCa']) {
    const fx = fixture({ [missing]: false });
    const r = run(fx);
    assert.equal(r.status, 3, `${missing}: ${r.log}${r.err}`);
    assert.match(r.log, /ERROR: .*(fix-chains|escape-causes)\.mjs not found at /);
    assert.deepEqual(order(fx), [], `${missing}: nothing may run`);
  }
});

test('E10 ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN never reach either script', win, () => {
  // Breaks when the key strip is dropped: a miner that calls no model must not carry a billing key.
  const fx = fixture();
  const r = run(fx, { ANTHROPIC_API_KEY: 'sk-test-not-real', ANTHROPIC_AUTH_TOKEN: 'tok-test-not-real' });
  assert.equal(r.status, 0, r.log + r.err);
  for (const f of [fx.fc, fx.ca]) assert.ok(!called(f).envKeys.some((k) => /^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/i.test(k)));
});

test('E11 with no log override the log is <USERPROFILE>/.claude/logs/escape-miner/<yyyy-MM-dd>.log; dated logs older than 14 days are pruned and other files stay', win, () => {
  // Breaks when the default log folder or the day stamp is wrong, the prune is missing or shorter than 14 days, or it deletes a non-log file.
  const fx = fixture();
  const home = join(fx.root, 'home');
  const logDir = join(home, '.claude', 'logs', 'escape-miner');
  mkdirSync(logDir, { recursive: true });
  const oldLog = join(logDir, '2026-10-01.log');
  const newLog = join(logDir, '2026-11-01.log');
  const other = join(logDir, 'notes.txt');
  for (const f of [oldLog, newLog, other]) writeFileSync(f, 'x');
  const ago = (days) => new Date(Date.now() - days * DAY);
  utimesSync(oldLog, ago(15), ago(15)); utimesSync(newLog, ago(2), ago(2)); utimesSync(other, ago(40), ago(40));
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const r = run(fx, { CCV3_ESCAPE_MINER_LOG: undefined, USERPROFILE: home });
  assert.equal(r.status, 0, r.out + r.err);
  assert.ok(existsSync(join(logDir, `${day}.log`)), `expected ${day}.log in ${logDir}`);
  assert.ok(!existsSync(oldLog) && existsSync(newLog) && existsSync(other));
});

test('E12 no temp file in %TEMP%: the redirect files live in the log folder while a child runs and are gone after', win, () => {
  // Breaks when the wrapper redirects through GetTempFileName (tmp*.tmp in %TEMP%) or leaves its redirect files behind.
  const fx = fixture();
  const r = run(fx);
  assert.equal(r.status, 0, r.log + r.err);
  for (const f of [fx.fc, fx.ca]) {
    const during = called(f);
    assert.deepEqual(during.tempTmp, []);
    assert.equal(during.logDirFiles.filter((n) => /\.(out|err)\.tmp$/.test(n)).length, 2, during.logDirFiles.join(', '));
  }
  assert.deepEqual(readdirSync(fx.logDir).filter((f) => /\.tmp$/i.test(f)), []);
  assert.deepEqual(readdirSync(fx.tempDir).filter((f) => /^tmp.*\.tmp$/i.test(f)), []);
});

test('E13 a node path that does not exist exits 1 with an ERROR line and runs nothing', win, () => {
  // Breaks when a Start-Process failure is not caught: the run ends with no reason in the log, or exit 0 (the doctor would see a green run).
  const fx = fixture();
  const r = run(fx, { CCV3_ESCAPE_MINER_NODE: join(fx.root, 'no-such-dir', 'node.exe') });
  assert.equal(r.status, 1, `exit code; log:\n${r.log}\n${r.err}`);
  assert.match(r.log, /ERROR: .*node/i);
  assert.deepEqual(order(fx), []);
});

test('E14 dry run on the REAL tasks.json: CCv3-Escape-Miner is weekly Monday 06:45, limit 30 min, allowed on battery, hidden through conhost --headless', win, () => {
  // Breaks when the tasks.json entry is missing or its trigger, limit, battery, wake or hidden flag differs, or the registrar adds -WindowStyle.
  const tasks = JSON.parse(readFileSync(TASKS, 'utf8')).tasks;
  const home = join(mkdtempSync(join(tmpdir(), 'reg-escape-miner-')), 'home');
  mkdirSync(join(home, 'scripts', 'scheduled'), { recursive: true });
  for (const t of tasks) writeFileSync(join(home, 'scripts', 'scheduled', basename(t.script)), 'rem stub\r\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', REGISTRAR, '-TasksFile', TASKS, '-ClaudeHome', home, '-Only', 'CCv3-Escape-Miner'],
    { encoding: 'utf8', windowsHide: true, timeout: 90000 });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  assert.equal(r.status, 0, out);
  const line = (r.stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('CCv3-Escape-Miner:'));
  assert.ok(line, out);
  const conhost = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe').toLowerCase();
  assert.ok(line.toLowerCase().startsWith(`ccv3-escape-miner: ${conhost} --headless powershell.exe -noprofile -executionpolicy bypass -file "`), line);
  assert.match(line, / -File ".*scheduled-escape-miner\.ps1"  \[weekly Monday 06:45, limit 30 min, llm=false battery=allow wake=no\]$/);
  assert.doesNotMatch(line, /WindowStyle/);
  assert.match(out, /^DRY RUN: nothing changed/m);
});

test('E15 the tasks.json entry is exactly the planned one (warnExit [10], hidden, no model, no catch-up)', () => {
  // Breaks when warnExit [10] is dropped (a gh failure shows as a doctor FAIL), the entry names another script, or a flag drifts.
  const entry = JSON.parse(readFileSync(TASKS, 'utf8')).tasks.find((t) => t.name === 'CCv3-Escape-Miner');
  assert.deepEqual(entry, {
    name: 'CCv3-Escape-Miner', script: '.claude/scripts/scheduled/scheduled-escape-miner.ps1', trigger: 'weekly Monday 06:45', execLimitMin: 30,
    allowedExit: [0], warnExit: [10], maxAgeHours: 240, llm: false, battery: true, hidden: true, wake: false,
  });
});

test('E16 npm run test:scripts lists this test file', () => {
  // Breaks when the file is dropped from the list: the wrapper would then have no gate that runs.
  // The one list is scripts/github/test-scripts.list (card coord-test-list-one-source); package.json only runs its runner.
  const names = readFileSync(join(dirname(PACKAGE), 'scripts', 'github', 'test-scripts.list'), 'utf8').split(/\r?\n/).map((l) => l.split(' ')[0]);
  assert.ok(names.includes('scripts/scheduled/scheduled-escape-miner.test.mjs'));
});

test('E17 both scripts start in the repo folder, even when the wrapper is started from another folder', win, () => {
  // Breaks when Start-Process sets no -WorkingDirectory: fix-chains.mjs builds its git runner from process.cwd(), and Task Scheduler
  // starts a task in another folder, so a scheduled run would read the wrong checkout (CodeRabbit CLI run 1, major).
  const fx = fixture();
  const elsewhere = join(fx.root, 'elsewhere');
  mkdirSync(elsewhere, { recursive: true });
  const r = run(fx, {}, elsewhere);
  assert.equal(r.status, 0, r.log + r.err);
  const real = (p) => realpathSync.native(p);
  for (const f of [fx.fc, fx.ca]) assert.equal(real(called(f).cwd), real(fx.repo), `stub cwd ${called(f).cwd}`);
});

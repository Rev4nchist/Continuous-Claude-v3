// End-to-end tests for .claude/scripts/scheduled/scheduled-temp-reaper.ps1 (card temp-run-owned, PR B: the REPORT of %TEMP%, removal on HOLD).
// Each test runs the real wrapper the way Task Scheduler does (powershell.exe -NoProfile -ExecutionPolicy Bypass -File) against a fake repo whose
// scripts/hygiene/reap-temp.mjs records its argv and exits with a chosen code. No test touches the real ~/.claude, the real checkout or a task:
// every run sets the repo, log and mutex to temp paths. No test registers a task. The source change that breaks each test is named in its comment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const WRAPPER = join(ROOT, '.claude', 'scripts', 'scheduled', 'scheduled-temp-reaper.ps1');
const TASKS = join(ROOT, 'scripts', 'scheduled', 'tasks.json');
const win = { skip: process.platform !== 'win32' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = [];

const FAKE = `
import { writeFileSync, existsSync } from 'node:fs';
writeFileSync(process.env.FAKE_CALL_FILE, JSON.stringify({ argv: process.argv.slice(2), script: process.argv[1] }));
console.log('fake temp report stdout line');
if (process.env.FAKE_WAIT_FILE) {
  const t = setInterval(() => { if (existsSync(process.env.FAKE_WAIT_FILE)) { clearInterval(t); process.exit(0); } }, 100);
} else process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

function fixture({ withScript = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ccv3-tempreap-wrapper-'));
  made.push(root);
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'scripts', 'hygiene'), { recursive: true });
  if (withScript) writeFileSync(join(repo, 'scripts', 'hygiene', 'reap-temp.mjs'), FAKE);
  return { root, repo, mutex: `Local\\CCv3-Temp-Reaper-test-${basename(root)}`, log: join(root, 'logs', '2026-12-20.log'), call: join(root, 'call.json') };
}
function envFor(fx, extra = {}) {
  const env = { ...process.env, CCV3_TEMP_REAPER_REPO_ROOT: fx.repo, CCV3_TEMP_REAPER_LOG: fx.log, CCV3_TEMP_REAPER_MUTEX: fx.mutex, FAKE_CALL_FILE: fx.call, ...extra };
  for (const k of Object.keys(extra)) if (extra[k] === undefined) delete env[k];
  return env;
}
const PS_ARGS = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WRAPPER];
function run(fx, extra = {}) {
  assert.ok(existsSync(WRAPPER), `wrapper not written yet: ${WRAPPER}`);
  const r = spawnSync('powershell.exe', PS_ARGS, { env: envFor(fx, extra), encoding: 'utf8', windowsHide: true, timeout: 120000 });
  return { status: r.status, log: existsSync(fx.log) ? readFileSync(fx.log, 'utf8') : '', err: r.stderr ?? '' };
}
const called = (fx) => JSON.parse(readFileSync(fx.call, 'utf8'));
const cleanup = () => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); };

test('W1 the exit code of the report passes through: 0 and 10', win, () => {
  // Breaks when the wrapper returns a fixed 0 (a low-memory skip would hide from the doctor) or maps the code.
  try {
    for (const code of [0, 10]) {
      const fx = fixture();
      const r = run(fx, { FAKE_EXIT: String(code) });
      assert.equal(r.status, code, `exit ${code} must be the wrapper exit; log:\n${r.log}\n${r.err}`);
    }
  } finally { cleanup(); }
});

test('W2 the report gets no arguments by default, and --apply in the extra arguments is refused with exit 2', win, () => {
  // Breaks when the wrapper adds --apply or lets one through (bare, quoted, split by quotes, in capitals): removal is on HOLD.
  try {
    const fx = fixture();
    const ok = run(fx);
    assert.equal(ok.status, 0, ok.log + ok.err);
    assert.deepEqual(called(fx).argv, []);
    assert.deepEqual((() => { const f = fixture(); run(f, { CCV3_TEMP_REAPER_EXTRA_ARGS: '--max-ms 1000' }); return called(f).argv; })(), ['--max-ms', '1000']);
    for (const extra of ['--apply', '"--apply"', '--max-ms 5 --apply', '--ap""ply', '--APPLY']) {
      const f = fixture();
      const r = run(f, { CCV3_TEMP_REAPER_EXTRA_ARGS: extra });
      assert.equal(r.status, 2, `${extra}: ${r.log}${r.err}`);
      assert.equal(existsSync(f.call), false, `${extra}: the report must not start`);
      assert.match(r.log, /--apply/, extra);
    }
  } finally { cleanup(); }
});

test('W3 a missing script exits 3 and runs nothing', win, () => {
  // Breaks when the wrapper treats a missing reap-temp.mjs as success (a deleted script would look healthy).
  try {
    const fx = fixture({ withScript: false });
    const r = run(fx);
    assert.equal(r.status, 3, r.log + r.err);
    assert.equal(existsSync(fx.call), false);
  } finally { cleanup(); }
});

test('W4 the child output reaches the dated log', win, () => {
  // Breaks when the redirected output is not copied into the log (the one summary line must be readable there).
  try {
    const fx = fixture();
    assert.match(run(fx).log, /fake temp report stdout line/);
  } finally { cleanup(); }
});

test('W5 a second copy while the first runs exits 0 at once and starts no second child', win, async () => {
  // Breaks when the Local\CCv3-Temp-Reaper mutex is missing: two reports would overlap on one folder.
  const fx = fixture();
  const wait = join(fx.root, 'release');
  const first = spawn('powershell.exe', PS_ARGS, { env: envFor(fx, { FAKE_WAIT_FILE: wait }), windowsHide: true, stdio: 'ignore' });
  try {
    const end = Date.now() + 40000;
    while (!existsSync(fx.call) && Date.now() < end) await sleep(200);
    assert.ok(existsSync(fx.call), 'the first run never started its child');
    const second = run({ ...fx, call: join(fx.root, 'call2.json') });
    assert.equal(second.status, 0, second.log + second.err);
    assert.match(second.log, /already running, exiting/);
    assert.equal(existsSync(join(fx.root, 'call2.json')), false);
  } finally {
    writeFileSync(wait, 'go');
    if (first.exitCode === null && first.signalCode === null) await new Promise((r) => first.once('exit', r));
    cleanup();
  }
});

test('W6 a child that outlives the time limit is killed and the wrapper exits 124', win, () => {
  // Breaks when the time limit is not enforced: a stuck report would hold the mutex for ever and block every later run.
  try {
    const fx = fixture();
    const r = run(fx, { FAKE_WAIT_FILE: join(fx.root, 'never-released'), CCV3_TEMP_REAPER_TIMEOUT_SEC: '2' });
    assert.equal(r.status, 124, r.log + r.err);
    assert.match(r.log, /TIMEOUT/);
  } finally { cleanup(); }
});

test('W7 tasks.json holds the one row: every 240 minutes, warn exit 10, 9 h age limit, no model, hidden, not registered by this test', () => {
  // Breaks when the row is missing, runs a model, lets exit 10 fail the doctor instead of warning, or uses a trigger the registrar cannot read (every 4h).
  const t = JSON.parse(readFileSync(TASKS, 'utf8')).tasks.find((x) => x.name === 'CCv3-Temp-Reaper');
  assert.deepEqual(t, { name: 'CCv3-Temp-Reaper', script: '.claude/scripts/scheduled/scheduled-temp-reaper.ps1', trigger: 'every 240m', execLimitMin: 10, allowedExit: [0], warnExit: [10], maxAgeHours: 9, llm: false, battery: true, hidden: true, wake: false });
  assert.ok(existsSync(join(ROOT, t.script)));
});

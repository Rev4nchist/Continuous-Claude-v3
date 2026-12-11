// End-to-end tests for .claude/scripts/scheduled/scheduled-worktree-reaper.ps1 (card worktree-reaper). Each test runs the real wrapper the way Task
// Scheduler does (powershell.exe -NoProfile -ExecutionPolicy Bypass -File) against a fake repo whose scripts/worktree/reap-worktrees.mjs records its
// argv and exits with a chosen code. No test touches the real ~/.claude, the real checkout or a task: every run sets the repo, log, MODE file and mutex
// to temp paths. No test registers a task. The source change that breaks each test is named in its comment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const WRAPPER = join(ROOT, '.claude', 'scripts', 'scheduled', 'scheduled-worktree-reaper.ps1');
const TASKS = join(ROOT, 'scripts', 'scheduled', 'tasks.json');
const win = { skip: process.platform !== 'win32' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE = `
import { writeFileSync, existsSync } from 'node:fs';
writeFileSync(process.env.FAKE_CALL_FILE, JSON.stringify({ argv: process.argv.slice(2), script: process.argv[1] }));
console.log('fake reaper stdout line');
if (process.env.FAKE_WAIT_FILE) {
  const t = setInterval(() => { if (existsSync(process.env.FAKE_WAIT_FILE)) { clearInterval(t); process.exit(0); } }, 100);
} else process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;

function fixture({ withScript = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ccv3-reaper-wrapper-'));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'scripts', 'worktree'), { recursive: true });
  if (withScript) writeFileSync(join(repo, 'scripts', 'worktree', 'reap-worktrees.mjs'), FAKE);
  return { root, repo, mutex: `Local\\CCv3-Worktree-Reaper-test-${basename(root)}`, log: join(root, 'logs', '2026-12-09.log'), call: join(root, 'call.json'), mode: join(root, 'MODE') };
}
function envFor(fx, extra = {}) {
  const env = { ...process.env, CCV3_WORKTREE_REAPER_REPO_ROOT: fx.repo, CCV3_WORKTREE_REAPER_LOG: fx.log, CCV3_WORKTREE_REAPER_MODE_FILE: fx.mode, CCV3_WORKTREE_REAPER_MUTEX: fx.mutex, FAKE_CALL_FILE: fx.call, ...extra };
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

test('R1 the exit code of the reaper passes through: 0 and 10', win, () => {
  // Breaks when the wrapper returns a fixed 0 (a failed removal or a held folder would hide from the doctor) or maps the code.
  for (const code of [0, 10]) {
    const fx = fixture();
    const r = run(fx, { FAKE_EXIT: String(code) });
    assert.equal(r.status, code, `exit ${code} must be the wrapper exit; log:\n${r.log}\n${r.err}`);
  }
});

test('R2 the reaper is a dry run unless the MODE file says apply', win, () => {
  // Breaks when the wrapper passes --apply by default, or for any text other than "apply" (case and surrounding space ignored).
  const argvFor = (modeText, extra = {}) => {
    const fx = fixture();
    if (modeText !== null) writeFileSync(fx.mode, modeText);
    const r = run(fx, extra);
    assert.equal(r.status, 0, r.log + r.err);
    return { argv: called(fx).argv, log: r.log };
  };
  assert.deepEqual(argvFor(null).argv, []);
  assert.match(argvFor(null).log, /mode: dry-run/);
  for (const text of ['', 'dry-run', 'applied', 'apply now', 'no']) assert.equal(argvFor(text).argv.includes('--apply'), false, JSON.stringify(text));
  const on = argvFor('  APPLY\r\n');
  assert.deepEqual(on.argv, ['--apply']);
  assert.match(on.log, /mode: apply/);
  assert.deepEqual(argvFor('apply', { CCV3_WORKTREE_REAPER_EXTRA_ARGS: '--json' }).argv, ['--apply', '--json']);
  assert.deepEqual(argvFor(null, { CCV3_WORKTREE_REAPER_EXTRA_ARGS: '--json' }).argv, ['--json']);
});

test('R3 a missing script exits 3 and runs nothing', win, () => {
  // Breaks when the wrapper treats a missing reap-worktrees.mjs as success (a deleted script would look healthy).
  const fx = fixture({ withScript: false });
  const r = run(fx);
  assert.equal(r.status, 3, r.log + r.err);
  assert.equal(existsSync(fx.call), false);
});

test('R4 the child output reaches the dated log', win, () => {
  // Breaks when the redirected output is not copied into the log (a reaper ALERT line must be readable there).
  const fx = fixture();
  const r = run(fx);
  assert.match(r.log, /fake reaper stdout line/);
});

test('R5 a second copy while the first runs exits 0 at once and starts no second child', win, async () => {
  // Breaks when the Local\CCv3-Worktree-Reaper mutex is missing: two reapers would overlap on one folder.
  const fx = fixture();
  const wait = join(fx.root, 'release');
  const first = spawn('powershell.exe', PS_ARGS, { env: envFor(fx, { FAKE_WAIT_FILE: wait }), windowsHide: true, stdio: 'ignore' });
  // The release and the exit wait are in finally: a failed assertion must not leave the first child running (it holds the fixture folder).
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
  }
});

test('R7 --apply in the extra arguments is refused: only the MODE file adds it', win, () => {
  // Breaks when an extra argument reaches the reaper as --apply while the log says dry-run (bare, quoted, split by quotes or in capitals).
  for (const extra of ['--apply', '"--apply"', '--json --apply', '--ap""ply', '--APPLY']) {
    const fx = fixture();
    const r = run(fx, { CCV3_WORKTREE_REAPER_EXTRA_ARGS: extra });
    assert.equal(r.status, 2, `${extra}: ${r.log}${r.err}`);
    assert.equal(existsSync(fx.call), false, `${extra}: the reaper must not start`);
    assert.match(r.log, /ERROR: CCV3_WORKTREE_REAPER_EXTRA_ARGS holds --apply/, extra);
  }
});

test('R6 tasks.json registers the reaper hourly with a warn exit of 10 and no model', () => {
  // Breaks when the entry is missing, runs a model, or lets exit 10 fail the doctor instead of warning.
  const t = JSON.parse(readFileSync(TASKS, 'utf8')).tasks.find((x) => x.name === 'CCv3-Worktree-Reaper');
  assert.deepEqual(t, { name: 'CCv3-Worktree-Reaper', script: '.claude/scripts/scheduled/scheduled-worktree-reaper.ps1', trigger: 'every 60m', execLimitMin: 10, allowedExit: [0], warnExit: [10], maxAgeHours: 3, llm: false, battery: true, hidden: true, wake: false });
  assert.ok(existsSync(join(ROOT, t.script)));
});

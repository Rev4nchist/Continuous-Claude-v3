// End-to-end tests for .claude/scripts/scheduled/scheduled-memory-audit.ps1 (card memory-index-upkeep). Each test runs the real wrapper the way
// Task Scheduler runs a .ps1. The first two run the REAL audit on a fixture; the others use a small stand-in script. No test registers a task
// or touches the real ~/.claude, the real memory folder or the lane database: every path comes from an override that points into a temp folder.
//
// How the wrapper can fail, one test each:
//   the report or the exit code of a healthy run is lost      a FAIL row does not reach the exit code or the log
//   a missing script looks like a pass                        a hanging audit never ends       an API key reaches the child
//   the output cannot be read back and the log does not say so
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WRAPPER = join(ROOT, '.claude', 'scripts', 'scheduled', 'scheduled-memory-audit.ps1');
const AUDIT = join(ROOT, 'scripts', 'memory', 'memory-index-audit.mjs');
const win = { skip: process.platform !== 'win32' };

/** A repo folder with the real audit (or a stand-in, or none) and a memory folder with one entry that links to alpha.md or to a missing file. */
function fixture({ script = null, link = 'alpha.md' } = {}) {
  const root = makeTempDir('memory-audit-task-');
  const repo = join(root, 'repo');
  const memory = join(root, 'memory');
  mkdirSync(join(repo, 'scripts', 'memory'), { recursive: true });
  mkdirSync(memory);
  const target = join(repo, 'scripts', 'memory', 'memory-index-audit.mjs');
  if (script === null) copyFileSync(AUDIT, target); else if (script) writeFileSync(target, script);
  writeFileSync(join(memory, 'alpha.md'), '---\nname: alpha\n---\n\ntext\n');
  writeFileSync(join(memory, 'MEMORY.md'), `- [Alpha](${link}) - hook\n`);
  return { root, memory, log: join(root, 'logs', 'run.log'), reports: join(repo, '.claudedocs', 'memory-audit'), repo };
}

function run(fx, extra = {}) {
  const env = { ...process.env, CCV3_MEMORY_AUDIT_REPO_ROOT: fx.repo, CCV3_MEMORY_AUDIT_LOG: fx.log, CCV3_MEMORY_AUDIT_EXTRA_ARGS: `--memory "${fx.memory}"`, ...extra };
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WRAPPER], { env, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return { code: r.status, log: existsSync(fx.log) ? readFileSync(fx.log, 'utf8') : '' };
}

test('a healthy run exits 0, writes one dated report and logs its verdict', win, () => {
  const fx = fixture();
  const r = run(fx);
  assert.equal(r.code, 0, r.log);
  const reports = readdirSync(fx.reports);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /^\d{4}-\d{2}-\d{2}\.md$/);
  assert.match(r.log, /verdict: PASS/);
});

test('a FAIL row gives exit 1, and its code is in the log', win, () => {
  const r = run(fixture({ link: 'gone.md' }));
  assert.equal(r.code, 1, r.log);
  assert.match(r.log, /FAIL \| BROKEN_LINK \| MEMORY\.md:1/);
});

test('a missing audit script exits 3 and says so', win, () => {
  const r = run(fixture({ script: '' }));
  assert.equal(r.code, 3);
  assert.match(r.log, /not found/);
});

test('an audit that hangs is killed at the limit with exit 124', win, () => {
  const r = run(fixture({ script: 'setInterval(() => {}, 1000);' }), { CCV3_MEMORY_AUDIT_TIMEOUT_SEC: '2' });
  assert.equal(r.code, 124);
  assert.match(r.log, /TIMEOUT/);
});

test('an output that cannot be read back leaves one line per file with a code in the log, and the exit code of the audit stays', win, () => {
  // The stand-in takes the read right away from its own output file, as a virus scanner can. GetTempFileName follows TMP, so the file is in our folder.
  const script = [
    "import { spawnSync } from 'node:child_process';",
    "import { readdirSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "for (const f of readdirSync(process.env.TMP).filter((n) => n.endsWith('.tmp'))) {",
    "  spawnSync('icacls', [join(process.env.TMP, f), '/deny', '*S-1-1-0:(RD)'], { windowsHide: true });",
    '}',
    "console.log('verdict: FAIL');",
    'process.exitCode = 2;', // not 1: the wrapper uses 1 for its own faults
  ].join('\n');
  const fx = fixture({ script });
  const tmp = join(fx.root, 'tmp');
  mkdirSync(tmp);
  const r = run(fx, { TMP: tmp, TEMP: tmp });
  assert.equal(r.code, 2, r.log);
  assert.doesNotMatch(r.log, /verdict/, 'the output was read: the case is not set up');
  assert.equal(r.log.match(/OUTPUT NOT READ: UnauthorizedAccessException/g)?.length, 2, r.log);
  assert.ok(!r.log.includes(tmp), 'a path is in the log line');
  assert.deepEqual(readdirSync(tmp), [], 'the two temp files are removed');
});

test('an API key in the environment does not reach the audit', win, () => {
  const script = "console.log('keys: ' + Object.keys(process.env).filter((k) => /^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/i.test(k)).length);";
  const r = run(fixture({ script }), { ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'x' });
  assert.equal(r.code, 0, r.log);
  assert.match(r.log, /keys: 0/);
});

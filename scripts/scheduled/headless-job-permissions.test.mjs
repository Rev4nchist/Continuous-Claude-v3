// End-to-end tests for the permissions of the two unattended headless jobs: scripts/self-improvement/run-research.ps1 (web text) and
// scripts/sync-tasks-dashboard.ps1 (Notion page text). powershell.exe runs the real wrapper with USERPROFILE at a fixture. The fixture
// holds a stand-in claude.exe that saves its arguments and stdin, and stub node scripts for every other call. No claude, Notion or
// Pages call leaves the machine.
//
// How a job can fail, one row or more each:
//   P1 it runs with no explicit permission mode, so a later defaultMode setting applies
//   P2 it pre-approves a shell: Bash, PowerShell, or Skill (the allowed-tools of a skill give Bash back)
//   P3 an allow list gains a rule, so the research job can write outside proposals/ or read outside the repo
//   P4 a settings file holds an allow rule for a shell, a skill or a Notion server, and the job does not deny it
//   P5 a built-in tool that the job does not need exists in the run, so a settings allow rule can reach it
//   D1 the dashboard job loses its task table, or the prompt's emoji are mangled
//   D2 the task list or one task detail cannot be read, or the list is empty, and claude starts anyway or no Failed row is written
//   D3 the prompt file is missing or empty, and claude starts with the task table as its whole instruction
//   E1 claude rejects an argument, and the job does not stop with that error in its log and a Failed row
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RESEARCH = join(REPO, 'scripts', 'self-improvement', 'run-research.ps1');
const DASHBOARD = join(REPO, 'scripts', 'sync-tasks-dashboard.ps1');
const win = { skip: process.platform !== 'win32' };

const STAND_IN = `using System;
using System.IO;
public static class StandIn {
  public static int Main(string[] args) {
    File.WriteAllLines(Environment.GetEnvironmentVariable("STUB_ARGV_FILE"), args);
    using (var input = Console.OpenStandardInput())
    using (var output = File.Create(Environment.GetEnvironmentVariable("STUB_STDIN_FILE"))) { input.CopyTo(output); }
    var reject = Environment.GetEnvironmentVariable("STUB_REJECT");
    if (!String.IsNullOrEmpty(reject)) { Console.Error.WriteLine(reject); return 1; }
    return 0;
  }
}`;

let standIn;
before(() => {
  if (win.skip) return;
  const dir = makeTempDir('ccv3-standin-');
  writeFileSync(join(dir, 'stand-in.cs'), STAND_IN);
  standIn = join(dir, 'claude.exe');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Path '${join(dir, 'stand-in.cs')}' -OutputAssembly '${standIn}' -OutputType ConsoleApplication`], { encoding: 'utf8', windowsHide: true });
  assert.ok(existsSync(standIn), `the stand-in claude.exe did not compile: ${r.stdout}${r.stderr}`);
});

// Get-ScheduledTask and Get-ScheduledTaskInfo of this session win over the cmdlets, so no row reads the machine's real tasks.
const TASKS = `function Get-ScheduledTask { [pscustomobject]@{ TaskName = 'CCv3-Stub-Task'; State = 'Ready' }; [pscustomobject]@{ TaskName = 'Unrelated-Task'; State = 'Ready' } }
function Get-ScheduledTaskInfo { param([Parameter(ValueFromPipeline = $true)]$Task) process { [pscustomobject]@{ LastRunTime = 'then'; LastTaskResult = 0; NextRunTime = 'later' } } }`;

function put(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function run(script, prelude = TASKS) {
  const root = makeTempDir('ccv3-headless-');
  const repo = join(root, 'continuous-claude');
  const fx = { root, argvFile: join(root, 'argv.txt'), stdinFile: join(root, 'stdin.bin'), emitLog: join(root, 'emit.jsonl') };
  mkdirSync(join(root, '.local', 'bin'), { recursive: true });
  mkdirSync(join(root, 'tmp'));
  copyFileSync(standIn, join(root, '.local', 'bin', 'claude.exe'));
  for (const prompt of ['scripts/sync-tasks-dashboard-prompt.md', 'scripts/self-improvement/research-goal.md']) put(join(repo, prompt), readFileSync(join(REPO, prompt), 'utf8'));
  put(join(repo, 'scripts', 'report-registry', 'report-runs.ids.json'), JSON.stringify({ childPages: { 'Self-Improvement': 'a'.repeat(32) } }));
  put(join(repo, 'scripts', 'report-registry', 'emit-run.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync(process.env.EMIT_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\nconsole.log('{}');\n");
  put(join(repo, 'scripts', 'self-improvement', 'select-component.mjs'), "console.log(JSON.stringify({ id: 'stub', name: 'Stub', summary: 's', currentImpl: [], frontierHints: [] }));\n");
  for (const stub of ['report-registry/watchdog.mjs', 'self-improvement/record-index.mjs', 'self-improvement/append-digest.mjs', 'self-improvement/triage/publish.mjs']) put(join(repo, 'scripts', stub), '\n');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `${prelude}\n& '${script}'; exit $LASTEXITCODE`], {
    env: { ...process.env, USERPROFILE: root, HOME: root, TEMP: join(root, 'tmp'), TMP: join(root, 'tmp'), CCV3_HEADLESS_MODEL: '', STUB_ARGV_FILE: fx.argvFile, STUB_STDIN_FILE: fx.stdinFile, EMIT_LOG: fx.emitLog },
    encoding: 'utf8', windowsHide: true, timeout: 120000 });
  fx.status = r.status;
  fx.log = (r.stdout ?? '') + (r.stderr ?? '');
  fx.argv = existsSync(fx.argvFile) ? readFileSync(fx.argvFile, 'utf8').split(/\r?\n/).filter(Boolean) : null;
  fx.stdin = existsSync(fx.stdinFile) ? readFileSync(fx.stdinFile, 'utf8') : null;
  fx.rows = existsSync(fx.emitLog) ? readFileSync(fx.emitLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return fx;
}

const after = (argv, flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

// P1 and P2, for both jobs. Returns the allow list.
function assertPinned(fx) {
  assert.ok(fx.argv, `the job did not start claude: exit ${fx.status}; log:\n${fx.log}`);
  assert.equal(after(fx.argv, '--permission-mode'), 'dontAsk', fx.argv.join(' '));
  assert.ok(!fx.argv.includes('--dangerously-skip-permissions'));
  const allowed = String(after(fx.argv, '--allowedTools')).split(',');
  assert.deepEqual(allowed.filter((rule) => /^(Bash|PowerShell|Skill)\b/.test(rule)), [], 'no shell, and no skill that grants one');
  return allowed;
}

// The allow lists are compared as whole lists: one more rule is one more thing the run can do without a prompt.
// No Read rule: in dontAsk mode the file tools work inside the repo without one, and nowhere else.
test('P1 P2 P3 the research job: explicit mode, no shell, writes only proposals, no rule that reads outside the repo', win, () => {
  const allowed = assertPinned(run(RESEARCH));
  assert.deepEqual(allowed, ['Edit(docs/self-improvement/proposals/**)', 'WebSearch', 'WebFetch', 'Task']);
});

test('P1 P2 D1 the dashboard job: explicit mode, no shell, the task table in stdin', win, () => {
  const fx = run(DASHBOARD);
  const allowed = assertPinned(fx);
  assert.deepEqual(allowed, ['ReadMcpResourceTool', 'mcp__claude_ai_Notion__notion-fetch', 'mcp__claude_ai_Notion__notion-update-page']);
  assert.match(fx.stdin, /CCv3-Stub-Task/);
  assert.doesNotMatch(fx.stdin, /Unrelated-Task/, 'the filter of the old step 1 stays');
  assert.match(fx.stdin, /task table is at the end of this prompt/i);
  assert.ok(fx.stdin.includes('\u{1F4CA}'), 'the section emoji must arrive as written');
});

// A deny wins over any allow rule in a settings file. --tools names every built-in tool that exists in the run.
for (const [row, job, script, flag, names] of [
  ['P4', 'research', RESEARCH, '--disallowedTools', ['PowerShell', 'Skill', 'mcp__notion', 'mcp__claude_ai_Notion']],
  ['P4', 'dashboard', DASHBOARD, '--disallowedTools', ['Bash', 'PowerShell', 'Skill', 'mcp__notion']],
  ['P5', 'research', RESEARCH, '--tools', ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash', 'WebSearch', 'WebFetch', 'Task', 'ToolSearch']],
  ['P5', 'dashboard', DASHBOARD, '--tools', ['ReadMcpResourceTool', 'ToolSearch']],
]) {
  test(`${row} the ${job} job: ${flag} reaches claude whole`, win, () => {
    const fx = run(script);
    assert.ok(fx.argv, `the job did not start claude: exit ${fx.status}; log:\n${fx.log}`);
    assert.deepEqual(String(after(fx.argv, flag)).split(','), names, fx.argv.join(' '));
  });
}

// What claude prints for an argument it does not know. It exits 1 and starts no session.
const REJECT = "error: unknown option '--tools'";
for (const [job, script, logDir] of [['research', RESEARCH, 'self-improvement'], ['dashboard', DASHBOARD, 'dashboard-sync']]) {
  test(`E1 the ${job} job: claude rejects an argument, the log holds the error, the row says Failed, exit 1`, win, () => {
    const fx = run(script, `${TASKS}\n$env:STUB_REJECT = "${REJECT}"`);
    const dir = join(fx.root, 'continuous-claude', '.claude', 'logs', logDir);
    const written = readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    assert.ok(written.includes(REJECT), written);
    const last = fx.rows.at(-1);
    assert.equal(after(last ?? [], '--status'), 'Failed', JSON.stringify(last));
    assert.match(after(last ?? [], '--summary') ?? '', /exit=1/, JSON.stringify(last));
    assert.equal(fx.status, 1, fx.log);
  });
}

const PROMPT_COPY = "(Join-Path $env:USERPROFILE 'continuous-claude\\scripts\\sync-tasks-dashboard-prompt.md')";
// Write-Error, as the real cmdlet does: only -ErrorAction Stop in the wrapper turns it into a failure.
const INFO_FAILS = "function Get-ScheduledTaskInfo { param([Parameter(ValueFromPipeline = $true)]$Task) process { Write-Error 'access denied' } }";

for (const [name, prelude, reason] of [
  ['D2 the task list is empty', 'function Get-ScheduledTask { }', /scheduled tasks/],
  ['D2 the task list cannot be read', "function Get-ScheduledTask { throw 'access denied' }", /scheduled tasks/],
  ['D2 one task detail cannot be read', `${TASKS}\n${INFO_FAILS}`, /scheduled tasks/],
  ['D3 the prompt file is missing', `${TASKS}\nRemove-Item -LiteralPath ${PROMPT_COPY}`, /prompt file/],
  ['D3 the prompt file is empty', `${TASKS}\nClear-Content -LiteralPath ${PROMPT_COPY}`, /prompt file/],
]) {
  test(`${name}: claude does not start, the row says Failed, exit 1`, win, () => {
    const fx = run(DASHBOARD, prelude);
    assert.equal(fx.argv, null, `claude must not start; log:\n${fx.log}`);
    const last = fx.rows.at(-1);
    assert.equal(after(last ?? [], '--status'), 'Failed', JSON.stringify(fx.rows));
    assert.match(after(last ?? [], '--summary') ?? '', reason, JSON.stringify(last));
    assert.equal(fx.status, 1, fx.log);
  });
}

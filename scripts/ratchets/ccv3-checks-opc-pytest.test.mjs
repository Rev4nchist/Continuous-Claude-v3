// Tests that .github/workflows/ccv3-checks.yml runs the opc pytest suite behind the opc ratchet (card ci-opc-pytest).
// Run: node --test scripts/ratchets/ccv3-checks-opc-pytest.test.mjs
// Text parse only: the repo has no YAML library at the root, and a parse check needs none.
//
// The opc steps are STEPS of the coordination-db job, not a job: review-status.mjs lists the required check runs by job name
// (test NC8), and a new job would be a required check that every open pull request head lacks.
//
// Failure modes, and the source change that makes each test fail:
//   OP1  the opc steps are missing                     -> a step is deleted or renamed
//   OP2  a pytest step reaches a live database         -> the step loses its own database variables, so the job-level
//                                                          CONTINUOUS_CLAUDE_DB_URL (the service) reaches the tests; or a url names port 5432/5433
//   OP3  the opc steps run on every pull request       -> a step loses its scope `if`, or the scope step stops matching opc/ or this workflow
//   OP4  uv is not pinned                              -> the install loses its sha256 check or its version, or becomes a third-party action
//   OP5  a step can hang the runner                    -> an opc step loses its timeout-minutes
//   OP6  a pytest crash passes as "known failures"     -> the pytest step stops failing on an exit code above 1
//   OP7  the baseline may grow unseen                  -> the ratchet step loses --baseline or --prev
//   OP8  the ratchet scripts are in no gate            -> the ratchets job stops running the ratchet tests
//   OP9  a new job appears                             -> the opc work moves into a job of its own (a new required check)
//   OP11 pytest runs on a broken venv                  -> the later opc steps stop waiting for the opc-sync step to succeed
//   OP12 a truncated run passes                        -> the pytest step loses -o addopts="" or --maxfail=0 (offline model hubs: HF, transformers)
//   OP13 the sync fills the runner disk unseen         -> the sync loses --no-cache or one of its two df -h / lines, or the probe Postgres stays up
//   OP14 a missing base commit skips the growth check  -> the ratchet step stops failing a pull request whose BASE_SHA is not checked out
//   OP15 the job times out under the opc steps         -> the job timeout falls below the opc step budgets plus 5 minutes
//   OP2/OP3 widened (counsel T1, defense in depth)     -> a database variable (AGENTICA_POSTGRES_URL, PGHOST, PGPORT) or an out-of-tree scope path is dropped
//   OP16 the sync finds no Python 3.12 on the runner   -> the pinned setup-python step is removed, unpinned, ungated, or moved after the sync
//   OP10 a pytest option needs an extra the sync lacks -> the pytest step uses --timeout (pytest-timeout is only in the dev EXTRA of
//                                                          opc/pyproject.toml) and the sync step loses `--extra dev`: pytest exits 4 on the runner
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const YML = path.join(here, '..', '..', '.github', 'workflows', 'ccv3-checks.yml');
const JOB = 'coordination-db';
const SCOPE_OK = "steps.opc-scope.outputs.run == 'true'";

/** The text of one job: from `  <name>:` to the next 2-space key. Null when absent. */
function jobBlock(text, name) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^ {2}\S/.test(lines[i]) && !lines[i].startsWith('  #')) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}
const steps = (block) => block.split(/\n(?= {6}- )/).slice(1);
const field = (step, key) => new RegExp(`^ +(?:- )?${key}:\\s*(.+)$`, 'm').exec(step)?.[1].trim();
const yml = () => readFileSync(YML, 'utf8').replace(/\r\n/g, '\n');
const job = () => jobBlock(yml(), JOB) ?? '';
const named = (re) => steps(job()).filter((s) => re.test(field(s, 'name') ?? ''));
const one = (re, what) => { const f = named(re); assert.equal(f.length, 1, `${what}: expected 1 step, found ${f.length}`); return f[0]; };
const scopeStep = () => one(/^opc scope/, 'the opc scope step');
const stopStep = () => one(/^Stop the probe Postgres/, 'the probe Postgres stop step');
const uvStep = () => one(/^Install uv/, 'the uv install step');
const syncStep = () => one(/^Install opc dependencies/, 'the opc dependency step');
const pytestStep = () => one(/^opc pytest \(/, 'the opc pytest step');
const recordStep = () => one(/^opc pytest failing ids/, 'the opc record step');
const ratchetStep = () => one(/^opc pytest ratchet \(/, 'the opc ratchet step');
const pythonStep = () => { const f = steps(job()).filter((s) => /uses:\s*actions\/setup-python@/.test(s)); assert.equal(f.length, 1, `the Python install step: expected 1 setup-python step, found ${f.length}`); return f[0]; };
// Every step that the opc scope gates, in job order. The timeouts of all of them count in OP15.
const opcSteps = () => [scopeStep(), stopStep(), uvStep(), pythonStep(), syncStep(), pytestStep(), recordStep(), ratchetStep()];
const SYNC_OK = "steps.opc-sync.outcome == 'success'";

test('OP1: the coordination-db job has the eight opc steps', () => {
  assert.ok(job().length > 0, `no "${JOB}:" job`);
  assert.equal(opcSteps().length, 8);
});

// Every database variable the opc code or its libraries read. A new one that the opc code reads needs a line here and in the step.
const DEAD_URL_VARS = ['OPC_POSTGRES_URL', 'CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'POSTGRES_URL', 'AGENTIC_OS_DATABASE_URL', 'AGENTICA_POSTGRES_URL'];

test('OP2: the pytest step sets its own dead database urls and a dead libpq host and port, never the service or the dev database', () => {
  const s = pytestStep();
  const envOf = (k) => new RegExp(`^ +${k}:\\s*(.+)$`, 'm').exec(s)?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  for (const k of DEAD_URL_VARS) {
    const v = envOf(k);
    assert.ok(v, `the pytest step does not set ${k}`);
    assert.doesNotMatch(v, /:(5432|5433)\b/, `${k} points at a database port of this job`);
    assert.doesNotMatch(v, /localhost|continuous_claude|opc_dev/, `${k} names a real database`);
  }
  assert.equal(envOf('PGHOST'), '127.0.0.1', 'PGHOST must be the dead host');
  assert.equal(envOf('PGPORT'), '1', 'PGPORT must be the dead port');
});

test('OP3: every opc step after the scope step runs only when opc, the ratchet or this workflow changed, and the scope lists the out-of-tree files the opc tests read', () => {
  const scope = scopeStep();
  assert.equal(field(scope, 'id'), 'opc-scope');
  // Passing opc tests read these files (counsel T1): a change to one must run pytest. changed-files.sh feeds the scope step itself.
  const OUT_OF_TREE = ['opc/', 'ccv3-checks', 'scripts/ratchets/opc-pytest-', 'scripts/ratchets/changed-files', 'docker/init-schema', 'scripts/sync-to-active', 'scripts/verify-setup', '.claude/settings.json.template', '.claude/templates/'];
  for (const p of OUT_OF_TREE) assert.ok(scope.replace(/\\\./g, '.').includes(p), `the scope step does not match ${p}`);
  for (const s of [stopStep(), uvStep(), pythonStep(), syncStep(), pytestStep(), recordStep(), ratchetStep()]) {
    assert.ok((field(s, 'if') ?? '').includes(SCOPE_OK), `step "${field(s, 'name')}" is not gated on the scope step`);
  }
});

test('OP4: uv is a pinned release binary with a sha256 check, not an action and not a piped script', () => {
  const s = uvStep();
  assert.match(s, /UV_VERSION:\s*"\d+\.\d+\.\d+"/);
  assert.match(s, /UV_SHA256:\s*"[0-9a-f]{64}"/);
  assert.match(s, /sha256sum -c -/);
  assert.doesNotMatch(s, /\|\s*(ba)?sh\b/, 'curl piped to a shell');
  const block = job();
  for (const u of [...block.matchAll(/^\s+- uses:\s*(\S+)/gm)].map((m) => m[1])) assert.match(u, /@[0-9a-f]{40}$/, `${u} is not pinned to a SHA`);
  assert.doesNotMatch(block, /astral-sh\/setup-uv/);
});

test('OP5: every opc step has a timeout', () => {
  for (const s of opcSteps()) assert.match(field(s, 'timeout-minutes') ?? '', /^\d+$/, `step "${field(s, 'name')}" has no timeout-minutes`);
});

test('OP6: the pytest step fails on a pytest exit code above 1 and uses no downloaded Python', () => {
  const s = pytestStep();
  assert.match(s, /-gt 1/, 'a pytest crash (exit 2 to 5) would pass as "known failures"');
  assert.match(s, /--junitxml/);
  assert.match(syncStep(), /UV_PYTHON_DOWNLOADS:\s*never/);
  assert.match(syncStep(), /uv sync --frozen/);
});

test('OP10: a pytest option that lives in an extra of opc/pyproject.toml has that extra in the sync step', () => {
  // pytest-timeout is in [project.optional-dependencies] dev, not in [dependency-groups] dev. `uv sync --frozen` installs the
  // dependency groups and no extras, so on the runner "--timeout" would stop pytest with "unrecognized arguments" (exit 4).
  // The local venv already held the extra, so a local run could not show it. Seat finding on head f82cd636.
  const pyproject = readFileSync(path.join(here, '..', '..', 'opc', 'pyproject.toml'), 'utf8').replace(/\r\n/g, '\n');
  const extras = /^\[project\.optional-dependencies\]\n([\s\S]*?)(?=^\[)/m.exec(pyproject)?.[1] ?? '';
  const group = /^dev = \[\n([\s\S]*?)^\]/m.exec(pyproject.slice(pyproject.indexOf('[dependency-groups]')))?.[1] ?? '';
  if (/--timeout\b/.test(pytestStep())) {
    assert.match(extras, /pytest-timeout/, 'the test run uses --timeout but pyproject.toml has no pytest-timeout extra: update this test');
    assert.doesNotMatch(group, /pytest-timeout/, 'pytest-timeout is now in the dev dependency group: this rule needs no extra, update this test');
    assert.match(syncStep(), /uv sync[^\n]*--extra dev\b/, 'the pytest step uses --timeout but the sync step does not install the dev extra');
  }
});

test('OP16: Python 3.12 comes from a pinned setup-python step that runs before the uv sync', () => {
  // The first Linux run (PR 956, run 47666940610) failed at the sync: the ubuntu-26.04 image holds Python 3.14.4 only, and
  // UV_PYTHON_DOWNLOADS=never forbids a download. The comment "3.12 from the runner" was false. Seat ruling A, 09:31 CST.
  const all = steps(job());
  const idx = (re) => all.findIndex((s) => re.test(field(s, 'name') ?? ''));
  const py = all.filter((s) => /actions\/setup-python@/.test(s));
  assert.equal(py.length, 1, `expected 1 setup-python step in ${JOB}, found ${py.length}`);
  const s = py[0];
  assert.match(s, /uses:\s*actions\/setup-python@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s*$/m, 'setup-python is not pinned to a full sha with a "# vX.Y.Z" comment');
  assert.match(s, /python-version:\s*["']?3\.12["']?\s*$/m, 'setup-python does not install 3.12');
  assert.ok((field(s, 'if') ?? '').includes(SCOPE_OK), 'the setup-python step is not gated on the scope step');
  assert.match(field(s, 'timeout-minutes') ?? '', /^\d+$/, 'the setup-python step has no timeout-minutes');
  assert.ok(all.indexOf(s) < idx(/^Install opc dependencies/), 'setup-python must come before the uv sync step');
  assert.doesNotMatch(field(syncStep(), 'name'), /from the runner/, 'the sync step name still says the interpreter comes from the runner');
  assert.match(syncStep(), /UV_PYTHON_DOWNLOADS:\s*never/, 'the sync step must keep UV_PYTHON_DOWNLOADS never');
  assert.match(syncStep(), /--python 3\.12/);
});

test('OP7: the ratchet step passes the baseline and the base branch copy', () => {
  const s = ratchetStep();
  assert.match(s, /opc-pytest-ratchet\.mjs/);
  assert.match(s, /--baseline scripts\/ratchets\/opc-pytest-baseline\.json/);
  assert.match(s, /--prev/);
  assert.match(s, /git show "\$\{BASE_SHA\}:scripts\/ratchets\/opc-pytest-baseline\.json"/);
});

test('OP11: the sync step has the id opc-sync, and pytest, the record step and the ratchet run only when it succeeded', () => {
  // !cancelled() alone runs pytest after a failed or timed-out sync, which wastes up to 12 minutes on a broken venv (counsel T4).
  assert.equal(field(syncStep(), 'id'), 'opc-sync');
  for (const s of [pytestStep(), recordStep(), ratchetStep()]) {
    assert.ok((field(s, 'if') ?? '').includes(SYNC_OK), `step "${field(s, 'name')}" does not wait for a successful sync`);
  }
});

test('OP12: pytest runs with no addopts and no maxfail, offline for the model hubs', () => {
  // An addopts of -x in a future pyproject would stop the suite at the first known failure and let a truncated run pass (counsel T3).
  const s = pytestStep();
  assert.match(s, /-o addopts=""/);
  assert.match(s, /--maxfail=0/);
  assert.match(s, /HF_HUB_OFFLINE:\s*"1"/);
  assert.match(s, /TRANSFORMERS_OFFLINE:\s*"1"/);
});

test('OP13: the sync logs the disk before and after, skips the uv cache, and the probe Postgres is stopped first', () => {
  // torch and its CUDA wheels are about 3 GB; the runner has about 14 GB (counsel T4).
  const sync = syncStep();
  assert.match(sync, /--no-cache/);
  assert.ok((sync.match(/df -h \//g) ?? []).length >= 2, 'df -h / must run before and after the sync');
  assert.match(stopStep(), /docker rm -f continuous-claude-postgres/);
  const all = steps(job());
  assert.ok(all.indexOf(stopStep()) < all.indexOf(syncStep()), 'the probe Postgres is stopped after the sync');
});

test('OP14: on a pull request a base commit that is not in the checkout fails the ratchet step instead of skipping the growth check', () => {
  const s = ratchetStep();
  assert.match(s, /EVENT_NAME:\s*\$\{\{ github\.event_name \}\}/);
  assert.match(s, /\$\{BASE_SHA\}\^\{commit\}/);
  assert.match(s, /pull_request[\s\S]*exit 1/);
});

test('OP15: the job timeout covers the opc step budgets and the other steps of the job', () => {
  const block = job();
  const jobTimeout = Number(/^ {4}timeout-minutes:\s*(\d+)/m.exec(block)?.[1]);
  assert.ok(jobTimeout > 0, 'the job has no timeout-minutes');
  const budget = opcSteps().reduce((sum, s) => sum + Number(field(s, 'timeout-minutes')), 0);
  assert.ok(jobTimeout >= budget + 5, `job timeout ${jobTimeout} min < opc step budgets ${budget} min + 5`);
});

test('OP8: the ratchets job runs the opc ratchet tests', () => {
  const block = jobBlock(yml(), 'ratchets') ?? '';
  assert.match(block, /opc-pytest-ratchet\.test\.mjs/);
  assert.match(block, /ccv3-checks-opc-pytest\.test\.mjs/);
});

test('OP9: no job of its own: the workflow keeps its six jobs', () => {
  const keys = [...yml().matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]).filter((k) => !['pull_request', 'push'].includes(k));
  const jobs = keys.filter((k) => ['ratchets', 'hooks', 'agentic-os', 'coordination-db', 'trivy', 'semgrep'].includes(k) || /opc/.test(k));
  assert.deepEqual([...jobs].sort(), ['agentic-os', 'coordination-db', 'hooks', 'ratchets', 'semgrep', 'trivy'], `jobs: ${jobs.join(', ')}`);
});

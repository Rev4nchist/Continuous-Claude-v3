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
const uvStep = () => one(/^Install uv/, 'the uv install step');
const syncStep = () => one(/^Install opc dependencies/, 'the opc dependency step');
const pytestStep = () => one(/^opc pytest \(/, 'the opc pytest step');
const recordStep = () => one(/^opc pytest failing ids/, 'the opc record step');
const ratchetStep = () => one(/^opc pytest ratchet \(/, 'the opc ratchet step');
const opcSteps = () => [scopeStep(), uvStep(), syncStep(), pytestStep(), recordStep(), ratchetStep()];

test('OP1: the coordination-db job has the six opc steps', () => {
  assert.ok(job().length > 0, `no "${JOB}:" job`);
  assert.equal(opcSteps().length, 6);
});

test('OP2: the pytest step sets its own dead database urls, never the service or the dev database', () => {
  const s = pytestStep();
  for (const k of ['OPC_POSTGRES_URL', 'CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'POSTGRES_URL']) {
    const v = new RegExp(`^ +${k}:\\s*(.+)$`, 'm').exec(s)?.[1].trim();
    assert.ok(v, `the pytest step does not set ${k}`);
    assert.doesNotMatch(v, /:(5432|5433)\b/, `${k} points at a database port of this job`);
    assert.doesNotMatch(v, /localhost|continuous_claude|opc_dev/, `${k} names a real database`);
  }
});

test('OP3: every opc step after the scope step runs only when opc, the ratchet or this workflow changed', () => {
  const scope = scopeStep();
  assert.equal(field(scope, 'id'), 'opc-scope');
  assert.ok(scope.includes('opc/'), 'the scope step does not match opc/');
  assert.ok(scope.includes('ccv3-checks'), 'the scope step does not match this workflow file');
  assert.ok(scope.includes('scripts/ratchets/opc-pytest-'), 'the scope step does not match the opc ratchet files');
  for (const s of [uvStep(), syncStep(), pytestStep(), recordStep(), ratchetStep()]) {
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

test('OP7: the ratchet step passes the baseline and the base branch copy', () => {
  const s = ratchetStep();
  assert.match(s, /opc-pytest-ratchet\.mjs/);
  assert.match(s, /--baseline scripts\/ratchets\/opc-pytest-baseline\.json/);
  assert.match(s, /--prev/);
  assert.match(s, /git show "\$\{BASE_SHA\}:scripts\/ratchets\/opc-pytest-baseline\.json"/);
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

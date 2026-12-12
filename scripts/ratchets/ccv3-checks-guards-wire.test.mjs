// The built static guards run in CI and in pre-pr (card guards-wire-ci).
// Run: node --test scripts/ratchets/ccv3-checks-guards-wire.test.mjs
// Failure modes:
//   GW1 a guard has no CI step
//   GW2 a guard has no pre-pr gate for the files it reads
//   GW3 the migration check passes on zero files
//   GW4 a step moves into a new job (a new required check name)
//   GW5 parser-fixtures runs in the 10 minute ratchets job, or stays on the skip list
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gatesFor } from '../github/pre-pr.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const workflow = read('.github/workflows/ccv3-checks.yml');
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'));
const jobNames = [...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map((m) => m[1]);
const job = (name) => {
  const from = jobs.indexOf(`\n  ${name}:\n`);
  const next = jobs.slice(from + 3).search(/^ {2}[\w-]+:$/m);
  return next < 0 ? jobs.slice(from) : jobs.slice(from, from + 3 + next);
};

test('GW1: each guard has a step in an existing job', () => {
  const ratchets = job('ratchets');
  for (const cmd of [
    'node scripts/ratchets/hook-contract-template.mjs',
    'node scripts/coordination/liveness-predicate-guard.mjs',
    'node scripts/coordination/lane-path-guard.mjs',
    'node apps/agentic-os/scripts/check-migration-sql.mjs',
    'scripts/ratchets/opc-lint-ratchet.test.mjs',
    'scripts/ratchets/ccv3-checks-guards-wire.test.mjs',
  ]) assert.ok(ratchets.includes(cmd), `the ratchets job has no "${cmd}"`);
  const db = job('coordination-db');
  for (const cmd of ['scripts/ratchets/opc-lint-run.mjs --tool ruff', 'scripts/ratchets/opc-lint-run.mjs --tool mypy']) assert.ok(db.includes(cmd), `coordination-db has no "${cmd}"`);
});

test('GW4: no new job', () => {
  assert.deepEqual(jobNames, ['ratchets', 'hooks', 'agentic-os', 'coordination-db', 'trivy', 'semgrep']);
});

test('GW5: parser-fixtures runs in coordination-db and is off the skip list', () => {
  assert.ok(job('coordination-db').includes('scripts/checks/parser-fixtures.test.mjs'));
  assert.ok(!job('ratchets').includes('parser-fixtures.test.mjs'));
  assert.ok(!read('scripts/github/gate-coverage-skip.json').includes('parser-fixtures.test.mjs'));
});

test('GW2: pre-pr runs each guard for a file the guard reads', () => {
  const rows = [
    ['hook-contract', '.claude/settings.json.template'],
    ['hook-contract', '.claude/hooks/src/lane-context.ts'],
    ['liveness-predicate', 'scripts/coordination/render-board.mjs'],
    ['liveness-predicate', 'opc/scripts/core/cleanup_sessions.py'],
    ['liveness-predicate', '.claude/hooks/src/shared/db-utils-pg.ts'],
    ['lane-path', '.claude/skills/hooks/SKILL.md'],
    ['lane-path', 'CONTEXT.md'],
    ['migration-sql', 'apps/agentic-os/drizzle/0001_x.sql'],
    ['opc-ruff', 'opc/src/runtime/harness.py'],
    ['opc-mypy', 'opc/src/runtime/harness.py'],
  ];
  for (const [id, file] of rows) {
    const ids = gatesFor([file]).map((g) => g.id);
    assert.ok(ids.includes(id), `${file} does not run ${id}: ${ids.join(', ')}`);
  }
});

test('GW3: the migration check fails on no files and on a planted public table', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guards-wire-'));
  try {
    mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    const script = path.join(dir, 'scripts', 'check-migration-sql.mjs');
    cpSync(path.join(ROOT, 'apps/agentic-os/scripts/check-migration-sql.mjs'), script);
    const run = () => spawnSync(process.execPath, [script], { encoding: 'utf8', windowsHide: true }).status;
    assert.equal(run(), 1, 'no drizzle folder must fail');
    mkdirSync(path.join(dir, 'drizzle'));
    assert.equal(run(), 1, 'an empty drizzle folder must fail');
    writeFileSync(path.join(dir, 'drizzle', '0000_a.sql'), 'CREATE TABLE "agentic_os"."a" (id int);\n');
    assert.equal(run(), 0, 'an in-schema migration passes');
    writeFileSync(path.join(dir, 'drizzle', '0001_b.sql'), 'CREATE TABLE "public"."b" (id int);\n');
    assert.equal(run(), 1, 'a public table must fail');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GW6: pre-pr and CI judge the hook registrations of the template, not the live settings', () => {
  const gate = gatesFor(['.claude/settings.json.template']).find((g) => g.id === 'hook-contract');
  assert.equal(gate.args[0], 'scripts/ratchets/hook-contract-template.mjs');
  assert.ok(job('ratchets').includes('node scripts/ratchets/hook-contract-template.mjs'));
  const dir = mkdtempSync(path.join(tmpdir(), 'guards-wire-'));
  try {
    const empty = path.join(dir, 'broken.template');
    writeFileSync(empty, JSON.stringify({ hooks: {} }));
    const run = (...args) => spawnSync(process.execPath, [path.join(ROOT, gate.args[0]), ...args], { cwd: ROOT, encoding: 'utf8', windowsHide: true }).status;
    assert.equal(run(), 0, 'the repo template passes');
    assert.equal(run('--template', empty), 1, 'a template with no registrations must fail');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GW7: every file a guard reads runs its gate', () => {
  const listed = [...read('scripts/coordination/liveness-predicate-guard.mjs').matchAll(/\{ file: '([^']+)'/g)].map((m) => m[1]).filter((f) => f.includes('/'));
  assert.ok(listed.length >= 7, `read ${listed.length} guarded files`);
  const trees = JSON.parse(/const TREES = (\[[^\]]*\])/.exec(read('scripts/coordination/lane-path-guard.mjs'))[1].replaceAll("'", '"'));
  const rows = [
    ...listed.map((f) => ['liveness-predicate', f]),
    ...trees.map((t) => ['lane-path', `${t}/x.md`]),
    ['hook-contract', '.claude/hooks/package.json'],
    ['hook-contract', 'scripts/hooks/trace-marker-check.mjs'],
  ];
  for (const [id, file] of rows) assert.ok(gatesFor([file]).some((g) => g.id === id), `${file} does not run ${id}`);
});

test('GW8: no guard step is switched off, and the lane-path baseline of CI is the one of the base branch', () => {
  const live = job('ratchets').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(live, /\|\| true|continue-on-error/);
  assert.match(live, /git show "\$\{BASE_SHA\}:scripts\/coordination\/lane-path-guard\.baseline\.json"/);
});

test('GW9: the lint runner says ENV when no venv holds the tool', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'guards-wire-'));
  try {
    cpSync(path.join(ROOT, 'scripts/ratchets/opc-lint-run.mjs'), path.join(dir, 'scripts', 'ratchets', 'opc-lint-run.mjs'), { recursive: true });
    mkdirSync(path.join(dir, 'opc'));
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'ratchets', 'opc-lint-run.mjs'), '--tool', 'ruff'], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ENV: no ruff in opc\/\.venv/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GW10: the lane-path baseline of a pull request may not grow, even when no path was added', () => {
  const live = job('ratchets').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(live, /node scripts\/ratchets\/baseline-no-growth\.mjs --base /);
  assert.match(live, /node scripts\/coordination\/lane-path-guard\.mjs\n/, 'the guard keeps the baseline of the checkout');
  assert.match(live, /git fetch --quiet --depth=1 origin "\$BASE_SHA"/);
  assert.match(live, /elif \[ "\$EVENT_NAME" = "pull_request" \]; then\n[^\n]*\n\s+exit 1/);
  const dir = mkdtempSync(path.join(tmpdir(), 'guards-wire-'));
  try {
    const file = (name, files) => {
      const p = path.join(dir, name);
      writeFileSync(p, JSON.stringify({ files }));
      return p;
    };
    const run = (base, own) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/ratchets/baseline-no-growth.mjs'), '--base', base, '--own', own], { encoding: 'utf8', windowsHide: true }).status;
    const base = file('base.json', { 'a.md': 2 });
    assert.equal(run(base, file('same.json', { 'a.md': 2 })), 0);
    assert.equal(run(base, file('less.json', {})), 0);
    assert.equal(run(base, file('higher.json', { 'a.md': 9 })), 1);
    assert.equal(run(base, file('new.json', { 'a.md': 2, 'b.md': 1 })), 1);
    assert.equal(run(base, path.join(dir, 'none.json')), 1, 'an unreadable baseline is not checked');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// GW11 (critic, card guards-wire-ci): the opc lint steps of coordination-db are pinned, not only named.
const step = (name) => {
  const from = workflow.indexOf(`- name: ${name}`);
  assert.ok(from >= 0, `no step "${name}"`);
  const rest = workflow.slice(from + 3);
  const next = rest.search(/^ {6}(?:- name:|# )/m);
  return (next < 0 ? workflow.slice(from) : workflow.slice(from, from + 3 + next)).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
};

test('GW11: the ruff and mypy steps compare with the base baseline, run on a baseline change, and are not switched off', () => {
  for (const [name, tool] of [['opc ruff ratchet', 'ruff'], ['opc mypy ratchet', 'mypy']]) {
    const live = step(name);
    assert.match(live, new RegExp(`git show "\\$\\{BASE_SHA\\}:scripts/ratchets/opc-${tool}-baseline\\.json"`), `${tool}: no base baseline read`);
    assert.match(live, new RegExp(`opc-lint-run\\.mjs --tool ${tool} "\\$\\{prev\\[@\\]\\}"`), `${tool}: --prev is not passed`);
    assert.match(live, /elif \[ "\$EVENT_NAME" = "pull_request" \]; then\n[^\n]*\n\s+exit 1/, `${tool}: a pull request with no base commit must fail`);
    assert.doesNotMatch(live, /\|\| true|continue-on-error/, `${tool}: switched off`);
  }
  assert.doesNotMatch(step('parser fixtures'), /\|\| true|continue-on-error/);
  const scope = /grep -zqE '([^']+)'/.exec(step('opc scope (opc, the opc ratchet or this workflow changed)'))[1];
  for (const file of ['scripts/ratchets/opc-lint-run.mjs', 'scripts/ratchets/opc-lint-ratchet.mjs', 'scripts/ratchets/opc-ruff-baseline.json', 'scripts/ratchets/opc-mypy-baseline.json']) {
    assert.ok(new RegExp(scope).test(file), `a change to ${file} does not start the opc lint steps`);
  }
});

test('GW12: the lint runner hands ruff the tracked files and the ratchet the same list', () => {
  const runner = read('scripts/ratchets/opc-lint-run.mjs');
  assert.match(runner, /ls-files/);
  assert.match(runner, /'--tracked'/);
});

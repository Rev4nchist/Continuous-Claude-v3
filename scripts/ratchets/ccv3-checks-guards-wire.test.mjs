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
    'node scripts/hooks/hook-contract-guard.mjs',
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

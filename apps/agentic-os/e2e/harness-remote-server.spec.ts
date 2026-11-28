import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

/**
 * The harness must refuse a non-local database SERVER before it creates anything (card agentic-os-redesign, phase A;
 * CodeRabbit CLI run 1 finding 3, seat ruling 2026-11-28 09:17).
 *
 * scripts/coordination/scratch-db.mjs `create` takes its server from CONTINUOUS_CLAUDE_DB_URL, then DATABASE_URL, then
 * OPC_POSTGRES_URL. It runs CREATE DATABASE and the migrations there. The harness used to check the local host only on the new
 * scratch url, AFTER create had run. With one of those variables naming another machine, a scratch database was made on it.
 *
 * The child run below sets the variable to a host that cannot resolve (the .invalid top level domain). A harness that checks
 * first exits at once with the refusal and never prints the create line. One that checks late tries to connect and fails
 * with a different message.
 *
 * Breaks when: the check of the effective server host moves after create, or is dropped.
 */
const HARNESS = join(dirname(fileURLToPath(import.meta.url)), 'harness', 'run-scratch.mjs');

/** A temp output folder per probe: a refusing run must never touch the saved log of a real run (CodeRabbit CLI run 2, harness-remote-server.spec.ts:25). */
function probe(variable: string, extra: string[] = []) {
  const out = mkdtempSync(join(tmpdir(), 'aos-harness-probe-'));
  const env: NodeJS.ProcessEnv = { ...process.env, AGENTIC_OS_E2E_OUT: out };
  for (const key of ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL']) delete env[key];
  env[variable] = 'postgresql://nobody:marker_value_91c4@db-host.invalid:5432/continuous_claude';
  const run = spawnSync(process.execPath, [HARNESS, ...extra, '--', 'e2e/readers-db.spec.ts'], { env, encoding: 'utf8', timeout: 25_000, windowsHide: true });
  return { run, out, output: `${run.stdout}\n${run.stderr}` };
}

for (const variable of ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL']) {
  test(`the harness refuses a non-local server named by ${variable}, before it creates a database`, () => {
    const { run, out, output } = probe(variable);
    try {
      expect(run.status, 'a remote server must stop the run').not.toBe(0);
      expect(output).toContain('refusing');
      expect(output).toContain('not local');
      expect(output, 'nothing may be created').not.toContain('creating scratch database');
      expect(output, 'the url is never printed').not.toContain('marker_value_91c4');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
}

test('a refusing run leaves the saved log of an earlier run alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aos-harness-log-'));
  const log = join(dir, 'last-run.txt');
  writeFileSync(log, 'EVIDENCE OF AN EARLIER RUN\n');
  const { run, out } = probe('CONTINUOUS_CLAUDE_DB_URL', ['--log', log]);
  try {
    expect(run.status, 'a remote server must stop the run').not.toBe(0);
    expect(readFileSync(log, 'utf8'), 'the refusal must not truncate the log of an earlier run').toBe('EVIDENCE OF AN EARLIER RUN\n');
  } finally {
    rmSync(out, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

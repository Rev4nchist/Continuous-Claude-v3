/**
 * The hooks vitest config keeps a slow setup step from failing a run under load (card hooks-vitest-load-timeouts).
 * Two pre-pr runs of guard-raw-text-backstop failed on load: the esbuild bundle in the R1 beforeAll
 * (destructive-command-guard.test.ts) took longer than the 10 s hook default and no row of the file ran.
 *   A1 a setup step that takes 11 s does not fail its file
 * The row runs a real vitest in a child process on a fixture whose beforeAll takes 11 s, with the hook time of the real
 * vitest.config.ts. A config that keeps the 10 s default fails it.
 * Not covered: the "[vitest-pool]: Timeout terminating forks worker" error of package-install-guard.test.ts. It comes from
 * teardownTimeout (vitest cli-api, default 10 s). A worker blocked for 11 s after its tests did not reproduce it (2026-12-11),
 * so teardownTimeout is raised from the source and the failing run, with no row of its own.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE_CONFIG = join(HOOKS_DIR, 'src', '__tests__', 'fixtures', 'vitest-load-timeouts', 'vitest.config.ts');

/** Run vitest on the fixture config for one fixture file. Resolves with the exit code and the last 20,000 output characters. */
function runFixture(file: string): Promise<{ code: number | null; output: string }> {
  const vitestBin = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('VITEST')) delete env[key];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [vitestBin, 'run', '--config', FIXTURE_CONFIG, file], { cwd: HOOKS_DIR, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString()).slice(-20_000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    // A child that outlives the row is stopped, so a hung run leaves no orphan. The row itself fails at 120 s.
    const killer = setTimeout(() => child.kill(), 100_000);
    child.on('error', (err) => {
      clearTimeout(killer);
      resolve({ code: null, output: `${output}\nspawn error: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(killer);
      resolve({ code, output });
    });
  });
}

describe('vitest load timeouts', () => {
  it('A1: a setup step that takes 11 s does not fail the file', async () => {
    const run = await runFixture('slow-hook.fixture-test.ts');
    expect(run.output).not.toMatch(/Hook timed out/);
    expect(run.code, run.output).toBe(0);
  }, 120_000);
});

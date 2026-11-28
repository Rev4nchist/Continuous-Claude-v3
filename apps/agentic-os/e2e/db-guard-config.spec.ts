import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

/**
 * End-to-end check of the real config (card agentic-os-redesign, phase A; seat ruling 2026-11-28 08:49).
 *
 * Runs `playwright test --list` on apps/agentic-os/playwright.config.ts in a child process, with the database variables
 * REMOVED from the child's environment while an .env.local file exists. That is the path that reached the live database:
 * Next reads .env.local when the variable is unset. The config must refuse before it lists a single test.
 *
 * Locally the real .env.local exists and is left alone. In CI it does not exist: the spec then writes a marker file that names the
 * live database name (no host secret) and removes it in a finally block, so the same scenario runs on Linux CI.
 *
 * Breaks when: the config stops calling the guard, the guard reads .env.local, or the refusal loses the word "scratch".
 */
const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_LOCAL = join(APP, '.env.local');

test('the config refuses to start with no scratch database url, even when .env.local exists', () => {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  const createdMarker = !existsSync(ENV_LOCAL);
  if (createdMarker) writeFileSync(ENV_LOCAL, 'AGENTIC_OS_DATABASE_URL=postgresql://nobody@127.0.0.1:5432/continuous_claude\n');
  try {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.AGENTIC_OS_DATABASE_URL;
    delete env.AGENTIC_OS_INDEXER_DATABASE_URL;
    const run = spawnSync(process.execPath, [cli, 'test', '--list', '--config', 'playwright.config.ts'], {
      cwd: APP,
      env,
      encoding: 'utf8',
      timeout: 50_000,
      windowsHide: true,
    });
    const output = `${run.stdout}\n${run.stderr}`;
    expect(run.status, 'a config with no scratch url must exit non-zero').not.toBe(0);
    expect(output).toContain('scratch');
    expect(output, 'the config must refuse before it lists any test').not.toContain('Listing tests');
  } finally {
    if (createdMarker) rmSync(ENV_LOCAL, { force: true });
  }
});

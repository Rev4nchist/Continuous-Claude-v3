import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

/**
 * Characterization of the Next env loader (card agentic-os-redesign, phase A; seat ruling 2026-11-28 08:49, point 2).
 *
 * The config passes the scratch url and an EMPTY indexer url to the dev server through webServer.env, and relies on the loader
 * (@next/env, the code `next dev` runs on start) to leave a variable alone that is already set, an empty string included. The
 * loader reads apps/agentic-os/.env.local, which holds the LIVE urls. If a Next upgrade changed this, a test run could be filled
 * from .env.local again, and the guard in front of it would not notice.
 *
 * The spec runs the real loader in a child process on a temp folder with a fixture .env.local (live-looking NAMES only, no
 * secret). It never reads the real .env.local. The third key is the CONTROL: it is unset in the child's environment and must
 * be filled from the file. Without the control the spec would pass if the loader did nothing at all.
 *
 * Breaks when: @next/env starts to override a set variable, starts to refill an empty one, or stops reading the file.
 */
const LIVE = 'postgresql://nobody@127.0.0.1:5432/continuous_claude';
const SCRATCH = 'postgresql://nobody@127.0.0.1:5432/lanes_pr1_ab12cd34';

const PROBE = `
const { loadEnvConfig } = require(process.argv[1]);
loadEnvConfig(process.argv[2], true, { info() {}, error() {} });
const name = (v) => (v === undefined ? '<undefined>' : v === '' ? '<empty>' : new URL(v).pathname);
console.log(JSON.stringify({
  app: name(process.env.AGENTIC_OS_DATABASE_URL),
  indexer: name(process.env.AGENTIC_OS_INDEXER_DATABASE_URL),
  control: process.env.AGENTIC_OS_LOADER_CONTROL,
}));
`;

test('a variable set in the environment is never filled from .env.local, an empty one included', () => {
  const loader = createRequire(import.meta.url).resolve('@next/env');
  const dir = mkdtempSync(join(tmpdir(), 'aos-next-env-'));
  try {
    writeFileSync(
      join(dir, '.env.local'),
      `AGENTIC_OS_DATABASE_URL=${LIVE}\nAGENTIC_OS_INDEXER_DATABASE_URL=${LIVE}\nAGENTIC_OS_LOADER_CONTROL=from_file\n`,
    );
    // NODE_ENV is fixed: with NODE_ENV=test inherited from the parent, Next skips .env.local and the control key would stay unset.
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development', AGENTIC_OS_DATABASE_URL: SCRATCH, AGENTIC_OS_INDEXER_DATABASE_URL: '' };
    delete env.AGENTIC_OS_LOADER_CONTROL;
    delete env.__NEXT_PROCESSED_ENV;
    const run = spawnSync(process.execPath, ['-e', PROBE, loader, dir], { env, encoding: 'utf8', timeout: 20_000, windowsHide: true });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({
      app: '/lanes_pr1_ab12cd34',
      indexer: '<empty>',
      control: 'from_file',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

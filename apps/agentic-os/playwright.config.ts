import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from '@playwright/test';

import { assertScratchDatabase } from './e2e/db-guard';

/**
 * READ-ONLY smoke check for Agentic OS. See e2e/smoke.spec.ts.
 *
 * It starts its OWN dev server on 127.0.0.1:3011 and never reuses one. A server a
 * stranger left on that port could be another build, another database or another
 * branch, and a green run against it would prove nothing. If the port is busy,
 * Playwright refuses to start and says so. Free the port and run again.
 *
 * The dashboard itself runs on 3010. This check uses 3011 and its own build
 * directory (.next-e2e), so it runs while the dashboard is open.
 *
 * @playwright/test comes from the repo root package.json, not from this app. Run
 * `npm ci` at the repo root before `npm run e2e`.
 *
 * The app needs AGENTIC_OS_DATABASE_URL, and for a test run it must name a SCRATCH
 * database on this machine. The url comes from the process environment only: this config
 * never falls back to apps/agentic-os/.env.local, which holds the LIVE url (card
 * agentic-os-redesign, phase A). The harness e2e/harness/run-scratch.mjs makes the
 * scratch database and passes its url; `npm run e2e` runs it. A run with no scratch url
 * fails here, before the dev server starts, with a message that says why.
 */
assertScratchDatabase(process.env);

const PORT = 3011;
const ORIGIN = `http://127.0.0.1:${PORT}`;

/**
 * Where the E2E server reads session state files (AGENTIC_OS_STATE_DIR). A temp dir, never
 * the real ~/.claude/state/agentic-os, so fixture files cannot mix with a live session's
 * snapshot. e2e/state-fixture.ts imports this constant, so the server and the specs
 * share one path. The specs empty the directory before and after every test.
 */
export const E2E_STATE_DIR = join(tmpdir(), 'agentic-os-e2e-state');
mkdirSync(E2E_STATE_DIR, { recursive: true });

/**
 * Where the E2E server reads session identity files (AGENTIC_OS_IDENTITY_DIR), one
 * `<sessionId>.json` per session, written by the hooks to ~/.claude/state/identity. A temp dir for
 * the same reason as E2E_STATE_DIR. e2e/state-fixture.ts imports this constant.
 */
export const E2E_IDENTITY_DIR = join(tmpdir(), 'agentic-os-e2e-identity');
mkdirSync(E2E_IDENTITY_DIR, { recursive: true });

/**
 * Where the E2E server reads the spend rollup (AGENTIC_OS_SPEND_DIR), one `<CDT day>.json` per day, written by
 * the later W4 task to ~/.claude/state/spend. A temp dir for the same reason as E2E_STATE_DIR.
 * e2e/state-fixture.ts imports this constant.
 */
export const E2E_SPEND_DIR = join(tmpdir(), 'agentic-os-e2e-spend');
mkdirSync(E2E_SPEND_DIR, { recursive: true });

/**
 * Where the E2E server reads the lane-dashboard export (AGENTIC_OS_LANE_DASH_DIR): flow.json and factory.json,
 * written by the lane-dashboard lane to ~/.claude/state/lane-dash. A temp dir for the same reason as E2E_STATE_DIR:
 * a test never reads or writes the real export. e2e/state-fixture.ts imports this constant.
 */
export const E2E_LANE_DASH_DIR = join(tmpdir(), 'agentic-os-e2e-lane-dash');
mkdirSync(E2E_LANE_DASH_DIR, { recursive: true });

/**
 * Where the E2E server reads the three inputs of the Waiting for you home (AGENTIC_OS_PAGES_DIR): facts.json (the output of
 * scripts/pages/collect-facts.mjs), today-notes.json and criteria.json. A temp dir for the same reason as E2E_STATE_DIR: a test
 * never runs the real collector and never reads the kept Finish Line criteria. e2e/state-fixture.ts imports this constant.
 */
export const E2E_PAGES_DIR = join(tmpdir(), 'agentic-os-e2e-pages');
mkdirSync(E2E_PAGES_DIR, { recursive: true });

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  // One worker: one dashboard, one shared database, and a dev server that compiles
  // each route on first hit.
  workers: 1,
  fullyParallel: false,
  // A stray test.only would turn this gate into "1 passed". Always forbid it.
  forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e-report.json' }]],
  outputDir: 'test-results/artifacts',
  use: {
    baseURL: ORIGIN,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // Phone width on the same engine. The mockup targets a phone-width Pane too.
    {
      name: 'phone',
      use: { browserName: 'chromium', viewport: { width: 390, height: 844 } },
    },
  ],
  webServer: {
    // The local Next by path, not `npx next`: on 2026-11-30 npx started the old global Next 15.1.7 (AppData/Roaming/npm) here, which cannot load
    // next.config.ts in a type:module package, so the server never started. The folder of the config file is the working directory.
    command: `node node_modules/next/dist/bin/next dev --port ${PORT} --hostname 127.0.0.1`,
    env: {
      // Set here, so Next never fills them from apps/agentic-os/.env.local (@next/env sets a key from a file only when the
      // key is undefined in the initial process.env; an empty string is defined). The indexer role has no use in a test run.
      AGENTIC_OS_DATABASE_URL: process.env.AGENTIC_OS_DATABASE_URL ?? '',
      AGENTIC_OS_INDEXER_DATABASE_URL: '',
      AGENTIC_OS_DIST_DIR: '.next-e2e',
      AGENTIC_OS_STATE_DIR: E2E_STATE_DIR,
      AGENTIC_OS_IDENTITY_DIR: E2E_IDENTITY_DIR,
      AGENTIC_OS_SPEND_DIR: E2E_SPEND_DIR,
      AGENTIC_OS_LANE_DASH_DIR: E2E_LANE_DASH_DIR,
      AGENTIC_OS_PAGES_DIR: E2E_PAGES_DIR,
      // The test-harness flag: only with it does the server honour AGENTIC_OS_COLLECT_SCRIPT (src/lib/collector-script.ts).
      AGENTIC_OS_E2E: '1',
      // card agentic-os-app-health: the auto-start word of the health strip, so no test spawns schtasks (src/server/sources/auto-start.ts).
      AGENTIC_OS_AUTOSTART_WORD: 'not set',
      // The collector the server runs when the pages folder holds no facts.json: a fake that waits as long as collector.json says
      // (e2e/fixtures/fake-collector.mjs), so no test ever runs the real collector.
      AGENTIC_OS_COLLECT_SCRIPT: fileURLToPath(new URL('./e2e/fixtures/fake-collector.mjs', import.meta.url)),
    },
    url: `${ORIGIN}/icon.svg`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});

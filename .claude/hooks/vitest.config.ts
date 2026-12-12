import { defineConfig } from 'vitest/config';
import { tmpdir } from 'os';
import { join } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    // A setup step (the esbuild bundle in a beforeAll) and a worker stop run slower under load, and the 10 s defaults failed two
    // pre-pr runs of guard-raw-text-backstop (card hooks-vitest-load-timeouts). A hang still fails: a stuck step waits 60 s, not forever.
    // vitest-load-timeouts.test.ts reads hookTimeout from this file by name, so keep the key and the number on one line.
    hookTimeout: 60_000,
    teardownTimeout: 60_000,
    // One run-owned temp folder for the whole run, removed at the end (src/__tests__/vitest-global-temp.ts).
    globalSetup: ['./src/__tests__/vitest-global-temp.ts'],
    // Keep test runs out of the live ~/.claude/logs/hooks.log (see shared/logger.ts).
    // CCV3_HOOK_TRACE=0 keeps a spawned built hook (dist-spawn tests) from writing trace rows
    // to the live ~/.claude/cache (src/lib/trace-boot.ts). A test that wants rows sets it itself.
    env: {
      CLAUDE_HOOK_LOG_FILE: join(tmpdir(), 'ccv3-hooks.test.log'),
      CCV3_HOOK_TRACE: '0',
    },
  },
});

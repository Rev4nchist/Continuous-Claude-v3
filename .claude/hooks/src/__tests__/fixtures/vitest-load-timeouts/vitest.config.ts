// Fixture config for vitest-load-timeouts.test.ts: one tiny file, run with the hook time of the REAL hooks config.
// The real config sits outside the tsc rootDir (src) and a .ts file cannot be imported at run time here, so its number is read from its text.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = dirname(fileURLToPath(import.meta.url));
const realText = readFileSync(join(here, '..', '..', '..', '..', 'vitest.config.ts'), 'utf8');

/** The number after `key:` in a line of the real config, or undefined when the real config does not set it (vitest keeps its 10 s default). */
function realNumber(key: string): number | undefined {
  const m = new RegExp(`^\\s*${key}:\\s*([0-9_]+)\\s*,`, 'm').exec(realText);
  return m ? Number(m[1].replace(/_/g, '')) : undefined;
}

const hookTimeout = realNumber('hookTimeout');

export default defineConfig({
  root: here,
  test: {
    include: ['*.fixture-test.ts'],
    testTimeout: 60_000,
    ...(hookTimeout === undefined ? {} : { hookTimeout }),
  },
});

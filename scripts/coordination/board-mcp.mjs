#!/usr/bin/env node
/** The stdio entry point. No environment file, database or guide reads on import. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { assertLocalHost, assertScratchUrl } from './scratch-db.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');

/** J10. Never fall back from a test to a developer address. Never expose a URL in a diagnostic. */
export function boardConfig(env = process.env, read = readFileSync) {
  const test = env.AGENTIC_OS_E2E === '1';
  try {
    const address = test
      ? env.AGENTIC_OS_DATABASE_URL
      : parseEnv(read(join(ROOT, 'apps', 'agentic-os', '.env.local'), 'utf8')).AGENTIC_OS_DATABASE_URL;
    const url = new URL(address);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) throw new Error();
    if (test) {
      assertScratchUrl(address);
      assertLocalHost(address);
      const options = url.searchParams.getAll('options');
      if (options.length !== 1 || options[0] !== '-c role=agentic_os_app') throw new Error();
    }
    return {
      address,
      idRoot: (test && env.AGENTIC_OS_LISTED_ID_ROOT) || ROOT,
      guidesDir: (test && env.BOARD_MCP_GUIDES_DIR) || join(HERE, 'board-mcp-skills'),
    };
  } catch {
    throw new Error('ENV: board read address missing or invalid');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stderr.write('ENV: board MCP server package is not ready\n');
  process.exitCode = 2;
}

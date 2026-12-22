#!/usr/bin/env node
/** The stdio entry point. No environment file, database or guide reads on import. */
import { randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { assertLocalHost, assertScratchUrl, dbNameOf, loadPg } from './scratch-db.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const offline = () => ({ ok: false, kind: 'error', rule: 'offline' });
let Reader;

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

/** One attempt. Disconnect also rolls back any transaction interrupted by a failure. */
async function attempt(address, read, connectionTimeoutMillis) {
  const client = new Reader({ connectionString: address, connectionTimeoutMillis });
  let failure;
  client.on('error', (error) => { failure ??= error; });
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query(
      "SELECT current_user = 'agentic_os_app' AND current_database() = $1 AS correct", [dbNameOf(address)]);
    if (!rows[0]?.correct) return offline();

    // A tool can turn a failed query into a fixed outcome. Keep the SQLSTATE for the
    // retry decision even then. The read only needs the query interface of board-read.
    const result = await read({
      async query(sql, params) {
        try { return await client.query(sql, params); }
        catch (error) { failure ??= error; throw error; }
      },
    });
    if (failure) throw failure;
    await client.query('COMMIT');
    return result;
  } finally {
    await client.end();
  }
}

/** J9. Pass boardConfig().address and a read-only callback returning a K6 outcome.
 * Resolve pg on first use. Keep no pool and hold no connection during the retry wait.
 */
export async function withBoardReader(address, read) {
  if (!dbNameOf(address)) return offline();
  const deadline = performance.now() + 5000;
  for (;;) {
    const left = deadline - performance.now();
    if (left <= 0) return { ok: false, kind: 'refused', rule: 'busy' };
    try {
      Reader ??= loadPg().Client;
      return await attempt(address, read, Math.min(2000, Math.ceil(left)));
    } catch (error) {
      if (error?.code !== '53300') return offline();
    }
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining > 0) await wait(Math.min(randomInt(100, 301), remaining));
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stderr.write('ENV: board MCP server package is not ready\n');
  process.exitCode = 2;
}

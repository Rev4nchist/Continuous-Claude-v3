#!/usr/bin/env node
/** The stdio entry point. No environment file, database or guide reads on import. */
import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { readIdList } from './board-mask.mjs';
import { assertLocalHost, assertScratchUrl, dbNameOf, loadPg } from './scratch-db.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const offline = () => ({ ok: false, kind: 'error', rule: 'offline' });
let Reader;

function homeAddress(test, env) {
  if (!test) return 'http://127.0.0.1:3010/api/home';
  const address = env.AGENTIC_OS_HOME_URL ?? 'http://127.0.0.1:1/api/home';
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/api\/home$/.exec(address);
  if (!match || match[1] === '3010' || Number(match[1]) > 65535) throw new Error();
  return address;
}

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
      homeUrl: homeAddress(test, env),
      idRoot: (test && env.AGENTIC_OS_LISTED_ID_ROOT) || ROOT,
      guidesDir: (test && env.BOARD_MCP_GUIDES_DIR) || join(HERE, 'board-mcp-skills'),
    };
  } catch {
    throw new Error('ENV: board read address missing or invalid');
  }
}

// pg waits for the peer to close. A stalled or failed close must not keep a
// reader slot or replace the original read outcome.
async function closeReader(client) {
  let timer;
  let ended = false;
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(false), 1000); });
    ended = await Promise.race([client.end().then(() => true), timeout]);
  } catch {
    // A synchronous throw and a rejected end both need the same forced close.
  } finally {
    clearTimeout(timer);
    if (!ended) client.connection.stream.destroy();
  }
}

// One connection per actual read. The tool can finish without asking for a database
// (bad list, cache hit). A failed query stays visible to the retry policy even
// when the caller has already translated its error to a fixed tool outcome.
async function attempt(address, read, connectionTimeoutMillis) {
  let client;
  let failure;
  async function open() {
    Reader ??= loadPg().Client;
    client = new Reader({
      connectionString: address, connectionTimeoutMillis,
      statement_timeout: 10000, query_timeout: 10000,
    });
    client.on('error', (error) => { failure ??= error; });
    try {
      await client.connect();
    } catch (error) {
      if (error.message === 'timeout expired' || error.code === 'ETIMEDOUT') error.connectTimeout = true;
      throw error;
    }
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows } = await client.query(
      "SELECT current_user = 'agentic_os_app' AND current_database() = $1 AS correct", [dbNameOf(address)]);
    if (!rows[0]?.correct) throw new Error('reader unavailable');
  }

  let ready;
  try {
    const result = await read({
      async query(sql, params) {
        try {
          ready ??= open();
          await ready;
          return await client.query(sql, params);
        } catch (error) {
          failure ??= error;
          // The mark lets a second call that shares this read hand the error to its own withBoardReader.
          throw Object.assign(error, { fromReader: true });
        }
      },
    });
    if (failure) throw failure;
    if (client) await client.query('COMMIT');
    return result;
  } finally {
    // Closing also rolls back an interrupted read.
    if (client) await closeReader(client);
  }
}

const busy = () => ({ ok: false, kind: 'refused', rule: 'busy' });
const waiting = new Set();
let active = 0;

// Transfer the slot directly to the oldest waiter. No connection exists in the queue.
function acquire() {
  if (active < 2) {
    active++;
    return true;
  }
  return new Promise((resolve) => {
    const admit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting.delete(admit);
      resolve(false);
    }, 15000);
    waiting.add(admit);
  });
}

function release() {
  const first = waiting.values().next().value;
  if (!first) active--;
  else {
    waiting.delete(first);
    first();
  }
}

export async function withBoardReader(address, read) {
  if (!dbNameOf(address)) return offline();
  if (!await acquire()) return busy();
  try {
    return await retryRead(address, read);
  } finally {
    release();
  }
}

/**
 * J9. Start the retry clock only after admission. Hold no connection between attempts.
 * Two failures are tried again: the connection limit, and a connect that timed out. A process that stood still
 * for 2 s sees a timeout too, although the answer of the database already waits.
 */
async function retryRead(address, read) {
  const deadline = performance.now() + 5000;
  let metLimit = false;
  for (;;) {
    const left = deadline - performance.now();
    if (left <= 0) return metLimit ? busy() : offline();
    try {
      return await attempt(address, read, Math.min(2000, Math.ceil(left)));
    } catch (error) {
      if (error?.code === '57014' || error?.message === 'Query read timeout') {
        return { ok: false, kind: 'error', rule: 'timeout' };
      }
      if (error?.code === '53300') metLimit = true;
      else if (!error?.connectTimeout) return offline();
    }
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining > 0) await wait(Math.min(randomInt(100, 301), remaining));
  }
}

function actorOf(args) {
  if (!args.length) return 'ext-anon';
  if (args.length !== 2 || args[0] !== '--actor' || !['ext-code', 'ext-desk', 'ext-t3cx', 'ext-anon'].includes(args[1])) {
    throw new Error('invalid actor');
  }
  return args[1];
}

// All consumers share the same list. Keep its identity while the contents are
// unchanged so a refresh cannot discard a pending board read or a guide scan.
function idGetter(root) {
  // A temporarily missing file must never remove protection, even across a failed refresh.
  const known = new Set();
  let until = 0;
  let ids = null;
  return () => {
    const now = performance.now();
    if (now >= until) {
      until = now + 5000;
      try {
        for (const id of readIdList(root)) known.add(id);
        if (known.size !== ids?.length) ids = [...known];
      } catch {
        ids = null;
      }
    }
    return ids;
  };
}

export async function main() {
  try {
    const actor = actorOf(process.argv.slice(2));
    const config = boardConfig();
    const session = process.env.CLAUDE_CODE_SESSION_ID;
    const origin = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(session) ? session : randomUUID();
    const getIds = idGetter(config.idRoot);
    // Import here so an incomplete installation also gives one fixed ENV line.
    const { serveBoard } = await import('./board-mcp-tools.mjs');
    await serveBoard({ config, actor, origin, getIds, withBoardReader });
  } catch {
    process.stderr.write('ENV: board MCP could not start\n');
    process.exitCode = 2;
  }
}

// The home shim calls main explicitly. Resolve junctions and drive case for a direct start.
function directStart() {
  try { return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url)); }
  catch { return false; }
}
if (directStart()) await main();

import { expect, test } from '@playwright/test';

/**
 * Card app-home-one-db-pool. The live app showed "No lane held" for sessions that hold a lane: each server bundle of a production
 * build loads src/db/index.ts for itself and made its own pool of 8, and the app's database user may hold 10 connections. One
 * process keeps one pool, in production too. Nothing connects here: a pool opens a connection only at its first query.
 *
 * Ways it can fail:
 *   P1 in production the pool is not kept on the process, so the next bundle makes a second one
 */
test('P1 in production the pool is kept for the whole process, so a second bundle reuses it', async () => {
  const env = process.env as Record<string, string | undefined>;
  const before = { url: env.AGENTIC_OS_DATABASE_URL, mode: env.NODE_ENV };
  env.AGENTIC_OS_DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/none';
  env.NODE_ENV = 'production';
  try {
    const { db } = await import('../src/db/index');
    const kept = (globalThis as { __agenticOsPool?: unknown }).__agenticOsPool;
    expect(kept).toBe((db as unknown as { $client: unknown }).$client);
  } finally {
    if (before.url === undefined) delete env.AGENTIC_OS_DATABASE_URL;
    else env.AGENTIC_OS_DATABASE_URL = before.url;
    if (before.mode === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = before.mode;
  }
});

import { type AddressInfo, createServer, type Socket } from 'node:net';

import { expect, test } from '@playwright/test';
import type { Pool } from 'pg';

/**
 * Card app-home-one-db-pool. The live app showed "No lane held" for sessions that hold a lane: each server bundle of a production
 * build loads src/db/index.ts for itself and made its own pool of 8, and the app's database user may hold 10 connections. One
 * process keeps one pool, in production too. A pool opens a connection only at its first query: P1 and P2 connect to
 * nothing, P3 to a small server of its own.
 *
 * Ways it can fail:
 *   P1 in production the pool is not kept on the process, so the next bundle makes a second one
 *   P2 a connection breaks while no read uses it (a restart of Postgres): with no listener the error is uncaught, and Next logs
 *      all of it, with the host and the user
 *   P3 more reads at one time than connections, on a full computer: a read that waits for its turn fails, or a read that gets no answer
 *      keeps its connection
 */
async function loadDb() {
  const env = process.env as Record<string, string | undefined>;
  const before = { url: env.AGENTIC_OS_DATABASE_URL, mode: env.NODE_ENV };
  env.AGENTIC_OS_DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/none';
  env.NODE_ENV = 'production';
  try {
    return (await import('../src/db/index')).db as unknown as { $client: Pool };
  } finally {
    if (before.url === undefined) delete env.AGENTIC_OS_DATABASE_URL;
    else env.AGENTIC_OS_DATABASE_URL = before.url;
    if (before.mode === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = before.mode;
  }
}

test('P1 in production the pool is kept for the whole process, so a second bundle reuses it', async () => {
  const { $client } = await loadDb();
  expect((globalThis as { __agenticOsPool?: unknown }).__agenticOsPool).toBe($client);
});

test('P2 a connection that breaks while no read uses it is one line in the log, without the text of the error', async () => {
  // Breaks when the pool has no 'error' listener (the error is thrown then), or when the line holds the text of the error: it can name the host and the user.
  const { $client } = await loadDb();
  const lines: string[] = [];
  const kept = console.error;
  console.error = (...parts: unknown[]) => void lines.push(parts.join(' '));
  try {
    $client.emit('error', Object.assign(new Error('made-up-user at made-up-host is gone'), { code: '57P01' }), {});
  } finally {
    console.error = kept;
  }
  expect(lines).toEqual(['an idle database connection broke: 57P01']);
});

/** One message of Postgres: its letter, its length, its content. */
function message(letter: string, content: Buffer | string): Buffer {
  const body = Buffer.from(content);
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + 4);
  return Buffer.concat([Buffer.from(letter), length, body]);
}

/** A small Postgres. It lets everybody in, answers a read after `lateMs`, and never answers one with the word NEVER. */
async function slowPostgres(lateMs: number) {
  const sockets = new Set<Socket>();
  const free = message('Z', 'I');
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write(Buffer.concat([message('R', Buffer.alloc(4)), free]));
      socket.on('data', (data) => {
        const text = data.toString('latin1');
        if (!text.startsWith('Q') || text.includes('NEVER')) return;
        setTimeout(() => socket.write(Buffer.concat([message('C', 'SELECT 0\0'), free])), lateMs);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return { url: `postgresql://nobody@127.0.0.1:${(server.address() as AddressInfo).port}/none`, close };
}

test('P3 a read that waits for a free connection gets its answer, and a read with no answer gives its connection back', async () => {
  // Breaks when the wait for a free connection is shorter than a slow read (three reads fail with "timeout exceeded when trying to connect"),
  // or when a read has no time limit in the app (this test then runs into its own limit). It takes 12 s: these are the real limits of the pool.
  const { $client } = await loadDb();
  const server = await slowPostgres(6_000);
  $client.options.connectionString = server.url;
  try {
    const read = (text: string) => $client.query(text).then(() => 'answer', (error: Error) => error.message);
    const all = await Promise.all([read('SELECT NEVER'), ...Array.from({ length: 6 }, () => read('SELECT 1'))]);
    expect(all).toEqual(['Query read timeout', ...Array<string>(6).fill('answer')]);
    expect($client.totalCount, 'the connection with no answer is gone').toBe(3);
  } finally {
    server.close();
  }
});

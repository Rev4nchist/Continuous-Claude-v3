/**
 * session-start-docker: the database port is checked before any Docker command.
 *
 * Runs the built hook. A fake `docker` first on PATH logs every call, so no
 * real Docker command runs. The listener stands in for PostgreSQL: it answers
 * the 8 byte SSLRequest with one byte.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'fs';
import { createServer, type Server, type Socket } from 'net';
import { tmpdir } from 'os';
import { join, delimiter, dirname } from 'path';
import { fileURLToPath } from 'url';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'session-start-docker.mjs');

const dirs: string[] = [];
const servers: Server[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  sockets.splice(0).forEach(s => s.destroy());
  await Promise.all(servers.splice(0).map(s => new Promise(done => s.close(done))));
  dirs.splice(0).forEach(d => rmSync(d, { recursive: true, force: true }));
});

/** A listener on a free port. `reply` null means it accepts and says nothing. */
async function listen(reply: string | null): Promise<number> {
  const server = createServer(socket => {
    sockets.push(socket);
    socket.on('error', () => {});
    socket.once('data', () => { if (reply !== null) socket.write(reply); });
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return (server.address() as { port: number }).port;
}

/** A port that nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise(done => server.close(done));
  return port;
}

/** Run the built hook. Async spawn: the listener lives in this process and must be able to answer. */
async function run(port: number, dockerUp = true): Promise<{ out: unknown; calls: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'docker-port-'));
  dirs.push(dir);
  const log = join(dir, 'docker.log');
  const fake = join(dir, 'fake-docker.cjs');
  writeFileSync(fake, [
    "const fs = require('fs');",
    'const cmd = process.argv[2];',
    `fs.appendFileSync(${JSON.stringify(log)}, cmd + '\\n');`,
    dockerUp ? "if (cmd === 'ps') console.log('continuous-claude-postgres');" : 'process.exit(1);',
  ].join('\n'));
  writeFileSync(join(dir, 'docker.cmd'), `@"${process.execPath}" "${fake}" %*\r\n`);
  writeFileSync(join(dir, 'docker'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(join(dir, 'docker'), 0o755);

  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, USERPROFILE: dir, POSTGRES_PORT: String(port) };
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${dir}${delimiter}${env[pathKey] ?? ''}`;

  const child = spawn(process.execPath, [HOOK], { env, cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end(JSON.stringify({ session_id: 'port-test', source: 'startup', cwd: dir }));
  await new Promise(done => child.on('close', done));
  const calls = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n') : [];
  return { out: JSON.parse(stdout), calls };
}

describe('session-start-docker port check', () => {
  it('runs no docker command when the database answers', async () => {
    const { out, calls } = await run(await listen('N'));
    expect(out).toEqual({ result: 'continue' });
    expect(calls).toEqual([]);
  });

  it('takes the path of today when the port is closed', async () => {
    const { out, calls } = await run(await closedPort());
    expect(out).toEqual({ result: 'continue' });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('keeps the text of today when the port is closed and Docker is down', async () => {
    const { out, calls } = await run(await closedPort(), false);
    expect(JSON.stringify(out)).toContain('Docker not available - memory system will use SQLite fallback');
    expect(calls).toEqual(['info']);
  });

  it('takes the path of today when the port answers but is no database', async () => {
    const { calls } = await run(await listen('HTTP/1.1 400 Bad Request\r\n\r\n'));
    expect(calls).toEqual(['info', 'ps']);
  });

  it('takes the path of today when the port accepts and says nothing', async () => {
    const { calls } = await run(await listen(null));
    expect(calls).toEqual(['info', 'ps']);
  });
});

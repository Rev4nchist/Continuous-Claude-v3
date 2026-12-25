/**
 * session-start-docker: the database of the address variables is asked before any Docker command.
 *
 * Runs the built hook. A fake `docker` first on PATH logs every call, so no
 * real Docker command runs. The listener stands in for PostgreSQL: it answers
 * the 8 byte SSLRequest with one byte.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'fs';
import { connect, createServer, type Server, type Socket } from 'net';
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
async function listen(reply: string | null, host = '127.0.0.1', on = 0): Promise<number> {
  const server = createServer(socket => {
    sockets.push(socket);
    socket.on('error', () => {});
    socket.once('data', () => { if (reply !== null) socket.write(reply); });
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(on, host, done));
  return (server.address() as { port: number }).port;
}

/** True when something already listens on the port. */
const taken = (port: number) => new Promise<boolean>(done => {
  const socket = connect(port, '127.0.0.1', () => { socket.destroy(); done(true); });
  socket.once('error', () => done(false));
});

/** A port that nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise(done => server.close(done));
  return port;
}

const ADDRESS_VARS = ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL', 'AGENTICA_POSTGRES_URL', 'POSTGRES_PORT'];

const address = (port: number, host = '127.0.0.1') => `postgresql://claude@${host}:${port}/continuous_claude`;

/** Run the built hook with only the given address variables. Async spawn: the listener lives in this process and must be able to answer. */
async function run(vars: Record<string, string>, dockerUp = true): Promise<{ out: unknown; calls: string[] }> {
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

  const env: NodeJS.ProcessEnv = { ...process.env };
  Object.keys(env).filter(k => ADDRESS_VARS.includes(k.toUpperCase())).forEach(k => delete env[k]);
  Object.assign(env, { HOME: dir, USERPROFILE: dir }, vars);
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
    const { out, calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await listen('N')) });
    expect(out).toEqual({ result: 'continue' });
    expect(calls).toEqual([]);
  });

  it('takes the path of today when the port is closed', async () => {
    const { out, calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await closedPort()) });
    expect(out).toEqual({ result: 'continue' });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('keeps the text of today when the port is closed and Docker is down', async () => {
    const { out, calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await closedPort()) }, false);
    expect(JSON.stringify(out)).toContain('Docker not available - memory system will use SQLite fallback');
    expect(calls).toEqual(['info']);
  });

  it('takes the path of today when the port answers but is no database', async () => {
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await listen('HTTP/1.1 400 Bad Request\r\n\r\n')) });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('takes the path of today when the port accepts and says nothing', async () => {
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await listen(null)) });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs the docker commands when another PostgreSQL answers but the address names a closed port', async () => {
    const { calls } = await run({ POSTGRES_PORT: String(await listen('N')), CONTINUOUS_CLAUDE_DB_URL: address(await closedPort()) });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs the docker commands when no address is set', async () => {
    const { calls } = await run({ POSTGRES_PORT: String(await listen('N')) });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs the docker commands when the address names another host', async () => {
    const port = await listen('N');
    const { calls } = await run({ POSTGRES_PORT: String(port), CONTINUOUS_CLAUDE_DB_URL: address(port, 'db.example.invalid') });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs no docker command when all four variables name the same database', async () => {
    const url = address(await listen('N'));
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: url, DATABASE_URL: url, OPC_POSTGRES_URL: url, AGENTICA_POSTGRES_URL: url });
    expect(calls).toEqual([]);
  });

  it.each(['DATABASE_URL', 'AGENTICA_POSTGRES_URL'])('runs the docker commands when %s names another local port', async name => {
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await listen('N')), [name]: address(await closedPort()) });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs the docker commands when a second variable cannot be read', async () => {
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await listen('N')), DATABASE_URL: 'host=localhost dbname=x' });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs the docker commands when the first variable is remote and the second is local', async () => {
    const port = await listen('N');
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(port, 'db.example.invalid'), DATABASE_URL: address(port) });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('runs the docker commands when the query names another host', async () => {
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: `${address(await listen('N'))}?host=db.example.invalid` });
    expect(calls).toEqual(['info', 'ps']);
  });

  it('asks an address on [::1]', async () => {
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: address(await listen('N', '::1'), '[::1]') });
    expect(calls).toEqual([]);
  });

  it('reads an address without a port as 5432', async () => {
    // A machine with a real database on 5432 answers there itself.
    if (!(await taken(5432))) await listen('N', '127.0.0.1', 5432);
    const { calls } = await run({ CONTINUOUS_CLAUDE_DB_URL: 'postgresql://claude@127.0.0.1/continuous_claude' });
    expect(calls).toEqual([]);
  });
});

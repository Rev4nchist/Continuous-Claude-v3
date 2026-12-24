/**
 * SessionStart Hook - Ensures the PostgreSQL Docker container is running.
 *
 * This hook:
 * 1. Asks the local database that the address variables name. An answer ends the hook.
 * 2. Else checks if the continuous-claude-postgres container is running
 * 3. If not, starts it (docker start, or docker compose when it does not exist)
 * 4. Waits for it to be healthy before continuing
 *
 * Part of the memory system infrastructure.
 */

import { execSync, spawn } from 'child_process';
import { readFileSync, existsSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { connect } from 'net';
import type { SessionStartInput, HookOutput } from './shared/types.js';
import { isCompactSource } from './shared/session-source.js';
import { isEngineHost } from './shared/engine-host.js';
import { DB_URL_VARS } from './shared/db-url-vars.js';

/**
 * Async sleep using setTimeout (non-blocking)
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const CONTAINER_NAME = 'continuous-claude-postgres';
const DOCKER_DIR = join(homedir(), '.claude', 'docker');
const MAX_WAIT_SECONDS = 10;  // Reduced from 30 to prevent timeout race with hook timeout
const MAX_RETRIES = 2;

/**
 * Check if Docker is available
 */
function isDockerAvailable(): boolean {
  try {
    execSync('docker info', { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if the container is running
 */
function isContainerRunning(): boolean {
  try {
    const result = execSync(`docker ps --filter "name=${CONTAINER_NAME}" --format "{{.Names}}"`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return result.trim() === CONTAINER_NAME;
  } catch {
    return false;
  }
}

/**
 * Check if container exists (running or stopped)
 */
function containerExists(): boolean {
  try {
    const result = execSync(`docker ps -a --filter "name=${CONTAINER_NAME}" --format "{{.Names}}"`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe']
    });
    return result.trim() === CONTAINER_NAME;
  } catch {
    return false;
  }
}

/**
 * Start the container
 */
function startContainer(): { success: boolean; message: string } {
  try {
    if (containerExists()) {
      // Container exists, just start it
      execSync(`docker start ${CONTAINER_NAME}`, {
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 10000
      });
      return { success: true, message: 'Container started' };
    } else {
      // Container doesn't exist, use docker compose
      execSync('docker compose up -d', {
        cwd: DOCKER_DIR,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 60000
      });
      return { success: true, message: 'Container created and started' };
    }
  } catch (err) {
    const error = err as Error;
    return { success: false, message: error.message };
  }
}

/**
 * Wait for container to be healthy (async, non-blocking)
 * Returns true if container becomes healthy, false on timeout
 */
async function waitForHealthy(): Promise<boolean> {
  const startTime = Date.now();
  const maxWaitMs = MAX_WAIT_SECONDS * 1000;

  while (Date.now() - startTime < maxWaitMs) {
    try {
      const result = execSync(
        `docker inspect --format="{{.State.Health.Status}}" ${CONTAINER_NAME}`,
        { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 3000 }
      );
      if (result.trim() === 'healthy') {
        return true;
      }
    } catch {
      // If container is running but health check fails, assume it's ready
      if (isContainerRunning()) {
        await sleep(1000);
        return true;
      }
    }
    await sleep(500);  // Reduced from 1000 for faster iteration
  }
  return false;
}

/**
 * Start container with retry logic
 */
async function startContainerWithRetry(): Promise<{ success: boolean; message: string }> {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const startResult = startContainer();
    if (!startResult.success) {
      if (attempt < MAX_RETRIES) {
        await sleep(1000);  // Wait before retry
        continue;
      }
      return startResult;
    }

    const healthy = await waitForHealthy();
    if (healthy) {
      return { success: true, message: startResult.message };
    }

    // If not healthy but running, still consider it a success
    if (isContainerRunning()) {
      return { success: true, message: 'Container running (health check pending)' };
    }

    if (attempt < MAX_RETRIES) {
      await sleep(1000);  // Wait before retry
    }
  }

  return { success: false, message: `Failed after ${MAX_RETRIES} attempts` };
}

const PORT_LIMIT_MS = 500;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

// The hooks read DB_URL_VARS. opc (postgres_pool.py URL_VARS) reads one more name, in another order.
const ASKED_URL_VARS = [...DB_URL_VARS, 'AGENTICA_POSTGRES_URL'];

type Target = { host: string; port: number };

/** The local host and port of one address; null when it is remote or cannot be read. */
function localTarget(value: string): Target | null {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    // A host or port in the query overrides the address part: not judged here.
    if (!LOCAL_HOSTS.includes(host) || url.searchParams.has('host') || url.searchParams.has('port')) return null;
    return { host, port: Number(url.port || 5432) };
  } catch {
    return null;
  }
}

/**
 * The database on this machine that every set address variable names; else null, so no reader of
 * another address loses the Docker check. The port is never guessed from anything but an address.
 */
function localDatabase(): Target | null {
  const values = ASKED_URL_VARS.map(name => process.env[name]?.trim()).filter((v): v is string => Boolean(v));
  const targets = values.map(localTarget);
  const [first] = targets;
  if (!first) return null;
  return targets.every(t => t?.host === first.host && t.port === first.port) ? first : null;
}

/** True when the PostgreSQL of the address answers: an SSLRequest gets one byte, S or N. */
function databaseAnswers(): Promise<boolean> {
  const target = localDatabase();
  if (!target) return Promise.resolve(false);
  return new Promise(resolve => {
    const socket = connect(target, () => socket.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
    const done = (answer: boolean) => { clearTimeout(timer); socket.destroy(); resolve(answer); };
    const timer = setTimeout(() => done(false), PORT_LIMIT_MS);
    socket.once('data', data => done(data.length === 1 && (data[0] === 0x53 || data[0] === 0x4e)));
    socket.once('error', () => done(false));
    socket.once('close', () => done(false));
  });
}

/**
 * Print a context output. Under cursor-agent (the review engine) print the neutral output instead:
 * SessionStart text can reach the review model (seat ruling, Tier B). The docker work above still
 * runs; only the text is dropped.
 */
function printContext(input: SessionStartInput, output: HookOutput): void {
  console.log(JSON.stringify(isEngineHost(input) ? { result: 'continue' } : output));
}

/**
 * Main entry point
 */
export async function main(): Promise<void> {
  let input: SessionStartInput;
  try {
    const stdinContent = readFileSync(0, 'utf-8');
    input = JSON.parse(stdinContent) as SessionStartInput;
  } catch {
    console.log(JSON.stringify({ result: 'continue' }));
    return;
  }

  // After /compact the container is already up from this session's start: do nothing.
  if (isCompactSource(input.source)) {
    console.log(JSON.stringify({ result: 'continue' }));
    return;
  }

  // Guard: Skip Docker operations in ~/.claude (infrastructure directory)
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const cwd = input.cwd || process.cwd();
  if (homeDir) {
    const claudeDir = homeDir.replace(/\\/g, '/') + '/.claude';
    const normalizedCwd = cwd.replace(/\\/g, '/');
    if (normalizedCwd === claudeDir || normalizedCwd.endsWith('/.claude')) {
      console.log(JSON.stringify({ result: 'continue' }));
      return;
    }
  }

  // The database answers: no Docker command is needed.
  if (await databaseAnswers()) {
    console.log(JSON.stringify({ result: 'continue' }));
    return;
  }

  // Check if Docker is available
  if (!isDockerAvailable()) {
    const output: HookOutput = {
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'Docker not available - memory system will use SQLite fallback' }
    };
    printContext(input, output);
    return;
  }

  // Check if container is already running
  if (isContainerRunning()) {
    console.log(JSON.stringify({ result: 'continue' }));
    return;
  }

  // Try to start the container with retry logic
  const startResult = await startContainerWithRetry();
  if (!startResult.success) {
    const output: HookOutput = {
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `Failed to start PostgreSQL container: ${startResult.message}. Memory system will use SQLite fallback.` }
    };
    printContext(input, output);
    return;
  }

  // Success - container is running (startContainerWithRetry includes health check)
  const output: HookOutput = {
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: startResult.message || 'PostgreSQL memory container started' }
  };
  printContext(input, output);
}

// Run main if this is the entry point
main().catch(() => {
  console.log(JSON.stringify({ result: 'continue' }));
});

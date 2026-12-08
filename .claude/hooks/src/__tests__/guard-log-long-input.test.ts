/**
 * guard-log on very long input (card guard-long-input-timeout).
 *
 * A guard logs the command before it answers. The secret masks ran over the whole text, so a long run of one
 * character took seconds, the hook passed its 10 s timeout, and a timed-out PreToolUse hook does not block the call.
 *
 * Ways it can fail (one row each):
 *  1. A long input of any family makes a log field slow (command, reason, error, cwd).
 *  2. A faster log leaks: a secret that crosses the cut of the input shows its head in the log.
 *  3. The built package guard still answers late on the input that showed the defect.
 *  4. A repeated secret name makes the name mask backtrack inside the cut (card guard-mask-linear).
 *  5. The faster name mask masks less, or more, than before.
 *  6. The decision-gate deny path masks the whole text, or its bound hides a listed id from the scan.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandHead, logGuardDecision, logGuardError, maskSecrets } from '../shared/guard-log.js';
import { denyCommandHead } from '../decision-gate.js';

// Joined at run time, so no secret-looking literal sits in this file.
const j = (...parts: string[]): string => parts.join('');
const PW = j('hun', 'ter2');
const TOKEN = j('gh', 'p_', 'AB12CD34EF56GH78IJ90KL12');
/** Today's cost on these inputs is seconds; a bounded read takes milliseconds. */
const FAST_MS = 1000;

const timed = (run: () => void): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

describe('a long input does not make the log slow', () => {
  it.each<[string, string]>([
    ['one long word', 'A'.repeat(40_000)],
    ['a long run of hyphens', '-'.repeat(40_000)],
    ['a hyphen chain with no digit', 'a-'.repeat(20_000)],
    ['a dot chain', 'a.'.repeat(20_000)],
    ['many mysql words on one line', 'mysql '.repeat(7_000)],
  ])('commandHead: %s', (_name, command) => {
    expect(timed(() => commandHead(command))).toBeLessThan(FAST_MS);
  }, 60_000);

  it('reason, cwd and the error message are bounded too', () => {
    const dir = mkdtempSync(join(tmpdir(), 'glog-long-'));
    const env = { CCV3_GUARD_DECISIONS_LOG: join(dir, 'g.jsonl') };
    const long = 'A'.repeat(40_000);
    try {
      expect(timed(() => logGuardDecision('t', { tool_name: 'Bash', cwd: long }, 'ask', long, { env }))).toBeLessThan(FAST_MS);
      expect(timed(() => logGuardError('t', new Error(long), { env }))).toBeLessThan(FAST_MS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('a secret that crosses the input cut stays out of the head', () => {
  // The filler is masked to a few characters, so text near the cut moves into the 80 characters of the head.
  const filler = (n: number): string => `token=${'a'.repeat(n)} `;
  it.each<[string, string, string]>([
    ['a quoted value that stays open at the cut', `password="${`${PW} `.repeat(1000)}"`, PW],
    ['a quoted value after a filler that shrinks', `${filler(4000)}password="${`${PW} `.repeat(100)}"`, PW],
    ['a URL password cut before its @', `${filler(4050)}u https://usr:${PW}${'z'.repeat(100)}@h.example/x`, PW],
    ['a bare token cut in the middle', `${filler(4070)}${TOKEN}${TOKEN}`, TOKEN.slice(0, 8)],
  ])('%s', (_name, command, secret) => {
    expect(commandHead(command)).not.toContain(secret);
  }, 60_000);

  it('a short command reads as before', () => {
    expect(commandHead(`curl -u usr:${PW} https://h.example`)).toBe('curl -u usr:*** https://h.example');
  });
});

describe('a repeated secret name does not make the name mask slow', () => {
  // Each row is at most 4096 characters, so the cut does not run and the mask reads every character.
  it.each<[string, string]>([
    ['key repeated', 'key'.repeat(1365)],
    ['key. repeated', 'key.'.repeat(1024)],
    ['--key repeated', '--key'.repeat(819)],
    ['xkeyx repeated', 'xkeyx'.repeat(819)],
    ['a hyphen then key repeated', `-${'key'.repeat(1364)}`],
  ])('%s', (_name, command) => {
    expect(timed(() => commandHead(command))).toBeLessThan(FAST_MS);
  }, 60_000);

  // Some callers give maskSecrets a whole command, so the name masks must be linear and not only small under the cut.
  // The digit that ends the second row lets the long-run mask take the whole run at once: the name masks are what is timed.
  it.each<[string, string]>([
    ['100,000 characters of key.', 'key.'.repeat(25_000)],
    ['100,000 characters of -key and a digit', `${'-key'.repeat(25_000)}1`],
  ])('maskSecrets: %s', (_name, text) => {
    expect(timed(() => maskSecrets(text))).toBeLessThan(FAST_MS);
  }, 60_000);
});

describe('the name mask masks what it masked before', () => {
  it.each<[string, string, string]>([
    ['a second name inside the value of a plain one', `foo=token=${PW}`, 'foo=token=***'],
    ['a second flag that follows a plain one', `a-b x-token ${PW}`, 'a-b x-token ***'],
    ['a name right after a quoted value',`a="x"token=${PW}`, 'a="x"token=***'],
    ['a name with dots and a hyphen', `my-app.api_key: ${PW}`, 'my-app.api_key: ***'],
    ['a hyphen inside the run, then the name', `run my-api.key ${PW}`, 'run my-api.key ***'],
    ['a flag', `run --client-secret ${PW}`, 'run --client-secret ***'],
    ['no hyphen and no equals sign', 'run apikey value', 'run apikey value'],
    ['the name before the only hyphen', 'run key-name value', 'run key-name value'],
  ])('%s', (_name, text, out) => {
    expect(maskSecrets(text)).toBe(out);
  });
});

describe('the decision-gate deny path masks a bounded text', () => {
  const LISTED = '12345678'; // a made-up listed id of eight digits
  const deps = { holdoutIds: () => [LISTED] } as unknown as Parameters<typeof denyCommandHead>[1];
  const head = (command: string): string | undefined =>
    denyCommandHead({ tool_name: 'Bash', tool_input: { command }, cwd: tmpdir() } as Parameters<typeof denyCommandHead>[0], deps);

  it('a long command gives at most the cut', () => {
    const out = head(`git status ${'word '.repeat(8_000)}`)!;
    expect(out.startsWith('git status')).toBe(true);
    expect(out.length).toBeLessThan(4_200);
  }, 60_000);

  it('a listed id after the cut still removes the head', () => {
    expect(head(`git status ${'word '.repeat(8_000)}${LISTED}`)).toBeUndefined();
  }, 60_000);
});

describe('the built package guard answers fast on the input that showed the defect', () => {
  const DIST = fileURLToPath(new URL('../../dist/package-install-guard.mjs', import.meta.url));
  const STUB = fileURLToPath(new URL('./package-guard-net-stub.cjs', import.meta.url));
  const LONG = 'A'.repeat(40_000);
  const encoded = Buffer.from('Get-Date', 'utf16le').toString('base64');

  it('asks in under 2 s, under the 10 s hook timeout', () => {
    const home = mkdtempSync(join(tmpdir(), 'glog-hook-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env, CCV3_GUARD_DECISIONS_LOG: join(home, 'g.jsonl'), CCV3_GUARD_RC_HOME: home,
      APPDATA: join(home, 'AppData'), CLAUDE_AGENT_ID: '', CI: '',
    };
    delete env.VITEST;
    delete env.VITEST_WORKER_ID;
    const command = `cat <<${LONG}\nx\n${LONG}\npwsh -enc ${encoded}`;
    let stdout = '';
    try {
      const ms = timed(() => {
        stdout = spawnSync(process.execPath, ['-r', STUB, DIST], {
          input: JSON.stringify({ session_id: 'test-session', tool_name: 'Bash', tool_input: { command }, cwd: home }),
          encoding: 'utf8', timeout: 90_000, env, cwd: home,
        }).stdout;
      });
      expect(JSON.parse(stdout.trim().split('\n').pop()!).hookSpecificOutput.permissionDecision).toBe('ask');
      expect(readFileSync(env.CCV3_GUARD_DECISIONS_LOG!, 'utf8').length).toBeLessThan(2000);
      expect(ms).toBeLessThan(2000);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 120_000);
});

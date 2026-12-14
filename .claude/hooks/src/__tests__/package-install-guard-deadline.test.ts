/**
 * install-guard-local-first. Claude Code cancels a PreToolUse hook that passes its registered limit and then RUNS the
 * command, so a late verdict is no verdict. These rows feed the BUILT hook a payload, answer its registry and OSV calls
 * from a slow local server, and time the process from outside, start to exit.
 *
 * A preload sends every https call of the hook to the local server and refuses any other form, so no row reaches a real
 * registry.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { checkMaliciousPackage, DEADLINE_MS, publishDateFromRegistryJson, resetBlocklistForTest } from '../package-install-guard.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILT = process.env.PACKAGE_GUARD_BUNDLE || join(HERE, '..', '..', 'dist', 'package-install-guard.mjs');
/** The built hook reads the list beside its own file, so the rows run a copy of the bundle beside a fixed list. */
const LIST = {
  npm: { 'zzfixture-bad': { blocked_versions: ['6.6.6'], reason: 'fixture' } },
  pypi: { 'zzfixture-range': { blocked_versions: ['1.82.7', '1.82.8'], reason: 'fixture' } },
};

/** The shortest limit a registration has carried. The guard must have answered and exited before it. */
const LIMIT_MS = 10_000;

const PRELOAD = `
// A node process that starts late: busy before the hook's first line, inside its process.uptime().
for (const until = Date.now() + Number(process.env.SLOW_START_MS || 0); Date.now() < until;);
const http = require('node:http');
const https = require('node:https');
const port = Number(process.env.FAKE_REGISTRY_PORT);
https.request = (options, callback) => http.request({ host: '127.0.0.1', port, method: options.method,
  path: '/' + options.hostname + options.path, headers: options.headers, timeout: options.timeout }, callback);
https.get = (url, options, callback) => {
  const target = new URL(url);
  const request = http.request({ host: '127.0.0.1', port, path: '/' + target.hostname + target.pathname, timeout: options.timeout }, callback);
  request.end();
  return request;
};
`;

const OLD = '2020-01-01T00:00:00.000Z';
let server: Server;
let home: string;
let preload: string;
let hook: string;
/** Every path the hook asked for. */
let hits: string[] = [];
/** Delay per answer; a negative number never answers. */
let delayMs = 0;
/** What OSV does instead of answering: nothing, or a cut connection. The registry still answers. */
let osvFault: 'hang' | 'reset' | null = null;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'guard-deadline-'));
  preload = join(home, 'redirect.cjs');
  writeFileSync(preload, PRELOAD);
  hook = join(home, 'package-install-guard.mjs');
  copyFileSync(BUILT, hook);
  writeFileSync(join(home, 'malicious-packages.json'), JSON.stringify(LIST));
  server = createServer((req, res) => {
    const path = req.url ?? '';
    hits.push(path);
    req.resume();
    if (osvFault && path.startsWith('/api.osv.dev/')) {
      if (osvFault === 'reset') req.socket.destroy();
      return;
    }
    if (delayMs < 0) return;
    const body = path.startsWith('/api.osv.dev/')
      ? { vulns: [] }
      : path.startsWith('/pypi.org/')
        ? { info: { version: '9.0.0' }, releases: { '9.0.0': [{ upload_time_iso_8601: OLD }] } }
        : { 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': OLD } };
    setTimeout(() => res.end(JSON.stringify(body)), delayMs);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  hits = [];
  delayMs = 0;
  osvFault = null;
});

interface Run {
  decision: string;
  text: string;
  ms: number;
}

/** One call of the built hook. The event loop stays free, so the fake server answers while the hook runs. */
function guard(command: string, payload: Record<string, unknown> = {}, extraEnv: Record<string, string> = {}): Promise<Run> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    CCV3_GUARD_RC_HOME: home,
    FAKE_REGISTRY_PORT: String((server.address() as AddressInfo).port),
  };
  // The runner's own unattended signals go first; a row then sets the one it tests.
  for (const name of ['CLAUDE_AGENT_ID', 'CI', 'CLAUDE_CODE_SESSION_ATTENDED', 'VITEST', 'CCV3_GUARD_DECISIONS_LOG']) delete env[name];
  Object.assign(env, extraEnv);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', preload, hook], { env, cwd: home });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', () => {
      const ms = Date.now() - started;
      try {
        const parsed = JSON.parse(out.trim() || '{}');
        const hook = parsed.hookSpecificOutput ?? {};
        resolve({ decision: hook.permissionDecision ?? 'allow', text: hook.permissionDecisionReason ?? hook.additionalContext ?? '', ms });
      } catch (err) {
        reject(new Error(`hook printed something other than one JSON object: ${out.slice(0, 500)} (${String(err)})`));
      }
    });
    child.stdin.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: home, hook_event_name: 'PreToolUse', ...payload }));
  });
}

const clean = (count: number): string => Array.from({ length: count }, (_, i) => `zzprobe-clean-${i + 1}`).join(' ');

describe('the built install guard answers inside the registered limit', () => {
  it('control: a clean package on a fast server reaches the server and is allowed', async () => {
    const run = await guard('npm install zzprobe-clean-1');
    expect(run.decision).toBe('allow');
    expect(hits.length).toBeGreaterThan(0);
  }, 30_000);

  it('a listed package in last place of one long command is denied before any network call', async () => {
    delayMs = 1000;
    const run = await guard(`npm install ${clean(29)} zzfixture-bad@6.6.6`);
    expect(run.decision).toBe('deny');
    expect(run.text).toContain('zzfixture-bad');
    expect(hits).toEqual([]);
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 90_000);

  it('a listed package in a later segment is denied before any network call', async () => {
    delayMs = 1000;
    const run = await guard(`npm install ${clean(3)} && npm install zzfixture-bad@6.6.6`);
    expect(run.decision).toBe('deny');
    expect(run.text).toContain('zzfixture-bad');
    expect(hits).toEqual([]);
  }, 90_000);

  it('one package with two slow servers asks and names the package', async () => {
    delayMs = 6000;
    const run = await guard('npm install zzprobe-clean-1');
    expect(run.decision).toBe('ask');
    expect(run.text).toContain('zzprobe-clean-1');
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 30_000);

  it('two servers that each answer in under four seconds are both waited for at once, with no ask', async () => {
    delayMs = 3800;
    const run = await guard('npm install zzprobe-clean-1');
    expect(run.decision).toBe('allow');
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 30_000);

  it('an OSV call that never answers asks, even when the registry answers at once', async () => {
    osvFault = 'hang';
    const run = await guard('npm install zzprobe-clean-1');
    expect(run.decision).toBe('ask');
    expect(run.text).toContain('zzprobe-clean-1');
  }, 30_000);

  it('an OSV connection that is cut at once stays fail-open', async () => {
    osvFault = 'reset';
    const run = await guard('npm install zzprobe-clean-1');
    expect(run.decision).toBe('allow');
  }, 30_000);

  it('a headless run, which only the session variable shows, is denied for an unchecked package', async () => {
    osvFault = 'hang';
    const run = await guard('npm install zzprobe-clean-1', {}, { CLAUDE_CODE_SESSION_ATTENDED: '0' });
    expect(run.decision).toBe('deny');
  }, 30_000);

  it('an unchecked range is named as it was typed, not as a pin', async () => {
    osvFault = 'hang';
    const run = await guard('uv add "zzfixture-range>=1.0"');
    expect(run.text).toContain('not checked: zzfixture-range>=1.0');
  }, 30_000);

  it('a server that never answers asks, and the process exits inside the limit', async () => {
    delayMs = -1;
    const run = await guard('npm install zzprobe-clean-1');
    expect(run.decision).toBe('ask');
    expect(run.text).toContain('zzprobe-clean-1');
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 30_000);

  it('the same late answer is a deny where no person can answer', async () => {
    delayMs = -1;
    const run = await guard('npm install zzprobe-clean-1', { permission_mode: 'bypassPermissions' });
    expect(run.decision).toBe('deny');
    expect(run.text).toContain('zzprobe-clean-1');
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 30_000);

  it('thirty clean packages at a fifth of a second each are all checked, with no ask', async () => {
    delayMs = 200;
    const run = await guard(`npm install ${clean(30)}`);
    expect(run.decision).toBe('allow');
    expect(hits.filter((h) => h.startsWith('/api.osv.dev/'))).toHaveLength(30);
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 60_000);

  it('a node process that starts four seconds late still answers inside the limit', async () => {
    delayMs = -1;
    const run = await guard('npm install zzprobe-clean-1', {}, { SLOW_START_MS: '4000' });
    expect(run.decision).toBe('ask');
    expect(run.ms).toBeLessThan(LIMIT_MS);
  }, 30_000);

  it('all three registrations give the guard far more time than its own deadline', () => {
    const template = JSON.parse(readFileSync(join(HERE, '..', '..', '..', 'settings.json.template'), 'utf8'));
    const limits = template.hooks.PreToolUse.flatMap((group: { hooks: Array<{ args?: string[]; timeout?: number }> }) => group.hooks)
      .filter((h: { args?: string[] }) => h.args?.some((a) => a.endsWith('package-install-guard.mjs')))
      .map((h: { timeout?: number }) => h.timeout);
    expect(limits).toHaveLength(3);
    for (const seconds of limits) expect(seconds * 1000).toBeGreaterThanOrEqual(DEADLINE_MS + 30_000);
  });

  it('a range on a record that lists versions gets the warning, not silence', async () => {
    const run = await guard('uv add "zzfixture-range>=1.0"');
    expect(run.text).toContain('known malicious versions');
    expect(run.text).toContain('1.82.7');
  }, 30_000);
});

describe('PyPI spellings of a listed version (PEP 440 normalisation)', () => {
  const listed = ['1.0.0.post1', '1.0.2rc0', '0.2.7a0', '2.0b1', '3.1.dev4'];
  beforeAll(() => {
    resetBlocklistForTest(() => JSON.stringify({ npm: {}, pypi: { zzpkg: { blocked_versions: listed, reason: 'listed' } } }));
  });
  afterAll(() => resetBlocklistForTest(null));

  it.each([
    '1.0.0-post1', '1.0.0_post1', '1.0.0post1', '1.0.0-1', '1.0.0.rev1',
    '1.0.2-rc0', '1.0.2.RC0', '1.0.2c0', '1.0.2pre0', '1.0.2rc',
    '0.2.7alpha0', '0.2.7.alpha.0', '2.0beta1', '2.0.0-b1', '3.1dev4', '3.1-dev4', '0!1.0.0.post1', '1.0.0.post01',
  ])('%s is blocked', (spelling) => {
    expect(checkMaliciousPackage('zzpkg', spelling, 'pypi').blocked).toBe(true);
  });

  it.each(['1.0.0', '1.0.0.post2', '1!1.0.0.post1', '1.0.2', '0.2.7', '2.0b2', '3.1'])('%s is another release and is not blocked', (other) => {
    expect(checkMaliciousPackage('zzpkg', other, 'pypi').blocked).toBe(false);
  });
});

describe('the age check ages the pinned release, however it is spelled', () => {
  const at = (day: string) => [{ upload_time_iso_8601: day }];
  const OLDER = '2020-01-01T00:00:00.000Z';
  const NEWER = '2026-12-14T00:00:00.000Z';

  it.each(['1.81.9post1', '1.81.9-post1', '1.81.9.POST1'])('pypi %s', (pin) => {
    const doc = { info: { version: '2.0' }, releases: { '2.0': at(OLDER), '1.81.9.post1': at(NEWER) } };
    expect(publishDateFromRegistryJson(doc, 'pypi', pin)?.toISOString()).toBe(NEWER);
  });

  it('npm =1.2.4', () => {
    const doc = { 'dist-tags': { latest: '2.0.0' }, time: { '2.0.0': OLDER, '1.2.4': NEWER } };
    expect(publishDateFromRegistryJson(doc, 'npm', '=1.2.4')?.toISOString()).toBe(NEWER);
  });

  // A synchronous stall here holds the thread the deadline timer runs on, so the guard would answer after the limit.
  it('a pin padded with thousands of zero segments does not stall the reader', () => {
    const releases = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`1.${i}`, at(OLDER)]));
    const started = Date.now();
    publishDateFromRegistryJson({ info: { version: '1.0' }, releases }, 'pypi', `1${'.0'.repeat(2000)}.1`);
    expect(Date.now() - started).toBeLessThan(2000);
  }, 60_000);
});

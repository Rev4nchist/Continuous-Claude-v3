/**
 * npm-pin-for-version-blocks (card, seat ruling 2026-12-16 10:5x, option A). A package with `blocked_versions` and no
 * `blocked_all` must not install from a bare name, a tag or a range: those may resolve to a listed version, and the OSV and age
 * checks fail open. An exact version that is not listed still installs. These rows feed the BUILT hook a payload beside a fixed
 * list, as package-install-guard-deadline.test.ts does. A denied command makes no network call.
 *
 * Failure list, one row each:
 *   P1 a bare npm name of a version-blocked package installs with a warning
 *   P2 a tag (@latest, @next) installs
 *   P3 a range (^, ~, >=, x, *) installs
 *   P4 an exact version that is not listed is denied, or an exact listed version stops being denied
 *   P5 a runner (npx, pnpm dlx, bunx) or another manager (pnpm add, yarn add, yarn dlx, bun add) installs it
 *   P6 one unpinned name in a command of two lets the command through, or the deny names the pinned one
 *   P7 a version-only record that comes from the overlay installs
 *   P8 the deny waits for the network, or an offline run ends in an ask where it must deny
 *   P9 the rule reaches records that it must not: no record, blocked_all only, a malformed record, and PyPI
 *   P10 a spelling that npm resolves to a listed version reads as an exact pin that is not listed (a + inside a range, leading zeros)
 *   P11 an exact spelling that is not listed (=, v, build metadata, prerelease) is denied
 *   P12 an update verb, --tag, exec or x forms install it
 *   P13 a command that installs nothing is denied, or a hook crash reads as allow
 */
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILT = process.env.PACKAGE_GUARD_BUNDLE || join(HERE, '..', '..', 'dist', 'package-install-guard.mjs');
const PIN_TEXT = 'Pin an exact version that is not listed';

const LIST = {
  npm: {
    zzpin: { blocked_versions: ['1.2.3', '1.2.4'], reason: 'fixture pin' },
    zzother: { blocked_versions: ['2.0.0'], reason: 'fixture other' },
    zzwhole: { blocked_all: true, reason: 'fixture whole' },
    zzbroken: { blocked_all: 'yes' },
    zzmixed: { blocked_all: 'yes', blocked_versions: ['1.0.0'] },
    zzpre: { blocked_versions: ['1.4.1-1'], reason: 'fixture pre' },
    zzdup: { blocked_versions: ['1.0.0'], reason: 'fixture dup' },
    ZZDup: { blocked_versions: ['2.0.0'], reason: 'fixture dup two' },
  },
  pypi: { 'zzfixture-range': { blocked_versions: ['1.82.7', '1.82.8'], reason: 'fixture' } },
};

const PRELOAD = `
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
let overlay: string;
let hits: string[] = [];
/** The version each OSV query named, or undefined. */
let osvVersions: (string | undefined)[] = [];
/** A negative number never answers: the registry and OSV are offline. */
let delayMs = 0;

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'guard-npm-pin-'));
  preload = join(home, 'redirect.cjs');
  writeFileSync(preload, PRELOAD);
  hook = join(home, 'package-install-guard.mjs');
  copyFileSync(BUILT, hook);
  writeFileSync(join(home, 'malicious-packages.json'), JSON.stringify(LIST));
  overlay = join(home, 'overlay.json');
  writeFileSync(overlay, JSON.stringify({ npm: { zzoverlay: { blocked_versions: ['3.0.0'], reason: 'overlay' } }, pypi: {} }));
  server = createServer((req, res) => {
    const path = req.url ?? '';
    hits.push(path);
    let sent = '';
    req.on('data', (chunk) => { sent += chunk; });
    req.on('end', () => {
      if (delayMs < 0) return;
      let body: unknown;
      if (path.startsWith('/api.osv.dev/')) {
        const query = JSON.parse(sent || '{}');
        osvVersions.push(query.version);
        const bad = query.package?.name === 'zzpin' && !query.version;
        body = { vulns: bad ? [{ id: 'MAL-2026-0001', summary: 'fixture advisory' }] : [] };
      } else {
        body = path.startsWith('/pypi.org/')
          ? { info: { version: '9.0.0' }, releases: { '9.0.0': [{ upload_time_iso_8601: OLD }] } }
          : { 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': OLD, '1.2.5': OLD, '1.2.5-rc.1': OLD, '2.0.1': OLD, '3.0.1': OLD } };
      }
      setTimeout(() => res.end(JSON.stringify(body)), delayMs);
    });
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
  osvVersions = [];
  delayMs = 0;
});

interface Run { decision: string; text: string }

function guard(command: string, extraEnv: Record<string, string> = {}): Promise<Run> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    CCV3_GUARD_RC_HOME: home,
    CCV3_BLOCKLIST_OVERLAY: join(home, 'no-overlay.json'),
    FAKE_REGISTRY_PORT: String((server.address() as AddressInfo).port),
  };
  for (const name of ['CLAUDE_AGENT_ID', 'CI', 'CLAUDE_CODE_SESSION_ATTENDED', 'VITEST', 'CCV3_GUARD_DECISIONS_LOG']) delete env[name];
  Object.assign(env, extraEnv);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', preload, hook], { env, cwd: home });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      // A crash prints nothing, and nothing must never read as allow.
      if (code !== 0 || !out.trim()) return reject(new Error(`hook exit ${code}, output ${JSON.stringify(out.slice(0, 300))} for ${command}`));
      try {
        const parsed = JSON.parse(out.trim());
        const result = parsed.hookSpecificOutput ?? {};
        resolve({ decision: result.permissionDecision ?? 'allow', text: result.permissionDecisionReason ?? result.additionalContext ?? '' });
      } catch (err) {
        reject(new Error(`hook printed something other than one JSON object: ${out.slice(0, 500)} (${String(err)})`));
      }
    });
    child.stdin.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: home, hook_event_name: 'PreToolUse' }));
  });
}

/** A deny that names the package, the listed versions and the way out, and that cost no request. */
function expectPinDeny(run: Run, name: string, listed: string[]): void {
  expect(run.decision).toBe('deny');
  expect(run.text).toContain(PIN_TEXT);
  expect(run.text).toContain(name);
  for (const version of listed) expect(run.text).toContain(version);
  expect(hits).toEqual([]);
}

describe('an unpinned npm install of a package with blocked versions', () => {
  it('P1 a bare name is denied with the listed versions and the way out', async () => {
    expectPinDeny(await guard('npm install zzpin'), 'zzpin', ['1.2.3', '1.2.4']);
  }, 30_000);

  it.each(['npm i zzpin', 'npm install -g zzpin', 'npm install --save-dev zzpin', 'npm add zzpin'])('P1 %s is denied', async (command) => {
    expectPinDeny(await guard(command), 'zzpin', ['1.2.3']);
  }, 30_000);

  it.each(['zzpin@latest', 'zzpin@next', 'zzpin@beta'])('P2 the tag in %s is denied', async (spec) => {
    expectPinDeny(await guard(`npm install ${spec}`), 'zzpin', ['1.2.3']);
  }, 30_000);

  it.each(['^1.2.0', '~1.2.0', '~v1.2.0', '~>1.2', '>=1.0.0', '1.x', '*', '1', '1.2'])('P3 the range zzpin@%s is denied', async (range) => {
    const quoted = /[<>*]/.test(range) ? `"zzpin@${range}"` : `zzpin@${range}`;
    expectPinDeny(await guard(`npm install ${quoted}`), 'zzpin', ['1.2.3']);
  }, 30_000);

  // npm reads these as local archive files (its tar.gz rule has an open dot), so cutting the ~ must not hide them.
  it.each(['zzpin@~1.tar_gz', '@zzs/zzn@~1.tarXgz'])('P3 the archive name in %s is still asked as a non-registry source', async (spec) => {
    const run = await guard(`npm install ${spec}`);
    expect(run.decision).toBe('ask');
    expect(run.text).toContain('Non-registry source');
    expect(hits).toEqual([]);
  }, 30_000);

  // A scoped name reaches the version-level source check, so this row fails if every leading ~ is cut.
  it('P3 a home path after a scoped name is still asked as a non-registry source (control)', async () => {
    const run = await guard('npm install @zzs/zzn@~/dir');
    expect(run.decision).toBe('ask');
    expect(run.text).toContain('Non-registry source');
    expect(hits).toEqual([]);
  }, 30_000);
});

describe('an exact pin', () => {
  it('P4 a listed version is still denied, and the deny is the old one (control)', async () => {
    const run = await guard('npm install zzpin@1.2.3');
    expect(run.decision).toBe('deny');
    expect(run.text).not.toContain(PIN_TEXT);
    expect(run.text).toContain('fixture pin');
    expect(hits).toEqual([]);
  }, 30_000);

  it.each(['zzpin@=1.2.5', 'zzpin@v1.2.5', 'zzpin@1.2.5+build.1', 'zzpin@1.2.5-rc.1'])('P11 the exact spelling in %s is not denied', async (spec) => {
    const run = await guard(`npm install ${spec}`);
    expect(run.decision).toBe('allow');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);

  it('P10 a + inside a range does not make it an exact pin', async () => {
    expectPinDeny(await guard('npm install "zzpin@1.2.5+x || 1.2.3"'), 'zzpin', ['1.2.3']);
  }, 30_000);

  it.each(['zzpin@01.2.3', 'zzpin@1.02.3', 'zzpin@1.2.03'])('P10 the leading zero in %s does not read as another version', async (spec) => {
    const run = await guard(`npm install ${spec}`);
    expect(run.decision).toBe('deny');
    expect(hits).toEqual([]);
  }, 30_000);

  it.each(['zzpin@V1.2.5', 'zzpin@==1.2.5'])('P10 %s is not counted as an exact pin, so it is denied', async (spec) => {
    expectPinDeny(await guard(`npm install ${spec}`), 'zzpin', ['1.2.3']);
  }, 30_000);

  it.each(['zzpin@=1.2.5', 'zzpin@v1.2.5', 'zzpin@1.2.5+build.1'])('P11 OSV is asked about 1.2.5 for %s', async (spec) => {
    const run = await guard(`npm install ${spec}`);
    expect(run.decision).toBe('allow');
    expect(osvVersions).toEqual(['1.2.5']);
  }, 30_000);

  it('P10 a leading zero in a prerelease part does not read as another version', async () => {
    const run = await guard('npm install zzpre@1.4.1-01');
    expect(run.decision).toBe('deny');
    expect(hits).toEqual([]);
  }, 30_000);

  it('P6 two records under one name: the deny names the versions of both', async () => {
    expectPinDeny(await guard('npm install zzdup'), 'zzdup', ['1.0.0', '2.0.0']);
  }, 30_000);

  it('P4 an exact version that is not listed is not denied by this rule, and the network checks run', async () => {
    const run = await guard('npm install zzpin@1.2.5');
    expect(run.decision).toBe('allow');
    expect(run.text).not.toContain(PIN_TEXT);
    expect(hits.some((h) => h.startsWith('/api.osv.dev/'))).toBe(true);
  }, 30_000);
});

describe('runners and other managers', () => {
  it.each([
    'npx zzpin',
    'pnpm dlx zzpin',
    'pnpx zzpin',
    'bunx zzpin',
    'yarn dlx zzpin',
    'pnpm add zzpin',
    'yarn add zzpin',
    'bun add zzpin',
  ])('P5 %s is denied', async (command) => {
    expectPinDeny(await guard(command), 'zzpin', ['1.2.3']);
  }, 30_000);

  it.each(['npx zzpin@1.2.5', 'pnpm dlx zzpin@1.2.5', 'yarn add zzpin@1.2.5'])('P5 %s (an exact version that is not listed) is not denied', async (command) => {
    const run = await guard(command);
    expect(run.decision).toBe('allow');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);
});

describe('update verbs, tags and exec forms', () => {
  it.each(['npm update zzpin', 'npm up zzpin', 'yarn up zzpin', 'pnpm update zzpin', 'npm install --tag next zzpin', 'npm exec zzpin', 'npm x zzpin', 'bun x zzpin', 'npx -p zzpin zzcmd'])(
    'P12 %s is denied',
    async (command) => {
      expectPinDeny(await guard(command), 'zzpin', ['1.2.3']);
    },
    30_000,
  );

  it('P12 the deny of an update tells the user which exact spec to type, with no manager named', async () => {
    const run = await guard('yarn up zzpin');
    expect(run.text).toContain('zzpin@<version>');
    expect(run.text).not.toContain('npm install');
  }, 30_000);
});

describe('the deny text', () => {
  it('P1 names the record reason and asks for an exact save', async () => {
    const run = await guard('npm install zzpin');
    expect(run.text).toContain('fixture pin');
    expect(run.text).toContain('install --save-exact zzpin@<version>');
  }, 30_000);

  it('P6 gives the reason of each package', async () => {
    const run = await guard('npm install zzpin zzother');
    expect(run.text).toContain('fixture pin');
    expect(run.text).toContain('fixture other');
  }, 30_000);
});

describe('two packages in one command', () => {
  it('P6 two unpinned blocked packages are both named', async () => {
    const run = await guard('npm install zzpin zzother');
    expect(run.decision).toBe('deny');
    expect(run.text).toContain('zzpin');
    expect(run.text).toContain('zzother');
  }, 30_000);

  it('P6 the unpinned one is denied by name and the pinned one is not named', async () => {
    const run = await guard('npm install zzother@2.0.1 zzpin');
    expect(run.decision).toBe('deny');
    expect(run.text).toContain(PIN_TEXT);
    expect(run.text).toContain('zzpin');
    expect(run.text).not.toContain('zzother');
    expect(hits).toEqual([]);
  }, 30_000);

  it('P6 both pinned to versions that are not listed: not denied', async () => {
    const run = await guard('npm install zzother@2.0.1 zzpin@1.2.5');
    expect(run.decision).toBe('allow');
  }, 30_000);
});

describe('the overlay', () => {
  it('P7 a version-only record from the overlay is denied for a bare name', async () => {
    const run = await guard('npm install zzoverlay', { CCV3_BLOCKLIST_OVERLAY: overlay });
    expectPinDeny(run, 'zzoverlay', ['3.0.0']);
  }, 30_000);

  it('P7 the same package at an exact version that is not listed is not denied', async () => {
    const run = await guard('npm install zzoverlay@3.0.1', { CCV3_BLOCKLIST_OVERLAY: overlay });
    expect(run.decision).toBe('allow');
  }, 30_000);
});

describe('offline', () => {
  it('P8 a registry and OSV that never answer: the bare name is still denied, with no request', async () => {
    delayMs = -1;
    expectPinDeny(await guard('npm install zzpin'), 'zzpin', ['1.2.3']);
  }, 30_000);

  it('P8 offline, a range is denied the same way', async () => {
    delayMs = -1;
    expectPinDeny(await guard('npm install "zzpin@^1.2.0"'), 'zzpin', ['1.2.3']);
  }, 30_000);
});

describe('what the rule must not touch', () => {
  it('P9 a package with no record is not denied (control)', async () => {
    const run = await guard('npm install zznone');
    expect(run.decision).toBe('allow');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);

  it('P9 a record that blocks all keeps its own deny, not the pin text (control)', async () => {
    const run = await guard('npm install zzwhole');
    expect(run.decision).toBe('deny');
    expect(run.text).toContain('fixture whole');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);

  it.each(['npm uninstall zzpin', 'npm view zzpin versions', 'npm ls zzpin', 'npm outdated zzpin', 'git commit -m "npm install zzpin"', 'npm install zzother@2.0.1 -w zzpin'])(
    'P13 %s is not denied by this rule',
    async (command) => {
      expect((await guard(command)).decision).toBe('allow');
    },
    30_000,
  );

  it('P13 a runner whose bin is in node_modules/.bin fetches nothing and is not denied', async () => {
    mkdirSync(join(home, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(home, 'node_modules', '.bin', 'zzpin'), '#!/bin/sh\n');
    try {
      expect((await guard('npx zzpin')).decision).toBe('allow');
      expect(hits).toEqual([]);
    } finally {
      rmSync(join(home, 'node_modules'), { recursive: true, force: true });
    }
  }, 30_000);

  it('P9 a malformed record that also lists versions keeps its ask', async () => {
    const run = await guard('npm install zzmixed');
    expect(run.decision).toBe('ask');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);

  it('P9 a malformed record keeps its ask, not a new deny (control)', async () => {
    const run = await guard('npm install zzbroken');
    expect(run.decision).toBe('ask');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);

  it('P9 PyPI keeps its warning for a range, which pip rules already cover (control)', async () => {
    const run = await guard('uv add "zzfixture-range>=1.0"');
    expect(run.decision).toBe('allow');
    expect(run.text).toContain('known malicious versions');
    expect(run.text).not.toContain(PIN_TEXT);
  }, 30_000);
});

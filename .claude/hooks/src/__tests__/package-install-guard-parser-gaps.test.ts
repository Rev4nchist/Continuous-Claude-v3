/**
 * Card install-guard-parser-gaps: npm forms the guard read wrongly or not at all. Failure list:
 * .claudedocs/e2e-install-guard-parser-gaps/01-failure-list.md (F1 to F7, controls C1 to C5).
 * Real payloads into the BUILT hook, with a fixture blocklist and a fake registry and OSV.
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
const NEW = new Date(Date.now() - 3_600_000).toISOString();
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
          : path.includes('/zzage')
          ? { 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': OLD, '1.2.5': NEW } }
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

/** Denied by the blocklist name, before any request. */
function expectListed(run: Run, reason = 'fixture whole'): void {
  expect(run.decision).toBe('deny');
  expect(run.text).toContain(reason);
  expect(hits).toEqual([]);
}

describe('F1 a manager run through a runner', () => {
  it.each([
    'npx npm install zzwhole',
    'npx -y npm@10 i zzwhole',
    'npm exec npm -- install zzwhole',
    'pnpm dlx npm add zzwhole',
    'npx pnpm add zzwhole',
    'bunx yarn add zzwhole',
    'yarn dlx npm install zzwhole',
    'corepack pnpm add zzwhole',
  ])('%s is denied for the package it installs', async (command) => {
    expectListed(await guard(command));
  }, 30_000);

  it('a wrapped bare install of a version-blocked name gets the pin deny', async () => {
    expectPinDeny(await guard('npx npm install zzpin'), 'zzpin', ['1.2.3']);
  }, 30_000);

  it.each(['npx zznone zzwhole', 'npx npm view zzwhole', 'npx npm --version'])('C1 %s is not denied', async (command) => {
    expect((await guard(command)).decision).toBe('allow');
  }, 30_000);
});

describe('F2 npm link with a package name', () => {
  it.each(['npm link zzwhole', 'npm ln zzwhole', 'npm link -g zzwhole'])('%s is denied', async (command) => {
    expectListed(await guard(command));
  }, 30_000);

  it.each(['npm link', 'npm link ../local-folder', 'npm link ./local-folder'])('C2 %s is not denied', async (command) => {
    expect((await guard(command)).decision).not.toBe('deny');
  }, 30_000);
});

describe('F3 npm exec with --package', () => {
  it.each([
    'npm exec zzcmd --package=zzwhole',
    'npm exec zzcmd --package zzwhole',
    'npm exec --package=zzwhole -- zzcmd',
    'npm --package=zzwhole exec zzcmd',
  ])('%s is denied for the package', async (command) => {
    expectListed(await guard(command));
  }, 30_000);
});

describe('F4 a removal before a local-bin run', () => {
  const withBin = async (command: string): Promise<Run> => {
    mkdirSync(join(home, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(home, 'node_modules', '.bin', 'zzwhole'), '#!/bin/sh\n');
    try {
      return await guard(command);
    } finally {
      rmSync(join(home, 'node_modules'), { recursive: true, force: true });
    }
  };

  it.each([
    'npm uninstall zzwhole && npx zzwhole',
    'npm rm zzwhole; npx zzwhole',
    'pnpm remove zzwhole && npx zzwhole',
    'rm -r node_modules && npx zzwhole',
  ])('%s is denied', async (command) => {
    expectListed(await withBin(command));
  }, 30_000);

  it('C3 a local bin with nothing before it is still run without a check', async () => {
    expect((await withBin('npx zzwhole')).decision).toBe('allow');
    expect(hits).toEqual([]);
  }, 30_000);
});

describe('F5 an alias spec', () => {
  it.each(['npm install zzalias@npm:zzwhole', 'npm install zzalias@npm:zzwhole@1.0.0', 'pnpm add zzalias@npm:zzwhole'])(
    '%s is denied by the aliased name',
    async (command) => {
      expectListed(await guard(command));
    },
    30_000,
  );

  it('an alias of a version-blocked name with no version gets the pin deny', async () => {
    expectPinDeny(await guard('npm install zzalias@npm:zzpin'), 'zzpin', ['1.2.3']);
  }, 30_000);

  it('an alias of a safe exact version is not denied', async () => {
    expect((await guard('npm install zzalias@npm:zzpin@1.2.5')).decision).not.toBe('deny');
  }, 30_000);
});

describe('F6 the age of a pin with a build part or a leading zero', () => {
  it('a release under 24 hours old is denied for the plain pin (control of the stub)', async () => {
    expect((await guard('npm install zzage@1.2.5')).decision).toBe('deny');
  }, 30_000);

  it.each(['zzage@1.2.5+x', 'zzage@01.2.5'])('%s is aged as 1.2.5 and denied', async (spec) => {
    expect((await guard(`npm install ${spec}`)).decision).toBe('deny');
  }, 30_000);
});

describe('review round: forms the first fix still missed', () => {
  it.each([
    'npm exec zzwhole -p zznone',
    'npm exec zzwhole -pzznone',
    'npm -p exec zzwhole',
    'corepack pnpm@9.15.0 add zzwhole',
    'corepack npm@10.9.2 install zzwhole',
    'npx --loglevel warn npm install zzwhole',
    'npm exec --loglevel warn -- npm install zzwhole',
    'npx -p npm npx zzwhole',
    'npx npm exec npm exec npm exec npm install zzwhole',
    'pnpm --package=zzwhole dlx zzcmd',
    'pnpm --package=zznone dlx --package=zzwhole zzcmd',
    'npx --dir npm install zzwhole',
    'npm exec --dir npm install zzwhole',
    'npm exec -p npm install zzwhole',
    'corepack npx@10.9.2 zzwhole',
    'corepack yarnpkg@1.22.22 add zzwhole',
  ])('%s is denied', async (command) => {
    expectListed(await guard(command));
  }, 30_000);

  it('more nested runners than a real command holds is asked, not allowed', async () => {
    expect((await guard(`${'npm exec '.repeat(17)}npm install zzwhole`)).decision).not.toBe('allow');
  }, 30_000);

  it('a long row of -corepack words is read in seconds', async () => {
    const started = Date.now();
    await guard(`npx zznone${' -corepack'.repeat(20_000)}`);
    expect(Date.now() - started).toBeLessThan(8_000);
  }, 60_000);

  it('npm link of a tarball asks', async () => {
    expect((await guard('npm link ./zzwhole-1.0.0.tgz')).decision).toBe('ask');
  }, 30_000);

  it('npm -w ws link asks, as npm -w ws install does', async () => {
    expect((await guard('npm -w ws link zzwhole')).decision).toBe('ask');
  }, 30_000);

  it('the override still works for a wrapped install', async () => {
    expect((await guard('SKIP_PACKAGE_GUARD=1 npx npm install zzwhole')).decision).not.toBe('deny');
  }, 30_000);

  it.each(['zzage@v=1.2.5', 'zzage@vv1.2.5'])('%s is aged as 1.2.5 and denied', async (spec) => {
    expect((await guard(`npm install ${spec}`)).decision).toBe('deny');
  }, 30_000);

  const withBin = async (command: string): Promise<Run> => {
    mkdirSync(join(home, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(home, 'node_modules', '.bin', 'zzwhole'), '#!/bin/sh\n');
    try {
      return await guard(command);
    } finally {
      rmSync(join(home, 'node_modules'), { recursive: true, force: true });
    }
  };

  it.each([
    'r\\m -rf node_modules && npx zzwhole',
    "r''m -rf node_modules && npx zzwhole",
    'git clean -fdx && npx zzwhole',
    'find node_modules -delete && npx zzwhole',
  ])('%s is denied', async (command) => {
    expectListed(await withBin(command));
  }, 30_000);

  it('C3 npm exec of a local bin keeps the skip when -p follows it', async () => {
    expect((await withBin('npm exec zzwhole -p tsconfig.json')).decision).toBe('allow');
  }, 30_000);

  it('a removal before npm ci does not make the lockfile folder unknown', async () => {
    const run = await guard('rm -rf dist && npm ci');
    expect(run.text).not.toContain('folder the guard cannot vouch for');
  }, 30_000);
});

describe('F7 more tilde spellings', () => {
  it.each(['zzwhole@~x', 'zzwhole@~*', 'zzwhole@~v=1.2.0'])('%s is denied by name', async (spec) => {
    expectListed(await guard(`npm install "${spec}"`));
  }, 30_000);

  it.each(['@zzs/zzn@~/dir', 'zzwhole@~1.tar_gz', 'zzs/zzwhole'])('C4 %s stays a non-registry ask', async (spec) => {
    const run = await guard(`npm install ${spec}`);
    expect(run.decision).toBe('ask');
    expect(run.text).toContain('Non-registry source');
  }, 30_000);

  it('C5 a safe exact pin is allowed', async () => {
    expect((await guard('npm install zzpin@1.2.5')).decision).toBe('allow');
  }, 30_000);
});

describe('round 4: the counsel findings T1 to T9 and the runner scan (E2)', () => {
  /** Files under the guard's folder for one run (local bins, a lockfile), removed after it. */
  const inHome = async (files: Record<string, string>, command: string, extraEnv: Record<string, string> = {}): Promise<Run> => {
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(dirname(join(home, rel)), { recursive: true });
      writeFileSync(join(home, rel), body);
    }
    try {
      return await guard(command, extraEnv);
    } finally {
      for (const rel of Object.keys(files)) rmSync(join(home, rel.split('/')[0]), { recursive: true, force: true });
    }
  };
  const BINS = {
    'node_modules/.bin/jest': '#!/bin/sh\n',
    'node_modules/.bin/playwright': '#!/bin/sh\n',
    'node_modules/.bin/zzwhole': '#!/bin/sh\n',
  };
  const LOCK = { 'package-lock.json': '{"lockfileVersion":3,"packages":{}}' };

  it.each([
    'rm -rf coverage && npx jest',
    'rm -rf coverage && npx playwright test',
    'npx jest && rm -rf coverage',
    'npx jest src/remove.test.ts',
  ])(
    'T1 %s: a local bin that is not on the blocklist is run',
    async (command) => {
      expect((await inHome(BINS, command)).decision).toBe('allow');
    },
    30_000,
  );

  it('T1 a removal before the run still denies a blocklisted local bin', async () => {
    expectListed(await inHome(BINS, 'npm uninstall zzwhole && npx zzwhole'));
  }, 30_000);

  it('E3 the switch CCV3_GUARD_REMOVAL_DISTRUST=0 trusts the local bin again after a removal', async () => {
    expect((await inHome(BINS, 'npm uninstall zzwhole && npx zzwhole', { CCV3_GUARD_REMOVAL_DISTRUST: '0' })).decision).toBe('allow');
  }, 30_000);

  it.each(['npx --cwd npm install zzwhole', 'npx --dir zzwhole', 'npx --cwd zzwhole', 'npm exec --dir zzwhole'])(
    'T2 %s is not allowed',
    async (command) => {
      expect((await guard(command)).decision).not.toBe('allow');
    },
    30_000,
  );

  it.each([
    'npm exec --node-options "--package=zznone" zzwhole',
    'npm exec --prefix --package=zznone zzwhole',
    'npm --prefix --package=zznone exec zzwhole',
  ])('T3 %s is denied for the package it runs', async (command) => {
    expectListed(await guard(command));
  }, 30_000);

  it('T4 a run of quoted nested runners is asked, not allowed', async () => {
    expect((await guard(`npx ${'"npm" exec '.repeat(17)}npm install zzwhole`)).decision).not.toBe('allow');
  }, 30_000);

  it('T5 a quoted || inside a wrapped install is not allowed', async () => {
    expect((await guard('"npx" npm install "zzsafe@1||2" zzwhole')).decision).not.toBe('allow');
  }, 30_000);

  it('T6 npx npm@10 ci beside a clean lockfile is allowed', async () => {
    expect((await inHome(LOCK, 'npx npm@10 ci')).decision).toBe('allow');
  }, 30_000);

  it('T6 npx npm@10 ci with no lockfile still asks', async () => {
    expect((await guard('npx npm@10 ci')).decision).toBe('ask');
  }, 30_000);

  it.each([
    '/usr/local/bin/corepack pnpm@9 add zzwhole',
    'C:\\nodejs\\corepack.cmd pnpm@9 add zzwhole',
    'corepack.cmd pnpm add zzwhole',
  ])('T7 %s is denied for the package it installs', async (command) => {
    expectListed(await guard(command));
  }, 30_000);

  it.each(['npm lin zzwhole', 'npm exe zzwhole', 'npm upd zzwhole'])('T8 %s (a unique npm prefix) is denied', async (command) => {
    expectListed(await guard(command));
  }, 30_000);

  it('T9 npm ci before a local-bin run drops the skip', async () => {
    expectListed(await inHome({ ...BINS, ...LOCK }, 'npm ci && npx zzwhole'));
  }, 30_000);

  it('T9 a line continuation inside rm does not hide the removal', async () => {
    expectListed(await inHome(BINS, 'r\\\nm -rf node_modules && npx zzwhole'));
  }, 30_000);

  it.each(['npx cross-env X=1 npm install zzsafe', 'npx some-tool -- npm install zzsafe', 'npx --yes tool pnpm add zzsafe'])(
    'E2 %s: an install after a runner the guard cannot unwrap asks',
    async (command) => {
      expect((await guard(command)).decision).toBe('ask');
    },
    30_000,
  );

  it.each(['npx some-tool --help', 'npx prettier --write docs/guide.md'])('E2 control %s is not asked', async (command) => {
    expect((await guard(command)).decision).toBe('allow');
  }, 30_000);
});

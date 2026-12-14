/**
 * hook-hotpath-cuts PR-A2 (item 3): package-install-guard reads the blocklist lazily, from dist/malicious-packages.json
 * (copied there by the build), not from a JSON import that esbuild bundles into every start of the hook.
 *
 * Failure list (one row each):
 *   L1  loading the module reads the blocklist (the cost this card removes)
 *   L2  the first pypi or npm check does not read it, or later checks read it again
 *   L3  a read error gives anything but `unavailable` (an error must never read as "not listed")
 *   L4  a parse error gives anything but `unavailable`
 *   L5  a missing file gives anything but `unavailable`
 *   L6  a parsed value that is not an object with the two ecosystems reads as an empty list
 *   L7  another ecosystem (cargo, go) reads the file or gives `unavailable`
 *   L8  a good file stops blocking a listed package
 *   L9  the built bundle still holds the blocklist (not lazy), or the built hook allows an install when the file is gone
 *   L10 the built hook stops denying a listed package when the file sits beside it
 * L9 and L10 read dist/package-install-guard.mjs: they pass after `npm run build` in .claude/hooks.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMaliciousPackage, localCheck, resetBlocklistForTest } from '../package-install-guard.js';

const hooksRoot = fileURLToPath(new URL('../../', import.meta.url));
const dist = join(hooksRoot, 'dist', 'package-install-guard.mjs');
const netStub = fileURLToPath(new URL('./package-guard-net-stub.cjs', import.meta.url));
const srcJson = join(hooksRoot, 'src', 'shared', 'malicious-packages.json');
/** True when the bundle text carries the bundled blocklist: esbuild's section comment for the JSON, or an entry literal. */
const holdsBlocklistData = (text: string): boolean =>
  /^\/\/ src\/shared\/malicious-packages\.json$/m.test(text) || /\bblocked_versions: \[/.test(text);
const GOOD = JSON.stringify({ npm: { 'event-stream': { blocked_versions: ['3.3.6'], reason: 'flatmap-stream' } }, pypi: { litellm: { blocked_versions: ['1.82.8'] } } });

// The typeof guard keeps a missing seam from hiding the built-hook rows behind a cleanup error.
afterEach(() => { if (typeof resetBlocklistForTest === 'function') resetBlocklistForTest(null); });

describe('lazy read, in process (reader seam)', () => {
  // L1 (the module load reads nothing) moved to package-install-guard-lazy-load.test.ts: a seam set after the import cannot see a load-time read.
  it('L1 a reader set before the first check is called by that check, once', () => {
    let calls = 0;
    resetBlocklistForTest(() => { calls++; return GOOD; });
    expect(calls).toBe(0);
    checkMaliciousPackage('event-stream', '3.3.6', 'npm');
    expect(calls).toBe(1);
  });

  it('L2 a second and a third check reuse the one read', () => {
    let calls = 0;
    resetBlocklistForTest(() => { calls++; return GOOD; });
    checkMaliciousPackage('event-stream', '3.3.6', 'npm');
    checkMaliciousPackage('litellm', '1.82.8', 'pypi');
    checkMaliciousPackage('left-pad', undefined, 'npm');
    expect(calls).toBe(1);
  });

  it('L3 a read error gives unavailable, never blocked and never a clean pass', () => {
    resetBlocklistForTest(() => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); });
    const r = checkMaliciousPackage('event-stream', '3.3.6', 'npm');
    expect(r.blocked).toBe(false);
    expect(r.unavailable).toMatch(/EACCES/);
  });

  it('L4 a parse error gives unavailable', () => {
    resetBlocklistForTest(() => '{"npm": {');
    expect(checkMaliciousPackage('left-pad', undefined, 'npm').unavailable).toMatch(/parse|JSON/i);
  });

  it('L5 a missing file gives unavailable, for an unlisted name too', () => {
    resetBlocklistForTest(() => { throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); });
    expect(checkMaliciousPackage('left-pad', undefined, 'npm').unavailable).toMatch(/ENOENT/);
    expect(checkMaliciousPackage('requests', '2.0.0', 'pypi').unavailable).toMatch(/ENOENT/);
  });

  // The two npm-only and pypi-null inputs fail if the pypi clause of the shape check is deleted (critic, 19:35 CST 12-13).
  it.each(['null', '[]', '"text"', '{"npm": 5}', '{}', '{"npm":{}}', '{"npm":{},"pypi":null}', '{"npm":{},"pypi":[]}', '{"pypi":{}}'])('L6 the text %s is not a blocklist: unavailable', (text) => {
    resetBlocklistForTest(() => text);
    expect(checkMaliciousPackage('left-pad', undefined, 'npm').unavailable).toBeDefined();
  });

  // CodeRabbit CLI run 1 on c7a4ffc1 and the seat (21:39 CST 12-13): a record that is null, a string, or has a wrong field type read as "not listed".
  // The ruling is per record: a matched bad record gives unavailable for that package, and a good record beside it still blocks.
  const withNpm = (npm: Record<string, unknown>) => JSON.stringify({ npm, pypi: {} });
  it.each([
    ['null', null],
    ['a string', 'event-stream'],
    ['an array', ['3.3.6']],
    ['a number', 7],
    ['blocked_versions that is not an array', { blocked_versions: '3.3.6' }],
    ['blocked_versions with a number inside', { blocked_versions: ['3.3.5', 3] }],
    ['blocked_versions with a null inside', { blocked_versions: [null] }],
    ['blocked_all that is not a boolean', { blocked_all: 'yes' }],
    ['blocked_all that is 1', { blocked_all: 1 }],
    ['blocked_all that is null', { blocked_all: null }],
    ['blocked_versions that is null', { blocked_versions: null }],
  ])('L19 a matched record that is %s gives unavailable for that package, never a clean result', (_label, record) => {
    resetBlocklistForTest(() => withNpm({ 'event-stream': record }));
    const r = checkMaliciousPackage('event-stream', '3.3.6', 'npm');
    expect(r.blocked).toBe(false);
    expect(r.unavailable).toMatch(/event-stream/);
    expect(r.unavailable).toMatch(/malformed/i);
  });

  it('L19b a malformed record also gives unavailable when no version is asked for', () => {
    resetBlocklistForTest(() => withNpm({ 'event-stream': null }));
    expect(checkMaliciousPackage('event-stream', undefined, 'npm').unavailable).toBeDefined();
  });

  it('L20 one bad record does not make every install ask: a good record beside it blocks, an unlisted name is clean', () => {
    resetBlocklistForTest(() => withNpm({ 'event-stream': null, 'flatmap-stream': { blocked_versions: ['0.1.1'] }, 'evil-all': { blocked_all: true } }));
    expect(checkMaliciousPackage('flatmap-stream', '0.1.1', 'npm')).toMatchObject({ blocked: true });
    expect(checkMaliciousPackage('evil-all', '1.0.0', 'npm')).toMatchObject({ blocked: true });
    expect(checkMaliciousPackage('left-pad', '1.3.0', 'npm')).toEqual({ blocked: false });
    expect(checkMaliciousPackage('event-stream', '3.3.6', 'npm').unavailable).toBeDefined();
  });

  // Seat ruling part 2 (12-14), item 3: all 4,781 real records have blocked_all or blocked_versions (L22), so a record with neither is bad.
  it.each([
    ['empty', {}],
    ['a reason only', { reason: 'malware' }],
    ['a misspelt field', { blockedAll: true }],
  ])('L21 a matched record that is %s has no block field: unavailable, never clean', (_label, record) => {
    resetBlocklistForTest(() => withNpm({ 'no-field': record }));
    const r = checkMaliciousPackage('no-field', '1.0.0', 'npm');
    expect(r.blocked).toBe(false);
    expect(r.unavailable).toMatch(/malformed/i);
  });

  // Seat ruling parts 1 and 2 (12-14). Item 1: a reason that is not a string crashed the guard, and the crash allowed the install.
  it.each([
    ['an object with no toString', { toString: 0 }],
    ['a plain object', { a: 1 }],
    ['a number', 5],
  ])('L26 a blocking record whose reason is %s still blocks, with the default text', (_label, reason) => {
    for (const record of [{ blocked_all: true, reason }, { blocked_versions: ['1.0.0'], reason }]) {
      resetBlocklistForTest(() => withNpm({ 'evil-x': record }));
      const r = checkMaliciousPackage('evil-x', '1.0.0', 'npm');
      expect(r.blocked).toBe(true);
      expect(typeof r.reason).toBe('string');
      expect(r.reason).toMatch(/evil-x/);
    }
  });

  it('L28 a throw inside a local check gives unavailable for that package, never a clean result', () => {
    const boom = () => { throw new TypeError('boom'); };
    const r = localCheck('evil-x', '1.0.0', 'npm', { malicious: boom });
    expect(r.deny).toBeUndefined();
    expect(r.unavailable).toMatch(/evil-x.*boom/);
  });

  // Item 2: a clear block signal wins over a malformed sibling field.
  it.each([
    ['blocked_all true beside blocked_versions that is a string', { blocked_all: true, blocked_versions: '1.0.0' }],
    ['blocked_all true beside blocked_versions null', { blocked_all: true, blocked_versions: null }],
    ['a matching version beside a null', { blocked_versions: ['1.0.0', null] }],
    ['a matching version beside blocked_all that is a string', { blocked_all: 'no', blocked_versions: ['1.0.0'] }],
  ])('L29 %s: blocked', (_label, record) => {
    resetBlocklistForTest(() => withNpm({ 'evil-x': record }));
    expect(checkMaliciousPackage('evil-x', '1.0.0', 'npm').blocked).toBe(true);
  });

  // Item 4: two keys that normalise to one name keep the stricter record, in either order.
  const ALL = { blocked_all: true };
  const NONE = { blocked_versions: [] as string[] };
  it.each([
    ['block then clean', ALL, NONE],
    ['clean then block', NONE, ALL],
    ['one version then another', { blocked_versions: ['1.0.0'] }, { blocked_versions: ['2.0.0'] }],
    ['another version then this one', { blocked_versions: ['2.0.0'] }, { blocked_versions: ['1.0.0'] }],
    ['null then block', null, ALL],
  ])('L30 colliding keys, %s: blocked', (_label, first, second) => {
    resetBlocklistForTest(() => JSON.stringify({ npm: { 'Evil-X': first, 'evil-x': second }, pypi: { 'evil-x': first, evil_x: second } }));
    expect(checkMaliciousPackage('evil-x', '1.0.0', 'npm').blocked).toBe(true);
    expect(checkMaliciousPackage('evil.x', '1.0.0', 'pypi').blocked).toBe(true);
  });

  it.each([
    ['null then clean', null, NONE],
    ['clean then null', NONE, null],
  ])('L30b colliding keys, %s: unavailable', (_label, first, second) => {
    resetBlocklistForTest(() => JSON.stringify({ npm: { 'Evil-X': first, 'evil-x': second }, pypi: {} }));
    expect(checkMaliciousPackage('evil-x', '1.0.0', 'npm').unavailable).toMatch(/malformed/i);
  });

  it('L22 every record of the real blocklist is well formed (a bad row from the daily job would fail here)', () => {
    resetBlocklistForTest(null);
    const real = JSON.parse(readFileSync(srcJson, 'utf8')) as Record<'npm' | 'pypi', Record<string, unknown>>;
    const bad: string[] = [];
    for (const eco of ['npm', 'pypi'] as const) {
      for (const name of Object.keys(real[eco])) {
        if (checkMaliciousPackage(name, undefined, eco).unavailable) bad.push(`${eco}:${name}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('L7 cargo and go never read the file and are never unavailable', () => {
    let calls = 0;
    resetBlocklistForTest(() => { calls++; throw new Error('should not be read'); });
    expect(checkMaliciousPackage('serde', '1.0.0', 'cargo' as never)).toEqual({ blocked: false });
    expect(checkMaliciousPackage('gin', undefined, 'go' as never)).toEqual({ blocked: false });
    expect(calls).toBe(0);
  });

  it('L8 a good file still blocks a listed version and warns on an unpinned listed name', () => {
    resetBlocklistForTest(() => GOOD);
    expect(checkMaliciousPackage('event-stream', '3.3.6', 'npm')).toMatchObject({ blocked: true });
    expect(checkMaliciousPackage('litellm', undefined, 'pypi').warning).toMatch(/1\.82\.8/);
    expect(checkMaliciousPackage('left-pad', undefined, 'npm')).toEqual({ blocked: false });
  });

  it('L8b with no seam the reader finds the real file: a listed package blocks', () => {
    resetBlocklistForTest(null);
    expect(checkMaliciousPackage('event-stream', '3.3.6', 'npm').blocked).toBe(true);
  });
});

describe('the built hook', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  /** A temp folder holding a copy of the bundle, and the JSON beside it only when asked. */
  function stage(withJson: boolean): string {
    const dir = mkdtempSync(join(tmpdir(), 'pig-lazy-'));
    dirs.push(dir);
    copyFileSync(dist, join(dir, 'package-install-guard.mjs'));
    if (withJson) copyFileSync(srcJson, join(dir, 'malicious-packages.json'));
    return dir;
  }

  function run(dir: string, command: string, opts: { env?: Record<string, string>; extra?: Record<string, unknown> } = {}): { decision?: string; reason: string; crashes: string[] } {
    const rcHome = mkdtempSync(join(tmpdir(), 'pig-lazy-rc-'));
    const cwd = mkdtempSync(join(tmpdir(), 'pig-lazy-cwd-'));
    dirs.push(rcHome, cwd);
    mkdirSync(join(rcHome, 'AppData', 'Roaming'), { recursive: true });
    writeFileSync(join(cwd, 'package-lock.json'), '{"lockfileVersion":3,"packages":{}}');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CCV3_GUARD_DECISIONS_LOG: join(rcHome, 'guard-decisions.jsonl'),
      PIG_STUB_AGE_HOURS: '2400', PIG_STUB_NEXT_HOURS: '2400', PIG_STUB_OSV_MAL: '', PIG_STUB_OSV_CRIT: '',
      PIG_STUB_REGISTRY_MODE: '', PIG_STUB_REGISTRY_ONLY: '',
      CCV3_GUARD_RC_HOME: rcHome, APPDATA: join(rcHome, 'AppData', 'Roaming'),
    };
    delete env.VITEST;
    delete env.VITEST_WORKER_ID;
    // A run that has no person to answer comes from these three variables; start every row as an attended session.
    delete env.CLAUDE_CODE_SESSION_ATTENDED;
    delete env.CLAUDE_AGENT_ID;
    delete env.CI;
    Object.assign(env, opts.env);
    const res = spawnSync(process.execPath, ['-r', netStub, join(dir, 'package-install-guard.mjs')], {
      input: JSON.stringify({ session_id: 'test-session', tool_name: 'Bash', tool_input: { command }, cwd, ...opts.extra }),
      encoding: 'utf8', timeout: 20_000, env,
    });
    expect(res.status).toBe(0);
    const out = JSON.parse(res.stdout.trim().split('\n').pop()!);
    // A crashed guard allows (main().catch), so the decision alone cannot show a crash: read the error rows of its log.
    const log = join(rcHome, 'guard-decisions.jsonl');
    const crashes = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('"kind":"error"')) : [];
    return { decision: out.hookSpecificOutput?.permissionDecision, reason: out.hookSpecificOutput?.permissionDecisionReason ?? '', crashes };
  }

  // L9a (seat, 19:50 CST 12-13): a name from the list also sits in the typosquat list ("litellm"), so quoted names cannot pass.
  // esbuild writes a bundled JSON as an object literal under a `// src/shared/malicious-packages.json` section comment, with
  // `blocked_versions: [` entries. The guard code only reads `entry.blocked_versions`, so neither marker occurs without the data.
  it('L9a the bundle no longer holds the blocklist data (it is read at run time)', () => {
    expect(existsSync(dist)).toBe(true);
    expect(holdsBlocklistData(readFileSync(dist, 'utf8'))).toBe(false);
  });

  it('L9a-stub the same check passes on a bundle that has the guard code but not the data', () => {
    const stub = 'function f(entry){ if (entry.blocked_versions && Array.isArray(entry.blocked_versions)) return `${entry.blocked_versions.join(", ")}`; }\nconst typo = ["litellm","requests"];\n';
    expect(holdsBlocklistData(stub)).toBe(false);
  });

  // The old shape, inline (CI checks out at depth 1, so no git call): the section line and one entry literal as esbuild wrote them on main.
  const OLD_SHAPE = [
    'function checkMaliciousPackage() {}',
    '// src/shared/malicious-packages.json',
    'var malicious_packages_default = {',
    '  pypi: {',
    '    litellm: {',
    '      blocked_versions: [',
    '        "1.82.7",',
    '        "1.82.8"',
    '      ],',
    '    },',
    '  },',
    '};',
  ].join('\n');

  it('L9a-old the same check fails on the old bundle shape (section line and an entry literal)', () => {
    expect(holdsBlocklistData(OLD_SHAPE)).toBe(true);
  });

  it('L9a-old-section the section comment alone is enough, and so is an entry literal alone', () => {
    expect(holdsBlocklistData('// src/shared/malicious-packages.json\nvar x = {};')).toBe(true);
    expect(holdsBlocklistData('var x = { blocked_versions: [ "1.0.0" ] };')).toBe(true);
  });

  it('L9b with the file gone, a listed install is asked or denied, never allowed, and the reason names the blocklist', () => {
    const r = run(stage(false), 'npm install event-stream@3.3.6');
    expect(['ask', 'deny']).toContain(r.decision);
    expect(r.reason).toMatch(/blocklist/i);
    expect(r.reason).not.toMatch(/Known malicious/);
  });

  it('L9c with the file gone, an unlisted install is also asked or denied (the guard cannot tell)', () => {
    const r = run(stage(false), 'npm install left-pad@1.3.0');
    expect(['ask', 'deny']).toContain(r.decision);
    expect(r.reason).toMatch(/blocklist/i);
  });

  it('L9d with a file that is not JSON, the install is asked or denied', () => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), '{"npm": ');
    expect(['ask', 'deny']).toContain(run(dir, 'npm install left-pad@1.3.0').decision);
  });

  // Aegis (19:35 CST 12-13): the ask must become a deny where no person can answer. isUnattended misses a headless run
  // (CLAUDE_CODE_SESSION_ATTENDED=0) and a subagent that has agent_id in the payload but no CLAUDE_AGENT_ID in its env.
  it('L11 an attended session with the file gone gets an ask (not a deny)', () => {
    expect(run(stage(false), 'npm install left-pad@1.3.0').decision).toBe('ask');
  });

  it('L12 a headless session (CLAUDE_CODE_SESSION_ATTENDED=0) with the file gone gets a deny', () => {
    const r = run(stage(false), 'npm install left-pad@1.3.0', { env: { CLAUDE_CODE_SESSION_ATTENDED: '0' } });
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/blocklist/i);
  });

  it('L13 a subagent call (agent_id in the payload) with the file gone gets a deny', () => {
    expect(run(stage(false), 'npm install left-pad@1.3.0', { extra: { agent_id: 'agent-1' } }).decision).toBe('deny');
  });

  // L14 already denies through isUnattended before fix 6: it pins that the fix did not loosen bypass. L12 and L13 are the rows that test fix 6.
  it('L14 a bypass-permissions session with the file gone still gets a deny (isUnattended, unchanged)', () => {
    expect(run(stage(false), 'npm install left-pad@1.3.0', { extra: { permission_mode: 'bypassPermissions' } }).decision).toBe('deny');
  });

  it('L15 an unrelated ask in a headless session stays an ask (only the blocklist ask follows overrideLocked)', () => {
    const r = run(stage(true), 'npm install left-pad@1.3.0 --registry https://example.org/', { env: { CLAUDE_CODE_SESSION_ATTENDED: '0' } });
    expect(r.decision).toBe('ask');
    expect(r.reason).toMatch(/Custom package index/);
  });

  it('L16 the remedy names the repo checkout and forbids ~/.claude/hooks', () => {
    const r = run(stage(false), 'npm install left-pad@1.3.0');
    expect(r.reason).toContain('~/continuous-claude/.claude/hooks');
    expect(r.reason).toContain('never in ~/.claude/hooks');
  });

  it('L17 two install segments give the blocklist ask once', () => {
    const r = run(stage(false), 'npm install left-pad@1.3.0 && npm install is-odd@3.0.1');
    expect(r.reason.split('could not be read').length - 1).toBe(1);
  });

  it('L9d2 a file that is not JSON names the blocklist in the reason', () => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), '{"npm": ');
    expect(run(dir, 'npm install left-pad@1.3.0').reason).toMatch(/blocklist/i);
  });

  // The built hook with a null record (CLI run 1, seat 21:39): ask when attended, deny when not; a good record beside it still denies.
  const NULL_RECORD_FILE = '{"npm":{"event-stream":null,"flatmap-stream":{"blocked_versions":["0.1.1"]}},"pypi":{}}';

  it('L23 a null record for the installed package: ask when attended, not allow', () => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), NULL_RECORD_FILE);
    const r = run(dir, 'npm install event-stream@3.3.6');
    expect(r.decision).toBe('ask');
    expect(r.reason).toMatch(/malformed/i);
    expect(r.reason).not.toMatch(/Known malicious/);
  });

  it('L24 a null record for the installed package: deny when headless', () => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), NULL_RECORD_FILE);
    expect(run(dir, 'npm install event-stream@3.3.6', { env: { CLAUDE_CODE_SESSION_ATTENDED: '0' } }).decision).toBe('deny');
  });

  it('L25 a good record beside the null one still denies its own package as known malicious', () => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), NULL_RECORD_FILE);
    const r = run(dir, 'npm install flatmap-stream@0.1.1');
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/Known malicious/);
  });

  it('L25b with the null record present, an unlisted install is not asked about the blocklist', () => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), NULL_RECORD_FILE);
    const r = run(dir, 'npm install left-pad@1.3.0');
    expect(r.reason).not.toMatch(/blocklist/i);
    expect(r.crashes).toEqual([]);
  });

  const withFile = (npm: Record<string, unknown>): string => {
    const dir = stage(false);
    writeFileSync(join(dir, 'malicious-packages.json'), JSON.stringify({ npm, pypi: {} }));
    return dir;
  };

  it.each([
    ['attended', {}],
    ['headless', { CLAUDE_CODE_SESSION_ATTENDED: '0' }],
  ])('L27 a blocking record with a reason that is not a string denies, %s, and does not crash', (_label, env) => {
    const r = run(withFile({ 'evil-x': { blocked_all: true, reason: { toString: 0 } } }), 'npm install evil-x@1.0.0', { env });
    expect(r.crashes).toEqual([]);
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/Known malicious/);
  });

  it('L29b blocked_all true beside a bad blocked_versions denies when attended', () => {
    const r = run(withFile({ 'evil-x': { blocked_all: true, blocked_versions: null } }), 'npm install evil-x@1.0.0');
    expect(r.decision).toBe('deny');
  });

  it.each([
    ['one command', 'npm install evil-x@1.0.0 evil-y@1.0.0'],
    ['two segments', 'npm install evil-x@1.0.0 && npm install evil-y@1.0.0'],
  ])('L31 the ask names every malformed package and says to correct the record, %s', (_label, command) => {
    const r = run(withFile({ 'evil-x': null, 'evil-y': {} }), command);
    expect(r.decision).toBe('ask');
    expect(r.reason).toContain('record for "evil-x"');
    expect(r.reason).toContain('record for "evil-y"');
    expect(r.reason).toMatch(/correct .*src\/shared\/malicious-packages\.json/i);
    expect(r.reason.split('could not be read').length - 1).toBe(1);
  });

  it('L10 with the file beside the bundle, a listed version is denied as known malicious', () => {
    const r = run(stage(true), 'npm install event-stream@3.3.6');
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/Known malicious/);
  });

  it('L10b with the file beside the bundle, an unlisted pinned install is not stopped by the blocklist', () => {
    const r = run(stage(true), 'npm install left-pad@1.3.0');
    expect(r.reason).not.toMatch(/blocklist/i);
    expect(r.crashes).toEqual([]);
  });
});

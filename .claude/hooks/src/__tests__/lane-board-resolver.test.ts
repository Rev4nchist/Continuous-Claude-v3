/**
 * Lane board resolver: drift test plus behaviour.
 *
 * The resolver lives in two copies (a hook module and a plain-JS twin for lane.mjs).
 * Every case runs against BOTH and asserts equal output, so a change to one copy
 * that is not mirrored in the other fails here.
 *
 * Fixtures are real folders under os.tmpdir(). The resolver never stats registry
 * roots, so some registry roots deliberately point at folders that do not exist.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as tsTwin from '../shared/lane-board.js';

// The .mjs twin sits outside tsc's rootDir, so load it by URL at run time.
const mjsUrl = pathToFileURL(path.resolve(__dirname, '../../../../scripts/coordination/lane-board.mjs')).href;
const mjsTwin: typeof tsTwin = await import(/* @vite-ignore */ mjsUrl);

type Opts = Parameters<typeof tsTwin.resolveBoard>[1];
type Result = ReturnType<typeof tsTwin.resolveBoard>;

let tmp: string;
const mk = (...parts: string[]): string => {
  const p = path.join(tmp, ...parts);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
const writeRegistry = (projects: Array<Record<string, unknown>>): string => {
  const file = path.join(tmp, 'registry.json');
  fs.writeFileSync(file, JSON.stringify({ version: '1.0', projects }));
  return file;
};
const entry = (name: string, p: string, extra: Record<string, unknown> = {}) => ({
  name,
  path: p,
  status: 'active',
  ...extra,
});

/** Run one resolver call on both twins, assert equal output, return it. */
const both = (cwd: string, opts: Opts = {}): Result => {
  const a = tsTwin.resolveBoard(cwd, opts);
  const b = mjsTwin.resolveBoard(cwd, opts);
  expect(b).toEqual(a);
  return a;
};
/** Same for a call that must throw: both twins throw the same message. */
const bothThrow = (cwd: string, opts: Opts): string => {
  const msgs = [tsTwin, mjsTwin].map((t) => {
    try {
      t.resolveBoard(cwd, opts);
    } catch (e) {
      return (e as Error).message;
    }
    return '<no throw>';
  });
  expect(msgs[1]).toBe(msgs[0]);
  return msgs[0];
};

beforeEach(() => {
  // realpath: os.tmpdir() can be an 8.3 short name on Windows; the resolver realpaths the cwd.
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lane-board-')));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('twin drift', () => {
  it('both copies export the same names', () => {
    expect(Object.keys(mjsTwin).sort()).toEqual(Object.keys(tsTwin).sort());
    expect(Object.keys(tsTwin).sort()).toEqual([
      'DEFAULT_BOARD', 'artifactIdOf', 'boardArtifact', 'boardArtifactProblem', 'boardRoots', 'isHeadless', 'laneCliCmd', 'laneShimPath', 'loadRegistry',
      'normalizeRoot', 'pendingKey', 'primaryRepo', 'registryConflicts', 'renderBoardCmd', 'resolveBoard', 'wmKey',
    ]);
  });

  it('normalizeRoot agrees on awkward inputs', () => {
    for (const p of ['C:\\Users\\Dave\\Proj\\', '/c/Users/Dave', '/C/Users', 'c:/a//b/', '\\\\?\\C:\\x\\y', 'rel/path', '']) {
      expect(mjsTwin.normalizeRoot(p)).toBe(tsTwin.normalizeRoot(p));
    }
  });
});

describe('derived helpers (PR2 exports), both twins', () => {
  const env = { CCV3_USER_HOME: 'C:\\Users\\Dave\\' } as Record<string, string>;

  it('DEFAULT_BOARD is continuous-claude in both', () => {
    expect(tsTwin.DEFAULT_BOARD).toBe('continuous-claude');
    expect(mjsTwin.DEFAULT_BOARD).toBe('continuous-claude');
  });

  it('wmKey: bare id on the default board, id@board elsewhere', () => {
    for (const t of [tsTwin, mjsTwin]) {
      expect(t.wmKey('abc', 'continuous-claude')).toBe('abc');
      expect(t.wmKey('abc', 'greymatter')).toBe('abc@greymatter');
    }
  });

  it('primaryRepo / laneShimPath / laneCliCmd / renderBoardCmd: forward slashes, CCV3_USER_HOME wins, no trailing slash', () => {
    for (const t of [tsTwin, mjsTwin]) {
      expect(t.primaryRepo(env)).toBe('C:/Users/Dave/continuous-claude');
      expect(t.laneShimPath(env)).toBe('C:/Users/Dave/.claude/scripts/lane.mjs');
      expect(t.laneCliCmd(env)).toBe('node C:/Users/Dave/.claude/scripts/lane.mjs');
      expect(t.renderBoardCmd('zz', env)).toBe(
        'node C:/Users/Dave/continuous-claude/scripts/coordination/render-board.mjs --project zz',
      );
    }
  });

  it('primaryRepo falls back to os.homedir() with forward slashes and never prints a literal ~', () => {
    const home = os.homedir().replace(/\\/g, '/').replace(/\/+$/, '');
    for (const t of [tsTwin, mjsTwin]) {
      expect(t.primaryRepo({})).toBe(`${home}/continuous-claude`);
      expect(t.laneCliCmd({})).not.toContain('~');
      expect(t.laneCliCmd({})).not.toContain('\\');
    }
  });

  it('pendingKey: wmKey with every char outside [A-Za-z0-9@_-] replaced by _', () => {
    for (const t of [tsTwin, mjsTwin]) {
      expect(t.pendingKey('abc-123', 'continuous-claude')).toBe('abc-123');
      expect(t.pendingKey('abc-123', 'green')).toBe('abc-123@green');
      expect(t.pendingKey('../a b', 'x')).toBe('___a_b@x');
    }
  });

  describe('boardArtifact', () => {
    const write = (body: unknown): string => {
      const f = path.join(tmp, 'artifacts.json');
      fs.writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body));
      return f;
    };
    // Hermetic: a call that names no registry reads an empty one, never ~/.claude/project-registry.json.
    // A call that names no artifacts.json or home reads a temp home that holds the fallback id, never
    // <real home>/continuous-claude/.claude/artifacts.json (the default-id check of a non-default board reads it).
    const hermeticHome = (): string => {
      const home = path.join(tmp, 'hermetic-home');
      fs.mkdirSync(path.join(home, 'continuous-claude', '.claude'), { recursive: true });
      fs.writeFileSync(path.join(home, 'continuous-claude', '.claude', 'artifacts.json'), JSON.stringify({ artifacts: [
        { id: 'agentic-os-lane-board', url: 'https://claude.ai/artifact/RtrTNVfAq9uowmb2tfbzid', publish_from: 'lane-board.html' },
      ] }));
      return home;
    };
    const run = (board: string, opts: Parameters<typeof tsTwin.boardArtifact>[1] = {}) => {
      const empty = path.join(tmp, 'empty-registry.json');
      fs.writeFileSync(empty, JSON.stringify({ projects: [] }));
      const o = { registryPath: empty, ...opts, env: { CCV3_USER_HOME: hermeticHome(), ...opts.env } };
      const a = tsTwin.boardArtifact(board, o);
      expect(mjsTwin.boardArtifact(board, o)).toEqual(a);
      return a;
    };

    it('the default board reads the entry whose id is agentic-os-lane-board', () => {
      const f = write({ artifacts: [
        { id: 'other', url: 'https://claude.ai/artifact/AAA', publish_from: 'x.html' },
        { id: 'agentic-os-lane-board', url: 'https://claude.ai/artifact/GGG111', publish_from: 'page.html' },
      ] });
      expect(run('continuous-claude', { artifactsPath: f })).toEqual({
        id: 'GGG111', url: 'https://claude.ai/artifact/GGG111', publishFrom: 'page.html',
      });
    });

    it('no other board has an artifact, even when an entry carries a board field', () => {
      const f = write({ artifacts: [
        { id: 'lane-board-g', board: 'greymatter', url: 'https://claude.ai/artifact/GGG111', publish_from: 'lane-board-greymatter.html' },
      ] });
      expect(run('greymatter', { artifactsPath: f })).toBeNull();
      expect(run('zz-board', { artifactsPath: f })).toBeNull();
    });

    /** boardArtifactProblem on both twins, equal output. */
    const problem = (board: string, opts: Parameters<typeof tsTwin.boardArtifactProblem>[1] = {}) => {
      const o = { ...opts, env: { CCV3_USER_HOME: hermeticHome(), ...opts.env } };
      const p = tsTwin.boardArtifactProblem(board, o);
      expect(mjsTwin.boardArtifactProblem(board, o)).toEqual(p);
      return p;
    };

    // Card coord-board-id-followup: no fixed fallback id. A fixed id names the wrong page after an account switch.
    it('F1: a missing file gives null and the reason "missing or unreadable" for the default board', () => {
      const missing = path.join(tmp, 'nope.json');
      expect(run('continuous-claude', { artifactsPath: missing })).toBeNull();
      expect(problem('continuous-claude', { artifactsPath: missing })).toBe(`${missing} is missing or unreadable`);
    });

    it('F2: a file that is not JSON gives null and the reason "not valid JSON"', () => {
      const corrupt = write('{not json');
      expect(run('continuous-claude', { artifactsPath: corrupt })).toBeNull();
      expect(problem('continuous-claude', { artifactsPath: corrupt })).toBe(`${corrupt} is not valid JSON`);
    });

    it('F2b: no agentic-os-lane-board entry (none, or only another id) gives null and the reason "no entry"', () => {
      for (const body of [{ artifacts: [] }, { artifacts: [{ id: 'something-else', board: 'continuous-claude', url: 'https://claude.ai/artifact/NEW999' }] }, {}]) {
        const f = write(body);
        expect(run('continuous-claude', { artifactsPath: f })).toBeNull();
        expect(problem('continuous-claude', { artifactsPath: f })).toBe(`${f} has no agentic-os-lane-board entry`);
      }
    });

    it('F3: a url that is not strict https://claude.ai/artifact/<id> gives null and the strict-url reason (behaviour change: the loose /artifact/<id> match is gone)', () => {
      for (const url of ['https://evil.example/artifact/XYZ1', 'https://claude.ai/artifact/XYZ1?x=1', 'claude.ai/artifact/XYZ1', 42]) {
        const f = write({ artifacts: [{ id: 'agentic-os-lane-board', url, publish_from: 'lane-board.html' }] });
        expect(run('continuous-claude', { artifactsPath: f })).toBeNull();
        expect(problem('continuous-claude', { artifactsPath: f })).toBe(
          `the agentic-os-lane-board url in ${f} is not https://claude.ai/artifact/<id>`,
        );
      }
    });

    it('F3b: the live entry of this repo passes the strict check', () => {
      const live = path.resolve(__dirname, '../../../artifacts.json');
      const page = run('continuous-claude', { artifactsPath: live });
      expect(page?.url).toMatch(/^https:\/\/claude\.ai\/artifact\/[A-Za-z0-9_-]+$/);
      expect(problem('continuous-claude', { artifactsPath: live })).toBeNull();
    });

    it('F4: a good entry gives the page and no reason', () => {
      const f = write({ artifacts: [{ id: 'agentic-os-lane-board', url: 'https://claude.ai/artifact/NEW999', publish_from: 'lane-board.html' }] });
      expect(run('continuous-claude', { artifactsPath: f })).toEqual({
        id: 'NEW999', url: 'https://claude.ai/artifact/NEW999', publishFrom: 'lane-board.html',
      });
      expect(problem('continuous-claude', { artifactsPath: f })).toBeNull();
    });

    it('F5: another board never gets a reason, whatever artifacts.json holds', () => {
      for (const f of [path.join(tmp, 'nope.json'), write('{not json'), write({ artifacts: [] })]) {
        expect(run('greymatter', { artifactsPath: f })).toBeNull();
        expect(problem('greymatter', { artifactsPath: f })).toBeNull();
      }
    });

    it('finds <primaryRepo>/.claude/artifacts.json through opts.env', () => {
      const home = path.join(tmp, 'home');
      fs.mkdirSync(path.join(home, 'continuous-claude', '.claude'), { recursive: true });
      fs.writeFileSync(path.join(home, 'continuous-claude', '.claude', 'artifacts.json'),
        JSON.stringify({ artifacts: [{ id: 'agentic-os-lane-board', url: 'https://claude.ai/artifact/ZZ1', publish_from: 'z.html' }] }));
      expect(run('continuous-claude', { env: { CCV3_USER_HOME: home } })?.id).toBe('ZZ1');
    });

    describe('laneArtifact on a non-default board (Option B)', () => {
      const URL_A = 'https://claude.ai/artifact/KaD7X6HnLKHKjzz7cecUVF';
      const URL_B = 'https://claude.ai/artifact/UcUbP216jcKLNQLb18TL7Y';
      const URL_C = 'https://claude.ai/artifact/Zq3mW8rTnV5xHb2yPd4LsA';
      const reg = (projects: Array<Record<string, unknown>>) => ({ registryPath: writeRegistry(projects) });
      const gm = (extra: Record<string, unknown> = {}) => entry('GreyMatter Design', 'D:/GreyMatter.Design', { key: 'greymatter-design', ...extra });

      it('an active entry with board === key and a laneArtifact gives id, rebuilt url and lane-board-<key>.html', () => {
        expect(run('greymatter-design', reg([gm({ laneArtifact: URL_A })]))).toEqual({
          id: 'KaD7X6HnLKHKjzz7cecUVF', url: URL_A, publishFrom: 'lane-board-greymatter-design.html',
        });
      });

      it('no laneArtifact, or an inactive entry, or an unknown board gives null (no fallback)', () => {
        expect(run('greymatter-design', reg([gm()]))).toBeNull();
        expect(run('greymatter-design', reg([gm({ laneArtifact: URL_A, status: 'inactive' })]))).toBeNull();
        expect(run('nope', reg([gm({ laneArtifact: URL_A })]))).toBeNull();
      });

      it('a url that fails the strict check gives null', () => {
        for (const bad of [
          'https://evil.example/artifact/x', 'http://claude.ai/artifact/abc', 'https://claude.ai/artifact/abc/extra',
          'https://claude.ai/artifact/abc?x=1', 'https://claude.ai/artifact/', 'https://claude.ai.evil.example/artifact/abc',
          ' https://claude.ai/artifact/abc', 'https://claude.ai/artifact/abc\n', 'https://Claude.ai/artifact/abc', 42,
        ]) {
          expect(run('greymatter-design', reg([gm({ laneArtifact: bad })]))).toBeNull();
        }
      });

      it('a board key that is not a plain board key gives null', () => {
        for (const bad of ['A', '-x', 'a b', '../x', '']) {
          expect(run(bad, reg([entry('Bad', 'D:/bad', { key: bad, laneArtifact: URL_A })]))).toBeNull();
        }
      });

      it('an id used by two boards, or equal to the default board id, gives null', () => {
        const two = reg([gm({ laneArtifact: URL_A }), entry('Other', 'D:/other', { key: 'other', laneArtifact: URL_A })]);
        expect(run('greymatter-design', two)).toBeNull();
        expect(run('other', two)).toBeNull();
        const own = reg([gm({ laneArtifact: 'https://claude.ai/artifact/RtrTNVfAq9uowmb2tfbzid' })]);
        expect(run('greymatter-design', own)).toBeNull();
        const distinct = reg([gm({ laneArtifact: URL_A }), entry('Other', 'D:/other', { key: 'other', laneArtifact: URL_B })]);
        expect(run('greymatter-design', distinct)?.id).toBe('KaD7X6HnLKHKjzz7cecUVF');
        expect(run('other', distinct)?.id).toBe('UcUbP216jcKLNQLb18TL7Y');
      });

      it('an id equal to the default board id from artifacts.json also gives null', () => {
        const f = write({ artifacts: [{ id: 'agentic-os-lane-board', url: URL_A, publish_from: 'lane-board.html' }] });
        expect(run('greymatter-design', { ...reg([gm({ laneArtifact: URL_A })]), artifactsPath: f })).toBeNull();
      });

      it('a nested entry (laneBoard set) never gives its own key a page, and cannot lend one to its parent board', () => {
        // Three DISTINCT urls: no duplicate-id rule can hide a missing `e.board === e.key` filter.
        const projects = [
          gm({ laneArtifact: URL_A }),
          entry('Agentic OS', 'D:/os', { key: 'agentic-os', laneBoard: 'continuous-claude', laneArtifact: URL_B }),
          entry('Sub', 'D:/gm/sub', { key: 'gm-sub', laneBoard: 'greymatter-design', laneArtifact: URL_C }),
        ];
        expect(run('agentic-os', reg(projects))).toBeNull();
        expect(run('gm-sub', reg(projects))).toBeNull();
        expect(run('greymatter-design', reg(projects))?.id).toBe('KaD7X6HnLKHKjzz7cecUVF');
        expect(run('continuous-claude', reg(projects))?.id).toBe('RtrTNVfAq9uowmb2tfbzid');
      });

      it('a nested entry that repeats a real board id does not void that board', () => {
        const projects = [
          gm({ laneArtifact: URL_A }),
          entry('Sub', 'D:/gm/sub', { key: 'gm-sub', laneBoard: 'greymatter-design', laneArtifact: URL_A }),
        ];
        expect(run('greymatter-design', reg(projects))?.id).toBe('KaD7X6HnLKHKjzz7cecUVF');
      });

      it('two registry entries with the same key give null (no first-wins guess)', () => {
        const twice = reg([gm({ laneArtifact: URL_A }), entry('GreyMatter Again', 'D:/gm2', { key: 'greymatter-design', laneArtifact: URL_B })]);
        expect(run('greymatter-design', twice)).toBeNull();
      });

      it('a stray laneArtifact on the continuous-claude entry is not another board\'s duplicate', () => {
        const stray = entry('CCv3', 'D:/ccv3', { key: 'continuous-claude', laneArtifact: URL_A });
        expect(run('greymatter-design', reg([stray, gm({ laneArtifact: URL_A })]))?.id).toBe('KaD7X6HnLKHKjzz7cecUVF');
      });

      it('laneArtifact on the continuous-claude entry is ignored: artifacts.json and the fallback still win', () => {
        const projects = [entry('CCv3', 'D:/ccv3', { key: 'continuous-claude', laneArtifact: URL_B })];
        expect(run('continuous-claude', reg(projects))?.id).toBe('RtrTNVfAq9uowmb2tfbzid');
        const f = write({ artifacts: [{ id: 'agentic-os-lane-board', url: 'https://claude.ai/artifact/GGG111', publish_from: 'page.html' }] });
        expect(run('continuous-claude', { ...reg(projects), artifactsPath: f })).toEqual({
          id: 'GGG111', url: 'https://claude.ai/artifact/GGG111', publishFrom: 'page.html',
        });
      });

      it('reads the registry from opts.env.LANE_REGISTRY_PATH when registryPath is absent, and loadRegistry exposes the raw string', () => {
        const file = writeRegistry([gm({ laneArtifact: URL_A })]);
        // CCV3_USER_HOME keeps the default-id check off the real <home>/continuous-claude/.claude/artifacts.json.
        const env = { LANE_REGISTRY_PATH: file, CCV3_USER_HOME: hermeticHome() };
        const a = tsTwin.boardArtifact('greymatter-design', { env });
        expect(mjsTwin.boardArtifact('greymatter-design', { env })).toEqual(a);
        expect(a?.id).toBe('KaD7X6HnLKHKjzz7cecUVF');
        const rows = tsTwin.loadRegistry({ registryPath: file });
        expect(mjsTwin.loadRegistry({ registryPath: file })).toEqual(rows);
        expect(rows[0].artifact).toBe(URL_A);
        const none = tsTwin.loadRegistry({ registryPath: writeRegistry([gm()]) });
        expect(none[0].artifact).toBeNull();
      });
    });
  });
});

describe('normalizeRoot', () => {
  it('folds backslashes, case and trailing slash', () => {
    expect(tsTwin.normalizeRoot('C:\\Users\\Dave\\Proj\\')).toBe('c:/users/dave/proj');
  });
  it('folds a leading /c/ to c:/', () => {
    expect(tsTwin.normalizeRoot('/c/Users/Dave')).toBe('c:/users/dave');
    expect(tsTwin.normalizeRoot('/C/Users/')).toBe('c:/users');
  });
  it('strips the extended-length prefix', () => {
    expect(tsTwin.normalizeRoot('\\\\?\\C:\\x\\y')).toBe('c:/x/y');
  });
});

describe('registry matching', () => {
  it('matches a subfolder and the root itself', () => {
    const foo = mk('a', 'foo');
    const sub = mk('a', 'foo', 'sub', 'deep');
    const registry = writeRegistry([entry('Foo', foo)]);
    expect(both(foo, { registryPath: registry })).toMatchObject({ key: 'foo', source: 'registry' });
    expect(both(sub, { registryPath: registry })).toMatchObject({ key: 'foo', source: 'registry' });
  });

  it('matches across slash style and case', () => {
    const foo = mk('a', 'foo');
    const sub = mk('a', 'foo', 'sub');
    // Registry root written with backslashes and upper case; cwd in the native form.
    const registry = writeRegistry([entry('Foo', foo.replace(/\//g, '\\').toUpperCase())]);
    expect(both(sub, { registryPath: registry })).toMatchObject({ key: 'foo' });
  });

  it.skipIf(process.platform !== 'win32')('matches a Git Bash style /c/ root', () => {
    const foo = mk('a', 'foo');
    const gitBash = '/' + foo[0].toLowerCase() + foo.slice(2).replace(/\\/g, '/');
    const registry = writeRegistry([entry('Foo', gitBash)]);
    expect(both(foo, { registryPath: registry })).toMatchObject({ key: 'foo' });
  });

  it('respects the path-segment boundary: foo does not match foobar', () => {
    const foo = mk('a', 'foo');
    const foobar = mk('a', 'foobar');
    const registry = writeRegistry([entry('Foo', foo)]);
    expect(both(foobar, { registryPath: registry })).toBeNull();
    expect(both(path.join(foobar, 'x'), { registryPath: registry })).toBeNull();
  });

  it('longest matching root wins', () => {
    const outer = mk('p');
    const inner = mk('p', 'inner');
    const registry = writeRegistry([entry('Outer', outer), entry('Inner', inner)]);
    expect(both(path.join(inner, 'x'), { registryPath: registry })).toMatchObject({ key: 'inner' });
    expect(both(mk('p', 'other'), { registryPath: registry })).toMatchObject({ key: 'outer' });
  });

  it('a nested entry with laneBoard maps to the parent board', () => {
    const parent = mk('ccv3');
    const app = mk('ccv3', 'apps', 'os');
    const registry = writeRegistry([
      entry('continuous-claude', parent),
      entry('Agentic OS', app, { laneBoard: 'continuous-claude' }),
    ]);
    const r = both(path.join(app, 'src'), { registryPath: registry });
    expect(r).toMatchObject({ key: 'continuous-claude', source: 'registry', via: 'agentic-os' });
  });

  it('uses the explicit key field instead of the slugified name', () => {
    const d = mk('k');
    const registry = writeRegistry([entry('Some Name!', d, { key: 'custom-key' })]);
    expect(both(d, { registryPath: registry })).toMatchObject({ key: 'custom-key' });
  });

  it('slugifies a name without a key', () => {
    const d = mk('k');
    const registry = writeRegistry([entry('ECG  Lead_Reactivation Engine!', d)]);
    expect(both(d, { registryPath: registry })).toMatchObject({ key: 'ecg-lead-reactivation-engine' });
  });

  it('skips inactive entries', () => {
    const d = mk('gone');
    const registry = writeRegistry([entry('Gone', d, { status: 'inactive' })]);
    expect(both(d, { registryPath: registry })).toBeNull();
  });

  it('an inactive inner entry falls through to the active parent', () => {
    const outer = mk('p');
    const inner = mk('p', 'inner');
    const registry = writeRegistry([entry('Outer', outer), entry('Inner', inner, { status: 'inactive' })]);
    expect(both(inner, { registryPath: registry })).toMatchObject({ key: 'outer' });
  });

  it('accepts in-development entries', () => {
    const d = mk('dev');
    const registry = writeRegistry([entry('Dev', d, { status: 'in-development' })]);
    expect(both(d, { registryPath: registry })).toMatchObject({ key: 'dev' });
  });

  it('resolves under an active root that does not exist on disk (no stat of roots)', () => {
    const dead = path.join(tmp, 'dead-root');
    const registry = writeRegistry([entry('Dead', dead)]);
    expect(both(path.join(dead, 'sub'), { registryPath: registry })).toMatchObject({ key: 'dead' });
  });

  it('falls back to the normalised string when the cwd was deleted', () => {
    const foo = mk('a', 'foo');
    const registry = writeRegistry([entry('Foo', foo)]);
    const gone = path.join(foo, 'deleted', 'child');
    expect(fs.existsSync(gone)).toBe(false);
    expect(both(gone, { registryPath: registry })).toMatchObject({ key: 'foo' });
  });

  it('returns null for an unregistered scratch dir and for the home dir', () => {
    const foo = mk('a', 'foo');
    const registry = writeRegistry([entry('Foo', foo)]);
    expect(both(mk('scratch'), { registryPath: registry })).toBeNull();
    expect(both(os.homedir(), { registryPath: registry })).toBeNull();
  });

  it('returns null for a missing, empty or corrupt registry (fail open)', () => {
    const d = mk('d');
    expect(both(d, { registryPath: path.join(tmp, 'nope.json') })).toBeNull();
    const corrupt = path.join(tmp, 'corrupt.json');
    fs.writeFileSync(corrupt, '{ not json');
    expect(both(d, { registryPath: corrupt })).toBeNull();
    fs.writeFileSync(corrupt, JSON.stringify({ projects: 'nope' }));
    expect(both(d, { registryPath: corrupt })).toBeNull();
  });

  it('reads a registry that starts with a BOM', () => {
    const d = mk('d');
    const file = path.join(tmp, 'bom.json');
    fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ projects: [entry('Bom', d)] }));
    expect(both(d, { registryPath: file })).toMatchObject({ key: 'bom' });
  });

  it('ignores entries with an empty or relative path', () => {
    const d = mk('d');
    const registry = writeRegistry([entry('Empty', ''), entry('Slash', '/'), entry('Rel', 'd')]);
    expect(both(d, { registryPath: registry })).toBeNull();
  });

  it('finds the registry from LANE_REGISTRY_PATH and from HOME', () => {
    const d = mk('d');
    const registry = writeRegistry([entry('Env', d)]);
    expect(both(d, { env: { LANE_REGISTRY_PATH: registry } })).toMatchObject({ key: 'env' });
    const home = mk('home', '.claude');
    fs.copyFileSync(registry, path.join(home, 'project-registry.json'));
    expect(both(d, { env: { HOME: path.dirname(home), USERPROFILE: path.dirname(home) } })).toMatchObject({ key: 'env' });
  });

  it('prefers opts.registryPath over LANE_REGISTRY_PATH', () => {
    const d = mk('d');
    const good = writeRegistry([entry('Good', d)]);
    expect(both(d, { registryPath: good, env: { LANE_REGISTRY_PATH: path.join(tmp, 'nope.json') } })).toMatchObject({ key: 'good' });
  });
});

describe('worktree gitdir fallback', () => {
  const addWorktree = (root: string, name: string, worktreeDir: string, content?: string) => {
    const d = path.join(root, '.git', 'worktrees', name);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'gitdir'), content ?? path.join(worktreeDir, '.git') + '\n');
  };

  it('finds a worktree outside the root through its gitdir file', () => {
    const root = mk('repo');
    const wt = mk('elsewhere', 'wt1');
    addWorktree(root, 'wt1', wt);
    const registry = writeRegistry([entry('Repo', root)]);
    const r = both(path.join(mk('elsewhere', 'wt1', 'src')), { registryPath: registry });
    expect(r).toMatchObject({ key: 'repo', source: 'worktree-gitdir' });
    expect(both(wt, { registryPath: registry })).toMatchObject({ key: 'repo', source: 'worktree-gitdir' });
  });

  it('applies the segment boundary to the worktree dir', () => {
    const root = mk('repo');
    const wt = mk('elsewhere', 'wt1');
    mk('elsewhere', 'wt1x');
    addWorktree(root, 'wt1', wt);
    const registry = writeRegistry([entry('Repo', root)]);
    expect(both(path.join(tmp, 'elsewhere', 'wt1x'), { registryPath: registry })).toBeNull();
  });

  it('honours CRLF in the gitdir file', () => {
    const root = mk('repo');
    const wt = mk('elsewhere', 'wt1');
    addWorktree(root, 'wt1', wt, path.join(wt, '.git') + '\r\n');
    const registry = writeRegistry([entry('Repo', root)]);
    expect(both(wt, { registryPath: registry })).toMatchObject({ key: 'repo' });
  });

  it('does not read worktrees of an inactive root', () => {
    const root = mk('repo');
    const wt = mk('elsewhere', 'wt1');
    addWorktree(root, 'wt1', wt);
    const registry = writeRegistry([entry('Repo', root, { status: 'inactive' })]);
    expect(both(wt, { registryPath: registry })).toBeNull();
  });

  it('prefers the registry prefix match over a worktree match', () => {
    const root = mk('repo');
    const other = mk('other');
    const wt = mk('other', 'wt1');
    addWorktree(root, 'wt1', wt);
    const registry = writeRegistry([entry('Repo', root), entry('Other', other)]);
    expect(both(wt, { registryPath: registry })).toMatchObject({ key: 'other', source: 'registry' });
  });

  it('ignores a gitdir file that names no worktree dir', () => {
    const root = mk('repo');
    addWorktree(root, 'bad', tmp, '/.git\n');
    addWorktree(root, 'bad2', tmp, 'not-absolute/.git\n');
    addWorktree(root, 'bad3', tmp, 'C:/somewhere/else\n');
    const registry = writeRegistry([entry('Repo', root)]);
    expect(both(mk('scratch'), { registryPath: registry })).toBeNull();
  });

  it('reads at most 100 gitdir files per root', () => {
    const root = mk('repo');
    for (let i = 0; i < 100; i++) addWorktree(root, 'a' + String(i).padStart(3, '0'), path.join(tmp, 'filler', String(i)));
    const wt = mk('elsewhere', 'late');
    addWorktree(root, 'z-late', wt);
    const registry = writeRegistry([entry('Repo', root)]);
    expect(both(wt, { registryPath: registry })).toBeNull();
  });

  it('never trusts a .git file planted in the cwd', () => {
    const root = mk('repo');
    addWorktree(root, 'real', mk('elsewhere', 'real'));
    const registry = writeRegistry([entry('Repo', root)]);
    const planted = mk('planted');
    fs.writeFileSync(path.join(planted, '.git'), `gitdir: ${path.join(root, '.git', 'worktrees', 'real')}\n`);
    expect(both(planted, { registryPath: registry })).toBeNull();
    // A planted .git directory with its own gitdir/worktrees layout is ignored too.
    const plantedDir = mk('planted2');
    fs.mkdirSync(path.join(plantedDir, '.git', 'worktrees', 'x'), { recursive: true });
    fs.writeFileSync(path.join(plantedDir, '.git', 'worktrees', 'x', 'gitdir'), path.join(plantedDir, '.git') + '\n');
    expect(both(plantedDir, { registryPath: registry })).toBeNull();
  });

  it('ignores GIT_DIR and GIT_COMMON_DIR, in opts.env and in process.env', () => {
    const root = mk('repo');
    const registry = writeRegistry([entry('Repo', root)]);
    const scratch = mk('scratch');
    const git = { GIT_DIR: path.join(root, '.git'), GIT_COMMON_DIR: path.join(root, '.git'), GIT_WORK_TREE: root };
    expect(both(scratch, { registryPath: registry, env: git })).toBeNull();
    expect(both(root, { registryPath: registry, env: git })).toMatchObject({ key: 'repo' });
    const saved = { d: process.env.GIT_DIR, c: process.env.GIT_COMMON_DIR };
    process.env.GIT_DIR = git.GIT_DIR;
    process.env.GIT_COMMON_DIR = git.GIT_COMMON_DIR;
    try {
      expect(both(scratch, { registryPath: registry })).toBeNull();
    } finally {
      if (saved.d === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved.d;
      if (saved.c === undefined) delete process.env.GIT_COMMON_DIR; else process.env.GIT_COMMON_DIR = saved.c;
    }
  });
});

describe('boardRoots', () => {
  /** Same call on both twins, equal output. */
  const bothRoots = (key: string, opts: Opts = {}): string[] => {
    const a = tsTwin.boardRoots(key, opts);
    expect(mjsTwin.boardRoots(key, opts)).toEqual(a);
    return a;
  };

  it('returns the root of the entry and of every nested entry mapped to the board', () => {
    const parent = mk('ccv3');
    const app = mk('ccv3', 'apps', 'os');
    const other = mk('other');
    const registry = writeRegistry([
      entry('continuous-claude', parent),
      entry('Agentic OS', app, { laneBoard: 'continuous-claude' }),
      entry('Other', other),
    ]);
    const roots = bothRoots('continuous-claude', { registryPath: registry });
    expect(roots).toEqual([tsTwin.normalizeRoot(parent), tsTwin.normalizeRoot(app)]);
    expect(bothRoots('other', { registryPath: registry })).toEqual([tsTwin.normalizeRoot(other)]);
  });

  it('skips inactive entries and entries with an unusable path', () => {
    const live = mk('live');
    const dead = mk('dead');
    const registry = writeRegistry([
      entry('Live', live, { key: 'b' }),
      entry('Dead', dead, { key: 'b', status: 'inactive' }),
      entry('Rel', 'relative/path', { key: 'b' }),
      entry('Empty', '', { key: 'b' }),
    ]);
    expect(bothRoots('b', { registryPath: registry })).toEqual([tsTwin.normalizeRoot(live)]);
  });

  it('an unknown board, a missing registry and a board named by entry key (not board) give []', () => {
    const p = mk('p');
    const registry = writeRegistry([entry('App', p, { key: 'app', laneBoard: 'parent' })]);
    expect(bothRoots('nope', { registryPath: registry })).toEqual([]);
    expect(bothRoots('app', { registryPath: registry })).toEqual([]);
    expect(bothRoots('parent', { registryPath: registry })).toEqual([tsTwin.normalizeRoot(p)]);
    expect(bothRoots('p', { registryPath: path.join(tmp, 'nope.json') })).toEqual([]);
  });

  it('does not repeat a root and reads LANE_REGISTRY_PATH from opts.env', () => {
    const p = mk('p');
    const registry = writeRegistry([entry('P1', p, { key: 'x', laneBoard: 'b' }), entry('P2', p, { key: 'y', laneBoard: 'b' })]);
    expect(bothRoots('b', { env: { LANE_REGISTRY_PATH: registry } })).toEqual([tsTwin.normalizeRoot(p)]);
  });
});

describe('local registry (app boards outside the repo), both twins', () => {
  const writeLocal = (projects: Array<Record<string, unknown>>): string => {
    const file = path.join(tmp, 'local-registry.json');
    fs.writeFileSync(file, JSON.stringify({ version: '1.0', projects }));
    return file;
  };
  const roots = (key: string, opts: Opts): string[] => {
    const a = tsTwin.boardRoots(key, opts);
    expect(mjsTwin.boardRoots(key, opts)).toEqual(a);
    return a;
  };

  it('merges the local entries after the tracked ones, and resolves an app folder from the local file', () => {
    const cc = mk('ccv3');
    const app = mk('apps', 'shop');
    const registry = writeRegistry([entry('continuous-claude', cc)]);
    const local = writeLocal([entry('shop', app)]);
    const rows = tsTwin.loadRegistry({ registryPath: registry, localPath: local });
    expect(mjsTwin.loadRegistry({ registryPath: registry, localPath: local })).toEqual(rows);
    expect(rows.map((e) => e.key)).toEqual(['continuous-claude', 'shop']);
    expect(roots('shop', { registryPath: registry, localPath: local })).toEqual([tsTwin.normalizeRoot(app)]);
    expect(both(app, { registryPath: registry, localPath: local })?.key).toBe('shop');
  });

  it('a key in both files is the tracked entry, and registryConflicts names it on both twins', () => {
    const cc = mk('ccv3');
    const app = mk('apps', 'dup');
    const registry = writeRegistry([entry('Dup', cc, { key: 'dup' })]);
    const local = writeLocal([entry('Dup', app, { key: 'dup' }), entry('Only', mk('apps', 'only'), { key: 'only' })]);
    const rows = tsTwin.loadRegistry({ registryPath: registry, localPath: local });
    expect(mjsTwin.loadRegistry({ registryPath: registry, localPath: local })).toEqual(rows);
    expect(rows.filter((e) => e.key === 'dup').map((e) => e.root)).toEqual([tsTwin.normalizeRoot(cc)]);
    expect(tsTwin.registryConflicts({ registryPath: registry, localPath: local })).toEqual(['dup']);
    expect(mjsTwin.registryConflicts({ registryPath: registry, localPath: local })).toEqual(['dup']);
  });

  it('a local entry wins over an INACTIVE tracked entry of the same key (a tombstone), and it is no conflict; an active tracked entry still wins', () => {
    const old = mk('apps', 'old-path');
    const fresh = mk('apps', 'fresh-path');
    const live = mk('apps', 'live-path');
    const liveLocal = mk('apps', 'live-local');
    const registry = writeRegistry([
      entry('Tomb', old, { key: 'tomb', status: 'inactive' }),
      entry('Live', live, { key: 'live' }),
    ]);
    const local = writeLocal([entry('Tomb', fresh, { key: 'tomb' }), entry('Live', liveLocal, { key: 'live' })]);
    const rows = tsTwin.loadRegistry({ registryPath: registry, localPath: local });
    expect(mjsTwin.loadRegistry({ registryPath: registry, localPath: local })).toEqual(rows);
    const tomb = rows.filter((e) => e.key === 'tomb');
    expect(tomb.map((e) => e.root)).toEqual([tsTwin.normalizeRoot(fresh)]);
    expect(tomb[0].status).toBe('active');
    expect(rows.filter((e) => e.key === 'live').map((e) => e.root)).toEqual([tsTwin.normalizeRoot(live)]);
    expect(tsTwin.registryConflicts({ registryPath: registry, localPath: local })).toEqual(['live']);
    expect(mjsTwin.registryConflicts({ registryPath: registry, localPath: local })).toEqual(['live']);
  });

  it('an inactive local entry over an inactive tracked one resolves the old path to nothing', () => {
    const old = mk('apps', 'old-path');
    const registry = writeRegistry([entry('Tomb', old, { key: 'tomb', status: 'inactive' })]);
    const local = writeLocal([entry('Tomb', mk('apps', 'gone'), { key: 'tomb', status: 'inactive' })]);
    for (const t of [tsTwin, mjsTwin]) {
      const rows = t.loadRegistry({ registryPath: registry, localPath: local });
      expect(rows.filter((e) => e.key === 'tomb').map((e) => e.status)).toEqual(['inactive']);
      expect(rows.filter((e) => e.key === 'tomb').map((e) => e.root)).toEqual([tsTwin.normalizeRoot(mk('apps', 'gone'))]);
    }
    expect(both(old, { registryPath: registry, localPath: local })).toBeNull();
  });

  it('an explicit registry file with no local path reads no local file; LANE_REGISTRY_LOCAL names one', () => {
    const app = mk('apps', 'env');
    const registry = writeRegistry([]);
    const local = writeLocal([entry('Env', app, { key: 'env' })]);
    expect(tsTwin.loadRegistry({ registryPath: registry })).toEqual([]);
    expect(mjsTwin.loadRegistry({ registryPath: registry })).toEqual([]);
    const viaEnv = tsTwin.loadRegistry({ registryPath: registry, env: { LANE_REGISTRY_LOCAL: local } });
    expect(viaEnv.map((e) => e.key)).toEqual(['env']);
    expect(mjsTwin.loadRegistry({ registryPath: registry, env: { LANE_REGISTRY_LOCAL: local } })).toEqual(viaEnv);
  });

  it('a missing or corrupt local file adds nothing and breaks nothing', () => {
    const cc = mk('ccv3');
    const registry = writeRegistry([entry('continuous-claude', cc)]);
    const bad = path.join(tmp, 'bad-local.json');
    fs.writeFileSync(bad, '{ not json');
    for (const localPath of [path.join(tmp, 'nope.json'), bad]) {
      const rows = tsTwin.loadRegistry({ registryPath: registry, localPath });
      expect(rows.map((e) => e.key)).toEqual(['continuous-claude']);
      expect(mjsTwin.loadRegistry({ registryPath: registry, localPath })).toEqual(rows);
    }
  });

  it('a missing tracked file still gives the local entries', () => {
    const app = mk('apps', 'solo');
    const local = writeLocal([entry('Solo', app, { key: 'solo' })]);
    const rows = tsTwin.loadRegistry({ registryPath: path.join(tmp, 'nope.json'), localPath: local });
    expect(rows.map((e) => e.key)).toEqual(['solo']);
    expect(mjsTwin.loadRegistry({ registryPath: path.join(tmp, 'nope.json'), localPath: local })).toEqual(rows);
  });
});

describe('headless rule', () => {
  it('isHeadless: sdk entrypoint is headless unless LANE_CONTEXT_HEADLESS=1', () => {
    for (const t of [tsTwin, mjsTwin]) {
      expect(t.isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toBe(true);
      expect(t.isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' })).toBe(true);
      expect(t.isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', LANE_CONTEXT_HEADLESS: '1' })).toBe(false);
      expect(t.isHeadless({ CLAUDE_CODE_ENTRYPOINT: 'cli' })).toBe(false);
      expect(t.isHeadless({})).toBe(false);
    }
  });

  it('a headless hook gets no board', () => {
    const d = mk('d');
    const registry = writeRegistry([entry('D', d)]);
    expect(both(d, { registryPath: registry, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } })).toBeNull();
  });

  it('LANE_CONTEXT_HEADLESS=1 opts a headless hook back in', () => {
    const d = mk('d');
    const registry = writeRegistry([entry('D', d)]);
    const env = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', LANE_CONTEXT_HEADLESS: '1' };
    expect(both(d, { registryPath: registry, env })).toMatchObject({ key: 'd' });
  });

  it('cli=true ignores the headless rule; so does headlessOk', () => {
    const d = mk('d');
    const registry = writeRegistry([entry('D', d)]);
    const env = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
    expect(both(d, { registryPath: registry, env, cli: true })).toMatchObject({ key: 'd' });
    expect(both(d, { registryPath: registry, env, headlessOk: true })).toMatchObject({ key: 'd' });
  });
});

describe('CLI board selection (--project / LANE_PROJECT)', () => {
  it('--project selects a registered board from any cwd', () => {
    const a = mk('a');
    const b = mk('b');
    const registry = writeRegistry([entry('A', a), entry('B', b)]);
    const r = both(a, { registryPath: registry, cli: true, projectFlag: 'b' });
    expect(r).toMatchObject({ key: 'b', source: 'flag' });
  });

  it('LANE_PROJECT is used when there is no flag', () => {
    const a = mk('a');
    const b = mk('b');
    const registry = writeRegistry([entry('A', a), entry('B', b)]);
    const r = both(a, { registryPath: registry, cli: true, env: { LANE_PROJECT: 'b' } });
    expect(r).toMatchObject({ key: 'b', source: 'env' });
  });

  it('the flag beats LANE_PROJECT, and both beat the cwd', () => {
    const a = mk('a');
    const b = mk('b');
    const c = mk('c');
    const registry = writeRegistry([entry('A', a), entry('B', b), entry('C', c)]);
    const r = both(a, { registryPath: registry, cli: true, projectFlag: 'c', env: { LANE_PROJECT: 'b' } });
    expect(r).toMatchObject({ key: 'c', source: 'flag' });
  });

  it('an entry with laneBoard returns its board, and its board name is accepted too', () => {
    const p = mk('p');
    const app = mk('p', 'app');
    const registry = writeRegistry([entry('P', p), entry('App', app, { laneBoard: 'p' })]);
    expect(both(mk('x'), { registryPath: registry, cli: true, projectFlag: 'app' })).toMatchObject({ key: 'p', via: 'app' });
    expect(both(mk('x'), { registryPath: registry, cli: true, projectFlag: 'p' })).toMatchObject({ key: 'p' });
  });

  it('an unknown board throws and lists the registered keys', () => {
    const a = mk('a');
    const b = mk('b');
    const registry = writeRegistry([entry('A', a), entry('B', b)]);
    expect(bothThrow(a, { registryPath: registry, cli: true, projectFlag: 'zzz' })).toBe("unknown board 'zzz'; registered: a, b");
    expect(bothThrow(a, { registryPath: registry, cli: true, env: { LANE_PROJECT: 'nope' } })).toBe(
      "unknown board 'nope'; registered: a, b",
    );
  });

  it('an inactive entry is not a valid board', () => {
    const a = mk('a');
    const b = mk('b');
    const registry = writeRegistry([entry('A', a), entry('B', b, { status: 'inactive' })]);
    expect(bothThrow(a, { registryPath: registry, cli: true, projectFlag: 'b' })).toBe("unknown board 'b'; registered: a");
  });

  it('an empty registry still throws with a readable list', () => {
    expect(bothThrow(tmp, { registryPath: path.join(tmp, 'nope.json'), cli: true, projectFlag: 'a' })).toBe(
      "unknown board 'a'; registered: (none)",
    );
  });

  it('hooks (cli not set) ignore the flag and LANE_PROJECT', () => {
    const a = mk('a');
    const b = mk('b');
    const registry = writeRegistry([entry('A', a), entry('B', b)]);
    const r = both(a, { registryPath: registry, projectFlag: 'b', env: { LANE_PROJECT: 'b' } });
    expect(r).toMatchObject({ key: 'a', source: 'registry' });
  });

  it('a headless hook with LANE_PROJECT set still gets nothing', () => {
    const a = mk('a');
    const registry = writeRegistry([entry('A', a)]);
    expect(both(a, { registryPath: registry, env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', LANE_PROJECT: 'a' } })).toBeNull();
  });
});

/**
 * Grep gate (card coord-board-id-followup): no tracked file names the first account's lane board page id as the page
 * in use. The page url lives only in the agentic-os-lane-board entry of .claude/artifacts.json and changes with the
 * claude.ai account. Every file that may still hold the old id is named here with its reason. A new file that names it
 * fails this test: read the url from artifacts.json, or add the file here with a reason.
 */
describe('grep gate: the old lane board page id', () => {
  const OLD_ID = ['RtrTNVfAq9', 'uowmb2tfbzid'].join('');
  const FIXTURE = 'hook test fixture: a page id inside a temp artifacts.json, not the page in use';
  const ALLOWED: Record<string, string> = {
    '.claude/artifacts.json': 'the dated NEW_ACCOUNT_2026-11-17 note keeps the old url so the first account can be restored',
    'docs/codemap/codemap.json': 'generated snapshot of 2026-11-06, refreshed by its own job (seat ruling 2026-11-17 12:27)',
    'docs/codemap/codemap.html': 'generated snapshot of 2026-11-06, refreshed by its own job (seat ruling 2026-11-17 12:27)',
    '.claude/hooks/src/__tests__/lane-board-reminder-boards.test.ts': FIXTURE,
    '.claude/hooks/src/__tests__/lane-board-republish-reminder.test.ts': FIXTURE,
    '.claude/hooks/src/__tests__/lane-board-resolver.test.ts': FIXTURE,
    '.claude/hooks/src/__tests__/lane-board-stop-gate-fleetops.test.ts': FIXTURE,
    '.claude/hooks/src/__tests__/lane-board-stop-gate.test.ts': FIXTURE,
  };
  const repoRoot = path.resolve(__dirname, '../../../..');

  const filesNamingOldId = (): string[] => {
    try {
      const out = execFileSync('git', ['grep', '-l', '-F', '-e', OLD_ID], { cwd: repoRoot, encoding: 'utf8' });
      return out.split('\n').map((s) => s.trim()).filter(Boolean);
    } catch (e) {
      if ((e as { status?: number }).status === 1) return []; // git grep: no match
      throw e;
    }
  };

  it('every tracked file that names the old id is on the named allow list', () => {
    // Breaks if a doc, config or source names the old page as the page in use again (the bug this card fixed).
    const found = filesNamingOldId();
    expect(found.length).toBeGreaterThan(0); // the allow-listed files exist: a git grep that finds nothing is no proof
    expect(found.filter((f) => !(f in ALLOWED))).toEqual([]);
  });

  it('every allow list entry has a reason', () => {
    // Breaks if an entry is added with an empty reason.
    for (const [file, reason] of Object.entries(ALLOWED)) expect(reason.length, file).toBeGreaterThan(20);
  });
});

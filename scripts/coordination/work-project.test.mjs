// Card si-project-map: the effective-dated project map and the work_project stamp. Failure list F1 to F16 is in
// .claudedocs/e2e-si-project-map/01-failure-list.md. Every row reads fixture files in a temp folder, never the real registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const load = () => import('./work-project.mjs');
const AT = '2026-12-16T12:00:00-06:00';

function fixture({ entries, rules } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'work-project-')).replace(/\\/g, '/');
  mkdirSync(join(dir, 'main', 'apps', 'os'), { recursive: true });
  writeFileSync(join(dir, 'main', 'rules.json'), JSON.stringify(rules ?? {
    version: 1,
    projects: [{ key: 'pr-flow', idRe: '^land-' }, { key: 'coordination', tracks: ['coord'] }],
  }));
  const projects = entries ?? [
    { name: 'main', key: 'main', path: `${dir}/main`, repos: ['Owner/Main-Repo'], programRules: 'rules.json', handoffFolders: ['general'] },
    { name: 'os', key: 'os', path: `${dir}/main/apps/os`, laneBoard: 'main' },
    { name: 'app', key: 'app', path: `${dir}/app`, repos: ['owner/app'] },
    { name: 'gone', key: 'gone', path: `${dir}/gone`, repos: ['owner/gone'], status: 'inactive' },
  ];
  const registryPath = join(dir, 'registry.json');
  writeFileSync(registryPath, JSON.stringify({ projects }));
  return { dir, registryPath };
}

async function mapOf(opts) {
  const m = await load();
  const f = fixture(opts);
  return { m, f, map: m.loadProjectMap({ registryPath: f.registryPath }) };
}

test('WP1 (F1): a program rule names the work project; no match on a board with rules is unassigned', async () => {
  const { m, map } = await mapOf();
  assert.equal(m.workProjectOf({ lane: { id: 'land-x' }, board: 'main', at: AT }, map), 'pr-flow');
  assert.equal(m.workProjectOf({ lane: { id: 'x', track: 'coord' }, board: 'main', at: AT }, map), 'coordination');
  assert.equal(m.workProjectOf({ lane: { id: 'other' }, board: 'main', at: AT }, map), 'unassigned');
});

test('WP2 (F2): a board with no rules gives its key; an unknown board, repo or path gives unassigned', async () => {
  const { m, f, map } = await mapOf();
  assert.equal(m.workProjectOf({ lane: { id: 'a' }, board: 'app', at: AT }, map), 'app');
  assert.equal(m.workProjectOf({ lane: { id: 'land-x' }, board: 'nope', at: AT }, map), 'unassigned');
  assert.equal(m.projectOfRepo('owner/nope', map, AT), 'unassigned');
  assert.equal(m.projectOfPath(`${f.dir}/elsewhere`, map, AT), 'unassigned');
});

test('WP3 (F3, F15): a repo alias matches without case; an inactive entry matches nothing', async () => {
  const { m, map } = await mapOf();
  assert.equal(m.projectOfRepo('owner/main-repo', map, AT), 'main');
  assert.equal(m.projectOfRepo('owner/gone', map, AT), 'unassigned');
});

test('WP4 (F4): one repo alias or handoff folder on two keys fails the load and names both', async () => {
  const m = await load();
  for (const field of [{ repos: ['o/r'] }, { handoffFolders: ['general'] }]) {
    const f = fixture({ entries: [{ key: 'a', path: '/a', ...field }, { key: 'b', path: '/b', ...field }] });
    assert.throws(() => m.loadProjectMap({ registryPath: f.registryPath }), /a.*b/s);
  }
});

test('WP5 (F5): since is inclusive, until is exclusive', async () => {
  const { m, map } = await mapOf({ entries: [{ key: 'app', path: '/app', since: '2026-01-01T00:00:00-06:00', until: '2026-02-01T00:00:00-06:00' }] });
  const at = (t) => m.workProjectOf({ lane: { id: 'a' }, board: 'app', at: t }, map);
  assert.equal(at('2025-12-31T23:59:59-06:00'), 'unassigned');
  assert.equal(at('2026-01-01T00:00:00-06:00'), 'app');
  assert.equal(at('2026-02-01T00:00:00-06:00'), 'unassigned');
});

test('WP6 (F6, F7): overlapping ranges of one key and a date with no offset fail the load', async () => {
  const m = await load();
  const overlap = fixture({ entries: [
    { key: 'a', path: '/a', until: '2026-03-01T00:00:00-06:00' },
    { key: 'a', path: '/a2', since: '2026-02-01T00:00:00-06:00' },
  ] });
  assert.throws(() => m.loadProjectMap({ registryPath: overlap.registryPath }), /overlap/);
  const bare = fixture({ entries: [{ key: 'a', path: '/a', since: '2026-02-01T00:00:00' }] });
  assert.throws(() => m.loadProjectMap({ registryPath: bare.registryPath }), /offset/);
});

test('WP7 (F8): a missing or broken rules file gives unassigned and one warning, and does not throw', async () => {
  const { m, map } = await mapOf({ rules: { nope: true } });
  const warns = [];
  const stamp = () => m.workProjectOf({ lane: { id: 'land-x' }, board: 'main', at: AT }, map, { warn: (w) => warns.push(w) });
  assert.equal(stamp(), 'unassigned');
  assert.equal(stamp(), 'unassigned');
  assert.equal(warns.length, 1);
});

test('WP8 (F12, F13): the longest root wins; a removed worktree keeps the primary key', async () => {
  const { m, f, map } = await mapOf();
  assert.equal(m.projectOfPath(`${f.dir}/main/apps/os/src`, map, AT), 'os');
  assert.equal(m.projectOfPath(`${f.dir}/main/.claude/worktrees/reaped-card/scripts`, map, AT), 'main');
});

test('WP9 (F10, F11, F16): the read verb counts stored stamps, unstamped lanes and rows read', async () => {
  const m = await load();
  const rows = [
    { lane_id: 'land-a', detail: { work_project: 'pr-flow' } },
    { lane_id: 'land-b', detail: { fence: 1 } },
    { lane_id: 'c', detail: { work_project: 'unassigned' } },
    { lane_id: 'd', detail: { work_project: 'coordination' } },
  ];
  assert.deepEqual(m.summarizeClaims(rows, 'pr-flow'), { workProject: 'pr-flow', lanes: ['land-a'], unassigned: 2, rowsRead: 4 });
  assert.deepEqual(m.summarizeClaims([], 'pr-flow'), { workProject: 'pr-flow', lanes: [], unassigned: 0, rowsRead: 0 });
});

test('WP11 (seat 1): the read filter takes a board or a repo, with no program rule, and keeps the unassigned count', async () => {
  const { m, map } = await mapOf();
  const rows = [
    { lane_id: 'land-a', board: 'main', detail: { work_project: 'pr-flow' } },
    { lane_id: 'x', board: 'app', detail: { work_project: 'app' } },
    { lane_id: 'y', board: 'app', detail: {} },
  ];
  assert.deepEqual(m.filterClaims(rows, { board: 'app' }, map, AT), { lanes: ['x', 'y'], unassigned: 1, rowsRead: 3 });
  assert.deepEqual(m.filterClaims(rows, { repo: 'OWNER/APP' }, map, AT), { lanes: ['x', 'y'], unassigned: 1, rowsRead: 3 });
  assert.deepEqual(m.filterClaims(rows, { repo: 'owner/nope' }, map, AT), { lanes: [], unassigned: 0, rowsRead: 3 });
  // The unstamped lane 'y' could belong to any work project, so the count stays in the answer (E4).
  assert.deepEqual(m.filterClaims(rows, { workProject: 'pr-flow' }, map, AT), { lanes: ['land-a'], unassigned: 1, rowsRead: 3 });
});

test('WP12 (seat 2, E4): a program rule with a start time does not apply to a claim before it', async () => {
  const rules = { version: 1, projects: [
    { key: 'old', idRe: '^land-', until: '2026-06-01T00:00:00-05:00' },
    { key: 'new', idRe: '^land-', since: '2026-06-01T00:00:00-05:00' },
  ] };
  const { m, map } = await mapOf({ rules });
  const at = (t) => m.workProjectOf({ lane: { id: 'land-x' }, board: 'main', at: t }, map);
  assert.equal(at('2026-05-31T12:00:00-05:00'), 'old');
  assert.equal(at('2026-06-01T00:00:00-05:00'), 'new');
});

test('WP13: an app board of the local registry file gives its key', async () => {
  const m = await load();
  const f = fixture();
  const localPath = join(f.dir, 'local.json');
  writeFileSync(localPath, JSON.stringify({ projects: [{ name: 'phone app', key: 'phone', path: `${f.dir}/phone` }] }));
  const map = m.loadProjectMap({ registryPath: f.registryPath, localPath });
  assert.equal(m.workProjectOf({ lane: { id: 'a' }, board: 'phone', at: AT }, map), 'phone');
});

test('WP14 (F8): the claim helper gives unassigned and one warning for a missing or broken registry, and never throws', async () => {
  const m = await load();
  const warns = [];
  const warn = (w) => warns.push(w);
  assert.deepEqual(m.stampForClaim({ id: 'land-x' }, 'main', { registryPath: join(tmpdir(), 'no-such-registry.json'), warn }), { work_project: 'unassigned', work_project_reason: 'map-error' });
  const f = fixture();
  assert.deepEqual(m.stampForClaim({ id: 'land-x' }, 'main', { registryPath: f.registryPath, warn }), { work_project: 'pr-flow' });
  assert.equal(warns.length, 1);
});

test('WP15 (F11, F16): the read verb answer prints the unassigned count and the rows read, also when both are 0', async () => {
  const m = await load();
  assert.match(m.renderAnswer({ lanes: [], unassigned: 0, rowsRead: 0 }), /^lanes: none\nunassigned: 0\nclaim events read: 0$/);
  assert.match(m.renderAnswer({ lanes: ['a', 'b'], unassigned: 1, rowsRead: 5 }), /^lanes: a, b\nunassigned: 1\nclaim events read: 5$/);
});

test('WP16 (critic P1): a local entry replaces an inactive tracked entry of the same key, as loadRegistry does', async () => {
  const m = await load();
  const f = fixture({ entries: [{ key: 'app', path: '/old', status: 'inactive' }] });
  const localPath = join(f.dir, 'local.json');
  writeFileSync(localPath, JSON.stringify({ projects: [{ key: 'app', path: '/new' }] }));
  const map = m.loadProjectMap({ registryPath: f.registryPath, localPath });
  assert.equal(m.workProjectOf({ lane: { id: 'a' }, board: 'app', at: AT }, map), 'app');
});

test('WP17 (critic P1): a mirror that lags the repo map for the board stamps unassigned and warns, not the board key', async () => {
  const m = await load();
  const repo = fixture();
  const stale = fixture({ entries: [{ key: 'main', path: `${repo.dir}/main` }, { key: 'app', path: `${repo.dir}/app` }] });
  const warns = [];
  const stamp = (board) => m.stampForClaim({ id: 'land-x' }, board, { registryPath: stale.registryPath, repoRegistryPath: repo.registryPath, warn: (w) => warns.push(w) });
  assert.deepEqual(stamp('main'), { work_project: 'unassigned', work_project_reason: 'mirror-lag' });
  assert.match(warns.join('\n'), /mirror/);
  assert.deepEqual(stamp('app'), { work_project: 'app' });
});

test('WP18 (counsel T1): lane-board.mjs keeps localRegistryFile private, so its TypeScript twin stays in step', async () => {
  const board = await import('./lane-board.mjs');
  assert.equal('localRegistryFile' in board, false);
});

test('WP19 (counsel T3, T4): one mirror snapshot; a root change, an added dated entry and a missing entry count as lag', async () => {
  const m = await load();
  const repo = fixture();
  const lag = (mirrorEntries) => {
    const mirror = fixture({ entries: mirrorEntries });
    const warns = [];
    const out = m.stampForClaim({ id: 'land-x' }, 'main', { registryPath: mirror.registryPath, repoRegistryPath: repo.registryPath, warn: (w) => warns.push(w) });
    return { out, warns };
  };
  const base = { key: 'main', path: `${repo.dir}/main`, repos: ['Owner/Main-Repo'], programRules: 'rules.json' };
  assert.deepEqual(lag([base, { key: 'app', path: `${repo.dir}/app`, repos: ['owner/app'] }]).out, { work_project: 'pr-flow' });
  assert.equal(lag([{ ...base, path: `${repo.dir}/elsewhere` }]).out.work_project_reason, 'mirror-lag');
  assert.equal(lag([]).out.work_project_reason, 'mirror-lag');
  assert.equal(lag([{ ...base, until: '2026-01-01T00:00:00-06:00' }]).out.work_project_reason, 'mirror-lag');
  const map = m.loadProjectMap({ registryPath: repo.registryPath });
  assert.ok(Array.isArray(map.trackedProjects) && map.trackedProjects.length >= 3, 'the map keeps the tracked entries it was built from');
});

test('WP20 (counsel T5): --board with --repo is refused', async () => {
  const { m, map } = await mapOf();
  assert.throws(() => m.filterClaims([], { board: 'app', repo: 'owner/app' }, map, AT), /cannot be combined/);
});

test('WP21 (counsel T8): the committed registry loads, and a bad date on an inactive entry is skipped', async () => {
  const m = await load();
  const committed = join(import.meta.dirname, '..', '..', '.claude', 'project-registry.json');
  const map = m.loadProjectMap({ registryPath: committed });
  assert.ok(map.entries.some((e) => e.key === 'continuous-claude'));
  const f = fixture({ entries: [{ key: 'a', path: '/a' }, { key: 'dead', path: '/d', status: 'inactive', since: 'not a date' }] });
  assert.equal(m.workProjectOf({ lane: { id: 'x' }, board: 'a', at: AT }, m.loadProjectMap({ registryPath: f.registryPath })), 'a');
});

test('WP22 (counsel T9, E3): one row per lane and fence; a late lower fence never overwrites a higher one', async () => {
  const m = await load();
  const rows = [
    { lane_id: 'l1', board: 'b', detail: { fence: 2, work_project: 'beta' } },
    { lane_id: 'l1', board: 'b', detail: { fence: 1, work_project: 'alpha' } },
    { lane_id: 'l2', board: 'b', detail: { fence: 1 } },
  ];
  assert.deepEqual(m.filterClaims(rows, { workProject: 'alpha' }), { lanes: ['l1'], unassigned: 1, rowsRead: 3 });
  assert.deepEqual(m.filterClaims(rows, { workProject: 'beta' }), { lanes: ['l1'], unassigned: 1, rowsRead: 3 });
  assert.deepEqual(m.filterClaims(rows, {}), { lanes: ['l1', 'l2'], unassigned: 1, rowsRead: 3 });
});

test('WP23 (counsel T10): the claim time from the database picks the rule in force', async () => {
  const m = await load();
  const rules = { version: 1, projects: [
    { key: 'old', idRe: '^land-', until: '2026-06-01T00:00:00Z' },
    { key: 'new', idRe: '^land-', since: '2026-06-01T00:00:00Z' },
  ] };
  const f = fixture({ rules });
  const at = (iso) => m.stampForClaim({ id: 'land-x' }, 'main', { registryPath: f.registryPath, at: new Date(iso) }).work_project;
  assert.equal(at('2026-05-31T23:59:59Z'), 'old');
  assert.equal(at('2026-06-01T00:00:00Z'), 'new');
});

test('WP24 (seat E2): each unassigned stamp names its reason', async () => {
  const m = await load();
  const f = fixture();
  const why = (lane, board, opts = {}) => m.stampForClaim(lane, board, { registryPath: f.registryPath, warn: () => {}, ...opts }).work_project_reason;
  assert.equal(why({ id: 'other' }, 'main'), 'no-rule-match');
  assert.equal(why({ id: 'x' }, 'nope'), 'no-board');
  const broken = fixture({ rules: { nope: true } });
  assert.equal(why({ id: 'land-x' }, 'main', { registryPath: broken.registryPath }), 'rules-error');
});

test('WP25 (counsel T7): the committed rules give a seat-history lane its program', async () => {
  const m = await load();
  const committed = join(import.meta.dirname, '..', '..', '.claude', 'project-registry.json');
  const map = m.loadProjectMap({ registryPath: committed, rulesRoot: join(import.meta.dirname, '..', '..') });
  for (const id of ['si-project-map', 'si-keep-and-time', 'seat-ledger-core', 'seat-asks-page', 'runs-row-identity']) {
    assert.equal(m.workProjectOf({ lane: { id }, board: 'continuous-claude', at: AT }, map), 'seat-history', id);
  }
});

test('WP10 (F14): the drift check names a new map field that differs in the mirror', async () => {
  const { registryDrift } = await import('./registry-drift.mjs');
  const a = fixture({ entries: [{ key: 'a', path: '/a', repos: ['o/one'] }] });
  const b = fixture({ entries: [{ key: 'a', path: '/a', repos: ['o/two'] }] });
  const out = registryDrift(a.registryPath, b.registryPath);
  assert.equal(out.state, 'differ');
  assert.match(out.diffs.join('\n'), /a: repos/);
});

/**
 * migration-gate.test -- the land gate for PRs that add a drizzle migration.
 *
 *   node --test scripts/github/migration-gate.test.mjs
 *
 * decide() is pure and tested directly. The rest runs the real script as a child process against a throwaway git repo
 * (a main branch with 4 migrations, a PR branch that adds 0004, a PR branch that only touches docs) and a SCRATCH database
 * (lanes_pr1_*) with an agentic_os.__migrations table that the test fills. It never reads the live database.
 *
 * Ways it can fail, one test each:
 *   decide: a PR with no migration is refused because the database is down; a PR with a migration passes with the database behind;
 *           an unreadable database passes for a PR that adds a migration
 *   script: database behind by one (exit 1, names both counts); database equal (exit 0); database unreachable and a migration (exit 1,
 *           "cannot verify migrations; refusing"); no __migrations table (exit 1); docs-only PR with an unreachable database (exit 0);
 *           an unknown head (exit 1); 0004_down.sql alone is not a migration
 *   app repo (card factory-migration-gate, audit T6): SQL the contract does not name passes; a zero-SQL PR needs a database; an app drizzle
 *           path is checked against the harness database; an edited migration passes; a non-ASCII file name is not seen; an unset database
 *           variable falls back to another url; a database that is behind passes; a repo that cannot be told apart takes the CCv3 rule
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { assertScratchUrl } from '../coordination/scratch-db.mjs';
import * as MG from './migration-gate.mjs';

const { decide } = MG;
const CCV3_URL = 'https://github.com/Rev4nchist/Continuous-Claude-v3.git';
// The one app repo in appRepos on CCv3 main: its contract says migrations "none".
const APP_REPO = 'Rev4nchist/factory-scratch-check';
const APP_URL = `https://github.com/${APP_REPO}.git`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const GATE = path.join(HERE, 'migration-gate.mjs');
const SCRATCH = path.join(HERE, '..', 'coordination', 'scratch-db.mjs');
const { Client } = requireDep('pg', { repoRoot: REPO });

describe('decide', () => {
  it('a PR with no migration passes even when the database could not be read', () => {
    const v = decide({ newMigrations: [], journalCount: 4, dbCount: 0, dbError: 'connect ECONNREFUSED' });
    assert.equal(v.ok, true);
    assert.match(v.message, /adds no migration/);
  });
  it('a PR with a migration is refused when the database is behind, and the message names both counts and the tag', () => {
    const v = decide({ newMigrations: ['0004_x'], journalCount: 5, dbCount: 4 });
    assert.equal(v.ok, false);
    assert.match(v.message, /has 4 migration\(s\) applied/);
    assert.match(v.message, /lists 5/);
    assert.match(v.message, /0004_x/);
  });
  it('a PR with a migration passes when the database has them all, and when it is ahead', () => {
    assert.equal(decide({ newMigrations: ['0004_x'], journalCount: 5, dbCount: 5 }).ok, true);
    assert.equal(decide({ newMigrations: ['0004_x'], journalCount: 5, dbCount: 6 }).ok, true);
  });
  it('a PR with a migration is refused when the database cannot be read', () => {
    const v = decide({ newMigrations: ['0004_x'], journalCount: 5, dbCount: 0, dbError: 'timeout' });
    assert.equal(v.ok, false);
    assert.match(v.message, /cannot verify migrations; refusing/);
  });
});

describe('the script against a git repo and a scratch database', () => {
  const st = { tmp: '', repo: '', url: '', db: null };
  const git = (...args) => execFileSync('git', ['-C', st.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (rel, text) => { const f = path.join(st.repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const journal = (n) => JSON.stringify({ version: '7', dialect: 'postgresql', entries: Array.from({ length: n }, (_, i) => ({ idx: i, tag: i === 4 ? '0004_per_project_lanes' : `000${i}_m`, when: 100 + i })) });
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  // The rows drizzle writes: the sha256 of the file text as it was on disk at apply time, and the journal `when`.
  const SQL = ['-- m0\n', '-- m1\n', '-- m2\n', '-- m3\n', '-- 0004\n', '-- 0005\n'];
  const gate = (head, env = {}, extra = []) => {
    const e = { ...process.env, CONTINUOUS_CLAUDE_DB_URL: st.url, DATABASE_URL: st.url, OPC_POSTGRES_URL: st.url, ...env };
    for (const k of ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL']) assertScratchUrl(e[k]);
    const r = spawnSync(process.execPath, [GATE, head, '--repo-path', st.repo, '--remote', 'fork', ...extra], { encoding: 'utf8', env: e });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
  };
  const rows = async (n) => {
    await st.db.query('DELETE FROM agentic_os.__migrations');
    for (let i = 0; i < n; i++) await st.db.query('INSERT INTO agentic_os.__migrations (hash, created_at) VALUES ($1,$2)', [sha(SQL[i]), 100 + i]);
  };
  const unreachable = 'postgresql://claude:x@127.0.0.1:1/lanes_pr1_unreachable';
  const heads = {};

  before(async () => {
    const c = spawnSync(process.execPath, [SCRATCH, 'create', '--through', '0'], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    st.url = JSON.parse(c.stdout).url;
    assertScratchUrl(st.url);
    st.db = new Client({ connectionString: st.url });
    await st.db.connect();
    await st.db.query('CREATE TABLE agentic_os.__migrations (id serial primary key, hash text, created_at bigint)');

    st.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-gate-'));
    st.repo = path.join(st.tmp, 'repo');
    fs.mkdirSync(st.repo);
    execFileSync('git', ['init', '-q', '-b', 'main', st.repo], { windowsHide: true });
    // The land step always names the remote. insteadOf keeps a fetch of a missing head local.
    git('remote', 'add', 'fork', CCV3_URL);
    git('config', `url.${st.repo.replaceAll('\\', '/')}.insteadOf`, CCV3_URL);
    for (let i = 0; i < 4; i++) put(`apps/agentic-os/drizzle/000${i}_m.sql`, `-- m${i}\n`);
    put('apps/agentic-os/drizzle/meta/_journal.json', journal(4));
    put('apps/agentic-os/drizzle/0001_down.sql', '-- undo 1\n');
    put('README.md', 'x\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'main');
    git('switch', '-q', '-c', 'pr-mig');
    put('apps/agentic-os/drizzle/0004_per_project_lanes.sql', '-- 0004\n');
    put('apps/agentic-os/drizzle/0004_down.sql', '-- down\n');
    put('apps/agentic-os/drizzle/meta/_journal.json', journal(5));
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'add 0004');
    heads.mig = git('rev-parse', 'HEAD');
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', 'pr-docs');
    put('README.md', 'y\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'docs');
    heads.docs = git('rev-parse', 'HEAD');
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', 'pr-down-only');
    put('apps/agentic-os/drizzle/0007_down.sql', '-- a down file with no journal entry\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'down only');
    heads.down = git('rev-parse', 'HEAD');
    // A PR that adds a migration and breaks the journal at the head.
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', 'pr-bad-journal');
    put('apps/agentic-os/drizzle/0004_per_project_lanes.sql', '-- 0004\n');
    put('apps/agentic-os/drizzle/meta/_journal.json', '{ not json');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'add 0004 with a broken journal');
    heads.badJournal = git('rev-parse', 'HEAD');
    // A PR that deletes 0000 and adds 0004 with the same text: git reports the pair as a rename, not an add.
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', 'pr-rename');
    fs.rmSync(path.join(st.repo, 'apps/agentic-os/drizzle/0000_m.sql'));
    put('apps/agentic-os/drizzle/0004_per_project_lanes.sql', '-- m0\n');
    put('apps/agentic-os/drizzle/meta/_journal.json', journal(5));
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'rename 0000 to 0004');
    heads.rename = git('rev-parse', 'HEAD');
    // A PR that changes an old migration, and one that deletes an old migration.
    const oneChange = (name, change) => {
      git('switch', '-q', 'main');
      git('switch', '-q', '-c', name);
      change();
      git('add', '-A');
      git('commit', '-q', '--no-verify', '-m', name);
      return git('rev-parse', 'HEAD');
    };
    heads.editedOld = oneChange('pr-edit-old', () => put('apps/agentic-os/drizzle/0001_m.sql', '-- changed\n'));
    heads.deletedOld = oneChange('pr-delete-old', () => fs.rmSync(path.join(st.repo, 'apps/agentic-os/drizzle/0001_m.sql')));
    // Journal edits: drizzle runs what the journal lists, so a PR can change what runs with no new .sql file.
    const journalOf = (change) => () => {
      const doc = JSON.parse(journal(4));
      change(doc.entries);
      put('apps/agentic-os/drizzle/meta/_journal.json', JSON.stringify(doc));
    };
    heads.listsDown = oneChange('pr-lists-down', journalOf((e) => e.push({ idx: 4, tag: '0001_down', when: 104 })));
    heads.movedWhen = oneChange('pr-moved-when', journalOf((e) => { e[1].when = 900; }));
    heads.droppedEntry = oneChange('pr-dropped-entry', journalOf((e) => e.splice(1, 1)));
    heads.badTag = oneChange('pr-bad-tag', journalOf((e) => e.push({ idx: 4, tag: '../x', when: 104 })));
    heads.listedTwice = oneChange('pr-listed-twice', journalOf((e) => e.push({ idx: 4, tag: '0001_m', when: 900 })));
    heads.mixed = oneChange('pr-mixed-endings', () => {
      put('.gitattributes', '*.sql -text\n');
      put('apps/agentic-os/drizzle/0004_per_project_lanes.sql', '-- 0004\r\n-- more\n');
      put('apps/agentic-os/drizzle/meta/_journal.json', journal(5));
    });
    // Built with no checkout: a Windows folder cannot hold 0001_m.sql and 0001_M.sql at once.
    git('switch', '-q', 'main');
    const blob = git('rev-parse', 'main:apps/agentic-os/drizzle/0002_m.sql');
    git('update-index', '--add', '--cacheinfo', `100644,${blob},apps/agentic-os/drizzle/0001_M.sql`);
    heads.otherCase = git('commit-tree', git('write-tree'), '-p', 'main', '-m', 'the same name in another case');
    git('reset', '-q');
    heads.hyphen = oneChange('pr-hyphen', () => {
      put('apps/agentic-os/drizzle/0004_add-col.sql', '-- 0004\n');
      journalOf((e) => e.push({ idx: 4, tag: '0004_add-col', when: 104 }))();
    });
    heads.editedDown = oneChange('pr-edit-down',() => put('apps/agentic-os/drizzle/0001_down.sql', '-- undo 1, again\n'));
    heads.two = oneChange('pr-two', () => {
      put('apps/agentic-os/drizzle/0004_per_project_lanes.sql', '-- 0004\n');
      put('apps/agentic-os/drizzle/0005_m.sql', '-- 0005\n');
      put('apps/agentic-os/drizzle/meta/_journal.json', journal(6));
    });
  });

  after(async () => {
    await st.db?.end().catch(() => {});
    if (st.url) { assertScratchUrl(st.url); spawnSync(process.execPath, [SCRATCH, 'drop', st.url], { encoding: 'utf8' }); }
    if (st.tmp) fs.rmSync(st.tmp, { recursive: true, force: true });
  });

  it('refuses a PR that adds 0004 while the database has 4 migrations, naming 4 and 5', async () => {
    await rows(4);
    const r = gate(heads.mig);
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /has 4 migration\(s\) applied/);
    assert.match(r.out, /lists 5/);
    assert.match(r.out, /0004_per_project_lanes/);
    assert.doesNotMatch(r.out, /0004_down/);
  });

  it('passes the same PR once the database has 5', async () => {
    await rows(5);
    const r = gate(heads.mig);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /0004_per_project_lanes is applied/);
  });

  it('refuses when the row count matches but the PR migration is not among the applied rows', async () => {
    await rows(4);
    await st.db.query('INSERT INTO agentic_os.__migrations (hash, created_at) VALUES ($1,$2)', [sha('-- another migration\n'), 104]);
    const r = gate(heads.mig);
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /not applied: 0004_per_project_lanes/);
  });

  it('passes a migration that was applied with Windows line endings', async () => {
    await rows(4);
    await st.db.query('INSERT INTO agentic_os.__migrations (hash, created_at) VALUES ($1,$2)', [sha('-- 0004\r\n'), 104]);
    const r = gate(heads.mig);
    assert.equal(r.code, 0, r.all);
  });

  it('refuses a PR that changes a migration that exists, with no question to the database', () => {
    const r = gate(heads.editedOld, { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /changes or deletes a migration/);
    assert.match(r.out, /0001_m\.sql/);
  });

  it('refuses a PR that deletes a migration that exists', () => {
    const r = gate(heads.deletedOld, { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /changes or deletes a migration/);
  });

  const down = () => ({ CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });

  it('a journal that newly lists a file already on main asks for that file in the database', () => {
    const r = gate(heads.listsDown, down());
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /cannot verify migrations; refusing/);
    assert.match(r.out, /0001_down/);
  });

  it('refuses a PR that moves the time of an old journal entry, or drops one', () => {
    for (const head of [heads.movedWhen, heads.droppedEntry]) {
      const r = gate(head, down());
      assert.equal(r.code, 1, r.all);
      assert.match(r.out, /changes or deletes a migration/);
      assert.match(r.out, /0001_m/);
    }
  });

  it('refuses a journal tag that is not a plain migration name', () => {
    const r = gate(heads.badTag, down());
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /refusing/);
  });

  it('refuses a journal that lists an old migration a second time, because drizzle would run it again', () => {
    const r = gate(heads.listedTwice, down());
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /0001_m twice/);
  });

  it('takes a migration name with a hyphen, as drizzle-kit writes it', () => {
    const r = gate(heads.hyphen, down());
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /cannot verify migrations; refusing\. The PR adds 0004_add-col/);
  });

  it('passes an applied migration whose file holds both kinds of line ending', async () => {
    await rows(4);
    await st.db.query('INSERT INTO agentic_os.__migrations (hash, created_at) VALUES ($1,$2)', [sha('-- 0004\r\n-- more\n'), 104]);
    const r = gate(heads.mixed);
    assert.equal(r.code, 0, r.all);
  });

  it('refuses a new file that differs from a listed migration only in the case of its name', () => {
    const r = gate(heads.otherCase, down());
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /changes or deletes a migration/);
    assert.match(r.out, /0001_M\.sql/);
  });

  it('a changed down file that no journal lists passes with no database', () => {
    const r = gate(heads.editedDown, down());
    assert.equal(r.code, 0, r.all);
  });

  it('refuses when one of two new migrations is not applied', async () => {
    await rows(5);
    await st.db.query('INSERT INTO agentic_os.__migrations (hash, created_at) VALUES ($1,$2)', [sha('-- other\n'), 105]);
    const r = gate(heads.two);
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /not applied: 0005_m\./);
  });

  it('refuses a row with the right text and another journal time', async () => {
    await rows(4);
    await st.db.query('INSERT INTO agentic_os.__migrations (hash, created_at) VALUES ($1,$2)', [sha('-- 0004\n'), 999]);
    const r = gate(heads.mig);
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /not applied/);
  });

  it('reads the remote base, so a local main that already holds the PR hides nothing', () => {
    const before = git('rev-parse', 'main');
    git('update-ref', 'refs/remotes/fork/main', before);
    git('update-ref', 'refs/heads/main', heads.editedOld);
    try {
      const r = gate(heads.editedOld, down());
      assert.equal(r.code, 1, r.all);
      assert.match(r.out, /changes or deletes a migration/);
    } finally {
      git('update-ref', 'refs/heads/main', before);
      git('update-ref', '-d', 'refs/remotes/fork/main');
    }
  });

  it('refuses a PR that adds a migration when the database is unreachable', () => {
    const r = gate(heads.mig, { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /cannot verify migrations; refusing/);
  });

  it('refuses a PR that adds a migration when agentic_os.__migrations does not exist', async () => {
    await st.db.query('ALTER TABLE agentic_os.__migrations RENAME TO __migrations_off');
    try {
      const r = gate(heads.mig);
      assert.equal(r.code, 1, r.all);
      assert.match(r.out, /cannot verify migrations; refusing/);
      assert.match(r.out, /does not exist/);
    } finally { await st.db.query('ALTER TABLE agentic_os.__migrations_off RENAME TO __migrations'); }
  });

  it('passes a docs-only PR even with an unreachable database', () => {
    const r = gate(heads.docs, { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /adds no migration/);
  });

  it('a lone *_down.sql that the journal does not list is not a migration', () => {
    const r = gate(heads.down, { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /adds no migration/);
  });

  it('refuses a PR that adds a .sql file when the journal at the head cannot be read', () => {
    const r = gate(heads.badJournal);
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /refusing/);
    assert.match(r.out, /journal/);
  });

  it('a migration that git reports as a rename counts as added, and the delete of the old file is refused', () => {
    assert.deepEqual(MG.readPrFacts({ head: heads.rename, repoPath: st.repo }).newMigrations, ['0004_per_project_lanes']);
    const r = gate(heads.rename, { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable });
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /changes or deletes a migration/);
  });

  it('refuses a head that is not in the repo', () => {
    const r = gate('0123456789abcdef0123456789abcdef01234567');
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, /is not in/);
  });

  it('--fixture bypasses git and the database', () => {
    const f = path.join(st.tmp, 'fixture.json');
    fs.writeFileSync(f, JSON.stringify({ newMigrations: ['0004_x'], journalCount: 5, dbCount: 4 }));
    const r = spawnSync(process.execPath, [GATE, '--fixture', f], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /the database is behind/);
  });
});

describe('an app repo takes its migration rule from its contract (audit T6)', () => {
  const st = { tmp: '', url: '', db: null, heads: {}, repo: '' };
  const git = (...args) => execFileSync('git', ['-C', st.repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (rel, text) => { const f = path.join(st.repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  const branch = (name, files) => {
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', name);
    for (const [rel, text] of files) put(rel, text);
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const unreachable = 'postgresql://claude:x@127.0.0.1:1/lanes_pr1_unreachable';
  const harnessDown = { CONTINUOUS_CLAUDE_DB_URL: unreachable, DATABASE_URL: unreachable, OPC_POSTGRES_URL: unreachable };
  const cli = (head, extra = ['--remote', 'origin']) => {
    const r = spawnSync(process.execPath, [GATE, head, '--repo-path', st.repo, ...extra], { encoding: 'utf8', env: { ...process.env, ...harnessDown } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const FOLDER = { dir: 'supabase/migrations', db_url_env: 'APP_DB_URL', applied_table: 'public.app_migrations' };
  const check = async (head, { migrations = FOLDER, env = { APP_DB_URL: st.url }, readContract } = {}) => {
    const calls = [];
    const verdict = await MG.checkAppMigrations({ head, repoPath: st.repo, base: 'main', remote: 'origin', repo: APP_REPO }, {
      readContract: readContract ?? (() => ({ contract: { migrations }, problem: null })),
      env,
      countRows: (url, table) => { calls.push(table); assertScratchUrl(url); return MG.countAppliedMigrations(url, table); },
    });
    return { ...verdict, calls };
  };
  const applied = async (n) => {
    await st.db.query('DELETE FROM public.app_migrations');
    for (let i = 0; i < n; i++) await st.db.query('INSERT INTO public.app_migrations (v) VALUES ($1)', [i]);
  };

  before(async () => {
    const c = spawnSync(process.execPath, [SCRATCH, 'create', '--through', '0'], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    st.url = JSON.parse(c.stdout).url;
    assertScratchUrl(st.url);
    st.db = new Client({ connectionString: st.url });
    await st.db.connect();
    await st.db.query('CREATE TABLE public.app_migrations (v int)');

    st.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-gate-app-'));
    st.repo = path.join(st.tmp, 'repo');
    fs.mkdirSync(st.repo);
    execFileSync('git', ['init', '-q', '-b', 'main', st.repo], { windowsHide: true });
    git('remote', 'add', 'origin', APP_URL);
    put('README.md', 'x\n');
    put('supabase/migrations/0000_base.sql', '-- base\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'main');
    st.heads.supabase = branch('pr-supabase', [['supabase/migrations/0001_init.sql', 'create table a ();\n']]);
    st.heads.docs = branch('pr-docs', [['README.md', 'y\n']]);
    st.heads.drizzle = branch('pr-drizzle', [['apps/agentic-os/drizzle/0005_x.sql', '-- x\n'], ['apps/agentic-os/drizzle/meta/_journal.json', '{"entries":[{"tag":"0005_x"}]}']]);
    st.heads.outside = branch('pr-outside', [['db/seed.SQL', '-- seed\n']]);
    st.heads.edited = branch('pr-edited', [['supabase/migrations/0000_base.sql', '-- changed\n']]);
    st.heads.accent = branch('pr-accent', [['db/café.sql', '-- x\n']]);
    // One migration deleted and one added: the file count at the head stays the same.
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', 'pr-swap');
    fs.rmSync(path.join(st.repo, 'supabase/migrations/0000_base.sql'));
    put('supabase/migrations/0001_new.sql', 'create table b ();\n');
    git('add', '-A');
    git('commit', '-q', '--no-verify', '-m', 'swap');
    st.heads.swap = git('rev-parse', 'HEAD');
    git('switch', '-q', 'main');
    git('switch', '-q', '-c', 'pr-delete');
    git('rm', '-q', 'supabase/migrations/0000_base.sql');
    git('commit', '-q', '--no-verify', '-m', 'delete');
    st.heads.deleted = git('rev-parse', 'HEAD');
  });

  after(async () => {
    await st.db?.end().catch(() => {});
    if (st.url) { assertScratchUrl(st.url); spawnSync(process.execPath, [SCRATCH, 'drop', st.url], { encoding: 'utf8' }); }
    if (st.tmp) fs.rmSync(st.tmp, { recursive: true, force: true });
  });

  it('MA1: the script refuses supabase/migrations on a "none" contract and reports one checked file', () => {
    const r = cli(st.heads.supabase);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /1 SQL file\(s\) checked/);
    assert.match(r.out, /supabase\/migrations\/0001_init\.sql/);
  });

  it('MA2: the script passes a zero-SQL app PR with every database url unreachable', () => {
    const r = cli(st.heads.docs);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /0 SQL file\(s\)/);
  });

  it('MA3: an app drizzle path is unknown SQL, never a question to the harness database', () => {
    const r = cli(st.heads.drizzle);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /1 SQL file\(s\) checked/);
    assert.doesNotMatch(r.out, /ECONNREFUSED|agentic_os/);
  });

  it('MA4: the script refuses when it cannot tell which repo it checks', () => {
    const r = cli(st.heads.docs, []);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /cannot tell which repo/);
  });

  it('MA5: SQL outside the contract folder is refused and the database is not read', async () => {
    for (const head of [st.heads.outside, st.heads.accent]) {
      const v = await check(head);
      assert.equal(v.ok, false, v.message);
      assert.match(v.message, /outside supabase\/migrations/);
      assert.deepEqual(v.calls, []);
    }
  });

  it('MA6: an edited migration is refused', async () => {
    await applied(5);
    const v = await check(st.heads.edited);
    assert.equal(v.ok, false, v.message);
    assert.match(v.message, /changes a migration/);
  });

  it('MA10: a deleted migration is refused, alone and swapped for a new one', async () => {
    await applied(1);
    for (const head of [st.heads.swap, st.heads.deleted]) {
      const v = await check(head);
      assert.equal(v.ok, false, v.message);
      assert.match(v.message, /changes a migration/);
      assert.deepEqual(v.calls, []);
    }
  });

  it('MA11: a "none" contract refuses added SQL, passes a delete, and a zero-SQL PR reads no database', async () => {
    const added = await check(st.heads.supabase, { migrations: 'none' });
    assert.equal(added.ok, false, added.message);
    assert.match(added.message, /migrations "none"/);
    const deleted = await check(st.heads.deleted, { migrations: 'none' });
    assert.equal(deleted.ok, true, deleted.message);
    const elsewhere = await check(st.heads.deleted, { migrations: { ...FOLDER, dir: 'db' } });
    assert.equal(elsewhere.ok, true, elsewhere.message);
    const docs = await check(st.heads.docs);
    assert.equal(docs.ok, true, docs.message);
    assert.deepEqual([...added.calls, ...deleted.calls, ...elsewhere.calls, ...docs.calls], []);
  });

  it('MA7: an unset database variable refuses, with no other url', async () => {
    const v = await check(st.heads.supabase, { env: { ...harnessDown } });
    assert.equal(v.ok, false, v.message);
    assert.match(v.message, /APP_DB_URL is not set/);
    assert.deepEqual(v.calls, []);
  });

  it('MA8: a database that is behind refuses, and one with every file applied passes', async () => {
    await applied(1);
    const behind = await check(st.heads.supabase);
    assert.equal(behind.ok, false, behind.message);
    assert.match(behind.message, /has 1 .*lists 2/);
    await applied(2);
    const equal = await check(st.heads.supabase);
    assert.equal(equal.ok, true, equal.message);
    assert.deepEqual(equal.calls, ['public.app_migrations']);
  });

  it('MA9: a missing table, no contract and a table name that is not an identifier all refuse', async () => {
    const missing = await check(st.heads.supabase, { migrations: { ...FOLDER, applied_table: 'public.nope' } });
    assert.equal(missing.ok, false);
    assert.match(missing.message, /public\.nope does not exist/);
    const none = await check(st.heads.supabase, { readContract: () => ({ contract: null, problem: 'no appRepos entry' }) });
    assert.equal(none.ok, false);
    assert.match(none.message, /no appRepos entry/);
    const bad = await check(st.heads.supabase, { migrations: { ...FOLDER, applied_table: 'x; drop table y' } });
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.calls, []);
  });
});

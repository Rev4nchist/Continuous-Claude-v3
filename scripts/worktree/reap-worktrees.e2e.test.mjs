// Card worktree-reaper: end-to-end cases wA to wJ. Each case builds a real temp git repo (the "primary"), real worktrees and real junctions,
// then runs the reaper's run() on it. Nothing here touches the real checkout or the real ~/.claude (home is a temp folder).
// Each test names the change that breaks it.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from './reap-worktrees.mjs';
import * as reaper from './reap-worktrees.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'reap-worktrees.mjs');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'reaper-e2e-'));
const children = [];
after(() => { for (const c of children) try { c.kill(); } catch { /* gone */ } rmSync(tmp, { recursive: true, force: true }); });

const GIT_ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false'];
function git(cwd, ...args) {
  const env = { ...process.env }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const r = spawnSync('git', [...GIT_ID, '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, env });
  return { status: r.status, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
}

/** A temp primary repo on main with one commit, a .gitignore and an empty .claude/worktrees. */
function makePrimary() {
  const root = mkdtempSync(path.join(tmp, 'primary-'));
  const home = mkdtempSync(path.join(tmp, 'home-'));
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(root, 'README.md'), 'one\n');
  writeFileSync(path.join(root, '.gitignore'), 'node_modules\n.env\n.claude/cache/\n.claudedocs/\n.next-e2e*\ntest-results/\nnext-env.d.ts\nAGENTS.md\nnotes.local\n');
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'one');
  mkdirSync(path.join(root, '.claude', 'worktrees'), { recursive: true });
  return { root, home, wt: path.join(root, '.claude', 'worktrees') };
}
function addWt(p, name, branch = `card/${name}`) {
  const dir = path.join(p.wt, name);
  const r = git(p.root, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
  assert.equal(r.status, 0, r.err);
  return dir;
}
/** Sets every file and folder (links are not touched, not followed) to `days` days old. */
function age(dir, days) {
  const t = new Date(Date.now() - days * 86400000);
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(full);
      utimesSync(full, t, t);
    }
    utimesSync(d, t, t);
  };
  walk(dir);
}
const canary = () => { const d = mkdtempSync(path.join(tmp, 'canary-')); writeFileSync(path.join(d, 'keep.txt'), 'must survive'); return d; };
const opts = (p, over = {}) => ({ root: p.root, home: p.home, now: Date.now(), lanes: [], procLines: [], landRunning: false, apply: true, codeOk: true, ...over });
const rowOf = (res, name) => res.rows.find((r) => r.name === name);
const listed = (p, dir) => git(p.root, 'worktree', 'list', '--porcelain').out.toLowerCase().includes(dir.replace(/\\/g, '/').toLowerCase());

// wA: unlink with rmSync recursive or follow the junction -> the canary file in the link target is deleted.
test('wA: a junction in a removable worktree is unlinked and its target survives (canary)', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-a'); const target = canary();
  symlinkSync(target, path.join(dir, 'node_modules'), 'junction');
  age(dir, 3);
  const res = run(opts(p));
  assert.equal(rowOf(res, 'wt-a').action, 'removed', JSON.stringify(rowOf(res, 'wt-a')));
  assert.equal(existsSync(dir), false);
  assert.equal(listed(p, dir), false);
  assert.equal(readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'must survive');
});

// wB: skip the rename probe, or ignore its failure -> a folder that a process holds is removed or half removed.
test('wB: a folder that a process holds is kept as held, stays registered and is not left locked', async () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-b');
  age(dir, 3);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  children.push(child);
  await new Promise((r) => setTimeout(r, 400));
  const res = run(opts(p));
  const row = rowOf(res, 'wt-b');
  assert.equal(row.action, 'keep');
  assert.equal(row.proof, 'hold');
  assert.equal(existsSync(path.join(dir, 'README.md')), true);
  assert.equal(listed(p, dir), true);
  assert.doesNotMatch(git(p.root, 'worktree', 'list', '--porcelain').out, /locked/);
  child.kill();
});

// wC: drop the dirty check or the ignored-file check -> uncommitted work or a .env file is deleted with the folder.
test('wC: a tracked change and an ignored .env each keep the folder', () => {
  const p = makePrimary(); const dirty = addWt(p, 'wt-dirty'); const env = addWt(p, 'wt-env');
  writeFileSync(path.join(dirty, 'README.md'), 'changed\n');
  writeFileSync(path.join(env, '.env'), 'SECRET=1\n');
  age(dirty, 3); age(env, 3);
  const res = run(opts(p));
  assert.deepEqual([rowOf(res, 'wt-dirty').action, rowOf(res, 'wt-dirty').proof], ['keep', 'clean']);
  assert.deepEqual([rowOf(res, 'wt-env').action, rowOf(res, 'wt-env').proof], ['keep', 'clean']);
  assert.equal(readFileSync(path.join(env, '.env'), 'utf8'), 'SECRET=1\n');
});

// wD: match the lane by folder name only, or read a closed lane as open, or treat an unreadable board as empty.
test('wD: an open lane keeps a folder by its name or by its branch; a done lane does not; an unreadable board keeps all', () => {
  const p = makePrimary();
  const byName = addWt(p, 'wt-lane', 'card/other'); const byBranch = addWt(p, 'wt-x', 'card/lane-b'); const closed = addWt(p, 'wt-closed', 'card/closed-lane');
  for (const d of [byName, byBranch, closed]) age(d, 3);
  const lanes = [{ id: 'wt-lane', state: 'active' }, { id: 'lane-b', state: 'ready' }, { id: 'closed-lane', state: 'done' }];
  const res = run(opts(p, { lanes }));
  assert.deepEqual([rowOf(res, 'wt-lane').action, rowOf(res, 'wt-lane').proof], ['keep', 'lane']);
  assert.deepEqual([rowOf(res, 'wt-x').action, rowOf(res, 'wt-x').proof], ['keep', 'lane']);
  assert.equal(rowOf(res, 'wt-closed').action, 'removed');
  const p2 = makePrimary(); const d2 = addWt(p2, 'wt-unk'); age(d2, 3);
  assert.deepEqual([rowOf(run(opts(p2, { lanes: null })), 'wt-unk').action, rowOf(run(opts(p2, { lanes: null })), 'wt-unk').proof], ['keep', 'lane']);
});

// wE: remove a folder that holds a file, or leave an empty tree: only empty folders go, bottom-up.
test('wE: an empty unregistered folder tree is removed bottom-up; one with a file is kept whole', () => {
  const p = makePrimary();
  const empty = path.join(p.wt, 'orphan-empty'); mkdirSync(path.join(empty, 'a', 'b'), { recursive: true });
  const full = path.join(p.wt, 'orphan-full'); mkdirSync(path.join(full, 'a'), { recursive: true }); writeFileSync(path.join(full, 'a', 'f.txt'), 'x');
  age(empty, 3); age(full, 3);
  const res = run(opts(p));
  assert.equal(rowOf(res, 'orphan-empty').action, 'removed');
  assert.equal(existsSync(empty), false);
  assert.equal(rowOf(res, 'orphan-full').action, 'keep');
  assert.equal(readFileSync(path.join(full, 'a', 'f.txt'), 'utf8'), 'x');
});

// wF: test only "is an ancestor" -> a branch whose patch is already on main under another sha is kept; a branch with unmerged work must stay.
test('wF: a branch whose patch is on main under another commit is removed; unmerged work is kept', () => {
  const p = makePrimary(); const eq = addWt(p, 'wt-eq'); const un = addWt(p, 'wt-unmerged');
  for (const d of [eq, un]) { writeFileSync(path.join(d, 'f.txt'), `${path.basename(d)}\n`); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', `work ${path.basename(d)}`); }
  git(p.root, 'cherry-pick', git(eq, 'rev-parse', 'HEAD').out);
  age(eq, 3); age(un, 3);
  const res = run(opts(p));
  assert.equal(rowOf(res, 'wt-eq').action, 'removed', JSON.stringify(rowOf(res, 'wt-eq')));
  assert.deepEqual([rowOf(res, 'wt-unmerged').action, rowOf(res, 'wt-unmerged').proof], ['keep', 'finished']);
});

// wG: remove first and copy later, or overwrite an existing copy -> the e2e artifacts are lost, or an earlier copy is clobbered.
test('wG: .claude/cache/e2e is copied to .claudedocs/e2e-<name> first; an existing copy keeps the folder', () => {
  const p = makePrimary(); const a = addWt(p, 'wt-e2e'); const b = addWt(p, 'wt-e2e-conflict');
  for (const d of [a, b]) { mkdirSync(path.join(d, '.claude', 'cache', 'e2e'), { recursive: true }); writeFileSync(path.join(d, '.claude', 'cache', 'e2e', 'out.txt'), 'proof'); }
  mkdirSync(path.join(p.root, '.claudedocs', 'e2e-wt-e2e-conflict'), { recursive: true });
  age(a, 3); age(b, 3);
  const res = run(opts(p));
  assert.equal(rowOf(res, 'wt-e2e').action, 'removed', JSON.stringify(rowOf(res, 'wt-e2e')));
  assert.equal(readFileSync(path.join(p.root, '.claudedocs', 'e2e-wt-e2e', 'out.txt'), 'utf8'), 'proof');
  assert.deepEqual([rowOf(res, 'wt-e2e-conflict').action, rowOf(res, 'wt-e2e-conflict').proof], ['keep', 'saved']);
  assert.equal(existsSync(path.join(b, '.claude', 'cache', 'e2e', 'out.txt')), true);
});

// wH: drop the 24 h rule, or ignore the land marker -> a live folder is removed, or a just-landed folder waits a day.
test('wH: a folder under 24 hours is kept as quiet; a land marker lifts the wait and is removed with the folder', () => {
  const p = makePrimary(); const fresh = addWt(p, 'wt-fresh'); const landed = addWt(p, 'wt-landed');
  age(landed, 0.1); // 2.4 hours old
  const marker = path.join(p.home, '.claude', 'state', 'reaper', 'pending', 'wt-landed.json');
  mkdirSync(path.dirname(marker), { recursive: true }); writeFileSync(marker, JSON.stringify({ path: landed, branch: 'card/wt-landed' }));
  const res = run(opts(p));
  assert.deepEqual([rowOf(res, 'wt-fresh').action, rowOf(res, 'wt-fresh').proof], ['keep', 'quiet']);
  assert.equal(rowOf(res, 'wt-landed').action, 'removed', JSON.stringify(rowOf(res, 'wt-landed')));
  assert.equal(existsSync(marker), false);
});

// wI: probe without the lock, or leave the lock after the probe -> another git call removes the folder mid-probe, or the folder stays locked.
test('wI: the folder is locked while it is renamed and unlocked after the probe', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-probe'); age(dir, 3);
  const seen = [];
  const rename = (from, to) => { seen.push(git(p.root, 'worktree', 'list', '--porcelain').out.includes('locked')); return renameSyncReal(from, to); };
  const res = run(opts(p, { deps: { rename } }));
  assert.equal(rowOf(res, 'wt-probe').action, 'removed', JSON.stringify(rowOf(res, 'wt-probe')));
  assert.ok(seen.length >= 2 && seen.every(Boolean), `renames seen locked: ${seen}`);
});
import { renameSync as renameSyncReal } from 'node:fs';

// wJ: descend into a link while walking an empty folder -> the junction target is entered or deleted, or the folder counts as empty.
test('wJ: a junction inside an otherwise empty unregistered folder keeps the folder and the target', () => {
  const p = makePrimary(); const target = canary();
  const dir = path.join(p.wt, 'orphan-link'); mkdirSync(dir, { recursive: true });
  symlinkSync(target, path.join(dir, 'link'), 'junction');
  age(dir, 3);
  const res = run(opts(p));
  assert.deepEqual([rowOf(res, 'orphan-link').action, rowOf(res, 'orphan-link').proof], ['keep', 'links']);
  assert.equal(lstatSync(path.join(dir, 'link')).isSymbolicLink(), true);
  assert.equal(readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'must survive');
});

// wK: remove in a dry run, or print no row -> the default run deletes.
test('wK: a dry run removes nothing, reports would-remove, and the CLI is a dry run by default', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-dry'); age(dir, 3);
  assert.equal(rowOf(run(opts(p, { apply: false })), 'wt-dry').action, 'would-remove');
  assert.equal(existsSync(dir), true);
  const lanesFile = path.join(p.home, 'lanes.json'); writeFileSync(lanesFile, JSON.stringify({ board: 'continuous-claude', lanes: [{ id: 're-program', state: 'active' }] }));
  const r = spawnSync(process.execPath, [CLI, '--root', p.root, '--home', p.home, '--lanes-file', lanesFile, '--json'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).rows.find((x) => x.name === 'wt-dry').action, 'would-remove');
  assert.equal(existsSync(dir), true);
});

// A lanes file that is not the continuous-claude board with a re-program lane is an unreadable board: every folder is kept (proof lane).
// Breaks when parseLanes takes an empty list, another program's board or a file with no board key as a board (the CLI would plan to remove the folder).
test('wK2: a lanes file that is empty, of another board or without a board key keeps the folder', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-badboard'); age(dir, 3);
  const bad = {
    empty: { board: 'continuous-claude', lanes: [] },
    'no re-program': { board: 'continuous-claude', lanes: [{ id: 'lane-b', state: 'done' }] },
    'another board': { board: 'another-program', lanes: [{ id: 're-program', state: 'active' }] },
    'no board key': { lanes: [{ id: 're-program', state: 'active' }] },
  };
  for (const [name, body] of Object.entries(bad)) {
    const lanesFile = path.join(p.home, 'lanes-bad.json'); writeFileSync(lanesFile, JSON.stringify(body));
    const r = spawnSync(process.execPath, [CLI, '--root', p.root, '--home', p.home, '--lanes-file', lanesFile, '--json'], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const row = JSON.parse(r.stdout).rows.find((x) => x.name === 'wt-badboard');
    assert.deepEqual([row.action, row.proof], ['keep', 'lane'], name);
    assert.equal(existsSync(dir), true, name);
  }
});

// wL: write no audit row, or one without the HEAD sha -> a removed folder cannot be restored from the log.
test('wL: a removal writes one audit row with the HEAD sha', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-audit'); age(dir, 3);
  const head = git(dir, 'rev-parse', 'HEAD').out;
  run(opts(p));
  const rows = readFileSync(path.join(p.home, '.claude', 'logs', 'worktree-reaper.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'wt-audit');
  assert.equal(rows[0].head, head);
});

// wN: skip the rescan after the unlink step -> a worktree whose link cannot be removed goes to git worktree remove with the link inside.
test('wN: a link that cannot be unlinked keeps the whole folder and its target', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-stuck'); const target = canary();
  symlinkSync(target, path.join(dir, 'node_modules'), 'junction');
  age(dir, 3);
  const res = run(opts(p, { deps: { unlink: () => { throw new Error('EPERM'); } } }));
  assert.deepEqual([rowOf(res, 'wt-stuck').action, rowOf(res, 'wt-stuck').proof], ['keep', 'links']);
  assert.equal(listed(p, dir), true);
  assert.equal(readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'must survive');
});

// wO: allow any AGENTS.md or any ignored name -> a hand-written ignored note is deleted; refuse the generated build output -> aph1base stays forever.
test('wO: generated build output (.next-e2e, test-results, next-env.d.ts, a Next AGENTS.md) does not keep a folder; other ignored files do', () => {
  const p = makePrimary(); const gen = addWt(p, 'wt-gen'); const note = addWt(p, 'wt-note'); const hand = addWt(p, 'wt-hand');
  for (const d of [gen, note, hand]) mkdirSync(path.join(d, 'app'), { recursive: true });
  mkdirSync(path.join(gen, 'app', '.next-e2e'), { recursive: true }); writeFileSync(path.join(gen, 'app', '.next-e2e', 'b.js'), 'x');
  mkdirSync(path.join(gen, 'app', 'test-results'), { recursive: true }); writeFileSync(path.join(gen, 'app', 'test-results', 'r.json'), '{}');
  writeFileSync(path.join(gen, 'app', 'next-env.d.ts'), '// x'); writeFileSync(path.join(gen, 'app', 'AGENTS.md'), '<!-- BEGIN:nextjs-agent-rules -->\ngenerated\n');
  writeFileSync(path.join(hand, 'app', 'AGENTS.md'), 'my own notes, written by hand\n');
  writeFileSync(path.join(note, 'notes.local'), 'a hand-written ignored note\n');
  for (const d of [gen, note, hand]) age(d, 3);
  const res = run(opts(p));
  assert.equal(rowOf(res, 'wt-gen').action, 'removed', JSON.stringify(rowOf(res, 'wt-gen')));
  assert.deepEqual([rowOf(res, 'wt-hand').action, rowOf(res, 'wt-hand').proof], ['keep', 'clean']);
  assert.deepEqual([rowOf(res, 'wt-note').action, rowOf(res, 'wt-note').proof], ['keep', 'clean']);
});

// wM: a process that names the path, a running land, or --apply from uncommitted code must each stop every removal.
test('wM: a process naming the folder keeps it; a running land keeps all; uncommitted reaper code keeps all', () => {
  const p = makePrimary(); const a = addWt(p, 'wt-proc'); const b = addWt(p, 'wt-other'); age(a, 3); age(b, 3);
  const res = run(opts(p, { procLines: [`node something.js ${a.replace(/\\/g, '/')}/x`] }));
  assert.deepEqual([rowOf(res, 'wt-proc').action, rowOf(res, 'wt-proc').proof], ['keep', 'process']);
  assert.equal(rowOf(res, 'wt-other').action, 'removed');
  const p2 = makePrimary(); const c = addWt(p2, 'wt-land'); age(c, 3);
  assert.equal(rowOf(run(opts(p2, { landRunning: true })), 'wt-land').proof, 'land');
  const p3 = makePrimary(); const d = addWt(p3, 'wt-code'); age(d, 3);
  assert.equal(rowOf(run(opts(p3, { codeOk: false })), 'wt-code').proof, 'code');
});

/** A worktree that is old, has a junction and holds e2e output. */
function heldCase(name) {
  const p = makePrimary(); const dir = addWt(p, name); const target = canary();
  symlinkSync(target, path.join(dir, 'node_modules'), 'junction');
  mkdirSync(path.join(dir, '.claude', 'cache', 'e2e'), { recursive: true }); writeFileSync(path.join(dir, '.claude', 'cache', 'e2e', 'out.txt'), 'proof');
  age(dir, 3);
  return { p, dir, target, dest: path.join(p.root, '.claudedocs', `e2e-${name}`) };
}
// A rename that always fails stands for a held folder, so these rows run on every platform.
const busyRename = () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); };

// wQ: unlink or copy before the hold probe -> a held folder loses its node_modules link and gets a copy it never asked for.
test('wQ: a held folder keeps its junction and gets no e2e copy', () => {
  const c = heldCase('wt-held-q');
  const res = run(opts(c.p, { deps: { rename: busyRename } }));
  assert.deepEqual([rowOf(res, 'wt-held-q').action, rowOf(res, 'wt-held-q').proof], ['keep', 'hold']);
  assert.equal(lstatSync(path.join(c.dir, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink(), true, 'the junction is still there');
  assert.equal(existsSync(c.dest), false, 'no copy for a held folder');
});

// wR: the first run changes a held folder -> the next run says 'saved', never probes again and the 48 h alert cannot fire.
test('wR: a folder held for over 48 h is still held on the next run and is alerted', () => {
  const c = heldCase('wt-held-r'); const now = Date.now();
  run(opts(c.p, { now, deps: { rename: busyRename } }));
  const res = run(opts(c.p, { now: now + 49 * 3600000, deps: { rename: busyRename } }));
  assert.equal(rowOf(res, 'wt-held-r').proof, 'hold', JSON.stringify(rowOf(res, 'wt-held-r')));
  assert.ok(res.alerts.some((a) => /^wt-held-r: held for over 48 h/.test(a)), `alerts: ${res.alerts}`);
});

// wS: refuse every existing copy -> a folder whose output is already saved stays forever; accept a copy that differs or lacks a file -> output is lost.
test('wS: a copy that holds every source file byte for byte lets the folder go; a differing or missing file keeps it', () => {
  const put = (base, rel, text) => { mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); writeFileSync(path.join(base, rel), text); };
  const make = (name, saved) => {
    const p = makePrimary(); const dir = addWt(p, name); const src = path.join(dir, '.claude', 'cache', 'e2e');
    put(src, 'out.txt', 'proof'); put(src, path.join('sub', 'two.txt'), 'two');
    for (const [rel, text] of saved) put(path.join(p.root, '.claudedocs', `e2e-${name}`), rel, text);
    age(dir, 3);
    return rowOf(run(opts(p)), name);
  };
  const same = make('wt-same', [['out.txt', 'proof'], [path.join('sub', 'two.txt'), 'two'], ['other-evidence.md', 'x']]);
  assert.equal(same.action, 'removed', JSON.stringify(same));
  const differs = make('wt-differs', [['out.txt', 'PROOF'], [path.join('sub', 'two.txt'), 'two']]);
  assert.deepEqual([differs.action, differs.proof], ['keep', 'saved']);
  const missing = make('wt-missing', [['out.txt', 'proof']]);
  assert.deepEqual([missing.action, missing.proof], ['keep', 'saved']);
});

// wT: compare through a linked destination, or accept one inside the worktree -> a file matches itself and the only copy is deleted.
test('wT: a destination that is a link, or resolves into the worktree, keeps the folder and its evidence', () => {
  const evidence = (name) => {
    const p = makePrimary(); const dir = addWt(p, name); const src = path.join(dir, '.claude', 'cache', 'e2e');
    mkdirSync(src, { recursive: true }); writeFileSync(path.join(src, 'out.txt'), 'proof');
    mkdirSync(path.join(p.root, '.claudedocs'), { recursive: true });
    return { p, dir, src, dest: path.join(p.root, '.claudedocs', `e2e-${name}`) };
  };
  const check = (c, name) => {
    age(c.dir, 3);
    const row = rowOf(run(opts(c.p)), name);
    assert.deepEqual([row.action, row.proof], ['keep', 'saved'], JSON.stringify(row));
    assert.equal(readFileSync(path.join(c.src, 'out.txt'), 'utf8'), 'proof', `${name}: the evidence is still there`);
  };
  const toSrc = evidence('wt-link-src'); symlinkSync(toSrc.src, toSrc.dest, 'junction'); check(toSrc, 'wt-link-src');
  const toCopy = evidence('wt-link-out'); const other = canary(); writeFileSync(path.join(other, 'out.txt'), 'proof'); symlinkSync(other, toCopy.dest, 'junction'); check(toCopy, 'wt-link-out');
  // The parent folder of the destination is a link into the worktree: the destination itself is a plain folder.
  const viaParent = evidence('wt-link-parent'); rmSync(path.join(viaParent.p.root, '.claudedocs'), { recursive: true });
  const inside = path.join(viaParent.dir, '.claude', 'cache', 'docs'); mkdirSync(path.join(inside, 'e2e-wt-link-parent'), { recursive: true }); writeFileSync(path.join(inside, 'e2e-wt-link-parent', 'out.txt'), 'proof');
  symlinkSync(inside, path.join(viaParent.p.root, '.claudedocs'), 'junction'); check(viaParent, 'wt-link-parent');
});

// wU: accept a copy target outside the primary's own .claudedocs -> the "copy" sits in another removable worktree and dies with it.
test('wU: a .claudedocs that leads into another worktree keeps the folder and its evidence, with or without a copy there', () => {
  for (const [name, withCopy] of [['wt-sib-copied', true], ['wt-sib-new', false]]) {
    const p = makePrimary(); const dir = addWt(p, name); const other = addWt(p, `${name}-other`);
    const src = path.join(dir, '.claude', 'cache', 'e2e'); mkdirSync(src, { recursive: true }); writeFileSync(path.join(src, 'out.txt'), 'proof');
    const inside = path.join(other, '.claude', 'cache', 'docs'); mkdirSync(inside, { recursive: true });
    if (withCopy) { mkdirSync(path.join(inside, `e2e-${name}`)); writeFileSync(path.join(inside, `e2e-${name}`, 'out.txt'), 'proof'); }
    symlinkSync(inside, path.join(p.root, '.claudedocs'), 'junction');
    age(dir, 3); age(other, 3);
    const row = rowOf(run(opts(p)), name);
    assert.deepEqual([row.action, row.proof], ['keep', 'saved'], JSON.stringify(row));
    assert.equal(readFileSync(path.join(src, 'out.txt'), 'utf8'), 'proof', `${name}: the evidence is still there`);
  }
  // A link whose target is gone has no real path: the folder is refused before any change, not at the copy.
  for (const [name, at] of [['wt-sib-dangling', (r) => path.join(r, '.claudedocs')], ['wt-dest-dangling', (r) => path.join(r, '.claudedocs', 'e2e-wt-dest-dangling')]]) {
    const p = makePrimary(); const dir = addWt(p, name);
    const src = path.join(dir, '.claude', 'cache', 'e2e'); mkdirSync(src, { recursive: true }); writeFileSync(path.join(src, 'out.txt'), 'proof');
    mkdirSync(path.dirname(at(p.root)), { recursive: true });
    const gone = mkdtempSync(path.join(tmp, 'gone-')); symlinkSync(gone, at(p.root), 'junction'); rmSync(gone, { recursive: true });
    age(dir, 3);
    const row = rowOf(run(opts(p)), name);
    assert.deepEqual([row.action, row.proof], ['keep', 'saved'], JSON.stringify(row));
    assert.match(row.reason, /nothing is removed/);
  }
});

// wP: the shape of the pre-pr cli-smoke gate. The script is copied with its sibling folders into a folder that has no .git, and runs with no
// arguments from a temp cwd and a temp HOME. It must end with one fail-closed line, a non-zero exit and no stack frame.
// Breaks it: the git worktree list failure is thrown out of main() again (an uncaught error with a stack frame, as at fa78c48b).
test('wP: no arguments in a copy with no .git ends with one fail-closed line, a non-zero exit and no stack frame', () => {
  const box = mkdtempSync(path.join(tmp, 'nogit-'));
  const keep = (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(src);
  for (const d of ['worktree', 'lib']) cpSync(path.join(HERE, '..', d), path.join(box, 'scripts', d), { recursive: true, filter: keep });
  const home = mkdtempSync(path.join(tmp, 'home-nogit-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const r = spawnSync(process.execPath, [path.join(box, 'scripts', 'worktree', 'reap-worktrees.mjs')], { cwd: home, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  const lines = String(r.stderr ?? '').split(/\r?\n/).filter(Boolean);
  assert.notEqual(r.status, 0, 'a reaper that cannot list worktrees must not exit 0');
  assert.doesNotMatch(String(r.stderr), /\n\s+at /, 'no stack frame');
  assert.equal(lines.length, 1, `one line on stderr, got: ${lines.join(' | ')}`);
  assert.match(lines[0], /^reap-worktrees: /);
  assert.ok(!existsSync(path.join(home, '.claude', 'logs', 'worktree-reaper.jsonl')), 'nothing was removed or logged');
});

// Card temp-reaper-apply-prep: the keep list (reaper-keep.json).
function addTmpWt(p, tmpDir, name) {
  const dir = path.join(tmpDir, name);
  const r = git(p.root, 'worktree', 'add', '-q', '--detach', dir, 'main');
  assert.equal(r.status, 0, r.err);
  age(dir, 3);
  return dir;
}

// wV: drop the keep-list check, or run it only at --apply -> a folder Dave listed is planned for removal (dry run) or removed.
test('wV: a folder on the keep list is kept in a dry run and at apply; an unlisted one is not', () => {
  const p = makePrimary(); const tmpDir = canary();
  const listedDirs = ['blocklist-update-50848', 'blocklist-update-6588'].map((n) => addTmpWt(p, tmpDir, n));
  addTmpWt(p, tmpDir, 'blocklist-update-1');
  for (const apply of [false, true]) {
    const res = run(opts(p, { tmpDir, apply, lanes: [] }));
    for (const n of ['blocklist-update-50848', 'blocklist-update-6588']) {
      assert.deepEqual([rowOf(res, n).action, rowOf(res, n).proof], ['keep', 'keep list: report only (Dave 12-20)'], `${n} apply=${apply}`);
    }
    assert.equal(rowOf(res, 'blocklist-update-1').action, apply ? 'removed' : 'would-remove');
  }
  for (const d of listedDirs) assert.equal(existsSync(d), true);
});

// wW: read a malformed or missing keep list as empty -> the listed folders lose their protection.
test('wW: a malformed or missing keep list stops the run, in a dry run and at apply', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-badkeep'); age(dir, 3);
  const keepFile = path.join(p.home, 'keep.json');
  const bad = ['{ not json', 'null', '{}', '{"keep":"x"}', '{"keep":["a"]}', '{"keep":[{"name":""}]}', '{"keep":[{"name":"a"}]}', '{"keep":[{"name":"a ","reason":"r"}]}', '{"keep":[{"name":"x/a","reason":"r"}]}', null];
  for (const body of bad) {
    rmSync(keepFile, { force: true });
    if (body !== null) writeFileSync(keepFile, body);
    for (const apply of [false, true]) assert.throws(() => run(opts(p, { keepFile, apply })), /keep list/, `${body} apply=${apply}`);
    assert.equal(existsSync(dir), true, String(body));
  }
  writeFileSync(keepFile, '{"keep":[]}');
  assert.equal(rowOf(run(opts(p, { keepFile, apply: false })), 'wt-badkeep').action, 'would-remove');
});

// wX: map a missing keep file to an empty list, or to the worktree-list exit 11 -> the run continues, or the failure reads as a git problem.
test('wX: the CLI with no keep file ends with exit 1 and one line', () => {
  const p = makePrimary(); const dir = addWt(p, 'wt-nokeep'); age(dir, 3);
  const box = mkdtempSync(path.join(tmp, 'nokeep-'));
  const keep = (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(src);
  for (const d of ['worktree', 'lib']) cpSync(path.join(HERE, '..', d), path.join(box, 'scripts', d), { recursive: true, filter: keep });
  rmSync(path.join(box, 'scripts', 'worktree', 'reaper-keep.json'), { force: true });
  const lanesFile = path.join(p.home, 'lanes.json'); writeFileSync(lanesFile, JSON.stringify({ board: 'continuous-claude', lanes: [{ id: 're-program', state: 'active' }] }));
  const r = spawnSync(process.execPath, [path.join(box, 'scripts', 'worktree', 'reap-worktrees.mjs'), '--root', p.root, '--home', p.home, '--lanes-file', lanesFile], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr.trim(), /^reap-worktrees: keep list[^\n]*nothing was removed$/);
  assert.equal(existsSync(dir), true);
});

// wY: leave reaper-keep.json out of the committed-code check -> an uncommitted edit that drops a name is honored at --apply.
test('wY: an uncommitted keep-list edit makes the reaper code not committed', () => {
  const p = makePrimary(); const to = path.join(p.root, 'scripts', 'worktree');
  mkdirSync(to, { recursive: true });
  for (const f of ['reap-worktrees.mjs', 'orphans.mjs', 'reaper-keep.json']) cpSync(path.join(HERE, f), path.join(to, f));
  git(p.root, 'add', '-A'); git(p.root, 'commit', '-q', '-m', 'code');
  assert.equal(reaper.codeIsCommitted(p.root), true);
  writeFileSync(path.join(to, 'reaper-keep.json'), '{"keep":[]}\n');
  const dir = addWt(p, 'wt-dirtykeep'); age(dir, 3);
  const row = rowOf(run(opts(p, { keepFile: path.join(to, 'reaper-keep.json'), codeOk: reaper.codeIsCommitted(p.root) })), 'wt-dirtykeep');
  assert.deepEqual([row.action, row.proof], ['keep', 'code'], JSON.stringify(row));
  assert.equal(existsSync(dir), true);
});

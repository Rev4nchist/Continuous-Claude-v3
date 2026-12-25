// The counsel rounds: SK41 to SK57.
// Part of the stamp-keep tests (card stamp-keep-test-speed). The shared helpers are in stamp-keep-fixture.mjs; the failure list is in stamp-keep.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HERE, CARD_FILE, BASE_TEXT, mkdtempSync, git, commit, scenario, forkMain, keep, cardEdit, KEY, stampPath, readText, carrySetup, carry, bound, dcall, gitMod, mainEditOfCard } from './stamp-keep-fixture.mjs';

// ---- counsel round (12-12 about 16:56): rows SK41 to SK50 ----

test('SK41: git replace (T1): the real evil merge R is replaced by a clean merge F; the predicate and the carry refuse, and the safe git runner reads R, not F', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, evil: true });
  git(s.dir, 'replace', s.newHead, s.clean); // a ref under refs/replace/: plain git now shows F where HEAD still names R
  const plain = git(s.dir, 'rev-parse', `${s.newHead}^{tree}`);
  const safe = (await import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep-git.mjs')).href)).makeGit(s.dir)(['rev-parse', `${s.newHead}^{tree}`]).stdout.trim();
  assert.notEqual(plain, safe, 'the replace ref makes plain git lie about the tree; the safe runner does not');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /replace ref|cannot be trusted/);
});

test('SK42: GIT_DIR and GIT_WORK_TREE of the parent do not move the repository the predicate reads (T1)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const other = scenario({ cardEdits: cardEdit, mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'other last line') } });
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_NO_REPLACE_OBJECTS: process.env.GIT_NO_REPLACE_OBJECTS };
  process.env.GIT_DIR = path.join(other.dir, '.git');
  process.env.GIT_WORK_TREE = other.dir;
  try {
    const r = await keep(s);
    assert.equal(r.ok, true, `the predicate read its own folder, not the repo of GIT_DIR: ${r.why}`);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('SK43: an info/grafts file in the repository: not ok (T1)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  mkdirSync(path.join(s.dir, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(s.dir, '.git', 'info', 'grafts'), '');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /grafts/);
});

test('SK44: card_head set to another commit with no carry behind it (T3): not ok; a card_head that a real carry wrote stays ok (SK35)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') } });
  const tampered = { ...s.stamp, card_head: s.base }; // an empty card set would let a merge that touches the card file pass
  const r = await keep({ ...s, stamp: tampered });
  assert.equal(r.ok, false);
  const forged = await keep({ ...s, stamp: { ...tampered, kept_via: 'stamp-keep' } });
  assert.equal(forged.ok, false, 'kept_via alone is not enough: the chain from card_head to the stamp head must be merges of main');
});

test('SK45: a stamp.void marker newer than the stamp voids the carry (T4); a stamp written after the marker does not', async () => {
  const { s, store } = await carrySetup();
  writeFileSync(`${stampPath(s.dir)}.void`, JSON.stringify({ void: true, at: new Date(Date.now() + 1000).toISOString() }));
  const before = [stampPath(s.dir), store].map(readText);
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /stamp\.void|voided/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
  writeFileSync(`${stampPath(s.dir)}.void`, JSON.stringify({ void: true, at: new Date(Date.now() - 3600 * 1000).toISOString() }));
  assert.equal((await carry(s)).ok, true, 'an older marker does not void a newer stamp');
});

test('SK46: a stamp dated more than 5 minutes in the future is void (E2)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, at: new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString() });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /future/);
});

test('SK47: a tap older than 24 hours is not carried and no clock is renewed (E1)', async () => {
  const { s, d, store } = await carrySetup();
  const raw = JSON.parse(readText(store));
  const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  for (const id of Object.keys(raw.decisions)) raw.decisions[id].tapAt = old;
  writeFileSync(store, JSON.stringify(raw));
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.carried, [], 'neither row is carried');
  assert.ok(bound(d, 'review', s.stampHead) && bound(d, 'land', s.stampHead), 'the old rows stay where they were');
  assert.equal(bound(d, 'review', s.newHead), null);
});

test('SK48: main changes the script of an always gate (context-budget) (E3): not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'scripts/rules/context-budget-guard.mjs': 'export const changed = 1;\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /import closure: scripts\/rules\/context-budget-guard\.mjs/);
});

test('SK49: fork/main moves between the pre-read and the lock (seat ruling: local re-check only): the store refuses and nothing moves', async () => {
  const { s, d, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const r = dcall(d, s, { deps: { beforeLock: () => git(s.dir, 'update-ref', 'refs/remotes/fork/main', s.base) } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /moved after the pre-read/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
  assert.equal(bound(d, 'review', s.newHead), null);
});

test('SK50: the PR body on GitHub is not the body pre-pr checked (E4): not ok, nothing written', async () => {
  const { s, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const r = await carry(s, { findPr: () => ({ number: 900, headSha: s.stampHead, body: 'a body that was edited after pre-pr\n' }) });
  assert.equal(r.ok, false);
  assert.match(r.why, /body hash/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

test('SK51: decisionCarry reads the key, the body hash and fork main itself: a wrong key or body hash of the caller refuses, a made-up main sha or verdict is ignored (E4, T2-B)', async () => {
  const { s, d, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const wrongKey = dcall(d, s, { key: 'Other/repo#1' });
  assert.equal(wrongKey.ok, false);
  assert.match(wrongKey.reason, /key/);
  const wrongBody = dcall(d, s, { bodySha: 'c'.repeat(64) });
  assert.equal(wrongBody.ok, false);
  assert.match(wrongBody.reason, /body/);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before, 'a refused call writes nothing');
  const good = dcall(d, s, { mainSha: 'f'.repeat(40), verdict: { ok: true, merges: 99, mainSha: 'f'.repeat(40) } });
  assert.equal(good.ok, true, good.reason);
  const line = readText(process.env.CCV3_DECISION_LOG_FILE).trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.kind === 'carry');
  assert.equal(line.merges, 1, 'the merge count is the one the predicate computed');
  assert.equal(line.main, forkMain(s), 'the main sha is the one read from the remote, not the caller value');
  assert.equal(line.key, KEY, 'the key is the one of the open PR');
});

// ---- counsel second read (12-12 21:10): rows SK52 to SK56 (T1-B, T3-B, T5) ----

test('SK52: a custom merge driver plus info/attributes drops fork/main\'s edit of a card file with no conflict (T1-B): the stamp is not kept', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard, driver: 'both' });
  // The forgery works: the merge kept the card side and main's edit is gone, so a plain diff of the stamp head to HEAD shows no change to the card file.
  assert.equal(git(s.dir, 'diff', '--name-only', s.stampHead, s.newHead), '', 'main\'s edit of the card file left no trace');
  const r = await keep(s);
  assert.equal(r.ok, false, 'the old predicate called this a disjoint merge');
  assert.match(r.why, /merge driver|attributes/i);
});

test('SK52b: either half alone is refused: a merge.*.driver config, and a .git/info/attributes file (T1-B)', async () => {
  for (const [driver, pattern] of [['config', /merge driver/i], ['attributes', /attributes/i]]) {
    const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, driver });
    const r = await keep(s);
    assert.equal(r.ok, false, `${driver} alone is refused`);
    assert.match(r.why, pattern);
  }
});

test('SK53: stamp.base_commit set to the stamp head empties the card file set (T3-B): not ok, and so is a base that is not an ancestor of main', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard });
  const tampered = { ...s.stamp, base_commit: s.stampHead };
  const a = await keep(s, { stamp: tampered });
  assert.equal(a.ok, false, 'with base_commit = stamp head the card set is empty and main touches the card file');
  assert.match(a.why, /base_commit/);
  // An object that exists but is on neither history: an orphan commit.
  const orphan = git(s.dir, 'commit-tree', '-m', 'orphan', git(s.dir, 'rev-parse', `${s.base}^{tree}`));
  const b = await keep(s, { stamp: { ...s.stamp, base_commit: orphan } });
  assert.equal(b.ok, false);
  assert.match(b.why, /base_commit/);
  // The honest stamp still passes on a disjoint merge.
  const good = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  assert.equal((await keep(good)).ok, true);
});

test('SK54: every git call has a timeout, and a call past the deadline is not started (T5)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const { makeGit } = await gitMod();
  const slow = makeGit(s.dir, { timeoutMs: 400 });
  const t0 = Date.now();
  const hung = slow(['-c', 'alias.hang=!node -e "setTimeout(()=>{},6000)"', 'hang']);
  assert.equal(hung.ok, false, 'a git call that runs past its timeout is a failure, not a wait');
  assert.ok(Date.now() - t0 < 4000, `the call returned after ${Date.now() - t0} ms`);
  const late = makeGit(s.dir, { deadline: Date.now() - 1 });
  const t1 = Date.now();
  const r = late(['rev-parse', 'HEAD']);
  assert.equal(r.ok, false);
  assert.match(r.err, /deadline/);
  assert.ok(Date.now() - t1 < 200, 'no process was started');
});

// Card small-fixes-failed-runs. Way it can fail: a busy machine makes one git call take more than the default limit, and a full run fails.
test('SK54b: a git call of 6 s passes with the default limit', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const { makeGit } = await gitMod();
  const t0 = Date.now();
  const slow = makeGit(s.dir)(['-c', 'alias.slow=!node -e "setTimeout(()=>{},6000)"', 'slow']);
  assert.equal(slow.ok, true, slow.err);
  assert.ok(Date.now() - t0 >= 5500, `control: the call took ${Date.now() - t0} ms, so the alias did not sleep`);
});

test('SK55: core.fsmonitor of the repository is never run by the carry\'s git reads (T5)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const marker = path.join(s.dir, 'fsmonitor-ran.txt');
  const hook = path.join(os.tmpdir(), `fsm-${path.basename(s.dir)}.mjs`);
  writeFileSync(hook, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker.replace(/\\/g, '/'))}, 'ran'); process.stdout.write('\\0');\n`);
  git(s.dir, 'config', 'core.fsmonitor', `node ${hook.replace(/\\/g, '/')}`);
  const { makeGit } = await gitMod();
  assert.equal(makeGit(s.dir)(['status', '--porcelain', '--untracked-files=no']).ok, true);
  assert.equal(existsSync(marker), false, 'the safe runner did not run the fsmonitor hook');
  try { git(s.dir, 'status', '--porcelain', '--untracked-files=no'); } catch { /* the plain call may fail on the hook output; only the marker matters */ }
  assert.equal(existsSync(marker), true, 'control: plain git does run it, so the row can fail');
});

test('SK56: a merge driver in the user HOME git config (global) does not reach the carry (T1-B)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: mainEditOfCard });
  const home = mkdtempSync(path.join(os.tmpdir(), 'gitglobal-'));
  writeFileSync(path.join(home, '.gitconfig'), '[merge "ours"]\n\tdriver = true\n');
  const { makeGit } = await gitMod();
  const homeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
  const viaPlain = execFileSync('git', ['-C', s.dir, 'config', '--get-regexp', '^merge\\..*\\.driver$'], { encoding: 'utf8', env: { ...process.env, ...homeEnv } }).trim();
  assert.match(viaPlain, /merge\.ours\.driver/, 'control: plain git sees the global driver');
  const saved = Object.fromEntries(Object.keys(homeEnv).map((k) => [k, process.env[k]]));
  Object.assign(process.env, homeEnv);
  try {
    const safe = makeGit(s.dir)(['config', '--get-regexp', '^merge\\..*\\.driver$'], { okStatus: [0, 1] });
    assert.equal(safe.stdout.trim(), '', 'the safe runner reads no global or system config');
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test('SK57: core.autocrlf=true in the user global git config does not make every file look modified to the carry (the safe runner reads no global config)', async () => {
  // Breaks when: the runner drops the global config and so also the line-end settings, so a Windows checkout with CRLF files reads as a dirty tree and the carry never runs.
  const home = mkdtempSync(path.join(os.tmpdir(), 'gitglobal-crlf-'));
  writeFileSync(path.join(home, '.gitconfig'), '[core]\n\tautocrlf = true\n');
  const homeEnv = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'xdg') };
  const saved = Object.fromEntries(Object.keys(homeEnv).map((k) => [k, process.env[k]]));
  Object.assign(process.env, homeEnv);
  try {
    const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
    assert.ok(readFileSync(path.join(s.dir, 'docs', 'notes', 'x.md'), 'utf8').includes('\r\n'), 'the merge wrote a CRLF file (autocrlf=true)');
    // A touched file has a stale stat in the index, so git must read its content again: a CRLF file against an LF blob is clean only when autocrlf is known.
    utimesSync(path.join(s.dir, 'docs', 'notes', 'x.md'), new Date(), new Date(Date.now() + 5000));
    assert.equal(git(s.dir, 'status', '--porcelain', '--untracked-files=no'), '', 'control: git with the user config calls the tree clean');
    const r = await keep(s);
    assert.equal(r.ok, true, r.why);
  } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

// The guards of the predicate and the CLI: SK16 to SK21, SK27, SK28, SK30 to SK40.
// Part of the stamp-keep tests (card stamp-keep-test-speed). The shared helpers are in stamp-keep-fixture.mjs; the failure list is in stamp-keep.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gatesFor, HERE, PR_BODY, CARD_FILE, BASE_TEXT, mkdtempSync, git, put, commit, scenario, keep, cardEdit, FREE, stampPath, readText, tapRow, carrySetup, carry, bound, dcall } from './stamp-keep-fixture.mjs';

test('SK16: the new head\'s gate table adds a gate that covers a card file: not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const widened = (names) => [...gatesFor(names), ...(names.includes(CARD_FILE) ? [{ id: 'brand-new-gate' }] : [])];
  const r = await keep(s, { gatesFor: widened });
  assert.equal(r.ok, false);
  assert.match(r.why, /brand-new-gate/);
});

test('SK17: the stamp changes between the check and the write: the carry aborts and writes nothing', async () => {
  const { s, store } = await carrySetup();
  const storeBefore = readText(store);
  const r = await carry(s, { beforeWrite: () => writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, body_sha256: 'f'.repeat(64) })) });
  assert.equal(r.ok, false);
  assert.match(r.why, /changed/i);
  assert.equal(readText(store), storeBefore);
  assert.equal(JSON.parse(readText(stampPath(s.dir))).head, s.stampHead, 'the stamp is not rewritten');
});

// Pre-pr writes a stamp only after a full pass (critic 6), so this row is a defence in depth: a stamp with any row that is not PASS is never carried.
test('SK18: a stamp with a result row that is not PASS voids the carry', async () => {
  const { s } = await carrySetup();
  const stamp = JSON.parse(readText(stampPath(s.dir)));
  stamp.results.push({ step: 'gate:github-tests', status: 'FAIL', detail: 'x' });
  writeFileSync(stampPath(s.dir), JSON.stringify(stamp));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /FAIL/);
});

test('SK19: the stamp is for another branch: not ok', async () => {
  const { s } = await carrySetup();
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, branch: 'another-card' }));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /branch/i);
});

test('SK20: the stamp head is AHEAD of the current head (a rewound branch): not ok', async () => {
  const { s } = await carrySetup();
  git(s.dir, 'reset', '-q', '--hard', s.stampHead);
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, head: s.newHead }));
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /ancestor|rewound|ahead/i);
});

test('SK21: a null base_commit in the stamp: not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep({ ...s, stamp: { ...s.stamp, base_commit: null } });
  assert.equal(r.ok, false);
  assert.match(r.why, /base_commit/);
});

test('SK30: the deny floor reads its globs at the STAMP head: main empties the config and touches a guard file, and the guard glob still stops it', async () => {
  // The config itself is on the fixed floor, so the config edit alone would void. The guard path sorts BEFORE the config in the name list, so the reason names the glob
  // only when the globs come from the stamp head. A floorGlobs that read the merged head would see an empty list and name the config instead.
  const s = scenario({ cardEdits: cardEdit, mainEdits: { '.claude/hooks/src/x-guard.ts': 'export {};\n', 'review-router.config.json': JSON.stringify({ checkpoint: { critical: [], parser: [] }, matrix: { control_plane: [] } }) } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /x-guard\.ts matches \.claude\/hooks\/src\/\*-guard\.ts/);
});

test('SK31: the script run from another checkout than the folder given is refused (the lib and its imports must be the folder\'s own)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep(s, { rootOfScript: path.join(os.tmpdir(), 'somewhere-else') });
  assert.equal(r.ok, false);
  assert.match(r.why, /checkout|root/i);
});

test('SK32: a dirty tracked file in the folder is refused (the import of the gate table would run uncommitted code)', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  writeFileSync(path.join(s.dir, 'README.md'), 'changed after the merge\n');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /dirty|uncommitted/i);
});

// The CLI runs with a throwaway folder as cwd (critic 7): a wrong implementation must never touch the live stamp.
const runCli = (cwd, ...args) => {
  try { return { code: 0, out: execFileSync('node', [path.join(HERE, 'stamp-keep.mjs'), ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }; }
};
test('SK27: the CLI takes the folder only and rejects a head, key, stamp or verdict flag', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-cli-'));
  for (const flag of ['--head', '--from', '--to', '--key', '--stamp', '--verdict']) {
    const r = runCli(tmp, '--carry', flag, 'x');
    assert.notEqual(r.code, 0, `${flag} is refused`);
    assert.match(r.out, /not allowed|folder only/i);
  }
});

test('SK27b: --carry alone is not refused as a flag (it fails later, for the folder is no git checkout)', () => {
  const r = runCli(mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-cli-')), '--carry');
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.out, /not allowed|folder only|Cannot find module/i);
  assert.match(r.out, /not a git checkout|no stamp/i);
});

// The held lock, written the way file-lock.mjs writes one ("<pid> <token>"). A live pid keeps it held however old it is (file-lock.mjs staleContent).
const holdStampLock = (s) => { const lockFile = `${stampPath(s.dir)}.lock`; writeFileSync(lockFile, `${process.pid} held-by-test`); return lockFile; };

test('SK28: the stamp lock is held by another process: the carry returns lock and writes nothing', async () => {
  const { s, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  holdStampLock(s);
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /lock/i);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

// Card stamp-keep-carry-flake. SK28 failed in the pre-pr suite (2026-12-21, 52.6 s): its lock held JSON, so file-lock.mjs read no live pid and took
// the lock over once it was 30 s old (lockStaleMs), and the carry went through. A held lock that is 31 s old by mtime stands for a slow pre-lock phase.
test('SK28b: a held stamp lock that is over 30 s old (a slow pre-lock phase) still refuses the carry', async () => {
  const { s, store } = await carrySetup();
  const before = [stampPath(s.dir), store].map(readText);
  const lockFile = holdStampLock(s);
  const old = new Date(Date.now() - 31_000);
  utimesSync(lockFile, old, old);
  const r = await carry(s);
  assert.equal(r.ok, false, 'a live holder is never stale: the carry must not take its lock');
  assert.match(r.why, /lock/i);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

// ---- critic round on the code (12-12 about 16:00): rows SK33 to SK35 ----

test('SK33: a stamp that skipped the CLI review by a flag is not carried (its cli-skip tap is bound to the old head)', async () => {
  const { s, store } = await carrySetup();
  const stamp = JSON.parse(readText(stampPath(s.dir)));
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...stamp, cr_skipped: true, cr_skip_reason: 'flag' }));
  const before = [stampPath(s.dir), store].map(readText);
  const r = await carry(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /flag skip|cli-skip/i);
  assert.deepEqual([stampPath(s.dir), store].map(readText), before);
});

test('SK34: decisionCarry called by hand with an ancestor head that is not the stamp head moves nothing', async () => {
  const { s, d, store } = await carrySetup();
  tapRow(d, { step: 'review', head: s.base, label: FREE });
  const before = readText(store);
  const r = dcall(d, s, { fromHead: s.base });
  assert.equal(r.ok, false);
  assert.match(r.reason, /stamp/);
  assert.equal(readText(store), before);
  assert.ok(bound(d, 'review', s.base), 'the row stays at the head it was');
  const forged = dcall(d, s, { fromHead: 'a'.repeat(40), toHead: 'b'.repeat(40) });
  assert.equal(forged.ok, false, 'made-up heads move nothing');
});

test('SK35: a second merge of main carries again (card files are counted from the first stamped head), and kept_from stays the first head', async () => {
  const { s, d } = await carrySetup();
  assert.equal((await carry(s)).ok, true);
  const first = JSON.parse(readText(stampPath(s.dir)));
  git(s.dir, 'checkout', '-q', 'main');
  put(s.dir, 'docs/notes/second.md', 'second note\n');
  commit(s.dir, 'main work 2');
  git(s.dir, 'push', '-q', 'fork', 'main');
  git(s.dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  git(s.dir, 'checkout', '-q', 'card');
  git(s.dir, 'merge', '-q', '--no-edit', 'refs/remotes/fork/main');
  const head2 = git(s.dir, 'rev-parse', 'HEAD');
  const r = await carry(s, { findPr: () => ({ number: 900, headSha: first.head, body: PR_BODY }) });
  assert.equal(r.ok, true, r.why);
  const out = JSON.parse(readText(stampPath(s.dir)));
  assert.equal(out.head, head2);
  assert.equal(out.kept_from, s.stampHead, 'kept_from stays the first stamped head');
  assert.equal(out.card_head, s.stampHead);
  assert.ok(bound(d, 'review', head2), 'the pick moved a second time');
});

// ---- aegis round on the code (12-12 about 16:05): rows SK36 to SK40 ----

test('SK36: the fork remote url is repointed at a repo whose main is the new head: ls-remote agrees with itself, GitHub does not: not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const evil = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-evil-'));
  git(evil, 'init', '-q', '--bare', '-b', 'main');
  git(s.dir, 'push', '-q', evil, `${s.newHead}:refs/heads/main`);
  git(s.dir, 'remote', 'set-url', 'fork', evil);
  assert.equal(git(s.dir, 'ls-remote', 'fork', 'refs/heads/main').split('\t')[0], s.newHead, 'the lie is set up: the repointed remote says main is the new head');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /GitHub/);
  const unreadable = await keep(s, { ghMain: () => null });
  assert.equal(unreadable.ok, false, 'a main that GitHub cannot report is not trusted');
  const promised = await keep(s, { ghMain: async () => s.newHead });
  assert.equal(promised.ok, false, 'an answer that is not a plain sha (a Promise) is unreadable, not a crash');
});

test('SK37: a card file imports a module that no file answers: the closure has a gap, not ok', async () => {
  const s = scenario({ cardEdits: { [CARD_FILE]: `import './nope.mjs';\n${BASE_TEXT}` }, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /import closure: .*cannot be resolved/);
});

test('SK38: main changes a module that a card file imports: the import closure voids (and a closure the card loads by a computed name voids too)', async () => {
  const s = scenario({ cardEdits: { [CARD_FILE]: `import { h } from './helper.mjs';\nexport const x = h;\n${BASE_TEXT}` }, mainEdits: { 'scripts/github/lib/helper.mjs': 'export const h = 2;\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /import closure: scripts\/github\/lib\/helper\.mjs is imported/);
  const dyn = scenario({ cardEdits: { [CARD_FILE]: `export const load = (n) => import(n);\n${BASE_TEXT}` }, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const d = await keep(dyn);
  assert.equal(d.ok, false);
  assert.match(d.why, /computed name/);
});

test('SK39: a stamp with a SKIP row (a skipped CodeRabbit run, reason cap) is carried; the stamp keeps its skip fields', async () => {
  const { s } = await carrySetup();
  const stamp = JSON.parse(readText(stampPath(s.dir)));
  stamp.results.push({ step: 'coderabbit', status: 'SKIP', detail: 'cap' });
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...stamp, cr_skipped: true, cr_skip_reason: 'cap' }));
  const r = await carry(s);
  assert.equal(r.ok, true, r.why);
  const out = JSON.parse(readText(stampPath(s.dir)));
  assert.equal(out.cr_skip_reason, 'cap');
  assert.equal(out.head, s.newHead);
});

test('SK40: decisionCarry called by hand over a plain commit (a card edit after the stamp) moves nothing', async () => {
  const { s, d, store } = await carrySetup();
  put(s.dir, 'docs/notes/after.md', 'a card commit after the merge\n');
  git(s.dir, 'add', 'docs/notes/after.md'); // only this file: `commit()` adds all and would track the stamp file
  git(s.dir, 'commit', '-q', '-m', 'card work after the merge');
  const plain = git(s.dir, 'rev-parse', 'HEAD');
  writeFileSync(stampPath(s.dir), JSON.stringify({ ...s.stamp, head: s.newHead }));
  tapRow(d, { step: 'review', head: s.newHead, label: FREE });
  const before = readText(store);
  const r = dcall(d, s, { fromHead: s.newHead, toHead: plain, deps: { findPr: () => ({ number: 900, headSha: s.newHead, body: PR_BODY }) } });
  assert.equal(r.ok, false);
  assert.match(r.reason, /predicate: shape/);
  assert.equal(readText(store), before);
});

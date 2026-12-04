// land-cascade.test.mjs (card coord-seat-cascade). Every row builds a temp git repo; the real repo and the real ledger are never read or written.
// Run: node --test scripts/coordination/land-cascade.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as C from './land-cascade.mjs';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const LINES = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);

function repoFixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'land-cascade-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, env: ENV, encoding: 'utf8' }).trim();
  const put = (file, text) => writeFileSync(path.join(dir, file), text);
  const commit = (msg, date) => { g('add', '-A'); execFileSync('git', ['commit', '-q', '-m', msg], { cwd: dir, env: { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }); return g('rev-parse', 'HEAD'); };
  g('init', '-q', '-b', 'main');
  put('a.txt', LINES.join('\n') + '\n'); put('b.txt', 'b\n'); put('c.txt', 'c\n');
  const base = commit('base', '2026-11-29T10:00:00Z');
  // a branch off base that edits files, returns its head
  const branch = (name, edits, date = '2026-11-29T10:05:00Z') => {
    g('checkout', '-q', '-b', name, base);
    for (const [f, t] of Object.entries(edits)) put(f, t);
    const head = commit(name, date);
    g('checkout', '-q', 'main');
    return head;
  };
  return { dir, g, put, commit, base, branch, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const edited = (n, text) => LINES.map((l, i) => (i === n ? text : l)).join('\n') + '\n';

// the landed change: a.txt line 1 edited, merged with a merge commit on main
function land(f) {
  const head = f.branch('landed', { 'a.txt': edited(0, 'landed first line') });
  execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'Merge landed', 'landed'], { cwd: f.dir, env: { ...ENV, GIT_AUTHOR_DATE: '2026-11-29T11:00:00Z', GIT_COMMITTER_DATE: '2026-11-29T11:00:00Z' } }); // the land is dated like its ledger row
  return { head, merge: f.g('rev-parse', 'HEAD') };
}
const row = (pr, headRef, head, extra = {}) => ({ pr, headRef, head, lastTap: null, status: 'ok', ...extra });
const verdictOf = (res, pr) => res.find((r) => r.pr === pr);

test('C1 a branch that edits a merged file gets NOW (file overlap)', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('overlap', { 'a.txt': edited(19, 'overlap last line') }); // same file, other hunk: merges clean
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(1, 'overlap', h)] });
    assert.equal(verdictOf(res, 1).verdict, 'NOW');
    assert.match(verdictOf(res, 1).reason, /overlap/);
    assert.match(verdictOf(res, 1).reason, /a\.txt/);
  } finally { f.done(); }
});

test('C2 a merge-tree conflict gets NOW with a conflict reason', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('clash', { 'a.txt': edited(0, 'clash first line') });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(2, 'clash', h)] });
    assert.equal(verdictOf(res, 2).verdict, 'NOW');
    assert.match(verdictOf(res, 2).reason, /conflict/);
  } finally { f.done(); }
});

test('C3 disjoint files and a clean merge get LATER', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('disjoint', { 'c.txt': 'changed c\n' });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(3, 'disjoint', h)] });
    assert.equal(verdictOf(res, 3).verdict, 'LATER');
    assert.match(verdictOf(res, 3).reason, /no file overlap/);
  } finally { f.done(); }
});

test('C4 a branch with a Land tap on record and no conflict gets the hold text, also when files overlap', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('tapped', { 'a.txt': edited(19, 'tapped last line') });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(4, 'tapped', h, { lastTap: { step: 'land', at: '2026-11-29T10:30:00Z', headMatches: true } })] });
    assert.equal(verdictOf(res, 4).verdict, 'LATER');
    assert.match(verdictOf(res, 4).reason, /do not merge main: it voids the tap/);
  } finally { f.done(); }
});

test('C5 a Land tap does not hold a branch that conflicts: the conflict still gets NOW', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('tapclash', { 'a.txt': edited(0, 'tap clash first line') });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(5, 'tapclash', h, { lastTap: { step: 'land' } })] });
    assert.equal(verdictOf(res, 5).verdict, 'NOW');
    assert.match(verdictOf(res, 5).reason, /conflict/);
  } finally { f.done(); }
});

test('C6 a lane that waits on the landed lane gets NOW, though its files are disjoint', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('waiter', { 'c.txt': 'waiter c\n' });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(6, 'waiter', h)], landedLane: 'coord-x', waits: { waiter: ['coord-x', 'other'] } });
    assert.equal(verdictOf(res, 6).verdict, 'NOW');
    assert.match(verdictOf(res, 6).reason, /waits on coord-x/);
  } finally { f.done(); }
});

test('C7 a branch that already has the merge gets NONE', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    f.g('checkout', '-q', '-b', 'has', L.merge);
    f.put('c.txt', 'has c\n');
    const h = f.commit('has', '2026-11-29T10:40:00Z');
    f.g('checkout', '-q', 'main');
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(7, 'has', h)] });
    assert.equal(verdictOf(res, 7).verdict, 'NONE');
    assert.match(verdictOf(res, 7).reason, /already has/);
  } finally { f.done(); }
});

test('C8 a head that git does not know is "not checked", never LATER', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(8, 'ghost', 'f'.repeat(40))] });
    assert.equal(verdictOf(res, 8).verdict, 'NOT-CHECKED');
    assert.match(verdictOf(res, 8).reason, /head not in the repo/);
  } finally { f.done(); }
});

test('C9 stats counts, per land, the branches that merged main within 30 minutes after it', () => {
  const f = repoFixture();
  try {
    const L = land(f); // the land: ts below
    const t0 = '2026-11-29T11:00:00Z';
    // quick: merges the landed merge 10 minutes after the land
    f.g('checkout', '-q', '-b', 'quick', 'landed');
    f.put('c.txt', 'quick c\n'); f.commit('quick work', '2026-11-29T10:50:00Z');
    execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'Merge main into quick', L.merge], { cwd: f.dir, env: { ...ENV, GIT_AUTHOR_DATE: '2026-11-29T11:10:00Z', GIT_COMMITTER_DATE: '2026-11-29T11:10:00Z' } });
    // slow: merges it 90 minutes after the land
    f.g('checkout', '-q', '-b', 'slow', 'landed');
    f.put('b.txt', 'slow b\n'); f.commit('slow work', '2026-11-29T10:50:00Z');
    execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'Merge main into slow', L.merge], { cwd: f.dir, env: { ...ENV, GIT_AUTHOR_DATE: '2026-11-29T12:30:00Z', GIT_COMMITTER_DATE: '2026-11-29T12:30:00Z' } });
    f.g('checkout', '-q', 'main');
    const ledger = [JSON.stringify({ schema: 1, ts: t0, pr: 900, mergeSha: L.merge }), 'not json', JSON.stringify({ schema: 1, ts: '2026-11-01T00:00:00Z', pr: 1, mergeSha: L.merge })];
    const s = C.statsOf({ repo: f.dir, ledgerLines: ledger, nowMs: Date.parse('2026-11-29T15:00:00Z'), sinceMs: Date.parse('2026-11-22T15:00:00Z'), branches: ['quick', 'slow'] });
    assert.equal(s.lands.length, 1);
    assert.equal(s.lands[0].pr, 900);
    assert.deepEqual(s.lands[0].branches, ['quick']);
    assert.equal(s.lands[0].count, 1);
    assert.equal(s.badLines, 1);
    assert.equal(s.outsideWindow, 1);
  } finally { f.done(); }
});

test('C9b stats does not count a merge before the land, a merge whose first parent has the land, or a merge that does not hold the land', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const at = (iso) => ({ ...ENV, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso });
    const mergeAt = (iso, ref, msg) => execFileSync('git', ['merge', '-q', '--no-ff', '-m', msg, ref], { cwd: f.dir, env: at(iso) });
    // early: takes the landed merge, but the merge commit is dated 30 minutes BEFORE the land (11:00)
    f.g('checkout', '-q', '-b', 'early', 'landed'); f.put('c.txt', 'early c\n'); f.commit('early work', '2026-11-29T10:40:00Z');
    mergeAt('2026-11-29T10:30:00Z', L.merge, 'Merge main into early');
    // already: starts from the landed merge, so its first parent holds the land; a merge of a side branch inside the window is not a take-main
    f.g('checkout', '-q', 'main'); f.branch('side', { 'b.txt': 'side b\n' }, '2026-11-29T10:10:00Z');
    f.g('checkout', '-q', '-b', 'already', L.merge); f.put('c.txt', 'already c\n'); f.commit('already work', '2026-11-29T10:50:00Z');
    mergeAt('2026-11-29T11:10:00Z', 'side', 'Merge side into already');
    // other: from base, merges the side branch inside the window; neither side holds the land
    f.g('checkout', '-q', '-b', 'other', f.base); f.put('c.txt', 'other c\n'); f.commit('other work', '2026-11-29T10:50:00Z');
    mergeAt('2026-11-29T11:10:00Z', 'side', 'Merge side into other');
    // based: branches off main after the land, so the land merge itself is in its log, dated at the land time: that is the land, not a take-main
    f.g('checkout', '-q', '-b', 'based', L.merge); f.put('c.txt', 'based c\n'); f.commit('based work', '2026-11-29T11:20:00Z');
    f.g('checkout', '-q', 'main');
    const s = C.statsOf({ repo: f.dir, ledgerLines: [JSON.stringify({ schema: 1, ts: '2026-11-29T11:00:00Z', pr: 901, mergeSha: L.merge })], nowMs: Date.parse('2026-11-29T15:00:00Z'), sinceMs: Date.parse('2026-11-22T15:00:00Z'), branches: ['early', 'already', 'other', 'based'] });
    assert.equal(s.lands[0].count, 0);
    assert.deepEqual(s.lands[0].branches, []);
  } finally { f.done(); }
});

test('C9c stats counts one take-main merge once, named by its branch, though main and every later branch hold it', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const at = (iso) => ({ ...ENV, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso });
    // taker: takes main 10 minutes after the land, then lands itself (its merge commit is now in main's history)
    f.g('checkout', '-q', '-b', 'taker', 'landed'); f.put('c.txt', 'taker c\n'); f.commit('taker work', '2026-11-29T10:50:00Z');
    execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'Merge main into taker', L.merge], { cwd: f.dir, env: at('2026-11-29T11:10:00Z') });
    f.g('checkout', '-q', 'main');
    execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'Merge pull request #9 from x/taker', 'taker'], { cwd: f.dir, env: at('2026-11-29T11:50:00Z') });
    // bystander: starts from main after that, so it holds the same history
    f.g('checkout', '-q', '-b', 'bystander', 'main'); f.put('b.txt', 'by b\n'); f.commit('bystander work', '2026-11-29T12:00:00Z');
    f.g('checkout', '-q', 'main');
    const s = C.statsOf({ repo: f.dir, ledgerLines: [JSON.stringify({ schema: 1, ts: '2026-11-29T11:00:00Z', pr: 902, mergeSha: L.merge })], nowMs: Date.parse('2026-11-29T15:00:00Z'), sinceMs: Date.parse('2026-11-22T15:00:00Z'), branches: ['main', 'bystander'] });
    assert.equal(s.lands[0].count, 1);
    assert.deepEqual(s.lands[0].branches, ['taker']);
  } finally { f.done(); }
});

// Card cascade-target-fixes. open-prs.json gives every open PR a lastTap (the Open PR tap), so a hold on any lastTap made LATER of every clean row.
test('C11 an Open PR tap does not hold a branch: a file overlap still gets NOW', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('opened', { 'a.txt': edited(19, 'opened last line') });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(11, 'opened', h, { lastTap: { step: 'open-pr', headMatches: true } })] });
    assert.equal(verdictOf(res, 11).verdict, 'NOW');
    assert.match(verdictOf(res, 11).reason, /overlap/);
  } finally { f.done(); }
});

test('C12 a Land tap bound to an older head does not hold the branch', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('oldtap', { 'a.txt': edited(19, 'oldtap last line') });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(12, 'oldtap', h, { lastTap: { step: 'land', headMatches: false } })] });
    assert.equal(verdictOf(res, 12).verdict, 'NOW');
  } finally { f.done(); }
});

test('C13 a waiting lane with the production row shape (Open PR tap) gets NOW from the waits rule', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('waiter2', { 'c.txt': 'waiter2 c\n' });
    const res = C.affectedOf({ repo: f.dir, mergeSha: L.merge, rows: [row(13, 'waiter2', h, { lastTap: { step: 'open-pr', headMatches: true } })], landedLane: 'coord-x', waits: { waiter2: ['coord-x'] } });
    assert.equal(verdictOf(res, 13).verdict, 'NOW');
    assert.match(verdictOf(res, 13).reason, /waits on coord-x/);
  } finally { f.done(); }
});

test('C15 stats reports a failed git read: readFailures counts the refs that did not read', () => {
  const f = repoFixture();
  try {
    const res = C.statsOf({ repo: f.dir, ledgerLines: [], nowMs: Date.parse('2026-11-30T00:00:00Z'), sinceMs: Date.parse('2026-11-29T00:00:00Z'), branches: ['refs/remotes/fork/does-not-exist'] });
    assert.equal(res.readFailures, 1);
  } finally { f.done(); }
});

test('C10 the CLI: affected prints one line per open branch and writes nothing; a missing open-prs.json exits 3', () => {
  const f = repoFixture();
  try {
    const L = land(f);
    const h = f.branch('disjoint', { 'c.txt': 'changed c\n' });
    const prs = path.join(f.dir, '..', `prs-${path.basename(f.dir)}.json`);
    writeFileSync(prs, JSON.stringify({ schema: 1, rows: [row(3, 'disjoint', h)] }));
    const out = [];
    const code = C.run(['affected', L.merge, '--repo', f.dir, '--prs', prs], {}, (l) => out.push(l));
    rmSync(prs, { force: true });
    assert.equal(code, 0);
    assert.equal(out.filter((l) => /^PR 3 /.test(l)).length, 1);
    assert.match(out.join('\n'), /PR 3 disjoint: LATER/);
    const out2 = [];
    const code2 = C.run(['affected', L.merge, '--repo', f.dir, '--prs', path.join(f.dir, 'absent.json')], {}, (l) => out2.push(l));
    assert.equal(code2, 3);
    assert.match(out2.join('\n'), /not checked/);
  } finally { f.done(); }
});

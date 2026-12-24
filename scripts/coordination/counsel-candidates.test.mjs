// Tests for counsel-candidates.mjs (card counsel-package): the read-only collector that ranks new card work for the T3 counsel packet.
// Run: node --test scripts/coordination/counsel-candidates.test.mjs
// The ranking and window code are pure functions, so most rows call them. Two rows run the real CLI with a cards file.
//
// How the collector can fail, and the test that catches it (written before the code):
//   no new work gives output or a non-zero exit                                                            -> C1
//   a head that already has a sent pass stays a candidate, or a new head of the same card is dropped        -> C2
//   a docs-only card ranks above a logic card                                                               -> C3
//   a prepared row moves the window, or a sent row does not                                                 -> C4
//   the first run (no sent row) has no fallback: newest packet within 36 hours, else 24 hours back          -> C5
//   a HIGH or CRITICAL card lands in the batch                                                              -> C6
//   the output holds a PR number or a sha                                                                   -> C7
//   the lens is wrong: a guard file must give Red team, a plan file Architecture and plan, logic Code and tests -> C8
//   a prepared packet with no paste confirmed is not reported                                               -> C9
//   a broken line in the sends file stops the run                                                           -> C10
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchPlan, buildReport, lensFor, rankCards, waitingPackets, windowStartMs } from './counsel-candidates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'counsel-candidates.mjs');
const H = (c) => c.repeat(40);
const NOW = Date.parse('2026-12-15T18:00:00Z');
const HOUR = 3600 * 1000;

const card = (id, over = {}) => ({ id, head: H('a'), files: ['scripts/coordination/x.mjs', 'scripts/coordination/x.test.mjs'], band: 'MID', trust: false, go: true, evidence: true, ...over });

test('C1: no cards gives an empty report and exit 0', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-c-'));
  try {
    const f = path.join(dir, 'cards.json');
    writeFileSync(f, '[]');
    const res = spawnSync(process.execPath, [SCRIPT, '--json', '--cards-file', f, '--sends', path.join(dir, 'none.jsonl'), '--now', String(NOW)], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).candidates, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C2: a head with a sent row is removed; a new head of the same card stays', () => {
  const sends = [{ at: '2026-12-15T10:00:00Z', state: 'sent', cards: ['alpha'], heads: { alpha: H('a') } }];
  const out = rankCards([card('alpha', { head: H('a') }), card('beta')], { sends });
  assert.deepEqual(out.map((c) => c.id), ['beta']);
  const moved = rankCards([card('alpha', { head: H('b') })], { sends });
  assert.deepEqual(moved.map((c) => c.id), ['alpha']);
});

test('C3: a docs-only card ranks below a logic card', () => {
  const docs = card('docs', { files: ['docs/a.md', 'README.md'], band: 'LOW', go: false, evidence: false });
  const logic = card('logic');
  assert.deepEqual(rankCards([docs, logic], { sends: [] }).map((c) => c.id), ['logic', 'docs']);
});

test('C4: a prepared row does not move the window; a sent row does', () => {
  const prepared = { at: '2026-12-15T16:00:00Z', state: 'prepared' };
  const sent = { at: '2026-12-15T12:00:00Z', state: 'sent' };
  assert.equal(windowStartMs({ sends: [prepared], packetMtimes: [], nowMs: NOW }), NOW - 24 * HOUR);
  assert.equal(windowStartMs({ sends: [prepared, sent], packetMtimes: [], nowMs: NOW }), Date.parse(sent.at));
  assert.equal(windowStartMs({ sends: [sent, { at: '2026-12-15T14:00:00Z', state: 'sent' }], packetMtimes: [], nowMs: NOW }), Date.parse('2026-12-15T14:00:00Z'));
});

test('C5: first run falls back to the newest packet within 36 hours, else 24 hours back', () => {
  assert.equal(windowStartMs({ sends: [], packetMtimes: [NOW - 30 * HOUR, NOW - 40 * HOUR], nowMs: NOW }), NOW - 30 * HOUR);
  assert.equal(windowStartMs({ sends: [], packetMtimes: [NOW - 40 * HOUR], nowMs: NOW }), NOW - 24 * HOUR);
  assert.equal(windowStartMs({ sends: [], packetMtimes: [], nowMs: NOW }), NOW - 24 * HOUR);
});

test('C6: HIGH and CRITICAL cards never go in the batch', () => {
  const ranked = rankCards([card('mid1'), card('el', { band: 'ELEVATED' }), card('hi', { band: 'HIGH' }), card('cr', { band: 'CRITICAL' })], { sends: [] });
  const plan = batchPlan(ranked);
  assert.deepEqual([...plan.batch].sort(), ['el', 'mid1']);
  assert.deepEqual([...plan.solo].sort(), ['cr', 'hi']);
});

test('C7: the report holds no PR number and no sha', () => {
  const report = buildReport({ cards: [card('alpha', { band: 'HIGH' }), card('beta')], sends: [], packetMtimes: [], nowMs: NOW });
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /\b[0-9a-f]{40}\b/);
  assert.doesNotMatch(text, /#\d{2,}|\bPR\s*\d{2,}|\bpull\/\d+/i);
  assert.ok(report.candidates.every((c) => !('head' in c)));
});

test('C8: the lens follows the files', () => {
  assert.equal(lensFor(['.claude/hooks/src/t3-advisory-guard.ts'], 'HIGH'), 'Red team');
  assert.equal(lensFor(['scripts/github/land-pr.ps1'], 'HIGH'), 'Red team');
  assert.equal(lensFor(['.claudedocs/adversarial/2026-12-15-plan.md'], 'LOW'), 'Architecture and plan');
  assert.equal(lensFor(['apps/agentic-os/drizzle/0007_x.sql'], 'MID'), 'Architecture and plan');
  assert.equal(lensFor(['scripts/coordination/x.mjs', 'scripts/coordination/x.test.mjs'], 'MID'), 'Code and tests');
});

test('C9: a prepared packet with no paste shows as waiting', () => {
  const sends = [{ at: '2026-12-15T16:00:00Z', state: 'prepared', packet: 'a-packet.md' }, { at: '2026-12-15T09:00:00Z', state: 'prepared', packet: 'b-packet.md' }, { at: '2026-12-15T10:00:00Z', state: 'sent', packet: 'b-packet.md' }];
  assert.deepEqual(waitingPackets(sends), ['a-packet.md']);
});

test('C10: a broken line in the sends file is skipped', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-c-'));
  try {
    const f = path.join(dir, 'cards.json');
    writeFileSync(f, JSON.stringify([card('alpha')]));
    const sends = path.join(dir, 'sends.jsonl');
    writeFileSync(sends, `not json\n\n${JSON.stringify({ at: '2026-12-15T10:00:00Z', state: 'sent', cards: ['zeta'], heads: { zeta: H('z') } })}\n`);
    const res = spawnSync(process.execPath, [SCRIPT, '--json', '--cards-file', f, '--sends', sends, '--now', String(NOW)], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).candidates.map((c) => c.id), ['alpha']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// C11 (CLI run 1 finding 5): a packet that was prepared and never sent must not start the window of a first run. Breaks when packetMtimesIn counts every packet file.
test('C11: packets with a prepared row do not count for the first-run window', async () => {
  const { packetMtimesIn } = await import('./counsel-candidates.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-c-'));
  try {
    writeFileSync(path.join(dir, 'a-packet.md'), 'x');
    writeFileSync(path.join(dir, 'b-packet.md'), 'x');
    const kept = packetMtimesIn(dir, [{ state: 'prepared', packet: 'a-packet.md' }]);
    assert.equal(kept.length, 1);
    assert.equal(packetMtimesIn(dir, []).length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// C12 (CLI run 1 finding 1): the skill must fetch every fork branch before it collects, not only fork/main. Breaks when step 1 of the skill names "git fetch fork main".
test('C12: the skill fetches all fork branches, not only main', async () => {
  const { readFileSync } = await import('node:fs');
  const skill = readFileSync(path.join(HERE, '..', '..', '.claude', 'skills', 'counsel-package', 'SKILL.md'), 'utf8');
  assert.match(skill, /git fetch fork`/);
  assert.doesNotMatch(skill, /git fetch fork main/);
});

// C13 (CLI run 2 finding 3): a git failure must not read as "no candidates". Breaks when the collector swallows the error and exits 0 with an empty list.
// C14 (finding 7): the skill says the packet is gitignored, so the repo .gitignore must say so too (the local info/exclude is not in the repo).
test('C13: a git failure makes the collector exit 2, print nothing on stdout and name git itself', async () => {
  const { copyFileSync } = await import('node:fs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-c-'));
  try {
    // The router config is copied in, so the run reaches git: an empty folder is not a repository.
    copyFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), path.join(dir, 'review-router.config.json'));
    const res = spawnSync(process.execPath, [SCRIPT, '--json', '--repo', dir, '--sends', path.join(dir, 'none.jsonl'), '--now', String(NOW)], { encoding: 'utf8' });
    assert.equal(res.status, 2, res.stderr);
    assert.equal(res.stdout.trim(), '');
    assert.match(res.stderr, /not a git repository/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// C16 (card counsel-packet-newest-go): the list must name the same head as the packet. Breaks when the collector takes the branch tip of a lane
// whose newest GO head is elsewhere: the sent pass never matches, so the lane stays a candidate.
test('C16: a lane with a GO row is listed on its newest GO head, once', async () => {
  const { copyFileSync } = await import('node:fs');
  const { gatherCards } = await import('./counsel-candidates.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-c16-'));
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  const commit = (branch, file) => {
    git('checkout', '-q', '-b', branch, 'main');
    writeFileSync(path.join(dir, file), `${file}\n`);
    git('add', file);
    git('commit', '-q', '-m', file);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q', '-b', 'main');
    copyFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), path.join(dir, 'review-router.config.json'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('update-ref', 'refs/remotes/fork/main', 'main');
    git('update-ref', 'refs/remotes/fork/card/zed', commit('card/zed', 'old.mjs'));
    const newer = commit('card/other', 'new.mjs');
    git('update-ref', 'refs/remotes/fork/card/other', newer);
    const goRows = [{ lane: 'zed', head: newer, at: new Date().toISOString() }];
    const cards = await gatherCards(0, { repo: dir, goRows });
    assert.deepEqual(cards.map((c) => c.id), ['zed'], 'one entry for the head, under the lane of the GO row');
    assert.equal(cards[0].head, newer);
    assert.deepEqual(cards[0].files, ['new.mjs']);
    assert.equal(cards[0].go, true);
    const sent = [{ at: new Date().toISOString(), state: 'sent', cards: ['zed'], heads: { zed: newer } }];
    assert.deepEqual(rankCards(cards, { sends: sent }), [], 'a sent pass on the GO head clears the lane');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C14: the repo .gitignore ignores the counsel packets and not the plan files', async () => {
  const { readFileSync } = await import('node:fs');
  const lines = readFileSync(path.join(HERE, '..', '..', '.gitignore'), 'utf8').split('\n').map((l) => l.trim());
  assert.ok(lines.includes('.claudedocs/adversarial/*-counsel-*-packet.md'));
  assert.ok(!lines.includes('.claudedocs/adversarial/'));
});

// C15 (critic finding 6): the skill must say what to do with exit 2 of the collector, or an empty stdout reads as "Nothing new".
test('C15: the skill tells the model what to do when the collector exits 2', async () => {
  const { readFileSync } = await import('node:fs');
  const skill = readFileSync(path.join(HERE, '..', '..', '.claude', 'skills', 'counsel-package', 'SKILL.md'), 'utf8');
  assert.match(skill, /exit 2/i);
});

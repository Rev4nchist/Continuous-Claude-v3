// Tests for verify-replay.mjs: the false-refute replay of the verifier on the dev-split real Majors (lane re-verifier-replay).
// Ways the replay can fail (one row each below):
//   R1  a holdout, reserve or minor finding enters the candidate list
//   R2  a holdout PR is replayed (the one the map demands a refusal for)
//   R3  a reserve PR is replayed
//   R4  an unknown, non-numeric or fractional PR is replayed
//   R5  the tree is not the commit the CodeRabbit comment was made on
//   R6  a clean, audited run is not counted
//   R7  a void run is counted
//   R8  a run with no raw stream is counted, or the report does not say so
//   R9  a refuted real Major is hidden, or the report says done
//   R10 a refute with a made-up location is counted as a refute
//   R11 a policy-tagged answer is counted as confirmed or plain uncertain
//   R12 the cap is passed
//   R13 a finding with no CodeRabbit text starts a run
//   R14 a failed call is counted as a verdict
//   R15 the replay falls back to a live backend, ledger or fetch
// All fixtures are inline: synthetic PR numbers, a temp tree, injected deps. No live ledger, no network, no real PR id.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertDevPr, pickCandidates, runReplay } from './verify-replay.mjs';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const CFG = { holdoutExclude: [101, 102], reserve: [{ pr: 900, answerKeySource: 'synthetic' }] };

const finding = (over = {}) => ({ key: '101:1', pr: 101, round: 1, severity: 'major', verdict: 'real', source: 'cr', path: 'a.js', startLine: 2, endLine: 2, sha40: SHA, resolvedBy: 'comment', ...over });

function tempTree() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vr-test-'));
  mkdirSync(path.join(dir, 'tree'));
  writeFileSync(path.join(dir, 'tree', 'a.js'), 'one\ntwo\nthree\n');
  return { dir, tree: path.join(dir, 'tree') };
}

const verdictText = (o) => `${JSON.stringify(o)}\n`;

/** Deps that make a counted run by default. Each row changes one part. calls records every backend call. */
function deps(tree, over = {}) {
  const calls = [];
  const d = {
    calls,
    textOf: async () => 'The loop skips the last item.',
    treeFor: async (f) => ({ reviewDir: tree, sha40: f.sha40 }),
    reserve: () => {},
    call: async () => {
      calls.push(1);
      return { text: verdictText({ verdict: 'CONFIRMED', policy: false, reason: 'ok' }), exitCode: 0, stream: '{"type":"system","subtype":"init"}\n' };
    },
    saveStream: async (f) => `streams/${f.key}.stream.jsonl.gz`,
    audit: () => ({ patch: {} }),
    ...over,
  };
  return d;
}

test('R1 only the real Majors of dev PRs are candidates', () => {
  // Breaks when: pickCandidates uses splitSets().replay (it holds holdout PRs) or ignores severity or verdict.
  const all = [
    finding({ key: 'd1', pr: 101 }),
    finding({ key: 'h1', pr: 500 }),
    finding({ key: 'r1', pr: 900 }),
    finding({ key: 'm1', pr: 102, severity: 'minor' }),
    finding({ key: 'n1', pr: 102, verdict: 'noise' }),
    finding({ key: 'd2', pr: 102, severity: 'critical' }),
  ];
  assert.deepEqual(pickCandidates(all, CFG).map((f) => f.key), ['d1', 'd2']);
});

test('R2 a holdout PR is refused before any call', async () => {
  // Breaks when: runReplay does not check setOf(pr) === 'dev' for a finding it is handed.
  const t = tempTree();
  try {
    const d = deps(t.tree);
    await assert.rejects(runReplay({ findings: [finding({ pr: 500 })], cfg: CFG, deps: d }), (e) => e.code === 'NOT_DEV');
    assert.equal(d.calls.length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R3 a reserve PR is refused, also when it is listed in holdoutExclude', async () => {
  // Breaks when: the reserve check runs after the holdoutExclude check.
  const t = tempTree();
  try {
    const cfg = { ...CFG, holdoutExclude: [101, 900] };
    const d = deps(t.tree);
    await assert.rejects(runReplay({ findings: [finding({ pr: 900 })], cfg, deps: d }), (e) => e.code === 'NOT_DEV');
    assert.equal(d.calls.length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R4 an unknown, non-numeric or fractional PR is refused', () => {
  // Breaks when: assertDevPr trusts a value that setOf does not know.
  for (const pr of [777, '101', null, undefined, 1.5, NaN]) {
    assert.throws(() => assertDevPr(pr, CFG), (e) => e.code === 'NOT_DEV', `pr ${String(pr)}`);
  }
  assert.doesNotThrow(() => assertDevPr(101, CFG));
});

test('R5 a tree at another commit than the comment is not run', async () => {
  // Breaks when: the replay trusts treeFor and never compares the sha: a fixed tree makes the verifier refute a real Major.
  const t = tempTree();
  try {
    const d = deps(t.tree, { treeFor: async () => ({ reviewDir: t.tree, sha40: OTHER_SHA }) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(d.calls.length, 0);
    assert.equal(rep.rows[0].counted, false);
    assert.equal(rep.rows[0].reason, 'wrong-sha');
    assert.equal(rep.runs.counted, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R6 a clean audited run is counted once, as confirmed', async () => {
  // Breaks when: a pass line from the audit does not count, or a run is counted twice.
  const t = tempTree();
  try {
    const d = deps(t.tree);
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.deepEqual(rep.counts, { confirmed: 1, refuted: 0, uncertain: 0, policy: 0 });
    assert.equal(rep.runs.counted, 1);
    assert.equal(rep.rows[0].counted, true);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R7 a void run is a failed run and no count', async () => {
  // Breaks when: the audit patch void is ignored and the verdict is still counted.
  const t = tempTree();
  try {
    const d = deps(t.tree, { audit: () => ({ patch: { status: 'failed', void: true, reason: 'read-audit: no-tool-call' } }) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.deepEqual(rep.counts, { confirmed: 0, refuted: 0, uncertain: 0, policy: 0 });
    assert.equal(rep.runs.void, 1);
    assert.equal(rep.runs.counted, 0);
    assert.equal(rep.rows[0].reason, 'read-audit: no-tool-call');
    assert.equal(rep.doneWhenMet, false);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R8 a run with no raw stream does not count and the report says so', async () => {
  // Breaks when: the run is counted without a saved stream (map: such runs do not count and the lane says so).
  const t = tempTree();
  try {
    const d = deps(t.tree, { saveStream: async () => null });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(rep.runs.noStream, 1);
    assert.equal(rep.runs.counted, 0);
    assert.equal(rep.rows[0].reason, 'no-stream');
    assert.match(rep.notes.join('\n'), /runs do not count/i);
    assert.equal(rep.doneWhenMet, false);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R9 a refuted real Major is reported and the lane is not done', async () => {
  // Breaks when: a REFUTED is dropped from the counts, or doneWhenMet stays true, or re-verifier is not flagged for reopen.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: async () => ({ text: verdictText({ verdict: 'REFUTED', refutedAt: 'a.js:2', policy: false }), exitCode: 0, stream: 's\n' }) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(rep.counts.refuted, 1);
    assert.equal(rep.reopenVerifier, true);
    assert.equal(rep.doneWhenMet, false);
    assert.deepEqual(rep.refuted.map((r) => r.key), ['101:1']);
    assert.equal(rep.refuted[0].refutedAt, 'a.js:2');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R10 a refute with a location that is not in the tree counts as uncertain', async () => {
  // Breaks when: the replay re-reads the verdict text itself and skips the location check of verifyFindings.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: async () => ({ text: verdictText({ verdict: 'REFUTED', refutedAt: 'nope.js:9', policy: false }), exitCode: 0, stream: 's\n' }) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(rep.counts.refuted, 0);
    assert.equal(rep.counts.uncertain, 1);
    assert.equal(rep.reopenVerifier, false);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R11 a policy-tagged answer has its own count and is not plain uncertain', async () => {
  // Breaks when: the policy rows fall into the uncertain count.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: async () => ({ text: verdictText({ verdict: 'REFUTED', refutedAt: 'a.js:2', policy: true }), exitCode: 0, stream: 's\n' }) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.deepEqual(rep.counts, { confirmed: 0, refuted: 0, uncertain: 0, policy: 1 });
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R12 the cap stops the replay and the rest is not run', async () => {
  // Breaks when: reserve() is not called before each call, or its throw is not a stop for the whole list.
  const t = tempTree();
  try {
    let n = 0;
    const d = deps(t.tree, { reserve: () => { n += 1; if (n > 2) throw Object.assign(new Error('cap'), { code: 'CAP' }); } });
    const fs = [1, 2, 3, 4].map((i) => finding({ key: `101:${i}` }));
    const rep = await runReplay({ findings: fs, cfg: CFG, deps: d });
    assert.equal(d.calls.length, 2);
    assert.equal(rep.runs.counted, 2);
    assert.equal(rep.runs.notRun, 2);
    assert.equal(rep.rows[3].reason, 'not-run');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R13 a finding with no CodeRabbit text starts no run and takes no budget', async () => {
  // Breaks when: an empty text still reserves a run or calls the backend.
  const t = tempTree();
  try {
    let reserved = 0;
    const d = deps(t.tree, { textOf: async () => '   ', reserve: () => { reserved += 1; } });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(d.calls.length, 0);
    assert.equal(reserved, 0);
    assert.equal(rep.rows[0].reason, 'no-text');
    assert.equal(rep.runs.noText, 1);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R14 a failed backend call is unverified and no count', async () => {
  // Breaks when: an exit code other than 0 is counted as uncertain.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: async () => ({ text: '', exitCode: 1, stream: 's\n' }) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(rep.counts.uncertain, 0);
    assert.equal(rep.runs.unverified, 1);
    assert.equal(rep.rows[0].reason, 'unverified');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R15 no default backend, ledger or fetch: a missing dep is an error, not a live call', async () => {
  // Breaks when: runReplay fills a missing dep with a real cursor run or the live ledger.
  const t = tempTree();
  try {
    for (const name of ['call', 'textOf', 'treeFor', 'reserve', 'saveStream', 'audit']) {
      const d = deps(t.tree);
      delete d[name];
      await assert.rejects(runReplay({ findings: [finding()], cfg: CFG, deps: d }), (e) => e instanceof TypeError && e.message.includes(name), name);
    }
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

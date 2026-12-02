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
//   R16 the tree is not cleaned up after a run, or after a refused tree
//   Real deps (buildRealDeps, every I/O part injected by a fake):
//   R17 an inline comment text keeps the fix marker or hidden bot text
//   R18 an inline finding with no comment id takes a wrong or ambiguous comment
//   R19 an outside-diff item is cut from the wrong finding, or an ambiguous one is guessed
//   R20 the tree is built at the head of the PR, not at the comment sha, or the commit is never fetched
//   R21 a run is not reserved under review-eval-P4, or runs past the P4 scope
//   R22 a model outside the allowlist (Auto, -fast, haiku) runs, or a modelMismatch counts as a good run
//   R23 the raw stream is not saved whole, or the audit gets another run id than the ledger id
//   R24 a missing path option falls back to the live ledger or the home folder
//   R25 the audit gets no git function, so it has no head list and voids a clean run (the live smoke run, 12-01)
//   R26 the git function reads another repo than root, or hides a failed git call
//   R27 a saved stream is not audited again through the replay audit step, or a pass is not counted
//   R28 a re-audit that voids is counted
//   R29 a re-audit takes a non-dev PR
//   R30 a stream with no answer is counted as a verdict
//   R31 to R35 the model verdict behind narration is hidden by the production parse (placement), or a refute behind narration is missed
//   Follow-ups (lane re-verifier-replay-followups):
//   R36 a fenced verdict reads UNCERTAIN in the diagnostic column (the closing fence stays after the object)
//   R37 a failed call drops its raw stream and writes no audit line
//   R38 a second run of one finding overwrites its saved stream
//   R39 a re-audit counts a stream from another model, or one that names none
//   R40 a bad --max (0, negative, fraction, word, no value) is read as no limit
//   R41 --list calls GitHub, so its counts are wrong or slow without it
//   R42 to R44 (CLI run 1 of the follow-ups) a failed run is saved under a normal name, audited without runOk:false, or re-audited into a count
// All fixtures are inline: synthetic PR numbers, a temp tree, injected deps. No live ledger, no network, no real PR id.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { assertDevPr, buildRealDeps, main, outsideDiffItem, pickCandidates, reauditSaved, runReplay } from './verify-replay.mjs';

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

test('R16 the tree is cleaned up after a counted run and after a refused tree', async () => {
  // Breaks when: cleanup is skipped on a return before the audit, or on a wrong-sha tree.
  const t = tempTree();
  try {
    let cleaned = 0;
    const cleanup = () => { cleaned += 1; };
    await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree, { treeFor: async (f) => ({ reviewDir: t.tree, sha40: f.sha40, cleanup }) }) });
    assert.equal(cleaned, 1);
    await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree, { treeFor: async () => ({ reviewDir: t.tree, sha40: OTHER_SHA, cleanup }) }) });
    assert.equal(cleaned, 2);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

// ---------- real deps: every I/O part is a fake ----------

const OPENER = '<' + '!--';
const CR = { login: 'coderabbitai[bot]' };

function realDeps(over = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vr-real-'));
  const rec = { reserved: [], finished: [], audits: [], fetched: [], prepared: [], backend: [] };
  const io = {
    gh: async () => { throw new Error('gh not expected'); },
    fetchCommit: (root, pr, sha) => { rec.fetched.push([root, pr, sha]); },
    prepareReview: async (o) => { rec.prepared.push(o); return { dir: path.join(dir, 'tree'), head: SHA, cleanup: () => {} }; },
    budgetFromFile: () => ({ ok: true }),
    reserveRun: (file, entry) => { rec.reserved.push({ file, entry }); return { ok: true, id: 'LEDGER-1', count: 1 }; },
    finishRun: (file, id, patch) => { rec.finished.push({ file, id, patch }); },
    resolveAgent: () => ({ cmd: 'agent', prefixArgs: [] }),
    buildEnv: () => ({ SAFE: '1' }),
    runAgent: async () => { throw new Error('runAgent not expected'); },
    backend: async (input, opts) => { rec.backend.push({ input, opts }); return { run: { status: 0, timedOut: false, stdout: 'STREAM-LINE-1\nSTREAM-LINE-2\n', durationMs: 5 }, parsed: { text: verdictText({ verdict: 'CONFIRMED', policy: false }), modelMismatch: false, modelVerified: true, usage: { n: 1 } } }; },
    auditReplay: (o) => { rec.audits.push(o); return { patch: {}, line: {} }; },
    ...over.io,
  };
  const opts = { cfg: { evalScopes: { P4: 120 } }, repo: 'owner/repo', root: dir, outDir: path.join(dir, 'out'), ledgerPath: path.join(dir, 'ledger.jsonl'), statePath: path.join(dir, 'audit.jsonl'), model: 'grok-4.7-high', timeoutMs: 1000, env: {}, ...over.opts, io };
  return { dir, rec, d: buildRealDeps(opts), opts };
}

test('R17 an inline comment text has no hidden bot text and no fix marker', async () => {
  // Breaks when: stripBody is not applied: the outcome of the finding would leak to the verifier.
  const r = realDeps({ io: { gh: async () => ({ body: `${OPENER} bot meta -->\nThe loop skips the last item.\n\nAddressed in commit abc1234\n` }) } });
  try {
    const text = await r.d.textOf(finding({ key: '101:55', resolvedBy: 'comment', source: 'inline' }));
    assert.equal(text, 'The loop skips the last item.');
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

const crComment = (over = {}) => ({ user: CR, original_commit_id: SHA, path: 'a.js', body: '**Major** the loop skips the last item', ...over });

test('R18 an inline finding with no comment id takes only one exact comment', async () => {
  // Breaks when: the match ignores the sha, the path, the author or the severity, or guesses between two comments.
  const f = finding({ key: '101:r1-3', resolvedBy: 'round', source: 'inline' });
  const textFor = async (comments) => {
    const r = realDeps({ io: { gh: async () => [comments] } });
    try { return await r.d.textOf(f); } finally { rmSync(r.dir, { recursive: true, force: true }); }
  };
  assert.equal(await textFor([crComment(), crComment({ path: 'b.js' }), crComment({ original_commit_id: OTHER_SHA })]), '**Major** the loop skips the last item');
  assert.equal(await textFor([crComment(), crComment({ body: '**Major** second finding on the same file' })]), null);
  assert.equal(await textFor([crComment({ user: { login: 'someone' } })]), null);
  assert.equal(await textFor([crComment({ body: 'Nitpick: rename this' })]), null);
});

const itemBlock = (file, line, body, fix = '') => [
  '<details>', `<summary>Major · title · <code>${file}:${line}</code></summary><blockquote>`, '<dl>', '<dd>', '', `\`${file}:${line}\``, `**Major** · ${body}`, '',
  ...(fix ? ['<details>', '<summary>Suggested fix</summary>', fix, '</details>', ''] : []), '</dd>', '</dl>', '</blockquote></details>', ''];
const quoted = (lines) => lines.map((l) => `> ${l}`).join('\n');

test('R19 an outside-diff item is cut whole from the review body, and an ambiguous one is not guessed', () => {
  // Breaks when: the cut stops at the nested Suggested fix block, takes the next item, or picks one of two items for one path.
  const body = `Actionable comments posted: 2\n\n${quoted(['**Outside diff range comments (2)**', '', ...itemBlock('src/x.js', 5, 'first item body line', 'fix text here'), ...itemBlock('src/y.js', 9, 'second item body line')])}\n`;
  const x = outsideDiffItem(body, 'src/x.js');
  assert.match(x, /first item body line/);
  assert.match(x, /fix text here/);
  assert.doesNotMatch(x, /second item body line/);
  assert.equal(outsideDiffItem(body, 'src/none.js'), null);
  const twice = `${quoted([...itemBlock('src/x.js', 5, 'one'), ...itemBlock('src/x.js', 8, 'two')])}\n`;
  assert.equal(outsideDiffItem(twice, 'src/x.js'), null);
});

test('R20 the tree is built at the comment sha and the commit is fetched first', async () => {
  // Breaks when: the tree is the PR head, or the sha is not fetched when the repo lacks it.
  const r = realDeps();
  try {
    const tree = await r.d.treeFor(finding({ pr: 101 }));
    assert.deepEqual(r.rec.fetched, [[r.opts.root, 101, SHA]]);
    assert.equal(r.rec.prepared[0].input.range, `${SHA}^..${SHA}`);
    assert.equal(tree.sha40, SHA);
    assert.equal(path.basename(tree.reviewDir), 'tree');
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('R21 a run is reserved under the P4 scope and the budget stops it', async () => {
  // Breaks when: the scope id is not review-eval-P4, the budget is not read first, or a refusal does not stop the replay.
  const r = realDeps();
  try {
    await r.d.reserve(finding());
    assert.equal(r.rec.reserved[0].entry.sessionId, 'review-eval-P4');
    assert.equal(r.rec.reserved[0].entry.purpose, 'eval');
    assert.equal(r.rec.reserved[0].entry.model, 'grok-4.7-high');
    assert.equal(r.rec.reserved[0].file, r.opts.ledgerPath);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
  const full = realDeps({ io: { budgetFromFile: () => ({ ok: false, reason: 'eval-budget' }) } });
  try {
    await assert.rejects(async () => full.d.reserve(finding()), (e) => e.code === 'CAP');
    assert.equal(full.rec.reserved.length, 0);
  } finally { rmSync(full.dir, { recursive: true, force: true }); }
  const refused = realDeps({ io: { reserveRun: () => ({ ok: false, reason: 'cap', count: 300 }) } });
  try {
    await assert.rejects(async () => refused.d.reserve(finding()), (e) => e.code === 'CAP');
  } finally { rmSync(refused.dir, { recursive: true, force: true }); }
});

test('R22 only an allowed model runs, and a model mismatch is a failed call', async () => {
  // Breaks when: auto, a -fast model or haiku is accepted, or a modelMismatch result keeps exit code 0.
  for (const model of ['auto', 'grok-4.7-high-fast', 'haiku', '']) {
    assert.throws(() => realDeps({ opts: { model } }), (e) => e instanceof TypeError && /model/.test(e.message), model);
  }
  const bad = realDeps({ io: { backend: async () => ({ run: { status: 0, timedOut: false, stdout: 's', durationMs: 1 }, parsed: { text: 'x', modelMismatch: true, modelVerified: false, usage: null } }) } });
  try {
    await bad.d.treeFor(finding());
    await bad.d.reserve(finding());
    const res = await bad.d.call('PROMPT', finding());
    assert.notEqual(res.exitCode, 0);
    assert.notEqual(bad.rec.finished[0].patch.exit, 0);
  } finally { rmSync(bad.dir, { recursive: true, force: true }); }
});

test('R23 the whole raw stream is saved, and the audit gets the ledger run id', async () => {
  // Breaks when: the stream is cut or not zipped, finishRun is not written, or the audit runId is the finding key.
  const r = realDeps();
  try {
    await r.d.treeFor(finding());
    await r.d.reserve(finding());
    const res = await r.d.call('PROMPT TEXT', finding());
    assert.equal(res.exitCode, 0);
    assert.equal(res.stream, 'STREAM-LINE-1\nSTREAM-LINE-2\n');
    assert.deepEqual(r.rec.backend[0].opts.promptArgv, ['PROMPT TEXT']);
    assert.equal(r.rec.backend[0].input.model, 'grok-4.7-high');
    assert.equal(r.rec.finished[0].id, 'LEDGER-1');
    assert.equal(r.rec.finished[0].patch.exit, 0);
    const saved = await r.d.saveStream(finding(), res.stream);
    assert.equal(gunzipSync(readFileSync(saved)).toString('utf8'), res.stream);
    await r.d.audit({ streamPath: saved, runId: '101:1', pr: 101, head: SHA, round: 1 });
    assert.equal(r.rec.audits[0].runId, 'LEDGER-1');
    assert.equal(r.rec.audits[0].kind, 'cursor-review');
    assert.equal(r.rec.audits[0].statePath, r.opts.statePath);
    assert.equal(await r.d.saveStream(finding(), ''), null);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('R24 a missing path option is an error, never the live ledger or the home folder', () => {
  // Breaks when: buildRealDeps defaults ledgerPath, statePath or outDir to a file under the home folder.
  for (const name of ['ledgerPath', 'statePath', 'outDir', 'root', 'cfg']) {
    assert.throws(() => realDeps({ opts: { [name]: undefined } }), (e) => e instanceof TypeError && e.message.includes(name), name);
  }
});

test('R25 the audit gets a git function and the comment sha, so glob results in the tree are not void', async () => {
  // Breaks when: audit() leaves out git or head: read-audit has no head list then and voids every glob entry (the live smoke run).
  const r = realDeps({ io: { runGit: () => ({ status: 0, stdout: '' }) } });
  try {
    await r.d.audit({ streamPath: 'x.gz', runId: '101:1', pr: 101, head: SHA, round: 1 });
    assert.equal(typeof r.rec.audits[0].git, 'function');
    assert.equal(r.rec.audits[0].head, SHA);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('R26 the git function reads the repo of root and returns status and text unchanged', async () => {
  // Breaks when: git runs without -C root, or a failed call is turned into status 0.
  const calls = [];
  const runGit = (cmd, args) => { calls.push([cmd, args]); return { status: 128, stdout: 'out', stderr: 'bad' }; };
  const r = realDeps({ io: { runGit } });
  try {
    await r.d.audit({ streamPath: 'x.gz', runId: 'k', pr: 101, head: SHA, round: 1 });
    const res = r.rec.audits[0].git(['ls-tree', '-r', '-z', SHA]);
    assert.deepEqual(calls[0], ['git', ['-C', r.opts.root, 'ls-tree', '-r', '-z', SHA]]);
    assert.equal(res.status, 128);
    assert.equal(res.stdout, 'out');
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

// ---------- re-audit of a saved stream ----------

const streamOf = (answer) => [
  JSON.stringify({ type: 'system', subtype: 'init', model: 'Grok 4.7 256K High' }),
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: answer, usage: {} }),
].join('\n') + '\n';

function reauditDeps(tree, over = {}) {
  const d = deps(tree, over);
  return { ...d, readStream: async () => streamOf(verdictText({ verdict: 'CONFIRMED', policy: false, reason: 'ok' })) };
}

test('R27 a saved stream is audited again through the replay audit step, and a pass counts', async () => {
  // Breaks when: the re-audit skips deps.audit, or counts the verdict without the audit, or reads no answer from the stream.
  const t = tempTree();
  try {
    const d = reauditDeps(t.tree);
    const rec = await reauditSaved({ finding: finding(), streamPath: 's.gz', runId: 'LEDGER-9', cfg: CFG, deps: d, greenSha: 'c'.repeat(40) });
    assert.equal(rec.row.counted, true);
    assert.equal(rec.row.verdict, 'CONFIRMED');
    assert.equal(rec.reaudit, true);
    assert.equal(rec.greenSha, 'c'.repeat(40));
    assert.equal(rec.runId, 'LEDGER-9');
    assert.equal(d.calls.length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R28 a re-audit that voids stays void', async () => {
  // Breaks when: the verdict is counted although the audit patch says void.
  const t = tempTree();
  try {
    const d = reauditDeps(t.tree, { audit: () => ({ patch: { status: 'failed', void: true, reason: 'read-audit: outside-path' } }) });
    const rec = await reauditSaved({ finding: finding(), streamPath: 's.gz', runId: 'LEDGER-9', cfg: CFG, deps: d, greenSha: 'c'.repeat(40) });
    assert.equal(rec.row.counted, false);
    assert.equal(rec.row.reason, 'read-audit: outside-path');
    assert.equal(rec.v, undefined);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R29 a re-audit refuses a non-dev PR and starts no run', async () => {
  // Breaks when: the re-audit skips the dev check that runReplay makes.
  const t = tempTree();
  try {
    const d = reauditDeps(t.tree);
    await assert.rejects(reauditSaved({ finding: finding({ pr: 500 }), streamPath: 's.gz', runId: 'X', cfg: CFG, deps: d, greenSha: 'c'.repeat(40) }), (e) => e.code === 'NOT_DEV');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R30 a re-audit of a stream with no answer is unverified, not a verdict', async () => {
  // Breaks when: an empty or broken stream is counted as uncertain.
  const t = tempTree();
  try {
    const d = { ...reauditDeps(t.tree), readStream: async () => 'not json\n' };
    const rec = await reauditSaved({ finding: finding(), streamPath: 's.gz', runId: 'LEDGER-9', cfg: CFG, deps: d, greenSha: 'c'.repeat(40) });
    assert.equal(rec.row.counted, false);
    assert.equal(rec.row.reason, 'unverified');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

// ---------- the model verdict beside the production parse ----------
// The cursor backend gives all assistant text glued together: narration, then the verdict object. verify.mjs parseVerdict calls that
// "placement" and returns UNCERTAIN. The replay reports that count (what the engine would get) and the model's own verdict.

const narrated = (o) => `I'll read the router and check the claim.The code keeps the old class.${JSON.stringify(o)}`;

const callWith = (text) => async () => ({ text, exitCode: 0, stream: 's\n' });

test('R31 narration before the verdict object is UNCERTAIN in production and CONFIRMED as the model said', async () => {
  // Breaks when: the replay shows only the production parse, so a model that always confirms looks like one that never does.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: callWith(narrated({ verdict: 'CONFIRMED', policy: false, reason: 'ok' })) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.deepEqual(rep.counts, { confirmed: 0, refuted: 0, uncertain: 1, policy: 0 });
    assert.deepEqual(rep.modelCounts, { confirmed: 1, refuted: 0, uncertain: 0, policy: 0 });
    assert.equal(rep.rows[0].verdict, 'UNCERTAIN');
    assert.equal(rep.rows[0].modelVerdict, 'CONFIRMED');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R32 a model refute behind narration is a diagnostic: the production count stays the result', async () => {
  // Breaks when: the model refute changes the production counts or the done-when (seat ruling), or it is not reported at all.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: callWith(narrated({ verdict: 'REFUTED', refutedAt: 'a.js:2', policy: false })) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(rep.counts.refuted, 0);
    assert.equal(rep.modelCounts.refuted, 1);
    assert.equal(rep.reopenVerifier, false);
    assert.deepEqual(rep.modelRefuted.map((r) => r.key), ['101:1']);
    assert.match(rep.notes.join('\n'), /diagnostic/i);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R33 a model refute with a location that is not in the tree is uncertain', async () => {
  // Breaks when: the model-verdict parse skips the location check of verifyFindings.
  const t = tempTree();
  try {
    const d = deps(t.tree, { call: callWith(narrated({ verdict: 'REFUTED', refutedAt: 'nope.js:9', policy: false })) });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.equal(rep.modelCounts.refuted, 0);
    assert.equal(rep.modelCounts.uncertain, 1);
    assert.equal(rep.reopenVerifier, false);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R34 a clean answer gives the same count in both parses', async () => {
  // Breaks when: the tail parse changes a clean answer.
  const t = tempTree();
  try {
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree) });
    assert.deepEqual(rep.counts, rep.modelCounts);
    assert.equal(rep.rows[0].modelVerdict, 'CONFIRMED');
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R35 the last verdict object is the answer, and text with no object is uncertain', async () => {
  // Breaks when: the first object is taken (narration can quote an example object), or a missing object throws.
  const t = tempTree();
  try {
    const quoted = `Example: ${JSON.stringify({ verdict: 'REFUTED', refutedAt: 'a.js:2' })} is the shape.${JSON.stringify({ verdict: 'CONFIRMED', policy: false })}`;
    const a = await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree, { call: callWith(quoted) }) });
    assert.equal(a.rows[0].modelVerdict, 'CONFIRMED');
    const b = await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree, { call: callWith('I could not decide.') }) });
    assert.equal(b.rows[0].modelVerdict, 'UNCERTAIN');
    assert.equal(b.modelCounts.uncertain, 1);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

// ---------- follow-ups (lane re-verifier-replay-followups) ----------

test('R36 a verdict in a fenced block reads the same in the diagnostic column as in production (a)', async () => {
  // Breaks when: lastVerdictObject keeps the closing fence after the object, so the diagnostic parse reads UNCERTAIN for a fenced answer.
  const t = tempTree();
  try {
    const fenced = `I read the router.\n\`\`\`json\n${JSON.stringify({ verdict: 'CONFIRMED', policy: false, reason: 'ok' })}\n\`\`\`\n`;
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree, { call: callWith(fenced) }) });
    assert.equal(rep.rows[0].verdict, 'CONFIRMED');
    assert.equal(rep.rows[0].modelVerdict, 'CONFIRMED');
    assert.deepEqual(rep.counts, rep.modelCounts);
    assert.doesNotMatch(rep.notes.join('\n'), /differ/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R37 a failed call keeps its raw stream and writes its audit line, and it stays no count (b)', async () => {
  // Breaks when: runInTree returns on an unverified call before saveStream and audit, so the stream and its audit line are lost.
  const t = tempTree();
  try {
    const saved = [];
    const audited = [];
    const d = deps(t.tree, {
      call: async () => ({ text: '', exitCode: 1, stream: 'failed-stream\n' }),
      saveStream: async (f, s) => { saved.push(s); return `streams/${f.key}.stream.jsonl.gz`; },
      audit: (o) => { audited.push(o.streamPath); return { patch: {} }; },
    });
    const rep = await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.deepEqual(saved, ['failed-stream\n']);
    assert.deepEqual(audited, ['streams/101:1.stream.jsonl.gz']);
    assert.equal(rep.rows[0].counted, false);
    assert.equal(rep.rows[0].reason, 'unverified');
    assert.equal(rep.runs.unverified, 1);
    assert.equal(rep.counts.uncertain, 0);
    // A call that gives no stream has nothing to keep: no save and no audit.
    saved.length = 0;
    audited.length = 0;
    await runReplay({ findings: [finding()], cfg: CFG, deps: { ...d, call: async () => ({ text: '', exitCode: 1 }) } });
    assert.equal(saved.length + audited.length, 0);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R38 a second run of one finding never overwrites the saved stream of the first (c)', async () => {
  // Breaks when: saveStream writes to the same file name again, so the stream of an earlier counted run is lost.
  const r = realDeps();
  try {
    const first = await r.d.saveStream(finding(), 'FIRST-RUN\n');
    const second = await r.d.saveStream(finding(), 'SECOND-RUN\n');
    assert.notEqual(first, second);
    assert.equal(gunzipSync(readFileSync(first)).toString('utf8'), 'FIRST-RUN\n');
    assert.equal(gunzipSync(readFileSync(second)).toString('utf8'), 'SECOND-RUN\n');
    assert.match(path.basename(second), /\.stream\.jsonl\.gz$/);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('R39 a re-audit counts only a stream that names the allowed model (d)', async () => {
  // Breaks when: reauditSaved reads the answer of a stream from another model, or from a stream that names none, and counts it.
  const t = tempTree();
  try {
    const answer = verdictText({ verdict: 'CONFIRMED', policy: false, reason: 'ok' });
    const named = (model) => [
      ...(model ? [JSON.stringify({ type: 'system', subtype: 'init', model })] : []),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: answer, usage: {} }),
    ].join('\n') + '\n';
    for (const bad of ['Auto', 'Grok 4.7 256K High Fast', 'Composer 2.5', null]) {
      let audits = 0;
      const d = { ...reauditDeps(t.tree), readStream: async () => named(bad), audit: () => { audits += 1; return { patch: {} }; } };
      const rec = await reauditSaved({ finding: finding(), streamPath: 's.gz', runId: 'LEDGER-9', cfg: CFG, deps: d, greenSha: 'c'.repeat(40) });
      assert.equal(rec.row.counted, false, String(bad));
      assert.equal(rec.row.reason, 'model-unverified', String(bad));
      assert.equal(rec.v, undefined);
      assert.equal(audits, 0);
    }
    const ok = { ...reauditDeps(t.tree), readStream: async () => named('Grok 4.7 256K High') };
    assert.equal((await reauditSaved({ finding: finding(), streamPath: 's.gz', runId: 'LEDGER-9', cfg: CFG, deps: ok, greenSha: 'c'.repeat(40) })).row.counted, true);
    await assert.rejects(reauditSaved({ finding: finding(), streamPath: 's.gz', runId: 'X', cfg: CFG, deps: ok, greenSha: 'c'.repeat(40), model: 'auto' }), (e) => e instanceof TypeError && /model/.test(e.message));
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

// main() with --list reads the dataset file that VERIFY_REPLAY_DATASET names. Its dev PR comes from config.json at run time (no id in this file).
const devPr = () => JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8')).holdoutExclude[0];

function listDataset(findings) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vr-list-'));
  const file = path.join(dir, 'dataset.json');
  writeFileSync(file, JSON.stringify({ prs: [], findings }));
  return { dir, env: { ...process.env, VERIFY_REPLAY_DATASET: file } };
}

test('R40 a bad --max is refused, not turned into no limit (e)', async () => {
  // Breaks when: parseArgs lets 0, a negative number, a fraction, a word or a missing value through as "no limit".
  const { dir, env } = listDataset([]);
  try {
    for (const bad of [['--max', '0'], ['--max', '-3'], ['--max', '1.5'], ['--max', 'abc'], ['--max']]) {
      await assert.rejects(main(['--list', ...bad], env), (e) => /--max/.test(e.message), bad.join(' '));
    }
    assert.deepEqual(await main(['--list', '--max', '3'], env), { total: 0, bySource: {} });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('R41 --list counts by source from the dataset and calls no GitHub (f)', async () => {
  // Breaks when: --list resolves findings through gh: with no gh every finding falls to "round", and the counts are wrong or slow.
  const pr = devPr();
  const base = { pr, severity: 'major', verdict: 'real', path: 'a.js', round: 1 };
  const { dir, env } = listDataset([
    { ...base, comment_id: 11, source: 'cr' },
    { ...base, comment_id: 12, source: 'review_body_outside_diff' },
    { ...base, source: 'cr' },
  ]);
  const noGh = mkdtempSync(path.join(os.tmpdir(), 'vr-nogh-'));
  const savedPath = process.env.PATH;
  const savedPathWin = process.env.Path;
  process.env.PATH = noGh;
  process.env.Path = noGh;
  try {
    assert.deepEqual(await main(['--list'], { ...env, PATH: noGh, Path: noGh }), { total: 3, bySource: { inline: 1, outside: 1, round: 1 } });
  } finally {
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    if (savedPathWin === undefined) delete process.env.Path; else process.env.Path = savedPathWin;
    rmSync(dir, { recursive: true, force: true });
    rmSync(noGh, { recursive: true, force: true });
  }
});

// ---------- CLI run 1 of the follow-ups: a failed run must never count ----------

test('R42 a failed call is saved and audited as a failed run, a counted run is not (b2)', async () => {
  // Breaks when: a failed call is saved under a normal name, or its audit omits runOk:false (read-audit then adds a no-result void rule).
  const t = tempTree();
  try {
    const seen = [];
    const d = deps(t.tree, {
      call: async () => ({ text: '', exitCode: 1, stream: 'failed-stream\n' }),
      saveStream: async (f, s, opts) => { seen.push({ saveOpts: opts }); return `streams/${f.key}.stream.jsonl.gz`; },
      audit: (o) => { seen.push({ runOk: o.runOk }); return { patch: {} }; },
    });
    await runReplay({ findings: [finding()], cfg: CFG, deps: d });
    assert.deepEqual(seen[0].saveOpts, { failed: true });
    assert.equal(seen[1].runOk, false);
    seen.length = 0;
    await runReplay({ findings: [finding()], cfg: CFG, deps: deps(t.tree, {
      saveStream: async (f, s, opts) => { seen.push({ saveOpts: opts }); return `streams/${f.key}.stream.jsonl.gz`; },
      audit: (o) => { seen.push({ runOk: o.runOk }); return { patch: {} }; },
    }) });
    assert.notDeepEqual(seen[0].saveOpts, { failed: true });
    assert.notEqual(seen[1].runOk, false);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test('R43 the real deps name a failed stream .failed. and forward runOk to the audit (b2)', async () => {
  // Breaks when: saveStream ignores the failed option, or audit() drops runOk so read-audit never hears that the run failed.
  const r = realDeps();
  try {
    const a = await r.d.saveStream(finding(), 'F1\n', { failed: true });
    const b = await r.d.saveStream(finding(), 'F2\n', { failed: true });
    const ok = await r.d.saveStream(finding(), 'OK\n');
    for (const p of [a, b]) assert.match(path.basename(p), /\.failed(\.\d+)?\.stream\.jsonl\.gz$/);
    assert.notEqual(a, b);
    assert.doesNotMatch(path.basename(ok), /\.failed\./);
    assert.equal(gunzipSync(readFileSync(a)).toString('utf8'), 'F1\n');
    await r.d.audit({ streamPath: a, runId: '101:1', pr: 101, head: SHA, round: 1, runOk: false });
    await r.d.audit({ streamPath: ok, runId: '101:1', pr: 101, head: SHA, round: 1 });
    assert.equal(r.rec.audits[0].runOk, false);
    assert.notEqual(r.rec.audits[1].runOk, false);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('R44 a re-audit refuses the saved stream of a failed run and reads nothing (b2)', async () => {
  // Breaks when: reauditSaved feeds a failed run's answer with exitCode 0 and counts it. The refusal goes by file name: a renamed file passes.
  const t = tempTree();
  try {
    for (const name of ['101_1.failed.stream.jsonl.gz', '101_1.failed.2.stream.jsonl.gz']) {
      let reads = 0;
      let audits = 0;
      const d = { ...reauditDeps(t.tree), readStream: async () => { reads += 1; return ''; }, audit: () => { audits += 1; return { patch: {} }; } };
      const rec = await reauditSaved({ finding: finding(), streamPath: path.join('streams', name), runId: 'X', cfg: CFG, deps: d, greenSha: 'c'.repeat(40) });
      assert.equal(rec.row.counted, false, name);
      assert.equal(rec.row.reason, 'failed-run', name);
      assert.equal(reads + audits, 0, name);
    }
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

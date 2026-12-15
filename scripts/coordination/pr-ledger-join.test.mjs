/**
 * pr-ledger-join.test -- card pr-ledger-join. Plan: .claudedocs/e2e-pr-ledger-join/plan.md.
 *
 *   node --test scripts/coordination/pr-ledger-join.test.mjs
 *
 * No live store, no live transcript: each case builds a git repository with merge commits, the five stores and a transcript folder in a temp
 * folder, then runs the real script on them. One test per failure of the plan (section 5).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATASET_REL, EVAL_CONFIG_REL } from './board-mask.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'pr-ledger-join.mjs');
const REPO = 'acme/widgets';
const LISTED = 7654321;
const S1 = 'aaaaaaaa-1111-2222-3333-444444444444';
const S2 = 'bbbbbbbb-1111-2222-3333-444444444444';
const T0 = Date.parse('2026-11-14T15:00:00.000Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const ms = (min) => T0 + min * 60000;

let tmp;
let n = 0;
before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-ledger-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=', '-c', 'commit.gpgsign=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

/** A repository with one merged branch of two commits for each PR number. */
function repoWith(root, prs) {
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'remote', 'add', 'fork', `https://github.com/${REPO}.git`);
  git(root, 'commit', '-q', '--allow-empty', '-m', 'base');
  return prs.map((pr) => {
    git(root, 'checkout', '-q', '-b', `b${pr}`);
    git(root, 'commit', '-q', '--allow-empty', '-m', 'one');
    const first = git(root, 'rev-parse', 'HEAD');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'two');
    const head = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '-q', 'main');
    git(root, 'merge', '-q', '--no-ff', '-m', 'merge', `b${pr}`);
    return { pr, first, head, merge: git(root, 'rev-parse', 'HEAD') };
  });
}

const ask = (session, id, min, wait) => {
  const questions = [{ question: `Secret question ${id}?`, header: 'Commit', multiSelect: false, options: [{ label: 'Yes (Recommended)', description: 'd' }, { label: 'No', description: 'd' }] }];
  return [
    { type: 'assistant', sessionId: session, timestamp: at(min), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions } }] } },
    { type: 'user', sessionId: session, timestamp: new Date(ms(min) + wait * 1000).toISOString(), toolUseResult: { questions, answers: { [questions[0].question]: 'Yes (Recommended)' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
  ];
};

/** Two lands (PR 11 and 12). PR 11 matches every store. PR 12 has no spend row and no escape. */
function fixture(prNumbers = [11, 12]) {
  const base = path.join(tmp, `case${++n}`);
  const root = path.join(base, 'repo');
  const state = path.join(base, 'state');
  const transcripts = path.join(base, 'transcripts');
  const lands = repoWith(root, prNumbers);
  write(path.join(root, DATASET_REL), JSON.stringify({ prs: [{ pr: LISTED }], findings: [{ pr: LISTED, comment_id: 1234567890 }] }));
  write(path.join(root, EVAL_CONFIG_REL), '{}');
  const [a, b] = lands;
  write(path.join(state, 'land-outcomes.jsonl'), jl([
    { schema: 1, ts: at(10), pr: 99, repo: 'other/repo', headSha: a.head, mergeSha: a.merge, method: 'merge', mergeCall: 'ok', reviewers: ['none'], crRounds: 0, ignoreReview: false },
    ...lands.map((l, i) => ({ schema: 1, ts: at(100 * (i + 1)), pr: l.pr, repo: REPO, headSha: l.head, mergeSha: l.merge, method: 'merge', mergeCall: 'ok', reviewers: ['coderabbit'], crRounds: 1, ignoreReview: false, openMajors: null })),
  ]));
  write(path.join(state, 'run-locks', 'runs.jsonl'), jl([
    // PR 11: the run is at the FIRST branch commit, not the landed head.
    { ts: ms(20), event: 'start', pid: 1, head: a.first.slice(0, 8) },
    { ts: ms(25), event: 'end', pid: 1, head: a.first.slice(0, 8), result: 'FAIL', minutes: 5 },
    { ts: ms(30), event: 'wait', pid: 2, head: a.head.slice(0, 8), keys: ['load'] },
    { ts: ms(40), event: 'start', pid: 3, head: a.head.slice(0, 8) },
    { ts: ms(47), event: 'end', pid: 3, head: a.head.slice(0, 8), result: 'PASS', minutes: 7 },
    { ts: ms(50), event: 'end', pid: 4, head: a.head.slice(0, 8), result: 'PASS', minutes: 99, kind: 'hook-build' },
    { ts: ms(120), event: 'start', pid: 5, head: b.head.slice(0, 8) },
    { ts: ms(123), event: 'end', pid: 5, head: b.head.slice(0, 8), result: 'PASS', minutes: 3 },
  ]));
  write(path.join(state, 'ccv3-mods', 'decision-log.jsonl'), jl([
    { v: 1, kind: 'tap', head: 'abcdef12', at: at(60), step: 'open-pr', pr: a.pr, repo: REPO, session: 'aaaaaaaa Builder one', label: 'secret label' },
    { v: 1, kind: 'tap', head: 'abcdef12', at: at(90), step: 'land', pr: a.pr, repo: REPO, session: 'aaaaaaaa Builder one', label: 'secret label' },
    { v: 1, kind: 'tap', head: 'abcdef12', at: at(190), step: 'land', pr: b.pr, repo: REPO, session: 'aaaaaaaa Builder one', label: 'secret label' },
    { v: 1, kind: 'tap', head: 'abcdef12', at: at(191), step: 'land', pr: a.pr, repo: 'other/repo', session: 'bbbbbbbb Other', label: 'x' },
  ]));
  write(path.join(state, 'lane-dash', 'pr-spend.json'), JSON.stringify({ schema: 1, exportedAt: at(150), rows: [
    { repo: REPO, pr: a.pr, coderabbit: { usd: 0.5, rounds: 1, files: 2 }, engine: { runs: 1, timedOut: 0, tokens: { in: 1, out: 2 } } },
  ] }));
  write(path.join(state, 'review-engine', 'escapes.jsonl'), jl([
    { pr: 500, blamedPr: a.pr, blamedMergeSha: a.merge, fixSha: 'f1', primary: true },
    { pr: 500, blamedPr: a.pr, blamedMergeSha: a.merge, fixSha: 'f1', primary: false },
    { pr: 501, blamedPr: a.pr, blamedMergeSha: a.merge, fixSha: 'f2', primary: false },
  ]));
  write(path.join(transcripts, `${S1}.jsonl`), jl([
    ...ask(S1, 'before-window', 5, 10), // before the first pre-pr start of PR 11
    ...ask(S1, 'in-11', 60, 30),
    ...ask(S1, 'in-11-and-12', 99, 60), // before the land of 11 (100); not in the window of 12 (from 120)
    ...ask(S1, 'in-12', 150, 20),
  ]));
  write(path.join(transcripts, `${S2}.jsonl`), jl(ask(S2, 'other-session', 70, 10)));
  const out = path.join(base, 'out', 'baseline.json');
  return { base, root, state, transcripts, out, lands };
}

function run(f, extra = []) {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', f.root, '--state-dir', f.state, '--transcripts', f.transcripts, '--out', f.out, ...extra], { encoding: 'utf8', cwd: f.base });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
function join(f, extra = []) {
  const r = run(f, extra);
  assert.equal(r.code, 0, `exit ${r.code}: ${r.err}`);
  const doc = JSON.parse(fs.readFileSync(f.out, 'utf8'));
  return { doc, byPr: Object.fromEntries(doc.rows.map((x) => [x.pr, x])), stdout: r.out };
}
const tree = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => { const p = path.join(e.parentPath, e.name); return `${path.relative(dir, p)}:${fs.readFileSync(p, 'base64')}`; }).sort();

describe('the join', () => {
  it('1: two lands of the repo of the fork remote join every store with exact counts', () => {
    const { doc, byPr, stdout } = join(fixture());
    assert.deepEqual(doc.rows.map((r) => r.pr), [11, 12]);
    assert.deepEqual(byPr[11].runs, { starts: 2, results: { FAIL: 1, PASS: 1 }, waits: 1, minutes: 12, firstStartAt: at(20) });
    assert.deepEqual(byPr[11].decisions, { total: 2, steps: { land: 1, 'open-pr': 1 } });
    assert.deepEqual(byPr[11].spend, { coderabbit: { usd: 0.5, rounds: 1, files: 2 }, engine: { runs: 1, timedOut: 0 } });
    assert.deepEqual(byPr[11].escapes, { all: 2, primary: 1 });
    assert.equal(byPr[11].landedAt, at(100));
    assert.ok(byPr[11].ageHours > 0);
    assert.deepEqual(doc.sources.runs, { read: 8, matched: 2 });
    assert.deepEqual(doc.sources.spend, { read: 1, matched: 1 });
    assert.deepEqual(doc.sources.escapes, { read: 3, matched: 1 });
    for (const name of ['lands', 'runs', 'decisions', 'asks', 'spend', 'escapes']) assert.match(stdout, new RegExp(`${name}: read \\d+, matched \\d+`));
  });

  it('2: --lands takes the newest N lands', () => {
    const { doc } = join(fixture(), ['--lands', '1']);
    assert.deepEqual(doc.rows.map((r) => r.pr), [12]);
  });

  it('3: a land with no spend row gives null with a reason, never zero', () => {
    const { byPr } = join(fixture());
    assert.equal(byPr[12].spend, null);
    assert.equal(byPr[12].spendMissing, 'landed-after-export'); // landed at 200, export at 150
    assert.deepEqual(byPr[12].escapes, { all: 0, primary: 0 });
  });

  it('4: an ask outside the window or from another session does not join', () => {
    const { byPr, doc } = join(fixture());
    assert.deepEqual(byPr[11].asks, { count: 2, taps: 2, typed: 0, waitSecTotal: 90, waitSecMax: 60, shared: 0 });
    assert.deepEqual(byPr[12].asks, { count: 1, taps: 1, typed: 0, waitSecTotal: 20, waitSecMax: 20, shared: 0 });
    assert.equal(doc.sources.asks.matched, 2);
  });

  it('5: an ask that falls in the windows of two lands counts in both and is marked shared', () => {
    const f = fixture();
    const runs = path.join(f.state, 'run-locks', 'runs.jsonl');
    fs.appendFileSync(runs, jl([{ ts: ms(55), event: 'start', pid: 9, head: f.lands[1].head.slice(0, 8) }]));
    const { byPr } = join(f);
    assert.equal(byPr[11].asks.shared, 2);
    assert.equal(byPr[12].asks.shared, 2);
  });
});

describe('refusals', () => {
  it('6: a missing store gives exit 2 and no output file', () => {
    for (const rel of [['land-outcomes.jsonl'], ['run-locks', 'runs.jsonl'], ['ccv3-mods', 'decision-log.jsonl'], ['lane-dash', 'pr-spend.json'], ['review-engine', 'escapes.jsonl']]) {
      const f = fixture();
      fs.rmSync(path.join(f.state, ...rel));
      const r = run(f);
      assert.equal(r.code, 2, `${rel.join('/')}: exit ${r.code} ${r.err}`);
      assert.ok(!fs.existsSync(f.out), rel.join('/'));
    }
  });

  it('7: a store that joins to no land gives exit 2 (an empty pass is not green)', () => {
    const f = fixture();
    write(path.join(f.state, 'run-locks', 'runs.jsonl'), jl([{ ts: ms(1), event: 'start', pid: 1, head: '00000000' }]));
    const r = run(f);
    assert.equal(r.code, 2, r.err);
    assert.ok(!fs.existsSync(f.out));
  });

  it('8: a land with a listed number is dropped and counted; the id reaches neither the file nor the console', () => {
    const f = fixture([11, 12, LISTED]);
    const { doc, stdout } = join(f);
    assert.deepEqual(doc.rows.map((r) => r.pr), [11, 12]);
    assert.equal(doc.excluded, 1);
    assert.ok(!fs.readFileSync(f.out, 'utf8').includes(String(LISTED)));
    assert.ok(!stdout.includes(String(LISTED)));
  });

  it('9: a field outside the fixed form becomes "other", so a listed id in it never leaves', () => {
    const f = fixture();
    const file = path.join(f.state, 'land-outcomes.jsonl');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('"reviewers":["coderabbit"]', `"reviewers":["#${LISTED}"]`));
    const { byPr } = join(f);
    assert.deepEqual(byPr[11].land.reviewers, ['other']);
    assert.ok(!fs.readFileSync(f.out, 'utf8').includes(String(LISTED)));
  });

  it('9b: a listed id that does reach a string field refuses the whole output with exit 3', () => {
    // Breaks if the final check over the string fields is removed. The repository name is a string field with no fixed form.
    const f = fixture();
    const repo = `acme/${LISTED}`;
    for (const rel of [['land-outcomes.jsonl'], ['ccv3-mods', 'decision-log.jsonl'], ['lane-dash', 'pr-spend.json']]) {
      const file = path.join(f.state, ...rel);
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll(REPO, repo));
    }
    const r = run(f, ['--repo', repo]);
    assert.equal(r.code, 3, `exit ${r.code}: ${r.err}`);
    assert.ok(!fs.existsSync(f.out));
    assert.ok(!r.err.includes(String(LISTED)) && !r.out.includes(String(LISTED)));
  });

  it('10: no list in the root gives exit 3', () => {
    const f = fixture();
    fs.rmSync(path.join(f.root, DATASET_REL));
    const r = run(f);
    assert.equal(r.code, 3, r.err);
    assert.ok(!fs.existsSync(f.out));
  });

  it('11: no free text, no session id and no sha in the output', () => {
    const f = fixture();
    join(f);
    const text = fs.readFileSync(f.out, 'utf8');
    for (const bad of ['secret label', 'Secret question', 'aaaaaaaa', 'Builder one', f.lands[0].head.slice(0, 8), f.lands[0].merge.slice(0, 8)]) assert.ok(!text.includes(bad), `output holds "${bad}"`);
  });

  it('12: the sources are byte-equal after a run, and --out inside a source folder is refused', () => {
    const f = fixture();
    const before1 = [tree(f.state), tree(f.transcripts)];
    join(f);
    assert.deepEqual([tree(f.state), tree(f.transcripts)], before1);
    const r = run(f, ['--out', path.join(f.state, 'lane-dash', 'pr-spend.json')]);
    assert.equal(r.code, 1, r.err);
    assert.deepEqual([tree(f.state), tree(f.transcripts)], before1);
  });
});

describe('the findings of the CLI review', () => {
  it('13: decisions that moved into a dated archive still count and still tie the asks', () => {
    const f = fixture();
    const live = path.join(f.state, 'ccv3-mods', 'decision-log.jsonl');
    const rows = fs.readFileSync(live, 'utf8').split('\n').filter(Boolean);
    fs.writeFileSync(path.join(f.state, 'ccv3-mods', 'decision-log.20261114T160000Z.jsonl'), rows.slice(0, 2).join('\n') + '\n');
    fs.writeFileSync(live, rows.slice(2).join('\n') + '\n');
    const { byPr, doc } = join(f);
    assert.deepEqual(byPr[11].decisions, { total: 2, steps: { land: 1, 'open-pr': 1 } });
    assert.equal(byPr[11].asks.count, 2);
    assert.equal(doc.sources.decisions.read, 4);
  });

  it('13b: a decision log file that is there and cannot be read gives exit 2', () => {
    const f = fixture();
    fs.mkdirSync(path.join(f.state, 'ccv3-mods', 'decision-log.20261114T160000Z.jsonl'));
    const r = run(f);
    assert.equal(r.code, 2, r.err);
    assert.ok(!fs.existsSync(f.out));
  });

  it('14: an escape row with no primary field counts as primary, as every other reader counts it', () => {
    const f = fixture();
    fs.appendFileSync(path.join(f.state, 'review-engine', 'escapes.jsonl'), jl([{ pr: 502, blamedPr: 11, blamedMergeSha: f.lands[0].merge, fixSha: 'f3' }]));
    assert.deepEqual(join(f).byPr[11].escapes, { all: 3, primary: 2 });
  });

  it('15: only ok and failed-but-merged rows are lands; a merged-elsewhere row neither shows nor pushes a land out', () => {
    const f = fixture([11, 12, 13]);
    const file2 = path.join(f.state, 'land-outcomes.jsonl');
    const rows = fs.readFileSync(file2, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const of = (pr) => rows.find((r) => r.pr === pr && r.repo === REPO);
    of(12).mergeCall = 'failed-but-merged';
    Object.assign(of(13), { mergeCall: 'merged-elsewhere', mergeSha: null });
    fs.writeFileSync(file2, jl(rows));
    assert.deepEqual(join(f, ['--lands', '2']).doc.rows.map((r) => r.pr), [11, 12]);
  });
});

describe('the unreadable transcript count', () => {
  it('16: a transcript that cannot be read is counted in the baseline and in the printed summary, and the run still succeeds', () => {
    const f = fixture();
    fs.mkdirSync(path.join(f.transcripts, 'folder-named.jsonl')); // readFileSync throws on it, as on a file too big for one string
    const { doc, byPr, stdout } = join(f);
    assert.equal(doc.sources.asks.unreadable, 1);
    assert.match(stdout, /asks: read \d+, matched \d+ of \d+ lands; unreadable transcripts: 1/);
    assert.equal(byPr[11].asks.count, 2); // the readable transcripts still join
    assert.ok(!JSON.stringify(doc).includes('folder-named') && !stdout.includes('folder-named'), 'no file name reaches the output');
  });

  it('16b: with every transcript readable the count is 0, and the other sources have no such field', () => {
    const { doc, stdout } = join(fixture());
    assert.equal(doc.sources.asks.unreadable, 0);
    assert.match(stdout, /unreadable transcripts: 0/);
    assert.equal('unreadable' in doc.sources.runs, false);
  });
});

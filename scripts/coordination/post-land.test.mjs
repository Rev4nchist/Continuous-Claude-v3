// Tests for post-land.mjs (card coord-seat-land-tail, part 2: the six-check recheck after a land).
// Every row uses a temp git repo with a fork/main ref, a temp sync cursor, a temp live folder, a temp seat facts store, a stubbed gh and stubbed child runner.
// Run: node --test scripts/coordination/post-land.test.mjs
import { after, afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { driftProblems, mapToLive, postLand } from './post-land.mjs';
import { readRows, writeRow } from './seat-facts.mjs';
import { GIT } from './test-git.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNC_SCRIPT = path.join(HERE, '..', 'sync-to-active.sh');
const REAL_ROOT = path.join(HERE, '..', '..');
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const PR_HEAD = 'c'.repeat(40);
const LANE = 'coord-test-lane';
const SKILL = '.claude/skills/demo/SKILL.md';
const TOOL = '.claude/scripts/tool.mjs';
const DEFAULT_FILES = [{ filename: SKILL, status: 'modified' }, { filename: TOOL, status: 'modified' }, { filename: 'docs/not-synced.md', status: 'added' }];
const bodyOf = (rel) => `${rel} line one\n${rel} line two\n`;
const dirs = [];
afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true }); });

const GIT_FLAGS = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
const git = (cwd, ...args) => { const r = spawnSync(GIT, [...GIT_FLAGS, ...args], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

// Card coord-tests-slowdown: a git call costs 57 to 85 ms on this machine, and 70 fixtures made 7 to 10 calls each (init, add, commit, rev-parse, update-ref).
// The history depends only on the file list and the real folders, so it is built once per such pair and copied for each test.
const TEMPLATE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'post-land-tpl-'));
after(() => fs.rmSync(TEMPLATE_ROOT, { recursive: true, force: true }));
const templates = new Map();
function baseRepo(files, realDirs) {
  const key = JSON.stringify([files, realDirs]);
  const known = templates.get(key);
  if (known) return known;
  const repo = path.join(TEMPLATE_ROOT, `r${templates.size}`);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main', '--template=');  // no sample hooks: each copied file costs a call to the file system
  const write = (rel, body) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  write('README.md', 'base\n');
  for (const f of files) if (f.status === 'modified') write(f.filename, 'old\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
  const baseSha = git(repo, 'rev-parse', 'HEAD');
  for (const f of files) if (f.status !== 'removed') write(f.filename, bodyOf(f.filename));
  write('docs/merge-marker.md', 'keeps the merge commit non-empty when every PR file is a removal\n');
  for (const rel of realDirs) fs.cpSync(path.join(REAL_ROOT, rel), path.join(repo, rel), { recursive: true });
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'the merge of the PR');
  const mergeSha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/remotes/fork/main', mergeSha);
  const made = { repo, baseSha, mergeSha };
  templates.set(key, made);
  return made;
}

/** A fixture: temp repo (a base commit, then the merge commit of the PR), fork/main at the merge, cursor at the merge, live folder equal to the merge. */
function fixture(world = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-land-'));
  dirs.push(dir);
  const repo = path.join(dir, 'repo');
  const files = world.files ?? DEFAULT_FILES;
  const { repo: templateRepo, baseSha, mergeSha } = baseRepo(files, world.realDirs ?? []);
  fs.cpSync(templateRepo, repo, { recursive: true });
  const write = (rel, body) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  if (world.forkMain) git(repo, 'update-ref', 'refs/remotes/fork/main', world.forkMain);
  const live = path.join(dir, 'live');
  fs.mkdirSync(live);
  for (const f of files) {
    const dest = f.status === 'removed' ? null : mapToLive(f.filename, live);
    if (!dest) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bodyOf(f.filename));
  }
  const cursor = path.join(dir, 'sync-cursor');
  fs.writeFileSync(cursor, `${world.cursor ?? mergeSha}\n`);
  const env = { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: path.join(dir, 'rows'), POST_LAND_ALLOW_ENV: '1', POST_LAND_CURSOR: cursor, POST_LAND_LIVE: live, POST_LAND_FLAGS: path.join(dir, 'seat-flags.json'), POST_LAND_LOG: path.join(dir, 're-program.md') };
  const w = {
    pull: { state: 'closed', merged: true, merge_commit_sha: mergeSha, merged_at: '2026-11-28T21:43:00Z', head: { sha: PR_HEAD } },
    runs: [{ name: 'ccv3-checks', status: 'completed', conclusion: 'success' }],
    status: { state: 'success', total_count: 3 },
    payload: 0,
    ...world,
    files: [...files, ...(world.listOnly ?? [])],
  };
  const calls = { gh: [], run: [], sleeps: 0, texts: [] };
  let runsReads = 0;
  let workflowReads = 0;
  const gh = (endpoint) => {
    calls.gh.push(endpoint);
    if (/\/pulls\/\d+$/.test(endpoint)) return w.pull;
    const f = /\/pulls\/\d+\/files\?per_page=(\d+)&page=(\d+)$/.exec(endpoint);
    if (f) return w.files.slice((Number(f[2]) - 1) * Number(f[1]), Number(f[2]) * Number(f[1]));
    // bySha: a map sha -> facts of a commit other than the merge commit (the later commits of the cancelled-run rows).
    const m = /\/commits\/([0-9a-f]{40})\/check-runs\?per_page=(\d+)&page=(\d+)$/.exec(endpoint);
    if (m) {
      runsReads += 1;
      const other = w.bySha?.[m[1]]?.runs;
      const list = other ?? (typeof w.runs === 'function' ? w.runs(runsReads) : w.runs);
      return { total_count: other ? other.length : (w.runsTotal ?? list.length), check_runs: list.slice((Number(m[3]) - 1) * Number(m[2]), Number(m[3]) * Number(m[2])) };
    }
    const wf = /\/actions\/runs\?head_sha=([0-9a-f]{40})&per_page=\d+$/.exec(endpoint);
    if (wf) {
      workflowReads += 1;
      const other = w.bySha?.[wf[1]]?.workflows;
      const list = other ?? (typeof w.workflows === 'function' ? w.workflows(workflowReads) : (w.workflows ?? [{ name: 'ccv3-checks', status: 'completed', conclusion: 'success' }]));
      return { total_count: list.length, workflow_runs: list };
    }
    const st = /\/commits\/([0-9a-f]{40})\/status$/.exec(endpoint);
    if (st) return w.bySha?.[st[1]]?.status ?? w.status;
    throw new Error(`unexpected gh call ${endpoint}`);
  };
  const run = (file, args) => {
    calls.run.push({ file: path.basename(file), args });
    if (/hook-payload/.test(file)) return { status: w.payload, stdout: w.payload === 0 ? 'hook-payload: ok' : 'hook-payload: no fixture', stderr: '' };
    if (/send-word/.test(file)) {
      const body = fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8');
      calls.texts.push(body);
      calls.sendArgs = args;
      return { status: 0, stdout: `=== SEND-WORD TEXT (copy this into SendMessage, nothing else) ===\n${body}\n`, stderr: '' };
    }
    throw new Error(`unexpected child ${file}`);
  };
  const gitStub = (args, { okStatus = [0] } = {}) => {
    if (args[0] === 'fetch') { calls.fetch = (calls.fetch ?? 0) + 1; return { status: 0, stdout: '' }; }
    const r = spawnSync(GIT, [...GIT_FLAGS, ...args], { cwd: repo, encoding: 'utf8' });
    if (!okStatus.includes(r.status)) throw new Error(`git ${args[0]} failed: ${String(r.stderr).split('\n')[0]}`);
    return { status: r.status, stdout: r.stdout };
  };
  const sleep = (ms) => { calls.sleeps += 1; calls.lastSleep = ms; };
  const deps = { gh, run, env, git: gitStub, sleep, now: () => new Date('2026-11-28T21:45:00Z') };
  return { dir, repo, live, env, w, calls, deps, mergeSha, baseSha, write };
}

const OPTS = { pr: 810, lane: LANE, repo: REPO };
const text = (r) => r.lines.join('\n');
const livePath = (f, rel) => path.join(f.live, rel.replace(/^\.claude\//, ''));

describe('the six checks', () => {
  test('P1 (a) PASS when every fact holds, one land-recheck row is written for the PR head', () => {
    const f = fixture();
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(r.lines[0], /^PASS recheck PR 810/);
    const rows = readRows({ kind: 'land-recheck', lane: LANE }, { env: f.env });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].row.result, 'PASS');
    assert.equal(rows[0].row.head, PR_HEAD, 'the row head is the PR head: land-word matches its land-go row by it');
    assert.equal(rows[0].row.facts.mergeSha, f.mergeSha);
    assert.equal(f.calls.fetch, 1, 'one fetch of fork');
  });

  test('P2 check 1: a PR that is not merged is a FAIL', () => {
    const f = fixture({ pull: { state: 'open', merged: false, merge_commit_sha: null, head: { sha: PR_HEAD } } });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 1 \(merged\): PR 810 is not merged/);
  });

  test('P2c (critic) a recheck of a PR that is not merged writes no row: a FAIL row would release the land block of an open PR', () => {
    const f = fixture({ pull: { state: 'open', merged: false, merge_commit_sha: null, head: { sha: PR_HEAD } } });
    postLand(OPTS, f.deps);
    assert.equal(readRows({ kind: 'land-recheck' }, { env: f.env }).length, 0);
  });

  test('P2b an open PR that GitHub already gives a test-merge sha is not merged: merged false is a FAIL whatever the sha says', () => {
    const f = fixture({ pull: { state: 'open', merged: false, merge_commit_sha: 'd'.repeat(40), head: { sha: PR_HEAD } } });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 1 \(merged\): PR 810 is not merged/);
  });

  test('P3 check 2: a merge sha that is not an ancestor of fork/main is a FAIL', () => {
    const f = fixture({ forkMain: 'HEAD~1' });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 2 \(fork\/main\): .* is not an ancestor of fork\/main/);
  });

  test('P4 (g) check 3: a cursor behind the merge is a FAIL; a cursor ahead of it passes', () => {
    const behind = fixture({ cursor: 'BASE' });
    fs.writeFileSync(behind.env.POST_LAND_CURSOR, `${behind.baseSha}\n`);
    const a = postLand(OPTS, behind.deps);
    assert.equal(a.exitCode, 1);
    assert.match(text(a), /check 3 \(sync cursor\): .* is behind the merge/);
    const ahead = fixture();
    ahead.write('docs/later.md', 'a later commit\n');
    git(ahead.repo, 'add', '-A'); git(ahead.repo, 'commit', '-q', '-m', 'later');
    const later = git(ahead.repo, 'rev-parse', 'HEAD');
    git(ahead.repo, 'update-ref', 'refs/remotes/fork/main', later);
    fs.writeFileSync(ahead.env.POST_LAND_CURSOR, `${later}\n`);
    assert.equal(postLand(OPTS, ahead.deps).exitCode, 0);
  });

  test('P4b a missing or unreadable cursor file is a FAIL, never a PASS', () => {
    const f = fixture();
    fs.rmSync(f.env.POST_LAND_CURSOR);
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 3 \(sync cursor\): .*cannot be read/);
  });
});

describe('check 4, the synced files', () => {
  test('P5 (d) an LF blob and a CRLF live copy is a PASS', () => {
    const f = fixture();
    fs.writeFileSync(livePath(f, SKILL), bodyOf(SKILL).replace(/\n/g, '\r\n'));
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('P6 (e) a real content change in a live file is a FAIL that names the file', () => {
    const f = fixture();
    fs.writeFileSync(livePath(f, TOOL), 'someone edited the live copy\n');
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 4 \(synced files\): .*\.claude\/scripts\/tool\.mjs differs from the live copy/);
  });

  test('P6b a CRLF live copy with a real change is still a FAIL (the CR strip is for the compare only)', () => {
    const f = fixture();
    fs.writeFileSync(livePath(f, SKILL), `${SKILL} line one\r\nCHANGED\r\n`);
    assert.equal(postLand(OPTS, f.deps).exitCode, 1);
  });

  test('P7 a live file that is missing is a FAIL ("not synced") and names the file', () => {
    const f = fixture();
    fs.rmSync(livePath(f, SKILL));
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /\.claude\/skills\/demo\/SKILL\.md is not in the live folder/);
  });

  test('P7b a PR file that the cursor commit does not hold is a FAIL ("not in the cursor commit"): the cursor is not at or past the merge for that file', () => {
    const f = fixture({ listOnly: [{ filename: '.claude/skills/ghost/SKILL.md', status: 'added' }] });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /\.claude\/skills\/ghost\/SKILL\.md is not in the cursor commit/);
  });

  test('P8 (f) a local edit in the primary work tree does not change the result (the blob at the cursor commit is compared)', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.repo, SKILL), 'a local edit nobody committed\n');
    assert.equal(postLand(OPTS, f.deps).exitCode, 0);
  });

  test('P9 a path outside the sync map is counted as not synced, never a FAIL', () => {
    const f = fixture();
    const r = postLand(OPTS, f.deps);
    assert.match(text(r), /check 4 \(synced files\): 2 checked, 1 not in the sync map/);
  });

  test('P9b a removed file is not compared', () => {
    const f = fixture({ files: [{ filename: '.claude/skills/gone/SKILL.md', status: 'removed' }] });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('P9d (critic) a files list shorter than changed_files fails check 4 closed: unread files are unchecked files', () => {
    const f = fixture();
    f.w.pull.changed_files = f.w.files.length + 2;
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /FAIL check 4 \(synced files\): file list is incomplete \(read 3 of 5\)/);
  });

  test('P9c the files list is paged: 101 files are all read', () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ filename: `docs/x${i}.md`, status: 'added' }));
    const f = fixture({ files: many });
    postLand(OPTS, f.deps);
    assert.ok(f.calls.gh.some((e) => /files\?per_page=100&page=2$/.test(e)), 'page two of the files was read');
  });
});

describe('check 5, main CI', () => {
  test('P10 (b) --wait waits for a running check, then passes', () => {
    const f = fixture({ runs: (n) => [{ name: 'ccv3-checks', status: n < 3 ? 'in_progress' : 'completed', conclusion: n < 3 ? null : 'success' }] });
    const r = postLand({ ...OPTS, wait: 120 }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.ok(f.calls.sleeps >= 1, 'it slept at least once');
    assert.equal(f.calls.lastSleep, 20000, 'it polls every 20 seconds');
  });

  test('P10b without --wait a running check is a FAIL ("still in_progress")', () => {
    const f = fixture({ runs: [{ name: 'ccv3-checks', status: 'in_progress', conclusion: null }] });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 5 \(main CI\): check-run ccv3-checks is still in_progress/);
    assert.equal(f.calls.sleeps, 0);
  });

  test('P10c --wait gives up at its limit with a FAIL', () => {
    const f = fixture({ runs: [{ name: 'ccv3-checks', status: 'queued', conclusion: null }] });
    const r = postLand({ ...OPTS, wait: 60 }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /still queued after 60 s/);
    assert.equal(f.calls.sleeps, 3);
  });

  test('P11 (c) a completed failure is a FAIL at once, even with --wait (no sleep)', () => {
    const f = fixture({ runs: [{ name: 'ccv3-checks', status: 'completed', conclusion: 'failure' }] });
    const r = postLand({ ...OPTS, wait: 120 }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check-run ccv3-checks concluded failure/);
    assert.equal(f.calls.sleeps, 0);
  });

  test('P12 a check-run list shorter than total_count is a FAIL (the same fail-closed rule as the land-word precheck)', () => {
    const f = fixture({ runs: [{ name: 'a', status: 'completed', conclusion: 'success' }], runsTotal: 2 });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check-run list is incomplete \(read 1 of 2\)/);
  });

  test('P12b a failed combined commit status is a FAIL; a status with no statuses does not block', () => {
    const bad = fixture({ status: { state: 'failure', total_count: 2 } });
    assert.match(text(postLand(OPTS, bad.deps)), /commit status is failure/);
    const none = fixture({ status: { state: 'pending', total_count: 0 } });
    assert.equal(postLand(OPTS, none.deps).exitCode, 0);
  });

  test('P12c (major a) a merge commit with zero check-runs and no commit statuses is a FAIL: missing CI fails closed', () => {
    const f = fixture({ runs: [], status: { state: 'pending', total_count: 0 } });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /FAIL check 5 \(main CI\): no CI recorded for the merge commit \(0 check-runs, 0 commit statuses\)/);
  });

  test('P12f (critic, seat ruling) a required workflow with no run on the merge commit is not finished: a plain run FAILs even when another app posted a passing check-run', () => {
    const f = fixture({ workflows: [], runs: [{ name: 'some-other-app', status: 'completed', conclusion: 'success' }] });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /FAIL check 5 \(main CI\): required workflow ccv3-checks has no run on the merge commit yet/);
    assert.equal(f.calls.sleeps, 0);
  });

  test('P12g --wait polls until the required workflow run appears and completes, then passes', () => {
    const f = fixture({ workflows: (n) => (n < 2 ? [] : [{ name: 'ccv3-checks', status: n < 3 ? 'in_progress' : 'completed', conclusion: n < 3 ? null : 'success' }]) });
    const r = postLand({ ...OPTS, wait: 120 }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.ok(f.calls.sleeps >= 2, 'it slept while the run was missing and while it ran');
  });

  test('P12h a required workflow run that concluded failure is a FAIL at once, even if every check-run is green', () => {
    const f = fixture({ workflows: [{ name: 'ccv3-checks', status: 'completed', conclusion: 'failure' }] });
    const r = postLand({ ...OPTS, wait: 120 }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /workflow ccv3-checks concluded failure/);
    assert.equal(f.calls.sleeps, 0);
  });

  test('P12d zero check-runs but one commit status is not "no CI": the status decides', () => {
    const f = fixture({ runs: [], status: { state: 'success', total_count: 1 } });
    assert.equal(postLand(OPTS, f.deps).exitCode, 0);
  });

  test('P12e --wait polls while no CI is recorded yet, then passes when the check-runs appear', () => {
    const f = fixture({ runs: (n) => (n < 3 ? [] : [{ name: 'ccv3-checks', status: 'completed', conclusion: 'success' }]), status: { state: 'pending', total_count: 0 } });
    const r = postLand({ ...OPTS, wait: 120 }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.ok(f.calls.sleeps >= 1);
  });
});

describe('check 6, the guard payload', () => {
  const guardFiles = [{ filename: '.claude/hooks/src/decision-gate.ts', status: 'modified' }, { filename: '.claude/hooks/dist/decision-gate.mjs', status: 'modified' }];

  test('P13 (h) a guard whose fixture fails is a FAIL and the FAIL line names the guard', () => {
    const f = fixture({ files: guardFiles, payload: 1 });
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check 6 \(guard payload\): decision-gate/);
    const call = f.calls.run.find((c) => c.file === 'hook-payload.mjs');
    assert.ok(call, 'hook-payload.mjs ran as a child');
    assert.equal(call.args[call.args.indexOf('--paths') + 1], '.claude/hooks/src/decision-gate.ts,.claude/hooks/dist/decision-gate.mjs');
  });

  test('P13b a guard whose fixture passes is a PASS', () => {
    const f = fixture({ files: guardFiles, payload: 0 });
    const r = postLand(OPTS, f.deps);
    assert.match(text(r), /PASS check 6 \(guard payload\): PASS decision-gate/);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('P13d (major b) hook-payload runs against a clean temp checkout of the merge commit, not the primary tree, and the temp folder is removed', () => {
    const f = fixture({ files: guardFiles, payload: 0 });
    const guardRel = '.claude/hooks/dist/decision-gate.mjs';
    let seen = null;
    const run = (file, args) => {
      if (/hook-payload/.test(file)) {
        const root = args[args.indexOf('--root') + 1];
        seen = { root, body: fs.readFileSync(path.join(root, guardRel), 'utf8') };
      }
      return f.deps.run(file, args);
    };
    const r = postLand(OPTS, { ...f.deps, run });
    assert.equal(r.exitCode, 0, text(r));
    assert.ok(seen, 'hook-payload ran');
    assert.notEqual(path.resolve(seen.root), path.resolve(REAL_ROOT), 'not the repo this script runs from');
    assert.equal(seen.body, bodyOf(guardRel), 'the guard file is the one of the merge commit');
    assert.equal(fs.existsSync(seen.root), false, 'the temp checkout is removed');
  });

  test('P13f the temp copy is taken at the merge sha, not at the tip of the repo: a later commit that edits the guard does not reach it', () => {
    const f = fixture({ files: guardFiles, payload: 0 });
    const guardRel = '.claude/hooks/dist/decision-gate.mjs';
    f.write(guardRel, 'A LATER COMMIT AFTER THE MERGE\n');
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', 'later');
    let body = null;
    const run = (file, args) => {
      if (/hook-payload/.test(file)) body = fs.readFileSync(path.join(args[args.indexOf('--root') + 1], guardRel), 'utf8');
      return f.deps.run(file, args);
    };
    assert.equal(postLand(OPTS, { ...f.deps, run }).exitCode, 0);
    assert.equal(body, bodyOf(guardRel));
  });

  test('P13g (critic major) the REAL hook-payload passes on the temp copy: the copy holds what it reads (src, dist, fixtures of the guard)', () => {
    const f = fixture({ files: [{ filename: '.claude/hooks/src/decision-gate.ts', status: 'modified' }], realDirs: ['.claude/hooks/dist', '.claude/hooks/fixtures/decision-gate'] });
    fs.cpSync(path.join(REAL_ROOT, '.claude/hooks/src/decision-gate.ts'), path.join(f.repo, '.claude/hooks/src/decision-gate.ts'));
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', 'real hook files');
    const sha = git(f.repo, 'rev-parse', 'HEAD');
    f.w.pull.merge_commit_sha = sha;
    git(f.repo, 'update-ref', 'refs/remotes/fork/main', sha);
    fs.writeFileSync(f.env.POST_LAND_CURSOR, `${sha}\n`);
    const { run, ...noRun } = f.deps;
    const r = postLand(OPTS, { ...noRun, run: (file, args) => (/hook-payload/.test(file) ? spawnSync(process.execPath, [file, ...args], { encoding: 'utf8' }) : run(file, args)) });
    assert.match(text(r), /PASS check 6 \(guard payload\): PASS decision-gate/, text(r));
  });

  test('P13h (critic) a PR that changes only a fixture file of a guard is a guard change: hook-payload runs', () => {
    const f = fixture({ files: [{ filename: '.claude/hooks/fixtures/decision-gate/case1.json', status: 'modified' }, { filename: '.claude/hooks/src/lane-context.ts', status: 'modified' }, { filename: '.claude/hooks/dist/lane-context.mjs', status: 'modified' }], payload: 0 });
    const r = postLand(OPTS, f.deps);
    assert.ok(f.calls.run.some((c) => c.file === 'hook-payload.mjs'), 'hook-payload ran');
    assert.match(text(r), /PASS check 6 \(guard payload\): PASS decision-gate/);
  });

  test('P13e (major b) when no clean checkout of the merge commit can be made, check 6 is a FAIL with the cause and hook-payload does not run', () => {
    const f = fixture({ files: guardFiles, payload: 0 });
    const git = (args, o) => { if (args[0] === 'archive') throw new Error('git archive failed: bad object'); return f.deps.git(args, o); };
    const r = postLand(OPTS, { ...f.deps, git });
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /FAIL check 6 \(guard payload\): decision-gate: no clean checkout of the merge commit .*git archive failed: bad object/);
    assert.equal(f.calls.run.some((c) => c.file === 'hook-payload.mjs'), false);
  });

  test('P13c a hook that is not a guard does not run hook-payload', () => {
    const f = fixture({ files: [{ filename: '.claude/hooks/src/lane-context.ts', status: 'modified' }] });
    const r = postLand(OPTS, f.deps);
    assert.equal(f.calls.run.some((c) => c.file === 'hook-payload.mjs'), false);
    assert.match(text(r), /check 6 \(guard payload\): no guard hook changed/);
  });
});

describe('the row, the flag and the LAND DONE text', () => {
  test('P14 flag seat.builderRecheck off (the default): the row says builder, the text is printed, nothing is sent', () => {
    const f = fixture();
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.equal(f.calls.texts.length, 0);
    assert.match(text(r), /builder recheck, not the seat's/);
    assert.match(text(r), /LAND DONE 810/);
    assert.equal(readRows({ kind: 'land-recheck' }, { env: f.env })[0].row.facts.builder, true);
  });

  test('P14b flag exactly true and --send: a PASS sends the LAND DONE text to the holders with --kind LAND-DONE and an eight character head', () => {
    const f = fixture();
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true } }));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.equal(f.calls.texts.length, 1);
    const a = f.calls.sendArgs;
    assert.equal(a[a.indexOf('--kind') + 1], 'LAND-DONE');
    assert.equal(a[a.indexOf('--head') + 1], f.mergeSha.slice(0, 8));
    assert.deepEqual(a.slice(a.indexOf('--to'), a.indexOf('--to') + 2), ['--to', 'holders']);
    assert.equal(a[a.indexOf('--log') + 1], f.env.POST_LAND_LOG);
    assert.doesNotMatch(f.calls.texts[0], /\r|\n$|\{[A-Z0-9]+\}/);
  });

  test('P14c a FAIL never sends, with the flag on or off, and writes a FAIL row', () => {
    const f = fixture({ runs: [{ name: 'x', status: 'completed', conclusion: 'failure' }] });
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true } }));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.equal(f.calls.texts.length, 0);
    assert.equal(readRows({ kind: 'land-recheck' }, { env: f.env })[0].row.result, 'FAIL');
  });

  test('P15 an unreadable PR (gh throws) is exit 2 and writes no row', () => {
    const f = fixture();
    f.deps.gh = () => { throw new Error('gh: HTTP 502'); };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 2);
    assert.equal(readRows({ kind: 'land-recheck' }, { env: f.env }).length, 0);
  });

  test('P16 the flag file with seat.builderRecheck set to the text "true" (not the boolean) leaves the flag off', () => {
    const f = fixture();
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: 'true' } }));
    postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(f.calls.texts.length, 0);
  });
});

describe('the sync path table and its drift test', () => {
  test('P17 the table maps the cases of the sync script to the live folder', () => {
    assert.equal(mapToLive('.claude/skills/x/SKILL.md', '/live'), path.join('/live', 'skills/x/SKILL.md'));
    assert.equal(mapToLive('.claude/rules-src/a.md', '/live'), path.join('/live', 'rules/a.md'));
    assert.equal(mapToLive('.claude/commands-src/c.md', '/live'), path.join('/live', 'commands/c.md'));
    assert.equal(mapToLive('.claude/hooks/dist/decision-gate.mjs', '/live'), path.join('/live', 'hooks/dist/decision-gate.mjs'));
    // hook-hotpath-cuts PR-A2: the guard reads dist/malicious-packages.json at run time, so SYNC NOW must carry it to the live hooks folder.
    assert.equal(mapToLive('.claude/hooks/dist/malicious-packages.json', '/live'), path.join('/live', 'hooks/dist/malicious-packages.json'));
    assert.equal(mapToLive('.claude/hooks/dist/sub/malicious-packages.json', '/live'), null, 'top-level dist only, also for the blocklist');
    assert.equal(mapToLive('.claude/hooks/dist/other.json', '/live'), null, 'only the blocklist json, not any dist json');
    assert.equal(mapToLive('.claude/hooks/dist/x.mjs', '/live'), path.join('/live', 'hooks/dist/x.mjs'));
    assert.equal(mapToLive('.claude/hooks/dist/sub/x.mjs', '/live'), null, 'top-level dist only');
    assert.equal(mapToLive('.claude/hooks/src/decision-gate.ts', '/live'), null, 'hook source is never synced');
    assert.equal(mapToLive('.claude/templates/CLAUDE.md.template', '/live'), path.join('/live', 'CLAUDE.md'));
    assert.equal(mapToLive('.claude/project-registry.json', '/live'), path.join('/live', 'project-registry.json'));
    assert.equal(mapToLive('docs/x.md', '/live'), null);
    assert.equal(mapToLive('.claude/CLAUDE.md', '/live'), null, 'NEVER_SYNC');
  });

  test('P17b the exclusions of changed_is_excluded: node_modules, cache, a lock file, an archived skill and a never-sync name map to nothing', () => {
    assert.equal(mapToLive('.claude/skills/x/node_modules/y.js', '/live'), null);
    assert.equal(mapToLive('.claude/scripts/cache/state.json', '/live'), null);
    assert.equal(mapToLive('.claude/scripts/run.lock', '/live'), null);
    assert.equal(mapToLive('.claude/skills/archive/old/SKILL.md', '/live'), null);
    assert.equal(mapToLive('.claude/scripts/settings.json', '/live'), null, 'a never-sync base name inside a synced folder');
    assert.equal(mapToLive('.claude/scripts/ok.mjs', '/live'), path.join('/live', 'scripts/ok.mjs'));
  });

  test('P18 drift: the real sync script and the table agree (SYNC_DIRS, SYNC_SUBDIRS and every case line of changed_map_target)', () => {
    const script = fs.readFileSync(SYNC_SCRIPT, 'utf8');
    assert.deepEqual(driftProblems(script), []);
  });

  test('P18b drift: a new folder in SYNC_DIRS fails the test', () => {
    const script = fs.readFileSync(SYNC_SCRIPT, 'utf8').replace('SYNC_DIRS="agents skills scripts docs rules-ondemand"', 'SYNC_DIRS="agents skills scripts docs rules-ondemand newfolder"');
    const problems = driftProblems(script);
    assert.ok(problems.some((p) => /newfolder/.test(p)), problems.join('; '));
  });

  test('P18c drift: a new case line in changed_map_target fails the test', () => {
    const script = fs.readFileSync(SYNC_SCRIPT, 'utf8').replace('            .claude/project-registry.json)', '            .claude/brand-new-file.json)\n                printf \'%s\\n\' "$ACTIVE_CLAUDE/brand-new-file.json"\n                ;;\n            .claude/project-registry.json)');
    const problems = driftProblems(script);
    assert.ok(problems.some((p) => /brand-new-file/.test(p)), problems.join('; '));
  });

  test('P18d drift: a case line that leaves the script fails the test', () => {
    const script = fs.readFileSync(SYNC_SCRIPT, 'utf8').replace('opc/scripts/core/project_memory.py)', 'opc/scripts/core/renamed_memory.py)');
    const problems = driftProblems(script);
    assert.ok(problems.some((p) => /project_memory/.test(p)), problems.join('; '));
  });
});

// ---------- card post-land-followups: three fail-closed errors found by CLI run 2 and the first live rechecks of PR 814 ----------

const cancelledRun = { name: 'ccv3-checks', status: 'completed', conclusion: 'cancelled' };
const goodRun = { name: 'ccv3-checks', status: 'completed', conclusion: 'success' };
const greenFacts = { runs: [goodRun], workflows: [goodRun], status: { state: 'success', total_count: 3 } };

/** A later commit on fork/main (the cursor moves with it, as the sync does). Returns its sha. */
function commitLater(f, change) {
  change();
  git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', 'a later commit');
  const sha = git(f.repo, 'rev-parse', 'HEAD');
  git(f.repo, 'update-ref', 'refs/remotes/fork/main', sha);
  fs.writeFileSync(f.env.POST_LAND_CURSOR, `${sha}\n`);
  return sha;
}
const addLater = (f, rel = 'docs/later.md') => commitLater(f, () => f.write(rel, `later ${rel}\n`));
const deleteLater = (f, rel) => commitLater(f, () => fs.rmSync(path.join(f.repo, rel)));

describe('F-a: a failed send keeps what send-word printed', () => {
  test('F1 one holder got LAND DONE and a later send failed: the FAIL output keeps the partial-send lines (stdout and every stderr line), so the seat can send to the rest', () => {
    const f = fixture();
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true } }));
    const base = f.deps.run;
    f.deps.run = (file, args) => (/send-word/.test(file)
      ? { status: 1, stdout: 'SENT to holder-a\nFAILED holder-b: pipe closed\n', stderr: 'send-word: 1 of 2 holders failed\nretry the rest by hand\n' }
      : base(file, args));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /FAIL LAND DONE not sent: send-word exit 1/);
    assert.match(text(r), /SENT to holder-a/, 'the holder that got the word is named');
    assert.match(text(r), /FAILED holder-b: pipe closed/);
    assert.match(text(r), /retry the rest by hand/, 'every stderr line, not only the first');
  });

  test('F1b a send that fails with no output at all is still the one FAIL line and exit 1', () => {
    const f = fixture();
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true } }));
    const base = f.deps.run;
    f.deps.run = (file, args) => (/send-word/.test(file) ? { status: 1, stdout: '', stderr: '' } : base(file, args));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(r.lines.at(-1), /^FAIL LAND DONE not sent: send-word exit 1$/);
  });
});

describe('F-c: a file that a later commit deletes is not a check 4 failure', () => {
  test('F2 a PR file that the cursor commit no longer holds because a later commit on main deleted it is skipped and counted, not a FAIL', () => {
    const f = fixture();
    deleteLater(f, TOOL);
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), /PASS check 4 \(synced files\): 1 checked, 1 not in the sync map, 1 deleted by a later commit/);
  });

  test('F2b a deleted file does not hide a real difference in another file', () => {
    const f = fixture();
    deleteLater(f, TOOL);
    fs.writeFileSync(livePath(f, SKILL), 'someone edited the live copy\n');
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /\.claude\/skills\/demo\/SKILL\.md differs from the live copy/);
  });

  test('F2c a file that the merge commit never held stays a FAIL when a later commit exists: only a file the merge held and a later commit deleted is skipped', () => {
    const f = fixture({ listOnly: [{ filename: '.claude/skills/ghost/SKILL.md', status: 'added' }] });
    addLater(f);
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /\.claude\/skills\/ghost\/SKILL\.md is not in the cursor commit/);
  });

  test('F2d a cursor that is behind the merge never reads as "deleted later": the file is absent there only because the cursor has not reached the merge', () => {
    const f = fixture({ files: [{ filename: '.claude/scripts/added.mjs', status: 'added' }] });
    fs.writeFileSync(f.env.POST_LAND_CURSOR, `${f.baseSha}\n`);
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /\.claude\/scripts\/added\.mjs is not in the cursor commit/);
    assert.doesNotMatch(text(r), /deleted by a later commit/);
  });
});

describe('F-new: check 5 when a later commit cancelled the run of the land sha', () => {
  const cancelledWorld = () => ({ runs: [cancelledRun], workflows: [cancelledRun] });

  test('F3 the run of the merge commit was cancelled and a later commit on fork/main holds it with green CI: PASS, and the line names the later commit', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), new RegExp(`PASS check 5 \\(main CI\\): .*cancelled.*later commit ${later.slice(0, 8)}`));
  });

  test('F4 the later commit CI failed: FAIL, and the later commit is named with its cause', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: { ...greenFacts, workflows: [{ ...goodRun, conclusion: 'failure' }] } };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), new RegExp(`FAIL check 5 \\(main CI\\): .*${later.slice(0, 8)}.*workflow ccv3-checks concluded failure`));
  });

  test('F5 a cancelled run and no later commit on fork/main (nothing cancelled it) is still a FAIL', () => {
    const f = fixture(cancelledWorld());
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /FAIL check 5 \(main CI\): .*concluded cancelled/);
  });

  test('F6 the later commit CI still runs: FAIL without --wait, "still in_progress", never a pass', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: { ...greenFacts, runs: [{ ...goodRun, status: 'in_progress', conclusion: null }], workflows: [{ ...goodRun, status: 'in_progress', conclusion: null }] } };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /still in_progress/);
  });

  test('F7 the first later commit was cancelled too (a third push): the next later commit with green CI decides', () => {
    const f = fixture(cancelledWorld());
    const first = addLater(f, 'docs/later-1.md');
    const second = addLater(f, 'docs/later-2.md');
    f.w.bySha = { [first]: { runs: [cancelledRun], workflows: [cancelledRun], status: greenFacts.status }, [second]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), new RegExp(`later commit ${second.slice(0, 8)}`));
  });

  test('F7b the OLDEST later commit with a finished CI decides: a green first commit passes even when a newer commit failed (that failure is the newer commit own)', () => {
    const f = fixture(cancelledWorld());
    const first = addLater(f, 'docs/later-1.md');
    const second = addLater(f, 'docs/later-2.md');
    f.w.bySha = { [first]: greenFacts, [second]: { ...greenFacts, workflows: [{ ...goodRun, conclusion: 'failure' }] } };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), new RegExp(`later commit ${first.slice(0, 8)}`));
  });

  test('F8 a real failure on the merge commit next to the cancelled run is still a FAIL, whatever the later commit shows', () => {
    const f = fixture({ runs: [cancelledRun, { name: 'unit', status: 'completed', conclusion: 'failure' }], workflows: [cancelledRun] });
    const later = addLater(f);
    f.w.bySha = { [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check-run unit concluded failure/);
  });

  // ---- critic pass: holes of the later-commit path ----
  const wfCancelled = { name: 'ccv3-checks', status: 'completed', conclusion: 'cancelled' };

  test('G1 a cancelled run next to a running cause of the merge commit (a pending commit status) is not covered by a later commit: FAIL', () => {
    const f = fixture({ runs: [cancelledRun], workflows: [wfCancelled], status: { state: 'pending', total_count: 1 } });
    const later = addLater(f);
    f.w.bySha = { [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /commit status is pending/);
  });

  test('G2 a cancelled check-run of another name (a manual or runner cancel) that the later commit never ran is a FAIL', () => {
    const f = fixture({ runs: [cancelledRun, { name: 'gitleaks', status: 'completed', conclusion: 'cancelled' }], workflows: [wfCancelled] });
    const later = addLater(f);
    f.w.bySha = { [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /check-run gitleaks concluded cancelled/);
  });

  test('G2b a cancelled check-run with no cancelled workflow ccv3-checks (nothing cancelled it by concurrency) is a FAIL even with a green later commit', () => {
    // The cancelled check-run name (ccv3-checks) DOES pass on the later commit: only the missing workflow cancel can reject this land.
    const f = fixture({ runs: [cancelledRun], workflows: [goodRun] });
    const later = addLater(f);
    f.w.bySha = { [later]: greenFacts };
    assert.equal(postLand(OPTS, f.deps).exitCode, 1);
  });

  test('G3 a skipped required workflow on the later commit does not cover the land (success only on this path)', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: { ...greenFacts, workflows: [{ ...goodRun, conclusion: 'skipped' }] } };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
  });

  test('G4 a later commit that changes .github/workflows is not trusted: FAIL', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f, '.github/workflows/ccv3-checks.yml');
    f.w.bySha = { [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /changes \.github\/workflows/);
  });

  test('G5 a later commit that reverts the merge commit is a FAIL', () => {
    const f = fixture(cancelledWorld());
    const later = commitLater(f, () => f.write('docs/revert.md', 'x\n'));
    git(f.repo, 'commit', '-q', '--amend', '-m', `Revert "the merge"\n\nThis reverts commit ${f.mergeSha}.`);
    const amended = git(f.repo, 'rev-parse', 'HEAD');
    git(f.repo, 'update-ref', 'refs/remotes/fork/main', amended);
    fs.writeFileSync(f.env.POST_LAND_CURSOR, `${amended}\n`);
    f.w.bySha = { [amended]: greenFacts, [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /reverts the merge commit/);
  });

  test('G6 only first-parent history decides: a side-branch commit that main merged later does not stand in for the main commit', () => {
    const f = fixture(cancelledWorld());
    git(f.repo, 'checkout', '-q', '-b', 'side');
    f.write('docs/side.md', 'side\n'); git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', 'side work');
    const side = git(f.repo, 'rev-parse', 'HEAD');
    git(f.repo, 'checkout', '-q', 'main');
    f.write('docs/main-work.md', 'main\n'); git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', 'main work');
    const mainWork = git(f.repo, 'rev-parse', 'HEAD');
    git(f.repo, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    const tip = git(f.repo, 'rev-parse', 'HEAD');
    git(f.repo, 'update-ref', 'refs/remotes/fork/main', tip);
    fs.writeFileSync(f.env.POST_LAND_CURSOR, `${tip}\n`);
    f.w.bySha = { [side]: greenFacts, [mainWork]: { ...greenFacts, workflows: [{ ...goodRun, conclusion: 'failure' }] }, [tip]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), new RegExp(`later commit ${mainWork.slice(0, 8)}`));
  });

  test('G7 the walk stops at 20 later commits: a green commit after 20 cancelled ones is not read, FAIL', () => {
    const f = fixture(cancelledWorld());
    const shas = [];
    for (let i = 0; i < 21; i += 1) shas.push(addLater(f, `docs/many-${i}.md`));
    f.w.bySha = Object.fromEntries(shas.map((s, i) => [s, i < 20 ? { runs: [cancelledRun], workflows: [wfCancelled], status: greenFacts.status } : greenFacts]));
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.ok(f.calls.gh.filter((e) => /actions\/runs\?head_sha=/.test(e)).length <= 22, 'no more than the merge commit and 20 later commits are read');
  });

  test('G8 --wait on a running later commit polls (sleeps) and still FAILs at the limit', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: { ...greenFacts, runs: [{ ...goodRun, status: 'in_progress', conclusion: null }], workflows: [{ ...goodRun, status: 'in_progress', conclusion: null }] } };
    const r = postLand({ ...OPTS, wait: 40 }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.ok(f.calls.sleeps >= 2, 'it polled the later commit');
  });

  test('G9 a PASS through the later commit carries a NOTE: the scans of the merge commit did not run to the end', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: greenFacts };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), new RegExp(`NOTE main CI of the merge commit ${f.mergeSha.slice(0, 8)} was cancelled by a later push; the deciding commit is ${later.slice(0, 8)}`), 'the NOTE names the merge commit and the deciding commit');
    assert.match(text(r), /The scans of the merge commit did not finish, so their cover is the PR head CI/);
    assert.match(text(r), /the later scans cover only the later commit's own changes/);
  });

  test('F9 every later commit up to the tip was cancelled: FAIL (no commit holds the land with a finished CI)', () => {
    const f = fixture(cancelledWorld());
    const later = addLater(f);
    f.w.bySha = { [later]: { runs: [cancelledRun], workflows: [cancelledRun], status: greenFacts.status } };
    const r = postLand(OPTS, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /concluded cancelled/);
  });
});

describe('command line', () => {
  test('P19 a bad mode or a missing --pr is exit 2 with a usage line', () => {
    const run = (args) => spawnSync(process.execPath, [path.join(HERE, 'post-land.mjs'), ...args], { encoding: 'utf8' });
    const a = run(['frobnicate', '--pr', '1', '--lane', 'x']);
    assert.equal(a.status, 2);
    assert.match(a.stderr, /usage: node scripts\/coordination\/post-land.mjs/);
    assert.equal(run(['recheck']).status, 2);
  });
});

// Card coord-seat-cascade: the LAND DONE target section. Flag seat.landDoneTargeted (off unless exactly true).
describe('the LAND DONE cascade section (flag seat.landDoneTargeted)', () => {
  /** A commit on top of the base commit of the fixture (a stand-in for an open branch head). Returns its sha. */
  function branchHead(f, rel, body) {
    git(f.repo, 'checkout', '-q', '--detach', f.baseSha);
    fs.mkdirSync(path.dirname(path.join(f.repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(f.repo, rel), body);
    git(f.repo, 'add', '-A'); git(f.repo, 'commit', '-q', '-m', `branch ${rel}`);
    const sha = git(f.repo, 'rev-parse', 'HEAD');
    git(f.repo, 'checkout', '-q', 'main');
    return sha;
  }
  const withFlag = (f, on) => fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true, landDoneTargeted: on } }));
  const recipients = (args) => { const out = []; for (let i = 0; i < args.length; i += 1) if (args[i] === '--to') { if (args[i + 1] === 'owner-of') { out.push(`owner-of ${args[i + 2]}`); } else out.push(args[i + 1]); } return out; };
  function cascadeWorld() {
    const f = fixture();
    const overlap = branchHead(f, SKILL, 'a branch edit of the same file\n');
    const clean = branchHead(f, 'other/new.txt', 'disjoint\n');
    const rows = [
      { pr: 901, headRef: 'coord/overlap', head: overlap, lastTap: null },
      { pr: 902, headRef: 'coord/disjoint', head: clean, lastTap: null },
    ];
    // cascadeBoard and laneOfHead are stubbed so no row reads the real lane board or the real seat-facts store.
    f.deps = { ...f.deps, cascadeRows: () => rows, cascadeRepo: f.repo, cascadeBoard: () => ({ lanes: [] }), laneOfHead: () => null, branchLanes: { 'coord/overlap': 'lane-overlap', 'coord/disjoint': 'lane-disjoint' } };
    return f;
  }

  test('K1 flag off (the default): no cascade lines and the word goes to every holder', () => {
    const f = cascadeWorld();
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true } }));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.doesNotMatch(text(r), /CASCADE/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K2 flag on: a NOW branch and a LATER branch each get a cascade line, and only the landed lane and the NOW lane get the word', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), /CASCADE NOW coord\/overlap \(PR 901\)/);
    assert.match(text(r), /CASCADE LATER coord\/disjoint \(PR 902\)/);
    assert.deepEqual(recipients(f.calls.sendArgs).sort(), [`owner-of ${LANE}`, 'owner-of lane-overlap'].sort());
    assert.match(f.calls.texts[0], /CASCADE NOW coord\/overlap/);
  });

  test('K3 flag on: a NOW branch whose lane is not known sends to every holder, never drops the builder', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.branchLanes = { 'coord/disjoint': 'lane-disjoint' };
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
    assert.match(text(r), /lane not known for coord\/overlap/);
  });

  test('K4 flag on: a cascade read that fails prints NOT CHECKED and sends to every holder', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.cascadeRows = () => { throw new Error('open-prs.json unreadable'); };
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), /CASCADE NOT CHECKED: open-prs\.json unreadable/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K5 the flag as the text "true" leaves the section off', () => {
    const f = cascadeWorld();
    fs.writeFileSync(f.env.POST_LAND_FLAGS, JSON.stringify({ seat: { builderRecheck: true, landDoneTargeted: 'true' } }));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.doesNotMatch(text(r), /CASCADE/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K6 flag on, no --send: the cascade lines print and nothing is sent', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    const r = postLand({ ...OPTS }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), /CASCADE NOW coord\/overlap/);
    assert.equal(f.calls.texts.length, 0);
  });

  test('K8 a branch the cascade cannot check (head not in the repo) prints NOT CHECKED and its known lane still gets the word', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    const rows = [...f.deps.cascadeRows(), { pr: 903, headRef: 'coord/bogus', head: 'f'.repeat(40), lastTap: null }];
    f.deps.cascadeRows = () => rows;
    f.deps.branchLanes = { ...f.deps.branchLanes, 'coord/bogus': 'lane-bogus' };
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOT CHECKED coord\/bogus \(PR 903\): head not in the repo/);
    assert.ok(recipients(f.calls.sendArgs).includes('owner-of lane-bogus'));
  });

  test('K7 a Land tap on a clean branch prints the hold reason, and that branch does not get the word', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    const rows = f.deps.cascadeRows().map((x) => (x.pr === 902 ? { ...x, lastTap: { step: 'land', headMatches: true } } : x));
    f.deps.cascadeRows = () => rows;
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE LATER coord\/disjoint \(PR 902\): do not merge main: it voids the tap/);
    assert.ok(!recipients(f.calls.sendArgs).includes('owner-of lane-disjoint'));
  });

  // Card cascade-target-fixes: production sets neither branchLanes nor cascadeWaits, so the maps come from the lane board and the seat-facts go rows.
  const boardOf = (lanes) => () => ({ lanes });
  const openPrsFile = (f, minutesOld, extra = {}, rows = f.deps.cascadeRows()) => {
    const file = path.join(path.dirname(f.env.POST_LAND_FLAGS), 'open-prs.json');
    fs.writeFileSync(file, JSON.stringify({ schema: 1, exportedAt: new Date(f.deps.now().getTime() - minutesOld * 60_000).toISOString(), capped: false, deadlineHit: false, rows, ...extra }));
    f.env.POST_LAND_OPEN_PRS = file;
    delete f.deps.cascadeRows;
    return file;
  };

  test('K9 the waits rule fires in production: a branch whose lane waits on the landed lane gets NOW, with the Open PR tap on its row', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    delete f.deps.branchLanes;
    const rows = [{ pr: 902, headRef: 'coord/disjoint', head: branchHead(f, 'other/new2.txt', 'disjoint two\n'), lastTap: { step: 'open-pr', headMatches: true } }];
    f.deps.cascadeRows = () => rows;
    f.deps.cascadeBoard = boardOf([{ id: 'lane-disjoint', branch: 'coord/disjoint', owner_name: 'Dis', state: 'active', waits_on: [LANE] }, { id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }]);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), new RegExp(`CASCADE NOW coord/disjoint \\(PR 902\\): the lane waits on ${LANE}`));
    assert.ok(recipients(f.calls.sendArgs).includes('owner-of lane-disjoint'));
  });

  test('K10 a branch with no lane.branch is mapped by the seat-facts go row of its head, not sent to every holder', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    delete f.deps.branchLanes;
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }, { id: 'lane-overlap', owner_name: 'Ov', state: 'active', waits_on: [] }, { id: 'lane-disjoint', branch: 'coord/disjoint', owner_name: 'Dis', state: 'active', waits_on: [] }]);
    f.deps.laneOfHead = (head) => (head === f.deps.cascadeRows()[0].head ? 'lane-overlap' : null);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOW coord\/overlap/);
    assert.ok(recipients(f.calls.sendArgs).includes('owner-of lane-overlap'));
    assert.ok(!recipients(f.calls.sendArgs).includes('holders'));
  });

  test('K11 a landed lane that is done with no owner is no target: the NOW lane gets the word and the send does not stop', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: null, state: 'done', waits_on: [] }, { id: 'lane-overlap', owner_name: 'Ov', state: 'active', waits_on: [] }]);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.deepEqual(recipients(f.calls.sendArgs), ['owner-of lane-overlap']);
    assert.match(text(r), new RegExp(`${LANE}.*no owner`, 'i'));
  });

  test('K11b a landed lane with no owner and no NOW branch sends to every holder, never to nobody', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    const rows = [{ pr: 902, headRef: 'coord/disjoint', head: branchHead(f, 'other/new3.txt', 'x\n'), lastTap: null }];
    f.deps.cascadeRows = () => rows;
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: null, state: 'done', waits_on: [] }]);
    postLand({ ...OPTS, send: true }, f.deps);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K12 a snapshot older than the limit is NOT CHECKED and the word goes to every holder', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    openPrsFile(f, 11);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOT CHECKED: open-prs\.json is 11 min old/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K13 a capped or deadline-hit snapshot is NOT CHECKED, though it is fresh', () => {
    for (const extra of [{ capped: true }, { deadlineHit: true }]) {
      const f = cascadeWorld();
      withFlag(f, true);
      openPrsFile(f, 1, extra);
      const r = postLand({ ...OPTS, send: true }, f.deps);
      assert.match(text(r), /CASCADE NOT CHECKED: open-prs\.json is incomplete/);
      assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
    }
  });

  test('K14 a fresh, complete snapshot is read as before (guard: freshness does not block a good read)', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    openPrsFile(f, 2);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOW coord\/overlap \(PR 901\)/);
  });

  // CLI run 1 findings on 1d53460a (all three in the code this card adds).
  const goRow = (f, lane, head) => writeRow({ kind: 'go', lane, head, files: [], result: 'PASS', facts: {}, writer: 'post-land test' }, { env: f.env, now: '2026-11-28T20:00:00Z' });
  const headOfOverlap = (f) => f.deps.cascadeRows()[0].head;

  test('K15 a head that two lanes have go rows for is unknown, not the first lane: the word goes to every holder', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    delete f.deps.branchLanes; delete f.deps.laneOfHead;
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }, { id: 'lane-a', owner_name: 'A', state: 'active', waits_on: [] }, { id: 'lane-b', owner_name: 'B', state: 'active', waits_on: [] }]);
    goRow(f, 'lane-a', headOfOverlap(f)); goRow(f, 'lane-b', headOfOverlap(f));
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /lane not known for coord\/overlap/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K15b a head with one go row maps to that lane (guard: the lookup still works for one lane)', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    delete f.deps.branchLanes; delete f.deps.laneOfHead;
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }, { id: 'lane-overlap', owner_name: 'Ov', state: 'active', waits_on: [] }, { id: 'lane-disjoint', branch: 'coord/disjoint', owner_name: 'Dis', state: 'active', waits_on: [] }]);
    goRow(f, 'lane-overlap', headOfOverlap(f));
    postLand({ ...OPTS, send: true }, f.deps);
    assert.ok(recipients(f.calls.sendArgs).includes('owner-of lane-overlap'));
    assert.ok(!recipients(f.calls.sendArgs).includes('holders'));
  });

  test('K16 a go-row lane that the board does not list is unknown: it is no owner-of target, so send-word cannot refuse the whole word', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    delete f.deps.branchLanes;
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }]);
    f.deps.laneOfHead = (head) => (head === headOfOverlap(f) ? 'lane-overlap' : null);
    postLand({ ...OPTS, send: true }, f.deps);
    assert.ok(!recipients(f.calls.sendArgs).includes('owner-of lane-overlap'));
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K17 a snapshot 10 min 59 s old is over the 10 minute limit and is NOT CHECKED (the age is not rounded down first)', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    openPrsFile(f, 10 + 59 / 60);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOT CHECKED: open-prs\.json is 11 min old/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  // CLI run 2 minors on PR 941 (card cascade-target-lane-gaps): both are gaps in the lane map.
  test('K18 a clean branch with no known lane is NOT CHECKED, not LATER: its lane may wait on the landed lane, so the word goes to every holder', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.branchLanes = { 'coord/overlap': 'lane-overlap' };
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }, { id: 'lane-overlap', owner_name: 'Ov', state: 'active', waits_on: [] }]);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOT CHECKED coord\/disjoint \(PR 902\)/);
    assert.match(text(r), /lane not known for coord\/disjoint/);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });

  test('K18b a branch with no known lane that holds a Land tap on its head stays LATER (guard: the tap hold needs no lane)', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.branchLanes = { 'coord/overlap': 'lane-overlap' };
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }, { id: 'lane-overlap', owner_name: 'Ov', state: 'active', waits_on: [] }]);
    const rows = f.deps.cascadeRows().map((r) => (r.headRef === 'coord/disjoint' ? { ...r, lastTap: { step: 'land', headMatches: true } } : r));
    f.deps.cascadeRows = () => rows;
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE LATER coord\/disjoint \(PR 902\)/);
    assert.deepEqual(recipients(f.calls.sendArgs).sort(), [`owner-of ${LANE}`, 'owner-of lane-overlap'].sort());
  });

  test('K19 a NOW branch whose board lane has no owner is no owner-of target: send-word skips it, so it is dropped like an ownerless landed lane', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: 'Landed', state: 'active', waits_on: [] }, { id: 'lane-overlap', owner_name: null, state: 'ready', waits_on: [] }]);
    const r = postLand({ ...OPTS, send: true }, f.deps);
    assert.match(text(r), /CASCADE NOW coord\/overlap/);
    assert.deepEqual(recipients(f.calls.sendArgs), [`owner-of ${LANE}`]);
  });

  test('K19b an ownerless landed lane and an ownerless NOW branch lane leave no receiver: the word goes to every holder, never to nobody', () => {
    const f = cascadeWorld();
    withFlag(f, true);
    f.deps.cascadeBoard = boardOf([{ id: LANE, owner_name: null, state: 'done', waits_on: [] }, { id: 'lane-overlap', owner_name: null, state: 'ready', waits_on: [] }]);
    postLand({ ...OPTS, send: true }, f.deps);
    assert.deepEqual(recipients(f.calls.sendArgs), ['holders']);
  });
});

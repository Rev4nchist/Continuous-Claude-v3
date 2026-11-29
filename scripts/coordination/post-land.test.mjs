// Tests for post-land.mjs (card coord-seat-land-tail, part 2: the six-check recheck after a land).
// Every row uses a temp git repo with a fork/main ref, a temp sync cursor, a temp live folder, a temp seat facts store, a stubbed gh and stubbed child runner.
// Run: node --test scripts/coordination/post-land.test.mjs
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { driftProblems, mapToLive, postLand } from './post-land.mjs';
import { readRows } from './seat-facts.mjs';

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
const git = (cwd, ...args) => { const r = spawnSync('git', [...GIT_FLAGS, ...args], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

/** A fixture: temp repo (a base commit, then the merge commit of the PR), fork/main at the merge, cursor at the merge, live folder equal to the merge. */
function fixture(world = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'post-land-'));
  dirs.push(dir);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  const write = (rel, body) => { const f = path.join(repo, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  const files = world.files ?? DEFAULT_FILES;
  write('README.md', 'base\n');
  for (const f of files) if (f.status === 'modified') write(f.filename, 'old\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
  const baseSha = git(repo, 'rev-parse', 'HEAD');
  for (const f of files) if (f.status !== 'removed') write(f.filename, bodyOf(f.filename));
  write('docs/merge-marker.md', 'keeps the merge commit non-empty when every PR file is a removal\n');
  for (const rel of world.realDirs ?? []) fs.cpSync(path.join(REAL_ROOT, rel), path.join(repo, rel), { recursive: true });
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'the merge of the PR');
  const mergeSha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'update-ref', 'refs/remotes/fork/main', world.forkMain ?? mergeSha);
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
    const m = /\/check-runs\?per_page=(\d+)&page=(\d+)$/.exec(endpoint);
    if (m) {
      runsReads += 1;
      const list = typeof w.runs === 'function' ? w.runs(runsReads) : w.runs;
      return { total_count: w.runsTotal ?? list.length, check_runs: list.slice((Number(m[2]) - 1) * Number(m[1]), Number(m[2]) * Number(m[1])) };
    }
    if (/\/actions\/runs\?head_sha=[0-9a-f]{40}&per_page=\d+$/.test(endpoint)) {
      workflowReads += 1;
      const list = typeof w.workflows === 'function' ? w.workflows(workflowReads) : (w.workflows ?? [{ name: 'ccv3-checks', status: 'completed', conclusion: 'success' }]);
      return { total_count: list.length, workflow_runs: list };
    }
    if (/\/status$/.test(endpoint)) return w.status;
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
    const r = spawnSync('git', [...GIT_FLAGS, ...args], { cwd: repo, encoding: 'utf8' });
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

describe('command line', () => {
  test('P19 a bad mode or a missing --pr is exit 2 with a usage line', () => {
    const run = (args) => spawnSync(process.execPath, [path.join(HERE, 'post-land.mjs'), ...args], { encoding: 'utf8' });
    const a = run(['frobnicate', '--pr', '1', '--lane', 'x']);
    assert.equal(a.status, 2);
    assert.match(a.stderr, /usage: node scripts\/coordination\/post-land.mjs/);
    assert.equal(run(['recheck']).status, 2);
  });
});

// Tests for seat-facts.mjs (card coord-seat-go-row): the seat facts store and the GO row.
// Run: node --test scripts/coordination/seat-facts.test.mjs
//
// Every test runs the real script as a child process in a temp store and a temp git repo (a refs/remotes/fork/main ref lets v710Check run).
// The test seams are read only when SEAT_FACTS_ALLOW_ENV is exactly "1" (the send-word.mjs pattern):
//   SEAT_FACTS_DIR         the row store          SEAT_FACTS_LANE_CLI   a script that stands in for lane.mjs (board --json, whoami)
//   SEAT_FACTS_SESSION_ID  the writer's session id (else CLAUDE_CODE_SESSION_ID)
//   SEAT_FACTS_LSREMOTE    MATCH, ERROR or a sha: stands in for the remote main (makeEnv sets MATCH). Counts only with a scratch SEAT_FACTS_DIR.
// The remote main proof of check-go (card prflow-one-tap) -> T6g-T6r: a merge is not kept when the remote cannot be read (T6g) or is not the local
//   ref (T6h); kept when equal (T6i); a CCv3 head asks the GitHub API of the fixed repo (T6j, T6p, T6q); the seam never skips the proof for the
//   real store (T6k); git config is out of reach (T6l, T6q); ssh urls (T6m); offline GO HELD and next commits (T6n); FAIL rows never anchor (T6o, T6r).
//
// How the script can fail, and the row that catches it:
//   a go row is not written, or has a wrong field                          -> T1
//   check-go does not find the go row (or finds it for another head/lane)   -> T2, E3, E9
//   check-go says GO for a head with no row                                 -> T3
//   a session that does not hold re-program writes a go row                 -> T4
//   a merge-only head is not kept, or no go-kept row names its anchor       -> T5
//   a chain of kept heads breaks (merge, merge), or a style commit is kept  -> T6a, T6b
//   a named next commit is kept outside its files, over its line limit,
//     as two commits, or with no next files named                           -> T7a-T7e
//   a control-plane or critical file is accepted as next file or kept       -> T8a-T8c
//   a hand-edited, torn or empty row passes verify, or read throws          -> T9a-T9c
//   two writers lose a row, tear a row or leave a temp file                 -> T10
//   a stray env variable moves the store; a bad result or head is written   -> E1, E2, E1b
//   check-go calls the lane CLI, or writes anything but rows                -> E5
//   read ignores its filters; files are not kept exactly                    -> E4, E7
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'seat-facts.mjs');
const LANE = 'coord-demo';
const HOLDER = 'holder-uuid-0001';
const OTHER = 'other-uuid-0002';

// ---------- fixtures ----------

/** A stub lane CLI: board --json answers lane re-program with STUB_HOLDER_ID; whoami prints a label. Every call is logged to STUB_LOG. */
function stubLaneCli(dir) {
  const file = path.join(dir, 'stub-lane.mjs');
  writeFileSync(file, [
    "import fs from 'node:fs';",
    'const args = process.argv.slice(2);',
    "if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, `${args.join(' ')}\\n`);",
    "if (args[0] === 'board') console.log(JSON.stringify({ lanes: [{ id: 're-program', owner_session_id: process.env.STUB_HOLDER_ID, owner_name: 'Stub seat' }, { id: 'coord-demo', owner_session_id: 'x', owner_name: 'Stub builder' }] }));",
    "else if (args[0] === 'whoami') console.log(`Stub builder #abcd1234\\nuuid: ${process.env.SEAT_FACTS_SESSION_ID}`);",
    "else { console.error('stub: unexpected ' + args.join(' ')); process.exit(9); }",
  ].join('\n'));
  return file;
}

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (repo, rel, text) => { mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); writeFileSync(path.join(repo, rel), text); };
const lines = (n, tag = 'x') => `${Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n')}\n`;
const commit = (repo, msg) => { git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', msg); return git(repo, 'rev-parse', 'HEAD'); };

/**
 * A temp repo. A: base. G: the GO head (card.mjs, card.test.mjs). fork/main starts at A and moves with mainStep().
 * mergeMain() merges the current fork/main into the work branch (two parents: the work head first, a fork/main commit second).
 */
function makeRepo() {
  const dir = makeTempDir('seat-facts-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, 'base.txt', 'base\n');
  const A = commit(dir, 'A');
  git(dir, 'update-ref', 'refs/remotes/fork/main', A);
  git(dir, 'checkout', '-q', '-b', 'work');
  write(dir, 'card.mjs', lines(10, 'c'));
  write(dir, 'card.test.mjs', lines(10, 't'));
  const G = commit(dir, 'G');
  let n = 0;
  const mainStep = () => {
    n += 1;
    const cur = git(dir, 'rev-parse', 'work');
    git(dir, 'checkout', '-q', '-b', `side${n}`, git(dir, 'rev-parse', 'refs/remotes/fork/main'));
    write(dir, `main-${n}.txt`, `main ${n}\n`);
    const M = commit(dir, `M${n}`);
    git(dir, 'update-ref', 'refs/remotes/fork/main', M);
    git(dir, 'checkout', '-q', 'work');
    assert.equal(git(dir, 'rev-parse', 'work'), cur);
    return M;
  };
  const mergeMain = () => { git(dir, 'merge', '-q', '--no-ff', '-m', 'merge main', 'refs/remotes/fork/main'); return git(dir, 'rev-parse', 'HEAD'); };
  const edit = (rel, count, msg) => { write(dir, rel, lines(count, `e${msg}`)); return commit(dir, msg); };
  return { dir, A, G, mainStep, mergeMain, edit };
}

/** A store, a stub lane CLI and a runner. who: 'holder' (default) or 'other' decides the session id against the stub holder. */
function makeEnv(repo) {
  const root = makeTempDir('seat-facts-store-');
  const store = path.join(root, 'rows');
  const log = path.join(root, 'stub.log');
  const cli = stubLaneCli(root);
  const env = (who = 'holder') => ({
    ...process.env, SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: store, SEAT_FACTS_LANE_CLI: cli,
    SEAT_FACTS_SESSION_ID: who === 'holder' ? HOLDER : OTHER, STUB_HOLDER_ID: HOLDER, STUB_LOG: log, SEAT_FACTS_LSREMOTE: 'MATCH',
  });
  const run = (args, who = 'holder', extra = {}) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo.dir, encoding: 'utf8', env: { ...env(who), ...extra }, timeout: 60_000 });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, stderr: r.stderr };
  };
  const rows = () => (existsSync(store) ? readdirSync(store).filter((n) => n.endsWith('.json')) : []);
  const tmpLeft = () => (existsSync(store) ? readdirSync(store).filter((n) => !n.endsWith('.json')) : []);
  const readRow = (name) => JSON.parse(readFileSync(path.join(store, name), 'utf8'));
  const rowsOf = (kind) => rows().map((n) => ({ name: n, row: readRow(n) })).filter((x) => x.row.kind === kind);
  return { root, store, log, cli, env, run, rows, tmpLeft, readRow, rowsOf };
}

const FILES = 'card.mjs,card.test.mjs';
const go = (e, head, extra = []) => e.run(['go', '--lane', LANE, '--head', head, '--files', FILES, ...extra]);
const checkGo = (e, head, lane = LANE, extra = {}) => e.run(['check-go', '--lane', lane, '--head', head], 'holder', extra);

// ---------- the stand-in seams never decide who writes into the real store ----------

/** A temp home whose own lane CLI is the stub, so "the real store" of the child is under this home and never the machine's. */
function fakeHome() {
  const home = makeTempDir('seat-facts-home-');
  const scripts = path.join(home, '.claude', 'scripts');
  mkdirSync(scripts, { recursive: true });
  writeFileSync(path.join(scripts, 'lane.mjs'), readFileSync(stubLaneCli(makeTempDir('seat-facts-stub-')), 'utf8'));
  return { home, factsRoot: path.join(home, '.claude', 'state', 'seat-facts'), rows: path.join(home, '.claude', 'state', 'seat-facts', 'rows') };
}

const rowCount = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).length : 0);

for (const [name, dirOf] of [
  ['SEAT_FACTS_DIR unset', () => ''],
  ['SEAT_FACTS_DIR is the real store', (h) => h.rows],
  // path.join would collapse the `..`: build the text by hand so the child sees it, and make `other` so any kernel can walk it (CLI run 1, minor).
  ['SEAT_FACTS_DIR is under the real store', (h) => { mkdirSync(path.join(h.factsRoot, 'other'), { recursive: true }); return `${h.factsRoot}${path.sep}other${path.sep}..${path.sep}rows`; }],
]) {
  test(`S1: seams on, ${name}: a stand-in lane CLI and session id do not make a seat; go writes nothing and exits 4`, () => {
    const repo = makeRepo(); const e = makeEnv(repo); const h = fakeHome();
    const r = e.run(['go', '--lane', LANE, '--head', repo.G, '--files', FILES], 'holder', {
      SEAT_FACTS_DIR: dirOf(h), HOME: h.home, USERPROFILE: h.home, CLAUDE_CODE_SESSION_ID: OTHER,
    });
    assert.equal(r.status, 4, r.out);
    assert.equal(rowCount(h.rows), 0, 'no row in the real store of this home');
  });
}

// Red-team rows T3 and T4 (counsel on 5a56d61a, seat ruling 2026-12-09).
for (const [name, dirOf] of [
  ['a UNC folder with backslashes', () => '\\\\nohost\\share\\rows'],
  ['a UNC folder with slashes', () => '//nohost/share/rows'],
]) {
  test(`S2: seams on, ${name}: a UNC store never counts as scratch, so the stand-in is ignored; go writes nothing and exits 4`, () => {
    const repo = makeRepo(); const e = makeEnv(repo); const h = fakeHome();
    const r = e.run(['go', '--lane', LANE, '--head', repo.G, '--files', FILES], 'holder', {
      SEAT_FACTS_DIR: dirOf(), HOME: h.home, USERPROFILE: h.home, CLAUDE_CODE_SESSION_ID: OTHER,
    });
    assert.equal(r.status, 4, r.out);
    assert.equal(rowCount(h.rows), 0, 'no row in the real store of this home');
  });
}

test('S3: the stand-in lane CLI links the scratch folder to the real store after the first check; writeRow checks again, refuses, and the real store stays empty', () => {
  const repo = makeRepo(); const e = makeEnv(repo); const h = fakeHome();
  mkdirSync(h.rows, { recursive: true });
  const scratch = path.join(makeTempDir('seat-facts-race-'), 'rows');
  const racy = path.join(e.root, 'racy-lane.mjs');
  writeFileSync(racy, [
    "import fs from 'node:fs';",
    `if (!fs.existsSync(${JSON.stringify(scratch)})) fs.symlinkSync(${JSON.stringify(h.rows)}, ${JSON.stringify(scratch)}, 'junction');`,
    "const args = process.argv.slice(2);",
    "if (args[0] === 'board') console.log(JSON.stringify({ lanes: [{ id: 're-program', owner_session_id: process.env.STUB_HOLDER_ID, owner_name: 'Stub seat' }] }));",
    "else if (args[0] === 'whoami') console.log('Stub #abcd1234');",
    "else process.exit(9);",
  ].join('\n'));
  const r = e.run(['go', '--lane', LANE, '--head', repo.G, '--files', FILES], 'holder', {
    SEAT_FACTS_DIR: scratch, SEAT_FACTS_LANE_CLI: racy, HOME: h.home, USERPROFILE: h.home,
  });
  // CLI run 1 (minor): prove the race happened and that writeRow's re-check is the cause, not any other non-zero exit.
  assert.equal(realpathSync(scratch), realpathSync(h.rows), 'the stand-in CLI linked the scratch folder to the real store');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /seam folder is not a scratch folder/, r.out);
  assert.equal(rowCount(h.rows), 0, 'no row in the real store of this home');
});

test('S3b: writeRow itself refuses a seam folder that resolves into the real store (child process, fake home), and a scratch folder still works', () => {
  const h = fakeHome();
  const code = [
    `import { writeRow } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};`,
    "const row = { kind: 'go', lane: 'coord-demo', head: 'a'.repeat(40), files: ['a'], result: 'PASS', facts: {}, writer: 'seat' };",
    'try { writeRow(row); console.log("WROTE"); } catch (e) { console.log("REFUSED " + e.message); }',
  ].join('\n');
  const child = (dir) => spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8', env: { ...process.env, HOME: h.home, USERPROFILE: h.home, SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: dir },
  });
  const inReal = child(h.rows);
  assert.match(inReal.stdout, /REFUSED/, inReal.stdout + inReal.stderr);
  assert.equal(rowCount(h.rows), 0);
  const ok = path.join(makeTempDir('seat-facts-ok-'), 'rows');
  const fine = child(ok);
  assert.match(fine.stdout, /WROTE/, fine.stdout + fine.stderr);
  assert.equal(rowCount(ok), 1);
});

// ---------- T1 to T4: the go row ----------

test('T1: a go by the holder of re-program writes one row with every field', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = go(e, repo.G);
  assert.equal(r.status, 0, r.out);
  assert.equal(e.rows().length, 1);
  const row = e.readRow(e.rows()[0]);
  assert.equal(row.kind, 'go');
  assert.equal(row.lane, LANE);
  assert.equal(row.head, repo.G);
  assert.deepEqual(row.files, ['card.mjs', 'card.test.mjs']);
  assert.equal(row.result, 'PASS');
  assert.equal(row.writer, 'Stub builder #abcd1234');
  assert.equal(row.facts.sessionId, HOLDER);
  assert.equal(row.script, 'seat-facts.mjs');
  assert.match(row.digest, /^[0-9a-f]{64}$/);
  assert.ok(!Number.isNaN(Date.parse(row.at)), 'at is an ISO time');
  assert.deepEqual(e.tmpLeft(), [], 'no temp file is left');
});

test('T1b: a short head, an unknown head and a missing --files are refused with exit 2 and write nothing', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  assert.equal(e.run(['go', '--lane', LANE, '--head', repo.G.slice(0, 8), '--files', FILES]).status, 2, 'short head');
  assert.equal(e.run(['go', '--lane', LANE, '--head', 'deadbeef'.repeat(5), '--files', FILES]).status, 2, 'unknown head');
  assert.equal(e.run(['go', '--lane', LANE, '--head', repo.G]).status, 2, 'no --files');
  assert.equal(e.run(['go', '--head', repo.G, '--files', FILES]).status, 2, 'no --lane');
  assert.equal(e.run(['bogus-verb']).status, 2, 'unknown verb');
  assert.deepEqual(e.rows(), []);
});

test('T2: check-go on the go head prints GO HELD and exits 0', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const r = checkGo(e, repo.G);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO HELD/);
});

test('T3: check-go on another head prints NO GO and exits 1', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const other = repo.edit('card.mjs', 12, 'other');
  const r = checkGo(e, other);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.equal(checkGo(makeEnv(repo), repo.G).status, 1, 'a store with no row at all: NO GO');
});

test('T4: a go by a session that does not hold re-program exits 4 and writes nothing', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['go', '--lane', LANE, '--head', repo.G, '--files', FILES], 'other');
  assert.equal(r.status, 4, r.out);
  assert.match(r.out, /re-program/);
  assert.deepEqual(e.rows(), []);
});

// ---------- T5, T6: kept heads (V7.10) ----------

test('T5: a merge-only head prints GO KEPT v7.10 and writes a go-kept row that names its anchor', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  const H1 = repo.mergeMain();
  const r = checkGo(e, H1);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT v7\.10/);
  const kept = e.rowsOf('go-kept');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].row.head, H1);
  assert.equal(kept[0].row.lane, LANE);
  assert.equal(kept[0].row.facts.via, 'v7.10');
  assert.equal(kept[0].row.facts.previous, repo.G);
  assert.equal(kept[0].row.facts.anchor, e.rowsOf('go')[0].name, 'the anchor is the file name of the go row');
  assert.deepEqual(kept[0].row.files, ['card.mjs', 'card.test.mjs'], 'the files of the go row are kept for the next check');
  const again = checkGo(e, H1);
  assert.equal(again.status, 0);
  assert.match(again.out, /GO KEPT/);
  assert.equal(e.rowsOf('go-kept').length, 1, 'a second check writes no second row');
});

test('T6a: GO, merge, merge: both heads are kept, also when only the last one is checked', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep(); const H1 = repo.mergeMain();
  repo.mainStep(); const H2 = repo.mergeMain();
  const r = checkGo(e, H2);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT v7\.10/);
  const heads = e.rowsOf('go-kept').map((x) => x.row.head).sort();
  assert.deepEqual(heads, [H1, H2].sort(), 'both merges have a go-kept row');
  assert.equal(checkGo(e, H1).status, 0);
  const h2 = e.rowsOf('go-kept').find((x) => x.row.head === H2).row;
  assert.equal(h2.facts.previous, H1, 'the second merge is checked against the first kept head');
});

// ---------- T6g-T6j: the local fork/main is not trusted (card prflow-one-tap, seat ruling 12-17) ----------
// Any session can move refs/remotes/fork/main, so V7.10 against it proves nothing. Before check-go writes a row it compares the ref with the
// remote's main (git ls-remote). Seam SEAT_FACTS_LSREMOTE (read only with SEAT_FACTS_ALLOW_ENV=1): MATCH, ERROR or a 40-hex sha. makeEnv sets MATCH.

test('T6g: a merge head is not kept when the remote main cannot be read, and no row is written', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  const H1 = repo.mergeMain();
  const r = checkGo(e, H1, LANE, { SEAT_FACTS_LSREMOTE: 'ERROR' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /could not be checked against the remote/);
  assert.deepEqual(e.rowsOf('go-kept'), [], 'a network error fails closed: nothing is kept');
});

test('T6h: a merge head is not kept when refs/remotes/fork/main is not the remote main, and no row is written', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  const H1 = repo.mergeMain();
  const r = checkGo(e, H1, LANE, { SEAT_FACTS_LSREMOTE: 'f'.repeat(40) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /is not the remote main/);
  assert.match(r.out, /git fetch fork/);
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

test('T6i: a merge head is kept when the remote main equals the local fork/main', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  const H1 = repo.mergeMain();
  const local = git(repo.dir, 'rev-parse', 'refs/remotes/fork/main');
  const r = checkGo(e, H1, LANE, { SEAT_FACTS_LSREMOTE: local });
  assert.equal(r.status, 0, r.out);
  assert.equal(e.rowsOf('go-kept').length, 1);
});

test('T6j: remoteMainTruth asks the fixed CCv3 URL for a CCv3 checkout, the fork URL (https github.com only) for another repo, and fails closed', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const sha = 'a'.repeat(40);
  const fake = (out, status = 0) => { const calls = []; const fn = (cmd, args) => { calls.push([cmd, ...args]); return { status, stdout: out, stderr: '' }; }; fn.calls = calls; return fn; };
  const ccv3 = fake(`${sha}\n`);
  const own = m.remoteMainTruth(path.resolve(HERE, '..', '..'), {}, ccv3);
  assert.deepEqual({ ok: own.ok, sha: own.sha }, { ok: true, sha });
  assert.ok(ccv3.calls.some((c) => c.includes(CCV3_API)), 'a CCv3 checkout asks the GitHub API of the fixed repo, never the fork remote URL, which a session can set');
  const other = makeRepo();
  git(other.dir, 'remote', 'add', 'fork', 'https://github.com/acme/app.git');
  const app = fake(`${sha}\trefs/heads/main\n`);
  assert.equal(m.remoteMainTruth(other.dir, {}, app).ok, true);
  assert.ok(app.calls.some((c) => c.includes('https://github.com/acme/app.git')));
  git(other.dir, 'remote', 'set-url', 'fork', path.join(other.dir, 'elsewhere'));
  const local = m.remoteMainTruth(other.dir, {}, fake(`${sha}\trefs/heads/main\n`));
  assert.equal(local.ok, false, 'a local path as the fork remote is not a proof');
  assert.match(local.why, /github\.com/);
  git(other.dir, 'remote', 'set-url', 'fork', 'https://github.com/acme/app.git');
  assert.equal(m.remoteMainTruth(other.dir, {}, fake('', 128)).ok, false, 'a failed ls-remote fails closed');
  assert.equal(m.remoteMainTruth(other.dir, {}, fake('not a sha\n')).ok, false, 'an unreadable answer fails closed');
});

/** A stand-in for spawnSync that answers every call with one stdout and records the calls and their options. */
function fakeRun(out, status = 0, stderr = '') {
  const fn = (cmd, args, options) => { fn.calls.push([cmd, ...args]); fn.opts.push(options); return { status, stdout: out, stderr }; };
  fn.calls = []; fn.opts = [];
  return fn;
}
const SHA_A = 'a'.repeat(40);
const CCV3_API = 'https://api.github.com/repos/Rev4nchist/Continuous-Claude-v3/git/ref/heads/main';
const withForkUrl = (url) => { const r = makeRepo(); git(r.dir, 'remote', 'add', 'fork', url); return r; };

test('T6k: the SEAT_FACTS_LSREMOTE seam counts only with a scratch store dir; with none (or the real store) the network is asked (aegis 12-17)', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const r = withForkUrl('https://github.com/acme/app.git');
  const noDir = fakeRun(`${SHA_A}\trefs/heads/main\n`);
  const a = m.remoteMainTruth(r.dir, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_LSREMOTE: 'MATCH' }, noDir);
  assert.equal(noDir.calls.length, 1, 'no SEAT_FACTS_DIR: MATCH is ignored and ls-remote runs');
  assert.deepEqual({ ok: a.ok, sha: a.sha }, { ok: true, sha: SHA_A });
  const realDir = fakeRun(`${SHA_A}\trefs/heads/main\n`);
  m.remoteMainTruth(r.dir, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_LSREMOTE: 'MATCH', SEAT_FACTS_DIR: path.join(os.homedir(), '.claude', 'state', 'seat-facts', 'rows') }, realDir);
  assert.equal(realDir.calls.length, 1, 'the real store dir is no scratch store');
  const scratch = fakeRun(`${SHA_A}\trefs/heads/main\n`);
  assert.equal(m.remoteMainTruth(r.dir, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_LSREMOTE: 'MATCH', SEAT_FACTS_DIR: makeTempDir('seat-facts-scratch-') }, scratch).sha, 'MATCH');
  assert.equal(scratch.calls.length, 0, 'a scratch store dir keeps the seam');
});

test('T6l: ls-remote runs with git config isolated: no GIT_CONFIG_* or GIT_DIR from the environment, no prompt, and a cwd outside the checkout (aegis 12-17)', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const r = withForkUrl('https://github.com/acme/app.git');
  const f = fakeRun(`${SHA_A}\trefs/heads/main\n`);
  m.remoteMainTruth(r.dir, { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.C:/evil.insteadOf', GIT_CONFIG_VALUE_0: 'https://github.com/', GIT_DIR: 'C:/evil' }, f);
  const o = f.opts[0];
  assert.equal(o.env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(o.env.GIT_CONFIG_GLOBAL, os.devNull);
  assert.equal(o.env.GIT_TERMINAL_PROMPT, '0');
  for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_DIR']) assert.equal(k in o.env, false, `${k} is removed`);
  assert.notEqual(path.resolve(o.cwd), path.resolve(r.dir), 'the repo config (insteadOf) is out of reach');
  assert.equal(o.env.GIT_CEILING_DIRECTORIES, path.dirname(o.cwd), 'git never looks above the fresh folder for a repository (a .git in TEMP)');
  assert.notEqual(path.resolve(o.cwd), path.resolve(os.tmpdir()), 'a fresh folder, not TEMP itself');
});

test('T6q: a CCv3 head is proved by a node child that asks the GitHub API: absolute node, fresh folder, no node, proxy, CA or git variable', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const r = withForkUrl('https://github.com/evil/ccv3.git');
  const f = fakeRun(`${SHA_A}\n`);
  const env = { ...process.env, NODE_OPTIONS: '--require C:/evil.js', NODE_EXTRA_CA_CERTS: 'C:/evil.pem', HTTPS_PROXY: 'http://evil:1', https_proxy: 'http://evil:1', SSL_CERT_FILE: 'C:/evil.pem', GIT_DIR: 'C:/evil' };
  const t = m.remoteMainTruth(r.dir, env, f, r.dir);
  assert.deepEqual({ ok: t.ok, sha: t.sha }, { ok: true, sha: SHA_A });
  assert.equal(f.calls[0][0], process.execPath, 'the node that runs this script, by absolute path (no PATH lookup)');
  assert.ok(f.calls[0].includes(CCV3_API));
  const o = f.opts[0];
  for (const k of ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'https_proxy', 'SSL_CERT_FILE', 'GIT_DIR']) assert.equal(k in o.env, false, `${k} is removed`);
  assert.notEqual(path.resolve(o.cwd), path.resolve(r.dir));
  assert.equal(m.remoteMainTruth(r.dir, {}, fakeRun('', 1), r.dir).ok, false, 'a failed request fails closed');
  assert.equal(m.remoteMainTruth(r.dir, {}, fakeRun('<html>not a sha</html>\n'), r.dir).ok, false, 'an unreadable answer fails closed');
});

test('T6r: a PASS go-kept row whose anchor go row is a FAIL row gives NO GO', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const repo = makeRepo(); const e = makeEnv(repo);
  const anchor = m.writeRow({ kind: 'go', lane: LANE, head: repo.G, files: ['card.mjs', 'card.test.mjs'], result: 'FAIL', facts: {}, writer: 'test' }, { env: e.env() });
  repo.mainStep();
  const H1 = repo.mergeMain();
  m.writeRow({ kind: 'go-kept', lane: LANE, head: H1, files: ['card.mjs', 'card.test.mjs'], result: 'PASS', facts: { via: 'v7.10', previous: repo.G, anchor: anchor.name, forkMain: repo.A }, writer: 'test' }, { env: e.env() });
  const r = checkGo(e, H1);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
});

test('T6m: an ssh or slash-ended github.com fork URL of a non-CCv3 repo is asked as the https URL', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  for (const [url, want] of [['git@github.com:acme/app.git', 'https://github.com/acme/app.git'], ['https://github.com/acme/app/', 'https://github.com/acme/app']]) {
    const r = withForkUrl(url);
    const f = fakeRun(`${SHA_A}\trefs/heads/main\n`);
    assert.equal(m.remoteMainTruth(r.dir, {}, f).ok, true, url);
    assert.ok(f.calls.some((c) => c.includes(want)), `${url} is asked as ${want}`);
  }
});

test('T6n: GO HELD, a kept head and a next commit need no network; only a new merge does, and it is kept once the remote answers', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '12']);
  const OFFLINE = { SEAT_FACTS_LSREMOTE: 'ERROR' };
  assert.equal(checkGo(e, repo.G, LANE, OFFLINE).status, 0, 'GO HELD: no network');
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}extra1\nextra2\nextra3\n`);
  const N = commit(repo.dir, 'next');
  assert.equal(checkGo(e, N, LANE, OFFLINE).status, 0, 'a next commit never reads fork/main: no network');
  repo.mainStep();
  const H1 = repo.mergeMain();
  const off = checkGo(e, H1, LANE, OFFLINE);
  assert.equal(off.status, 1, 'a new merge needs the remote proof');
  assert.match(off.out, /could not be checked against the remote/);
  assert.equal(checkGo(e, H1).status, 0, 'with the remote answering (MATCH) it is kept');
  assert.equal(checkGo(e, H1, LANE, OFFLINE).status, 0, 'a head that already has its go-kept row needs no network');
});

test('T6o: a go row whose result is FAIL never anchors GO HELD', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const repo = makeRepo(); const e = makeEnv(repo);
  m.writeRow({ kind: 'go', lane: LANE, head: repo.G, files: ['card.mjs', 'card.test.mjs'], result: 'FAIL', facts: {}, writer: 'test' }, { env: e.env() });
  const r = checkGo(e, repo.G);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
});

test('T6p: for a CCv3 checkout the fork remote URL (a setting a session can change) is never asked', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const r = withForkUrl('https://github.com/evil/ccv3.git');
  const f = fakeRun(`${SHA_A}\n`);
  assert.equal(m.remoteMainTruth(r.dir, {}, f, r.dir).ok, true, 'the temp repo stands in as the CCv3 checkout (ownRoot)');
  assert.ok(f.calls.some((c) => c.includes(CCV3_API)), 'the fixed repo is asked');
  assert.ok(!f.calls.some((c) => c.some((w) => String(w).includes('evil'))), 'the hostile fork URL is not');
});

// ---------- T6s-T6x: final aegis and critic round (prflow-one-tap) ----------

test('T6s: checkGo judges a merge against the sha the remote proof covered, not against the ref', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  const H1 = repo.mergeMain();
  const local = git(repo.dir, 'rev-parse', 'refs/remotes/fork/main');
  const seen = [];
  const spy = (args) => { seen.push(args); return { exitCode: 0, lines: [] }; };
  const r = m.checkGo({ lane: LANE, head: H1, cwd: repo.dir, env: e.env(), v710: spy });
  assert.equal(r.exitCode, 0, r.lines.join('\n'));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].forkMain, local, 'the proven sha is handed to the check');
});

test('T6t: a merge with no local fork/main ref stops before v710Check runs and writes no row', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  const H1 = repo.mergeMain();
  git(repo.dir, 'update-ref', '-d', 'refs/remotes/fork/main');
  let called = 0;
  assert.throws(() => m.checkGo({ lane: LANE, head: H1, cwd: repo.dir, env: e.env(), v710: () => { called += 1; return { exitCode: 0, lines: [] }; } }), /fork\/main/);
  assert.equal(called, 0, 'the check never reads a ref that was missing at the proof');
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

test('T6u: a second clone of CCv3 is a CCv3 checkout: the fixed API is asked, never its fork URL', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const origin = makeRepo();
  const cloneDir = makeTempDir('seat-facts-clone-');
  git(cloneDir, 'clone', '-q', '--no-hardlinks', origin.dir, 'c2');
  const c2 = path.join(cloneDir, 'c2');
  git(c2, 'remote', 'add', 'fork', 'https://github.com/parcadei/Continuous-Claude-v3');
  const f = fakeRun(`${SHA_A}\n`);
  assert.equal(m.remoteMainTruth(c2, {}, f, origin.dir).ok, true);
  assert.ok(f.calls.some((c) => c.includes(CCV3_API)), 'same root commit as the CCv3 checkout: the fixed API');
  assert.ok(!f.calls.some((c) => c.some((w) => String(w).includes('parcadei'))), 'the fork URL is never asked');
  const stranger = makeTempDir('seat-facts-stranger-');
  git(stranger, 'init', '-q', '-b', 'main');
  write(stranger, 'u.txt', `${Math.random()}\n`);
  commit(stranger, 'unrelated root');
  git(stranger, 'remote', 'add', 'fork', 'https://github.com/acme/app.git');
  const g = fakeRun(`${SHA_A}\trefs/heads/main\n`);
  assert.equal(m.remoteMainTruth(stranger, {}, g, origin.dir).ok, true);
  assert.ok(g.calls.some((c) => c.includes('https://github.com/acme/app.git')), 'an unrelated repo still asks its own fork URL');
});

test('T6v: the git path for another repo drops proxy and CA variables and its folder is removed; the API path leaves only SystemRoot and windir', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  const r = withForkUrl('https://github.com/acme/app.git');
  const f = fakeRun(`${SHA_A}\trefs/heads/main\n`);
  m.remoteMainTruth(r.dir, { ...process.env, HTTPS_PROXY: 'http://evil:1', https_proxy: 'http://evil:1', ALL_PROXY: 'http://evil:1', SSL_CERT_FILE: 'C:/evil.pem', SSL_CERT_DIR: 'C:/evil', CURL_CA_BUNDLE: 'C:/evil.pem' }, f);
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE']) assert.equal(k in f.opts[0].env, false, `${k} is removed`);
  assert.equal(f.opts[0].env.GCM_INTERACTIVE, 'never');
  assert.equal(f.opts[0].timeout, 30000);
  assert.equal(existsSync(f.opts[0].cwd), false, 'the fresh folder is removed');
  const own = fakeRun(`${SHA_A}\n`);
  m.remoteMainTruth(r.dir, { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0', PATH: 'C:/evil' }, own, r.dir);
  assert.ok(Object.keys(own.opts[0].env).every((k) => /^(SystemRoot|windir)$/i.test(k)), `only SystemRoot and windir reach the node child: ${Object.keys(own.opts[0].env)}`);
  assert.equal(existsSync(own.opts[0].cwd), false);
});

test('T6w: the GitHub API child exits non-zero on a refused connection and on a bad URL, and names the HTTP status in the why text', async () => {
  const m = await import(pathToFileURL(SCRIPT).href);
  assert.equal(typeof m.FETCH_MAIN_JS, 'string', 'FETCH_MAIN_JS is exported so a test can run it');
  for (const arg of ['https://127.0.0.1:1/', 'not a url']) {
    const r = spawnSync(process.execPath, ['-e', m.FETCH_MAIN_JS, arg], { encoding: 'utf8', timeout: 30_000, env: { SystemRoot: process.env.SystemRoot ?? '' } });
    assert.notEqual(r.status, 0, `${arg}: fails closed`);
  }
  const r = withForkUrl('https://github.com/acme/app.git');
  const why = m.remoteMainTruth(r.dir, {}, fakeRun('', 1, 'HTTP 403'), r.dir);
  assert.equal(why.ok, false);
  assert.match(why.why, /HTTP 403/, 'a rate limit is not told as offline');
});

test('T6b: GO, merge, style commit: exit 1 with the cause, and nothing is kept', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep(); const H1 = repo.mergeMain();
  assert.equal(checkGo(e, H1).status, 0);
  const S = repo.edit('card.mjs', 11, 'style');
  const r = checkGo(e, S);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /not a merge|no next files/i);
  assert.equal(e.rowsOf('go-kept').filter((x) => x.row.head === S).length, 0);
});

test('T6c: a merge whose card files changed in the merge is not kept (V7.10 check 1 fails)', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep();
  git(repo.dir, 'merge', '-q', '--no-ff', '--no-commit', 'refs/remotes/fork/main');
  write(repo.dir, 'card.mjs', lines(10, 'sneaky'));
  git(repo.dir, 'add', '-A'); git(repo.dir, 'commit', '-q', '-m', 'merge with a card edit');
  const H = git(repo.dir, 'rev-parse', 'HEAD');
  const r = checkGo(e, H);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /V7\.10/);
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

// ---------- T7: a named next commit ----------

test('T7a: a named next commit inside its files and line limit prints GO KEPT next-commit', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '12']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}extra1\nextra2\nextra3\n`);
  const N = commit(repo.dir, 'next');
  const r = checkGo(e, N);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT next-commit/);
  const kept = e.rowsOf('go-kept');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].row.facts.via, 'next-commit');
  assert.equal(kept[0].row.facts.previous, repo.G);
  const goRow = e.rowsOf('go')[0].row;
  assert.deepEqual(goRow.facts.nextFiles, ['card.mjs']);
  assert.equal(goRow.facts.nextMaxLines, 12);
});

test('T7b: a next commit that touches one more file exits 1 and names the file', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}more\n`);
  write(repo.dir, 'card.test.mjs', `${lines(10, 't')}more\n`);
  const N = commit(repo.dir, 'two files');
  const r = checkGo(e, N);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /card\.test\.mjs/);
  assert.match(r.out, /outside the named next files/i);
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

test('T7c: a next commit one line over the limit exits 1; at the limit it is kept', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '3']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}a\nb\nc\nd\n`);
  const over = commit(repo.dir, 'four lines');
  const r = checkGo(e, over);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /over the line limit/i);
  git(repo.dir, 'reset', '-q', '--hard', repo.G);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}a\nb\nc\n`);
  const at = commit(repo.dir, 'three lines');
  assert.equal(checkGo(e, at).status, 0, 'exactly at the limit is kept');
});

test('T7d: two commits after the go head exit 1 with the cause', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const first = commit(repo.dir, 'first');
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\ntwo\n`);
  const second = commit(repo.dir, 'second');
  const r = checkGo(e, second);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /allows one next commit/i);
  assert.deepEqual(e.rowsOf('go-kept').map((x) => x.row.head), [first], 'the first commit is kept, the second is not');
});

test('T7e: a go row with no next files keeps no next commit (the default)', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const goRow = e.rowsOf('go')[0].row;
  assert.deepEqual(goRow.facts.nextFiles ?? [], []);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N = commit(repo.dir, 'child');
  const r = checkGo(e, N);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no next files/i);
});

test('T7f: a --next-files with no --next-max-lines is refused with exit 2', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = go(e, repo.G, ['--next-files', 'card.mjs']);
  assert.equal(r.status, 2, r.out);
  assert.deepEqual(e.rows(), []);
});

test('T7g: a next commit is kept from a kept head too (GO, merge, next commit)', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '5']);
  repo.mainStep(); const H1 = repo.mergeMain();
  assert.equal(checkGo(e, H1).status, 0);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N = commit(repo.dir, 'after the merge');
  const r = checkGo(e, N);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT next-commit/);
  assert.equal(e.rowsOf('go-kept').find((x) => x.row.head === N).row.facts.previous, H1);
});

// ---------- T8: control plane and critical files ----------

test('T8a: a control-plane or critical file in --next-files is refused with exit 3 and writes nothing', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  // From config-stricter on: on no config list. The code list of the review router (TRUST_BOUNDARY) holds them, and the band reads that list too.
  // "X.TEST.mjs" is no test file for the band, so it is none here.
  for (const f of ['scripts/github/pre-pr.mjs', '.claude/hooks/src/my-guard.ts', 'scripts/github/review-router.mjs', 'scripts/github/config-stricter.mjs', 'scripts/github/lib/cli-run2.mjs', 'scripts/github/ship-ask.mjs', 'scripts/github/land-decision.mjs', '.github/workflows/x.yml', 'Scripts\\GitHub\\ship-ask.mjs', 'scripts/github/lib/X.TEST.mjs']) {
    const r = go(e, repo.G, ['--next-files', f, '--next-max-lines', '5']);
    assert.equal(r.status, 3, `${f}: ${r.out}`);
    assert.match(r.out, /--allow-control-plane/);
  }
  assert.deepEqual(e.rows(), []);
  const free = go(e, repo.G, ['--next-files', 'scripts/github/lib/cli-run2.test.mjs', '--next-max-lines', '5']);
  assert.equal(free.status, 0, `a test file of the list is free, as in the band: ${free.out}`);
});

test('T8b: with --allow-control-plane the go row is written and says so', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = go(e, repo.G, ['--next-files', 'scripts/github/pre-pr.mjs', '--next-max-lines', '5', '--allow-control-plane']);
  assert.equal(r.status, 0, r.out);
  const row = e.rowsOf('go')[0].row;
  assert.equal(row.facts.allowControlPlane, true);
  assert.deepEqual(row.facts.nextFiles, ['scripts/github/pre-pr.mjs']);
});

test('T8c: a next commit never covers a control-plane file, even when the go row allowed it', () => {
  for (const f of ['scripts/github/pre-pr.mjs', 'scripts/github/ship-ask.mjs']) { // the second one only through the code list of the review router
    const repo = makeRepo(); const e = makeEnv(repo);
    go(e, repo.G, ['--next-files', f, '--next-max-lines', '5', '--allow-control-plane']);
    write(repo.dir, f, 'one\n');
    const N = commit(repo.dir, `touch ${f}`);
    const r = checkGo(e, N);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /control-plane|critical/i);
    assert.deepEqual(e.rowsOf('go-kept'), []);
  }
});

// ---------- T9: verify ----------

test('T9a: verify passes a pristine store and fails a hand-edited row, naming the file', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  assert.equal(e.run(['verify']).status, 0);
  const name = e.rows()[0];
  const file = path.join(e.store, name);
  const row = JSON.parse(readFileSync(file, 'utf8'));
  for (const edit of [(r) => { r.head = `${'0'.repeat(40)}`; }, (r) => { r.kind = 'note'; }, (r) => { r.files = ['other.mjs']; }, (r) => { r.facts.sessionId = 'forged'; }, (r) => { r.digest = 'f'.repeat(64); }]) {
    const copy = JSON.parse(JSON.stringify(row));
    edit(copy);
    writeFileSync(file, `${JSON.stringify(copy, null, 2)}\n`);
    const r = e.run(['verify']);
    assert.equal(r.status, 1, r.out);
    assert.ok(r.out.includes(name), 'verify names the bad file');
  }
  writeFileSync(file, `${JSON.stringify(row, null, 2)}\n`);
  assert.equal(e.run(['verify']).status, 0, 'restored row passes again');
});

test('T9b: a torn or empty row file fails verify, and read skips it without a throw', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  writeFileSync(path.join(e.store, '0000-torn.json'), '{"kind":"go","lane"');
  writeFileSync(path.join(e.store, '0001-empty.json'), '');
  const v = e.run(['verify']);
  assert.equal(v.status, 1, v.out);
  assert.match(v.out, /0000-torn\.json/);
  assert.match(v.out, /0001-empty\.json/);
  const r = e.run(['read', '--json']);
  assert.equal(r.status, 0, r.out);
  assert.equal(JSON.parse(r.stdout).length, 1, 'read lists the one good row');
});

test('T9c: check-go does not trust a go row whose digest fails', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const file = path.join(e.store, e.rows()[0]);
  const row = JSON.parse(readFileSync(file, 'utf8'));
  row.files = ['anything.mjs'];
  writeFileSync(file, `${JSON.stringify(row, null, 2)}\n`);
  const r = checkGo(e, repo.G);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /digest/i);
});

// ---------- T10: two writers ----------

test('T10: two writers write thirty rows each at the same time: sixty rows, every one passes verify, no temp file', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  mkdirSync(e.store, { recursive: true });
  const code = [
    `import { writeRow } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};`,
    'const who = process.argv[1];',
    'for (let i = 0; i < 30; i += 1) writeRow({ kind: "probe", lane: "race", head: "a".repeat(40), files: [], result: "PASS", facts: { who, i }, writer: who });',
  ].join('\n');
  const spawnWriter = (who) => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code, who], { env: e.env(), stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('error', reject);
    c.on('close', (status) => (status === 0 ? resolve() : reject(new Error(`writer ${who} exit ${status}: ${err}`))));
  });
  await Promise.all([spawnWriter('A'), spawnWriter('B')]);
  assert.equal(e.rows().length, 60);
  assert.deepEqual(e.tmpLeft(), []);
  const seen = new Set(e.rows().map((n) => `${e.readRow(n).facts.who}${e.readRow(n).facts.i}`));
  assert.equal(seen.size, 60, 'every (writer, index) pair is there once');
  const v = e.run(['verify']);
  assert.equal(v.status, 0, v.out);
  assert.match(v.out, /60/);
});

// ---------- extras ----------

test('E1: the seams do nothing without SEAT_FACTS_ALLOW_ENV=1: read uses the default store under the home folder', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const home = makeTempDir('seat-facts-home-');
  const r = spawnSync(process.execPath, [SCRIPT, 'read', '--json'], { cwd: repo.dir, encoding: 'utf8', env: { ...e.env(), SEAT_FACTS_ALLOW_ENV: '', HOME: home, USERPROFILE: home } });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(JSON.parse(r.stdout), [], 'the temp store was ignored; the default store under the empty home has no row');
  const r2 = spawnSync(process.execPath, [SCRIPT, 'read', '--json'], { cwd: repo.dir, encoding: 'utf8', env: { ...e.env(), SEAT_FACTS_ALLOW_ENV: 'yes', HOME: home, USERPROFILE: home } });
  assert.deepEqual(JSON.parse(r2.stdout), [], 'only the exact value 1 turns the seams on');
});

test('E1b: the default store is <home>/.claude/state/seat-facts/rows', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  // With no SEAT_FACTS_DIR the stand-ins do not count (S1), so the holder comes from this home's own lane CLI and the real session id.
  const h = fakeHome();
  const env = { ...e.env(), SEAT_FACTS_DIR: '', HOME: h.home, USERPROFILE: h.home, CLAUDE_CODE_SESSION_ID: HOLDER };
  const r = spawnSync(process.execPath, [SCRIPT, 'go', '--lane', LANE, '--head', repo.G, '--files', FILES], { cwd: repo.dir, encoding: 'utf8', env });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(rowCount(h.rows), 1);
});

test('E2: the exported writeRow refuses a bad result, a bad head and a missing kind, and writes nothing', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const mod = await import(`${pathToFileURL(SCRIPT).href}?e2`);
  const saved = { ...process.env };
  Object.assign(process.env, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: e.store });
  try {
    const base = { kind: 'probe', lane: 'x', head: 'a'.repeat(40), files: [], result: 'PASS', facts: {}, writer: 'w' };
    assert.throws(() => mod.writeRow({ ...base, result: 'MAYBE' }), /result/);
    assert.throws(() => mod.writeRow({ ...base, head: 'abc' }), /head/);
    assert.throws(() => mod.writeRow({ ...base, kind: '' }), /kind/);
    assert.deepEqual(e.rows(), []);
    const ok = mod.writeRow(base);
    assert.ok(ok.name.endsWith('.json'));
    assert.equal(mod.verifyRow(e.readRow(ok.name)).ok, true);
  } finally {
    for (const k of ['SEAT_FACTS_ALLOW_ENV', 'SEAT_FACTS_DIR']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('E3: a go row of another lane does not hold this lane', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const r = checkGo(e, repo.G, 'coord-other');
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
});

test('E4: read filters by kind, lane and head, and prints rows as JSON with --json', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep(); const H1 = repo.mergeMain();
  checkGo(e, H1);
  const all = JSON.parse(e.run(['read', '--json']).stdout);
  assert.equal(all.length, 2);
  assert.deepEqual(JSON.parse(e.run(['read', '--json', '--kind', 'go-kept']).stdout).map((r) => r.head), [H1]);
  assert.deepEqual(JSON.parse(e.run(['read', '--json', '--head', repo.G]).stdout).map((r) => r.kind), ['go']);
  assert.deepEqual(JSON.parse(e.run(['read', '--json', '--lane', 'nope']).stdout), []);
  const text = e.run(['read']);
  assert.equal(text.status, 0);
  assert.match(text.out, /go-kept/);
});

test('E5: check-go never calls the lane CLI (no lane, note or message), and go calls only board and whoami', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const calls = readFileSync(e.log, 'utf8').trim().split('\n');
  assert.ok(calls.every((c) => /^(board --json|whoami)\b/.test(c)), `read verbs only: ${calls.join(' | ')}`);
  writeFileSync(e.log, '');
  repo.mainStep(); const H1 = repo.mergeMain();
  assert.equal(checkGo(e, H1).status, 0);
  assert.equal(checkGo(e, repo.G).status, 0);
  assert.equal(readFileSync(e.log, 'utf8'), '', 'check-go made no lane CLI call');
});

test('E7: the files of a go row are stored exactly: trimmed, de-duplicated, in the order given', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, 'docs/a b.md', 'doc\n');
  const H = commit(repo.dir, 'a file name with a space');
  const r = e.run(['go', '--lane', LANE, '--head', H, '--files', ' card.test.mjs, card.mjs ,card.mjs,docs/a b.md']);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(e.rowsOf('go')[0].row.files, ['card.test.mjs', 'card.mjs', 'docs/a b.md']);
});

test('E9: a go row at a head that is not an ancestor of the checked head keeps nothing', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  git(repo.dir, 'checkout', '-q', '-b', 'elsewhere', repo.A);
  write(repo.dir, 'elsewhere.txt', 'x\n');
  const X = commit(repo.dir, 'elsewhere');
  const r = checkGo(e, X);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /no go row of/i, 'the cause says no row is on the line of the head');
});

test('E10: the file header says a digest catches drift and typing errors, not forgery', () => {
  assert.ok(existsSync(SCRIPT), 'seat-facts.mjs exists');
  assert.match(readFileSync(SCRIPT, 'utf8').slice(0, 4000), /drift and typing errors, not forgery/i);
});

// ---------- seat read notes 16:26 CST: one next commit per go row, and a direct go-kept row needs its anchor ----------

test('T7h: one next-commit keep per go row: a second next commit on top of a kept one is NO GO', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N1 = commit(repo.dir, 'first next');
  const first = checkGo(e, N1);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /GO KEPT next-commit/);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\ntwo\n`);
  const N2 = commit(repo.dir, 'second next');
  const r = checkGo(e, N2);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /the go row allows one next commit/);
  assert.equal(e.rowsOf('go-kept').filter((x) => x.row.head === N2).length, 0, 'no row for the second commit');
  assert.equal(e.rowsOf('go-kept').length, 1, 'only the first next commit is kept');
});

test('T7i: a merge of main on top of the kept next commit is kept, and a next commit after that merge is still NO GO', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N1 = commit(repo.dir, 'first next');
  assert.equal(checkGo(e, N1).status, 0);
  repo.mainStep(); const H = repo.mergeMain();
  const merged = checkGo(e, H);
  assert.equal(merged.status, 0, merged.out);
  assert.match(merged.out, /GO KEPT v7\.10/);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\ntwo\n`);
  const N3 = commit(repo.dir, 'next after the merge');
  const r = checkGo(e, N3);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /the go row allows one next commit/);
});

test('T7j: a new go row (the seat names another next commit) starts a new allowance', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N1 = commit(repo.dir, 'first next');
  assert.equal(checkGo(e, N1).status, 0);
  assert.equal(go(e, N1, ['--next-files', 'card.mjs', '--next-max-lines', '50']).status, 0, 'the seat records a new GO at the kept head');
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\ntwo\n`);
  const N2 = commit(repo.dir, 'second next, after a new GO');
  const r = checkGo(e, N2);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT next-commit/);
});

test('T5b: a direct go-kept row needs its anchor: with the go row edited, check-go on the kept head is NO GO', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep(); const H1 = repo.mergeMain();
  assert.equal(checkGo(e, H1).status, 0);
  const goName = e.rowsOf('go')[0].name;
  const file = path.join(e.store, goName);
  const row = JSON.parse(readFileSync(file, 'utf8'));
  row.files = ['changed.mjs'];
  writeFileSync(file, `${JSON.stringify(row, null, 2)}\n`);
  const r = checkGo(e, H1);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /NO GO/);
  assert.match(r.out, /anchor/i);
});

test('T5c: a direct go-kept row whose anchor is missing, or belongs to another lane, is NO GO', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const goName = e.rowsOf('go')[0].name;
  const X = repo.edit('card.mjs', 11, 'x-head');
  const Y = repo.edit('card.mjs', 12, 'y-head');
  const mod = await import(`${pathToFileURL(SCRIPT).href}?t5c`);
  const saved = { ...process.env };
  Object.assign(process.env, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: e.store });
  try {
    const base = { kind: 'go-kept', head: X, files: ['card.mjs'], result: 'PASS', writer: 'w' };
    mod.writeRow({ ...base, lane: LANE, facts: { via: 'v7.10', previous: repo.G, anchor: 'no-such-row.json' } });
    mod.writeRow({ ...base, lane: 'coord-other-lane', head: Y, facts: { via: 'v7.10', previous: repo.G, anchor: goName } });
  } finally {
    for (const k of ['SEAT_FACTS_ALLOW_ENV', 'SEAT_FACTS_DIR']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  const missing = checkGo(e, X);
  assert.equal(missing.status, 1, missing.out);
  assert.match(missing.out, /NO GO/);
  assert.match(missing.out, /anchor/i);
  const crossLane = checkGo(e, Y, 'coord-other-lane');
  assert.equal(crossLane.status, 1, crossLane.out);
  assert.match(crossLane.out, /anchor/i);
});

test('E11: the header says the store is cooperative and that writeRow does not test the holder', () => {
  const head = readFileSync(SCRIPT, 'utf8').slice(0, 5000);
  assert.match(head, /cooperative/i);
  assert.match(head, /writeRow[^.]*does not test the holder/i);
});

// ---------- critic pass on daf62411, seat ruling 16:35 CST: items 1 to 4 ----------

/** A repo whose go head P holds a control-plane file scripts/github/pre-pr.mjs. */
function repoWithControlFile() {
  const repo = makeRepo();
  write(repo.dir, 'scripts/github/pre-pr.mjs', lines(5, 'p'));
  const P = commit(repo.dir, 'control file');
  return { repo, P };
}

/** Writes a row through the exported writeRow in this process (store and seams set only for the call). */
async function writeRowHere(e, row, tag) {
  const mod = await import(`${pathToFileURL(SCRIPT).href}?${tag}`);
  const saved = { ...process.env };
  Object.assign(process.env, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: e.store });
  try { return mod.writeRow(row); } finally {
    for (const k of ['SEAT_FACTS_ALLOW_ENV', 'SEAT_FACTS_DIR']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test('C1: a rename of a control-plane file to a named next file is NO GO (renames are not detected)', () => {
  const { repo, P } = repoWithControlFile(); const e = makeEnv(repo);
  assert.equal(go(e, P, ['--next-files', 'renamed.mjs', '--next-max-lines', '50', '--files', `${FILES},scripts/github/pre-pr.mjs`]).status, 0);
  git(repo.dir, 'mv', 'scripts/github/pre-pr.mjs', 'renamed.mjs');
  const N = commit(repo.dir, 'rename a control-plane file');
  const r = checkGo(e, N);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /control-plane|critical/i);
  assert.match(r.out, /pre-pr\.mjs/);
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

test('C2a: a late go-kept row at an older head never overrides a re-GO', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  repo.mainStep(); const H1 = repo.mergeMain();
  repo.mainStep(); const H2 = repo.mergeMain();
  assert.equal(go(e, H2).status, 0, 're-GO at H2 with no next files');
  assert.equal(checkGo(e, H1).status, 0, 'a late check of the older head writes the newest row');
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N = commit(repo.dir, 'next after the re-GO');
  const r = checkGo(e, N);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /no next files/i);
});

test('C2b: a go row that sits only on a second parent does not block the valid row on the first-parent line', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const M = repo.mainStep();
  // go refuses a head with no change against main, so the row on the second parent is written directly.
  await writeRowHere(e, { kind: 'go', lane: LANE, head: M, files: ['card.mjs'], result: 'PASS', facts: {}, writer: 'w' }, 'c2b');
  const H = repo.mergeMain();
  const r = checkGo(e, H);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT v7\.10/);
  assert.equal(e.rowsOf('go-kept')[0].row.facts.previous, repo.G);
});

test('C2c: a row whose head is not in this checkout (lost by gc) does not stop the lane', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  await writeRowHere(e, { kind: 'go', lane: LANE, head: 'e'.repeat(40), files: ['card.mjs'], result: 'PASS', facts: {}, writer: 'w' }, 'c2c');
  repo.mainStep(); const H1 = repo.mergeMain();
  const r = checkGo(e, H1);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT v7\.10/);
});

test('C3: the answer does not depend on the order of the checks: GO, next commit, merge, checked on the merge alone', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N = commit(repo.dir, 'next');
  repo.mainStep(); const H = repo.mergeMain();
  const r = checkGo(e, H);
  assert.equal(r.status, 0, r.out);
  const vias = e.rowsOf('go-kept').map((x) => `${x.row.head === N ? 'N' : 'H'}:${x.row.facts.via}`).sort();
  assert.deepEqual(vias, ['H:v7.10', 'N:next-commit']);
  assert.equal(checkGo(e, N).status, 0);
});

test('C3b: two next commits checked together keep the first and refuse the second, in either order of checks', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\n`);
  const N1 = commit(repo.dir, 'first');
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}one\ntwo\n`);
  const N2 = commit(repo.dir, 'second');
  const r = checkGo(e, N2);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /allows one next commit/);
  assert.deepEqual(e.rowsOf('go-kept').map((x) => x.row.head), [N1], 'the first one is kept, the second is not');
  assert.equal(checkGo(e, N1).status, 0);
});

test('C4a: a merge after a kept next commit on a file outside --files is kept (v710 gets files plus next files)', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'extra.mjs', '--next-max-lines', '50']);
  write(repo.dir, 'extra.mjs', lines(3, 'x'));
  const N = commit(repo.dir, 'add the next file');
  assert.equal(checkGo(e, N).status, 0);
  repo.mainStep(); const H = repo.mergeMain();
  const r = checkGo(e, H);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT v7\.10/);
});

test('C4b: a git error inside v710Check (no fork/main ref) exits 2, not NO GO', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep(); const H = repo.mergeMain();
  git(repo.dir, 'update-ref', '-d', 'refs/remotes/fork/main');
  const r = checkGo(e, H);
  assert.equal(r.status, 2, r.out);
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

test('C4c: a row whose facts hold an undefined value still verifies (the digest is of the stored JSON)', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const { name } = await writeRowHere(e, { kind: 'probe', lane: 'x', head: 'a'.repeat(40), files: [], result: 'PASS', facts: { gone: undefined, kept: 1 }, writer: 'w' }, 'c4c');
  assert.equal(e.run(['verify']).status, 0, e.run(['verify']).out);
  assert.deepEqual(e.readRow(name).facts, { kept: 1 });
});

test('C4d: a failed rename leaves no temp file and throws', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  mkdirSync(e.store, { recursive: true });
  const mod = await import(`${pathToFileURL(SCRIPT).href}?c4d`);
  const saved = { ...process.env };
  Object.assign(process.env, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: e.store });
  try {
    let calls = 0;
    const renameFn = () => { calls += 1; throw new Error('EPERM simulated'); };
    assert.throws(() => mod.writeRow({ kind: 'probe', lane: 'x', head: 'a'.repeat(40), files: [], result: 'PASS', facts: {}, writer: 'w' }, { renameFn }), /EPERM simulated/);
    assert.ok(calls > 1, 'the rename is tried more than once');
  } finally {
    for (const k of ['SEAT_FACTS_ALLOW_ENV', 'SEAT_FACTS_DIR']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  assert.deepEqual(readdirSync(e.store), [], 'no temp file is left');
});

test('C4e: a next commit never covers review-router.config.json, seat-facts.mjs or v710-check.mjs; the go verb needs the flag for them', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  for (const f of ['scripts/coordination/seat-facts.mjs', 'scripts/coordination/v710-check.mjs', 'review-router.config.json']) {
    const refused = go(e, repo.G, ['--next-files', f, '--next-max-lines', '5']);
    assert.equal(refused.status, 3, `${f}: ${refused.out}`);
  }
  assert.deepEqual(e.rows(), []);
  assert.equal(go(e, repo.G, ['--next-files', 'scripts/coordination/seat-facts.mjs', '--next-max-lines', '50', '--allow-control-plane']).status, 0);
  write(repo.dir, 'scripts/coordination/seat-facts.mjs', 'changed\n');
  const N = commit(repo.dir, 'touch seat-facts');
  const r = checkGo(e, N);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /seat-facts\.mjs/);
  assert.deepEqual(e.rowsOf('go-kept'), []);
});

test('C4f: a control-plane file that is only in matrix.control_plane (not in checkpoint.critical) is refused as a next file', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = go(e, repo.G, ['--next-files', 'scripts/github/pr-checkpoint.mjs', '--next-max-lines', '5']);
  assert.equal(r.status, 3, r.out);
});

test('C4g: an unknown head is NO GO with the cause from the exported checkGo (the CLI exits 2 before it)', async () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const mod = await import(`${pathToFileURL(SCRIPT).href}?c4g`);
  const saved = { ...process.env };
  Object.assign(process.env, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: e.store });
  try {
    const r = mod.checkGo({ lane: LANE, head: 'f'.repeat(40), cwd: repo.dir, env: process.env });
    assert.equal(r.exitCode, 1);
    assert.match(r.lines.join('\n'), /not a commit in this checkout/);
  } finally {
    for (const k of ['SEAT_FACTS_ALLOW_ENV', 'SEAT_FACTS_DIR']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

// ---------- aegis pass on daf62411 / 9188473b, added to the same ruling ----------

test('A1: a next-commit allowance used on another branch does not count on this one (the used row must be on the head\'s first-parent line)', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G, ['--next-files', 'card.mjs', '--next-max-lines', '50']);
  git(repo.dir, 'checkout', '-q', '-b', 'alt', repo.G);
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}alt\n`);
  const alt = commit(repo.dir, 'alt next');
  assert.equal(checkGo(e, alt).status, 0, 'kept on the alt branch');
  git(repo.dir, 'checkout', '-q', 'work');
  write(repo.dir, 'card.mjs', `${lines(10, 'c')}work\n`);
  const work = commit(repo.dir, 'work next');
  const r = checkGo(e, work);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO KEPT next-commit/);
});

test('A2: git diff.relative true and a check-go run from a subfolder do not hide an edit of a control-plane file', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, 'sub/card.mjs', lines(5, 's'));
  const P = commit(repo.dir, 'sub file');
  assert.equal(go(e, P, ['--next-files', 'sub/card.mjs', '--next-max-lines', '50', '--files', `${FILES},sub/card.mjs`]).status, 0);
  write(repo.dir, 'scripts/github/pre-pr.mjs', lines(3, 'p'));
  const N = commit(repo.dir, 'edit a control file');
  git(repo.dir, 'config', 'diff.relative', 'true');
  const sub = path.join(repo.dir, 'sub');
  const r = spawnSync(process.execPath, [SCRIPT, 'check-go', '--lane', LANE, '--head', N], { cwd: sub, encoding: 'utf8', env: e.env() });
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.match(`${r.stdout}${r.stderr}`, /pre-pr\.mjs/);
});

test('A3: the control-plane match ignores letter case and backslashes in --next-files', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  for (const f of ['.claude/hooks/src/Foo-Guard.ts', 'Scripts/Github/Pre-PR.mjs', '.claude\\hooks\\src\\x-guard.ts']) {
    assert.equal(go(e, repo.G, ['--next-files', f, '--next-max-lines', '5']).status, 3, f);
  }
  assert.deepEqual(e.rows(), []);
});

test('A4: one deeply nested row is reported by verify as bad (exit 1, named), and read and check-go still work', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const deep = '['.repeat(20000) + ']'.repeat(20000);
  writeFileSync(path.join(e.store, '0000-deep.json'), `{"schema":1,"kind":"x","lane":"x","head":"${'a'.repeat(40)}","files":[],"result":"PASS","facts":{"d":${deep}},"writer":"w","at":"2026-11-28T00:00:00.000Z","script":"seat-facts.mjs","digest":"${'0'.repeat(64)}"}`);
  const v = e.run(['verify']);
  assert.equal(v.status, 1, v.out.slice(0, 300));
  assert.match(v.out, /0000-deep\.json/);
  assert.equal(e.run(['read', '--json']).status, 0);
  assert.equal(checkGo(e, repo.G).status, 0);
});

test('A5: a --files or --next-files value that starts with a colon (git pathspec magic) is refused with exit 2', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  assert.equal(e.run(['go', '--lane', LANE, '--head', repo.G, '--files', ':(exclude)card.mjs,card.test.mjs']).status, 2);
  assert.equal(e.run(['go', '--lane', LANE, '--head', repo.G, '--files', FILES, '--next-files', ':/card.mjs', '--next-max-lines', '5']).status, 2);
  assert.deepEqual(e.rows(), []);
});

test('A6: read and check-go print no terminal control characters from a row', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  const file = path.join(e.store, e.rows()[0]);
  const row = JSON.parse(readFileSync(file, 'utf8'));
  row.writer = 'evil\u001b[31mred\u0007';
  delete row.digest;
  // recompute the digest with the real module so the row passes verify
  return import(`${pathToFileURL(SCRIPT).href}?a6`).then((mod) => {
    const saved = { ...process.env };
    Object.assign(process.env, { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: e.store });
    try { mod.writeRow({ kind: 'go', lane: LANE, head: repo.G, files: row.files, result: 'PASS', facts: row.facts, writer: row.writer }); } finally {
      for (const k of ['SEAT_FACTS_ALLOW_ENV', 'SEAT_FACTS_DIR']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    }
    const r = e.run(['read']);
    assert.equal(r.status, 0, r.out);
    assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f]/.test(r.stdout), 'no control character in the read output');
    assert.match(r.stdout, /evil/);
  });
});

test('A7: a go-kept row records the fork/main sha it was checked against', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  go(e, repo.G);
  repo.mainStep(); const H = repo.mergeMain();
  assert.equal(checkGo(e, H).status, 0);
  assert.equal(e.rowsOf('go-kept')[0].row.facts.forkMain, git(repo.dir, 'rev-parse', 'refs/remotes/fork/main'));
});

// ---------- card seat-approval-checks, check 1: the file list of go is the card's real diff against fork/main ----------
//   F1 a list without one changed file is accepted            F2 a list with an unchanged file is accepted
//   F3 a deleted or renamed file drops out of the diff        F4 a backslash or ./ spelling refuses a right list
//   F5 main merged into the branch adds main's files          F6 no fork/main ref gives a pass
//   F7 a head with no change against main gets a row          F9 an old local fork/main refuses with no fetch hint
const goList = (e, head, files) => e.run(['go', '--lane', LANE, '--head', head, '--files', files]);
const refused = (e, r, status = 1) => {
  assert.equal(r.status, status, r.out);
  assert.deepEqual(e.rows(), [], 'nothing is written');
};

test('F1: go refuses a list that leaves out a changed file, and names it', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = goList(e, repo.G, 'card.mjs');
  refused(e, r);
  assert.match(r.out, /missing from --files: card\.test\.mjs/);
});

test('F2: go refuses a list with a file that did not change, and names it', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = goList(e, repo.G, `${FILES},base.txt`);
  refused(e, r);
  assert.match(r.out, /not in the card diff: base\.txt/);
});

test('F3: a renamed file needs both of its paths', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  git(repo.dir, 'mv', 'base.txt', 'moved.txt');
  const H = commit(repo.dir, 'move a main file');
  const r = goList(e, H, `${FILES},moved.txt`);
  refused(e, r);
  assert.match(r.out, /missing from --files: base\.txt/);
  assert.equal(goList(e, H, `${FILES},moved.txt,base.txt`).status, 0);
});

test('F4: a backslash or ./ spelling of a right list is accepted and stored with forward slashes', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, 'sub/x.mjs', 'x\n');
  const H = commit(repo.dir, 'sub file');
  const r = goList(e, H, './card.mjs,card.test.mjs,sub\\x.mjs');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(e.rowsOf('go')[0].row.files, ['card.mjs', 'card.test.mjs', 'sub/x.mjs']);
});

test('F5: after a merge of main the list is still the card files only', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  repo.mainStep(); const H = repo.mergeMain();
  const r = goList(e, H, FILES);
  assert.equal(r.status, 0, r.out);
});

test('F6: with no fork/main ref go exits 2 and writes no row', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  git(repo.dir, 'update-ref', '-d', 'refs/remotes/fork/main');
  const r = goList(e, repo.G, FILES);
  refused(e, r, 2);
  assert.match(r.out, /fork\/main/);
});

test('F7: a head with no change against fork/main gets no row', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = goList(e, repo.A, FILES);
  refused(e, r);
  assert.match(r.out, /no change against fork\/main/);
});

test('F9: a local fork/main older than the merged main refuses the list and says to fetch', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  repo.mainStep(); const H = repo.mergeMain();
  git(repo.dir, 'update-ref', 'refs/remotes/fork/main', repo.A);
  const r = goList(e, H, FILES);
  refused(e, r);
  assert.match(r.out, /git fetch fork main/);
});

test('F10: a changed submodule pointer is part of the list even when the repo sets diff.ignoreSubmodules', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  git(repo.dir, 'update-index', '--add', '--cacheinfo', `160000,${repo.G},vendor/sub`);
  git(repo.dir, 'commit', '-q', '-m', 'add a submodule pointer');
  const H = git(repo.dir, 'rev-parse', 'HEAD');
  git(repo.dir, 'config', 'diff.ignoreSubmodules', 'all');
  const r = goList(e, H, FILES);
  refused(e, r);
  assert.match(r.out, /missing from --files: vendor\/sub/);
});

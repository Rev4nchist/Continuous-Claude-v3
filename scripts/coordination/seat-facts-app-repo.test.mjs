// Tests for seat-facts.mjs go and check-go with --repo (card decision-gate-origin-repo-aware, part 3).
// Run: node --test scripts/coordination/seat-facts-app-repo.test.mjs
//
// Found on the factory-transfer-e2e scratch PR 2 (2026-12-09): a factory app PR has a head that is no commit in the CCv3 checkout, so
// `go` refuses it ("not a commit in this checkout") and the app PR gets no GO row and no land-word precheck. With --repo <folder> the head
// is read from that repo. The seat check (holder of re-program, read from the CCv3 board) does not change.
//
// Every test runs the real script as a child process in a temp store and two temp git repos: CCV (the checkout the script runs in) and APP
// (a factory app repo whose commits CCV does not have). Seams as in seat-facts.test.mjs (read only when SEAT_FACTS_ALLOW_ENV is "1").
//
// How it can fail, one row each:
//   A1 go --repo <app> with an app head is refused or writes no row                                  (today: unknown argument, exit 2)
//   A2 check-go --repo <app> cannot find the row of an app head after A1
//   A3 go with an app head and NO --repo is accepted (control, green today: the head is not in this checkout)
//   A4 --repo is read but the head is still looked up in the checkout (a CCV head with --repo <app> is accepted)
//   A5 a session that does not hold re-program writes a go row with --repo (the seat check was dropped)
//   A6 --repo names a folder that is no git repo: the command writes a row or crashes instead of a refusal
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'seat-facts.mjs');
const LANE = 'coord-demo';
const HOLDER = 'holder-uuid-0001';
const OTHER = 'other-uuid-0002';

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** A temp repo with two commits and a refs/remotes/fork/main ref at the first. Returns { dir, head }. */
function makeRepo(name) {
  const dir = makeTempDir(`seat-facts-${name}-`);
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'base.txt'), `${name}\n`);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'A');
  git(dir, 'update-ref', 'refs/remotes/fork/main', git(dir, 'rev-parse', 'HEAD'));
  writeFileSync(path.join(dir, 'card.mjs'), `${name} card\n`);
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'G');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}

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

/** The checkout the script runs in (CCV), a separate app repo (APP), a store and a runner. */
function world() {
  const ccv = makeRepo('ccv');
  const app = makeRepo('app');
  const root = makeTempDir('seat-facts-app-store-');
  const store = path.join(root, 'rows');
  const cli = stubLaneCli(root);
  const env = (who) => ({
    ...process.env, SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: store, SEAT_FACTS_LANE_CLI: cli,
    SEAT_FACTS_SESSION_ID: who === 'holder' ? HOLDER : OTHER, STUB_HOLDER_ID: HOLDER, STUB_LOG: path.join(root, 'stub.log'),
  });
  const run = (args, who = 'holder') => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ccv.dir, encoding: 'utf8', env: env(who), timeout: 60_000 });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const rows = () => (existsSync(store) ? readdirSync(store).filter((n) => n.endsWith('.json')) : []);
  const readRow = (name) => JSON.parse(readFileSync(path.join(store, name), 'utf8'));
  return { ccv, app, run, rows, readRow };
}

const FILES = 'card.mjs';
const goArgs = (head, extra = []) => ['go', '--lane', LANE, '--head', head, '--files', FILES, ...extra];

test('A1: go --repo <app> records a GO row for an app head that the CCv3 checkout does not have', () => {
  const w = world();
  const r = w.run(goArgs(w.app.head, ['--repo', w.app.dir]));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO recorded: coord-demo /);
  assert.equal(w.rows().length, 1);
  assert.equal(w.readRow(w.rows()[0]).head, w.app.head);
});

test('A2: check-go --repo <app> finds the row of that app head (GO HELD)', () => {
  const w = world();
  assert.equal(w.run(goArgs(w.app.head, ['--repo', w.app.dir])).status, 0);
  const r = w.run(['check-go', '--lane', LANE, '--head', w.app.head, '--repo', w.app.dir]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /GO HELD coord-demo /);
});

test('A3: go with an app head and no --repo is still refused: the head is not in this checkout (control)', () => {
  const w = world();
  const r = w.run(goArgs(w.app.head));
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /not a commit in this checkout/);
  assert.equal(w.rows().length, 0);
});

test('A4: with --repo <app> a head of the CCv3 checkout that the app repo lacks is refused, and no row is written', () => {
  const w = world();
  const r = w.run(goArgs(w.ccv.head, ['--repo', w.app.dir]));
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /not a commit in this checkout|not a commit in /);
  assert.equal(w.rows().length, 0);
});

test('A5: a session that does not hold re-program still gets exit 4 with --repo, and writes no row', () => {
  const w = world();
  const r = w.run(goArgs(w.app.head, ['--repo', w.app.dir]), 'other');
  assert.equal(r.status, 4, r.out);
  assert.equal(w.rows().length, 0);
});

test('A6: --repo naming a folder that is no git repo is refused with a message, and no row is written', () => {
  const w = world();
  const notRepo = makeTempDir('seat-facts-notrepo-');
  const r = w.run(goArgs(w.app.head, ['--repo', notRepo]));
  assert.notEqual(r.status, 0, r.out);
  assert.equal(w.rows().length, 0);
  assert.doesNotMatch(r.out, /GO recorded/);
});

test('F8: go --repo compares the list with the fork/main of the app repo (control of card seat-approval-checks)', () => {
  const w = world();
  const bad = w.run(['go', '--lane', LANE, '--head', w.app.head, '--files', 'card.mjs,base.txt', '--repo', w.app.dir]);
  assert.equal(bad.status, 1, bad.out);
  assert.equal(w.rows().length, 0);
});

// repo-from-folder.test.mjs (card repo-from-folder, part A): ship-ask land and review-router take the repo from the FOLDER they run in.
// The factory check (.claudedocs/e2e-factory-new-project-check/99-results.md, rows a3, c3a, c3c) showed a land ask and a review route in an app folder
// reading the CCv3 PR with the same number: a SILENT wrong target. A run inside the CCv3 checkout keeps its default (lib/repo-of-folder.test.mjs RF2).
// How it can fail, and the row that catches it:
//   ship-ask land in an app folder asks review-status about the CCv3 repo     -> RF7
//   ship-ask land in a folder with no git or no remote goes on instead of a loud stop -> RF8
//   review-router takes the CCv3 default when --repo and the env are not set    -> RF9, RF10
//   the order of --repo, GITHUB_REPOSITORY and the folder is wrong              -> RF9
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const SHIP_ASK = path.join(HERE, 'ship-ask.mjs');
const ROUTER = path.join(HERE, 'review-router.mjs');
const HEAD = 'a'.repeat(40);

const temp = (name) => mkdtempSync(path.join(os.tmpdir(), `${name}-`));
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
const appFolder = (remoteUrl) => {
  const dir = temp('rff-app');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  if (remoteUrl) git(dir, 'remote', 'add', 'origin', remoteUrl);
  mkdirSync(path.join(dir, '.claude', 'cache', 'pre-pr'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'cache', 'pre-pr', 'pathway.json'), JSON.stringify({ head: HEAD, pathway: 'none', decided_by: 'dave' }));
  return dir;
};

/** Runs `ship-ask land` in `cwd` with a fake review-status that records its arguments. */
function land(cwd) {
  const scratch = temp('rff-land');
  const record = path.join(scratch, 'argv.json');
  const fake = path.join(scratch, 'fake-status.mjs');
  const body = { pr: 7, head: HEAD, ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [] };
  writeFileSync(fake, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2))); process.stdout.write(${JSON.stringify(JSON.stringify(body))});`);
  const env = { ...process.env, SHIP_ASK_TEST: '1', SHIP_ASK_STATUS_SCRIPT: fake, CCV3_DECISIONS_FILE: path.join(scratch, 'decisions.json') };
  const r = spawnSync(process.execPath, [SHIP_ASK, 'land', '--pr', '7', '--json'], { cwd, encoding: 'utf8', env });
  return { ...r, argv: existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : null };
}

test('RF7 ship-ask land in an app folder asks review-status about the repo of the folder (breaks if the CCv3 default is passed)', () => {
  const r = land(appFolder('https://github.com/acme/app-one.git'));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.argv, 'review-status ran');
  assert.equal(r.argv[r.argv.indexOf('--repo') + 1], 'acme/app-one');
});

test('RF8 ship-ask land in a folder with no git or no remote stops loudly, names --repo and asks nobody (breaks if the CCv3 default or the script root is used)', () => {
  for (const cwd of [temp('rff-nogit'), appFolder(null)]) {
    const r = land(cwd);
    assert.notEqual(r.status, 0, 'a non-zero exit');
    assert.match(r.stderr, /--repo/);
    assert.equal(r.argv, null, 'review-status never ran');
  }
});

test('RF9 review-router reads the repo in this order: --repo, GITHUB_REPOSITORY, the folder (breaks if the order changes or the folder is skipped)', async () => {
  const { repoFromArgs } = await import(pathToFileURL(ROUTER).href);
  assert.equal(typeof repoFromArgs, 'function', 'review-router.mjs exports repoFromArgs(args, env, cwd)');
  const app = appFolder('https://github.com/acme/app-one.git');
  assert.equal(repoFromArgs(['7', '--repo', 'x/named'], { GITHUB_REPOSITORY: 'y/env' }, app), 'x/named');
  assert.equal(repoFromArgs(['7'], { GITHUB_REPOSITORY: 'y/env' }, app), 'y/env');
  assert.equal(repoFromArgs(['7'], {}, app), 'acme/app-one');
});

test('RF10 review-router in a folder with no git or no remote stops loudly and names --repo (breaks if the CCv3 default is used)', async () => {
  const { repoFromArgs } = await import(pathToFileURL(ROUTER).href);
  assert.equal(typeof repoFromArgs, 'function');
  assert.throws(() => repoFromArgs(['7'], {}, temp('rff-nogit')), /--repo/);
  assert.throws(() => repoFromArgs(['7'], {}, appFolder(null)), /--repo/);
});

// repo-from-folder.test.mjs (card repo-from-folder, part A): ship-ask land takes the repo from the FOLDER it runs in. review-router.mjs stays out of the
// engine band set's import closure (scripts/eval/review-eval/engine-version.test.mjs): it keeps --repo, GITHUB_REPOSITORY, the CCv3 default; a caller in an app folder passes --repo.
// The factory check (.claudedocs/e2e-factory-new-project-check/99-results.md, rows a3, c3a, c3c) showed a land ask and a review route in an app folder
// reading the CCv3 PR with the same number: a SILENT wrong target. A run inside the CCv3 checkout keeps its default (lib/repo-of-folder.test.mjs RF2).
// How it can fail, and the row that catches it:
//   ship-ask land in an app folder asks review-status about the CCv3 repo     -> RF7
//   ship-ask land in a folder with no git or no remote goes on instead of a loud stop -> RF8
//   --repo in another case of a name makes another decision key                  -> RF9
//   the land key does not name the app repo                                      -> RF10
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HERE = import.meta.dirname;
const SHIP_ASK = path.join(HERE, 'ship-ask.mjs');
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
function land(cwd, extra = []) {
  const scratch = temp('rff-land');
  const record = path.join(scratch, 'argv.json');
  const fake = path.join(scratch, 'fake-status.mjs');
  const body = { pr: 7, head: HEAD, ready: true, reasons: [], mergeable_state: 'clean', unresolved: 0, isDraft: false, prState: 'open', labels: [] };
  writeFileSync(fake, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(record)}, JSON.stringify(process.argv.slice(2))); process.stdout.write(${JSON.stringify(JSON.stringify(body))});`);
  const env = { ...process.env, SHIP_ASK_TEST: '1', SHIP_ASK_STATUS_SCRIPT: fake, CCV3_DECISIONS_FILE: path.join(scratch, 'decisions.json') };
  const r = spawnSync(process.execPath, [SHIP_ASK, 'land', '--pr', '7', ...extra, '--json'], { cwd, encoding: 'utf8', env });
  const store = path.join(scratch, 'decisions.json');
  return { ...r, argv: existsSync(record) ? JSON.parse(readFileSync(record, 'utf8')) : null, store: existsSync(store) ? readFileSync(store, 'utf8') : '' };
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


test('RF9 --repo in another case of the CCv3 name makes the CCv3 key, and an app repo makes one lowercase key (breaks if the key keeps the typed case)', () => {
  const same = land(appFolder('https://github.com/acme/app-one.git'), ['--repo', 'REV4NCHIST/CONTINUOUS-CLAUDE-V3']);
  assert.equal(same.status, 0, same.stderr);
  assert.ok(same.store.includes('Rev4nchist/Continuous-Claude-v3#7'), 'the CCv3 default key');
  assert.ok(!same.store.includes('REV4NCHIST'), 'the typed case is not in a key');
  const app = land(appFolder('https://github.com/acme/app-one.git'), ['--repo', 'Acme/App-One']);
  assert.equal(app.status, 0, app.stderr);
  assert.ok(app.store.includes('acme/app-one#7'), 'one lowercase app key');
  assert.ok(!app.store.includes('Acme/App-One'), 'the typed case is not in a key');
});

test('RF12 a pathway record of the folder feeds the land ask of the CCv3 repo only, never an app repo (breaks if the record is matched by head alone)', () => {
  // The record carries a head and no repo. The same head can stand in the CCv3 repo and in an app repo (a copy or a fork), so the record may speak for the CCv3 target only.
  const app = land(appFolder('https://github.com/acme/app-one.git'));
  assert.equal(app.status, 0, app.stderr);
  assert.doesNotMatch(app.stdout, /recorded by dave/, 'an app land ask must not carry the CCv3 pathway record');
  const ccv3 = land(appFolder('https://github.com/acme/app-one.git'), ['--repo', 'Rev4nchist/Continuous-Claude-v3']);
  assert.equal(ccv3.status, 0, ccv3.stderr);
  assert.match(ccv3.stdout, /recorded by dave/, 'the CCv3 target keeps its record');
});

test('RF10 the land ask of an app folder asks review-status about the lowercase repo and keys the tap by it (breaks if the folder repo keeps its case or is not in the key)', () => {
  const r = land(appFolder('https://github.com/Acme/App-One.git'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.argv[r.argv.indexOf('--repo') + 1], 'acme/app-one');
  assert.ok(r.store.includes('acme/app-one#7'), 'the key names the app repo');
});

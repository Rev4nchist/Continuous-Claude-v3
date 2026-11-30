// repo-of-folder.test.mjs (card repo-from-folder, part A). The repo a ship or review tool reads comes from the FOLDER, never from the CCv3 default.
// How it can fail, and the row that catches it:
//   an app folder gets the CCv3 repo (the silent wrong target of the factory check)                  -> RF1
//   a CCv3 worktree stops getting the CCv3 default (a run inside CCv3 changes)                        -> RF2
//   two remotes with no push target are guessed instead of stopped                                    -> RF3
//   a folder with no remote, or no git, gets the CCv3 default instead of a loud stop naming --repo    -> RF4, RF5
//   a remote that is not on github.com is read as an owner/name                                       -> RF6
//   a link to the CCv3 clone is read as another folder (the paths differ as text)                      -> RF11
// Every folder is a scratch git folder in the temp dir. No network: a remote is only a URL in the config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const LIB = path.resolve(import.meta.dirname, 'repo-of-folder.mjs');
const load = () => import(pathToFileURL(LIB).href);
const DEFAULT = 'acme/ccv3-default';

const temp = (name) => mkdtempSync(path.join(os.tmpdir(), `${name}-`));
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const repoWith = (name, remotes = {}) => {
  const dir = temp(name);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  for (const [remote, url] of Object.entries(remotes)) git(dir, 'remote', 'add', remote, url);
  return dir;
};

test('RF1 an app folder takes owner/name from its own remote, not the CCv3 default (breaks if the default is returned for every folder)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3', { fork: 'https://github.com/acme/ccv3-default.git' });
  const app = repoWith('rf-app', { origin: 'https://github.com/Acme/App-One.git' });
  assert.equal(repoOfFolder(app, { ccv3Root: ccv3, defaultRepo: DEFAULT }), 'acme/app-one');
  const scp = repoWith('rf-app-ssh', { origin: 'git@github.com:acme/app-two.git' });
  assert.equal(repoOfFolder(scp, { ccv3Root: ccv3, defaultRepo: DEFAULT }), 'acme/app-two');
});

test('RF2 the CCv3 clone and a worktree of it keep the CCv3 default, whatever their remotes say (breaks if the common dir is not compared)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3', { origin: 'https://github.com/someone/else.git' });
  const wt = path.join(temp('rf-wt-parent'), 'wt');
  git(ccv3, 'worktree', 'add', '-q', '-b', 'side', wt);
  mkdirSync(path.join(wt, 'sub'), { recursive: true });
  assert.equal(repoOfFolder(ccv3, { ccv3Root: ccv3, defaultRepo: DEFAULT }), DEFAULT);
  assert.equal(repoOfFolder(wt, { ccv3Root: ccv3, defaultRepo: DEFAULT }), DEFAULT);
  assert.equal(repoOfFolder(path.join(wt, 'sub'), { ccv3Root: ccv3, defaultRepo: DEFAULT }), DEFAULT);
});

test('RF3 two remotes and no push target stop loudly and name --repo (breaks if the first remote is taken)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3');
  const app = repoWith('rf-two', { origin: 'https://github.com/acme/up.git', mine: 'https://github.com/me/fork.git' });
  assert.throws(() => repoOfFolder(app, { ccv3Root: ccv3, defaultRepo: DEFAULT }), /--repo/);
});

test('RF4 a git folder with no remote stops loudly and names --repo (breaks if it falls back to the CCv3 default)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3');
  const app = repoWith('rf-noremote');
  assert.throws(() => repoOfFolder(app, { ccv3Root: ccv3, defaultRepo: DEFAULT }), /--repo/);
});

test('RF5 a folder that is not a git folder stops loudly and names --repo (breaks if the script root is used)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3');
  assert.throws(() => repoOfFolder(temp('rf-nogit'), { ccv3Root: ccv3, defaultRepo: DEFAULT }), /--repo/);
});

test('RF6 a remote that is not on github.com is no owner/name: a loud stop (breaks if any URL tail is read as a repo)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3');
  const app = repoWith('rf-gitlab', { origin: 'https://gitlab.com/acme/app.git' });
  assert.throws(() => repoOfFolder(app, { ccv3Root: ccv3, defaultRepo: DEFAULT }), /--repo/);
});

test('RF11 a link to the CCv3 clone keeps the CCv3 default (breaks if the git common dirs are compared as text, not as files)', async () => {
  const { repoOfFolder } = await load();
  const ccv3 = repoWith('rf-ccv3', { origin: 'https://github.com/someone/else.git' });
  const link = path.join(temp('rf-link-parent'), 'link');
  symlinkSync(ccv3, link, 'junction');
  assert.equal(repoOfFolder(link, { ccv3Root: ccv3, defaultRepo: DEFAULT }), DEFAULT);
});

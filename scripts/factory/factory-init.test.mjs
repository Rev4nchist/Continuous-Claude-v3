// Tests for scripts/factory/factory-init.mjs (card factory-repo-config, part B): one init step that sets a new app repo's config.
// Every row builds a scratch git repo in the OS temp folder. Nothing touches the network, GitHub, the lane board or the live registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planInit, applyInit, FILES } from './factory-init.mjs';
import { bandOf } from '../github/review-router.mjs';
import { appGatesOf } from '../github/pre-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'factory-init.mjs');
const REPO_ROOT = path.resolve(HERE, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-init-'));
let n = 0;

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
/** A scratch app repo: one commit on main, a package.json with a test script. */
function scratchRepo(extra = {}) {
  const dir = path.join(tmp, `app${n += 1}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'scratch@example.invalid');
  git(dir, 'config', 'user.name', 'scratch');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'scratch-app', scripts: { test: 'node --test' }, ...extra }, null, 2));
  fs.writeFileSync(path.join(dir, 'README.md'), '# scratch\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
const cli = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', windowsHide: true, ...opts });
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => !String(f).startsWith('.git')).sort().join('\n');

test('FI1: a dry run (the default) writes nothing and prints the plan, the files and each step that needs Dave', () => {
  const dir = scratchRepo();
  const before = snapshot(dir);
  const r = cli(['--repo', dir, '--name', 'rev4nchist/scratch-app']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(snapshot(dir), before, 'the dry run wrote a file');
  assert.equal(git(dir, 'status', '--porcelain'), '');
  for (const f of FILES) assert.ok(r.stdout.includes(f), `the plan names ${f}`);
  assert.match(r.stdout, /DRY RUN/);
  assert.match(r.stdout, /needs Dave's tap/);
  assert.match(r.stdout, /gh api .*branches\/main\/protection/);
  assert.match(r.stdout, /project register/);
  assert.match(r.stdout, /land-pr\.ps1 .*-Repo rev4nchist\/scratch-app/);
});

test('FI2: --apply writes the config, the commit hook, the CI files and the ignore lines, and sets core.hooksPath in the target repo only', () => {
  const dir = scratchRepo();
  const r = cli(['--repo', dir, '--name', 'rev4nchist/scratch-app', '--apply']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const f of FILES) assert.ok(fs.existsSync(path.join(dir, f)), `${f} was not written`);
  assert.equal(git(dir, 'config', '--local', 'core.hooksPath'), '.githooks');
  const hook = fs.readFileSync(path.join(dir, '.githooks', 'pre-commit'), 'utf8');
  assert.match(hook, /^#!\/bin\/sh/);
  assert.match(hook, /gitleaks/);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.claude\/cache\/$/m);
  const ci = fs.readFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /pull_request/);
  assert.match(ci, /node --test/);
  assert.match(fs.readFileSync(path.join(dir, '.github', 'workflows', 'gitleaks.yml'), 'utf8'), /gitleaks/);
});

test('FI3: the written config is valid for pre-pr app mode and routes a first PR: a migration is CRITICAL, a README is LOW, a workflow file is not LOW', () => {
  const dir = scratchRepo();
  assert.equal(cli(['--repo', dir, '--name', 'rev4nchist/scratch-app', '--apply']).status, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'review-router.config.json'), 'utf8'));
  const { gates, problems } = appGatesOf(cfg);
  assert.deepEqual(problems, []);
  assert.ok(gates.length >= 1, 'at least one app gate');
  assert.deepEqual(gates.map((g) => [g.cmd, g.args]), [['node', ['--test']]]);
  assert.equal(bandOf(['db/migrations/001_init.sql'], cfg).band, 'CRITICAL');
  assert.equal(bandOf(['README.md'], cfg).band, 'LOW');
  assert.notEqual(bandOf(['.github/workflows/ci.yml'], cfg).band, 'LOW');
  assert.equal(cfg.pre_pr.summary_mode, 'fail');
});

test('FI4: a second --apply changes nothing; a file that exists and differs is kept unless --force', () => {
  const dir = scratchRepo();
  assert.equal(cli(['--repo', dir, '--apply']).status, 0);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'factory init');
  const again = cli(['--repo', dir, '--apply']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(git(dir, 'status', '--porcelain'), '', 'a second apply changed a file');
  assert.match(again.stdout, /unchanged/);
  const hookFile = path.join(dir, '.githooks', 'pre-commit');
  fs.writeFileSync(hookFile, '#!/bin/sh\n# my own hook\n');
  const kept = cli(['--repo', dir, '--apply']);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.match(kept.stdout, /kept .*pre-commit.*differs/);
  assert.match(fs.readFileSync(hookFile, 'utf8'), /my own hook/);
  assert.equal(cli(['--repo', dir, '--apply', '--force']).status, 0);
  assert.match(fs.readFileSync(hookFile, 'utf8'), /gitleaks/);
});

test('FI5: the CCv3 repo, a folder that is not a git repo and the home folder are refused with exit 1 and no write', () => {
  const notGit = path.join(tmp, 'plain');
  fs.mkdirSync(notGit, { recursive: true });
  const cases = [[REPO_ROOT, /CCv3/], [notGit, /not a git repo/], [os.homedir(), /home folder|not a git repo/]];
  for (const [target, why] of cases) {
    const r = cli(['--repo', target, '--apply']);
    assert.equal(r.status, 1, `${target}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout + r.stderr, why);
  }
  assert.equal(fs.existsSync(path.join(notGit, 'review-router.config.json')), false);
});

test('FI6: apply runs git config only. The steps for Dave (gh, lane.mjs register, a review install) are printed and never run', () => {
  const dir = scratchRepo();
  const plan = planInit({ root: dir, name: 'rev4nchist/scratch-app' });
  assert.ok(plan.printOnly.length >= 4, 'branch rule, register, land flags and the review install are printed');
  for (const p of plan.printOnly) assert.ok(p.dave === true && typeof p.command === 'string', `${p.id} is marked for Dave's tap`);
  const calls = [];
  const runner = (cwd, ...args) => { calls.push(args); return { status: 0, stdout: '', stderr: '' }; };
  applyInit(plan, { git: runner, force: false });
  const verbs = [...new Set(calls.map((a) => a[0]))];
  assert.ok(verbs.every((v) => ['config', 'rev-parse'].includes(v)), `git verbs used: ${verbs.join(', ')}`);
  assert.ok(!calls.some((a) => /gh|lane|greptile|coderabbit/i.test(a.join(' '))), 'a Dave step was run');
});

test('FI7: no step names CodeRabbit for an app repo, and the review routing line says Greptile with a tap per review', () => {
  const dir = scratchRepo();
  const out = cli(['--repo', dir, '--name', 'rev4nchist/scratch-app']).stdout;
  assert.match(out, /Greptile/);
  assert.match(out, /tap per review/);
  assert.doesNotMatch(out.replace(/never CodeRabbit/gi, ''), /coderabbit/i);
  const plan = planInit({ root: dir, name: 'rev4nchist/scratch-app' });
  for (const w of plan.writes) assert.doesNotMatch(w.content, /\.coderabbit|coderabbitai/i, `${w.path} names CodeRabbit`);
});

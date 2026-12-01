// Card compact-reload-trim, item 3: every CCv3 worktree denies the Vercel connector through .claude/settings.local.json.
// The deny removes the Vercel tool names from the context (measured: 287 names to 0, about 6.9K tokens).
// L1 to L4 test the writer. L5 runs a real `git worktree add` in a temp repo with the real post-checkout hook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const SCRIPT = join(HERE, 'local-settings.mjs');
const HOOK = join(REPO, '.githooks', 'post-checkout');
const DENY = 'mcp__claude_ai_Vercel';

const tmp = (name) => mkdtempSync(join(tmpdir(), `${name}-`));
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
const settingsOf = (dir) => JSON.parse(readFileSync(join(dir, '.claude', 'settings.local.json'), 'utf8'));
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

test('L1: --apply on a folder with no settings file creates it with the Vercel deny', () => {
  const dir = tmp('ls-l1');
  const r = run(['--apply', '--dir', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(settingsOf(dir).permissions.deny, [DENY]);
});

test('L2: --apply keeps every other key and deny entry, and a second run adds nothing', () => {
  const dir = tmp('ls-l2');
  mkdirSync(join(dir, '.claude'));
  const before = { env: { A: '1' }, permissions: { allow: ['Read'], deny: ['Bash(rm:*)'] } };
  writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify(before));
  assert.equal(run(['--apply', '--dir', dir]).status, 0);
  const once = settingsOf(dir);
  assert.deepEqual(once.env, { A: '1' });
  assert.deepEqual(once.permissions.allow, ['Read']);
  assert.deepEqual(once.permissions.deny, ['Bash(rm:*)', DENY]);
  assert.equal(run(['--apply', '--dir', dir]).status, 0);
  assert.deepEqual(settingsOf(dir), once);
});

test('L3: --check exits 1 while the deny is missing and 0 once it is there', () => {
  const dir = tmp('ls-l3');
  assert.equal(run(['--check', '--dir', dir]).status, 1);
  run(['--apply', '--dir', dir]);
  assert.equal(run(['--check', '--dir', dir]).status, 0);
});

test('L4: an existing file that is not valid JSON is refused and left as it was', () => {
  const dir = tmp('ls-l4');
  mkdirSync(join(dir, '.claude'));
  const file = join(dir, '.claude', 'settings.local.json');
  writeFileSync(file, '{ not json');
  const r = run(['--apply', '--dir', dir]);
  assert.equal(r.status, 2);
  assert.equal(readFileSync(file, 'utf8'), '{ not json');
});

test('L5: git worktree add runs the real post-checkout hook and writes the deny; a plain branch switch does not', () => {
  const repo = tmp('ls-l5');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@example.invalid']);
  git(repo, ['config', 'user.name', 'T']);
  mkdirSync(join(repo, 'scripts', 'worktree'), { recursive: true });
  mkdirSync(join(repo, '.githooks'), { recursive: true });
  copyFileSync(SCRIPT, join(repo, 'scripts', 'worktree', 'local-settings.mjs'));
  copyFileSync(HOOK, join(repo, '.githooks', 'post-checkout'));
  writeFileSync(join(repo, 'a.txt'), 'a');
  git(repo, ['config', 'core.hooksPath', join(repo, '.githooks')]);
  git(repo, ['add', 'a.txt', 'scripts']);
  git(repo, ['add', '--chmod=+x', '.githooks/post-checkout']);
  assert.equal(git(repo, ['commit', '-q', '-m', 'init', '--no-verify']).status, 0);
  const wt = join(repo, '.claude', 'worktrees', 'w1');
  const add = git(repo, ['worktree', 'add', '-q', '-b', 'b1', wt]);
  assert.equal(add.status, 0, add.stderr);
  assert.ok(existsSync(join(wt, '.claude', 'settings.local.json')), 'worktree add must write the settings file');
  assert.deepEqual(settingsOf(wt).permissions.deny, [DENY]);
  git(repo, ['checkout', '-q', '-b', 'b2']);
  assert.equal(existsSync(join(repo, '.claude', 'settings.local.json')), false, 'a branch switch in the primary must not write');
});

test('L6: --all-worktrees acts on the primary and its .claude/worktrees folders, and skips a worktree outside that folder', () => {
  const repo = tmp('ls-l6');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 't@example.invalid']);
  git(repo, ['config', 'user.name', 'T']);
  writeFileSync(join(repo, 'a.txt'), 'a');
  git(repo, ['add', 'a.txt']);
  assert.equal(git(repo, ['commit', '-q', '-m', 'init', '--no-verify']).status, 0);
  const inside = join(repo, '.claude', 'worktrees', 'in1');
  const outside = join(tmp('ls-l6-out'), 'other');
  assert.equal(git(repo, ['worktree', 'add', '-q', '-b', 'in1', inside]).status, 0);
  assert.equal(git(repo, ['worktree', 'add', '-q', '-b', 'out1', outside]).status, 0);
  const r = run(['--apply', '--all-worktrees', '--dir', repo]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(repo, '.claude', 'settings.local.json')), 'the primary is included');
  assert.ok(existsSync(join(inside, '.claude', 'settings.local.json')), 'a folder under .claude/worktrees is included');
  assert.equal(existsSync(join(outside, '.claude', 'settings.local.json')), false, 'a worktree outside .claude/worktrees is skipped');
});

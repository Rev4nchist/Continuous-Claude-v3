/** The repositories and helpers that the v710 test files share (card faster-test-runs: the tests are split in three files). Not a test file. */
import { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GIT } from './test-git.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));

export const TWENTY = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);

export const SRC = '.claude/hooks/src/h.ts';

export const DIST = '.claude/hooks/dist/h.mjs';

export const BUILD = '.claude/hooks/dist/.build-inputs.json';

// Card coord-tests-slowdown: every test started from the same 7 git calls (about 70 ms each). The start repository is built once and copied.
export const gitIn = (dir, ...args) => execFileSync(GIT, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.autocrlf=false', '-c', 'core.fileMode=false', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();

export const putIn = (dir, rel, lines) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), `${lines.join('\n')}\n`); };

export let template = null;

after(() => { if (template) rmSync(template.dir, { recursive: true, force: true }); });

export function buildTemplate() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'v710-tpl-'));
  gitIn(dir, 'init', '-q', '-b', 'main', '--template=');
  putIn(dir, 'a.mjs', TWENTY);
  putIn(dir, 'b.mjs', TWENTY);
  putIn(dir, SRC, ['export const h = 1;']);
  putIn(dir, DIST, ['export const h = 1;', 'export const other = 0;']);
  putIn(dir, BUILD, ['{}']);
  gitIn(dir, 'add', '-A');
  gitIn(dir, 'commit', '-q', '-m', 'M0');
  const m0 = gitIn(dir, 'rev-parse', 'HEAD');
  gitIn(dir, 'checkout', '-q', '-b', 'card');
  gitIn(dir, 'update-ref', 'refs/remotes/fork/main', m0);
  return { dir, m0 };
}

/** A temp repo with main at M0 holding a.mjs (20 lines), b.mjs, the hook source and its two dist files. */
export function makeRepo() {
  template ??= buildTemplate();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'v710-repo-'));
  cpSync(template.dir, dir, { recursive: true });
  const m0 = template.m0;
  const git = (...args) => gitIn(dir, ...args);
  const put = (rel, lines) => putIn(dir, rel, lines);
  const edit = (rel, n, text) => { const l = [...TWENTY]; l[n - 1] = text; put(rel, l); };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };
  /** main moves to a new commit; fork/main points at it; back on the card branch. */
  const moveMain = (fn) => { git('checkout', '-q', 'main'); fn(); git('add', '-A'); git('commit', '-q', '-m', 'M1'); const m1 = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/fork/main', m1); git('checkout', '-q', 'card'); return m1; };
  return { dir, git, put, edit, commit, moveMain, m0, done: () => rmSync(dir, { recursive: true, force: true }) };
}

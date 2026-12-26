// The shared fixture of the stamp-keep test files (card stamp-keep-test-speed): throwaway git repos, the carry helpers and the guard of the live decision store.
// No test here. Each test file runs in its own process, so the base repo and the temp folders are per file.
import { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync as realMkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const keepMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep.mjs')).href);
export const decMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'decisions.mjs')).href);
export const { gatesFor } = await import(pathToFileURL(path.join(HERE, 'pre-pr.mjs')).href);

// The PR body that pre-pr checked: the stamp holds its hash and the carry demands that the PR body on GitHub hashes the same (counsel E4).
export const PR_BODY = 'PR body\n';
export const BODY_SHA = createHash('sha256').update(PR_BODY).digest('hex');
export const REAL_CONFIG = readFileSync(path.join(HERE, '..', '..', 'review-router.config.json'), 'utf8');
export const CARD_FILE = 'scripts/github/lib/card-file.mjs';
export const BASE_TEXT = `${['line one', '', '', '', '', '', '', '', '', 'last line'].join('\n')}\n`;
// Every temp folder of this file is made through this wrapper and removed once, after the last test (CodeRabbit stamp-keep.test.mjs:74): the scenarios copy a repository and a bare remote each.
const MADE = [];
export const mkdtempSync = (prefix) => { const dir = realMkdtempSync(prefix); MADE.push(dir); return dir; };
after(() => { for (const dir of MADE) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a folder that stays is a temp folder */ } } });

// The fixture git calls run with no GIT_* variable of the caller (CodeRabbit stamp-keep.test.mjs:40): a suite that a git hook starts would aim `git add` and `git commit` at the hook's repository.
// The deliberate injection (SK42) goes to the code under test, which strips it again.
export const cleanGitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: cleanGitEnv() }).trim();
export const put = (dir, rel, text) => { const f = path.join(dir, ...rel.split('/')); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
export const commit = (dir, message) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', message); return git(dir, 'rev-parse', 'HEAD'); };

/** A repo whose base has CARD_FILE. The card edits `cardEdits` (name -> text), main edits `mainEdits`; then main is merged into the card. */
// The base repo and its bare remote are built once and copied for every row: the git calls that build them cost seconds per row on this machine.
let BASE = null;
export function baseRepo() {
  if (BASE) return BASE;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-base-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.com');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'commit.gpgsign', 'false');
  put(dir, CARD_FILE, BASE_TEXT);
  put(dir, 'README.md', 'base\n');
  put(dir, 'scripts/github/lib/helper.mjs', 'export const h = 1;\n'); // a module that a card file may import (SK38)
  put(dir, 'scripts/rules/context-budget-guard.mjs', 'export {};\n'); // the script of the always gate: its closure is read too (E3)
  put(dir, 'scripts/github/pre-pr.mjs', 'export const stub = 1;\n'); // the closure of the gate table starts here; a stamp head with no such file cannot be checked and voids
  put(dir, 'review-router.config.json', REAL_CONFIG); // the deny floor reads the control_plane and critical globs from this file AT THE STAMP HEAD (critic 1)
  const base = commit(dir, 'base');
  git(dir, 'update-ref', 'refs/remotes/fork/main', base);
  // The real fork/main is a bare remote. The predicate reads it with ls-remote, never the local ref (SK14).
  const remote = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-base-remote-'));
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  git(dir, 'remote', 'add', 'fork', remote);
  git(dir, 'push', '-q', 'fork', 'main');
  BASE = { dir, remote, base };
  return BASE;
}
// `driver`: 'both' sets merge.ours.driver=true and .git/info/attributes `* merge=ours` BEFORE the merge, so git keeps the card side of a file that both sides edited and drops main's edit
// with no conflict (counsel T1-B). 'config' and 'attributes' set only one half (the merge is then an ordinary one).
export function scenario({ cardEdits, mainEdits, between = false, sideParent = false, fakeFork = false, evil = false, driver = null, at = new Date().toISOString(), bodySha = BODY_SHA }) {
  const b = baseRepo();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-'));
  const remote = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-remote-'));
  cpSync(b.dir, dir, { recursive: true });
  cpSync(b.remote, remote, { recursive: true });
  git(dir, 'remote', 'set-url', 'fork', remote);
  const base = b.base;
  git(dir, 'checkout', '-q', '-b', 'card');
  for (const [name, text] of Object.entries(cardEdits)) put(dir, name, text);
  const stampHead = commit(dir, 'card work');
  if (between) { put(dir, 'scripts/github/lib/later.mjs', 'export const later = 1;\n'); commit(dir, 'card work after the stamp'); }
  if (sideParent) {
    git(dir, 'checkout', '-q', '-b', 'other', base);
    put(dir, 'docs/notes/side.md', 'side\n');
    const side = commit(dir, 'a side branch that is not on fork/main');
    if (fakeFork) git(dir, 'update-ref', 'refs/remotes/fork/main', side); // the local ref lies; the bare remote still has base only
    git(dir, 'checkout', '-q', 'card');
    git(dir, 'merge', '-q', '--no-edit', 'other');
  } else {
    git(dir, 'checkout', '-q', 'main');
    for (const [name, text] of Object.entries(mainEdits)) put(dir, name, text);
    commit(dir, 'main work');
    git(dir, 'push', '-q', 'fork', 'main');
    git(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
    git(dir, 'checkout', '-q', 'card');
    if (driver === 'both' || driver === 'config') git(dir, 'config', 'merge.ours.driver', 'true');
    if (driver === 'both' || driver === 'attributes') { mkdirSync(path.join(dir, '.git', 'info'), { recursive: true }); writeFileSync(path.join(dir, '.git', 'info', 'attributes'), '* merge=ours\n'); }
    git(dir, 'merge', '-q', '--no-edit', 'refs/remotes/fork/main');
  }
  let clean = null;
  if (evil) { clean = git(dir, 'rev-parse', 'HEAD'); put(dir, 'misc/evil.txt', 'an edit that neither parent has\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '--amend', '--no-edit'); }
  const newHead = git(dir, 'rev-parse', 'HEAD');
  const cardNames = Object.keys(cardEdits);
  const stamp = { head: stampHead, branch: 'card', at, body_sha256: bodySha, base_commit: base, results: gatesFor(cardNames).map((g) => ({ step: `gate:${g.id}`, status: 'PASS', detail: '' })) };
  return { dir, remote, base, stampHead, newHead, stamp, clean };
}
// `rootOfScript` is the checkout the lib runs from. In production it is the lib's own checkout and must equal the top level of cwd (SK31). The tests run the
// lib from this worktree on a throwaway repo, so the helpers say the throwaway repo is the script root; SK31 overrides it.
// `ghMain` is what GitHub reports for main. The tests have no GitHub: it answers with the main of the ORIGINAL bare remote (s.remote), which the helper keeps fixed even when a test repoints `fork` (SK36).
export const forkMain = (s) => git(s.dir, 'rev-parse', 'refs/remotes/fork/main');
export const ghOf = (s) => () => git(s.dir, 'ls-remote', s.remote, 'refs/heads/main').split('\t')[0] || null;
export const keep = async (s, over = {}) => (await keepMod()).stampKeep({ stamp: s.stamp, head: s.newHead, cwd: s.dir, bodySha: BODY_SHA, rootOfScript: s.dir, ghMain: ghOf(s), ...over });
export const cardEdit = { [CARD_FILE]: BASE_TEXT.replace('line one', 'card line') };

export const KEY = 'Rev4nchist/Continuous-Claude-v3#900';
export const FREE = 'No review, land on CI ($0)';
export const PRICED = 'CodeRabbit review (may cost up to $4.75)';
export const spec = (label = FREE) => ({ header: 'Q', question: 'q?', options: [{ label }, { label: label === 'Keep open' ? 'Other' : 'Keep open' }] });
export const stampPath = (dir) => path.join(dir, '.claude', 'cache', 'pre-pr', 'stamp.json');
export const readText = (f) => readFileSync(f, 'utf8');
export function tapRow(d, { step, key = KEY, head, label }) {
  assert.equal(d.offerWrite({ step, key, head, spec: spec(label), tree: 't'.repeat(40), cwd: '/x' }).ok, true);
  assert.equal(d.decisionRecord({ step, key, head, label, entry: 'cli' }).ok, true);
}
/** A scenario plus a fresh store, a fresh log, a stamp file under the repo, and a free review pick and a Land tap at the stamp head. */
export async function carrySetup(opts = {}) {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, ...opts });
  const root = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-store-'));
  process.env.CCV3_DECISIONS_FILE = path.join(root, 'decisions.json');
  process.env.CCV3_DECISION_LOG_FILE = path.join(root, 'decision-log.jsonl');
  const d = await decMod();
  (await keepMod()).setTestSeams({ rootOfScript: s.dir });
  tapRow(d, { step: 'review', head: s.stampHead, label: FREE });
  tapRow(d, { step: 'land', head: s.stampHead, label: 'Keep open' });
  mkdirSync(path.dirname(stampPath(s.dir)), { recursive: true });
  writeFileSync(stampPath(s.dir), JSON.stringify(s.stamp));
  return { s, d, store: process.env.CCV3_DECISIONS_FILE, log: process.env.CCV3_DECISION_LOG_FILE };
}
// Card stamp-keep-carry-flake: the in-lock phase takes about 1.5 s alone but ran past the production 8 s deadline in the pre-pr suite (SK9, SK10).
// The helpers pass this budget; a row's own inLockDeadlineMs still wins (it comes after, in `...deps`).
export const TEST_IN_LOCK_DEADLINE_MS = 60_000;
export const findPrFor = (s) => ({ findPr: () => ({ number: 900, headSha: s.stampHead, body: PR_BODY }) }); // the key is read from the PR number: Rev4nchist/Continuous-Claude-v3#900 = KEY
// The one builder of the carry seams: both helpers below use it, so the default deadline is set in one place (SK-L1 checks it).
export const carryDeps = (s, deps = {}) => ({ ...findPrFor(s), rootOfScript: s.dir, ghMain: ghOf(s), inLockDeadlineMs: TEST_IN_LOCK_DEADLINE_MS, ...deps });
export const carry = async (s, deps = {}) => (await keepMod()).carryFromCwd({ cwd: s.dir, deps: carryDeps(s, deps) });
export const bound = (d, step, head) => d.decisionRead({ step, key: KEY, head });
// The store function takes the folder and two heads. It reads fork main, the PR and the body hash itself, before any lock (counsel T2-B, E4). `over.deps` are test seams.
export const dcall = (d, s, over = {}) => { const { deps, ...rest } = over; return d.decisionCarry({ cwd: s.dir, fromHead: s.stampHead, toHead: s.newHead, ...rest, deps: carryDeps(s, deps) }); };

export const FLOOR_FIXED = [
  '.claude/hooks/dist/decision-gate.mjs', '.github/workflows/ci.yml', 'package.json', 'package-lock.json', '.claude/hooks/tsconfig.json', '.claude/hooks/vitest.config.ts',
  'scripts/github/lib/decisions.mjs', '.claude/hooks/src/decision-gate.ts', '.claude/hooks/src/shared/standing-open.ts', '.claude/hooks/src/shared/decisions-store.ts',
  'scripts/coordination/v710-check.mjs', 'scripts/coordination/seat-facts.mjs', 'scripts/github/lib/stamp-keep.mjs', 'scripts/github/stamp-keep.mjs', 'scripts/github/lib/file-lock.mjs',
  'review-router.config.json', 'scripts/github/ship-ask.mjs', 'scripts/github/land-decision.mjs', 'scripts/github/pr-checkpoint.mjs', 'scripts/github/pre-pr.mjs',
  'scripts/github/lib/live-card.mjs', 'scripts/github/config-stricter.mjs', 'scripts/github/lib/cli-run2.mjs',
];
export const sampleOf = (glob) => glob.replace(/\*\*/g, 'a/b').replace(/\*/g, 'x');
export const cfg = JSON.parse(REAL_CONFIG);
export const FLOOR_GLOBS = [...new Set([...cfg.checkpoint.critical, ...cfg.checkpoint.parser, ...cfg.matrix.control_plane])].map(sampleOf);

export const gitMod = () => import(pathToFileURL(path.join(HERE, 'lib', 'stamp-keep-git.mjs')).href);
export const mainEditOfCard = { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') }; // both sides edit the card file: a merge driver is asked

// The live decision store: rows and the carry read and write the store that these two variables name. A file of this set has no earlier row that
// set them, so both point at a temp folder before the first row, and every row is checked against the real folder before it starts.
const STORE_ROOT = mkdtempSync(path.join(os.tmpdir(), 'stamp-keep-store-root-'));
process.env.CCV3_DECISIONS_FILE = path.join(STORE_ROOT, 'decisions.json');
process.env.CCV3_DECISION_LOG_FILE = path.join(STORE_ROOT, 'decision-log.jsonl');
const LIVE_DIR = path.join(os.userInfo().homedir, '.claude');
export function assertScratchStore(env = process.env) {
  for (const name of ['CCV3_DECISIONS_FILE', 'CCV3_DECISION_LOG_FILE']) {
    const file = env[name];
    assert.ok(file, `${name} is not set: a row would use the real decision store`);
    const rel = path.relative(LIVE_DIR, path.resolve(file));
    assert.ok(rel.startsWith('..') || path.isAbsolute(rel), `${name} points into ${LIVE_DIR}: that is the real decision store`);
  }
}
beforeEach(() => assertScratchStore());

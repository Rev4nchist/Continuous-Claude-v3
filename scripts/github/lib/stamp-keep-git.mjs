// The one git runner of the stamp carry (card prepr-stamp-disjoint-merge, counsel T1). The predicate in stamp-keep.mjs and decisionCarry in decisions.mjs both read git through it.
//
// Why: `git replace R F` makes rev-list, merge-tree, rev-parse R^{tree} and diff see commit F while HEAD and `git push` still use R, and the grafts file, GIT_DIR, GIT_WORK_TREE,
// GIT_INDEX_FILE, GIT_GRAFT_FILE, GIT_REPLACE_REF_BASE and GIT_CONFIG* move the repository the reads see. So every call:
//   - passes --no-replace-objects and sets GIT_NO_REPLACE_OBJECTS=1,
//   - runs with a child env that holds no GIT_* variable at all (a GIT_* variable of the parent is dropped, never passed on),
//   - and the carry refuses to start when the repository has an info/grafts file or any refs/replace/ ref (replaceRefusal).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** The env of a git child: the parent env with every GIT_* variable removed, plus GIT_NO_REPLACE_OBJECTS=1. */
export function safeGitEnv(env = process.env) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_/i.test(k)));
  out.GIT_NO_REPLACE_OBJECTS = '1';
  return out;
}

/**
 * makeGit(cwd) -> (args, { okStatus, input }) => { ok, status, stdout, err }. Never throws. `ok` is false for a spawn error or a status outside okStatus.
 * The folder is passed with -C so a GIT_DIR of the parent cannot move it either.
 */
export function makeGit(cwd) {
  return (args, { okStatus = [0], input } = {}) => {
    const r = spawnSync('git', ['--no-replace-objects', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, input, env: safeGitEnv() });
    if (r.error || !okStatus.includes(r.status)) return { ok: false, status: r.status, stdout: r.stdout ?? '', err: String(r.stderr || r.error?.message || '').split('\n')[0] };
    return { ok: true, status: r.status, stdout: r.stdout };
  };
}

/**
 * Why the repository of `git` cannot be trusted for the carry, or null. A grafts file (in the common dir or the git dir) or any ref under refs/replace/ (loose or packed)
 * rewrites history for every reader that does not turn replace objects off, and a graft is honored by older git even then.
 */
export function replaceRefusal(git) {
  const dirs = [git(['rev-parse', '--git-common-dir']), git(['rev-parse', '--git-dir']), git(['rev-parse', '--show-toplevel'])];
  if (dirs.some((d) => !d.ok)) return 'git cannot name the repository folders';
  const top = dirs[2].stdout.trim();
  for (const d of [dirs[0], dirs[1]]) {
    const dir = path.resolve(top, d.stdout.trim());
    if (existsSync(path.join(dir, 'info', 'grafts'))) return `the repository has an info/grafts file (${path.join(dir, 'info', 'grafts')})`;
  }
  const refs = git(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/replace/']);
  if (!refs.ok) return 'git cannot list refs/replace/';
  if (refs.stdout.trim() !== '') return `the repository has a replace ref (${refs.stdout.trim()})`;
  return null;
}

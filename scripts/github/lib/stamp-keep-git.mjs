// The one git runner of the stamp carry (card prepr-stamp-disjoint-merge, counsel T1). The predicate in stamp-keep.mjs and decisionCarry in decisions.mjs both read git through it.
//
// Why: `git replace R F` makes rev-list, merge-tree, rev-parse R^{tree} and diff see commit F while HEAD and `git push` still use R, and the grafts file, GIT_DIR, GIT_WORK_TREE,
// GIT_INDEX_FILE, GIT_GRAFT_FILE, GIT_REPLACE_REF_BASE and GIT_CONFIG* move the repository the reads see. So every call:
//   - passes --no-replace-objects and sets GIT_NO_REPLACE_OBJECTS=1,
//   - runs with a child env that holds no GIT_* variable at all (a GIT_* variable of the parent is dropped, never passed on),
//   - and the carry refuses to start when the repository has an info/grafts file, any refs/replace/ ref, a custom merge driver (merge.*.driver) or an info/attributes file (replaceRefusal).
// Counsel second read: no system or global git config (a merge driver or an attributes file there would change what a merge keeps), core.fsmonitor off (a repo config runs a program on
// git status), and every call has a timeout and may carry a deadline, so one stuck git call cannot hold a lock (T5).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const NULL_FILE = process.platform === 'win32' ? 'NUL' : '/dev/null';
// 30 s: on a loaded machine one git call took more than 5 s and a full run failed. A caller with a `deadline` is still bound by it.
export const GIT_CALL_TIMEOUT_MS = 30_000;

// The global and system git config are not read (a merge driver or an attributes file there would change what a merge keeps), but the line-end and file-system settings of the user
// are passed on by name: without core.autocrlf a Windows checkout with CRLF files reads as modified wherever git must hash a file again, and the carry would never run.
const INHERITED_KEYS = new Set(['core.autocrlf', 'core.eol', 'core.safecrlf', 'core.symlinks', 'core.ignorecase', 'core.protectntfs', 'core.longpaths', 'core.precomposeunicode']);
// `deadline` (epoch ms, optional): the git config reads run inside it too, so the in-lock phase of the carry has one bound (counsel E-5).
export function inheritedConfigArgs(deadline = null) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const seen = new Set();
  const args = [];
  for (const scope of ['--global', '--system']) { // global wins over system
    if (deadline !== null && Date.now() >= deadline) break;
    const budget = deadline === null ? GIT_CALL_TIMEOUT_MS : Math.max(1, Math.min(GIT_CALL_TIMEOUT_MS, deadline - Date.now()));
    const r = spawnSync('git', ['config', scope, '--list', '-z'], { encoding: 'utf8', windowsHide: true, timeout: budget, env });
    if (r.error || r.status !== 0) continue;
    for (const entry of String(r.stdout).split('\0')) {
      const nl = entry.indexOf('\n');
      const key = (nl < 0 ? entry : entry.slice(0, nl)).toLowerCase();
      if (INHERITED_KEYS.has(key) && !seen.has(key)) { seen.add(key); args.push('-c', `${key}=${nl < 0 ? '' : entry.slice(nl + 1)}`); }
    }
  }
  return args;
}

/** The env of a git child: the parent env with every GIT_* variable removed, plus GIT_NO_REPLACE_OBJECTS=1, no system config and an empty global config. */
export function safeGitEnv(env = process.env) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^GIT_/i.test(k)));
  out.GIT_NO_REPLACE_OBJECTS = '1';
  out.GIT_CONFIG_NOSYSTEM = '1';
  out.GIT_CONFIG_GLOBAL = NULL_FILE;
  return out;
}

/**
 * makeGit(cwd, { timeoutMs, deadline }) -> (args, { okStatus, input, timeoutMs }) => { ok, status, stdout, err }. Never throws. `ok` is false for a spawn error, a timeout, a call after the
 * deadline (an epoch ms; no process is started) or a status outside okStatus. The folder is passed with -C so a GIT_DIR of the parent cannot move it either.
 */
export function makeGit(cwd, { timeoutMs: defaultTimeout = GIT_CALL_TIMEOUT_MS, deadline = null } = {}) {
  let inherited = null;
  return (args, { okStatus = [0], input, timeoutMs = defaultTimeout, keepAttributes = false } = {}) => {
    if (deadline !== null && Date.now() >= deadline) return { ok: false, status: null, stdout: '', err: 'deadline: the carry ran out of time' }; // before any process, the config read included
    inherited ??= inheritedConfigArgs(deadline);
    const budget = deadline === null ? timeoutMs : Math.max(1, Math.min(timeoutMs, deadline - Date.now()));
    const r = spawnSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...(keepAttributes ? [] : ['-c', `core.attributesFile=${NULL_FILE}`]), ...inherited, '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024, input, env: safeGitEnv(), timeout: budget, killSignal: 'SIGKILL' });
    if (r.error || !okStatus.includes(r.status)) return { ok: false, status: r.status, stdout: r.stdout ?? '', err: r.error?.code === 'ETIMEDOUT' ? `timeout: a git call ran longer than ${budget} ms` : String(r.stderr || r.error?.message || '').split('\n')[0] };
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
    // info/attributes plus a merge driver lets a merge keep one side of a file that both sides edited and drop the other edit with no conflict (counsel T1-B).
    if (existsSync(path.join(dir, 'info', 'attributes'))) return `the repository has an info/attributes file (${path.join(dir, 'info', 'attributes')}): its attributes can pick a merge driver`;
  }
  const drivers = git(['config', '--get-regexp', '^merge\\..*\\.driver$'], { okStatus: [0, 1] });
  if (!drivers.ok) return 'git cannot read its config';
  if (drivers.stdout.trim() !== '') return `the repository config sets a custom merge driver (${drivers.stdout.trim().split('\n')[0]}): a merge can drop an edit with no conflict`;
  const attrFile = git(['config', '--get', 'core.attributesFile'], { okStatus: [0, 1], keepAttributes: true }); // the override of makeGit would hide the repo's own value
  if (!attrFile.ok) return 'git cannot read its config';
  if (attrFile.stdout.trim() !== '') return `the repository config sets core.attributesFile (${attrFile.stdout.trim()}): its attributes can pick a merge driver`;
  const refs = git(['for-each-ref', '--count=1', '--format=%(refname)', 'refs/replace/']);
  if (!refs.ok) return 'git cannot list refs/replace/';
  if (refs.stdout.trim() !== '') return `the repository has a replace ref (${refs.stdout.trim()})`;
  return null;
}

// repo-of-folder.mjs (card repo-from-folder, part A). The GitHub repo a ship or review tool reads comes from the FOLDER it runs in.
// Before this, ship-ask land and review-router read the CCv3 repo for the PR number of an app (a SILENT wrong target, factory check rows a3, c3a, c3c).
//
// repoOfFolder(cwd, { ccv3Root, defaultRepo }) -> 'owner/name' (lowercase) or a thrown Error whose text names --repo.
//   the CCv3 clone or any worktree of it (the same git common dir as ccv3Root)  defaultRepo, so a run inside CCv3 is unchanged
//   another git folder                                                          the github.com repo of its remote (the rule the decision gate uses: lib/repo-identity.mjs)
//   no git, no remote, two remotes with no push target, or a remote that is not a github.com repo   a loud stop
// It reads git only. It writes nothing and never calls the network.
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fetchKey, ghRemote, remoteNames } from './repo-identity.mjs';

const stop = (why) => new Error(`cannot tell the GitHub repo from this folder: ${why}. Pass --repo owner/name.`);

const gitIn = (cwd) => (args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const textOf = (git, args) => {
  const r = git(args);
  return r && r.status === 0 ? String(r.stdout ?? '').trim() : null;
};

/** The real git common dir of a folder (one value for a clone, its worktrees and a link to it), or null when it is no git folder. */
function commonDirOf(cwd) {
  const dir = textOf(gitIn(cwd), ['rev-parse', '--git-common-dir']);
  if (dir === null) return null;
  const abs = path.resolve(cwd, dir);
  try { return realpathSync.native(abs); } catch { return abs; }
}

/** True when two paths name the same folder: the same real path, or the same file identity (a case-blind disk, a link). */
function sameDir(a, b) {
  if (a === null || b === null) return false;
  if (a === b) return true;
  try {
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch { return false; }
}

/**
 * The ONE spelling of a repo name inside a decision key (part B): GitHub names ignore case, so the CCv3 name in any case is `defaultRepo` as it
 * is stored, and any other repo is lowercase. ship-ask.mjs (writes the key) and land-decision.mjs (reads it) both call this.
 */
export const canonRepo = (name, defaultRepo) => (String(name).toLowerCase() === defaultRepo.toLowerCase() ? defaultRepo : String(name).toLowerCase());

export function repoOfFolder(cwd, { ccv3Root, defaultRepo }) {
  const here = commonDirOf(cwd);
  if (here === null) throw stop('the folder is not a git folder');
  if (sameDir(here, commonDirOf(ccv3Root))) return defaultRepo;
  const git = gitIn(cwd);
  const names = remoteNames(git);
  if (names.length === 0) throw stop('the folder has no git remote');
  const remote = ghRemote(git, names);
  if (remote === null) throw stop('the folder has several remotes and no push target');
  const key = fetchKey(git, remote);
  if (key === null || key.startsWith('local:')) throw stop(`the remote ${remote} is not a github.com repo`);
  return key;
}

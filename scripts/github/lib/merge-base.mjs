// Card pre-pr-merge-main (Dave: "Only with a flag", seat session 2026-12-03, and his 11-11 yes: pre-pr may merge main by itself, a conflict stops it).
// `pre-pr.mjs --merge-base` is its own mode: it merges fork/<base> into the card branch and stops. No gates, no run lock, no CLI review, no push.
// A merge moves the head, so it never runs by default: a merge after READY voids the pick and the stamp, and a head under a seat GO needs the
// V7.10 check. The mode prints that check with the old and the new head. Every refusal leaves the branch as it was.
import { spawnSync } from 'node:child_process';

const clip = (text, n = 200) => String(text ?? '').trim().split(/\r?\n/)[0].slice(0, n);

/** [owner, repo] of a github.com remote url (https, scp-style or ssh://, with or without .git), or null (an alias host fails closed). */
export function ownerRepo(url) {
  const scp = /^[^@/\s]+@github\.com:([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(url);
  if (scp) return [scp[1], scp[2]];
  try {
    const u = new URL(url);
    const m = u.hostname === 'github.com' ? /^\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(u.pathname) : null;
    return m ? [m[1], m[2]] : null;
  } catch { return null; }
}

/** The open PR of a branch on the fork, through gh. Throws when gh cannot answer: the caller fails closed. */
export function defaultOpenPr({ git, fork, branch, run = spawnSync }) {
  const parsed = ownerRepo(git(['remote', 'get-url', fork]).stdout.trim());
  if (!parsed) throw new Error(`cannot read the GitHub owner and repo from the ${fork} remote url`);
  const [owner, repo] = parsed;
  // The head filter is one encoded value: an unencoded + & % # in the branch would change the query, and an empty list reads as "no PR" (fail open).
  const query = `head=${encodeURIComponent(`${owner}:${branch}`)}&state=open`;
  const r = run('gh', ['api', `repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${query}`, '--jq', '.[0].number // empty'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(clip(r.stderr || r.stdout) || `gh exited ${r.status}`);
  const number = String(r.stdout ?? '').trim();
  return number ? { open: true, number: Number(number) } : { open: false };
}

const PLAIN_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const plainRef = (name) => PLAIN_REF.test(name) && !name.includes('..') && !/[/.]$/.test(name);

/** The fetch of the base, pinned to refs/remotes/<fork>/<base> (the refspec of pre-pr's fetchBase). Returns { state: 'ok' | 'failed', detail }. */
function defaultFetch({ git, fork, base }) {
  const r = git(['fetch', '--quiet', fork, `+refs/heads/${base}:refs/remotes/${fork}/${base}`]);
  return r.status === 0 ? { state: 'ok', detail: `fetched ${fork}/${base}` } : { state: 'failed', detail: clip(r.stderr) || `exit ${r.status}` };
}

/**
 * Merge `<fork>/<base>` into the current branch, or refuse.
 * { git, base, fork, openPr, fetch }: `git(args)` is the repo's runner ({ status, stdout, stderr }); `openPr({ branch })` is { open, number } or throws;
 * `fetch({ base })` is { state, detail } and only "ok" lets the merge go (pre-pr passes its own fetchBase: timeout, no prompt, pinned refspec).
 * `pin` (a commit sha) merges that commit and refuses when refs/remotes/<fork>/<base> no longer shows it, so a commit that lands after a caller read the
 * ref is never merged unread. `expectedHead` refuses a checkout whose head is not the one the caller checked (card prepr-wait-queue, armed runs).
 * Returns { ok, lines, oldHead, newHead }. A merge, never a rebase: the CLI cap keys on the first own commit, which a rebase rewrites.
 */
export function mergeBase({ git, base = 'main', fork = 'fork', openPr, fetch = (a) => defaultFetch({ git, fork, base: a.base }), pin = null, expectedHead = null }) {
  const refuse = (...lines) => ({ ok: false, lines: lines.map((l) => `merge-base: REFUSED ${l}`) });
  if (!plainRef(String(base))) return refuse(`"${base}" is not a plain branch name (letters, digits, . _ - and /): it could reach git as an option or a refspec`);
  if (git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0) return refuse('a merge is already in progress (MERGE_HEAD exists): finish or abort it by hand first; this mode leaves it alone');
  const branch = git(['branch', '--show-current']).stdout.trim();
  if (!branch) return refuse('the head is detached (no branch): check out the card branch first');
  if (branch === base) return refuse(`${branch} is the base branch: this mode merges ${fork}/${base} into a card branch`);
  const oldHead = git(['rev-parse', 'HEAD']).stdout.trim();
  if (expectedHead && oldHead !== expectedHead) return refuse(`the head is ${oldHead}, not the checked head ${expectedHead}: nothing is merged`);
  if (pin !== null && !/^[0-9a-f]{7,40}$/.test(String(pin))) return refuse(`the pin "${pin}" is not a commit sha`);
  const dirty = git(['status', '--porcelain']);
  if (dirty.status !== 0) return refuse(`cannot read the tree (${clip(dirty.stderr)})`);
  if (dirty.stdout.trim()) return refuse('the working tree is not clean (uncommitted or untracked files): commit or move them, then run it again');
  const fetched = fetch({ base });
  if (fetched?.state !== 'ok') return refuse(`the fetch of ${fork}/${base} did not finish (${fetched?.state ?? 'no answer'}: ${fetched?.detail ?? 'no detail'}): a stale ref could merge the wrong commit`);
  // The full name: a local branch called "fork/main" would win over the bare name and the count, the diff and the merge would read the wrong tip.
  const ref = `refs/remotes/${fork}/${base}`;
  const shown = `${fork}/${base}`;
  if (pin !== null) {
    const tip = git(['rev-parse', '--verify', ref]);
    if (tip.status !== 0 || tip.stdout.trim() !== pin) return refuse(`${shown} moved: it shows ${tip.stdout.trim() || 'nothing'}, the commit that was read is ${pin}. Nothing is merged: run it again`);
  }
  // With a pin the commit itself is counted, diffed and merged: the ref cannot move under the merge.
  const target = pin ?? ref;
  const counted = git(['rev-list', '--count', `HEAD..${target}`]);
  if (counted.status !== 0 || !/^\d+$/.test(counted.stdout.trim())) return refuse(`cannot count the commits behind ${shown} (${clip(counted.stderr)})`);
  const behind = Number(counted.stdout.trim());
  // The fetch can take a long time and another process can switch or move the checkout meanwhile: read the branch and the head again before ANY success line, the "nothing to merge" one too.
  const checkoutMoved = () => {
    const nowBranch = git(['branch', '--show-current']).stdout.trim();
    const nowHead = git(['rev-parse', 'HEAD']).stdout.trim();
    return nowBranch !== branch || nowHead !== oldHead ? `the checkout changed while it ran (${branch} at ${oldHead}, now ${nowBranch || 'a detached head'} at ${nowHead}): nothing is merged` : null;
  };
  const movedEarly = checkoutMoved();
  if (movedEarly) return refuse(movedEarly);
  if (behind === 0) return { ok: true, lines: [`merge-base: nothing to merge, 0 commits behind ${shown}, head ${oldHead}`], oldHead, newHead: oldHead };
  let pr;
  try { pr = openPr({ branch }); } catch (err) { return refuse(`cannot read the open PRs of ${branch} (${clip(err?.message ?? err)}): a merge after a pick voids the pick, so a check that cannot answer stops it`); }
  if (pr?.open) return refuse(`PR ${pr.number ?? '?'} is open on ${branch}: a merge now voids its review pick and its stamp (pr-checkpoint). Ask the seat first`);
  // The PR check can take a long time too: read both again right before the merge.
  const movedLate = checkoutMoved();
  if (movedLate) return refuse(movedLate);
  const own = git(['diff', '--name-only', `${target}...HEAD`]);
  const files = own.status === 0 ? own.stdout.split(/\r?\n/).filter(Boolean).join(',') : '';
  // --commit and --no-squash: a branch.<name>.mergeOptions of --no-commit or --squash must not leave a pending merge that reads as a success.
  const merged = git(['merge', '--no-edit', '--commit', '--no-squash', target]);
  if (merged.status !== 0) {
    // Abort only a merge that this run started. With no MERGE_HEAD the merge never began (merge.ff=only, unrelated histories): nothing to abort.
    if (git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status !== 0) return refuse(`git merge did not start (${clip(merged.stderr || merged.stdout)})`, 'nothing changed: the branch is as it was');
    const conflicted = git(['diff', '--name-only', '--diff-filter=U']).stdout.split(/\r?\n/).filter(Boolean);
    const aborted = git(['merge', '--abort']);
    const abortLine = aborted.status === 0 ? 'the merge is aborted and the branch is as it was' : `git merge --abort FAILED (${clip(aborted.stderr)}): run it by hand`;
    const why = conflicted.length > 0 ? `conflict in ${conflicted.join(', ')}` : `git merge failed (${clip(merged.stderr || merged.stdout)})`;
    return refuse(why, `${abortLine}. Resolve it by hand, then send the seat the resolved lines (V7.10)`);
  }
  const newHead = git(['rev-parse', 'HEAD']).stdout.trim();
  const pending = git(['rev-parse', '-q', '--verify', 'MERGE_HEAD']).status === 0;
  if (newHead === oldHead || pending) {
    // A zero exit that moved nothing, or left a merge open, is not a merge. Abort only the merge this run began (no MERGE_HEAD existed at the start).
    const aborted = pending ? git(['merge', '--abort']) : null;
    const abortLine = !pending ? 'nothing changed: the branch is as it was' : aborted.status === 0 ? 'the open merge is aborted and the branch is as it was' : `git merge --abort FAILED (${clip(aborted.stderr)}): run it by hand`;
    return refuse(`git merge exited 0 but made no merge commit (${pending ? 'a merge is still open' : 'the head did not move'})`, abortLine);
  }
  return {
    ok: true,
    oldHead,
    newHead,
    lines: [
      `merge-base: merged ${shown} (${behind} commit(s)) into ${branch}: ${oldHead} -> ${newHead}. Nothing is pushed.`,
      `merge-base: keep a seat GO: node scripts/coordination/v710-check.mjs --go ${oldHead} --new ${newHead} --files "${files || '<card files>'}"`,
      'merge-base: then push (its own command) and run pre-pr.mjs --preflight again.',
    ],
  };
}

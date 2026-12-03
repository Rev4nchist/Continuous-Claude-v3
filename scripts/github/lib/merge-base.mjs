// Card pre-pr-merge-main (Dave: "Only with a flag", seat session 2026-12-03, and his 11-11 yes: pre-pr may merge main by itself, a conflict stops it).
// `pre-pr.mjs --merge-base` is its own mode: it merges fork/<base> into the card branch and stops. No gates, no run lock, no CLI review, no push.
// A merge moves the head, so it never runs by default: a merge after READY voids the pick and the stamp, and a head under a seat GO needs the
// V7.10 check. The mode prints that check with the old and the new head. Every refusal leaves the branch as it was.
import { spawnSync } from 'node:child_process';

const clip = (text, n = 200) => String(text ?? '').trim().split(/\r?\n/)[0].slice(0, n);

/** The open PR of a branch on the fork, through gh. Throws when gh cannot answer: the caller fails closed. */
export function defaultOpenPr({ git, fork, branch, run = spawnSync }) {
  const url = git(['remote', 'get-url', fork]).stdout.trim();
  const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(url);
  if (!m) throw new Error(`cannot read the GitHub owner and repo from the ${fork} remote url`);
  const r = run('gh', ['api', `repos/${m[1]}/${m[2]}/pulls?head=${m[1]}:${branch}&state=open`, '--jq', '.[0].number // empty'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(clip(r.stderr || r.stdout) || `gh exited ${r.status}`);
  const number = String(r.stdout ?? '').trim();
  return number ? { open: true, number: Number(number) } : { open: false };
}

/**
 * Merge `<fork>/<base>` into the current branch, or refuse.
 * { git, base, fork, openPr }: `git(args)` is the repo's runner ({ status, stdout, stderr }); `openPr({ branch })` is { open, number } or throws.
 * Returns { ok, lines, oldHead, newHead }. A merge, never a rebase: the CLI cap keys on the first own commit, which a rebase rewrites.
 */
export function mergeBase({ git, base = 'main', fork = 'fork', openPr }) {
  const refuse = (...lines) => ({ ok: false, lines: lines.map((l) => `merge-base: REFUSED ${l}`) });
  const branch = git(['branch', '--show-current']).stdout.trim();
  if (!branch) return refuse('the head is detached (no branch): check out the card branch first');
  if (branch === base) return refuse(`${branch} is the base branch: this mode merges ${fork}/${base} into a card branch`);
  const dirty = git(['status', '--porcelain']);
  if (dirty.status !== 0) return refuse(`cannot read the tree (${clip(dirty.stderr)})`);
  if (dirty.stdout.trim()) return refuse('the working tree is not clean (uncommitted or untracked files): commit or move them, then run it again');
  const fetched = git(['fetch', fork, base]);
  if (fetched.status !== 0) return refuse(`git fetch ${fork} ${base} failed (${clip(fetched.stderr)}): a stale ref could merge the wrong commit`);
  const ref = `${fork}/${base}`;
  const counted = git(['rev-list', '--count', `HEAD..${ref}`]);
  if (counted.status !== 0 || !/^\d+$/.test(counted.stdout.trim())) return refuse(`cannot count the commits behind ${ref} (${clip(counted.stderr)})`);
  const behind = Number(counted.stdout.trim());
  const oldHead = git(['rev-parse', 'HEAD']).stdout.trim();
  if (behind === 0) return { ok: true, lines: [`merge-base: nothing to merge, 0 commits behind ${ref}, head ${oldHead}`], oldHead, newHead: oldHead };
  let pr;
  try { pr = openPr({ branch }); } catch (err) { return refuse(`cannot read the open PRs of ${branch} (${clip(err?.message ?? err)}): a merge after a pick voids the pick, so a check that cannot answer stops it`); }
  if (pr?.open) return refuse(`PR ${pr.number ?? '?'} is open on ${branch}: a merge now voids its review pick and its stamp (pr-checkpoint). Ask the seat first`);
  const own = git(['diff', '--name-only', `${ref}...HEAD`]);
  const files = own.status === 0 ? own.stdout.split(/\r?\n/).filter(Boolean).join(',') : '';
  const merged = git(['merge', '--no-edit', ref]);
  if (merged.status !== 0) {
    const conflicted = git(['diff', '--name-only', '--diff-filter=U']).stdout.split(/\r?\n/).filter(Boolean);
    const aborted = git(['merge', '--abort']);
    const abortLine = aborted.status === 0 ? 'the merge is aborted and the branch is as it was' : `git merge --abort FAILED (${clip(aborted.stderr)}): run it by hand`;
    const why = conflicted.length > 0 ? `conflict in ${conflicted.join(', ')}` : `git merge failed (${clip(merged.stderr || merged.stdout)})`;
    return refuse(why, `${abortLine}. Resolve it by hand, then send the seat the resolved lines (V7.10)`);
  }
  const newHead = git(['rev-parse', 'HEAD']).stdout.trim();
  return {
    ok: true,
    oldHead,
    newHead,
    lines: [
      `merge-base: merged ${ref} (${behind} commit(s)) into ${branch}: ${oldHead} -> ${newHead}. Nothing is pushed.`,
      `merge-base: keep a seat GO: node scripts/coordination/v710-check.mjs --go ${oldHead} --new ${newHead} --files ${files || '<card files>'}`,
      'merge-base: then push (its own command) and run pre-pr.mjs --preflight again.',
    ],
  };
}

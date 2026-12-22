#!/usr/bin/env bash
# Called first by .githooks/pre-commit (card main-sync-lock).
# Refuses a commit that is not a merge, made in the PRIMARY checkout while main is checked out.
# Why: scripts/post-commit-hook.sh syncs a commit on primary main into the live ~/.claude, and the
# sync gate (scripts/sync-to-active.sh) is the second lock; this is the first. Feature work belongs
# on a card branch in a worktree, and main moves only when a PR lands (a fast-forward, no commit).
# Allowed: a feature branch, a linked worktree, the commit that finishes a conflicted merge of fork/main (MERGE_HEAD on GitHub main),
# the first commit of a new repo (no HEAD yet), and a deliberate one: ALLOW_MAIN_COMMIT=1 (Dave only).
# The clean-merge case never reaches pre-commit: git runs pre-merge-commit for it.
[[ "${ALLOW_MAIN_COMMIT:-0}" == "1" ]] && exit 0
branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || exit 0
[[ "$branch" == "main" ]] || exit 0
gitdir="$(git rev-parse --git-dir 2>/dev/null || echo '')"
common="$(git rev-parse --git-common-dir 2>/dev/null || echo '')"
[[ -n "$gitdir" && "$gitdir" == "$common" ]] || exit 0
# The commit that finishes a conflicted merge: allowed only when every merged-in commit is already on fork/main
# (reviewed code, e.g. merging fork/main into a diverged local main). A feature branch needs a PR. No fork remote: cannot check, allow.
mh="$(git rev-parse --git-path MERGE_HEAD 2>/dev/null)"
if [[ -f "$mh" ]]; then
    git remote get-url fork >/dev/null 2>&1 || exit 0
    merged_ok=true
    while IFS= read -r sha; do
        sha="${sha//[$'\r ']/}"
        [[ -n "$sha" ]] || continue
        git merge-base --is-ancestor "$sha" refs/remotes/fork/main 2>/dev/null || merged_ok=false
    done < "$mh"
    $merged_ok && exit 0
fi
{
    echo "pre-commit: refused. This commit is not a merge, and it is on main in the primary checkout."
    echo "  A commit here goes live in ~/.claude and skips review. Make a card branch and a worktree, commit there, open a PR."
    echo "  Dave's bypass for one deliberate commit: ALLOW_MAIN_COMMIT=1 git commit ... (agents never set it)."
} >&2
exit 1

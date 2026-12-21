# Git hooks

This directory is the repo-local Git `core.hooksPath`. It is separate from Claude Code hooks under `.claude/hooks/`.

The `pre-commit` hook runs the main-sync-lock guard first (it refuses a plain commit on primary main), then scans staged changes with gitleaks, then chains the build-forget guard. If the `gitleaks` binary is missing from `PATH`, the hook exits 1 before the build-forget guard runs. That fail-closed behavior is deliberate: install gitleaks, or bypass with a stated reason (humans only; see below).

## Enable (one time per clone)

From the repo root:

```bash
git config core.hooksPath .githooks
```

This writes a repo-local setting in `.git/config`. Never pass `--global`.

## Local / Claude Code (rog-strix, Git Bash)

Run the command above in the repo root. Claude Code uses the same clone config, so there is nothing extra to set.

Install gitleaks from the official release binary, `winget install gitleaks`, or `scoop install gitleaks`, at the same major version as CI (v8). The patch pin and checksum live in `.github/workflows/gitleaks.yml`.

## Cloud Agent

The Cloud Agent environment/setup step runs `git config core.hooksPath .githooks` after checkout and installs the same pinned binary. Cloud Agent prompts for this repo should include that line.

## Verify

```bash
git config --get core.hooksPath
```

Expected output: `.githooks`.

## What runs when `core.hooksPath` is `.githooks`

Git reads hooks from `.githooks` instead of `.git/hooks`. The same checks still run from this directory:

- **pre-commit:** `scripts/precommit-main-guard.sh` (main-sync-lock) first, then gitleaks on staged changes, then `scripts/precommit-build-guard.sh` (build-forget) when that file is present. Gitleaks stays fail-closed. A guard failure exits with the guard's status.
- **pre-merge-commit:** after a clean merge (no conflict), runs `node scripts/rules/context-budget-guard.mjs --repo --staged` on the merged tree. Git runs `pre-commit` only for a commit you make yourself, so two branches that are each under the always-loaded budget could merge over it (PR #303). On a fail the merge is left uncommitted; trim the text, then run `git commit`. A conflicted merge ends with `git commit`, and `pre-commit` covers that. It installs with the same one-time `core.hooksPath` setting above. `SKIP_RATCHETS=1` skips it, as it skips the ratchets in the pre-commit guard. The file needs the executable bit on Linux: `git update-index --chmod=+x .githooks/pre-merge-commit`. Proof: `.claude/cache/e2e/2026-11-04-prepr-fixes-pre-merge-hook.txt` (two branches at 25176 chars each alone, 25369 merged, merge blocked; a small merge passes).
- **pre-commit, first check (card main-sync-lock):** `scripts/precommit-main-guard.sh` refuses a commit that is not a merge when it is made on `main` in the primary checkout. A feature branch and a linked worktree pass. The commit that finishes a conflicted merge (`MERGE_HEAD`) passes only when every merged-in commit is an ancestor of `refs/remotes/fork/main` (merging `fork/main` itself); a clone with no `fork` remote cannot check, so it passes. A commit on primary main starts the post-commit sync, so it needs a PR first. The sync skips a commit that is not on `fork/main`. Dave's bypass for one deliberate commit: `ALLOW_MAIN_COMMIT=1`. Agents never set it. The second lock is the GitHub-main check in `scripts/sync-to-active.sh`.
- **post-commit:** `.githooks/post-commit` calls `scripts/post-commit-hook.sh` when that file is present (sync to `~/.claude`).
- **post-checkout:** runs after `git worktree add` only (all-zero old sha, linked worktree). It calls `scripts/worktree/local-settings.mjs`, which writes `permissions.deny: ["mcp__claude_ai_Vercel"]` into the new worktree's `.claude/settings.local.json`. That removes the Vercel tool names from the context (about 6.9K tokens). It exits 0 on every path, makes no network call and writes no lane row. The file needs the executable bit on Linux: `git update-index --chmod=+x .githooks/post-checkout`. Existing worktrees and the primary checkout: `node scripts/worktree/local-settings.mjs --apply --all-worktrees`.

`scripts/install-hooks.sh` still installs copies under `.git/hooks` for clones that have not set `hooksPath`. After `core.hooksPath` is `.githooks`, use the hooks in this directory; do not expect the `.git/hooks` copies to run alongside them.

## Bypass policy

- A human may skip the local hook with `git commit --no-verify` only for a stated reason: a false positive pending allowlist, or gitleaks unavailable on that machine. They must put `hook-bypass: <reason>` in the commit message body.
- Agents (Claude Code, Cloud Agents) never use `--no-verify`. On a hit, an agent stops and reports.
- The CI `gitleaks` job is the backstop. It never skips silently: no `continue-on-error`, no conditional skip. A red gitleaks check is P0: rotate/revoke the credential, never rewrite history, then wake PM + David.
- A false positive is fixed by adding an exact fingerprint to `.gitleaksignore` with a triage comment, in its own reviewed commit. Never blanket-allow a path or rule. Add a `.gitleaks.toml` only if a fingerprint cannot express the fix, and record why in the PR body.

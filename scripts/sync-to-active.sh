#!/usr/bin/env bash
# Sync continuous-claude/.claude/ → ~/.claude/ (forward sync)
# Run after git pull or local edits in continuous-claude

set -e

# Git exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE into hooks. Every git call below
# names its repo with -C, so inherited values could only point it at the wrong one.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_PREFIX GIT_NAMESPACE
# The GitHub-main gate below reads the fork remote: env config (GIT_CONFIG_COUNT/KEY_n/VALUE_n) must not fake its url.
unset GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM

SCRIPT_DIR="$( cd "$( dirname "$0" )" && pwd )"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
REPO_CLAUDE="$REPO_ROOT/.claude"
ACTIVE_CLAUDE="$HOME/.claude"
CLI_PROFILE=""
GIT_BASH_PROFILE=""
SKIP_SKILLS=""
PROFILE_NAME=""
PROFILE_WARN=""

# The clobber guard hashes every file it touches; sha256sum ships with Git Bash.
if ! command -v sha256sum >/dev/null 2>&1; then
    echo "ERROR: sha256sum not found -- the clobber guard cannot run. Use Git Bash." >&2
    exit 1
fi

DRY_RUN=false
VERBOSE=false
CHANGED=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --dry-run) DRY_RUN=true; shift ;;
        --verbose) VERBOSE=true; shift ;;
        --changed) CHANGED=true; shift ;;
        --skip-build) shift ;;
        --profile) CLI_PROFILE="$2"; shift 2 ;;
        --help|-h)
            echo "Usage: $0 [--dry-run] [--verbose] [--changed] [--skip-build] [--profile <name>]"
            echo ""
            echo "Syncs continuous-claude/.claude/ → ~/.claude/"
            echo ""
            echo "Options:"
            echo "  --dry-run     Show what would be copied without copying"
            echo "  --verbose     Show detailed progress"
            echo "  --changed     Incremental: sync only files the latest commit"
            echo "                (HEAD diff) touched. Without it, the full mirror runs."
            echo "  --skip-build  Accepted for back-compat; no-op (build step was removed)"
            echo "  --profile     Machine profile under machine/<name>.json"
            exit 0
            ;;
        *) echo "Unknown option: $1"; exit 1 ;;
    esac
done

# Profile: --profile > CCV3_MACHINE_PROFILE > ~/.claude/state/machine-profile > none.
# None is today's behaviour plus a WARN. A missing helper (fixture copy of this
# script alone) also warns and continues.
PROFILE_HELPER="$REPO_ROOT/scripts/settings/machine-profile.mjs"
if [[ -f "$PROFILE_HELPER" ]] && command -v node >/dev/null 2>&1; then
    profile_args=(--repo "$REPO_ROOT" --export bash --quiet)
    [[ -n "$CLI_PROFILE" ]] && profile_args+=(--profile "$CLI_PROFILE")
    # A missing profile warns and continues. A profile that exists but cannot
    # be read, or is not a JSON object, must stop the sync: an empty eval
    # would clear SKIP_SKILLS and copy the skills the profile meant to skip.
    profile_out=$(node "$PROFILE_HELPER" "${profile_args[@]}") || {
        echo "ERROR: bad machine profile" >&2
        exit 1
    }
    eval "$profile_out"
else
    PROFILE_WARN="no machine profile helper; using home-directory defaults"
fi
if [[ -n "$PROFILE_WARN" ]]; then
    echo "WARN: $PROFILE_WARN" >&2
fi

# WSL refusal: on this machine `bash` on PATH is the WSL launcher (HOME=/home/<user>),
# so a manual `bash scripts/sync-to-active.sh` from PowerShell syncs into the WSL
# filesystem and prints plausible OK lines while the Windows ~/.claude is untouched
# (proven 2026-08-14, commit 32e8d47 memory). It would also build a bogus clobber-guard
# manifest there. Refuse outright; plain non-WSL Linux still passes.
# The Git Bash path comes from the machine profile when one is selected.
if [[ "$(uname -s 2>/dev/null)" == Linux* ]] && grep -qi microsoft /proc/version 2>/dev/null; then
    echo "ERROR: running under WSL bash -- this would sync into the WSL filesystem, not the Windows ~/.claude." >&2
    echo "       Re-run under Git Bash (it has node and the real \$HOME), e.g.:" >&2
    if [[ -n "$GIT_BASH_PROFILE" ]]; then
        echo "       \"$GIT_BASH_PROFILE\" scripts/sync-to-active.sh" >&2
    else
        echo "       \"C:\\Program Files\\Git\\bin\\bash.exe\" scripts/sync-to-active.sh" >&2
    fi
    exit 1
fi

# -----------------------------------------------------------------------------
# Branch guard: only `main` in the primary checkout syncs to ~/.claude.
# The post-commit hook runs this script from whatever checkout made the commit,
# so a commit on a feature branch -- or in a linked worktree -- used to push that
# branch's hooks and rules live before anyone reviewed them (found by the
# 2026-09-23 Opus 5.5 eval). Now those runs are skipped; merge to main, then
# sync. The cursor below makes that first sync on main pick up everything the
# merge brought in. Override for a deliberate branch sync: SYNC_ALLOW_BRANCH=1.
# A REPO_ROOT that is not a git checkout (a fixture, an unpacked copy) passes.
# -----------------------------------------------------------------------------
SYNC_ON_MAIN=true
SYNC_GIT_BROKEN=false
if git -C "$REPO_ROOT" rev-parse --git-dir >/dev/null 2>&1; then
    sync_branch="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
    sync_gitdir="$(git -C "$REPO_ROOT" rev-parse --git-dir 2>/dev/null || echo '')"
    sync_common="$(git -C "$REPO_ROOT" rev-parse --git-common-dir 2>/dev/null || echo '')"
    [[ "$sync_branch" == "main" && "$sync_gitdir" == "$sync_common" ]] || SYNC_ON_MAIN=false
    # SYNC_MAIN_DETACHED=1 (set by land-pr.ps1): a detached linked worktree checked out AT the
    # commit main points to counts as main, so it syncs AND moves the cursor. land-pr uses one
    # when the primary checkout sits on a feature branch. A named branch, or a detached HEAD at any
    # other commit, is still skipped. Unlike SYNC_ALLOW_BRANCH this is safe to advance the cursor:
    # the content is exactly main's.
    if ! $SYNC_ON_MAIN && [[ "${SYNC_MAIN_DETACHED:-0}" == "1" && "$sync_branch" == "HEAD" ]]; then
        sync_head_sha="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '')"
        sync_main_sha="$(git -C "$REPO_ROOT" rev-parse refs/heads/main 2>/dev/null || echo 'none')"
        [[ -n "$sync_head_sha" && "$sync_head_sha" == "$sync_main_sha" ]] && SYNC_ON_MAIN=true
    fi
elif [[ -e "$REPO_ROOT/.git" ]]; then
    SYNC_GIT_BROKEN=true   # a checkout that git cannot read: not the same as "not a git checkout"
fi
if ! $SYNC_ON_MAIN && [[ "${SYNC_ALLOW_BRANCH:-0}" != "1" ]] && ! $DRY_RUN; then
    echo "Sync skipped: '$sync_branch' is not main in the primary checkout. Merge to main, then run scripts/sync-to-active.sh --changed (override into a temp HOME only: SYNC_ALLOW_BRANCH=1)."
    exit 0
fi

# -----------------------------------------------------------------------------
# Card main-sync-lock: only code that is on GitHub main goes live.
# Two holes stayed open after the branch guard: a LOCAL commit on primary main synced live
# (post-commit-hook.sh), and SYNC_ALLOW_BRANCH=1 synced any branch into the real ~/.claude.
#  1. SYNC_ALLOW_BRANCH=1 is dry-run only on a live HOME. A temp HOME (under TMPDIR, TEMP or TMP;
#     the Windows gates W2 sync into one) still accepts it. Refused with exit 1: someone asked for it.
#  2. A real run on main needs HEAD on the fork remote's main: an ancestor of refs/remotes/fork/main
#     (no network; also the catch-up case, local main behind), or equal to `git ls-remote fork main`
#     (the tracking ref is stale). Anything else prints "Sync skipped" and exits 0, like the branch
#     guard: a local-only commit on main is a normal state, not an error. No fork remote (a fixture,
#     a clone that never added it) warns and goes on. A dry run changes nothing and skips the check.
# -----------------------------------------------------------------------------
sync_home_temp_calc() {
    local h t p acct="" roots=()
    # One fork: the physical path of HOME. Every other test is a builtin: -ef is true when two paths name one directory,
    # whatever their case, slashes or mount name (/tmp and C:\...\Temp).
    [[ -n "${HOME:-}" ]] || return 1   # `cd ""` succeeds and would name the current folder
    h="$(cd -P -- "$HOME" 2>/dev/null && pwd -P)" || return 1
    [[ -n "$h" ]] || return 1
    # The account's own profile is never temp, whatever TMPDIR, TEMP or TMP say (TMPDIR=$HOME is a lie).
    # (`~user` is no help here: in Git Bash it follows the HOME variable, so it names the temp HOME.)
    # POSIX has no USERPROFILE: read the account home from the user database, never from HOME. No getent (Git Bash): skipped.
    if command -v getent >/dev/null 2>&1; then acct="$(getent passwd "$EUID" 2>/dev/null | cut -d: -f6)" || acct=""; fi
    for t in "${USERPROFILE:-}" "$acct"; do
        [[ -n "$t" && "$t" != "~"* && "$h" -ef "$t" ]] && return 1
    done
    for t in "${TMPDIR:-}" "${TEMP:-}" "${TMP:-}"; do [[ -n "$t" ]] && roots+=("$t"); done
    [[ ${#roots[@]} -eq 0 ]] && roots=(/tmp)
    for t in "${roots[@]}"; do
        p="$h"
        # Never test / or a drive root (/c): TMPDIR=/ or TEMP=C:\ would make every HOME temp.
        while [[ -n "$p" && "$p" != / && ! "$p" =~ ^/[A-Za-z]$ ]]; do
            [[ "$p" -ef "$t" ]] && return 0
            p="${p%/*}"
        done
    done
    return 1
}
# It runs on every sync: keep it cheap in new processes (each one is slow in Git Bash). The answer is kept per run.
SYNC_HOME_TEMP=""
sync_home_is_temp() {
    if [[ -z "$SYNC_HOME_TEMP" ]]; then
        if sync_home_temp_calc; then SYNC_HOME_TEMP=yes; else SYNC_HOME_TEMP=no; fi
    fi
    [[ "$SYNC_HOME_TEMP" == yes ]]
}
# git missing, a broken config or a refused owner: nothing below can be checked, so a live HOME takes no copy.
if $SYNC_GIT_BROKEN && ! $DRY_RUN && ! sync_home_is_temp; then
    echo "Sync refused: git cannot read $REPO_ROOT, so no check can run. Fix git there (git -C \"$REPO_ROOT\" status), then run scripts/sync-to-active.sh --changed." >&2
    exit 1
fi
# The commit the gate approved. Empty when no gate ran; never taken from the environment.
# Every later read of "the commit to sync" uses it: HEAD can move after the gate.
SYNC_GATE_HEAD=""
if ! $SYNC_ON_MAIN && [[ "${SYNC_ALLOW_BRANCH:-0}" == "1" ]] && ! $DRY_RUN && ! sync_home_is_temp; then
    echo "Sync refused: SYNC_ALLOW_BRANCH=1 is dry-run only on a live HOME ($HOME). Merge to main, then run scripts/sync-to-active.sh --changed. A temp HOME under TMPDIR, TEMP or TMP still accepts it." >&2
    exit 1
fi
# A checkout has .git, so it needs no second git call; a failing one must not skip this block.
if $SYNC_ON_MAIN && ! $DRY_RUN && { [[ -e "$REPO_ROOT/.git" ]] || git -C "$REPO_ROOT" rev-parse --git-dir >/dev/null 2>&1; }; then
    if git -C "$REPO_ROOT" remote get-url fork >/dev/null 2>&1; then
        gh_head="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo '')"
        gh_ok=false
        if [[ -n "$gh_head" ]]; then
            git -C "$REPO_ROOT" merge-base --is-ancestor "$gh_head" refs/remotes/fork/main 2>/dev/null && gh_ok=true
            if ! $gh_ok; then
                # Never Git Bash `timeout` here: it can end programs of other sessions. git's own limit (under 1000 bytes a second for 20 s)
                # ends a slow transfer. The three no-prompt settings stop a login window that would wait for ever.
                gh_remote="$(GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never git -c credential.interactive=false -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 -C "$REPO_ROOT" ls-remote fork refs/heads/main 2>/dev/null | cut -f1)"
                [[ -n "$gh_remote" && "$gh_remote" == "$gh_head" ]] && gh_ok=true
            fi
        fi
        if ! $gh_ok; then
            echo "Sync skipped: HEAD ${gh_head:0:7} is not on GitHub main (fork/main). Merge the PR (land-pr.ps1), let local main follow fork/main, then run scripts/sync-to-active.sh --changed."
            exit 0
        fi
        SYNC_GATE_HEAD="$gh_head"   # finish_sync compares it: the copy reads the working tree, not this commit (known limit)
    elif sync_home_is_temp; then
        echo "WARN: no fork remote; cannot check that HEAD is on GitHub main (temp HOME: the sync goes on)" >&2
    else
        echo "Sync skipped: no fork remote, so HEAD cannot be checked against GitHub main. Add it (git remote add fork <url>; git fetch fork), then run scripts/sync-to-active.sh --changed."
        exit 0
    fi
    # The copy reads files from the working tree, not from HEAD. On a live HOME, uncommitted or untracked files
    # that the sync copies or runs would go live with a clean-looking HEAD (critic and aegis round). The list names
    # the copy sources, not all of .claude: a rotated log in .claude/logs is untracked and not ignored, and would
    # skip every live sync (seat finding). A new copy source below must be added here. scripts is listed because
    # the sync runs it. land-pr.ps1 syncs from a clean temp worktree, so it never sees this. A temp HOME skips it.
    if ! sync_home_is_temp; then
        gh_paths=(.claude/agents .claude/skills .claude/scripts .claude/docs .claude/rules-ondemand .claude/rules-src
            .claude/commands-src .claude/plugins/claude-hud .claude/plugins/ccv3-mods .claude/templates
            ':(glob).claude/hooks/*' .claude/hooks/dist ':(glob).claude/*.md' .claude/project-registry.json
            scripts opc/scripts/core/project_memory.py machine)
        # Not piped: a pipe would report head's status, and a failing git status would read as a clean tree.
        if ! gh_status="$(git -C "$REPO_ROOT" status --porcelain --untracked-files=all -- "${gh_paths[@]}")"; then
            echo "Sync skipped: git status failed, so the copy sources cannot be checked."
            exit 0
        fi
        gh_dirty="$(printf '%s\n' "$gh_status" | head -5)"
        if [[ -n "$gh_dirty" ]]; then
            echo "Sync skipped: uncommitted changes in a path the sync copies or runs would go live with HEAD. Commit or remove them, or sync from a clean worktree of main. First lines:"
            printf '%s\n' "$gh_dirty"
            exit 0
        fi
    fi
fi

# Last commit this script synced successfully. --changed diffs from here to HEAD,
# so commits that a skipped or locked-out run missed are caught up next time.
CURSOR_FILE="$ACTIVE_CLAUDE/state/sync-cursor"
PENDING_FILE="$ACTIVE_CLAUDE/.sync.pending"

repo_head() { git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true; }

# May this run consume a .sync.pending marker? A detached temp worktree (SYNC_MAIN_DETACHED=1,
# land-pr.ps1) has a fixed HEAD, so "HEAD did not move" says nothing about main. If main moved past
# HEAD, the marker stands for commits this worktree cannot copy (its files are the OLD main).
# Deleting it would drop them silently, so leave it; the next run from main (or land-pr's cursor
# check) picks them up. Every other run keeps the old behaviour.
pending_consumable() {
    [[ "${SYNC_MAIN_DETACHED:-0}" == "1" ]] || return 0
    [[ "$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null)" == "HEAD" ]] || return 0
    [[ "$(repo_head)" == "$(git -C "$REPO_ROOT" rev-parse refs/heads/main 2>/dev/null)" ]]
}

# Written only after a run finishes copying, so a killed run leaves the old cursor
# and the next run simply redoes the range (copies are idempotent). Only a run on
# main moves it: an override sync from a branch must not, or the later sync of the
# merge would diff from the branch commit and skip what the branch brought in.
write_cursor() {
    local sha="$1"
    [[ -z "$sha" ]] && return 0
    $DRY_RUN && return 0
    $SYNC_ON_MAIN || return 0
    # state/ is a link (or the cursor file is): writing would land in another tool's tree.
    ${STATE_BLOCKED:-false} && return 0
    mkdir -p "$(dirname "$CURSOR_FILE")" 2>/dev/null || true
    printf '%s\n' "$sha" > "$CURSOR_FILE.tmp" && mv -f "$CURSOR_FILE.tmp" "$CURSOR_FILE"
}

$VERBOSE && echo "Syncing: $REPO_CLAUDE → $ACTIVE_CLAUDE" || true

# hooks/src excluded: dist/*.mjs is what runs; copying src stomps mtimes and breaks hook-dist-freshness.
#
# NOTE: `rules` is NOT in this list. The repo keeps them at .claude/rules-src/ and
# they land at ~/.claude/rules/ -- source name deliberately differs from dest name.
# Why: Claude Code auto-loads .claude/rules/*.md from BOTH user scope and project
# scope. With the repo copy at .claude/rules/, every session in this repo loaded all
# 46 rules TWICE, byte-identical. Measured with /context on 2026-07-29:
# 145.6k memory-file tokens here vs 82.1k in a project with no .claude/rules --
# a ~61k/session duplicate, 13% of the 1M window, carrying zero information.
# Renaming the SOURCE keeps the rules version-controlled and still fed to
# ~/.claude/rules/ (which 18 of 19 projects rely on as their ONLY copy) while
# removing the second load. See docs/harness-strategy/.
# commands-src -> commands, same shape as rules-src. Claude Code loads a project's
# .claude/commands/ at project scope on top of ~/.claude/commands/, so the repo
# source name differs from the active name. A committed copy that nothing
# propagates is a second source of truth. The mapping below is the propagation.
# rules-ondemand (2026-09-24): tool-specific rules the rule-router hook loads at the action.
# Same name in repo and active, and deliberately NOT under rules/, so nothing auto-loads them.
SYNC_DIRS="agents skills scripts docs rules-ondemand"

# Nested dirs synced on their own (2026-10-01). plugins/claude-hud holds the status line launcher
# and its config. The rest of ~/.claude/plugins is Claude Code's own state (cache, marketplaces,
# installed_plugins.json): never sync or count the whole plugins/ dir.
# plugins/ccv3-mods (2026-10-07) is the CCv3 function-hook mods plugin, installed from the local
# marketplace `ccv3` (its marketplace.json is in its .claude-plugin/), which loads the active copy in
# place. Its .claude-plugin/types/ is written by the engine on load and is never synced (see the
# find filters in copy_dir and changed_is_excluded).
SYNC_SUBDIRS="plugins/claude-hud plugins/ccv3-mods"

# Explicit source->dest mapping for the rules tree (names differ, see above).
RULES_SRC_DIR="rules-src"
RULES_DST_DIR="rules"
COMMANDS_SRC_DIR="commands-src"
COMMANDS_DST_DIR="commands"

# CLAUDE.md / RULES.md here means any copy found while mirroring a dir; the two global ones install
# from .claude/templates/ through copy_core_templates (2026-10-03).
NEVER_SYNC="CLAUDE.md RULES.md .env .credentials.json settings.json history.jsonl knowledge-tree.json"

# -----------------------------------------------------------------------------
# Clobber guard (2026-08-31, harness-security lane).
#
# The forward sync destroyed active-only rule edits on 2026-08-30 (recovered in
# e56c343): every copy site blindly overwrote the active file, so an edit made
# directly in ~/.claude was silently lost on the next sync. The guard keeps a
# manifest of the sha256 each destination had the last time THIS script wrote it.
# On the next sync, four cases per file:
#   dst == src                      -> identical, no copy. The manifest entry is
#                                      refreshed to src's hash (a hand copy leaves a
#                                      stale entry that would quarantine the copy
#                                      at the NEXT repo change; 2026-09-30, 26 files)
#   dst == src except CRLF vs LF    -> not an edit. Text files only. Normal forward
#                                      copy (active converges to the repo bytes),
#                                      no quarantine
#   dst == manifest entry           -> active is merely stale; normal forward copy
#   dst != src AND != manifest (or  -> ACTIVE WAS EDITED SINCE LAST SYNC:
#     no entry; fail-safe)             quarantine the active copy, THEN copy,
#                                      report loudly. Never silently overwrite.
# Sequencing is crash-safe (premortem review finding): stage the repo version
# as dst.sync-tmp first, the quarantine copy is hash-verified, and only then is
# the staged file atomically renamed over dst. The active file is never missing
# or half-written; if quarantine fails the active file is left untouched.
# The quarantine dir is the ONLY copy of a clobbered edit -- never auto-purged.
# Manifest: TAB-separated "sha256<TAB>active-relative-path", pruned (full mode
# only) to paths visited this run so retired sync sources can't go stale.
# -----------------------------------------------------------------------------
MANIFEST_FILE="$ACTIVE_CLAUDE/state/sync-manifest.txt"
QUARANTINE_ROOT="$ACTIVE_CLAUDE/.sync-quarantine/$(date +%Y-%m-%d-%H%M%S)"
QUARANTINED=0
GUARD_ERRORS=0
# Set when a copy lands under plugins/ccv3-mods/: a running session keeps the mod code it loaded (2026-11-02).
MODS_COPIED=false
declare -A MANIFEST
declare -A SEEN
# Identical files that already have a manifest entry. Their entry may be stale (hand copy),
# so refresh_identical_entries re-hashes them in batches just before the manifest is saved.
# It hashes the repo SOURCE, never the active file: an active edit made after the cmp -s
# would otherwise become the baseline and the next repo change would overwrite it silently.
# IDENTICAL_PENDING holds source paths; IDENTICAL_REL maps each to its active-relative path.
IDENTICAL_PENDING=()
declare -A IDENTICAL_REL

file_hash() {
    sha256sum "$1" | cut -d' ' -f1
}

load_manifest() {
    [[ -f "$MANIFEST_FILE" ]] || return 0
    local h r
    while IFS=$'\t' read -r h r; do
        [[ "$h" == \#* || -z "$h" || -z "$r" ]] && continue
        MANIFEST["$r"]="$h"
    done < "$MANIFEST_FILE"
}

manifest_set() {
    MANIFEST["$1"]="$2"
    SEEN["$1"]=1
}

manifest_unset() {
    unset "MANIFEST[$1]" 2>/dev/null || true
}

# True when the whole file contains a NUL byte. grep -I only inspects the start of a file, so
# a NUL past the first buffer would pass as text; this reads every byte. A read error counts
# as binary (fail-safe: never EOL-normalise a file we could not check).
has_nul() {
    local clean
    clean=$(tr -d '\0' < "$1" | wc -c) || return 0
    [[ "$clean" == "$(wc -c < "$1")" ]] && return 1
    return 0
}

# True when src and dst differ only in line endings (CRLF vs LF). Text files only: a binary
# file (any NUL byte anywhere) can carry CR bytes that matter, so it never qualifies. The
# comparison normalises EOL in a pipe; neither file is modified.
eol_only_diff() {
    has_nul "$1" && return 1
    has_nul "$2" && return 1
    cmp -s <(sed 's/\x0d$//' "$1") <(sed 's/\x0d$//' "$2")
}

# Re-hash the identical files in batches (one sha256sum spawn per 200 files, not one per
# file: per-file spawns made the full mirror take >10 min on this box). The SOURCE is hashed,
# and that hash replaces the entry: a file edited in active after the compare then no longer
# matches the manifest, so the next sync quarantines it. A file that cannot be hashed keeps
# its entry, which fails safe (a later divergence quarantines).
refresh_identical_entries() {
    local n=${#IDENTICAL_PENDING[@]} i=0 line h p rel
    [[ $n -eq 0 ]] && return 0
    local -a batch
    while [[ $i -lt $n ]]; do
        batch=("${IDENTICAL_PENDING[@]:$i:200}")
        i=$((i + 200))
        while IFS= read -r line; do
            [[ "${line:0:1}" == "\\" ]] && continue   # escaped name (backslash or newline in path)
            h="${line%% *}"; p="${line#* }"; p="${p:1}"   # "hash  path" (text) or "hash *path" (binary mode)
            rel="${IDENTICAL_REL[$p]-}"
            [[ -n "$h" && -n "$rel" && -n "${MANIFEST[$rel]-}" ]] && MANIFEST["$rel"]="$h"
        done < <(sha256sum -- "${batch[@]}" 2>/dev/null)
    done
    IDENTICAL_PENDING=()
    IDENTICAL_REL=()
}

save_manifest() {
    $DRY_RUN && return 0
    ${STATE_BLOCKED:-false} && return 0   # state/ is a link: never write the manifest through it
    refresh_identical_entries
    mkdir -p "$(dirname "$MANIFEST_FILE")"
    local tmp="$MANIFEST_FILE.tmp.$$" r
    {
        echo $'# sync-manifest v1 -- sha256\tactive-relative-path (written by sync-to-active.sh)'
        if $CHANGED; then
            # Incremental run only visits changed files -- merge, never prune.
            for r in "${!MANIFEST[@]}"; do printf '%s\t%s\n' "${MANIFEST[$r]}" "$r"; done
        else
            # Full mirror visits every sync source -- prune to what was visited.
            for r in "${!SEEN[@]}"; do printf '%s\t%s\n' "${MANIFEST[$r]}" "$r"; done
        fi
    } | sort -t$'\t' -k2 > "$tmp"
    mv -f "$tmp" "$MANIFEST_FILE"
}

# -----------------------------------------------------------------------------
# Link guard (2026-10-01, PR #75 incident).
#
# A symlink or Windows junction inside ~/.claude points at a directory another tool owns
# (~/.agents/skills is the `npx skills` CLI store; ~/.codegpt/skills is another).
# cp, mv and rm follow links, so the sync used to write and delete INSIDE those directories:
# archiving .claude/skills/find-skills deleted SKILL.md from ~/.agents/skills. Now no write or
# delete happens when the destination, or any parent directory of it below ~/.claude, is a link.
# Each skipped path prints one LINK-GUARD line and is counted in the summary. A skipped path
# never gets a manifest entry (callers return before manifest_set).
#
# MSYS finding (Git Bash 3.5.7, probed 2026-10-01): a junction made with `cmd //c mklink /J`
# reports as a symlink to bash. `test -L` is true, `readlink` prints the target, `stat -c %F`
# says "symbolic link" and `find -type l` matches. So `[[ -L path ]]` is a reliable builtin
# check (no fork) for BOTH junctions and real symlinks. A plain `ln -s` under MSYS (default
# winsymlinks) makes a COPY, not a link, and nativestrict needs a privilege, so only
# junctions and genuine symlinks are links here.
#
# Speed: LINK_CACHE maps a directory to its first link at or above it ("" = none), so a full
# sync tests each directory once. No subshells: link_hit_for_dir sets LINK_HIT instead of echoing.
# -----------------------------------------------------------------------------
LINK_SKIPPED=0
declare -A LINK_CACHE
LINK_HIT=""

# link_hit_for_dir <dir> -- LINK_HIT = the link nearest <dir>, at or above it and below
# $ACTIVE_CLAUDE, or "" when the chain is clean.
link_hit_for_dir() {
    local d="$1"
    LINK_HIT=""
    [[ "$d" == "$ACTIVE_CLAUDE"/* ]] || return 0
    if [[ -n "${LINK_CACHE[$d]+set}" ]]; then
        LINK_HIT="${LINK_CACHE[$d]}"
        return 0
    fi
    if [[ -L "$d" ]]; then
        LINK_HIT="$d"
    else
        link_hit_for_dir "${d%/*}"
    fi
    LINK_CACHE["$d"]="$LINK_HIT"
    return 0
}

# link_guard_blocks <active path> [label] -- true (0) when the path must NOT be written or
# deleted because it, or a parent directory below $ACTIVE_CLAUDE, is a link. Prints the
# LINK-GUARD line (label replaces the path in it when given).
#
# A DANGLING junction (target removed) still tests true with `-L` (probed 2026-10-01: test -L yes,
# test -e no, readlink prints the old target). Without this check `mkdir -p` on it fails with
# "File exists" and `set -e` aborts the whole mirror before the cursor moves.
link_guard_blocks() {
    local dst="$1" label="${2:-}" hit target
    link_hit_for_dir "${dst%/*}"
    hit="$LINK_HIT"
    [[ -z "$hit" && -L "$dst" ]] && hit="$dst"
    [[ -z "$hit" ]] && return 1
    target="$(readlink "$hit" 2>/dev/null)" || target=""
    echo "  LINK-GUARD: skipped ${label:-${dst#$ACTIVE_CLAUDE/}}: ~/.claude/${hit#$ACTIVE_CLAUDE/} is a link to ${target:-<unreadable>} (owned by another tool)"
    LINK_SKIPPED=$((LINK_SKIPPED + 1))
    return 0
}

# sync_root_ok <dir> -- create a sync root unless a link blocks it. False = the caller skips the
# whole block (one LINK-GUARD line instead of one per file). The guard runs BEFORE mkdir: a live
# link would get a new directory created inside the other tool's tree, a dangling one would abort.
sync_root_ok() {
    local d="$1"
    link_guard_blocks "$d" && return 1
    if ! $DRY_RUN && ! mkdir -p "$d"; then
        # Callers run this inside `||` / `&&`, where set -e is off: report, never skip silently.
        echo "  CLOBBER-GUARD ERROR: cannot create ${d#$ACTIVE_CLAUDE/} -- block NOT synced"
        GUARD_ERRORS=$((GUARD_ERRORS + 1))
        return 1
    fi
    return 0
}

# state/ holds the manifest and the cursor; .sync-quarantine/ holds the only copy of a clobbered
# edit. If either is (or sits under) a link, writing there would land in another tool's tree.
# Each is checked once per run. A blocked state/ means no manifest and no cursor write; a blocked
# quarantine means a diverged active file is left untouched and counted as a guard error.
STATE_BLOCKED=false
QUARANTINE_STATE=""   # "" = unchecked, then "ok" or "blocked"

check_state_links() {
    if link_guard_blocks "$ACTIVE_CLAUDE/state/." "state/ (manifest and cursor)" \
        || link_guard_blocks "$MANIFEST_FILE" \
        || link_guard_blocks "$CURSOR_FILE"; then
        STATE_BLOCKED=true
    fi
}

quarantine_blocked() {
    if [[ -z "$QUARANTINE_STATE" ]]; then
        if link_guard_blocks "$ACTIVE_CLAUDE/.sync-quarantine/." ".sync-quarantine/"; then
            QUARANTINE_STATE=blocked
        else
            QUARANTINE_STATE=ok
        fi
    fi
    [[ "$QUARANTINE_STATE" == blocked ]]
}

# note_copied <rel> -- called after each copy that lands.
note_copied() {
    [[ "$1" == plugins/ccv3-mods/* ]] && MODS_COPIED=true
    return 0
}

# guarded_copy <src> <dst> -- the ONLY way this script writes a destination file.
guarded_copy() {
    local src="$1" dst="$2"
    [[ -f "$src" ]] || return 0
    local rel="${dst#$ACTIVE_CLAUDE/}"
    link_guard_blocks "$dst" && return 0
    if $DRY_RUN; then
        echo "[DRY RUN] Would copy: $src -> $dst"
        return 0
    fi
    mkdir -p "${dst%/*}"
    if [[ ! -f "$dst" ]]; then
        cp "$src" "$dst"
        manifest_set "$rel" "$(file_hash "$dst")"
        note_copied "$rel"
        $VERBOSE && echo "Copied: $rel" || true
        return 0
    fi
    if cmp -s "$src" "$dst"; then
        # Identical: no copy and no quarantine. A hand copy leaves the manifest entry
        # stale, and the next repo change would then quarantine a file that holds no
        # edit. So queue the entry for a batched re-hash (refresh_identical_entries)
        # instead of one sha256sum spawn per file (>10 min on this box).
        if [[ -n "${MANIFEST[$rel]-}" ]]; then
            SEEN["$rel"]=1
            IDENTICAL_PENDING+=("$src")
            IDENTICAL_REL["$src"]="$rel"
        else
            manifest_set "$rel" "$(file_hash "$src")"
        fi
        return 0
    fi
    local src_hash dst_hash known
    src_hash=$(file_hash "$src")
    dst_hash=$(file_hash "$dst")
    known="${MANIFEST[$rel]-}"
    if [[ -n "$known" && "$dst_hash" == "$known" ]]; then
        # Active copy is exactly what we last wrote -- normal forward update.
        cp "$src" "$dst.sync-tmp"
        mv -f "$dst.sync-tmp" "$dst"
        manifest_set "$rel" "$src_hash"
        note_copied "$rel"
        $VERBOSE && echo "Copied: $rel" || true
        return 0
    fi
    if eol_only_diff "$src" "$dst"; then
        # Same text, different line endings: nothing to preserve. Forward copy as usual.
        cp "$src" "$dst.sync-tmp"
        mv -f "$dst.sync-tmp" "$dst"
        manifest_set "$rel" "$src_hash"
        note_copied "$rel"
        $VERBOSE && echo "Copied (EOL-only difference): $rel" || true
        return 0
    fi
    # CLOBBER RISK: active file was edited since last sync (or is unknown to the
    # manifest -- fail-safe treats unknown as edited). Quarantine, then copy.
    if quarantine_blocked; then
        echo "  CLOBBER-GUARD ERROR: .sync-quarantine is a link, cannot preserve $rel -- active file left untouched, NOT synced"
        GUARD_ERRORS=$((GUARD_ERRORS + 1))
        return 0
    fi
    cp "$src" "$dst.sync-tmp"
    mkdir -p "$QUARANTINE_ROOT/$(dirname "$rel")"
    cp "$dst" "$QUARANTINE_ROOT/$rel"
    if [[ "$(file_hash "$QUARANTINE_ROOT/$rel")" != "$dst_hash" ]]; then
        rm -f "$dst.sync-tmp"
        echo "  CLOBBER-GUARD ERROR: quarantine copy failed for $rel -- active file left untouched, NOT synced"
        GUARD_ERRORS=$((GUARD_ERRORS + 1))
        return 0
    fi
    mv -f "$dst.sync-tmp" "$dst"
    manifest_set "$rel" "$src_hash"
    note_copied "$rel"
    echo "  CLOBBER-GUARD: active copy of $rel had diverged -- preserved at $QUARANTINE_ROOT/$rel"
    QUARANTINED=$((QUARANTINED + 1))
}

print_guard_summary() {
    if [[ "$LINK_SKIPPED" -gt 0 ]]; then
        echo ""
        echo "LINK-GUARD SUMMARY: $LINK_SKIPPED path(s) skipped: each sits in or under a link inside ~/.claude."
        echo "  The link target belongs to another tool, so the sync did not write or delete there."
        echo "  Remove the link (or the repo copy) to settle which copy wins."
        echo "  The sync cursor moves past skipped paths, so a later --changed run will not retry them."
        echo "  After removing the link, run a full mirror: bash scripts/sync-to-active.sh"
    fi
    if [[ "$QUARANTINED" -gt 0 || "$GUARD_ERRORS" -gt 0 ]]; then
        echo ""
        echo "CLOBBER-GUARD SUMMARY: $QUARANTINED file(s) had diverged active edits, preserved under:"
        echo "  $QUARANTINE_ROOT"
        [[ "$GUARD_ERRORS" -gt 0 ]] && echo "  $GUARD_ERRORS file(s) NOT synced (quarantine failed) -- resolve manually"
        echo "  Review, salvage what you need, then delete that dir yourself. It is never auto-purged."
    fi
    # A quarantine FAILURE means files were left unsynced -- automated callers
    # (health_check drift remediation) must see a non-zero exit, not success.
    [[ "$GUARD_ERRORS" -gt 0 ]] && return 1
    return 0
}

load_manifest

# JSON-validated copy for .claude/project-registry.json (repo = canonical, active = mirror).
# Never propagates a corrupt registry: parse must succeed before the copy happens.
copy_registry() {
    local src="$REPO_CLAUDE/project-registry.json"
    local dst="$ACTIVE_CLAUDE/project-registry.json"
    [[ -f "$src" ]] || return 0
    # The guard decides first, so a dry run never claims a copy a real run would skip.
    link_guard_blocks "$dst" && return 0
    if $DRY_RUN; then
        echo "[DRY RUN] Would copy: $src -> $dst"
        return 0
    fi
    # Distinguish "cannot validate" from "invalid". Conflating them cost a real
    # diagnosis on 2026-07-29: this printed "invalid JSON" for a file that node
    # and PowerShell both parse fine. The actual cause is which bash is running.
    # On this machine `bash` on PATH is WSL (C:\WINDOWS\system32\bash.exe), which
    # has NO node and uses /mnt/c paths; git's hooks use Git Bash, which has node
    # at /c/Program Files/nodejs. So a manual `bash scripts/sync-to-active.sh`
    # silently skipped the registry while blaming the file, and the post-commit
    # path synced it correctly -- which is why nobody noticed.
    if ! command -v node >/dev/null 2>&1; then
        echo "  WARNING: node not on PATH in this shell -- cannot validate project-registry.json, NOT synced"
        echo "           (if this is WSL bash, re-run under Git Bash: it has node)"
        return 0
    fi
    if ! node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$src" 2>/dev/null; then
        echo "  WARNING: repo project-registry.json is invalid JSON -- NOT synced"
        return 0
    fi
    mkdir -p "$ACTIVE_CLAUDE"
    guarded_copy "$src" "$dst"
}

# The global CLAUDE.md and RULES.md install from .claude/templates/<name>.template (2026-10-03).
# They used to be NEVER_SYNC: every template PR needed a hand copy, and a live-only edit (48fd2d4)
# drifted unseen. guarded_copy quarantines a live edit before the template overwrites it.
# NEVER_SYNC still keeps every other CLAUDE.md / RULES.md (e.g. under skills/) out of the mirror.
CORE_TEMPLATES="CLAUDE.md RULES.md"
copy_core_templates() {
    local name
    for name in $CORE_TEMPLATES; do
        guarded_copy "$REPO_CLAUDE/templates/$name.template" "$ACTIVE_CLAUDE/$name"
    done
}

copy_dir() {
    local dir="$1"
    # Optional 2nd arg: dest dir name when it differs from the source name
    # (used by the rules-src -> rules mapping). Defaults to same-name.
    local dst_dir="${2:-$1}"
    local src_path="$REPO_CLAUDE/$dir"
    local dst_path="$ACTIVE_CLAUDE/$dst_dir"

    [[ ! -d "$src_path" ]] && return 0

    # A link at (or above) the sync root skips the whole tree with one LINK-GUARD line.
    sync_root_ok "$dst_path" || return 0

    while IFS= read -r src_file; do
        local rel="${src_file#$src_path/}"
        local dst_file="$dst_path/$rel"

        local base="${src_file##*/}"
        local skip_file=false
        for skip in $NEVER_SYNC; do
            [[ "$base" == "$skip" ]] && skip_file=true && break
        done
        $skip_file && continue
        if [[ "$dir" == "skills" ]] && skill_is_skipped "$rel"; then
            continue
        fi

        guarded_copy "$src_file" "$dst_file"
    done < <(find "$src_path" -type f \
        ! -name "*.pid" ! -name "*.lock" \
        ! -name "_eval-progress.json" ! -name "_parse-validation.js" \
        ! -path "*/.tldr/*" ! -path "*/node_modules/*" ! -path "*/cache/*" ! -path "*/dist/*" \
        ! -path "*/.claude-plugin/types/*" \
        ! -path "*/skills/_snapshots/*" ! -path "*/skills/_archive/*" ! -path "*/skills/.archive/*" \
        ! -path "*/skills/archive/*" ! -path "*/skills/_eval/*" ! -path "*/skills/_sandbox/*" \
        ! -path "*/hooks/archive/*" \
        2>/dev/null)
}

# A skill named by the profile's skipSkills list is not copied. Empty list skips nothing.
skill_is_skipped() {
    local rel="$1" top="${1%%/*}" name
    [[ -n "$SKIP_SKILLS" ]] || return 1
    for name in $SKIP_SKILLS; do
        [[ "$top" == "$name" ]] && return 0
    done
    return 1
}

# -----------------------------------------------------------------------------
# Single-flight lock (atomic mkdir). Concurrent invocations coalesce: a second
# sync sees the held lock and exits 0 quietly instead of running an overlapping
# mirror. Fail-open by design; dry-run never locks (read-only inspection).
# -----------------------------------------------------------------------------
LOCK_DIR="$ACTIVE_CLAUDE/.sync.lock"
LOCK_HELD=false

release_lock() {
    if $LOCK_HELD; then
        rmdir "$LOCK_DIR" 2>/dev/null || true
        LOCK_HELD=false
    fi
    return 0
}

# End of every run. The cursor moves only when the clobber guard reported no failed
# copy (a failed file would otherwise never be retried). Then the lock is released and,
# if a commit queued itself (pending marker) while we held it, this script runs again
# for it -- checked AFTER the release, so no commit can slip in between the last check
# and the release and wait for some later, unrelated sync.
finish_sync() {
    local target="$1" guard_rc=0
    check_state_links   # before the summary, so a blocked state/ is counted in it
    save_manifest
    print_guard_summary || guard_rc=$?
    # Known limit (card main-sync-lock, CLI round 1): the copy reads the working tree, not the commit the gate approved.
    # A HEAD that moved during the copy is only DETECTED here: warn loudly and queue a re-run (it checks the new HEAD).
    if [[ -n "${SYNC_GATE_HEAD:-}" ]] && ! $DRY_RUN; then
        gate_now="$(repo_head)"
        if [[ -n "$gate_now" && "$gate_now" != "$SYNC_GATE_HEAD" ]]; then
            echo "WARNING: HEAD moved during the copy (${SYNC_GATE_HEAD:0:7} -> ${gate_now:0:7}). Copied files may be newer than the commit the gate approved. A new run is queued and checks the new HEAD. This is a warning, not a fix."
            : > "$PENDING_FILE" 2>/dev/null || true
        fi
    fi
    $MODS_COPIED && echo "ccv3-mods changed: running sessions keep the old mod code until /reload-plugins" || true
    [[ $guard_rc -eq 0 ]] && write_cursor "$target"
    release_lock
    [[ $guard_rc -ne 0 ]] && exit 3
    if ! $DRY_RUN && [[ -e "$PENDING_FILE" ]] && pending_consumable; then
        rm -f "$PENDING_FILE"
        $VERBOSE && echo "A commit queued during this run; syncing it now." || true
        exec bash "$SCRIPT_DIR/$(basename "$0")" --changed $( $VERBOSE && echo --verbose || true )
    fi
    exit 0
}

if ! $DRY_RUN; then
    mkdir -p "$ACTIVE_CLAUDE" 2>/dev/null || true
    # Stale-lock guard: steal a lock older than ~120s (a prior run likely died).
    if [[ -d "$LOCK_DIR" ]]; then
        now_ts=$(date +%s 2>/dev/null || echo 0)
        lock_ts=$(stat -c %Y "$LOCK_DIR" 2>/dev/null || stat -f %m "$LOCK_DIR" 2>/dev/null || echo 0)
        if [[ "$now_ts" -gt 0 && "$lock_ts" -gt 0 && $(( now_ts - lock_ts )) -gt 120 ]]; then
            rmdir "$LOCK_DIR" 2>/dev/null || true
        fi
    fi
    if mkdir "$LOCK_DIR" 2>/dev/null; then
        LOCK_HELD=true
        trap release_lock EXIT
    else
        # Leave a marker instead of dropping this commit: the lock holder re-checks
        # it before exiting and syncs whatever landed meanwhile (cursor..HEAD).
        : > "$PENDING_FILE" 2>/dev/null || true
        # The holder may have released the lock (and made its final pending check) between our
        # failed mkdir and the marker write. Then nobody would see the marker, so take the lock
        # and do the sync ourselves (CodeRabbit #46).
        if [[ ! -d "$LOCK_DIR" ]] && mkdir "$LOCK_DIR" 2>/dev/null; then
            LOCK_HELD=true
            trap release_lock EXIT
            rm -f "$PENDING_FILE"
        else
            $VERBOSE && echo "Another sync is already running (lock held); queued for it." || true
            exit 0
        fi
    fi
fi

# -----------------------------------------------------------------------------
# Incremental mode (--changed): copy/delete ONLY what the latest commit touched,
# using the SAME source->dest mapping as the full mirror below. Skips the
# whole-tree walk (dominated by the skills/ subtree) so a docs-only commit never
# re-copies hundreds of unrelated skill files. Renames are not detected (no -M),
# so a moved file shows as D(old)+A(new) and is handled correctly. Full mode is
# left completely intact -- this branch exits before reaching it.
# -----------------------------------------------------------------------------
if $CHANGED; then
    SYNC_AGENT_JSON="$SCRIPT_DIR/sync-agent-json.py"
    AGENT_MD_PATHS=()
    SETTINGS_CHANGED=false

    # Excluded within the rules/agents/skills/scripts/docs subtree -- mirrors the
    # find filters in copy_dir() plus NEVER_SYNC by basename. Returns 0 = excluded.
    changed_is_excluded() {
        local p="$1" base="${1##*/}" skip
        case "$base" in
            *.pid|*.lock) return 0 ;;
        esac
        for skip in $NEVER_SYNC; do
            [[ "$base" == "$skip" ]] && return 0
        done
        case "/$p/" in
            */.tldr/*|*/node_modules/*|*/cache/*|*/dist/*) return 0 ;;
            */.claude-plugin/types/*) return 0 ;;   # engine-written, see SYNC_SUBDIRS
            */skills/_snapshots/*|*/skills/_archive/*|*/skills/.archive/*) return 0 ;;
            */skills/archive/*|*/skills/_eval/*|*/skills/_sandbox/*) return 0 ;;
            */hooks/archive/*) return 0 ;;
        esac
        case "$base" in
            _eval-progress.json|_parse-validation.js) return 0 ;;
        esac
        case "$p" in
            .claude/skills/*)
                skill_is_skipped "${p#.claude/skills/}" && return 0
                ;;
        esac
        return 1
    }

    # Map a repo-relative path to its active-tree dest, or echo nothing if the
    # path is not one full mode would sync. Order matters: SYNC_DIRS subtrees are
    # matched before the top-level .claude/*.md rule (case '*' spans '/').
    changed_map_target() {
        local p="$1" rest skip
        case "$p" in
            # rules-src -> rules. Must be matched BEFORE the same-name subtrees.
            # Deliberately NO `.claude/rules/*` case: that path is no longer a sync
            # source, so the 46 D-entries produced by the rules -> rules-src rename
            # map to nothing and cannot delete ~/.claude/rules/. That matters because
            # renames are not detected here (no -M): a move appears as D(old)+A(new),
            # and `.claude/rules-src/x` sorts BEFORE `.claude/rules/x` ('-' < '/'),
            # so the add would be copied and the delete would then remove it.
            .claude/rules-src/*)
                changed_is_excluded "$p" && return 0
                printf '%s\n' "$ACTIVE_CLAUDE/rules/${p#.claude/rules-src/}"
                ;;
            # commands-src -> commands. Same reason as rules-src: a rename shows up
            # as D(old)+A(new), and a .claude/commands/* case would delete the dest
            # the add just copied. There is no .claude/commands/* case.
            .claude/commands-src/*)
                changed_is_excluded "$p" && return 0
                printf '%s\n' "$ACTIVE_CLAUDE/commands/${p#.claude/commands-src/}"
                ;;
            .claude/agents/*|.claude/skills/*|.claude/scripts/*|.claude/docs/*|.claude/rules-ondemand/*|.claude/plugins/claude-hud/*|.claude/plugins/ccv3-mods/*)
                changed_is_excluded "$p" && return 0
                printf '%s\n' "$ACTIVE_CLAUDE/${p#.claude/}"
                ;;
            .claude/hooks/dist/*.mjs|.claude/hooks/dist/sh-syntax.wasm|.claude/hooks/dist/sh-syntax-wasm_exec.cjs|.claude/hooks/dist/shell-ast-walk.ps1|.claude/hooks/dist/malicious-packages.json)
                # The last four are the files the hooks read at run time, beside the bundles (hooks/scripts/copy-parser-assets.mjs).
                rest="${p#.claude/hooks/dist/}"
                [[ "$rest" == */* ]] && return 0   # top-level dist only
                printf '%s\n' "$ACTIVE_CLAUDE/hooks/dist/$rest"
                ;;
            .claude/hooks/*.sh|.claude/hooks/*.py|.claude/hooks/*.mjs|.claude/hooks/*.ps1|.claude/hooks/package.json|.claude/hooks/package-lock.json|.claude/hooks/tsconfig.json)
                rest="${p#.claude/hooks/}"
                [[ "$rest" == */* ]] && return 0   # top-level hooks/ files only (hooks/src excluded)
                printf '%s\n' "$ACTIVE_CLAUDE/hooks/$rest"
                ;;
            .claude/templates/ralph/*)
                rest="${p#.claude/templates/ralph/}"
                [[ "$rest" == */* ]] && return 0   # files directly under templates/ralph
                printf '%s\n' "$ACTIVE_CLAUDE/templates/ralph/$rest"
                ;;
            .claude/*.md)
                rest="${p#.claude/}"
                [[ "$rest" == */* ]] && return 0   # top-level .claude/*.md only
                for skip in $NEVER_SYNC; do
                    [[ "$rest" == "$skip" ]] && return 0
                done
                printf '%s\n' "$ACTIVE_CLAUDE/$rest"
                ;;
            opc/scripts/core/project_memory.py)
                printf '%s\n' "$ACTIVE_CLAUDE/scripts/core/project_memory.py"
                ;;
            .claude/project-registry.json)
                printf '%s\n' "$ACTIVE_CLAUDE/project-registry.json"
                ;;
            .claude/templates/CLAUDE.md.template|.claude/templates/RULES.md.template)
                rest="${p#.claude/templates/}"
                printf '%s\n' "$ACTIVE_CLAUDE/${rest%.template}"
                ;;
        esac
        return 0
    }

    # Content- AND clobber-guarded copy (routes through guarded_copy).
    changed_copy_one() {
        guarded_copy "$1" "$2"
    }

    # Sync every path that changed between two commits ($1 = base, $2 = target).
    changed_sync_range() {
    local range_base="$1" range_target="$2"
    while IFS=$'\t' read -r status path _rest; do
        [[ -z "$status" || -z "$path" ]] && continue
        st="${status:0:1}"
        dst="$(changed_map_target "$path")"
        [[ -z "$dst" ]] && continue

        case "$path" in
            .claude/agents/*.md) AGENT_MD_PATHS+=("$path") ;;
        esac
        [[ "$path" == ".claude/settings.json" ]] && SETTINGS_CHANGED=true

        if [[ "$st" == "D" ]]; then
            # Load-bearing singleton: never auto-delete the active registry mirror
            # (memory scoping + roadmap contamination guard read it).
            if [[ "$path" == ".claude/project-registry.json" ]]; then
                echo "  WARNING: project-registry.json deleted in repo -- active mirror kept"
                continue
            fi
            # Every session loads ~/.claude/CLAUDE.md: a deleted template never deletes it.
            case "$path" in
                .claude/templates/CLAUDE.md.template|.claude/templates/RULES.md.template)
                    rest="${path#.claude/templates/}"
                    echo "  WARNING: $rest deleted in repo -- active ${rest%.template} kept"
                    continue
                    ;;
            esac
            # Conservative delete: only within the active subtree we just mapped.
            # (Full mode never deletes; this is a strict, scoped improvement.)
            case "$dst" in
                "$ACTIVE_CLAUDE"/*)
                    if [[ -e "$dst" || -L "$dst" ]]; then
                        if link_guard_blocks "$dst"; then
                            :   # a link at or above dst: never delete through it
                        elif $DRY_RUN; then
                            echo "[DRY RUN] Would delete: $dst"
                        else
                            rm -f "$dst"
                            manifest_unset "${dst#$ACTIVE_CLAUDE/}"
                            $VERBOSE && echo "Deleted: ${dst#$ACTIVE_CLAUDE/}" || true
                            # Remove parent dirs the delete left empty (a deleted skill
                            # used to leave an empty skills/<name>/ behind). Stops below
                            # the top-level subtree, so ~/.claude/skills itself is kept.
                            prune_dir="$(dirname "$dst")"
                            # Every parent was link-checked above, so none of them is a link here.
                            while [[ "$prune_dir" == "$ACTIVE_CLAUDE"/*/* && ! -L "$prune_dir" ]] && rmdir "$prune_dir" 2>/dev/null; do
                                prune_dir="$(dirname "$prune_dir")"
                            done
                        fi
                    fi
                    ;;
            esac
        elif [[ "$path" == ".claude/project-registry.json" ]]; then
            copy_registry
        else
            changed_copy_one "$REPO_ROOT/$path" "$dst"
        fi
    # Explicit HEAD^1..HEAD: a plain `diff-tree HEAD` prints NOTHING for a merge
    # commit, so after fast-forwarding to a PR merge this synced 0 of 177
    # changed files (2026-09-22, PR #39). Do not use `-m --first-parent`:
    # diff-tree ignores --first-parent and -m then diffs against EVERY parent
    # (merge 2f5c761: 32 paths vs 10 from the first parent). Two explicit trees
    # give exactly what the commit or merge brought in; for an ordinary commit
    # this equals the old form. A root commit has no HEAD^1 and syncs nothing,
    # as before. The base is now the sync cursor when it is valid (see below).
    done < <(git -C "$REPO_ROOT" diff-tree --no-commit-id --name-status -r "$range_base" "$range_target" 2>/dev/null)
    }

    # Base: the cursor when it is an ancestor of HEAD, else HEAD^1 (first run, or
    # the cursor file is missing). A cursor that is NOT an ancestor (main was reset
    # or rewritten) means the diff cannot be trusted, so fall back to the full
    # mirror below instead of guessing.
    sync_target="${SYNC_GATE_HEAD:-$(repo_head)}"
    sync_base=""
    if [[ -s "$CURSOR_FILE" ]]; then
        sync_cursor="$(tr -d '\r\n ' < "$CURSOR_FILE")"
        if git -C "$REPO_ROOT" merge-base --is-ancestor "$sync_cursor" "$sync_target" 2>/dev/null; then
            sync_base="$sync_cursor"
        else
            echo "  Sync cursor $sync_cursor is not an ancestor of the commit to sync; running the full mirror instead."
            echo "  The full mirror never deletes: files removed from main since that cursor may remain in ~/.claude. Run /sync-drift to find them."
            CHANGED=false
        fi
    else
        sync_base="$sync_target^1"
    fi
fi

if $CHANGED; then
    changed_sync_range "$sync_base" "$sync_target"

    # Commits that landed while we held the lock left a pending marker. Sync them
    # now rather than dropping them (the old lock-contention loss).
    # A gated run whose HEAD moved leaves the marker: finish_sync starts a fresh run, and that run is gated.
    while [[ -e "$PENDING_FILE" ]] && ! $DRY_RUN && pending_consumable \
        && [[ -z "$SYNC_GATE_HEAD" || "$(repo_head)" == "$SYNC_GATE_HEAD" ]]; do
        rm -f "$PENDING_FILE"
        next_target="${SYNC_GATE_HEAD:-$(repo_head)}"   # a gated run never takes a later commit, so it stops here
        [[ -z "$next_target" || "$next_target" == "$sync_target" ]] && break
        $VERBOSE && echo "Catching up queued commits: ${sync_target:0:7}..${next_target:0:7}" || true
        changed_sync_range "$sync_target" "$next_target"
        sync_target="$next_target"
    done

    # Conditional agent .json sidecar regen -- only when an agent .md changed
    # (full mode runs it unconditionally). The regen writes .json into the repo
    # agents dir, which the diff set above does NOT include, so we then copy the
    # freshly-regenerated sibling .json sidecars into the active tree.
    if [[ ${#AGENT_MD_PATHS[@]} -gt 0 && -f "$SYNC_AGENT_JSON" ]]; then
        if $DRY_RUN; then
            echo "[DRY RUN] Would regenerate agent .json sidecars from .md frontmatter"
        else
            $VERBOSE && echo "Regenerating agent .json sidecars..." || true
            python "$SYNC_AGENT_JSON" --target "$REPO_CLAUDE/agents" --apply \
                $( $VERBOSE && echo "--verbose" || true ) 2>&1 \
                | python -c "import json,sys; d=json.load(sys.stdin); print(f'  agent-json-sync: {d[\"summary\"][\"updated\"]} updated, {d[\"summary\"][\"no_change\"]} unchanged')" \
                || echo "  Warning: agent .json sidecar sync failed (non-fatal)"
        fi
        for md_path in "${AGENT_MD_PATHS[@]}"; do
            json_dst="$(changed_map_target "${md_path%.md}.json")"
            [[ -n "$json_dst" ]] && changed_copy_one "$REPO_ROOT/${md_path%.md}.json" "$json_dst"
        done
    fi

    $VERBOSE && echo "Incremental sync complete: continuous-claude -> ~/.claude" || true
    finish_sync "$sync_target"
fi

# Full mirror: record the commit we START from. A commit that lands while the tree is
# being copied queues itself (pending marker) and is synced by finish_sync's re-run;
# recording HEAD at the END would mark that commit synced when some of its files
# were visited before it landed.
FULL_START="${SYNC_GATE_HEAD:-$(repo_head)}"

# Regenerate .json sidecars from .md frontmatter before copying agents.
# This ensures any .md edits are reflected in the .json files that claude_spawn.py reads.
SYNC_AGENT_JSON="$SCRIPT_DIR/sync-agent-json.py"
if [[ -f "$SYNC_AGENT_JSON" ]]; then
    if $DRY_RUN; then
        echo "[DRY RUN] Would regenerate agent .json sidecars from .md frontmatter"
    else
        $VERBOSE && echo "Regenerating agent .json sidecars..." || true
        python "$SYNC_AGENT_JSON" --target "$REPO_CLAUDE/agents" --apply \
            $( $VERBOSE && echo "--verbose" || true ) 2>&1 \
            | python -c "import json,sys; d=json.load(sys.stdin); print(f'  agent-json-sync: {d[\"summary\"][\"updated\"]} updated, {d[\"summary\"][\"no_change\"]} unchanged')" \
            || echo "  Warning: agent .json sidecar sync failed (non-fatal)"
    fi
fi

for dir in $SYNC_DIRS $SYNC_SUBDIRS; do
    copy_dir "$dir"
done

# rules: repo .claude/rules-src/ -> active ~/.claude/rules/ (see SYNC_DIRS note).
copy_dir "$RULES_SRC_DIR" "$RULES_DST_DIR"
# commands: repo .claude/commands-src/ -> active ~/.claude/commands/.
copy_dir "$COMMANDS_SRC_DIR" "$COMMANDS_DST_DIR"

# Sync the project registry (repo canonical -> active mirror, JSON-validated)
copy_registry

# Install the global CLAUDE.md and RULES.md from their templates (clobber-guarded)
copy_core_templates

# Sync top-level .claude/*.md files (canonical entry points / redirect stubs)
# mkdir -p the target root first -- a fresh-install machine may not have ~/.claude/
# yet, and `cp file dir/` requires the dir to exist.
$DRY_RUN || mkdir -p "$ACTIVE_CLAUDE"
for src_file in "$REPO_CLAUDE"/*.md; do
    [[ ! -f "$src_file" ]] && continue
    base="${src_file##*/}"
    skip_file=false
    for skip in $NEVER_SYNC; do
        [[ "$base" == "$skip" ]] && skip_file=true && break
    done
    $skip_file && continue
    dst_file="$ACTIVE_CLAUDE/$base"
    guarded_copy "$src_file" "$dst_file"
done

for pattern in "hooks/*.sh" "hooks/*.py" "hooks/*.mjs" "hooks/*.ps1" "hooks/package.json" "hooks/package-lock.json" "hooks/tsconfig.json"; do
    for src_file in $REPO_CLAUDE/$pattern; do
        [[ ! -f "$src_file" ]] && continue
        rel="${src_file#$REPO_CLAUDE/}"
        dst_file="$ACTIVE_CLAUDE/$rel"
        guarded_copy "$src_file" "$dst_file"
    done
done

# Sync hooks/dist/*.mjs (built hook bundles) and the four files the hooks read beside them (three for the shell parser, the blocklist)
DIST_SRC="$REPO_CLAUDE/hooks/dist"
DIST_DST="$ACTIVE_CLAUDE/hooks/dist"
if [[ -d "$DIST_SRC" ]] && sync_root_ok "$DIST_DST"; then
    for src_file in "$DIST_SRC"/*.mjs "$DIST_SRC"/sh-syntax.wasm "$DIST_SRC"/sh-syntax-wasm_exec.cjs "$DIST_SRC"/shell-ast-walk.ps1 "$DIST_SRC"/malicious-packages.json; do
        [[ ! -f "$src_file" ]] && continue
        local_name="${src_file##*/}"
        dst_file="$DIST_DST/$local_name"
        guarded_copy "$src_file" "$dst_file"
    done
fi

# Sync templates/ralph/ (prompt templates for Ralph agents)
TEMPLATES_SRC="$REPO_CLAUDE/templates/ralph"
TEMPLATES_DST="$ACTIVE_CLAUDE/templates/ralph"
if [[ -d "$TEMPLATES_SRC" ]] && sync_root_ok "$TEMPLATES_DST"; then
    for src_file in "$TEMPLATES_SRC"/*; do
        [[ ! -f "$src_file" ]] && continue
        local_name="${src_file##*/}"
        dst_file="$TEMPLATES_DST/$local_name"
        guarded_copy "$src_file" "$dst_file"
    done
fi

# Sync opc/scripts/core/project_memory.py → scripts/core/ (needed by memory-awareness.ts)
CORE_SRC="$REPO_ROOT/opc/scripts/core/project_memory.py"
CORE_DST="$ACTIVE_CLAUDE/scripts/core/project_memory.py"
guarded_copy "$CORE_SRC" "$CORE_DST"

# Sync scripts/ralph/*.py (create target directory if needed for fresh installs)
RALPH_SRC="$REPO_CLAUDE/scripts/ralph"
RALPH_DST="$ACTIVE_CLAUDE/scripts/ralph"
if [[ -d "$RALPH_SRC" ]] && sync_root_ok "$RALPH_DST"; then
    for src_file in "$RALPH_SRC"/*.py; do
        [[ ! -f "$src_file" ]] && continue
        local_name="${src_file##*/}"
        dst_file="$RALPH_DST/$local_name"
        guarded_copy "$src_file" "$dst_file"
    done
fi

# Build step removed (CCv3 WS-0.3 structural fix): dist is pre-built in the repo and copied to active by the hooks/dist block above. No build-from-active-src.

# Install the selected profile next to the active tree so scheduled scripts
# that run from ~/.claude can read it. The state file records the name.
if [[ -n "$PROFILE_NAME" && -z "$PROFILE_WARN" && -f "$REPO_ROOT/machine/$PROFILE_NAME.json" ]]; then
    if $DRY_RUN; then
        echo "[DRY RUN] Would install machine/$PROFILE_NAME.json into ~/.claude/machine/"
    else
        mkdir -p "$ACTIVE_CLAUDE/machine" "$ACTIVE_CLAUDE/state"
        guarded_copy "$REPO_ROOT/machine/$PROFILE_NAME.json" "$ACTIVE_CLAUDE/machine/$PROFILE_NAME.json"
        printf '%s\n' "$PROFILE_NAME" > "$ACTIVE_CLAUDE/state/machine-profile"
    fi
fi

# Verification: compare file counts between source and target
if ! $DRY_RUN; then
    VERIFY_FAIL=0
    echo "Verification:"

    verify_dir() {
        local label="$1" src_dir="$2" dst_dir="$3" pattern="$4"
        if [[ ! -d "$src_dir" ]]; then
            return 0
        fi
        if [[ ! -d "$dst_dir" ]]; then
            echo "  $label: SKIPPED (target dir absent)"
            return 0
        fi
        local src_count dst_count
        if [[ -n "$pattern" ]]; then
            src_count=$(find "$src_dir" -maxdepth 1 -name "$pattern" -type f 2>/dev/null | wc -l)
            dst_count=$(find "$dst_dir" -maxdepth 1 -name "$pattern" -type f 2>/dev/null | wc -l)
        else
            src_count=$(find "$src_dir" -type f ! -name "*.pid" ! -name "*.lock" ! -path "*/.tldr/*" ! -path "*/node_modules/*" ! -path "*/cache/*" ! -path "*/dist/*" 2>/dev/null | wc -l)
            dst_count=$(find "$dst_dir" -type f ! -name "*.pid" ! -name "*.lock" ! -path "*/.tldr/*" ! -path "*/node_modules/*" ! -path "*/cache/*" ! -path "*/dist/*" 2>/dev/null | wc -l)
        fi
        src_count=$(echo "$src_count" | tr -d ' ')
        dst_count=$(echo "$dst_count" | tr -d ' ')
        if [[ "$src_count" -eq "$dst_count" ]]; then
            echo "  $label: OK ($src_count files)"
        else
            echo "  $label: MISMATCH (source=$src_count, target=$dst_count)"
            VERIFY_FAIL=1
        fi
    }

    for dir in $SYNC_DIRS; do
        verify_dir "$dir" "$REPO_CLAUDE/$dir" "$ACTIVE_CLAUDE/$dir"
    done
    # A SYNC_SUBDIRS target also holds files the tool writes itself, so a count cannot match:
    # check that every repo file is present instead.
    for dir in $SYNC_SUBDIRS; do
        [[ -d "$REPO_CLAUDE/$dir" ]] || continue
        missing=0
        while IFS= read -r src_file; do
            [[ -f "$ACTIVE_CLAUDE/$dir/${src_file#$REPO_CLAUDE/$dir/}" ]] || missing=$((missing+1))
        done < <(find "$REPO_CLAUDE/$dir" -type f ! -path "*/.claude-plugin/types/*" 2>/dev/null)
        if [[ "$missing" -eq 0 ]]; then
            echo "  $dir: OK (every repo file present)"
        else
            echo "  $dir: MISMATCH ($missing repo file(s) missing in target)"
            VERIFY_FAIL=1
        fi
    done
    verify_dir "commands" "$REPO_CLAUDE/$COMMANDS_SRC_DIR" "$ACTIVE_CLAUDE/$COMMANDS_DST_DIR"
    verify_dir "hooks/dist (*.mjs)" "$REPO_CLAUDE/hooks/dist" "$ACTIVE_CLAUDE/hooks/dist" "*.mjs"
    verify_dir "hooks/dist (sh-syntax files)" "$REPO_CLAUDE/hooks/dist" "$ACTIVE_CLAUDE/hooks/dist" "sh-syntax*"
    verify_dir "hooks/dist (shell-ast-walk.ps1)" "$REPO_CLAUDE/hooks/dist" "$ACTIVE_CLAUDE/hooks/dist" "shell-ast-walk.ps1"
    verify_dir "hooks/dist (malicious-packages.json)" "$REPO_CLAUDE/hooks/dist" "$ACTIVE_CLAUDE/hooks/dist" "malicious-packages.json"
    verify_dir "scripts/ralph (*.py)" "$REPO_CLAUDE/scripts/ralph" "$ACTIVE_CLAUDE/scripts/ralph" "*.py"
    verify_dir "templates/ralph" "$REPO_CLAUDE/templates/ralph" "$ACTIVE_CLAUDE/templates/ralph"

    if [[ "$VERIFY_FAIL" -eq 1 ]]; then
        echo "  WARNING: Some directories have file count mismatches"
        # find does not enter a link, so a linked subtree counts as absent in the target.
        if [[ "$LINK_SKIPPED" -gt 0 ]]; then
            echo "  NOTE: $LINK_SKIPPED path(s) were skipped by LINK-GUARD above; a count mismatch is expected for them, not a copy failure."
        fi
    fi
fi

$VERBOSE && echo "Sync complete: continuous-claude -> ~/.claude" || true
finish_sync "$FULL_START"

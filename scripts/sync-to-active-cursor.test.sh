#!/usr/bin/env bash
# Fixture test for scripts/sync-to-active.sh: branch guard, sync cursor, lock
# queueing and empty-dir pruning (2026-09-23 Opus 5.5 eval, proposal P25).
#
# Runs the REAL script inside a throwaway git repo with HOME pointed at a
# throwaway ~/.claude, the same way sync-claude-mapping.test.sh does.
#
# Usage (Git Bash, not WSL): bash scripts/sync-to-active-cursor.test.sh
set -u
# Never let an inherited GIT_DIR (e.g. when run from a git hook) point the fixture's
# git calls at the caller's repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_PREFIX GIT_NAMESPACE

SCRIPT_DIR="$( cd "$( dirname "$0" )" && pwd )"
REAL="$SCRIPT_DIR/sync-to-active.sh"
FIX="$(mktemp -d)"
trap 'rm -rf "$FIX"' EXIT

REPO="$FIX/repo"; HOMEDIR="$FIX/home"; ACT="$HOMEDIR/.claude"
mkdir -p "$REPO/scripts" "$REPO/.claude/rules-src" "$REPO/.claude/skills" "$ACT"
cp "$REAL" "$REPO/scripts/sync-to-active.sh"

g() { git -C "$REPO" -c user.name=fixture -c user.email=fixture@example.invalid "$@" >/dev/null 2>&1; }
sync() { HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" "$@" 2>&1; }
commit() { g add -A; g commit -q -m "$1"; }

pass=0; fail=0
chk() { if [ "$2" = "1" ]; then echo "  PASS  $1"; pass=$((pass+1));
        else echo "  FAIL  $1"; fail=$((fail+1)); fi; }
has() { [ -e "$1" ] && echo 1 || echo 0; }
not() { [ -e "$1" ] && echo 0 || echo 1; }

g init -q -b main
printf 'seed\n' > "$REPO/.claude/rules-src/seed.md"
commit seed
sync >/dev/null   # full mirror; writes the first cursor

echo "=== T1: cursor catches up every commit since the last sync ==="
printf 'b\n' > "$REPO/.claude/rules-src/b.md"; commit b
printf 'c\n' > "$REPO/.claude/rules-src/c.md"; commit c
sync --changed >/dev/null
chk "b.md synced (the old HEAD^1..HEAD diff missed it)" "$(has "$ACT/rules/b.md")"
chk "c.md synced" "$(has "$ACT/rules/c.md")"
chk "cursor = HEAD" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse HEAD)" ] && echo 1 || echo 0)"

echo "=== T2: a feature branch does not sync ==="
g checkout -q -b feat
printf 'feat\n' > "$REPO/.claude/rules-src/feat.md"; commit feat
out="$(sync --changed)"
chk "skip message printed" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 1 || echo 0)"
chk "feat.md NOT live before merge" "$(not "$ACT/rules/feat.md")"
SYNC_ALLOW_BRANCH=1 sync --changed >/dev/null
chk "SYNC_ALLOW_BRANCH=1 overrides" "$(has "$ACT/rules/feat.md")"
rm -f "$ACT/rules/feat.md"
g checkout -q main
g merge -q --no-ff feat -m "merge feat"
sync --changed >/dev/null
chk "after merge to main, the first sync brings feat.md in" "$(has "$ACT/rules/feat.md")"

echo "=== T3: a linked worktree on main does not sync ==="
g checkout -q -b dev
g worktree add -q "$FIX/wt" main
printf 'wt\n' > "$FIX/wt/.claude/rules-src/wt.md"
git -C "$FIX/wt" -c user.name=f -c user.email=f@example.invalid add -A >/dev/null 2>&1
git -C "$FIX/wt" -c user.name=f -c user.email=f@example.invalid commit -q -m wt >/dev/null 2>&1
out="$(HOME="$HOMEDIR" bash "$FIX/wt/scripts/sync-to-active.sh" --changed 2>&1)"
chk "worktree run skipped" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 1 || echo 0)"
chk "wt.md NOT live" "$(not "$ACT/rules/wt.md")"
g worktree remove --force "$FIX/wt"
g checkout -q main

echo "=== T4: a held lock queues the commit instead of dropping it ==="
printf 'd\n' > "$REPO/.claude/rules-src/d.md"; commit d
mkdir "$ACT/.sync.lock"
sync --changed >/dev/null
chk "locked-out run leaves the pending marker" "$(has "$ACT/.sync.pending")"
chk "nothing copied while locked" "$(not "$ACT/rules/d.md")"
rmdir "$ACT/.sync.lock"
printf 'e\n' > "$REPO/.claude/rules-src/e.md"; commit e
sync --changed >/dev/null
chk "next run syncs the queued commit (d.md)" "$(has "$ACT/rules/d.md")"
chk "and its own commit (e.md)" "$(has "$ACT/rules/e.md")"
chk "pending marker cleared" "$(not "$ACT/.sync.pending")"

echo "=== T5: deleting a skill removes its now-empty folder ==="
mkdir -p "$REPO/.claude/skills/gone"
printf -- '---\nname: gone\n---\n' > "$REPO/.claude/skills/gone/SKILL.md"; commit add-skill
sync --changed >/dev/null
chk "skill synced" "$(has "$ACT/skills/gone/SKILL.md")"
rm -rf "$REPO/.claude/skills/gone"; commit del-skill
sync --changed >/dev/null
chk "skill file deleted" "$(not "$ACT/skills/gone/SKILL.md")"
chk "empty skills/gone/ folder removed" "$(not "$ACT/skills/gone")"
chk "skills/ itself kept" "$(has "$ACT/skills")"

echo "=== T6: a cursor that is not an ancestor falls back to the full mirror ==="
printf 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n' > "$ACT/state/sync-cursor"
printf 'f\n' > "$REPO/.claude/rules-src/f.md"; commit f
out="$(sync --changed)"
chk "fallback message printed" "$(printf '%s' "$out" | grep -q 'running the full mirror' && echo 1 || echo 0)"
chk "full mirror synced f.md" "$(has "$ACT/rules/f.md")"
chk "cursor repaired to HEAD" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse HEAD)" ] && echo 1 || echo 0)"

echo "=== T7: a pending marker left at the end triggers one more run, then clears ==="
printf 'g\n' > "$REPO/.claude/rules-src/g.md"; commit g
: > "$ACT/.sync.pending"
sync --changed >/dev/null; rc=$?
chk "exit 0" "$( [ "$rc" -eq 0 ] && echo 1 || echo 0)"
chk "g.md synced" "$(has "$ACT/rules/g.md")"
chk "marker cleared by the re-run" "$(not "$ACT/.sync.pending")"
chk "lock released" "$(not "$ACT/.sync.lock")"

echo "=== T8: an inherited GIT_DIR (as in a git hook) does not redirect the checks ==="
OTHER="$FIX/other"; mkdir -p "$OTHER"
git -C "$OTHER" init -q -b feature-elsewhere >/dev/null 2>&1
printf 'h\n' > "$REPO/.claude/rules-src/h.md"; commit h
out="$(GIT_DIR="$OTHER/.git" HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" --changed 2>&1)"
chk "not skipped as 'feature-elsewhere'" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 0 || echo 1)"
chk "h.md synced from the fixture repo" "$(has "$ACT/rules/h.md")"

echo "=== T9: the post-commit hook shows a skip off main and logs the detached sync on main ==="
# The REAL scripts/post-commit-hook.sh, installed in the fixture repo, fired by real commits.
cp "$SCRIPT_DIR/post-commit-hook.sh" "$REPO/.git/hooks/post-commit"; chmod +x "$REPO/.git/hooks/post-commit"
LOG="$HOMEDIR/.claude/logs/post-commit-sync.log"
hook_commit() {  # hook_commit <message>: real commit, HOME in the fixture, hook output returned
    git -C "$REPO" add -A >/dev/null 2>&1
    HOME="$HOMEDIR" git -C "$REPO" -c user.name=fixture -c user.email=fixture@example.invalid commit -q -m "$1" 2>&1
}
g checkout -q -b feat9
printf 'i\n' > "$REPO/.claude/rules-src/i.md"
out="$(hook_commit i)"
chk "feature-branch commit prints 'Sync skipped' from the hook" "$(printf '%s' "$out" | grep -q 'Sync skipped: feat9 is not main' && echo 1 || echo 0)"
sleep 2
chk "feature-branch commit writes no sync log" "$(not "$LOG")"
chk "i.md NOT live" "$(not "$ACT/rules/i.md")"
g checkout -q main
printf 'j\n' > "$REPO/.claude/rules-src/j.md"
out="$(hook_commit j)"
chk "main commit does not print 'Sync skipped'" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 0 || echo 1)"
for _ in $(seq 1 150); do
    [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor" 2>/dev/null)" = "$(git -C "$REPO" rev-parse HEAD)" ] && break
    sleep 0.2
done
chk "main commit appends a timestamped header to the log" "$(grep -qE '^=== [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]+.* post-commit sync \(main' "$LOG" 2>/dev/null && echo 1 || echo 0)"
chk "detached sync ran and moved the cursor to HEAD" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse HEAD)" ] && echo 1 || echo 0)"
chk "j.md synced by the hook" "$(has "$ACT/rules/j.md")"
rm -f "$REPO/.git/hooks/post-commit"

echo "=== T10: a detached worktree at main syncs from a feature-branch checkout (land-pr.ps1 path) ==="
# The primary checkout sits on a feature branch; main moved on (a PR merged). land-pr.ps1 adds a
# detached worktree of main and runs the sync there with SYNC_MAIN_DETACHED=1.
g checkout -q -b feat10
printf 'only-on-feat10\n' > "$REPO/.claude/rules-src/feat10-only.md"; commit feat10
g checkout -q main
printf 'k\n' > "$REPO/.claude/rules-src/k.md"; commit k
g checkout -q feat10
WT10="$FIX/land-pr-sync"
g worktree add --detach "$WT10" main
wt_sync() { ( cd "$WT10" && HOME="$HOMEDIR" SYNC_MAIN_DETACHED=1 bash "$WT10/scripts/sync-to-active.sh" --changed 2>&1 ); }
out="$(wt_sync)"
chk "run not skipped" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 0 || echo 1)"
chk "k.md (new on main) synced" "$(has "$ACT/rules/k.md")"
chk "feat10-only.md (feature branch) NOT live" "$(not "$ACT/rules/feat10-only.md")"
chk "cursor = main (the worktree run moves it)" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse main)" ] && echo 1 || echo 0)"
chk "no quarantine dir" "$(not "$ACT/.sync-quarantine")"
chk "primary checkout still on feat10" "$( [ "$(git -C "$REPO" rev-parse --abbrev-ref HEAD)" = "feat10" ] && echo 1 || echo 0)"
# Guard, part 1: no flag. The worktree is detached EXACTLY at main, so only the missing
# SYNC_MAIN_DETACHED flag can cause the skip (HEAD == main would otherwise pass the guard). The
# cursor is parked one commit behind so a wrongly passing run would visibly move it.
git -C "$WT10" checkout -q --detach main >/dev/null 2>&1
chk "fixture: worktree is exactly at main" "$( [ "$(git -C "$WT10" rev-parse HEAD)" = "$(git -C "$REPO" rev-parse main)" ] && echo 1 || echo 0)"
git -C "$REPO" rev-parse 'main~1' > "$ACT/state/sync-cursor"
out="$( cd "$WT10" && HOME="$HOMEDIR" bash "$WT10/scripts/sync-to-active.sh" --changed 2>&1 )"
chk "no flag: a detached worktree AT main is skipped" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 1 || echo 0)"
chk "no flag: cursor did not move" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse 'main~1')" ] && echo 1 || echo 0)"
git -C "$REPO" rev-parse main > "$ACT/state/sync-cursor"
# Guard, part 2: with the flag, a detached HEAD that is not main's commit is skipped.
printf 'l\n' > "$REPO/.claude/rules-src/l.md"; g checkout -q main; commit l; g checkout -q feat10
git -C "$WT10" checkout -q --detach feat10 >/dev/null 2>&1
out2="$(wt_sync)"
chk "detached at a non-main commit is skipped even with the flag" "$(printf '%s' "$out2" | grep -q 'Sync skipped' && echo 1 || echo 0)"
chk "feat10-only.md still NOT live" "$(not "$ACT/rules/feat10-only.md")"
chk "cursor did not move to the feature commit" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" != "$(git -C "$REPO" rev-parse feat10)" ] && echo 1 || echo 0)"

# X4: a queued .sync.pending must survive a detached-worktree run when main moved past the worktree.
# The worktree sits at main (commit l). A sha256sum shim moves main to commit m and queues the marker
# after the guard passed, the way a second land-pr run would mid-sync.
g checkout -q -b side10 main; printf 'm\n' > "$REPO/.claude/rules-src/m.md"; commit m; g checkout -q feat10
git -C "$WT10" checkout -q --detach main >/dev/null 2>&1
SHIM="$FIX/shim"; mkdir -p "$SHIM"
SHIM_REAL_SHA="$(command -v sha256sum)"; SHIM_MSHA="$FIX/shim-msha"; SHIM_DONE="$FIX/shim-done"
git -C "$REPO" rev-parse side10 > "$SHIM_MSHA"
cat > "$SHIM/sha256sum" <<'SHIMEOF'
#!/usr/bin/env bash
if [ ! -e "$SHIM_DONE" ]; then
    : > "$SHIM_DONE"
    git -C "$SHIM_REPO" update-ref refs/heads/main "$(cat "$SHIM_MSHA")"
    : > "$SHIM_ACT/.sync.pending"
fi
exec "$SHIM_REAL_SHA" "$@"
SHIMEOF
chmod +x "$SHIM/sha256sum"
git -C "$REPO" rev-parse 'main~1' > "$ACT/state/sync-cursor"
out="$( cd "$WT10" && PATH="$SHIM:$PATH" SHIM_REPO="$REPO" SHIM_ACT="$ACT" SHIM_MSHA="$SHIM_MSHA" SHIM_DONE="$SHIM_DONE" SHIM_REAL_SHA="$SHIM_REAL_SHA" \
    HOME="$HOMEDIR" SYNC_MAIN_DETACHED=1 bash "$WT10/scripts/sync-to-active.sh" --changed 2>&1 )"
chk "X4 fixture: the shim moved main to m" "$( [ "$(git -C "$REPO" rev-parse main)" = "$(cat "$SHIM_MSHA")" ] && echo 1 || echo 0)"
chk "X4: run synced the worktree's own commit (l.md)" "$(has "$ACT/rules/l.md")"
chk "X4: queued marker kept (main moved past the worktree)" "$(has "$ACT/.sync.pending")"
chk "X4: m.md not claimed synced" "$(not "$ACT/rules/m.md")"
chk "X4: cursor stays at the worktree's commit, behind main" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" != "$(git -C "$REPO" rev-parse main)" ] && echo 1 || echo 0)"
# Control: worktree exactly at main and a marker present: consumed as before.
git -C "$WT10" checkout -q --detach main >/dev/null 2>&1
out="$(wt_sync)"
chk "X4 control: HEAD == main consumes the marker" "$(not "$ACT/.sync.pending")"
chk "X4 control: m.md now synced, cursor = main" "$( [ -e "$ACT/rules/m.md" ] && [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse main)" ] && echo 1 || echo 0)"
g worktree remove --force "$WT10"
g checkout -q main

echo "=== T11: clobber guard quarantines real edits, not hand copies or EOL-only differences ==="
MAN="$ACT/state/sync-manifest.txt"
QROOT="$ACT/.sync-quarantine"
man_hash() { awk -F'\t' -v p="$1" '$2 == p { print $1 }' "$MAN"; }
sha() { sha256sum "$1" | cut -d' ' -f1; }
chk "T11 fixture: no quarantine dir before the scenarios" "$(not "$QROOT")"

# (a) hand copy: active already holds the repo's new content before the sync runs.
printf 'v1\n' > "$REPO/.claude/rules-src/t11a.md"; commit t11a-v1
sync --changed >/dev/null
printf 'v2\n' > "$REPO/.claude/rules-src/t11a.md"; commit t11a-v2
cp "$REPO/.claude/rules-src/t11a.md" "$ACT/rules/t11a.md"          # the hand copy
out="$(sync --changed)"
chk "(a) hand copy equal to the repo: no quarantine dir" "$(not "$QROOT")"
chk "(a) no CLOBBER-GUARD line printed" "$(printf '%s' "$out" | grep -q 'CLOBBER-GUARD' && echo 0 || echo 1)"
chk "(a) manifest entry refreshed to the hand copy's hash" "$( [ "$(man_hash rules/t11a.md)" = "$(sha "$ACT/rules/t11a.md")" ] && echo 1 || echo 0)"
# The stale entry used to bite on the NEXT repo change: the old hand copy matched nothing.
printf 'v3\n' > "$REPO/.claude/rules-src/t11a.md"; commit t11a-v3
sync --changed >/dev/null
chk "(a) next repo update: no quarantine dir" "$(not "$QROOT")"
chk "(a) next repo update lands" "$( [ "$(cat "$ACT/rules/t11a.md")" = "v3" ] && echo 1 || echo 0)"

# (c) EOL-only: active holds the repo's new text with CRLF endings.
printf 'one\ntwo\n' > "$REPO/.claude/rules-src/t11c.md"; commit t11c-v1
sync --changed >/dev/null
printf 'one\ntwo\nthree\n' > "$REPO/.claude/rules-src/t11c.md"; commit t11c-v2
printf 'one\r\ntwo\r\nthree\r\n' > "$ACT/rules/t11c.md"            # CRLF copy of the new text
out="$(sync --changed)"
chk "(c) CRLF-only difference: no quarantine dir" "$(not "$QROOT")"
chk "(c) active converges to the repo bytes (LF)" "$(cmp -s "$REPO/.claude/rules-src/t11c.md" "$ACT/rules/t11c.md" && echo 1 || echo 0)"
chk "(c) manifest entry = repo hash" "$( [ "$(man_hash rules/t11c.md)" = "$(sha "$REPO/.claude/rules-src/t11c.md")" ] && echo 1 || echo 0)"
# A CRLF file that also differs in text is a real edit.
printf 'one\ntwo\nthree\nfour\n' > "$REPO/.claude/rules-src/t11c.md"; commit t11c-v3
printf 'one\r\ntwo\r\nEDITED\r\nfour\r\n' > "$ACT/rules/t11c.md"
out="$(sync --changed)"
chk "(c) CRLF plus a text edit: quarantined" "$(printf '%s' "$out" | grep -q 'CLOBBER-GUARD: active copy of rules/t11c.md' && echo 1 || echo 0)"
rm -rf "$QROOT"

# (b) real divergent edit: must still be quarantined, with its content kept.
printf 'b1\n' > "$REPO/.claude/rules-src/t11b.md"; commit t11b-v1
sync --changed >/dev/null
printf 'hand edit in active\n' > "$ACT/rules/t11b.md"
printf 'b2\n' > "$REPO/.claude/rules-src/t11b.md"; commit t11b-v2
out="$(sync --changed)"
chk "(b) real edit: CLOBBER-GUARD line printed" "$(printf '%s' "$out" | grep -q 'CLOBBER-GUARD: active copy of rules/t11b.md' && echo 1 || echo 0)"
qfile="$(find "$QROOT" -name t11b.md -type f 2>/dev/null | head -n 1)"
chk "(b) quarantine dir holds the hand edit" "$( [ -n "$qfile" ] && [ "$(cat "$qfile")" = "hand edit in active" ] && echo 1 || echo 0)"
chk "(b) repo version landed" "$( [ "$(cat "$ACT/rules/t11b.md")" = "b2" ] && echo 1 || echo 0)"
chk "(b) manifest = repo hash" "$( [ "$(man_hash rules/t11b.md)" = "$(sha "$ACT/rules/t11b.md")" ] && echo 1 || echo 0)"
rm -rf "$QROOT"

# (d) race: an active edit lands AFTER the identical-compare but BEFORE the manifest is saved.
# A sha256sum shim edits the active file when the batched refresh runs (the only call that
# passes `--`). The manifest must hold the repo hash, never the edited file's hash, so the NEXT
# sync sees the edit as divergent and quarantines it instead of overwriting it silently.
printf 'd1\n' > "$REPO/.claude/rules-src/t11d.md"; commit t11d-v1
sync --changed >/dev/null
printf 'd2\n' > "$REPO/.claude/rules-src/t11d.md"; commit t11d-v2
cp "$REPO/.claude/rules-src/t11d.md" "$ACT/rules/t11d.md"          # hand copy: cmp -s will pass
RSHIM="$FIX/race-shim"; mkdir -p "$RSHIM"
cat > "$RSHIM/sha256sum" <<'SHIMEOF'
#!/usr/bin/env bash
if [ "${1:-}" = "--" ] && [ ! -e "$SHIM_DONE" ]; then
    : > "$SHIM_DONE"
    printf 'late edit after compare\n' > "$SHIM_ACT/rules/t11d.md"
fi
exec "$SHIM_REAL_SHA" "$@"
SHIMEOF
chmod +x "$RSHIM/sha256sum"
rm -f "$FIX/race-done"
PATH="$RSHIM:$PATH" SHIM_ACT="$ACT" SHIM_DONE="$FIX/race-done" SHIM_REAL_SHA="$SHIM_REAL_SHA" sync --changed >/dev/null
chk "(d) fixture: the shim edited the active file mid-sync" "$( [ "$(cat "$ACT/rules/t11d.md")" = "late edit after compare" ] && echo 1 || echo 0)"
chk "(d) manifest holds the repo hash, not the late edit's hash" "$( [ "$(man_hash rules/t11d.md)" = "$(sha "$REPO/.claude/rules-src/t11d.md")" ] && echo 1 || echo 0)"
printf 'd3\n' > "$REPO/.claude/rules-src/t11d.md"; commit t11d-v3
out="$(sync --changed)"
chk "(d) next sync prints CLOBBER-GUARD for the late edit" "$(printf '%s' "$out" | grep -q 'CLOBBER-GUARD: active copy of rules/t11d.md' && echo 1 || echo 0)"
qfile="$(find "$QROOT" -name t11d.md -type f 2>/dev/null | head -n 1)"
chk "(d) quarantine dir holds the late edit" "$( [ -n "$qfile" ] && [ "$(cat "$qfile")" = "late edit after compare" ] && echo 1 || echo 0)"
rm -rf "$QROOT"

# (e) binary guard: a NUL byte far past the start of the file (grep -I only looks at the start)
# makes it binary. A CRLF-vs-LF difference there is NOT an EOL-only difference: quarantine.
mkbin() { # <path> <eol: lf|crlf>: ~150 KB of text lines, then a NUL byte, then more text
    local nl=$'\n'; [ "$2" = "crlf" ] && nl=$'\r\n'
    { printf 'head%s' "$nl"; for _ in $(seq 1 3000); do printf 'line of ordinary text to pad the file out%s' "$nl"; done
      printf 'tail\000bytes%s' "$nl"; } > "$1"
}
mkbin "$REPO/.claude/rules-src/t11e.bin.md" lf; commit t11e-v1
sync --changed >/dev/null
mkbin "$REPO/.claude/rules-src/t11e.bin.md" lf; printf 'more\n' >> "$REPO/.claude/rules-src/t11e.bin.md"; commit t11e-v2
mkbin "$ACT/rules/t11e.bin.md" crlf; printf 'more\r\n' >> "$ACT/rules/t11e.bin.md"   # CRLF twin of the new bytes
out="$(sync --changed)"
chk "(e) binary file differing only by CRLF: CLOBBER-GUARD printed" "$(printf '%s' "$out" | grep -q 'CLOBBER-GUARD: active copy of rules/t11e.bin.md' && echo 1 || echo 0)"
qfile="$(find "$QROOT" -name t11e.bin.md -type f 2>/dev/null | head -n 1)"
chk "(e) quarantine dir holds the CRLF binary" "$( [ -n "$qfile" ] && grep -q $'\r' "$qfile" && echo 1 || echo 0)"
rm -rf "$QROOT"

echo "=== T12: plugins/ syncs repo files and leaves Claude Code's plugin state alone ==="
mkdir -p "$ACT/plugins/cache/claude-hud" "$REPO/.claude/plugins/claude-hud"
printf '{}\n' > "$ACT/plugins/installed_plugins.json"
printf 'v1\n' > "$REPO/.claude/plugins/claude-hud/launcher.mjs"; commit t12-v1
sync --changed >/dev/null
chk "--changed: launcher.mjs reaches ~/.claude/plugins/claude-hud" "$( [ "$(cat "$ACT/plugins/claude-hud/launcher.mjs" 2>/dev/null)" = "v1" ] && echo 1 || echo 0)"
printf 'v2\n' > "$REPO/.claude/plugins/claude-hud/launcher.mjs"; commit t12-v2
sync >/dev/null
chk "full mirror: launcher.mjs updated" "$( [ "$(cat "$ACT/plugins/claude-hud/launcher.mjs" 2>/dev/null)" = "v2" ] && echo 1 || echo 0)"
# The only code that deletes is the --changed delete branch: a repo delete must remove
# just that file. HUD's own files and Claude Code's plugin state stay.
printf 'hud state\n' > "$ACT/plugins/claude-hud/.usage-cache.json"
printf 'x\n' > "$REPO/.claude/plugins/claude-hud/other.mjs"; commit t12-other
sync --changed >/dev/null
g rm -q .claude/plugins/claude-hud/launcher.mjs; g commit -q -m t12-delete
sync --changed >/dev/null
chk "--changed delete removes launcher.mjs" "$(not "$ACT/plugins/claude-hud/launcher.mjs")"
chk "HUD's own .usage-cache.json kept" "$(has "$ACT/plugins/claude-hud/.usage-cache.json")"
chk "installed_plugins.json kept" "$(has "$ACT/plugins/installed_plugins.json")"
chk "plugins/cache kept" "$(has "$ACT/plugins/cache/claude-hud")"
out="$(sync)"
chk "full sync verify: plugins/claude-hud OK, no MISMATCH" "$(printf '%s' "$out" | grep -q 'plugins/claude-hud: OK' && ! printf '%s' "$out" | grep -q 'MISMATCH' && echo 1 || echo 0)"

echo "=== T13: the sync never writes or deletes through a link inside ~/.claude ==="
# Failure modes: (a) a --changed edit writes into the link target, (b) a --changed delete removes the
# target's file (the PR #75 find-skills incident) or the link itself, (c) a full mirror writes into
# the link, (d) the guard over-blocks and a normal skill stops syncing, (e) only the direct parent is
# checked, so a link two directories up is missed, (f) a skipped path gets a manifest hash,
# (g) --dry-run reports a copy it would not make.
# On Windows a junction is the real case (cmd //c mklink /J); bash sees it as a symlink (see the
# finding in sync-to-active.sh). Elsewhere a plain symlink.
mklink_dir() {  # mklink_dir <link> <target>
    if command -v cygpath >/dev/null 2>&1; then
        # MSYS2_ARG_CONV_EXCL keeps MSYS from rewriting /J and /c; separate quoted args let a
        # temp path with a space work (probed: the one-string form breaks on a space).
        MSYS2_ARG_CONV_EXCL='*' cmd /c mklink /J "$(cygpath -w "$1")" "$(cygpath -w "$2")" >/dev/null 2>&1
    else
        ln -s "$2" "$1"
    fi
}
OUT13="$FIX/outside13"
mkdir -p "$OUT13/linked" "$OUT13/nestparent/a/b" "$ACT/skills"
printf 'outside-original\n' > "$OUT13/linked/SKILL.md"
printf 'outside-nested\n' > "$OUT13/nestparent/a/b/F.md"
mklink_dir "$ACT/skills/linked" "$OUT13/linked"
mklink_dir "$ACT/skills/nestparent" "$OUT13/nestparent"
chk "T13 fixture: both active dirs are links" "$( [ -L "$ACT/skills/linked" ] && [ -L "$ACT/skills/nestparent" ] && echo 1 || echo 0)"
mkdir -p "$REPO/.claude/skills/linked" "$REPO/.claude/skills/normal" "$REPO/.claude/skills/nestparent/a/b"
printf 'repo-v1\n' > "$REPO/.claude/skills/linked/SKILL.md"
printf 'n1\n' > "$REPO/.claude/skills/normal/SKILL.md"
printf 'repo-nested-v1\n' > "$REPO/.claude/skills/nestparent/a/b/F.md"
commit t13-add
sync --changed >/dev/null

# (a) + (d) + (e): a repo edit lands everywhere except through the links.
printf 'repo-v2\n' > "$REPO/.claude/skills/linked/SKILL.md"
printf 'n2\n' > "$REPO/.claude/skills/normal/SKILL.md"
printf 'repo-nested-v2\n' > "$REPO/.claude/skills/nestparent/a/b/F.md"
commit t13-edit
out="$(sync --changed)"
chk "(a) --changed edit: the outside file is unchanged" "$( [ "$(cat "$OUT13/linked/SKILL.md")" = "outside-original" ] && echo 1 || echo 0)"
chk "(a) LINK-GUARD line names the skipped path and the link" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/linked/SKILL.md: ~/.claude/skills/linked is a link to' && echo 1 || echo 0)"
chk "(d) a normal skill in the same run still syncs" "$( [ "$(cat "$ACT/skills/normal/SKILL.md")" = "n2" ] && echo 1 || echo 0)"
chk "(e) nested: a link two directories above the file is caught (outside unchanged)" "$( [ "$(cat "$OUT13/nestparent/a/b/F.md")" = "outside-nested" ] && echo 1 || echo 0)"
chk "(e) nested: LINK-GUARD names the link, not the file's own parent" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/nestparent/a/b/F.md: ~/.claude/skills/nestparent is a link' && echo 1 || echo 0)"
chk "summary counts the skips" "$(printf '%s' "$out" | grep -q 'LINK-GUARD SUMMARY: 2 path(s) skipped' && echo 1 || echo 0)"
chk "(f) no manifest entry for a skipped path" "$( [ -f "$ACT/state/sync-manifest.txt" ] && ! grep -qE $'\tskills/(linked|nestparent)/' "$ACT/state/sync-manifest.txt" && echo 1 || echo 0)"

# (g) dry run reports the guard and no copy into the link.
printf 'repo-v3\n' > "$REPO/.claude/skills/linked/SKILL.md"; commit t13-v3
out="$(sync --changed --dry-run)"
chk "(g) --dry-run prints LINK-GUARD for the linked file" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/linked/SKILL.md' && echo 1 || echo 0)"
chk "(g) --dry-run does not claim it would copy into the link" "$(printf '%s' "$out" | grep -q 'Would copy:.*skills/linked/SKILL.md' && echo 0 || echo 1)"

# (b) a repo delete leaves the target's file and the link in place (nested too).
g rm -q .claude/skills/linked/SKILL.md .claude/skills/nestparent/a/b/F.md; g commit -q -m t13-delete
out="$(sync --changed)"
chk "(b) --changed delete: the outside SKILL.md survives" "$(has "$OUT13/linked/SKILL.md")"
chk "(b) the link itself survives" "$( [ -L "$ACT/skills/linked" ] && echo 1 || echo 0)"
chk "(b) LINK-GUARD printed for the delete" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/linked/SKILL.md' && echo 1 || echo 0)"
chk "(b) nested: outside F.md survives, link and its dirs survive" "$( [ -e "$OUT13/nestparent/a/b/F.md" ] && [ -L "$ACT/skills/nestparent" ] && echo 1 || echo 0)"

# (c) the full mirror skips the links too, including a file that does not exist there yet.
mkdir -p "$REPO/.claude/skills/linked"   # git rm removed the emptied dir
printf 'repo-v4\n' > "$REPO/.claude/skills/linked/SKILL.md"
printf 'new\n' > "$REPO/.claude/skills/linked/NEW.md"
printf 'n3\n' > "$REPO/.claude/skills/normal/SKILL.md"
commit t13-full
out="$(sync)"
chk "(c) full mirror: the outside SKILL.md is unchanged" "$( [ "$(cat "$OUT13/linked/SKILL.md")" = "outside-original" ] && echo 1 || echo 0)"
chk "(c) full mirror: no new file appears in the link target" "$(not "$OUT13/linked/NEW.md")"
chk "(c) full mirror: LINK-GUARD printed" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/linked/NEW.md' && echo 1 || echo 0)"
chk "(d) full mirror: the normal skill still syncs" "$( [ "$(cat "$ACT/skills/normal/SKILL.md")" = "n3" ] && echo 1 || echo 0)"
rm -f "$ACT/skills/linked" "$ACT/skills/nestparent"

echo "=== T14: link guard edge cases (critic round 2) ==="
# Failure modes: (A) the destination ITSELF is a link, so only the parent-chain check would miss it,
# (B) a linked settings.json is left alone (sync does not write settings.json), (C) a link at the top of a subtree
# (~/.claude/rules) or a link above a sync root (templates/, hooks/) lets mkdir or a copy create
# files in the other tool's tree, (D) a DANGLING link at a sync root makes mkdir fail and set -e
# abort the run before the cursor moves, (E) state/ or .sync-quarantine/ is a link and the cursor,
# manifest or quarantine copy lands in another tool's tree, (F) ~/.claude itself is a link and the
# guard over-blocks, (G) a dry run claims a copy the real run would skip.
OUT14="$FIX/outside14"
mkdir -p "$OUT14"
empty() { [ -z "$(ls -A "$1" 2>/dev/null)" ] && echo 1 || echo 0; }
cursor_is_head() { [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$(git -C "$REPO" rev-parse HEAD)" ] && echo 1 || echo 0; }
# Settle the fixture between cases: a plain full mirror with no links in the way.
settle() { rm -f "$ACT/.sync.pending"; sync >/dev/null; }

echo "--- A: the destination is itself a link"
mkdir -p "$OUT14/solo-dir"
mklink_dir "$ACT/skills/solo.md" "$OUT14/solo-dir"
printf 'solo-v1\n' > "$REPO/.claude/skills/solo.md"; commit t14-solo
out="$(sync --changed)"
chk "(A) dst is a link to a dir: nothing copied into the target" "$(not "$OUT14/solo-dir/solo.md")"
chk "(A) LINK-GUARD names the destination itself as the link" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/solo.md: ~/.claude/skills/solo.md is a link' && echo 1 || echo 0)"
g rm -q .claude/skills/solo.md; g commit -q -m t14-solo-del
out="$(sync --changed)"
chk "(A) --changed delete: the link at dst survives" "$( [ -L "$ACT/skills/solo.md" ] && echo 1 || echo 0)"
chk "(A) --changed delete: LINK-GUARD printed" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped skills/solo.md' && echo 1 || echo 0)"
rm -f "$ACT/skills/solo.md"

# A file symlink needs a privilege on Windows; run these cases only where one can be made.
printf 'outside-file\n' > "$OUT14/real.txt"
printf '{"a":1}\n' > "$OUT14/settings-real.json"
if MSYS=winsymlinks:nativestrict ln -s "$OUT14/real.txt" "$ACT/skills/fl.md" 2>/dev/null && [ -L "$ACT/skills/fl.md" ]; then
    printf 'fl-v1\n' > "$REPO/.claude/skills/fl.md"; commit t14-fl
    out="$(sync --changed)"
    chk "(A2) dst is a file link: the outside file is unchanged" "$( [ "$(cat "$OUT14/real.txt")" = "outside-file" ] && echo 1 || echo 0)"
    g rm -q .claude/skills/fl.md; g commit -q -m t14-fl-del
    sync --changed >/dev/null
    chk "(A2) delete: the outside file and the link survive" "$( [ -e "$OUT14/real.txt" ] && [ -L "$ACT/skills/fl.md" ] && echo 1 || echo 0)"
    rm -f "$ACT/skills/fl.md"
    MSYS=winsymlinks:nativestrict ln -s "$OUT14/settings-real.json" "$ACT/settings.json"
    printf '{"mcpServers":{"x":1}}\n' > "$REPO/.claude/settings.json"; commit t14-settings
    sync >/dev/null
    chk "(B) full mirror: linked settings.json keeps its link and content" "$( [ -L "$ACT/settings.json" ] && [ "$(cat "$OUT14/settings-real.json")" = '{"a":1}' ] && echo 1 || echo 0)"
    rm -f "$ACT/settings.json"
else
    echo "  SKIP  (A2) and (B): this machine cannot create file symlinks (needs a privilege on Windows)"
fi

echo "--- G: a dry run lets the guard decide before it says 'Would copy'"
mkdir -p "$OUT14/reg-dir"
mklink_dir "$ACT/project-registry.json" "$OUT14/reg-dir"
printf '{}\n' > "$REPO/.claude/project-registry.json"; commit t14-registry
out="$(sync --dry-run)"
chk "(G) dry run: LINK-GUARD printed for the linked registry" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped project-registry.json' && echo 1 || echo 0)"
chk "(G) dry run: no 'Would copy' for the linked registry" "$(printf '%s' "$out" | grep -q 'Would copy:.*project-registry.json' && echo 0 || echo 1)"
out="$(sync)"
chk "(G) real run: nothing written into the registry link target" "$(empty "$OUT14/reg-dir")"
rm -f "$ACT/project-registry.json"

echo "--- C: a link at the top of a subtree, and a link above a sync root"
mv "$ACT/rules" "$ACT/rules.keep"
mkdir -p "$OUT14/rules-store"
mklink_dir "$ACT/rules" "$OUT14/rules-store"
printf 'c\n' > "$REPO/.claude/rules-src/t14c.md"; commit t14-rules
out="$(sync --changed)"
chk "(C) --changed: nothing lands in the linked rules/ target" "$(empty "$OUT14/rules-store")"
chk "(C) --changed: LINK-GUARD names rules/t14c.md and the rules link" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped rules/t14c.md: ~/.claude/rules is a link' && echo 1 || echo 0)"
mkdir -p "$REPO/.claude/templates/ralph" "$REPO/.claude/hooks/dist" "$REPO/.claude/docs"
printf 't\n' > "$REPO/.claude/templates/ralph/t.md"
printf 'h\n' > "$REPO/.claude/hooks/dist/x.mjs"
printf 'd\n' > "$REPO/.claude/docs/d.md"
commit t14-roots
mkdir -p "$OUT14/tpl" "$OUT14/hooksdir" "$OUT14/docs-store"
mklink_dir "$ACT/docs" "$OUT14/docs-store"   # docs is a verified dir: its count must mismatch
mklink_dir "$ACT/templates" "$OUT14/tpl"
mklink_dir "$ACT/hooks" "$OUT14/hooksdir"
out="$(sync)"
chk "(C) full mirror: the linked rules/ target stays empty" "$(empty "$OUT14/rules-store")"
chk "(C) full mirror: one LINK-GUARD line for the rules root" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped rules: ~/.claude/rules is a link' && echo 1 || echo 0)"
chk "(C) mkdir guard: no templates/ralph created inside the link target" "$(not "$OUT14/tpl/ralph")"
chk "(C) mkdir guard: no hooks/dist created inside the link target" "$(not "$OUT14/hooksdir/dist")"
chk "(C) summary tells how to recover (full mirror after removing the link)" "$(printf '%s' "$out" | grep -q 'run a full mirror: bash scripts/sync-to-active.sh' && echo 1 || echo 0)"
chk "(C) verify notes that LINK-GUARD skips explain the count mismatch" "$(printf '%s' "$out" | grep -q 'skipped by LINK-GUARD above' && echo 1 || echo 0)"
rm -f "$ACT/rules" "$ACT/templates" "$ACT/hooks" "$ACT/docs"; mv "$ACT/rules.keep" "$ACT/rules"

echo "--- D: a dangling link at a sync root must not abort the run"
mkdir -p "$OUT14/gone1" "$OUT14/gone2"
mv "$ACT/plugins" "$ACT/plugins.keep"
mklink_dir "$ACT/plugins" "$OUT14/gone1"
mklink_dir "$ACT/hooks" "$OUT14/gone2"
rmdir "$OUT14/gone1" "$OUT14/gone2"
chk "D fixture: both links dangle (still links, targets gone)" "$( [ -L "$ACT/plugins" ] && [ ! -e "$ACT/plugins" ] && [ -L "$ACT/hooks" ] && [ ! -e "$ACT/hooks" ] && echo 1 || echo 0)"
printf 'd\n' > "$REPO/.claude/rules-src/t14d.md"; commit t14-d   # a new HEAD, so the cursor must MOVE
chk "D fixture: the cursor is behind HEAD before the run" "$( [ "$(cursor_is_head)" = "0" ] && echo 1 || echo 0)"
out="$(sync)"; rc=$?
chk "(D) full mirror exits 0 instead of aborting on mkdir" "$( [ "$rc" -eq 0 ] && echo 1 || echo 0)"
chk "(D) LINK-GUARD printed for the dangling plugins/ root" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped plugins/claude-hud' && echo 1 || echo 0)"
chk "(D) LINK-GUARD printed for the dangling hooks/ root" "$(printf '%s' "$out" | grep -q 'LINK-GUARD: skipped hooks/dist' && echo 1 || echo 0)"
chk "(D) the cursor was written (= HEAD)" "$(cursor_is_head)"
out="$(sync --changed)"; rc=$?
chk "(D) --changed with dangling parents also exits 0" "$( [ "$rc" -eq 0 ] && echo 1 || echo 0)"
rm -f "$ACT/plugins" "$ACT/hooks"; mv "$ACT/plugins.keep" "$ACT/plugins"

echo "--- E: state/ and .sync-quarantine/ are links"
mv "$ACT/state" "$ACT/state.keep"
mkdir -p "$OUT14/st"
mklink_dir "$ACT/state" "$OUT14/st"
printf 'e\n' > "$REPO/.claude/rules-src/t14e.md"; commit t14-state
out="$(sync --changed)"; rc=$?
chk "(E) linked state/: no cursor or manifest written into the target" "$(empty "$OUT14/st")"
chk "(E) linked state/: LINK-GUARD printed once for state/" "$( [ "$(printf '%s' "$out" | grep -c 'LINK-GUARD: skipped state/')" = "1" ] && echo 1 || echo 0)"
chk "(E) linked state/: the sync itself still ran (t14e.md synced)" "$(has "$ACT/rules/t14e.md")"
rm -f "$ACT/state"; mv "$ACT/state.keep" "$ACT/state"
settle
printf 'q1\n' > "$REPO/.claude/rules-src/t14q.md"; commit t14-q1
sync --changed >/dev/null
printf 'hand edit\n' > "$ACT/rules/t14q.md"
printf 'q2\n' > "$REPO/.claude/rules-src/t14q.md"; commit t14-q2
mkdir -p "$OUT14/q"
mklink_dir "$ACT/.sync-quarantine" "$OUT14/q"
out="$(sync --changed)"; rc=$?
chk "(E) linked quarantine: the diverged active file is left untouched" "$( [ "$(cat "$ACT/rules/t14q.md")" = "hand edit" ] && echo 1 || echo 0)"
chk "(E) linked quarantine: nothing copied into the link target" "$(empty "$OUT14/q")"
chk "(E) linked quarantine: reported as a guard error (exit 3)" "$( [ "$rc" -eq 3 ] && printf '%s' "$out" | grep -q 'CLOBBER-GUARD ERROR: .sync-quarantine is a link' && echo 1 || echo 0)"
rm -f "$ACT/.sync-quarantine"
out="$(sync --changed)"
chk "(E) after removing the link, the retry quarantines the edit and syncs" "$( [ "$(cat "$ACT/rules/t14q.md")" = "q2" ] && printf '%s' "$out" | grep -q 'CLOBBER-GUARD: active copy of rules/t14q.md' && echo 1 || echo 0)"
rm -rf "$ACT/.sync-quarantine"

echo "--- F: ~/.claude itself is a link: no over-block"
HOME2="$FIX/home2"; REAL2="$FIX/realclaude"
mkdir -p "$HOME2" "$REAL2"
mklink_dir "$HOME2/.claude" "$REAL2"
out="$(HOME="$HOME2" bash "$REPO/scripts/sync-to-active.sh" 2>&1)"; rc=$?
chk "(F) exit 0" "$( [ "$rc" -eq 0 ] && echo 1 || echo 0)"
chk "(F) no LINK-GUARD line for a normal file" "$(printf '%s' "$out" | grep -q 'LINK-GUARD' && echo 0 || echo 1)"
chk "(F) a normal rule synced through the ~/.claude link" "$(has "$REAL2/rules/seed.md")"
rm -f "$HOME2/.claude"

echo "=== T15: --changed syncs .claude/commands-src to commands (add, edit, delete) ==="
# Before 2026-10-02 --changed mapped no command path, so a command removed or edited through a PR
# (land-pr syncs with --changed) stayed stale in ~/.claude/commands (ralph.md, persona.md, task.md).
# The repo source is commands-src so a project session does not load the files twice.
mkdir -p "$REPO/.claude/commands-src"
printf 'v1\n' > "$REPO/.claude/commands-src/t15.md"; commit t15-add
sync --changed >/dev/null
chk "--changed adds a new command" "$( [ "$(cat "$ACT/commands/t15.md" 2>/dev/null)" = "v1" ] && echo 1 || echo 0)"
printf 'v2\n' > "$REPO/.claude/commands-src/t15.md"; commit t15-edit
sync --changed >/dev/null
chk "--changed updates an edited command" "$( [ "$(cat "$ACT/commands/t15.md" 2>/dev/null)" = "v2" ] && echo 1 || echo 0)"
g rm -q .claude/commands-src/t15.md; g commit -q -m t15-delete
sync --changed >/dev/null
chk "--changed removes a deleted command" "$(not "$ACT/commands/t15.md")"

echo "=== T15b: a full mirror copies commands-src onto commands ==="
mkdir -p "$REPO/.claude/commands-src"
printf 'mapped\n' > "$REPO/.claude/commands-src/t15b.md"
commit t15b
sync >/dev/null
chk "commands-src file lands in commands" "$( [ "$(cat "$ACT/commands/t15b.md" 2>/dev/null)" = "mapped" ] && echo 1 || echo 0)"

echo "=== T16: the CLAUDE.md and RULES.md templates install as ~/.claude/CLAUDE.md and RULES.md ==="
# Before 2026-10-03 both were NEVER_SYNC: every template PR needed a hand copy, and a live-only edit
# (48fd2d4) drifted unseen. Now the template syncs through the clobber guard.
rm -rf "$ACT/.sync-quarantine"
mkdir -p "$REPO/.claude/templates"
printf 'core v1\n' > "$REPO/.claude/templates/CLAUDE.md.template"
printf 'rules v1\n' > "$REPO/.claude/templates/RULES.md.template"
commit t16-add
sync --changed >/dev/null
chk "--changed installs the CLAUDE.md template as ~/.claude/CLAUDE.md" "$( [ "$(cat "$ACT/CLAUDE.md" 2>/dev/null)" = "core v1" ] && echo 1 || echo 0)"
chk "--changed installs the RULES.md template as ~/.claude/RULES.md" "$( [ "$(cat "$ACT/RULES.md" 2>/dev/null)" = "rules v1" ] && echo 1 || echo 0)"
printf 'live-only edit\n' > "$ACT/CLAUDE.md"                        # the 48fd2d4 shape
printf 'core v2\n' > "$REPO/.claude/templates/CLAUDE.md.template"; commit t16-v2
out="$(sync --changed)"
chk "a live-only edit is quarantined before the template lands" "$(grep -rqx 'live-only edit' "$ACT/.sync-quarantine" 2>/dev/null && echo 1 || echo 0)"
chk "...and the new template is live" "$( [ "$(cat "$ACT/CLAUDE.md")" = "core v2" ] && echo 1 || echo 0)"
rm -rf "$ACT/.sync-quarantine"
rm -f "$ACT/CLAUDE.md"
sync >/dev/null
chk "full mode installs the template too" "$( [ "$(cat "$ACT/CLAUDE.md" 2>/dev/null)" = "core v2" ] && echo 1 || echo 0)"
mkdir -p "$REPO/.claude/skills/t16"
printf 'skill-local\n' > "$REPO/.claude/skills/t16/CLAUDE.md"; commit t16-skill
sync --changed >/dev/null; sync >/dev/null
chk "any other CLAUDE.md stays out of the mirror" "$(not "$ACT/skills/t16/CLAUDE.md")"
g rm -q .claude/templates/CLAUDE.md.template; g commit -q -m t16-delete
out="$(sync --changed)"
chk "deleting the template keeps the live CLAUDE.md" "$( [ "$(cat "$ACT/CLAUDE.md" 2>/dev/null)" = "core v2" ] && echo 1 || echo 0)"
chk "...and says so" "$(printf '%s' "$out" | grep -q 'CLAUDE.md.template deleted in repo -- active CLAUDE.md kept' && echo 1 || echo 0)"

echo "=== T17: plugins/ccv3-mods syncs, and the engine-written .claude-plugin/types stays out ==="
# Failure modes: (a) --changed does not carry a mod file to ~/.claude/plugins/ccv3-mods, (b) the full
# mirror does not, (c) the engine's .claude-plugin/types/ is copied over (it is machine-written and
# gitignored in the real repo; the loaded copy writes its own), (d) the engine's types in the active
# copy are deleted when the repo deletes a mod file, (e) the verify step counts the excluded types
# as missing and prints MISMATCH, (f) .claude-plugin/plugin.json is wrongly excluded with it.
MODS="$REPO/.claude/plugins/ccv3-mods"
mkdir -p "$MODS/hooks" "$MODS/.claude-plugin/types" "$ACT/plugins/ccv3-mods/.claude-plugin/types"
printf 'engine-active\n' > "$ACT/plugins/ccv3-mods/.claude-plugin/types/tsconfig.json"
printf 'm1\n' > "$MODS/hooks/register.tsx"
printf '{"name":"ccv3-mods"}\n' > "$MODS/.claude-plugin/plugin.json"
printf 'engine-repo\n' > "$MODS/.claude-plugin/types/tsconfig.json"
printf 'only-in-repo\n' > "$MODS/.claude-plugin/types/only-in-repo.d.ts"
commit t17-v1
sync --changed >/dev/null
chk "(a) --changed: register.tsx reaches ~/.claude/plugins/ccv3-mods" "$( [ "$(cat "$ACT/plugins/ccv3-mods/hooks/register.tsx" 2>/dev/null)" = "m1" ] && echo 1 || echo 0)"
chk "(f) --changed: .claude-plugin/plugin.json reaches the active copy" "$(has "$ACT/plugins/ccv3-mods/.claude-plugin/plugin.json")"
chk "(c) --changed: the engine's types are not overwritten from the repo" "$( [ "$(cat "$ACT/plugins/ccv3-mods/.claude-plugin/types/tsconfig.json")" = "engine-active" ] && echo 1 || echo 0)"
chk "(c) --changed: no extra types file appears in the active copy" "$(not "$ACT/plugins/ccv3-mods/.claude-plugin/types/only-in-repo.d.ts")"
printf 'm2\n' > "$MODS/hooks/register.tsx"; commit t17-v2
sync >/dev/null
chk "(b) full mirror: register.tsx updated" "$( [ "$(cat "$ACT/plugins/ccv3-mods/hooks/register.tsx" 2>/dev/null)" = "m2" ] && echo 1 || echo 0)"
chk "(c) full mirror: the engine's types are not overwritten from the repo" "$( [ "$(cat "$ACT/plugins/ccv3-mods/.claude-plugin/types/tsconfig.json")" = "engine-active" ] && echo 1 || echo 0)"
g rm -q .claude/plugins/ccv3-mods/hooks/register.tsx; g commit -q -m t17-delete
sync --changed >/dev/null
chk "--changed delete removes register.tsx" "$(not "$ACT/plugins/ccv3-mods/hooks/register.tsx")"
chk "(d) the engine's types in the active copy survive" "$(has "$ACT/plugins/ccv3-mods/.claude-plugin/types/tsconfig.json")"
mkdir -p "$MODS/hooks"; printf 'm3\n' > "$MODS/hooks/register.tsx"; commit t17-v3
out="$(sync)"
# Other dirs may show a MISMATCH left by earlier fixtures (T16's skill CLAUDE.md), so look at this line only.
chk "(e) full sync verify: plugins/ccv3-mods OK, not MISMATCH" "$(printf '%s' "$out" | grep -q 'plugins/ccv3-mods: OK' && ! printf '%s' "$out" | grep -q 'plugins/ccv3-mods: MISMATCH' && echo 1 || echo 0)"

echo "=== T17b: a sync that copies a ccv3-mods file says running sessions need /reload-plugins ==="
# Failure modes: (a) no line after --changed copies a mod file, (b) the line once per file, not once per run,
# (c) the line on a run that copied no mod file, (d) no line when the full mirror copies a mod file,
# (e) the line on a dry run, which copies nothing.
RELOAD='ccv3-mods changed: running sessions keep the old mod code until /reload-plugins'
reload_count() { printf '%s\n' "$1" | grep -cF "$RELOAD"; }
printf 'm4\n' > "$MODS/hooks/register.tsx"; printf 'x\n' > "$MODS/hooks/extra.ts"; commit t17b-v1
out="$(sync --changed)"
chk "(a)(b) --changed copies two mod files and prints the line once" "$( [ "$(reload_count "$out")" = "1" ] && echo 1 || echo 0)"
printf 't17b\n' > "$REPO/.claude/rules-src/t17b.md"; commit t17b-rule
out="$(sync --changed)"
chk "(c) --changed that copies only a rule prints no line" "$( [ "$(reload_count "$out")" = "0" ] && echo 1 || echo 0)"
out="$(sync)"
chk "(c) a full mirror with every mod file current prints no line" "$( [ "$(reload_count "$out")" = "0" ] && echo 1 || echo 0)"
printf 'm5\n' > "$MODS/hooks/register.tsx"; commit t17b-v2
out="$(sync --dry-run)"
chk "(e) a dry run prints no line" "$( [ "$(reload_count "$out")" = "0" ] && echo 1 || echo 0)"
out="$(sync)"
chk "(d) a full mirror that copies a mod file prints the line once" "$( [ "$(reload_count "$out")" = "1" ] && echo 1 || echo 0)"

echo "=== T18: no profile warns and syncs; a bad profile stops the sync ==="
# The fixture copy of sync-to-active.sh warns and continues when the helper is
# absent. These cases copy the real helper so a missing profile and a malformed
# profile take the two different exits.
mkdir -p "$REPO/scripts/settings"
cp "$SCRIPT_DIR/settings/machine-profile.mjs" "$REPO/scripts/settings/machine-profile.mjs"
rm -rf "$REPO/machine"
rm -f "$ACT/state/machine-profile"
g checkout -q main
printf 't18-none\n' > "$REPO/.claude/rules-src/t18-none.md"
commit t18-none
out="$(env -u CCV3_MACHINE_PROFILE HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" 2>&1)"; rc=$?
chk "no profile: exit 0" "$( [ "$rc" -eq 0 ] && echo 1 || echo 0)"
chk "no profile: WARN" "$(printf '%s' "$out" | grep -q 'WARN:' && echo 1 || echo 0)"
chk "no profile: the sync still copies" "$( [ "$(cat "$ACT/rules/t18-none.md" 2>/dev/null)" = "t18-none" ] && echo 1 || echo 0)"

mkdir -p "$REPO/machine"
printf '{\n' > "$REPO/machine/personal.json"
printf 't18-bad\n' > "$REPO/.claude/rules-src/t18-bad.md"
commit t18-bad
out="$(env -u CCV3_MACHINE_PROFILE CCV3_MACHINE_PROFILE=personal HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" 2>&1)"; rc=$?
chk "malformed profile: exit 1" "$( [ "$rc" -eq 1 ] && echo 1 || echo 0)"
chk "malformed profile: ERROR: bad machine profile" "$(printf '%s' "$out" | grep -q 'ERROR: bad machine profile' && echo 1 || echo 0)"
chk "malformed profile: nothing from that commit is synced" "$(not "$ACT/rules/t18-bad.md")"

printf '[]\n' > "$REPO/machine/personal.json"
out="$(env -u CCV3_MACHINE_PROFILE CCV3_MACHINE_PROFILE=personal HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" 2>&1)"; rc=$?
chk "non-object profile: exit 1" "$( [ "$rc" -eq 1 ] && echo 1 || echo 0)"
chk "non-object profile: ERROR: bad machine profile" "$(printf '%s' "$out" | grep -q 'ERROR: bad machine profile' && echo 1 || echo 0)"

rm -rf "$REPO/machine"
out="$(env -u CCV3_MACHINE_PROFILE CCV3_MACHINE_PROFILE=personal HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" 2>&1)"; rc=$?
chk "named profile missing on disk: exit 0" "$( [ "$rc" -eq 0 ] && echo 1 || echo 0)"
chk "named profile missing on disk: WARN" "$(printf '%s' "$out" | grep -q 'WARN:' && echo 1 || echo 0)"

echo "=== T19: hooks/package-lock.json reaches ~/.claude/hooks in both sync modes ==="
# Failure modes: (a) --changed maps no path for the lock file, so a lock-only commit never arrives,
# (b) the full mirror skips it, (c) an edited lock does not update the active copy,
# Without the lock in active, the deps stamp (package.json + lock hash) never changes on a lock-only commit.
mkdir -p "$REPO/.claude/hooks"
printf '{"lock":1}\n' > "$REPO/.claude/hooks/package-lock.json"; commit t19-lock-v1
sync --changed >/dev/null
chk "(a) --changed: package-lock.json reaches ~/.claude/hooks" "$( [ "$(cat "$ACT/hooks/package-lock.json" 2>/dev/null)" = '{"lock":1}' ] && echo 1 || echo 0)"
printf '{"lock":2}\n' > "$REPO/.claude/hooks/package-lock.json"; commit t19-lock-v2
sync --changed >/dev/null
chk "(c) --changed: an edited lock file updates the active copy" "$( [ "$(cat "$ACT/hooks/package-lock.json" 2>/dev/null)" = '{"lock":2}' ] && echo 1 || echo 0)"
rm -f "$ACT/hooks/package-lock.json"
sync >/dev/null
chk "(b) full mirror: package-lock.json reaches ~/.claude/hooks" "$( [ "$(cat "$ACT/hooks/package-lock.json" 2>/dev/null)" = '{"lock":2}' ] && echo 1 || echo 0)"

echo "=== T20: the three parser files in hooks/dist reach ~/.claude/hooks/dist in both sync modes ==="
# The built coderabbit-guard reads dist/sh-syntax.wasm, dist/sh-syntax-wasm_exec.cjs and dist/shell-ast-walk.ps1 at run time. ~/.claude/hooks has no
# node_modules/sh-syntax. Failure modes: (a) --changed maps no path for them (only *.mjs did), so a commit of them never arrives, (b) the full mirror
# copies only *.mjs, (c) the wasm is binary (NUL bytes) and must arrive byte for byte, (d) an edit of the walker does not update the active copy,
# (e) a nested file under dist/ is not one of them and must not arrive.
mkdir -p "$REPO/.claude/hooks/dist/sub"
printf 'wasm\0bytes\0end\n' > "$REPO/.claude/hooks/dist/sh-syntax.wasm"
printf 'exec-v1\n' > "$REPO/.claude/hooks/dist/sh-syntax-wasm_exec.cjs"
printf 'walker-v1\n' > "$REPO/.claude/hooks/dist/shell-ast-walk.ps1"
printf 'nested\n' > "$REPO/.claude/hooks/dist/sub/shell-ast-walk.ps1"
commit t20-parser-files
sync --changed >/dev/null
chk "(a) --changed: sh-syntax.wasm arrives" "$(has "$ACT/hooks/dist/sh-syntax.wasm")"
chk "(c) the wasm arrives byte for byte (NUL bytes kept)" "$( cmp -s "$REPO/.claude/hooks/dist/sh-syntax.wasm" "$ACT/hooks/dist/sh-syntax.wasm" && echo 1 || echo 0)"
chk "(a) --changed: sh-syntax-wasm_exec.cjs arrives" "$( [ "$(cat "$ACT/hooks/dist/sh-syntax-wasm_exec.cjs" 2>/dev/null)" = 'exec-v1' ] && echo 1 || echo 0)"
chk "(a) --changed: shell-ast-walk.ps1 arrives" "$( [ "$(cat "$ACT/hooks/dist/shell-ast-walk.ps1" 2>/dev/null)" = 'walker-v1' ] && echo 1 || echo 0)"
chk "(e) a nested dist file does not arrive" "$(not "$ACT/hooks/dist/sub")"
printf 'walker-v2\n' > "$REPO/.claude/hooks/dist/shell-ast-walk.ps1"; commit t20-walker-v2
sync --changed >/dev/null
chk "(d) --changed: an edited walker updates the active copy" "$( [ "$(cat "$ACT/hooks/dist/shell-ast-walk.ps1" 2>/dev/null)" = 'walker-v2' ] && echo 1 || echo 0)"
rm -f "$ACT/hooks/dist/sh-syntax.wasm" "$ACT/hooks/dist/sh-syntax-wasm_exec.cjs" "$ACT/hooks/dist/shell-ast-walk.ps1"
sync >/dev/null
chk "(b) full mirror: sh-syntax.wasm arrives" "$( cmp -s "$REPO/.claude/hooks/dist/sh-syntax.wasm" "$ACT/hooks/dist/sh-syntax.wasm" && echo 1 || echo 0)"
chk "(b) full mirror: sh-syntax-wasm_exec.cjs arrives" "$(has "$ACT/hooks/dist/sh-syntax-wasm_exec.cjs")"
chk "(b) full mirror: shell-ast-walk.ps1 arrives with the latest text" "$( [ "$(cat "$ACT/hooks/dist/shell-ast-walk.ps1" 2>/dev/null)" = 'walker-v2' ] && echo 1 || echo 0)"
chk "(e) full mirror: a nested dist file does not arrive" "$(not "$ACT/hooks/dist/sub")"

echo "=== T21: hooks/dist/malicious-packages.json reaches ~/.claude/hooks/dist in both sync modes (hook-hotpath-cuts PR-A2) ==="
# The package-install-guard reads dist/malicious-packages.json at run time instead of bundling it. Failure modes: (a) --changed maps no path for it,
# so a commit of the file (the daily blocklist job) never reaches the live guard, (b) the full mirror skips it, (c) an edit does not update the
# active copy, (d) another json under dist/ arrives (the case names this one file), (e) a nested copy arrives.
printf '{"npm":{},"pypi":{}}\n' > "$REPO/.claude/hooks/dist/malicious-packages.json"
printf '{"x":1}\n' > "$REPO/.claude/hooks/dist/other.json"
printf '{"nested":1}\n' > "$REPO/.claude/hooks/dist/sub/malicious-packages.json"
commit t21-blocklist-json
sync --changed >/dev/null
chk "(a) --changed: malicious-packages.json arrives" "$( [ "$(cat "$ACT/hooks/dist/malicious-packages.json" 2>/dev/null)" = '{"npm":{},"pypi":{}}' ] && echo 1 || echo 0)"
chk "(d) --changed: another dist json does not arrive" "$(not "$ACT/hooks/dist/other.json")"
chk "(e) --changed: a nested blocklist copy does not arrive" "$(not "$ACT/hooks/dist/sub")"
printf '{"npm":{"evil":{"blocked_all":true}},"pypi":{}}\n' > "$REPO/.claude/hooks/dist/malicious-packages.json"; commit t21-blocklist-v2
sync --changed >/dev/null
chk "(c) --changed: an edited blocklist updates the active copy" "$( grep -q '"evil"' "$ACT/hooks/dist/malicious-packages.json" 2>/dev/null && echo 1 || echo 0)"
rm -f "$ACT/hooks/dist/malicious-packages.json"
sync >/dev/null
chk "(b) full mirror: malicious-packages.json arrives with the latest text" "$( grep -q '"evil"' "$ACT/hooks/dist/malicious-packages.json" 2>/dev/null && echo 1 || echo 0)"
chk "(d) full mirror: another dist json does not arrive" "$(not "$ACT/hooks/dist/other.json")"
chk "(e) full mirror: a nested blocklist copy does not arrive" "$(not "$ACT/hooks/dist/sub")"

echo "=== T22: only code that is on GitHub main (the fork remote) syncs live (card main-sync-lock) ==="
# Failure modes: (a) a local-only commit on primary main syncs live (the hole), (b) the same commit syncs once it is on fork/main,
# (c) the remote-tracking ref is stale but the remote itself has the commit (ls-remote path), (d) a clone with no fork remote
# is blocked for good (it must warn and sync), (e) a dry run of a local-only commit copies something, (f) a local commit
# ahead of fork/main syncs live. An ancestor of fork/main (local main behind: the cursor catch-up case) is accepted.
FORKBARE="$FIX/fork.git"
git init -q --bare -b main "$FORKBARE" >/dev/null 2>&1
git -C "$REPO" remote add fork "$FORKBARE" >/dev/null 2>&1
g push -q fork main
printf 'n\n' > "$REPO/.claude/rules-src/n.md"; commit t22-local-only
out="$(sync --changed)"
chk "(a) local-only main commit: 'Sync skipped' names GitHub main" "$(printf '%s' "$out" | grep -q 'Sync skipped: .*not on GitHub main' && echo 1 || echo 0)"
chk "(a) local-only main commit: n.md NOT live" "$(not "$ACT/rules/n.md")"
chk "(a) local-only main commit: cursor did not move to it" "$( [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" != "$(git -C "$REPO" rev-parse HEAD)" ] && echo 1 || echo 0)"
out="$(sync --changed --dry-run)"
chk "(e) dry run of a local-only commit runs and copies nothing" "$( [ ! -e "$ACT/rules/n.md" ] && printf '%s' "$out" | grep -q 'DRY RUN' && ! printf '%s' "$out" | grep -q 'Sync skipped' && echo 1 || echo 0)"
g push -q fork main
sync --changed >/dev/null
chk "(b) once the commit is on fork/main it syncs" "$(has "$ACT/rules/n.md")"
printf 'o\n' > "$REPO/.claude/rules-src/o.md"; commit t22-stale-tracking
git -C "$REPO" push -q "$FORKBARE" main >/dev/null 2>&1   # the remote has it; refs/remotes/fork/main does not
chk "(c) fixture: tracking ref is behind HEAD" "$( [ "$(git -C "$REPO" rev-parse refs/remotes/fork/main)" != "$(git -C "$REPO" rev-parse HEAD)" ] && echo 1 || echo 0)"
# (c2) card factory-init-pnpm: in Git Bash, `timeout` ends a Windows program with everything that its parent number matches, also programs of
# other sessions. So the sync never starts git under it: the ls-remote call carries git's own time limit, and no login window may hold it.
# Both shims log and pass on.
SHIM22="$FIX/shim22"; mkdir -p "$SHIM22"; REALGIT22="$(command -v git)"
printf '#!/bin/sh\necho "$*" >> "%s/timeout.log"\nshift\nexec "$@"\n' "$SHIM22" > "$SHIM22/timeout"
printf '#!/bin/sh\necho "GCM=$GCM_INTERACTIVE PROMPT=$GIT_TERMINAL_PROMPT $*" >> "%s/git.log"\nexec "%s" "$@"\n' "$SHIM22" "$REALGIT22" > "$SHIM22/git"
chmod +x "$SHIM22/timeout" "$SHIM22/git"
PATH="$SHIM22:$PATH" sync --changed >/dev/null
chk "(c) HEAD equal to ls-remote main syncs although the tracking ref is stale" "$(has "$ACT/rules/o.md")"
chk "(c2) the ls-remote call runs and is not under the Git Bash timeout command" "$( grep -q 'ls-remote fork' "$SHIM22/git.log" 2>/dev/null && [ ! -e "$SHIM22/timeout.log" ] && echo 1 || echo 0)"
chk "(c2) the ls-remote call carries both halves of git's own time limit" "$( grep 'ls-remote fork' "$SHIM22/git.log" 2>/dev/null | grep 'http.lowSpeedLimit=1000' | grep -q 'http.lowSpeedTime=20' && echo 1 || echo 0)"
chk "(c2) the ls-remote call opens no prompt and no login window" "$( grep 'ls-remote fork' "$SHIM22/git.log" 2>/dev/null | grep 'GCM=never PROMPT=0' | grep -q 'credential.interactive=false' && echo 1 || echo 0)"
git -C "$REPO" fetch -q fork >/dev/null 2>&1
printf 'p\n' > "$REPO/.claude/rules-src/p.md"; commit t22-ahead-of-remote
git -C "$REPO" rev-parse 'HEAD~1' > "$ACT/state/sync-cursor"
git -C "$FORKBARE" update-ref refs/heads/main "$(git -C "$REPO" rev-parse 'HEAD~1')"   # remote main is one commit behind HEAD
git -C "$REPO" fetch -q fork >/dev/null 2>&1
out="$(sync --changed)"
chk "(f) HEAD ahead of fork/main is refused (p.md NOT live)" "$( [ ! -e "$ACT/rules/p.md" ] && printf '%s' "$out" | grep -q 'not on GitHub main' && echo 1 || echo 0)"
g push -q fork main
sync --changed >/dev/null
chk "(f) pushed, it syncs" "$(has "$ACT/rules/p.md")"
git -C "$REPO" remote remove fork >/dev/null 2>&1
printf 'q\n' > "$REPO/.claude/rules-src/q.md"; commit t22-no-fork-remote
out="$(sync --changed)"
chk "(d) no fork remote: warns and syncs" "$( [ -e "$ACT/rules/q.md" ] && printf '%s' "$out" | grep -q 'no fork remote' && echo 1 || echo 0)"
git -C "$REPO" remote add fork "$FORKBARE" >/dev/null 2>&1
g push -q fork main

# Critic and aegis round (card main-sync-lock). A "live" HOME is simulated: TMPDIR, TEMP and TMP name another dir, so the fixture HOME is not temp.
LIVE() { TMPDIR="$FIX/othertmp" TEMP="$FIX/othertmp" TMP="$FIX/othertmp" "$@"; }
mkdir -p "$FIX/othertmp"
git -C "$REPO" rev-parse HEAD > "$ACT/state/sync-cursor"
printf 's1\n' > "$REPO/.claude/rules-src/s1.md"; commit t22-dirty-base
g push -q fork main
printf 'dirty\n' > "$REPO/.claude/rules-src/dirty-edit.md"      # untracked, under .claude: would go live with HEAD
out="$(LIVE sync --changed)"
chk "(g) live HOME: an untracked file under .claude blocks the sync" "$(printf '%s' "$out" | grep -q 'Sync skipped: uncommitted' && echo 1 || echo 0)"
chk "(g) live HOME: s1.md NOT live and dirty-edit.md NOT live" "$( [ ! -e "$ACT/rules/s1.md" ] && [ ! -e "$ACT/rules/dirty-edit.md" ] && echo 1 || echo 0)"
sync --changed >/dev/null
chk "(g) temp HOME: the same dirty tree still syncs (the fixtures rely on it)" "$(has "$ACT/rules/s1.md")"
rm -f "$REPO/.claude/rules-src/dirty-edit.md" "$ACT/rules/dirty-edit.md"
out="$(LIVE sync --changed)"
chk "(g) live HOME: a clean tree syncs again" "$(printf '%s' "$out" | grep -q 'Sync skipped' && echo 0 || echo 1)"
# (h) the land path: a detached worktree whose HEAD is ahead of fork/main (merge not on GitHub) is refused even with SYNC_MAIN_DETACHED=1.
printf 'h1\n' > "$REPO/.claude/rules-src/h1.md"; commit t22-ahead-for-land
WT22="$FIX/land22"; g worktree add --detach "$WT22" main
out="$( cd "$WT22" && HOME="$HOMEDIR" SYNC_MAIN_DETACHED=1 bash "$WT22/scripts/sync-to-active.sh" --changed 2>&1 )"
chk "(h) SYNC_MAIN_DETACHED=1 with main ahead of fork/main is refused" "$( [ ! -e "$ACT/rules/h1.md" ] && printf '%s' "$out" | grep -q 'not on GitHub main' && echo 1 || echo 0)"
g push -q fork main
out="$( cd "$WT22" && HOME="$HOMEDIR" SYNC_MAIN_DETACHED=1 bash "$WT22/scripts/sync-to-active.sh" --changed 2>&1 )"
chk "(h) after the push (what land-pr.ps1 fetches) the same run syncs" "$(has "$ACT/rules/h1.md")"
g worktree remove --force "$WT22"
# (i) no fork remote: a temp HOME warns and syncs (T22 d); a live HOME refuses.
git -C "$REPO" remote remove fork >/dev/null 2>&1
printf 'i1\n' > "$REPO/.claude/rules-src/i1.md"; commit t22-no-fork-live
out="$(LIVE sync --changed)"
chk "(i) live HOME with no fork remote is refused" "$( [ ! -e "$ACT/rules/i1.md" ] && printf '%s' "$out" | grep -q 'no fork remote' && printf '%s' "$out" | grep -q 'Sync skipped' && echo 1 || echo 0)"
git -C "$REPO" remote add fork "$FORKBARE" >/dev/null 2>&1
g fetch -q fork; g push -q fork main
# (j) env cannot fake the remote: GIT_CONFIG_* pointing remote.fork.url at the repo itself must not make a local-only commit look pushed.
printf 'j1\n' > "$REPO/.claude/rules-src/j1.md"; commit t22-env-fake-remote
out="$(GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.fork.url GIT_CONFIG_VALUE_0="$REPO" sync --changed)"
chk "(j) GIT_CONFIG_* cannot fake the fork remote (j1.md NOT live)" "$( [ ! -e "$ACT/rules/j1.md" ] && printf '%s' "$out" | grep -q 'not on GitHub main' && echo 1 || echo 0)"
g push -q fork main
sync --changed >/dev/null
# (k) CLI round 1 (carried major): the copy reads the working tree, so a HEAD that moves during the copy is only detected, loudly.
# A sha256sum shim (as in X4) moves main to an unpushed commit after the gate passed.
g checkout -q -b side22 main; printf 'k1\n' > "$REPO/.claude/rules-src/k1.md"; commit t22-moves-during-copy; g checkout -q main
printf 'k0\n' > "$REPO/.claude/rules-src/k0.md"; commit t22-gate-head; g push -q fork main
K0="$(git -C "$REPO" rev-parse HEAD)"
SHK="$FIX/shim-k"; mkdir -p "$SHK"; SHK_DONE="$FIX/shim-k-done"; SHK_REAL="$(command -v sha256sum)"
cat > "$SHK/sha256sum" <<'SHIMEOF'
#!/usr/bin/env bash
if [ ! -e "$SHK_DONE" ]; then
    : > "$SHK_DONE"
    git -C "$SHK_REPO" update-ref refs/heads/main "$(git -C "$SHK_REPO" rev-parse side22)"
fi
exec "$SHK_REAL" "$@"
SHIMEOF
chmod +x "$SHK/sha256sum"
out="$(PATH="$SHK:$PATH" SHK_REPO="$REPO" SHK_DONE="$SHK_DONE" SHK_REAL="$SHK_REAL" HOME="$HOMEDIR" bash "$REPO/scripts/sync-to-active.sh" --changed 2>&1)"
chk "(k) fixture: the shim moved main during the copy" "$( [ -e "$SHK_DONE" ] && echo 1 || echo 0)"
chk "(k) a HEAD that moved during the copy prints a loud warning (no claim of a fix)" "$(printf '%s' "$out" | grep -q 'HEAD moved during the copy' && echo 1 || echo 0)"
g update-ref refs/heads/main "$K0"; g reset -q --hard; rm -f "$ACT/.sync.pending"
sync --changed >/dev/null

# Pre-slot review (card main-sync-lock): the gate approved one sha, then the script read HEAD again.
# move_shim NAME TOOL: a PATH shim that runs $MOVE once, at the script's first TOOL call after the gate, then runs TOOL.
move_shim() {
    local dir="$FIX/shim-$1"; mkdir -p "$dir"
    printf '#!/usr/bin/env bash\nif [ ! -e "%s/done" ]; then : > "%s/done"; eval "$MOVE"; fi\nexec "%s" "$@"\n' "$dir" "$dir" "$(command -v "$2")" > "$dir/$2"
    chmod +x "$dir/$2"; printf '%s' "$dir"
}
ADD='git -C "$MREPO" add -A >/dev/null 2>&1; git -C "$MREPO" -c user.name=f -c user.email=f@example.invalid commit -q -m moved >/dev/null 2>&1'
cursor_is() { [ "$(tr -d '\r\n' < "$ACT/state/sync-cursor")" = "$1" ] && echo 1 || echo 0; }
# (l) a local-only commit lands between the gate and the read of the copy range.
printf 'l0\n' > "$REPO/.claude/rules-src/l0.md"; commit t22-l-reviewed; g push -q fork main; L0="$(git -C "$REPO" rev-parse HEAD)"
SHL="$(move_shim l mkdir)"
PATH="$SHL:$PATH" MREPO="$REPO" MOVE='printf "l1\n" > "$MREPO/.claude/rules-src/l1.md"; '"$ADD" sync --changed >/dev/null
chk "(l) fixture: a local-only commit landed during the run" "$( [ "$(git -C "$REPO" rev-parse HEAD)" != "$L0" ] && echo 1 || echo 0)"
chk "(l) the commit that landed after the gate is NOT live" "$(not "$ACT/rules/l1.md")"
chk "(l) the cursor is the approved commit" "$(cursor_is "$L0")"
g reset -q --hard "$L0"; rm -f "$ACT/.sync.pending"
# (m) the same commit with a queued marker: the catch-up loop must not copy it.
# (m) and (n) change an existing file: the copy hashes it, so the shim fires mid-copy.
git -C "$REPO" rev-parse HEAD > "$ACT/state/sync-cursor"   # a valid cursor, so --changed runs (not the full mirror)
printf 'm0\n' >> "$REPO/.claude/rules-src/seed.md"; commit t22-m-reviewed; g push -q fork main; M0="$(git -C "$REPO" rev-parse HEAD)"
SHM="$(move_shim m sha256sum)"
PATH="$SHM:$PATH" MREPO="$REPO" MACT="$ACT" MOVE='printf "m1\n" > "$MREPO/.claude/rules-src/m1.md"; '"$ADD"'; : > "$MACT/.sync.pending"' sync --changed >/dev/null
chk "(m) fixture: a local-only commit landed during the run" "$( [ -e "$SHM/done" ] && [ "$(git -C "$REPO" rev-parse HEAD)" != "$M0" ] && echo 1 || echo 0)"
chk "(m) queued local-only commit is NOT live" "$(not "$ACT/rules/m1.md")"
chk "(m) the cursor is the approved commit" "$(cursor_is "$M0")"
g reset -q --hard "$M0"; rm -f "$ACT/.sync.pending"
# (n) a queued commit that IS on fork/main still syncs in the same invocation.
git -C "$REPO" rev-parse HEAD > "$ACT/state/sync-cursor"   # a valid cursor, so --changed runs (not the full mirror)
printf 'n0\n' >> "$REPO/.claude/rules-src/seed.md"; commit t22-n-reviewed; g push -q fork main
SHN="$(move_shim n sha256sum)"
PATH="$SHN:$PATH" MREPO="$REPO" MACT="$ACT" MOVE='printf "n1\n" > "$MREPO/.claude/rules-src/n1.md"; '"$ADD"'; git -C "$MREPO" push -q fork main >/dev/null 2>&1; : > "$MACT/.sync.pending"' sync --changed >/dev/null
chk "(n) queued commit on fork/main syncs" "$(has "$ACT/rules/n1.md")"
chk "(n) the cursor is the new commit" "$(cursor_is "$(git -C "$REPO" rev-parse HEAD)")"
# (o) the land path on a live HOME: a clean detached worktree of main copies and moves the cursor.
printf 'o1\n' > "$REPO/.claude/rules-src/o1.md"; commit t22-o-land-live; g push -q fork main
WTO="$FIX/land-live"; g worktree add --detach "$WTO" main
( cd "$WTO" && LIVE env HOME="$HOMEDIR" SYNC_MAIN_DETACHED=1 bash "$WTO/scripts/sync-to-active.sh" --changed >/dev/null 2>&1 )
chk "(o) live HOME land path: the file arrives" "$(has "$ACT/rules/o1.md")"
chk "(o) live HOME land path: the cursor is HEAD" "$(cursor_is "$(git -C "$REPO" rev-parse HEAD)")"
g worktree remove --force "$WTO"
# (p) the dirty check covers what the sync copies, no more.
printf 'p1\n' > "$REPO/.claude/rules-src/p1.md"; commit t22-p-paths; g push -q fork main
mkdir -p "$REPO/opc/scripts/core"; printf 'dirty\n' > "$REPO/opc/scripts/core/project_memory.py"
out="$(LIVE sync --changed)"
chk "(p) an uncommitted project_memory.py blocks a live sync" "$( [ ! -e "$ACT/rules/p1.md" ] && printf '%s' "$out" | grep -q 'Sync skipped: uncommitted' && echo 1 || echo 0)"
rm -f "$REPO/opc/scripts/core/project_memory.py"
mkdir -p "$REPO/docs"; printf 'note\n' > "$REPO/docs/untracked-note.md"
LIVE sync --changed >/dev/null
chk "(p) an untracked file under top-level docs does not block (the sync never copies it)" "$(has "$ACT/rules/p1.md")"
rm -f "$REPO/docs/untracked-note.md"; sync --changed >/dev/null
# (q) seat finding: a rotated log under .claude is untracked and not ignored. The sync never copies it, so it must not block.
printf 'q1\n' > "$REPO/.claude/rules-src/q1.md"; commit t22-q-logs; g push -q fork main
mkdir -p "$REPO/.claude/logs" "$REPO/.claude/cache"
printf 'old\n' > "$REPO/.claude/logs/intel-bus.jsonl.1"; printf 'c\n' > "$REPO/.claude/cache/x.tmp"
LIVE sync --changed >/dev/null
chk "(q) untracked files under .claude/logs and .claude/cache do not block a live sync" "$(has "$ACT/rules/q1.md")"
printf 'q2\n' > "$REPO/.claude/rules-src/q2.md"; commit t22-q-copied; g push -q fork main
mkdir -p "$REPO/.claude/hooks"; printf 'dirty\n' > "$REPO/.claude/hooks/dirty-hook.sh"   # copied by the sync: still blocks
out="$(LIVE sync --changed)"
chk "(q) an untracked file the sync copies still blocks" "$( [ ! -e "$ACT/rules/q2.md" ] && printf '%s' "$out" | grep -q 'Sync skipped: uncommitted' && echo 1 || echo 0)"
rm -rf "$REPO/.claude/hooks/dirty-hook.sh" "$REPO/.claude/logs" "$REPO/.claude/cache"; sync --changed >/dev/null
# (r) CLI finding: when git status itself fails, the dirty check knows nothing, so a live sync must skip.
printf 'r1\n' > "$REPO/.claude/rules-src/r1.md"; commit t22-r-status-fails; g push -q fork main
printf 'uncommitted\n' >> "$REPO/.claude/rules-src/r1.md"
printf 'not an index\n' > "$REPO/.git/index"
out="$(LIVE sync --changed)"
chk "(r) a failing git status blocks a live sync" "$( [ ! -e "$ACT/rules/r1.md" ] && printf '%s' "$out" | grep -q 'Sync skipped: git status failed' && echo 1 || echo 0)"
rm -f "$REPO/.git/index"; g reset -q --hard HEAD; sync --changed >/dev/null
# (s) aegis finding: when git cannot read the checkout at all, the gate must not be skipped. A live sync is refused.
printf 'broken\n' > "$REPO/.claude/rules-src/git-broken.md"; commit t22-s-git-broken; g push -q fork main
cp "$REPO/.git/config" "$FIX/git-config.bak"; printf '[broken\n' >> "$REPO/.git/config"
out="$(LIVE sync --changed)"; rc=$?
chk "(s) git failing in a real checkout refuses a live sync" "$( [ "$rc" -eq 1 ] && [ ! -e "$ACT/rules/git-broken.md" ] && printf '%s' "$out" | grep -q 'Sync refused: git cannot read' && echo 1 || echo 0)"
cp "$FIX/git-config.bak" "$REPO/.git/config"; sync --changed >/dev/null

echo "=== T23: SYNC_ALLOW_BRANCH=1 syncs only into a temp HOME, never the live one (card main-sync-lock) ==="
# The Windows gates run a real branch sync into a temp HOME (docs/ccv3-1/WINDOWS-GATES.md W2). A live HOME must refuse it.
# The fixture HOME sits under the temp dir; TMPDIR, TEMP and TMP name another dir so the fixture looks like a live HOME.
g checkout -q -b feat23
printf 'r\n' > "$REPO/.claude/rules-src/r.md"; commit t23-branch
OTHERTMP="$FIX/othertmp"; mkdir -p "$OTHERTMP"
out="$(TMPDIR="$OTHERTMP" TEMP="$OTHERTMP" TMP="$OTHERTMP" SYNC_ALLOW_BRANCH=1 sync --changed)"
chk "live HOME: SYNC_ALLOW_BRANCH=1 is refused with the dry-run-only message" "$(printf '%s' "$out" | grep -q 'dry-run only' && echo 1 || echo 0)"
chk "live HOME: r.md NOT live" "$(not "$ACT/rules/r.md")"
out="$(TMPDIR="$OTHERTMP" TEMP="$OTHERTMP" TMP="$OTHERTMP" SYNC_ALLOW_BRANCH=1 sync --changed --dry-run)"
chk "live HOME: a dry run with SYNC_ALLOW_BRANCH=1 still works" "$(printf '%s' "$out" | grep -q 'dry-run only' && echo 0 || echo 1)"
out="$(USERPROFILE="$HOMEDIR" TMPDIR="$HOMEDIR" TEMP="$HOMEDIR" TMP="$HOMEDIR" SYNC_ALLOW_BRANCH=1 sync --changed)"
chk "live HOME: TMPDIR=\$HOME (HOME is the account profile) does not make it temp" "$(printf '%s' "$out" | grep -q 'dry-run only' && echo 1 || echo 0)"
chk "live HOME: r.md still NOT live after the TMPDIR=\$HOME try" "$(not "$ACT/rules/r.md")"
# POSIX has no USERPROFILE: the account home comes from the passwd entry (a getent shim here), never from HOME (CLI round 1, minor).
# USERPROFILE names another dir, so only the passwd branch can match. An empty one breaks node's homedir() on Windows.
GT="$FIX/getent-shim"; mkdir -p "$GT"; printf '#!/bin/sh\necho "acct:x:1000:1000::%s:/bin/sh"\n' "$HOMEDIR" > "$GT/getent"; chmod +x "$GT/getent"
out="$(PATH="$GT:$PATH" USERPROFILE="$OTHERTMP" TMPDIR="$HOMEDIR" TEMP="$HOMEDIR" TMP="$HOMEDIR" SYNC_ALLOW_BRANCH=1 sync --changed)"
chk "live HOME: the passwd account home does not count as temp (USERPROFILE names another dir)" "$(printf '%s' "$out" | grep -q 'dry-run only' && echo 1 || echo 0)"
chk "live HOME: r.md still NOT live after the passwd-home try" "$(not "$ACT/rules/r.md")"
# aegis finding: a temp variable that names the root must not make every HOME temp.
out="$(USERPROFILE="$OTHERTMP" TMPDIR=/ TEMP=/ TMP=/ SYNC_ALLOW_BRANCH=1 sync --changed)"
chk "live HOME: TMPDIR=/ does not make it temp" "$(printf '%s' "$out" | grep -q 'dry-run only' && echo 1 || echo 0)"
SYNC_ALLOW_BRANCH=1 sync --changed >/dev/null
chk "temp HOME: SYNC_ALLOW_BRANCH=1 still copies (the W2 gate path)" "$(has "$ACT/rules/r.md")"
g checkout -q main

echo "=== T24: .githooks/pre-commit refuses a non-merge commit on primary main (card main-sync-lock) ==="
# Failure modes: (a) a plain commit on primary main passes, (b) a feature branch is refused, (c) a linked worktree on its own branch
# is refused, (d) the commit that finishes a conflicted merge (MERGE_HEAD) is refused, (e) the bypass does not work, (f) the refusal
# text does not name the bypass. gitleaks is a shim: the real hook fails closed without it.
GL="$FIX/gl-shim"; mkdir -p "$GL"; printf '#!/bin/sh\nexit 0\n' > "$GL/gitleaks"; chmod +x "$GL/gitleaks"
mkdir -p "$REPO/.githooks"
cp "$SCRIPT_DIR/../.githooks/pre-commit" "$REPO/.githooks/pre-commit"; cp "$SCRIPT_DIR/precommit-main-guard.sh" "$REPO/scripts/precommit-main-guard.sh"
# The real hook ends with `[ -f scripts/precommit-build-guard.sh ] && ...`: a fixture without that file would exit 1 on every commit. A no-op stub stands in.
printf '#!/usr/bin/env bash\nexit 0\n' > "$REPO/scripts/precommit-build-guard.sh"
git -C "$REPO" config core.hooksPath "$REPO/.githooks"
mc() { # mc <repo> <message>: add one file, then a real commit with the hook on; output returned
       printf '%s\n' "$2" > "$1/.claude/rules-src/$2.md"; git -C "$1" add -A >/dev/null 2>&1
       PATH="$GL:$PATH" HOME="$HOMEDIR" git -C "$1" -c user.name=f -c user.email=f@example.invalid commit -q -m "$2" 2>&1; }
subj() { git -C "$1" log -1 --format=%s; }
g checkout -q main
out="$(mc "$REPO" t24-main)"
chk "(a) a plain commit on primary main is refused" "$( [ "$(subj "$REPO")" != "t24-main" ] && echo 1 || echo 0)"
chk "(f) the refusal names the bypass variable" "$(printf '%s' "$out" | grep -q 'ALLOW_MAIN_COMMIT' && echo 1 || echo 0)"
g reset -q; rm -f "$REPO/.claude/rules-src/t24-main.md"
out="$(ALLOW_MAIN_COMMIT=1 mc "$REPO" t24-bypass)"
chk "(e) ALLOW_MAIN_COMMIT=1 lets one commit through" "$( [ "$(subj "$REPO")" = "t24-bypass" ] && echo 1 || echo 0)"
g checkout -q -b feat24
out="$(mc "$REPO" t24-feat)"
chk "(b) a commit on a feature branch passes" "$( [ "$(subj "$REPO")" = "t24-feat" ] && echo 1 || echo 0)"
g worktree add -q "$FIX/wt24" -b wt24 main
out="$(mc "$FIX/wt24" t24-wt)"
chk "(c) a commit in a linked worktree passes" "$( [ "$(subj "$FIX/wt24")" = "t24-wt" ] && echo 1 || echo 0)"
g worktree remove --force "$FIX/wt24"
# (d) conflicted merge on main. MERGE_HEAD passes only when it is on fork/main (reviewed code); a feature branch is refused.
g checkout -q main; printf 'main side\n' > "$REPO/.claude/rules-src/t24-conflict.md"; ALLOW_MAIN_COMMIT=1 mc "$REPO" t24-c1 >/dev/null
g checkout -q -b side24 main~1; printf 'side side\n' > "$REPO/.claude/rules-src/t24-conflict.md"; mc "$REPO" t24-c2 >/dev/null
g checkout -q main
git -C "$REPO" -c user.name=f -c user.email=f@example.invalid merge side24 >/dev/null 2>&1
printf 'resolved\n' > "$REPO/.claude/rules-src/t24-conflict.md"; git -C "$REPO" add -A >/dev/null 2>&1
out="$(PATH="$GL:$PATH" HOME="$HOMEDIR" git -C "$REPO" -c user.name=f -c user.email=f@example.invalid commit -q -m 't24 resolved merge' 2>&1)"
chk "(d) the commit that finishes a conflicted merge of a branch NOT on fork/main is refused" "$( [ "$(subj "$REPO")" != "t24 resolved merge" ] && printf '%s' "$out" | grep -q 'ALLOW_MAIN_COMMIT' && echo 1 || echo 0)"
git -C "$REPO" merge --abort >/dev/null 2>&1
git -C "$REPO" push -q "$FORKBARE" side24 >/dev/null 2>&1   # the bare remote needs the objects before its main can name them
git -C "$FORKBARE" update-ref refs/heads/main "$(git -C "$REPO" rev-parse side24)"; g fetch -q fork
git -C "$REPO" -c user.name=f -c user.email=f@example.invalid merge fork/main >/dev/null 2>&1
printf 'resolved\n' > "$REPO/.claude/rules-src/t24-conflict.md"; git -C "$REPO" add -A >/dev/null 2>&1
out="$(PATH="$GL:$PATH" HOME="$HOMEDIR" git -C "$REPO" -c user.name=f -c user.email=f@example.invalid commit -q -m 't24 resolved fork merge' 2>&1)"
chk "(d2) the commit that finishes a conflicted merge of fork/main passes (MERGE_HEAD on GitHub main)" "$( [ "$(subj "$REPO")" = "t24 resolved fork merge" ] && echo 1 || echo 0)"
git -C "$REPO" config --unset core.hooksPath >/dev/null 2>&1

echo
echo "passed=$pass failed=$fail"
[ "$fail" -eq 0 ]

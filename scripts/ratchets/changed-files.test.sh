#!/usr/bin/env bash
# changed-files.test.sh - card changed-files-renames, hygiene by card coord-shell-test-wiring.
# Runs scripts/ratchets/changed-files.sh in a scratch git repo.
# A file that moves out of a folder must list BOTH paths (the old one and the new one), in the base form and in the first-push form
# (empty base: the HEAD commit's own changes). A file that is only edited must list once. Names with a space or a non-ASCII letter list as they are.
# CI runs it on Linux (job ratchets of ccv3-checks.yml). On Windows run it with Git Bash, not the bash on PATH (WSL):
# "C:/Program Files/Git/bin/bash.exe" scripts/ratchets/changed-files.test.sh
# Prints one PASS or FAIL line per case and exits 1 when any case fails.
set -uo pipefail

# A hook or a CI step can export these: git would then work in another repo.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/changed-files.sh"
work="$(mktemp -d)" && [[ -d "$work" ]] || { echo "FAIL mktemp -d gave no folder"; exit 2; }
trap 'cd / ; rm -rf "$work"' EXIT
fail=0

g() { git -c user.name=t -c user.email=t@t -c commit.gpgsign=false "$@"; }

cd "$work" || exit 2
g init -q -b main
g config core.autocrlf false
g config core.quotepath true
# A host with diff.renames=false would list a move as delete plus add with no flag: force rename detection on, so the rows prove --no-renames.
g config diff.renames true
mkdir -p apps/agentic-os/src docs
printf 'a long enough file body so that git sees the rename\nline two\nline three\nline four\n' > apps/agentic-os/src/x.ts
printf 'a second long enough body with an odd name\nline two\nline three\nline four\n' > "docs/é a.md"
printf 'one\n' > docs/a.md
g add .
g commit -q -m base
base="$(g rev-parse HEAD)"

printf 'one\ntwo\n' > docs/a.md
g add .
g commit -q -m edit

mkdir -p scripts
g mv apps/agentic-os/src/x.ts scripts/x.ts
g mv "docs/é a.md" "scripts/é a.md"
g add .
g commit -q -m move

# One path per line, sorted, from the NUL-separated output.
listed() { bash "$script" "$@" | tr '\0' '\n' | LC_ALL=C sort; }

check() {
  local name="$1" want="$2" got="$3"
  if [[ "$want" == "$got" ]]; then
    echo "PASS $name"
  else
    echo "FAIL $name"
    echo "  want: $(printf '%s' "$want" | tr '\n' ' ')"
    echo "  got:  $(printf '%s' "$got" | tr '\n' ' ')"
    fail=1
  fi
}

want_base=$'apps/agentic-os/src/x.ts\ndocs/a.md\ndocs/é a.md\nscripts/x.ts\nscripts/é a.md'
want_head=$'apps/agentic-os/src/x.ts\ndocs/é a.md\nscripts/x.ts\nscripts/é a.md'
check "CF-sh1 base form lists the old and the new path of each move, a space and a non-ASCII name as they are, and the edited file once" "$want_base" "$(listed "$base")"
check "CF-sh2 first-push form (empty base) lists the HEAD commit only: both paths of each move, not the earlier edit" "$want_head" "$(listed "")"
check "CF-sh3 all-zero base falls back to the HEAD commit" "$want_head" "$(listed 0000000000000000000000000000000000000000)"
check "CF-sh3b an unknown non-zero base falls back to the HEAD commit" "$want_head" "$(listed 1111111111111111111111111111111111111111)"

# An edit with no move lists the file once, and only that file.
printf 'one\ntwo\nthree\n' > docs/a.md
g add .
g commit -q -m edit2
check "CF-sh4 a file that is only edited lists once, nothing else" "docs/a.md" "$(listed "$(g rev-parse HEAD~1)")"

# Output is NUL-separated: no newline between paths (the base form here holds 5 paths).
nul_count="$(bash "$script" "$base" | tr -cd '\0' | wc -c | tr -d ' ')"
check "CF-sh5 the output is NUL-separated (5 paths, 5 NUL bytes)" "5" "$nul_count"
nl_count="$(bash "$script" "$base" | tr -cd '\n' | wc -c | tr -d ' ')"
check "CF-sh6 the output holds no newline" "0" "$nl_count"

exit "$fail"

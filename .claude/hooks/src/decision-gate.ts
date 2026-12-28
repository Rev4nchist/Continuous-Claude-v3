#!/usr/bin/env node
/**
 * decision-gate -- PreToolUse. Pathway flow v2, design N3.
 *
 * Denies, in a CCv3 checkout and in a covered app folder (see "App folders" below), a command that needs Dave's tap (an AskUserQuestion answer, written by decision-ledger as a
 * DECISION in the store, scripts/github/lib/decisions.mjs) when that tap is not on record. The deny text names the question to ask.
 *   open-pr   a PR create (gh api .../pulls POST, gh pr create): needs "Open draft PR" for (branch, head of the branch).
 *             Standing yes (Dave, 12-08): in a CCv3 checkout one draft create runs with no tap (standingYes, shared/standing-open.ts) when
 *             ALL hold: the command is one plain `gh api repos/<CCv3>/pulls` with -F draft=true, base=main, -F body=@<file> (a relative, drive
 *             or /<drive>/ path) and a named head, with no doubled quote in PowerShell; fork/<branch> is that head; a pre-pr stamp under 24
 *             hours old (a time with a zone) matches head and body, holds the result rows of a real run, and its code review ran (or a
 *             verified docs-only branch); and the seat GO store has a go or go-kept row for the head. Anything else keeps the tap. A subagent never gets it.
 *             The allow is logged. A land and a merge keep their tap.
 *             The same for a registered app (Dave, 12-27, card app-one-click; appStandingYes): the contract of the app on CCv3 main stands in the place
 *             of the GO row, and the head is on the remote that contract names. The Land tap of an app PR also allows its ready step (appReadyIn).
 *   land      land-pr.ps1, gh pr merge, gh api .../merge: need "Land now" or "Land when READY" for the PR. A PreToolUse hook
 *             does not call GitHub for the PR head. So land-pr.ps1 (which pins the head itself, land-decision.mjs) passes on a PR-level
 *             tap, and a raw merge command passes only with sha= or --match-head-commit equal to the tapped head.
 *             A command with several lands or merges (&& ; | newline) is judged one segment at a time: each needs its own tap and sha.
 *   store     a write to the decision store: Write, Edit, NotebookEdit, the Desktop Commander writes (write_file, edit_block,
 *             move_file and write_pdf, by path or destination; a .. in the path is collapsed), and shell text that writes the
 *             store or runs its code (node -e ...). Shell text that uses a tap up (land-decision.mjs use) or loops
 *             pr-checkpoint.mjs --json --pr is denied too: the model must not burn taps from a shell. That text check is best
 *             effort (a loop built from variables is not seen). Only decision-ledger writes decisions, and the stamp-keep carry moves an
 *             unused review pick and Land tap to a new head after a clean merge of main (stamp-keep.mjs --carry, folder only; it runs its own
 *             predicate and re-proves the heads inside the lock). Code that imports lib/stamp-keep.mjs or decisionCarry is denied like a store write. A plain read passes.
 *             The same lock holds the seat GO store (.claude/state/seat-facts), because a row there opens a draft with no tap: a tool
 *             write by path, and shell text that names the folder beside a write word. A run of seat-facts.mjs names no path and passes.
 *             The pre-pr stamp (.claude/cache/pre-pr/stamp.json) is locked the same way (pre-pr writes it from its own process).
 *             NOT SEEN, and not stopped: the lock is a guard against mistakes and common shapes, not against code written to get round it.
 *             A GO row or a stamp can still be written by (1) code that imports writeRow (node -e, a scratch script), (2) CLAUDE_CODE_SESSION_ID
 *             set to the seat's id on the real seat-facts.mjs go, (3) a program that builds the path (python -c, [IO.File]::WriteAllText, a
 *             PowerShell alias such as sc, ac or ni), (4) a junction or link to the folder. Two more bounds: a GO row never expires and has no
 *             revoke row, and the pushed head is read from the local fork/<branch> ref, as pre-pr-gate reads it. Dave sees all of this at the Land tap.
 *   push      git push (git, git.exe, git-safe.ps1, git-for.ps1; any -C, -c, --no-pager before the verb) to the fork from a CCv3 checkout,
 *             to a branch other than main: needs "Commit and push" or "Push only" (ship step) for that branch and for the TREE being pushed.
 *             "Commit and push" is bound to the index tree before the commit (ship-ask.mjs), so the check compares it with <src|HEAD>^{tree}
 *             at push time: the head moves when the commit is made, the tree does not. "Push only" is asked with nothing staged and is bound
 *             to HEAD^{tree}. It licenses a push that has no commit chained before it, never a commit and push in one command. A force or delete form (--force, -f, --force-with-lease, +refspec,
 *             --mirror, --all, --tags, --delete, -d, --prune, :dst) is denied even with a tap. A push to origin (upstream) is denied.
 *             A dry run, --help, `git stash push`, another remote and a checkout that is neither CCv3 nor covered pass. A push to main passes unless it is a force form.
 *             A command with several pushes is judged one push at a time, like land.
 * App folders (card coord-decision-gate-app-repos, Dave's taps D1 a and D2 a; for the push, Dave's decision of 2026-11-13 replaces D2 a:
 * only a push to a default branch needs a tap). A folder that is NOT a CCv3 checkout is covered when
 * shared/tap-scope.ts says so: its git toplevel, or the main root of its worktree, EQUALS the root of a live registry entry that is not
 * continuous-claude and not switched off. isCcv3Checkout is always asked first (routeOf, fixer G), and every CCv3 path keeps its code, key
 * and texts (G4: stdout byte-equal to base main 7a0e2f34). The CCv3 differences, both listed: (R5c) a create or merge in a CCv3 checkout
 * whose gh call names another repo (-R, --repo, GH_REPO in its own or ANY earlier segment, a repos/<o>/<r> path, a PR URL) is denied
 * "go to that repo folder" (repo-foreign) before any CCv3 signal of the whole text counts, never judged with the CCv3 key; (BACKSLASH) a
 * -C value with a backslash is judged as the folder it names. The repo is read only where gh takes one, in the gh
 * call's own command, outside quoted prose (commandRepo, F1): a --body, a --title, a heredoc or a chained gh call names no repo. In a
 * covered folder a CCv3 slug outside that command (a CCv3 URL in a --body) does not open the CCv3 rule. In a covered folder the gate proves the tap only (no
 * pre-pr stamp, no CI, no READY). The key is ONE rule in scripts/github/lib/repo-identity.mjs (pushKey, ghKey), which app-ask.mjs runs over
 * the same git questions, so the tap it writes has the key read here (fix round 1, fixer C). Key repo: the lowercased GitHub owner/repo; a
 * URL with no github.com slug keys on the github field of the entry when its owner/repo equals it (an SSH host alias), else on
 * local:<entry key>:<target> (one key per non-GitHub target); a folder with no remote keys on local:<entry key>.
 *   push      the push URLs (every pushurl) of the remote the push names (a remote name is resolved by git first, then a URL or a path),
 *             else of @{push}; neither: denied "name the remote". Push URLs of two repos: denied (push-urls, one push URL per tap). The
 *             branch is the destination; a bare push updates the branch of @{push} when it goes to that remote (push.default=upstream).
 *             The offer names --remote, --branch and --src (the tree is of the source ref). Every remote is gated, none is banned.
 *             Dave 11-13: only a push that can update a DEFAULT branch of the target needs a tap (compared in lower case, fix round 5
 *             F6: Main and MASTER count): main, master, and the branch
 *             refs/remotes/<remote>/HEAD names (one git symbolic-ref --quiet --short, of a configured remote only: a URL target is off
 *             the list below). heads/<b> and refs/heads/<b> are <b>; @ is the current branch (both on the tap path).
 *             STRICT ALLOW-LIST (fix round 3, fixer H; it replaces the fixer F reading of shell text): a push skips the tap only when
 *             ALL hold. Command: every segment is a cd, read-only git, a plain commit or a push, 2>&1 allowed (steadyCommand: no
 *             checkout, tag, config or add before it). Text: git (plain path) or git-safe.ps1 (direct, or pwsh [-NoProfile] -File) push
 *             with no lead-in (no VAR=, env, sudo, xargs), no global option but -C, only the
 *             options -u --set-upstream -q --quiet -v --verbose --porcelain --progress --no-progress, and no positional or exactly
 *             <remote> <branch> as plain words (remote ^[A-Za-z0-9][A-Za-z0-9._-]*$; branch ^[A-Za-z0-9][A-Za-z0-9._/-]*$, no .., no //,
 *             no trailing / or .lock, not refs/ heads/ tags/ remotes/, not HEAD; so no colon, no +, no @, no quote). (Fix round 4: the
 *             GIT_CONFIG / HOME text test is gone; a lead-in or an assignment segment already fails the two rules above.) Checkout: a
 *             configured remote (git remote lists it); no push config in pushConfigOf; no local refs/tags/<branch>; a destination (a
 *             bare push: the branch of @{push}) that is not main, master or the branch of a readable remote HEAD. Anything else takes
 *             the tap path, unchanged; a command with several refspecs passes only when every one does.
 *             Hard denies, tap or not (scope app-push, below):
 *               push-unsafe: force, delete, mirror, all, branches, tags, prune, and any prefix of those long names (--mirr, --del,
 *               --al: git takes a unique prefix; fix round 4), a force letter before the o of a short bundle, a remote.<r>.mirror that
 *               is not false or a + remote.<r>.push (the text names the key and says to ask Dave).
 *               push-target-unresolved: --repo (name the repo as the remote argument); push config that makes git write more than the
 *               branch the tap would name (fix round 4, critic major 1): any remote.<r>.push for a push with no colon refspec, push.default=
 *               matching for a bare push only, push.recurseSubmodules (not a false word or check) or submodule.recurse on unless the command
 *               says --no-recurse-submodules, push.followTags on unless --no-follow-tags; the same on the command (--follow-tags,
 *               --recurse-submodules=<on>, a -c push.*, remote.* or submodule.* key); a short bundle with o (-oh, -uo x: the rest is the
 *               push option value); and a hidden push (below). The text names the way out: git push <remote> <src>:<dst>
 *               --no-recurse-submodules (plus --no-follow-tags), which takes the tap path.
 *               Also: a subagent push, push URLs of two repos, a remote or branch that cannot be named, position unknown.
 *             THE VERB RULE (fix round 6; Dave's decision 2026-11-13, seat session, "Stop accidents, list the rest"): the gate stops
 *             ordinary commands and mistakes (a plain force push, a push to a default branch, a subagent push, an unusual push form).
 *             rawVerdict judges by the VERB of each git call outside quotes (a git word anywhere outside quotes counts: fail closed),
 *             never by the word push anywhere in the text. Verb push: `ok` when the WHOLE text is the strict reading (steadyCommand, each
 *             push segment one call whose every word the strict reader accounts for: the listed options, a dry run or help (quiet is
 *             decided ONLY here, F1), one -C at most (F4), no or exactly <remote> <branch>); else every shape takes the tap path.
 *             Another plain verb (add, commit, log, stash): no push, so a commit message, a grep pattern or an echo text that holds push
 *             is text. The TAP PATH, never a hard deny, in the first covered folder of the raw folders (the cwd, the cd and -C words of
 *             the raw text, chained, and the move targets): a verb that is no plain word ($, backtick, a bracket, %, a quote, a backslash,
 *             a glob, or -c alias.<x>=), a shell -c, eval, cmd /c, pwsh -Command, Invoke-Expression or $( ) payload with git and push,
 *             and a push call no shape reads (an unknown global option, a wrapper or control word the shapes do not read). The HARD
 *             deny of the rule is a force spelling (--force*, --mirror, --delete and their prefixes, f or d in a short push bundle, +
 *             before a word) in a segment that holds a push call, such a payload or a -c alias.<x>= whose value holds push (seat ruling c,
 *             11-13): push-unsafe. A force word of another command (test -f)
 *             is no force. A reader throw is a push off the list: the tap path (catchShapes). A CCv3 or uncovered folder gets no deny
 *             from it (G4). PUSH_GIT and the CCv3 shapes are unchanged.
 *             KNOWN LIMITS (Dave 11-13: deliberate tricks are out of scope, listed, not read): a verb built at run time (git pu${x}sh,
 *             $'\x70ush', ${X:-push}, PowerShell ("pu"+"sh")) only takes the tap path when its git word is visible; an alias already in
 *             git config; encoded text; git send-pack; gh api writes to git refs; git config set in the environment; the git-safe and
 *             git-for wrappers pass git options on unread; a quoted $( ) whose git is not first (x="$(cd A && git push)"); text piped to a
 *             shell (echo '...' | sh); a variable for git ($GIT push).
 *             RULING B (F3, F4): a literal GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, --git-dir or --work-tree value names a repo folder
 *             (<root>/.git is <root>); a covered one is judged with the app rule (app-push), a CCv3 one or one that names no folder keeps
 *             the base path and text. Two or more -C values are applied in order, each relative to the one before (chainDir); a chain
 *             folder the base reading (last -C wins) misses is judged too when it is covered.
 *             RESIDUAL (fix round 4, critic major 4; seat rule: no network in the gate): the default branch is read from the local
 *             refs/remotes/<r>/HEAD. If GitHub's default changed and the local ref was not refreshed (git remote set-head <r> --auto),
 *             a push to the new default can pass with no tap. main and master are always default, so the common case holds.
 *             RESIDUAL: git config set in the environment (GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT, a moved HOME) is not read; such a
 *             text is off the allow-list and takes the tap path, not a deny. A failed config read takes the tap path too. The wrappers
 *             (git-safe.ps1, git-for.ps1) get the -oh bundle test only: a git global option they pass on is not read. The config test
 *             denies on any matching line, where git uses the last one: a local false over a global true still denies (over-deny).
 *   create    "Open draft PR" for (key repo, branch, head); fix round 5 (F8): a base the create names (--base, -B, base=) is in the key
 *             (repo-identity.mjs openPrKey: repo@branch:base) and in the offer. merge: "Merge now (no READY check)", accepted only here, with sha= or
 *             --match-head-commit equal to the tapped head. Key repo: the FETCH URL (gh reads it) of the @{push} remote, else of the
 *             only remote. A named repo (-R) must be the fetch repo of a remote of the folder, and that remote keys it. Two or more
 *             remotes and none named, or one remote that fetches from one repo and pushes to another (fetch-push-differ): denied, name
 *             the repo with -R. Scope other (decisions.enforce). The land script stays a CCv3 tool.
 * Position unknown (popd, cd -, a bare cd) denies when the cwd or a known folder is CCv3 OR covered. Every deny text a covered folder shows
 * names the folder and the offer command by full path (node '<home>/continuous-claude/scripts/github/app-ask.mjs' <sub-command> --dir '<folder>';
 * the script path is in single quotes since seat review 1, item 6, and a home with a quote mark gets the stop line).
 * F2: a value from the repo or the command (branch, remote, folder) goes into that command only as one plain word (a folder in single
 * quotes). Fixer G: an unsafe value never gets a placeholder or a quoting rule. When app-ask reads the same value itself (the @{push}
 * remote, the current branch, the payload cwd) the command leaves the flag out; else the text holds one plain line: the value cannot be
 * passed safely in a command, tell Dave. An SSH host alias of an entry with no github field gets a line that the entry needs that field
 * (open-pr, merge). Every such value in an app text is one plain line (oneLine). Coverage runs no git unless a live entry root holds the folder by the path test (underLiveRoot: files only, F8).
 * Registry missing: nothing is covered, an allow; silent, except when LANE_REGISTRY_PATH names the file: then a guard-log row
 * (registry-missing, with the effect) and one warning line that names the file only; the line also ends the warn or deny text of the same
 * call. Registry corrupt (seat review 1, item 4; it replaces the S5 "pass with a warning"): the file exists but does not parse after one
 * retry (tap-scope.ts readRegistry). A push, a PR create and a merge in any folder outside CCv3 is then DENIED (registry-corrupt), with a
 * text that names the file and the way out (fix the file, or ask Dave); position unknown too. A push gets scope app-push off the tap path
 * (hard); a create or merge gets scope other, read with the home flags (decisions.enforce, as every app create or merge deny). A CCv3
 * checkout never reads the registry, so it keeps its old behaviour. Not covered by it: the denies that rest on a covered folder only
 * (the verb rule's unread push, cd-unexpanded, GIT_DIR and the cd alias, the catch of a git throw): with a corrupt registry no folder is
 * covered, so those keep their uncovered result.
 * LIMIT (seat answer S2): the gate reads the registry file itself, not the board key. Any session can edit the registry or its mirror, so
 * coverage guards against a slip, not against a session that edits the registry to dodge the gate. A create or merge that names a covered
 * repo, run from a folder that is neither CCv3 nor covered, is not judged.
 * KNOWN LIMITS of the app path (seat review 1, stated, not fixed):
 *   - A remote host with no dot (an ssh config alias such as github-work) is read as GitHub (repo-identity.mjs githubHost), so its
 *     owner/repo tail can take the github field of the entry.
 *   - A relative path target (git push ../other.git) keys on its text (local:<entry>:../other.git), not on the folder it names.
 *   - '@' in a local target makes the key ambiguous: decisions.mjs:34 joins repo and branch with '@' (local:e:/srv/a@b.git@feat).
 *   - git+ssh:// and www.github.com URLs give no GitHub slug. git+ssh:// keys as GitHub only through the github field of the entry
 *     (with no field, open-pr and merge ask for it). www.github.com always keys as local:, so open-pr and merge refuse it (gh cannot
 *     take that key): a dead end with no way out but a plain github.com remote.
 *   - git write-tree (a chained commit here, staged files in app-ask) writes tree objects into the repo: the one write of a read path.
 *   - The path test (underLiveRoot) treats a .git read error other than not-found as "no worktree", and the registry reader drops an
 *     entry with no key or a relative path, both silently.
 *   - app-ask.mjs (registryEntry) and tap-scope.ts (nearestEntry) pick an entry in a different order when two entries match one
 *     checkout: app-ask tests the raw and the real spelling of each entry in entry order; tap-scope tests the raw spelling against
 *     every entry first, then the real one. The entry key, and so a local: key, can then differ.
 *   - app-ask.mjs refuses a CCv3 checkout by the raw remote config (url, pushurl); the gate asks git remote -v (insteadOf applied).
 *   - commandRepo reads -R at the end of a short-flag cluster (-fR x) even when an earlier letter takes a value (-tR x is a title "R"):
 *     it fails closed.
 *   - Single use: an app tap is bound to the repo, the branch and one head or tree; the gate does not consume it; it ends with a new
 *     offer for the same step, key and head, or after 7 days (reviewer-2 round, seat 3c; pinned both sides).
 * Seat 3d (reviewer-2 round; Dave: never print a key): every remote in a text and in the offer --remote goes through stripCredentials
 * (repo-identity.mjs), and out() strips any scheme://user:token@ left in the output. The key is unchanged: a URL keys on its owner/repo
 * or on its stripped text, so the printed --remote gives the key the gate reads.
 * Reviewer-2 round, item 1 (an unpaired quote in a message hid a later push): readCommand blanks the body of a data heredoc or
 * here-string before any reading (blankBodies, the rule above blankHeredocs), so every maskQuoted site gets the blanked text. When a
 * quote is still left with no pair (hiddenPieces; # comments dropped first), a git push at a command position inside a quoted span is a
 * push no shape reads (rawVerdict: the tap path; a force, delete or wide spelling in that piece, or a subagent, makes it hard), and a gh
 * create or merge there is denied position-unknown in a covered folder. A CCv3 or uncovered folder gets no new deny from it. Item 3: the
 * cd-unexpanded and the unread-push denies are the tap path only when the push holds no hard kind and no agent_id; a payload push (sh -c)
 * with a force, delete (:dst) or wide (--all, --tags, --prune, --branches) spelling is push-unsafe. Item 4: a store write no longer
 * returns before the shapes; its deny comes first, and the shapes of the same command are judged too.
 * KNOWN LIMITS of this round (stated, not fixed):
 *   - In a CCv3 folder, when the blanker declines (PowerShell $msg = @' ... '@ then git commit -m $msg; git push --force fork feat), the
 *     push stays hidden as on main; card prflow-push-blocks carries it.
 *   - A git or gh subcommand that gives its stdin to a shell (for example a submodule foreach or an alias that starts sh) runs a
 *     blanked body: the blanker trusts the git or gh word of the segment.
 *   - git push -oh <remote> <branch>: the reader takes -h as help, so the push has no shape and takes the tap path; with enforceAppPush
 *     false it warns (seat ruling).
 *   - The missing-registry notice appears only when LANE_REGISTRY_PATH names the file; a corrupt registry gives no deny for a push that
 *     has no shape (the raw push denies need a covered folder, and a corrupt registry covers none).
 * Where it runs. A push, a create, a land and a merge are each judged in EVERY folder on the cd path before them (dirsAfter): with no cd,
 * the payload cwd; else the folder after each prefix of the cd list. The cwd joins them when any cd before the shape is joined to it by
 * something other than && (`;`, `||`, `|`, `&`, a line end), or follows a `||` or a pipe: that cd can fail or be skipped (`cd B extra`,
 * `true || cd B`) and the shell stays in the cwd (looseJoin, as pre-pr-gate planRun). A cd may not run (||, a subshell, &, a pipe, a comment),
 * so one deny in any of those folders denies. A cd after the shape never counts. When popd, Pop-Location, `cd -` or a bare cd comes
 * before a push, a create or a merge, the folder is unknown: it is denied if the cwd or a folder on the known cd path is a CCv3 checkout, or the
 * command names CCv3 (create and merge only). A push with an absolute -C names its folder, so it is judged there. The land script reads no folder, so it is judged by its tap only.
 * A cd target the shell expands and this hook cannot (`$D/..`, `$(pwd)/..`, a backtick, `~`, a glob, a PowerShell expression) is an unexpanded folder: denied in any checkout (cd-unexpanded),
 * and so is a relative cd after it (`cd $D && cd ..`). The same holds for a -C value. Fix round 6 (item 2): for the coverage test a leading ~, $HOME,
 * $env:USERPROFILE or %USERPROFILE% of a cd, -C or GIT_DIR value is the home folder (knownDirs); in a covered folder the deny is the app-push tap path;
 * a CCv3 or unknown target keeps the base deny and text. GIT_DIR, GIT_WORK_TREE or GIT_COMMON_DIR in the text, and a cd alias (alias go=cd, Set-Alias go Set-Location),
 * are denied in any checkout too (the folder is not named). A bash cd name spelled `c\d`, `c''d` or `''cd` is read as cd. A comment line with an open `(` or backtick opens no subshell.
 * A wrapper before git (env, nice, timeout, xargs, setsid, sudo, with their options) is still a push.
 * Accepted over-deny: an unquoted read of the name (`echo $GIT_DIR`, `unset GIT_DIR`), an alias for cd that is never used, a variable cd before an absolute one (`cd $D && cd /abs`: the prefix is judged).
 * A quoted GIT_DIR= in an argument (`git commit -m "GIT_DIR= fix"`, `echo "GIT_DIR=x"`) is text. Accepted residual: `[Environment]::SetEnvironmentVariable('GIT_DIR', ...)`.
 * Accepted residual: `"cd" A` (a quoted name with letters in it), `sh -c '...'`, GIT_DIR set in the shell session before the command, GH_REPO, CDPATH,
 * a wrapper not listed (`doas`, `chrt`, `flock`), text sent to an existing Desktop Commander shell.
 * NOT gated: anything else. Known gaps: a push inside a child process (land-pr.ps1, scheduled jobs), `bash -c '...'`, a variable or alias for git.
 *
 * Mode. `decisions.enforce` is a TOP-LEVEL block of review-router.config.json (not `checkpoint`). Only a literal true denies.
 * Anything else, a missing file included, is WARN mode: the command runs and the hook adds a context line (and a log row).
 * This is the opposite of pre-pr-gate, which fails closed on a missing config: this gate ships OFF.
 * The push gate has its own flag, `decisions.enforcePush`, read the same way (a literal true denies; absent warns). A deny has a scope,
 * push, app-push or other, and the flag of its scope decides it in all three places: decide(), the subagent deny and the handle() catch.
 * app-push (a push deny in a covered folder) is the reverse: it DENIES by default, and only a literal false of `decisions.enforceAppPush`
 * makes it warn (seat condition G1). routerFlag reads only a literal true, so the gate parses the config text for that one key.
 * Dave 11-13 ("Hard denies always deny"): decisions.enforceAppPush literal false softens ONLY the tap path of an app push (a push to a
 * default branch, a push form off the strict list, the no-tap reasons: the shipTap deny, marked tapPath). The HARD denies of the app
 * push path stay denies whatever the flag says: a force push in any spelling (push-unsafe), a subagent push, a mirror or '+' push
 * config, config that widens the push, --repo, an o bundle, and every other app-push deny (hardAppDeny). The tap path (tapPath) is also
 * the verb rule's unread push and the cd-unexpanded deny of a covered folder (fix round 6). The catch does the same for the hard kinds the
 * text alone shows (hardAppCall). CCv3 scopes and texts are unchanged.
 * Fix round 5 (ruling C, F5): enforceAppPush is read ONLY from <home>/continuous-claude/review-router.config.json, never from the payload
 * cwd upward, so a config file inside an app repo cannot turn its denies into warnings. Fix round 6 (item 1): so is decisions.enforce for
 * a deny of a covered folder (homeFlags: an app create, merge, position-unknown, cd-unexpanded or repo-moved; and the catch of a covered
 * call). CCv3 and enforcePush keep the lookup below.
 * A git throw after the path test put the folder under a live root reaches the catch as AppScopeError (scope app-push). A throw before
 * that (git remote -v fails or times out) gets app-push too when a push of the call runs in a folder the path test puts under a live root
 * (pushUnderLiveRoot), and so does a cd-unexpanded or GIT_DIR deny (coveredAmong). App-folder git (Deps.appGit, run inside inApp) stops
 * 7 s after the hook start (GitDeadlineError); the CCv3 path, isCcv3Checkout included, keeps the base runner with no total deadline (fix
 * round 3, item 4). Each git answer is kept for the rest of the call (perCall), keyed by its runner too.
 * LIMIT (what is left of the old one): a git throw keeps scope push when the path test does not place the folder under a live root
 * outside the continuous-claude root: a folder on a network path that is a linked worktree of a root elsewhere (no file is read there),
 * a worktree whose .git file cannot be read, and a live entry nested in the continuous-claude root (it may be a CCv3 checkout).
 * A command that mixes a push with a land is judged per scope: either flag that is on denies its own part.
 * The config is read from the payload cwd upward (no git), then from <home>/continuous-claude.
 *
 * Posture when enforcing: a gated shape that cannot be judged (git fails, no PR number in the text) is denied. Everything else passes.
 * Unreadable input (not JSON) has no visible shape: it passes, with one line on stderr. Blocking it would block all work.
 * A subagent (agent_id) never has a tap: its create, land and merge are denied, and so is a push to the fork of a CCv3 checkout (a push in
 * another repo, or to another remote, is not ours), and so is any push in a covered folder. -CleanupOnly never merges, so it passes.
 * There is NO override: no SKIP_* variable. Dave's tap is the only way, except the standing yes for a draft open above. The hook guards against mistakes, not a hostile agent:
 * a command built from variables, an indirect script, or a store write from a language other than node is not seen.
 * Known best-effort gap: a Windows 8.3 short name of the store (DECISI~1.JSN) reaches the same file and is not seen.
 * A tool path is read with a ::$DATA or :stream suffix and trailing dots or spaces removed. The fields read are PATH_FIELDS.
 *
 * Two gates: the PreToolUse matcher in settings.json.template and COMMAND_TOOLS / WRITE_TOOLS below.
 * Guard: hook-matcher-runtime-consistency.test.ts.
 */
import { spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join, posix, resolve } from 'path';
import { isPrOpenCommand, isPrOpenText, joinContinuations, normalizeGh, squashQuotes } from './pr-opened-review-loop.js';
import { CCV3_REPO, commandRepo, fileFedGraphql, hasNonLiteralRepo, isReadyShape, namedRepo, priorGhRepo, readyCallsAcrossShells } from './shared/checkpoint-shapes.js';
import { answerKeyHitsOf } from './shared/answer-paths-door.js';
import { skipsWorker } from './shared/gate-fast-path.js';
import { decisionHeld, decisionKey, decisionNewest, decisionRead, decisionRows, decisionUse, decisionsPath } from './shared/decisions-store.js';
import { HELD_LANES_TIMEOUT_MS, ownCardBranch, readHeldLanes } from './shared/held-lanes.js';
import { countIdsIn, loadHoldoutIds } from './shared/holdout-ids.js';
import { CALL_START, GLOBAL_OPT, PATH_PREFIX, VAL, gitCallRe, isGitToken, isSafeToken, safeCallRe } from './shared/git-call.js';
import { boundedForMask, guardLogPath, logGuardDecision, logGuardError, maskSecrets } from './shared/guard-log.js';
import { reservePath } from './shared/cli-skip-reserve.js';
import { blankInertQuotes, docAppendReadable, isDocAppend, isTextOnlyCommand } from './shared/inert-quotes.js';
import { blankDocHeredocBody } from './shared/doc-heredoc.js';
import { maskQuoted, quotedSpans } from './shared/mask-quotes.js';
import { routerFlag } from './shared/router-config.js';
import { isOpenPrLabel } from './shared/open-pr-label.js';
import { readShellCommand, mayRunUnderCmd } from './shared/shell-tools.js';
import { WALKER_BUDGET_MS, parseCalls, progName, watchWalkerChildren, type Call, type ParseOpts, type ParseResult } from './shared/shell-ast.js';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { defaultEntry, PROGRAM_WORDS, strip, VERB_WORDS } from './shared/shell-judge.js';
import {
  coverageOf, ghKey, ghRemote, keyRepo, needsGithubField, oneLine, openPrKey, pushDefaults, pushKey, readRegistry, underLiveRoot, type GitRun, type Registry,
} from './shared/tap-scope.js';
import { appContractIn, bodyDiffers, draftCreateOf, hasGoRow, readGoRows, stampProves, type AppContract, type DraftCreate, type GoRowFile } from './shared/standing-open.js';
import { createRefusal, namesOtherCall, oneCommand, onePrCreate, readCreates, type ReadCreate } from './shared/create-reader.js';
// @ts-ignore TS7016: repo-identity.mjs has no declaration file (tap-scope.ts imports it the same way; esbuild bundles it).
import { stripCredentials } from '../../../scripts/github/lib/repo-identity.mjs';

const HOOK = 'decision-gate';
/** Seat 3d (Dave: never print a key): a remote as text, with no user:token part (the strip app-ask and the key use). */
const noCreds: (remote: string) => string = stripCredentials;
const DC = 'mcp__plugin_desktop-commander_desktop-commander__';
export const COMMAND_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell', `${DC}start_process`, `${DC}interact_with_process`]);
export const WRITE_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'NotebookEdit', `${DC}write_file`, `${DC}edit_block`, `${DC}move_file`, `${DC}write_pdf`]);
/** The fields of a write tool that name a file. The Desktop Commander field names are not fixed by a schema we can read: read them all. */
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'destination', 'source', 'outputPath'];
const GIT_TIMEOUT_MS = 2000;

/** The options of one git read (card coord-decision-gate-round3-content-scan, F5): only the push scan sets them; absent keeps the defaults. */
export interface GitReadOpts { maxBuffer?: number; timeout?: number }
export interface Deps {
  git: (cwd: string, args: string[], opts?: GitReadOpts) => { status: number; stdout: string };
  /**
   * The ms left of the hook budget (HOOK_BUDGET_MS from the hook start). The push scan gives its reads no more than this, and denies when it
   * is gone before a read can run: a hook killed at 10 s writes no deny. Absent (tests): no budget.
   */
  scanLeft?: () => number;
  readFile: (path: string) => string | null;
  /** True when the path is there. readFile answers null for a missing file and for one that cannot be read; this tells them apart. Absent (tests): not known. */
  fileExists?: (path: string) => boolean;
  env: NodeJS.ProcessEnv;
  home: string;
  /**
   * Card push-gate-warn-faults (seat ruling 2026-12-02, option B): the ids of the lanes THIS session holds, read live from the lane shim, in at most `maxMs`.
   * Null: it could not be read (timeout, bad answer, no shim), so the own-card exception does not apply and the ship rule stands as before.
   * Absent (tests, an unplugged seam, a payload with no session id): same as null.
   */
  heldLanes?: (maxMs: number) => string[] | null;
  /**
   * The push scan seams (card prflow-push-blocks). BOTH present: a CCv3 push of a `re/` branch, or of any branch whose diff touches an
   * answer-key path, is scanned for holdout ids (scanHoldout). Absent (the old tests): no scan, no extra git call. realDeps sets both.
   * `holdoutIds(dir)` returns the ids (it throws on any problem, and an empty list is a problem); `answerKeyHits(paths)` the matching paths.
   */
  holdoutIds?: (dir: string) => string[];
  answerKeyHits?: (paths: string[]) => string[];
  /**
   * The registry for app folders (shared/tap-scope.ts). Absent: no folder outside CCv3 is covered and no extra git runs (the old tests).
   * `registry` is read lazily, at most once per call, and never for a CCv3 checkout. `realpath` is passed to coverageOf (default: fs).
   * `readFile` reads the .git file of a linked worktree for the path test (underLiveRoot; default: fs). It throws as fs does.
   */
  tapScope?: { registry: () => Registry; realpath?: (p: string) => string; readFile?: (p: string) => string };
  /**
   * Fix round 3 (fixer H, item 4): the git runner of the app-folder path (coverage, the app push, create and merge judgments). realDeps
   * gives it the 7 s total deadline; `git` (the CCv3 path, isCcv3Checkout included) keeps the base runner with no total deadline.
   * Absent: the app path uses `git`.
   */
  appGit?: (cwd: string, args: string[]) => { status: number; stdout: string };
  /**
   * PR B (card coord-guard-shell-parser, note 63): the parse of the RAW command text, made once in main by withParsed. parseCalls is async and
   * decide and handle are sync, so the parse comes in here. `byDialect` has one entry for Bash or PowerShell, both for Desktop Commander (the
   * shell is not known). Absent (tests, a text with no trigger word, a parse that threw): the hand reader decides alone.
   */
  parsed?: { text: string; byDialect: { bash?: ParseResult; pwsh?: ParseResult }; innerBad?: boolean };
  /**
   * PR C1 (B2): the raw text when the parse ended late or threw, so no `parsed` exists. The raw-text script-runner deny reads it (scriptRunnerLateDenies);
   * everything else is decided by the hand reader, as on main.
   */
  parseLate?: string;
  /**
   * PR C2a, a TEST-ONLY seam: the hand views of shapesOf are skipped, so a test sees what the parser path alone decides (the state C2b makes real).
   * Only a test sets it. main() builds Deps without it, and nothing reads it from the environment, the payload, the settings or the decisions config.
   * Row CS-1 pipes a payload into the built hook with every env var that names it set, and the hook still runs the hand reader. C2b removes the field.
   */
  astOnly?: boolean;
  /** The parser seams of withParsed (a provider for the bash parse or the pwsh walker). Absent: the real parsers. */
  parseOpts?: ParseOpts;
  /** The time budget of the whole parse in withParsed, in ms (CodeRabbit CLI run 1 finding 2). Absent: 7000. Past it there is no `parsed` and the hand reader decides. */
  parseBudgetMs?: number;
  /** Card coord-gate-deadline PR 2: the ms left of the whole gate (GATE_TOTAL_MS from the hook start). withParsed gives each walker read walkerTimeoutFor(this). Absent (tests): the walker keeps its own default. */
  gateLeft?: () => number;
  /** The standing yes (shared/standing-open.ts): the row files of the seat GO store. Absent (the old tests) or a throw: the tap stays. */
  goRows?: (head?: string) => GoRowFile[];
  /** The clock of the stamp age. Absent: Date.now. */
  now?: () => number;
}
/**
 * Which flag decides a deny: `push` is decisions.enforcePush, `other` is decisions.enforce, `app-push` is a push in a covered folder
 * (denies unless decisions.enforceAppPush is false, and then only its tap path warns: Dave 11-13, hard denies always deny).
 */
export type Scope = 'push' | 'other' | 'app-push';
/**
 * `notice` (decide() only): a MISSING registry file named by LANE_REGISTRY_PATH (S5; seat review 1, item 4: a corrupt file is the
 * registry-corrupt deny, not a notice). It rides on an allow, a warn and a deny alike (item 7).
 * `tapPath` (app-push only, Dave 11-13 "Hard denies always deny"): the deny is the tap path of an app push (shipTap), the only app-push
 * deny that a literal false of decisions.enforceAppPush turns into a warning. decide() drops it from the deny it returns.
 * `homeFlags` (fix round 6, item 1): the deny is for a covered folder, so decisions.enforce is read from the home copy only.
 */
export type Deny = { action: 'deny'; reason: string; pattern: string; scope: Scope; notice?: string; tapPath?: true; homeFlags?: true; hard?: true };
export type Decision = { action: 'allow'; warn?: string; scope?: Scope; notice?: string; audit?: string } | Deny;
interface HookInput { tool_name?: string; tool?: string; tool_input?: Record<string, unknown>; cwd?: string; agent_id?: string; session_id?: string }

/** The label of a decision that lets the action run. Any other label (Keep open, Stop here, Show ..., a re-run) does not. */
// One matcher for both hooks (card tap-spend-after-create, E4): shared/open-pr-label.ts. It is anchored; the old prefix test also took "Open draft PR now".
export { isOpenPrLabel };
export const isLandLabel = (label: string): boolean => /^Land (?:now|when READY)\b/.test(label);
/** The label of the land row that a review pick writes (scripts/github/lib/decisions.mjs LAND_PICK_LABEL). A raw merge does not accept it. */
const LAND_PICK_LABEL = 'Land when READY (from the review pick)';
export const isShipLabel = (label: string): boolean => /^Commit and push\b/.test(label);
/** The tap of ship-ask when nothing is staged. Anchored: "Push only now" is not this label. */
export const isPushOnlyLabel = (label: string): boolean => /^Push only(?: \(Recommended\))?$/.test(label);
/** The merge tap of an app folder (app-ask.mjs). Accepted only in a covered folder: the CCv3 land gate reads isLandLabel. */
export const isMergeNowLabel = (label: string): boolean => /^Merge now \(no READY check\)(?: \(Recommended\))?$/.test(label);

// ---------- the question to ask, per deny ----------

const deny = (pattern: string, why: string, scope: Scope = 'other'): Deny => ({ action: 'deny', pattern, scope, reason: `BLOCKED (decision-gate): ${why}` });
/** The CCv3 text of base main 7a0e2f34, byte for byte for every branch (seat condition G4, fixer G). F2 is for the app texts only. */
const openPrWhy = (branch: string, head: string): string =>
  `no "open-pr" decision from Dave for ${branch} at ${head.slice(0, 7)}. Ask him first: run node scripts/github/ship-ask.mjs open-pr --branch ${branch} --json, pass its JSON to AskUserQuestion word for word, then open the PR only if he taps "Open draft PR".`;
/** Added to the open-pr text of a gh api draft only (the G4 text of gh pr create stays). It names a check and never quotes a stamp, a row or a body. */
const standingWhy = (check: string): string =>
  ` standing yes: ${check} did not pass. The no-tap form, run alone from the card's own worktree: gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -F draft=true -F head=<branch> -F base=main -F body=@<file> -f title=<title> (one quoted --jq field list is allowed, as --jq '.number,.html_url').`;
/** `repo`: the app repo the land named, from landRepoOf (the same value the key is read with); absent for CCv3. */
const landWhy = (pr: string, repo?: string): string =>
  `no "land" decision from Dave for PR #${pr}${repo ? ` of ${repo}` : ''}. Ask him first: run node scripts/github/ship-ask.mjs land --pr ${pr}${repo ? ` --repo ${repo}` : ''} --json, pass its JSON to AskUserQuestion word for word. Only "Land now" or "Land when READY" lets a land run. If the PR already merged, run land-pr.ps1 -Pr ${pr}${repo ? ` -Repo ${repo} -RepoPath <clone of ${repo}>` : ''} -CleanupOnly.`;
const pushWhy = (branch: string): string =>
  `no "ship" decision from Dave for the tree you push to ${branch}. Ask him first: run node scripts/github/ship-ask.mjs commit-and-push --branch ${branch} --json, pass its JSON to AskUserQuestion word for word, then push only after he taps "Commit and push" (files staged) or "Push only" (nothing staged). The tap is bound to one tree: the staged tree, or HEAD's tree for "Push only". A change after the tap (a merge, a new commit) needs a new tap. Run the ship as a bare commit && push: no redirect, no pipe, no trailing command. Report the result in a separate command.`;
const PUSH_UNSAFE_WHY = 'a force, delete, mirror, all-branch or tag push can rewrite or remove remote refs, so it stays blocked even with Dave\'s tap. Push without that option. If it is really needed, ask Dave to run it himself.';
const PUSH_REFSPEC_WHY = 'a refspec that names a ref outside refs/heads and refs/tags, or holds a wildcard, can send refs that must stay local (refs/eval/*). Push one branch by name: git push fork <branch>.';
const PUSH_REPO_OPT_WHY = 'a --repo option names the push target, so the remote this gate reads is not where the push goes. Name the fork remote and push from the repo.';
const PUSH_ORIGIN_WHY = 'a push to origin is never allowed: origin is upstream (parcadei), not the fork. Push to the fork remote.';
const pushUnresolvedWhy = (what: string): string => `${what}, so its ship decision cannot be found. Name the remote and branch (git push fork <branch>) and run it from the repo.`;
const STORE_WHY = 'only decision-ledger writes the decision store, from Dave\'s tap in AskUserQuestion. Do not write it by hand. To record a decision, ask the question with AskUserQuestion. The same lock holds the seat GO store (.claude/state/seat-facts) and the pre-pr stamp (.claude/cache/pre-pr/stamp.json): the seat-facts.mjs verbs and pre-pr write them, and a read stays allowed. It also holds the tap reservation file (ccv3-mods/cli-skip-reservations.json) and the guard log (.claude/logs/guard-decisions.jsonl): a plain shell command reads the log when it writes nothing, or only clearly other files, and the Read and Grep tools always pass. The lock stops tool writes and plain shell text. It does not stop code that builds the path (a node -e that imports writeRow, a changed CLAUDE_CODE_SESSION_ID, a link to the folder); that is a limit, not a permission.';
// Paid-run guard (PR 655), tripwire only: raw text that holds BOTH words. One word alone is no hit: 30+ tracked files, search commands and commit
// messages name the flag. It closes no route (a script the model writes can build the string); the control is postPaid in cr-paid.mjs.
const PAID_MENTION_RE = /@coderabbitai/i;
const PAID_FLAG_RE = /use[-_\s]*credits/i;
const PAID_WHY = 'a paid CodeRabbit request runs only through node scripts/github/cr-paid.mjs post --pr N, which reads Dave\'s priced yes.';
// CLI cap override rule (card coord-cap-override, PART B), on the RAW shell text. No hand parser (V7.6): a command that names either flag of the
// one-run CLI cap override is denied unless Dave's tap covers EXACTLY the flags it holds. The tap is a ship-ask cap-override question, stored as
// step cli-skip with the key `<repo>@<branch>!cap:<flag set>` (flag set: `usd=N`, `extra` or `usd=N,extra`) and the head. This rule only READS it;
// pre-pr.mjs and cr-fix.mjs claim it once. The label and the key come from scripts/github/lib/cap-override.mjs (a test imports that file: they cannot drift).
const CAP_FLAG_RE = /--cli-(?:cap-usd|extra-run)/i;
const CAP_LIFT_RE = /^Lift the cap for this one run(?: \(Recommended\))?$/;
const CAP_KEY_MARK = '!cap:';
const CAP_WHY = 'the CLI cap override flags (the USD flag and the extra-run flag of pre-pr.mjs and cr-fix.mjs) run only with Dave\'s tap for this branch, this head and exactly these flags. Ask him first: run node scripts/github/ship-ask.mjs cap-override --branch <branch> [--usd N] [--extra-run] --json, pass its JSON to AskUserQuestion word for word, then run the command once with exactly the flags he tapped. The tap is single use. This gate reads git at the session folder (the folder this session runs in, not a folder the command moves to), so run the flag from the checkout of the tapped branch with no cd in the command. Text that only names a flag (a message, an echo, a search) is denied too: say "the USD flag" or "the extra-run flag" instead.';
const SUBAGENT_WHY = 'a subagent cannot open a PR, land, merge or push: Dave\'s tap belongs to the main session. Ask the main session to do it.';
const NO_PR_WHY = 'the PR number cannot be read from this command, so its land decision cannot be found. Name the PR number in the command (land-pr.ps1 -Pr <n>, gh pr merge <n>).';
const goThereWhy = (repo: string): string => `this command names ${repo}, which is not the CCv3 repo, so it cannot be judged with a CCv3 decision: go to that repo folder and run it there.`;

// ---------- the texts of a covered app folder (R9, S6): the folder, the offer command by full path, no CCv3 tool, remote or switch ----------

const fwd = (p: string): string => p.replace(/\\/g, '/');
/** A value from the repo or the command (branch, remote, entry key, folder, head) as prose: one plain line (oneLine, G2), never raw. */
/** A scheme://user:token@ loses its user and token part. Used by prose (before its cut) and by out() on every output text. */
const CREDS_RE = /([a-z][a-z0-9+.-]*:\/\/)[^\s/'"\\]*@/gi;
// PR 566 review (CodeRabbit, decision-gate.ts:472): the credentials go BEFORE the 200-code-point cut, so a cut cannot leave a user or token part.
const prose = (v: string): string => oneLine(v.replace(CREDS_RE, '$1'), 200);
/** The folder of a text, as prose. */
const at = (dir: string): string => prose(fwd(dir));
/** A remote of a text, as prose, with no user:token part (seat 3d). */
const remoteProse = (remote: string): string => prose(noCreds(remote));
/**
 * F2: a value goes into a runnable command only as one plain word: letters, digits and . _ / + -, and @ after the first character (not first
 * a -, never read as an option; PowerShell reads a leading @ as an operator). A remote may also hold : (a URL; : is a plain character in
 * Bash, PowerShell and cmd). A folder may also hold : and blanks, and goes in single quotes (no $, backtick or quote mark in it).
 * Fixer G (principal major): an unsafe value never gets a placeholder or a quoting rule. When app-ask reads the same value by itself in that
 * folder (the remote of @{push}, the current branch, the payload cwd), the command leaves the flag out; else the text holds one plain line:
 * the value cannot be passed safely in a command, tell Dave. U+2018 and U+2019 are unsafe (PowerShell reads them as quote marks).
 */
const SAFE_WORD = /^[A-Za-z0-9._/+][A-Za-z0-9._/@+-]*$/;
const SAFE_REMOTE = /^[A-Za-z0-9._/+][A-Za-z0-9._/@+:-]*$/;
const SAFE_DIR = /^[A-Za-z0-9._/@+:\\ -]+$/;
/** The payload cwd of a call, by its per-call Deps (decide): app-ask run with no --dir takes it. */
const CWDS = new WeakMap<Deps, string>();
/**
 * The arguments of an offer command, each a value from the repo or the command. `sub` is the app-ask sub-command (push, open-pr, merge).
 * `stop`: no command can serve this offer; the text holds this line instead (fixer G, item 7: an SSH alias with no github field).
 */
interface Offer { sub: 'push' | 'open-pr' | 'merge' | 'ready'; pr?: string; remote?: string | null; branch?: string; src?: string; base?: string; stop?: string }
/** The ask of a text: the offer command (with a note when app-ask reads a value itself), or one plain line when no command can serve it. */
type Ask = { ok: boolean; text: string };
const stopLine = (name: string, value: string): string => `the ${name} ${prose(value)} cannot be passed safely in a command; tell Dave.`;

/** The current branch of the folder, or null (git failed). */
function currentIn(deps: Deps, dir: string): string | null {
  const r = deps.git(dir, ['branch', '--show-current']);
  return r.status === 0 ? r.stdout.trim() : null;
}
/** What app-ask reads in `dir` when the flag is left out: the same rules (pushDefaults, ghRemote, the current branch). Null: unknown. */
function appAskReads(deps: Deps, dir: string, offer: Offer, name: string): string | null {
  const git = gitIn(deps, dir);
  try {
    if (name === 'remote') return offer.sub === 'push' ? pushDefaults(git, null).remote : ghRemote(git);
    if (name === 'branch') return offer.sub === 'push' ? pushDefaults(git, offer.remote ?? null).branch : currentIn(deps, dir);
    return currentIn(deps, dir);
  } catch {
    return null;
  }
}
/**
 * One flag of an offer: the word to add (`--flag value`), '' when app-ask reads the value itself, or null when it cannot be passed.
 * A <placeholder> stays (the text names the value to choose). An unsafe --src that is the current branch is HEAD to app-ask and the gate.
 */
function flagWord(deps: Deps, dir: string, offer: Offer, flag: string, value: string, safe: RegExp): string | null {
  if (value === `<${flag}>` || safe.test(value)) return `--${flag} ${value}`;
  // app-ask reads no PR number and no base by itself (F8: the base is in the key), so an unsafe one cannot be left out.
  if (flag === 'pr' || flag === 'base') return null;
  const read = appAskReads(deps, dir, offer, flag === 'src' ? 'current' : flag);
  if (read !== value) return null;
  return flag === 'src' ? '--src HEAD' : '';
}
/**
 * The offer command for an app folder: node <home>/continuous-claude/scripts/github/app-ask.mjs <sub> [--pr N] [--remote R] [--branch B]
 * [--src S] [--dir '<folder>'] --json, with a note when a flag is left out for app-ask to read; or (F2) one plain line.
 */
function askCmd(deps: Deps, offer: Offer, dir: string): Ask {
  if (offer.stop) return { ok: false, text: offer.stop };
  const flags: [string, string | null | undefined, RegExp][] = [
    // Seat 3d: the remote with no user:token part. app-ask keys a URL by its owner/repo (repoSlug) or its stripped text, so the key is the same.
    ['pr', offer.pr, /^\d+$/], ['remote', offer.remote ? noCreds(offer.remote) : offer.remote, SAFE_REMOTE], ['branch', offer.branch, SAFE_WORD], ['src', offer.src, SAFE_WORD], ['base', offer.base, SAFE_WORD],
  ];
  const words: string[] = [offer.sub];
  const read: string[] = [];
  for (const [flag, value, safe] of flags) {
    if (value === undefined || value === null) continue;
    const word = flagWord(deps, dir, offer, flag, value, safe);
    if (word === null) return { ok: false, text: stopLine(flag, value) };
    if (word === '') read.push(flag); else words.push(word);
  }
  const folder = fwd(dir);
  if (SAFE_DIR.test(folder)) words.push(`--dir '${folder}'`);
  else if (fwd(CWDS.get(deps) ?? '') === folder) read.push('folder');
  else return { ok: false, text: stopLine('folder', folder) };
  const note = read.length === 0 ? '' : ` (app-ask reads the ${read.join(' and the ')} itself: run it in that folder, on that branch)`;
  // Seat review 1, item 6: the script path in single quotes, as --dir, so a home with a space still runs; a home SAFE_DIR refuses gets the stop line.
  const script = `${fwd(deps.home)}/continuous-claude/scripts/github/app-ask.mjs`;
  if (!SAFE_DIR.test(script)) return { ok: false, text: stopLine('script path', script) };
  return { ok: true, text: `node '${script}' ${words.join(' ')} --json${note}` };
}
/** The ask part of a text: `ok(command)`, or the plain line when no command can serve the offer. */
const askPart = (deps: Deps, offer: Offer, dir: string, ok: (cmd: string) => string): string => {
  const a = askCmd(deps, offer, dir);
  return a.ok ? ok(a.text) : `Dave's question cannot be built as a command here: ${a.text}`;
};
const ASK_HOW = 'pass its JSON to AskUserQuestion word for word';
/** A key repo with the offer that builds the same key. */
interface AppRepo { key: string; offer: Offer }
const appOpenPrWhy = (deps: Deps, dir: string, repo: AppRepo, branch: string, head: string, base: string | null): string =>
  `no "open-pr" decision from Dave for ${prose(branch)}${base === null ? '' : ` into ${prose(base)}`} at ${prose(head.slice(0, 7))} in ${prose(repo.key)} (folder ${at(dir)}). ${askPart(deps, { ...repo.offer, branch, ...(base === null ? {} : { base }) }, dir, (c) => `Ask him first: run ${c}, ${ASK_HOW}, then open the PR only if he taps "Open draft PR".`)}`;
const appMergeWhy = (deps: Deps, dir: string, repo: AppRepo, pr: string): string =>
  `no "land" decision from Dave for PR #${prose(pr)} of ${prose(repo.key)} at the head this command names (folder ${at(dir)}). ${askPart(deps, repo.offer, dir, (c) => `Ask him first: run ${c}, ${ASK_HOW}.`)} Only "Merge now (no READY check)" lets the merge run, with sha= or --match-head-commit equal to the head he tapped.`;
const appMergeNoHeadWhy = (deps: Deps, dir: string, pr: string, offer: Offer): string =>
  `PR #${prose(pr)} (folder ${at(dir)}): a raw merge command names no head, so Dave's tap cannot be tied to the head that would land. Pass the tapped head: gh api .../merge -f sha=<head>, or gh pr merge ${/^\d+$/.test(pr) ? pr : '<n>'} --match-head-commit <head>. ${askPart(deps, offer, dir, (c) => `Ask the merge question first: ${c}.`)}`;
const appNoPrWhy = (dir: string): string => `the PR number cannot be read from this command (folder ${at(dir)}), so its land decision cannot be found. Name the PR number in the command (gh pr merge <n>).`;
/**
 * Why this push needs the tap, by the kind of risk (fixer F). A missing remote HEAD gets one plain line: the default branch is not known
 * here, and set-head records it. The remote goes into that command only as a plain word; else the line names no command (fixer G).
 */
function pushNeed(risk: PushRisk): string {
  if (risk.kind === 'default') return 'A push to main, master or the branch the remote HEAD names needs his tap; a push to another branch does not.';
  if (risk.kind === 'unsure') return 'This push can update a default branch of the repo, so it needs his tap.';
  if (!SAFE_WORD.test(risk.remote)) return `The default branch of remote ${remoteProse(risk.remote)} is not known in this checkout, so this push needs his tap.`;
  return `The default branch of remote ${remoteProse(risk.remote)} is not known in this checkout; git remote set-head ${risk.remote} --auto records it.`;
}
/** F3: the offer names the remote, the destination branch and the source ref of the push, so app-ask keys and binds what the gate reads. */
const appPushWhy = (deps: Deps, dir: string, repo: string, branch: string, offer: Offer, risk: PushRisk): string =>
  `no "ship" decision from Dave for the tree you push to ${prose(branch)}${risk.kind === 'default' ? ', a default branch of' : ' in'} ${prose(repo)} (folder ${at(dir)}). ${pushNeed(risk)} ${askPart(deps, offer, dir, (c) => `Ask him first: run ${c}, ${ASK_HOW}, then push only after he taps "Commit and push" (files staged) or "Push only" (nothing staged).`)} The tap is bound to this repo, this branch and one tree. A change after the tap (a merge, a new commit) needs a new tap. Run the ship as a bare commit && push: no redirect, no pipe, no trailing command. Report the result in a separate command.`;
/** The way out of a tap-path deny that no tap can clear as written (seat rulings a and b, 11-13). */
const PUSH_WAY_OUT = 'run git push as its own command: git push <remote> <branch>';
/**
 * Seat ruling a (11-13): a push with another command, a pipe or a redirect beside it (no commit before it) is not alone, so "Push only"
 * does not count for it. The deny stays; the text names the way out first, then the question for the push alone. It names no risk
 * line: the risk read here counts the other command, and the push alone may need no tap.
 */
const appNotAloneWhy = (deps: Deps, dir: string, offer: Offer): string =>
  `this push shares its command with another command, a pipe or a redirect (folder ${at(dir)}), so Dave's "Push only" tap does not count for it. To clear it, ${PUSH_WAY_OUT}. ${askPart(deps, offer, dir, (c) => `If the gate still asks for his tap then, ask him first: run ${c}, ${ASK_HOW}.`)}`;
const appPushUrlsWhy = (dir: string, remote: string, keys: string[]): string =>
  `remote ${remoteProse(remote)} of ${at(dir)} pushes to more than one repo (${prose(keys.join(', '))}), and one tap covers one push URL, so this push stays blocked even with Dave's tap. Push to one URL (git push <url> <branch>), or ask Dave to run it himself.`;
/** F6: the -R value is printed only as a plain owner/repo word; a local: key cannot be passed to gh. */
const ghRepoArg = (key: string): string => (SAFE_WORD.test(key) && !key.startsWith('local:') ? key : '<owner/repo>');
const appFetchPushWhy = (deps: Deps, dir: string, remote: string, key: string, pushKeys: string[], offer: Offer): string =>
  `remote ${remoteProse(remote)} of ${at(dir)} fetches from ${prose(key)} but pushes to ${prose(pushKeys.join(', '))}, so gh may act on another repo than the tap names. Name the repo gh acts on: add -R ${ghRepoArg(key)} to the command. ${askPart(deps, offer, dir, (c) => `The question for it: ${c}.`)}`;
const appNoTargetWhy = (deps: Deps, dir: string, remotes: string[], offer: Offer): string =>
  `${at(dir)} has more than one remote (${prose(remotes.join(', '))}) and its branch has no push target (@{push}), so the repo gh acts on is not known. Name the repo: add -R <owner/repo> (the repo of one remote). ${askPart(deps, offer, dir, (c) => `Then ask the question for that remote: ${c}.`)} Or set the push target first: git branch --set-upstream-to=<remote>/<branch>.`;
const appNameRemoteWhy = (deps: Deps, dir: string): string =>
  `this push names no remote and its branch has no push target (@{push}) in ${at(dir)}, so the repo of its ship decision cannot be known: name the remote and the branch (git push <remote> <branch>). ${askPart(deps, { sub: 'push', remote: '<remote>' }, dir, (c) => `Ask the ship question for that remote: ${c}.`)}`;
const appRepoOptWhy = (dir: string): string =>
  `--repo names the target of this push in ${at(dir)}, so the repo of its ship decision cannot be known, and it stays blocked even with Dave's tap: name the repo as the remote argument (git push <remote> <branch>).`;
const appPushUnresolvedWhy = (dir: string, what: string): string => `${prose(what)} (folder ${at(dir)}), so its ship decision cannot be found. Name the remote and the branch (git push <remote> <branch>) and run it from the repo folder.`;
/** The index tree read of a chained commit (shipTap): the one tree text that names no source word. */
const INDEX_TREE = 'the index (git write-tree)';
/**
 * Fix round 4 (fixer K, critic minor 6): a source word that is no plain ref (an expansion, a revision suffix, a splat) gives the same deny
 * again on a retry, so the text names the plain form. A plain branch or HEAD, and the index, keep the retry line.
 */
const appTreeWhy = (dir: string, what: string): string => {
  const plain = what === INDEX_TREE || what === 'HEAD' || strictBranch(what);
  return `cannot read the tree of ${prose(what)} in ${at(dir)}, so its ship decision cannot be found. ${plain ? 'Run the command again from the repo folder.' : 'To clear it, name the branch as plain text: git push <remote> <branch>.'}`;
};
const appUnsafeWhy = (dir: string): string => `a force, delete, mirror, all-branch or tag push can rewrite or remove remote refs (folder ${at(dir)}), so it stays blocked even with Dave's tap. Push without that option. If it is really needed, ask Dave to run it himself.`;
/** Fix round 4 (fixer K, critic minor 6): push-unsafe from config has no option to drop, so the text names the key. */
const appUnsafeConfigWhy = (dir: string, remote: string, key: string): string =>
  `remote ${remoteProse(remote)} is set as a mirror or has a + push refspec (${prose(key)}) in ${at(dir)}, so this push can rewrite or remove remote refs and stays blocked even with Dave's tap; ask Dave to run it himself or to change that config.`;
/** Fix round 4 (fixer K, critic major 1): the hard deny of push config that makes the push write more than the branch it names. */
const WIDER_WHY = 'git config makes this push write more than the branch it names; name both sides: git push <remote> <src>:<dst> --no-recurse-submodules, or ask Dave';
const appWiderConfigWhy = (dir: string, key: string): string =>
  `${WIDER_WHY}. The key: ${prose(key)} (folder ${at(dir)}).${key === 'push.followtags' ? ' With push.followTags set, add --no-follow-tags too.' : ''} A tap cannot cover it: the tap names one branch.`;
const appWiderOptWhy = (dir: string, opt: string): string =>
  `${prose(opt)} makes this push write more than the branch it names (tags, other branches or submodule repos) in ${at(dir)}, so it stays blocked even with Dave's tap: a tap names one branch. ${opt.startsWith('-c ') ? 'Run git push with no -c push setting' : 'Push without that option'}, or ask Dave.`;
/**
 * Fix round 5 (ruling A; it replaces the fix round 4 hidden-push text): a push word that no shape reads (a global option or an option
 * the gate does not know, more than one -C, sh -c, eval, a control word, a substitution, a git alias).
 */
/**
 * Fix round 6 (verb rule): a force spelling in a segment that holds a push call or a payload with git and push, off the strict reading.
 * A force-like word of another command in the same segment, or inside a payload, counts too, so the text names the way out.
 */
const appRawUnsafeWhy = (dir: string): string =>
  `this command holds a git push that is not one plain git push call, and a force or delete spelling is in its text (--force, --mirror, --delete, -f or -d in a short option bundle, a word that starts with +, a :branch delete, --all, --tags, --prune or --branches; folder ${at(dir)}), so it stays blocked even with Dave's tap. Run the push as its own command with no such word in it: git push <remote> <branch>. If a force push is really needed, ask Dave to run it himself.`;
const appUnreadWhy = (dir: string): string =>
  `this command holds a git push that this gate cannot read as one plain git push call (folder ${at(dir)}): a global option or an option it does not know, more than one -C, a shell -c, eval, a control word, a substitution or a git alias. To clear it, ${PUSH_WAY_OUT}, with no global option before push (git -C <folder> push is fine).`;
/** Item 1a: a gh create or merge behind a quote with no pair. */
const unpairedWhy = (dir: string): string =>
  `a quote mark in this command has no pair (a message the gate cannot read as one string), so where its PR create or merge runs and the repo it names cannot be read (folder ${at(dir)}). Put the message in a file (git commit -F <file>, --body-file <file>) and run the gh call as its own command.`;
/** Fix round 4 (fixer K, critic major 3): git reads the rest of a short bundle after o as the push option value. */
const appBundleWhy = (dir: string): string =>
  `a short option bundle with o (as in -oh or -uo) gives the rest of the word, or the next word, to the push option (folder ${at(dir)}), so the other flags of this push cannot be read: write -o <value> as its own word (git push -o <value> <remote> <branch>).`;
const appSubagentWhy = (dir: string): string => `a subagent cannot push in ${at(dir)}: Dave's tap belongs to the main session. Ask the main session to do it.`;
const appManyHeadsWhy = (dir: string, heads: string[]): string =>
  `this create names more than one head (${prose(heads.join(', '))}) in ${at(dir)}; gh opens the PR from the last one, so the head its open-pr decision is for cannot be known. Name one head (gh pr create --head <branch>, or one -f head=<branch>).`;
const appHeadOwnerWhy = (dir: string, owner: string): string =>
  `this create names its head with the owner ${prose(owner)}: (in ${at(dir)}), so the PR would open from that owner's fork, and a tap from Dave covers only a branch of this checkout. Name the head with no owner: prefix (gh pr create --head <branch>), or ask Dave to open it.`;
const appHeadWhy = (dir: string): string => `the head branch of this create cannot be named in ${at(dir)} (detached HEAD?), so its open-pr decision cannot be found. Name the head (gh pr create --head <branch>) or run the command from the repo folder on a branch.`;
/** Fix round 5 (F8, advisor review): a create that names two bases cannot be tied to one tap. */
const appManyBasesWhy = (dir: string, bases: string[]): string =>
  `this create names more than one base branch (${prose(bases.join(', '))}) in ${at(dir)}, so the base its open-pr decision is for cannot be known. Name one base (gh pr create --base <branch>, or one -f base=<branch>).`;
const appHeadReadWhy = (dir: string, branch: string): string => `cannot read the head of ${prose(branch)} in ${at(dir)}, so its open-pr decision cannot be found. Run the command again from the repo folder.`;
const appRepoUnreadableWhy = (dir: string): string => `the repo this command names is a variable (-R $R, GH_REPO=$X), so it cannot be compared with the repo of ${at(dir)}. Name the repo as owner/repo text.`;
const appRepoDiffersWhy = (deps: Deps, dir: string, named: string, key: string | null, offer: Offer): string =>
  `this command names ${prose(named)}, but no remote of ${at(dir)} fetches from it (the repo of the folder is ${key === null ? 'not known: several remotes and no push target' : prose(key)}). Run it from the folder of the repo it names, or name the repo of one of its remotes. ${askPart(deps, offer, dir, (c) => `The question for this folder: ${c}.`)}`;
const appRepoUnnamedWhy = (deps: Deps, dir: string, offer: Offer, key: string | null): string =>
  `${at(dir)} has more than one remote, so gh may act on another repo than the tap names. Name the repo: -R ${key === null ? '<owner/repo>' : ghRepoArg(key)} for the branch's push target (@{push}), or the repo of another remote. ${askPart(deps, offer, dir, (c) => `The question for this folder: ${c}.`)}`;
const appPositionWhy = (deps: Deps, dir: string, offer: Offer): string =>
  `popd, Pop-Location, cd - or a bare cd moves the folder to a place this text does not name, and ${at(dir)} is judged for Dave's tap, so the folder this command runs in cannot be known. Run the command with one absolute cd (cd <full path> && ...) and no popd. ${askPart(deps, offer, dir, (c) => `The question for that folder: ${c}.`)}`;
/**
 * Fixer G, item 7: an SSH host alias remote of an entry with no github field gives a local: key, and gh cannot take it, so app-ask refuses
 * open-pr and merge. The way out is Dave's: a github field in the registry entry. The line names no switch and no CCv3 tool.
 */
const needsFieldLine = (entryKey: string, remote: string): string =>
  `the registry entry ${prose(entryKey)} needs a github field naming owner/repo (remote ${remoteProse(remote)} is an SSH host alias, so gh has no repo to act on); tell Dave.`;
const inAppFolder = (dir: string): string => ` The command starts in ${at(dir)}, a folder judged for Dave's tap.`;
/**
 * S5, item 6: the visible line names the file only. What it means for coverage goes to the guard-log row (CORRUPT_EFFECT). Seat review 1,
 * item 4: the line is now for a MISSING file named by LANE_REGISTRY_PATH (a corrupt file denies, registryCorruptWhy); the log row says registry-missing.
 */
const corruptLine = (file: string): string => `WARNING (decision-gate): the project registry ${prose(fwd(file))} cannot be read. Tell Dave.`;
const CORRUPT_EFFECT = "folders outside CCv3 were not checked for Dave's tap (nothing is covered while the file is missing)";
/** Seat review 1, item 4: the deny of a push, create or merge outside CCv3 while the registry exists but does not parse. */
const registryCorruptWhy = (file: string, dir: string): string =>
  `the project registry ${prose(fwd(file))} exists but cannot be parsed (read twice), so this folder (${at(dir)}) cannot be checked for Dave's tap, and a push, PR create or merge outside CCv3 stays blocked. Fix the file (valid JSON with a projects list), or ask Dave.`;

// ---------- the store, as text and as a path ----------

const norm = (p: string): string => p.replace(/\\/g, '/').toLowerCase();
const STORE_PATH_RE = /ccv3-mods\/decisions\.json(?:\.|$)/;
// The seat GO store lets a draft open with no tap, so it is locked too. By path only: a run of seat-facts.mjs names no path and stays allowed.
const GO_STORE_PATH_RE = /\.claude\/state\/seat-facts(?:\/|$)/;
const GO_STORE_TEXT_RE = /\.claude\/+state\/+seat-facts(?![\w.-])/;
// The pre-pr stamp is the second fact of the standing yes (counsel T5): it takes no tool write either. pre-pr itself writes it from its own process.
const STAMP_PATH_RE = /\.claude\/cache\/pre-pr\/stamp\.json(?:\.|$)/;
const STAMP_TEXT_RE = /\.claude\/+cache\/+pre-pr\/+stamp\.json(?![\w-])/;

// For shell TEXT the path is not at the end: arguments, quotes or a ; follow it. Any prefix ($HOME, ~, %USERPROFILE%, a drive) ends the same way.
// A name that goes on (decisions.jsonx, decisions.json-old) is another file. A dot is not a word char here: decisions.json.lock is the lock.
const STORE_TEXT_RE = /ccv3-mods\/+decisions\.json(?![\w-])/;

// The tap reservations (with their notes) and the guard log, whose deny rows void a reservation: a tool write to either could make one tap serve twice.
const RESERVE_PATH_RE = /ccv3-mods\/cli-skip-reservations\.json(?:\.|$)/;
const RESERVE_TEXT_RE = /ccv3-mods\/+cli-skip-reservations\.json(?![\w-])/;
const GUARD_LOG_PATH_RE = /\.claude\/logs\/guard-decisions\.jsonl(?:\.|$)/;
const GUARD_LOG_TEXT_RE = /\.claude\/+logs\/+guard-decisions\.jsonl(?![\w-])/;

/** A Windows path spelling that reaches the same file: drop a ::$DATA or :stream suffix, then trailing dots and spaces (not a lone . or ..). */
function dropAliasSuffix(p: string): string {
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1;
  const leaf = p.slice(cut).replace(/:.*$/s, '').replace(/([^. ])[. ]+$/, '$1');
  return p.slice(0, cut) + leaf;
}

/**
 * True when a file path is the decision store, its lock or a tmp file of it (the default path, or the CCV3_DECISIONS_FILE path).
 * Known best-effort gap: an 8.3 short name (DECISI~1.JSN) reaches the same file and is not seen.
 */
function isStorePath(p: string, deps: Deps, cwd: string): boolean {
  const full = norm(resolve(cwd, dropAliasSuffix(p))); // always resolve: it collapses a .. in an absolute path too
  const store = norm(decisionsPath(deps.env));
  // CCV3_DECISIONS_FILE and CCV3_GUARD_DECISIONS_LOG move the reservation file and the guard log: the moved paths are protected too.
  const moved = [reservePath(deps.env), guardLogPath(deps.env)].map((m) => norm(resolve(m)));
  return STORE_PATH_RE.test(full) || GO_STORE_PATH_RE.test(full) || STAMP_PATH_RE.test(full) || RESERVE_PATH_RE.test(full) || GUARD_LOG_PATH_RE.test(full)
    || moved.some((m) => full === m || full.startsWith(`${m}.`)) || full === store || full.startsWith(`${store}.`);
}

// Only flags that take no value may sit before the store: -Destination, -t and --target-directory name the store as the DESTINATION, so they never match.
// cp, copy or Copy-Item, optional flags, then the store as the FIRST path, then a destination. Quoted paths with spaces do not match: they stay denied.
const escRe = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The read-copy shape for the default store path and for the CCV3_DECISIONS_FILE path of this run. */
function readCopyRe(deps: Deps): RegExp {
  const store = escRe(norm(decisionsPath(deps.env)));
  return new RegExp(`\\b(?:cp|copy|copy-item)\\s+(?:-(?:[frpavinu]{1,4}|-?(?:force|recurse|recursive|verbose|confirm|whatif))\\s+)*["']?(?:(?:[^\\s"';|&]*\\/)?ccv3-mods\\/+decisions\\.json|${store})["']?(?=\\s+[^\\s;|&])`, 'gi');
}
// Card prepr-stamp-disjoint-merge: lib/stamp-keep.mjs and decisionCarry move a tap from one head to the next. They are store code too: a node -e import is denied.
// The script run (`node scripts/github/stamp-keep.mjs --carry`) names neither, so it passes; it takes the folder only and runs the predicate itself.
const STORE_CODE_RE = /[\\/]lib[\\/](?:decisions|stamp-keep)\.mjs/i;
const STORE_FN_RE = /\b(?:decisionRecord|offerWrite|decisionUse|missBump|decisionCarry|decisionDropCarried|writeCarriedStamp|carryPrepare|carryFromCwd)\b/;
// A > is a write unless it follows a digit other than 1 (2>/dev/null drops errors) or is an fd duplication (>&2, 1>&2, 2>&1).
// A 1> is a plain redirect of stdout (counsel T5). &> and >& with a file name write a file (CLI run 1 of b4067202: the old lookbehind skipped every > after an &).
const WRITE_SIGNAL_RE = /(?<![02-9])>(?!&[0-9-])|\b(?:Set-Content|Add-Content|Out-File|Clear-Content|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|tee|sed|mv|cp|rm|del|truncate|dd|ln)\b|\b(?:writeFile|appendFile|writeFileSync|rename)/i;
// Counsel T2 (prepr-stamp-disjoint-merge): other runtimes run inline code too (bun -e, tsx -e, ts-node -e, deno eval), a quoted flag is the same flag (node "-e"), and `node -` reads the code from stdin.
const CODE_SIGNAL_RE = /\b(?:node(?:\.exe)?|bun|tsx|ts-node)\b[^|;&\n]*?(?:\s["']?-e\b|\s["']?--eval\b|\s["']?-p\b|\s["']?--print\b|--input-type)|\bdeno(?:\.exe)?\s+(?:eval\b|run\s+-(?:\s|$))|\bnode(?:\.exe)?\s+-(?:\s|$)|\bimport\s*\(|\brequire\s*\(/i;

// Card decision-gate-store-rule-quoted-text (CodeRabbit CLI run 2 on PR 1010): a store path that is only NAMED is not a write.
// The GO store and the stamp are judged by their writes: a write verb, or a redirect whose target is not a plain absolute path elsewhere.
const WRITE_VERB_RE = /\b(?:Set-Content|Add-Content|Out-File|Clear-Content|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|tee|sed|mv|cp|rm|del|truncate|dd|ln)\b|\b(?:writeFile|appendFile|writeFileSync|rename)/i;
// The message of a git commit is text, not a command, unless it can run something: a $ or a backtick keeps it (and the deny).
// CLI run 1 on this card: only the quoted -m or --message argument is masked, and only where no quote is open before the `git`. `echo "git commit -m " > stamp ""` is an echo:
// the quote before its fake git is open, so its fake message cannot eat the live redirect. Every other segment (after && ; | or a new line) is read as it is.
// CLI run 2: the `git` must START its command (the text start, or after ; & | a new line or an open parenthesis). `eval git commit -m "x > stamp"` and `command git commit ...` are wrappers:
// the shell re-reads their text, so the message is a live command and stays in the scan (fail closed).
const COMMIT_MESSAGE_RE = /(?<=(?:^|[;&|\n(])[ \t]*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s;&|"'`$]*[ \t]+)*)(\bgit\b[^|;&\n]*?\bcommit\b[^|;&\n]*?\s(?:-[a-zA-Z]*m|--message)(?:\s+|=))("[^"$`]*"|'[^']*')/g;
// The whole redirect target is one token (quotes and all), so a quoted prefix such as "/repo"/.claude/... is seen in full.
const STORE_REDIRECT_RE = /(?<![02-9])>(?!&[0-9-])>?\s*([^\s;&|<>()]*)/g;

/** The text before `at` holds no open quote: an even number of double quotes and of single quotes. An odd count fails closed (the message is not masked). */
const quotesClosed = (text: string, at: number): boolean => {
  const before = text.slice(0, at);
  return (before.split('"').length - 1) % 2 === 0 && (before.split("'").length - 1) % 2 === 0;
};

/** Cut the -m message of every real `git commit` command out of the text. A `git commit -m` inside a quote (an echo) stays as text. */
function maskCommitMessages(flat: string): string {
  return flat.replace(COMMIT_MESSAGE_RE, (whole: string, head: string, _msg: string, at: number) =>
    quotesClosed(flat, at) ? `${head}""` : whole);
}

/** A redirect target that is one plain literal absolute path outside both stores. Relative, empty, variable, .. or any quoted target is not provable, so it fails closed. */
function plainTargetElsewhere(target: string): boolean {
  if (target === '' || /[$`%*?[\]{}"']|\.\./.test(target)) return false;
  if (!/^(?:\/|~\/|[A-Za-z]:\/)/.test(target)) return false;
  const t = norm(target);
  return !(GO_STORE_TEXT_RE.test(t) || STAMP_TEXT_RE.test(t) || STORE_TEXT_RE.test(t) || RESERVE_TEXT_RE.test(t) || GUARD_LOG_TEXT_RE.test(t));
}

/** True when shell text that names the GO store, the stamp or a reservation file also writes, or writes in a way the gate cannot place. The guard log has its own rule (guardLogWrite). */
function storeFactWrite(flat: string, raw: string, logWritten: boolean): boolean {
  const scan = maskCommitMessages(flat);
  const lower = norm(scan);
  const names = (res: RegExp[]): boolean => [lower, squashQuotes(lower)].some((t) => res.some((re) => re.test(t)));
  if (!names([GO_STORE_TEXT_RE, STAMP_TEXT_RE, RESERVE_TEXT_RE])) return names([GUARD_LOG_TEXT_RE]) && logWritten;
  return writeSeen(scan, raw);
}

/** A write verb anywhere, or a redirect whose target is not one plain absolute path elsewhere. */
function writeSeen(scan: string, raw: string): boolean {
  if (WRITE_VERB_RE.test(scan)) return true;
  // CLI run 2: a backslash before a space (an escaped space) is one target word for the shell, but the flat text has turned the backslash into / and cut the target at the space.
  // The raw text decides: any escaped space beside a redirect and a store path is a target the gate cannot place, so it is denied.
  const escapedSpace = /\\[ \t]/.test(maskCommitMessages(raw));
  for (const m of scan.matchAll(STORE_REDIRECT_RE)) {
    if (escapedSpace || !plainTargetElsewhere(m[1] ?? '')) return true;
  }
  return false;
}

// The guard log is read often: under the rule of the stores, 25 of 72 real commands that only read it were denied. A plain Bash or PowerShell
// command that names it is judged by its write targets: it passes when it writes nothing, or only files that are clearly others.
// A shape that can hide a target keeps the rule of the stores: inline code, a nested shell, a nested substitution, an escaped quote or space, a quote in a comment.
const INTERPRETER = String.raw`(?<![\w.-])(?:bash|sh|zsh|dash|ksh|ash|fish|csh|tcsh|su|pwsh|powershell|cmd|python[0-9.]*|py|perl|ruby|node|bun|deno|tsx|ts-node)(?:\.exe)?(?![\w.-])`;
const HIDDEN_TARGET_RE = new RegExp([
  String.raw`${INTERPRETER}[^|;&\n]*?\s["']?(?:-[a-z]*c|-e|-p|--eval|--print|-command|-encodedcommand|-enc|\/c|-)(?=\s|["'<]|$)`,
  // code that reaches a shell by a pipe, a heredoc or a here-string
  String.raw`\|[^|;&\n]*?${INTERPRETER}`,
  String.raw`\|[ \t]*&?[ \t]*\$`,
  String.raw`${INTERPRETER}[^|;&\n]*<<`,
  String.raw`(?<![\w.-])(?:eval|xargs|source|trap|watch|iex|Invoke-Expression|Invoke-Command|Start-Process|awk|gawk)(?![\w.-])`,
  String.raw`\/dev\/stdin|::Create\(|\[(?:System\.)?IO\.|<\(|>\(|(?:^|\s)#[^\n]*["']`,
].join('|'), 'im');
// A substitution runs its body: the body is judged as a command of its own, and an unknown word ($SUB) stands in its place.
const SUBSTITUTION_RE = /\$\(([^()]*)\)/g;
// A write verb as its own word: MM-dd and Get-Content hold none.
const WRITE_VERBS = 'Set-Content|Add-Content|Out-File|Tee-Object|Clear-Content|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|tee|mv|cp|rm|del|truncate|dd|ln|rename';
const LOG_VERB_RE = new RegExp(String.raw`(?<![\w.-])(?:${WRITE_VERBS})(?:\.exe)?(?![\w.-])`, 'i');
// The same verb as a whole word once its quotes are gone: nice "cp", ( 'cp' ...), env "rm".
const VERB_WORD_RE = new RegExp(String.raw`^[({!&]*(?:[^\s"']*[\\/])?(?:${WRITE_VERBS})(?:\.exe)?[)}]*$`, 'i');
// These take their source from the pipe: after a | the gate cannot tell which file they change.
const PIPED_SOURCE_RE = /(?<![\w.-])(?:Move-Item|Copy-Item|Rename-Item|Remove-Item|mv|cp|rm|del)(?:\.exe)?(?![\w.-])/i;
// A folder above the log: a copy or move of a folder into it can replace the log.
const COPY_VERB_RE = /(?<![\w.-])(?:Move-Item|Copy-Item|Rename-Item|mv|cp)(?:\.exe)?(?![\w.-])/i;
const LOG_ANCESTOR_RE = /(?:\.claude|(?:^|[\s"'])(?:~|(?:[A-Za-z]:|\/[a-z])?\/Users\/[^/\s"']+|\/home\/[^/\s"']+))\/*["']?(?=\s|$)/i;
// perl and ruby change files in place with -i.
const IN_PLACE_RE = /(?<![\w.-])(?:perl|ruby)(?:\.exe)?(?![\w.-])[^|;&\n]*?\s-[A-Za-z0-9]*i/;
// One shell word, quoted and bare parts together (c''p is one word).
const SHELL_WORD_RE = /(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\s"'])+/g;
const SED_WORD_RE = /^[({!&]*(?:[^\s"']*[\\/])?g?sed(?:\.exe)?$/i;
const SED_READ_FLAG_RE = /^(?:-[nErsuz]+|--(?:quiet|silent|posix|regexp-extended|separate|unbuffered|null-data))$/;
const SED_ADDRESS = String.raw`(?:\d+|\$|\/(?:\\[\s\S]|[^/\\\n])*\/I?)`;
// A sed script that only prints, deletes, quits or substitutes: no w, W or e as a command or as a flag of s. A script of any other form counts as a write.
// Spaces belong to the address part or to the separator, never to both: two owners would backtrack without end on a long script.
const SED_READ_SCRIPT_RE = new RegExp(String.raw`^[ \t;\n]*(?:(?:${SED_ADDRESS}(?:,(?:${SED_ADDRESS}|[+~]\d+))?[ \t]*)?(?:![ \t]*)?(?:[pPdDqQnNlhHgGx=]|s([^\\\sA-Za-z0-9])(?:\\[\s\S]|(?!\1)[^\\\n])*\1(?:\\[\s\S]|(?!\1)[^\\\n])*\1[gpiIM0-9]*)(?:[ \t]*$|[ \t]*[;\n][ \t;\n]*))+$`);
// A variable, a glob, a short name, or a path that ends in .. (a folder): the gate cannot tell which file it is.
const UNCLEAR_TARGET_RE = /[$`*?[\]{}]|%[A-Za-z_]\w*%|~\d|(?:^|[\s/'"])\.\.\/*["']?(?=\s|$)/;
const LOG_OR_FOLDER_RE = /guard-decisions|\.claude\/+logs\/*(?=\s|$)/i;
const REDIRECT_AT_RE = />>?\|?(?!&[0-9-])&?[ \t]*/g;
// One shell word: quoted and bare parts with no space between them ("gu"ard is one name).
const TARGET_WORD_RE = /^(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|[^\s;&|<>()"'])*/;
const NO_FILE_RE = /^["']?(?:\/dev\/null|\$null|nul)["']?$/i;
const DROPPED_STREAM_RE = /\d?>>?[ \t]*(?:\/dev\/null|\$null|nul)(?![\w.])/gi;

/** A command segment or a redirect target that is written out in full and names neither the guard log nor its folder. */
const clearlyOther = (text: string): boolean => [text.replace(/\\/g, '/'), text.replace(/\\/g, '')].every((t) => {
  const s = squashQuotes(t);
  return !UNCLEAR_TARGET_RE.test(s) && !LOG_OR_FOLDER_RE.test(s);
});

/** A sed on a line that names the guard log: each script only prints or substitutes, and with -i the files are clearly other ones. */
function sedMayWrite(seg: string, masked: string): boolean {
  const redirect = masked.search(/\d?>/);
  const words = (redirect < 0 ? seg : seg.slice(0, redirect)).match(SHELL_WORD_RE) ?? [];
  const at = words.findIndex((w) => SED_WORD_RE.test(squashQuotes(w)));
  if (at < 0) return false;
  const scripts: string[] = [];
  const files: string[] = [];
  let inPlace = false;
  for (let i = at + 1; i < words.length; i++) {
    const word = squashQuotes(words[i]);
    if (/^(?:-[nErsuz]*e|--expression)$/.test(word)) scripts.push(squashQuotes(words[++i] ?? ''));
    else if (word.startsWith('--expression=')) scripts.push(word.slice('--expression='.length));
    else if (/^(?:-[nErsuz]*i|--in-place)/.test(word)) inPlace = true;
    else if (SED_READ_FLAG_RE.test(word)) continue;
    else if (word.startsWith('-') && word !== '-') return true; // -f and any flag the gate does not know
    else files.push(words[i]);
  }
  if (scripts.length === 0) scripts.push(squashQuotes(files.shift() ?? ''));
  if (!scripts.every((s) => SED_READ_SCRIPT_RE.test(s))) return true;
  return inPlace && (files.length === 0 || !files.every(clearlyOther));
}

/** True when one command of a plain line changes files and is not clearly about other files. */
function segmentMayWriteLog(seg: string, masked: string, piped: boolean): boolean {
  const words = seg.match(SHELL_WORD_RE) ?? [];
  // The command word may be quoted ("cp", c''p, nice "cp"): a whole word that is a verb without its quotes counts.
  const verbWords = words.map(squashQuotes).filter((w) => VERB_WORD_RE.test(w));
  if (!LOG_VERB_RE.test(masked) && verbWords.length === 0) return IN_PLACE_RE.test(seg) ? !clearlyOther(seg) : sedMayWrite(seg, masked);
  if (piped && (PIPED_SOURCE_RE.test(masked) || verbWords.some((w) => PIPED_SOURCE_RE.test(w)))) return true;
  // A verb with no operand of its own takes its target from somewhere the gate cannot see.
  if (words.slice(words.findIndex((w) => LOG_VERB_RE.test(squashQuotes(w))) + 1).every((w) => w.startsWith('-'))) return true;
  if (COPY_VERB_RE.test(squashQuotes(seg)) && LOG_ANCESTOR_RE.test(seg.replace(/\\/g, '/'))) return true;
  return !clearlyOther(seg.replace(DROPPED_STREAM_RE, ' '));
}

/** The redirects and the commands of one plain line: true when one of them may write the guard log. */
function lineMayWriteLog(line: string, tool: 'Bash' | 'PowerShell'): boolean {
  const masked = maskQuoted(line, tool);
  for (const m of masked.matchAll(REDIRECT_AT_RE)) {
    const target = TARGET_WORD_RE.exec(line.slice(m.index! + m[0].length))?.[0] ?? '';
    if (!NO_FILE_RE.test(target) && (target === '' || !clearlyOther(target))) return true;
  }
  let start = 0;
  let piped = false;
  for (const sep of [...masked.matchAll(/\|\||&&|[;&|\n]/g), null]) {
    const end = sep ? sep.index! : masked.length;
    if (segmentMayWriteLog(line.slice(start, end), masked.slice(start, end), piped)) return true;
    start = end + (sep ? sep[0].length : 0);
    piped = sep?.[0] === '|';
  }
  return false;
}

// A cat heredoc with a quoted delimiter that goes into a .md or .txt file is a note: its words run nothing. The opener line stays, so its redirect is judged.
const CAT_HEREDOC_RE = /^([ \t]*cat(?![\w.-])(?=[^\n]*>[ \t]*["']?[^\s"'<>|;&]+\.(?:md|txt)\b)[^|;&\n]*<<-?[ \t]*'(\w+)'[^|;&\n]*\n)[\s\S]*?^(\t*\2\r?)$/gm;

/** True when a command that names the guard log may write it. */
function guardLogWrite(text: string, tool: string | undefined): boolean {
  const data = blankBodies(text, tool);
  const raw = maskCommitMessages(tool === 'Bash' ? data.replace(CAT_HEREDOC_RE, '$1$3') : data);
  const strict = (): boolean => writeSeen(raw.replace(/\\/g, '/'), raw);
  // A backslash escapes a quote or a space in bash only; a backtick escapes a quote in PowerShell.
  const plainBash = tool === 'Bash' && !raw.includes('`') && !/\\[ \t"']/.test(raw);
  const plain = plainBash || (tool === 'PowerShell' && !/`["']/.test(raw));
  if (!plain || HIDDEN_TARGET_RE.test(raw) || HIDDEN_TARGET_RE.test(squashQuotes(raw))) return strict() || IN_PLACE_RE.test(raw);
  const bodies = [...raw.matchAll(SUBSTITUTION_RE)].map((m) => m[1]);
  const outer = raw.replace(SUBSTITUTION_RE, () => '$SUB');
  const quoteTool = tool === 'PowerShell' ? 'PowerShell' : 'Bash';
  if (outer.includes('$(') || bodies.some((b) => quoteLeft(b, quoteTool))) return strict();
  return [outer, ...bodies].some((line) => lineMayWriteLog(line, quoteTool));
}

// Card decision-gate-store-cwd-path: the rules above read the path TEXT. After a cd, Set-Location or pushd, or from a payload cwd that is a store folder, a write to a relative name
// (stamp.json, rows/a.json, pre-pr/stamp.json) names no store path in the text. The target is resolved from every folder the cd chain can leave the shell in (the same chain the push rule reads).
const STORE_DIR_RES = [/\.claude\/cache\/pre-pr(?:\/|$)/, /\.claude\/state\/seat-facts(?:\/|$)/];
// A cd the gate cannot read (a variable, a subshell value, popd, a bare cd) cannot be resolved: it is a deny only when the text also names a store file or folder.
const STORE_NAME_RE = /stamp\.json|decisions\.json|seat-facts|\bpre-pr\/|cli-skip-reservations|guard-decisions/i;

/** True when the folder is a store folder: the stamp folder, the GO folder (and any folder under them), or the folder of the decision store file. */
function inStoreDir(dir: string, deps: Deps): boolean {
  const full = norm(resolve(dir));
  const store = norm(decisionsPath(deps.env));
  return STORE_DIR_RES.some((re) => re.test(full)) || full === store.slice(0, store.lastIndexOf('/'));
}

/**
 * True when the text writes (a write verb, or a redirect to a target that is not one plain absolute path elsewhere) AND, in a folder its cd chain can leave the shell in,
 * the shell is inside a store folder or a relative word of the text resolves to a store path. Fail closed: a cd chain that cannot be read, with a store name in the text, is a deny.
 * A read, a write to another folder, and a cd the gate cannot read with no store named stay allowed.
 */
function cwdStoreWrite(text: string, deps: Deps, cwd: string, logWritten: boolean): boolean {
  const scan = maskCommitMessages(text.replace(/\\/g, '/'));
  const writes = WRITE_VERB_RE.test(scan) || [...scan.matchAll(STORE_REDIRECT_RE)].some((m) => !plainTargetElsewhere(m[1] ?? ''));
  if (!writes) return false;
  const dirs = new Set<string>();
  let lost = false;
  for (const tool of ['Bash', 'PowerShell'] as const) {
    const where = cdsBefore(maskQuoted(text, tool), text);
    if (where.unknown) lost = true;
    for (const d of dirsAfter(cwd, where.cds, tool === 'Bash' ? 'bash' : 'pwsh', where.loose)) {
      if (isUnexpanded(d)) lost = true; else dirs.add(d);
    }
  }
  if (lost && STORE_NAME_RE.test(logWritten ? scan : scan.replace(/guard-decisions/gi, ''))) return true;
  // A copy whose first source is the decision store only reads it (the same cut as writesStoreText): its mention is not a word of the write.
  const words = scan.replace(readCopyRe(deps), ' ').split(/[\s;&|()<>]+/).map(squashQuotes).filter((w) => w !== '' && !w.startsWith('-'));
  // A word that resolves to the guard log counts only when the rule of the log sees a write (guardLogWrite).
  const isTarget = (w: string, d: string): boolean => isStorePath(w, deps, d) && (logWritten || !GUARD_LOG_PATH_RE.test(norm(resolve(d, dropAliasSuffix(w)))));
  return [...dirs].some((d) => inStoreDir(d, deps) || words.some((w) => isTarget(w, d)));
}

// Code (node -e) that names the store is a write unless it only reads: it calls a read API and holds nothing that can write, copy, open, run a program or load code.
// Anything else stays denied (fail closed). `=>` and `>` still count as a write signal above.
// require() may load only fs or the store file itself: any other module, a variable argument, string building, a template or bracket access on a string can reach a writer, so it stays denied.
const READ_ONLY_CODE_RE = /\b(?:readFileSync|readFile)\s*\(|\brequire\s*\(\s*["'][^"']*decisions\.json["']\s*\)/;
const CODE_CAN_WRITE_RE = new RegExp([
  'write|append|copy|rename|unlink|\\brm|truncate|open|link|mkdir|chmod|chown|utimes|stream|child_process|spawn|exec|eval|\\bFunction\\b|import\\s*\\(|\\bflags?\\b|O_[A-Z]',
  'process\\.binding|decisions\\.mjs|stamp-keep|decisionRecord|offerWrite|decisionUse|missBump|decisionCarry|decisionDropCarried|writeCarriedStamp|carryPrepare|carryFromCwd|fetch|https?:',
  '\\brequire\\s*\\(\\s*(?!["\'](?:(?:node:)?fs|[^"\']*decisions\\.json)["\']\\s*\\))',
  '["\'`]\\s*\\+|\\+\\s*["\'`]|\\$\\{|\\[\\s*["\'`]',
].join('|'), 'i');

// A tap is used up by land-decision.mjs use (land-pr.ps1 calls it after the merge), and a pr-checkpoint.mjs run may post a probe or offer.
// The model must not run the first from a shell, nor loop the second.
const USE_TAP_RE = /land-decision\.mjs["']?\s+["']?use\b/i;
const CHECKPOINT_RUN_RE = /pr-checkpoint\.mjs\b(?=[^\n]*--json)(?=[^\n]*--pr\b)/i;
const LOOP_RE = /\b(?:for|foreach|while|until|xargs|seq)\b|ForEach-Object|\d+\.\.\d+|%\s*\{/i;

/**
 * Shell text that writes the store, runs its code, uses a tap up or loops pr-checkpoint. A read (cat, Get-Content, rg) of the path passes.
 * Best effort, like the whole gate: text built from variables or run through another script is not seen.
 */
function writesStoreText(text: string, deps: Deps, cwd: string, tool: string | undefined): boolean {
  if (USE_TAP_RE.test(text) || (CHECKPOINT_RUN_RE.test(text) && LOOP_RE.test(text))) return true;
  const flat = text.replace(/\\/g, '/');
  const go = norm(flat);
  // Only a command that names the log is judged by the rule of the log. A throw counts as a write, so it can never pass a store write.
  let logWritten = false;
  if (/guard-decisions/i.test(squashQuotes(text.replace(/[\\`]/g, '')))) {
    try { logWritten = guardLogWrite(text, tool); } catch { logWritten = true; }
  }
  if (storeFactWrite(flat, text, logWritten) || cwdStoreWrite(text, deps, cwd, logWritten)) return true;
  // A copy whose first source is the store only reads it. The mention is cut out; a later mention (the destination, a second command) still counts.
  const lower = norm(flat.replace(readCopyRe(deps), ' '));
  const names = [lower, squashQuotes(lower)].some((t) => STORE_TEXT_RE.test(t)) || lower.includes(norm(decisionsPath(deps.env)));
  const code = CODE_SIGNAL_RE.test(text);
  // Inline code that names a reservation file or the guard log is judged as for the decision store: only a plain read passes.
  const guarded = [lower, squashQuotes(lower)].some((t) => RESERVE_TEXT_RE.test(t) || GUARD_LOG_TEXT_RE.test(t));
  if (guarded && code && !(READ_ONLY_CODE_RE.test(text) && !CODE_CAN_WRITE_RE.test(text))) return true;
  if (names || STORE_CODE_RE.test(text)) {
    if (WRITE_SIGNAL_RE.test(flat)) return true;
    if (!code) return false;
    return !(names && !STORE_CODE_RE.test(text) && READ_ONLY_CODE_RE.test(text) && !CODE_CAN_WRITE_RE.test(text));
  }
  return STORE_FN_RE.test(text) && code;
}

// ---------- the command shapes ----------

/** One push, read from the text. `branch` and `remote` are null when the command names none (resolved later, in the checkout). */
interface PushShape {
  remote: string | null;
  /** The branch the push updates: the refspec destination, else its source; null for HEAD or no refspec (the current branch). */
  branch: string | null;
  /** The source ref whose tree is pushed; null is HEAD. */
  src: string | null;
  /** The -C value, raw: the last one, as base main 7a0e2f34 read it (G4). */
  dir: string | null;
  /** Fix round 5 (F4, ruling B): every -C value, raw, in order. git applies each one relative to the one before (chainDir). */
  cdirs: string[];
  /** The cd targets (raw) that come before this push in the command text, in order. They may set the folder git runs the push in. A cd may not run, so the push is judged in the folder after each prefix (pushDirsOf). */
  cds: string[];
  /** Some cd before this push is joined to it by something other than &&, or follows a || or a pipe (see looseJoin): the push may run in the payload cwd. */
  loose: boolean;
  /** A popd, Pop-Location, `cd -` or a bare cd comes before this push: the folder is unknown (see judgePushAt). */
  unknown: boolean;
  /** A force or delete form (see FORCE_LONG). */
  force: boolean;
  /** --git-dir or --work-tree moves the repo: the checkout cannot be known. */
  moved: boolean;
  /** No refspec at all (`git push`, `git push up`): in a covered folder it updates the branch of @{push} when it goes to that remote. */
  bare: boolean;
  /**
   * Covered folders only (fix round 3, fixer H): the call is on the strict text allow-list (STRICT_*): git or git-safe.ps1 with no lead-in,
   * no global option but -C, only the listed push options, and no positional or exactly <remote> <branch> as plain words. Anything else
   * takes the tap path. The checkout facts (config, tags, remote HEAD) are read later, in pushRisk.
   */
  plain: boolean;
  /** Covered folders only: --repo (any spelling) names the push target, so the remote the gate reads is not it (a hard deny there). */
  repoOpt: boolean;
  /**
   * Covered folders only (fix round 4, fixer K; none of these is in the shape id, so the CCv3 shape count stays). `unsafeOpt`: a long
   * option that is a prefix of an UNSAFE_LONG name (git parse-options takes any unique prefix: --mirr, --del, --al), or a force letter
   * before the o of a short bundle. `oBundle`: a short bundle that holds o (-uo, -vo x): o takes the rest as its value, so the words after
   * it are not read as git reads them. `widerOpt`: a command option or a -c key that makes git write more than the refspec names
   * (--follow-tags, --recurse-submodules=<on>, -c push.*|remote.*|submodule.*). `oneSide`: no refspec, or one with no colon or an empty
   * side, so git maps it through remote.<r>.push or push.default. `noRecurse`, `noFollowTags`: the command turns that config off.
   */
  unsafeOpt: boolean;
  /** --mirror or --all (any unique prefix): every ref or every branch. */
  wideOpt: boolean;
  oBundle: boolean;
  widerOpt: string | null;
  oneSide: boolean;
  noRecurse: boolean;
  noFollowTags: boolean;
}
/**
 * Where a create, a land or a merge runs: the cd targets (raw) before it, and whether a popd, Pop-Location, `cd -` or a bare cd made the folder unknowable.
 * `loose`: some cd before it is joined to the shape by a ; || | & or line end (not only &&), so that cd may fail and leave the shell in the payload cwd.
 */
interface Where { cds: string[]; unknown: boolean; loose: boolean }
interface Shape {
  kind: 'create' | 'land' | 'merge' | 'ready' | 'store' | 'push'; pr: string | null; sha?: string | null; push?: PushShape;
  /** Round 3 C2, a merge only: the head cannot be read as gh reads it (two values, a non-literal, an unknown flag, an unpaired quote). */
  shaBad?: true;
  /** A merge by REST or GraphQL (card guard-older-gaps): judged by judgeRawMerge, which gives CCv3 no tap path. */
  raw?: RawMerge;
  /** A merge by `gh api`, as the older readers find it: CCv3 has no tap path for it either. */
  api?: true;
  /** A ready only: the command holds another `gh pr ready` call beside an open one, so the PR number cannot be tied to one call. */
  many?: true;
  /** Create, land and merge: where the shape runs. */
  at?: Where;
  /**
   * Create and merge (land too): the text of its own command (cut at the next break outside quotes), raw and with its quoted strings masked.
   * `text` is cut at every & as in base main 7a0e2f34: the CCv3 head read uses it (G4). `ftext` also keeps a -R or --head after the & of a
   * redirect (2>&1, &>): the repo of a create or merge (F1, R5c) and the app head read use it.
   */
  text?: string;
  mtext?: string;
  ftext?: string;
  fmtext?: string;
  /** Fixer G, item 5: the GH_REPO assignments of the segments before this one (priorGhRepo, under the Bash and the PowerShell mask). */
  prior?: Prior;
  /** Round 3 C1, seat ruling A: a create's raw tail (rawTail), read by createRead; it is not cut at a lone & or a CR. */
  tail?: string;
  /** Seat item 3: the payload tool is PowerShell (a backslash is literal there). */
  pwsh?: boolean;
  /** Port step 3, a create only: the head and base the parser read from the call's words. Absent: the hand reader reads the tail. */
  read?: CreateRead;
}
interface Prior { repos: string[]; nonLiteral: boolean }
const NO_PRIOR: Prior = { repos: [], nonLiteral: false };
const scopeOf = (s: Shape): Scope => (s.kind === 'push' ? 'push' : 'other');

const LAND_SCRIPT_RE = /\bland-pr\.ps1\b/i;
const LAND_PR_RE = /(?:^|\s)-P(?:r)?(?:\s+|:|=)["']?(\d+)\b/i;
/** Looser than LAND_PR_RE: -P or -Pr, then any run of space, :, =, or quote marks, then a digit. Used only to refuse the text-only exemption. */
const PR_NUMBER_IN_TEXT_RE = /-Pr?[\s:="']*\d/i;
const CLEANUP_RE =/(?:^|\s)-CleanupOnly\b/i;
const MERGE_CLI_RE = /\bgh\s+pr\s+merge\b([^|;&\n]*)/i;
const MERGE_API_RE = /\bgh\s+api\b[^|;&\n]*\/pulls\/(\d+)\/merge\b[^|;&\n]*/i;
const GET_RE = /(?:^|\s)(?:-X\s*|--method(?:\s+|=))GET\b/i;
const SHA_RE = /(?:\bsha=|--match-head-commit(?:\s+|=))["']?([0-9a-f]{40})\b/i;
const SEGMENT_RE = /[;&|\r\n]+/;

const lastArg = (args: string, re: RegExp): string | null => re.exec(args)?.[1] ?? null;

/** The land and merge shapes of ONE command segment (no && ; | or newline in it), with the PR and the sha read from that segment alone. */
function landShapesOf(seg: string, textOnly = false, rawSeg = seg, tail = rawSeg, pwsh = false): Shape[] {
  const out: Shape[] = [];
  // The land script pins its own head: its sha is read as before (round 3 C2 changes only the merge read).
  const sha = SHA_RE.exec(seg)?.[1]?.toLowerCase() ?? null;
  // textOnly: the whole command only prints or reads text (isTextOnlyCommand), so the script name is a mention. A mention that names a PR (-Pr 12) stays a land shape.
  const pr = lastArg(seg, LAND_PR_RE);
  if (LAND_SCRIPT_RE.test(seg) && !CLEANUP_RE.test(seg) && !(textOnly && pr === null)) out.push({ kind: 'land', pr, sha });
  const cli = MERGE_CLI_RE.exec(seg);
  // Round 3 C2: the head is read from the RAW segment, whose quotes are what gh gets. When only the quotes-deleted view shows the merge
  // (quotes inside its words), the head cannot be read whole: fail closed. Seat ruling A: the words are read from the raw TAIL (the text up
  // to the next ; | newline or && outside quotes), not from the segment cut at every & and CR, so a head after 2>&1 is read too.
  // Seat delta q3: the gh word must open its command (only literal NAME=value settings before it), else another program parses the words.
  const opens = (m: RegExpExecArray | null): RegExpExecArray | null => (m !== null && GH_PREFIX_OK.test(tail.slice(0, m.index)) ? m : null);
  const rawCli = MERGE_CLI_RE.exec(rawSeg) ? opens(TAIL_CLI_RE.exec(tail)) : null;
  if (cli) out.push({ kind: 'merge', pr: lastArg(cli[1], /(?:^|\s)(?:["']?)(\d+)(?=\s|["']|$)/) ?? lastArg(cli[1], /\/pull\/(\d+)/), ...(rawCli ? cliMergeHead(rawCli[1], pwsh) : UNREAD_HEAD) });
  const api = MERGE_API_RE.exec(seg);
  const rawApi = MERGE_API_RE.exec(rawSeg) ? opens(TAIL_API_RE.exec(tail)) : null;
  // `api` marks a merge by gh api: CCv3 has no tap path for it, whatever words stand before gh (judgeLand).
  if (api && !GET_RE.test(api[0]) && !(rawApi && !rawWrites('gh', rawApi[0], pwsh))) out.push({ kind: 'merge', pr: api[1], api: true, ...(rawApi ? apiMergeHead(rawApi[0], pwsh) : UNREAD_HEAD) });
  return out;
}

// ---------- card guard-older-gaps, Part 1 (Seat rulings of 12-25): the raw merge family ----------

/** What a raw merge says about itself: the endpoint, and the repository its URL names ('folder': gh fills it from the folder; null: not in plain text). `gh`: a gh api call, which the parser reads too. */
interface RawMerge { endpoint: 'gql' | 'pull' | 'merges'; repo: string | null; gh?: true }

// The client must open its command, after NAME=value settings (quoted or $(...) too), a `$var =`, a call operator, an opening bracket or a
// word that runs its next word: the same words in an echo, an rg or a commit message stay text. A quoted program path may hold spaces.
const CLIENTS = 'gh|curl|irm|iwr|invoke-restmethod|invoke-webrequest';
const BEFORE_CLIENT = String.raw`(?:(?:[A-Za-z_]\w*=(?:"[^"\n]*"|'[^'\n]*'|\$\([^()\n]*\)|[^\s;&|"'()\x60]*)\s+)|(?:\$[\w:]+\s*=\s*)|(?:\$?\(\s*)|(?:[&!{]\s*)|(?:(?:time|command|nohup|exec|sudo|env|winpty|nice|timeout)(?:\s+-[\w=-]+)*(?:\s+\d+(?:\.\d+)?[smhd]?)?\s+))*`;
const RAW_CLIENT_RE = new RegExp(String.raw`^\s*${BEFORE_CLIENT}(?:["'](?:[^"'\n]*[\\/])?(${CLIENTS})(?:\.exe)?["']|(?:[^\s"';|&]*[\\/])?(${CLIENTS})(?:\.exe)?)(?=\s)`, 'i');
const GQL_MERGE_RE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|mergeBranch|enqueuePullRequest)\b/;
/** The words of a merge endpoint anywhere in a text: the loose test of the fast path (namesGateWord). The reader below is strict. */
const REST_MERGE_RE = /\brepos\/\S*?\/(?:pulls\/[^\s/]+\/merge|merges)(?![\w-])/i;
// An address is a WORD that starts with it, so a quoted body or message that only holds one is not read. gh takes a path; another client
// needs the GitHub host, or a variable in its place.
const API_HOST = String.raw`(?:(?:https?:\/\/)?api\.github\.com\/|\$\{?[\w:]+\}?\/)`;
const REST_URL_RE = new RegExp(String.raw`^(${API_HOST}|\/)?repos\/(.+?)\/(?:pulls\/([^/?#]+)\/merge|merges)\/?(?:[?#].*)?$`, 'i');
const GQL_URL_RE = new RegExp(String.raw`^(?:${API_HOST}|\/)?graphql$`, 'i');
// A base or a head as a field word (base=main, -fsha=...), a JSON member or a hashtable entry.
const BASE_RE = /(?:^(?:-[fF]|--(?:raw-)?field=)?|[{;,\s])["']?base["']?\s*[:=]\s*["']?([^\s"',;}]+)/g;
const BODY_SHA_RE = /(?:^(?:-[fF]|--(?:raw-)?field=)?|[{;,\s])["']?sha["']?\s*[:=]\s*["']?([0-9a-f]{40})\b/gi;
const DATA_FLAG_RE = { gh: /^(?:-i*[fF]|--field|--raw-field|--input)/,curl: /^(?:-[A-Za-z]*[dFT]|--data|--form|--upload-file|--json)/, ps: /^-(?:bo(?:d(?:y)?)?|infile|form)(?::|$)/i };
const unescapeQuotes = (t: string): string => t.replace(/\\(["'])/g, '$1');
// The words as the client gets them. A quote with no partner cannot be paired: the text is split on spaces then, so more is read, never less.
const rawWordsOf = (call: string, pwsh: boolean): string[] => pairedWords(call, pwsh) ?? call.split(/\s+/);

// gh api options that take the next word as their value: that word is no method (-t '-XGET' is a template). Only -i can
// stand before another letter in a gh bundle, so -tXGET is a template too.
const GH_VALUE_OPTION_RE = /^(?:-i*[fFHqtp]|--(?:field|raw-field|header|jq|template|preview|hostname|input|cache))$/;
const METHOD_WORD_RE = {
  gh: /^(?:-i*X|--method=?)(.*)$/,
  // curl: -X (also in a bundle such as -sX) is case sensitive, -x is a curl proxy. A long option is the whole word.
  curl: /^(?:-[A-Za-z]*X|--(?:request|method)(?:=|$))(.*)$/,
  ps: /^-me(?:t(?:h(?:o(?:d)?)?)?)?(?::(.*))?$/i,
};

/** The methods a call names. The value of a gh option is skipped: -t '-XGET' is a template. */
function methodsOf(kind: 'gh' | 'curl' | 'ps', words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    if (kind === 'gh' && GH_VALUE_OPTION_RE.test(words[i]!)) { i++; continue; }
    const m = METHOD_WORD_RE[kind].exec(words[i]!);
    if (m) out.push(m[1] || words[++i] || '');
  }
  return out;
}

/** True when the call can change something: a method other than GET or HEAD, or, with no method, a field, a body or an upload. */
function rawWrites(client: string, call: string, pwsh = false): boolean {
  const words = rawWordsOf(call, pwsh);
  const kind = client === 'gh' ? 'gh' : client === 'curl' ? 'curl' : 'ps';
  // A read only when every method it names is GET or HEAD: with two kinds it is not clear which one the client sends.
  const methods = methodsOf(kind, words);
  if (methods.length > 0) return methods.some((v) => !/^(?:GET|HEAD)$/i.test(v));
  // gh: a word that is a variable may hold the method or a field, so the call is not read as a GET.
  if (kind === 'gh' && words.some((w) => /^[$`]/.test(w))) return true;
  return words.some((w) => DATA_FLAG_RE[kind].test(w));
}

/** True when the branch a .../merges call writes into is main or master, or cannot be read: only another branch named in plain text is not. */
function intoMain(args: string[]): boolean {
  const bases = new Set(args.flatMap((w) => [...unescapeQuotes(w).matchAll(BASE_RE)].map((m) => m[1]!)));
  const [base = ''] = bases;
  // A body file: gh --input, -InFile, or a curl data flag whose value starts with @. A PowerShell @{...} is a value, not a file.
  const data = /^(?:-[A-Za-z]*d|--data(?:-[a-z]+)?|--json)(?=[=@]|$)/;
  const fromFile = args.some((w, i) => /^(?:--input|-infile)(?:[=:]|$)/i.test(w) || (data.test(w) && (w.replace(data, '').replace(/^=/, '') || (args[i + 1] ?? '')).startsWith('@')));
  return fromFile || bases.size !== 1 || !/^[\w./-]+$/.test(base) || /^(?:refs\/heads\/)?(?:main|master)$/i.test(base);
}

/** The head a curl or Invoke-RestMethod body pins: one sha, none, or unread when it holds two. */
function bodyHead(args: string[]): MergeHead {
  const shas = new Set(args.flatMap((w) => [...unescapeQuotes(w).matchAll(BODY_SHA_RE)].map((m) => m[1]!.toLowerCase())));
  return shas.size > 1 ? UNREAD_HEAD : { sha: [...shas][0] ?? null };
}

// An address built from a variable: "$API/pulls/12/merge" still ends like a merge, and a lone $u is followed to what the command puts in it.
const VAR_MERGE_END_RE = /\/(?:pulls\/[^\s/]+\/merge|merges)\/?(?:[?#].*)?$/i;
const VAR_WORD_RE = /^\$\{?(?:env:)?([A-Za-z_]\w*)\}?$/i;
function hiddenAddress(word: string, whole: string): boolean {
  if (word.includes('$') && VAR_MERGE_END_RE.test(word)) return true;
  const name = VAR_WORD_RE.exec(word)?.[1];
  if (!name) return false;
  const set = new RegExp(String.raw`(?:^|[;&|\n({])\s*(?:export\s+|\$(?:env:)?)?${name}\s*=\s*["']?([^\s"';|&]+)`, 'gi');
  return [...whole.matchAll(set)].some((m) => REST_MERGE_RE.test(m[1]!) || (m[1]!.includes('$') && VAR_MERGE_END_RE.test(m[1]!)) || (GQL_URL_RE.test(m[1]!) && GQL_MERGE_RE.test(whole)));
}

/** The raw merge of ONE command (quotes and the line breaks inside them kept), or null. `whole` is the text the command stands in. */
function rawMergeShape(own: string, pwsh: boolean, whole: string): Shape | null {
  const opening = RAW_CLIENT_RE.exec(own);
  const client = (opening?.[1] ?? opening?.[2])?.toLowerCase();
  if (opening === null || client === undefined) return null;
  // The words after the client only: a path in a setting before it cannot pass for the client.
  const args = rawWordsOf(own.slice(opening[0].length), pwsh).filter(Boolean);
  // gh reaches these endpoints by `gh api` only, so the body of a comment or an issue is not read.
  if (client === 'gh' && args.find((w) => !w.startsWith('-')) !== 'api') return null;
  const addresses = args.map((w) => w.replace(/^(?:--url=|-uri:)/i, ''));
  if (addresses.some((w) => GQL_URL_RE.test(w)) && GQL_MERGE_RE.test(own)) return { kind: 'merge', pr: null, raw: { endpoint: 'gql', repo: null } };
  const url = addresses.map((w) => REST_URL_RE.exec(w)).find((m) => m !== null && (client === 'gh' || (m[1]?.length ?? 0) > 1));
  if (!url) return addresses.some((w) => hiddenAddress(w, whole)) && rawWrites(client, own, pwsh) ? { kind: 'merge', pr: null, raw: { endpoint: 'pull', repo: null } } : null;
  if (!rawWrites(client, own, pwsh)) return null;
  const named = url[2]!;
  const repo = client === 'gh' && named === '{owner}/{repo}' ? 'folder' : /^[\w.-]+\/[\w.-]+$/.test(named) ? named : null;
  const number = url[3];
  if (number === undefined) return intoMain(args) ? { kind: 'merge', pr: null, raw: { endpoint: 'merges', repo } } : null;
  const head = client === 'gh' ? apiMergeHead(own, pwsh) : bodyHead(args);
  return { kind: 'merge', pr: /^\d+$/.test(number) ? number : null, ...head, raw: { endpoint: 'pull', repo, ...(client === 'gh' ? { gh: true as const } : {}) } };
}
// A literal body that goes into a document file is text: a PowerShell @'...'@ of Set-Content, Add-Content or Out-File, and a quoted bash
// heredoc of cat, each into a .md, .txt or .log file. Its apostrophes would open a quote for the raw reader, so its lines are blanked for it.
// The here-string must belong to that command (no ; or | and no quoted word between), and the heredoc must end the whole command, as
// doc-heredoc.ts requires. A <<- heredoc ends at a tab-indented delimiter too, so it is not read here at all.
const PS_DOC_BODY_RE = /(\b(?:Set-Content|Add-Content|Out-File)\b[^\n;|'"]*?\.(?:md|txt|log)\b[^\n;|'"]*@'[ \t]*\r?\n)([\s\S]*?)(?=\r?\n'@)/gi;
const SH_DOC_BODY_RE = /((?:^|[;&|\n])[ \t]*cat[ \t]+>>?[ \t]*[\w./\\:~-]+\.(?:md|txt|log)[ \t]*<<[ \t]*'([A-Za-z_]\w*)'[ \t]*\r?\n)([\s\S]*?)(?=\r?\n\2\s*$)/g;
const blankBodyLines = (body: string): string => body.replace(/[^\r\n]/g, ' ');
// Each shell gets its own form: the other form is not a body there, and blanking it would hide a command.
function blankDocBodies(text: string, pwsh: boolean): string {
  if (pwsh) return text.replace(PS_DOC_BODY_RE, (_all, head: string, body: string) => head + blankBodyLines(body));
  return text.replace(SH_DOC_BODY_RE, (_all, head: string, _delim: string, body: string) => head + blankBodyLines(body));
}
/** The text with each comment outside quotes blanked: # at a word start to the line end, and in PowerShell a <# #> block. */
function blankComments(text: string, pwsh: boolean): string {
  const esc = pwsh ? '`' : '\\';
  let quote = '';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const block = pwsh && quote === '' && ch === '<' && text[i + 1] === '#';
    if (block || (quote === '' && ch === '#' && (i === 0 || /[\s;&|(]/.test(text[i - 1]!)))) {
      const close = block ? text.indexOf('#>', i + 2) : text.indexOf('\n', i);
      const end = close < 0 ? text.length : close + (block ? 2 : 0);
      out += blankBodyLines(text.slice(i, end));
      i = end - 1;
      continue;
    }
    out += ch;
    if (ch === esc && quote !== "'") out += text[++i] ?? '';
    else if (quote === '' && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === quote) quote = '';
  }
  return out;
}
const TAIL_CLI_RE = /\bgh\s+pr\s+merge\b([\s\S]*)$/i;
/** True when `pos` of `text` is inside a quote: single quotes are literal; the escape is \ in bash, a backtick in PowerShell. */
function quoteOpenAt(text: string, pos: number, pwsh: boolean): boolean {
  const esc = pwsh ? '`' : '\\';
  let q = '';
  for (let i = 0; i < pos && i < text.length; i++) {
    const ch = text[i];
    if (q === "'") { if (ch === "'") q = ''; continue; }
    if (ch === esc) { i++; continue; }
    if (q === '"') { if (ch === '"') q = ''; continue; }
    if (ch === "'" || ch === '"') q = ch;
  }
  return q !== '';
}
/**
 * Seat delta q3: what may stand before the gh word of a merge or create in its own command: nothing, or literal NAME=value settings
 * (GH_REPO=..., GH_PROMPT_DISABLED=1). A wrapper (bash -c, pwsh -Command, cmd /c, a here-string, sudo, time) runs gh through another parser.
 */
const GH_PREFIX_OK = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9_\-./:]*\s+)*$/;
const TAIL_API_RE = /\bgh\s+api\b[\s\S]*$/i;

/**
 * Seat ruling A: the raw text of the command that starts `text`, up to the first ; | newline or && OUTSIDE quotes (bash and PowerShell
 * both end a command there). A lone & and a CR are kept in the tail, so the allowlist (unmodelled) refuses them; an open quote runs to
 * the end, so the pairing refuses it.
 */
function rawTail(text: string): string {
  let q = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === q) q = ''; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === ';' || ch === '|' || ch === '\n' || (ch === '&' && text[i + 1] === '&')) return text.slice(0, i);
  }
  return text;
}

// ---------- round 3 C2: the merge head, read from one known place, once ----------

/**
 * The words of a command text with their quotes paired (bash rules: '...' is literal, "..." takes \ escapes; a \ outside quotes escapes the
 * next character). Null when a quote is not closed: the reader cannot pair it, so the caller fails closed. A redirect word stays a word.
 */
function pairedWords(text: string, pwsh = false): string[] | null {
  const words: string[] = [];
  let cur = '';
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) { if (open) { words.push(cur); cur = ''; open = false; } continue; }
    open = true;
    if (ch === "'") { const end = text.indexOf("'", i + 1); if (end < 0) return null; cur += text.slice(i + 1, end); i = end; continue; }
    if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) { if (!pwsh && text[j] === '\\' && j + 1 < text.length) j++; cur += text[j]; }
      if (j >= text.length) return null;
      i = j;
      continue;
    }
    if (!pwsh && ch === '\\' && i + 1 < text.length) { cur += text[++i]; continue; }
    cur += ch;
  }
  if (open) words.push(cur);
  return words;
}

/**
 * Round 3 C2 and C1, seat ruling A (an allowlist, not a list of bad characters): true unless every character of the text is one whose
 * effect the reader models the same way in bash and PowerShell. A character not on the list makes the head unread.
 *   - outside quotes: ASCII letters, digits, space, tab, - _ . / = : and the two quote characters. An @ inside a word (body=@file) is
 *     literal in both shells; an @ that opens a word is a PowerShell splat, so it is refused.
 *   - inside '...': printable ASCII and a newline (literal in both shells; '' splits the same in both).
 *   - inside "...": the same but $, a backtick and a backslash (bash expands $ and escapes with \, PowerShell with a backtick).
 *   - anywhere: a non-ASCII character (a curly quote is a quote for PowerShell, NBSP and the Unicode spaces are word characters for bash),
 *     a CR, \v and \f. An open quote at the end is refused by pairedWords, the next step of every reader.
 * So a redirect (< >), a lone &, # (a comment), $, a backtick, a backslash, a glob, a brace, a paren and a comma outside quotes are refused.
 */
function unmodelled(text: string, pwsh = false): boolean {
  let q = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    // Seat item 3: a backslash next to a quote is refused in every tool (a native program can read \" as an escaped quote).
    if (ch === '\\' && (QUOTE_CH.has(text[i - 1] ?? '') || QUOTE_CH.has(text[i + 1] ?? ''))) return true;
    if (q === "'") { if (ch === "'") q = ''; else if (!QUOTED_OK.test(ch)) return true; continue; }
    if (q === '"') { if (ch === '"') q = ''; else if (!QUOTED_OK.test(ch) || '$`'.includes(ch) || (ch === '\\' && !pwsh)) return true; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === '@' && i > 0 && !/[ \t]/.test(text[i - 1])) continue;
    if (ch === '\\' && pwsh) continue; // seat item 3: literal in PowerShell; the Bash tool refuses it (an escape)
    if (!BARE_OK.test(ch)) return true;
  }
  return false;
}
const QUOTE_CH = new Set(["'", '"']);
const BARE_OK = /^[A-Za-z0-9 \t\-_./=:]$/;
const QUOTED_OK = /^[\x20-\x7E\n]$/;

type MergeHead = { sha: string | null; shaBad?: true };
const UNREAD_HEAD: MergeHead = { sha: null, shaBad: true };
/** The deny text of a merge whose head cannot be read (CCv3 and covered folders: it names no CCv3 tool). */
const HEAD_UNREAD_WHY = (pr: string | null): string => `the merge head cannot be read as gh reads it: two head values, a value that is not a literal 40-hex sha, a flag this gate does not know, an unpaired quote, or a character this gate cannot read the same way in bash and PowerShell. Name the head once: gh pr merge ${pr && /^\d+$/.test(pr) ? pr : '<n>'} --match-head-commit <sha>, or gh api .../merge -f sha=<sha>. ${PLAIN_WAY_OUT}`;
/** Seat 07:4x, item 2: the exact way out of the two biggest measured costs (a redirect after the call, a $ value). */
const PLAIN_WAY_OUT = 'For a redirect: run the call with no redirect. For a $ variable or $(...): put the value in the command as plain text or use a body file.';
const HEX40 = /^[0-9a-f]{40}$/i;
/** One head from the values found: none is no head; any value that is not a literal 40-hex string, or two different values, is bad. */
function oneHead(values: string[]): MergeHead {
  if (values.some((v) => !HEX40.test(v))) return { sha: null, shaBad: true };
  const set = new Set(values.map((v) => v.toLowerCase()));
  if (set.size > 1) return { sha: null, shaBad: true };
  return { sha: [...set][0] ?? null };
}
const MERGE_BOOL = new Set(['--merge', '-m', '--squash', '-s', '--rebase', '-r', '--auto', '--disable-auto', '--admin', '--delete-branch', '-d']);
const MERGE_VALUE = new Set(['--body', '-b', '--body-file', '-F', '--subject', '-t', '--author-email', '-A', '--match-head-commit', '--repo', '-R']);
const SHORT_BOOL = 'msrd';
const SHORT_VALUE = 'bFtAR';

/**
 * A short-flag cluster (gh takes `-dR x` and `-dRx`): every letter but the last is a known short bool; the last is a bool or a known
 * short value flag, whose value is the rest of the word or the next word. Returns how many next words it uses, or null when unknown.
 */
function shortCluster(w: string, next: string | undefined): number | null {
  return clusterOf(w, next, SHORT_BOOL, SHORT_VALUE)?.used ?? null;
}
/** The cluster read with the letter sets of one command: the value flag it ends in (letter, value), and how many next words it uses. */
function clusterOf(w: string, next: string | undefined, bools: string, values: string): { used: number; letter: string | null; value: string | null } | null {
  const letters = w.slice(1);
  for (let k = 0; k < letters.length; k++) {
    const ch = letters[k];
    if (bools.includes(ch)) continue;
    if (!values.includes(ch)) return null;
    if (k < letters.length - 1) return { used: 0, letter: ch, value: letters.slice(k + 1) }; // the rest of the word is the value
    return next === undefined ? null : { used: 1, letter: ch, value: next };
  }
  return { used: 0, letter: null, value: null };
}

/**
 * `gh pr merge <args>`: the head is the value of --match-head-commit (space or =), and nothing else. Any flag outside the known set, a
 * value flag with no value or an unpaired quote is bad: the reader cannot tell what gh will take as the head. Positionals are not read.
 */
function cliMergeHead(args: string, pwsh = false): MergeHead {
  if (unmodelled(args, pwsh)) return UNREAD_HEAD;
  const words = pairedWords(args, pwsh);
  if (words === null) return UNREAD_HEAD;
  return cliHeadOfWords(words);
}
/** The head of `gh pr merge` from its already-split words (the hand reader pairs quotes first; the parser gives the words). */
function cliHeadOfWords(words: string[]): MergeHead {
  const heads: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-') || w === '-') continue;
    if (/^-[A-Za-z]{2,}/.test(w)) { const used = shortCluster(w, words[i + 1]); if (used === null) return UNREAD_HEAD; i += used; continue; }
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    const name = eq > 0 ? w.slice(0, eq) : w;
    if (MERGE_BOOL.has(name) && eq < 0) continue;
    if (!MERGE_VALUE.has(name)) return { sha: null, shaBad: true };
    const value: string | undefined = eq > 0 ? w.slice(eq + 1) : words[++i];
    if (value === undefined) return { sha: null, shaBad: true };
    if (name === '--match-head-commit') heads.push(value);
  }
  return oneHead(heads);
}

const API_FIELD = /^(?:-f|-F|--raw-field|--field)$/;
const API_FIELD_EQ = /^(?:--raw-field|--field)=(.*)$/s;
const API_VALUE = new Set(['-X', '--method', '-H', '--header', '--hostname', '-q', '--jq', '-t', '--template', '--cache', '-p', '--preview']);

/**
 * The words of a gh api call after `api`, one by one: the endpoint (the first plain word), a known option with its value, or a field
 * (-f, -F, --raw-field, --field; space, = or attached -fkey=v). `null` field: an option, read and skipped. A word this reader does not
 * know (an unknown dash word, a second plain word, --input) gives `bad` (seat ruling B: the merge reader denies it, as the create reader does).
 */
type ApiWord = { bad: string } | { field: string | null; used: number };
function apiWord(w: string, next: string | undefined, endpointSeen: boolean): ApiWord {
  if (w === '--input' || w.startsWith('--input=')) return { bad: '--input (the body comes from a file)' };
  if (API_FIELD.test(w)) return next === undefined ? { bad: 'a field flag with no value' } : { field: next, used: 1 };
  if (API_FIELD_EQ.test(w)) return { field: API_FIELD_EQ.exec(w)![1], used: 0 };
  if (/^-[fF][^=]/.test(w)) return { field: w.slice(2), used: 0 };
  if (API_VALUE.has(w)) return next === undefined ? { bad: `${w} with no value` } : { field: null, used: 1 };
  if (/^--(?:method|hostname|header|jq|template|cache|preview)=/.test(w) || /^-X./.test(w) || API_BOOL.has(w)) return { field: null, used: 0 };
  if (!w.startsWith('-') && !endpointSeen) return { field: null, used: -1 };
  return { bad: `a word this gate does not know on the api call (${w})` };
}

/**
 * `gh api .../pulls/<n>/merge <args>`: the head is the value of the `sha` field, and nothing else. The value of another field
 * (commit_message="sha=...") is never read. An unknown word, --input or an unpaired quote is bad.
 */
function apiMergeHead(text: string, pwsh = false): MergeHead {
  const rest = text.replace(/^[\s\S]*?\bapi\b/, '');
  // gh's own placeholders ({owner}, {repo}, {branch}) hold no comma, so bash does not expand them, and they make one word in PowerShell.
  if (unmodelled(rest.replace(/\{(?:owner|repo|branch)\}/g, 'x'), pwsh)) return UNREAD_HEAD;
  const words = pairedWords(rest, pwsh);
  if (words === null) return UNREAD_HEAD;
  return apiHeadOfWords(words);
}
/** The head of `gh api .../merge` from its already-split words after `api`. */
function apiHeadOfWords(words: string[]): MergeHead {
  const heads: string[] = [];
  let endpoint = false;
  for (let i = 0; i < words.length; i++) {
    const r = apiWord(words[i], words[i + 1], endpoint);
    if ('bad' in r) return UNREAD_HEAD;
    if (r.used === -1) { endpoint = true; continue; }
    i += r.used;
    if (r.field === null) continue;
    const eq = r.field.indexOf('=');
    if (eq > 0 && r.field.slice(0, eq) === 'sha') heads.push(r.field.slice(eq + 1));
  }
  return oneHead(heads);
}

// ---------- PR B step 2: the merge calls of the parser (card coord-guard-shell-parser, note 63) ----------

/** One merge the parser found: `gh pr merge` or `gh api .../pulls/<n>/merge`, its PR and its head read from the call's own words. */
export interface AstMerge { pr: string | null; sha: string | null; shaBad?: true; api?: true; cwdBefore: (string | null)[]; text: string }
const API_MERGE_PATH = /\/pulls\/(\d+)\/merge\b/i;

/** The calls of a parse that run gh with `pr merge` or `api` as its first two words. A flag before the subcommand is no match: ghFlagFirstDenies still reads it from the raw text. */
function mergeCallOf(call: Call): AstMerge | null {
  const w = call.words;
  if (w.length < 3 || progName(w[0].lit) !== 'gh') return null;
  const sub = (i: number): string => (w[i]?.lit ?? '').toLowerCase();
  const at = call.cwdBefore ?? [];
  const text = w.map((x) => x.raw).join(' ');
  if (sub(1) === 'pr' && sub(2) === 'merge') {
    const args = w.slice(3);
    // A word that is not one literal (a variable, a substitution) could be the head or a flag: fail closed.
    if (args.some((a) => a.lit === null)) return { pr: prOfWords(args), ...UNREAD_HEAD, cwdBefore: at, text };
    return { pr: prOfWords(args), ...cliHeadOfWords(args.map((a) => a.lit as string)), cwdBefore: at, text };
  }
  if (sub(1) === 'api') {
    const args = w.slice(2);
    const endpoint = args.find((a) => API_MERGE_PATH.test(a.lit ?? a.raw));
    if (!endpoint) return null;
    const lits = args.map((a) => a.lit);
    const methods = methodsOf('gh', lits.map((l) => l ?? ''));
    const allLiteral = args.every((a) => a.lit !== null);
    // A word that is not one literal, the endpoint too, can hold a later method. Beside such a word, only the plain GET forms count
    // as a read. The value of an option is no form: in -t '-XGET' it is a template.
    const own = lits.filter((_, i) => !GH_VALUE_OPTION_RE.test(lits[i - 1] ?? ''));
    const plainGet = own.some((l, i) => (l === '-X' || l === '--method') && /^GET$/i.test(own[i + 1] ?? '')) || own.some((l) => /^(?:-XGET|--method=GET)$/i.test(l ?? ''));
    if (methods.length > 0 && methods.every((v) => /^GET$/i.test(v)) && (allLiteral || plainGet)) return null;
    // With no method and no field gh sends a GET, which only asks whether the PR is merged. A word that is not one literal could be either.
    if (methods.length === 0 && allLiteral && !lits.some((l) => /^(?:-X|--method)/.test(l ?? '') || DATA_FLAG_RE.gh.test(l ?? ''))) return null;
    const pr = API_MERGE_PATH.exec(endpoint.lit ?? endpoint.raw)![1];
    if (endpoint.lit === null || args.some((a) => a.lit === null && a !== endpoint)) return { pr, ...UNREAD_HEAD, api: true, cwdBefore: at, text };
    return { pr, ...apiHeadOfWords(lits.map((l) => l as string)), api: true, cwdBefore: at, text };
  }
  return null;
}
/** The PR of a `gh pr merge`: the first all-digit word that is not the value of a flag, else a /pull/<n> URL. */
function prOfWords(args: Call['words']): string | null {
  for (let i = 0; i < args.length; i++) {
    const l = args[i].lit ?? '';
    if (/^\d+$/.test(l) && !MERGE_VALUE.has(args[i - 1]?.lit ?? '')) return l;
  }
  for (const a of args) { const m = /\/pull\/(\d+)/.exec(a.lit ?? ''); if (m) return m[1]; }
  return null;
}
/** Every merge call of the parse (every dialect it holds), nested payloads included: the parser lists those calls too. */
export function astMerges(parsed: Deps['parsed']): AstMerge[] {
  if (!parsed) return [];
  return Object.values(parsed.byDialect).flatMap((r) => (r ? r.calls : [])).flatMap((c) => { const m = mergeCallOf(c); return m ? [m] : []; });
}

/** A parsed merge call whose own words name a repo other than CCv3 (finding C). */
function namesOtherRepo(m: AstMerge, pwsh: boolean): boolean {
  const r = commandRepo(m.text, maskQuoted(m.text, pwsh ? 'PowerShell' : 'Bash'), {}, []);
  return r !== null && r !== CCV3_REPO;
}

/**
 * Port step 2. The merge shapes of the hand reader keep their folder, own command and earlier GH_REPO; the parser decides the PR and the head.
 *   - a shape whose PR the parser also found takes the parser's head; if the parser found that PR twice with two heads, the head is unread (deny);
 *   - a merge the parser found and the hand reader did not (a call inside a quoted payload, behind a form the cutter misses) becomes a shape in
 *     the cwd and in every cd before it (loose), so it is judged where it may run: the parser's cd list over-reports (CD, chdir), which only widens it;
 *   - a shape the parser did not find is kept as it is (fail closed). A parse with errors changes nothing: rule F1 comes with a later step.
 *   - a raw shape (card guard-older-gaps) stands for no parsed call, so a parsed merge is never dropped for it. The parser reads gh calls only:
 *     a raw shape of another client keeps its own head, and a raw gh api shape takes the parser's head as a plain one does.
 */
function withAstMerges(shapes: Shape[], parsed: Deps['parsed'], pwsh: boolean): Shape[] {
  if (!parsed || Object.values(parsed.byDialect).some((r) => r === undefined || r.errors.length > 0)) return shapes;
  const found = astMerges(parsed);
  if (found.length === 0) return shapes;
  const heads = (pr: string | null): MergeHead | null => {
    const hs = found.filter((m) => m.pr === pr);
    if (hs.length === 0) return null;
    const first = hs[0];
    return hs.every((m) => m.sha === first.sha && !m.shaBad === !first.shaBad) ? { sha: first.sha, ...(first.shaBad ? { shaBad: true as const } : {}) } : UNREAD_HEAD;
  };
  const out: Shape[] = [];
  const seen = new Set<string>();
  const push = (s: Shape): void => {
    // Card guard-older-gaps: a raw merge shape and the plain shape of one gh api call are two checks, so the raw mark is part of the id.
    const id = `${s.kind}|${s.raw?.endpoint ?? ''}|${s.pr}|${s.sha}${s.shaBad ? '!' : ''}|${s.at ? whereId(s.at) : ''}|${s.ftext ?? s.text ?? ''}${s.prior ? priorId(s.prior) : ''}`;
    if (!seen.has(id)) { seen.add(id); out.push(s); }
  };
  // Finding C (CodeRabbit CLI run 2): a parsed call that names another repo (-R foreign/repo) inside a quoted payload is judged by its own words.
  // The hand shape keeps the outer text, where quote masking hides the flag, so the shape reads its repository from the parsed call instead.
  // C2a: the call that names another repo AND sits in this shape's own command text (two merges of one PR for two repos are two shapes, each judged by its own words).
  const own = (s: Shape): AstMerge | undefined => {
    const cands = found.filter((m) => m.pr === s.pr && namesOtherRepo(m, pwsh));
    const shapeText = squashed(s.ftext ?? s.text ?? '');
    return cands.find((m) => shapeText.includes(squashed(m.text))) ?? cands[0];
  };
  for (const s of shapes) {
    if (s.kind !== 'merge') { out.push(s); continue; }
    const h = s.raw && !s.raw.gh ? null : heads(s.pr);
    if (!h) { push(s); continue; }
    const { shaBad: _drop, ...rest } = s;
    const o = own(s);
    // A gh api merge of this PR anywhere in the command keeps its mark on the shape that stands for the PR (card guard-older-gaps).
    const api = found.some((m) => m.pr === s.pr && m.api);
    push({ ...rest, ...(api ? { api: true as const } : {}), sha: h.sha, ...(h.shaBad ? { shaBad: true as const } : {}), ...(o ? { ftext: o.text, fmtext: maskQuoted(o.text, pwsh ? 'PowerShell' : 'Bash') } : {}) });
  }
  for (const m of found) {
    if (shapes.some((s) => s.kind === 'merge' && !s.raw && s.pr === m.pr)) continue;
    const cds = m.cwdBefore.filter((c): c is string => c !== null);
    const masked = maskQuoted(m.text, pwsh ? 'PowerShell' : 'Bash');
    push({ kind: 'merge', pr: m.pr, sha: m.sha, ...(m.shaBad ? { shaBad: true as const } : {}), ...(m.api ? { api: true as const } : {}), at:{ cds, unknown: m.cwdBefore.includes(null), loose: cds.length > 0 || m.cwdBefore.includes(null) }, text: m.text, mtext: masked, ftext: m.text, fmtext: masked, prior: NO_PRIOR, pwsh });
  }
  return out;
}

// ---------- PR B step 3: the create calls of the parser ----------

/** One create the parser found: `gh pr create|new` or `gh api .../pulls` (POST), its head and base read from the call's own words. */
export interface AstCreate { read: CreateRead; cwdBefore: (string | null)[]; text: string }
/** Flags of `gh pr create` whose value is not a head, a base or a repo: a double-quoted $( ) or variable there is one word that names none of them. */
const SAFE_CREATE_VALUE = new Set(['--title', '-t', '--body', '-b', '--body-file', '-F', '--label', '-l', '--assignee', '-a', '--reviewer', '-r', '--milestone', '-m', '--project', '-p', '--template', '-T', '--recover']);
const SAFE_API_KEY = new Set(['title', 'body', 'draft', 'maintainer_can_modify']);
const API_PULLS_PATH = /\/pulls\/?(?:\?.*)?$/i;
const NOT_LITERAL_WORD = 'a word that is not a literal (a variable or a substitution outside a title or body value)';

/** A field with a plain key other than head and issue (also not as head[] or issue[]), its value plain or in quotes. */
const FIELD_WORD = /^(?:(?!(?:head|issue)(?:\[\])?=)[a-z_]+(?:\[\])?=(?:[^"'$`{}()*?[\]]*|"[^"]*"|'[^']*')|"(?!(?:head|issue)(?:\[\])?=)[a-z_]+(?:\[\])?=[^"]*"|'(?!(?:head|issue)(?:\[\])?=)[a-z_]+(?:\[\])?=[^']*')$/i;
/** The value of --jq or -H: nothing the shell turns into another word. */
const PLAIN_WORD = /^(?:[^"'$`{}()*?[\]]*|"[^"$`]*"|'[^']*')$/;

/**
 * True when every word beside the endpoint is on this closed list, so the call can send no head (a pull create needs one). A list of the bad
 * spellings cannot be complete: gh also reads `-f=head=x` and `-ifhead=x`, and the shell can make `head` out of `[h]ead`.
 */
function sendsNoHead(args: Call['words'], endpoint: Call['words'][number]): boolean {
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].raw;
    if (args[i] === endpoint || /^(?:--silent|--paginate|--include|-i)$/.test(flag)) continue;
    const shape = /^(?:-f|-F|--field|--raw-field)$/.test(flag) ? FIELD_WORD : /^(?:-X|--method)$/.test(flag) ? /^[A-Za-z]+$/ : /^(?:-q|--jq|-H|--header)$/.test(flag) ? PLAIN_WORD : null;
    const value = args[i + 1];
    if (shape === null || value === undefined || !shape.test(value.raw)) return false;
    i++;
  }
  return true;
}

function createCallOf(call: Call): AstCreate | null {
  const w = call.words;
  if (w.length < 3 || progName(w[0].lit) !== 'gh') return null;
  const sub = (i: number): string => (w[i]?.lit ?? '').toLowerCase();
  const cwdBefore = call.cwdBefore ?? [];
  const text = w.map((x) => x.raw).join(' ');
  if (sub(1) === 'pr' && (sub(2) === 'create' || sub(2) === 'new')) {
    // C2a: a heredoc inside a title or body (a body that comes from another command's text) leaves the head and base unread, as the hand reader did. Main denies it (head-unresolved).
    if (w.some((x) => x.raw.includes('<<'))) return { read: BAD('a heredoc in a title or body makes the head and base unreadable'), cwdBefore, text };
    const lits: string[] = [];
    for (const a of w.slice(3)) {
      if (a.lit !== null) { lits.push(a.lit); continue; }
      const eq = /^(--[a-z-]+)="/.exec(a.raw)?.[1];
      if (eq && SAFE_CREATE_VALUE.has(eq)) { lits.push(`${eq}=x`); continue; }
      if (a.raw.startsWith('"') && SAFE_CREATE_VALUE.has(lits[lits.length - 1] ?? '')) { lits.push('x'); continue; }
      return { read: BAD(NOT_LITERAL_WORD), cwdBefore, text };
    }
    return { read: cliCreateOfWords(lits), cwdBefore, text };
  }
  if (sub(1) !== 'api') return null;
  const args = w.slice(2);
  const valueFlag = (l: string | null | undefined): boolean => l != null && (API_FIELD.test(l) || API_VALUE.has(l));
  const flags = args.map((a) => a.lit ?? '');
  const post = flags.some((l, i) => (/^(?:-X|--method)$/i.test(l) && /^POST$/i.test(flags[i + 1] ?? '')) || /^(?:-XPOST|--method=POST)$/i.test(l));
  const anyMethod = flags.some((l) => /^(?:-X|--method)/i.test(l));
  const field = flags.some((l) => /^(?:-[fF]|--(?:raw-field|field|input))/.test(l));
  // Seat ruling 12-17 (aegis B): the endpoint word itself is not a literal (a variable, a substitution, a splat): the call may be the pull list, so it is unread, not "no create".
  const freeWord = args.find((a, i) => !a.raw.startsWith('-') && !valueFlag(args[i - 1]?.lit));
  // Review of 79f86beb2, critic 1 (`.../issues/$N/comments`): a call whose endpoint text names another call and which can send no head opens nothing.
  if (freeWord?.lit === null && namesOtherCall(freeWord.raw) && sendsNoHead(args, freeWord)) return null;
  if ((freeWord === undefined || freeWord.lit === null) && (post || field || args.some((a) => a.lit === null && a !== freeWord && !a.raw.startsWith('"')))) {
    return { read: BAD(NOT_LITERAL_WORD), cwdBefore, text };
  }
  const endpoint = args.find((a, i) => a.lit !== null && !a.lit.startsWith('-') && !valueFlag(args[i - 1]?.lit));
  if (!endpoint || !API_PULLS_PATH.test(endpoint.lit as string)) return null;
  if (!post && !(field && !anyMethod)) return null;
  const lits: string[] = [];
  for (const a of args) {
    if (a.lit !== null) { lits.push(a.lit); continue; }
    const key = /^((?:-[fF]|--(?:raw-field|field)=)?([A-Za-z_]+))="/.exec(a.raw);
    if (key && SAFE_API_KEY.has(key[2])) { lits.push(`${key[1]}=x`); continue; }
    return { read: BAD(NOT_LITERAL_WORD), cwdBefore, text };
  }
  return { read: apiCreateOfWords(lits), cwdBefore, text };
}
/** Every create call of the parse (every dialect it holds), nested payloads included. */
export function astCreates(parsed: Deps['parsed']): AstCreate[] {
  if (!parsed) return [];
  return Object.values(parsed.byDialect).flatMap((r) => (r ? r.calls : [])).flatMap((c) => { const m = createCallOf(c); return m ? [m] : []; });
}
const squashed = (t: string): string => t.replace(/[\s"'\\`]/g, '');

/**
 * Port step 3. The create shapes of the hand reader keep their folder, repo text and tail; the parser decides the head and base (`read`).
 * Each hand-read create is paired with the parser's create whose words it holds (quotes and blanks deleted on both sides). When every
 * create pairs one to one, each shape takes its parser read. Any other count or match leaves the hand reads alone and adds every parser
 * create as one more shape in the cwd and every cd before it (loose): the union of two readers only denies more.
 */
function withAstCreates(shapes: Shape[], parsed: Deps['parsed'], pwsh: boolean): Shape[] {
  if (!parsed || Object.values(parsed.byDialect).some((r) => r === undefined || r.errors.length > 0)) return shapes;
  const found = astCreates(parsed);
  if (found.length === 0) return shapes;
  const tails = [...new Set(shapes.filter((s) => s.kind === 'create').map((s) => squashed(s.tail ?? s.text ?? '')))];
  const pairs = tails.map((t) => found.filter((f) => t.includes(squashed(f.text))));
  const paired = tails.length === found.length && pairs.every((p) => p.length === 1) && new Set(pairs.map((p) => p[0])).size === found.length;
  if (paired) {
    const byTail = new Map(tails.map((t, i) => [t, pairs[i][0].read]));
    return shapes.map((s) => (s.kind === 'create' ? { ...s, read: byTail.get(squashed(s.tail ?? s.text ?? '')) } : s));
  }
  const extra: Shape[] = found.map((f) => {
    const cds = f.cwdBefore.filter((c): c is string => c !== null);
    const masked = maskQuoted(f.text, pwsh ? 'PowerShell' : 'Bash');
    return { kind: 'create', pr: null, at: { cds, unknown: f.cwdBefore.includes(null), loose: cds.length > 0 || f.cwdBefore.includes(null) }, text: f.text, mtext: masked, ftext: f.text, fmtext: masked, prior: NO_PRIOR, tail: f.text, pwsh, read: f.read };
  });
  return [...shapes, ...extra];
}

// ---------- PR C2a: the land script and the in-segment parser shapes (union only, the hand reader still runs) ----------

/** One call of the parse that names the land script: its text, the PR and the sha read from that call's words alone, and the folders before it. */
interface AstLandCall { text: string; pr: string | null; sha: string | null; cwdBefore: (string | null)[] }
/**
 * The land calls of the parse. A call counts when its own words (or its stdin) name the land script: the script itself, a shell program that runs it, a
 * call operator, a substitution inside a print. `exempt` is the exemption of the hand reader, passed in by shapesOf: a text that only prints or reads text, or
 * only appends a document line, with no PR number anywhere, is a mention. The caller decides it with the same functions as before (isTextOnlyCommand, doc append).
 */
function astLandCalls(parsed: Deps['parsed'], raw: string, exempt: boolean, gate: string): AstLandCall[] {
  // gate: the text with inert quoted strings blanked (a commit message or an echo that only names the script is a mention, as in the hand reader).
  if (!parsed || exempt || !LAND_SCRIPT_RE.test(raw) || !LAND_SCRIPT_RE.test(gate)) return [];
  const out: AstLandCall[] = [];
  for (const c of Object.values(parsed.byDialect).flatMap((r) => (r ? r.calls : []))) {
    const text = [...c.words.map((w) => w.raw), ...(c.stdin?.lit ? [c.stdin.lit] : [])].join(' ');
    if (!LAND_SCRIPT_RE.test(text) || CLEANUP_RE.test(text)) continue;
    out.push({ text, pr: lastArg(text, LAND_PR_RE), sha: SHA_RE.exec(text)?.[1]?.toLowerCase() ?? null, cwdBefore: c.cwdBefore ?? [] });
  }
  // The text names the script but no call does (a path held in a variable, an Invoke-Expression, a pipe into a shell): one loose land call reads the whole text.
  if (out.length === 0 && !CLEANUP_RE.test(raw)) out.push({ text: raw, pr: lastArg(raw, LAND_PR_RE), sha: SHA_RE.exec(raw)?.[1]?.toLowerCase() ?? null, cwdBefore: [] });
  return out;
}
/** The land shapes of the parse, placed by the folders the parser saw before each call. A shape the hand reader already has (same PR, same sha) is dropped by the caller. */
function astLandShapes(parsed: Deps['parsed'], raw: string, exempt: boolean, gate: string, pwsh: boolean): Shape[] {
  return astLandCalls(parsed, raw, exempt, gate).map((l) => {
    const cds = l.cwdBefore.filter((c): c is string => c !== null);
    const masked = maskQuoted(l.text, pwsh ? 'PowerShell' : 'Bash');
    return { kind: 'land', pr: l.pr, sha: l.sha, at: { cds, unknown: l.cwdBefore.includes(null), loose: cds.length > 0 || l.cwdBefore.includes(null) }, text: l.text, mtext: masked, ftext: l.text, fmtext: masked, prior: NO_PRIOR, pwsh };
  });
}
/**
 * The calls of the parse as segment-level facts, for the astOnly path: a hand segment that holds one of these (compared with quotes, blanks and backslashes
 * deleted) takes the parser's land, merge or create read in place of the hand regexes, and keeps its own folder, own command and earlier GH_REPO.
 */
interface AstItem { sq: string; create?: true; read?: CreateRead; shape?: Shape }
/** Programs that only print, search or read text (Dave's tap M6b: words of a merge in a grep, rg or echo are data). None runs an argument as a command. */
const DATA_READERS = new Set(['echo', 'printf', 'write-host', 'write-output', 'grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'select-string', 'sls', 'get-content', 'gc']);
/** Every call of the clean parse is a bare data reader and nothing is redirected to a file: the text names words but runs nothing. */
function onlyDataReaders(parsed: NonNullable<Deps['parsed']>): boolean {
  const rs = Object.values(parsed.byDialect).filter((r): r is ParseResult => r !== undefined);
  return rs.length > 0 && rs.every((r) => r.ok && r.errors.length === 0 && r.calls.length > 0 && !hasBareRedirect(parsed.text, r)
    && r.calls.every((c) => c.assigns.length === 0 && c.words[0]?.lit != null && c.words[0].lit === c.words[0].raw && DATA_READERS.has(c.words[0].lit.toLowerCase())));
}
function astItemsOf(parsed: Deps['parsed'], raw: string, exempt: boolean, text: string): AstItem[] {
  if (!parsed) return [];
  const foundMerges = astMerges(parsed);
  const foundCreates = astCreates(parsed);
  const merges = foundMerges.map((m): AstItem => ({ sq: squashed(m.text), shape: { kind: 'merge', pr: m.pr, sha: m.sha, ...(m.shaBad ? { shaBad: true as const } : {}) } }));
  const creates = foundCreates.map((c): AstItem => ({ sq: squashed(c.text), create: true, read: c.read }));
  const lands = astLandCalls(parsed, raw, exempt, text).map((l): AstItem => ({ sq: squashed(l.text), shape: { kind: 'land', pr: l.pr, sha: l.sha } }));
  // Raw backstop (F6): a merge or create the parse did not show as a gh call (a wrapper such as env or time, a word split over lines, a payload that did not parse)
  // is judged as a call whose head cannot be read. The text is the one with inert quoted strings blanked. Words of a merge in a data reader (grep, rg, echo) are data (M6b);
  // words of a create, and any gh api merge, are not.
  const extra: AstItem[] = [];
  const mergeWords = [...text.matchAll(/\bgh\s+pr\s+merge\b[^|;&\n]*/gi)];
  if (mergeWords.length > foundMerges.length && !onlyDataReaders(parsed)) {
    for (const m of mergeWords.slice(foundMerges.length)) extra.push({ sq: squashed(m[0]), shape: { kind: 'merge', pr: lastArg(m[0], /(?:^|\s)["']?(\d+)(?=\s|["']|$)/), ...UNREAD_HEAD } });
  }
  const api = MERGE_API_RE.exec(text);
  if (api && !GET_RE.test(api[0]) && rawWrites('gh', rawTail(text.slice(api.index))) && !foundMerges.some((m) => m.pr === api[1])) extra.push({ sq: squashed(api[0]), shape: { kind: 'merge', pr: api[1], ...UNREAD_HEAD } });
  const createWords = [...text.matchAll(/\bgh\s+pr\s+(?:create|new)\b[^|;&\n]*/gi)];
  for (const c of createWords.slice(foundCreates.length)) extra.push({ sq: squashed(c[0]), create: true, read: BAD('a wrapper program, a split word or a payload runs gh, so its head and base cannot be read') });
  return [...merges, ...creates, ...lands, ...extra].filter((i) => i.sq !== '');
}

// ---------- PR B step 4: a doc append read from the parse (PB-7, note 03 section 1 items 3 and 4) ----------

const DOC_APPEND_CMDS = new Set(['add-content', 'set-content', 'ac', 'sc']);
const DOC_TARGET_EXT = /\.(?:md|txt|log)$/i;
/** A dash lookalike, a smart quote, NUL, a vertical tab, a form feed, NEL or a Unicode line break: a reader of another family may split or quote differently. */
const DOC_ODD_CHAR = /[\u2013-\u2015\u2018-\u201F\0\v\f\x85\u2028\u2029]/u;

/** True when a < or > stands outside every quoted string and heredoc or here-string body of the parse (a redirect, or a here-string opener the parser did not span). */
function hasBareRedirect(text: string, r: ParseResult): boolean {
  const inside = (i: number): boolean => [...r.quoted, ...r.bodies].some(([from, to]) => i >= from && i < to);
  for (let i = 0; i < text.length; i++) if ((text[i] === '>' || text[i] === '<') && !inside(i)) return true;
  return false;
}
/** One literal target: .md, .txt or .log; no glob, no list, no .. segment, a colon only as a drive letter. A target set by one literal assignment counts (the parser resolves it). */
function docTargetOk(w: Call['words'][number] | undefined): boolean {
  const t = w?.lit;
  if (t == null || t !== t.trim() || !DOC_TARGET_EXT.test(t) || /[*?[\],]/.test(t)) return false;
  if (t.replace(/^[A-Za-z]:(?=[\\/])/, '').includes(':')) return false;
  return !t.split(/[\\/]/).includes('..');
}
/** One Add-Content-like call: a literal target and ONE literal value; nothing else. The value never comes from a variable. */
function docAppendCall(c: Call): boolean {
  if (c.depth !== 0 || c.level !== 0 || c.nested || c.func || c.place.pipe || c.place.background) return false;
  if (!DOC_APPEND_CMDS.has((c.words[0]?.lit ?? '').toLowerCase())) return false;
  let target: Call['words'][number] | undefined;
  let value: Call['words'][number] | undefined;
  const args = c.words.slice(1);
  for (let i = 0; i < args.length; i++) {
    const l = args[i].lit;
    if (l === null) { if (target === undefined) target = args[i]; else if (value === undefined) value = args[i]; else return false; continue; }
    if (/^-(?:literalpath|path)$/i.test(l)) { if (target !== undefined || i + 1 >= args.length) return false; target = args[++i]; continue; }
    if (/^-value$/i.test(l)) { if (value !== undefined || i + 1 >= args.length) return false; value = args[++i]; continue; }
    if (l.startsWith('-')) return false;
    if (target === undefined) target = args[i]; else if (value === undefined) value = args[i]; else return false;
  }
  return docTargetOk(target) && value !== undefined && value.lit !== null && value.viaVar === undefined;
}
/**
 * The whole command is PowerShell and only appends literal text to literal document files: it runs nothing, so a guarded word in the text is
 * a mention. Read from the parse (every call is an append; no redirect outside a string). The caller still keeps a PR number in the raw text
 * as a land shape. Replaces the anchored regex (isDocAppend), which stays as a fallback until the hand reader is deleted.
 */
export function docAppendByAst(parsed: Deps['parsed'], tool: string | undefined, raw: string): boolean {
  if (tool !== 'PowerShell' || !parsed || DOC_ODD_CHAR.test(raw)) return false;
  const dialects = Object.keys(parsed.byDialect);
  const r = parsed.byDialect.pwsh;
  if (dialects.length !== 1 || !r || r.errors.length > 0 || r.calls.length === 0) return false;
  return !hasBareRedirect(parsed.text, r) && r.calls.every(docAppendCall);
}

// ---------- PR B port step 4: Ask B, a script runner whose code names a guarded call (Dave R1, note 63 section 5) ----------

/**
 * The programs that run code from text. One list: scriptRunnerDenies, the raw-text reads and the corpus count read it (PR C1, seat ruling 12:5x CST 11-25).
 * No list of option spellings: a call of one of these whose argument text (or stdin) names a guarded call is denied, whatever the option is (V7.6).
 */
export const SCRIPT_RUNNERS = new Set(['node', 'nodejs', 'python', 'python3', 'py', 'deno', 'bun', 'ruby', 'perl', 'tsx', 'ts-node', 'php']);
/**
 * A full guarded call, after quotes, commas and brackets are turned into blanks (so spawnSync('gh', ['pr', 'create']) reads as gh pr create).
 * Item 11 (seat word 15:1x CST 11-25): any words between `git` and `push` that are not a step end (; & | newline) count as options, with a value or without
 * (git --no-pager push, git --git-dir=x push, git -C x -c k=v push). No list of option names (V7.6). Accepted over-deny: `git log --grep push` in a text that
 * does not parse, or in inline code. It only adds denies, on the parse-error, inner-text and script-runner paths.
 * Item 11e (Dave's choice on CodeRabbit CLI run 2, V7.6, 16:0x CST 11-25): the git alternative is the UNION of three patterns, so it never denies less than main:
 * (1) the pattern of main (options that carry a value), (2) the item 11 pattern (any words that are not a step end), (3) `git`, then `push` later on the same
 * line (any character but a newline). (3) matches a separator inside a quoted option value (git -c 'a;b' push), which (2) cannot. (2) keeps its \s, so `git` on
 * one line and `push` at the start of the next still match: an accepted over-deny (fail closed).
 */
const GUARDED_TEXT = /\bgit\s+(?:-\S+\s+\S+\s+)*push\b|\bgit\s+(?:[^;&|\n]*\s)?push\b|\bgit\b[^\n]*\bpush\b|\bgh\s+pr\s+(?:create|new|merge)\b|\bgh\s+api\b[^\n]*\/(?:pulls|merge)\b|\bland-pr\.ps1\b/i;
const SCRIPT_RUNNER_WHY = 'this runs code inline (node -e, python -c or a heredoc) whose text names a guarded call (a push, a create or a merge). This gate does not read JavaScript or Python, so it cannot tell whether the code runs the call or only holds the text (Dave R1). Put the code in a script file and run the file (node scripts/<name>.mjs), or take the guarded text out of the code.';

const SCRIPT_RUNNER_WORD = new RegExp(`\\b(?:${[...SCRIPT_RUNNERS].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i');
const blankQuotes = (t: string): string => t.replace(/['"`,[\]()]/g, ' ');

/**
 * Every call of a script runner whose argument text or stdin holds a guarded call. The deny never depends on what the code does, or on the option that hands it over.
 * A dialect that did not parse has no calls to read (CodeRabbit CLI run 1 finding 1): the raw text then decides, a runner word and a guarded call in it give the same deny.
 */
export function scriptRunnerDenies(parsed: Deps['parsed']): Deny[] {
  if (!parsed) return [];
  for (const r of Object.values(parsed.byDialect)) {
    if (r && (!r.ok || r.errors.length > 0)) {
      const t = blankQuotes(parsed.text);
      if (SCRIPT_RUNNER_WORD.test(t) && GUARDED_TEXT.test(t)) return [deny('script-runner', SCRIPT_RUNNER_WHY)];
    }
    for (const c of r ? r.calls : []) {
      if (!SCRIPT_RUNNERS.has(progName(c.words[0]?.lit) ?? '')) continue;
      const code = blankQuotes([...c.words.slice(1).map((a) => a.lit ?? a.raw), c.stdin?.lit ?? ''].join(' '));
      if (GUARDED_TEXT.test(code)) return [deny('script-runner', SCRIPT_RUNNER_WHY)];
    }
  }
  return [];
}

/*
 * Item 11b and 11c (a skip of the deny for a call of an existing script file) were built and DROPPED on Dave's choice (V7.6 stop rule, 15:5x CST 11-25): the seat's
 * read found an option value that stood for the script, and CodeRabbit CLI run 1 found deno eval with a file named eval. Two deny-to-allow holes of one kind in one guard.
 * The deny stays as in C1: a runner call with a guarded call in its text is denied, whatever its first word is. A lane note or message that names a push goes by a file or SendMessage.
 */

/** PR C1 (B2): the parse ended late or threw, so there are no calls. The raw text decides, as in a dialect that did not parse. */
export function scriptRunnerLateDenies(text: string | undefined): Deny[] {
  if (text === undefined) return [];
  const t = blankQuotes(text);
  return SCRIPT_RUNNER_WORD.test(t) && GUARDED_TEXT.test(t) ? [deny('script-runner', SCRIPT_RUNNER_WHY)] : [];
}

// ---------- PR C1 (F1): a text that does not parse and holds a guarded call ----------

const PARSE_ERROR_WHY = 'this text does not parse as shell (an unclosed quote, brace or parenthesis, or a stray ;; or &&), and it holds a guarded call (a push, a create or a merge), so this gate cannot tell which call runs or where. Fix the syntax and run it again.';
/**
 * The shell programs whose string argument is a second shell text, and the dialect that text is read in. Every string argument that names a guarded call is
 * parsed, not only the -c or -Command payload: a script-file argument (bash scripts/x.sh 'git push ... )') that does not parse is parse-error too. This is the
 * broad choice (seat ruling, V7.6: fail closed on parse doubt; the 7-day corpus has no such text). Row F1-7.
 */
const SHELL_PROGRAMS: Record<string, 'bash' | 'pwsh'> = { bash: 'bash', sh: 'bash', dash: 'bash', zsh: 'bash', pwsh: 'pwsh', powershell: 'pwsh' };

/**
 * F1: the text parses in no dialect it was read in (a Bash or PowerShell tool has one dialect; Desktop Commander has two, so one valid dialect is enough),
 * or a shell program inside it (bash -c '...', pwsh -Command "...") holds a text that does not parse, and the text names a guarded call.
 * Only adds a deny: the hand reader still decides everything else.
 */
export function parseErrorDenies(parsed: Deps['parsed']): Deny[] {
  if (!parsed) return [];
  const results = Object.values(parsed.byDialect).filter((r): r is ParseResult => r !== undefined);
  if (results.length === 0) return [];
  const failed = results.every((r) => !r.ok || r.errors.length > 0);
  if (!failed && parsed.innerBad !== true) return [];
  return GUARDED_TEXT.test(blankQuotes(parsed.text)) ? [deny('parse-error', PARSE_ERROR_WHY)] : [];
}

/** True when a shell program of the text has a string argument that names a guarded call and does not parse as that shell. Part of the parse budget. */
async function innerTextBad(byDialect: NonNullable<Deps['parsed']>['byDialect'], opts: ParseOpts | undefined): Promise<boolean> {
  for (const r of Object.values(byDialect)) {
    for (const c of r ? r.calls : []) {
      const dialect = SHELL_PROGRAMS[progName(c.words[0]?.lit) ?? ''];
      if (!dialect) continue;
      for (const a of c.words.slice(1)) {
        if (!a.lit || !GUARDED_TEXT.test(blankQuotes(a.lit))) continue;
        const inner = await parseCalls(a.lit, dialect, opts);
        if (!inner.ok || inner.errors.length > 0) return true;
      }
    }
  }
  return false;
}

// ---------- the push shape ----------

// A wrapper may sit before git: env (with options and assignments), nice, timeout (with a duration), xargs, setsid, sudo (with options). The push is the same push.
// It is part of the lead-in (group 1), like the shared CALL_START words. Regex only. sh -c '...' stays a known gap.
const WRAPPERS = String.raw`(?:env(?:\s+(?:-[uCS]\s+\S+|-\S+|\w+=\S*))*|nice(?:\s+-\S+(?:\s+\d+)?)*|timeout(?:\s+-\S+(?:\s+[A-Z0-9]+)?)*\s+[\d.]+[smhd]?|xargs(?:\s+-\S+(?:\s+(?:\d+|\{\}))?)*|setsid(?:\s+-\S+)*|sudo(?:\s+-\S+(?:\s+\w+)?)*)\s+`;
const PUSH_GIT = new RegExp(String.raw`(${CALL_START}(?:${WRAPPERS})*)(${PATH_PREFIX}git(?:\.exe)?|"\s*"|'\s*')(${GLOBAL_OPT})(\s+push)(?=\s|$)`, 'g');
const PUSH_WRAPPERS = 'git-(?:safe|for)';
/** A PowerShell parameter may be shortened to its first letters (unique prefix) and ignores case. */
const abbr = (name: string, min: number): string => name.slice(0, min) + [...name.slice(min)].reduceRight((acc, ch) => `(?:${ch}${acc})?`, '');
// git-for.ps1 has its own parameters before the git arguments: `git-for.ps1 -UseGitSafe -Remote fork push fork b`, `-Path <dir> push ...`.
// -Path is the directory git runs in, like git -C.
const GIT_FOR_OPTS = String.raw`-(?:${abbr('Path', 2)}|${abbr('Remote', 1)})(?::|\s+)${VAL}|-(?:${abbr('WhichAccount', 2)}|${abbr('UseGitSafe', 1)})(?=\s)|`;
const PUSH_SAFE = safeCallRe('push', PUSH_WRAPPERS, GIT_FOR_OPTS, 'gi');
/** Where the arguments of a push end in the masked view: a segment break, or the ) or } that closes a group. */
const ARGS_END_RE = /[;&|\r\n)}]/;
const DIR_OPT_RE = new RegExp(String.raw`(?:^|\s)-C\s+(${VAL})`, 'g');
const PATH_OPT_RE = new RegExp(String.raw`(?:^|\s)-${abbr('Path', 2)}(?::|\s+)(${VAL})`, 'gi');
const MOVE_OPT_RE = /(?:^|\s)--(?:git-dir|work-tree)(?:=|\s)/;
const REDIRECT_RE = /(?:^|\s)\d*[<>]+\S*/g;
/** Options that take the next word as their value (or `--opt=value`, handled by the `--` branch). */
const VALUE_OPTS = new Set(['--repo', '--receive-pack', '--exec', '--push-option', '-o']);
const FORCE_LONG = /^--(?:force(?:-with-lease|-if-includes)?|mirror|all|branches|tags|delete|prune)(?:=.*)?$/;

/**
 * `lead`: the text before the executable (a separator, then/do/else, `& `, an env prefix, a wrapper). `token`: the executable as written.
 * `squashed`: read from the quotes-deleted view (pushCallsIn), whose text is not what the shell runs: it never earns the strict allow.
 */
interface RawPush { opts: string; args: string; cds: string[]; loose: boolean; unknown: boolean; lead: string; token: string; squashed: boolean }

/**
 * The push calls of one view. `masked` and `raw` have the same length. `atStart`: the call must open the text (the squashed view).
 * `before`: the cd targets that come before the text (the squashed view is one segment; the segments before it hold the cds).
 */
type CallKinds = [RegExp, (token: string) => boolean][];
const PUSH_KINDS: CallKinds = [[PUSH_GIT, isGitToken], [PUSH_SAFE, (t) => isSafeToken(t, PUSH_WRAPPERS)]];
function pushCallsOf(masked: string, raw: string, atStart: boolean, before: Where = { cds: [], unknown: false, loose: false }, cutView: string = masked, kinds: CallKinds = PUSH_KINDS, relax = false): RawPush[] {
  const calls: RawPush[] = [];
  for (const [re, valid] of kinds) {
    for (const m of masked.matchAll(re)) {
      const tokenStart = m.index! + m[1].length;
      if (!valid(raw.slice(tokenStart, tokenStart + m[2].length))) continue;
      if (atStart && masked.slice(0, m.index!).trim() !== '') continue;
      const optsStart = tokenStart + m[2].length;
      const end = m.index! + m[0].length;
      const cut = cutView.slice(end).search(ARGS_END_RE);
      const own = cdsBefore(masked.slice(0, tokenStart), raw.slice(0, tokenStart), relax);
      calls.push({
        opts: raw.slice(optsStart, optsStart + m[3].length), args: raw.slice(end, cut < 0 ? raw.length : end + cut),
        cds: [...before.cds, ...own.cds], loose: before.loose || own.loose, unknown: before.unknown || own.unknown,
        lead: raw.slice(m.index!, tokenStart), token: raw.slice(tokenStart, optsStart), squashed: atStart,
      });
    }
  }
  return calls;
}

// ---------- heredoc and here-string bodies (reviewer-2 round, item 1) ----------
//
// A message body with one unpaired quote (Don't, 27") made maskQuoted pair it with a later quote and mask the push after it. blankBodies
// blanks the body of a bash heredoc or a PowerShell here-string first (same length, line ends kept), only when the body is data: the
// segment starts with git or gh and the opener is outside its quotes, or is the body of a cat that is a whole open $( ) in it
// (opensData); no pipe follows the opener on its line; a closing line ends it (the first line that is the delimiter; a here-string close with blanks before it is refused), and nothing in it
// runs (an unquoted delimiter or @" with $( or a backtick in the body is refused). Anything else stays as it is, and hiddenPieces (item 1a)
// judges it. writesStoreText reads the text before the blank: a heredoc body is how a store write is spelled.

/** A bash heredoc opener (not <<<): <<WORD, <<-WORD, <<'WORD', <<"WORD", <<\WORD. */
const HEREDOC_OPEN = /(?<!<)<<(?!<)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|(\\?)([A-Za-z_][\w.-]*))/g;
/** A PowerShell here-string opener: @' or @" at the end of its line. */
const HERESTRING_OPEN = /@(['"])[ \t]*\r?\n/g;
/** The commands whose heredoc or here-string is data, never run: the first word of the segment. cat only inside its $( ). */
const DATA_CMD = /^(?:[^\s;&|()`'"]*[\\/])?(?:git|gh)(?:\.exe)?$/i;
const INNER_CAT = /^cat$/;
const RUNS_IN_BODY = /\$\(|`/;
const blankChars = (s: string): string => s.replace(/[^\r\n]/g, ' ');
const firstWord = (t: string): string => t.trim().split(/\s+/)[0] ?? '';
type QuoteTool = 'Bash' | 'PowerShell';
/** The text with every quoted span of the shell's reading (maskQuoted pairing) blanked, marks included, and escapes blanked. */
function outsideQuotes(t: string, tool: QuoteTool): string {
  let rest = t;
  for (const [s, e] of quotedSpans(t, tool)) rest = rest.slice(0, s) + ' '.repeat(e - s) + rest.slice(e);
  return rest.replace(tool === 'PowerShell' ? /`[\s\S]/g : /\\[\s\S]/g, '  ');
}
/** True when a quote mark of `t` has no pair in the shell's reading (a string still open at its end, or a stray mark). */
const quoteLeft = (t: string, tool: QuoteTool): boolean => /["']/.test(outsideQuotes(t, tool));

/**
 * True when the opener at `at` is data: the segment (cut at a line end, ; & or |) starts with git or gh, and the opener is either
 * outside every quoted span of the text before it (reviewer-2 minor 1: the spans, not a count of marks), or the body of a cat that is
 * the whole of an open $( in it (git commit -m "$(cat <<'EOF'), with no open quote before that $( but its own ".
 * eval "$(cat <<EOF", bash -c, cat <<EOF | bash and a here-string in a variable are refused (their body runs).
 */
function opensData(text: string, at: number, tool: QuoteTool): boolean {
  const lead = text.slice(0, at);
  // F1 (seat delta read): the segment start, its first word and its $( are read on the lead with every quoted span blanked (same
  // length), so a ; & | or line end inside a quoted word ('x; git y') starts no segment.
  const bare = outsideQuotes(lead, tool);
  const segStart = Math.max(...['\n', ';', '&', '|'].map((c) => bare.lastIndexOf(c))) + 1;
  const seg = bare.slice(segStart);
  if (!DATA_CMD.test(firstWord(seg))) return false;
  const sub = seg.lastIndexOf('$(');
  if (sub < 0 || seg.includes(')', sub)) return !quoteLeft(lead, tool);
  const inner = seg.slice(sub + 2);
  return INNER_CAT.test(firstWord(inner)) && !quoteLeft(lead.slice(0, segStart + sub).replace(/"$/, ''), tool) && !quoteLeft(inner, tool);
}
/** The start of the first line at or after `from` that `ends` accepts, or -1. */
function closingLine(text: string, from: number, ends: (line: string) => boolean): number {
  for (let pos = from; pos <= text.length;) {
    const eol = text.indexOf('\n', pos);
    if (ends(text.slice(pos, eol < 0 ? text.length : eol).replace(/\r$/, ''))) return pos;
    if (eol < 0) return -1;
    pos = eol + 1;
  }
  return -1;
}
function blankHeredocs(text: string): string {
  let out = text;
  let next = 0;
  for (const m of text.matchAll(HEREDOC_OPEN)) {
    if (m.index! < next) continue;
    const nl = text.indexOf('\n', m.index! + m[0].length);
    if (nl < 0) break;
    const start = Math.max(nl + 1, next);
    const delim = m[2] ?? m[3] ?? m[5];
    const end = closingLine(text, start, (line) => (m[1] === '-' ? line.replace(/^\t+/, '') : line) === delim);
    if (end < 0) break; // no closing line: the shell reads the rest as the body; leave it to hiddenPieces
    const quoted = m[5] === undefined || m[4] === '\\';
    // Refused: a pipe after the opener on its line (the body goes on to another command); a line that ends with a backslash or holds an
    // open quote after the opener (reviewer-2 major 2: bash starts the body after the LOGICAL line, so the next lines are commands).
    const rest = text.slice(m.index! + m[0].length, nl).replace(/\r$/, '');
    const plainLine = !rest.includes('|') && !rest.endsWith('\\') && !quoteLeft(rest, 'Bash');
    if (plainLine && opensData(out, m.index!, 'Bash') && (quoted || !RUNS_IN_BODY.test(text.slice(start, end)))) out = out.slice(0, start) + blankChars(text.slice(start, end)) + out.slice(end);
    const eol = text.indexOf('\n', end);
    next = eol < 0 ? text.length : eol + 1;
  }
  return out;
}
function blankHereStrings(text: string): string {
  let out = text;
  let next = 0;
  for (const m of text.matchAll(HERESTRING_OPEN)) {
    if (m.index! < next) continue;
    const start = m.index! + m[0].length;
    const end = closingLine(text, start, (line) => line.trimStart().startsWith(`${m[1]}@`));
    if (end < 0) break;
    const closedAtStart = text.startsWith(`${m[1]}@`, end);
    const body = text.slice(start, end);
    if (closedAtStart && opensData(out, m.index!, 'PowerShell') && (m[1] === "'" || !RUNS_IN_BODY.test(body))) out = out.slice(0, start) + blankChars(body) + out.slice(end);
    next = end + 2;
  }
  return out;
}
/** Item 1b: the text with each data body blanked, by the shell of the tool. Desktop Commander may run each body line: no blank there. */
function blankBodies(text: string, tool: string | undefined): string {
  if (tool === 'Bash') return text.includes('<<') ? blankHeredocs(text) : text;
  if (tool === 'PowerShell') return text.includes('@') ? blankHereStrings(text) : text;
  return text;
}
/** The shell command of a call with its data bodies blanked: every reader of this file (each maskQuoted site) gets it through here. */
function readCommand(input: HookInput): ReturnType<typeof readShellCommand> {
  const cmd = readShellCommand(input);
  return cmd.kind === 'command' ? { ...cmd, text: blankBodies(cmd.text, cmd.tool) } : cmd;
}

/**
 * Reviewer-2 major 1: a # at a word start outside quotes opens a comment to the line end (Bash and PowerShell). Each comment is blanked
 * in turn from the left, and the spans are read again after each, so a quote inside a comment pairs with nothing. Only a comment with
 * no quote mark after its line is dropped (the comment at the end of a command).
 */
function dropComments(view: string, tool: QuoteTool): string {
  let out = view;
  for (let from = 0; ;) {
    const spans = quotedSpans(out, tool);
    const re = /(^|[\s;&|(])#[^\n]*/g;
    re.lastIndex = from;
    let hit: { at: number; end: number } | null = null;
    for (let m = re.exec(out); m !== null && hit === null; m = re.exec(out)) {
      const at = m.index + m[1].length;
      const end = m.index + m[0].length;
      // Only when no quote mark follows the comment line: a # line may be data (a heredoc body the blanker left), and its quote then
      // pairs with a later one in the readers' mask; kept, the unpaired test sees it (advisor review of this round).
      if (!spans.some(([s, e]) => at > s && at < e) && !/["']/.test(out.slice(end))) hit = { at, end };
    }
    if (hit === null) return out;
    out = out.slice(0, hit.at) + ' '.repeat(hit.end - hit.at) + out.slice(hit.end);
    from = hit.end;
  }
}
/**
 * Item 1a: when a quote is left with no pair in the tool's reading (comments dropped), the pieces of each quoted span that sit at a
 * command position in it (after ; & | ( or a line end inside the span; reviewer-2 blocker: never the span start, which is a word of the
 * text before). Such a quote can pair with the wrong one and mask a call: these pieces are the calls the mask may have hidden.
 */
function hiddenPieces(raw: string, tool?: string): string[] {
  const tools: QuoteTool[] = tool === 'Bash' || tool === 'PowerShell' ? [tool] : ['Bash', 'PowerShell'];
  return tools.flatMap((t) => {
    const view = dropComments(joinContinuations(raw, t === 'PowerShell' ? 'pwsh' : 'bash'), t);
    if (!quoteLeft(view, t)) return [];
    return quotedSpans(view, t).flatMap(([s, e]) => view.slice(s + 1, e - 1).split(/[;&|\r\n(]+/).slice(1));
  });
}
const RUNNER_WORD = /^(?:[^\s'"]*[\\/])?(?:git(?:\.exe)?|git-(?:safe|for)\.ps1)$/i;
/** A lead word before the program of a piece: a control word, a wrapper (as the header lists), its option or number, or VAR=. */
const LEAD_WORD = /^(?:then|do|else|\{|!|sudo|env|nice|nohup|time|timeout|xargs|setsid|-\S*|\d+[smhd]?|[A-Za-z_]\w*=\S*)$/;
/** The program word of a piece, after its lead words. */
const programOf = (p: string): string => p.trim().split(/\s+/).find((w) => !LEAD_WORD.test(w)) ?? '';
/** A hidden piece that is a git push call: git (or a git wrapper script) as its program, and the word push. */
const hiddenPush = (p: string): boolean => RUNNER_WORD.test(programOf(p)) && holdsGitPush(p);
/** A hidden piece that is a gh create or merge (gh pr create|new|merge, or gh api to a pulls or merge path). */
const hiddenGh = (p: string): boolean => {
  const t = squashMarks(p);
  return /^(?:[^\s]*[\\/])?gh(?:\.exe)?$/i.test(programOf(t)) && (/\bpr\s+(?:create|new|merge)\b/i.test(t) || /\bapi\b[\s\S]*\b(?:pulls|merge)\b/i.test(t));
};
/** Reviewer-2: the wide push words (--all, --tags, --prune, --branches; forceSpelled is the round 6 force list) and a :dst delete refspec. */
const wideSpelled = (s: string): boolean => squashMarks(s).split(/[\s;&|(){}<>]+/).some((w) => /^--(?:all|tags|prune|branches)$/i.test(w) || /^:[^:\s]/.test(w));
/** A hard push spelling in one segment or piece: force, delete, mirror, wide. */
const hardSpelled = (s: string): boolean => forceSpelled(s) || wideSpelled(s);

/** The quote marks of a view become segment breaks, same length. A call inside a quoted string then sits at a command position. */
const quotesToBreaks = (view: string): string => view.replace(/["']/g, ';');
/** The quote marks become spaces, same length. cmd.exe runs a quoted program name (`"git" push`), so that call has to stay one command. */
const quotesToSpaces = (view: string): string => view.replace(/["']/g, ' ');
/**
 * `cd "<path>"` at a command position, written with its double quotes as spaces, same length: the path is one plain word. cmd.exe pairs the double
 * quote and cds to the path. Only a path with no space and no %, $, backtick, ^, ( ), & | ; < > (nothing that expands or splits), ending the segment.
 * A single-quoted target stays a bare cd under the break view: cmd.exe reads 'A' as a folder name, so the shell may not move (unknown, denied).
 * A drive-letter target (D:\A) stays too: cd without /d changes the folder of drive D only, the current drive stays and the push runs where it was.
 * Only a relative path is read as a known folder.
 * Without this the quote-break view reads `cd "A" && git push` as a bare cd and denies a push whose folder the text names.
 */
const PLAIN_QUOTED_CD = /(^|[;&|\r\n(]\s*)((?:cd|chdir)\s+)"(?![A-Za-z]:)([^\s"'%$`^()&|;<>\r\n]+)"(?=\s*(?:$|[;&|\r\n)]))/gi;
const plainCdUnquoted = (view: string): string => {
  // cmd.exe reads ^ as an escape: any ^ keeps every quote as it is (fail closed).
  if (view.includes('^')) return view;
  return view.replace(PLAIN_QUOTED_CD, (match: string, lead: string, cd: string, path: string, offset: number) => {
    // A cd inside a double-quoted span of the text is no command for cmd.exe (an odd number of " before it): it stays a bare cd and is denied.
    const quotesBefore = (view.slice(0, offset).match(/"/g) ?? []).length;
    return quotesBefore % 2 === 0 ? `${lead}${cd} ${path} ` : match;
  });
};

/**
 * The push calls of a command: the bash view, the pwsh view, and each bash segment with its quotes deleted (`g"i"t push`, `git "push"`).
 * `cmdExe`: Desktop Commander may run cmd.exe. cmd.exe treats ' as a plain character and & as a command break, so
 * echo 'x & git push fork b & rem ' runs the push. Then a third reading (only when blanking changed the text) sees a call inside quotes.
 * The arguments of that call end at the first break in the real text (quotes kept). A double-quoted echo of a push is denied too (accepted over-deny).
 */
function pushCallsIn(raw: string, cmdExe = false, kinds: CallKinds = PUSH_KINDS, relax = false): RawPush[] {
  const bash = joinContinuations(raw, 'bash');
  const pwsh = joinContinuations(raw, 'pwsh');
  const maskedBash = maskQuoted(bash, 'Bash');
  const maskedPwshOnBash = maskQuoted(bash, 'PowerShell');
  const maskedPwsh = maskQuoted(pwsh, 'PowerShell');
  // `relax` (the PowerShell tool only, CLI run 1 finding on the card decision-gate-origin-repo-aware): the Bash tool has no Set-Location command, so
  // its text never earns the one-literal-Set-Location reading of whereAt; the cmd-wrapped views never do either.
  const calls = [...pushCallsOf(maskedBash, bash, false, undefined, maskedBash, kinds, relax), ...pushCallsOf(maskedPwsh, pwsh, false, undefined, maskedPwsh, kinds, relax)];
  if (cmdExe) {
    const cmdBash = plainCdUnquoted(bash);
    const cmdPwsh = plainCdUnquoted(pwsh);
    for (const view of [quotesToBreaks, quotesToSpaces]) {
      if (maskedBash !== bash) calls.push(...pushCallsOf(view(cmdBash), cmdBash, false, undefined, cmdBash, kinds));
      if (maskedPwsh !== pwsh) calls.push(...pushCallsOf(view(cmdPwsh), cmdPwsh, false, undefined, cmdPwsh, kinds));
    }
  }
  let from = 0;
  const breaks = [...maskedBash.matchAll(/[;&|\r\n]+/g)].map((m) => [m.index!, m.index! + m[0].length] as const);
  for (const [start, next] of [...breaks, [bash.length, bash.length] as const]) {
    const seg = bash.slice(from, start);
    // \" escapes in bash, not in PowerShell: each mask can hide a cd the other shows. Read the cds under both and keep each list that differs.
    const lists = [cdsBefore(maskedBash.slice(0, from), bash.slice(0, from)), cdsBefore(maskedPwshOnBash.slice(0, from), bash.slice(0, from))];
    from = next;
    const squashed = squashQuotes(seg);
    if (squashed === seg) continue;
    for (const before of distinctWheres(lists)) calls.push(...pushCallsOf(squashed, squashed, true, before, squashed, kinds));
  }
  return calls;
}

const REF_HEADS = /^refs\/heads\//;
/** --repo and --repo=<x> (and the abbreviation --rep) name the target of the push: the remote the gate reads is not it. */
const REPO_OPT = /^--repo?(?:=|$)/;

// Fix round 3 (fixer H): the strict positive allow-list of a covered push with no tap. Each rule is a positive match on the RAW text;
// no hand reading of what a shell would expand. Anything off the list takes the tap path (the critic's arms race ends here).
/** The only push options of a no-tap push (exact words, raw: a quoted or combined option is off the list). */
const STRICT_OPTS: ReadonlySet<string> = new Set(['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--porcelain', '--progress', '--no-progress']);
const STRICT_REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const STRICT_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/** A branch word that git reads as something else: a range, an empty path part, a lock file, a ref namespace, HEAD. */
const NOT_A_BRANCH = /\.\.|\/\/|\/$|\.lock$|^(?:refs|heads|tags|remotes)\/|^HEAD$/;
// Fix round 4 (fixer K, critic minor 7): the CONFIG_TEXT test (GIT_CONFIG_*, HOME= in the text) is gone. No row needed it: a lead-in
// fails strictCall and an earlier assignment segment fails steadyCommand, so each such push already takes the tap path.
/** A plain branch word of the allow-list (also the destination a bare push reads from @{push}). */
const strictBranch = (b: string): boolean => STRICT_BRANCH.test(b) && !NOT_A_BRANCH.test(b);

/**
 * The executable, matched positively: git or git.exe with a plain path, or git-safe.ps1 with a plain path, run directly or as
 * `pwsh|powershell [-NoProfile] -File <path>` (no other pwsh flag: -WorkingDirectory moves the push). No $, %, quote or backtick.
 */
const STRICT_TOKEN = /^(?:(?:[A-Za-z0-9._:/\\-]*[\\/])?git(?:\.exe)?|(?:(?:pwsh|powershell)(?:\.exe)?\s+(?:-NoProfile\s+)?-File\s+)?(?:[A-Za-z0-9._:/\\-]*[\\/])?git-safe\.ps1)$/i;
/**
 * The call itself: no lead-in but a separator, then/do/else or `& `; a STRICT_TOKEN executable; no global option but ONE -C (fix round
 * 5, F4: git applies each -C in order, so two of them are off the list).
 */
function strictCall(call: RawPush): boolean {
  const lead = call.lead.replace(/\b(?:then|do|else)\b/g, '').replace(/[\s;&|(){}]/g, '');
  const opts = call.opts.replace(DIR_OPT_RE, ' ').trim();
  return !call.squashed && lead === '' && opts === '' && [...call.opts.matchAll(DIR_OPT_RE)].length <= 1 && STRICT_TOKEN.test(call.token);
}
/** The positionals: none (a bare push), or exactly <remote> <branch>, each a plain word (raw: no quote, no @, no colon, no +). */
const strictPositionals = (raw: string[]): boolean => raw.length === 0 || (raw.length === 2 && STRICT_REMOTE.test(raw[0]) && strictBranch(raw[1]));

/** The words after `push`, raw (redirects dropped), and the same words with their quotes deleted. */
function argWordsOf(call: RawPush): { raws: string[]; tokens: string[] } {
  const raws = call.args.replace(REDIRECT_RE, ' ').split(/\s+/).filter((r) => squashQuotes(r) !== '');
  return { raws, tokens: raws.map(squashQuotes) };
}
/** Every -C (or git-for -Path) value of a call, in order. */
function callDirsOf(call: RawPush): string[] {
  const dirs = [...call.opts.matchAll(DIR_OPT_RE), ...call.opts.matchAll(PATH_OPT_RE)].sort((a, b) => a.index! - b.index!);
  // A -C value with a backslash stays raw: resolveDir unquotes it by the rules of the shell. squashQuotes deleted the backslashes of
  // C:\repo, so a PowerShell or quoted Bash path read as C:repo, a folder that does not exist (report of #0f5ea433; the BACKSLASH
  // difference of G4). Any other -C value is squashed as in base main 7a0e2f34 (fixer G: no other CCv3 difference).
  return dirs.map((m) => (m[1].includes('\\') ? m[1] : squashQuotes(m[1])));
}
/** The -C folder of a call as base main 7a0e2f34 read it: the last one wins (G4). Fix round 5 (F4) judges the chain too (chainDir). */
const callDirOf = (call: RawPush): string | null => callDirsOf(call).pop() ?? null;

/** Fix round 4 (fixer K, critic major 3): the long options that rewrite, remove or add many remote refs. Any prefix of one counts. */
/** The options that push every ref (--mirror) or every branch (--all). */
const WIDE_LONG = ['mirror', 'all'];
const UNSAFE_LONG = ['mirror', 'all', 'branches', 'tags', 'delete', 'prune', 'force', 'force-with-lease', 'force-if-includes'];
/** A -c key that changes what a push writes (push.*, remote.*, submodule.*): the repo config the gate reads is then not what git uses. */
const PUSH_KEY_RE = /^(?:push|remote|submodule)\./;
const C_OPT_RE = /(?:^|\s)-c\s+((?:[^\s"']|"[^"]*"|'[^']*')+)/g;
type AppFlags = Pick<PushShape, 'unsafeOpt' | 'wideOpt' | 'oBundle' | 'widerOpt' | 'noRecurse' | 'noFollowTags'>;

/** One long option, for the app flags: an unsafe prefix, recursion and tag following on or off. */
function readLongFlag(f: AppFlags, t: string): void {
  const eq = t.indexOf('=');
  const name = eq < 0 ? t.slice(2) : t.slice(2, eq);
  const value = eq < 0 ? null : t.slice(eq + 1).toLowerCase();
  if (UNSAFE_LONG.some((n) => n.startsWith(name))) f.unsafeOpt = true;
  // --mirror and --all (any unique prefix) push every ref or every branch: a hard deny in CCv3 (card prflow-push-blocks, seat 16:5x).
  if (name.length >= 2 && (WIDE_LONG.some((n) => n.startsWith(name)))) f.wideOpt = true;
  if (name === 'no-recurse-submodules') f.noRecurse = true;
  else if (name.length >= 4 && 'recurse-submodules'.startsWith(name)) {
    if (value === 'no' || value === 'check') f.noRecurse = true;
    else f.widerOpt ??= t;
  }
  if (name === 'no-follow-tags') f.noFollowTags = true;
  else if (name.length >= 3 && 'follow-tags'.startsWith(name)) f.widerOpt ??= t;
}

/**
 * The app-only flags of a push call (fix round 4, fixer K). The CCv3 reading (force, quiet, the positionals) is not changed: in a short
 * bundle git reads o as the push option and the rest of the word as its value, so only the letters before the o count here.
 */
function appFlagsOf(tokens: string[], opts: string): AppFlags {
  const f: AppFlags = { unsafeOpt: false, wideOpt: false, oBundle: false, widerOpt: null, noRecurse: false, noFollowTags: false };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--') break;
    if (!t.startsWith('-') || t === '-') continue;
    if (VALUE_OPTS.has(t)) { i++; continue; }
    if (t.startsWith('--')) readLongFlag(f, t);
    else if (/^-[A-Za-z0-9]+$/.test(t)) {
      const body = t.slice(1);
      const o = body.indexOf('o');
      if (o >= 0) f.oBundle = true;
      if (/[fd]/.test(o < 0 ? body : body.slice(0, o))) f.unsafeOpt = true;
    }
  }
  for (const m of opts.matchAll(C_OPT_RE)) {
    const key = squashQuotes(m[1]).split('=')[0].toLowerCase();
    if (PUSH_KEY_RE.test(key)) { f.widerOpt ??= `-c ${key}`; break; }
  }
  return f;
}

/** The shapes of one push call: one per refspec, or one with no refspec. A dry run or a help request has none. */
function pushShapesFrom(call: RawPush): Shape[] {
  const { raws, tokens } = argWordsOf(call);
  const cdirs = callDirsOf(call);
  const dir = cdirs[cdirs.length - 1] ?? null;
  const positional: string[] = [];
  const rawPositional: string[] = [];
  let force = false;
  let quiet = false; // --dry-run, -n, --help, -h
  let literal = false;
  let repoOpt = false;
  let plainOpts = true;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (literal || !t.startsWith('-') || t === '-') { positional.push(t); rawPositional.push(raws[i]); continue; }
    if (!STRICT_OPTS.has(raws[i])) plainOpts = false;
    if (t === '--') { literal = true; continue; }
    if (REPO_OPT.test(t)) repoOpt = true;
    if (VALUE_OPTS.has(t)) { i++; continue; }
    if (t.startsWith('--')) {
      if (FORCE_LONG.test(t)) force = true;
      if (t === '--dry-run' || t === '--help') quiet = true;
    } else if (/^-[A-Za-z0-9]+$/.test(t)) {
      if (/[fd]/.test(t)) force = true;
      if (/[nh]/.test(t)) quiet = true;
    }
  }
  if (quiet) return [];
  const [remote = null, ...specs] = positional;
  const plain = plainOpts && strictCall(call) && strictPositionals(rawPositional);
  const base = { remote, dir, cdirs, cds: call.cds, loose: call.loose, unknown: call.unknown, moved: MOVE_OPT_RE.test(` ${call.opts}`), plain, repoOpt, ...appFlagsOf(tokens, call.opts) };
  if (specs.length === 0) return [{ kind: 'push', pr: null, push: { ...base, branch: null, src: null, force, bare: true, oneSide: true } }];
  const out: Shape[] = [];
  for (let i = 0; i < specs.length; i++) {
    let spec = specs[i];
    let rewrite = force;
    if (spec === 'tag') { rewrite = true; i++; spec = specs[i] ?? 'tag'; } // `tag <name>` pushes refs/tags/<name>
    if (spec.startsWith('+')) { rewrite = true; spec = spec.slice(1); }
    const colon = spec.indexOf(':');
    const rawSrc = colon < 0 ? spec : spec.slice(0, colon);
    const rawDst = colon < 0 ? '' : spec.slice(colon + 1);
    if (colon >= 0 && rawSrc === '') rewrite = true; // `:dst` deletes dst
    if (/^refs\/tags\//.test(rawDst || rawSrc)) rewrite = true;
    const src = rawSrc.replace(REF_HEADS, '');
    const name = (rawDst || rawSrc).replace(REF_HEADS, '');
    // oneSide (app only): git maps a refspec with no colon or an empty side through remote.<r>.push (and push.default for a bare push).
    const oneSide = colon < 0 || rawSrc === '' || rawDst === '';
    out.push({ kind: 'push', pr: null, push: { ...base, branch: name === '' || name === 'HEAD' ? null : name, src: src === '' || src === 'HEAD' ? null : src, force: rewrite, bare: false, oneSide } });
  }
  return out;
}

/** Every push shape of a command, de-duplicated across the views. Exported for the shape count of the backslash tests (fixer E, item 7). */
export function pushShapesOf(raw: string, tool?: string): Shape[] {
  const out: Shape[] = [];
  const seen = new Map<string, PushShape>();
  // Fix round 3 (fixer H): text that sets git config anywhere in the command, or any segment that is not a cd, read-only git, a plain
  // commit or a push (a checkout, a tag, a git config, an add), keeps every push of it off the strict allow-list.
  // Fix round 5 (ruling A): a push stays on the list only when the WHOLE text is the strict reading (rawVerdict 'ok').
  const verdict = rawVerdict(raw, tool);
  const offList = verdict === null ? !steadyCommand(raw, tool === 'PowerShell' ? 'pwsh' : 'bash') : verdict.kind !== 'ok';
  for (const call of pushCallsIn(raw, mayRunUnderCmd(tool), PUSH_KINDS, tool === 'PowerShell')) {
    for (const shape of pushShapesFrom(call)) {
      const p = shape.push!;
      if (offList) p.plain = false;
      // The dir is compared with its quotes and backslashes deleted: the quotes-deleted reading of the same call (pushCallsIn) has lost the
      // backslashes of C:\repo, so its copy is dropped and the raw reading, which comes first, is judged.
      // `bare` is in the id: `git push up` and `git push up HEAD` update different branches in a covered folder (push.default=upstream).
      // Fix round 5 (F4): two or more -C values join the id, so `-C /a -C .` and `-C /b -C .` stay two shapes (one -C: the id of before).
      const chain = p.cdirs.length > 1 ? p.cdirs.map(squashQuotes).join('\0') : '';
      const id = [p.remote, p.branch, p.src, p.dir === null ? null : squashQuotes(p.dir), p.force, p.moved, p.loose, p.unknown, p.bare, p.cds.join('\0')].join('|') + (chain === '' ? '' : `|-C:${chain}`);
      const kept = seen.get(id);
      // `plain` and `repoOpt` are not in the id (the CCv3 shape count stays). A dropped copy passes them on, fail closed: a real reading
      // that is off the list takes the kept shape off it (AND); the squashed reading is not the text the shell runs, so it does not count
      // there (a quoted -C keeps a push on the list). Any reading that sees --repo marks it (OR).
      if (kept) {
        if (!call.squashed) kept.plain &&= p.plain;
        kept.repoOpt ||= p.repoOpt;
        // Fix round 4 (fixer K): a flag that denies is OR-merged and a flag that clears a deny is AND-merged, so the dropped copy of
        // `git push up topic && git push --mirr up topic` still denies.
        kept.unsafeOpt ||= p.unsafeOpt;
        kept.wideOpt ||= p.wideOpt;
        kept.oBundle ||= p.oBundle;
        kept.widerOpt ??= p.widerOpt;
        kept.oneSide ||= p.oneSide;
        kept.noRecurse &&= p.noRecurse;
        kept.noFollowTags &&= p.noFollowTags;
      } else { seen.set(id, p); out.push(shape); }
    }
  }
  return out;
}

// ---------- the verb rule (fix round 6, Dave 11-13 "Stop accidents, list the rest"; app folders only) ----------
//
// A push is judged by the VERB of each git call outside quotes (a git word anywhere outside quotes counts: fail closed), never by the
// word push anywhere in the text. Verb push: the strict reader. Another plain verb (add, commit, log, stash ...): no push, so a message,
// a grep pattern or an echo text that holds push is text. A verb that is not a plain word, or a shell -c, eval, cmd /c, pwsh -Command or
// $( ) payload with git and push: the tap path, read no further. A force spelling counts only in a segment with a push call or such a payload.

/** The raw text with the marks a shell strips from a word deleted: g"i"t, g\it, p''ush and `git push` read as git and push. */
const squashMarks = (t: string): string => t.replace(/["'\\^`]/g, '');
/** A word ends at a blank, a separator, a bracket, = (alias.x=push) or a redirect. */
const WORD_SPLIT = /[\s;&|(){}<>=,]+/;
const isPushWord = (w: string): boolean => /^push$/i.test(w) || /(?:^|[\\/])git-push(?:\.exe)?$/i.test(w);
/**
 * A git executable word outside quotes (git, git.exe, git-safe.ps1, git-for.ps1; group 1: git-push, whose verb is push), or a quoted
 * word whose raw text is one of them ("git", "C:\...\git.exe": checked by isRunner, as PUSH_GIT does).
 */
const GIT_WORD = /(?<![^\s;&|(){}`!])(?:(?:[^\s;&|(){}`'"]*[\\/])?(?:git(?:\.exe)?|git-(?:safe|for)\.ps1|(git-push(?:\.exe)?))|"[^"]*"|'[^']*')(?=\s|$)/gi;
const isRunner = (rs: string, g: RegExpMatchArray): boolean => {
  const raw = rs.slice(g.index!, g.index! + g[0].length);
  return !/^["']/.test(g[0]) || isGitToken(raw) || isSafeToken(raw, PUSH_WRAPPERS);
};
/** A global option (git, and git-for.ps1 -Path and -Remote) whose value is the next word. */
const VALUE_GLOBAL = /^(?:-C|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|-Pa(?:th?)?|-R(?:e(?:m(?:o(?:te?)?)?)?)?)$/i;
/** A verb that is no plain word: it holds a $, backtick, bracket, %, quote, backslash or glob. */
const ODD_VERB = /[$`{}()%"'\\*?[\]]/;
const WORDS = /(?:"[^"]*"|'[^']*'|[^\s"'])+/g;
/** A shell payload (sh -c, bash -lc, eval, cmd /c, pwsh -Command, Invoke-Expression) or a $( ) or backtick substitution that starts with git. */
const PAYLOAD = /\b(?:(?:ba|z|da|k)?sh(?:\.exe)?\s+(?:-\w+\s+)*-\w*c\b|eval\b|cmd(?:\.exe)?\s+(?:\/\w+\s+)*\/[ck]\b|(?:pwsh|powershell)(?:\.exe)?\s.*?-c(?:ommand)?\b|Invoke-Expression\b|iex\b)|(?:\$\(|`)\s*(?:[^\s;&|()`'"]*[\\/])?git(?:\.exe)?\s/i;
const holdsGitPush = (s: string): boolean => { const w = squashMarks(s).split(WORD_SPLIT); return w.some((x) => /(?:^|[\\/])git(?:\.exe)?$/i.test(x)) && w.some(isPushWord); };

/** Seat ruling c (11-13): the value of an inline -c alias.<n>=<value> holds the word push (git push or !git push). */
const aliasPushes = (w: string): boolean => { const t = squashMarks(w); return t.slice(t.indexOf('=') + 1).split(WORD_SPLIT).some(isPushWord); };
/**
 * The verb of one git word of a segment (`ms` masked, `rs` raw): push, odd (the tap path), odd-push (an inline alias whose value
 * holds push: the tap path, and a push segment for the force test), another plain verb, or none.
 */
function verbAt(ms: string, rs: string, g: RegExpMatchArray): 'push' | 'odd' | 'odd-push' | 'other' | null {
  if (g[1]) return 'push';
  const from = g.index! + g[0].length;
  const cut = ms.slice(from).search(ARGS_END_RE);
  const words = [...ms.slice(from, cut < 0 ? ms.length : from + cut).matchAll(WORDS)].map((w) => rs.slice(from + w.index!, from + w.index! + w[0].length));
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-')) return ODD_VERB.test(w) ? 'odd' : /^push$/i.test(w) ? 'push' : 'other';
    // -c alias.<x>=... defines a verb in the command itself: the tap path.
    if (w === '-c' && /^alias\./i.test(squashMarks(words[i + 1] ?? ''))) return aliasPushes(words[i + 1]) ? 'odd-push' : 'odd';
    if (w === '-c' || VALUE_GLOBAL.test(w)) i++;
  }
  return null;
}
/** The verb reading of a command: its push calls, whether any call or payload takes the tap path, and the segments a force word counts in. */
function verbsOf(raw: string, shell: 'bash' | 'pwsh'): { pushes: number; odd: boolean; segs: string[] } {
  const { view, masked } = viewOf(raw, shell);
  const read = { pushes: 0, odd: false, segs: [] as string[] };
  let from = 0;
  for (const m of [...masked.matchAll(/[;&|\r\n]+/g), null]) {
    const to = m === null ? masked.length : m.index!;
    const ms = masked.slice(from, to);
    const rs = view.slice(from, to);
    from = m === null ? to : to + m[0].length;
    const verbs = [...ms.matchAll(GIT_WORD)].filter((g) => isRunner(rs, g)).map((g) => verbAt(ms, rs, g));
    const pushes = verbs.filter((v) => v === 'push').length;
    const payload = PAYLOAD.test(rs) && holdsGitPush(rs);
    const aliasPush = verbs.includes('odd-push');
    read.pushes += pushes;
    read.odd ||= payload || aliasPush || verbs.includes('odd');
    if (pushes > 0 || payload || aliasPush) read.segs.push(rs);
  }
  return read;
}
/** The long options ruling A names as force spellings; any prefix of one counts (git takes a unique prefix). */
const FORCE_LONG_NAMES = ['force', 'force-with-lease', 'force-if-includes', 'mirror', 'delete'];
/**
 * A short bundle of git push letters that holds f or d (-f, -fu, -df). A word with another letter (-NoProfile, -rf) is no push bundle.
 * Two linear tests (F7: one regex with a star on each side of [fd] is quadratic on a long -fff...x word).
 */
const isForceBundle = (w: string): boolean => /^-[vqnfduoh46]+$/.test(w) && /[fd]/.test(w);
/** True when a force spelling is anywhere in the raw text: --force*, --mirror, --delete (and their prefixes), -f or -d in a short bundle, + before a refspec. */
function forceSpelled(raw: string): boolean {
  return squashMarks(raw).split(WORD_SPLIT).some((w) => {
    if (/^\+[^+\s]/.test(w) || isForceBundle(w)) return true;
    const long = /^--([A-Za-z][A-Za-z-]*)$/.exec(w);
    return long !== null && FORCE_LONG_NAMES.some((n) => n.startsWith(long[1].toLowerCase()));
  });
}
/** The words the strict reader accounts for in a push call: the listed options, and a dry run or help request (quiet: no shape). */
const STRICT_QUIET: ReadonlySet<string> = new Set(['-n', '--dry-run', '-h', '--help']);
/** One push call the strict reader accounts for, word by word: strictCall, every option listed, no or exactly <remote> <branch>. */
function strictAccounted(call: RawPush): boolean {
  if (!strictCall(call)) return false;
  const { raws } = argWordsOf(call);
  const positional = raws.filter((r) => !r.startsWith('-'));
  return raws.every((r) => !r.startsWith('-') || STRICT_OPTS.has(r) || STRICT_QUIET.has(r)) && strictPositionals(positional);
}
const viewOf = (raw: string, shell: 'bash' | 'pwsh'): { view: string; masked: string } => {
  const view = joinContinuations(raw, shell);
  return { view, masked: maskQuoted(view, shell === 'pwsh' ? 'PowerShell' : 'Bash') };
};
/**
 * True when the WHOLE text is the strict reading: every segment is a cd, read-only git, a plain commit or a push (steadyCommand), and
 * each push segment is one call the strict reader accounts for. A commit message is text here. cmd.exe reads ' as a letter and ^ as
 * an escape, so a text that may run under cmd.exe and holds either is off the list.
 */
function strictWhole(raw: string, tool: string | undefined, shell: 'bash' | 'pwsh'): boolean {
  if (!steadyCommand(raw, shell) || (mayRunUnderCmd(tool) && /['^]/.test(raw))) return false;
  const { view, masked } = viewOf(raw, shell);
  const calls = pushCallsOf(masked, view, false);
  const pushSegs = segmentsOf(fdBlank(raw), shell)?.seq.filter((k) => k === 'push').length ?? -1;
  return calls.length === pushSegs && calls.every(strictAccounted);
}
/** The push calls that make a shape: the most of the tool's own view and of the quotes-deleted segments (`git "push"`). */
function shapedCalls(raw: string, tool: string | undefined, shell: 'bash' | 'pwsh'): number {
  const { view, masked } = viewOf(raw, shell);
  const shaped = (calls: RawPush[]): number => calls.filter((c) => pushShapesFrom(c).length > 0).length;
  return Math.max(shaped(pushCallsOf(masked, view, false)), shaped(pushCallsIn(raw, mayRunUnderCmd(tool)).filter((c) => c.squashed)));
}
/**
 * The verb verdict of a command (no git): null when no git call has the verb push and nothing takes the tap path. `ok`: the whole
 * text is the strict reading (the shapes decide, and a strict dry run passes). Else `tap` (every shape takes the tap path) or `unsafe`
 * (a force spelling in a push segment: push-unsafe). `unread` (the tap path): an odd verb or a payload, or more push calls than calls
 * that make a shape (behind an unknown option or global option, a wrapper the shapes do not read, a quiet word the strict reader did not account for).
 */
type RawVerdict = { kind: 'ok' | 'tap' | 'unsafe'; unread: boolean } | null;
function rawVerdict(raw: string, tool?: string): RawVerdict {
  const shell = tool === 'PowerShell' ? 'pwsh' : 'bash';
  const read = verbsOf(raw, shell);
  // Item 1a: a git push in a span an unpaired quote may have masked is a push no shape reads; a force or wide word anywhere makes it hard.
  const hidden = hiddenPieces(raw, tool).filter(hiddenPush);
  if (read.pushes === 0 && !read.odd && hidden.length === 0) return null;
  if (hidden.length === 0 && strictWhole(raw, tool, shell)) return { kind: 'ok', unread: false };
  // Reviewer-2 major 3 and blocker: a hard spelling counts in a push segment or payload, and in a hidden push piece, never elsewhere.
  const unsafe = read.segs.some(hardSpelled) || hidden.some(hardSpelled);
  return { kind: unsafe ? 'unsafe' : 'tap', unread: read.odd || hidden.length > 0 || read.pushes > shapedCalls(raw, tool, shell) };
}

/** Each folder of a -C chain: git applies each -C relative to the one before (F4, ruling B). A posix base keeps posix rules (tests on Windows). */
function chainStep(base: string, value: string, shell: 'bash' | 'pwsh'): string {
  const raw = value.includes('\\') ? unquotePath(value, shell) : value;
  if (hasUnexpandedPart(value)) return UNEXPANDED + raw;
  const t = shell === 'bash' ? gitBashPath(raw) : raw;
  if (absoluteText(t)) return t;
  if (isUnexpanded(base)) return base;
  return base.startsWith('/') ? posix.resolve(base, t) : resolve(base, t);
}
const chainDir = (base: string, values: string[], shell: 'bash' | 'pwsh'): string => values.reduce((dir, v) => chainStep(dir, v, shell), base);
/** F4: the folders a push with two or more -C runs in (each cd prefix moved by the whole chain), or none for one -C (the base reading). */
function chainDirsOf(p: PushShape, cwd: string, shell: 'bash' | 'pwsh'): string[] {
  if (p.cdirs.length < 2) return [];
  return [...new Set(dirsAfter(cwd, p.cds, shell, p.loose).map((b) => chainDir(b, p.cdirs, shell)))].filter((d) => !isUnexpanded(d));
}

/**
 * Ruling B (F3): the repo folder a literal GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, --git-dir or --work-tree value names: <root>/.git and
 * <root>/.git/worktrees/<n> name <root>; another value names itself. A value with a variable is left out (the cwd rule decides); a home
 * value is expanded (knownDirs).
 */
const MOVE_VALUE_RE = /(?:\bGIT_(?:DIR|WORK_TREE|COMMON_DIR)[ \t]*=[ \t]*|--(?:git-dir|work-tree)(?:=|\s+))(\S+)/gi;
function moveTargets(raw: string, cwd: string, shell: 'bash' | 'pwsh', home: string): string[] {
  const out: string[] = [];
  for (const m of raw.replace(/["']/g, '').matchAll(MOVE_VALUE_RE)) {
    for (const dir of knownDirs([chainStep(cwd, m[1].replace(/[;&|)]+$/, ''), shell)], home)) out.push(dir.replace(/[\\/]\.git(?:[\\/]worktrees[\\/][^\\/]+)?[\\/]*$/i, ''));
  }
  return [...new Set(out)];
}
/**
 * Fix round 6 (item 2): the folders of a list for a coverage test. An unexpanded folder that starts with ~, $HOME, ${HOME},
 * $env:USERPROFILE or %USERPROFILE% (and holds nothing else to expand) gets the home folder; any other unexpanded folder is left out.
 */
const HOME_LEAD = /^(?:~|\$HOME\b|\$\{HOME\}|\$env:USERPROFILE\b|%USERPROFILE%)(?=$|[\\/])/i;
function knownDirs(dirs: string[], home: string): string[] {
  return dirs.flatMap((d) => {
    if (!isUnexpanded(d)) return [d];
    const raw = d.slice(UNEXPANDED.length);
    const lead = HOME_LEAD.exec(raw);
    const rest = lead === null ? '' : raw.slice(lead[0].length);
    if (lead === null || hasUnexpandedPart(rest.replace(/^[\\/]+/, ''))) return [];
    return [home.startsWith('/') ? posix.join(home, rest) : join(home, rest)];
  });
}
/** The first folder of the list that is covered and no CCv3 checkout, each judged alone (coveredAmong stops at a CCv3 folder). */
const firstCovered = (deps: Deps, dirs: string[]): string | null => dirs.find((d) => coveredAmong(deps, [d]) !== null) ?? null;

/**
 * The folders a raw push may run in (fail closed: more folders, never fewer): the cwd, the cd path and -C chain of every call the views
 * find, and every cd or -C value of the raw text with its marks deleted (inside sh -c '...' too), from the cwd and chained from the
 * folder before; plus the move targets (ruling B).
 */
const RAW_CD = /^(?:cd|chdir|pushd|set-location|sl|push-location)$/i;
function rawDirs(raw: string, tool: string | undefined, cwd: string, shell: 'bash' | 'pwsh', home: string): string[] {
  return [...new Set([...knownDirs(rawDirList(raw, tool, cwd, shell), home), ...moveTargets(raw, cwd, shell, home)])];
}
/** The folders of rawDirs before knownDirs leaves out an unexpanded one: a caller that fails closed on a folder it cannot place reads this list. */
function rawDirList(raw: string, tool: string | undefined, cwd: string, shell: 'bash' | 'pwsh'): string[] {
  const out = [cwd];
  for (const call of pushCallsIn(raw, mayRunUnderCmd(tool))) {
    for (const base of dirsAfter(cwd, call.cds, shell, true)) out.push(base, chainDir(base, callDirsOf(call), shell));
  }
  // Round 3 C3 (F-1): the cut words of the old reading, AND the quote-paired words of the text and of each payload word in it, so a
  // quoted folder that holds a space ("/x/My App") is read whole. A union only: more folders, never fewer.
  const lists = [raw.replace(/["'`^]/g, '').split(/[\s;&|(){}<>]+/), ...(payloadWords(raw, shell) ?? [])];
  for (const words of lists) {
    let chained = cwd;
    for (let i = 0; i + 1 < words.length; i++) {
      if (!RAW_CD.test(words[i]) && words[i] !== '-C' && !/^-path$/i.test(words[i])) continue;
      out.push(chainStep(cwd, words[i + 1], shell));
      chained = chainStep(chained, words[i + 1], shell);
      out.push(chained);
    }
  }
  return out;
}
/**
 * Round 3 C3 (F-1, F-2): the quote-paired words (pairedWords) of the text, and of each word in it that holds a blank (a payload such as
 * sh -c '...'), read by both shells' rules; one level, no new reader. Null when a quote cannot be paired at either level: the folder of
 * a payload push cannot be read, so the caller denies.
 */
function payloadWords(raw: string, shell: 'bash' | 'pwsh'): string[][] | null {
  const top = pairedWords(raw, shell === 'pwsh');
  if (top === null) return null;
  const lists = [top];
  for (const w of top.filter((t) => /\s/.test(t))) {
    const inner = [pairedWords(w, false), pairedWords(w, true)];
    if (inner.some((l) => l === null)) return null;
    lists.push(...(inner as string[][]));
  }
  return lists;
}
const RAW_PUSH_WHY = 'this push sits inside the text of another program (sh -c, bash -c, pwsh -c) or in a quote this gate cannot pair, so its folder, remote and branch cannot be read. Run git push as its own command: git push <remote> <branch>.';

/**
 * The deny of the raw rule: in the first covered folder of rawDirs (none in a CCv3 checkout or an uncovered folder, so their output stays
 * as before), push-unsafe for a force spelling, else push-target-unresolved for a push word no shape reads. A git throw is caught in
 * coveredAmong: a folder the path test puts under a live root counts as covered (fail closed, scope app-push).
 */
function rawPushDenies(raw: string, tool: string | undefined, deps: Deps, cwd: string, shell: 'bash' | 'pwsh', subagent: boolean): Deny[] {
  const v = rawVerdict(raw, tool);
  if (v === null || v.kind === 'ok' || (v.kind === 'tap' && !v.unread)) return [];
  const dirs = rawDirs(raw, tool, cwd, shell, deps.home);
  const dir = firstCovered(deps, dirs);
  if (dir === null) {
    // Round 3 C3 (seat Q1, F-2): a push no shape reads is a HARD deny when a folder of it is a CCv3 checkout, or when a quote of its
    // payload cannot be paired (its folder cannot be read, so it cannot be shown uncovered: every folder, seat ACCEPTED cost).
    if (!v.unread) return [];
    // Seat fix 2: a folder whose remotes git cannot list counts as CCv3 unless it is a resolved folder under no registry root.
    const hit = payloadWords(raw, shell) === null || dirs.some((d) => !isUnexpanded(d) && ccv3OrUnplaced(deps, d));
    return hit ? [hardOf(deny('push-target-unresolved', RAW_PUSH_WHY, 'push'))] : [];
  }
  // Fix round 6: an unread push takes the tap path; only a force spelling in a push segment is hard. Reviewer-2 item 3: a subagent's too.
  if (v.kind === 'unsafe') return [deny('push-unsafe', appRawUnsafeWhy(dir), 'app-push')];
  const unread = deny('push-target-unresolved', appUnreadWhy(dir), 'app-push');
  return [subagent ? unread : { ...unread, tapPath: true }];
}
/**
 * Item 1a: a gh create or merge in a span an unpaired quote may have masked (a cd before it or a -R in it is not read). In the first
 * covered folder of the raw folders it is denied position-unknown (scope other, the home flags); a CCv3 or uncovered folder gets nothing.
 */
function hiddenGhDenies(raw: string, tool: string | undefined, deps: Deps, cwd: string, shell: 'bash' | 'pwsh'): Deny[] {
  if (!hiddenPieces(raw, tool).some(hiddenGh)) return [];
  const dir = firstCovered(deps, rawDirs(raw, tool, cwd, shell, deps.home));
  return dir === null ? [] : [{ ...deny('position-unknown', unpairedWhy(dir)), homeFlags: true }];
}

/**
 * Round 3 C1-12 (Dave 2026-11-15 09:14, "Fix in round 3 now"; seat milestone 550): a gh flag before the subcommand (gh -R <repo> pr
 * create, gh --repo <repo> pr merge) hides the call from the create and merge readers, which need `gh pr` or `gh api` as adjacent
 * words. Fail closed on the raw text: when a gh word is followed by a dash word and the text also names a create or a merge, the head
 * is unread. Read on the quotes-deleted text, so a quoted spelling counts too (more denies, never fewer). Measured: 0 of 764 gh commands
 * in 7 days. A CCv3 folder gets the CCv3 deny, a covered folder the app one (homeFlags); an uncovered folder nothing, as for every create.
 */
// Seat fix 3: gh may be named by its path (/usr/bin/gh, C:\tools\gh.exe, "C:\Program Files\GitHub CLI\gh.exe"), with a quote after it.
const GH_FLAG_FIRST = /(?:^|[\s;&|(){}"'])(?:[^\s;&|(){}"']*[\\/])?gh(?:\.exe)?["']?\s+-/i;
const GH_MERGE_TEXT = /\bpr\s+merge\b|\bapi\b[^\n]*\/merge\b/i;
const GH_CREATE_TEXT = /\bpr\s+(?:create|new)\b|\bapi\b[^\n]*\/pulls\b/i;
const GH_FLAG_FIRST_WHY = 'a gh flag stands before the subcommand (gh -R <repo> pr ...), so this gate cannot read the call. Put the flag after the subcommand: gh pr create -R <repo> --head <branch> --base <base> ..., or gh pr merge <n> -R <repo> --match-head-commit <sha> ...';
function ghFlagFirstDenies(raw: string, tool: string | undefined, deps: Deps, cwd: string, shell: 'bash' | 'pwsh'): Deny[] {
  // The raw text too: squashMarks deletes the backslash of a Windows path (seat fix 3).
  const text = squashMarks(raw);
  if (!GH_FLAG_FIRST.test(text) && !GH_FLAG_FIRST.test(raw)) return [];
  const pattern = GH_MERGE_TEXT.test(text) ? 'merge-no-head' : GH_CREATE_TEXT.test(text) ? 'head-unresolved' : null;
  if (pattern === null) return [];
  const dirs = rawDirs(raw, tool, cwd, shell, deps.home).filter((d) => !isUnexpanded(d));
  const app = firstCovered(deps, dirs);
  if (app !== null) return [{ ...deny(pattern, `${GH_FLAG_FIRST_WHY}${inAppFolder(app)}`), homeFlags: true }];
  // Seat fix 2: a folder whose remotes git cannot list counts as CCv3 unless it is a resolved folder under no registry root.
  if (dirs.some((d) => ccv3OrUnplaced(deps, d))) return [deny(pattern, GH_FLAG_FIRST_WHY)];
  // CLI :1681 (seat word 2026-11-15): outside CCv3 a registry that does not parse denies the call, as for every create and merge.
  for (const d of dirs) {
    const place = appPlace(deps, d);
    if (place.corrupt) return [registryCorruptDeny(place.corrupt, d, 'other')];
  }
  return [];
}

/**
 * Card gh-graphql-file-query-gate: a gh api graphql call whose query comes from a file, stdin or a request body shows no mutation name, so no rule reads what it sends
 * (it could mark a PR ready or change a PR with no tap). Deny only, on the raw text (fileFedGraphql): no tap can cover text nobody read. A covered app folder gets the
 * app text (homeFlags), a CCv3 folder or a folder git cannot place the plain text, an uncovered folder nothing (as for every create and merge).
 */
const GRAPHQL_FILE_WHY = 'a gh api graphql call reads its query from a file, from stdin or from a request body (--input), so this gate cannot read what it sends: a mutation there could mark a PR ready or change a PR with no tap. Put the query inline in the command: gh api graphql -f query=\'...\'. Prose that only names this form (a commit message, a note) should say "a file-fed query".';
const APP_UNREAD_WHY = 'this gate cannot read this create, so no tap of Dave can be tied to it. Run one create alone, as one plain command with the repo path written out.';
/** `judged`: the old parser saw a create in this command. In a covered app folder it judges one plain create, with the app's own bases and heads. */
function createShapeDenies(raw: string, tool: string | undefined, deps: Deps, cwd: string, shell: 'bash' | 'pwsh', judged: boolean): Deny[] {
  // Card stamp-check-in-decision-gate (counsel T2 to T4): the old parser does not see every create, so the one broad trigger is asked here too.
  const name = tool ?? 'Bash';
  const reads = readCreates(name.startsWith('mcp__plugin_desktop-commander') ? raw : blankInertQuotes(raw, name), name);
  const refused = reads.filter((r) => r.verdict === 'unread' && r.field !== 'body');
  if (refused.length === 0 || onePrCreate(raw, name)) return [];
  const dirs = rawDirs(raw, tool, cwd, shell, deps.home).filter((d) => !isUnexpanded(d));
  const lost = rawDirList(raw, tool, cwd, shell).some((d) => isUnexpanded(d) && knownDirs([d], deps.home).length === 0);
  // Only a repo flag or an api path names the target; the repo's name inside a title or a body does not.
  const named = new RegExp(`(?:-R|--repo)[= ]+['"]?(?:https://github\\.com/)?${CCV3_REPO}|repos/${CCV3_REPO}/pulls`, 'i').test(raw);
  if (named || lost || dirs.some((d) => ccv3OrUnplaced(deps, d))) return [deny('create-unread', createRefusal(refused) ?? '')];
  // A covered app folder: anything else the reader refuses is denied, as in a CCv3 folder. A chain or a path the old parser does not see opens no PR without a tap.
  const app = firstCovered(deps, dirs);
  if (app === null || (judged && oneCommand(raw, name))) return [];
  return [{ ...deny('create-unread', `${APP_UNREAD_WHY}${inAppFolder(app)}`), homeFlags: true }];
}
function graphqlFileDenies(raw: string, tool: string | undefined, deps: Deps, cwd: string, shell: 'bash' | 'pwsh'): Deny[] {
  if (!fileFedGraphql(raw)) return [];
  const dirs = rawDirs(raw, tool, cwd, shell, deps.home).filter((d) => !isUnexpanded(d));
  const app = firstCovered(deps, dirs);
  if (app !== null) return [{ ...deny('graphql-file-query', `${GRAPHQL_FILE_WHY}${inAppFolder(app)}`), homeFlags: true }];
  // CLI run 1 finding 1 (seat ruling): a `cd $X` folder that knownDirs cannot place (rawDirs leaves it out) counts as unplaced, fails closed and gets the plain text. A literal uncovered folder still passes.
  const lost = rawDirList(raw, tool, cwd, shell).some((d) => isUnexpanded(d) && knownDirs([d], deps.home).length === 0);
  if (lost || dirs.some((d) => ccv3OrUnplaced(deps, d))) return [deny('graphql-file-query', GRAPHQL_FILE_WHY)];
  for (const d of dirs) {
    const place = appPlace(deps, d);
    if (place.corrupt) return [registryCorruptDeny(place.corrupt, d, 'other')];
  }
  return [];
}

/** The segments of a view, split on && ; | and line ends in the RAW text, each with its start offset. A quoted break splits too: detection reads more, never less. */
function cmdSegments(view: string): { seg: string; from: number }[] {
  const out: { seg: string; from: number }[] = [];
  let from = 0;
  for (const m of view.matchAll(new RegExp(SEGMENT_RE.source, 'g'))) {
    out.push({ seg: view.slice(from, m.index!), from });
    from = m.index! + m[0].length;
  }
  out.push({ seg: view.slice(from), from });
  return out;
}

const whereId = (at: Where): string => `${at.unknown ? '?' : ''}${at.loose ? '~' : ''}${at.cds.join('\0')}`;

interface Own { text: string; mtext: string; ftext: string; fmtext: string }
/**
 * The own command of the segment at `from`: it ends at the next break OUTSIDE quotes, so a quoted ; in --title or --body does not cut off a
 * flag after it. `text` ends at any & (base main 7a0e2f34: the CCv3 head read, G4). `ftext`: the & of a redirect (2>&1, &>file) is no
 * break, so a -R or --head after it still goes to gh (the repo read, and the app head read).
 */
function ownCommand(view: string, masked: string, from: number): Own {
  const end = (cut: number): number => (cut < 0 ? view.length : from + cut);
  const to = end(masked.slice(from).search(SEGMENT_RE));
  const fto = end(masked.slice(from).replace(/>&|&>/g, '  ').search(SEGMENT_RE));
  return { text: view.slice(from, to), mtext: masked.slice(from, to), ftext: view.slice(from, fto), fmtext: masked.slice(from, fto) };
}
/** The earlier GH_REPO of a segment, read under each mask of the view and united (fixer G, item 5). */
function priorOf(view: string, masks: string[], from: number): Prior {
  const all = masks.map((m) => priorGhRepo(view.slice(0, from), m.slice(0, from)));
  return { repos: [...new Set(all.flatMap((a) => a.repos))].sort(), nonLiteral: all.some((a) => a.nonLiteral) };
}
/** The id part of an earlier GH_REPO: empty when there is none, so every id of a command with none is the id of before. */
const priorId = (p: Prior): string => (p.repos.length === 0 && !p.nonLiteral ? '' : `|GH_REPO=${p.repos.join(',')}${p.nonLiteral ? '$' : ''}`);
/** The id part of the redirect-aware cut: empty when it equals the base cut. */
const fullId = (own: Own): string => (own.ftext === own.text ? '' : `|${own.ftext}`);
/** The values of one flag of a land text, quotes off. */
const flagValues = (text: string, name: string): string[] => [...text.matchAll(new RegExp(`(?:^|\\s)-${name}(?![\\w-])(?:\\s+|[:=])("[^"]*"|'[^']*'|[^\\s;&|]+)`, 'gi'))].map((m) => m[1].replace(/^["']|["']$/g, ''));
/** The repo part of a land's id, empty with no -Repo and no -RepoPath: lands of one PR number for two repos are two shapes. */
const repoId = (text: string): string => {
  const named = [flagValues(text, 'Repo').join(',').toLowerCase(), flagValues(text, 'RepoPath').join(',')].join('|');
  return named === '|' ? '' : `|${named}`;
};
/** A merge keeps its own command in the id (F1): two merges of one PR and head with different -R values are two shapes. */
const landId = (shape: Shape, at: Where, own: Own, prior: Prior): string =>
  `${shape.kind}|${shape.pr}|${shape.sha}${shape.shaBad ? '!' : ''}|${whereId(at)}${shape.kind === 'merge' ? `|${own.ftext}${priorId(prior)}` : repoId(own.ftext)}`;
/** The folders a segment may run in, one `Where` per distinct reading of the cds before it. */
const distinctWheres = (wheres: Where[]): Where[] => wheres.filter((w, i) => wheres.findIndex((o) => whereId(o) === whereId(w)) === i);

/**
 * The shapes of one command text (continued lines joined, both shells read). EVERY create, land and merge shape is returned, one per segment:
 * the text is split on && ; | and newlines, and each segment is read alone, so a tap for the first PR does not cover the second.
 * Each shape also carries where it runs: the cds before its segment, read under the Bash mask AND the PowerShell mask (a \" escapes in one
 * and not in the other, so each mask can hide a cd the other shows). The readings (bash, pwsh, quotes deleted) are united and de-duplicated,
 * and the cds are part of the id: the same shape in two folders is two shapes. An extra shape only makes the gate stricter.
 */
function shapesOf(raw: string, tool?: string, parsed?: Deps['parsed'], astOnly = false): Shape[] {
  // The words of a create, land or merge inside the quoted text of a harmless command (lane add --title "gh pr create", echo, commit -m) are text. Push is read from raw below.
  const text = normalizeGh(blankInertQuotes(raw, tool));
  const views = [...new Set([joinContinuations(text, 'bash'), joinContinuations(text, 'pwsh')])];
  // A read or print command that only names the land script is text. Only for the tools whose quote rules we read (Bash, PowerShell):
  // Desktop Commander may run cmd.exe. All three readings of the raw text must be text-only (a continuation can differ between shells).
  // A PR number anywhere in the raw text (class B) keeps the land shape. It is read from the RAW text, with no space needed before -Pr:
  // an inert head blanks a quoted "-Pr 12", and LAND_PR_RE (which needs a space before -Pr) misses `"-Pr 12"`.
  const textOnly = (tool === 'Bash' || tool === 'PowerShell')
    && !PR_NUMBER_IN_TEXT_RE.test(raw)
    && [raw, joinContinuations(raw, 'bash'), joinContinuations(raw, 'pwsh')].every(isTextOnlyCommand);
  // Lane coord-guard-text-false-refusal: a segment that only APPENDS text to one literal .md, .txt or .log file (isDocAppend) runs nothing, so the script name in its
  // value is a mention too. The whole command must read plain under every reading, and a PR number anywhere in the raw text keeps the land shape (as above).
  // Any other segment of the same command is judged alone, as before. Seat ruling 2026-11-23 12:48 CST: single-quoted values only, no new tokenizer.
  const docReadable = !PR_NUMBER_IN_TEXT_RE.test(raw)
    && [raw, joinContinuations(raw, 'bash'), joinContinuations(raw, 'pwsh')].every((c) => docAppendReadable(c, tool));
  // Port step 4 (PB-7): the AST rule. It widens the exemption only (double-quoted and here-string values, an ac or sc alias, a target set by one assignment).
  const docAst = !PR_NUMBER_IN_TEXT_RE.test(raw) && docAppendByAst(parsed, tool, raw);
  const out: Shape[] = [];
  // Seat item 3: the tool decides one fact of the merge and create readers (a backslash is literal in PowerShell).
  const pwshTool = tool === 'PowerShell';
  const seen = new Set<string>();
  const add = (shape: Shape, id: string): void => { if (!seen.has(id)) { seen.add(id); out.push(shape); } };
  let created = false;
  // C2a: the mention exemption of the hand reader, and the parser's land, merge and create calls (used in place of the hand regexes when astOnly).
  const exempt = textOnly || docAst;
  const astItems = astOnly ? astItemsOf(parsed, raw, exempt, text) : [];
  const heldItems = new Set<AstItem>();
  const astHolds = (s: string, create: boolean): AstItem[] => { const sq = squashed(s); const hit = astItems.filter((i) => (i.create === true) === create && sq.includes(i.sq)); hit.forEach((i) => heldItems.add(i)); return hit; };
  for (const view of views) {
    const reads = (['Bash', 'PowerShell'] as const).map((tool) => { const masked = maskQuoted(view, tool); return { masked, pos: cdPositions(masked, view) }; });
    for (const { seg, from } of cmdSegments(view)) {
      const wheres = distinctWheres(reads.map((r) => whereAt(r.pos, from)));
      const owns = reads.map(({ masked }) => ownCommand(view, masked, from));
      const prior = priorOf(view, reads.map((r) => r.masked), from);
      // Seat delta q3: a segment that starts inside a quote of the whole text (a here-string line, a quoted -c payload) is text that
      // another program may run: its tail is empty, so every head read from it is unread.
      const tail = quoteOpenAt(view, from, pwshTool) ? '' : rawTail(view.slice(from));
      for (const s of new Set([seg, squashQuotes(seg)])) {
        const found = astOnly ? astHolds(s, false).flatMap((i) => (i.shape ? [i.shape] : [])) : landShapesOf(s, textOnly || docAst || (docReadable && isDocAppend(seg)), seg, tail, pwshTool);
        for (const shape of found) {
          for (const own of owns) for (const at of wheres) add({ ...shape, at, ...own, prior }, landId(shape, at, own, prior));
        }
      }
      const heldCreates = astOnly ? astHolds(seg, true) : [];
      if (astOnly ? heldCreates.length === 0 : !isPrOpenText(seg)) continue;
      created = true;
      // astOnly: the parser's read of the create in this segment; a read that cannot be trusted (bad) wins over another one in the same segment.
      const held = heldCreates.find((h) => h.read?.bad) ?? heldCreates[0];
      for (const own of owns) for (const at of wheres) add({ kind: 'create', pr: null, at, ...own, prior, tail, pwsh: pwshTool, ...(held?.read ? { read: held.read } : {}) }, `create|${whereId(at)}|${own.text}${fullId(own)}${priorId(prior)}|${tail}`);
    }
  }
  // Card guard-older-gaps: the raw merge family reads the text with its quoted strings KEPT (a curl body carries the query, the base and the head), and
  // only where a client opens a command outside a quote. A body written into a document file stays text (blankDocBodies).
  const kept = tool === 'Bash' ? blankDocBodies(blankDocHeredocBody(raw), false) : tool === 'PowerShell' ? blankDocBodies(raw, true) : raw;
  const joined = [joinContinuations(kept, 'bash'), joinContinuations(kept, 'pwsh')];
  // Also with the comments blanked: an apostrophe in a comment line must not hide the command after it. Both readings are judged.
  for (const view of new Set([...joined, ...joined.map((v) => blankComments(v, pwshTool))])) {
    const reads = (['Bash', 'PowerShell'] as const).map((reader) => { const masked = maskQuoted(view, reader); return { masked, pos: cdPositions(masked, view) }; });
    for (const { from } of cmdSegments(view)) {
      const found = quoteOpenAt(view, from, pwshTool) ? null : rawMergeShape(rawTail(view.slice(from)), pwshTool, view);
      if (!found) continue;
      const prior = priorOf(view, reads.map((r) => r.masked), from);
      for (const { masked } of reads) {
        const own = ownCommand(view, masked, from);
        for (const at of distinctWheres(reads.map((r) => whereAt(r.pos, from)))) add({ ...found, at, ...own, prior }, `raw|${found.raw!.endpoint}|${whereId(at)}|${own.text}`);
      }
    }
  }
  // astOnly: a merge or land item that no single segment holds (a word split over lines: `gh pr` + newline + `merge`) is judged in the cwd and in every folder of the cds.
  if (astOnly) {
    const loose = astItems.filter((i) => i.create !== true && i.shape && !heldItems.has(i));
    if (loose.length > 0) {
      const view = views[0];
      const masked = maskQuoted(view, 'Bash');
      for (const i of loose) for (const at of [{ cds: [], unknown: false, loose: false }, whereAt(cdPositions(masked, view), view.length)]) {
        add({ ...(i.shape as Shape), at, text: view, mtext: masked, ftext: view, fmtext: masked, prior: NO_PRIOR, pwsh: pwshTool }, `loose|${i.shape?.kind}|${i.shape?.pr}|${whereId(at)}|${i.sq}`);
      }
    }
  }
  // A create that no single segment shows (`gh pr` + newline + `create`): judge the whole text in the cwd and in every folder of the cds.
  // astOnly: the same fallback for a create item that no single segment holds (the parser's read, or a bad read for a split word, goes with it).
  const looseCreate = astOnly ? astItems.filter((i) => i.create === true) : [];
  if (!created && (astOnly ? looseCreate.length > 0 : isPrOpenCommand(text))) {
    const view = views[0];
    const masked = maskQuoted(view, 'Bash');
    const read = looseCreate.find((i) => i.read?.bad)?.read ?? looseCreate[0]?.read;
    for (const at of [{ cds: [], unknown: false, loose: false }, whereAt(cdPositions(masked, view), view.length)]) {
      add({ kind: 'create', pr: null, at, text: view, mtext: masked, ftext: view, fmtext: masked, tail: view, pwsh: pwshTool, ...(read ? { read } : {}) }, `create|${whereId(at)}|${view}`);
    }
  }
  // Part B (repo-from-folder): the PR-ready step is judged in a covered app folder. isReadyShape reads the whole raw text and fails closed (brace
  // expansion, the GraphQL mutation, an unpaired quote); `--undo` in the same segment is excused there, so back-to-draft needs no tap.
  // No hand parser grows here: the PR number is the first number after the words, else null (denied: no-pr). The folder is each cd prefix, as a create.
  // Fix round 3 (finding 2): readyCalls also counts a gh call with flags before pr (gh -R x pr ready 7), which isReadyShape (shared with pre-pr-gate) does not read.
  // Gap 3 (ready-guard-followups): the raw payload text is read as it stands and as each shell joins its continued lines (a backslash-newline can split the call).
  const calls = readyCallsAcrossShells(raw);
  if (isReadyShape(raw) || calls.open > 0) {
    const view = views[0];
    const masked = maskQuoted(view, 'Bash');
    // A # anywhere in the command gives no number (Dave 2026-12-01 18:27): a comment can hold a number, or a word that repeats the ready word. Fail closed on the raw text.
    const pr = view.includes('#') ? null : /\bgh[ \t]+(?:[^\s|;&]+[ \t]+)*?pr[ \t]+(?:[^\s|;&]+[ \t]+)*?ready\b[^|;&\n]*?(?:^|\s)["']?(\d+)(?=\s|["']|$)/i.exec(view)?.[1] ?? null;
    // Fix round 1 (seat read of efc9463a): a tap names one PR, so a command with a second ready call (undone or not) is denied: its first number may be another call's.
    const many = calls.total > 1 && calls.open > 0;
    for (const at of [{ cds: [], unknown: false, loose: false }, whereAt(cdPositions(masked, view), view.length)]) {
      add({ kind: 'ready', pr, ...(many ? { many: true as const } : {}), at, text: view, mtext: masked, ftext: view, fmtext: masked, prior: NO_PRIOR, pwsh: pwshTool }, `ready|${pr}|${whereId(at)}|${view}`);
    }
  }
  const withMergesAndCreates = withAstCreates(withAstMerges(out, parsed, pwshTool), parsed, pwshTool);
  // C2a: a parser land shape that the hand reader already has (same PR, same sha) adds nothing; any other one is one more shape.
  const landKey = (s: Shape): string => `${s.pr}|${s.sha}${repoId(s.ftext ?? s.text ?? '')}`;
  const seenLand = new Set(withMergesAndCreates.filter((s) => s.kind === 'land').map(landKey));
  // Union mode (the hand reader runs): the hand land shapes already cover every form of the corpus, so the parser adds none (no new deny, no regression of a
  // hand exemption such as a doc append next to a Set-Location). The parser land shapes decide alone under astOnly, the state C2b makes real.
  const lands = (astOnly ? astLandShapes(parsed, raw, exempt, text, pwshTool) : []).filter((s) => { const k = landKey(s); if (seenLand.has(k)) return false; seenLand.add(k); return true; });
  return [...withMergesAndCreates, ...lands, ...pushShapesOf(raw, tool)];
}

// ---------- config ----------

/** decisions.enforce of the review-router.config.json found from `cwd` upward, else under <home>/continuous-claude. Only a literal true enforces. */
const enforcing = (deps: Deps, cwd: string): boolean => routerFlag(cwd, deps.readFile, deps.home, 'decisions', 'enforce');
/** decisions.enforcePush: the push gate's own flag, so a push can warn while create, land and merge enforce. Absent is warn. */
const enforcingPush = (deps: Deps, cwd: string): boolean => routerFlag(cwd, deps.readFile, deps.home, 'decisions', 'enforcePush');
/**
 * The app-push scope DENIES unless decisions.enforceAppPush is the literal false (D2 a, G1). routerFlag reads only a literal true, so the
 * config text is parsed here. Fix round 5 (ruling C, F5): the flag is read ONLY from <home>/continuous-claude/review-router.config.json,
 * never from the payload cwd upward, so a config file inside an app repo cannot turn its denies into warnings. No file, bad JSON or any
 * other value: deny. A literal false softens the tap path only (Dave 11-13): decide() asks hardAppDeny first.
 * Fix round 6 (item 1): a deny for a covered folder (`homeOnly`) reads decisions.enforce from the same home copy only.
 */
function homeFlag(deps: Deps, key: string): unknown {
  try {
    const cfg = JSON.parse(deps.readFile(join(deps.home, 'continuous-claude', 'review-router.config.json')) ?? 'null') as { decisions?: Record<string, unknown> } | null;
    return cfg?.decisions?.[key];
  } catch {
    return null;
  }
}
function enforcingScope(scope: Scope, deps: Deps, cwd: string, homeOnly = false): boolean {
  if (scope === 'app-push') return homeFlag(deps, 'enforceAppPush') !== false;
  if (homeOnly && scope === 'other') return homeFlag(deps, 'enforce') === true;
  // CCv3's own setting (the home copy) is a floor: the folder a command starts in can make a rule stricter, never weaker.
  if (homeFlag(deps, scope === 'push' ? 'enforcePush' : 'enforce') === true) return true;
  return scope === 'push' ? enforcingPush(deps, cwd) : enforcing(deps, cwd);
}
const FLAG_OF: Record<Scope, string> = { push: 'decisions.enforcePush', other: 'decisions.enforce', 'app-push': 'decisions.enforceAppPush' };

// ---------- the checkout ----------

// The same reading as pre-pr-gate (PR #411: CMD_POS, CD_NAMES, CD_TARGET, UNKNOWN_CD), kept as its own copy. A cd that is not seen runs the shape in a folder
// that is never judged. A SURE command position is the start or a separator, then any run of openers (a brace, `(`, a backtick, `!`, then, else, do, if,
// while, until, elif, time). `{`, then, else and do count only there: in `echo then cd B` or `Start-Job { cd B }` the word is no command position, so the
// cd is no sure cd. They still count as LOOSE positions (the `soft` group): the cd is read, but the cwd is judged too (cdPositions). `(`, a backtick,
// `)` (a case pattern) are loose anywhere. After the opener: variable prefixes (X=1), a PowerShell `$x =`, builtin, command or eval words, a module name
// (Microsoft.PowerShell.Management\) and one backslash (\cd). The scriptblock of `Invoke-Command` and `icm` runs in the current session: a sure position.
// The gap after the name is spaces or tabs only: `cd` + newline is a bare cd (UNKNOWN_CD_SOURCE), and the next line is not its target.
const OPENER = String.raw`(?:\{\s*|[(\`!]\s*|(?:then|else|do|if|while|until|elif)\s+|time\s+(?:(?:-p|--)\s+)*)`;
const CMD_POS = String.raw`(?:(?<hard>(?:^|[;&|\r\n]\s*|#>\s*|\b(?:Invoke-Command|icm)\s+(?:-ScriptBlock\s+)?(?=\{))${OPENER}*)|(?<soft>(?:[)(\`]\s*|\{\s*|\b(?:then|else|do)\s+)${OPENER}*))`
  + String.raw`(?:(?:[A-Za-z_]\w*\+?=[^\s;&|]*|(?:\d*[<>]{1,2}&?|&>>?)[^\s;&|]+)[ \t]+)*(?:\$\w+[ \t]*=[ \t]*)?(?:(?:builtin|command|eval)\s+(?:(?:-p|--)\s+)*)*(?:[\w.]+\\)?\\?`;
// A bash cd name may be spelled with a backslash or an empty quote pair between (and around) its letters: `c\d`, `c''d`, `c""d`, `''cd`. Bash still runs cd, so the cd is read
// and its folder judged. A quoted name with letters inside (`"cd" A`) stays a residual: the mask blanks it. PowerShell names stay literal.
const NOISE = String.raw`(?:\\|''|"")*`;
const spell = (word: string): string => NOISE + [...word].join(NOISE) + NOISE;
const CD_NAMES = `${spell('cd')}|Set-Location|sl|${spell('chdir')}|${spell('pushd')}|Push-Location`;
// A bash option (cd -P A, cd -- A) or a PowerShell parameter (-Path A, -Path:A) may come before the target. The target is one word of plain
// characters, quoted parts and escapes (`P/"x"`, `P/x\ y`); it ends before a closing `)` or backtick of a subshell. A backtick pair is one part of the target
// (a command substitution: `cd `pwd`/x`), so the cd is read and its folder fails closed. A backslash escapes a character that is no separator, so a PowerShell
// folder that ends in `\` (`Set-Location X\&& y`) does not swallow the next `;`, `&` or `|`. The same reading as pre-pr-gate CD_TARGET (PR #421).
const CD_SOURCE = CMD_POS + String.raw`(?:${CD_NAMES})[ \t]+(?:(?:-[PLe@]+|--)[ \t]+)*(?:-(?:LiteralPath|Path|PSPath)(?:[ \t]+|:))?(?<t>(?:"[^"]*"|'[^']*'|\`[^\`]*\`|\\[^;&|\r\n]|[^\s;&|)\`"'\\])+)`;
// A job, a parallel block or a remote block runs its cd in another runspace, process or machine: the parent shell does not move. True when the text before a cd
// has an open `{` that follows such a word: Start-Job, Start-ThreadJob, pwsh, -Parallel and -AsJob (also -Pa, -Para ... and -As, -AsJo ...), or an Invoke-Command /
// icm with anything between the word and the block but -ScriptBlock (`icm -cn srv {`, `Invoke-Command srv {`, `Invoke-Command @p {`: the target comes before the block).
// It runs on the text with its closed `{ ... }` groups removed (withoutClosed), so `if (1) {}` or `@{}` inside the block does not end it.
const JOB_BLOCK = /(?:\bStart-(?:Job|ThreadJob)\b|\bsajb\b|\b(?:pwsh|powershell)(?:\.exe)?\b|-(?:Pa(?:r(?:a(?:l(?:l(?:e(?:l)?)?)?)?)?)?|As(?:J(?:o(?:b)?)?)?)\b|\b(?:Invoke-Command|icm)\b(?!\s+(?:-ScriptBlock\s+)?\{))[^{};&|\r\n]*\{[^}]*$/i;

/** The text with every closed group the pattern finds removed, innermost first (`a { b { c } d } e` becomes `a  e`). A group left over is an open one. Regex only, no scan of characters. */
function withoutClosed(text: string, group: RegExp): string {
  let t = text;
  for (;;) {
    const next = t.replace(group, '');
    if (next === t) return t;
    t = next;
  }
}
const CLOSED_BRACES = /\{[^{}]*\}/g;
const CLOSED_PARENS = /\([^()]*\)|`[^`]*`/g;
/** True when the text before a cd leaves a `(`, `$(`, `<(` or backtick open: the cd is inside a subshell or a substitution, so it may not last (`(true && cd B) && push`). */
// A comment line (`# (x`) opens no subshell: the text from a `#` at the start or after a blank to the line end is dropped first. A blank after a backslash is escaped, so its `#`
// is no comment. A `#` inside a word (`a#(x`, `$#`) is no comment either. The cost of a wrong guess is an over-deny, never a fail-open.
const COMMENT = /(?:^|(?<!\\)\s)#[^\r\n]*/g;
const insideSubshell = (before: string): boolean => /[(`]/.test(withoutClosed(before.replace(COMMENT, ''), CLOSED_PARENS));
const gitBashPath = (p: string): string => (process.platform === 'win32' ? p.replace(/^\/([A-Za-z])(?:\/|$)/, '$1:/') : p);

/**
 * True when a cd target holds text the shell expands and this hook does not: `$var`, `$(..)`, `${..}`, `%VAR%`, a backtick, a leading `~`, a glob (`*`, `?`, `[`)
 * or a leading `(` or `@` (a PowerShell expression). Read as a path it names a folder that does not exist, or, with a `..` after it (`$D/..`), the cwd. The same
 * reading as pre-pr-gate hasUnexpandedPart, kept as this gate's own copy.
 */
function hasUnexpandedPart(target: string): boolean {
  const t = target.replace(/^["']|["']$/g, '');
  return /[$`*?[]/.test(t) || /%[^%\s]+%/.test(t) || t.startsWith('~') || /^[(@]/.test(t);
}
/** A folder this hook cannot name. It starts every such path, so a later relative cd keeps it (`cd $D && cd ..`), and only an absolute cd names a folder again. */
const UNEXPANDED = '<cannot-expand>';
const isUnexpanded = (dir: string): boolean => dir.startsWith(UNEXPANDED);
const unexpandedWhy = (dir: string): string => `a cd target or -C value (${dir.slice(UNEXPANDED.length, UNEXPANDED.length + 120)}) holds a variable, a command substitution, a ~ or a glob, so the checkout this command runs in cannot be known. Use a literal path in the cd (cd <full path> && ...).`;
const absoluteText = (t: string): boolean => isAbsolute(t) || /^[A-Za-z]:/.test(t);

/** `base` moved by one cd target (raw, quotes still on): absolute as given, else under `base`. An unexpanded target, or a relative one after it, gives an unexpanded folder. */
/**
 * A cd target or a -C value as the shell passes it. Every quote mark goes (P/"x" is P/x); a backslash before a space or a quote is an
 * escape (bash), so the mark itself stays. PowerShell has no backslash escape: a quoted part is taken whole, and a quote inside the other
 * kind is a letter of the name. Other backslashes stay (C:\repo).
 */
function unquotePath(target: string, shell: 'bash' | 'pwsh'): string {
  return shell === 'pwsh'
    ? target.replace(/"([^"]*)"|'([^']*)'/g, (_m, d: string | undefined, s: string | undefined) => d ?? s ?? '').trimEnd()
    : target.replace(/\\([ "'])|["']/g, (_m, esc: string | undefined) => esc ?? '');
}

function moveTo(base: string, target: string, shell: 'bash' | 'pwsh'): string {
  const raw = unquotePath(target, shell);
  if (hasUnexpandedPart(target)) return UNEXPANDED + raw;
  const t = shell === 'bash' ? gitBashPath(raw) : raw;
  if (absoluteText(t)) return t;
  return isUnexpanded(base) ? base : resolve(base, t);
}

/**
 * Where the text that ENDS at a push runs: the cds in it, whether the folder is unknown, whether the cwd must be judged too. A cd is found
 * in the masked view, so a quoted `; cd x` is not one; the target is read from the raw text at the same offsets (both views have the same
 * length). Callers pass the text up to the start of a push: only what runs before it. The same reading as a create or a merge (whereAt).
 */
const cdsBefore = (masked: string, raw: string, pushRelax = false): Where => whereAt(cdPositions(masked, raw), masked.length, pushRelax);

/**
 * True when the text between a cd and the shape it runs before (masked, so a quoted break is blank) is NOT joined only by `&&`: a `;`, `||`, `|`, `&`
 * or line end lets the shape run after that cd failed (`cd B extra`, a missing folder), and the shell then stays where it was. Same rule as
 * pre-pr-gate cdSteps. It reads separator characters only; it finds no command.
 */
function looseJoin(between: string): boolean {
  // The & of a file-descriptor redirect (2>&1, >&2, &>file) is no joiner: blank it first (as pre-pr-gate cdSteps).
  const joiners = between.replace(FD_REDIRECT, ' ').match(/&&|\|\||[;&|\r\n]/g) ?? [];
  return !(joiners.length > 0 && joiners.every((j) => j === '&&'));
}

/** 2>&1, >&2, <&3, 2>&-, &>file and &>>file: the & belongs to a redirect. */
const FD_REDIRECT = /\d*[<>]&\d*-?|&>>?/g;

/** True when the text ends in a pipe (|, || or |&), looking past blanks and comment lines. Text that only looks like a comment makes the cd loose: fail closed. */
function endsInPipe(before: string): boolean {
  let t = before.trimEnd();
  for (;;) {
    const c = t.replace(/(?:^|\s)#[^\r\n]*$/, '').trimEnd();
    if (c === t) break;
    t = c;
  }
  return t.endsWith('|') || t.endsWith('|&');
}

// popd, Pop-Location, `cd -`, a bare cd (also with only options: cd -P, cd --) go to a folder the text does not name. Found in the masked view, at a command position.
const UNKNOWN_CD_SOURCE = CMD_POS + String.raw`(?:(?:${spell('popd')}|Pop-Location)(?=\s|[;&|\r\n]|$)|(?:${CD_NAMES})(?:[ \t]+(?:-[PLe@]+|--|[-+]))*[ \t]*(?=[;&|\r\n]|$))`;
/** A cd target that is no folder: `cd -`, or an option with nothing after it (`cd -P`, `cd --`). The shell goes to a place the text does not name. */
const NO_FOLDER = /^(?:[-+]|-[PLe@]+|--)$/i;

// Invoke-Command names its target AFTER the block: `{ cd B } -ComputerName srv` (or -cn, -Comp, -CU, -VMGuid) runs the cd elsewhere. Aliases and prefixes cannot be
// listed safely, so ANY parameter after the closing brace in the same statement counts. A local-only parameter, or a later unrelated block, over-denies (fail closed).
const REMOTE_AFTER_BLOCK = /^[^;\r\n]*?\}[^;&|\r\n{]*?\s(?:-[A-Za-z]|@\w)/;

/** Every cd of a masked view with the offset where it ends, and where each popd-like command ends. Read once per view: a segment takes the ones before it. */
interface CdPositions { cds: { end: number; target: string; piped: boolean; setLoc: boolean }[]; unknown: number[]; masked: string }
function cdPositions(masked: string, raw: string): CdPositions {
  const cds: CdPositions['cds'] = [];
  const unknown = [...masked.matchAll(new RegExp(UNKNOWN_CD_SOURCE, 'gi'))].map((m) => m.index! + m[0].length);
  for (const m of masked.matchAll(new RegExp(CD_SOURCE, 'gi'))) {
    const end = m.index! + m[0].length;
    const target = raw.slice(end - m.groups!.t.length, end);
    if (NO_FOLDER.test(target)) { unknown.push(end); continue; }
    // The match opens on the separator before the cd. A | there (|| or a pipe), a pipe before a comment line (endsInPipe), a `(` (a subshell)
    // or a backtick means the cd may be skipped or may not last: it is loose. So is a cd at a soft position (CMD_POS) and a cd inside a job block.
    // insideSubshell: a separator inside an open `(`, `$(` or backtick (`(true && cd B) && push`) does not make the match start with the `(`. JOB_BLOCK runs on the text
    // with its closed `{ }` groups removed, so a closed brace in the job (`if (1) {}`, `@{}`) does not hide the block.
    const before = masked.slice(0, m.index!);
    const piped = m.groups!.soft !== undefined || /^\||[(`]/.test(m.groups!.hard ?? '') || endsInPipe(before) || insideSubshell(before)
      || JOB_BLOCK.test(withoutClosed(before, CLOSED_BRACES)) || REMOTE_AFTER_BLOCK.test(masked.slice(end));
    // The PowerShell cmdlet (Set-Location or its alias sl), not the shared cd name: only it earns the push relaxation of whereAt. It must also
    // surely run: only the start of the text or a `;` stands before its name. Any other join before it (&&, ||, a pipe, a continued line) can skip it.
    const name = /^([\s;&|(]*)(?:Set-Location|sl)[ \t]/i.exec(m[0]);
    cds.push({ end, target, piped, setLoc: name !== null && /(?:^|;)\s*$/.test(masked.slice(0, m.index! + name[1].length)) });
  }
  return { cds, unknown, masked };
}

/** A cd target that is one literal absolute folder: no variable, home, glob, substitution or escape the shell expands. */
const LITERAL_ABS_DIR = /^(?:'(?:[A-Za-z]:[\\/]|\/)[^']*'|"(?:[A-Za-z]:[\\/]|\/)[^"$`]*"|(?:[A-Za-z]:[\\/]|\/)[^\s$`~*?%'"]*)$/;

/** Where a segment that starts at `from` runs: only a cd that ends before the segment counts, never one in or after it. */
function whereAt(pos: CdPositions, from: number, pushRelax = false): Where {
  const before = pos.cds.filter((c) => c.end <= from);
  // Seat ruling 12-09 (push only): ONE unconditional Set-Location to a literal absolute folder, joined to the push by `;` alone, is the final folder.
  // Nothing else joins (||, |, &, a block, a second cd, a variable path): those stay loose and the push is also judged in the payload cwd.
  const settled = pushRelax && before.length === 1 && before[0].setLoc && !before[0].piped && LITERAL_ABS_DIR.test(before[0].target)
    && !pos.unknown.some((end) => end <= from) && /^[ \t]*;[ \t]*$/.test(pos.masked.slice(before[0].end, from));
  return {
    cds: before.map((c) => c.target),
    unknown: pos.unknown.some((end) => end <= from),
    loose: !settled && before.some((c) => c.piped || looseJoin(pos.masked.slice(c.end, from))),
  };
}

/** The folder a push runs in: the payload cwd moved by each cd before the push, in order (the last absolute one wins). */
function pushDir(cwd: string, cds: string[], shell: 'bash' | 'pwsh'): string {
  return cds.reduce((dir, target) => moveTo(dir, target, shell), cwd);
}

/** True when a remote of the checkout is the CCv3 fork. Throws when git cannot list the remotes (the caller denies a gated shape). */
function isCcv3Checkout(deps: Deps, dir: string): boolean {
  const r = deps.git(dir, ['remote', '-v']);
  if (r.status !== 0) throw new Error(`git remote -v failed in ${dir} (exit ${r.status})`);
  return r.stdout.split(/\r?\n/).some((line) => {
    const url = line.split(/\s+/)[1] ?? '';
    const m = /github\.com[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
    return m !== null && m[1].toLowerCase() === CCV3_REPO;
  });
}

// ---------- app folders (tap-scope.ts) ----------

/**
 * A folder outside CCv3: covered or not, the entry key, and the registry file when it could not be used. `github`: the github field of the
 * entry (F5): the key repo of a remote URL with no github.com slug whose owner/repo equals it. Seat review 1, item 4: `corrupt` is a file
 * that exists but does not parse (read twice): a push, create or merge here is DENIED (registryCorruptDeny). `notice` is a MISSING file
 * named by LANE_REGISTRY_PATH: an allow with the one notice line.
 */
interface Place { covered: boolean; entryKey: string; github: string | null; corrupt: string | null; notice?: string }
const NOT_COVERED: Place = { covered: false, entryKey: '', github: null, corrupt: null };
const TOP_ARGS = ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'];
const COMMON_ARGS = ['rev-parse', '--path-format=absolute', '--git-common-dir'];

/** The coverage of each folder, once per call (item 5): keyed by the per-call Deps that decide() builds. */
const PLACES = new WeakMap<Deps, Map<string, Place>>();

/**
 * Coverage of a folder the caller has found is NOT a CCv3 checkout. No tapScope, or a missing registry: not covered, and no git runs.
 * F8: no git runs either unless a live entry root holds the folder by the path test (underLiveRoot: files only). From there on a git
 * throw is AppScopeError (scope app-push), and so is a root that cannot be read.
 */
function appPlace(deps: Deps, dir: string): Place {
  if (!deps.tapScope) return NOT_COVERED;
  let memo = PLACES.get(deps);
  if (!memo) PLACES.set(deps, (memo = new Map()));
  const known = memo.get(dir);
  if (known) return known;
  const scope = deps.tapScope;
  const place = inApp(deps, () => readPlace(deps, scope, dir));
  memo.set(dir, place);
  return place;
}
type TapScopeDeps = NonNullable<Deps['tapScope']>;
function readPlace(deps: Deps, scope: TapScopeDeps, dir: string): Place {
  const reg = scope.registry();
  if (reg.state === 'corrupt') return { ...NOT_COVERED, corrupt: reg.file };
  if (reg.state === 'missing') return reg.envPath ? { ...NOT_COVERED, notice: reg.file } : NOT_COVERED;
  if (!underLiveRoot(dir, reg, scope)) return NOT_COVERED;
  try {
    const { top, main } = repoRoots(deps, dir);
    const cov = coverageOf({ toplevel: top, worktreeMainRoot: main, isCcv3: false }, reg, { realpath: scope.realpath });
    return cov.covered ? { covered: true, entryKey: cov.entryKey ?? '', github: cov.github ?? null, corrupt: null } : NOT_COVERED;
  } catch (err) {
    throw err instanceof AppScopeError ? err : new AppScopeError(err);
  }
}

/** The main root named by a common dir: its parent when it is <root>/.git (a relative answer is resolved against the folder), else null. */
function rootOfCommon(dir: string, common: string): string | null {
  const commonDir = common === '' || absoluteText(common) ? common : resolve(dir, common);
  return /[\\/]\.git$/.test(commonDir) ? commonDir.replace(/[\\/]\.git$/, '') : null;
}

/**
 * The toplevel and the main root of the repo of `dir`. F7: inside <root>/.git, --show-toplevel fails while --git-common-dir answers, so
 * the parent of the common dir is the root. When neither gives a root (a bare repo, a folder git cannot read) the folder, which the path
 * test put under a live root, cannot be judged: AppScopeError.
 */
function repoRoots(deps: Deps, dir: string): { top: string; main: string | null } {
  const r = deps.git(dir, TOP_ARGS);
  const [top = '', common = ''] = r.status === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()) : [];
  if (top !== '') return { top, main: rootOfCommon(dir, common) };
  const c = deps.git(dir, COMMON_ARGS);
  const root = c.status === 0 ? rootOfCommon(dir, c.stdout.trim()) : null;
  if (root === null) throw new AppScopeError(new Error(`the repo root of ${at(dir)} cannot be read (no work tree, and no <root>/.git common dir)`));
  return { top: root, main: root };
}
/**
 * The verdict of a push, create or merge in a folder that is not covered: the registry-corrupt deny (seat review 1, item 4; scope app-push
 * for a push, off the tap path, so hard; other for a create or merge, read with the home flags by homeRead), else an allow, with the notice
 * of a missing file named by LANE_REGISTRY_PATH.
 */
function passOf(place: Place, dir: string, scope: Scope): Decision {
  if (place.corrupt) return registryCorruptDeny(place.corrupt, dir, scope);
  return place.notice ? { action: 'allow', notice: place.notice } : ALLOW;
}
const registryCorruptDeny = (file: string, dir: string, scope: Scope): Deny => ({ ...deny('registry-corrupt', registryCorruptWhy(file, dir), scope), homeFlags: true });

/**
 * The first covered folder of the list, for a deny that fires in any checkout (cd-unexpanded, GIT_DIR). A CCv3 folder keeps today's text.
 * A git error (a timeout, the deadline) keeps today's text too, unless the path test (no git) puts the folder under a live root outside
 * the continuous-claude root: then the folder counts as covered, so the deny keeps scope app-push (fail closed).
 */
function coveredAmong(deps: Deps, dirs: string[]): string | null {
  const scope = deps.tapScope;
  if (!scope) return null;
  for (const dir of dirs) {
    try {
      if (isCcv3Checkout(deps, dir)) return null;
      if (appPlace(deps, dir).covered) return dir;
    } catch {
      if (underLiveRoot(dir, scope.registry(), scope, { outsideCcv3: true })) return dir;
    }
  }
  return null;
}

/**
 * git in one folder, for the ONE key rule of repo-identity.mjs (pushKey, ghKey through tap-scope.ts). app-ask.mjs runs the same rule over
 * the same git questions, so a tap it writes has the key this gate reads (fix round 1, F3 to F6).
 */
const gitIn = (deps: Deps, dir: string): GitRun => (args) => deps.git(dir, args);

/**
 * What a create or merge says about the repo (R5c). `named`: namedRepo of the whole raw text, as before the card (any CCv3 signal).
 * `repo` and `nonLiteral` (F1): read from the shape's own command only (its redirect-aware cut), where gh takes a repo, so a body, a
 * title, a heredoc or a chained gh call names no repo; plus a GH_REPO set in an earlier segment (fixer G, item 5).
 */
interface CmdRepo { named: string | null; repo: string | null; foreign: boolean; nonLiteral: boolean }
function cmdRepoOf(s: Shape, named: string | null, env: NodeJS.ProcessEnv): CmdRepo {
  const text = s.ftext ?? s.text ?? '';
  const mtext = s.fmtext ?? s.mtext ?? text;
  // A ready shape carries the whole text, so its repo is read from EVERY command segment and every GH_REPO of the text (ready-guard-followups, gap 5): a call for
  // another repo can then never use this folder's tap. Fail closed: any segment that names another repo, or two repos, never equals the key repo.
  const prior = s.kind === 'ready' ? mergePrior(s.prior ?? NO_PRIOR, priorGhRepo(text, mtext)) : (s.prior ?? NO_PRIOR);
  const repo = s.kind === 'ready' ? readyRepoOf(text, mtext, env, prior.repos) : commandRepo(text, mtext, env, prior.repos);
  return { named, repo, foreign: repo !== null && repo !== CCV3_REPO, nonLiteral: hasNonLiteralRepo(text) || CLUSTER_VAR_REPO.test(text) || prior.nonLiteral };
}
const mergePrior = (a: { repos: string[]; nonLiteral: boolean }, b: { repos: string[]; nonLiteral: boolean }): { repos: string[]; nonLiteral: boolean } =>
  ({ repos: [...new Set([...a.repos, ...b.repos])], nonLiteral: a.nonLiteral || b.nonLiteral });
/** commandRepo of each command segment (cut at ; & | and line ends, as commandRepo cuts), the repos united: one repo, or every slug sorted and joined by a space. */
function readyRepoOf(text: string, mtext: string, env: NodeJS.ProcessEnv, prior: readonly string[]): string | null {
  const starts = [0, ...[...mtext.replace(/>&|&>/g, '  ').matchAll(/[;&|\r\n]+/g)].map((m) => m.index + m[0].length)];
  const slugs = new Set<string>();
  for (const at of starts) for (const slug of (commandRepo(text.slice(at), mtext.slice(at), env, prior) ?? '').split(' ')) if (slug !== '') slugs.add(slug);
  return slugs.size === 0 ? null : [...slugs].sort().join(' ');
}
/**
 * Seat review 1, item 1: a variable after -R at the end of a short-flag cluster (-dR $R, -fR=%R%). hasNonLiteralRepo (checkpoint-shapes.ts,
 * frozen) needs a space before -R. Read only by appRepoFor (the app path): `nonLiteral` has no CCv3 reader.
 */
const CLUSTER_VAR_REPO = /(?:^|\s)-[A-Za-z]+R\s*=?["']?[^\s"']*(?:\$|\x60|%[A-Za-z_]\w*%)/;

const namesCcv3 = (repo: string | null): boolean => repo !== null && repo.split(' ').includes(CCV3_REPO);

/**
 * Which rule judges a create or merge in `dir` (fixer G, items 1 and 2). isCcv3Checkout is asked first, on every path:
 *   a CCv3 checkout       a gh segment that names another repo is denied (R5c, 'foreign') before any CCv3 signal of the whole text
 *                         counts; else the CCv3 rule. Coverage (appPlace) never runs for it, so its throw never gives a CCv3 call app-push.
 *   git cannot tell       (git remote -v fails) a text that names CCv3 keeps the CCv3 rule with no further git, as base did (it never
 *                         asked git then); any other text throws, as before.
 *   another folder        a text that names CCv3 keeps the CCv3 rule, except in a covered folder where only the gh segment's own repo
 *                         can name CCv3 (R9: a CCv3 URL in a --body does not open the CCv3 rule); else the app rule.
 */
function routeOf(deps: Deps, dir: string, cmd: CmdRepo): 'ccv3' | 'app' | 'foreign' {
  const named = cmd.named === CCV3_REPO;
  let ccv3: boolean;
  try {
    ccv3 = isCcv3Checkout(deps, dir);
  } catch (err) {
    if (named) return 'ccv3';
    throw err;
  }
  if (ccv3) return cmd.foreign ? 'foreign' : 'ccv3';
  if (!named) return 'app';
  return namesCcv3(cmd.repo) || !appPlace(deps, dir).covered ? 'ccv3' : 'app';
}

/**
 * The key repo of a create or merge in a covered folder (repo-identity.mjs ghKey: the FETCH repo of a remote, or the named repo when a
 * remote fetches it), with the offer that builds the same key (`base` plus --remote of that remote); or the deny: a variable repo, a named
 * repo no remote fetches, several remotes and none named, or a remote that fetches from one repo and pushes to another (F6).
 */
function appRepoFor(cmd: CmdRepo, deps: Deps, dir: string, place: Place, base: Offer): AppRepo | Deny {
  if (cmd.nonLiteral) return deny('repo-unreadable', appRepoUnreadableWhy(dir));
  const k = ghKey(gitIn(deps, dir), { named: cmd.repo, entryKey: place.entryKey, github: place.github });
  if (k.ok) return { key: k.key, offer: { ...base, remote: k.remote, ...aliasStop(deps, dir, place, k.key, k.remote) } };
  const offer: Offer = { ...base, remote: k.remote ?? '<remote>', ...aliasStop(deps, dir, place, k.key ?? '', k.remote ?? null) };
  if (k.why === 'repo-differs') return deny('repo-differs', appRepoDiffersWhy(deps, dir, cmd.repo ?? '', k.key ?? null, offer));
  if (k.why === 'fetch-push-differ') return deny('fetch-push-differ', appFetchPushWhy(deps, dir, k.remote ?? '', k.key ?? '', (k.pushKeys ?? []).map(String), offer));
  if (k.why === 'unnamed') return deny('repo-unnamed', appRepoUnnamedWhy(deps, dir, offer, k.key ?? null));
  return deny('repo-unnamed', appNoTargetWhy(deps, dir, k.remotes ?? [], offer));
}

/**
 * Fixer G, item 7: the stop line of an open-pr or merge offer whose key is local: because the remote is an SSH host alias and the entry has
 * no github field (app-ask refuses it; the way out is Dave's). Empty when the offer command can serve.
 */
function aliasStop(deps: Deps, dir: string, place: Place, key: string, remote: string | null): { stop?: string } {
  if (!key.startsWith('local:') || remote === null) return {};
  const url = fetchUrlOf(deps, dir, remote);
  return url !== null && needsGithubField(url, place.github) ? { stop: needsFieldLine(place.entryKey, remote) } : {};
}

/**
 * A git throw in a covered folder, after coverage is known: the catch reads decisions.enforce from the home copy only. `push` (the
 * default, a push or the coverage read): app-push joins the scopes. PR 566 round 2 (b, c): a throw inside a covered create or merge
 * carries push false, so it keeps scope other with the home flag, and the push flag does not judge it.
 */
class AppScopeError extends Error {
  constructor(readonly inner: unknown, readonly push = true) {
    super(String((inner as Error)?.message ?? inner));
    this.name = 'AppScopeError';
  }
}


// ---------- round 3 C1: the head and base of a create, read from one known place, once ----------

/**
 * The reading of a create: `bad` is the reason the words gh gets cannot be read whole (head-unresolved). `heads` and `bases`: every
 * distinct value named (the callers deny two or more, each with its own text).
 */
interface CreateRead { bad: string | null; heads: string[]; bases: string[] }
const CREATE_BOOL = new Set(['--draft', '-d', '--fill', '-f', '--fill-first', '--fill-verbose', '--web', '-w', '--no-maintainer-edit', '--dry-run', '--editor', '-e']);
const CREATE_VALUE = new Set(['--title', '-t', '--body', '-b', '--body-file', '-F', '--label', '-l', '--assignee', '-a', '--reviewer', '-r',
  '--milestone', '-m', '--project', '-p', '--head', '-H', '--base', '-B', '--repo', '-R', '--template', '-T', '--recover']);
const CREATE_SHORT_BOOL = 'dwef';
const CREATE_SHORT_VALUE = 'tbFlarmpHBRT';
const API_CREATE_KEYS = new Set(['head', 'base', 'title', 'body', 'draft', 'maintainer_can_modify', 'issue']);
const API_BOOL = new Set(['--paginate', '--slurp', '--silent', '--verbose', '-i', '--include']);
const CLI_CREATE_RE = /\bgh\s+pr\s+(?:create|new)\b/i;
const API_CMD_RE = /\bgh\s+api\b/i;
/** A value that is not a literal: cmd.exe %VAR% (the shell forms are caught by unmodelled). */
const NOT_LITERAL_RE = /%[^%\s]+%/;
const BAD = (why: string): CreateRead => ({ bad: why, heads: [], bases: [] });

/** `gh pr create|new <args>`: every word is a known flag or a value of one. -F is --body-file. */
function cliCreateRead(args: string, pwsh: boolean): CreateRead {
  const words = pairedWords(args, pwsh);
  if (words === null) return BAD('an unpaired quote');
  return cliCreateOfWords(words);
}
/** The head and base of `gh pr create|new` from its already-split words. */
function cliCreateOfWords(words: string[]): CreateRead {
  const heads: string[] = [];
  const bases: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-') || w === '-') return BAD(`a word gh pr create does not take (${w})`);
    if (/^-[A-Za-z]{2,}/.test(w)) {
      const c = clusterOf(w, words[i + 1], CREATE_SHORT_BOOL, CREATE_SHORT_VALUE);
      if (c === null) return BAD(`a flag this gate does not know (${w})`);
      // -dH x and -dHx name a head (-B a base) as the long flag would.
      if (c.letter === 'H') heads.push(c.value!);
      if (c.letter === 'B') bases.push(c.value!);
      i += c.used;
      continue;
    }
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    const name = eq > 0 ? w.slice(0, eq) : w;
    if (CREATE_BOOL.has(name) && eq < 0) continue;
    if (!CREATE_VALUE.has(name)) return BAD(`a flag this gate does not know (${name})`);
    const value = eq > 0 ? w.slice(eq + 1) : words[++i];
    if (value === undefined) return BAD(`${name} with no value`);
    if (name === '--head' || name === '-H') heads.push(value);
    if (name === '--base' || name === '-B') bases.push(value);
  }
  return headAndBase(heads, bases);
}

/** A head or base value that is empty or not literal is bad; else every distinct value. An empty base (--base "") counts as none, as before. */
function headAndBase(heads: string[], bases: string[]): CreateRead {
  if (heads.some((v) => v === '' || NOT_LITERAL_RE.test(v))) return BAD('a head value that is empty or not a literal');
  const named = bases.filter((b) => b !== '');
  if (named.some((v) => NOT_LITERAL_RE.test(v))) return BAD('a base value that is not a literal');
  return { bad: null, heads: [...new Set(heads)], bases: [...new Set(named)] };
}

/** `gh api .../pulls <args>`: fields only from the known keys; an unknown word, --input, a head or base from a file (=@) or head_repo is bad. */
function apiCreateRead(rest: string, pwsh: boolean): CreateRead {
  const words = pairedWords(rest, pwsh);
  if (words === null) return BAD('an unpaired quote');
  return apiCreateOfWords(words);
}
/** The head and base of `gh api .../pulls` from its already-split words after `api`. */
function apiCreateOfWords(words: string[]): CreateRead {
  const heads: string[] = [];
  const bases: string[] = [];
  let endpoint = false;
  for (let i = 0; i < words.length; i++) {
    const r = apiWord(words[i], words[i + 1], endpoint);
    if ('bad' in r) return BAD(r.bad);
    if (r.used === -1) { endpoint = true; continue; }
    i += r.used;
    if (r.field === null) continue;
    const eq = r.field.indexOf('=');
    const key = eq > 0 ? r.field.slice(0, eq) : r.field;
    if (!API_CREATE_KEYS.has(key)) return BAD(`a field this gate does not know (${key})`);
    const value = eq > 0 ? r.field.slice(eq + 1) : '';
    if ((key === 'head' || key === 'base') && value.startsWith('@')) return BAD(`a ${key} read from a file (${key}=@...)`);
    if (key === 'head') heads.push(value);
    if (key === 'base') bases.push(value);
  }
  return headAndBase(heads, bases);
}

/**
 * The head and base a create names, from the raw tail of its command (rawTail: up to the next ; | newline or && outside quotes, so a
 * head after 2>&1 is in it). The reader is the one of the EARLIER gh call: a quoted title that names gh pr new does not make an api create
 * a CLI one. A create that only the quotes-deleted view shows, or a text the allowlist refuses (unmodelled), is bad. gh's
 * {owner}/{repo}/{branch} placeholders are allowed, as in the merge read.
 */
function createRead(text: string, pwsh = false): CreateRead {
  const cli = CLI_CREATE_RE.exec(text);
  const api = API_CMD_RE.exec(text);
  const isCli = cli !== null && (api === null || cli.index < api.index);
  const m = isCli ? cli : api;
  if (m === null) return BAD('the create can only be read with its quotes deleted');
  if (!GH_PREFIX_OK.test(text.slice(0, m.index))) return BAD('the gh call is run by another program (a wrapper such as bash -c, pwsh -Command or cmd /c), which reads the words again');
  const rest = text.slice(m.index + m[0].length);
  if (unmodelled(rest.replace(/\{(?:owner|repo|branch)\}/g, 'x'), pwsh)) return BAD(CREATE_CHAR_WHY);
  return isCli ? cliCreateRead(rest, pwsh) : apiCreateRead(rest, pwsh);
}
const CREATE_CHAR_WHY = 'a character whose effect this gate cannot read the same way in bash and PowerShell (outside quotes only letters, digits, - _ . / = : and spaces; no $, backtick or backslash in double quotes; no redirect, &, non-ASCII or CR)';
const createBadWhy = (dir: string, why: string): string =>
  `the head or base of this create cannot be read as gh reads it in ${dir}: ${why}. Name the head and base once, in the plain form: gh pr create --head <branch> --base <base> ..., or gh api .../pulls -X POST -f head=<branch> -f base=<base> .... A body made by $(...) or a heredoc is refused: pass it as a file with --body-file <path> or -F body=@<path>, with forward slashes in the path. ${PLAIN_WAY_OUT}`;

/** The branch of a named head (its `owner:` prefix dropped), else the checked-out branch. */
function readBranch(named: string | null, deps: Deps, dir: string): string {
  if (named) return named.replace(/^[^:\s]+:/, '');
  const r = deps.git(dir, ['branch', '--show-current']);
  if (r.status !== 0) throw new Error('git branch --show-current failed');
  return r.stdout.trim();
}
// ---------- a plain commit before the push, in the same command ----------

const COMMIT_GIT = gitCallRe('commit');
const COMMIT_SAFE = safeCallRe('commit', PUSH_WRAPPERS, '', 'gi');
const READ_VERB = '(?:status|diff|log|show|rev-parse)';
const READ_GIT = gitCallRe(READ_VERB);
const READ_SAFE = safeCallRe(READ_VERB, PUSH_WRAPPERS, '', 'gi');
/** The only commit arguments a chained commit may have: a message by file or text, and quiet. Nothing that stages, amends or names a path. */
const COMMIT_MSG = String.raw`(?:-[Fm]\s+${VAL}|--(?:file|message)(?:=|\s+)${VAL})`;
const COMMIT_ARGS_RE = new RegExp(String.raw`^(?:\s+(?:-q|--quiet))*\s+${COMMIT_MSG}(?:\s+(?:-q|--quiet|${COMMIT_MSG}))*\s*$`);
const CD_SEG_RE = /^\s*(?:cd|Set-Location|sl|chdir|pushd|Push-Location)\s+\S/i;
/** 'stage' comes only from stageKind (shipFlow, a text choice); segmentKind never returns it. */
type SegKind = 'cd' | 'commit' | 'push' | 'read' | 'stage' | 'other';

/** The call that opens a segment (no env prefix, no `then`, no wrapper word). Null when the segment opens with something else. */
function openCall(ms: string, rs: string, git: RegExp, safe: RegExp): { opts: string; end: number } | null {
  const kinds: [RegExp, (token: string) => boolean][] = [[git, isGitToken], [safe, (t) => isSafeToken(t, PUSH_WRAPPERS)]];
  for (const [re, valid] of kinds) {
    for (const m of ms.matchAll(re)) {
      if (m[1].trim() !== '') continue;
      const tokenStart = m.index! + m[1].length;
      if (!valid(rs.slice(tokenStart, tokenStart + m[2].length))) continue;
      const optsStart = tokenStart + m[2].length;
      return { opts: rs.slice(optsStart, optsStart + m[3].length), end: m.index! + m[0].length };
    }
  }
  return null;
}

/** What one command segment is. Anything that is not plainly one of the kinds is 'other'. `ms` is the masked view, `rs` the raw text. */
function segmentKind(ms: string, rs: string): SegKind {
  // A group, a redirect or an expansion can hide a second command. $ and a backtick are checked in the raw text, because a quoted $( ) still runs.
  if (/[(){}<>]/.test(ms) || /[$`]/.test(rs)) return 'other';
  if (CD_SEG_RE.test(ms)) return 'cd';
  const commit = openCall(ms, rs, COMMIT_GIT, COMMIT_SAFE);
  if (commit) return commit.opts.trim() === '' && COMMIT_ARGS_RE.test(rs.slice(commit.end)) ? 'commit' : 'other';
  if (openCall(ms, rs, PUSH_GIT, PUSH_SAFE)) return 'push';
  const read = openCall(ms, rs, READ_GIT, READ_SAFE);
  return read && read.opts.trim() === '' ? 'read' : 'other';
}

/**
 * True when the command commits what is staged and only then pushes, so the tree the push sends is the INDEX tree read now, not HEAD's
 * (HEAD is still the parent while the hook runs). Every segment must be plain: one cd at most, before the first commit; plain commits
 * (segmentKind); pushes; read-only git. Every commit comes before every push, and only && joins the commit to the push (a failed commit
 * must stop it; `;`, a newline or `||` would still push HEAD). A `|`, a lone `&` (background) or any other segment
 * (git add, a checkout, a script, a commit with --amend or -a) gives false, and the push keeps the HEAD tree rule.
 */
function commitPrecedesPush(raw: string, shell: 'bash' | 'pwsh'): boolean {
  const segs = segmentsOf(raw, shell);
  if (segs === null) return false;
  const { seq, before } = segs;
  const firstCommit = seq.indexOf('commit');
  const lastPush = seq.lastIndexOf('push');
  const firstPush = seq.indexOf('push');
  if (seq.includes('other') || firstCommit < 0 || firstPush < 0 || seq.lastIndexOf('commit') > firstPush) return false;
  // A failed commit must stop the push: `;`, a newline or `||` would still run it and send HEAD's tree. Only && joins the commit to the push.
  if (before.slice(firstCommit + 1, lastPush + 1).some((op) => op !== '&&')) return false;
  const cds = seq.flatMap((k, i) => (k === 'cd' ? [i] : []));
  return cds.length === 0 || (cds.length === 1 && cds[0] < firstCommit);
}

/**
 * True when every segment of the command is a cd, a read-only git call or a push, with at least one push. Only then does "Push only" apply:
 * nothing in the command can stage, commit or move HEAD before the push, so the tree pushed is the HEAD tree the tap bound. A redirect, a
 * trailing command, an add, a commit, a merge or any 'other' segment gives false, and the Push only tap does not count (fail closed).
 */
function pushesAlone(raw: string, shell: 'bash' | 'pwsh'): boolean {
  const segs = segmentsOf(raw, shell);
  return segs !== null && segs.seq.includes('push') && segs.seq.every((k) => k === 'cd' || k === 'push' || k === 'read');
}

/** 2>&1 and 1>&2 only join two outputs and write no file. Blanked (same length) so the segment reading does not see a redirect or a lone &. */
const FD_DUP = /(^|\s)[12]?>&[12](?=\s|$)/g;
/** The text with each 2>&1 or 1>&2 blanked, same length. */
const fdBlank = (raw: string): string => raw.replace(FD_DUP, (m: string, lead: string) => lead + ' '.repeat(m.length - lead.length));
/**
 * Fix round 3 (fixer H, advisor review): true when nothing in the command can switch the branch, make a tag or write config before a push:
 * every segment is a cd, read-only git, a plain commit or a push (pushesAlone or commitPrecedesPush), with 2>&1 allowed. A covered push
 * earns the no-tap allow only in such a command; the gate reads @{push}, the tags and the config as they are when the hook runs.
 */
function steadyCommand(raw: string, shell: 'bash' | 'pwsh'): boolean {
  const view = fdBlank(raw);
  return pushesAlone(view, shell) || commitPrecedesPush(view, shell);
}

/**
 * Round 3 C4: true when nothing the gate does not model can change HEAD, the branch or the tree before a push runs. Either the command
 * is the modelled commit-then-push (commitPrecedesPush: the index rule), or every step before the LAST step that names a push is a cd,
 * a read-only git call or a push, joined by ; && or ||. What follows the last push (a pipe, 2>&1, a git log) cannot change what it
 * sends. A pipe or a lone & before it, a group, a redirect, another program or any other step before it: false.
 */
function stateModelled(raw: string, shell: 'bash' | 'pwsh', ctx: { parsed?: Deps['parsed']; remoteIsLocal?: (name: string) => boolean } = {}): boolean {
  const r = pushPrefix(raw, shell, ctx.remoteIsLocal);
  return r !== null && !r.localPush && r.pipeOk && !consumerSubstitutes(ctx.parsed) && (r.plain || commitPrecedesPush(r.prefix, shell));
}
/**
 * Port step 4 (PB-1, round 3 limit :2418): a call that follows the last push in a pipe holds a `$( )` or backtick substitution, also inside
 * double quotes, where the quote-masked text of pushPrefix shows a plain word. The spans come from the parser. A parse with errors says nothing.
 */
function consumerSubstitutes(parsed: Deps['parsed']): boolean {
  if (!parsed) return false;
  return Object.values(parsed.byDialect).some((r) => {
    if (!r || r.errors.length > 0) return false;
    const lastPush = Math.max(-1, ...r.calls.filter((c) => progName(c.words[0]?.lit) !== null && c.words.some((w) => (w.lit ?? '').toLowerCase() === 'push')).map((c) => c.start));
    return lastPush >= 0 && r.calls.some((c) => c.start > lastPush && c.place.pipe && r.substs.some((s) => s.from >= c.start && s.to <= c.end));
  });
}
/** PB-5: how many different remote names of earlier pushes get one `git remote get-url` each; more than this is denied (the way out: name the URL or push alone). */
const MAX_REMOTE_LOOKUPS = 4;
/** C1: the git calls of all the remote lookups of one text (names times folders times two reads); past this the remote counts as local (deny). */
const MAX_LOOKUP_CALLS = 16;
/** C1 (A2): below this many ms of hook time left no lookup starts and the remote counts as local (deny): a hook killed at 10 s writes no deny. */
const REMOTE_LOOKUP_RESERVE_MS = 1500;
/** A read with less than this timeout is not started (the clock deny stands). */
const REMOTE_LOOKUP_MIN_MS = 200;
/**
 * CLI run 1 finding 3 (seat ruling): an answer of `git remote get-url` is NETWORK only when it is clearly network: a scheme:// other than file, or an scp-like
 * host:path (a host of two characters or more, so a drive letter is no host, and no slash before the first colon). Every other answer is local: file://, a relative
 * path, a drive path, an empty or odd answer. LOCAL_REMOTE is not changed (it separates remote names from paths at the push words). Union: the old test still counts.
 */
const URL_SCHEME = /^([a-z][a-z0-9+.-]*):\/\//i;
const SCP_LIKE = /^(?:[^\s/\\:@]+@)?[^\s/\\:]{2,}:/;
const clearlyNetwork = (url: string): boolean => { const m = URL_SCHEME.exec(url); return m ? m[1].toLowerCase() !== 'file' : SCP_LIKE.test(url); };
function answerIsLocal(stdout: string): boolean {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  return lines.length === 0 || lines.some((l) => LOCAL_REMOTE.test(l) || !clearlyNetwork(l));
}
/**
 * PR C1 (A1, A3, A2): is a remote NAME of an earlier push a local path? A name is local when ANY of these says so: its fetch URL (git remote get-url),
 * or one of its push URLs (git remote get-url --push --all), in the payload folder OR in any folder the text moves to (cd, -C: rawDirs, more folders, never fewer).
 * A git read in the payload folder that throws or times out counts as local (deny, as before). A fetch read that ends with an error means this folder has no
 * such remote; a push read that ends with an error after a good fetch read counts as local (the two answers disagree). The clock, and a cap on the number of
 * reads, count as local too. A folder that only the union adds (rawDirs: a cd or -C target, with spelling variants that may not exist) can only add a deny:
 * a read there that fails because the folder does not exist (MissingCwdError of makeGit, or ENOENT) gives no remote and is skipped; any other throw (ETIMEDOUT, ENOBUFS) is unknown and
 * counts as local (seat read of f8842ee8, finding 1). The answer of the payload folder, which main gives, is never lost.
 */
function remoteNameIsLocal(deps: Deps, cwd: string, extraDirs: string[], name: string, budget: { left: number }): boolean {
  for (const dir of [cwd, ...extraDirs.filter((d) => d !== cwd)]) {
    const own = dir === cwd;
    for (const args of [['remote', 'get-url', name], ['remote', 'get-url', '--push', '--all', name]]) {
      if (budget.left <= 0) return true;
      // CLI run 1 finding 2: each read gets a timeout bounded by the hook time left (never 0: spawnSync reads 0 as no timeout); too little time left is the clock deny.
      let opts: GitReadOpts | undefined;
      if (deps.scanLeft) {
        const left = deps.scanLeft();
        const timeout = Math.min(GIT_TIMEOUT_MS, left - 1000);
        if (left < REMOTE_LOOKUP_RESERVE_MS || timeout < REMOTE_LOOKUP_MIN_MS) return true;
        opts = { timeout };
      }
      budget.left -= 1;
      try {
        const g = deps.git(dir, args, opts);
        if (g.status !== 0) { if (args.length === 3) break; return true; }
        if (answerIsLocal(g.stdout)) return true;
      } catch (e) { if (own || !(e instanceof MissingCwdError || errCode(e) === 'ENOENT')) return true; break; } // only a folder that does not exist has no remote; a timeout or a full buffer is unknown
    }
  }
  return false;
}
/**
 * The text up to the end of the LAST step that names a push (null when no step names one), whether every step before it is a cd, popd,
 * a read-only git call or a push joined by ; && or || (`plain`), and whether a push before it goes to a local path (`localPush`). What
 * follows the last push (a pipe, 2>&1 | Select-Object) cannot change what it sends, so commitPrecedesPush reads the prefix: the
 * commit-and-push flow with a trailing pipe is the index rule; so is commit && push && commit (the last commit is after the push).
 * Accepted over-deny: a step after the push that names the word push (git push ... | Select-String push) becomes the last named step.
 */
function pushPrefix(raw: string, shell: 'bash' | 'pwsh', remoteIsLocal?: (name: string) => boolean): { prefix: string; plain: boolean; localPush: boolean; pipeOk: boolean } | null {
  const view = fdBlank(joinContinuations(raw, shell));
  const masked = maskQuoted(view, shell === 'pwsh' ? 'PowerShell' : 'Bash');
  const steps: { kind: SegKind | 'popd'; named: boolean; op: string; end: number; raw: string }[] = [];
  let from = 0;
  let pending = '';
  for (const [start, next] of [...[...masked.matchAll(/[;&|\r\n]+/g)].map((m) => [m.index!, m.index! + m[0].length] as const), [view.length, view.length] as const]) {
    const ms = masked.slice(from, start);
    const rs = view.slice(from, start);
    // A step names a push when its quotes-deleted text holds the word (git "push" is a push too).
    if (ms.trim() !== '') { steps.push({ kind: /^\s*(?:popd|Pop-Location)\s*$/i.test(ms) ? 'popd' : segmentKind(ms, rs), named: /\bpush\b/i.test(squashQuotes(rs)), op: pending, end: start, raw: rs }); pending = ''; } else pending += ms;
    pending += masked.slice(start, next);
    from = next;
  }
  // Only the steps BEFORE the last step that names a push are C4's business. The words of that step itself (a wrapper, $B, git "push")
  // are read by the push reader (its tap path and C3), not here.
  const last = steps.map((s) => s.named).lastIndexOf(true);
  if (last < 0) return null;
  // popd and Pop-Location only move the folder: the position reader judges them (position-unknown), so they count as a cd here.
  const plain = steps.slice(0, last).every((s) => s.kind === 'cd' || s.kind === 'read' || s.kind === 'push' || s.kind === 'popd')
    && steps.slice(1, last + 1).every((s) => !s.op.includes('|') && !/(?<!&)&(?!&)/.test(s.op));
  // Seat fix 6: a push step before the last one that pushes to a local path (git push . HEAD:x, git push ../r main) moves a local branch.
  const tool = shell === 'pwsh' ? 'PowerShell' : 'Bash';
  const earlier = steps.slice(0, last).filter((s) => s.kind === 'push').flatMap((s) => pushShapesOf(s.raw, tool).map((p) => p.push?.remote ?? ''));
  // PB-5 (limit :2401): a remote NAME can point at a local folder in git config. Each different name of an earlier push is asked once (git remote get-url); more than MAX_REMOTE_LOOKUPS names deny.
  const names = [...new Set(earlier.filter((rm) => rm !== '' && !LOCAL_REMOTE.test(rm) && !/[:/]/.test(rm)))];
  const localPush = earlier.some((rm) => LOCAL_REMOTE.test(rm)) || (remoteIsLocal !== undefined && (names.length > MAX_REMOTE_LOOKUPS || names.some(remoteIsLocal)));
  // CLI :2394 (Dave 2026-11-15, "Fix now"): both sides of a pipe run at the same time, so a step the last push pipes into can move HEAD
  // before the push reads it. Each step of that pipe chain must be a listed read-only program (first word of the masked step), with no
  // file redirect (a null target is fine) and no command substitution or block in it.
  let pipeOk = true;
  // Seat read of f1e57235: a single & (background) puts the push in the background with every step joined to it by |, && or ||, so
  // the next step runs at the same time. A trailing & with no step after it is the same (the push is not done when the next command
  // runs). The first ; newline or single & after the last push decides: a & refuses; a ; or a newline ends the list, and the push is done.
  if (backgroundAfter([...steps.slice(last + 1).map((s) => s.op), pending])) pipeOk = false;
  for (let i = last + 1; i < steps.length && /(?<!\|)\|(?!\|)/.test(steps[i].op); i++) {
    const ms = masked.slice(steps[i].end - steps[i].raw.length, steps[i].end);
    if (!PIPE_CONSUMER.test(ms.trim().split(/\s+/)[0] ?? '') || /[$`@({<]/.test(ms.replace(/\$null\b/gi, '')) || fileRedirect(ms)) pipeOk = false;
  }
  return { prefix: view.slice(0, steps[last].end), plain, localPush, pipeOk };
}
/**
 * CLI :2394, seat list (2026-11-15): the read-only programs a push may pipe its output into. Not Tee-Object, ForEach-Object, node or git;
 * not sort (seat read of f1e57235: sort -o writes a file with no redirect; 0 of 588 measured pushes pipe into sort).
 */
const PIPE_CONSUMER = /^(?:Select-Object|Select-String|Out-String|Out-Null|tail|head|cut|grep|findstr|wc|more)$/i;
/** True when, in the separators after the last push, a single & comes before the first ; or newline (the push runs in the background). */
function backgroundAfter(ops: string[]): boolean {
  for (const op of ops) {
    const m = /(?<!&)&(?!&)|[;\r\n]/.exec(op);
    if (m !== null) return m[0] === '&';
  }
  return false;
}
/** A > or >> to a file: a target other than $null, /dev/null or NUL. 2>&1 is blanked before (fdBlank). */
const fileRedirect = (ms: string): boolean => [...ms.matchAll(/[0-9*]?>{1,2}\s*(\S*)/g)].some((m) => !/^(?:\$null|\/dev\/null|nul)$/i.test(m[1]));
/** A push remote that is a path on this machine, not a remote name: ., .., ./x, ../x, /x, ~, a drive letter, file:, a backslash. */
const LOCAL_REMOTE = /^(?:\.{1,2}(?:[\\/]|$)|[\\/~]|[A-Za-z]:|file:)|\\/i;
const PUSH_STATE_WHY = 'a step before this push, or a step that runs at the same time (a pipe, a background &), can change the branch, HEAD or the tree it sends (a checkout, a reset, a merge, a commit joined by ; or ||, a group, a pipe or another program), and this gate reads them before the command runs. Run the branch change and the push as two commands; run git push as its own command: git push <remote> <branch>. For a commit: commit first, push in a separate command: commit in one command (git add <files> then git commit -F <file>), and push in the next command (git push <remote> <branch>), after the Commit and push question.';
const PUSH_CHECKOUT_WHY = 'the commit before this push runs in one checkout and the push in another (or the checkout of the push folder cannot be read), so the tree it sends cannot be judged. Commit and push in two commands, or push from the same folder: git commit ...; git push <remote> <branch>.';

/**
 * Round 3 C4 (R3-b): true when the push folder and every folder the chained commit can run in are one checkout: rev-parse
 * --show-toplevel is equal (2 git calls for the common case). A failed call is false.
 */
function sameCheckout(deps: Deps, commitDirs: string[], dir: string): boolean {
  const top = (d: string): string | null => {
    const r = deps.git(d, ['rev-parse', '--path-format=absolute', '--show-toplevel']);
    return r.status === 0 && r.stdout.trim() !== '' ? r.stdout.trim() : null;
  };
  // Seat fix 7: the bound is a count of git calls, not a clock: the push folder and at most 2 commit folders (3 calls). More: false.
  if (commitDirs.length === 0 || commitDirs.length > 2) return false;
  const push = top(dir);
  return push !== null && commitDirs.every((c) => top(c) === push);
}

const ADD_GIT = gitCallRe('add');
const ADD_SAFE = safeCallRe('add', PUSH_WRAPPERS, '', 'gi');
/** segmentKind, plus 'stage' for a git add and 'commit' for any git commit (no group, redirect or expansion): the ship flow text only. */
function stageKind(ms: string, rs: string): SegKind {
  const k = segmentKind(ms, rs);
  if (k !== 'other' || /[(){}<>]/.test(ms) || /[$`]/.test(rs)) return k;
  if (openCall(ms, rs, COMMIT_GIT, COMMIT_SAFE)) return 'commit';
  return openCall(ms, rs, ADD_GIT, ADD_SAFE) ? 'stage' : 'other';
}
/**
 * Coordinator review of seat ruling a (11-13): true when the command is the Commit and push flow: git add calls and at least one git
 * commit, all before the push, with only cd and read-only git beside them. A "Commit and push" tap is the way out there, so it keeps
 * the ship text. Text only: the tap rule (chained, alone) is unchanged.
 */
function shipFlow(raw: string, shell: 'bash' | 'pwsh'): boolean {
  const segs = segmentsOf(fdBlank(raw), shell, stageKind);
  if (segs === null || segs.seq.includes('other')) return false;
  const firstPush = segs.seq.indexOf('push');
  const lastCommit = segs.seq.lastIndexOf('commit');
  return firstPush >= 0 && lastCommit >= 0 && Math.max(lastCommit, segs.seq.lastIndexOf('stage')) < firstPush;
}

/** The kinds of the command's segments and the operators before each, or null when a pipe or a lone & (background) is present. */
function segmentsOf(raw: string, shell: 'bash' | 'pwsh', kindOf: (ms: string, rs: string) => SegKind = segmentKind): { seq: SegKind[]; before: string[] } | null {
  const view = joinContinuations(raw, shell);
  const masked = maskQuoted(view, shell === 'pwsh' ? 'PowerShell' : 'Bash');
  if (masked.includes('|') || /(?<!&)&(?!&)/.test(masked)) return null;
  const seq: SegKind[] = [];
  const before: string[] = []; // before[i]: the operators and blanks between segment i-1 and segment i
  let from = 0;
  let pending = '';
  const breaks = [...masked.matchAll(/[;&\r\n]+/g)].map((m) => [m.index!, m.index! + m[0].length] as const);
  for (const [start, next] of [...breaks, [view.length, view.length] as const]) {
    const ms = masked.slice(from, start);
    if (ms.trim() !== '') { seq.push(kindOf(ms, view.slice(from, start))); before.push(pending.trim()); pending = ''; } else pending += ms;
    pending += masked.slice(start, next);
    from = next;
  }
  return { seq, before };
}

// ---------- the judgment ----------

const shellOf = (input: HookInput): 'bash' | 'pwsh' => ((input.tool_name || input.tool) === 'PowerShell' ? 'pwsh' : 'bash');
const ALLOW: Decision = { action: 'allow' };

/**
 * Create: the open-pr decision for (branch, head of the branch), or the standing yes (standingYes, CCv3 only). A create from main, or outside CCv3 and every covered folder, is not gated.
 * In a CCv3 checkout a create that names another repo is denied (R5c). Outside CCv3 the covered-folder rule decides (judgeAppCreate).
 */
/** The allow with no tap of its own that one decide() call found (a standing yes, or a ready by the Land tap; per-call Deps, as READY_PENDING): the audit line of the log. */
const STANDING = new WeakMap<Deps, string>();
/** The draft create of `repo` when the whole command is one plain `gh api` call of the Bash or PowerShell tool (unmodelled refuses a second command, a pipe or a redirect), else null. */
function loneDraftOf(input: HookInput, repo: string): DraftCreate | null {
  const tool = input.tool_name || input.tool;
  const raw = String(input.tool_input?.command ?? '').trim();
  if ((tool !== 'Bash' && tool !== 'PowerShell') || !/^gh\s+api\s/.test(raw) || /[\r\n]/.test(raw)) return null;
  const rest = raw.replace(/^gh\s+api\s/, '');
  const pwsh = tool === 'PowerShell';
  // Counsel T1: PowerShell reads '' inside '...' (and "" inside "...") as one literal quote; pairedWords joins the pieces instead. Deny, never parse.
  if (pwsh && /''|""/.test(rest)) return null;
  const words = unmodelled(rest, pwsh) ? null : pairedWords(rest, pwsh);
  return words === null ? null : draftCreateOf(words, repo);
}
/** The text of the body file of a draft create, or null. */
const draftBody = (input: HookInput, deps: Deps, dir: string, create: DraftCreate): string | null =>
  deps.readFile(resolve(dir, shellOf(input) === 'pwsh' ? create.bodyPath : gitBashPath(create.bodyPath)));
/**
 * The standing yes: the whole command is one plain `gh api` draft create of CCv3 (loneDraftOf), its head is the pushed head, and a pre-pr stamp, the
 * body file and a seat GO row all match it. Null: every check passed.
 * Else the name of the check that did not (the deny text prints it). Any doubt or error keeps the tap.
 */
function standingYes(input: HookInput, deps: Deps, dir: string, branch: string, head: string): string | null {
  let check = 'command form';
  try {
    if (input.agent_id) return 'main session only';
    if (!deps.goRows) return 'seat GO row';
    const create = loneDraftOf(input, CCV3_REPO);
    if (create === null || create.head !== branch) return check;
    // CLI run 1 (minor): the create names CCv3, but the folder must be a CCv3 checkout too. A git failure throws and the catch denies.
    check = 'checkout';
    if (!isCcv3Checkout(deps, dir)) return check;
    check = 'pushed head';
    const pushed = deps.git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/fork/${branch}^{commit}`]);
    const top = deps.git(dir, ['rev-parse', '--show-toplevel']);
    if (pushed.status !== 0 || pushed.stdout.trim() !== head || top.status !== 0 || top.stdout.trim() === '') return check;
    check = 'body file';
    const body = draftBody(input, deps, dir, create);
    const stampFile = join(top.stdout.trim(), '.claude', 'cache', 'pre-pr', 'stamp.json');
    if (body === null) return check;
    check = 'pre-pr stamp';
    const stamp = deps.readFile(stampFile);
    if (!stampProves(stamp, head, body, (deps.now ?? Date.now)(), deps.readFile(`${stampFile}.void`))) return bodyDiffers(stamp, head, body) ? 'body file' : check;
    check = 'seat GO row';
    return hasGoRow(deps.goRows(head), head) ? null : check;
  } catch {
    return check;
  }
}

/** The contract of an app on refs/heads/main of the CCv3 clone in the home folder, or null. A git failure throws. */
function contractOnMain(deps: Deps, repo: string): AppContract | null {
  const main = deps.git(join(deps.home, 'continuous-claude'), ['show', 'refs/heads/main:review-router.config.json']);
  return appContractIn(main.status === 0 ? main.stdout : null, repo);
}
/** The results of appStandingYes that give no hint in the deny text: this app or this caller has no no-tap form, or Dave has his own word on this open. */
const NO_APP_FORM = new Set(['app contract', 'main session only', 'answer of Dave']);
/**
 * The standing yes of an app (Dave, 12-27, card app-one-click). `place` says that the folder is a registered app, and `repo` is the key repo of the create. All must
 * hold: a valid contract for this repo on refs/heads/main of the CCv3 clone in the home folder (never the config of the app, never a branch); the remote of the create is
 * the remote of that contract, and it pushes to the same repo; the whole command is one plain draft create into main (loneDraftOf); <remote>/<branch> is the
 * head; the body file and the stamp of this checkout match it (stampProves with the app rule). No GO row: the seat does not read app heads.
 * Dave's own word on this head wins (decisionHeld): an open question, or an answer that is no yes, asked with or without the base, keeps the tap.
 * Null: every check passed. Else the name of the check that did not. Any doubt or error keeps the tap.
 */
function appStandingYes(input: HookInput, deps: Deps, dir: string, place: Place, repo: AppRepo, branch: string, head: string): string | null {
  let check = 'main session only';
  try {
    if (input.agent_id) return check;
    check = 'answer of Dave';
    if (decisionHeld({ step: 'open-pr', keys: ['main', null].map((base) => openPrKey({ repo: repo.key, branch, base })), head, isYes: isOpenPrLabel })) return check;
    check = 'app contract';
    const contract = contractOnMain(deps, repo.key);
    if (contract === null || contract.remote !== repo.offer.remote) return check;
    check = 'command form';
    const create = loneDraftOf(input, repo.key);
    if (create === null || create.head !== branch) return check;
    check = 'pushed head';
    const to = pushKey(gitIn(deps, dir), { remote: contract.remote, branch, entryKey: place.entryKey, github: place.github });
    const pushed = deps.git(dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/${contract.remote}/${branch}^{commit}`]);
    if (!to.ok || to.key !== repo.key || pushed.status !== 0 || pushed.stdout.trim() !== head) return check;
    check = 'body file';
    const body = draftBody(input, deps, dir, create);
    if (body === null) return check;
    check = 'pre-pr stamp';
    const stampFile = join(repoRoots(deps, dir).top, '.claude', 'cache', 'pre-pr', 'stamp.json');
    const stamp = deps.readFile(stampFile);
    // A marker that is there and cannot be read voids the stamp, as in app-ask.mjs: the empty text does not parse.
    const voidFile = `${stampFile}.void`;
    const marker = deps.readFile(voidFile) ?? (deps.fileExists?.(voidFile) === true ? '' : null);
    if (stampProves(stamp, head, body, (deps.now ?? Date.now)(), marker, { cliReview: contract.cliReview })) return null;
    return bodyDiffers(stamp, head, body) ? 'body file' : check;
  } catch {
    return check;
  }
}
/** The step that repairs a check of appStandingYes. Every other check: run the form alone. */
const APP_FORM_FIX: Record<string, string> = {
  'pushed head': 'Push this head to the remote of the app contract first.',
  'body file': 'The body file is not the one that pre-pr checked: run pre-pr again with this body file.',
  'pre-pr stamp': 'Run pre-pr on the pushed head with this body file first. Its summary must pass too (.claude/cache/pre-pr/summary.md).',
};
/**
 * Before the open-pr text of an app whose contract gives it the no-tap form: the check that did not pass, its repair, and the form. The question to Dave comes after it, as
 * the second way, so that a dev who can repair the check spends no click. It quotes no stamp and no body.
 */
const appStandingWhy = (check: string, repo: string): string =>
  `No-tap form: ${check} did not pass. ${APP_FORM_FIX[check] ?? 'Run the form alone, from the app folder.'} Then this draft needs no question to Dave. The form: gh api repos/${ghRepoArg(repo)}/pulls -X POST -F draft=true -F head=<branch> -F base=main -F body=@<file> -f title=<title>. Else: `;

function judgeCreate(s: Shape, deps: Deps, dir: string, cmd: CmdRepo, input: HookInput): Decision {
  const route = routeOf(deps, dir, cmd);
  // Round 3 C1 (seat ruling A): both paths read the head from the raw tail, not from the &-cut text.
  if (route === 'app') return judgeAppCreate(s.tail ?? s.ftext ?? s.text!, s.pwsh === true, deps, dir, cmd, input, s.read);
  if (route === 'foreign') return deny('repo-foreign', goThereWhy(cmd.repo!));
  const tool = input.tool_name || input.tool || 'Bash';
  const shellText = readShellCommand(input);
  const raw = shellText.kind === 'command' ? shellText.text : '';
  const reads = readCreates(tool.startsWith('mcp__plugin_desktop-commander') ? raw : blankInertQuotes(raw, tool), tool);
  // This gate has no body rule, and its route already judged the repo of an {owner}/{repo} api path: pre-pr-gate refuses both.
  // Such an entry is left to the old check, which judged each create of the command on its own shape.
  const plainPr = onePrCreate(raw, tool);
  const left = (r: (typeof reads)[number]): boolean => r.verdict === 'unread' && (r.field === 'body' || plainPr);
  // Seat ruling N14: an old deny stays a deny. Where the reader also calls the create unread, its text says what to fix.
  const hard = reads.filter((r) => r.verdict === 'unread' && !left(r));
  const say = (d: Decision): Decision => (d.action === 'deny' && hard.length > 0 ? { ...d, reason: deny(d.pattern, createRefusal(hard) ?? '').reason } : d);
  // G4: the CCv3 head is read from the base cut (any & ends it), as in base main 7a0e2f34. Round 3 C1: from one known place, once.
  const cr = s.read ?? createRead(s.tail ?? s.text!, s.pwsh === true);
  if (cr.bad !== null) return say(deny('head-unresolved', createBadWhy(dir, cr.bad)));
  if (cr.heads.length > 1) return say(deny('head-unresolved', createBadWhy(dir, `two head values (${cr.heads.join(', ')}); gh takes the last`)));
  const branch = readBranch(cr.heads[0] ?? null, deps, dir);
  // Seat ruling A (card stamp-check-in-decision-gate): the old checks run first and keep their texts. Where they would allow, the shared strict reader
  // (the one pre-pr-gate uses) judges again: an unread create or more than one create is refused, and the tap is checked for the head the reader names,
  // with no early allow for the branch main.
  const first = openPrFor(branch, true, s, deps, dir, input);
  if (first.action === 'deny') return say(first);
  if (reads.length === 0 || hard.length > 0) return deny('head-unresolved', createRefusal(reads.filter((r) => !left(r))) ?? '');
  // Each create of the command needs the tap of its own head (the one-create rule is pre-pr-gate's: one tap spend there).
  for (const read of reads.filter((r): r is ReadCreate => r.verdict === 'read')) {
    const named = readBranch(read.head, deps, dir);
    // Seat ruling B1: the branch main stays not gated only when both readings say main and the create names no owner and no other repo.
    const ownMain = read.owner === '' && (read.repo === '' || read.repo.toLowerCase() === CCV3_REPO.toLowerCase());
    if (named === branch && (branch !== 'main' || ownMain)) continue;
    const d = openPrFor(named, false, s, deps, dir, input);
    if (d.action === 'deny') return d;
  }
  return first;
}

/** The open-pr tap (or the standing yes) of one head branch of a CCv3 create. `allowMain`: the branch main is not gated by the old reading of the text. */
function openPrFor(branch: string, allowMain: boolean, s: Shape, deps: Deps, dir: string, input: HookInput): Decision {
  // An empty head (detached HEAD, or no head the text names) cannot be tied to a tap: deny, never allow.
  if (branch === '') return deny('head-unresolved', `the head branch of this create cannot be named in ${dir} (detached HEAD?), so its open-pr decision cannot be found. Name the head (gh pr create --head <branch>) or run the command from the repo on a branch.`);
  if (branch === 'main' && allowMain) return ALLOW;
  const r = deps.git(dir, ['rev-parse', `${branch}^{commit}`]);
  if (r.status !== 0) return deny('head-unresolved', `cannot read the head of ${branch} in ${dir}, so its open-pr decision cannot be found. Run the command again from the repo.`);
  const head = r.stdout.trim();
  const d = decisionRead({ step: 'open-pr', key: decisionKey({ branch }), head });
  if (d && isOpenPrLabel(d.label)) return ALLOW;
  const failed = standingYes(input, deps, dir, branch, head);
  if (failed !== null) {
    const text = String(input.tool_input?.command ?? '');
    const hint = /\bgh\s+api\b[\s\S]*\/pulls\b/.test(text) && !/\bgh\s+pr\s+(?:create|new)\b/.test(text) ? standingWhy(failed) : '';
    return deny('open-pr', openPrWhy(branch, head) + hint);
  }
  STANDING.set(deps, `standing open-pr yes: ${branch} at ${head.slice(0, 7)} (pre-pr stamp and seat GO row), no tap`);
  return ALLOW;
}

/**
 * Card decision-gate-origin-repo-aware, part 4: the repo a land of land-pr.ps1 is for. The script takes -Repo (the GitHub repo, default the CCv3 repo)
 * and -RepoPath (the clone every git step runs in), and checks that they name one repo. The gate reads the repo from the land text, not from the folder
 * of the session, so the tap of an app PR is found from a CCv3 folder. Fail closed: two -Repo values, a value the shell expands, a -Repo that is not
 * owner/name, and a -RepoPath whose origin does not name -Repo are denied. No -Repo (or the CCv3 repo) keeps the CCv3 key, as before.
 */
function landRepoOf(text: string, deps: Deps, dir: string): { repo?: string } | Deny {
  const repos = [...new Set(flagValues(text, 'Repo').map((v) => v.toLowerCase()))];
  const paths = [...new Set(flagValues(text, 'RepoPath'))];
  const bad = (why: string): Deny => deny('land', `the repo of this land cannot be read from its text (${why}), so its land decision cannot be found. Name one literal -Repo <owner/name> and a -RepoPath whose origin is that repo.`);
  if (repos.length === 0) return {};
  if (repos.length > 1) return bad('two -Repo values');
  const repo = repos[0];
  if (hasUnexpandedPart(repo) || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo)) return bad(`-Repo ${repo.slice(0, 60)} is not a literal owner/name`);
  if (repo === CCV3_REPO) return {};
  for (const path of paths) {
    if (hasUnexpandedPart(path)) return bad('-RepoPath holds a variable or a glob');
    const url = fetchUrlOf(deps, resolve(dir, path), 'origin');
    if (url === null || keyRepo({ url }) !== repo) return bad(`the origin of -RepoPath ${path.slice(0, 80)} does not name ${repo}`);
  }
  return { repo };
}

const RAW_CCV3_WHY = (pr: string | null): string => `a merge by REST or GraphQL has no tap path in CCv3: it skips the READY check, the CI wait and the combined check. Run the land script: pwsh -File scripts/github/land-pr.ps1 -Pr ${pr ?? '<n>'}. Dave's tap comes first (node scripts/github/ship-ask.mjs land --pr ${pr ?? '<n>'} --json).`;
const RAW_NO_REPO_WHY = 'this merge names its repository by a node id or a variable, not in plain text, so this gate cannot tell which repository it merges. Run the land script with its repository (land-pr.ps1 -Pr <n> -Repo <owner/name>), or, for an app repository, the plain merge with the pinned head after Dave\'s tap: gh api -X PUT repos/<owner>/<name>/pulls/<n>/merge -f sha=<head>.';
const RAW_APP_BRANCH_WHY = 'a branch merge into main has no pull request, so no tap of Dave can stand for it. Open a pull request, then merge it with its tap: gh api -X PUT repos/<owner>/<name>/pulls/<n>/merge -f sha=<head>.';

/**
 * A raw merge (card guard-older-gaps, Seat rulings of 12-25). CCv3 has no tap path. An app repo keeps the tapped merge with a pinned head, because
 * most app repos have no land contract. A form that does not name its repo in plain text is denied everywhere. The URL names the repo, as -R does for gh.
 */
function judgeRawMerge(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo): Decision {
  const raw = shape.raw!;
  if (raw.repo === null) return deny('merge-raw', RAW_NO_REPO_WHY);
  // The keys and the folder's repo are lower case; an address may hold capitals.
  const named = raw.repo === 'folder' ? cmd.repo : raw.repo.toLowerCase();
  const ccv3Named = named !== null && named.toLowerCase() === CCV3_REPO.toLowerCase();
  const repo = ccv3Named ? CCV3_REPO : named;
  const target: CmdRepo = { ...cmd, repo, foreign: repo !== null && repo !== CCV3_REPO, named: ccv3Named ? CCV3_REPO : cmd.named };
  const route = routeOf(deps, dir, target);
  if (route === 'foreign') return deny('repo-foreign', goThereWhy(target.repo!));
  if (route === 'ccv3') return deny('merge-raw', RAW_CCV3_WHY(shape.pr));
  if (raw.endpoint === 'pull') return judgeAppMerge(shape, deps, dir, target);
  return homeRead(inApp(deps, () => coveredCall(deps, dir, () => deny('merge-raw', RAW_APP_BRANCH_WHY))));
}

/** Land or merge: a land decision for the PR whose label allows it (and whose head is the sha= of its own segment, when the segment has one). */
function judgeLand(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo, landText = ''): Decision {
  if (shape.raw) return judgeRawMerge(shape, deps, dir, cmd);
  // land-pr.ps1 is CCv3 only. A merge command is gated in a CCv3 checkout, when it names CCv3, or in a covered folder (judgeAppMerge).
  const route = shape.kind === 'merge' ? routeOf(deps, dir, cmd) : 'ccv3';
  if (route === 'app') return judgeAppMerge(shape, deps, dir, cmd);
  if (route === 'foreign') return deny('repo-foreign', goThereWhy(cmd.repo!));
  if (shape.pr === null) return deny('no-pr', NO_PR_WHY);
  if (shape.kind === 'merge' && shape.shaBad) return deny('merge-no-head', `PR #${shape.pr}: ${HEAD_UNREAD_WHY(shape.pr)} The Land question must be tapped first (ship-ask.mjs land --pr ${shape.pr} --json).`);
  const sha = shape.sha ?? undefined;
  // A raw merge with no sha= has no head to compare, so an old tap (a head that has since moved) could land a new head. land-pr.ps1 pins the head itself.
  if (shape.kind === 'merge' && !sha) return deny('merge-no-head', `${shape.pr ? `PR #${shape.pr}` : 'this PR'}: a raw merge command names no head, so Dave's tap cannot be tied to the head that would land. Run land-pr.ps1 -Pr ${shape.pr ?? '<n>'} (it pins the head), or pass the tapped head: gh api .../merge -f sha=<head>, gh pr merge --match-head-commit <head>. The Land question must be tapped first (ship-ask.mjs land --pr ${shape.pr ?? '<n>'} --json).`);
  // The land script names its own repo (-Repo, -RepoPath); a merge command keeps the CCv3 key (its repo rules are above).
  const target = shape.kind === 'land' ? landRepoOf(landText, deps, dir) : {};
  if ('action' in target) return target;
  const key = decisionKey({ ...target, pr: shape.pr });
  // The land row that a review pick writes (card high-pick-land-when-ready) licenses land-pr.ps1 only. A raw merge has no READY check, no CI wait and no seat go,
  // so it needs a Land-screen tap. Keep this label equal to LAND_PICK_LABEL in scripts/github/lib/decisions.mjs.
  const allowing = decisionRows(deps.env).filter((r) => r.step === 'land' && r.key === key && isLandLabel(r.label) && !(shape.kind === 'merge' && r.label === LAND_PICK_LABEL) && (!sha || r.head.toLowerCase() === sha));
  // A land row whose tree is `card:<hash>` is a card tap. It licenses the land script only, because only that script compares the card.
  if (shape.kind === 'merge' && allowing.some((r) => r.tree?.startsWith('card:'))) {
    return deny('land', `PR #${shape.pr}: a card tap licenses the land script only, because only that script compares the card. Run land-pr.ps1 -Pr ${shape.pr}.`);
  }
  if (allowing.length === 0) return deny('land', landWhy(shape.pr, 'repo' in target ? target.repo : undefined));
  // CCv3 has no tap path for a merge by gh api, also for a call that only the parser reads (bash -c '...'). Every older deny keeps its text.
  return shape.api ? deny('merge-raw', RAW_CCV3_WHY(shape.pr)) : ALLOW;
}

/** Create in a folder outside CCv3: when covered, "Open draft PR" for (key repo, branch, head), or the standing yes of the app (appStandingYes). Unlike CCv3, a create from main needs a tap too. */
function judgeAppCreate(text: string, pwsh: boolean, deps: Deps, dir: string, cmd: CmdRepo, input: HookInput, read?: CreateRead): Decision {
  return homeRead(inApp(deps, () => appCreate(text, pwsh, deps, dir, cmd, input, read)));
}
/** Fix round 6 (item 1): a deny for a covered folder reads decisions.enforce from the home copy only. */
const homeRead = (d: Decision): Decision => (d.action === 'deny' ? { ...d, homeFlags: true as const } : d);
/**
 * PR 566 round 2 (b, c): the coverage read of a create or merge, then its body. A throw after coverage is known (the coverage read's own
 * AppScopeError, or any throw in the body) leaves as AppScopeError with push false: the catch reads decisions.enforce from the home copy
 * only and keeps scope other. A throw before coverage is known stays as it is.
 */
function coveredCall(deps: Deps, dir: string, body: (place: Place) => Decision): Decision {
  let place: Place;
  try {
    place = appPlace(deps, dir);
  } catch (err) {
    throw err instanceof AppScopeError ? new AppScopeError(err.inner, false) : err;
  }
  if (!place.covered) return passOf(place, dir, 'other');
  try {
    return body(place);
  } catch (err) {
    throw new AppScopeError(err instanceof AppScopeError ? err.inner : err, false);
  }
}
function appCreate(text: string, pwsh: boolean, deps: Deps, dir: string, cmd: CmdRepo, input: HookInput, read?: CreateRead): Decision {
  return coveredCall(deps, dir, (place) => appCreateIn(text, pwsh, deps, dir, cmd, place, input, read));
}
function appCreateIn(text: string, pwsh: boolean, deps: Deps, dir: string, cmd: CmdRepo, place: Place, input: HookInput, read?: CreateRead): Decision {
  // PR 566 round 2 (a): gh takes the LAST of a repeated --head, the gate reads the first. Two different heads: no tap can name the one
  // that opens, so the create is denied before any head is read.
  // Round 3 C1: the head and base are read from one known place, once (createRead); a create the reader cannot read whole is denied.
  const cr = read ?? createRead(text, pwsh);
  if (cr.bad !== null) return deny('head-unresolved', createBadWhy(dir, cr.bad));
  const heads = cr.heads;
  if (heads.length > 1) return deny('head-unresolved', appManyHeadsWhy(dir, heads));
  // PR 566 review: an `owner:` head opens the PR from that owner's fork. The tap is keyed on the local branch and its local head, so it
  // cannot cover another fork's branch: denied before the prefix is dropped (readBranch keeps dropping it for the CCv3 path).
  const owner = /^([^:\s]+):/.exec(heads[0] ?? '')?.[1] ?? null;
  if (owner !== null) return deny('head-foreign', appHeadOwnerWhy(dir, owner));
  // The head first: every repo deny below then offers open-pr with the branch this create names (--head), not the checked-out one.
  const branch = readBranch(heads[0] ?? null, deps, dir);
  if (branch === '') return deny('head-unresolved', appHeadWhy(dir));
  // Fix round 5 (F8): the base the create names is in the key and in the offer (repo-identity.mjs openPrKey, the rule of app-ask).
  if (cr.bases.length > 1) return deny('base-unresolved', appManyBasesWhy(dir, cr.bases));
  const base = cr.bases[0] ?? null;
  const repo = appRepoFor(cmd, deps, dir, place, { sub: 'open-pr', branch, ...(base === null ? {} : { base }) });
  if ('action' in repo) return repo;
  const r = deps.git(dir, ['rev-parse', `${branch}^{commit}`]);
  if (r.status !== 0) return deny('head-unresolved', appHeadReadWhy(dir, branch));
  const head = r.stdout.trim();
  const d = decisionRead({ step: 'open-pr', key: openPrKey({ repo: repo.key, branch, base }), head });
  if (d && isOpenPrLabel(d.label)) return ALLOW;
  const why = appOpenPrWhy(deps, dir, repo, branch, head, base);
  const failed = appStandingYes(input, deps, dir, place, repo, branch, head);
  // The form opens a draft into main: a create that names another base gets no hint, or the dev opens the wrong pull request.
  const noForm = failed !== null && (NO_APP_FORM.has(failed) || CLI_CREATE_RE.test(text) || (base !== null && base !== 'main'));
  if (failed !== null) return deny('open-pr', noForm ? why : appStandingWhy(failed, repo.key) + why);
  STANDING.set(deps, `standing open-pr yes: ${repo.key}@${branch} at ${head.slice(0, 7)} (app contract and pre-pr stamp), no tap`);
  return ALLOW;
}

/** Merge in a folder outside CCv3: when covered, "Merge now (no READY check)" for (key repo, PR) at the head the command names. */
function judgeAppMerge(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo): Decision {
  return homeRead(inApp(deps, () => appMerge(shape, deps, dir, cmd)));
}
function appMerge(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo): Decision {
  return coveredCall(deps, dir, (place) => appMergeIn(shape, deps, dir, cmd, place));
}
function appMergeIn(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo, place: Place): Decision {
  if (shape.pr === null) return deny('no-pr', appNoPrWhy(dir));
  const repo = appRepoFor(cmd, deps, dir, place, { sub: 'merge', pr: shape.pr });
  if ('action' in repo) return repo;
  if (shape.shaBad) return deny('merge-no-head', `PR #${prose(shape.pr)} (folder ${at(dir)}): ${HEAD_UNREAD_WHY(shape.pr)}`);
  const sha = shape.sha ?? null;
  if (!sha) return deny('merge-no-head', appMergeNoHeadWhy(deps, dir, shape.pr, repo.offer));
  const key = decisionKey({ repo: repo.key, pr: shape.pr });
  // Part B (seat ruling 3): a ship-ask "Land now" or "Land when READY" tap under owner/name#pr counts too, for a raw merge that names the tapped head.
  // Card pick-ledger-key-repo (aegis, round 1): the land row of a review pick (LAND_PICK_LABEL) licenses land-pr.ps1 only, as in judgeLand: a raw merge has no READY check,
  // no CI wait and no seat go. A repo key that reads as the CCv3 key (a folder whose remote is an alias of CCv3) must not turn the pick row into a licence for a raw merge.
  const ok = decisionRows(deps.env).some((r) => r.step === 'land' && r.key === key && (isMergeNowLabel(r.label) || isLandLabel(r.label)) && r.label !== LAND_PICK_LABEL && r.head.toLowerCase() === sha);
  return ok ? ALLOW : deny('land', appMergeWhy(deps, dir, repo, shape.pr));
}

/** The ready tap of an app PR (app-ask.mjs ready). Anchored, as the other labels. */
export const isReadyLabel = (label: string): boolean => /^Mark ready for review(?: \(Recommended\))?$/.test(label);

/**
 * The PR-ready step (part B, seat ruling 2): in a covered app folder it needs Dave's ready tap, key owner/name#N (lowercase), step ready, used once.
 * The head is not read (no GitHub call in a PreToolUse hook): the offer stored it, and it is printed in the allow line as the audit record.
 * Dave's Land tap allows the step too (Dave, 12-27, card app-one-click): his NEWEST word on the PR, over every head, is a Land-screen yes (landTapOf). It is not
 * used up here: the land script reads it later, at the exact head. A review pick and "Merge now" are no Land-screen yes.
 * A CCv3 checkout is judged by pre-pr-gate (always denied there); an uncovered folder passes, as before.
 */
function judgeReady(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo): Decision {
  const route = routeOf(deps, dir, cmd);
  if (route === 'foreign') return deny('repo-foreign', goThereWhy(cmd.repo!));
  if (route === 'ccv3') return ALLOW;
  return homeRead(inApp(deps, () => coveredCall(deps, dir, (place) => appReadyIn(shape, deps, dir, cmd, place))));
}
/**
 * Before the ready text of an app with a contract: the Land question, because one click of Dave there covers both steps (landTapOf). The ready question costs a click
 * of its own. Empty for an app with no contract (the Land question refuses it), and on any doubt.
 */
function landFirstWhy(deps: Deps, repo: string, pr: string): string {
  const script = `${fwd(deps.home)}/continuous-claude/scripts/github/ship-ask.mjs`;
  if (!/^\d+$/.test(pr) || ghRepoArg(repo) !== repo || !SAFE_DIR.test(script)) return '';
  try {
    if (contractOnMain(deps, repo) === null) return '';
  } catch {
    return '';
  }
  return `One click covers ready and land: when the online checks are green, run node '${script}' land --pr ${pr} --repo ${repo} --json, ${ASK_HOW}, then run this command again after his Land click. Only when the pull request must be ready before that: `;
}
function appReadyIn(shape: Shape, deps: Deps, dir: string, cmd: CmdRepo, place: Place): Decision {
  if (shape.many === true) return deny('ready-many', `this command holds more than one "gh pr ready" call (folder ${at(dir)}), and Dave's ready tap names one PR. Run one ready per command: gh pr ready <n>, with its own tap.`);
  if (shape.pr === null) return deny('no-pr', `the PR number cannot be read from this command (folder ${at(dir)}), so its ready decision cannot be found. Name the PR number in the command (gh pr ready <n>). A # anywhere in the command also gives this: remove the comment.`);
  const repo = appRepoFor(cmd, deps, dir, place, { sub: 'ready', pr: shape.pr });
  if ('action' in repo) return repo;
  const key = decisionKey({ repo: repo.key, pr: shape.pr });
  const row = decisionRows(deps.env).find((r) => r.step === 'ready' && r.key === key && isReadyLabel(r.label));
  const land = row ? null : landTapOf(repo.key, key);
  if (land !== null) {
    STANDING.set(deps, `ready by the Land tap: ${key} (tapped at head ${land.head.slice(0, 7)})`);
    return ALLOW;
  }
  if (!row) return deny('ready', `no "ready" decision from Dave for PR #${prose(shape.pr)} of ${prose(repo.key)} (folder ${at(dir)}). ${landFirstWhy(deps, repo.key, shape.pr)}${askPart(deps, repo.offer, dir, (c) => `Ask him first: run ${c}, ${ASK_HOW}, then mark the PR ready only after he taps "Mark ready for review".`)} The tap is used once.`);
  // Single use (fix round 3, finding 1): the tap is NOT used here. The same tap can be found by several shapes of one command (the cwd and a cd target are one folder), and a
  // deny elsewhere in the command must leave it unused. decide() uses each pending tap once, after every shape is judged and only when the command is allowed.
  let pending = READY_PENDING.get(deps);
  if (!pending) READY_PENDING.set(deps, (pending = new Map()));
  pending.set(key, { key, head: row.head });
  return ALLOW;
}
/**
 * The Land tap that allows the ready step: the newest word of Dave on the PR, over the Land and the ready question, when it is a yes of the Land screen. Else null: a later
 * "Not now", "Keep open" or open question ends it. The land row of a review pick licenses the land script only. A CCv3 PR has its own ready path (pre-pr-gate).
 */
function landTapOf(repo: string, key: string): { head: string } | null {
  if (repo.toLowerCase() === CCV3_REPO.toLowerCase()) return null;
  const d = decisionNewest({ steps: ['land', 'ready'], key });
  return d?.step === 'land' && d.label !== null && isLandLabel(d.label) && d.label !== LAND_PICK_LABEL ? { head: d.head } : null;
}
/** The ready taps one decide() call found and has not used yet (per-call Deps, as CWDS). */
const READY_PENDING = new WeakMap<Deps, Map<string, { key: string; head: string }>>();
/**
 * Fix round 3, findings 1 and 3: use each pending ready tap once, after the whole command is judged. A deny uses nothing. A failed use is a deny (fail closed).
 * The audit text (the key and the head the offer stored) is the `audit` field of the allow, not `notice`: handle() reads `notice` as a missing registry file.
 */
function useReadyTaps(call: Deps, d: Decision): Decision {
  const pending = READY_PENDING.get(call);
  READY_PENDING.delete(call);
  if (d.action === 'deny' || !pending || pending.size === 0) return d;
  const audit: string[] = [];
  for (const t of pending.values()) {
    const used = decisionUse({ step: 'ready', key: t.key, head: t.head });
    if (!used.ok) return deny('ready', `Dave's ready tap for ${prose(t.key)} could not be used up (${prose(used.reason)}), so the step does not run. Ask him again.`);
    audit.push(`ready tap used: ${t.key} (offered at head ${t.head.slice(0, 7)})`);
  }
  return { ...d, audit: [...(d.audit ? [d.audit] : []), ...audit].join('; ') };
}

/**
 * `-C <path>` of a push: absolute as given, else under the directory the command acts in. A value with a backslash is raw (quotes still
 * on) and is unquoted by the rules of the shell; any other value was squashed already (pushShapesFrom), as in base.
 */
function resolveDir(base: string, value: string, shell: 'bash' | 'pwsh'): string {
  const raw = value.includes('\\') ? unquotePath(value, shell) : value;
  if (hasUnexpandedPart(value)) return UNEXPANDED + raw;
  const t = shell === 'bash' ? gitBashPath(raw) : raw;
  if (absoluteText(t)) return t;
  return isUnexpanded(base) ? base : resolve(base, t);
}

/**
 * Every folder a shape may run in. A cd in the text may never run (|| short-circuit, a failed cd, a comment) or may not last (a subshell,
 * a pipe, the background), so the shape is judged in the folder after each prefix of its cds. With no cd it is the payload cwd.
 * `dir` is a -C (or -Path) of the shape itself: it then moves each of them. Used by push, create, land and merge.
 * `loose`: a cd before the shape is joined to it by something other than && (looseJoin), so it can fail and the shape runs in the payload
 * cwd (or the folder of an earlier cd, which the prefixes already hold). The cwd is judged too, as planRun in pre-pr-gate does.
 */
function dirsAfter(cwd: string, cds: string[], shell: 'bash' | 'pwsh', loose: boolean, dir: string | null = null): string[] {
  const dirs = cds.length === 0 ? [cwd] : [...(loose ? [cwd] : []), ...cds.map((_, i) => pushDir(cwd, cds.slice(0, i + 1), shell))];
  return [...new Set(dirs.map((d) => (dir === null ? d : resolveDir(d, dir, shell))))];
}
const pushDirsOf = (p: PushShape, cwd: string, shell: 'bash' | 'pwsh'): string[] => dirsAfter(cwd, p.cds, shell, p.loose, p.dir);

const POSITION_WHY = 'popd, Pop-Location, cd - or a bare cd moves the folder to a place this text does not name, so the checkout this command runs in cannot be known. Run the command with one absolute cd (cd <full path> && ...) and no popd.';

/** Every deny of one create, land or merge: judged in each folder on its cd path. A position that is unknown is denied when CCv3 may be the place. */
function judgeAt(s: Shape, deps: Deps, cwd: string, shell: 'bash' | 'pwsh', named: string | null, input: HookInput): Decision[] {
  const at = s.at!;
  const cmd = cmdRepoOf(s, named, deps.env);
  const dirs = dirsAfter(cwd, at.cds, shell, at.loose);
  // An unexpanded cd target names a folder this hook cannot know: denied in any checkout (as pre-pr-gate: cannot expand). The land script reads no folder.
  const lost = dirs.find(isUnexpanded);
  if (lost !== undefined && s.kind !== 'land') return [unexpandedDeny(deps, [cwd, ...dirs], lost, 'other', 'other')];
  // judgeLand reads no folder for the land script, so a popd never blocks it: its PR tap alone decides.
  if (at.unknown && s.kind !== 'land') {
    const all = [...new Set([cwd, ...dirs])];
    const ccv3 = cmd.named === CCV3_REPO || all.some((d) => isCcv3Checkout(deps, d));
    // No CCv3 folder: a covered folder on the path denies too (R3a).
    return ccv3 ? [deny('position-unknown', POSITION_WHY)] : appPositionAt(deps, all, 'other', s.kind === 'create' ? { sub: 'open-pr' } : { sub: s.kind === 'ready' ? 'ready' : 'merge', pr: s.pr ?? '<pr>' });
  }
  // The land text: the shape's own command, else the whole command (a shape from the squashed view holds no text). Part 4 reads -Repo and -RepoPath from it.
  const whole = readCommand(input);
  const landText = s.kind === 'land' ? (s.ftext ?? s.text ?? (whole.kind === 'command' ? whole.text : '')) : '';
  return dirs.map((d) => (s.kind === 'create' ? judgeCreate(s, deps, d, cmd, input) : s.kind === 'ready' ? judgeReady(s, deps, d, cmd) : judgeLand(s, deps, d, cmd, landText)));
}

/**
 * The cd-unexpanded deny: the app text and scope when a folder of the list is covered (round 6, item 2: each judged alone, a home value
 * expanded by knownDirs, so a CCv3 cwd no longer hides a covered folder beside the value), else today's. The app deny is the tap path
 * (round 6): a force push is hard by the verb rule.
 */
function unexpandedDeny(deps: Deps, dirs: string[], lost: string, scope: Scope, appScope: Scope, soft = true): Deny {
  const dir = firstCovered(deps, knownDirs(dirs, deps.home));
  if (dir === null) return deny('cd-unexpanded', unexpandedWhy(lost), scope);
  const d: Deny = { ...deny('cd-unexpanded', unexpandedWhy(lost) + inAppFolder(dir), appScope), homeFlags: true };
  return soft ? { ...d, tapPath: true } : d;
}
/** Reviewer-2 item 3: a push is on the tap path only when nothing in it is a hard deny (subagent, force or delete, a wide or unsafe option, --repo, an o bundle, a widening option). */
const softPush = (p: PushShape, subagent: boolean): boolean => !subagent && !p.force && !p.unsafeOpt && !p.repoOpt && !p.oBundle && p.widerOpt === null;

/** Position unknown with no CCv3 folder on the path (the caller tested every one): a deny when one of the folders is covered (R3a). */
function appPositionAt(deps: Deps, dirs: string[], scope: Scope, offer: Offer): Decision[] {
  let notice: string | null = null;
  for (const dir of dirs) {
    const place = appPlace(deps, dir);
    if (place.covered) return [{ ...deny('position-unknown', inApp(deps, () => appPositionWhy(deps, dir, offer)), scope), homeFlags: true as const }];
    // Seat review 1, item 4: a corrupt registry denies the shape in a folder outside CCv3 (the caller found no CCv3 folder on the path).
    if (place.corrupt) return [registryCorruptDeny(place.corrupt, dir, scope)];
    notice ??= place.notice ?? null;
  }
  return notice === null ? [] : [{ action: 'allow', notice }];
}
const pushOffer = (p: PushShape): Offer => ({ sub: 'push', remote: p.remote });

/**
 * Every deny of one push: judged in each folder on its cd path (pushDirsOf). When a popd, Pop-Location, `cd -` or a bare cd comes before it the
 * folder is unknown (as in judgeAt): it is denied, tap or not, if the cwd or a folder on the known cd path is a CCv3 checkout. A -C that is
 * absolute names the folder itself, so the position does not matter and the push is judged there.
 */
/** `text`, `shell`: the command, for the move targets of each judged folder (ruling B). */
/** `flow`: the command is the Commit and push flow (shipFlow), so a not-alone push keeps the ship text. */
/**
 * `unregistered` (round 3 C3, item 10): every push folder of the call is resolved and under no registry root (pushFoldersUnregistered).
 * Only there does a push that moves the repo keep the old warning (the R18-C3 narrowing, Dave D1); elsewhere it is a hard deny.
 */
interface PushCtx { subagent: boolean; chained: boolean; alone: boolean; flow: boolean; text: string; shell: 'bash' | 'pwsh'; modelled: boolean; commitDirs?: string[]; unregistered?: boolean }
/** Round 3 C3 (item 10): a deny of a push whose checkout is unknown is hard, unless every push folder is a resolved unregistered one. */
const hardUnlessUnregistered = (d: Deny, unregistered: boolean | undefined): Deny => (unregistered ? d : hardOf(d));
function judgePushAt(s: Shape, deps: Deps, cwd: string, shell: 'bash' | 'pwsh', ctx: PushCtx, sink?: (d: Deny) => void): Decision[] {
  const { subagent, chained, alone } = ctx;
  // PR B (limit :2725): each deny goes to the caller's sink as soon as a folder is judged, so a throw in a LATER folder of the same push
  // keeps the deny found in an earlier one (the caller's sink is the list handle() reads in its catch).
  const emit = (d: Decision): Decision => { if (d.action === 'deny') sink?.(d); return d; };
  const p = s.push!;
  const dirs = pushDirsOf(p, cwd, shell);
  // Fix round 5 (F4, ruling B): git applies every -C in order. A chain folder the base reading (last -C) misses is judged too, when it is
  // covered (firstCovered: a CCv3 or uncovered chain folder adds nothing, so the base output stays). It comes first: a git throw in a
  // base folder then ends in the catch, which also reads the chain (pushUnderLiveRoot).
  const chainOnly = chainDirsOf(p, cwd, shell).filter((d) => !dirs.includes(d) && firstCovered(deps, [d]) !== null);
  const c4: PushCtx = { ...ctx, commitDirs: dirsAfter(cwd, p.cds, shell, p.loose, null) };
  const fromChain: Decision[] = [];
  for (const d of chainOnly) fromChain.push(emit(judgeAppPushAt(s, deps, d, subagent, chained, alone, ctx.flow, c4)));
  const lost = dirs.find(isUnexpanded);
  if (lost !== undefined) {
    // PowerShell (E2): a variable path in Set-Location may leave the push in a folder the text does not name. The known folders (the payload cwd, the
    // loose fallback) are judged too, and a deny there wins over the cd-unexpanded warning: the push may run where it would be denied.
    const known = shell === 'pwsh' ? dirs.filter((d) => !isUnexpanded(d)).map((d) => emit(judgePush(s, deps, d, c4))).filter((d) => d.action === 'deny') : [];
    if (known.length > 0) return known;
    return [unexpandedDeny(deps, [cwd, ...dirs], lost, 'push', 'app-push', softPush(p, subagent))];
  }
  const fixedByDir = p.dir !== null && resolveDir('/a', p.dir, shell) === resolveDir('/b', p.dir, shell);
  if (p.unknown && !fixedByDir) {
    const all = [...new Set([cwd, ...dirs])];
    const ccv3 = all.some((d) => isCcv3Checkout(deps, d));
    if (ccv3) return [intentDeny(p, subagent, deny('position-unknown', POSITION_WHY, 'push'))];
    // A covered folder on the path denies too (R3a). Else judge the known folders anyway, so a --git-dir or --work-tree push (p.moved) still denies.
    const app = appPositionAt(deps, all, 'app-push', pushOffer(p));
    if (app.some((d) => d.action === 'deny')) return app;
  }
  const result: Decision[] = [...fromChain];
  for (const d of dirs) result.push(emit(judgePush(s, deps, d, c4)));
  return result;
}

/** A remote name or URL: the upstream (origin, parcadei), the fork (fork, the CCv3 repo URL) or neither. */
function remoteKind(remote: string): 'origin' | 'fork' | null {
  const r = remote.toLowerCase();
  if (r === 'origin' || r.includes('parcadei')) return 'origin';
  return r === 'fork' || r.includes(CCV3_REPO) ? 'fork' : null;
}

/** The source or the destination of the refspec names a ref outside refs/heads and refs/tags (the shape drops refs/heads/ itself), or holds a wildcard. */
const outsideHeads = (p: PushShape): boolean => [p.src, p.branch].some((r) => typeof r === 'string' && ((r.startsWith('refs/') && !r.startsWith('refs/tags/')) || r.includes('*')));

/** A hard deny: it holds whatever decisions.enforcePush says (decide() asks hardAppDeny first). */
const hardOf = (d: Deny): Deny => ({ ...d, hard: true });

/**
 * The intent of a push judged BEFORE its folder is known (card prflow-push-blocks): the push has an early return (--git-dir, popd, GIT_DIR,
 * a cd alias) whose deny has scope push and so only warns while decisions.enforcePush is absent. Read from the shape alone (no git, no
 * folder): a subagent push, a literal origin or parcadei remote, a prefixed unsafe option, a force form, --repo. The target is unknown, so
 * a force form cannot be shown to be an own feature branch: it is hard. Returns the hard deny of the intent, else `fallback` unchanged.
 */
function intentDeny(p: PushShape, subagent: boolean, fallback: Deny): Deny {
  if (subagent) return hardOf(deny('subagent', SUBAGENT_WHY, 'push'));
  const r = (p.remote ?? '').toLowerCase();
  if (r === 'origin' || r.includes('parcadei')) return hardOf(deny('push-origin', PUSH_ORIGIN_WHY, 'push'));
  if (p.force || p.unsafeOpt || p.wideOpt) return hardOf(deny('push-unsafe', PUSH_UNSAFE_WHY, 'push'));
  if (outsideHeads(p)) return hardOf(deny('push-target-unresolved', PUSH_REFSPEC_WHY, 'push'));
  if (p.repoOpt) return hardOf(deny('push-target-unresolved', PUSH_REPO_OPT_WHY, 'push'));
  return fallback;
}

/**
 * Holdout scan of a CCv3 push (card prflow-push-blocks; seat conditions 3b). Runs only when both seams are present and the push is of a
 * `re/` branch, or the diff against fork/main touches an answer-key path. It reads the lines the branch ADDS (three dots: from the merge
 * base, so a merge of main adds nothing of main's), the commit messages of the range and the changed file names (an id can stand in a path).
 * Every failure is a hard deny: the id list unreadable or empty, a git read that fails, a diff over the size bound. The bound is by size
 * (files, bytes), never by a clock. The deny text and the log hold a COUNT only: no id, no title, no path.
 */
/** The most changed file names the scan reads (the names of every commit of the range, C5 read 1). */
const SCAN_MAX_FILES = 2000;
/**
 * C5 bounds (card coord-decision-gate-round3-content-scan, seat S-Q2): by size, never by a clock. The last 60 real branches on main had at
 * most 27 commits and 936,270 bytes of log text. A read over a bound is a hard deny with the bound in the text; a prefix is never scanned.
 */
const SCAN_MAX_COMMITS = 200;
const SCAN_MAX_BYTES = 8_000_000;
/** The content read gets min(SCAN_READ_MS, budget left - SCAN_RESERVE_MS); the names read min(GIT_TIMEOUT_MS, the same). */
const SCAN_READ_MS = 6000;
/** Kept back from the hook budget for the match (about 1.1 s on 10 MB) and the deny write, so a deny is written before the 10 s kill. */
const SCAN_RESERVE_MS = 1500;
/** Below this many ms for a read, the scan does not start it: it writes the clock deny instead. */
const SCAN_MIN_READ_MS = 300;
/** The start of each commit record in both reads (format %x01c5). A token or line that equals it is a commit, not a path or a diff line. */
const COMMIT_MARK = '\u0001c5';
/** Seat read 2, item 6: the full ref. A local branch or tag named fork/main would shadow the short name and empty the range. */
const FORK_MAIN = 'refs/remotes/fork/main';
const SPLIT_WAY_OUT = 'Every later push of this branch reads the same commits (the range is fork/main..head). Ways out: a new branch from fork/main that does not carry those commits, or a history rewrite with Dave\'s yes.';

/** Thrown by the budgeted git of the scan when the hook budget is gone before a read can start. */
class ScanClockError extends Error {}

/**
 * Seat read 2, item 3: EVERY git read of the scan (currentBranch, the chained path reads, rev-parse, show-ref, the logs, the tags) checks the
 * budget first and gets at most the time left, so their sum ends inside HOOK_BUDGET_MS - SCAN_RESERVE_MS. Absent scanLeft (tests): unchanged.
 */
function budgetedDeps(deps: Deps): Deps {
  if (!deps.scanLeft) return deps;
  const left = (): number => deps.scanLeft!() - SCAN_RESERVE_MS;
  return {
    ...deps,
    git: (cwd, args, opts) => {
      const ms = left();
      if (ms < SCAN_MIN_READ_MS) throw new ScanClockError('budget');
      return deps.git(cwd, args, { ...opts, timeout: Math.min(opts?.timeout ?? GIT_TIMEOUT_MS, ms) });
    },
  };
}

function scanHoldout(p: PushShape, deps: Deps, dir: string, branch: string, chained: boolean, alone: boolean): Deny | null {
  if (!deps.holdoutIds || !deps.answerKeyHits) return null;
  try {
    return scanHoldoutRead(p, budgetedDeps(deps), dir, branch, chained, alone);
  } catch (e) {
    // The budget gone, or a read that timed out: the clock text (a killed hook writes no deny).
    if (e instanceof ScanClockError || errCode(e) === 'ETIMEDOUT') return clockDeny(branch);
    // Any other throw in the scan path (a spawn error) is a hard deny: the catch path of handle() only warns in scope push.
    return hardOf(deny('holdout-scan-unavailable', `this push of ${branch} cannot be checked for holdout ids: a git read failed. Run the push again from the repo.`, 'push'));
  }
}

/**
 * The path union of a chained push: names against fork/main (three dots, HEAD), the staged names, the names changed against HEAD (a `commit -a`)
 * and the untracked names (a `git add -A` or `git add <new file>` in the chain). 'hit' = an answer-key path is in it; 'unreadable' = a git read
 * failed; 'too-large' = a list over the bound. No path is returned: the callers print a fixed text.
 */
function chainedAnswerKeyPaths(deps: Deps, dir: string): 'none' | 'hit' | 'unreadable' | 'too-large' {
  const reads: string[][] = [
    ['diff', '--name-only', '--no-renames', '-z', `${FORK_MAIN}...HEAD`],
    ['diff', '--name-only', '--no-renames', '-z', '--cached'],
    ['diff', '--name-only', '--no-renames', '-z', 'HEAD'],
    ['ls-files', '--others', '--exclude-standard', '-z'],
  ];
  const all = new Set<string>();
  for (const args of reads) {
    const r = deps.git(dir, args);
    if (r.status !== 0) return 'unreadable';
    for (const f of r.stdout.split('\0')) if (f) all.add(f);
    if (all.size > SCAN_MAX_FILES) return 'too-large';
  }
  return deps.answerKeyHits!([...all]).length > 0 ? 'hit' : 'none';
}

/** Round 3 C3 (item 15): a ref name without refs/heads/. PR B (limit :2799): git reads heads/<b> as refs/heads/<b> too, so both spellings go. */
const headName = (ref: string): string => ref.replace(/^(?:refs\/)?heads\//, '');
/**
 * Round 3 C3 (item 15): the push sends a re/ branch when the destination OR the source is re/. A source of HEAD (or @) is the checked-out
 * branch: one more git call, only for that form. A failed read of it throws (the scan's catch: a hard deny).
 */
function sendsRe(p: PushShape, deps: Deps, dir: string, branch: string): boolean {
  if (headName(branch).startsWith('re/')) return true;
  // The push reader gives src null for HEAD (HEAD:dst, or a bare push whose branch is already the current one).
  // A bare push (no branch) already has the current branch as `branch`: no second git call.
  if (p.src === null && p.branch === null) return false;
  const src = headName(p.src ?? 'HEAD');
  if (src.startsWith('re/')) return true;
  // Seat fix 4: HEAD or @ alone, or followed by ~, ^ or @ (HEAD~0, @^0, HEAD@{0}) names a commit of the checked-out branch.
  return /^(?:HEAD|@)(?:$|[~^@])/.test(src) && currentBranch(deps, dir).startsWith('re/');
}
const RE_NOT_ALONE_WHY = 'the push output goes to a pipe or a redirect, or another step runs in the same command, so this gate does not scan this form. Run the push with no pipe and no redirect, as its own command: git push <remote> <branch>.';

/**
 * C5 change 3: the tag refs the push names (refs/tags/<x>, or a name with a local tag of that name). Such a push sends that tag, and an
 * annotated tag's message is not in the commit log.
 */
function namedTags(p: PushShape, deps: Deps, dir: string): string[] {
  const out = new Set<string>();
  for (const r of [p.src, p.branch]) {
    if (typeof r !== 'string' || r === '') continue;
    if (r.startsWith('refs/tags/')) { out.add(r); continue; }
    if (r.startsWith('refs/') || /^(?:HEAD|@)(?:$|[~^@])/.test(r)) continue;
    // PR 612 critic hole 2: git resolves `tags/<t>` through its refs/<name> rule, so it names refs/tags/<t>.
    if (r.startsWith('tags/')) { out.add(`refs/${r}`); continue; }
    if (deps.git(dir, ['show-ref', '--verify', '--quiet', `refs/tags/${r}`]).status === 0) out.add(`refs/tags/${r}`);
  }
  return [...out];
}

/**
 * The tag text a scanned push can send (seat read 2, rules T1 to T3). --follow-tags and push.followTags send every annotated tag that points
 * at a commit reachable from the pushed ref, and main's commits are reachable from every branch. So:
 *   T1 an annotated tag reachable from the pushed sha (--merged <sha>): its name and its OWN message;
 *   T2 a lightweight tag: its name only (its %(contents) is a commit message, read in the range or on fork/main already);
 *   T3 a tag the push names: its target is the pushed sha, so --merged <sha> reads it by T1/T2; a force or wide form (how --tags reads):
 *      every tag by T1/T2.
 * A read that times out throws to the scan catch (the clock text).
 * A read that fails, times out or is over the bound returns a Deny.
 */
function tagText(wide: boolean, sha: string, deps: Deps, dir: string, stop: (pattern: string, why: string) => Deny): string | Deny {
  const fmt = '--format=%(refname)%00%(objecttype)%00%(contents)%00';
  const reads: string[][] = [wide ? ['for-each-ref', fmt, 'refs/tags'] : ['for-each-ref', fmt, '--merged', sha, 'refs/tags']];
  let text = '';
  for (const args of reads) {
    let t: { status: number; stdout: string };
    try {
      t = deps.git(dir, args, { timeout: GIT_TIMEOUT_MS, maxBuffer: SCAN_MAX_BYTES + 1 });
    } catch (e) {
      if (errCode(e) === 'ENOBUFS') return stop('holdout-scan-too-large', `its local tags are over ${SCAN_MAX_BYTES} bytes. ${SPLIT_WAY_OUT}`);
      throw e;
    }
    if (t.status !== 0) return stop('holdout-scan-unavailable', 'the local tags could not be read. Run the push again from the repo.');
    const f = t.stdout.split('\0');
    // Records of three fields: name, object type, contents. Only an annotated tag ("tag") gives its contents (T1, T2).
    for (let i = 0; i + 2 < f.length; i += 3) text += `${f[i].replace(/^\n+/, '')}\n${f[i + 1] === 'tag' ? `${f[i + 2]}\n` : ''}`;
  }
  return text;
}

/** The hard deny when the hook budget is gone before a read can run: a hook killed at 10 s writes no deny (seat change 2, F6). */
const clockDeny = (branch: string): Deny => hardOf(deny('holdout-scan-unavailable', `this push of ${branch} cannot be checked: the time of the hook ran out before its reads could run. Run the push again when the machine is less busy.`, 'push'));
/** F6 (seat 15:2x): shipTap makes at most two more git reads (2 s each). Below this many ms of budget the push is denied on the clock first. */
const SHIP_RESERVE_MS = 1500;

/** The error code of a failed git read (makeGit throws spawnSync's error: ENOBUFS over maxBuffer, ETIMEDOUT on the timeout). */
const errCode = (e: unknown): string => String((e as NodeJS.ErrnoException | undefined)?.code ?? '');

/**
 * The added text of a `git log -p --cc` output: commit records, file headers and every hunk line whose prefix columns hold a +. A removed or
 * context line is not read (it is in a parent, which is in the range or on fork/main). The prefix width is the count of @ in the hunk header
 * minus one: 1 for a normal diff, the parent count for a combined diff. The message is indented one space (%w(0,1,1)), so no message line can
 * start a diff or a hunk; a hunk header counts only inside a diff.
 */
function addedText(log: string): { text: string; binary: boolean } {
  const out: string[] = [];
  let inDiff = false;
  let binary = false;
  let width = 0; // 0: not in a hunk (a commit record or a file header: read whole)
  for (const line of log.split('\n')) {
    if (line.startsWith(COMMIT_MARK)) { inDiff = false; width = 0; out.push(line); continue; }
    if (line.startsWith('diff --')) { inDiff = true; width = 0; out.push(line); continue; }
    const at = inDiff ? /^(@{2,}) /.exec(line) : null;
    if (at) { width = at[1].length - 1; continue; }
    // --cc ignores --text: a binary file in a merge prints only this line, so its resolution cannot be read (measured on git 2.47).
    if (inDiff && width === 0 && /^Binary files (?:.* )?differ$/.test(line)) binary = true;
    if (width === 0) { out.push(line); continue; }
    // Only a line that is new against EVERY parent: a column with no + means the line equals that parent's line, which is read in its own
    // commit of the range or is on fork/main (a merge of main must not deny on main's own lines).
    if (line.slice(0, width) === '+'.repeat(width)) out.push(line);
  }
  return { text: out.join('\n'), binary };
}

function scanHoldoutRead(p: PushShape, deps: Deps, dir: string, branch: string, chainedCommit: boolean, alone: boolean): Deny | null {
  // The budget of every read here is budgetedDeps (seat read 2, item 3): a spent budget or a timeout throws to scanHoldout's clock deny.
  const isRe = sendsRe(p, deps, dir, branch);
  // `alone` is false when the command holds anything but cd, read-only git and pushes (a commit -a, an amend, a merge, a redirect):
  // such a command can change the branch before the push, so it counts as chained.
  const chained = chainedCommit || !alone;
  const stop = (pattern: string, why: string): Deny => hardOf(deny(pattern, `this push of ${branch} cannot be checked for holdout ids: ${why}`, 'push'));
  // A push chained after a commit is scanned at the head BEFORE that commit: its content is not on the branch yet. Fail closed for a re/ branch.
  if (isRe && chainedCommit) return stop('holdout-scan-unavailable', 'the same command also commits or changes the branch, so the new content cannot be read yet. Commit first, then push in a separate command.');
  // Round 3 C3 (builder A, seat Q4 option b): the same hard deny, with the real cause and its way out. No scan of a prefix (seat ruling).
  if (isRe && chained) return stop('holdout-scan-unavailable', RE_NOT_ALONE_WHY);
  // Item 4 (seat YES): a chained or not-alone push of a branch that is NOT re/ is scanned at the old head too, so its change can add or edit an
  // answer-key file the scan below never sees (`commit -am`, `git add <new file>`). Read the union of the paths and fail closed.
  if (!isRe && chained) {
    const hit = chainedAnswerKeyPaths(deps, dir);
    if (hit === 'unreadable') return stop('holdout-scan-unavailable', 'the same command also changes files, and the paths it can change could not be read. Commit first, push in a separate command.');
    if (hit === 'too-large') return stop('holdout-scan-too-large', `the same command also changes more than ${SCAN_MAX_FILES} files. Commit first, push in a separate command.`);
    if (hit === 'hit') return stop('holdout-chained-answer-key', 'the same command also changes an answer-key path, so the new content cannot be read yet. Commit first, push in a separate command.');
  }
  const ref = p.src ?? 'HEAD';
  // C5 F2: a source that starts with a dash was trusted to shipTap, which a push to main never reaches. Deny it here (git takes no such ref).
  if (ref.startsWith('-')) return stop('holdout-scan-unavailable', 'its source ref starts with a dash. Name the branch: git push <remote> <branch>.');
  const sha = deps.git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  // C5 change 3: a push that names a tag is a scanned class (its tag message and its commits). A force or wide form of a scanned push is how
  // --tags reads in CCv3: its log reads start from every local tag too (--tags), so a tagged commit outside the branch is read.
  const named = namedTags(p, deps, dir);
  // PR 612 critic hole 3: a force or wide form (--tags) is scanned on every branch, not only a re/ one (B9 ruling: no change to WIDE_LONG).
  const scanned = isRe || named.length > 0 || p.force;
  const allTags = scanned && p.force ? ['--tags'] : [];
  if (sha.status !== 0 || sha.stdout.trim() === '') return scanned ? stop('holdout-scan-unavailable', 'its head could not be read. Run the push again from the repo.') : null;
  const head = sha.stdout.trim();
  const range = `${FORK_MAIN}..${head}`;
  // C5 read 1 (items 9b, C10): the names and the count of every commit of the range, merge resolutions too (--cc).
  let names: { status: number; stdout: string };
  try {
    names = deps.git(dir, ['log', '--cc', '--root', '--name-only', '--no-renames', '-z', '--format=%x01c5%x00%H', ...allTags, range], { timeout: GIT_TIMEOUT_MS, maxBuffer: SCAN_MAX_BYTES + 1 });
  } catch (e) {
    if (errCode(e) === 'ENOBUFS') return stop('holdout-scan-too-large', `its commit list is over ${SCAN_MAX_BYTES} bytes. ${SPLIT_WAY_OUT}`);
    throw e;
  }
  if (names.status !== 0) return stop('holdout-scan-unavailable', 'the commits against fork/main could not be read. Run git fetch fork main in the repo, then push again.');
  const tokens = names.stdout.split('\0').map((t) => t.replace(/^\n+/, ''));
  const commits = tokens.filter((t) => t === COMMIT_MARK).length;
  const files = tokens.filter((t, i) => t !== '' && t !== COMMIT_MARK && tokens[i - 1] !== COMMIT_MARK);
  // The trigger first: a push outside both scanned classes is not bounded here (main let a long feature branch pass; advisor item 2).
  if (!scanned && deps.answerKeyHits!(files).length === 0) return null;
  if (commits > SCAN_MAX_COMMITS) return stop('holdout-scan-too-large', `it sends ${commits} commits, over the bound of ${SCAN_MAX_COMMITS}. ${SPLIT_WAY_OUT}`);
  if (new Set(files).size > SCAN_MAX_FILES) return stop('holdout-scan-too-large', `it changes ${new Set(files).size} files, over the bound of ${SCAN_MAX_FILES}. ${SPLIT_WAY_OUT}`);
  let ids: string[];
  try { ids = deps.holdoutIds!(dir); } catch { return stop('holdout-scan-unavailable', 'the holdout id list could not be read, so the scan cannot run.'); }
  if (!Array.isArray(ids) || ids.length === 0) return stop('holdout-scan-unavailable', 'the holdout id list is empty, so the scan cannot run.');
  // C5 read 2 (items 9, 12, F1, binary): every added line of every commit, with its message. --text: a binary file is read, not named.
  // --no-textconv, --no-ext-diff: no repo or user config changes what git prints.
  let log: { status: number; stdout: string };
  try {
    // Seat read 2, item 2: --root (log.showRoot=false hides the root commit of an orphan branch), --encoding=UTF-8 (i18n.logOutputEncoding).
    log = deps.git(dir, ['log', '-p', '--cc', '--root', '--encoding=UTF-8', '--text', '--no-textconv', '--no-ext-diff', '--unified=0', '--no-color', '--no-renames', '--format=%x01c5 %H%n%w(0,1,1)%B', ...allTags, range], { timeout: SCAN_READ_MS, maxBuffer: SCAN_MAX_BYTES + 1 });
  } catch (e) {
    if (errCode(e) === 'ENOBUFS') return stop('holdout-scan-too-large', `its commit content is over ${SCAN_MAX_BYTES} bytes. ${SPLIT_WAY_OUT}`);
    throw e;
  }
  if (log.status !== 0) return stop('holdout-scan-unavailable', 'the commit content could not be read. Run the push again from the repo.');
  // C5 change 3: a scanned push can carry annotated tags (--follow-tags, push.followTags, a tag refspec): read the local tag names and messages.
  // CLI finding at 8263b158 (seat ruling 18:48): every push that reaches this line is triggered (line `!scanned && ... return null` above),
  // the answer-key trigger of a push that is not re/ included, so the tag text is read for each one.
  const tags = tagText(p.force, head, deps, dir, stop);
  if (typeof tags !== 'string') return tags;
  const added = addedText(log.stdout);
  if (added.binary) return stop('holdout-scan-unavailable', `it sends a binary file that git prints only as "Binary files differ" (a merge resolution), so its content cannot be read. ${SPLIT_WAY_OUT}`);
  // Seat read 2, item 1: a UTF-16 file prints a NUL between characters under --text. Count the text and the text without NUL (an id counts once).
  // PR 612 review (major): a tag name the push names leaves too, with or without a local tag of that name (tagText reads local tags only).
  const all = `${added.text}\n${files.join('\n')}\n${tags}\n${named.join('\n')}\n${p.branch ?? ''}`;
  const count = countIdsIn(`${all}\n${all.replace(/\0/g, '')}`, ids);
  if (count === 0) return null;
  return hardOf(deny('holdout-id', `this push of ${branch} carries ${count} holdout id${count === 1 ? '' : 's'} in the added lines, commit messages, file names or tag messages of what it sends (an older commit of the branch counts too). Remove them from every commit and local tag. ${SPLIT_WAY_OUT} Which ones stays with the seat: this text names a count only.`, 'push'));
}

/**
 * Push: a ship decision ("Commit and push", or "Push only" when no commit is chained) for the branch, bound to the tree being pushed.
 * The head is not compared: the tap was made before the commit, so its head is the parent of the commit now at HEAD. The tree is the
 * same before and after the commit. "Push only" is bound to HEAD's tree (in a covered folder also to its head: seat review 1, item 3,
 * shipTap pushOnlyHead; the CCv3 rule here is unchanged). It counts only when `alone` is true (pushesAlone: the command holds
 * nothing but cd, read-only git and pushes), so a command that can stage or commit before the push never takes it, whatever shape it has.
 * `chained`: the same command commits the staged tree first (commitPrecedesPush), so the tree pushed is `git write-tree`, not HEAD's.
 * Order: unreadable target, not CCv3, origin, other remote, subagent, force or delete form, branch, main, tree, tap.
 * A force form is denied before the main check: a force push to the fork's main rewrites the branch every PR lands on.
 */
function judgePush(shape: Shape, deps: Deps, dir: string, ctx: PushCtx): Decision {
  const { subagent, chained, alone } = ctx;
  const p = shape.push!;
  const d = (pattern: string, why: string): Deny => deny(pattern, why, 'push');
  if (p.moved) {
    const what = '--git-dir or --work-tree moves the repo, so the checkout is unknown';
    // Ruling B (F3): the repo the value names decides first (a covered one gives app-push); a CCv3 or unknown one keeps the base text.
    // A relative value is resolved from the judged folder (its cd path and -C): advisor review of fix round 5.
    const app = firstCovered(deps, moveTargets(ctx.text, dir, ctx.shell, deps.home)) ?? coveredAmong(deps, [dir]);
    if (app !== null) return deny('push-target-unresolved', appPushUnresolvedWhy(app, what), 'app-push');
    // The target is unknown (CCv3 or a folder nobody covers): the intent decides before the folder (card prflow-push-blocks).
    // Round 3 C3 (item 10): the fallback is hard (a re/ push would go out unscanned), except in a resolved unregistered folder.
    return intentDeny(p, subagent, hardUnlessUnregistered(d('push-target-unresolved', pushUnresolvedWhy(what)), ctx.unregistered));
  }
  if (!isCcv3Checkout(deps, dir)) return judgeAppPushAt(shape, deps, dir, subagent, chained, alone, ctx.flow, ctx);
  // --repo names the push target, so the remote this gate reads is not where the push goes: a hard deny, before any remote is read.
  if (p.repoOpt) return hardOf(subagent ? d('subagent', SUBAGENT_WHY) : d('push-target-unresolved', PUSH_REPO_OPT_WHY));
  let remote = p.remote;
  if (remote === null) {
    const up = deps.git(dir, ['rev-parse', '--abbrev-ref', '@{push}']);
    remote = up.status === 0 && up.stdout.trim() !== '' ? up.stdout.trim().split('/')[0] : 'fork';
  }
  let kind = remoteKind(remote);
  if (kind === null) { // another name for a URL we gate: ask git what the remote points at
    const u = deps.git(dir, ['remote', 'get-url', remote]);
    if (u.status === 0) kind = remoteKind(u.stdout.trim());
  }
  // Hard denies (card prflow-push-blocks): they hold whatever decisions.enforcePush says. A push to origin, a subagent push, a wide or
  // prefixed unsafe option, --repo, and a force push to main or to a branch that cannot be named. A force push to an OWN feature branch stays a
  // soft push-unsafe: the destructive-command-guard asks Dave there (seat ruling 2026-11-14).
  if (kind === 'origin') return hardOf(d('push-origin', PUSH_ORIGIN_WHY));
  if (kind === null) return ALLOW;
  // A subagent never has a tap (D3): any push to the fork is denied, main included. Its pushes elsewhere are not our business.
  if (subagent) return hardOf(d('subagent', SUBAGENT_WHY));
  if (p.wideOpt || (p.unsafeOpt && !p.force)) return hardOf(d('push-unsafe', PUSH_UNSAFE_WHY));
  if (outsideHeads(p)) return hardOf(d('push-target-unresolved', PUSH_REFSPEC_WHY));
  // Round 3 C4 (item 16): a step the gate does not model can move HEAD or the branch first; the head and tree read below would be old.
  if (!ctx.modelled) return hardOf(d('push-state-unknown', PUSH_STATE_WHY));
  const branch = p.branch ?? currentBranch(deps, dir);
  if (p.force && (branch === 'main' || branch === '')) return hardOf(d('push-unsafe', PUSH_UNSAFE_WHY));
  // The holdout scan runs BEFORE the force return: a force push of a re/ branch must not skip it (the guard's yes would send it out unscanned).
  // It also runs for main: a push of main whose diff touches an answer-key path is scanned (CLI round 1, item a).
  if (branch !== '') {
    // `alone` is false when the command holds anything but cd, read-only git and pushes (a commit -a, an amend, a merge, a redirect):
    // such a command can change the branch before the push, so for a re/ branch it counts as chained.
    const scanned = scanHoldout(p, deps, dir, branch, chained, alone);
    if (scanned !== null) return scanned;
  }
  if (p.force) return d('push-unsafe', PUSH_UNSAFE_WHY);
  if (branch === '') return d('push-target-unresolved', pushUnresolvedWhy('the branch of this push cannot be named (detached HEAD?)'));
  if (branch === 'main') return ALLOW;
  // Card push-gate-warn-faults (seat ruling 2026-12-02): the branch of a card this session holds needs no ship decision. Every deny above (origin, subagent, force,
  // wide, refspec, an unmodelled step, the holdout scan) came first, so only a plain push of the fork reaches here. A failed read is no exception.
  if (ownCardPush(deps, branch)) return ALLOW;
  // F6 (card coord-decision-gate-round3-content-scan, seat word): the reads of shipTap must end before the 10 s kill, or its deny is never
  // written. Budget at most 7000 ms from the start; shipTap's two reads take at most 4000 ms more.
  if (deps.scanLeft && deps.scanLeft() < SHIP_RESERVE_MS) return clockDeny(branch);
  const texts: ShipTexts = {
    notRef: (ref) => pushUnresolvedWhy(`${ref} is not a ref`),
    tree: (what) => `cannot read the tree of ${what} in ${dir}, so its ship decision cannot be found. Run the command again from the repo.`,
    ship: () => pushWhy(branch),
  };
  return shipTap({ p, deps, dir, chained, alone, key: decisionKey({ branch }), scope: 'push', texts, commitDirs: ctx.commitDirs });
}

/** The shim read gets at most 3 s, and never the time shipTap needs after it (SHIP_RESERVE_MS); under 400 ms left it is not read. */
const OWN_CARD_MIN_MS = 400;
function ownCardPush(deps: Deps, branch: string): boolean {
  try {
    if (!deps.heldLanes) return false;
    const left = deps.scanLeft ? deps.scanLeft() - SHIP_RESERVE_MS : HELD_LANES_TIMEOUT_MS;
    if (left < OWN_CARD_MIN_MS) return false;
    const held = deps.heldLanes(Math.min(HELD_LANES_TIMEOUT_MS, left));
    // heads/ and refs/heads/ spell the same branch; headName strips them, so heads/re/x reads as re/x and stays refused (card push-gate-heads-prefix).
    return held !== null && ownCardBranch(headName(branch), held);
  } catch {
    return false;
  }
}

function currentBranch(deps: Deps, dir: string): string {
  const r = deps.git(dir, ['branch', '--show-current']);
  if (r.status !== 0) throw new Error('git branch --show-current failed');
  return r.stdout.trim();
}

interface ShipTexts { notRef: (ref: string) => string; tree: (what: string) => string; ship: () => string }
/**
 * `pushOnlyHead` (seat review 1, item 3; the app path only, judgeAppPush): a "Push only" tap counts only when its head (the commit app-ask
 * stored) equals the commit of the pushed ref. "Commit and push" keeps the tree rule: its chained commit moves the head after the tap.
 * The CCv3 call never sets it, so the CCv3 shipTap and its git calls are unchanged (G4).
 */
interface ShipCheck { p: PushShape; deps: Deps; dir: string; chained: boolean; alone: boolean; key: string; scope: Scope; texts: ShipTexts; pushOnlyHead?: true; commitDirs?: string[] }

/** The ship tap of a push for `key`, bound to the tree being pushed (judgePush). Shared by CCv3 and the app folders; only the key, scope and texts differ. */
function shipTap({ p, deps, dir, chained, alone, key, scope, texts, pushOnlyHead, commitDirs }: ShipCheck): Decision {
  const ref = p.src ?? 'HEAD';
  if (ref.startsWith('-')) return deny('push-target-unresolved', texts.notRef(ref), scope);
  // Round 3 C4 (R3-b): after a chained commit, a push with its own -C reads the index only when it is proven the same checkout.
  if (chained && p.dir !== null && !sameCheckout(deps, commitDirs ?? [], dir)) return deny('push-tree-unresolved', PUSH_CHECKOUT_WHY, scope);
  // A plain commit earlier in the same command moves HEAD to the staged tree before this push runs: read the index. The commit lands on the
  // checked-out branch in this directory, so the push must send HEAD or that branch, with no -C of its own. Anything else keeps the HEAD rule.
  const viaIndex = chained && (p.src === null || deps.git(dir, ['branch', '--show-current']).stdout.trim() === p.src);
  const r = viaIndex ? deps.git(dir, ['write-tree']) : deps.git(dir, ['rev-parse', `${ref}^{tree}`]);
  if (r.status !== 0) return deny('push-tree-unresolved', texts.tree(viaIndex ? 'the index (git write-tree)' : ref), scope);
  const tree = r.stdout.trim();
  // The head of the pushed ref, read at most once and only when a Push only row matched everything else (item 3). A failed read is no match.
  let refHead: string | null | undefined;
  const headOf = (): string | null => {
    if (refHead === undefined) {
      const h = deps.git(dir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
      refHead = h.status === 0 && h.stdout.trim() !== '' ? h.stdout.trim().toLowerCase() : null;
    }
    return refHead;
  };
  const pushOnly = (head: string): boolean => !pushOnlyHead || (headOf() !== null && head.toLowerCase() === headOf());
  const ok = decisionRows(deps.env).some((row) => row.step === 'ship' && row.key === key && row.tree !== null && row.tree === tree
    && (isShipLabel(row.label) || (!viaIndex && alone && isPushOnlyLabel(row.label) && pushOnly(row.head))));
  return ok ? ALLOW : deny('ship', texts.ship(), scope);
}

/** A push in a folder outside CCv3: judged only when covered. A git throw from here on is judged with scope app-push (AppScopeError). */
function judgeAppPushAt(shape: Shape, deps: Deps, dir: string, subagent: boolean, chained: boolean, alone: boolean, flow: boolean, ctx?: PushCtx): Decision {
  const place = appPlace(deps, dir);
  if (!place.covered) return passOf(place, dir, 'app-push');
  try {
    return inApp(deps, () => judgeAppPush(shape, deps, dir, place, subagent, chained, alone, flow, ctx));
  } catch (err) {
    throw new AppScopeError(err);
  }
}

/** Dave 11-13: main and master are a default branch of every push target. */
const FIXED_DEFAULTS: ReadonlySet<string> = new Set(['main', 'master']);
/** The branch a push destination updates: git matches heads/<b> and refs/heads/<b> as the branch <b> on the remote. */
const destBranch = (dest: string): string => dest.replace(/^refs\//, '').replace(/^heads\//, '');

/**
 * The branch refs/remotes/<remote>/HEAD names (git symbolic-ref --quiet --short, one start, through the per-call memo and the deadline).
 * --short prints <remote>/<b>, or remotes/<remote>/<b> when a local branch has that name. undefined: no remote HEAD (a non-zero status or
 * an empty line). null: an output that names no branch of this remote, so the caller fails closed.
 */
function remoteHeadOf(deps: Deps, dir: string, remote: string): string | null | undefined {
  const r = deps.git(dir, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
  const text = r.status === 0 ? r.stdout.trim() : '';
  if (text === '') return undefined;
  const prefix = `${remote}/`;
  const hit = [text, text.replace(/^remotes\//, ''), text.replace(/^refs\/remotes\//, '')].find((s) => s.startsWith(prefix));
  return hit === undefined ? null : hit.slice(prefix.length);
}

/**
 * Why a covered push needs the tap (fixer F). `default`: it updates a default branch. `unsure`: the gate cannot be sure it leaves every
 * default branch alone (a push off the strict allow-list, push config that widens it, a local tag, a split remote).
 * `no-head`: no readable remote HEAD; `remote` is the configured remote whose HEAD is missing.
 */
type PushRisk = { kind: 'default' } | { kind: 'unsure' } | { kind: 'no-head'; remote: string };
interface PushTarget { key: string; remote: string; branch: string; configured: boolean }
interface KeyId { entryKey: string | null; github: string | null }
const DEFAULT_RISK: PushRisk = { kind: 'default' };
const UNSURE_RISK: PushRisk = { kind: 'unsure' };

/**
 * Null only when the push is on the strict allow-list (fix round 3, fixer H) and surely leaves every default branch of its target alone
 * (Dave 11-13, fail closed): the text is plain (pushShapesFrom), the push config of the repo widens nothing, the remote is a configured
 * remote (git remote lists it), the destination is a plain branch word that is not main or master and not a local tag, and a readable
 * remote HEAD of the target names another branch.
 */
function pushRisk(deps: Deps, dir: string, p: PushShape, k: PushTarget, id: KeyId, config: PushConfig): PushRisk | null {
  const dest = destBranch(k.branch);
  // Fix round 5 (F6): the default-branch compare is in lower case (Main, MASTER, Develop are the default branch to this gate).
  if (FIXED_DEFAULTS.has(dest.toLowerCase())) return DEFAULT_RISK;
  if (!p.plain || config.kind !== 'none' || !k.configured || !strictBranch(dest) || !remoteNamesOf(deps, dir).includes(k.remote)) return UNSURE_RISK;
  if (deps.git(dir, ['show-ref', '--verify', '--quiet', `refs/tags/${dest}`]).status !== 1) return UNSURE_RISK;
  return headRisk(deps, dir, k, dest, id);
}

/** The remote names of the checkout (git remote), one start per call through the memo. */
const remoteNamesOf = (deps: Deps, dir: string): string[] => deps.git(dir, ['remote']).stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);

/**
 * The remote HEAD test of a configured remote (pushRisk lets no URL target reach it, fix round 3). Its HEAD tells the default branch
 * only when the remote fetches from the repo it pushes to (else the tap path). A missing HEAD fails closed (no-head); a match is a
 * default branch.
 */
function headRisk(deps: Deps, dir: string, k: PushTarget, dest: string, id: KeyId): PushRisk | null {
  const url = fetchUrlOf(deps, dir, k.remote);
  if (url === null || keyRepo({ url, ...id }) !== k.key) return UNSURE_RISK;
  const head = remoteHeadOf(deps, dir, k.remote);
  if (head === undefined || head === null) return { kind: 'no-head', remote: k.remote };
  return head.toLowerCase() === dest.toLowerCase() ? DEFAULT_RISK : null;
}

/** The fetch URL of a remote (git remote get-url, first line), or null. */
function fetchUrlOf(deps: Deps, dir: string, remote: string): string | null {
  const r = deps.git(dir, ['remote', 'get-url', remote]);
  const url = r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : '';
  return url === '' ? null : url;
}

/**
 * git config --get-regexp of the push keys (fix round 3, fixer H). git prints the section and the variable lowercased (push.followtags),
 * so the pattern and the compare use lower case. The remote name is matched in code, never put into the pattern.
 */
const PUSH_CONFIG_RE = '^(push\\.(default|followtags|recursesubmodules)|submodule\\.recurse|remote\\..*\\.(push|mirror))$';
const FALSE_WORDS: ReadonlySet<string> = new Set(['false', 'no', 'off', '0']);
/**
 * What the push config does to a push to `remote` (fix round 4, fixer K, critic major 1): nothing; `widens` (the tap path: the push
 * is off the allow-list, but git still writes only what the refspec names); `wider` (a hard deny: git writes more than the branch the
 * tap would name); `unsafe` (a mirror or force push, push-unsafe). `key` names the config key of a wider or unsafe answer.
 */
interface PushConfig { kind: 'none' | 'widens' | 'wider' | 'unsafe'; key: string }
const RANK = { none: 0, widens: 1, wider: 2, unsafe: 3 } as const;

/**
 * The push config of the repo for a push to `remote`, read for every covered push. unsafe: remote.<r>.mirror with any value but a false
 * word (git reads a valueless key as true), or a remote.<r>.push value that starts with + (a force refspec). wider: any other
 * remote.<r>.push for a push with no colon refspec (git maps the source through it: feat can write main); push.default=matching for a
 * bare push (every matching branch); push.recurseSubmodules (not a false word or check) or submodule.recurse on, unless the command says
 * --no-recurse-submodules (it pushes other repos); push.followTags on, unless --no-follow-tags (it pushes annotated tags). widens: a
 * remote.<r>.push with a colon refspec (git does not use it then). Exit 1 with no output is "none set"; any other failure widens.
 */
function pushConfigOf(deps: Deps, dir: string, remote: string, p: PushShape): PushConfig {
  const r = deps.git(dir, ['config', '--get-regexp', PUSH_CONFIG_RE]);
  if (r.status === 1 && r.stdout.trim() === '') return { kind: 'none', key: '' };
  if (r.status !== 0) return { kind: 'widens', key: '' };
  let found: PushConfig = { kind: 'none', key: '' };
  for (const line of r.stdout.split(/\r?\n/).filter((l) => l.trim() !== '')) {
    const sp = line.indexOf(' ');
    const key = sp < 0 ? line.trim() : line.slice(0, sp);
    const raw = sp < 0 ? '' : line.slice(sp + 1).trim();
    const kind = configKind(key, raw, remote, p);
    if (RANK[kind] > RANK[found.kind]) found = { kind, key };
  }
  return found;
}
function configKind(key: string, raw: string, remote: string, p: PushShape): PushConfig['kind'] {
  const value = raw.toLowerCase();
  const on = !FALSE_WORDS.has(value);
  if (key === `remote.${remote}.mirror`) return on ? 'unsafe' : 'none';
  if (key === `remote.${remote}.push`) return raw.startsWith('+') ? 'unsafe' : p.oneSide ? 'wider' : 'widens';
  if (key === 'push.default') return value === 'matching' && p.bare ? 'wider' : 'none';
  if (key === 'push.recursesubmodules') return on && value !== 'check' && !p.noRecurse ? 'wider' : 'none';
  if (key === 'submodule.recurse') return on && !p.noRecurse ? 'wider' : 'none';
  if (key === 'push.followtags') return on && !p.noFollowTags ? 'wider' : 'none';
  return 'none';
}

/**
 * Push in a covered folder (R5b, R6): every remote gated, none banned. Order: subagent, force, --repo, remote, branch, push config
 * (mirror or + refspec: push-unsafe), the strict allow-list and default branch (pushRisk), tree, tap.
 * The key is repo-identity.mjs pushKey (the ONE rule app-ask.mjs runs too): the push URLs of the remote (two repos: denied), the
 * destination branch (a bare push: the branch of @{push} when it goes to that remote). Dave 11-13 (replaces D2 a for the push): a
 * push that surely leaves every default branch of the target alone (pushRisk null) passes with no tree read and no tap. Every deny
 * before it stays. The offer names --remote, --branch and --src (F3). A source @ is the current branch for the index rule (viaIndex).
 */
function judgeAppPush(shape: Shape, deps: Deps, dir: string, place: Place, subagent: boolean, chained: boolean, alone: boolean, flow: boolean, ctx?: PushCtx): Decision {
  const p = shape.push!;
  const d = (pattern: string, why: string): Deny => deny(pattern, why, 'app-push');
  if (subagent) return d('subagent', appSubagentWhy(dir));
  // Fix round 4 (critic major 3): a prefix of an unsafe long option (--mirr, --del, --al) is that option.
  if (p.force || p.unsafeOpt) return d('push-unsafe', appUnsafeWhy(dir));
  // Fix round 3 (critic major 5): --repo sends the push to a target the remote positional does not name, so no key fits it, tap or not.
  if (p.repoOpt) return d('push-target-unresolved', appRepoOptWhy(dir));
  // Fix round 4: a short bundle with o hides the words after it; a command option or -c key makes git write more than the tap names.
  if (p.oBundle) return d('push-target-unresolved', appBundleWhy(dir));
  if (p.widerOpt !== null) return d('push-target-unresolved', appWiderOptWhy(dir, p.widerOpt));
  // git reads @ as HEAD: `git push up @` updates the current branch.
  const named = p.branch === '@' ? null : p.branch;
  const branch = named ?? (p.bare ? null : currentBranch(deps, dir));
  const k = pushKey(gitIn(deps, dir), { remote: p.remote, branch, entryKey: place.entryKey, github: place.github });
  if (!k.ok && k.why === 'multi-pushurl') return d('push-urls', appPushUrlsWhy(dir, k.remote ?? '', k.keys ?? []));
  if (!k.ok && k.why === 'no-branch') return d('push-target-unresolved', appPushUnresolvedWhy(dir, 'the branch of this push cannot be named (detached HEAD?)'));
  if (!k.ok) return d('push-remote-unresolved', appNameRemoteWhy(deps, dir));
  // Card decision-gate-origin-repo-aware (seat 12-09): an app repo has its own origin, so the NAME origin is no longer the test. The PUSH url of the
  // remote decides (the key above is built from the push urls), and a URL typed in the command is the same: the upstream (parcadei) is never a target.
  if (k.key.toLowerCase().startsWith('parcadei/')) return hardOf(d('push-origin', PUSH_ORIGIN_WHY));
  if (p.src?.startsWith('-')) return d('push-target-unresolved', appPushUnresolvedWhy(dir, `${p.src} is not a ref`));
  // Fix round 3 (critic major 4): a mirror or + push config is push-unsafe like the flag form, before the allow and before the tap.
  const config = pushConfigOf(deps, dir, k.remote, p);
  if (config.kind === 'unsafe') return d('push-unsafe', appUnsafeConfigWhy(dir, k.remote, config.key));
  // Fix round 4 (critic major 1): config that makes git write more than the branch the tap names is a hard deny, never the tap path.
  if (config.kind === 'wider') return d('push-target-unresolved', appWiderConfigWhy(dir, config.key));
  const risk = pushRisk(deps, dir, p, k, { entryKey: place.entryKey, github: place.github }, config);
  if (risk === null) return ALLOW;
  // A source @ is offered as HEAD: git and app-ask read both as the current branch, and PowerShell reads a bare @ as an operator (fixer G).
  const offer: Offer = { sub: 'push', remote: k.remote, branch: k.branch, src: p.src === null || p.src === '@' ? 'HEAD' : p.src };
  const texts: ShipTexts = {
    notRef: (ref) => appPushUnresolvedWhy(dir, `${ref} is not a ref`),
    tree: (what) => appTreeWhy(dir, what),
    // Seat ruling a: no Push only tap counts for a push that is not alone and has no commit before it, so the text names the way out.
    // The Commit and push flow (git add, git commit, then the push: flow) keeps the ship text: its tap is the way out.
    ship: () => (alone || chained || flow ? appPushWhy(deps, dir, k.key, k.branch, offer, risk) : appNotAloneWhy(deps, dir, offer)),
  };
  // git reads a source @ as HEAD: a commit chained before `git push up @` moves the current branch, so the index rule applies (item 5).
  const q: PushShape = p.src === '@' ? { ...p, src: null } : p;
  // Round 3 C4 (Dave 2026-11-15, "Strict here, soft in apps"): a step the gate does not model can change the tree first. No tap clears it,
  // but it is a tap-path deny, so decisions.enforceAppPush false still softens it (Dave 11-13, R6-V3: never a hard deny in an app folder).
  if (ctx !== undefined && !ctx.modelled) return { ...d('push-state-unknown', `${PUSH_STATE_WHY} (folder ${at(dir)})`), tapPath: true as const };
  const r = shipTap({ p: q, deps, dir, chained, alone, key: decisionKey({ repo: k.key, branch: k.branch }), scope: 'app-push', texts, pushOnlyHead: true, commitDirs: ctx?.commitDirs });
  // Dave 11-13: this is the tap path, the only app-push deny that decisions.enforceAppPush false softens. Every deny above stays hard.
  return r.action === 'deny' ? { ...r, tapPath: true as const } : r;
}

// The environment can point git at another repo than the folder: GIT_DIR, GIT_WORK_TREE and GIT_COMMON_DIR. The flag forms (--git-dir, --work-tree) are p.moved. The name is
// read in the quote-masked text (a quoted mention such as echo "the GIT_DIR variable" is text) and as `NAME=` in the raw text (env "GIT_DIR=x" is a real assignment).
// A cd alias (alias go=cd, Set-Alias go Set-Location, sal, nal, New-Alias) runs a cd the text does not show: the definition is read in the text with its quotes deleted.
// Neither names a folder, so the shape is denied in any checkout (fail closed). An unquoted read of the name (echo $GIT_DIR) over-denies: pinned by tests.
const MOVE_ENV_MASKED = /(?:^|\W)GIT_(?:DIR|WORK_TREE|COMMON_DIR)(?!\w)/i;
// The raw text adds one thing the mask hides: a QUOTED assignment given to env or export, or at a command position (env "GIT_DIR=x" git push). A quoted GIT_DIR= in an argument is text.
const MOVE_ENV_RAW = /(?:^|[;&|\r\n(]\s*)(?:(?:env|export)\s+(?:-\S+\s+|\S+=\S*\s+)*)?["']GIT_(?:DIR|WORK_TREE|COMMON_DIR)=/i;
const CD_ALIAS = /(?:^|[;&|(\r\n]\s*)(?:alias|(?:Set|New)-Alias|sal|nal)\s[^;&|\r\n]*?(?<![\w-])(?:cd|chdir|pushd|popd|Set-Location|sl|Push-Location|Pop-Location)(?![\w-])/i;
const MOVED_WHY = 'GIT_DIR, GIT_WORK_TREE or an alias for cd moves git or the shell to a folder this text does not name, so the checkout this command runs in cannot be known. Run the command in the repo with no GIT_DIR and no cd alias.';
function movesRepo(text: string): boolean {
  return MOVE_ENV_RAW.test(text) || (['Bash', 'PowerShell'] as const).some((tool) => MOVE_ENV_MASKED.test(maskQuoted(text, tool))) || CD_ALIAS.test(squashQuotes(text));
}

/** Every deny of a command. All shapes are judged (no early return), so each deny keeps its scope and decide() applies the flag of that scope. */
// Item 18 (round 3): `denies` is the caller's sink. Each deny goes in as it is found, so a later throw does not lose it (handle() reads it).
function judgeCommand(input: HookInput, deps: Deps, notes: Set<string>, denies: Deny[] = []): Deny[] {
  const cmd = readCommand(input);
  if (cmd.kind !== 'command' || cmd.text === '') return denies;
  const cwd = input.cwd || process.cwd();
  // Reviewer-2 item 4: the store write denies first, and the shapes are judged on (a force push beside it is not lost). The raw text:
  // a heredoc body is how a store write is spelled.
  if (storeWriteCall(input, deps)) denies.push(deny('store-write', STORE_WHY));
  // Paid-run guard tripwire: the RAW shell text (readCommand blanks heredoc and here-string bodies), pushed before shapesOf so a git throw keeps it.
  // Scope other, not hard: like the land-script text rule, it follows decisions.enforce.
  if (paidTripwire(input)) denies.push(deny('paid-coderabbit', PAID_WHY));
  // CLI cap override rule (PART B): the raw text names a cap flag and no tap covers it. Scope other, like the tripwire above: it follows decisions.enforce.
  if (capOverrideDeny(input, deps)) denies.push(deny('cap-override', CAP_WHY));
  // Port step 4 (Ask B, Dave R1): inline code of a script runner that names a guarded call. First, so its reason (the script-file way out) is the one shown.
  // It needs the parse; with no parse there is no rule. It is not gated by a shape: it follows decisions.enforce, as the tripwires above.
  for (const d of [...scriptRunnerDenies(deps.parsed), ...scriptRunnerLateDenies(deps.parseLate)]) if (!denies.some((o) => o.pattern === d.pattern)) denies.push(d);
  // PR C1 (F1): a text that does not parse, or a shell string inside it that does not parse, and names a guarded call. Only adds a deny.
  for (const d of parseErrorDenies(deps.parsed)) if (!denies.some((o) => o.pattern === d.pattern)) denies.push(d);
  const shapes = shapesOf(cmd.text, cmd.tool, deps.parsed, deps.astOnly === true);
  // A subagent never has a tap: any create, land or merge is denied at once. A push is judged (the checkout and the remote decide), see judgePush.
  const shell = shellOf(input);
  if (input.agent_id && shapes.some((s) => s.kind !== 'push')) denies.push(subagentDeny(shapes, deps, cwd, shell));
  const pushes = shapes.filter((s) => s.kind === 'push');
  const rest = input.agent_id ? [] : shapes.filter((s) => s.kind !== 'push');
  const add = (d: Deny): void => { if (!denies.some((o) => o.pattern === d.pattern && o.reason === d.reason && o.scope === d.scope && o.tapPath === d.tapPath)) denies.push(d); };
  if (pushes.length > 0 || rest.length > 0) {
    const named = namedRepo(cmd.text, deps.env);
    // Round 3 C4: the chained commit is read up to the end of the last push (a pipe after the push does not undo the index rule).
    const prefix = pushes.length > 0 ? pushPrefix(cmd.text, shell) : null;
    const chained = pushes.length > 0 && (commitPrecedesPush(cmd.text, shell) || (prefix !== null && commitPrecedesPush(prefix.prefix, shell)));
    const alone = pushes.length > 0 && pushesAlone(cmd.text, shell);
    // Port step 4 (PB-5): the url git holds for a remote name of an earlier push. git ran and has no such remote: no local path (that push fails by itself).
    // git did not run (a throw, a timeout): unknown, so local (deny, note 63 section 3: a failed get-url is F2).
    // PR C1 (A1, A3, A2): a union with the old answer, so it only adds denies. See remoteNameIsLocal.
    let lookupDirs: string[] | undefined;
    const lookupBudget = { left: MAX_LOOKUP_CALLS };
    const remoteIsLocal = (name: string): boolean => remoteNameIsLocal(deps, cwd, (lookupDirs ??= rawDirs(cmd.text, cmd.tool, cwd, shell, deps.home)), name, lookupBudget);
    const modelled = pushes.length === 0 || stateModelled(cmd.text, shell, { parsed: deps.parsed, remoteIsLocal });
    const moved = movesRepo(cmd.text);
    // Round 3 C3 (item 10): files only, no git; false when a push folder is CCv3, live, unplaceable or holds a variable.
    // Read only for a push that moves the repo: a CCv3 push reads no registry (C5 of the app-repos tests).
    const unregistered = (moved || pushes.some((s) => s.push!.moved)) && pushFoldersUnregistered(input, deps);
    for (const s of [...rest, ...pushes]) {
      // The land script reads no folder, so GIT_DIR and an alias never block it.
      if (moved && s.kind !== 'land') {
        denies.push(movedDeny(s, deps, cwd, shell, cmd.text, Boolean(input.agent_id), unregistered));
        continue;
      }
      const found = s.kind === 'push' ? judgePushAt(s, deps, cwd, shell, { subagent: Boolean(input.agent_id), chained, alone, flow: pushes.length > 0 && shipFlow(cmd.text, shell), text: cmd.text, shell, modelled, unregistered }, add) : judgeAt(s, deps, cwd, shell, named, input);
      for (const d of found) {
        if (d.action === 'deny') add(d);
        else if (d.notice) notes.add(d.notice);
      }
    }
  }
  // Fix round 5 (ruling A): a push word that no shape reads, or a force spelling anywhere, in a covered folder. It comes after the shape
  // denies (their texts are more precise) and also runs when the text has no shape. A CCv3 or uncovered folder gets nothing (G4).
  for (const d of rawPushDenies(cmd.text, cmd.tool, deps, cwd, shell, Boolean(input.agent_id))) add(d);
  for (const d of hiddenGhDenies(cmd.text, cmd.tool, deps, cwd, shell)) add(d);
  for (const d of ghFlagFirstDenies(cmd.text, cmd.tool, deps, cwd, shell)) add(d);
  for (const d of graphqlFileDenies(cmd.text, cmd.tool, deps, cwd, shell)) add(d);
  for (const d of createShapeDenies(cmd.text, cmd.tool, deps, cwd, shell, shapes.some((s) => s.kind === 'create'))) add(d);
  return denies;
}
/**
 * PR 566 review (CodeRabbit, decision-gate.ts:2514): the subagent deny of a create, land or merge. When a folder on its path is a covered
 * app folder (coveredAmong: none is CCv3), decisions.enforce is read from the home copy only (homeFlags), as for every app create or merge.
 * Otherwise the CCv3 lookup is unchanged.
 */
function subagentDeny(shapes: Shape[], deps: Deps, cwd: string, shell: 'bash' | 'pwsh'): Deny {
  const base = deny('subagent', SUBAGENT_WHY);
  const covered = shapes.some((s) => s.kind !== 'push' && coveredAmong(deps, (s.at ? dirsAfter(cwd, s.at.cds, shell, s.at.loose) : [cwd]).filter((d) => !isUnexpanded(d))) !== null);
  return covered ? { ...base, homeFlags: true } : base;
}

/** The raw shell text of the call holds both `@coderabbitai` and `use[-_\s]*credits`. Never throws. */
function paidTripwire(input: HookInput): boolean {
  const cmd = readShellCommand(input);
  return cmd.kind === 'command' && PAID_MENTION_RE.test(cmd.text) && PAID_FLAG_RE.test(cmd.text);
}

/** The approved spelling of one part of a tap's flag set (`usd=6` -> `--cli-cap-usd 6`, `extra` -> `--cli-extra-run`), or null for a part this rule does not know. */
function capSpelling(part: string): string | null {
  if (part === 'extra') return '--cli-extra-run';
  const usd = /^usd=([0-9]+(?:\.[0-9]{1,2})?)$/.exec(part)?.[1];
  return usd === undefined ? null : `--cli-cap-usd ${usd}`;
}

/**
 * The raw text with every approved spelling cut out, for one tap's flag set: null when a part is unknown or not in the text. An approved spelling
 * counts only when a space, a quote, ; ( ) | & or the start comes before it and a space, a quote, ; ) | & or the end comes after it, so
 * `--cli-cap-usd 6` is not found inside `--cli-cap-usd 60`, `x--cli-cap-usd 6` or `--cli-cap-usd 6.5`.
 */
function withoutApproved(text: string, flagSet: string): string | null {
  let rest = text;
  for (const part of flagSet.split(',')) {
    const spelling = capSpelling(part);
    if (spelling === null) return null;
    const re = new RegExp(`(?<=^|[\\s"';()|&])${spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s"';)|&])`, 'g');
    if (!re.test(rest)) return null;
    rest = rest.replace(re, ' ');
  }
  return rest;
}

/**
 * The raw shell text of the call names the USD flag or the extra-run flag of the CLI cap override and no tap of Dave's covers exactly these flags
 * for the branch and head of the checkout. A subagent has no tap. Fail closed: a branch or head git cannot name, or a git error, is a deny. Never throws.
 */
function capOverrideDeny(input: HookInput, deps: Deps): boolean {
  try {
    const cmd = readShellCommand(input);
    if (cmd.kind !== 'command' || !CAP_FLAG_RE.test(cmd.text)) return false;
    if (input.agent_id) return true;
    const cwd = input.cwd || process.cwd();
    const branch = deps.git(cwd, ['branch', '--show-current']);
    const head = deps.git(cwd, ['rev-parse', 'HEAD']);
    const name = branch.status === 0 ? branch.stdout.trim() : '';
    const sha = head.status === 0 ? head.stdout.trim().toLowerCase() : '';
    if (name === '' || !/^[0-9a-f]{40}$/.test(sha)) return true;
    const prefix = `${decisionKey({ branch: name })}${CAP_KEY_MARK}`;
    return !decisionRows(deps.env).some((r) => {
      if (r.step !== 'cli-skip' || r.head.toLowerCase() !== sha || !r.key.startsWith(prefix) || !CAP_LIFT_RE.test(r.label)) return false;
      const rest = withoutApproved(cmd.text, r.key.slice(prefix.length));
      return rest !== null && !CAP_FLAG_RE.test(rest);
    });
  } catch {
    return true;
  }
}

/** The shell text of the call (before any blank) writes the decision store. Never throws: the catch reads it too. */
function storeWriteCall(input: HookInput, deps: Deps): boolean {
  try {
    const cmd = readShellCommand(input);
    return cmd.kind === 'command' && cmd.text !== '' && writesStoreText(cmd.text, deps, input.cwd || process.cwd(), cmd.tool);
  } catch {
    return false;
  }
}

/**
 * The GIT_DIR or cd-alias deny: the app text and scope when a move target is covered (ruling B: judged by the rule of the repo it names),
 * or when the cwd or a known folder is covered (and none is CCv3), else today's. A target that is a CCv3 checkout or names no folder
 * keeps the base path and text.
 */
function movedDeny(s: Shape, deps: Deps, cwd: string, shell: 'bash' | 'pwsh', text: string, subagent = false, unregistered = false): Deny {
  const dirs = s.kind === 'push' ? pushDirsOf(s.push!, cwd, shell) : dirsAfter(cwd, s.at!.cds, shell, s.at!.loose);
  // Ruling B names the push: only a push reads the move targets, each resolved from every folder of its path (a cd before it moves the
  // shell first). A create or merge keeps the cwd rule.
  const targets = s.kind === 'push' ? [...new Set([cwd, ...dirs].flatMap((d) => (isUnexpanded(d) ? [] : moveTargets(text, d, shell, deps.home))))] : [];
  const dir = firstCovered(deps, targets) ?? coveredAmong(deps, [cwd, ...dirs].filter((d) => !isUnexpanded(d)));
  if (s.kind === 'push') {
    // Round 3 C3 (item 10): hard, except in a resolved unregistered folder (R18-C3).
    return dir === null ? intentDeny(s.push!, subagent, hardUnlessUnregistered(deny('push-target-unresolved', pushUnresolvedWhy(MOVED_WHY), 'push'), unregistered)) : deny('push-target-unresolved', MOVED_WHY + inAppFolder(dir), 'app-push');
  }
  return dir === null ? deny('repo-moved', MOVED_WHY) : { ...deny('repo-moved', MOVED_WHY + inAppFolder(dir)), homeFlags: true };
}

function judgeWrite(input: HookInput, deps: Deps): Deny[] {
  const args = input.tool_input ?? {};
  const cwd = input.cwd || process.cwd();
  const hit = PATH_FIELDS.some((f) => typeof args[f] === 'string' && isStorePath(args[f] as string, deps, cwd));
  return hit ? [deny('store-write', STORE_WHY)] : [];
}

/** The raw judgment, as if enforcing: every deny, each with its scope, put in `sink` as found. May throw (git): `sink` keeps what came before. */
function judge(input: HookInput, deps: Deps, notes: Set<string>, sink: Deny[]): Deny[] {
  const tool = input.tool_name || input.tool || '';
  if (WRITE_TOOLS.has(tool)) { sink.push(...judgeWrite(input, deps)); return sink; }
  return COMMAND_TOOLS.has(tool) ? judgeCommand(input, deps, notes, sink) : sink;
}

/**
 * Pure given its deps. A deny whose flag is on (decisions.enforce for most shapes, decisions.enforcePush for a push, app-push unless
 * decisions.enforceAppPush is false) is returned as a deny, and so is an app-push deny off the tap path whatever its flag says
 * (hardAppDeny, Dave 11-13). Other denies become an allow with `warn`. With no deny, a missing registry named by LANE_REGISTRY_PATH,
 * seen in a folder outside CCv3, is an allow with `notice` (S5; a corrupt one is the registry-corrupt deny: seat review 1, item 4).
 */
export function decide(input: HookInput, deps: Deps, found: Deny[] = []): Decision {
  const notes = new Set<string>();
  const call = perCall(deps);
  CWDS.set(call, input.cwd || process.cwd());
  const denies = judge(input, call, notes, found);
  const notice = notes.size === 0 ? {} : { notice: [...notes][0] };
  const standing = STANDING.get(call);
  STANDING.delete(call);
  if (denies.length === 0) return useReadyTaps(call, notes.size === 0 && !standing ? ALLOW : { action: 'allow', ...notice, ...(standing ? { audit: standing } : {}) });
  const cwd = input.cwd || process.cwd();
  const live = denies.find((d) => hardAppDeny(d) || enforcingScope(d.scope, deps, cwd, d.homeFlags));
  if (live) {
    const { tapPath: _tap, homeFlags: _home, hard: _hard, ...shown } = live;
    return useReadyTaps(call, { ...shown, ...notice });
  }
  return useReadyTaps(call, { action: 'allow', warn: `${denies[0].pattern}: ${denies[0].reason}`, scope: denies[0].scope, ...notice });
}
/**
 * Dave 11-13 ("Hard denies always deny"): an app-push deny off the tap path (force in any spelling, a subagent push, mirror or + push
 * config, config or an option that widens the push, --repo, a push no shape reads, and every other app-push deny but shipTap's) denies
 * whatever decisions.enforceAppPush says. With the flag not false every app-push deny denies anyway, so the result is the same there.
 */
const hardAppDeny = (d: Deny): boolean => d.hard === true || (d.scope === 'app-push' && d.tapPath !== true);

/**
 * The Deps of one call (item 5): every git answer is kept by folder and arguments, so isCcv3Checkout, the coverage rev-parse and the
 * rest run once per folder in a call. A throw is kept too. The hook reads only; nothing in one call changes what git answers.
 * A new object per call, so appPlace's memo (PLACES) is per call too.
 */
function perCall(deps: Deps): Deps {
  const seen = new Map<string, { ok: ReturnType<Deps['git']> } | { err: unknown }>();
  const mode = { app: false };
  const git: Deps['git'] = (cwd, args, opts) => {
    // The runner is in the key: a deadline throw of the app runner is never the answer of a CCv3 call (fix round 3, item 4).
    const run = mode.app && deps.appGit ? deps.appGit : deps.git;
    // C5 (F5): the read options go through, and are in the key: a read with its own buffer or timeout is not the answer of a default read.
    const key = `${run === deps.git ? '' : 'app\0'}${cwd}\0${args.join('\0')}${opts ? `\0${JSON.stringify(opts)}` : ''}`;
    let hit = seen.get(key);
    if (!hit) {
      try { hit = { ok: opts ? run(cwd, args, opts) : run(cwd, args) }; } catch (err) { hit = { err }; }
      seen.set(key, hit);
    }
    if ('err' in hit) throw hit.err;
    return hit.ok;
  };
  const call: Deps = { ...deps, git };
  APP_MODE.set(call, mode);
  return call;
}

/** The app mode of each per-call Deps (perCall): while it is on, git runs deps.appGit. */
const APP_MODE = new WeakMap<Deps, { app: boolean }>();
/**
 * Run an app-folder judgment with the app git runner (fix round 3, fixer H, item 4: the 7 s deadline is for app-folder git only). One
 * Deps object, so the per-call maps (CWDS, PLACES) still find it. isCcv3Checkout never runs inside: every caller asks it first.
 */
function inApp<T>(deps: Deps, run: () => T): T {
  const mode = APP_MODE.get(deps);
  if (!mode || mode.app) return run();
  mode.app = true;
  try {
    return run();
  } finally {
    mode.app = false;
  }
}

// ---------- hook plumbing ----------

/** Seat 3d, last line of defence: a scheme://user:token@ in any output text loses its user and token part (CREDS_RE, next to prose). */
const out = (extra: Record<string, unknown>): string => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...extra } }).replace(CREDS_RE, '$1');
const denyOut = (reason: string): string => out({ permissionDecision: 'deny', permissionDecisionReason: reason });
/** The app-push warning names no flag: no covered text says how to switch the gate (S6). */
const warnLead = (scope: Scope): string => (scope === 'app-push'
  ? 'this push in an app folder has no tap from Dave; it would be blocked in block mode.'
  : `this command would be blocked when ${FLAG_OF[scope]} is true.`);
const warnOut = (text: string, scope: Scope = 'other', tail = ''): string => out({ additionalContext: `WARNING (decision-gate, warn mode): ${warnLead(scope)} ${text.replace(/^BLOCKED \(decision-gate\): /, '')}${tail}` });

/**
 * The scopes of the gated shapes of the tool call, empty when it is not gated. Cheap, no git: it decides what an internal error does.
 * `app`: the error came from a covered folder (AppScopeError), so app-push joins the scopes. gatedScopes cannot learn coverage itself.
 */
function gatedScopes(input: HookInput, app = false): Set<Scope> {
  const tool = input.tool_name || input.tool || '';
  if (WRITE_TOOLS.has(tool)) return new Set<Scope>(['other']);
  const shapes = catchShapes(input);
  const scopes = new Set<Scope>((shapes ?? []).map(scopeOf));
  // Fix round 6 (item 3): a reader throw in a covered folder is a push off the list: scope app-push, the tap path.
  if (app && (scopes.size > 0 || shapes === null)) scopes.add('app-push');
  return scopes;
}

/**
 * One line on stderr when the input cannot be read. The text never holds the input or the parse error (a V8 parse error quotes the input).
 * The log row is a fixed text for the same reason.
 */
function unreadableInput(): string {
  const note = 'decision-gate: the hook input is not readable JSON, so no command shape can be judged; the call is allowed.';
  try { logGuardError(HOOK, new Error('unreadable hook input')); } catch { /* the log never blocks */ }
  try { process.stderr.write(`${note}\n`); } catch { /* stderr is only a note */ }
  return '{}';
}

/**
 * Card coord-gate-timeout-hole. The harness kills this hook at 10 s and a killed hook writes no answer: the call runs. On a text of about
 * 10000 pipe members (PowerShell), 12000 chars of push, 6000 nested `& { }` or 30 inline pwsh payloads the gate is not done in time (the
 * measures are in .claudedocs/e2e-coord-gate-timeout-hole/, files 01 to 04). A text that names a gated word and is over one raw limit is
 * therefore refused before any parse, walker or git read. V7.6: raw counts only, in one linear pass; no quote, heredoc or comment is read.
 * The limits sit above the real maxima of 7 days of transcripts (383 pipes, depth 21, 10010 chars, 20 pwsh words) and below the sizes where
 * main nears the kill. A text with no gated word is never refused for its size.
 */
export const TOO_BIG = { pipes: 1500, depth: 100, pwshWords: 20, chars: 30000 } as const;
const BIG_PWSH_RE = /\b(?:pwsh|powershell)\b/gi;
const gatedWord = (t: string): boolean => PROGRAM_WORDS.test(t) || VERB_WORDS.test(t) || USE_TAP_RE.test(t) || STORE_CODE_RE.test(t) || STORE_FN_RE.test(t) || STORE_TEXT_RE.test(norm(t));
/**
 * Card hook-hotpath-cuts: the gate's OWN word predicates, called on the command text of a call that the allowlist of shared/gate-fast-path.ts accepted. True: some check of
 * the gate may react to a word of the text, so the Worker runs. The predicates are the ones the checks use (the cap flag, a pull request create text, a store function name beside
 * code, a checkpoint run with a loop, a write verb or signal, a store name, a ready shape, a file-fed graphql call, the paid mention, the gated words), not copies of their
 * words, so a later change of a predicate reaches this fast path. A NEW check of the gate is NOT seen here: whoever adds a check that reads a word must add its predicate to
 * this list by hand (the corpus row FP8 and the generated differential FP11 catch most misses, not all).
 * A write verb is in the list because a write with the shell inside a store folder is a deny (cwdStoreWrite) and the folder is not read here.
 */
export function namesGateWord(text: string): boolean {
  return gatedWord(text) || CAP_FLAG_RE.test(text) || isPrOpenText(text) || STORE_FN_RE.test(text) || CODE_SIGNAL_RE.test(text) ||
    CHECKPOINT_RUN_RE.test(text) || LOOP_RE.test(text) || WRITE_VERB_RE.test(text) || WRITE_SIGNAL_RE.test(text) || STORE_NAME_RE.test(text) ||
    isReadyShape(text) || fileFedGraphql(text) || PAID_MENTION_RE.test(text) || GQL_MERGE_RE.test(text) || REST_MERGE_RE.test(text);
}
/** True when the raw hook input is one simple read-only command that no word predicate of the gate reacts to. main() answers {} at once for it. */
export const skipsGateWorker = (raw: string): boolean => skipsWorker(raw, namesGateWord);
export function tooBigReason(input: HookInput): string | null {
  try {
    const cmd = readShellCommand(input);
    if (cmd.kind !== 'command' || cmd.text === '') return null;
    const t = cmd.text;
    let pipes = 0, depth = 0, deepest = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t.charCodeAt(i);
      if (c === 124) pipes++; // |
      else if (c === 123 || c === 40 || c === 91) { if (++depth > deepest) deepest = depth; } // { ( [
      else if ((c === 125 || c === 41 || c === 93) && depth > 0) depth--; // } ) ]
    }
    const pwsh = (t.match(BIG_PWSH_RE) ?? []).length;
    const over = pipes >= TOO_BIG.pipes || deepest >= TOO_BIG.depth || pwsh >= TOO_BIG.pwshWords || t.length >= TOO_BIG.chars;
    if (!over || !gatedWord(t)) return null;
    return `BLOCKED (decision-gate): this command text is too big to judge inside the hook's time limit (${pipes} pipe characters, bracket depth ${deepest}, ${pwsh} pwsh words, ${t.length} characters; the limits are ${TOO_BIG.pipes}, ${TOO_BIG.depth}, ${TOO_BIG.pwshWords} and ${TOO_BIG.chars}) and it names a git, gh or decision-store call. A hook that is killed at its time limit lets the call run, so the text is refused unread. Write the data to a file with the Write tool and run a short command that reads the file.`;
  } catch {
    return null;
  }
}
/**
 * The command head of a deny row of the guard log (card decision-gate-deny-command-log): without it a false refusal cannot be told from a real stop.
 * The raw command text is scanned for a listed id FIRST (countIdsIn, the matcher of the push gate; both readings of a NUL as at the content scan). A hit, an id list
 * that cannot be read, or a caller with no id source gives undefined: the row then holds NO command (fail closed). Then every hex run of 7 to 40 characters is
 * masked by maskSecrets, then written <sha> and every digit run N, so a PR number, a sha or an id never reaches the log. guard-log masks tokens and cuts the rest to its own 80 characters
 * (the card text said 100; one shared cut keeps every guard the same). Never throws. Pure of any write.
 */
export function denyCommandHead(input: HookInput, deps?: Deps): string | undefined {
  try {
    if (!deps?.holdoutIds) return undefined;
    const cmd = readShellCommand(input);
    if (cmd.kind !== 'command' || cmd.text === '') return undefined;
    const ids = deps.holdoutIds(input.cwd || process.cwd());
    if (countIdsIn(`${cmd.text}\n${cmd.text.replace(/\0/g, '')}`, ids) > 0) return undefined;
    // maskSecrets first: its opaque-run mask needs a digit, so a digit written N before it would hide a token from it (CR run 1).
    // The id scan above reads the whole text. The mask reads the bounded text: a deny must be printed inside the hook's time limit.
    return maskSecrets(boundedForMask(cmd.text)).replace(/\b[0-9a-f]{7,40}\b/gi, '<sha>').replace(/\d+/g, 'N');
  } catch {
    return undefined;
  }
}
/** The deny of tooBigReason for the raw stdin text of the hook, or null. main() calls it before withParsed. Never throws. */
export function tooBigOut(raw: string, deps?: Deps): string | null {
  try {
    const parsed: unknown = JSON.parse(raw.trim() || '{}');
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const input = parsed as HookInput;
    const why = tooBigReason(input);
    if (why === null) return null;
    try { logGuardDecision(HOOK, input, 'deny', 'too-big', { command: denyCommandHead(input, deps) }); } catch { /* the log never blocks */ }
    return denyOut(why);
  } catch {
    return null;
  }
}

/**
 * The whole hook: raw stdin text in, stdout text out. Never throws.
 * Unreadable input (not JSON, or JSON that is not an object) is ALLOWED, with a note on stderr. This is the documented posture, not a gap:
 * the gate fails closed only for a gated shape, and it cannot see a shape in input it cannot read. Denying here would block all work.
 */
export function handle(raw: string, deps: Deps): string {
  let input: HookInput = {};
  try {
    const parsed: unknown = JSON.parse(raw.trim() || '{}');
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return unreadableInput();
    input = parsed as HookInput;
  } catch {
    return unreadableInput();
  }
  const big = tooBigOut(raw, deps);
  if (big !== null) return big;
  const found: Deny[] = [];
  try {
    const d = decide(input, deps, found);
    // S5, item 7: the registry line rides on the warn or the deny text of the same call, as its last line; else it is the whole output.
    const tail = d.notice ? `\n${corruptLine(d.notice)}` : '';
    let shown = '{}';
    if (d.action === 'allow' && d.warn) {
      logGuardDecision(HOOK, input, 'warn', d.warn.split(':')[0]);
      shown = warnOut(d.warn.slice(d.warn.indexOf(':') + 2), d.scope, tail);
    } else if (d.action === 'deny') {
      logGuardDecision(HOOK, input, 'deny', d.pattern, { command: denyCommandHead(input, deps) });
      shown = denyOut(d.reason + tail);
    } else if (d.notice) {
      shown = out({ additionalContext: corruptLine(d.notice) });
    }
    if (d.notice) logGuardDecision(HOOK, input, 'warn', `registry-missing ${fwd(d.notice)}: ${CORRUPT_EFFECT}`);
    if (d.action === 'allow' && d.audit) logGuardDecision(HOOK, input, 'allow', d.audit);
    return shown;
  } catch (err) {
    return unjudgeable(input, deps, err, found);
  }
}

/**
 * A gated call that could not be judged because git failed or threw: fail closed where a flag is on, warn where it is off.
 * A missing cwd (MissingCwdError) is a condition of the call, not a crash of the hook: it is logged as a deny or warn row
 * (reason cwd-missing), so it does not show as an error row in the harness doctor. Any other throw stays an error row.
 */
function unjudgeable(input: HookInput, deps: Deps, thrown: unknown, found: Deny[] = []): string {
  const cwd = input.cwd || process.cwd();
  // A throw in a covered folder after the path test carries scope app-push (AppScopeError); the cause inside it is judged as before.
  // Item 4: a throw before that (git remote -v of isCcv3Checkout) gets app-push too when a push runs in a folder under a live registry
  // root by the path test (no git), so the D2 a block holds. A folder under the continuous-claude root keeps its old scope.
  // PR 566 round 2 (c): a throw inside a covered create or merge (AppScopeError with push false) keeps the home flag but adds no app-push.
  const underRoot = pushUnderLiveRoot(input, deps);
  const app = thrown instanceof AppScopeError || underRoot;
  const appPush = (thrown instanceof AppScopeError && thrown.push) || underRoot;
  const err = thrown instanceof AppScopeError ? thrown.inner : thrown;
  const gone = err instanceof MissingCwdError;
  if (!gone) { try { logGuardError(HOOK, err); } catch { /* the log never blocks */ } }
  // Item 18 (round 3, Dave: "Land now, fix first in round 3"): a deny judged before the throw is not lost, and a push the throw kept from
  // being judged still gets its git-free intent check (an origin push AFTER the throwing member). The first deny that decide() would return
  // wins (a hard deny, or one whose flag is on). After the error log: a git crash behind a deny is still an error row for the doctor.
  const prior = found.find((d) => { try { return hardAppDeny(d) || enforcingScope(d.scope, deps, cwd, d.homeFlags); } catch { return d.hard === true; } })
    ?? catchIntentDeny(input);
  if (prior) {
    try { logGuardDecision(HOOK, input, 'deny', prior.pattern, { command: denyCommandHead(input, deps) }); } catch { /* the log never blocks */ }
    return denyOut(prior.reason);
  }
  const scopes = gatedScopesSafe(input, appPush);
  // Reviewer-2 item 4: a store write no longer returns before the shapes, so a throw there must not drop its scope.
  if (storeWriteCall(input, deps)) scopes.add('other');
  if (scopes.size === 0) return '{}';
  const raw = gone ? err.message : String((err as Error)?.message ?? err).slice(0, 160);
  const detail = app ? prose(raw) : raw;
  const hint = gone ? 'Run the command from a folder that exists.' : 'Run the command again. If it keeps failing, ask Dave.';
  const why = `could not verify Dave's tap (${detail}). ${hint}`;
  // Each gated scope is judged by its own flag. A mixed command denies when either flag is on. Dave 11-13: in a covered folder a call
  // that holds a hard deny (hardAppCall, no git) denies whatever decisions.enforceAppPush says.
  // Item 18: a command that holds a push and threw outside a covered folder is a hard deny: the set git sends cannot be proven. In a covered
  // folder the line below is unchanged (Dave 11-13: enforceAppPush false softens the tap path only; hardAppCall keeps the hard kinds).
  // Seat 2026-11-14 20:00 (Dave's D1: the gate acts in live registered projects): a push whose folders are all resolved and all outside every
  // registry root (CCv3 included) keeps the old result. A missing cwd, a CCv3 root, or a folder the path test cannot place denies.
  const holdsPush = !app && scopes.has('push') && (gone || !pushFoldersUnregistered(input, deps));
  const live = holdsPush || (app && hardAppCall(input)) || [...scopes].some((s) => enforcingScope(s, deps, cwd, app));
  if (gone) logGuardDecision(HOOK, input, live ? 'deny' : 'warn', 'cwd-missing', live ? { command: denyCommandHead(input, deps) } : {});
  // Seat 2026-11-14 (read of 2276351b): a push denied only because its check threw says so, so a session does not read it as a policy block.
  if (holdsPush && !(app && hardAppCall(input)) && ![...scopes].some((s) => enforcingScope(s, deps, cwd, app))) {
    const again = gone ? 'Run the push again from a folder that exists.' : 'Run the push again. If it fails again, ask Dave.';
    return denyOut(`BLOCKED (decision-gate): the push check could not run (${detail}), so this push was not judged. This is not a policy block. ${again}`);
  }
  return live ? denyOut(`BLOCKED (decision-gate): ${why}`) : warnOut(why, scopes.has('other') ? 'other' : scopes.has('app-push') ? 'app-push' : 'push');
}

const gatedScopesSafe = (input: HookInput, app = false): Set<Scope> => { try { return gatedScopes(input, app); } catch { return new Set(); } };

/**
 * Item 18, the catch: the git-free intent of every push shape of the call (intentDeny: a subagent push, a literal origin or parcadei
 * remote, a force or unsafe form, a ref outside heads, --repo). A throw in one chain member can stop the judging before a later push is
 * read, so this reads them all from the text alone. Returns the first hard deny, else null. A reader throw returns null (gatedScopes and
 * hardAppCall decide then, as before).
 */
function catchIntentDeny(input: HookInput): Deny | null {
  const shapes = catchShapes(input);
  if (shapes === null) return null;
  const none = deny('none', '', 'push');
  for (const s of shapes) {
    if (s.kind !== 'push' || s.push === undefined) continue;
    const d = intentDeny(s.push, Boolean(input.agent_id), none);
    if (d.hard === true) return d;
  }
  return null;
}

/**
 * Dave 11-13 ("Hard denies always deny"), the catch: a git throw in a covered folder leaves no deny to read, so the hard kinds the text
 * alone shows are read here (no git): a subagent push, a push shape with a force, unsafe, --repo, o-bundle or widening option, and a raw
 * verdict of push-unsafe or a push no shape reads. A hard kind that needs git (push config, two push URLs) cannot be seen here. A throw
 * while reading counts as hard (fail closed; the caller reaches here only for a gated call in a covered folder).
 */
function hardAppCall(input: HookInput): boolean {
  try {
    const cmd = readCommand(input);
    if (cmd.kind !== 'command') return false;
    const pushes = shapesOf(cmd.text, cmd.tool).filter((s) => s.kind === 'push');
    if (input.agent_id && pushes.length > 0) return true;
    if (rawVerdict(cmd.text, cmd.tool)?.kind === 'unsafe') return true;
    return pushes.some(({ push: p }) => p !== undefined && (p.force || p.unsafeOpt || p.repoOpt || p.oBundle || p.widerOpt !== null));
  } catch {
    // Fix round 6 (item 3): a throw of the push reader is a push off the list, the tap path; a subagent call stays hard.
    return Boolean(input.agent_id);
  }
}
/** Fix round 6 (item 3): the shapes of a shell call for the catch, or null when the reader throws (gatedScopes, pushUnderLiveRoot). */
function catchShapes(input: HookInput): Shape[] | null {
  const cmd = readCommand(input);
  if (cmd.kind !== 'command') return [];
  try {
    return shapesOf(cmd.text, cmd.tool);
  } catch {
    return null;
  }
}

/**
 * True when the call holds a push whose folder (the cwd, its cd path, its -C) is under a live registry root by the path test: files
 * only, no git (underLiveRoot, outside the continuous-claude root). Never throws.
 */
function pushUnderLiveRoot(input: HookInput, deps: Deps): boolean {
  try {
    const scope = deps.tapScope;
    const cmd = readCommand(input);
    if (!scope || cmd.kind !== 'command') return false;
    // A reader throw (null) is a push off the list: the cwd is its folder.
    const pushes = catchShapes(input)?.filter((s) => s.kind === 'push') ?? null;
    if (pushes?.length === 0) return false;
    const reg = scope.registry();
    const cwd = input.cwd || process.cwd();
    const shell = shellOf(input);
    // Fix round 5 (F4, F3): the -C chain folders, and the move targets resolved from each folder. Round 6: a home folder is expanded.
    const paths = knownDirs((pushes ?? []).flatMap((s) => [cwd, ...pushDirsOf(s.push!, cwd, shell), ...chainDirsOf(s.push!, cwd, shell)]).concat(cwd), deps.home);
    const dirs = [...paths, ...paths.flatMap((d) => moveTargets(cmd.text, d, shell, deps.home))];
    return dirs.some((d) => underLiveRoot(d, reg, scope, { outsideCcv3: true }));
  } catch {
    return false;
  }
}

/** The registry key of the CCv3 entry (tap-scope.ts CCV3_ENTRY, not exported there; that file is outside this card). */
const CCV3_ENTRY_KEY = 'continuous-claude';

/**
 * Item 18, seat ruling 2026-11-14 20:00: true only when the push folders of the call (the cwd, its cd path, its -C chain, the move targets)
 * are all known by the path test and none is under a registry root: not the CCv3 root, not a live entry. Files only, no git. False (so the
 * catch denies) when there is no registry, a reader throw, a folder that is not absolute or holds a variable, or any CCv3 or live root.
 */
function pushFoldersUnregistered(input: HookInput, deps: Deps): boolean {
  try {
    const scope = deps.tapScope;
    const cmd = readCommand(input);
    if (!scope || cmd.kind !== 'command') return false;
    const pushes = catchShapes(input)?.filter((s) => s.kind === 'push');
    if (!pushes || pushes.length === 0) return false;
    const reg = scope.registry();
    if (reg.state !== 'ok') return false;
    const cwd = input.cwd || process.cwd();
    const shell = shellOf(input);
    const raw = pushes.flatMap((s) => [cwd, ...pushDirsOf(s.push!, cwd, shell), ...chainDirsOf(s.push!, cwd, shell)]).concat(cwd);
    if (raw.some((d) => isUnexpanded(d))) return false;
    const paths = knownDirs(raw, deps.home);
    const dirs = [...paths, ...paths.flatMap((d) => moveTargets(cmd.text, d, shell, deps.home))];
    if (dirs.length === 0 || dirs.some((d) => !isAbsolute(d) || isUnexpanded(d))) return false;
    return !dirs.some((d) => underRegistryRoot(d, reg, scope));
  } catch {
    return false;
  }
}
/** True when the path test puts `d` under a live registry root or the CCv3 root. Files only. */
function underRegistryRoot(d: string, reg: ReturnType<TapScopeDeps['registry']>, scope: TapScopeDeps): boolean {
  // The CCv3 root as a live entry, so the public path test finds it (underLiveRoot never counts the CCv3 key as live).
  const ccv3 = { ...reg, entries: reg.entries.filter((e) => e.key === CCV3_ENTRY_KEY).map((e) => ({ ...e, key: `${CCV3_ENTRY_KEY}#root`, status: 'active', tapGate: null })) };
  return underLiveRoot(d, reg, scope) || underLiveRoot(d, ccv3, scope);
}
/** Round 3 seat fix 2: `d` is an absolute folder with no variable under no registry root (the R18-C3 test for one folder). Never throws. */
function folderUnregistered(deps: Deps, d: string): boolean {
  try {
    const scope = deps.tapScope;
    if (!scope || !isAbsolute(d) || isUnexpanded(d)) return false;
    const reg = scope.registry();
    return reg.state === 'ok' && !underRegistryRoot(d, reg, scope);
  } catch {
    return false;
  }
}
/**
 * Round 3 seat fix 2: a CCv3 checkout, or a folder whose remotes git cannot list and that is not shown to be a resolved folder under
 * no registry root (fail closed: a throw is no proof of "not CCv3"). Never throws.
 */
function ccv3OrUnplaced(deps: Deps, d: string): boolean {
  try {
    return isCcv3Checkout(deps, d);
  } catch {
    return !folderUnregistered(deps, d);
  }
}

/**
 * The cwd of a git call is gone (a removed worktree). Node reports that as "spawnSync git ENOENT", the text of a missing git binary,
 * so makeGit checks the folder first and throws this instead. The call stays unjudged (fail closed), with the folder named.
 */
export class MissingCwdError extends Error {
  constructor(readonly cwd: string) {
    super(`the working folder does not exist: ${cwd}`);
    this.name = 'MissingCwdError';
  }
}

/** The hook ran out of time before a git call (item 5): the call is unjudgeable, with the scope the catch gives it. */
export class GitDeadlineError extends Error {
  constructor(readonly args: string[]) {
    super(`the time limit of the hook (${HOOK_BUDGET_MS / 1000} s) passed before git ${args[0] ?? ''} could run`);
    this.name = 'GitDeadlineError';
  }
}

/** Every git call of one hook run ends by this many ms after the hook start (the hook itself is killed at 10 s). */
const HOOK_BUDGET_MS = 7000;
/**
 * Card coord-gate-deadline PR 2: the total time limit of the whole gate, in ms from the hook start. The harness kills the hook at 10 s and a killed
 * hook gives no answer, so the call runs. 8500 sits above HOOK_BUDGET_MS (7000, the git calls and the push scan) and above PARSE_BUDGET_MS (7000,
 * the parse): no inner budget outlives the total, and 1500 ms stay for the deny to be written. The CCv3 git path has no deadline of its own (card
 * decision-gate-slow-patterns owns it): a git child of that path is a sync call in the Worker, and the main thread cannot kill it.
 */
export const GATE_TOTAL_MS = 8500;
/** The walker ends this long before the gate does, so the gate can still read its answer and write it. */
export const WALKER_MARGIN_MS = 500;
/** The ms a walker read may take when `left` ms of the gate remain: its own limit, or the time left minus the margin. Never below 0 (0: no child starts). */
export function walkerTimeoutFor(left: number): number {
  return Math.max(0, Math.min(WALKER_BUDGET_MS, left - WALKER_MARGIN_MS));
}
const GATE_DEADLINE_WHY = `the gate did not finish inside its time limit of ${GATE_TOTAL_MS} ms (the harness kills a hook at 10 s, and a killed hook lets the call run), so this call is refused unread. A busy machine can cause it. Run the command again. If it repeats, make the text shorter: write the data to a file with the Write tool and run a short command that reads the file.`;

/** The part of a Worker that runGate uses. A fake in the tests. */
export interface GateWorker {
  on(event: 'message' | 'error' | 'exit', fn: (arg: unknown) => void): unknown;
  terminate(): unknown;
}
export interface GateRun {
  raw: string;
  /** The hook start, epoch ms. The limit counts from here, not from the Worker start. */
  start: number;
  spawnWorker: (raw: string, start: number) => GateWorker;
  totalMs?: number;
  now?: () => number;
  kill?: (pid: number) => void;
  log?: (message: string) => void;
}
/**
 * Card coord-gate-deadline PR 2. The main thread runs this and holds the timer; the Worker runs handle() and withParsed(), so a busy or hung Worker
 * cannot stop the timer. The text comes back by one of three ways: the Worker's answer, a DENY when the timer passes (V7.6: the gate never allows because it
 * ran out of time), or an ALLOW with one log row when the Worker broke (an error, an exit with no answer, a start that threw: the verdict of main().catch). Each exit kills the walker children that are still open and ends the Worker. The Worker
 * is not awaited: a thread inside a sync git call may not stop at once, and the hook exits after the write.
 */
export function runGate(run: GateRun): Promise<string> {
  const now = run.now ?? Date.now;
  const kill = run.kill ?? ((pid: number): void => { process.kill(pid); });
  const log = run.log ?? ((m: string): void => logGuardError(HOOK, new Error(m)));
  const total = run.totalMs ?? GATE_TOTAL_MS;
  return new Promise<string>((resolve) => {
    const open = new Set<number>();
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    let worker: GateWorker | undefined;
    const finish = (text: string, row?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (row !== undefined) { try { log(row); } catch { /* the log never blocks */ } }
      for (const pid of open) { try { kill(pid); } catch { /* the child is gone already */ } }
      open.clear();
      try { void Promise.resolve(worker?.terminate()).catch(() => undefined); } catch { /* the hook exits after the write */ }
      resolve(text);
    };
    // The time limit denies (ruling 11:02). A Worker that broke ALLOWS with one log row (ruling 12:17): that is the verdict of main().catch today, and a deny
    // here would turn one Worker bug into a deny of every command in every session.
    const deadline = (row: string): void => finish(denyOut(GATE_DEADLINE_WHY), row);
    const broke = (why: string): void => finish('{}', `gate-worker: ${why}`);
    timer = setTimeout(() => deadline(`gate-deadline: ${now() - run.start}`), Math.max(0, total - (now() - run.start)));
    try {
      worker = run.spawnWorker(run.raw, run.start);
    } catch (e) {
      broke(e instanceof Error ? e.message : String(e));
      return;
    }
    worker.on('message', (m) => {
      const msg = m as { type?: string; text?: unknown; pid?: unknown; state?: unknown };
      if (msg.type === 'walker' && typeof msg.pid === 'number') { if (msg.state === 'start') open.add(msg.pid); else open.delete(msg.pid); return; }
      if (msg.type === 'out' && typeof msg.text === 'string') finish(msg.text);
    });
    worker.on('error', (e) => broke(e instanceof Error ? e.message : String(e)));
    worker.on('exit', (code) => broke(`exit ${String(code)} with no answer`));
  });
}
type Spawn = (cmd: string, args: string[], opts: { cwd?: string; encoding: 'utf8'; timeout?: number; windowsHide?: boolean; maxBuffer?: number }) => { status: number | null; stdout?: string | null; error?: Error };
export interface GitOptions {
  /** Epoch ms after which no git call starts (GitDeadlineError). Absent: no deadline, each call keeps its own 2 s timeout. */
  deadline?: number;
  now?: () => number;
  spawn?: Spawn;
  exists?: (p: string) => boolean;
}

export function makeGit(opts: GitOptions = {}): Deps['git'] {
  const now = opts.now ?? Date.now;
  // PR 566 CI (semgrep detect-child-process): the default runs only git, as a literal. makeGit calls spawn with 'git' alone.
  const spawn: Spawn = opts.spawn ?? ((_cmd, args, o) => spawnSync('git', args, o));
  const exists = opts.exists ?? existsSync;
  return (cwd, args, read = {}) => {
    const own = read.timeout ?? GIT_TIMEOUT_MS;
    const left = opts.deadline === undefined ? own : opts.deadline - now();
    if (left <= 0) throw new GitDeadlineError(args);
    if (!exists(cwd)) throw new MissingCwdError(cwd);
    // F5 (card coord-decision-gate-round3-content-scan): maxBuffer only when the caller names one, so every other read keeps Node's default.
    const r = spawn('git', args, { cwd, encoding: 'utf8', timeout: Math.min(own, left), windowsHide: true, ...(read.maxBuffer ? { maxBuffer: read.maxBuffer } : {}) });
    if (r.error) throw r.error;
    return { status: r.status ?? 1, stdout: r.stdout ?? '' };
  };
}

/**
 * The Deps of the hook. The registry comes from LANE_REGISTRY_PATH, else <home>/.claude/project-registry.json, with the local file of app
 * boards (tap-scope.ts), read once and only when needed. `start`: the hook start (default now). App-folder git (appGit) stops HOOK_BUDGET_MS after it; the CCv3 path
 * (git) has no total deadline, as in base main 7a0e2f34 (fix round 3, item 4). `now`, `spawn` and `exists` are test seams of makeGit.
 */
export function realDeps(opts: { start?: number } & Pick<GitOptions, 'now' | 'spawn' | 'exists'> = {}): Deps {
  const { start, ...run } = opts;
  const t0 = start ?? Date.now();
  const clock = run.now ?? Date.now;
  let registry: Registry | null = null;
  return {
    git: makeGit(run),
    scanLeft: () => t0 + HOOK_BUDGET_MS - clock(),
    gateLeft: () => t0 + GATE_TOTAL_MS - clock(),
    appGit: makeGit({ ...run, deadline: t0 + HOOK_BUDGET_MS }),
    readFile: (p) => { try { return existsSync(p) ? readFileSync(p, 'utf8') : null; } catch { return null; } },
    fileExists: existsSync,
    env: process.env,
    home: homedir(),
    tapScope: { registry: () => (registry ??= readRegistry({ env: process.env })) },
    // The push scan: the ids come from the primary checkout of the folder being pushed (the dataset is git-ignored, so a worktree has none).
    holdoutIds: (dir) => loadHoldoutIds(primaryRootOf(makeGit(run), dir)),
    answerKeyHits: answerKeyHitsOf,
    goRows: (head) => readGoRows(homedir(), head),
  };
}

/** The primary checkout of a folder: the parent of git's common dir. Throws when git cannot say (the scan then denies). */
function primaryRootOf(git: Deps['git'], dir: string): string {
  const r = git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (r.status !== 0 || r.stdout.trim() === '') throw new Error('no common dir');
  return resolve(r.stdout.trim(), '..');
}

/**
 * PR B step 1: parse the raw command text once, before the sync decide, and return deps with `parsed` set. Only a command tool whose text holds
 * a trigger word is parsed (the pwsh walker is a child process of 400 ms or more). Bash and PowerShell give one dialect; Desktop Commander,
 * whose shell is not known, gives both. Unreadable input, a write tool, no trigger word or a parse that throws returns `deps` itself:
 * the hand reader decides, as today. Nothing reads `parsed` yet: later steps of the port do.
 */
const PARSE_BUDGET_MS = 7000;

/**
 * Fix B (card hook-guard-latency, seat ruling (d), V7.6): the cold pwsh walker (p50 513 ms) starts only when the text holds a guarded WORD, in any order.
 * No ordered regex: the walker joins call words in call order and expands variables, so the order of two words in the source is not the order it tests them in
 * (a lane-note call with push in a variable before git in the path: the walker denies, GUARDED_TEXT on the raw text does not match).
 * The words, each tested alone: push; land-pr.ps1; gh with (pr with create, new or merge) or (api with pulls or merge). The word review is not in the list:
 * no walker path of this file keys on it (hasGuardedVerb is in shell-judge.ts only), so it would add walker starts and no deny (seat read, 12-04).
 * Every walker-only deny and shape is gated on these words: scriptRunnerDenies, parseErrorDenies, astMerges, astCreates, astLandCalls, consumerSubstitutes.
 * The walker reads a word from pieces that the raw text does not show whole: quote and backtick splits (pu''sh, pu"sh", pu`sh) and the PowerShell
 * code point escape (`u{70}). So the words are read on the raw text and on strip(raw) (shell-judge.ts, deletes quotes, backtick and backslash), and any
 * backtick starts the walker by itself (CLI run 2 of the PR, Dave's ruling 12-04: the backtick is the one PowerShell escape character, and `t, `n and `r are
 * whitespace to the walker, so a guarded call joined by them shows no whole word in either view). blankQuotes gives no third view: it swaps only non-word characters
 * for spaces, so a \b word test reads it as the raw text.
 * Two more forms hide a word from both views (CLI run 1 of the PR, probed on the built dist): an encoded command (the walker decodes the payload) and a typographic
 * quote (PowerShell reads U+2018 to U+201F as string delimiters). So the walker also starts for any character above U+007E (quotes, dashes and any other Unicode
 * form, with no table) and for a prefix of the -EncodedCommand parameter. The boundary after the prefix keeps -Encoding and -ErrorAction off the walker.
 */
const PWSH_BACKTICK = /`/;
const NON_ASCII = /[^\x00-\x7E]/;
// Bounded on non-word characters on both sides, so a quoted ("-e", '-e'), comma-joined or variable-held parameter is seen, and -Encoding and -ErrorAction are not
// (the next character after the prefix is a letter). Tested on the raw text and on strip(raw) (seat read of b42ea6e1).
const PWSH_ENCODED_PARAM = /(?<![\w-])(?:--?|\/)e(?:n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?|c)?(?![\w-])/i;
function holdsGuardedWord(v: string): boolean {
  const has = (re: RegExp): boolean => re.test(v);
  if (has(/\bpush\b/i) || has(/\bland-pr\.ps1\b/i)) return true;
  return has(/\bgh\b/i) && ((has(/\bpr\b/i) && has(/\b(?:create|new|merge)\b/i)) || (has(/\bapi\b/i) && has(/\b(?:pulls|merge)\b/i)));
}
export function pwshWalkerNeeded(text: string): boolean {
  const stripped = strip(text);
  return PWSH_BACKTICK.test(text) || NON_ASCII.test(text) || PWSH_ENCODED_PARAM.test(text) || PWSH_ENCODED_PARAM.test(stripped) || holdsGuardedWord(text) || holdsGuardedWord(stripped);
}

export async function withParsed(raw: string, deps: Deps): Promise<Deps> {
  let lateText: string | undefined; // C1 (B2): the raw text of a call whose parse ended late or threw
  try {
    const input: unknown = JSON.parse(raw.trim() || '{}');
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return deps;
    const cmd = readShellCommand(input as HookInput);
    if (cmd.kind !== 'command' || cmd.text === '' || !defaultEntry(cmd.text)) return deps;
    if (cmd.tool === 'PowerShell' && !pwshWalkerNeeded(cmd.text)) return deps; // fix B: no guarded word, no walker child
    lateText = cmd.text;
    const tool = cmd.tool;
    const dialects: ('bash' | 'pwsh')[] = tool === 'Bash' ? ['bash'] : tool === 'PowerShell' ? ['pwsh'] : ['bash', 'pwsh'];
    const byDialect: { bash?: ParseResult; pwsh?: ParseResult } = {};
    let innerBad = false;
    // One timer for the whole parse. A parse that passes it ends the wait: the hand reader decides, as on main, and the hook still writes a decision.
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((res) => { timer = setTimeout(() => res('late'), deps.parseBudgetMs ?? PARSE_BUDGET_MS); timer.unref?.(); });
    const parse = (async (): Promise<'done'> => {
      // PR 2 (coord-gate-deadline): each dialect read gets the time the gate has left at its own start. innerTextBad gets one value, taken at its start
      // (its inner reads share it). The total is held by the timer of runGate, not by this sum.
      // A timeoutMs that the caller set stays when it is the smaller one.
      const opts = (): ParseOpts | undefined => (deps.gateLeft ? { ...deps.parseOpts, timeoutMs: Math.min(deps.parseOpts?.timeoutMs ?? Infinity, walkerTimeoutFor(deps.gateLeft())) } : deps.parseOpts);
      for (const d of dialects) byDialect[d] = await parseCalls(cmd.text, d, opts());
      innerBad = await innerTextBad(byDialect, opts());
      return 'done';
    })();
    parse.catch(() => undefined);
    try {
      if ((await Promise.race([parse, late])) === 'late') {
        // C2a: one log row for every late parse (a thrown parse is logged below), so the cost of denying on a parser that did not answer can be counted.
        try { logGuardError(HOOK, new Error(`the shell parse was late: no answer in ${deps.parseBudgetMs ?? PARSE_BUDGET_MS} ms`), { env: deps.env }); } catch { /* the log never blocks */ }
        return { ...deps, parseLate: cmd.text };
      }
    } finally { clearTimeout(timer); }
    return { ...deps, parsed: { text: cmd.text, byDialect, ...(innerBad ? { innerBad } : {}) } };
  } catch (err) {
    try { logGuardError(HOOK, err); } catch { /* the log never blocks */ }
    return lateText === undefined ? deps : { ...deps, parseLate: lateText };
  }
}

async function main(): Promise<void> {
  // The deadline counts from the process start (performance.timeOrigin, epoch ms), so node start-up and the bundle load are inside the 8500 ms (aegis, 11-28).
  const start = Math.floor(performance.timeOrigin);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf-8');
  // Card hook-hotpath-cuts: one simple read-only command on a short fixed list needs no Worker (shared/gate-fast-path.ts, an allowlist: anything else runs the gate as before).
  if (skipsGateWorker(raw)) { process.stdout.write('{}\n', () => process.exit(0)); return; }
  // Card coord-gate-timeout-hole: a gated text too big to judge in time is refused from the raw text, before the parse (no walker, no git read).
  // The deny row of the too-big refusal holds a command head too (card decision-gate-deny-command-log): the one git read runs only after the text is judged too big.
  const big = tooBigOut(raw, realDeps({ start }));
  if (big !== null) { console.log(big); return; }
  // Card coord-gate-deadline PR 2: the work runs in a Worker (this same file), this thread holds the 8500 ms timer. The Worker is not awaited at the end.
  const text = await runGate({ raw, start, spawnWorker: (r, s) => new Worker(fileURLToPath(import.meta.url), { workerData: { raw: r, start: s } }) });
  process.stdout.write(`${text}\n`, () => process.exit(0));
}

/**
 * The own-card seam of the real hook: the lane shim read for the session id of the payload, made at most once per call (a command with two pushes asks once).
 * Null when the payload has no usable session id. Never throws.
 */
export function heldLanesFor(raw: string, env: NodeJS.ProcessEnv): ((maxMs: number) => string[] | null) | null {
  try {
    const sid = (JSON.parse(raw) as { session_id?: unknown } | null)?.session_id;
    if (typeof sid !== 'string' || sid === '') return null;
    let done = false;
    let answer: string[] | null = null;
    return (maxMs) => {
      if (!done) { answer = readHeldLanes(sid, env, { timeoutMs: maxMs }); done = true; }
      return answer;
    };
  } catch {
    return null;
  }
}

/** The Worker side: the work of the old main(). The text and the pid of each walker child go to the main thread by message. A throw is a Worker error: the main thread allows with one gate-worker row (seat ruling 12:17). */
async function workerMain(): Promise<void> {
  const { raw, start } = workerData as { raw: string; start: number };
  watchWalkerChildren((pid, state) => parentPort?.postMessage({ type: 'walker', pid, state }));
  const deps = realDeps({ start });
  const held = heldLanesFor(raw, deps.env);
  if (held !== null) deps.heldLanes = held;
  const text = handle(raw, await withParsed(raw, deps));
  parentPort?.postMessage({ type: 'out', text });
}

// Auto-run only as a hook; VITEST imports the pure functions above.
if (!process.env.VITEST) {
  if (isMainThread) {
    main().catch((err) => { logGuardError(HOOK, err); console.error('decision-gate: stdin could not be read; the call is allowed.'); console.log('{}'); });
  } else {
    workerMain().catch((err) => { setImmediate(() => { throw err; }); });
  }
}

# PR submitted → review loop

**Live today (CCv3 `main`):** **CodeRabbit** (`coderabbitai[bot]`) reviews a PR that carries
`review:coderabbit` or `review:deep` (`.coderabbit.yaml`, `auto_incremental_review: false`: a push
does not start a review). **Greptile** (`greptile-apps[bot]`) stays installed, but its automatic
review is off (`.greptile/config.json` `"autoReview": []`, Dave, 2026-10-26). While it is off,
`review-status.mjs` requires CodeRabbit wherever the labels would require Greptile. Only PR-bot
reviews on the current head count toward READY. One exception: a small fix after a Minor-only
review can carry that review (see "What READY checks" below). `pr_watch` / `review-status.mjs`
decide READY; only Dave merges (`/land`). Follow the live steps below.

**Dependabot PRs** need no bot review (CodeRabbit refuses bot-authored PRs). This holds only when
the PR author is the `dependabot[bot]` Bot account and every commit is by `dependabot[bot]` and
signed by GitHub. A person's commit on that branch ends the exception. All other READY items apply,
except the PR body proof (see "Proof in the PR body").

**Approved target (Wiring Plan 2026-10-25, D2–D4): partially built.** Label-gated CodeRabbit, READY
counting (DW-91) and label routing at ready (P3c) are live. See "Target" at the end.

The in-session `/review` skill (Claude subagents) is an opt-in self-check. It **never** counts toward
READY (D4). Neither does a CodeRabbit CLI or plugin run (see `coderabbit-cli.md`; `pre-pr.mjs` caps its own
runs at 2 per branch, and `cr-fix.mjs` runs count separately; `coderabbit-guard` is built but not registered).

When a PR opens (`gh pr create` or `POST .../pulls`), call the `pr_watch` tool with the PR number
(`pr: <N>`) in the same turn. Do not wait to be asked. Only if that tool does not exist, or the PR is
not in `Rev4nchist/Continuous-Claude-v3`, start a `/loop` instead. Interval 5 minutes.

A session keeps the mod code it loaded at start. After a sync that changed `plugins/ccv3-mods/`,
the mod code in a running session is stale until the plugin reloads, and `pr_watch` text may be old
(on #285 an old copy said "decide in the checkpoint pane" after the mod had moved round questions
into the session). Say so. If a reload matters, ask Dave with AskUserQuestion. Do not tell him to type a command.

`pr_watch` is a ccv3-mods tool. The session checks the PR every 5 minutes with
`scripts/github/review-status.mjs` and tells Dave with a toast at READY, merged or closed. Those three
give you no line. To learn at once that the PR is READY, start `node scripts/github/wait-ci.mjs <N>` with
`run_in_background` in the turn that opens the PR (after `pr_watch` and `pr_checkpoint`). It runs
`review-status.mjs` every 60 s and ends at READY (exit 0), a failed check (exit 1, named), the time limit
(exit 75, default 3600 s) or 3 broken reads (exit 2). When it ends, send READY or the failure to the
seat by SendMessage (V7.12). The seat reads GitHub before any land word (V7.4). Never use
`pr_watch /land --when-ready`. You get one report line only when a reviewed head has findings, a confidence below
4/5 or a failed check (REVIEWED: act per "When the review lands"); when the PR body proof is wrong
(PROOF); when no review comes in 60 minutes (STALLED); and when a bot did not finish a review
(LIMITED). Use `pr_status` to read the state; it reads the same status once. `CCV3_MOD_PRLOOP_QUIET=1`
stops the report lines too. It never merges. Dave uses `/watch <N>` to watch
and `/land <N>` to land: pressing Land in `/land` is his merge yes.

`pr_watch` also reports a draft as "waiting on Dave's review pick" (a toast, no line to you) and a
`review:none` PR with no router state as "has no router state for this head. Re-run the
review-router workflow for this head. Do not request a bot review." Before a CodeRabbit round past
the PR's budget, the mod asks Dave in the session. Read its line before you post any review request.

## Before you open a PR

CodeRabbit allows 8 PR reviews per hour for the one Rev4nchist identity. The rate drops to 6, 4, 2 and 1
per hour as the 7-day count passes 40, 50, 60 and 70. Each opening review and each `@coderabbitai review`
costs one. Aim for 1 review per PR. Warn at a 7-day count of 30. Wait at 40. Facts:
`.claudedocs/2026-10-27-coderabbit-review-budget.md`.

A small PR needs no bot review when its CLI run is clean. Small means 3 files or fewer and 30 added
lines or fewer (rule RS of `pr-checkpoint.mjs`). The checkpoint question then recommends `none`, at any
7-day count. A Major, a Critical or a missing CLI result on a small PR recommends CodeRabbit 1+0.

A change that adds a state or an event needs a state x event table (`scripts/checks/state-table.mjs`).
For each new or changed state, list every event that can arrive in it. Include stale, duplicate and
out-of-order events, and timers. Each pair is a cell with an `expect`, or `na` with the reason.
Also cover each kind in `KINDS` (stale-read, duplicate, second-entry, timer-overlap, retained-flag):
name an event that runs it, or give `na` with the reason.

0. Write the plain summary first. Save it as `.claude/cache/pre-pr/summary.md`, one label per line: `Branch`,
   `Head` (the head sha), `Base`, `Problem`, `Change`, `You will see`, `Risk` (starts with Low, Medium or High)
   and `Not included`. Write each as a plain line like `Problem: <one sentence>`, with no bullet and no bold.
   `You will see` shows in the Land and review questions as "How you use it": say what Dave does or sees after the change.
   `Not included` shows as "What it does not do": name what this PR leaves out. Write no risk band, mergeable or open-thread
   fact in any line: `scripts/github/ship-ask.mjs` withholds a line that holds one (the word "band" alone also counts).
   Write `none` only when nothing is left out.
   Use 80 words or fewer in all, and 20 words or fewer in a sentence. Name only files in the
   diff. Mark a reason that is not in the diff or from Dave with `[inferred]`. Use plain words, no harness terms.
   Paste the same text to Dave in chat as plain text, then start pre-pr in the background. An older Head is fine: pre-pr
   counts only the branch's own files since then, and 5 or fewer pass. A base merge does not count. Start the PR body with the Problem and Change
   lines. Pre-pr refuses a missing or stale summary (config `pre_pr.summary_mode`, set to `fail` on 2026-11-07) and prints a facts line
   (files, lines added and removed). On the refusal, write the file, paste it to Dave, and run pre-pr again.
   The Open PR question shows the Change sentence.
1. Run `node scripts/github/pre-pr.mjs --body <draft.md> --wait-lock` from the repo root. Use a clean branch and a
   draft body with the Evidence block. The script runs the gates for the files you changed. It checks the
   Evidence against the head. It runs one `cr review --agent`. Fix the findings, commit, and run it again.
   Run `git fetch fork` and merge `fork/main` into the branch immediately before pre-pr and again right
   before the push; pre-pr fails git:behind otherwise. A commit after the stamp needs a fresh pre-pr, and
   the GREEN line must name the head. Pre-pr stops at the first FAIL, cheap gates first; `--keep-going`
   runs every gate.

   The PR body must be a file: `-F body=@<file>` or `--body-file <file>`. The hook denies an inline body, stdin and `--fill`.

   The review takes 4 to 10 minutes and the gates 3 to 5. Run the script in the background (Bash `run_in_background`). Read
   its log when the exit notice arrives. A foreground call can be cut off.

   The script runs `cr review --agent --committed --base <base>`. It first runs the free `cr usage --agent`.
   The time limit is 30 minutes. Set it with `--cr-timeout-min` or `PRE_PR_CR_TIMEOUT_MIN`. The floor is
   15 minutes. A lower value is ignored with a warning.

   A review passes only when its stream ends with a `complete` event. An unfinished stream, a failed
   outcome or unreviewed files fail the step. The findings stay in the log.

   The stamp records `cr_skipped`, `cr_skip_reason` and `cr_finished_runs`. The hook accepts a skip for
   these reasons only:

   - `cli-missing`: `cr` cannot start because it is not installed. No run is spent.
   - `cap`: the 2 CLI runs with new code of the branch are used (a run on a head with only docs, evidence,
     PR body or test snapshot changes does not count). It needs `cr_finished_runs` of at least 1.
     That count holds only runs that finished with a PASS.
   - `rate-limited`: no included review is left. It needs a positive `cr_retry_minutes` in the stamp.
   - `docs-only`: every changed file is docs, so the CLI had no file to review. It needs `cr_docs_only` and `docs_verified` both true in the stamp.
   - `answer-key`: the diff holds an answer-key path (old or new side), so no CLI review may read it. It needs `cr_answer_key` true and `answer_key_paths` a whole number of 1 or more in the stamp.
   - `cli-cap`: only when `coderabbit.cli_daily_cap_usd` is set (it is not set since 2026-11-30): today's paid CLI spend reached it. No run is spent. The
     script logs each billed CLI run in the paid ledger (`coderabbit-cli.md` "Billing facts").

   The hook denies every other reason:

   - `cli-error`: `cr usage` or `cr` failed with an exit code, a timeout or an auth error.
     A retry costs nothing. Fix the CLI and run again.
   - `flag`: you used `--skip-cr`. Use that flag to test the script, not to open a PR.
   - `no-changes`: the CLI saw an empty scope. Check `--base` and commit your work.

   Only one CodeRabbit step runs per branch at a time, across all worktrees. A second run fails while
   the first holds the lock. The run count is keyed on the branch name and its first own commit.
   A merge of main keeps the count. A rebase rewrites that commit and starts a new count.
2. Open the PR as a draft (`gh pr create --draft`), then call `pr_watch`. Call `pr_checkpoint` with
   `pr` and `body` (the file that `pre-pr.mjs --body` checked). With `checkpoint.ledger` false (the
   shipped default) the mod asks Dave the question itself, in this session, and the call waits for his
   answer. Do not ask him yourself. With `checkpoint.ledger` true the tool returns the question: ask it
   with AskUserQuestion, word for word, then call `pr_checkpoint` again (see "Ship flow: five taps").
   Then the mod adds the `review:` label and marks the PR ready, and the result tells you what he chose.
   A closed question records nothing: the PR stays a draft. Call `pr_checkpoint {pr}` again when Dave
   wants to pick. A headless run gets a text plan and records nothing. Never run `gh pr ready`,
   never add a `review:` label by hand, and never run `pr-checkpoint.mjs --confirm` or `--apply` from a
   shell. Lock A of the ccv3-mods `pr-checkpoint` hook denies a Write-tool edit of `pathway.json`.
   Lock B of the same hook denies any shell text that names it.
   To return a PR to draft, run `gh pr ready --undo`.
3. Batch every fix into one push. After the push, run `node scripts/github/cr-fix.mjs --pr <N>` in the
   PR checkout. It stops when local HEAD is not the PR head, or when CodeRabbit already reviewed the head. It reviews only the commits after the carry source.
   The carry source is the newest CodeRabbit review, or a newer clean summary-only round (see "What READY checks").
   Paste the one line of the script (`CLI fix review: <from>..<head> clean`) in the PR body. A body
   edit does not change the head. For a Major or Critical: fix, commit, push, and run it again.
   Then post one `@coderabbitai review`, only when the `pr_watch` line says a round is left or says Dave
   allowed the round. After a Minor-only round, a fix of 30 lines or fewer with a clean line needs no new
   review: READY carries the earlier one. Never push while a review runs: the push supersedes it and the review is lost.
4. Bundle small fixes in one area into one PR.
5. Do not stack PRs by default. `base_branches` is `main`, so a stacked PR gets no review. READY pins the
   review to the head, so each restack needs a new review.
6. When the week is busy, post `@coderabbitai rate limit` before a review request. It costs no review.
   The warn and wait counts are in the first paragraph of this section.

### Ship flow: five taps

Every decision that needs Dave is an AskUserQuestion, with the recommended option first. Dave never types a
command. A script builds each question, so you do not choose the options or their order. Run the script with
`--json`, pass its JSON to AskUserQuestion word for word, and act only on the label he taps.

| Step | Header | Get the question | The first option runs |
|---|---|---|---|
| 1 Commit and push | `Commit`, or `Push` when nothing is staged | `node scripts/github/ship-ask.mjs commit-and-push --msg <file> --json` | `git commit -F <file> && pwsh -File scripts/git-safe.ps1 push fork <branch>` in one command. "Push only" runs the push alone |
| 2 Open the PR | `Open PR` | `node scripts/github/ship-ask.mjs open-pr --json` (after a gate deny: add `--gate-denied`) | `gh api .../pulls -X POST -F draft=true -F body=@<file>` |
| 3 Review choice | `PR #<N>` | call `pr_checkpoint {pr}`; with `checkpoint.ledger` true it returns the question | the tool records his pick (call it again after the answer) |
| 4 Paid round | `Paid round` | `node scripts/github/ship-ask.mjs paid-round --pr <N> --json` | nothing: the first option is "No, keep it free". A Yes row exists only on cr-paid ALLOW; ESCALATE or no verdict gives "No" and "Stop here" |
| 5 Land | `Land` | `node scripts/github/ship-ask.mjs land --pr <N> --json` | `pwsh -File scripts/github/land-pr.ps1 -Pr <N>` |

- A ship-ask exit code other than 0 means no question can be asked (the reason is on stderr). Do not ask. "No question needed" depends on the step. For open-pr it means run the draft create alone. For land it means the review pick "No review, land when READY" already recorded the Land tap for this head: wait for READY and the seat's go, then run `land-pr.ps1`.
- The `decision-ledger` hook records only an exact option label. Free text, Esc, a timeout, an empty answer or
  an array records nothing. The hook then says "re-ask n of 2". Ask again, at most 2 times. After that, say
  "Nothing was recorded" and stop. The PR stays a draft.
- "Show the diff first", "Show the commits first" and "Show the PR body first": print it, then ask the same question again. "Stop here",
  "Keep open" and "Return to draft": nothing runs. Only the first option, or "Land when READY", lets the action run.
- Every paid action needs a tap. The CLI review has two exceptions. Its run 1 starts by default. Its run 2 starts with no tap one time for each branch, when `oneTap` is `on`.
  A paid review pick (`coderabbit`, `both`) gets a second question whose first option is "No, keep the PR a draft".
  A paid round needs his priced tap; post only with `node scripts/github/cr-paid.mjs post --pr N`.
  A dialog that returns the first row twice records nothing paid.
- With `decisions.enforce` true, `decision-gate` denies a PR create without the Open PR tap (except the standing yes below), and a land or merge
  without the Land tap. It denies a write to the decision store and to the seat GO store from any tool. No override exists. With the flag false the gate only warns.
- Standing yes for a draft open (Dave, 12-08; CCv3 only): step 2 needs no tap when pre-pr passed on the seat's GO head. Run the create ALONE, from the
  checkout that holds the stamp, in this form: `gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -F draft=true -F head=<branch> -F base=main
  -F body=@<file> -f title=<title>`. The body path is relative, a drive path or `/c/...`, never `/tmp/...`; PowerShell text holds no doubled quote.
  One `--jq` (or `-q`) with a quoted field list is allowed (`'.number,.html_url'` or one flat `'{...}'`). The head may carry the `Rev4nchist:` owner.
  The gate and `ship-ask.mjs` read the stamp of the folder that runs the call. Change to the card's own worktree in an earlier call.
  The gate denies a create that runs from another card's worktree, because it reads that card's stamp.
  The gate then checks these, all at once:
  - The folder is a CCv3 checkout, and `fork/<branch>` is the head.
  - The stamp has a time with a zone, is under 24 hours old, and matches the head and the body file.
  - The stamp holds the result rows of a real pre-pr run, and its CLI review ran (or the branch is verified docs-only).
  - A `go` or `go-kept` row is at the head.
  When the stamp names the head and a GO row is at it, `ship-ask open-pr --json` asks nothing. After a gate deny, ask with `ship-ask open-pr --gate-denied --json`.
  Anything else is denied as before: then ask the Open PR tap. That covers a chained command, `gh pr create`, a skipped review for another reason and a subagent.
  The allow is logged. Land keeps its tap, except when the HIGH or CRITICAL review pick "No review, land when READY" recorded it for this head. Known limits, shown to Dave at the Land tap:
  - The GO store and the stamp are plain files. The lock stops tool writes and plain shell text.
  - It does not stop code that imports `writeRow`, a set `CLAUDE_CODE_SESSION_ID`, a path built in code, or a junction.
  - A GO row never expires and has no revoke row. The 24 hour stamp age bounds it.
  - The pushed head is the local `fork/<branch>` ref, as in pre-pr-gate.
- Step 1 gate: `git push fork <branch>` (any wrapper: `git`, `git-safe.ps1`, `git-for.ps1`) needs the "Commit and push" or "Push only" tap for
  that branch and for the tree you push. "Commit and push" binds the staged tree, not the head, so a commit after the tap does not void it.
  "Push only" is offered when nothing is staged and commits are ahead. It binds HEAD's tree and passes only a bare push: the command holds nothing but
  cd, read-only git calls and pushes (no add, commit, redirect or trailing command). A merge or a new commit after the ask changes the tree and needs a new ask.
  Order: merge `fork/main`, stage, ask, commit, push. With nothing staged: ask, push.
  Run the ship as a bare `git commit -F <file> && pwsh -File scripts/git-safe.ps1 push fork <branch>`: no redirect, pipe or trailing command (any of them makes the gate read the old tree). Report the result in a second command.
  Pushes to `main`, dry runs and other remotes pass. A force or delete form is denied even with a tap, and so is a push to `origin`.
  Its flag is `decisions.enforcePush`: absent means warn only (a warning in the context, no block).
- Do not write the decision store by hand. A subagent cannot open a PR, land, merge or push: the tap is the main session's.

### When oneTap is on

`oneTap` is a value in `review-router.config.json` on main. It is `on` since 2026-12-27 (Dave's Land tap). At another value nothing in this part applies.

- Make the card of the PR before you ask: `docs/coordination/pr-card-prompts.md`, section "A live card". Below HIGH it stands on the Land question.
  At HIGH and CRITICAL it stands on the review question. With no good card the script gives the question of today. Ask that one.
- The tap is bound to the text of the card. It licenses `land-pr.ps1` for that head and nothing else, never a merge by hand.
  At HIGH and CRITICAL only the option "No review, land when READY" approves the merge. After each other option the Land question comes too.
- CLI review run 2 starts with no question, one time for each branch. Preflight names the most that it can cost. The run limit stays, and so does a daily cap when one is set.
  Ask `cli-run2` only when preflight or pre-pr says that the tap is needed: a run that died has used the one start.
  A run that did not get main from GitHub needs the tap too, because its `on` can be old. Run it again, or ask with `--gate-denied`.
  A rebase, an amend of the first commit or a local main that moves can start a new count. Then run 1 comes again, with no tap.
  A run 3 (`cap-override`) and a skipped review (`cli-skip`) keep their own tap.
- A config on main that nobody can read is not `on`: the question of today comes, and a run 2 needs the tap.

### PR review budget per class

The review router sets the class. This budget counts CodeRabbit PR reviews: the opening review and each
`@coderabbitai review`. It does not count CLI runs.

- The budget of a PR is in its checkpoint record (`pathway.json` `budget`, kept by the mod). The numbers
  below are the defaults in `review-router.config.json` `budget`.
- docs: 0 PR reviews. The router adds no label.
- normal, steering and infra: 1 PR review (1+1). The extra review is for a round after a Major.
- r3: 1 PR review, and at most 2 more after fix pushes (1+2).
- A Minor-only round needs no extra review when the fix is 30 lines or fewer: READY carries the review.
- A PR outside the risk list gets at most 2 cloud rounds. The risk list is the critical and parser globs and class r3.
  The budget gives this: normal, steering and infra are 1+1, and the extra round follows a Major. Only r3 (1+2) and
  Dave's answer to the mod's question ("Dave allowed round N") go past 2. A saved `pathway.json` keeps its old budget.
  Rounds 3 and later on such PRs found no real defect in the 2026-10-30 study.
- Put all fixes of a round in one push. Then post one `@coderabbitai review`, if a round is left.
- Do not click GitHub "Update branch" unless the merge needs it. Each click makes a new head and a new review.
- `pr_watch` counts the rounds used. At budget + 1 the mod asks Dave in the session. A PR at its
  budget gets no more `@coderabbitai review` until the line says "Dave allowed round N". Wait for his
  answer. Do not ask him in chat.

The `pre-pr-gate` PreToolUse hook enforces step 1. It denies `gh pr create` and `gh api .../pulls` with
POST in `Rev4nchist/Continuous-Claude-v3`. It allows the call only when `.claude/cache/pre-pr/stamp.json`
names the head and is under 24 hours old. It denies a stamp that skipped the CLI review for a reason that
step 1 does not list.

- A command must name exactly one body file: `-F body=@<file>`, `--body-file <file>`, or `-F <file>` on
  `gh pr create`. The file must hash to the stamp's `body_sha256`. The hook denies a second body source,
  a repeated body flag and `--input`.
- The checkout decides the target. Only a CCv3 signal overrides it: a CCv3 `--repo`, `-R` or `GH_REPO`
  value, a CCv3 `repos/<owner>/<repo>/` endpoint text or a CCv3 PR URL anywhere in the command. Such a
  command must run in a CCv3 checkout.
- The hook never names a foreign repo. A gated command in a CCv3 checkout is always gated, whatever
  `-R` it holds. To act on another repo, run the command from that repo's checkout.
- Accepted residual: from a foreign checkout, a CCv3 `-R` hidden by shell syntax (`v""3`, `-dR`) is
  not seen. The hook guards against mistakes, not a hostile agent.
- When `refs/remotes/fork/<branch>` exists, it must equal the stamped head.
- The hook reads the command text with its continuation lines joined.
- If the hook cannot check the stamp, it denies a PR-create command. A git timeout, a git error or an
  unreadable remote causes this. The deny text says so. Run the command again.
- The deny text names the command to run.
- The checkpoint rules of the same hook: a non-draft create, a shell `gh pr ready`, a hand `review:` label
  (also `gh pr create --label`), a shell `pr-checkpoint --confirm` or `--apply`, and a non-literal `--repo`.
  `checkpoint.enforce` in `review-router.config.json` decides. It is `true` (enforced): the hook denies
  each of these commands. Spike S6 passed live on PR #217. The mod added the label at 00:22:23Z and
  marked the PR ready at 00:22:25Z. The CodeRabbit check started at 00:22:59Z. With `false` (warn
  mode) the hook allows the command and logs a `warn` row to the guard decision log. The stamp rules
  above are enforced in both modes.
- Residual risks, accepted: GraphQL with the query text in a file (`-F query=@file`) shows the hook no
  label or ready text. `gh pr ready --undo` and `-F "draft=true"` inside quotes read as a ready and a
  non-draft create (the hook does not lex quotes). Lock A of the ccv3-mods `pr-checkpoint` hook closes the Write-tool route.
  Lock A denies a Write, Edit, MultiEdit or NotebookEdit of `pathway.json`. Lock B of the same hook
  denies any shell text that names `pathway.json`. An indirect script that builds the path from parts is accepted.
  Lock B also denies a gh write shape whose text names `pathway-confirmed`, the router's marker.
  A gh write shape is any of these.
  A comment is one. A `pr edit` or `pr create` with a body is one.
  An `api` call with POST, PATCH or PUT is one. A `body=` field is one.
  A GraphQL mutation is one. The `--input` flag is one.
  A gh read that names the marker is allowed. A node or
  PowerShell script that posts the marker, or a body file that holds it, is accepted. A confirmed label is tied to
  HEAD, not to a PR number, in this hook: `gh pr edit <other> --add-label review:deep` passes while that
  pathway stands. Lock B also checks the PR number against its store record.
  The hook does not read a subcommand built from a variable (`gh pr $sub 201`).
  The hook reads the mode from the cwd checkout. Sometimes that cwd has no readable
  `review-router.config.json`. Then the hook enforces a command in three cases. Case one: the command names CCv3.
  Case two: the command is a self-confirm. Case three: the command runs in a CCv3 checkout.
  A readable config keeps its own `enforce` value.
- Residual risk, accepted (Dave, 2026-10-30): `review-status.mjs` trusts the `CLI fix review:` line in the PR body.
  Anyone who can edit the body can write that line. This is the same trust as a label, which needs write access.
- Residual risk, accepted: a router comment written before the consumed line existed has no `consumed` id.
  A stale marker on such a PR can count once more at the next same-head ready. After that run the router saves the id, and the marker is bound.
- `SKIP_PRE_PR_GATE=1` is Dave-only. An agent never sets it, never suggests it, and never copies it
  from a deny message. It works only as a leading assignment. Each use writes an `override` line to the
  guard decision log.

The gate stops accidents, not evasion. It cannot see a `gh` alias, `hub`, `curl` or a GraphQL
`createPullRequest` call. It cannot see a GitHub MCP tool call, a script that wraps `gh`, or a forged
stamp. A PR opened one of those ways skips the checks. It wastes the reviews this section protects.



## Review band and review models (review matrix, 2026-11-01)

Spec: `.claudedocs/2026-11-01-review-matrix.md`. Dave chose option A.

- `bandOf()` in `review-router.mjs` computes the band from the changed files. The numbers live in the `matrix` block of `review-router.config.json`.
- Bands: LOW, MID, ELEVATED, HIGH, CRITICAL. HIGH is 5 or more control-plane files (`matrix.control_plane`). CRITICAL is a `risk:high` label or an r3 path.
- LOW, MID and ELEVATED: `/pathway` recommends `none`. HIGH and CRITICAL: it recommends `coderabbit` at `matrix.bot_budget` only under the interim CodeRabbit rule below. Every band also offers "No review, land on CI ($0)" (`none`). At HIGH and CRITICAL only Dave's tap records it (`--by dave`, also when `none` is the recommendation). It adds `review:none`, so the router adds no review label when the PR leaves draft. At HIGH and CRITICAL the question also has the row "No review, land when READY ($0)" (card high-pick-land-when-ready, Dave 12-10 D4), after "No review, land on CI", while the question has fewer than 4 rows. It records the same `none` pick and writes Dave's Land decision for that head ("Land when READY (from the review pick)", the same tap stamp, in the step that uses the tap up, only when the PR head on GitHub is the picked head). `ship-ask.mjs land --pr <N> --json` then says "No question needed". `land-pr.ps1`, READY, the seat's land word and go still apply. A push voids it; a return to draft removes it.
- Dave can still press CodeRabbit on any band. That is an escalation.
- **Interim CodeRabbit rule (Dave, 2026-11-04).** CodeRabbit is scarce: $0.25 a file, $50 a month. `/pathway` recommends the CodeRabbit PR bot only when one of these holds:
  - The PR has the `risk:high` label.
  - The band is CRITICAL and a changed file is on `CRITICAL_TRUST_BOUNDARY` (`review-router.mjs`) or on `matrix.security_tier`.
  Everything else recommends `none`: HIGH by gate files alone, CRITICAL from an r3 path alone, CRITICAL with only a `checkpoint.critical` file, ELEVATED, MID and LOW.
- A docs-only PR never gets a CodeRabbit recommendation, even with `risk:high`. Docs-only wins.
- Month cap: `coderabbit.monthly_file_cap` is 160 files. When the month-to-date files plus the reviewable files of this PR are over the cap, `/pathway` recommends `none` and says why. Dave can still press CodeRabbit by hand.
  The count comes from the paid ledger (`node scripts/github/cr-paid.mjs month`, America/Chicago month, PR rows only). The ledger records paid rounds only, so it undercounts reviews that used a free slot.
  An unreadable ledger also stops the recommendation.
- Unread PR labels stop the checkpoint at every band. A hidden `risk:high` label would change the answer.
- This rule is interim. Rule 2 (an UNCERTAIN Major after a verifier) is not part of it.
- At HIGH and CRITICAL a `review:none` label alone is not a pick. The router saves `pathway=none` there only when a fresh `pathway-confirmed` marker for the head names `none`.
  Without it the router writes a note, saves no checkpoint, and READY says `review:none has no saved checkpoint`. Below HIGH the label still counts.
  A `none` saved with no marker at a lower band stays when a push raises the band to HIGH or CRITICAL. The router writes a note and leaves the pathway alone.
  After a gated first run, the recovery is: return the PR to draft, then call `pr_checkpoint {pr}`. A fresh `none` marker then saves the checkpoint.
- A lone `risk:docs` label asks for no bot only when the router classed the head as `docs`. On a higher class READY keeps a bot required and says why.
- A parser file keeps rule R2 (one review, no loop) only when the interim rule recommends CodeRabbit. A critical file (R3) and an r3 path (R4) follow the same gate. The floor (aegis + critic) stays.
- A config without a `matrix` block keeps the rules R1 to R5 and RS.
- The router ledger line names the band. The state comment and the labels do not carry it yet.

**Never run a review in fast mode.** (Dave, 2026-11-01)

- Claude review agents (critic, aegis, principal-reviewer) never run in fast mode.
- Cursor review runs pass `--model` with an explicit value.
- Use only `grok-4.7-high` (or `grok-4.7-xhigh` for CRITICAL). No band may use `grok-4.7-low`, `grok-4.7-medium` or `composer-2.5` now (bake-off, 2026-11-01).
- Never use Auto. Never use a model name that contains `fast`.
- Never fall back to the CLI default model. If the model is not allowed, stop the run.

## Waiting for the review

- CodeRabbit reviews when the PR has `review:coderabbit` or `review:deep`. A push does not start a
  new review: after a fix push, post one `@coderabbitai review` for the new head, only when the
  `pr_watch` line says a round is left. A Minor-only round with a fix of 30 lines or fewer needs
  none: READY carries the earlier review. Greptile does not
  review by itself while its `autoReview` is `[]`. Wait for each required bot's review of the exact
  head. Use `pr_status` or `review-status.mjs`, not a 👍 emoji or a bot comment.
- Proof of a CodeRabbit review is a `coderabbitai[bot]` review object on the head whose body includes
  "Actionable comments posted: N", or its summary comment naming the head. A green `CodeRabbit` commit
  status or rate-limit notice alone is not a review.
- When Greptile does review (auto review on, or on request): proof is a `greptile-apps` check run on
  the head that ended `success`. A check that ended `neutral` with "Review was cancelled" was
  superseded by a push: it is not a review.
- Greptile writes its summary in a `<!-- greptile_summary -->` comment, or in a
  `<!-- greptile_comment -->` block in the PR body. When you edit a PR body, keep that block byte
  for byte. An edit by a person after a body summary makes the gate report UNAVAILABLE until
  Greptile rewrites it. Edits by apps are fine.
- Batch fixes into one push. Every review uses a bot allowance or credit. At the PR's budget, stop.
  The mod asks Dave in the session. Report the open findings to Dave.

### Free-slot queue (HIGH and CRITICAL, Dave 2026-11-02)

CodeRabbit's included slot is scarce: about one review an hour. For a HIGH or CRITICAL PR with a
CodeRabbit review owed, `scripts/github/slot-queue.mjs` owns the post. One process at a time takes the
slot and posts `@coderabbitai review`. The state file is `~/.claude/state/coderabbit-slot.json`.

- The queue adds a PR when `/pathway` applies a `coderabbit` or `both` record in band HIGH or CRITICAL.
  A PR whose label review has not started waits in `opening`. A round-2 grant waits in `awaiting-fix`
  until the fix push, then moves to `queued`.
- Order: Dave's pin, CRITICAL, escalated HIGH, HIGH. The oldest `queuedAt` wins a tie. SAMPLE items
  (shadow sync only) go last.
- If a `pr_watch` line says the free-slot queue holds the PR, do not post `@coderabbitai review`. Not for
  a rate limit, not at 30 minutes, not after a fix push. A second post only burns a slot.
- A CRITICAL PR queued 30 minutes gets a paid ask. A queued PR 60 minutes old is `timed-out`. Both toasts
  offer a paid round or a wait. Only Dave's tap starts a paid round: ask the Paid round question
  (`ship-ask.mjs paid-round --pr <N> --json`). It has a Yes row only when `cr-paid.mjs` says ALLOW. On ESCALATE or
  no verdict it offers no paid round, only free options, and the question says why. A paid round posts only after ALLOW and his tap on Yes.
- A timed-out PR is still not READY. READY needs a CodeRabbit review of the head. On the STALLED line,
  run the principal-reviewer agent on the head (not in fast mode) and report its findings. Do not post.
- The `pr-checkpoint` mod (Lock A, Lock B) denies `slot-queue.mjs add`, `decide` and `drop`, and any write
  of the state file. Read the state with `/slot` or `slot-queue.mjs list --json`. Only Dave moves the queue.
- A request comment on the head from a person or model counts as the post, so the queue does not post
  twice. A post that makes no review in 20 minutes counts once. A second one marks the item `stuck`.

## No review on the head

Never request a review on a draft or on a `review:none` PR. A draft waits on Dave's pathway tap: call `pr_checkpoint {pr}`. A
`review:none` PR with no router state needs the review-router workflow re-run for that head.

On a coderabbit or both PR with no CodeRabbit review 30 minutes after ready, the mod asks Dave
in the session. It posts one `@coderabbitai review` only when he answers Yes. Do not post it yourself.
A HIGH or CRITICAL PR that the free-slot queue holds gets no such ask: the queue posts (see
"Free-slot queue").
Never post a review request while the CodeRabbit commit status is pending: a review is running. The
mod asks nothing in that state.

For a draft, `review-status.mjs` says "no CodeRabbit PR-bot review of the head commit. Draft: call
pr_checkpoint {pr}; do not request a review". Follow it.

On a PR with a checkpoint record, a missing, skipped or failed CodeRabbit review is a round. Follow the
`pr_watch` line. Post `@coderabbitai review` only when it says a round is left or Dave allowed it.

On a PR with no checkpoint record (opened before the checkpoint, or by another route), watch for two cases.
Case one: no review from a required bot appears on the head after 30 minutes.
Case two: the last review was cancelled, failed or skipped.
In either case, post ONE review request for that bot (`@coderabbitai review`), then wait again.
Skip this when the free-slot queue holds the PR.

After a CodeRabbit "Review rate limited" or "Review limit reached" notice, do not post
a plain request. When the next slot is over 15 minutes away, follow "Paid PR reviews (Dave, 2026-10-30)".
Otherwise wait. If the request also produces no review, report to Dave. With his merge
yes, post the reason on the PR, then run `land-pr.ps1 -Pr <N> -IgnoreReview -WaiverReason "<why>"` (PR #111 precedent).

Review waiver: after Dave's explicit yes to waive the bot review, post a PR comment that starts with
`Review waived by Dave`, then the reason. Post it only after that yes. `pr_watch` then stops queueing the
opening-review question for that PR. The comment is not proof of Dave's yes (the agents post as the same
account), so it hides no alert and changes no status text. Do not word it any other way: the watcher
matches the exact phrase.

On a both PR, the mod asks Dave once in the session for Greptile on the final head. Post `@greptileai`
only when he asks: each review bills a credit. Do not raise the review tier (`@greptileai review this at apex`, 10 credits) without Dave's
yes. Do not use `review:deep` until the Apex-billing root cause is found (D3).

## When the review lands

1. Read every finding. Greptile marks each with a severity badge (P0-P2); for a CodeRabbit finding,
   use its own severity as the nearest level:
   - P0: must fix before merge. Never dismiss a P0 without Dave's yes.
   - P1: fix, or dismiss with a one-line reason.
   - P2: fix if cheap, or dismiss with a reason.
   - Any level: a security, privacy or data finding that is new to you or unclear. Ask Dave before you
     fix or dismiss it.
   - Read the whole review body. CodeRabbit lists "Outside diff range comments (N)" there. They have no
     thread, so no thread count shows them. READY (`review-status.mjs`) collects the findings from every CodeRabbit
     review body of the PR and counts each marker id once. The body needs no "Actionable comments posted" sentence.
     A push does not clear them. READY fails while a finding has no bullet that names it (gate A, finding identity).
     A body with the heading and no marker ids falls back to the count N: it needs N bullets.
   - Fix each one, or list it in the PR body under the heading `Outside-diff: handled`. Write one
     top-level bullet per finding, with the fix commit or the reason.
     Each bullet names the finding by its CodeRabbit marker id (`cr-comment:v1:` plus exactly 24 hex characters,
     written as a whole token) or by its `path:lines`. A marker of another length counts as no id.
     Filler bullets do not count. A marker in an HTML comment does not count.
     A nitpick needs no bullet.
     READY reads only the quoted lines under the "Outside diff range comments (N)" heading.
     It also reads the "Follow-up Comments" section of a newer body: one finding per marker, up to the next `---` line.
     Name those findings the same way. A marker after that line is no finding.
     It counts a finding repeated in two reviews once.
     A review body with no markers falls back to the count: N findings need N bullets.
     The READY reason lists each unnamed finding by id and `path:lines`.
   - Read every finding of the NEWEST round: inline, outside-diff and nitpick. Nobody may merge on a round that
     nobody read. READY blocks an open thread and an unhandled outside-diff finding. It has no gate for a
     nitpick, so you are that gate. In the 2026-10-30 study, 14 of 37 later rounds got no fix and no reply.
2. Fix real findings on the PR branch. Commit and push once.
3. For each real finding you fixed, reply `Fixed in <sha>: <what changed>` and add a 👍 reaction to
   the finding. Then resolve the thread through GraphQL `resolveReviewThread`. The bots never
   resolve GitHub threads themselves. On a Greptile finding, start the reply with `@greptileai`.
   Post each reply with `node scripts/github/reply-thread.mjs <pr> <comment-id> --body-file <file>`.
   Write the file with the Write tool. Never build the reply in a PowerShell hashtable: `-f body=$h[$id]`
   posts the text `System.Collections.Hashtable[<id>]` (14 replies on #225, #227 and #238).
4. For each false positive, reply `<reason>` (with `@greptileai` on a Greptile finding) and add a
   👎 reaction to the finding. Then resolve the thread.
   The bots learn from replies and from 👍 and 👎 reactions. React only on a finding you
   judged: 👍 means real and fixed, 👎 means false positive. Add a reaction with
   `gh api repos/<O>/<R>/pulls/comments/<comment_id>/reactions -f content='+1'` (`-1` for 👎).
5. Never resolve a thread you did not act on.
6. Request the review of the new head (`@coderabbitai review`; a push does not start one) only when the
   `pr_watch` line says a round is left, or after the line says "Dave allowed round N". After a
   Minor-only round with a fix of 30 lines or fewer, post nothing: READY carries the earlier review.
   Never post while the CodeRabbit status is pending. Before any request, run the cap check in
   "Paid PR reviews (Dave, 2026-10-30)". Then wait.
7. Post the outcome to the user: finding count, fixed count, dismissed count, Greptile confidence
   (when Greptile reviewed), CI status.
8. For FourthBot, add a Sync row in the Grok↔Claude comms hub.

Never merge the PR. That is a separate, confirmed decision. Before Dave says merge, check three facts: you
read the newest round in full, the fix push is verified (`review-status.mjs` on the pushed head), and the carry
line or a review names that head.

## Paid PR reviews (Dave, 2026-10-30)

Interim rule (Dave, 2026-11-04): `/pathway` recommends CodeRabbit only for the `risk:high` label, or for band CRITICAL with a trust-boundary or security-tier file. See "Review band". A docs-only PR gets none. Over 160 files a month, it recommends none. Check the count with `node scripts/github/cr-paid.mjs month`. It counts paid rounds only.

Billing facts (CodeRabbit docs, measured on PR #221):

- A reviewed file costs $0.25.
- Round 1 bills every reviewable PR file. A later round bills only the files changed since the last reviewed commit.
- Billing exclusion by `path_filters` is unproven. `cr-paid.mjs` shows both file counts. The price and the cap use the unfiltered count.
- The mode is On demand. Past the included limit, a plain `@coderabbitai review` never bills.
- A paid round needs Dave's priced tap. `cr-paid.mjs post --pr N` then posts `--use-credits` (current commit only).
- In Automatic mode, an over-limit review bills with no prompt. So run the cap check before EVERY review request.

Offer a paid round when ALL six conditions hold:

1. READY needs a CodeRabbit review of this head, and no carry is possible.
2. The round is inside the PR round budget (`pr-checkpoint`: 1+1, risk list 1+2).
3. The next included slot is more than 15 minutes away (comment `@coderabbitai rate limit`). Otherwise wait.
4. The round costs $5 or less.
5. The paid spend of all sessions today (America/Chicago date) plus this round is $15 or less.
6. For round 2 or later: every finding of the last round is fixed, its threads are resolved, and the `cr-fix` line is clean.
   A round past the opening is paid only on a CRITICAL PR or after Dave granted that round. A HIGH PR's extra round
   waits for the free slot (review matrix, Dave 2026-11-04). `pr_watch` leaves the paid line out otherwise.

Stop and ask Dave when any of these is true:

- The round is past the budget.
- A fix round brings a new Major in code the fix touched (a spiral).
- The fix since the last reviewed commit is over 30 lines or adds files.
- Either cap would be crossed.
- This would be the third paid round on one PR.

Commands:

1. Run `node scripts/github/cr-paid.mjs check --pr <N>`. It checks conditions 4 and 5, the paid round count and the fix size. It does not check conditions 1, 2, 3 and 6.
2. On ALLOW (exit 0), ask Dave the priced question; after his tap run `cr-paid.mjs post --pr <N>`.
3. On ESCALATE (exit 3), or on exit 2 (no verdict), offer no paid round. Post nothing. Run `ship-ask.mjs paid-round --pr <N> --json`: its question has no pay option and states the reason. Pass it to Dave, then stop.
4. `post` records the round itself in `~/.claude/state/coderabbit-paid.jsonl`. Do not run `record` after it: the round would count twice.
5. Run `node scripts/github/cr-paid.mjs today` to read today's total.

Packaging rules:

- Open fewer, larger PRs: bundle related work in one area into one PR (Dave, 2026-10-30).
- Larger PRs need fewer rounds: 0 to 10 file PRs average 2.2 rounds, 26 to 60 file PRs average 1.75.
- Round 1 bills every reviewable file, so a round 1 over 20 files goes past the $5 cap and needs Dave.
- `docs/**`, `thoughts/**` and vendored skills are not reviewed.
  Billing exclusion by `path_filters` is unproven. The price and the cap still count them (the unfiltered count).
- Run the Claude review and the `pre-pr.mjs` CLI review before round 1.
- Push once per fix round.

## Proof in the PR body (live, P4b)

Every PR body names one proof type and shows its evidence. `review-status.mjs` reads it from the PR
body only, never from a comment. Write the Evidence block from `pr-and-commit-style.md` when you open
the PR. After each push, run the GREEN check again on the new head and update the GREEN line only.
Keep the CodeRabbit and Greptile blocks in the body byte for byte.
Edit the body with a Node or Bash read-modify-write that keeps LF line endings. PowerShell
`gh api ... --jq .body | Out-File` writes CRLF and changes the CodeRabbit block.

| Proof type | Use it for | RED (BEFORE for a refactor) | GREEN, on the head |
|---|---|---|---|
| `bugfix` | a defect | A test or probe that reproduces the bug fails on a commit before the fix. | The same command passes. |
| `feature` | new behaviour | The end-to-end check, written first, fails. | The same check passes. Add unit tests only where the end-to-end check cannot reach. |
| `refactor` | behaviour that must not change | BEFORE: the full suite passes on the commit before the change. | The same suite passes. |
| `ui` | an interactive or UI change | The Playwright run at desktop and phone width fails. | The same run passes at both widths. |
| `harness` | a hook, rule, skill or agent | The docs/testing-standard.md "Testing" row shows the old behaviour. | The same row shows the new behaviour (see "Harness proof"). |
| `docs` | text only | None. | None. Valid only when the review router classed this head `docs`. |

Name one type. A PR that mixes types names the type of its riskiest change.

### Harness proof

Use the docs/testing-standard.md "Testing" row for the surface you changed.

- A hook: build it, then pipe a real payload into the built hook. This is the full row, and it runs
  before the merge.
- A rule, skill or agent: run the static gates (`context-budget-guard.mjs --repo`, `audit-skills.mjs`,
  `check-agent-model-drift.mjs`, `check-agent-body.mjs`) and `rule-router-probe.mjs` in the worktree.
  The behaviour run, `claude -p` on a prompt the change targets, needs the change in `~/.claude`.
  Policy: do not sync a branch into `~/.claude`. Run that step after the land and note it on the
  PR. It is not a READY item.

### Closest executable check

Work with no test harness still needs RED and GREEN. Use the closest executable check. It is the
cheapest command that does three things:

1. It runs the real artifact the way a user or the harness runs it.
2. It exits non-zero, or prints a named failure line, when the behaviour is wrong.
3. It gives the same result when you run it again.

Prefer, in this order:

1. An existing probe or gate script.
2. A short script in `.claude/cache/e2e/` that reads the real artifact and checks the change. Keep
   it and name it.
3. A `claude -p` run whose JSON shows the behaviour.

These are not checks: reading the file, a grep hit, "it compiles", a type check alone, an agent's
report. For a pure addition, RED is the same check on the commit before the change. It shows the
missing behaviour. Subagents never commit: the main session supplies the RED commit, and it can be the base.

### What READY checks

- One `Proof type:` line, outside HTML comments, code fences and bot blocks. It uses a known type.
  Write one type only, with at most a parenthetical after it.
- Each field the type needs, once: a command in backticks, `@`, a commit SHA (7 to 40 hex
  characters) and a fenced output block that is not empty. A placeholder like `<command>` fails.
- The GREEN SHA is the head.

CodeRabbit carry. READY accepts the newest CodeRabbit review of an earlier head when all of these
hold. `review-status.mjs --json` then prints `coderabbitCarried: { from, deltaLines }`.

- That review has Minor or nitpick findings only. `review-status.mjs` maps Trivial to minor. An unknown severity counts as Major.
  A review with no "Actionable comments posted" sentence counts 0 inline comments. Its body severity and outside-diff marker checks still apply.
  READY also counts its outside-diff findings, and the PR body must list each one as handled.
  A body with nothing to read blocks the carry.
- A clean round can leave only the summary comment and no review object. That summary is a carry source when it
  meets seven conditions. The CodeRabbit app wrote it. No person edited it. It is not a notice.
  It says "No actionable comments were generated". It covers an earlier commit, not the head. It is newer than the newest
  review object. No review object holds the commit it covers.
  The covered commit comes from the first coverage marker of `kind: reviewed`, even when other markers exist.
  With no coverage marker, it comes from the last "between <sha> and <sha>" line.
  A coverage marker with no reviewed kind, or one that is unreadable, rules the summary out. The "between" line then does not count.
- The head is `ahead` of the reviewed head. The delta is 30 lines or fewer: additions plus
  deletions over the files that are in both the compare and the PR. A merge of main that touches
  other files does not count. A change of main inside a PR file still counts. A compare of 300 files blocks.
- The router state names the head. The class is not r3 and the PR has no `risk:high` label.
- No PR file matches `checkpoint.critical` or `checkpoint.parser` in `review-router.config.json`.
- The PR body holds a `CLI fix review: <from>..<head> clean` line from `cr-fix.mjs`. `from` is the first 7 or more
  hex characters of the carried review's commit. `head` is the start of the current head. A missing, old or
  not-clean line blocks the carry.
- The CodeRabbit status is not pending. CI is green. The proof GREEN line names the head.

Sometimes only the CLI line blocks the carry. Then the reason tells you to run `node scripts/github/cr-fix.mjs --pr <N>`.
It also tells you to put the output line in the PR body. It does not ask for a review. Do not post `@coderabbitai review` for it.

Any other missing fact blocks the carry. Then READY asks for a review of the head as before. A carry does
not clear unresolved threads, outside-diff findings or the Greptile requirement.
READY counts outside-diff findings in every CodeRabbit review body, with or without the review sentence.
A carried round with unhandled outside-diff findings stays NOT READY.

`review-status.mjs --json` prints `coderabbitCarryBlockers`. It is a list of strings that stopped the carry.
It is not a READY reason and does not change READY. The text output lists the strings under the reasons.

`cr-fix.mjs` stops with exit 2 when CodeRabbit already reviewed the head. The head has a review object, or a trusted clean summary that covers it.
It prints "CodeRabbit already reviewed the head; no CLI run needed" and spends no CLI run.
`cr-fix.mjs` lists the merge commits in `<from>..HEAD` after the run. It names each one on stderr, with 7 characters of the sha.
The review still runs, and the exit code does not change. Merged-in code, such as main, is part of that review.
A finding may come from that code and not from your fix commits. Read `.claude/cache/e2e/<date>-cr-fix-<head7>.txt`
to see which commit holds a finding. The `CLI fix review:` line on stdout keeps its form, so the carry still reads `clean`.

READY checks the shape and the head. It does not judge whether RED really failed. The reviewer does.

Exemptions:

- A Dependabot PR, as defined at the top of this file.
- A `docs` PR. It still writes `Proof type: docs`. The review router's comment must name this head
  with class `docs`, and every `risk:*` label must be `risk:docs`. No RED or GREEN is needed.
- A repo other than CCv3. `review-status.mjs` runs the check only for it.
- `land-pr.ps1 -IgnoreReview` skips this check with the rest. It needs `-WaiverReason "<why>"`: without a reason it refuses before any merge call. The reason goes to the `waiver` field of the land ledger. Post the reason on the PR too.

### Last step before done

Before you say done or fill in GREEN, read
`~/.claude/skills/_vendor/pstack/skills/principle-prove-it-works/SKILL.md` and apply it. Keep the
artifact in `.claude/cache/e2e/`. Never commit it.

## Before you call a PR ready, or land it

Run `node scripts/github/review-status.mjs <N>`. Say "ready" only when it prints READY. READY means:
every bot the labels require reviewed the CURRENT head commit (a CodeRabbit PR-bot review, not CLI
output; a CodeRabbit carry counts, see "What READY checks"; while Greptile auto review is off, CodeRabbit replaces Greptile in that list; a Dependabot PR
as defined above needs none); a Greptile review, when required, has a check run `success`, a summary
naming that head and confidence at least 4/5; 0 threads unresolved from any reviewer; every commit status other
than CodeRabbit's is `success`; every check run other than Greptile's is completed with `success`,
`neutral` or `skipped`; the PR body names one proof type with its evidence, and its GREEN line names
the head (see "Proof in the PR body"; a Dependabot PR needs none); the `Outside-diff: handled` list
covers every outside-diff finding in the CodeRabbit reviews of the PR (see "When the review lands");
and `mergeable_state` is clean. A merge was once called safe 92 s before a
reviewer found a real defect on the new head.

That sentence is what `review-status.mjs` implements today. It does not close three gaps observed on
2026-10-25 (Phase 0 baseline). They are not gated live. The target READY definition at the end of this
file is meant to close them. Do not treat this list as a live gate:

- **Merge-before-bot** (#147, #150, #151): the merge landed before Greptile posted. CodeRabbit often
  ended "Review failed - The pull request is closed."
- **Reviewed but unanswered** (#152): both bots reviewed final head `37ed7905`, and 7 threads had no
  replies, then the merge landed.
- **Green check ≠ review** (#149): the Greptile check ended `success` and no review or summary was posted.

Land only after Dave taps the Land question (`node scripts/github/ship-ask.mjs land --pr <N> --json`, asked with
AskUserQuestion; see "Ship flow: five taps"). A chat word is not a tap. Only "Land now" or "Land when READY" lets a land run.
The tap is bound to the PR and its head: a push voids it. With `decisions.enforce` true, `decision-gate` denies
`land-pr.ps1`, `gh pr merge` and `gh api .../merge` without it, and `land-pr.ps1` checks it too (`land-decision.mjs`),
then uses it up after the merge. After a partial failure run `land-pr.ps1 -Pr <N> -CleanupOnly`.
Land it with `pwsh -File scripts/github/land-pr.ps1 -Pr <N>`. It re-checks, merges
through REST pinned to the head SHA (GitHub refuses if the head moved), fast-forwards `main`, and
removes the worktree and branches. It syncs `~/.claude` itself, always from a temporary detached
worktree of `main`: other sessions share the primary checkout and can switch it mid-sync. If it
prints "skipped" or "NOT confirmed synced", sync by hand the same way, never from the primary
checkout: `git worktree add --detach <tmp> main`, then in `<tmp>` run
`scripts/sync-to-active.sh --changed` with Git Bash and `SYNC_MAIN_DETACHED=1`
(`C:\Program Files\Git\bin\bash.exe`; `bash` on PATH is WSL), then `git worktree remove <tmp>`.
Never hand-copy a synced file into `~/.claude`: the next sync quarantines it.
Every step is idempotent; re-run after a partial failure.

Gate C, the pre-merge re-check: `land-pr.ps1` records the time of its last READY check.
Right before the merge call, it runs `node scripts/github/land-recheck.mjs`. That script re-reads the PR, its reviews, its comments and the head's commit statuses.
It reads the comments with their edit history, through the same reader READY uses (`readIssueComments`).
It refuses, and nothing merges, in four cases:

1. The head SHA changed.
2. A CodeRabbit review, or an edit of the CodeRabbit summary comment, is newer than the READY check.
3. A person's `@coderabbitai review` or `@coderabbitai full review` comment is newer than the last CodeRabbit review with a body.
   It is also newer than the CodeRabbit summary comment. That second test counts only a summary that is trusted, covers the head and is not a notice.
   Then a review is in flight.
   A clean on-demand round can end as a summary edit with no new review object. That edit answers the request.
   Trusted is the READY rule (`trustedCodeRabbitSummary`): a summary a person or another app edited, or one with no readable edit history, answers nothing.
4. The CodeRabbit commit status on the head is pending.

Exit 1 is a refusal. Exit 2 is a read error or a bad payload. `land-pr.ps1` treats both as a refusal and prints "Nothing was merged".
`land-pr.ps1` takes the READY time from the local clock minus a 120-second margin, before the READY check reads the PR, and prints the margin.
A review that landed in the 120 seconds before the READY check counts as new, so a local clock that runs ahead of GitHub cannot hide it.
A clock skew can still refuse a PR by seconds. The check fails closed.
`-IgnoreReview` still bypasses the READY check and the re-check. It needs `-WaiverReason "<why>"` and prints a skip line with the reason. Post the reason on the PR.

### Gate D, the none-pick check (self-approved `review:none`, Dave 2026-11-03)

Anyone with write access can add the `review:none` label. The checkpoint engine takes `--by dave` at every band.
So at HIGH and CRITICAL the label and the router state do not show that Dave chose "no review".
The `pr-checkpoint` mod stores how each pick arrived (`via`: `dialog`, `composer`, `bridge` or `auto`) in its `checkpoint:pr:<n>` record.
After Gate C, `land-pr.ps1` runs `node scripts/github/land-none-check.mjs <pr> --repo <repo> --head <sha>`.

- It needs a record only for a PR whose labels ask for no bot (`review:none`, or a lone `risk:docs`) at band HIGH or CRITICAL. The band comes from the live files and the base-branch config.
  `review:none` next to `review:coderabbit` asks for a CodeRabbit review, so it needs no record. A no-bot PR whose band cannot be computed (a config with no `matrix` block) is refused.
- The record must be Dave's: `pathway none`, `label review:none`, `decided_by dave`, and `via` `dialog` or `composer`.
  A `bridge` pick (a typed word from Remote Control), an `auto` pick and an old record with no `via` are refused.
- The record's head must equal the PR head. A push after the pick makes it stale: Dave picks again for the new head (return the PR to draft, then call `pr_checkpoint {pr}`).
- The live band must not be above the band at the pick.
- It reads the `ccv3-mods_*.json` files in the plugin store folder of `~/.claude` on the machine that lands. No store file is a refusal.
  Two files that both hold a record for the PR are a refusal that names both. A file that is not JSON is ignored when another file holds a good record, and the provenance line names it. With no good record it is named in the refusal.
- Exit 1 is a refusal. Exit 2 means it could not decide. `land-pr.ps1` treats both as a refusal and prints "Nothing was merged".
- A pass prints one provenance line, for example `Dave chose none at 2026-11-03 21:42 CST via dialog, head 507f9d3 (band HIGH, store <file>)`. The line goes into the `LANDED` summary.
- With `-IgnoreReview` the check still runs with `--warn`. It prints the line or a `WARNING`, and the merge goes on. The line is in the `LANDED` summary.
  A HIGH or CRITICAL `review:none` PR with no record lands under `-IgnoreReview` with that loud warning. `-IgnoreReview` needs `-WaiverReason`; there is no other flag.

The merge is Dave's "land" yes. The provenance line makes that yes informed: a missing or odd line is the signal.
Probe: `node scripts/github/land-none-probe.mjs` (fixtures only, no GitHub write). Tests: `node --test scripts/github/land-none-check.test.mjs scripts/github/pr-checkpoint-no-review.test.mjs`.

**Residual, stated plainly.** Gate D detects. It does not prevent.

- An agent with Dave's token can still post a `pathway-confirmed` marker through a GraphQL query file (`gh api graphql -F query=@file`) or a node script.
  The text locks do not see it, and the router then saves `none`. Closing this needs a change to `checkpoint-shapes.ts` and a hook rebuild. Dave chose to keep it residual.
- The same agent can write a forged `checkpoint:pr:<n>` record into the store file from a node script that builds the path in code.
  The mod's Lock A and Lock B deny a tool write and shell text that name the store file. They do not see a path built in code.
- The same agent can merge with `gh api .../merge` and skip `land-pr.ps1`. Fork `main` has no branch protection.
- `pr_watch` still toasts READY for a forged HIGH `none` PR. `review-status.mjs` does not read the store. `land-pr.ps1` is the gate.
- The store lives on one machine. Landing from another machine, or after the store was reset, refuses until Dave picks again.
- A forgery now touches three places (label, marker comment, store record), and each one is visible.
- `land-none-check.mjs` (the entry) and `land-none-core.mjs` (the band and the pick) are control-plane gate files, security-tier files and `checkpoint.critical` files (`review-router.config.json`). The entry imports only built-ins and loads the core after the base-code check. The band thresholds did not change.

## Repos still on CodeRabbit

A repo without `.greptile/config.json` may still use CodeRabbit (`coderabbitai[bot]`). There:

- Proof of a review is a CodeRabbit review object on the head whose body has
  "Actionable comments posted: N", or its summary comment naming the head commit. A green
  `CodeRabbit` commit status alone is not a review.
- "Review rate limited" or "Review limit reached" is not a review. Do not post `@coderabbitai review`
  after that notice; it is refused. Request the paid review only under "Paid PR reviews (Dave,
  2026-10-30)". Otherwise report to Dave; with his merge yes, land with `-IgnoreReview -WaiverReason "<why>"`.
- Steps 1-8 of "When the review lands" apply, without the `@greptileai` tag.

## Loop prompt (fallback, for a repo without pr_watch)

Check the review bot on the PR via the REST API. Use `GH_CONFIG_DIR` for the repo's account.

- `gh api repos/<O>/<R>/commits/<head>/check-runs`: the reviewer's check on the head
- `gh api repos/<O>/<R>/pulls/<N>/comments`: inline findings
- GraphQL `reviewThreads` → `isResolved`, for thread state

Stop when a review of the head lands (act per "When the review lands") or after 60 minutes (report).

## Thread state — verify, do not trust the bot's text

Never mark a thread resolved from a bot's own comment text. On 2026-09-01, a bot message said a
thread "remains open" and that was wrong. Verify `isResolved` via the GraphQL `reviewThreads` query
before you report or act on thread state.

## Enforced by hook

The `pr-opened-review-loop` PostToolUse hook (matcher `Bash|PowerShell`) watches every `gh pr create`
and `gh api .../pulls -X POST` call. When the response carries a PR URL, it injects `additionalContext`
that names the PR and points back at this rule. For a CCv3 PR it says to call `pr_watch` first; for
any other repo it gives the `/loop` fallback. Starting the loop therefore does not depend on remembering
to. It fires once per PR URL per session (a small state file under `os.tmpdir()` dedupes) and fails
open on any error. (Renamed from `pr-opened-coderabbit-loop` in Phase 1 hygiene; behaviour unchanged.
It also reads the pre-rename state file, so a session open across the rename does not fire twice.)

## Label routing at ready (live, P3c)

The `review-router` workflow labels a PR when it opens, reopens, becomes ready, gets a push, or
moves to a new base. It also runs when CodeRabbit posts a rate-limit notice, to update its note. It runs `scripts/github/review-router.mjs` with `review-router.config.json`
from `main`. It spends no LLM credits. To route one PR again, run the workflow by hand with its
number (Actions, `review-router`, Run workflow).

- A draft PR gets no label and no bot review.
- The router reads the changed paths and sets one class. The highest class of any path wins.
  Order: r3, infra, steering, normal, docs.
- It adds `risk:<class>`. An r3 PR also gets `risk:high`.
- docs gets no review label. normal gets `review:coderabbit`.
- r3, infra, steering and high get `review:deep`. While `deep_enabled` is false, they get
  `review:coderabbit` and `review:deep-held` instead.
- At or above `u2_used` Greptile credits, only r3 keeps `review:deep`. Dave sets the credit count by
  hand in the config. A null count means unknown, and the router skips that step.
- A push can only raise the class. The router never removes a label and never lowers a class.
- A label that a person removed stays removed. The ledger line says `person_override`.
- The router keeps one comment on the PR and updates it. It names a held deep review, a missing
  `builder:*` label and a CodeRabbit rate limit. A missing builder label never blocks.
- That comment is the router's only memory. It holds the class and the full head SHA the router last saw.
  Only a comment by `github-actions[bot]` that starts with the marker counts. A person's copy is ignored.
- After a checkpoint, the state line also holds `pclass`. The router writes `consumed` in its own comment line,
  `<!-- review-router-consumed id=<n> -->`, right after the state line. The state line keeps the shape that an older router reads.
- The router writes `consumed` only after a ready event that a marker confirmed. It is the highest fresh `pathway-confirmed` marker id for the head.
  That id covers an unused marker above the one the ready event used, such as a marker left by a failed ready step.
  An older comment without the line still parses.
- A marker belongs to one ready event. The router skips a marker whose comment id is not above `consumed`.
  Once an id is consumed, the router ignores a marker with no numeric id. Only an owner, member or collaborator marker counts.
- `gh pr ready --undo` followed by a UI "Ready for review" on the same head is not a checkpoint. The old marker does not count again.
  The "Class raised ... Call pr_checkpoint {pr}: it asks Dave whether to return the PR to draft and pick again." note stays.
- A new pathway pick (the model calls `pr_checkpoint {pr}`, Dave taps) posts a new marker with a higher id. The next ready then counts as a checkpoint.
  `pclass` becomes the current class, and the note clears. A push, a reopen and an open keep the saved `consumed` id.
- READY trusts a label that drops Greptile only when that comment names the current head and no
  `risk:*` label is above its class. Otherwise Greptile stays required (CodeRabbit instead while
  Greptile auto review is off), and READY says why.
- Known limit: anyone who can push a branch can run a workflow as `github-actions[bot]`. That person
  can already change labels, so the comment is not a defence against them.
- Each decision is one JSON line in the job summary (tool `router`).
- To test by hand, run `node scripts/github/review-router.mjs <PR> --dry-run`. Add `--assume-ready`
  to see a draft PR as a ready one. Never run it without `--dry-run` on this machine: a live local
  run posts a comment as you, which the router ignores.

## Target (approved, not built)

Approved in the Wiring Plan on 2026-10-25 (D2, D3, D4). **None of this is live.** Each item names the
phase that builds it. Until then the live steps above apply.

- **Greptile at ready, not on every push (Phase 3, DW-80; D3).** Superseded on 2026-10-26: Dave
  turned Greptile's automatic review off (`autoReview: []`). Greptile stays installed.
  `review:deep` bills Plus, never Apex, and stays blocked until the Apex-billing root cause is known.
- **One final-head review.** After the fix rounds, one explicit review of the final head by each
  routed bot. A fix push no longer triggers an automatic re-review.
- **Target READY (not built).** Meant to close the three Phase 0 gaps above. Every item holds on the
  current head SHA, and that SHA is the merge SHA: CI green (tests, gitleaks, and Semgrep/Trivy
  at HIGH/CRIT 0 or dismissed with a reason); the cross-family xreview CA verdict is SHIP, pinned to that
  SHA (a later commit voids it); every bot the router chose has reviewed that head, with no unresolved
  P0/P1. The router's labels decide which bots: `review:coderabbit` needs a CodeRabbit review on that
  head (a comment that says "Review failed - The pull request is closed." does not count);
  `review:deep` needs that CodeRabbit review and a Greptile review object on that SHA with confidence
  ≥ 4/5 (a check run ending `success` is not enough); no review label (docs) needs no bot review. Then:
  zero unreplied or unresolved bot threads, or an explicit ack; mergeable.
  Then Dave gets a toast. Only Dave merges. `/review`, CodeRabbit CLI or plugin output and DevWork
  Gate 17 notes never grant READY.

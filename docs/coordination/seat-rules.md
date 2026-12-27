# Seat rules

This is the one tracked file of the current seat steps. One row holds one current rule. An old version is not a row.
Card: `coord-seat-rules-a`. Plan: `.claudedocs/coordination/seat-scale/plan-v2.md`.

Each row names its source by rule id or by section. The source holds the full rule. When a source changes, fix the row.

## Seat steps

| Step | Rule | Source |
| --- | --- | --- |
| GO on a head | The seat reads the changed lines and sends GO for one full head sha. A head that is the GO head plus one or more merges of fork/main keeps the GO when `v710-check.mjs` exits 0. | docs/coordination/standard.md, rule V7.10 |
| PRE-PR START | The builder sends it after the V7.3 reads (3 GB free and load under 70 percent, twice, 30 seconds apart), 0 commits behind fork/main after `git fetch fork`, and a GO on the head. The run starts with `--wait-lock`, and the START says "waiting for the lock" until the run holds a place. | docs/coordination/standard.md, rules V7.2 and V7.3 |
| CLI run 1 | Pre-pr runs CodeRabbit CLI run 1 by default, with no question. A skip of run 1 needs Dave's tap. | .claudedocs/coordination/seat-standing-rules.md, Version 21 item 1 |
| CLI run 2 | A run after a fix push needs Dave's tap. `ship-ask.mjs cli-run2` asks it, and `pre-pr.mjs` starts run 2 only with the tap. When `oneTap` is `on` on main it needs no tap, one time for each branch. A run that did not get main from GitHub needs the tap. | docs/coordination/standard.md, rule V7.11 |
| Fix push on a critical file | Plan one review and no fix push after it. A fix push needs the seat's word. | docs/coordination/standard.md, rule V7.5 |
| Land word | The seat sends it with `land-word.mjs word`, only after its own GitHub read, when the PR head equals the GO head. A builder may ask the Land question as "Land when READY" when the PR opens. | docs/coordination/standard.md, rule V7.4 |
| Land go | After Dave's Land tap the seat runs `land-word.mjs go`: a fresh precheck, a Land tap on record, no land in flight. The builder runs the land script only after the go. | docs/coordination/standard.md, rule V7.11 |
| LAND DONE | After the land the seat rechecks main and sends LAND DONE with the merge sha to the owner of the PR lane and to the builders that `land-cascade.mjs affected` marks NOW. | docs/coordination/standard.md, rule V7.4 |
| Waits | A builder that waits for CI or a long run waits on a background command, then sends READY or the failure to the seat. A turn that names a next step ends with a tool call, a background wait or a question to Dave. | docs/coordination/standard.md, rule V7.12 |
| Resume | On a resume phrase or a seat word, the first call writes the lane note again with WAITS ON and NEXT. | docs/coordination/standard.md, rule V7.13 |
| Idle holder | A holder with no lane event and no SendMessage reply for 20 minutes gets one SendMessage from the seat. | docs/coordination/standard.md, row M4.7 |

## Needs Dave's tap

The table between the markers is generated. Do not edit it by hand.
Refresh it with `node scripts/coordination/tap-table.mjs --write`. Check it with `node scripts/coordination/tap-table.mjs --check`.

A `code` row is a step that the code asks: a ship-ask word or pr_checkpoint. A `word` row is a tap that has no code step: Dave's word is the only gate.
The check fails when a code step has no row, when a row is missing, changed or unknown. It never drops a `word` row because the code has no step for it.

<!-- tap-table:start -->
| step | kind | asked by | source |
| --- | --- | --- | --- |
| ship | code | ship-ask commit-and-push | scripts/github/ship-ask.mjs STORE_STEP; scripts/github/lib/decisions.mjs STEPS |
| open-pr | code | ship-ask open-pr | scripts/github/ship-ask.mjs STORE_STEP; scripts/github/lib/decisions.mjs STEPS |
| review | code | pr_checkpoint | scripts/github/lib/decisions.mjs STEPS |
| land | code | ship-ask land | scripts/github/ship-ask.mjs STORE_STEP; scripts/github/lib/decisions.mjs STEPS |
| paid-round | code | ship-ask paid-round | scripts/github/ship-ask.mjs STORE_STEP; scripts/github/lib/decisions.mjs STEPS |
| cli-skip | code | ship-ask cli-skip or ship-ask cap-override or ship-ask cli-run2 | scripts/github/ship-ask.mjs STORE_STEP; scripts/github/lib/decisions.mjs STEPS |
| ready | code | app-ask ready | scripts/github/lib/decisions.mjs STEPS |
| t3-brief | code | t3-brief-ask | scripts/github/lib/decisions.mjs STEPS |
| new-card | word | A new card: card and band in one question to Dave | .claude/rules-ondemand/seat-role.md, section Must not |
| band | word | Set or change a band | .claude/rules-ondemand/seat-role.md, section Must not |
| wrap | word | Wrap: Dave taps "Go: wrap all", which also confirms each outcome | .claudedocs/coordination/seat-standing-rules.md, Version 22 item 6 |
| cli-run-2 | word | CLI run 2 after a fix push: Dave taps; ship-ask cli-run2 asks it (decision D1, built). No tap when main says oneTap on, one time for each branch. A run that did not get main from GitHub needs the tap | docs/coordination/standard.md, rule V7.11 |
| headless-run | word | A headless run: his tap in the session that spends | .claudedocs/coordination/seat-standing-rules.md, Version 7 line on offline work |
| spend | word | Every paid step (CodeRabbit CLI, paid review, headless run). Exceptions: CLI run 2 only in the case that row cli-run-2 names; calls through scripts/lib/api-credits.mjs under the pool cap need no per-call tap | docs/coordination/standard.md, rule O3.5 |
| greptile | word | A Greptile review on a PR: Dave taps yes per PR, the tier is Plus | .claude/rules-src/on-demand-rules.md, decision list; .claudedocs/coordination/greptile-plan.md |
<!-- tap-table:end -->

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
| Idle holder | A holder of an active lane with no lane event and no SendMessage reply for 20 minutes gets one SendMessage from the seat. A parked builder is off duty and gets none. | docs/coordination/standard.md, row M4.7 |

## Duty states

Decided by Dave on 2026-12-25 (card `team-duty-states`). The seat runs the day and the night of every builder. Dave says "dev" for a builder.

The team state is one file in the primary checkout: `.claudedocs/coordination/duty-now.md`. Only the seat writes it. Line 1 holds `DUTY: DAY`, `DUTY: NIGHT` or `DUTY: OFF`, the time and Dave's words. After it come the timer id, each quiet window with start and end, and one row for each builder. No session reads the file as a tap of Dave.

| State | It starts when | May run | Must not run | Woken by |
| --- | --- | --- | --- | --- |
| ASSIGNED | The seat sends NEXT CARD: card, first step, stop point, folder | Reading, a plan, a merge of main | A timer. A question about what to do next | The seat |
| WORKING | The first work call on a card | Edits, near tests, reviews. A full run only after GO and START | A timer. A message watch. A write in the primary checkout | Itself |
| WAITING | The slot card waits and no slot-free work is left | One background wait on the thing itself, or one message watch | Polling. A second watch. News messages | Its wait, or the seat |
| WAITING FOR DAVE | Only his tap moves the card | By day one open question, asked last. By night one line for the morning list | A question after his stop word. The same question twice | His tap. In the morning the seat |
| NIGHT SHIFT | The seat sends a package that needs no tap | Plans, reviews, tests, commits on its own branch, a full run with GO | Land, merge, spend, new card, band, push to a new place, question, board publish | Its own task, or the seat |
| OFF DUTY | The seat orders it and every lane is parked | Nothing | A timer, a watch, a background task, a question | The seat, only with real work |
| WRAPPED | Its handoff is written and its window can close | Nothing | Everything | Dave opens a new session |

- **Two cards.** Each builder holds one card that needs the full-run slot and one that does not, when there is work. With no card inside 2 hours the seat orders OFF DUTY.
- **Ready queue.** The seat reads the next two heads for GO in advance. At each END the order is: land, join, start.
- **Off duty is a park.** The Stop hook reads active lanes only, so a parked builder gets no watch ask. It is not idle and gets no nudge.
- **News.** News with no action goes in a lane note. It starts no turn.

### Orders of the seat, one SendMessage each

- **OFF DUTY.** "1. End your background tasks and watches. 2. Park each lane: `node C:/Users/dkhay/.claude/scripts/lane.mjs park <id> --for 16h --reason "OFF DUTY. MORNING: <first step>"`. 3. No timer, no question, no board publish. Answer a publish ask of the Stop hook with one line and no tool. 4. If Dave types in your window first, answer him and send me DAVE IS BACK. 5. Reply once: OFF DUTY, open background tasks: 0, context N percent."
- **NIGHT SHIFT.** "Card, result as a file path, stop point, folder. It needs no tap. No land, merge, spend, new card or question. Send one DONE message with the file path, your context percent and your open background tasks." A builder over 60 percent context gets no new package. A package uses only cards that Dave opened.

### The one seat timer

- Day, with a builder on duty: `CronCreate`, cron `3-59/7 * * * *`. Night, with a builder on duty: cron `17,47 * * * *`. Nobody on duty: no timer. Never two repeating timers.
- Prompt: "Seat tick. Read duty-now.md and do the step of its state in docs/coordination/seat-rules.md, section Duty states. Run CronList and delete each other repeating seat timer. A one-shot that duty-now.md names stays. Nobody on duty: do the step Work runs out."
- The seat note says `OPEN:` in place of `WAITS ON:`. The Stop hook then asks the seat for no message watch.

### Steps by moment

| Moment | The seat does |
| --- | --- |
| Morning: Dave's first prompt after 05:00 | Read the clock, `duty-now.md`, `mine` and `CronList`. Check each night fact again. Write `DUTY: DAY`. Show him: decisions first, then the night result, then the plan. Then one dialog |
| Start of work | Read the quiet windows first. Wake only builders with work: a ready tap, then the next full run, then slot-free work |
| Nobody has work | Order OFF DUTY for all, delete the timer, ask Dave once for the next card |
| Dave is silent, no stop word | Ask no second question. At the first tick after 22:30 with one hour of silence, do the stop word step |
| About 21:00 | Show the night list in one short message. A large seat context needs only his Yes on the Ctx handoff question |
| Dave's stop word, in any window | Write `DUTY: NIGHT` with the time and his words. Delete every repeating timer. Send one order to each builder. Make the night timer only for a package. Ask nothing. Tell him: leave the laptop open and on power |
| Night shift | Rule on messages. Give a START only when the run ends before the next quiet window. After a shared fault send one line, "fixed at HH:MM", to each session that was awake |
| Work runs out | Order OFF DUTY for the last builder. Write the morning list and the lane note. Publish the board once, 2 minutes after the last park. Write `DUTY: OFF`. Delete the timer |
| The app or the PC came back | Read `duty-now.md`. OFF: arm nothing. DAY or NIGHT: run `CronList`, make the one timer and each one-shot that the file names. The seat wakes each builder on duty by SendMessage. Dave opens only the seat window and T3 Code. File missing: make no timer, build the file again from `ListAgents` and the lanes |
| Before "you can close or restart now" | Word to all: stop every watch, timer and background task, write `OPEN: restart` in place of `WAITS ON:` in the lane note, end the turn, start nothing. Check that no session works and no `wake-watch.mjs` runs. The seat stops its own timers and watch last, then gives the word. After the word the seat starts nothing. A tick, a hook text or a side note gets one line and no tool call |

### Questions and quiet windows

- The seat asks Dave no blocking question while a builder is on duty. The owner of the card asks in its own window, and the seat sends the exact text.
- After 21:30 a session asks only when Dave answered in the last 30 minutes. After his stop word nobody asks.
- Never ask Dave to type `/compact`. His Yes on the Ctx handoff question is enough. Near its limit Claude compacts by itself.
- Each quiet window has a scope, a start and an end in `duty-now.md`. Tests that need a silent computer and no Dave run from 01:00 to 05:00. A test that needs him gets one agreed time.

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
| spend | word | Every paid step (CodeRabbit CLI, paid review, headless run). Exceptions: CLI run 2 only in the case that row cli-run-2 names; the check of a repair (row cr-fix); calls through scripts/lib/api-credits.mjs under the pool cap need no per-call tap | docs/coordination/standard.md, rule O3.5 |
| cr-fix | word | The check of a repair with cr-fix.mjs: no tap (Dave, 2026-12-27). It is free up to 10 runs an hour, then $0.25 for each file, and each billed run is logged | .claude/rules-ondemand/coderabbit-cli.md, section Run budget and timeouts |
| greptile | word | Greptile is not used (Dave, 2026-12-27): request none. A change of that is his word | .claude/rules-src/on-demand-rules.md, decision list |
<!-- tap-table:end -->

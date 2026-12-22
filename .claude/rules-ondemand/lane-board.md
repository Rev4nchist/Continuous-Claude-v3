# Lane boards (short card)

This rule stops your first lane command one time. Read it, then run the same command again.
If you see only a preview of this text, read `C:/Users/dkhay/.claude/rules-ondemand/lane-board.md` in full with the Read tool first.
Run every lane command as `node C:/Users/dkhay/.claude/scripts/lane.mjs <verb>`. Below, `L` means that command.
This card holds what a session needs to claim, note, say and finish a lane. Every rule table, with its ids and levels, is in `C:/Users/dkhay/.claude/rules-ondemand/lane-board-reference.md`. Read the section there when a rule below says "reference". The rule ids are also in `docs/coordination/standard.md`.

## Coordination words

- **Lane**: a unit of concurrent work that one session claims. The **board** lists lanes and holders; a board and its lanes sit under one `project_key`.
- **Claim / release**: take or give up a lane. **Note**: one status line on your lane.
- **Dependency**: lane A waits on lane B. It is open until B is done with proof. **Park**: you keep a lane for 2 hours to 7 days.
- **Band**: P0, P1, P2 or none, set only by an explicit choice. **Rank**: the order inside a band. **Reminder**: a lane with a due time (`L remind set`).
- **Program**: lanes with one goal and one map. **Master card**: the lane that stands for a program (`re-program`). **Coordinator seat**: the session that holds it. It changes the map, runs decision points with Dave and rechecks each done. It builds nothing under that lane.
- **Lane shim**: `~/.claude/scripts/lane.mjs`, the CLI path. **Phone page**: a board's published lane page.
- **Session name**: the `/rename` name, for example `trex`. **Session handle**: `#` plus 8 hex characters. Write a session as `trex #0d40499c`, never as bare hex.

## Command path

- Run every lane command through the shim path above. Never type a relative path to `lane.mjs`: it runs a stale copy in a worktree.
- The registry maps your folder to a board. A folder with no board gets exit 1. Register a folder only with Dave's yes, from the primary checkout.
- Headless `claude -p` has no board. Set `LANE_CONTEXT_HEADLESS=1` to opt in. `--project <key>` or `LANE_PROJECT=<key>` picks a board by hand.
- Lane ids are global. A new board's starter lane uses the `<key>-` prefix. Reserved prefixes: `re-` (review engine) and `coord-`. Claim neither unless your task says so.

## Rules of the coordination standard

Life cycle (reference: Lane life cycle):
- Add planned work first: `L add <id> --title "..." --scope "OWNS: ... NEVER: ... RELATES TO: <ids>"`. Run `add` only for a lane you hold or one with no owner.
- Claim by id: `L claim <id>`. The loser gets exit 3 and the holder's label. `claim` refuses a `blocked` lane, a `done` lane and an open dependency (exit 4). Read the scope before you claim. Claim before your first edit.
- Note one status line at each phase: `L note <id> "..."`. A note replaces the old note and renews the lease. Write `WAITS ON:` and `NEXT:` in each note. Write the note again when the wait ends. After a resume phrase or a seat word, your first call is that note.
- A lease runs 90 minutes. The hook renews it at each prompt. Before a wait over 90 minutes run `L renew`. For a wait of 2 hours or more: `L park <id> --for 6h --reason "<what it waits on>"`. End the park with `L state <id> active`. Never park `re-program`.
- Only the holder changes a lane (`state`, `release`, `done`, `note`). Another session gets `[not-holder]`, exit 4. A reclaim needs a lease that ended and a holder quiet for 5 minutes.
- Release a lane you stop: `L release <id>`. Done only after the merge: `L done <id> --merged <sha>`. A lane with no pull request: `L done <id> --no-pr --evidence <path>`, with the file under `.claudedocs/e2e-<lane-id>/`. A lane added by mistake: `L done <id> --note "DROPPED: <why>"`.
- Hand off: note the lane with the next step, then `/create_handoff`. Keep the lane. A fresh session runs `/rename <name>`, then `L adopt --from <old session id>`. If `adopt` is refused, do not claim: ask Dave.

Ownership (reference: Ownership):
- One writer per file set. Work on your own branch. On a card you hold, commit and push your own branch and make its worktree with no question. Commit only your own files, one commit run at a time. A `re-` card keeps Dave's yes for each commit and push.
- Open PR, land, new card, band and every paid step keep Dave's yes on every card. Calls through scripts/lib/api-credits.mjs under the pool cap (90% local stop, Console hard cap, auto-reload off) need no per-call tap (Dave, 2026-12-10). A push to `origin` is a hard block.
- One standing yes (Dave, 12-08, CCv3): a draft PR opens with no tap when pre-pr passed on the seat's GO head. Form and limits: `pr-review-loop.md` "Ship flow: five taps". `decision-gate` denies any tool write to the GO row store.
- Run a `*-probe.mjs` only with `CONTINUOUS_CLAUDE_DB_URL` set to a scratch database. Stage `.claude/hooks/dist/*` only for your own hook build.

Messages (reference: Messages and ids):
- Lane DM: `L say "..." --to <name>`. Broadcast: `L say "..."`. Lane note: `L note <id>`. `SendMessage` goes to a session that `ListAgents` shows. A seat or builder word goes by lane DM and by `SendMessage`.
- A lane DM never wakes an idle session. A builder that waits runs `node C:/Users/dkhay/continuous-claude/scripts/coordination/wake-watch.mjs [--total N]` with `run_in_background`, first after adopt, resume or compact. Wait on a background command, then send READY or the failure to the seat. Never end a turn in prose when you named a next step.
- A held or unanswered message is not a reply. Do other work, not the shared resource. No reply after that: ask Dave.
- Message form: plain text with names, SHAs and paths, the first sentence says what it is, at most 5 numbered items, the last sentence is "Reply once" or "No reply needed". Never put a holdout or gold PR id or a secret in a message.
- Milestone DM: at a claim, adopt, write-set change, commit or PR others build on, decision, finding, block, done or park, send one DM to each holder of a RELATES TO lane. Write `.claudedocs/coordination/milestones/<lane-id>.md` only when the seat or Dave names a log; then keep `MS: <path>` last in your note.
- `HANDOFF DONE <lane> <head> <url> CTX <N>%` is for information. The lane stays held. The seat records the outcome.

Shared pages (reference: Shared pages):
- Read the live phone page (Artifact tool, action `read`, no `path`), render with the primary checkout's `render-board.mjs --project <key>`, publish at once to that board's own url with no `capabilities`. Never pass `force: true` unless Dave asks.
- Fix a wrong status at the source with `L note`, then send the holder the correction. Publish after a lane change only when the Stop gate asks.

Heavy runs and PRs (reference: One service line):
- A pre-pr or hook build may start when `pre-pr.mjs --preflight` passes and memory is 3 GB or more free and load is under 70 percent, read twice 30 seconds apart. Start the run with `--wait-lock`. Write the START in your lane note ("waiting for the lock" until the run holds a place) and send the seat one line. A run lock answer of exit 75 after the 60 minutes is VOID: nothing ran. Send the END word within 1 minute.
- A pre-pr needs the seat's `GO <head sha>`. A head that is the GO head plus merges of `fork/main` keeps it: `node scripts/coordination/v710-check.mjs --go <GO head> --new <head> --files <a,b>`.
- Land only after Dave's Land tap and the seat's go, with `scripts/github/land-pr.ps1`. After the land the seat rechecks and sends `LAND DONE <PR> <sha>`. A "landed" claim to Dave cites the merged sha on `main`.
- A change in a critical file plans one review and no fix push after it. A guard that reads shell text fails closed on the raw text.
- During a wave, no session changes lane verb behaviour, exit codes, banner text or this card without the seat's agreement.

## How the board is chosen

The folder picks the board. A `cd` into another registered project changes the board; leases stay. An unregistered folder has no board. Detail: reference.

## Messages and ids

The read cursor is `<uuid>` on `continuous-claude`. `inbox --peek` lists unread events and moves no cursor; `inbox --id <N>` prints one event in full. Detail: reference.

## Reminders

`L remind set <id> --at <time> [--title "..."] [--pri P0|P1|P2]`, then `list`, `snooze <id> --for 2h`, `ack <id>`. A reminder only notifies. The `CCv3-Lane-Snapshot` task runs at 23:55 local time. Never upload `factory.json` to FleetOps. Detail: reference.

## Dependencies

`claim <id> --dep-override --reason "<text>"` skips the open-dependency refusal only. `done <dep> --merged <sha>` or `--no-pr --evidence <path>` meets a dependency. Detail: reference.

## Owner check and park

`state <id> <to> --if-state <from>` writes only from `<from>`. `park <id> --for 2h..7d --reason` is for the holder. Only `--override --reason` by the seat changes a held lane. Detail: reference.

## Phone page

`continuous-claude` has its page in the `agentic-os-lane-board` entry of `.claude/artifacts.json`. Any other board needs `laneArtifact` (`/publish-board <key>`). FleetOps line: reference. Next shows the run order (`L order`), then parked and ready lanes. `WAITS ON: Dave <what>` in a note puts a card in Waiting on Dave; `L state <id> blocked --reason "later: <why>"` puts it in Later. Detail: reference.

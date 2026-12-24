---
name: pages-update
description: Refresh Dave's tracking pages (Today and the Lane Progress data) from one facts file. The Lane Progress page code is in scripts/pages/progress/page-*; a page change is a PR there. Use when the user types "/pages-update", "/pages-update week", "/pages-update v1" or "/pages-update check". Not for new pages or the scheduled tick.
disable-model-invocation: true
---

# /pages-update: one command for the tracking pages

This skill replaces a hand refresh of three pages (70 minutes, 48 KB of typed facts, 11 uploads).
It runs one collector and one build, then publishes. Design: the pages-hone summary in `.claudedocs/finish-line/`.

## Modes

- default: Today, then the Lane Progress data.
- `week`: the same pages as the default. Dave retired the Finish Line page: its artifact points to CCv3 v1 Done. No mode builds or publishes it: `build-pages.mjs --pages finish` exits 1 with one line.
- `v1`: publishes Today only. It builds and scans Path to done (the CCv3 v1 Done page, entry `ccv3-v1-done` in `.claude/artifacts.json`) and does NOT publish it until Dave compares the built page with the live one and says publish: the build draws fewer sections than the live page, which is kept by hand. The Lane Progress data is not touched. The v1 data and notes are git-excluded files under `.claudedocs/` (the defaults are in `loadV1`, `build-pages.mjs`); a missing notes file means no notes.
- `check`: collect, build and scan only. It publishes nothing and records no CSV hash. It does save the notes file on this machine (step 4a): that is a local file, not a publish.

Typing the command with a mode is Dave's yes for the pages that mode names. No new artifact page is made.

## Rules

- Every time on a page comes from the clock, git, gh, the decision log or the lane export. The model types no time. A source that failed prints "not checked".
- The clock comes once, from `pages-preflight.mjs` (America/Chicago through Intl). Before 06:00 the run takes the last work day. Its clock line names the day it chose: print it before any publish.
- The decision log holds PR taps only. The label is "PR taps today". Join a land to its card by the decision-log `lane` field, never by branch name.
- The Waits on you list has two groups: lane asks (`dave_ask_at`) and open taps the seat types in `today-notes.json`. Each group shows its count. With `notes.decisions` the lane-ask group reads "Decide today (N)" with the raw "flagged M" beside it: an ask with no entry is a decide row, and only an entry marked `none` hides it. The Stuck line still counts the raw asks.
- Held lanes count live leases only. A day with no land prints "gh: nothing to read".
- The Stuck line shows only when true: GO with no lane in work, a blocked lane with no ask, an ask over the limit, an idle lane with a live lease, a lapsed lease, or a FAIL rate over 30 percent.
- Pinned artifacts: the entries with a `pin` block in `.claude/artifacts.json` (`pages-today`, `pages-lane-progress`) hold each url, expected title and checks. The entry with a `deny` (`pages-finish-line-retired`) is a retired page: never publish to it. Keep no second pin list here. A "not found" read, a title mismatch or a retired page stops the run. A not-found read can mean the claude.ai account changed.
- Read the live page before each publish (rule live-copy-before-use). `pages-preflight.mjs` stops the run when the Today as-of is newer than your base. Lane Progress data is a Dashboard store: its read has no as-of marker, so it gets a title check only.
- The publish count comes from the hook budget files through `pages-preflight.mjs`. Keep no second ledger. It exits 3 when the accepted count reaches the DAY_CAP of 150. After a 429, stop and do not retry.
- Build into a per-run folder. Scan that folder. Publish those bytes only.
- Keep the last published bytes of each page in the run folder, so one publish can put them back.
- Delete no dataset without Dave's yes.

## Steps

1. Preflight. Read each live page that will publish with the Artifact tool (action `read`) and save the output as a byte copy in the run folder. Then run `node scripts/pages/pages-preflight.mjs --base <the as-of iso of the last facts you built from; with none, the run start> --page today=<saved read> --page progress=<saved read> --store-meta progress=<run folder>/dash/meta.json`. Lane Progress is a Dashboard page, so its saved read holds the title `Dashboard`. Save its store record first with ArtifactData (action `get`, its url, collection `dash`, doc_id `meta`, `out_dir` the run folder): the script reads the title from that file. Never write or edit that file by hand. Mode `v1` passes only `--page today=<saved read>`: it does not read or publish Lane Progress or Path to done. It prints the one clock line, checks each title and (Today) the as-of, and counts the publishes. Exit 1: stop and report its STOP line. Exit 3: the budget is at the cap, stop. Print its clock line before any publish.
2. Collect: run `git fetch fork main` first (the collector names that commit in `ref_sha`, and the build and the recount read it). Then `node scripts/pages/collect-facts.mjs --day <the day on the preflight clock line> --export <run folder>/lane-dash --out <run folder>/facts.json`. It runs the lane export into that folder first and reads it from there: the live `~/.claude/state/lane-dash` folder is never written, and a failed export run stops the run (no older export is used). Print one line per source with its read time: ok, stale or not checked. Stop when the clock, git or the lane export failed.
3. Notes: read `facts.json`. Write `today-notes.json` (one headline, one GOAL sentence per session, one recommendation per open ask, the open taps as `open_taps`: a list of `{ "text": ..., "recommendation": ... }` objects, an empty list when none, and the stuck cause). Mark each flagged ask in `decisions`: `{ "<lane id>": { "action": "decide" or "none", "text": "..." } }`; a lane id with no ask row stops the save. Write the headline without a number that the facts hold (lands, asks, held lanes): the build and the save stop on one. The build rejects an `HH:MM` in a notes field. Skip when facts did not change.
4. Build: `node scripts/pages/build-pages.mjs --facts <facts.json> --notes <today-notes.json> --pages today --out <run folder>/today`. One shared scrub runs first. Then `node scripts/coordination/scan-listed.mjs` on every built file (gate 0, strict 0). One hit stops the run. A number that equals a listed id prints "held back".
   Mode `v1`: build with `--pages today,v1`. The build also reads `--v1-data`, `--v1-notes`, `--artifacts` and `--lanes` (the defaults are in `loadV1` and `~/.claude/state/lane-dash/lanes-all.json`). Pass `--lanes <run folder>/lane-dash/lanes-all.json`, the export of this run. It stops on a status override with no `evidence_ref`, and it prints a lane id that the lane export does not hold as "not found" with the export time.
   Lane Progress data: `node scripts/pages/progress/build-v2-data.mjs --out <run folder>/progress --facts <facts.json> --export <run folder>/lane-dash`. It takes the one clock from the `asof` of the same `facts.json` that Today uses, and the commit from its `ref_sha`. It exits 2, and writes nothing, on an export of another run or on the live `lane-dash` folder. Its cells use all three matchers. A first-screen number that went blank prints `FIRST SCREEN HELD BACK`: report it.
4a. Save the notes, in every mode, after the scan passed (skip it when step 3 was skipped): `node scripts/pages/save-notes.mjs --notes <today-notes.json> --facts <facts.json>`. It writes the file the Agentic OS home reads (`~/.claude/state/pages/today-notes.json`), stamped with the day of the facts, after the build's own checks (no typed time, listed ids masked, `open_taps` objects). One line on exit 1: stop and report it; the old file stays. Never write that file by hand.
4b. Recount, before any publish: `node scripts/pages/reconcile.mjs --facts <facts.json> --progress <run folder>/progress`. It counts commits and lands from git and lanes from the lane events (read only) itself, and compares Today with Lane Progress. Mode `v1` builds no Lane Progress data: run `node scripts/pages/reconcile.mjs --facts <facts.json> --today-only`. Exit 1 or 2: publish nothing, Today included, and report its lines. Its `R6` lines give the age of each typed source.
5. Check: parse and compile each page. Take a 390 px shot only when a template hash changed. Read the first screen.
6. Publish only after step 4b exits 0, in this order: Today, then Lane Progress data (not in mode `v1`). When `scripts/pages/progress/store-copy.json` holds `pending`, read the store document `files/index.html` first: upload no Lane Progress data unless the sha256 of its text is `pending.sha256`, because the new data needs the new page. Do not publish Path to done in any mode until Dave compares the built page with the live one and says publish. In mode `v1`, report it as built and not published. List the changes with `node scripts/pages/csv-changes.mjs --dir <run folder>/progress/data`. Upload only the CHANGED CSVs, then one batch dataset update. That batch also sets `updated` of each UNCHANGED dataset to the `updated` of its built `datasets-<id>.json` (the export time), with no upload. After the uploads are accepted run the same command with `--record <ids>`. Check mode never records.
7. Report in at most 8 lines: per page CHANGED or UNCHANGED, the as-of time from the clock, the time of the Lane Progress data (`export_shown`), the publishes used, the notes file saved (its day) or not, source problems, what waits on Dave. When the build prints `v1 on Today: not checked (...)`, give that line.

## Proof

A headless run has no Artifact tool, so `claude -p` proves only that the skill loads. The end-to-end proof is one interactive `/pages-update check`, then one real `/pages-update`. Save the facts, the scan output and the publish count in `.claude/cache/e2e/`.

---
name: pages-update
description: Refresh Dave's tracking pages (Today and the Lane Progress data) from one facts file. Use when the user types "/pages-update", "/pages-update week" or "/pages-update check". Not for new pages, for the scheduled tick, or for Lane Progress page-code cuts.
disable-model-invocation: true
---

# /pages-update: one command for the tracking pages

This skill replaces a hand refresh of three pages (70 minutes, 48 KB of typed facts, 11 uploads).
It runs one collector and one build, then publishes. Design: the pages-hone summary in `.claudedocs/finish-line/`.

## Modes

- default: Today, then the Lane Progress data.
- `week`: the default pages, plus the Finish Line page. The page is built from `facts.json` and the hand-kept `.claudedocs/finish-line/criteria.json` and `template.html` of the primary checkout (areas, checks, route, decisions). Both stay out of the repo: it is public and the criteria are research notes. A missing file stops the run with one line. The facts set the as-of line, each goal's board status and end lanes, and each needed card's band, new tag and done flag. The model never edits the page by hand: a change to the checks goes into that `criteria.json`.
- `check`: collect, build and scan only. It publishes nothing and records no CSV hash. It does save the notes file on this machine (step 4a): that is a local file, not a publish.

Typing the command with a mode is Dave's yes for the pages that mode names. No new artifact page is made.

## Rules

- Every time on a page comes from the clock, git, gh, the decision log or the lane export. The model types no time. A source that failed prints "not checked".
- Take the clock once with `Get-Date` (America/Chicago through Intl). Before 06:00 the run takes the last work day. Print the day it chose before any publish.
- The decision log holds PR taps only. The label is "PR taps today". Join a land to its card by the decision-log `lane` field, never by branch name.
- The Waits on you list has three groups: lane asks (`dave_ask_at`), open taps the seat types in `today-notes.json`, and Finish Line asks. Each group shows its count.
- The Stuck line shows only when true: GO with no lane in work, a blocked lane with no ask, an ask over the limit, an idle lane with a live lease, a lapsed lease, or a FAIL rate over 30 percent.
- Pinned artifacts (expected live title): Today `Kce9uoo2xouCuPoTFtM5hW` ("Builder Day Plan" until the first Today publish, then "Today"); Lane Progress data `KfZaHmiWeLjGdX9x1Niggi` ("CCv3 Lane Progress"); Finish Line `EdBj6CPaGXx4PrvhBP2Nkj` ("CCv3 Finish Line"). A "not found" read or a title mismatch stops the run. A not-found read can mean the claude.ai account changed.
- Read the live page before each publish (rule live-copy-before-use). A live as-of time newer than your base stops the run.
- Read the publish count from the hook budget files. Keep no second ledger. Stop when the accepted count reaches the DAY_CAP of 150. After a 429, stop and do not retry.
- Build into a per-run folder. Scan that folder. Publish those bytes only.
- Keep the last published bytes of each page in the run folder, so one publish can put them back.
- Delete no dataset without Dave's yes.

## Steps

1. Preflight: take the clock, count the publishes, read each live page that will publish, note its as-of time.
2. Collect: `node scripts/pages/collect-facts.mjs --out <run folder>/facts.json`. Print one line per source: ok, stale or not checked. Stop when the clock, git or the lane export failed.
3. Notes: read `facts.json`. Write `today-notes.json` (one headline, one GOAL sentence per session, one recommendation per open ask, the open taps as `open_taps`: a list of `{ "text": ..., "recommendation": ... }` objects, an empty list when none, and the stuck cause). The build rejects an `HH:MM` in a notes field. Skip when facts did not change.
4. Build: `node scripts/pages/build-pages.mjs --facts <facts.json> --notes <today-notes.json> --pages today --out <run folder>/today`. One shared scrub runs first. Then `node scripts/coordination/scan-listed.mjs` on every built file (gate 0, strict 0). One hit stops the run. A number that equals a listed id prints "held back".
   Finish Line (`week` only): `node scripts/pages/build-pages.mjs --facts <facts.json> --pages finish --out <run folder>/finish`. The goals named in "finish line goals not checked" keep their hand-kept status: report them.
   Lane Progress data: `node scripts/pages/progress/build-v2-data.mjs --out <run folder>/progress`. Its cells use all three matchers. A first-screen number that went blank prints `FIRST SCREEN HELD BACK`: report it.
4a. Save the notes, in every mode, after the scan passed (skip it when step 3 was skipped): `node scripts/pages/save-notes.mjs --notes <today-notes.json> --facts <facts.json>`. It writes the file the Agentic OS home reads (`~/.claude/state/pages/today-notes.json`), stamped with the day of the facts, after the build's own checks (no typed time, listed ids masked, `open_taps` objects). One line on exit 1: stop and report it; the old file stays. Never write that file by hand.
5. Check: parse and compile each page. Take a 390 px shot only when a template hash changed. Read the first screen.
6. Publish, in this order: Today, Finish Line (`week` only: `finish-line.html` to the pinned Finish Line id, no `capabilities`), Lane Progress data. List the changes with `node scripts/pages/csv-changes.mjs --dir <run folder>/progress/data`. Upload only the CHANGED CSVs, then one batch dataset update. After the uploads are accepted run the same command with `--record <ids>`. Check mode never records.
7. Report in at most 8 lines: per page CHANGED or UNCHANGED, the as-of time from the clock, the publishes used, the notes file saved (its day) or not, source problems, what waits on Dave.

## Proof

A headless run has no Artifact tool, so `claude -p` proves only that the skill loads. The end-to-end proof is one interactive `/pages-update check`, then one real `/pages-update`. Save the facts, the scan output and the publish count in `.claude/cache/e2e/`.

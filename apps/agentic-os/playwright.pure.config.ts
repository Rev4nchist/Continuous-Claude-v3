import { defineConfig } from '@playwright/test';

/**
 * Pure-Node Playwright config for specs that call plain functions: no dev server, no database, no browser.
 *
 * playwright.config.ts starts `next dev` and throws when AGENTIC_OS_DATABASE_URL is missing, so CI and the
 * pre-PR run cannot use it for specs that need neither. This config runs only the safe-message specs:
 *   npx playwright test --config apps/agentic-os/playwright.pure.config.ts
 *
 * A spec that needs a page or the database does not belong here: its name must not start with
 * `safe-message`. @playwright/test comes from the repo root package.json: run `npm ci` at the root first.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: [
    'safe-message*.spec.ts',
    'lane-coord-drift.spec.ts',
    // card fleet-floor-card-step-ask: the step text and the ask text of each card
    'card-step-ask.spec.ts',
    // card app-home-page, step 2: small tests of the builder (the lines, the tap log, the notes of a lane, the masked ids)
    'home-parts.spec.ts',
    // card app-home-page, step 3: the corrections of the list behind the page
    'home-fixes.spec.ts',
    'home-server.spec.ts',
    'keel-model.spec.ts',
    'keel-history.spec.ts',
    'pr-feed-parse.spec.ts',
    // card fleet-floor-v2-feed: the seat words, the heavy-run bay and the feed version
    'seat-feed-parse.spec.ts',
    'seat-feed-read.spec.ts',
    'tiles-truth-fold.spec.ts',
    // card agentic-os-readers: the pure reader specs (the DB twins stalls-db and clock-db run in the main config)
    'note-flags.spec.ts',
    'stalls.spec.ts',
    'open-question.spec.ts',
    'decisions-parse.spec.ts',
    'clock.spec.ts',
    'tasks-parse.spec.ts',
    'readers-sources.spec.ts',
    // card agentic-os-listed-id-mask: the copy of the listed-id mask, its drift check and the snapshot boundary
    'listed-id-mask.spec.ts',
    'listed-id-drift.spec.ts',
    'snapshot-mask.spec.ts',
    // card board-mcp-p1-read-core: maskDeep and countDeep of board-mask.mjs, with the leak corpus
    'board-mask-deep.spec.ts',
    // card agentic-os-readers-edge-limits: the five known limits of the readers
    'readers-edge-limits.spec.ts',
    // card fleet-stale-parsed-asks: a parsed closing-line ask does not count while the session works
    'fleet-parsed-asks.spec.ts',
    // card agentic-os-redesign, phase A: no e2e run can reach the live database (the guard, and the refusal of the real config)
    'db-guard.spec.ts',
    'db-guard-config.spec.ts',
    'db-guard-next-env.spec.ts',
    'harness-remote-server.spec.ts',
    // card agentic-os-redesign, phase D card 1: the weekly limit reset time of the session state file
    'hud-parse.spec.ts',
    // phase D card 2a: the compact count and the breakpoint time of the Seat page
    'compacts.spec.ts',
    'handoff-parse.spec.ts',
    'seat-inbox.spec.ts',
    // card agentic-os-redesign, PR 2: the weekly limit of the seat
    'seat-limits.spec.ts',
    // card agentic-os-redesign, PR 2: the words of the Seat page
    'seat-words.spec.ts',
    // card aos-tracker, step aos-tracker-a: the project rule, the plain line and the state words of a Work card
    'work-cards.spec.ts',
    'work-view.spec.ts',
    'work-detail.spec.ts',
    'plain-lines-parse.spec.ts',
    // card agentic-os-redesign, carried CLI findings: a cancelled run drops its scratch database; a refusing run keeps the saved log
    'harness-cancel.spec.ts',
    // card agentic-os-shell: the Waiting for you list of the home page
    'waiting-list.spec.ts',
    // card aos-home-poll-cache: the facts cache of the home (the collector run and the clock are injected)
    'facts-cache.spec.ts',
    // card agentic-os-day-readers: the lands, sessions and Stuck readers, compared with the real Today page
    'day-readers.spec.ts',
    // card agentic-os-progress-view: one row per project of the lane export, with its lanes
    'progress-view.spec.ts',
    // card agentic-os-app-health: the health strip (reader refresh times, stale mark, auto-start word)
    'health-strip.spec.ts',
    // card agentic-os-run-desktop: the start plan (build when stale, never a second server) and the logon task name
    'desktop-start.spec.ts',
    // card agentic-os-progress-fold, first row: the AccountingBar fold does not claim an exact sum after a failed check
    'accounting-fold.spec.ts',
    // card agentic-os-ranked-list (card 2 of nine): the ranked list model (band, then age, heat steps) and the sticky-bar scroll test
    'ranked-waiting.spec.ts',
    'sticky-scroll.spec.ts',
    // card fleet-floor-lane-notes: the WAITS ON and NEXT texts of held lanes (parse, cut, scrub)
    'lane-notes-parse.spec.ts',
    // card app-home-one-db-pool: one database pool per process, and a failed session read never reads as a fact
    'db-pool.spec.ts',
    'session-reads.spec.ts',
    // card board-mcp-p2-app-read-only: the /board page loads the board modules at run time
    'board-view.spec.ts',
    // card app-home-page: the item list of Home, and its sentence (the DB twin home-lane-asks-db runs in the main config)
    'home-items.spec.ts',
    'home-sentence.spec.ts',
    // card app-home-page, step 3: small tests of the page rules (the shared line, the fold of a section, the facts of an item)
    'home-page-parts.spec.ts',
    // card app-home-page, step 3: the rows, the words, the ages and the addresses of the page (its browser half home-page-view runs in the main config)
    'home-page.spec.ts',
  ],
  timeout: 30_000,
  retries: 0,
  workers: 1,
  fullyParallel: false,
  // A stray test.only would turn this gate into "1 passed". Always forbid it.
  forbidOnly: true,
  reporter: [['list']],
});

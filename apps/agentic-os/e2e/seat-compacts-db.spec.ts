import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type APIRequestContext } from '@playwright/test';

import { outsideLaneNotes } from './lane-notes-allowed';
import { clearStateDir, IDENTITY_DIR, writeState } from './state-fixture';

/**
 * Database-backed checks of the seat compacts (card agentic-os-redesign, Phase D card 2b): compacts in 24 h, the last compact and the
 * time of the breakpoint file, read through GET /api/mission-control as `seat`.
 *
 * Runs ONLY through the scratch harness (e2e/harness/run-scratch.mjs, `npm run e2e`): it makes a scratch database, seeds compact events of the
 * seat session (the owner of the re-program lane) and of another session, writes a breakpoint folder, and drops the database after. It must
 * never read the live board: a plain run (no E2E_RD_* variable) skips the whole file; a harness run with a missing variable, or a database
 * that is not a lanes_pr1_ scratch database, fails in beforeAll, before any request. Each test names the source change that breaks it.
 */

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this spec through the scratch harness (run-scratch.mjs)`);
  return value;
};

const SCRATCH_VARS = ['AGENTIC_OS_DATABASE_URL', 'AGENTIC_OS_BREAKPOINT_DIR', 'E2E_RD_OWNER_SID', 'E2E_RD_COMPACT_COUNT', 'E2E_RD_COMPACT_LAST_MS', 'E2E_RD_BREAKPOINT_AT_MS', 'AGENTIC_OS_HANDOFFS_DIR', 'E2E_RD_HANDOFF_AT_MS', 'E2E_RD_HANDOFF_OUTCOME', 'E2E_RD_HANDOFF_CANARY', 'E2E_RD_INBOX_COUNT', 'E2E_RD_INBOX_UNREAD', 'E2E_RD_INBOX_STARTS_WITH', 'E2E_RD_INBOX_SENDER_SID', 'E2E_RD_INBOX_CANARY'];

// The skip keys on the harness marker, never on the database url: a live url with no E2E_RD_* variable must send no request.
test.skip(!Object.keys(process.env).some((k) => k.startsWith('E2E_RD_')), 'runs only through the scratch harness run-scratch.mjs (no E2E_RD_* variable is set)');

test.beforeAll(() => {
  for (const name of SCRATCH_VARS) need(name);
  const database = new URL(need('AGENTIC_OS_DATABASE_URL')).pathname.replace(/^\//, '');
  if (!database.startsWith('lanes_pr1_')) throw new Error(`AGENTIC_OS_DATABASE_URL names "${database}", not a lanes_pr1_ scratch database: no request is sent`);
});

type SeatView =
  | {
      ok: true;
      compactsIn24h: number;
      lastCompactAtMs: number | null;
      breakpointAtMs: number | null;
      handoffAtMs: number | null;
      handoffOutcome: string | null;
      inbox: { unread: number | null; rows: { id: number; sentence: string; unread: boolean | null }[]; more: boolean } | null;
      weeklyPct: number | null;
      weeklyResetsAtMs: number | null;
    }
  | { ok: false; reason: string };

async function snapshot(request: APIRequestContext): Promise<{ seat: SeatView | undefined; text: string }> {
  const response = await request.get('/api/mission-control');
  expect(response.status(), 'GET /api/mission-control').toBe(200);
  const text = await response.text();
  return { seat: (JSON.parse(text) as { seat?: SeatView }).seat, text };
}

const COMPACT_CANARY = 'RD_COMPACT_CANARY_91d2';

test.describe('seat compacts from the lane event table (SC)', () => {
  test('SC1 the seat has 2 compacts in 24 h: two lane events of one compact count once, 30 hours ago and another session do not', async ({ request }) => {
    // Breaks when the count is one per event (3), the window is gone (3), or the session filter is gone (3 with another session's event).
    const { seat } = await snapshot(request);
    expect(seat, 'the snapshot has a seat view').toBeDefined();
    expect(seat?.ok).toBe(true);
    if (seat?.ok) expect(seat.compactsIn24h).toBe(Number(need('E2E_RD_COMPACT_COUNT')));
  });

  test('SC2 the last compact is the first event of the newest seat compact, not another session newer event', async ({ request }) => {
    // Breaks when the last compact is the end of the cluster (3 seconds later), or another session's event (newer) is let in.
    const { seat } = await snapshot(request);
    expect(seat?.ok).toBe(true);
    if (seat?.ok) expect(Math.abs((seat.lastCompactAtMs ?? 0) - Number(need('E2E_RD_COMPACT_LAST_MS')))).toBeLessThanOrEqual(2);
  });

  test('SC3 the breakpoint time is read from the seat file in the breakpoint folder, not from the file of another session', async ({ request }) => {
    // Breaks when the reader takes the newest file of the folder, ignores the session id, or reads the wrong line.
    const { seat } = await snapshot(request);
    expect(seat?.ok).toBe(true);
    if (seat?.ok) expect(seat.breakpointAtMs).toBe(Number(need('E2E_RD_BREAKPOINT_AT_MS')));
  });

  test('SC4 no compact body reaches the snapshot, and the seat session id only the lane notes', async ({ request }) => {
    // Breaks when the query selects body or detail, or the seat view carries the session id.
    const { text } = await snapshot(request);
    expect(text).not.toContain(COMPACT_CANARY);
    expect(outsideLaneNotes(text)).not.toContain(need('E2E_RD_OWNER_SID'));
  });
});

test.describe('seat handoff check from the handoff folder (card 3, rows SH)', () => {
  test('SH1 the handoff is the newest file of the seat: its outcome and its file name time, not an older file', async ({ request }) => {
    // Breaks when the oldest file wins, the outcome is read from the wrong file, or the time is not taken from the file name.
    const { seat } = await snapshot(request);
    expect(seat?.ok).toBe(true);
    if (seat?.ok) {
      expect(seat.handoffOutcome).toBe(need('E2E_RD_HANDOFF_OUTCOME'));
      expect(seat.handoffAtMs).toBe(Number(need('E2E_RD_HANDOFF_AT_MS')));
    }
  });

  test('SH2 a newer file of another session, and a newer file with the seat sid8 but another session id, are not the seat handoff', async ({ request }) => {
    // Breaks when the session check is gone (SUCCEEDED of another session wins) or only the sid8 in the file name is compared.
    const { seat } = await snapshot(request);
    expect(seat?.ok).toBe(true);
    if (seat?.ok) {
      expect(seat.handoffOutcome, 'a handoff outcome is read (not missing, not null)').toBeTruthy();
      expect(seat.handoffOutcome).not.toBe('SUCCEEDED');
    }
  });

  test('SH3 no handoff body reaches the snapshot', async ({ request }) => {
    // Breaks when the reader returns more than the outcome and the time.
    const { seat, text } = await snapshot(request);
    expect(seat?.ok && seat.handoffOutcome, 'the handoff is read, so the body check means something').toBeTruthy();
    expect(text).not.toContain(need('E2E_RD_HANDOFF_CANARY'));
  });
});

test.describe('seat inbox feed from the lane event table (card 4, rows SI)', () => {
  test('SI1 the feed has the 3 events directed to the seat, newest first: not the other session, not the broadcast, not the seat compacts to itself', async ({ request }) => {
    // Breaks when the recipient filter is gone (5 or more rows), the self-sent filter is gone (compacts show), the order is oldest first,
    // or the sender name is not looked up. The name file goes in the server's temp identity folder (playwright.config.ts), for this row only.
    const sender = need('E2E_RD_INBOX_SENDER_SID');
    const nameFile = join(IDENTITY_DIR, `${sender}.json`);
    writeFileSync(nameFile, JSON.stringify({ uuid: sender, short: sender.slice(0, 8), name: 'Coord hooks' }));
    let seat: SeatView | undefined;
    try {
      ({ seat } = await snapshot(request));
    } finally {
      rmSync(nameFile, { force: true });
    }
    expect(seat?.ok).toBe(true);
    if (seat?.ok) {
      expect(seat.inbox, 'the inbox is read').not.toBeNull();
      expect(seat.inbox?.rows).toHaveLength(Number(need('E2E_RD_INBOX_COUNT')));
      expect(seat.inbox?.rows[0]?.sentence).toContain(need('E2E_RD_INBOX_STARTS_WITH'));
      expect(seat.inbox?.rows[0]?.sentence).toMatch(/, [0-9]+ min ago$/);
      expect(seat.inbox?.rows[1]?.sentence).toMatch(/^#[0-9a-f]{8} sent the seat a handoff, /); // the unnamed sender shows as its handle only
      expect(seat.inbox?.more).toBe(false);
    }
  });

  test('SI2 unread is the events above the cursor of the seat: 1 of 3', async ({ request }) => {
    // Breaks when unread is decided by time, the cursor row of another session is read, or a missing cursor reads as all unread.
    const { seat } = await snapshot(request);
    expect(seat?.ok).toBe(true);
    if (seat?.ok) {
      expect(seat.inbox?.unread).toBe(Number(need('E2E_RD_INBOX_UNREAD')));
      expect(seat.inbox?.rows.map((r) => r.unread)).toEqual([true, false, false]);
    }
  });

  test('SI3 no message body, no detail text and no sender session id reach the snapshot', async ({ request }) => {
    // Breaks when the query selects body or detail (the canary is in both), or a row carries the full sender id.
    const { seat, text } = await snapshot(request);
    expect(seat?.ok && seat.inbox, 'the inbox is read, so the body check means something').toBeTruthy();
    expect(text).not.toContain(need('E2E_RD_INBOX_CANARY'));
    expect(text).not.toContain(need('E2E_RD_INBOX_SENDER_SID'));
  });
});

test.describe('seat weekly limit from the state file of the seat (PR 2, rows SW)', () => {
  const RESET_ISO = '2026-12-05T05:00:00.000Z';
  const hud = (pct: number) => ({ costUsd: 1.5, limits: [{ kind: 'seven_day', percentUsed: pct, resetsAt: RESET_ISO }] });

  test('SW1 the weekly percent and the reset time are those of the state file of the seat, not of another session', async ({ request }) => {
    // Breaks when the reader takes the newest file, ignores the session id, or leaves the reset time out of the seat view.
    clearStateDir();
    try {
      writeState(need('E2E_RD_OWNER_SID'), { hud: hud(37) });
      writeState('cccccccc-1111-4222-8333-444444444444', { hud: hud(91) });
      const { seat } = await snapshot(request);
      expect(seat?.ok).toBe(true);
      if (seat?.ok) {
        expect(seat.weeklyPct).toBe(37);
        expect(seat.weeklyResetsAtMs).toBe(Date.parse(RESET_ISO));
      }
    } finally {
      clearStateDir();
    }
  });

  test('SW2 no state file of the seat gives null and null, never 0', async ({ request }) => {
    // Breaks when a missing file reads as 0 percent.
    clearStateDir();
    writeState('cccccccc-1111-4222-8333-444444444444', { hud: hud(91) });
    try {
      const { seat } = await snapshot(request);
      expect(seat?.ok).toBe(true);
      if (seat?.ok) {
        expect(seat.weeklyPct).toBeNull();
        expect(seat.weeklyResetsAtMs).toBeNull();
      }
    } finally {
      clearStateDir();
    }
  });
});

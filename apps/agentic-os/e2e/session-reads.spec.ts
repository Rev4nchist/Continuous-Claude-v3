import { expect, test } from '@playwright/test';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { AccountingBar } from '../src/components/fleet/AccountingBar';
import { ActiveSessionsStrip } from '../src/components/fleet/ActiveSessionsStrip';
import { PrPanel } from '../src/components/fleet/PrPanel';
import { ReadyForDave } from '../src/components/fleet/ReadyForDave';
import { SessionCards } from '../src/components/fleet/SessionCards';
import { SessionsTable } from '../src/components/fleet/SessionsTable';
import { SpendView } from '../src/components/fleet/SpendView';
import { StatTiles } from '../src/components/fleet/StatTiles';
import { UnmatchedPanel } from '../src/components/fleet/UnmatchedPanel';
import { coreReads } from '../src/server/queries/core-reads';
import { rowReason, snapshotReason, unavailableOf } from '../src/server/queries/detail-reason';
import { joinSnapshots } from '../src/server/queries/fleet-join';
import type { ReadyItem, SessionCard, SpendView as SpendData, StatTiles as StatTilesData } from '../src/server/queries/mission-control';
import type { FleetOverview } from '../src/server/queries/projects';
import type { StateSnapshot } from '../src/server/sources/state-files';

/**
 * Card app-home-one-db-pool. A session read that failed must not look like a fact: the live home said "No lane held" for sessions
 * that hold a lane, and once "No live sessions". Rendered in Node: no server, no database, no browser.
 *
 * Ways it can fail (one test each):
 *   U1 the roster was not read and the panel says "No live sessions"
 *   U2 the held lanes were not read and a card says "No lane held"
 *   U3 the sessions were not read and the Ready strip says nothing waits
 *   U4 a tile built on a failed read shows 0, big number or the line under it
 *   U5 the fix hides the normal words when every read answered
 *   U6 the roster was not read and the Sessions table says "0 live" or "No live sessions"
 *   U7 the roster was not read and the strip under the cards says "none" closed and "none" unmatched
 *   U8 the held lanes were not read and the table's lane cell shows a dash, which means no lane
 *   U9 the held lanes were not read and a card shows the parsed goal, which a lane title outranks
 *   U10 the quiet-session lookup failed and the page says that nothing waits
 *   U11 the join does not say that its lookup failed
 *   U12 the state folder was not read and "no ask" and "no brief" show as facts
 *   U13 the quota tile says "quota not reported" when the files were never picked
 *   U14 the PR panel says that no PR is watched
 *   U15 the Spend tab says that there is no live session
 *   U16 Rule breaks stays red over a dash
 *   U17 a failed read does not turn its flag off on the server
 *   U18 the project overview was not read and the unmatched panel says "None"
 *   U19 the project overview was not read and the accounting bar shows zeros and blames a query
 *   U20 a failed read behind the session detail shows as "unknown id" or "no state file"
 *   U21 only the session join failed, and the quota tile and the Spend split say "not checked" over values that were read
 */

/** Playwright's JSX gives `{ __pw_type, type, props, key }` objects. This calls the function components and keeps the host tags. */
function toReact(node: unknown): ReactNode {
  if (Array.isArray(node)) return node.map(toReact);
  if (typeof node !== 'object' || node === null || !('__pw_type' in node)) return node as ReactNode;
  const { type, props, key } = node as unknown as { type: unknown; props: { children?: unknown } & Record<string, unknown>; key: string | null };
  if (typeof type === 'function') return createElement(Fragment, key === null ? null : { key }, toReact((type as (p: unknown) => unknown)(props)));
  const { children, ...rest } = props;
  const kids = ([] as unknown[]).concat(children ?? []).map(toReact);
  if (typeof type !== 'string') return createElement(Fragment, null, ...kids);
  return createElement(type, key === null ? rest : { ...rest, key }, ...kids);
}

const html = (node: unknown) => renderToStaticMarkup(toReact(node) as never).replaceAll('<!-- -->', '');
const words = (node: unknown) => html(node).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const ALL_READ = { sessions: true, roster: true, heldLanes: true, activeLanes: true, quietAsks: true, stateFiles: true, fleetOverview: true };
const noop = () => {};

const card = {
  id: 's1', sessionName: null, shortId: 'abcd1234', name: 'repo/branch/abcd', title: null, goal: null, goalSource: null,
  chip: null, liveColour: 'green', liveSecondsAgo: 5, heartbeatSecondsAgo: 5, stateAgeSeconds: null, hasBrief: false,
  planTotal: 0, planDone: 0, askOpen: 0, askStale: 0, unproven: 0, ctxPct: null, lanes: [], laneId: null, answered: { decision: null, cleared: 0 },
} as unknown as SessionCard;

const tiles = {
  liveSessions: 0, working: 0, waiting: 0, needsDave: 0, blocked: 0, quiet: 0, activeLanes: 0,
  openPrs: 1, openPrsCapped: false, openPrsStale: false,
  quota: { sevenDayPct: null }, spend: { amber: false, engine: { usd: null, noData: 0, resumed: 0 }, est: { usd: 0, unpriced: 0, floor: false } },
  breaks: { distinct: 0, runs: 0, haiku: 0, sonnetLow: 0, drift: 0, driftChecked: 0 },
} as unknown as StatTilesData;

const panel = (cards: SessionCard[], reads: typeof ALL_READ) =>
  words(SessionCards({ cards, filter: null, onClear: noop, selectedId: null, onSelect: noop, reads }));

const table = (reads: typeof ALL_READ) =>
  words(SessionsTable({ cards: [], selectedId: null, filter: null, onClear: noop, onSelect: noop, reads }));

/** A failed roster read reaches the strip as an empty roster with a window of 0 minutes. */
const strip = (reads: typeof ALL_READ, windowMinutes: number) =>
  words(ActiveSessionsStrip({ active: { windowMinutes, sessions: [], recentlyEnded: [], truncated: false }, reads }));

/** Tile label to the big number. */
const values = (reads: typeof ALL_READ) =>
  Object.fromEntries(
    [...html(StatTiles({ tiles, databaseOk: true, reads })).matchAll(/<div class="truncate[^"]*">([^<]+)<\/div>.*?data-testid="stat-tile-value"[^>]*>([^<]*)<\/div>/g)].map(
      (m) => [m[1], m[2]],
    ),
  );

/** One cell of the one-row Sessions table. */
const cell = (reads: typeof ALL_READ, testId: 'session-row-lane' | 'session-row-ask') =>
  html(SessionsTable({ cards: [card], selectedId: null, filter: null, onClear: noop, onSelect: noop, reads })).match(
    new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`),
  )?.[1];

const ask = {
  sessionId: 's1', sessionName: null, shortId: 'abcd1234', name: 'repo/branch/abcd', kind: 'question', text: 'Land it?', ageSeconds: 60,
  live: true, openAsks: 1,
} as unknown as ReadyItem;

/** One ended session today and no live one: the split then reads "live sessions none". */
const spend = {
  asOf: '2026-12-24T19:00:00.000Z', day: '2026-12-24', residualUsd: 2,
  engine: { usd: 2, live: false, resumed: 0, noData: 0, sessions: 1 },
  split: { ended: { usd: 2, live: false, resumed: 0, noData: 0, sessions: 1 }, live: { usd: null, live: true, resumed: 0, noData: 0, sessions: 0 } },
  est: { usd: 0, unpriced: 0, floor: false }, quota: { sevenDayPct: null, asOfMs: null, amber: false },
  byModel: [], byEffort: [], byType: [], bySession: [], quality: { noData: 0, unpricedRuns: 0, atCap: 0, resumed: 0 }, rollup: { status: 'absent' },
} as unknown as SpendData;

const tileWords = (reads: typeof ALL_READ) => words(StatTiles({ tiles, databaseOk: true, reads }));

test('U1 a roster that was not read says not checked, never No live sessions', () => {
  const text = panel([], { ...ALL_READ, sessions: false });
  expect(text).not.toContain('No live sessions');
  expect(text).toContain('not checked');
});

test('U2 held lanes that were not read say not checked, never No lane held', () => {
  const text = panel([card], { ...ALL_READ, heldLanes: false });
  expect(text).not.toContain('No lane held');
  expect(text).toContain('Lanes not checked');
  // The goal of a card with no brief comes from its lane, so it was not read either.
  expect(text).not.toContain('No goal yet');
});

test('U3 sessions that were not read: the Ready strip never says nothing waits', () => {
  const text = words(ReadyForDave({ items: [], onSelect: noop, reads: { ...ALL_READ, sessions: false } }));
  expect(text).not.toContain('Nothing waiting on Dave');
  expect(text).not.toContain('0 waiting');
  expect(text).toContain('not checked');
});

test('U4 a tile built on a failed read shows a dash, never 0', () => {
  const none = { ...ALL_READ, sessions: false, heldLanes: false, activeLanes: false };
  const shown = values(none);
  expect([shown.Live, shown['Needs Dave'], shown['Active lanes']]).toEqual(['-', '-', '-']);
  // Rule breaks folds the state files of the LIVE sessions: with no roster it folds nothing.
  expect(shown['Rule breaks']).toBe('-');
  const lines = words(StatTiles({ tiles, databaseOk: true, reads: none }));
  expect(lines).not.toContain('no runs');
  expect(lines).not.toContain('working 0');
  expect(lines).not.toContain('blocked 0');
});

test('U5 with every read answered the normal words and numbers stay', () => {
  expect(panel([], ALL_READ)).toContain('No live sessions');
  expect(panel([card], ALL_READ)).toContain('No lane held');
  expect(words(ReadyForDave({ items: [], onSelect: noop, reads: ALL_READ }))).toContain('Nothing waiting on Dave.');
  const shown = values(ALL_READ);
  expect([shown.Live, shown['Needs Dave'], shown['Active lanes']]).toEqual(['0', '0', '0']);
  expect(table(ALL_READ)).toContain('0 live');
  expect(table(ALL_READ)).toContain('No live sessions');
  expect(strip(ALL_READ, 15)).toContain('Closed in the last 15m');
  expect(strip(ALL_READ, 15)).toContain('none');
});

test('U6 the Sessions table with a roster that was not read says not checked, never 0 live', () => {
  const text = table({ ...ALL_READ, sessions: false });
  expect(text).not.toContain('0 live');
  expect(text).not.toContain('No live sessions');
  expect(text).toContain('not checked');
});

test('U7 the strip with a roster that was not read says not checked, never none', () => {
  const text = strip({ ...ALL_READ, sessions: false }, 0);
  expect(text).not.toContain('none');
  expect(text).not.toContain('last 0m');
  expect(text).toContain('not checked');
});

test('U8 held lanes that were not read: the lane cell says not checked, never a dash', () => {
  expect(cell({ ...ALL_READ, heldLanes: false }, 'session-row-lane')).toBe('not checked');
  expect(cell(ALL_READ, 'session-row-lane')).toBe('-');
});

test('U9 held lanes that were not read: a parsed goal does not stand in for the lane goal', () => {
  const reads = { ...ALL_READ, heldLanes: false };
  const parsed = panel([{ ...card, goal: 'Words from the prompt', goalSource: 'parsed' } as SessionCard], reads);
  expect(parsed).not.toContain('Words from the prompt');
  expect(parsed).not.toContain('[parsed]');
  expect(parsed).toContain('Goal not checked');
  // A goal the session set outranks a lane title, so it is still true.
  expect(panel([{ ...card, goal: 'Words the session set', goalSource: 'brief_set' } as SessionCard], reads)).toContain('Words the session set');
});

test('U10 a failed quiet-session lookup: nothing says that nothing waits', () => {
  const reads = { ...ALL_READ, quietAsks: false };
  const empty = words(ReadyForDave({ items: [], onSelect: noop, reads }));
  expect(empty).not.toContain('Nothing waiting on Dave');
  expect(empty).not.toContain('0 waiting');
  expect(empty).toContain('not checked');
  const listed = words(ReadyForDave({ items: [ask], onSelect: noop, reads }));
  expect(listed).toContain('Land it?');
  expect(listed).toContain('not checked');
  const shown = values(reads);
  // The roster answered, so Live keeps its number.
  expect([shown.Live, shown['Needs Dave']]).toEqual(['0', '-']);
});

test('U11 the join says whether its session lookup answered', async () => {
  const files = new Map([['a', { sessionId: 'a', at: 1, endedAt: null, brief: null, step: null } as unknown as StateSnapshot]]);
  expect(await joinSnapshots(files, new Set(), new Set(), async () => null)).toMatchObject({ lookupOk: false });
  expect(await joinSnapshots(files, new Set(), new Set(), async () => new Map())).toMatchObject({ lookupOk: true });
});

test('U12 a state folder that was not read: no ask and no brief never show as facts', () => {
  const reads = { ...ALL_READ, stateFiles: false };
  // First the control: these three are the words a read folder gives for this card.
  const facts = ['Not waiting for you', 'No brief yet', 'nothing recorded'];
  for (const fact of facts) expect(panel([card], ALL_READ)).toContain(fact);
  const ready = words(ReadyForDave({ items: [], onSelect: noop, reads }));
  expect(ready).not.toContain('Nothing waiting on Dave');
  expect(ready).toContain('not checked');
  const shown = values(reads);
  expect([shown.Live, shown['Needs Dave'], shown['Rule breaks']]).toEqual(['0', '-', '-']);
  const text = panel([card], reads);
  for (const fact of [...facts, 'No goal yet']) expect(text).not.toContain(fact);
  expect(cell(reads, 'session-row-ask')).not.toBe('0');
});

test('U13 the quota tile after a failed read says not checked, never not reported', () => {
  // A failed roster read turns off both `roster` and `sessions`.
  for (const reads of [{ ...ALL_READ, sessions: false, roster: false }, { ...ALL_READ, stateFiles: false }]) {
    expect(tileWords(reads)).not.toContain('quota not reported');
    expect(tileWords(reads)).not.toContain('no data');
  }
  expect(tileWords(ALL_READ)).toContain('quota not reported');
});

test('U14 the PR panel after a failed read says not checked, never that no PR is watched', () => {
  for (const reads of [{ ...ALL_READ, sessions: false }, { ...ALL_READ, stateFiles: false }]) {
    const text = words(PrPanel({ prs: [], onSelect: noop, reads }));
    expect(text).not.toContain('No PR is watched');
    expect(text).toContain('not checked');
  }
  expect(words(PrPanel({ prs: [], onSelect: noop, reads: ALL_READ }))).toContain('No PR is watched by a live session.');
});

test('U15 the Spend tab after a failed roster read never says there is no live session', () => {
  const text = words(SpendView({ spend, reads: { ...ALL_READ, sessions: false, roster: false } }));
  expect(text).not.toContain('live sessions none');
  expect(text).toContain('not checked');
  expect(words(SpendView({ spend, reads: ALL_READ }))).toContain('live sessions none');
  // A state folder that was not read: none of the empty words of the tab is a fact.
  const unread = words(SpendView({ spend, reads: { ...ALL_READ, stateFiles: false } }));
  expect(unread).not.toContain('No sessions today');
  expect(unread).not.toContain('quota not reported');
  expect(unread).toContain('not checked');
});

test('U16 Rule breaks is not red over a dash', () => {
  const broken = { ...tiles, breaks: { ...tiles.breaks, distinct: 3, runs: 5 } };
  const markup = (reads: typeof ALL_READ) => html(StatTiles({ tiles: broken, databaseOk: true, reads }));
  expect(markup(ALL_READ)).toContain('data-tone="bad"');
  expect(markup({ ...ALL_READ, sessions: false })).not.toContain('data-tone="bad"');
});

test('U17 on the server, each read that fails turns off its own flag', () => {
  type Read = Parameters<typeof coreReads>[0];
  const answered = {
    activeRead: { ok: true }, joined: { ok: true, value: { quietAsksRead: true } }, heldLanes: { ok: true }, lanes: { ok: true },
    files: { ok: true, value: { snapshots: [], stats: { dirUnreadable: false } } }, fleetRead: { ok: true },
  };
  const off = (change: object) =>
    Object.entries(coreReads({ ...answered, ...change } as unknown as Read)).filter(([, ok]) => !ok).map(([name]) => name);
  const failed = { ok: false };
  expect(coreReads(answered as unknown as Read)).toEqual(ALL_READ);
  expect(off({ activeRead: failed })).toEqual(['sessions', 'roster']);
  expect(off({ joined: failed })).toEqual(['sessions', 'quietAsks']);
  expect(off({ joined: { ok: true, value: { quietAsksRead: false } } })).toEqual(['quietAsks']);
  expect(off({ heldLanes: failed })).toEqual(['heldLanes']);
  expect(off({ lanes: failed })).toEqual(['activeLanes']);
  expect(off({ files: failed })).toEqual(['stateFiles']);
  expect(off({ files: { ok: true, value: { snapshots: [], stats: { dirUnreadable: true } } } })).toEqual(['stateFiles']);
  expect(off({ fleetRead: failed })).toEqual(['fleetOverview']);
});

/** What a failed `getFleetOverview` reads as (mission-control.ts). */
const noFleet = {
  projects: [], duplicates: 0, nullProject: 0, totalSessionRows: 0, reconciles: false, byHarness: { claude: 0, uuidv7: 0, legacy: 0 },
  unmatched: {
    sessionCount: 0, rawCount: 0, rejected: { sessionCount: 0, rawCount: 0 }, notOnboarded: { sessionCount: 0, rawCount: 0 },
    unseen: { sessionCount: 0, rawCount: 0 },
  },
} as unknown as FleetOverview;

test('U18 a project overview that was not read: the unmatched panel never says None', () => {
  expect(words(UnmatchedPanel({ unmatched: noFleet.unmatched, reads: ALL_READ }))).toContain('None.');
  const text = words(UnmatchedPanel({ unmatched: noFleet.unmatched, reads: { ...ALL_READ, fleetOverview: false } }));
  expect(text).not.toContain('None.');
  expect(text).toContain('not checked');
});

test('U19 a project overview that was not read: the accounting bar shows no zero and blames no query', () => {
  // A read that answered still shows its numbers and its verdict.
  expect(words(AccountingBar({ fleet: { ...noFleet, reconciles: true }, reads: ALL_READ }))).toContain('Reconciled.');
  const text = words(AccountingBar({ fleet: noFleet, reads: { ...ALL_READ, fleetOverview: false } }));
  expect(text).not.toContain('query bug');
  expect(text).not.toContain('FAILED against');
  expect(text).not.toContain('0 Attributed');
  expect(text).toContain('not checked');
});

test('U20 a failed read behind the session detail says not checked, never a reason it does not know', () => {
  // Controls: what an answered read says.
  expect(rowReason(null)).toBe('unknown id');
  expect(rowReason({ hasEnded: true, quietSeconds: 0 })).toBe('ended');
  expect(snapshotReason({ dirUnreadable: false })).toBe('no state file');
  // The three failed reads: the session lookup, the state folder, the whole detail read.
  expect(rowReason(undefined)).toBe('not checked');
  expect(snapshotReason({ dirUnreadable: true })).toBe('not checked');
  expect(unavailableOf({ ok: false }, 's1')).toEqual({ id: 's1', reason: 'not checked' });
});

test('U21 only the session join failed: what the roster and the state files feed keeps its words', () => {
  // coreReads gives this when the join throws and the roster answered.
  const reads = { ...ALL_READ, sessions: false, quietAsks: false };
  const known = { ...tiles, quota: { sevenDayPct: 29 }, spend: { ...tiles.spend, engine: { usd: 5, live: true, noData: 0, resumed: 0 } } };
  const text = words(StatTiles({ tiles: known as unknown as StatTilesData, databaseOk: true, reads }));
  expect(text).toContain('7-day quota used');
  expect(text).toContain('est $5.00 live sessions');
  expect(words(SpendView({ spend, reads }))).toContain('live sessions none');
});

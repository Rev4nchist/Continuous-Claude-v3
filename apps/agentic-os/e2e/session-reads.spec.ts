import { expect, test } from '@playwright/test';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { ActiveSessionsStrip } from '../src/components/fleet/ActiveSessionsStrip';
import { ReadyForDave } from '../src/components/fleet/ReadyForDave';
import { SessionCards } from '../src/components/fleet/SessionCards';
import { SessionsTable } from '../src/components/fleet/SessionsTable';
import { StatTiles } from '../src/components/fleet/StatTiles';
import type { SessionCard, StatTiles as StatTilesData } from '../src/server/queries/mission-control';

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

const ALL_READ = { sessions: true, heldLanes: true, activeLanes: true };
const noop = () => {};

const card = {
  id: 's1', sessionName: null, shortId: 'abcd1234', name: 'repo/branch/abcd', title: null, goal: null, goalSource: null,
  chip: null, liveColour: 'green', liveSecondsAgo: 5, heartbeatSecondsAgo: 5, stateAgeSeconds: null, hasBrief: false,
  planTotal: 0, planDone: 0, askOpen: 0, askStale: 0, unproven: 0, ctxPct: null, lanes: [], answered: { decision: null, cleared: 0 },
} as unknown as SessionCard;

const tiles = {
  liveSessions: 0, working: 0, waiting: 0, needsDave: 0, blocked: 0, quiet: 0, activeLanes: 0,
  openPrs: 1, openPrsCapped: false, openPrsStale: false,
  quota: { sevenDayPct: null }, spend: { amber: false, engine: { usd: null, noData: 0, resumed: 0 } },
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
  const none = { sessions: false, heldLanes: false, activeLanes: false };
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

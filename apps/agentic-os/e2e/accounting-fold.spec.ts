import { expect, test } from '@playwright/test';
import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { AccountingBar } from '../src/components/fleet/AccountingBar';
import type { FleetOverview } from '../src/server/queries/projects';

/**
 * Card agentic-os-progress-fold, first row (seat word 2026-12-03; CLI run 1 minor "a" of PR 915): the closed "How these numbers are checked"
 * fold of the AccountingBar. It stated an exact sum ("sum to exactly N ... counted once") even when the partition check FAILED, so a
 * reader who opened the fold saw a confident total beside the red alert. Rendered in Node: no server, no database, no browser.
 *
 * Ways it can fail (one test each):
 *   A1 after a failed check the fold still says the four buckets sum to exactly the row count, or that every row was counted once
 *   A2 after a failed check the fold does not say the check failed (a reader of the fold alone is not told)
 *   A3 a passed check loses its claim (the fix removed the sentence for both cases)
 *   A4 a failed check still shows the green "Reconciled." word
 */

const fleet = (reconciles: boolean) =>
  ({
    projects: [{ sessionCount: 60 }, { sessionCount: 30 }],
    unmatched: { sessionCount: 5, rawCount: 2 },
    duplicates: 3,
    nullProject: 2,
    totalSessionRows: reconciles ? 100 : 777,
    reconciles,
    byHarness: { claude: 80, uuidv7: 5, legacy: 5 },
  }) as unknown as FleetOverview;

/**
 * Playwright compiles every .tsx file with its own JSX runtime (for component tests), so a component called here returns
 * `{ __pw_type, type, props, key }` objects. This turns them back into React elements: host tags, and fragments as their children
 * (same method as strip-render.spec.ts).
 */
function toReact(node: unknown): ReactNode {
  if (Array.isArray(node)) return node.map(toReact);
  if (typeof node !== 'object' || node === null || !('__pw_type' in node)) return node as ReactNode;
  const { type, props, key } = node as unknown as { type: unknown; props: { children?: unknown } & Record<string, unknown>; key: string | null };
  const { children, ...rest } = props;
  const kids = ([] as unknown[]).concat(children ?? []).map(toReact);
  if (typeof type !== 'string') return createElement(Fragment, null, ...kids);
  return createElement(type, key === null ? rest : { ...rest, key }, ...kids);
}

/** The text a reader gets: React puts a comment between text and a value, and a test must not depend on that. */
const text = (reconciles: boolean) =>
  renderToStaticMarkup(toReact(AccountingBar({ fleet: fleet(reconciles) })) as never).replaceAll('<!-- -->', '');
const fold = (html: string) => html.slice(html.indexOf('<details'), html.indexOf('</details>'));

test('A1 after a failed check the fold does not claim an exact sum or one count per row', () => {
  const body = fold(text(false));
  expect(body).not.toMatch(/sum to exactly/i);
  expect(body).not.toMatch(/counted once/i);
  expect(body).not.toContain('777');
});

test('A2 after a failed check the fold says the check failed', () => {
  expect(fold(text(false))).toMatch(/check failed|do not add up/i);
});

test('A3 a passed check keeps its claim in the fold', () => {
  const body = fold(text(true));
  expect(body).toMatch(/sum to exactly 100/i);
  expect(body).toMatch(/counted once/i);
});

test('A4 a failed check shows no "Reconciled." word', () => {
  expect(text(false)).not.toContain('Reconciled.');
  expect(text(true)).toContain('Reconciled.');
});

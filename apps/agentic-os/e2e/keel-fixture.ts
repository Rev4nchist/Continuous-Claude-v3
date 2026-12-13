import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type Page, test as base, expect } from '@playwright/test';
import { Client } from 'pg';

import { assertScratchDatabase } from './db-guard';
import { ask, clearIdentityDir, clearStateDir, makeBrief, step, writeIdentity, writeState } from './state-fixture';

type Ids = { owner: string; builders: string[]; quiet: string; ended: string; expired: string };
export const ids: Ids = JSON.parse(process.env.E2E_KEEL_IDS || 'null');
const dataset = [
  ['Ledger & taste', 'Confirm the scope of the next trial', 'Run the agreed checks', 3, 5, 42],
  ['Factory contract', 'Checking rules against changed files', 'Run the regression suite', 4, 7, 56],
  ['Memory read', 'Waiting for the index rebuild', 'Measure read latency', 2, 4, 29],
  ['Flake budgets', 'Tracing repeat PowerShell calls', 'Summarize repeated calls', 5, 8, 96],
  ['API credits', 'Checking the new reporting totals', 'Validate the daily rollup', 2, 6, 38],
  ['Guard quote', 'Reviewing command parsing tests', 'Save the test results', 6, 9, 61],
] as const;

export const rows = (page: Page) => page.getByTestId('rows').locator('button[data-session]');
export const row = (page: Page, id: string) => page.getByTestId('rows').locator('[data-session="' + id + '"]');
export const tab = (page: Page, key: string) => page.locator('[data-tab="' + key + '"]');
export const inspector = (page: Page) => page.getByRole('complementary', { name: 'Selected session' });
export const feed = (page: Page) => page.getByTitle('Feed sources');
export const refresh = (page: Page) => page.getByRole('button', { name: 'Refresh', exact: true });
export const api = (url: string) => new URL(url).pathname === '/api/mission-control';

export function builder(index: number, work?: string, answered = false) {
  const id = ids.builders[index];
  const [name, standard, next, done, total, ctx] = dataset[index] ?? [
    index === 6 ? 'Factory contract' : 'Console ' + (index + 1),
    'Inspect subsystem ' + (index + 1),
    'Report the result',
    1,
    16,
    36,
  ];
  const task = work ?? standard;
  const at = Date.now() - (index === 0 ? 49 * 60_000 : 30_000);
  const plan = Array.from({ length: total }, (_, i) => ({
    id: String(i + 1),
    text:
      i < done
        ? 'Review checkpoint ' + (i + 1)
        : i === done
          ? task
          : i === done + 1
            ? next
            : 'Finish check ' + (i + 1),
    status:
      i < done
        ? ('done' as const)
        : i > done
          ? ('todo' as const)
          : index === 2
            ? ('blocked' as const)
            : ('doing' as const),
  }));
  const tasks =
    index === 1 || index === 4
      ? plan.map((p) => ({
          id: p.id,
          subject: p.text,
          status:
            p.status === 'doing'
              ? ('in_progress' as const)
              : p.status === 'done'
                ? ('completed' as const)
                : ('pending' as const),
        }))
      : [];
  writeIdentity(id, { name });
  writeState(id, {
    at,
    ctx,
    tasks,
    chip: index === 2 ? 'blocked' : index === 0 && !answered ? 'waiting-on-dave' : 'working',
    step: step('Read', 'Inspect the report'),
    brief: makeBrief({
      goal: 'Complete the ' + name + ' review',
      updatedAt: at,
      plan: tasks.length ? [{ id: 'stale', status: 'doing', text: 'Superseded brief step' }] : plan,
      ask:
        index === 0 && !answered
          ? [
              ask('Should the next trial include the two deferred checks?', 'Include both checks.', {
                kind: 'decision',
              }),
              ask('Should the full trial run overnight?'),
            ]
          : [],
      proofs: [
        { id: '1', kind: tasks.length ? 'task' : 'plan', subject: plan[0].text, at, artifact: 'Verified checkpoint' },
      ],
    }),
  });
}

function files() {
  writeIdentity(ids.owner, { name: 'Program Seat' });
  writeState(ids.owner, {
    chip: 'working',
    brief: makeBrief({
      goal: 'Coordinate the builders',
      plan: [{ id: '1', status: 'doing', text: 'Reviewing the factory checks' }],
    }),
  });
  for (let i = 0; i < ids.builders.length; i++) builder(i);
  for (const [id, name, ago] of [
    [ids.quiet, 'Quiet reviewer', 32 * 60],
    [ids.ended, 'Ended control', 120],
    [ids.expired, 'Expired control', 25 * 3600],
  ] as const) {
    const at = Date.now() - ago * 1000;
    writeIdentity(id, { name });
    writeState(id, {
      at,
      chip: 'waiting-on-dave',
      brief: makeBrief({
        updatedAt: at,
        ask: [ask('Check the overnight sample?', 'Inspect the small sample first.')],
      }),
    });
  }
}

// Constrain every write to this invocation's random fixture identities and verified local scratch database.
export async function roster(size: number, includeSeat = true) {
  const expected = assertScratchDatabase(process.env);
  if (
    !ids ||
    ids.builders.length !== 25 ||
    ids.owner !== process.env.E2E_RD_OWNER_SID ||
    !Number.isInteger(size) ||
    size < 0 ||
    size > 25
  )
    throw new Error('Missing or invalid KEEL scratch seed');
  const db = new Client({ connectionString: process.env.AGENTIC_OS_DATABASE_URL });
  await db.connect();
  try {
    const { rows } = await db.query('SELECT current_database() AS name');
    if (rows[0].name !== expected) throw new Error('Wrong scratch database');
    const update = await db.query(
      `WITH t AS (SELECT now() AT TIME ZONE 'UTC' AS stamp),
      fixture AS (SELECT id, stamp - CASE WHEN n = 1 AND $3 THEN interval '2 seconds'
        WHEN n > 1 AND n <= $2::int + 1 THEN n * interval '5 seconds' ELSE interval '26 hours' END AS seen
        FROM unnest($1::text[]) WITH ORDINALITY AS roster(id,n), t)
      UPDATE public.sessions s SET last_heartbeat=f.seen, last_activity_at=f.seen
      FROM fixture f WHERE s.id=f.id AND s.project='keel-scratch'`,
      [[ids.owner, ...ids.builders], size, includeSeat],
    );
    expect(update.rowCount).toBe(26);
  } finally {
    await db.end();
  }
}

export const test = base.extend<{ seeded: void }>({
  seeded: [
    async ({}, runTest) => {
      await roster(6);
      clearStateDir();
      clearIdentityDir();
      try {
        files();
        await runTest();
      } finally {
        clearIdentityDir();
        clearStateDir();
        await roster(6);
      }
    },
    { auto: true },
  ],
});

export function artifact(name: string) {
  const dir = join(process.env.AGENTIC_OS_E2E_OUT || 'test-results', 'keel');
  mkdirSync(dir, { recursive: true });
  return join(dir, name);
}
export function report(name: string, data: unknown) {
  writeFileSync(artifact(name + '.json'), JSON.stringify(data, null, 2) + '\n');
}

export async function open(page: Page, session = ids.builders[0]) {
  const first = page.waitForResponse((res) => api(res.url()) && res.status() === 200);
  const response = await page.goto('/keel' + (session ? '?session=' + session : ''));
  expect(response?.ok()).toBe(true);
  await expect(page.getByRole('heading', { name: 'KEEL' })).toBeAttached();
  await first;
  await expect(feed(page)).not.toContainText(/Awaiting|Refreshing|Failed/);
  return response!;
}

export async function poll(page: Page) {
  const next = page.waitForResponse((res) => api(res.url()) && res.status() === 200);
  await refresh(page).click();
  await next;
  await expect(feed(page)).not.toContainText(/Awaiting|Refreshing|Failed/);
}

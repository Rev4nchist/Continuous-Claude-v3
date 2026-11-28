import { expect, test } from '@playwright/test';

import { assertScratchDatabase } from './db-guard';

/**
 * Pure checks of the database guard that stands in front of every Agentic OS e2e run (card agentic-os-redesign,
 * phase A; seat ruling 2026-11-28 08:49). The guard imports assertScratchUrl and assertLocalHost from
 * scripts/coordination/scratch-db.mjs, so the name rule has one source.
 *
 * The userinfo part of every URL below is a made-up marker. A refusal must never print it.
 * Each row names the change that breaks it.
 */

const MARKER = 'userinfo_marker_91c4';
const url = (host: string, db: string, query = ''): string => `postgresql://app:${MARKER}@${host}:5432/${db}${query}`;

const refusals: [string, Record<string, string | undefined>][] = [
  // Breaks when the guard accepts an unset variable (the .env.local path to the live database).
  ['unset variable', {}],
  // Breaks when the guard treats an empty string as "set".
  ['empty variable', { AGENTIC_OS_DATABASE_URL: '' }],
  // Breaks when the name rule is dropped: the live database name.
  ['live database name', { AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'continuous_claude') }],
  // Breaks when the prefix test is loosened to "contains".
  ['name that only contains the prefix', { AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'live_lanes_pr1_ab12cd34') }],
  // Breaks when the suffix rule is dropped: upper case and a symbol are not part of a scratch name.
  ['scratch prefix with a bad suffix', { AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'lanes_pr1_AB-12') }],
  // Breaks when the prefix alone passes: the rule needs at least one more character.
  ['prefix with no suffix', { AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'lanes_pr1_') }],
  // Breaks when a query parameter may name another database (libpq dbname, pg db).
  ['scratch path plus a dbname parameter', { AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'lanes_pr1_ab12cd34', '?dbname=continuous_claude') }],
  // Breaks when the host test is dropped: a scratch name on another host.
  ['scratch name on a non-local host', { AGENTIC_OS_DATABASE_URL: url('db.example.com', 'lanes_pr1_ab12cd34') }],
  // Breaks when a host parameter may point away from the local server.
  ['scratch name with a remote host parameter', { AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'lanes_pr1_ab12cd34', '?host=db.example.com') }],
  // Breaks when an unparseable value falls through as "ok".
  ['unparseable value', { AGENTIC_OS_DATABASE_URL: 'not a url ' + MARKER }],
];

test.describe('assertScratchDatabase refuses', () => {
  for (const [label, env] of refusals) {
    test(label, () => {
      let message = '';
      try {
        assertScratchDatabase(env);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, 'the guard must throw').not.toBe('');
      expect(message).toContain('scratch');
      expect(message, 'a refusal never prints the password').not.toContain(MARKER);
    });
  }
});

test.describe('assertScratchDatabase accepts', () => {
  // Breaks when the guard refuses a good scratch URL (the harness could then never run).
  test('a scratch name on 127.0.0.1 and returns the name only', () => {
    expect(assertScratchDatabase({ AGENTIC_OS_DATABASE_URL: url('127.0.0.1', 'lanes_pr1_ab12cd34') })).toBe('lanes_pr1_ab12cd34');
  });
  // Breaks when localhost is not treated as local.
  test('a scratch name on localhost', () => {
    expect(assertScratchDatabase({ AGENTIC_OS_DATABASE_URL: url('localhost', 'lanes_pr1_0123abcd') })).toBe('lanes_pr1_0123abcd');
  });
});

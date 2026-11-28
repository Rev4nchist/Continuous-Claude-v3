import { assertLocalHost, assertScratchUrl } from '../../../scripts/coordination/scratch-db.mjs';

/**
 * The guard that stands in front of every Agentic OS e2e run (card agentic-os-redesign, phase A; seat ruling 2026-11-28 08:49).
 *
 * WHY: playwright.config.ts used to throw only when AGENTIC_OS_DATABASE_URL was unset AND apps/agentic-os/.env.local was missing.
 * With .env.local present (it always is on Dave's machine) and the variable unset, `next dev` read the LIVE url from that file and
 * the tests ran against the live database. A shell variable set in one tool call is gone in the next one, so this happened.
 *
 * RULE: the url comes from the process environment ONLY, never from .env.local, and it must name a scratch database on this
 * machine. The name rule is not copied here. It is assertScratchUrl and assertLocalHost of scripts/coordination/scratch-db.mjs, the
 * same functions the harness uses to create the database, so the rule has one source.
 *
 * A refusal names the database (letters, digits and _ only come from that file's own messages) and never prints the url or its password.
 */
export function assertScratchDatabase(env: Record<string, string | undefined>): string {
  const url = env.AGENTIC_OS_DATABASE_URL;
  if (!url) {
    throw new Error(
      'refusing to run: AGENTIC_OS_DATABASE_URL is not set, and a run with no scratch database reaches the live one through apps/agentic-os/.env.local.\n' +
        'Run database tests only through the harness: node apps/agentic-os/e2e/harness/run-scratch.mjs (npm run e2e). It makes a scratch database and passes its url to the run.',
    );
  }
  try {
    const name: string = assertScratchUrl(url);
    assertLocalHost(url);
    return name;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'the url was refused';
    throw new Error(`refusing to run: the database is not a local scratch database (${reason})`);
  }
}

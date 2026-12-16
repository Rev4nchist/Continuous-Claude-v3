/**
 * Card decision-store-test-leak: a hooks test that forgets its own store override must not write the live decision store.
 *
 * On 12-15 at 17:01 CST fourteen fake tap rows (feat/x, feat/y) landed in ~/.claude/state/ccv3-mods/decisions.json within 5 seconds.
 * The store path is read from CCV3_DECISIONS_FILE at each call, else the account home. vitest.config.ts now sets the variable to a
 * run-owned temp file, so a test with no override of its own writes there.
 *
 * Breaks when: the config drops the key (the variable is unset in a test), or points it at the account home.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { describe, expect, it } from 'vitest';

const ENV = 'CCV3_DECISIONS_FILE';

function inside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

describe('DS: the hooks test run has a store override of its own', () => {
  it('DS1: CCV3_DECISIONS_FILE is set in a test that sets nothing', () => {
    // Breaks when: vitest.config.ts has no env key for the store, so a test with no seam writes the live store.
    expect(process.env[ENV], 'the vitest config must set the store file').toBeTruthy();
  });

  it('DS2: the store file is in the temp folder and never under the account home .claude folder', () => {
    // Breaks when: the config points the store at the real state folder.
    const file = String(process.env[ENV] ?? '');
    expect(file.length).toBeGreaterThan(0);
    expect(inside(tmpdir(), file), `store file ${file} must be inside ${tmpdir()}`).toBe(true);
    for (const home of [homedir(), userInfo().homedir]) {
      expect(inside(join(home, '.claude'), file), 'the store file must not be under ~/.claude').toBe(false);
    }
  });

  it('DS3: a write through the real store with no seam of its own lands in that temp file', async () => {
    // Breaks when: the real store ignores the variable, or the config value is not used. The row is written to the run's temp file only.
    const file = String(process.env[ENV] ?? '');
    // Guard first: with no override the write below would reach the live store, so the RED run stops here, before any write.
    expect(inside(tmpdir(), file), 'no temp store file: refusing to write').toBe(true);
    const store = await import('../shared/decisions-store.js');
    const head = 'd'.repeat(40);
    const key = 'Rev4nchist/Continuous-Claude-v3@ds3/leak-check';
    const spec = { header: 'Q', question: 'Q?', options: [{ label: 'Skip the CLI review for this head' }, { label: 'Other' }] };
    const out = store.offerWrite({ step: 'cli-skip', key, head, spec });
    expect(out.ok).toBe(true);
    expect(existsSync(file), 'the row must be in the run-owned file').toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('ds3/leak-check');
    rmSync(file, { force: true });
  });
});

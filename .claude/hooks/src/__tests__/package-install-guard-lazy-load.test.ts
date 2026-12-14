/**
 * hook-hotpath-cuts PR-A2: loading package-install-guard reads no blocklist file. The first pypi or npm check reads it once.
 * Own file because it mocks 'fs' for the whole file (vi.mock is hoisted).
 *
 * Failure list:
 *   LL1 the module reads the blocklist when it loads (a top-level loadBlocklist(), or a JSON import that is read at start)
 *   LL2 the first check does not read it, or reads it more than once for three checks
 *   LL3 a check of another ecosystem (cargo) reads it
 * Review finding (critic, 19:35 CST 12-13): a row that sets the reader seam after the import cannot see a read at load time.
 * Here the spy sits on fs.readFileSync before the first import, so a load-time read through the guard's own reader shows.
 * A static JSON import is not an fs read: esbuild bundles it. L9a in package-install-guard-lazy-blocklist.test.ts covers that case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reads: string[] = [];

vi.mock('fs', async (importOriginal) => {
  const real = (await importOriginal()) as typeof import('fs');
  return {
    ...real,
    default: real,
    readFileSync: ((path: unknown, ...rest: unknown[]) => {
      reads.push(String(path));
      return (real.readFileSync as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.readFileSync,
  };
});

const blocklistReads = () => reads.filter((p) => p.replace(/\\/g, '/').endsWith('malicious-packages.json'));

describe('the blocklist is read at the first check, not at load', () => {
  beforeEach(() => {
    reads.length = 0;
    vi.resetModules();
  });
  afterEach(() => vi.resetModules());

  it('LL1 importing the guard reads no blocklist file', async () => {
    await import('../package-install-guard.js');
    expect(blocklistReads()).toEqual([]);
  });

  it('LL2 the first npm check reads the file, and two more checks add no read', async () => {
    const guard = await import('../package-install-guard.js');
    expect(blocklistReads()).toEqual([]);
    expect(guard.checkMaliciousPackage('event-stream', '3.3.6', 'npm').blocked).toBe(true);
    // Under vitest the dist candidate is tried first and misses, then src/shared is read: one or two attempts, no more.
    const afterFirst = blocklistReads().length;
    expect(afterFirst).toBeGreaterThanOrEqual(1);
    expect(afterFirst).toBeLessThanOrEqual(2);
    guard.checkMaliciousPackage('litellm', '1.82.8', 'pypi');
    guard.checkMaliciousPackage('left-pad', undefined, 'npm');
    expect(blocklistReads()).toHaveLength(afterFirst);
  });

  it('LL3 a cargo check reads no blocklist file', async () => {
    const guard = await import('../package-install-guard.js');
    guard.checkMaliciousPackage('serde', '1.0.0', 'cargo' as never);
    expect(blocklistReads()).toEqual([]);
  });
});

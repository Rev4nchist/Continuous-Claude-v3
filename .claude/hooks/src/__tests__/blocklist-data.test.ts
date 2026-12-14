// The real shipped list, checked by the guard's own record check, plus one name rule.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkMaliciousPackage } from '../package-install-guard.js';

const list = JSON.parse(readFileSync(fileURLToPath(new URL('../shared/malicious-packages.json', import.meta.url)), 'utf8'));
const norm = (name: string, eco: 'npm' | 'pypi') => (eco === 'pypi' ? name.toLowerCase().replace(/[-_.]+/g, '-') : name.toLowerCase());

describe.each(['npm', 'pypi'] as const)('shipped blocklist: %s', (eco) => {
  const names = Object.keys(list[eco]);

  it('every record passes the guard record check', () => {
    const bad = names.filter((name) => checkMaliciousPackage(name, '0.0.0', eco).unavailable !== undefined);
    expect(bad).toEqual([]);
  });

  it('no two keys normalise to one name', () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const name of names) {
      const key = norm(name, eco);
      const first = seen.get(key);
      if (first !== undefined) clashes.push(`${first} = ${name}`);
      else seen.set(key, name);
    }
    expect(clashes).toEqual([]);
  });
});

// The real shipped list: a size floor, the guard's own record check, one real listed pin and one name rule.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkMaliciousPackage } from '../package-install-guard.js';

const list = JSON.parse(readFileSync(fileURLToPath(new URL('../shared/malicious-packages.json', import.meta.url)), 'utf8'));
const norm = (name: string, eco: 'npm' | 'pypi') => (eco === 'pypi' ? name.toLowerCase().replace(/[-_.]+/g, '-') : name.toLowerCase());

// floor: a lower bound under today's count, so a lost section fails. handNotes: records that block nothing on purpose.
const SHIPPED = {
  npm: { floor: 4400, handNotes: [] as string[], pin: ['event-stream', '3.3.6'] },
  pypi: { floor: 12000, handNotes: ['python-dateutil'], pin: ['pyparserdecode', '3.3.3'] },
};

describe.each(['npm', 'pypi'] as const)('shipped blocklist: %s', (eco) => {
  const names = Object.keys(list[eco]);
  const { floor, handNotes, pin } = SHIPPED[eco];

  it('holds at least the floor count', () => {
    expect(names.length).toBeGreaterThanOrEqual(floor);
  });

  // No version: a listed version would return "blocked" before the guard looks at the record's shape.
  it('every record passes the guard record check', () => {
    const bad = names.filter((name) => checkMaliciousPackage(name, undefined, eco).unavailable !== undefined);
    expect(bad).toEqual([]);
  });

  it('every record blocks all versions or names one, except the hand notes', () => {
    const empty = names.filter((name) => list[eco][name].blocked_all !== true && !list[eco][name].blocked_versions?.length);
    expect(empty).toEqual(handNotes);
  });

  it('denies a real listed pin', () => {
    expect(checkMaliciousPackage(pin[0], pin[1], eco).blocked).toBe(true);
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

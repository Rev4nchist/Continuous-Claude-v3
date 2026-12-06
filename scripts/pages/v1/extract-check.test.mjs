/**
 * extract-check.test.mjs -- card pages-v1-extract. The page is a synthetic fixture with invented filler text in the real shapes:
 * the v1 page itself is not in the repo and these tests never read it.
 * X1 to X14: dropping one row of each of the 14 arrays fails the check.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SCHEMA, ARRAY_NAMES, extractV1, verifyData } from './extract-check.mjs';

const gen = (t, tag) => {
  if (t === 's') return `Alpha ${tag}`;
  if (t === 'n') return 3;
  if (t.tuple) return t.tuple.map((x, i) => gen(x, `${tag}.${i}`));
  if (t.list) return [0, 1, 2].map((i) => gen(t.list, `${tag}.${i}`));
  const o = {};
  for (const k of Object.keys(t.object)) o[k] = gen(t.object[k], `${tag}.${k}`);
  return o;
};

/** The 14 arrays with filler rows. areas and garea hold the same test names per area, as the real page does. */
export function fixtureArrays() {
  const a = {};
  for (const name of ARRAY_NAMES) a[name] = gen(SCHEMA.arrays[name], name);
  a.areas = SCHEMA.areaKeys.map((k) => ({ n: `Area ${k}`, d: 'Beta', o: 'Gamma', t: [0, 1].map((j) => [`Test ${k} ${j}`, 'Delta', '12-12', 'Epsilon']) }));
  a.garea = SCHEMA.areaKeys.map((k) => ({ k, n: `Area ${k}`, c: 'blue', t: [0, 1].map((j) => [`Test ${k} ${j}`, SCHEMA.statuses[j], '12-12', 'Zeta']) }));
  return a;
}

export function page(arrays) {
  const decl = ARRAY_NAMES.map((n) => `const ${n}=${JSON.stringify(arrays[n])};`).join('\n');
  return `<html><body><script>\nconst esc=s=>String(s);\nlet h=[1,2];\n${decl}\n</script></body></html>`;
}

describe('X1 to X14: a dropped row fails the check', () => {
  ARRAY_NAMES.forEach((name, i) => {
    it(`X${i + 1} dropping a row of ${name} fails`, () => {
      const html = page(fixtureArrays());
      const data = extractV1(html);
      assert.equal(verifyData(data, html).ok, true, 'an untouched extract passes');
      data.arrays[name] = data.arrays[name].slice(0, -1);
      const r = verifyData(data, html);
      assert.equal(r.ok, false);
      assert.ok(r.problems.some((p) => p.array === name), `the problem names ${name}`);
    });
  });
});

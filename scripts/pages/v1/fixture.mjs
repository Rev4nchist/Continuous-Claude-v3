/**
 * fixture.mjs -- synthetic v1 page data for the v1 tests (cards pages-v1-extract and pages-v1-join-count).
 * Invented filler text in the real shapes: the v1 page is not in the repo and no test reads it.
 */
import { SCHEMA, ARRAY_NAMES, extractV1 } from './extract-check.mjs';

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
  a.areas = SCHEMA.areaKeys.map((k) => ({ n: `Area ${k}`, d: 'Beta', o: 'Gamma', t: [0, 1].map((j) => [`Test ${k} ${j}`, `Definition ${k} ${j}`, '12-12 09:00', 'Epsilon']) }));
  a.garea = SCHEMA.areaKeys.map((k) => ({ k, n: `Area ${k}`, c: 'blue', t: [0, 1].map((j) => [`Test ${k} ${j}`, SCHEMA.statuses[j], '12-12', 'Zeta']) }));
  return a;
}

export function page(arrays) {
  const decl = ARRAY_NAMES.map((n) => `const ${n}=${JSON.stringify(arrays[n])};`).join('\n');
  return `<html><body><script>\nconst esc=s=>String(s);\nlet h=[1,2];\n${decl}\n</script></body></html>`;
}

/** A data object as the extract writes it, from fixture arrays. `statuses` (a list in garea order) replaces the garea statuses. */
export function fixtureData(statuses) {
  const a = fixtureArrays();
  if (statuses) {
    let n = 0;
    for (const g of a.garea) for (const t of g.t) t[1] = statuses[n++];
  }
  return extractV1(page(a));
}

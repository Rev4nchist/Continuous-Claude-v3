// The deny floor (SK15), the names at even places. The odd places are in stamp-keep-floor-b.test.mjs.
// Part of the stamp-keep tests (card stamp-keep-test-speed). The shared helpers are in stamp-keep-fixture.mjs; the failure list is in stamp-keep.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenario, keep, cardEdit, FLOOR_FIXED, FLOOR_GLOBS } from './stamp-keep-fixture.mjs';

for (const name of [...new Set([...FLOOR_FIXED, ...FLOOR_GLOBS])].filter((_, i) => i % 2 === 0)) {
  test(`SK15: main touches ${name} (the deny floor): not ok`, async () => {
    const s = scenario({ cardEdits: cardEdit, mainEdits: { [name]: 'x\n' } });
    const r = await keep(s);
    assert.equal(r.ok, false);
    assert.match(r.why, /deny floor: \S+ matches \S+/, 'the floor names the glob it matched (the import closure has its own wording)');
  });
}

// Test for the land.combined_check key of review-router.config.json (card combined-check-all-surfaces, change A).
// Run: node --test scripts/github/land-combined-check-config.test.mjs
// No git call and no network: it reads the config of the checkout it runs in.
// Why the key is pinned: with no key the land script runs the merged-tree check in warn mode, so a failed check only prints a warning and the land goes on.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(readFileSync(path.resolve(HERE, '..', '..', 'review-router.config.json'), 'utf8'));

test('land.combined_check is the string enforce (breaks if the key is missing, warn or off: a failed merged-tree check would not stop a land)', () => {
  assert.equal(CONFIG.land?.combined_check, 'enforce');
});

test('the config documents land.combined_check in _doc (breaks if the key is added with no line that says what its values do)', () => {
  assert.ok(CONFIG._doc.some((line) => line.startsWith('land.combined_check:')), 'a _doc line that starts with land.combined_check:');
});

/**
 * prepr-start-text.test.mjs (card coord-prepr-wait-lock-default).
 *
 * Every place that tells a builder how to start pre-pr names --wait-lock. On 12-06 five starts were VOID (run lock exit 75,
 * load 73 to 78 percent) because the builder text did not say it. pre-pr.mjs already waits up to 60 minutes for a place in turn
 * when it gets --wait-lock. This test reads the five text places and fails when one of them loses the flag.
 * It reads text only. It starts no run and takes no lock.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FLAG = '--wait-lock';

/** The lines of a repo file, each with its 1-based number. */
function linesOf(rel) {
  return readFileSync(join(ROOT, rel), 'utf8').split(/\r?\n/).map((text, i) => ({ n: i + 1, text }));
}

/** The one line of a file that starts with `prefix` (a row or step). More or fewer than one is a failure of the test, not of the text. */
function lineStarting(rel, prefix) {
  const hits = linesOf(rel).filter((l) => l.text.startsWith(prefix));
  assert.equal(hits.length, 1, `${rel}: expected one line that starts with ${JSON.stringify(prefix)}, found ${hits.length}`);
  return hits[0];
}

const PLACES = [
  { name: 'standard.md rule V7.2', rel: 'docs/coordination/standard.md', prefix: '| V7.2 |' },
  { name: 'lane-board-reference.md rule V7.2', rel: '.claude/rules-ondemand/lane-board-reference.md', prefix: '| V7.2 |' },
  { name: 'lane-board.md heavy-runs line', rel: '.claude/rules-ondemand/lane-board.md', prefix: '- A pre-pr or hook build may start when' },
  { name: 'pr-review-loop.md step 1 command', rel: '.claude/rules-ondemand/pr-review-loop.md', prefix: '1. Run `node scripts/github/pre-pr.mjs --body' },
  { name: 'seat-rules.md PRE-PR START row', rel: 'docs/coordination/seat-rules.md', prefix: '| PRE-PR START |' },
];

for (const p of PLACES) {
  test(`S1: ${p.name} names ${FLAG}`, () => {
    const l = lineStarting(p.rel, p.prefix);
    assert.ok(l.text.includes(FLAG), `${p.rel}:${l.n} must name ${FLAG} in the builder start text`);
  });
}

test('S2: the START rule keeps the read-twice memory and load check before the START word', () => {
  const l = lineStarting('docs/coordination/standard.md', '| V7.2 |');
  assert.ok(/30 seconds apart/.test(l.text), 'V7.2 must keep the reads 30 seconds apart');
  assert.ok(/waiting for the lock/.test(l.text), 'V7.2 must tell the builder to write "waiting for the lock" in the START note');
});

test('S3: the wait-lock sentence of V7.2 is the same in standard.md and in the reference mirror', () => {
  const pick = (rel) => /[^.|]*--wait-lock[^.|]*\./.exec(lineStarting(rel, '| V7.2 |').text)?.[0]?.trim();
  const a = pick('docs/coordination/standard.md');
  const b = pick('.claude/rules-ondemand/lane-board-reference.md');
  assert.ok(a && b, 'both V7.2 rows must hold a sentence with --wait-lock');
  assert.equal(a, b);
});

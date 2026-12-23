// Tests for pr-card-lint.mjs: the deterministic lint of the one-tap PR card (card prflow-one-tap, design note 01-pr-card-design.md). Shadow only: no model,
// no network, no store. Run: node --test scripts/github/pr-card-lint.test.mjs
//
// How the lint can fail, and the row that catches it (each bad card breaks exactly one rule, so a rule that stops working shows):
//   a card names a path that is not in the PR file list                                  -> L1
//   a changed file is missing from the Surfaces lines, or listed under another surface   -> L2a, L2b
//   the band on the card is not the band bandOf gave (title band or Risk band)           -> L3
//   a count (files, plus, minus, tests, checks) is not the source number                 -> L4
//   the head on the card is not the PR head                                              -> L5
//   Rollback or Not checked is missing                                                   -> L6
//   the card has 150 words or more                                                       -> L7
//   a HIGH or CRITICAL card, or one with a critical file, offers a Recommended option    -> L8, L8b
//   the card text holds a listed (holdout) id                                            -> L9
//   a field is missing or has the wrong type                                             -> L0
//   the card text leaves out the counts, so a reader cannot check them                   -> L-text
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_WORDS, cardText, lintCard, surfaceOf } from './pr-card-lint.mjs';

const HEAD = 'a'.repeat(40);
const FILES = [
  { path: 'scripts/github/ship-ask.mjs', additions: 40, deletions: 5 },
  { path: 'scripts/github/ship-ask.test.mjs', additions: 30, deletions: 0 },
  { path: 'docs/coordination/standard.md', additions: 2, deletions: 1 },
];
const facts = (over = {}) => ({ head: HEAD, band: 'HIGH', files: FILES, checks: { total: 8, green: 8 }, tests: { run: 12, pass: 12, fail: 0 }, listedIds: ['987654321'], ...over });
const goodCard = (over = {}) => ({
  head: HEAD,
  band: 'HIGH',
  title: 'Approve and merge? ship-ask says why it asks',
  does: 'When ship-ask asks the Open PR question, it prints one line with the reason.',
  effect: 'You see why a question comes. Nothing else you do changes.',
  surfaces: [
    { surface: 'scripts', files: ['scripts/github/ship-ask.mjs', 'scripts/github/ship-ask.test.mjs'] },
    { surface: 'docs', files: ['docs/coordination/standard.md'] },
  ],
  counts: { files: 3, plus: 72, minus: 6, tests: { run: 12, pass: 12, fail: 0 }, checks: { total: 8, green: 8 } },
  risk: { band: 'HIGH', score: 4 },
  notChecked: 'The card prose is model-written. Stamp rows are local files.',
  notIncluded: 'The gate-deny reason log.',
  rollback: 'Revert the merge commit.',
  options: [{ label: 'Hold' }, { label: 'Approve and merge' }],
  ...over,
});
const failsOf = (card, f = facts()) => lintCard({ card, facts: f }).fails.map((x) => x.rule);

test('L-good: a card that matches its facts passes with no fails', () => {
  const r = lintCard({ card: goodCard(), facts: facts() });
  assert.deepEqual(r.fails, []);
  assert.equal(r.ok, true);
});

test('L0: a missing field or a wrong type is a shape fail, never a throw', () => {
  for (const bad of [{ head: undefined }, { surfaces: 'scripts' }, { counts: null }, { options: [] }, { does: 5 }]) {
    assert.deepEqual(failsOf(goodCard(bad)), ['L0'], JSON.stringify(Object.keys(bad)));
  }
  assert.deepEqual(lintCard({ card: null, facts: facts() }).fails.map((x) => x.rule), ['L0']);
});

test('L1: a path in the card text that is not in the PR file list fails', () => {
  assert.deepEqual(failsOf(goodCard({ effect: 'It also changes scripts/github/land-pr.ps1 for you.' })), ['L1']);
  assert.deepEqual(failsOf(goodCard()), [], 'every named path is in the list');
});

test('L2a: a changed file that no Surfaces line lists fails', () => {
  const card = goodCard({ surfaces: [{ surface: 'scripts', files: ['scripts/github/ship-ask.mjs', 'scripts/github/ship-ask.test.mjs'] }] });
  assert.deepEqual(failsOf(card), ['L2a']);
});

test('L2b: a file listed under another surface than its own fails', () => {
  const card = goodCard({ surfaces: [{ surface: 'docs', files: ['scripts/github/ship-ask.mjs', 'scripts/github/ship-ask.test.mjs', 'docs/coordination/standard.md'] }] });
  assert.deepEqual(failsOf(card), ['L2b']);
  assert.equal(surfaceOf('scripts/github/ship-ask.mjs'), 'scripts');
  assert.equal(surfaceOf('.claude/hooks/src/decision-gate.ts'), 'hooks');
  assert.equal(surfaceOf('.claude/hooks/dist/decision-gate.mjs'), 'hooks');
  assert.equal(surfaceOf('.claude/rules-ondemand/seat-role.md'), 'rules');
  assert.equal(surfaceOf('.claude/skills/x/SKILL.md'), 'skills');
  assert.equal(surfaceOf('.claude/agents/critic.md'), 'agents');
  assert.equal(surfaceOf('apps/agentic-os/src/a.ts'), 'app');
  assert.equal(surfaceOf('.github/workflows/ccv3-checks.yml'), 'ci');
  assert.equal(surfaceOf('docs/coordination/standard.md'), 'docs');
  assert.equal(surfaceOf('review-router.config.json'), 'config');
});

test('L3: a band that is not the facts band fails, in the band field or in the Risk line', () => {
  assert.deepEqual(failsOf(goodCard({ band: 'LOW' })), ['L3']);
  assert.deepEqual(failsOf(goodCard({ risk: { band: 'MID', score: 1 } })), ['L3']);
});

test('L4: each count must be the source number', () => {
  const c = (counts) => goodCard({ counts: { ...goodCard().counts, ...counts } });
  assert.deepEqual(failsOf(c({ files: 4 })), ['L4'], 'files');
  assert.deepEqual(failsOf(c({ plus: 73 })), ['L4'], 'plus');
  assert.deepEqual(failsOf(c({ minus: 5 })), ['L4'], 'minus');
  assert.deepEqual(failsOf(c({ tests: { run: 12, pass: 11, fail: 1 } })), ['L4'], 'tests');
  assert.deepEqual(failsOf(c({ checks: { total: 8, green: 7 } })), ['L4'], 'checks');
});

test('L4b: a card with no test counts passes only when the source has none; made-up or dropped counts fail', () => {
  const none = goodCard({ counts: { ...goodCard().counts, tests: null } });
  assert.deepEqual(failsOf(none, facts({ tests: null })), [], 'none on both sides');
  assert.deepEqual(failsOf(goodCard(), facts({ tests: null })), ['L4'], 'made up');
  assert.deepEqual(failsOf(none), ['L4'], 'dropped');
});

test('L5: a head that is not the PR head fails, also a short sha', () => {
  assert.deepEqual(failsOf(goodCard({ head: 'b'.repeat(40) })), ['L5']);
  assert.deepEqual(failsOf(goodCard({ head: HEAD.slice(0, 7) })), ['L5']);
});

test('L6: an empty Rollback or Not checked line fails', () => {
  assert.deepEqual(failsOf(goodCard({ rollback: '' })), ['L6']);
  assert.deepEqual(failsOf(goodCard({ notChecked: '   ' })), ['L6']);
});

test('L7: 150 words or more fails; one word less passes', () => {
  assert.equal(MAX_WORDS, 150);
  const base = cardText(goodCard()).split(/\s+/).filter(Boolean).length;
  const filler = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  assert.deepEqual(failsOf(goodCard({ effect: `${goodCard().effect} ${filler(MAX_WORDS - base)}` })), ['L7'], 'exactly 150');
  assert.deepEqual(failsOf(goodCard({ effect: `${goodCard().effect} ${filler(MAX_WORDS - base - 1)}` })), [], '149');
});

test('L8: a HIGH or CRITICAL card with a Recommended option fails; a LOW card may have one', () => {
  const rec = [{ label: 'Approve and merge (Recommended)' }, { label: 'Hold' }];
  assert.deepEqual(failsOf(goodCard({ options: rec })), ['L8']);
  assert.deepEqual(failsOf(goodCard({ band: 'CRITICAL', risk: { band: 'CRITICAL' }, options: rec }), facts({ band: 'CRITICAL' })), ['L8']);
  const low = facts({ band: 'LOW' });
  assert.deepEqual(failsOf(goodCard({ band: 'LOW', risk: { band: 'LOW' }, options: rec }), low), []);
});

test('L8b: a card with a critical file below HIGH may not have a Recommended option', () => {
  const rec = [{ label: 'Approve and merge (Recommended)' }, { label: 'Hold' }];
  assert.deepEqual(failsOf(goodCard({ band: 'ELEVATED', risk: { band: 'ELEVATED' }, options: rec }), facts({ band: 'ELEVATED', critical: true })), ['L8']);
});

test('L-text: the text of a card names the file, line, check and test counts', () => {
  assert.match(cardText(goodCard()), /3 files, \+72 -6\. 8 of 8 checks are green\. 12 of 12 tests pass\./);
  assert.doesNotMatch(cardText(goodCard({ counts: { ...goodCard().counts, tests: null } })), /tests pass/);
});

test('L9: a listed id in the card text fails, and the fail names a count, never the id', () => {
  const card = goodCard({ does: 'It is the same change as pull/987654321 for you.' });
  const r = lintCard({ card, facts: facts() });
  assert.deepEqual(r.fails.map((x) => x.rule), ['L9']);
  assert.ok(!JSON.stringify(r).includes('987654321'), 'the lint output never prints the id');
});

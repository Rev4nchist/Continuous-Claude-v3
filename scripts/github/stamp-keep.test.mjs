// Tests for lib/stamp-keep.mjs (card prepr-stamp-disjoint-merge): a pre-pr stamp and the review pick and Land tap of a card survive a merge of
// fork/main when the merged main commits touch none of the card's files and select none of the gates the stamp ran. Any overlap still voids.
// Run: node --test scripts/github/stamp-keep.test.mjs
// Each repo test builds a real throwaway git repo (main, refs/remotes/fork/main, a card branch, a real merge). No network, no live store.
//
// How the unit can fail, and the test that catches it:
//   a merge that brings in no overlapping file voids the stamp (the old behaviour)                  -> SK1, SK6
//   main touches a file of the card, and the stamp is kept                                           -> SK2
//   main touches a file that selects a gate the stamp ran, and the stamp is kept                     -> SK3, SK4
//   main touches an input of the always gate (context-budget), and the stamp is kept                 -> SK5
//   a card commit sits between the stamp head and the merge, and the stamp is kept                   -> SK7
//   the stamp is too old or its body hash changed, and the stamp is kept                             -> SK8
//   the merged second parent is not on fork/main, and the stamp is kept                              -> SK12
//   the carry misses the stamp or a tap, writes one of them only, or carries a row it must not       -> SK9, SK10, SK11
//
// Change that breaks each row (the mutation check):
//   SK1, SK6 stampKeep returns ok:false for any merge; SK2 the card-file test is removed; SK3 and SK4 the gate overlap test is removed;
//   SK5 the context-budget input test is removed; SK7 the merge chain test is removed; SK8 the age or body test is removed;
//   SK12 the fork/main ancestor test is removed; SK9 to SK11 decisionCarry or carryStamp is left empty, or carries every step.
// The rows are in seven files (card stamp-keep-test-speed): stamp-keep.test.mjs (SK1 to SK8, SK12 to SK14, SK69) and stamp-keep-{carry,floor-a,floor-b,guards,counsel,rollback}.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatesFor, CARD_FILE, BASE_TEXT, git, commit, scenario, keep, cardEdit, carry } from './stamp-keep-fixture.mjs';

test('SK1: a merge of main that touches no card file and selects no stamp gate keeps the stamp', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const r = await keep(s);
  assert.equal(r.ok, true, r.why);
});

test('SK2: main touches a card file (a different part of it, so the merge is clean): the stamp is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { [CARD_FILE]: BASE_TEXT.replace('last line', 'main last line') } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /card file|card-file\.mjs/i);
});

test('SK3: main touches a file that selects a gate the stamp ran (a github test file): the stamp is voided and the reason names the gate', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'scripts/github/other.test.mjs': 'export {};\n' } });
  assert.ok(s.stamp.results.some((x) => x.step === 'gate:github-tests'), 'the stamp ran github-tests');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /github-tests/);
});

// CodeRabbit round 1 on PR 1081, stamp-keep.mjs:286: `gatesFor(main files)` drops opc-pytest when main touches no OPC test file, so the stamp-gate check alone would keep a stamp that ran
// opc-pytest across a main change to OPC code. The card claims "main selects no gate the stamp ran". These rows run the real gate table and pin the outcome, whichever gate does the voiding.
const OPC_TEST = { 'opc/tests/unit/test_widget.py': 'def test_widget():\n    assert True\n' };
test('SK69: the stamp ran opc-pytest; main changes OPC production code, a non-code OPC file or an OPC test: the stamp is voided each time (CodeRabbit 286)', async () => {
  for (const [name, mainEdits] of [
    ['production code', { 'opc/scripts/core/widget.py': 'x = 1\n' }],
    ['a non-code OPC file', { 'opc/pyproject.toml': '[project]\nname = "opc"\n' }],
    ['an OPC test file', { 'opc/tests/unit/test_other.py': 'def test_other():\n    assert True\n' }],
  ]) {
    const s = scenario({ cardEdits: { ...cardEdit, ...OPC_TEST }, mainEdits });
    assert.ok(s.stamp.results.some((x) => x.step === 'gate:opc-pytest'), `${name}: the stamp ran opc-pytest`);
    const r = await keep(s);
    assert.equal(r.ok, false, `${name}: a main change under opc/ must void a stamp that ran opc-pytest`);
    assert.match(r.why, /main selects a gate the stamp ran: .*opc-/, name);
  }
});

test('SK69b: the same stamp, main changes only a doc: the stamp is kept, so the opc rule does not turn the carry off', async () => {
  const s = scenario({ cardEdits: { ...cardEdit, ...OPC_TEST }, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  assert.ok(s.stamp.results.some((x) => x.step === 'gate:opc-pytest'), 'the stamp ran opc-pytest');
  const r = await keep(s);
  assert.equal(r.ok, true, r.why);
});

test('SK4: the card changed a hook source file and main changes another one: the hooks gates overlap and the stamp is voided', async () => {
  const s = scenario({ cardEdits: { '.claude/hooks/src/card-hook.ts': 'export const a = 1;\n' }, mainEdits: { '.claude/hooks/src/other-hook.ts': 'export const b = 2;\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /hooks/);
});

test('SK5: main touches an always-loaded rule file (an input of the context-budget gate): the stamp is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { '.claude/rules-src/new-rule.md': 'a rule\n' } });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /context-budget|rules-src/);
});

test('SK6: main touches only a path no surface owns: the stamp is kept', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'misc/unowned.txt': 'nothing owns this\n' } });
  const r = await keep(s);
  assert.equal(r.ok, true, r.why);
});

test('SK7: a card commit sits between the stamp head and the merge: the stamp is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, between: true });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /merge|commit/i);
});

test('SK8: a stamp older than 24 hours, or with another body hash, is voided', async () => {
  const old = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, at: new Date(Date.now() - 25 * 3600 * 1000).toISOString() });
  const a = await keep(old);
  assert.equal(a.ok, false);
  assert.match(a.why, /24 hours|older/i);
  const fresh = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' } });
  const b = await keep(fresh, { bodySha: 'c'.repeat(64) });
  assert.equal(b.ok, false);
  assert.match(b.why, /body/i);
});

test('SK12: a merge whose second parent is not on fork/main is voided', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: {}, sideParent: true });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /fork\/main/);
});

test('SK13: an evil merge (an edit that neither parent has) is not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: { 'docs/notes/x.md': 'a note\n' }, evil: true });
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /merge-tree|hand edit|neither parent/i);
});

test('SK14: the local fork/main ref lies (it points at a side commit; the bare remote does not): not ok', async () => {
  const s = scenario({ cardEdits: cardEdit, mainEdits: {}, sideParent: true, fakeFork: true });
  assert.equal(git(s.dir, 'rev-parse', 'refs/remotes/fork/main') !== git(s.dir, 'ls-remote', 'fork', 'refs/heads/main').split('\t')[0], true, 'the lie is set up');
  const r = await keep(s);
  assert.equal(r.ok, false);
  assert.match(r.why, /ls-remote|remote main|fork\/main/i);
});

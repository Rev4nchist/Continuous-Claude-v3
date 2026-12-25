// A change of a guard source runs github-tests (card small-fixes-failed-runs).
// Run: node --test scripts/github/pre-pr-guard-surface.test.mjs
// Why: scripts/github/pre-pr.cases.mjs runs the built guards inside github-tests. Without this row a guard card passed pre-pr and failed CI.
// Failure modes:
//   GS1 a guard source, the shared reader or a built guard does not select github-tests
//   GS2 every hook source selects it, so each hook card pays up to 45 minutes
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gatesFor } from './pre-pr.mjs';

const idsFor = (file) => gatesFor([file]).map((g) => g.id);

test('GS1: each guard source and built guard runs github-tests', () => {
  for (const file of ['.claude/hooks/src/decision-gate.ts', '.claude/hooks/src/pre-pr-gate.ts', '.claude/hooks/src/shared/create-reader.ts',
    '.claude/hooks/dist/decision-gate.mjs', '.claude/hooks/dist/pre-pr-gate.mjs']) {
    assert.ok(idsFor(file).includes('github-tests'), `${file} does not run github-tests: ${idsFor(file).join(', ')}`);
  }
});

test('GS2: another hook source does not run github-tests', () => {
  assert.ok(!idsFor('.claude/hooks/src/rule-router.ts').includes('github-tests'));
});

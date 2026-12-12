// The repo-shape ratchet runs in CI and in pre-pr, and the bot prompts no longer hold its rules (card llm-rules-to-semgrep).
// Run: node --test scripts/ratchets/ccv3-checks-repo-shape.test.mjs
// Failure modes:
//   RS1 repo-shape has no CI step, or its unit test has none (gate coverage then fails or the rule never runs)
//   RS2 pre-pr does not run repo-shape for a file it reads
//   RS3 a moved sentence still stands in a bot prompt (two sources of truth: the prompt drifts from the rule)
//   RS4 a moved rule has no enforcer left (rule file or ratchet missing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gatesFor } from '../github/pre-pr.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const workflow = read('.github/workflows/ccv3-checks.yml');
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'));
const job = (name) => {
  const from = jobs.indexOf(`\n  ${name}:\n`);
  const next = jobs.slice(from + 3).search(/^ {2}[\w-]+:$/m);
  return next < 0 ? jobs.slice(from) : jobs.slice(from, from + 3 + next);
};
const ids = (gates) => gates.map((g) => g.id);

// The text of one step of a job: from its "- name:" line to the next step.
const step = (jobText, title) => {
  const from = jobText.indexOf(`- name: ${title}`);
  assert.ok(from >= 0, `no step "${title}"`);
  const rest = jobText.slice(from + 4);
  const next = rest.search(/^ {6}(- name:|#)/m);
  return next < 0 ? jobText.slice(from) : jobText.slice(from, from + 4 + next);
};
const live = (text, command) => text.split('\n').some((l) => !l.trim().startsWith('#') && l.includes(command));

test('RS1: the ratchets job runs repo-shape and its unit test, with no way to pass on failure', () => {
  const ratchets = job('ratchets');
  const shape = step(ratchets, 'repo shape');
  assert.ok(live(shape, 'node scripts/ratchets/repo-shape.mjs'), 'the repo-shape step does not run the ratchet (or only in a comment)');
  assert.ok(shape.includes('"${base[@]}"'), 'the step does not pass the base baseline to the ratchet');
  assert.ok(shape.includes('scripts/ratchets/repo-shape-baseline.json'), 'the step does not read the base copy of the baseline');
  assert.ok(shape.includes('exit 1'), 'a pull request that cannot read its base commit does not fail');
  for (const text of [shape, step(ratchets, 'repo-shape unit tests')]) {
    assert.ok(!/\|\|\s*true|continue-on-error|set \+e/.test(text), 'a step can pass on failure');
  }
  const tests = step(ratchets, 'repo-shape unit tests');
  assert.ok(live(tests, 'scripts/ratchets/repo-shape.test.mjs'), 'the ratchets job does not run the repo-shape unit test');
  assert.ok(live(tests, 'scripts/ratchets/ccv3-checks-repo-shape.test.mjs'), 'the ratchets job does not run this wiring test');
});

test('RS2: pre-pr runs repo-shape for each file the ratchet reads', () => {
  for (const file of [
    '.claude/settings.json.template',
    '.claude/settings.json',
    '.claude/rules/x.md',
    '.claude/hooks/src/lane-context.ts',
    'scripts/ratchets/repo-shape.mjs',
    'scripts/ratchets/repo-shape-baseline.json',
  ]) assert.ok(ids(gatesFor([file], ROOT)).includes('repo-shape'), `no repo-shape gate for ${file}`);
  assert.ok(!ids(gatesFor(['docs/x.md'], ROOT)).includes('repo-shape'), 'repo-shape runs for a docs file it does not read');
});

test('RS3: the moved sentences are gone from both bot configs', () => {
  const cr = read('.coderabbit.yaml');
  for (const gone of [
    'child_process never uses shell: true',
    'Detached children use .claude/hooks/src/lib/spawn-hidden.ts',
    'A new hook appears in .claude/settings.json.template',
    'Never add a paid-usage or API-key flag to a',
  ]) assert.ok(!cr.includes(gone), `.coderabbit.yaml still holds: ${gone}`);
  const greptile = JSON.parse(read('.greptile/config.json'));
  const idsLeft = (greptile.rules || []).map((r) => r.id);
  for (const gone of ['settings-template', 'no-rules-dir']) assert.ok(!idsLeft.includes(gone), `.greptile/config.json still has rule ${gone}`);
});

test('RS4: each moved rule has its enforcer in the tree', () => {
  for (const rel of [
    'scripts/ratchets/semgrep-ccv3/ccv3-shell-option.yml',
    'scripts/ratchets/semgrep-ccv3/ccv3-detached-spawn.yml',
    'scripts/ratchets/semgrep-ccv3/ccv3-coderabbit-paid-flag.yml',
    'scripts/ratchets/repo-shape.mjs',
    'scripts/ratchets/repo-shape-baseline.json',
  ]) assert.ok(existsSync(path.join(ROOT, rel)), `missing ${rel}`);
});

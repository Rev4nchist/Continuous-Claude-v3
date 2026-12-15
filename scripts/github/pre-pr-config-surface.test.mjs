// The pre-pr config surface runs gates (card guards-wire-ci).
// Run: node --test scripts/github/pre-pr-config-surface.test.mjs
// Failure modes:
//   CS1 the surface has no gate, so a bot-config edit is only a NOTE
//   CS2 an input of a gate is not in the globs, so editing it runs nothing
//   CS3 the gate's command passes on a planted skip-list drift (a vacuous gate)
//   CS4 the registry file, which no gate checks, loses its "check it by hand" NOTE
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gatesFor, manualNotes } from './pre-pr.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATES = ['review-skip-sync', 'router-config-keys'];
const idsFor = (file) => gatesFor([file]).map((g) => g.id);

test('CS1 + CS2: every input of the two config gates runs both gates', () => {
  for (const file of ['.coderabbit.yaml', '.greptile/config.json', 'REVIEW.md', 'review-router.config.json']) {
    const ids = idsFor(file);
    for (const id of GATES) assert.ok(ids.includes(id), `${file} does not run ${id}: ${ids.join(', ')}`);
  }
});

test('CS3: the skip-list gate fails on a planted drift and passes on the repo copy', () => {
  const gate = gatesFor(['REVIEW.md']).find((g) => g.id === 'review-skip-sync');
  assert.ok(gate, 'no review-skip-sync gate');
  const dir = mkdtempSync(path.join(tmpdir(), 'config-surface-'));
  try {
    // The script imports from scripts/ratchets/lib, so the whole folder goes along.
    for (const rel of ['REVIEW.md', '.coderabbit.yaml', '.greptile/config.json', 'scripts/ratchets']) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      cpSync(path.join(ROOT, rel), path.join(dir, rel), { recursive: true });
    }
    const run = () => spawnSync(process.execPath, gate.args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(run().status, 0, run().stderr);
    const file = path.join(dir, '.greptile', 'config.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...config, ignorePatterns: `${config.ignorePatterns}\nplanted/**` }));
    assert.equal(run().status, 1, 'a planted extra skip glob must fail the gate');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CS4: the project registry still asks for a check by hand', () => {
  const notes = manualNotes(['.claude/project-registry.json']);
  assert.ok(notes.some((n) => /by hand/.test(n.detail)), JSON.stringify(notes));
  assert.ok(!manualNotes(['.coderabbit.yaml']).some((n) => /by hand/.test(n.detail)), 'a gated config file needs no by-hand note');
});

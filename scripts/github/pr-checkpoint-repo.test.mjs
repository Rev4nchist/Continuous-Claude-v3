// Tests for the repo of pr-checkpoint.mjs --apply (card decision-gate-origin-repo-aware, part 2).
// Run: node --test scripts/github/pr-checkpoint-repo.test.mjs
//
// Found on the factory-transfer-e2e scratch PR 2 (2026-12-09): every gh call of the engine names DEFAULT_REPO (REPO_ARGS), so an app PR
// (Rev4nchist/factory-scratch-check) cannot go out of draft with Dave's no-review tap. With --repo <owner/name> the engine names that repo
// instead. No --repo keeps today's behaviour byte for byte. The ready LOCK (a raw `gh pr ready` is refused) is not touched here.
//
// How it can fail, one row each:
//   R1 applyPathway ignores `repo` and still names DEFAULT_REPO in a gh call
//   R2 no repo changes the default: a gh call stops naming DEFAULT_REPO (control, green today)
//   R3 a repo that is not owner/name reaches gh (option injection, a path, a flag)
//   R4 the CLI refuses --repo as a stray flag, or drops it before the gh calls
//   R5 the CLI without --repo stops naming DEFAULT_REPO (control, green today)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { applyPathway } from './pr-checkpoint.mjs';
import { DEFAULT_REPO } from './review-router.mjs';

registerTempCleanup();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE = path.join(HERE, 'pr-checkpoint.mjs');
const HEAD = 'a'.repeat(40);
const APP = 'rev4nchist/factory-scratch-check';
const RECORD = { head: HEAD, pathway: 'none', label: 'review:none' };

/** A fake gh: records each call; `pr view` answers a draft at HEAD with no labels. */
function fakeGh() {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'pr' && args[1] === 'view') return { status: 0, stdout: JSON.stringify({ isDraft: true, headRefOid: HEAD, labels: [] }), stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  return { gh, calls };
}
const repoOf = (args) => { const i = args.indexOf('-R'); return i < 0 ? null : args[i + 1]; };

test('R1: applyPathway with repo names that repo in every gh call (view, edit, comment, ready)', () => {
  const { gh, calls } = fakeGh();
  const r = applyPathway({ pr: 2, record: RECORD, gh, repo: APP });
  assert.deepEqual(r, { ok: true });
  assert.equal(calls.length, 4, JSON.stringify(calls));
  assert.deepEqual(calls.map(repoOf), [APP, APP, APP, APP]);
});

test('R2: applyPathway with no repo names DEFAULT_REPO in every gh call (control)', () => {
  const { gh, calls } = fakeGh();
  assert.deepEqual(applyPathway({ pr: 2, record: RECORD, gh }), { ok: true });
  assert.deepEqual(calls.map(repoOf), [DEFAULT_REPO, DEFAULT_REPO, DEFAULT_REPO, DEFAULT_REPO]);
});

for (const bad of ['not a repo', '--repo', 'a/b/c', '-R', '../x', 'owner/', '/name', '']) {
  test(`R3: a repo of ${JSON.stringify(bad)} is refused before any gh call`, () => {
    const { gh, calls } = fakeGh();
    const r = applyPathway({ pr: 2, record: RECORD, gh, repo: bad });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.match(r.error, /repo/i);
    assert.equal(calls.length, 0, 'no gh call');
  });
}

/** The engine CLI with a fake gh script (PR_CHECKPOINT_GH) that logs its argv, and a state dir holding the pathway record. */
function cli(extra) {
  const dir = makeTempDir('pr-checkpoint-repo-');
  const state = path.join(dir, 'state');
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, 'pathway.json'), JSON.stringify(RECORD));
  const log = path.join(dir, 'gh.log');
  const script = path.join(dir, 'fake-gh.mjs');
  writeFileSync(script, [
    "import fs from 'node:fs';",
    'const a = process.argv.slice(2);',
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');`,
    `if (a[0] === 'pr' && a[1] === 'view') console.log(JSON.stringify({ isDraft: true, headRefOid: ${JSON.stringify(HEAD)}, labels: [] }));`,
  ].join('\n'));
  const r = spawnSync(process.execPath, [ENGINE, '--apply', '2', '--state-dir', state, ...extra], { encoding: 'utf8', env: { ...process.env, PR_CHECKPOINT_GH: script }, timeout: 60_000 });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { status: r.status, out: `${r.stdout}${r.stderr}`, calls };
}

test('R4: the CLI --apply 2 --repo <owner/name> names that repo in every gh call and exits 0', () => {
  const r = cli(['--repo', APP]);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.calls.length, 4, JSON.stringify(r.calls));
  assert.deepEqual(r.calls.map(repoOf), [APP, APP, APP, APP]);
});

test('R5: the CLI --apply 2 with no --repo names DEFAULT_REPO in every gh call (control)', () => {
  const r = cli([]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.calls.map(repoOf), [DEFAULT_REPO, DEFAULT_REPO, DEFAULT_REPO, DEFAULT_REPO]);
});

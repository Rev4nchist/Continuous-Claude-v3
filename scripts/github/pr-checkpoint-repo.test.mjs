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

// ---- part 2d: the facts read names the repo too (seat ruling 12-09: fold the engine facts call into this card) ------------------------
// F1 readPrView with a repo names it in the pinned PR lookup   F2 no repo keeps DEFAULT_REPO (control)
// F3 the fork-aware fallback accepts a PR url of the chosen repo, and only of it
// F4 openDraft names the chosen repo (the probe gate)           F5 the capacity read lists the comments of the chosen repo
// F6 --repo is accepted with --json and --confirm, still checked as owner/name, still refused alone
import * as engine from './pr-checkpoint.mjs';
import { capacityFact } from './lib/capacity-fact.mjs';

/** A fake gh script (PR_CHECKPOINT_GH) that logs argv. A call with -R and a branch name fails when `pinnedFails`; a bare `pr view` answers `url`. */
function ghScript({ pinnedFails = false, url = '' } = {}) {
  const dir = makeTempDir('pr-checkpoint-facts-');
  const log = path.join(dir, 'gh.log');
  const script = path.join(dir, 'fake-gh.mjs');
  writeFileSync(script, [
    "import fs from 'node:fs';",
    'const a = process.argv.slice(2);',
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');`,
    `if (a[0] === 'pr' && a[1] === 'view' && a.includes('-R') && ${pinnedFails} && a[2] !== '7') process.exit(1);`,
    `if (a[0] === 'pr' && a[1] === 'view') console.log(JSON.stringify({ labels: [], number: 7, author: { login: 'x' }, url: ${JSON.stringify(url)}, state: 'OPEN', isDraft: true }));`,
  ].join('\n'));
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { script, calls };
}
const withGh = (script, fn) => {
  const before = process.env.PR_CHECKPOINT_GH;
  process.env.PR_CHECKPOINT_GH = script;
  try { return fn(); } finally { if (before === undefined) delete process.env.PR_CHECKPOINT_GH; else process.env.PR_CHECKPOINT_GH = before; }
};

test('F1: readPrView with a repo names that repo in the pinned lookup', () => {
  const g = ghScript();
  withGh(g.script, () => engine.readPrView(APP, () => 'card/x'));
  assert.deepEqual(g.calls().map(repoOf), [APP]);
});

test('F2: readPrView with no repo names DEFAULT_REPO (control)', () => {
  const g = ghScript();
  withGh(g.script, () => engine.readPrView(undefined, () => 'card/x'));
  assert.deepEqual(g.calls().map(repoOf), [DEFAULT_REPO]);
});

test('F3: the fallback view accepts a PR url of the chosen repo, and a url of another repo is refused', () => {
  const ok = ghScript({ pinnedFails: true, url: `https://github.com/${APP}/pull/7` });
  const mine = withGh(ok.script, () => engine.readPrView(APP, () => 'card/x'));
  assert.equal(mine.number, 7, JSON.stringify(mine));
  const other = ghScript({ pinnedFails: true, url: `https://github.com/${APP}/pull/7` });
  const none = withGh(other.script, () => engine.readPrView(undefined, () => 'card/x'));
  assert.equal(none.number, null, 'an app PR url is not accepted for the default repo');
});

// CLI run 1 finding (pr-checkpoint.mjs:772): the repo is typed in any letter case, GitHub returns the canonical case. The compare ignores case but keeps the owner/name boundary.
test('F3b: the fallback view compares the repo case-insensitively and still refuses another repo', () => {
  const lower = APP.toLowerCase();
  const canon = ghScript({ pinnedFails: true, url: 'https://github.com/Rev4nchist/Factory-Scratch-Check/pull/7' });
  const got = withGh(canon.script, () => engine.readPrView(lower, () => 'card/x'));
  assert.equal(got.number, 7, 'a lowercase --repo reads the canonical-case url: ' + JSON.stringify(got));
  const prefix = ghScript({ pinnedFails: true, url: `https://github.com/${lower}-other/pull/7` });
  const none = withGh(prefix.script, () => engine.readPrView(lower, () => 'card/x'));
  assert.equal(none.number, null, 'a longer repo name with the same prefix is another repo');
});

test('F4: openDraft names the chosen repo; no repo names DEFAULT_REPO', () => {
  const a = ghScript();
  assert.equal(withGh(a.script, () => engine.openDraft(7, APP)), true);
  assert.deepEqual(a.calls().map(repoOf), [APP]);
  const d = ghScript();
  withGh(d.script, () => engine.openDraft(7));
  assert.deepEqual(d.calls().map(repoOf), [DEFAULT_REPO]);
});

test('F5: the capacity read lists the comments of the chosen repo; no repo lists DEFAULT_REPO', () => {
  const seen = [];
  const gh = (args) => { seen.push(args.find((a) => a.startsWith('repos/'))); return { status: 0, stdout: '[[]]', stderr: '' }; };
  const base = { now: new Date().toISOString(), pr: 7, dependabot: false, policy: {}, probe: false, root: makeTempDir('pr-checkpoint-cap-') };
  capacityFact({ ...base, repo: APP }, { gh });
  capacityFact(base, { gh });
  assert.match(seen[0] ?? '', new RegExp(`^repos/${APP}/issues/7/comments`));
  assert.match(seen[seen.length - 1] ?? '', new RegExp(`^repos/${DEFAULT_REPO}/issues/7/comments`));
});

test('F6: --repo is accepted with --json and --confirm, checked as owner/name, and refused alone', () => {
  assert.equal(engine.usageProblem({ '--json': true, '--repo': APP }), null);
  assert.equal(engine.usageProblem({ '--confirm': 'none', '--by': 'dave', '--body': 'b.md', '--repo': APP }), null);
  assert.match(String(engine.usageProblem({ '--json': true, '--repo': 'not a repo' })), /owner\/name/);
  assert.match(String(engine.usageProblem({ '--repo': APP })), /--repo needs/);
});

// Card pr-checkpoint-app-repo-ledger (item e): the text plan reads the PR view by branch name, so an app checkout names its repo there too.
test('APE2: --repo is a text-mode flag, and a bad repo is still refused there', async () => {
  const { usageProblem } = await import('./pr-checkpoint.mjs');
  assert.equal(usageProblem({ '--repo': 'Rev4nchist/factory-scratch-check' }), null);
  assert.equal(usageProblem({ '--repo': '../x' }), '--repo needs an owner/name');
});

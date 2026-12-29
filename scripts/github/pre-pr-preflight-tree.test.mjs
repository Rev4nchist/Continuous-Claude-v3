/**
 * The whole-tree checks of the preflight (card faster-test-runs, PR 1). A full run failed after many minutes on checks that take seconds.
 * lib/tree-checks.mjs returns one gate for each check; the real runGate of pre-pr.mjs runs them here against stand-in scripts.
 *
 * Failure modes, one row each:
 *   a check that pre-pr never ran in the preflight stays out, or its exit 1 reads as a pass       -> PT1
 *   a check that the change set already runs as a cheap gate runs a second time                    -> PT2
 *   a repository without these scripts (an app repository) gets a result or a FAIL                 -> PT3
 *   the gate-table rows run every case of the four shard files, or miss a failing S row            -> PT4
 *   a renamed or moved script drops out of the list with no sign                                   -> PT5
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { defaultExecAsync, makeGit, runGate, runPreflight } from './pre-pr.mjs';
import { TREE_CHECKS, treeCheckGates } from './lib/tree-checks.mjs';

registerTempCleanup();
delete process.env.NODE_TEST_CONTEXT; // a `node --test` gate inside a test run would report to the parent and exit 0
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const treeWith = (files) => {
  const root = makeTempDir('tree-checks-');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
};
const run = async (root, gate) => (await runGate(gate, { root, exec: defaultExecAsync, git: makeGit(root) })).status;
const NEVER_RUN = ['scripts/hook-manifest-check.mjs', 'scripts/hooks/hook-coverage-ratchet.mjs', 'scripts/github/ship-ask-texts.test.mjs', 'scripts/github/pre-pr-shard-1.test.mjs'];

test('PT1: each of the checks that no preflight ran gives a gate, and its exit 1 is a FAIL', async () => {
  for (const script of NEVER_RUN) {
    const bad = script.endsWith('.test.mjs') ? "import { test } from 'node:test';\ntest('S1: broken', () => { throw new Error('broken'); });\n" : 'process.exit(1);\n';
    const root = treeWith({ [script]: bad });
    const gates = treeCheckGates({ root, planned: [] });
    assert.deepEqual(gates.map((g) => g.args.includes(script)), [true], script);
    assert.equal(await run(root, gates[0]), 'FAIL', script);
  }
});

test('PT2: a check that the change set already runs is not added', () => {
  const root = treeWith({ 'scripts/ratchets/repo-shape.mjs': '', 'scripts/ratchets/review-skip-sync.mjs': '' });
  const planned = [{ id: 'repo-shape', cmd: 'node', args: ['scripts/ratchets/repo-shape.mjs'] }];
  assert.deepEqual(treeCheckGates({ root, planned }).map((g) => g.args[0]), ['scripts/ratchets/review-skip-sync.mjs']);
});

test('PT3: a repository without the scripts gets no gate', () => {
  assert.deepEqual(treeCheckGates({ root: treeWith({ 'src/app.ts': '' }), planned: [] }), []);
});

test('PT4: the gate-table gate runs the S rows of the shard files that exist, and no other case', async () => {
  const rows = (s) => `import { test } from 'node:test';\ntest('S1: a row of the gate table', () => { ${s} });\ntest('X1: another case', () => { throw new Error('not a table row'); });\n`;
  for (const [body, want] of [['', 'PASS'], ["throw new Error('broken row');", 'FAIL']]) {
    const root = treeWith({ 'scripts/github/pre-pr-shard-2.test.mjs': rows(body) });
    const gates = treeCheckGates({ root, planned: [] });
    assert.equal(gates.length, 1);
    assert.equal(await run(root, gates[0]), want);
  }
});

test('PT5: every listed script is in this repository', () => {
  const scripts = TREE_CHECKS.flatMap((c) => c.scripts);
  assert.equal(TREE_CHECKS.length, 14);
  assert.deepEqual(scripts.filter((s) => !existsSync(path.join(ROOT, s))), []);
});

/** A branch with a docs change only, on a main that holds a whole-tree check which fails. */
function repoWithBrokenCheck() {
  // The empty context-budget guard: a .md change plans that cheap gate, and without the file it fails before the whole-tree check.
  const root = treeWith({ 'scripts/rules/context-budget-guard.mjs': '', 'scripts/ratchets/repo-shape.mjs': 'process.exit(1);\n', '.gitignore': '.claude/cache/\n', 'REVIEW.md': readFileSync(path.join(ROOT, 'REVIEW.md'), 'utf8') });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'base'); git('checkout', '-q', '-b', 'feat/x');
  writeFileSync(path.join(root, 'notes.md'), 'x\n'); git('add', '.'); git('commit', '-q', '-m', 'work'); git('commit', '-q', '--allow-empty', '-m', 'green');
  const body = `## Evidence\n\nProof type: harness\n\nRED: \`x\` @ ${git('rev-parse', 'HEAD~1')}\n\`\`\`text\nred\n\`\`\`\n\nGREEN: \`x\` @ ${git('rev-parse', 'HEAD')}\n\`\`\`text\ngreen\n\`\`\`\n`;
  return { root, body };
}
const preflightOf = ({ root, body }) => runPreflight({
  root, bodyText: body, config: JSON.parse(readFileSync(path.join(ROOT, 'review-router.config.json'), 'utf8')), fetch: () => null, skipCr: true,
  summaryCheck: () => ({ result: { step: 'summary', status: 'PASS', detail: 'stub', notes: [] } }),
  envCheck: ({ gates }) => ({ fail: null, others: [], note: null, blocked: new Set(), gates }),
});
const treeRow = (pf) => pf.results.find((r) => r.step === 'gate:tree-repo-shape');

test('PT6: the preflight runs a whole-tree check that the change does not touch, and its failure fails the preflight', async () => {
  const pf = await preflightOf(repoWithBrokenCheck());
  assert.equal(treeRow(pf)?.status, 'FAIL', pf.lines.join('\n'));
  assert.equal(pf.ok, false);
});

test('PT7: after an earlier FAIL the whole-tree check is skipped', async () => {
  const pf = await preflightOf({ ...repoWithBrokenCheck(), body: '' });
  assert.equal(treeRow(pf)?.status, 'SKIP', pf.lines.join('\n'));
  assert.match(treeRow(pf).detail, /evidence failed/);
});

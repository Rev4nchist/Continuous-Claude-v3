/**
 * The cheap whole-tree checks of the online "ratchets" job, for the preflight (card faster-test-runs). A full run failed after many minutes on
 * checks that take seconds. The preflight runs them on the whole tree, whatever the change set touches.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

const node = (id, script, ...extra) => ({ id, scripts: [script], args: (scripts) => [...scripts, ...extra] });

export const TREE_CHECKS = [
  node('context-budget', 'scripts/rules/context-budget-guard.mjs', '--repo'),
  node('audit-skills', 'scripts/skills/audit-skills.mjs'),
  node('agent-model-drift', 'scripts/check-agent-model-drift.mjs', '.'),
  node('agent-body', 'scripts/agents/check-agent-body.mjs'),
  node('hook-manifest', 'scripts/hook-manifest-check.mjs', '--repo'),
  node('hook-coverage', 'scripts/hooks/hook-coverage-ratchet.mjs'),
  node('review-skip-sync', 'scripts/ratchets/review-skip-sync.mjs'),
  node('repo-shape', 'scripts/ratchets/repo-shape.mjs'),
  node('hook-contract', 'scripts/ratchets/hook-contract-template.mjs'),
  node('liveness-predicate', 'scripts/coordination/liveness-predicate-guard.mjs'),
  node('lane-path', 'scripts/coordination/lane-path-guard.mjs'),
  node('migration-sql', 'apps/agentic-os/scripts/check-migration-sql.mjs'),
  { id: 'ship-ask-texts', scripts: ['scripts/github/ship-ask-texts.test.mjs'], args: (scripts) => ['--test', ...scripts] },
  // The S<n> rows are the gate table of pre-pr.cases.mjs: the four shard files hold every case, and the name pattern takes these rows only.
  { id: 'gate-table', scripts: [1, 2, 3, 4].map((n) => `scripts/github/pre-pr-shard-${n}.test.mjs`), args: (scripts) => ['--test', '--test-concurrency=1', '--test-name-pattern=^S[0-9]+[a-z]?:', ...scripts] },
];

/**
 * One gate for each check that this tree holds and that `planned` (the gates the preflight runs for the change set) does not run already.
 * A tree without a script (an app repository) gets no gate for it.
 */
export function treeCheckGates({ root, planned }) {
  const covered = new Set(planned.flatMap((g) => g.args));
  return TREE_CHECKS.flatMap((check) => {
    const scripts = check.scripts.filter((s) => !covered.has(s) && existsSync(path.join(root, s)));
    return scripts.length ? [{ id: `tree-${check.id}`, cmd: 'node', args: check.args(scripts), cwd: '.', timeoutMs: 5 * 60_000 }] : [];
  });
}

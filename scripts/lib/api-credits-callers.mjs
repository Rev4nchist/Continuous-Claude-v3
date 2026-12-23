#!/usr/bin/env node
// Caller ratchet (card bg-api-seam): spend must not go around api-credits.mjs. Rules, per tracked code file:
// - a CCv3 key name: the seam only. No older caller is excused.
// - the key header or the API host, the SDK or ANTHROPIC_API_KEY: the seam, or a file in that rule's baseline.
// - an import of the ledger (it holds the pool key names): the seam and the reconcile report.
// - createApiCredits: outside the seam and the test files only the exact call createApiCredits({ live: true }) passes.
// Limit: it reads text. A name that is joined from parts at run time passes.
// liveRequest builds a whole request, so only api-credits.mjs, its test and this file may name it.
//
// CLI: node scripts/lib/api-credits-callers.mjs [--root DIR]   exit 0 ok, 1 new caller, 2 the scan cannot run
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KEY_NAMES = 'CCV3_ULTRA_API_KEY|CCV3_MAX_API_KEY';
const ENDPOINT = 'x-api-key|api\\.anthropic\\.com';
const SDK = "@anthropic-ai/sdk|ANTHROPIC_API_KEY|^[[:space:]]*(from|import)[[:space:]]+anthropic([[:space:].]|$)";
// The tap-gated ledger changes: only their CLI and its test may name the module (any import form: import, require, a template literal, a split line).
const CORRECT = 'api-correct';
// delete env.X, del env["X"], Remove-Item Env:X, $env:X = $null, unset X, env -u X, set "X=". A statement that only pops X is a removal (POP_ONLY);
// a pop whose value is kept is a read.
const STRIP = /(\bdel(?:ete)?\s+[\w.\[\]'"]*ANTHROPIC_API_KEY['"]?\]?|Remove-Item\s+(-Path\s+)?['"]?Env:\\?ANTHROPIC_API_KEY|\$env:ANTHROPIC_API_KEY\s*=\s*\$null\b(?!\s*\?\?)|\bunset\s+ANTHROPIC_API_KEY|\s-u\s+ANTHROPIC_API_KEY|\bset\s+"?ANTHROPIC_API_KEY="?(?=\s|$))/gi;
const POP_ONLY = /^\s*[\w.[\]'"]*\.pop\(\s*['"]ANTHROPIC_API_KEY['"][^)]*\)\s*;?\s*(#.*)?$/i;
const LEDGER = 'api-ledger';
const CODE = /\.(mjs|cjs|js|ts|mts|tsx|jsx|py|ps1|psm1|sh|bat|cmd|yml|yaml)$/i;
const SEAM = [
  'scripts/lib/api-credits.mjs', 'scripts/lib/api-ledger.mjs', 'scripts/lib/api-credits-callers.mjs', 'scripts/lib/api-credits.test.mjs',
  'scripts/lib/headless.mjs', 'scripts/lib/headless.test.mjs', 'scripts/lib/api-correct.mjs',
];
// The launcher reads a pool key from Credential Manager. It may name the keys and nothing else: no endpoint, no SDK, no ledger import.
const LAUNCHER = 'scripts/lib/api-credits-launch.ps1';
const BUILDER = 'liveRequest';
const BUILDER_FILES = ['scripts/lib/api-credits.mjs', 'scripts/lib/api-credits.test.mjs', 'scripts/lib/api-credits-callers.mjs'];
export const BASELINE = Object.freeze([
  '.claude/hooks/src/__tests__/guard-log.test.ts', 'opc/scripts/core/rlm_claude_cli_client.py', 'opc/scripts/core/rlm_client.py',
  'opc/tests/test_sdk_truncation.py', 'scripts/billing-probe/agent_sdk_usage_probe.py', 'scripts/rules/rule-router-probe.mjs',
]);

/** The files that named the SDK or ANTHROPIC_API_KEY on 2026-12-11: mostly key strips and their tests. */
const SDK_BASELINE = Object.freeze([
  '.claude/runtime/generate_test_params.py',
  '.claude/scripts/scheduled/scheduled-cost-reconcile.ps1',
  '.claude/scripts/scheduled/scheduled-escape-miner.ps1',
  '.claude/scripts/scheduled/scheduled-fleetops-auto.ps1',
  '.claude/scripts/scheduled/scheduled-lane-snapshot.ps1',
  '.claude/scripts/scheduled/scheduled-open-prs.ps1',
  '.claude/scripts/scheduled/scheduled-reminder-tick.ps1',
  '.claude/scripts/scheduled/scheduled-rule-router-review.ps1',
  '.claude/scripts/scheduled/scheduled-state-backup.ps1',
  '.claude/scripts/scheduled/scheduled-worktree-reaper.ps1',
  '.claude/skills/impeccable/scripts/live-copy-edit-agent.mjs',
  '.claude/skills/session-review/scripts/lib/redact.mjs',
  '.claude/skills/skill-forge/scripts/headless.py',
  '.claude/skills/skill-forge/scripts/run_eval.py',
  '.claude/skills/skill-forge/tests/test_eval_runner.py',
  '.claude/skills/skill-forge/tests/test_eval_validity.py',
  'ai-report-card/generators/ai_narrator.py',
  'ai-report-card/scripts/test_ai_narrator.py',
  'ai-report-card/scripts/weekly_run.py',
  'archive/braintrust-2026-10/opc/scripts/core/judge_session.py',
  'archive/braintrust-2026-10/opc/scripts/core/tests/test_judge_session.py',
  'opc/scripts/core/analyze_learnings.py',
  'opc/scripts/core/rlm_claude_cli_client.py',
  'opc/scripts/core/rlm_client.py',
  'opc/scripts/health_check.py',
  'opc/scripts/pageindex/claude_llm.py',
  'opc/src/runtime/generate_test_params.py',
  'opc/tests/pageindex/conftest.py',
  'opc/tests/pageindex/e2e/test_llm_search_real.py',
  'opc/tests/pageindex/unit/test_claude_llm.py',
  'opc/tests/test_headless_billing_scrub.py',
  'opc/tests/test_headless_billing_scrub_callers.py',
  'opc/tests/test_rlm_client.py',
  'opc/tests/test_sdk_truncation.py',
  'scripts/billing-probe/agent_sdk_usage_probe.py',
  'scripts/checks/cli-smoke.test.mjs',
  'scripts/coordination/reminder-sync.test.mjs',
  'scripts/coordination/reminder-tick-probe.mjs',
  'scripts/eval/review-eval/adjudicate-cr.test.mjs',
  'scripts/eval/review-eval/seed.cases.mjs',
  '.claude/skills/_archive/2026-12-22/fourthos-weekly/scripts/scheduled-fourthos-weekly.bat',
  '.claude/skills/_archive/2026-12-22/project-card/scripts/sweep.mjs',
  '.claude/skills/_archive/2026-12-22/project-card/scripts/run-sweep.ps1',
  '.claude/skills/_archive/2026-12-22/project-card/scripts/experiment/uat-triage.mjs',
  'scripts/github/cursor-review.mjs',
  'scripts/github/cursor-review.test.mjs',
  'scripts/github/local-review.mjs',
  'scripts/github/local-review.test.mjs',
  'scripts/github/local-review/backends/claude.test.mjs',
  'scripts/github/local-review/backends/cursor.test.mjs',
  'scripts/rules/rule-router-false-fires.mjs',
  'scripts/run-ai-weekly-report.bat',
  'scripts/scheduled/scheduled-cost-reconcile.test.mjs',
  'scripts/scheduled/scheduled-escape-miner.test.mjs',
  'scripts/scheduled/scheduled-lane-snapshot.test.mjs',
  'scripts/scheduled/scheduled-memory-audit.test.mjs', // sets a fake key to prove that the wrapper removes it (card memory-index-upkeep)
  'scripts/scheduled/scheduled-open-prs.test.mjs',
  'scripts/scheduled/scheduled-reminder-tick.test.mjs',
  'scripts/scheduled/scheduled-state-backup.test.mjs',
  'scripts/self-improvement/run-research.ps1',
  'scripts/skills/trigger-probe.mjs',
  'scripts/sync-tasks-dashboard.ps1',
]);

const LIVE_CALL = /createApiCredits\s*\(\s*\{\s*live\s*:\s*true\s*,?\s*\}\s*\)/g;
const NAMED_IMPORT = /import\s*\{([^}]*)\}\s*from\s*(['"])[^'"]*api-credits\.mjs\2/g;

/**
 * True when a file names createApiCredits in any way except a plain named import and the exact live call. Outside the seam and the tests
 * nothing else is allowed: an alias, a rename, a variable, a spread, a bracket, an argument, even a comment fails. Reword the comment.
 */
export function usesFactoryBeyondLive(text) {
  const plain = text.replace(NAMED_IMPORT, (whole, names) => whole.replace(names, names.split(',').map((n) => n.trim()).filter((n) => n !== 'createApiCredits').join(', ')));
  return /\bcreateApiCredits\b/.test(plain.replace(LIVE_CALL, ''));
}

/** { added, scanned }: the code files outside the seam and the baseline that name a pattern. Throws when git cannot list or search. */
export function scanCallers(root) {
  const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const code = (f) => CODE.test(f) && !/(^|\/)(dist|node_modules)\//.test(f);
  const scanned = git(['ls-files', '-z']).split('\0').filter(code).length;
  const search = (args, allowed) => {
    let named = '';
    try { named = git(['grep', '-z', '-l', '-I', ...args]); } catch (err) { if (err.status !== 1) throw err; } // 1: no match
    return named.split('\0').filter((f) => f && code(f) && !allowed.includes(f));
  };
  const naming = (pattern, allowed) => search(['-i', '-E', '-e', pattern], allowed);
  // The SDK rule: a line that only removes the variable (the headless billing rule asks for it) does not count. Test files count.
  const reads = (file) => git(['grep', '-h', '-I', '-i', '-E', '-e', SDK, '--', file]).split('\n').filter(Boolean)
    .some((line) => !POP_ONLY.test(line) && /ANTHROPIC_API_KEY|anthropic/i.test(line.replace(STRIP, '')));
  const sdk = () => naming(SDK, [...SEAM, ...SDK_BASELINE]).filter(reads);
  // Outside the seam and the tests, only the exact live call: any other form may carry a test seam (a variable, a spread, an alias).
  const seams = search(['-w', '-e', 'createApiCredits'], SEAM).filter((f) => !/\.test\.[a-z]+$/i.test(f)).filter((f) => usesFactoryBeyondLive(readFileSync(path.join(root, f), 'utf8')));
  const added = [...new Set([
    ...naming(KEY_NAMES, [...SEAM, LAUNCHER]), ...naming(ENDPOINT, [...SEAM, ...BASELINE]), ...sdk(),
    ...naming(LEDGER, [...SEAM, 'scripts/measurement/cost-reconcile-lib.mjs', 'scripts/measurement/cost-reconcile.test.mjs']), ...search(['-w', '-e', BUILDER], BUILDER_FILES), ...seams,
    ...naming(CORRECT, ['scripts/lib/api-credits.mjs', 'scripts/lib/api-credits.test.mjs', 'scripts/lib/api-correct.mjs', 'scripts/lib/api-credits-callers.mjs', 'scripts/lib/api-ledger.mjs']),
  ])].sort();
  return { added, scanned };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const at = process.argv.indexOf('--root');
  const root = at > 0 ? process.argv[at + 1] : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  try {
    const { added, scanned } = scanCallers(root);
    if (!scanned) throw new Error('no code file was scanned');
    console.log(added.length ? `api-credits-callers: ${added.length} new caller(s):\n  ${added.join('\n  ')}\nCall the API through scripts/lib/api-credits.mjs.` : `api-credits-callers: OK (${scanned} files)`);
    process.exitCode = added.length ? 1 : 0;
  } catch (err) {
    console.error(`api-credits-callers: ${err.message}`);
    process.exitCode = 2;
  }
}

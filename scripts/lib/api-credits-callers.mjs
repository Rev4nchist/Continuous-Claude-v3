#!/usr/bin/env node
// Caller ratchet (card bg-api-seam): spend must not go around api-credits.mjs. A tracked code file that names a CCv3 key,
// the key header or the API host fails, unless it is the seam itself or a caller that existed on 2026-12-10.
// liveRequest builds a whole request, so only api-credits.mjs, its test and this file may name it.
//
// CLI: node scripts/lib/api-credits-callers.mjs [--root DIR]   exit 0 ok, 1 new caller, 2 the scan cannot run
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PATTERN = 'CCV3_ULTRA_API_KEY|CCV3_MAX_API_KEY|x-api-key|api\\.anthropic\\.com';
const CODE = /\.(mjs|cjs|js|ts|mts|tsx|jsx|py|ps1|psm1|sh|bat|cmd|yml|yaml)$/i;
const SEAM = [
  'scripts/lib/api-credits.mjs', 'scripts/lib/api-ledger.mjs', 'scripts/lib/api-credits-callers.mjs', 'scripts/lib/api-credits.test.mjs',
  'scripts/lib/headless.mjs', 'scripts/lib/headless.test.mjs',
];
const BUILDER = 'liveRequest';
const BUILDER_FILES = ['scripts/lib/api-credits.mjs', 'scripts/lib/api-credits.test.mjs', 'scripts/lib/api-credits-callers.mjs'];
export const BASELINE = Object.freeze([
  '.claude/hooks/src/__tests__/guard-log.test.ts', 'opc/scripts/core/rlm_claude_cli_client.py', 'opc/scripts/core/rlm_client.py',
  'opc/tests/test_sdk_truncation.py', 'scripts/billing-probe/agent_sdk_usage_probe.py', 'scripts/rules/rule-router-probe.mjs',
]);

/** { added, scanned }: the code files outside the seam and the baseline that name a pattern. Throws when git cannot list or search. */
export function scanCallers(root) {
  const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const code = (f) => CODE.test(f) && !/(^|\/)(dist|node_modules)\//.test(f);
  const scanned = git(['ls-files', '-z']).split('\0').filter(code).length;
  const naming = (pattern, allowed) => {
    let named = '';
    try { named = git(['grep', '-z', '-l', '-I', '-i', '-E', pattern]); } catch (err) { if (err.status !== 1) throw err; } // 1: no match
    return named.split('\0').filter((f) => f && code(f) && !allowed.includes(f));
  };
  const added = [...new Set([...naming(PATTERN, [...SEAM, ...BASELINE]), ...naming(BUILDER, BUILDER_FILES)])].sort();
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

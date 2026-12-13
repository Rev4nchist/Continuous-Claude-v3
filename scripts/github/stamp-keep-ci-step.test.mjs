// The CI step "stamp-keep unit tests (real throwaway git repos)" of .github/workflows/ccv3-checks.yml (job coordination-db).
// It reads the REAL text of the step and runs its check lines in bash on fixture TAP summaries. The step must pass a clean run and fail every run that is not a clean proof:
// a low pass count, a skipped row, a cancelled row, a failed row (CodeRabbit PR 1081, ccv3-checks.yml:749-751) and a missing summary line.
// Run: node --test scripts/github/stamp-keep-ci-step.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = path.join(HERE, '..', '..', '.github', 'workflows', 'ccv3-checks.yml');
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'; // `bash` on the PATH of this machine is WSL: it cannot read C:/ paths
const BASH = process.platform === 'win32' ? (existsSync(GIT_BASH) ? GIT_BASH : null) : 'bash';

/** The script lines of the step after its `tee` line (the checks), or the lines of the step as a whole. */
function stepLines() {
  const yml = readFileSync(WORKFLOW, 'utf8').split(/\r?\n/);
  const at = yml.findIndex((l) => l.includes('name: stamp-keep unit tests'));
  assert.ok(at >= 0, 'the workflow has the stamp-keep step');
  const run = yml.findIndex((l, i) => i > at && /^\s+run: \|/.test(l));
  let end = run + 1;
  while (end < yml.length && (yml[end].startsWith('          ') || yml[end].trim() === '')) end += 1;
  return yml.slice(run + 1, end).map((l) => l.slice(10));
}

const summary = ({ pass, fail = 0, skipped = 0, cancelled = 0 }) => `TAP version 13\n# tests ${pass + fail + skipped + cancelled}\n# suites 0\n# pass ${pass}\n# fail ${fail}\n# cancelled ${cancelled}\n# skipped ${skipped}\n# todo 0\n# duration_ms 1.5\n`;
function runChecks(output) {
  const lines = stepLines();
  const teeAt = lines.findIndex((l) => l.includes('| tee'));
  assert.ok(teeAt >= 0, 'the step pipes the test run to tee');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-step-'));
  writeFileSync(path.join(dir, 'stamp-keep.out'), output);
  const script = `RUNNER_TEMP='${dir.replace(/\\/g, '/')}'\n${lines.slice(teeAt + 1).join('\n')}`;
  return spawnSync(BASH, ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { encoding: 'utf8' });
}

test('CS1: the node line forces the tap reporter and pipefail', () => {
  const lines = stepLines();
  assert.ok(lines.some((l) => /set -o pipefail/.test(l)), 'pipefail is set, so a failing node --test fails the step');
  assert.ok(lines.some((l) => /node --test --test-reporter=tap scripts\/github\/stamp-keep\.test\.mjs \| tee/.test(l)), 'the run uses the tap reporter');
});

test('CS2: the checks pass a clean run and fail every run that is not a clean proof', { skip: BASH ? false : 'no bash that reads C:/ paths on this machine' }, () => {
  // Breaks when: a check line is dropped. Each case below names the line whose removal lets it through.
  const cases = [
    ['clean: 132 pass, 0 fail, 0 skipped, 0 cancelled', summary({ pass: 132 }), true],
    ['only 99 passes (the pass floor)', summary({ pass: 99 }), false],
    ['one skipped row (the skipped check)', summary({ pass: 132, skipped: 1 }), false],
    ['one cancelled row (the cancelled check)', summary({ pass: 132, cancelled: 1 }), false],
    ['one failed row among 132 passes (the fail check)', summary({ pass: 132, fail: 1 }), false],
    ['no summary at all (a file that registered no test)', 'TAP version 13\n', false],
    ['a summary without the fail line', 'TAP version 13\n# pass 132\n# skipped 0\n# cancelled 0\n', false],
    ['a summary without the skipped line', 'TAP version 13\n# pass 132\n# fail 0\n# cancelled 0\n', false],
  ];
  for (const [name, output, wantOk] of cases) {
    const r = runChecks(output);
    assert.equal(r.status === 0, wantOk, `${name}: exit ${r.status} (wanted ${wantOk ? '0' : 'non-zero'})\n${r.stdout}${r.stderr}`);
  }
});

test('CS3: the real tap reporter prints the four count lines the checks read', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-step-tap-'));
  const tiny = path.join(dir, 'tiny.test.mjs');
  writeFileSync(tiny, "import { test } from 'node:test';\ntest('a', () => {});\ntest('b', { skip: true }, () => {});\n");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // a node --test child of a test run prints events for its parent, not TAP
  const tap = spawnSync(process.execPath, ['--test', '--test-reporter=tap', tiny], { encoding: 'utf8', env }).stdout;
  const lines = tap.split(/\r?\n/).filter((l) => /^# (pass|fail|skipped|cancelled) \d+$/.test(l));
  assert.deepEqual(lines, ['# pass 1', '# fail 0', '# cancelled 0', '# skipped 1'], 'the checks read `# pass`, `# fail`, `# skipped` and `# cancelled`');
});

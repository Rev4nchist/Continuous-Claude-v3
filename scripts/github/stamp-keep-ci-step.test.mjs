// The CI steps "stamp-keep unit tests (real throwaway git repos)" and "stamp-keep CI step checks" of .github/workflows/ccv3-checks.yml (job coordination-db).
// They read the REAL text of each step and run its lines in bash on fixture TAP summaries, with no flag added to bash: the step text itself must set `set -euo pipefail`. Each step must pass a clean run
// and fail every run that is not a clean proof: a low pass count, a skipped row, a cancelled row, a failed row (CodeRabbit PR 1081, ccv3-checks.yml:749-751) and a missing summary line.
// Run: node --test scripts/github/stamp-keep-ci-step.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW = path.join(HERE, '..', '..', '.github', 'workflows', 'ccv3-checks.yml');
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'; // `bash` on the PATH of this machine is WSL: it cannot read C:/ paths
const BASH = process.platform === 'win32' ? (existsSync(GIT_BASH) ? GIT_BASH : null) : 'bash';
const SKIP = BASH ? false : 'no bash that reads C:/ paths on this machine';
const FIRST = 'stamp-keep unit tests';
const SECOND = 'stamp-keep CI step checks';

/** The script lines of the step whose name starts with `stepName`. */
function stepLines(stepName) {
  const yml = readFileSync(WORKFLOW, 'utf8').split(/\r?\n/);
  const at = yml.findIndex((l) => l.includes(`name: ${stepName}`));
  assert.ok(at >= 0, `the workflow has the step "${stepName}"`);
  const run = yml.findIndex((l, i) => i > at && /^\s+run: [|>]?/.test(l));
  assert.ok(run > at && run - at <= 4, 'the step has its run line next to its name');
  if (!/^\s+run: \|\s*$/.test(yml[run])) return [yml[run].replace(/^\s+run: /, '')]; // a one-line run
  let end = run + 1;
  while (end < yml.length && (yml[end].startsWith('          ') || yml[end].trim() === '')) end += 1;
  return yml.slice(run + 1, end).map((l) => l.slice(10));
}

const summary = ({ pass, fail = 0, skipped = 0, cancelled = 0 }) => `TAP version 13\n# tests ${pass + fail + skipped + cancelled}\n# suites 0\n# pass ${pass}\n# fail ${fail}\n# cancelled ${cancelled}\n# skipped ${skipped}\n# todo 0\n# duration_ms 1.5\n`;

/**
 * Runs the step text in bash on a fixture summary: the `set` lines of the step, then the lines after its `| tee` line (the checks). The `node --test ... | tee` line itself is not run here (it runs the
 * suite); CS1 and CS4 read it. No flag is added to bash, so a missing `set -e` in the text would let a failed `test` line pass.
 */
function runChecks(stepName, outName, output, prefix = 'ci-step-') {
  const lines = stepLines(stepName);
  const teeAt = lines.findIndex((l) => l.includes('| tee'));
  assert.ok(teeAt >= 0, 'the step pipes the test run to tee');
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    writeFileSync(path.join(dir, outName), output);
    const script = `${lines.slice(0, teeAt).filter((l) => /^set /.test(l)).join('\n')}\nRUNNER_TEMP='${dir.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\n${lines.slice(teeAt + 1).join('\n')}`;
    return spawnSync(BASH, ['--noprofile', '--norc', '-c', script], { encoding: 'utf8' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The stamp-keep rows are in these files (card stamp-keep-test-speed). The step must run each one: a file that is not on its line is not proved on Linux.
const ROW_FILES = ['', '-carry', '-floor-a', '-floor-b', '-guards', '-counsel', '-rollback'].map((s) => `stamp-keep${s}.test.mjs`);

test('CS1: the first step sets -euo pipefail and has a line that runs every stamp-keep row file with the tap reporter and tees its output', () => {
  const lines = stepLines(FIRST);
  assert.ok(lines.some((l) => /^set -euo pipefail$/.test(l)), 'set -euo pipefail: a failing node --test fails the step, and an unset variable is an error');
  const run = `node --test --test-reporter=tap ${ROW_FILES.map((f) => `scripts/github/${f}`).join(' ')} | tee "$RUNNER_TEMP/stamp-keep.out"`;
  assert.ok(lines.includes(run), `the run line names all ${ROW_FILES.length} files and tees to stamp-keep.out: ${run}`);
  // Breaks when: a new row file is added to the folder and not to the list: it would run at pre-pr only.
  const onDisk = readdirSync(HERE).filter((f) => /^stamp-keep(-[a-z-]+)?\.test\.mjs$/.test(f) && f !== 'stamp-keep-ci-step.test.mjs');
  assert.deepEqual(onDisk.sort(), [...ROW_FILES].sort(), 'the folder holds these row files and no other');
});

const CASES = (floor) => [
  [`clean: ${floor + 29} pass, 0 fail, 0 skipped, 0 cancelled`, summary({ pass: floor + 29 }), true],
  [`only ${floor - 1} passes (the pass floor)`, summary({ pass: floor - 1 }), false],
  ['one skipped row (the skipped check)', summary({ pass: floor + 29, skipped: 1 }), false],
  ['one cancelled row (the cancelled check)', summary({ pass: floor + 29, cancelled: 1 }), false],
  ['one failed row among the passes (the fail check)', summary({ pass: floor + 29, fail: 1 }), false],
  ['no summary at all (a file that registered no test)', 'TAP version 13\n', false],
  ['a summary without the fail line', `TAP version 13\n# pass ${floor + 29}\n# skipped 0\n# cancelled 0\n`, false],
  ['a summary without the skipped line', `TAP version 13\n# pass ${floor + 29}\n# fail 0\n# cancelled 0\n`, false],
  ['a summary without the cancelled line', `TAP version 13\n# pass ${floor + 29}\n# fail 0\n# skipped 0\n`, false],
];

test('CS2: the checks of the first step pass a clean run and fail every run that is not a clean proof', { skip: SKIP }, () => {
  // Breaks when: a check line is dropped, or `set -e` is missing from the step text. Each case names the line whose removal lets it through.
  for (const [name, output, wantOk] of CASES(140)) {
    const r = runChecks(FIRST, 'stamp-keep.out', output);
    assert.equal(r.status === 0, wantOk, `${name}: exit ${r.status} (wanted ${wantOk ? '0' : 'non-zero'})\n${r.stdout}${r.stderr}`);
  }
});

test('CS5: an apostrophe in the temp path does not break the clean-run check (CodeRabbit PR 1090, stamp-keep-ci-step.test.mjs:47)', { skip: SKIP }, () => {
  // Breaks when: the path is put between single quotes with no escape: bash then stops at a syntax error, so a clean run fails and every bad run "fails" for the wrong reason.
  const [, clean] = CASES(140)[0];
  const ok = runChecks(FIRST, 'stamp-keep.out', clean, "ci-step-o'brien-");
  assert.equal(ok.status, 0, `a clean run passes: exit ${ok.status}\n${ok.stdout}${ok.stderr}`);
  const bad = runChecks(FIRST, 'stamp-keep.out', summary({ pass: 169, fail: 1 }), "ci-step-o'brien-");
  assert.notEqual(bad.status, 0, 'a failed row still fails the step');
  assert.doesNotMatch(bad.stderr, /syntax error|unexpected EOF/, 'and it fails on the check, not on the quote');
});

test('CS3: the real tap reporter prints the four count lines the checks read', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-step-tap-'));
  try {
    const tiny = path.join(dir, 'tiny.test.mjs');
    writeFileSync(tiny, "import { test } from 'node:test';\ntest('a', () => {});\ntest('b', { skip: true }, () => {});\n");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // a node --test child of a test run prints events for its parent, not TAP
    const tap = spawnSync(process.execPath, ['--test', '--test-reporter=tap', tiny], { encoding: 'utf8', env }).stdout;
    const lines = tap.split(/\r?\n/).filter((l) => /^# (pass|fail|skipped|cancelled) \d+$/.test(l));
    assert.deepEqual(lines, ['# pass 1', '# fail 0', '# cancelled 0', '# skipped 1'], 'the checks read `# pass`, `# fail`, `# skipped` and `# cancelled`');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CS4: the second step runs this file with the tap reporter and checks its own counts, so a file that registers no test cannot pass it (seat pre-slot review, should-fix)', { skip: SKIP }, () => {
  const lines = stepLines(SECOND);
  assert.ok(lines.some((l) => /^set -euo pipefail$/.test(l)), 'the second step sets -euo pipefail too');
  assert.ok(lines.some((l) => /^node --test --test-reporter=tap scripts\/github\/stamp-keep-ci-step\.test\.mjs \| tee "\$RUNNER_TEMP\/stamp-keep-ci-step\.out"$/.test(l)), 'the second step runs this file with the tap reporter');
  for (const [name, output, wantOk] of CASES(4)) {
    const r = runChecks(SECOND, 'stamp-keep-ci-step.out', output);
    assert.equal(r.status === 0, wantOk, `second step, ${name}: exit ${r.status} (wanted ${wantOk ? '0' : 'non-zero'})\n${r.stdout}${r.stderr}`);
  }
});

// Card prepr-rerun-alone (throughput W1-2). After a node --test gate FAILs, pre-pr runs each failed file alone once: all pass alone = FLAKE
// (the gate is PASS and the stamp, the gate row, the run row and the console name each file); a fail alone = REAL (the gate stays FAIL).
// Run: node --test scripts/github/pre-pr-rerun-alone.test.mjs
//
// How it can fail, one test each:
//   RA1 a flake still fails the run, or passes without a name in the console, the stamp or the gate row
//   RA2 a real failure passes                                    RA3 one real file hides behind one flaky file
//   RA4 a rerun that times out, cannot start or runs no test passes
//   RA5 a case that must not rerun does (time-out, start error, no failing line, no location, a non-test file, over 3 files,
//       more failures counted than named, a cancelled test, no summary line)
//   RA6 a vitest gate is rerun (the flake ledger rule is bypassed)
//   RA7 the END row of runs.jsonl does not name the flaky files
//   RA8 end to end with real node --test children: a flaky file passes the run, a real failure fails it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as PRE from './pre-pr.mjs';
import { failedFiles, rerunAlone } from './lib/rerun-alone.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CONFIG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8'));
const REVIEW_MD = readFileSync(path.join(REPO_ROOT, 'REVIEW.md'), 'utf8');
const tmp = (prefix, file = '') => path.join(mkdtempSync(path.join(os.tmpdir(), prefix)), file);
// Never write Dave's real gate log or paid ledger.
process.env.PRE_PR_GATE_LOG = tmp('prepr-ra-gatelog-env-', 'pre-pr-gates.jsonl');
// A failing run drops carried rows through the decision store; the account store is Dave's live one (seat review, item A).
process.env.CCV3_DECISIONS_FILE = tmp('prepr-ra-decisions-env-', 'decisions.json');

const ev = (...objs) => `${objs.map((o) => JSON.stringify(o)).join('\n')}\n`;
const USAGE_OK = ev({ type: 'usage', remaining: 5, fullCapacityInMs: 0 });
const NDJSON_OK = ev({ type: 'review_context', workingDirectory: '/x', currentBranch: 'feat/x', baseBranch: 'main', expectedDuration: 1 }, { type: 'complete', status: 'review_completed', findings: 0, outcome: 'completed' });

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();

function makeRepo(files) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'prepr-ra-repo-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, '.gitignore'), '.claude/cache/\n');
  writeFileSync(path.join(dir, 'REVIEW.md'), REVIEW_MD);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feat/x');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'work');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'green'); // the PR body needs a RED commit and a GREEN commit of this branch
  return dir;
}

const NO_ENV = ({ gates }) => ({ fail: null, others: [], note: null, blocked: new Set(), gates });
const SUMMARY_OK = () => ({ result: { step: 'summary', status: 'PASS', detail: 'stub summary', notes: [] }, sha: 'a'.repeat(64), ok: true });
const OK = { status: 0, stdout: 'ran\nTests  1 passed (1)\n', stderr: '' };

const body = (red, head) => `## Evidence\n\nProof type: harness\n\nRED: \`x\` @ ${red}\n\`\`\`text\nred\n\`\`\`\n\nGREEN: \`x\` @ ${head}\n\`\`\`text\ngreen\n\`\`\`\n`;

async function prePr(dir, exec) {
  const gateLogPath = tmp('prepr-ra-gatelog-', 'pre-pr-gates.jsonl');
  const logs = [];
  const run = await PRE.runPrePr({
    root: dir, base: 'main', config: CONFIG, now: new Date(), exec, fetch: () => null, guardLog: () => {}, envCheck: NO_ENV,
    ledgerPath: tmp('prepr-ra-ledger-', 'coderabbit-paid.jsonl'), crStore: null, gateLogPath, log: (l) => logs.push(l),
    osvLockfiles: [], findOsv: () => null, findPssa: () => null, summaryCheck: SUMMARY_OK, bodyText: body(git(dir, 'rev-parse', 'HEAD~1'), git(dir, 'rev-parse', 'HEAD')),
    crRunner: (o) => ({ status: 0, stdout: o.args[0] === 'usage' ? USAGE_OK : NDJSON_OK, stderr: '' }),
  });
  const stampFile = path.join(dir, PRE.STAMP_REL);
  return {
    run,
    logs,
    gate: (id) => run.results.find((r) => r.step === `gate:${id}`),
    stamp: () => (existsSync(stampFile) ? JSON.parse(readFileSync(stampFile, 'utf8')) : null),
    rows: () => readFileSync(gateLogPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
  };
}

// ---------- fake TAP ----------
const SKILL_FILES = { 'scripts/skills/a.test.mjs': '// a\n', 'scripts/skills/b.test.mjs': '// b\n', 'scripts/skills/c.test.mjs': '// c\n', 'scripts/skills/d.test.mjs': '// d\n', 'scripts/skills/x.cases.mjs': '// x\n' };
const loc = (dir, rel) => `  location: '${path.join(dir, rel).replace(/\\/g, '\\\\')}:3:1'`;
const notOk = (dir, rel, n, extra = '') => `not ok ${n} - row ${n}\n  ---\n${rel ? `${loc(dir, rel)}\n` : ''}  failureType: 'testCodeFailure'\n${extra}  ...`;
const counts = (tests, fail, cancelled = 0) => `# tests ${tests}\n# pass ${tests - fail - cancelled}\n# fail ${fail}\n# cancelled ${cancelled}\n`;
const failTap = (dir, rels, over = {}) => ({ status: 1, stderr: '', stdout: `${rels.map((r, i) => notOk(dir, r, i + 1)).join('\n')}\n${counts(9, over.fail ?? rels.length, over.cancelled ?? 0)}` });
const PASS_TAP = { status: 0, stdout: `ok 1 - row 1\nok 2 - row 2\n${counts(3, 0)}`, stderr: '' };

/** An exec that answers the skills-tests gate: `first` for the suite, `alone(rel)` for a rerun of one file. Other gates pass. */
function skillsExec(first, alone = () => PASS_TAP) {
  const calls = [];
  const exec = (spec) => {
    if (spec.id !== 'skills-tests') return OK;
    calls.push(spec.args);
    const last = spec.args.at(-1);
    return last.includes('*') ? first : alone(last);
  };
  return { exec, calls };
}

test('RA1: a file that fails in the suite and passes alone is a FLAKE: PASS, a stamp, and the file named everywhere', async () => {
  const dir = makeRepo(SKILL_FILES);
  const x = skillsExec(failTap(dir, ['scripts/skills/a.test.mjs']));
  const r = await prePr(dir, x.exec);
  const g = r.gate('skills-tests');
  assert.equal(g.status, 'PASS', r.run.lines.join('\n'));
  assert.match(g.detail, /^FLAKE .*scripts\/skills\/a\.test\.mjs/);
  assert.deepEqual(x.calls[1], ['--test', 'scripts/skills/a.test.mjs'], 'the rerun names the one file, with the gate flags');
  assert.equal(x.calls.length, 2, 'one rerun only');
  assert.match(r.run.lines.join('\n'), /FLAKE scripts\/skills\/a\.test\.mjs/);
  assert.equal(r.run.ok, true, r.run.lines.join('\n'));
  assert.deepEqual(r.stamp().flakes, ['scripts/skills/a.test.mjs']);
  assert.match(r.stamp().results.find((s) => s.step === 'gate:skills-tests').detail, /a\.test\.mjs/);
  assert.deepEqual(r.rows().find((row) => row.step === 'gate:skills-tests').flakes, ['scripts/skills/a.test.mjs']);
});

test('RA9: a FLAKE keeps the error text of the failed row, for the ledger that can still fail the gate', async () => {
  const dir = makeRepo(SKILL_FILES);
  const first = { status: 1, stderr: '', stdout: `${notOk(dir, 'scripts/skills/a.test.mjs', 1, "  error: 'the root was removed'\n")}\n${counts(9, 1)}` };
  const g = (await prePr(dir, skillsExec(first).exec)).gate('skills-tests');
  assert.equal(g.status, 'PASS', g.detail);
  assert.ok(g.notes.some((n) => /^error: row 1 .*the root was removed/.test(n)), g.notes.join('\n'));
});

test('RA2: a file that also fails alone is REAL: the gate stays FAIL and there is no stamp', async () => {
  const dir = makeRepo(SKILL_FILES);
  const x = skillsExec(failTap(dir, ['scripts/skills/a.test.mjs']), () => failTap(dir, ['scripts/skills/a.test.mjs']));
  const r = await prePr(dir, x.exec);
  const g = r.gate('skills-tests');
  assert.equal(g.status, 'FAIL');
  assert.match(g.detail, /^REAL scripts\/skills\/a\.test\.mjs/);
  assert.ok(g.notes.some((n) => n.startsWith('failing: ')), 'the failing test names stay');
  assert.equal(x.calls.length, 2, 'a fail alone is not tried again');
  assert.equal(r.stamp(), null);
});

test('RA3: one real file and one flaky file: FAIL, and both are named', async () => {
  const dir = makeRepo(SKILL_FILES);
  const x = skillsExec(failTap(dir, ['scripts/skills/a.test.mjs', 'scripts/skills/b.test.mjs']), (rel) => (rel.endsWith('b.test.mjs') ? failTap(dir, [rel]) : PASS_TAP));
  const r = await prePr(dir, x.exec);
  const g = r.gate('skills-tests');
  assert.equal(g.status, 'FAIL');
  assert.match(g.detail, /^REAL scripts\/skills\/b\.test\.mjs/);
  assert.ok(g.notes.some((n) => n.startsWith('FLAKE scripts/skills/a.test.mjs')));
  assert.equal(x.calls.length, 3);
});

for (const [name, alone] of [
  ['times out', { status: null, stdout: '', stderr: '', timedOut: true }],
  ['cannot start', { status: null, stdout: '', stderr: '', error: 'spawn ENOENT' }],
  ['runs no test', { status: 0, stdout: counts(0, 0), stderr: '' }],
  ['prints no summary', { status: 0, stdout: '', stderr: '' }],
]) {
  test(`RA4: a rerun that ${name} is REAL`, async () => {
    const dir = makeRepo(SKILL_FILES);
    const r = await prePr(dir, skillsExec(failTap(dir, ['scripts/skills/a.test.mjs']), () => alone).exec);
    assert.equal(r.gate('skills-tests').status, 'FAIL');
    assert.match(r.gate('skills-tests').detail, /^REAL scripts\/skills\/a\.test\.mjs/);
  });
}

const A = 'scripts/skills/a.test.mjs';
for (const [name, first] of [
  ['the suite timed out', () => ({ status: null, stdout: '', stderr: '', timedOut: true })],
  ['the suite could not start', () => ({ status: null, stdout: '', stderr: '', error: 'spawn ENOENT' })],
  ['no failing line is in the output', () => ({ status: 1, stdout: counts(9, 0), stderr: '' })],
  ['a failure has no location', (dir) => failTap(dir, [A, null])],
  ['a failure sits in a file that is not a test file', (dir) => failTap(dir, ['scripts/skills/x.cases.mjs'])],
  ['a failed file is not on disk', (dir) => failTap(dir, ['scripts/skills/gone.test.mjs'])],
  ['more than 3 files failed', (dir) => failTap(dir, ['a', 'b', 'c', 'd'].map((n) => `scripts/skills/${n}.test.mjs`))],
  ['the runner counts more failures than it names', (dir) => failTap(dir, [A], { fail: 2 })],
  ['a test was cancelled', (dir) => failTap(dir, [A], { cancelled: 1 })],
  ['the output has no summary line', (dir) => ({ status: 1, stdout: `${notOk(dir, A, 1)}\n`, stderr: '' })],
]) {
  test(`RA5: no rerun when ${name}`, async () => {
    const dir = makeRepo(SKILL_FILES);
    const x = skillsExec(first(dir));
    const r = await prePr(dir, x.exec);
    assert.equal(r.gate('skills-tests').status, 'FAIL');
    assert.equal(x.calls.length, 1, 'the gate ran once');
    assert.equal(r.stamp(), null);
  });
}

test('RA6: a vitest gate is never rerun', async () => {
  const dir = makeRepo({ '.claude/hooks/src/x.ts': 'export const x = 1;\n', '.claude/hooks/src/__tests__/x.test.ts': '// x\n' });
  const calls = [];
  const exec = (spec) => {
    if (spec.id !== 'hooks-vitest') return OK;
    calls.push(spec.args);
    return { status: 1, stdout: ' FAIL  src/__tests__/x.test.ts > a > b\n      Tests  1 failed | 3 passed (4)\n', stderr: '' };
  };
  const r = await prePr(dir, exec);
  assert.equal(r.gate('hooks-vitest').status, 'FAIL', r.run.lines.join('\n'));
  assert.equal(calls.length, 1);
});

test('RA7: the END row of the run names each flaky file', () => {
  const rows = [];
  const said = [];
  const run = { ok: true, results: [{ step: 'gate:skills-tests', status: 'PASS', flakes: [A] }] };
  PRE.reportRunEnd({ pid: 1, head: 'abcd1234', run, startedAt: 0, now: 60_000, lock: { logRun: (row) => rows.push(row) }, say: (l) => said.push(l), state: PRE.newRunLogState() });
  assert.deepEqual(rows[0].flakes, [A]);
  assert.ok(said.some((l) => l.includes(`FLAKE ${A}`)));
  assert.match(said[0], /^PRE-PR END pid 1 head abcd1234 PASS - 1\.0$/, 'the END line keeps its shape');
});

// ---------- RA8: real node --test children ----------
const flakyFile = (marker) => `import { test } from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
test('fails once', () => { if (!existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, 'x'); throw new Error('first run'); } });
`;
const REAL_FILE = "import { test } from 'node:test';\ntest('always fails', () => { throw new Error('real'); });\n";
// Under node --test this process holds NODE_TEST_CONTEXT, and a child that inherits it prints the parent's wire format, not TAP.
// A real pre-pr run has no such variable, so it is taken away for the spawn only.
function realChildren(spec) {
  if (spec.id !== 'skills-tests') return OK;
  const held = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return PRE.defaultExecAsync(spec); } finally { if (held !== undefined) process.env.NODE_TEST_CONTEXT = held; }
}

// Also pins a known limit the seat accepted (counsel E2): a fault that shows only in the first run, or only beside other files, passes as FLAKE.
test('RA8: a real flaky file passes the run and is named', async () => {
  const marker = tmp('prepr-ra-marker-', 'ran'); // outside the repo: the run checks that the tree is unchanged
  const dir = makeRepo({ 'scripts/skills/flaky.test.mjs': flakyFile(marker) });
  const r = await prePr(dir, realChildren);
  assert.equal(r.gate('skills-tests').status, 'PASS', r.run.lines.join('\n'));
  assert.deepEqual(r.stamp().flakes, ['scripts/skills/flaky.test.mjs']);
  console.log(`# ${r.run.lines.find((l) => l.includes('FLAKE'))}`);
});

test('RA8: a real failing file fails the run as REAL', async () => {
  const dir = makeRepo({ 'scripts/skills/real.test.mjs': REAL_FILE });
  const r = await prePr(dir, realChildren);
  assert.equal(r.gate('skills-tests').status, 'FAIL');
  assert.match(r.gate('skills-tests').detail, /^REAL scripts\/skills\/real\.test\.mjs/);
  assert.equal(r.stamp(), null);
  console.log(`# ${r.run.lines.find((l) => l.includes('REAL'))}`);
});

// ---------- counsel 2026-12-08 (HOLD at 9c77711a): each with a real node --test child ----------
const childExec = (spec) => realChildren({ ...spec, id: 'skills-tests' });
const gateFor = (...args) => ({ id: 'g', cmd: 'node', args, cwd: '.', timeoutMs: 60_000 });
async function direct(dir, args, extra = {}) {
  const gate = gateFor(...args);
  const first = await PRE.runGate(gate, { root: dir, exec: childExec, git: () => ({ status: 0, stdout: '', stderr: '' }) });
  const calls = [];
  const exec = (spec) => { calls.push(spec); return childExec(spec); };
  return { first, calls, result: await rerunAlone({ gate, first, root: dir, exec, ...extra }) };
}
const imports = "import { test, describe } from 'node:test';\nimport { existsSync, writeFileSync } from 'node:fs';\n";

test('CT1 (T1): a file that only skips its test when run alone is REAL', async () => {
  const marker = JSON.stringify(tmp('prepr-ra-ct1-', 'ran'));
  const dir = makeRepo({ 'scripts/skills/s.test.mjs': imports + "const again = existsSync(" + marker + ");\ntest('flips to skip', { skip: again }, () => { writeFileSync(" + marker + ", 'x'); throw new Error('first'); });\n" });
  const r = await prePr(dir, realChildren);
  assert.equal(r.gate('skills-tests').status, 'FAIL', r.run.lines.join('\n'));
  assert.match(r.gate('skills-tests').detail, /^REAL scripts\/skills\/s\.test\.mjs/);
  assert.equal(r.stamp(), null);
});

test('CT2 (T2): a helper file that does not register the failing test when run alone is not a FLAKE', async () => {
  const dir = makeRepo({
    'scripts/skills/helper.test.mjs': "import { test } from 'node:test';\nexport function register() { test('registered fails', () => { throw new Error('real'); }); }\ntest('own passes', () => {});\n",
    'scripts/skills/suite.test.mjs': "import { register } from './helper.test.mjs';\nregister();\n",
  });
  const r = await prePr(dir, realChildren);
  assert.equal(r.gate('skills-tests').status, 'FAIL', r.run.lines.join('\n'));
  assert.doesNotMatch(r.gate('skills-tests').detail, /^FLAKE/);
  assert.equal(r.stamp(), null);
});

test('CT3 (T3): describe rows do not hide a failure that the runner counts and no line names', async () => {
  const dir = makeRepo({ 'scripts/skills/d.test.mjs': imports + "describe('outer', () => { describe('inner', () => { test('leaf', () => { throw new Error('x'); }); }); });\n" });
  const out = (await direct(dir, ['--test', 'scripts/skills/d.test.mjs'])).first.output;
  assert.match(out, /^# fail 1$/m);
  assert.equal(failedFiles(out, dir).files?.length, 1, 'the real shape is still rerun');
  assert.match(failedFiles(out.replace(/^# fail 1$/m, '# fail 2'), dir).reason ?? '', /counts 2 failure/);
});

test('CT4 (T4): alone runs are capped per file and per gate, and a capped file is REAL', async () => {
  const files = {};
  for (const n of ['a', 'b', 'c']) {
    const marker = JSON.stringify(tmp('prepr-ra-ct4-', n));
    files["scripts/skills/" + n + ".test.mjs"] = imports + "test('hangs alone', async () => { if (!existsSync(" + marker + ")) { writeFileSync(" + marker + ", 'x'); throw new Error('first'); } await new Promise((r) => setTimeout(r, 20_000)); });\n";
  }
  const dir = makeRepo(files);
  const t0 = Date.now();
  const x = await direct(dir, ['--test', 'scripts/skills/*.test.mjs'], { limits: { fileMs: 1500, totalMs: 2500 } });
  assert.ok(Date.now() - t0 < 15_000, "took " + (Date.now() - t0) + " ms");
  assert.equal(x.result.status, 'FAIL');
  assert.match(x.result.detail, /^REAL .*a\.test\.mjs.*b\.test\.mjs.*c\.test\.mjs/);
  assert.ok(x.calls.every((c) => c.timeoutMs <= 1500), JSON.stringify(x.calls.map((c) => c.timeoutMs)));
  assert.ok(x.calls.length < 3, 'a file past the total cap is not started');
});

test('CT5 (E4): a flag in two tokens means no rerun', async () => {
  const dir = makeRepo({ 'scripts/skills/f.test.mjs': imports + "test('foo', () => { throw new Error('x'); });\n" });
  const x = await direct(dir, ['--test', '--test-name-pattern', 'foo', 'scripts/skills/f.test.mjs']);
  assert.equal(x.result.status, 'FAIL');
  assert.equal(x.calls.length, 0);
  assert.ok(x.result.notes.some((n) => n.startsWith('no rerun alone: ')));
});

// ---------- CLI review at bb8dcec9: a file whose failure names no test, beside a file that really flakes ----------
const bodyThrows = "describe('boom', () => { throw new Error('body'); });";
const NAMES_NO_TEST = {
  'a describe body that always throws': () => "test('other', () => {});\n" + bodyThrows,
  'a describe after hook that always throws': () => "describe('boom', () => { after(() => { throw new Error('after'); }); test('inner', () => {}); });",
  'a describe body that throws in the first run only': () => {
    const marker = JSON.stringify(tmp('prepr-ra-su-x-', 'ran'));
    return "test('other', () => {});\nif (!existsSync(" + marker + ")) { writeFileSync(" + marker + ", 'x'); " + bodyThrows + " }";
  },
};

for (const [shape, source] of Object.entries(NAMES_NO_TEST)) {
  test(`SU: ${shape} is no FLAKE: no rerun, the gate stays FAIL`, async () => {
    const dir = makeRepo({
      'scripts/skills/x.test.mjs': "import { test, describe, after } from 'node:test';\nimport { existsSync, writeFileSync } from 'node:fs';\n" + source() + '\n',
      'scripts/skills/y.test.mjs': flakyFile(tmp('prepr-ra-su-y-', 'ran')),
    });
    const r = await prePr(dir, realChildren);
    const gate = r.gate('skills-tests');
    assert.equal(gate.status, 'FAIL', r.run.lines.join('\n'));
    assert.ok(r.run.lines.some((l) => l.includes('no rerun alone: x.test.mjs has a failure that names no test')), r.run.lines.join('\n'));
    assert.equal(r.stamp(), null);
  });
}

// ---------- CodeRabbit at 7db18715 (PR 1006): two ways a real failure passed as a FLAKE ----------
test('CR1 (Major): a flaky leaf beside a describe body that always throws is no FLAKE', async () => {
  const marker = JSON.stringify(tmp('prepr-ra-cr1-', 'ran'));
  const leaf = "test('flaky leaf', () => { if (!existsSync(" + marker + ")) { writeFileSync(" + marker + ", 'x'); throw new Error('first'); } });\n";
  const dir = makeRepo({ 'scripts/skills/m.test.mjs': imports + leaf + bodyThrows + '\n' });
  const r = await prePr(dir, realChildren);
  const gate = r.gate('skills-tests');
  assert.equal(gate.status, 'FAIL', r.run.lines.join('\n'));
  assert.doesNotMatch(gate.detail, /^FLAKE/);
  assert.ok(r.run.lines.some((l) => l.includes('no rerun alone: m.test.mjs has a suite failure')), r.run.lines.join('\n'));
  assert.equal(r.stamp(), null);
});

test('CR2 (Minor): two tests with one name, one skipped alone, do not let a failed test pass', async () => {
  const marker = JSON.stringify(tmp('prepr-ra-cr2-', 'ran'));
  const again = "const again = existsSync(" + marker + ");\n";
  const second = "test('same', { skip: again }, () => { writeFileSync(" + marker + ", 'x'); throw new Error('first'); });\n";
  const dir = makeRepo({ 'scripts/skills/dup.test.mjs': imports + again + "test('same', () => {});\n" + second });
  const r = await prePr(dir, realChildren);
  const gate = r.gate('skills-tests');
  assert.equal(gate.status, 'FAIL', r.run.lines.join('\n'));
  assert.match(gate.detail, /^REAL scripts\/skills\/dup\.test\.mjs/);
  assert.equal(r.stamp(), null);
});

// ---------- seat ruling 2026-12-09: the coordination-tests gate cap (folded into PR 1006) ----------
// Measured alone at load 34-42 (.claudedocs/e2e-prepr-sampler-small-runs/gate-timing-2026-12-09.log): 321.0 s on clean main
// (adfa02d7) and 346.5 s on the sampler card. The cap was 5 min (300 s), so every PR that touched scripts/coordination timed out.
test('CG1: the coordination-tests gate allows 25 minutes (a run passed 10 minutes on 12-25 with one stopwatch row red, HB9)', () => {
  const gate = PRE.SURFACES.flatMap((s) => s.gates ?? []).find((g) => g.id === 'coordination-tests');
  assert.ok(gate, 'the gate exists');
  assert.ok(gate.timeoutMs > 346_500, `the limit ${gate.timeoutMs / 1000} s is under the measured 346.5 s`);
  assert.equal(gate.timeoutMs, 25 * 60_000);
});

test('CT6 (E5, PT3): a directory named like a test file and a junction out of the checkout are refused', () => {
  const dir = makeRepo({ 'scripts/skills/dir.test.mjs/inside.txt': 'x\n' });
  const outside = tmp('prepr-ra-out-');
  writeFileSync(path.join(outside, 'o.test.mjs'), '// o\n');
  symlinkSync(outside, path.join(dir, 'scripts', 'link'), 'junction');
  for (const rel of ['scripts/skills/dir.test.mjs', 'scripts/link/o.test.mjs']) {
    assert.match(failedFiles(failTap(dir, [rel]).stdout, dir).reason ?? '', /not a test file of this checkout/, rel);
  }
});

// Card faster-test-runs: row B1k lives in pre-pr.cases.mjs, which its four shard files import. TAP names the cases file, so the gate had
// "no rerun alone" and the run was lost; the note also lost the error text of the row.
const NAME = 'B1k (a+b) # 1: a row of the cases file';
const casesRepo = (body) => makeRepo({
  'scripts/skills/x.cases.mjs': `${imports}const nodeTest = test;\nlet n = 0;\nconst row = (...a) => { const mine = n % 2 === globalThis.SHARD; n += 1; if (mine) nodeTest(...a); };\nrow('other row', () => {});\nrow(${JSON.stringify(NAME)}, () => { ${body} });\n`,
  'scripts/skills/x-shard-1.test.mjs': "globalThis.SHARD = 0;\nawait import('./x.cases.mjs');\n",
  'scripts/skills/x-shard-2.test.mjs': "globalThis.SHARD = 1;\nawait import('./x.cases.mjs');\n",
});
const SHARDS = ['--test', 'scripts/skills/x-shard-1.test.mjs', 'scripts/skills/x-shard-2.test.mjs'];

test('CM1: a failed row of a cases file runs alone through its shard files and is a FLAKE when it passes there', async () => {
  const marker = JSON.stringify(tmp('prepr-ra-cm1-', 'ran'));
  const dir = casesRepo(`const again = existsSync(${marker}); writeFileSync(${marker}, 'x'); if (!again) throw new Error('first time only');`);
  const { result, calls } = await direct(dir, SHARDS);
  assert.equal(result.status, 'PASS', `${result.detail} ${result.notes.join(' | ')}`);
  assert.deepEqual(result.flakes, ['scripts/skills/x.cases.mjs']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, SHARDS, 'the alone run holds every shard file, whole');
});

test('CM4: a row that fails only after an earlier row of its shard is REAL: the alone run runs the shard files whole', async () => {
  const dir = casesRepo("if (globalThis.LEAK) throw new Error('state of an earlier row');");
  const cases = path.join(dir, 'scripts/skills/x.cases.mjs');
  // Rows 0 and 2 go to one shard, rows 1 and 3 to the other: the leaker is row 1, the failing row moves to row 3.
  writeFileSync(cases, readFileSync(cases, 'utf8').replace(`row(${JSON.stringify(NAME)}`, `row('leaker', () => { globalThis.LEAK = true; });\nrow('pad', () => {});\nrow(${JSON.stringify(NAME)}`));
  const { result } = await direct(dir, SHARDS);
  assert.equal(result.status, 'FAIL', result.detail);
  assert.match(result.detail, /^REAL scripts\/skills\/x\.cases\.mjs/);
});

// One whole shard of pre-pr.cases.mjs took 331 s alone under load, past the cap of one test file.
test('CM5: the alone run of a cases file may use the whole time of the alone runs, not the cap of one file', async () => {
  const gate = { ...gateFor(...SHARDS), timeoutMs: 120_000 };
  const dir = casesRepo('');
  const first = { status: 'FAIL', detail: 'exit 1: x', notes: [], output: failTap(dir, ['scripts/skills/x.cases.mjs']).stdout };
  const calls = [];
  await rerunAlone({ gate, first, root: dir, exec: (spec) => { calls.push(spec); return PASS_TAP; }, limits: { fileMs: 1_000, totalMs: 60_000 } });
  assert.ok(calls[0].timeoutMs > 1_000 && calls[0].timeoutMs <= 60_000, `${calls[0].timeoutMs} ms`);
});

test('CM2: a row of a cases file that fails alone too stays REAL', async () => {
  const { result } = await direct(casesRepo("throw new Error('always');"), SHARDS);
  assert.equal(result.status, 'FAIL');
  assert.match(result.detail, /^REAL scripts\/skills\/x\.cases\.mjs/);
});

test('CM3: the note of a failed row holds its error text, also when the output of the gate is long', async () => {
  const { first } = await direct(casesRepo("throw new Error('the hook denied at its deadline');"), SHARDS);
  // Anchored: the raw TAP line of the output tail starts with spaces and names no row.
  assert.ok(first.notes.some((l) => /^error: B1k .*the hook denied at its deadline/.test(l)), first.notes.join('\n'));
});

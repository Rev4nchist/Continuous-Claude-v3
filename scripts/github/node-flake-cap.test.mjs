// Card node-flake-ledger (E1 of the prepr-rerun-alone counsel). A node --test file that FLAKEs a second time in 7 days fails the gate, as the hooks-vitest
// flake ledger does. The record is the gate log (pre-pr-gates.jsonl): each step row already names its `flakes`.
// Run: node --test scripts/github/node-flake-cap.test.mjs
//
// How it can fail, one test each:
//   C1 a file that flaked in an earlier run of the last 7 days and flakes again still passes the gate
//   C2 a first flake (no earlier row) fails the gate
//   C3 a flake older than 7 days is counted
//   C4 a flake of another file is counted
//   C5 a result with no flake in this run fails because the log holds old rows
//   C6 an unreadable log fails the gate (it must pass with a warning: the cap only adds fails)
//   C7 rows of the same run_id as this run, or two steps of one earlier run, are counted more than once
//   C8 end to end through pre-pr: a repeat flake fails the gate, there is no stamp and the run is not ok
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as PRE from './pre-pr.mjs';
import { applyFlakeCap, flakeCap } from './lib/node-flake-cap.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CONFIG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8'));
const REVIEW_MD = readFileSync(path.join(REPO_ROOT, 'REVIEW.md'), 'utf8');
const tmp = (prefix, file = '') => path.join(mkdtempSync(path.join(os.tmpdir(), prefix)), file);
// Never write Dave's real gate log or paid ledger.
process.env.PRE_PR_GATE_LOG = tmp('node-flake-cap-gatelog-env-', 'pre-pr-gates.jsonl');
// A failing run drops carried rows through the decision store; the account store is Dave's live one (seat review, item A).
process.env.CCV3_DECISIONS_FILE = tmp('node-flake-cap-decisions-env-', 'decisions.json');

const NOW = new Date('2026-12-09T20:00:00Z');
const DAY = 86_400_000;
const A = 'scripts/skills/a.test.mjs';
const B = 'scripts/skills/b.test.mjs';
const ago = (days) => new Date(NOW.getTime() - days * DAY).toISOString();
const row = (runId, daysAgo, flakes, step = 'gate:skills-tests') => ({ ts: ago(daysAgo), branch: 'b', head: 'h', base: 'main', run_id: runId, step, status: 'PASS', ms: 1, detail: '', ...(flakes ? { flakes } : {}) });
const logFile = (rows) => {
  const file = tmp('node-flake-cap-log-', 'g.jsonl');
  writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return file;
};
const flakyPass = () => ({ step: 'gate:skills-tests', status: 'PASS', detail: `FLAKE ${A} (passed alone; the suite run said exit 1: # fail 1)`, notes: [`FLAKE ${A} - failed in the suite, passed alone`], flakes: [A] });

test('C1: a file that flaked in an earlier run of the last 7 days and flakes again: the gate FAILs and names the file and the count', () => {
  const rows = [row('r1', 2, [A])];
  assert.deepEqual(flakeCap({ flakes: [A], rows, runId: 'now', now: NOW }), [{ file: A, count: 2 }]);
  const r = applyFlakeCap(flakyPass(), { logFile: logFile(rows), runId: 'now', now: NOW });
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /FLAKE LEDGER FAIL scripts\/skills\/a\.test\.mjs \(2 in 7 days\)/);
  assert.deepEqual(r.flakes, [A], 'the flake stays named in the row and the stamp');
});

test('C2: a first flake (no earlier row) stays a PASS', () => {
  assert.deepEqual(flakeCap({ flakes: [A], rows: [], runId: 'now', now: NOW }), []);
  const r = applyFlakeCap(flakyPass(), { logFile: logFile([row('r1', 1, null)]), runId: 'now', now: NOW });
  assert.equal(r.status, 'PASS');
  assert.equal(r.detail, flakyPass().detail);
});

test('C3: a flake 8 days ago is outside the 7 day window', () => {
  assert.deepEqual(flakeCap({ flakes: [A], rows: [row('r1', 8, [A])], runId: 'now', now: NOW }), []);
  assert.equal(applyFlakeCap(flakyPass(), { logFile: logFile([row('r1', 8, [A])]), runId: 'now', now: NOW }).status, 'PASS');
});

test('C4: an earlier flake of another file does not count', () => {
  assert.deepEqual(flakeCap({ flakes: [A], rows: [row('r1', 1, [B])], runId: 'now', now: NOW }), []);
});

test('C5: no flake in this run: two old rows for the file never fail it', () => {
  const rows = [row('r1', 1, [A]), row('r2', 2, [A])];
  assert.deepEqual(flakeCap({ flakes: [], rows, runId: 'now', now: NOW }), []);
  const clean = { step: 'gate:skills-tests', status: 'PASS', detail: 'ok', notes: [] };
  assert.deepEqual(applyFlakeCap(clean, { logFile: logFile(rows), runId: 'now', now: NOW }), clean);
});

test('C6: an unreadable log (a folder in place of the file) leaves the PASS and adds one warning note', () => {
  const dir = tmp('node-flake-cap-dir-');
  mkdirSync(dir, { recursive: true });
  const r = applyFlakeCap(flakyPass(), { logFile: dir, runId: 'now', now: NOW });
  assert.equal(r.status, 'PASS');
  assert.ok(r.notes.some((n) => /flake cap: the gate log cannot be read/.test(n)), JSON.stringify(r.notes));
});

test('C7: rows of this run are not earlier runs, and two steps of one earlier run count once', () => {
  assert.deepEqual(flakeCap({ flakes: [A], rows: [row('now', 0.1, [A])], runId: 'now', now: NOW }), [], 'this run is not an earlier run');
  const rows = [row('r1', 2, [A], 'gate:skills-tests'), row('r1', 2, [A], 'gate:other-tests')];
  assert.deepEqual(flakeCap({ flakes: [A], rows, runId: 'now', now: NOW }), [{ file: A, count: 2 }], 'one earlier run, so the count is 2, not 3');
  const three = [...rows, row('r2', 3, [A])];
  assert.deepEqual(flakeCap({ flakes: [A], rows: three, runId: 'now', now: NOW }), [{ file: A, count: 3 }]);
});

// ---------- C8: through pre-pr, with a fake TAP ----------
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
function makeRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'node-flake-cap-repo-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, '.gitignore'), '.claude/cache/\n');
  writeFileSync(path.join(dir, 'REVIEW.md'), REVIEW_MD);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feat/x');
  for (const name of [A, B, 'scripts/skills/x.cases.mjs']) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), '// t\n');
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'work');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'green');
  return dir;
}
const NO_ENV = ({ gates }) => ({ fail: null, others: [], note: null, blocked: new Set(), gates });
const SUMMARY_OK = () => ({ result: { step: 'summary', status: 'PASS', detail: 'stub summary', notes: [] }, sha: 'a'.repeat(64), ok: true });
const OK = { status: 0, stdout: 'ran\nTests  1 passed (1)\n', stderr: '' };
const ev = (...objs) => `${objs.map((o) => JSON.stringify(o)).join('\n')}\n`;
const USAGE_OK = ev({ type: 'usage', remaining: 5, fullCapacityInMs: 0 });
const NDJSON_OK = ev({ type: 'review_context', workingDirectory: '/x', currentBranch: 'feat/x', baseBranch: 'main', expectedDuration: 1 }, { type: 'complete', status: 'review_completed', findings: 0, outcome: 'completed' });
const body = (red, head) => `## Evidence\n\nProof type: harness\n\nRED: \`x\` @ ${red}\n\`\`\`text\nred\n\`\`\`\n\nGREEN: \`x\` @ ${head}\n\`\`\`text\ngreen\n\`\`\`\n`;
const loc = (dir, rel) => `  location: '${path.join(dir, rel).replace(/\\/g, '\\\\')}:3:1'`;
const FAIL_TAP = (dir) => ({ status: 1, stderr: '', stdout: `not ok 1 - row 1\n  ---\n${loc(dir, A)}\n  failureType: 'testCodeFailure'\n  ...\n# tests 9\n# pass 8\n# fail 1\n# cancelled 0\n` });
const PASS_TAP = { status: 0, stdout: 'ok 1 - row 1\nok 2 - row 2\n# tests 3\n# pass 3\n# fail 0\n# cancelled 0\n', stderr: '' };

async function prePr(dir, gateLogPath) {
  const exec = (spec) => {
    if (spec.id !== 'skills-tests') return OK;
    return spec.args.at(-1).includes('*') ? FAIL_TAP(dir) : PASS_TAP;
  };
  const run = await PRE.runPrePr({
    root: dir, base: 'main', config: CONFIG, now: new Date(), exec, fetch: () => null, guardLog: () => {}, envCheck: NO_ENV,
    ledgerPath: tmp('node-flake-cap-ledger-', 'coderabbit-paid.jsonl'), crStore: null, gateLogPath, log: () => {},
    osvLockfiles: [], findOsv: () => null, findPssa: () => null, summaryCheck: SUMMARY_OK, bodyText: body(git(dir, 'rev-parse', 'HEAD~1'), git(dir, 'rev-parse', 'HEAD')),
    crRunner: (o) => ({ status: 0, stdout: o.args[0] === 'usage' ? USAGE_OK : NDJSON_OK, stderr: '' }),
  });
  return { run, gate: run.results.find((r) => r.step === 'gate:skills-tests'), stampExists: existsSync(path.join(dir, PRE.STAMP_REL)) };
}

test('C8: through pre-pr, a file that flaked 2 days ago and flakes again FAILs the gate: no stamp, the run is not ok', async () => {
  const dir = makeRepo();
  const seeded = logFile([{ ...row('earlier-run', 0, [A]), ts: new Date(Date.now() - 2 * DAY).toISOString() }]);
  const r = await prePr(dir, seeded);
  assert.equal(r.gate.status, 'FAIL', r.run.lines.join('\n'));
  assert.match(r.gate.detail, /FLAKE LEDGER FAIL scripts\/skills\/a\.test\.mjs \(2 in 7 days\)/);
  assert.equal(r.run.ok, false);
  assert.equal(r.stampExists, false);
});

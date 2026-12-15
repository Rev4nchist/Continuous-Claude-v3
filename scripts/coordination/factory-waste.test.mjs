// Tests for factory-waste.mjs (card factory-waste-detector): count pre-pr runs that kept going after a FAIL they cannot fix.
// Run: node --test scripts/coordination/factory-waste.test.mjs
// The script reads two logs and prints. Each test writes fixture logs in a temp folder and runs the real CLI.
//
// How the detector can fail, and the test that catches it (written before the code):
//   the three slow behind runs of 2026-11-28 print no run or the wrong minutes                    -> W1
//   a run that failed fast (under 2 minutes) is counted as waste                                  -> W2
//   a slow run that failed on a step the run CAN fix (gate:hooks-vitest) is counted as waste      -> W3
//   runs that started behind fork/main are counted by gate rows, not by distinct run                -> W4
//   FAIL classes are not split by step and by day                                                  -> W5
//   CARD OFFER prints at two of a class in a day, or does not print at three                       -> W6
//   --json is not valid JSON, or the default output is more than one line when there is no offer   -> W7
//   a blank or broken log line stops the run, or a missing log gives exit 0                        -> W8
//   the detector writes to a log                                                                    -> W9
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'factory-waste.mjs');
const MIN = 60 * 1000;
const NOON = Date.parse('2026-11-28T18:00:00Z'); // midday in Central time, so the local day is stable

function gate(i, step, status, tsMs = NOON, head = `h${i}`.padEnd(8, '0')) {
  return { ts: new Date(tsMs).toISOString(), head: head + 'ffffffffffffffffffffffffffffffff'.slice(head.length), run_id: `run-${i}`, step, status };
}
function runEnd(i, failing, minutes, tsMs = NOON) {
  return { ts: tsMs, event: 'end', pid: 100 + i, head: `h${i}`.padEnd(8, '0'), result: failing ? 'FAIL' : 'PASS', failing, minutes };
}
function setup(gates, runs) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'factory-waste-'));
  const g = path.join(dir, 'pre-pr-gates.jsonl');
  const r = path.join(dir, 'runs.jsonl');
  writeFileSync(g, gates.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n');
  writeFileSync(r, runs.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') + '\n');
  return { dir, g, r };
}
function run(files, extra = []) {
  const res = spawnSync(process.execPath, [SCRIPT, '--gates', files.g, '--runs', files.r, '--days', '3650', ...extra], { encoding: 'utf8' });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

test('W1: three slow behind runs print with about 21 lost minutes', () => {
  const f = setup(
    [gate(1, 'git:behind', 'FAIL'), gate(2, 'git:behind', 'FAIL'), gate(3, 'git:behind', 'FAIL')],
    [runEnd(1, 'git:behind', 7), runEnd(2, 'git:behind', 8), runEnd(3, 'git:behind', 6)],
  );
  try {
    const res = run(f, ['--json']);
    assert.equal(res.code, 0, res.err);
    const j = JSON.parse(res.out);
    assert.equal(j.slowRuns.length, 3);
    assert.equal(Math.round(j.lostMinutes), 21);
    assert.deepEqual(j.slowRuns.map((x) => x.failing), ['git:behind', 'git:behind', 'git:behind']);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W2: fast fails print no waste', () => {
  const f = setup([gate(1, 'git:behind', 'FAIL'), gate(2, 'git:clean', 'FAIL')], [runEnd(1, 'git:behind', 0.1), runEnd(2, 'git:clean', 1.9)]);
  try {
    const j = JSON.parse(run(f, ['--json']).out);
    assert.equal(j.slowRuns.length, 0);
    assert.equal(j.lostMinutes, 0);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W3: a slow run that failed on a fixable step is not waste', () => {
  const f = setup([gate(1, 'gate:hooks-vitest', 'FAIL')], [runEnd(1, 'gate:hooks-vitest', 30)]);
  try {
    assert.equal(JSON.parse(run(f, ['--json']).out).slowRuns.length, 0);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W4: started-behind counts distinct runs, not gate rows', () => {
  const rows = [gate(1, 'git:behind', 'FAIL'), gate(1, 'git:behind', 'FAIL'), gate(2, 'git:behind', 'FAIL'), gate(3, 'git:behind', 'PASS')];
  const f = setup(rows, [runEnd(1, 'git:behind', 0), runEnd(2, 'git:behind', 0)]);
  try {
    assert.equal(JSON.parse(run(f, ['--json']).out).startedBehind, 2);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W5: FAIL classes are split by step and by day', () => {
  const day2 = NOON + 24 * 60 * MIN;
  const f = setup(
    [gate(1, 'git:behind', 'FAIL'), gate(2, 'git:clean', 'FAIL'), gate(3, 'git:behind', 'FAIL', day2), gate(4, 'gate:hooks-vitest', 'FAIL', day2), gate(5, 'git:behind', 'PASS')],
    [],
  );
  try {
    const c = JSON.parse(run(f, ['--json']).out).failClasses;
    const days = Object.keys(c).sort();
    assert.equal(days.length, 2);
    assert.deepEqual(c[days[0]], { 'git:behind': 1, 'git:clean': 1 });
    assert.deepEqual(c[days[1]], { 'git:behind': 1, 'gate:hooks-vitest': 1 });
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W6: CARD OFFER prints at three of a class in one day, not at two', () => {
  const two = setup([gate(1, 'git:behind', 'FAIL'), gate(2, 'git:behind', 'FAIL')], []);
  const three = setup([gate(1, 'git:behind', 'FAIL'), gate(2, 'git:behind', 'FAIL'), gate(3, 'git:behind', 'FAIL')], []);
  try {
    assert.doesNotMatch(run(two).out, /CARD OFFER/);
    const out = run(three).out;
    assert.match(out, /CARD OFFER git:behind/);
    assert.equal(JSON.parse(run(three, ['--json']).out).offers[0].step, 'git:behind');
  } finally { rmSync(two.dir, { recursive: true, force: true }); rmSync(three.dir, { recursive: true, force: true }); }
});

test('W7: --json is valid JSON and the default output is one line when there is no offer', () => {
  const f = setup([gate(1, 'git:behind', 'FAIL')], [runEnd(1, 'git:behind', 5)]);
  try {
    JSON.parse(run(f, ['--json']).out);
    const lines = run(f).out.trim().split('\n');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /slow 1/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W8: a broken line is skipped; a missing log exits 2', () => {
  const f = setup(['not json', '', gate(1, 'git:behind', 'FAIL')], ['{bad', runEnd(1, 'git:behind', 4)]);
  try {
    const res = run(f, ['--json']);
    assert.equal(res.code, 0, res.err);
    assert.equal(JSON.parse(res.out).slowRuns.length, 1);
    const missing = spawnSync(process.execPath, [SCRIPT, '--gates', path.join(f.dir, 'nope.jsonl'), '--runs', f.r], { encoding: 'utf8' });
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /nope\.jsonl/);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test('W9: the detector writes to no log', () => {
  const f = setup([gate(1, 'git:behind', 'FAIL')], [runEnd(1, 'git:behind', 5)]);
  try {
    const before = [readFileSync(f.g, 'utf8'), readFileSync(f.r, 'utf8')];
    run(f); run(f, ['--json']);
    assert.deepEqual([readFileSync(f.g, 'utf8'), readFileSync(f.r, 'utf8')], before);
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

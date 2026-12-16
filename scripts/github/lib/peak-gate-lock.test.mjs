// Card prepr-peak-gate-lock. Rows for scripts/github/lib/peak-gate-lock.mjs.
// PG1 is the card's first step: two runs enter the github-tests step at once and both hold it (today: yes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.join(HERE, 'peak-gate-lock.mjs');
const HELPER_URL = pathToFileURL(HELPER).href;
const scratch = () => mkdtempSync(path.join(tmpdir(), 'peak-gate-'));
const lockOf = (dir) => path.join(dir, 'pre-pr-peak-gate.lock');
const load = () => import(HELPER_URL);

// One child process = one pre-pr run. It holds the gate for holdMs and logs its enter and exit times.
function childRun(dir, logFile, { gate = 'github-tests', holdMs = 1200 } = {}) {
  const src = `
    import { appendFileSync } from 'node:fs';
    const { withPeakGate } = await import(${JSON.stringify(HELPER_URL)});
    const r = await withPeakGate(${JSON.stringify(gate)}, async () => {
      appendFileSync(${JSON.stringify(logFile)}, 'enter ' + process.pid + ' ' + Date.now() + '\\n');
      await new Promise((res) => setTimeout(res, ${holdMs}));
      appendFileSync(${JSON.stringify(logFile)}, 'exit ' + process.pid + ' ' + Date.now() + '\\n');
      return 'ran';
    }, { dir: ${JSON.stringify(dir)}, pollMs: 40, maxWaitMs: 20000 });
    process.stdout.write(JSON.stringify({ ok: r.ok, waitedMs: r.waitedMs }));
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', src], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
  });
}

const intervals = (logFile) => {
  const rows = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => l.split(' '));
  const byPid = new Map();
  for (const [kind, pid, ts] of rows) byPid.set(pid, { ...(byPid.get(pid) ?? {}), [kind]: Number(ts) });
  return [...byPid.values()];
};

test('PG1 two runs never hold the github-tests step at once', async () => {
  const dir = scratch();
  const logFile = path.join(dir, 'log.txt');
  try {
    const both = await Promise.all([childRun(dir, logFile), childRun(dir, logFile)]);
    assert.deepEqual(both.map((b) => b.code), [0, 0]);
    const [a, b] = intervals(logFile);
    assert.ok(a.exit <= b.enter || b.exit <= a.enter, `the holds overlap: ${JSON.stringify([a, b])}`);
    const waits = both.map((x) => JSON.parse(x.out).waitedMs).sort((x, y) => x - y);
    assert.ok(waits[1] >= 800, `the second run did not wait (waited ${waits[1]} ms)`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG2 a gate that is not a peak gate runs at once, also while a peak gate is held', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    let inner = null;
    const held = await withPeakGate('hooks-vitest', async () => {
      inner = await withPeakGate('lint-config', async () => 'free', { dir, pollMs: 20, maxWaitMs: 300 });
      return 'held';
    }, { dir, pollMs: 20, maxWaitMs: 300 });
    assert.equal(held.value, 'held');
    assert.equal(inner.ok, true);
    assert.equal(inner.value, 'free');
    assert.equal(inner.waitedMs, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG3 the three peak gates share one lock', async () => {
  const { withPeakGate, PEAK_GATES } = await load();
  assert.deepEqual([...PEAK_GATES].sort(), ['github-tests', 'hooks-vitest', 'test-scripts']);
  const dir = scratch();
  try {
    const inner = await withPeakGate('github-tests', () => withPeakGate('test-scripts', async () => 'x', { dir, pollMs: 20, maxWaitMs: 200 }), { dir, pollMs: 20, maxWaitMs: 200 });
    assert.equal(inner.value.ok, false, 'a second peak gate must wait behind the first');
    assert.equal(inner.value.reason, 'gate-lock wait');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG4 a lock whose owner process is gone is taken over at once', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    const dead = spawn(process.execPath, ['-e', ''], { windowsHide: true });
    await new Promise((r) => dead.on('close', r));
    writeFileSync(lockOf(dir), `${dead.pid} tok-dead github-tests abc1234`);
    const r = await withPeakGate('github-tests', async () => 'took', { dir, pollMs: 20, maxWaitMs: 2000 });
    assert.equal(r.ok, true);
    assert.equal(r.value, 'took');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG5 a live holder keeps its lock however old it is; the wait ends in a named FAIL', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    writeFileSync(lockOf(dir), `${process.pid} tok-live github-tests abc1234`);
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
    (await import('node:fs')).utimesSync(lockOf(dir), old, old);
    let ran = false;
    const r = await withPeakGate('test-scripts', async () => { ran = true; }, { dir, pollMs: 20, maxWaitMs: 250 });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'gate-lock wait');
    assert.match(r.detail, new RegExp(`pid ${process.pid}`));
    assert.match(r.detail, /github-tests/);
    assert.equal(ran, false, 'the gate must not run unlocked after the ceiling');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG6 release removes only this run\'s own lock', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    await withPeakGate('github-tests', async () => {
      rmSync(lockOf(dir), { force: true }); // the lock is taken away while the gate runs
      writeFileSync(lockOf(dir), `${process.pid} tok-other test-scripts def5678`); // another run holds a new lock
    }, { dir, pollMs: 20, maxWaitMs: 200 });
    assert.ok(existsSync(lockOf(dir)), 'the replacement lock must survive our release');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG7 the lock is gone after a gate throws', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    await assert.rejects(() => withPeakGate('github-tests', async () => { throw new Error('boom'); }, { dir, pollMs: 20, maxWaitMs: 200 }), /boom/);
    assert.equal(existsSync(lockOf(dir)), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG8 the wait is async: a timer on the same loop fires while the run waits', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    writeFileSync(lockOf(dir), `${process.pid} tok-live github-tests abc1234`);
    let ticks = 0;
    const t = setInterval(() => { ticks += 1; }, 20);
    await withPeakGate('test-scripts', async () => {}, { dir, pollMs: 20, maxWaitMs: 300 });
    clearInterval(t);
    assert.ok(ticks >= 5, `the event loop was blocked during the wait (ticks ${ticks})`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('PG9 the wait time is reported and the wait callback sees each gate', async () => {
  const { withPeakGate } = await load();
  const dir = scratch();
  try {
    const seen = [];
    const gate = withPeakGate('github-tests', () => new Promise((r) => setTimeout(() => r('a'), 300)), { dir, pollMs: 20, maxWaitMs: 3000 });
    await new Promise((r) => setTimeout(r, 60));
    const second = await withPeakGate('test-scripts', async () => 'b', { dir, pollMs: 20, maxWaitMs: 3000, onWait: (info) => seen.push(info) });
    await gate;
    assert.equal(second.ok, true);
    assert.ok(second.waitedMs >= 150, `waited ${second.waitedMs} ms`);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].gate, 'test-scripts');
    assert.equal(seen[0].waitedMs, second.waitedMs);
    assert.equal(seen[0].holderGate, 'github-tests');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

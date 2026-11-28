// Card coord-gate-deadline, PR 2: the decision gate has one total time limit (8500 ms from the hook start), held by the main thread while the
// work runs in a Worker. The harness kills the hook at 10 s and a killed hook gives no answer, so the call runs. The timer path must DENY.
// The Worker, the walker child and the clock are fakes here, so the rows run the same on Windows and Linux. The module under test is imported.
import { test, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

const spawnMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({ ...((await importOriginal()) as object), spawn: spawnMock.fn }));

import { GATE_TOTAL_MS, realDeps, runGate, walkerTimeoutFor, withParsed } from '../decision-gate.js';
import { WALKER_BUDGET_MS } from '../shared/shell-ast.js';

const PAYLOAD = JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: 'git push fork main' }, cwd: 'C:/x' });

/** A fake walker child that never answers. */
function walkerNeverAnswering(): unknown {
  const cp = new EventEmitter() as EventEmitter & { stdout: EventEmitter & { setEncoding: () => void }; stdin: EventEmitter & { end: () => void }; kill: () => void; pid: number };
  cp.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
  cp.stdin = Object.assign(new EventEmitter(), { end: () => undefined });
  cp.kill = () => undefined;
  cp.pid = 5150;
  return cp;
}

/** A fake Worker: the test emits its events. */
function fakeWorker(): EventEmitter & { terminate: ReturnType<typeof vi.fn<() => Promise<number>>> } {
  return Object.assign(new EventEmitter(), { terminate: vi.fn<() => Promise<number>>(async () => 0) });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); spawnMock.fn.mockReset(); });

// ---- the walker gets the smaller of its own limit and the time left minus a margin

test('walkerTimeoutFor gives the walker its own limit when much time is left, else the time left minus 500 ms, never below 0', () => {
  // Breaks when: the margin is dropped (a walker then ends exactly at the gate limit and the deny has no time to be written) or the result goes negative.
  expect(walkerTimeoutFor(20_000)).toBe(WALKER_BUDGET_MS);
  expect(walkerTimeoutFor(3000)).toBe(2500);
  expect(walkerTimeoutFor(500)).toBe(0);
  expect(walkerTimeoutFor(-50)).toBe(0);
});

test('withParsed passes the walker the time left minus 500 ms: a walker that never answers ends at 2500 ms when 3000 ms are left', async () => {
  // Breaks when: withParsed ignores the gate's time left. The walker then runs its full 6000 ms and outlives the gate.
  spawnMock.fn.mockImplementation(walkerNeverAnswering);
  const start = Date.now();
  const deps = { ...realDeps({ start }), gateLeft: () => start + 3000 - Date.now() };
  let settled = false;
  const pending = withParsed(PAYLOAD, deps).then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(2600);
  expect(settled).toBe(true);
  await pending;
});

test('withParsed does not start a walker when no time is left (the read fails closed at once)', async () => {
  // Breaks when: a child is spawned with a timeout of 0 or below and then waits unbounded, or the read is skipped and the call is allowed.
  spawnMock.fn.mockImplementation(walkerNeverAnswering);
  const start = Date.now();
  const deps = { ...realDeps({ start }), gateLeft: () => 400 };
  let settled = false;
  const pending = withParsed(PAYLOAD, deps).then((d) => { settled = true; return d; });
  await vi.advanceTimersByTimeAsync(50);
  expect(settled).toBe(true);
  expect(spawnMock.fn).not.toHaveBeenCalled();
  const d = await pending;
  expect(d.parsed?.byDialect.pwsh?.ok).toBe(false);
});

// ---- the total limit and the timer path

function run(worker: ReturnType<typeof fakeWorker>, over: Partial<Parameters<typeof runGate>[0]> = {}) {
  const kill = vi.fn();
  const log = vi.fn();
  const spawnWorker = vi.fn(() => worker);
  const start = over.start ?? Date.now();
  const result = runGate({ raw: PAYLOAD, start, spawnWorker, kill, log, ...over });
  return { result, kill, log, spawnWorker };
}

test('the limit is 8500 ms and the walker margin leaves room under the 10 s kill of the harness', () => {
  expect(GATE_TOTAL_MS).toBe(8500);
});

test('a Worker that answers in time gives its text, and the timer does not fire', async () => {
  // Breaks when: the answer is dropped or the timer outlives the run (a second output would follow).
  const worker = fakeWorker();
  const { result, log } = run(worker);
  await vi.advanceTimersByTimeAsync(120);
  worker.emit('message', { type: 'out', text: '{"answer":1}' });
  expect(await result).toBe('{"answer":1}');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(log).not.toHaveBeenCalled();
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

test('a Worker that does not answer by 8500 ms from the hook start gives one deny, one guard-log row, and never an allow', async () => {
  // Breaks when: the timer path allows ('{}'), logs twice, or counts from the Worker start instead of the hook start.
  const worker = fakeWorker();
  const start = Date.now() - 3000; // 3000 ms went before the Worker began (stdin read, parse of the payload)
  const { result, log } = run(worker, { start });
  await vi.advanceTimersByTimeAsync(5499);
  expect(log).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2);
  const out = await result;
  expect(out).not.toBe('{}');
  expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(log).toHaveBeenCalledTimes(1);
  expect(String(log.mock.calls[0][0])).toMatch(/^gate-deadline: 85\d\d$/);
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

test('walker children still open at the limit are killed, and a child that already closed is not (its pid can belong to another process by then)', async () => {
  // Breaks when: a child is left running after the gate answered, or a closed child's pid is killed.
  const worker = fakeWorker();
  const { result, kill } = run(worker);
  worker.emit('message', { type: 'walker', pid: 4242, state: 'start' });
  worker.emit('message', { type: 'walker', pid: 4343, state: 'start' });
  worker.emit('message', { type: 'walker', pid: 4343, state: 'end' });
  await vi.advanceTimersByTimeAsync(8600);
  await result;
  expect(kill.mock.calls.map((c) => c[0])).toEqual([4242]);
});

test('the walker children are killed on the answer path too', async () => {
  // Breaks when: the kill runs only on the timer path. A child that is still open when the Worker answers would run on after the hook ends.
  const worker = fakeWorker();
  const { result, kill } = run(worker);
  worker.emit('message', { type: 'walker', pid: 4242, state: 'start' });
  worker.emit('message', { type: 'out', text: '{}' });
  await result;
  expect(kill.mock.calls.map((c) => c[0])).toEqual([4242]);
});

test('a Worker that fails with an error gives an allow and exactly one gate-worker guard-log row (the verdict of main().catch, seat ruling 12:17)', async () => {
  // Breaks when: a Worker bug turns into a deny of every command (the harm this card stops), or the row is not written, or it is written twice.
  const worker = fakeWorker();
  const { result, log, kill } = run(worker);
  worker.emit('message', { type: 'walker', pid: 4242, state: 'start' });
  worker.emit('error', new Error('boom'));
  expect(await result).toBe('{}');
  expect(log).toHaveBeenCalledTimes(1);
  expect(String(log.mock.calls[0][0])).toMatch(/^gate-worker: .*boom/);
  expect(kill.mock.calls.map((c) => c[0])).toEqual([4242]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(log).toHaveBeenCalledTimes(1);
});

test('a Worker that exits with no answer gives an allow and exactly one gate-worker row', async () => {
  // Breaks when: an exit with no message leaves the promise open until the harness kills the hook, or it is denied.
  const worker = fakeWorker();
  const { result, log } = run(worker);
  worker.emit('exit', 1);
  expect(await result).toBe('{}');
  expect(log).toHaveBeenCalledTimes(1);
  expect(String(log.mock.calls[0][0])).toMatch(/^gate-worker: exit 1/);
});

test('a Worker that cannot start gives an allow and one gate-worker row', async () => {
  // Breaks when: the throw of the Worker constructor is not caught (the main thread then ends with no answer).
  const log = vi.fn();
  const out = await runGate({ raw: PAYLOAD, start: Date.now(), spawnWorker: () => { throw new Error('no thread'); }, kill: vi.fn(), log });
  expect(out).toBe('{}');
  expect(log).toHaveBeenCalledTimes(1);
  expect(String(log.mock.calls[0][0])).toMatch(/^gate-worker: no thread/);
});

test('an exit after the answer changes nothing', async () => {
  // Breaks when: the normal exit of a finished Worker counts as a failure and a second output follows.
  const worker = fakeWorker();
  const { result, log } = run(worker);
  worker.emit('message', { type: 'out', text: '{"ok":true}' });
  worker.emit('exit', 0);
  expect(await result).toBe('{"ok":true}');
  expect(log).not.toHaveBeenCalled();
});

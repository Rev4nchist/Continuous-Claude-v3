import { EventEmitter } from 'node:events';

import { expect, test } from '@playwright/test';

import { createCancellation } from './harness/cancel.mjs';

/**
 * The harness drops its scratch database when the run is cancelled (card agentic-os-redesign, carried CodeRabbit CLI findings
 * run-scratch.mjs:207 and :227, seat ruling 2026-11-28 09:54).
 *
 * Node ends a process on SIGINT or SIGTERM without running a `finally` block. The harness had no handler, so a Ctrl+C during the
 * Playwright run left the scratch database allocated. createCancellation is the handler: the harness registers its cleanups
 * (stop the child, drop the database, close the log) and a signal runs them once, in reverse order, then exits with 128 + the signal.
 *
 * The spec uses a fake process (an EventEmitter with an exit spy), so it needs no real signal. A real signal cannot be sent to a
 * handler on every platform: on Windows only a console Ctrl+C reaches it.
 *
 * Breaks when: a signal no longer runs the cleanups, runs them twice, runs them in the order they were added, stops at a cleanup
 * that throws, exits before an async cleanup ends, or leaves its listeners on the process after dispose.
 */
function fake() {
  const proc = Object.assign(new EventEmitter(), { exit: (code: number) => { exits.push(code); } });
  const exits: number[] = [];
  return { proc, exits };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('C1 SIGINT runs the cleanups in reverse order, waits for each, then exits 130', async () => {
  const { proc, exits } = fake();
  const log: string[] = [];
  const cancel = createCancellation({ proc });
  cancel.add(async () => { await tick(); log.push('drop database'); });
  cancel.add(() => { log.push('stop child'); });
  proc.emit('SIGINT');
  await cancel.finished;
  expect(log).toEqual(['stop child', 'drop database']);
  expect(exits).toEqual([130]);
});

test('C2 SIGTERM exits 143', async () => {
  const { proc, exits } = fake();
  const cancel = createCancellation({ proc });
  proc.emit('SIGTERM');
  await cancel.finished;
  expect(exits).toEqual([143]);
});

test('C3 a cleanup that throws does not stop the others', async () => {
  const { proc, exits } = fake();
  const log: string[] = [];
  const cancel = createCancellation({ proc });
  cancel.add(() => { log.push('drop database'); });
  cancel.add(() => { throw new Error('child already gone'); });
  proc.emit('SIGINT');
  await cancel.finished;
  expect(log).toEqual(['drop database']);
  expect(exits).toEqual([130]);
});

test('C4 a second signal while the cleanups run changes nothing', async () => {
  const { proc, exits } = fake();
  let runs = 0;
  const cancel = createCancellation({ proc });
  cancel.add(async () => { runs += 1; await tick(); });
  proc.emit('SIGINT');
  proc.emit('SIGTERM');
  await cancel.finished;
  expect(runs).toBe(1);
  expect(exits).toEqual([130]);
});

test('C5 a removed cleanup does not run, and dispose leaves no listener on the process', async () => {
  const { proc, exits } = fake();
  const log: string[] = [];
  const cancel = createCancellation({ proc });
  const remove = cancel.add(() => { log.push('removed'); });
  cancel.add(() => { log.push('kept'); });
  remove();
  proc.emit('SIGINT');
  await cancel.finished;
  expect(log).toEqual(['kept']);
  expect(exits).toEqual([130]);

  const second = fake();
  const other = createCancellation({ proc: second.proc });
  other.dispose();
  expect(second.proc.listenerCount('SIGINT') + second.proc.listenerCount('SIGTERM') + second.proc.listenerCount('SIGBREAK')).toBe(0);
});

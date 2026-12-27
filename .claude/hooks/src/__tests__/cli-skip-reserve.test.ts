/**
 * cli-skip-reserve: the real reservation file and the real decision store, in a temp folder (card tap-spend-after-create).
 * The pre-pr-gate rows use a double; these rows prove the code behind it. Never touches the live store: CCV3_DECISIONS_FILE points into a temp folder.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionReserve, decisionSettle, reservePath, RESERVE_TTL_MS } from '../shared/cli-skip-reserve.js';
import { decisionRead, decisionRecord, offerWrite } from '../shared/decisions-store.js';

const KEY = 'Rev4nchist/Continuous-Claude-v3@feat/x';
const HEAD = 'c'.repeat(40);
const LABEL = 'Skip the CLI review for this head';
const T0 = 1_800_000_000_000;
let dir = '';
let env: NodeJS.ProcessEnv;
const tap = { step: 'cli-skip' as const, key: KEY, head: HEAD, label: LABEL };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cli-skip-reserve-'));
  env = { ...process.env, CCV3_DECISIONS_FILE: join(dir, 'decisions.json') };
  process.env.CCV3_DECISIONS_FILE = env.CCV3_DECISIONS_FILE;
  // The store records a tap only for an open offer. Both the store and its decision log sit in the temp folder (the log follows the store file).
  const spec = { header: 'CLI run', question: 'Skip?', options: [{ label: LABEL }, { label: 'Keep the CLI review' }] };
  expect(offerWrite({ step: tap.step, key: tap.key, head: tap.head, spec }).ok).toBe(true);
  expect(decisionRecord({ ...tap, entry: 'test' }).ok).toBe(true);
});
afterEach(() => {
  delete process.env.CCV3_DECISIONS_FILE;
  rmSync(dir, { recursive: true, force: true });
});

describe('R: the reservation file', () => {
  it('R0: the test store is the temp one, never the live store', () => {
    // Breaks when: a test writes to ~/.claude/state (the 7 inert rows slip of 12-15).
    expect(reservePath(env).startsWith(dir)).toBe(true);
    expect(decisionRead(tap)?.label).toBe(LABEL);
  });

  it('R1: reserving leaves the tap in the store; a second call is refused while the first holds', () => {
    // Breaks when: reserve spends the tap, or two creates can hold one tap.
    expect(decisionReserve({ ...tap, toolUseId: 'a', now: T0, env })).toEqual({ ok: true });
    expect(decisionRead(tap)).not.toBeNull();
    // The reason is part of the contract: pre-pr-gate shows its own text for "reserved" (critic M5).
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, env })).toEqual({ ok: false, reason: 'reserved' });
  });

  it('R2: spend uses the decision up; a later reserve and a second spend find nothing', () => {
    // Breaks when: settle(spend) does not go through decisionUse (one tap, two PRs).
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' })).toEqual({ ok: true });
    expect(decisionRead(tap)).toBeNull();
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' }).ok).toBe(false);
  });

  it('R3: release frees the tap for the next create and spends nothing', () => {
    // Breaks when: release keeps the row or removes the decision.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    expect(decisionSettle({ toolUseId: 'a', outcome: 'release' })).toEqual({ ok: true });
    expect(decisionRead(tap)).not.toBeNull();
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, env }).ok).toBe(true);
  });

  it('R4: a reservation expires after ten minutes; a void one (a logged deny) is replaced at once', () => {
    // Breaks when: the age or the voidIf test is missing.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + RESERVE_TTL_MS - 1, env }).ok).toBe(false);
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, voidIf: (id) => id === 'a', env }).ok).toBe(true);
    expect(decisionReserve({ ...tap, toolUseId: 'c', now: T0 + 1000 + RESERVE_TTL_MS + 1, env }).ok).toBe(true);
  });

  it('R5: another call cannot settle this reservation', () => {
    // Breaks when: settle matches on the tap and not on the tool_use_id.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    expect(decisionSettle({ toolUseId: 'other', outcome: 'spend' }).ok).toBe(false);
    expect(decisionRead(tap)).not.toBeNull();
  });

  it('R7: a tap that was spent after a create read it cannot be reserved again (critic H1)', () => {
    // Breaks when: reserve does not read the tap inside the lock (two PRs from one tap).
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' })).toEqual({ ok: true });
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, env })).toEqual({ ok: false, reason: 'no-decision' });
    expect(readFileSync(reservePath(env), 'utf8')).not.toMatch(/"b"/);
  });

  it('R6: a corrupt reservation file refuses (fail closed) and is not overwritten', () => {
    // Breaks when: a parse error counts as an empty list and a second create gets through.
    writeFileSync(reservePath(env), '{not json');
    expect(decisionReserve({ ...tap, toolUseId: 'a', now: T0, env }).ok).toBe(false);
    expect(readFileSync(reservePath(env), 'utf8')).toBe('{not json');
    expect(existsSync(`${reservePath(env)}.lock`)).toBe(false);
  });

  it('R8: a create that waited over ten minutes (a permission prompt) still spends the tap when it ran', () => {
    // Breaks when: a later reserve replaces the row, so the first create's Post finds nothing and its tap stays usable.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + RESERVE_TTL_MS + 1, env }).ok).toBe(true);
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' })).toEqual({ ok: true });
    expect(decisionRead(tap)).toBeNull();
  });

  it('R9: a spend that the busy store refused stays owed: the next create pays it and gets no second PR', { timeout: 30_000 }, () => {
    // Breaks when: a failed spend leaves a row that only expires, so the same tap pays for a second create.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    const storeLock = `${env.CCV3_DECISIONS_FILE}.lock`;
    writeFileSync(storeLock, `${process.pid} held-by-the-test`);
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' }).ok).toBe(false);
    rmSync(storeLock);
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + RESERVE_TTL_MS + 1, env })).toEqual({ ok: false, reason: 'no-decision' });
    expect(decisionRead(tap)).toBeNull();
  });

  it('R10: a held reservation lock does not stop the spend of a create that ran', () => {
    // Breaks when: the spend waits for the reservation lock and gives up: the PR is open and the tap stays usable.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    writeFileSync(`${reservePath(env)}.lock`, `${process.pid} held-by-the-test`);
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' })).toEqual({ ok: true });
    expect(decisionRead(tap)).toBeNull();
  });

  const held = (file: string): string => { const lock = `${file}.lock`; writeFileSync(lock, `${process.pid} held-by-the-test`); return lock; };

  it('R11: a held reservation lock and a busy store: the spend stays owed, so the tap pays for no second create', { timeout: 30_000 }, () => {
    // Breaks when: the lock-timeout path only calls decisionUse and keeps no debt, so the row just expires.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    const locks = [held(reservePath(env)), held(env.CCV3_DECISIONS_FILE!)];
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' }).ok).toBe(false);
    for (const lock of locks) rmSync(lock);
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + RESERVE_TTL_MS + 1, env })).toEqual({ ok: false, reason: 'no-decision' });
    expect(decisionRead(tap)).toBeNull();
  });

  it('R12: a held reservation lock does not keep a failed create reserved: the next create can reserve the tap', { timeout: 30_000 }, () => {
    // Breaks when: release gives up on the lock and leaves the row, so the next create is denied for ten minutes.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    const lock = held(reservePath(env));
    decisionSettle({ toolUseId: 'a', outcome: 'release' });
    rmSync(lock);
    expect(decisionRead(tap)).not.toBeNull();
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, env })).toEqual({ ok: true });
  });

  it('R13: a spend made while the reservation lock was held leaves no row that blocks a new tap for the same head', { timeout: 30_000 }, () => {
    // Breaks when: the lock-timeout spend keeps the row, so Dave's next tap answers "reserved" for ten minutes.
    decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });
    const lock = held(reservePath(env));
    expect(decisionSettle({ toolUseId: 'a', outcome: 'spend' })).toEqual({ ok: true });
    rmSync(lock);
    const spec = { header: 'CLI run', question: 'Skip?', options: [{ label: LABEL }, { label: 'Keep the CLI review' }] };
    expect(offerWrite({ step: tap.step, key: tap.key, head: tap.head, spec }).ok).toBe(true);
    expect(decisionRecord({ ...tap, entry: 'test' }).ok).toBe(true);
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, env })).toEqual({ ok: true });
  });

  /** The note file of one call, as a settle without the reservation lock writes it. */
  const noteOf = (id: string): string =>
    join(dirname(reservePath(env)), `${basename(reservePath(env))}.settle-${createHash('sha256').update(id).digest('hex').slice(0, 32)}`);
  const reserveA = () => decisionReserve({ ...tap, toolUseId: 'a', now: T0, env });

  it('R14: a settle note that is not JSON: the refusal names that note, not a busy store', () => {
    // Breaks when: every note error answers "store", so no one can find the file that blocks each later create.
    writeFileSync(noteOf('z'), '{');
    expect(reserveA()).toEqual({ ok: false, reason: 'note', note: noteOf('z') });
    expect(decisionRead(tap)).not.toBeNull();
  });

  it('R15: a settle note that holds null is named the same way', () => {
    // Breaks when: only a JSON parse error is read as a bad note.
    writeFileSync(noteOf('z'), 'null');
    expect(reserveA()).toEqual({ ok: false, reason: 'note', note: noteOf('z') });
  });

  it('R16: a folder with a note name is named the same way', () => {
    // Breaks when: a read error of a note falls through to "store".
    mkdirSync(noteOf('z'));
    expect(reserveA()).toEqual({ ok: false, reason: 'note', note: noteOf('z') });
  });

  it('R17: control: a good note is applied and removed', () => {
    // Breaks when: the note reader stops applying notes.
    reserveA();
    writeFileSync(noteOf('a'), JSON.stringify({ toolUseId: 'a', outcome: 'drop' }));
    expect(decisionReserve({ ...tap, toolUseId: 'b', now: T0 + 1000, env })).toEqual({ ok: true });
    expect(existsSync(noteOf('a'))).toBe(false);
  });

  it('R18: control: a half-written .tmp note is ignored', () => {
    // Breaks when: a note that another process is still writing blocks a create.
    writeFileSync(`${noteOf('z')}.123.tmp`, '{');
    expect(reserveA()).toEqual({ ok: true });
  });
});

/**
 * /clear writes a breakpoint and the next session loads it.
 *
 * Card seat-clear-breakpoint (seat ruling 2026-11-29 19:45 CST). A /compact keeps the session id and PreCompact writes the
 * breakpoint. A /clear gives a NEW session id and no hook wrote a breakpoint. The new SessionEnd hook writes
 * `~/.claude/state/breakpoint/<old-session-id>.md` when the reason is clear. SessionStart (source clear) finds the old id by
 * the identity previous link, then by the session name, never by the folder alone, and injects the file.
 *
 * Ways it can fail (one test each):
 *  D1. SessionEnd with reason clear writes no file, or writes a file without the decisions, the lane ids or `trigger: clear`.
 *  D2. SessionEnd with another reason (logout, prompt_input_exit, other, none) writes a file.
 *  D3. A missing or unsafe session id writes a file or throws.
 *  D4. A board read that fails or hangs stops the file (it must still be written, without lanes) or blocks the session end.
 *  D5. A secret in a decision or a typed line is written unmasked.
 *  D6. An older file with items is replaced by a file with none.
 *  D7. SessionStart clear does not load the old session's file by the identity previous link.
 *  D8. SessionStart clear loads a file older than ten minutes.
 *  D9. SessionStart clear with no previous link loads a file by folder.
 *  D10. Two sessions clear in one folder and the new session loads the wrong one, or one of them without a name match.
 *  D11. The name in the file is not the name of the new session and the file still loads.
 *  D12. A compact still loads its own file and a clear injects text that says "before the compact".
 *  D13. The template has no SessionEnd entry for the hook, or the timeout is over ten seconds.
 *  D14. The built hook, fed a real SessionEnd payload, writes no file; the built SessionStart hook, fed a clear payload, does not
 *       inject the file.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { runSessionEndBreakpoint } from '../session-end-breakpoint.js';
import { applyBreakpoint, breakpointPath, loadClearBreakpoint, FRESH_MS } from '../shared/breakpoint.js';
import { previousFromClear } from '../shared/session-identity.js';
import type { LaneRunner } from '../pre-compact-lane-note.js';

const here = dirname(fileURLToPath(import.meta.url));
const HOOKS = resolve(here, '..', '..');
const OLD = '11111111-aaaa-4aaa-8aaa-111111111111';
const OLD2 = '22222222-bbbb-4bbb-8bbb-222222222222';
const NEW = '33333333-cccc-4ccc-8ccc-333333333333';
const NOW = new Date('2026-11-29T20:00:00.000Z');

let root: string;
let home: string;
let idDir: string;
let transcript: string;
let savedIdDir: string | undefined;

const boardJson = (owner: string): string => JSON.stringify({
  lanes: [{ id: 'seat-clear-breakpoint', title: 'clear breakpoint', owner_session_id: owner, state: 'active', note: 'GOAL: write it | NEXT: RED rows' }],
});
const okRunner = (owner: string): LaneRunner => async () => ({ code: 0, stdout: boardJson(owner), stderr: '' });
const failRunner: LaneRunner = async () => ({ code: 1, stdout: '', stderr: 'board down' });
const throwRunner: LaneRunner = async () => { throw new Error('spawn failed'); };
const deps = (runner: LaneRunner, name: string | null = 'Agentic OS builder') => ({
  home, now: () => NOW, runner, branchOf: () => 'coord/x', nameOf: () => name,
});

function transcriptLines(answer: string, typed = 'please keep going'): string {
  const ask = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ header: 'Land', question: 'Land PR 9?', options: [] }] } }] } };
  const res = { type: 'user', timestamp: '2026-11-29T19:50:00.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] }, toolUseResult: { answers: { 'Land PR 9?': answer } } };
  const human = { type: 'user', timestamp: '2026-11-29T19:55:00.000Z', origin: { kind: 'human' }, message: { content: typed } };
  return [ask, res, human].map((o) => JSON.stringify(o)).join('\n') + '\n';
}

function writeIdentity(uuid: string, o: Record<string, unknown>): void {
  mkdirSync(idDir, { recursive: true });
  writeFileSync(join(idDir, `${uuid}.json`), JSON.stringify({ uuid, short: uuid.slice(0, 8), name: null, previous: null, cwd: null, endedAt: null, endReason: null, pid: null, updatedAt: NOW.toISOString(), ...o }));
}

const endInput = (over: Record<string, unknown> = {}) => ({ hook_event_name: 'SessionEnd', reason: 'clear', session_id: OLD, transcript_path: transcript, cwd: 'C:/work/proj', ...over });
const fileOf = (id: string): string => readFileSync(breakpointPath(home, id) as string, 'utf8');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'clear-bp-'));
  home = join(root, 'home');
  idDir = join(root, 'identity');
  transcript = join(root, 't.jsonl');
  mkdirSync(home, { recursive: true });
  writeFileSync(transcript, transcriptLines('Land now (Recommended)'));
  savedIdDir = process.env.CCV3_IDENTITY_DIR;
  process.env.CCV3_IDENTITY_DIR = idDir;
});

afterEach(() => {
  if (savedIdDir === undefined) delete process.env.CCV3_IDENTITY_DIR; else process.env.CCV3_IDENTITY_DIR = savedIdDir;
  rmSync(root, { recursive: true, force: true });
});

describe('SessionEnd writes the breakpoint only for a clear', () => {
  it('D1. reason clear writes the file with trigger clear, the decision, the lane id and the session name', async () => {
    const out = await runSessionEndBreakpoint(endInput(), deps(okRunner(OLD)));
    expect(out.continue).toBe(true);
    const text = fileOf(OLD);
    expect(text).toContain('trigger: clear');
    expect(text).toContain('Land now (Recommended)');
    expect(text).toContain('seat-clear-breakpoint');
    expect(text).toContain('name: Agentic OS builder');
  });

  it.each(['logout', 'prompt_input_exit', 'other', 'resume', ''])('D2. reason "%s" writes nothing', async (reason) => {
    await runSessionEndBreakpoint(endInput({ reason }), deps(okRunner(OLD)));
    expect(existsSync(breakpointPath(home, OLD) as string)).toBe(false);
  });

  it('D2. a payload with no reason writes nothing', async () => {
    const { reason: _drop, ...rest } = endInput();
    await runSessionEndBreakpoint(rest, deps(okRunner(OLD)));
    expect(existsSync(breakpointPath(home, OLD) as string)).toBe(false);
  });

  it.each([undefined, '', '../../evil', 'a b'])('D3. session id %j writes nothing and does not throw', async (id) => {
    const out = await runSessionEndBreakpoint(endInput({ session_id: id }), deps(okRunner(OLD)));
    expect(out.continue).toBe(true);
    expect(existsSync(join(home, '.claude', 'state', 'breakpoint')) ? readdirSync(join(home, '.claude', 'state', 'breakpoint')) : []).toEqual([]);
  });

  it.each([['exit code', failRunner], ['throw', throwRunner]])('D4. a board read that fails by %s still writes the file, without lanes', async (_n, runner) => {
    const out = await runSessionEndBreakpoint(endInput(), deps(runner));
    expect(out.continue).toBe(true);
    const text = fileOf(OLD);
    expect(text).toContain('Land now (Recommended)');
    expect(text).not.toContain('seat-clear-breakpoint');
  });

  it('D4. a board read that never ends does not hold the session end past the call limit', async () => {
    const hang: LaneRunner = () => new Promise(() => { /* never settles */ });
    const started = Date.now();
    const out = await Promise.race([
      runSessionEndBreakpoint(endInput(), deps(hang)),
      new Promise<{ continue: boolean; timedOut: true }>((r) => setTimeout(() => r({ continue: true, timedOut: true }), 6000)),
    ]);
    expect(Date.now() - started).toBeLessThan(6000);
    expect(out.continue).toBe(true);
    expect('timedOut' in out).toBe(false);
  }, 10000);

  it('D5. a secret in a decision or a typed line is masked', async () => {
    writeFileSync(transcript, transcriptLines('use token ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD', 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'));
    await runSessionEndBreakpoint(endInput(), deps(okRunner(OLD)));
    const text = fileOf(OLD);
    expect(text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD');
    expect(text).not.toContain('sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789');
  });

  it('D6. an older file with items is not replaced by a file with none', async () => {
    await runSessionEndBreakpoint(endInput(), deps(okRunner(OLD)));
    const before = fileOf(OLD);
    writeFileSync(transcript, '');
    await runSessionEndBreakpoint(endInput(), deps(failRunner, null));
    expect(fileOf(OLD)).toBe(before);
  });
});

describe('SessionStart clear loads the file of the session that cleared', () => {
  const mkFile = async (id: string, name: string | null, mtimeOffsetMs = 0): Promise<void> => {
    await runSessionEndBreakpoint(endInput({ session_id: id }), { ...deps(okRunner(id), name) });
    if (mtimeOffsetMs) {
      const t = new Date(NOW.getTime() - mtimeOffsetMs);
      utimesSync(breakpointPath(home, id) as string, t, t);
    }
  };

  it('D7. the previous id from the identity link gives that file', async () => {
    await mkFile(OLD, 'Agentic OS builder');
    const text = loadClearBreakpoint(home, OLD, 'Agentic OS builder', NOW.getTime());
    expect(text).toContain('Land now (Recommended)');
  });

  it('D8. a file older than ten minutes is not loaded', async () => {
    await mkFile(OLD, 'Agentic OS builder', FRESH_MS + 60_000);
    expect(loadClearBreakpoint(home, OLD, 'Agentic OS builder', NOW.getTime())).toBeNull();
  });

  it('D9. no previous id gives nothing, whatever files the folder holds', async () => {
    await mkFile(OLD, 'Agentic OS builder');
    expect(loadClearBreakpoint(home, null, 'Agentic OS builder', NOW.getTime())).toBeNull();
  });

  it('D10. two clears in one folder: the name picks the right one; without a name there is none', async () => {
    writeIdentity(OLD, { name: 'Agentic OS builder', cwd: 'C:/work/proj', endedAt: new Date(NOW.getTime() - 20_000).toISOString(), endReason: 'clear' });
    writeIdentity(OLD2, { name: 'Coord hooks', cwd: 'C:/work/proj', endedAt: new Date(NOW.getTime() - 10_000).toISOString(), endReason: 'clear' });
    await mkFile(OLD, 'Agentic OS builder');
    await mkFile(OLD2, 'Coord hooks');
    const byName = previousFromClear(NEW, 'C:/work/proj', NOW.getTime(), 'Agentic OS builder');
    expect(byName).toBe(OLD);
    expect(loadClearBreakpoint(home, byName, 'Agentic OS builder', NOW.getTime())).toContain('seat-clear-breakpoint');
    expect(previousFromClear(NEW, 'C:/work/proj', NOW.getTime(), null)).toBeNull();
    expect(loadClearBreakpoint(home, previousFromClear(NEW, 'C:/work/proj', NOW.getTime(), null), null, NOW.getTime())).toBeNull();
  });

  it('D11. a file whose name differs from the new session name is not loaded', async () => {
    await mkFile(OLD, 'Coord hooks');
    expect(loadClearBreakpoint(home, OLD, 'Agentic OS builder', NOW.getTime())).toBeNull();
  });

  it('D11. a file with a name loads when the new session has no name yet (the previous link is the proof)', async () => {
    await mkFile(OLD, 'Agentic OS builder');
    expect(loadClearBreakpoint(home, OLD, null, NOW.getTime())).toContain('Land now (Recommended)');
  });
});

describe('what the clear path leaves alone', () => {
  it('D12. a compact file still loads after a compact, and a clear says "before the clear"', async () => {
    await runSessionEndBreakpoint(endInput(), deps(okRunner(OLD)));
    const text = fileOf(OLD);
    expect(applyBreakpoint('compact', 'LEDGER', text)).toContain('before the compact');
    const clear = applyBreakpoint('clear', 'LEDGER', text);
    expect(clear).toContain('before the clear');
    expect(clear).not.toContain('LEDGER');
    expect(applyBreakpoint('startup', 'LEDGER', text)).toBe('LEDGER');
    expect(applyBreakpoint('resume', 'LEDGER', text)).toBe('LEDGER');
    expect(applyBreakpoint('clear', 'LEDGER', null)).toBe('LEDGER');
  });

  it('D13. the template registers the hook once under SessionEnd, with a timeout of ten seconds or less', () => {
    const tpl = JSON.parse(readFileSync(resolve(HOOKS, '..', 'settings.json.template'), 'utf8'));
    const entries = (tpl.hooks.SessionEnd as Array<{ hooks: Array<{ args?: string[]; timeout?: number }> }>)
      .flatMap((g) => g.hooks).filter((h) => (h.args || []).some((a) => a.includes('session-end-breakpoint.mjs')));
    expect(entries).toHaveLength(1);
    expect(entries[0].timeout).toBeLessThanOrEqual(10);
    expect(JSON.stringify(tpl.hooks.PreCompact ?? [])).not.toContain('session-end-breakpoint');
  });
});

describe('the built hooks', () => {
  const dist = (name: string): string => join(HOOKS, 'dist', name);
  const spawn = (script: string, payload: object) => spawnSync('node', [script], {
    input: JSON.stringify(payload), encoding: 'utf8', timeout: 30000,
    env: { ...process.env, CCV3_USER_HOME: home, CCV3_IDENTITY_DIR: idDir, CLAUDE_PROJECT_DIR: root, LANE_CONTEXT_HEADLESS: '' },
  });

  it('D14. the built SessionEnd hook writes the file for a clear and nothing for a logout', () => {
    const bad = spawn(dist('session-end-breakpoint.mjs'), endInput({ reason: 'logout', session_id: OLD2 }));
    expect(JSON.parse(bad.stdout.trim().split('\n').pop() || '{}').continue).toBe(true);
    expect(existsSync(breakpointPath(home, OLD2) as string)).toBe(false);
    const good = spawn(dist('session-end-breakpoint.mjs'), endInput());
    expect(JSON.parse(good.stdout.trim().split('\n').pop() || '{}').continue).toBe(true);
    expect(fileOf(OLD)).toContain('trigger: clear');
  }, 40000);

  it('D14. the built SessionStart hook injects the old file after a clear and not after a startup', () => {
    spawn(dist('session-end-breakpoint.mjs'), endInput());
    writeIdentity(NEW, { name: 'Agentic OS builder', previous: OLD, cwd: 'C:/work/proj' });
    const cleared = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'clear', session_id: NEW, cwd: root });
    expect(cleared.stdout).toContain('SESSION BREAKPOINT');
    expect(cleared.stdout).toContain('Land now (Recommended)');
    const started = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'startup', session_id: NEW, cwd: root });
    expect(started.stdout).not.toContain('SESSION BREAKPOINT');
  }, 80000);

  // CLI review, PR for seat-clear-breakpoint, major at session-start-continuity.ts:509: a new session with no name and no
  // previous link must not take the one recent clear of the folder (a folder-alone load).
  it('D15. the built SessionStart hook loads nothing for a clear when the new session has no name and no previous link', () => {
    const at = new Date(Date.now() - 20_000).toISOString();
    spawn(dist('session-end-breakpoint.mjs'), endInput({ cwd: root }));
    writeIdentity(OLD, { name: 'Agentic OS builder', cwd: root, endedAt: at, endReason: 'clear' });
    writeIdentity(NEW, { name: null, previous: null, cwd: root });
    const cleared = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'clear', session_id: NEW, cwd: root });
    expect(cleared.stdout).not.toContain('SESSION BREAKPOINT');
  }, 80000);

  it('D15. the built SessionStart hook still loads the file by an explicit previous link when the new session has no name', () => {
    spawn(dist('session-end-breakpoint.mjs'), endInput({ cwd: root }));
    writeIdentity(NEW, { name: null, previous: OLD, cwd: root });
    const cleared = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'clear', session_id: NEW, cwd: root });
    expect(cleared.stdout).toContain('SESSION BREAKPOINT');
  }, 80000);

  // Card clear-breakpoint-name-match (CLI run 2 major on the hook PR): a NAMED new session with no previous link must not take
  // the lone recent clear of the folder when that clear carries no name or another name.
  it('D16. the built SessionStart hook loads nothing when the new session has a name and the one clear in the folder has none', () => {
    const at = new Date(Date.now() - 20_000).toISOString();
    spawn(dist('session-end-breakpoint.mjs'), endInput({ cwd: root }));
    writeIdentity(OLD, { name: null, cwd: root, endedAt: at, endReason: 'clear' });
    writeIdentity(NEW, { name: 'Agentic OS builder', previous: null, cwd: root });
    const cleared = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'clear', session_id: NEW, cwd: root });
    expect(cleared.stdout).not.toContain('SESSION BREAKPOINT');
  }, 80000);

  it('D16. the built SessionStart hook loads nothing when the one clear in the folder has another name', () => {
    const at = new Date(Date.now() - 20_000).toISOString();
    spawn(dist('session-end-breakpoint.mjs'), endInput({ cwd: root }));
    writeIdentity(OLD, { name: 'Coord hooks', cwd: root, endedAt: at, endReason: 'clear' });
    writeIdentity(NEW, { name: 'Agentic OS builder', previous: null, cwd: root });
    const cleared = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'clear', session_id: NEW, cwd: root });
    expect(cleared.stdout).not.toContain('SESSION BREAKPOINT');
  }, 80000);

  it('D16. the built SessionStart hook still loads the file of the one clear with the same name when there is no previous link', () => {
    const at = new Date(Date.now() - 20_000).toISOString();
    spawn(dist('session-end-breakpoint.mjs'), endInput({ cwd: root }));
    writeIdentity(OLD, { name: 'Agentic OS builder', cwd: root, endedAt: at, endReason: 'clear' });
    writeIdentity(NEW, { name: 'Agentic OS builder', previous: null, cwd: root });
    const cleared = spawn(dist('session-start-continuity.mjs'), { hook_event_name: 'SessionStart', source: 'clear', session_id: NEW, cwd: root });
    expect(cleared.stdout).toContain('SESSION BREAKPOINT');
  }, 80000);
});

/**
 * Card precompact-dispatcher-guard: the readers of the safe signals and of the context size.
 * Shapes are the real ones: run-lock files (scripts/coordination/run-lock.mjs:9-14), the decision store offers
 * (scripts/github/lib/decisions.mjs:275-290), lane notes (START and END words) and the transcript text for background work.
 */
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  contextTokensOf,
  openBackgroundCount,
  startWithoutEnd,
  pendingTapFor,
  runLockLiveFor,
  runLockStateFor,
  landLockLive,
} from '../shared/precompact-signals.js';

const NOW = 1_700_000_000_000;
const line = (o: unknown) => JSON.stringify(o);

describe('contextTokensOf: the last assistant usage', () => {
  it('sums input, cache read and cache creation of the LAST assistant line', () => {
    const t = [
      line({ type: 'assistant', message: { usage: { input_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500 } } }),
      line({ type: 'user', message: { content: 'x' } }),
      line({ type: 'assistant', message: { usage: { input_tokens: 3, cache_read_input_tokens: 20000, cache_creation_input_tokens: 4000 } } }),
    ].join('\n');
    expect(contextTokensOf(t)).toBe(24003);
  });
  it('is null with no assistant usage, on empty text and on a corrupt tail', () => {
    expect(contextTokensOf('')).toBeNull();
    expect(contextTokensOf(line({ type: 'user' }))).toBeNull();
    expect(contextTokensOf('{"type":"assistant","message":{"usage":')).toBeNull();
  });
  it('skips a partial last line and uses the line before it', () => {
    const good = line({ type: 'assistant', message: { usage: { input_tokens: 1, cache_read_input_tokens: 9, cache_creation_input_tokens: 0 } } });
    expect(contextTokensOf(`${good}\n{"type":"assistant","message":{"usa`)).toBe(10);
  });
});

describe('openBackgroundCount: a started background id with no end (real transcript line shapes)', () => {
  const result = (text: string) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] } });
  const resultStr = (text: string) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } });
  const notif = (id: string, status: string) => `<task-notification><task-id>${id}</task-id><status>${status}</status></task-notification>`;
  const enqueue = (id: string, status: string) => line({ type: 'queue-operation', operation: 'enqueue', content: notif(id, status) });
  const userNotif = (id: string, status: string) => line({ type: 'user', message: { role: 'user', content: notif(id, status) } });
  const shell = result('Command running in background with ID: bfdczvao5. Output is being written to: x');
  const agent = resultStr('Async agent launched successfully. agentId: ad1c116821876f406 (internal ID)');
  it('counts a shell and an agent that started in a tool result and did not end', () => {
    expect(openBackgroundCount(`${shell}\n${agent}`)).toBe(2);
  });
  it('does not count one whose notification (queue line or user line) says completed, failed or killed', () => {
    expect(openBackgroundCount(`${shell}\n${enqueue('bfdczvao5', 'completed')}`)).toBe(0);
    expect(openBackgroundCount(`${agent}\n${userNotif('ad1c116821876f406', 'failed')}`)).toBe(0);
    expect(openBackgroundCount(`${shell}\n${enqueue('bfdczvao5', 'killed')}`)).toBe(0);
  });
  it('a notification for another id does not end this one', () => {
    expect(openBackgroundCount(`${shell}\n${enqueue('zzzz', 'completed')}`)).toBe(1);
  });
  it('QUOTED TEXT NEVER COUNTS: an assistant line, a user prose line and a plain text line that cite a start are ignored', () => {
    const quotedAssistant = line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'It printed "Command running in background with ID: qqqq1111" and agentId: qqqq2222' }] } });
    const quotedUser = line({ type: 'user', message: { role: 'user', content: 'please note with ID: qqqq3333 appears in the log' } });
    expect(openBackgroundCount(`${quotedAssistant}\n${quotedUser}\nwith ID: qqqq4444`)).toBe(0);
  });
  it('a notification quoted in an assistant line does not end a real start', () => {
    const quotedEnd = line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: notif('bfdczvao5', 'completed') }] } });
    expect(openBackgroundCount(`${shell}\n${quotedEnd}`)).toBe(1);
  });
  it('is 0 on empty text and skips a corrupt line', () => {
    expect(openBackgroundCount('')).toBe(0);
    expect(openBackgroundCount(`{"type":"user","mess\n${shell}`)).toBe(1);
  });
});
describe('startWithoutEnd: the notes of the lanes this session holds', () => {
  const board = (note: string, owner = 'S1', state = 'active') => ({ lanes: [{ id: 'l1', owner_session_id: owner, state, note }] });
  it('a START note with no END and no VOID is unsafe', () => {
    expect(startWithoutEnd(board('PRE-PR START 12:36:12 CST (Get-Date). Expected end 13:01. NEXT: END word, Open tap.'), 'S1')).toBe(true);
    expect(startWithoutEnd(board('HOOK BUILD START 11:00 CST'), 'S1')).toBe(true);
    expect(startWithoutEnd(board('HEAVY START 11:00 CST'), 'S1')).toBe(true);
  });
  it('a note with PRE-PR END or VOID after the START is safe', () => {
    expect(startWithoutEnd(board('PRE-PR END 11:51 CST: PASS. Earlier PRE-PR START 11:39.'), 'S1')).toBe(false);
    expect(startWithoutEnd(board('VOID 11:37 CST: the run lock said WAIT. The PRE-PR START at 11:36 is void.'), 'S1')).toBe(false);
  });
  it('a note with no START word, a done lane and another session lane are safe', () => {
    expect(startWithoutEnd(board('WAITS ON: seat word.'), 'S1')).toBe(false);
    expect(startWithoutEnd(board('PRE-PR START 11:00', 'S1', 'done'), 'S1')).toBe(false);
    expect(startWithoutEnd(board('PRE-PR START 11:00', 'S2'), 'S1')).toBe(false);
  });
  it('a board with no lanes list is unreadable (null), never safe', () => {
    expect(startWithoutEnd(null, 'S1')).toBeNull();
    expect(startWithoutEnd({ lanes: 'x' }, 'S1')).toBeNull();
    expect(startWithoutEnd({}, 'S1')).toBeNull();
    expect(startWithoutEnd({ lanes: [] }, 'S1')).toBe(false);
  });
});

describe('pendingTapFor: an open offer for this cwd', () => {
  const offer = (over: Record<string, unknown> = {}) => ({ open: true, cwd: 'C:/Users/d/continuous-claude/.claude/worktrees/pdg', at: new Date(NOW - 10 * 60_000).toISOString(), step: 'open-pr', ...over });
  it('an open offer of the same folder, younger than 2 hours, is a pending tap', () => {
    expect(pendingTapFor([offer()], 'C:\\Users\\d\\continuous-claude\\.claude\\worktrees\\pdg', NOW)).toBe(true);
  });
  it('a cwd under the offer folder, or the offer under the cwd, counts', () => {
    expect(pendingTapFor([offer()], 'C:/Users/d/continuous-claude/.claude/worktrees/pdg/.claude/hooks', NOW)).toBe(true);
  });
  it('a closed offer, an old offer, another folder and a null cwd do not count', () => {
    expect(pendingTapFor([offer({ open: false })], 'C:/Users/d/continuous-claude/.claude/worktrees/pdg', NOW)).toBe(false);
    expect(pendingTapFor([offer({ at: new Date(NOW - 3 * 3600_000).toISOString() })], 'C:/Users/d/continuous-claude/.claude/worktrees/pdg', NOW)).toBe(false);
    expect(pendingTapFor([offer()], 'C:/Users/d/other', NOW)).toBe(false);
    expect(pendingTapFor([offer({ cwd: null })], 'C:/Users/d/continuous-claude/.claude/worktrees/pdg', NOW)).toBe(false);
  });
});

describe('runLockLiveFor: a live run lock whose session label holds this #sid8', () => {
  const lock = (over: Record<string, unknown> = {}) => ({ kind: 'pre-pr', session: '#aaaaaaaa', expiresAt: NOW + 60_000, ...over });
  it('a lock of this session that has not expired is live', () => {
    expect(runLockLiveFor([lock()], 'aaaaaaaa', NOW)).toBe(true);
  });
  it('an expired lock, another session and a label with no #sid8 do not count', () => {
    expect(runLockLiveFor([lock({ expiresAt: NOW - 1 })], 'aaaaaaaa', NOW)).toBe(false);
    expect(runLockLiveFor([lock({ session: '#bbbbbbbb' })], 'aaaaaaaa', NOW)).toBe(false);
    expect(runLockLiveFor([lock({ session: 'Compaction window' })], 'aaaaaaaa', NOW)).toBe(false);
  });
});

describe('landLockLive: the land lock file', () => {
  it('a lock younger than 30 minutes is live, an older one and a missing one are not', () => {
    expect(landLockLive(NOW - 5 * 60_000, NOW)).toBe(true);
    expect(landLockLive(NOW - 31 * 60_000, NOW)).toBe(false);
    expect(landLockLive(null, NOW)).toBe(false);
  });
});

describe('runLockStateFor: the run-locks folder, read from disk', () => {
  const dirWith = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'pdg-locks-'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  };
  const live = JSON.stringify({ kind: 'pre-pr', session: '#aaaaaaaa', expiresAt: NOW + 60_000 });
  it('a missing folder is safe', () => {
    expect(runLockStateFor(join(tmpdir(), 'pdg-no-such-folder-xyz'), 'aaaaaaaa', NOW)).toBe('safe');
  });
  it('a live lock of this session is unsafe; another session, an expired lock, files that are not locks and the gate file are safe', () => {
    expect(runLockStateFor(dirWith({ 'pre-pr-1-1.lock': live }), 'aaaaaaaa', NOW)).toBe('unsafe');
    expect(runLockStateFor(dirWith({ 'pre-pr-1-1.lock': live }), 'bbbbbbbb', NOW)).toBe('safe');
    expect(runLockStateFor(dirWith({ 'a.lock': JSON.stringify({ session: '#aaaaaaaa', expiresAt: NOW - 1 }) }), 'aaaaaaaa', NOW)).toBe('safe');
    expect(runLockStateFor(dirWith({ 'runs.jsonl': 'not json', 'LIMITS': 'x', 'gate.lock': '{ not json' }), 'aaaaaaaa', NOW)).toBe('safe');
  });
  it('a lock file that cannot be parsed is UNREADABLE, not skipped (signals fail closed)', () => {
    expect(runLockStateFor(dirWith({ 'pre-pr-9-9.lock': '{ half a file' }), 'aaaaaaaa', NOW)).toBe('unreadable');
  });
  it('a path that is a file, not a folder, is unreadable', () => {
    const dir = dirWith({ 'f.txt': 'x' });
    expect(runLockStateFor(join(dir, 'f.txt'), 'aaaaaaaa', NOW)).toBe('unreadable');
    mkdirSync(join(dir, 'sub'));
  });
});
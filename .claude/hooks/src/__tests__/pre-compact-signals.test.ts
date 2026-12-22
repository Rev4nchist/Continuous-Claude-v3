/**
 * Card precompact-dispatcher-guard: the readers of the safe signals and of the context size.
 * Shapes are the real ones: run-lock files (scripts/coordination/run-lock.mjs:9-14), the decision store offers
 * (scripts/github/lib/decisions.mjs:275-290), lane notes (START and END words) and the transcript text for background work.
 */
import { describe, it, expect } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  contextTokensOf,
  openBackgroundCount,
  startWithoutEnd,
  pendingTapFor,
  runLockLiveFor,
  runLockStateFor,
  openBackgroundCountInFile,
  openBackgroundCountCached,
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
  const call = (id: string, name: string, input: Record<string, unknown>) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const result = (text: string, id = 't1') => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
  const resultStr = (text: string, id = 't1') => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const notif = (id: string, status: string) => `<task-notification><task-id>${id}</task-id><status>${status}</status></task-notification>`;
  const enqueue = (id: string, status: string) => line({ type: 'queue-operation', operation: 'enqueue', content: notif(id, status) });
  const userNotif = (id: string, status: string) => line({ type: 'user', message: { role: 'user', content: notif(id, status) } });
  const shell = [call('t1', 'Bash', { command: 'x', run_in_background: true }), result('Command running in background with ID: bfdczvao5. Output is being written to: x', 't1')].join('\n');
  const agent = [call('t2', 'Agent', { description: 'x', prompt: 'y' }), resultStr('Async agent launched successfully. agentId: ad1c116821876f406 (internal ID)', 't2')].join('\n');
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
  // Live 12-22 09:33: a note that only waited for the word deferred the ctx-cycle compact with no run open.
  it('a note that waits for a START word is safe', () => {
    expect(startWithoutEnd(board('WAITS ON: the seat HOOK BUILD START word'), 'S1')).toBe(false);
    expect(startWithoutEnd(board('WAITS ON: auto /compact (ctx-cycle). NEXT: commit, push; guard source + dist after HOOK BUILD START.'), 'S1')).toBe(false);
  });
  it('a START with a clock time holds, and its END clears it', () => {
    expect(startWithoutEnd(board('PRE-PR START 08:02:36'), 'S1')).toBe(true);
    expect(startWithoutEnd(board('HOOK BUILD START 09:41 CST. HOOK BUILD END 09:44 CST.'), 'S1')).toBe(false);
  });
  // One row per form (seat ruling R2, fail closed). Each held note has one reason to hold, so a broken shape shows alone.
  it.each([
    ['a time after it, in mid-sentence', 'the build runs now, HOOK BUILD START 09:41 CST'],
    ['a time before it, in the same sentence', 'PR A at 16:36 CST for CLI run 2 pre-pr START, reads ok'],
    ['no time and a head sha', 'lane demo-card pre-pr START on 1a2b3c4d, queued'],
    ['run facts with a colon and "at"', 'demo-card PRE-PR START, free: 9 GB, end at 10:30'],
    ['memory written as "GB free"', 'demo-card HOOK BUILD START: 9.1 GB free'],
    ['a wait for the lock', 'demo-card pre-pr START waiting for the lock'],
    // Only the first clause of "WAITS ON:" or "NEXT:" is a wait or a plan. A start reported after it still holds.
    ['facts after a wait clause and a comma', 'WAITS ON: run lock, demo-card pre-pr START waiting for the lock'],
    ['facts after a wait clause and a "|"', 'WAITS ON: run lock | demo-card pre-pr START free 9 GB'],
    ['facts after "next:" in prose', 'demo-card next: land after the run, now PRE-PR START free 9 GB'],
    ['the start of the note', 'PRE-PR START demo-card, reads 15 GB'],
    ['a sentence start after a date', 'Keep marker set aside. 12-20 PRE-PR START, waiting for the lock'],
    ['a sentence start after "PR A"', 'PR A PRE-PR START, reads 15 GB'],
    // The three real forms the first R2 missed on the note history.
    ['a head sha right after it', 'lane demo-card: PRE-PR START 1a2b3c4d for the quiet run at 08:26 CST'],
    ['a time after "START word"', 'got the HOOK BUILD START word 09:41 CST, building'],
    ['"at" a head sha, after a rough time', '17:5x CST PRE-PR START (rerun) at 1a2b3c4d5e'],
    ['a head named in a bracket', 'lane demo-card: PRE-PR START demo #1a2b (demo-card, head 1a2b3c4d)'],
    ['the start of a "|" part', 'card moved to this lane | HOOK BUILD START demo builder, one build'],
    // Rule V7.2 puts memory, load and the end time after the word, so a label may stand before it and no time near it.
    ['the run facts after a label', 'demo-card pre-pr START free 9.1 GB load 42% end 10:30'],
    ['the run facts after a wait for the lock', 'PREFLIGHT PASS, PRE-PR START waiting for the lock, free 9 GB'],
    ['the start of a later line', 'Seat GO given\nPRE-PR START demo-card'],
  ])('holds a start: %s', (_form, note) => {
    expect(startWithoutEnd(board(note), 'S1')).toBe(true);
  });
  it.each([
    ['the words "START word"', 'seat read 09:21. HOOK BUILD START word not sent yet'],
    ['a mention in mid-sentence', 'NEXT: merge fork/main, rebuild on HOOK BUILD START, then RED rows.'],
    ['a time in an earlier sentence', 'Seat read at 09:21 passed. NEXT: build after HOOK BUILD START'],
    ['a head after a comma, with no bracket', 'WAITS ON: seat HOOK BUILD START, head 1a2b3c4d is pushed'],
    ['a word like a run fact with no number', 'NEXT: HOOK BUILD START, build the dist, then free the worktree'],
    ['a time in an earlier "|" part', 'Seat read 09:21 ok | NEXT: build after HOOK BUILD START'],
    ['a time in the next sentence', 'build after HOOK BUILD START. 09:50 seat read'],
    // A wait or a plan quotes reads and heads too, so those count only before "WAITS ON:" or "NEXT:".
    ['reads quoted in a "WAITS ON:" part', 'WAITS ON: seat PRE-PR START, reads: free 14 GB, load 30'],
    ['a head in a "NEXT:" part', 'NEXT: PRE-PR START on 1a2b3c4d'],
    ['a head in a later "|" part', 'build after HOOK BUILD START | head 1a2b3c4d pushed'],
  ])('clears a mention: %s', (_form, note) => {
    expect(startWithoutEnd(board(note), 'S1')).toBe(false);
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
describe('card precompact-guard-tighten: the four gaps of CLI run 2', () => {
  const call = (id: string, name: string, input: Record<string, unknown>) => line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id: string, text: string) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
  const startLine = 'Command running in background with ID: bgjob0001. Output is being written to: x';

  describe('gap 2: a start must match the tool call that launched it', () => {
    it('a Read or Grep result that quotes a start line is not a start', () => {
      expect(openBackgroundCount([call('r1', 'Read', { file_path: 'log.txt' }), res('r1', `log: ${startLine}`)].join('\n'))).toBe(0);
      expect(openBackgroundCount([call('g1', 'Grep', { pattern: 'with ID' }), res('g1', `hit: ${startLine}`)].join('\n'))).toBe(0);
    });
    it('a Bash call with no run_in_background whose result quotes a start is not a start', () => {
      expect(openBackgroundCount([call('b1', 'Bash', { command: 'type log.txt' }), res('b1', startLine)].join('\n'))).toBe(0);
    });
    it('a Bash or PowerShell call with run_in_background true is a start', () => {
      expect(openBackgroundCount([call('b2', 'Bash', { command: 'x', run_in_background: true }), res('b2', startLine)].join('\n'))).toBe(1);
      expect(openBackgroundCount([call('p2', 'PowerShell', { command: 'x', run_in_background: true }), res('p2', startLine)].join('\n'))).toBe(1);
    });
    it('an Agent result counts only when it says the agent was launched in the background', () => {
      expect(openBackgroundCount([call('a1', 'Agent', { prompt: 'y' }), res('a1', 'Async agent launched successfully.\nagentId: agentjob01 (internal)')].join('\n'))).toBe(1);
      expect(openBackgroundCount([call('a2', 'Agent', { prompt: 'y' }), res('a2', 'Report text.\nagentId: agentjob02 (to resume)')].join('\n'))).toBe(0);
    });
    it('a result with no matching tool call in the text is not a start', () => {
      expect(openBackgroundCount(res('orphan', startLine))).toBe(0);
    });
  });

  describe('gap 1: the whole transcript is read, not the last 8 MB', () => {
    const fileWith = (lines: string[], fillerMb: number): string => {
      const dir = mkdtempSync(join(tmpdir(), 'pdt-'));
      const file = join(dir, 't.jsonl');
      writeFileSync(file, `${lines.join('\n')}\n`);
      const filler = `${line({ type: 'user', message: { role: 'user', content: 'x'.repeat(1000) } })}\n`;
      const chunk = filler.repeat(1000);
      for (let i = 0; i < fillerMb; i++) appendFileSync(file, chunk);
      return file;
    };
    it('a start in the first lines of a 12 MB file, with no end, is open', () => {
      const file = fileWith([call('b3', 'Bash', { command: 'x', run_in_background: true }), res('b3', startLine)], 12);
      expect(openBackgroundCountInFile(file, 5000)).toBe(1);
    });
    it('the same start with an end notification later in the file is closed', () => {
      const file = fileWith([call('b4', 'Bash', { command: 'x', run_in_background: true }), res('b4', startLine)], 12);
      appendFileSync(file, `${line({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification><task-id>bgjob0001</task-id><status>completed</status></task-notification>' })}\n`);
      expect(openBackgroundCountInFile(file, 5000)).toBe(0);
    });
    it('a line that crosses a read chunk boundary is not lost', () => {
      const file = fileWith([], 9);
      appendFileSync(file, `${call('b5', 'Bash', { command: 'x', run_in_background: true })}\n${res('b5', startLine)}\n`);
      expect(openBackgroundCountInFile(file, 5000)).toBe(1);
    });
    it('a time budget that runs out gives null (unreadable), never a guess', () => {
      const file = fileWith([], 9);
      expect(openBackgroundCountInFile(file, 0)).toBeNull();
    });
    it('a missing file gives null', () => {
      expect(openBackgroundCountInFile(join(tmpdir(), 'pdt-no-such-file.jsonl'), 5000)).toBeNull();
    });
  });

  describe('gap 3: a run-lock file must hold a lock record', () => {
    const dirWith = (files: Record<string, string>): string => {
      const dir = mkdtempSync(join(tmpdir(), 'pdt-locks-'));
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
      return dir;
    };
    it.each([['empty object', '{}'], ['array', '[]'], ['string', '"x"'], ['null', 'null'], ['no expiresAt', '{"session":"#aaaaaaaa"}'], ['no session', '{"expiresAt":1}'], ['wrong types', '{"session":5,"expiresAt":"soon"}']])('%s is unreadable', (_n, text) => {
      expect(runLockStateFor(dirWith({ 'pre-pr-1-1.lock': text }), 'aaaaaaaa', NOW)).toBe('unreadable');
    });
    it('a valid record of another session is still safe', () => {
      expect(runLockStateFor(dirWith({ 'pre-pr-1-1.lock': JSON.stringify({ kind: 'pre-pr', session: '#bbbbbbbb', expiresAt: NOW + 1000 }) }), 'aaaaaaaa', NOW)).toBe('safe');
    });
  });

  describe('gap 4: a usage block with no token field is unknown', () => {
    const usage = (u: Record<string, unknown>) => line({ type: 'assistant', message: { usage: u } });
    it('the last assistant usage with none of the three fields gives null, not 0', () => {
      expect(contextTokensOf(usage({ service_tier: 'standard' }))).toBeNull();
      expect(contextTokensOf(usage({}))).toBeNull();
    });
    it('a stale earlier usage is not used when the last one has no fields', () => {
      expect(contextTokensOf([usage({ input_tokens: 1, cache_read_input_tokens: 90_000 }), usage({ output_tokens: 5 })].join('\n'))).toBeNull();
    });
    it('a usage with at least one of the three fields still sums the ones present', () => {
      expect(contextTokensOf(usage({ cache_read_input_tokens: 5000 }))).toBe(5000);
      expect(contextTokensOf(usage({ input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }))).toBe(0);
    });
  });
});
describe('card precompact-guard-tighten: the scan cache (a blocked retry reads only the new bytes)', () => {
  const call = (id: string, name: string, input: Record<string, unknown>) => `${line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })}\n`;
  const res = (id: string, text: string) => `${line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } })}\n`;
  const startOf = (id: string) => `Command running in background with ID: ${id}. Output is being written to: x`;
  const endNote = (id: string) => `${line({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>${id}</task-id><status>completed</status></task-notification>` })}\n`;
  const filler = `${line({ type: 'user', message: { role: 'user', content: 'x'.repeat(1000) } })}\n`.repeat(1000);
  const setup = (fillerMb: number, head = ''): { file: string; state: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'pdk-'));
    const file = join(dir, 't.jsonl');
    writeFileSync(file, head);
    for (let i = 0; i < fillerMb; i++) appendFileSync(file, filler);
    return { file, state: join(dir, 'state', 'bg.json') };
  };
  const bg = (id: string, jobId: string) => call(id, 'Bash', { command: 'x', run_in_background: true }) + res(id, startOf(jobId));

  it('K1: the first call scans the whole file and agrees with the uncached scan', () => {
    const { file, state } = setup(12, bg('b1', 'job00001'));
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(1);
    expect(r.count).toBe(openBackgroundCountInFile(file, 5000));
    expect(r.scannedBytes).toBeGreaterThanOrEqual(statSync(file).size - 10);
  });
  it('K2: a retry reads only the bytes added since, and an end notification closes the start', () => {
    const { file, state } = setup(12, bg('b1', 'job00001'));
    openBackgroundCountCached(file, state, 5000);
    appendFileSync(file, endNote('job00001'));
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(0);
    expect(r.scannedBytes).toBeLessThan(10_000);
  });
  it('K3: a new background start after the first call is seen, again reading only new bytes', () => {
    const { file, state } = setup(10);
    expect(openBackgroundCountCached(file, state, 5000).count).toBe(0);
    appendFileSync(file, bg('b2', 'job00002'));
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(1);
    expect(r.scannedBytes).toBeLessThan(10_000);
  });
  it('K4: a call id seen before the cursor still matches a result after it', () => {
    const { file, state } = setup(9, call('b3', 'Bash', { command: 'x', run_in_background: true }));
    expect(openBackgroundCountCached(file, state, 5000).count).toBe(0);
    appendFileSync(file, res('b3', startOf('job00003')));
    expect(openBackgroundCountCached(file, state, 5000).count).toBe(1);
  });
  it('K5: a file that was replaced by a smaller one is scanned from the start', () => {
    const { file, state } = setup(10, bg('b1', 'job00001'));
    openBackgroundCountCached(file, state, 5000);
    writeFileSync(file, bg('b9', 'job00009'));
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(1);
    expect(r.scannedBytes).toBe(statSync(file).size);
  });
  it('K6: a corrupt state file is ignored, the scan is full and correct, and the state is rewritten valid', () => {
    const { file, state } = setup(9, bg('b1', 'job00001'));
    mkdirSync(join(state, '..'), { recursive: true });
    writeFileSync(state, '{ not json');
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(1);
    expect(r.scannedBytes).toBeGreaterThanOrEqual(statSync(file).size - 10);
    expect(() => JSON.parse(readFileSync(state, 'utf8'))).not.toThrow();
  });
  it('K7: an offset that does not follow a newline is not trusted: full rescan', () => {
    const { file, state } = setup(9, bg('b1', 'job00001'));
    openBackgroundCountCached(file, state, 5000);
    const saved = JSON.parse(readFileSync(state, 'utf8'));
    saved.offset = saved.offset - 7; // now points into the middle of a line
    writeFileSync(state, JSON.stringify(saved));
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(1);
    expect(r.scannedBytes).toBeGreaterThanOrEqual(statSync(file).size - 10);
  });
  it('K8: a scan that runs out of time reports unreadable, saves its progress, and the next call finishes the rest', () => {
    const { file, state } = setup(20, bg('b1', 'job00001'));
    let t = 0;
    const slow = () => (t += 3000);
    const first = openBackgroundCountCached(file, state, 5000, slow);
    expect(first.count).toBeNull();
    const saved = JSON.parse(readFileSync(state, 'utf8'));
    expect(saved.offset).toBeGreaterThan(0);
    expect(saved.offset).toBeLessThan(statSync(file).size);
    const second = openBackgroundCountCached(file, state, 5000);
    expect(second.count).toBe(1);
    expect(second.scannedBytes).toBeLessThan(statSync(file).size);
  });
  it('K9: a last line with no newline yet is not consumed; it counts once its newline arrives', () => {
    const { file, state } = setup(1, call('b4', 'Bash', { command: 'x', run_in_background: true }));
    const resultLine = res('b4', startOf('job00004'));
    appendFileSync(file, resultLine.slice(0, 40));
    expect(openBackgroundCountCached(file, state, 5000).count).toBe(0);
    appendFileSync(file, resultLine.slice(40));
    expect(openBackgroundCountCached(file, state, 5000).count).toBe(1);
  });
  it('K10: a missing file is unreadable with 0 bytes scanned', () => {
    expect(openBackgroundCountCached(join(tmpdir(), 'pdk-no-such.jsonl'), join(tmpdir(), 'pdk-no-state.json'), 5000)).toEqual({ count: null, scannedBytes: 0 });
  });
  it('K11: a state file that cannot be written does not change the answer', () => {
    const { file } = setup(2, bg('b1', 'job00001'));
    const blocker = join(tmpdir(), `pdk-blocker-${Date.now()}`);
    writeFileSync(blocker, 'a file where a folder is needed');
    expect(openBackgroundCountCached(file, join(blocker, 'bg.json'), 5000).count).toBe(1);
  });
});
describe('card precompact-guard-tighten: CLI run 1 findings (bounded record, split record, cache ids)', () => {
  const call = (id: string, name: string, input: Record<string, unknown>) => `${line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })}\n`;
  const res = (id: string, text: string) => `${line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } })}\n`;
  const startOf = (id: string) => `Command running in background with ID: ${id}. Output is being written to: x`;
  const endNote = (id: string) => `${line({ type: 'queue-operation', operation: 'enqueue', content: `<task-notification><task-id>${id}</task-id><status>completed</status></task-notification>` })}\n`;
  const bg = (id: string, jobId: string) => call(id, 'Bash', { command: 'x', run_in_background: true }) + res(id, startOf(jobId));
  const padLine = (len: number) => `${line({ type: 'user', message: { role: 'user', content: 'x'.repeat(len) } })}\n`;
  const newFile = (text: string): { file: string; state: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'pdf-'));
    const file = join(dir, 't.jsonl');
    writeFileSync(file, text);
    return { file, state: join(dir, 'state', 'bg.json') };
  };

  it('F1: a record over 16 MB is dropped, the scan goes on, and the lines after it still count', () => {
    // The oversize record is a valid tool_result that would start "jobbig001". It is dropped, so it is no start.
    const big = call('big', 'Bash', { command: 'x', run_in_background: true }) + res('big', `${startOf('jobbig001')} ${'y'.repeat(16 * 1024 * 1024 + 1000)}`);
    const { file } = newFile(bg('b1', 'job00001') + big + endNote('job00001') + bg('b2', 'job00002'));
    expect(openBackgroundCountInFile(file, 20000)).toBe(1); // job00002 only: job00001 ended, jobbig001 was never a start
  });
  it('F2: an oversize record at the end of the file with no newline does not stop the scan and leaves earlier work counted', () => {
    const { file } = newFile(bg('b1', 'job00001') + `{"type":"user","pad":"${'z'.repeat(17 * 1024 * 1024)}`);
    const r = openBackgroundCountCached(file, null, 20000);
    expect(r.count).toBe(1);
  });
  it('F3: a record that starts before the 8 MiB read boundary and ends after it is read whole', () => {
    const chunk = 8 * 1024 * 1024;
    const pad = padLine(chunk - 300 - padLine(0).length); // the next record starts 300 bytes before the boundary
    const { file } = newFile(pad + bg('b1', 'job00001'));
    expect(pad.length).toBe(chunk - 300);
    expect(statSync(file).size).toBeGreaterThan(chunk);
    expect(openBackgroundCountInFile(file, 20000)).toBe(1);
  });
  it.each([
    ['a number in started', { started: [5], ended: [] }],
    ['a number beside a string in started', { started: ['job00001', 7], ended: [] }],
    ['an object in ended', { started: [], ended: [{}] }],
  ])('F4: a cache with %s is ignored and the file is scanned in full', (_n, ids) => {
    const { file, state } = newFile(padLine(10));
    const size = statSync(file).size;
    mkdirSync(join(state, '..'), { recursive: true });
    writeFileSync(state, JSON.stringify({ version: 1, file, offset: size, calls: {}, ...ids }));
    const r = openBackgroundCountCached(file, state, 5000);
    expect(r.count).toBe(0); // the file holds no start
    expect(r.scannedBytes).toBe(size); // a full scan, not a cache hit
  });
});describe('card precompact-guard-tighten-2: null-session lock, Agent start anchor, replaced cache file', () => {
  const call = (id: string, name: string, input: Record<string, unknown>) => `${line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })}\n`;
  const res = (id: string, text: string) => `${line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } })}\n`;
  const startOf = (id: string) => `Command running in background with ID: ${id}. Output is being written to: x`;
  const bg = (id: string, jobId: string) => call(id, 'Bash', { command: 'x', run_in_background: true }) + res(id, startOf(jobId));
  const padLine = (len: number) => `${line({ type: 'user', message: { role: 'user', content: 'x'.repeat(len) } })}\n`;
  const newFile = (text: string): { file: string; state: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'pg2-'));
    const file = join(dir, 't.jsonl');
    writeFileSync(file, text);
    return { file, state: join(dir, 'state', 'bg.json') };
  };
  const dirWith = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'pg2-locks-'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  };

  describe('gap 1: a lock record with a null session is a lock of no session, not an unreadable folder', () => {
    const nullSession = JSON.stringify({ kind: 'pre-pr', pid: 1, session: null, startedAt: NOW - 1000, expiresAt: NOW + 3_600_000 });
    it('a null-session lock alone reads safe', () => {
      expect(runLockStateFor(dirWith({ 'pre-pr-1-1.lock': nullSession }), 'aaaaaaaa', NOW)).toBe('safe');
    });
    it('a null-session lock beside a live lock of this session still reads unsafe', () => {
      const mine = JSON.stringify({ session: '#aaaaaaaa', expiresAt: NOW + 60_000 });
      expect(runLockStateFor(dirWith({ 'pre-pr-1-1.lock': nullSession, 'pre-pr-2-2.lock': mine }), 'aaaaaaaa', NOW)).toBe('unsafe');
    });
    it('a lock record with no session key at all is still unreadable', () => {
      expect(runLockStateFor(dirWith({ 'a.lock': JSON.stringify({ expiresAt: NOW + 60_000 }) }), 'aaaaaaaa', NOW)).toBe('unreadable');
    });
    it('a lock record with a null expiresAt is still unreadable', () => {
      expect(runLockStateFor(dirWith({ 'a.lock': JSON.stringify({ session: null, expiresAt: null }) }), 'aaaaaaaa', NOW)).toBe('unreadable');
    });
  });

  describe('gap 2: an Agent result starts a job only when the launch message opens the text', () => {
    it('a result that quotes the launch phrase in the middle of a report is not a start', () => {
      expect(openBackgroundCount(call('a3', 'Agent', { prompt: 'y' }) + res('a3', 'The doc says: Async agent launched successfully.\nagentId: agentjob03 (to resume)'))).toBe(0);
    });
    it('a result that opens with the launch message is a start', () => {
      expect(openBackgroundCount(call('a4', 'Agent', { prompt: 'y' }) + res('a4', 'Async agent launched successfully.\nagentId: agentjob04 (internal)'))).toBe(1);
    });
  });

  describe('gap 3: a cache for a file that was replaced by a longer file is ignored', () => {
    it('a longer file with a newline at the old cursor is scanned in full', () => {
      const first = bg('b1', 'job00001');
      const { file, state } = newFile(first);
      expect(openBackgroundCountCached(file, state, 5000).count).toBe(1);
      const cursor = statSync(file).size;
      // A different file at the same path: one line that ends exactly at the old cursor, then more lines. It holds no start.
      const replacement = padLine(cursor - padLine(0).length);
      expect(replacement.length).toBe(cursor);
      writeFileSync(file, replacement + padLine(50) + padLine(50));
      const r = openBackgroundCountCached(file, state, 5000);
      expect(r.count).toBe(0); // the old open start must not survive
      expect(r.scannedBytes).toBe(statSync(file).size); // a full scan
    });
    it('a file that only grew keeps its cache and reads the new bytes only', () => {
      const { file, state } = newFile(bg('b1', 'job00001'));
      openBackgroundCountCached(file, state, 5000);
      const before = statSync(file).size;
      appendFileSync(file, padLine(50));
      const r = openBackgroundCountCached(file, state, 5000);
      expect(r.count).toBe(1);
      expect(r.scannedBytes).toBe(statSync(file).size - before);
    });
  });
});

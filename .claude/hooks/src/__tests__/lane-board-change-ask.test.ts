/**
 * askFromDatabase (lane-board-stop-gate.ts, card board-publish-signal-db): the Stop gate asks for a publish when the lane DATABASE
 * holds a change that the board page does not show. The pending files miss a lane command that ran through a shell variable, and a
 * change of another surface.
 *
 * Failure list, each with the source change that turns it red:
 *   D1  an old change with no pending file does not ask                            -> never call the reader, or drop its answer
 *   D2  the reader gets the wrong time range                                       -> drop the cover margin, the last ask, the 24 h floor or the 10 minutes
 *   D3  an ask inside 10 minutes of a publish or an ask of any session             -> drop the window
 *   D4  an ask at 150 publishes of the day, or after a daily-limit refusal         -> drop the cap
 *   D5  a Stop continuation, a headless run (opted in too) or a session id that is not a uuid asks -> drop an early approve
 *   D6  a cwd with no board, or a board with no page, asks                         -> fall back to the default board
 *   D7  no change: a block, or a stamp that closes the window for nothing          -> stamp before the read
 *   D8  a read that fails or never answers blocks, stamps, or holds the Stop       -> no cap on the read, or let the error out
 *   D9  a stamp that cannot be written still blocks (the block would repeat)       -> ignore the result of the write
 *   D10 the same change is asked again by the next session                         -> stamp nothing
 *   D11 a change that was under 10 minutes old at an ask nobody followed is lost   -> start the range at the last ask, not 10 minutes before it
 *   D12 two sessions that stop during one read both ask                            -> do not read the budget again after the database read
 *   D13 a change that this session made on another board, or from a folder with no board, never asks -> read only the board of the cwd
 *   D14 one Stop asks for two boards, or reads a board twice                       -> go on after the first changed board, or keep doubles
 *   D15 the pending file of another session, or a board with no page, is read      -> list the files of all sessions, or drop the page check
 *   D16 each more board adds its own time to the Stop                              -> one budget per board, or go on with the loop after the budget
 * The SQL (which kinds count, the board, the time range) is proven end to end on a scratch database with the built hook.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as gate from '../lane-board-stop-gate.js';

const NOW = Date.UTC(2026, 11, 22, 15, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const TODAY = '2026-12-22';
const SID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SID_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const PAGE = 'TestPageOfTheMainBoard';
const PAGED = 'TestPageOfASecondBoard';

let tmp = '';
let dir = '';
const env = (extra: Record<string, string> = {}): Record<string, string> => ({
  CLAUDE_CODE_ENTRYPOINT: 'cli', LANE_BOARD_PENDING_DIR: dir, CCV3_USER_HOME: path.join(tmp, 'home'),
  LANE_REGISTRY_PATH: path.join(tmp, 'registry.json'), LANE_DASH_STATE_DIR: path.join(tmp, 'lane-dash'), ...extra,
});

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'change-ask-'));
  dir = path.join(tmp, 'pending');
  for (const d of [dir, path.join(tmp, 'ccv3'), path.join(tmp, 'zz'), path.join(tmp, 'nowhere'), path.join(tmp, 'home', 'continuous-claude', '.claude')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'registry.json'), JSON.stringify({ projects: [
    { name: 'CCv3', key: 'continuous-claude', path: path.join(tmp, 'ccv3'), status: 'active' },
    { name: 'ZZ', key: 'zz-board', path: path.join(tmp, 'zz'), status: 'active' },
    { name: 'Paged', key: 'paged-board', path: path.join(tmp, 'paged'), status: 'active', laneArtifact: `https://claude.ai/artifact/${PAGED}` },
    { name: 'Third', key: 'third-board', path: path.join(tmp, 'third'), status: 'active', laneArtifact: 'https://claude.ai/artifact/TestPageOfTheThirdOne' },
  ] }));
  fs.writeFileSync(path.join(tmp, 'home', 'continuous-claude', '.claude', 'artifacts.json'), JSON.stringify({ artifacts: [
    { id: 'agentic-os-lane-board', url: `https://claude.ai/artifact/${PAGE}`, publish_from: 'lane-board.html' },
  ] }));
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const budgetFile = (sid: string): string => path.join(dir, 'budget', `${sid}.json`);
const budget = (sid: string, body: object): void => {
  fs.mkdirSync(path.join(dir, 'budget'), { recursive: true });
  fs.writeFileSync(budgetFile(sid), JSON.stringify(body));
};
const asked = (sid: string): number | undefined => {
  try { return JSON.parse(fs.readFileSync(budgetFile(sid), 'utf8')).asked[PAGE]; } catch { return undefined; }
};
type Changed = (board: string, since: number, until: number) => Promise<boolean>;
const reader = (answer = true) => vi.fn<Changed>(async () => answer);
const ask = (changed: Changed, over: { payload?: Record<string, unknown>; env?: Record<string, string>; now?: number; budgetMs?: number } = {}) =>
  gate.askFromDatabase(
    { session_id: SID, hook_event_name: 'Stop', cwd: path.join(tmp, 'ccv3'), ...over.payload }, over.env ?? env(),
    { changed, ...(over.budgetMs ? { budgetMs: over.budgetMs } : {}) }, over.now ?? NOW,
  );
const reasonOf = (r: { output: object | null }): string => (r.output as { reason?: string } | null)?.reason ?? '';

describe('askFromDatabase', () => {
  it('D1 a change in the database with no pending file asks once, with the publish steps and the stamp', async () => {
    const changed = reader();
    const r = await ask(changed);
    expect(r.output).toMatchObject({ decision: 'block' });
    expect(reasonOf(r)).toContain('The lane database holds a change that the lane board page for board continuous-claude does not show.');
    expect(reasonOf(r)).toContain(`https://claude.ai/artifact/${PAGE}`);
    expect(reasonOf(r)).toContain('If the refusal names the daily publish limit, do not publish again today.');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(asked(SID)).toBe(NOW);
  });

  it('D2 the range ends 10 minutes ago and starts at the newest of: 24 hours ago, the last publish minus 2 minutes, the last ask minus 10 minutes', async () => {
    const range = async (pages: Record<string, number>, askedAt: Record<string, number>): Promise<unknown[]> => {
      budget(SID_B, { day: TODAY, n: 1, limit: false, pages, asked: askedAt });
      const changed = reader(false);
      await ask(changed);
      return changed.mock.calls[0];
    };
    const until = NOW - 10 * MIN;
    expect(await range({}, {})).toEqual(['continuous-claude', NOW - 24 * HOUR, until]);
    expect(await range({ [PAGE]: NOW - 40 * MIN }, {})).toEqual(['continuous-claude', NOW - 42 * MIN, until]);
    expect(await range({ [PAGE]: NOW - 40 * MIN }, { [PAGE]: NOW - 30 * MIN })).toEqual(['continuous-claude', NOW - 40 * MIN, until]);
    expect(await range({ [PAGE]: NOW - 30 * HOUR }, {})).toEqual(['continuous-claude', NOW - 24 * HOUR, until]);
  });

  it.each([['publish', 'pages'], ['ask', 'asked']])('D3 a %s of any session closes the page for 10 minutes, with no read', async (_name, field) => {
    const at = async (age: number): Promise<number> => {
      budget(SID_B, { day: TODAY, n: 1, limit: false, pages: {}, asked: {}, [field]: { [PAGE]: NOW - age } });
      const changed = reader(false);
      expect((await ask(changed)).output).toBeNull();
      return changed.mock.calls.length;
    };
    expect(await at(10 * MIN - 1)).toBe(0);
    expect(await at(10 * MIN + 1)).toBe(1);
  });

  it.each([['150 publishes today', { n: 150, limit: false }], ['a daily-limit refusal', { n: 1, limit: true }]])('D4 %s: no read and no ask', async (_name, day) => {
    budget(SID_B, { day: TODAY, pages: {}, asked: {}, ...day });
    const changed = reader();
    expect((await ask(changed)).output).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    budget(SID_B, { day: TODAY, n: 149, limit: false, pages: {}, asked: {} });
    expect((await ask(changed)).output).not.toBeNull();
  });

  it.each([
    ['a Stop continuation', { stop_hook_active: true }, {}],
    ['a headless run', {}, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }],
    ['a headless run that opted in', {}, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', LANE_CONTEXT_HEADLESS: '1' }],
    ['a session id that is not a uuid', { session_id: 'sess-1' }, {}],
    ['no session id', { session_id: undefined }, {}],
  ])('D5 %s: no read and no ask', async (_name, payload, extra) => {
    const changed = reader();
    expect((await ask(changed, { payload, env: env(extra) })).output).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([['a board with no page', 'zz'], ['a folder with no board', 'nowhere']])('D6 %s: no read and no ask', async (_name, folder) => {
    const changed = reader();
    expect((await ask(changed, { payload: { cwd: path.join(tmp, folder) } })).output).toBeNull();
    expect((await ask(changed, { payload: { cwd: undefined } })).output).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });

  it('D7 no change: no ask and no stamp', async () => {
    const changed = reader(false);
    expect((await ask(changed)).output).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(asked(SID)).toBeUndefined();
  });

  it('D8 a read that fails or never answers: no ask, no stamp, inside the time budget', async () => {
    expect((await ask(async () => { throw new Error('db down'); })).output).toBeNull();
    const t = Date.now();
    expect((await ask(() => new Promise<boolean>(() => { /* never */ }), { budgetMs: 60 })).output).toBeNull();
    expect(Date.now() - t).toBeLessThan(1500);
    expect(asked(SID)).toBeUndefined();
  });

  it('D9 a stamp that cannot be written gives no ask', async () => {
    fs.writeFileSync(path.join(dir, 'budget'), 'a file, not a folder');
    const changed = reader();
    expect((await ask(changed)).output).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('D10 after one ask the next session does not ask for the same change', async () => {
    expect((await ask(reader())).output).not.toBeNull();
    const second = reader(false);
    expect((await ask(second, { payload: { session_id: SID_B }, now: NOW + MIN })).output).toBeNull();
    expect(second).not.toHaveBeenCalled();
  });

  it('D11 the range of the next ask starts where the range of the last ask ended: no change is asked twice and none is lost', async () => {
    const first = reader();
    expect((await ask(first)).output).not.toBeNull();
    const second = reader(false);
    await ask(second, { payload: { session_id: SID_B }, now: NOW + 11 * MIN });
    expect(second.mock.calls[0][1]).toBe(first.mock.calls[0][2]);
  });

  it.each([
    ['asked', { n: 1, asked: { [PAGE]: NOW } }],
    ['published', { n: 1, pages: { [PAGE]: NOW } }],
    ['reached the day cap', { n: 150 }],
  ])('D12 another session %s during the read: no ask and no stamp', async (_name, day) => {
    const changed: Changed = async () => {
      budget(SID_B, { day: TODAY, limit: false, pages: {}, asked: {}, ...day });
      return true;
    };
    expect((await ask(changed)).output).toBeNull();
    expect(asked(SID)).toBeUndefined();
  });

  describe('the boards that this session changed', () => {
    // A mark-only verb (band, state, note) leaves a pending file that never asks by itself.
    const pending = (sid: string, board: string): void => {
      fs.mkdirSync(dir, { recursive: true });
      const name = board === 'continuous-claude' ? sid : `${sid}@${board}`;
      fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ since: 'x', verbs: ['band'], board, v: 2 }));
    };
    const boardsRead = (changed: ReturnType<typeof reader>): string[] => changed.mock.calls.map((c) => c[0]);

    it.each([['a folder with no board', 'nowhere'], ['a folder of another board', 'ccv3']])('D13 from %s: the changed board is read, asked and stamped', async (_name, folder) => {
      pending(SID, 'paged-board');
      const changed = vi.fn<Changed>(async (board) => board === 'paged-board');
      const r = await ask(changed, { payload: { cwd: path.join(tmp, folder) } });
      expect(reasonOf(r)).toContain('board paged-board does not show');
      expect(reasonOf(r)).toContain(`https://claude.ai/artifact/${PAGED}`);
      expect(JSON.parse(fs.readFileSync(budgetFile(SID), 'utf8')).asked).toEqual({ [PAGED]: NOW });
    });

    it('D14 one Stop asks for one board: the board of the cwd first, each board read one time', async () => {
      pending(SID, 'continuous-claude');
      pending(SID, 'paged-board');
      const both = reader();
      expect(reasonOf(await ask(both))).toContain('board continuous-claude does not show');
      expect(boardsRead(both)).toEqual(['continuous-claude']);
      // The first page is closed now: the next Stop reaches the second board.
      const next = reader();
      expect(reasonOf(await ask(next, { now: NOW + MIN }))).toContain('board paged-board does not show');
      expect(boardsRead(next)).toEqual(['paged-board']);
      // No change on either: the board of the cwd also has a pending file, and is still read one time.
      const neither = reader(false);
      await ask(neither, { now: NOW + 20 * MIN });
      expect(boardsRead(neither)).toEqual(['continuous-claude', 'paged-board']);
    });

    it('D15 a board that only another session changed, or one with no page, is not read', async () => {
      pending(SID_B, 'paged-board');
      pending(SID, 'zz-board');
      const changed = reader();
      expect((await ask(changed, { payload: { cwd: path.join(tmp, 'nowhere') } })).output).toBeNull();
      expect(changed).not.toHaveBeenCalled();
    });

    it('D16 all boards share one time budget, and no read starts after it', async () => {
      pending(SID, 'paged-board');
      pending(SID, 'third-board');
      vi.useFakeTimers();
      try {
        const changed = vi.fn<Changed>(() => new Promise((resolve) => { setTimeout(() => resolve(false), 70); }));
        let output: object | null | undefined;
        void ask(changed, { budgetMs: 100 }).then((r) => { output = r.output; });
        await vi.advanceTimersByTimeAsync(99);
        expect(boardsRead(changed)).toEqual(['continuous-claude', 'paged-board']);
        expect(output).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(output).toBeNull();
        await vi.advanceTimersByTimeAsync(500);
        expect(boardsRead(changed)).toEqual(['continuous-claude', 'paged-board']);
      } finally { vi.useRealTimers(); }
    });
  });
});

/**
 * Card atomic-write-lock-timeout. The context bus must key on the session_id in the hook payload.
 *
 * Bug: getBusId() reads COORDINATION_SESSION_ID, else ONE global file (~/.claude/.coordination-session-id).
 * Claude Code sets no such env var, so every live session resolves to the id of the session that
 * registered last. Their bus writes pile onto one context.json lock. On 2026-11-28 17 writers hit one
 * lock inside 5 ms; 14 hit the 200 ms cap and the doctor logged 14 errors.
 *
 * Source change that turns E1 and E3 green: the bus populators take payload.session_id first, the way
 * resolveSessionId() does (shared/session-id.ts:150). session-id.ts stays as it is.
 *
 * Isolation: a temp HOME and USERPROFILE. The real ~/.claude/.coordination-session-id is never read or written.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { runBusSessionPopulator } from '../bus-session-populator.js';

const KEYS = ['HOME', 'USERPROFILE', 'COORDINATION_SESSION_ID', 'CLAUDE_PROJECT_DIR', 'CCV3_BUS_OFF', 'CLAUDE_AGENT_ID'] as const;

const FILE_ID = 'file-session-other';
const PAYLOAD_ID = 'payload-session-mine';
const PROMPT = 'a prompt that is long enough to seed the bus intent field';

let root: string;
let projectDir: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  root = mkdtempSync(join(tmpdir(), 'bus-payload-id-'));
  const home = join(root, 'home');
  projectDir = join(root, 'proj');
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  // The one global file another session wrote last.
  writeFileSync(join(home, '.claude', '.coordination-session-id'), FILE_ID + '\n');
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.CLAUDE_PROJECT_DIR = projectDir;
  delete process.env.COORDINATION_SESSION_ID;
  delete process.env.CCV3_BUS_OFF;
  delete process.env.CLAUDE_AGENT_ID;
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(root, { recursive: true, force: true });
});

/** Session dirs the bus wrote under the project, by their session part. */
function busSessions(): string[] {
  const dir = join(projectDir, '.claude', 'cache', 'session');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((d) => d.replace(/-[0-9a-f]{12}$/, ''));
}

const payload = (sid?: string) => JSON.stringify({ session_id: sid, prompt: PROMPT, hook_event_name: 'UserPromptSubmit' });

describe('bus keys on the payload session_id', () => {
  it('E1: the payload id wins over the one global file', async () => {
    await runBusSessionPopulator(payload(PAYLOAD_ID));
    expect(busSessions()).toEqual([PAYLOAD_ID]);
  });

  it('E2 (control): with no payload id the global file is the fallback', async () => {
    await runBusSessionPopulator(payload(undefined));
    expect(busSessions()).toEqual([FILE_ID]);
  });

  it('E3: two sessions with different payload ids write two buses, never one', async () => {
    await runBusSessionPopulator(payload('session-a'));
    await runBusSessionPopulator(payload('session-b'));
    expect(busSessions().sort()).toEqual(['session-a', 'session-b']);
  });
});

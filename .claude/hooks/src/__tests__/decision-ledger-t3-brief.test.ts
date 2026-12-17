/**
 * decision-ledger, step t3-brief (card t3-guard-send-flow, step 1; design note E3 revision 2, design counsel T1 and T2).
 * Dave's tap on a T3 brief is recorded in the seat session. The hook stamps the FULL session id of the asking session on the row, so
 * the accept script can prove the tap came from the holder of re-program. Real store (a temp file); nothing is mocked.
 *
 * Failure modes, one test each:
 *   L1 the row of a t3-brief tap has no sessionId, or one that is not the session_id of the hook payload
 *   L2 a hook payload with no usable session id stores a made-up one (it must store none: no id, no seat proof)
 *   L3 a tap of another step (land) leaves the row without the sessionId (the stamp is on EVERY decision)
 *   L4 a tap with a label that is not an option records a row, or stores a sessionId for it
 *   L5 the stop text after the re-asks of a t3-brief question says "The action does not run." (no t3-brief tail) or names another step
 *   L6 a subagent tap (agent_id) records a t3-brief decision
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionRead, offerWrite } from '../shared/decisions-store.js';
import { handle } from '../decision-ledger.js';

const HEAD = 'c'.repeat(64);
const FILE = '.claudedocs/adversarial/2026-12-16-brief.md';
const SEAT = '45a61c13-7739-4f3e-b80f-55c082105b49';
const APPROVE = 'Approve this brief (Recommended)';
let dir = '';
let savedFile: string | undefined;
let savedSession: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'decision-ledger-t3-brief-'));
  savedFile = process.env.CCV3_DECISIONS_FILE;
  savedSession = process.env.CLAUDE_CODE_SESSION_ID;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
  delete process.env.CLAUDE_CODE_SESSION_ID;
});
afterEach(() => {
  if (savedFile === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = savedFile;
  if (savedSession === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = savedSession;
  rmSync(dir, { recursive: true, force: true });
});

const briefSpec = { header: 'T3 brief', question: `Approve the T3 brief ${FILE}?`, options: [{ label: APPROVE, description: 'Opens the brief for the seat.' }, { label: 'Not yet', description: 'Nothing changes.' }] };

function offer(step: 't3-brief' | 'land', spec = briefSpec): void {
  expect(offerWrite({ step, key: FILE, head: HEAD, spec }).ok).toBe(true);
}

function tap(spec: typeof briefSpec, answer: string, extra: Record<string, unknown> = { session_id: SEAT }): string {
  const questions = [{ question: spec.question, header: spec.header, multiSelect: false, options: spec.options }];
  return handle(JSON.stringify({ cwd: dir, hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { questions }, tool_response: { questions, answers: { [spec.question]: answer } }, ...extra }));
}

const rows = (): Record<string, { label?: string; sessionId?: string }> => (JSON.parse(readFileSync(join(dir, 'decisions.json'), 'utf8')) as { decisions: Record<string, { label?: string; sessionId?: string }> }).decisions;

describe('decision-ledger t3-brief row', () => {
  it('L1 stores the whole session id of the payload on a t3-brief decision', () => {
    offer('t3-brief');
    tap(briefSpec, APPROVE);
    const row = Object.values(rows())[0];
    expect(row.label).toBe(APPROVE);
    expect(row.sessionId).toBe(SEAT);
  });

  it('L2 a payload with no usable session id and no env id stores no sessionId', () => {
    offer('t3-brief');
    tap(briefSpec, APPROVE, { session_id: 's1' });
    const row = Object.values(rows())[0];
    expect(row.label).toBe(APPROVE);
    expect('sessionId' in row).toBe(false);
  });

  it('L3 a land decision carries the session id too', () => {
    const spec = { header: 'Land', question: 'Land PR #12?', options: [{ label: 'Land now', description: 'x' }, { label: 'Keep open', description: 'y' }] };
    offer('land', spec as typeof briefSpec);
    tap(spec as typeof briefSpec, 'Land now');
    expect(Object.values(rows())[0].sessionId).toBe(SEAT);
  });

  it('L4 an answer that is not an option records nothing', () => {
    offer('t3-brief');
    tap(briefSpec, 'yes please');
    expect(Object.keys(rows())).toHaveLength(0);
    expect(decisionRead({ step: 't3-brief', key: FILE, head: HEAD })).toBeNull();
  });

  it('L5 after the re-asks the stop text names the t3-brief step and its own tail', () => {
    offer('t3-brief');
    const out = [tap(briefSpec, 'x'), tap(briefSpec, 'x'), tap(briefSpec, 'x')].map((s) => (JSON.parse(s) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext ?? '');
    const last = out[2];
    expect(last).toContain('"t3-brief"');
    expect(last).toContain('The brief gets no disposition.');
    expect(last).not.toContain('The action does not run.');
  });

  it('L6 a subagent tap records nothing', () => {
    offer('t3-brief');
    tap(briefSpec, APPROVE, { session_id: SEAT, agent_id: 'agent-1' });
    expect(Object.keys(rows())).toHaveLength(0);
  });
});

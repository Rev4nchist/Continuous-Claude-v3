/**
 * RED rows for card context-ask-50: the third Stop-gate step that asks Dave for a handoff at 50% of the 1M window.
 * Design: .claudedocs/coordination/proposals/2026-12-11-context-50-handoff-proposal.md, plus the critic fixes in
 * .claudedocs/e2e-context-ask-50/01-critic-design2.md. Every row fails on main: the two modules do not exist yet.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideHandoffAsk, handoffAskReason } from '../shared/handoff-ask.js';
import { stopHandoffAsk, type AskDeps } from '../shared/handoff-ask-run.js';

const SID = '0f967af1-aaaa-4bbb-8ccc-123456789abc';
const usage = (tokens: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'assistant', ...extra, message: { usage: { input_tokens: 10, cache_read_input_tokens: tokens - 10, cache_creation_input_tokens: 0 } } });
const zeroRow = JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });

let dir: string;
let transcript: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-ask-')); transcript = ''; });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const deps = (over: Partial<AskDeps> = {}): AskDeps => ({ readTranscript: () => transcript, stateDir: dir, deferred: () => false, ...over });
const payload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ session_id: SID, transcript_path: 'x.jsonl', ...over });
const stop = async (over: Record<string, unknown> = {}, d: AskDeps = deps(), env: Record<string, string | undefined> = {}) =>
  (await stopHandoffAsk(payload(over), env, d)).output as { decision?: string; reason?: string } | null;

describe('decideHandoffAsk (pure rule)', () => {
  it('uses the 1M window: 499,999 tokens give none, 500,000 ask at level 50', () => {
    expect(decideHandoffAsk({ tokens: 499_999, level: 0 }).action).toBe('none');
    expect(decideHandoffAsk({ tokens: 500_000, level: 0 })).toMatchObject({ action: 'ask', level: 50 });
  });
  it('a first ask at 75% records level 70, so the next Stop is silent', () => {
    expect(decideHandoffAsk({ tokens: 750_000, level: 0 })).toMatchObject({ action: 'ask', level: 70 });
    expect(decideHandoffAsk({ tokens: 750_000, level: 70 }).action).toBe('none');
  });
  it('level 50 asks once more at 70%', () => {
    expect(decideHandoffAsk({ tokens: 700_000, level: 50 })).toMatchObject({ action: 'ask', level: 70 });
  });
  it('null, zero and negative tokens never ask and never re-arm', () => {
    for (const tokens of [null, 0, -5]) expect(decideHandoffAsk({ tokens, level: 50 }).action).toBe('none');
  });
  it('a positive count under 40% re-arms a record', () => {
    expect(decideHandoffAsk({ tokens: 300_000, level: 50 }).action).toBe('rearm');
  });
  it('the reason text names the header and puts the recommended option first', () => {
    const r = handoffAskReason(520_000);
    expect(r).toContain('Ctx handoff');
    expect(r.indexOf('Yes, write handoff (Recommended)')).toBeGreaterThan(-1);
    expect(r.indexOf('Yes, write handoff (Recommended)')).toBeLessThan(r.indexOf('Not now'));
  });
});

describe('stopHandoffAsk (the Stop step)', () => {
  it('49.9% gives no block and 50% blocks with the Ctx handoff reason', async () => {
    transcript = usage(499_000);
    expect(await stop()).toBeNull();
    transcript = usage(500_000);
    const out = await stop();
    expect(out?.decision).toBe('block');
    expect(out?.reason).toContain('Ctx handoff');
  });
  it('asks once: a second Stop with the record gives no block', async () => {
    transcript = usage(520_000);
    expect(await stop()).not.toBeNull();
    expect(await stop()).toBeNull();
  });
  it('a zero-usage row leaves the record alone, so a later 52% does not ask again', async () => {
    transcript = usage(520_000);
    await stop();
    transcript = zeroRow;
    expect(await stop()).toBeNull();
    transcript = usage(520_000);
    expect(await stop()).toBeNull();
  });
  it('a compact (under 40%) re-arms: the next 50% asks again', async () => {
    transcript = usage(520_000);
    await stop();
    transcript = usage(300_000);
    await stop();
    transcript = usage(520_000);
    expect((await stop())?.decision).toBe('block');
  });
  it('after the 50% ask, 70% asks once more and then stays silent', async () => {
    transcript = usage(520_000);
    await stop();
    transcript = usage(710_000);
    expect((await stop())?.decision).toBe('block');
    expect(await stop()).toBeNull();
  });
  it('a first ask at 75% records 70: the next Stop at 75% is silent', async () => {
    transcript = usage(750_000);
    expect((await stop())?.decision).toBe('block');
    expect(await stop()).toBeNull();
  });
  it('a deferred session gets no block and no record', async () => {
    transcript = usage(520_000);
    expect(await stop({}, deps({ deferred: () => true }))).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect((await stop())?.decision).toBe('block');
  });
  it('stop_hook_active, an sdk entrypoint and a subagent payload give no block', async () => {
    transcript = usage(520_000);
    expect(await stop({ stop_hook_active: true })).toBeNull();
    expect(await stop({}, deps(), { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toBeNull();
    expect(await stop({ agent_id: 'a1' })).toBeNull();
  });
  it('a record that cannot be written gives no block', async () => {
    transcript = usage(520_000);
    const file = path.join(dir, 'not-a-dir');
    fs.writeFileSync(file, 'x');
    expect(await stop({}, deps({ stateDir: path.join(file, 'sub') }))).toBeNull();
  });
  it('an isSidechain row last: the last main row decides', async () => {
    transcript = [usage(520_000), usage(10_000, { isSidechain: true })].join('\n');
    expect((await stop())?.decision).toBe('block');
  });
  it('a transcript that cannot be read gives no block', async () => {
    expect(await stop({}, deps({ readTranscript: () => null }))).toBeNull();
  });
});

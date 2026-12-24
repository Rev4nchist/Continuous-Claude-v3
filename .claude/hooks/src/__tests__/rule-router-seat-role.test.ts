/**
 * Card coord-seat-role-on-holder: the full seat card reaches a fresh seat by a deny-first router entry.
 * Seat read 2026-11-15: fire on `claim re-program` and on EVERY `adopt` (adopt names no lane id), once per session.
 * The card file is .claude/rules-ondemand/seat-role.md: the router reads only that folder.
 *
 * Ways this can fail (one test each):
 *  P1 a fresh seat that adopts gets no card (no manifest entry, or the entry is inject and the card is not whole)
 *  R2 the card file is missing, or its late line is not there (cut)
 *  R3 the entry fires on a builder claim, or on a note that only names adopt
 *  T6 the card or its short block holds a listed id shape, a sha, or a file name that a guard refuses (seat condition B)
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { matchRules, type Manifest } from '../rule-router.js';
import { readSeatShortCard, seatRoleLines, SEAT_BLOCK_MAX } from '../shared/breakpoint.js';

const CLAUDE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const manifest = JSON.parse(readFileSync(join(CLAUDE, 'rules-ondemand', 'manifest.json'), 'utf8')) as Manifest;
const LANE = 'node C:/Users/dkhay/.claude/scripts/lane.mjs';
const ids = (command: string): string[] =>
  matchRules({ session_id: 's', tool_name: 'Bash', tool_input: { command } }, manifest).map((r) => r.id);
const CARD = join(CLAUDE, 'rules-ondemand', 'seat-role.md');

describe('P1: a fresh seat gets the full card', () => {
  it('adopt fires seat-role', () => {
    expect(ids(`${LANE} adopt --from 11111111-2222-3333-4444-555555555555`)).toContain('seat-role');
  });
  it('claim re-program fires seat-role (and review-engine)', () => {
    const got = ids(`${LANE} claim re-program`);
    expect(got).toContain('seat-role');
    expect(got).toContain('review-engine');
  });
  it('the entry is deny-first', () => {
    const e = (manifest.rules as Array<{ id: string; mode: string }>).find((r) => r.id === 'seat-role');
    expect(e?.mode).toBe('deny-first');
  });
});

describe('R2: the card file exists whole', () => {
  it('has the short block and the late full-card line', () => {
    expect(existsSync(CARD)).toBe(true);
    const t = readFileSync(CARD, 'utf8');
    expect(t).toContain('<!-- short-card:start -->');
    expect(t).toContain('<!-- short-card:end -->');
    expect(t).toContain('After one 429, publish nothing until 18:00 CST');
  });
});

describe('R3: the entry stays quiet on other commands', () => {
  it.each([
    `${LANE} claim re-live-accrual`,
    `${LANE} claim coord-run-lock-and-go-row`,
    `${LANE} say "please adopt the plan" --to seat`,
    `${LANE} note my-lane "adopt --from x is next"`,
  ])('%s', (cmd) => {
    expect(ids(cmd)).not.toContain('seat-role');
  });
});

describe('T6: card hygiene (seat condition B)', () => {
  const text = existsSync(CARD) ? readFileSync(CARD, 'utf8') : '';
  it('the card file exists to scan', () => expect(text.length).toBeGreaterThan(0));
  it('holds no digit run of 3 or more digits (a PR number or listed id shape), except 429 and a clock time', () => {
    const runs = (text.match(/\d{3,}/g) ?? []).filter((r) => r !== '429' && r !== '1800');
    expect(runs).toEqual([]);
  });
  it('holds no 40-hex sha and no 7-hex-or-longer hex run', () => {
    expect(text.match(/\b[0-9a-f]{7,40}\b/g) ?? []).toEqual([]);
  });
  it('names no script or path that a guard refuses in a command text', () => {
    expect(text).not.toMatch(/land-pr/i);
    expect(text).not.toMatch(/review-engine[\\/]/i);
    expect(text).not.toMatch(/holdout-ids|answer-key/i);
  });
});

describe('seat item 4: the real short block fits its budget whole', () => {
  it('is at most SEAT_BLOCK_MAX bytes and cut() leaves it unchanged', () => {
    const home = join(CLAUDE, '..');
    const block = readSeatShortCard(home);
    expect(block).not.toBeNull();
    expect(Buffer.byteLength(block ?? '')).toBeLessThanOrEqual(SEAT_BLOCK_MAX);
    const lines = seatRoleLines({ boardOk: true, lanes: [{ id: 're-program', title: '', goal: '', next: '', milestone: null }] }, block);
    expect(lines.join('\n')).toContain(block ?? 'x');
  });
});

describe('CLI findings 1 and 2: the card is for the holder only and names the installed shim', () => {
  const text = existsSync(CARD) ? readFileSync(CARD, 'utf8') : '';
  it('the first sentence of the full card is conditional on lane re-program, and says it does not apply to builders', () => {
    const first = text.split('\n').find((l) => l.trim() && !l.startsWith('#')) ?? '';
    expect(first).toMatch(/^If you hold the program master card \(lane `re-program`\)/);
    expect(first).toMatch(/does not apply to you/);
  });
  it('the short block starts with the condition', () => {
    expect(readSeatShortCard(join(CLAUDE, '..'))).toMatch(/^If you hold lane re-program:/);
  });
  it('no tick line uses a bare lane.mjs command: each one names the installed shim', () => {
    const bare = text.split('\n').filter((l) => /lane\.mjs/.test(l) && !/C:\/Users\/dkhay\/\.claude\/scripts\/lane\.mjs/.test(l));
    expect(bare).toEqual([]);
  });
});

// Card coord-land-hold-probe: LAND HOLD is retired (Dave's tap A1, 2026-11-27). Evidence: .claudedocs/e2e-coord-land-hold-probe/verdict.md.
// A rule that names a hold that no longer exists sends a builder or the seat to wait for a word nobody sends.
describe('LAND HOLD is retired: no live rule names it', () => {
  const ROOT = join(CLAUDE, '..');
  const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');
  it('the full seat card and the short card do not send or wait on a hold', () => {
    expect(read('.claude/rules-ondemand/seat-role.md')).not.toMatch(/LAND HOLD|send a hold|A hold stops/);
  });
  it('the night-wrap skill does not tell a session to close a hold', () => {
    expect(read('.claude/skills/night-wrap/SKILL.md')).not.toMatch(/LAND HOLD/);
  });
  it('the rule text of V7.3, V7.4 and V7.11 (standard and lane-board) holds no live hold step', () => {
    for (const rel of ['docs/coordination/standard.md', '.claude/rules-ondemand/lane-board.md']) {
      expect(read(rel)).not.toMatch(/sends `LAND HOLD|A LAND HOLD stops|needs no LAND HOLD/);
    }
  });
});

// Step 2, item 9 (CodeRabbit minor): rule 7 is one paragraph of long sentences, and it never says what to do when --list prints accept.
// Change that breaks this: put two steps back into one sentence, or drop the accept line.
describe('rule 7 of the full card reads in short sentences and names the accept state', () => {
  const rule7 = readFileSync(CARD, 'utf8').split(/\r?\n/).find((l) => l.startsWith('7. `[T3-ADVISOR]`')) ?? '';
  const sentences = rule7.replace(/^7\.\s+/, '').split(/(?<=[.!?])\s+(?=[A-Z`])/);
  it('rule 7 is there', () => expect(rule7.length).toBeGreaterThan(0));
  it('no sentence of rule 7 is longer than 25 words', () => {
    const long = sentences.map((s) => ({ words: s.split(/\s+/).filter(Boolean).length, s })).filter((x) => x.words > 25);
    expect(long.map((x) => `${x.words}: ${x.s.slice(0, 60)}`)).toEqual([]);
  });
  it('rule 7 says: when --list prints accept, run the accept script and do not run --event', () => {
    expect(rule7).toContain('When `--list` prints `accept`, run `t3-brief-accept.mjs` and do not run `--event`.');
  });
});

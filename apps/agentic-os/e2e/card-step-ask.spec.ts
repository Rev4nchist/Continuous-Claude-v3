import { expect, test } from '@playwright/test';

import { maskSnapshot } from '../src/lib/snapshot-mask';
import { ASK_TEXT_LIMIT, STEP_TEXT_LIMIT, askTextOf, stepTextOf } from '../src/server/queries/card-step-ask';
import { countedAsks } from '../src/server/queries/fleet-card-fields';
import { workOf, type PlanItem, type SessionPlan } from '../src/server/queries/session-plan';

/**
 * Pure checks of the step text and the ask text on each card of the plain poll (card fleet-floor-card-step-ask): the current plan step
 * (the same rule as workSummary: blocked first when the chip is blocked, else the doing step, else the first todo) and the oldest open
 * ask, both scrubbed of shas, PR numbers, session uuids and links, and cut at a word. Pure Node: no server, no database, no browser
 * (playwright.pure.config.ts runs it). Each test names the source change that breaks it.
 */

const SHA40 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA8 = '6148d9d1';
const UUID = '84b20362-a3da-405f-b833-f42333e11c54';
const NOTION = 'https://app.notion.com/p/43576fd7ac8281d197b3fa6623a5747e';
const LISTED = 'zz-canary-listed-id-5521';

function item(id: string, text: string, status: PlanItem['status']): PlanItem {
  return { id, text, status, kind: 'task' };
}
function plan(items: PlanItem[]): SessionPlan {
  return { source: items.length ? 'tasks' : 'none', items };
}
const ask = (text: string, patch: Partial<{ answered: boolean; source: 'brief_set' | 'parsed' }> = {}) => ({
  text,
  answered: false,
  source: 'brief_set' as const,
  ...patch,
});

test.describe('stepTextOf and workOf', () => {
  test('S1 the doing step is the step text', () => {
    // Breaks when stepText stops following workOf, or workOf prefers the first todo to the doing step.
    const work = workOf(plan([item('1', 'read the code', 'done'), item('2', 'write the spec', 'doing'), item('3', 'ship', 'todo')]), 'working');
    expect(stepTextOf(work)).toBe('write the spec');
  });

  test('S2 no steps give null, and an all-done plan gives null', () => {
    // Breaks when an empty plan or a finished plan returns a leftover step.
    expect(stepTextOf(workOf(plan([]), 'working'))).toBeNull();
    expect(stepTextOf(workOf(plan([item('1', 'a', 'done'), item('2', 'b', 'done')]), 'working'))).toBeNull();
  });

  test('S3 with no doing step the first todo is the step text', () => {
    // Breaks when the todo fallback picks the last todo or a done item.
    const work = workOf(plan([item('1', 'a', 'done'), item('2', 'first todo', 'todo'), item('3', 'second todo', 'todo')]), null);
    expect(stepTextOf(work)).toBe('first todo');
  });

  test('S4 a blocked chip shows the blocked step first', () => {
    // Breaks when the chip rule of workOf is dropped from the new field.
    const work = workOf(plan([item('1', 'doing one', 'doing'), item('2', 'stuck on tap', 'blocked')]), 'blocked');
    expect(stepTextOf(work)).toBe('stuck on tap');
  });

  test('S5 a sha, PR number, uuid and link are scrubbed in the step text AND in workSummary.text', () => {
    // Breaks when workOf stops scrubbing, or the scrub runs on only one of the two fields.
    const raw = `merge ${SHA40} and ${SHA8} for PR 1075 and #1075 session ${UUID} see ${NOTION}`;
    const work = workOf(plan([item('1', raw, 'doing')]), null);
    for (const text of [work?.text ?? '', stepTextOf(work) ?? '']) {
      expect(text).toContain('[sha]');
      expect(text).toContain('[pr]');
      expect(text).toContain('[id]');
      expect(text).toContain('[link]');
      for (const bad of [SHA40, SHA8, '1075', UUID, 'notion.com']) expect(text).not.toContain(bad);
    }
  });

  test('S6 a long step is cut at 160 characters at a word, and a sha across the cut never leaks half of itself', () => {
    // Breaks when the cut runs BEFORE the scrub: a sha split at the cut is no longer 7 hex characters long and would stay.
    const raw = `${'word '.repeat(30)}${SHA40} tail words after the sha`;
    const text = stepTextOf(workOf(plan([item('1', raw, 'doing')]), null)) ?? '';
    expect(text.length).toBeLessThanOrEqual(STEP_TEXT_LIMIT);
    expect(text).not.toMatch(/[0-9a-f]{5,}/);
    const long = stepTextOf(workOf(plan([item('1', 'lorem '.repeat(80), 'doing')]), null)) ?? '';
    expect(long.length).toBeLessThanOrEqual(STEP_TEXT_LIMIT);
    expect(long.endsWith('…')).toBe(true);
  });

  test('S7 a listed id in the step text is masked by the boundary mask of the snapshot', () => {
    // Breaks when the new fields move out of the string walk of maskSnapshot.
    const card = { stepText: stepTextOf(workOf(plan([item('1', `review ${LISTED} now`, 'doing')]), null)) };
    const { value } = maskSnapshot({ cards: [card] }, { ok: true, ids: [LISTED] });
    expect(JSON.stringify(value)).not.toContain(LISTED);
  });
});

test.describe('askTextOf', () => {
  test('A1 the first open ask is the ask text, and no ask gives null', () => {
    // Breaks when the first and the last ask are mixed up, or an empty list throws.
    expect(askTextOf([ask('Tap the land question?'), ask('second')], false)).toBe('Tap the land question?');
    expect(askTextOf([], false)).toBeNull();
  });

  test('A2 a stale ask gives null, as askOpen reads 0 for it', () => {
    // Breaks when the stale flag of the card is not passed on, so the text shows while the count says zero.
    expect(askTextOf([ask('old question')], true)).toBeNull();
  });

  test('A3 an answered ask is skipped, and a parsed ask is hidden while the chip is working', () => {
    // Breaks when askTextOf reads the raw ask list and not the counted list that askOpen uses.
    const now = 100;
    const counted = countedAsks([ask('done', { answered: true }), ask('guess', { source: 'parsed' }), ask('real')], 'working', now);
    expect(askTextOf(counted, false)).toBe('real');
    const onlyParsed = countedAsks([ask('guess', { source: 'parsed' })], 'working', now);
    expect(askTextOf(onlyParsed, false)).toBeNull();
  });

  test('A4 a sha, PR number, uuid and link are scrubbed in the ask text', () => {
    // Breaks when the ask text skips scrubText.
    const text = askTextOf([ask(`Land ${SHA40} for PR 1075? session ${UUID} ${NOTION}`)], false) ?? '';
    expect(text).toContain('[sha]');
    expect(text).toContain('[pr]');
    expect(text).toContain('[id]');
    expect(text).toContain('[link]');
    for (const bad of [SHA40, '1075', UUID, 'notion.com']) expect(text).not.toContain(bad);
  });

  test('A5 a long ask is cut at 200 characters at a word with an ellipsis, a short one stays whole', () => {
    // Breaks when the limit is 160 or 240 by mistake, or the cut splits a word without need.
    const long = askTextOf([ask('question '.repeat(60))], false) ?? '';
    expect(long.length).toBeLessThanOrEqual(ASK_TEXT_LIMIT);
    expect(long.endsWith('…')).toBe(true);
    expect(long).not.toMatch(/quest…$/);
    expect(askTextOf([ask('short question')], false)).toBe('short question');
  });

  test('A6 line breaks and runs of spaces become single spaces', () => {
    // Breaks when the raw ask text with its line breaks reaches the card.
    expect(askTextOf([ask('first line\n\n  second   line')], false)).toBe('first line second line');
  });

  test('A7 a sha across the 200 character cut never leaks half of itself', () => {
    // Breaks when the cut runs before the scrub.
    const text = askTextOf([ask(`${'a question word '.repeat(12)}${SHA40} more`)], false) ?? '';
    expect(text.length).toBeLessThanOrEqual(ASK_TEXT_LIMIT);
    expect(text).not.toMatch(/[0-9a-f]{5,}/);
  });

  test('A8 a listed id in the ask text is masked by the boundary mask of the snapshot', () => {
    // Breaks when the new field moves out of the string walk of maskSnapshot.
    const card = { askText: askTextOf([ask(`ask about ${LISTED}`)], false) };
    const { value } = maskSnapshot({ cards: [card] }, { ok: true, ids: [LISTED] });
    expect(JSON.stringify(value)).not.toContain(LISTED);
  });
});

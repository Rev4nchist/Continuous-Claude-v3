import { expect, test } from '@playwright/test';

import { cardFront, compileProjectRules, projectOf, stateWords } from '../src/lib/work-cards';

/**
 * Pure checks of the card data of the Work tab (card aos-tracker, step aos-tracker-a).
 * A card shows what it is for in plain words and which project it belongs to. The project is not stored: it comes from the rules file
 * scripts/coordination/lane-projects.json, the same two passes as scripts/coordination/lane-dash-project.mjs (pass 1: id regex or id list,
 * first rule wins; pass 2: track; else no project). Dave's answers of 2026-11-28: a card with no plain line says "No plain line yet";
 * a lane with no project shows "No project". Each test names the source change that breaks it.
 */

const RULES = compileProjectRules({
  version: 1,
  projects: [
    { key: 'by-track', name: 'By track', tracks: ['t-one'] },
    { key: 'review-engine', name: 'Review engine', idRe: '^(re-|hf-)', ids: ['odd-lane'], tracks: [] },
    { key: 'guards', name: 'Guards and security', idRe: '^(?:.*-)?guard(?:-|$)', tracks: ['t-two'] },
  ],
});

test.describe('projectOf', () => {
  // Breaks when the track pass runs before the id pass: lane re-x has track t-one and the first rule would win.
  test('P1 pass 1 (id) beats pass 2 (track) whatever the rule order', () => {
    expect(projectOf({ id: 're-x', track: 't-one' }, RULES).key).toBe('review-engine');
  });

  // Breaks when the regex is not anchored at the start of the id.
  test('P2 an id regex matches from the start of the id only', () => {
    expect(projectOf({ id: 'xre-foo', track: null }, RULES).key).toBeNull();
  });

  // Breaks when only the first alternative of the pattern is anchored.
  test('P3 every alternative of an id regex is anchored', () => {
    expect(projectOf({ id: 'xhf-1', track: null }, RULES).key).toBeNull();
    expect(projectOf({ id: 'hf-1', track: null }, RULES).key).toBe('review-engine');
  });

  // Breaks when the id list is ignored.
  test('P4 an id in the id list matches', () => {
    expect(projectOf({ id: 'odd-lane', track: null }, RULES).key).toBe('review-engine');
  });

  // Breaks when the track pass is dropped.
  test('P5 a lane with no id match falls back to its track', () => {
    expect(projectOf({ id: 'zzz', track: 't-two' }, RULES)).toEqual({ key: 'guards', name: 'Guards and security' });
  });

  // Breaks when an unmatched lane gets a guess or the old word "unassigned".
  test('P6 no rule matches: the card says "No project", with no key', () => {
    expect(projectOf({ id: 'zzz', track: 'nothing' }, RULES)).toEqual({ key: null, name: 'No project' });
  });

  // Breaks when a string is accepted for ids or tracks: String.includes would match by substring.
  test('P7 ids and tracks that are not arrays match nothing', () => {
    const rules = compileProjectRules({ projects: [{ key: 'a', name: 'A', ids: 'abc', tracks: 'xyz' }] });
    expect(projectOf({ id: 'b', track: 'y' }, rules).key).toBeNull();
  });

  // Breaks when a rule with no idRe is built as new RegExp(undefined), which matches every id.
  test('P8 a rule with no id regex matches no id', () => {
    const rules = compileProjectRules({ projects: [{ key: 'a', name: 'A' }] });
    expect(projectOf({ id: 'anything', track: null }, rules).key).toBeNull();
  });

  // Breaks when a bad rule is skipped without a word: a pattern that matches the empty id would match every lane.
  test('P9 a bad rule throws and names the rule key', () => {
    expect(() => compileProjectRules({ projects: [{ key: 'loose', name: 'L', idRe: '^(a|)' }] })).toThrow(/loose/);
    expect(() => compileProjectRules({ projects: [{ key: 'loose2', name: 'L', idRe: 'no-caret' }] })).toThrow(/loose2/);
    expect(() => compileProjectRules({ projects: [{ key: 'bad3', name: 'L', idRe: '^(' }] })).toThrow(/bad3/);
  });

  // Breaks when a sparse lane or null rules throw: the page must still draw.
  test('P10 projectOf never throws: a sparse lane or no rules read as "No project"', () => {
    expect(projectOf({ id: '', track: undefined as unknown as null }, RULES).name).toBe('No project');
    expect(projectOf({ id: 're-x', track: null }, null).name).toBe('No project');
  });

  // Breaks when the project name falls back to a path or the rule text instead of the key.
  test('P11 a rule with no name shows its key', () => {
    const rules = compileProjectRules({ projects: [{ key: 'only-key', idRe: '^q-' }] });
    expect(projectOf({ id: 'q-1', track: null }, rules)).toEqual({ key: 'only-key', name: 'only-key' });
  });
});

test.describe('cardFront', () => {
  // Breaks when the card shows the raw title in place of the missing line (Dave's decision 4: "No plain line yet").
  test('F1 no plain line: the heading is the title as it is and the line says "No plain line yet"', () => {
    expect(cardFront({ id: 'aos-x', title: 'Fix the seat page' }, null)).toEqual({
      heading: 'Fix the seat page',
      line: 'No plain line yet',
      hasPlainLine: false,
      kept: false,
    });
  });

  // Breaks when a "keep the title" record (null in the map) reads as a missing line: the card would say "No plain line yet" under a title that is
  // already clear (Dave's ten-card read: the raw title was easier on one card).
  test('F6 a keep-the-title record gives no line and no "No plain line yet", and says the title is kept', () => {
    const lines = new Map<string, string | null>([['aos-x', null]]);
    expect(cardFront({ id: 'aos-x', title: 'Fix the seat page' }, lines)).toEqual({ heading: 'Fix the seat page', line: '', hasPlainLine: false, kept: true });
  });

  // Breaks when the stored line is ignored or looked up by the title instead of the lane id.
  test('F2 a stored plain line shows, found by lane id', () => {
    const lines = new Map([['aos-x', 'The Seat page shows what the seat knows.']]);
    const front = cardFront({ id: 'aos-x', title: 'Fix the seat page' }, lines);
    expect(front.line).toBe('The Seat page shows what the seat knows.');
    expect(front.hasPlainLine).toBe(true);
  });

  // Breaks when an empty or blank stored line counts as a line: the card would show nothing.
  test('F3 a blank stored line reads as no line', () => {
    const lines = new Map([['aos-x', '   ']]);
    expect(cardFront({ id: 'aos-x', title: 'T' }, lines).line).toBe('No plain line yet');
  });

  // Breaks when a lane id of the Map prototype (constructor) finds a value on an object lookup.
  test('F4 a lane id that is an object property name finds no line', () => {
    const lines = new Map<string, string>();
    expect(cardFront({ id: 'constructor', title: 'T' }, lines).hasPlainLine).toBe(false);
  });

  // Breaks when a line with a long text is passed on whole: a card front is a short line (25 words or fewer).
  test('F5 a stored line over 25 words is cut at 25 words with an ellipsis', () => {
    const long = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
    const line = cardFront({ id: 'a', title: 'T' }, new Map([['a', long]])).line;
    expect(line.split(' ').length).toBe(25);
    expect(line.endsWith('…')).toBe(true);
  });
});

test.describe('stateWords', () => {
  // Breaks when a state keeps its database word (backlog, active, review) that Dave does not use.
  test('S1 each state has plain words; an unknown or empty state is "Not started"', () => {
    expect(stateWords('backlog')).toBe('Not started');
    expect(stateWords('ready')).toBe('Ready to start');
    expect(stateWords('active')).toBe('In progress');
    expect(stateWords('blocked')).toBe('Blocked');
    expect(stateWords('review')).toBe('Waiting for review');
    expect(stateWords('done')).toBe('Done');
    expect(stateWords('weird')).toBe('Not started');
    expect(stateWords(null)).toBe('Not started');
  });

  // Breaks when a prototype name such as toString reads through to a function.
  test('S2 a state named like an object property is "Not started"', () => {
    expect(stateWords('toString')).toBe('Not started');
    expect(stateWords('__proto__')).toBe('Not started');
  });
});

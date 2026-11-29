import { expect, test } from '@playwright/test';

import { detailState, milestonePath, parseNote, parseScope } from '../src/lib/work-detail';

/**
 * Pure checks of the opened card of the Work tab (card aos-tracker, step aos-tracker-a 3). A lane scope is free text with labelled parts
 * (OWNS, NEVER or DOES NOT EDIT, DONE WHEN, GOAL, WAITS ON, RELATES TO) and a lane note holds NEXT and WAITS ON. The opened card shows the parts as
 * separate fields. A missing part is null, never a guess. Each test names the source change that breaks it.
 */

test.describe('parseScope', () => {
  // Breaks when the parts are not cut at the next label, or a part keeps its label or its trailing full stop.
  test('D1 the parts are cut at the next label', () => {
    const p = parseScope('GOAL: show the work. OWNS: apps/agentic-os. NEVER: the lane CLI. DONE WHEN: the spec passes. RELATES TO: re-program, lane-x');
    expect(p).toMatchObject({ goal: 'show the work', owns: 'apps/agentic-os', never: 'the lane CLI', doneWhen: 'the spec passes' });
    expect(p.relatesTo).toEqual(['re-program', 'lane-x']);
  });

  // Breaks when the older wording DOES NOT EDIT is not read as the never part.
  test('D2 DOES NOT EDIT reads as the never part', () => {
    expect(parseScope('OWNS: a.mjs. DOES NOT EDIT: lane.mjs, the tests.').never).toBe('lane.mjs, the tests');
  });

  // Breaks when the first RELATES TO wins (the hook reads the LAST one), or ids are cut on commas only (one seen scope has no comma).
  test('D3 the last RELATES TO wins; ids split on space or comma; only lane ids stay; no duplicates', () => {
    const p = parseScope('RELATES TO: old-one. OWNS: x. RELATES TO: coderabbit-guard-answer-key re-program, re-program, NOT A LANE!');
    expect(p.relatesTo).toEqual(['coderabbit-guard-answer-key', 're-program']);
  });

  // Breaks when a lower case word or the end of a longer word counts as a label (DOWNS: is not OWNS:).
  test('D4 a label is upper case and starts a word', () => {
    const p = parseScope('He owns: nothing. DOWNS: nothing either. OWNS: the real part');
    expect(p.owns).toBe('the real part');
  });

  // Breaks when a null or empty scope throws or returns text for a missing part.
  test('D5 null and empty scopes give no parts', () => {
    for (const input of [null, '', '   ']) {
      expect(parseScope(input)).toEqual({ goal: null, owns: null, never: null, doneWhen: null, waitsOn: null, relatesTo: [] });
    }
  });

  // Breaks when a long part is passed whole: the card holds a short text.
  test('D6 a part over 600 characters is cut with an ellipsis', () => {
    const p = parseScope(`OWNS: ${'x'.repeat(900)}`);
    expect(p.owns?.length).toBe(600);
    expect(p.owns?.endsWith('…')).toBe(true);
  });

  // Breaks when a WAITS ON at the start of the scope is lost.
  test('D7 WAITS ON at the start is read', () => {
    expect(parseScope('WAITS ON: coord-seat-land-tail. OWNS: y').waitsOn).toBe('coord-seat-land-tail');
  });

  // Breaks when a list of 30 ids is passed whole.
  test('D8 at most 12 related lanes', () => {
    const ids = Array.from({ length: 30 }, (_, i) => `lane-${i}`).join(', ');
    expect(parseScope(`RELATES TO: ${ids}`).relatesTo).toHaveLength(12);
  });
});

test.describe('parseNote', () => {
  // Breaks when the status text, the wait and the next step run together.
  test('N1 the note gives a status, a wait and a next step', () => {
    const n = parseNote('17:46 CST READY sent. WAITS ON: seat land word. NEXT: Land ask by ship-ask, then land.');
    expect(n).toEqual({ status: '17:46 CST READY sent', waitsOn: 'seat land word', next: 'Land ask by ship-ask, then land' });
  });

  // Breaks when a note with no labels loses its text or invents a next step.
  test('N2 a note with no label is the status only', () => {
    expect(parseNote('just a line')).toEqual({ status: 'just a line', waitsOn: null, next: null });
  });

  // Breaks when a GOAL or OWNS label inside a note is cut away from the status text.
  test('N5 only WAITS ON and NEXT are note labels: a GOAL stays in the status', () => {
    expect(parseNote('GOAL: x seen. NEXT: y')).toEqual({ status: 'GOAL: x seen', waitsOn: null, next: 'y' });
  });

  // Breaks when null throws.
  test('N3 a missing note gives nothing', () => {
    expect(parseNote(null)).toEqual({ status: null, waitsOn: null, next: null });
  });

  // Breaks when the status is not cut: a note can be long.
  test('N4 each part is cut at 600 characters', () => {
    const n = parseNote(`${'s'.repeat(900)} NEXT: ${'n'.repeat(900)}`);
    expect(n.status?.length).toBe(600);
    expect(n.next?.length).toBe(600);
  });
});

test.describe('detailState', () => {
  // Breaks when a failed read is told apart from a read that is still running: the card would say "Loading" for ever (Phase E, PR 803 minor).
  test('S1 no answer yet is loading, a failed read is failed, a missing lane is missing, a found lane is ready', () => {
    expect(detailState(null)).toBe('loading');
    expect(detailState({ found: true, failed: true })).toBe('failed');
    expect(detailState({ found: false, failed: false })).toBe('missing');
    expect(detailState({ found: true, failed: false })).toBe('ready');
  });

  // Breaks when a failed read that also says found:false is shown as a lane that left the board: a read error is not a missing lane.
  test('S2 failed wins over missing', () => {
    expect(detailState({ found: false, failed: true })).toBe('failed');
  });
});

test.describe('milestonePath', () => {
  // Breaks when an id that is not a plain lane id (a path piece) builds a path.
  test('M1 only a plain lane id gives the milestone file path', () => {
    expect(milestonePath('aos-tracker')).toBe('.claudedocs/coordination/milestones/aos-tracker.md');
    expect(milestonePath('../x')).toBeNull();
    expect(milestonePath('a/b')).toBeNull();
    expect(milestonePath('')).toBeNull();
  });
});

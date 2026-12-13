/**
 * wait-nudge: card comms-latency, part (2). The pure rule that decides which line a lane holder sees when its turn ends.
 * Seat ruling 12-09 11:2x CST (rows 2 and 3) and 11:3x CST. The rule reads the text of the lane note and one flag (is a wake-watch live).
 * It never blocks by itself: it returns a line or null. How the line reaches the session is the hook's business.
 *
 * Failure list, each with the source change that turns it red:
 *   N1  WAITS ON "nothing", "nothing yet" or an empty value is "no wait"; a named thing is a wait       -> treat any text after WAITS ON as a wait
 *   N2  a wait with a live wake-watch gives no line; with none it gives the watcher line                -> ignore the heartbeat flag
 *   N3  WAITS ON nothing and a NEXT step gives the NEXT line; no NEXT, or no WAITS ON at all, gives none -> warn on a note with no WAITS ON
 *   N4  a real wait with no watcher gives the watcher line only, even when the note has a NEXT step      -> give both lines
 *   N5  an empty or missing note gives no line                                                            -> throw, or warn, on null
 *   N6  the WAITS ON value ends at NEXT: ("WAITS ON: NEXT: do x" is an empty value)                      -> read the value past NEXT:
 *   N7  letter case of the words does not matter                                                          -> a case-sensitive match
 *   N8  the two line texts are the ones of the ruling                                                     -> change a word of either line
 */
import { describe, expect, it } from 'vitest';
import { NEXT_NO_WAIT_LINE, WAIT_NO_WATCHER_LINE, parseLaneNote, waitNudge } from '../shared/wait-nudge.js';

describe('N1 parseLaneNote reads the wait and the next step', () => {
  it.each([
    ['WAITS ON: nothing. NEXT: build it', false],
    ['10:12 CST WAITS ON: nothing yet. NEXT: start', false],
    ['WAITS ON: . NEXT: start', false],
    ['WAITS ON:    NEXT: start', false],
    ['WAITS ON: seat slot word. NEXT: start', true],
    ['WAITS ON: a quiet slot (load under 70). NEXT: rerun', true],
  ])('%s -> waits %s', (note, waits) => {
    expect(parseLaneNote(note).waits).toBe(waits);
  });
});

describe('N2 N4 the watcher line', () => {
  const note = 'WAITS ON: the seat. NEXT: ship it';
  it('N2 a live watcher gives no line; no watcher gives the watcher line', () => {
    expect(waitNudge({ note, watcherLive: true })).toBeNull();
    expect(waitNudge({ note, watcherLive: false })).toBe(WAIT_NO_WATCHER_LINE);
  });
  it('N4 a real wait with no watcher gives the watcher line only, though the note has a NEXT step', () => {
    expect(waitNudge({ note, watcherLive: false })).toBe(WAIT_NO_WATCHER_LINE);
  });
});

describe('N3 the NEXT line', () => {
  it('WAITS ON nothing and a NEXT step gives the NEXT line, whatever the watcher says', () => {
    expect(waitNudge({ note: 'WAITS ON: nothing. NEXT: build it', watcherLive: false })).toBe(NEXT_NO_WAIT_LINE);
    expect(waitNudge({ note: 'WAITS ON: nothing. NEXT: build it', watcherLive: true })).toBe(NEXT_NO_WAIT_LINE);
  });
  it('WAITS ON nothing with no NEXT step gives no line', () => {
    expect(waitNudge({ note: 'WAITS ON: nothing.', watcherLive: false })).toBeNull();
    expect(waitNudge({ note: 'WAITS ON: nothing. NEXT:', watcherLive: false })).toBeNull();
  });
  it('a note with no WAITS ON gives no line, with or without a NEXT step', () => {
    expect(waitNudge({ note: 'NEXT: build it', watcherLive: false })).toBeNull();
    expect(waitNudge({ note: 'Built and pushed.', watcherLive: false })).toBeNull();
  });
});

describe('N5 N6 N7 N8 edges', () => {
  it('N5 an empty or missing note gives no line', () => {
    expect(waitNudge({ note: '', watcherLive: false })).toBeNull();
    expect(waitNudge({ note: null, watcherLive: false })).toBeNull();
    expect(waitNudge({ note: undefined, watcherLive: false })).toBeNull();
  });
  it('N6 the WAITS ON value ends at NEXT:', () => {
    expect(parseLaneNote('WAITS ON: NEXT: do x').waits).toBe(false);
    expect(parseLaneNote('WAITS ON: NEXT: do x').next).toBe(true);
  });
  it('N7 letter case does not matter', () => {
    expect(parseLaneNote('waits on: Nothing. next: do x')).toEqual({ waits: false, hasWaitsOn: true, next: true });
    expect(waitNudge({ note: 'Waits On: the seat', watcherLive: false })).toBe(WAIT_NO_WATCHER_LINE);
  });
  it('N8 the two lines are the ones of the ruling', () => {
    expect(WAIT_NO_WATCHER_LINE).toBe('WAITS ON is in your lane note and no wake-watch runs. Start node C:/Users/dkhay/continuous-claude/scripts/coordination/wake-watch.mjs with run_in_background, once.');
    expect(NEXT_NO_WAIT_LINE).toBe('Your lane note names a NEXT step and nothing it waits on. Do the NEXT step, or write what it waits on.');
  });
});

describe('N9 a wait on Dave /compact is no wait (card context-ask-50, critic high 2)', () => {
  it.each([
    'WAITS ON: Dave /compact. NEXT: continue after the compact',
    '08:10 CST WAITS ON: Dave /compact',
  ])('%s -> no line, no watcher', (note) => {
    expect(parseLaneNote(note).waits).toBe(false);
    expect(waitNudge({ note, watcherLive: false })).toBeNull();
  });
  it('a wait on a word from the seat still gives the watcher line', () => {
    expect(waitNudge({ note: 'WAITS ON: seat slot word. NEXT: start', watcherLive: false })).toBe(WAIT_NO_WATCHER_LINE);
  });
});

describe('N10 W1 a wait on auto /compact (ctx-cycle) is no wait only while the cycle is active (card ctx-auto-cycle)', () => {
  const NOTE = 'WAITS ON: auto /compact (ctx-cycle). NEXT: continue after the resume';
  it('an active cycle: no line, no watcher, not a wait', () => {
    expect(parseLaneNote(NOTE, true).waits).toBe(false);
    expect(waitNudge({ note: NOTE, watcherLive: false, cycleActive: true })).toBeNull();
    expect(waitNudge({ note: '16:40 CST WAITS ON: Auto /compact (ctx-cycle). NEXT: x', watcherLive: false, cycleActive: true })).toBeNull();
  });
  it('no active cycle (idle, done, failed, no record): the stale note draws the watcher line', () => {
    expect(waitNudge({ note: NOTE, watcherLive: false })).toBe(WAIT_NO_WATCHER_LINE);
    expect(waitNudge({ note: NOTE, watcherLive: false, cycleActive: false })).toBe(WAIT_NO_WATCHER_LINE);
    expect(waitNudge({ note: NOTE, watcherLive: true, cycleActive: false })).toBeNull();
  });
  it('a word that only starts like auto /compact is a real wait', () => {
    expect(waitNudge({ note: 'WAITS ON: auto /compactor. NEXT: x', watcherLive: false, cycleActive: true })).toBe(WAIT_NO_WATCHER_LINE);
  });
  it('Dave /compact stays exempt with the cycle flag on or off', () => {
    expect(waitNudge({ note: 'WAITS ON: Dave /compact', watcherLive: false })).toBeNull();
    expect(waitNudge({ note: 'WAITS ON: Dave /compact', watcherLive: false, cycleActive: true })).toBeNull();
  });
});

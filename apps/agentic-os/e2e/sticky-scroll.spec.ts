import { expect, test } from '@playwright/test';

import { headingNeedsScroll } from '../src/lib/sticky-scroll';

/**
 * Card agentic-os-ranked-list, a carried finding of PR 930 (CodeRabbit CLI run 1, minor): MissionControl's focus effect scrolls a heading
 * into view only when the heading is off screen (top < 0 or bottom > the window height). Since card 1 the top bar is sticky, so a heading
 * that is on screen but under the bar (top between 0 and the bar bottom) is hidden and must scroll too.
 *
 * Ways the unit can fail (one test each):
 *   1 a heading under the sticky bar (top 0 to the bar bottom) is not scrolled
 *   2 a heading fully below the bar and inside the window is scrolled for no reason (the page would jump on every focus)
 *   3 a heading above the window, or one that runs below it, is not scrolled
 *   4 a heading that starts exactly at the bar bottom is scrolled, or one pixel under the bar is not
 *   5 a bad number (NaN, Infinity) hides the heading: the answer must be "scroll"
 */

test('1 a heading on screen but under the sticky bar needs a scroll', () => {
  expect(headingNeedsScroll(20, 60, 52, 844)).toBe(true);
  expect(headingNeedsScroll(0, 40, 52, 844)).toBe(true);
});

test('2 a heading below the bar and inside the window needs no scroll', () => {
  expect(headingNeedsScroll(120, 160, 52, 844)).toBe(false);
});

test('3 a heading above the window or past its bottom needs a scroll', () => {
  expect(headingNeedsScroll(-5, 30, 52, 844)).toBe(true);
  expect(headingNeedsScroll(800, 860, 52, 844)).toBe(true);
});

test('4 the edge: top equal to the bar bottom is visible, one pixel under is hidden', () => {
  expect(headingNeedsScroll(52, 90, 52, 844)).toBe(false);
  expect(headingNeedsScroll(51, 90, 52, 844)).toBe(true);
});

test('5 a bad number means "scroll"', () => {
  expect(headingNeedsScroll(Number.NaN, 60, 52, 844)).toBe(true);
  expect(headingNeedsScroll(100, Number.POSITIVE_INFINITY, 52, 844)).toBe(true);
  expect(headingNeedsScroll(100, 140, Number.NaN, 844)).toBe(true);
});

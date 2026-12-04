/**
 * Card agentic-os-ranked-list, a carried finding of PR 930: since the top bar is sticky, a heading can be on screen and still hidden under
 * the bar. True when the heading must scroll into view: it starts above the bar bottom (this covers a heading above the window, top < 0),
 * or it runs past the bottom of the window. A bad number is "scroll": hiding a heading is worse than one extra scroll.
 */
export function headingNeedsScroll(top: number, bottom: number, barBottom: number, innerHeight: number): boolean {
  if (![top, bottom, barBottom, innerHeight].every(Number.isFinite)) return true;
  return top < barBottom || bottom > innerHeight;
}

import { ageWords } from './seat-inbox';

/**
 * The words of the Seat page (card agentic-os-redesign, PR 2). PURE: no I/O, no clock (the caller passes `nowMs`), no browser locale.
 * A fact is a label-less row: an id, a value and an optional hint. Every value is a fixed plain phrase, a time in the Chicago zone or
 * "[not checked]". A value that is missing is never 0 and never blank: it reads [not checked] and `checked` is false. The labels live in the
 * view, next to the id (a phone keeps every label).
 */

export const NOT_CHECKED = '[not checked]';

/** The ok branch fields of the seat view that the page reads, and the not-ok branch. A SeatView (readers.ts) fits. */
export type SeatLike =
  | {
      ok: true;
      compactsIn24h: number;
      lastCompactAtMs: number | null;
      breakpointAtMs: number | null;
      handoffAtMs: number | null;
      handoffOutcome: string | null;
      inbox: unknown;
      weeklyPct: number | null;
      weeklyResetsAtMs: number | null;
    }
  | { ok: false; reason: string };

export type SeatFact = { id: string; value: string; checked: boolean; hint: string | null };

const OUTCOME_WORDS: Record<string, string> = {
  SUCCEEDED: 'Done',
  PARTIAL_PLUS: 'Mostly done, small issues left',
  PARTIAL_MINUS: 'Some progress, big issues left',
  FAILED: 'Abandoned or blocked',
};

/** A plain phrase for a handoff outcome code. An unknown code is [not checked], never the raw code. */
export function outcomeWords(outcome: string | null): string {
  return outcome !== null && Object.hasOwn(OUTCOME_WORDS, outcome) ? (OUTCOME_WORDS[outcome] as string) : NOT_CHECKED;
}

// Explicit zone, never the host zone: the server render and the browser must print the same text.
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

/** "Fri 4 Dec, 23:00 CST": the Chicago date and clock, with the zone name that holds at that time. */
export function formatCtDateTime(ms: number): string {
  const part = new Map(DATE_TIME.formatToParts(ms).map((p) => [p.type, p.value]));
  return `${part.get('weekday')} ${part.get('day')} ${part.get('month')}, ${part.get('hour')}:${part.get('minute')} ${part.get('timeZoneName')}`;
}

/** How long until a reset time: "in 40 min", "in 5 h", "in 3 days", or "already passed". Rounds down. */
export function resetHint(resetMs: number, nowMs: number): string {
  const minutes = Math.floor((resetMs - nowMs) / 60_000);
  if (minutes < 0) return 'already passed';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `in ${hours} h`;
  return `in ${Math.floor(hours / 24)} days`;
}

const missing = (id: string, hint: string | null = null): SeatFact => ({ id, value: NOT_CHECKED, checked: false, hint });
const timeFact = (id: string, ms: number | null, nowMs: number): SeatFact =>
  ms === null ? missing(id) : { id, value: formatCtDateTime(ms), checked: true, hint: ageWords(ms, nowMs) };

export const FACT_IDS = [
  'seat-week', 'seat-reset', 'seat-ctx', 'seat-cost', 'seat-compacts', 'seat-last-compact', 'seat-breakpoint', 'seat-handoff-date', 'seat-handoff-outcome',
] as const;

/** The nine facts of the Seat page in page order. A seat that is not read (no holder) gives nine [not checked] and the reason on the first. */
export function seatFacts(seat: SeatLike, nowMs: number): SeatFact[] {
  if (!seat.ok) return FACT_IDS.map((id, index) => missing(id, index === 0 ? seat.reason : null));
  return [
    seat.weeklyPct === null ? missing('seat-week') : { id: 'seat-week', value: `${seat.weeklyPct}%`, checked: true, hint: null },
    seat.weeklyResetsAtMs === null
      ? missing('seat-reset')
      : { id: 'seat-reset', value: formatCtDateTime(seat.weeklyResetsAtMs), checked: true, hint: resetHint(seat.weeklyResetsAtMs, nowMs) },
    missing('seat-ctx'),
    missing('seat-cost'),
    { id: 'seat-compacts', value: String(seat.compactsIn24h), checked: true, hint: null },
    timeFact('seat-last-compact', seat.lastCompactAtMs, nowMs),
    timeFact('seat-breakpoint', seat.breakpointAtMs, nowMs),
    timeFact('seat-handoff-date', seat.handoffAtMs, nowMs),
    seat.handoffOutcome === null ? missing('seat-handoff-outcome') : { id: 'seat-handoff-outcome', value: outcomeWords(seat.handoffOutcome), checked: outcomeWords(seat.handoffOutcome) !== NOT_CHECKED, hint: null },
  ];
}

/** A renderable view. All clocks use absolute UTC milliseconds. */
export type Signal = 'working' | 'request' | 'blocked' | 'idle' | 'waiting' | 'done' | 'unknown' | 'left';
export type Work = { kind: 'Blocked' | 'Doing' | 'Next' | 'Goal' | 'Title' | 'Request' | 'Unknown'; text: string };
export type EventPoint = { at: number; signal: Signal; text: string; baseline?: boolean; gap?: boolean };
export type Gap = { start: number; end: number };
export type Series = { events: EventPoint[]; gaps: Gap[]; until: number };
export type RequestInfo = {
  text: string;
  kind: string;
  count: number;
  source: string;
  age: number;
  recommendation?: string | null;
};
export type Session = {
  id: string;
  shortId: string;
  name: string;
  project: string;
  lanes: string[];
  work: Work;
  signal: Signal;
  chip?: string | null;
  workSource?: string;
  blocked: boolean;
  request: RequestInfo | null;
  quiet: boolean;
  seen: number | null;
  stateAt: number | null;
  plan: { done: number; total: number; unproven: number } | null;
  context: number | null;
  next?: string;
  blocker?: string;
  current?: string;
  past?: boolean;
};
export const signals = {
  working: { label: 'Working', tone: 'c', color: '#72e1ee', y: 18 },
  request: { label: 'Needs you', tone: 'a', color: '#ffb464', y: 8 },
  blocked: { label: 'Blocked', tone: 'r', color: '#ff8272', y: 35 },
  idle: { label: 'Idle', tone: 'dim', color: '#9bb1bf', y: 26 },
  waiting: { label: 'Waiting', tone: 'dim', color: '#9bb1bf', y: 26 },
  done: { label: 'Done', tone: 'dim', color: '#9bb1bf', y: 26 },
  unknown: { label: 'Unreported', tone: 'dim', color: '#9bb1bf', y: 26 },
  left: { label: 'Left live view', tone: 'dim', color: '#9bb1bf', y: 26 },
} as const;

export const WINDOW = 30 * 60_000;
// Only the exact live instant belongs at the end. Rounding a mark forward
// by even a few milliseconds can hide a newer observation from the range.
export const markerSeconds = (now: number, mark: number) =>
  Math.floor((Math.max(now - WINDOW, Math.min(mark, now)) - (now - WINDOW)) / 1000);
const clock = (precise: boolean) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
    ...(precise ? { second: '2-digit' } : {}),
  });
const minutes = clock(false);
const seconds = clock(true);
export const ct = (ms: number, precise = false) => (precise ? seconds : minutes).format(ms);
export const two = (n: number) => String(n).padStart(2, '0');
export function age(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  return Math.floor(s / 3600) + 'h';
}
export function changes(series: Series | undefined, mark: number) {
  return series?.events.filter((event) => !event.baseline && event.at > mark) ?? [];
}

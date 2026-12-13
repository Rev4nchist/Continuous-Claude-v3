import { members, type Model } from './keel-model';
import { signals, WINDOW, type EventPoint, type Gap, type Series, type Session } from './keel-types';

// One prior anchor plus a full half hour at the normal five second cadence.
// Faster user-triggered snapshots cannot grow a track indefinitely.
export const MAX_POINTS = 384;
const GAP_MS = 15_000;
type Fact = Pick<
  Session,
  'id' | 'shortId' | 'name' | 'project' | 'lanes' | 'work' | 'chip' | 'signal' | 'quiet' | 'blocked'
> & {
  count: number;
  question: string;
  done: number | null;
  total: number | null;
};
type Channel = Series & { fact: Fact; left: boolean };
export type History = {
  first: number | null;
  latest: number | null;
  entries: Map<string, Channel>;
  broken: boolean;
  hidden: boolean;
  resumeAt: number | null;
  breakSummary?: { start: number; end: number; changes: string[] };
};
export const initialHistory = (): History => ({
  entries: new Map(),
  first: null,
  latest: null,
  broken: false,
  hidden: false,
  resumeAt: null,
});

// No elapsed counters, raw tools, evidence paths, full snapshots or request answers are stored.
function factOf(row: Session): Fact {
  const { id, shortId, name, project, work, chip, signal, quiet, blocked } = row;
  return {
    id,
    shortId,
    name,
    project,
    work,
    chip,
    signal,
    quiet,
    blocked,
    lanes: [...row.lanes].sort(),
    count: row.request?.count ?? 0,
    question: row.request?.text ?? '',
    done: row.plan?.done ?? null,
    total: row.plan?.total ?? null,
  };
}
function summary(f: Fact) {
  const word = signals[f.signal].label + (f.blocked && f.signal !== 'blocked' ? ' + Blocked' : '');
  return [word, f.quiet ? 'Quiet' : '', f.question || f.work.text].filter(Boolean).join(' · ');
}
function difference(old: Fact, next: Fact): string {
  const list: string[] = [];
  if (old.quiet !== next.quiet) list.push(next.quiet ? 'Left live view · Quiet request' : 'Returned to live view');
  if (old.chip !== next.chip)
    list.push(
      'Status · ' +
        (next.chip === 'waiting-on-dave'
          ? 'Waiting'
          : next.chip
            ? next.chip[0].toUpperCase() + next.chip.slice(1)
            : 'Unreported'),
    );
  if (old.count !== next.count || old.question !== next.question) {
    list.push(next.count ? next.count + ' open · ' + next.question : 'Request cleared');
  }
  if (old.work.kind !== next.work.kind || old.work.text !== next.work.text)
    list.push(next.work.kind + ' · ' + next.work.text);
  if (old.done !== next.done || old.total !== next.total) {
    list.push(next.total ? 'Steps done ' + next.done + ' / ' + next.total : 'No plan reported');
  }
  if (JSON.stringify(old.lanes) !== JSON.stringify(next.lanes))
    list.push('Lanes · ' + (next.lanes.join(', ') || 'None reported'));
  return list.join(' · ');
}

export function interrupt(history: History, why: 'hidden' | 'error') {
  const hidden = history.hidden || why === 'hidden';
  return history.broken && hidden === history.hidden ? history : { ...history, broken: true, hidden };
}
function trimmed(events: EventPoint[], start: number) {
  let anchor = 0;
  while (anchor + 1 < events.length && events[anchor + 1].at <= start) ++anchor;
  return events.slice(Math.max(anchor, events.length - MAX_POINTS));
}
function describeGap(old: Fact, next: Fact, diff: string) {
  const before = summary(old),
    after = summary(next);
  return before === after
    ? before + ' · ' + diff
    : before + ' → ' + after + (old.total !== next.total || old.done !== next.done ? ' · ' + diff : '');
}

/** Advance only on a complete, successful read. Time alone never creates an observation. */
export function observe(history: History, model: Model, at: number): History {
  if (!Number.isFinite(at) || (history.latest !== null && at <= history.latest)) return history;
  const latest = history.latest;
  const missing = latest !== null && (history.broken || at - latest >= GAP_MS);
  const start = at - WINDOW;
  const longBreak = latest !== null && latest < start;
  const rows = members(model);
  const entries = new Map<string, Channel>();
  const changes: string[] = [];
  for (const id of new Set([...history.entries.keys(), ...rows.keys()])) {
    const old = history.entries.get(id);
    const row = rows.get(id);
    if (!row && !old) continue;
    if (!row && old?.left) {
      if (old.until >= start) entries.set(id, old);
      continue;
    }
    const fact = row ? factOf(row) : old!.fact;
    const returning = old?.left && row;
    const gaps = (old?.gaps ?? []).filter((g) => g.end > start);
    if ((missing || returning) && old && !longBreak) gaps.push({ start: old.until, end: at });
    const first = latest === null;
    const appeared = !old || old.left;
    let text = '';
    if (!row) text = 'Left live view';
    else if (appeared) text = first ? summary(fact) : 'Appeared · ' + summary(fact);
    else {
      text = difference(old.fact, fact);
      if (text && missing) text = describeGap(old.fact, fact, text);
    }
    if (longBreak && text) changes.push(fact.name + ' · ' + text);
    if (longBreak && !row) continue;
    const events = longBreak ? [] : [...(old?.events ?? [])];
    if (text || longBreak) {
      events.push({
        at,
        signal: row ? fact.signal : 'left',
        text: longBreak ? summary(fact) : text,
        baseline: first || longBreak,
        gap: missing && !longBreak,
      });
    }
    entries.set(id, { events: trimmed(events, start), gaps: gaps.slice(-MAX_POINTS), until: at, fact, left: !row });
  }
  return {
    entries,
    first: longBreak ? at : (history.first ?? at),
    latest: at,
    broken: false,
    hidden: false,
    resumeAt: history.hidden ? latest : null,
    breakSummary: longBreak ? { start: latest, end: at, changes } : history.breakSummary,
  };
}

export function tracks(history: History, now: number) {
  const out = new Map<string, Series>();
  const start = now - WINDOW;
  for (const [id, ch] of history.entries) {
    if (ch.left && ch.until < start) continue;
    const gaps = ch.gaps.filter((g) => g.end > start);
    if (!ch.left && (history.broken || now - ch.until >= GAP_MS) && now > ch.until) {
      gaps.push({ start: ch.until, end: now });
    }
    out.set(id, { events: trimmed(ch.events, start), gaps, until: ch.until });
  }
  return out;
}

export function departures(history: History, now: number): Session[] {
  return [...history.entries.values()]
    .filter((ch) => ch.left && ch.until >= now - WINDOW)
    .map(({ fact }) => ({
      id: fact.id,
      name: fact.name,
      shortId: fact.shortId,
      project: fact.project,
      lanes: fact.lanes,
      signal: 'left',
      request: null,
      context: null,
      plan: null,
      quiet: false,
      blocked: false,
      past: true,
      work: fact.work,
      seen: null,
      stateAt: null,
    }));
}

export function compareFrom(history: History, requested: number | null, now: number) {
  const earliest = Math.max(history.first ?? now, now - WINDOW);
  const mark = requested ?? Math.max(now - WINDOW / 2, earliest);
  return {
    at: Math.max(now - WINDOW, Math.min(mark, now)),
    earliest,
    clamped: mark < now - WINDOW,
    beforeCoverage: mark < earliest,
  };
}

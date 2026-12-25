import { centralTime } from './home-sentence';
import { HOME_SECTIONS, type HomeFacts, type HomeGroup, type HomeItem, type HomeRead, type HomeSection, type HomeSectionKey, type HomeSources, type HomeView } from './home-types';

/**
 * The seven lines of Home, and the list of what was not read (card app-home-page). PURE: no file, no clock, no server.
 *
 * One line holds one fact, and the first match wins: not checked, a question, a ready pull request, a stall, else the plain count. What was not read never
 * reads as a 0. The items of a section stand in `items` in every case.
 */

const TITLES: Record<HomeSectionKey, string> = {
  lanes: 'Lanes', sessions: 'Sessions', pulls: 'Pull requests', seat: 'Seat', projects: 'Projects', spend: 'Spend', clock: 'Next on the clock',
};

/** The sources of the items, in the order of HomeSources, with the name that Dave reads. */
export const SOURCE_NAMES = {
  asks: 'Open questions', dialogs: 'Dialog flags', laneAsks: 'Lane marks', typed: 'The list of the seat', finish: 'Finish Line', pulls: 'Pull requests',
  taps: 'Your answers', reminders: 'Reminders', stalls: 'Stalls',
} as const;
export type SourceKey = keyof typeof SOURCE_NAMES;

/** From this part of the week on, the spend line is a warning. */
const SPEND_WARN_PCT = 80;

export const isoOf = (ms: number | null): string | null => (ms !== null && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null);
const counted = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const notSince = (lastOkMs: number | null, nowMs: number): string => (lastOkMs === null ? 'yet' : `since ${centralTime(lastOkMs, nowMs)}`);

/** The plain fact of a section when nothing in it needs Dave. `warn`: it still shows as a stall (the spend line). */
type Plain = { line: string; scope: string | null; more: string[]; warn?: boolean };
type FactOf<K extends keyof HomeFacts> = Extract<HomeFacts[K], { ok: true }>['value'];

function projectsPlain({ total, open, done, noEnd }: FactOf<'projects'>): Plain {
  const line = noEnd > 0 ? `${noEnd} ${noEnd === 1 ? 'has' : 'have'} no end set` : `${open} open`;
  return { line, scope: 'daily export', more: [counted(total, 'project'), `${done} done`, ...(noEnd > 0 ? [`${open} open`] : [])] };
}

function spendPlain({ weekPct, resetsAtMs }: FactOf<'spend'>, nowMs: number): Plain {
  const warn = weekPct >= SPEND_WARN_PCT;
  const resets = resetsAtMs === null ? [] : [`resets ${centralTime(resetsAtMs, nowMs)}`];
  // Rounded down, so that "80%" never stands on a line that is no warning yet.
  return { line: `${Math.floor(weekPct)}% of the week used`, scope: null, more: [...(warn ? [`over the ${SPEND_WARN_PCT}% line`] : []), ...resets], warn };
}

/** Lease ends and feed reads happen all the time: they are not news. */
function clockPlain(entries: FactOf<'clock'>, nowMs: number): Plain {
  const words = { 'park-end': 'a parked lane comes back', reminder: 'a reminder is due', job: 'a scheduled job', 'lease-end': '', 'feed-refresh': '' };
  const news = entries.filter(({ kind, atMs }) => atMs > nowMs && kind !== 'lease-end' && kind !== 'feed-refresh').sort((a, b) => a.atMs - b.atMs);
  if (news.length === 0) return { line: 'nothing planned', scope: null, more: [] };
  const at = (atMs: number): string => centralTime(atMs, nowMs);
  return { line: `${at(news[0].atMs)}, ${words[news[0].kind]}`, scope: null, more: news.slice(0, 3).map(({ atMs, label }) => `${at(atMs)} ${label}`) };
}

function plainOf(key: HomeSectionKey, facts: HomeFacts, feedRepo: string, nowMs: number): Plain | null {
  const { lanes, sessions, pulls, seat, projects, spend, clock } = facts;
  switch (key) {
    case 'lanes': return lanes.ok ? { line: `${lanes.value.inProgress} in progress`, scope: counted(lanes.value.boards, 'board'), more: [`${lanes.value.next} next`, `${lanes.value.blocked} blocked`, `${lanes.value.later} later`] } : null;
    case 'sessions': return sessions.ok ? { line: `${sessions.value.live} live`, scope: 'this computer', more: [`${sessions.value.working} working`, `${sessions.value.quiet} quiet`] } : null;
    case 'pulls': {
      if (!pulls.ok) return null;
      const { open, landedToday } = pulls.value;
      return { line: open === 0 ? 'none open' : `${open} open`, scope: feedRepo.split('/').at(-1) || null, more: landedToday === null ? [] : [`${landedToday} landed today`] };
    }
    case 'seat': {
      if (!seat.ok) return null;
      const { live, unread, compactsIn24h } = seat.value;
      return { line: `${live ? 'live' : 'not live'}, ${unread === null ? 'unread not checked' : `${unread} unread`}`, scope: null, more: [`${counted(compactsIn24h, 'compact')} in 24 h`] };
    }
    case 'projects': return projects.ok ? projectsPlain(projects.value) : null;
    case 'spend': return spend.ok ? spendPlain(spend.value, nowMs) : null;
    default: return clock.ok ? clockPlain(clock.value, nowMs) : null;
  }
}

/** The fact that an item gives to its section, or null when no item in it needs Dave or stands still. */
function itemLine(key: HomeSectionKey, items: readonly HomeItem[]): Pick<HomeSection, 'line' | 'state'> | null {
  const n = (kind: HomeItem['kind']): number => items.filter((item) => item.kind === kind).length;
  const [questions, merges, stalls] = [n('question'), n('merge'), n('stall')];
  const failed = items.filter(({ id }) => id.startsWith('stall:ci-failed:')).length;
  const stuck = key === 'seat'
    ? `${stalls === 1 ? '1 lane waits' : `${stalls} lanes wait`} on it`
    : [...(failed > 0 ? [`${failed} failed`] : []), ...(stalls > failed ? [`${stalls - failed} stuck`] : [])].join(', ');
  if (questions > 0) return { state: 'question', line: `${questions} ${questions === 1 ? 'waits' : 'wait'} for you` };
  if (merges > 0) return { state: 'merge', line: `${merges} ready to merge${stalls > 0 ? `, ${stuck}` : ''}` };
  return stalls > 0 ? { state: 'stall', line: stuck } : null;
}

export function homeSections(sources: HomeSources, groups: readonly HomeGroup[]): HomeSection[] {
  const { facts, feedRepo, nowMs } = sources;
  return HOME_SECTIONS.map((key) => {
    const mine = groups.flatMap((group) => group.items).filter((item) => item.section === key);
    const items = mine.map((item) => item.id);
    const plain = plainOf(key, facts, feedRepo, nowMs);
    const fact: HomeRead<unknown> = facts[key];
    if (plain === null || !fact.ok) {
      const lastOkMs = fact.ok ? null : fact.lastOkMs;
      return { key, line: `not checked ${notSince(lastOkMs, nowMs)}`, state: 'not_checked', scope: null, at: isoOf(lastOkMs), more: [], items };
    }
    const found = itemLine(key, mine);
    const { line, scope, more, warn } = plain;
    const base = { key, scope, at: isoOf(fact.atMs), items };
    return found ? { ...base, ...found, more: [line, ...more] } : { ...base, line, state: warn ? 'stall' : 'plain', more };
  });
}

/** One row for each source and each fact that was not read whole, in a fixed order. Fixed words only. */
export function homeProblems(sources: HomeSources): Pick<HomeView, 'sources' | 'problems'> {
  const reads: [string, HomeRead<unknown>][] = [
    ...(Object.keys(SOURCE_NAMES) as SourceKey[]).map((key): [string, HomeRead<unknown>] => [SOURCE_NAMES[key], sources[key]]),
    ...HOME_SECTIONS.map((key): [string, HomeRead<unknown>] => [TITLES[key], sources.facts[key]]),
  ];
  const problems = reads.flatMap(([name, read]) => {
    if (read.ok) return read.partial ? [{ name, text: 'read in part' }] : [];
    return [{ name, text: `not read ${notSince(read.lastOkMs, sources.nowMs)}` }];
  });
  return { sources: { total: reads.length, ok: reads.length - problems.length }, problems };
}

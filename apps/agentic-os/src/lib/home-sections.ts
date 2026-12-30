import { landCounts } from './home-answers';
import { centralTime } from './home-sentence';
import { DATA_NOW_MS, HOME_SECTIONS, type HomeFacts, type HomeGroup, type HomeItem, type HomeRead, type HomeSection, type HomeSectionKey, type HomeSources, type HomeView } from './home-types';

/**
 * The seven lines of Home, and the list of what was not read (card app-home-page). PURE: no file, no clock, no server.
 *
 * One line holds one fact, and the first match wins: not checked, a question, a ready pull request, a stall, pull requests that wait on checks or a Land
 * question, else the plain count. What was not read never reads as a 0. The items of a section stand in `items` in every case.
 *
 * A PARTIAL READ says so in its line: a number is "at least" that number, and a zero is no fact, so it is left out. With nothing found the line says that
 * not everything was read.
 */

const TITLES: Record<HomeSectionKey, string> = {
  lanes: 'Lanes', sessions: 'Sessions', pulls: 'Pull requests', seat: 'Seat', projects: 'Projects', spend: 'Spend', clock: 'Next on the clock',
};

/** The sources of the items, in the order of HomeSources, with the name that Dave reads. */
export const SOURCE_NAMES = {
  asks: 'Open questions', dialogs: 'Dialog flags', laneAsks: 'Lane marks', typed: 'The list of the seat', finish: 'Finish Line', pulls: 'Pull requests',
  landAsks: 'Land questions', taps: 'Your answers', reminders: 'Reminders', stalls: 'Stalls',
} as const;
export type SourceKey = keyof typeof SOURCE_NAMES;

/** From this part of the week on, the spend line is a warning. */
const SPEND_WARN_PCT = 80;

export const isoOf = (ms: number | null): string | null => (ms !== null && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null);
const DAY_WORDS = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' });
/** "24 December" for the day "2026-12-24". */
export const dayWords = (day: string): string => (Number.isNaN(Date.parse(day)) ? 'an earlier day' : DAY_WORDS.format(Date.parse(day)));
const counted = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;
const notSince = (lastOkMs: number | null, nowMs: number): string => (lastOkMs === null ? 'yet' : `since ${centralTime(lastOkMs, nowMs)}`);

/** The plain fact of a section when nothing in it needs Dave. `warn`: it still shows as a stall (the spend line). */
type Plain = { line: string; scope: string | null; more: string[]; warn?: boolean };
type GoodFact<K extends keyof HomeFacts> = Extract<HomeFacts[K], { ok: true }>;
type FactOf<K extends keyof HomeFacts> = GoodFact<K>['value'];

const NOT_WHOLE = 'not everything was read';
/** The words of a number, or null when a partial read found none: that zero is no fact. */
const sayer = (partial: boolean) => (n: number, words: string): string | null => (partial ? (n > 0 ? `at least ${n} ${words}` : null) : `${n} ${words}`);
/** The plain fact from the words of its numbers, the line first. */
const plainFrom = (scope: string | null, line: string | null, ...more: (string | null)[]): Plain => ({ line: line ?? NOT_WHOLE, scope, more: more.filter((words) => words !== null) });

function projectsPlain({ value: { total, open, done, noEnd }, partial }: GoodFact<'projects'>): Plain {
  const say = sayer(partial);
  const line = noEnd > 0 ? say(noEnd, `${noEnd === 1 ? 'has' : 'have'} no end set`) : say(open, 'open');
  return plainFrom('daily export', line, say(total, total === 1 ? 'project' : 'projects'), say(done, 'done'), noEnd > 0 ? say(open, 'open') : null);
}

function pullsPlain({ value: { open, landedToday }, partial }: GoodFact<'pulls'>, feedRepo: string): Plain {
  const say = sayer(partial);
  return plainFrom(feedRepo.split('/').at(-1) || null, open === 0 && !partial ? 'none open' : say(open, 'open'), landedToday === null ? null : say(landedToday, 'landed today'));
}

function spendPlain({ weekPct, resetsAtMs }: FactOf<'spend'>, nowMs: number): Plain {
  const warn = weekPct >= SPEND_WARN_PCT;
  const resets = resetsAtMs === null ? [] : [`resets ${centralTime(resetsAtMs, nowMs)}`];
  // Rounded down, so that "80%" never stands on a line that is no warning yet.
  return { line: `${Math.floor(weekPct)}% of the week used`, scope: null, more: [...(warn ? [`over the ${SPEND_WARN_PCT}% line`] : []), ...resets], warn };
}

/** Lease ends and feed reads happen all the time: they are not news. After a partial read an earlier entry can be missing, so the line says that too. */
function clockPlain({ value: entries, partial }: GoodFact<'clock'>, nowMs: number): Plain {
  const words = { 'park-end': 'a parked lane comes back', reminder: 'a reminder is due', job: 'a scheduled job', 'lease-end': '', 'feed-refresh': '' };
  const news = entries.filter(({ kind, atMs }) => atMs > nowMs && kind !== 'lease-end' && kind !== 'feed-refresh').sort((a, b) => a.atMs - b.atMs);
  if (news.length === 0) return { line: partial ? NOT_WHOLE : 'nothing planned', scope: null, more: [] };
  const at = (atMs: number): string => centralTime(atMs, nowMs);
  return { line: `${at(news[0].atMs)}, ${words[news[0].kind]}${partial ? `, ${NOT_WHOLE}` : ''}`, scope: null, more: news.slice(0, 3).map(({ atMs, label }) => `${at(atMs)} ${label}`) };
}

function plainOf(key: HomeSectionKey, facts: HomeFacts, feedRepo: string, nowMs: number): Plain | null {
  const { lanes, sessions, pulls, seat, projects, spend, clock } = facts;
  switch (key) {
    case 'lanes': {
      if (!lanes.ok) return null;
      const { boards, inProgress, next, blocked, later } = lanes.value;
      const say = sayer(lanes.partial);
      return plainFrom(counted(boards, 'board'), say(inProgress, 'in progress'), say(next, 'next'), say(blocked, 'blocked'), say(later, 'later'));
    }
    case 'sessions': {
      if (!sessions.ok) return null;
      const { live, working, quiet } = sessions.value;
      const say = sayer(sessions.partial);
      return plainFrom('this computer', say(live, 'live'), say(working, 'working'), say(quiet, 'more went quiet today'));
    }
    case 'pulls': return pulls.ok ? pullsPlain(pulls, feedRepo) : null;
    case 'seat': {
      if (!seat.ok) return null;
      const { live, unread, compactsIn24h } = seat.value;
      return { line: `${live ? 'live' : 'not live'}, ${unread === null ? 'unread not checked' : `${unread} unread`}`, scope: null, more: [`${counted(compactsIn24h, 'compact')} in 24 h`] };
    }
    case 'projects': return projects.ok ? projectsPlain(projects) : null;
    case 'spend': return spend.ok ? spendPlain(spend.value, nowMs) : null;
    default: return clock.ok ? clockPlain(clock, nowMs) : null;
  }
}

type ItemLine = Pick<HomeSection, 'line' | 'state'>;
/** The sources of the questions of a section. A merge comes from the pull requests and the Land questions, a stall from the stalls. */
const QUESTIONS_FROM: Partial<Record<HomeSectionKey, SourceKey[]>> = { lanes: ['laneAsks'], sessions: ['asks', 'dialogs'], seat: ['typed'] };
/** The words before a number that was counted from these sources: "at least " when one of them, or the fact of the section, was not read whole. */
type Limit = (from: SourceKey[]) => 'at least ' | '';
const limitOf = (partial: boolean, sources: HomeSources): Limit => (from) =>
  (partial || from.some((name) => { const read: HomeRead<unknown> = sources[name]; return !read.ok || read.partial; }) ? 'at least ' : '');

/** The fact that an item gives to its section, or null when no item in it needs Dave or stands still. */
function itemLine(key: HomeSectionKey, items: readonly HomeItem[], limit: Limit): ItemLine | null {
  const n = (kind: HomeItem['kind']): number => items.filter((item) => item.kind === kind).length;
  const [questions, merges, stalls] = [n('question'), n('merge'), n('stall')];
  const failed = items.filter(({ id }) => id.startsWith('stall:ci-failed:')).length;
  const stuck = limit(['stalls']) + (key === 'seat'
    ? `${stalls === 1 ? '1 lane waits' : `${stalls} lanes wait`} on it`
    : [...(failed > 0 ? [`${failed} failed`] : []), ...(stalls > failed ? [`${stalls - failed} stuck`] : [])].join(', '));
  if (questions > 0) return { state: 'question', line: `${limit(QUESTIONS_FROM[key] ?? [])}${counted(questions, 'question')} for you` };
  if (merges > 0) return { state: 'merge', line: `${limit(['pulls', 'landAsks'])}${merges} ready to merge${stalls > 0 ? `, ${stuck}` : ''}` };
  return stalls > 0 ? { state: 'stall', line: stuck } : null;
}

/** The words about the pull requests that are no merge item: their question waits on checks, was answered, or was never asked. Null: there is none. */
function landWords(sources: HomeSources, limit: Limit): string | null {
  const { asked, answered, unasked, passed } = landCounts(sources);
  // Each number has its own limit. A Land question that was not read makes only the first one too low.
  const part = (count: number, from: SourceKey[], words: string): string[] => (count > 0 ? [`${limit(from)}${count} ${words}`] : []);
  const passedChecks = (count: number): string => `passed ${count === 1 ? 'its' : 'their'} checks`;
  const parts = [
    ...part(asked, ['pulls', 'landAsks'], 'asked, checks not done'),
    ...part(answered, ['pulls'], 'answered, not landed'),
    ...part(unasked, ['pulls'], `${passedChecks(unasked)}, no Land question yet`),
    ...part(passed, ['pulls'], passedChecks(passed)),
  ];
  return parts.length === 0 ? null : parts.join(', ');
}

/** " at 16:41" when the feed of the pull requests is not of now. A merge item that comes from a question is of now, so a number with it gets no time. */
function feedTime(items: readonly HomeItem[], atMs: number, nowMs: number): string {
  const ofNow = items.some(({ kind, source }) => kind === 'merge' && source !== SOURCE_NAMES.pulls);
  return ofNow || nowMs - atMs <= DATA_NOW_MS ? '' : ` at ${centralTime(atMs, nowMs)}`;
}

/** "1 ready to merge at 16:41, 1 failed": behind the first fact, because on the phone a long line breaks at its comma. A line with no fact gets no time. */
function withTime(line: string, time: string): string {
  if (line === NOT_WHOLE) return line;
  const [first, ...rest] = line.split(', ');
  return [`${first}${time}`, ...rest].join(', ');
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
    const limit = limitOf(fact.partial, sources);
    const found = itemLine(key, mine, limit);
    const lands = key === 'pulls' ? landWords(sources, limit) : null;
    const time = key === 'pulls' ? feedTime(mine, fact.atMs, nowMs) : '';
    const { line, scope, more, warn } = plain;
    const base = { key, scope, at: isoOf(fact.atMs), items };
    if (found) return { ...base, state: found.state, line: withTime(found.line, time), more: [...(lands === null ? [] : [lands]), line, ...more] };
    // The time stands at the end: "1 passed its checks at 16:41" would name another moment.
    if (lands !== null) return { ...base, state: 'plain', line: `${lands}${time}`, more: [line, ...more] };
    return { ...base, line: withTime(line, time), state: warn ? 'stall' : 'plain', more };
  });
}

/** One row for each source and each fact that was not read whole, in a fixed order. Fixed words only. A list of the seat from an earlier day names its day. */
export function homeProblems(sources: HomeSources): Pick<HomeView, 'sources' | 'problems'> {
  const reads: [string, HomeRead<unknown>][] = [
    ...(Object.keys(SOURCE_NAMES) as SourceKey[]).map((key): [string, HomeRead<unknown>] => [SOURCE_NAMES[key], sources[key]]),
    ...HOME_SECTIONS.map((key): [string, HomeRead<unknown>] => [TITLES[key], sources.facts[key]]),
  ];
  const problems = reads.flatMap(([name, read]) => {
    if (read.ok) return read.partial ? [{ name, text: 'read in part' }] : [];
    const older = name === SOURCE_NAMES.typed ? sources.olderTyped : null;
    return [{ name, text: older ? `of ${dayWords(older.day)}` : `not read ${notSince(read.lastOkMs, sources.nowMs)}` }];
  });
  return { sources: { total: reads.length, ok: reads.length - problems.length }, problems };
}

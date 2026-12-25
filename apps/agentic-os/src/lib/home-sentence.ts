import type { HomeGroup, HomeItem } from './home-types';

/**
 * The one sentence of Home (card app-home-page; Dave picked look 4 on 24 December). PURE: no file, no clock, no server.
 *
 * It names what is due, at most three parts, in the order that Dave approved: questions, pull requests, to-dos, stalls. What was not read comes first and
 * never falls away. The parts that do not fit stand in the lines below the sentence.
 */

type DueKey = 'question' | 'merge' | 'todo' | 'stall';
type Counts = Record<DueKey, number>;

const DUE: readonly DueKey[] = ['question', 'merge', 'todo', 'stall'];
const NAMES: Record<DueKey, string> = { question: 'questions', merge: 'pull requests', todo: 'to-dos', stall: 'stalls' };
const WORDS = ['no', 'one', 'two', 'three'];
/** More parts than this do not fit in one glance. */
const PARTS_MAX = 3;

const ZONE = { timeZone: 'America/Chicago' } as const;
const CLOCK = new Intl.DateTimeFormat('en-GB', { ...ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const DAY = new Intl.DateTimeFormat('en-CA', { ...ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const WEEKDAY = new Intl.DateTimeFormat('en-US', { ...ZONE, weekday: 'short' });
const DATE = new Intl.DateTimeFormat('en-US', { ...ZONE, day: 'numeric', month: 'short' });
/** Farther away than this, a weekday can name two days. */
const WEEKDAY_MAX_MS = 6 * 24 * 60 * 60_000;

/** "16:31" in Central time, "Wed 16:31" on another Central day than now, and "3 Dec 16:31" when it is more than 6 days away. */
export function centralTime(ms: number, nowMs: number): string {
  const at = CLOCK.format(ms);
  if (DAY.format(ms) === DAY.format(nowMs)) return at;
  if (Math.abs(ms - nowMs) <= WEEKDAY_MAX_MS) return `${WEEKDAY.format(ms)} ${at}`;
  const [month, day] = DATE.format(ms).split(' ');
  return `${day} ${month} ${at}`;
}

/** Can Dave act on it now? Later to-dos, guessed stalls and old marks are not due. */
const isDue = (item: HomeItem): boolean =>
  item.kind === 'question' || item.kind === 'merge' || (item.kind === 'todo' && item.when === 'now') || (item.kind === 'stall' && item.certainty === 'sure');

const sentenceOf = (text: string): string => `${text[0].toUpperCase()}${text.slice(1)}.`;
const joined = (parts: string[], comma = ''): string => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')}${comma} and ${parts.at(-1)}`);

/** One part for each time of a last good read: "questions and stalls have not been checked since 16:31". */
function notReadParts(failed: { key: DueKey; lastOk: string | null }[], nowMs: number): string[] {
  const byTime = new Map<string, string[]>();
  for (const { key, lastOk } of failed) {
    const when = lastOk === null ? ' yet' : ` since\u00a0${centralTime(Date.parse(lastOk), nowMs)}`;
    byTime.set(when, [...(byTime.get(when) ?? []), NAMES[key]]);
  }
  return [...byTime].map(([when, names]) => `${joined(names)} have not been checked${when}`);
}

/** The words of one part. The first word is a digit when the sentence is long or a number is over three. */
function partOf(key: DueKey, count: number, digits: boolean, atLeast: boolean): string {
  const say = (one: string, more: string): string => `${digits ? count : WORDS[count]}\u00a0${count === 1 ? one : more}`;
  switch (key) {
    case 'question': return `${atLeast ? 'at\u00a0least ' : ''}${say('question', 'questions')} for\u00a0you`;
    case 'merge': return say('pull request is\u00a0ready', 'pull requests are\u00a0ready');
    case 'todo': return say('thing to\u00a0do\u00a0now', 'things to\u00a0do\u00a0now');
    default: return say('stall', 'stalls');
  }
}

/** After "but" each part needs its verb: "one pull request is ready" has one, the others get "there is" or "there are". */
function withVerbs(found: DueKey[], counts: Counts, words: (key: DueKey) => string): string {
  const out: string[] = [];
  let run: DueKey[] = [];
  const flush = (): void => {
    if (run.length > 0) out.push(`there ${counts[run[0]] === 1 ? 'is' : 'are'} ${joined(run.map(words))}`);
    run = [];
  };
  for (const key of found) {
    if (key !== 'merge') run.push(key);
    else { flush(); out.push(words(key)); }
  }
  flush();
  return joined(out, ',');
}

/** The one sentence of Home. PURE. `allRead` is false when any source of Home was not read whole, also one that gives no group (HomeView.problems). */
export function homeSentence(groups: readonly HomeGroup[], allRead: boolean, nowMs: number): string {
  const group = (key: HomeGroup['key']): HomeGroup | undefined => groups.find((one) => one.key === key);
  const failed = DUE.filter((key) => group(key)?.state === 'failed');
  const counts = Object.fromEntries(DUE.map((key) => [key, failed.includes(key) ? 0 : (group(key)?.items.filter(isDue).length ?? 0)])) as Counts;
  const notRead = notReadParts(failed.map((key) => ({ key, lastOk: group(key)?.last_ok ?? null })), nowMs);
  const due = DUE.filter((key) => counts[key] > 0);
  // With nothing before it, a sentence without a question starts with "no question for you": that is one part too. One due part always shows.
  const before = notRead.length || (due.includes('question') ? 0 : 1);
  const found = due.slice(0, Math.max(1, PARTS_MAX - before));
  const atLeast = group('question')?.state === 'part' && counts.question > 0;
  const digits = atLeast || before + found.length > 2 || found.some((key) => counts[key] >= WORDS.length);
  const words = (key: DueKey): string => partOf(key, counts[key], digits, atLeast);
  const rest = withVerbs(found, counts, words);
  if (notRead.length > 0) return sentenceOf(`${joined(notRead)}${rest ? `, but ${rest}` : ''}`);
  if (counts.question > 0) return sentenceOf(joined(found.map(words), ','));
  if (!allRead || groups.some((one) => one.state !== 'ok')) return sentenceOf(`no question found, but not everything was read${rest ? `, and ${rest}` : ''}`);
  if (rest) return sentenceOf(`no question for you, but ${rest}`);
  return (group('todo')?.items.length ?? 0) > 0 ? 'Nothing waits for you now.' : 'Nothing waits for you.';
}

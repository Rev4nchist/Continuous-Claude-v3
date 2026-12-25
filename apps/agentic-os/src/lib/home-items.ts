import { cleanText } from '../server/queries/lane-coord';
import { stripControl } from '../server/sources/safe-message';

import { homeProblems, homeSections, isoOf, SOURCE_NAMES, type SourceKey } from './home-sections';
import { homeSentence } from './home-sentence';
import { HOME_GROUPS, type HomeAsk, type HomeGroup, type HomeGroupKey, type HomeItem, type HomeLaneAsk, type HomePull, type HomeRead, type HomeSectionKey, type HomeSources, type HomeTyped, type HomeView } from './home-types';
import { textHash } from './waiting-list';

/**
 * The item list of Home (card app-home-page, step 2). PURE: no file, no clock, no server, no '@/' import.
 *
 * One thing that waits is one item, and nothing leaves on a guess: when two rows are not surely the same, both stay.
 *
 * THE ORDER OF THE MASK. A text that somebody wrote is masked first, then cleaned of secrets, paths and session ids, then cut. An id made from a text is
 * the hash of the MASKED text, because a hash of the raw one would show that a number in it is listed. The joins run on the raw numbers, in here only. At
 * the end every string passes the mask again, ids too: a cut can make a listed number that the whole text did not hold. An item whose id changes there opens
 * nothing.
 */

const DAY_MS = 24 * 60 * 60_000;
/** A question of a session with no sign of life for this long, and a lane mark of this age, are old marks: Dave or the seat settles them. */
const ASK_OLD_MS = DAY_MS;
const LANE_OLD_MS = 7 * DAY_MS;
const SENTENCE_MAX = 160;
const TEXT_MAX = 20_000;
/** The board of the one repo that the feed holds (pr-feed-parse.ts takes no other). Another repo has no board that we know. */
const FEED_BOARDS: Record<string, string> = { 'rev4nchist/continuous-claude-v3': 'continuous-claude' };

type Mask = (text: string) => string;
type Row = HomeItem & { sinceMs: number | null };
type Fields = { id: string; kind: HomeGroupKey; section: HomeSectionKey; source: SourceKey; text: string } & Partial<Omit<Row, 'source' | 'sentence' | 'detail' | 'opens'>> & { ref?: string | null; notes?: string[]; hidden?: boolean };

const valueOf = <T>(read: HomeRead<T[]>): T[] => (read.ok ? read.value : []);

/** The first 160 characters at most, cut after a whole word. */
function cutWords(text: string): string {
  if (text.length <= SENTENCE_MAX) return text;
  const space = text.lastIndexOf(' ', SENTENCE_MAX - 1);
  const head = text.slice(0, space > 0 ? space : SENTENCE_MAX - 1).replace(/[\uD800-\uDBFF]$/, '');
  return `${head.trimEnd()}…`;
}

/** What every row needs: the text rules for one mask, and one way to make an item. */
function rowMaker(sources: HomeSources, mask: Mask) {
  const masked = (text: string): string => mask(stripControl(text));
  const write = (text: string): string => cleanText(masked(text), TEXT_MAX) ?? 'no text';
  const orNull = (text: string | null): string | null => (text === null ? null : cleanText(masked(text), TEXT_MAX));
  return {
    write,
    orNull,
    hashOf: (text: string): string => textHash(masked(text)),
    /** The number of a pull request as text. The mask sees a short number only behind a "#", so it is asked for that form. */
    numberOf: (pr: number): string => (masked(`#${pr}`) === `#${pr}` ? String(pr) : masked(`#${pr}`).replace(/^#/, '')),
    /** `hidden`: the mask took a listed number out of the id, so the item opens nothing. */
    row({ id, kind, section, source, text, ref = null, notes = [], hidden = false, ...rest }: Fields): Row {
      const read = sources[source];
      const sentence = cutWords(text);
      const detail = [...(sentence === text ? [] : [text]), ...notes].join('\n');
      return {
        id, kind, section, project: null, sentence, typed: false, since: isoOf(rest.sinceMs ?? null), since_at_least: false, certainty: 'sure', detail: detail || null,
        recommend: null, answer_in: null, when: null, condition: null, source: SOURCE_NAMES[source], source_at: read.ok ? isoOf(read.atMs) : null,
        opens: hidden ? null : { section, ref }, sinceMs: null, ...rest,
      };
    },
  };
}
type Maker = ReturnType<typeof rowMaker>;

// ---------------------------------------------------------------- sessions and lanes

const older = (a: { sinceMs: number | null }, b: { sinceMs: number | null }): boolean => (a.sinceMs ?? Infinity) < (b.sinceMs ?? Infinity);
/** "name #1234abcd": the place where Dave answers. */
const placeOf = ({ session, sid8 }: { session: string; sid8: string }): string => (session.includes(sid8) ? session : `${session} #${sid8}`);

/**
 * The asks of the sessions, their dialog flags and the lane marks. An ask that waits now wins over the flag of its session, and takes the mark of a lane
 * that its session holds: that is one thing for Dave, not two. An old ask or an old mark joins nothing.
 */
function sessionRows({ asks, dialogs, laneAsks, nowMs }: HomeSources, make: Maker): Row[] {
  const isOld = (ask: HomeAsk): boolean => nowMs - ask.lastSignMs > ASK_OLD_MS;
  const first = new Map<string, HomeAsk>();
  for (const ask of valueOf(asks)) {
    const known = first.get(ask.sid8);
    if (!isOld(ask) && (known === undefined || older(ask, known))) first.set(ask.sid8, ask);
  }
  const notes = new Map<HomeAsk, string[]>();
  const marks = valueOf(laneAsks).filter((mark) => {
    const ask = mark.holderSid8 === null || isOldMark(mark, nowMs) ? undefined : first.get(mark.holderSid8);
    if (ask) notes.set(ask, [...(notes.get(ask) ?? []), make.write(`Lane ${mark.board}/${mark.lane}, ${mark.title}: ${mark.ask}`)]);
    return ask === undefined;
  });
  return [
    ...valueOf(asks).map((ask) => askRow(ask, isOld(ask), notes.get(ask) ?? [], make)),
    ...valueOf(dialogs).filter(({ sid8 }) => !first.has(sid8)).map((flag) => make.row({
      id: `dialog:${flag.sid8}`, kind: 'question', section: 'sessions', source: 'dialogs', text: make.write(`A dialog is open in ${flag.session}`), ref: flag.sid8,
      project: make.orNull(flag.project), sinceMs: flag.sinceMs, certainty: flag.certainty, answer_in: make.write(placeOf(flag)),
    })),
    ...marks.map((mark) => markRow(mark, isOldMark(mark, nowMs), make)),
  ];
}

const askRow = (ask: HomeAsk, old: boolean, notes: string[], make: Maker): Row => make.row({
  id: `ask:${ask.sid8}:${make.hashOf(ask.text)}`, kind: old ? 'old' : 'question', section: 'sessions', source: 'asks', text: make.write(ask.text), notes, ref: ask.sid8, typed: true,
  project: make.orNull(ask.project), sinceMs: ask.sinceMs, recommend: make.orNull(ask.recommend), answer_in: make.write(placeOf(ask)),
});

const isOldMark = (mark: HomeLaneAsk, nowMs: number): boolean => mark.sinceMs !== null && nowMs - mark.sinceMs > LANE_OLD_MS;
/** Guessed: the rule reads the words of a note. */
const markRow = (mark: HomeLaneAsk, old: boolean, make: Maker): Row => make.row({
  id: `lane:${mark.board}/${mark.lane}`, kind: old ? 'old' : 'question', section: 'lanes', source: 'laneAsks', text: make.write(`${mark.title}: ${mark.ask}`),
  ref: `${mark.board}/${mark.lane}`, typed: true, project: mark.board, sinceMs: mark.sinceMs, since_at_least: mark.atLeast, certainty: 'guessed',
});

// ---------------------------------------------------------------- pull requests and the list of the seat

/** The only two typed ids that an answer of Dave can close. The word is the step of the answer. */
const TAP_ID = /^(land|review):([1-9]\d{0,6})$/;

function answersOf({ taps, feedRepo }: HomeSources, step: string, pr: number): { head: string }[] {
  return valueOf(taps).filter((tap) => tap.step === step && tap.pr === pr && tap.repo.toLowerCase() === feedRepo.toLowerCase());
}

/**
 * Has Dave answered this typed row? At the present head of the pull request, or, when a whole feed does not hold it any more, at any head: else the row
 * would come back after the land. Every label is an answer. Without the feed or the log nobody knows, and the row stays.
 */
function isAnswered(row: HomeTyped, sources: HomeSources): boolean {
  const key = TAP_ID.exec(row.id);
  if (key === null || !sources.taps.ok || !sources.pulls.ok) return false;
  const answers = answersOf(sources, key[1], Number(key[2]));
  const pull = sources.pulls.value.find(({ pr }) => pr === Number(key[2]));
  if (pull) return pull.head !== null && answers.some(({ head }) => head === pull.head);
  return !sources.pulls.partial && answers.length > 0;
}

/** A ready pull request that waits for his Land answer at this head. */
const isMerge = (pull: HomePull, sources: HomeSources): boolean =>
  pull.ready === true && !pull.draft && !(pull.head !== null && answersOf(sources, 'land', pull.pr).some(({ head }) => head === pull.head));

/** The pull requests that he can merge, and the typed rows. A typed row about the merge of such a pull request goes into its item. */
function pullAndTypedRows(sources: HomeSources, make: Maker): Row[] {
  const open = valueOf(sources.typed).filter((row) => !isAnswered(row, sources));
  const merges = valueOf(sources.pulls).filter((pull) => isMerge(pull, sources));
  const mergeIds = new Set(merges.map(({ pr }) => `land:${pr}`));
  return [
    ...merges.map((pull) => mergeRow(pull, open.filter(({ id }) => id === `land:${pull.pr}`), sources, make)),
    ...open.filter(({ id }) => !mergeIds.has(id)).map((row) => typedRow(row, sources.nowMs, make)),
  ];
}

function mergeRow(pull: HomePull, typed: HomeTyped[], { feedRepo }: HomeSources, make: Maker): Row {
  const number = make.numberOf(pull.pr);
  const name = make.orNull(pull.lane?.title ?? null) ?? make.orNull(pull.branch) ?? `Pull request ${number}`;
  return make.row({
    id: `land:${number}`, kind: 'merge', section: 'pulls', source: 'pulls', text: `${name}: ready to merge`, notes: typed.map(({ text }) => make.write(text)),
    ref: number, hidden: number !== String(pull.pr), project: FEED_BOARDS[feedRepo.toLowerCase()] ?? null,
    recommend: make.orNull(typed.find(({ recommend }) => recommend !== null)?.recommend ?? null), condition: make.orNull(typed.find(({ condition }) => condition !== null)?.condition ?? null),
  });
}

/** The id that the seat typed, else the hash of the masked text. A typed number of a pull request is masked as such. */
function typedId({ id, text }: HomeTyped, make: Maker): { id: string; hidden: boolean } {
  if (id.startsWith('typed:')) return { id: `typed:${make.hashOf(text)}`, hidden: false };
  const key = TAP_ID.exec(id);
  const shown = key ? `${key[1]}:${make.numberOf(Number(key[2]))}` : id;
  return { id: shown, hidden: shown !== id };
}

/** A row with no kind is a to do for later: it is never dropped. A row whose end is past goes to the old marks. */
function typedRow(row: HomeTyped, nowMs: number, make: Maker): Row {
  const ended = row.untilMs !== null && row.untilMs < nowMs;
  return make.row({
    ...typedId(row, make), kind: ended ? 'old' : (row.kind ?? 'todo'), section: 'seat', source: 'typed', text: make.write(row.text), typed: true, recommend: make.orNull(row.recommend),
    when: row.when ?? (row.kind === 'question' ? null : 'later'), condition: make.orNull(row.condition),
  });
}

// ---------------------------------------------------------------- reminders, stalls, Finish Line

function otherRows({ reminders, stalls, finish, feedRepo }: HomeSources, make: Maker): Row[] {
  return [
    ...valueOf(reminders).map(({ board, lane, title, dueMs }) => make.row({
      id: `remind:${board}/${lane}`, kind: 'todo', section: 'lanes', source: 'reminders', text: make.write(`Reminder: ${title}`), ref: `${board}/${lane}`, project: board, sinceMs: dueMs, when: 'now',
    })),
    // A green pull request is a merge item already: it never stands twice.
    ...valueOf(stalls).filter(({ kind }) => kind !== 'pr-green').map((stall) => {
      const failed = stall.kind === 'ci-failed';
      return make.row({
        id: `stall:${stall.kind}:${stall.subject}`, kind: 'stall', section: failed ? 'pulls' : stall.kind === 'waits-on-seat' ? 'seat' : 'lanes', source: 'stalls',
        text: make.write(`${stall.subject}: ${stall.sentence}`), ref: failed ? (/(\d+)$/.exec(stall.subject)?.[1] ?? null) : null, sinceMs: stall.sinceMs, certainty: stall.certainty,
        project: failed ? (FEED_BOARDS[feedRepo.toLowerCase()] ?? null) : null,
      });
    }),
    ...valueOf(finish).map(({ id, question, recommend }) => make.row({
      id: `finish:${id}`, kind: 'old', section: 'projects', source: 'finish', text: make.write(question), typed: true, recommend: make.orNull(recommend),
    })),
  ];
}

// ---------------------------------------------------------------- the groups

const WHEN_ORDER = { now: 0, later: 2 } as const;
/** `now` before `later`, sure before guessed, the oldest first, unknown age last, then the id: so the list does not jump between two reads. */
function inOrder(a: Row, b: Row): number {
  const when = (row: Row): number => (row.when === null ? 1 : WHEN_ORDER[row.when]);
  const since = (row: Row): number => row.sinceMs ?? Number.MAX_VALUE;
  return when(a) - when(b) || Number(a.certainty === 'guessed') - Number(b.certainty === 'guessed') || since(a) - since(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A copy with every string masked. */
export function maskStrings<T>(value: T, mask: Mask): T {
  if (typeof value === 'string') return mask(value) as T;
  if (Array.isArray(value)) return value.map((one) => maskStrings(one, mask)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, maskStrings(one, mask)])) as T;
}

/** The last mask of an item. When it changes the id or the address, the item opens nothing. */
function maskRow(row: Row, mask: Mask): Row {
  const out = maskStrings(row, mask);
  return out.id === row.id && out.opens?.ref === row.opens?.ref ? out : { ...out, opens: null };
}

/** The rows of all groups, in order, each with its own id: two ids that became equal both stay, and the second gets ":2". */
function finished(rows: Row[], mask: Mask): Map<HomeGroupKey, HomeItem[]> {
  const shown = rows.map((row) => maskRow(row, mask)).sort(inOrder);
  const taken = new Set<string>();
  return new Map(HOME_GROUPS.map((key) => [key, shown.filter(({ kind }) => kind === key).map(({ sinceMs: _sinceMs, ...item }) => {
    let id = item.id;
    for (let n = 2; taken.has(id); n += 1) id = `${item.id}:${n}`;
    taken.add(id);
    return { ...item, id };
  })]));
}

/** Which sources give items to a group, and which can only close them. */
const FEEDS: Record<HomeGroupKey, { gives: SourceKey[]; closes: SourceKey[] }> = {
  question: { gives: ['asks', 'dialogs', 'laneAsks', 'typed'], closes: ['taps'] },
  merge: { gives: ['pulls'], closes: ['taps'] },
  todo: { gives: ['typed', 'reminders'], closes: ['taps'] },
  stall: { gives: ['stalls'], closes: [] },
  old: { gives: ['asks', 'laneAsks', 'typed', 'finish'], closes: [] },
};

/** The state of a group says what an empty list means: only `ok` means that nothing is there. */
function groupOf(key: HomeGroupKey, items: HomeItem[], sources: HomeSources): HomeGroup {
  const { gives, closes } = FEEDS[key];
  const failed = gives.map((name): HomeRead<unknown> => sources[name]).flatMap((read) => (read.ok ? [] : [read.lastOkMs]));
  const whole = [...gives, ...closes].every((name) => { const read: HomeRead<unknown> = sources[name]; return read.ok && !read.partial; });
  const state = failed.length === gives.length ? 'failed' : whole ? 'ok' : 'part';
  const lastOkMs = failed.length === 0 ? sources.nowMs : failed.includes(null) ? null : Math.min(...failed.map(Number));
  return { key, state, last_ok: isoOf(lastOkMs), count: state === 'failed' ? null : items.length, items };
}

/** All sources in, the answer of Home out. `mask` takes the listed ids out of a text. */
export function buildHome(sources: HomeSources, mask: Mask): HomeView {
  const make = rowMaker(sources, mask);
  const items = finished([...sessionRows(sources, make), ...pullAndTypedRows(sources, make), ...otherRows(sources, make)], mask);
  const groups = HOME_GROUPS.map((key) => groupOf(key, items.get(key) ?? [], sources));
  const { sources: read, problems } = homeProblems(sources);
  // The ids are masked already. A second pass over an id with ":2" at its end could give another text than the id of its item.
  const sections = homeSections(sources, groups).map(({ items: ids, ...section }) => ({ ...maskStrings(section, mask), items: ids }));
  return {
    read_at: isoOf(sources.nowMs) ?? '', groups, sections,
    sentence: homeSentence(groups, problems.length === 0, sources.nowMs), sources: read, problems, silent: maskStrings(sources.silent, mask),
  };
}

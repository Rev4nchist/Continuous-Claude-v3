import { cleanText } from '../server/queries/lane-coord';
import { stripControl } from '../server/sources/safe-message';

import { answersAtHead, FEED_RUN_MS, isAnswered, isMerge, valueOf } from './home-answers';
import { dayWords, homeProblems, homeSections, isoOf, SOURCE_NAMES, type SourceKey } from './home-sections';
import { homeSentence } from './home-sentence';
import { HOME_GROUPS, type HomeAsk, type HomeDialog, type HomeGroup, type HomeGroupKey, type HomeItem, type HomeLaneAsk, type HomePull, type HomeRead, type HomeSectionKey, type HomeSources, type HomeStall, type HomeTyped, type HomeView } from './home-types';
import { cutOutsideNumber } from './reader-sources';
import { textHash } from './waiting-list';

/**
 * The item list of Home (card app-home-page, step 2). PURE: no file, no clock, no server, no '@/' import.
 *
 * One thing that waits is one item, and nothing leaves on a guess: when two rows are not surely the same, both stay.
 *
 * THE ORDER OF THE MASK. Each part that somebody wrote is masked and cleaned (secrets, paths, session ids) ALONE, before the code joins it to a sentence or
 * an id: the matcher does not know a listed word with a colon at its side. An id made from a text is the hash of the CLEANED text, because a hash of the raw
 * one would show what stood in it. The joins of the rows run on the raw numbers, in here only. At the end every string passes the mask again, ids too: a cut
 * can make a listed number that the whole text did not hold. An item with a changed id opens nothing.
 */

const DAY_MS = 24 * 60 * 60_000;
/** A question of a session with no sign of life for this long, a dialog flag and a lane mark of this age are old marks: Dave or the seat settles them. */
const ASK_OLD_MS = DAY_MS;
const FLAG_OLD_MS = DAY_MS;
const LANE_OLD_MS = 7 * DAY_MS;
const SENTENCE_MAX = 160;
const TEXT_MAX = 20_000;
/** The board of the one repo that the feed holds (pr-feed-parse.ts takes no other). Another repo has no board that we know. */
const FEED_BOARDS: Record<string, string> = { 'rev4nchist/continuous-claude-v3': 'continuous-claude' };

type Mask = (text: string) => string;
type Row = HomeItem & { sinceMs: number | null };
type Fields = { id: string; kind: HomeGroupKey; section: HomeSectionKey; source: SourceKey; text: string } & Partial<Omit<Row, 'source' | 'sentence' | 'detail' | 'opens'>> & { ref?: string | null; notes?: string[]; hidden?: boolean };

/** The first 160 characters at most, cut after a whole word. */
function cutWords(text: string): string {
  if (text.length <= SENTENCE_MAX) return text;
  const space = text.lastIndexOf(' ', SENTENCE_MAX - 1);
  const head = (space > 0 ? text.slice(0, space) : cutOutsideNumber(text, SENTENCE_MAX - 1)).replace(/[\uD800-\uDBFF]$/, '');
  return `${head.trimEnd()}…`;
}

/** What every row needs: the text rules for one mask, and one way to make an item. */
function rowMaker(sources: HomeSources, mask: Mask) {
  const orNull = (text: string | null): string | null => {
    // Masked twice: the redaction can join what stood apart.
    const clean = text === null ? null : cleanText(mask(stripControl(text)), TEXT_MAX);
    return clean === null ? null : mask(clean);
  };
  const write = (text: string): string => orNull(text) ?? 'no text';
  return {
    write,
    orNull,
    hashOf: (text: string): string => textHash(write(text)),
    /** The number of a pull request as text. The mask sees a short number only behind a "#", so it is asked for that form. */
    numberOf: (pr: number | string): string => mask(`#${pr}`).replace(/^#/, ''),
    /** An id from its parts, each one masked alone. `hidden`: a part changed. */
    idOf(kind: string, parts: string[], between = ':'): { id: string; hidden: boolean } {
      const shown = parts.map(write);
      return { id: `${kind}:${shown.join(between)}`, hidden: shown.some((part, i) => part !== parts[i]) };
    },
    /** `hidden`: the mask took a listed number out of the id, so the item opens nothing. */
    row({ id, kind, section, source, text, ref = null, notes = [], hidden = false, ...rest }: Fields): Row {
      const read = sources[source];
      const sentence = cutWords(text);
      const detail = [...(sentence === text ? [] : [text]), ...notes].join('\n');
      return {
        id, kind, section, project: null, words_of: null, sentence, typed: false, since: isoOf(rest.sinceMs ?? null), since_at_least: false, certainty: 'sure', detail: detail || null,
        recommend: null, answer_in: null, when: null, condition: null, source: SOURCE_NAMES[source], source_at: read.ok ? isoOf(read.atMs) : null,
        opens: hidden ? null : { section, ref }, sinceMs: null, ...rest,
      };
    },
  };
}
type Maker = ReturnType<typeof rowMaker>;

// ---------------------------------------------------------------- sessions and lanes

const older = (a: { sinceMs: number | null }, b: { sinceMs: number | null }): boolean => (a.sinceMs ?? Infinity) < (b.sinceMs ?? Infinity);
/** The place where Dave answers. The name and the handle pass the mask apart. */
const placeOf = ({ session, sid8 }: { session: string | null; sid8: string }, make: Maker): HomeItem['answer_in'] => ({ name: make.orNull(session), handle: make.write(sid8) });

/** One board when both sides name the same board; null stays null on any later join. */
const sameBoard = (current: string | null, board: string | null): string | null =>
  current !== null && board !== null && current === board ? current : null;

/** An ask starts with its session's project only when held lanes are known whole and none crosses boards. */
const askWords = (ask: HomeAsk): string | null => (ask.otherBoards === false ? ask.project : null);

const dialogRow = (flag: HomeDialog, nowMs: number, make: Maker): Row => {
  const project = make.orNull(flag.project);
  return make.row({
    ...make.idOf('dialog', [flag.sid8]), kind: flag.sinceMs !== null && nowMs - flag.sinceMs > FLAG_OLD_MS ? 'old' : 'question', section: 'sessions', source: 'dialogs', ref: flag.sid8,
    text: `A dialog${(flag.questions ?? 1) > 1 ? ` with ${flag.questions} questions` : ''} is open in ${make.orNull(flag.session) ?? 'a session with no name'}`, project,
    words_of: flag.otherBoards === false ? project : null, sinceMs: flag.sinceMs, certainty: flag.certainty, answer_in: placeOf(flag, make),
  });
};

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
  const wordsOf = new Map<HomeAsk, string | null>();
  const marks = valueOf(laneAsks).filter((mark) => {
    const ask = mark.holderSid8 === null || isOldMark(mark, nowMs) ? undefined : first.get(mark.holderSid8);
    if (ask) {
      notes.set(ask, [...(notes.get(ask) ?? []), `Lane ${make.write(mark.board)}/${make.write(mark.lane)}, ${make.write(mark.title)}: ${make.write(mark.ask)}`]);
      wordsOf.set(ask, sameBoard(wordsOf.has(ask) ? (wordsOf.get(ask) ?? null) : askWords(ask), mark.board));
    }
    return ask === undefined;
  });
  return [
    ...valueOf(asks).map((ask) => askRow(ask, isOld(ask), notes.get(ask) ?? [], wordsOf.has(ask) ? (wordsOf.get(ask) ?? null) : askWords(ask), make)),
    ...valueOf(dialogs).filter(({ sid8 }) => !first.has(sid8)).map((flag) => dialogRow(flag, nowMs, make)),
    ...marks.map((mark) => markRow(mark, isOldMark(mark, nowMs), make)),
  ];
}

const askRow = (ask: HomeAsk, old: boolean, notes: string[], words: string | null, make: Maker): Row => make.row({
  ...make.idOf('ask', [ask.sid8, make.hashOf(ask.text)]), kind: old ? 'old' : 'question', section: 'sessions', source: 'asks', text: make.write(ask.text), notes, ref: ask.sid8, typed: true,
  project: make.orNull(ask.project), words_of: make.orNull(words), sinceMs: ask.sinceMs, recommend: make.orNull(ask.recommend), answer_in: placeOf(ask, make),
});

const isOldMark = (mark: HomeLaneAsk, nowMs: number): boolean => mark.sinceMs !== null && nowMs - mark.sinceMs > LANE_OLD_MS;
/** Guessed: the rule reads the words of a note. */
const markRow = (mark: HomeLaneAsk, old: boolean, make: Maker): Row => {
  const board = make.write(mark.board);
  return make.row({
    ...make.idOf('lane', [mark.board, mark.lane], '/'), kind: old ? 'old' : 'question', section: 'lanes', source: 'laneAsks', text: `${make.write(mark.title)}: ${make.write(mark.ask)}`,
    ref: `${mark.board}/${mark.lane}`, typed: true, project: board, words_of: board, sinceMs: mark.sinceMs, since_at_least: mark.atLeast, certainty: 'guessed',
  });
};

// ---------------------------------------------------------------- pull requests and the list of the seat

/**
 * The pull requests that he can merge, and the typed rows. A typed row about the merge of such a pull request goes into its item. The rows of an earlier day
 * are old marks, and in the item of a merge their words stand with their day: they are no recommendation for today.
 */
function pullAndTypedRows(sources: HomeSources, make: Maker): Row[] {
  const { nowMs, olderTyped } = sources;
  const waits = (rows: HomeTyped[]): HomeTyped[] => rows.filter((row) => !isAnswered(row, sources));
  const [open, older] = [waits(valueOf(sources.typed)), waits(olderTyped?.rows ?? [])];
  const merges = valueOf(sources.pulls).filter((pull) => isMerge(pull, sources));
  const mergeIds = new Set(merges.map(({ pr }) => `land:${pr}`));
  const about = (rows: HomeTyped[], { pr }: HomePull): HomeTyped[] => rows.filter(({ id }) => id === `land:${pr}`);
  const day = dayWords(olderTyped?.day ?? '');
  const oldNote = (row: HomeTyped): string => {
    const advice = adviceOf(row, make);
    return `The list of ${day}: ${make.write(row.text)}${advice ? ` (${advice})` : ''}`;
  };
  return [
    ...merges.map((pull) => mergeRow(pull, about(open, pull), about(older, pull).map(oldNote), sources, make)),
    ...open.filter(({ id }) => !mergeIds.has(id)).map((row) => typedRow(row, nowMs, make)),
    ...older.filter(({ id }) => !mergeIds.has(id)).map((row) => olderRow(row, day, make)),
  ];
}

function mergeRow(pull: HomePull, typed: HomeTyped[], oldNotes: string[], { feedRepo }: HomeSources, make: Maker): Row {
  const number = make.numberOf(pull.pr);
  const name = make.orNull(pull.lane?.title ?? null) ?? make.orNull(pull.branch) ?? `Pull request ${number}`;
  const board = make.orNull(FEED_BOARDS[feedRepo.toLowerCase()] ?? null);
  return make.row({
    id: `land:${number}`, kind: 'merge', section: 'pulls', source: 'pulls', text: `${name}: ready to merge`, notes: [...typed.map(({ text }) => make.write(text)), ...oldNotes],
    ref: number, hidden: number !== String(pull.pr), project: board, words_of: typed.length === 0 && oldNotes.length === 0 ? board : null,
    recommend: make.orNull(typed.find(({ recommend }) => recommend !== null)?.recommend ?? null), condition: make.orNull(typed.find(({ condition }) => condition !== null)?.condition ?? null),
  });
}

/** An automatic id: the hash of the raw text, and a number when two rows have the same text (waiting-list.ts). The seat can type no id of this form with a number. */
const AUTO_ID = /^typed:[0-9a-f]{8}(?::\d+)?$/;

/** The id that the seat typed, else the hash of the cleaned text. Every number in a typed id is asked as the number of a pull request. */
function typedId({ id, text }: HomeTyped, make: Maker): { id: string; hidden: boolean } {
  if (AUTO_ID.test(id)) return { id: `typed:${make.hashOf(text)}`, hidden: false };
  const shown = id.split(':').map((part) => make.write(part).replace(/\d+/g, make.numberOf)).join(':');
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

/** "when: This evening, recommended: Friday", or an empty text. */
const adviceOf = ({ condition, recommend }: HomeTyped, make: Maker): string =>
  [...(condition === null ? [] : [`when: ${make.write(condition)}`]), ...(recommend === null ? [] : [`recommended: ${make.write(recommend)}`])].join(', ');

/** A row of an earlier day is an old mark. Its condition and its recommendation were words for that day, so they stand in the detail only, behind the day. */
function olderRow(row: HomeTyped, day: string, make: Maker): Row {
  const advice = adviceOf(row, make);
  return make.row({
    ...typedId(row, make), kind: 'old', section: 'seat', source: 'typed', text: make.write(row.text), typed: true, notes: [`From the list of ${day}${advice ? `, ${advice}` : ''}`],
  });
}

// ---------------------------------------------------------------- reminders, stalls, Finish Line

const pullNumber = (stall: HomeStall): string | null => /(\d+)$/.exec(stall.subject)?.[1] ?? null;

/**
 * A green pull request is a merge item already, so it is no stall too. One case is left: the feed holds it and it is no merge item, because Dave has
 * answered. It still stands open in a feed that is newer than his answer, so his land can be stuck.
 */
function isStall(stall: HomeStall, sources: HomeSources): boolean {
  if (stall.kind !== 'pr-green') return true;
  const { pulls } = sources;
  const pull = valueOf(pulls).find(({ pr }) => String(pr) === pullNumber(stall));
  return pulls.ok && pull !== undefined && answersAtHead(sources, 'land', pull).some(({ atMs }) => atMs < pulls.atMs - FEED_RUN_MS);
}

function stallRow(stall: HomeStall, feedRepo: string, make: Maker): Row {
  const ofPull = stall.kind === 'ci-failed' || stall.kind === 'pr-green';
  const board = make.orNull(ofPull ? (FEED_BOARDS[feedRepo.toLowerCase()] ?? null) : stall.board);
  return make.row({
    ...make.idOf(`stall:${stall.kind}`, [stall.subject]), kind: 'stall', section: ofPull ? 'pulls' : stall.kind === 'waits-on-seat' ? 'seat' : 'lanes', source: 'stalls',
    text: `${make.write(stall.subject)}: ${make.write(stall.sentence)}`, ref: ofPull ? pullNumber(stall) : null, sinceMs: stall.sinceMs, certainty: stall.certainty,
    project: board, words_of: board,
  });
}

function otherRows(sources: HomeSources, make: Maker): Row[] {
  return [
    ...valueOf(sources.reminders).map(({ board, lane, title, dueMs }) => {
      const project = make.write(board);
      return make.row({
        ...make.idOf('remind', [board, lane], '/'), kind: 'todo', section: 'lanes', source: 'reminders', text: `Reminder: ${make.write(title)}`, ref: `${board}/${lane}`,
        project, words_of: project, sinceMs: dueMs, when: 'now',
      });
    }),
    ...valueOf(sources.stalls).filter((stall) => isStall(stall, sources)).map((stall) => stallRow(stall, sources.feedRepo, make)),
    ...valueOf(sources.finish).map(({ id, question, recommend }) => make.row({
      ...make.idOf('finish', [id]), kind: 'old', section: 'projects', source: 'finish', text: make.write(question), typed: true, recommend: make.orNull(recommend),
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
    return { ...item, id, words_of: id === item.id ? item.words_of : null };
  })]));
}

/** Which sources give items to a group, and which can only close them. */
const FEEDS: Record<HomeGroupKey, { gives: SourceKey[]; closes: SourceKey[] }> = {
  question: { gives: ['asks', 'dialogs', 'laneAsks', 'typed'], closes: ['taps'] },
  merge: { gives: ['pulls'], closes: ['taps'] },
  todo: { gives: ['typed', 'reminders'], closes: ['taps'] },
  stall: { gives: ['stalls'], closes: [] },
  old: { gives: ['asks', 'dialogs', 'laneAsks', 'typed', 'finish'], closes: [] },
};

/** The state of a group says what an empty list means: only `ok` means that nothing is there. A group with a row (of an earlier day) is not failed. */
function groupOf(key: HomeGroupKey, items: HomeItem[], sources: HomeSources): HomeGroup {
  const { gives, closes } = FEEDS[key];
  const reads = gives.map((name): HomeRead<unknown> => sources[name]);
  const failed = reads.flatMap((read) => (read.ok ? [] : [read.lastOkMs]));
  const whole = [...gives, ...closes].every((name) => { const read: HomeRead<unknown> = sources[name]; return read.ok && !read.partial; });
  const state = failed.length === gives.length && items.length === 0 ? 'failed' : whole ? 'ok' : 'part';
  const lastOkMs = failed.length === 0 ? Math.min(...reads.map((read) => (read.ok ? read.atMs : sources.nowMs))) : failed.includes(null) ? null : Math.min(...failed.map(Number));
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

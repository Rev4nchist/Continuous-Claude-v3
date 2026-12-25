import 'server-only';

import { join } from 'node:path';

import { buildHome } from '@/lib/home-items';
import type { HomeAsk, HomeDialog, HomeFacts, HomeRead, HomeSources, HomeStall, HomeTyped, HomeView } from '@/lib/home-types';
import { maskStringWith, prepareMask, type ListedIds } from '@/lib/listed-id-mask';
import { buildProgressView } from '@/lib/progress-view';
import { prFeedFresh, prFeedPartial, stateFilesPartial } from '@/lib/reader-sources';
import { ListedIdsUnavailable, maskSnapshot } from '@/lib/snapshot-mask';
import type { WaitingGroupId, WaitingItem } from '@/lib/waiting-list';
import { laneDashDir } from '@/server/sources/lane-dash';
import { readListedIds } from '@/server/sources/listed-ids';
import { readHomeLists, type HomeLists } from '@/server/sources/pages-inputs';
import { readHomePulls } from '@/server/sources/pr-feed';
import { readSmallFile } from '@/server/sources/small-file';
import { readStateFiles, type StateFiles } from '@/server/sources/state-files';
import { readTapLog } from '@/server/sources/tap-log';

import { appBoardContext } from './board-view';
import { getFleetSessions, type SessionAsks } from './fleet-sessions';
import { readDueReminders, readLaneState, type LaneState } from './home-lane-asks';
import { LANDED_SHOWN, STALE_MINUTES, type OpenPrFeed } from './pr-feed-parse';
import { readReaders, type ReadersSnapshot } from './readers';
import { getActiveSessions, type ActiveSessions } from './sessions';
import { cdtDay, foldTiles } from './spend-fold';

/**
 * The answer of GET /api/home (card app-home-page): every source of Home is read here, each one alone, and home-items.ts makes the list. One failed read
 * never fails the answer. It makes its own group or line say so, with the time of its last good read, which this module keeps until the server stops.
 *
 * The reads are the ones that the other pages use. The listed ids come first: with no usable list nothing is read, and the route answers 503.
 */

/** The one repo that the pull request feed may hold (pr-feed-parse.ts refuses any other), in lower case. */
const FEED_REPO = 'rev4nchist/continuous-claude-v3';
/** What no source can see. */
const SILENT = ['Sessions of the Claude Max account'];
const PROJECTS_MAX_BYTES = 2 * 1024 * 1024;

// ---------------------------------------------------------------- one read

type Settled<T> = { ok: true; value: T } | { ok: false };
const settle = <T>(read: Promise<T>): Promise<Settled<T>> => read.then((value): Settled<T> => ({ ok: true, value }), (): Settled<T> => ({ ok: false }));

/** The last good read of each source, by a fixed name. A restart empties it: then Home says "not checked yet". */
const lastOk = new Map<string, number>();

type Good<T> = { value: T; partial?: boolean; /** When the data was made, for a file that another program writes. */ atMs?: number };
/** `good` is null when the source was not read. `madeMs` is the time of data that is too old to use. */
function readOf<T>(name: string, nowMs: number, good: Good<T> | null, madeMs: number | null = null): HomeRead<T> {
  if (good === null) return { ok: false, lastOkMs: madeMs ?? lastOk.get(name) ?? null };
  const atMs = good.atMs ?? nowMs;
  lastOk.set(name, atMs);
  return { ok: true, value: good.value, atMs, partial: good.partial ?? false };
}

// ---------------------------------------------------------------- the sessions

const labelOf = (name: string | null, sid8: string): string => `${name ?? 'session'} #${sid8}`;

const toAsks = (rows: SessionAsks[]): HomeAsk[] => rows.flatMap(({ shortId, sessionName, projectKey, asks, sinceMs, lastSignMs }) =>
  asks.map(({ text, recommend }) => ({ sid8: shortId, session: labelOf(sessionName, shortId), project: projectKey, text, recommend, sinceMs, lastSignMs })));

type Fleet = Awaited<ReturnType<typeof getFleetSessions>>;

/** The asks and the line Sessions both come from the join of the database and the state files: without the files "0 working" is no fact. */
function sessionReads(active: Settled<ActiveSessions>, files: Settled<StateFiles>, fleet: Settled<Fleet>, nowMs: number) {
  if (!active.ok || !files.ok || !fleet.ok) return { asks: readOf<HomeAsk[]>('asks', nowMs, null), sessions: readOf<never>('sessions', nowMs, null), spend: spendRead(active, files, nowMs) };
  const { sessionAsks, cards, join: { quiet }, quietAsksRead } = fleet.value;
  const partial = stateFilesPartial(files.value.stats) !== null || !quietAsksRead || active.value.truncated;
  const working = cards.filter(({ chip }) => chip === 'working').length;
  return {
    asks: readOf('asks', nowMs, { value: toAsks(sessionAsks), partial }),
    sessions: readOf('sessions', nowMs, { value: { live: active.value.sessions.length, working, quiet }, partial }),
    spend: spendRead(active, files, nowMs),
  };
}

/** The week of the live session file that was used last, the reading of the Spend tile. No reading is "not checked", never 0. */
function spendRead(active: Settled<ActiveSessions>, files: Settled<StateFiles>, nowMs: number): HomeFacts['spend'] {
  if (!active.ok || !files.ok) return readOf('spend', nowMs, null);
  const live = new Set(active.value.sessions.map(({ id }) => id));
  const { sevenDayPct, asOfMs } = foldTiles(files.value.snapshots, live).quota;
  if (sevenDayPct === null) return readOf('spend', nowMs, null);
  const source = files.value.snapshots.find((one) => live.has(one.sessionId) && (one.cache?.lastUsedAt ?? null) === asOfMs && one.hud?.limits.some(({ kind }) => kind === 'seven_day'));
  const resetsAtMs = source?.hud?.limits.find(({ kind }) => kind === 'seven_day')?.resetsAtMs ?? null;
  return readOf('spend', nowMs, { value: { weekPct: sevenDayPct, resetsAtMs }, atMs: asOfMs ?? nowMs });
}

// ---------------------------------------------------------------- the readers of the cockpit

const sourceOf = (readers: ReadersSnapshot, id: string): 'ok' | 'part' | 'failed' => {
  const status = readers.sources.find((row) => row.id === id)?.status;
  return status === 'ok' ? 'ok' : status === 'degraded' ? 'part' : 'failed';
};

/** The project of a dialog comes from the card of its session: the flag itself has none. */
function dialogsOf(readers: ReadersSnapshot, fleet: Settled<Fleet>): HomeDialog[] {
  const projects = new Map(fleet.ok ? fleet.value.cards.map(({ shortId, projectKey }) => [shortId, projectKey]) : []);
  return readers.openQuestions.map(({ session, certainty, startedAtMs }) => {
    const sid8 = /#([0-9a-fA-F-]{8})$/.exec(session)?.[1] ?? '';
    return { sid8, session, project: projects.get(sid8) ?? null, certainty, sinceMs: startedAtMs };
  });
}

const stallsOf = (readers: ReadersSnapshot, nowMs: number): HomeStall[] =>
  readers.stalls.map(({ kind, subject, sentence, certainty, ageMin }) => ({ kind, subject, sentence, certainty, sinceMs: ageMin === null ? null : nowMs - ageMin * 60_000 }));

function clockRead(readers: ReadersSnapshot, nowMs: number): HomeFacts['clock'] {
  if (sourceOf(readers, 'clock') === 'failed') return readOf('clock', nowMs, null);
  const jobs = readers.scheduledTasks.flatMap(({ name, nextFireMs }) => (nextFireMs === null ? [] : [{ kind: 'job' as const, label: name, atMs: nextFireMs }]));
  const entries = readers.clock.map(({ kind, label, atMs }) => ({ kind, label, atMs }));
  return readOf('clock', nowMs, { value: [...entries, ...jobs], partial: sourceOf(readers, 'clock') === 'part' || sourceOf(readers, 'tasks') !== 'ok' });
}

/** The seat with nobody in it is a fact: not live. `seatLive` is null when its board was not read, and then the line is not checked. */
function seatRead({ seat }: ReadersSnapshot, seatLive: boolean | null, nowMs: number): HomeFacts['seat'] {
  if (seat.ok) return readOf('seat', nowMs, seatLive === null ? null : { value: { live: seatLive, unread: seat.inbox?.unread ?? null, compactsIn24h: seat.compactsIn24h }, partial: seat.inbox === null });
  return readOf('seat', nowMs, seat.reason === 'no seat holder' ? { value: { live: false, unread: null, compactsIn24h: 0 } } : null);
}

function readerReads(readers: ReadersSnapshot, fleet: Settled<Fleet>, seatLive: boolean | null, nowMs: number) {
  const questions = sourceOf(readers, 'open-question');
  const stalls = sourceOf(readers, 'stalls');
  return {
    dialogs: readOf('dialogs', nowMs, questions === 'failed' ? null : { value: dialogsOf(readers, fleet), partial: questions === 'part' }),
    // A failed check comes from the feed alone, so it shows also when the lanes were not read.
    stalls: readOf('stalls', nowMs, stalls === 'failed' && readers.stalls.length === 0 ? null : { value: stallsOf(readers, nowMs), partial: stalls !== 'ok' }),
    clock: clockRead(readers, nowMs),
    seat: seatRead(readers, seatLive, nowMs),
  };
}

// ---------------------------------------------------------------- pull requests

/** The feed holds the newest lands only, three at most. When all of them are of today, there can be more: then the number is not known. */
function landedToday({ landed }: OpenPrFeed, nowMs: number): number | null {
  if (landed.source === 'none') return null;
  const today = landed.rows.filter(({ mergedAt }) => mergedAt !== null && cdtDay(Date.parse(mergedAt)) === cdtDay(nowMs)).length;
  return today < LANDED_SHOWN ? today : null;
}

/**
 * The rows of an old feed still show, as "read in part": a pull request that waits must not vanish. Its number does not: "none open" from an old file is no
 * fact, so the line says since when it is not checked.
 */
function pullReads(read: Settled<Awaited<ReturnType<typeof readHomePulls>>>, nowMs: number): Pick<HomeSources, 'pulls'> & { fact: HomeFacts['pulls'] } {
  if (!read.ok || read.value.feed.status !== 'ok') return { pulls: readOf('pulls', nowMs, null), fact: readOf('open pulls', nowMs, null) };
  const { feed, pulls } = read.value;
  const madeMs = feed.exportedAt === null ? null : Date.parse(feed.exportedAt);
  const fresh = prFeedFresh(feed, nowMs, STALE_MINUTES * 60_000);
  const cut = prFeedPartial(feed) !== null;
  return {
    pulls: readOf('pulls', nowMs, { value: pulls, partial: !fresh || cut || pulls.some(({ draft, ready }) => !draft && ready === null), atMs: madeMs ?? nowMs }),
    fact: readOf('open pulls', nowMs, fresh ? { value: { open: pulls.length, landedToday: landedToday(feed, nowMs) }, partial: cut, atMs: madeMs ?? nowMs } : null, madeMs),
  };
}

// ---------------------------------------------------------------- the lists of the seat, and the projects

const toTyped = ({ id, title, full, recommended, kind, when, condition, until }: WaitingItem): HomeTyped =>
  ({ id, text: full ?? title, recommend: recommended ?? null, kind: kind ?? null, when: when ?? null, condition: condition ?? null, untilMs: until ?? null });

function listReads(lists: Settled<HomeLists>, nowMs: number): Pick<HomeSources, 'typed' | 'finish'> {
  const rows = (id: WaitingGroupId): WaitingItem[] | null => {
    const group = lists.ok ? lists.value.waiting.groups.find((one) => one.id === id) : undefined;
    return group?.checked ? group.items : null;
  };
  const [typed, finish] = [rows('open-taps'), rows('finish-decisions')];
  return {
    typed: readOf('typed', nowMs, typed && { value: typed.map(toTyped) }),
    finish: readOf('finish', nowMs, finish && { value: finish.map(({ id, title, full, recommended }) => ({ id, question: full ?? title, recommend: recommended ?? null })) }),
  };
}

/** The counts of the daily export. The lanes file stays closed: no name and no text of a project goes into Home. */
async function readProjects(nowMs: number): Promise<HomeFacts['projects']> {
  const file = await readSmallFile(join(laneDashDir(), 'projects.json'), PROJECTS_MAX_BYTES);
  let projects: unknown = null;
  try {
    projects = file.text && file.bytes <= PROJECTS_MAX_BYTES ? JSON.parse(file.text) : null;
  } catch { /* a broken file is one that was not read */ }
  const view = buildProgressView({ projects, lanes: null, nowMs });
  if (!view.checked || view.asOf === null) return readOf('projects', nowMs, null);
  const n = (word: string): number => view.projects.filter(({ statusWord }) => statusWord === word).length;
  return readOf('projects', nowMs, { value: { total: view.projects.length, open: n('Open'), done: n('Done'), noEnd: n('No end set') }, partial: view.skipped > 0, atMs: Date.parse(view.asOf) });
}

// ---------------------------------------------------------------- all of it

/** The lane boards need one context (the board modules, the id list, the pool), and its two reads fail apart from each other. */
async function readBoardParts() {
  const context = appBoardContext();
  const [lanes, reminders] = await Promise.all([settle(context.then(readLaneState)), settle(context.then(readDueReminders))]);
  return { lanes, reminders };
}

const laneReads = (lanes: Settled<LaneState>, nowMs: number): Pick<HomeSources, 'laneAsks'> & { fact: HomeFacts['lanes'] } => ({
  laneAsks: readOf('laneAsks', nowMs, lanes.ok ? { value: lanes.value.asks, partial: lanes.value.partial } : null),
  fact: readOf('lanes', nowMs, lanes.ok ? { value: lanes.value.facts, partial: lanes.value.partial } : null),
});

async function readHomeSources(nowMs: number): Promise<HomeSources> {
  // A folder that cannot be read gives no file and no error (state-files.ts), so it becomes a failed read here: "no question" is no fact then.
  const files = settle(readStateFiles(nowMs).then((read) => {
    if (read.stats.dirUnreadable) throw new Error('the folder of the session files was not read');
    return read;
  }));
  const active = settle(getActiveSessions());
  const fleet = settle(Promise.all([active, files]).then(([a, f]) => {
    if (!a.ok || !f.ok) throw new Error('the sessions were not read');
    return getFleetSessions(a.value, f.value, nowMs);
  }));
  const [activeRead, filesRead, fleetRead, readers, board, pulls, taps, lists, projects] = await Promise.all([
    active, files, fleet, settle(files.then((f) => readReaders(f.ok ? f.value : null, nowMs))), readBoardParts(), settle(readHomePulls()), settle(readTapLog()), settle(readHomeLists()), readProjects(nowMs),
  ]);
  const { asks, sessions, spend } = sessionReads(activeRead, filesRead, fleetRead, nowMs);
  const lanes = laneReads(board.lanes, nowMs);
  const pull = pullReads(pulls, nowMs);
  const seatLive = board.lanes.ok ? board.lanes.value.seatLive : null;
  const cockpit = readers.ok ? readerReads(readers.value, fleetRead, seatLive, nowMs) : {
    dialogs: readOf<HomeDialog[]>('dialogs', nowMs, null), stalls: readOf<HomeStall[]>('stalls', nowMs, null), clock: readOf<never[]>('clock', nowMs, null), seat: readOf<never>('seat', nowMs, null),
  };
  return {
    nowMs, feedRepo: FEED_REPO, asks, dialogs: cockpit.dialogs, laneAsks: lanes.laneAsks, ...listReads(lists, nowMs), pulls: pull.pulls,
    taps: readOf('taps', nowMs, taps.ok ? { value: taps.value } : null),
    reminders: readOf('reminders', nowMs, board.reminders.ok ? { value: board.reminders.value.rows, partial: board.reminders.value.partial } : null),
    stalls: cockpit.stalls, silent: SILENT,
    facts: { lanes: lanes.fact, sessions, pulls: pull.fact, seat: cockpit.seat, projects, spend, clock: cockpit.clock },
  };
}

/** The mask of one answer. The same text comes several times (item, group, line), so each one is masked once. */
function maskOf(ids: string[]): (text: string) => string {
  const mask = prepareMask(ids);
  const known = new Map<string, string>();
  return (text) => {
    const shown = known.get(text) ?? maskStringWith(mask, text).text;
    known.set(text, shown);
    return shown;
  };
}

/** The answer of Home. It throws ListedIdsUnavailable when the list of the listed ids cannot be used: then nothing goes out. */
export async function getHomeView(nowMs: number = Date.now(), list: ListedIds = readListedIds()): Promise<HomeView> {
  if (!list.ok || list.ids.length === 0) throw new ListedIdsUnavailable();
  const view = buildHome(await readHomeSources(nowMs), maskOf(list.ids));
  // The one boundary of every page: whatever a later field brings, each string of the answer passes here.
  return maskSnapshot(view, list).value;
}

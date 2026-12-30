import 'server-only';

import { join } from 'node:path';

import { CLOCK_SKEW_MS } from '@/lib/home-answers';
import { buildHome } from '@/lib/home-items';
import { createReadMemory } from '@/lib/home-reads';
import { notSeen, sessionWaits, toAsks, toDialogs, weekOf } from '@/lib/home-sessions';
import { createHomeStore, type HomeStore } from '@/lib/home-store';
import type { HomeAnswer, HomeFacts, HomeSources, HomeStall, HomeTyped, HomeView } from '@/lib/home-types';
import { maskStringWith, prepareMask, type ListedIds } from '@/lib/listed-id-mask';
import { buildProgressView } from '@/lib/progress-view';
import { prFeedFresh, prFeedPartial } from '@/lib/reader-sources';
import { ListedIdsUnavailable, maskSnapshot } from '@/lib/snapshot-mask';
import type { WaitingGroup, WaitingGroupId, WaitingItem } from '@/lib/waiting-list';
import { readSessionNames } from '@/server/sources/identity-names';
import { laneDashDir } from '@/server/sources/lane-dash';
import { readListedIds } from '@/server/sources/listed-ids';
import { readHomeLists, type HomeLists } from '@/server/sources/pages-inputs';
import { readHomePulls } from '@/server/sources/pr-feed';
import { readSmallFile } from '@/server/sources/small-file';
import { readStateFiles, type StateFiles } from '@/server/sources/state-files';
import { readTapSources } from '@/server/sources/tap-log';

import { appBoardContext } from './board-view';
import { getFleetSessions } from './fleet-sessions';
import { readDueReminders, readLaneState, type LaneState } from './home-lane-asks';
import { LANDED_SHOWN, STALE_MINUTES, type OpenPrFeed } from './pr-feed-parse';
import { readReaders, type ReadersSnapshot } from './readers';
import { getActiveSessions, type ActiveSessions } from './sessions';
import { cdtDay } from './spend-fold';

/**
 * The answer of GET /api/home (card app-home-page): every source of Home is read here, each one alone, and home-items.ts makes the list. One failed read
 * never fails the answer. It makes its own group or line say so, with the time of its last good read, which this module keeps until the server stops
 * (home-reads.ts). The server log gets one line when a source goes away.
 *
 * The reads are the ones that the other pages use. The listed ids come first: with no usable list nothing is read, and the route answers 503.
 */

/** The one repo that the pull request feed may hold (pr-feed-parse.ts refuses any other), in lower case. */
const FEED_REPO = 'rev4nchist/continuous-claude-v3';
const PROJECTS_MAX_BYTES = 2 * 1024 * 1024;

// ---------------------------------------------------------------- one read

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
const settle = <T>(read: Promise<T>): Promise<Settled<T>> => read.then((value): Settled<T> => ({ ok: true, value }), (error: unknown): Settled<T> => ({ ok: false, error }));
const errorOf = (...reads: Settled<unknown>[]): { error?: unknown } => reads.flatMap((read) => (read.ok ? [] : [{ error: read.error }]))[0] ?? {};

const { readOf } = createReadMemory();

// ---------------------------------------------------------------- the sessions

type Fleet = Awaited<ReturnType<typeof getFleetSessions>>;

/**
 * Everything that comes from the session files. The asks and the flags need no database: without it nobody knows which sessions have ended, so all of them
 * stand and the read is partial. The two lines do need it: without the join "0 working" is no fact.
 */
async function sessionReads(active: Settled<ActiveSessions>, files: Settled<StateFiles>, fleet: Settled<Fleet>, nowMs: number) {
  const waits = files.ok ? sessionWaits(files.value, fleet.ok ? fleet.value.facts : new Map(), nowMs) : null;
  const names = await readSessionNames(waits?.sessions.map(({ sessionId }) => sessionId) ?? []);
  const all = waits !== null && active.ok && fleet.ok && { live: active.value.sessions.length, ...fleet.value, cut: active.value.truncated };
  const week = waits !== null && files.ok && active.ok ? weekOf(files.value.snapshots, new Set(active.value.sessions.map(({ id }) => id)), nowMs) : null;
  const sessions: HomeFacts['sessions'] = readOf('sessions', nowMs, all ? {
    value: { live: all.live, working: all.cards.filter(({ chip }) => chip === 'working').length, quiet: all.join.quiet }, partial: waits.partial || all.cut || !all.quietAsksRead,
  } : null, errorOf(files, active, fleet));
  const spend: HomeFacts['spend'] = readOf('spend', nowMs, week?.value ? { value: week.value, atMs: week.atMs ?? nowMs } : null, { ...errorOf(files, active), madeMs: week?.atMs });
  return {
    asks: readOf('asks', nowMs, waits && { value: toAsks(waits.sessions, names), partial: waits.partial }, errorOf(files)),
    dialogs: readOf('dialogs', nowMs, waits && { value: toDialogs(waits.sessions, names), partial: waits.partial }, errorOf(files)),
    sessions, spend, silent: notSeen(files.ok ? files.value.stats : null, nowMs),
  };
}

// ---------------------------------------------------------------- the readers of the cockpit

const sourceOf = (readers: ReadersSnapshot, id: string): 'ok' | 'part' | 'failed' => {
  const status = readers.sources.find((row) => row.id === id)?.status;
  return status === 'ok' ? 'ok' : status === 'degraded' ? 'part' : 'failed';
};

const stallsOf = (readers: ReadersSnapshot, nowMs: number): HomeStall[] =>
  readers.stalls.map(({ kind, subject, board, sentence, certainty, ageMin }) => ({ kind, subject, board, sentence, certainty, sinceMs: ageMin === null ? null : nowMs - ageMin * 60_000 }));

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

function readerReads(readers: ReadersSnapshot, seatLive: boolean | null, nowMs: number) {
  const stalls = sourceOf(readers, 'stalls');
  return {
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
 * A missing number proves a pull request closed only on a whole list. Unknown checks on another row do not cut the list. A feed with no time, or with one in
 * the future, is neither older nor newer than a question.
 *
 * The rows of an old feed still show, as "read in part": a pull request that waits must not vanish. Its number does not: "none open" from an old file is no
 * fact, so the line says since when it is not checked.
 */
function pullReads(read: Settled<Awaited<ReturnType<typeof readHomePulls>>>, nowMs: number): Pick<HomeSources, 'pulls' | 'pullListWhole' | 'pullTimeKnown'> & { fact: HomeFacts['pulls'] } {
  if (!read.ok || read.value.feed.status !== 'ok') {
    return { pulls: readOf('pulls', nowMs, null, errorOf(read)), pullListWhole: false, pullTimeKnown: false, fact: readOf('open pulls', nowMs, null, errorOf(read)) };
  }
  const { feed, pulls } = read.value;
  const madeMs = feed.exportedAt === null ? null : Date.parse(feed.exportedAt);
  const fresh = prFeedFresh(feed, nowMs, STALE_MINUTES * 60_000);
  const pullTimeKnown = madeMs !== null && madeMs <= nowMs + CLOCK_SKEW_MS;
  const atMs = pullTimeKnown ? madeMs : nowMs;
  const cut = prFeedPartial(feed) !== null || !pullTimeKnown;
  return {
    pullListWhole: fresh && !cut, pullTimeKnown,
    pulls: readOf('pulls', nowMs, { value: pulls, partial: !fresh || cut || pulls.some(({ draft, ready }) => !draft && ready === null), atMs }),
    fact: readOf('open pulls', nowMs, fresh ? { value: { open: pulls.length, landedToday: landedToday(feed, nowMs) }, partial: cut, atMs } : null, { madeMs }),
  };
}

// ---------------------------------------------------------------- the lists of the seat, and the projects

const toTyped = ({ id, title, full, recommended, kind, when, condition, until }: WaitingItem): HomeTyped =>
  ({ id, text: full ?? title, recommend: recommended ?? null, kind: kind ?? null, when: when ?? null, condition: condition ?? null, untilMs: until ?? null });

function listReads(lists: Settled<HomeLists>, nowMs: number): Pick<HomeSources, 'typed' | 'olderTyped' | 'finish'> {
  const groupOf = (id: WaitingGroupId): WaitingGroup | undefined => (lists.ok ? lists.value.waiting.groups.find((one) => one.id === id) : undefined);
  const rows = (group: WaitingGroup | undefined): WaitingItem[] | null => (group?.checked ? group.items : null);
  const [typed, finish] = [rows(groupOf('open-taps')), rows(groupOf('finish-decisions'))];
  const older = groupOf('open-taps')?.older ?? null;
  return {
    typed: readOf('typed', nowMs, typed && { value: typed.map(toTyped) }),
    olderTyped: older && { day: older.day, rows: older.items.map(toTyped) },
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
  laneAsks: readOf('laneAsks', nowMs, lanes.ok ? { value: lanes.value.asks, partial: lanes.value.partial } : null, errorOf(lanes)),
  fact: readOf('lanes', nowMs, lanes.ok ? { value: lanes.value.facts, partial: lanes.value.partial } : null, errorOf(lanes)),
});

async function readHomeSources(nowMs: number): Promise<HomeSources> {
  const files = settle(readStateFiles(nowMs));
  const active = settle(getActiveSessions());
  const fleet = settle(Promise.all([active, files]).then(([a, f]) => {
    if (!a.ok) throw a.error;
    if (!f.ok) throw f.error;
    return getFleetSessions(a.value, f.value, nowMs);
  }));
  const [activeRead, filesRead, fleetRead, readers, board, pulls, answers, lists, projects] = await Promise.all([
    active, files, fleet, settle(files.then((f) => readReaders(f.ok ? f.value : null, nowMs))), readBoardParts(), settle(readHomePulls()),
    settle(readTapSources(undefined, nowMs)), settle(readHomeLists()), readProjects(nowMs),
  ]);
  const { taps, landAsks, error: tapError } = answers.ok ? answers.value : { taps: null, landAsks: null, error: answers.error };
  const { asks, dialogs, sessions, spend, silent } = await sessionReads(activeRead, filesRead, fleetRead, nowMs);
  const lanes = laneReads(board.lanes, nowMs);
  const pull = pullReads(pulls, nowMs);
  const seatLive = board.lanes.ok ? board.lanes.value.seatLive : null;
  const cockpit = readers.ok ? readerReads(readers.value, seatLive, nowMs) : {
    stalls: readOf<HomeStall[]>('stalls', nowMs, null, readers), clock: readOf<never[]>('clock', nowMs, null, readers), seat: readOf<never>('seat', nowMs, null, readers),
  };
  return {
    nowMs, feedRepo: FEED_REPO, asks, dialogs, laneAsks: lanes.laneAsks, ...listReads(lists, nowMs), pulls: pull.pulls, pullListWhole: pull.pullListWhole, pullTimeKnown: pull.pullTimeKnown,
    landAsks: readOf('landAsks', nowMs, landAsks && { value: landAsks.rows, partial: landAsks.partial }, errorOf(answers)),
    taps: readOf('taps', nowMs, taps && { value: taps.rows, partial: taps.partial }, { error: tapError }),
    reminders: readOf('reminders', nowMs, board.reminders.ok ? { value: board.reminders.value.rows, partial: board.reminders.value.partial } : null, errorOf(board.reminders)),
    stalls: cockpit.stalls, silent,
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
export async function getHomeView(nowMs: number = Date.now(), given?: ListedIds): Promise<HomeView> {
  const list = given ?? await readListedIds();
  if (!list.ok || list.ids.length === 0) throw new ListedIdsUnavailable();
  const view = buildHome(await readHomeSources(nowMs), maskOf(list.ids));
  // The one boundary of every page: whatever a later field brings, each string of the answer passes here.
  return maskSnapshot(view, list).value;
}

/** While nobody asks, Home is read again this often. So the last reading is young enough to answer (home-store.ts takes one of up to 10 minutes). */
const READ_AGAIN_MS = 3 * 60_000;

/** One store and one timer for the process, on globalThis: Next can evaluate this module more than once, as src/db/index.ts says. */
const holder = globalThis as typeof globalThis & { __agenticOsHomeStore?: HomeStore; __agenticOsHomeTimer?: NodeJS.Timeout };

/**
 * The answer of Home for the route and for the page. It is 3 seconds old at most, or it says that it is an old one (home-store.ts). It throws as getHomeView does.
 * The first call starts the timer. The timer keeps no process alive, and a read of it that fails is no news: the next caller reads for himself.
 */
export async function readHome(): Promise<HomeAnswer> {
  holder.__agenticOsHomeTimer ??= setInterval(() => { readHome().catch(() => undefined); }, READ_AGAIN_MS).unref();
  holder.__agenticOsHomeStore ??= createHomeStore();
  return holder.__agenticOsHomeStore(await readListedIds(), (list) => getHomeView(Date.now(), list));
}

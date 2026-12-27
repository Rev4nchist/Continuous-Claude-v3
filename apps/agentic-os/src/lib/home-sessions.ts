import { countedAsks } from '../server/queries/fleet-card-fields';
import { endedByFile } from '../server/queries/fleet-join';
import { foldQuota } from '../server/queries/spend-fold';
import type { StateFiles, StateFileStats, StateSnapshot } from '../server/sources/state-files';

import type { HomeAsk, HomeDialog, HomeFacts } from './home-types';
import { OPEN_QUESTION_FRESH_MS } from './open-question';
import { stateFilesPartial } from './reader-sources';

/**
 * What Home takes from the session files (card app-home-page): the open asks, the dialog flags and the week of the spend line. PURE: no file, no clock.
 *
 * A thing that waits may not vanish, so doubt always keeps it. A session leaves only when it has ENDED: by its database row, or by the last word of its own
 * file. A session with no row, or one that nobody could look up, still asks. The present page has other rules (open-question.ts, fleet-sessions.ts): it
 * shows live work, and there a flag ends after 10 minutes.
 */

/** What the database says about a session that was looked up. `row: false`: it has no row there. A session that was not looked up has no fact. */
export type SessionFact = { row: boolean; ended: boolean; projectKey: string | null; lastSignMs: number | null };
export type SessionFacts = ReadonlyMap<string, SessionFact>;

/** One session that waits, with its full id: server side only. */
export type WaitingSession = {
  sessionId: string;
  projectKey: string | null;
  asks: { text: string; recommend: string | null }[];
  /** The last change of the brief: the file has no time for a single ask. */
  askedMs: number | null;
  /** The newest sign of life: the database, the state file or the brief. */
  lastSignMs: number;
  flag: { certainty: 'sure' | 'guessed'; sinceMs: number; questions: number | null } | null;
};

/**
 * The flag of an open dialog. The file says that it opened and nothing says that it is still open, because an open dialog writes nothing: so it is sure only
 * while the file is young. The chip alone comes from an open dialog or from an open ask, so with an ask in the file it says nothing new.
 */
function flagOf({ step, chip, at }: StateSnapshot, hasAsk: boolean, nowMs: number): WaitingSession['flag'] {
  if (step?.tool === 'AskUserQuestion') return { certainty: nowMs - at < OPEN_QUESTION_FRESH_MS ? 'sure' : 'guessed', sinceMs: step.startedAt, questions: step.questions ?? null };
  return chip === 'waiting-on-dave' && !hasAsk ? { certainty: 'guessed', sinceMs: at, questions: null } : null;
}

function waitOf(snapshot: StateSnapshot, fact: SessionFact | undefined, nowMs: number): WaitingSession {
  const { sessionId, brief, chip, at } = snapshot;
  const endedFile = endedByFile(snapshot);
  const ended = fact?.row ? fact.ended : endedFile;
  const asks = ended ? [] : countedAsks(brief?.ask ?? [], chip, Math.max(0, Math.round((nowMs - at) / 1000)));
  return {
    sessionId, projectKey: fact?.projectKey ?? null, asks: asks.map(({ text, recommend }) => ({ text, recommend })), askedMs: brief?.updatedAt ?? null,
    lastSignMs: Math.max(at, brief?.updatedAt ?? 0, fact?.lastSignMs ?? 0), flag: ended || endedFile ? null : flagOf(snapshot, asks.length > 0, nowMs),
  };
}

/**
 * The sessions that wait for Dave, or null when the files prove nothing: a folder that cannot be read, is not there or holds no file. `partial`: a young
 * file was skipped, or a session was not looked up, so it can have ended.
 */
export function sessionWaits({ snapshots, stats }: StateFiles, facts: SessionFacts, nowMs: number): { sessions: WaitingSession[]; partial: boolean } | null {
  if (stats.dirUnreadable || stats.filesSeen === 0) return null;
  const sessions = snapshots.map((snapshot) => waitOf(snapshot, facts.get(snapshot.sessionId), nowMs)).filter(({ asks, flag }) => asks.length > 0 || flag !== null);
  const unknown = snapshots.some((snapshot) => !facts.has(snapshot.sessionId) && !endedByFile(snapshot));
  return { sessions, partial: unknown || stateFilesPartial(stats) !== null };
}

type Names = ReadonlyMap<string, string>;
const sid8Of = (sessionId: string): string => sessionId.slice(0, 8);
const SEAT_LANE = 're-program';

/** One lane held by a session: id and board key (matches HeldLane of fleet-card-fields.ts). */
export type SessionHeldLane = { id: string; projectKey?: string | null };
/** Held lanes grouped by full session id, or null when the read failed or was cut. */
export type HeldLanesBySession = ReadonlyMap<string, readonly SessionHeldLane[]> | null;

/** True when the session holds re-program or any lane outside `projectKey`. Null when held lanes are not known whole. */
export function hasOtherBoards(sessionId: string, projectKey: string | null, heldLanes: HeldLanesBySession): boolean | null {
  if (heldLanes === null) return null;
  const lanes = heldLanes.get(sessionId) ?? [];
  return lanes.some((lane) => lane.id === SEAT_LANE || !lane.projectKey || lane.projectKey !== projectKey);
}

export const toAsks = (sessions: readonly WaitingSession[], names: Names, heldLanes: HeldLanesBySession = null): HomeAsk[] =>
  sessions.flatMap(({ sessionId, projectKey, asks, askedMs, lastSignMs }) => {
    const otherBoards = hasOtherBoards(sessionId, projectKey, heldLanes);
    return asks.map(({ text, recommend }) => ({ sid8: sid8Of(sessionId), session: names.get(sessionId) ?? null, project: projectKey, otherBoards, text, recommend, sinceMs: askedMs, lastSignMs }));
  });

export const toDialogs = (sessions: readonly WaitingSession[], names: Names, heldLanes: HeldLanesBySession = null): HomeDialog[] =>
  sessions.flatMap(({ sessionId, projectKey, flag }) =>
    (flag === null ? [] : [{ sid8: sid8Of(sessionId), session: names.get(sessionId) ?? null, project: projectKey, otherBoards: hasOtherBoards(sessionId, projectKey, heldLanes), ...flag }]));

/** The files over the limit are the oldest ones, so they make no read partial. But what waits in them shows nowhere, and Home says how many there are. */
export const olderFiles = ({ tooMany }: Pick<StateFileStats, 'tooMany'>): string[] => (tooMany > 0 ? [`${tooMany} older session file${tooMany === 1 ? '' : 's'}`] : []);

/** Since this moment the plugin writes an open dialog into the state file (pull request 1202). A session keeps the plugin of its start, or of its last reload. */
const DIALOGS_SINCE_MS = Date.parse('2026-12-25T16:29:00Z');
/** No session of before that moment lives longer. Then the line about the dialogs goes, and this constant can go too. */
const OLD_PLUGIN_MAX_MS = 7 * 24 * 60 * 60_000;

/** What no source can see, in the words of the page. `stats` is null when the files were not read: the problem line says that. */
export function notSeen(stats: Pick<StateFileStats, 'tooMany'> | null, nowMs: number): string[] {
  const oldDialogs = nowMs < DIALOGS_SINCE_MS + OLD_PLUGIN_MAX_MS ? ['open dialogs of sessions from before 25 December, 10:29'] : [];
  return ['Sessions of the Claude Max account', ...(stats === null ? [] : olderFiles(stats)), ...oldDialogs];
}

type Week = Extract<HomeFacts['spend'], { ok: true }>['value'];

/**
 * The week of the live session that was used last, the reading of the Spend tile. A reading from before the last reset is the number of last week: then
 * `value` is null, and `atMs` says when it was made. A reading with no reset time cannot tell its week. Null: no reading at all.
 */
export function weekOf(snapshots: readonly StateSnapshot[], liveIds: ReadonlySet<string>, nowMs: number): { value: Week | null; atMs: number | null } | null {
  const live = snapshots.filter(({ sessionId }) => liveIds.has(sessionId));
  const { sevenDayPct: weekPct, asOfMs: atMs } = foldQuota(live);
  if (weekPct === null) return null;
  const limits = live.filter(({ cache }) => (cache?.lastUsedAt ?? null) === atMs).flatMap(({ hud }) => hud?.limits ?? []);
  const resetsAtMs = limits.find(({ kind, percentUsed }) => kind === 'seven_day' && percentUsed === weekPct)?.resetsAtMs ?? null;
  return { value: resetsAtMs !== null && resetsAtMs > nowMs ? { weekPct, resetsAtMs } : null, atMs };
}

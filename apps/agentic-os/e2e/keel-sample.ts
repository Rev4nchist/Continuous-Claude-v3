import type { Card, Snapshot } from '../src/lib/keel-model';
import type { StateSnapshot } from '@/server/sources/state-files';
export const at = Date.parse('2026-12-13T04:40:00.000Z');
type CardOverrides = Partial<Omit<Card, 'lanes'>> & { lanes?: { id: string; projectKey?: string }[] };
export function card(key: string, extra: CardOverrides = {}): Card {
  const shortId = key.padStart(8, 'e');
  return {
    id: shortId + '-0000-4111-8000-000000000000',
    shortId,
    name: 'continuous-claude/main/' + shortId.slice(0, 4),
    projectKey: 'continuous-claude',
    projectDisplayName: 'CCv3',
    sessionName: 'Builder',
    chip: 'working',
    lanes: [],
    laneId: null,
    goal: 'Review the release',
    title: null,
    goalSource: 'brief_set',
    planDone: 2,
    planTotal: 5,
    unproven: 1,
    ctxPct: 42,
    stateAgeSeconds: 17,
    liveSecondsAgo: 14,
    ...extra,
  } as Card;
}
export function ready(c: Card, ageSeconds: number, live = true) {
  return {
    sessionId: c.id,
    shortId: c.shortId,
    sessionName: c.sessionName,
    name: c.name,
    kind: 'question',
    text: 'Which option?',
    openAsks: 2,
    live,
    ageSeconds,
  };
}
export function sample(cards: Card[], requests: ReturnType<typeof ready>[] = []): Snapshot {
  return {
    cards,
    ready: requests,
    generatedAt: new Date(at).toISOString(),
    database: { ok: true, latencyMs: 2 },
    active: { sessions: cards.map((c) => ({ id: c.id })), truncated: false },
    detail: null,
    detailUnavailable: null,
    sources: ['active-sessions', 'database', 'state-files', 'lane-registry'].map((id) => ({
      id,
      status: 'ok',
      label: id,
      detail: 'read',
    })),
    seatFeed: {
      feedVersion: 2,
      seatWords: { status: 'ok', words: [] },
      bay: { status: 'ok', open: null, queue: [], queueLabel: 'Eligible lanes' },
    },
    coord: { status: 'ok', rows: [], truncated: false },
    waiting: { groups: [], total: 0 },
    decisionsOpen: null,
  } as unknown as Snapshot;
}
export function sessionState(): StateSnapshot {
  return {
    tasks: [],
    brief: {
      plan: [
        { id: 'a', text: 'Done', status: 'done' },
        { id: 'b', text: 'Read source', status: 'doing' },
        { id: 'c', text: 'Waiting for an index', status: 'blocked' },
        { id: 'd', text: 'Test', status: 'todo' },
      ],
    },
  } as unknown as StateSnapshot;
}

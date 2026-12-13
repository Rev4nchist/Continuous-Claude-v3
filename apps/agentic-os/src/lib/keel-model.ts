import type { MissionControlSnapshot, SessionCard, ReadyItem, SessionDetail } from '@/server/queries/mission-control';
import type { Session, Signal, Work } from './keel-types';

// Older desktop builds do not include the optional summary.
export type Card = SessionCard;
export type Snapshot = Pick<
  MissionControlSnapshot,
  | 'generatedAt'
  | 'active'
  | 'database'
  | 'sources'
  | 'ready'
  | 'waiting'
  | 'coord'
  | 'seatFeed'
  | 'decisionsOpen'
  | 'detail'
  | 'detailUnavailable'
> & { cards: Card[] };
export type Model = { builders: Session[]; seat?: Session; requests: Session[] };
export type Frame = {
  model: Model;
  at: number;
  rosterAt: number | null;
  stateAt: number | null;
  healthyAt: Map<string, number>;
  coverage: { roster: boolean; state: boolean };
};
export const isId = (value: string | null): value is string => value !== null && /^[0-9a-f-]{8,64}$/i.test(value);
export const endpointFor = (id: string | null) =>
  '/api/mission-control' + (isId(id) ? '?session=' + encodeURIComponent(id) : '');

export function chosen(data: Snapshot, id: string | null) {
  const detail = id && data.detail?.id === id ? data.detail : null;
  const unavailable = id && !detail && data.detailUnavailable?.id === id ? data.detailUnavailable : null;
  return { detail, unavailable };
}

function work(card: Card): Work {
  const step = card.workSummary;
  if (step && step.text && (card.chip === 'blocked' ? step.kind === 'blocked' : step.kind !== 'blocked')) {
    return { kind: step.kind === 'blocked' ? 'Blocked' : step.kind === 'doing' ? 'Doing' : 'Next', text: step.text };
  }
  if (card.goal?.trim()) return { kind: 'Goal', text: card.goal };
  if (card.title?.trim()) return { kind: 'Title', text: card.title };
  return { kind: 'Unknown', text: 'Work not reported' };
}
function signal(card: Card | undefined, request: ReadyItem | undefined): Signal {
  if (request) return 'request';
  if (card?.chip === 'waiting-on-dave') return 'waiting';
  return card?.chip ?? 'unknown';
}

function labelFor(entry: Card | ReadyItem, duplicates: ReadonlySet<string>, unique: string) {
  const name = entry.sessionName?.trim() || '';
  return !name || duplicates.has(name) ? (name || 'Unnamed') + ' #' + unique : name;
}
function requestFor(ask: ReadyItem) {
  return { text: ask.text, kind: ask.kind, count: ask.openAsks, age: ask.ageSeconds, source: 'Session request' };
}
export function projectRoster(data: Snapshot, at: number): Model {
  const cards = new Map(data.cards.map((c) => [c.id, c]));
  const asks = new Map<string, ReadyItem>();
  for (const ask of [...data.ready].sort((a, b) => b.ageSeconds - a.ageSeconds)) {
    if (!asks.has(ask.sessionId)) asks.set(ask.sessionId, ask);
  }
  const ids = [...new Set([...cards.keys(), ...asks.keys()])];
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    const label = (cards.get(id) ?? asks.get(id))?.sessionName?.trim();
    if (!label) continue;
    if (names.has(label)) duplicates.add(label);
    names.add(label);
  }
  const sessions = new Map<string, Session>();
  for (const id of ids) {
    const card = cards.get(id);
    const ask = asks.get(id);
    const entry = card ?? ask!;
    let prefix = entry.shortId;
    while (prefix.length < id.length && ids.some((other) => other !== id && other.startsWith(prefix))) {
      prefix = id.slice(0, prefix.length + 1);
    }
    const summary = card ? work(card) : { kind: 'Request' as const, text: ask!.text };
    sessions.set(id, {
      id,
      shortId: prefix,
      name: labelFor(entry, duplicates, prefix),
      project: card?.projectDisplayName || card?.projectKey || entry.name.split('/')[0] || 'Unmapped',
      lanes: card?.lanes.map((lane) => lane.id) ?? [],
      quiet: !card && ask?.live === false,
      signal: signal(card, ask),
      chip: card?.chip ?? null,
      blocked: card?.chip === 'blocked',
      request: ask ? requestFor(ask) : null,
      work: summary,
      workSource:
        summary.kind === 'Goal'
          ? card?.goalSource === 'parsed'
            ? 'Parsed goal'
            : card?.goalSource === 'lane'
              ? 'Lane goal'
              : 'Reported goal'
          : summary.kind === 'Title'
            ? 'Session title'
            : card?.workSummary?.source,
      seen: card ? at - card.liveSecondsAgo * 1000 : null,
      stateAt: card?.stateAgeSeconds == null ? null : at - card.stateAgeSeconds * 1000,
      context: card?.ctxPct ?? null,
      plan: card ? { done: card.planDone, total: card.planTotal, unproven: card.unproven } : null,
      blocker: summary.kind === 'Blocked' ? summary.text : undefined,
      current: summary.kind === 'Doing' ? summary.text : undefined,
      next: summary.kind === 'Next' ? summary.text : undefined,
    });
  }
  // The board owns the lane. A project alias or display name cannot establish Seat ownership.
  const holders = [...cards.values()].filter((c) =>
    c.lanes.some((l) => l.id === 're-program' && l.projectKey === 'continuous-claude'),
  );
  const holder = holders.length === 1 ? holders[0] : undefined;
  const seat = holder && sessions.get(holder.id);
  return {
    builders: [...cards.keys()].filter((id) => id !== seat?.id).map((id) => sessions.get(id)!),
    seat,
    requests: [...asks.keys()].map((id) => sessions.get(id)!),
  };
}

export function members(model: Model) {
  const rows = [...model.builders, ...(model.seat ? [model.seat] : []), ...model.requests];
  return new Map(rows.map((row) => [row.id, row]));
}

export function inspect(row: Session, detail: SessionDetail | null): Session {
  if (!detail || row.id !== detail.id || row.past) return row;
  const first =
    row.request &&
    detail.asks.find((a) => !a.stale && !a.answered && a.text.replace(/\s+/g, ' ') === row.request?.text);
  const next = detail.steps.find((step) => step.status === 'todo')?.text;
  const blocker = detail.steps.find((step) => step.status === 'blocked')?.text;
  const doing = detail.steps.find((step) => step.status === 'doing')?.text;
  return {
    ...row,
    project: detail.projectDisplayName || detail.projectKey || row.project,
    current: !row.blocked ? (doing ?? row.current) : undefined,
    blocker: row.blocked ? (blocker ?? row.blocker) : undefined,
    next: next ?? row.next,
    context: detail.ctxPct,
    lanes: row.lanes.length ? row.lanes : detail.laneIds,
    plan: { done: detail.planDone, total: detail.planTotal, unproven: detail.unproven },
    request:
      row.request && first
        ? {
            ...row.request,
            source: first.parsed ? 'Parsed request' : 'Session request',
            recommendation: first.recommend,
          }
        : row.request,
  };
}

export function coverage(data: Snapshot) {
  const ok = (id: string) => data.sources.some((s) => s.id === id && s.status === 'ok');
  const ids = new Set(data.cards.map((c) => c.id));
  const active = new Set(data.active.sessions.map((c) => c.id));
  const roster =
    data.database.ok &&
    ok('database') &&
    ok('active-sessions') &&
    !data.active.truncated &&
    ids.size === data.cards.length &&
    ids.size === active.size &&
    [...active].every((id) => ids.has(id));
  return { roster, state: roster && ok('state-files') };
}

const empty: Model = { builders: [], requests: [] };
export function capture(previous: Frame | null, data: Snapshot, at: number): Frame {
  const health = coverage(data);
  const healthyAt = new Map(previous?.healthyAt);
  for (const source of data.sources) if (source.status === 'ok') healthyAt.set(source.id, at);
  const frame: Frame = {
    model: previous?.model ?? empty,
    at,
    coverage: health,
    healthyAt,
    rosterAt: health.roster ? at : (previous?.rosterAt ?? null),
    stateAt: health.state ? at : (previous?.stateAt ?? null),
  };
  if (!health.roster) return frame;
  const model = projectRoster(data, at);
  const old = previous?.model ?? empty;
  const rank = new Map(old.builders.map((b, i) => [b.id, i]));
  model.builders.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  if (!health.state && previous?.stateAt != null) {
    const prior = members(old);
    const keep = (row: Session): Session => {
      const last = prior.get(row.id);
      if (!last) return row;
      return { ...last, seen: row.seen, quiet: row.quiet, lanes: row.lanes };
    };
    model.builders = model.builders.map(keep);
    if (model.seat) model.seat = keep(model.seat);
    const visible = members({ ...model, requests: [] });
    const requests = new Map(old.requests.map((r) => [r.id, visible.get(r.id) ?? { ...r, quiet: true, seen: null }]));
    for (const r of model.requests) if (!requests.has(r.id)) requests.set(r.id, r);
    model.requests = [...requests.values()].sort((a, b) => (b.request?.age ?? 0) - (a.request?.age ?? 0));
  }
  return { ...frame, model };
}

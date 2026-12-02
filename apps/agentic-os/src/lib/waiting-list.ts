/**
 * The Waiting for you list of the home page (card agentic-os-shell). A pure function: no file, no clock, no server.
 *
 * Three inputs, all plain JSON that other tools write, so each one may be missing or wrong:
 *   facts      output of scripts/pages/collect-facts.mjs. The lane asks are facts.board.asks.rows, already oldest first.
 *   notes      today-notes.json that the seat types: `open_taps` ({ text, recommendation } objects, as scripts/pages/today-render.mjs:71 reads them, or plain strings) and `asks` ({ laneId: recommendation }).
 *   decisions  the `decisions` array of the kept Finish Line criteria.json: { id, area, q, r, decided? }.
 *
 * A source that is missing gives a group with `checked: false` and no items. It never reads as "none waiting": a list that
 * says nothing waits while the source failed is the worst answer this page can give. The total counts checked groups only.
 */

export type WaitingItem = {
  id: string;
  title: string;
  /** Lane ask: the lane band (P0, P1, P2) or null. Other groups: null. */
  band: string | null;
  /** Lane ask: whole days since the ask, or null when the facts give none. Other groups: null. */
  ageDays: number | null;
  recommended?: string;
};

export type WaitingGroupId = 'lane-asks' | 'open-taps' | 'finish-decisions';

export type WaitingGroup = { id: WaitingGroupId; title: string; checked: boolean; items: WaitingItem[] };

export type WaitingList = { groups: WaitingGroup[]; total: number };

export type WaitingInputs = { facts: unknown; notes: unknown; decisions: unknown };

/** The longest title the list shows. The full text stays on the lane and the criteria file. */
const MAX_TITLE = 160;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function cut(value: string): string {
  return value.length <= MAX_TITLE ? value : `${value.slice(0, MAX_TITLE - 1)}…`;
}

/** A Map, not a plain object: a lane id named constructor, toString or __proto__ must not read an inherited value. */
function recommendations(notes: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!isRecord(notes) || !isRecord(notes.asks)) return out;
  for (const [id, rec] of Object.entries(notes.asks)) {
    const t = text(rec);
    if (t !== null) out.set(id, t);
  }
  return out;
}

function laneAsks(facts: unknown, recs: Map<string, string>): WaitingGroup {
  const group: WaitingGroup = { id: 'lane-asks', title: 'Lane asks', checked: false, items: [] };
  if (!isRecord(facts) || !isRecord(facts.board) || !isRecord(facts.board.asks) || !Array.isArray(facts.board.asks.rows)) return group;
  // The collector can write the rows while it reports the export as not ok (no exportedAt). A list built from that says "none waiting"
  // when the truth is "not known". An old but readable export keeps ok true (it sets `stale`), so it stays checked.
  const source = Array.isArray(facts.sources) ? facts.sources.find((s) => isRecord(s) && s.name === 'lane-export') : undefined;
  if (!isRecord(source) || source.ok !== true) return group;
  group.checked = true;
  for (const row of facts.board.asks.rows) {
    if (!isRecord(row)) continue;
    const id = text(row.id);
    if (id === null) continue;
    const age = row.age_days;
    group.items.push({
      id,
      title: cut(text(row.title) ?? id),
      band: text(row.band),
      ageDays: typeof age === 'number' && Number.isFinite(age) ? age : null,
      ...(recs.has(id) ? { recommended: recs.get(id) } : {}),
    });
  }
  return group;
}

function openTaps(notes: unknown): WaitingGroup {
  const group: WaitingGroup = { id: 'open-taps', title: 'Open taps the seat typed', checked: false, items: [] };
  if (!isRecord(notes) || !Array.isArray(notes.open_taps)) return group;
  group.checked = true;
  notes.open_taps.forEach((raw, i) => {
    const t = isRecord(raw) ? text(raw.text) : text(raw);
    if (t === null) return;
    const rec = isRecord(raw) ? text(raw.recommendation) : null;
    group.items.push({ id: `tap-${i + 1}`, title: cut(t), band: null, ageDays: null, ...(rec !== null ? { recommended: rec } : {}) });
  });
  return group;
}

function finishDecisions(decisions: unknown): WaitingGroup {
  const group: WaitingGroup = { id: 'finish-decisions', title: 'Finish Line decisions', checked: false, items: [] };
  if (!Array.isArray(decisions)) return group;
  group.checked = true;
  for (const row of decisions) {
    if (!isRecord(row) || row.decided === true) continue;
    const id = text(row.id);
    const q = text(row.q);
    if (id === null || q === null) continue;
    const r = text(row.r);
    group.items.push({ id, title: cut(q), band: null, ageDays: null, ...(r !== null ? { recommended: r } : {}) });
  }
  return group;
}

export function buildWaitingList(input: WaitingInputs): WaitingList {
  const groups = [laneAsks(input.facts, recommendations(input.notes)), openTaps(input.notes), finishDecisions(input.decisions)];
  return { groups, total: groups.reduce((n, g) => (g.checked ? n + g.items.length : n), 0) };
}

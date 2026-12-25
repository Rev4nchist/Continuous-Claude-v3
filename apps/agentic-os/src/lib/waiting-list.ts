/**
 * The Waiting for you list of the home page (card agentic-os-shell). A pure function: no file, no clock, no server.
 *
 * Three inputs, all plain JSON that other tools write, so each one may be missing or wrong:
 *   facts      output of scripts/pages/collect-facts.mjs. The lane asks are facts.board.asks.rows, already oldest first.
 *   notes      today-notes.json that the seat types, saved by scripts/pages/save-notes.mjs with a `day` (read only when it is the day of the facts): `open_taps` ({ text, recommendation } objects, as scripts/pages/today-render.mjs:71 reads them, or plain strings; an object may also hold id, kind, when, condition and until, see WaitingItem) and `asks` ({ laneId: recommendation }). The `decisions` map of the notes ({ laneId: { action } }) marks answered asks: see answeredAsks.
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
  /** The whole text. Only there when `title` was cut. */
  full?: string;
  // The next four stand only on an open tap, and only when the seat typed them (card app-home-page). A row without them is a to do for later.
  kind?: 'question' | 'todo';
  when?: 'now' | 'later';
  /** The condition in words, for example "after the last run of today". */
  condition?: string;
  /** Epoch milliseconds. Never typed: save-notes.mjs makes it from a length, with its own clock. */
  until?: number;
};

export type WaitingGroupId = 'lane-asks' | 'open-taps' | 'finish-decisions';

export type WaitingGroup = {
  id: WaitingGroupId; title: string; checked: boolean; items: WaitingItem[];
  /**
   * Only on `open-taps`: the rows of notes from an earlier day than the facts, with that day ("2026-12-24"). They are no rows of today: `checked` stays
   * false, and nothing counts them. Home shows them as old marks (card app-home-page).
   */
  older?: { day: string; items: WaitingItem[] } | null;
};

export type WaitingList = { groups: WaitingGroup[]; total: number };

export type WaitingInputs = { facts: unknown; notes: unknown; decisions: unknown };

/** The longest title the list shows. The full text stays on the lane and the criteria file. */
const MAX_TITLE = 160;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

function cut(value: string): string {
  return value.length <= MAX_TITLE ? value : `${value.slice(0, MAX_TITLE - 1)}…`;
}

/** The title of a row, with the whole text beside it when the title is only its start. */
const titled = (value: string): Pick<WaitingItem, 'title' | 'full'> => ({ title: cut(value), ...(value.length > MAX_TITLE ? { full: value } : {}) });

/**
 * 8 hex characters for a text, the same for the same words: FNV-1a over the text with its white space joined. It names a row that has no id of its
 * own, so that the row keeps its id when the list around it changes. It is no secret: hash a masked text when the text can hold a listed id.
 */
export function textHash(value: string): string {
  let hash = 0x811c9dc5;
  const joined = value.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < joined.length; i += 1) {
    const unit = joined.charCodeAt(i);
    for (const byte of [unit & 0xff, unit >> 8]) hash = Math.imul(hash ^ byte, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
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

/** The whole days from the day of the notes to the day of the facts, or null when either day is missing or is no date. */
function daysSinceNotes(facts: Record<string, unknown>, notes: Record<string, unknown>): number | null {
  const of = isRecord(facts.day) ? facts.day.date : null;
  if (typeof of !== 'string' || typeof notes.day !== 'string' || !DAY.test(of) || !DAY.test(notes.day)) return null;
  const days = (Date.parse(`${of}T00:00:00Z`) - Date.parse(`${notes.day}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(days) ? Math.round(days) : null;
}

/**
 * The lane ids of the asks that the notes answer. Only an entry of the notes' own `decisions` map with action "none" answers one, as
 * decideModel of scripts/pages/today-render.mjs. A mark is keyed by the lane id, so it must not hide a new question on that lane: notes
 * of the day of the facts hide the ask, older notes only an ask whose age_days is above the day difference, later or undated notes none.
 * The home list and the Stuck line (day-readers.ts) both use this, so the two blocks agree. A Set, so no lane id reads an inherited value.
 */
export function answeredAsks(facts: unknown, notes: unknown): Set<string> {
  const out = new Set<string>();
  if (!isRecord(facts) || !isRecord(notes) || !isRecord(notes.decisions)) return out;
  if (!isRecord(facts.board) || !isRecord(facts.board.asks) || !Array.isArray(facts.board.asks.rows)) return out;
  const since = daysSinceNotes(facts, notes);
  if (since === null || since < 0) return out;
  const marked = new Set(Object.entries(notes.decisions).filter(([, mark]) => isRecord(mark) && mark.action === 'none').map(([id]) => id));
  for (const row of facts.board.asks.rows) {
    const id = isRecord(row) ? text(row.id) : null;
    if (!isRecord(row) || id === null || !marked.has(id)) continue;
    if (since === 0 || (typeof row.age_days === 'number' && row.age_days > since)) out.add(id);
  }
  return out;
}

function laneAsks(facts: unknown, recs: Map<string, string>, answered: Set<string>): WaitingGroup {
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
    if (id === null || answered.has(id)) continue;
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

/** An id that the seat may type: "land:1201", "todo:defender". The same form as TAP_ID of scripts/pages/today-render.mjs, which refuses any other at the save. */
const TAP_ID = /^[A-Za-z][A-Za-z0-9-]{0,39}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,79})?$/;

/** The typed fields of one open tap. A value that is not one of the known words is left out, and the row still shows. */
function tapFields(raw: Record<string, unknown>): Partial<WaitingItem> {
  const rec = text(raw.recommendation);
  const condition = text(raw.condition);
  return {
    ...(rec !== null ? { recommended: rec } : {}),
    ...(raw.kind === 'question' || raw.kind === 'todo' ? { kind: raw.kind } : {}),
    ...(raw.when === 'now' || raw.when === 'later' ? { when: raw.when } : {}),
    ...(condition !== null ? { condition } : {}),
    ...(typeof raw.until === 'number' && Number.isFinite(raw.until) ? { until: raw.until } : {}),
  };
}

/**
 * The rows that the seat typed, or null when the notes hold no list. The id of a row never comes from its place: the typed one, else a hash of the text. Two
 * rows with one id both stay: the page needs two keys.
 */
function tapRows(notes: unknown): WaitingItem[] | null {
  if (!isRecord(notes) || !Array.isArray(notes.open_taps)) return null;
  const items: WaitingItem[] = [];
  const taken = new Set<string>();
  for (const raw of notes.open_taps) {
    const row: Record<string, unknown> = isRecord(raw) ? raw : { text: raw };
    const t = text(row.text);
    if (t === null) continue;
    const base = typeof row.id === 'string' && TAP_ID.test(row.id) ? row.id : `typed:${textHash(t)}`;
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}:${n}`;
    taken.add(id);
    items.push({ id, ...titled(t), band: null, ageDays: null, ...tapFields(row) });
  }
  return items;
}

/** The rows of notes from an earlier day than the facts. Notes of a later day or with no day are not read, and without the day of the facts nobody knows. */
function olderTaps({ facts, notes }: WaitingInputs): WaitingGroup['older'] {
  if (!isRecord(facts) || !isRecord(notes)) return null;
  const items = tapRows(notes);
  return items !== null && typeof notes.day === 'string' && (daysSinceNotes(facts, notes) ?? 0) > 0 ? { day: notes.day, items } : null;
}

function openTaps(notes: unknown, older: WaitingGroup['older']): WaitingGroup {
  const items = tapRows(notes);
  return { id: 'open-taps', title: 'Open taps the seat typed', checked: items !== null, items: items ?? [], older };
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
    group.items.push({ id, ...titled(q), band: null, ageDays: null, ...(r !== null ? { recommended: r } : {}) });
  }
  return group;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The notes when they are of the day of the facts, else null (card pages-today-notes-file). scripts/pages/save-notes.mjs stamps `day` from
 * facts.day.date. Notes with no day, another day, or facts that give no day to compare read as "not checked": yesterday's open taps must
 * never read as today's, and nothing proves the day while the facts are missing.
 */
function notesOfFactsDay(facts: unknown, notes: unknown): unknown {
  if (!isRecord(notes) || !isRecord(facts) || !isRecord(facts.day)) return null;
  const factsDay = facts.day.date;
  return typeof factsDay === 'string' && DAY.test(factsDay) && notes.day === factsDay ? notes : null;
}

export function buildWaitingList(input: WaitingInputs): WaitingList {
  const notes = notesOfFactsDay(input.facts, input.notes);
  // The marks have their own rule (answeredAsks), so they read the notes as typed, not only the notes of the facts day.
  const groups = [laneAsks(input.facts, recommendations(notes), answeredAsks(input.facts, input.notes)), openTaps(notes, olderTaps(input)), finishDecisions(input.decisions)];
  return { groups, total: groups.reduce((n, g) => (g.checked ? n + g.items.length : n), 0) };
}

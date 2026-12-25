import { expect, test } from '@playwright/test';

import { buildDayReaders } from '../src/lib/day-readers';
import { buildWaitingList, textHash } from '../src/lib/waiting-list';

/**
 * Card agentic-os-shell: the Waiting for you list of the home page. Pure function, no server, no database.
 *
 * The three inputs are plain JSON that other tools write, so each can be missing or wrong:
 *   facts      the output of scripts/pages/collect-facts.mjs (facts.board.asks.rows are the lane asks, oldest first)
 *   notes      today-notes.json that the seat types (open_taps: { text, recommendation } objects as scripts/pages/today-render.mjs:71 reads them,
 *              or plain strings; asks: {laneId: recommendation})
 *   decisions  the `decisions` array of the Finish Line criteria.json ({id, area, q, r, decided})
 *
 * Ways the unit can fail (one test each):
 *   1 a lane ask is dropped, reordered or loses its age and band
 *   2 a missing facts file reads as "no asks" instead of "not checked"
 *   3 a facts file without a lane export hides the taps and decisions that do not need it
 *   4 an open tap or a recommendation from the notes is lost
 *   5 a decision that was already made is listed as waiting
 *   6 the total counts a group that was not checked, or misses one that was
 *   7 a malformed row throws or shows an empty line
 *   8 a very long title breaks the line layout
 *   9 an unhealthy lane export (rows present, source not ok or missing) reads as "none waiting"
 *   10 an open tap in the real object shape is dropped while the group reads as checked
 *   11 a lane id named like an Object member (constructor, toString, __proto__) gets an inherited value as its recommendation
 * Card app-home-page, the fields of an open tap:
 *   T1 the hash of a text changes with its line breaks, or is no 8 hex characters
 *   T2 a field that the list does not know hides the row, or goes out as if it were known
 *   T3 two rows with one id become one row on the page (a key that stands twice)
 *   T4 a text over the title length is lost behind the cut
 */

const ASK = (id: string, age: number, band: string | null = 'P2') => ({ id, title: `Title of ${id}`, band, age_days: age });

/** The source rows of collect-facts.mjs: the lane asks are read only when the lane-export source is ok. */
const LANE_EXPORT_OK = [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }];

const FACTS = {
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: { asks: { count: 3, rows: [ASK('old-card', 29), ASK('mid-card', 12, null), ASK('new-card', 1, 'P1')] } },
  sources: LANE_EXPORT_OK,
};

/** The real shape of today-notes.json: an open tap is { text, recommendation } (scripts/pages/today-render.mjs:71). */
const NOTES = {
  open_taps: [{ text: 'Land PR 871 after CI and the seat word.', recommendation: 'Land it when the builder asks.' }],
  asks: { 'old-card': 'Park it for one more week.' },
};

/** Card pages-today-notes-file: the notes count only when their `day` is the day of the facts (rows 12 to 15). */
const TODAY = '2026-12-02';
const FACTS_TODAY = { ...FACTS, day: { date: TODAY, why: 'today' } };
const NOTES_TODAY = { ...NOTES, day: TODAY };

const DECISIONS = [
  { id: 'review-0', area: 'review', q: 'Scope of the finish line.', r: 'Keep CodeRabbit at CRITICAL.', decided: true },
  { id: 'review-1', area: 'review', q: 'Add READY-from-engine?', r: 'Yes, flip card P2.' },
  { id: 'aos-0', area: 'aos', q: 'Start the cockpit at logon?', r: 'Yes.', decided: false },
];

const tapRows = (open_taps: unknown[]) => buildWaitingList({ facts: FACTS_TODAY, notes: { day: TODAY, open_taps }, decisions: null }).groups[1].items;

test('T1 the hash of a text is 8 hex characters, and only its words count', () => {
  expect(textHash('Start the drive copy')).toMatch(/^[0-9a-f]{8}$/);
  expect(textHash('  Start the\n drive\tcopy ')).toBe(textHash('Start the drive copy'));
  expect(new Set(['', 'a', 'b', 'ab', 'ba', 'é', 'Ω', 'Start the drive copy.'].map(textHash)).size).toBe(8);
});

test('T2 a bad field is left out and its row stays', () => {
  const [bad, good] = tapRows([
    { text: 'One', id: 'has a space', kind: 'merge', when: 'soon', condition: 4, until: '2026-12-02T10:00:00Z' },
    { text: 'Two', id: 'land:1201', kind: 'question', when: 'now', condition: 'on GO', until: 1_796_000_000_000 },
  ]);
  expect(bad).toEqual({ id: `typed:${textHash('One')}`, title: 'One', band: null, ageDays: null });
  expect(good).toMatchObject({ id: 'land:1201', kind: 'question', when: 'now', condition: 'on GO', until: 1_796_000_000_000 });
});

test('T3 two rows with one id are two rows with two keys', () => {
  const ids = tapRows([{ text: 'Same' }, { text: 'Same' }, { text: 'A', id: 'todo:x' }, { text: 'B', id: 'todo:x' }]).map((row) => row.id);
  expect(ids).toEqual([`typed:${textHash('Same')}`, `typed:${textHash('Same')}:2`, 'todo:x', 'todo:x:2']);
});

test('T4 a cut title has the whole text beside it', () => {
  const long = 'word '.repeat(60).trim();
  const [cut, short] = tapRows([{ text: long }, { text: 'Short' }]);
  expect([cut.title.length, cut.full, short.full]).toEqual([160, long, undefined]);
});

test('1 lane asks keep their order, age and band', () => {
  const list = buildWaitingList({ facts: FACTS, notes: null, decisions: null });
  const lane = list.groups.find((g) => g.id === 'lane-asks');
  expect(lane?.checked).toBe(true);
  expect(lane?.items.map((i) => i.id)).toEqual(['old-card', 'mid-card', 'new-card']);
  expect(lane?.items[0]).toMatchObject({ title: 'Title of old-card', band: 'P2', ageDays: 29 });
  expect(lane?.items[1].band).toBeNull();
});

test('2 a missing facts file is "not checked", never an empty list', () => {
  const list = buildWaitingList({ facts: null, notes: NOTES, decisions: DECISIONS });
  const lane = list.groups.find((g) => g.id === 'lane-asks');
  expect(lane?.checked).toBe(false);
  expect(lane?.items).toEqual([]);
});

test('3 facts without a lane export leave the other groups alone', () => {
  const list = buildWaitingList({ facts: { asof: FACTS.asof, day: FACTS_TODAY.day }, notes: NOTES_TODAY, decisions: DECISIONS });
  expect(list.groups.find((g) => g.id === 'lane-asks')?.checked).toBe(false);
  expect(list.groups.find((g) => g.id === 'open-taps')?.items).toHaveLength(1);
  expect(list.groups.find((g) => g.id === 'finish-decisions')?.items).toHaveLength(2);
});

test('4 open taps and recommendations come from the notes', () => {
  const list = buildWaitingList({ facts: FACTS_TODAY, notes: NOTES_TODAY, decisions: null });
  expect(list.groups.find((g) => g.id === 'open-taps')?.items[0]).toMatchObject({
    title: 'Land PR 871 after CI and the seat word.',
    recommended: 'Land it when the builder asks.',
  });
  expect(list.groups.find((g) => g.id === 'lane-asks')?.items[0].recommended).toBe('Park it for one more week.');
  expect(list.groups.find((g) => g.id === 'lane-asks')?.items[1].recommended).toBeUndefined();
});

test('5 a decision that was made is not listed', () => {
  const list = buildWaitingList({ facts: FACTS, notes: NOTES, decisions: DECISIONS });
  const dec = list.groups.find((g) => g.id === 'finish-decisions');
  expect(dec?.items.map((i) => i.id)).toEqual(['review-1', 'aos-0']);
  expect(dec?.items[0]).toMatchObject({ title: 'Add READY-from-engine?', recommended: 'Yes, flip card P2.' });
});

test('6 the total counts only what was checked', () => {
  expect(buildWaitingList({ facts: FACTS_TODAY, notes: NOTES_TODAY, decisions: DECISIONS }).total).toBe(3 + 1 + 2);
  // no facts: the lane asks are not checked, and nothing proves the day of the notes, so the open taps are not checked either (ruling (b))
  expect(buildWaitingList({ facts: null, notes: NOTES_TODAY, decisions: DECISIONS }).total).toBe(2);
  expect(buildWaitingList({ facts: null, notes: null, decisions: null }).total).toBe(0);
  expect(buildWaitingList({ facts: null, notes: null, decisions: null }).groups.every((g) => !g.checked)).toBe(true);
});

test('7 a malformed row is skipped and nothing throws', () => {
  const bad = {
    day: FACTS_TODAY.day,
    board: { asks: { rows: [null, 5, { title: 'no id' }, ASK('good', 3), { id: 'no-age', title: 'x' }] } },
    sources: LANE_EXPORT_OK,
  };
  const list = buildWaitingList({
    facts: bad,
    notes: { day: TODAY, open_taps: ['ok', 7, '', null] },
    decisions: [{ id: 'd1' }, null, { id: 'd2', q: 'Real question?', r: 'Yes.' }],
  });
  expect(list.groups.find((g) => g.id === 'lane-asks')?.items.map((i) => i.id)).toEqual(['good', 'no-age']);
  expect(list.groups.find((g) => g.id === 'lane-asks')?.items[1].ageDays).toBeNull();
  expect(list.groups.find((g) => g.id === 'open-taps')?.items.map((i) => i.title)).toEqual(['ok']);
  expect(list.groups.find((g) => g.id === 'finish-decisions')?.items.map((i) => i.id)).toEqual(['d2']);
  expect(() => buildWaitingList({ facts: 'text', notes: 3, decisions: {} })).not.toThrow();
});

test('8 a very long title is cut with an ellipsis', () => {
  const long = 'x'.repeat(400);
  const list = buildWaitingList({
    facts: { board: { asks: { rows: [{ id: 'long', title: long, band: null, age_days: 1 }] } }, sources: LANE_EXPORT_OK },
    notes: null,
    decisions: null,
  });
  const title = list.groups[0].items[0].title;
  expect(title.length).toBeLessThanOrEqual(160);
  expect(title.endsWith('…')).toBe(true);
});

test('9 the lane asks are checked only when the lane-export source is ok', () => {
  const rows = [ASK('a-card', 5)];
  const lane = (facts: unknown) => buildWaitingList({ facts, notes: null, decisions: null }).groups.find((g) => g.id === 'lane-asks');
  // rows are present but the collector reported the export as not ok (no exportedAt): not checked, and no item is shown
  const broken = lane({ board: { asks: { rows } }, sources: [{ name: 'lane-export', ok: false, read_at: null }] });
  expect(broken?.checked).toBe(false);
  expect(broken?.items).toEqual([]);
  // no source row at all, or a source list without the lane export: the health is not known
  expect(lane({ board: { asks: { rows } } })?.checked).toBe(false);
  expect(lane({ board: { asks: { rows } }, sources: [{ name: 'git', ok: true, read_at: null }] })?.checked).toBe(false);
  // a healthy export with no ask is checked and empty; an old but readable export stays checked (the collector keeps ok true and sets stale)
  expect(lane({ board: { asks: { rows: [] } }, sources: LANE_EXPORT_OK })).toMatchObject({ checked: true, items: [] });
  expect(lane({ board: { asks: { rows } }, sources: [{ name: 'lane-export', ok: true, stale: true, read_at: null }] })?.checked).toBe(true);
});

test('10 an open tap is read as { text, recommendation }, and a plain string still works', () => {
  const taps = (open_taps: unknown) =>
    buildWaitingList({ facts: { day: FACTS_TODAY.day }, notes: { day: TODAY, open_taps }, decisions: null }).groups.find((g) => g.id === 'open-taps');
  const mixed = taps([{ text: 'Object tap', recommendation: 'Do it.' }, { text: 'Object tap, no recommendation' }, 'String tap']);
  expect(mixed?.checked).toBe(true);
  expect(mixed?.items.map((i) => i.title)).toEqual(['Object tap', 'Object tap, no recommendation', 'String tap']);
  expect(mixed?.items[0].recommended).toBe('Do it.');
  expect(mixed?.items[1].recommended).toBeUndefined();
  expect(mixed?.items[2].recommended).toBeUndefined();
  // an object with no usable text, and an empty recommendation, add nothing
  const odd = taps([{}, { text: '' }, { text: 7 }, { recommendation: 'orphan' }, { text: 'Kept', recommendation: '' }]);
  expect(odd?.items.map((i) => i.title)).toEqual(['Kept']);
  expect(odd?.items[0].recommended).toBeUndefined();
  // the total counts the object taps
  expect(buildWaitingList({ facts: { day: FACTS_TODAY.day }, notes: { day: TODAY, open_taps: [{ text: 'One' }, { text: 'Two' }] }, decisions: null }).total).toBe(2);
});

test('11 a lane id named like an Object member gets no inherited recommendation', () => {
  const ids = ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf'];
  const facts = {
    day: FACTS_TODAY.day,
    board: { asks: { rows: ids.map((id) => ASK(id, 3)) } },
    sources: LANE_EXPORT_OK,
  };
  // no own recommendation for any of them: none may appear, and every value that does appear must be a string
  const none = buildWaitingList({ facts, notes: { day: TODAY, open_taps: [], asks: {} }, decisions: null }).groups[0];
  expect(none.items.map((i) => i.id)).toEqual(ids);
  for (const item of none.items) expect(item.recommended, `${item.id} got an inherited value`).toBeUndefined();
  // an own recommendation under such an id is honoured (JSON.parse makes __proto__ an own key)
  const notes = JSON.parse(`{"day": "${TODAY}", "asks": {"constructor": "Own rec for constructor.", "__proto__": "Own rec for proto."}}`);
  const own = buildWaitingList({ facts, notes, decisions: null }).groups[0];
  expect(own.items.find((i) => i.id === 'constructor')?.recommended).toBe('Own rec for constructor.');
  expect(own.items.find((i) => i.id === '__proto__')?.recommended).toBe('Own rec for proto.');
  expect(own.items.find((i) => i.id === 'toString')?.recommended).toBeUndefined();
  // every recommended value in the output is a string
  for (const item of own.items) if (item.recommended !== undefined) expect(typeof item.recommended).toBe('string');
});

/*
 * Card pages-today-notes-file, ruling (b): save-notes stamps the notes with `day` (facts.day.date of the /pages-update run).
 * The home reads the notes as current only when that day equals the day of the facts it shows, so old taps never read as today's.
 * Ways it can fail:
 *   12 notes of the same day are not shown (the rule rejects too much)
 *   13 notes of another day still show their taps, or still put their recommendations on today's lane asks
 *   14 notes with no day, or a day that is not a date, still show
 *   15 notes are read as current while the facts are missing or have no day: nothing proves the day
 */
const DAY_FACTS = FACTS_TODAY;
const dayNotes = (day: unknown) => ({ ...NOTES, day });
const tapsOf = (facts: unknown, notes: unknown) => buildWaitingList({ facts, notes, decisions: null });

test('12 notes of the same day show their taps and their recommendations', () => {
  const list = tapsOf(DAY_FACTS, dayNotes('2026-12-02'));
  expect(list.groups.find((g) => g.id === 'open-taps')).toMatchObject({ checked: true });
  expect(list.groups.find((g) => g.id === 'open-taps')?.items).toHaveLength(1);
  expect(list.groups.find((g) => g.id === 'lane-asks')?.items[0].recommended).toBe('Park it for one more week.');
});

test('13 notes of another day read as not checked, and add no recommendation to a lane ask', () => {
  for (const old of ['2026-12-01', '2026-11-30', '2026-12-03']) {
    const list = tapsOf(DAY_FACTS, dayNotes(old));
    const taps = list.groups.find((g) => g.id === 'open-taps');
    expect(taps?.checked, `notes of ${old}`).toBe(false);
    expect(taps?.items).toEqual([]);
    const lane = list.groups.find((g) => g.id === 'lane-asks');
    expect(lane?.checked).toBe(true);
    expect(lane?.items.every((i) => i.recommended === undefined), `notes of ${old} put a recommendation on a lane ask`).toBe(true);
  }
});

test('14 notes with no day, or a day that is not a date, read as not checked', () => {
  for (const day of [undefined, null, '', 'today', 20261202, '2026-12-02T00:00:00Z', ['2026-12-02']]) {
    const taps = tapsOf(DAY_FACTS, dayNotes(day)).groups.find((g) => g.id === 'open-taps');
    expect(taps?.checked, `day ${JSON.stringify(day)}`).toBe(false);
    expect(taps?.items).toEqual([]);
  }
});

test('15 notes are not read as current while the facts are missing or carry no day', () => {
  for (const facts of [null, { ...FACTS }, { ...FACTS, day: {} }, { ...FACTS, day: { date: 'x' } }, 'text']) {
    const taps = tapsOf(facts, dayNotes('2026-12-02')).groups.find((g) => g.id === 'open-taps');
    expect(taps?.checked, JSON.stringify(facts)?.slice(0, 40)).toBe(false);
  }
});

/*
 * Card app-home-equals-today, part 5 (seat rulings 12-24): the notes' `decisions` map hides an answered ask; only action "none" does.
 * A mark is keyed by the lane id, so a new question on the same lane must not be hidden by an older mark: notes of the day of the facts
 * hide it, and older notes hide it only when the ask is surely older than them (age_days above the day difference). One rule for the
 * list and for the Stuck line. The map is the notes' own, never the Finish Line list.
 * Ways it can fail:
 *   16 an answered ask stays listed and counted, or an ask with another mark or no entry is lost
 *   17 older notes hide a question asked after them, or bring back an older answered one
 *   18 notes of a later day, or a day that is missing, hide an ask
 *   19 a lane id named like an Object member is hidden by an inherited value
 */
const laneIds = (list: ReturnType<typeof buildWaitingList>) => list.groups.find((g) => g.id === 'lane-asks')?.items.map((i) => i.id);
const marks = (decisions: unknown) => ({ ...NOTES_TODAY, decisions });

test('16 an ask that the notes mark "none" is not listed or counted; another mark or no entry keeps it', () => {
  const all = buildWaitingList({ facts: FACTS_TODAY, notes: NOTES_TODAY, decisions: DECISIONS });
  const list = buildWaitingList({ facts: FACTS_TODAY, notes: marks({ 'old-card': { action: 'none' }, 'mid-card': { action: 'decide' } }), decisions: DECISIONS });
  expect(laneIds(list)).toEqual(['mid-card', 'new-card']);
  expect(list.total).toBe(all.total - 1);
  expect(list.groups.find((g) => g.id === 'finish-decisions')?.items).toHaveLength(2);
  for (const odd of [null, 'none', [], { 'old-card': 'none' }, { 'old-card': null }, { 'old-card': {} }]) {
    expect(laneIds(tapsOf(FACTS_TODAY, marks(odd))), JSON.stringify(odd)).toEqual(['old-card', 'mid-card', 'new-card']);
  }
});

const AGED = [ASK('age-30', 30), ASK('age-3', 3), ASK('age-1', 1), ASK('age-0', 0)];
const AGED_FACTS = { day: FACTS_TODAY.day, board: { asks: { rows: AGED } }, stuck: [{ kind: 'asks-over-limit', n: 1 }], sources: LANE_EXPORT_OK };
const allMarked = (day: unknown) => ({ day, decisions: Object.fromEntries(AGED.map((a) => [a.id, { action: 'none' }])) });
const stuckOf = (notes: unknown) => buildDayReaders(AGED_FACTS, notes).stuck.items.map((i) => i.n);

test('17 older notes hide only an ask that is older than them, in the list and in the Stuck line', () => {
  // Yesterday's notes: the asks of 0 and 1 days can be new questions, so they stay.
  expect(laneIds(tapsOf(AGED_FACTS, allMarked('2026-12-01')))).toEqual(['age-1', 'age-0']);
  expect(stuckOf(allMarked('2026-12-01'))).toEqual([]);
  // Notes of five days ago keep hiding the ask of 30 days and no longer hide the one of 3 days.
  expect(laneIds(tapsOf(AGED_FACTS, allMarked('2026-11-27')))).toEqual(['age-3', 'age-1', 'age-0']);
  expect(stuckOf(allMarked('2026-11-27'))).toEqual([]);
  // The same day hides all four.
  expect(laneIds(tapsOf(AGED_FACTS, allMarked(TODAY)))).toEqual([]);
});

test('18 notes of a later day, or a day that is missing, hide nothing', () => {
  const all = AGED.map((a) => a.id);
  for (const day of ['2026-12-03', undefined, null, '', 'today', 20261202]) {
    expect(laneIds(tapsOf(AGED_FACTS, allMarked(day))), `notes day ${JSON.stringify(day)}`).toEqual(all);
    expect(stuckOf(allMarked(day)), `notes day ${JSON.stringify(day)}`).toEqual([1]);
  }
  expect(laneIds(tapsOf({ ...AGED_FACTS, day: undefined }, allMarked(TODAY)))).toEqual(all);
});

test('19 a lane id named like an Object member is hidden only by its own entry', () => {
  const ids = ['constructor', 'toString', '__proto__'];
  const facts = { day: FACTS_TODAY.day, board: { asks: { rows: ids.map((id) => ASK(id, 3)) } }, sources: LANE_EXPORT_OK };
  expect(laneIds(tapsOf(facts, marks({})))).toEqual(ids);
  const own = JSON.parse(`{"day": "${TODAY}", "decisions": {"constructor": {"action": "none"}, "__proto__": {"action": "none"}}}`);
  expect(laneIds(tapsOf(facts, own))).toEqual(['toString']);
});

/*
 * Card app-home-page, test 13: a typed row may carry id, kind, when, condition and until. The Home list needs them; the old form stays good.
 * Ways it can fail:
 *   20 a row of the old form (text and recommendation only) is dropped or gets an id from its place; a new field is lost, or a value that the app does not know goes on
 */
test('20 a typed row of the old form still shows, and the new fields of a row are kept', () => {
  // Breaks when the reader asks for the new fields, when it copies only text and recommendation, or when the id is tap-1.
  const until = Date.parse('2026-12-02T21:30:00.000Z');
  const rows = buildWaitingList({
    facts: FACTS_TODAY, decisions: null,
    notes: { day: TODAY, open_taps: [
      { text: 'Pick the color of the chart', recommendation: 'Blue' },
      { text: 'Pick the review of the chart card', recommendation: 'Free review', id: 'review:23', kind: 'question', when: 'now', condition: 'after the tests are green', until },
      { text: 'Read the plan', kind: 'maybe', when: 'some day' },
    ] },
  }).groups.find((g) => g.id === 'open-taps');
  expect(rows).toMatchObject({ checked: true });
  const items = rows?.items ?? [];
  expect(items.map((i) => [i.title, i.recommended])).toEqual([['Pick the color of the chart', 'Blue'], ['Pick the review of the chart card', 'Free review'], ['Read the plan', undefined]]);
  expect(items[0].id).toMatch(/^typed:[0-9a-f]{8}$/);
  expect(items[1]).toMatchObject({ id: 'review:23', kind: 'question', when: 'now', condition: 'after the tests are green' });
  // The contract names the field and not its form: a number of milliseconds or ISO text gives the same time.
  const saved = (items[1] as { until?: number | string }).until;
  expect(typeof saved === 'string' ? Date.parse(saved) : saved).toBe(until);
  // A word that is not on the list of the contract is no kind, and the row stays.
  const odd = items[2] as { kind?: unknown; when?: unknown };
  expect([odd.kind ?? null, odd.when ?? null]).toEqual([null, null]);
});

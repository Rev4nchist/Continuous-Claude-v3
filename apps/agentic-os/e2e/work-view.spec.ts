import { expect, test } from '@playwright/test';

import { compileProjectRules } from '../src/lib/work-cards';
import { bandWords, buildWorkCards, groupByProject, groupByState, type WorkColumnInput } from '../src/lib/work-view';

/**
 * Pure checks of the Work tab data (card aos-tracker, step aos-tracker-a). Lane rows (as the Board read returns them, one column for each
 * state) become cards that say what the lane is for, which project it belongs to and where it stands, in plain words. Each test names the
 * source change that breaks it.
 */

const RULES = compileProjectRules({
  projects: [
    { key: 'guards', name: 'Guards and security', idRe: '^guard-' },
    { key: 'review', name: 'Review engine', idRe: '^re-' },
  ],
});

const lane = (id: string, over: Partial<WorkColumnInput['lanes'][number]> = {}): WorkColumnInput['lanes'][number] => ({
  id,
  title: `Title of ${id}`,
  track: null,
  band: null,
  owner: null,
  waitsOn: [],
  waitsOnMore: 0,
  ...over,
});

const COLUMNS: WorkColumnInput[] = [
  { state: 'backlog', lanes: [lane('re-a', { band: 'P1' }), lane('other-1')] },
  { state: 'ready', lanes: [lane('guard-a', { band: 'P0' })] },
  { state: 'active', lanes: [lane('re-b', { owner: 'live', band: 'P0' }), lane('guard-b', { owner: 'quiet' })] },
  { state: 'blocked', lanes: [lane('re-c', { waitsOn: ['re-b'] })] },
  { state: 'review', lanes: [] },
  { state: 'done', lanes: [lane('guard-z')] },
];

test.describe('buildWorkCards', () => {
  // Breaks when a card loses the state of the column it came from.
  test('W1 every card carries its state in plain words and the project of its rule', () => {
    const cards = buildWorkCards(COLUMNS, RULES, null);
    const byId = new Map(cards.map((c) => [c.id, c]));
    expect(byId.get('guard-a')).toMatchObject({ state: 'ready', stateWords: 'Ready to start', project: { key: 'guards', name: 'Guards and security' } });
    expect(byId.get('re-b')).toMatchObject({ state: 'active', stateWords: 'In progress', project: { key: 'review' } });
    expect(byId.get('other-1')).toMatchObject({ project: { key: null, name: 'No project' } });
  });

  // Breaks when the plain line is looked up by the title or never passed on.
  test('W2 a stored plain line reaches the card; no line shows "No plain line yet"', () => {
    const cards = buildWorkCards(COLUMNS, RULES, new Map([['re-a', 'Finish the review engine backfill.']]));
    expect(cards.find((c) => c.id === 're-a')).toMatchObject({ line: 'Finish the review engine backfill.', hasPlainLine: true });
    expect(cards.find((c) => c.id === 'other-1')).toMatchObject({ line: 'No plain line yet', hasPlainLine: false });
  });

  // Breaks when the card order changes: the Board read already sorts by band and rank, and a card keeps that order inside its column.
  test('W3 the order of the cards is the order of the columns, then the order of the lanes', () => {
    expect(buildWorkCards(COLUMNS, RULES, null).map((c) => c.id)).toEqual(['re-a', 'other-1', 'guard-a', 're-b', 'guard-b', 're-c', 'guard-z']);
  });

  // Breaks when a held lane shows the session id or the holder name: the front shows only a plain word.
  test('W4 the holder shows as a plain word: working now, quiet, or ended; no holder shows nothing', () => {
    const cards = buildWorkCards(COLUMNS, RULES, null);
    expect(cards.find((c) => c.id === 're-b')?.holderWords).toBe('Someone is working on it');
    expect(cards.find((c) => c.id === 'guard-b')?.holderWords).toBe('Held, quiet for a while');
    expect(cards.find((c) => c.id === 're-a')?.holderWords).toBeNull();
  });

  // Breaks when the wait is shown as a count only or the ids are dropped: the card says what it waits on.
  test('W5 a lane that waits on others says so, with the ids and the count', () => {
    const c = buildWorkCards(COLUMNS, RULES, null).find((x) => x.id === 're-c');
    expect(c?.waitsWords).toBe('Waits on re-b');
    const many = lane('w', { waitsOn: ['a', 'b'], waitsOnMore: 3 });
    expect(buildWorkCards([{ state: 'blocked', lanes: [many] }], RULES, null)[0]?.waitsWords).toBe('Waits on a, b and 3 more');
  });

  // Breaks when an unknown column state is dropped without a trace: the card would vanish.
  test('W6 a column state that is not known still shows its cards as "Not started"', () => {
    const cards = buildWorkCards([{ state: 'weird' as never, lanes: [lane('x')] }], RULES, null);
    expect(cards[0]?.stateWords).toBe('Not started');
  });
});

test.describe('bandWords', () => {
  // Breaks when the band keeps its code (P0, P1, P2), which Dave does not read at a glance.
  test('B1 P0 this week, P1 next, P2 later, no band is "Not sorted"', () => {
    expect(bandWords('P0')).toBe('This week');
    expect(bandWords('P1')).toBe('Next');
    expect(bandWords('P2')).toBe('Later');
    expect(bandWords(null)).toBe('Not sorted');
  });
});

test.describe('groups', () => {
  // Breaks when projects are shown in the order the cards come, not the order of the rules, or "No project" is not last.
  test('G1 by project: rule order, then "No project" last; a project with no card is left out', () => {
    const groups = groupByProject(buildWorkCards(COLUMNS, RULES, null), RULES);
    expect(groups.map((g) => g.name)).toEqual(['Guards and security', 'Review engine', 'No project']);
    expect(groups.find((g) => g.key === 'review')?.cards.map((c) => c.id)).toEqual(['re-a', 're-b', 're-c']);
    expect(groups.at(-1)?.key).toBeNull();
  });

  // Breaks when a rule with no cards is kept as an empty heading.
  test('G2 a project with no card has no group', () => {
    const groups = groupByProject(buildWorkCards([{ state: 'ready', lanes: [lane('guard-a')] }], RULES, null), RULES);
    expect(groups.map((g) => g.key)).toEqual(['guards']);
  });

  // Breaks when the state columns lose their fixed order or an empty column is dropped (the Board shows all six).
  test('G3 by state: six columns in the fixed order, empty ones kept, counts from the cards', () => {
    const columns = groupByState(buildWorkCards(COLUMNS, RULES, null));
    expect(columns.map((c) => c.state)).toEqual(['backlog', 'ready', 'active', 'blocked', 'review', 'done']);
    expect(columns.map((c) => c.cards.length)).toEqual([2, 1, 2, 1, 0, 1]);
    expect(columns[4]?.words).toBe('Waiting for review');
  });

  // Breaks when no rules (the rules file did not load) throws: every card then reads "No project" and the page still draws.
  test('G4 with no rules every card is in one "No project" group', () => {
    const groups = groupByProject(buildWorkCards(COLUMNS, null, null), null);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.name).toBe('No project');
    expect(groups[0]?.cards).toHaveLength(7);
  });
});

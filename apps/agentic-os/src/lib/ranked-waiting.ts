import type { WaitingGroupId, WaitingItem, WaitingList } from './waiting-list';

/**
 * The ranked list of the Overview (card agentic-os-ranked-list, card 2 of the nine; Dave's taps 2026-12-03). A pure function of the
 * WaitingList that buildWaitingList makes: no file, no clock, no server, and the given list is never changed.
 *
 * Dave's order rule is "band, then age": P0, P1, P2, then no band; inside a band the oldest ask first. Inside "no band" the groups keep
 * their order (lane asks, open taps, Finish Line decisions). An ask with no age comes after one with an age. Equal rows keep the order
 * of the list, so the page does not shuffle between polls. Heat: one tick from 7 days, two from 14 days.
 *
 * A group that was not checked stays "not checked": its band cells never read "0 asks", the same rule as buildWaitingList.
 */

export type BandCell = 'P0' | 'P1' | 'P2' | 'NB';
export type Heat = 0 | 1 | 2;
export type RankedItem = WaitingItem & { group: WaitingGroupId; cell: BandCell; heat: Heat };
export type BandSummary = { cell: BandCell; label: string; checked: boolean; count: number; oldestDays: number | null };
export type RankedWaiting = {
  items: RankedItem[];
  cells: BandSummary[];
  /** The "no band" cell by group: how many items each group holds, or null when that group was not checked. */
  noBandParts: Record<WaitingGroupId, number | null>;
  total: number;
  /** The groups that were not read, in group order. */
  unchecked: WaitingGroupId[];
};

const GROUPS: WaitingGroupId[] = ['lane-asks', 'open-taps', 'finish-decisions'];
const CELLS: BandCell[] = ['P0', 'P1', 'P2', 'NB'];
/** Age in days where the heat chip gets one tick, and two ticks. */
const HEAT_1 = 7;
const HEAT_2 = 14;

const knownAge = (age: number | null): age is number => age !== null && Number.isFinite(age) && age >= 0;

export function heatOf(ageDays: number | null): Heat {
  if (!knownAge(ageDays)) return 0;
  return ageDays >= HEAT_2 ? 2 : ageDays >= HEAT_1 ? 1 : 0;
}

/** Only the three band names the lane board writes are bands. Anything else ("P3", "p1", "") is "no band", never dropped. */
function cellOf(band: string | null): BandCell {
  return band === 'P0' || band === 'P1' || band === 'P2' ? band : 'NB';
}

export function rankWaiting(list: WaitingList): RankedWaiting {
  const byId = new Map(list.groups.map((g) => [g.id, g] as const));
  const checkedOf = (id: WaitingGroupId): boolean => byId.get(id)?.checked === true;

  const flat: { row: RankedItem; index: number }[] = [];
  for (const g of list.groups) {
    for (const it of g.items) {
      flat.push({ row: { ...it, group: g.id, cell: cellOf(it.band), heat: heatOf(it.ageDays) }, index: flat.length });
    }
  }
  const ageKey = (r: RankedItem) => (knownAge(r.ageDays) ? r.ageDays : -1);
  flat.sort((a, b) => {
    const cellDiff = CELLS.indexOf(a.row.cell) - CELLS.indexOf(b.row.cell);
    if (cellDiff !== 0) return cellDiff;
    if (a.row.cell === 'NB') {
      const groupDiff = GROUPS.indexOf(a.row.group) - GROUPS.indexOf(b.row.group);
      if (groupDiff !== 0) return groupDiff;
    }
    return ageKey(b.row) - ageKey(a.row) || a.index - b.index;
  });
  const items = flat.map((f) => f.row);

  const laneChecked = checkedOf('lane-asks');
  const cells: BandSummary[] = CELLS.map((cell) => {
    const mine = items.filter((i) => i.cell === cell);
    if (cell === 'NB') return { cell, label: 'No band', checked: true, count: mine.length, oldestDays: null };
    const ages = mine.map((i) => i.ageDays).filter(knownAge);
    return {
      cell,
      label: cell,
      checked: laneChecked,
      count: laneChecked ? mine.length : 0,
      oldestDays: laneChecked && ages.length > 0 ? Math.max(...ages) : null,
    };
  });

  const part = (id: WaitingGroupId): number | null =>
    checkedOf(id) ? items.filter((i) => i.group === id && i.cell === 'NB').length : null;
  const noBandParts: Record<WaitingGroupId, number | null> = {
    'lane-asks': part('lane-asks'),
    'open-taps': part('open-taps'),
    'finish-decisions': part('finish-decisions'),
  };

  return { items, cells, noBandParts, total: list.total, unchecked: GROUPS.filter((id) => !checkedOf(id)) };
}

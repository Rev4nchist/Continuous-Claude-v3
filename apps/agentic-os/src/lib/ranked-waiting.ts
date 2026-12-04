import type { WaitingGroupId, WaitingItem, WaitingList } from './waiting-list';

/** RED stub (card agentic-os-ranked-list): the types are final, the functions are not written yet. */
export type BandCell = 'P0' | 'P1' | 'P2' | 'NB';
export type Heat = 0 | 1 | 2;
export type RankedItem = WaitingItem & { group: WaitingGroupId; cell: BandCell; heat: Heat };
export type BandSummary = { cell: BandCell; label: string; checked: boolean; count: number; oldestDays: number | null };
export type RankedWaiting = {
  items: RankedItem[];
  cells: BandSummary[];
  noBandParts: Record<WaitingGroupId, number | null>;
  total: number;
  unchecked: WaitingGroupId[];
};

export function heatOf(_ageDays: number | null): Heat {
  throw new Error('not implemented');
}

export function rankWaiting(_list: WaitingList): RankedWaiting {
  throw new Error('not implemented');
}

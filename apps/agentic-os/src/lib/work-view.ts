import {
  cardFront,
  NO_PROJECT,
  projectOf,
  stateWords,
  type ProjectChip,
  type ProjectRules,
} from './work-cards';

/**
 * The Work tab data (card aos-tracker, step aos-tracker-a). Pure: lane rows as the Board read returns them (one column for each state) go in,
 * cards that say in plain words what a lane is for, which project it belongs to and where it stands come out. Two groupings of the same cards:
 * by project (the order of the rules file, "No project" last) and by state (six fixed columns, empty ones kept).
 * Only front fields are built here. The scope, the notes and the holder name belong to the opened card (a later step).
 */

export const WORK_STATES = ['backlog', 'ready', 'active', 'blocked', 'review', 'done'] as const;

export interface WorkLaneInput {
  id: string;
  title: string;
  track: string | null;
  band: string | null;
  owner: 'live' | 'quiet' | 'ended' | 'unknown' | null;
  waitsOn: string[];
  waitsOnMore: number;
}

export interface WorkColumnInput {
  state: string;
  lanes: WorkLaneInput[];
}

export interface WorkCard {
  id: string;
  /** The lane title, as it is. */
  heading: string;
  /** The plain line, or "No plain line yet". */
  line: string;
  hasPlainLine: boolean;
  /** The lane keeps its title: no plain line is shown. */
  kept: boolean;
  project: ProjectChip;
  state: string;
  stateWords: string;
  band: string | null;
  bandWords: string;
  /** A plain word for the holder state. Never the session id or the holder name. Null when nobody holds the lane. */
  holderWords: string | null;
  /** "Waits on a, b and 3 more", or null. */
  waitsWords: string | null;
}

const BAND_WORDS: Record<string, string> = { P0: 'This week', P1: 'Next', P2: 'Later' };

/** P0 this week, P1 next, P2 later; no band reads "Not sorted". */
export function bandWords(band: string | null): string {
  return band !== null && Object.hasOwn(BAND_WORDS, band) ? (BAND_WORDS[band] as string) : 'Not sorted';
}

const HOLDER_WORDS: Record<string, string> = {
  live: 'Someone is working on it',
  quiet: 'Held, quiet for a while',
  ended: 'The holder has ended',
  unknown: 'Held, holder not found',
};

function holderWords(owner: WorkLaneInput['owner']): string | null {
  return owner !== null && Object.hasOwn(HOLDER_WORDS, owner) ? (HOLDER_WORDS[owner] as string) : null;
}

function waitsWords(ids: string[], more: number): string | null {
  if (ids.length === 0 && more <= 0) return null;
  const list = ids.join(', ');
  if (more > 0) return ids.length > 0 ? `Waits on ${list} and ${more} more` : `Waits on ${more} more`;
  return `Waits on ${list}`;
}

/** Cards in column order, then lane order: the Board read already sorts by band and rank inside a column. */
export function buildWorkCards(
  columns: WorkColumnInput[],
  rules: ProjectRules | null,
  plainLines: ReadonlyMap<string, string | null> | null,
): WorkCard[] {
  const cards: WorkCard[] = [];
  for (const column of columns) {
    for (const lane of column.lanes) {
      const front = cardFront(lane, plainLines);
      cards.push({
        id: lane.id,
        heading: front.heading,
        line: front.line,
        hasPlainLine: front.hasPlainLine,
        kept: front.kept,
        project: projectOf(lane, rules),
        state: column.state,
        stateWords: stateWords(column.state),
        band: lane.band,
        bandWords: bandWords(lane.band),
        holderWords: holderWords(lane.owner),
        waitsWords: waitsWords(lane.waitsOn, lane.waitsOnMore),
      });
    }
  }
  return cards;
}

export interface ProjectGroup {
  key: string | null;
  name: string;
  cards: WorkCard[];
}

/** Projects in the order of the rules, then "No project". A project with no card has no group. */
export function groupByProject(cards: WorkCard[], rules: { projects: { key: string; name: string }[] } | null): ProjectGroup[] {
  const groups: ProjectGroup[] = [];
  for (const rule of rules?.projects ?? []) {
    const mine = cards.filter((card) => card.project.key === rule.key);
    if (mine.length > 0) groups.push({ key: rule.key, name: rule.name, cards: mine });
  }
  const none = cards.filter((card) => card.project.key === null);
  if (none.length > 0) groups.push({ key: null, name: NO_PROJECT, cards: none });
  return groups;
}

export interface StateGroup {
  state: (typeof WORK_STATES)[number];
  words: string;
  cards: WorkCard[];
  /** The true number of lanes in this state (from the SQL count). More than `cards.length` when the read cut the column. */
  total: number;
}

/**
 * The six state columns in a fixed order, empty ones kept. A card whose state is not one of the six is not shown here.
 * `trueCounts` are the SQL counts per state: a column the read cut (the newest ten done lanes, open lanes past 500) keeps its true total.
 * Without a true count the total is the number of cards shown.
 */
export function groupByState(cards: WorkCard[], trueCounts?: Readonly<Record<string, number>>): StateGroup[] {
  return WORK_STATES.map((state) => {
    const mine = cards.filter((card) => card.state === state);
    const known = trueCounts !== undefined && Object.hasOwn(trueCounts, state) ? trueCounts[state] : undefined;
    return { state, words: stateWords(state), cards: mine, total: typeof known === 'number' && known >= mine.length ? known : mine.length };
  });
}

/** The group count: the plain number, or "shown of all" when the read cut the group. */
export function groupCountWords(shown: number, total: number): string {
  return total > shown ? `${shown} of ${total}` : String(shown);
}

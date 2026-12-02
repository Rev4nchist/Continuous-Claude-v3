/**
 * The day readers of the home (card agentic-os-day-readers): today's lands, the session table and the Stuck line,
 * from the one facts file of scripts/pages/collect-facts.mjs. RED stub: every row of e2e/day-readers.spec.ts fails until the GREEN commit.
 */

export type DayReaders = {
  lands: { checked: boolean; items: { pr: number | null; sha: string; mergedAt: string; lanes: string[]; ci: string }[] };
  sessions: {
    checked: boolean;
    items: { lane: string; holder: string; goal: string; lastEvent: string; band: string | null; lapsed: boolean; idleHours: number | null }[];
  };
  stuck: { checked: boolean; visible: boolean; items: { kind: string; n: number; text: string }[] };
};

export function buildDayReaders(_facts: unknown): DayReaders {
  throw new Error('not implemented: card agentic-os-day-readers RED stub');
}

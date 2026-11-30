import 'server-only';

import { buildWorkCards, type WorkCard } from '@/lib/work-view';
import { readPlainLines } from '@/server/sources/plain-lines';
import { readProjectRules } from '@/server/sources/project-rules';

import { DEFAULT_BOARD, getLaneBoard } from './lane-board';

/**
 * The Work tab read (card aos-tracker, step aos-tracker-a). Read only. It builds on the lane Board read: the same bounded lane rows and the same
 * SQL counts, so a cut is reported the same way (`truncated`). It adds the project of each lane (from the rules file) and the plain line of each
 * lane, from the plain line file (scripts/coordination/plain-lines.mjs): a card says "No plain line yet" until a batch wrote its line.
 * Never selected: scope, note, rationale, the holder session id. The front shows none of them.
 */

export type WorkView = {
  /** The board key this read covers. */
  board: string;
  status: 'ok' | 'error';
  error: string | null;
  cards: WorkCard[];
  /** The projects of the rules file, in rule order, for the group headings. */
  projects: { key: string; name: string }[];
  /** One plain line when the rules file did not load: every card then reads "No project". */
  rulesProblem: string | null;
  /** One plain line when the plain lines file is unreadable or bad: every card then says "No plain line yet". */
  plainLinesProblem: string | null;
  /** Every lane of the board, from the SQL counts. */
  total: number;
  /** True when the bounded read cut some open lanes. */
  truncated: boolean;
  /** The true number of lanes in each state, from the SQL counts: a state group says "shown of all" when the read cut it. */
  stateCounts: Record<string, number>;
};

export async function getWork(projectKey: string = DEFAULT_BOARD): Promise<WorkView> {
  const [board, rulesRead, plainRead] = await Promise.all([getLaneBoard(projectKey), readProjectRules(), readPlainLines()]);
  if (board.status === 'error') {
    return { board: board.board, status: 'error', error: board.error, cards: [], projects: [], rulesProblem: null, plainLinesProblem: null, total: 0, truncated: false, stateCounts: {} };
  }
  const cards = buildWorkCards(board.columns, rulesRead.rules, plainRead.lines);
  return {
    board: board.board,
    status: 'ok',
    error: null,
    cards,
    projects: (rulesRead.rules?.projects ?? []).map((p) => ({ key: p.key, name: p.name })),
    rulesProblem: rulesRead.problem,
    plainLinesProblem: plainRead.problem,
    total: board.total,
    truncated: board.truncated,
    stateCounts: Object.fromEntries(board.columns.map((column) => [column.state, column.count])),
  };
}

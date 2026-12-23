/**
 * board-change-read: does the lane database hold a change of a board in a time range? (card board-publish-signal-db)
 *
 * The Stop gate asks this when no pending file asks for a publish. A pending file exists only when the reminder hook could read the lane
 * command in the shell text: a command run through a shell variable, or a change from another surface, leaves none.
 *
 * Kinds that count are the ones that move a card or change its state, band, place or due time. A release and a park are `state_changed`.
 * `note` (say, note, adopt) and `compact` are out: they are most of the events, and a batch of notes alone never asks (Dave, 2026-11-12).
 * A card note from the page is out for the same reason: the kanban sync logs it as kind `kanban` with detail.kind `note`.
 * Known limit: two writers move a card and log kind `note`, so they never ask: `adopt` (lane.mjs), and a reminder set to Done in Notion
 * while its lane stays open (reminder-sync.mjs, detail.op `notion-done`). The next visible change of the board brings them to the page.
 *
 * The range goes to the database as two ages and is compared with the clock of the DATABASE. So a clock difference between this machine
 * and the database container moves no change out of the range. The ages are taken after the connect, just before the query: the time that
 * a connect takes would else shift the range, and two asks with different connect times would leave a gap between their ranges.
 *
 * Query plan (2026-12-22, 21,959 rows): index scan on lane_event_occurred_at_idx, under 1 ms for a range of 24 hours.
 */
import { withPgClientOrFallback } from './pg-client.js';

export const VISIBLE_KINDS = ['claimed', 'done', 'state_changed', 'seeded', 'band', 'kanban', 'order', 'reminder'];

export const CHANGE_SQL = `SELECT EXISTS (SELECT 1 FROM agentic_os.lane_event
  WHERE project_key = $1 AND kind = ANY($2::text[]) AND NOT (kind = 'kanban' AND detail->>'kind' IS NOT DISTINCT FROM 'note')
    AND occurred_at > now() - $3::float8 * interval '1 millisecond' AND occurred_at <= now() - $4::float8 * interval '1 millisecond') AS changed`;

/** Total time for the read: connect and query. The hook has 5 s for everything (settings.json.template). */
export const CHANGE_BUDGET_MS = 500;

export interface ChangeDeps {
  /** True when the board has a visible change after `sinceMs`, up to and with `untilMs`. May reject. */
  changed: (board: string, sinceMs: number, untilMs: number) => Promise<boolean>;
  /** Total time the caller waits for `changed`. Default 500 ms. */
  budgetMs?: number;
}

export function realChangeDeps(): ChangeDeps {
  return {
    budgetMs: CHANGE_BUDGET_MS,
    changed: async (board, sinceMs, untilMs) => {
      const { value, degraded } = await withPgClientOrFallback<boolean>(
        async (client) => {
          const here = Date.now();
          return (await client.query(CHANGE_SQL, [board, VISIBLE_KINDS, here - sinceMs, here - untilMs])).rows[0]?.changed === true;
        },
        false, 'boardChanged', { quiet: true, totalMs: CHANGE_BUDGET_MS },
      );
      if (degraded) throw new Error('lane event read degraded');
      return value;
    },
  };
}

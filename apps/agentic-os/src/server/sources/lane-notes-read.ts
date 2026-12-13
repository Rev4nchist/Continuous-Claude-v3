import 'server-only';

import { sql } from 'drizzle-orm';

import { db } from '@/db';
import { buildLaneNotes, type LaneNoteRow, type LaneNoteView } from '@/server/queries/lane-notes-parse';
import { laneOrderSql } from '@/server/queries/lane-sort';

/**
 * Reader of the lane-note fields of the Fleet Floor feed (card fleet-floor-lane-notes). READ ONLY: one SELECT on agentic_os.lane, the same
 * table and the same held-lane rule as getHeldLanes (a lane with an owner, in a held state, in the shared lane order). It writes nothing and
 * calls nothing else. The note text is read only for an active or review lane (the two note rules of readers.ts) and is cut and scrubbed in
 * lane-notes-parse.ts before it leaves; the rest of the note stays here. Never throws: a failed query reads as status failed with no lane.
 */

const HELD_STATES = ['active', 'review', 'blocked', 'ready'];
const ROW_LIMIT = 200;

export type LaneNotesFeed = { status: 'ok' | 'failed'; lanes: LaneNoteView[] };

export async function readLaneNotes(): Promise<LaneNotesFeed> {
  try {
    const { rows } = await db.execute<LaneNoteRow>(sql`
      SELECT l.id, l.band, l.owner_session_id,
        CASE WHEN l.state IN ('active', 'review') THEN l.note ELSE NULL END AS note,
        EXTRACT(EPOCH FROM l.updated_at)::float8 AS noted_epoch
      FROM agentic_os.lane l
      WHERE l.owner_session_id IS NOT NULL
        AND l.state IN (${sql.join(
          HELD_STATES.map((state) => sql`${state}`),
          sql`, `,
        )})
      ORDER BY ${sql.raw(laneOrderSql('l'))}
      LIMIT ${ROW_LIMIT}
    `);
    return { status: 'ok', lanes: buildLaneNotes(rows) };
  } catch {
    return { status: 'failed', lanes: [] };
  }
}

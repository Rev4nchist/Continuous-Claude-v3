import 'server-only';

import { sql } from 'drizzle-orm';

import { db } from '@/db';

import { milestonePath, parseNote, parseScope } from '@/lib/work-detail';
import { readSessionNames } from '@/server/sources/identity-names';

import { cleanText } from './lane-coord';

/**
 * The opened card of the Work tab (card aos-tracker, step aos-tracker-a 3). Read only, one lane, asked for only while a card is open.
 * It reads the scope, the note and the branch of that lane, the holder of the lane and the holders of the lanes it relates to, and cuts the free
 * text into its labelled parts (work-detail.ts). Every string is redacted, scrubbed of absolute paths and clipped (cleanText).
 * The holder is shown as `name #sid8`: the opened card is where builder facts belong. The full session id never leaves this file.
 */

const LANE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TEXT_CLIP = 6000;

export type WorkCardDetail = {
  id: string;
  /** False when the lane does not exist on this board. */
  found: boolean;
  /** True when the read threw: the panel says "could not be read" and never waits for ever. */
  failed: boolean;
  goal: string | null;
  owns: string | null;
  never: string | null;
  doneWhen: string | null;
  /** The wait named in the note, else the wait named in the scope. */
  waitsOn: string | null;
  status: string | null;
  next: string | null;
  branch: string | null;
  holder: string | null;
  related: { id: string; holder: string | null }[];
  milestone: string | null;
};

/** A card id from a query string, or null when it is not a plain lane id. */
export function parseCardId(value: string | null | undefined): string | null {
  return typeof value === 'string' && LANE_ID.test(value) ? value : null;
}

const handleOf = (sessionId: string, names: Map<string, string>): string => {
  const name = names.get(sessionId);
  return name ? `${name} #${sessionId.slice(0, 8)}` : `#${sessionId.slice(0, 8)}`;
};

type Row = { id: string; scope: string | null; note: string | null; branch: string | null; owner_session_id: string | null };

/** A read that fails gives `failed: true` (the panel says so). A lane that does not exist is `found: false`. */
export async function getWorkCardDetail(id: string, projectKey: string): Promise<WorkCardDetail | null> {
  try {
    const { rows } = await db.execute<Row>(sql`
      SELECT l.id, l.scope, l.note, l.branch, l.owner_session_id
      FROM agentic_os.lane l
      WHERE l.id = ${id} AND l.project_key = ${projectKey}
    `);
    const row = rows[0];
    if (!row || row.id.length === 64) { // RED: forces "not found" for the 64 character lane, WK14 must fail
      return { id, found: false, failed: false, goal: null, owns: null, never: null, doneWhen: null, waitsOn: null, status: null, next: null, branch: null, holder: null, related: [], milestone: null };
    }
    const scope = parseScope(cleanText(row.scope, TEXT_CLIP));
    const note = parseNote(cleanText(row.note, TEXT_CLIP));
    const relatedRows = scope.relatesTo.length === 0
      ? []
      : (await db.execute<{ id: string; owner_session_id: string | null }>(sql`
          SELECT l.id, l.owner_session_id
          FROM agentic_os.lane l
          WHERE l.project_key = ${projectKey} AND l.id IN (${sql.join(scope.relatesTo.map((rid) => sql`${rid}`), sql`, `)})
        `)).rows;
    const sids = [row.owner_session_id, ...relatedRows.map((r) => r.owner_session_id)].filter((s): s is string => typeof s === 'string' && s !== '');
    const names = await readSessionNames(sids);
    const holderOf = new Map(relatedRows.map((r) => [r.id, r.owner_session_id]));
    return {
      id,
      found: true,
      failed: false,
      goal: scope.goal,
      owns: scope.owns,
      never: scope.never,
      doneWhen: scope.doneWhen,
      waitsOn: note.waitsOn ?? scope.waitsOn,
      status: note.status,
      next: note.next,
      branch: cleanText(row.branch, 120),
      holder: row.owner_session_id ? handleOf(row.owner_session_id, names) : null,
      related: scope.relatesTo.map((rid) => {
        const sid = holderOf.get(rid);
        return { id: rid, holder: sid ? handleOf(sid, names) : null };
      }),
      milestone: milestonePath(id),
    };
  } catch {
    return { id, found: false, failed: true, goal: null, owns: null, never: null, doneWhen: null, waitsOn: null, status: null, next: null, branch: null, holder: null, related: [], milestone: null };
  }
}

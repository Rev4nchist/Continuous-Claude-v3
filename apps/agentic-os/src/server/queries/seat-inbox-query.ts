import 'server-only';

import { sql } from 'drizzle-orm';

import { db } from '@/db';
import { INBOX_LIMIT, type InboxEvent } from '@/lib/seat-inbox';

/**
 * The SQL of the seat inbox feed (card agentic-os-redesign, Phase D card 4). Two reads, both read only: the directed events and the cursor row.
 * The columns are named one by one: id, kind, sender and time. This file must never name the free text columns (seat ruling 2026-11-28 14:04:
 * a message can hold a listed id, a sha with listed digits or free text, and the page has no scan step); a spec reads this file and fails if it does.
 * Events the seat sent to itself (the PreCompact hook addresses a compact to its own session) are not mail and are left out.
 */

export async function readDirectedEvents(seatSid: string): Promise<{ events: Omit<InboxEvent, 'senderName'>[]; }> {
  const { rows } = await db.execute<{ id: string | number; kind: string; sid: string; at_ms: string | number }>(sql`
    SELECT e.id AS id, e.kind AS kind, e.session_id AS sid, EXTRACT(EPOCH FROM e.occurred_at) * 1000 AS at_ms
    FROM agentic_os.lane_event e
    WHERE e.to_session_id = ${seatSid} AND e.session_id <> ${seatSid}
    ORDER BY e.id DESC
    LIMIT ${INBOX_LIMIT + 1}
  `);
  const events = rows
    .map((r) => ({ id: Number(r.id), kind: String(r.kind), senderSid: String(r.sid), atMs: Number(r.at_ms) }))
    .filter((e) => Number.isFinite(e.id) && Number.isFinite(e.atMs));
  return { events };
}

/**
 * The last event id the seat has read, or null when it has no cursor row. The seat has two kinds of row (lane-board rule M4.1): the board row
 * (the plain uuid) and the DM sentinel rows (the uuid and an @, maybe a board key after it). A read of a direct message moves only the sentinel,
 * so the cursor is the highest across all of them, as the lane hook reads it (lane-context.ts UNREAD_SQL).
 */
export async function readSeatCursor(seatSid: string): Promise<number | null> {
  const { rows } = await db.execute<{ last: string | number | null }>(sql`
    SELECT MAX(w.last_event_id) AS last FROM agentic_os.lane_watermark w
    WHERE w.session_id = ${seatSid} OR starts_with(w.session_id, ${seatSid} || '@')
  `);
  const value = rows[0]?.last;
  return value === undefined || value === null ? null : Number(value);
}

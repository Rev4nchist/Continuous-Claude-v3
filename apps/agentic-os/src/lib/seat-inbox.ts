/**
 * The seat inbox feed of the Seat page (card agentic-os-redesign, Phase D card 4, seat ruling 2026-11-28 14:04). Pure: no imports, no file access.
 * A row is a fixed sentence from kind, sender label and age: no message text ever reaches it. Unread means the event id is above the cursor of the
 * seat (lane_watermark.last_event_id). The cursor is read, never written. A missing cursor row gives unread null ([not checked]), never 0.
 */

export const INBOX_LIMIT = 20;

/** One directed event, as the query returns it: the columns id, kind, sender and time. There is no body here by design. */
export interface InboxEvent {
  id: number;
  kind: string;
  senderSid: string;
  /** The cleaned session name from the identity file, or null. */
  senderName: string | null;
  atMs: number;
}

export interface InboxRow {
  id: number;
  sentence: string;
  /** True when the id is above the cursor, false when not, null when there is no cursor row. */
  unread: boolean | null;
}

export interface SeatInbox {
  /** Unread rows among the rows shown, or null when there is no cursor row. */
  unread: number | null;
  rows: InboxRow[];
  /** More than INBOX_LIMIT events exist: the list is cut. */
  more: boolean;
}

const KIND_WORDS: Record<string, string> = { note: 'message', handoff: 'handoff' };

const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a');

/** "name #sid8", or "#sid8" with no name. The full session id never leaves the server. */
export function senderLabel(sessionId: string, name: string | null): string {
  const handle = `#${sessionId.slice(0, 8)}`;
  return name ? `${name} ${handle}` : handle;
}

export function ageWords(atMs: number, nowMs: number): string {
  const minutes = Math.floor((nowMs - atMs) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function sentence(event: InboxEvent, nowMs: number): string {
  const word = Object.hasOwn(KIND_WORDS, event.kind) ? KIND_WORDS[event.kind] : 'event';
  return `${senderLabel(event.senderSid, event.senderName)} sent the seat ${article(word)} ${word}, ${ageWords(event.atMs, nowMs)}`;
}

/** `events` are newest first and may hold one row more than INBOX_LIMIT (that row proves a cut). Only fields named here are copied out. */
export function buildInbox(events: InboxEvent[], cursorId: number | null, nowMs: number): SeatInbox {
  const shown = events.slice(0, INBOX_LIMIT);
  const rows: InboxRow[] = shown.map((event) => ({
    id: event.id,
    sentence: sentence(event, nowMs),
    unread: cursorId === null ? null : event.id > cursorId,
  }));
  return {
    unread: cursorId === null ? null : rows.filter((row) => row.unread).length,
    rows,
    more: events.length > INBOX_LIMIT,
  };
}

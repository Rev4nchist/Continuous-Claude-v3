/**
 * The lane-note fields of the Fleet Floor feed (card fleet-floor-lane-notes). PURE: no database, no file, no clock.
 *
 * A lane note is one line a session writes about its lane: "<time> CST <date> (clock read) <story> WAITS ON: <text> NEXT: <text> MS: <path>".
 * The feed carries only the two texts after WAITS ON: and NEXT:, each scrubbed and cut to about NOTE_TEXT_LIMIT characters.
 * The rest of the note (the story, the path after MS:) never leaves this file. The boundary mask of the snapshot (snapshot-mask.ts) still
 * runs over every string at the end and removes listed ids; this scrub removes the shapes that identify work: shas, PR numbers, session uuids
 * and Notion or pull-request links.
 */

export const NOTE_TEXT_LIMIT = 300;
export const MAX_LANE_NOTES = 100;

export type NoteParse = 'ok' | 'no-markers' | 'empty';

export type LaneNoteRow = {
  id: string;
  band: string | null;
  owner_session_id: string | null;
  note: string | null;
  /** The time of the lane row's last change, epoch seconds. Null when unknown. */
  noted_epoch: number | null;
};

export type LaneNoteView = {
  lane: string;
  /** The holder's session id: the same join key the session cards carry. */
  holder: string;
  band: 'P0' | 'P1' | 'P2' | null;
  noteAt: string | null;
  parse: NoteParse;
  waitsOn: string | null;
  next: string | null;
};

const LINK = /https?:\/\/[^\s)]*(?:notion|\/pull\/\d)[^\s)]*|\bnotion\.(?:so|com|site)\/[^\s)]*/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const PR_NUMBER = /\bPRs?\s*#?\d+\b|#\d{3,6}\b/gi;
// 7 to 40 hex characters, at least one digit (so a word such as "defaced" stays), with or without a leading #.
const SHA = /(?<![A-Za-z0-9])#?(?=[0-9a-f]*\d)[0-9a-f]{7,40}(?![A-Za-z0-9])/gi;

/** The text without shas, PR numbers, session uuids and Notion or pull-request links. Order matters: links first, so a link goes as one piece. */
export function scrubText(text: string): string {
  return text
    .replace(LINK, '[link]')
    .replace(UUID, '[id]')
    .replace(PR_NUMBER, '[pr]')
    .replace(SHA, '[sha]');
}

/** One line, cut at a word to NOTE_TEXT_LIMIT characters, with an ellipsis when cut. */
function cutAtWord(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= NOTE_TEXT_LIMIT) return flat;
  const head = flat.slice(0, NOTE_TEXT_LIMIT);
  const space = head.lastIndexOf(' ');
  return `${(space >= NOTE_TEXT_LIMIT - 50 ? head.slice(0, space) : head).trimEnd()}…`;
}

// A marker is a run of 1 to 3 capital words and a colon: "WAITS ON:", "NEXT:", "MS:", "DONE:".
const MARKER = /\b[A-Z][A-Z]+(?: [A-Z]+){0,2}:/g;

function textAfter(note: string, marks: { name: string; start: number; end: number }[], wanted: (name: string) => boolean): string | null {
  const index = marks.findIndex((m) => wanted(m.name));
  if (index < 0) return null;
  const to = index + 1 < marks.length ? marks[index + 1].start : note.length;
  const text = cutAtWord(scrubText(note.slice(marks[index].end, to)));
  return text === '' ? null : text;
}

/** The WAITS ON and NEXT texts of a lane note, scrubbed and cut, and how the parse went. The full note is never returned. */
export function parseLaneNote(note: string | null | undefined): { parse: NoteParse; waitsOn: string | null; next: string | null } {
  if (note === null || note === undefined || note.trim() === '') return { parse: 'empty', waitsOn: null, next: null };
  const marks = [...note.matchAll(MARKER)].map((m) => ({ name: m[0].slice(0, -1), start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  const waitsOn = textAfter(note, marks, (name) => name === 'WAITS ON' || name.endsWith(' WAITS ON'));
  const next = textAfter(note, marks, (name) => name === 'NEXT' || name.endsWith(' NEXT'));
  if (waitsOn === null && next === null) return { parse: 'no-markers', waitsOn: null, next: null };
  return { parse: 'ok', waitsOn, next };
}

const BANDS = ['P0', 'P1', 'P2'] as const;

/** One view per held lane (a lane with no holder is dropped), at most MAX_LANE_NOTES. */
export function buildLaneNotes(rows: readonly LaneNoteRow[]): LaneNoteView[] {
  const views: LaneNoteView[] = [];
  for (const row of rows) {
    if (!row.owner_session_id) continue;
    const parsed = parseLaneNote(row.note);
    const at = row.noted_epoch !== null && Number.isFinite(row.noted_epoch) ? new Date(row.noted_epoch * 1000) : null;
    views.push({
      lane: row.id,
      holder: row.owner_session_id,
      band: BANDS.find((b) => b === row.band) ?? null,
      noteAt: at !== null && Number.isFinite(at.getTime()) ? at.toISOString() : null,
      ...parsed,
    });
    if (views.length >= MAX_LANE_NOTES) break;
  }
  return views;
}

/** The views of the lanes one session holds, for the session detail. */
export function laneNotesForSession(views: readonly LaneNoteView[], sessionId: string): LaneNoteView[] {
  return views.filter((v) => v.holder === sessionId);
}

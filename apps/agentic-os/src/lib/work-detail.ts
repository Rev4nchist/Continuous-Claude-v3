/**
 * The parts of an opened Work card (card aos-tracker, step aos-tracker-a 3). Pure: no imports, no file access.
 * A lane scope is free text with labelled parts and a lane note holds a status, WAITS ON and NEXT. The labels are upper case and start a word
 * (GOAL, OWNS, NEVER or DOES NOT EDIT, DONE WHEN, RELATES TO, WAITS ON, NEXT). A part ends at the next label. A missing part is null, never a guess.
 * Rules copied from the lane standard: the last RELATES TO wins (lane-context.ts reads the ids after the LAST one) and ids split on space or comma.
 */

const MAX_PART = 600;
const MAX_RELATED = 12;
const LANE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SCOPE_LABEL = /(?<![A-Za-z0-9])(GOAL|OWNS|NEVER|DOES NOT EDIT|DONE WHEN|RELATES TO|WAITS ON|NEXT):/g;
/** A note holds a status, WAITS ON and NEXT. Other labels (GOAL, OWNS) stay in the status text. */
const NOTE_LABEL = /(?<![A-Za-z0-9])(WAITS ON|NEXT):/g;

type Piece = { label: string; value: string };

function clean(text: string): string | null {
  const value = text.trim().replace(/[\s.;|]+$/, '').trim();
  if (value === '') return null;
  return value.length > MAX_PART ? `${value.slice(0, MAX_PART - 1)}…` : value;
}

/** The text before the first label, and every labelled piece in order. */
function pieces(text: string | null, label: RegExp): { head: string; list: Piece[] } {
  const source = typeof text === 'string' ? text : '';
  const marks = [...source.matchAll(label)];
  const list = marks.map((mark, i) => {
    const start = (mark.index ?? 0) + mark[0].length;
    const end = i + 1 < marks.length ? (marks[i + 1]?.index ?? source.length) : source.length;
    return { label: mark[1] as string, value: source.slice(start, end) };
  });
  return { head: marks.length > 0 ? source.slice(0, marks[0]?.index ?? 0) : source, list };
}

const first = (list: Piece[], ...labels: string[]): string | null => {
  const found = list.find((piece) => labels.includes(piece.label));
  return found ? clean(found.value) : null;
};

export interface ScopeParts {
  goal: string | null;
  owns: string | null;
  never: string | null;
  doneWhen: string | null;
  waitsOn: string | null;
  relatesTo: string[];
}

export function parseScope(scope: string | null): ScopeParts {
  const { list } = pieces(scope, SCOPE_LABEL);
  const related = [...list].reverse().find((piece) => piece.label === 'RELATES TO');
  const ids = (related?.value ?? '')
    .split(/[\s,]+/)
    .map((token) => token.replace(/[.;]+$/, ''))
    .filter((token) => LANE_ID.test(token));
  return {
    goal: first(list, 'GOAL'),
    owns: first(list, 'OWNS'),
    never: first(list, 'NEVER', 'DOES NOT EDIT'),
    doneWhen: first(list, 'DONE WHEN'),
    waitsOn: first(list, 'WAITS ON'),
    relatesTo: [...new Set(ids)].slice(0, MAX_RELATED),
  };
}

export interface NoteParts {
  status: string | null;
  waitsOn: string | null;
  next: string | null;
}

export function parseNote(note: string | null): NoteParts {
  const { head, list } = pieces(note, NOTE_LABEL);
  return { status: clean(head), waitsOn: first(list, 'WAITS ON'), next: first(list, 'NEXT') };
}

/**
 * What the opened card can say about its read. `loading`: no answer yet. `failed`: the read threw (the panel says so, it does not wait for ever).
 * `missing`: the lane is no longer on the board. `ready`: the fields are real. A failed read wins over a missing lane.
 */
export type DetailState = 'loading' | 'failed' | 'missing' | 'ready';

export function detailState(detail: { found: boolean; failed: boolean } | null): DetailState {
  if (detail === null) return 'loading';
  if (detail.failed) return 'failed';
  return detail.found ? 'ready' : 'missing';
}

/** The milestone file of a lane (rule M4.16). Only a plain lane id builds a path: an id with a slash or dots does not. */
export function milestonePath(id: string): string | null {
  return LANE_ID.test(id) ? `.claudedocs/coordination/milestones/${id}.md` : null;
}

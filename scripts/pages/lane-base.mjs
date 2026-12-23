/**
 * lane-base -- the one rule for which lanes a number on Today or Lane Progress counts (card pages-v2-data-run-export, step 4).
 * Pure: no file, no clock, no database. The exporter, build-v2-data and collect-facts read it; reconcile.mjs does not, on purpose.
 * Reminder lanes are out, the program's master card is kept apart, and a lane parked to 2027 is never "waiting".
 */

/** The master card of a program: its coordinator holds it and does no build work under it. */
export const MASTER_CARDS = new Set(['re-program']);
export const isBoardLane = (l) => l.track !== 'reminders';

/** The git ref and file of the park list. The exporter and the build read the same one. */
export const MAP_SPEC = 'main:docs/review-engine/map.md';

/** The lane ids of the bullet lines under "## Parked to 2027", to the next section. No map or no section: none. */
export function mapParkedIds(mapText) {
  const out = new Set();
  let inside = false;
  for (const line of String(mapText ?? '').split(/\r?\n/)) {
    if (line.startsWith('## ')) inside = line.startsWith('## Parked to 2027');
    else if (inside) { const m = /^\s*-\s+`([^`]+)`\s*$/.exec(line); if (m) out.add(m[1]); }
  }
  return out;
}

/** A session holds the lane: it has an owner, and its lease has not ended at `atMs`. A lease time that is not known is not ended. */
export function isHeld(l, atMs) {
  const lease = l.lease_expires_at ? Date.parse(l.lease_expires_at) : NaN;
  return !!l.held && !(lease <= atMs);
}

/** The state a count uses: done, master, held (it wins over blocked: a session works on the lane), else the board state. */
export function laneState(l, atMs) {
  if (l.state === 'done') return 'done';
  if (MASTER_CARDS.has(l.id)) return 'master';
  return isHeld(l, atMs) ? 'held' : l.state;
}

/** Parked to 2027: open, not held, and put aside on the board (the export's `later`) or named by the map's park list. */
export function onLaterList(l, mapIds, atMs) {
  return l.state !== 'done' && !isHeld(l, atMs) && (l.later === true || mapIds.has(l.id));
}

/** The blocked lanes of the board on one base: parked apart from waiting, and the waiting ones with no ask to Dave. */
export function blockedSplit(rows, mapIds, atMs) {
  const blocked = rows.filter((l) => isBoardLane(l) && laneState(l, atMs) === 'blocked');
  const waiting = blocked.filter((l) => !onLaterList(l, mapIds, atMs));
  return { blocked: blocked.length, on_list: blocked.length - waiting.length, waiting: waiting.length, waiting_no_ask: waiting.filter((l) => !l.dave_ask_at).length };
}

/** The note of a done event begins with DROPPED: the card was closed, not built. The body is "<id> -> done (<how>) (<note>)". */
export const isDroppedDone = (body) => / -> done (\([^)]*\) )?\(DROPPED\b/.test(String(body ?? ''));

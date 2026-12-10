/**
 * lane-say-warn -- card comms-latency, part (1). A pure check for `lane.mjs say`: a word meant for the seat that goes with no --to.
 * A lane say with no --to is a broadcast. It does not wake an idle seat (the seat runs no watcher; its backstop is the hourly check).
 * SendMessage wakes the seat in about 2 s. Seat ruling 12-09 11:2x CST: warn, post anyway, keep exit code and banner. Both paths stay:
 * the lane DM is the log, SendMessage is the wake.
 *
 * "Seat word" = the text starts with one of SEAT_WORDS (a whole word, any letter case, leading blanks allowed). The seat itself is never warned.
 * The list is a heuristic: it names the words a builder sends the seat. A word not on the list gets no warning (no false block, only a missed hint).
 */

export const SEAT_WORDS = ['START', 'END', 'READY', 'SLOT ASK', 'HANDOFF DONE', 'SYNC DONE', 'SYNC NOW', 'LAND', 'GO ASK', 'CLAIMED', 'BLOCKED', 'WRAP'];

export const SEAT_WARN_TEXT = 'WARN: this word looks meant for the seat and has no --to. A lane say does not wake an idle seat. '
  + 'Also send it to the seat with SendMessage, and add --to <seat name> here.';

const WORD_RE = new RegExp(`^\\s*(?:${SEAT_WORDS.map((w) => w.replace(/ /g, '\\s+')).join('|')})(?![A-Za-z0-9])`, 'i');

/** True when `body` starts with a seat word and no --to was given. */
export function seatWordNoTo(body, to) {
  if (to) return false;
  return typeof body === 'string' && WORD_RE.test(body);
}

/** The warning line for a say, or null. `sender` is the label of the session that says it. */
export function sayWarning({ body, to, sender }) {
  if (/Program Seat/i.test(sender || '')) return null;
  return seatWordNoTo(body, to) ? SEAT_WARN_TEXT : null;
}

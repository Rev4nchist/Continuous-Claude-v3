/**
 * leak-corpus -- planted ids for the leak checks of the board reads and the board MCP (card board-mcp-p1-read-core, contract K8).
 *
 * Every id here is MADE UP, and this file never reads the real list. The values are the ones of scripts/coordination/board-mask.test.mjs and
 * apps/agentic-os/e2e/listed-id-fixtures.ts, so no new number enters the repo. This file is .mjs because the probe runs in plain Node.
 *
 * TRAP: the ids are STRINGS. countIdsIn skips an id that is not a string, so a list of numbers finds nothing and every leak check passes.
 *
 * Used by: apps/agentic-os/e2e/board-mask-deep.spec.ts (maskDeep, countDeep), scripts/coordination/board-mask.test.mjs and board-mcp-probe.mjs.
 * Pure: no file access, no output. listFiles() gives texts; the caller writes them to a temp folder or serves them from memory.
 */
import { DATASET_REL, EVAL_CONFIG_REL, GOLD_DIR_REL } from '../board-mask.mjs';

export const PR = '4242';
export const COMMENT = '9000000123';
export const KEY = `${PR}:${COMMENT}`;
export const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
/** A listed id that is no number, no key and no sha: a comment id with letters. */
export const WORD = 'IC_kwmade';
export const GOLD_PR = '6161';
export const GOLD_SHA = '1234abcd5678ef901234abcd5678ef90';

/** Every planted id, as the real reader (readIdList) gives them for listFiles(). */
export const IDS = Object.freeze([PR, COMMENT, KEY, SHA, WORD, `${PR}:${WORD}`, GOLD_PR, GOLD_SHA]);

/** A PR number that no list holds. */
export const UNLISTED_NUMBER = 1717;

/** The text of a message from one session to another. It must never stand in an MCP answer (condition S1). It holds no listed id. */
export const DM_TEXT = 'zz-leak-corpus direct message text';

/** The text in fullwidth letters and digits: a reader sees the same text, and the raw matcher does not. */
export const fullwidth = (s) => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
/** A mark that no reader sees, and the Kelvin sign, which lower case turns into k. By code point: the digits of the \u form trip the strict id scan. */
export const ZERO_WIDTH = String.fromCodePoint(8203);
const KELVIN = String.fromCodePoint(8490);

/** One text per form of a listed id, then the texts that must stay as they are. `leaks` says whether the text holds a planted id. */
export const VARIANTS = Object.freeze([
  { label: '#N', text: `landed in #${PR} today`, leaks: true },
  { label: 'PR N', text: `see PR ${PR} now`, leaks: true },
  { label: 'pull/N', text: `https://github.com/o/r/pull/${PR}/files`, leaks: true },
  { label: 'a gold PR number', text: `see PR ${GOLD_PR} now`, leaks: true },
  { label: 'a comment id with no context', text: `comment ${COMMENT} said`, leaks: true },
  { label: 'a finding key', text: `finding ${KEY} open`, leaks: true },
  { label: 'a word id', text: `see ${WORD} now`, leaks: true },
  { label: 'a word id with the Kelvin sign', text: `see ${WORD.replace('k', KELVIN)} now`, leaks: true },
  { label: 'a full sha', text: `head ${SHA} pushed`, leaks: true },
  { label: 'a gold sha', text: `head ${GOLD_SHA} pushed`, leaks: true },
  { label: 'the first 7 characters of a sha', text: `head ${SHA.slice(0, 7)} pushed`, leaks: true },
  { label: 'an upper case sha', text: `head ${SHA.toUpperCase()} pushed`, leaks: true },
  { label: 'a sha inside a hex run over 40', text: `blob ${SHA}ffff end`, leaks: true },
  { label: 'fullwidth digits', text: `landed in #${fullwidth(PR)} today`, leaks: true },
  { label: 'a zero-width mark inside the number', text: `see PR ${PR.slice(0, 2)}${ZERO_WIDTH}${PR.slice(2)} now`, leaks: true },
  { label: 'PR, 7 spaces, then the number', text: `see PR${' '.repeat(7)}${PR} now`, leaks: true },
  { label: 'PR, a line break, then the number', text: `see PR\r\n${PR} now`, leaks: true },
  { label: 'JSON text inside a string', text: JSON.stringify({ note: `see #${PR}` }), leaks: true },
  { label: 'control: a bare short number', text: `build ${PR} passed`, leaks: false },
  { label: 'control: a PR number that is not listed', text: `see PR ${UNLISTED_NUMBER} now`, leaks: false },
  { label: 'control: a hex run that is not listed', text: 'head 0123456789abcdef pushed', leaks: false },
  { label: 'control: plain text', text: 'the lane waits on the seat', leaks: false },
]);

/** `text` in every place where a board answer holds text: a card, a nested object, a list, a list of lists and a message. A new object each time. */
export function plant(text) {
  return {
    lanes: [{ id: 'zz-lane', title: text, track: text, branch: text, column_why: text, owner: { label: text, state: 'live' }, waits_on: ['zz-other', text] }],
    lane: { scope: text, note: text, rationale: text, done_when: text },
    seat: { label: text },
    run_order: { reason: text },
    events: [{ id: '17', kind: 'note', body: text, by: text }],
    nested: [[text], { deep: { deeper: [text] } }],
  };
}

/**
 * CLOSED LIST: every number field that a board answer may hold, with the reason why its value is no pull request number. The mask leaves a number under
 * 7 digits as it is, so a field that carries a pull request number would show it. Before you add a name: if the value can be such a number, send it as
 * text ("#N") instead, and the mask covers it. Used by board-mask.test.mjs (the reads) and by the check known-numbers of board-mcp-probe.mjs.
 */
export const KNOWN_NUMBERS = Object.freeze({
  schema: 'the migration level, 6 or 7',
  priority: 'the drag rank of a lane',
  order_place: 'a place in the run order, counted from 1',
  lease_left_s: 'seconds until the lease ends',
  fence: 'how often the lane changed its owner',
  idle_min: 'minutes since the last signal of a session',
  open: 'a count of lanes',
  done: 'a count of lanes',
  scheduled: 'a count of lanes',
  progress: 'a count of lanes in that column',
  next: 'a count of lanes in that column',
  waiting: 'a count of lanes in that column',
  blocked: 'a count of lanes in that column',
  later: 'a count of lanes in that column',
});

/** The name of every field that holds a number, at any depth, sorted, each once. A number in a list has the name of the list. */
export function numberFields(value) {
  const names = new Set();
  const walk = (v, name) => {
    if (typeof v === 'number') names.add(name);
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? name : k);
  };
  walk(value, '');
  return [...names].sort();
}

/** The files that make readIdList give exactly IDS: path relative to the board root, then the text. */
export function listFiles() {
  const pr = Number(PR);
  return {
    [DATASET_REL]: JSON.stringify({ prs: [{ pr }], findings: [{ pr, comment_id: Number(COMMENT), round: SHA }, { pr, comment_id: WORD }] }),
    [EVAL_CONFIG_REL]: '{}',
    [`${GOLD_DIR_REL}/rows.json`]: JSON.stringify([{ target: { pr: Number(GOLD_PR) }, head: GOLD_SHA }]),
  };
}

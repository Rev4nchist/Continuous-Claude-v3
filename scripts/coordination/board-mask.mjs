/**
 * board-mask -- the listed-id mask of the lane board page (card coord-board-mask-listed-ids).
 *
 * A published lane page must carry no listed id (an id of the review-engine answer key). The hook holdout-scan counts them in the first 1 MiB of
 * a publish; this module masks them in the WHOLE page before render-board.mjs writes it, so a later lane note cannot put one back.
 *
 * Source of the list: the same files and the same matcher as the warn hook: the dataset and the eval config (the holdout ids) and the tracked gold
 * folder (the gold ids: card coord-content-scan-followups, item gold ids). The matcher is scripts/github/lib/holdout-ids.mjs (imported, not
 * copied). The file and folder names are repeated here (the hook readers are TypeScript: shared/holdout-ids.ts and shared/gold-ids.ts) and tests
 * tie them to the hook text. The sha-prefix rule of the
 * hook (holdout-scan.ts countHits) is repeated in shaHit below and a test ties it to the hook text too.
 *
 * Card coord-board-mask-ids: render-board masks every lane text at the SOURCE (maskLaneRows, right after the DB read, before any escape, JSON or
 * cut), and finishPage stays the belt. Renderer rule: count listed ids on the display text (entities decoded, JSON strings parsed, fullwidth
 * and zero-width forms folded), not only on the escaped source; any count fails closed.
 *
 * Card board-mcp-p1-read-core: maskDeep and countDeep cover a whole answer, any shape (the board MCP and the /board page). The caller runs maskDeep,
 * then countDeep on the result, and sends nothing when the count is above 0. They use maskText and countText below: the same matcher, no second one.
 *   - A list of ids that is missing, empty or holds a value that is no text throws code LISTED_IDS. No answer goes out unchecked.
 *   - Two keys that mask to the same text both stay, in the order of the object: "<text>", "<text>-2", "<text>-3". A number that is a key already is skipped.
 *   - A key such as __proto__ is an ordinary key. It is defined, never assigned, so no prototype changes and no value is lost.
 *   - A value that JSON would change or drop in silence (a function, a symbol, a bigint, NaN, Infinity, a Date, a Map, any class instance), a cycle, and
 *     more than 200 levels throw code MASK_INPUT with a fixed text. undefined stays, and JSON leaves it out as it always does. The same object in two
 *     places is no cycle.
 *
 * Nothing here prints, returns in a message or logs an id. A caller gets counts (masked, left, bytes) and fixed texts. The token holds no digit and
 * no hex run, so the matcher never counts it, and it stays valid inside JSON strings, HTML attributes and link paths.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkGoldShape, checkHoldoutShape, countIdsIn, holdoutIdsOf } from '../github/lib/holdout-ids.mjs';

export const DATASET_REL = '.claudedocs/2026-11-01-pr-review-dataset.json';
export const EVAL_CONFIG_REL = 'scripts/eval/review-eval/config.json';
/** The tracked gold answer keys and the one json file of that folder with no rows (the hook repeats both: .claude/hooks/src/shared/gold-ids.ts; a test ties them). */
export const GOLD_DIR_REL = 'scripts/eval/review-eval/gold';
export const GOLD_NON_ROW_FILES = Object.freeze(['escape-baseline.json']);
export const TOKEN = 'masked-id';

const MSG_BAD = 'the listed id list could not be read';
const MSG_ABSENT = 'the listed id list is absent';
const MSG_EMPTY = 'the listed id list is empty';
const LINE_NO_PAGE = 'render-board: the listed-id list could not be read; no page written';
const LINE_LEFT = 'render-board: a listed id is left after the mask; no page written';
const LINE_NOTE = 'render-board: note: this board has no listed-id list; the page is not masked';

const LINE_JSON = 'render-board: a JSON data block of the page does not parse; no page written';

// Every hex run of 7 or more: the run set of countIdsIn (holdout-ids.mjs hexRuns). A run over 40 holds a sha anywhere inside it.
const HEX_RUN = /(?<![0-9a-f])[0-9a-f]{7,}(?![0-9a-f])/gi;
const DIGIT_RUN = /\d+/g;
const isShaId = (id) => /^[0-9a-f]{7,40}$/i.test(id) && /[a-f]/i.test(id);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function listError(kind, message) {
  const e = new Error(message);
  e.kind = kind;
  return e;
}

/**
 * The listed ids of the board root `root`: the holdout ids of the dataset and the eval config in it, and the gold ids of its gold folder (card
 * coord-content-scan-followups, item gold ids). `read` is the file reader and `list` the folder lister (passed in, so a test needs no disk).
 * A gold folder that does not exist adds no id; one that exists and cannot be read, or holds a broken file, is kind 'bad'.
 * Throws an Error with `.kind` ('absent' when the dataset file does not exist, 'bad' for any other read or parse problem or a missing config,
 * 'empty' for no ids) and a fixed message that holds no file content.
 */
export function readIdList(root, read = (p) => readFileSync(p, 'utf8'), list = (d) => readdirSync(d)) {
  let datasetText;
  try {
    datasetText = read(join(root, DATASET_REL));
  } catch (err) {
    if (err && err.code === 'ENOENT') throw listError('absent', MSG_ABSENT);
    throw listError('bad', MSG_BAD);
  }
  let ds;
  let cfg;
  let ids;
  try {
    ds = JSON.parse(datasetText);
    cfg = JSON.parse(read(join(root, EVAL_CONFIG_REL)));
    ids = holdoutIdsOf(ds, cfg);
  } catch {
    throw listError('bad', MSG_BAD);
  }
  if (!Array.isArray(ids) || ids.length === 0) throw listError('empty', MSG_EMPTY); // before the shape check: an empty list stays "empty"
  try {
    checkHoldoutShape(ds, cfg); // a renamed field gives a short list that passes ids unseen
  } catch {
    throw listError('bad', MSG_BAD);
  }
  return [...new Set([...ids, ...readGoldIds(root, read, list)])];
}

/** The gold ids of the gold folder of `root`: [] when the folder does not exist, kind 'bad' when it cannot be read or holds a broken file. */
function readGoldIds(root, read, list) {
  const dir = join(root, GOLD_DIR_REL);
  let names;
  try {
    names = list(dir);
  } catch (err) {
    if (err && err.code === 'ENOENT') return [];
    throw listError('bad', MSG_BAD);
  }
  try {
    const files = names.filter((n) => n.endsWith('.json') && !GOLD_NON_ROW_FILES.includes(n)).map((n) => JSON.parse(read(join(dir, n))));
    return checkGoldShape(files); // throws on a wrong shape, else the ids
  } catch {
    throw listError('bad', MSG_BAD);
  }
}

/** The stored shas of the list: 7 to 40 hex characters with at least one letter (the rule of holdout-scan.ts countHits). */
function shasOf(ids) {
  return ids.filter((id) => /^[0-9a-f]{7,40}$/i.test(id) && /[a-f]/i.test(id)).map((s) => s.toLowerCase());
}

/**
 * A hex run hits by the rule of countIdsIn (holdout-ids.mjs:94): a run of 7 to 40 when a stored sha starts with it or it starts with a stored
 * sha; a longer run when it holds a stored sha anywhere inside it.
 */
function shaHit(run, shas) {
  const r = run.toLowerCase();
  return r.length > 40 ? shas.some((s) => r.includes(s)) : shas.some((s) => s.startsWith(r) || r.startsWith(s));
}

/**
 * How many listed ids stand in `text`: exactly countIdsIn, the matcher of the push gate, commit-preflight and holdout-scan (card
 * coord-board-mask-ids: a second sha rule here had drifted from it and missed hex runs over 40). A number, never an id.
 */
export function countListed(text, ids) {
  return countIdsIn(String(text ?? ''), Array.isArray(ids) ? ids : []);
}

/** Replaces each match of `re` in `text` that `listed(match, at, text)` accepts with TOKEN. Returns { text, n }. */
function replaceWhere(text, re, listed) {
  let n = 0;
  const out = text.replace(re, (m, ...rest) => {
    const at = rest[rest.length - 2];
    if (!listed(m, at, text)) return m;
    n += 1;
    return TOKEN;
  });
  return { text: out, n };
}

/**
 * The text with every listed id replaced by TOKEN, and how many were replaced. Pure: no file, no output. Exactly as wide as countIdsIn (card
 * coord-board-mask-ids, seat ruling: parity): the masked text has a count of 0, and a text with a count of 0 is not changed. Three passes,
 * longest form first:
 *   1. every id that is not digits and not a sha (a <pr>:<id> key, a non-digit comment id), longest first, in any letter case, where the
 *      tokenHit boundary of countIdsIn holds (no 0-9 and no a-f on either side). Each key is searched on its own: "7:<key>" holds the key;
 *   2. the shas: every hex run of 7 or more that the sha rule accepts (shaHit), the whole run;
 *   3. the digit ids, only where countIdsIn accepts the run in its place (a short number after #, PR, pull/; a long id anywhere).
 */
export function maskListed(text, ids) {
  const src = String(text ?? '');
  if (src === '' || !Array.isArray(ids) || ids.length === 0) return { text: src, masked: 0 };
  const shas = shasOf(ids);
  const digits = new Set(ids.filter((id) => /^\d+$/.test(id)));
  const words = ids
    .filter((id) => typeof id === 'string' && id !== '' && !isShaId(id) && !/^\d+$/.test(id))
    .sort((a, b) => b.length - a.length);
  let total = 0;

  let out = { text: src, n: 0 };
  for (const w of words) {
    // 'u' too: the matcher lowercases with toLowerCase, which folds the Kelvin sign to k; /i alone does not (critic pass 2, item 6).
    out = replaceWhere(out.text, new RegExp(`(?<![0-9a-f])${escapeRe(w)}(?![0-9a-f])`, 'giu'), () => true);
    total += out.n;
  }
  out = replaceWhere(out.text, HEX_RUN, (m) => shaHit(m, shas));
  total += out.n;
  out = replaceWhere(out.text, DIGIT_RUN, (m, at, whole) => {
    if (!digits.has(m)) return false;
    // The matcher decides, on the run and the 8 characters before it (the context rule of countIdsIn): the same rule as the hook.
    return countIdsIn(whole.slice(Math.max(0, at - 8), at + m.length), [m]) > 0;
  });
  total += out.n;
  return { text: out.text, masked: total };
}

const LANE_TEXT = ['title', 'scope', 'note', 'track', 'branch', 'done_when', 'rationale', 'blocked_reason'];
const SESSION_LANE_TEXT = ['title', 'scope', 'note'];

/** The text as a reader sees it: compatibility forms folded (fullwidth digits), invisible marks removed, each white-space run one space. */
export const readerView = (s) => s.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/\s+/g, ' ');

/** One private-use character that the text does not hold, or '' when it holds all of them. */
const freeMark = (s) => { for (let c = 0xe000; c < 0xf8ff; c++) if (!s.includes(String.fromCharCode(c))) return String.fromCharCode(c); return ''; };

/**
 * The views of one text in which the matcher can find an id: as written, and as a reader sees it (white space collapsed, invisible marks gone), each with
 * and without the token in it. The token ends in a hex letter, so right after it a sha or a word id is part of a longer run and the matcher does not see
 * it (CodeRabbit CLI runs: a folded sha on agentic-os-listed-id-mask, a plain one on 2026-12-23). `mark` stands in for the token: no digit, no hex
 * letter, no ":" and no white space.
 */
function viewsOf(text, mark) {
  const bare = text.split(TOKEN).join(mark);
  return new Set([bare, text, readerView(bare), readerView(text)]);
}

/** How many characters of a text stand outside the token and the mark. */
const restOf = (text, mark) => text.split(TOKEN).join(mark).split(mark).join('').length;

/**
 * One text, masked in every view, until no view holds a listed id. One pass is not enough: "PR", 7 spaces, a number escapes the 8-character look-back of
 * the matcher (critic pass 2, item 1), and a mask can bring out the id next to it. Never "the bigger count": on equal counts that kept the raw text and
 * left an id that only the reader view finds (CodeRabbit CLI run 1, agentic-os-listed-id-mask). countText looks at the same views: what the mask leaves,
 * the last check does not find. The text becomes the token alone (fail closed) when no character is free for the mark, and when a mask takes nothing
 * away from its view: an id such as "id" stands in the token itself, and the text would grow for ever (critic, 2026-12-23). Compare inside one view:
 * the reader view alone can make a text longer ("…" gives three dots). Returns { text, masked }.
 */
export function maskText(text, ids) {
  let now = String(text ?? '');
  let masked = 0;
  const mark = freeMark(now);
  if (mark === '') return { text: TOKEN, masked: 1 };
  for (;;) {
    let view;
    let hit;
    for (view of viewsOf(now, mark)) {
      hit = maskListed(view, ids);
      if (hit.masked > 0) break;
    }
    if (hit.masked === 0) return { text: now, masked };
    masked += hit.masked;
    if (restOf(hit.text, mark) >= restOf(view, mark)) return { text: TOKEN, masked };
    now = hit.text.split(mark).join(TOKEN);
  }
}

/**
 * Masks, in place, every lane text the page shows, at the source: right after the DB read, before any HTML escape, JSON.stringify or cut
 * (card coord-board-mask-ids; the kb-data JSON block and the cut session lines hid ids from a page-level mask). Fields: lane title, scope,
 * note, track; session working_on and its lanes' title, scope, note; event body. Ids, uuids and times are not text and stay. Returns the
 * count masked. The rows are the render's own copy: nothing writes them back to the lane database.
 */
export function maskLaneRows({ lanes = [], sessions = [], events = [] } = {}, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  let n = 0;
  const field = (row, key) => {
    if (!row || typeof row[key] !== 'string' || row[key] === '') return;
    const m = maskText(row[key], ids);
    if (m.masked > 0) { row[key] = m.text; n += m.masked; }
  };
  for (const l of lanes) for (const k of LANE_TEXT) field(l, k);
  for (const s of sessions) {
    field(s, 'working_on');
    for (const l of Array.isArray(s?.lanes) ? s.lanes : []) for (const k of SESSION_LANE_TEXT) field(l, k);
  }
  for (const e of events) field(e, 'body');
  return n;
}

// ---------------------------------------------------------------- a whole answer

/** Objects and lists inside each other, at most. JSON.stringify of a much deeper value ends in a stack error with no useful text. */
const MAX_DEPTH = 200;
const MSG_LIST = 'the listed id list is missing, empty or not a list of texts; the answer was not checked';
const MSG_KIND = 'the answer holds a value that JSON cannot hold; it was not checked';
const MSG_CYCLE = 'the answer holds itself (a cycle); it was not checked';
const MSG_DEEP = 'the answer is too deep; it was not checked';

const coded = (code, message) => Object.assign(new Error(message), { code });

/** The list, or an Error with code LISTED_IDS. One value that is not a text is enough: countIdsIn skips such an id in silence. */
function checkIds(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((id) => typeof id === 'string' && id !== '')) throw coded('LISTED_IDS', MSG_LIST);
  return ids;
}

const isPlain = (v) => { const p = Object.getPrototypeOf(v); return p === null || Object.getPrototypeOf(p) === null; };

/** The key for `name` in `out`: itself, else "<name>-2", "-3" ... The first text that is neither in `out` nor a key of the source object. */
function freeKey(name, out, source) {
  if (!Object.hasOwn(out, name)) return name;
  let n = 2;
  while (Object.hasOwn(out, `${name}-${n}`) || Object.hasOwn(source, `${name}-${n}`)) n += 1;
  return `${name}-${n}`;
}

/**
 * A copy of `value` with `onText` on each string and each key, and `onNumber` on each number. Equal keys, __proto__, a cycle, the depth and a value that
 * JSON cannot hold: see the header of this file.
 */
function copyDeep(value, onText, onNumber) {
  const open = new Set(); // the objects above the present one
  const within = (v, make) => {
    if (open.has(v)) throw coded('MASK_INPUT', MSG_CYCLE);
    if (open.size >= MAX_DEPTH) throw coded('MASK_INPUT', MSG_DEEP);
    open.add(v);
    const out = make();
    open.delete(v);
    return out;
  };
  const copyObject = (v) => {
    const out = {};
    for (const [key, inner] of Object.entries(v)) {
      Object.defineProperty(out, freeKey(onText(key), out, v), { value: walk(inner), enumerable: true, writable: true, configurable: true });
    }
    return out;
  };
  const walk = (v) => {
    if (typeof v === 'string') return onText(v);
    if (Number.isFinite(v)) return onNumber(v);
    if (v === null || v === undefined || typeof v === 'boolean') return v;
    if (Array.isArray(v)) return within(v, () => Array.from(v, walk));
    if (typeof v !== 'object' || !isPlain(v)) throw coded('MASK_INPUT', MSG_KIND);
    return within(v, () => copyObject(v));
  };
  return walk(value);
}

/** Listed ids in the views of a text (viewsOf). Counts only: 0 means that no view holds one. An id can count more than once. */
function countText(text, ids) {
  let n = 0;
  for (const view of viewsOf(text, '|')) n += countListed(view, ids);
  return n;
}

/**
 * Stands between two texts that are checked in one call of the matcher. No id and no context word can reach across it: "|" is no digit, no hex letter,
 * no ":" and no white space, and the line breaks keep it apart from the texts. So one call over many texts finds an id exactly when one of them has it.
 */
const BETWEEN = '\n|\n';
const countTexts = (texts, ids) => countText(texts.join(BETWEEN), ids);

/** The texts that hold a listed id: all of them in one call, then each half of a part that has a hit. One call for each text took 1.7 s on a board of 500. */
function textsWithIds(texts, ids) {
  if (texts.length === 0 || countTexts(texts, ids) === 0) return [];
  if (texts.length === 1) return texts;
  const half = texts.length >> 1;
  return [...textsWithIds(texts.slice(0, half), ids), ...textsWithIds(texts.slice(half), ids)];
}

/** Every different string, key and number (as bare text) of a value. Throws as copyDeep does. */
function textsOf(value) {
  const texts = new Set();
  copyDeep(value, (s) => { texts.add(s); return s; }, (n) => { texts.add(String(n)); return n; });
  return [...texts];
}

/**
 * A copy of `value` with every listed id replaced by TOKEN in each string and each key (maskText: both passes on one text). The input is not changed. A
 * list that is missing, empty or holds a value that is no text throws code LISTED_IDS. Returns { value, masked }.
 *
 * A JSON number becomes the text TOKEN exactly when its digits as bare text count in countListed, so with 7 digits or more. Do not widen this: listed
 * short numbers collide with lease seconds and counters, and holdout-ids.mjs states that a bare small number never matches (seat ruling, 2026-12-22).
 */
export function maskDeep(value, ids) {
  checkIds(ids);
  const texts = textsOf(value);
  // A text that holds the token already goes to maskText too: a folded sha glued to the token is found only after the swap in it.
  const glued = texts.filter((s) => s.includes(TOKEN));
  const found = new Map([...glued, ...textsWithIds(texts.filter((s) => !s.includes(TOKEN)), ids)].map((s) => [s, maskText(s, ids)]));
  let masked = 0;
  const copy = copyDeep(value, (s) => {
    const m = found.get(s);
    if (m === undefined) return s;
    masked += m.masked;
    return m.text;
  }, (n) => {
    if (!found.has(String(n))) return n;
    masked += 1;
    return TOKEN;
  });
  return { value: copy, masked };
}

/**
 * How many listed ids an answer still holds: in its strings, keys and numbers as they are, and in the whole JSON text. Each view misses a case that the
 * other finds, because JSON writes some characters as an escape: a line break hides the "PR" before a number, and the letters of an escape can complete
 * an id. Send nothing when it is above 0. An id can count more than once: only 0 has a meaning. Throws as maskDeep does.
 */
export function countDeep(value, ids) {
  checkIds(ids);
  return countTexts(textsOf(value), ids) + countText(JSON.stringify(value) ?? '', ids);
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·' };

/** The text as a browser shows it, entities decoded ONCE (a literal "&amp;#35;" stays text). A bad code point becomes U+FFFD, never a throw. */
function decodeOnce(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== '#') return Object.hasOwn(NAMED, e.toLowerCase()) ? NAMED[e.toLowerCase()] : all;
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '�';
  });
}

/** The string values of every application/json block, as a list; null when a block does not parse. An empty block holds no data. */
function jsonStrings(html) {
  const out = [];
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    if (m[1].trim() === '') continue;
    let v;
    try { v = JSON.parse(m[1]); } catch { return null; }
    const walk = (x) => {
      if (typeof x === 'string') out.push(x);
      else if (x !== null && typeof x === 'object') for (const y of Object.values(x)) walk(y);
    };
    walk(v);
  }
  return out;
}

/**
 * The last step of a render: mask the whole page, check the whole page again, and say what to do.
 *   board `defaultBoard` (continuous-claude): any list problem, or a hit left after the mask, is exit 3 and no page.
 *   any other board: an ABSENT list (a board root has none by design) renders unmasked with one note line; a list that is present but bad or
 *   empty, or a hit left after the mask, is exit 3 and no page.
 * `readList` returns the ids or throws (see readIdList). `mask` and `count` are injectable for a test. Returns
 * { ok, html, exit, line, masked, left, bytes }. The lines hold no id.
 */
export function finishPage({ html, board, defaultBoard, readList, mask = maskListed, count = countListed }) {
  const fail = (line) => ({ ok: false, html: null, exit: 3, line, masked: 0, left: null, bytes: 0 });
  let ids;
  try {
    ids = readList();
  } catch (err) {
    if (err && err.kind === 'absent' && board !== defaultBoard) {
      return { ok: true, html, exit: 0, line: LINE_NOTE, masked: 0, left: null, bytes: Buffer.byteLength(html) };
    }
    return fail(LINE_NO_PAGE);
  }
  if (!Array.isArray(ids) || ids.length === 0) return fail(LINE_NO_PAGE);
  const m = mask(html, ids);
  // Count what the reader sees, not only the source (card coord-board-mask-ids, D3): the HTML as written, the HTML with entities decoded once,
  // its reader view (fullwidth folded, invisible marks gone, white space collapsed), and each string value of each JSON data block on its own
  // (and its reader view; one by one, so a context cannot cross two fields). Count only, never masked: a hit in any view is exit 3, no page.
  const strings = jsonStrings(m.text);
  if (strings === null) return fail(LINE_JSON);
  const decoded = decodeOnce(m.text);
  const views = [m.text, decoded, readerView(decoded)];
  for (const s of strings) views.push(s, readerView(s));
  const left = views.reduce((sum, v) => sum + count(v, ids), 0);
  if (left > 0) return fail(LINE_LEFT);
  const bytes = Buffer.byteLength(m.text);
  return { ok: true, html: m.text, exit: 0, line: `masked ${m.masked}, left 0, bytes checked ${bytes}`, masked: m.masked, left: 0, bytes };
}

/**
 * kanban-place -- the helpers of the board page's card form, shared by the server and the browser.
 *
 * ONE SOURCE, TWO SURFACES. render-board.mjs imports these and also inlines their source text into the page; the tests import the
 * very same functions, so no copy of the logic exists anywhere. For that reason each function must stay self-contained: no imports,
 * no outer-scope names (they may call each other), plain ES5 (it runs in a browser as-is).
 *
 * Which column a card sits in is NOT here: board-columns.mjs decides that on the server, once.
 */

/** Milliseconds for an ISO-ish string, NaN when it is not a date. */
function stampMs(v) {
  if (typeof v !== 'string' || !v) return NaN;
  return Date.parse(v);
}

/**
 * Has Dave changed this doc since the sync last applied it?
 * Works for `cards/<lane>` docs and for `kanban/board`.
 * Pending = no usable syncedAt, or updatedAt is later than syncedAt.
 * Compares instants, not strings: the sync may write another ISO format.
 */
function isPending(doc) {
  if (!doc || typeof doc !== 'object') return false;
  var s = stampMs(doc.syncedAt);
  if (isNaN(s)) return true;
  var u = stampMs(doc.updatedAt);
  return !isNaN(u) && u > s;
}

/** { kind: 'none' | 'pending' | 'synced', at, result } for the card chip. */
function syncState(doc) {
  if (!doc || typeof doc !== 'object') return { kind: 'none', at: '', result: '' };
  if (isPending(doc)) return { kind: 'pending', at: '', result: '' };
  return { kind: 'synced', at: doc.syncedAt, result: typeof doc.syncResult === 'string' ? doc.syncResult : '' };
}

/** FNV-1a, 32 bit, over UTF-16 code units. 8 lowercase hex digits. */
function fnv1a(str) {
  var h = 0x811c9dc5;
  var s = String(str);
  for (var i = 0; i < s.length; i++) {
    h = (h ^ s.charCodeAt(i)) >>> 0;
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8);
}

/**
 * Hash of the fields a Plain English answer was written from
 * (title, scope, state, last note). JSON keeps the field boundaries, so
 * moving text from one field to the next changes the hash. The length tail
 * makes a 32 bit collision on different-length input much less likely.
 */
function hashFields(parts) {
  var clean = [];
  for (var i = 0; i < parts.length; i++) clean.push(parts[i] === null || parts[i] === undefined ? '' : String(parts[i]));
  var text = JSON.stringify(clean);
  return fnv1a(text) + '-' + text.length.toString(36);
}

/**
 * The status the form starts from. The saved card status counts only while the card
 * is pending (Dave changed it after the last sync). A synced status is history: the
 * lane may have moved since, so the live lane state is the baseline then.
 */
function cardBase(doc, laneState) {
  var four = ['backlog', 'ready', 'blocked', 'done'];
  if (doc && typeof doc === 'object' && four.indexOf(doc.status) >= 0 && isPending(doc)) return doc.status;
  return four.indexOf(laneState) >= 0 ? laneState : '';
}

/**
 * The fields Save must write: only what Dave changed, never `active`.
 *
 * doc       : the saved `cards/<lane>` body, or null.
 * form      : { status, note, question } as typed. status '' means "keep current".
 * laneState : the lane's state when the page was drawn.
 *
 * The status baseline is the saved status while the card is pending, else the lane state. An active lane
 * never gets a status. Note and question are trimmed and cut at 1000 characters.
 *
 * laneBand  : the lane's band when the page was drawn ('P0', 'P1', 'P2' or null). Optional.
 * form.band : 'P0', 'P1', 'P2' or 'none' (clear). '' means "keep current". Written only when it differs from the
 *             baseline: a pending saved band (bandAt, else updatedAt, later than syncedAt), else the lane band ('none' when the lane has none). The planner gates
 *             an active or held lane, so this does not.
 */
function cardDiff(doc, form, laneState, laneBand) {
  var d = doc && typeof doc === 'object' ? doc : {};
  var f = form && typeof form === 'object' ? form : {};
  var four = ['backlog', 'ready', 'blocked', 'done'];
  var bands = ['P0', 'P1', 'P2', 'none'];
  var out = {};
  var base = cardBase(doc, laneState);
  if (laneState !== 'active' && typeof f.status === 'string' && four.indexOf(f.status) >= 0 && f.status !== base) out.status = f.status;
  var bandBase = bands.indexOf(laneBand) >= 0 ? laneBand : 'none';
  if (bands.indexOf(d.band) >= 0 && isPending({ updatedAt: d.bandAt || d.updatedAt, syncedAt: d.syncedAt })) bandBase = d.band;
  if (typeof f.band === 'string' && bands.indexOf(f.band) >= 0 && f.band !== bandBase) out.band = f.band;
  var keys = ['note', 'question'];
  for (var i = 0; i < keys.length; i++) {
    var was = typeof d[keys[i]] === 'string' ? d[keys[i]].trim() : '';
    var now = typeof f[keys[i]] === 'string' ? f[keys[i]].trim().slice(0, 1000) : null;
    if (now !== null && now !== was) out[keys[i]] = now;
  }
  return out;
}

/**
 * The prompt for the Plain English button. The sample call has no memory, so
 * it carries everything: who reads it, the lane's facts, its column neighbours,
 * and the exact answer shape.
 *
 * lane   : { id, title, track, state, priority, holder, scope, note }
 * others : ids of the other lanes in the same column.
 */
function plainPrompt(lane, others) {
  var l = lane && typeof lane === 'object' ? lane : {};
  function val(v, max) {
    if (v === null || v === undefined || v === '') return 'not set';
    return String(v).replace(/\s+/g, ' ').slice(0, max || 400);
  }
  var ids = [];
  var list = Array.isArray(others) ? others : [];
  for (var i = 0; i < list.length && i < 20; i++) ids.push(String(list[i]));
  var more = list.length - ids.length;
  var near = ids.length ? ids.join(', ') + (more > 0 ? ' and ' + more + ' more' : '') : 'none';
  return [
    'You are helping Dave. Dave owns the CCv3 harness, a set of tools and rules that configure Claude Code sessions. He reads fast and is not deep in the code.',
    'A "lane" is one unit of work on his board. Explain this lane.',
    '',
    'Lane id: ' + val(l.id),
    'Title: ' + val(l.title),
    'Track: ' + val(l.track),
    'State: ' + val(l.state),
    'Priority number (lower is sooner): ' + val(l.priority),
    'Held by session: ' + val(l.holder),
    'Scope (files or areas it touches): ' + val(l.scope),
    'Last note: ' + val(l.note, 600),
    'Other lanes in the same column: ' + near,
    '',
    'Answer with exactly three short parts, each on its own line, with these labels:',
    'What it is: <one or two plain sentences>',
    'Why it matters: <what breaks or waits without it>',
    'Related to: <other lanes, PRs or files, each explained in a few words>',
    '',
    'Use plain words. No jargon. Use a code name only if you explain it. Use only the facts above, and say "not known" when one is missing. Keep the whole answer under 100 words.',
  ].join('\n');
}

/**
 * Does the page db belong to another board? The doc `kanban/board` carries the stamp.
 * Every artifact has its own db, but a page published to the wrong artifact would find another board's card notes there and write
 * into them. The page stamps `board` before its first save and refuses a db stamped with another board.
 * A doc with no `board` field is an old doc: allowed, and the next save adds the field.
 * Fails closed: a stamp that is not exactly the page's board (null, a number, other case) counts as foreign.
 */
function boardMismatch(doc, board) {
  if (!doc || typeof doc !== 'object' || !Object.prototype.hasOwnProperty.call(doc, 'board')) return false;
  return doc.board !== board;
}

/**
 * How the page writes `kanban/board`: 'update' when the doc exists, 'set' only to create it.
 * `set` replaces the whole doc, so on an existing doc it would drop what the sync wrote there.
 */
function boardWriteKind(doc) {
  return doc && typeof doc === 'object' ? 'update' : 'set';
}

/**
 * Does the card show "Done, waiting for sync"? The saved card says done, Dave changed it after the last sync,
 * and the lane is not done yet. After the sync, or on a lane that is done, the chip is gone.
 */
function doneChip(doc, laneState) {
  return isPending(doc) && doc.status === 'done' && laneState !== 'done';
}

export { stampMs, isPending, syncState, fnv1a, hashFields, cardBase, cardDiff, plainPrompt, boardMismatch, boardWriteKind, doneChip };

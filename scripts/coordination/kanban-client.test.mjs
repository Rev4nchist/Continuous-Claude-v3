/**
 * kanban-client.test -- runs the real browser half of the Priorities kanban (kanban-client.js) in a vm, against a fake DOM
 * and a fake artifact `db`, and checks what the page WRITES. A headless run has no `window.claude`, so this is the only
 * check of the page-side save before Dave edits a card on a published page.
 *
 * The source is assembled the way render-board.mjs inlines it: the helper functions of kanban-place.mjs as text, then
 * `var LATER_CAP` and `var KB_BOARD`, then kanban-client.js. (A test in render-board.test.mjs checks that the rendered page inlines the same helpers.)
 * The fake db keeps the documented contract of db.d.ts: `set` replaces the whole doc, `update` merges nested objects and
 * replaces arrays, and `update` on a missing doc rejects `invalid_argument`.
 *
 * The page moves no card: which column a card sits in is tested in board-columns.test.mjs.
 *
 * How the board guard can fail, one test each:
 *   - a page published to the wrong artifact shows or saves card notes of another board (guard on load)
 *   - the other board's stamp arrives live, or between the first read and the first save (guard on snapshot and on the pre-write read)
 *   - the page never stamps `board`, stamps it with a `set` that drops what the doc held, or stamps it on every save
 *   - a stamp that fails is ignored and the card is written into an unguarded db
 *
 * How the card buttons can fail, one or two tests each:
 *   - Done writes more than {status, updatedAt} (an unsaved note), runs while saving or twice or before the cards loaded
 *   - the Done flag shows only on the device that tapped, or shows after the sync
 *   - Undo writes '' or the lane state read at render, not the status that was pending before Done, or leaves the flag up
 *   - the Status select or Save button fall out of step with the saved doc after Done or Undo
 *   - a Done write that fails looks like it worked
 *
 * How the columns can fail on the phone:
 *   - init throws because the collapse list names a column the page lacks
 *   - In progress starts closed, or Blocked starts open
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as place from './kanban-place.mjs';
import { placeBoard } from './board-columns.mjs';
import { stripClientComments } from './kanban-strip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The behaviour tests run the text the page ships (render-board.mjs strips the comments with this same function). RAW is the file itself.
const RAW = fs.readFileSync(path.join(HERE, 'kanban-client.js'), 'utf8');
const CLIENT = stripClientComments(RAW);
/** Every element.focus() the page made, in order. Cleared by openPage. */
const focusLog = [];
/** PR-M2: what a By band row tap did, in order: 'view:<v>,<save>' from window.lbSetView and 'scroll:<id>:<opts>' from scrollIntoView. Cleared by openPage. */
const navLog = [];
/** The state of the page at the moment of the last scrollIntoView, so a test can check the scroll came after every layout change. */
let atScroll = null;
// The cap is a constant of the page generator. The test reads it, so a change there cannot leave this file on another number.
const LATER_CAP = Number(/const LATER_CAP = (\d+);/.exec(fs.readFileSync(path.join(HERE, 'render-board.mjs'), 'utf8'))?.[1]);
const HELPERS = [
  place.stampMs, place.isPending, place.syncState, place.fnv1a, place.hashFields, place.cardBase, place.cardDiff,
  place.plainPrompt, place.boardMismatch, place.boardWriteKind, place.doneChip,
];
const DOC = 'kanban/board';
const SYNCED = '2026-11-04T10:00:00.000Z';
const APPLIED = { next: ['a1', 'a2'], later: ['a3'], waiting: [] };

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function merge(into, from) {
  const out = { ...into };
  for (const [k, v] of Object.entries(from)) out[k] = isObj(v) && isObj(out[k]) ? merge(out[k], v) : clone(v);
  return out;
}

/** The artifact db, as documented in db.d.ts. `log` holds every write the page tried, rejected ones too. */
function fakeDb(initial = {}, { liveDoc = true, getFails = null, cardsSilent = false } = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, clone(v)]));
  const listeners = new Map();
  const log = [];
  let cardSubs = 0;
  let cardUnsubs = 0;
  const cardListeners = [];
  let heldGets = null;
  let writeFails = null;
  const snap = (p) => ({ id: p.split('/').pop(), exists: store.has(p), data: () => clone(store.get(p)), metadata: { fromCache: false, hasPendingWrites: false } });
  const notify = (p) => { for (const next of listeners.get(p) || []) next(snap(p)); };
  const ref = (p) => ({
    path: p,
    get: () => {
      if (getFails) return Promise.reject(getFails);
      if (heldGets) return new Promise((resolve) => heldGets.push(() => resolve(snap(p))));
      return Promise.resolve(snap(p));
    },
    set(data) {
      if (writeFails) { log.push({ op: 'set', path: p, data: clone(data), rejected: true }); return Promise.reject(writeFails); }
      log.push({ op: 'set', path: p, data: clone(data) });
      store.set(p, clone(data));
      notify(p);
      return Promise.resolve();
    },
    update(data) {
      if (writeFails) { log.push({ op: 'update', path: p, data: clone(data), rejected: true }); return Promise.reject(writeFails); }
      if (!store.has(p)) {
        log.push({ op: 'update', path: p, data: clone(data), rejected: true });
        return Promise.reject({ code: 'invalid_argument', message: 'no such document' });
      }
      log.push({ op: 'update', path: p, data: clone(data) });
      store.set(p, merge(store.get(p), clone(data)));
      notify(p);
      return Promise.resolve();
    },
    onSnapshot(next) {
      listeners.set(p, [...(listeners.get(p) || []), next]);
      // liveDoc: false is a page whose realtime stream has not answered yet: the load alone must already refuse a foreign doc.
      if (liveDoc) Promise.resolve().then(() => next(snap(p)));
      return () => {};
    },
  });
  const cardSnap = (docs) => ({ docs: Object.entries(docs).map(([id, data]) => ({ id, data: () => clone(data) })) });
  return {
    api: {
      doc: ref,
      collection: () => ({
        doc: (id) => ref(`cards/${id}`),
        onSnapshot(next) {
          cardSubs += 1;
          const sub = { next, live: true };
          cardListeners.push(sub);
          if (!cardsSilent) Promise.resolve().then(() => next({ docs: [] }));
          return () => { if (sub.live) cardUnsubs += 1; sub.live = false; };
        },
      }),
    },
    log,
    /** How many times the page subscribed to the card notes. */
    cardSubs: () => cardSubs,
    /** How many times the page cancelled its card-notes subscription. */
    cardUnsubs: () => cardUnsubs,
    /** The card docs change; only a subscription that was not cancelled hears it. */
    pushCards(docs) { for (const l of cardListeners) if (l.live) l.next(cardSnap(docs)); },
    /** A card snapshot already queued when the subscription was cancelled: it still reaches the page. */
    pushCardsLate(docs) { for (const l of cardListeners) l.next(cardSnap(docs)); },
    /** From now on a read waits until releaseGets(): a lock can then land while the page waits for it. */
    holdGets() { heldGets = []; },
    /** The waiting reads answer with the doc as it is now. */
    releaseGets() { const waiting = heldGets || []; heldGets = null; for (const r of waiting) r(); },
    /** A write by another device that this page has not been told about (no snapshot). */
    /** From now on every write rejects with this error (null: writes work again). */
    failWrites(err) { writeFails = err; },
    seed: (p, data) => store.set(p, clone(data)),
    remove: (p) => store.delete(p),
    /** A write by another device that reaches the page by snapshot. */
    push(p, data) { store.set(p, clone(data)); notify(p); },
    read: (p) => clone(store.get(p)),
    writes: () => log.filter((e) => !e.rejected),
  };
}

function stub({ attrs: seed = {}, ...extra } = {}) {
  const attrs = { ...seed };
  const handlers = {};
  return {
    attrs,
    handlers,
    children: [],
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (t, f) => { (handlers[t] = handlers[t] || []).push(f); },
    querySelector: () => stub(),
    querySelectorAll: () => [],
    closest: () => null,
    focus() { focusLog.push(this); },
    insertBefore() {},
    appendChild(node) { this.children.push(node); return node; },
    ...extra,
  };
}

const LANES = [
  { id: 'a1', state: 'ready', priority: 1, title: 'A1' },
  { id: 'a2', state: 'ready', priority: 2, title: 'A2' },
  { id: 'a3', state: 'backlog', priority: 3, title: 'A3' },
  { id: 'a4', state: 'done', priority: 4, title: 'A4' },
];

/** Opens the page and waits until the card notes have loaded (or the page has refused the db). */
async function openPage({ board = 'zz-a', doc = null, lanes = LANES, noDb = false, liveDoc = true, getFails = null, cardsSilent = false, raw = false, phone = false, coarse = phone, schedN = null, noLbSetView = false, schedCards = [], barH = 40 } = {}) {
  focusLog.length = 0;
  navLog.length = 0;
  atScroll = null;
  const db = fakeDb(doc ? { [DOC]: doc } : {}, { liveDoc, getFails, cardsSilent });
  const timers = [];
  const parts = new Map();
  /** One element per card and selector, so a test can read what the page painted into a field. */
  const partOf = (id, sel) => {
    const key = id + ' ' + sel;
    if (!parts.has(key)) parts.set(key, stub());
    return parts.get(key);
  };
  /** The flag box of each card: the element the page inserted before the card's controls. */
  const flagBoxes = new Map();
  const placed = placeBoard(lanes.map((l) => ({ held_now: true, ...l })), null).columns;
  const colName = (id) => Object.keys(placed).find((k) => placed[k].includes(id));
  const cardEls = new Map(lanes.filter((l) => l.state !== 'done').map((l) => [l.id, stub({
    attrs: { 'data-id': l.id, 'data-hash': 'h' },
    closest: (sel) => (sel === '.kcol' ? colEls.find((c) => c.attrs['data-col'] === colName(l.id)) : null),
    scrollIntoView(opts) {
      navLog.push('scroll:' + l.id + ':' + JSON.stringify(opts));
      atScroll = { view: navLog.some((e) => e.startsWith('view:')), detailHidden: partOf(l.id, '.kb-detail').hidden, collapsed: [...classes].filter(([, set]) => set.has('kb-collapsed')).map(([n]) => n), capped: classes.get('later').has('kb-capped') };
    },
    querySelector: (sel) => partOf(l.id, sel),
    insertBefore: (node) => { flagBoxes.set(l.id, node); },
  })]));
  for (const id of cardEls.keys()) partOf(id, '.kb-detail').hidden = true;
  const laterMore = stub();
  const schedParts = new Map();
  const schedEls = schedCards.map((id) => {
    const part = (sel) => { if (!schedParts.has(id + sel)) schedParts.set(id + sel, stub()); return schedParts.get(id + sel); };
    return stub({
      querySelector: (sel) => (sel === '.kb-id' ? { textContent: id } : part(sel)),
      scrollIntoView(opts) { navLog.push('scroll:' + id + ':' + JSON.stringify(opts)); },
      part,
    });
  });
  const classes = new Map();
  const colEls = ['progress', 'next', 'waiting', 'blocked', 'later', 'scheduled', 'done'].map((name) => stub({
    attrs: name === 'scheduled' && schedN !== null ? { 'data-col': name, 'data-n': String(schedN) } : { 'data-col': name },
    classList: (() => {
      const set = new Set();
      classes.set(name, set);
      return { add: (c) => set.add(c), remove: (c) => set.delete(c), toggle: (c, on) => (on === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : on ? set.add(c) : set.delete(c)), contains: (c) => set.has(c) };
    })(),
    querySelector: (sel) => (sel === '.lt-more' && name === 'later' ? laterMore : stub()),
    // The Scheduled column holds .kb-done-card items (no data-id): the id is the text of their .kb-id.
    querySelectorAll: (sel) => (name === 'scheduled' && sel === '.kb-done-card' ? schedEls : sel === '.kb-card' ? (placed[name] || []).map((id) => cardEls.get(id)) : []),
  }));
  const els = { 'kb-status': stub({ closest: (sel) => (sel === '.kb-bar' ? { offsetHeight: barH } : null) }), 'kb-live': stub(), 'kb-data': stub({ textContent: JSON.stringify(lanes) }) };
  // The By band block sits outside the board. A row has a .bb-id child that holds the lane id.
  els.bb = stub();
  els['kb-board'] = stub({
    querySelectorAll: (sel) => (sel === '.kb-card' ? [...cardEls.values()] : sel === '.kcol' ? colEls : []),
  });
  const document = {
    createElement: (tag) => { const el = stub(); el.tag = tag; return el; },
    getElementById: (id) => els[id] || null,
    documentElement: { style: { setProperty: (k, v) => { rootVars[k] = v; } } },
    addEventListener() {},
    visibilityState: 'visible',
  };
  const rootVars = {};
  const claude = { use: (name) => (name === 'db' && !noDb ? Promise.resolve(db.api) : Promise.resolve(null)) };
  const sandbox = {
    document,
    // phone: the (max-width:720px) query matches, as on a phone. coarse: the (pointer:coarse) query matches (a touch screen); it follows phone.
    // Without both the page sees a wide screen with a mouse and has no matchMedia.
    window: phone || coarse
      ? { claude, matchMedia: (q) => ({ matches: /pointer:\s*coarse/.test(q) ? coarse : phone, addEventListener() {} }) }
      : { claude },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
  };
  // The main page script defines window.lbSetView (the view switch). A page without it must not break the row tap.
  if (!noLbSetView) sandbox.window.lbSetView = (v, save) => { navLog.push('view:' + v + ',' + save); };
  const source = `${HELPERS.map((f) => f.toString()).join('\n')}\nvar LATER_CAP = ${LATER_CAP};\nvar KB_BOARD = ${JSON.stringify(board)};\n${raw ? RAW : CLIENT}`;
  vm.runInNewContext(source, sandbox, { filename: 'kanban-client.inlined.js' });
  await settle();
  return {
    db,
    status: () => els['kb-status'].textContent,
    /** The last element the page focused. */
    lastFocus: () => focusLog[focusLog.length - 1] || null,
    focusCount: () => focusLog.length,
    /** A column's collapsed class, as the phone page uses it. */
    collapse(name) { classes.get(name).add('kb-collapsed'); },
    collapsed: (name) => classes.get(name).has('kb-collapsed'),
    /** A tap on Done or Undo of a card. No settle: two taps in a row reach the page before any write answers. */
    tap(id, cls) {
      const button = cls === 'kb-undo' ? this.flag(id).undo : partOf(id, '.' + cls);
      const target = { closest: (sel) => (sel === '.' + cls ? Object.assign(button, { closest: () => cardEls.get(id) }) : null) };
      for (const f of els['kb-board'].handlers.click || []) f({ target });
    },
    async clickDone(id) { this.tap(id, 'kb-done'); await settle(); },
    async clickUndo(id) { this.tap(id, 'kb-undo'); await settle(); },
    /** The flag line of a card as painted: null until the page made one. */
    flag(id) {
      const box = flagBoxes.get(id);
      if (!box) return null;
      const [text, undo] = box.children;
      return { hidden: box.hidden, text: text.textContent, kind: box.getAttribute('data-k'), undo, undoHidden: undo.hidden };
    },
    /** A tap on a By band row for lane id. No settle: the page answers at once. */
    tapRow(id) {
      const row = { querySelector: (sel) => (sel === '.bb-id' ? { textContent: id } : null) };
      const target = { closest: (sel) => (sel === '.bb-row' ? row : null) };
      for (const f of els.bb.handlers.click || []) f({ target });
    },
    /** A tap in By band that is not on a row (a group heading). */
    tapBandOutside() { for (const f of els.bb.handlers.click || []) f({ target: { closest: () => null } }); },
    /** A tap on the Show more button of Later. */
    tapShowMore() { for (const f of els['kb-board'].handlers.click || []) f({ target: { closest: (sel) => (sel === '.lt-more' ? laterMore : null) } }); },
    /** The By band tap log, the page state at the last scrollIntoView, and the Later cap as the page painted it. */
    nav: () => navLog.slice(),
    atScroll: () => atScroll,
    capped: () => classes.get('later').has('kb-capped'),
    moreText: () => laterMore.textContent,
    /** A part of a scheduled card (.kb-ro-detail, summary), and the root custom properties the page set. */
    schedPart: (id, sel) => schedEls.find((e) => e.querySelector('.kb-id').textContent === id).part(sel),
    rootVars: () => ({ ...rootVars }),
    /** The screen-reader line the page announces. */
    live: () => els['kb-live'].textContent,
    /** A card field (.kb-note, .kb-q, .kb-sync, ...) as the page painted it. */
    part: partOf,
    /** The Save button of a card's notes form, like a click on it. */
    async clickSave(id) {
      const target = { closest: (sel) => (sel === '.kb-save' ? { closest: () => cardEls.get(id) } : null) };
      for (const f of els['kb-board'].handlers.click || []) f({ target });
      await settle();
    },
    /** A note edit and its Save: the write every guard test tries. */
    async saveNote(id, text = 'a note') { partOf(id, '.kb-note').value = text; await this.clickSave(id); },
  };
}

const board = (extra = {}) => ({ columns: clone(APPLIED), updatedAt: '2026-11-04T09:00:00.000Z', ...extra });
const cards = (page) => page.db.log.filter((w) => w.path.startsWith('cards/'));
const stamps = (page) => page.db.log.filter((w) => w.path === DOC);

for (const liveDoc of [true, false]) {
  test(`a db stamped with another board: the page refuses it, says so, and never writes (realtime stream ${liveDoc ? 'answers' : 'silent'})`, async () => {
    const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-other', syncedAt: SYNCED }), liveDoc });
    assert.match(page.status(), /This page belongs to board zz-a, but the saved notes are for board zz-other/);
    assert.equal(page.db.cardSubs(), 0, 'the card notes of another board were subscribed');
    await page.saveNote('a2');
    await page.clickDone('a1');
    assert.deepEqual(page.db.log, [], 'a foreign page wrote into the other board\'s db');
  });
}

test('a board doc that cannot be read: the page cannot verify its board, so it subscribes to no card notes, writes nothing and says so', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-other', syncedAt: SYNCED }), getFails: new Error('boom') });
  assert.match(page.status(), /^Card notes not loaded: boom$/);
  assert.equal(page.db.cardSubs(), 0, 'card notes of an artifact whose board could not be verified were subscribed');
  await page.saveNote('a2');
  assert.deepEqual(page.db.log, [], 'an unverified page wrote');
});

test('no db handle (claude.use returned null): read-only, no card notes, no writes', async () => {
  const page = await openPage({ board: 'zz-a', noDb: true });
  assert.match(page.status(), /sign in to write a card note/);
  assert.equal(page.db.cardSubs(), 0);
  await page.saveNote('a2');
  assert.deepEqual(page.db.log, []);
});

test('positive control: on a db stamped with this board the same Save writes the card and no stamp', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  await page.saveNote('a2');
  assert.deepEqual(page.db.writes().map((w) => w.path), ['cards/a2']);
});

test('the other board\'s stamp arriving live locks the page', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  page.db.push(DOC, board({ board: 'zz-other', syncedAt: SYNCED }));
  await settle();
  assert.match(page.status(), /belongs to board zz-a, but the saved notes are for board zz-other/);
  await page.saveNote('a1');
  assert.deepEqual(page.db.log, [], 'a locked page wrote');
});

test('a doc with no board field is an old doc: the first save stamps it, keeps what it held, and later saves stamp no more', async () => {
  const old = board({ appliedColumns: clone(APPLIED), syncedAt: SYNCED });
  const page = await openPage({ board: 'continuous-claude', doc: old });
  assert.doesNotMatch(page.status(), /belongs to board/);
  assert.deepEqual(page.db.log, [], 'the page wrote on load');
  await page.saveNote('a2');
  assert.deepEqual(stamps(page).map((w) => [w.op, w.data]), [['update', { board: 'continuous-claude' }]], 'set would replace the whole doc');
  assert.deepEqual(page.db.read(DOC), { ...old, board: 'continuous-claude' }, 'the stamp changed the rest of the doc');
  assert.equal(page.db.log[0].path, DOC, 'the card was written before the stamp');
  await page.saveNote('a1');
  await page.clickDone('a3');
  assert.equal(stamps(page).length, 1, 'a later save stamped again');
  assert.equal(cards(page).length, 3);
});

test('the first save on a new board creates the doc with set, stamped with the board, and Done stamps it too', async () => {
  for (const act of ['saveNote', 'clickDone']) {
    const page = await openPage({ board: 'zz-a', doc: null });
    await page[act]('a2');
    assert.deepEqual(stamps(page).map((w) => [w.op, w.data]), [['set', { board: 'zz-a' }]], act);
    assert.equal(cards(page).length, 1, act);
  }
});

test('a doc another device stamped for this board after the load is not stamped again', async () => {
  const page = await openPage({ board: 'zz-a', doc: null });
  page.db.seed(DOC, board({ board: 'zz-a', syncedAt: SYNCED }));
  await page.saveNote('a2');
  assert.deepEqual(page.db.log.map((w) => w.path), ['cards/a2']);
  assert.equal(page.db.read(DOC).syncedAt, SYNCED);
});

test('a doc another device stamped for ANOTHER board after the load: the save writes nothing and the page locks', async () => {
  const page = await openPage({ board: 'zz-a', doc: null });
  page.db.seed(DOC, board({ board: 'zz-other', syncedAt: SYNCED }));
  await page.saveNote('a2');
  assert.deepEqual(page.db.log, []);
  assert.match(page.status(), /saved notes are for board zz-other/);
});

test('a stamp that fails stops the save: the card is not written and the card says so', async () => {
  const page = await openPage({ board: 'zz-a', doc: null });
  page.db.failWrites(new Error('boom'));
  await page.saveNote('a2');
  assert.deepEqual(page.db.log.map((w) => w.path), [DOC], 'the card was written into a db with no stamp');
  assert.match(page.part('a2', '.kb-saved').textContent, /^Save failed: boom/);
  page.db.failWrites(null);
  await page.clickSave('a2');
  assert.deepEqual(page.db.writes().map((w) => w.path), [DOC, 'cards/a2'], 'a second Save does not work');
});

// Card notes after the page locks. Not shown on a foreign board: the lock must also stop what a card snapshot paints.
const CARD = { note: 'note of board A', question: 'q of board A', updatedAt: '2026-11-04T09:30:00.000Z', syncedAt: SYNCED };

async function lockedAfterLoad() {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  page.db.pushCards({ a1: CARD });
  assert.equal(page.part('a1', '.kb-note').value, CARD.note, 'setup: the matching board paints its card notes');
  page.db.push(DOC, board({ board: 'zz-other', syncedAt: SYNCED }));
  await settle();
  assert.match(page.status(), /belongs to board zz-a, but the saved notes are for board zz-other/, 'setup: the page locked');
  return page;
}

test('positive control: on a matching board a card note edit saves to the card doc', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  page.db.pushCards({ a1: CARD });
  page.part('a1', '.kb-note').value = 'edited';
  await page.clickSave('a1');
  assert.deepEqual(page.db.writes().map((e) => e.path), ['cards/a1']);
});

test('the lock clears the card notes already shown, the sync chip and the card state', async () => {
  const page = await lockedAfterLoad();
  assert.equal(page.part('a1', '.kb-note').value, '', 'a foreign page still shows the note');
  assert.equal(page.part('a1', '.kb-q').value, '', 'a foreign page still shows the question');
  assert.equal(page.part('a1', '.kb-sync').hidden, true, 'a foreign page still shows the sync chip');
});

test('after the lock a card snapshot paints nothing: not the notes, not the sync chip', async () => {
  const page = await lockedAfterLoad();
  page.db.pushCardsLate({ a1: { ...CARD, note: 'late note' }, a2: { note: 'a2 note', syncedAt: SYNCED } });
  await settle();
  assert.equal(page.part('a1', '.kb-note').value, '', 'a card snapshot painted a note after the lock');
  assert.equal(page.part('a2', '.kb-note').value, '');
  assert.equal(page.part('a1', '.kb-sync').hidden, true, 'a card snapshot painted the sync chip after the lock');
});

test('the lock cancels the card-notes subscription', async () => {
  const page = await lockedAfterLoad();
  assert.equal(page.db.cardUnsubs(), 1, 'the page kept listening to the card notes of another board');
  page.db.pushCards({ a1: { ...CARD, note: 'live note' } });
  await settle();
  assert.equal(page.part('a1', '.kb-note').value, '');
});

test('after the lock the card fields are off and a card save writes nothing', async () => {
  const page = await lockedAfterLoad();
  assert.equal(page.part('a1', '.kb-note').disabled, true, 'the note field is still editable');
  assert.equal(page.part('a1', '.kb-q').disabled, true, 'the question field is still editable');
  assert.equal(page.part('a1', '.kb-save').disabled, true, 'the Save button is still on');
  page.part('a1', '.kb-note').value = 'typed after the lock';
  await page.clickSave('a1');
  assert.deepEqual(page.db.log, [], 'a locked page wrote');
});

test('a card save in flight when the page locks does not bring the card state back', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  page.db.pushCards({ a1: CARD });
  page.part('a1', '.kb-note').value = 'edited';
  const saving = page.clickSave('a1');
  page.db.push(DOC, board({ board: 'zz-other', syncedAt: SYNCED }));
  await saving;
  await settle();
  assert.equal(page.part('a1', '.kb-sync').hidden, true, 'the finished save repainted the sync chip of a locked page');
});

test('a card note whose read is still waiting when the page locks is not written to the other board', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  page.part('a1', '.kb-note').value = 'note for a card with no doc';
  page.db.holdGets();
  await page.clickSave('a1');
  page.db.push(DOC, board({ board: 'zz-other', syncedAt: SYNCED }));
  await settle();
  const lockText = page.status();
  assert.match(lockText, /saved notes are for board zz-other/, 'setup: the page locked');
  page.db.releaseGets();
  await settle();
  assert.deepEqual(page.db.writes().filter((w) => w.path.startsWith('cards/')), [], 'a locked page wrote a card note into the other board');
  assert.equal(page.status(), lockText, 'the lock message changed');
});

test('a card note rejected as invalid_argument, then read while the page locks, is not written either', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  page.db.pushCards({ a1: CARD });
  page.part('a1', '.kb-note').value = 'edited';
  page.db.holdGets();
  await page.clickSave('a1');
  assert.equal(page.db.log.filter((w) => w.rejected).length, 1, 'setup: the update was rejected and the read is waiting');
  page.db.push(DOC, board({ board: 'zz-other', syncedAt: SYNCED }));
  await settle();
  page.db.releaseGets();
  await settle();
  assert.deepEqual(page.db.writes().filter((w) => w.path.startsWith('cards/')), [], 'a locked page wrote a card note into the other board');
});

// ------------------------------------------------------------------ PR-C: Done and Undo

// Past instants, so the real clock of a Done or Undo write is always later than a syncedAt below.
const T0 = '2026-11-03T09:00:00.000Z';
const T1 = '2026-11-03T10:00:00.000Z';
const T2 = '2026-11-03T11:00:00.000Z';
/** Three lanes in Next (P0, P1, P2), two in Later (P2, Unsorted), one in Blocked (P0), one done P0. */
const BLANES = [
  { id: 'n1', state: 'ready', priority: 1, band: 'P0', title: 'N1' },
  { id: 'n2', state: 'ready', priority: 2, band: 'P1', title: 'N2' },
  { id: 'n3', state: 'ready', priority: 3, band: 'P2', title: 'N3' },
  { id: 'l1', state: 'backlog', priority: 4, band: 'P2', title: 'L1' },
  { id: 'l2', state: 'backlog', priority: 5, band: null, title: 'L2' },
  { id: 'w1', state: 'blocked', priority: 6, band: 'P0', title: 'W1' },
  { id: 'd1', state: 'done', priority: 7, band: 'P0', title: 'D1' },
];
const open = (extra = {}) => openPage({ board: 'zz-a', lanes: BLANES, doc: board({ board: 'zz-a', syncedAt: SYNCED }), ...extra });
const cardWrites = (page) => page.db.writes().filter((w) => w.path.startsWith('cards/'));

test('Done writes the card doc with status done and updatedAt only: no note, not the board doc', async () => {
  const page = await open();
  page.part('l1', '.kb-note').value = 'typed but not saved';
  page.part('l1', '.kb-q').value = 'a question not saved';
  await page.clickDone('l1');
  const writes = page.db.writes();
  assert.deepEqual(writes.map((w) => w.path), ['cards/l1'], 'Done wrote more than the card doc');
  assert.deepEqual(Object.keys(writes[0].data).sort(), ['status', 'updatedAt']);
  assert.equal(writes[0].data.status, 'done');
  assert.ok(!Number.isNaN(Date.parse(writes[0].data.updatedAt)));
  assert.equal(page.part('l1', '.kb-note').value, 'typed but not saved', 'Done wiped the unsaved note');
});

test('Done is off before the cards loaded, off while its own write runs, and a double tap writes once', async () => {
  const slow = await open({ cardsSilent: true });
  assert.equal(slow.part('n2', '.kb-done').disabled, true, 'cards not loaded: Done is on');
  await slow.clickDone('n2');
  assert.equal(cardWrites(slow).length, 0, 'Done wrote before the cards loaded');

  const page = await open();
  assert.equal(page.part('n2', '.kb-done').disabled, false);
  page.tap('n2', 'kb-done');
  page.tap('n2', 'kb-done');
  assert.equal(page.part('n2', '.kb-done').disabled, true, 'Done is on while its write runs');
  await settle();
  assert.equal(cardWrites(page).length, 1, 'a double tap wrote twice');
  assert.equal(page.part('n2', '.kb-done').disabled, true, 'Done is on again after it worked');
  await page.clickDone('n2');
  assert.equal(cardWrites(page).length, 1, 'a third tap wrote');
});

test('the Done flag comes from the saved card: a second device shows it, and it goes once the sync has applied it', async () => {
  const page = await open();
  assert.equal(page.flag('n2'), null, 'a flag before anything happened');
  page.db.pushCards({ n2: { status: 'done', updatedAt: T1 } });
  const f = page.flag('n2');
  assert.equal(f.hidden, false);
  assert.match(f.text, /^Done, waiting for sync\.$/);
  assert.equal(f.undoHidden, false, 'no Undo on the flag');
  assert.equal(page.part('n2', '.kb-done').disabled, true, 'Done stays on for a card that is already done');
  page.db.pushCards({ n2: { status: 'done', updatedAt: T1, syncedAt: T2 } });
  assert.equal(page.flag('n2').hidden, true, 'the flag stays after the sync');
  assert.equal(page.flag('n2').undoHidden, true);
  assert.equal(page.part('n2', '.kb-done').disabled, false);
});

test('Done on this device shows the flag, and the card snapshot of its own write keeps it', async () => {
  const page = await open();
  await page.clickDone('l1');
  assert.equal(page.flag('l1').hidden, false);
  assert.match(page.flag('l1').text, /Done, waiting for sync/);
  page.db.pushCards({ l1: page.db.read('cards/l1') });
  assert.equal(page.flag('l1').hidden, false, 'the snapshot of the write dropped the flag');
});

test('Undo writes the status that was pending before Done, and null when none was; never an empty string', async () => {
  const page = await open();
  // A card Dave had set to blocked and not synced: Undo must give blocked back, not the lane state (ready) read at render.
  page.db.pushCards({ n2: { status: 'blocked', updatedAt: T0 } });
  await page.clickDone('n2');
  await page.clickUndo('n2');
  // A card with no doc: nothing to give back.
  await page.clickDone('l1');
  await page.clickUndo('l1');
  // A synced status is history, not a pending choice.
  page.db.pushCards({ n2: page.db.read('cards/n2'), n3: { status: 'ready', updatedAt: T0, syncedAt: T1 } });
  await page.clickDone('n3');
  await page.clickUndo('n3');
  const by = (id) => cardWrites(page).filter((w) => w.path === `cards/${id}`).map((w) => w.data.status);
  assert.deepEqual(by('n2'), ['done', 'blocked']);
  assert.deepEqual(by('l1'), ['done', null]);
  assert.deepEqual(by('n3'), ['done', null]);
  assert.ok(cardWrites(page).every((w) => w.data.status !== ''), 'an empty status was written');
  for (const id of ['n2', 'l1', 'n3']) assert.equal(page.flag(id).hidden, true, `${id}: the flag stays after Undo`);
  assert.equal(page.part('n3', '.kb-done').disabled, false, 'Done stays off after Undo');
});

test('after Done and after Undo the Status select and Save button match the saved card; a note Save sends no status', async () => {
  const page = await open();
  assert.equal(page.part('l1', '.kb-st').value, 'backlog');
  await page.clickDone('l1');
  assert.equal(page.part('l1', '.kb-st').value, 'done');
  assert.equal(page.part('l1', '.kb-save').disabled, true, 'Save is on with nothing to save');
  page.part('l1', '.kb-note').value = 'after done';
  await page.clickSave('l1');
  const last = cardWrites(page).at(-1);
  assert.deepEqual(Object.keys(last.data).sort(), ['note', 'updatedAt'], 'a note Save resent the status');
  await page.clickUndo('l1');
  assert.equal(page.part('l1', '.kb-st').value, 'backlog', 'the select does not show the lane state after Undo');
  assert.equal(page.part('l1', '.kb-save').disabled, true);
  page.db.pushCards({ n2: { status: 'blocked', updatedAt: T0 } });
  assert.equal(page.part('n2', '.kb-st').value, 'blocked');
  await page.clickDone('n2');
  await page.clickUndo('n2');
  assert.equal(page.part('n2', '.kb-st').value, 'blocked', 'Undo lost the pending status in the select');
  assert.equal(page.part('n2', '.kb-save').disabled, true);
});

// ------------------------------------------------------------------ PR-G: the Band select on the card form
//
// How the Band select can fail:
//   - its options are missing, filled twice, or the select shows P0 (the first option) instead of the lane band
//   - Save writes a band that did not change, writes it for a note-only edit, or writes null instead of the string 'none'
//   - a pending saved band is ignored after a reload, or a synced (old) band is shown instead of the lane band
//   - an unsaved band choice is lost when a card snapshot arrives
//   - Done or Undo write a band
//   - the select is on before the card docs loaded
const BAND_VALUES = ['P0', 'P1', 'P2', 'none'];
const bandOpts = (page, id) => page.part(id, '.kb-bd').children.map((o) => o.value);

test('the Band select holds its 4 options once and shows the lane band (none for an unbanded lane)', async () => {
  const page = await open();
  for (const id of ['n1', 'n2', 'n3', 'l1', 'l2', 'w1']) assert.deepEqual(bandOpts(page, id), BAND_VALUES, `${id}: options`);
  assert.equal(page.part('n1', '.kb-bd').value, 'P0');
  assert.equal(page.part('n2', '.kb-bd').value, 'P1');
  assert.equal(page.part('l2', '.kb-bd').value, 'none');
  page.db.pushCards({});
  assert.deepEqual(bandOpts(page, 'l2'), BAND_VALUES, 'options were added again');
});

test('a band choice and Save write {band, updatedAt} and nothing else', async () => {
  const page = await open();
  assert.equal(page.part('n2', '.kb-save').disabled, true, 'Save is on with nothing to save');
  page.part('n2', '.kb-bd').value = 'P0';
  await page.clickSave('n2');
  const w = cardWrites(page);
  assert.equal(w.length, 1);
  assert.deepEqual(Object.keys(w[0].data).sort(), ['band', 'bandAt', 'updatedAt']);
  assert.equal(w[0].data.band, 'P0');
  assert.equal(w[0].data.bandAt, w[0].data.updatedAt, 'bandAt is not the time of the band write');
});

test('the choice "none" writes the string none, never null or an empty value', async () => {
  const page = await open();
  page.part('n1', '.kb-bd').value = 'none';
  await page.clickSave('n1');
  assert.equal(cardWrites(page).at(-1).data.band, 'none');
});

test('the lane band again writes nothing; a note-only Save carries no band key', async () => {
  const page = await open();
  page.part('n2', '.kb-bd').value = 'P1';
  await page.clickSave('n2');
  assert.deepEqual(cardWrites(page), [], 'the unchanged band wrote');
  page.part('n2', '.kb-note').value = 'just a note';
  await page.clickSave('n2');
  assert.deepEqual(Object.keys(cardWrites(page).at(-1).data).sort(), ['note', 'updatedAt'], 'a note Save carried a band');
});

test('Save follows the band choice: on when it differs, off when it is back at the lane band', async () => {
  const page = await open();
  page.part('n2', '.kb-bd').value = 'P2';
  page.db.pushCards({});
  await settle();
  assert.equal(page.part('n2', '.kb-bd').value, 'P2', 'an unsaved band choice was lost at a card snapshot');
  assert.equal(page.part('n2', '.kb-save').disabled, false);
  page.part('n2', '.kb-bd').value = 'P1';
  page.db.pushCards({});
  await settle();
  assert.equal(page.part('n2', '.kb-save').disabled, true);
});

test('a pending saved band shows after a reload; a synced band is history and the lane band shows', async () => {
  const page = await open();
  page.db.pushCards({ n2: { band: 'P0', updatedAt: T2 }, n3: { band: 'P0', updatedAt: T0, syncedAt: T1 } });
  assert.equal(page.part('n2', '.kb-bd').value, 'P0', 'a pending band was dropped');
  assert.equal(page.part('n3', '.kb-bd').value, 'P2', 'a synced band overrode the lane band');
  assert.equal(page.part('n2', '.kb-save').disabled, true, 'Save is on for the band that is already saved');
});

// A stale band (bandAt before syncedAt) is history even when a later status save moved updatedAt past syncedAt.
test('a stale saved band is not the select baseline after a status-only edit moved updatedAt', async () => {
  const page = await open();
  page.db.pushCards({ n2: { band: 'P0', bandAt: T0, syncedAt: T1, updatedAt: T2, status: 'ready' } });
  assert.equal(page.part('n2', '.kb-bd').value, 'P1', 'a stale band overrode the lane band');
  page.part('n2', '.kb-bd').value = 'P0';
  await page.clickSave('n2');
  assert.equal(cardWrites(page).at(-1).data.band, 'P0', 'choosing the stale band again was treated as no change');
});

test('the Band select is off until the card docs load, on after, and an active lane is not turned off by its state', async () => {
  const cold = await open({ cardsSilent: true });
  assert.equal(cold.part('n1', '.kb-bd').disabled, true, 'the band select is on before the cards loaded');
  const page = await open({ lanes: [...BLANES, { id: 'x1', state: 'active', priority: 8, band: 'P1', title: 'X1' }] });
  assert.equal(page.part('n1', '.kb-bd').disabled, false);
  assert.equal(page.part('x1', '.kb-bd').disabled, false, 'the planner decides for an active lane, not the page');
  assert.equal(page.part('x1', '.kb-st').disabled, true);
});

test('Done and Undo write only {status, updatedAt}, even with an unsaved band choice', async () => {
  const page = await open();
  page.part('l1', '.kb-bd').value = 'P0';
  await page.clickDone('l1');
  assert.deepEqual(Object.keys(cardWrites(page).at(-1).data).sort(), ['status', 'updatedAt'], 'Done wrote the band');
  await page.clickUndo('l1');
  assert.deepEqual(Object.keys(cardWrites(page).at(-1).data).sort(), ['status', 'updatedAt'], 'Undo wrote the band');
  assert.ok(cardWrites(page).every((w) => !('band' in w.data)));
});

test('a Done write that fails says so in a red flag, keeps the saved card as it was, and Done works again', async () => {
  const page = await open();
  page.db.failWrites(new Error('boom'));
  await page.clickDone('l1');
  const f = page.flag('l1');
  assert.equal(f.hidden, false);
  assert.equal(f.text, 'Could not mark done: boom. Try again.');
  assert.equal(f.kind, 'crit');
  assert.equal(f.undoHidden, true, 'Undo on a card that was not marked done');
  assert.equal(page.part('l1', '.kb-st').value, 'backlog', 'the select moved to done on a failed write');
  assert.equal(page.part('l1', '.kb-done').disabled, false, 'Done stays off after a failure');
  page.db.failWrites(null);
  await page.clickDone('l1');
  assert.deepEqual(cardWrites(page).map((w) => w.data.status), ['done']);
  assert.match(page.flag('l1').text, /Done, waiting for sync/);
  assert.notEqual(page.flag('l1').kind, 'crit');
});

// ------------------------------------------------------------------ what the page ships: the client without its comments

/** Runs a program in a fresh context and returns its `out` variable as JSON. */
const runOut = (src) => { const ctx = {}; vm.runInNewContext(src, ctx); return JSON.stringify(ctx.out); };

test('the client the page ships has no comment marker left, still compiles, and is much smaller than the file', () => {
  assert.ok(!CLIENT.includes('/*') && !CLIENT.includes('*/'));
  assert.doesNotMatch(CLIENT, /^[ \t]*\/\//m);
  assert.doesNotThrow(() => new vm.Script(CLIENT));
  assert.ok(RAW.length - CLIENT.length > 5000, `stripping saved only ${RAW.length - CLIENT.length} characters`);
});

test('the raw file and the stripped text behave the same: a note Save and a Done write the same docs', async () => {
  const shapes = [];
  for (const raw of [true, false]) {
    const page = await open({ raw });
    await page.saveNote('l1');
    await page.clickDone('n2');
    shapes.push(page.db.writes().map((w) => [w.path, w.op, Object.keys(w.data).sort().join()]));
  }
  assert.deepEqual(shapes[0], shapes[1]);
  assert.equal(shapes[0].length, 2);
});

// A regex cannot tell a comment from a string. Each program either comes out with the same behaviour or the stripper throws; it never returns a different program.
const SAME = {
  'a // inside a string': "var u = 'http://x.test//y';\nvar out = [u, u.length];",
  'a regex literal with slashes': "var r = /[a-z]+\\/x/;\nvar out = [r.test('ab/x'), 'a//b'.split('//')];",
  'whole-line comments that name quotes, slashes and cards/*': "/**\n * 'cards/*' lives in \"docs\" // not a problem\n */\n// see cards/* docs\nvar a = 1; // a trailing comment stays\nvar out = [a, 'x//y'];",
  'a one-line block comment on its own line': "/* head */\nvar out = 2;",
};
const THROWS = {
  'cards/* in a string, and a star-slash in another string (the old stripper deleted the code between them)': "var s = 'cards/*';\nvar t = 'keep me';\nvar u = '*/';\nvar out = [s, t, u];",
  'a slash-star in a string with no star-slash after it': "var s = 'cards/*';\nvar out = s;",
  'an inline block comment': 'var x = 1; /* c */ var out = x;',
  'code after a block comment on the same line': '/* a */ var out = 1;',
  'a string continued over a line that starts with two slashes': "var s = 'a\\\n// not a comment';\nvar out = s;",
  'a template literal with a line that starts with two slashes': 'var s = `a\n// not a comment`;\nvar out = s;',
  'a regex that ends in star slash': "var r = /\\/\\*/;\nvar out = r.test('/*');",
};

test('stripClientComments: strings, URLs, regexes and whole-line comments keep their behaviour', () => {
  for (const [name, src] of Object.entries(SAME)) {
    const out = stripClientComments(src);
    assert.equal(runOut(out), runOut(src), `${name}: the program changed`);
  }
  assert.ok(stripClientComments(SAME['whole-line comments that name quotes, slashes and cards/*']).length < SAME['whole-line comments that name quotes, slashes and cards/*'].length);
  assert.match(stripClientComments(SAME['whole-line comments that name quotes, slashes and cards/*']), /a trailing comment stays/);
});

test('stripClientComments: anything that could hide a comment marker inside code throws, and never returns a changed program', () => {
  for (const [name, src] of Object.entries(THROWS)) {
    assert.throws(() => stripClientComments(src), /cannot be stripped safely/, name);
  }
});

// ------------------------------------------------------------------ announcements and focus after Done and Undo

test('Done announces itself and moves focus to Undo; a failed Done does neither', async () => {
  const page = await open();
  await page.clickDone('l1');
  assert.equal(page.live(), 'l1 marked done, waiting for sync');
  assert.equal(page.lastFocus(), page.flag('l1').undo, 'focus did not move to Undo');
  const failing = await open();
  failing.db.failWrites(new Error('boom'));
  const before = failing.focusCount();
  await failing.clickDone('l1');
  assert.equal(failing.live(), '', 'a failed Done announced success');
  assert.equal(failing.focusCount(), before, 'a failed Done moved focus');
});

test('Undo announces itself and moves focus back to Done', async () => {
  const page = await open();
  await page.clickDone('l1');
  await page.clickUndo('l1');
  assert.equal(page.live(), 'l1 is no longer marked done');
  assert.equal(page.lastFocus(), page.part('l1', '.kb-done'), 'focus did not return to Done');
  assert.equal(page.part('l1', '.kb-done').disabled, false);
});

// ------------------------------------------------------------------ PR-D: the read-only Done column

test('a page with a Done column starts without throwing, and the board is still editable', async () => {
  // The phone path names the Done column in the collapse list; a column the page lacks would throw there.
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }), phone: true });
  assert.doesNotMatch(page.status(), /not loaded|belongs to board/);
  await page.saveNote('a2');
  assert.equal(page.db.writes().length, 1, 'the client died at init: the save wrote nothing');
});

test('on the phone In progress starts open and every other column starts closed, Blocked too', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }), phone: true });
  assert.equal(page.collapsed('progress'), false, 'what sessions work on now must not hide behind a count');
  for (const c of ['next', 'waiting', 'blocked', 'later', 'scheduled', 'done']) assert.equal(page.collapsed(c), true, `${c} starts open on the phone`);
});

test('on the phone a Scheduled column with cards starts open, so a DUE reminder is not hidden; the other columns stay collapsed', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }), phone: true, schedN: 2 });
  assert.equal(page.collapsed('scheduled'), false, 'a Scheduled column with 2 cards started collapsed');
  for (const c of ['next', 'waiting', 'blocked', 'later', 'done']) assert.equal(page.collapsed(c), true, `${c} starts open on the phone`);
  const empty = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }), phone: true, schedN: 0 });
  assert.equal(empty.collapsed('scheduled'), true, 'an empty Scheduled column started open');
});

test('on a wide screen no column starts collapsed, Done included', async () => {
  const page = await openPage({ board: 'zz-a', doc: board({ board: 'zz-a', syncedAt: SYNCED }) });
  for (const c of ['progress', 'next', 'waiting', 'blocked', 'later', 'scheduled', 'done']) assert.equal(page.collapsed(c), false, `${c} starts collapsed on a wide screen`);
});

// ------------------------------------------------------------------ PR-M2: a By band row tap, a capped Later column
//
// How these can fail:
//   - a row tap does nothing on the phone, or runs on a wide screen, or runs for a lane that has no card (Scheduled, Done)
//   - the tap saves the view choice (the page would open on Columns at every reload), or leaves the column collapsed, or the Details shut
//   - a second tap closes the Details; the tap moves focus or writes to the db
//   - the scroll comes before the view switch, the column open or the Details open, so a later layout change moves the card
//   - Later with more than LATER_CAP cards is not capped, is capped at LATER_CAP or less, or "Show N more" has the wrong N
//   - Show more leaves the cap on

/** n backlog lanes: the rule puts them in Later. */
const laterLanes = (n) => Array.from({ length: n }, (_, i) => ({ id: 'x' + (i + 1), state: 'backlog', priority: 10 + i, band: 'P2', title: 'X' + (i + 1) }));
const withLater = (n, extra = {}) => {
  const lanes = [...BLANES.filter((l) => l.id.startsWith('n') || l.id === 'd1'), ...laterLanes(n), { id: 'p1', state: 'active', priority: 99, band: 'P1', title: 'P1' }];
  return openPage({ board: 'zz-a', lanes, doc: board({ board: 'zz-a', syncedAt: SYNCED }), ...extra });
};

test('a row tap on the phone opens the Columns view without saving the choice, opens the column and the Details, and scrolls last', async () => {
  const page = await open({ phone: true });
  assert.equal(page.collapsed('next'), true);
  const before = page.focusCount();
  page.tapRow('n2');
  assert.equal(page.collapsed('next'), false, 'the column stays shut under the card');
  assert.equal(page.part('n2', '.kb-detail').hidden, false, 'the Details are shut');
  assert.equal(page.part('n2', '.kb-more').attrs['aria-expanded'], 'true');
  assert.deepEqual(page.nav(), ['view:columns,false', 'scroll:n2:{"block":"start"}'], 'view first (not saved), scroll last');
  const s = page.atScroll();
  assert.equal(s.view, true);
  assert.equal(s.detailHidden, false, 'the page scrolled before the Details opened');
  assert.ok(!s.collapsed.includes('next'), 'the page scrolled before the column opened');
  assert.equal(page.focusCount(), before, 'a row tap moved focus');
  assert.deepEqual(page.db.log, [], 'a row tap wrote to the db');
});

test('a second tap on the same row keeps the Details open', async () => {
  const page = await open({ phone: true });
  page.tapRow('n2');
  page.tapRow('n2');
  assert.equal(page.part('n2', '.kb-detail').hidden, false, 'the second tap closed the Details');
  assert.equal(page.part('n2', '.kb-more').attrs['aria-expanded'], 'true');
});

test('a row tap on a wide screen does nothing; a tap outside a row does nothing', async () => {
  const wide = await open();
  wide.tapRow('n2');
  assert.deepEqual(wide.nav(), [], 'a wide screen navigated');
  const phone = await open({ phone: true });
  phone.tapBandOutside();
  assert.deepEqual(phone.nav(), []);
});

test('a row tap for a lane with no card at all (Done, unknown) does not switch the view', async () => {
  const page = await open({ phone: true });
  for (const id of ['d1', 'sch-1', 'nope']) page.tapRow(id); // openPage gives no Scheduled card here
  assert.deepEqual(page.nav(), [], 'the view switched for a lane that has no card');
});

test('an In progress row opens the In progress column and its Details and writes nothing', async () => {
  const page = await withLater(3, { phone: true });
  page.collapse('progress');
  page.tapRow('p1');
  assert.equal(page.collapsed('progress'), false);
  assert.equal(page.part('p1', '.kb-detail').hidden, false);
  assert.deepEqual(page.nav(), ['view:columns,false', 'scroll:p1:{"block":"start"}']);
  assert.deepEqual(page.db.log, []);
});

test('a row tap still scrolls when the main script has no view switch', async () => {
  const page = await open({ phone: true, noLbSetView: true });
  page.tapRow('n2');
  assert.deepEqual(page.nav(), ['scroll:n2:{"block":"start"}']);
});

test('Later with more than the cap is capped and says how many are hidden; at the cap it is not', async () => {
  const over = await withLater(LATER_CAP + 5, { phone: true });
  assert.equal(over.capped(), true);
  assert.equal(over.moreText(), 'Show 5 more');
  const exact = await withLater(LATER_CAP, { phone: true });
  assert.equal(exact.capped(), false, 'a list of exactly the cap is capped');
  const one = await withLater(LATER_CAP + 1, { phone: true });
  assert.equal(one.capped(), true);
  assert.equal(one.moreText(), 'Show 1 more');
});

test('Show more removes the cap', async () => {
  const page = await withLater(LATER_CAP + 5, { phone: true });
  assert.equal(page.capped(), true, 'Later was not capped before the tap');
  page.tapShowMore();
  assert.equal(page.capped(), false);
});

test('a row tap on a Later card past the cap removes the cap; one inside the cap leaves it', async () => {
  const page = await withLater(LATER_CAP + 5, { phone: true });
  page.tapRow('x1');
  assert.equal(page.capped(), true, 'a card inside the cap lifted it');
  page.tapRow('x' + (LATER_CAP + 1));
  assert.equal(page.capped(), false, 'the card is in a hidden list');
  assert.equal(page.atScroll().capped, false, 'the page scrolled before the cap was lifted');
});

// ---------------------------------------------------------------- PR-M2 critic fixes
//   - a Scheduled lane has a By band row, but its card is a .kb-done-card: the tap must still open that column and card
//   - a pinned crit status bar covers the top of the page: the scroll padding must count the bar
//   - Show more and a row tap hide the control that was focused: say where the card is, and keep focus on a fine pointer

test('a row tap on a Scheduled lane opens the Scheduled column and its Details, scrolls last, and says where it is', async () => {
  const page = await open({ phone: true, schedCards: ['sch-1'] });
  page.collapse('scheduled');
  page.tapRow('sch-1');
  assert.deepEqual(page.nav(), ['view:columns,false', 'scroll:sch-1:{"block":"start"}']);
  assert.equal(page.collapsed('scheduled'), false, 'the Scheduled column stays shut');
  assert.equal(page.schedPart('sch-1', '.kb-ro-detail').open, true, 'the Details of the Scheduled card are shut');
  assert.equal(page.live(), 'sch-1 shown in Scheduled and reminders');
  assert.deepEqual(page.db.log, []);
});

test('a row tap on a lane with no card anywhere still does nothing, even when other Scheduled cards exist', async () => {
  const page = await open({ phone: true, schedCards: ['sch-1'] });
  page.tapRow('nope');
  assert.deepEqual(page.nav(), []);
  assert.equal(page.live(), '');
});

test('a row tap says which column holds the card', async () => {
  const page = await withLater(LATER_CAP + 5, { phone: true });
  page.tapRow('n2');
  assert.equal(page.live(), 'n2 shown in Next');
  page.tapRow('p1');
  assert.equal(page.live(), 'p1 shown in In progress');
  page.tapRow('x' + (LATER_CAP + 1));
  assert.equal(page.live(), 'x' + (LATER_CAP + 1) + ' shown in Later');
});

test('a row tap sets the pinned bar height for the scroll padding only while the status is crit', async () => {
  const calm = await open({ phone: true, barH: 52 });
  calm.tapRow('n2');
  assert.equal(calm.rootVars()['--bar-h'], '0px', 'a calm status reserved room for the bar');
  const crit = await open({ phone: true, barH: 52, doc: board({ board: 'zz-other', syncedAt: SYNCED }), board: 'zz-a' });
  assert.match(crit.status(), /belongs to board/);
  crit.tapRow('n2');
  assert.equal(crit.rootVars()['--bar-h'], '52px', 'the pinned crit bar is not counted in the scroll padding');
});

test('Show more says that all cards are shown', async () => {
  const page = await withLater(LATER_CAP + 5, { phone: true });
  page.tapShowMore();
  assert.equal(page.live(), 'Later: all ' + (LATER_CAP + 5) + ' cards shown');
});

test('Show more moves focus to the first revealed card on a fine pointer, and not on a touch screen', async () => {
  const fine = await withLater(LATER_CAP + 5, { phone: true, coarse: false });
  fine.tapShowMore();
  assert.equal(fine.lastFocus(), fine.part('x' + (LATER_CAP + 1), '.kb-more'), 'focus fell to the body');
  const touch = await withLater(LATER_CAP + 5, { phone: true });
  touch.tapShowMore();
  assert.equal(touch.focusCount(), 0, 'a touch screen got a focus() call');
});

test('a row tap moves focus to the shown card on a fine pointer only', async () => {
  const fine = await open({ phone: true, coarse: false });
  fine.tapRow('n2');
  assert.equal(fine.lastFocus(), fine.part('n2', '.kb-more'));
  const touch = await open({ phone: true });
  touch.tapRow('n2');
  assert.equal(touch.focusCount(), 0);
});

test('an active card says its band waits for the session; a card that is not active says nothing', async () => {
  const page = await open({ lanes: [...BLANES, { id: 'x1', state: 'active', priority: 8, band: 'P1', title: 'X1' }] });
  assert.equal(page.part('x1', '.kb-why').textContent, 'Band applies after the session releases the lane.');
  assert.equal(page.part('n1', '.kb-why').textContent, '');
});

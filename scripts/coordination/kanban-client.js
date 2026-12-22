/**
 * kanban-client -- the browser half of the lane board's Priorities kanban.
 *
 * render-board.mjs inlines this file into the page, after the source text of the kanban-place.mjs helpers, which this file calls as
 * globals. It is plain ES5 on purpose: no build step, and the generator embeds it as text.
 *
 * The server draws every card in its column (board-columns.mjs), so the page is complete with no script. This file moves no card: the
 * order comes from the lane database and the seat's run order. It loads and saves Dave's card notes, and it folds the columns on the phone.
 *
 * Docs of the artifact `db`:
 *   `kanban/board`    { board: <board key>, ... }   the stamp that says which board owns this db. Every artifact has its own db, but a page
 *       published to the wrong artifact would find another board's notes here. So the page goes read-only on a db stamped with another board
 *       (boardMismatch), and it writes the stamp before its first save when there is none. Older docs also hold a saved column order
 *       (columns, appliedColumns, syncedAt): nothing reads it any more, and the page leaves it alone.
 *   `cards/<laneId>`  { status?, band?, note?, question?, updatedAt, syncedAt?, syncResult? }
 *       The page writes status/band/note/question/updatedAt, changed fields only (band: 'P0'|'P1'|'P2'|'none', a band the lane does not have yet;
 *       the sync applies it, then writes band null on the card), with update (set only to create the doc). The sync writes syncedAt.
 *   `plain/<laneId>`  { text, sourceHash, createdAt }
 *       A cached Plain English answer, reused only while sourceHash matches the card's data-hash.
 *
 * The columns: In progress, Next, Waiting on Dave, Blocked, Later, Scheduled and reminders, Done. All need a .kb-head (syncHeads asks every
 *   column for one). On the phone In progress starts open, and so does Scheduled when it has cards (a DUE reminder is seen); the others
 *   start closed with their count. A Scheduled or Done card is not a .kb-card, so nothing here handles it.
 *
 * Rules this file keeps:
 *  - First paint never waits on the db.
 *  - Card fields are editable only after the card docs loaded.
 *  - Plain English: one call per card at a time, never retried, answer shown with textContent.
 *  - No localStorage.
 *
 * Card buttons: Done = write {status:'done', updatedAt} to the card doc, nothing else (never an unsaved note).
 *   Undo = write the status that was pending before Done, or null. The "Done, waiting for sync" flag is derived from the
 *   saved card (doneChip), so a second device shows it. The page never writes '' as a status: the sync reads it as invalid.
 *
 * Globals inlined ahead of this file by render-board.mjs: isPending, cardBase, syncState, cardDiff, plainPrompt, boardMismatch,
 * boardWriteKind, doneChip (all from kanban-place.mjs), LATER_CAP, and KB_BOARD, the key of the board that owns this page.
 */
(function () {
  var LABEL = { progress: 'In progress', next: 'Next', waiting: 'Waiting on Dave', blocked: 'Blocked', later: 'Later', scheduled: 'Scheduled and reminders' };
  var DOC_PATH = 'kanban/board';
  var CARDS = 'cards';
  var PLAIN = 'plain';
  var LOAD_TIMEOUT = 10000;

  var PAGE_BOARD = KB_BOARD;
  var board = document.getElementById('kb-board');
  var dataEl = document.getElementById('kb-data');
  if (!board || !dataEl) return;

  var LANES = [];
  try { LANES = JSON.parse(dataEl.textContent || '[]'); } catch (e) { LANES = []; }
  var LANE_BY_ID = {};
  LANES.forEach(function (l) { LANE_BY_ID[l.id] = l; });
  var statusEl = document.getElementById('kb-status');
  var liveEl = document.getElementById('kb-live');
  var mq = window.matchMedia ? window.matchMedia('(max-width:720px)') : { matches: false };
  // A touch screen. A tap there must not move the focus.
  var coarse = window.matchMedia ? window.matchMedia('(pointer:coarse)') : { matches: false };

  // Card docs and the per-card edit and Plain English state.
  var boardDoc = null;
  var cardDocs = {};
  var cardsState = 'wait';
  var cardsWhy = '';
  var dbWhy = '';
  var saving = {};
  var prevPending = {};
  var failNote = {};
  var flags = {};
  var plainBusy = {};
  var sampleFn = null;

  var cards = {};
  var colEls = {};
  var laterIds = [];
  var db = null;
  var editable = false;
  var locked = false;
  var cardsSubscribed = false;
  var cardsUnsub = null;
  // Later shows LATER_CAP cards on the phone (the CSS hides the rest). Show more or a row tap on a hidden card lifts the cap.
  var laterAll = false;
  var laterMore = null;

  Array.prototype.forEach.call(board.querySelectorAll('.kb-card'), function (el) { cards[el.getAttribute('data-id')] = el; });
  // The Band select: the server draws it empty; its 4 options are made here, once, so the page stays small. Without an option the browser
  // would show nothing, and the first one (P0) would show after any value that is no option.
  var BANDS = ['P0', 'P1', 'P2', 'none'];
  Object.keys(cards).forEach(function (id) {
    var bd = cards[id].querySelector('.kb-bd');
    if (!bd) return;
    BANDS.forEach(function (b) {
      var o = document.createElement('option');
      o.value = b;
      o.textContent = b;
      bd.appendChild(o);
    });
    bd.value = bandBase(null, id);
  });
  Array.prototype.forEach.call(board.querySelectorAll('.kcol'), function (el) {
    colEls[el.getAttribute('data-col')] = el;
  });
  if (colEls.later) {
    Array.prototype.forEach.call(colEls.later.querySelectorAll('.kb-card'), function (el) { laterIds.push(el.getAttribute('data-id')); });
  }
  if (colEls.later) laterMore = colEls.later.querySelector('.lt-more');

  function errText(e) { return (e && e.message) ? e.message : String(e); }

  function setStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.setAttribute('data-k', kind || 'idle');
  }
  function announce(text) { if (liveEl) liveEl.textContent = text; }

  // ---------------------------------------------------------------- render

  function paintLater() {
    var over = laterIds.length - LATER_CAP;
    if (!colEls.later) return;
    colEls.later.classList.toggle('kb-capped', over > 0 && !laterAll);
    if (laterMore && over > 0) laterMore.textContent = 'Show ' + over + ' more';
  }

  function paintDone(id) {
    var done = part(id, '.kb-done');
    if (done) done.disabled = !editable || cardsState !== 'ready' || !!saving[id] || doneChip(cardDocs[id], stateOf(id));
  }

  function setEditable(on) {
    editable = on;
    Object.keys(cards).forEach(paintDone);
  }

  function columnOf(id) {
    var col = cards[id] ? cards[id].closest('.kcol') : null;
    return col ? col.getAttribute('data-col') : null;
  }

  board.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var sv = t.closest('.kb-save');
    if (sv) { saveCard(sv.closest('.kb-card').getAttribute('data-id')); return; }
    var pl = t.closest('.kb-plain');
    if (pl) { plainClick(pl); return; }
    var lm = t.closest('.lt-more');
    if (lm) {
      laterAll = true;
      paintLater();
      // The button hides itself, so focus would fall to the body and the live region would say nothing.
      announce('Later: all ' + laterIds.length + ' cards shown');
      focusShown(cards[laterIds[LATER_CAP]]);
      return;
    }
    var more = t.closest('.kb-more');
    if (more) {
      toggleDetail(more.closest('.kb-card'), more, document.getElementById(more.getAttribute('aria-controls')));
      return;
    }
    var head = t.closest('.kb-head');
    if (head) {
      if (!mq.matches) return;
      var col = head.closest('.kcol');
      col.classList.toggle('kb-collapsed');
      syncHeads();
      return;
    }
    var dn = t.closest('.kb-done');
    if (dn) { if (editable && !dn.disabled) setCardStatus(dn.closest('.kb-card').getAttribute('data-id'), 'done'); return; }
    var un = t.closest('.kb-undo');
    if (un) { if (editable && !un.disabled) undoDone(un.closest('.kb-card').getAttribute('data-id')); return; }
  });

  function toggleDetail(card, more, detail) {
    var open = detail.hidden;
    detail.hidden = !open;
    card.classList.toggle('kb-open', open);
    more.setAttribute('aria-expanded', String(open));
    more.textContent = open ? 'Hide details' : 'Details';
  }

  // A tap on a By band row (phone only). It is a deliberate choice, so it may open a column and scroll.
  // Order: view, Later cap, column, Details, bar height, then scroll last. Nothing after the scroll may change the layout above the card.
  // The view choice is not saved. A lane with no card here (Done, unknown) does nothing.
  // A Scheduled lane has no .kb-card: its read-only card is found by the text of its .kb-id.
  function schedCard(id) {
    var found = null;
    Array.prototype.forEach.call(colEls.scheduled ? colEls.scheduled.querySelectorAll('.kb-done-card') : [], function (el) {
      var idEl = el.querySelector('.kb-id');
      if (!found && idEl && idEl.textContent === id) found = el;
    });
    return found;
  }

  // A pinned crit status bar covers the top of the page. --bar-h adds its height to scroll-padding-top; 0 when the bar is not pinned.
  function setBarPad() {
    var bar = statusEl && statusEl.getAttribute('data-k') === 'crit' && statusEl.closest ? statusEl.closest('.kb-bar') : null;
    document.documentElement.style.setProperty('--bar-h', (bar ? bar.offsetHeight : 0) + 'px');
  }

  // Fine pointer only: a touch screen has no focus() here (PR-M1). preventScroll keeps the page still.
  function focusShown(el) {
    var target = el && !coarse.matches ? (el.querySelector('.kb-more') || el.querySelector('summary')) : null;
    if (target) target.focus({ preventScroll: true });
  }

  function showCard(id) {
    var el = cards[id];
    var sched = el ? null : schedCard(id);
    if (!el && !sched) return;
    if (window.lbSetView) window.lbSetView('columns', false);
    if (laterIds.indexOf(id) >= LATER_CAP) { laterAll = true; paintLater(); }
    var col = sched ? 'scheduled' : columnOf(id);
    colEls[col].classList.remove('kb-collapsed');
    syncHeads();
    var more = el ? el.querySelector('.kb-more') : null;
    var detail = el ? el.querySelector('.kb-detail') : null;
    if (more && detail && detail.hidden) toggleDetail(el, more, detail);
    var ro = sched ? sched.querySelector('.kb-ro-detail') : null;
    if (ro) ro.open = true;
    setBarPad();
    announce(id + ' shown in ' + LABEL[col]);
    focusShown(el || sched);
    var target = el || sched;
    if (target.scrollIntoView) target.scrollIntoView({ block: 'start' });
  }

  var bandEl = document.getElementById('bb');
  if (bandEl) {
    bandEl.addEventListener('click', function (e) {
      var t = e.target;
      var row = mq.matches && t && t.closest ? t.closest('.bb-row') : null;
      var idEl = row ? row.querySelector('.bb-id') : null;
      if (idEl) showCard(idEl.textContent);
    });
  }

  board.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.closest || !t.closest('.kb-edit')) return;
    var id = t.closest('.kb-card').getAttribute('data-id');
    setSaved(id, '', 'idle');
    paintEdit(id);
  });

  function syncHeads() {
    Array.prototype.forEach.call(board.querySelectorAll('.kcol'), function (el) {
      var shut = mq.matches && el.classList.contains('kb-collapsed');
      el.querySelector('.kb-head').setAttribute('aria-expanded', String(!shut));
    });
  }
  if (mq.addEventListener) mq.addEventListener('change', syncHeads);
  if (mq.matches) {
    ['next', 'waiting', 'blocked', 'later', 'scheduled', 'done'].forEach(function (n) {
      // A Scheduled column with cards stays open: a DUE reminder must not hide behind its count.
      if (n === 'scheduled' && Number(colEls[n].getAttribute('data-n')) > 0) return;
      colEls[n].classList.add('kb-collapsed');
    });
  }
  syncHeads();

  // ------------------------------------------------------------ card editing

  function hasKeys(o) {
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) return true;
    return false;
  }

  function part(id, sel) { return cards[id] ? cards[id].querySelector(sel) : null; }

  function readForm(id) {
    var st = part(id, '.kb-st');
    var bd = part(id, '.kb-bd');
    return { status: st ? st.value : '', band: bd ? bd.value : '', note: part(id, '.kb-note').value, question: part(id, '.kb-q').value };
  }

  function stateOf(id) { return LANE_BY_ID[id] ? LANE_BY_ID[id].state : ''; }

  function changesOf(id) { return cardDiff(cardDocs[id] || null, readForm(id), stateOf(id), LANE_BY_ID[id] ? LANE_BY_ID[id].band : null); }

  function two(n) { return n < 10 ? '0' + n : String(n); }

  function stamp(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var hm = two(d.getHours()) + ':' + two(d.getMinutes());
    var t = new Date();
    var same = d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate();
    return same ? hm : two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + hm;
  }

  // The band the select starts from: a saved band while it is pending, else the lane band, else none. Same rule as cardDiff.
  function bandBase(d, id) {
    if (d && BANDS.indexOf(d.band) >= 0 && isPending({ updatedAt: d.bandAt || d.updatedAt, syncedAt: d.syncedAt })) return d.band;
    var lb = LANE_BY_ID[id] ? LANE_BY_ID[id].band : null;
    return BANDS.indexOf(lb) >= 0 ? lb : 'none';
  }

  // Fill the form from the saved doc. `keep` names fields with unsaved edits; they stay.
  function fillForm(id, keep) {
    var d = cardDocs[id] || {};
    var state = stateOf(id);
    var st = part(id, '.kb-st');
    if (st && state !== 'active' && !keep.status) {
      st.value = cardBase(d, state);
    }
    var bd = part(id, '.kb-bd');
    if (bd && !keep.band) bd.value = bandBase(d, id);
    if (!keep.note) part(id, '.kb-note').value = typeof d.note === 'string' ? d.note : '';
    if (!keep.question) part(id, '.kb-q').value = typeof d.question === 'string' ? d.question : '';
  }

  function paintSync(id) {
    var chip = part(id, '.kb-sync');
    if (!chip) return;
    var s = syncState(cardDocs[id]);
    if (s.kind === 'none') { chip.hidden = true; chip.textContent = ''; return; }
    chip.hidden = false;
    chip.setAttribute('data-k', s.kind);
    chip.textContent = s.kind === 'pending' ? 'Not yet synced' : 'Synced ' + stamp(s.at) + (s.result ? ' · ' + s.result : '');
  }

  function whyOff() {
    if (!db) return dbWhy || 'Loading card notes…';
    if (cardsState === 'wait') return 'Loading card notes…';
    if (cardsState === 'off') return cardsWhy;
    return '';
  }

  function setSaved(id, text, kind) {
    var el = part(id, '.kb-saved');
    if (!el) return;
    el.textContent = text;
    el.setAttribute('data-k', kind || 'idle');
  }

  function paintEdit(id) {
    var on = !!db && cardsState === 'ready';
    var active = stateOf(id) === 'active';
    var st = part(id, '.kb-st');
    if (st) st.disabled = !on || active;
    // Not off for an active lane: the sync decides (it skips the card while a session holds the lane).
    var bd = part(id, '.kb-bd');
    if (bd) bd.disabled = !on;
    part(id, '.kb-note').disabled = !on;
    part(id, '.kb-q').disabled = !on;
    part(id, '.kb-save').disabled = !on || !!saving[id] || !hasKeys(changesOf(id));
    part(id, '.kb-why').textContent = whyOff() || (active ? 'Band applies after the session releases the lane.' : '');
    paintDone(id);
  }

  function paintAll() {
    Object.keys(cards).forEach(paintEdit);
  }

  function applyCards(snap) {
    if (locked) return;
    var next = {};
    (snap.docs || []).forEach(function (d) { next[d.id] = typeof d.data === 'function' ? d.data() : d.data; });
    Object.keys(cards).forEach(function (id) {
      // A field with unsaved edits keeps them; the others follow the saved doc.
      var keep = changesOf(id);
      if (next[id]) cardDocs[id] = next[id]; else delete cardDocs[id];
      fillForm(id, keep);
      paintSync(id);
      paintFlag(id);
    });
    cardsState = 'ready';
    paintAll();
  }

  function cardsOff(why) {
    cardsState = 'off';
    cardsWhy = why;
    paintAll();
  }

  function subscribeCards() {
    cardsSubscribed = true;
    var timer = setTimeout(function () {
      if (cardsState === 'wait') cardsOff('Card notes not loaded. Editing is off.');
    }, LOAD_TIMEOUT);
    function fail(err) {
      clearTimeout(timer);
      cardsOff('Card notes not loaded: ' + errText(err) + '. Editing is off.');
    }
    try {
      var unsub = db.collection(CARDS).onSnapshot(function (snap) {
        clearTimeout(timer);
        // The first snapshot failing would leave editing stuck on "Loading": turn editing off with the reason.
        // After a good snapshot, a bad one is swallowed so the page stays alive.
        try { applyCards(snap); } catch (e) { if (cardsState === 'wait') fail(e); }
      }, fail);
      if (typeof unsub === 'function') cardsUnsub = unsub;
    } catch (e) { fail(e); }
  }

  function attempt(fn) {
    return new Promise(function (resolve) { resolve(fn()); });
  }

  // The stamp that says this db belongs to this board, written once, before the first save. It reads again first: a db that another board
  // stamped since the load locks the page, and nothing is written.
  function stampBoard() {
    if (boardDoc && boardDoc.board === PAGE_BOARD) return Promise.resolve();
    var ref = db.doc(DOC_PATH);
    return attempt(function () { return ref.get(); }).then(function (snap) {
      if (locked) return undefined;
      var fresh = docOf(snap);
      if (boardMismatch(fresh, PAGE_BOARD)) {
        lockForeign(fresh.board);
        throw new Error('This page belongs to board ' + PAGE_BOARD);
      }
      if (fresh && fresh.board === PAGE_BOARD) { boardDoc = fresh; return undefined; }
      var stampDoc = { board: PAGE_BOARD };
      return attempt(function () { return boardWriteKind(fresh) === 'update' ? ref.update(stampDoc) : ref.set(stampDoc); }).then(function () { boardDoc = stampDoc; });
    });
  }

  function saveDoc(id, payload, known) {
    return stampBoard().then(function () {
      return locked ? undefined : writeCard(db.collection(CARDS).doc(id), payload, known);
    });
  }

  // update when the doc exists (it keeps syncedAt); set only to create it.
  // A stale view of "exists" is checked against a fresh read before any set.
  function writeCard(ref, payload, known) {
    function viaRead() {
      return attempt(function () { return ref.get(); }).then(function (snap) {
        // The page may have locked while the read was waiting: this card belongs to another board now.
        if (locked) return undefined;
        return docOf(snap) ? ref.update(payload) : ref.set(payload);
      });
    }
    if (!known) return viaRead();
    return attempt(function () { return ref.update(payload); }).then(null, function (e) {
      if (e && e.code === 'invalid_argument') return viaRead();
      throw e;
    });
  }

  function saveCard(id) {
    if (!db || cardsState !== 'ready' || saving[id]) return;
    var changes = changesOf(id);
    if (!hasKeys(changes)) return;
    var payload = {};
    Object.keys(changes).forEach(function (k) { payload[k] = changes[k]; });
    payload.updatedAt = new Date().toISOString();
    // bandAt: when the band was asked for. The sync reads the band only while bandAt is later than syncedAt, so a later status or note save cannot bring it back.
    if (payload.band) payload.bandAt = payload.updatedAt;
    var known = !!cardDocs[id];
    saving[id] = true;
    setSaved(id, 'Saving…', 'warn');
    paintEdit(id);
    saveDoc(id, payload, known).then(function () {
      saving[id] = false;
      if (locked) return;
      var merged = {};
      var old = cardDocs[id] || {};
      Object.keys(old).forEach(function (k) { merged[k] = old[k]; });
      Object.keys(payload).forEach(function (k) { merged[k] = payload[k]; });
      cardDocs[id] = merged;
      paintSync(id);
      setSaved(id, 'Saved ' + stamp(payload.updatedAt), 'ok');
      paintEdit(id);
    }, function (err) {
      saving[id] = false;
      if (locked) return;
      setSaved(id, 'Save failed: ' + errText(err) + '. Try again.', 'crit');
      paintEdit(id);
    });
  }

  // ------------------------------------------------------------ Done and Undo

  var FOUR = ['backlog', 'ready', 'blocked', 'done'];

  // The flag line above a card's buttons: the Done chip with Undo (from the saved card), or a failed write.
  // Made on first use, so a page nobody touches carries no flag nodes. The Undo button is made with it and only shown or hidden.
  function flagOf(id) {
    if (flags[id]) return flags[id];
    var ctl = part(id, '.kb-ctl');
    if (!ctl) return null;
    var box = document.createElement('div');
    box.className = 'kb-flag';
    box.setAttribute('role', 'status');
    var text = document.createElement('span');
    var undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'kb-btn kb-undo';
    undo.textContent = 'Undo';
    undo.setAttribute('aria-label', 'Undo done: ' + id);
    box.appendChild(text);
    box.appendChild(undo);
    cards[id].insertBefore(box, ctl);
    flags[id] = { box: box, text: text, undo: undo };
    return flags[id];
  }

  function paintFlag(id) {
    var chip = doneChip(cardDocs[id], stateOf(id));
    var line = failNote[id] ? { text: failNote[id], k: 'crit' } : chip ? { text: 'Done, waiting for sync.', k: 'done' } : null;
    var f = flags[id] || (line ? flagOf(id) : null);
    if (!f) return;
    f.box.hidden = !line;
    f.box.setAttribute('data-k', line ? line.k : 'idle');
    f.text.textContent = line ? line.text : '';
    f.undo.hidden = !chip;
    f.undo.disabled = !editable || !!saving[id];
  }

  // Write ONLY {status, updatedAt} to the card doc. Never through saveCard: unsaved note text in the form must not go with it.
  // Done remembers the status that was pending before it, so Undo can give it back. A status the sync already applied is history.
  function setCardStatus(id, status) {
    if (!db || locked || cardsState !== 'ready' || saving[id] || !cards[id]) return;
    var old = cardDocs[id];
    if (status === 'done' && doneChip(old, stateOf(id))) return;
    if (status === 'done') prevPending[id] = old && isPending(old) && FOUR.indexOf(old.status) >= 0 ? old.status : null;
    var payload = { status: status, updatedAt: new Date().toISOString() };
    var known = !!old;
    delete failNote[id];
    saving[id] = true;
    paintEdit(id);
    paintFlag(id);
    saveDoc(id, payload, known).then(function () {
      saving[id] = false;
      if (locked) return;
      var merged = {};
      var was = cardDocs[id] || {};
      Object.keys(was).forEach(function (k) { merged[k] = was[k]; });
      Object.keys(payload).forEach(function (k) { merged[k] = payload[k]; });
      cardDocs[id] = merged;
      if (status !== 'done') delete prevPending[id];
      var st = part(id, '.kb-st');
      if (st && stateOf(id) !== 'active') st.value = cardBase(merged, stateOf(id));
      paintSync(id);
      paintFlag(id);
      paintEdit(id);
      // A tap that hides the button it hit would drop focus to the page: hand it to the control that undoes or redoes it.
      announce(id + (status === 'done' ? ' marked done, waiting for sync' : ' is no longer marked done'));
      var next = status === 'done' ? (flags[id] ? flags[id].undo : null) : part(id, '.kb-done');
      if (next && !next.disabled && !next.hidden) next.focus();
    }, function (err) {
      saving[id] = false;
      if (status === 'done') delete prevPending[id];
      if (locked) return;
      failNote[id] = (status === 'done' ? 'Could not mark done: ' : 'Could not undo: ') + errText(err) + '. Try again.';
      paintFlag(id);
      paintEdit(id);
    });
  }

  function undoDone(id) {
    setCardStatus(id, prevPending[id] || null);
  }

  // ----------------------------------------------------------- Plain English

  function setPlainVisible(on) {
    Array.prototype.forEach.call(board.querySelectorAll('.kb-plain'), function (b) { b.hidden = !on; });
    if (!on) {
      Array.prototype.forEach.call(board.querySelectorAll('.kb-plain-out'), function (o) { o.hidden = true; });
    }
  }

  function bootSample(claude) {
    var p;
    try { p = Promise.resolve(claude.use('sample')); } catch (e) { p = Promise.reject(e); }
    p.then(function (fn) {
      if (typeof fn !== 'function') return;
      sampleFn = fn;
      setPlainVisible(true);
    }, function () { });  // the buttons stay hidden
  }

  function showPlainOut(out, text, kind, src) {
    out.hidden = false;
    out.textContent = text;
    out.setAttribute('data-k', kind);
    if (src) out.setAttribute('data-src', src); else out.removeAttribute('data-src');
  }

  function cachedPlain(id, hash) {
    if (!db) return Promise.resolve('');
    return attempt(function () { return db.collection(PLAIN).doc(id).get(); }).then(function (snap) {
      var d = docOf(snap);
      return d && d.sourceHash === hash && typeof d.text === 'string' ? d.text : '';
    }, function () { return ''; });
  }

  function neighbours(id) {
    var list = cards[id].closest('.kb-list');
    var ids = [];
    Array.prototype.forEach.call(list.querySelectorAll('.kb-card'), function (el) {
      var other = el.getAttribute('data-id');
      if (other !== id) ids.push(other);
    });
    return ids;
  }

  function plainClick(btn) {
    var card = btn.closest('.kb-card');
    var id = card.getAttribute('data-id');
    var out = document.getElementById(btn.getAttribute('aria-controls'));
    if (plainBusy[id] || !sampleFn) return;
    if (!out.hidden && out.getAttribute('data-k') === 'ok') {
      out.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    var hash = card.getAttribute('data-hash') || '';
    plainBusy[id] = true;
    btn.disabled = true;
    btn.setAttribute('aria-expanded', 'true');
    showPlainOut(out, 'Thinking…', 'idle');

    function release() { plainBusy[id] = false; btn.disabled = false; }
    function fail(err) {
      var code = err && err.code;
      if (code === 'not_granted') { sampleFn = null; setPlainVisible(false); }
      else if (code === 'rate_limited') showPlainOut(out, 'Try again in a minute.', 'warn');
      else showPlainOut(out, 'Could not explain this: ' + errText(err), 'crit');
      release();
    }

    cachedPlain(id, hash).then(function (text) {
      if (text) { showPlainOut(out, text, 'ok', 'cache'); release(); return null; }
      var ask = plainPrompt(LANE_BY_ID[id], neighbours(id));
      return attempt(function () { return sampleFn(ask, { modelTier: 'quick' }); }).then(function (r) {
        var answer = r && typeof r.text === 'string' ? r.text.trim() : '';
        if (!answer) throw new Error('empty answer');
        showPlainOut(out, answer, 'ok', 'sample');
        if (!db) { release(); return; }
        var doc = { text: answer, sourceHash: hash, createdAt: new Date().toISOString() };
        return attempt(function () { return db.collection(PLAIN).doc(id).set(doc); }).then(release, release);
      }, fail);
    }).then(null, fail);
  }

  // ------------------------------------------------------------------- load

  var answered = false;
  var loadTimer = setTimeout(function () {
    if (answered) return;
    setStatus('Card notes not loaded', 'warn');
    if (!db && !dbWhy) { dbWhy = 'Read-only: card notes not loaded.'; paintAll(); }
  }, LOAD_TIMEOUT);

  function readOnly(text, kind) {
    answered = true;
    clearTimeout(loadTimer);
    setStatus(text, kind || 'idle');
  }

  function docOf(snap) {
    var exists = typeof snap.exists === 'function' ? snap.exists() : snap.exists;
    if (!exists) return null;
    return typeof snap.data === 'function' ? snap.data() : snap.data;
  }

  // Stop listening to the card notes and take down what they painted: they belong to the other board.
  function dropCards() {
    // The subscription may be gone already.
    if (cardsUnsub) { try { cardsUnsub(); } catch (e) { } cardsUnsub = null; }
    cardDocs = {};
    failNote = {};
    cardsState = 'off';
    cardsWhy = dbWhy;
    Object.keys(cards).forEach(function (id) {
      fillForm(id, {});
      paintSync(id);
      paintFlag(id);
      setSaved(id, '', 'idle');
    });
  }

  // The page db belongs to another board. Nothing from this page may write, and the card notes of that board are not shown.
  function lockForeign(other) {
    locked = true;
    db = null;
    dbWhy = 'Read-only: this page belongs to board ' + PAGE_BOARD + '.';
    answered = true;
    clearTimeout(loadTimer);
    setEditable(false);
    setStatus('This page belongs to board ' + PAGE_BOARD + ', but the saved notes are for board ' + String(other) + '. Nothing is saved from this page.', 'crit');
    dropCards();
    paintAll();
  }

  function applyRemote(snap) {
    if (locked) return;
    var remote = docOf(snap);
    if (boardMismatch(remote, PAGE_BOARD)) { lockForeign(remote.board); return; }
    boardDoc = remote;
  }

  function subscribe() {
    try {
      // A bad snapshot must not kill the page, and live updates are optional.
      db.doc(DOC_PATH).onSnapshot(function (snap) { try { applyRemote(snap); } catch (e) { } });
    } catch (e) { }
  }

  function boot() {
    var claude = window.claude;
    if (!claude || typeof claude.use !== 'function') {
      dbWhy = 'Read-only: editing is not available here.';
      readOnly('Read-only: card notes are not available here.');
      paintAll();
      return;
    }
    bootSample(claude);
    var p;
    try { p = Promise.resolve(claude.use('db')); } catch (e) { p = Promise.reject(e); }
    p.then(function (handle) {
      if (!handle) {
        dbWhy = 'Read-only: sign in to edit this card.';
        readOnly('Read-only: sign in to write a card note.');
        paintAll();
        return null;
      }
      db = handle;
      // Read the board doc first: another board's stamp means this page must not show or write that artifact's cards either.
      return Promise.resolve(db.doc(DOC_PATH).get()).then(function (snap) {
        var doc = docOf(snap);
        if (boardMismatch(doc, PAGE_BOARD)) { lockForeign(doc.board); return; }
        subscribeCards();
        boardDoc = doc;
        answered = true;
        clearTimeout(loadTimer);
        setEditable(true);
        setStatus('Notes, band and Done save here. Claude applies them at the next sync.', 'ok');
        subscribe();
      });
    }).catch(function (err) {
      if (locked) return;
      // The board doc could not be read, so the page cannot tell whose artifact this is. Show no card notes and write nothing.
      dbWhy = db ? 'Read-only: the board of the saved notes could not be verified.' : 'Read-only: card notes not loaded.';
      db = null;
      setEditable(false);
      readOnly('Card notes not loaded: ' + errText(err), 'warn');
      paintAll();
    });
  }

  paintLater();
  setEditable(false);
  paintAll();
  setStatus('Loading card notes…', 'idle');
  boot();
})();

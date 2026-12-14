#!/usr/bin/env node
/**
 * seat-exceptions: the seat queue, part 1 (card coord-seat-queue). One read-only look at every builder and a screen of exceptions.
 *
 *   node scripts/coordination/seat-exceptions.mjs [--json]          the screen: the read count first, then each exception once
 *   node scripts/coordination/seat-exceptions.mjs resume            a block for a new seat: each builder (lane, label, head, wait, last fact, run, READY, taps), the open PRs, the exceptions and what was or was not checked
 *   node scripts/coordination/seat-exceptions.mjs ack <row name>    mark one self-certified fact row as audited by the seat
 *   node scripts/coordination/seat-exceptions.mjs ask-check --file <question json>    may the seat ask Dave this? (card seat-approval-checks)
 *       The file is an AskUserQuestion input or hook payload. Exit 1: a builder waits on a seat word and the question names none that waits.
 *       Exit 0: pass, also with a "not checked" line when the board cannot be read. It reads only the board.
 *
 * A wait on the seat is a WAITS ON clause that asks for a seat word. "WAITS ON: nothing|none ..." is none. "WAITS ON: QUEUED <word> after
 * <event>" is a wait the seat has put in a line: ask-check does not count it. A parked lane (PARKED note, or a lease far ahead) never counts.
 *
 * It reads: the board (lane.mjs board --json, a child process), the seat-facts rows (import of readRows), runs.jsonl and the .lock files
 * of the run-lock folder (parsed here, never run-lock.mjs list(), which can sweep a lock), open-prs.json, the open taps (import of
 * tapsOf), the GATE lines of the seat log in the PRIMARY checkout (never a worktree copy: the path it read is printed), the CI of the
 * fork/main head as git has it on disk (no fetch; paged check runs plus the combined status) and the free memory.
 * It writes only inside ~/.claude/state/seat-view/: snapshot.json (--json), audited.json (ack) and ready-seen.json. Nothing else.
 * No lane verb is run except `board --json`. No inbox call, no watermark, no seat-facts write.
 *
 * Exit: 0 read, no exception; 1 at least one exception; 2 usage error (unknown flag or command, an ack of a row that is not in the store).
 * A kind that cannot be tested is printed as "not checked: ...", never as clean. Part 2 (--watch, stats) is a later card step.
 *
 * Test seams, read ONLY when SEAT_QUEUE_ALLOW_ENV is exactly "1": SEAT_VIEW_DIR (the state folder), SEAT_QUEUE_BOARD, SEAT_QUEUE_OPEN_PRS,
 * SEAT_QUEUE_TAPS, SEAT_QUEUE_CI (json files), SEAT_QUEUE_GATE_LOG (a log file), SEAT_QUEUE_FREE_GB, SEAT_QUEUE_NOW (an ISO time),
 * SEAT_QUEUE_SESSION_ID (ask-check).
 * The facts store and the run-lock folder follow their own seams (SEAT_FACTS_ALLOW_ENV with SEAT_FACTS_DIR, RUN_LOCK_DIR).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MIN = 60_000;
const HOUR = 60 * MIN;
// The thresholds of the old stall watch (.claudedocs/re-execution/stall-watch.mjs, apps/agentic-os/src/lib/stalls.ts). Named here, copied nowhere else.
export const STALL_MIN = { readyNoPrecheck: 5, startNoEnd: 25, waitsOnSeat: 10, tapOpen: 5, seatWord: 10, noteAge: 3 };
export const MIN_FREE_GB = 3; // the V7.3 floor of run-lock.mjs (card run-lock-heavy-4, 2026-12-01; was 5)
const FAIL_WINDOW = 6 * HOUR; // a FAIL row older than this is history
const RUN_WINDOW = 3 * HOUR; // a START older than this with no END is a dead run, not a live one
const AUDIT_WINDOW = 24 * HOUR;
const WORD_WINDOW = 3 * HOUR;
// Words that ask the builder for an event (GATE kinds). WRAP, RESUME, LIFT, PATH, READ, NOTE, LAND-DONE and LAND-HOLD ask for none.
const ASKING_WORDS = ['GO', 'RULING', 'LAND-WORD', 'NEXT-CARD', 'CARD'];
const PER_PAGE = 10 * 10; // the largest page the check-runs endpoint gives
const REPO = 'Rev4nchist/Continuous-Claude-v3';

// COPY of the WAITS ON clause of apps/agentic-os/src/lib/note-flags.ts (stall-watch.mjs:89): only the clause counts, "seat" only as the actor.
const WAITS_ON_SEAT = /WAITS ON:(?:(?!NEXT:|MS:|\bthen\b)[^|])*(?:(?<!\bto )(?<!\bfrom )\bthe seat\b(?![- ]page)|\bseat's\b|\bseat\s+(?:GO|word|ruling|read|reply|land|line|switch|answer\b(?! slots))|(?<!\bto )(?<!\bfrom )\bseat\b(?![- ]page)(?! answer slots)[^.;,()|]{0,25}?\b(?:slot|word|MERGE NOW)\b|\bslot word\b)/i;
// A clause that starts with nothing or none is no wait. A clause that starts with QUEUED is a wait the seat has already put in a line.
const NO_WAIT = /WAITS ON:\s*(?:nothing|none)\b/i;
const QUEUED_WAIT = /WAITS ON:\s*QUEUED\b/i;
const waitsOnSeat = (note) => WAITS_ON_SEAT.test(String(note ?? '')) && !NO_WAIT.test(String(note ?? ''));
const START_KINDS = ['PRE-PR', 'HOOK BUILD'];

const ms = (t) => { const v = Date.parse(t); return Number.isNaN(v) ? null : v; };
const sid8 = (s) => String(s ?? '').slice(0, 8);
const head8 = (h) => String(h ?? '').toLowerCase().slice(0, 8);
const label = (l) => `${l.owner_name || 'unnamed'} #${sid8(l.owner_session_id)}`;
const sameHead = (a, b) => { const x = head8(a); const y = head8(b); return x.length >= 7 && y.length >= 7 && (x.startsWith(y.slice(0, 7)) || y.startsWith(x.slice(0, 7))); };
const ageMin = (nowMs, thenMs) => Math.floor((nowMs - thenMs) / MIN);

/** A lane its holder parked on purpose: the PARKED note, or a lease far past the normal one. */
const isParked = (l, nowMs) => String(l.note ?? '').startsWith('PARKED') || (ms(l.lease_expires_at) ?? 0) - nowMs > PARKED_AHEAD;
/** A GATE line names its receiver by session handle (#sid8) or by session name with "_" for a space. */
const sentTo = (l, word) => {
  const to = String(word.to).toLowerCase();
  return (!!l.owner_session_id && to === `#${sid8(l.owner_session_id)}`.toLowerCase()) || to.replace(/_/g, ' ') === String(l.owner_name ?? '').toLowerCase();
};

/** A START in a lane note that stands before NEXT: and has no END of its kind (the rule of stall-watch.mjs:94-96). */
const noteStartsNoEnd = (note) => {
  const before = String(note ?? '').split(/\bNEXT:/)[0];
  return START_KINDS.filter((k) => before.includes(`${k} START`) && !String(note).includes(`${k} END`));
};

const seatHolder = (lanes) => lanes.find((l) => l.id === 're-program')?.owner_session_id ?? null;
// A builder row is a lane with a holder that is not the seat session: a card the seat holds (factory-eval) is the seat's own.
const builderLanes = (lanes) => lanes.filter((l) => l.owner_session_id && l.id !== 're-program' && l.owner_session_id !== seatHolder(lanes));

/** Open runs of runs.jsonl: START rows with no END of the same pid and head, inside the window. */
function openRuns(runs, nowMs) {
  // An END closes a START of the same pid and head only when it is not older than the START: a reused pid must not hide a later run.
  const endsAt = new Map();
  for (const r of runs) if (r.event === 'end') { const k = `${r.pid}|${head8(r.head)}`; endsAt.set(k, [...(endsAt.get(k) ?? []), r.ts]); }
  return runs.filter((r) => r.event === 'start' && nowMs - r.ts <= RUN_WINDOW && !(endsAt.get(`${r.pid}|${head8(r.head)}`) ?? []).some((e) => e >= r.ts));
}

/** The pure screen. input: see the fields used below; every field is data, nothing is read from disk here. */
export function exceptionsOf(input) {
  const { nowMs, lanes = [], rows = [], runs = [], locks = [], openPrs = null, taps = null, gateLines = [], ci = null, freeGB = null, gatePath = '' } = input;
  // The tap store has a "not checked" state of its own (open-taps.mjs): its empty offer list is then no proof of zero taps.
  const tapsRead = !!taps && Array.isArray(taps.offers) && taps.store !== 'not checked';
  const gateRead = input.gateRead !== false; // false: the GATE log was missing or unreadable, which is not the same as an empty log
  const audited = input.audited ?? new Set();
  const readySeen = input.readySeen ?? {};
  const isAlive = input.isAlive ?? (() => false);
  const ex = [];
  const notChecked = [];
  const add = (kind, key, text) => ex.push({ kind, key, text });
  const kinds = [...new Set(rows.map((r) => r.row.kind))].sort();
  // A list that could not be read (missing, corrupt, no rows array) is not an empty list: it is "not checked".
  const prsRead = !!openPrs && Array.isArray(openPrs.rows);
  const prRows = prsRead ? openPrs.rows : [];
  const landed = prsRead ? openPrs.landed?.rows ?? [] : [];
  if (!prsRead) notChecked.push('open PRs not checked: open-prs.json is missing or unreadable');
  const holder = seatHolder(lanes);
  const rowMs = (r) => ms(r.row.at) ?? 0;

  // 1. a FAIL row that no later row of the same lane and kind has replaced
  for (const r of rows) {
    if (r.row.result !== 'FAIL' || nowMs - rowMs(r) > FAIL_WINDOW) continue;
    const later = rows.some((o) => o.row.lane === r.row.lane && o.row.kind === r.row.kind && o.row.result !== 'FAIL' && rowMs(o) > rowMs(r));
    if (!later) add('fail-row', r.name, `${r.row.kind} row of ${r.row.lane} is FAIL at ${r.row.at}`);
  }
  // 2. READY with no land-precheck row for 5 minutes (needs the row kind in the store)
  const readySeenNext = {};
  for (const p of prRows) if (p.ready === true) readySeenNext[`${p.pr}:${String(p.head ?? '').slice(0, 7)}`] = readySeen[`${p.pr}:${String(p.head ?? '').slice(0, 7)}`] ?? nowMs;
  if (!prsRead) Object.assign(readySeenNext, readySeen); // an unread list says nothing about READY: keep the last first-seen times
  if (!kinds.includes('land-precheck')) notChecked.push('READY check not run: no land-precheck row exists in the store (land-tail has not landed)');
  else {
    for (const p of prRows) {
      if (p.ready !== true) continue;
      const key = `${p.pr}:${String(p.head ?? '').slice(0, 7)}`;
      const seen = readySeen[key];
      if (seen === undefined || nowMs - seen < STALL_MIN.readyNoPrecheck * MIN) continue;
      if (!rows.some((r) => r.row.kind === 'land-precheck' && sameHead(r.row.head, p.head))) add('ready-no-precheck', key, `PR ${p.pr} is READY for ${ageMin(nowMs, seen)} min with no land-precheck row for head ${head8(p.head)}`);
    }
  }
  // 3. a merge with no land-recheck row
  if (!kinds.includes('land-recheck')) notChecked.push('merge check not run: no land-recheck row exists in the store (land-tail has not landed)');
  else {
    for (const m of landed) {
      const at = ms(m.mergedAt);
      if (at === null || nowMs - at > AUDIT_WINDOW || nowMs - at < STALL_MIN.readyNoPrecheck * MIN) continue;
      // post-land.mjs writes head = the PR head and facts.mergeSha (never facts.sha): join on the merge sha there, and on the PR number as a second key.
      const has = rows.some((r) => r.row.kind === 'land-recheck' && (sameHead(r.row.head, m.sha) || sameHead(r.row.facts?.sha, m.sha) || sameHead(r.row.facts?.mergeSha, m.sha) || (Number.isInteger(r.row.facts?.pr) && r.row.facts.pr === m.pr)));
      if (!has) add('merge-no-recheck', String(m.pr), `PR ${m.pr} merged ${ageMin(nowMs, at)} min ago (${head8(m.sha)}) with no land-recheck row`);
    }
  }
  // 4. a START with no END for 25 minutes
  const open = openRuns(runs, nowMs);
  for (const r of open) {
    if (nowMs - r.ts >= STALL_MIN.startNoEnd * MIN) add('start-no-end', `${r.pid}:${head8(r.head)}`, `run START of head ${head8(r.head)} (pid ${r.pid}) has no END for ${ageMin(nowMs, r.ts)} min`);
  }
  // 5. a lock and a note that disagree
  const live = locks.filter((l) => isAlive(l.pid));
  const notes = lanes.map((l) => String(l.note ?? ''));
  for (const l of live) {
    const h = head8(l.head);
    if (!notes.some((n) => n.toLowerCase().includes(h))) add('lock-note-disagree', `lock:${l.pid}`, `live lock (pid ${l.pid}, head ${h}) and no lane note names that head`);
  }
  for (const l of builderLanes(lanes)) {
    const started = noteStartsNoEnd(l.note);
    const updated = ms(l.updated_at);
    if (!started.length || updated === null || nowMs - updated < STALL_MIN.noteAge * MIN) continue;
    const named = (String(l.note).toLowerCase().match(/\b[0-9a-f]{8}\b/g) ?? []);
    const agree = named.length
      ? open.some((r) => named.includes(head8(r.head))) || live.some((k) => named.includes(head8(k.head)))
      : open.length > 0 || live.length > 0;
    if (!agree) add('lock-note-disagree', `note:${l.id}`, `note of ${l.id} says ${started[0]} START with no END, the run log and the locks show no open run`);
  }
  // 6. main CI red or unreadable in full
  const checked = [];
  if (ci?.state === 'ok') checked.push(`main CI ok: ${ci.detail}`);
  if (!ci || ci.state === 'not-checked') notChecked.push(`main CI not checked${ci?.detail ? ` (${ci.detail})` : ''}`);
  else if (ci.state === 'red' || ci.state === 'short') add('ci-red', 'ci', `main CI: ${ci.detail}`);
  // 7. free memory
  if (freeGB === null) notChecked.push('free memory not checked');
  else if (freeGB < MIN_FREE_GB) add('low-memory', 'memory', `${freeGB.toFixed(1)} GB free, under ${MIN_FREE_GB} GB`);
  // 8. a go row whose writer is not the re-program holder
  if (holder === null) notChecked.push('go-row writers not checked: no session holds re-program');
  else {
    for (const r of rows) {
      if (r.row.kind !== 'go' || nowMs - rowMs(r) > FAIL_WINDOW) continue;
      if (r.row.facts?.sessionId !== holder) add('go-writer-not-holder', r.name, `go row of ${r.row.lane} written by ${r.row.writer}, not the current holder of re-program`);
    }
  }
  // 9. a self-certified row not yet audited (every kind except go)
  for (const r of rows) {
    if (r.row.kind === 'go' || audited.has(r.name) || nowMs - rowMs(r) > AUDIT_WINDOW) continue;
    add('unaudited-row', r.name, `${r.row.kind} row of ${r.row.lane} (${r.row.result}) is not audited: run ack ${r.name}`);
  }
  // 10. a seat word with no builder event in the 10 minutes after it
  notChecked.push('seat DMs not read: no read-only verb gives the seat\'s sent DMs (GATE lines only)');
  if (!gateRead) notChecked.push(`GATE log not checked: ${gatePath || 'no path'} is missing or unreadable, so the seat-word check did not run`);
  for (const w of gateRead ? gateLines : []) {
    if (!ASKING_WORDS.includes(w.kind) || w.to === 'all' || nowMs - w.timeMs > WORD_WINDOW || nowMs - w.timeMs < STALL_MIN.seatWord * MIN) continue;
    const theirs = lanes.filter((l) => sentTo(l, w));
    if (!theirs.length) continue;
    const event = theirs.some((l) => (ms(l.updated_at) ?? 0) > w.timeMs) || rows.some((r) => theirs.some((l) => l.id === r.row.lane) && rowMs(r) > w.timeMs);
    if (!event) add('seat-word-no-event', `${w.timeMs}|${w.kind}|${w.to}`, `${w.kind} word to ${w.to} ${ageMin(nowMs, w.timeMs)} min ago: no lane update or fact row since`);
  }
  // 11. a note that has waited on the seat for 10 minutes
  for (const l of builderLanes(lanes)) {
    const updated = ms(l.updated_at);
    const note = String(l.note ?? '');
    if (l.state === 'done' || isParked(l, nowMs) || !waitsOnSeat(note) || updated === null) continue;
    // A seat word (GATE line) to this builder that is newer than the note is the answer the note waits for: the note is stale, not the seat.
    const answered = gateRead && gateLines.some((w) => ASKING_WORDS.includes(w.kind) && w.to !== 'all' && sentTo(l, w) && w.timeMs > updated);
    if (!answered && nowMs - updated >= STALL_MIN.waitsOnSeat * MIN) add('note-waits-on-seat', l.id, `note of ${l.id} has waited on the seat for ${ageMin(nowMs, updated)} min`);
  }
  // 12. a tap open for more than 5 minutes
  if (!tapsRead) notChecked.push(`open taps not checked${taps?.store === 'not checked' ? ': the tap store is in the "not checked" state' : ''}`);
  else {
    for (const o of taps.offers ?? []) {
      if (o.ageMin > STALL_MIN.tapOpen) add('tap-open', `${o.session}|${o.step}|${o.pr}`, `${o.step} tap for PR ${o.pr} (head ${o.head7}) is open for ${o.ageMin} min`);
    }
  }
  const read = {
    lanes: lanes.length, rows: rows.length, kinds, runs: runs.length, locks: locks.length, openPrs: prsRead ? prRows.length : null,
    taps: tapsRead ? taps.offers.length : null, gateLines: gateRead ? gateLines.length : null, gatePath,
  };
  return { read, exceptions: ex, notChecked, checked, readySeen: readySeenNext };
}

const readLine = (r) => `read: ${r.lanes} lane(s), ${r.rows} fact row(s) (kinds: ${r.kinds.join(', ') || 'none'}), ${r.runs} run(s), ${r.locks} lock(s), ${r.openPrs === null ? 'open PRs not read' : `${r.openPrs} open PR(s)`}, ${r.taps === null ? 'taps not read' : `${r.taps} tap(s)`}, ${r.gateLines === null ? 'GATE log not read' : `${r.gateLines} GATE line(s)`} from ${r.gatePath || 'no log'}`;

export function renderText(result) {
  const out = [readLine(result.read)];
  if (!result.exceptions.length) out.push('no exceptions');
  for (const e of result.exceptions) out.push(`EXCEPTION ${e.kind}: ${e.text}`);
  for (const c of result.checked ?? []) out.push(`checked: ${c}`);
  for (const n of result.notChecked) out.push(`not checked: ${n}`);
  return out.join('\n');
}

/**
 * The builder that owns a tap with no PR (CLI finding of PR 813). The session of such a tap is the worktree folder or the branch name
 * (open-taps.mjs sessionOf). An exact branch match wins. A folder name or a lane id is weaker: it counts only when it names one builder.
 * A name that fits two builders belongs to none: one tap never counts twice.
 */
function tapOwnerOf(offer, builders) {
  const s = String(offer.session);
  const withBranch = builders.filter((l) => l.branch);
  const strong = withBranch.filter((l) => String(l.branch).slice(0, 40) === s);
  if (strong.length) return strong.length === 1 ? strong[0].id : null;
  const weak = withBranch.filter((l) => String(l.branch).split('/').pop().slice(0, 40) === s || l.id === s);
  return weak.length === 1 ? weak[0].id : null;
}

/** True when the text names this waiting builder: its lane id, its #sid8 or its session name, each as a whole word. */
const namesBuilder = (text, w) => [w.lane, `#${w.sid8}`, w.name].some((n) => n && n !== 'unnamed'
  && new RegExp(`(?<![\\w-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i').test(text));

/**
 * May the seat ask Dave this question (card seat-approval-checks, check 2)? Only the holder of re-program is ever refused. It is refused when
 * a builder waits on a seat word and the question names no waiting builder. { refuse, waiting: [{ lane, name, sid8 }], text }. Pure.
 */
export function askBlockers({ nowMs, lanes = [], sessionId = '', question = '' }) {
  if (!sessionId || sessionId !== seatHolder(lanes)) return { refuse: false, waiting: [], text: '' };
  const waiting = builderLanes(lanes)
    .filter((l) => l.state !== 'done' && !isParked(l, nowMs) && waitsOnSeat(l.note) && !QUEUED_WAIT.test(String(l.note)))
    .map((l) => ({ lane: l.id, name: l.owner_name || 'unnamed', sid8: sid8(l.owner_session_id) }));
  const unnamed = waiting.filter((w) => !namesBuilder(question, w));
  const refuse = waiting.length > 0 && unnamed.length === waiting.length;
  const list = unnamed.map((w) => `${w.name} #${w.sid8} (lane ${w.lane})`).join(', ');
  let text = '';
  if (refuse) text = `Do not ask Dave yet: ${list} ${unnamed.length > 1 ? 'wait' : 'waits'} on a seat word. Send that word first, or name a waiting builder in the question.`;
  else if (unnamed.length) text = `Notice: ${list} also waits on a seat word.`;
  return { refuse, waiting, text };
}

/** One row per builder (a lane with a holder, not the seat). */
export function snapshotOf(input) {
  const { nowMs, lanes = [], rows = [], runs = [], openPrs = null, taps = null } = input;
  const prRows = openPrs?.rows ?? [];
  const open = openRuns(runs, nowMs);
  const res = exceptionsOf(input);
  const blds = builderLanes(lanes);
  const builders = blds.map((l) => {
    const mine = rows.filter((r) => r.row.lane === l.id).sort((a, b) => (ms(a.row.at) ?? 0) - (ms(b.row.at) ?? 0));
    const last = mine[mine.length - 1]?.row ?? null;
    const head = last?.head ?? null;
    const run = head ? open.find((r) => head8(r.head) === head8(head)) : null;
    const pr = l.branch ? prRows.find((p) => p.headRef === l.branch) : null;
    const updated = ms(l.updated_at);
    const waits = !isParked(l, nowMs) && waitsOnSeat(l.note) && updated !== null ? ageMin(nowMs, updated) : null;
    // A tap before a PR exists has no pr: tapOwnerOf names its one builder, or none.
    const tapCount = (taps?.offers ?? []).filter((o) => (pr && o.pr === pr.pr)
      || (l.owner_session_id && String(o.session).startsWith(sid8(l.owner_session_id)))
      || (o.pr == null && tapOwnerOf(o, blds) === l.id)).length;
    return {
      lane: l.id, label: label(l), head, lastFact: last ? { kind: last.kind, result: last.result, at: last.at } : null,
      openRun: run ? { pid: run.pid, head: run.head, ageMin: ageMin(nowMs, run.ts) } : null,
      ready: pr ? pr.ready ?? null : null, waitsOnAgeMin: waits, taps: tapCount,
    };
  });
  return { exportedAt: new Date(nowMs).toISOString(), read: res.read, builders };
}

/** Hours a card may sit with no note before the plain view calls it stuck. */
export const STUCK_H = 4;
// A parked card holds a lease far past the 90 minute normal one (lane.mjs park runs 2h to 7d). A parked card waits on purpose.
const PARKED_AHEAD = 100 * MIN;
const WAITS_ON_DAVE = /WAITS ON:(?:(?!NEXT:|MS:)[^|])*\bDave\b/i;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);

/**
 * The plain view for Dave (card seat-resume-plain-view): Needs Dave, In flight, Stuck over STUCK_H h. One blurb line for each open PR, then one for
 * each builder card with no open PR. Read only. An unread PR list gives openPrs null, never a count of zero.
 */
export function plainView(input) {
  const { nowMs, lanes = [], openPrs = null } = input;
  const prsRead = !!openPrs && Array.isArray(openPrs.rows);
  const prRows = prsRead ? openPrs.rows : [];
  const buckets = { needsDave: [], stuck: [], inFlight: [] };
  const parked = (l) => (ms(l.lease_expires_at) ?? 0) - nowMs > PARKED_AHEAD;
  const quiet = (l) => !!l && !parked(l) && ms(l.updated_at) !== null && nowMs - ms(l.updated_at) > STUCK_H * 60 * MIN;
  const listed = new Set();
  for (const p of prRows) {
    const lane = lanes.find((l) => l.branch === p.headRef) ?? lanes.find((l) => `card/${l.id}` === p.headRef);
    if (lane) listed.add(lane.id);
    const tapped = p.lastTap?.step === 'land' && p.lastTap.headMatches !== false;
    const [bucket, state] = p.draft === true ? ['needsDave', 'a draft: waits on your review pick']
      : tapped ? ['inFlight', 'your Land tap is recorded: waits on the land']
        : p.ready === true ? ['needsDave', 'ready: waits on your Land tap']
          : quiet(lane) ? ['stuck', `not ready, no card note for ${Math.floor((nowMs - ms(lane.updated_at)) / (60 * MIN))} h`]
            : ['inFlight', p.ready === false ? 'checks or review not done' : 'state not read'];
    buckets[bucket].push(`PR ${p.pr}: ${lane?.title ? oneLine(lane.title) : `${oneLine(p.headRef)} (no card)`} (${state})`);
  }
  const prsListed = buckets.needsDave.length + buckets.stuck.length + buckets.inFlight.length;
  for (const l of builderLanes(lanes)) {
    if (listed.has(l.id)) continue;
    const [bucket, state] = WAITS_ON_DAVE.test(String(l.note ?? '')) ? ['needsDave', 'waits on you']
      : quiet(l) ? ['stuck', `no card note for ${Math.floor((nowMs - ms(l.updated_at)) / (60 * MIN))} h`]
        : ['inFlight', parked(l) ? 'parked' : 'work in progress'];
    buckets[bucket].push(`card ${l.id}: ${oneLine(l.title) || '(no title)'} (${state})`);
  }
  const head = [['needsDave', 'Needs Dave'], ['inFlight', 'In flight'], ['stuck', `Stuck over ${STUCK_H} h`]];
  const lines = ['plain view'];
  for (const [key, name] of head) {
    lines.push(`${name} (${buckets[key].length}):`);
    for (const l of buckets[key]) lines.push(`  ${l}`);
  }
  lines.push(`open PRs in this view: ${prsRead ? `${prsListed} of ${prRows.length}` : 'not read'}`);
  return { buckets, openPrs: prsRead ? prRows.length : null, prsListed, lines };
}

/**
 * The block a new seat reads first (a seat that compacts or wraps). It has the read count, one line for each builder (lane, label, head, wait,
 * last fact, open run, READY, taps), the open PRs, the exceptions, what was not checked and what was checked. Every part prints, also when empty
 * ("none"), and an unread list says "not read": no part is silent.
 */
export function resumeText(input) {
  const snap = snapshotOf(input);
  const res = exceptionsOf(input);
  const out = [readLine(snap.read), ...plainView(input).lines, 'builders (lane | label | head | wait | last fact | run | READY | taps):'];
  for (const b of snap.builders) {
    const wait = b.waitsOnAgeMin === null ? 'no wait on the seat' : `waits ${b.waitsOnAgeMin} min`;
    const last = b.lastFact ? `last ${b.lastFact.kind} ${b.lastFact.result}` : 'no fact row';
    const run = b.openRun ? `run open ${b.openRun.ageMin} min` : 'no open run';
    const ready = b.ready === true ? 'READY' : b.ready === false ? 'not ready' : 'no PR';
    out.push(`${b.lane} | ${b.label} | head ${String(b.head ?? 'none').slice(0, 7)} | ${wait} | ${last} | ${run} | ${ready} | ${b.taps} tap(s)`);
  }
  if (!snap.builders.length) out.push('no builder holds a lane');
  const prs = input.openPrs;
  if (!prs || !Array.isArray(prs.rows)) out.push('open PRs: not read');
  else if (!prs.rows.length) out.push('open PRs: none');
  else out.push(`open PRs: ${prs.rows.map((p) => `PR ${p.pr} ${p.headRef} head ${String(p.head ?? '').slice(0, 7)}${p.ready === true ? ' READY' : ''}${p.lastTap ? ' tap on record' : ''}`).join('; ')}`);
  out.push(res.exceptions.length ? `exceptions: ${res.exceptions.length}` : 'exceptions: none');
  for (const e of res.exceptions) out.push(`  ${e.kind} ${e.key}: ${e.text}`);
  for (const c of res.checked ?? []) out.push(`checked: ${c}`);
  for (const n of res.notChecked) out.push(`not checked: ${n}`);
  return out.join('\n');
}

// ---------------- the real inputs ----------------

const seamsOn = (env) => env.SEAT_QUEUE_ALLOW_ENV === '1';
const seam = (env, name) => (seamsOn(env) ? env[name] || '' : '');
const home = (...p) => path.join(os.homedir(), ...p);
const stateDir = (env) => seam(env, 'SEAT_VIEW_DIR') || home('.claude', 'state', 'seat-view');
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

function writeJsonAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`);
  // On Windows a rename onto a file that another process has open for reading fails with EPERM, EBUSY or EACCES: retry for 2 s.
  for (let i = 0; ; i++) {
    try { renameSync(tmp, file); return; } catch (e) {
      if (i >= RENAME_TRIES || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { rmSync(tmp, { force: true }); throw e; }
      sleepMs(20);
    }
  }
}

const RENAME_TRIES = 5 * 20; // 20 ms apart: about 2 s
const ACK_LOCK_WAIT_MS = 10_000;
const ACK_LOCK_STALE_MS = 30_000;
const sleepMs = (n) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, n);

const LOCK_BUSY = ['EEXIST', 'EPERM', 'EACCES', 'EBUSY']; // Windows: EPERM while the last holder's delete is pending
const readText = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * Take over a lock that was seen stale (CLI finding of PR 813: a delete after the stale check could remove a replacement lock).
 * The lock is renamed to a name of our own (atomic: it moves whatever is there now), and the moved file is read. It is deleted only if
 * it holds the text that was seen. A replacement lock is put back with create-exclusive. Returns true when the stale lock is gone.
 */
export function lockTakeOverStale(lock, seen) {
  const mine = `${lock}.stale.${process.pid}.${randomUUID()}`;
  try { renameSync(lock, mine); } catch { return false; } // gone already, or busy: the caller loops
  const text = readText(mine);
  if (text === seen.text) { rmSync(mine, { force: true }); return true; }
  try { if (text !== null) writeFileSync(lock, text, { flag: 'wx' }); } catch { /* a newer lock exists already: leave it */ }
  rmSync(mine, { force: true });
  return false;
}

/** Remove the lock only when it still holds our token: a lock another process took over is not ours to delete. */
export function lockRelease(lock, token) {
  if (readText(lock) === token) rmSync(lock, { force: true });
}

/** Take lock: create-exclusive with a token of our own. A stale lock (not touched for staleMs) is taken over by lockTakeOverStale. */
function lockTake(lock, waitMs, staleMs = ACK_LOCK_STALE_MS) {
  const token = `${process.pid}:${randomUUID()}`;
  const began = Date.now();
  for (;;) {
    try { writeFileSync(lock, token, { flag: 'wx' }); return token; } catch (e) {
      if (!LOCK_BUSY.includes(e.code)) throw e;
      let tookOver = false;
      try {
        const seen = { text: readText(lock), mtimeMs: statSync(lock).mtimeMs };
        if (seen.text !== null && Date.now() - seen.mtimeMs > staleMs) tookOver = lockTakeOverStale(lock, seen);
      } catch { /* the holder just released it */ }
      if (tookOver) continue; // the stale lock is gone: create ours at once, even with no wait left
      if (Date.now() - began > waitMs) throw new Error(`${path.basename(lock)} is locked by another run: try again`);
      sleepMs(20);
    }
  }
}

/** Add one name to audited.json under an exclusive lock file: the file is read again inside the lock, so two acks never drop each other's name. */
function ackName(dir, name, waitMs = ACK_LOCK_WAIT_MS) {
  mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'audited.lock');
  const token = lockTake(lock, waitMs);
  try {
    const names = new Set(readJson(path.join(dir, 'audited.json'))?.names ?? []);
    names.add(name);
    writeJsonAtomic(path.join(dir, 'audited.json'), { names: [...names].sort() });
  } finally { lockRelease(lock, token); }
}

function primaryRoot() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim().replace(/\\/g, '/') : '';
  return common ? common.replace(/\/\.git\/?$/, '') : process.cwd();
}

function boardLanes(env) {
  const stub = seam(env, 'SEAT_QUEUE_BOARD');
  if (stub) { const d = readJson(stub); return Array.isArray(d) ? d : d?.lanes ?? null; }
  const r = spawnSync(process.execPath, [home('.claude', 'scripts', 'lane.mjs'), 'board', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  try { const d = JSON.parse(r.stdout); return Array.isArray(d) ? d : d.lanes ?? null; } catch { return null; }
}

function runLockInputs(env) {
  const dir = env.RUN_LOCK_DIR || home('.claude', 'state', 'run-locks');
  const runs = [];
  const locks = [];
  if (existsSync(path.join(dir, 'runs.jsonl'))) {
    for (const line of readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split(/\r?\n/)) { try { if (line.trim()) runs.push(JSON.parse(line)); } catch { /* a bad line is skipped */ } }
  }
  // Same filter as run-lock.mjs lockRecords: gate.lock is the gate mutex, and a run record has a kind and a pid.
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith('.lock') && f !== 'gate.lock') { const d = readJson(path.join(dir, f)); if (d && d.kind && d.pid) locks.push(d); }
  return { runs, locks };
}

const pidAlive = (pid) => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The CI verdict from the reads: a short list, a red run or status, or ok. A failed combined-status read is "not-checked", never ok. */
export function ciFrom({ head, total, runs, status, statusOk }) {
  const want = Number(total);
  if (!Number.isInteger(want) || runs.length < want) return { state: 'short', detail: `listed ${runs.length} of ${total} check runs on ${head.slice(0, 8)}` };
  const bad = runs.filter(([, , c]) => ['failure', 'cancelled', 'timed_out', 'action_required'].includes(c));
  if (bad.length || status === 'failure' || status === 'error') return { state: 'red', detail: `${bad.map(([n]) => n).join(', ') || `combined status ${status}`} on ${head.slice(0, 8)}` };
  if (!statusOk) return { state: 'not-checked', detail: `combined status read failed on ${head.slice(0, 8)}` };
  return { state: 'ok', detail: `${runs.length} check run(s) on ${head.slice(0, 8)}, none failing` };
}

/** CI of the fork/main head as git has it on disk: paged check runs (a short list is "short") plus the combined status. */
function ciOf(env) {
  const stub = seam(env, 'SEAT_QUEUE_CI');
  if (stub) return readJson(stub) ?? { state: 'not-checked', detail: 'stub unreadable' };
  const sha = spawnSync('git', ['rev-parse', 'fork/main'], { encoding: 'utf8', windowsHide: true });
  if (sha.status !== 0) return { state: 'not-checked', detail: 'no fork/main ref on disk' };
  const head = sha.stdout.trim();
  const gh = (args) => spawnSync('gh', ['api', ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  const total = gh([`repos/${REPO}/commits/${head}/check-runs?per_page=1`, '--jq', '.total_count']);
  const list = gh([`repos/${REPO}/commits/${head}/check-runs?per_page=${PER_PAGE}`, '--paginate', '--jq', '.check_runs[] | [.name,.status,.conclusion] | @tsv']);
  const status = gh([`repos/${REPO}/commits/${head}/status`, '--jq', '.state']);
  if (total.status !== 0 || list.status !== 0) return { state: 'not-checked', detail: 'gh check-runs read failed' };
  const runs = list.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.split('\t'));
  return ciFrom({ head, total: total.stdout.trim(), runs, status: status.status === 0 ? status.stdout.trim() : '', statusOk: status.status === 0 });
}

async function tapsOf(env, nowMs) {
  const stub = seam(env, 'SEAT_QUEUE_TAPS');
  if (stub) return readJson(stub);
  try {
    const m = await import('./open-taps.mjs');
    const t = m.tapsOf({ now: new Date(nowMs) });
    return t && Array.isArray(t.offers) ? t : null;
  } catch { return null; }
}

/** Read the seat log once: { gatePath, lines, bad, ok }. ok is false when the file is missing or unreadable (not the same as an empty log). */
async function gateLogOf(env) {
  const gatePath = seam(env, 'SEAT_QUEUE_GATE_LOG') || path.join(primaryRoot(), '.claudedocs', 'coordination', 'milestones', 're-program.md');
  const gate = await import('./gate-lines.mjs');
  try {
    const r = gate.readGateLines(readFileSync(gatePath, 'utf8'));
    return { gatePath, lines: r.lines, bad: r.bad.length, ok: true };
  } catch { return { gatePath, lines: [], bad: 0, ok: false }; }
}

const round1 = (n) => Math.round(n * 10) / 10;
const hourKey = (ms, offMin) => { const iso = new Date(ms + offMin * MIN).toISOString(); return `${iso.slice(0, 10)} ${iso.slice(11, 13)}:00`; };

/**
 * Ask-to-word waits from GATE lines (card coord-seat-queue part 2b). A word is in the window when its time is in [sinceMs, nowMs]. Its wait is
 * word time minus ask time, when it has an ask that is not after the word. Groups: kind, builder (the receiver), hour of the word in the
 * offset given (tzOffsetMin: minutes to add to UTC; null = the local offset at that instant).
 */
export function statsOf({ lines, nowMs, sinceMs, tzOffsetMin = null, gatePath = '' }) {
  const inWin = lines.filter((l) => l.timeMs >= sinceMs && l.timeMs <= nowMs);
  const waits = [];
  let askAfterWord = 0;
  let noAsk = 0;
  for (const l of inWin) {
    if (l.askMs === null || l.askMs === undefined) { noAsk++; continue; }
    if (l.askMs > l.timeMs) { askAfterWord++; continue; }
    waits.push({ kind: l.kind, to: l.to, min: (l.timeMs - l.askMs) / MIN, hour: hourKey(l.timeMs, tzOffsetMin ?? -new Date(l.timeMs).getTimezoneOffset()) });
  }
  const group = (field) => {
    const m = new Map();
    for (const w of waits) m.set(w[field], [...(m.get(w[field]) ?? []), w.min]);
    return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, v]) => {
      const total = v.reduce((a, b) => a + b, 0);
      return { key, n: v.length, totalMin: round1(total), meanMin: round1(total / v.length), maxMin: round1(Math.max(...v)) };
    });
  };
  return {
    read: { lines: lines.length, inWindow: inWin.length, withWait: waits.length, askAfterWord, noAsk, gatePath, sinceMs },
    byKind: group('kind'), byBuilder: group('to'), byHour: group('hour'),
  };
}

export function renderStats(s, bad = 0) {
  const r = s.read;
  const out = [`stats: ${r.lines} GATE line(s) read from ${r.gatePath || 'no log'}, ${r.inWindow} in the window, ${r.withWait} with a wait (no ask: ${r.noAsk}, ask after the word: ${r.askAfterWord}, bad lines: ${bad}), since ${new Date(r.sinceMs).toISOString()}`];
  for (const [label, rows] of [['kind', s.byKind], ['builder', s.byBuilder], ['hour', s.byHour]]) {
    for (const g of rows) out.push(`by ${label}: ${g.key} n=${g.n} total=${g.totalMin} mean=${g.meanMin} max=${g.maxMin}`);
  }
  return out.join('\n');
}

/** "90m", "6h", "2d" or an ISO time with an offset -> ms, or null. */
function sinceOf(text, nowMs) {
  const m = /^(\d+)([mhd])$/.exec(String(text));
  if (m) return nowMs - Number(m[1]) * { m: MIN, h: 60 * MIN, d: 24 * 60 * MIN }[m[2]];
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(String(text))) { const v = Date.parse(text); return Number.isNaN(v) ? null : v; }
  return null;
}

async function loadInput(env, opts = {}) {
  const nowMs = seam(env, 'SEAT_QUEUE_NOW') ? ms(env.SEAT_QUEUE_NOW) : Date.now();
  const lanes = boardLanes(env);
  if (!lanes) throw new Error('the board could not be read (lane.mjs board --json)');
  const facts = await import('./seat-facts.mjs');
  const rows = facts.readRows({}, { env });
  const { runs, locks } = runLockInputs(env);
  const openPrs = readJson(seam(env, 'SEAT_QUEUE_OPEN_PRS') || home('.claude', 'state', 'lane-dash', 'open-prs.json'));
  const { gatePath, lines: gateLines, ok: gateRead } = await gateLogOf(env);
  const dir = stateDir(env);
  const audited = new Set(readJson(path.join(dir, 'audited.json'))?.names ?? []);
  const readySeen = readJson(path.join(dir, 'ready-seen.json')) ?? {};
  const free = seam(env, 'SEAT_QUEUE_FREE_GB');
  return {
    nowMs, lanes, rows, runs, locks, openPrs, taps: await tapsOf(env, nowMs), gateLines, gateRead, gatePath, ci: opts.ci ?? ciOf(env),
    freeGB: free ? Number(free) : os.freemem() / 2 ** 30, audited, readySeen, isAlive: pidAlive,
  };
}

/** ask-check --file <json>: exit 1 refused, 0 pass (also when not checked), 2 usage. Reads the board only. */
function askCheckRun(args, env) {
  if (args.length !== 2 || args[0] !== '--file') return { code: 2, out: '', err: `ask-check needs --file <question json>\n${USAGE}` };
  const doc = readJson(args[1]);
  const questions = doc?.tool_input?.questions ?? doc?.questions;
  if (!Array.isArray(questions)) return { code: 2, out: '', err: 'seat-exceptions: the question file has no questions list' };
  const words = [];
  const walk = (v) => { if (typeof v === 'string') words.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(questions);
  const lanes = boardLanes(env);
  if (!lanes) return { code: 0, out: 'ask-check not checked: the board could not be read, so the question passes', err: '' };
  const nowMs = seam(env, 'SEAT_QUEUE_NOW') ? ms(env.SEAT_QUEUE_NOW) : Date.now();
  const payloadSession = typeof doc.session_id === 'string' ? doc.session_id : '';
  const sessionId = seam(env, 'SEAT_QUEUE_SESSION_ID') || env.CLAUDE_CODE_SESSION_ID || payloadSession;
  const r = askBlockers({ nowMs, lanes, sessionId, question: words.join('\n') });
  return { code: r.refuse ? 1 : 0, out: r.text || 'ask-check passed', err: '' };
}

const USAGE = 'usage: node scripts/coordination/seat-exceptions.mjs [--json] | resume | ack <row name> | ask-check --file <json> | stats [--since <90m|6h|2d|ISO time>] [--json] | --watch [--interval S] [--max-ticks N]';

export const WATCH_REPEAT_MIN = 60;
export const WATCH_CI_EVERY_MIN = 5;
// Not-checked lines that are true on every tick (the screen prints them too): a watch line for them would be noise, not news.
const WATCH_KNOWN_GAPS = /^seat DMs not read|^(READY|merge) check not run: no land-/;

/**
 * One watch tick (pure). res is the screen result. sent maps "kind|key" to the time it was last printed. A key prints when it is new or when
 * its last print is at least repeatMs old. A key that cleared and came back inside repeatMs does not print again. A not-checked line prints
 * as "WATCH not-checked <text>" under the same rule, so a failed read never goes quiet. Returns { lines, sent }.
 */
export function watchTick(res, sent, nowMs, repeatMs) {
  const next = {};
  for (const [k, at] of Object.entries(sent)) if (nowMs - at < repeatMs) next[k] = at;
  const lines = [];
  const consider = (key, line) => {
    if (key in next) return;
    next[key] = nowMs;
    lines.push(line);
  };
  for (const e of res.exceptions) consider(`${e.kind}|${e.key}`, `WATCH ${e.kind} ${e.key}: ${e.text}`);
  for (const n of res.notChecked) if (!WATCH_KNOWN_GAPS.test(n)) consider(`not-checked|${n.slice(0, 80)}`, `WATCH not-checked ${n}`);
  return { lines, sent: next };
}

/**
 * The watch loop. load(tick, { readCi }) returns the screen input (it may throw); nowOf(tick) is the time of the tick; emit(line) prints.
 * CI is read on the first tick and then once per WATCH_CI_EVERY_MIN: between reads the last CI result is carried. A load that throws is a
 * "read failed" not-checked line, never silence.
 */
export async function watchLoop({ load, nowOf, emit, readState, writeState, intervalMs, maxTicks = null, onTick = () => {} }) {
  let lastCi = null;
  let lastCiAt = null;
  let carriedSeen = null; // READY first-seen times of the last good tick: a loader that reads an empty map each tick must not restart the 5 minutes
  for (let tick = 0; maxTicks === null || tick < maxTicks; tick++) {
    const nowMs = nowOf(tick);
    onTick(tick);
    const readCi = lastCiAt === null || nowMs - lastCiAt >= WATCH_CI_EVERY_MIN * MIN;
    let res;
    try {
      const input = await load(tick, { readCi });
      if (readCi) { lastCi = input.ci ?? null; lastCiAt = nowMs; } else input.ci = lastCi;
      if (carriedSeen !== null) input.readySeen = carriedSeen;
      res = exceptionsOf({ ...input, nowMs });
      carriedSeen = res.readySeen ?? carriedSeen; // a failed read (the catch below) leaves the last good state
    } catch (e) {
      res = { exceptions: [], notChecked: [`read failed: ${String(e.message).split('\n')[0]}`] };
    }
    const before = readState();
    const r = watchTick(res, before, nowMs, WATCH_REPEAT_MIN * MIN);
    for (const l of r.lines) emit(l);
    if (JSON.stringify(r.sent) !== JSON.stringify(before)) writeState(r.sent);
    if (maxTicks === null || tick + 1 < maxTicks) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

async function watchRun(env, { intervalS, maxTicks }, emit) {
  const dir = stateDir(env);
  mkdirSync(dir, { recursive: true });
  const intervalMs = intervalS * 1000;
  const lock = path.join(dir, 'watch.lock');
  let token;
  try { token = lockTake(lock, 0, Math.max(120_000, 3 * intervalMs)); } catch (e) { return { code: 2, out: '', err: `seat-exceptions: ${String(e.message).split('\n')[0]} (another --watch runs)` }; }
  const stop = () => { lockRelease(lock, token); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const stateFile = path.join(dir, 'watch-state.json');
  const startMs = seam(env, 'SEAT_QUEUE_NOW') ? ms(env.SEAT_QUEUE_NOW) : Date.now();
  const stepMin = Number(seam(env, 'SEAT_QUEUE_NOW_STEP_MIN')) || null;
  const nowOf = (tick) => (stepMin ? startMs + tick * stepMin * MIN : Date.now());
  try {
    await watchLoop({
      load: (tick, { readCi }) => loadInput(env, readCi ? {} : { ci: { state: 'ok', detail: 'carried' } }),
      nowOf, emit, intervalMs, maxTicks,
      onTick: () => { try { utimesSync(lock, new Date(), new Date()); } catch { /* the lock is ours; a touch that fails is not fatal */ } },
      readState: () => readJson(stateFile)?.sent ?? {},
      writeState: (sent) => writeJsonAtomic(stateFile, { sent }),
    });
  } finally { lockRelease(lock, token); process.off('SIGINT', stop); process.off('SIGTERM', stop); }
  return { code: 0, out: '', err: '' };
}

/** stats [--since X] [--json]: read-only. Exit 0 counted, 2 usage, 3 not checked (no log, or no word in the window). */
async function statsRun(args, env) {
  const nowMs = seam(env, 'SEAT_QUEUE_NOW') ? ms(env.SEAT_QUEUE_NOW) : Date.now();
  let sinceText = '24h';
  let json = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--since' && i + 1 < args.length) sinceText = args[++i];
    else return { code: 2, out: '', err: `unexpected argument "${String(args[i]).slice(0, 20)}"\n${USAGE}` };
  }
  const sinceMs = sinceOf(sinceText, nowMs);
  if (sinceMs === null) return { code: 2, out: '', err: `bad --since "${sinceText.slice(0, 20)}": use 90m, 6h, 2d or an ISO time with an offset\n${USAGE}` };
  const log = await gateLogOf(env);
  if (!log.ok) return { code: 3, out: `not checked: GATE log ${log.gatePath} is missing or unreadable`, err: '' };
  const tz = seam(env, 'SEAT_QUEUE_TZ_OFFSET_MIN');
  const s = statsOf({ lines: log.lines, nowMs, sinceMs, tzOffsetMin: tz === '' ? null : Number(tz), gatePath: log.gatePath });
  if (s.read.inWindow === 0) return { code: 3, out: `not checked: no GATE line in the window since ${new Date(sinceMs).toISOString()} (${log.lines.length} line(s) read from ${log.gatePath})`, err: '' };
  return { code: 0, out: json ? JSON.stringify({ ...s, bad: log.bad }) : renderStats(s, log.bad), err: '' };
}

/** run(argv, env) -> { code, out, err }. */
export async function run(argv, env = process.env, emit = null) {
  const args = [...argv];
  let cmd = 'screen';
  let json = false;
  let name = null;
  let watch = false;
  let intervalS = null;
  let maxTicks = null;
  if (args[0] && !args[0].startsWith('--')) cmd = args.shift();
  if (!['screen', 'resume', 'ack', 'stats', 'ask-check'].includes(cmd)) return { code: 2, out: '', err: `unknown command "${cmd.slice(0, 20)}"\n${USAGE}` };
  if (cmd === 'stats') return statsRun(args, env);
  if (cmd === 'ask-check') return askCheckRun(args, env);
  if (cmd === 'screen') {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--watch') { watch = true; args.splice(i--, 1); } else if (args[i] === '--interval' && i + 1 < args.length) { intervalS = Number(args[i + 1]); args.splice(i--, 2); } else if (args[i] === '--max-ticks' && i + 1 < args.length) { maxTicks = Number(args[i + 1]); args.splice(i--, 2); }
    }
    if ((intervalS !== null || maxTicks !== null) && !watch) return { code: 2, out: '', err: `--interval and --max-ticks need --watch\n${USAGE}` };
    if (watch && args.length) return { code: 2, out: '', err: `--watch takes only --interval and --max-ticks\n${USAGE}` };
    if (watch) {
      const minS = seamsOn(env) ? 0.01 : 5;
      if (intervalS === null) intervalS = 60;
      if (!Number.isFinite(intervalS) || intervalS < minS) return { code: 2, out: '', err: `bad --interval: seconds, at least ${minS}\n${USAGE}` };
      if (maxTicks !== null && (!Number.isInteger(maxTicks) || maxTicks < 1)) return { code: 2, out: '', err: `bad --max-ticks: a whole number from 1\n${USAGE}` };
      return watchRun(env, { intervalS, maxTicks }, emit ?? ((l) => process.stdout.write(`${l}\n`)));
    }
  }
  for (const a of args) {
    if (a === '--json' && cmd === 'screen') json = true;
    else if (cmd === 'ack' && !a.startsWith('--') && name === null) name = a;
    else return { code: 2, out: '', err: `unexpected argument "${a.slice(0, 20)}"\n${USAGE}` };
  }
  if (cmd === 'ack' && name === null) return { code: 2, out: '', err: `ack needs a row name\n${USAGE}` };
  let input;
  try { input = await loadInput(env); } catch (e) { return { code: 2, out: '', err: `seat-exceptions: ${String(e.message).split('\n')[0]}` }; }
  const dir = stateDir(env);
  if (cmd === 'ack') {
    if (!input.rows.some((r) => r.name === name)) return { code: 2, out: '', err: `no fact row named "${name.slice(0, 80)}" in the store` };
    try { ackName(dir, name, Number(seam(env, 'SEAT_QUEUE_ACK_WAIT_MS')) || ACK_LOCK_WAIT_MS); } catch (e) { return { code: 2, out: '', err: `seat-exceptions: ${String(e.message).split('\n')[0]}` }; }
    return { code: 0, out: `acked ${name}`, err: '' };
  }
  if (cmd === 'resume') return { code: 0, out: resumeText(input), err: '' };
  const res = exceptionsOf(input);
  writeJsonAtomic(path.join(dir, 'ready-seen.json'), res.readySeen);
  if (json) {
    const doc = { ...snapshotOf(input), exceptions: res.exceptions, notChecked: res.notChecked, checked: res.checked };
    writeJsonAtomic(path.join(dir, 'snapshot.json'), doc);
    return { code: res.exceptions.length ? 1 : 0, out: JSON.stringify(doc), err: '' };
  }
  return { code: res.exceptions.length ? 1 : 0, out: renderText(res), err: '' };
}

const isMain = process.argv[1] && (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain || (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)) {
  const r = await run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exit(r.code);
}

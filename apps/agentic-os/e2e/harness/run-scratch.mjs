#!/usr/bin/env node
/**
 * run-scratch.mjs -- the ONE way to run the database-backed e2e specs of apps/agentic-os (card agentic-os-redesign, phase A;
 * seat ruling 2026-11-28 08:49). `npm run e2e` runs this file.
 *
 *   node e2e/harness/run-scratch.mjs [--log <file>] [--timeout-ms <n>] [-- <playwright args>]
 *
 * Moved into the repo from .claudedocs/e2e-agentic-os-readers/harness/run-scratch.mjs (itself a slim copy of
 * .claudedocs/e2e-prflow-pr-row/harness/run-scratch.mjs). Kept:
 *   1. refuses to start when port 3011 is busy (it never stops a process it did not start);
 *   2. makes a scratch database with scripts/coordination/scratch-db.mjs `create` (child process, stdout piped, never inherited);
 *   3. asserts the url with assertScratchUrl AND assertLocalHost BEFORE any write, then seeds with plain parameterized INSERTs;
 *   4. runs the app's Playwright (its own config, port 3011) as a child with the scratch url in that child's explicit env;
 *   5. drops the scratch database in a finally block.
 * Changed: every path comes from this file's own location (no worktree name), the scripts are imported from the same checkout,
 * the artifacts go to .claude/cache/e2e/agentic-os (gitignored; AGENTIC_OS_E2E_OUT overrides), and while the run lasts it polls
 * pg_stat_activity and prints the peak count of OTHER connections to the scratch database, by database NAME only: the proof that
 * the server under test used the scratch database. It never prints a url, never reads a .env file and never runs a lane.mjs verb.
 *
 * Only the seeds of e2e/readers-db.spec.ts and e2e/seat-compacts-db.spec.ts live here. A spec that needs another seed waits for its
 * own card: with no seed the scratch database holds the schema and nothing else. The default specs are those two.
 * The two boards of e2e/board-readonly.spec.ts are seeded only when the command names that spec, or with AGENTIC_OS_BOARD_FIXTURE=1.
 * Run it with run_in_background: a foreground call dies at 10 minutes and would skip the finally block.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { COMMENT, DM_TEXT, KEY, PR, SHA } from '../../../../scripts/coordination/fixtures/leak-corpus.mjs';
import { createCancellation } from './cancel.mjs';
import { seedKeel } from './keel-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
const ROOT = join(APP, '..', '..');
const SCRATCH_DB = join(ROOT, 'scripts', 'coordination', 'scratch-db.mjs');
const OUT = process.env.AGENTIC_OS_E2E_OUT || join(ROOT, '.claude', 'cache', 'e2e', 'agentic-os');
const PORT = 3011;

const argv = process.argv.slice(2);
const dash = argv.indexOf('--');
const own = dash < 0 ? argv : argv.slice(0, dash);
const passthrough = dash < 0 || dash === argv.length - 1 ? ['e2e/readers-db.spec.ts', 'e2e/seat-compacts-db.spec.ts', 'e2e/seat-page.spec.ts', 'e2e/work-page.spec.ts', 'e2e/tracker-page-layout.spec.ts', 'e2e/home-waiting.spec.ts', 'e2e/home-day-readers.spec.ts', 'e2e/waiting-collector.spec.ts'] : argv.slice(dash + 1);
const opt = (name, fallback) => { const i = own.indexOf(name); return i >= 0 ? own[i + 1] : fallback; };
mkdirSync(OUT, { recursive: true });
const LOG = opt('--log', join(OUT, 'last-run.txt'));
const TIMEOUT_MS = Number(opt('--timeout-ms', '1800000'));

let secrets = [];
const mask = (text) => secrets.reduce((t, s) => t.split(s).join('***'), String(text));
// The saved log opens only after the refusal checks pass: a run that refuses at once must not replace the evidence of an earlier
// run (CodeRabbit CLI run 3, finding at run-scratch.mjs:51). Until then `out` writes to the console only.
let logStream = null;
const openLog = () => { logStream = createWriteStream(LOG, { flags: 'w' }); };
function out(text) {
  const line = mask(text);
  logStream?.write(line.endsWith('\n') ? line : `${line}\n`);
  process.stdout.write(line.endsWith('\n') ? line : `${line}\n`);
}
function registerSecrets(url) {
  const u = new URL(url);
  secrets = [url, u.password, decodeURIComponent(u.password), u.username && u.password ? `${u.username}:${u.password}` : ''].filter((s) => s && s.length >= 4);
}
const portBusy = (port) => new Promise((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
});
function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    options.onChild?.(child);
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; options.onStdout?.(String(d)); });
    child.stderr.on('data', (d) => options.onStderr?.(String(d)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout }));
  });
}

// Match explicit spec paths only. Fleet regression runs may opt into the same live roster.
const keel = process.env.AGENTIC_OS_KEEL_FIXTURE === '1' ||
  passthrough.some(arg => /(?:^|[\\/])keel(?:-recovery)?\.spec\.ts(?::\d+){0,2}$/.test(arg));
// The same rule for the two boards of the /board page: several home reads count the lanes of every board, so no other run sees these rows.
const boardPage = process.env.AGENTIC_OS_BOARD_FIXTURE === '1' ||
  passthrough.some(arg => /(?:^|[\\/])board-readonly\.spec\.ts(?::\d+){0,2}$/.test(arg));

// --- the seed of e2e/readers-db.spec.ts: ids are fixed names, so the spec env can name them -------------------------
const OWNER_SID = randomUUID(); // the full owner id: the spec asserts it never reaches the snapshot
const NOTE_CANARY = 'RD_NOTE_CANARY_7f3a';
const RULES_PROJECT_NAME = 'Harness lanes';
const PLAIN_TEXT = 'Shows the harness lane in plain words.';
const LANE = {
  lease: 'rd-lease-lane', waits: 'rd-waits-lane', start: 'rd-start-lane', parked: 'rd-parked-note-lane', reprogram: 're-program',
  reviewWaits: 'rd-review-waits-lane', doneLease: 'rd-done-lease-lane', park: 'rd-park-lane', leaseEnd: 'rd-leaseend-lane',
  unowned: 'rd-unowned-lane', remindFuture: 'rd-remind-future', remindAcked: 'rd-remind-acked', remindPast: 'rd-remind-past',
  // A lane id of 64 characters, the longest the card detail accepts (work-card.ts LANE_ID): the Work tab must open its card (PR 803 minor).
  longId: `rd-long-id-${'x'.repeat(53)}`,
};
/** Eleven more done lanes: with rd-done-lease-lane that is twelve, and the Board read shows the newest ten (DONE_SHOWN). */
const DONE_EXTRA = 11;
const DONE_TOTAL = DONE_EXTRA + 1;
/** [id, state, owner?, leaseMinutesFromNow, noteText, updatedMinutesAgo, dueMinutesFromNow, remindState] */
const ROWS = [
  [LANE.lease, 'active', true, -20, `GOAL: x ${NOTE_CANARY}`, 30, null, null],
  [LANE.waits, 'active', true, 60, `WAITS ON: seat GO ${NOTE_CANARY}`, 30, null, null],
  [LANE.start, 'active', true, 60, `PRE-PR START 06:47 ${NOTE_CANARY}`, 40, null, null],
  [LANE.parked, 'active', true, 60, `PARKED until 18:00 -- WAITS ON: seat GO ${NOTE_CANARY}`, 40, null, null],
  [LANE.reprogram, 'active', true, 60, `WAITS ON: seat GO ${NOTE_CANARY}`, 40, null, null],
  [LANE.reviewWaits, 'review', true, 60, `WAITS ON: seat GO ${NOTE_CANARY}`, 40, null, null],
  [LANE.doneLease, 'done', true, -20, `GOAL: x ${NOTE_CANARY}`, 40, null, null],
  [LANE.park, 'active', true, 360, 'GOAL: x', 1, null, null],
  [LANE.leaseEnd, 'active', true, 40, 'GOAL: x', 1, null, null],
  [LANE.unowned, 'ready', false, 40, 'GOAL: x', 1, null, null],
  [LANE.remindFuture, 'ready', false, null, 'GOAL: x', 1, 24 * 60, 'scheduled'],
  [LANE.remindAcked, 'ready', false, null, 'GOAL: x', 1, 24 * 60, 'acked'],
  [LANE.remindPast, 'ready', false, null, 'GOAL: x', 1, -60, 'scheduled'],
  [LANE.longId, 'ready', false, null, 'GOAL: x', 1, null, null],
  ...Array.from({ length: DONE_EXTRA }, (_, i) => [`rd-done-${String(i).padStart(2, '0')}`, 'done', false, null, 'GOAL: x', 60 + i, null, null]),
  ...Array.from({ length: 22 }, (_, i) => [`rd-rem-${String(i).padStart(2, '0')}`, 'ready', false, null, 'GOAL: x', 1, 26 * 60 + i, 'scheduled']),
];

async function seed(client) {
  await client.query('BEGIN');
  try {
    for (const [id, state, owned, lease, note, updated, due, remind] of ROWS) {
      await client.query(
        `INSERT INTO agentic_os.lane (id, title, track, state, priority, owner_session_id, claimed_at, lease_expires_at, fence, note,
                                      due_at, remind_state, project_key)
         VALUES ($1, $2, 'harness', $3, 50, $4::text, CASE WHEN $4::text IS NULL THEN NULL ELSE now() END,
                 CASE WHEN $5::int IS NULL THEN NULL ELSE now() + ($5::int * interval '1 minute') END,
                 CASE WHEN $4::text IS NULL THEN 0 ELSE 1 END, $6,
                 CASE WHEN $7::int IS NULL THEN NULL ELSE now() + ($7::int * interval '1 minute') END, $8::text, 'continuous-claude')`,
        // The park lane shows in the snapshot with its title (coord.rows): it holds made-up listed ids so the spec can prove the boundary mask.
        [id, id === LANE.park ? `E2E scratch lane ${id} PR 4242 and 9000000123` : `E2E scratch lane ${id}`, state, owned ? OWNER_SID : null, lease, note, due, remind],
      );
      await client.query(`UPDATE agentic_os.lane SET updated_at = now() - ($2::int * interval '1 minute') WHERE id = $1`, [id, updated]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

// --- the seed of e2e/seat-compacts-db.spec.ts (Phase D card 2b): compact events of the seat session, written as the PreCompact hook writes them ---
const COMPACT_CANARY = 'RD_COMPACT_CANARY_91d2';
const HANDOFF_CANARY = 'RD_HANDOFF_CANARY_5c3e';
const MIN_MS = 60_000;
/**
 * The seat is the owner of the re-program lane (seeded above). Its compacts: one compact 20 minutes ago that wrote two lane events
 * 3 seconds apart (the hook writes one event for each lane it holds), one 3 hours ago, one 30 hours ago (outside the 24 hour window),
 * one of ANOTHER session 10 minutes ago and a note of the seat 5 minutes ago (both newer than every seat compact: counted, either would
 * change the count or the last compact). Every body holds
 * a canary: no body may reach the snapshot. Returns the facts the spec expects, as the harness knows them.
 */
async function seedCompacts(client, nowMs) {
  // Minor 3 of PR 795: the newest compact wrote 600 lane events 50 ms apart (the hook writes one for each lane it holds), so a read of the
  // newest 500 events would cut inside it: the older compact would fall out of the count and the compact would start 5 seconds late.
  const burst = Array.from({ length: 600 }, (_, i) => [i % 2 === 0 ? LANE.reprogram : LANE.waits, nowMs - 20 * MIN_MS + i * 50]);
  const seatEvents = [
    ...burst,
    [LANE.reprogram, nowMs - 180 * MIN_MS],
    [LANE.reprogram, nowMs - 30 * 60 * MIN_MS],
  ];
  const otherSid = randomUUID();
  const events = [...seatEvents.map(([lane, at]) => [lane, OWNER_SID, at]), [LANE.reprogram, otherSid, nowMs - 10 * MIN_MS]];
  for (const [lane, sid, at] of events) {
    await client.query(
      `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key, occurred_at)
       VALUES ($1, 'compact', $2::text, $2::text, $3, '{}'::jsonb, 'continuous-claude', to_timestamp($4::double precision / 1000))`,
      [lane, sid, `Compacting (manual) at 12:00 local. ${COMPACT_CANARY}`, at],
    );
  }
  // A lane event of another kind, of the SEAT session, newer than its compacts: a query with no kind filter counts it.
  await client.query(
    `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key, occurred_at)
     VALUES ($1, 'note', $2::text, NULL, $3, '{}'::jsonb, 'continuous-claude', to_timestamp($4::double precision / 1000))`,
    [LANE.reprogram, OWNER_SID, `a note, not a compact. ${COMPACT_CANARY}`, nowMs - 5 * MIN_MS],
  );
  return { count: 2, lastMs: nowMs - 20 * MIN_MS };
}

// --- the seed of the seat inbox rows (Phase D card 4) ---
const INBOX_CANARY = 'RD_INBOX_CANARY_8e41';
/**
 * Three events directed to the seat: from a NAMED sender 30 minutes ago (note), from an unnamed sender 20 minutes ago (handoff), and from the
 * named sender 5 minutes ago (note). The seat has TWO cursor rows (lane-board rule M4.1): the board row (plain uuid) stands at the FIRST event, the DM sentinel
 * row (uuid and an @) at the SECOND. A DM read moves only the sentinel row, so the second event is read and only the third is unread: one unread. Noise that must not show: a note directed to
 * ANOTHER session, a broadcast (no recipient), and the seat's own compacts (addressed to itself, seeded above). Every body and detail holds a canary.
 */
async function seedInbox(client, nowMs) {
  const senderA = randomUUID();
  const senderB = randomUUID();
  const insert = async (kind, sid, to, at) => {
    const { rows } = await client.query(
      `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key, occurred_at)
       VALUES ($1, $2, $3::text, $4::text, $5, $6::jsonb, 'continuous-claude', to_timestamp($7::double precision / 1000)) RETURNING id`,
      [LANE.reprogram, kind, sid, to, `a message body. ${INBOX_CANARY}`, JSON.stringify({ note: INBOX_CANARY }), at],
    );
    return Number(rows[0].id);
  };
  const first = await insert('note', senderA, OWNER_SID, nowMs - 30 * MIN_MS);
  const second = await insert('handoff', senderB, OWNER_SID, nowMs - 20 * MIN_MS);
  await insert('note', senderA, OWNER_SID, nowMs - 5 * MIN_MS);
  await insert('note', senderA, randomUUID(), nowMs - 4 * MIN_MS); // to another session
  await insert('note', senderA, null, nowMs - 3 * MIN_MS); // a broadcast
  await client.query(`INSERT INTO agentic_os.lane_watermark (session_id, last_event_id) VALUES ($1, $2), ($3, $4)`, [OWNER_SID, first, `${OWNER_SID}@`, second]);
  return { count: 3, unread: 1, cursor: first, sentinel: second, senderA, startsWith: `Coord hooks #${senderA.slice(0, 8)} sent the seat a message,` };
}

// --- the seed of e2e/board-readonly.spec.ts (card board-mcp-p2-app-read-only) ---
/**
 * Two boards with keys of their own, so no count of the board continuous-claude changes. No row has remind_state 'scheduled' (the home clock reads
 * those of every board), and no session row is written (the Fleet reads those). A lane id is unique over all boards, so there is no re-program lane
 * here: this board has no seat. lane has a trigger that refuses an UPDATE on another board, so each row is written by one INSERT.
 *
 * Every listed id below is made up (scripts/coordination/fixtures/leak-corpus.mjs) and stands in the fixture list that fixtureFiles writes.
 */
const BR_BOARD = 'br-scratch-board';
const BR_OTHER_BOARD = 'br-other-board';
const BR_OTHER_CANARY = 'BR_OTHER_BOARD_CANARY_4b7d';
const BR_OWNER_SID = randomUUID(); // the full id must never stand in an answer: a session is a label
const BR_MERGED_SHA = 'fedcba98'.repeat(5);
const BR = {
  held: 'br-progress-held', now: 'br-progress-now', orderOne: 'br-order-one', orderTwo: 'br-order-two', plain: 'br-next-plain', leakTitle: 'br-leak-title',
  waitMarker: 'br-wait-marker', waitNeeds: 'br-wait-needs', deps: 'br-with-deps', lapsed: 'br-lapsed', leakReason: 'br-leak-reason',
  depOpen: 'br-dep-open', deferred: 'br-deferred', remindAcked: 'br-remind-acked', remindNeeds: 'br-remind-needs-dave', remindLater: 'br-remind-later',
  depMet: 'br-dep-met', doneOld: 'br-done-old', leakIdOne: `br-leak-${COMMENT}`, leakIdTwo: `br-leak-${SHA.slice(0, 10)}`, other: 'br-other-card',
};
// The column rule cuts a reason at 200 characters. This one has the comment id across that place: a mask after the cut leaves the first seven digits.
const BR_CUT_REASON = `${'reason-'.repeat(28).slice(0, 191)} ${COMMENT} and more words after the cut`;
const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;
/** One row per lane. leaseMin: an owner with a lease of that many minutes. dueMin: minutes from now. ageMin: minutes since updated_at. */
const BR_LANES = [
  // In progress: an active lane with a holder, and a ready lane that the run order names as `now`.
  { id: BR.held, state: 'active', band: 'P1', leaseMin: 80, title: 'Held work in progress', note: 'GOAL: x', scope: 'GOAL: a held lane. OWNS: apps/scratch/one.ts. NEVER: apps/scratch/two.ts' },
  { id: BR.now, state: 'ready', band: 'P2', title: 'Named as now by the run order' },
  // Next: the run order puts a P2 before a P0, and the P0 is active with a holder. A page that sorts by band or by state shows another order.
  { id: BR.orderOne, state: 'ready', band: 'P2', title: 'First in the run order' },
  { id: BR.orderTwo, state: 'active', band: 'P0', leaseMin: 80, title: 'Second in the run order, held by a session' },
  { id: BR.plain, state: 'ready', band: 'P0', title: 'Ready and not in the run order' },
  { id: BR.leakTitle, state: 'review', band: 'P1', title: `Follow PR ${PR} and comment ${COMMENT}`, note: `head ${SHA} pushed, finding ${KEY} open`, scope: `GOAL: read https://github.com/o/r/pull/${PR}/files and #${PR}`, rationale: `after #${PR}`, doneWhen: `the finding ${KEY} is closed` },
  // Waiting on Dave: the two marker words of a note.
  { id: BR.waitMarker, state: 'active', band: 'P1', leaseMin: 80, title: 'Waits on a choice', note: 'WAITS ON: Dave picks the color. NEXT: build it' },
  { id: BR.waitNeeds, state: 'ready', band: null, title: 'Needs a yes', note: 'Needs Dave: a yes for the label' },
  // Blocked: one met and one open dependency, a lapsed lease with no live session (its state is still active), and a long reason with a planted id.
  { id: BR.deps, state: 'blocked', band: 'P1', title: 'Waits on another card' },
  { id: BR.lapsed, state: 'active', band: 'P2', leaseMin: -30, title: 'Active with a lapsed lease' },
  { id: BR.leakReason, state: 'blocked', band: 'P2', title: 'Blocked with a long reason' },
  // Later. The acked reminder is finished, so it is a normal lane. The two planted lane ids give the same text after the mask.
  { id: BR.depOpen, state: 'backlog', band: 'P2', title: 'The open dependency' },
  { id: BR.deferred, state: 'blocked', band: 'P2', title: 'Put aside on purpose', note: 'deferred: after the summer' },
  { id: BR.remindAcked, state: 'backlog', band: null, title: 'A finished reminder', dueMin: -HOUR_MIN, remind: 'acked' },
  { id: BR.leakIdOne, state: 'backlog', band: null, title: 'A planted comment id in the lane id' },
  { id: BR.leakIdTwo, state: 'backlog', band: null, title: 'A planted sha in the lane id' },
  // Scheduled: a reminder that needs Dave, and a card with a future time and no reminder state.
  { id: BR.remindNeeds, state: 'ready', band: 'P1', title: 'Renew the scratch token', dueMin: -30, remind: 'needs_dave' },
  { id: BR.remindLater, state: 'ready', band: 'P2', title: 'Starts tomorrow', dueMin: 26 * HOUR_MIN },
  // Done: one inside the 7 days of the strip, one outside. Both count in the total.
  { id: BR.depMet, state: 'done', band: 'P1', title: 'The met dependency', ageMin: DAY_MIN },
  { id: BR.doneOld, state: 'done', band: 'P2', title: 'Done nine days ago', ageMin: 9 * DAY_MIN },
  { id: BR.other, board: BR_OTHER_BOARD, state: 'ready', band: 'P1', title: `A card of the other board ${BR_OTHER_CANARY}`, note: BR_OTHER_CANARY },
];
/** The events, oldest first: ids go up with time. `to` marks a direct message: neither its text nor its row may reach the page. */
const BR_EVENTS = [
  { lane: BR.doneOld, kind: 'done', ago: 9 * DAY_MIN, body: 'done', detail: { merged: BR_MERGED_SHA } },
  { lane: BR.depMet, kind: 'done', ago: DAY_MIN, body: 'done', detail: { merged: BR_MERGED_SHA } },
  { lane: BR.held, kind: 'claimed', ago: 90, body: null },
  { lane: BR.leakReason, kind: 'state_changed', ago: 85, body: 'blocked', detail: { state: 'blocked', reason: BR_CUT_REASON } },
  { lane: BR.deps, kind: 'state_changed', ago: 84, body: 'blocked', detail: { state: 'blocked', reason: 'waits for another card' } },
  { lane: null, kind: 'order', ago: 60, body: 'run order set', detail: { now: [BR.now], order: [BR.orderOne, BR.orderTwo], reason: 'the short one first' } },
  { lane: BR.leakTitle, kind: 'note', ago: 50, body: `landed in #${PR}, finding ${KEY}, head ${SHA.slice(0, 10)}` },
  { lane: null, kind: 'note', ago: 40, body: 'a message to the whole board' },
  { lane: BR.other, board: BR_OTHER_BOARD, kind: 'note', ago: 20, body: BR_OTHER_CANARY },
  { lane: BR.held, kind: 'note', ago: 10, body: DM_TEXT, to: randomUUID() },
];

async function insertBoardLane(client, l) {
  await client.query(
    `INSERT INTO agentic_os.lane (id, project_key, title, track, state, band, priority, note, scope, rationale, done_when, due_at, remind_state,
                                  owner_session_id, claimed_at, lease_expires_at, fence, updated_at)
     VALUES ($1, $2, $3, 'harness', $4, $5::text, 50, $6::text, $7::text, $8::text, $9::text, now() + ($10::int * interval '1 minute'), $11::text,
             $12::text, CASE WHEN $12::text IS NULL THEN NULL ELSE now() END, now() + ($13::int * interval '1 minute'),
             CASE WHEN $12::text IS NULL THEN 0 ELSE 1 END, now() - ($14::int * interval '1 minute'))`,
    [l.id, l.board ?? BR_BOARD, l.title, l.state, l.band, l.note ?? null, l.scope ?? null, l.rationale ?? null, l.doneWhen ?? null, l.dueMin ?? null,
      l.remind ?? null, l.leaseMin === undefined ? null : BR_OWNER_SID, l.leaseMin ?? null, l.ageMin ?? 5],
  );
}

async function seedBoard(client) {
  await client.query('BEGIN');
  try {
    for (const lane of BR_LANES) await insertBoardLane(client, lane);
    for (const dep of [BR.depMet, BR.depOpen]) {
      await client.query('INSERT INTO agentic_os.lane_dep (lane_id, depends_on, project_key) VALUES ($1, $2, $3)', [BR.deps, dep, BR_BOARD]);
    }
    for (const e of BR_EVENTS) {
      await client.query(
        `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key, occurred_at)
         VALUES ($1::text, $2, $3, $4::text, $5::text, $6::jsonb, $7, now() - ($8::int * interval '1 minute'))`,
        [e.lane, e.kind, BR_OWNER_SID, e.to ?? null, e.body, JSON.stringify(e.detail ?? {}), e.board ?? BR_BOARD, e.ago],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

/** What the spec must know about the seed. The spec takes every expected list from the real board-read.mjs, not from here. */
const boardEnv = () => ({
  E2E_BR_BOARD: BR_BOARD, E2E_BR_OTHER_BOARD: BR_OTHER_BOARD, E2E_BR_OTHER_CARD: BR.other, E2E_BR_OTHER_CANARY: BR_OTHER_CANARY,
  E2E_BR_OWNER_SID: BR_OWNER_SID, E2E_BR_DEPS_CARD: BR.deps, E2E_BR_DEP_MET: BR.depMet, E2E_BR_DEP_OPEN: BR.depOpen, E2E_BR_PLAIN_CARD: BR.plain,
  E2E_BR_LEAK_TITLE_CARD: BR.leakTitle, E2E_BR_LEAK_ID_CARD: BR.leakIdOne, E2E_BR_REMIND_NEEDS: BR.remindNeeds, E2E_BR_REMIND_ACKED: BR.remindAcked,
});

function fixtureFiles(nowMs, inbox, dir = join(tmpdir(), `agentic-os-rd-${randomUUID().slice(0, 8)}`)) {
  mkdirSync(dir, { recursive: true });
  const tasksFile = join(dir, 'tasks.json');
  const real = JSON.parse(readFileSync(join(ROOT, 'scripts', 'scheduled', 'tasks.json'), 'utf8'));
  real.tasks.push({ name: 'CCv3-State-Backup', script: 'x', trigger: 'daily 03:10', catchUp: 'daily 07:40', maxAgeHours: 30 });
  writeFileSync(tasksFile, JSON.stringify(real));
  // A fixture ROOT for the listed-id list (card agentic-os-listed-id-mask): made-up files in the shape of the real ones. The app reads
  // AGENTIC_OS_LISTED_ID_ROOT, never the real answer-key files, in this run. No real listed id is typed here.
  const listRoot = join(dir, 'listed-root');
  for (const rel of ['.claudedocs', 'scripts/eval/review-eval/gold']) mkdirSync(join(listRoot, rel), { recursive: true });
  writeFileSync(join(listRoot, '.claudedocs/2026-11-01-pr-review-dataset.json'), JSON.stringify({ prs: [{ pr: 4242 }], findings: [{ pr: 4242, comment_id: 9000000123, round: 'abcdef1234567890abcdef1234567890abcdef12' }] }));
  writeFileSync(join(listRoot, 'scripts/eval/review-eval/config.json'), '{}');
  writeFileSync(join(listRoot, 'scripts/eval/review-eval/gold/rows.json'), JSON.stringify([{ target: { pr: 6161 }, head: '1234abcd5678ef901234abcd5678ef90' }]));
  // The breakpoint folder of card 2b (the app reads AGENTIC_OS_BREAKPOINT_DIR, never ~/.claude): the seat's file, written at a whole minute as the
  // plugin writes it, and the file of another session at a different time. The seat session line has the shape of the real file.
  const breakpointDir = join(dir, 'breakpoint');
  mkdirSync(breakpointDir, { recursive: true });
  const minuteIso = (ms) => `${new Date(Math.floor(ms / MIN_MS) * MIN_MS).toISOString().slice(0, 16)}Z`;
  const seatAtMs = Math.floor((nowMs - 25 * MIN_MS) / MIN_MS) * MIN_MS;
  writeFileSync(join(breakpointDir, `${OWNER_SID}.md`), `# Session breakpoint\nsession: ${OWNER_SID} | trigger: manual | at: ${minuteIso(seatAtMs)}\nbranch: x\n`);
  writeFileSync(join(breakpointDir, `${randomUUID()}.md`), `# Session breakpoint\nsession: other | trigger: auto | at: ${minuteIso(nowMs - 5 * MIN_MS)}\n`);
  // The handoff folder of card 3 (the app reads AGENTIC_OS_HANDOFFS_DIR, never the real thoughts/ folder): one sub folder with four files.
  // The seat's old file (FAILED), the seat's newest file (PARTIAL_PLUS, with a body canary), the file of another session (newer, SUCCEEDED),
  // and a file whose NAME holds the seat sid8 but whose session_id is another id (newest, SUCCEEDED): only the second is the answer.
  const handoffsDir = join(dir, 'handoffs');
  const handoffSub = join(handoffsDir, 'agentic-os-builder');
  mkdirSync(handoffSub, { recursive: true });
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(Math.floor(ms / MIN_MS) * MIN_MS); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}`; };
  const handoff = (sid, outcome, body) => `---\nsession: agentic-os-builder\nsession_id: ${sid}\ndate: 2026-11-28\nstatus: partial\noutcome: ${outcome}\n---\n\ngoal: ${body}\n`;
  const seatSid8 = OWNER_SID.slice(0, 8);
  const handoffAtMs = Math.floor((nowMs - 40 * MIN_MS) / MIN_MS) * MIN_MS;
  writeFileSync(join(handoffSub, `${stamp(nowMs - 3 * 60 * MIN_MS)}_${seatSid8}_old.yaml`), handoff(OWNER_SID, 'FAILED', 'old'));
  writeFileSync(join(handoffSub, `${stamp(handoffAtMs)}_${seatSid8}_seat-newest.yaml`), handoff(OWNER_SID, 'PARTIAL_PLUS', `the seat body ${HANDOFF_CANARY}`));
  const otherSid = randomUUID();
  writeFileSync(join(handoffSub, `${stamp(nowMs - 10 * MIN_MS)}_${otherSid.slice(0, 8)}_other.yaml`), handoff(otherSid, 'SUCCEEDED', 'other'));
  writeFileSync(join(handoffSub, `${stamp(nowMs - 5 * MIN_MS)}_${seatSid8}_same-sid8.yaml`), handoff(`${seatSid8}-0000-4000-8000-000000000000`, 'SUCCEEDED', 'same sid8, other id'));
  // The project rules file of the Work tab (card aos-tracker; the app reads AGENTIC_OS_PROJECT_RULES_FILE, never the real lane-projects.json in this
  // run): one project for every lane id that starts with rd-. The lane re-program matches no rule and reads "No project".
  const rulesFile = join(dir, 'lane-projects.json');
  writeFileSync(rulesFile, JSON.stringify({ version: 1, projects: [{ key: 'harness-lanes', name: RULES_PROJECT_NAME, idRe: '^rd-' }] }));
  // The plain lines file of the Work tab (card aos-plain-lines; the app reads AGENTIC_OS_PLAIN_LINES_FILE, never ~/.claude/state): one stored line for
  // the lease lane, one keep-the-title record for the waits lane. The unowned lane has none and reads "No plain line yet".
  const plainFile = join(dir, 'plain-lines.json');
  const rec = (line, extra = {}) => ({ hash: 'h', line, at: new Date(nowMs).toISOString(), by: 'batch', ...extra });
  writeFileSync(plainFile, JSON.stringify({ version: 1, lines: { [LANE.lease]: rec(PLAIN_TEXT), [LANE.waits]: rec(null, { keep: true }) } }));
  return { decisionsFile: join(dir, 'decisions.json'), tasksFile, listRoot, breakpointDir, breakpointAtMs: seatAtMs, handoffsDir, handoffAtMs, rulesFile, plainFile };
}

/** Polls pg_stat_activity while the run lasts. The peak count of OTHER connections to the scratch database is the proof of which database the server used. */
function watchConnections(client, name) {
  const proof = { peak: 0, polls: 0 };
  const poll = async () => {
    try {
      const r = await client.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [name]);
      proof.polls += 1;
      proof.peak = Math.max(proof.peak, r.rows[0].n);
    } catch { /* a poll that fails counts as no poll */ }
  };
  const timer = setInterval(poll, 2000);
  return { proof, stop: () => clearInterval(timer) };
}

async function main() {
  const scratch = await import(pathToFileURL(SCRATCH_DB).href);
  // The server that `create` will use is the first of CONTINUOUS_CLAUDE_DB_URL, DATABASE_URL, OPC_POSTGRES_URL, else the local default.
  // `create` itself does not test its host, so test it here, before anything is created (CLI run 1, finding 3).
  try {
    scratch.assertLocalHost(scratch.scratchUrlFor('postgres'));
  } catch (error) {
    out(`refusing to create a scratch database: the server named by CONTINUOUS_CLAUDE_DB_URL, DATABASE_URL or OPC_POSTGRES_URL is not local (${error.message})`);
    return 2;
  }
  if (await portBusy(PORT)) { out(`port ${PORT} is busy: stop. This script never stops a process it did not start.`); return 2; }
  const playwrightCli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  let created = null;
  let keelDir;
  let client = null;
  let child = null;
  let code = 1;
  // Both ways out share one drop: the finally block below, and a cancellation by Ctrl+C or SIGTERM (carried CLI findings, :207 and :227).
  // The drop runs once. A second call gets the same answer.
  let dropped = null;
  const dropScratch = () => (dropped ??= (async () => {
    if (client) await client.end().catch(() => {});
    if (!created) return true;
    try {
      const u = new URL(created.url);
      u.pathname = '/postgres';
      await scratch.dropDatabase(u.toString(), created.name);
      out(`dropped: ${created.name}`);
      if (keelDir && dirname(keelDir) === resolve(tmpdir()) && /^agentic-os-keel-[\w-]{6}$/.test(basename(keelDir))) {
        rmSync(keelDir, { recursive: true, force: true });
        out('KEEL temporary files removed');
      }
      return true;
    } catch (error) {
      out(`DROP FAILED for ${created.name}: ${error.message}`);
      return false;
    }
  })());
  openLog(); // the refusal checks are over: from here the saved log is this run's
  cancel = createCancellation();
  cancel.add(closeLog); // runs last
  cancel.add(dropScratch);
  cancel.add(() => { child?.kill(); }); // runs first
  try {
    const made = await run(process.execPath, [SCRATCH_DB, 'create', '--through', '6'], { cwd: ROOT, env: process.env, onStderr: (t) => out(t) });
    if (made.code !== 0) throw new Error(`scratch create failed (exit ${made.code})`);
    const { url, name } = JSON.parse(made.stdout.trim().split('\n').pop());
    registerSecrets(url);
    created = { url, name };
    out(`scratch database: ${scratch.assertScratchUrl(url)} on ${scratch.assertLocalHost(url)}`);
    const { Client } = scratch.loadPg();
    client = new Client({ connectionString: url });
    await client.connect();
    await seed(client);
    const nowMs = Date.now();
    const compacts = await seedCompacts(client, nowMs);
    out('seeded');
    const inbox = await seedInbox(client, nowMs);
    if (keel) keelDir = mkdtempSync(join(resolve(tmpdir()), 'agentic-os-keel-'));
    const files = fixtureFiles(nowMs, inbox, keelDir);
    const keelEnv = keel ? await seedKeel(client, scratch.assertScratchUrl(url), OWNER_SID, keelDir, nowMs) : {};
    if (keel) out('KEEL scratch schema checked. Seeded six active builders, Seat, quiet and ended controls.');
    if (boardPage) {
      await seedBoard(client);
      out(`board page: seeded ${BR_BOARD} and ${BR_OTHER_BOARD}`);
    }
    const env = {
      ...process.env,
      ...keelEnv,
      ...(boardPage ? boardEnv() : {}),
      AGENTIC_OS_DATABASE_URL: url, AGENTIC_OS_INDEXER_DATABASE_URL: '', NEXT_TELEMETRY_DISABLED: '1',
      AGENTIC_OS_DECISIONS_FILE: files.decisionsFile, E2E_RD_DECISIONS_FILE: files.decisionsFile, AGENTIC_OS_TASKS_FILE: files.tasksFile,
      E2E_RD_OWNER_SID: OWNER_SID, AGENTIC_OS_LISTED_ID_ROOT: files.listRoot,
      E2E_RD_SNAPSHOT_FILE: join(OUT, 'snapshot.json'), E2E_RD_CORRUPT_FILE: join(OUT, 'corrupt-decisions.json'),
      E2E_RD_LEASE_LANE: LANE.lease, E2E_RD_WAITS_LANE: LANE.waits, E2E_RD_START_LANE: LANE.start,
      E2E_RD_PARK_LANE: LANE.park, E2E_RD_LEASEEND_LANE: LANE.leaseEnd, E2E_RD_UNOWNED_LANE: LANE.unowned,
      E2E_RD_REMIND_FUTURE: LANE.remindFuture, E2E_RD_REMIND_ACKED: LANE.remindAcked, E2E_RD_REMIND_PAST: LANE.remindPast,
      E2E_RD_LONG_ID_LANE: LANE.longId, E2E_RD_DONE_TOTAL: String(DONE_TOTAL), E2E_RD_DONE_SHOWN: '10',
      // card 2b: the folder the app reads the breakpoint file from, and the facts the seat-compacts spec expects
      AGENTIC_OS_BREAKPOINT_DIR: files.breakpointDir, E2E_RD_COMPACT_COUNT: String(compacts.count), E2E_RD_COMPACT_LAST_MS: String(compacts.lastMs),
      E2E_RD_BREAKPOINT_AT_MS: String(files.breakpointAtMs),
      // card 3: the folder the app reads handoffs from, and the facts the handoff rows expect
      AGENTIC_OS_HANDOFFS_DIR: files.handoffsDir, E2E_RD_HANDOFF_AT_MS: String(files.handoffAtMs), E2E_RD_HANDOFF_OUTCOME: 'PARTIAL_PLUS',
      E2E_RD_HANDOFF_CANARY: HANDOFF_CANARY,
      // the Work tab: the rules file the app reads, the project name in it and the note canary the front must never show
      AGENTIC_OS_PROJECT_RULES_FILE: files.rulesFile, E2E_RD_RULES_PROJECT_NAME: RULES_PROJECT_NAME, E2E_RD_NOTE_CANARY: NOTE_CANARY,
      AGENTIC_OS_PLAIN_LINES_FILE: files.plainFile, E2E_RD_PLAIN_TEXT: PLAIN_TEXT,
      // card 4: the facts the inbox rows expect. The server's identity folder is set by playwright.config.ts (a temp folder); the spec writes
      // the name file of the named sender there itself.
      E2E_RD_INBOX_COUNT: String(inbox.count), E2E_RD_INBOX_UNREAD: String(inbox.unread),
      E2E_RD_INBOX_STARTS_WITH: inbox.startsWith, E2E_RD_INBOX_SENDER_SID: inbox.senderA, E2E_RD_INBOX_CANARY: INBOX_CANARY,
    };
    for (const key of ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL']) delete env[key];
    const args = [playwrightCli, 'test', `--global-timeout=${TIMEOUT_MS}`, ...passthrough];
    out(`playwright: ${args.slice(1).join(' ')}`);
    const watch = watchConnections(client, name);
    const result = await run(process.execPath, args, { cwd: APP, env, onStdout: out, onStderr: out, onChild: (c) => { child = c; } });
    watch.stop();
    out(`playwright exit code: ${result.code}`);
    out(`database used by the server under test: ${name} (peak ${watch.proof.peak} other connections in ${watch.proof.polls} polls; a peak of 0 means the proof failed)`);
    code = result.code ?? 1;
    // The feed only reads: both cursor rows of the seat must stand where the seed put them (card 4: no cursor write).
    const after = await client.query(`SELECT session_id, last_event_id FROM agentic_os.lane_watermark WHERE session_id = $1 OR session_id = $2`, [OWNER_SID, `${OWNER_SID}@`]);
    const at = (sid) => after.rows.filter((r) => r.session_id === sid).map((r) => Number(r.last_event_id));
    const unchanged = after.rows.length === 2 && at(OWNER_SID)[0] === inbox.cursor && at(`${OWNER_SID}@`)[0] === inbox.sentinel;
    out(`seat cursor unchanged after the run: ${unchanged}`);
    if (!unchanged) code = code || 1;
  } catch (error) {
    out(`FAILED: ${error.message}`);
    code = 1;
  } finally {
    if (!(await dropScratch())) code = code || 1;
  }
  return code;
}

// process.exit can cut a write that is still queued, so end the log stream and wait for it on every way out (CLI run 1, finding 2).
const closeLog = () => new Promise((resolve) => (logStream ? logStream.end(resolve) : resolve()));
let cancel = null; // set by main once the refusal checks pass
process.stdout.on('error', () => {}); // a closed pipe must not skip the finally block (drop)
main().then(
  async (c) => { if (cancel?.cancelled) return; cancel?.dispose(); await closeLog(); process.exit(c); },
  async (error) => { if (cancel?.cancelled) return; console.error(mask(error.message)); cancel?.dispose(); await closeLog(); process.exit(1); },
);

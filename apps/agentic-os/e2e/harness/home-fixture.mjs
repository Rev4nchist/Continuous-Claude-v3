/**
 * The seed of e2e/home-lane-asks-db.spec.ts (card app-home-page, test 8): lanes that wait for Dave on two boards, with their note events.
 * Only run-scratch.mjs calls it, and only when that spec is named, so the counts of the other specs do not change. Every name here is made up.
 */
import { randomUUID } from 'node:crypto';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BOARD = 'continuous-claude';
const OTHER_BOARD = 'made-up-board';
/** Stands in each note outside the ask: only the ask may reach the answer. */
const CANARY = 'HOME_NOTE_CANARY_3b7d';
const ASK = 'Dave picks the color of the chart';
/** The contract reads at most 50 note events of a lane. This lane has more, and all of them ask the same. */
const WINDOW = 50;
const LONG_RUN = 60;

const waits = (goal) => `GOAL: ${goal} ${CANARY}. WAITS ON: ${ASK} NEXT: build it`;
const nothing = `GOAL: draw it ${CANARY}. WAITS ON: nothing NEXT: ask for the color`;

/** [lane, board, state, note events as [age in ms, text], newest first, how long ago its reminder was due]. The note of the lane is the newest one. */
const LANES = [
  ['home-old-mark', BOARD, 'active', [[2 * DAY, waits('a new legend')], [5 * DAY, waits('the axis')], [8 * DAY, waits('the chart')], [9 * DAY, nothing], [20 * DAY, waits('the first try')]]],
  ['home-young-mark', BOARD, 'active', [[HOUR, waits('a new legend')], [6 * DAY, waits('the chart')], [9 * DAY, nothing]]],
  ['home-long-run', BOARD, 'ready', Array.from({ length: LONG_RUN }, (_, i) => [(i + 1) * HOUR, waits(`step ${i}`)])],
  ['home-other-board', OTHER_BOARD, 'active', [[3 * HOUR, waits('the chart')]]],
  ['home-done', BOARD, 'done', [[4 * HOUR, waits('the chart')]]],
  // Held, and its note asks nothing: it waits only because of its reminder, since the due time.
  ['home-reminder', BOARD, 'active', [[9 * DAY, nothing]], 2 * HOUR],
];

/** The done lanes that this seed puts on the main board: run-scratch.mjs adds them to the number that the Work page must show. */
export const HOME_DONE = LANES.filter(([, board, state]) => board === BOARD && state === 'done').length;

async function insertEvent(client, { lane, board, sid, to = null, body, atMs }) {
  await client.query(
    `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key, occurred_at)
     VALUES ($1, 'note', $2::text, $3::text, $4, '{}'::jsonb, $5, to_timestamp($6::double precision / 1000))`,
    [lane, sid, to, body, board, atMs],
  );
}

async function insertLane(client, { id, board, state, note, owner, dueMs }) {
  await client.query(
    `INSERT INTO agentic_os.lane (id, title, track, state, priority, owner_session_id, claimed_at, lease_expires_at, fence, note, project_key, due_at, remind_state)
     VALUES ($1, $2, 'harness', $3, 50, $4::text, CASE WHEN $4::text IS NULL THEN NULL ELSE now() END,
             CASE WHEN $4::text IS NULL THEN NULL ELSE now() + interval '1 hour' END, CASE WHEN $4::text IS NULL THEN 0 ELSE 1 END, $5, $6,
             to_timestamp($7::double precision / 1000), CASE WHEN $7::double precision IS NULL THEN NULL ELSE 'needs_dave' END)`,
    [id, `Title of ${id}`, state, owner, note, board, dueMs],
  );
}

/** Seeds the lanes and returns the variables of the spec: the facts as this file knows them, never worked out by the code under test. */
export async function seedHomeLanes(client, name, nowMs) {
  const db = await client.query('SELECT current_database() AS name');
  if (db.rows[0].name !== name) throw new Error('Wrong scratch connection');
  const base = Math.floor(nowMs / 1000) * 1000; // whole seconds: the times come back from the database without rounding
  const owner = randomUUID();
  await client.query('BEGIN');
  try {
    for (const [id, board, state, notes, due = null] of LANES) {
      await insertLane(client, { id, board, state, note: notes[0][1], owner: id === 'home-young-mark' ? owner : null, dueMs: due === null ? null : base - due });
      for (const [age, body] of [...notes].reverse()) await insertEvent(client, { lane: id, board, sid: owner, body, atMs: base - age });
    }
    // A direct message about the lane has the kind note too (an override writes one). It is no note of the lane, so it ends no run.
    await insertEvent(client, { lane: 'home-old-mark', board: BOARD, sid: owner, to: randomUUID(), body: `a direct message ${CANARY}`, atMs: base - 3 * DAY });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
  const since = (age) => new Date(base - age).toISOString();
  return {
    E2E_HOME_FACTS: JSON.stringify({
      ask: ASK, canary: CANARY, owner,
      old: { id: `lane:${BOARD}/home-old-mark`, since: since(8 * DAY) },
      young: { id: `lane:${BOARD}/home-young-mark`, since: since(6 * DAY) },
      longRun: { id: `lane:${BOARD}/home-long-run`, since: since(WINDOW * HOUR) },
      otherBoard: { id: `lane:${OTHER_BOARD}/home-other-board`, since: since(3 * HOUR), project: OTHER_BOARD },
      done: { id: `lane:${BOARD}/home-done` },
      reminder: { id: `lane:${BOARD}/home-reminder`, since: since(2 * HOUR) },
    }),
  };
}

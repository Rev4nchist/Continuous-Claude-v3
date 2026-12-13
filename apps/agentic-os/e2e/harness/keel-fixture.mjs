import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Only the guarded scratch harness calls this. Keep its normal reader fixtures unchanged.
export async function seedKeel(client, name, owner, dir, now) {
  const db = await client.query('SELECT current_database() AS name');
  if (db.rows[0].name !== name) throw new Error('Wrong scratch connection');
  const columns = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='sessions'",
  );
  const available = new Set(columns.rows.map((r) => r.column_name));
  for (const key of ['id', 'project', 'started_at', 'last_heartbeat', 'last_activity_at', 'ended_at', 'end_reason']) {
    if (!available.has(key)) throw new Error('Scratch sessions schema missing ' + key);
  }
  const builders = Array.from({ length: 25 }, () => randomUUID());
  const quiet = randomUUID();
  const ended = randomUUID();
  const expired = randomUUID();
  const all = [owner, ...builders, quiet, ended, expired];
  const lanes = ['trial-rerun', 'factory-rules', 'memory-index', 'run-sampling', 'reporting-totals', 'quote-tests'];
  await client.query('BEGIN');
  try {
    await client.query(`INSERT INTO agentic_os.project (key, display_name, root_path, root_path_norm)
      VALUES ('continuous-claude','CCv3','/scratch/keel','/scratch/keel') ON CONFLICT (key) DO NOTHING`);
    await client.query(`INSERT INTO agentic_os.project_alias (raw,project_key,source)
      VALUES ('keel-scratch','continuous-claude','scratch')`);
    await client.query(
      `WITH t AS (SELECT now() AT TIME ZONE 'UTC' AS stamp)
      INSERT INTO public.sessions (id, project, started_at, last_heartbeat, last_activity_at, ended_at)
      SELECT id, 'keel-scratch', stamp - interval '2 days', stamp - age, stamp - age,
             CASE WHEN id = $2 THEN stamp END
      FROM t, unnest($1::text[]) WITH ORDINALITY AS s(id, n),
        LATERAL (SELECT CASE WHEN n <= 7 OR id = $2 THEN n * interval '5 seconds'
          WHEN id IN ($3, $4) THEN interval '40 minutes' ELSE interval '26 hours' END AS age) a`,
      [all, ended, quiet, expired],
    );
    await client.query(
      `INSERT INTO agentic_os.lane
      (id, title, track, state, priority, owner_session_id, claimed_at, lease_expires_at, fence, project_key)
      SELECT lane, 'Exercise ' || lane, 'harness', 'active', 50, owner, now(), now() + interval '1 hour', 1, 'continuous-claude'
      FROM unnest($1::text[], $2::text[]) AS pairs(lane, owner)`,
      [lanes, builders.slice(0, lanes.length)],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  const rows = join(dir, 'seat-facts');
  const locks = join(dir, 'run-locks');
  mkdirSync(rows);
  mkdirSync(locks);
  writeFileSync(
    join(rows, 'sample.json'),
    JSON.stringify({
      kind: 'land-recheck',
      lane: lanes[1],
      at: new Date(now - 90_000).toISOString(),
      result: 'PASS',
    }),
  );
  writeFileSync(
    join(locks, 'runs.jsonl'),
    JSON.stringify({
      event: 'start',
      ts: now - 360_000,
      pid: 1234,
      kind: 'pre-pr',
      load: 1,
    }) + '\n',
  );
  return {
    SEAT_FACTS_DIR: rows,
    RUN_LOCK_DIR: locks,
    E2E_KEEL_IDS: JSON.stringify({ owner, builders, quiet, ended, expired }),
  };
}

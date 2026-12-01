/**
 * wake-watch-probe -- the live check of wake-watch.mjs and of the banner load at eight builders (card coord-seat-wake-watch).
 *
 * The unit rows in wake-watch.test.mjs fake the lane CLI. This probe runs the REAL lane.mjs and the REAL wake-watch.mjs against a SCRATCH database (O3.9): a builder B
 * starts the watch, the seat says to B. It never touches the live database: a database url from WAKE_WATCH_PROBE_URL must pass assertScratchUrl, and with none the
 * probe makes its own scratch database and drops it.
 *
 *   node scripts/coordination/wake-watch-probe.mjs [--skip-banner]
 *
 * Rows of the card's DONE WHEN (numbers as in the card):
 *   1. WOKE        a `say --to` ends the watch within 20 s and the line holds the event id
 *   2. STAYS UP    a watch started again (it reads its mark and passes --after) stays up for 60 s while that DM is still unread
 *   3. BROADCAST   a `say --lane` broadcast does not end it (a known limit of the wait filter, see lane-inbox-wait.test.mjs)
 *   4. HEARTBEAT   a live heartbeat file while it runs; a killed watcher leaves a file that the send-word reader reads as dead; a watcher that ends removes it
 *   5. BANNER      nine sessions (the seat and eight builders): the real built hook dist/lane-context.mjs is fed SessionStart payloads; a table gives, for each
 *                  session, the CUT lines, the DMs seeded and shown, the "+N more" peers line and the scope bytes it still sees (the minimum is the number
 *                  the card asks for). The probe measures; it changes no budget.
 *   6. SCRATCH     a url that is not a scratch database exits 1 before any work
 * Exit 0 when every row passes, 1 otherwise.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { assertScratchUrl } from './scratch-db.mjs';
import { heartbeatPath, isLive } from './lib/heartbeat.mjs';
import { markPath, readMark } from './wake-watch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const LANE = path.join(HERE, 'lane.mjs');
const WATCH = path.join(HERE, 'wake-watch.mjs');
const SCRATCH = path.join(HERE, 'scratch-db.mjs');
const HOOK = path.join(REPO, '.claude', 'hooks', 'dist', 'lane-context.mjs');
const fwd = (p) => String(p).replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const skipBanner = process.argv.includes('--skip-banner');
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); };

// Row 6 first: a url that is not a scratch database stops the probe before it opens a connection.
let url = process.env.WAKE_WATCH_PROBE_URL ?? '';
let madeScratch = false;
if (url) {
  try { assertScratchUrl(url); } catch (e) { console.error(`wake-watch-probe: ${e.message}`); console.log('FAIL 6 SCRATCH: the url is not a scratch database'); process.exit(1); }
} else {
  const created = spawnSync(process.execPath, [SCRATCH, 'create', '--through', '6'], { encoding: 'utf8' });
  if (created.status !== 0) { console.error(`wake-watch-probe: no scratch database could be made: ${created.stderr}`); process.exit(1); }
  ({ url } = JSON.parse(created.stdout));
  assertScratchUrl(url);
  madeScratch = true;
}
check('6 SCRATCH', true, `database ${new URL(url).pathname.slice(1)}`);

const { Client } = requireDep('pg', { repoRoot: REPO });
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-watch-probe-')));
const repo = path.join(tmp, 'repo');
const hbDir = path.join(tmp, 'wake-watch');
fs.mkdirSync(repo);
fs.mkdirSync(path.join(tmp, 'ids'));
const BOARD = 'ww-probe';
const registry = path.join(tmp, 'registry.json');
fs.writeFileSync(registry, JSON.stringify({ version: '1.0', projects: [{ name: 'probe', key: BOARD, path: fwd(repo), status: 'active' }] }));
const SEAT = randomUUID();
const B = randomUUID();
const B8 = B.slice(0, 8);
const envOf = (sid, extra = {}) => {
  const env = { ...process.env };
  for (const k of ['LANE_PROJECT', 'LANE_ALLOW_AS', 'LANE_WAIT_POLL_MS', 'WAKE_WATCH_ALLOW_ENV']) delete env[k];
  return Object.assign(env, { CONTINUOUS_CLAUDE_DB_URL: url, DATABASE_URL: url, OPC_POSTGRES_URL: url, LANE_REGISTRY_PATH: registry, CCV3_IDENTITY_DIR: path.join(tmp, 'ids'), CLAUDE_CODE_SESSION_ID: sid }, extra);
};
const lane = (sid, args, extra) => spawnSync(process.execPath, [LANE, ...args], { cwd: repo, env: envOf(sid, extra), encoding: 'utf8', windowsHide: true });
const watchEnv = { LANE_ALLOW_AS: '1', LANE_WAIT_POLL_MS: '1000', WAKE_WATCH_ALLOW_ENV: '1', WAKE_WATCH_LANE_CLI: LANE, WAKE_WATCH_DIR: hbDir };
function startWatch(sid, extraArgs = []) {
  const child = spawn(process.execPath, [WATCH, ...extraArgs], { cwd: repo, env: envOf(sid, watchEnv), windowsHide: true });
  const w = { child, out: '', err: '', code: null, closed: null };
  child.stdout.on('data', (d) => { w.out += d; });
  child.stderr.on('data', (d) => { w.err += d; });
  w.closed = new Promise((resolve) => child.on('close', (code) => { w.code = code; resolve(code); }));
  return w;
}
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'timeout')]);

const db = new Client({ connectionString: url });
await db.connect();
try {
  await db.query(`SELECT set_config('lane.client_version','probe',false)`);
  // `say --to` needs the receiver to be a live session (resolveRecipient): one row in `sessions`, as the real hooks write it.
  for (const [id, what] of [[B, 'builder'], [SEAT, 'seat']]) await db.query(`INSERT INTO sessions (id, project, working_on, last_heartbeat, last_activity_at) VALUES ($1, 'probe', $2, now(), now())`, [id, `wake-watch-probe ${what}`]);

  // A lane for the say --lane broadcast of row 3 (the verb refuses an id that is not a lane).
  await db.query(`INSERT INTO agentic_os.lane (id, title, track, scope, state, owner_session_id, project_key, lease_expires_at, updated_at) VALUES ('probe-wake', 'Probe wake lane', 'probe', 'OWNS: nothing. NEVER: anything.', 'active', $1, $2, now() + interval '90 minutes', now())`, [SEAT, BOARD]);

  // ---- rows 1 and 4: the watch ends on a DM, with a heartbeat while it runs
  const t0 = Date.now();
  const w1 = startWatch(B);
  await sleep(2500);
  const liveWhile = isLive(B8, { dir: hbDir });
  check('4a HEARTBEAT LIVE', liveWhile.live === true, `${liveWhile.reason}; file ${fs.existsSync(heartbeatPath(B8, hbDir))}`);
  const said = lane(SEAT, ['say', 'PROBE-WAKE first word', '--to', B8]);
  const code1 = await within(w1.closed, 20000);
  if (code1 === 'timeout') w1.child.kill();
  const m1 = /^inbox wait: event (\d+) from \S.* kind note$/.exec(w1.out.trim());
  check('1 WOKE', said.status === 0 && code1 === 0 && m1 !== null, `say exit ${said.status}, watch exit ${code1}, ${Date.now() - t0} ms, line ${JSON.stringify(w1.out.trim())}`);
  check('1b MARK', m1 !== null && readMark(B8, hbDir) === m1[1], `mark ${readMark(B8, hbDir)} event ${m1?.[1]}`);
  check('4b HEARTBEAT GONE', !fs.existsSync(heartbeatPath(B8, hbDir)) && isLive(B8, { dir: hbDir }).live === false, 'removed when the watch ended');

  // ---- rows 2 and 3: started again, it stays up for 60 s while the DM is unread; a say --lane broadcast does not end it
  const w2 = startWatch(B);
  await sleep(5000);
  const b = lane(SEAT, ['say', 'PROBE-WAKE lane broadcast', '--lane', 'probe-wake']);
  const early = await within(w2.closed, 55000);
  check('2 STAYS UP', early === 'timeout' && w2.code === null, `after 60 s the watch ${early === 'timeout' ? 'still runs' : `exited ${early}: ${JSON.stringify(w2.out.trim())}`}; its mark ${readMark(B8, hbDir)}`);
  check('3 BROADCAST', b.status === 0 && early === 'timeout', `say --lane exit ${b.status}`);
  const liveNow = isLive(B8, { dir: hbDir });
  check('4c HEARTBEAT LIVE AGAIN', liveNow.live === true, liveNow.reason);

  // ---- row 4d: a killed watcher leaves a file that reads as dead
  w2.child.kill('SIGKILL');
  await within(w2.closed, 5000);
  const left = fs.existsSync(heartbeatPath(B8, hbDir));
  const deadNow = isLive(B8, { dir: hbDir });
  check('4d KILLED WATCHER', left && deadNow.live === false, `file left ${left}; reader says ${deadNow.reason}`);

  // ---- row 5: the banner at nine sessions
  if (skipBanner) console.log('SKIP 5 BANNER (--skip-banner)');
  else await bannerRow();
} finally {
  await db.end().catch(() => {});
  if (madeScratch) {
    const d = spawnSync(process.execPath, [SCRATCH, 'drop', url], { encoding: 'utf8' });
    console.log(`scratch database dropped (status ${d.status})`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
const failed = results.filter((x) => !x).length;
console.log(`wake-watch-probe: ${results.length - failed} of ${results.length} passed`);
process.exit(failed ? 1 : 0);

/** Row 5. Filled in by the banner section below. */
async function bannerRow() {
  const { measureBanner } = await import('./wake-watch-banner.mjs');
  const r = await measureBanner({ db, url, repo, registry, tmp, board: BOARD, seat: SEAT, hook: HOOK });
  console.log(r.table);
  check('5 BANNER', r.ok, r.detail);
}

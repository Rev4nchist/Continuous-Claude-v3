#!/usr/bin/env node
// Card si-project-map, E2E: the real lane.mjs claims a lane on a SCRATCH database. It proves the work_project stamp
// in the claim event, and that the claim text, --json keys and exit code equal those of a lane.mjs without the card.
// Part 2 (counsel E4, plan item 3) runs the real mirror path: LANE_REGISTRY_PATH unset, a temp home folder holds the mirror,
// LANE_REGISTRY_REPO names the repo copy. A mirror that lags the repo gives a warned "unassigned"; after the sync, the program key.
//   CWP_BASE_LANE=<path of the old lane.mjs> node scripts/coordination/work-project-claim-probe.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { assertScratchUrl, maskUrl } from './scratch-db.mjs';
import { laneEnv, makeBoards } from './probe-boards.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NEW_LANE = join(HERE, 'lane.mjs');
const WORK_PROJECT = join(HERE, 'work-project.mjs');
const BASE_LANE = process.env.CWP_BASE_LANE;
const SCRATCH = join(HERE, 'scratch-db.mjs');
if (!BASE_LANE) { console.error('work-project-claim-probe: set CWP_BASE_LANE to the old lane.mjs'); process.exit(2); }

const { Client } = requireDep('pg', { from: import.meta.url });
const scratch = (...args) => spawnSync(process.execPath, [SCRATCH, ...args], { encoding: 'utf8' });
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  -- ${detail}` : ''}`); };
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

const created = scratch('create', '--through', '6');
if (created.status !== 0) { console.error(`scratch create failed: ${created.stderr}`); process.exit(1); }
const { url } = JSON.parse(created.stdout);
assertScratchUrl(url);
console.log(`scratch database: ${maskUrl(url)}`);
const db = new Client({ connectionString: url });
try {
  await db.connect();
  const boards = makeBoards('zz-wp', ['a']);
  const A = boards.boards.a;
  const run = (lane, session, args, envOverride) => {
    const env = envOverride ? envOverride(laneEnv(url, boards, { CLAUDE_CODE_SESSION_ID: session })) : laneEnv(url, boards, { CLAUDE_CODE_SESSION_ID: session });
    const r = spawnSync(process.execPath, [lane, ...args], { cwd: A.dir, encoding: 'utf8', env });
    return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
  };
  const stamp = async (id) => (await db.query(`SELECT detail FROM agentic_os.lane_event WHERE lane_id=$1 AND kind='claimed' ORDER BY id DESC LIMIT 1`, [id])).rows[0]?.detail;
  const ids = ['zz-wp-old1', 'zz-wp-new1', 'zz-wp-old2', 'zz-wp-new2', 'zz-wp-rule', 'zz-wp-broken', 'zz-wp-real1', 'zz-wp-real2', 'zz-wp-real3'];
  for (const id of ids) run(NEW_LANE, 'zz-wp-seed', ['add', id, '--title', 'same title', '--scope', 'same scope']);
  const same = (s, id) => s.split(id).join('<id>');

  // Part 1: the claim path with the test registry (LANE_REGISTRY_PATH).
  const oldText = run(BASE_LANE, 'zz-wp-s1', ['claim', 'zz-wp-old1']);
  const newText = run(NEW_LANE, 'zz-wp-s1', ['claim', 'zz-wp-new1']);
  check('claim text and exit code are unchanged', oldText.code === 0 && newText.code === 0 && /^CLAIMED zz-wp-new1/.test(newText.out) && same(oldText.out, 'zz-wp-old1') === same(newText.out, 'zz-wp-new1'), `${oldText.out} | ${newText.out} ${newText.err}`);
  check('claim prints nothing new on stderr', oldText.err === newText.err, newText.err);
  const oldJson = run(BASE_LANE, 'zz-wp-s2', ['claim', 'zz-wp-old2', '--json']);
  const newJson = run(NEW_LANE, 'zz-wp-s2', ['claim', 'zz-wp-new2', '--json']);
  const oldObj = parse(oldJson.out);
  const newObj = parse(newJson.out);
  const keys = (o) => (o ? Object.keys(o).sort().join(',') : 'not json');
  check('claim --json is an object with id, fence and state, and the same keys as before',
    oldJson.code === 0 && newJson.code === 0 && newObj?.id === 'zz-wp-new2' && newObj?.fence === 1 && typeof newObj?.state === 'string' && keys(oldObj) === keys(newObj),
    `${keys(oldObj)} | ${keys(newObj)}`);
  const oldStamp = await stamp('zz-wp-old1');
  check('the old claim event exists (fence 1) and has no work_project', oldStamp !== undefined && oldStamp.fence === 1 && oldStamp.work_project === undefined, JSON.stringify(oldStamp));
  const newStamp = await stamp('zz-wp-new1');
  check('a board with no rules stamps its key; fence and state stay', newStamp?.work_project === A.key && newStamp.fence === 1 && typeof newStamp.state === 'string' && newStamp.work_project_reason === undefined, JSON.stringify(newStamp));

  const registry = parse(readFileSync(boards.registry, 'utf8'));
  writeFileSync(join(A.dir, 'rules.json'), JSON.stringify({ version: 1, projects: [{ key: 'probe-program', idRe: '^zz-wp-(rule|real)' }] }));
  registry.projects.find((p) => p.key === A.key).programRules = 'rules.json';
  writeFileSync(boards.registry, JSON.stringify(registry));
  const ruled = run(NEW_LANE, 'zz-wp-s3', ['claim', 'zz-wp-rule']);
  check('a program rule names the stamp', ruled.code === 0 && (await stamp('zz-wp-rule'))?.work_project === 'probe-program', `${ruled.err} ${JSON.stringify(await stamp('zz-wp-rule'))}`);

  writeFileSync(join(A.dir, 'rules.json'), '{ broken');
  const broken = run(NEW_LANE, 'zz-wp-s4', ['claim', 'zz-wp-broken']);
  const brokenStamp = await stamp('zz-wp-broken');
  check('broken rules: the claim still exits 0, one warning, stamp unassigned with a reason',
    broken.code === 0 && /^CLAIMED zz-wp-broken/.test(broken.out) && (broken.err.match(/\[work-project\] warn/g) || []).length === 1
      && brokenStamp?.work_project === 'unassigned' && brokenStamp.work_project_reason === 'rules-error',
    `${broken.code} ${broken.err} ${JSON.stringify(brokenStamp)}`);

  // Part 2: the real mirror path (counsel E4, plan item 3).
  writeFileSync(join(A.dir, 'rules.json'), JSON.stringify({ version: 1, projects: [{ key: 'probe-program', idRe: '^zz-wp-(rule|real)' }] }));
  const repoCopy = join(dirname(boards.registry), 'repo-registry.json');
  copyFileSync(boards.registry, repoCopy);
  const home = join(dirname(boards.registry), 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const mirror = join(home, '.claude', 'project-registry.json');
  const real = (session, args) => run(NEW_LANE, session, args, (env) => {
    delete env.LANE_REGISTRY_PATH;
    return { ...env, USERPROFILE: home, HOME: home, LANE_REGISTRY_REPO: repoCopy };
  });
  const stale = parse(readFileSync(repoCopy, 'utf8'));
  delete stale.projects.find((p) => p.key === A.key).programRules;
  writeFileSync(mirror, JSON.stringify(stale));
  const lagging = real('zz-wp-s5', ['claim', 'zz-wp-real1']);
  const lagStamp = await stamp('zz-wp-real1');
  check('the real mirror path, mirror behind the repo: exit 0, one mirror warning, unassigned with the reason mirror-lag',
    lagging.code === 0 && /^CLAIMED zz-wp-real1/.test(lagging.out) && (lagging.err.match(/mirror/g) || []).length >= 1
      && lagStamp?.work_project === 'unassigned' && lagStamp.work_project_reason === 'mirror-lag',
    `${lagging.code} ${lagging.out} ${lagging.err} ${JSON.stringify(lagStamp)}`);
  const moved = parse(readFileSync(repoCopy, 'utf8'));
  moved.projects.find((p) => p.key === A.key).path = join(A.dir, 'elsewhere');
  const rootStale = parse(readFileSync(repoCopy, 'utf8'));
  writeFileSync(mirror, JSON.stringify(rootStale));
  writeFileSync(repoCopy, JSON.stringify(moved));
  const rootRun = real('zz-wp-s6', ['claim', 'zz-wp-real2']);
  const rootStamp = await stamp('zz-wp-real2');
  check('a changed root in the repo copy counts as lag too', rootRun.code === 0 && rootStamp?.work_project_reason === 'mirror-lag', `${rootRun.err} ${JSON.stringify(rootStamp)}`);
  writeFileSync(repoCopy, readFileSync(boards.registry));
  copyFileSync(repoCopy, mirror);
  const synced = real('zz-wp-s7', ['claim', 'zz-wp-real3']);
  const syncedStamp = await stamp('zz-wp-real3');
  check('after the sync the same claim stamps the program key, no warning', synced.code === 0 && synced.err === '' && syncedStamp?.work_project === 'probe-program', `${synced.err} ${JSON.stringify(syncedStamp)}`);

  const total = Number((await db.query(`SELECT count(*) AS n FROM agentic_os.lane_event WHERE kind='claimed'`)).rows[0].n);
  const read = spawnSync(process.execPath, [WORK_PROJECT, 'claims', '--board', A.key, '--json'], { encoding: 'utf8', env: laneEnv(url, boards) });
  const answer = parse(read.stdout);
  check('the read verb returns the lane, the unassigned count and every claim event read',
    read.status === 0 && answer?.lanes?.includes('zz-wp-real3') && answer.rowsRead === total && answer.unassigned >= 3 && !answer.lanes.includes('zz-wp-nope'),
    `${read.status} ${read.stdout} ${read.stderr} total=${total}`);
  const both = spawnSync(process.execPath, [WORK_PROJECT, 'claims', '--board', A.key, '--repo', 'o/r'], { encoding: 'utf8', env: laneEnv(url, boards) });
  check('--board with --repo exits 2', both.status === 2, `${both.status} ${both.stderr}`);
} finally {
  await db.end().catch(() => {});
  const dropped = scratch('drop', url);
  if (dropped.status !== 0) console.log(`warn: scratch drop failed: ${dropped.stderr}`);
}
console.log(failed === 0 ? 'RESULT: PASS' : `RESULT: FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);

#!/usr/bin/env node
// Card si-project-map, E2E: the real lane.mjs claims a lane on a SCRATCH database. It proves the work_project stamp
// in the claim event, and that the claim text, --json keys and exit code equal those of a lane.mjs without the card.
//   CWP_BASE_LANE=<path of the old lane.mjs> node scripts/coordination/work-project-claim-probe.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { assertScratchUrl, maskUrl } from './scratch-db.mjs';
import { laneEnv, makeBoards } from './probe-boards.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const NEW_LANE = join(HERE, 'lane.mjs');
const BASE_LANE = process.env.CWP_BASE_LANE;
const SCRATCH = join(HERE, 'scratch-db.mjs');
if (!BASE_LANE) { console.error('work-project-claim-probe: set CWP_BASE_LANE to the old lane.mjs'); process.exit(2); }

const { Client } = requireDep('pg', { from: import.meta.url });
const scratch = (...args) => spawnSync(process.execPath, [SCRATCH, ...args], { encoding: 'utf8' });
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `  -- ${detail}` : ''}`); };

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
  const run = (lane, session, args) => {
    const r = spawnSync(process.execPath, [lane, ...args], { cwd: A.dir, encoding: 'utf8', env: laneEnv(url, boards, { CLAUDE_CODE_SESSION_ID: session }) });
    return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
  };
  const stamp = async (id) => (await db.query(`SELECT detail FROM agentic_os.lane_event WHERE lane_id=$1 AND kind='claimed' ORDER BY id DESC LIMIT 1`, [id])).rows[0]?.detail;
  for (const id of ['zz-wp-old1', 'zz-wp-new1', 'zz-wp-old2', 'zz-wp-new2', 'zz-wp-rule', 'zz-wp-broken']) run(NEW_LANE, 'zz-wp-seed', ['add', id, '--title', 'same title', '--scope', 'same scope']);
  const same = (s, id) => s.split(id).join('<id>');

  const oldText = run(BASE_LANE, 'zz-wp-s1', ['claim', 'zz-wp-old1']);
  const newText = run(NEW_LANE, 'zz-wp-s1', ['claim', 'zz-wp-new1']);
  check('claim text and exit code are unchanged', oldText.code === 0 && newText.code === 0 && same(oldText.out, 'zz-wp-old1') === same(newText.out, 'zz-wp-new1'), `${oldText.out} | ${newText.out} ${newText.err}`);
  check('claim prints nothing new on stderr', oldText.err === newText.err, newText.err);
  const oldJson = run(BASE_LANE, 'zz-wp-s2', ['claim', 'zz-wp-old2', '--json']);
  const newJson = run(NEW_LANE, 'zz-wp-s2', ['claim', 'zz-wp-new2', '--json']);
  const keys = (s) => { try { return Object.keys(JSON.parse(s)).sort().join(','); } catch { return `not json: ${s}`; } };
  check('claim --json has the same keys', oldJson.code === 0 && newJson.code === 0 && keys(oldJson.out) === keys(newJson.out), `${keys(oldJson.out)} | ${keys(newJson.out)}`);
  check('the old claim event has no work_project', (await stamp('zz-wp-old1'))?.work_project === undefined);
  check('a board with no rules stamps its key, fence and state stay', (await stamp('zz-wp-new1'))?.work_project === A.key && Object.keys(await stamp('zz-wp-new1')).sort().join(',') === 'fence,state,work_project', JSON.stringify(await stamp('zz-wp-new1')));

  const registry = JSON.parse(readFileSync(boards.registry, 'utf8'));
  writeFileSync(join(A.dir, 'rules.json'), JSON.stringify({ version: 1, projects: [{ key: 'probe-program', idRe: '^zz-wp-rule' }] }));
  registry.projects.find((p) => p.key === A.key).programRules = 'rules.json';
  writeFileSync(boards.registry, JSON.stringify(registry));
  const ruled = run(NEW_LANE, 'zz-wp-s3', ['claim', 'zz-wp-rule']);
  check('a program rule names the stamp', ruled.code === 0 && (await stamp('zz-wp-rule'))?.work_project === 'probe-program', `${ruled.err} ${JSON.stringify(await stamp('zz-wp-rule'))}`);

  writeFileSync(join(A.dir, 'rules.json'), '{ broken');
  const broken = run(NEW_LANE, 'zz-wp-s4', ['claim', 'zz-wp-broken']);
  check('broken rules: the claim still exits 0, one warning, stamp unassigned',
    broken.code === 0 && /^CLAIMED zz-wp-broken/.test(broken.out) && (broken.err.match(/\[work-project\] warn/g) || []).length === 1 && (await stamp('zz-wp-broken'))?.work_project === 'unassigned',
    `${broken.code} ${broken.err}`);
} finally {
  await db.end().catch(() => {});
  const dropped = scratch('drop', url);
  if (dropped.status !== 0) console.log(`warn: scratch drop failed: ${dropped.stderr}`);
}
console.log(failed === 0 ? 'RESULT: PASS' : `RESULT: FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);

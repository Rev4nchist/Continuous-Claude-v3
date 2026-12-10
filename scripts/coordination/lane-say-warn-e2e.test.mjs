/**
 * lane-say-warn-e2e.test.mjs -- card comms-latency, part (1), end to end. Runs the real `lane.mjs say` against a SCRATCH database that this file
 * creates and drops itself (pattern of lane-dep-claim.test.mjs). Rows:
 *   E1  a seat word with no --to: the event is written, exit 0, stdout is the old "sent to board" line, stderr holds the warning   -> drop the wiring in say()
 *   E2  a plain note with no --to: no warning, same stdout                                                                       -> warn on every broadcast
 * The pure rules (W1 to W7) are in lane-say-warn.test.mjs.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireDep } from '../lib/resolve-deps.mjs';
import { assertScratchUrl } from './scratch-db.mjs';
import { SEAT_WARN_TEXT } from './lane-say-warn.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const LANE = path.join(HERE, 'lane.mjs');
const SCRATCH = path.join(HERE, 'scratch-db.mjs');
const { Client } = requireDep('pg', { repoRoot: REPO });

const BOARD = 'sw-a';
const ME = randomUUID();
const s = { url: '', db: null, tmp: '', repo: '', registry: '', idDir: '' };

const cleanEnv = () => { const e = { ...process.env }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'LANE_PROJECT', 'CLAUDE_CODE_ENTRYPOINT', 'LANE_SKIP_HOOK_PRECHECK']) delete e[k]; return e; };
const lane = (args) => {
  const env = Object.assign(cleanEnv(), { CONTINUOUS_CLAUDE_DB_URL: s.url, DATABASE_URL: s.url, OPC_POSTGRES_URL: s.url, LANE_REGISTRY_PATH: s.registry, CCV3_IDENTITY_DIR: s.idDir, CLAUDE_CODE_SESSION_ID: ME, LANE_ALLOW_AS: '1', LANE_CONTEXT_HEADLESS: '' });
  const r = spawnSync(process.execPath, [LANE, ...args, '--as', ME], { cwd: s.repo, env, encoding: 'utf8', windowsHide: true });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

before(async () => {
  const c = spawnSync(process.execPath, [SCRATCH, 'create', '--through', '6'], { encoding: 'utf8' });
  assert.equal(c.status, 0, `scratch create failed: ${c.stderr}`);
  s.url = JSON.parse(c.stdout).url;
  assertScratchUrl(s.url);
  s.tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'lane-say-warn-')));
  s.repo = path.join(s.tmp, 'repo'); s.idDir = path.join(s.tmp, 'ids');
  fs.mkdirSync(s.repo); fs.mkdirSync(s.idDir);
  s.registry = path.join(s.tmp, 'registry.json');
  fs.writeFileSync(s.registry, JSON.stringify({ version: '1.0', projects: [{ name: 'sw', key: BOARD, path: s.repo.replace(/\\/g, '/'), status: 'active' }] }));
  execFileSync('git', ['init', '-b', 'main'], { cwd: s.repo, env: cleanEnv(), windowsHide: true });
  s.db = new Client({ connectionString: s.url });
  await s.db.connect();
  await s.db.query(`SELECT set_config('lane.client_version','test',false)`);
});

after(async () => {
  await s.db?.end().catch(() => {});
  if (s.url) { assertScratchUrl(s.url); spawnSync(process.execPath, [SCRATCH, 'drop', s.url], { encoding: 'utf8' }); }
  if (s.tmp) fs.rmSync(s.tmp, { recursive: true, force: true });
});

const written = async (body) => (await s.db.query(`SELECT 1 FROM agentic_os.lane_event WHERE body=$1`, [body])).rowCount;

describe('lane say seat-word warning, end to end', () => {
  it('E1 a seat word with no --to is written, exit 0, old stdout, warning on stderr', async () => {
    const r = lane(['say', 'START pre-pr on head abc12345 (e2e row)']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out.trim(), /^sent to board /);
    assert.ok(r.err.includes(SEAT_WARN_TEXT), r.err);
    assert.equal(await written('START pre-pr on head abc12345 (e2e row)'), 1);
  });
  it('E2 a plain note with no --to gives no warning', async () => {
    const r = lane(['say', 'a plain status note for the board (e2e row)']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out.trim(), /^sent to board /);
    assert.ok(!r.err.includes('WARN: this word looks meant for the seat'), r.err);
    assert.equal(await written('a plain status note for the board (e2e row)'), 1);
  });
});

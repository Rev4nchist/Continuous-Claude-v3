/**
 * t3-brief-probe.test -- the two seams of the probe (card t3-guard-send-flow-step2, items 3 and 4).
 *
 * How it can fail, one row each:
 *   P1  the tap env of the probe lets the built hook write the tap log of the parent session (a live decision-log write from a probe) -> tapEnv sets the log file
 *   P2  the same, proved with the BUILT hook and a real payload: the live log keeps its bytes, the fixture log gets the row
 *   P3  a fixture that throws leaves the scratch database behind                                                                       -> runProbe drops it and returns 1
 *   P4  a fixture whose cleanup throws skips the drop of the scratch database                                                         -> runProbe still drops it
 *
 * The probe file runs its checks when it is imported by the old code, so every row reads the source text FIRST and imports only when the seams exist:
 * a RED run never starts the probe, a database or a hook.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE = join(HERE, 't3-brief-probe.mjs');
const HOOK = join(HERE, '..', '..', '.claude', 'hooks', 'dist', 'decision-ledger.mjs');
const decisions = () => import(pathToFileURL(join(HERE, '..', 'github', 'lib', 'decisions.mjs')).href);
const ask = () => import(pathToFileURL(join(HERE, 't3-brief-ask.mjs')).href);
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** The probe module, only after its source names the seams (a RED run fails here and never imports the probe). */
async function probe() {
  const src = readFileSync(PROBE, 'utf8');
  assert.match(src, /export function tapEnv\b/, 'the probe exports tapEnv');
  assert.match(src, /export async function runProbe\b/, 'the probe exports runProbe');
  return import(pathToFileURL(PROBE).href);
}

let dir;
const saved = {};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 't3-brief-probe-test-'));
  for (const k of ['CCV3_DECISIONS_FILE', 'CCV3_DECISION_LOG_FILE']) saved[k] = process.env[k];
});
afterEach(() => {
  for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(dir, { recursive: true, force: true });
});

describe('the tap env of the probe (item 3)', () => {
  it('P1 tapEnv names the fixture store and the fixture log, turns the audit off, sets the terminal entry and replaces an inherited live log path', async () => {
    const p = await probe();
    const live = join(dir, 'live-decision-log.jsonl');
    process.env.CCV3_DECISION_LOG_FILE = live;
    const store = join(dir, 'fx', 'decisions.json');
    const logFile = join(dir, 'fx', 'decision-log.jsonl');
    const env = p.tapEnv({ store, logFile });
    assert.equal(env.CCV3_DECISIONS_FILE, store);
    assert.equal(env.CCV3_DECISION_LOG_FILE, logFile, 'the inherited live path is replaced');
    assert.equal(env.CCV3_DECISION_AUDIT, 'off');
    assert.equal(env.CLAUDE_CODE_ENTRYPOINT, 'cli');
    assert.equal(env.PATH ?? env.Path, process.env.PATH ?? process.env.Path, 'the rest of the environment is kept');
  });

  it('P2 a real tap through the BUILT hook leaves the live tap log byte-identical and writes the fixture log', async () => {
    const p = await probe();
    assert.ok(existsSync(HOOK), 'the built hook is needed for this row');
    const live = join(dir, 'live-decision-log.jsonl');
    writeFileSync(live, '{"live":"row"}\n');
    const before = sha(live);
    process.env.CCV3_DECISION_LOG_FILE = live;
    const store = join(dir, 'decisions.json');
    const logFile = join(dir, 'fx-decision-log.jsonl');
    process.env.CCV3_DECISIONS_FILE = store;
    const a = await ask();
    const d = await decisions();
    const brief = { file: '.claudedocs/adversarial/2026-12-16-probe-row.md', sha256: 'f'.repeat(64), kind: 'redteam', summary: 's' };
    assert.equal(a.writeBriefOffer(brief).ok, true);
    const spec = a.askSpec(brief);
    const questions = [{ question: spec.question, header: spec.header, multiSelect: false, options: spec.options }];
    const payload = JSON.stringify({ session_id: '45a61c13-7739-4f3e-b80f-55c082105b49', cwd: join(HERE, '..', '..'), hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { questions }, tool_response: { questions, answers: { [spec.question]: a.APPROVE_LABEL } } });
    const r = spawnSync(process.execPath, [HOOK], { input: payload, env: p.tapEnv({ store, logFile }), encoding: 'utf8' });
    assert.match(r.stdout, /Recorded/, `the hook recorded the tap: ${r.stdout}${r.stderr}`);
    assert.equal(d.decisionRead({ step: 't3-brief', key: brief.file, head: brief.sha256 })?.label, a.APPROVE_LABEL);
    assert.equal(sha(live), before, 'the live tap log is byte-identical');
    assert.ok(existsSync(logFile), 'the row went to the fixture log');
  });
});

describe('the scratch database cleanup (item 4)', () => {
  const URL_OK = 'postgresql://x:y@127.0.0.1:1/lanes_pr1_fake';
  const fake = () => {
    const calls = [];
    const child = async (file, args) => {
      calls.push(`${basename(file)} ${args[0]}`);
      return args[0] === 'create' ? { code: 0, out: `${JSON.stringify({ url: URL_OK, name: 'lanes_pr1_fake' })}\n`, err: '' } : { code: 0, out: '', err: '' };
    };
    return { calls, child };
  };

  it('P3 a fixture that throws: the scratch database is still dropped and runProbe returns 1 (it does not throw)', async () => {
    const p = await probe();
    const { calls, child } = fake();
    const code = await p.runProbe({ child, makeFixture: () => { throw new Error('no disk space'); }, hookPath: PROBE, write: () => {} });
    assert.equal(code, 1);
    assert.deepEqual(calls, ['scratch-db.mjs create', 'scratch-db.mjs drop']);
  });

  it('P4 a fixture whose cleanup throws: the scratch database is still dropped', async () => {
    const p = await probe();
    const { calls, child } = fake();
    const fx = { tmp: dir, home: dir, primary: dir, registry: join(dir, 'r.json'), identityDir: dir, store: join(dir, 's.json'), cleanup: () => { throw new Error('folder is busy'); } };
    const code = await p.runProbe({ child, makeFixture: () => fx, hookPath: PROBE, write: () => {} });
    assert.equal(code, 1, 'the probe cannot connect to the fake URL, so it fails');
    assert.equal(calls.at(-1), 'scratch-db.mjs drop', 'the drop is the last call');
  });
});

#!/usr/bin/env node
/**
 * t3-brief-probe -- the end-to-end check of main() of t3-brief-ask.mjs and t3-brief-accept.mjs (card t3-guard-send-flow, step 1, counsel T7).
 *
 * It runs the real scripts as child processes against a scratch database that it makes and drops itself (scratch-db.mjs, rule O3.9). It never reads a
 * database URL from the environment and it asserts the scratch name before its first connection. The decision store is a scratch file
 * (CCV3_DECISIONS_FILE); the taps go through the BUILT decision-ledger hook with real PostToolUse JSON on stdin; the primary checkout of the children is a
 * temp folder (CCV3_USER_HOME). Nothing live is read or written.
 *
 *   node scripts/coordination/t3-brief-probe.mjs        (needs a built .claude/hooks/dist/decision-ledger.mjs; exit 0 when every check passes)
 *
 * Ways main() can fail, one check group each (row counts print before each verdict):
 *   1. the owner gate: a session that does not hold re-program asks or accepts                                      -> must exit 2, no offer, no stub, no body
 *   2. handover: a brief addressed to an older seat session is not listed or not asked by the new holder            -> must list and ask it
 *   3. a Not yet tap lists as accept, or accepts                                                                    -> must list declined, accept refuses (exit 1), no stub
 *   4. an Approve tap of the holder does not accept once, writes no stub, or prints no body                         -> exit 0, one stub, the body
 *   5. a crash between accept and the ruling loses the brief: it must list as rule and print again, with no new tap -> REPRINTED, one stub
 *   6. a filled table does not finish the brief                                                                     -> not listed, accept exits 1
 *   7. a page boundary hides a pending brief, an older hash of one file shows twice, a legacy DM is not marked      -> all pending briefs listed once
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { requireDep } from '../lib/resolve-deps.mjs';
import { laneEnv } from './probe-boards.mjs';
import { assertScratchUrl } from './scratch-db.mjs';
import { dispositionPath } from './t3-brief-lib.mjs';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const ASK = path.join(HERE, 't3-brief-ask.mjs');
const ACCEPT = path.join(HERE, 't3-brief-accept.mjs');
const SCRATCH = path.join(HERE, 'scratch-db.mjs');
const HOOK = path.join(REPO, '.claude', 'hooks', 'dist', 'decision-ledger.mjs');

const S1 = randomUUID(); // the older seat session (the DMs are addressed to it)
const S2 = randomUUID(); // the new holder of re-program after the handover
const S3 = randomUUID(); // a builder session: no holder
const MARK = 'ZQX-PROBE-BODY-MARK';
const APPROVE = 'Approve this brief (Recommended)';
const sha = (s) => createHash('sha256').update(s).digest('hex');

/**
 * The environment of the child that runs the BUILT decision-ledger hook for one tap (step 2, item 3). The store and the tap LOG both name files of the fixture:
 * a CCV3_DECISION_LOG_FILE that the parent session carries must never reach the hook, or the probe writes a row into the live tap log. The audit is off and the
 * entry is the terminal one, as before.
 */
export function tapEnv({ store, logFile }) {
  return { ...process.env, CCV3_DECISIONS_FILE: store, CCV3_DECISION_LOG_FILE: logFile, CCV3_DECISION_AUDIT: 'off', CLAUDE_CODE_ENTRYPOINT: 'cli' };
}

let failed = 0;
let total = 0;
const check = (name, ok, detail = '') => {
  total += 1;
  if (!ok) failed += 1;
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}\n`);
};

/** A child run that never throws: { code, out, err }. */
async function child(file, args, opts) {
  try {
    const { stdout, stderr } = await run(process.execPath, [file, ...args], { timeout: 60_000, windowsHide: true, ...opts });
    return { code: 0, out: stdout, err: stderr };
  } catch (e) {
    return { code: typeof e.code === 'number' ? e.code : 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message) };
  }
}

function makeFixture() {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'zz-t3brief-')));
  const home = path.join(tmp, 'home');
  const primary = path.join(home, 'continuous-claude');
  fs.mkdirSync(path.join(primary, '.claudedocs', 'adversarial'), { recursive: true });
  const registry = path.join(tmp, 'registry.json');
  fs.writeFileSync(registry, JSON.stringify({
    version: '1.0',
    projects: [{ name: 'continuous-claude', key: 'continuous-claude', path: primary.replace(/\\/g, '/'), status: 'active' }],
  }));
  const identityDir = path.join(tmp, 'ids');
  fs.mkdirSync(identityDir);
  return { tmp, home, primary, registry, identityDir, store: path.join(tmp, 'decisions.json'), cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

/**
 * runProbe({ child?, makeFixture?, hookPath?, write? }) -> exit code (0 pass, 1 a check or the run failed, 2 cannot start). The options are test seams (step 2, item 4):
 * `child` runs the scratch-db create and drop, `makeFixture` builds the fixture folder, `hookPath` is the built hook that must exist, `write` prints the summary lines.
 * The scratch database is dropped on EVERY path after it was made: a fixture that throws, a cleanup that throws and a failed connection all end in the drop.
 */
export async function runProbe({ child: sc = child, makeFixture: mk = makeFixture, hookPath = HOOK, write = (s) => process.stdout.write(s) } = {}) {
  failed = 0;
  total = 0;
  if (!fs.existsSync(hookPath)) { process.stderr.write(`t3-brief-probe: no built hook at ${hookPath}; build .claude/hooks first\n`); return 2; }
  const made = await sc(SCRATCH, ['create', '--through', '6'], { cwd: REPO });
  let url;
  let name;
  try { ({ url, name } = JSON.parse(made.out.trim().split('\n').pop())); } catch { /* handled below */ }
  if (made.code !== 0 || !url) {
    process.stderr.write(`t3-brief-probe: cannot make a scratch database (exit ${made.code}). Is Postgres up?\n${made.err}\n`);
    return 2;
  }
  assertScratchUrl(url);
  let fx = null; // made inside the try below, so that a throwing fixture still reaches the drop
  let db = null; // the same for the client: a missing pg module must still reach the drop (aegis nit)

  const logFile = () => path.join(fx.tmp, 'decision-log.jsonl');
  const env = (session, extra = {}) => laneEnv(url, fx, { CCV3_USER_HOME: fx.home, CCV3_DECISIONS_FILE: fx.store, CCV3_DECISION_LOG_FILE: logFile(), CLAUDE_CODE_SESSION_ID: session, ...extra });
  const ask = (args, session, extra) => child(ASK, args, { cwd: fx.primary, env: env(session, extra) });
  const accept = (file, session) => child(ACCEPT, ['--file', file], { cwd: fx.primary, env: env(session) });
  const adv = (rel) => path.join(fx.primary, '.claudedocs', 'adversarial', rel);
  const REL = (n) => `.claudedocs/adversarial/${n}`;
  const put = (n, text) => { fs.writeFileSync(adv(n), text); return sha(text); };
  const stubs = () => { const d = path.join(fx.primary, '.claudedocs', 'coordination', 't3-dispositions'); return fs.existsSync(d) ? fs.readdirSync(d).length : 0; };
  const store = () => (fs.existsSync(fx.store) ? JSON.parse(fs.readFileSync(fx.store, 'utf8')) : { offers: {}, decisions: {} });
  const counts = async () => ({ events: (await db.query(`SELECT count(*)::int AS n FROM agentic_os.lane_event WHERE session_id = 't3-advisor'`)).rows[0].n, offers: Object.keys(store().offers).length, decisions: Object.keys(store().decisions).length, stubs: stubs() });
  const event = async ({ file, sha256, to = S1, legacy = false, summary = 'probe brief' }) => {
    const detail = { source: 't3-advisor', kind: 'redteam', file, sha: 'c18892e', ...(legacy ? {} : { sha256, summary }) };
    const r = await db.query(
      `INSERT INTO agentic_os.lane_event (lane_id, kind, session_id, to_session_id, body, detail, project_key)
       VALUES (NULL, 'note', 't3-advisor', $1, $2, $3::jsonb, 'continuous-claude') RETURNING id`,
      [to, `[T3-ADVISOR] redteam - ${summary}\nFile: ${file}\nSHA: c18892e\nReply via ## Seat Disposition in carrier file.`, JSON.stringify(detail)],
    );
    return Number(r.rows[0].id); // pg gives a bigint as a string; the checks compare numbers
  };
  /** A real tap: the question as printed by the ask script goes through the BUILT hook as a PostToolUse payload. */
  const tap = (spec, label, session) => {
    if (spec === null) return 'NO QUESTION (the ask run printed no JSON)';
    const questions = [{ question: spec.question, header: spec.header, multiSelect: false, options: spec.options }];
    const payload = JSON.stringify({ session_id: session, cwd: REPO, hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { questions }, tool_response: { questions, answers: { [spec.question]: label } } });
    return spawnSync(process.execPath, [HOOK], { input: payload, env: tapEnv({ store: fx.store, logFile: logFile() }), encoding: 'utf8' }).stdout.trim();
  };
  const specOf = (r) => { try { return JSON.parse(r.out.trim().split('\n').pop()); } catch { return null; } };

  try {
    fx = mk();
    const { Client } = requireDep('pg', { repoRoot: REPO });
    db = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
    await db.connect();
    await db.query(`SELECT set_config('lane.client_version', '2', false)`);
    await db.query(
      `INSERT INTO agentic_os.lane (id, title, track, state, priority, owner_session_id, claimed_at, lease_expires_at, fence)
       VALUES ('re-program', 'Probe master card', 'program', 'active', 1, $1, now(), now() + interval '90 minutes', 1)`, [S1],
    );
    const bodyA = `Kind: redteam\nSummary: probe brief\n\n# Body ${MARK}\n`;
    const shaA = put('probe-a.md', bodyA);
    const evA = await event({ file: REL('probe-a.md'), sha256: shaA, to: S1 });

    // 1/2. The handover: the lane moves from S1 to S2; the DM stays addressed to S1 (a read DM is not moved by adopt).
    await db.query(`UPDATE agentic_os.lane SET owner_session_id = $1 WHERE id = 're-program'`, [S2]);
    let r = await ask(['--list'], S3);
    check('1a --list as a session that does not hold re-program: exit 2, nothing printed', r.code === 2 && r.out === '', `exit ${r.code} counts ${JSON.stringify(await counts())}`);
    r = await ask(['--list'], S1);
    check('1b --list as the OLD seat session (no longer the holder): exit 2', r.code === 2 && r.out === '', `exit ${r.code}`);
    r = await ask(['--event', String(evA)], S3);
    check('1c --event as a non-holder: exit 2, no offer written', r.code === 2 && r.out === '' && Object.keys(store().offers).length === 0, `exit ${r.code} counts ${JSON.stringify(await counts())}`);
    r = await accept(REL('probe-a.md'), S3);
    check('1d accept as a non-holder: exit 2, no stub, no body text', r.code === 2 && !r.out.includes(MARK) && stubs() === 0, `exit ${r.code} counts ${JSON.stringify(await counts())}`);
    r = await ask(['--list'], S2);
    check('2a the new holder lists a brief that is addressed to the older seat session (state ask)', r.code === 0 && new RegExp(`^ask\\tevent ${evA}\\t`, 'm').test(r.out), `exit ${r.code}: ${r.out}${r.err}`);
    r = await ask(['--event', String(evA)], S2);
    const spec = specOf(r);
    check('2b the new holder asks it: exit 0, the question JSON, one open offer, no body text in the question',
      r.code === 0 && spec !== null && spec.header === 'T3 brief' && !r.out.includes(MARK) && Object.keys(store().offers).length === 1, `exit ${r.code} counts ${JSON.stringify(await counts())}: ${r.err}`);

    // 3. A Not yet tap
    const hookOut = tap(spec, 'Not yet', S2);
    r = await ask(['--list'], S2);
    check('3a a Not yet tap through the built hook lists as declined, never as accept', /Recorded/.test(hookOut) && new RegExp(`^declined\\tevent ${evA}\\t`, 'm').test(r.out) && !/^accept\t/m.test(r.out), `hook: ${hookOut.slice(0, 80)} list: ${r.out}`);
    r = await accept(REL('probe-a.md'), S2);
    check('3b accept after a Not yet tap: exit 1, no stub, no body text', r.code === 1 && stubs() === 0 && !r.out.includes(MARK), `exit ${r.code} counts ${JSON.stringify(await counts())}`);

    // 4. Approve (ask again: a new offer needs a new tap)
    r = await ask(['--event', String(evA)], S2);
    const spec2 = specOf(r);
    const hook2 = tap(spec2, APPROVE, S2);
    r = await ask(['--list'], S2);
    check('4a an Approve tap of the holder lists as accept', /Recorded/.test(hook2) && new RegExp(`^accept\\tevent ${evA}\\t`, 'm').test(r.out), `list: ${r.out}`);
    // Step 2, item 1: a second ask after the tap is refused, and the tap stays for the accept run (the wiring of main, not only of writeBriefOffer).
    r = await ask(['--event', String(evA)], S2);
    check('4a2 a second --event after the Approve tap: exit 1, "Dave already approved", the tap and no new offer stay', r.code === 1 && /already approved/i.test(r.err) && Object.keys(store().decisions).length === 1, `exit ${r.code} counts ${JSON.stringify(await counts())}: ${r.err}`);
    r = await accept(REL('probe-a.md'), S2);
    check('4b accept as the holder: exit 0, ACCEPTED, the body printed, one stub, the tap used up',
      r.code === 0 && /^ACCEPTED /m.test(r.out) && r.out.includes(MARK) && stubs() === 1 && Object.keys(store().decisions).length === 0, `exit ${r.code} counts ${JSON.stringify(await counts())}: ${r.err}`);

    // 5. A crash between accept and the ruling
    r = await ask(['--list'], S2);
    check('5a an accepted brief with an empty table lists as rule', new RegExp(`^rule\\tevent ${evA}\\t`, 'm').test(r.out), `list: ${r.out}`);
    r = await accept(REL('probe-a.md'), S2);
    check('5b accept again after the crash: exit 0, REPRINTED, the body, no new stub, no tap used', r.code === 0 && /^REPRINTED /m.test(r.out) && r.out.includes(MARK) && stubs() === 1 && Object.keys(store().decisions).length === 0, `exit ${r.code} counts ${JSON.stringify(await counts())}`);
    r = await ask(['--event', String(evA)], S2);
    check('5c --event for an accepted brief is refused: exit 1, no offer', r.code === 1 && Object.keys(store().offers).length === 0, `exit ${r.code} counts ${JSON.stringify(await counts())}: ${r.err}`);

    // 6. A filled table finishes the brief
    const stubPath = dispositionPath(fx.primary, REL('probe-a.md'), shaA);
    fs.appendFileSync(stubPath, '| 1 | ACCEPT | Done. |\n');
    r = await ask(['--list'], S2);
    check('6a a filled table: the brief is not listed', !new RegExp(`event ${evA}\\t`).test(r.out), `list: ${r.out}`);
    r = await accept(REL('probe-a.md'), S2);
    check('6b accept for a finished brief: exit 1, no body text', r.code === 1 && !r.out.includes(MARK), `exit ${r.code}`);

    // 7. Pages, superseded hashes and a legacy DM. The page size is 5; 12 finished briefs sit between the oldest and the newest pending ones.
    const oldest = put('probe-oldest.md', `Kind: redteam\nSummary: oldest\n\n# ${MARK}\n`);
    const evOldest = await event({ file: REL('probe-oldest.md'), sha256: oldest, to: S3 });
    for (let i = 0; i < 12; i++) {
      const text = `Kind: redteam\nSummary: done ${i}\n\n# done ${i}\n`;
      const h = put(`probe-done-${i}.md`, text);
      await event({ file: REL(`probe-done-${i}.md`), sha256: h, to: i % 2 === 0 ? S1 : S3 });
      const p = dispositionPath(fx.primary, REL(`probe-done-${i}.md`), h);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, `File: ${REL(`probe-done-${i}.md`)}\nSHA256: ${h}\n\n## Seat Disposition\n\n| 1 | ACCEPT | ok |\n`);
    }
    const revOld = put('probe-rev.md', 'Kind: redteam\nSummary: rev one\n\n# one\n');
    const evRevOld = await event({ file: REL('probe-rev.md'), sha256: revOld });
    const revNew = put('probe-rev.md', 'Kind: redteam\nSummary: rev two\n\n# two\n');
    const evRevNew = await event({ file: REL('probe-rev.md'), sha256: revNew });
    const evLegacy = await event({ file: REL('probe-legacy.md'), legacy: true });
    const newest = put('probe-newest.md', 'Kind: redteam\nSummary: newest\n\n# newest\n');
    const evNewest = await event({ file: REL('probe-newest.md'), sha256: newest, to: S2 });
    r = await ask(['--list'], S2, { T3_BRIEF_EVENT_PAGE: '5' });
    const ids = [...r.out.matchAll(/event (\d+)\t/g)].map((m) => Number(m[1]));
    check('7a with a page size of 5 the oldest and the newest pending briefs are both listed', r.code === 0 && ids.includes(evOldest) && ids.includes(evNewest), `ids ${ids.join(',')} counts ${JSON.stringify(await counts())}`);
    check('7b the 12 finished briefs are not listed', !/probe-done-/.test(r.out), `list: ${r.out}`);
    check('7c a file with two hashes lists once, with the newest event', ids.includes(evRevNew) && !ids.includes(evRevOld), `ids ${ids.join(',')}`);
    check('7d a legacy DM is listed and marked legacy', new RegExp(`^legacy\\tevent ${evLegacy}\\t`, 'm').test(r.out), `list: ${r.out}`);
    check('7e the accepted-and-finished first brief stays hidden', !ids.includes(evA), `ids ${ids.join(',')}`);
  } catch (e) {
    process.stderr.write(`t3-brief-probe: ${e.stack || e.message}\n`);
    failed += 1;
  } finally {
    await db?.end().catch(() => {});
    // The fixture cleanup has its own try: a throw there must never skip the drop of the scratch database.
    try { fx?.cleanup(); } catch (e) { process.stderr.write(`t3-brief-probe: fixture cleanup failed: ${e.message}\n`); failed += 1; }
    const dropped = await sc(SCRATCH, ['drop', url], { cwd: REPO });
    write(dropped.code === 0 ? `dropped scratch database ${name}\n` : `WARNING: scratch database ${name} was NOT dropped: ${dropped.err}\n`);
    if (dropped.code !== 0) failed += 1;
  }
  write(`${failed === 0 ? 'PASS' : 'FAIL'}  t3-brief-probe  ${total - Math.min(failed, total)}/${total} checks passed\n`);
  return failed === 0 ? 0 : 1;
}

function isDirectRun() {
  if (!process.argv[1] || !fs.existsSync(process.argv[1])) return false;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  return fold(fs.realpathSync(process.argv[1])) === fold(fs.realpathSync(fileURLToPath(import.meta.url)));
}

// A direct run starts the probe; an import (the test of the seams) does not.
if (isDirectRun()) {
  runProbe().then((code) => process.exit(code), (e) => { process.stderr.write(`t3-brief-probe: ${e.stack || e.message}\n`); process.exit(1); });
}

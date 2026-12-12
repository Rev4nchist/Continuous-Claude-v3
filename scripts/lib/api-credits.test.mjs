// api-credits seam (card bg-api-seam): api-ledger, api-scrub, api-credits and api-credits-callers. No network, no real ~/.claude, no real registry.
// Exception (card api-credits-launch-smoke): K5, K8, K10, K11 and K12 run the CLI in live mode without --send. It only READS the real ledger and
// runs the real registry level check. They use one throwaway credential, never a real one.
// Ways it can fail, one test each: a key reaches a sink; a key at User or Machine level is accepted; a wrong pool; an over-cap send;
// a lost reservation (race, rename fault, crash, 5xx); a blind batch re-send; a scrub filter that lets a body through; a new caller.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as seam from './api-credits.mjs';
import * as ledger from './api-ledger.mjs';
import { createApiCredits, registryLevelCheck, settings } from './api-credits.mjs';
import { POOLS, periodOf, readState, reserve, setConsole, stateFile, summarize } from './api-ledger.mjs';
import { scanCallers } from './api-credits-callers.mjs';
import { childEnv } from './headless.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const TMP = mkdtempSync(path.join(tmpdir(), 'api-credits-'));
after(() => rmSync(TMP, { recursive: true, force: true }));

const NOW = Date.parse('2026-12-10T18:00:00Z');
const KEY = ['sk-ant', 'api03', 'Z'.repeat(48)].join('-');
const MODEL = 'claude-sonnet-5-5';
let n = 0;
const fresh = (tag) => { const d = path.join(TMP, `${tag}-${n++}`); mkdirSync(d, { recursive: true }); return d; };
const body = (over = {}) => ({ model: MODEL, max_tokens: 1000, messages: [{ role: 'user', content: 'hello' }], ...over });
const usage = { input_tokens: 100, output_tokens: 200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const reply = (status, json) => ({ status, text: typeof json === 'string' ? json : JSON.stringify(json) });
const ok200 = () => reply(200, { id: 'msg_1', usage });

function rootWithReview() {
  const root = fresh('root');
  copyFileSync(path.join(REPO, 'REVIEW.md'), path.join(root, 'REVIEW.md'));
  writeFileSync(path.join(root, 'ok.txt'), 'fine');
  return root;
}

/** A client on a fake transport. `calls` records every send. */
function client({ transport = ok200, ...over } = {}) {
  const calls = [];
  const stateDir = over.stateDir ?? fresh('state');
  const api = createApiCredits({
    stateDir, root: rootWithReview(), now: () => NOW,
    testKey: KEY,
    levelCheck: async () => null, readIdList: () => ['abcdef1234'],
    transport: async (req) => { calls.push(req); return transport(req); },
    ...over,
  });
  const declared = (fn) => (req) => fn({ paths: [], ...req });
  return { api: { ...api, send: declared(api.send), createBatch: declared(api.createBatch) }, raw: api, calls, stateDir };
}
const stateOf = (dir, pool = 'B') => readState(stateFile(dir, pool), pool);

test('a send reserves, calls once, records the real usage and leaves no open reservation', async () => {
  const { api, calls, stateDir } = client();
  const out = await api.send({ workload: 'router-judge', body: body() });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/v1/messages');
  const s = stateOf(stateDir);
  assert.deepEqual(s.open, []);
  assert.equal(s.rows[0].microUsd, 100 * 2 + 200 * 10);
});

test('the pool comes from the workload table; an unknown workload and a Haiku or unpriced model are refused with no send', async () => {
  const { api, calls, stateDir } = client();
  await api.send({ workload: 'app-reviewer', body: body() });
  assert.equal(stateOf(stateDir, 'A').rows.length, 1);
  assert.equal(stateOf(stateDir, 'B').rows.length, 0);
  assert.equal((await api.send({ workload: 'toString', body: body() })).reason, 'workload');
  assert.equal((await api.send({ workload: 'router-judge', body: body({ model: 'claude-haiku-5-5' }) })).reason, 'body');
  assert.equal((await api.send({ workload: 'router-judge', body: body({ model: 'claude-new-9' }) })).reason, 'body');
  assert.equal(calls.length, 1);
});

test('an unpriced parameter, a server tool, an image block and stale prices are refused', async () => {
  const { api, calls } = client();
  for (const over of [{ speed: 'fast' }, { inference_geo: 'us' }, { stream: true }, { tools: [{ type: 'web_search_20250305', name: 'web_search' }] }, { messages: [{ role: 'user', content: [{ type: 'image', source: {} }] }] }]) {
    assert.equal((await api.send({ workload: 'router-judge', body: body(over) })).reason, 'body', JSON.stringify(over));
  }
  const old = client({ now: () => Date.parse('2027-06-01T00:00:00Z') });
  assert.equal((await old.api.send({ workload: 'router-judge', body: body() })).reason, 'prices');
  assert.equal(calls.length + old.calls.length, 0);
});

test('live is explicit: with no live flag and no transport the client refuses to exist', () => {
  assert.throws(() => createApiCredits({ stateDir: fresh('s') }), /live/);
});

// In live mode only the defaults run: any seam would let a caller replace a guard.
const SEAMS = {
  transport: async () => ({ status: 200, text: '{}' }), env: {}, now: () => NOW, root: '.', stateDir: '.', pricesPath: 'x.json',
  readIdList: () => [], levelCheck: async () => null, lockOpts: {}, rename: () => {}, requireConsole: false, testKey: 'x',
};
for (const [seam, value] of Object.entries(SEAMS)) {
  test(`live mode refuses the seam ${seam}`, () => {
    assert.throws(() => createApiCredits({ live: true, [seam]: value }), /live mode takes no/);
  });
}

test('live settings need a Console figure and hold no key; without live the env is empty unless it is passed', () => {
  assert.deepEqual([settings({ live: true }).env, settings({ live: true }).requireConsole], [{}, true]);
  const fake = settings({ transport: ok200, stateDir: fresh('s') });
  assert.deepEqual([fake.env, fake.requireConsole], [{}, false]);
});

test('the fake key never shows in a result, an error, the ledger, console output or a child env', async () => {
  const seen = [];
  const write = process.stdout.write.bind(process.stdout);
  const writeErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (s, ...r) => { seen.push(String(s)); return write(s, ...r); };
  process.stderr.write = (s, ...r) => { seen.push(String(s)); return writeErr(s, ...r); };
  const results = [];
  const dirs = [];
  try {
    const transports = [
      () => reply(200, { id: 'm', usage, echo: KEY }),
      () => reply(401, { error: { message: `bad x-api-key ${KEY}` } }),
      () => { throw new Error(`socket ${KEY}`, { cause: new Error(KEY) }); },
    ];
    for (const transport of transports) {
      const c = client({ transport });
      results.push(await c.api.send({ workload: 'router-judge', body: body() }));
      dirs.push(c.stateDir);
    }
  } finally { process.stdout.write = write; process.stderr.write = writeErr; }
  const ledgers = dirs.map((d) => readFileSync(stateFile(d, 'B'), 'utf8'));
  const sinks = JSON.stringify([results, ledgers, seen]) + results.map((r) => String(r.cause?.message ?? '')).join('');
  assert.ok(!sinks.includes(KEY.slice(0, 20)), 'the key reached a sink');
  const env = childEnv({ CCV3_ULTRA_API_KEY: KEY, ccv3_max_api_key: KEY, ANTHROPIC_API_KEY: KEY, KEEP: '1' });
  assert.deepEqual(env, { KEEP: '1' });
});

test('a key named at User or Machine level refuses the send; the transport is not called', async () => {
  const { api, calls } = client({ levelCheck: async () => 'CCV3_MAX_API_KEY is set at User level' });
  assert.equal((await api.send({ workload: 'router-judge', body: body() })).reason, 'level');
  assert.equal(calls.length, 0);
});

test('the registry check: exit 1 passes; exit 0, another code, an error and a time-out refuse; stdio ignored and the env stripped', async () => {
  const spawned = [];
  const fake = (code, mode) => (cmd, args, opts) => {
    spawned.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.kill = () => {};
    // A loaded runner answers late: the reply comes after 80 ms, longer than a short fixed timer.
    if (mode === 'error') setTimeout(() => child.emit('error', new Error('x')), 80);
    else if (mode !== 'hang') setTimeout(() => child.emit('exit', code), 80);
    return child;
  };
  // Only the hang case needs a short timer. A reply case waits long enough that a slow runner cannot turn it into a time-out.
  const check = (code, mode) => registryLevelCheck({ spawnHidden: fake(code, mode), platform: 'win32', timeoutMs: mode === 'hang' ? 40 : 5_000, env: { SystemRoot: 'C:\\Windows', CCV3_MAX_API_KEY: KEY, ANTHROPIC_API_KEY: KEY } })();
  assert.equal(await check(1), null);
  assert.equal(spawned.length, 4, 'two names at two levels');
  assert.ok(spawned.every((s) => /System32[\\/]reg\.exe$/i.test(s.cmd) && s.opts.stdio === 'ignore' && !JSON.stringify(s.opts.env).includes(KEY)));
  assert.deepEqual([...new Set(spawned.map((s) => s.args[1]))], ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']);
  assert.match(await check(0), /is set/);
  assert.match(await check(5), /code 5/);
  assert.match(await check(0, 'error'), /did not start/);
  assert.match(await check(0, 'hang'), /time-out/);
  assert.match(await registryLevelCheck({ platform: 'linux' })(), /Windows/);
});

test('the stop: spent plus open plus this request over 90 percent refuses; one request over 5 percent refuses', async () => {
  const { api, calls, stateDir } = client();
  const file = stateFile(stateDir, 'B');
  assert.equal((await api.send({ workload: 'router-judge', body: body({ max_tokens: 600_000 }) })).reason, 'per-request');
  for (let i = 0; i < 18; i++) assert.equal(reserve(file, { pool: 'B', microUsd: 5_000_000, kind: 'sync' }, { now: NOW }).ok, true);
  assert.equal((await api.send({ workload: 'router-judge', body: body() })).reason, 'cap');
  assert.equal(calls.length, 0);
  assert.equal(POOLS.A.microUsd * 0.9, 180_000_000);
});

test('the reserve uses the highest input rate times geo plus max_tokens at the output rate', async () => {
  const { api, stateDir } = client({ transport: () => reply(500, 'x') });
  const b = body();
  await api.send({ workload: 'router-judge', body: b });
  const tokens = Math.ceil(Buffer.byteLength(JSON.stringify(b)) / 3);
  assert.equal(stateOf(stateDir).rows[0].microUsd, Math.ceil((tokens * 4 + 1000 * 10) * 1.1));
});

test('429, 529 and 4xx release; 500, 408, a broken 200 and a throw are spent-unknown; each makes one call', async () => {
  for (const [res, rows] of [[() => reply(429, {}), 0], [() => reply(529, {}), 0], [() => reply(400, {}), 0], [() => reply(500, {}), 1], [() => reply(408, {}), 1], [() => reply(200, 'not json'), 1], [() => { throw new Error('reset'); }, 1]]) {
    const c = client({ transport: res });
    const out = await c.api.send({ workload: 'router-judge', body: body() });
    assert.equal(out.ok, false);
    const s = stateOf(c.stateDir);
    assert.equal(c.calls.length, 1);
    assert.equal(s.rows.length, rows, JSON.stringify(out));
    assert.equal(s.open.length, 0);
    if (rows) assert.equal(s.rows[0].status, 'unknown');
  }
});

test('a month starts on the UTC day of the pool anchor; a batch counts in both periods', () => {
  assert.equal(periodOf(Date.parse('2026-12-31T23:59:00Z'), 1), '2026-12');
  assert.equal(periodOf(Date.parse('2027-01-01T00:00:00Z'), 1), '2027-01');
  assert.equal(periodOf(Date.parse('2026-12-10T18:00:00Z'), 15), '2026-11');
  const state = { rows: [{ at: '2026-12-31T20:00:00Z', settledAt: '2027-01-01T20:00:00Z', microUsd: 7 }], open: [{ microUsd: 3 }] };
  assert.deepEqual(summarize(state, Date.parse('2027-01-02T00:00:00Z'), 1), { spent: 7, reserved: 3 });
  assert.deepEqual(summarize(state, Date.parse('2027-02-02T00:00:00Z'), 1), { spent: 0, reserved: 3 });
});

test('a broken or empty ledger and a held lock refuse the send', async () => {
  for (const text of ['', '{', '{"version":1,"rows":[{"microUsd":-1}],"open":[]}']) {
    const c = client();
    writeFileSync(stateFile(c.stateDir, 'B'), text);
    assert.equal((await c.api.send({ workload: 'router-judge', body: body() })).reason, 'ledger', JSON.stringify(text));
    assert.equal(c.calls.length, 0);
  }
  const c = client({ lockOpts: { lockWaitMs: 50 } });
  writeFileSync(`${stateFile(c.stateDir, 'B')}.lock`, `${process.pid} held`);
  assert.equal((await c.api.send({ workload: 'router-judge', body: body() })).reason, 'ledger');
});

test('a failed rename keeps the old ledger and refuses the send', async () => {
  const c = client({ rename: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } });
  const file = stateFile(c.stateDir, 'B');
  const before = JSON.stringify({ version: 1, rows: [], open: [], console: null });
  writeFileSync(file, before);
  assert.equal((await c.api.send({ workload: 'router-judge', body: body() })).reason, 'ledger');
  assert.equal(c.calls.length, 0);
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('a reader that holds the ledger open during the write leaves a whole ledger: a send or a refusal, never a lost row', async () => {
  const c = client();
  await c.api.send({ workload: 'router-judge', body: body() });
  const fd = openSync(stateFile(c.stateDir, 'B'), 'r');
  try {
    const out = await c.api.send({ workload: 'router-judge', body: body() });
    assert.equal(stateOf(c.stateDir).rows.length + stateOf(c.stateDir).open.length, out.ok ? 2 : 1);
  } finally { closeSync(fd); }
});

/** Runs a child node process on the real modules. */
function node(source) {
  const file = path.join(fresh('child'), 'child.mjs');
  writeFileSync(file, source);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
  });
}
const mod = (name) => JSON.stringify(pathToFileURL(path.join(HERE, name)).href);

test('two processes race for the last room under the stop: exactly one wins', async () => {
  const dir = fresh('race');
  const file = stateFile(dir, 'B');
  for (let i = 0; i < 17; i++) reserve(file, { pool: 'B', microUsd: 5_000_000, kind: 'sync' }, { now: NOW });
  const go = path.join(dir, 'go');
  const src = `import { existsSync } from 'node:fs'; import { reserve } from ${mod('api-ledger.mjs')};
while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 5));
console.log(reserve(${JSON.stringify(file)}, { pool: 'B', microUsd: 4000000, kind: 'sync' }, { now: ${NOW} }).ok);`;
  const both = [node(src), node(src)];
  setTimeout(() => writeFileSync(go, ''), 300);
  const out = (await Promise.all(both)).map((r) => r.out.trim()).sort();
  assert.deepEqual(out, ['false', 'true']);
});

/** A child that exits inside the transport: a crash between the reserve and the record. */
const crashSource = (dir, root, call) => `import { createApiCredits } from ${mod('api-credits.mjs')};
const api = createApiCredits({ stateDir: ${JSON.stringify(dir)}, root: ${JSON.stringify(root)}, now: () => ${NOW},
  testKey: 'k'.repeat(30), levelCheck: async () => null, readIdList: () => ['abcdef1234'], transport: async () => process.exit(9) });
await api.${call};`;

test('a crash between reserve and record, and between batch create and the id write, keeps the whole reservation', async () => {
  for (const [call, kind] of [[`send({ workload: 'router-judge', paths: [], body: ${JSON.stringify(body())} })`, 'sync'], [`createBatch({ workload: 'router-judge', paths: [], requests: [{ custom_id: 'a', params: ${JSON.stringify(body())} }] })`, 'batch']]) {
    const dir = fresh('crash');
    const run = await node(crashSource(dir, rootWithReview(), call));
    assert.equal(run.code, 9, run.out);
    const s = stateOf(dir);
    assert.equal(s.open.length, 1);
    assert.equal(s.open[0].kind, kind);
    assert.equal(s.open[0].batchId ?? null, null);
    assert.ok(s.open[0].microUsd > 0);
  }
});

const requests = [{ custom_id: 'a', params: body() }, { custom_id: 'b', params: body() }];

test('a batch with an unknown outcome stays reserved and is never sent again blind', async () => {
  const c = client({ transport: () => reply(500, {}) });
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests })).ok, false);
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests })).reason, 'duplicate-batch');
  assert.equal(c.calls.length, 1);
  assert.equal(stateOf(c.stateDir).open.length, 1);
});

test('create, then settle: the id is stored; results are charged at the batch price; unbilled results cost nothing', async () => {
  const lines = [{ custom_id: 'a', result: { type: 'succeeded', message: { usage } } }, { custom_id: 'b', result: { type: 'expired' } }];
  const c = client({ transport: (req) => {
    if (req.method === 'POST') return reply(200, { id: 'msgbatch_01' });
    if (req.path.endsWith('/results')) return reply(200, lines.map((l) => JSON.stringify(l)).join('\n'));
    return reply(200, { processing_status: 'ended' });
  } });
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests })).batchId, 'msgbatch_01');
  assert.equal(stateOf(c.stateDir).open[0].batchId, 'msgbatch_01');
  const out = await c.api.settle();
  assert.equal(out.settled, 1, JSON.stringify(out));
  assert.equal(stateOf(c.stateDir).rows[0].microUsd, (100 * 2 + 200 * 10) / 2);
});

test('settle keeps a batch that has not ended or lacks a result; an orphan is reported and can be charged in full', async () => {
  const c = client({ transport: (req) => (req.method === 'POST' ? reply(200, { id: 'msgbatch_02' }) : req.path.endsWith('/results') ? reply(200, JSON.stringify({ custom_id: 'a', result: { type: 'succeeded', message: { usage } } })) : reply(200, { processing_status: 'ended' })) });
  await c.api.createBatch({ workload: 'router-judge', requests });
  assert.equal((await c.api.settle()).settled, 0);
  assert.equal(stateOf(c.stateDir).open.length, 1);
  const o = client({ transport: () => reply(502, {}) });
  await o.api.createBatch({ workload: 'router-judge', requests });
  const { orphans } = await o.api.settle();
  assert.equal(orphans.length, 1);
  const full = stateOf(o.stateDir).open[0].microUsd;
  assert.equal(o.api.chargeOrphan(orphans[0].id).ok, true);
  assert.equal(stateOf(o.stateDir).rows[0].microUsd, full);
});

test('settle lists the batches and settles an orphan only on one matching candidate; an old sync reservation is reported', async () => {
  const lines = requests.map((r) => JSON.stringify({ custom_id: r.custom_id, result: { type: 'succeeded', message: { usage } } })).join('\n');
  const listed = (ids) => ({ data: ids.map((id) => ({ id, created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } })) });
  for (const [ids, settled] of [[['msgbatch_found'], 1], [['msgbatch_a', 'msgbatch_b'], 0], [[], 0]]) {
    const clock = { at: NOW };
    const c = client({ now: () => clock.at, transport: (req) => {
      if (req.method === 'POST') return reply(502, {});
      if (req.path.includes('?limit=')) return reply(200, listed(ids));
      return req.path.endsWith('/results') ? reply(200, lines) : reply(200, { processing_status: 'ended' });
    } });
    await c.api.createBatch({ workload: 'router-judge', requests });
    clock.at = NOW + 20 * 60_000;
    const out = await c.api.settle();
    assert.equal(out.settled, settled, JSON.stringify(out));
    if (settled) assert.equal(stateOf(c.stateDir).rows[0].batchId, 'msgbatch_found');
    else assert.deepEqual(out.orphans[0].candidates, ids);
  }
  const old = client();
  reserve(stateFile(old.stateDir, 'B'), { pool: 'B', microUsd: 1000, kind: 'sync' }, { now: NOW - 3_600_000 });
  assert.equal((await old.api.settle()).stuck.length, 1);
});

test('a typed batch id whose results hold other requests too books nothing', async () => {
  const lines = ['a', 'b', 'c'].map((id) => JSON.stringify({ custom_id: id, result: { type: 'succeeded', message: { usage } } })).join('\n');
  // The batch fits by time and count, so the check that stops it is the results one.
  const ended = { processing_status: 'ended', created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } };
  const c = client({ transport: (req) => (req.method === 'POST' ? reply(500, {}) : req.path.endsWith('/results') ? reply(200, lines) : reply(200, ended)) });
  await c.api.createBatch({ workload: 'router-judge', requests });
  assert.equal(c.api.attach(stateOf(c.stateDir).open[0].id, 'msgbatch_typed').ok, true);
  const out = await c.api.settle();
  assert.deepEqual([out.settled, out.misfit.length], [0, 0], 'the batch fits: only the results check stops the booking');
  assert.equal(stateOf(c.stateDir).open.length, 1);
});

test('attach refuses a batch id that either pool already holds', async () => {
  const c = client({ transport: () => reply(500, {}) });
  await c.api.createBatch({ workload: 'router-judge', requests });
  await c.api.createBatch({ workload: 'app-reviewer', requests });
  assert.equal(c.api.attach(stateOf(c.stateDir, 'B').open[0].id, 'msgbatch_one').ok, true);
  assert.equal(c.api.attach(stateOf(c.stateDir, 'A').open[0].id, 'msgbatch_one').reason, 'batch-held');
  assert.equal(stateOf(c.stateDir, 'A').open[0].batchId ?? null, null);
});

test('the CLI charge and attach verbs work on the ledger of their own home', () => {
  const home = fresh('home');
  const dir = path.join(home, '.claude', 'state');
  mkdirSync(dir, { recursive: true });
  const held = reserve(stateFile(dir, 'B'), { pool: 'B', microUsd: 1000, kind: 'batch', models: { a: MODEL } }, { now: NOW });
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(HERE, 'api-credits.mjs'), ...args], { env: { ...process.env, USERPROFILE: home, HOME: home }, encoding: 'utf8' }));
  assert.equal(cli('attach', '--id', held.id, '--batch', 'msgbatch_cli').ok, true);
  assert.equal(cli('charge', '--id', held.id).ok, true);
  assert.equal(stateOf(dir).rows.length, 1);
});

test('an injected transport with no stateDir is refused: it would use the real ledger', () => {
  assert.throws(() => createApiCredits({ transport: ok200, testKey: KEY }), /stateDir/);
});

/** A rename that works once (the reservation) and then fails (the write after the API answered). */
const failsAfterReserve = () => {
  let writes = 0;
  return (from, to) => {
    if (writes++) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    renameSync(from, to);
  };
};

test('a ledger fault after a paid reply keeps the reply, warns and leaves the worst-case reservation', async () => {
  const c = client({ rename: failsAfterReserve() });
  const out = await c.api.send({ workload: 'router-judge', body: body() });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.data.usage, usage);
  assert.match(out.ledgerWarning, /ledger write failed/);
  assert.equal(stateOf(c.stateDir).open.length, 1);
  assert.equal(c.calls.length, 1);
});

test('a ledger fault after an unbilled or unknown status keeps the real reason', async () => {
  for (const [status, reason] of [[429, 'api'], [500, 'unknown']]) {
    const c = client({ rename: failsAfterReserve(), transport: () => reply(status, {}) });
    const out = await c.api.send({ workload: 'router-judge', body: body() });
    assert.equal(out.reason, reason, JSON.stringify(out));
    assert.match(out.ledgerWarning, /ledger write failed/);
    assert.equal(stateOf(c.stateDir).open.length, 1);
  }
});

test('a ledger fault after a batch create still returns the batch id and blocks a second create', async () => {
  const rename = failsAfterReserve();
  const c = client({ rename, transport: () => reply(200, { id: 'msgbatch_kept' }) });
  const out = await c.api.createBatch({ workload: 'router-judge', requests });
  assert.equal(out.batchId, 'msgbatch_kept', JSON.stringify(out));
  assert.match(out.ledgerWarning, /ledger write failed/);
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests })).ok, false);
  assert.equal(c.calls.length, 1);
});

test('each scrub filter refuses before any reserve or send', async () => {
  const root = rootWithReview();
  const excluded = ['.claudedocs/a.txt', 'THOUGHTS/b.txt', '.claude/worktrees/x/c.txt', 'scripts\\eval\\review-eval\\gold\\d.json', 'Artifacts/e.txt', 'ok.txt/../.claudedocs/a.txt'];
  for (const rel of ['.claudedocs/a.txt', 'THOUGHTS/b.txt', '.claude/worktrees/x/c.txt', 'scripts/eval/review-eval/gold/d.json', 'scripts\\eval\\review-eval\\gold\\d.json', 'Artifacts/e.txt']) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), 'x');
  }
  writeFileSync(path.join(TMP, 'outside.txt'), 'x');
  const c = client({ root });
  const send = (over) => c.api.send({ workload: 'router-judge', body: body(), ...over });
  for (const p of excluded) {
    const out = await send({ paths: [p] });
    assert.equal(out.detail, 'a declared path is in an excluded tree', `${p}: ${JSON.stringify(out)}`);
  }
  for (const p of ['../outside.txt', path.join(TMP, 'outside.txt'), 'missing.txt']) {
    assert.equal((await send({ paths: [p] })).reason, 'scrub', p);
  }
  const content = (t) => body({ messages: [{ role: 'user', content: t }] });
  const fakeSecrets = [KEY, ['ghp', 'a'.repeat(36)].join('_'), `-----BEGIN ${'PRIVATE'} KEY-----`, `AKIA${'A'.repeat(16)}`, `postgres://u:${'pw'.repeat(4)}@host/db`];
  for (const t of ['see abcdef1234 here', 'page\fabcdef1', ...fakeSecrets]) assert.equal((await send({ body: content(t) })).reason, 'scrub', t);
  assert.equal(c.calls.length, 0);
  assert.equal(existsSync(stateFile(c.stateDir, 'B')), false);
  assert.equal((await send({ paths: ['ok.txt'] })).ok, true);
});

test('a send with no declared paths is refused', async () => {
  const c = client();
  assert.equal((await c.raw.send({ workload: 'router-judge', body: body() })).reason, 'scrub');
  assert.equal((await c.raw.createBatch({ workload: 'router-judge', requests })).reason, 'scrub');
  assert.equal(c.calls.length, 0);
});

test('every id-list error and an unreadable REVIEW.md refuse', async () => {
  const real = client({ readIdList: undefined });
  assert.equal((await real.api.send({ workload: 'router-judge', body: body() })).reason, 'scrub');
  const bare = client({ root: fresh('bare') });
  writeFileSync(path.join(TMP, 'unused'), '');
  assert.equal((await bare.api.send({ workload: 'router-judge', body: body() })).ok, true, 'no paths: nothing for the path filter to check');
  writeFileSync(path.join(bare.api.root, 'p.txt'), 'x');
  assert.equal((await bare.api.send({ workload: 'router-judge', body: body(), paths: ['p.txt'] })).reason, 'scrub');
});

test('live mode refuses a missing, old or drifted Console figure', async () => {
  const c = client({ requireConsole: true });
  const send = () => c.api.send({ workload: 'router-judge', body: body() });
  const file = stateFile(c.stateDir, 'B');
  assert.equal((await send()).reason, 'console');
  setConsole(file, 'B', 0, NOW - 9 * 86_400_000);
  assert.equal((await send()).reason, 'console');
  setConsole(file, 'B', 6, NOW);
  assert.equal((await send()).reason, 'console');
  setConsole(file, 'B', 0, NOW);
  assert.equal((await send()).ok, true);
});

test('nothing exported can send: no transport export, and live settings hand none out', () => {
  assert.deepEqual(Object.keys(seam).sort(), ['WORKLOADS', 'createApiCredits', 'fileLevelCheck', 'liveRequest', 'registryLevelCheck', 'settings'], 'a new export needs a look at who can send');
  assert.equal(settings({ live: true }).transport, undefined);
});

test('the live request puts the key only in x-api-key and follows no redirect', () => {
  const { url, init } = seam.liveRequest({ method: 'POST', path: '/v1/messages', body: '{}', apiKey: KEY });
  assert.equal(init.headers['x-api-key'], KEY);
  assert.equal(init.redirect, 'error');
  assert.ok(!url.includes(KEY) && !String(init.body).includes(KEY));
});

for (const name of ['CCV3_ULTRA_API_KEY', 'CCV3_MAX_API_KEY', 'ccv3_max_api_key']) {
  test(`without live an env holding ${name} is refused`, () => {
    assert.throws(() => createApiCredits({ transport: ok200, stateDir: fresh('s'), env: { [name]: 'x' } }), /may not hold/);
  });
}

test('without live a test key that is a real pool key of this process is refused', () => {
  const was = process.env.CCV3_MAX_API_KEY;
  process.env.CCV3_MAX_API_KEY = KEY;
  try { assert.throws(() => createApiCredits({ transport: ok200, stateDir: fresh('s'), testKey: KEY }), /may not be a pool key/); } finally {
    if (was === undefined) delete process.env.CCV3_MAX_API_KEY; else process.env.CCV3_MAX_API_KEY = was;
  }
});

test('the caller ratchet passes on this repo and fails on a new caller', () => {
  assert.deepEqual(scanCallers(REPO).added, []);
  const repo = fresh('callers');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  git('init', '-q');
  mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  for (const [i, text] of ['CCV3_ULTRA_API_KEY', 'CCV3_MAX_API_KEY', 'x-api-key', 'https://api.anthropic.com/v1'].entries()) writeFileSync(path.join(repo, 'scripts', `c${i}.mjs`), `// ${text}\n`);
  writeFileSync(path.join(repo, 'scripts', 'doc.md'), 'x-api-key\n');
  git('add', '-A');
  assert.deepEqual(scanCallers(repo).added, ['scripts/c0.mjs', 'scripts/c1.mjs', 'scripts/c2.mjs', 'scripts/c3.mjs']);
});

test('the ratchet flags a file that builds a request with liveRequest, also a baseline caller and the rest of the seam', () => {
  const repo = fresh('request');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  git('init', '-q');
  const own = ['scripts/lib/api-credits.mjs', 'scripts/lib/api-credits.test.mjs', 'scripts/lib/api-credits-callers.mjs'];
  const others = ['scripts/lib/api-ledger.mjs', 'scripts/new.mjs', 'scripts/rules/rule-router-probe.mjs'];
  for (const f of [...own, ...others]) {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), "import { liveRequest } from './api-credits.mjs';\n");
  }
  git('add', '-A');
  assert.deepEqual(scanCallers(repo).added, others);
});

test('cost-reconcile reads the pool ledgers: month to date, warn at 80 percent, fail at 90, fail on a broken file', async () => {
  const { apiSection } = await import('../measurement/cost-reconcile-lib.mjs');
  const dir = fresh('recon');
  const none = apiSection(dir, NOW);
  assert.deepEqual([none.lines, none.findings.map((f) => [f.pool, f.level, f.code])], [[], [['A', 'warn', 'api-unconfigured'], ['B', 'warn', 'api-unconfigured']]]);
  assert.deepEqual(apiSection(dir, NOW, { explicit: true }).findings.map((f) => [f.pool, f.level]), [['A', 'fail'], ['B', 'fail']]);
  writeFileSync(stateFile(dir, 'A'), JSON.stringify({ version: 1, rows: [], open: [], console: null }));
  assert.deepEqual(apiSection(dir, NOW).findings.filter((f) => f.pool === 'A').map((f) => [f.level, f.code]), [['fail', 'api-ledger']]);
  const fill = (pool, times, microUsd) => { for (let i = 0; i < times; i++) reserve(stateFile(dir, pool), { pool, microUsd, kind: 'sync' }, { now: NOW }); };
  fill('A', 16, 10_000_000);
  fill('B', 18, 5_000_000);
  setConsole(stateFile(dir, 'A'), 'A', 0, NOW);
  setConsole(stateFile(dir, 'B'), 'B', 0, NOW);
  const { lines, findings } = apiSection(dir, NOW);
  assert.deepEqual(lines.map((l) => [l.pool, l.spentUsd, l.reservedUsd, l.capUsd]), [['A', 0, 160, 200], ['B', 0, 90, 100]]);
  assert.deepEqual(findings.map((f) => [f.pool, f.level]), [['A', 'warn'], ['B', 'fail']]);
  assert.deepEqual(apiSection(dir, NOW + 9 * 86_400_000).findings.filter((f) => f.code === 'api-console').map((f) => f.level), ['fail', 'fail']);
  writeFileSync(stateFile(dir, 'A'), '{');
  assert.equal(apiSection(dir, NOW).findings[0].level, 'fail');
});

// ---------- T3 red-team rows on PR 1034 (seat ruling 2026-12-11) ----------

const WIN = process.platform === 'win32';
const KEY_VARS = ['CCV3_ULTRA_API_KEY', 'CCV3_MAX_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/** Runs fn with only the given key variables set, and restores the real ones. */
async function withEnv(values, fn) {
  const saved = Object.fromEntries(KEY_VARS.map((k) => [k, process.env[k]]));
  for (const k of KEY_VARS) delete process.env[k];
  Object.assign(process.env, values);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test('F1: a live client takes the pool keys out of process.env', async () => {
  await withEnv({ CCV3_ULTRA_API_KEY: KEY, CCV3_MAX_API_KEY: KEY }, () => {
    createApiCredits({ live: true });
    assert.equal(process.env.CCV3_ULTRA_API_KEY, undefined);
    assert.equal(process.env.CCV3_MAX_API_KEY, undefined);
  });
});

for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) {
  test(`F1: live mode refuses to start when ${name} is set`, async () => {
    await withEnv({ [name]: 'x' }, () => assert.throws(() => createApiCredits({ live: true }), new RegExp(name)));
  });
}

test('F2: a key name in a Claude settings file or a PowerShell profile refuses', () => {
  const places = ['.claude/settings.json', '.claude/settings.local.json', 'Documents/PowerShell/Microsoft.PowerShell_profile.ps1', 'Documents/PowerShell/profile.ps1',
    'Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1', 'OneDrive/Documents/PowerShell/profile.ps1', 'continuous-claude/.claude/settings.local.json'];
  const clean = fresh('home');
  assert.equal(seam.fileLevelCheck({ home: clean, root: path.join(clean, 'continuous-claude'), programFiles: clean, windowsDir: clean }), null);
  for (const rel of places) {
    const home = fresh('home');
    mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    writeFileSync(path.join(home, rel), '{"env":{"ccv3_max_api_key":"x"}}');
    assert.match(seam.fileLevelCheck({ home, root: path.join(home, 'continuous-claude'), programFiles: home, windowsDir: home }) ?? '', /names a pool key/, rel);
  }
  const blocked = fresh('home');
  mkdirSync(path.join(blocked, '.claude', 'settings.json'), { recursive: true });
  assert.match(seam.fileLevelCheck({ home: blocked, root: blocked, programFiles: blocked, windowsDir: blocked }) ?? '', /cannot be read/);
});

test('F3: reg.exe comes from a fixed path, never from SystemRoot', async () => {
  const seen = [];
  const spawnHidden = (cmd) => { seen.push(cmd); const child = new EventEmitter(); child.kill = () => {}; setImmediate(() => child.emit('exit', 1)); return child; };
  await registryLevelCheck({ spawnHidden, platform: 'win32', env: { SystemRoot: 'D:\\evil' } })();
  assert.deepEqual([...new Set(seen)], ['C:\\Windows\\System32\\reg.exe']);
});

test('E2E 4: the real reg.exe sees a real User value (throwaway name)', { skip: !WIN }, async () => {
  const name = `CCV3_TEST_THROWAWAY_${process.pid}`;
  const reg = (...a) => execFileSync('C:\\Windows\\System32\\reg.exe', a, { stdio: 'ignore', windowsHide: true });
  assert.equal(await registryLevelCheck({ names: [name] })(), null);
  reg('add', 'HKCU\\Environment', '/v', name, '/d', 'x', '/f');
  try { assert.match(await registryLevelCheck({ names: [name] })(), new RegExp(`${name} is set at User level`)); } finally {
    reg('delete', 'HKCU\\Environment', '/v', name, '/f');
  }
});

test('E2E 4: a real junction into an excluded tree or out of the root is refused', async () => {
  const root = rootWithReview();
  const out = fresh('elsewhere');
  mkdirSync(path.join(root, '.claudedocs'));
  writeFileSync(path.join(root, '.claudedocs', 'n.txt'), 'x');
  writeFileSync(path.join(out, 'n.txt'), 'x');
  symlinkSync(path.join(root, '.claudedocs'), path.join(root, 'notes'), 'junction');
  symlinkSync(out, path.join(root, 'away'), 'junction');
  const c = client({ root });
  try {
    for (const p of ['notes/n.txt', 'away/n.txt']) assert.equal((await c.api.send({ workload: 'router-judge', body: body(), paths: [p] })).reason, 'scrub', p);
    assert.equal(c.calls.length, 0);
  } finally { unlinkSync(path.join(root, 'notes')); unlinkSync(path.join(root, 'away')); }
});

test('F14: the reply carries the org id of the response headers, with the key masked', async () => {
  const c = client({ transport: () => ({ ...ok200(), headers: { 'anthropic-organization-id': `org_1${KEY}` } }) });
  const out = await c.api.send({ workload: 'router-judge', body: body() });
  assert.equal(out.orgId, 'org_1[key]', JSON.stringify(out));
});

test('F14: a period starts at 00:00 UTC on the anchor day', () => {
  assert.equal(periodOf(Date.parse('2026-12-31T23:59:59Z'), 1), '2026-12');
  assert.equal(periodOf(Date.parse('2027-01-01T00:00:00Z'), 1), '2027-01');
  assert.equal(periodOf(Date.parse('2027-01-14T23:59:59Z'), 15), '2026-12');
});

test('F11: a Console figure of an earlier period, or from the future, does not authorize a send', () => {
  const state = { rows: [{ at: '2027-01-20T00:00:00Z', settledAt: '2027-01-20T00:00:00Z', microUsd: 10_000_000 }], open: [] };
  const check = (at, now) => ledger.consoleProblem({ ...state, console: { usd: 10, at } }, Date.parse(now), 1);
  assert.equal(check('2027-01-28T00:00:00Z', '2027-01-29T00:00:00Z'), null);
  assert.match(check('2027-01-28T00:00:00Z', '2027-02-02T00:00:00Z') ?? '', /earlier period/);
  assert.match(check('2027-01-28T00:00:00Z', '2027-01-27T00:00:00Z') ?? '', /future/);
});

test('F12: a cache-write count that cannot be read books the reservation, and the ledger stays readable', async () => {
  for (const short of [1000, -1, 'x', 0.5]) {
    const c = client({ transport: () => reply(200, { id: 'm', usage: { ...usage, cache_creation: { ephemeral_5m_input_tokens: short } } }) });
    assert.equal((await c.api.send({ workload: 'router-judge', body: body() })).ok, true);
    const s = stateOf(c.stateDir);
    assert.equal(s.rows[0].status, 'unknown', String(short));
  }
});

test('F12: record refuses an amount that is not whole micro-dollars', () => {
  const file = stateFile(fresh('money'), 'B');
  const { id } = reserve(file, { pool: 'B', microUsd: 1000, kind: 'sync' }, { now: NOW });
  for (const microUsd of [Number.NaN, -1, 1.5, 'x']) assert.throws(() => ledger.record(file, id, { microUsd, status: 'actual' }, { now: NOW }), /whole/, String(microUsd));
  assert.equal(readState(file).open.length, 1);
});

test('F17: the checks read the bytes that are sent, not the live object', async () => {
  const c = client();
  const content = Object.assign([{ type: 'text', text: 'ok' }], { toJSON: () => [{ type: 'image', source: {} }] });
  const out = await c.api.send({ workload: 'router-judge', body: body({ messages: [{ role: 'user', content }] }) });
  assert.equal(out.reason, 'body', JSON.stringify(out));
  assert.equal(c.calls.length, 0);
});

test('F16: hidden or wide characters, other token shapes and secret files are refused', async () => {
  const root = rootWithReview();
  const files = ['.env', 'app/.env.local', 'a/.credentials.json', 'docs/self-improvement/audits/x.md', '.sync-quarantine/t/x.md'];
  for (const rel of files) { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), 'x'); }
  const c = client({ root, readIdList: () => ['abcdef1234'] });
  const send = (over) => c.api.send({ workload: 'router-judge', body: body(), ...over });
  for (const p of files) assert.equal((await send({ paths: [p] })).reason, 'scrub', p);
  const wide = [...'abcdef1234'].map((ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).join('');
  const tail = 'q7'.repeat(20);
  const texts = ['abc\u200bdef1234', wide, `sk-ant-\u200b${'a1'.repeat(12)}`, ['ntn', tail].join('_'), ['sk', 'live', tail].join('_'), ['xai', tail].join('-'), ['lin', 'api', tail].join('_'), ['sntrys', tail].join('_')];
  for (const t of texts) assert.equal((await send({ body: body({ messages: [{ role: 'user', content: t }] }) })).reason, 'scrub', JSON.stringify(t));
  assert.equal(c.calls.length, 0);
});

const repoWith = (files) => {
  const repo = fresh('ratchet');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { stdio: 'ignore' });
  git('init', '-q');
  for (const [rel, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); writeFileSync(path.join(repo, rel), text); }
  git('add', '-A');
  return repo;
};

test('F5: the ratchet sees the SDK, ANTHROPIC_API_KEY and a ledger import', () => {
  const repo = repoWith({
    'scripts/a.mjs': "import Anthropic from '@anthropic-ai/sdk';\n", 'scripts/b.py': 'import anthropic\n', 'scripts/c.py': '    from anthropic import Anthropic\n',
    'scripts/d.mjs': 'const k = process.env.ANTHROPIC_API_KEY;\n', 'scripts/e.mjs': "import { POOLS } from './lib/api-ledger.mjs';\nprocess.env[POOLS.B.keyName];\n",
  });
  assert.deepEqual(scanCallers(repo).added, ['scripts/a.mjs', 'scripts/b.py', 'scripts/c.py', 'scripts/d.mjs', 'scripts/e.mjs']);
});

test('F5: a baseline file cannot add a pool key name', () => {
  const repo = repoWith({ 'opc/scripts/core/rlm_client.py': 'api_key = os.environ.get("CCV3_ULTRA_API_KEY")\n' });
  assert.deepEqual(scanCallers(repo).added, ['opc/scripts/core/rlm_client.py']);
});

test('F6: the ratchet refuses an injected seam outside a test file', () => {
  const use = (option) => `createApiCredits({ ${option} });\n`;
  const repo = repoWith({ 'scripts/a.mjs': use('transport: t'), 'scripts/b.mjs': use('testKey: k'), 'scripts/c.mjs': use('levelCheck'), 'scripts/d.mjs': use('live: true'), 'scripts/e.test.mjs': use('transport: t') });
  assert.deepEqual(scanCallers(repo).added, ['scripts/a.mjs', 'scripts/b.mjs', 'scripts/c.mjs']);
});

const MIN = 60_000;
const lineOf = (id) => JSON.stringify({ custom_id: id, result: { type: 'succeeded', message: { usage } } });

/** A client whose batch create ends unknown, and whose org list and results are given. `clock.at` moves its time. */
function orphanClient({ listed = ['msgbatch_found'], resultIds = ['a', 'b'], hasMore = false, ...over } = {}) {
  const clock = { at: NOW };
  const c = client({ now: () => clock.at, ...over, transport: (req) => {
    if (req.method === 'POST') return reply(502, {});
    if (req.path.includes('?limit=')) return reply(200, { has_more: hasMore, data: listed.map((id) => ({ id, created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } })) });
    return req.path.endsWith('/results') ? reply(200, resultIds.map(lineOf).join('\n')) : reply(200, { processing_status: 'ended' });
  } });
  return { ...c, clock };
}

test('F8: an in-flight reservation is never matched', async () => {
  const c = orphanClient();
  await c.api.createBatch({ workload: 'router-judge', requests });
  c.clock.at = NOW + 5 * MIN;
  assert.equal((await c.api.settle()).settled, 0);
  c.clock.at = NOW + 20 * MIN;
  assert.equal((await c.api.settle()).settled, 1);
});

test('F8: a second batch that shares a custom_id, more list pages or other result ids stop the match', async () => {
  const shared = orphanClient();
  await shared.api.createBatch({ workload: 'router-judge', requests });
  await shared.api.createBatch({ workload: 'router-judge', requests: [{ custom_id: 'a2', params: body() }, { custom_id: 'b', params: body() }] });
  for (const c of [shared, orphanClient({ hasMore: true }), orphanClient({ resultIds: ['a', 'b', 'z'] })]) {
    if (c !== shared) await c.api.createBatch({ workload: 'router-judge', requests });
    c.clock.at = NOW + 20 * MIN;
    const out = await c.api.settle();
    assert.equal(out.settled, 0, JSON.stringify(out));
    assert.equal(stateOf(c.stateDir).rows.length, 0);
  }
});

test('F9: a settle that cannot be written is not counted', async () => {
  let fail = false;
  const c = client({ rename: (a, b) => { if (fail) throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); renameSync(a, b); }, transport: (req) => {
    if (req.method === 'POST') return reply(200, { id: 'msgbatch_09' });
    return req.path.endsWith('/results') ? reply(200, ['a', 'b'].map(lineOf).join('\n')) : reply(200, { processing_status: 'ended' });
  } });
  await c.api.createBatch({ workload: 'router-judge', requests });
  fail = true;
  const out = await c.api.settle();
  assert.notEqual(out.settled, 1, JSON.stringify(out));
});

test('E2E 2: a reader with no share-delete makes the write fail: refusal, ledger unchanged', { skip: !WIN }, async () => {
  const c = client();
  await c.api.send({ workload: 'router-judge', body: body() });
  const file = stateFile(c.stateDir, 'B');
  const before = readFileSync(file, 'utf8');
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f=[IO.File]::Open('${file}','Open','Read','Read'); 'held'; $null=[Console]::In.ReadLine(); $f.Close()`], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  try {
    await new Promise((resolve, reject) => { holder.stdout.on('data', (d) => { if (String(d).includes('held')) resolve(); }); holder.on('close', () => reject(new Error('the holder ended early'))); });
    assert.equal((await c.api.send({ workload: 'router-judge', body: body() })).reason, 'ledger');
    assert.equal(c.calls.length, 1);
    assert.equal(readFileSync(file, 'utf8'), before);
  } finally { holder.stdin.end('\n'); }
});

test('E2E 3: a crash after the batch id arrives and before it is written is recovered by settle', async () => {
  const dir = fresh('afterid');
  const run = await node(`import { renameSync } from 'node:fs';
import { createApiCredits } from ${mod('api-credits.mjs')};
let writes = 0;
const api = createApiCredits({ stateDir: ${JSON.stringify(dir)}, root: ${JSON.stringify(rootWithReview())}, now: () => ${NOW},
  testKey: 'k'.repeat(30), levelCheck: async () => null, readIdList: () => ['abcdef1234'],
  rename: (a, b) => { if (writes++) process.exit(9); renameSync(a, b); }, transport: async () => ({ status: 200, text: '{"id":"msgbatch_x"}' }) });
await api.createBatch({ workload: 'router-judge', paths: [], requests: ${JSON.stringify(requests)} });`);
  assert.equal(run.code, 9, run.out);
  assert.equal(stateOf(dir).open[0].batchId ?? null, null);
  // The dead process left its lock: a lock with no live owner is taken over once it is old.
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${stateFile(dir, 'B')}.lock`, old, old);
  const c = orphanClient({ listed: ['msgbatch_x'], stateDir: dir });
  c.clock.at = NOW + 20 * MIN;
  const out = await c.api.settle();
  assert.equal(out.settled, 1, JSON.stringify(out));
  assert.equal(stateOf(dir).rows[0].batchId, 'msgbatch_x');
});

// ---------- F13: the Dave-only correction of an unknown row (seat ruling: step cli-skip, own key, row hash as head) ----------

/** A ledger with one unknown row of $4.40, and a temp decision store. */
async function unknownRow(fn) {
  const store = path.join(fresh('decisions'), 'decisions.json');
  const was = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = store;
  try {
    const stateDir = fresh('correct');
    const file = stateFile(stateDir, 'B');
    const { id } = reserve(file, { pool: 'B', microUsd: 4_400_000, kind: 'sync' }, { now: NOW });
    ledger.record(file, id, { status: 'unknown' }, { now: NOW });
    const { correct } = await import('./api-correct.mjs');
    const decisions = await import('../github/lib/decisions.mjs');
    await fn({ stateDir, file, id, decisions, run: (usd) => correct({ stateDir, id, usd, now: NOW }) });
  } finally {
    if (was === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = was;
  }
}
const offers = (decisions) => decisions.offerList();
const tap = (decisions, offer, label) => decisions.decisionRecord({ step: offer.step, key: offer.key, head: offer.head, label });

test('F13: without a tap the row stays and the question is offered; one tap corrects it once and writes an audit line', async () => {
  await unknownRow(async ({ stateDir, file, decisions, run }) => {
    const first = run(0.1);
    assert.equal(first.reason, 'needs-tap', JSON.stringify(first));
    assert.equal(first.ask.options[0].label, 'Set the row to $0.10');
    assert.equal(readState(file).rows[0].microUsd, 4_400_000);
    const [offer] = offers(decisions);
    assert.equal(offer.step, 'cli-skip');
    assert.match(offer.key, /@api-credits!correct:B:.+:100000$/);
    assert.equal(tap(decisions, offer, 'Set the row to $0.10').ok, true);
    assert.equal(run(0.1).ok, true);
    assert.deepEqual([readState(file).rows[0].microUsd, readState(file).rows[0].status], [100_000, 'corrected']);
    const audit = readFileSync(path.join(stateDir, 'api-credits-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual([audit.length, audit[0].fromMicroUsd, audit[0].toMicroUsd, audit.map((l) => l.result)], [2, 4_400_000, 100_000, ['intent', 'done']]);
    assert.equal(run(0.1).reason, 'no-unknown-row');
  });
});

test('F13: a tap for one amount does not set another, and Keep leaves the row', async () => {
  await unknownRow(async ({ file, decisions, run }) => {
    run(0.1);
    tap(decisions, offers(decisions)[0], 'Set the row to $0.10');
    assert.equal(run(0.2).reason, 'needs-tap');
    tap(decisions, offers(decisions).find((o) => o.key.endsWith(':200000')), 'Keep the row');
    assert.equal(run(0.2).reason, 'declined');
    assert.equal(readState(file).rows[0].microUsd, 4_400_000);
  });
});

test('F13: a correct tap is no flag skip, no cap lift and no run 2, and those taps are no correct', async () => {
  const { hasRun2Tap, run2Key } = await import('../github/lib/cli-run2.mjs');
  await unknownRow(async ({ decisions, run }) => {
    run(0.1);
    const offer = offers(decisions)[0];
    tap(decisions, offer, 'Set the row to $0.10');
    const head = offer.head;
    const branchKey = decisions.decisionKey({ branch: 'api-credits' });
    assert.equal(decisions.decisionRead({ step: 'cli-skip', key: branchKey, head }), null);
    assert.equal(hasRun2Tap({ branch: 'api-credits', head }), false);
    assert.ok(!offer.key.startsWith(branchKey + '!cap') && offer.key !== run2Key({ branch: 'api-credits' }));
  });
  await unknownRow(async ({ decisions, run }) => {
    run(0.1);
    const head = offers(decisions)[0].head;
    const branchKey = decisions.decisionKey({ branch: 'api-credits' });
    for (const key of [branchKey, branchKey + '!run2', branchKey + '!cap:x']) {
      decisions.offerWrite({ step: 'cli-skip', key, head, spec: { header: 'H', question: 'Q?', options: [{ label: 'Set the row to $0.10' }, { label: 'No' }] } });
      decisions.decisionRecord({ step: 'cli-skip', key, head, label: 'Set the row to $0.10' });
    }
    assert.equal(run(0.1).reason, 'needs-tap');
  });
});

test('F13: the CLI refuses a moved decision store', () => {
  const cli = path.join(HERE, 'api-credits.mjs');
  let out = '';
  try { execFileSync(process.execPath, [cli, 'correct', '--id', 'x', '--usd', '1'], { env: { ...process.env, CCV3_DECISIONS_FILE: path.join(TMP, 'd.json') }, stdio: 'pipe' }); } catch (err) { out = String(err.stderr); }
  assert.match(out, /decision store may not be moved/);
});

// ---------- pre-slot review rows (aegis and critic on 506cc15d) ----------

test('R1: live mode refuses a moved home folder', async () => {
  const was = process.env.USERPROFILE;
  await withEnv({}, () => {
    process.env.USERPROFILE = fresh('moved');
    process.env.HOME = process.env.USERPROFILE;
    try { assert.throws(() => createApiCredits({ live: true }), /home folder/); } finally {
      if (was === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = was;
      delete process.env.HOME;
    }
  });
});

test('R2: a refused live start still takes the pool keys out of process.env', async () => {
  await withEnv({ CCV3_MAX_API_KEY: KEY, ANTHROPIC_API_KEY: 'x' }, () => {
    assert.throws(() => createApiCredits({ live: true }), /ANTHROPIC_API_KEY/);
    assert.equal(process.env.CCV3_MAX_API_KEY, undefined);
  });
});

test('R3: a UTF-16 profile and a shell profile that name a pool key refuse', () => {
  for (const [rel, encode] of [['Documents/PowerShell/profile.ps1', (t) => Buffer.from('﻿' + t, 'utf16le')], ['.bashrc', (t) => Buffer.from(t)], ['.bash_profile', (t) => Buffer.from(t)], ['Documents/WindowsPowerShell/Microsoft.VSCode_profile.ps1', (t) => Buffer.from(t)]]) {
    const home = fresh('enc');
    mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    writeFileSync(path.join(home, rel), encode('CCV3_MAX_API_KEY=x'));
    assert.match(seam.fileLevelCheck({ home, root: home, programFiles: home, windowsDir: home }) ?? '', /names a pool key/, rel);
  }
});

test('R4: a batch id is set once', () => {
  const file = stateFile(fresh('attach'), 'B');
  const { id } = reserve(file, { pool: 'B', microUsd: 1000, kind: 'batch', models: { a: MODEL } }, { now: NOW });
  assert.equal(ledger.setBatchId(file, id, 'msgbatch_one').ok, true);
  assert.equal(ledger.setBatchId(file, id, 'msgbatch_two').ok, false);
  assert.equal(readState(file).open[0].batchId, 'msgbatch_one');
});

test('R5: the console verb refuses an amount that is not a plain number', () => {
  const home = fresh('amount');
  for (const usd of ['', ' ', '1e3', 'x']) {
    assert.throws(() => execFileSync(process.execPath, [path.join(HERE, 'api-credits.mjs'), 'console', '--pool', 'B', '--usd', usd], { env: { ...process.env, USERPROFILE: home, HOME: home }, stdio: 'pipe' }), undefined, JSON.stringify(usd));
  }
  assert.equal(existsSync(stateFile(path.join(home, '.claude', 'state'), 'B')), false);
});

test('F13: a declined question can be asked again; a failed write leaves a failed audit line', async () => {
  await unknownRow(async ({ decisions, run }) => {
    run(0.1);
    tap(decisions, offers(decisions)[0], 'Keep the row');
    assert.equal(run(0.1).reason, 'declined');
    assert.equal(run(0.1).reason, 'needs-tap');
  });
  await unknownRow(async ({ stateDir, id, file, decisions }) => {
    const { correct } = await import('./api-correct.mjs');
    const run = (io) => correct({ stateDir, id, usd: 0.1, now: NOW, io });
    run();
    tap(decisions, offers(decisions)[0], 'Set the row to $0.10');
    assert.throws(() => run({ rename: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } }), /ledger write failed/);
    assert.equal(readState(file).rows[0].status, 'unknown');
    const lines = readFileSync(path.join(stateDir, 'api-credits-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).result);
    assert.deepEqual(lines, ['intent', 'failed']);
  });
});

test('R6: a script that only removes ANTHROPIC_API_KEY passes the ratchet; one that reads it does not', () => {
  const repo = repoWith({
    'scripts/a.ps1': 'Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue\n', 'scripts/b.mjs': 'delete env.ANTHROPIC_API_KEY;\n',
    'scripts/c.sh': 'unset ANTHROPIC_API_KEY\n', 'scripts/d.bat': 'set "ANTHROPIC_API_KEY="\r\n', 'scripts/e.py': 'env.pop("ANTHROPIC_API_KEY", None)\n',
    'scripts/f.test.mjs': 'process.env.ANTHROPIC_API_KEY = "x";\n', 'scripts/g.mjs': 'const k = process.env.ANTHROPIC_API_KEY;\n',
    'scripts/h.mjs': 'const isLiveRequest = true;\n', 'scripts/i.mjs': 'delete env.ANTHROPIC_API_KEY; send(process.env.ANTHROPIC_API_KEY);\n',
  });
  assert.deepEqual(scanCallers(repo).added, ['scripts/f.test.mjs', 'scripts/g.mjs', 'scripts/i.mjs']);
});

test('R7: a test file is not exempt from the SDK rule; it is exempt from the seam rule only', () => {
  const repo = repoWith({ 'scripts/x.test.mjs': "import Anthropic from '@anthropic-ai/sdk';\n", 'scripts/y.test.mjs': 'createApiCredits({ transport: t });\n' });
  assert.deepEqual(scanCallers(repo).added, ['scripts/x.test.mjs']);
});

test('R8: a batch id that the ledger refuses gives a warning with the batch id', async () => {
  const c = client({ transport: () => {
    const file = stateFile(c.stateDir, 'B');
    ledger.setBatchId(file, readState(file).open[0].id, 'msgbatch_wrong');
    return reply(200, { id: 'msgbatch_right' });
  } });
  const out = await c.api.createBatch({ workload: 'router-judge', requests });
  assert.equal(out.batchId, 'msgbatch_right', JSON.stringify(out));
  assert.match(out.ledgerWarning ?? '', /refused/);
});

// ---------- the Dave-only Console figure (Dave's tap, 2026-12-11 08:14) ----------

/** Runs fn with an unknown-row ledger and the console tap of the same temp store. */
const consoleCase = (fn) => unknownRow(async (c) => {
  const { storeConsole } = await import('./api-correct.mjs');
  await fn({ ...c, store: (usd, io) => storeConsole({ stateDir: c.stateDir, pool: 'B', usd, io }) });
});

test('C1: without a tap no figure is stored; one tap stores it once and writes an audit line', async () => {
  await consoleCase(async ({ stateDir, file, decisions, store }) => {
    const first = store(4.4);
    assert.equal(first.reason, 'needs-tap', JSON.stringify(first));
    assert.equal(first.ask.options[0].label, 'Store $4.40 for pool B');
    assert.equal(readState(file).console, null);
    const [offer] = offers(decisions);
    assert.match(offer.key, /@api-credits!console:B:4400000$/);
    tap(decisions, offer, 'Store $4.40 for pool B');
    assert.equal(store(4.4).ok, true);
    assert.equal(readState(file).console.usd, 4.4);
    assert.equal(store(4.4).reason, 'needs-tap', 'the tap is used once');
    const lines = readFileSync(path.join(stateDir, 'api-credits-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.what, l.result, l.toUsd]), [['console', 'intent', 4.4], ['console', 'done', 4.4]]);
  });
});

test('C2: a tap for one amount stores no other, Keep stores nothing, a bad amount or pool asks nothing', async () => {
  await consoleCase(async ({ file, stateDir, decisions, store }) => {
    store(1);
    tap(decisions, offers(decisions)[0], 'Store $1.00 for pool B');
    assert.equal(store(2).reason, 'needs-tap');
    tap(decisions, offers(decisions).find((o) => o.key.endsWith(':2000000')), 'Keep the figure');
    assert.equal(store(2).reason, 'declined');
    assert.equal(readState(file).console, null);
    const { storeConsole } = await import('./api-correct.mjs');
    const open = offers(decisions).length;
    for (const [pool, usd] of [['C', 1], ['B', Number.NaN], ['B', -1]]) assert.equal(storeConsole({ stateDir, pool, usd }).ok, false);
    assert.equal(offers(decisions).length, open);
  });
});

test('C3: a console tap is no correct, flag skip, cap lift or run 2, and none of those is a console tap', async () => {
  const { hasRun2Tap, run2Key } = await import('../github/lib/cli-run2.mjs');
  await consoleCase(async ({ file, decisions, store, run }) => {
    store(0.1);
    const offer = offers(decisions)[0];
    tap(decisions, offer, 'Store $0.10 for pool B');
    const branchKey = decisions.decisionKey({ branch: 'api-credits' });
    assert.equal(decisions.decisionRead({ step: 'cli-skip', key: branchKey, head: offer.head }), null);
    assert.equal(hasRun2Tap({ branch: 'api-credits', head: offer.head }), false);
    assert.ok(!offer.key.startsWith(branchKey + '!cap') && offer.key !== run2Key({ branch: 'api-credits' }));
    assert.equal(run(0.1).reason, 'needs-tap');
    assert.equal(readState(file).rows[0].status, 'unknown');
  });
  await consoleCase(async ({ decisions, store, run }) => {
    run(0.1);
    const correctOffer = offers(decisions)[0];
    tap(decisions, correctOffer, 'Set the row to $0.10');
    store(0.1);
    const { head } = offers(decisions).find((o) => o.key.includes('!console:'));
    const branchKey = decisions.decisionKey({ branch: 'api-credits' });
    for (const key of [branchKey, branchKey + '!run2', branchKey + '!cap:x']) {
      decisions.offerWrite({ step: 'cli-skip', key, head, spec: { header: 'H', question: 'Q?', options: [{ label: 'Store $0.10 for pool B' }, { label: 'No' }] } });
      decisions.decisionRecord({ step: 'cli-skip', key, head, label: 'Store $0.10 for pool B' });
    }
    assert.equal(store(0.1).reason, 'needs-tap');
  });
});

test('C4: the CLI console verb refuses a moved decision store', () => {
  let out = '';
  try { execFileSync(process.execPath, [path.join(HERE, 'api-credits.mjs'), 'console', '--pool', 'B', '--usd', '1'], { env: { ...process.env, USERPROFILE: TMP, HOME: TMP, CCV3_DECISIONS_FILE: path.join(TMP, 'd.json') }, stdio: 'pipe' }); } catch (err) { out = String(err.stderr); }
  assert.match(out, /decision store may not be moved/);
});

// ---------- the 08:25 seat ruling ----------

test('S1: with the store redirected, an import cannot change the ledger of the real account, also through a junction', async () => {
  const real = path.join(userInfo().homedir, '.claude', 'state');
  const link = path.join(fresh('alias'), 'state');
  await unknownRow(async () => {
    const { correct, storeConsole } = await import('./api-correct.mjs');
    const dirs = existsSync(real) ? [real, (symlinkSync(real, link, 'junction'), link)] : [real];
    try {
      for (const stateDir of dirs) {
        assert.equal(storeConsole({ stateDir, pool: 'B', usd: 0 }).reason, 'moved-store', stateDir);
        assert.equal(correct({ stateDir, id: 'no-such-row', usd: 0 }).reason, 'moved-store', stateDir);
      }
    } finally { if (dirs.length > 1) unlinkSync(link); }
  });
});

test('S2: the ratchet flags any import of api-correct.mjs outside its CLI and test file', () => {
  const line = "import { correct } from './api-correct.mjs';\n";
  const repo = repoWith({ 'scripts/lib/api-credits.mjs': line, 'scripts/lib/api-credits.test.mjs': line, 'scripts/lib/other.mjs': line,
    'scripts/x.test.mjs': "const { storeConsole } = await import('../lib/api-correct.mjs');\n" });
  assert.deepEqual(scanCallers(repo).added, ['scripts/lib/other.mjs', 'scripts/x.test.mjs']);
});

test('S3: the stored figure takes the time of the offer, never of the second run', async () => {
  await unknownRow(async ({ stateDir, file, decisions }) => {
    const { storeConsole } = await import('./api-correct.mjs');
    storeConsole({ stateDir, pool: 'B', usd: 1 });
    const [offer] = offers(decisions);
    tap(decisions, offer, 'Store $1.00 for pool B');
    const offered = decisions.offerRead({ step: offer.step, key: offer.key, head: offer.head }).at;
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(storeConsole({ stateDir, pool: 'B', usd: 1 }).ok, true);
    assert.equal(readState(file).console.at, offered);
  });
});

test('S4: a tap from an earlier period stores nothing', async () => {
  await unknownRow(async ({ stateDir, file, decisions }) => {
    const { storeConsole } = await import('./api-correct.mjs');
    storeConsole({ stateDir, pool: 'B', usd: 1 });
    tap(decisions, offers(decisions)[0], 'Store $1.00 for pool B');
    const later = storeConsole({ stateDir, pool: 'B', usd: 1, now: Date.now() + 40 * 86_400_000 });
    assert.equal(later.reason, 'old-period', JSON.stringify(later));
    assert.equal(readState(file).console, null);
    const lines = readFileSync(path.join(stateDir, 'api-credits-audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.what, l.result]), [['console', 'refused: old-period']], 'a spent tap that stores nothing leaves a line');
  });
});

test('I1: the Console figure is written only while the stored figure is still the one that was approved', () => {
  const file = stateFile(fresh('cas'), 'B');
  assert.equal(setConsole(file, 'B', 1, NOW, undefined, { expect: null }).ok, true);
  assert.equal(setConsole(file, 'B', 2, NOW + 1000, undefined, { expect: null }).ok, false, 'a figure is stored now');
  assert.equal(readState(file).console.usd, 1);
  assert.equal(setConsole(file, 'B', 3, NOW + 2000, undefined, { expect: readState(file).console }).ok, true);
  assert.equal(readState(file).console.usd, 3);
});

test('J1: the all-users Windows PowerShell 5.1 profile is read for the pool names', () => {
  const win = fresh('win');
  const dir = path.join(win, 'System32', 'WindowsPowerShell', 'v1.0');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'profile.ps1'), '$env:CCV3_MAX_API_KEY = "x"\n');
  const none = fresh('none');
  assert.match(seam.fileLevelCheck({ home: none, root: none, programFiles: none, windowsDir: win }) ?? '', /names a pool key/);
});

test('R9: a pop that keeps the value counts as a read; del and a null assignment count as a removal', () => {
  const repo = repoWith({
    'scripts/a.py': 'key = os.environ.pop("ANTHROPIC_API_KEY", None)\n', 'scripts/b.py': 'del env["ANTHROPIC_API_KEY"]\n',
    'scripts/c.ps1': '$env:ANTHROPIC_API_KEY = $null\n', 'scripts/d.py': 'os.environ.pop("ANTHROPIC_API_KEY", None)\n',
    // No word boundary: a longer word or a longer value is no removal.
    'scripts/e.sh': 'set_model ANTHROPIC_API_KEY\n', 'scripts/f.ps1': '$env:ANTHROPIC_API_KEY = $nullable\n',
  });
  assert.deepEqual(scanCallers(repo).added, ['scripts/a.py', 'scripts/e.sh', 'scripts/f.ps1']);
});

test('R10: the ledger and correct modules cannot be loaded through require, a template literal or a split import', () => {
  const repo = repoWith({
    'scripts/a.cjs': "const x = require('./api-correct.mjs');\n", 'scripts/b.mjs': 'const x = await import(`./api-correct.mjs`);\n',
    'scripts/c.mjs': "const x = await import(\n  './api-ledger.mjs');\n", 'scripts/d.cjs': "const x = require('./api-ledger.mjs');\n", 'scripts/ok.mjs': 'const x = 1;\n',
  });
  assert.deepEqual(scanCallers(repo).added, ['scripts/a.cjs', 'scripts/b.mjs', 'scripts/c.mjs', 'scripts/d.cjs']);
});

test('R11: outside the seam and the tests only createApiCredits({ live: true }) passes; every other form fails', () => {
  const repo = repoWith({
    'scripts/live.mjs': '// the transport is not ours\ncreateApiCredits({ live: true });\n',
    'scripts/bad.mjs': 'createApiCredits({ stateDir: g({ a: 1 }), transport: t });\n',
    'scripts/var.mjs': 'const o = { transport: t };\ncreateApiCredits(o);\n',
    'scripts/spread.mjs': 'createApiCredits({ ...o });\n',
    'scripts/space.mjs': 'createApiCredits ({ transport: t });\n',
    'scripts/alias.mjs': "import { createApiCredits as mk } from './lib/api-credits.mjs';\nmk({ transport: t });\n",
    'scripts/assign.mjs': 'const mk = createApiCredits;\nmk({ transport: t });\n',
    'scripts/call.mjs': 'createApiCredits.call(null, { transport: t });\n',
    'scripts/string.mjs': "const s = ')';\ncreateApiCredits({ x: s, transport: t });\n",
    'scripts/rename.mjs': "const { createApiCredits: mk } = await import('./lib/api-credits.mjs');\nmk({ transport: t });\n",
    'scripts/default.mjs': 'export default createApiCredits;\n',
    'scripts/paren.mjs': '(createApiCredits)({ transport: t });\n',
    'scripts/bracket.mjs': "api['createApiCredits']({ transport: t });\n",
    'scripts/arg.mjs': 'run(createApiCredits, o);\n',
    // These two are fine: the exact live call, also next to another name in the import.
    'scripts/ok-import.mjs': "import { WORKLOADS, createApiCredits } from './lib/api-credits.mjs';\ncreateApiCredits({ live: true });\n",
    'scripts/ok-import2.mjs': "import { createApiCredits } from './lib/api-credits.mjs';\nconst api = createApiCredits({ live: true });\n",
  });
  assert.deepEqual(scanCallers(repo).added, ['scripts/alias.mjs', 'scripts/arg.mjs', 'scripts/assign.mjs', 'scripts/bad.mjs', 'scripts/bracket.mjs', 'scripts/call.mjs', 'scripts/default.mjs', 'scripts/paren.mjs', 'scripts/rename.mjs', 'scripts/space.mjs', 'scripts/spread.mjs', 'scripts/string.mjs', 'scripts/var.mjs']);
});

test('R12: only the seam and the test may name the correct module; headless.mjs may not', () => {
  const line = "import { correct } from './api-correct.mjs';\n";
  const repo = repoWith({ 'scripts/lib/api-credits.mjs': line, 'scripts/lib/api-correct.mjs': '// api-correct\n', 'scripts/lib/api-credits.test.mjs': line, 'scripts/lib/headless.mjs': line });
  assert.deepEqual(scanCallers(repo).added, ['scripts/lib/headless.mjs']);
});

test('R13: the cost report reads the ledger and may not import a function that writes it', () => {
  const text = readFileSync(path.join(REPO, 'scripts', 'measurement', 'cost-reconcile-lib.mjs'), 'utf8');
  const names = (/import\s*\{([^}]*)\}\s*from\s*'\.\.\/lib\/api-ledger\.mjs'/.exec(text)?.[1] ?? '').split(',').map((n) => n.trim()).filter(Boolean);
  assert.ok(names.length > 0, 'the import was found');
  assert.deepEqual(names.filter((n) => !['POOLS', 'readState', 'stateFile', 'summarize', 'consoleProblem', 'periodStartChicago'].includes(n)), []);
});

// ---------- card api-credits-launch-smoke: the key launcher and the smoke verb ----------
// No row passes --send to the CLI or -Send to the launcher with a stored credential: the send path runs on an injected transport only.
// The launcher rows read one throwaway credential (pid in its name) and delete it. They never read either real credential.

const LAUNCH = path.join(HERE, 'api-credits-launch.ps1');
const LAUNCH_ARGS = ['-NoProfile', '-NonInteractive', '-File', LAUNCH];

test('K1: the smoke plan sends nothing and writes nothing, and says what a send would cost', async () => {
  for (const [pool, workload] of [['A', 'api-smoke-a'], ['B', 'api-smoke-b']]) {
    assert.equal(seam.WORKLOADS[workload], pool);
    const c = client();
    const out = await c.raw.smoke({ pool });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual([out.sent, out.pool, out.model, out.call, out.keyPresent], [false, pool, 'claude-sonnet-5-5', 'POST /v1/messages', true]);
    assert.ok(out.worstUsd > 0 && out.worstUsd < 0.01, String(out.worstUsd));
    assert.deepEqual([out.cap.capUsd, out.cap.stopUsd, out.cap.spentUsd, out.cap.reservedUsd], [POOLS[pool].microUsd / 1e6, POOLS[pool].microUsd * 0.9 / 1e6, 0, 0]);
    assert.deepEqual([out.ready, out.blocked, out.fits], [true, null, true]);
    assert.equal(c.calls.length, 0);
    assert.equal(existsSync(stateFile(c.stateDir, pool)), false);
  }
});

test('K2: the plan reports a missing key and a missing Console figure, and is not ready', async () => {
  const c = client({ requireConsole: true, testKey: undefined });
  const out = await c.raw.smoke({ pool: 'B' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual([out.sent, out.keyPresent, out.ready], [false, false, false]);
  assert.equal(typeof out.console, 'string');
  assert.equal(c.calls.length, 0);
});

test('K2b: each closed gate alone makes the plan not ready, and the plan names it', async () => {
  const cases = [
    [{ testKey: undefined }, /key/],
    [{ requireConsole: true }, /console/],
    [{ levelCheck: async () => 'CCV3_MAX_API_KEY is set at User level' }, /level/],
    [{ readIdList: undefined }, /scrub/],
  ];
  for (const [over, gate] of cases) {
    const out = await client(over).raw.smoke({ pool: 'B' });
    assert.deepEqual([out.ok, out.ready], [true, false], JSON.stringify(over));
    assert.match(out.blocked, gate, JSON.stringify(out));
  }
  const full = client();
  for (let i = 0; i < 18; i += 1) assert.equal(reserve(stateFile(full.stateDir, 'B'), { pool: 'B', microUsd: 5_000_000, kind: 'sync' }, { now: NOW, anchorDay: 1 }).ok, true);
  const out = await full.raw.smoke({ pool: 'B' });
  assert.deepEqual([out.ok, out.blocked, out.fits, out.ready], [true, null, false, false], JSON.stringify(out));
});

test('K2c: the smoke result reuses the cost that send booked, also when prices.json is gone after the send', async () => {
  const pricesPath = path.join(fresh('prices'), 'prices.json');
  copyFileSync(path.join(REPO, '.claude', 'plugins', 'ccv3-mods', 'hooks', 'shared', 'prices.json'), pricesPath);
  const c = client({ pricesPath, transport: async () => { rmSync(pricesPath); return { status: 200, text: JSON.stringify({ id: 'msg_1', usage }), headers: {} }; } });
  const out = await c.raw.smoke({ pool: 'B', send: true });
  assert.deepEqual([out.ok, out.sent, out.costUsd], [true, true, (100 * 2 + 200 * 10) / 1e6], JSON.stringify(out));
  assert.equal(c.calls.length, 1);
});

// ---------- card api-seam-followups, hardening ----------

test('H1: live takes only the boolean true; any other truthy value is refused', async () => {
  // No key variable in the env, so only the live check can refuse here.
  await withEnv({}, () => {
    for (const live of ['yes', 'false', 1, {}, []]) assert.throws(() => createApiCredits({ live }), /live must be true or false/, JSON.stringify(live));
    assert.doesNotThrow(() => createApiCredits({ live: undefined, transport: ok200, stateDir: fresh('s'), testKey: KEY }));
  });
});

const okLines = (ids) => ids.map((id) => JSON.stringify({ custom_id: id, result: { type: 'succeeded', message: { usage } } })).join('\n');

test('H3: one ledger fault stops no other batch from settling', async () => {
  let posts = 0;
  let failNext = false;
  const rename = (from, to) => { if (failNext) { failNext = false; throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } renameSync(from, to); };
  const c = client({ rename, transport: async (req) => {
    if (req.method === 'POST') { posts += 1; return reply(200, { id: `msgbatch_0${posts}` }); }
    if (req.path.endsWith('/results')) return reply(200, okLines(req.path.includes('msgbatch_01') ? ['a', 'b'] : ['c', 'd']));
    return reply(200, { processing_status: 'ended' });
  } });
  const pair = (x, y) => [{ custom_id: x, params: body() }, { custom_id: y, params: body() }];
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests: pair('a', 'b') })).ok, true);
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests: pair('c', 'd') })).ok, true);
  failNext = true;
  const out = await c.api.settle();
  assert.deepEqual([out.ok, out.settled, out.faults, out.open], [true, 1, 1, 0], JSON.stringify(out)); // a faulted row is counted in faults, not in open
  assert.deepEqual([stateOf(c.stateDir).rows.length, stateOf(c.stateDir).open.length], [1, 1]);
  assert.deepEqual(out.faulted.map((f) => f.id), [stateOf(c.stateDir).open[0].id], 'the faulted reservation is named');
});

test('H3b: settle refuses at once, with no call, when prices.json is broken, missing or old: it is no ledger fault', async () => {
  const dir = fresh('prices');
  const good = path.join(REPO, '.claude', 'plugins', 'ccv3-mods', 'hooks', 'shared', 'prices.json');
  const broken = path.join(dir, 'broken.json');
  writeFileSync(broken, '{');
  // Old prices: a temp copy dated 46 days before the test clock, so a refresh of the real file cannot change this row.
  const oldPrices = path.join(dir, 'old.json');
  writeFileSync(oldPrices, JSON.stringify({ ...JSON.parse(readFileSync(good, 'utf8')), fetchedAt: new Date(NOW - 46 * 86_400_000).toISOString() }));
  for (const [pricesPath, later] of [[broken, 0], [path.join(dir, 'missing.json'), 0], [oldPrices, 0]]) {
    const clock = { at: NOW };
    const c = client({ now: () => clock.at, pricesPath: good, transport: async (req) => (req.method === 'POST' ? reply(200, { id: 'msgbatch_p1' }) : reply(200, { processing_status: 'ended' })) });
    assert.equal((await c.api.createBatch({ workload: 'router-judge', requests })).ok, true);
    const sent = c.calls.length;
    const d = client({ now: () => clock.at + later, pricesPath, stateDir: c.stateDir, transport: async () => reply(200, {}) });
    const out = await d.api.settle();
    assert.deepEqual([out.reason, d.calls.length, sent], ['prices', 0, 1], pricesPath);
    assert.equal(stateOf(c.stateDir).open.length, 1);
  }
});

test('H3c: a pool whose ledger cannot be read does not stop the other pool', async () => {
  const c = client({ transport: async (req) => (req.method === 'POST' ? reply(200, { id: 'msgbatch_p2' }) : req.path.endsWith('/results') ? reply(200, okLines(['a', 'b'])) : reply(200, { processing_status: 'ended', created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } })) });
  assert.equal((await c.api.createBatch({ workload: 'router-judge', requests })).ok, true);
  writeFileSync(stateFile(c.stateDir, 'A'), '{');
  const out = await c.api.settle();
  assert.deepEqual([out.ok, out.settled, out.faults, out.faulted.map((f) => f.pool)], [true, 1, 1, ['A']], JSON.stringify(out));
});

test('H4: an orphan is found on a later page of the batch list', async () => {
  const clock = { at: NOW };
  const filler = Array.from({ length: 100 }, (_, i) => ({ id: `msgbatch_f${i}`, created_at: new Date(NOW + 3 * 3_600_000).toISOString(), request_counts: { succeeded: 2 } }));
  const found = { id: 'msgbatch_found', created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } };
  const older = { id: 'msgbatch_old', created_at: new Date(NOW - 3_600_000).toISOString(), request_counts: { succeeded: 9 } };
  const c = client({ now: () => clock.at, transport: async (req) => {
    if (req.method === 'POST') return reply(502, {});
    if (req.path.includes('after_id=msgbatch_f99')) return reply(200, { data: [found, older], has_more: false });
    if (req.path.includes('/v1/messages/batches?')) return reply(200, { data: filler, has_more: true, last_id: 'msgbatch_f99' });
    return req.path.endsWith('/results') ? reply(200, okLines(['a', 'b'])) : reply(200, { processing_status: 'ended' });
  } });
  await c.api.createBatch({ workload: 'router-judge', requests });
  clock.at = NOW + 20 * 60_000;
  const out = await c.api.settle();
  assert.equal(out.settled, 1, JSON.stringify(out));
  assert.equal(stateOf(c.stateDir).rows[0].batchId, 'msgbatch_found');
});

test('H4b: the batch list is not trusted to be in order: a page that ends old does not end the search', async () => {
  const old = { id: 'msgbatch_old', created_at: new Date(NOW - 3_600_000).toISOString(), request_counts: { succeeded: 9 } };
  const found = { id: 'msgbatch_found', created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } };
  const clock = { at: NOW };
  const c = client({ now: () => clock.at, transport: async (req) => {
    if (req.method === 'POST') return reply(502, {});
    if (req.path.includes('after_id=msgbatch_old')) return reply(200, { data: [found], has_more: false });
    if (req.path.includes('/v1/messages/batches?')) return reply(200, { data: [old], has_more: true, last_id: 'msgbatch_old' });
    return req.path.endsWith('/results') ? reply(200, okLines(['a', 'b'])) : reply(200, { processing_status: 'ended' });
  } });
  await c.api.createBatch({ workload: 'router-judge', requests });
  clock.at = NOW + 20 * 60_000;
  assert.equal((await c.api.settle()).settled, 1);
});

test('H4c: a failed later page, or a list that never ends, settles nothing and names the orphan', async () => {
  const fits = { id: 'msgbatch_fit', created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } };
  const far = (id) => ({ id, created_at: new Date(NOW + 3 * 3_600_000).toISOString(), request_counts: { succeeded: 2 } });
  for (const second of [() => reply(500, {}), () => reply(200, { data: [far('msgbatch_x')], has_more: true, last_id: 'msgbatch_x' })]) {
    const clock = { at: NOW };
    // Page 1 holds a batch that fits: a partial list would settle it. Only the whole list may.
    const c = client({ now: () => clock.at, transport: async (req) => {
      if (req.method === 'POST') return reply(502, {});
      if (req.path.includes('after_id=')) return second();
      if (req.path.includes('/v1/messages/batches?')) return reply(200, { data: [fits, far('msgbatch_y')], has_more: true, last_id: 'msgbatch_y' });
      return req.path.endsWith('/results') ? reply(200, okLines(['a', 'b'])) : reply(200, { processing_status: 'ended' });
    } });
    await c.api.createBatch({ workload: 'router-judge', requests });
    clock.at = NOW + 20 * 60_000;
    const out = await c.api.settle();
    assert.deepEqual([out.settled, out.orphans.length], [0, 1], JSON.stringify(out));
  }
});

test('H6: an attached id that does not fit, or that two reservations could share, is named in the settle result', async () => {
  const mk = () => client({ transport: async (req) => {
    if (req.method === 'POST') return reply(500, {});
    if (req.path.endsWith('/results')) return reply(200, okLines(['a', 'b']));
    return reply(200, { processing_status: 'ended', created_at: new Date(NOW + 1000).toISOString(), request_counts: { succeeded: 2 } });
  } });
  const late = client({ transport: async (req) => (req.method === 'POST' ? reply(500, {}) : req.path.endsWith('/results') ? reply(200, okLines(['a', 'b'])) : reply(200, { processing_status: 'ended', created_at: new Date(NOW + 3 * 3_600_000).toISOString(), request_counts: { succeeded: 2 } })) });
  await late.api.createBatch({ workload: 'router-judge', requests });
  late.api.attach(stateOf(late.stateDir).open[0].id, 'msgbatch_late');
  assert.deepEqual((await late.api.settle()).misfit.map((m) => m.batchId), ['msgbatch_late']);
  const twin = mk();
  await twin.api.createBatch({ workload: 'router-judge', requests });
  await twin.api.createBatch({ workload: 'router-judge', requests: requests.map((r) => ({ ...r, params: body({ max_tokens: 999 }) })) });
  twin.api.attach(stateOf(twin.stateDir).open[0].id, 'msgbatch_twin');
  const out = await twin.api.settle();
  assert.deepEqual([out.settled, out.misfit.length], [0, 1], JSON.stringify(out));
});

test('H8: an amount that is not a safe integer of micro-dollars is refused before any question is offered', async () => {
  await unknownRow(async ({ stateDir, id, decisions }) => {
    const { correct, storeConsole } = await import('./api-correct.mjs');
    assert.equal(correct({ stateDir, id, usd: 1e12 }).reason, 'amount');
    assert.equal(storeConsole({ stateDir, pool: 'B', usd: 1e12 }).reason, 'amount');
    assert.equal(offers(decisions).length, 0, 'no question was offered and no tap was spent');
  });
});

test('H5: a typed batch id books only a batch made at the reservation time with the same request count', async () => {
  const typed = async (createdAt, counts) => {
    const c = client({ transport: async (req) => {
      if (req.method === 'POST') return reply(500, {});
      if (req.path.endsWith('/results')) return reply(200, okLines(['a', 'b']));
      return reply(200, { processing_status: 'ended', created_at: createdAt, request_counts: counts });
    } });
    await c.api.createBatch({ workload: 'router-judge', requests });
    assert.equal(c.api.attach(stateOf(c.stateDir).open[0].id, 'msgbatch_typed').ok, true);
    return { out: await c.api.settle(), rows: stateOf(c.stateDir).rows.length };
  };
  assert.equal((await typed(new Date(NOW + 1000).toISOString(), { succeeded: 2 })).rows, 1, 'the right batch settles');
  assert.equal((await typed(new Date(NOW + 3 * 3_600_000).toISOString(), { succeeded: 2 })).rows, 0, 'made hours later');
  assert.equal((await typed(new Date(NOW + 1000).toISOString(), { succeeded: 3 })).rows, 0, 'a different request count');
  assert.equal((await typed(undefined, undefined)).rows, 0, 'no creation time');
  assert.equal((await typed(undefined, { succeeded: 2 })).rows, 0, 'no creation time alone');
  assert.equal((await typed(new Date(NOW + 1000).toISOString(), undefined)).rows, 0, 'no request count alone');
});

test('H2: a ledger amount above the safe integer range is a bad shape', () => {
  const dir = fresh('big');
  const row = { microUsd: 1e26, at: '2026-12-10T00:00:00.000Z', settledAt: '2026-12-10T00:00:01.000Z', status: 'actual' };
  writeFileSync(stateFile(dir, 'B'), `${JSON.stringify({ version: 1, rows: [row], open: [], console: null })}\n`);
  assert.throws(() => readState(stateFile(dir, 'B')), /bad shape/);
});

test('K3: only an explicit send calls once, books the real usage and shows the org', async () => {
  const c = client({ transport: async () => ({ status: 200, text: JSON.stringify({ id: 'msg_1', usage }), headers: { 'anthropic-organization-id': 'org-test-1' } }) });
  const out = await c.raw.smoke({ pool: 'B', send: true });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual([out.sent, out.pool, out.orgId, out.costUsd], [true, 'B', 'org-test-1', (100 * 2 + 200 * 10) / 1e6]);
  assert.deepEqual(out.usage, usage);
  assert.equal(c.calls.length, 1);
  assert.equal(stateOf(c.stateDir).rows.length, 1);
  assert.ok(!JSON.stringify(out).includes(KEY));
  assert.equal((await c.raw.smoke({ pool: 'B', send: 'yes' })).sent, false, 'only true sends');
});

test('K4: a send without a Console figure, and an unknown pool, make no call', async () => {
  const c = client({ requireConsole: true });
  const out = await c.raw.smoke({ pool: 'B', send: true });
  assert.equal(out.reason, 'console', JSON.stringify(out));
  assert.equal((await c.raw.smoke({ pool: 'C', send: true })).reason, 'pool');
  assert.equal((await c.raw.smoke({ send: true })).reason, 'pool');
  assert.equal(c.calls.length, 0);
  assert.equal(stateOf(c.stateDir).rows.length + stateOf(c.stateDir).open.length, 0);
});

/** The test's own env without any key variable: the child must not depend on what the machine holds. */
const cleanEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of KEY_VARS) delete env[k];
  return Object.assign(env, extra);
};

test('K5: the CLI smoke verb needs --live, and with no key and no --send it prints a plan and sends nothing', { skip: !WIN }, () => {
  const env = cleanEnv();
  assert.throws(() => execFileSync(process.execPath, [path.join(HERE, 'api-credits.mjs'), 'smoke', '--pool', 'B'], { env, stdio: 'pipe' }), /usage|live/i);
  const plan = JSON.parse(execFileSync(process.execPath, [path.join(HERE, 'api-credits.mjs'), 'smoke', '--pool', 'B', '--live'], { env, encoding: 'utf8' }));
  assert.deepEqual([plan.ok, plan.sent, plan.keyPresent, plan.ready], [true, false, false, false]);
});

test('K6: the launcher names exactly the two pool keys and no Anthropic variable', () => {
  const text = readFileSync(LAUNCH, 'utf8');
  assert.deepEqual([...new Set(text.match(/CCV3_[A-Z]+_API_KEY/g))].sort(), Object.values(POOLS).map((p) => p.keyName).sort());
  assert.ok(!/ANTHROPIC_/i.test(text), 'the launcher never sets or strips an Anthropic variable');
});

test('K7: the ratchet lets the launcher name the pool keys and nobody else', () => {
  const text = 'param($Pool)\n$name = "CCV3_MAX_API_KEY"\n';
  assert.deepEqual(scanCallers(repoWith({ 'scripts/lib/api-credits-launch.ps1': text, 'scripts/lib/api-credits.mjs': '// seam\n' })).added, []);
  assert.deepEqual(scanCallers(repoWith({ 'scripts/lib/other-launch.ps1': text, 'scripts/lib/api-credits.mjs': '// seam\n' })).added, ['scripts/lib/other-launch.ps1']);
  // The launcher is excused from the key-name rule only: it may not call the API or import the ledger.
  for (const extra of ['Invoke-RestMethod https://api.anthropic.com/v1/messages', 'x-api-key', 'import { x } from "./api-ledger.mjs"']) {
    assert.deepEqual(scanCallers(repoWith({ 'scripts/lib/api-credits-launch.ps1': `${text}${extra}\n`, 'scripts/lib/api-credits.mjs': '// seam\n' })).added, ['scripts/lib/api-credits-launch.ps1'], extra);
  }
});

const throwaway = () => `CCV3_TEST_THROWAWAY_${process.pid}`;
const cmdkey = (...a) => execFileSync('cmdkey.exe', a, { stdio: 'ignore', windowsHide: true });
// The full path, so a row may cut PATH for the launcher without losing pwsh itself.
const PWSH = WIN ? execFileSync('where.exe', ['pwsh'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/)[0] : 'pwsh';
function launch(args, extraEnv = {}) {
  try { return { code: 0, out: execFileSync(PWSH, [...LAUNCH_ARGS, ...args], { encoding: 'utf8', windowsHide: true, env: cleanEnv(extraEnv), stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (err) {
    return { code: err.status, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

test('K8: the launcher gives a stored key to its child only, and prints none of it', { skip: !WIN }, () => {
  const target = throwaway();
  cmdkey(`/generic:${target}`, '/user:ccv3', `/pass:${KEY}`);
  try {
    const run = launch(['-Pool', 'B', '-TestTarget', target]);
    assert.equal(run.code, 0, run.out);
    assert.ok(!run.out.includes(KEY), 'the key is in no output');
    const plan = JSON.parse(run.out.trim().split('\n').pop());
    assert.deepEqual([plan.sent, plan.keyPresent], [false, true]);
  } finally { cmdkey(`/delete:${target}`); }
  assert.ok(!/SetEnvironmentVariable|setx|\[Environment\]::/i.test(readFileSync(LAUNCH, 'utf8')), 'the launcher sets no variable at User or Machine level');
});

test('K9: the launcher refuses a missing credential, a value that is no key, a real name as test target and a test send', { skip: !WIN }, () => {
  const target = throwaway();
  const missing = launch(['-Pool', 'B', '-TestTarget', target]);
  assert.equal(missing.code, 11, missing.out);
  assert.ok(missing.out.includes(target));
  cmdkey(`/generic:${target}`, '/user:ccv3', '/pass:not-a-key-value');
  try {
    const bad = launch(['-Pool', 'B', '-TestTarget', target]);
    assert.equal(bad.code, 12, bad.out);
    assert.ok(!bad.out.includes('not-a-key-value'), 'no byte of a bad value is shown');
  } finally { cmdkey(`/delete:${target}`); }
  const real = launch(['-Pool', 'B', '-TestTarget', 'CCV3_MAX_API_KEY']);
  assert.notEqual(real.code, 0);
  assert.match(real.out, /TestTarget/);
  const send = launch(['-Pool', 'B', '-TestTarget', target, '-Send']);
  assert.equal(send.code, 10, send.out);
  assert.match(send.out, /Send/);
});

test('K10: the launcher takes only a key of the exact shape, and only the pool names A and B in capitals', { skip: !WIN }, () => {
  const target = throwaway();
  cmdkey(`/generic:${target}`, '/user:ccv3', `/pass:${KEY.toUpperCase()}`);
  try {
    const upper = launch(['-Pool', 'B', '-TestTarget', target]);
    assert.equal(upper.code, 12, upper.out);
    assert.ok(!upper.out.toUpperCase().includes(KEY.toUpperCase()));
  } finally { cmdkey(`/delete:${target}`); }
  const lower = launch(['-Pool', 'b', '-TestTarget', target]);
  assert.notEqual(lower.code, 0);
  assert.ok(!/no credential/.test(lower.out), 'a lower-case pool is refused before any credential is read');
});

test('K12: a fault inside the launcher has its own exit code and shows no value', { skip: !WIN }, () => {
  const target = throwaway();
  cmdkey(`/generic:${target}`, '/user:ccv3', `/pass:${KEY}`);
  try {
    const run = launch(['-Pool', 'B', '-TestTarget', target], { PATH: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32') });
    assert.equal(run.code, 13, run.out);
    assert.ok(!run.out.includes(KEY));
  } finally { cmdkey(`/delete:${target}`); }
  assert.match(readFileSync(LAUNCH, 'utf8'), /ValidatePattern\('\^CCV3_TEST_THROWAWAY_\[0-9\]\+\\z'/);
});

test('K11: the child gets no NODE_OPTIONS from the launcher environment', { skip: !WIN }, () => {
  const target = throwaway();
  const marker = path.join(fresh('marker'), 'ran');
  const hook = path.join(path.dirname(marker), 'hook.cjs');
  writeFileSync(hook, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
  cmdkey(`/generic:${target}`, '/user:ccv3', `/pass:${KEY}`);
  try {
    const run = launch(['-Pool', 'B', '-TestTarget', target], { NODE_OPTIONS: `--require=${hook.replace(/\\/g, '/')}` });
    assert.equal(run.code, 0, run.out);
    assert.equal(existsSync(marker), false, 'code from NODE_OPTIONS ran in the process that holds the key');
  } finally { cmdkey(`/delete:${target}`); }
});

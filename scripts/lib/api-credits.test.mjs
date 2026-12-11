// api-credits seam (card bg-api-seam): api-ledger, api-scrub, api-credits and api-credits-callers. No network, no real ~/.claude, no real registry.
// Ways it can fail, one test each: a key reaches a sink; a key at User or Machine level is accepted; a wrong pool; an over-cap send;
// a lost reservation (race, rename fault, crash, 5xx); a blind batch re-send; a scrub filter that lets a body through; a new caller.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as seam from './api-credits.mjs';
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

test('live mode uses the real env and needs a Console figure; without live the env is empty unless it is passed', () => {
  assert.deepEqual([settings({ live: true }).env, settings({ live: true }).requireConsole], [process.env, true]);
  assert.deepEqual([settings({ transport: ok200 }).env, settings({ transport: ok200 }).requireConsole], [{}, false]);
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
    if (mode === 'error') setImmediate(() => child.emit('error', new Error('x')));
    else if (mode !== 'hang') setImmediate(() => child.emit('exit', code));
    return child;
  };
  const check = (code, mode) => registryLevelCheck({ spawnHidden: fake(code, mode), platform: 'win32', timeoutMs: 40, env: { SystemRoot: 'C:\\Windows', CCV3_MAX_API_KEY: KEY, ANTHROPIC_API_KEY: KEY } })();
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

test('a month starts on the Chicago day of the pool anchor; a batch counts in both periods', () => {
  assert.equal(periodOf(Date.parse('2027-01-01T05:59:00Z'), 1), '2026-12');
  assert.equal(periodOf(Date.parse('2027-01-01T06:00:00Z'), 1), '2027-01');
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
    const c = client({ transport: (req) => {
      if (req.method === 'POST') return reply(502, {});
      if (req.path.includes('?limit=')) return reply(200, listed(ids));
      return req.path.endsWith('/results') ? reply(200, lines) : reply(200, { processing_status: 'ended' });
    } });
    await c.api.createBatch({ workload: 'router-judge', requests });
    const out = await c.api.settle();
    assert.equal(out.settled, settled, JSON.stringify(out));
    if (settled) assert.equal(stateOf(c.stateDir).rows[0].batchId, 'msgbatch_found');
    else assert.deepEqual(out.orphans[0].candidates, ids);
  }
  const old = client();
  reserve(stateFile(old.stateDir, 'B'), { pool: 'B', microUsd: 1000, kind: 'sync' }, { now: NOW - 3_600_000 });
  assert.equal((await old.api.settle()).stuck.length, 1);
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
  assert.equal(seam.liveTransport, undefined);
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
    assert.throws(() => createApiCredits({ transport: ok200, env: { [name]: 'x' } }), /without live/);
  });
}

test('without live a test key that is a real pool key of this process is refused', () => {
  const was = process.env.CCV3_MAX_API_KEY;
  process.env.CCV3_MAX_API_KEY = KEY;
  try { assert.throws(() => createApiCredits({ transport: ok200, testKey: KEY }), /without live/); } finally {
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
  assert.deepEqual(apiSection(dir, NOW), { lines: [], findings: [] });
  const fill = (pool, times, microUsd) => { for (let i = 0; i < times; i++) reserve(stateFile(dir, pool), { pool, microUsd, kind: 'sync' }, { now: NOW }); };
  fill('A', 16, 10_000_000);
  fill('B', 18, 5_000_000);
  const { lines, findings } = apiSection(dir, NOW);
  assert.deepEqual(lines.map((l) => [l.pool, l.spentUsd, l.reservedUsd, l.capUsd]), [['A', 0, 160, 200], ['B', 0, 90, 100]]);
  assert.deepEqual(findings.map((f) => [f.pool, f.level]), [['A', 'warn'], ['B', 'fail']]);
  writeFileSync(stateFile(dir, 'A'), '{');
  assert.equal(apiSection(dir, NOW).findings[0].level, 'fail');
});

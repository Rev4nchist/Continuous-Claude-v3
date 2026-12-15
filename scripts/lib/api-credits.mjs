#!/usr/bin/env node
// api-credits.mjs: the one path to the Anthropic API for the two credit pools (card bg-api-seam; Dave's exception, 2026-12-10).
// A caller names a workload, never a pool or a key. Order of a send: check, build the bytes, scrub them, reserve dollars, send once.
// - A live client takes the two pool variables (keyName in api-ledger.mjs) out of process.env and sends them only in x-api-key.
//   Refused when ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN is set, and when a pool name exists at User or Machine level, in a
//   Claude settings file or in a PowerShell profile (a launcher puts the key into this process only).
// - Live is explicit: without live: true the caller must inject a transport. With live: true no other option is accepted.
// - Zero transport retries. A result nobody knows is money spent.
//
// CLI: node scripts/lib/api-credits.mjs status | console --pool A|B --usd N | settle --live | smoke --pool A|B --live [--send]
//        | charge --id ID | attach --id ID --batch MSGBATCH | correct --id ID --usd N. console and correct need Dave's tap: see api-correct.mjs
//        smoke sends nothing without --send. Run it through api-credits-launch.ps1, which reads the pool key from Credential Manager.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { POOLS, REQUEST_SHARE, STOP_SHARE, bookBatch, consoleProblem, periodOf, periodStartChicago, readState, record, release, reserve, setBatchId, snapshot, stateFile, summarize } from './api-ledger.mjs';
import { scrub } from './api-scrub.mjs';
import { correct, storeConsole } from './api-correct.mjs';
import { DECISIONS_ENV, DECISION_LOG_ENV } from '../github/lib/decisions.mjs';
import { spawnDetachedHidden } from './spawn-hidden.mjs';

export const WORKLOADS = Object.freeze({ 'router-judge': 'B', 'guard-fuzz': 'B', 'app-reviewer': 'A', 'api-smoke-a': 'A', 'api-smoke-b': 'B' });
const smokeBody = () => ({ model: 'claude-sonnet-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'Reply with the single word: ok' }] });
const PRICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.claude', 'plugins', 'ccv3-mods', 'hooks', 'shared', 'prices.json');
const PRICE_MAX_AGE_MS = 45 * 86_400_000;
const BASE_URL = 'https://api.anthropic.com';
const BATCH_PRICE = 0.5;
const BATCH_ID = /^msgbatch_[A-Za-z0-9_-]{1,80}$/;
const BODY_KEYS = new Set(['model', 'max_tokens', 'system', 'messages', 'tools', 'tool_choice', 'temperature', 'stop_sequences', 'thinking', 'output_config', 'cache_control']);
const BLOCKS = new Set(['text', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking']);
const LEVELS = [['User', 'HKCU\\Environment'], ['Machine', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']];

const refuse = (reason, detail) => ({ ok: false, reason, ...(detail ? { detail } : {}) });

// ---------- the User/Machine level check ----------

/** reg.exe's exit code only (stdio ignored: the value is never read). Resolves a number, or a reason string. */
function regExit(spawnHidden, exe, args, env, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try { child = spawnHidden(exe, args, { stdio: 'ignore', env }); } catch { resolve('did not start'); return; }
    const timer = setTimeout(() => { child.kill(); resolve('time-out'); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve('did not start'); });
    child.on('exit', (code) => { clearTimeout(timer); resolve(code ?? 'was killed'); });
  });
}

const REG_EXE = 'C:\\Windows\\System32\\reg.exe'; // fixed: SystemRoot is the caller's to set
const poolNames = () => Object.values(POOLS).map((p) => p.keyName);

/** The files that put a variable into every session or shell. A file that a profile loads in turn is not followed. */
const sessionFiles = (home, root, programFiles, windowsDir) => [
  ...['profile.ps1', 'Microsoft.PowerShell_profile.ps1'].map((f) => path.join(windowsDir, 'System32', 'WindowsPowerShell', 'v1.0', f)), // the all-users Windows PowerShell 5.1 profiles
  ...[home, root].flatMap((base) => ['settings.json', 'settings.local.json'].map((f) => path.join(base, '.claude', f))),
  ...[path.join(home, 'Documents'), path.join(home, 'OneDrive', 'Documents')].flatMap((docs) => ['PowerShell', 'WindowsPowerShell']
    .flatMap((shell) => ['profile.ps1', 'Microsoft.PowerShell_profile.ps1'].map((f) => path.join(docs, shell, f)))),
  ...['profile.ps1', 'Microsoft.PowerShell_profile.ps1'].map((f) => path.join(programFiles, 'PowerShell', '7', f)),
  ...['Documents', path.join('OneDrive', 'Documents')].flatMap((docs) => ['PowerShell', 'WindowsPowerShell'].map((shell) => path.join(home, docs, shell, 'Microsoft.VSCode_profile.ps1'))),
  ...['.bashrc', '.bash_profile', '.profile'].map((f) => path.join(home, f)),
];

/** The text of a file, also when Windows PowerShell wrote it as UTF-16. */
const textOf = (file) => {
  const bytes = readFileSync(file);
  return bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8');
};

/** null when no settings file or profile names a pool key, else the reason. A name check only: nothing that is read is shown. */
export function fileLevelCheck({ home = os.homedir(), root = path.join(home, 'continuous-claude'), programFiles = 'C:\\Program Files', windowsDir = 'C:\\Windows' } = {}) {
  const names = new RegExp(poolNames().join('|'), 'i');
  for (const file of sessionFiles(home, root, programFiles, windowsDir)) {
    try {
      if (names.test(textOf(file))) return `${file} names a pool key`;
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') return `${file} cannot be read`;
    }
  }
  return null;
}

/** () => null when neither key name exists at User or Machine level, else the reason. Exit 1 is absent; everything else refuses. */
export function registryLevelCheck({ spawnHidden = spawnDetachedHidden, platform = process.platform, env = process.env, timeoutMs = 10_000, names = poolNames() } = {}) {
  return async () => {
    if (platform !== 'win32') return 'the level check needs Windows';
    const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(CCV3_|ANTHROPIC_)/i.test(k)));
    for (const keyName of names) {
      for (const [level, hive] of LEVELS) {
        const code = await regExit(spawnHidden, REG_EXE, ['query', hive, '/v', keyName], clean, timeoutMs);
        if (code === 0) return `${keyName} is set at ${level} level`;
        if (code !== 1) return `the ${level} level check failed (${typeof code === 'number' ? `code ${code}` : code})`;
      }
    }
    return null;
  };
}

// ---------- the transport ----------

/** The URL and fetch options of one request: no redirect, the key only in x-api-key. It sends nothing. */
export function liveRequest({ method, path: apiPath, body, apiKey }) {
  return {
    url: `${BASE_URL}${apiPath}`,
    init: { method, body, redirect: 'error', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } },
  };
}

const SEND_TIMEOUT_MS = 600_000;

// The one sender. Never exported, and handed to no caller: only a live client holds it. One try, no retry.
async function sendLive(request) {
  const { url, init } = liveRequest(request);
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  return { status: res.status, text: await res.text(), headers: Object.fromEntries(res.headers) };
}

// ---------- the request allow-list and the price ----------

const blocksOk = (content) => typeof content === 'string' || content === undefined
  || (Array.isArray(content) && content.every((b) => BLOCKS.has(b?.type) && (b.type !== 'tool_result' || blocksOk(b.content))));

/** null, or why this body has a part the reserve cannot price. */
function bodyProblem(body, prices) {
  const extra = Object.keys(body ?? {}).find((k) => !BODY_KEYS.has(k));
  if (extra) return `the parameter ${extra} is not priced`;
  const entry = Object.hasOwn(prices.models, body?.model ?? '') ? prices.models[body.model] : null;
  if (!entry || entry.retired || /haiku/i.test(body.model)) return 'the model is not allowed';
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1) return 'max_tokens is missing';
  if (!Array.isArray(body.messages) || !body.messages.every((m) => blocksOk(m?.content))) return 'a message block is not allowed';
  if (!blocksOk(body.system)) return 'a system block is not allowed';
  return (body.tools ?? []).every((t) => t?.type === undefined || t.type === 'custom') ? null : 'a server tool is not priced';
}

/** The most this request can cost: bytes/3 input tokens at the dearest input rate, max_tokens at the output rate, times geo. */
function worstMicro(prices, body) {
  const e = prices.models[body.model];
  const tokens = Math.ceil(Buffer.byteLength(JSON.stringify(body)) / 3);
  const geo = prices.modifiers.usGeoMultiplier;
  return Math.ceil((tokens * Math.max(e.input, e.write5m, e.write1h) + body.max_tokens * e.output) * geo);
}

/** The cost of a usage block, or null when it cannot be read. */
function actualMicro(prices, model, usage, factor = 1) {
  const e = prices.models[model];
  const parts = [usage?.input_tokens, usage?.output_tokens, usage?.cache_creation_input_tokens ?? 0, usage?.cache_read_input_tokens ?? 0];
  const count = (v) => Number.isInteger(v) && v >= 0;
  if (!parts.every(count)) return null;
  const [input, output, written, read] = parts;
  const short = usage.cache_creation?.ephemeral_5m_input_tokens ?? 0;
  if (!count(short) || short > written) return null;
  const writes = short * e.write5m + (written - short) * e.write1h;
  const geo = usage.inference_geo === 'us' ? prices.modifiers.usGeoMultiplier : 1;
  return Math.ceil((input * e.input + output * e.output + writes + read * e.cacheHit) * geo * factor);
}

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
/** A status that proves nothing was billed: rate limit, overload and the other client errors (408 can follow processing). */
const unbilled = (status) => status === 529 || (status >= 400 && status < 500 && status !== 408);

// ---------- the client ----------

/** Why these options could carry a real key outside live mode, or null. */
function realKeyProblem({ env = {}, testKey }) {
  const named = Object.keys(env).find((k) => /^CCV3_(ULTRA|MAX)_API_KEY$/i.test(k));
  if (named) return `the env may not hold ${named}: pass testKey`;
  return testKey && Object.values(POOLS).some((p) => process.env[p.keyName] === testKey) ? 'testKey may not be a pool key' : null;
}

export function settings(options) {
  const { live = false, ...seams } = options;
  if (typeof live !== 'boolean') throw new Error('api-credits: live must be true or false');
  const given = Object.keys(seams).filter((k) => seams[k] !== undefined);
  if (live && given.length) throw new Error(`api-credits: live mode takes no ${given.join(', ')}: only the defaults run`);
  if (!live && !seams.transport) throw new Error('api-credits: a transport is needed unless live: true is passed');
  const realKey = !live && realKeyProblem(seams);
  if (realKey) throw new Error(`api-credits: without live ${realKey}`);
  if (!live && !seams.stateDir) throw new Error('api-credits: without live a stateDir is needed: the default is the real ledger');
  // The env is empty: a live client gets its keys from takeKeys, and an injected transport never sees one by default.
  return {
    live, requireConsole: live, env: {}, now: Date.now, readIdList: undefined,
    root: path.join(os.homedir(), 'continuous-claude'), stateDir: path.join(os.homedir(), '.claude', 'state'),
    levelCheck: async () => fileLevelCheck() ?? registryLevelCheck()(), pricesPath: PRICES, ...Object.fromEntries(given.map((k) => [k, seams[k]])),
  };
}

const OTHER_KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/** Moves the pool keys out of process.env, so no child process inherits them. A second live client in one process finds none. */
function takeKeys() {
  const taken = {};
  for (const keyName of poolNames()) {
    if (process.env[keyName] === undefined) continue;
    taken[keyName] = process.env[keyName];
    delete process.env[keyName];
  }
  const other = OTHER_KEY_VARS.find((k) => process.env[k]);
  if (other) throw new Error(`api-credits: live mode refuses while ${other} is set`);
  // The ledger, the scrub root and the file check follow the home folder, so a moved one would hide the real ledger.
  if (path.resolve(os.homedir()) !== path.resolve(os.userInfo().homedir)) throw new Error('api-credits: live mode refuses a moved home folder');
  return taken;
}

const keyOf = (s, pool) => (s.live ? s.env[POOLS[pool].keyName] : s.testKey);
const io = (s) => ({ now: s.now(), lockOpts: s.lockOpts, rename: s.rename });

/** The key stays inside this function. The reply text never carries it, and a transport fault gives back no error object. */
async function call(s, pool, request) {
  const apiKey = keyOf(s, pool);
  if (!apiKey) return { status: 0, text: '', fault: 'no-key' };
  try {
    const res = await s.transport({ ...request, apiKey });
    const mask = (v) => String(v ?? '').split(apiKey).join('[key]');
    const org = res.headers?.['anthropic-organization-id'];
    return { status: res.status, text: mask(res.text), ...(org ? { orgId: mask(org) } : {}) };
  } catch {
    return { status: 0, text: '', fault: 'transport' };
  }
}

/** The checks before any money moves, on the parsed bytes that will be sent. Returns { pool, bytes, sent, prices } or a refusal. */
async function prepare(s, workload, payload, bodiesOf, paths) {
  if (!Object.hasOwn(WORKLOADS, workload)) return refuse('workload');
  const pool = WORKLOADS[workload];
  const prices = parse(readFileSync(s.pricesPath, 'utf8'));
  if (!prices || !(s.now() - Date.parse(prices.fetchedAt) <= PRICE_MAX_AGE_MS)) return refuse('prices', 'prices.json is stale or broken');
  const bytes = JSON.stringify(payload);
  const sent = JSON.parse(bytes);
  const bad = bodiesOf(sent).map((b) => bodyProblem(b, prices)).find(Boolean);
  if (bad) return refuse('body', bad);
  const leak = scrub({ body: sent, bytes, paths, root: s.root, readIdList: s.readIdList });
  if (leak) return refuse('scrub', leak);
  const level = await s.levelCheck();
  if (level) return refuse('level', level);
  if (!keyOf(s, pool)) return refuse('key', `${POOLS[pool].keyName} is not in this process`);
  const stale = s.requireConsole ? consoleProblem(readState(stateFile(s.stateDir, pool)), s.now(), POOLS[pool].anchorDay) : null;
  return stale ? refuse('console', stale) : { ok: true, pool, bytes, sent, prices };
}

/** A ledger write after the API answered. A fault must not hide what happened: the reservation stays at its worst case. */
const booked = (write) => {
  try { return write()?.ok === false ? { ledgerWarning: 'the ledger refused the write' } : {}; } catch (err) { return { ledgerWarning: String(err?.message ?? 'error') }; }
};

const hold = (s, pool, entry) => reserve(stateFile(s.stateDir, pool), { pool, ...entry }, io(s));

async function send(s, { workload, body, paths }) {
  const ready = await prepare(s, workload, body, (sent) => [sent], paths);
  if (!ready.ok) return ready;
  const { pool, bytes, sent, prices } = ready;
  const held = hold(s, pool, { kind: 'sync', workload, model: sent.model, microUsd: worstMicro(prices, sent) });
  if (!held.ok) return held;
  const file = stateFile(s.stateDir, pool);
  const res = await call(s, pool, { method: 'POST', path: '/v1/messages', body: bytes });
  if (res.fault === 'no-key' || unbilled(res.status)) return { ...refuse('api', `status ${res.status}`), ...booked(() => release(file, held.id, io(s))) };
  const data = res.status === 200 ? parse(res.text) : null;
  const cost = data ? actualMicro(prices, sent.model, data.usage) : null;
  const note = booked(() => record(file, held.id, cost === null ? { status: 'unknown' } : { microUsd: cost, status: 'actual' }, io(s)));
  return { ...(data ? { ok: true, data, reservationId: held.id, costMicro: cost, ...(res.orgId ? { orgId: res.orgId } : {}) } : refuse('unknown', `status ${res.status}: counted as spent`)), ...note };
}

const requestsProblem = (requests) => {
  const ids = Array.isArray(requests) ? requests.map((r) => r?.custom_id) : [];
  return ids.length && ids.every((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id ?? '')) && new Set(ids).size === ids.length ? null : 'the batch needs requests with unique custom_id values';
};

async function createBatch(s, { workload, requests, paths }) {
  const bad = requestsProblem(requests);
  if (bad) return refuse('body', bad);
  const ready = await prepare(s, workload, { requests }, (parsed) => parsed.requests.map((r) => r.params), paths);
  if (!ready.ok) return ready;
  const { pool, bytes, prices } = ready;
  const { requests: sent } = ready.sent;
  const changed = requestsProblem(sent);
  if (changed) return refuse('body', changed);
  const models = Object.fromEntries(sent.map((r) => [r.custom_id, r.params.model]));
  const microUsd = sent.reduce((total, r) => total + worstMicro(prices, r.params), 0);
  const held = hold(s, pool, { kind: 'batch', workload, models, microUsd, bodyHash: createHash('sha256').update(bytes).digest('hex') });
  if (!held.ok) return held;
  const file = stateFile(s.stateDir, pool);
  const res = await call(s, pool, { method: 'POST', path: '/v1/messages/batches', body: bytes });
  if (res.fault === 'no-key' || unbilled(res.status)) return { ...refuse('api', `status ${res.status}`), ...booked(() => release(file, held.id, io(s))) };
  const id = res.status === 200 ? parse(res.text)?.id : null;
  if (!BATCH_ID.test(id ?? '')) return refuse('unknown', 'the batch may exist: it stays reserved; run settle');
  return { ok: true, batchId: id, reservationId: held.id, ...booked(() => setBatchId(file, held.id, id, io(s))) };
}

/** The cost of an ended batch, or null unless the results name these requests, each readable, and no other: an attached id is typed. */
function batchCost(prices, models, text) {
  const lines = text.split('\n').filter((l) => l.trim()).map(parse);
  const byId = new Map(lines.map((l) => [l?.custom_id, l?.result]));
  if (byId.size !== Object.keys(models).length || lines.length !== byId.size) return null;
  let total = 0;
  for (const [id, model] of Object.entries(models)) {
    const result = byId.get(id);
    if (['errored', 'canceled', 'expired'].includes(result?.type)) continue;
    const cost = result?.type === 'succeeded' ? actualMicro(prices, model, result.message?.usage, BATCH_PRICE) : null;
    if (cost === null) return null;
    total += cost;
  }
  return total;
}

async function settleOne(s, pool, row, prices) {
  const get = async (apiPath) => {
    const res = await call(s, pool, { method: 'GET', path: apiPath });
    return res.status === 200 ? res.text : null;
  };
  const base = `/v1/messages/batches/${row.batchId}`;
  const status = parse((await get(base)) ?? '');
  if (status?.processing_status !== 'ended') return false;
  // An id that a person typed (attach) must name a batch made at the reservation time with the same request count. true | false | 'misfit'.
  if (row.attached && !fitsRow(row, status)) return 'misfit';
  const text = await get(`${base}/results`);
  const cost = text === null ? null : batchCost(prices, row.models, text);
  return cost === null ? false : bookBatch(stateFile(s.stateDir, pool), row.id, { batchId: row.batchId, microUsd: cost }, io(s)).ok;
}

const STUCK_MS = 15 * 60_000;
// A create can still be on its way: the send time-out plus a margin.
const IN_FLIGHT_MS = SEND_TIMEOUT_MS + 60_000;

/** Another batch of the same time that shares a custom_id: the results of one could pass for the other. */
const ambiguous = (row, state) => [...state.rows, ...state.open].some((other) => other.id !== row.id && other.kind === 'batch'
  && Math.abs(Date.parse(other.at) - Date.parse(row.at)) <= STUCK_MS && Object.keys(other.models ?? {}).some((id) => Object.hasOwn(row.models, id)));

/** A batch made just after the reservation, with the same request count. Both fields must be there. */
const fitsRow = (row, b) => {
  const wait = Date.parse(b?.created_at) - Date.parse(row.at);
  const count = Object.values(b?.request_counts ?? {}).reduce((total, v) => total + v, 0);
  return wait >= -60_000 && wait <= STUCK_MS && count === Object.keys(row.models).length;
};

/** Listed batches that can be this orphan: unknown to the ledger and a fit for the reservation. */
const candidatesOf = (row, listed, known) => listed.filter((b) => BATCH_ID.test(b.id ?? '') && !known.has(b.id) && fitsRow(row, b)).map((b) => b.id);

const MAX_PAGES = 10;

/** Every batch of the org, page by page. The order of the list is not trusted: the whole list is read. null: a page failed or the list is too long. */
async function listBatches(s, pool) {
  const listed = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await call(s, pool, { method: 'GET', path: `/v1/messages/batches?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}` });
    const body = res.status === 200 ? parse(res.text) : null;
    if (!Array.isArray(body?.data)) return null;
    listed.push(...body.data);
    if (!body.has_more) return listed;
    after = body.last_id ?? body.data.at(-1)?.id;
    if (!after) return null;
  }
  return null;
}

/** Lists the batches of the org, then attaches and settles an orphan only when one candidate's results carry its custom_ids. */
async function settleOrphan(s, pool, row, prices) {
  if (s.now() - Date.parse(row.at) <= IN_FLIGHT_MS) return { settled: false, candidates: [] };
  const listed = await listBatches(s, pool);
  const state = snapshot(stateFile(s.stateDir, pool), io(s));
  const known = new Set([...state.rows, ...state.open].map((r) => r.batchId));
  const candidates = candidatesOf(row, listed ?? [], known);
  if (!listed || candidates.length !== 1 || ambiguous(row, state)) return { settled: false, candidates };
  const done = await settleOne(s, pool, { ...row, batchId: candidates[0] }, prices);
  return { settled: done === true, candidates };
}

const faultText = (err) => String(err?.message ?? 'error').slice(0, 120);

/** Settles ended batches. An orphan with no single match, and an old sync reservation, are returned: they stay reserved. */
async function settle(s) {
  const level = await s.levelCheck();
  if (level) return refuse('level', level);
  let prices = null;
  try { prices = parse(readFileSync(s.pricesPath, 'utf8')); } catch { /* a missing file is refused below, like a broken one */ }
  // Broken, missing or old prices are no ledger fault: nothing can be priced, so nothing is tried.
  if (!prices || !(s.now() - Date.parse(prices.fetchedAt) <= PRICE_MAX_AGE_MS)) return refuse('prices', 'prices.json is stale or broken');
  const orphans = [];
  const stuck = [];
  const faulted = [];
  const misfit = [];
  let settled = 0;
  let open = 0;
  let faults = 0;
  for (const pool of Object.keys(POOLS)) {
    let state;
    try { state = snapshot(stateFile(s.stateDir, pool), io(s)); } catch (err) { faults += 1; faulted.push({ pool, id: null, reason: faultText(err) }); continue; }
    for (const row of state.open) {
      const seen = { pool, id: row.id, at: row.at, microUsd: row.microUsd };
      // One ledger fault leaves that reservation at its worst case and stops no other batch. The row is named, not lost.
      try {
        if (row.kind !== 'batch') {
          if (s.now() - Date.parse(row.at) > STUCK_MS) stuck.push(seen);
        } else if (!row.batchId) {
          const found = await settleOrphan(s, pool, row, prices);
          if (found.settled) settled += 1;
          else orphans.push({ ...seen, candidates: found.candidates });
        } else if (!BATCH_ID.test(row.batchId)) {
          open += 1;
        } else if (row.attached && ambiguous(row, state)) {
          open += 1;
          misfit.push({ ...seen, batchId: row.batchId, reason: 'another reservation shares its request ids' });
        } else {
          const done = await settleOne(s, pool, row, prices);
          if (done === true) settled += 1;
          else {
            open += 1;
            if (done === 'misfit') misfit.push({ ...seen, batchId: row.batchId, reason: 'the batch was not made at the reservation time with its request count' });
          }
        }
      } catch (err) { faults += 1; faulted.push({ ...seen, reason: faultText(err) }); }
    }
  }
  return { ok: true, settled, open, orphans, stuck, faults, faulted, misfit };
}

/** Finds the pool that holds an open reservation id. */
const poolOf = (s, id) => Object.keys(POOLS).find((p) => readState(stateFile(s.stateDir, p)).open.some((r) => r.id === id));

/** Books a reservation with no known result as spent in full (after Dave checks the Console). There is no release. */
function chargeOrphan(s, id) {
  const pool = poolOf(s, id);
  return pool ? record(stateFile(s.stateDir, pool), id, { status: 'unknown' }, io(s)) : refuse('no-reservation');
}

function attach(s, id, batchId) {
  const pool = poolOf(s, id);
  if (!pool || !BATCH_ID.test(batchId ?? '')) return refuse('no-reservation');
  const holds = (p) => { const { rows, open } = readState(stateFile(s.stateDir, p)); return [...rows, ...open].some((r) => r.batchId === batchId); };
  if (Object.keys(POOLS).some(holds)) return refuse('batch-held', 'a ledger already holds this batch id');
  return setBatchId(stateFile(s.stateDir, pool), id, batchId, io(s), { attached: true });
}

/** What one smoke call would cost and which gate is still open. It sends nothing and writes nothing. */
async function smokePlan(s, pool, body) {
  const { microUsd: cap, anchorDay } = POOLS[pool];
  const state = readState(stateFile(s.stateDir, pool));
  const { spent, reserved } = summarize(state, s.now(), anchorDay);
  const level = await s.levelCheck();
  const figure = s.requireConsole ? consoleProblem(state, s.now(), anchorDay) : null;
  // The same checks as a send, in the same order: workload, prices, body, scrub, level, key, Console figure. A refusal is named, not hidden.
  const checked = await prepare({ ...s, levelCheck: async () => level }, `api-smoke-${pool.toLowerCase()}`, body, (sent) => [sent], []);
  const prices = parse(readFileSync(s.pricesPath, 'utf8'));
  const priced = prices && s.now() - Date.parse(prices.fetchedAt) <= PRICE_MAX_AGE_MS && !bodyProblem(body, prices);
  const worst = priced ? worstMicro(prices, body) : null;
  const fits = worst !== null && worst <= cap * REQUEST_SHARE && spent + reserved + worst <= cap * STOP_SHARE;
  const blocked = checked.ok ? null : `${checked.reason}${checked.detail ? `: ${checked.detail}` : ''}`;
  return {
    ok: true, sent: false, pool, call: 'POST /v1/messages', model: body.model, maxTokens: body.max_tokens, worstUsd: worst === null ? null : worst / 1e6,
    cap: { capUsd: cap / 1e6, stopUsd: cap * STOP_SHARE / 1e6, spentUsd: spent / 1e6, reservedUsd: reserved / 1e6, afterUsd: worst === null ? null : (spent + reserved + worst) / 1e6 },
    keyPresent: Boolean(keyOf(s, pool)), level, console: figure, fits, blocked, ready: !blocked && fits,
  };
}

/** One minimal call per pool. The default is a plan. Only send === true sends, through the same path as any caller. */
async function smoke(s, { pool, send: go } = {}) {
  if (!Object.hasOwn(POOLS, pool ?? '')) return refuse('pool');
  const body = smokeBody();
  if (go !== true) return smokePlan(s, pool, body);
  const out = await send(s, { workload: `api-smoke-${pool.toLowerCase()}`, body, paths: [] });
  if (!out.ok) return out;
  // The cost is the one that send booked: a paid call never turns into a refusal because of a second read.
  const cost = out.costMicro ?? null;
  return { ok: true, sent: true, pool, model: body.model, usage: out.data.usage, costUsd: cost === null ? null : cost / 1e6, orgId: out.orgId ?? null, reservationId: out.reservationId, ...(out.ledgerWarning ? { ledgerWarning: out.ledgerWarning } : {}) };
}

/** Every ledger or id fault becomes a refusal: nothing that throws here may let a request go. */
const guarded = (fn) => async (...args) => {
  try { return await fn(...args); } catch (err) { return refuse('ledger', String(err?.message ?? 'error')); }
};

export function createApiCredits(options = {}) {
  const s = settings(options);
  if (s.live) Object.assign(s, { transport: sendLive, env: takeKeys() });
  return {
    root: s.root,
    send: guarded((req) => send(s, req)),
    createBatch: guarded((req) => createBatch(s, req)),
    settle: guarded(() => settle(s)),
    chargeOrphan: (id) => chargeOrphan(s, id),
    attach: (id, batchId) => attach(s, id, batchId),
    smoke: guarded((req) => smoke(s, req)),
  };
}

// ---------- CLI ----------

const flag = (argv, name) => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
/** A dollar amount typed as a plain number, else NaN: Number('') is 0. */
const amount = (argv) => (/^\d+(\.\d+)?$/.test(flag(argv, '--usd') ?? '') ? Number(flag(argv, '--usd')) : NaN);

function status(stateDir) {
  return Object.entries(POOLS).map(([pool, p]) => {
    const state = readState(stateFile(stateDir, pool));
    const { spent, reserved } = summarize(state, Date.now(), p.anchorDay);
    return { pool, period: periodOf(Date.now(), p.anchorDay), periodStartedChicago: periodStartChicago(Date.now(), p.anchorDay), spentUsd: spent / 1e6, reservedUsd: reserved / 1e6, capUsd: p.microUsd / 1e6, console: state.console, open: state.open.map(({ id, at, kind, batchId, microUsd }) => ({ id, at, kind, batchId, usd: microUsd / 1e6 })) };
  });
}

async function main(argv) {
  const stateDir = path.join(os.homedir(), '.claude', 'state');
  const [verb] = argv;
  if (verb === 'status') return status(stateDir);
  const offline = async () => { throw new Error('this verb sends nothing'); };
  if (verb === 'charge') return createApiCredits({ transport: offline, stateDir }).chargeOrphan(flag(argv, '--id'));
  if (verb === 'attach') return createApiCredits({ transport: offline, stateDir }).attach(flag(argv, '--id'), flag(argv, '--batch'));
  if (verb === 'correct' || verb === 'console') {
    // Dave's tap is read from the real store only: a moved store would hold a self-made tap.
    if (process.env[DECISIONS_ENV] || process.env[DECISION_LOG_ENV]) throw new Error(`${verb}: the decision store may not be moved`);
    if (verb === 'console') return storeConsole({ stateDir, pool: flag(argv, '--pool'), usd: amount(argv) });
    return correct({ stateDir, id: flag(argv, '--id'), usd: amount(argv) });
  }
  if (verb === 'settle' && argv.includes('--live')) return createApiCredits({ live: true }).settle();
  // smoke prints a plan. Only --send sends one call. The launcher (api-credits-launch.ps1) puts the pool key in this process.
  if (verb === 'smoke' && argv.includes('--live')) return createApiCredits({ live: true }).smoke({ pool: flag(argv, '--pool'), send: argv.includes('--send') });
  throw new Error('usage: api-credits.mjs status | console --pool A|B --usd N | settle --live | smoke --pool A|B --live [--send] | charge --id ID | attach --id ID --batch MSGBATCH | correct --id ID --usd N');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (out) => { process.stdout.write(`${JSON.stringify(out)}\n`); process.exitCode = out?.ok === false || out?.faults > 0 ? 1 : 0; },
    (err) => { process.stderr.write(`api-credits: ${err.message}\n`); process.exitCode = 2; },
  );
}

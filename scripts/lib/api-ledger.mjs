// The dollar ledger of the two API credit pools (card bg-api-seam). One state file per pool holds the spent rows AND the open
// reservations, so one lock and one rename move a reservation to a row: there is no crash window between the two.
// Money is whole micro-dollars (a price in USD per million tokens times a token count is micro-dollars).
// Every read or write fault throws LedgerError: the caller must not send.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { withLock } from '../github/lib/file-lock.mjs';

export const POOLS = Object.freeze({
  A: Object.freeze({ microUsd: 200_000_000, keyName: 'CCV3_ULTRA_API_KEY', anchorDay: 1 }),
  B: Object.freeze({ microUsd: 100_000_000, keyName: 'CCV3_MAX_API_KEY', anchorDay: 1 }),
});
export const STOP_SHARE = 0.9;
export const REQUEST_SHARE = 0.05;
const CONSOLE_MAX_AGE_MS = 8 * 86_400_000;
const CONSOLE_MAX_DRIFT = 5_000_000;

export class LedgerError extends Error {}

export const stateFile = (dir, pool) => path.join(dir, `api-credits-pool-${pool}.json`);

const CHICAGO = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The credit period of a time as YYYY-MM: the Chicago month, shifted so that it starts on the anchor day of the pool. */
export function periodOf(ms, anchorDay = 1) {
  const [y, m, d] = CHICAGO.format(new Date(ms)).split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1 - (d < anchorDay ? 1 : 0), 1));
  return at.toISOString().slice(0, 7);
}

const isMoney = (v) => Number.isInteger(v) && v >= 0;
const isTime = (v) => Number.isFinite(Date.parse(v));
const goodRow = (r) => isMoney(r?.microUsd) && isTime(r.at) && isTime(r.settledAt);
const goodOpen = (r) => isMoney(r?.microUsd) && isTime(r.at) && typeof r.id === 'string';

/** The state of one pool. A missing file is an empty ledger; anything else that is not a whole ledger throws. */
export function readState(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, rows: [], open: [], console: null };
    throw new LedgerError(`cannot read the ledger (${err.code})`);
  }
  let s;
  try { s = JSON.parse(text); } catch { throw new LedgerError('the ledger is not JSON'); }
  if (s?.version !== 1 || !Array.isArray(s.rows) || !Array.isArray(s.open) || !s.rows.every(goodRow) || !s.open.every(goodOpen)) throw new LedgerError('the ledger has a bad shape');
  return s;
}

function writeState(file, state, rename) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(state)}\n`);
    rename(tmp, file);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* harmless */ }
    throw new LedgerError(`the ledger write failed (${err.code ?? 'error'})`);
  }
}

/** Reads, changes and writes one pool state under its lock. fn returns the result; `save: false` in it skips the write. */
export function update(file, fn, { lockOpts = {}, rename = renameSync } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const out = withLock(file, lockOpts, () => {
    const state = readState(file);
    const result = fn(state);
    if (result.save !== false) writeState(file, state, rename);
    return { result };
  });
  if (!out.result) throw new LedgerError('the ledger lock stays held');
  return out.result;
}

const sum = (rows) => rows.reduce((total, r) => total + r.microUsd, 0);
const inPeriod = (row, period, anchorDay) => [row.at, row.settledAt].some((t) => periodOf(Date.parse(t), anchorDay) === period);

/** { spent, reserved } for the period of `now`. A row that was open across a boundary counts in both periods; open rows always count. */
export function summarize(state, now, anchorDay = 1) {
  const period = periodOf(now, anchorDay);
  return { spent: sum(state.rows.filter((r) => inPeriod(r, period, anchorDay))), reserved: sum(state.open) };
}

/** { ok: true, id } or { ok: false, reason: 'per-request' | 'cap' | 'duplicate-batch' }. `entry` is the reservation. */
export function reserve(file, entry, { now = Date.now(), anchorDay, ...io } = {}) {
  const pool = POOLS[entry.pool];
  if (!isMoney(entry.microUsd)) throw new LedgerError('the reservation has no price');
  return update(file, (state) => {
    if (entry.microUsd > pool.microUsd * REQUEST_SHARE) return { ok: false, reason: 'per-request', save: false };
    if (entry.bodyHash && state.open.some((r) => r.bodyHash === entry.bodyHash)) return { ok: false, reason: 'duplicate-batch', save: false };
    const { spent, reserved } = summarize(state, now, anchorDay ?? pool.anchorDay);
    if (spent + reserved + entry.microUsd > pool.microUsd * STOP_SHARE) return { ok: false, reason: 'cap', save: false };
    const id = randomUUID();
    state.open.push({ ...entry, id, at: new Date(now).toISOString() });
    return { ok: true, id };
  }, io);
}

/** Moves an open reservation to a spent row in one write. With no microUsd the whole reservation is spent. */
export function record(file, id, { microUsd, status }, { now = Date.now(), ...io } = {}) {
  return update(file, (state) => {
    const at = state.open.findIndex((r) => r.id === id);
    if (at < 0) return { ok: false, save: false };
    const [{ bodyHash, ...held }] = state.open.splice(at, 1);
    state.rows.push({ ...held, microUsd: microUsd ?? held.microUsd, status, settledAt: new Date(now).toISOString() });
    return { ok: true };
  }, io);
}

export const release = (file, id, io) => update(file, (state) => {
  state.open = state.open.filter((r) => r.id !== id);
  return { ok: true };
}, io);

export const setBatchId = (file, id, batchId, io) => update(file, (state) => {
  const row = state.open.find((r) => r.id === id);
  if (row) row.batchId = batchId;
  return { ok: Boolean(row), save: Boolean(row) };
}, io);

/** Stores the month-to-date figure that Dave read from the Console of this pool's org. */
export const setConsole = (file, pool, usd, now = Date.now(), io) => {
  if (!POOLS[pool] || !Number.isFinite(usd) || usd < 0) throw new LedgerError('the Console figure needs a pool and a dollar amount');
  return update(file, (state) => {
    state.console = { usd, at: new Date(now).toISOString() };
    return { ok: true };
  }, io);
};

/** null, or why a live call must not go: no Console figure, an old one, or one that differs from the ledger by over $5. */
export function consoleProblem(state, now, anchorDay = 1) {
  const c = state.console;
  if (!c || !Number.isFinite(c.usd) || !isTime(c.at)) return 'no Console figure is stored';
  const at = Date.parse(c.at);
  if (now - at > CONSOLE_MAX_AGE_MS) return 'the Console figure is more than 8 days old';
  const period = periodOf(at, anchorDay);
  const then = sum(state.rows.filter((r) => Date.parse(r.settledAt) <= at && inPeriod(r, period, anchorDay)));
  return Math.abs(c.usd * 1e6 - then) > CONSOLE_MAX_DRIFT ? 'the Console figure differs from the ledger by more than $5' : null;
}

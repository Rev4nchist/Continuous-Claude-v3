#!/usr/bin/env node
// The seat ledger (card seat-ledger-core, PR A): the one record of NEW seat facts. Old history stays in the old logs and is read there.
//
// One JSON file per row in ~/.claude/state/seat-ledger/rows. The file name starts with the epoch milliseconds (14 digits), so
// scripts/lib/seat-time.mjs stampFromName reads it. A row: { schema, kind, id, at, session, writer, supersedes?, fields, digest }.
// `at` is the clock at the write (a typed time is refused). `digest` is sha256 over the canonical JSON of the other keys: it shows
// a hand edit or a typing error, not a forgery. Free text is bounded, masked (scripts/lib/secret-mask.mjs) and capped at 600
// characters before it is written. Only the seat (the holder of lane re-program) writes; every other session reads.
//
//   seat-ledger.mjs ruling   --text <t> [--lane <id>]
//   seat-ledger.mjs withdraw --row <id> --reason <t>          the old row stays; the new row supersedes it
//   seat-ledger.mjs tap      --header <h> --label <l> [--unmatched]
//   seat-ledger.mjs ask open --text <t> | ask link --ask <id> --to <t> | ask close --ask <id> --note <t>
//   seat-ledger.mjs limit    --name <n> --value <v>
//   seat-ledger.mjs gate     --kind <KIND> --to <receiver> --text <t> [--head <hex>] [--ask <HH:mm|ISO>]
//                            one GATE line and one ledger row together; the same command twice writes one of each
//   seat-ledger.mjs purge    --row <id> | --match <regex> [--reason <t>]    removes rows, leaves a tombstone with ids only
//   seat-ledger.mjs read     [--kind <k>] [--json]             listed ids are masked; no output when the id list is unreadable
//   seat-ledger.mjs verify                                      every row: shape and digest
//
// Exit codes: 0 done, 1 a refusal of the data (missing row, nothing matched, bad rows), 2 usage, 3 not the seat or the id list is
// unreadable, 4 the scrub refused the text, 5 the ledger row is written but the GATE line is not (run the same command again).
//
// Test seams (SEAT_LEDGER_ALLOW_ENV=1 only; SEAT_LEDGER_DIR, _LOG, _SESSION_ID, _LANE_CLI, _IDS_FILE): a stand-in decides who the seat is
// and where the files are only while the store folder is a scratch folder that is not the real store.
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { formatLine } from './gate-lines.mjs';
import { countListed, maskListed, readIdList } from './board-mask.mjs';
import { boundedForMask, maskSecrets } from '../lib/secret-mask.mjs';

const SCHEMA = 1;
const MASTER_LANE = 're-program';
const TEXT_CAP = 600;
const RENAME_TRIES = 8;
const GATE_WINDOW_MS = 60_000;
const ID_RE = /^sl-\d+-[0-9a-f]{6}$/;
const TOP_KEYS = ['schema', 'kind', 'id', 'at', 'session', 'writer', 'supersedes', 'fields', 'digest'];
const REQUIRED_KEYS = ['schema', 'kind', 'id', 'at', 'session', 'writer', 'fields', 'digest'];
/** The fields each kind may carry. A key outside the list fails verify. */
const FIELDS = {
  ruling: ['text', 'lane'],
  withdraw: ['reason'],
  tap: ['header', 'label', 'matched'],
  'ask-open': ['text'],
  'ask-link': ['ask', 'to'],
  'ask-close': ['ask', 'note'],
  limit: ['name', 'value'],
  purge: ['purged', 'count', 'reason'],
  gate: ['gate_line', 'kind', 'to', 'head', 'ask', 'text', 'key'],
};

class Refusal extends Error { constructor(code, message) { super(message); this.code = code; } }
const usage = (m) => new Refusal(2, m);
const notSeat = (m) => new Refusal(3, m);
const fail = (m) => new Refusal(1, m);

// ---------- seams and paths ----------

const seamsOn = (env) => env.SEAT_LEDGER_ALLOW_ENV === '1';
const seam = (env, name) => (seamsOn(env) ? env[name] || '' : '');
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The row store: the seam folder when the seams are on, else ~/.claude/state/seat-ledger/rows. */
export function storeDir(env = process.env) {
  return seam(env, 'SEAT_LEDGER_DIR') || path.join(os.homedir(), '.claude', 'state', 'seat-ledger', 'rows');
}

/** The path with links resolved as far as it exists, so a junction or a .. cannot hide where it points. */
function realOf(p) {
  let current = path.resolve(p);
  const tail = [];
  for (;;) {
    try { return path.join(realpathSync.native(current), ...tail); } catch { /* not there yet: try the parent */ }
    const parent = path.dirname(current);
    if (parent === current) return path.resolve(p);
    tail.unshift(path.basename(current));
    current = parent;
  }
}

function homes() {
  const list = [os.homedir()];
  try { list.push(os.userInfo().homedir); } catch { /* no passwd entry: the environment home alone */ }
  return list;
}

const isInside = (root, p) => { const rel = path.relative(root, p); return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)); };

/** True only when SEAT_LEDGER_DIR is set and lies outside the real store (and is no UNC path): only then may a stand-in decide anything. */
function scratchStore(env) {
  const dir = seam(env, 'SEAT_LEDGER_DIR');
  if (!dir || /^[\\/]{2}/.test(dir)) return false;
  const target = realOf(dir);
  return homes().every((home) => !isInside(realOf(path.join(home, '.claude', 'state', 'seat-ledger')), target));
}

/** A seam value is read only from a scratch store. */
const standIn = (env, name) => (scratchStore(env) ? env[name] || '' : '');

function checkStore(env) {
  if (seam(env, 'SEAT_LEDGER_DIR') && !scratchStore(env)) throw usage('the seam folder is not a scratch folder (it is, or resolves into, the live store or a UNC path); nothing done');
}

/** The primary checkout: the seat log and the listed id list live there, a worktree does not hold them. */
function primaryRoot() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true, cwd: HERE });
  const common = r.status === 0 ? r.stdout.trim().replace(/\\/g, '/') : '';
  return common ? common.replace(/\/\.git\/?$/, '') : process.cwd();
}

const defaultLog = () => path.join(primaryRoot(), '.claudedocs', 'coordination', 'milestones', 're-program.md');

/** The seat log for the gate verb. With the seams on a scratch log is required; it is never the live seat log. */
function logPath(env) {
  if (!seamsOn(env)) return defaultLog();
  const log = env.SEAT_LEDGER_LOG || '';
  if (!log) throw usage('SEAT_LEDGER_LOG is required while SEAT_LEDGER_ALLOW_ENV=1 (a test passes a scratch log, never the live seat log)');
  if (path.resolve(log).toLowerCase() === path.resolve(defaultLog()).toLowerCase()) throw usage('SEAT_LEDGER_LOG names the live seat log; use a scratch file');
  return log;
}

// ---------- rows ----------

function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

const digestOf = (row) => { const { digest, ...rest } = row; return createHash('sha256').update(canon(rest)).digest('hex'); };
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const scalar = (v) => ['string', 'number', 'boolean'].includes(typeof v) || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** { ok, problems } for one stored row: the keys, the kind, the fields and the digest. */
export function verifyRow(row) {
  if (!isObject(row)) return { ok: false, problems: ['the row is not an object'] };
  const out = [];
  if ('script' in row) out.push('not a seat-ledger row (it has the seat-facts shape)');
  for (const k of Object.keys(row)) if (!TOP_KEYS.includes(k) && k !== 'script') out.push(`unknown key ${k}`);
  for (const k of REQUIRED_KEYS) if (!(k in row)) out.push(`missing key ${k}`);
  if ('schema' in row && row.schema !== SCHEMA) out.push(`schema ${JSON.stringify(row.schema)} is not ${SCHEMA}`);
  if ('kind' in row && !FIELDS[row.kind]) out.push('unknown kind');
  if ('id' in row && !ID_RE.test(String(row.id))) out.push('bad id');
  if ('at' in row && Number.isNaN(Date.parse(row.at))) out.push('bad at');
  if (isObject(row.fields) && FIELDS[row.kind]) {
    for (const [k, v] of Object.entries(row.fields)) {
      if (!FIELDS[row.kind].includes(k)) out.push(`unknown field ${k} for ${row.kind}`);
      else if (!scalar(v)) out.push(`field ${k} must be text, a number, a flag or a list of text`);
    }
  } else if ('fields' in row) out.push('fields must be an object');
  if (REQUIRED_KEYS.every((k) => k in row) && row.digest !== digestOf(row)) out.push('digest does not match the row (edited by hand, or a typing error)');
  return { ok: out.length === 0, problems: out };
}

/** Every row file of the store, oldest name first: { good: [{ name, row }], bad: [{ name, problems }] }. A bad file never throws. */
function scanStore(env) {
  const dir = storeDir(env);
  const out = { good: [], bad: [] };
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    let row;
    try { row = JSON.parse(readFileSync(path.join(dir, name), 'utf8')); } catch (err) { out.bad.push({ name, problems: [`cannot be parsed: ${String(err.message).split('\n')[0]}`] }); continue; }
    const v = verifyRow(row);
    if (v.ok) out.good.push({ name, row }); else out.bad.push({ name, problems: v.problems });
  }
  return out;
}

const sessionIdOf = (env) => standIn(env, 'SEAT_LEDGER_SESSION_ID') || env.CLAUDE_CODE_SESSION_ID || '';
const laneCliPath = (env) => standIn(env, 'SEAT_LEDGER_LANE_CLI') || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
const runLaneCli = (env, args) => spawnSync(process.execPath, [laneCliPath(env), ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env });

/** The writer { sessionId, writer } when this session holds lane re-program; throws exit 3 otherwise. */
function requireSeat(env) {
  const sessionId = sessionIdOf(env);
  if (!sessionId) throw notSeat('no session id: only the seat session writes the ledger');
  const r = runLaneCli(env, ['board', '--json']);
  if (r.error || r.status !== 0) throw notSeat('the lane board cannot be read, so the seat cannot be proved; nothing written');
  let data;
  try { data = JSON.parse(r.stdout); } catch { throw notSeat('the lane board output is not JSON; nothing written'); }
  const lane = (Array.isArray(data) ? data : data.lanes ?? []).find((l) => l?.id === MASTER_LANE);
  if (!lane || lane.owner_session_id !== sessionId) throw notSeat(`only the seat session (the holder of lane ${MASTER_LANE}) writes the ledger`);
  const who = runLaneCli(env, ['whoami']);
  const first = who.status === 0 ? String(who.stdout).split('\n')[0].trim() : '';
  return { sessionId, writer: first || `session #${sessionId.slice(0, 8)}` };
}

/** Free text, ready to store: bounded, masked, on one line, capped. Throws exit 4 when the mask is not stable (a secret shape is left). */
function cleanText(raw, cap = TEXT_CAP) {
  const masked = maskSecrets(boundedForMask(raw));
  if (maskSecrets(masked) !== masked) throw new Refusal(4, 'the secret scrub is not stable on this text; nothing written');
  const line = masked.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length > cap ? `${line.slice(0, cap - 3)}...` : line;
}

/** Writes one row (temp file, then rename). Returns { id, name, row }. */
function writeLedgerRow(env, seat, kind, fields, supersedes) {
  const dir = storeDir(env);
  mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const id = `sl-${now}-${randomBytes(3).toString('hex')}`;
  const base = JSON.parse(JSON.stringify({ schema: SCHEMA, kind, id, at: new Date(now).toISOString(), session: seat.sessionId.slice(0, 8), writer: seat.writer, supersedes, fields }));
  const row = { ...base, digest: digestOf(base) };
  const nonce = `${process.pid}-${randomBytes(4).toString('hex')}`;
  const name = `${String(now).padStart(14, '0')}-${kind}-${id.slice(-6)}-${nonce}.json`;
  const tmp = path.join(dir, `.tmp-${nonce}`);
  writeFileSync(tmp, `${JSON.stringify(row, null, 2)}\n`);
  for (let i = 1; ; i += 1) {
    try { renameSync(tmp, path.join(dir, name)); break; } catch (err) {
      if (i >= RENAME_TRIES) { rmSync(tmp, { force: true }); throw err; }
      sleepMs(20 * i);
    }
  }
  return { id, name, row };
}

// ---------- verbs ----------

const goodRows = (env) => scanStore(env).good.map((g) => g.row);
const byId = (rows, id) => rows.find((r) => r.id === id);
const isWithdrawn = (rows, id) => rows.some((r) => r.kind === 'withdraw' && r.supersedes === id);
const isClosed = (rows, id) => rows.some((r) => r.kind === 'ask-close' && r.fields.ask === id);

function doWrite(env, kind, fields, supersedes) {
  checkStore(env);
  const seat = requireSeat(env);
  const w = writeLedgerRow(env, seat, kind, fields, supersedes);
  console.log(`${kind} ${w.id}`);
  return 0;
}

function withdraw(env, a) {
  checkStore(env);
  const seat = requireSeat(env);
  const rows = goodRows(env);
  const target = byId(rows, a.row);
  if (!target) throw fail(`no row ${String(a.row).slice(0, 40)} to withdraw`);
  if (['withdraw', 'purge'].includes(target.kind)) throw fail('a withdrawal or a purge cannot be withdrawn');
  if (isWithdrawn(rows, a.row)) throw fail('that row is already withdrawn');
  const w = writeLedgerRow(env, seat, 'withdraw', { reason: cleanText(a.reason) }, a.row);
  console.log(`withdraw ${w.id} supersedes ${a.row}`);
  return 0;
}

function ask(env, sub, a) {
  checkStore(env);
  if (sub === 'open') return doWrite(env, 'ask-open', { text: cleanText(a.text) });
  const seat = requireSeat(env);
  const rows = goodRows(env);
  const open = byId(rows, a.ask);
  if (!open || open.kind !== 'ask-open') throw fail('no such open ask');
  if (isClosed(rows, a.ask)) throw fail('that ask is already closed');
  const fields = sub === 'link' ? { ask: a.ask, to: cleanText(a.to, 200) } : { ask: a.ask, note: cleanText(a.note) };
  const w = writeLedgerRow(env, seat, sub === 'link' ? 'ask-link' : 'ask-close', fields);
  console.log(`ask-${sub} ${w.id}`);
  return 0;
}

function gate(env, a) {
  const nowMs = Date.now();
  const offsetAt = (ms) => -new Date(ms).getTimezoneOffset();
  let line;
  try { line = formatLine({ kind: a.kind, to: a.to, head: a.head, ask: a.ask }, { nowMs, offsetMin: offsetAt(nowMs), offsetAt }); } catch (err) { throw usage(err.message); }
  const log = logPath(env);
  checkStore(env);
  const seat = requireSeat(env);
  const text = cleanText(a.text);
  const key = createHash('sha256').update(canon([a.kind, a.to, a.head ?? '', a.ask ?? '', text])).digest('hex').slice(0, 16);
  const same = goodRows(env).find((r) => r.kind === 'gate' && r.fields.key === key && nowMs - Date.parse(r.at) < GATE_WINDOW_MS);
  const stored = same ? same.fields.gate_line : line;
  const logText = existsSync(log) ? readFileSync(log, 'utf8') : '';
  if (same && logText.split(/\r?\n/).includes(stored)) { console.log(`already written ${same.id}`); return 0; }
  const row = same ?? writeLedgerRow(env, seat, 'gate', { gate_line: line, kind: a.kind, to: a.to, head: a.head ?? '-', ask: a.ask ?? '-', text, key }).row;
  try {
    mkdirSync(path.dirname(log), { recursive: true });
    appendFileSync(log, `${logText && !logText.endsWith('\n') ? '\n' : ''}${stored}\n`);
  } catch (err) { throw new Refusal(5, `the ledger row ${row.id} is written but the GATE line is not (${String(err.message).split('\n')[0]}); run the same command again`); }
  console.log(`${same ? 'repaired' : 'gate'} ${row.id} ${stored}`);
  return 0;
}

function purge(env, a) {
  checkStore(env);
  if (!a.row && !a.match) throw usage('purge needs --row <id> or --match <regex>');
  let re = null;
  if (a.match) {
    if (a.match.length < 3 || a.match.length > 200) throw usage('--match must be 3 to 200 characters');
    try { re = new RegExp(a.match); } catch { throw usage('--match is not a valid regex'); }
  }
  const seat = requireSeat(env);
  const dir = storeDir(env);
  const hits = [];
  for (const name of existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : []) {
    const text = readFileSync(path.join(dir, name), 'utf8');
    let row = null;
    try { row = JSON.parse(text); } catch { /* an unreadable file may still hold the text */ }
    if (row?.kind === 'purge') continue;
    const id = row?.id ?? name;
    if ((a.row && id === a.row) || (re && re.test(text))) hits.push({ name, id });
  }
  if (hits.length === 0) throw fail('nothing matched; nothing removed');
  const ids = hits.map((h) => h.id);
  writeLedgerRow(env, seat, 'purge', { purged: ids, count: ids.length, ...(a.reason ? { reason: cleanText(a.reason, 200) } : {}) });
  for (const h of hits) rmSync(path.join(dir, h.name), { force: true });
  console.log(`purged ${ids.length} row(s): ${ids.join(' ')}`);
  return 0;
}

/** The listed ids for the mask: the stand-in file with the seams on, else the list of the primary checkout (what render-board reads). */
function listedIds(env) {
  try {
    const file = standIn(env, 'SEAT_LEDGER_IDS_FILE');
    if (file) return JSON.parse(readFileSync(file, 'utf8'));
    return readIdList(primaryRoot());
  } catch { throw notSeat('the listed id list could not be read; nothing printed'); }
}

function read(env, a) {
  checkStore(env);
  const rows = goodRows(env).filter((r) => !a.kind || r.kind === a.kind);
  const all = goodRows(env);
  const entries = rows.map((r) => { const w = all.find((x) => x.kind === 'withdraw' && x.supersedes === r.id); return w ? { ...r, superseded_by: w.id } : r; });
  const text = a.json
    ? JSON.stringify(entries, null, 2)
    : entries.map((r) => `${r.at} ${r.kind} ${r.id}${r.superseded_by ? ` superseded_by=${r.superseded_by}` : ''} ${Object.entries(r.fields).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : v}`).join(' ')}`).join('\n');
  const ids = listedIds(env);
  const masked = maskListed(text, ids).text;
  if (countListed(masked, ids) !== 0) throw notSeat('a listed id is left after the mask; nothing printed');
  console.log(masked);
  return 0;
}

function verify(env) {
  checkStore(env);
  const { good, bad } = scanStore(env);
  console.log(`store: ${storeDir(env)}`);
  for (const b of bad) console.log(`bad ${b.name}: ${b.problems.join('; ')}`);
  console.log(bad.length ? `${bad.length} bad, ${good.length} ok` : `ok ${good.length} rows`);
  return bad.length ? 1 : 0;
}

// ---------- arguments ----------

const SPEC = {
  ruling: { values: ['text', 'lane'], need: ['text'] },
  withdraw: { values: ['row', 'reason'], need: ['row', 'reason'] },
  tap: { values: ['header', 'label'], switches: ['unmatched'], need: ['header', 'label'] },
  'ask open': { values: ['text'], need: ['text'] },
  'ask link': { values: ['ask', 'to'], need: ['ask', 'to'] },
  'ask close': { values: ['ask', 'note'], need: ['ask', 'note'] },
  limit: { values: ['name', 'value'], need: ['name', 'value'] },
  gate: { values: ['kind', 'to', 'head', 'ask', 'text'], need: ['kind', 'to', 'text'] },
  purge: { values: ['row', 'match', 'reason'], need: [] },
  read: { values: ['kind'], switches: ['json'], need: [] },
  verify: { values: [], need: [] },
};

function parse(argv) {
  const sub = argv[0] === 'ask' ? `ask ${argv[1] ?? ''}` : argv[0];
  const spec = SPEC[sub];
  if (!spec) throw usage(`usage: seat-ledger.mjs ${Object.keys(SPEC).join(' | ')} (see the header of this file)`);
  const a = {};
  for (let i = argv[0] === 'ask' ? 2 : 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw usage(`unexpected argument "${arg.slice(0, 20)}"`);
    const k = arg.slice(2);
    if ((spec.switches ?? []).includes(k)) { a[k] = true; continue; }
    if (!spec.values.includes(k)) throw usage(`unknown flag --${k.slice(0, 20)} for ${sub}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw usage(`--${k} needs a value`);
    a[k] = v;
    i += 1;
  }
  for (const k of spec.need) if (a[k] === undefined || a[k] === '') throw usage(`${sub} needs --${k}`);
  return { sub, a };
}

export function main(argv, env = process.env) {
  try {
    const { sub, a } = parse(argv);
    switch (sub) {
      case 'ruling': return doWrite(env, 'ruling', { text: cleanText(a.text), ...(a.lane ? { lane: cleanText(a.lane, 80) } : {}) });
      case 'withdraw': return withdraw(env, a);
      case 'tap': return doWrite(env, 'tap', { header: cleanText(a.header, 200), label: cleanText(a.label, 200), matched: !a.unmatched });
      case 'ask open': case 'ask link': case 'ask close': return ask(env, sub.split(' ')[1], a);
      case 'limit': return doWrite(env, 'limit', { name: cleanText(a.name, 80), value: cleanText(a.value, 120) });
      case 'gate': return gate(env, a);
      case 'purge': return purge(env, a);
      case 'read': return read(env, a);
      default: return verify(env);
    }
  } catch (err) {
    if (err instanceof Refusal) { console.error(`seat-ledger: ${err.message}`); return err.code; }
    console.error(`seat-ledger: ${String(err?.message ?? err).split('\n')[0]}`);
    return 1;
  }
}

function isEntry() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return import.meta.url === pathToFileURL(process.argv[1]).href; }
}
if (isEntry()) process.exitCode = main(process.argv.slice(2));

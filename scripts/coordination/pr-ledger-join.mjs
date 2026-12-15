#!/usr/bin/env node
/**
 * pr-ledger-join -- one record per landed PR, joined from the telemetry stores, as a baseline (card pr-ledger-join).
 * Plan: .claudedocs/e2e-pr-ledger-join/plan.md. It opens every store for reading only and writes one file, --out.
 *
 * Usage: node pr-ledger-join.mjs [--lands 30] [--repo owner/name] [--state-dir D] [--transcripts D] [--root D] [--out F]
 *   --root        the checkout with the merge commits and the listed-id list (default: the primary checkout of this script)
 *   --repo        default: the repository of the `fork` remote of --root
 *
 * Joins: land-outcomes is the spine; runs.jsonl by an 8 character prefix of a branch commit; the decision log by PR and repo; asks by the
 * session of those decision rows, from the first pre-pr start to the land; pr-spend by PR and repo; escapes by the blamed merge commit.
 * Output: our PR numbers, ISO times, counts, durations and fixed words. No free text, session id or sha.
 * A land whose number is listed is dropped and counted. A listed id in any string field refuses the whole output.
 * Plain counts are not checked: a count can equal an id by chance.
 * sources.asks.unreadable counts the transcripts the ask ledger could not read. It is shown in the summary and never stops the run:
 * one file too big to read would otherwise block every run. A per-PR ask count can be too low by what those files held.
 * Exit: 0 ok | 1 usage | 2 a store is missing, unreadable, empty or (runs, decisions, asks) joins no land | 3 the listed-id list is not
 * readable, or an id reached a string field | 4 internal error.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { countListed, readIdList } from './board-mask.mjs';
import { decisionLogRead } from '../github/lib/decisions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASK_LEDGER = path.join(HERE, 'ask-ledger.mjs');
const STORES = {
  lands: 'land-outcomes.jsonl', runs: 'run-locks/runs.jsonl', decisions: 'ccv3-mods/decision-log.jsonl',
  spend: 'lane-dash/pr-spend.json', escapes: 'review-engine/escapes.jsonl',
};
const MUST_MATCH = ['runs', 'decisions', 'asks'];
// land-pr.ps1: readers count these two as lands made by the land step and skip "merged-elsewhere".
const LANDED = ['ok', 'failed-but-merged'];
const WORD = /^[A-Za-z][A-Za-z-]{0,30}$/;
const FLAGS = ['--lands', '--repo', '--state-dir', '--transcripts', '--root', '--out'];

class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const word = (v) => (typeof v === 'string' && WORD.test(v) ? v : 'other');
const num = (v) => (Number.isFinite(v) ? v : 0);
const sum = (xs) => Math.round(xs.reduce((a, x) => a + num(x), 0) * 10) / 10;
const tally = (xs) => xs.reduce((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});
const iso = (ms) => new Date(ms).toISOString();

export function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!FLAGS.includes(argv[i]) || argv[i + 1] === undefined) throw new Refusal(1, `usage: ${FLAGS.join(' <v> ')} <v>`);
    a[argv[i].slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[i + 1];
  }
  a.lands = a.lands === undefined ? 30 : Number(a.lands);
  if (!Number.isInteger(a.lands) || a.lands < 1) throw new Refusal(1, '--lands is not a whole number above 0');
  return a;
}

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function primaryRoot() {
  try { return path.dirname(git(HERE, ['rev-parse', '--path-format=absolute', '--git-common-dir'])); } catch { return path.join(HERE, '..', '..'); }
}

function repoOf(root) {
  let url = '';
  try { url = git(root, ['remote', 'get-url', 'fork']); } catch { /* no fork remote */ }
  const m = url.replace(/\.git$/, '').match(/[:/]([^/:]+\/[^/]+)$/);
  if (!m) throw new Refusal(1, 'no repository: give --repo owner/name (the checkout has no usable fork remote)');
  return m[1];
}

/** The decision log rotates into dated files: read the archives and the current file, and refuse a file that cannot be read. */
function readDecisions(stateDir) {
  const log = decisionLogRead({ file: path.join(stateDir, STORES.decisions) });
  if (!log.exists || log.unreadable.length) throw new Refusal(2, 'decisions: the store is missing or unreadable');
  if (!log.rows.length) throw new Refusal(2, 'decisions: the store has no row');
  return { rows: log.rows, doc: null };
}

function readStore(stateDir, name) {
  if (name === 'decisions') return readDecisions(stateDir);
  let text;
  try { text = fs.readFileSync(path.join(stateDir, STORES[name]), 'utf8'); } catch { throw new Refusal(2, `${name}: the store is missing or unreadable`); }
  let rows;
  let doc = null;
  if (STORES[name].endsWith('.json')) {
    try { doc = JSON.parse(text); rows = doc.rows; } catch { throw new Refusal(2, `${name}: the store is not JSON`); }
  } else {
    rows = text.split(/\r?\n/).flatMap((line) => { try { return line.trim() ? [JSON.parse(line)] : []; } catch { return []; } });
  }
  rows = Array.isArray(rows) ? rows.filter((r) => r && typeof r === 'object') : [];
  if (!rows.length) throw new Refusal(2, `${name}: the store has no row`);
  return { rows, doc };
}

/** The newest N lands of one repository, oldest first. The last row of a PR wins. */
function lastLands(rows, repo, count) {
  const byPr = new Map();
  for (const r of rows) if (r.repo === repo && LANDED.includes(r.mergeCall) && Number.isInteger(r.pr) && Number.isFinite(Date.parse(r.ts))) byPr.set(r.pr, r);
  return [...byPr.values()].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).slice(-count);
}

/** The commits the merge brought in. A land with no second parent (or an unknown commit) has its head only. */
function branchCommits(root, land) {
  try {
    const list = git(root, ['rev-list', `${land.mergeSha}^1..${land.mergeSha}^2`]).split('\n').filter(Boolean);
    if (list.length) return list;
  } catch { /* not a merge commit here */ }
  return typeof land.headSha === 'string' ? [land.headSha] : [];
}

function runsOf(rows, commits) {
  const mine = rows.filter((r) => r.kind !== 'hook-build' && typeof r.head === 'string' && r.head.length >= 7 && commits.some((c) => c.startsWith(r.head)));
  if (!mine.length) return null;
  const starts = mine.filter((r) => r.event === 'start' && Number.isFinite(r.ts));
  const ends = mine.filter((r) => r.event === 'end');
  return {
    starts: starts.length, results: tally(ends.map((r) => word(r.result))), waits: mine.filter((r) => r.event === 'wait').length,
    minutes: sum(ends.map((r) => r.minutes)), firstStartAt: starts.length ? iso(Math.min(...starts.map((r) => r.ts))) : null,
  };
}

function decisionsOf(rows, land) {
  const mine = rows.filter((r) => r.pr === land.pr && r.repo === land.repo);
  const sessions = new Set(mine.map((r) => String(r.session ?? '').slice(0, 8)).filter((s) => s.length === 8));
  return { decisions: mine.length ? { total: mine.length, steps: tally(mine.map((r) => word(r.step))) } : null, sessions };
}

function askRows(a, root, since) {
  const args = [ASK_LEDGER, '--root', root, '--since', iso(since)];
  if (a.transcripts) args.push('--dir', a.transcripts);
  try {
    const out = execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
    const j = JSON.parse(out);
    // A transcript the ledger could not read (too big for one string, no access) is counted, never named. The run does not stop on it.
    return { rows: j.rows, unreadable: Number.isInteger(j.unreadable) && j.unreadable >= 0 ? j.unreadable : 0 };
  } catch (e) {
    if (e.status === 3) throw new Refusal(3, 'asks: the ask ledger refused its output (listed ids)');
    throw new Refusal(2, 'asks: the ask ledger gave no row');
  }
}

/** The asks of one land: its sessions, from the first pre-pr start to the land. */
function asksInWindow(rows, j) {
  const from = j.runs?.firstStartAt ? Date.parse(j.runs.firstStartAt) : null;
  if (from === null || !j.sessions.size) return null;
  return rows.filter((r) => j.sessions.has(String(r.session).slice(0, 8)) && r.askedAt >= from && r.askedAt <= Date.parse(j.land.ts));
}

function askSummary(mine, uses) {
  return {
    count: mine.length, taps: mine.filter((r) => r.answerKind === 'tap').length, typed: mine.filter((r) => r.answerKind === 'typed').length,
    waitSecTotal: sum(mine.map((r) => r.waitSec)), waitSecMax: mine.reduce((m, r) => Math.max(m, num(r.waitSec)), 0),
    shared: mine.filter((r) => uses.get(`${r.toolUseId}:${r.qIndex}`) > 1).length,
  };
}

function spendOf(spend, land) {
  const row = spend.rows.find((r) => r.pr === land.pr && r.repo === land.repo);
  if (!row) {
    const exported = Date.parse(spend.doc?.exportedAt);
    return { spend: null, spendMissing: Date.parse(land.ts) > exported ? 'landed-after-export' : 'no-row' };
  }
  const c = row.coderabbit;
  const e = row.engine;
  return { spend: {
    coderabbit: c ? { usd: num(c.usd), rounds: num(c.rounds), files: num(c.files) } : null,
    engine: e ? { runs: num(e.runs), timedOut: num(e.timedOut) } : null,
  } };
}

/** Distinct fix commits that blame this land's merge commit. Early data: a young land has had little time to be blamed. */
function escapesOf(rows, land) {
  const mine = rows.filter((r) => r.blamedMergeSha === land.mergeSha);
  return { all: new Set(mine.map((r) => r.fixSha)).size, primary: new Set(mine.filter((r) => r.primary !== false).map((r) => r.fixSha)).size };
}

function record(j, uses, spend, escapes, now) {
  const { land } = j;
  return {
    pr: land.pr, landedAt: iso(Date.parse(land.ts)), ageHours: Math.round((now - Date.parse(land.ts)) / 360000) / 10,
    land: {
      method: word(land.method), reviewers: Array.isArray(land.reviewers) ? land.reviewers.map(word) : null,
      crRounds: Number.isFinite(land.crRounds) ? land.crRounds : null, ignoreReview: land.ignoreReview === true,
      openMajors: Number.isFinite(land.openMajors?.count) ? land.openMajors.count : null,
    },
    runs: j.runs, decisions: j.decisions, asks: j.asks === null ? null : askSummary(j.asks, uses),
    ...spendOf(spend, land), escapes: escapesOf(escapes.rows, land),
  };
}

const strings = (v) => {
  if (typeof v === 'string') return [v];
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)]);
  return [];
};

/** --out must not land inside a source folder, by its real path where the folder exists. */
function checkOut(out, sources) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { const up = path.dirname(p); return up === p ? p : path.join(real(up), path.basename(p)); } };
  const norm = (p) => (process.platform === 'win32' ? real(p).toLowerCase() : real(p));
  const target = norm(path.resolve(out));
  for (const dir of sources) if (target.startsWith(norm(path.resolve(dir)) + path.sep)) throw new Refusal(1, '--out is inside a source folder');
  return path.resolve(out);
}

export function build(a, now = Date.now()) {
  const root = path.resolve(a.root || primaryRoot());
  const stateDir = path.resolve(a.stateDir || path.join(os.homedir(), '.claude', 'state'));
  const out = checkOut(a.out || path.join(root, '.claudedocs', 'e2e-pr-ledger-join', 'pr-ledger-baseline.json'),
    [stateDir, a.transcripts || path.join(os.homedir(), '.claude', 'projects')]);
  let ids;
  try { ids = readIdList(root); } catch { throw new Refusal(3, 'the listed-id list of this root could not be read; no output'); }
  const repo = a.repo || repoOf(root);
  const stores = Object.fromEntries(Object.keys(STORES).map((name) => [name, readStore(stateDir, name)]));

  const all = lastLands(stores.lands.rows, repo, a.lands);
  const lands = all.filter((l) => countListed(`PR #${l.pr}`, ids) === 0 && countListed(String(l.pr), ids) === 0);
  if (!lands.length) throw new Refusal(2, 'lands: no land of this repository');

  const joined = lands.map((land) => ({ land, runs: runsOf(stores.runs.rows, branchCommits(root, land)), ...decisionsOf(stores.decisions.rows, land) }));
  const starts = joined.map((j) => Date.parse(j.runs?.firstStartAt)).filter(Number.isFinite);
  const { rows: asked, unreadable } = starts.length ? askRows(a, root, Math.min(...starts)) : { rows: [], unreadable: 0 };
  const uses = new Map();
  for (const j of joined) {
    j.asks = asksInWindow(asked, j);
    for (const r of j.asks ?? []) uses.set(`${r.toolUseId}:${r.qIndex}`, (uses.get(`${r.toolUseId}:${r.qIndex}`) ?? 0) + 1);
  }

  const rows = joined.map((j) => record(j, uses, stores.spend, stores.escapes, now));
  const matched = (test) => rows.filter(test).length;
  const sources = {
    lands: { read: stores.lands.rows.length, matched: rows.length },
    runs: { read: stores.runs.rows.length, matched: matched((r) => r.runs) },
    decisions: { read: stores.decisions.rows.length, matched: matched((r) => r.decisions) },
    asks: { read: asked.length, matched: matched((r) => r.asks && r.asks.count > 0), unreadable },
    spend: { read: stores.spend.rows.length, matched: matched((r) => r.spend) },
    escapes: { read: stores.escapes.rows.length, matched: matched((r) => r.escapes.all > 0) },
  };
  const empty = MUST_MATCH.filter((name) => sources[name].matched === 0);
  if (empty.length) throw new Refusal(2, `no land joins: ${empty.join(', ')}; no output`);

  const exported = Date.parse(stores.spend.doc?.exportedAt);
  const doc = {
    schema: 1, generatedAt: iso(now), repo, asked: a.lands, excluded: all.length - lands.length,
    spendExportedAt: Number.isFinite(exported) ? iso(exported) : null, sources, rows,
  };
  if (strings(doc).some((s) => countListed(s, ids) > 0)) throw new Refusal(3, 'a listed id reached a string field; no output');
  return { doc, out };
}

export function main(argv) {
  try {
    const { doc, out } = build(parseArgs(argv));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`);
    for (const [name, s] of Object.entries(doc.sources)) {
      console.log(`${name}: read ${s.read}, matched ${s.matched} of ${doc.rows.length} lands${'unreadable' in s ? `; unreadable transcripts: ${s.unreadable}` : ''}`);
    }
    console.log(`excluded: ${doc.excluded}; saved: ${path.basename(out)}`);
    return 0;
  } catch (e) {
    // A refusal prints its own fixed text. Any other error prints one line with no path and no value.
    console.error(`pr-ledger-join: ${e instanceof Refusal ? e.message : 'internal error; no output'}`);
    return e instanceof Refusal ? e.code : 4;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

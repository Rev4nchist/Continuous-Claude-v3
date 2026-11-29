#!/usr/bin/env node
/**
 * open-taps -- Dave's tap queue (card coord-seat-taps, seat-scale wave 1). One read-only list of every tap that waits across the builder windows,
 * plus today's paid review spend. It writes nothing except its own taps.json, and only with --json.
 *
 *   node scripts/coordination/open-taps.mjs              print the list
 *   node scripts/coordination/open-taps.mjs --ask-line   print the one sentence for the seat's next ask (empty when no tap is old)
 *   node scripts/coordination/open-taps.mjs --json       write ~/.claude/state/seat-view/taps.json (--out <dir> moves it) and print the list
 *
 * Sources, all read only:
 *   open offers      scripts/github/lib/decisions.mjs offerList() (the store's exported reader; $CCV3_DECISIONS_FILE moves the store).
 *   unused taps      ~/.claude/state/lane-dash/open-prs.json, rows with a lastTap (a tap was given, its action has not run).
 *   spend today      ~/.claude/state/coderabbit-paid.jsonl through cr-paid.mjs cliTodayOf and todayOf, against cliCapOf of review-router.config.json.
 * Rules:
 *   - A source that cannot be read prints "not checked", never zero. A store file that does not exist is an honest zero.
 *   - The json holds no question text, no title, no cwd and no spec: rows are built from named fields (readers.ts:35-37 privacy rule).
 *   - Word-only taps (new card, band, wrap, CLI run 2) have no store row. A fixed line says so on every output.
 *   - Not covered here: the Open Question flags of the session state step (open-question.ts). They live in the app's data; this script
 *     never opens the app database. The seat reads them on the Seat page.
 * Importing this file does nothing: no I/O.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { offerList, decisionsPath } from '../github/lib/decisions.mjs';
import { cliTodayOf, todayOf, cliCapOf, defaultLedgerPath } from '../github/cr-paid.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OLD_MIN = 5;
export const WORD_ONLY_LINE = 'word-only taps (new card, band, wrap, CLI run 2) have no store row: not counted';
const NOT_CHECKED = 'not checked';

const clean = (v, n) => String(v ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, n);
const usd = (n) => `$${Number(n).toFixed(2)}`;
const ageOf = (iso, now) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now.getTime() - t) / 60_000)) : null;
};
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isOffer = (o) => o && typeof o === 'object' && typeof o.step === 'string' && typeof o.key === 'string' && typeof o.head === 'string';

/** 'ok' when the store file is absent (nothing was ever asked) or parses to an object; 'not checked' otherwise. */
function storeState(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { return err.code === 'ENOENT' ? 'ok' : NOT_CHECKED; }
  try {
    const v = JSON.parse(text);
    if (!isPlain(v)) return NOT_CHECKED;
    // offerList treats a section that is not a plain object as empty, so a bad section must not read as zero. A missing section is fine.
    return ['offers', 'decisions', 'misses'].every((k) => v[k] === undefined || isPlain(v[k])) ? 'ok' : NOT_CHECKED;
  } catch { return NOT_CHECKED; }
}

function openPrsRows(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(v?.rows) ? v.rows : null;
  } catch { return null; }
}

// A key is `repo#pr` or `repo@branch` (decisionKey). The repo holds neither mark, so the first one decides; a branch name may end in #N.
const markOf = (key) => key.search(/[@#]/);
const prOfKey = (key) => { const i = markOf(key); const m = i >= 0 && key[i] === '#' ? /^(\d+)$/.exec(key.slice(i + 1)) : null; return m ? Number(m[1]) : null; };
const branchOfKey = (key) => { const i = markOf(key); return i >= 0 && key[i] === '@' ? key.slice(i + 1) : null; };

/** The session name of an offer: the worktree folder of its cwd, else the headRef of its PR row, else the PR number. */
function sessionOf(offer, row) {
  const cwd = String(offer.cwd ?? '').replace(/\\/g, '/');
  const m = /\/worktrees\/([^/]+)/.exec(cwd);
  if (m) return clean(m[1], 40);
  if (cwd) return clean(path.posix.basename(cwd), 40);
  if (row?.headRef) return clean(row.headRef, 40);
  const pr = prOfKey(offer.key);
  return pr === null ? clean(branchOfKey(offer.key) ?? offer.key, 40) : `PR ${pr}`;
}

const recommendedOf = (offer) => {
  const labels = Array.isArray(offer.labels) ? offer.labels : [];
  return clean(labels.find((l) => /\(Recommended\)/.test(l)) ?? labels[0] ?? '', 80);
};

/**
 * tapsOf({ now, openPrsFile }) -> { store, prs, offers, unused }. offers: one row per open offer, oldest first. stale is true when the
 * PR row of open-prs.json has another head, false when it has the same head, null when the file or the row is not there.
 */
export function tapsOf({ now = new Date(), openPrsFile = path.join(homedir(), '.claude', 'state', 'lane-dash', 'open-prs.json') } = {}) {
  const store = storeState(decisionsPath());
  const rows = openPrsRows(openPrsFile);
  const prs = rows === null ? NOT_CHECKED : 'ok';
  const rowOf = (offer) => {
    if (!rows) return null;
    const pr = prOfKey(offer.key);
    if (pr !== null) return rows.find((r) => r?.pr === pr) ?? null;
    const branch = branchOfKey(offer.key);
    return branch ? rows.find((r) => r?.headRef === branch) ?? null : null;
  };
  let offers = [];
  if (store === 'ok') {
    let list = [];
    try { list = offerList(); } catch { list = null; }
    if (list === null) return { store: NOT_CHECKED, prs, offers: [], unused: unusedOf(rows, now) };
    offers = list.filter(isOffer).sort((a, b) => String(a.at).localeCompare(String(b.at))).map((o) => {
      const row = rowOf(o);
      return {
        session: sessionOf(o, row), step: clean(o.step, 20), pr: prOfKey(o.key), head7: clean(o.head, 40).slice(0, 7),
        ageMin: ageOf(o.at, now), label: recommendedOf(o),
        stale: row ? String(row.head ?? '').toLowerCase() !== String(o.head).toLowerCase() : null,
      };
    });
  }
  return { store, prs, offers, unused: unusedOf(rows, now) };
}

function unusedOf(rows, now) {
  if (!rows) return [];
  return rows.filter((r) => r?.lastTap && typeof r.lastTap === 'object').map((r) => ({
    pr: Number.isInteger(r.pr) ? r.pr : null, step: clean(r.lastTap.step, 20), label: clean(r.lastTap.label, 80),
    ageMin: ageOf(r.lastTap.at, now), headMatches: r.lastTap.headMatches === true,
  }));
}

/** spendOf({ now, ledgerPath, config }) -> { state, date, cliUsd, prUsd, capUsd }. Any ledger error gives state 'not checked'. */
export function spendOf({ now = new Date(), ledgerPath = defaultLedgerPath(), config = {} } = {}) {
  try {
    const deps = { now: () => now, ledgerPath };
    const cli = cliTodayOf(deps);
    const pr = todayOf(deps);
    // config null means the router config could not be read: the cap is then unknown, which is not the same as "no cap set".
    const capState = isPlain(config) ? 'ok' : NOT_CHECKED;
    return { state: 'ok', date: cli.date, cliUsd: cli.total, prUsd: pr.total, capState, capUsd: capState === 'ok' ? cliCapOf(config) : null };
  } catch { return { state: NOT_CHECKED }; }
}

/** The router config, or null when it cannot be read or parsed. */
function configOf(file = path.join(HERE, '..', '..', 'review-router.config.json')) {
  try { const v = JSON.parse(readFileSync(file, 'utf8')); return isPlain(v) ? v : null; } catch { return null; }
}

export function reportOf({ now = new Date(), openPrsFile, ledgerPath, config, configFile } = {}) {
  return { taps: tapsOf({ now, openPrsFile }), spend: spendOf({ now, ledgerPath, config: config !== undefined ? config : configOf(configFile) }) };
}

export function renderText({ taps, spend }) {
  const out = [];
  if (taps.store !== 'ok') out.push('open taps: not checked (the decision store cannot be read)');
  else out.push(`open taps: ${taps.offers.length}`);
  for (const o of taps.offers) {
    out.push(`  ${o.session} | ${o.step} | ${o.head7} | ${o.ageMin ?? '?'} min | ${o.label}${o.stale === true ? ' | STALE (head moved, the tap is void)' : ''}`);
  }
  if (taps.prs !== 'ok') out.push('stale check: not checked (open-prs.json cannot be read)');
  const unused = taps.unused ?? [];
  if (unused.length) {
    out.push(`unused taps (given, action not run): ${unused.length}`);
    for (const u of unused) out.push(`  PR ${u.pr ?? '?'} | ${u.step} | ${u.ageMin ?? '?'} min | ${u.label}${u.headMatches ? '' : ' | head moved'}`);
  }
  out.push(WORD_ONLY_LINE);
  if (spend.state !== 'ok') out.push('spend today: not checked (the paid ledger cannot be read)');
  else {
    const cap = spend.capState === NOT_CHECKED ? 'cap not checked (review-router.config.json cannot be read)' : spend.capUsd === null ? 'no daily cap set' : `of ${usd(spend.capUsd)} cap`;
    out.push(`spend today (${spend.date}, America/Chicago): CLI ${usd(spend.cliUsd)} ${cap}; paid PR reviews ${usd(spend.prUsd)}`);
  }
  return out.join('\n');
}

/** The sentence for the seat's next ask: every tap open more than OLD_MIN minutes. Empty when none. */
export function askLine({ taps }) {
  const parts = [];
  for (const o of taps.offers ?? []) {
    if ((o.ageMin ?? 0) > OLD_MIN) parts.push(`${o.session} ${o.step} (${o.ageMin} min${o.stale === true ? ', STALE' : ''})`);
  }
  for (const u of taps.unused ?? []) {
    if ((u.ageMin ?? 0) > OLD_MIN) parts.push(`PR ${u.pr ?? '?'} ${u.step} (${u.ageMin} min, given, not run)`);
  }
  return parts.length ? `Dave has ${parts.length} tap${parts.length === 1 ? '' : 's'} open over ${OLD_MIN} minutes: ${parts.join('; ')}.` : '';
}

/** The taps.json object. Built from named fields only: no question, title, cwd, spec or key. */
export function jsonOf({ taps, spend }, now = new Date()) {
  return {
    schema: 1, exportedAt: now.toISOString(), store: taps.store, prs: taps.prs,
    offers: taps.offers.map((o) => ({ session: o.session, step: o.step, pr: o.pr, head7: o.head7, ageMin: o.ageMin, label: o.label, stale: o.stale })),
    unused: (taps.unused ?? []).map((u) => ({ pr: u.pr, step: u.step, label: u.label, ageMin: u.ageMin, headMatches: u.headMatches })),
    spend: spend.state === 'ok'
      ? { state: 'ok', date: spend.date, cliUsd: spend.cliUsd, prUsd: spend.prUsd, capState: spend.capState, capUsd: spend.capUsd }
      : { state: NOT_CHECKED },
    wordOnly: WORD_ONLY_LINE,
  };
}

function writeJson(dir, obj) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'taps.json');
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`);
  renameSync(tmp, file);
  return file;
}

export function main(argv = process.argv.slice(2)) {
  const known = new Set(['--ask-line', '--json', '--out']);
  const outIdx = argv.indexOf('--out');
  const bad = argv.filter((a, i) => !known.has(a) && !(outIdx >= 0 && i === outIdx + 1));
  if (bad.length || (outIdx >= 0 && !argv[outIdx + 1])) { console.error(`open-taps: bad argument ${bad[0] ?? '--out'}`); return 2; }
  const report = reportOf({});
  if (argv.includes('--ask-line')) { console.log(askLine(report)); return 0; }
  if (argv.includes('--json')) {
    const dir = outIdx >= 0 ? argv[outIdx + 1] : path.join(homedir(), '.claude', 'state', 'seat-view');
    try { writeJson(dir, jsonOf(report)); } catch (err) { console.error(`open-taps: cannot write taps.json: ${err.message}`); return 1; }
  }
  console.log(renderText(report));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());

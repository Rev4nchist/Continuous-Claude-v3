#!/usr/bin/env node
/**
 * counsel-candidates -- the read-only collector of the /counsel-package skill (card counsel-package).
 * It lists the card work that is new since the last confirmed send to the T3 counsel session, ranks it and proposes a lens for each card.
 * It writes nothing, calls no network tool and reads no decision log. It prints card ids only: no PR number and no sha.
 *
 * Usage: node scripts/coordination/counsel-candidates.mjs [--json] [--day] [--now <ms>] [--sends <file>] [--cards-file <json>]
 *   --day         the window is the whole work day (pickDay and dayBounds of scripts/pages/collect-facts.mjs)
 *   --cards-file  read the cards from a JSON list instead of git (the tests use it). A card: { id, head, files[], band, trust, go, evidence }
 *   --sends       the send record (default ~/.claude/state/counsel/sends.jsonl)
 * Exit 0 with a report (an empty list is a real answer). Exit 2 when git fails: stdout stays empty and stderr says why. A broken line in the send record is skipped.
 *
 * Window start: the time of the newest "sent" row. A "prepared" row never moves it. With no sent row: the newest packet file of the last 36 hours,
 * else 24 hours back. A head with a "sent" row is not a candidate (the T3 skill allows one pass per head). A new head of the same card is.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let REPO = path.resolve(HERE, '..', '..'); // --repo changes it (tests)
const HOUR = 3600 * 1000;
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const BAND_SCORE = { CRITICAL: 4, HIGH: 3, ELEVATED: 1, MID: 0, LOW: 0 };
const GUARD_FILE = /(^|\/)(t3-advisory-guard|destructive-command-guard|package-install-guard|decision-gate|decision-ledger|file-claims)[^/]*$|(^|\/)land-pr\.ps1$|(^|\/)review-router[^/]*$|(^|\/)pre-pr\.mjs$|(^|\/)precommit-build-guard/;
const PLAN_FILE = /^\.claudedocs\/adversarial\/.*\.md$|\.sql$|(^|\/)drizzle\//;
const DOC_FILE = /\.md$|^docs\//;
const TEST_FILE = /(\.test\.|\.spec\.|\/__tests__\/)/;

export const sendsFile = () => path.join(homedir(), '.claude', 'state', 'counsel', 'sends.jsonl');

/** Rows of a JSON-lines file. A blank or broken line is skipped. A missing file gives no rows. */
export function readSends(file) {
  if (!existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object') rows.push(r); } catch { /* skip */ }
  }
  return rows;
}

/** The time in ms the window starts. */
export function windowStartMs({ sends, packetMtimes, nowMs }) {
  const sent = sends.filter((r) => r.state === 'sent').map((r) => Date.parse(r.at)).filter(Number.isFinite);
  if (sent.length) return Math.max(...sent);
  const recent = packetMtimes.filter((t) => Number.isFinite(t) && nowMs - t <= 36 * HOUR);
  return recent.length ? Math.max(...recent) : nowMs - 24 * HOUR;
}

/** The suggested review lens for a file list. */
export function lensFor(files, band) {
  if (files.some((f) => GUARD_FILE.test(f))) return 'Red team';
  if (files.length && files.every((f) => DOC_FILE.test(f) || PLAN_FILE.test(f)) ) return 'Architecture and plan';
  if (files.some((f) => PLAN_FILE.test(f))) return 'Architecture and plan';
  return band === 'CRITICAL' ? 'Red team' : 'Code and tests';
}

const docsOnly = (files) => files.length > 0 && files.every((f) => DOC_FILE.test(f));

/** Cards that are new, ranked: most worth a review first. */
export function rankCards(cards, { sends }) {
  const sentHeads = new Map();
  for (const r of sends) {
    if (r.state !== 'sent' || !r.heads) continue;
    for (const [id, head] of Object.entries(r.heads)) {
      if (!sentHeads.has(id)) sentHeads.set(id, new Set());
      sentHeads.get(id).add(head);
    }
  }
  const scored = [];
  for (const c of cards) {
    if (sentHeads.get(c.id)?.has(c.head)) continue;
    const docs = docsOnly(c.files);
    const score = (BAND_SCORE[c.band] ?? 0) + (c.trust ? 2 : 0) + (c.go ? 1 : 0) + (c.evidence ? 1 : 0) - (docs ? 5 : 0);
    scored.push({ ...c, score, docs });
  }
  return scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** HIGH and CRITICAL cards go alone. The others can go in one batch. */
export function batchPlan(ranked) {
  const solo = ranked.filter((c) => c.band === 'HIGH' || c.band === 'CRITICAL').map((c) => c.id);
  const batch = ranked.filter((c) => !solo.includes(c.id)).map((c) => c.id);
  return { batch, solo };
}

/** Packet names that were prepared and never confirmed as sent. */
export function waitingPackets(sends) {
  const sent = new Set(sends.filter((r) => r.state === 'sent' && r.packet).map((r) => r.packet));
  return sends.filter((r) => r.state === 'prepared' && r.packet && !sent.has(r.packet)).map((r) => r.packet);
}

const fileCountWords = (n) => `${WORDS[n] ?? String(n)} file${n === 1 ? '' : 's'}`;

function reasonOf(c) {
  const parts = [];
  if (c.trust) parts.push('guard or trust file touched');
  if (c.go) parts.push('GO row');
  if (c.evidence) parts.push('red and green logs');
  if (c.docs) parts.push('docs only');
  return parts.join(', ') || 'new head';
}

/** The report: card ids, never a head, a PR number or a sha. */
export function buildReport({ cards, sends, packetMtimes, nowMs }) {
  const ranked = rankCards(cards, { sends });
  const plan = batchPlan(ranked);
  return {
    windowStart: new Date(windowStartMs({ sends, packetMtimes, nowMs })).toISOString(),
    candidates: ranked.map((c) => ({ id: c.id, band: c.band, lens: lensFor(c.files, c.band), files: fileCountWords(c.files.length), reason: reasonOf(c), score: c.score })),
    batch: plan.batch,
    solo: plan.solo,
    waiting: waitingPackets(sends),
  };
}

// ---------- real inputs (git, the GO rows, the evidence folders) ----------

const git = (args) => execFileSync('git', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const gitLines = (args) => git(args).split('\n').filter(Boolean); // a git failure is an error, never "no candidates"

async function loadRouter() {
  const { bandOf } = await import('../github/review-router.mjs');
  const config = JSON.parse(readFileSync(path.join(REPO, 'review-router.config.json'), 'utf8'));
  return (files) => bandOf(files, config) ?? { band: 'MID', trustFiles: [], tapFiles: [] };
}

async function readGoRows() {
  try {
    const { readRows } = await import('./seat-facts.mjs');
    return readRows({ kind: 'go' }).map(({ row }) => row);
  } catch { return []; }
}

/**
 * A lane with a GO row is listed on the head the packet builds (resolveCardIn: the newest GO head), and the branch that holds that head is not listed
 * a second time under its own name. A lane whose head the packet would stop on keeps its branch entry, so the build prints the stop line.
 */
async function applyGoHeads(found, rows, startMs, add) {
  const { resolveCardIn } = await import('./counsel-packet.mjs');
  const lanes = new Set(rows.filter((r) => found.has(r.lane) || Date.parse(r.at) >= startMs).map((r) => r.lane));
  const taken = new Map();
  for (const lane of lanes) {
    const c = resolveCardIn(REPO, lane, { goRows: rows });
    if (!c || c.stop) continue;
    add(lane, c.head, c.files);
    taken.set(c.head, lane);
  }
  for (const [id, c] of found) if (taken.has(c.head) && !lanes.has(id)) found.delete(id);
}

function evidenceOf(id) {
  const dir = path.join(REPO, '.claudedocs', `e2e-${id}`);
  if (!existsSync(dir)) return false;
  const names = readdirSync(dir).map((n) => n.toLowerCase());
  return names.some((n) => n.includes('red')) && names.some((n) => n.includes('green'));
}

/** Card branches of the fork with a head newer than the window start, cards merged into fork/main since then, and lanes on their newest GO head. */
export async function gatherCards(startMs, { repo, goRows } = {}) {
  if (repo) REPO = path.resolve(repo);
  const bandFor = await loadRouter();
  const rows = goRows ?? await readGoRows();
  const go = new Set(rows.map((r) => r.head));
  const sinceIso = new Date(startMs).toISOString();
  const found = new Map();
  const add = (id, head, files) => {
    if (!id || !files.length) return;
    const b = bandFor(files);
    found.set(id, { id, head, files, band: b.band, trust: (b.trustFiles?.length ?? 0) + (b.tapFiles?.length ?? 0) > 0, go: go.has(head), evidence: evidenceOf(id) });
  };
  for (const line of gitLines(['for-each-ref', '--format=%(refname:short)\t%(objectname)\t%(committerdate:unix)', 'refs/remotes/fork/card/'])) {
    const [ref, head, unix] = line.split('\t');
    if (Number(unix) * 1000 < startMs) continue;
    add(ref.replace(/^fork\/card\//, ''), head, gitLines(['diff', '--name-only', `fork/main...${head}`]));
  }
  for (const line of gitLines(['log', 'fork/main', '--first-parent', '--merges', `--since=${sinceIso}`, '--format=%H\t%P\t%s'])) {
    const [sha, parents, subject] = line.split('\t');
    const m = /\/card\/([\w.-]+)\s*$/.exec(subject ?? '');
    const [first, second] = (parents ?? '').split(' ');
    if (!m || !second || found.has(m[1])) continue;
    add(m[1], second, gitLines(['diff', '--name-only', `${first}...${second}`]));
    void sha;
  }
  await applyGoHeads(found, rows, startMs, add);
  return [...found.values()];
}

/** Modify times of the packet files. A packet with a prepared row is left out: preparing it must not start the window of a first run. */
export function packetMtimesIn(dir, sends = []) {
  if (!existsSync(dir)) return [];
  const prepared = new Set(sends.filter((r) => r.state === 'prepared' && r.packet).map((r) => r.packet));
  return readdirSync(dir).filter((n) => n.endsWith('-packet.md') && !prepared.has(n)).map((n) => statSync(path.join(dir, n)).mtimeMs);
}

async function main(argv) {
  const opt = { json: false, day: false, now: Date.now(), sends: sendsFile(), cardsFile: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opt.json = true;
    else if (a === '--day') opt.day = true;
    else if (a === '--now') opt.now = Number(argv[++i]);
    else if (a === '--sends') opt.sends = argv[++i];
    else if (a === '--cards-file') opt.cardsFile = argv[++i];
    else if (a === '--repo') REPO = path.resolve(argv[++i]);
  }
  const sends = readSends(opt.sends);
  const packetMtimes = packetMtimesIn(path.join(REPO, '.claudedocs', 'adversarial'), sends);
  let startMs = windowStartMs({ sends, packetMtimes, nowMs: opt.now });
  if (opt.day) {
    const { pickDay, dayBounds } = await import('../pages/collect-facts.mjs');
    startMs = dayBounds(pickDay(opt.now).day).start;
  }
  const cards = opt.cardsFile ? JSON.parse(readFileSync(opt.cardsFile, 'utf8')) : await gatherCards(startMs);
  const report = buildReport({ cards, sends, packetMtimes: opt.day ? [startMs] : packetMtimes, nowMs: opt.now });
  if (opt.day) report.windowStart = new Date(startMs).toISOString();
  console.log(opt.json ? JSON.stringify(report) : `counsel candidates since ${report.windowStart}: ${report.candidates.map((c) => c.id).join(', ') || 'none'}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`counsel-candidates: ${String(e.message).split('\n')[0]}`); process.exitCode = 2; });
}

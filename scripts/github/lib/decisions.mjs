// The store of offers and decisions behind the pathway-flow-v2 questions (design N1, .claudedocs/2026-11-06-pathway-flow-v2-design.md).
// Tests: scripts/github/decisions.test.mjs.
//
// An OFFER is a question the model must ask Dave with AskUserQuestion: its options are fixed by a script, not by the model.
// A DECISION is Dave's tap: the exact label of an open offer. A decision is bound to (step, key, head) and is used up once.
// The AskUserQuestion hook calls decisionRecord. The engine, the mod and the gates call decisionRead and decisionUse.
//
// Steps: ship (commit and push), open-pr, review, land, paid-round, cli-skip, ready (mark an app PR ready: app-ask.mjs ready, lane app-pr-ready-land).
// Key: the repo plus a PR number or a branch (decisionKey).
// File: one JSON object { version, offers, decisions, misses }, each a map keyed by the triple. Writes run under file-lock.mjs and
// replace the file by a rename. Reads take no lock and never throw: a missing or corrupt file reads as empty (fail closed: no decision).
// Corrupt includes a section that is not a plain object (an array, a string, null): the whole store reads as empty and the next write repairs it.
// A read error is not corrupt: the text may be good. A reader then sees an empty store, and a writer refuses and writes nothing (reason 'unreadable-store').
// Entries older than a week are dropped at the next write.
// One exception to "never throw": in a vitest run with no CCV3_DECISIONS_FILE every reader and writer throws on purpose (decisionsPath).
//
// THE DECISION LOG (card decision-append-log, design note .claudedocs/e2e-decision-append-log/01-design-note.md): the store above forgets a tap when it is
// used, replaced, dropped or aged out. decisionRecord therefore appends ONE line to decision-log.jsonl (beside the store file) for every tap that matches an
// open offer, inside the lock and BEFORE the decision row is written. No line is ever edited or deleted. A failed append never blocks the tap (fail open):
// the result then carries `log: { ok: false, reason }` and the hook says so. The merge sha is not in the log: decisionLogJoin reads it from land-outcomes.jsonl.
// A log line is evidence only. No gate reads it, and it never grants a tap.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { withLock } from './file-lock.mjs';
import { makeGit, replaceRefusal } from './stamp-keep-git.mjs';
import { carryPrepare, localForkMain, seamsOf, STAMP_MAX_AGE_MS, voidMarkerOf, writeCarriedStamp } from './stamp-keep.mjs';

/** The env var that moves the store (tests). */
export const DECISIONS_ENV = 'CCV3_DECISIONS_FILE';
export const STEPS = Object.freeze(['ship', 'open-pr', 'review', 'land', 'paid-round', 'cli-skip', 'ready', 't3-brief']);
/** Dave may be asked again this many times after a miss. Miss 1 and 2 re-ask; miss 3 stops (missBump returns 3). */
export const MAX_REASKS = 2;
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** A miss count older than this is dropped: the re-asks are one quick loop, and a stop must not block a PR for good. */
const MISS_TTL_MS = 60 * 60 * 1000;
const liveMisses = (m) => (m && Date.now() - Date.parse(m.at) <= MISS_TTL_MS ? m.count : 0);

/**
 * The home folder from the OS account record, never from HOME or USERPROFILE (a command can set those for its own run). It falls back to os.homedir() only when the
 * account record cannot be read. A paying run (cr-paid.mjs postPaid) refuses when the two differ, so a moved home is loud there; in a normal session they are equal.
 */
export const accountHome = () => {
  try { return os.userInfo().homedir || os.homedir(); } catch { return os.homedir(); }
};

/**
 * The store file: $CCV3_DECISIONS_FILE, else <account home>/.claude/state/ccv3-mods/decisions.json.
 * Card decision-store-test-leak, part 2: a vitest run (VITEST set) with no store override must never name Dave's live file. It throws, so a test that forgot the
 * override fails loud and writes nothing. The vitest setup file sets the override (part 1); this is the second lock behind it.
 */
export const decisionsPath = (env = process.env) => {
  if (env[DECISIONS_ENV]) return env[DECISIONS_ENV];
  if (env.VITEST) throw new Error(`decisions store: ${DECISIONS_ENV} is not set in a vitest run. Refusing to use the live store file.`);
  return path.join(accountHome(), '.claude', 'state', 'ccv3-mods', 'decisions.json');
};

/**
 * One spelling of a repo for a key (card pick-ledger-key-repo, finding c of PR 1057): GitHub reads owner/name in any case as one repo. The CCv3 repo keeps its
 * canonical spelling, so every stored CCv3 key stays as it is. Any other plain owner/name is lower case. Everything else stays as given: a `local:<entry>:<target>`
 * key (repo-identity.mjs keyRepo) names a path or a non-GitHub remote, where case can matter, so two such targets must never share a key (aegis, round 1).
 * No repo (null or empty) is the CCv3 repo, as isCcv3Repo reads it.
 */
const PLAIN_OWNER_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const repoSpelling = (repo) => {
  if (repo === null || repo === '') return REPO;
  if (typeof repo !== 'string') return repo;
  if (repo.toLowerCase() === REPO.toLowerCase()) return REPO;
  return PLAIN_OWNER_NAME.test(repo) ? repo.toLowerCase() : repo;
};

/** The key of a PR (`repo#12`) or of a branch (`repo@feat/x`). A PR number wins when both are given. The repo has one spelling (repoSpelling). */
export const decisionKey = ({ repo = REPO, pr, branch }) => {
  const r = repoSpelling(repo);
  return pr !== undefined && pr !== null ? `${r}#${pr}` : `${r}@${branch}`;
};

/** True for no repo, an empty repo or the CCv3 repo (any case): the PRs whose decisions live under the plain CCv3 key. A factory app repo has its own key. */
export const isCcv3Repo = (repo) => repo === undefined || repo === null || repo === '' || String(repo).toLowerCase() === REPO.toLowerCase();

/** The key of a PR for a repo that may be unset or spelled in another case: the CCv3 repo always gives the canonical key every reader builds (land-decision, ship-ask, decision-gate). */
export const prKeyOf = (pr, repo) => decisionKey(isCcv3Repo(repo) ? { pr } : { repo, pr });

// ---- The decision log -----------------------------------------------------------------------------------------------------------------------------

/** The env var that moves the log (tests, probes). Unset: the log sits beside the store file, so a temp store means a temp log. */
export const DECISION_LOG_ENV = 'CCV3_DECISION_LOG_FILE';
/** The env var that sets the rotation size in bytes (tests). */
export const DECISION_LOG_MAX_ENV = 'CCV3_DECISION_LOG_MAX_BYTES';
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_VERSION = 1;

/** The log file: $CCV3_DECISION_LOG_FILE, else decision-log.jsonl in the folder of the store file (default <account home>/.claude/state/ccv3-mods/). */
export const decisionLogPath = (env = process.env) => env[DECISION_LOG_ENV] || path.join(path.dirname(decisionsPath(env)), 'decision-log.jsonl');

const logMaxBytes = (env = process.env) => {
  const n = Number(env[DECISION_LOG_MAX_ENV]);
  return Number.isInteger(n) && n > 0 ? n : LOG_MAX_BYTES;
};

/** { repo, pr, branch } of a store key: `repo#12`, `repo#12!pick:x` (a pick key) or `repo@feat/x`. A part that is not there is null. */
function parseKey(key) {
  const m = /^([^#@]*)(?:#(\d+)|@([\s\S]+))?/.exec(key);
  return { repo: m[1] || null, pr: m[2] ? Number(m[2]) : null, branch: m[3] ?? null };
}

const cutText = (s, max) => (typeof s === 'string' && s.trim() !== '' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : null);

/** The audit facts a caller passes: a session label (text, at most 80 characters) and the lane ids it holds (a list of at most 5 texts; [] means "holds none"). Anything else is null. */
function cleanAudit(audit) {
  const lane = Array.isArray(audit?.lane) ? audit.lane.filter(isText).slice(0, 5).map((l) => cutText(l, 100)).filter(isText) : null;
  return { session: cutText(audit?.session, 80), lane };
}

const archiveStamp = (now = new Date()) => now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** Where a full log goes: <base>.<stamp>.jsonl beside it, with -N added when that name is taken. Never overwrites. */
function archivePath(file) {
  const base = path.join(path.dirname(file), path.basename(file, '.jsonl'));
  const stamp = archiveStamp();
  let candidate = `${base}.${stamp}.jsonl`;
  for (let n = 1; existsSync(candidate); n += 1) candidate = `${base}.${stamp}-${n}.jsonl`;
  return candidate;
}

const endsWithLf = (file, size) => {
  const fd = openSync(file, 'r');
  try {
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] === 10;
  } finally { closeSync(fd); }
};

/**
 * Appends one line to the log under its own lock. A log at or over the size limit is first renamed to a dated archive (never cut, deleted or compressed).
 * A last line with no LF (a write that was cut short) gets its LF first, so the new line stands alone. Returns { ok: true } or { ok: false, reason }. Never throws.
 */
function appendLogLine(file, line, env = process.env) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const done = withLock(file, {}, () => {
      let size = 0;
      try { size = statSync(file).size; } catch (err) { if (err?.code !== 'ENOENT') throw err; }
      if (size >= logMaxBytes(env)) { renameSync(file, archivePath(file)); size = 0; }
      const text = `${JSON.stringify(line)}\n`;
      appendFileSync(file, size > 0 && !endsWithLf(file, size) ? `\n${text}` : text);
      return { ok: true };
    });
    return done?.ok === true ? { ok: true } : { ok: false, reason: `log-${done?.reason ?? 'unknown'}` };
  } catch (err) {
    return { ok: false, reason: `log-write: ${String(err?.code ?? err?.message ?? err).slice(0, 80)}` };
  }
}

/** The log files in reading order: the archives oldest first, then the current file. */
function logFiles(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, '.jsonl');
  const archive = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(\\d{8}T\\d{6}Z)(?:-(\\d+))?\\.jsonl$`);
  let names = [];
  try { names = readdirSync(dir); } catch { /* no folder: no archives */ }
  const archives = names.map((n) => ({ n, m: archive.exec(n) })).filter((x) => x.m)
    .sort((a, b) => (a.m[1] === b.m[1] ? Number(a.m[2] ?? 0) - Number(b.m[2] ?? 0) : a.m[1] < b.m[1] ? -1 : 1));
  return [...archives.map((x) => path.join(dir, x.n)), file];
}

/** A line the reader can use: a plain object of version 1 with a text `kind`; a `tap` also needs a text step, label and head (a hand-edited line may miss them). */
const usableRow = (row) => isPlain(row) && row.v === LOG_VERSION && isText(row.kind) && (row.kind !== 'tap' || (isText(row.step) && isText(row.label) && isText(row.head)));

/**
 * decisionLogRead({ file }) -> { exists, rows, skipped, firstSkip, files, unreadable }. Reads the archives and the current file, line by line. A line that does not
 * parse, is not a plain object, has no text `kind`, has a version other than 1, or is a tap with no text step, label or head is skipped and counted (firstSkip names
 * `<file>:<line>`); a blank line is not a line. A file that is there but cannot be read (a locked file, a folder in its place) is listed in `unreadable`, never taken for a
 * missing file. Never throws, never writes. exists is false only when no log file is there at all.
 */
export function decisionLogRead({ file = decisionLogPath() } = {}) {
  const out = { exists: false, rows: [], skipped: 0, firstSkip: null, files: [], unreadable: [] };
  for (const f of logFiles(file)) {
    let text;
    try { text = readFileSync(f, 'utf8'); } catch (err) {
      if (err?.code !== 'ENOENT') { out.exists = true; out.unreadable.push(f); }
      continue;
    }
    out.exists = true;
    out.files.push(f);
    text.split('\n').forEach((raw, i) => {
      if (raw.trim() === '') return;
      let row = null;
      try { row = JSON.parse(raw); } catch { /* counted below */ }
      if (usableRow(row)) out.rows.push(row);
      else { out.skipped += 1; out.firstSkip ??= `${path.basename(f)}:${i + 1}`; }
    });
  }
  return out;
}

/** The land ledger that land-pr.ps1 writes: $CCV3_LAND_LEDGER, else <account home>/.claude/state/land-outcomes.jsonl. */
export const landLedgerPath = (env = process.env) => env.CCV3_LAND_LEDGER || path.join(accountHome(), '.claude', 'state', 'land-outcomes.jsonl');

/**
 * decisionLogJoin(rows, { ledger }) -> rows with `mergeSha`. A `land` tap gets the merge sha of the land-ledger line with the same repo, PR and head, when that line says
 * the land step made the merge (mergeCall ok or failed-but-merged). Every other row, and a land with no such line, gets null. A missing or torn ledger is no sha, never an error.
 * It reads the ledger only: it never writes the log or the ledger.
 */
export function decisionLogJoin(rows, { ledger = landLedgerPath() } = {}) {
  const merges = new Map();
  let text = '';
  try { text = readFileSync(ledger, 'utf8'); } catch { /* no ledger */ }
  for (const raw of text.split('\n')) {
    let l = null;
    try { l = JSON.parse(raw); } catch { continue; }
    if (isPlain(l) && (l.mergeCall === 'ok' || l.mergeCall === 'failed-but-merged') && isText(l.repo) && Number.isInteger(l.pr) && isText(l.headSha) && isText(l.mergeSha)) {
      merges.set(`${repoSpelling(l.repo)}#${l.pr}\n${l.headSha.toLowerCase()}`, l.mergeSha);
    }
  }
  return rows.map((r) => ({ ...r, mergeSha: r.step === 'land' && isText(r.repo) && Number.isInteger(r.pr) ? merges.get(`${repoSpelling(r.repo)}#${r.pr}\n${String(r.head).toLowerCase()}`) ?? null : null }));
}

const empty = () => ({ version: 1, offers: {}, decisions: {}, misses: {} });
const idOf = ({ step, key, head }) => `${step}\n${key}\n${String(head).toLowerCase()}`;
const isText = (v) => typeof v === 'string' && v !== '';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A scanner or a backup can hold the file for a moment, and the read then throws EBUSY, EPERM or EACCES. So a read tries three times, and it waits 40 ms and 80 ms between them. */
const READ_TRIES = 3;
const READ_WAIT_MS = 40;
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The text of the store file, null when no file is there. Any other read error is thrown after the last try. */
function readText(file) {
  for (let n = 1; ; n += 1) {
    try { return readFileSync(file, 'utf8'); } catch (err) {
      if (err?.code === 'ENOENT') return null;
      if (n >= READ_TRIES) throw err;
    }
    sleepSync(READ_WAIT_MS * n);
  }
}

/**
 * What stands in the store file: { store } when it reads well or is not there (a missing store is an empty one), else { unreadable }, and then the file may hold taps of other PRs.
 *   unreadable 'read'   the file is there and no try could read it: its text can be good, so no writer may replace it
 *   unreadable 'text'   the text does not parse, or the store or a section (offers, decisions, misses) is not a plain object
 */
function readStoreStrict(file) {
  let text;
  try { text = readText(file); } catch { return { unreadable: 'read' }; }
  if (text === null) return { store: empty() };
  try {
    const s = JSON.parse(text);
    const store = isPlain(s) ? { ...empty(), ...s } : null;
    return store && [store.offers, store.decisions, store.misses].every(isPlain) ? { store } : { unreadable: 'text' };
  } catch { return { unreadable: 'text' }; }
}

/** The store for a reader: an empty one when the file is missing, malformed or cannot be read. */
const readStore = (file) => readStoreStrict(file).store ?? empty();

function writeStore(file, store) {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const text = `${JSON.stringify(store, null, 2)}\n`;
  writeFileSync(tmp, text);
  try { renameSync(tmp, file); } catch {
    try { unlinkSync(tmp); } catch { /* gone */ }
    writeFileSync(file, text);
  }
}

function prune(store, now) {
  for (const group of [store.offers, store.decisions, store.misses]) {
    for (const [id, row] of Object.entries(group)) {
      if (!(now - Date.parse(row?.at) <= MAX_AGE_MS)) delete group[id];
    }
  }
  // The carries section (card prepr-stamp-disjoint-merge) has its own 24 hour cap, judged on every update of the store (counsel E1), not only on the next carry.
  if (isPlain(store.carries)) {
    for (const [id, row] of Object.entries(store.carries)) {
      if (!(now - Date.parse(row?.carriedAt) <= 24 * 3600 * 1000)) delete store.carries[id];
    }
    if (Object.keys(store.carries).length === 0) delete store.carries;
  }
}

/** The refusal of a writer: nothing was written. */
const refusedStore = (file, why) => ({
  ok: false, reason: 'unreadable-store',
  detail: why === 'read'
    ? `the decision store ${file} could not be read (${READ_TRIES} tries), so nothing was written: another program may hold it, try again in a moment. When it stays so, the seat or Dave decides`
    : `the decision store ${file} exists but cannot be read or parsed: repair the file or move it aside; the seat or Dave decides`,
});

/**
 * Runs fn(store) under the lock and saves the store. Returns fn's value, or { ok: false, reason: 'lock' }.
 * A store that no try could read is refused by every writer, and nothing is written: { ok: false, reason: 'unreadable-store' }. Before 2026-12-27 it read as empty, and the next
 * write then saved that: every tap of every PR was gone.
 * `strict` (opt-in): a store whose text is malformed is refused too. The other writers keep the design of the header: such a store reads as empty and their write repairs it.
 */
function update(fn, { strict = false, lockWaitMs = null } = {}) {
  const file = decisionsPath();
  mkdirSync(path.dirname(file), { recursive: true });
  const locked = withLock(file, lockWaitMs ? { lockWaitMs } : {}, () => {
    const read = readStoreStrict(file);
    if (read.unreadable === 'read' || (read.unreadable && strict)) return refusedStore(file, read.unreadable);
    const store = read.store ?? empty();
    prune(store, Date.now());
    const out = fn(store);
    writeStore(file, store);
    return out;
  });
  return locked;
}

/** The start of the `tree` of an offer or tap whose question showed a PR card (see offerWrite). */
export const CARD_PREFIX = 'card:';
/** True for every value that says it is a card, a broken one too, so that a broken one is refused and never read as "no card". A git tree is no card. */
export const isCardTree = (tree) => typeof tree === 'string' && tree.startsWith(CARD_PREFIX);

/** Why a spec cannot be an offer, or null. 2 to 4 options with distinct text labels. */
function specProblem(spec) {
  const options = spec?.options;
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) return 'the spec needs 2 to 4 options';
  const labels = options.map((o) => o?.label);
  if (!labels.every(isText)) return 'every option needs a text label';
  return new Set(labels).size === labels.length ? null : 'the option labels must differ';
}

/**
 * offerWrite({ step, key, head, spec, tree, cwd }) -> { ok: true, nonce } | { ok: false, reason }.
 * Opens the question for (step, key, head). It drops an older decision for the triple (a new question needs a new tap) and keeps the miss
 * count (a re-ask must not reset it). It closes every other open offer with the same step and key (older heads), so a stale offer takes no tap. spec is { header, question, options: [{ label, ... }] }; extra keys are stored as given.
 * Do not call it when you still want to use a recorded decision.
 * `tree` says what the tap is bound to, and its meaning depends on the step. The hook copies it to the tap and to the decision log:
 *   ship          the git tree id of the commit that Dave approves (decision-gate compares it with the tree of the push; it reads the field for this step only)
 *   review, land  "card:<sha256 of the card text>" when the question showed a card (lib/live-card.mjs; land-decision.mjs compares the full hash), else null
 *   other steps   null
 * The prefix keeps the two apart: a git tree id has no colon.
 * `seen` (optional) is the tap that the caller judged, { label, at }, or null when it saw none. When another tap stands in the store, nothing changes: { ok: false, reason:
 * 'tap-changed' }. The caller read without a lock, so its read can have failed, or Dave tapped since. With no `seen` the new question replaces any tap, as before.
 */
export function offerWrite({ step, key, head, spec, tree, cwd, seen }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return { ok: false, reason: 'bad-offer: step, key and head are needed' };
  const bad = specProblem(spec);
  if (bad) return { ok: false, reason: `bad-offer: ${bad}` };
  return update((store) => {
    const id = idOf({ step, key, head });
    const tap = store.decisions[id];
    if (seen !== undefined && tap && (tap.label !== seen?.label || tap.at !== seen?.at)) return { ok: false, reason: 'tap-changed' };
    const nonce = randomUUID();
    // An older head's offer of the same step and key must not take a later tap: close it (the stale tap then records nothing).
    for (const other of Object.values(store.offers)) {
      if (other?.step === step && other?.key === key && other.open === true) other.open = false;
    }
    store.offers[id] = { nonce, step, key, head: String(head).toLowerCase(), tree: tree ?? null, cwd: cwd ?? null, spec, labels: spec.options.map((o) => o.label), at: new Date().toISOString(), open: true };
    delete store.decisions[id];
    return { ok: true, nonce };
  });
}

/**
 * decisionRecord({ step, key, head, label, entry?, audit?, session?, nonce? }) -> { ok: true } | { ok: false, reason }. `session` is the full id of the recording session (stored as sessionId).
 * Records only an EXACT label of the open offer for the triple, then closes the offer. Reasons: no-open-offer, question-changed, no-match, lock.
 * A label that ends the question (such as "Keep open") is still a decision: the reader decides what a label means.
 * `nonce` (optional) names the question that the tap answers: the nonce of the offer that the hook read. When another question took its place before this lock, nothing records
 * and the new question stays open (counsel T1 of the one-tap switch: a tap on one card must not count for the next card). With no nonce the open offer takes the tap.
 */
export function decisionRecord({ step, key, head, label, entry, audit, session, nonce }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return { ok: false, reason: 'no-open-offer' };
  let logged = { ok: true };
  const result = update((store) => {
    const id = idOf({ step, key, head });
    const offer = store.offers[id];
    if (!offer || offer.open !== true) return { ok: false, reason: 'no-open-offer' };
    if (nonce !== undefined && offer.nonce !== nonce) return { ok: false, reason: 'question-changed' };
    if (typeof label !== 'string' || !offer.labels.includes(label)) return { ok: false, reason: 'no-match' };
    // tapAt is the time of Dave's tap and `entry` the entry point of the process that recorded it (CLAUDE_CODE_ENTRYPOINT of the hook). Both are stamped
    // here, once, on EVERY decision: a paid post later ages on tapAt and reads the stamp (card prflow-paid-run-guard). A call with no entry stamps null.
    const at = new Date().toISOString();
    // The decision log (card decision-append-log): the line goes to disk BEFORE the row, with the same `at`, so a use, an age-out or a drop can never remove the only record.
    // A failed append does not stop the tap (fail open); the caller reads `log` in the result and says so. `audit` is { session, lane } from the hook; both are cleaned here.
    const headLower = String(head).toLowerCase();
    logged = appendLogLine(decisionLogPath(), {
      v: LOG_VERSION, kind: 'tap', id: randomUUID(), at, step, key, ...parseKey(key), head: headLower, label,
      entry: isText(entry) ? entry : null, ...cleanAudit(audit), tree: isText(offer.tree) ? offer.tree : null,
    });
    // sessionId (design note E3, design counsel T1): the FULL id of the session whose hook recorded the tap, kept only when it is a non-empty text.
    // A row with none has no sessionId key, so an old call shape is unchanged and a seat check (t3-brief-accept) fails closed on it.
    store.decisions[id] = { label, at, tapAt: at, entry: isText(entry) ? entry : null, tree: offer.tree, nonce: offer.nonce, ...(isText(session) && session !== '' ? { sessionId: session } : {}) };
    offer.open = false;
    delete store.misses[id];
    return { ok: true };
  });
  // A good append keeps the old result shape ({ ok: true }); only a failed one adds `log`.
  return result?.ok === true && logged.ok === false ? { ok: true, log: logged } : result;
}

/** decisionRead({ step, key, head }) -> { label, at } | null. No lock; any read error is null. */
export function decisionRead({ step, key, head }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return null;
  const d = readStore(decisionsPath()).decisions[idOf({ step, key, head })];
  return d && typeof d.label === 'string' ? { label: d.label, at: d.at } : null;
}

/** The label, the row time, the tap time and the entry stamp of a stored row. A missing or non-text tapAt or entry is null (never defaulted). */
const stampedRow = (d) => ({ label: d.label, at: d.at, tapAt: isText(d.tapAt) ? d.tapAt : null, entry: isText(d.entry) ? d.entry : null });

/**
 * decisionRowRead({ step, key, head }) -> { label, at, tapAt, entry, sessionId, tree? } | null. Like decisionRead, with the stamp and the recording session.
 * `sessionId` is the full id that decisionRecord stored, or null (never defaulted). `tree` is there only for a tap on a card. No lock; any read error is null.
 */
export function decisionRowRead({ step, key, head }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return null;
  const d = readStore(decisionsPath()).decisions[idOf({ step, key, head })];
  return d && typeof d.label === 'string' ? { ...stampedRow(d), sessionId: isText(d.sessionId) && d.sessionId !== '' ? d.sessionId : null, ...(isCardTree(d.tree) ? { tree: d.tree } : {}) } : null;
}

/**
 * decisionHeld({ step, keys, head, isYes }) -> boolean. True when Dave has a word at this head that a step with no tap must not pass by (card app-one-click): for one of the
 * keys he was asked and his answer is no yes, or there is none. A question with no answer counts, open or closed, because offerWrite drops the answer that it asks again and
 * closes the question of another head. A store that is there and cannot be read counts too: a refusal may stand in it. No lock.
 */
export function decisionHeld({ step, keys, head, isYes }) {
  const { store, unreadable } = readStoreStrict(decisionsPath());
  if (unreadable) return true;
  return keys.some((key) => {
    const id = idOf({ step, key, head });
    const answer = store.decisions[id];
    const asked = store.offers[id] !== undefined || answer !== undefined;
    return asked && !(isText(answer?.label) && isYes(answer.label));
  });
}

/**
 * decisionNewest({ steps, key }) -> { step, label, head, at } | null. The newest word of Dave on a key over the given steps and EVERY head (card app-one-click): a "Keep open"
 * at a newer head ends an older "Land now". A question that is still open is a word too, with label null: offerWrite drops the answer that it asks again, so an older yes
 * must not come back before Dave taps. `at` is the time of the tap or of the question. Null when there is no word, and when one time cannot be read: nobody can say then
 * which word is the newest (fail closed). Two words of the same time: the open question, else the later written one. No lock; any read error is null.
 */
export function decisionNewest({ steps, key }) {
  const store = readStore(decisionsPath());
  const answers = Object.entries(store.decisions).filter(([, d]) => typeof d?.label === 'string').map(([id, d]) => {
    const [step, k, head] = id.split('\n'); // the parts of idOf
    return { step, key: k, head, label: d.label, at: d.tapAt ?? d.at };
  });
  const questions = Object.values(store.offers).filter((o) => o?.open === true).map((o) => ({ step: o.step, key: o.key, head: o.head, label: null, at: o.at }));
  let newest = null;
  for (const word of [...answers, ...questions]) {
    if (word.key !== key || !steps.includes(word.step)) continue;
    if (!Number.isFinite(Date.parse(word.at))) return null;
    if (newest === null || Date.parse(word.at) >= Date.parse(newest.at)) newest = { step: word.step, label: word.label, head: word.head, at: word.at };
  }
  return newest;
}

/** The cap in whole cents that a label names with "up to $X" (up to 2 decimals), or null: a label with no price is no paid yes. Only a positive price counts. */
export function capCentsOfLabel(label) {
  const m = /up to \$(\d+(?:\.\d{1,2})?)/.exec(String(label ?? ''));
  const cents = m ? Math.round(Number(m[1]) * 100) : 0;
  return cents > 0 ? cents : null;
}

/**
 * paidRoundWrite({ key, head, label, tapAt, entry }) -> { ok: true } | { ok: false, reason }. Writes the one paid yes of a paid pick: step `paid-round`,
 * the PR key, the head, the tapped label, the tap's own time (tapAt) and the tap's entry stamp, both copied from the tap the confirm used up.
 * The row keeps its own `at` (now) for the prune. It writes nothing for a label with no price, or a tapAt or entry that is not text:
 * no price, no yes; no stamp, no yes. It replaces an older row of the same triple.
 */
export function paidRoundWrite({ key, head, label, tapAt, entry }) {
  if (!isText(key) || !isText(head)) return { ok: false, reason: 'bad-row: key and head are needed' };
  if (capCentsOfLabel(label) === null) return { ok: false, reason: 'no-price: the tapped label names no price' };
  if (!isText(tapAt) || !isText(entry)) return { ok: false, reason: 'no-stamp: the tap has no tap time or entry point' };
  return update((store) => {
    store.decisions[idOf({ step: 'paid-round', key, head })] = { label, at: new Date().toISOString(), tapAt, entry, tree: null, nonce: null };
    return { ok: true };
  });
}

/**
 * decisionUse({ step, key, head, label? }) -> { ok: true } | { ok: false, reason }. Uses the decision up (call it AFTER the action succeeds). Resets the miss count.
 * With a label, the row is used only when its label is that one, else { ok: false, reason: 'label-changed' } and the row stays: a tap that Dave recorded
 * between the read and the use is not used up by the decision that was read (PR 576 follow-up, item 2). No label: the row is used whatever its label.
 * Two more guards, both optional (an old call behaves as before), both judged inside the lock on the stored row, after the label check:
 * `at` (the tap time that was read): a row with another time is a newer tap of the same label, { ok: false, reason: 'tap-changed' } and it stays.
 * `check(row) -> boolean`: false is { ok: false, reason: 'slot-changed' } and the row stays (the caller judges the row against a clock read at the use).
 * `paidRound` (card prflow-paid-run-guard, seat option A): in the SAME lock that uses the tap up, the paid-round row of the same key and head is written from the used
 * row (its label, tapAt and entry stamp). The tap and its paid row are one step: a drop of the taps before the use leaves no tap and so no row; a drop after it removes the
 * row. The result then carries `paid`: { ok: true } or { ok: false, reason } (no price, no stamp: the tap is still used up and no row is written).
 * `keepOfferOnMiss` (step 2, item 5): with no row, return `no-decision` and keep the open offer. One call in one lock replaces a read followed by a use.
 * `landRow` (card high-pick-land-when-ready): the same for the land decision of the pick "No review, land when READY": step `land`, label LAND_PICK_LABEL, the tap's stamp;
 * the result carries `land`. A review use WITHOUT landRow removes an earlier pick land row of the same key and head in the same lock; a Land-screen tap stays.
 */
export function decisionUse({ step, key, head, label, at, check, returnRow = false, paidRound = false, landRow = false, keepOfferOnMiss = false }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return { ok: false, reason: 'no-decision' };
  return update((store) => {
    const id = idOf({ step, key, head });
    if (typeof label === 'string' && store.decisions[id] && store.decisions[id].label !== label) return { ok: false, reason: 'label-changed' };
    if (typeof at === 'string' && store.decisions[id] && store.decisions[id].at !== at) return { ok: false, reason: 'tap-changed' };
    if (typeof check === 'function' && store.decisions[id] && check(store.decisions[id]) !== true) return { ok: false, reason: 'slot-changed' };
    const row = store.decisions[id];
    // `keepOfferOnMiss` (step 2, item 5): with no tap recorded, leave the open offer alone, so Dave's later tap still records. The default closes it (other callers).
    if (!row && keepOfferOnMiss === true) return { ok: false, reason: 'no-decision' };
    delete store.decisions[id];
    delete store.offers[id];
    delete store.misses[id];
    if (!row) return { ok: false, reason: 'no-decision' };
    const paid = paidRound === true ? paidRowFrom(store, { key, head, row }) : null;
    const land = landRow === true ? landRowFrom(store, { key, head, row }) : null;
    // A review tap that is NOT the land pick replaces an earlier land pick at this head (the same lock): the pick that said "land when READY" is no longer the pick.
    // A Land-screen tap (another label) stays. Only a review step can have written a pick row.
    if (step === 'review' && landRow !== true) {
      const landId = idOf({ step: 'land', key, head });
      if (store.decisions[landId]?.label === LAND_PICK_LABEL) delete store.decisions[landId];
    }
    // `returnRow`: the used row's stamp, taken inside the lock before the delete (a paid confirm copies it; no other caller asks for it).
    return { ok: true, ...(returnRow === true ? { row: stampedRow(row) } : {}), ...(paid ? { paid } : {}), ...(land ? { land } : {}) };
  });
}

/**
 * The label of the land decision that a review pick writes (card high-pick-land-when-ready). land-decision.mjs and decision-gate.ts read the step `land` with
 * a label that starts "Land when READY", so this one counts as Dave's Land tap for that head. Only a row with exactly this label is the pick's: dropLandPick
 * removes those and leaves a Land-screen tap alone.
 */
export const LAND_PICK_LABEL = 'Land when READY (from the review pick)';

/**
 * Writes the land decision of a used review tap into the store under the lock the caller holds: step `land`, the key and head of the used tap, the label
 * LAND_PICK_LABEL, the tap's own tapAt and entry stamp. { ok: true } or { ok: false, reason }: no stamp, no yes (the same rule as the paid-round row).
 * It replaces an older pick row of the same key and head. An older land row that is a Land yes of Dave's own (a Land-screen "Land now" or "Land when READY") stays as it
 * is: it already counts as the Land tap for this head, and a later drop must not remove it. An older refusal ("Keep open", "Return to draft") is replaced only when
 * this pick tap is NEWER than it (compared by tapAt); a refusal made after the pick tap stays, and so does one whose time cannot be read.
 */
function landRowFrom(store, { key, head, row }) {
  const stamp = stampedRow(row);
  if (!isText(stamp.tapAt) || !isText(stamp.entry)) return { ok: false, reason: 'no-stamp: the tap has no tap time or entry point' };
  const landId = idOf({ step: 'land', key, head });
  const older = store.decisions[landId];
  // A Land yes of Dave's own ("Land now", "Land when READY") stays.
  if (older && older.label !== LAND_PICK_LABEL && /^Land (?:now|when READY)\b/.test(String(older.label))) return { ok: true, kept: true };
  // A refusal made AFTER the pick tap is Dave's later word: it stays (no yes against a newer no).
  if (older && older.label !== LAND_PICK_LABEL) {
    const olderMs = Date.parse(older.tapAt ?? older.at);
    const pickMs = Date.parse(stamp.tapAt);
    if (!(pickMs > olderMs)) return { ok: false, reason: 'refused-later: a Land refusal at this head is newer than the pick tap' };
  }
  store.decisions[landId] = { label: LAND_PICK_LABEL, at: new Date().toISOString(), tapAt: stamp.tapAt, entry: stamp.entry, tree: null, nonce: null };
  return { ok: true };
}

/**
 * landPickFromCard({ key, head, label, at, check }) -> { ok: true, row, land } | { ok: false, reason }. The use of a tap on "No review, land when READY" whose question showed
 * a card. The guards are those of decisionUse (label-changed, tap-changed, slot-changed). Then, in ONE lock, the tap, its offer and its misses go, and the land row gets the
 * `tree` of the tap, so the land step checks the card that Dave read. An earlier Land yes of Dave's own at this head goes when this tap is newer: his last word was on this card.
 * decisionUse writes the land row with `tree: null` and stays as it is: two built hooks hold a copy of it and of landRowFrom, so a change there needs a hook build. No hook
 * imports this function.
 */
export function landPickFromCard({ key, head, label, at, check }) {
  if (![key, head, label, at].every(isText) || typeof check !== 'function') return { ok: false, reason: 'no-decision' };
  return update((store) => {
    const id = idOf({ step: 'review', key, head });
    const row = store.decisions[id];
    if (!row) return { ok: false, reason: 'no-decision' };
    if (row.label !== label) return { ok: false, reason: 'label-changed' };
    if (row.at !== at) return { ok: false, reason: 'tap-changed' };
    if (check(row) !== true) return { ok: false, reason: 'slot-changed' };
    if (!isCardTree(row.tree)) return { ok: false, reason: 'no-card: the tap names no card' };
    for (const group of [store.decisions, store.offers, store.misses]) delete group[id];
    const landId = idOf({ step: 'land', key, head });
    const older = store.decisions[landId];
    // Only a tap with a stamp can write a land row (landRowFrom), so only such a tap may take an older yes away.
    if (older && isText(row.entry) && Date.parse(row.tapAt) > Date.parse(older.tapAt ?? older.at)) delete store.decisions[landId];
    const land = landRowFrom(store, { key, head, row });
    if (land.ok === true && land.kept !== true) store.decisions[landId].tree = row.tree;
    return { ok: true, row: stampedRow(row), land };
  });
}

/**
 * dropLandPick({ key }) -> { ok: true, dropped } | { ok: false, reason }. Removes the land decisions of the key, at ALL heads, whose label is LAND_PICK_LABEL, in ONE
 * locked update. A land row of another label (a Land-screen tap) stays. Used when a PR goes back to draft: the pick that said "land when READY" is no longer
 * the pick. An unreadable store is refused and left as it was, like dropKey.
 */
export function dropLandPick({ key } = {}) {
  if (!isText(key)) return { ok: false, reason: 'bad-drop: a key is needed' };
  const prefix = `land\n${key}\n`;
  return update((store) => {
    let dropped = 0;
    for (const id of Object.keys(store.decisions)) {
      if (id.startsWith(prefix) && store.decisions[id]?.label === LAND_PICK_LABEL) { delete store.decisions[id]; dropped += 1; }
    }
    return { ok: true, dropped };
  }, { strict: true });
}

/** Writes the paid-round row of a used tap into the store under the lock the caller holds. { ok: true } or { ok: false, reason }: the same refusals as paidRoundWrite (no price, no stamp). */
function paidRowFrom(store, { key, head, row }) {
  const stamp = stampedRow(row);
  if (capCentsOfLabel(stamp.label) === null) return { ok: false, reason: 'no-price: the tapped label names no price' };
  if (!isText(stamp.tapAt) || !isText(stamp.entry)) return { ok: false, reason: 'no-stamp: the tap has no tap time or entry point' };
  store.decisions[idOf({ step: 'paid-round', key, head })] = { label: stamp.label, at: new Date().toISOString(), tapAt: stamp.tapAt, entry: stamp.entry, tree: null, nonce: null };
  return { ok: true };
}

/** missCount({ step, key, head }) -> the misses in the last hour (0 when none). */
export function missCount({ step, key, head }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return 0;
  return liveMisses(readStore(decisionsPath()).misses[idOf({ step, key, head })]);
}

/**
 * missBump({ step, key, head }) -> the new count. Miss 1 and 2 may re-ask (MAX_REASKS); a count above MAX_REASKS means stop.
 * Fails closed: when the store cannot be locked it returns MAX_REASKS + 1.
 */
export function missBump({ step, key, head }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return MAX_REASKS + 1;
  const r = update((store) => {
    const id = idOf({ step, key, head });
    const prior = store.misses[id];
    const count = liveMisses(prior) + 1;
    // Once the count is above MAX_REASKS the stop is on: a later miss must not restart its window (MISS_TTL_MS counts from `at`).
    const at = count - 1 > MAX_REASKS ? prior.at : new Date().toISOString();
    store.misses[id] = { count, at };
    return { ok: true, count };
  });
  return r.ok === true ? r.count : MAX_REASKS + 1;
}

/**
 * dropKey({ steps, key }) -> { ok: true, dropped } | { ok: false, reason }. Removes every decision, offer and miss of the listed steps for the key,
 * at ALL heads, in ONE locked update (a crash cannot leave half a drop). `dropped` is the number of rows removed. A bad call (no steps, an unknown
 * step, no key) removes nothing and returns reason 'bad-drop: ...'. The key matches whole: PR 7 never takes the rows of PR 70.
 * A store file that exists but cannot be read or parsed is refused (reason 'unreadable-store') and left as it was: replacing it with an empty store
 * would lose the taps of every other PR. A store that is not there is a good empty drop.
 * Used when a PR goes back to draft: a tap Dave made for the old question must not record for the new one (card prflow-paid-run-guard).
 */
export function dropKey({ steps, key, landPick = false } = {}) {
  if (!Array.isArray(steps) || steps.length === 0 || !steps.every((s) => STEPS.includes(s)) || !isText(key)) return { ok: false, reason: 'bad-drop: steps and key are needed' };
  const prefixes = steps.map((step) => `${step}\n${key}\n`); // the id of idOf, up to the head
  const landPrefix = `land\n${key}\n`;
  return update((store) => {
    let dropped = 0;
    for (const group of [store.offers, store.decisions, store.misses]) {
      for (const id of Object.keys(group)) {
        if (prefixes.some((prefix) => id.startsWith(prefix))) { delete group[id]; dropped += 1; }
      }
    }
    // `landPick`: in the SAME update, the land decisions of the key whose label is LAND_PICK_LABEL go too (a Land-screen tap stays). One lock, no half drop.
    if (landPick === true) {
      for (const id of Object.keys(store.decisions)) {
        if (id.startsWith(landPrefix) && store.decisions[id]?.label === LAND_PICK_LABEL) { delete store.decisions[id]; dropped += 1; }
      }
    }
    return { ok: true, dropped };
  }, { strict: true });
}

/** The steps a carry moves from one head to the next (card prepr-stamp-disjoint-merge). Never open-pr, paid-round or cli-skip. */
const CARRY_STEPS = Object.freeze(['review', 'land']);
const CARRY_MAX_AGE_MS = 24 * 3600 * 1000;

/** The in-lock re-checks must finish inside this bound (counsel T5): the store lock serves every session's taps. A miss refuses the carry and releases the lock. */
const IN_LOCK_DEADLINE_MS = 8000;

/**
 * decisionCarry({ cwd, fromHead, toHead, key?, bodySha?, deps? }) -> { ok: true, carried: [step] } | { ok: false, reason }. The writer of the carry (stamp-keep.mjs carryFromCwd calls it).
 * It does NOT trust its caller. Two phases (counsel T2-B, E4, T5):
 *   1. NO lock held: carryPrepare (stamp-keep.mjs) reads the stamp, the open PR on GitHub (the key is the PR number, the body hash is the hash of the PR body on GitHub), fork main (ls-remote,
 *      GitHub and the local ref must agree) and runs the whole predicate: merge chain, merge-trees, second parents, card files, deny floor, import closure, gate table. A `key` or `bodySha` of
 *      the caller is only a cross-check and must equal what was read. Any `mainSha` or verdict of the caller is ignored.
 *   2. The stamp lock, then the store lock: only LOCAL re-checks, each git call bounded (5 s) and the whole phase bounded (IN_LOCK_DEADLINE_MS): HEAD, branch, no replace ref or merge driver, the local
 *      fork/main ref still equals the pre-read, and no stamp.void marker newer than the stamp. Then the rows and the stamp move.
 * A step is carried only when its row exists at `fromHead`, is not priced (capCentsOfLabel), has a tap time under 24 hours old (E1: a carry never renews a clock), and the new head has no row and no
 * open offer for that step (a newer word of Dave stays). The old row moves WHOLE into the `carries` section (own age cap, read by no gate; pruned on every update); the row at the new head is a copy
 * with the same `at`, `tapAt`, `entry`, `tree` and `nonce` plus `carriedFrom` (E-1: pre-pr drops it through decisionDropCarried when its own run at that head fails or voids). The log line
 * (kind `carry`) is written BEFORE the rows move. Run twice, it moves nothing. `deps` are test seams, honored only inside node --test.
 */
export function decisionCarry({ cwd, fromHead, toHead, key: callerKey, bodySha: callerBody, deps = {} } = {}) {
  const isHead = (h) => /^[0-9a-f]{40}$/.test(String(h));
  if (!isHead(fromHead) || !isHead(toHead) || fromHead === toHead || !isText(cwd)) return { ok: false, reason: 'bad-carry: two different 40-hex heads and a folder are needed' };
  const D = seamsOf(deps);
  const prep = carryPrepare({ cwd, fromHead, toHead, deps });
  if (!prep.ok) return { ok: false, reason: /^(?:not-|no stamp|the stamp file|no open PR|the PR head)/.test(prep.why) ? prep.why : `predicate: ${prep.why}` };
  if (callerKey !== undefined && callerKey !== prep.key) return { ok: false, reason: `key: ${callerKey} is not the key of the open PR (${prep.key})` };
  if (callerBody !== undefined && callerBody !== prep.bodySha) return { ok: false, reason: 'body: the body hash of the caller is not the hash of the PR body on GitHub' };
  const key = prep.key;
  (D.beforeLock ?? D.beforeWrite)?.(); // test seam: time passes between the pre-read and the locks
  const locked = withLock(prep.stampFile, { lockWaitMs: D.lockWaitMs ?? 5000 }, () => {
    let again;
    try { again = readFileSync(prep.stampFile, 'utf8'); } catch { return { ok: false, reason: 'stamp-changed: the stamp is gone between the check and the lock' }; }
    if (again !== prep.stampText) return { ok: false, reason: 'stamp-changed: the stamp changed between the check and the write' };
    const moved = update((store) => {
      const git = makeGit(cwd, { deadline: Date.now() + (D.inLockDeadlineMs ?? IN_LOCK_DEADLINE_MS) });
      const failed = (r, what) => (r.ok ? null : { ok: false, reason: `${/deadline|timeout/.test(r.err ?? '') ? 'deadline' : 'git'}: ${what} (${r.err || 'failed'})` });
      const headNow = git(['rev-parse', 'HEAD']);
      if (failed(headNow, 'HEAD')) return failed(headNow, 'HEAD');
      if (headNow.stdout.trim().toLowerCase() !== toHead) return { ok: false, reason: 'not-head: the folder HEAD is not the new head' };
      const branch = git(['branch', '--show-current']);
      if (failed(branch, 'branch')) return failed(branch, 'branch');
      if (branch.stdout.trim() !== prep.stamp.branch) return { ok: false, reason: 'not-branch: the branch changed since the check' };
      const refusal = replaceRefusal(git);
      if (refusal) return { ok: false, reason: `predicate: git history cannot be trusted: ${refusal}` };
      const local = localForkMain(git);
      if (local !== prep.mainSha) return { ok: false, reason: `predicate: the local fork/main ref (${String(local).slice(0, 8)}) moved after the pre-read (${prep.mainSha.slice(0, 8)}): run again` };
      // The marker is read again right before the rows move, after all git work (counsel T4-B): a pre-pr run that could not take the stamp lock voids this stamp.
      const marker = voidMarkerOf(prep.stampFile);
      if (marker && !(Date.parse(prep.stamp.at) > marker.at)) return { ok: false, reason: 'predicate: the stamp was voided by a pre-pr run that could not take the stamp lock (stamp.void)' };
      const now = (D.now ?? Date.now)(); // `now` is a test seam (inside node --test only): time passes while a lock is waited for
      // CodeRabbit round 1 (decisions.mjs:595): a stamp a few seconds under 24 hours old at the pre-lock read can be older when the locks are won. The stamp time is never renewed, so it is read again here.
      // This check sits above the creation of the `carries` section, so a refusal leaves the store as it was (seat pre-slot review).
      if (!(now - Date.parse(prep.stamp.at) <= STAMP_MAX_AGE_MS)) return { ok: false, reason: 'predicate: the stamp turned 24 hours old while the carry waited for the locks' };
      const carries = isPlain(store.carries) ? store.carries : (store.carries = {});
      const todo = [];
      for (const step of CARRY_STEPS) {
        const from = idOf({ step, key, head: fromHead });
        const to = idOf({ step, key, head: toHead });
        const row = store.decisions[from];
        if (!row || typeof row.label !== 'string' || capCentsOfLabel(row.label) !== null) continue;
        if (!(now - Date.parse(row.tapAt ?? row.at) <= CARRY_MAX_AGE_MS)) continue; // E1: a tap older than the stamp is not kept alive by a carry
        if (store.decisions[to] || store.offers[to]?.open === true) continue;
        todo.push({ step, from, to, row });
      }
      if (todo.length === 0) { if (Object.keys(carries).length === 0) delete store.carries; return { ok: true, carried: [] }; }
      const logged = appendLogLine(decisionLogPath(), { v: LOG_VERSION, kind: 'carry', id: randomUUID(), at: new Date(now).toISOString(), key, ...parseKey(key), from: fromHead, to: toHead, steps: todo.map((x) => x.step), merges: prep.merges, main: prep.mainSha });
      if (logged.ok !== true) { if (Object.keys(carries).length === 0) delete store.carries; return { ok: false, reason: `carry-log: ${logged.reason}` }; } // no empty carries section in a store the carry did not change (seat re-review, nit 4)
      for (const x of todo) {
        carries[x.from] = { ...x.row, carriedTo: toHead, carriedAt: new Date(now).toISOString() };
        store.decisions[x.to] = { ...x.row, carriedFrom: fromHead };
        delete store.decisions[x.from];
      }
      return { ok: true, carried: todo.map((x) => x.step) };
    }, { strict: true });
    if (!moved.ok) return moved;
    D.afterStore?.(); // test seam: a word of Dave lands between the store update and the stamp write
    if (D.crashAfter === 'store') return { ok: false, reason: 'stopped after the store update (test)' };
    // Seat review, item D: a stamp that cannot be written after the rows moved must not leave the Land tap at the new head and the stamp at the old one. The rows go back.
    try {
      if (D.failStampWrite) throw new Error('the stamp write failed (test)');
      writeCarriedStamp({ stampFile: prep.stampFile, stamp: prep.stamp, head: toHead });
    } catch (err) {
      return { ok: false, reason: undoCarry({ key, fromHead, toHead, steps: moved.carried, err }) };
    }
    return moved;
  });
  if (locked?.ok === false && locked.reason === 'lock') return { ok: false, reason: 'the stamp lock is held by another process (lock)' };
  return locked;
}

/**
 * The undo of a carry whose stamp write failed (seat review, item D): the copies at the new head go and the whole rows come back from `carries` to the old head.
 * Returns the reason text of the failed carry. When the undo itself fails, the carried rows at the new head are dropped as a last step and the text says so.
 */
function undoCarry({ key, fromHead, toHead, steps, err }) {
  const what = `stamp-write: the stamp could not be written (${String(err?.message ?? err).split('\n')[0]})`;
  let undone;
  // CodeRabbit round 1 (decisions.mjs:646 and :654): a tap that Dave records at the old head while the stamp write fails is newer than the archived row and stays. The reason names, per step,
  // what is back at the old head, what was kept because a newer tap stands there, and what could not be restored (the saved row is gone).
  const restored = [];
  const keptNewer = [];
  const copyGone = [];
  const gone = [];
  try {
    undone = update((store) => {
      for (const step of steps) {
        const from = idOf({ step, key, head: fromHead });
        const to = idOf({ step, key, head: toHead });
        const kept = store.carries?.[from];
        // Seat pre-slot review, must-fix 1: a row goes back only when the copy of the failed carry at the new head is still there and is deleted now. A copy that is already gone was dropped by a
        // failing pre-pr or replaced by a fresh tap: the saved row stays archived (as on main), or the keep-less rule would break and a Land tap would be live again at the old head.
        if (store.decisions[to]?.carriedFrom !== fromHead) { copyGone.push(step); continue; }
        delete store.decisions[to];
        if (store.decisions[from]) { keptNewer.push(step); if (kept) delete store.carries[from]; continue; }
        if (!kept) { gone.push(step); continue; }
        const { carriedTo: _t, carriedAt: _a, ...row } = kept;
        store.decisions[from] = row;
        delete store.carries[from];
        restored.push(step);
      }
      if (isPlain(store.carries) && Object.keys(store.carries).length === 0) delete store.carries;
      return { ok: true };
    }, { strict: true });
  } catch (e) { undone = { ok: false, reason: String(e?.message ?? e) }; }
  if (undone?.ok === true) {
    const parts = [];
    if (restored.length) parts.push(`back at the old head: ${restored.join(', ')}`);
    if (keptNewer.length) parts.push(`kept as it is (a newer tap stands at the old head): ${keptNewer.join(', ')}`);
    if (copyGone.length) parts.push(`not restored (the copy at the new head was already gone): ${copyGone.join(', ')}; tap again if you need it`);
    if (gone.length) parts.push(`not restored (the saved row is gone): ${gone.join(', ')}; tap again at the old head`);
    if (parts.length === 0) parts.push('no row had moved: nothing to put back'); // a stamp-only carry
    return `${what}; ${parts.join('; ')}; run --carry again`;
  }
  const dropped = decisionDropCarried({ head: toHead });
  return `${what}; the rows could not be put back (${undone?.reason ?? 'no answer'}), ${dropped.ok ? 'the carried rows at the new head were dropped' : `the drop failed too (${dropped.reason})`}: tap again at the new head, or run --carry again`;
}

/**
 * decisionDropCarried({ head }) -> { ok: true, dropped } | { ok: false, reason }. Removes the rows at `head` that a carry put there (they carry `carriedFrom`). pre-pr calls it when its own run at
 * that head FAILs or cannot write the stamp (counsel E-1): a carried review pick or Land tap must not outlive a failing run at the head it was carried to. A row that Dave tapped at that head
 * has no `carriedFrom` and stays.
 */
export function decisionDropCarried({ head, lockWaitMs = null } = {}) {
  if (!/^[0-9a-f]{40}$/i.test(String(head))) return { ok: false, reason: 'bad-head' };
  const h = String(head).toLowerCase();
  const carriedAt = (store) => Object.keys(store.decisions).filter((id) => id.split('\n')[2] === h && isText(store.decisions[id]?.carriedFrom));
  // Seat review, item A: a drop with nothing to drop must not lock or rewrite the store (every failing pre-pr run calls this, and the store is Dave's live one). An unreadable store still goes on to update(), which refuses it.
  const peek = readStoreStrict(decisionsPath());
  if (peek.store && carriedAt(peek.store).length === 0) return { ok: true, dropped: 0 };
  return update((store) => {
    const ids = carriedAt(store);
    for (const id of ids) delete store.decisions[id];
    return { ok: true, dropped: ids.length };
  }, { strict: true, lockWaitMs }); // a handled signal passes a short wait (pre-pr.mjs handleRunSignal): the process ends soon
}

/**
 * The open offers and, from the same read, why the list says nothing: { offers, unreadable }. `unreadable` is null, 'read' or 'text' (readStoreStrict). The AskUserQuestion hook
 * matches an answer against the offers, and it tells Dave that his tap was not recorded when the store could not be read. A second read for that answer can be good again.
 */
export function openOffers() {
  const { store, unreadable = null } = readStoreStrict(decisionsPath());
  return { offers: Object.values(store?.offers ?? {}).filter((o) => o?.open === true), unreadable };
}

/** The open offers: [{ nonce, step, key, head, tree, cwd, spec, labels, at }]. */
export function offerList() {
  return openOffers().offers;
}

/** The newest offer of the triple, open or closed, or null. The engine reads its spec.values to map a label to a pathway. */
export function offerRead({ step, key, head }) {
  if (!STEPS.includes(step) || !isText(key) || !isText(head)) return null;
  return readStore(decisionsPath()).offers[idOf({ step, key, head })] ?? null;
}

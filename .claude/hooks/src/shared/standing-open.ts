/**
 * The standing yes for a draft open (Dave, 12-08, card decision-standing-open-pr): decision-gate allows one create with no tap when
 * a fresh pre-pr PASS stamp and a seat GO row are both on the exact pushed head, and the command and the body are the ones proven here.
 * Everything here answers "no" on any doubt: the caller then keeps its deny and Dave is asked. A land is never touched.
 *
 * The GO row reader mirrors the digest of scripts/coordination/seat-facts.mjs (verifyRow). That file is not imported: it runs main()
 * when it is bundled. The test writes its rows with the real writeRow, so a change of the row format fails there.
 * Limits, told to Dave at the Land tap: the stamp and the rows are plain files, and the digest catches drift, not forgery. The gate locks
 * tool writes and plain shell text for both. It does not stop (1) code that imports writeRow (node -e, a scratch script), (2) the
 * seat's session id set on the real go verb, (3) a program that builds the path (python -c, [IO.File]::WriteAllText, a PowerShell
 * alias), (4) a junction to the folder. A GO row never expires and cannot be revoked (the 24 h stamp age bounds the window); the
 * pushed head is the local fork/<branch> ref, as in pre-pr-gate. The allow opens a draft only: the Land tap stays Dave's.
 *
 * Apps (Dave, 12-27, card app-one-click): a draft of a registered app opens with no tap too. An app has no seat GO row. Its contract on CCv3 main (appContractIn)
 * stands in that place, and its stamp may hold the skip reason app-config when that contract says cli_review false. An app stamp proves less than a CCv3 stamp: the
 * gates come from the config of the app branch, and with cli_review false no code review ran. Dave knows both (his answer of 12-27).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface GoRowFile { name: string; text: string }
/**
 * The row files of the GO store under a home folder. No folder: no rows. A read error throws: the caller keeps the tap.
 * With a head, only the files whose name carries the head's first 8 characters are read (writeRow names a file
 * <ms>-<kind>-<head8>-<nonce>.json), plus the anchor file that a go-kept row of the head names. The store grows by about 500 rows a day and a full
 * read took p95 4.2 s at 2,000 rows (red-team E4, hook timeout 10 s). hasGoRow still checks the head, the digest and the anchor, so a file
 * named for another head cannot count.
 */
export function readGoRows(home: string, head?: string): GoRowFile[] {
  const dir = join(home, '.claude', 'state', 'seat-facts', 'rows');
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  const read = (name: string): GoRowFile => ({ name, text: readFileSync(join(dir, name), 'utf8') });
  if (!head) return names.map(read);
  const mark = `-${head.slice(0, 8)}-`;
  const own = names.filter((n) => n.includes(mark)).map(read);
  const anchors = new Set<string>();
  for (const f of own) {
    try {
      const a = (JSON.parse(f.text) as Row).facts?.anchor;
      if (typeof a === 'string' && !own.some((o) => o.name === a) && names.includes(a)) anchors.add(a);
    } catch { /* a torn file counts for nothing */ }
  }
  return [...own, ...[...anchors].map(read)];
}

interface Row { schema?: unknown; kind?: unknown; lane?: unknown; head?: unknown; result?: unknown; facts?: { anchor?: unknown }; digest?: unknown }

function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A stored row that passes its digest and is a PASS, else null. */
function passRow(text: string): Row | null {
  try {
    const row = JSON.parse(text) as Row;
    const { digest, ...rest } = row;
    return row.schema === 1 && row.result === 'PASS' && typeof row.lane === 'string' && digest === sha256(canon(rest)) ? row : null;
  } catch {
    return null;
  }
}

/** True when a go row, or a go-kept row with its anchor go row of the same lane, is at exactly this head. */
export function hasGoRow(files: GoRowFile[], head: string): boolean {
  return files.some((f) => {
    const row = passRow(f.text);
    if (row === null || row.head !== head) return false;
    if (row.kind === 'go') return true;
    if (row.kind !== 'go-kept') return false;
    const anchor = files.find((a) => a.name === row.facts?.anchor);
    const go = anchor ? passRow(anchor.text) : null;
    return go !== null && go.kind === 'go' && go.lane === row.lane;
  });
}

const FIELD_FLAGS = new Set(['-F', '--field', '-f', '--raw-field']);
/** The flags whose value gh types: true becomes a boolean and @path reads a file. */
const TYPED_FLAGS = new Set(['-F', '--field']);
const FIELD_KEYS = new Set(['head', 'base', 'title', 'body', 'draft']);

export interface DraftCreate { head: string; bodyPath: string }
/** Output filters of gh api. They change what gh prints, never the request. */
const JQ_FLAGS = new Set(['--jq', '-q']);
// A jq program can print the environment (env, $ENV), and a token is in it. So only field names pass: a list of dotted paths, or one flat
// object of names with dotted paths. A bare name as a value is a jq function call, so every value starts with a dot.
const JQ_NAME = '[A-Za-z_][A-Za-z0-9_]*';
const JQ_PATH = `(?:\\.${JQ_NAME})+`;
const JQ_ITEM = `${JQ_NAME}(?: *: *${JQ_PATH})?`;
const JQ_FIELDS = new RegExp(`^(?:${JQ_PATH}(?: *, *${JQ_PATH})*|\\{ *${JQ_ITEM}(?: *, *${JQ_ITEM})* *\\})$`);
/** The branch of a head value: bare, or prefixed by the owner of `repo` (the same branch of the same repo). Null for any other colon. */
function branchOf(head: string, repo: string): string | null {
  const parts = head.split(':');
  if (parts.length === 1) return head || null;
  return parts.length === 2 && parts[0].toLowerCase() === repo.split('/')[0].toLowerCase() ? parts[1] || null : null;
}
/**
 * The words after `gh api`, read whole: one endpoint (the pulls of `repo`), an optional POST, the five fields, each at most once, and at most
 * one field-list --jq. Null for any other word, a draft that is not the typed `true`, a body that is not a typed @file, or a head of another owner.
 */
export function draftCreateOf(words: string[], repo: string): DraftCreate | null {
  const fields = new Map<string, { value: string; typed: boolean }>();
  let endpoint = false;
  let jq = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    // GitHub reads owner and repo names without case, and CCV3_REPO is lower case.
    if (w.toLowerCase() === `repos/${repo}/pulls`.toLowerCase() && !endpoint) { endpoint = true; continue; }
    if ((w === '-X' || w === '--method') && words[i + 1] === 'POST') { i++; continue; }
    if (JQ_FLAGS.has(w) && !jq && JQ_FIELDS.test(words[i + 1] ?? '')) { jq = true; i++; continue; }
    if (!FIELD_FLAGS.has(w)) return null;
    const pair = words[++i] ?? '';
    const eq = pair.indexOf('=');
    const key = pair.slice(0, eq);
    if (eq <= 0 || !FIELD_KEYS.has(key) || fields.has(key)) return null;
    fields.set(key, { value: pair.slice(eq + 1), typed: TYPED_FLAGS.has(w) });
  }
  const draft = fields.get('draft');
  const body = fields.get('body');
  const head = branchOf(fields.get('head')?.value ?? '', repo);
  if (!endpoint || draft?.value !== 'true' || !draft.typed || head === null) return null;
  // Seat ruling P2: a draft for another base is another change.
  if (fields.get('base')?.value !== 'main') return null;
  if (!body || !body.typed || !body.value.startsWith('@') || body.value.length < 2 || body.value === '@-') return null;
  // A typed value that opens with @ reads a file: only the checked body file may be sent.
  if ([...fields].some(([key, f]) => key !== 'body' && f.typed && f.value.startsWith('@'))) return null;
  const bodyPath = body.value.slice(1);
  // Seat ruling T2: a path that opens with / or \ is read one way by node and another by Git Bash (/tmp is %TEMP% there). Only /<drive>/ is safe.
  if (/^[\\/]/.test(bodyPath) && !/^\/[A-Za-z]\//.test(bodyPath)) return null;
  return { head, bodyPath };
}

/** The statuses a passed pre-pr run can hold (a FAIL row means no stamp is written, so a stamp with one was not made by pre-pr). */
const OK_STATUS = new Set(['PASS', 'NOTE', 'SKIP']);
/** Steps that every stamp written by pre-pr holds as PASS (its own names, scripts/github/pre-pr.mjs). */
const MUST_PASS = ['git:branch', 'git:clean', 'git:behind', 'evidence', 'git:stable'];
/** What the contract of an app says about its stamp. Absent: the CCv3 rule. */
export interface AppStampRule { cliReview: boolean }
/** The rows of a passed app run: every gate of the app as PASS, at least one, and the CLI review as PASS, or as SKIP when `skip` (app-config, or a verified docs-only branch). */
function appRowsProve(rows: { step?: unknown; status?: unknown }[], skip: boolean): boolean {
  const gates = rows.filter((r) => String(r.step).startsWith('gate:'));
  return gates.length > 0 && gates.every((r) => r.status === 'PASS') && rows.some((r) => r.step === 'coderabbit' && r.status === (skip ? 'SKIP' : 'PASS'));
}
/** Seat ruling T5: the stamp holds the result rows of a real run. A hand-written stamp that skips them keeps the tap. Not a lock: see the file header. */
function resultsProve(results: unknown, docsOnly: boolean, summaryOk: boolean): boolean {
  if (!Array.isArray(results) || results.length === 0) return false;
  const rows = results as { step?: unknown; status?: unknown }[];
  if (!rows.every((r) => r !== null && typeof r === 'object' && typeof r.step === 'string' && typeof r.status === 'string' && OK_STATUS.has(r.status))) return false;
  const passes = (step: string): boolean => rows.some((r) => r.step === step && r.status === 'PASS');
  // A NOTE counts only when the stamp says summary_ok (a word count, an older Head). A NOTE that hides a missing or unchecked file has no
  // summary_ok: the same rule as ship-ask.mjs.
  const summary = passes('summary') || (summaryOk && rows.some((r) => r.step === 'summary' && r.status === 'NOTE'));
  return summary && MUST_PASS.every(passes) && (docsOnly || passes('coderabbit'));
}
/** A time with Z or an offset: a bare time is read in the zone of the machine. */
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/;

const MAX_AGE_MS = 24 * 3_600_000;
const FUTURE_SLACK_MS = 5 * 60_000;
/** True when a stamp of this head was made for another body. Another head or a torn stamp gives false: then the stamp is the fault. */
export function bodyDiffers(raw: string | null, head: string, body: string): boolean {
  try {
    const s = JSON.parse(raw ?? '') as { head?: unknown; body_sha256?: unknown };
    return s.head === head && typeof s.body_sha256 === 'string' && s.body_sha256 !== sha256(body);
  } catch {
    return false;
  }
}
/**
 * A pre-pr stamp for this head and this body, under 24 hours old, whose code review ran (or a verified docs-only branch). Narrower than
 * pre-pr-gate on purpose: every other skip reason keeps the tap.
 * `app`: the stamp of an app run. The skip reason app-config then counts when the contract asks for no CLI review, and a passed gate of the app must be there.
 */
export function stampProves(raw: string | null, head: string, body: string | null, now: number, voidRaw: string | null = null, app: AppStampRule | null = null): boolean {
  if (raw === null || body === null) return false;
  try {
    const s = JSON.parse(raw) as Record<string, unknown>;
    // Counsel T4-B: a pre-pr run that could not take the stamp lock writes `<stamp>.void` { void: true, at }. A stamp that is not newer than it is void for the standing yes too.
    // A marker that does not parse voids (the catch below); a file that parses and does not say `void: true` is no marker (the same rule as pre-pr-gate.ts).
    if (voidRaw !== null) {
      const m = JSON.parse(voidRaw) as { at?: unknown; void?: unknown } | null;
      if (m !== null && typeof m === 'object' && m.void === true && !(Date.parse(String(s.at)) > Date.parse(String(m.at)))) return false;
    }
    const age = now - Date.parse(String(s.at));
    const docsOnly = s.cr_skipped === true && s.cr_skip_reason === 'docs-only' && s.cr_docs_only === true && s.docs_verified === true;
    const appSkip = app !== null && !app.cliReview && s.cr_skipped === true && s.cr_skip_reason === 'app-config';
    if (app !== null && !(Array.isArray(s.results) && appRowsProve(s.results, appSkip || docsOnly))) return false;
    return s.head === head && HAS_ZONE.test(String(s.at)) && Number.isFinite(age) && age <= MAX_AGE_MS && age >= -FUTURE_SLACK_MS
      && (s.cr_skipped === false || docsOnly || appSkip) && s.body_sha256 === sha256(body) && resultsProve(s.results, docsOnly || appSkip, s.summary_ok === true);
  } catch {
    return false;
  }
}

// ---------- the contract of an app ----------

/** What the gate needs of a contract: the git remote of the app clone, and whether pre-pr runs the CLI review for it. */
export interface AppContract { remote: string; cliReview: boolean }
/**
 * A copy of the contract rule of scripts/github/review-status.mjs (appContractOf). That file is not imported: it is the READY program, and a hook that bundles it
 * would be built again at each change of it. The rows D1 of decision-gate-app-one-click.test.ts run both over one table, so a change of one of them fails there.
 */
const NO_APP_REPOS = new Set(['rev4nchist/continuous-claude-v3']);
const HARNESS_DB_ENVS = new Set(['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL']);
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const matches = (v: unknown, re: RegExp): boolean => typeof v === 'string' && re.test(v);
const hasKeys = (v: Record<string, unknown>, keys: string[]): boolean => Object.keys(v).sort().join() === [...keys].sort().join();
const isMigrationRule = (v: unknown): boolean => v === 'none' || (isPlain(v) && hasKeys(v, ['dir', 'db_url_env', 'applied_table'])
  && matches(v.dir, /^[\w.-]+(\/[\w.-]+)*$/) && !String(v.dir).split('/').some((part) => part === '.' || part === '..')
  && matches(v.db_url_env, /^[A-Z][A-Z0-9_]*$/) && !HARNESS_DB_ENVS.has(String(v.db_url_env)) && matches(v.applied_table, /^[a-z_]\w*(\.[a-z_]\w*)?$/));
const isJobList = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'string' && n.trim() !== '') && new Set(v).size === v.length;

/**
 * The contract of `repo` (owner/name) in the text of review-router.config.json, or null: no text, a text that does not parse, no entry or two, a missing or bad
 * field, one more field, or the CCv3 repo. The caller reads the text from refs/heads/main of the CCv3 clone, never from the app: an app must not lower its own bar.
 */
export function appContractIn(text: string | null, repo: string): AppContract | null {
  const want = repo.toLowerCase();
  if (text === null || want === '' || NO_APP_REPOS.has(want)) return null;
  try {
    const all = (JSON.parse(text) as { appRepos?: unknown } | null)?.appRepos;
    const hits = isPlain(all) ? Object.keys(all).filter((k) => k.toLowerCase() === want) : [];
    const entry = hits.length === 1 ? (all as Record<string, unknown>)[hits[0]] : null;
    if (!isPlain(entry) || !hasKeys(entry, ['remote', 'required_checks', 'reviewers', 'cli_review', 'migrations'])) return null;
    const good = matches(entry.remote, /^[A-Za-z0-9][\w.-]*$/) && isJobList(entry.required_checks) && (entry.reviewers === 'none' || entry.reviewers === 'greptile')
      && typeof entry.cli_review === 'boolean' && isMigrationRule(entry.migrations);
    return good ? { remote: String(entry.remote), cliReview: entry.cli_review === true } : null;
  } catch {
    return null;
  }
}

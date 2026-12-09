/**
 * The standing yes for a draft open (Dave, 12-08, card decision-standing-open-pr): decision-gate allows one create with no tap when
 * a fresh pre-pr PASS stamp and a seat GO row are both on the exact pushed head, and the command and the body are the ones proven here.
 * Everything here answers "no" on any doubt: the caller then keeps its deny and Dave is asked. A land is never touched.
 *
 * The GO row reader mirrors the digest of scripts/coordination/seat-facts.mjs (verifyRow). That file is not imported: it runs main()
 * when it is bundled. The test writes its rows with the real writeRow, so a change of the row format fails there.
 * Limit, told to Dave: the stamp and the rows are plain files. The gate locks tool writes of the rows; a script that builds the path
 * in code can still write one.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface GoRowFile { name: string; text: string }
/** The row files of the GO store under a home folder. No folder: no rows. A read error throws: the caller keeps the tap. */
export function readGoRows(home: string): GoRowFile[] {
  const dir = join(home, '.claude', 'state', 'seat-facts', 'rows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.json')).map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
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
/**
 * The words after `gh api`, read whole: one endpoint (the pulls of `repo`), an optional POST, and the five fields, each at most once.
 * Null for any other word, a draft that is not the typed `true`, a body that is not a typed @file, or a head with an owner prefix.
 */
export function draftCreateOf(words: string[], repo: string): DraftCreate | null {
  const fields = new Map<string, { value: string; typed: boolean }>();
  let endpoint = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    // GitHub reads owner and repo names without case, and CCV3_REPO is lower case.
    if (w.toLowerCase() === `repos/${repo}/pulls`.toLowerCase() && !endpoint) { endpoint = true; continue; }
    if ((w === '-X' || w === '--method') && words[i + 1] === 'POST') { i++; continue; }
    if (!FIELD_FLAGS.has(w)) return null;
    const pair = words[++i] ?? '';
    const eq = pair.indexOf('=');
    const key = pair.slice(0, eq);
    if (eq <= 0 || !FIELD_KEYS.has(key) || fields.has(key)) return null;
    fields.set(key, { value: pair.slice(eq + 1), typed: TYPED_FLAGS.has(w) });
  }
  const draft = fields.get('draft');
  const body = fields.get('body');
  const head = fields.get('head')?.value ?? '';
  if (!endpoint || draft?.value !== 'true' || !draft.typed || head === '' || head.includes(':')) return null;
  if (!body || !body.typed || !body.value.startsWith('@') || body.value.length < 2 || body.value === '@-') return null;
  // A typed value that opens with @ reads a file: only the checked body file may be sent.
  if ([...fields].some(([key, f]) => key !== 'body' && f.typed && f.value.startsWith('@'))) return null;
  return { head, bodyPath: body.value.slice(1) };
}

const MAX_AGE_MS = 24 * 3_600_000;
const FUTURE_SLACK_MS = 5 * 60_000;
/**
 * A pre-pr stamp for this head and this body, under 24 hours old, whose code review ran (or a verified docs-only branch). Narrower than
 * pre-pr-gate on purpose: every other skip reason keeps the tap.
 */
export function stampProves(raw: string | null, head: string, body: string | null, now: number): boolean {
  if (raw === null || body === null) return false;
  try {
    const s = JSON.parse(raw) as Record<string, unknown>;
    const age = now - Date.parse(String(s.at));
    const docsOnly = s.cr_skipped === true && s.cr_skip_reason === 'docs-only' && s.cr_docs_only === true && s.docs_verified === true;
    return s.head === head && Number.isFinite(age) && age <= MAX_AGE_MS && age >= -FUTURE_SLACK_MS
      && (s.cr_skipped === false || docsOnly) && s.body_sha256 === sha256(body);
  } catch {
    return false;
  }
}

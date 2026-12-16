/**
 * Card tap-used-on-refused-create: shared reader (counsel 1851 T1 to T3, Dave 12-15).
 * The reader of a PR create (head and base of gh pr create and gh api .../pulls), moved as it was from decision-gate.
 * createReadsOfCommand reads a whole command text the way decision-gate does on its hand-reader path. No side effect on import.
 */
import { blankInertQuotes } from './inert-quotes.js';
import { isPrOpenCommand, isPrOpenText, joinContinuations, normalizeGh } from '../pr-opened-review-loop.js';
import { GH_PREFIX_OK, apiWord, clusterOf, cmdSegments, pairedWords, quoteOpenAt, rawTail, unmodelled } from './gh-words.js';

// ---------- round 3 C1: the head and base of a create, read from one known place, once ----------

/**
 * The reading of a create: `bad` is the reason the words gh gets cannot be read whole (head-unresolved). `heads` and `bases`: every
 * distinct value named (the callers deny two or more, each with its own text).
 */
export interface CreateRead { bad: string | null; heads: string[]; bases: string[] }
const CREATE_BOOL = new Set(['--draft', '-d', '--fill', '-f', '--fill-first', '--fill-verbose', '--web', '-w', '--no-maintainer-edit', '--dry-run', '--editor', '-e']);
const CREATE_VALUE = new Set(['--title', '-t', '--body', '-b', '--body-file', '-F', '--label', '-l', '--assignee', '-a', '--reviewer', '-r',
  '--milestone', '-m', '--project', '-p', '--head', '-H', '--base', '-B', '--repo', '-R', '--template', '-T', '--recover']);
const CREATE_SHORT_BOOL = 'dwef';
const CREATE_SHORT_VALUE = 'tbFlarmpHBRT';
const API_CREATE_KEYS = new Set(['head', 'base', 'title', 'body', 'draft', 'maintainer_can_modify', 'issue']);
const CLI_CREATE_RE = /\bgh\s+pr\s+(?:create|new)\b/i;
const API_CMD_RE = /\bgh\s+api\b/i;
/** A value that is not a literal: cmd.exe %VAR% (the shell forms are caught by unmodelled). */
const NOT_LITERAL_RE = /%[^%\s]+%/;
export const BAD = (why: string): CreateRead => ({ bad: why, heads: [], bases: [] });

/** `gh pr create|new <args>`: every word is a known flag or a value of one. -F is --body-file. */
function cliCreateRead(args: string, pwsh: boolean): CreateRead {
  const words = pairedWords(args, pwsh);
  if (words === null) return BAD('an unpaired quote');
  return cliCreateOfWords(words);
}
/** The head and base of `gh pr create|new` from its already-split words. */
export function cliCreateOfWords(words: string[]): CreateRead {
  const heads: string[] = [];
  const bases: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-') || w === '-') return BAD(`a word gh pr create does not take (${w})`);
    if (/^-[A-Za-z]{2,}/.test(w)) {
      const c = clusterOf(w, words[i + 1], CREATE_SHORT_BOOL, CREATE_SHORT_VALUE);
      if (c === null) return BAD(`a flag this gate does not know (${w})`);
      // -dH x and -dHx name a head (-B a base) as the long flag would.
      if (c.letter === 'H') heads.push(c.value!);
      if (c.letter === 'B') bases.push(c.value!);
      i += c.used;
      continue;
    }
    const eq = w.startsWith('--') ? w.indexOf('=') : -1;
    const name = eq > 0 ? w.slice(0, eq) : w;
    if (CREATE_BOOL.has(name) && eq < 0) continue;
    if (!CREATE_VALUE.has(name)) return BAD(`a flag this gate does not know (${name})`);
    const value = eq > 0 ? w.slice(eq + 1) : words[++i];
    if (value === undefined) return BAD(`${name} with no value`);
    if (name === '--head' || name === '-H') heads.push(value);
    if (name === '--base' || name === '-B') bases.push(value);
  }
  return headAndBase(heads, bases);
}

/** A head or base value that is empty or not literal is bad; else every distinct value. An empty base (--base "") counts as none, as before. */
function headAndBase(heads: string[], bases: string[]): CreateRead {
  if (heads.some((v) => v === '' || NOT_LITERAL_RE.test(v))) return BAD('a head value that is empty or not a literal');
  const named = bases.filter((b) => b !== '');
  if (named.some((v) => NOT_LITERAL_RE.test(v))) return BAD('a base value that is not a literal');
  return { bad: null, heads: [...new Set(heads)], bases: [...new Set(named)] };
}

/** `gh api .../pulls <args>`: fields only from the known keys; an unknown word, --input, a head or base from a file (=@) or head_repo is bad. */
function apiCreateRead(rest: string, pwsh: boolean): CreateRead {
  const words = pairedWords(rest, pwsh);
  if (words === null) return BAD('an unpaired quote');
  return apiCreateOfWords(words);
}
/** The head and base of `gh api .../pulls` from its already-split words after `api`. */
export function apiCreateOfWords(words: string[]): CreateRead {
  const heads: string[] = [];
  const bases: string[] = [];
  let endpoint = false;
  for (let i = 0; i < words.length; i++) {
    const r = apiWord(words[i], words[i + 1], endpoint);
    if ('bad' in r) return BAD(r.bad);
    if (r.used === -1) { endpoint = true; continue; }
    i += r.used;
    if (r.field === null) continue;
    const eq = r.field.indexOf('=');
    const key = eq > 0 ? r.field.slice(0, eq) : r.field;
    if (!API_CREATE_KEYS.has(key)) return BAD(`a field this gate does not know (${key})`);
    const value = eq > 0 ? r.field.slice(eq + 1) : '';
    if ((key === 'head' || key === 'base') && value.startsWith('@')) return BAD(`a ${key} read from a file (${key}=@...)`);
    if (key === 'head') heads.push(value);
    if (key === 'base') bases.push(value);
  }
  return headAndBase(heads, bases);
}

/**
 * The head and base a create names, from the raw tail of its command (rawTail: up to the next ; | newline or && outside quotes, so a
 * head after 2>&1 is in it). The reader is the one of the EARLIER gh call: a quoted title that names gh pr new does not make an api create
 * a CLI one. A create that only the quotes-deleted view shows, or a text the allowlist refuses (unmodelled), is bad. gh's
 * {owner}/{repo}/{branch} placeholders are allowed, as in the merge read.
 */
export function createRead(text: string, pwsh = false): CreateRead {
  const cli = CLI_CREATE_RE.exec(text);
  const api = API_CMD_RE.exec(text);
  const isCli = cli !== null && (api === null || cli.index < api.index);
  const m = isCli ? cli : api;
  if (m === null) return BAD('the create can only be read with its quotes deleted');
  if (!GH_PREFIX_OK.test(text.slice(0, m.index))) return BAD('the gh call is run by another program (a wrapper such as bash -c, pwsh -Command or cmd /c), which reads the words again');
  const rest = text.slice(m.index + m[0].length);
  if (unmodelled(rest.replace(/\{(?:owner|repo|branch)\}/g, 'x'), pwsh)) return BAD(CREATE_CHAR_WHY);
  return isCli ? cliCreateRead(rest, pwsh) : apiCreateRead(rest, pwsh);
}
const CREATE_CHAR_WHY = 'a character whose effect this gate cannot read the same way in bash and PowerShell (outside quotes only letters, digits, - _ . / = : and spaces; no $, backtick or backslash in double quotes; no redirect, &, non-ASCII or CR)';

/**
 * The creates of a whole command text, read as decision-gate shapesOf reads them on its hand-reader path: both shell views, one read per
 * segment that opens a PR (the raw tail of its own command), else one read of the whole first view when only the whole text shows a create.
 * `created` is true when a segment showed a create; the whole-text fallback read leaves it false.
 */
export function createReadsOfCommand(raw: string, tool?: string): { created: boolean; reads: CreateRead[] } {
  const text = normalizeGh(blankInertQuotes(raw, tool));
  const views = [...new Set([joinContinuations(text, 'bash'), joinContinuations(text, 'pwsh')])];
  const pwsh = tool === 'PowerShell';
  const reads: CreateRead[] = [];
  let created = false;
  for (const view of views) {
    for (const { seg, from } of cmdSegments(view)) {
      if (!isPrOpenText(seg)) continue;
      created = true;
      reads.push(createRead(quoteOpenAt(view, from, pwsh) ? '' : rawTail(view.slice(from)), pwsh));
    }
  }
  if (!created && isPrOpenCommand(text)) reads.push(createRead(views[0], pwsh));
  return { created, reads };
}

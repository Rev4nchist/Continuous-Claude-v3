/**
 * Card tap-used-on-refused-create: shared reader (counsel 1851 T1 to T3, Dave 12-15).
 * The gh word readers of decision-gate (quotes, tails, words, clusters, api words, segments), moved as they were.
 * Pure code. No side effect on import.
 */

export const SEGMENT_RE = /[;&|\r\n]+/;

/** The segments of a view, split on && ; | and line ends in the RAW text, each with its start offset. A quoted break splits too: detection reads more, never less. */
export function cmdSegments(view: string): { seg: string; from: number }[] {
  const out: { seg: string; from: number }[] = [];
  let from = 0;
  for (const m of view.matchAll(new RegExp(SEGMENT_RE.source, 'g'))) {
    out.push({ seg: view.slice(from, m.index!), from });
    from = m.index! + m[0].length;
  }
  out.push({ seg: view.slice(from), from });
  return out;
}

/** True when `pos` of `text` is inside a quote: single quotes are literal; the escape is \ in bash, a backtick in PowerShell. */
export function quoteOpenAt(text: string, pos: number, pwsh: boolean): boolean {
  const esc = pwsh ? '`' : '\\';
  let q = '';
  for (let i = 0; i < pos && i < text.length; i++) {
    const ch = text[i];
    if (q === "'") { if (ch === "'") q = ''; continue; }
    if (ch === esc) { i++; continue; }
    if (q === '"') { if (ch === '"') q = ''; continue; }
    if (ch === "'" || ch === '"') q = ch;
  }
  return q !== '';
}
/**
 * Seat delta q3: what may stand before the gh word of a merge or create in its own command: nothing, or literal NAME=value settings
 * (GH_REPO=..., GH_PROMPT_DISABLED=1). A wrapper (bash -c, pwsh -Command, cmd /c, a here-string, sudo, time) runs gh through another parser.
 */
export const GH_PREFIX_OK = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9_\-./:]*\s+)*$/;

/**
 * Seat ruling A: the raw text of the command that starts `text`, up to the first ; | newline or && OUTSIDE quotes (bash and PowerShell
 * both end a command there). A lone & and a CR are kept in the tail, so the allowlist (unmodelled) refuses them; an open quote runs to
 * the end, so the pairing refuses it.
 */
export function rawTail(text: string): string {
  let q = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === q) q = ''; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === ';' || ch === '|' || ch === '\n' || (ch === '&' && text[i + 1] === '&')) return text.slice(0, i);
  }
  return text;
}

/**
 * The words of a command text with their quotes paired (bash rules: '...' is literal, "..." takes \ escapes; a \ outside quotes escapes the
 * next character). Null when a quote is not closed: the reader cannot pair it, so the caller fails closed. A redirect word stays a word.
 */
export function pairedWords(text: string, pwsh = false): string[] | null {
  const words: string[] = [];
  let cur = '';
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) { if (open) { words.push(cur); cur = ''; open = false; } continue; }
    open = true;
    if (ch === "'") { const end = text.indexOf("'", i + 1); if (end < 0) return null; cur += text.slice(i + 1, end); i = end; continue; }
    if (ch === '"') {
      let j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) { if (!pwsh && text[j] === '\\' && j + 1 < text.length) j++; cur += text[j]; }
      if (j >= text.length) return null;
      i = j;
      continue;
    }
    if (!pwsh && ch === '\\' && i + 1 < text.length) { cur += text[++i]; continue; }
    cur += ch;
  }
  if (open) words.push(cur);
  return words;
}

/**
 * Round 3 C2 and C1, seat ruling A (an allowlist, not a list of bad characters): true unless every character of the text is one whose
 * effect the reader models the same way in bash and PowerShell. A character not on the list makes the head unread.
 *   - outside quotes: ASCII letters, digits, space, tab, - _ . / = : and the two quote characters. An @ inside a word (body=@file) is
 *     literal in both shells; an @ that opens a word is a PowerShell splat, so it is refused.
 *   - inside '...': printable ASCII and a newline (literal in both shells; '' splits the same in both).
 *   - inside "...": the same but $, a backtick and a backslash (bash expands $ and escapes with \, PowerShell with a backtick).
 *   - anywhere: a non-ASCII character (a curly quote is a quote for PowerShell, NBSP and the Unicode spaces are word characters for bash),
 *     a CR, \v and \f. An open quote at the end is refused by pairedWords, the next step of every reader.
 * So a redirect (< >), a lone &, # (a comment), $, a backtick, a backslash, a glob, a brace, a paren and a comma outside quotes are refused.
 */
export function unmodelled(text: string, pwsh = false): boolean {
  let q = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    // Seat item 3: a backslash next to a quote is refused in every tool (a native program can read \" as an escaped quote).
    if (ch === '\\' && (QUOTE_CH.has(text[i - 1] ?? '') || QUOTE_CH.has(text[i + 1] ?? ''))) return true;
    if (q === "'") { if (ch === "'") q = ''; else if (!QUOTED_OK.test(ch)) return true; continue; }
    if (q === '"') { if (ch === '"') q = ''; else if (!QUOTED_OK.test(ch) || '$`'.includes(ch) || (ch === '\\' && !pwsh)) return true; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === '@' && i > 0 && !/[ \t]/.test(text[i - 1])) continue;
    if (ch === '\\' && pwsh) continue; // seat item 3: literal in PowerShell; the Bash tool refuses it (an escape)
    if (!BARE_OK.test(ch)) return true;
  }
  return false;
}
const QUOTE_CH = new Set(["'", '"']);
const BARE_OK = /^[A-Za-z0-9 \t\-_./=:]$/;
const QUOTED_OK = /^[\x20-\x7E\n]$/;

/** The cluster read with the letter sets of one command: the value flag it ends in (letter, value), and how many next words it uses. */
export function clusterOf(w: string, next: string | undefined, bools: string, values: string): { used: number; letter: string | null; value: string | null } | null {
  const letters = w.slice(1);
  for (let k = 0; k < letters.length; k++) {
    const ch = letters[k];
    if (bools.includes(ch)) continue;
    if (!values.includes(ch)) return null;
    if (k < letters.length - 1) return { used: 0, letter: ch, value: letters.slice(k + 1) }; // the rest of the word is the value
    return next === undefined ? null : { used: 1, letter: ch, value: next };
  }
  return { used: 0, letter: null, value: null };
}

export const API_FIELD = /^(?:-f|-F|--raw-field|--field)$/;
const API_FIELD_EQ = /^(?:--raw-field|--field)=(.*)$/s;
export const API_VALUE = new Set(['-X', '--method', '-H', '--header', '--hostname', '-q', '--jq', '-t', '--template', '--cache', '-p', '--preview']);
const API_BOOL = new Set(['--paginate', '--slurp', '--silent', '--verbose', '-i', '--include']);

/**
 * The words of a gh api call after `api`, one by one: the endpoint (the first plain word), a known option with its value, or a field
 * (-f, -F, --raw-field, --field; space, = or attached -fkey=v). `null` field: an option, read and skipped. A word this reader does not
 * know (an unknown dash word, a second plain word, --input) gives `bad` (seat ruling B: the merge reader denies it, as the create reader does).
 */
export type ApiWord = { bad: string } | { field: string | null; used: number };
export function apiWord(w: string, next: string | undefined, endpointSeen: boolean): ApiWord {
  if (w === '--input' || w.startsWith('--input=')) return { bad: '--input (the body comes from a file)' };
  if (API_FIELD.test(w)) return next === undefined ? { bad: 'a field flag with no value' } : { field: next, used: 1 };
  if (API_FIELD_EQ.test(w)) return { field: API_FIELD_EQ.exec(w)![1], used: 0 };
  if (/^-[fF][^=]/.test(w)) return { field: w.slice(2), used: 0 };
  if (API_VALUE.has(w)) return next === undefined ? { bad: `${w} with no value` } : { field: null, used: 1 };
  if (/^--(?:method|hostname|header|jq|template|cache|preview)=/.test(w) || /^-X./.test(w) || API_BOOL.has(w)) return { field: null, used: 0 };
  if (!w.startsWith('-') && !endpointSeen) return { field: null, used: -1 };
  return { bad: `a word this gate does not know on the api call (${w})` };
}

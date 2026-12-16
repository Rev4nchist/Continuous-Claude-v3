/**
 * Card stamp-check-in-decision-gate: ONE strict reader of a PR create, imported by pre-pr-gate and decision-gate (design note v3,
 * .claudedocs/e2e-stamp-check-in-decision-gate/02-design-note-v3.md). Pure code, no file read, no side effect on import.
 *
 * readCreates(command, tool) gives one entry per `gh pr create`, `gh pr new` or `gh api repos/<o>/<r>/pulls` (a create) it finds, or [] when the text holds none.
 * A READ entry names the head, owner, repo, base, draft flag, body file and shell. An UNREAD entry names the first field the reader could not read
 * (command, shell, repo, head, body, in that order) and one plain sentence. Any doubt is unread: a hook refuses an unread entry and never guesses.
 *
 * The rules are an allowlist: a character, a flag or a construct the reader does not model makes the create unread.
 */

export type Field = 'command' | 'shell' | 'repo' | 'head' | 'body';
export type ShellName = 'bash' | 'powershell' | 'cmd';
export type CreateEntry =
  | { verdict: 'read'; head: string | null; owner: string; repo: string; base: string; draft: boolean; bodyPath: string; bodySource: string; shell: ShellName }
  | { verdict: 'unread'; field: Field; cause: string };

/** The owner the fork lives under: a head `Rev4nchist:branch` reads (GitHub logins ignore case), any other owner is unread (T4). */
export const FORK_OWNER = 'Rev4nchist';
export const PLAIN_FORM = 'gh pr create --draft --head <branch> --body-file <file>';
const FIELD_ORDER: Field[] = ['command', 'shell', 'repo', 'head', 'body'];
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The shell that runs the text of a tool call. Desktop Commander start_process and interact_with_process run it under cmd.exe. */
export function shellOf(tool: string): ShellName {
  if (tool === 'PowerShell') return 'powershell';
  if (/desktop-commander/i.test(tool)) return 'cmd';
  return 'bash';
}

/** The read entry of a create. */
export type ReadCreate = Extract<CreateEntry, { verdict: 'read' }>;

/**
 * The refusal text both hooks print for what readCreates gave on a command that opens a PR, or null when the command holds exactly one read create.
 * An empty list on such a command is a create the reader could not find, which is unread too.
 */
export function createRefusal(reads: CreateEntry[]): string | null {
  const use = `Run it as one plain command: ${PLAIN_FORM}`;
  const bad = reads.find((r) => r.verdict === 'unread');
  if (bad !== undefined && bad.verdict === 'unread') return `could not read the create's ${bad.field}: ${bad.cause}. ${use}`;
  if (reads.length > 1) return `this is more than one create in one command, so one tap and one stamp cannot be tied to it. ${use}`;
  if (reads.length === 0) return `could not read the create's command: the reader found no plain gh create in this text. ${use}`;
  return null;
}

class Unread { constructor(public field: Field, public cause: string) {} }
const unread = (field: Field, cause: string): CreateEntry => ({ verdict: 'unread', field, cause });

interface Piece { kind: 'bare' | 'single' | 'double'; text: string }
interface Word { text: string; pieces: Piece[]; glued: boolean; subst: boolean }
interface Segment { text: string; before: string; after: string; sub: boolean; lone: boolean }

const BARE_OK = /^[A-Za-z0-9 \t\-_./=:@{},+]$/;
const QUOTED_OK = /^[\x20-\x7E\n]$/;
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'iex', 'invoke-expression', 'eval', 'source', '.', 'xargs', 'env', 'command', 'sudo', 'time', 'nohup', 'exec', 'start', 'call', 'node', 'python', 'python3']);
const ECHO_WORDS = /^(?:echo|printf|write-output|write-host|write-error|write-verbose|print)$/i;

/** The text without its quote characters: `gh pr cre''ate` becomes `gh pr create`. Used only to COUNT create words, never to read a value. */
const squash = (s: string): string => s.replace(/["'`]/g, '');

const CREATE_WORDS = /\bgh(?:\.exe)?\s+(?:pr\s+(?:create|new)\b|api\b[^|;&\n]*?\s\/?repos\/[^\s]+\/pulls(?=\s|$))/g;
const countCreateWords = (s: string): number => (squash(s).match(CREATE_WORDS) ?? []).length;

/** Split the text at ; && || | & and line ends outside quotes. Marks ( ) $( ) and a backtick outside quotes (a subshell or a command substitution). */
function splitSegments(text: string, shell: ShellName): Segment[] {
  const out: Segment[] = [];
  let q = '';
  let cur = '';
  let sub = false;
  let lone = false;
  let before = '';
  const push = (after: string): void => { out.push({ text: cur, before, after, sub, lone }); cur = ''; sub = false; lone = false; before = after; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { cur += ch; if (ch === q) q = ''; continue; }
    if (ch === "'" && shell !== 'cmd') { q = ch; cur += ch; continue; }
    if (ch === '"') { q = ch; cur += ch; continue; }
    // cmd.exe does not separate commands at ; (the oracle found that `export X=1; gh pr create` runs nothing there).
    if (ch === ';' && shell !== 'cmd' || ch === '\n') { push(ch === ';' ? ';' : '\n'); continue; }
    if (ch === '&' && text[i + 1] === '&') { push('&&'); i++; continue; }
    if (ch === '|' && text[i + 1] === '|') { push('||'); i++; continue; }
    if (ch === '|') { push('|'); continue; }
    if (ch === '&') {
      // 2>&1 is a plain redirect; a lone & elsewhere is a background job (bash, PowerShell) or a separator (cmd).
      if (text[i - 1] === '>' && /\d/.test(text[i + 1] ?? '')) { cur += ch; continue; }
      if (shell === 'cmd') { push('&'); continue; }
      lone = true; cur += ch; continue;
    }
    if (ch === '(' || ch === ')' || ch === '`' || ch === '{' && text[i - 1] === '$') sub = true;
    cur += ch;
  }
  push('');
  return out.filter((s) => s.text.trim() !== '' || s.before !== '');
}

/** Words of one segment with their quote pieces. A character the reader does not model gives Unread(command). */
function tokenize(seg: string, shell: ShellName): Word[] {
  // A trailing or inner `2>&1` (a redirect of stderr) is not a word of the create.
  const text = seg.replace(/(^|\s)2>&1(?=\s|$)/g, '$1').replace(/\s\d?>>?\s*[^\s"'<>|&;]+\s*$/, '');
  const words: Word[] = [];
  let pieces: Piece[] = [];
  let bare = '';
  const flushBare = (): void => { if (bare !== '') { pieces.push({ kind: 'bare', text: bare }); bare = ''; } };
  const endWord = (): void => {
    flushBare();
    const open = pieces.filter((p) => p.kind === 'bare').map((p) => p.text).join('');
    if (shell !== 'powershell' && open.includes('{') && /,|\.\./.test(open)) throw new Unread('command', 'bash expands a brace list into more words');
    if (pieces.length === 0) return;
    const quoted = pieces.filter((p) => p.kind !== 'bare').length;
    // A value in quotes after = is one value (title="fix -f head=x"); any other mixing of bare and quoted text, or a second quote run, is glue.
    const valueQuote = pieces.length === 2 && pieces[0].kind === 'bare' && pieces[0].text.endsWith('=') && pieces[1].kind !== 'bare';
    words.push({ text: pieces.map((p) => p.text).join(''), pieces, glued: pieces.length > 1 && !valueQuote && quoted > 0, subst: pieces.some((p) => p.kind === 'double' && /\$(?!\d)/.test(p.text)) });
    pieces = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') { endWord(); continue; }
    if (ch === "'" || ch === '"') {
      flushBare();
      const end = text.indexOf(ch, i + 1);
      if (end < 0) throw new Unread('command', 'a quote in the command is not closed');
      const inner = text.slice(i + 1, end);
      for (const c of inner) {
        if (!QUOTED_OK.test(c)) throw new Unread('command', 'the command holds a character the reader does not model inside quotes');
        if (ch === '"' && (c === '`' || (c === '\\' && shell === 'bash'))) throw new Unread('command', 'the command holds a backtick or an escape inside double quotes');
      }
      pieces.push({ kind: ch === "'" ? 'single' : 'double', text: inner });
      i = end;
      continue;
    }
    if (ch === '\\' && shell === 'powershell') { bare += ch; continue; }
    if (!BARE_OK.test(ch)) throw new Unread('command', `the command holds a character the reader does not model (${JSON.stringify(ch)})`);
    if (shell !== 'bash' && (ch === ',' || (ch === '@' && bare === '' && pieces.length === 0))) throw new Unread('command', 'PowerShell splits a bare comma and splats a word that starts with an at sign');
    bare += ch;
  }
  endWord();
  return words;
}

/** The letters of a cluster of short flags: -dH feat/x, -Hfeat/x. Returns the value flag it ends in and how many following words it takes, or null for a letter it does not know. */
function cluster(w: string, next: string | undefined, bools: string, values: string): { used: number; letter: string | null; value: string | null } | null {
  const letters = w.slice(1);
  for (let k = 0; k < letters.length; k++) {
    const ch = letters[k];
    if (bools.includes(ch)) continue;
    if (!values.includes(ch)) return null;
    if (k < letters.length - 1) return { used: 0, letter: ch, value: letters.slice(k + 1) };
    return next === undefined ? null : { used: 1, letter: ch, value: next };
  }
  return { used: 0, letter: null, value: null };
}

interface Draft { heads: string[]; headBad: string | null; bodyFiles: string[]; bodyOther: string | null; base: string; draft: boolean; repo: string; problems: Unread[] }
const newDraft = (): Draft => ({ heads: [], headBad: null, bodyFiles: [], bodyOther: null, base: '', draft: false, repo: '', problems: [] });

const PR_BOOLS = 'dfwe';
const PR_VALUES = 'HtbFBlamrpRT';
const PR_LONG_BOOL = new Set(['--draft', '--fill', '--fill-first', '--fill-verbose', '--dry-run', '--web', '--no-maintainer-edit', '--editor']);
const PR_LONG_VALUE = new Set(['--head', '--title', '--body', '--body-file', '--base', '--label', '--assignee', '--milestone', '--reviewer', '--project', '--repo', '--template', '--recover']);

function takeHead(d: Draft, value: string, word: Word | null): void {
  // A variable or a substitution in the head value is unread; in a title or a body text it is one word of text (a nested create is counted apart).
  if (word !== null && word.subst) { d.headBad = d.headBad ?? 'the head holds a variable the hook cannot expand'; return; }
  if (/\{branch\}|\{[a-z]+\}/i.test(value)) { d.headBad = d.headBad ?? 'the head is a {placeholder} that gh fills in'; return; }
  if (value === '' || value.startsWith('@')) { d.headBad = d.headBad ?? 'the head is empty or comes from a file'; return; }
  d.heads.push(value);
}

/** Parse the words of `gh pr create|new ...` (after the two command words). */
function parsePr(words: Word[], shell: ShellName, d: Draft): void {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const t = w.text;
    const next = words[i + 1];
    if (shell === 'powershell' && /^-[A-Za-z][^=\s]*\./.test(t) && !t.startsWith('--')) { d.headBad = d.headBad ?? 'PowerShell splits a short flag value at a dot'; continue; }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = eq < 0 ? t : t.slice(0, eq);
      const inline = eq < 0 ? null : t.slice(eq + 1);
      if (PR_LONG_BOOL.has(name)) { if (name === '--draft') d.draft = inline === null || inline === 'true'; continue; }
      if (!PR_LONG_VALUE.has(name)) { d.problems.push(new Unread('command', `an option the reader does not know (${name})`)); continue; }
      let value: string;
      let word: Word | null = w;
      if (inline !== null) value = inline;
      else { if (next === undefined) { d.problems.push(new Unread('command', `${name} has no value`)); continue; } value = next.text; word = next; i++; }
      applyPrValue(d, name, value, word);
      continue;
    }
    if (t.startsWith('-') && t.length > 1) {
      const c = cluster(t, next?.text, PR_BOOLS, PR_VALUES);
      if (c === null) { d.problems.push(new Unread('command', `a short option the reader does not know (${t})`)); continue; }
      if (/^-[fwe]*d/.test(t)) d.draft = true;
      if (c.letter !== null) {
        const valueWord = c.used === 1 ? next ?? null : w;
        applyPrValue(d, shortToLong(c.letter), c.value ?? '', valueWord);
        i += c.used;
      }
      continue;
    }
    d.problems.push(new Unread('command', 'gh pr create takes no plain word, so the reader cannot place it'));
  }
}

function shortToLong(letter: string): string {
  return ({ H: '--head', t: '--title', b: '--body', F: '--body-file', B: '--base', l: '--label', a: '--assignee', m: '--milestone', r: '--reviewer', p: '--project', R: '--repo', T: '--template' } as Record<string, string>)[letter] ?? `-${letter}`;
}

function applyPrValue(d: Draft, name: string, value: string, word: Word | null): void {
  if (name === '--head') takeHead(d, value, word);
  else if (name === '--body-file') { if (value === '-') d.bodyOther = d.bodyOther ?? 'the body comes from stdin'; else if (word !== null && word.subst) d.bodyOther = d.bodyOther ?? 'the body path holds a variable the hook cannot expand'; else d.bodyFiles.push(value); }
  else if (name === '--body') d.bodyOther = d.bodyOther ?? 'the body is inline text, not a file the stamp checked';
  else if (name === '--base') d.base = value;
  else if (name === '--repo') { if (word !== null && word.subst) { d.problems.push(new Unread('repo', 'the repo holds a variable the hook cannot expand')); return; } const repo = value.replace(/^(?:https:\/\/)?github\.com\//i, ''); if (REPO_RE.test(repo)) d.repo = repo; else d.problems.push(new Unread('repo', 'the repo of the create is not a literal owner/name')); }
}

/** Parse the words of `gh api ...` (after `api`). Returns null when the call is not a create of a pull request. */
function parseApi(words: Word[], shell: ShellName, d: Draft): { isCreate: boolean; repoFromUrl: string } {
  let endpoint = '';
  let method = '';
  let hasField = false;
  let sawInput = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const t = w.text;
    const next = words[i + 1];
    const field = (kv: string, word: Word | null): void => {
      hasField = true;
      const eq = kv.indexOf('=');
      if (eq < 0) { d.problems.push(new Unread('command', 'an api field with no key=value')); return; }
      const k = kv.slice(0, eq);
      const v = kv.slice(eq + 1);
      if (k.includes('$')) { d.headBad = d.headBad ?? 'an api field name holds a variable'; return; }
      if (k === 'head') takeHead(d, v, word);
      else if (k === 'body') { if (v.startsWith('@') && v.length > 1 && word?.subst !== true) d.bodyFiles.push(v.slice(1)); else d.bodyOther = d.bodyOther ?? 'the body is inline text, not a file the stamp checked'; }
      else if (k === 'base') d.base = v;
      else if (k === 'draft') d.draft = v === 'true';
    };
    if (t === '--input' || t.startsWith('--input=')) {
      sawInput = true;
      d.headBad = d.headBad ?? 'the head and body come from an --input file the reader cannot see';
      if (t === '--input') i++;
      continue;
    }
    if (t === '-f' || t === '-F' || t === '--field' || t === '--raw-field') { if (next === undefined) { d.problems.push(new Unread('command', `${t} has no value`)); continue; } field(next.text, next); i++; continue; }
    if (/^--(?:field|raw-field)=/.test(t)) { field(t.slice(t.indexOf('=') + 1), w); continue; }
    if (/^-[fF][^=\s-]/.test(t)) { if (shell === 'powershell' && t.includes('.')) { d.headBad = d.headBad ?? 'PowerShell splits a short flag value at a dot'; continue; } field(t.slice(2), w); continue; }
    if (t === '-X' || t === '--method') { if (next === undefined) { d.problems.push(new Unread('command', `${t} has no value`)); continue; } method = next.text.toUpperCase(); i++; continue; }
    if (/^--method=/.test(t)) { method = t.slice(9).toUpperCase(); continue; }
    if (/^-X./.test(t)) { method = t.slice(2).toUpperCase(); continue; }
    if (t === '-H' || t === '--header' || t === '--hostname' || t === '-q' || t === '--jq' || t === '-t' || t === '--template' || t === '--cache' || t === '-p' || t === '--preview') { if (next === undefined) { d.problems.push(new Unread('command', `${t} has no value`)); continue; } i++; continue; }
    if (/^--(?:header|hostname|jq|template|cache|preview)=/.test(t) || ['--paginate', '--slurp', '--silent', '--verbose', '-i', '--include'].includes(t)) continue;
    if (!t.startsWith('-') && endpoint === '') { endpoint = t; continue; }
    d.problems.push(new Unread('command', `a word the reader does not know on the api call (${t})`));
  }
  const m = /^\/?repos\/([^/]+)\/([^/]+)\/pulls$/.exec(endpoint);
  const placeholder = /\{owner\}|\{repo\}/.test(endpoint);
  const isPulls = m !== null || (placeholder && /\/pulls$/.test(endpoint));
  const post = method === 'POST' || (method === '' && (hasField || sawInput));
  if (placeholder && post) d.problems.push(new Unread('repo', 'the repo in the api path is a {placeholder} that gh fills from its default repo'));
  return { isCreate: isPulls && post, repoFromUrl: m !== null ? `${m[1]}/${m[2]}` : '' };
}

/** Everything the text states about a body path that the shell may change before gh sees it (aegis 6, critic). */
function bodyProblem(path: string, shell: ShellName): string | null {
  if (/:/.test(path.replace(/^[A-Za-z]:(?=[\\/])/, ''))) return 'the body path holds a colon that is not a drive letter';
  if (shell === 'bash' && /^[\\/]/.test(path) && !/^\/[A-Za-z]\//.test(path)) return 'Git Bash rewrites a body path that starts with a slash before gh sees it';
  return null;
}

function firstProblem(list: Unread[]): Unread | null {
  for (const f of FIELD_ORDER) { const hit = list.find((p) => p.field === f); if (hit) return hit; }
  return null;
}

/** The literal GH_REPO the text sets (bash prefix or export, PowerShell $env), or ''. A GH_ variable other than a literal GH_REPO, and PATH, are command problems. */
function envFacts(text: string, shell: ShellName): { repo: string; problem: Unread | null } {
  let repo = '';
  const seen: Array<[string, string]> = [];
  for (const m of text.matchAll(/(?:^|[\s;&|])(?:export\s+)?(GH_[A-Z0-9_]+|PATH)=('[^']*'|"[^"]*"|[^\s;&|]*)/g)) seen.push([m[1], m[2].replace(/^['"]|['"]$/g, '')]);
  for (const m of text.matchAll(/\$env:(GH_[A-Za-z0-9_]+|PATH)\s*=\s*('[^']*'|"[^"]*"|[^\s;&|]*)/gi)) seen.push([m[1].toUpperCase(), m[2].replace(/^['"]|['"]$/g, '')]);
  for (const [name, value] of seen) {
    if (name === 'GH_REPO' && REPO_RE.test(value)) { repo = value; continue; }
    return { repo, problem: new Unread('command', `the command sets ${name}, which can change which gh or which repo runs`) };
  }
  const rest = text.replace(/(?:^|(?<=[\s;&|]))(?:export\s+)?GH_REPO=(?:'[^']*'|"[^"]*"|[^\s;&|]*)|\$env:GH_REPO\s*=\s*(?:'[^']*'|"[^"]*"|[^\s;&|]*)/gi, '');
  if (ENV_WRITE.test(rest)) return { repo, problem: new Unread('command', 'the command writes an environment variable in a form the reader does not follow') };
  void shell;
  return { repo, problem: null };
}

const SHADOWS = /(?:^|[\s;&|({])(?:(?:function|filter)\s+(?:(?:global|script|local):)?gh\b|gh\s*\(\s*\)|alias\s+(?:-\S+\s+)*['"]?gh=|(?:Set-Alias|New-Alias|sal|nal)(?:\s+-\w+)*\s+gh\b|(?:Set-Item|New-Item|si|ni)(?:\s+-\w+)*\s+(?:alias|function):|\$\{?function:gh\b|hash\s+-p\s)/i;
const ENV_WRITE = /\bGH_[A-Z0-9_]+\s*\+?=|\bPATH\s*\+?=|env:(?:GH_[A-Za-z0-9_]+|PATH)\b|SetEnvironmentVariable|(?:Set-Item|New-Item|si|ni)(?:\s+-\w+)*\s+env:|env:\\(?:GH_|PATH)|\b(?:printf\s+-v|read(?:\s+-\w+)*|export)\s+GH_\w+/i;
const NEVER = /createPullRequest|\bgh\s+alias\s+(?:set|import)\b|\bgh\s+repo\s+set-default\b(?!\s+(?:--view|-v)\b)/i;
const MSYS = /MSYS_NO_PATHCONV|MSYS2_ARG_CONV_EXCL|MSYS2_ENV_CONV_EXCL/;

/** A line continuation joins two lines: a backslash in bash, a backtick in PowerShell. Only outside quotes; a quoted one is text. */
function joinLines(text: string, shell: ShellName): string {
  if (shell === 'cmd') return text;
  // A backtick before a line end also joins in the Bash tool (a command written for PowerShell) when the text holds no other backtick: an unmatched one runs nothing.
  const ticks = (text.match(/`/g) ?? []).length;
  const tickJoins = ticks > 0 && ticks === (text.match(/`\r?\n/g) ?? []).length;
  const escapes = shell === 'powershell' ? ['`'] : tickJoins ? ['\\', '`'] : ['\\'];
  let q = '';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { out += ch; if (ch === q) q = ''; continue; }
    if (ch === "'" || ch === '"') { q = ch; out += ch; continue; }
    if (escapes.includes(ch)) {
      const eol = /^\r?\n/.exec(text.slice(i + 1, i + 3));
      // Bash deletes a backslash-newline outright (a word split across lines runs as one word); a PowerShell backtick-newline is a space.
      if (eol) { out += ch === '\\' ? '' : ' '; i += eol[0].length; continue; }
    }
    out += ch;
  }
  return out;
}

/**
 * The two plain wrappers after a cd (seat ruling A1): `(cd <dir> && <create>)` and `if cd <dir>; then <create>; fi`. They are read as `cd <dir> && <create>`,
 * which the strict parse then judges. A command substitution ($( ) or backticks) is not a wrapper here and stays unread.
 */
function unwrapCd(text: string, shell: ShellName): string {
  if (shell !== 'bash' || text.length > 500 || countCreateWords(text) === 0) return text;
  const group = /^\s*\(\s*(cd\s+[^;&|()`$]+?)\s*(?:&&|;)\s*([^`]*?)\s*;?\s*\)\s*$/.exec(text);
  if (group) return `${group[1]} && ${group[2]}`;
  const branch = /^\s*if\s+(cd\s+[^;&|()`$]+?)\s*;\s*then\s+([^`]*?)\s*;\s*fi\s*$/.exec(text);
  if (branch) return `${branch[1]} && ${branch[2]}`;
  return text;
}

/** What bash may run between two backticks without printing a word for gh: a blank, or one line that starts with a flag or the api path. */
const HIDDEN_OK = /^(?:\s*|\r?\n[ \t]*(?:-|\/?repos\/)[A-Za-z0-9 \t\-_./=:@{},+]*)$/;

/**
 * The strict reader. See the file header. In the Bash tool two or more backticks before line ends also read as continuations (seat ruling A1), but
 * bash runs the text between each pair as a substitution. So the text bash leaves for gh is read too: a create in it must read the same.
 */
export function readCreates(command: string, tool: string): CreateEntry[] {
  const text = String(command ?? '');
  const joined = readJoined(text, tool);
  const parts = text.split('`');
  if (shellOf(tool) !== 'bash' || joined.length === 0 || parts.length < 3 || parts.length - 1 !== (text.match(/`\r?\n/g) ?? []).length) return joined;
  if (joined.some((e) => e.verdict === 'unread')) return joined;
  const cause = 'the Bash tool runs the text between two backticks as a substitution, so gh may not get every flag';
  // A hidden part is run by bash and its output goes to gh. It may hold one line of plain flag text or the api path, nothing that can print or chain.
  if (parts.some((p, i) => i % 2 === 1 && !HIDDEN_OK.test(p))) return [unread('command', cause)];
  const ran = readJoined(parts.filter((_, i) => i % 2 === 0).join(''), tool);
  if (ran.length === 0 || JSON.stringify(ran) === JSON.stringify(joined)) return joined;
  const headOf = (list: CreateEntry[]): string => list.map((e) => (e.verdict === 'read' ? String(e.head) : '')).join();
  return [unread(ran.every((e) => e.verdict === 'read') && headOf(ran) !== headOf(joined) ? 'head' : 'command', cause)];
}

function readJoined(command: string, tool: string): CreateEntry[] {
  const shell = shellOf(tool);
  // The leading override of pre-pr-gate is the gate's own word, not part of the command it reads; it never lifts an unread create.
  const text = unwrapCd(joinLines(String(command ?? ''), shell), shell).replace(/^\s*(?:SKIP_PRE_PR_GATE=1\s+|\$env:SKIP_PRE_PR_GATE\s*=\s*(['"])1\1\s*;\s*)/, '');
  const sq = squash(text);
  const words0 = countCreateWords(text);
  if (words0 === 0 && !(NEVER.test(sq) && /\bgh(?:\.exe)?\s/.test(sq))) return [];

  const problems: Unread[] = [];
  if (NEVER.test(sq)) return [unread('command', 'the command uses a GraphQL create, a gh alias or a default repo, which the reader cannot follow')];
  if (SHADOWS.test(text)) return [unread('command', 'the command defines a function or an alias that can change what gh does')];
  const env = envFacts(text, shell);
  if (env.problem) return [unread(env.problem.field, env.problem.cause)];
  if (shell === 'bash' && MSYS.test(text)) problems.push(new Unread('shell', 'the command turns off the Git Bash path rewrite, which the reader cannot follow'));
  if (shell === 'cmd') {
    if (/['^%\r\n]/.test(text)) problems.push(new Unread('shell', "cmd.exe reads a single quote, ^, %, or a line end differently from bash, so the reader cannot place the words"));
    if (/\\"/.test(text)) problems.push(new Unread('shell', 'a backslash before a quote is read differently by cmd.exe and gh'));
    if (/""/.test(text)) problems.push(new Unread('shell', 'cmd.exe reads a doubled quote differently from bash'));
  }
  // cmd.exe: a shell-level problem is final, the words cannot be placed at all.
  if (shell === 'cmd' && problems.length > 0) return [unread(problems[0].field, problems[0].cause)];
  const segments = splitSegments(text, shell);
  let createWords = 0;
  const entries: CreateEntry[] = [];
  let unparsed = 0;
  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si];
    const segText = seg.text.trim();
    if (segText === '') continue;
    const first = (/^\s*(\S+)/.exec(segText)?.[1] ?? '').replace(/^['"]|['"]$/g, '');
    const nextFirst = (/^\s*(\S+)/.exec(segments[si + 1]?.text ?? '')?.[1] ?? '').toLowerCase();
    const cw = countCreateWords(segText);
    // An echo of the create words is inert, unless it is piped into an interpreter or runs a substitution.
    const piped = seg.after === '|' && INTERPRETERS.has(nextFirst);
    if (cw > 0 && ECHO_WORDS.test(first) && !seg.sub && !piped) continue;
    if (cw === 0) continue;
    createWords += cw;
    // The create must be one plain command: no subshell, no substitution, no background job, no pipe on either side.
    if (seg.sub || seg.lone) { unparsed += cw; continue; }
    const inPipe = seg.after === '|' || seg.before === '|';
    let words: Word[];
    try { words = tokenize(segText, shell); } catch (e) {
      if (!(e instanceof Unread)) throw e;
      // A gh command whose words the reader cannot model is an unread ENTRY of its own (the other creates of the command are still read). Anything else is a create it cannot place.
      if (shell !== 'powershell' && /^\s*(?:[A-Za-z_]\w*=\S*\s+)*gh(?:\.exe)?\s/.test(segText) || shell === 'powershell' && /^\s*gh(?:\.exe)?\s/.test(segText)) entries.push(unread(e.field, e.cause));
      else unparsed += cw;
      continue;
    }
    let i = 0;
    // A prefix NAME=value is bash syntax; PowerShell and cmd.exe would run it as a command name, so there it is not a gh command.
    while (shell === 'bash' && i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i].text) && !words[i].glued) i++;
    if (!/^gh(?:\.exe)?$/.test(words[i]?.text ?? '') || words[i].glued) { unparsed += cw; continue; }
    const head = words.slice(i + 1);
    const d = newDraft();
    let isCreate = false;
    let urlRepo = '';
    if (head[0]?.text === 'pr' && (head[1]?.text === 'create' || head[1]?.text === 'new') && !head[0].glued && !head[1].glued) {
      isCreate = true;
      parsePr(head.slice(2), shell, d);
    } else if (head[0]?.text === 'api' && !head[0].glued) {
      const r = parseApi(head.slice(1), shell, d);
      isCreate = r.isCreate;
      urlRepo = r.repoFromUrl;
    }
    if (!isCreate) { if (head[0]?.text === 'api' && d.problems.length === 0) { createWords -= cw; continue; } unparsed += cw; continue; }
    if (inPipe) { unparsed += cw; continue; }
    // PowerShell splits a word where a quote is glued to a flag: any glued word is a head the reader cannot place.
    if (shell === 'powershell' && head.some((w) => w.glued)) d.headBad = d.headBad ?? 'PowerShell splits a word where a quote is glued to it';
    const bodyPath = d.bodyFiles.length === 1 ? d.bodyFiles[0] : '';
    const list: Unread[] = [...d.problems];
    const redirect = /(?:^|\s)\d?>>?\s*([^\s"'<>|&;]+)\s*$/.exec(segText)?.[1];
    if (redirect !== undefined && d.bodyFiles.includes(redirect)) list.push(new Unread('body', 'a redirect writes the body file before gh reads it'));
    if (d.heads.length === 0 && head.some((w) => w.subst)) list.push(new Unread('head', 'a substitution in the command can switch the branch and no head is named'));
    if (d.headBad !== null) list.push(new Unread('head', d.headBad));
    if (new Set(d.heads).size > 1) list.push(new Unread('head', 'the command names more than one head'));
    let owner = '';
    let headName: string | null = d.heads[0] ?? null;
    if (headName !== null && headName.includes(':')) {
      owner = headName.slice(0, headName.indexOf(':'));
      headName = headName.slice(headName.indexOf(':') + 1);
      if (owner.toLowerCase() !== FORK_OWNER.toLowerCase()) list.push(new Unread('head', `the head names the owner ${owner}, and only ${FORK_OWNER} is read`));
      if (headName.includes(':') || headName === '') list.push(new Unread('head', 'the head is not one owner:branch'));
    }
    if (d.bodyOther !== null && d.bodyFiles.length > 0) list.push(new Unread('body', 'the command names two body flags (an inline body and a body file)'));
    else if (d.bodyOther !== null) list.push(new Unread('body', d.bodyOther));
    else if (d.bodyFiles.length > 1) list.push(new Unread('body', 'the command names two body flags'));
    else if (d.bodyFiles.length === 0) list.push(new Unread('body', 'the command names no body file'));
    else { const bp = bodyProblem(bodyPath, shell); if (bp !== null) list.push(new Unread('body', bp)); }
    list.push(...problems);
    const hit = firstProblem(list);
    if (hit !== null) { entries.push(unread(hit.field, hit.cause)); continue; }
    entries.push({ verdict: 'read', head: headName, owner, repo: d.repo || urlRepo || env.repo, base: d.base, draft: d.draft, bodyPath, bodySource: 'file', shell });
  }
  // The text holds a create the reader could not place (a wrapper, a pipe, a subshell, a quote-split word): refuse the whole command.
  if (unparsed > 0 || createWords > entries.length) {
    const hit = firstProblem(problems);
    if (hit !== null && hit.field === 'command') return [unread('command', hit.cause)];
    return [unread('command', 'the text holds a create that the reader could not place as one plain gh command')];
  }
  // A shell-level problem (MSYS, cmd.exe) makes every read entry unread.
  const shellHit = firstProblem(problems);
  if (shellHit !== null) return entries.length > 0 ? entries.map((e) => (e.verdict === 'read' ? unread(shellHit.field, shellHit.cause) : e)) : createWords > 0 ? [unread(shellHit.field, shellHit.cause)] : [];
  return entries;
}

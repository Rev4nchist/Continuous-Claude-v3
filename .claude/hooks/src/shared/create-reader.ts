/**
 * Card stamp-check-in-decision-gate, narrow design (counsel E6, Dave's tap 12-16): ONE reader of a PR create, imported by pre-pr-gate and decision-gate.
 * Pure code, no file read, no side effect on import. It does not try to read every spelling. It does two things:
 *   1. TRIGGER (broad): may this text open a PR? Any doubt says yes.
 *   2. ACCEPT (narrow): the WHOLE command is one \`gh api\` POST of a pull request with an explicit head and base main, after at most one `cd <dir> &&`. All else is unread and refused.
 * readCreates gives [] when the trigger does not fire, else exactly one entry.
 */

export type Field = 'command' | 'shell' | 'repo' | 'head' | 'body';
export type ShellName = 'bash' | 'powershell' | 'cmd';
export type CreateEntry =
  | { verdict: 'read'; head: string | null; owner: string; repo: string; base: string; draft: boolean; bodyPath: string; bodySource: string; shell: ShellName }
  | { verdict: 'unread'; field: Field; cause: string };

/** The owner the fork lives under: a head `Rev4nchist:branch` reads (GitHub logins ignore case), any other owner is unread (T4). */
export const FORK_OWNER = 'Rev4nchist';
export const PLAIN_FORM = 'gh api repos/<owner>/<repo>/pulls -X POST -f head=<branch> -f base=main -f title=<title> -F draft=true -F body=@<file>';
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
  const use = `Run it alone, as one plain command (only \`cd <dir> &&\` may come first): ${PLAIN_FORM}`;
  const bad = reads.find((r) => r.verdict === 'unread');
  if (bad !== undefined && bad.verdict === 'unread') return `could not read the create's ${bad.field}: ${bad.cause}. ${use}`;
  if (reads.length > 1) return `this is more than one create in one command, so one tap and one stamp cannot be tied to it. ${use}`;
  if (reads.length === 0) return `could not read the create's command: the reader found no plain gh create in this text. ${use}`;
  return null;
}

class Unread { constructor(public field: Field, public cause: string) {} }
const unread = (field: Field, cause: string): CreateEntry => ({ verdict: 'unread', field, cause });

interface Piece { kind: 'bare' | 'single' | 'double'; text: string }
/** `subst`: a variable or substitution in double quotes (the whole command is then unread). `pos`: a positional parameter ($1) in double quotes: text in a title, but a head or body value it could change. */
interface Word { text: string; pieces: Piece[]; glued: boolean; subst: boolean; pos: boolean }
interface Segment { text: string; before: string; after: string; sub: boolean; lone: boolean }

const BARE_OK = /^[A-Za-z0-9 \t\-_./=:@{},+]$/;
const QUOTED_OK = /^[\x20-\x7E\n]$/;

/** The text without its quote characters: `gh pr cre''ate` becomes `gh pr create`. Used only to COUNT create words, never to read a value. */
const squash = (s: string): string => s.replace(/["'`]/g, '');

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
    words.push({ text: pieces.map((p) => p.text).join(''), pieces, glued: pieces.length > 1 && !valueQuote && quoted > 0, subst: pieces.some((p) => p.kind === 'double' && /\$(?!\d)/.test(p.text)), pos: pieces.some((p) => p.kind === 'double' && /\$\d/.test(p.text)) });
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

interface Draft { heads: string[]; headBad: string | null; bodyFiles: string[]; bodyOther: string | null; base: string; draft: boolean; repo: string; problems: Unread[] }
const newDraft = (): Draft => ({ heads: [], headBad: null, bodyFiles: [], bodyOther: null, base: '', draft: false, repo: '', problems: [] });

function takeHead(d: Draft, value: string, word: Word | null): void {
  // A variable or a substitution in the head value is unread; in a title or a body text it is one word of text (a nested create is counted apart).
  if (word !== null && (word.subst || word.pos)) { d.headBad = d.headBad ?? 'the head holds a variable the hook cannot expand'; return; }
  if (/\{branch\}|\{[a-z]+\}/i.test(value)) { d.headBad = d.headBad ?? 'the head is a {placeholder} that gh fills in'; return; }
  if (value === '' || value.startsWith('@')) { d.headBad = d.headBad ?? 'the head is empty or comes from a file'; return; }
  d.heads.push(value);
}

/** Parse the words of `gh api ...` (after `api`). Returns null when the call is not a create of a pull request. */
function parseApi(words: Word[], shell: ShellName, d: Draft): { isCreate: boolean; repoFromUrl: string } {
  let endpoint = '';
  let method = '';
  let hasField = false;
  let sawInput = false;
  let methods = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const t = w.text;
    const next = words[i + 1];
    if (/^(?:-X|--method(?:=|$))/.test(t) && (++methods > 1 || t.startsWith('-X='))) d.problems.push(new Unread('command', 'the api method is written twice or with an equals sign'));
    // `typed` is true for -F and --field (gh reads @file and true/false there) and false for -f and --raw-field (the value stays literal text).
    const field = (kv: string, word: Word | null, typed: boolean): void => {
      hasField = true;
      const eq = kv.indexOf('=');
      if (eq < 0) { d.problems.push(new Unread('command', 'an api field with no key=value')); return; }
      const k = kv.slice(0, eq);
      const v = kv.slice(eq + 1);
      if (k.includes('$')) { d.headBad = d.headBad ?? 'an api field name holds a variable'; return; }
      if (k === 'head') takeHead(d, v, word);
      else if (k === 'body') {
        if (typed && v === '@-') d.bodyOther = d.bodyOther ?? 'the body comes from stdin, not a file the stamp checked';
        else if (typed && v.startsWith('@') && v.length > 1 && word?.subst !== true && word?.pos !== true) d.bodyFiles.push(v.slice(1));
        else d.bodyOther = d.bodyOther ?? (v.startsWith('@') && !typed ? 'a raw -f body is literal text: gh reads a body file only through -F' : 'the body is inline text, not a file the stamp checked');
      }
      else if (k === 'base') d.base = v;
      else if (k === 'title') { /* the title is text: the stamp does not bind it */ }
      else if (k === 'draft') d.draft = v === 'true';
      // Any other key can change what the PR is (`issue` turns an issue into the PR, with that issue's title and body): the accepted form sets only these five.
      else d.problems.push(new Unread('command', `the api call sets a field the reader does not know (${k.slice(0, 40)})`));
    };
    if (t === '--input' || t.startsWith('--input=')) {
      sawInput = true;
      d.headBad = d.headBad ?? 'the head and body come from an --input file the reader cannot see';
      if (t === '--input') i++;
      continue;
    }
    if (t === '-f' || t === '-F' || t === '--field' || t === '--raw-field') { if (next === undefined) { d.problems.push(new Unread('command', `${t} has no value`)); continue; } field(next.text, next, t === '-F' || t === '--field'); i++; continue; }
    if (/^--(?:field|raw-field)=/.test(t)) { field(t.slice(t.indexOf('=') + 1), w, t.startsWith('--field=')); continue; }
    if (/^-[fF][^=\s-]/.test(t)) { if (shell === 'powershell' && t.includes('.')) { d.headBad = d.headBad ?? 'PowerShell splits a short flag value at a dot'; continue; } field(t.slice(2), w, t[1] === 'F'); continue; }
    // --hostname moves the call to another API host: the repo is then not the one the path names.
    if (t === '--hostname' || t.startsWith('--hostname=')) { d.problems.push(new Unread('repo', 'the api call names a --hostname, so the repo is not the github.com one the path names')); if (t === '--hostname') i++; continue; }
    if (t === '-X' || t === '--method') { if (next === undefined) { d.problems.push(new Unread('command', `${t} has no value`)); continue; } method = next.text.toUpperCase(); i++; continue; }
    if (/^--method=/.test(t)) { method = t.slice(9).toUpperCase(); continue; }
    if (/^-X./.test(t)) { method = t.slice(2).toUpperCase(); continue; }
    if (t === '-H' || t === '--header' || t === '-q' || t === '--jq' || t === '-t' || t === '--template' || t === '--cache' || t === '-p' || t === '--preview') { if (next === undefined) { d.problems.push(new Unread('command', `${t} has no value`)); continue; } i++; continue; }
    if (/^--(?:header|jq|template|cache|preview)=/.test(t) || ['--paginate', '--slurp', '--silent', '--verbose', '-i', '--include'].includes(t)) continue;
    if (!t.startsWith('-') && endpoint === '') {
      // A variable or a positional parameter in the path could change the repo the shell hands to gh.
      if (w.subst || w.pos) d.problems.push(new Unread('repo', 'the api path holds a variable or a positional parameter'));
      endpoint = t;
      continue;
    }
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

// ---------- trigger ----------

// `gh [flags] pr [flags] create|new`. A flag may take one value that does not start with '-', so each repeat starts at a '-' and the match stays linear.
const PR_CREATE = /(?:^|[^\w.-])gh(?:\.exe)?(?:\s+-\S*(?:\s+(?!pr\b)[^-\s]\S*)?)*\s+pr(?:\s+-\S*(?:\s+(?!(?:create|new)\b)[^-\s]\S*)?)*\s+(?:create|new)(?![\w-])/i;
const GH_API = /(?:^|[^\w.-])gh(?:\.exe)?(?:\s+\S+)?\s+api(?![\w-])/i;
const GH_API_ANY = /(?:^|[^\w.-])gh(?:\.exe)?\s[^;&|\n]{0,200}?\bapi(?![\w-])/i;
// The pull list of a repo, also with a query, a fragment, a trailing slash or a full URL. `pulls/<number>` is another call.
const PULLS = /repos\/[^\s/]+\/[^\s/]+\/pulls(?![\w-]|\/\d)/i;
// A repos/ or repositories/ path with an expansion or a percent code in it. The whole word is read up to a space, so `pul$(echo` matches.
const EXPANDED_PATH = /(?:repos|repositories)\/\S*[$%`]/i;
const METHOD =/(?:^|\s)(?:-[A-Za-z]*X|--method)[ \t=]*(\S*)/g;
const FIELD = /(?:^|\s)(?:-[A-Za-z]*[fF]|--field|--raw-field|--input)/;
// A word the shell expands could carry the flags of a POST.
const EXPANDS = /(?:^|\s)[$@][A-Za-z_{]/;
const ALIAS = /(?:^|[^\w.-])gh(?:\.exe)?\s+alias\s+(?:set|import)(?![\w-])/i;

/** A pulls call that can write: a method other than one GET, or, with no method, a field or input flag or an expanded word. */
function writes(segment: string): boolean {
  const methods = [...segment.matchAll(METHOD)].map((m) => m[1].toUpperCase());
  if (methods.length > 0) return methods.length > 1 || methods[0] !== 'GET';
  return FIELD.test(segment) || EXPANDS.test(segment);
}

/** True when the text may open a PR. Broad on purpose: a true answer only means "it must be the accepted form". Linear, and never throws. */
export function mayOpenPr(command: string): boolean {
  try {
    const raw = String(command ?? '');
    // Two joins of a line continuation: with a space (a gap between two words) and with none (Bash glues `cre\<newline>ate` into one word).
    for (const joined of new Set([raw.replace(/[\\`^]\r?\n/g, ' '), raw.replace(/[\\`^]\r?\n/g, '')])) {
      // Two views: quotes deleted, and also the escape characters (a Windows path keeps its backslashes in the first).
      const plain = squash(joined);
      const views = [...new Set([plain, plain.replace(/[\\`^]/g, '')])];
      if (views.some((v) => /createPullRequest/i.test(v) && GH_API_ANY.test(v))) return true;
      for (const shell of ['bash', 'cmd'] as const) {
        for (const seg of splitSegments(joined, shell)) {
          const text = squash(seg.text);
          for (const v of [text, text.replace(/[\\`^]/g, '')]) {
            if (PR_CREATE.test(v) || ALIAS.test(v)) return true;
            if (PULLS.test(v) && (GH_API.test(v) || GH_API_ANY.test(v)) && writes(v)) return true;
            // An expansion, a percent code or a backtick inside the repo path (`pul$(echo l)s`, `pul%6cs`) can spell pulls after the shell or gh decodes it.
            if (EXPANDED_PATH.test(v) && (GH_API.test(v) || GH_API_ANY.test(v)) && writes(v)) return true;
          }
        }
      }
    }
    return false;
  } catch {
    return true;
  }
}

// ---------- accept ----------

const OVERRIDE = /^(?:SKIP_PRE_PR_GATE=1\s+|\$env:SKIP_PRE_PR_GATE\s*=\s*(['"])1\1\s*;\s*)/;
const CD = /^cd[ \t]+(?:"[^"$`]*"|'[^']*'|[^\s;&|<>()$`"']+)[ \t]*&&[ \t]*/;
const REDIRECT_END = /\s\d?>>?\s*[^\s"'<>|&;]+\s*$/;

function accept(command: string, shell: ShellName): CreateEntry {
  let text = String(command ?? '').trim().replace(OVERRIDE, '').replace(CD, '').replace(/[ \t]+2>&1$/, '');
  if (/[\r\n`]/.test(text)) throw new Unread('command', 'the command holds a line end or a backtick');
  if (shell === 'cmd' && (/['^%]/.test(text) || /\\"/.test(text) || /""/.test(text))) throw new Unread('shell', 'cmd.exe reads a quote, ^ or % in another way than this reader');
  if (REDIRECT_END.test(text)) throw new Unread('command', 'the command writes to a file');
  const words = tokenize(text, shell);
  if (!/^gh(?:\.exe)?$/.test(words[0]?.text ?? '') || words[0].glued) throw new Unread('command', 'something comes before gh, or the create is not the only command');
  if (words.some((w) => w.subst)) throw new Unread('command', 'the command holds a variable or a substitution');
  const head = words.slice(1);
  const d = newDraft();
  let urlRepo = '';
  if (head[0]?.text === 'api' && !head[0].glued) {
    const r = parseApi(head.slice(1), shell, d);
    if (!r.isCreate) throw new Unread('command', 'the api call is not a POST to the plain path repos/<owner>/<repo>/pulls');
    urlRepo = r.repoFromUrl;
  } else throw new Unread('command', 'gh pr create is not accepted here (it hangs on this machine and takes too many forms), so use the gh api form');
  if (shell === 'powershell' && head.some((w) => w.glued)) d.headBad = d.headBad ?? 'PowerShell splits a word where a quote is glued to it';
  const list: Unread[] = [...d.problems];
  if (d.headBad !== null) list.push(new Unread('head', d.headBad));
  if (d.heads.length !== 1) list.push(new Unread('head', d.heads.length === 0 ? 'the command names no head' : 'the command names the head more than once'));
  let owner = '';
  let headName = d.heads[0] ?? '';
  if (headName.includes(':')) {
    owner = headName.slice(0, headName.indexOf(':'));
    headName = headName.slice(headName.indexOf(':') + 1);
    if (owner.toLowerCase() !== FORK_OWNER.toLowerCase()) list.push(new Unread('head', `the head names the owner ${owner}, and only ${FORK_OWNER} is read`));
  }
  if (d.heads.length === 1 && (headName === '' || headName.includes(':') || headName.startsWith('-'))) list.push(new Unread('head', 'the head is not a branch or one owner:branch'));
  const bodyPath = d.bodyFiles.length === 1 ? d.bodyFiles[0] : '';
  if (d.bodyOther !== null) list.push(new Unread('body', d.bodyOther));
  else if (d.bodyFiles.length !== 1) list.push(new Unread('body', d.bodyFiles.length === 0 ? 'the command names no body file' : 'the command names two body flags'));
  else { const bp = bodyProblem(bodyPath, shell); if (bp !== null) list.push(new Unread('body', bp)); }
  const hit = firstProblem(list);
  if (hit !== null) throw hit;
  if (d.base !== 'main') throw new Unread('command', 'the base is not the literal main, so ask the seat before you open this pull request');
  return { verdict: 'read', head: headName, owner, repo: d.repo || urlRepo, base: d.base, draft: d.draft, bodyPath, bodySource: 'file', shell };
}

/**
 * One standalone `gh pr create|new`. pre-pr-gate refuses it (not the accepted form). decision-gate's own parser reads this one shape reliably,
 * so decision-gate keeps its tap judgement of it and refuses every other unread create itself.
 */
export function onePrCreate(command: string, tool: string): boolean {
  const text = String(command ?? '').replace(/\\\r?\n/g, ' ').trim().replace(OVERRIDE, '').replace(CD, '');
  const segs = splitSegments(text, shellOf(tool));
  return segs.length === 1 && !segs[0].sub && !segs[0].lone && /^gh(?:\.exe)?[ \t]+pr[ \t]+(?:create|new)(?!\S)/.test(segs[0].text.trim());
}

/** The reader. See the file header. */
export function readCreates(command: string, tool: string): CreateEntry[] {
  if (!mayOpenPr(command)) return [];
  try {
    return [accept(command, shellOf(tool))];
  } catch (e) {
    if (e instanceof Unread) return [unread(e.field, e.cause)];
    return [unread('command', 'the reader could not read this command')];
  }
}

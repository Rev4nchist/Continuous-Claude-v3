/**
 * Card hook-hotpath-cuts, item 2 (seat ruling 12-13, the ALLOWLIST design). decision-gate starts a Worker for every shell call; most calls are plain
 * reads. skipsWorker says when the Worker is not needed: the whole text is ONE simple command, its program is on a short fixed list of read-only programs,
 * and no argument names a store or guarded path. Everything else takes the Worker. The rule lists what is safe and not what is feared, so an unknown
 * program, a spelling no one thought of and a check added later all take the Worker (fail closed, as for every guard that reads shell text).
 * Pure: no git, no file read, never throws. Test: src/__tests__/decision-gate-fast-path.test.ts (FP1 to FP9, with the corpus of recorded deny texts).
 */

/** The longest text that can skip. A longer text takes the Worker whatever it holds. */
export const SKIP_TEXT_MAX = 300;
/** Raw payloads over this size are not parsed here. */
const RAW_MAX = 20000;

/** Letters, digits, underscore, one space, dot, slash, colon and hyphen. No quote, no escape, no expansion, no separator, no redirect, no control character. */
const SAFE_TEXT = /^[A-Za-z0-9_ ./:-]+$/;
/**
 * Read-only programs. Bash names are exact and lower case. git is NOT on the list: the word git is one of the gate's program words (PROGRAM_WORDS, read by gatedWord and so by
 * namesGateWord), so a git read never skipped once the gate predicates were added. The git rules of the first tree (read subcommands, bad flags) were unreachable and are gone.
 */
const BASH_PROGRAMS: ReadonlySet<string> = new Set(['ls', 'pwd', 'cat', 'head', 'tail', 'wc']);
/** PowerShell: exact lower case aliases, and cmdlets whose names ignore case. */
const PWSH_EXACT: ReadonlySet<string> = new Set(['ls', 'pwd', 'cat']);
const PWSH_CMDLETS: ReadonlySet<string> = new Set(['get-childitem', 'get-content', 'test-path']);
/**
 * An argument that names a decision store, a seat fact, a pre-pr stamp, anything under a .claude folder, or a word the gate reads anywhere in a text
 * (the land script, a push, a merge, a create, a review run, a cap or paid flag, a graphql file, and pwsh or powershell: tooBigReason refuses a gated text
 * with 20 such words, so one in an argument takes the Worker, row FP5b). The gate judges these words in ANY position, so even
 * `cat scripts/github/land-pr.ps1` is a text it refuses (the corpus found it). Case is ignored. Wider than needed on purpose: a doubt takes the Worker.
 */
export const GUARDED_WORDS: readonly string[] = ['decision', 'ccv3', 'seat-facts', 'stamp', '.claude', 'land', 'merge', 'push', 'creat', 'ship', 'review', 'coderabbit',
  'pre-pr', 'paid', 'graphql', 'offer', 'ready', 'tap', 'cap-', 'pwsh', 'powershell', 'cli-', 'pulls', 'checkpoint', 'missbump', 'carry'];
const GUARDED_ARG = new RegExp(GUARDED_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
/**
 * An argument that is the name of another program. The gate reacts to a program word in ANY position (`ls gh pr new` is a pull request create text), so a
 * program named in an argument takes the Worker. Whole token, case ignored.
 */
const ARG_PROGRAM = /^(?:gh|git|node|node\.exe|bun|tsx|ts-node|deno|python|python3|pwsh|powershell|bash|sh|zsh|cmd|curl|wget|ssh|npm|npx|pip|uv|cargo|go|docker|eval|exec|sudo|env|xargs|find|sed|awk|tee|dd|ln|cp|mv|rm|del)$/i;

/**
 * The extra veto of a caller: the gate's own word predicates (CAP_FLAG_RE, isPrOpenText, STORE_FN_RE, CODE_SIGNAL_RE, the checkpoint loop and the write verbs), called from
 * decision-gate.ts so a later change of the gate cannot drift from this file. True: some gate check may react to the text, so the Worker runs.
 */
export type GateVeto = (text: string) => boolean;

function programAllowed(tool: string, tokens: readonly string[]): boolean {
  const program = tokens[0] ?? '';
  return tool === 'Bash' ? BASH_PROGRAMS.has(program) : PWSH_EXACT.has(program) || PWSH_CMDLETS.has(program.toLowerCase());
}

/** True only when the call is a plain read-only command that the gate would answer {} for. Never throws: any doubt answers false (the Worker runs). */
export function skipsWorker(raw: string, veto?: GateVeto): boolean {
  try {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > RAW_MAX) return false;
    const input = JSON.parse(raw) as { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown; cwd?: unknown } | null;
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
    const tool = input.tool_name;
    if (tool !== 'Bash' && tool !== 'PowerShell') return false;
    if (input.agent_id !== undefined) return false;
    // A cwd that is present and not a string is not read as a folder: fail closed. (The gate denies a write verb with cwd in a store folder; a write verb is vetoed below.)
    if (input.cwd !== undefined && typeof input.cwd !== 'string') return false;
    const args = input.tool_input;
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return false;
    const text = (args as { command?: unknown }).command;
    if (typeof text !== 'string' || text.length > SKIP_TEXT_MAX || !SAFE_TEXT.test(text)) return false;
    const tokens = text.split(' ').filter((t) => t !== '');
    if (tokens.length === 0) return false;
    if (tokens.slice(1).some((arg) => GUARDED_ARG.test(arg) || ARG_PROGRAM.test(arg))) return false;
    if (!programAllowed(tool, tokens)) return false;
    return veto === undefined || !veto(text);
  } catch {
    return false;
  }
}

#!/usr/bin/env node
/**
 * t3-advisory-guard (PreToolUse, all tools). Keeps the ClaudeMax T3 seat read-only.
 *
 * Registered ONLY in C:/Users/dkhay/.claude-sub2/settings.json, never in Ultra's settings.json. Dave installs that file by hand.
 * Design: .claudedocs/adversarial/2026-12-04-claudemax-t3-seat-plan.md (Seat Disposition item 1) and the F2 red-team
 * .claudedocs/adversarial/2026-12-05-f2-t3-advisory-guard-redteam.md (gaps T1 to T7).
 *
 * V7.6 shape: an ALLOWLIST ON RAW TEXT, not a shell parser. A shell command passes only when
 *   1. the raw text holds nothing outside a closed character set (no quote, dollar, backtick, separator, newline, backslash), and
 *   2. the whole text equals ONE row below, whose flags are a closed list, with no flag between the program and its subcommand
 *      or script path.
 * Anything that matches no row is denied. The guard never splits a command into pipelines or reads quoting.
 *
 * Rows (Bash and PowerShell read the same text):
 *   git log                         closed flags: -n N, -<n>, --oneline, --stat, --name-only, --name-status, --no-patch, --;
 *   git rev-parse                   one flag, --short, and --;
 *                                   then ref and path tokens that do not start with a dash. No --output, -c, -U, -p or --patch.
 *                                   git show and git diff are not rows at all: they print patch text, and the raw-text deny reads the command,
 *                                   not its output (Dave's tap "Drop git show/diff", seat word 2026-12-05). T3 reads PR diffs through the GitHub tool.
 *   node <lane.mjs> board|whoami|peers|inbox   the verb right after the pinned path; inbox only with one standalone --peek or --id N; --as t3-advisor last.
 *   node scripts/coordination/t3-to-seat.mjs   --kind K --file P [--dry-run], P a flat .md in .claudedocs/adversarial/, real path contained, the cwd
 *                                   real path equal to the primary checkout, K equal to the one Kind: line of the brief header. No --summary-file,
 *                                   no --sha and no --lane: the DM line is the Summary line and the sha is the Reviewed-At-SHA line of the approved
 *                                   header (round 3, counsel E1; aegis P3, seat ruling 2026-12-15 18:07).
 *   rg is not a row: the Grep tool covers search.
 *   The raw text of every shell command is also denied when it holds a banned word, an answer-key path or the dataset file name anywhere,
 *   a git ref:path tail included (seat ruling 2026-12-05, V7.6 round 1). The hook reads no git syntax for that.
 * Tools: Read, Glob, Grep through an ALLOW list (Dave's tap "Allow-list reads", seat word 2026-12-05): the written path AND its real path must lie
 *   inside READ_ROOTS under the real primary checkout. Denied by name: scripts/eval, opc/.venv, env files and the answer keys. Denied by absence: .claude/worktrees, .claudedocs outside
 *   adversarial/ (except a Read of .claudedocs/e2e-<id>/result.md), every ordinary file. A Glob or Grep needs an explicit path. The path text has a closed form: no leading \\ or // (UNC, device),
 *   no colon after the drive letter (NTFS streams), no `..` in a path, pattern or glob. The banned-segment check and the answer-key ancestor rule
 *   stay on top, on the written and the real path.
 *   Write and Edit: flat .md files in <primary>/.claudedocs/adversarial/ only, real paths. An existing file changes only while its header says
 *   Dave-Reviewed: pending and its Seat Disposition is empty. After the change it says pending, or the seat (not a child) has changed it to
 *   yes. Approval by tap (seat ruling 2026-12-15 17:10, card t3-guard-send-flow): the flip is allowed only when the caller's own transcript holds
 *   Dave's tap on an AskUserQuestion that names this brief, its content id and its Summary line, with the canonical text and options (approve second),
 *   answered "Yes, approve this brief", not used before. The content id is re-computed from the text on disk at flip time. The flip changes the
 *   review line and nothing else. While such a question is open, the brief text cannot change, for the seat and for a child. A child also
 *   cannot change a pending brief when its payload names no readable transcript (<session_id>.jsonl inside a transcript root, under
 *   the size cap), because an open question cannot be ruled out. The first try is denied with the exact input. A child
 *   never flips. A used-tap list that cannot be read fails closed.
 *   A new file never says yes, and a brief that says yes is frozen. The header rule is scripts/coordination/brief-header.mjs, the same one the
 *   sender reads; a quote in the body is not a header. A file named -summary.md or -summaryN.md (any case) is never a brief: it can change only
 *   while it has no header, and no change may give it a Dave-Reviewed line; a child never writes one. An Edit whose new_string holds a dollar
 *   sign is refused with a text that names it (use Write).
 *   Read also opens .claudedocs/e2e-<id>/result.md: Read only, a plain file with one link, no junction, and no null byte or UTF-16 mark.
 *   AskUserQuestion: the seat only, the field questions only (one to four), no answer-key path in the text. An approval question is allowed only
 *   for the pending brief on disk: its content id and Summary line must match, and it must be asked alone. mcp__t3-code__send_to_user: the seat
 *   only, no answer-key path in the text (its field names are not checked).
 *   ToolSearch, and an exact list of read-only MCP tool names. No wildcard. Every other tool name is denied.
 * A child call (the payload has an agent_id key, any value) gets one rule more (red-team 2026-12-14, F1): no t3-to-seat row, no flip, no
 * AskUserQuestion and no send_to_user. So only a call of the seat itself reaches Dave or the Program Seat.
 * Delegation (Dave's word in T3, 2026-12-14; card t3-seat-delegation). The G0 probe proved that this hook sees the calls of Agent children
 * and context:fork skills. Every child is read-only under the same rows.
 *   Agent: a closed field list (so no isolation in any form), agent types in AGENT_TYPES (an agent file can set isolation, hooks or
 *   permissionMode by itself; a test reads every repo agent file), models opus, fable and sonnet, and no answer-key path in the prompt.
 *   Skill: exact names in SKILL_NAMES. A command in SKILL.md runs while the skill loads and no PreToolUse hook sees it (G0 row 6), so a test
 *   reads each listed repo skill.
 *   Workflow: denied (Dave, 2026-12-14). A separate card must first settle what its script can reach. That question is open, not failed.
 * Denied still: delegate_task (its children run on Codex or Cursor, with no Claude hooks), SendMessage and TaskStop (the charter bans direct
 * messages to builders, and this hook cannot tell a subagent from a builder session).
 *
 * The hook prints a deny and prints {} for an allow (the normal permission flow still decides). An unreadable payload is a deny.
 * Known limits (see the PR body): a result.md is checked for the shell word list only. The tap is read from the caller's transcript: the
 * T3 app payload is unproven until the canary after the land (CLI payload proven); with no transcript_path the flip stays denied.
 * Only an AskUserQuestion tap counts; the T3 ask_question tool is not read until its transcript shape is seen.
 * An env file below the first level of a search root is not seen by the root check.
 * Files under scripts/ and .claude/rules-ondemand/ name past PR numbers and stay readable: no extra folder is denied (seat ruling R2,
 * 2026-12-14). The eval sets, the answer keys, opc/.venv and env files stay denied.
 */
import { appendFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'fs';
import { createHash } from 'crypto';
import * as nodePath from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';
import { logGuardDecision, logGuardError } from './shared/guard-log.js';
import { headerLines, isApproved, isPending, isSummaryName, mentionsReviewLine, reviewLines } from '../../../scripts/coordination/brief-header.mjs';

export interface GuardInput {
  tool_name?: unknown;
  tool_input?: unknown;
  cwd?: unknown;
  session_id?: unknown;
  agent_id?: unknown;
  transcript_path?: unknown;
}
export interface GuardEnv {
  primary: string;
  /** Folders that may hold a caller's transcript (default: the sub2 and the Ultra projects folders). Tests set it. */
  transcriptRoots?: string[];
  /** The used-tap list (default ~/.claude/state/t3-tap-used.jsonl). Tests set it. */
  tapLedger?: string;
}
export interface Decision { allow: boolean; reason: string; tapId?: string; tapBrief?: string; tapHash?: string }

const HOOK = 't3-advisory-guard';
const LANE_SCRIPT = 'C:/Users/dkhay/.claude/scripts/lane.mjs';
const SEAT_SCRIPT = 'scripts/coordination/t3-to-seat.mjs';
const AS = '--as t3-advisor';
const MAX_COMMAND = 600;
const MAX_TOKENS = 16;

/**
 * Read-only MCP tools, by exact name. preview_*, html_preview, html_render, Notion, playwright and context7 names join this list from the
 * live sub2 trace row: html_preview and html_render take a path or a URL that this hook does not inspect (seat word 2026-12-05, F4 E2).
 */
const MCP_ALLOW = new Set([
  'mcp__t3-code__pull_request_read',
  'mcp__t3-code__pull_request_list',
  'mcp__t3-code__ci_logs',
  'mcp__t3-code__task_status',
  'mcp__t3-code__orchestrator_capabilities',
]);

/**
 * What Read, Glob and Grep may touch, relative to the real primary checkout: these folders and these root files. A match needs the written
 * path AND the real path inside. .claude/worktrees and every other folder are denied by absence (seat word 2026-12-05). The answer keys and
 * READ_DENY_DIRS sit inside the roots and are denied by name.
 */
const READ_ROOT_DIRS: readonly string[] = [
  'docs',
  '.claudedocs/adversarial',
  '.claude/hooks/src',
  '.claude/rules-src',
  '.claude/skills',
  '.claude/agents',
  '.claude/rules-ondemand',
  '.claude/hooks/fixtures',
  '.github/workflows',
  'scripts',
  'opc',
];
const READ_ROOT_FILES: readonly string[] = ['AGENTS.md', 'CLAUDE.md', 'CONTEXT.md', 'README.md', '.claude/settings.json.template'];
/** Folders inside the roots that no read tool may touch or hold: the eval sets and the Python environment. */
const READ_DENY_DIRS: readonly string[] = ['scripts/eval', 'opc/.venv'];

export const AGENT_TYPES: ReadonlySet<string> = new Set(['scout', 'critic', 'judge', 'surveyor', 'plan-reviewer', 'principal-reviewer', 'liaison']);
export const SKILL_NAMES: ReadonlySet<string> = new Set(['research', 'premortem']);
const MODELS = new Set(['opus', 'fable', 'sonnet']);
const AGENT_KEYS = ['description', 'prompt', 'subagent_type', 'model', 'run_in_background', 'name'];
const SKILL_KEYS = ['skill', 'args'];

/** Path segments no read tool may touch: the answer-key folders (M4.13) and secret stores. */
const BANNED_SEGMENTS = new Set(['review-eval', 'holdout', 'gold', '.ssh', '.aws', '.gnupg', '.credentials.json', '.env']);

/**
 * The three answer-key paths of the review eval, relative to the primary checkout. A copy of DATASET_REL, EVAL_CONFIG_REL and
 * GOLD_DIR_REL in scripts/coordination/board-mask.mjs: the hook bundle must not pull in that module's imports. A vitest row compares the copy.
 * No segment word covers the dataset file name, so the paths themselves are checked too.
 */
export const ANSWER_KEY_PATHS: readonly string[] = [
  '.claudedocs/2026-11-01-pr-review-dataset.json',
  'scripts/eval/review-eval/config.json',
  'scripts/eval/review-eval/gold',
];
/** Raw-text words a shell command may not hold anywhere: the banned words, the answer-key paths and the dataset file name (lower case). */
const RAW_DENY = [...BANNED_SEGMENTS, ...ANSWER_KEY_PATHS, '2026-11-01-pr-review-dataset.json'].map((s) => s.toLowerCase());

const deny = (reason: string): Decision => ({ allow: false, reason });
const ok = (reason: string): Decision => ({ allow: true, reason });
/** Claude Code sets agent_id on the calls of a subagent only (G0 log). A present key of any value is a child: fail closed. */
const isChild = (input: GuardInput): boolean => input.agent_id !== undefined;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** True when a segment of the path names a banned folder or file (case-insensitive; the last extension is dropped; glob marks split). */
export function hasBannedSegment(text: string): boolean {
  for (const raw of text.split(/[\\/{},*?[\]]+/)) {
    const seg = raw.toLowerCase();
    if (!seg) continue;
    if (BANNED_SEGMENTS.has(seg)) return true;
    if (seg.startsWith('.env')) return true;
    const dot = seg.lastIndexOf('.');
    if (dot > 0 && BANNED_SEGMENTS.has(seg.slice(0, dot))) return true;
  }
  return false;
}

// ---------- shell ----------

const SAFE_CHARS = /^[A-Za-z0-9 _./:@^~=-]+$/;
const GIT_SUBS = new Set(['log', 'rev-parse']);
const GIT_FLAGS = new Set(['--oneline', '--stat', '--name-only', '--name-status', '--no-patch']);
const SLUG = '[a-z0-9][a-z0-9-]{0,40}';
const LANE_ROWS = [
  new RegExp(`^(board|whoami)( --json)?( --project ${SLUG})? ${AS}$`),
  new RegExp(`^peers( --json)?( --all)?( --project ${SLUG})? ${AS}$`),
  new RegExp(`^inbox (--peek|--id [0-9]{1,12}) ${AS}$`),
];
const CARRIER = '\\.claudedocs/adversarial/[A-Za-z0-9_][A-Za-z0-9_.-]*\\.md';
const SEAT_ROW = new RegExp(
  // No --sha and no --lane (aegis P3, critic 8): the sha comes from the approved header, and --kind must equal its Kind line.
  `^--kind (premortem|redteam|plan) --file (${CARRIER})( --dry-run)?$`,
);

/** A ref or path token of a git row. Never starts with a dash, never absolute, never a `..` segment, also after a `rev:` prefix. */
function refTokenOk(tok: string): boolean {
  if (!tok || tok.startsWith('-') || tok.startsWith('/') || /^[A-Za-z]:/.test(tok)) return false;
  if (tok.split('/').some((s) => s === '..')) return false;
  const colon = tok.indexOf(':');
  if (colon >= 0) {
    const tail = tok.slice(colon + 1);
    if (tail.startsWith('/') || /^[A-Za-z]:/.test(tail) || tail.split('/').some((s) => s === '..')) return false;
  }
  return !hasBannedSegment(tok);
}

function gitRow(tokens: string[]): Decision {
  const sub = tokens[1];
  if (!GIT_SUBS.has(sub)) return deny('git: only log and rev-parse, with no flag before the subcommand (show and diff print patch text)');
  let afterDashes = false;
  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i];
    if (afterDashes) {
      if (!refTokenOk(t)) return deny('git: a path after -- must not start with a dash, be absolute or hold ..');
      continue;
    }
    if (t === '--') { afterDashes = true; continue; }
    if (sub !== 'rev-parse' && t === '-n') {
      if (!/^[0-9]{1,4}$/.test(tokens[i + 1] ?? '')) return deny(`git: ${t} needs a number`);
      i++;
      continue;
    }
    if (sub !== 'rev-parse' && GIT_FLAGS.has(t)) continue;
    if (sub === 'log' && /^-[0-9]{1,4}$/.test(t)) continue;
    if (sub === 'rev-parse' && t === '--short') continue;
    if (t.startsWith('-')) return deny('git: flag not on the closed list');
    if (!refTokenOk(t)) return deny('git: ref or path token refused');
  }
  return ok('git-row');
}

function laneRow(args: string[]): Decision {
  const text = args.join(' ');
  return LANE_ROWS.some((re) => re.test(text)) ? ok('lane-read-row') : deny('lane.mjs: only the read rows with --as t3-advisor');
}

/** realpath, or null when the path does not exist. */
function real(p: string): string | null {
  try { return realpathSync.native(p); } catch { return null; }
}

const fold = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : s);

function sameDir(a: string, b: string): boolean {
  return fold(nodePath.resolve(a)) === fold(nodePath.resolve(b));
}

/** True when `file` (a flat name in the carrier folder, relative to cwd) is a real regular file directly inside the real carrier folder. */
function carrierFileOk(rel: string, cwd: string, advReal: string): boolean {
  const abs = nodePath.resolve(cwd, rel);
  const realFile = real(abs);
  if (!realFile) return false;
  try { if (!statSync(realFile).isFile()) return false; } catch { return false; }
  return sameDir(nodePath.dirname(realFile), advReal) && !hasBannedSegment(nodePath.basename(realFile));
}

function seatRow(args: string[], input: GuardInput, env: GuardEnv): Decision {
  const m = SEAT_ROW.exec(args.join(' '));
  if (!m) return deny('t3-to-seat.mjs: closed shape --kind --file only (the DM line comes from the brief Summary header; no --summary-file)');
  const [, kind, file] = m;
  if (file.includes('..')) return deny('t3-to-seat.mjs: no .. in a carrier path');
  if (typeof input.cwd !== 'string' || !nodePath.isAbsolute(input.cwd)) return deny('t3-to-seat.mjs: the cwd is missing');
  const realCwd = real(input.cwd);
  const realPrimary = real(env.primary);
  if (!realCwd || !realPrimary || !sameDir(realCwd, realPrimary) || !sameDir(realCwd, nodePath.resolve(input.cwd))) {
    return deny('t3-to-seat.mjs: the cwd real path must be the primary checkout');
  }
  const advReal = real(nodePath.join(realPrimary, '.claudedocs', 'adversarial'));
  if (!advReal) return deny('t3-to-seat.mjs: the carrier folder is missing');
  if (!carrierFileOk(file, input.cwd, advReal)) return deny('t3-to-seat.mjs: --file must be a real file inside the carrier folder');
  // --kind is bound to the approved header: the seat cannot send a brief as a kind Dave did not approve.
  let briefText = '';
  try { briefText = readFileSync(real(nodePath.resolve(input.cwd, file)) as string, 'utf8'); } catch { return deny('t3-to-seat.mjs: the brief cannot be read'); }
  const kinds = headerLines(briefText).filter((line) => /^kind:/i.test(line));
  if (kinds.length !== 1 || kinds[0].replace(/^kind:/i, '').trim().toLowerCase() !== kind) {
    return deny('t3-to-seat.mjs: --kind must equal the one Kind: line of the brief header');
  }
  return ok('t3-to-seat-row');
}

function shellDecision(input: GuardInput, env: GuardEnv): Decision {
  const ti = input.tool_input as Record<string, unknown>;
  const command = ti.command;
  if (typeof command !== 'string') return deny('shell: no command text');
  const sandbox = ti.dangerouslyDisableSandbox;
  if (sandbox !== undefined && sandbox !== false) return deny('shell: dangerouslyDisableSandbox is not allowed');
  if (command.length === 0 || command.length > MAX_COMMAND || !SAFE_CHARS.test(command)) return deny('shell: characters outside the closed set');
  if (command.startsWith(' ') || command.endsWith(' ') || command.includes('  ')) return deny('shell: spacing outside the closed shape');
  // Fail closed on the raw text (V7.6): a banned word or an answer-key path anywhere in the line denies it, a git ref:path tail included.
  // This over-denies a branch named golden. It reads no git syntax.
  const lower = command.toLowerCase();
  if (RAW_DENY.some((w) => lower.includes(w))) return deny('shell: the text names an answer-key or secret path');
  const tokens = command.split(' ');
  if (tokens.length > MAX_TOKENS) return deny('shell: too many tokens');
  if (tokens[0] === 'git') return gitRow(tokens);
  if (tokens[0] === 'node' && tokens[1] === LANE_SCRIPT) return laneRow(tokens.slice(2));
  if (tokens[0] === 'node' && tokens[1] === SEAT_SCRIPT) {
    if (isChild(input)) return deny('t3-to-seat.mjs: a child call may not send to the Program Seat');
    return seatRow(tokens.slice(2), input, env);
  }
  return deny('shell: no row for this command');
}

// ---------- file tools ----------

/**
 * The closed text form of a path, pattern or glob given to Read, Glob or Grep (F4 T2, T3): no control character, no leading \\ or // (UNC and
 * device paths), no colon except the one after a drive letter (NTFS streams such as ::$DATA), and no `..` anywhere (also inside {..}).
 */
function pathFormOk(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(text)) return false;
  if (text.startsWith('\\\\') || text.startsWith('//')) return false;
  if (text.includes('..')) return false;
  const rest = /^[A-Za-z]:[\\/]/.test(text) ? text.slice(2) : text;
  return !rest.includes(':');
}

/** The path-like string fields of a read tool, checked for form and for a banned segment. Returns a deny, or null. */
function readFieldsProblem(ti: Record<string, unknown>, keys: string[]): Decision | null {
  for (const k of keys) {
    const v = ti[k];
    if (v === undefined) continue;
    if (typeof v !== 'string') return deny(`${k} is not text`);
    if (!pathFormOk(v)) return deny(`${k} has a path form that is not allowed (UNC, device path, stream colon or ..)`);
    if (hasBannedSegment(v)) return deny('path holds a banned segment');
  }
  return null;
}

/**
 * The folder part of a glob that is literal: the whole text when it has no wildcard (it names one file), else the text up to the last
 * separator before the first wildcard (`scripts/ev*` gives `scripts/`, which is an ancestor of `scripts/eval`). '' when nothing is literal.
 */
function globBase(g: string): string {
  const w = g.search(/[*?[{]/);
  if (w === -1) return g;
  const head = g.slice(0, w);
  return head.slice(0, Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\')) + 1);
}

/** True when `inner` equals `outer` or lies inside it (absolute paths, case folded on Windows). */
function within(outer: string, inner: string): boolean {
  const r = nodePath.relative(fold(nodePath.resolve(outer)), fold(nodePath.resolve(inner)));
  return r === '' || (r !== '..' && !r.startsWith(`..${nodePath.sep}`) && !nodePath.isAbsolute(r));
}

/** True when the absolute paths `a` and `b` are equal, or one lies inside the other. */
function nested(a: string, b: string): boolean {
  return within(a, b) || within(b, a);
}

/** realpath of the deepest ancestor that exists, plus the tail that does not exist yet. null when nothing resolves. */
function realResolve(p: string): string | null {
  const tail: string[] = [];
  let cur = nodePath.resolve(p);
  for (;;) {
    const r = real(cur);
    if (r) return tail.length ? nodePath.join(r, ...tail.reverse()) : r;
    const parent = nodePath.dirname(cur);
    if (parent === cur) return null;
    tail.push(nodePath.basename(cur));
    cur = parent;
  }
}

/** True when `cand` lies in one of the READ_ROOT_DIRS or is one of the READ_ROOT_FILES under `base`. */
function inReadRoots(cand: string, base: string): boolean {
  return READ_ROOT_DIRS.some((d) => within(nodePath.join(base, d), cand)) || READ_ROOT_FILES.some((f) => sameDir(nodePath.join(base, f), cand));
}

/** The part of `cand` below `base`, for a banned-segment check that ignores the folders above the checkout. '' when it is not below. */
function below(base: string, cand: string): string {
  return within(base, cand) ? nodePath.relative(nodePath.resolve(base), nodePath.resolve(cand)) : '';
}

const E2E_RESULT = /^\.claudedocs\/e2e-[a-z0-9][a-z0-9._-]*\/result\.md$/;

/**
 * True for the one evidence file the seat may Read: <primary>/.claudedocs/e2e-<id>/result.md, a plain file that resolves to
 * itself (no link, no junction and no second hard link: an NTFS hard link at this name could point at any file, so the link
 * count must be 1; counsel T2, 2026-12-15). The other e2e files hold answer-key words. holdsDeniedWord checks the content.
 */
function isE2eResult(target: string, lexicalBase: string, realPrimary: string): boolean {
  const rel = (below(lexicalBase, target) || below(realPrimary, target)).split(nodePath.sep).join('/');
  if (!E2E_RESULT.test(rel)) return false;
  try { const st = lstatSync(target); if (!st.isFile() || st.nlink !== 1) return false; } catch { return false; }
  const r = real(target);
  return r !== null && sameDir(r, nodePath.join(realPrimary, ...rel.split('/')));
}

/**
 * True when a result file holds a word of RAW_DENY, the list of the shell rows (with either slash), or cannot be read
 * (seat ruling 2026-12-14). Like the shell rule it over-denies: a word inside a longer word counts.
 */
function holdsDeniedWord(file: string): boolean {
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch { return true; }
  // A UTF-16 or UTF-32 file (Windows PowerShell 5.1 redirection writes UTF-16LE) puts null bytes between the letters, so the word
  // check would miss them while the Read tool shows them: a null byte or a UTF-16 byte order mark denies (counsel T1, 2026-12-15).
  if (bytes.includes(0) || (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return true;
  const text = bytes.toString('utf8');
  const flat = text.toLowerCase().replace(/[\\/]+/g, '/').replace(/\/(\.\/)+/g, '/');
  return RAW_DENY.some((w) => flat.includes(w));
}

/** True when the folder holds an env file (any name that starts .env) directly in it: a search of the folder would read it. A file or a missing path: false. */
function holdsEnvFile(dir: string): boolean {
  try {
    return readdirSync(dir).some((n) => /^\.env/i.test(n));
  } catch {
    return false;
  }
}

/**
 * Read, Glob and Grep through an ALLOW list (Dave's tap "Allow-list reads", seat word 2026-12-05; F4 T2 and T3).
 * A target is allowed only when it passes all of these, on the WRITTEN path and on its REAL path (a junction or a link cannot lead out):
 *   - its text has the closed form (pathFormOk), and holds no banned segment;
 *   - it lies in READ_ROOT_DIRS or is a READ_ROOT_FILES file under the primary checkout: .claude/worktrees and every other folder are denied by absence;
 *   - it is not in, and holds no, READ_DENY_DIRS folder (scripts/eval, opc/.venv);
 *   - it does not equal, lie inside or contain one of the three answer-key paths (kept on top of the list).
 * A Glob or Grep needs an explicit path. A relative glob is confined by that path. An absolute glob is checked through its literal base.
 */
function readDecision(name: string, input: GuardInput, env: GuardEnv): Decision {
  const ti = input.tool_input as Record<string, unknown>;
  const globKey = name === 'Glob' ? 'pattern' : 'glob';
  const keys = name === 'Read' ? ['file_path'] : name === 'Glob' ? ['pattern', 'path'] : ['path', 'glob'];
  const problem = readFieldsProblem(ti, keys);
  if (problem) return problem;
  const cwd = typeof input.cwd === 'string' && nodePath.isAbsolute(input.cwd) ? input.cwd : null;
  const abs = (p: string, base: string | null): string | null => (nodePath.isAbsolute(p) ? nodePath.resolve(p) : base ? nodePath.resolve(base, p) : null);
  const targets: Array<string | null> = [];
  if (name === 'Read') {
    const f = ti.file_path;
    if (typeof f !== 'string' || f === '') return deny('read: no file_path');
    targets.push(abs(f, cwd));
  } else {
    const p = ti.path;
    if (typeof p !== 'string' || p === '') return deny(`${name.toLowerCase()}: an explicit path is required`);
    const root = abs(p, cwd);
    targets.push(root);
    const g = ti[globKey];
    if (name === 'Glob' && (typeof g !== 'string' || g === '')) return deny('glob: no pattern');
    if (typeof g === 'string' && g !== '' && nodePath.isAbsolute(g)) targets.push(abs(globBase(g), root));
  }
  if (targets.some((t) => t === null)) return deny(`${name.toLowerCase()}: the path cannot be made absolute (the cwd is missing)`);
  const realPrimary = real(env.primary);
  if (!realPrimary) return deny(`${name.toLowerCase()}: the primary checkout cannot be resolved`);
  const lexicalBase = nodePath.resolve(env.primary);
  const keyPaths = [lexicalBase, realPrimary].flatMap((b) => [...ANSWER_KEY_PATHS, ...READ_DENY_DIRS].map((rel) => nodePath.join(b, rel)));
  if (name === 'Read' && isE2eResult(targets[0] as string, lexicalBase, realPrimary)) {
    return holdsDeniedWord(targets[0] as string) ? deny('read: the result file names an answer-key or secret path, or cannot be read') : ok('read-e2e-result');
  }
  for (const t of targets as string[]) {
    const r = realResolve(t);
    if (!r) return deny(`${name.toLowerCase()}: the path cannot be resolved`);
    const writtenOk = inReadRoots(t, lexicalBase) || inReadRoots(t, realPrimary);
    if (!writtenOk || !inReadRoots(r, realPrimary)) return deny(`${name.toLowerCase()}: the path is not on the read ALLOW list`);
    if (hasBannedSegment(below(lexicalBase, t) || below(realPrimary, t)) || hasBannedSegment(below(realPrimary, r))) {
      return deny(`${name.toLowerCase()}: the real path holds a banned segment`);
    }
    for (const cand of new Set([t, r])) {
      if (keyPaths.some((k) => nested(cand, k))) return deny(`${name.toLowerCase()}: the target holds or is an answer-key path or a denied folder`);
      if (name !== 'Read' && holdsEnvFile(cand)) return deny(`${name.toLowerCase()}: the search root holds an env file; search a subfolder`);
    }
  }
  return ok('read-allow-list');
}

/** A Seat Disposition heading (any level) followed by any non-blank line: the section is filled. Only the seat fills it. */
export function dispositionFilled(text: string): boolean {
  const lines = text.split(/\r?\n/);
  // CommonMark ATX heading: up to three leading spaces and optional closing hashes (counsel T5, round 2).
  const at = lines.findIndex((l) => /^[ \t]{0,3}#{1,6}[ \t]+seat disposition(?:[ \t]+#+)?[ \t]*$/i.test(l));
  return at !== -1 && lines.slice(at + 1).some((l) => l.trim() !== '');
}

/** A brief can change only while its header says exactly one `Dave-Reviewed: pending` and its Seat Disposition is empty. */
export function isEditableBrief(text: string): boolean {
  return isPending(text) && !dispositionFilled(text);
}

/**
 * A new file. A summary file holds no Dave-Reviewed line anywhere and no Seat Disposition (counsel T6). A brief says pending or
 * holds no Dave-Reviewed line, and its Seat Disposition is empty (F4 T5). A new file never says yes: the flip is an Edit of a pending brief.
 */
function newBriefOk(content: string, name: string): boolean {
  if (isSummaryName(name)) return !mentionsReviewLine(content) && !dispositionFilled(content);
  return (reviewLines(content).length === 0 || isPending(content)) && !dispositionFilled(content);
}

/** A summary file with no header. It stays editable, and no Edit may give it a Dave-Reviewed line or a disposition. */
function isHeaderlessSummary(name: string, text: string): boolean {
  return isSummaryName(name) && reviewLines(text).length === 0 && !dispositionFilled(text);
}

/**
 * The text an Edit would produce, or null when it cannot be predicted: strings missing, an empty new_string, a lone CR, old text
 * not there, or not unique without replace_all. The Edit tool reads CRLF as LF and, for an empty new_string, also removes the
 * newline after old_string (aegis 2026-12-14). The guard must check the text the tool writes, so it reads CRLF as LF and refuses
 * the other two forms; a Write of the whole file does the same job.
 */
function editResult(source: string, ti: Record<string, unknown>): string | null {
  if (typeof ti.old_string !== 'string' || typeof ti.new_string !== 'string' || ti.old_string === '' || ti.new_string === '') return null;
  // A dollar sign: if the Edit tool passes new_string to String.replace, "$`", "$'" and "$&" expand into other parts of the file and
  // could move a body line into the header. The guard cannot prove the tool does not, so it refuses one; a Write covers the case (counsel T5).
  if (ti.new_string.includes('$')) return null;
  const [text, o, n] = [source, ti.old_string, ti.new_string].map((s) => s.replace(/\r\n/g, '\n'));
  if ([text, o, n].some((s) => s.includes('\r'))) return null;
  const parts = text.split(o);
  if (parts.length === 1) return null;
  if (parts.length > 2 && ti.replace_all !== true) return null;
  return ti.replace_all === true ? parts.join(n) : `${parts[0]}${n}${parts.slice(1).join(o)}`;
}

// ---------- approval by tap (card t3-guard-send-flow, round 3; seat ruling 2026-12-15 17:10, fixed by ruling 18:07) ----------
// Dave's tap on an AskUserQuestion that names the brief is the approval. The guard reads it from the caller's own transcript: the
// harness writes the answer, and no T3 caller can write there (the shell is a closed list and Write and Edit reach the carrier folder only).
// The tap is bound to the brief name and a content id (the full sha256 of the pending text), and it is single use. A child never flips.
// What Dave reads is what gets sent (aegis P1, 2026-12-15): the guard allows an approval question only when the named pending brief on disk
// hashes to the id in the question and the question carries that brief's Summary line; a question that is open (asked, not answered) holds
// the brief text; the flip re-hashes at flip time and must equal the tapped id; the approve option is never the first one.

export const APPROVE_LABEL = 'Yes, approve this brief';
const DECLINE_LABEL = 'No, not yet';
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const TAP_PREFIX = 'Approve the T3 brief ';
const TAP_NAME_RE = /^Approve the T3 brief ([A-Za-z0-9_][A-Za-z0-9_.-]*\.md) \(content id ([0-9a-f]{64})\) /;

/**
 * The content id of a brief: the full sha256 (64 hex digits) of the text read with LF line ends. A short prefix would let an injector build
 * two briefs with the same id offline and flip the one Dave did not read (aegis closing P1, seat ruling 2026-12-15 18:23).
 */
export function briefHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

/** The one Summary: line of the brief header, or '' when the header holds none or more than one. Dave sees it in the question. */
export function briefSummary(text: string): string {
  const found = headerLines(text).filter((line) => /^summary:/i.test(line));
  return found.length === 1 ? found[0].replace(/^summary:/i, '').trim() : '';
}

/** The exact question text. The deny text of a first flip try hands it to the seat. */
export function tapQuestionText(name: string, hash: string, summary: string): string {
  return `${TAP_PREFIX}${name} (content id ${hash}) for the Program Seat? Summary line -> ${summary === '' ? '(none)' : summary} <- end. `
    + 'Your yes lets the seat change its header line to Dave-Reviewed: yes. The brief text does not change.';
}

/** The one question object the seat must ask. Any other options or text do not count as a tap. The approve option is second. */
export function tapQuestion(name: string, hash: string, summary: string): Record<string, unknown> {
  return {
    question: tapQuestionText(name, hash, summary),
    header: 'T3 brief',
    multiSelect: false,
    options: [
      { label: DECLINE_LABEL, description: 'The brief stays pending.' },
      { label: APPROVE_LABEL, description: 'The seat may now change the header line to Dave-Reviewed: yes.' },
    ],
  };
}

/** JSON text with sorted object keys, so two objects compare by content and not by key order. */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

function transcriptRoots(env: GuardEnv): string[] {
  return env.transcriptRoots ?? [nodePath.join(homedir(), '.claude-sub2', 'projects'), nodePath.join(homedir(), '.claude', 'projects')];
}
export function tapLedgerPath(env?: GuardEnv): string {
  return env?.tapLedger ?? nodePath.join(homedir(), '.claude', 'state', 't3-tap-used.jsonl');
}

/** The caller's own transcript: its path must end with <session_id>.jsonl and its real path must lie inside a transcript root. */
function ownTranscript(input: GuardInput, env: GuardEnv): string | null {
  const tp = input.transcript_path;
  const sid = input.session_id;
  if (typeof tp !== 'string' || typeof sid !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) return null;
  if (fold(nodePath.basename(tp)) !== fold(`${sid}.jsonl`)) return null;
  const r = real(tp);
  if (!r) return null;
  const inside = transcriptRoots(env).some((root) => {
    const rr = real(root);
    if (!rr) return false;
    const rel = nodePath.relative(rr, r);
    return rel !== '' && !rel.startsWith('..') && !nodePath.isAbsolute(rel);
  });
  return inside ? r : null;
}

/** The ids in the used-tap list. A missing list is empty. Any other read error is null: the caller fails closed (critic 3, 2026-12-15). */
function usedTapIds(env: GuardEnv): Set<string> | null {
  const used = new Set<string>();
  let text = '';
  try { text = readFileSync(tapLedgerPath(env), 'utf8'); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? used : null; }
  for (const line of text.split('\n')) {
    try { const id = (JSON.parse(line) as { tool_use_id?: unknown }).tool_use_id; if (typeof id === 'string') used.add(id); } catch { /* skip */ }
  }
  return used;
}

function resultText(block: Record<string, unknown>): string {
  const c = block.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (isRecord(p) && typeof p.text === 'string' ? p.text : '')).join('');
  return '';
}

interface TapScan {
  /** The id of an unused AskUserQuestion that asked exactly this brief question and that Dave answered with the approve label, or null. */
  approved: string | null;
  /** True when such a question was asked and has no answer yet. */
  open: boolean;
  /** True when the used-tap list could not be read. */
  ledgerBad: boolean;
}

/** Reads the caller's own transcript for the canonical question of this brief. Null when there is no readable transcript of the caller. */
function scanTap(input: GuardInput, env: GuardEnv, name: string, hash: string, summary: string): TapScan | null {
  const tp = ownTranscript(input, env);
  if (!tp) return null;
  let text: string;
  try {
    if (statSync(tp).size > MAX_TRANSCRIPT_BYTES) return null;
    text = readFileSync(tp, 'utf8');
  } catch { return null; }
  const q = tapQuestion(name, hash, summary);
  const qText = String(q.question);
  const want = canon([q]);
  const asked = new Set<string>();
  const lines = text.split('\n');
  for (const line of lines) {
    if (!line.includes(hash) || !line.includes('"AskUserQuestion"')) continue;
    let o: unknown;
    try { o = JSON.parse(line); } catch { continue; }
    const content = isRecord(o) && isRecord(o.message) ? o.message.content : null;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (isRecord(b) && b.type === 'tool_use' && b.name === 'AskUserQuestion' && typeof b.id === 'string' && isRecord(b.input) && canon(b.input.questions) === want) asked.add(b.id);
    }
  }
  if (asked.size === 0) return { approved: null, open: false, ledgerBad: false };
  const used = usedTapIds(env);
  const prefix = `Your questions have been answered: "${qText}"="${APPROVE_LABEL}"`;
  const answered = new Set<string>();
  let approved: string | null = null;
  for (const line of lines) {
    if (!line.includes('"tool_result"')) continue;
    let o: unknown;
    try { o = JSON.parse(line); } catch { continue; }
    if (!isRecord(o) || !isRecord(o.message) || !Array.isArray(o.message.content)) continue;
    for (const b of o.message.content) {
      if (!isRecord(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string' || !asked.has(b.tool_use_id)) continue;
      answered.add(b.tool_use_id);
      if (approved !== null || used === null || used.has(b.tool_use_id)) continue;
      const answers = isRecord(o.toolUseResult) && isRecord(o.toolUseResult.answers) ? o.toolUseResult.answers : null;
      const viaField = answers !== null && answers[qText] === APPROVE_LABEL;
      if (viaField || resultText(b).startsWith(prefix)) approved = b.tool_use_id;
    }
  }
  return { approved, open: [...asked].some((id) => !answered.has(id)), ledgerBad: used === null };
}

/** The pending brief that a tap question names, read from the carrier folder: its text, or the reason it cannot be used. */
function pendingBriefOnDisk(name: string, env: GuardEnv): { text: string } | { why: string } {
  if (isSummaryName(name)) return { why: 'a summary file, which is never a brief' };
  const realPrimary = real(env.primary);
  const advReal = realPrimary ? real(nodePath.join(realPrimary, '.claudedocs', 'adversarial')) : null;
  if (!advReal) return { why: 'a carrier folder that is missing' };
  const target = nodePath.join(advReal, name);
  try { if (lstatSync(target).isSymbolicLink()) return { why: 'a link' }; } catch { return { why: 'a brief that does not exist' }; }
  const tr = real(target);
  if (!tr || !sameDir(nodePath.dirname(tr), advReal)) return { why: 'a file outside the carrier folder' };
  // NTFS folds case: the question must name the file as it is spelled on disk, or the open-question lock would not find it.
  if (nodePath.basename(tr) !== name) return { why: 'a name in another spelling than the file on disk' };
  let text: string;
  try { text = readFileSync(tr, 'utf8'); } catch { return { why: 'a brief that cannot be read' }; }
  return isEditableBrief(text) ? { text } : { why: 'a brief that is not pending with an empty Seat Disposition' };
}

/** True when `after` differs from `before` in nothing but the one header line that changed from pending to yes. */
function onlyReviewLineChanged(before: string, after: string): boolean {
  const a = before.replace(/\r\n/g, '\n').split('\n');
  const b = after.replace(/\r\n/g, '\n').split('\n');
  if (a.length !== b.length) return false;
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!/^Dave-Reviewed: pending[ \t]*$/.test(a[i]) || !/^Dave-Reviewed: yes[ \t]*$/.test(b[i])) return false;
    changed++;
  }
  return changed === 1;
}

/** The exact AskUserQuestion input for a brief, as the seat must pass it. The option descriptions are part of the match. */
function tapInputJson(name: string, text: string): string {
  return JSON.stringify({ questions: [tapQuestion(name, briefHash(text), briefSummary(text))] });
}

function flipDecision(name1: string, text: string, after: string, tool: string, input: GuardInput, env: GuardEnv): Decision {
  if (isChild(input)) return deny(`${tool}: a child call may not approve a brief`);
  if (!onlyReviewLineChanged(text, after)) return deny(`${tool}: a flip to yes may change the Dave-Reviewed line only, and nothing else in the brief`);
  // The id is the hash of the text on disk NOW, so a tap for other text never counts (the flip re-hashes at flip time).
  const hash = briefHash(text);
  const scan = scanTap(input, env, name1, hash, briefSummary(text));
  if (scan?.ledgerBad) return deny(`${tool}: the used-tap list cannot be read, so no tap can be checked; tell Dave`);
  if (!scan?.approved) {
    return deny(`${tool}: the flip to yes needs Dave's tap on record in your transcript. Ask Dave with AskUserQuestion, one call, with exactly this input: ${tapInputJson(name1, text)} `
      + `Then repeat this ${tool.toLowerCase()} once. If Dave already tapped, repeat it once more: the transcript may lag a moment. A tap is used once and covers this text only`);
  }
  return { allow: true, reason: 'seat-flips-pending-to-yes-after-tap', tapId: scan.approved, tapBrief: name1, tapHash: hash };
}

function askDecision(input: GuardInput, env: GuardEnv): Decision {
  if (isChild(input)) return deny('AskUserQuestion: a child call may not ask Dave; only the seat does');
  const ti = input.tool_input as Record<string, unknown>;
  if (otherKey(ti, ['questions'])) return deny('AskUserQuestion: a field outside the closed list');
  const qs = ti.questions;
  if (!Array.isArray(qs) || qs.length < 1 || qs.length > 4 || !qs.every((q) => isRecord(q) && typeof q.question === 'string')) {
    return deny('AskUserQuestion: questions is a list of one to four questions, each with a question text');
  }
  const text = JSON.stringify(qs);
  if (text.length > 8000) return deny('AskUserQuestion: the questions are too long');
  if (namesAnswerKey(text)) return deny('AskUserQuestion: the text names an answer-key path');
  // An approval question is allowed only for the pending brief on disk, with its own content id and Summary line (aegis P1).
  for (const q of qs as Array<Record<string, unknown>>) {
    const qText = String(q.question);
    if (!qText.startsWith(TAP_PREFIX)) continue;
    const m = TAP_NAME_RE.exec(qText);
    if (!m) return deny('AskUserQuestion: an approval question must name a flat .md brief and its content id');
    if (qs.length !== 1) return deny('AskUserQuestion: ask the approval question alone, as the only question');
    const brief = pendingBriefOnDisk(m[1], env);
    if ('why' in brief) return deny(`AskUserQuestion: the approval question names ${brief.why}`);
    if (canon(q) !== canon(tapQuestion(m[1], briefHash(brief.text), briefSummary(brief.text)))) {
      return deny(`AskUserQuestion: the approval question must match the pending brief on disk: its content id, its Summary line and the canonical options. Ask exactly this input: ${tapInputJson(m[1], brief.text)}`);
    }
  }
  return ok('ask-dave');
}

function sendToUserDecision(input: GuardInput): Decision {
  if (isChild(input)) return deny('send_to_user: a child call may not message Dave; only the seat does');
  const text = JSON.stringify(input.tool_input);
  if (text.length > 8000) return deny('send_to_user: the message is too long');
  return namesAnswerKey(text) ? deny('send_to_user: the text names an answer-key path') : ok('send-to-user');
}

function writeDecision(name: string, input: GuardInput, env: GuardEnv): Decision {
  const ti = input.tool_input as Record<string, unknown>;
  const file = ti.file_path;
  if (typeof file !== 'string' || file === '') return deny('write: no file_path');
  if (file.split(/[\\/]/).includes('..')) return deny('write: no .. segment');
  const needsCwd = !nodePath.isAbsolute(file);
  if (needsCwd && (typeof input.cwd !== 'string' || !nodePath.isAbsolute(input.cwd))) return deny('write: relative path with no cwd');
  const base = needsCwd ? (input.cwd as string) : '';
  const target = nodePath.resolve(base, file);
  const name1 = nodePath.basename(target);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*\.md$/.test(name1) || hasBannedSegment(name1)) return deny('write: only flat .md files');
  // The DM summary line is read from this file at send time, so a child never writes one (counsel E1, 2026-12-15).
  if (isChild(input) && isSummaryName(name1)) return deny('write: a child call may not write a summary file');
  const realPrimary = real(env.primary);
  const advReal = realPrimary ? real(nodePath.join(realPrimary, '.claudedocs', 'adversarial')) : null;
  if (!advReal) return deny('write: the carrier folder is missing');
  const parentReal = real(nodePath.dirname(target));
  if (!parentReal || !sameDir(parentReal, advReal)) return deny('write: the file is not directly inside the carrier folder');
  let exists = true;
  try { if (lstatSync(target).isSymbolicLink()) return deny('write: the target is a link'); } catch { exists = false; }
  if (!exists) {
    if (name === 'Edit') return deny('edit: the file does not exist');
    const content = ti.content;
    if (typeof content !== 'string') return deny('write: no content text');
    return newBriefOk(content, name1) ? ok('write-new-brief') : deny('write: a new brief holds no header review line or exactly Dave-Reviewed: pending, a new summary file holds no review line, and neither holds a filled Seat Disposition; the flip to yes is a change of a pending brief, after Dave\'s tap');
  }
  const targetReal = real(target);
  if (!targetReal || !sameDir(nodePath.dirname(targetReal), advReal)) return deny('write: the real path is outside the carrier folder');
  // The name as spelled on disk (NTFS folds case): the tap question and the open-question lock use it, not the spelling in the call.
  const diskName = nodePath.basename(targetReal);
  let text: string;
  try { text = readFileSync(targetReal, 'utf8'); } catch { return deny('write: the file cannot be read'); }
  const summary = isHeaderlessSummary(name1, text);
  // A file named *-summary is never a brief, even when its header says pending (counsel T4, round 2): only a headerless one changes.
  if (isSummaryName(name1) && !summary) return deny('write: a summary file is never a brief; it may hold no Dave-Reviewed line and no Seat Disposition');
  if (!summary && !isEditableBrief(text)) {
    if (dispositionFilled(text)) return deny('write: the Seat Disposition is filled');
    if (reviewLines(text).length === 0) return deny('write: no header block holds a Dave-Reviewed line, and only a -summary.md or -summaryN.md file can change without one');
    return deny('write: the header is not Dave-Reviewed: pending');
  }
  if (name === 'Edit' && typeof ti.new_string === 'string' && ti.new_string.includes('$')) {
    return deny('edit: new_string holds a dollar sign (the Edit tool may expand "$`", "$\'" and "$&" into other parts of the file); write the whole file with Write');
  }
  const after = name === 'Write' ? (typeof ti.content === 'string' ? ti.content : null) : editResult(text, ti);
  if (after === null) {
    return deny(`${name.toLowerCase()}: the new text cannot be computed (strings missing, not found or not unique, an empty new_string or a lone CR); write the whole file with Write`);
  }
  if (summary) {
    return !mentionsReviewLine(after) && !dispositionFilled(after)
      ? ok('write-summary') : deny(`${name.toLowerCase()}: a summary file holds no Dave-Reviewed line and no Seat Disposition`);
  }
  if (isEditableBrief(after)) {
    // A tap question for this text that Dave has not answered holds the text for every caller: nobody swaps what he is reading
    // under it (aegis P1; a background child, aegis P2 2026-12-22).
    const scan = scanTap(input, env, diskName, briefHash(text), briefSummary(text));
    if (scan?.open) {
      return deny(`${name.toLowerCase()}: a tap question for this text is open; wait for Dave's answer before you change the brief`);
    }
    // A child payload may name another transcript than the seat's, so no readable one is no proof that nothing is open. The seat
    // passes here: its flip is denied without a transcript.
    if (!scan && isChild(input)) {
      return deny(`${name.toLowerCase()}: a child call may not change a pending brief when the guard cannot read the transcript for an open tap question; the seat makes this change`);
    }
    return ok('write-pending-brief');
  }
  // Approval by tap (seat ruling 2026-12-15 17:10): the seat flips pending to yes only with Dave's tap on record. A child never does.
  if (isApproved(after) && !dispositionFilled(after)) return flipDecision(diskName, text, after, name, input, env);
  return deny(`${name.toLowerCase()}: the new text must keep one header line Dave-Reviewed: pending (the seat may change it to yes, a child may not) and an empty Seat Disposition`);
}

// ---------- delegation ----------

const KEY_TEXTS = [...ANSWER_KEY_PATHS, '2026-11-01-pr-review-dataset.json'].map((s) => s.toLowerCase());
/** True when the text names an answer-key path or the dataset file, with either slash, doubled or dot segments, and in any case. */
function namesAnswerKey(text: string): boolean {
  const flat = text.toLowerCase().replace(/[\\/]+/g, '/').replace(/\/(\.\/)+/g, '/');
  return KEY_TEXTS.some((k) => flat.includes(k));
}

const otherKey = (ti: Record<string, unknown>, keys: string[]): boolean => Object.keys(ti).some((k) => !keys.includes(k));
const optionalText = (v: unknown): boolean => v === undefined || typeof v === 'string';

function agentDecision(ti: Record<string, unknown>): Decision {
  if (otherKey(ti, AGENT_KEYS)) return deny('agent: a field outside the closed list (isolation is never allowed)');
  const { prompt, description, name, model, subagent_type: type, run_in_background: background } = ti;
  if (typeof prompt !== 'string' || !optionalText(description) || !optionalText(name)) return deny('agent: the prompt, description or name is not text');
  if (background !== undefined && typeof background !== 'boolean') return deny('agent: run_in_background is not true or false');
  if (model !== undefined && !(typeof model === 'string' && MODELS.has(model))) return deny('agent: the model is opus, fable or sonnet');
  if (type !== undefined && !(typeof type === 'string' && AGENT_TYPES.has(type))) return deny('agent: the agent type is not on the list');
  if (namesAnswerKey(prompt) || namesAnswerKey(String(description ?? ''))) return deny('agent: the text names an answer-key path');
  return ok('agent');
}

function skillDecision(ti: Record<string, unknown>): Decision {
  if (otherKey(ti, SKILL_KEYS)) return deny('skill: a field outside the closed list');
  if (typeof ti.skill !== 'string' || !SKILL_NAMES.has(ti.skill)) return deny('skill: the name is not on the list');
  if (!optionalText(ti.args)) return deny('skill: args is not text');
  if (String(ti.args ?? '').includes('`')) return deny('skill: args holds a backtick (command syntax)');
  return namesAnswerKey(String(ti.args ?? '')) ? deny('skill: args names an answer-key path') : ok('skill');
}

// ---------- entry ----------

/** Pure decision. Never throws: any error is a deny. */
export function decide(input: GuardInput, env: GuardEnv): Decision {
  try {
    if (!isRecord(input)) return deny('payload is not an object');
    const name = input.tool_name;
    if (typeof name !== 'string' || name === '') return deny('no tool name');
    if (!isRecord(input.tool_input)) return deny('no tool input');
    if (typeof env?.primary !== 'string' || env.primary === '') return deny('the primary checkout is unknown');
    switch (name) {
      case 'ToolSearch':
        return ok('tool-search'); // it only loads a tool schema; the loaded tool is guarded when it is called (Dave's tap, seat word 2026-12-05)
      case 'Bash':
      case 'PowerShell':
        return shellDecision(input, env);
      case 'Read':
      case 'Glob':
      case 'Grep':
        return readDecision(name, input, env);
      case 'Write':
      case 'Edit':
        return writeDecision(name, input, env);
      case 'Agent':
        return agentDecision(input.tool_input);
      case 'Skill':
        return skillDecision(input.tool_input);
      case 'AskUserQuestion':
        return askDecision(input, env);
      case 'mcp__t3-code__send_to_user':
        return sendToUserDecision(input);
      default:
        return MCP_ALLOW.has(name) ? ok('mcp-read-only') : deny(`tool not on the list: ${name.slice(0, 60)}`);
    }
  } catch (e) {
    return deny(`guard error: ${(e as Error).message.slice(0, 80)}`);
  }
}

/**
 * Round 3 probe (card t3-guard-send-flow): which keys does a T3 payload carry? Key NAMES only, never a value.
 * The one derived fact is whether transcript_path ends with <session_id>.jsonl, so the next build can trust that shape.
 */
export function payloadKeyNames(input: unknown): { keys: string[]; transcriptShape: boolean } {
  if (!isRecord(input)) return { keys: [], transcriptShape: false };
  const tp = input.transcript_path;
  const sid = input.session_id;
  const transcriptShape = typeof tp === 'string' && typeof sid === 'string' && sid !== '' && /[\\/]/.test(tp) && tp.endsWith(`${sid}.jsonl`);
  return { keys: Object.keys(input).sort(), transcriptShape };
}

function logPayloadKeys(input: unknown, decision: 'allow' | 'deny'): void {
  const shape = payloadKeyNames(input);
  const tool = isRecord(input) && typeof input.tool_name === 'string' ? input.tool_name.slice(0, 80) : '';
  const dir = nodePath.join(homedir(), '.claude', 'logs');
  mkdirSync(dir, { recursive: true });
  appendFileSync(nodePath.join(dir, 't3-payload-keys.jsonl'), JSON.stringify({ ts: new Date().toISOString(), hook: HOOK, tool, decision, ...shape }) + '\n');
}

function denyOutput(reason: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `t3-advisory-guard: ${reason}. The T3 seat is read-only; it writes briefs to .claudedocs/adversarial/ and sends them with t3-to-seat.mjs.`,
    },
  });
}

function main(): void {
  let input: GuardInput;
  try {
    input = JSON.parse(readFileSync(0, 'utf8')) as GuardInput;
  } catch {
    console.log(denyOutput('unreadable payload'));
    return;
  }
  const gEnv: GuardEnv = { primary: nodePath.join(homedir(), 'continuous-claude') };
  const d = decide(input, gEnv);
  try { logPayloadKeys(input, d.allow ? 'allow' : 'deny'); } catch { /* the log never blocks */ }
  if (!d.allow) {
    try { logGuardDecision(HOOK, input as never, 'deny', d.reason); } catch { /* the log never blocks */ }
    console.log(denyOutput(d.reason));
    return;
  }
  if (d.tapId) {
    // The tap is recorded as used BEFORE the allow is printed. If the record cannot be written, the flip is denied (fail closed).
    try {
      const ledger = tapLedgerPath(gEnv);
      mkdirSync(nodePath.dirname(ledger), { recursive: true });
      appendFileSync(ledger, JSON.stringify({ tool_use_id: d.tapId, brief: d.tapBrief ?? '', hash: d.tapHash ?? '', at: new Date().toISOString() }) + '\n');
    } catch {
      console.log(denyOutput('the tap could not be recorded as used'));
      return;
    }
  }
  try { logGuardDecision(HOOK, input as never, 'allow', d.reason); } catch { /* the log never blocks */ }
  console.log('{}');
}

function isDirectRun(): boolean {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  try {
    main();
  } catch (e) {
    try { logGuardError(HOOK, e); } catch { /* ignore */ }
    console.log(denyOutput('guard error'));
  }
}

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
 *   git (log|diff|show|rev-parse)   closed flags: -n N, -U N, --oneline, --stat, --name-only, --name-status, --no-patch, --;
 *                                   then ref and path tokens that do not start with a dash. No --output, --ext-diff, --textconv, --no-index, -c.
 *   node <lane.mjs> board|whoami|peers|inbox   the verb right after the pinned path; inbox only with one standalone --peek or --id N; --as t3-advisor last.
 *   node scripts/coordination/t3-to-seat.mjs   --kind K --file P --summary-file P, P flat .md in .claudedocs/adversarial/, real paths contained,
 *                                   the cwd real path equal to the primary checkout.
 *   rg is not a row: the Grep tool covers search.
 * Tools: Read, Glob, Grep (no review-eval, holdout, gold or secret path segment), Write and Edit (flat .md files in
 *   <primary>/.claudedocs/adversarial/ only, real paths, and only while the file header says Dave-Reviewed: pending and its Seat Disposition is empty),
 *   and an exact list of read-only MCP tool names. No wildcard. Every other tool name is denied.
 *
 * The hook prints a deny and prints {} for an allow (the normal permission flow still decides). An unreadable payload is a deny.
 * Known limits (see the PR body): the agent can still flip its own header from pending to yes before the freeze, so Dave-Reviewed
 * stays a procedural gate; delegate_task is denied, so panels run from the Terminal seat.
 */
import { lstatSync, readFileSync, realpathSync, statSync } from 'fs';
import * as nodePath from 'path';
import { homedir } from 'os';
import { fileURLToPath } from 'url';
import { logGuardDecision, logGuardError } from './shared/guard-log.js';

export interface GuardInput {
  tool_name?: unknown;
  tool_input?: unknown;
  cwd?: unknown;
  session_id?: unknown;
}
export interface GuardEnv { primary: string }
export interface Decision { allow: boolean; reason: string }

const HOOK = 't3-advisory-guard';
const LANE_SCRIPT = 'C:/Users/dkhay/.claude/scripts/lane.mjs';
const SEAT_SCRIPT = 'scripts/coordination/t3-to-seat.mjs';
const AS = '--as t3-advisor';
const MAX_COMMAND = 600;
const MAX_TOKENS = 16;

/** Read-only MCP tools, by exact name. preview_*, Notion, playwright and context7 names join this list from the live sub2 trace row. */
const MCP_ALLOW = new Set([
  'mcp__t3-code__pull_request_read',
  'mcp__t3-code__pull_request_list',
  'mcp__t3-code__ci_logs',
  'mcp__t3-code__html_preview',
  'mcp__t3-code__html_render',
  'mcp__t3-code__task_status',
  'mcp__t3-code__orchestrator_capabilities',
]);

/** Path segments no read tool may touch: the answer-key folders (M4.13) and secret stores. */
const BANNED_SEGMENTS = new Set(['review-eval', 'holdout', 'gold', '.ssh', '.aws', '.gnupg', '.credentials.json', '.env']);

const deny = (reason: string): Decision => ({ allow: false, reason });
const ok = (reason: string): Decision => ({ allow: true, reason });

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** True when a segment of the path names a banned folder or file (case-insensitive; the last extension is dropped; glob marks split). */
export function hasBannedSegment(text: string): boolean {
  for (const raw of text.split(/[\\/{},*?[\]]+/)) {
    const seg = raw.toLowerCase();
    if (!seg) continue;
    if (BANNED_SEGMENTS.has(seg)) return true;
    if (seg.startsWith('.env.')) return true;
    const dot = seg.lastIndexOf('.');
    if (dot > 0 && BANNED_SEGMENTS.has(seg.slice(0, dot))) return true;
  }
  return false;
}

// ---------- shell ----------

const SAFE_CHARS = /^[A-Za-z0-9 _./:@^~=-]+$/;
const GIT_SUBS = new Set(['log', 'diff', 'show', 'rev-parse']);
const GIT_FLAGS = new Set(['--oneline', '--stat', '--name-only', '--name-status', '--no-patch']);
const SLUG = '[a-z0-9][a-z0-9-]{0,40}';
const LANE_ROWS = [
  new RegExp(`^(board|whoami)( --json)?( --project ${SLUG})? ${AS}$`),
  new RegExp(`^peers( --json)?( --all)?( --project ${SLUG})? ${AS}$`),
  new RegExp(`^inbox (--peek|--id [0-9]{1,12}) ${AS}$`),
];
const CARRIER = '\\.claudedocs/adversarial/[A-Za-z0-9_][A-Za-z0-9_.-]*\\.md';
const SEAT_ROW = new RegExp(
  `^--kind (premortem|redteam|plan) --file (${CARRIER}) --summary-file (${CARRIER})`
  + '( --sha [0-9a-fA-F]{7,40})?( --lane [a-z0-9][a-z0-9-]{0,80})?( --dry-run)?$',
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
  if (!GIT_SUBS.has(sub)) return deny('git: only log, diff, show and rev-parse, with no flag before the subcommand');
  let afterDashes = false;
  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i];
    if (afterDashes) {
      if (!refTokenOk(t)) return deny('git: a path after -- must not start with a dash, be absolute or hold ..');
      continue;
    }
    if (t === '--') { afterDashes = true; continue; }
    if (sub !== 'rev-parse' && (t === '-n' || t === '-U')) {
      if (!/^[0-9]{1,4}$/.test(tokens[i + 1] ?? '')) return deny(`git: ${t} needs a number`);
      i++;
      continue;
    }
    if (sub !== 'rev-parse' && GIT_FLAGS.has(t)) continue;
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
  if (!m) return deny('t3-to-seat.mjs: closed shape --kind --file --summary-file only');
  const [, , file, summaryFile] = m;
  if (file.includes('..') || summaryFile.includes('..')) return deny('t3-to-seat.mjs: no .. in a carrier path');
  if (typeof input.cwd !== 'string' || !nodePath.isAbsolute(input.cwd)) return deny('t3-to-seat.mjs: the cwd is missing');
  const realCwd = real(input.cwd);
  const realPrimary = real(env.primary);
  if (!realCwd || !realPrimary || !sameDir(realCwd, realPrimary) || !sameDir(realCwd, nodePath.resolve(input.cwd))) {
    return deny('t3-to-seat.mjs: the cwd real path must be the primary checkout');
  }
  const advReal = real(nodePath.join(realPrimary, '.claudedocs', 'adversarial'));
  if (!advReal) return deny('t3-to-seat.mjs: the carrier folder is missing');
  if (!carrierFileOk(file, input.cwd, advReal) || !carrierFileOk(summaryFile, input.cwd, advReal)) {
    return deny('t3-to-seat.mjs: --file and --summary-file must be real files inside the carrier folder');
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
  const tokens = command.split(' ');
  if (tokens.length > MAX_TOKENS) return deny('shell: too many tokens');
  if (tokens[0] === 'git') return gitRow(tokens);
  if (tokens[0] === 'node' && tokens[1] === LANE_SCRIPT) return laneRow(tokens.slice(2));
  if (tokens[0] === 'node' && tokens[1] === SEAT_SCRIPT) return seatRow(tokens.slice(2), input, env);
  return deny('shell: no row for this command');
}

// ---------- file tools ----------

function readOnlyPathDecision(ti: Record<string, unknown>, keys: string[]): Decision {
  for (const k of keys) {
    const v = ti[k];
    if (v === undefined) continue;
    if (typeof v !== 'string') return deny(`${k} is not text`);
    if (hasBannedSegment(v)) return deny('path holds a banned segment');
  }
  return ok('read-only-tool');
}

/** The header is the lines above the first blank line. */
function headerLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const end = lines.findIndex((l) => l.trim() === '');
  return end === -1 ? lines : lines.slice(0, end);
}

/** A brief can change only while its header says exactly one `Dave-Reviewed: pending` and its Seat Disposition is empty. */
export function isEditableBrief(text: string): boolean {
  const flags = headerLines(text).filter((l) => /^dave-reviewed\b/i.test(l));
  if (flags.length !== 1 || !/^Dave-Reviewed: pending[ \t]*$/.test(flags[0])) return false;
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s+seat disposition\s*$/i.test(l));
  return at === -1 || lines.slice(at + 1).every((l) => l.trim() === '');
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
  const realPrimary = real(env.primary);
  const advReal = realPrimary ? real(nodePath.join(realPrimary, '.claudedocs', 'adversarial')) : null;
  if (!advReal) return deny('write: the carrier folder is missing');
  const parentReal = real(nodePath.dirname(target));
  if (!parentReal || !sameDir(parentReal, advReal)) return deny('write: the file is not directly inside the carrier folder');
  let exists = true;
  try { if (lstatSync(target).isSymbolicLink()) return deny('write: the target is a link'); } catch { exists = false; }
  if (!exists) return name === 'Edit' ? deny('edit: the file does not exist') : ok('write-new-brief');
  const targetReal = real(target);
  if (!targetReal || !sameDir(nodePath.dirname(targetReal), advReal)) return deny('write: the real path is outside the carrier folder');
  let text: string;
  try { text = readFileSync(targetReal, 'utf8'); } catch { return deny('write: the file cannot be read'); }
  return isEditableBrief(text) ? ok('write-pending-brief') : deny('write: the brief is no longer pending (reviewed or ruled)');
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
    const ti = input.tool_input;
    switch (name) {
      case 'Bash':
      case 'PowerShell':
        return shellDecision(input, env);
      case 'Read':
        return readOnlyPathDecision(ti, ['file_path']);
      case 'Glob':
        return readOnlyPathDecision(ti, ['pattern', 'path']);
      case 'Grep':
        return readOnlyPathDecision(ti, ['path', 'glob']);
      case 'Write':
      case 'Edit':
        return writeDecision(name, input, env);
      default:
        return MCP_ALLOW.has(name) ? ok('mcp-read-only') : deny(`tool not on the list: ${name.slice(0, 60)}`);
    }
  } catch (e) {
    return deny(`guard error: ${(e as Error).message.slice(0, 80)}`);
  }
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
  const d = decide(input, { primary: nodePath.join(homedir(), 'continuous-claude') });
  if (!d.allow) {
    try { logGuardDecision(HOOK, input as never, 'deny', d.reason); } catch { /* the log never blocks */ }
    console.log(denyOutput(d.reason));
    return;
  }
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

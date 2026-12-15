#!/usr/bin/env node
/**
 * rule-router -- PreToolUse hook (matcher: Bash|PowerShell|Task|Agent|Skill|mcp__Neon__.*|mcp__linear__.*|mcp__claude_ai_Linear__.*|mcp__sentry__.*|mcp__playwright__.*|mcp__claude-in-chrome__.*|WebFetch|WebSearch).
 *
 * Loads a tool-specific rule at the moment it applies, instead of keeping it in every session's
 * always-loaded context (phase 2 of docs/self-improvement/proposals/2026-09-24-context-loading.md).
 * The rules live in ~/.claude/rules-ondemand/ with a manifest.json that says which tool call
 * loads which rule. The always-loaded index is rules/on-demand-rules.md.
 *
 * Per matched rule, once per session (and per subagent):
 *   - mode 'deny-first': refuse the call, with the rule text as the reason. The model re-plans
 *     with the rule in view and re-issues the call if it still fits. Used for rules that must
 *     change the DECISION (confirm-first runs of Grok and of CMA, commit and PR text), because
 *     context injected at PreToolUse arrives after the command was already chosen.
 *     The block happens once per SESSION. A subagent is a fresh context and still needs the rule
 *     text, but once the session has had the block, a subagent gets the rule as additionalContext
 *     instead of a second block (about 302 of 339 denies were such repeats). The main thread
 *     always keeps its own block-once. A gate rule (manifest `"subagent": "block"`: the grok gate and the cma gate,
 *     kie-spend, browser-deprecated) is exempt: each fresh subagent is blocked once for it.
 *   - mode 'inject': add the rule text as additionalContext and let the call run.
 *
 * Also registered on SessionStart (matcher compact|clear): it removes the main agent's markers so
 * every rule fires again once the summary has dropped its text (logged as kind 'rearm').
 *
 * Every fire is appended to ~/.claude/logs/rule-router.jsonl, so false fires can be audited.
 * Fails open: any error emits "continue" and the call runs.
 */

import { readFileSync, readdirSync, appendFileSync, mkdirSync, openSync, closeSync, unlinkSync, writeFileSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join, dirname } from 'path';
import { outputContinue, outputDeny } from './shared/output.js';
import { logGuardDecision, logGuardError } from './shared/guard-log.js';
import { stripQuotedStrings, parseExecutable, extractShellWrapperPayloads } from './shared/destructive-classifier.js';
import { answerLate, decideInTime } from './shared/guard-deadline.js';

export interface RuleEntry {
  id: string;
  files: string[];
  mode: 'deny-first' | 'inject';
  /** 'block': a gate (spend, confirm-first). Every fresh subagent is blocked once, never downgraded to an inject. */
  subagent?: 'block';
  command?: string[];
  segment?: string[];
  /**
   * 'skip': this rule's `segment` tests do not run on a segment that starts with `node <path>lane.mjs`. The `segment`
   * regexes keep quotes, so a lane note that NAMES a script (`lane.mjs note x "... pre-pr.mjs"`) fired the rule.
   * Opt-in, never the default: a rule with no key fires on a lane segment, so a new deny-first rule cannot go quiet
   * unseen. Never honoured for `subagent: "block"` rules. Set only on pr-review-loop and coderabbit-cli.
   */
  laneSegment?: 'skip';
  agent?: string[];
  skill?: string[];
  tools?: string[];
}

export interface Manifest { rules: RuleEntry[] }

export interface HookInput {
  session_id?: string;
  agent_id?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  hook_event_name?: string;
  source?: string;
}

/** SessionStart sources after which the main context no longer holds the rule texts it was shown. */
const REARM_SOURCES = new Set(['compact', 'clear']);

const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);
const AGENT_TOOLS = new Set(['Task', 'Agent']);

export function rulesDir(): string {
  return process.env.CLAUDE_RULES_ONDEMAND_DIR || join(homedir(), '.claude', 'rules-ondemand');
}

/**
 * Split a command at separators OUTSIDE quotes (`;`, `|`, `&`, newline, so also `&&` and `||`).
 * Quotes are kept, so a quoted path stays visible to `segment` matchers, while a separator inside
 * a quoted string never starts a segment.
 */
export function splitUnquoted(command: string, tool: string): string[] {
  const escape = tool === 'PowerShell' ? '`' : '\\';
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      cur += c;
      if (c === escape && quote === '"' && i + 1 < command.length) cur += command[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === escape && i + 1 < command.length) { cur += c + command[++i]; continue; }
    // A `#` that starts a word begins a comment (Bash and PowerShell): nothing up to the newline
    // runs, so it must not become a segment. A `#` inside a word (a URL fragment) is not a comment.
    if (c === '#' && (cur === '' || /\s$/.test(cur))) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (c === ';' || c === '|' || c === '&' || c === '\n') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

/** Drop what runs a command without being it: leading `&`, `cmd /c`, `env -u X`, `VAR=x`, `sudo`, `npx`. */
function stripLeaders(segment: string): string {
  let s = segment.trim();
  let prev;
  do {
    prev = s;
    s = s
      .replace(/^&\s*/, '')
      .replace(/^cmd(\.exe)?\s+\/[cC]\s+/, '')
      .replace(/^env(\s+-u\s+\S+|\s+-i)*\s+/, '')
      .replace(/^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/, '')
      .replace(/^(sudo|time|npx(\s+-y)?)\s+/, '')
      .trim();
  } while (s !== prev);
  return s;
}

/**
 * The executed segments of a command, quotes kept. Also the segments of what the command runs
 * INSIDE itself: command substitutions (`$(...)`, backticks outside single quotes) and shell-wrapper
 * payloads (`bash -c "..."`, `powershell -Command "..."`), so a paid call cannot hide in them.
 * Uses the destructive guard's parsers; depth-bounded; a parser error only drops the nested part.
 */
export function quotedSegments(command: string, tool: string, depth = 0): string[] {
  const top = splitUnquoted(command, tool).map(stripLeaders).filter(Boolean);
  if (depth >= 3) return top;
  let nested: string[] = [];
  try {
    nested = [...parseExecutable(command).substitutions, ...extractShellWrapperPayloads(command)];
  } catch { /* keep the top-level segments */ }
  return [...top, ...nested.flatMap((n) => quotedSegments(n, tool, depth + 1))];
}

/** The executed segments of a command with quoted strings removed. */
export function commandSegments(command: string, tool: string): string[] {
  return quotedSegments(command, tool).map((s) => stripLeaders(stripQuotedStrings(s, tool))).filter(Boolean);
}

const test = (patterns: string[] | undefined, value: string): boolean =>
  !!patterns && patterns.some((p) => new RegExp(p).test(value));

/**
 * A segment whose first executed word is `node` and whose script is lane.mjs (a bare, a path or a quoted path, with
 * node flags allowed). Anchored at the segment head: it reads no quoted text, so a note cannot make a segment a lane
 * segment. A segment that follows `;`, `|` or `&` is a separate segment and is judged on its own head.
 */
const LANE_SEGMENT = /^node(?:\.exe)?(?:\s+-[\w-]+(?:=\S+)?)*\s+(?:"[^"]*[\\/]lane\.mjs"|'[^']*[\\/]lane\.mjs'|(?:[^\s"']*[\\/])?lane\.mjs)(?:\s|$)/;
export const isLaneSegment = (segment: string): boolean => LANE_SEGMENT.test(segment);

/** The `segment` tests of a rule on one segment. An opted-in rule skips a lane segment; a gate rule never does. */
function segmentHit(r: RuleEntry, seg: string): boolean {
  if (r.laneSegment === 'skip' && r.subagent !== 'block' && isLaneSegment(seg)) return false;
  return test(r.segment, seg);
}

/**
 * The manifest entries this tool call matches, in manifest order. `command` regexes see each
 * segment without its quoted strings; `segment` regexes see it with quotes kept (for a quoted
 * script path). Both are anchored to an EXECUTED segment, never to text an `echo` prints: a
 * mention must not claim a once-per-session rule before the real call.
 */
export function matchRules(input: HookInput, manifest: Manifest): RuleEntry[] {
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};
  return manifest.rules.filter((r) => {
    if (COMMAND_TOOLS.has(tool)) {
      const command = typeof ti.command === 'string' ? ti.command : '';
      if (!command) return false;
      return commandSegments(command, tool).some((seg) => test(r.command, seg))
        || quotedSegments(command, tool).some((seg) => segmentHit(r, seg));
    }
    if (AGENT_TOOLS.has(tool)) return test(r.agent, String(ti.subagent_type || ''));
    if (tool === 'Skill') return test(r.skill, String(ti.skill || ''));
    return test(r.tools, tool);
  });
}

/** One folder per session and agent; one marker file per rule already shown there. */
function stateDir(input: HookInput): string {
  const key = `${input.session_id || 'no-session'}-${input.agent_id || process.env.CLAUDE_AGENT_ID || 'main'}`;
  return join(process.env.CLAUDE_RULE_ROUTER_STATE_DIR || tmpdir(), `rule-router-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`);
}

/** One folder per session: a marker per deny-first rule whose block this session has had. */
function blockedDir(input: HookInput): string {
  const key = (input.session_id || 'no-session').replace(/[^A-Za-z0-9_-]/g, '_');
  return join(process.env.CLAUDE_RULE_ROUTER_STATE_DIR || tmpdir(), `rule-router-blocked-${key}`);
}

/**
 * An inject rule of this many bytes or more gets a pointer line, not its full text, after a compact re-arm. Below it
 * the pointer saves nothing. A deny-first rule and a gate rule never get a pointer: the block reason carries them.
 */
export const POINTER_FLOOR_BYTES = 2000;
/** Card rule-router-inject-cap: the most inject text one call carries. Claude Code cuts a hook context above 10,000 characters. */
export const INJECT_CAP_BYTES = 9000;

/**
 * The ledger of the MAIN agent: one entry per inject rule whose full text this session has had. A re-arm on `compact`
 * keeps it (that is how a re-send becomes a pointer); a re-arm on `clear` drops it. A session with no id has none.
 */
function ledgerDir(input: HookInput): string | null {
  if (!input.session_id) return null;
  return join(process.env.CLAUDE_RULE_ROUTER_STATE_DIR || tmpdir(), `rule-router-shown-${input.session_id.replace(/[^A-Za-z0-9_-]/g, '_')}`);
}

/** True only when the ledger holds a readable, valid entry for this rule. Every doubt is false: the full text goes out. */
function ledgerHas(input: HookInput, id: string): boolean {
  const dir = ledgerDir(input);
  if (!dir) return false;
  try {
    const e = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as { v?: unknown; id?: unknown };
    return e.v === 1 && e.id === id;
  } catch {
    return false;
  }
}

function ledgerWrite(input: HookInput, id: string): void {
  const dir = ledgerDir(input);
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ v: 1, id, at: new Date().toISOString() }));
  } catch { /* no entry means the next re-arm sends the full text again */ }
}

function ledgerDrop(input: HookInput): void {
  const dir = ledgerDir(input);
  if (!dir) return;
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* a stale entry only risks a pointer after a clear */ }
}

/** Rule file bytes; a read error throws, and the caller treats that as a doubt (full text). */
function ruleBytes(entry: RuleEntry, dir: string): number {
  return entry.files.reduce((n, f) => n + Buffer.byteLength(readFileSync(join(dir, f), 'utf8').trim()), 0);
}

/** One line: rule name, full absolute path, the instruction. */
function pointerLine(entry: RuleEntry, dir: string): string {
  const paths = entry.files.map((f) => join(dir, f).replace(/\\/g, '/')).join(', ');
  return `[rule-router] ${entry.id}: ${paths} -- Read this file before you act in its area.`;
}

/** The main-thread inject rules that point after a re-arm: shown before (ledger), big enough, never a gate. */
function pointerIds(input: HookInput, toShow: RuleEntry[], dir: string): Set<string> {
  const ids = new Set<string>();
  if (isSubagent(input)) return ids;
  for (const r of toShow) {
    if (r.mode !== 'inject' || r.subagent === 'block' || !ledgerHas(input, r.id)) continue;
    try { if (ruleBytes(r, dir) >= POINTER_FLOOR_BYTES) ids.add(r.id); } catch { /* doubt: full text */ }
  }
  return ids;
}

/** A call from a subagent: the payload names an agent, or the process runs inside one. */
function isSubagent(input: HookInput): boolean {
  return !!(input.agent_id || process.env.CLAUDE_AGENT_ID);
}

/**
 * Atomically claim a rule for this session: the 'wx' flag creates the marker only if it does not
 * exist, so when parallel tool calls race, exactly one of them emits the rule.
 */
/** The markers this run made. A late stop gives them back: the rule they stand for was never shown. */
const claimed: string[] = [];

function releaseClaims(): void {
  for (const path of claimed.splice(0)) { try { unlinkSync(path); } catch { /* already gone */ } }
}

function claim(dir: string, id: string): boolean {
  const path = join(dir, id);
  try {
    mkdirSync(dir, { recursive: true });
    // Noted before the open: a stop between the two must not leave a marker behind.
    claimed.push(path);
    closeSync(openSync(path, 'wx'));
    return true;
  } catch {
    // The marker is another run's (EEXIST) or was never made: it is not ours to give back.
    if (claimed[claimed.length - 1] === path) claimed.pop();
    return false;
  }
}

function ruleText(entry: RuleEntry, dir: string): string {
  return entry.files
    .map((f) => `----- ~/.claude/rules-ondemand/${f} -----\n${readFileSync(join(dir, f), 'utf8').trim()}`)
    .join('\n\n');
}

export interface Decision { kind: 'none' | 'deny' | 'inject' | 'rearm'; ids: string[]; text: string }

/**
 * The session that sees a rule fire is the best judge of whether it applies. When it does not,
 * this line lets the session record the false fire at once; the weekly review judges the rest.
 */
function falseFireFooter(ids: string[]): string {
  const script = join(process.env.CCV3_REPO || join(homedir(), 'continuous-claude'), 'scripts', 'rules', 'rule-router-false-fires.mjs')
    .replace(/\\/g, '/');
  return `\n\n----- If a rule above is NOT about this call -----\nRecord the false fire, then carry on: ` +
    `\`node ${script} add --rule <${ids.join('|')}> --what "<first words of the call>" --note "<why it does not apply>" --source agent\``;
}

/** What to emit for the unseen matches. A deny-first match turns the whole emission into a deny. */
export function decide(matched: RuleEntry[], seen: string[], dir: string, pointers: ReadonlySet<string> = new Set()): Decision {
  const unseen = matched.filter((r) => !seen.includes(r.id));
  if (unseen.length === 0) return { kind: 'none', ids: [], text: '' };
  // A pointed rule (inject, shown before a compact) is one line. Only the rest carries text, a header and the footer.
  const lines = unseen.filter((r) => pointers.has(r.id)).map((r) => pointerLine(r, dir));
  const fresh = unseen.filter((r) => !pointers.has(r.id));
  if (fresh.length === 0) return { kind: 'inject', ids: unseen.map((r) => r.id), text: lines.join('\n') };
  const ids = fresh.map((r) => r.id);
  const body = [...lines, ...fresh.map((r) => ruleText(r, dir))].join('\n\n') + falseFireFooter(ids);
  if (fresh.some((r) => r.mode === 'deny-first')) {
    return {
      kind: 'deny',
      ids,
      text:
        `[rule-router] Read the rule below before this call runs (${ids.join(', ')}). It blocks once per ` +
        `session per rule. If the call still fits the rule, re-issue it unchanged; otherwise change course ` +
        `(for a confirm-first action, ask Dave first).\n\n${body}`,
    };
  }
  const header = `[rule-router] On-demand rule for this call (${ids.join(', ')}):\n\n`;
  if (fresh.length < 2 || Buffer.byteLength(header + body) <= INJECT_CAP_BYTES) return { kind: 'inject', ids, text: header + body };
  // Card rule-router-inject-cap: Claude Code cuts a hook context above 10,000 characters to a short preview. The first rule keeps
  // its full text; each later rule becomes one pointer line, and counts as shown like the rest. A deny reason is never capped.
  const capped = [...lines, ruleText(fresh[0], dir), ...fresh.slice(1).map((r) => pointerLine(r, dir))].join('\n\n') + falseFireFooter(ids);
  return { kind: 'inject', ids, text: header + capped };
}

/**
 * The words that fired: for a command, the first two words of the segment that matched one of the
 * fired rules (quoted strings removed), so an audit can judge each fire. Never the raw command,
 * whose arguments can hold a credential. For other tools: the agent type, skill or tool name.
 */
export function triggerWords(input: HookInput, fired: RuleEntry[]): string {
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};
  if (!COMMAND_TOOLS.has(tool)) return String(ti.subagent_type ?? ti.skill ?? tool).slice(0, 60);
  const segs = quotedSegments(String(ti.command ?? ''), tool);
  const plain = (seg: string) => stripLeaders(stripQuotedStrings(seg, tool));
  const hit = segs.find((seg) => fired.some((r) => test(r.command, plain(seg)) || segmentHit(r, seg)));
  const seg = hit ?? segs[0] ?? '';
  const [cmd = '', arg] = plain(seg).split(/\s+/);
  // The second word stays only when it is a plain word or flag (`commit`, `-File`, `exec`). A URL,
  // a path or anything with `:`, `@` or `=` can carry a credential (psql postgresql://user:pass@...).
  const words = arg === undefined ? cmd : `${cmd} ${/^[-\w.]+$/.test(arg) ? arg : '<arg>'}`;
  // The script's file name, never its folder: `pwsh -File land-pr.ps1` says what ran, `pwsh -File` does not.
  const script = /(?:^|[\s"'\\/])([\w.-]+\.(?:ps1|mjs|cjs|js|py|sh|bat))(?=["'\s]|$)/i.exec(seg)?.[1];
  return script && !words.includes(script) ? `${words} ${script}` : words;
}

function logFire(input: HookInput, d: Decision, fired: RuleEntry[], extra: Record<string, unknown> = {}): void {
  try {
    const path = process.env.CLAUDE_RULE_ROUTER_LOG || join(homedir(), '.claude', 'logs', 'rule-router.jsonl');
    mkdirSync(dirname(path), { recursive: true });
    const what = d.kind === 'rearm' ? `SessionStart ${input.source}` : triggerWords(input, fired);
    appendFileSync(path, JSON.stringify({
      // The same session and agent identity the claim markers use, so the audit's dedupe key matches.
      ts: new Date().toISOString(), session: input.session_id || 'no-session',
      agent: input.agent_id || process.env.CLAUDE_AGENT_ID || 'main',
      tool: input.tool_name, rules: d.ids, kind: d.kind, what, ...extra,
    }) + '\n');
  } catch { /* logging never blocks a tool call */ }
}

/** Why a block happened: it loaded a rule into a context that lacked it. Log field `ruleLoad`; no field means no known cause. */
export type RuleLoad = 'first-block' | 'after-rearm' | 'subagent';

const epochFile = (input: HookInput): string => join(blockedDir(input), 'rearm-epoch');

/** How many compact or clear re-arms this session has had. Bookkeeping for the log only; a read error is zero. */
function epochRead(input: HookInput): number {
  try { return Number.parseInt(readFileSync(epochFile(input), 'utf8'), 10) || 0; } catch { return 0; }
}

function epochBump(input: HookInput): void {
  try {
    mkdirSync(blockedDir(input), { recursive: true });
    writeFileSync(epochFile(input), String(epochRead(input) + 1));
  } catch { /* a missed bump only hides the cause of one block in the log */ }
}

/**
 * The cause of a main-thread block of one rule. The first block of the rule in this session id is `first-block`.
 * A later block is `after-rearm` when a re-arm ran since the last block of that rule. A later block with no re-arm
 * between has no known cause (a lost marker folder, say), so it returns undefined: it is a refusal, not a load.
 * The marker sits in the session folder, which a re-arm never clears. It changes nothing about what is blocked.
 */
function mainBlockCause(input: HookInput, ruleId: string): RuleLoad | undefined {
  try {
    const marker = join(blockedDir(input), `main-${ruleId.replace(/[^A-Za-z0-9_-]/g, '_')}`);
    const now = epochRead(input);
    if (claim(blockedDir(input), `main-${ruleId.replace(/[^A-Za-z0-9_-]/g, '_')}`)) { writeFileSync(marker, String(now)); return 'first-block'; }
    const then = Number.parseInt(readFileSync(marker, 'utf8'), 10) || 0;
    if (now > then) { writeFileSync(marker, String(now)); return 'after-rearm'; }
    return undefined;
  } catch { return undefined; }
}

/** The one value for a block that carries several rules: all must have a cause, else none (a refusal stays visible). */
function ruleLoadOf(input: HookInput, shown: RuleEntry[]): string | undefined {
  const blocking = shown.filter((r) => r.mode === 'deny-first');
  if (blocking.length === 0) return undefined;
  const causes = blocking.map((r) => (isSubagent(input) ? 'subagent' as RuleLoad : mainBlockCause(input, r.id)));
  if (causes.some((c) => c === undefined)) return undefined;
  return [...new Set(causes as RuleLoad[])].sort().join(',');
}

/**
 * After /compact or /clear the summary no longer holds the rule texts, but the markers still say
 * "shown", so the rules would never fire again this session. Remove the MAIN agent's markers only:
 * a subagent's context is not compacted with the main one. Returns how many markers were removed.
 */
export function rearm(input: HookInput): number {
  const dir = stateDir({ session_id: input.session_id });
  let ids: string[];
  try { ids = readdirSync(dir); } catch { return 0; }
  let removed = 0;
  for (const id of ids) {
    try { unlinkSync(join(dir, id)); removed++; } catch { /* a racing re-claim keeps its marker */ }
  }
  return removed;
}

function onSessionStart(input: HookInput): void {
  if (REARM_SOURCES.has(input.source || '')) {
    // /clear leaves no summary at all, so every rule must come back in full: drop the ledger. /compact keeps it.
    if (input.source === 'clear') ledgerDrop(input);
    const removed = rearm(input);
    if (input.session_id) epochBump(input);
    logFire(input, { kind: 'rearm', ids: [], text: '' }, [], { source: input.source, removed });
  }
  console.log('{}');
}

export function run(raw: string): void {
  let input: HookInput;
  try { input = JSON.parse(raw); } catch (err) { logGuardError('rule-router', err); outputContinue(); return; }
  if (input.hook_event_name === 'SessionStart') { onSessionStart(input); return; }
  const dir = rulesDir();
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const matched = matchRules(input, manifest);
  if (matched.length === 0) { outputContinue(); return; }
  const state = stateDir(input);
  const won = matched.filter((r) => claim(state, r.id));
  // A deny-first rule blocks once per session. The caller that takes the session marker blocks.
  // A subagent that finds the marker taken gets the rule injected instead; the main thread
  // takes the marker too but blocks regardless (block-once for the main thread is unchanged).
  // A rule flagged `subagent: "block"` (spend and confirm-first gates) is never downgraded: injected
  // text arrives after the command was chosen, so each fresh subagent is blocked once for it.
  const sessionClaims: string[] = [];
  const downgraded: string[] = [];
  const toShow = won.map((r): RuleEntry => {
    if (r.mode !== 'deny-first') return r;
    if (claim(blockedDir(input), r.id)) { sessionClaims.push(r.id); return r; }
    if (!isSubagent(input) || r.subagent === 'block') return r;
    downgraded.push(r.id);
    return { ...r, mode: 'inject' };
  });
  let d: Decision;
  let pointed = new Set<string>();
  try {
    pointed = pointerIds(input, toShow, dir);
    d = decide(toShow, [], dir, pointed);
  } catch (err) {
    // A rule file could not be read: release the claims so a later call can still show the rule.
    for (const r of won) { try { unlinkSync(join(state, r.id)); } catch { /* already gone */ } }
    for (const id of sessionClaims) { try { unlinkSync(join(blockedDir(input), id)); } catch { /* already gone */ } }
    throw err;
  }
  if (d.kind === 'none') { outputContinue(); return; }
  // The ledger records the full text of an inject rule only after it was built, so a failed read leaves no entry.
  if (!isSubagent(input)) {
    for (const r of toShow) if (r.mode === 'inject' && !pointed.has(r.id)) ledgerWrite(input, r.id);
  }
  const ruleLoad = d.kind === 'deny' ? ruleLoadOf(input, toShow) : undefined;
  logFire(input, d, won, {
    ...(ruleLoad ? { ruleLoad } : {}),
    ...(downgraded.length ? { downgraded } : {}),
    ...(pointed.size ? { pointed: [...pointed] } : {}),
    bytes: d.text.length,
  });
  if (d.kind === 'deny') {
    logGuardDecision('rule-router', input, 'deny', `rule-block: ${d.ids.join(',')}`);
    outputDeny(d.text, 'deny');
  } else {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: d.text } }));
  }
}

function lateInput(raw: string): { session_id?: string; tool_name?: string; hook_event_name?: string } | null {
  try { return JSON.parse(raw); } catch { return null; }
}

function main(): void {
  try {
    const raw = readFileSync(0, 'utf8');
    const input = lateInput(raw);
    // SessionStart is no tool call: it refuses nothing, so it has no deadline and gets no PreToolUse answer.
    if (input?.hook_event_name === 'SessionStart') { run(raw); return; }
    decideInTime('rule-router', () => run(raw), () => { releaseClaims(); answerLate('rule-router', input); });
  } catch (err) {
    logGuardError('rule-router', err);
    outputContinue(); // fail open: a router bug must never block a tool call
  }
}

if ((process.argv[1] || '').includes('rule-router')) {
  main();
}

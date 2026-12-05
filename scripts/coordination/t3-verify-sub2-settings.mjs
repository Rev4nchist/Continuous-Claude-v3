#!/usr/bin/env node
/**
 * t3-verify-sub2-settings -- reads C:/Users/dkhay/.claude-sub2/settings.json and says whether the ClaudeMax T3 seat is guarded.
 * Card t3-advisory-guard (premortem A4). It only READS. It never writes a .claude-sub2 file: Dave installs that file by hand.
 * A typo in a hand-edited settings file makes Claude Code skip every hook (fail open), so run this before and after the install.
 *
 *   node scripts/coordination/t3-verify-sub2-settings.mjs [--settings <path>] [--json]
 *
 * Exit 0  PASS: valid JSON, hooks not switched off (disableAllHooks, here or in settings.local.json beside it), the guard is registered once
 *               under PreToolUse as a sync command handler (type command, no async, timeout 5 s or more) with a universal matcher, its
 *               plain `node <path>` call names an existing dist file, and no Ultra-only coordination hook is registered.
 * Exit 2  NOT INSTALLED: the file does not exist (the state before Dave installs it).
 * Exit 1  FAIL: unreadable or invalid JSON, any check above failed, or a banned builder hook.
 * The output lists every registered hook (event, matcher, command), so a diff before and after the install shows the change.
 * It never prints the text of the settings file beyond those fields.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_SETTINGS = 'C:/Users/dkhay/.claude-sub2/settings.json';
export const GUARD_FILE = 't3-advisory-guard.mjs';
/** Hooks that belong to the Ultra builder seat only (plan section 3). Registered on Max, they would write ~/.claude/state. */
export const BANNED = Object.freeze(['decision-gate', 'file-claims', 'lane-context', 'session-register', 'permission-auto-allow']);

/** True when a Claude Code matcher string covers `name`. An empty, missing or `*` matcher covers every tool. */
export function matcherCovers(matcher, name) {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  try { return new RegExp(`^(?:${matcher})$`).test(name); } catch { return false; }
}

/** A plain `node <file.mjs>` call: the file may sit in double or single quotes (a path with spaces). Nothing before, between or after. */
const NODE_CALL = /^node[ \t]+(?:"([^"]+)"|'([^']+)'|(\S+))$/;

/**
 * The dist file of a command that is exactly `node <file>.mjs`, with ~ and $HOME read as the home folder, or null for any other
 * command (an echo, a second argument, a node flag, a comment). A command that only names the file is not a call of it.
 */
export function distFileOf(command, home = homedir()) {
  const m = NODE_CALL.exec(String(command).trim());
  const file = m ? (m[1] ?? m[2] ?? m[3]) : null;
  if (!file || !/\.mjs$/.test(file)) return null;
  // The shell leaves a quoted ~ or $HOME as it is, so node would get a different path than the one expanded here.
  if (m[3] === undefined && /^(~|\$HOME)/.test(file)) return null;
  const h = home.replace(/\\/g, '/');
  return file.replace(/^~(?=[\\/])/, h).replace(/^\$HOME(?=[\\/])/, h);
}

/** True for the matcher forms that cover every tool name. A list of tool names is never universal: a tool not in it would run unguarded. */
export function isUniversalMatcher(matcher) {
  return matcher === undefined || matcher === '' || matcher === '*' || matcher === '.*';
}

/** The shortest timeout, in seconds, that a guard handler may carry: a shorter one lets Claude Code kill the guard and go on. */
export const MIN_TIMEOUT_S = 5;

/** True when a settings value turns all hooks off: anything but absent or false (a string or a number counts, so a typo fails closed). */
const hooksOff = (v) => v !== undefined && v !== false;

/**
 * Pure check. `text` is the settings file text; `fileExists(path)` says whether a dist file is there; `localText` is the text of
 * settings.local.json beside it, or null when that file does not exist (it can switch hooks off too).
 * Returns { verdict: 'PASS'|'FAIL', hooks: [{event, matcher, command, type, async, timeout}], problems: [string] }. A problem names a field, never file text.
 */
export function verifySettings(text, fileExists = existsSync, home = homedir(), localText = null) {
  let json;
  // The parser error text can hold a piece of the file (a token), so it is never printed.
  try { json = JSON.parse(text); } catch {
    return { verdict: 'FAIL', hooks: [], problems: ['settings.json is not valid JSON'] };
  }
  const problems = [];
  if (json && typeof json === 'object' && hooksOff(json.disableAllHooks)) problems.push('settings.json has disableAllHooks on: no hook runs');
  if (localText !== null) {
    let local;
    try { local = JSON.parse(localText); } catch { local = undefined; problems.push('settings.local.json is not valid JSON'); }
    if (local && typeof local === 'object' && hooksOff(local.disableAllHooks)) problems.push('settings.local.json has disableAllHooks on: no hook runs');
  }
  const hooks = [];
  const events = json && typeof json === 'object' && json.hooks && typeof json.hooks === 'object' ? json.hooks : {};
  for (const [event, entries] of Object.entries(events)) {
    if (!Array.isArray(entries)) { problems.push(`hooks.${event} is not a list`); continue; }
    for (const entry of entries) {
      for (const h of Array.isArray(entry?.hooks) ? entry.hooks : []) {
        hooks.push({ event, matcher: entry.matcher ?? '', command: String(h?.command ?? ''), type: h?.type, async: h?.async, timeout: h?.timeout });
      }
    }
  }
  const guards = hooks.filter((h) => h.event === 'PreToolUse' && h.command.includes(GUARD_FILE));
  if (guards.length === 0) problems.push(`${GUARD_FILE} is not registered under PreToolUse`);
  if (guards.length > 1) problems.push(`${GUARD_FILE} is registered ${guards.length} times`);
  for (const g of guards) {
    if (!isUniversalMatcher(g.matcher)) problems.push(`the guard matcher "${g.matcher}" is not universal (use "", "*" or ".*")`);
    // Claude Code runs a handler by its type, and an async handler cannot block a tool call.
    if (g.type !== 'command') problems.push('the guard handler is not of type "command"');
    if (hooksOff(g.async)) problems.push('the guard handler is async: it cannot deny a tool call');
    if (g.timeout !== undefined && !(typeof g.timeout === 'number' && g.timeout >= MIN_TIMEOUT_S)) {
      problems.push(`the guard handler timeout is not a number of ${MIN_TIMEOUT_S} seconds or more`);
    }
    const file = distFileOf(g.command, home);
    const namesGuard = file !== null && (file.endsWith(`/${GUARD_FILE}`) || file.endsWith(`\\${GUARD_FILE}`) || file === GUARD_FILE);
    if (!namesGuard) {
      problems.push(`the guard command is not a plain "node <path>/${GUARD_FILE}" call`);
    } else if (!fileExists(file)) problems.push(`the guard dist file does not exist: ${file}`);
  }
  for (const h of hooks) {
    const hit = BANNED.find((b) => h.command.includes(b));
    if (hit) problems.push(`an Ultra-only hook is registered on Max: ${hit} (${h.event})`);
  }
  if (json && typeof json === 'object' && json.remoteControlAtStartup === true) problems.push('remoteControlAtStartup is true');
  return { verdict: problems.length === 0 ? 'PASS' : 'FAIL', hooks, problems };
}

function parseArgv(argv) {
  const out = { settings: DEFAULT_SETTINGS, json: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--settings' && argv[i + 1]) out.settings = argv[++i];
    else { process.stderr.write(`usage: t3-verify-sub2-settings.mjs [--settings <path>] [--json]\n`); process.exit(1); }
  }
  return out;
}

export function main(argv, out = (s) => process.stdout.write(`${s}\n`)) {
  const { settings, json } = parseArgv(argv);
  if (!existsSync(settings)) {
    out(json ? JSON.stringify({ verdict: 'NOT INSTALLED', settings }) : `NOT INSTALLED: ${settings} does not exist (the state before Dave installs it)`);
    return 2;
  }
  let text;
  try { text = readFileSync(settings, 'utf8'); } catch {
    out(json ? JSON.stringify({ verdict: 'FAIL', settings, hooks: [], problems: ['settings.json cannot be read'] }) : `FAIL: ${settings} cannot be read`);
    return 1;
  }
  // settings.local.json beside the file can switch hooks off. A file that exists but cannot be read counts as not valid JSON ('').
  const localPath = join(dirname(settings), 'settings.local.json');
  let localText = null;
  if (existsSync(localPath)) { try { localText = readFileSync(localPath, 'utf8'); } catch { localText = ''; } }
  const r = verifySettings(text, existsSync, homedir(), localText);
  if (json) out(JSON.stringify({ settings, ...r }));
  else {
    out(`${r.verdict}: ${settings}`);
    out(`registered hooks: ${r.hooks.length}`);
    for (const h of r.hooks) out(`  ${h.event}  matcher=${JSON.stringify(h.matcher)}  ${h.command}`);
    for (const p of r.problems) out(`  PROBLEM: ${p}`);
  }
  return r.verdict === 'PASS' ? 0 : 1;
}

/** True when this file is the program that node started (Windows paths compare without case). */
function isDirectRun() {
  if (!process.argv[1] || !existsSync(process.argv[1])) return false;
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  return fold(realpathSync(process.argv[1])) === fold(realpathSync(fileURLToPath(import.meta.url)));
}
if (isDirectRun()) process.exit(main(process.argv.slice(2)));

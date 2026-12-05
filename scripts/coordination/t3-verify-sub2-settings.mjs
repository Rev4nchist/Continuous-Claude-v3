#!/usr/bin/env node
/**
 * t3-verify-sub2-settings -- reads C:/Users/dkhay/.claude-sub2/settings.json and says whether the ClaudeMax T3 seat is guarded.
 * Card t3-advisory-guard (premortem A4). It only READS. It never writes a .claude-sub2 file: Dave installs that file by hand.
 * A typo in a hand-edited settings file makes Claude Code skip every hook (fail open), so run this before and after the install.
 *
 *   node scripts/coordination/t3-verify-sub2-settings.mjs [--settings <path>] [--json]
 *
 * Exit 0  PASS: valid JSON, the guard is registered under PreToolUse with a matcher that covers every tool name, its dist file exists,
 *               and no Ultra-only coordination hook is registered.
 * Exit 2  NOT INSTALLED: the file does not exist (the state before Dave installs it).
 * Exit 1  FAIL: unreadable or invalid JSON, no guard, a narrow matcher, a missing dist file, or a banned builder hook.
 * The output lists every registered hook (event, matcher, command), so a diff before and after the install shows the change.
 * It never prints the text of the settings file beyond those fields.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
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
  const h = home.replace(/\\/g, '/');
  return file.replace(/^~(?=[\\/])/, h).replace(/^\$HOME(?=[\\/])/, h);
}

/** True for the matcher forms that cover every tool name. A list of tool names is never universal: a tool not in it would run unguarded. */
export function isUniversalMatcher(matcher) {
  return matcher === undefined || matcher === '' || matcher === '*' || matcher === '.*';
}

/**
 * Pure check. `text` is the settings file text; `fileExists(path)` says whether a dist file is there.
 * Returns { verdict: 'PASS'|'FAIL', hooks: [{event, matcher, command}], problems: [string] }. A problem names a field, never file text.
 */
export function verifySettings(text, fileExists = existsSync, home = homedir()) {
  let json;
  // The parser error text can hold a piece of the file (a token), so it is never printed.
  try { json = JSON.parse(text); } catch {
    return { verdict: 'FAIL', hooks: [], problems: ['settings.json is not valid JSON'] };
  }
  const problems = [];
  const hooks = [];
  const events = json && typeof json === 'object' && json.hooks && typeof json.hooks === 'object' ? json.hooks : {};
  for (const [event, entries] of Object.entries(events)) {
    if (!Array.isArray(entries)) { problems.push(`hooks.${event} is not a list`); continue; }
    for (const entry of entries) {
      for (const h of Array.isArray(entry?.hooks) ? entry.hooks : []) {
        hooks.push({ event, matcher: entry.matcher ?? '', command: String(h?.command ?? '') });
      }
    }
  }
  const guards = hooks.filter((h) => h.event === 'PreToolUse' && h.command.includes(GUARD_FILE));
  if (guards.length === 0) problems.push(`${GUARD_FILE} is not registered under PreToolUse`);
  if (guards.length > 1) problems.push(`${GUARD_FILE} is registered ${guards.length} times`);
  for (const g of guards) {
    if (!isUniversalMatcher(g.matcher)) problems.push(`the guard matcher "${g.matcher}" is not universal (use "", "*" or ".*")`);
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
  const r = verifySettings(text);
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

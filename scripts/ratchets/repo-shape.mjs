#!/usr/bin/env node
/**
 * repo-shape.mjs: repo-state rules that a bot prompt held before (card llm-rules-to-semgrep).
 *
 *  1. No tracked file under .claude/rules/: Claude Code loads that folder, so every rule would load twice.
 *  2. .claude/settings.json is not tracked: the template is the one repo copy of the hook registrations.
 *  3. A hook source that reads stdin is registered in .claude/settings.json.template, or named in the baseline.
 *     The baseline may only shrink: a name that is registered or gone must leave it.
 *     Registered means: a .mjs file named in the command or the args of an entry under "hooks" of the template (the file is JSON).
 *     A name elsewhere in the template (statusLine, env, a status message) is not a registration.
 *     Reads stdin means: process.stdin or process["stdin"], a named, namespace or default import of stdin from node:process, readStdin,
 *     readFileSync(0) or readSync(0), /dev/stdin, or an import of a relative module (up to 5 levels) that does.
 *
 * The paths of rules 1 and 2 match in any letter case: Windows opens .claude/Rules as .claude/rules, and a runner whose git
 * matches case would pass it.
 * --base <json>: the baseline of the base branch (CI reads it with git show). A name in the baseline that the base list does
 * not hold is growth and fails, so a PR cannot hide a new unregistered hook by listing it.
 *
 *  4. Retired (card unhobble-w0-agent-hooks): a hook whose registration was removed on purpose and whose source stays sits on the
 *     baseline's "retired" list with a reason and a date. The template may not register it, its source must exist, and it is not also
 *     on the unregistered list. With --base, a new retired name needs a registration removed in the same diff: the base template
 *     (--base-template <json>, or git show of BASE_SHA in CI) registered it and the template no longer does. Every run prints the names.
 *     The registered check for a retired name is strict: any .mjs word of any hook entry, in any letter case, counts (no echo or --check
 *     exemption). A source that can answer permissionDecision deny or ask may not be retired: a guard stays registered.
 *
 * Usage: node scripts/ratchets/repo-shape.mjs [--repo <dir>] [--baseline <json>] [--base <json>] [--base-template <json>]
 * Exit 0 = holds. Exit 1 = a rule is broken, or nothing could be checked.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
function valueOf(flag, fallback) {
  if (!argv.includes(flag)) return fallback;
  const value = argv[argv.indexOf(flag) + 1];
  if (value === undefined || value.startsWith('--')) notChecked(`${flag} needs a value`);
  return value;
}
const repo = path.resolve(valueOf('--repo', path.join(here, '..', '..')));
const baselineFile = valueOf('--baseline', path.join(here, 'repo-shape-baseline.json'));
const baseFile = valueOf('--base', null);
const baseTemplateFile = valueOf('--base-template', null);
// A hook reads stdin through process.stdin, a helper, fd 0, /dev/stdin, or a named import of stdin from node:process.
// Also (critic and aegis on bd58b541): a destructure of stdin from process, process?.stdin, require('node:process').stdin, ["process"]["stdin"] and fd 0 written as 0x0.
const READS_STDIN = /process\s*(?:\?\.|\.|\[\s*['"])\s*stdin|\breadStdin\b|\b(?:readFileSync|readSync)\(\s*(?:0|0x0+)\b|\/dev\/stdin|\{[^}]*\bstdin\b[^}]*\}\s*from\s*['"](?:node:)?process['"]|\{[^}]*\bstdin\b[^}]*\}\s*=\s*(?:globalThis\.)?process\b|require\(\s*['"](?:node:)?process['"]\s*\)\s*(?:\?\.|\.|\[\s*['"])\s*stdin|\[\s*['"]process['"]\s*\]\s*(?:\?\.|\.|\[\s*['"])\s*stdin|process\.openStdin/;
// A name for process: an import, or a variable that holds it (const p = process).
const PROCESS_ALIAS = /import\s+(?:\*\s+as\s+)?(\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"](?:node:)?process['"]|\b(?:const|let|var)\s+(\w+)\s*=\s*(?:globalThis\.)?process\s*(?:;|$)/gm;
const TYPE_ONLY_STATEMENT = /\b(?:import|export)\s+type\b[^;]*?\bfrom\s*['"][^'"]+['"]\s*;?/g;
const RELATIVE_IMPORT = /(?:from|import\s*\(?|require\()\s*['"](\.[^'"]+)['"]/g;

// A relative import names a file: foo.js stands for foo.ts, a folder for its index.ts.
function resolveRelative(from, spec) {
  const base = path.join(path.dirname(from), spec.replace(/\.(?:js|ts|mjs|tsx|jsx)$/, ''));
  return ['.ts', '.tsx', '.mjs', '.js'].map((e) => `${base}${e}`).concat(['.ts', '.tsx', '.mjs', '.js'].map((e) => path.join(base, `index${e}`))).find((p) => existsSync(p)) ?? null;
}

// `seen` keeps the smallest depth at which each file was read: a file reached first by a long path is read again when a shorter path reaches it.
function readsStdin(file, seen = new Map(), depth = 0) {
  if (depth > 5 || (seen.has(file) && seen.get(file) <= depth)) return false;
  seen.set(file, depth);
  const text = readFileSync(file, 'utf8');
  if (READS_STDIN.test(text)) return true;
  for (const [, importAlias, varAlias] of text.matchAll(PROCESS_ALIAS)) {
    const alias = importAlias ?? varAlias;
    if (new RegExp(`\\b${alias}\\s*(?:\\?\\.|\\.|\\[\\s*['"])\\s*stdin`).test(text)) return true;
  }
  // `import type` and `export type` are erased by TypeScript: they are no runtime dependency (CLI run 1 at 6c90d3d2).
  const runtimeText = text.replace(TYPE_ONLY_STATEMENT, '');
  for (const [, spec] of runtimeText.matchAll(RELATIVE_IMPORT)) {
    const next = resolveRelative(file, spec);
    if (next && readsStdin(next, seen, depth + 1)) return true;
  }
  return false;
}

function notChecked(message) {
  console.error(`repo-shape: not checked: ${message}`);
  process.exit(1);
}

// A tracked .semgrepignore, at any depth, removes files from every Semgrep scan and from the suppression count (aegis on bd58b541).
const git = spawnSync('git', ['ls-files', '-z', '--', ':(icase).claude/rules', ':(icase).claude/settings.json', ':(icase,glob)**/.semgrepignore'], { cwd: repo, encoding: 'utf8', windowsHide: true });
if (git.status !== 0) notChecked(`git ls-files failed in ${repo}`);

let hooks;
let template;
let listed;
let retiredRaw = [];
try {
  const src = path.join(repo, '.claude', 'hooks', 'src');
  hooks = readdirSync(src)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .filter((f) => readsStdin(path.join(src, f)))
    .map((f) => f.slice(0, -3));
  template = JSON.parse(readFileSync(path.join(repo, '.claude', 'settings.json.template'), 'utf8'));
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
  listed = baseline.unregistered;
  retiredRaw = baseline.retired ?? [];
} catch (e) {
  notChecked(e.message);
}
if (!Array.isArray(retiredRaw)) notChecked('the baseline "retired" is not a list');
if (!hooks.length) notChecked('no hook source reads stdin');
if (!Array.isArray(listed)) notChecked('the baseline has no "unregistered" list');
let baseListed = null;
let baseRetired = [];
let baseTemplate = null; // the base branch's template, or null when it cannot be read: a new retired name then cannot be shown to be a removal
if (baseFile) {
  try {
    const baseline = JSON.parse(readFileSync(baseFile, 'utf8'));
    baseListed = baseline.unregistered;
    baseRetired = baseline.retired ?? [];
  } catch (e) {
    notChecked(`the base baseline is unreadable: ${e.message}`);
  }
  if (!Array.isArray(baseListed)) notChecked('the base baseline has no "unregistered" list');
  if (!Array.isArray(baseRetired)) baseRetired = [];
  try {
    if (baseTemplateFile) baseTemplate = JSON.parse(readFileSync(baseTemplateFile, 'utf8'));
    // CI sets BASE_SHA and has fetched that commit (the workflow step runs git show on it for the baseline).
    else if (process.env.BASE_SHA) {
      const shown = spawnSync('git', ['show', `${process.env.BASE_SHA}:.claude/settings.json.template`], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
      if (shown.status === 0) baseTemplate = JSON.parse(shown.stdout);
    }
  } catch {
    baseTemplate = null;
  }
}

// The file a hook entry runs: the first .mjs word of its command string and args, split into words and path parts, for an entry of type command.
// Only a whole file name counts. A later word (echo dead.mjs, a second argument) is data, not the script (aegis on bd58b541).
function registeredNamesOf(tpl) {
  const names = new Set();
  for (const groups of Object.values(tpl?.hooks ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (hook?.type !== undefined && hook.type !== 'command') continue;
        const first = [hook?.command, ...(Array.isArray(hook?.args) ? hook.args : [])]
          .filter((text) => typeof text === 'string')
          .flatMap((text) => text.split(/[\s"'\\/]+/))
          .find((word) => word.endsWith('.mjs'));
        // echo prints the name and node --check or -c only parses the file: neither runs the hook.
        const runs = !/^echo\b|\bnode(?:\.exe)?\s+(?:--check|-c)\b/.test(String(hook?.command ?? '').trim());
        if (first && runs) names.add(first.slice(0, -4).toLowerCase());
      }
    }
  }
  return names;
}
// The retired check is stricter: ANY .mjs word of ANY hook entry (any type, after an echo, a first command, or in args) names the file.
// A retired hook that a template mentions at all is a registration to remove (critic on eee32ca8). Names are lower case: Task-Router.mjs counts.
function mentionedNamesOf(tpl) {
  const names = new Set();
  for (const groups of Object.values(tpl?.hooks ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        for (const text of [hook?.command, ...(Array.isArray(hook?.args) ? hook.args : [])]) {
          if (typeof text !== 'string') continue;
          for (const word of text.split(/[\s"'\\/]+/)) if (word.toLowerCase().endsWith('.mjs')) names.add(word.slice(0, -4).toLowerCase());
        }
      }
    }
  }
  return names;
}
const registeredNames = registeredNamesOf(template);
const mentionedNames = mentionedNamesOf(template);
const registered = (name) => registeredNames.has(name.toLowerCase());
const bad = [];
for (const file of git.stdout.split('\0').filter(Boolean)) {
  const lower = file.toLowerCase();
  bad.push(lower === '.claude/settings.json' ? `${file} is tracked: register hooks in .claude/settings.json.template`
    : lower.endsWith('.semgrepignore') ? `${file} is tracked: it hides files from every Semgrep scan; list nothing there`
    : `${file}: rules live in .claude/rules-src/`);
}
if (baseListed) for (const name of listed) if (!baseListed.includes(name)) bad.push(`GROWN: ${name}: the baseline may not grow against the base branch; register the hook in .claude/settings.json.template`);
// Retired: a hook whose registration was removed on purpose and whose source stays (card unhobble-w0-agent-hooks, seat ruling 12-17).
// An entry needs a name, a reason and a date. The template may not register it, its source must exist (a deleted source leaves the list),
// and it is not also on the unregistered list. The list may grow against the base branch only with a removal in the same diff:
// the base template registered the name and the template now does not. Every run prints the retired names.
// A value, not a type: `permissionDecision: 'allow' | 'deny'` (a type union) does not match; `permissionDecision: 'deny'` and `.permissionDecision = "ask"` do.
const CAN_DENY_OR_ASK = /permissionDecision['"]?\s*[:=]\s*['"](?:deny|ask)['"]/;
const RETIRED_DATE = /^\d{4}-\d{2}-\d{2}$/;
const retiredNames = new Set();
for (const entry of retiredRaw) {
  const valid = entry !== null && typeof entry === 'object' && typeof entry.name === 'string' && entry.name !== ''
    && typeof entry.reason === 'string' && entry.reason.trim() !== '' && typeof entry.date === 'string' && RETIRED_DATE.test(entry.date);
  if (!valid) { bad.push(`RETIRED INVALID: ${JSON.stringify(entry)}: an entry needs a name, a reason and a date (YYYY-MM-DD)`); continue; }
  retiredNames.add(entry.name);
  if (mentionedNames.has(entry.name.toLowerCase())) bad.push(`RETIRED BUT REGISTERED: ${entry.name}: the template registers it again; remove it from retired`);
  const sourceFile = path.join(repo, '.claude', 'hooks', 'src', `${entry.name}.ts`);
  if (!existsSync(sourceFile)) bad.push(`RETIRED STALE: ${entry.name}: its source is gone; remove it from retired`);
  // A guard cannot be retired by this list: a source that can answer deny or ask protects a call (aegis on eee32ca8).
  else if (CAN_DENY_OR_ASK.test(readFileSync(sourceFile, 'utf8'))) bad.push(`RETIRED GUARD: ${entry.name}: its source can answer permissionDecision deny or ask; a guard stays registered`);
  if (listed.includes(entry.name)) bad.push(`RETIRED AND UNREGISTERED: ${entry.name}: it is on both lists; keep it on one`);
}
if (baseListed) {
  const baseRetiredNames = new Set(baseRetired.map((entry) => entry?.name));
  const baseRegistered = baseTemplate ? registeredNamesOf(baseTemplate) : null;
  for (const name of retiredNames) {
    if (baseRetiredNames.has(name)) continue;
    if (!baseRegistered) bad.push(`GROWN: retired ${name}: a new retired name needs the base template to show the registration was removed in this diff (no base template: pass --base-template or set BASE_SHA)`);
    else if (!baseRegistered.has(name.toLowerCase())) bad.push(`GROWN: retired ${name}: the base branch did not register it, so this diff removes no registration`);
  }
}
for (const name of hooks) if (!registered(name) && !listed.includes(name) && !retiredNames.has(name)) bad.push(`NOT REGISTERED: ${name}: add it to .claude/settings.json.template`);
for (const name of listed) if (!hooks.includes(name) || registered(name)) bad.push(`STALE: ${name}: remove it from the baseline`);

for (const line of bad) console.error(line);
if (retiredRaw.length) {
  const shown = retiredRaw.map((e) => (e && typeof e === 'object' ? `${e.name} (${e.reason}, ${e.date})` : String(e))).join('; ');
  console.log(`repo-shape: retired (registration removed on purpose, source kept): ${shown}`);
}
console.log(`repo-shape: ${hooks.length} hook sources, ${listed.length} listed as unregistered, ${retiredNames.size} retired, ${bad.length} problems`);
process.exit(bad.length ? 1 : 0);

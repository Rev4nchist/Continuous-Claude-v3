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
 * Usage: node scripts/ratchets/repo-shape.mjs [--repo <dir>] [--baseline <json>] [--base <json>]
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
// A hook reads stdin through process.stdin, a helper, fd 0, /dev/stdin, or a named import of stdin from node:process.
const READS_STDIN = /process\s*(?:\.|\[\s*['"])\s*stdin|\breadStdin\b|\b(?:readFileSync|readSync)\(\s*0\b|\/dev\/stdin|\{[^}]*\bstdin\b[^}]*\}\s*from\s*['"](?:node:)?process['"]|process\.openStdin/;
const PROCESS_ALIAS = /import\s+(?:\*\s+as\s+)?(\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"](?:node:)?process['"]/g;
const RELATIVE_IMPORT = /(?:from|import|require\()\s*['"](\.[^'"]+)['"]/g;

// A relative import names a file: foo.js stands for foo.ts, a folder for its index.ts.
function resolveRelative(from, spec) {
  const base = path.join(path.dirname(from), spec.replace(/\.(?:js|ts|mjs)$/, ''));
  return [`${base}.ts`, path.join(base, 'index.ts')].find((p) => existsSync(p)) ?? null;
}

function readsStdin(file, seen = new Set(), depth = 0) {
  if (seen.has(file) || depth > 5) return false;
  seen.add(file);
  const text = readFileSync(file, 'utf8');
  if (READS_STDIN.test(text)) return true;
  for (const [, alias] of text.matchAll(PROCESS_ALIAS)) if (new RegExp(`\\b${alias}\\s*(?:\\.|\\[\\s*['"])\\s*stdin`).test(text)) return true;
  for (const [, spec] of text.matchAll(RELATIVE_IMPORT)) {
    const next = resolveRelative(file, spec);
    if (next && readsStdin(next, seen, depth + 1)) return true;
  }
  return false;
}

function notChecked(message) {
  console.error(`repo-shape: not checked: ${message}`);
  process.exit(1);
}

const git = spawnSync('git', ['ls-files', '-z', '--', ':(icase).claude/rules', ':(icase).claude/settings.json'], { cwd: repo, encoding: 'utf8', windowsHide: true });
if (git.status !== 0) notChecked(`git ls-files failed in ${repo}`);

let hooks;
let template;
let listed;
try {
  const src = path.join(repo, '.claude', 'hooks', 'src');
  hooks = readdirSync(src)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .filter((f) => readsStdin(path.join(src, f)))
    .map((f) => f.slice(0, -3));
  template = JSON.parse(readFileSync(path.join(repo, '.claude', 'settings.json.template'), 'utf8'));
  listed = JSON.parse(readFileSync(baselineFile, 'utf8')).unregistered;
} catch (e) {
  notChecked(e.message);
}
if (!hooks.length) notChecked('no hook source reads stdin');
if (!Array.isArray(listed)) notChecked('the baseline has no "unregistered" list');
let baseListed = null;
if (baseFile) {
  try {
    baseListed = JSON.parse(readFileSync(baseFile, 'utf8')).unregistered;
  } catch (e) {
    notChecked(`the base baseline is unreadable: ${e.message}`);
  }
  if (!Array.isArray(baseListed)) notChecked('the base baseline has no "unregistered" list');
}

// The files named by the hook entries: the command string and each arg, split into words and path parts. Only a whole file name counts.
const registeredNames = new Set();
for (const groups of Object.values(template?.hooks ?? {})) {
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
      for (const text of [hook?.command, ...(Array.isArray(hook?.args) ? hook.args : [])]) {
        if (typeof text !== 'string') continue;
        for (const word of text.split(/[\s"'\\/]+/)) if (word.endsWith('.mjs')) registeredNames.add(word.slice(0, -4));
      }
    }
  }
}
const registered = (name) => registeredNames.has(name);
const bad = [];
for (const file of git.stdout.split('\0').filter(Boolean)) {
  bad.push(file.toLowerCase() === '.claude/settings.json' ? `${file} is tracked: register hooks in .claude/settings.json.template` : `${file}: rules live in .claude/rules-src/`);
}
if (baseListed) for (const name of listed) if (!baseListed.includes(name)) bad.push(`GROWN: ${name}: the baseline may not grow against the base branch; register the hook in .claude/settings.json.template`);
for (const name of hooks) if (!registered(name) && !listed.includes(name)) bad.push(`NOT REGISTERED: ${name}: add it to .claude/settings.json.template`);
for (const name of listed) if (!hooks.includes(name) || registered(name)) bad.push(`STALE: ${name}: remove it from the baseline`);

for (const line of bad) console.error(line);
console.log(`repo-shape: ${hooks.length} hook sources, ${listed.length} listed as unregistered, ${bad.length} problems`);
process.exit(bad.length ? 1 : 0);

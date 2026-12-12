#!/usr/bin/env node
/**
 * repo-shape.mjs: repo-state rules that a bot prompt held before (card llm-rules-to-semgrep).
 *
 *  1. No tracked file under .claude/rules/: Claude Code loads that folder, so every rule would load twice.
 *  2. .claude/settings.json is not tracked: the template is the one repo copy of the hook registrations.
 *  3. A hook source that reads stdin is registered in .claude/settings.json.template, or named in the baseline.
 *     The baseline may only shrink: a name that is registered or gone must leave it.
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
import { readdirSync, readFileSync } from 'node:fs';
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
const READS_STDIN = /process\.stdin|readStdin|readFileSync\(0\b|\/dev\/stdin|\{[^}]*\bstdin\b[^}]*\}\s*from\s*['"](?:node:)?process['"]/;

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
    .filter((f) => READS_STDIN.test(readFileSync(path.join(src, f), 'utf8')))
    .map((f) => f.slice(0, -3));
  template = readFileSync(path.join(repo, '.claude', 'settings.json.template'), 'utf8');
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

const registered = (name) => new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.mjs`).test(template);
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

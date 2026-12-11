#!/usr/bin/env node
/**
 * repo-shape.mjs: repo-state rules that a bot prompt held before (card llm-rules-to-semgrep).
 *
 *  1. No tracked file under .claude/rules/: Claude Code loads that folder, so every rule would load twice.
 *  2. .claude/settings.json is not tracked: the template is the one repo copy of the hook registrations.
 *  3. A hook source that reads stdin is registered in .claude/settings.json.template, or named in the baseline.
 *     The baseline may only shrink: a name that is registered or gone must leave it.
 *
 * Usage: node scripts/ratchets/repo-shape.mjs [--repo <dir>] [--baseline <json>]
 * Exit 0 = holds. Exit 1 = a rule is broken, or nothing could be checked.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const valueOf = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const repo = path.resolve(valueOf('--repo', path.join(here, '..', '..')));
const baselineFile = valueOf('--baseline', path.join(here, 'repo-shape-baseline.json'));
const READS_STDIN = /process\.stdin|readStdin|readFileSync\(0\b|\/dev\/stdin/;

function notChecked(message) {
  console.error(`repo-shape: not checked: ${message}`);
  process.exit(1);
}

const git = spawnSync('git', ['ls-files', '-z', '--', '.claude/rules', '.claude/settings.json'], { cwd: repo, encoding: 'utf8', windowsHide: true });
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

const registered = (name) => new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.mjs`).test(template);
const bad = [];
for (const file of git.stdout.split('\0').filter(Boolean)) {
  bad.push(file === '.claude/settings.json' ? '.claude/settings.json is tracked: register hooks in .claude/settings.json.template' : `${file}: rules live in .claude/rules-src/`);
}
for (const name of hooks) if (!registered(name) && !listed.includes(name)) bad.push(`NOT REGISTERED: ${name}: add it to .claude/settings.json.template`);
for (const name of listed) if (!hooks.includes(name) || registered(name)) bad.push(`STALE: ${name}: remove it from the baseline`);

for (const line of bad) console.error(line);
console.log(`repo-shape: ${hooks.length} hook sources, ${listed.length} listed as unregistered, ${bad.length} problems`);
process.exit(bad.length ? 1 : 0);

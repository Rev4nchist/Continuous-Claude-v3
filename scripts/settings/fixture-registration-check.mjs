#!/usr/bin/env node
// Registration-vs-tool_name check (card unhobble-w0-fixtures-invariant, Wave 0 row 2).
// For every saved hook fixture (.claude/hooks/fixtures/<hook>/*.json), the hook must be registered in the settings file
// under the fixture's event, with a matcher that matches the fixture's tool_name. The fixture runner
// (scripts/github/hook-payload.mjs) proves a hook answers a payload; this check proves Claude Code would send it that payload.
// A hook that is correct but unregistered for the tool it guards runs for nothing (tldr-context-inject, 159 days).
//
// Run:   node scripts/settings/fixture-registration-check.mjs [--root <repo>] [--settings <file>]
// Exit:  0 green (notes allowed), 1 a FAIL line, 2 a usage error.
// Default settings file: <root>/.claude/settings.json.template. Pass the live ~/.claude/settings.json to check the live copy.
// Tests: scripts/settings/fixture-registration-check.test.mjs.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Registrations that are known to miss a fixture tool_name. Each entry is a NOTE while the gap is real
 * and a FAIL when it is fixed (stale), so the list cannot rot: the card that fixes the gap deletes the entry.
 */
export const KNOWN_GAPS = [
  {
    hook: 'no-haiku-enforcer',
    tool_name: 'Agent',
    reason: 'registered on matcher Task only; unhobble-w0-agent-probe decides if Task fires on Agent calls, unhobble-w0-agent-hooks widens it and deletes this entry',
  },
  {
    // tool_name null: every fixture of the hook.
    hook: 'coderabbit-guard',
    tool_name: null,
    reason: 'unregistered on purpose (commit ee2b14e1, "stop new installs registering the unvetted coderabbit-guard"); delete this entry if the hook is registered again',
  },
  {
    hook: 't3-advisory-guard',
    tool_name: null,
    reason: 'registered only in the T3 settings (.claude-sub2/settings.json), which Dave installs by hand, never in the template; delete this entry if the template registers it',
  },
];

const posix = (p) => String(p).replace(/\\/g, '/');

/** Claude Code matches the matcher as a whole-name regex. Empty and "*" match every tool. */
export function matcherMatches(matcher, toolName) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  try { return new RegExp(`^(?:${matcher})$`).test(toolName); } catch { return false; }
}

/** Every command handler of a settings object as { event, matcher, hook } (hook = dist file name without .mjs). */
export function registrationsOf(settings) {
  const out = [];
  for (const [event, groups] of Object.entries(settings?.hooks ?? {})) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g.hooks) ? g.hooks : []) {
        const m = /dist[\\/]+([A-Za-z0-9_.-]+)\.mjs/.exec(JSON.stringify(h).replace(/\\\\/g, '/'));
        if (m) out.push({ event, matcher: g.matcher ?? '', hook: m[1] });
      }
    }
  }
  return out;
}

/** Every fixture as { hook, tool_name, event, file }. file is "<hook>/<name>.json". */
export function loadFixtureCases(root) {
  const dir = path.join(root, '.claude', 'hooks', 'fixtures');
  if (!existsSync(dir)) return [];
  const cases = [];
  for (const hook of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    for (const name of readdirSync(path.join(dir, hook)).filter((n) => n.endsWith('.json')).sort()) {
      const fx = JSON.parse(readFileSync(path.join(dir, hook, name), 'utf8'));
      cases.push({ hook, tool_name: fx?.input?.tool_name ?? '', event: fx?.event ?? 'PreToolUse', file: `${hook}/${name}` });
    }
  }
  return cases;
}

/** Pure check. Returns { ok, failures, notes, matched, total }. */
export function checkRegistrations({ registrations, fixtures, knownGaps = KNOWN_GAPS }) {
  const failures = [];
  const notes = [];
  let matched = 0;
  if (fixtures.length === 0) failures.push('zero fixtures found: a check over nothing is not a pass');
  const covers = (k, f) => k.hook === f.hook && (k.tool_name === null || k.tool_name === undefined || k.tool_name === f.tool_name);
  const gapOf = (f) => knownGaps.find((k) => covers(k, f));
  for (const f of fixtures) {
    const same = registrations.filter((r) => r.hook === f.hook && r.event === f.event);
    if (same.some((r) => matcherMatches(r.matcher, f.tool_name))) { matched++; continue; }
    const gap = gapOf(f);
    if (gap) { notes.push(`${f.file}: tool_name ${f.tool_name} has no matching matcher; known gap: ${gap.reason}`); continue; }
    if (same.length === 0) failures.push(`${f.file}: no registration for hook ${f.hook} under event ${f.event}`);
    else failures.push(`${f.file}: hook ${f.hook} is registered under matchers [${same.map((r) => r.matcher || '(all)').join(', ')}]; none matches tool_name ${f.tool_name}`);
  }
  for (const k of knownGaps) {
    const rows = fixtures.filter((f) => covers(k, f));
    const label = `${k.hook}/${k.tool_name ?? '*'}`;
    if (rows.length === 0) failures.push(`known gap ${label} names no fixture`);
    else if (rows.every((f) => registrations.some((r) => r.hook === f.hook && r.event === f.event && matcherMatches(r.matcher, f.tool_name)))) {
      failures.push(`known gap ${label} is stale: the registration now matches, delete the entry from KNOWN_GAPS`);
    }
  }
  return { ok: failures.length === 0, failures, notes, matched, total: fixtures.length };
}

function main(argv) {
  let root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  let settingsPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else if (argv[i] === '--settings' && argv[i + 1]) settingsPath = path.resolve(argv[++i]);
    else { console.error('usage: fixture-registration-check.mjs [--root <repo>] [--settings <file>]'); return 2; }
  }
  settingsPath ??= path.join(root, '.claude', 'settings.json.template');
  if (!existsSync(settingsPath)) { console.error(`settings file not found: ${posix(settingsPath)}`); return 2; }
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  const r = checkRegistrations({ registrations: registrationsOf(settings), fixtures: loadFixtureCases(root) });
  for (const n of r.notes) console.log(`NOTE ${n}`);
  for (const f of r.failures) console.log(`FAIL ${f}`);
  console.log(`fixtures: ${r.matched} of ${r.total} matched a registration in ${posix(settingsPath)}; ${r.notes.length} known gap(s); ${r.failures.length} failure(s)`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));

// Tests for fixture-registration-check.mjs (card unhobble-w0-fixtures-invariant).
// Run: node --test scripts/settings/fixture-registration-check.test.mjs
// Each row below fails when its named change is made to the check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRegistrations, matcherMatches, loadFixtureCases, KNOWN_GAPS } from './fixture-registration-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const CLI = join(HERE, 'fixture-registration-check.mjs');
const TEMPLATE = join(ROOT, '.claude', 'settings.json.template');

const reg = (matcher, hook, event = 'PreToolUse') => ({ event, matcher, hook });
const fx = (hook, tool_name, file = `${hook}/${tool_name}.json`, event = 'PreToolUse') => ({ hook, tool_name, file, event });

test('M1 a matcher is a whole-name regex: Task does not match Agent, Bash|PowerShell matches both', () => {
  assert.equal(matcherMatches('Task', 'Task'), true);
  assert.equal(matcherMatches('Task', 'Agent'), false);
  assert.equal(matcherMatches('Bash|PowerShell', 'PowerShell'), true);
  assert.equal(matcherMatches('Bash', 'BashOutput'), false, 'a prefix is not a match');
  assert.equal(matcherMatches('', 'Agent'), true, 'an empty matcher matches every tool');
  assert.equal(matcherMatches('*', 'Agent'), true);
});

test('C1 green: every fixture hook sits under a matcher that matches its tool_name', () => {
  const r = checkRegistrations({ registrations: [reg('Bash', 'g'), reg('Agent|Task', 'h')], fixtures: [fx('g', 'Bash'), fx('h', 'Agent'), fx('h', 'Task')], knownGaps: [] });
  assert.equal(r.ok, true);
  assert.equal(r.failures.length, 0);
});

test('C2 red: a registration deleted from a copy turns the check red and names the fixture', () => {
  const r = checkRegistrations({ registrations: [reg('Agent|Task', 'h')], fixtures: [fx('g', 'Bash', 'g/deny-x.json'), fx('h', 'Agent')], knownGaps: [] });
  assert.equal(r.ok, false);
  assert.equal(r.failures.length, 1);
  assert.match(r.failures[0], /g\/deny-x\.json/);
  assert.match(r.failures[0], /no registration/);
});

test('C3 red: a hook registered only on Task fails a fixture that names Agent (a dead hook)', () => {
  const r = checkRegistrations({ registrations: [reg('Task', 'no-haiku-enforcer')], fixtures: [fx('no-haiku-enforcer', 'Agent')], knownGaps: [] });
  assert.equal(r.ok, false);
  assert.match(r.failures[0], /Agent/);
  assert.match(r.failures[0], /Task/);
});

test('C4 red: a registration under another event does not count', () => {
  const r = checkRegistrations({ registrations: [reg('Bash', 'g', 'PostToolUse')], fixtures: [fx('g', 'Bash')], knownGaps: [] });
  assert.equal(r.ok, false);
});

test('K1 a listed known gap is a NOTE, not a failure', () => {
  const r = checkRegistrations({ registrations: [reg('Task', 'h')], fixtures: [fx('h', 'Agent', 'h/a.json')], knownGaps: [{ hook: 'h', tool_name: 'Agent', reason: 'waits on probe' }] });
  assert.equal(r.ok, true);
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /waits on probe/);
});

test('K2 a known gap that is fixed turns the check red (stale entry), so the list cannot rot', () => {
  const r = checkRegistrations({ registrations: [reg('Agent|Task', 'h')], fixtures: [fx('h', 'Agent', 'h/a.json')], knownGaps: [{ hook: 'h', tool_name: 'Agent', reason: 'waits on probe' }] });
  assert.equal(r.ok, false);
  assert.match(r.failures[0], /stale/i);
});

test('K3 a known gap that names no fixture is red', () => {
  const r = checkRegistrations({ registrations: [reg('Task', 'h')], fixtures: [], knownGaps: [{ hook: 'h', tool_name: 'Agent', reason: 'x' }] });
  assert.equal(r.ok, false);
});

test('F1 a run with zero fixtures is red, not a pass (vacuous gate)', () => {
  const r = checkRegistrations({ registrations: [reg('Bash', 'g')], fixtures: [], knownGaps: [] });
  assert.equal(r.ok, false);
  assert.match(r.failures[0], /zero fixtures/i);
});

test('R1 the real fixtures: no-haiku-enforcer has a deny row for haiku and an allow row for sonnet on Agent', () => {
  const cases = loadFixtureCases(ROOT);
  const h = cases.filter((c) => c.hook === 'no-haiku-enforcer');
  const names = h.map((c) => c.file.split('/').pop());
  assert.ok(names.some((n) => /deny-haiku/.test(n)), `deny-haiku fixture missing: ${names}`);
  assert.ok(names.some((n) => /allow-sonnet/.test(n)), `allow-sonnet fixture missing: ${names}`);
  assert.ok(h.some((c) => c.tool_name === 'Agent'));
  const d = cases.filter((c) => c.hook === 'destructive-command-guard').map((c) => c.file.split('/').pop());
  assert.ok(d.some((n) => /rm-rf/.test(n)), `rm -rf fixture missing: ${d}`);
});

test('K4 a known gap with tool_name null covers every fixture of the hook, and goes stale when the hook is registered', () => {
  const gaps = [{ hook: 'h', tool_name: null, reason: 'off on purpose' }];
  const off = checkRegistrations({ registrations: [], fixtures: [fx('h', 'Bash', 'h/a.json'), fx('h', 'Agent', 'h/b.json')], knownGaps: gaps });
  assert.equal(off.ok, true);
  assert.equal(off.notes.length, 2);
  const on = checkRegistrations({ registrations: [reg('Bash|Agent', 'h')], fixtures: [fx('h', 'Bash', 'h/a.json'), fx('h', 'Agent', 'h/b.json')], knownGaps: gaps });
  assert.equal(on.ok, false);
  assert.match(on.failures[0], /stale/i);
});

test('E1 end to end: the real template and the real fixtures are green; the notes are the three listed gaps and nothing else', () => {
  const r = spawnSync(process.execPath, [CLI, '--root', ROOT], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /fixtures: \d+ of \d+ matched/);
  assert.match(r.stdout, /NOTE no-haiku-enforcer\/deny-haiku-agent\.json/);
  assert.match(r.stdout, /NOTE coderabbit-guard\//);
  assert.match(r.stdout, /NOTE t3-advisory-guard\//);
  assert.equal(KNOWN_GAPS.length, 3);
  const hooks = new Set(r.stdout.split('\n').filter((l) => l.startsWith('NOTE ')).map((l) => l.slice(5).split('/')[0]));
  assert.deepEqual([...hooks].sort(), ['coderabbit-guard', 'no-haiku-enforcer', 't3-advisory-guard']);
});

test('E2 end to end: delete one registration in a temp copy of the template and the CLI exits 1 naming the hook', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fixreg-'));
  try {
    const s = JSON.parse(readFileSync(TEMPLATE, 'utf8'));
    for (const g of s.hooks.PreToolUse) g.hooks = g.hooks.filter((h) => !JSON.stringify(h).includes('pre-pr-gate.mjs'));
    s.hooks.PreToolUse = s.hooks.PreToolUse.filter((g) => g.hooks.length);
    const copy = join(dir, 'settings.json.template');
    writeFileSync(copy, JSON.stringify(s));
    const r = spawnSync(process.execPath, [CLI, '--root', ROOT, '--settings', copy], { encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL.*pre-pr-gate/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('E3 a bad flag exits 2', () => {
  const r = spawnSync(process.execPath, [CLI, '--nope'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

/**
 * t3-verify-sub2-settings.test -- the verify step for the hand-installed .claude-sub2/settings.json (card t3-advisory-guard).
 *
 * How the check can fail, one test each:
 *   - invalid JSON passes (Claude Code would skip every hook: fail open)
 *   - no guard, two guards, or a guard whose dist file is missing passes
 *   - a narrow matcher (Bash only) passes, so Read, Write or an MCP tool runs unguarded
 *   - an Ultra-only coordination hook on Max passes
 *   - the real fixture of the hook test does not pass, or the output holds the file text
 *   - a missing file is read as a failure instead of "not installed" (exit 2), or the run writes a file
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { distFileOf, main, matcherCovers, verifySettings } from './t3-verify-sub2-settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', '..', '.claude', 'hooks', 'fixtures', 't3-claudemax-settings.json');
const SCRIPT = join(HERE, 't3-verify-sub2-settings.mjs');
const GUARD = 'node C:/Users/dkhay/.claude/hooks/dist/t3-advisory-guard.mjs';
const doc = (pre) => JSON.stringify({ hooks: { PreToolUse: pre } });
const entry = (matcher, ...commands) => ({ matcher, hooks: commands.map((command) => ({ type: 'command', command })) });
const here = () => true;

describe('verifySettings', () => {
  it('passes the fixture of the hook test', () => {
    const r = verifySettings(readFileSync(FIXTURE, 'utf8'), here);
    assert.equal(r.verdict, 'PASS', r.problems.join('; '));
    assert.ok(r.hooks.some((h) => h.command.includes('t3-advisory-guard.mjs')));
  });
  it('fails invalid JSON and names no file text', () => {
    const r = verifySettings('{"hooks": {"PreToolUse": [SECRET-TEXT', here);
    assert.equal(r.verdict, 'FAIL');
    assert.ok(!r.problems.join(' ').includes('SECRET-TEXT'));
  });
  it('fails when no guard is registered', () => {
    assert.equal(verifySettings(doc([entry('.*', 'node x/other.mjs')]), here).verdict, 'FAIL');
    assert.equal(verifySettings('{}', here).verdict, 'FAIL');
  });
  it('fails when the guard is registered twice', () => {
    assert.equal(verifySettings(doc([entry('.*', GUARD), entry('.*', GUARD)]), here).verdict, 'FAIL');
  });
  it('fails when the dist file is missing', () => {
    const r = verifySettings(doc([entry('.*', GUARD)]), () => false);
    assert.equal(r.verdict, 'FAIL');
    assert.match(r.problems.join(' '), /dist file does not exist/);
  });
  it('fails a matcher that skips a tool', () => {
    for (const m of ['Bash', 'Bash|PowerShell', 'Write|Edit', 'mcp__.*']) {
      assert.equal(verifySettings(doc([entry(m, GUARD)]), here).verdict, 'FAIL', m);
    }
  });
  it('passes every matcher that covers all tools', () => {
    for (const m of ['', '*', '.*']) assert.equal(verifySettings(doc([entry(m, GUARD)]), here).verdict, 'PASS', JSON.stringify(m));
  });
  it('fails an Ultra-only hook on Max', () => {
    for (const b of ['decision-gate', 'file-claims', 'lane-context', 'session-register', 'permission-auto-allow']) {
      const r = verifySettings(doc([entry('.*', GUARD), entry('Bash', `node C:/x/${b}.mjs`)]), here);
      assert.equal(r.verdict, 'FAIL', b);
    }
  });
  it('fails a guard registered under another event', () => {
    const text = JSON.stringify({ hooks: { PostToolUse: [entry('.*', GUARD)] } });
    assert.equal(verifySettings(text, here).verdict, 'FAIL');
  });
});

describe('helpers', () => {
  it('matcherCovers reads the matcher as a whole-name regex', () => {
    assert.equal(matcherCovers('Bash|Read', 'Read'), true);
    assert.equal(matcherCovers('Bash', 'BashX'), false);
    assert.equal(matcherCovers('(', 'Bash'), false);
  });
  it('distFileOf takes the .mjs path and expands ~', () => {
    assert.equal(distFileOf('node ~/.claude/hooks/dist/a.mjs', 'C:\\Users\\x'), 'C:/Users/x/.claude/hooks/dist/a.mjs');
    assert.equal(distFileOf('echo hi'), null);
  });
});

describe('main and the CLI', () => {
  it('returns 2 for a missing file', () => {
    const lines = [];
    assert.equal(main(['--settings', join(HERE, 'no-such-settings.json')], (s) => lines.push(s)), 2);
    assert.match(lines.join(' '), /NOT INSTALLED/);
  });
  it('lists every registered hook of the fixture (the verdict depends on the live dist folder, so it is not asserted here)', () => {
    const lines = [];
    main(['--settings', FIXTURE], (s) => lines.push(s));
    assert.ok(lines.some((l) => l.includes('registered hooks: 4')), lines.join('\n'));
    assert.equal(lines.filter((l) => l.startsWith('  PreToolUse')).length, 4);
  });
  it('runs as a program and exits 2 for a missing file', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--settings', join(HERE, 'no-such-settings.json')], { encoding: 'utf8' });
    assert.equal(r.status, 2);
  });
});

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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { distFileOf, main, matcherCovers, verifySettings } from './t3-verify-sub2-settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', '..', '.claude', 'hooks', 'src', '__tests__', '__fixtures__', 't3-claudemax-settings.json');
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
  it('fails invalid JSON with one fixed line that holds no parser text (CLI finding 10)', () => {
    for (const bad of ['{"hooks": {"PreToolUse": [SECRET-TEXT', '{"token": "sk-live-abc" "x": 1}', '']) {
      const r = verifySettings(bad, here);
      assert.equal(r.verdict, 'FAIL');
      assert.deepEqual(r.problems, ['settings.json is not valid JSON']);
    }
  });
  it('fails a command that only names the guard file (CLI finding 7)', () => {
    for (const command of [
      'echo C:/Users/dkhay/.claude/hooks/dist/t3-advisory-guard.mjs',
      'node C:/Users/dkhay/.claude/hooks/dist/other.mjs C:/Users/dkhay/.claude/hooks/dist/t3-advisory-guard.mjs',
      'node -e 1 C:/Users/dkhay/.claude/hooks/dist/t3-advisory-guard.mjs',
      'true # node C:/Users/dkhay/.claude/hooks/dist/t3-advisory-guard.mjs',
    ]) {
      assert.equal(verifySettings(doc([entry('.*', command)]), here).verdict, 'FAIL', command);
    }
  });
  it('passes the plain node call, a quoted path with spaces and a ~ path (CLI finding 6)', () => {
    for (const [command, want] of [
      [GUARD, 'C:/Users/dkhay/.claude/hooks/dist/t3-advisory-guard.mjs'],
      ['node "C:/Users/Test User/.claude/hooks/dist/t3-advisory-guard.mjs"', 'C:/Users/Test User/.claude/hooks/dist/t3-advisory-guard.mjs'],
      ["node 'C:/Users/Test User/.claude/hooks/dist/t3-advisory-guard.mjs'", 'C:/Users/Test User/.claude/hooks/dist/t3-advisory-guard.mjs'],
      ['node ~/.claude/hooks/dist/t3-advisory-guard.mjs', 'C:/Users/Test User/.claude/hooks/dist/t3-advisory-guard.mjs'],
    ]) {
      const seen = [];
      const r = verifySettings(doc([entry('.*', command)]), (p) => { seen.push(p); return true; }, 'C:\\Users\\Test User');
      assert.equal(r.verdict, 'PASS', `${command}: ${r.problems.join('; ')}`);
      assert.deepEqual(seen, [want], command);
    }
  });
  // F4 T4 and CLI run 2 findings 2 to 5: a registration that Claude Code would not run as a blocking command hook must not pass.
  it('fails when disableAllHooks is on, in any form but false or absent (F4 T4)', () => {
    for (const v of [true, 'true', 1, {}]) {
      const text = JSON.stringify({ disableAllHooks: v, hooks: { PreToolUse: [entry('.*', GUARD)] } });
      const r = verifySettings(text, here);
      assert.equal(r.verdict, 'FAIL', JSON.stringify(v));
      assert.match(r.problems.join(' '), /disableAllHooks/);
    }
    for (const v of [false, undefined]) {
      const text = JSON.stringify({ disableAllHooks: v, hooks: { PreToolUse: [entry('.*', GUARD)] } });
      assert.equal(verifySettings(text, here).verdict, 'PASS', JSON.stringify(v));
    }
  });
  it('reads settings.local.json beside it: disableAllHooks there fails, bad JSON there fails, a clean one passes (F4 T4)', () => {
    const ok = doc([entry('.*', GUARD)]);
    const run = (local) => verifySettings(ok, here, 'C:\\Users\\Test', local);
    assert.equal(run(null).verdict, 'PASS');
    assert.equal(run('{}').verdict, 'PASS');
    assert.equal(run('{"disableAllHooks": false}').verdict, 'PASS');
    const bad = run('{"disableAllHooks": true}');
    assert.equal(bad.verdict, 'FAIL');
    assert.match(bad.problems.join(' '), /settings\.local\.json.*disableAllHooks/);
    assert.equal(run('{ not json').verdict, 'FAIL');
  });
  it('fails a guard handler that is not type command (F4 T4, CLI finding 3)', () => {
    for (const handler of [{ type: 'prompt', command: GUARD }, { type: 'agent', command: GUARD }, { command: GUARD }, { type: 'http', command: GUARD }]) {
      const text = JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [handler] }] } });
      assert.equal(verifySettings(text, here).verdict, 'FAIL', JSON.stringify(handler));
    }
  });
  it('fails an async guard handler (CLI finding 4) and passes async false', () => {
    const mk = (extra) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: GUARD, ...extra }] }] } });
    assert.equal(verifySettings(mk({ async: true }), here).verdict, 'FAIL');
    assert.equal(verifySettings(mk({ async: false }), here).verdict, 'PASS');
  });
  it('fails a guard timeout under 5 seconds or not a number (F4 T4) and passes 5 or more or none', () => {
    const mk = (extra) => JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: GUARD, ...extra }] }] } });
    for (const t of [0.001, 0, 1, 4.9, -5, 'fast', null]) assert.equal(verifySettings(mk({ timeout: t }), here).verdict, 'FAIL', String(t));
    for (const t of [5, 10, 60]) assert.equal(verifySettings(mk({ timeout: t }), here).verdict, 'PASS', String(t));
    assert.equal(verifySettings(mk({}), here).verdict, 'PASS');
  });
  it('fails a quoted ~ or $HOME path, which the shell does not expand (CLI finding 2)', () => {
    for (const command of [
      'node "~/.claude/hooks/dist/t3-advisory-guard.mjs"',
      "node '~/.claude/hooks/dist/t3-advisory-guard.mjs'",
      'node "$HOME/.claude/hooks/dist/t3-advisory-guard.mjs"',
    ]) assert.equal(verifySettings(doc([entry('.*', command)]), here, 'C:\\Users\\Test').verdict, 'FAIL', command);
    assert.equal(distFileOf('node "~/.claude/hooks/dist/a.mjs"', 'C:\\Users\\x'), null);
    assert.equal(distFileOf('node ~/.claude/hooks/dist/a.mjs', 'C:\\Users\\x'), 'C:/Users/x/.claude/hooks/dist/a.mjs');
  });
  it('main reads settings.local.json from the same folder (F4 T4)', () => {
    const dir = mkdtempSync(join(tmpdir(), 't3v-'));
    try {
      writeFileSync(join(dir, 'settings.json'), doc([entry('.*', GUARD)]));
      writeFileSync(join(dir, 'settings.local.json'), '{"disableAllHooks": true}');
      const lines = [];
      assert.equal(main(['--settings', join(dir, 'settings.json'), '--json'], (s) => lines.push(s)), 1);
      assert.match(JSON.parse(lines.join('\n')).problems.join(' '), /settings\.local\.json.*disableAllHooks/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('fails a matcher that lists the probe tools and nothing else (CLI finding 9)', () => {
    const probeList = 'Bash|PowerShell|Read|Glob|Grep|Write|Edit|NotebookEdit|Agent|Task|WebFetch|WebSearch|mcp__t3-code__pull_request_merge|mcp__notion__notion-update-page|mcp__playwright__browser_navigate';
    for (const m of [probeList, 'mcp__.*|Bash|PowerShell|Read|Glob|Grep|Write|Edit|NotebookEdit|Agent|Task|WebFetch|WebSearch']) {
      assert.equal(verifySettings(doc([entry(m, GUARD)]), here).verdict, 'FAIL', m);
    }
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
  it('distFileOf keeps the whole path of a quoted file with spaces (CLI finding 6)', () => {
    assert.equal(distFileOf('node "C:/Users/Test User/.claude/hooks/dist/a.mjs"'), 'C:/Users/Test User/.claude/hooks/dist/a.mjs');
    assert.equal(distFileOf("node 'C:/Users/Test User/.claude/hooks/dist/a.mjs'"), 'C:/Users/Test User/.claude/hooks/dist/a.mjs');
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
  it('with --json, a settings path that exists but cannot be read still prints one JSON failure object (CLI finding 8)', () => {
    const lines = [];
    // a folder exists but cannot be read as a file: the same read failure as a locked or unreadable settings file
    const code = main(['--settings', HERE, '--json'], (s) => lines.push(s));
    assert.equal(code, 1);
    const parsed = JSON.parse(lines.join('\n'));
    assert.equal(parsed.verdict, 'FAIL');
  });
  it('runs as a program and exits 2 for a missing file', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--settings', join(HERE, 'no-such-settings.json')], { encoding: 'utf8' });
    assert.equal(r.status, 2);
  });
});

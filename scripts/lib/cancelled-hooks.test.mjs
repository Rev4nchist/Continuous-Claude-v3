/**
 * Card deny-guard-deadline: the health check counts PreToolUse hooks that Claude Code cancelled.
 *
 * Contract (scripts/lib/cancelled-hooks.mjs):
 *   cancelledHooks(lines, preToolUse) -> [{ at, hook, tool, limitMs, ran, likely }]
 *     lines        transcript lines (JSONL)
 *     preToolUse   PreToolUse registrations of the live settings, flat: { name, matcher, timeout } (timeout in seconds)
 *     hook         the number in the record. It is printed only. No name comes from it (seat ruling, 2026-12-14).
 *     tool         the tool of the record's hookName
 *     ran          false when the tool result of the same call is a hook refusal, true when another result exists, null when none
 *     likely       guard names, from the hooks whose matcher takes the tool:
 *                    one name, when exactly one of them has the record's limit;
 *                    all of them, when the cancelled records of one call with that limit are as many as they are;
 *                    else empty.
 *
 * The records have the shape of real ones (session 612714bf, 12-10 23:42 UTC, call ending j48LMK). No command text of
 * any tool call is in this file.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const load = async () => (await import('./cancelled-hooks.mjs')).cancelledHooks;

const ID = 'toolu_01Dtz11Nu6qnmQZuBnj48LMK';
const cancelled = (hook, timeoutMs, extra = {}) => JSON.stringify({
  type: 'attachment',
  timestamp: '2026-12-10T23:42:44.190Z',
  attachment: { type: 'hook_cancelled', hookName: 'PreToolUse:Bash', toolUseID: ID, hookEvent: 'PreToolUse', command: `command hook ${hook}`, durationMs: 16883, timedOut: true, timeoutMs, ...extra },
});
const result = (content, isError) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: ID, is_error: isError, content }] } });
const REFUSED = result('PreToolUse:Bash hook error: the gate did not finish inside its time limit', true);
const RAN = result('SECRETMARK output of the command', false);

/** Bash matches: one 3 s hook, two 5 s, two 10 s. The Task and Read hooks share limits and must not count. */
const registrations = [
  { name: 'lane-agent-tag', matcher: 'Bash|PowerShell', timeout: 3 },
  { name: 'destructive-command-guard', matcher: 'Bash', timeout: 5 },
  { name: 'scan-scope-guard', matcher: 'Bash', timeout: 5 },
  { name: 'package-install-guard', matcher: 'Bash', timeout: 10 },
  { name: 'file-claims', matcher: 'Edit|Write|NotebookEdit|Bash|PowerShell', timeout: 10 },
  { name: 'explore-to-scout', matcher: 'Task', timeout: 5 },
  { name: 'agent-model-guard', matcher: 'Task', timeout: 3 },
];

test('H1: each timed out PreToolUse record is one row with its number, tool and limit', async () => {
  const rows = (await load())([cancelled(11, 10000), cancelled(20, 5000), RAN], registrations);
  assert.deepEqual(rows.map((r) => [r.hook, r.tool, r.limitMs]), [[11, 'Bash', 10000], [20, 'Bash', 5000]]);
});

test('H2: a limit that one matched hook alone has names that hook', async () => {
  const rows = (await load())([cancelled(21, 3000)], registrations);
  assert.deepEqual(rows.map((r) => r.likely), [['lane-agent-tag']]);
});

test('H3: a limit that two matched hooks share names none when one of them was cancelled', async () => {
  const rows = (await load())([cancelled(20, 5000)], registrations);
  assert.deepEqual(rows.map((r) => r.likely), [[]]);
});

test('H4: as many cancelled records as matched hooks with that limit name them all', async () => {
  const rows = (await load())([cancelled(11, 10000), cancelled(17, 10000), cancelled(20, 5000)], registrations);
  const both = ['file-claims', 'package-install-guard'];
  assert.deepEqual(rows.map((r) => [...r.likely].sort()), [both, both, []]);
});

test('H5: a limit that no matched hook has names none', async () => {
  const rows = (await load())([cancelled(20, 15000)], registrations);
  assert.deepEqual(rows.map((r) => r.likely), [[]]);
});

test('H6: ran is false for a refused call, true for a call with a result, null with none', async () => {
  const count = await load();
  assert.equal(count([cancelled(20, 5000), REFUSED], registrations)[0].ran, false);
  assert.equal(count([cancelled(20, 5000), RAN], registrations)[0].ran, true);
  assert.equal(count([cancelled(20, 5000)], registrations)[0].ran, null);
});

test('H7: a PostToolUse record, a record without a timeout and a broken line are not counted', async () => {
  const rows = (await load())([
    cancelled(20, 5000, { hookEvent: 'PostToolUse' }),
    cancelled(20, 5000, { timedOut: false }),
    '{not json hook_cancelled',
  ], registrations);
  assert.deepEqual(rows, []);
});

test('H8: the rows carry no command text and no tool output', async () => {
  const use = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: ID, name: 'Bash', input: { command: 'SECRETMARK --token' } }] } });
  const rows = (await load())([use, cancelled(20, 5000), RAN], registrations);
  assert.equal(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /SECRETMARK/);
});

test('H9: a command that failed on its own did run', async () => {
  const rows = (await load())([cancelled(20, 5000), result('Exit code 1\nPreToolUse: text in the output', true)], registrations);
  assert.equal(rows[0].ran, true);
});

test('H10: cancelledSince reads the transcripts of a home, subagent files too, and each record once', async () => {
  const { cancelledSince } = await import('./cancelled-hooks.mjs');
  const home = mkdtempSync(join(tmpdir(), 'cancelled-hooks-'));
  try {
    const project = join(home, '.claude', 'projects', 'p');
    mkdirSync(join(project, 's', 'subagents'), { recursive: true });
    const now = { timestamp: new Date().toISOString() };
    const fresh = (line) => JSON.stringify({ ...JSON.parse(line), ...now });
    writeFileSync(join(project, 's.jsonl'), `${fresh(cancelled(21, 3000))}\n${RAN}\n`);
    writeFileSync(join(project, 'resumed.jsonl'), `${fresh(cancelled(21, 3000))}\n`);
    writeFileSync(join(project, 's', 'subagents', 'a.jsonl'), `${fresh(cancelled(12, 5000))}\n`);
    const rows = cancelledSince(home, Date.now() - 3_600_000, registrations);
    assert.deepEqual(rows.map((r) => r.hook).sort(), [12, 21]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('H11: a call that the person rejected did not run', async () => {
  const rows = (await load())([cancelled(20, 5000), result("The user doesn't want to proceed with this tool use. The tool use was rejected.", true)], registrations);
  assert.equal(rows[0].ran, false);
});

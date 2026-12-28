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
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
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

/** A temp home with one transcript file. `fill(write)` writes its lines; `then(home)` reads it. */
function withTranscript(fill, then) {
  const home = mkdtempSync(join(tmpdir(), 'cancelled-hooks-'));
  try {
    const project = join(home, '.claude', 'projects', 'p');
    mkdirSync(project, { recursive: true });
    const fd = openSync(join(project, 's.jsonl'), 'w');
    try { fill((line) => writeSync(fd, `${line}\n`)); } finally { closeSync(fd); }
    return then(home);
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}
/** The mark of one call at one time. */
const mark = (id, hook, timeoutMs, at) => JSON.stringify({ ...JSON.parse(cancelled(hook, timeoutMs, { toolUseID: id })), timestamp: new Date(at).toISOString() });

// The health check of 2026-12-28 ended with "heap out of memory" at 4 GB: a line that split() cuts from a read block of 1 MB keeps the whole block in memory.
// Each mark and each result stands in a block of its own here, and either group alone is larger than the heap. Breaks when: one of the two places, or the set of call
// ids, keeps a text that was cut from a block.
test('H12: marks and results in many read blocks do not keep those blocks in memory', () => {
  const calls = 80;
  const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat((1 << 20) + 4096) } });
  const now = Date.now();
  withTranscript((write) => {
    for (let i = 0; i < calls; i++) {
      const id = `toolu_${String(i).padStart(24, '0')}`;
      write(mark(id, 21, 3000, now));
      write(filler);
      write(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: 'ok' }] } }));
      write(filler);
    }
  }, (home) => {
    const code = `import { cancelledSince } from ${JSON.stringify(new URL('./cancelled-hooks.mjs', import.meta.url).href)};
      const rows = cancelledSince(${JSON.stringify(home)}, ${now - 3_600_000}, []);
      console.log(rows.length, rows.filter((r) => r.ran === true).length);`;
    // Only what a node start needs: no key of the caller, and no NODE_OPTIONS that sets another heap.
    const env = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])));
    const r = spawnSync(process.execPath, ['--max-old-space-size=64', '--input-type=module', '-e', code], { encoding: 'utf8', env, timeout: 60_000, windowsHide: true });
    assert.equal(r.status, 0, `exit ${r.status} ${r.signal ?? ''} ${/heap out of memory/.exec(r.stderr)?.[0] ?? r.stderr.slice(0, 300)}`);
    assert.equal(r.stdout.trim(), `${calls} ${calls}`, 'every mark, each with its result');
  });
});

test('H13: a mark older than the window is not in the result, and a mark inside it is', async () => {
  const { cancelledSince } = await import('./cancelled-hooks.mjs');
  const since = Date.now() - 3_600_000;
  const rows = withTranscript((write) => {
    write(mark('toolu_old', 21, 3000, since - 1000));
    write(mark('toolu_new', 21, 3000, since + 1000));
    write(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_new', is_error: false, content: 'the text hook_cancelled in a result' }] } }));
  }, (home) => cancelledSince(home, since, registrations));
  assert.deepEqual(rows.map((r) => [r.at, r.ran, r.likely]), [[new Date(since + 1000).toISOString(), true, ['lane-agent-tag']]]);
});

// Breaks when: an old mark is dropped although its call has a mark inside the window. Two hooks of one call were cancelled, so both names are safe to print (H4).
test('H14: a call whose marks stand on both sides of the start of the window keeps its names', async () => {
  const { cancelledSince } = await import('./cancelled-hooks.mjs');
  const since = Date.now() - 3_600_000;
  const rows = withTranscript((write) => {
    write(mark('toolu_both', 11, 10000, since - 5));
    write(mark('toolu_both', 17, 10000, since + 5));
  }, (home) => cancelledSince(home, since, registrations));
  assert.deepEqual(rows.map((r) => [r.hook, [...r.likely].sort()]), [[17, ['file-claims', 'package-install-guard']]]);
});

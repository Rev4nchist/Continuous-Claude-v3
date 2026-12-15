/**
 * desktop-commander-use-log.test -- card embed-trim-cli-minors, the three use-log findings of the CLI
 * review of PR 1079.
 *
 * The ways the script can fail, one test each:
 *   - the run-as-main check fails on a checkout path with a space or other URL-encoded characters, so the CLI prints nothing
 *   - --days subtracts whole days of milliseconds, so a clock change near midnight moves the start day by one
 *   - a subagent transcript counts as its own session, so one real session shows as several
 *   - (guard) a planted desktop-commander call is still counted after the fixes
 * Every call in this file is planted in a temp folder. No real transcript is read.
 */
// The day tests need a zone with a clock change. Set it before any Date is used.
process.env.TZ = 'America/Chicago';

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as useLog from './desktop-commander-use-log.mjs';

const { PREFIX, scan } = useLog;
const sinceFromDays = (...a) => useLog.sinceFromDays(...a);

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop-commander-use-log.mjs');

function tmp(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dc-use-log-${label}-`));
}

function callLine(tool, ts = '2026-12-10T18:00:00.000Z') {
  return JSON.stringify({ timestamp: ts, message: { content: [{ type: 'tool_use', name: PREFIX + tool }] } });
}

test('the CLI runs from a checkout path that has a space in it', () => {
  const root = tmp('space');
  const dir = path.join(root, 'my checkout');
  fs.mkdirSync(dir);
  const copy = path.join(dir, 'desktop-commander-use-log.mjs');
  fs.copyFileSync(SCRIPT, copy);
  const empty = path.join(root, 'projects');
  fs.mkdirSync(empty);
  const r = spawnSync(process.execPath, [copy, '--root', empty], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).total, 0, 'the CLI printed no result: main did not run');
});

test('--days counts calendar days across the spring clock change', () => {
  // 2026-03-09 00:30 in Chicago, the night after the clock moved forward on 03-08.
  const now = new Date(2026, 2, 9, 0, 30);
  assert.equal(sinceFromDays(1, now), '2026-03-09');
  assert.equal(sinceFromDays(2, now), '2026-03-08');
  assert.equal(sinceFromDays(3, now), '2026-03-07');
});

test('--days counts calendar days across the autumn clock change', () => {
  // 2026-11-02 00:30 in Chicago, the night after the clock moved back on 11-01.
  const now = new Date(2026, 10, 2, 0, 30);
  assert.equal(sinceFromDays(2, now), '2026-11-01');
  assert.equal(sinceFromDays(3, now), '2026-10-31');
});

test('a subagent transcript counts for its parent session, not as a session of its own', async () => {
  const root = tmp('sub');
  const proj = path.join(root, 'proj');
  const sid = '11111111-2222-3333-4444-555555555555';
  fs.mkdirSync(path.join(proj, sid, 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(proj, `${sid}.jsonl`), callLine('read_file') + '\n');
  fs.writeFileSync(path.join(proj, sid, 'subagents', 'agent-a1.jsonl'), callLine('list_directory') + '\n');
  fs.writeFileSync(path.join(proj, sid, 'subagents', 'agent-a2.jsonl'), callLine('read_file') + '\n');
  const r = await scan({ root, since: null });
  assert.equal(r.total, 3, 'every call still counts');
  assert.equal(r.sessions, 1, 'one real session, not one per subagent file');
});

test('a planted call is counted', async () => {
  const root = tmp('plant');
  const proj = path.join(root, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'abc.jsonl'), callLine('start_process') + '\n');
  const r = await scan({ root, since: null });
  assert.equal(r.total, 1);
  assert.equal(r.sessions, 1);
  assert.equal(r.byTool.start_process, 1);
});

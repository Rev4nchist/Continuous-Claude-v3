/**
 * heartbeat.test.mjs -- card coord-seat-send-b.
 *
 * lib/heartbeat.mjs reads and writes ~/.claude/state/wake-watch/<SID8>.json: { sid, pid, pidStart, beatAt }. A reader calls a session live
 * only when the pid is alive with the same start time (as run-lock.mjs does: a start time within 2 s is the same process) and the last
 * beat is under 60 s old. Anything else is dead, and a doubt is dead: a heartbeat proves only that a watcher runs.
 *
 *   H1 live                     -> same pid and start, fresh beat
 *   H2 a reused pid             -> another start time is dead
 *   H3 the start-time margin    -> 1.9 s apart is the same process, 2.1 s is not
 *   H4 the beat age             -> 59 s live, 60 s and 61 s dead
 *   H5 the process state        -> gone and unknown (a failed read) are dead
 *   H6 a bad file               -> missing, damaged, wrong shape: dead, never a throw
 *   H7 a beat in the future     -> more than 5 s ahead is dead
 *   H8 the writer               -> atomic, no temp file left, an unsafe id is refused
 *   H9 a real process           -> the real start-time read: this process is live, an exited process is dead
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { realPidStart } from '../run-lock.mjs';
import { BEAT_MAX_AGE_MS, heartbeatPath, isLive, readHeartbeat, writeHeartbeat } from './heartbeat.mjs';

const SID = 'bbbbbbbb-1111-4111-8111-111111111111';
const SID8 = 'bbbbbbbb';
const NOW = Date.parse('2026-11-28T19:00:00Z');
const START = Date.parse('2026-11-28T08:00:00Z');
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'heartbeat-test-'));
const beat = (dir, over = {}) => writeHeartbeat({ sid: SID, pid: 4242, pidStart: START, now: NOW - 5000, ...over }, { dir });
const live = (dir, pidStart, now = NOW) => isLive(SID8, { dir, now, pidStart: () => pidStart });

describe('H1 a live heartbeat', () => {
  it('same pid, same start time and a fresh beat reads as live', () => {
    const dir = tmpDir();
    beat(dir);
    assert.equal(live(dir, START).live, true);
  });
});

describe('H2 a reused pid', () => {
  it('a pid that now runs another process (another start time) reads as dead', () => {
    const dir = tmpDir();
    beat(dir);
    const r = live(dir, START + 3_600_000);
    assert.equal(r.live, false);
    assert.equal(r.reason, 'pid-reused');
  });
});

describe('H3 the start-time margin', () => {
  it('1.9 s apart is the same process; 2.1 s apart is not', () => {
    const dir = tmpDir();
    beat(dir);
    assert.equal(live(dir, START + 1900).live, true);
    assert.equal(live(dir, START - 1900).live, true);
    assert.equal(live(dir, START + 2100).live, false);
  });
});

describe('H4 the beat age', () => {
  it('59 s old is live; 60 s and 61 s old are dead', () => {
    const dir = tmpDir();
    assert.equal(BEAT_MAX_AGE_MS, 60_000);
    beat(dir, { now: NOW - 59_000 });
    assert.equal(live(dir, START).live, true);
    beat(dir, { now: NOW - 60_000 });
    assert.equal(live(dir, START).live, false);
    beat(dir, { now: NOW - 61_000 });
    const r = live(dir, START);
    assert.equal(r.live, false);
    assert.equal(r.reason, 'stale');
  });
});

describe('H5 the process state', () => {
  it('a pid that is gone (null) and a failed read (unknown) are both dead', () => {
    const dir = tmpDir();
    beat(dir);
    assert.equal(live(dir, null).reason, 'gone');
    assert.equal(live(dir, 'unknown').reason, 'unknown');
    assert.equal(live(dir, null).live, false);
    assert.equal(live(dir, 'unknown').live, false);
  });
});

describe('H6 a bad file', () => {
  it('missing, damaged and wrongly shaped files read as dead and never throw', () => {
    const dir = tmpDir();
    assert.equal(live(dir, START).live, false);
    fs.writeFileSync(heartbeatPath(SID8, dir), '{not json');
    assert.equal(live(dir, START).live, false);
    for (const bad of [{ pid: '4242', pidStart: START, beatAt: NOW }, { pid: 4242, pidStart: 'x', beatAt: NOW }, { pid: 4242, pidStart: START }, [], null, 'text']) {
      fs.writeFileSync(heartbeatPath(SID8, dir), JSON.stringify(bad));
      assert.equal(live(dir, START).live, false, JSON.stringify(bad));
    }
    assert.equal(readHeartbeat(SID8, { dir }), null);
  });
  it('a pid that is not a positive whole number is dead', () => {
    const dir = tmpDir();
    for (const pid of [0, -1, 1.5]) {
      fs.writeFileSync(heartbeatPath(SID8, dir), JSON.stringify({ sid: SID, pid, pidStart: START, beatAt: NOW - 1000 }));
      assert.equal(live(dir, START).live, false, String(pid));
    }
  });
});

describe('H7 a beat in the future', () => {
  it('up to 5 s ahead is live (clock skew); more than 5 s ahead is dead', () => {
    const dir = tmpDir();
    beat(dir, { now: NOW + 4000 });
    assert.equal(live(dir, START).live, true);
    beat(dir, { now: NOW + 6000 });
    const r = live(dir, START);
    assert.equal(r.live, false);
    assert.equal(r.reason, 'future');
  });
});

describe('H8 the writer', () => {
  it('writes the file whole, leaves no temp file and reads back the same record', () => {
    const dir = tmpDir();
    beat(dir);
    assert.deepEqual(fs.readdirSync(dir), [`${SID8}.json`]);
    assert.deepEqual(readHeartbeat(SID8, { dir }), { sid: SID, pid: 4242, pidStart: START, beatAt: NOW - 5000 });
  });
  it('a second beat replaces the first', () => {
    const dir = tmpDir();
    beat(dir, { now: NOW - 50_000 });
    beat(dir, { now: NOW - 1000 });
    assert.equal(readHeartbeat(SID8, { dir }).beatAt, NOW - 1000);
  });
  it('an id that could leave the folder is refused', () => {
    const dir = tmpDir();
    for (const sid of ['../evil-evil', 'a/b-cccc-dddd', '', 'zz']) {
      assert.throws(() => writeHeartbeat({ sid, pid: 1, pidStart: START, now: NOW }, { dir }), /session id/);
    }
    assert.deepEqual(fs.readdirSync(dir), []);
  });
});

// Card coord-seat-wake-watch, ALSO point 1 (CodeRabbit CLI run 1 on coord-seat-send-b 818abbfe): a record whose sid is missing, or that does not start with
// the sid8 of its own file, must not read as live. Change that breaks it: readHeartbeat returns a record without checking sid against the file name.
describe('H10 the sid of the record belongs to the file', () => {
  const put = (dir, rec) => fs.writeFileSync(heartbeatPath(SID8, dir), JSON.stringify(rec));
  const good = { pid: 4242, pidStart: START, beatAt: NOW - 1000 };
  it('a record with no sid, a sid that is not a session id, or the sid of another session reads as dead', () => {
    const dir = tmpDir();
    for (const sid of [undefined, null, '', 42, 'bbbbbbbb', 'not-a-session-id', 'cccccccc-1111-4111-8111-111111111111', 'bbbbbbb-b1111-4111-8111-111111111111']) {
      put(dir, { sid, ...good });
      assert.equal(readHeartbeat(SID8, { dir }), null, `sid ${JSON.stringify(sid)} reads as no record`);
      const r = live(dir, START);
      assert.equal(r.live, false, `sid ${JSON.stringify(sid)}`);
      assert.equal(r.reason, 'no-heartbeat');
    }
  });
  it('the sid of this file, in either letter case, still reads as live', () => {
    const dir = tmpDir();
    put(dir, { sid: SID, ...good });
    assert.equal(live(dir, START).live, true);
    put(dir, { sid: SID.toUpperCase(), ...good });
    assert.equal(live(dir, START).live, true);
  });
});

describe('H9 the real start-time read', () => {
  it('this process is live with the real start time; an exited process is dead', () => {
    const dir = tmpDir();
    const start = realPidStart(process.pid);
    assert.equal(typeof start, 'number');
    writeHeartbeat({ sid: SID, pid: process.pid, pidStart: start, now: Date.now() }, { dir });
    assert.equal(isLive(SID8, { dir }).live, true);
    const child = spawnSync(process.execPath, ['-e', '0']);
    writeHeartbeat({ sid: SID, pid: child.pid, pidStart: start, now: Date.now() }, { dir });
    assert.equal(isLive(SID8, { dir }).live, false);
  });
});

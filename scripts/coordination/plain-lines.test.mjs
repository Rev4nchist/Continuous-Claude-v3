/**
 * plain-lines.test -- the plain line store of the Work tab (card aos-plain-lines).
 *
 *   node --test scripts/coordination/plain-lines.test.mjs
 *
 * Pure tests plus the CLI on temp files. Nothing here touches the live file ~/.claude/state/plain-lines/lines.json or the lane DB: the lanes come
 * from a JSON file, the store is a temp path. Each test names the change that breaks it. The listed ids below are made up.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyBatch,
  checkLine,
  lineHash,
  MAX_WORDS,
  planLanes,
  readStore,
  withLock,
  writeStore,
} from './plain-lines.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'plain-lines.mjs');
const FAKE_IDS = ['9000000123'];
const NOW = '2026-11-28T19:30:00.000Z';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plain-lines-'));
const lane = (id, over = {}) => ({ id, title: `Title ${id}`, scope: `Scope of ${id}`, state: 'ready', ...over });
const hashOf = (l) => lineHash(l.title, l.scope);
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

describe('lineHash', () => {
  it('H1 16 letters a to p, stable, and it moves with the title or the scope', () => {
    // Breaks when the hash ignores the title or the scope, or has another width, or holds a digit: a digit run in a stored hash can equal a
    // listed number and fail the strict scan of the file (seat ruling: the live file scans gate 0, strict 0).
    const a = lineHash('T', 'S');
    assert.match(a, /^[a-p]{16}$/);
    assert.equal(a, lineHash('T', 'S'));
    assert.notEqual(a, lineHash('T2', 'S'));
    assert.notEqual(a, lineHash('T', 'S2'));
  });

  it('H2 title and scope are joined with a NUL, so a moved word between them changes the hash; null scope is empty scope', () => {
    // Breaks when the two parts are joined with nothing: ('ab', '') would equal ('a', 'b').
    assert.notEqual(lineHash('ab', ''), lineHash('a', 'b'));
    assert.equal(lineHash('T', null), lineHash('T', ''));
    assert.equal(lineHash('T', undefined), lineHash('T', ''));
  });
});

describe('stored time', () => {
  it('H3 the time written by the command line has no milliseconds', () => {
    // Breaks when the stored time keeps its milliseconds: one batch writes one value to every row, and 3 digits can equal a listed number.
    const dir = tmp();
    const l = lane('a');
    const lanesFile = path.join(dir, 'lanes.json');
    const batch = path.join(dir, 'batch.json');
    const store = path.join(dir, 'lines.json');
    fs.writeFileSync(lanesFile, JSON.stringify({ lanes: [l] }));
    fs.writeFileSync(batch, JSON.stringify([{ id: 'a', hash: hashOf(l), line: 'A plain line.' }]));
    const r = spawnSync(process.execPath, [CLI, 'apply', batch, '--lanes-file', lanesFile, '--file', store], { encoding: 'utf8', env: { ...process.env, PLAIN_LINES_TEST: '1', PLAIN_LINES_LISTED_IDS: JSON.stringify(FAKE_IDS) } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(readStore(store).lines.a.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });
});

describe('checkLine', () => {
  it('C1 a plain sentence of up to 25 words passes; 26 words fail', () => {
    // Breaks when the cap is not 25 words or counts something else.
    assert.equal(MAX_WORDS, 25);
    assert.deepEqual(checkLine(words(25), FAKE_IDS), { ok: true });
    assert.deepEqual(checkLine(words(26), FAKE_IDS), { ok: false, reason: 'too long' });
  });

  it('C2 a blank, missing or non-string line fails', () => {
    // Breaks when an empty line is stored: the card would show nothing.
    for (const bad of ['', '   ', null, undefined, 42]) assert.deepEqual(checkLine(bad, FAKE_IDS), { ok: false, reason: 'empty' });
  });

  it('C3 a line with a listed id fails, and the reason names no id', () => {
    // Breaks when the scan is skipped, or the refusal text repeats the id it found.
    const r = checkLine('Fixes the review for 9000000123 in the engine.', FAKE_IDS);
    assert.deepEqual(r, { ok: false, reason: 'listed id' });
  });

  it('C4 a line with a line break or control character fails', () => {
    // Breaks when a multi-line text reaches the card front.
    assert.deepEqual(checkLine('one\ntwo', FAKE_IDS), { ok: false, reason: 'not one plain line' });
    assert.deepEqual(checkLine('one\u0007two', FAKE_IDS), { ok: false, reason: 'not one plain line' });
  });
});

describe('planLanes', () => {
  it('P1 an empty store lists every open lane as new; a done lane is left out', () => {
    // Breaks when a done lane is planned or a lane is dropped.
    const lanes = [lane('a'), lane('b', { state: 'done' }), lane('c')];
    const plan = planLanes(lanes, { version: 1, lines: {} });
    assert.deepEqual(plan.todo.map((t) => [t.id, t.why]), [['a', 'new'], ['c', 'new']]);
    assert.equal(plan.todo[0].hash, hashOf(lanes[0]));
    assert.equal(plan.current, 0);
  });

  it('P2 a lane whose stored hash still matches is current; a moved hash is listed as changed', () => {
    // Breaks when a matching lane is planned again, or a changed lane is not.
    const a = lane('a');
    const store = { version: 1, lines: { a: { hash: hashOf(a), line: 'x', at: NOW, by: 'batch' }, b: { hash: 'old', line: 'y', at: NOW, by: 'batch' } } };
    const plan = planLanes([a, lane('b')], store);
    assert.deepEqual(plan.todo.map((t) => [t.id, t.why]), [['b', 'changed']]);
    assert.equal(plan.current, 1);
  });

  it('P3 a holder line is never planned: a moved hash lists it as "holder line stale", nothing more', () => {
    // Breaks when the batch is allowed to plan a rewrite of a holder line.
    const store = { version: 1, lines: { a: { hash: 'old', line: 'mine', at: NOW, by: 'holder' } } };
    const plan = planLanes([lane('a')], store);
    assert.deepEqual(plan.todo, []);
    assert.deepEqual(plan.holderStale, ['a']);
  });

  it('P4 a keep-the-title record is current while its hash matches and planned again when it moves', () => {
    // Breaks when a keep record is asked for again on every plan, or never again after the lane changes.
    const a = lane('a');
    const keep = { version: 1, lines: { a: { hash: hashOf(a), line: null, keep: true, at: NOW, by: 'batch' } } };
    assert.deepEqual(planLanes([a], keep).todo, []);
    assert.equal(planLanes([lane('a', { title: 'New title' })], keep).todo.length, 1);
  });

  it('P5 the plan carries the title and the scope for the writer, and nothing else of the lane', () => {
    // Breaks when the rationale, the note or the holder reach the plan (the seat said: do not read the rationale).
    const l = lane('a', { rationale: 'SECRET_R', note: 'SECRET_N', owner_session_id: 'SECRET_S' });
    const text = JSON.stringify(planLanes([l], { version: 1, lines: {} }));
    assert.ok(!text.includes('SECRET_R') && !text.includes('SECRET_N') && !text.includes('SECRET_S'));
    assert.deepEqual(Object.keys(planLanes([l], { version: 1, lines: {} }).todo[0]).sort(), ['hash', 'id', 'scope', 'title', 'why']);
  });
});

describe('applyBatch', () => {
  const lanes = [lane('a'), lane('b')];
  const empty = () => ({ version: 1, lines: {} });

  it('A1 a row with the current hash is stored with the time and the writer "batch"', () => {
    // Breaks when the row is stored without its hash, time or writer.
    const r = applyBatch([{ id: 'a', hash: hashOf(lanes[0]), line: 'Shows the work of a lane.' }], lanes, empty(), FAKE_IDS, NOW);
    assert.deepEqual(r.written, ['a']);
    assert.deepEqual(r.store.lines.a, { hash: hashOf(lanes[0]), line: 'Shows the work of a lane.', at: NOW, by: 'batch' });
  });

  it('A2 a row whose hash no longer matches the lane is refused as "lane changed"', () => {
    // Breaks when a line written for an old lane text is stored on the new text.
    const r = applyBatch([{ id: 'a', hash: 'stale', line: 'ok line' }], lanes, empty(), FAKE_IDS, NOW);
    assert.deepEqual(r.written, []);
    assert.deepEqual(r.skipped, [{ id: 'a', reason: 'lane changed' }]);
  });

  it('A3 an id that is not an open lane is refused as "no such lane"', () => {
    // Breaks when a line is stored for a lane that does not exist.
    const r = applyBatch([{ id: 'zzz', hash: 'x', line: 'ok line' }], lanes, empty(), FAKE_IDS, NOW);
    assert.deepEqual(r.skipped, [{ id: 'zzz', reason: 'no such lane' }]);
  });

  it('A4 a holder line is never replaced', () => {
    // Breaks when the batch overwrites a line the holder wrote.
    const store = { version: 1, lines: { a: { hash: 'old', line: 'mine', at: NOW, by: 'holder' } } };
    const r = applyBatch([{ id: 'a', hash: hashOf(lanes[0]), line: 'batch line' }], lanes, store, FAKE_IDS, NOW);
    assert.deepEqual(r.skipped, [{ id: 'a', reason: 'holder line' }]);
    assert.equal(r.store.lines.a.line, 'mine');
  });

  it('A5 the same batch again writes nothing', () => {
    // Breaks when a rerun rewrites unchanged lines (a new time stamp would show as a write).
    const rows = [{ id: 'a', hash: hashOf(lanes[0]), line: 'Shows the work.' }];
    const first = applyBatch(rows, lanes, empty(), FAKE_IDS, NOW);
    const second = applyBatch(rows, lanes, first.store, FAKE_IDS, '2026-11-28T20:00:00.000Z');
    assert.deepEqual(second.written, []);
    assert.deepEqual(second.skipped, [{ id: 'a', reason: 'unchanged' }]);
    assert.deepEqual(second.store, first.store);
  });

  it('A6 a keep row stores the hash with no line and keep: true', () => {
    // Breaks when "the title says it" is stored as an empty line, or is asked for again.
    const r = applyBatch([{ id: 'a', hash: hashOf(lanes[0]), keep: true }], lanes, empty(), FAKE_IDS, NOW);
    assert.deepEqual(r.store.lines.a, { hash: hashOf(lanes[0]), line: null, keep: true, at: NOW, by: 'batch' });
  });

  it('A7 a bad row is refused with its reason and the good rows of the batch still write', () => {
    // Breaks when one bad row stops the whole batch, or a listed id reaches the store text.
    const rows = [
      { id: 'a', hash: hashOf(lanes[0]), line: 'Handles 9000000123 for the engine.' },
      { id: 'b', hash: hashOf(lanes[1]), line: 'Tracks the second lane.' },
    ];
    const r = applyBatch(rows, lanes, empty(), FAKE_IDS, NOW);
    assert.deepEqual(r.written, ['b']);
    assert.deepEqual(r.skipped, [{ id: 'a', reason: 'listed id' }]);
    assert.ok(!JSON.stringify(r.store).includes('9000000123'));
  });

  it('A8 extra fields of a row are ignored: only id, hash, line and keep count', () => {
    // Breaks when a row can set the writer or the time itself.
    const r = applyBatch([{ id: 'a', hash: hashOf(lanes[0]), line: 'A line.', by: 'holder', at: '1999-01-01' }], lanes, empty(), FAKE_IDS, NOW);
    assert.equal(r.store.lines.a.by, 'batch');
    assert.equal(r.store.lines.a.at, NOW);
  });

  it('A9 the input store is not changed', () => {
    // Breaks when apply edits the store it was given: a failed write would leave memory and disk apart.
    const store = empty();
    applyBatch([{ id: 'a', hash: hashOf(lanes[0]), line: 'A line.' }], lanes, store, FAKE_IDS, NOW);
    assert.deepEqual(store, empty());
  });
});

describe('store file', () => {
  it('F1 write then read gives the same store, and no temp file stays', () => {
    // Breaks when the write is not atomic (a temp file left, or a half file read).
    const dir = tmp();
    const file = path.join(dir, 'sub', 'lines.json');
    const store = { version: 1, lines: { a: { hash: 'h', line: 'x', at: NOW, by: 'batch' } } };
    writeStore(file, store);
    assert.deepEqual(readStore(file), store);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['lines.json']);
  });

  it('F2 a missing file is an empty store; a corrupt file throws and is never read as empty', () => {
    // Breaks when a corrupt file reads as empty: the next write would wipe every line.
    const dir = tmp();
    assert.deepEqual(readStore(path.join(dir, 'none.json')), { version: 1, lines: {} });
    const bad = path.join(dir, 'bad.json');
    fs.writeFileSync(bad, '{not json');
    assert.throws(() => readStore(bad), /not valid|unreadable/);
    fs.writeFileSync(bad, JSON.stringify({ version: 2, lines: {} }));
    assert.throws(() => readStore(bad), /version/);
  });

  it('F3 a second writer is refused while a fresh lock stands; a lock older than 5 minutes is taken over', () => {
    // Breaks when two batches write at once, or a dead lock blocks every later write.
    const dir = tmp();
    const file = path.join(dir, 'lines.json');
    const lock = `${file}.lock`;
    fs.writeFileSync(lock, JSON.stringify({ pid: 1, at: Date.now() }));
    assert.throws(() => withLock(file, () => 1), /locked/);
    fs.writeFileSync(lock, JSON.stringify({ pid: 1, at: Date.now() - 6 * 60_000 }));
    assert.equal(withLock(file, () => 'ran'), 'ran');
    assert.equal(fs.existsSync(lock), false);
  });

  it('F4 the lock is released when the work throws', () => {
    // Breaks when a failed write leaves the lock behind.
    const file = path.join(tmp(), 'lines.json');
    assert.throws(() => withLock(file, () => { throw new Error('boom'); }), /boom/);
    assert.equal(fs.existsSync(`${file}.lock`), false);
  });
});

describe('command line', () => {
  const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, PLAIN_LINES_TEST: '1', PLAIN_LINES_LISTED_IDS: JSON.stringify(FAKE_IDS) } });

  it('X1 plan reads the lanes file and the store file and prints one JSON document', () => {
    // Breaks when the plan needs the live board or the live file to run.
    const dir = tmp();
    const lanesFile = path.join(dir, 'lanes.json');
    fs.writeFileSync(lanesFile, JSON.stringify({ lanes: [lane('a'), lane('b', { state: 'done' })] }));
    const r = run(['plan', '--lanes-file', lanesFile, '--file', path.join(dir, 'lines.json')]);
    assert.equal(r.status, 0, r.stderr);
    const plan = JSON.parse(r.stdout);
    assert.deepEqual(plan.todo.map((t) => t.id), ['a']);
  });

  it('X2 apply refuses the live file without --live, and refuses to run with neither --file nor --live', () => {
    // Breaks when a test or a careless run writes the live file (the seat's word comes first).
    const dir = tmp();
    const batch = path.join(dir, 'batch.json');
    fs.writeFileSync(batch, JSON.stringify([]));
    const r = run(['apply', batch, '--lanes-file', path.join(dir, 'x.json')]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--file|--live/);
  });

  it('X3 apply writes the scratch file, prints the written and skipped lists, and a rerun writes nothing', () => {
    // Breaks when the CLI does not call the same apply, or a rerun changes the file.
    const dir = tmp();
    const l = lane('a');
    const lanesFile = path.join(dir, 'lanes.json');
    const store = path.join(dir, 'lines.json');
    const batch = path.join(dir, 'batch.json');
    fs.writeFileSync(lanesFile, JSON.stringify({ lanes: [l] }));
    fs.writeFileSync(batch, JSON.stringify([{ id: 'a', hash: hashOf(l), line: 'Shows what the lane is for.' }]));
    const first = run(['apply', batch, '--lanes-file', lanesFile, '--file', store]);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(JSON.parse(first.stdout).written, ['a']);
    const before = fs.readFileSync(store, 'utf8');
    const second = run(['apply', batch, '--lanes-file', lanesFile, '--file', store]);
    assert.deepEqual(JSON.parse(second.stdout).written, []);
    assert.equal(fs.readFileSync(store, 'utf8'), before);
  });

  it('X4 a batch file that is not an array exits 2 and writes nothing', () => {
    // Breaks when a bad batch file crashes after a partial write.
    const dir = tmp();
    const batch = path.join(dir, 'batch.json');
    fs.writeFileSync(batch, '{"not":"an array"}');
    const store = path.join(dir, 'lines.json');
    const r = run(['apply', batch, '--lanes-file', path.join(dir, 'l.json'), '--file', store]);
    assert.equal(r.status, 2);
    assert.equal(fs.existsSync(store), false);
  });

  // The board read takes LANE_CLI as another program only under PLAIN_LINES_TEST=1 (seat finding, 2026-11-28).
  const markerCli = (dir) => {
    const marker = path.join(dir, 'ran.txt');
    const cli = path.join(dir, 'fake-lane.mjs');
    fs.writeFileSync(cli, `import * as fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\nconsole.log(JSON.stringify({ lanes: [] }));\n`);
    return { marker, cli };
  };

  it('X5 LANE_CLI is ignored when PLAIN_LINES_TEST is not 1', () => {
    // Breaks when the board read takes LANE_CLI from the environment with no test gate: any set variable runs another program.
    const dir = tmp();
    const { marker, cli } = markerCli(dir);
    const env = { ...process.env, LANE_CLI: cli };
    delete env.PLAIN_LINES_TEST;
    spawnSync(process.execPath, [CLI, 'plan', '--file', path.join(dir, 'lines.json')], { encoding: 'utf8', env });
    assert.equal(fs.existsSync(marker), false);
  });

  it('X6 LANE_CLI still works under PLAIN_LINES_TEST=1', () => {
    // Breaks when the gate removes the seam for tests too.
    const dir = tmp();
    const { marker, cli } = markerCli(dir);
    const env = { ...process.env, LANE_CLI: cli, PLAIN_LINES_TEST: '1', PLAIN_LINES_LISTED_IDS: JSON.stringify(FAKE_IDS) };
    spawnSync(process.execPath, [CLI, 'plan', '--file', path.join(dir, 'lines.json')], { encoding: 'utf8', env });
    assert.equal(fs.existsSync(marker), true);
  });
});

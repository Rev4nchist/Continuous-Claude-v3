/**
 * compact-metrics.test -- the compact metrics probe (card compact-metrics-probe).
 * Every transcript here is MADE UP and written to a temp folder. No real transcript is read.
 *
 * How the report can fail, one test each:
 *   C1 a boundary copied into a second transcript (a fork) is counted twice
 *   C2 a boundary outside the local-day window is counted, or one at a local-day edge is dropped
 *   C3 a builder is called seat because its transcript names ANOTHER session's seat line
 *   C4 the first turn after a compact is a sidechain turn or a repeated message id
 *   C5 a block lands in the wrong group, or a bookkeeping record is counted as a block
 *   C6 a compact with no turn after it drags the hit rate to zero instead of being left out
 *   C7 a bad date or an unknown flag is accepted
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanTranscript, buildReport, parseArgs, median } from './compact-metrics.mjs';

const OPTS = { from: '2026-11-24', to: '2026-11-24', utcOffset: -6 };
let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-metrics-')); });
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const L = (o) => JSON.stringify(o);
const boundary = (uuid, ts, pre = 400000) => L({ type: 'system', subtype: 'compact_boundary', uuid, timestamp: ts, compactMetadata: { trigger: 'manual', preTokens: pre, postTokens: 50000, durationMs: 50000 } });
const turn = (id, ts, cc, cr, extra = {}) => L({ type: 'assistant', timestamp: ts, message: { id, model: 'm', usage: { input_tokens: 1, cache_creation_input_tokens: cc, cache_read_input_tokens: cr } }, ...extra });
const att = (type, body) => L({ type: 'attachment', attachment: { type, body } });
const write = (name, lines) => { const f = path.join(dir, name + '.jsonl'); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; };
const scan = async (files) => Promise.all(files.map(scanTranscript));

describe('compact-metrics', () => {
  it('C1 counts a boundary uuid once across two transcripts', async () => {
    const lines = [turn('a1', '2026-11-24T12:00:00Z', 10, 990), boundary('u-dup', '2026-11-24T12:05:00Z'), turn('a2', '2026-11-24T12:06:00Z', 900, 100)];
    const s = await scan([write('aaaaaaaa-1', lines), write('bbbbbbbb-2', lines)]);
    assert.equal(buildReport(s, OPTS).all.compacts, 1);
  });

  it('C2 applies the local-day window at both edges', async () => {
    // offset -6: local 11-24 runs from 11-24T06:00Z to 11-25T06:00Z
    const s = await scan([write('cccccccc-1', [
      boundary('in-start', '2026-11-24T06:00:01Z'), boundary('in-end', '2026-11-25T05:59:59Z'),
      boundary('out-before', '2026-11-24T05:59:59Z'), boundary('out-after', '2026-11-25T06:00:01Z'),
    ])]);
    const rep = buildReport(s, OPTS);
    assert.equal(rep.all.compacts, 2);
    assert.deepEqual(Object.keys(rep.all.per_day), ['2026-11-24']);
  });

  it('C3 marks seat only for the own session id', async () => {
    const seat = write('11111111-seat', [L({ type: 'user', message: { content: 'You are RE program seat #11111111' } }), boundary('s1', '2026-11-24T12:00:00Z')]);
    const builder = write('22222222-bld', [L({ type: 'user', message: { content: 'SEAT: x. You are RE program seat #11111111' } }), boundary('b1', '2026-11-24T12:00:00Z')]);
    const rep = buildReport(await scan([seat, builder]), OPTS);
    assert.equal(rep.by_role.seat.compacts, 1);
    assert.equal(rep.by_role.builder.compacts, 1);
  });

  it('C4 takes the first main-thread turn and ignores sidechain and repeated ids', async () => {
    const f = write('dddddddd-1', [
      turn('p', '2026-11-24T11:59:00Z', 1, 99), boundary('u4', '2026-11-24T12:00:00Z'),
      turn('side', '2026-11-24T12:00:05Z', 5000, 0, { isSidechain: true }),
      turn('first', '2026-11-24T12:00:10Z', 800, 200), turn('first', '2026-11-24T12:00:11Z', 1, 1),
      turn('second', '2026-11-24T12:00:20Z', 10, 990),
    ]);
    const rep = buildReport(await scan([f]), OPTS);
    assert.equal(rep.all.first_turn.cache_creation_median, 800);
    assert.equal(rep.all.first_turn.cache_read_median, 200);
  });

  it('C5 groups blocks by record type and skips bookkeeping records', async () => {
    const f = write('eeeeeeee-1', [
      turn('p', '2026-11-24T11:59:00Z', 1, 99), boundary('u5', '2026-11-24T12:00:00Z'),
      L({ type: 'user', isCompactSummary: true, message: { content: 'x'.repeat(4000) } }),
      att('instructions', 'y'.repeat(8000)), att('skill_listing', 'z'.repeat(2000)),
      att('hook_success', 'h'.repeat(400)), att('date', 'd'.repeat(40)),
      L({ type: 'prompt_snapshot', big: 'q'.repeat(100000) }), L({ type: 'last-prompt', big: 'q'.repeat(100000) }),
      turn('first', '2026-11-24T12:00:10Z', 1000, 0),
    ]);
    const b = buildReport(await scan([f]), OPTS).all.first_turn_blocks_est_tokens_median;
    assert.ok(b.summary >= 1000 && b.summary < 1100, `summary ${b.summary}`);
    assert.ok(b.instructions >= 2000 && b.instructions < 2100, `instructions ${b.instructions}`);
    assert.ok(b.skill_listing >= 500 && b.skill_listing < 600);
    assert.ok(b.hooks >= 100 && b.hooks < 150);
    assert.ok(b.other_attachments < 50, `other ${b.other_attachments}`);
  });

  it('C6 leaves a compact with no turn after it out of the hit rate', async () => {
    const f = write('ffffffff-1', [
      turn('p', '2026-11-24T11:00:00Z', 1, 99), boundary('with', '2026-11-24T11:30:00Z'), turn('n', '2026-11-24T11:31:00Z', 750, 250),
      boundary('without', '2026-11-24T13:00:00Z'),
    ]);
    const rep = buildReport(await scan([f]), OPTS);
    assert.equal(rep.all.compacts, 2);
    assert.equal(rep.all.first_turn.n, 1);
    assert.ok(Math.abs(rep.all.first_turn.hit_rate_mean - 0.25) < 0.001);
  });

  it('C7 rejects a bad date and an unknown flag', () => {
    assert.throws(() => parseArgs(['--from', '11-24']), /YYYY-MM-DD/);
    assert.throws(() => parseArgs(['--nope']), /unknown argument/);
    assert.equal(parseArgs(['--json']).json, true);
    assert.equal(median([3, 1, 2]), 2);
  });
});

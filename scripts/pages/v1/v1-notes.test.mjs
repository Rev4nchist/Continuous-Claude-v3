/**
 * v1-notes.test.mjs -- card pages-v1-join-count. The v1 notes file (v1-notes.json): { tests: { "<id>": { status, evidence_ref, evidence_at } } }.
 * N1 a status override needs evidence_at. N2 a clock time in the evidence text fails and a due time in the data does not.
 * N3 the facts clock stamps evidence_at. N4 saveV1Notes writes one file or none. N5 the today-notes save is untouched (A2 tests).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkV1Notes, stampV1Notes } from './v1-render.mjs';
import { saveV1Notes } from '../save-notes.mjs';
import { fixtureData } from './fixture.mjs';

const STATUSES = ['met', 'met', 'met', 'met', 'met', 'met', 'partial', 'partial', ...Array(8).fill('not_met')];
const FACTS = { day: { date: '2026-12-06' }, asof: { chicago: '2026-12-06 14:20', iso: '2026-12-06T20:20:00.000Z', tz: 'America/Chicago' } };
const ASOF_MS = Date.parse('2026-12-06T20:20:00.000Z');

describe('N1 to N3: the notes check and the stamp', () => {
  it('N1 an override with no evidence_at fails and names the id', () => {
    const data = fixtureData(STATUSES);
    const problems = checkV1Notes({ tests: { 'coord.1': { status: 'met', evidence_ref: 'a reference' } } }, data);
    assert.ok(problems.some((p) => /coord\.1/.test(p) && /evidence_at/.test(p)));
    assert.deepEqual(checkV1Notes({ tests: { 'coord.1': { status: 'met', evidence_ref: 'a reference', evidence_at: ASOF_MS } } }, data), []);
  });
  it('N1b an override with no evidence_ref, or an unknown status, fails', () => {
    const data = fixtureData(STATUSES);
    assert.ok(checkV1Notes({ tests: { 'coord.1': { status: 'met', evidence_at: 1 } } }, data).some((p) => /evidence_ref/.test(p)));
    assert.ok(checkV1Notes({ tests: { 'coord.1': { status: 'done', evidence_ref: 'r', evidence_at: 1 } } }, data).some((p) => /status/.test(p)));
  });
  it('N3 stampV1Notes sets evidence_at from the facts clock and replaces a typed one', () => {
    const stamped = stampV1Notes({ tests: { 'coord.1': { status: 'met', evidence_ref: 'r', evidence_at: 5 } } }, FACTS);
    assert.equal(stamped.tests['coord.1'].evidence_at, ASOF_MS);
  });
});

describe('M1 to M4: the four findings of CLI run 1 on PR for card pages-v1-join-count', () => {
  const ID = '0123456789abcdef0123456789abcdef01234567';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1m-'));
  const write = (name, v) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const data = write('data.json', fixtureData(STATUSES));
  const facts = write('facts.json', FACTS);
  const lists = { listA: [ID], setB: new Set(), minInt: 7, hide: null };

  it('M1 a listed id in evidence_ref is masked in the saved file', () => {
    const notes = write('m1.json', { tests: { 'coord.1': { status: 'met', evidence_ref: `merge ${ID} done` } } });
    const out = path.join(dir, 'm1-out.json');
    const r = saveV1Notes({ notes, data, facts, out, ids: [ID], lists });
    assert.equal(r.code, 0);
    assert.ok(!fs.readFileSync(out, 'utf8').includes(ID));
  });
  it('M2 the strict scan stops a listed id the mask missed: the old file stays, no temp file is left, the message names no id', () => {
    const notes = write('m2.json', { tests: { 'coord.1': { status: 'met', evidence_ref: `merge ${ID} done` } } });
    const sub = path.join(dir, 'm2');
    fs.mkdirSync(sub);
    const out = path.join(sub, 'v1-notes.json');
    fs.writeFileSync(out, '{"old":true}');
    const r = saveV1Notes({ notes, data, facts, out, ids: [], lists });
    assert.equal(r.code, 1);
    assert.match(r.err, /scan/);
    assert.ok(!r.err.includes(ID));
    assert.equal(fs.readFileSync(out, 'utf8'), '{"old":true}');
    assert.deepEqual(fs.readdirSync(sub), ['v1-notes.json']);
  });
  it('M3 a readable data file with no tests list is code 1, not a crash', () => {
    const notes = write('m3.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'ref' } } });
    for (const bad of [{ foo: 1 }, { tests: 'x' }, []]) {
      const r = saveV1Notes({ notes, data: write('m3-data.json', bad), facts, out: path.join(dir, 'm3-out.json'), ids: [], lists });
      assert.equal(r.code, 1);
      assert.match(r.err, /data/);
    }
  });
  it('C2 an entry of data.tests that is not an object with a string id is code 1, not a crash', () => {
    const notes = write('c2.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'ref' } } });
    for (const [i, bad] of [[null], [{}], [{ id: 5 }], ['x']].entries()) {
      const r = saveV1Notes({ notes, data: write('c2-data.json', { tests: bad }), facts, out: path.join(dir, `c2-out-${i}.json`), ids: [], lists });
      assert.equal(r.code, 1, JSON.stringify(bad));
      assert.match(r.err, /data/);
    }
  });
  it('M4 a tests value that is not an object is code 1 and nothing is saved', () => {
    for (const [i, bad] of [[], null, '', 0, false].entries()) {
      const notes = write('m4.json', { tests: bad });
      const out = path.join(dir, `m4-out-${i}.json`);
      const r = saveV1Notes({ notes, data, facts, out, ids: [], lists });
      assert.equal(r.code, 1, `tests = ${JSON.stringify(bad)}`);
      assert.equal(fs.existsSync(out), false);
    }
  });
});

describe('N2 and N4: saveV1Notes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1n-'));
  const write = (name, v) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const data = write('data.json', fixtureData(STATUSES));
  const facts = write('facts.json', FACTS);
  const NONE = { ids: [], lists: { listA: [], setB: new Set(), minInt: 7, hide: null } };

  it('N2 a clock time in the evidence text fails; a due time in the data does not', () => {
    const bad = write('bad.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'the doctor run at 07:50' } } });
    const r = saveV1Notes({ notes: bad, data, facts, out: path.join(dir, 'out-bad.json'), ...NONE });
    assert.equal(r.code, 1);
    assert.match(r.err, /clock time/);
    assert.equal(fs.existsSync(path.join(dir, 'out-bad.json')), false);
    const ok = write('ok.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'merge 027ff2dd' } } });
    assert.equal(saveV1Notes({ notes: ok, data, facts, out: path.join(dir, 'out-ok.json'), ...NONE }).code, 0, 'the fixture data has a due of 12-12 09:00');
  });
  it('N4 a good save stamps evidence_at; a failed check writes nothing', () => {
    const notes = write('good.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'merge 027ff2dd', evidence_at: 7 } } });
    const out = path.join(dir, 'saved.json');
    const r = saveV1Notes({ notes, data, facts, out, ...NONE });
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).tests['coord.1'].evidence_at, ASOF_MS);
    const unknown = write('unknown.json', { tests: { 'nope.9': { status: 'met', evidence_ref: 'r' } } });
    const out2 = path.join(dir, 'saved2.json');
    assert.equal(saveV1Notes({ notes: unknown, data, facts, out: out2, ...NONE }).code, 1);
    assert.equal(fs.existsSync(out2), false);
  });
});

describe('B1 card 1: the links of the notes are checked against the data', () => {
  const data = fixtureData(STATUSES);
  const w = (over) => ({ wins: { 1: { title: data.arrays.wins[0][0], test_ids: ['coord.1'], basis: 'reading', ...over } } });
  const d = (over) => ({ decisions: { 1: { title: data.arrays.dec[0][0], ruled_at: '2026-12-05', ruling: 'Yes', ...over } } });
  const fails = (notes, re) => { const p = checkV1Notes(notes, data); assert.ok(p.some((x) => re.test(x)), JSON.stringify(notes) + ' -> ' + JSON.stringify(p)); };

  it('L1 good links pass, with and without a tests block', () => {
    assert.deepEqual(checkV1Notes({ ...w(), ...d(), reopen: 'text' }, data), []);
  });
  it('L2 a win link with a moved title, an unknown test, no test, an unknown basis or an unknown row fails', () => {
    fails(w({ title: 'Another title' }), /wins\.1.*title/);
    fails(w({ test_ids: ['nope.9'] }), /wins\.1.*nope\.9/);
    fails(w({ test_ids: [] }), /wins\.1.*test_ids/);
    fails(w({ basis: 'guess' }), /wins\.1.*basis/);
    fails({ wins: { 99: { title: 'x', test_ids: ['coord.1'], basis: 'reading' } } }, /wins\.99/);
  });
  const road = (over, key = '1.1') => ({ roadmap: { [key]: { title: data.arrays.phases[0].i[0][1], test_id: 'coord.1', basis: 'reading', ...over } } });
  it('R5 a roadmap link names one row, its title, and exactly one of a known test or a lane id', () => {
    assert.deepEqual(checkV1Notes(road(), data), []);
    assert.deepEqual(checkV1Notes(road({ test_id: undefined, lane_id: 'some-lane' }), data), []);
    fails(road({ title: 'Another title' }), /roadmap\.1\.1.*title/);
    fails(road({}, '1.99'), /roadmap\.1\.99/);
    fails(road({}, '1'), /roadmap\.1:/);
    fails(road({ test_id: 'nope.9' }), /roadmap\.1\.1.*nope\.9/);
    fails(road({ test_id: undefined }), /roadmap\.1\.1.*one of test_id or lane_id/);
    fails(road({ lane_id: 'some-lane' }), /roadmap\.1\.1.*one of test_id or lane_id/);
    fails(road({ test_id: undefined, lane_id: { toString: 1 } }), /roadmap\.1\.1.*lane_id/);
    fails(road({ test_id: undefined, lane_id: 'Not A Lane' }), /roadmap\.1\.1.*lane_id/);
    fails(road({ basis: 'guess' }), /roadmap\.1\.1.*basis/);
    fails({ roadmap: [] }, /roadmap/);
  });
  it('H1 a history date is a real date of a known block', () => {
    assert.deepEqual(checkV1Notes({ history: { old: '2026-12-05', rev: '2026-12-05' } }, data), []);
    fails({ history: { old: 'soon' } }, /history\.old/);
    fails({ history: { proc: '2026-12-05' } }, /history\.proc/);
    fails({ history: [] }, /history/);
  });
  it('H2 a written date is a real date of a known text block', () => {
    assert.deepEqual(checkV1Notes({ written: { roadmap: '2026-12-06', evidence: '2026-12-06' } }, data), []);
    fails({ written: { roadmap: 'today' } }, /written\.roadmap/);
    fails({ written: { evidence: '2026-02-30' } }, /written\.evidence/);
    fails({ written: { wins: '2026-12-06' } }, /written\.wins/);
    fails({ written: [] }, /written/);
  });
  it('C1 an evidence_at that is a number but not a date is refused', () => {
    for (const at of [1e20, -1e20]) assert.ok(checkV1Notes({ tests: { 'coord.1': { status: 'met', evidence_ref: 'r', evidence_at: at } } }, data).some((p) => /coord.1.*evidence_at/.test(p)), String(at));
  });
  it('C2 a masked title that fits two rows is refused, for a win and for a roadmap item', () => {
    const two = fixtureData(STATUSES);
    const mask = (s) => s.replace(/\d{3}/g, 'xxx');
    two.arrays.wins[0][0] = 'Title 111';
    two.arrays.wins[1][0] = 'Title 222';
    two.arrays.phases[0].i[0][1] = 'Item 333';
    two.arrays.phases[1].i[0][1] = 'Item 444';
    const notes = { wins: { 1: { title: 'Title xxx', test_ids: ['coord.1'], basis: 'reading' } }, roadmap: { '1.1': { title: 'Item xxx', test_id: 'coord.1', basis: 'reading' } } };
    const problems = checkV1Notes(notes, two, mask);
    assert.ok(problems.some((p) => /wins.1.*title/.test(p)), JSON.stringify(problems));
    assert.ok(problems.some((p) => /roadmap.1.1.*title/.test(p)), JSON.stringify(problems));
    two.arrays.wins[1][0] = 'Another row';
    two.arrays.phases[1].i[0][1] = 'Another item';
    assert.deepEqual(checkV1Notes(notes, two, mask), [], 'one fit only: the masked title passes');
  });
  it('L4 a test id that is not text is a reason, not a throw', () => {
    for (const bad of [{ toString: 1 }, ['coord.1'], 5, null]) {
      assert.doesNotThrow(() => fails(w({ test_ids: [bad] }), /wins\.1.*test_ids/), JSON.stringify(bad));
    }
  });
  it('L3 a ruling with a moved title, a date that is no date, or no text fails', () => {
    fails(d({ title: 'Another title' }), /decisions\.1.*title/);
    fails(d({ ruled_at: 'yesterday' }), /decisions\.1.*ruled_at/);
    fails(d({ ruled_at: '2026-13-40' }), /decisions\.1.*ruled_at/);
    fails(d({ ruling: ' ' }), /decisions\.1.*ruling/);
    fails({ decisions: [] }, /decisions/);
  });
});

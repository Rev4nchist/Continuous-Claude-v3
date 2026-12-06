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

describe('N2 and N4: saveV1Notes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v1n-'));
  const write = (name, v) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const data = write('data.json', fixtureData(STATUSES));
  const facts = write('facts.json', FACTS);

  it('N2 a clock time in the evidence text fails; a due time in the data does not', () => {
    const bad = write('bad.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'the doctor run at 07:50' } } });
    const r = saveV1Notes({ notes: bad, data, facts, out: path.join(dir, 'out-bad.json') });
    assert.equal(r.code, 1);
    assert.match(r.err, /clock time/);
    assert.equal(fs.existsSync(path.join(dir, 'out-bad.json')), false);
    const ok = write('ok.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'merge 027ff2dd' } } });
    assert.equal(saveV1Notes({ notes: ok, data, facts, out: path.join(dir, 'out-ok.json') }).code, 0, 'the fixture data has a due of 12-12 09:00');
  });
  it('N4 a good save stamps evidence_at; a failed check writes nothing', () => {
    const notes = write('good.json', { tests: { 'coord.1': { status: 'met', evidence_ref: 'merge 027ff2dd', evidence_at: 7 } } });
    const out = path.join(dir, 'saved.json');
    const r = saveV1Notes({ notes, data, facts, out });
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).tests['coord.1'].evidence_at, ASOF_MS);
    const unknown = write('unknown.json', { tests: { 'nope.9': { status: 'met', evidence_ref: 'r' } } });
    const out2 = path.join(dir, 'saved2.json');
    assert.equal(saveV1Notes({ notes: unknown, data, facts, out: out2 }).code, 1);
    assert.equal(fs.existsSync(out2), false);
  });
});

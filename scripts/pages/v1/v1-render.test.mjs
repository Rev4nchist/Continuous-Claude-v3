/**
 * v1-render.test.mjs -- card pages-v1-join-count. Synthetic data only (fixture.mjs); no v1 text.
 * R1 one count function and a typed heading. R2 the join by id when the test order differs. R3 an unknown id.
 * R4 findDataBlock. R5 asofText. R6 forScript.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { countTests, joinById, checkCounts, checkV1Notes, findDataBlock, asofText, forScript } from './v1-render.mjs';
import { fixtureArrays, fixtureData, page } from './fixture.mjs';
import { extractV1 } from './extract-check.mjs';

/** 16 tests in garea order: 6 met, 2 partial, 8 not met. */
const STATUSES = ['met', 'met', 'met', 'met', 'met', 'met', 'partial', 'partial', ...Array(8).fill('not_met')];

describe('R1: one count function, and a typed heading must agree with it', () => {
  it('R1 data with 6 met and 2 partial fails a heading that says 8 and 1', () => {
    const data = fixtureData(STATUSES);
    const counted = countTests(data, {});
    assert.deepEqual(counted, { met: 6, partial: 2, not_met: 8, total: 16 });
    const problems = checkCounts({ met: 8, partial: 1 }, counted);
    assert.ok(problems.some((p) => /met/.test(p)) && problems.some((p) => /partial/.test(p)), 'both fields are named');
    assert.deepEqual(checkCounts({ met: 6, partial: 2, not_met: 8, total: 16 }, counted), []);
  });
  it('R1b a note that changes a status moves the count', () => {
    const data = fixtureData(STATUSES);
    const notes = { tests: { 'coord.1': { status: 'met', evidence_ref: 'ref', evidence_at: 1 } } };
    const counted = countTests(data, notes);
    assert.equal(counted.met + counted.partial + counted.not_met, 16);
    assert.equal(counted.met, 7, 'coord.1 was not met');
  });
});

describe('R2 and R3: join by id', () => {
  it('R2 a different test order between areas and garea still joins by name', () => {
    const a = fixtureArrays();
    a.areas[0].t.reverse();
    const tests = joinById(extractV1(page(a)), {});
    const t1 = tests.find((t) => t.id === 'guards.1');
    const t2 = tests.find((t) => t.id === 'guards.2');
    assert.equal(t1.definition, 'Definition guards 0');
    assert.equal(t2.definition, 'Definition guards 1');
    assert.equal(tests.length, 16);
  });
  it('R2b two tests with one name in an area cannot be joined and fail', () => {
    const a = fixtureArrays();
    a.garea[0].t[1][0] = a.garea[0].t[0][0];
    a.areas[0].t[1][0] = a.areas[0].t[0][0];
    assert.throws(() => extractV1(page(a)), (e) => e.array === 'garea' || e.array === 'areas');
  });
  it('R3 a note for an id the data does not have fails and names the id', () => {
    const data = fixtureData(STATUSES);
    const problems = checkV1Notes({ tests: { 'nope.9': { status: 'met', evidence_ref: 'ref', evidence_at: 1 } } }, data);
    assert.ok(problems.some((p) => /nope\.9/.test(p)));
  });
});

describe('R4 to R6: the copies of the finish-line helpers', () => {
  it('R4 findDataBlock matches a json data script with the attributes in either order', () => {
    const a = '<script type="application/json" id="data">{"a":1}</script>';
    const b = '<script id="data" type="application/json">{"a":1}</script>';
    assert.equal(findDataBlock(a)[2], '{"a":1}');
    assert.equal(findDataBlock(b)[2], '{"a":1}');
    assert.equal(findDataBlock('<script>let a=1</script>'), null);
  });
  it('R4b findDataBlock does not take data-id or data-type for id or type', () => {
    const wrong = '<script data-id="data" data-type="application/json">{"wrong":1}</script>';
    const right = '<script id="data" type="application/json">{"right":1}</script>';
    assert.equal(findDataBlock(wrong + right)[2], '{"right":1}');
    assert.equal(findDataBlock(wrong), null);
  });
  it('R5 asofText reads the facts clock, and says so when there is none', () => {
    const facts = { asof: { chicago: '2026-12-06 14:20', iso: '2026-12-06T20:20:00.000Z', tz: 'America/Chicago' } };
    assert.equal(asofText(facts), 'Sunday 6 December 2026 · as of 14:20 CST');
    assert.equal(asofText({}), 'Time not checked');
  });
  it('R6 forScript leaves no closing script tag and parses back to the same value', () => {
    const v = { a: '</script><b>', c: [1, 'x'] };
    const text = forScript(v);
    assert.ok(!/<\/script/i.test(text));
    assert.deepEqual(JSON.parse(text), v);
  });
});

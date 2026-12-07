/**
 * v1-template.test.mjs -- card pages-v1-template. Synthetic data only (fixture.mjs); no v1 text.
 * T1 the template is a fragment with one marker. T2 renderV1 fills it and the data block parses back. T3 no typed time, no table.
 * T4 one day scale and the today marker from the facts clock. T5 counts from countTests only. T6 the pin of an area (and T6b the year).
 * T6c dueDay. T7 the footer.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { countTests, findDataBlock, asofText, dueDay, makeDayScale, buildView, renderV1 } from './v1-render.mjs';
import { extractV1 } from './extract-check.mjs';
import { fixtureArrays, page } from './fixture.mjs';

const TEMPLATE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'v1-template.html');
const readTemplate = () => fs.readFileSync(TEMPLATE_FILE, 'utf8');
const facts = (chicago, iso) => ({
  day: { date: chicago.slice(0, 10) },
  asof: { chicago, iso, tz: 'America/Chicago' },
  sources: [{ name: 'clock', ok: true }, { name: 'lane-export', ok: true, read_at: '2026-12-06T20:00:00.000Z' }, { name: 'git', ok: false }],
});
const FACTS = facts('2026-12-06 14:20', '2026-12-06T20:20:00.000Z');
const TYPED_TIME = /(?<![T\d:])\d{1,2}:\d{2}(?![:\d])/;

/** Fixture data with garea rows replaced: rows = { areaKey: [[status, due], [status, due]] }. */
function dataWith(rows) {
  const a = fixtureArrays();
  for (const g of a.garea) for (const [j, r] of (rows[g.k] || []).entries()) { g.t[j][1] = r[0]; g.t[j][2] = r[1]; }
  return extractV1(page(a));
}
const pinOf = (view, key) => view.areas.find((x) => x.key === key).pin;

describe('T1 and T2: the template is a fragment, and renderV1 fills it', () => {
  it('T1 one data marker inside the json data script; no doctype, html, head or body', () => {
    const t = readTemplate();
    assert.equal((t.match(/@@DATA@@/g) || []).length, 1);
    assert.ok(findDataBlock(t)[2].includes('@@DATA@@'));
    for (const bad of [/<!doctype/i, /<html/i, /<head/i, /<body/i]) assert.ok(!bad.test(t), String(bad));
  });
  it('T2 the data block of the fragment parses back to the view and no marker is left', () => {
    const data = dataWith({});
    const notes = {};
    const html = renderV1(FACTS, data, notes, readTemplate());
    assert.ok(!html.includes('@@DATA@@'));
    assert.deepEqual(JSON.parse(findDataBlock(html)[2]), JSON.parse(JSON.stringify(buildView(FACTS, data, notes))));
  });
  it('T2b a template with no marker or two markers fails', () => {
    const data = dataWith({});
    assert.throws(() => renderV1(FACTS, data, {}, '<script type="application/json" id="data">{}</script>'), /marker/);
    assert.throws(() => renderV1(FACTS, data, {}, '<script type="application/json" id="data">@@DATA@@ @@DATA@@</script>'), /marker/);
  });
});

describe('T3 to T5: no typed time or table, one day scale, counts from one function', () => {
  it('T3 the template and the fragment hold no typed clock time and no table', () => {
    const t = readTemplate();
    assert.ok(!TYPED_TIME.test(t));
    assert.ok(!/<table/i.test(t));
    // The build line of the footer is the one clock time on the page and it is printed from the facts clock, so it is cut out before the scan.
    const html = renderV1(FACTS, dataWith({}), {}, t).replace(asofText(FACTS), '');
    assert.ok(!TYPED_TIME.test(html));
  });
  it('T4 makeDayScale is linear from start to end, and the today marker comes from the facts clock', () => {
    const s = makeDayScale(0, 26);
    assert.equal(s(0), '0.00%');
    assert.equal(s(13), '50.00%');
    assert.equal(s(26), '100.00%');
    const data = dataWith({});
    const v1 = buildView(FACTS, data, {});
    assert.equal(v1.scale.start_date, '2026-12-05');
    assert.equal(v1.scale.end_date, '2026-12-12');
    assert.equal(v1.today_pct, '14.29%');
    const v2 = buildView(facts('2026-12-08 09:00', '2026-12-08T15:00:00.000Z'), data, { today: '2026-12-11' });
    assert.equal(v2.today_pct, '42.86%', 'moves with the clock; a typed date in the notes changes nothing');
  });
  it('T5 the counts and the next three reads come from the data, not from typed text', () => {
    const data = dataWith({});
    const v = buildView(FACTS, data, {});
    assert.deepEqual(v.counts, countTests(data, {}));
    assert.deepEqual(v.next_reads.map((r) => r.id), ['guards.2', 'context.2', 'continuity.2']);
    assert.ok(!/\d+\s+of\s+\d+/.test(readTemplate()), 'no typed count heading in the template');
  });
});

describe('T6 and T7: pins, due days and the footer', () => {
  it('T6 the pin of an area is the latest due day of its open tests; met tests and "Done" give none', () => {
    const data = dataWith({
      pr: [['met', '12-08'], ['not_met', '12-15']],
      apps: [['met', '12-09'], ['met', '12-10']],
      review: [['partial', 'Done'], ['partial', '12-10 [S]']],
    });
    const v = buildView(FACTS, data, {});
    assert.equal(pinOf(v, 'pr').date, '2026-12-15');
    assert.equal(pinOf(v, 'apps'), null);
    assert.equal(pinOf(v, 'review').date, '2026-12-10');
    assert.equal(v.scale.end_date, '2026-12-15');
  });
  it('T6b with asof 12-20 a due day of 01-09 is a pin in the next year', () => {
    const data = dataWith({ coord: [['met', '12-12'], ['not_met', '01-09']] });
    const v = buildView(facts('2026-12-20 10:00', '2026-12-20T16:00:00.000Z'), data, {});
    assert.equal(pinOf(v, 'coord').date, '2027-01-09');
    assert.equal(v.scale.end_date, '2027-01-09');
  });
  it('T6d the scale starts at the start day of the schema, in the year before when the clock is in early January', () => {
    const v = buildView(facts('2027-01-03 10:00', '2027-01-03T16:00:00.000Z'), dataWith({}), {});
    assert.equal(v.scale.start_date, '2026-12-05');
  });
  it('T6c dueDay reads the date at the start of a text and rolls the year by the clock', () => {
    const asof = '2026-12-06';
    assert.equal(dueDay('12-12 [S]', asof), '2026-12-12');
    assert.equal(dueDay('12-31 re-read', asof), '2026-12-31');
    assert.equal(dueDay('Today', asof), '2026-12-06');
    assert.equal(dueDay('Done', asof), null);
    assert.equal(dueDay('Run once', asof), null);
    assert.equal(dueDay('13-01', asof), null);
    assert.equal(dueDay('02-30', asof), null);
    assert.equal(dueDay('06-30', asof), '2026-06-30', 'six months before is the same year');
    assert.equal(dueDay('05-30', asof), '2027-05-30', 'more than six months before is the next year');
    assert.equal(dueDay('01-09', '2026-12-20'), '2027-01-09');
  });
  it('T8 an empty next-reads list says "No upcoming dated read is open"', () => {
    const t = readTemplate();
    assert.ok(t.includes('No upcoming dated read is open'));
    assert.ok(!t.includes('No dated read is open'));
  });
  it('T9 the drawn pin is clamped to 0..100 percent, keeps the real date and is marked overdue', () => {
    const s = makeDayScale(10, 20);
    assert.equal(s(5), '0.00%');
    assert.equal(s(25), '100.00%');
    const data = dataWith({ pr: [['not_met', '12-01'], ['met', '12-08']], apps: [['partial', '12-09'], ['met', '12-10']] });
    const v = buildView(FACTS, data, {});
    assert.deepEqual(pinOf(v, 'pr'), { date: '2026-12-01', pct: '0.00%', overdue: true });
    assert.equal(pinOf(v, 'apps').overdue, false);
  });
  it('T10 the bar is green only when every test is met; an open area with no date has its own state', () => {
    const data = dataWith({
      apps: [['met', '12-09'], ['met', '12-10']],
      review: [['partial', 'Done'], ['partial', 'Done']],
      pr: [['not_met', '12-10'], ['met', '12-08']],
    });
    const v = buildView(FACTS, data, {});
    const state = (k) => v.areas.find((a) => a.key === k).state;
    assert.equal(state('apps'), 'met');
    assert.equal(state('review'), 'open_undated');
    assert.equal(state('pr'), 'open');
  });
  it('T11 dueDay picks the year that puts the date nearest the as-of date, in both directions', () => {
    assert.equal(dueDay('12-12', '2027-01-03'), '2026-12-12');
    assert.equal(dueDay('01-09', '2026-12-20'), '2027-01-09');
    const v = buildView(facts('2027-01-03 10:00', '2027-01-03T16:00:00.000Z'), dataWith({ coord: [['not_met', '12-12'], ['met', '12-08']] }), {});
    assert.deepEqual(pinOf(v, 'coord'), { date: '2026-12-12', pct: '24.14%', overdue: true });
  });
  it('T7 the footer holds the build line and each source with its state', () => {
    const v = buildView(FACTS, dataWith({}), {});
    assert.equal(v.footer.built, asofText(FACTS));
    assert.deepEqual(v.footer.sources, [
      { name: 'clock', state: 'ok' },
      { name: 'lane-export', state: 'ok', read_at: '2026-12-06T20:00:00.000Z' },
      { name: 'git', state: 'not checked' },
    ]);
  });
});

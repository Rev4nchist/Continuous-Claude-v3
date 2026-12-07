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

/*
 * Card pages-v1-sections (B1 card 1): P4 wins, P6 decisions, P7 reopen rule, the pin date as visible text, a title.
 * The inline script of the template runs here against a small stand-in for document: the tests read the text a viewer would see.
 */
function drawn(html) {
  const make = (tag) => ({ tag, className: '', textContent: '', title: '', href: '', style: {}, kids: [], appendChild(k) { this.kids.push(k); return k; } });
  const byId = new Map();
  const document = {
    createElement: make,
    getElementById: (id) => { if (!byId.has(id)) byId.set(id, make('#' + id)); return byId.get(id); },
  };
  document.getElementById('data').textContent = findDataBlock(html)[2];
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
  new Function('document', script)(document);
  const text = (n) => [n.textContent, ...n.kids.map(text)].filter(Boolean).join(' ');
  const find = (n, pred) => [...(pred(n) ? [n] : []), ...n.kids.flatMap((k) => find(k, pred))];
  return { of: (id) => text(document.getElementById(id)), links: (id) => find(document.getElementById(id), (n) => n.tag === 'a') };
}

describe('B1 card 1: wins, decisions, reopen rule, pin date and title', () => {
  const data = dataWith({ pr: [['not_met', '12-01'], ['met', '12-08']] });
  const title = (name, n) => data.arrays[name][n - 1][0];
  const win = (n, test_ids) => ({ title: title('wins', n), test_ids, basis: 'reading' });
  const notes = () => ({
    wins: { 1: win(1, ['apps.1']), 2: win(2, ['apps.1', 'apps.2']) },
    decisions: { 1: { title: title('dec', 1), ruled_at: '2026-12-05', ruling: 'Adopt it' } },
    reopen: 'A card needs a real reason.',
  });
  const met = (v) => { v.tests = { 'apps.1': { status: 'met', evidence_ref: 'r', evidence_at: 1 } }; return v; };

  it('W1 a win state comes from its linked tests: all met, some, none; a win with no link says so', () => {
    const all = met(notes());
    all.tests['apps.2'] = { status: 'met', evidence_ref: 'r', evidence_at: 1 };
    const none = notes();
    none.tests = { 'apps.1': { status: 'not_met', evidence_ref: 'r', evidence_at: 1 }, 'apps.2': { status: 'not_met', evidence_ref: 'r', evidence_at: 1 } };
    const some = met(notes());
    some.tests['apps.2'] = { status: 'not_met', evidence_ref: 'r', evidence_at: 1 };
    const states = (n) => buildView(FACTS, data, n).wins.map((w) => w.state);
    assert.deepEqual(states(all).slice(0, 3), ['met', 'met', 'not_linked']);
    assert.equal(states(some)[1], 'partial');
    assert.equal(states(none)[1], 'not_met');
  });
  it('W2 the page draws each win with its state, and says when a link is only a reading', () => {
    const page_ = drawn(renderV1(FACTS, data, met(notes()), readTemplate()));
    const wins = page_.of('v1-wins');
    assert.ok(wins.includes(title('wins', 1)) && wins.includes('Met') && wins.includes('Not linked'), wins);
    assert.ok(wins.includes('Tests linked by reading, not confirmed'), wins);
    assert.ok(!wins.includes(data.arrays.wins[0][2]), 'the proof sentence with its dates is not drawn');
  });
  it('D1 a decision with ruled_at is not open: it is a dated line, and the open count is computed', () => {
    const v = buildView(FACTS, data, notes());
    assert.ok(!v.decisions.open.some((d) => d.title === title('dec', 1)));
    assert.deepEqual(v.decisions.ruled.map((d) => [d.title, d.ruled_at, d.ruling]), [[title('dec', 1), '2026-12-05', 'Adopt it']]);
    assert.equal(v.decisions.open.length, data.arrays.dec.length - 1);
    const page_ = drawn(renderV1(FACTS, data, notes(), readTemplate()));
    assert.ok(!page_.of('v1-open').includes(title('dec', 1)));
    assert.ok(page_.of('v1-open-head').includes(String(data.arrays.dec.length - 1)));
    assert.ok(page_.of('v1-ruled').includes('2026-12-05') && page_.of('v1-ruled').includes('Adopt it'));
  });
  it('R1 the reopen rule is drawn with a link to All lane progress and no count of lanes', () => {
    const page_ = drawn(renderV1(FACTS, data, notes(), readTemplate(), { progress: 'https://claude.ai/artifact/PROGRESS' }));
    assert.ok(page_.of('v1-reopen').includes('A card needs a real reason.'));
    assert.deepEqual(page_.links('v1-reopen').map((a) => [a.href, a.textContent]), [['https://claude.ai/artifact/PROGRESS', 'All lane progress']]);
  });
  it('P1 the pin date and "overdue" are visible text, not only a tooltip', () => {
    const page_ = drawn(renderV1(FACTS, data, {}, readTemplate()));
    assert.ok(page_.of('v1-areas').includes('2026-12-01, overdue'), page_.of('v1-areas'));
  });
  it('A1 each area carries its tests for the drawer: definition, start text, evidence, and a dated proof only for a note', () => {
    const noted = { tests: { 'apps.1': { status: 'met', evidence_ref: 'merge of the fix', evidence_at: Date.parse('2026-12-06T02:00:00Z') } } };
    const [first, second] = buildView(FACTS, data, { ...noted, written: { evidence: '2026-12-06' } }).areas.find((a) => a.key === 'apps').tests;
    assert.deepEqual(
      [first.definition, first.baseline, first.evidence, first.status, first.proof],
      ['Definition apps 0', 'Epsilon', null, 'met', { ref: 'merge of the fix', date: '2026-12-05' }],
      'the proof date is the Chicago day of evidence_at',
    );
    assert.equal(second.proof, null);
    assert.equal(second.evidence, 'Zeta', 'a test with no note keeps the dated evidence of the data');
  });
  it('A2 the page draws the tests of an area inside a drawer that starts closed', () => {
    const noted = { tests: { 'apps.1': { status: 'met', evidence_ref: 'merge of the fix', evidence_at: Date.parse('2026-12-06T12:00:00Z') } } };
    const areas = drawn(renderV1(FACTS, data, { ...noted, written: { evidence: '2026-12-04' } }, readTemplate())).of('v1-areas');
    for (const part of ['Definition apps 0', 'Epsilon', 'Zeta', 'apps.1', 'Evidence, as written 2026-12-04: Zeta', 'Proof, 2026-12-06: merge of the fix']) assert.ok(areas.includes(part), `${part} in ${areas}`);
    assert.equal(areas.split('Proof, ').length - 1, 1, 'a test with no note has no proof line');
    assert.ok(readTemplate().includes("el('details'"), 'a details element, closed until the reader opens it');
  });
  const item = (p, i) => data.arrays.phases[p - 1].i[i - 1];
  const road = () => ({
    roadmap: {
      '1.1': { title: item(1, 1)[1], test_id: 'apps.1', basis: 'reading' },
      '1.2': { title: item(1, 2)[1], lane_id: 'real-lane', basis: 'record' },
      '1.3': { title: item(1, 3)[1], lane_id: 'ghost-lane', basis: 'record' },
    },
  });
  const exported = { lanes: { export_at: '2026-12-06T20:00:00.000Z', not_found: ['ghost-lane'] } };

  it('P5a a test link takes the test status, a lane link says only found or not found, no link means no status', () => {
    const items = buildView(FACTS, data, met(road()), exported).roadmap[0].items;
    assert.deepEqual(items.map((i) => i.link), [
      { kind: 'test', id: 'apps.1', status: 'met', basis: 'reading' },
      { kind: 'lane', id: 'real-lane', found: true, basis: 'record' },
      { kind: 'lane', id: 'ghost-lane', found: false, basis: 'record' },
    ]);
    assert.equal(buildView(FACTS, data, road()).roadmap[0].items[1].link.found, null, 'no export: not checked');
    assert.equal(buildView(FACTS, data, {}, exported).roadmap[0].items[0].link, null);
  });
  it('P5b the page draws the rail and never the status typed in the data', () => {
    const rail = drawn(renderV1(FACTS, data, met({ ...road(), written: { roadmap: '2026-12-04' } }), readTemplate(), exported)).of('v1-roadmap');
    assert.ok(drawn(renderV1(FACTS, data, { written: { roadmap: '2026-12-04' } }, readTemplate())).of('v1-roadmap-written').includes('as written 2026-12-04'));
    for (const part of [item(1, 1)[1], item(1, 1)[2], item(1, 1)[3], item(1, 1)[4], data.arrays.phases[0].g, data.arrays.phases[0].x, 'apps.1', 'Met', 'real-lane: in the lane export', 'ghost-lane: not found in the lane export']) assert.ok(rail.includes(part), `${part} in ${rail}`);
    assert.ok(!rail.includes(item(1, 1)[0]), 'the typed status of the data');
    const bare = drawn(renderV1(FACTS, data, {}, readTemplate())).of('v1-roadmap');
    assert.ok(!/\b(Met|In part|Not met|Not linked)\b/.test(bare), 'an unlinked item shows no status: ' + bare);
  });
  it('P8 each history block is closed, dated by the notes, and left out with a line when it has no date', () => {
    const page_ = drawn(renderV1(FACTS, data, { history: { old: '2026-12-05' } }, readTemplate()));
    const history = page_.of('v1-history');
    assert.ok(history.includes('2026-12-05') && history.includes(data.arrays.old[0][0]) && history.includes(data.arrays.old[0][3]), history);
    assert.ok(!history.includes(data.arrays.rev[0][0]), 'a block with no date is not shown');
    assert.ok(history.includes('not dated'), history);
    assert.deepEqual(buildView(FACTS, data, {}).history.map((b) => [b.key, b.date, b.rows.length]), [['old', null, 0], ['rev', null, 0]]);
  });
  it('A3 a note with no usable evidence_at gives no proof date, never the day of the build', () => {
    for (const at of [undefined, 'x', NaN]) {
      const noted = { tests: { 'apps.1': { status: 'met', evidence_ref: 'r', evidence_at: at } } };
      assert.equal(buildView(FACTS, data, noted).areas.find((a) => a.key === 'apps').tests[0].proof.date, null, String(at));
    }
  });
  it('P8b each cell of a history row has the name of its column', () => {
    const history = drawn(renderV1(FACTS, data, { history: { old: '2026-12-05', rev: '2026-12-05' } }, readTemplate())).of('v1-history');
    const [old, rev] = [data.arrays.old[0], data.arrays.rev[0]];
    for (const part of [`Verdict: ${old[1]}`, `New form: ${old[2]}`, `Why: ${old[3]}`, `When: ${rev[1]}`, `Now: ${rev[2]}`]) assert.ok(history.includes(part), `${part} in ${history}`);
  });
  it('W3 text of the data with no written date is not drawn and not in the page', () => {
    const html = renderV1(FACTS, data, {}, readTemplate());
    const page_ = drawn(html);
    const phase = data.arrays.phases[0];
    for (const hidden of [phase.g, phase.x, item(1, 1)[2], item(1, 1)[3]]) assert.ok(!html.includes(hidden), hidden);
    assert.ok(page_.of('v1-roadmap').includes(item(1, 1)[1]) && page_.of('v1-roadmap').includes(item(1, 1)[4]), 'titles and dates stay');
    assert.ok(page_.of('v1-roadmap-written').includes('not dated, left out'), page_.of('v1-roadmap-written'));
    assert.ok(!page_.of('v1-areas').includes('Zeta') && !page_.of('v1-areas').includes('Evidence'), page_.of('v1-areas'));
  });
  it('P3 the page paints its own ground in both themes: the host paints white, so light text would vanish in dark mode', () => {
    // On body, not only on the 980 px column: a wide screen would keep white bands beside it.
    assert.match(readTemplate(), /@media \(prefers-color-scheme: dark\) \{ body \{ background: #12161f; \} \}/);
  });
  it('P2 the fragment has the title of its page', () => {
    assert.ok(readTemplate().includes('<title>CCv3 v1 Done</title>'));
  });
});

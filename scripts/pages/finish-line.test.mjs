import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { asofText, applyFacts, renderFinish, findDataBlock, MARKER } from './finish-line-render.mjs';
import { finishFacts } from './collect-facts.mjs';
import { loadFinishInputs } from './build-pages.mjs';

const winter = { asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' } };
const summer = { asof: { iso: '2026-07-14T19:05:00Z', chicago: '2026-07-14 14:05', tz: 'America/Chicago' } };

test('the as-of line comes from the clock: weekday, date, time and the zone name of that day', () => {
  assert.equal(asofText(winter, { asof: 'typed by hand' }), 'Tuesday 1 December 2026 · as of 12:00 CST');
  assert.equal(asofText(summer, { asof: 'typed by hand' }), 'Tuesday 14 July 2026 · as of 14:05 CDT');
});

test('finishFacts reads each lane state and band, and the board status and end lanes of each goal', () => {
  const rows = [{ id: 'a', state: 'done', band: 'P2' }, { id: 'b', state: 'ready', band: null }];
  const projects = [
    { key: 'one', name: 'Alpha', terminal_total: 2, terminal_done: 1 },
    { key: 'two', name: 'Beta', terminal_total: 2, terminal_done: 2 },
    { key: 'three', name: 'Gamma', terminal_total: 0, terminal_done: 0 },
  ];
  const f = finishFacts(rows, projects);
  assert.deepEqual(f.lanes, { a: { state: 'done', band: 'P2' }, b: { state: 'ready', band: null } });
  assert.deepEqual(f.goals, [
    { name: 'Alpha', status: 'open', terminal: '1 of 2' },
    { name: 'Beta', status: 'done', terminal: '2 of 2' },
    { name: 'Gamma', status: 'no end set', terminal: 'none' },
  ]);
});

test('applyFacts lays the board status and end lanes over a goal and keeps its hand-kept words', () => {
  const criteria = { goals: [{ name: 'Alpha', status: 'done', terminal: '9 of 9', place: 'Later', note: 'kept' }, { name: 'Lost', status: 'open', terminal: '1 of 2', place: 'x', note: 'y' }], areas: [] };
  const facts = { finish: { lanes: {}, goals: [{ name: 'Alpha', status: 'open', terminal: '1 of 2' }] } };
  const { data, notChecked } = applyFacts(criteria, facts);
  assert.deepEqual(data.goals[0], { name: 'Alpha', status: 'open', terminal: '1 of 2', place: 'Later', note: 'kept' });
  assert.deepEqual(notChecked, ['Lost']);
});

test('applyFacts sets each needed card from the lane export: new when it has no lane, the live band, done from the state', () => {
  const needed = [
    { id: 'a', what: 'w', days: 1, band: 'P0', exists: false },
    { id: 'b', what: 'w', days: 1, band: 'P2', exists: true },
    { id: 'zzz', what: 'w', days: 1, band: 'P1', exists: true },
  ];
  const criteria = { goals: [], areas: [{ key: 'k', needed }] };
  const facts = { finish: { lanes: { a: { state: 'done', band: 'P2' }, b: { state: 'ready', band: 'P1' } }, goals: [] } };
  const n = applyFacts(criteria, facts).data.areas[0].needed;
  assert.deepEqual(n[0], { id: 'a', what: 'w', days: 1, band: 'P2', exists: true, done: true });
  assert.deepEqual(n[1], { id: 'b', what: 'w', days: 1, band: 'P1', exists: true, done: false });
  assert.deepEqual(n[2], { id: 'zzz', what: 'w', days: 1, band: 'P1', exists: false, done: false });
});

test('with no finish facts the hand-kept criteria stay as written and every goal reads not checked', () => {
  const criteria = { goals: [{ name: 'Alpha', status: 'done', terminal: '9 of 9', place: 'p', note: 'n' }], areas: [{ key: 'k', needed: [{ id: 'a', exists: true }] }] };
  const { data, notChecked } = applyFacts(criteria, { asof: winter.asof });
  assert.deepEqual(data.goals[0], criteria.goals[0]);
  assert.deepEqual(data.areas[0].needed[0], { id: 'a', exists: true });
  assert.deepEqual(notChecked, ['Alpha']);
});

test('renderFinish puts the data in the template, takes the as-of line from the clock and never lets text end the script block', () => {
  const template = `<title>x</title><script type="application/json" id="data">${MARKER}</script><script>1</script>`;
  const criteria = { asof: 'typed by hand', goals: [], areas: [], lede: 'evil </script><b>x</b>' };
  const html = renderFinish(winter, criteria, template);
  assert.ok(!html.includes(MARKER));
  assert.ok(!html.includes('</script><b>'), 'the text cannot end the data block');
  const m = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html);
  const data = JSON.parse(m[1]);
  assert.equal(data.asof, 'Tuesday 1 December 2026 · as of 12:00 CST');
  assert.equal(data.lede, 'evil </script><b>x</b>');
});

const withDir = (fn) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfl-inputs-')); try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };
const writeInputs = (dir, template = `<title>x</title><script type="application/json" id="data">${MARKER}</script>`) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'criteria.json'), JSON.stringify({ goals: [], areas: [] }));
  fs.writeFileSync(path.join(dir, 'template.html'), template);
};

test('loadFinishInputs reads the criteria and the template from .claudedocs/finish-line of the root, which the repo keeps out of git', () => withDir((root) => {
  writeInputs(path.join(root, '.claudedocs', 'finish-line'));
  const r = loadFinishInputs([], root);
  assert.equal(r.err, undefined);
  assert.deepEqual(r.criteria, { goals: [], areas: [] });
  assert.ok(r.template.includes(MARKER));
}));

test('loadFinishInputs takes --criteria and --template over the default', () => withDir((root) => {
  writeInputs(path.join(root, 'elsewhere'));
  const r = loadFinishInputs(['--criteria', path.join(root, 'elsewhere', 'criteria.json'), '--template', path.join(root, 'elsewhere', 'template.html')], root);
  assert.equal(r.err, undefined);
  assert.deepEqual(r.criteria, { goals: [], areas: [] });
}));

test('a missing criteria file is one clear error line that names the path and says the file is kept out of the repo', () => withDir((root) => {
  const r = loadFinishInputs([], root);
  assert.ok(r.err, 'an error is returned');
  assert.ok(!r.err.includes('\n'), 'one line');
  assert.ok(r.err.includes(path.join(root, '.claudedocs', 'finish-line', 'criteria.json')));
  assert.match(r.err, /kept out of the repo/);
}));

test('a template with no data marker or two markers is an error, and so is a criteria file that is not JSON', () => withDir((root) => {
  const dir = path.join(root, '.claudedocs', 'finish-line');
  writeInputs(dir, '<title>no marker</title>');
  assert.match(loadFinishInputs([], root).err, /marker/);
  writeInputs(dir, `${MARKER}${MARKER}`);
  assert.match(loadFinishInputs([], root).err, /marker/);
  writeInputs(dir);
  fs.writeFileSync(path.join(dir, 'criteria.json'), '{not json');
  assert.match(loadFinishInputs([], root).err, /not valid JSON/);
}));

test('(b) findDataBlock finds the data script with type and id in either order, and nothing else', () => {
  const body = '{"a":1}';
  assert.equal(findDataBlock(`<script type="application/json" id="data">${body}</script>`)?.[1], body);
  assert.equal(findDataBlock(`<script id="data" type="application/json">${body}</script>`)?.[1], body);
  assert.equal(findDataBlock(`<script id="other" type="application/json">${body}</script>`), null);
  assert.equal(findDataBlock(`<script id="data">${body}</script>`), null, 'a script with no JSON type is not the data block');
});

test('(b) loadFinishInputs takes a template with id before type and refuses a marker outside the data element, naming the template', () => withDir((root) => {
  const dir = path.join(root, '.claudedocs', 'finish-line');
  writeInputs(dir, `<script id="data" type="application/json">${MARKER}</script>`);
  assert.equal(loadFinishInputs([], root).err, undefined);
  writeInputs(dir, `<p>${MARKER}</p><script type="application/json" id="data">{}</script>`);
  const r = loadFinishInputs([], root);
  assert.match(r.err, /data element/);
  assert.ok(r.err.includes(path.join(dir, 'template.html')), 'names the template file');
}));

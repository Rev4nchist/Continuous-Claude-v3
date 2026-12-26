import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { typedTimes, scrubDeep, build, holdSpan, holdLine } from './build-pages.mjs';
import * as BP from './build-pages.mjs'; // namespace: a missing export fails its own test, not the whole file
import { renderToday } from './today-render.mjs';
import { extractV1 } from './v1/extract-check.mjs';
import { countTests, findDataBlock } from './v1/v1-render.mjs';
import { fixtureArrays, page } from './v1/fixture.mjs';
import { DATASET_REL, EVAL_CONFIG_REL, readIdList } from '../coordination/board-mask.mjs';
import * as TR from './today-render.mjs'; // namespace: a missing export fails its own test, not the whole file
import { saveNotes, saveV1Notes, main as saveNotesMain } from './save-notes.mjs';

test('a clock time typed in a notes field is found with its path, and a plain number is not', () => {
  const hits = typedTimes({ headline: 'Lands by 14:30 today', sessions: { a: { goal: 'ship 3 cards' } }, not_today: ['wait until 9:05'] });
  assert.deepEqual(hits, ['notes.headline', 'notes.not_today[0]']);
});

test('scrubDeep masks a listed sha in a nested string and leaves keys and plain text alone', () => {
  const ids = ['0123456789abcdef0123456789abcdef01234567'];
  const r = scrubDeep({ lands: [{ sha: ids[0], note: 'plain text' }] }, ids);
  assert.equal(r.masked, 1);
  assert.equal(r.value.lands[0].note, 'plain text');
  assert.ok(!JSON.stringify(r.value).includes(ids[0]));
});

test('renderToday escapes markup in lane titles and prints a stuck line only when a trigger is set', () => {
  const base = {
    asof: { iso: '2026-12-01T16:00:00Z', chicago: '2026-12-01 10:00', tz: 'America/Chicago' },
    day: { date: '2026-12-01', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, sources: [],
    board: { asks: { count: 1, oldest_days: 2, rows: [{ id: 'x', title: '<b>bad</b>', band: null, age_days: 2 }] }, sessions: [], new_cards: 0 },
    stuck: [],
  };
  const calm = renderToday(base, {});
  assert.ok(!calm.includes('<b>bad</b>') && calm.includes('&lt;b&gt;bad&lt;/b&gt;'));
  assert.ok(!calm.includes('class="stuck"'));
  assert.ok(renderToday({ ...base, stuck: [{ kind: 'lapsed-lease', n: 2 }] }, {}).includes('class="stuck"'));
});

test('a run with a typed time in the notes stops before any file is written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgu-build-'));
  try {
    fs.writeFileSync(path.join(dir, 'facts.json'), '{}');
    fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify({ headline: 'done by 17:45' }));
    const r = build(['--facts', path.join(dir, 'facts.json'), '--notes', path.join(dir, 'notes.json'), '--out', path.join(dir, 'out')]);
    assert.equal(r.code, 1);
    assert.match(r.err, /clock time is typed/);
    assert.equal(fs.existsSync(path.join(dir, 'out')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an event outside the page day prints with its date, an event on the page day prints the time only', () => {
  const facts = {
    asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' },
    day: { date: '2026-12-01', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, sources: [], stuck: [],
    board: {
      asks: { count: 0, oldest_days: 0, rows: [] }, new_cards: 0,
      sessions: [
        { lane: 'old-lane', holder: 'h', title: 't', last_work_at: '2026-11-11T01:27:00Z' },
        { lane: 'new-lane', holder: 'h', title: 't', last_work_at: '2026-12-01T15:05:00Z' },
      ],
    },
  };
  const html = renderToday(facts, {});
  assert.ok(html.includes('<td>11-10 19:27</td>'));
  assert.ok(html.includes('<td>09:05</td>'));
});

test('the footer prints the lane export time apart from the clock time', () => {
  const facts = {
    asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' },
    day: { date: '2026-12-01', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, stuck: [],
    sources: [{ name: 'clock', ok: true, read_at: '2026-12-01T18:00:00Z' }, { name: 'lane-export', ok: true, read_at: '2026-12-01T16:00:00Z' }],
    board: { asks: { count: 0, oldest_days: 0, rows: [] }, new_cards: 0, sessions: [] },
  };
  assert.ok(renderToday(facts, {}).includes('lane-export ok (exported 10:00)'));
});

test('the retired Finish Line page refuses with one line that names v1 Done, and nothing is built', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgu-retired-'));
  try {
    fs.writeFileSync(path.join(dir, 'facts.json'), '{}');
    for (const pages of ['finish', 'today,finish']) {
      const out = path.join(dir, `out-${pages.replace(',', '-')}`);
      const r = build(['--facts', path.join(dir, 'facts.json'), '--out', out, '--pages', pages]);
      assert.equal(r.code, 1, pages);
      assert.match(r.err, /Finish Line page is retired/, pages);
      assert.match(r.err, /v1 Done/, pages);
      assert.equal(r.err.includes('\n'), false, pages);
      assert.equal(fs.existsSync(out), false, pages);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a page name from the object prototype is a usage error, not a throw', () => {
  const r = build(['--facts', 'x.json', '--out', 'y', '--pages', 'constructor']);
  assert.equal(r.code, 2);
  assert.match(r.err, /unknown page: constructor/);
});

test('an open tap with no lane ask is not shown as none waiting, and the stale banner rechecks at the deadline', () => {
  const facts = {
    asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' },
    day: { date: '2026-12-01', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, sources: [], stuck: [],
    board: { asks: { count: 0, oldest_days: 0, rows: [] }, new_cards: 0, sessions: [] },
  };
  const html = renderToday(facts, { open_taps: [{ text: 'one tap' }] });
  assert.ok(html.includes('<b>1</b>wait on you<br><span>1 open tap, no lane ask</span>'));
  assert.ok(!html.includes('none waiting'));
  assert.ok(renderToday(facts, {}).includes('none waiting'));
  assert.ok(html.includes('setTimeout(chk') && html.includes('visibilitychange'));
});

test('(d) renderToday does not throw when the lane export failed and facts.board is unset; it says not checked', () => {
  const facts = {
    asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' },
    day: { date: '2026-12-01', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, stuck: [],
    sources: [{ name: 'clock', ok: true, read_at: '2026-12-01T18:00:00Z' }, { name: 'lane-export', ok: false, read_at: null }],
  };
  const html = renderToday(facts, {});
  assert.ok(html.includes('lane-export not checked'));
  assert.ok(/lane (facts|export)[^<]*not checked/i.test(html));
});

test('(d2) with no lane export the open taps from the notes file still show with their count, and only the lane asks read not checked', () => {
  const facts = {
    asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' },
    day: { date: '2026-12-01', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, stuck: [],
    sources: [{ name: 'lane-export', ok: false, read_at: null }],
  };
  const html = renderToday(facts, { open_taps: [{ text: 'Pick the band for card X', recommendation: 'P2' }] });
  assert.ok(html.includes('Pick the band for card X'), 'the open tap text is on the page');
  assert.ok(html.includes('Open taps the seat typed (1)'), 'the open-tap group keeps its count');
  assert.ok(html.includes('Recommended: P2'));
  assert.ok(/Lane asks[^<]*<\/p>\s*<p>Not checked/.test(html) || html.includes('Lane asks: not checked'), 'the lane-ask group reads not checked');
  assert.ok(html.includes('<b>1</b>wait on you'), 'the wait tile counts the open tap');
  const none = renderToday(facts, {});
  assert.ok(none.includes('<b>not checked</b>wait on you'), 'with no tap and no export the tile stays not checked');
});

const LAND_SHA = 'c4c3c12a32707b2c9d1e4f5a6b7c8d9e0f1a2b3c';
const landFacts = () => ({
  asof: { iso: '2026-12-01T18:00:00Z', chicago: '2026-12-01 12:00', tz: 'America/Chicago' },
  day: { date: '2026-12-01', why: 'today' }, taps: { count: 0 }, runs: null, stuck: [], sources: [],
  lands: [{ merged_at: '2026-12-01T17:00:00Z', pr: 866, lanes: ['x'], ci: 'green', sha: LAND_SHA }],
  board: { asks: { count: 0, oldest_days: 0, rows: [] }, sessions: [], new_cards: 0 },
});

test('the Lands table shows a short sha of 8 characters, not the whole commit id', () => {
  const html = renderToday(landFacts(), {});
  assert.ok(html.includes('<code>c4c3c12a</code>'), 'the Commit cell holds the 8 character sha');
  assert.ok(!html.includes(LAND_SHA), 'the 40 character sha is not on the page');
});

test('a hit inside a sha cell holds back the whole cell, never text in the middle of the sha', () => {
  const line = '<tr><td>10:00</td><td><code>c4c3c12a327be</code></td></tr>';
  const col = line.indexOf('327') + 1;
  assert.equal(holdSpan(line, col), '<tr><td>10:00</td><td><code>held back</code></td></tr>');
});

test('a hit in plain text still holds back only the digit run', () => {
  const line = '<p>PR 327 landed</p>';
  assert.equal(holdSpan(line, line.indexOf('327') + 1), '<p>PR held back landed</p>');
  assert.equal(holdSpan('<p>no digits here</p>', 4), null);
});

test('holdLine: a hit on an 8 character sha that starts with a hex letter holds back the whole cell', () => {
  const line = '<tr><td>10:00</td><td><code>abcdef01</code></td></tr>';
  const r = holdLine(line, [line.indexOf('abcdef01') + 1]);
  assert.equal(r.line, '<tr><td>10:00</td><td><code>held back</code></td></tr>');
  assert.equal(r.n, 1);
});

test('holdLine: two hits in one code cell hold the cell once and leave the text after it alone', () => {
  const line = `<td><code>${'x'.repeat(25)}327-866</code></td><td>12 cards</td>`;
  const r = holdLine(line, [line.indexOf('327') + 1, line.indexOf('866') + 1]);
  assert.equal(r.line, '<td><code>held back</code></td><td>12 cards</td>');
  assert.equal(r.n, 1);
});

test('holdLine: hits in two cells and in plain text each hold back only their own place', () => {
  const line = '<td><code>a327b866</code></td><td>PR 555 landed</td><td><code>cafe9123</code></td>';
  const cols = [line.indexOf('327') + 1, line.indexOf('555') + 1, line.indexOf('9123') + 1];
  const r = holdLine(line, cols);
  assert.equal(r.line, '<td><code>held back</code></td><td>PR held back landed</td><td><code>held back</code></td>');
  assert.equal(r.n, 3);
});

/*
 * save-notes (card pages-today-notes-file): /pages-update writes the notes only in its run folder; the Agentic OS home reads a fixed path.
 * save-notes checks the notes, stamps the day from the facts, masks listed ids and writes the file atomically.
 *
 * Ways it can fail (one test each):
 *   S1 a good notes file is not written, or loses a tap, a recommendation or another field
 *   S2 a typed time is written (the build rejects it, so the home must too), or the old file is changed by the refusal
 *   S3 an open tap that is a bare string is written: the home reads { text, recommendation } objects
 *   S4 open_taps is missing or not a list and the file is written anyway
 *   S5 a listed id reaches the file
 *   S6 facts without a day are accepted: the file would carry no day, and the home could not tell old notes from new
 *   S7 the model sets "day" itself and it reaches the file
 *   S8 a missing or broken notes file writes something
 *   S9 a temp file is left behind, or a missing folder is not made
 */
const SN_FACTS = { day: { date: '2026-12-02', why: 'today' }, asof: { iso: '2026-12-02T13:00:00Z', chicago: '2026-12-02 07:00', tz: 'America/Chicago' } };
const SN_NOTES = {
  headline: 'Two lands waiting on a tap',
  open_taps: [{ text: 'Land PR 899 after CI.', recommendation: 'Land it when the builder asks.' }, { text: 'Pick the review for PR 900.' }],
  asks: { 'some-card': 'Park it for a week.' },
};
function snDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgu-save-notes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function snWrite(dir, notes, facts = SN_FACTS) {
  fs.writeFileSync(path.join(dir, 'notes.json'), typeof notes === 'string' ? notes : JSON.stringify(notes));
  fs.writeFileSync(path.join(dir, 'facts.json'), JSON.stringify(facts));
  return { notes: path.join(dir, 'notes.json'), facts: path.join(dir, 'facts.json'), out: path.join(dir, 'state', 'today-notes.json'), ids: [] };
}

test('S1 save-notes writes the notes with every tap, recommendation and field, and the day from the facts', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, SN_NOTES);
  const r = saveNotes(a);
  assert.equal(r.code, 0);
  const saved = JSON.parse(fs.readFileSync(a.out, 'utf8'));
  assert.deepEqual(saved.open_taps, SN_NOTES.open_taps);
  assert.deepEqual(saved.asks, SN_NOTES.asks);
  assert.equal(saved.headline, SN_NOTES.headline);
  assert.equal(saved.day, '2026-12-02');
});

test('S2 a typed time stops the save with the build message and leaves the old file byte for byte', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, { ...SN_NOTES, headline: 'done by 17:45' });
  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  fs.writeFileSync(a.out, '{"old":true}');
  const r = saveNotes(a);
  assert.equal(r.code, 1);
  assert.match(r.err, /clock time is typed/);
  assert.equal(fs.readFileSync(a.out, 'utf8'), '{"old":true}');
});

test('S3 an open tap that is a bare string stops the save', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, { ...SN_NOTES, open_taps: ['Land PR 899.'] });
  const r = saveNotes(a);
  assert.equal(r.code, 1);
  assert.match(r.err, /open_taps/);
  assert.equal(fs.existsSync(a.out), false);
});

test('S4 open_taps missing, not a list, or a tap with no text stops the save', (t) => {
  for (const bad of [{ headline: 'h' }, { open_taps: 'none' }, { open_taps: [{ recommendation: 'r' }] }, { open_taps: [{ text: '  ' }] }, { open_taps: [null] }]) {
    const dir = snDir(t);
    const a = snWrite(dir, bad);
    assert.equal(saveNotes(a).code, 1, JSON.stringify(bad));
    assert.equal(fs.existsSync(a.out), false);
  }
});

test('S5 a listed id in a tap or a recommendation is masked in the file', (t) => {
  const id = '0123456789abcdef0123456789abcdef01234567';
  const dir = snDir(t);
  const a = snWrite(dir, { open_taps: [{ text: `Land ${id} now.`, recommendation: `Wait for ${id}.` }], asks: {} });
  const r = saveNotes({ ...a, ids: [id] });
  assert.equal(r.code, 0);
  const bytes = fs.readFileSync(a.out, 'utf8');
  assert.ok(!bytes.includes(id));
  assert.ok(bytes.includes('masked-id'));
});

test('S6 facts with no day, no file or bad JSON stop the save: the file must carry a day', (t) => {
  for (const facts of [{}, { day: {} }, { day: { date: 'not a date' } }, { day: { date: '2026-12-02T00:00' } }]) {
    const dir = snDir(t);
    const a = snWrite(dir, SN_NOTES, facts);
    const r = saveNotes(a);
    assert.equal(r.code, 1, JSON.stringify(facts));
    assert.match(r.err, /day/);
    assert.equal(fs.existsSync(a.out), false);
  }
  const dir = snDir(t);
  const a = snWrite(dir, SN_NOTES);
  fs.rmSync(a.facts);
  assert.equal(saveNotes(a).code, 1);
});

test('S7 a day typed in the notes is replaced by the day of the facts', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, { ...SN_NOTES, day: '2020-01-01' });
  assert.equal(saveNotes(a).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(a.out, 'utf8')).day, '2026-12-02');
});

test('S8 a missing notes file or one that is not JSON writes nothing', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, '{not json');
  assert.equal(saveNotes(a).code, 1);
  fs.rmSync(a.notes);
  assert.equal(saveNotes(a).code, 1);
  assert.equal(fs.existsSync(a.out), false);
});

test('S9 the folder is made when missing and no temp file is left, after a save or a refusal', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, SN_NOTES);
  assert.equal(saveNotes(a).code, 0);
  assert.deepEqual(fs.readdirSync(path.dirname(a.out)), ['today-notes.json']);
  fs.writeFileSync(a.notes, JSON.stringify({ ...SN_NOTES, headline: 'at 9:15' }));
  assert.equal(saveNotes(a).code, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(a.out)), ['today-notes.json']);
});

/*
 * CLI run 1 of PR for card pages-today-notes-file, two minors, both in save-notes.mjs (seat ruling 2026-12-02: fix first):
 *   S10 the saved file gets the mask but not the strict scan that every built page gets (scan-listed, gate 0): an id the mask missed is saved
 *   S11 a relative AGENTIC_OS_NOTES_FILE resolves against the saver's folder here and against apps/agentic-os in the app: two different files
 */
test('S10 the strict scan stops a listed id the mask missed: the old file stays, no temp file is left, the message names no id', (t) => {
  const id = '0123456789abcdef0123456789abcdef01234567';
  const lists = { listA: [id], setB: new Set(), minInt: 7, hide: null };
  const dir = snDir(t);
  const a = snWrite(dir, { open_taps: [{ text: `Land ${id} now.` }], asks: {} });
  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  fs.writeFileSync(a.out, '{"old":true}');
  // the mask list is empty (the mask misses the id); the scan list holds it
  const r = saveNotes({ ...a, ids: [], lists });
  assert.equal(r.code, 1);
  assert.match(r.err, /scan/);
  assert.ok(!r.err.includes(id));
  assert.equal(fs.readFileSync(a.out, 'utf8'), '{"old":true}');
  assert.deepEqual(fs.readdirSync(path.dirname(a.out)), ['today-notes.json']);
  // the same notes, with the id masked by the list, pass the scan and are saved
  const ok = saveNotes({ ...a, ids: [id], lists });
  assert.equal(ok.code, 0);
  assert.ok(!fs.readFileSync(a.out, 'utf8').includes(id));
});

test('S11 a relative AGENTIC_OS_NOTES_FILE is refused with one line, and an absolute one is used', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, SN_NOTES);
  const relative = path.join('state-s11', 'rel-notes.json');
  const rel = saveNotes({ ...a, out: undefined, env: { AGENTIC_OS_NOTES_FILE: relative } });
  assert.equal(rel.code, 1);
  assert.match(rel.err, /AGENTIC_OS_NOTES_FILE/);
  assert.match(rel.err, /absolute/);
  assert.equal(fs.existsSync(path.resolve(relative)), false);
  const abs = path.join(dir, 'abs', 'n.json');
  assert.equal(saveNotes({ ...a, out: undefined, env: { AGENTIC_OS_NOTES_FILE: abs } }).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(abs, 'utf8')).day, '2026-12-02');
});

/*
 * Card app-home-page: an open tap may hold id, kind, when, condition and a length (ends_after_hours).
 *   S12 a word that the home does not know is saved and lost there without a sign, or two rows get one id
 *   S13 the page drops the condition of a row, or prints it as markup
 */
test('S12 a bad field of an open tap, or an id that stands twice, stops the save and names the row', (t) => {
  const row = { text: 'Land the package card.' };
  const bad = [
    { id: 'land 1201' }, { id: 'land:' }, { id: 7 }, { kind: 'merge' }, { when: 'tomorrow' }, { condition: ' ' }, { condition: 5 },
    { ends_after_hours: 0 }, { ends_after_hours: -1 }, { ends_after_hours: '6' }, { ends_after_hours: 169 },
  ];
  for (const field of bad) {
    const a = snWrite(snDir(t), { open_taps: [row, { ...row, ...field }] });
    const r = saveNotes(a);
    assert.equal(r.code, 1, JSON.stringify(field));
    assert.match(r.err, /open_taps\[1\]/);
    assert.equal(fs.existsSync(a.out), false);
  }
  assert.match(saveNotes(snWrite(snDir(t), { open_taps: [{ ...row, id: 'land:1201' }, { ...row, id: 'land:1201' }] })).err, /open_taps\[1\].*id/);
  const good = { ...row, id: 'todo:package-card', kind: 'todo', when: 'later', condition: 'After the last run of today', ends_after_hours: 1.5 };
  assert.equal(saveNotes(snWrite(snDir(t), { open_taps: [row, row, good] })).code, 0, 'control: good fields, and rows with no id');
});

test('S13 the Today page prints when a tap is for, as text', () => {
  const html = renderToday({ ...SN_FACTS, lands: [], sources: [] }, { open_taps: [
    { text: 'First', when: 'later', condition: 'after <b>the run</b>' }, { text: 'Second', when: 'now' }, { text: 'Third' },
  ] });
  assert.match(html, /<li>First<br><span class="sub">Later: after &lt;b&gt;the run&lt;\/b&gt;<\/span><\/li>/);
  assert.match(html, /<li>Second<br><span class="sub">Now<\/span><\/li><li>Third<\/li>/);
});

/*
 * Card app-home-page, test 13: the seat types how long a row is good, and code makes the time. The model types no clock time.
 *   S14 the length does not become `until`, or it is counted from the clock of the facts, which can be hours old at the save; a typed `until` is saved; or a new
 *       field of a row is lost
 * The clock of the save goes in as `nowMs`: the contract does not name it.
 */
test('S14 a length becomes until from the clock of the save, and a typed until stops the save', (t) => {
  // The app reads `until` only as a number (tapFields of apps/agentic-os/src/lib/waiting-list.ts), so a time saved as text fails here.
  const nowMs = Date.parse('2026-12-02T15:30:00.000Z'); // two and a half hours after the facts
  const row = { text: 'Pick the review of the chart card', recommendation: 'Free review', id: 'review:23', kind: 'question', when: 'now', condition: 'after the tests are green' };
  const old = { text: 'Pick the color of the chart', recommendation: 'Blue' };
  const a = snWrite(snDir(t), { ...SN_NOTES, open_taps: [{ ...row, ends_after_hours: 6 }, old] });
  const r = saveNotes({ ...a, nowMs });
  assert.equal(r.code, 0, r.err);
  const [saved, plain] = JSON.parse(fs.readFileSync(a.out, 'utf8')).open_taps;
  assert.equal(saved.until, Date.parse('2026-12-02T21:30:00.000Z'), 'six hours after the save, as a number');
  assert.deepEqual(Object.fromEntries(Object.keys(row).map((k) => [k, saved[k]])), row, 'every field of the row is kept');
  assert.deepEqual(plain, old, 'a row of the old form is saved as it is');

  for (const until of [nowMs, '2026-12-02', 'tomorrow evening', '2026-12-02T21:30:00.000Z']) {
    const b = snWrite(snDir(t), { ...SN_NOTES, open_taps: [{ ...row, until }] });
    const refused = saveNotes({ ...b, nowMs });
    assert.equal(refused.code, 1, `a typed until of ${JSON.stringify(until)}`);
    assert.match(refused.err, /until/);
    assert.equal(fs.existsSync(b.out), false);
  }
});

/*
 * Card pages-today-decide-key (A2): Today shows a decide list the seat marks, the raw flagged count beside it, live held leases only,
 * the gh wording on a day with no land, the notes stamped with the facts clock, and no typed headline number that the facts hold.
 *
 * Ways it can fail (one test each):
 *   D1 three asks and one decisions entry marked none still read "decide 3", or the raw count is not printed beside the decide count
 *   D2 the decide rows are not ordered band first (P0, P1, P2, none), then oldest
 *   D3 a decisions key that is not a lane on the board reaches the page unreported, or save-notes accepts it
 *   D4 a bad action or a missing text is saved
 *   D5 the held tile counts a lapsed lease (and a session with no lease time must count as live, as collect-facts does)
 *   D6 a day with no land reads "gh not checked", or a failed gh read on a day with lands loses its warning
 *   D7 a typed headline number that the facts hold passes (digits or words, but not a date or a sha part)
 *   D8 the notes carry a typed as-of instead of the facts clock
 *   D9 the old asks map stops rendering (guard: passes on main)
 */
const A2_FACTS = (over = {}) => ({
  asof: { iso: '2026-12-02T13:00:00Z', chicago: '2026-12-02 07:00', tz: 'America/Chicago' },
  day: { date: '2026-12-02', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, stuck: [], sources: [],
  board: {
    asks: { count: 3, oldest_days: 9, rows: [
      { id: 'card-old', title: 'Old flag', band: null, age_days: 9 },
      { id: 'card-p1', title: 'Pick a band', band: 'P1', age_days: 2 },
      { id: 'card-p0', title: 'Land word', band: 'P0', age_days: 1 },
    ] },
    sessions: [], new_cards: 0,
  },
  ...over,
});

test('D1 three asks and one decisions entry marked none render "Decide today (2)" with "flagged 3" beside it', () => {
  const html = renderToday(A2_FACTS(), { decisions: { 'card-old': { action: 'none', text: 'No action needed.' } } });
  assert.ok(html.includes('Decide today (2)'), 'the decide group counts 2');
  assert.ok(html.includes('flagged 3'), 'the raw flagged count prints beside it');
  assert.ok(html.includes('<b>2</b>open taps and asks<br><span>flagged 3</span>'), 'the tile names what it counts: 2, flagged 3');
  assert.ok(html.includes('1 old flag, no action'), 'the none entry is counted on its own line');
  assert.ok(html.includes('card-old'));
});

test('one base on Today: parked lanes print apart, the master card is no held lane, and an ask marked none is not stuck', () => {
  const board = {
    asks: { count: 1, oldest_days: 30, rows: [{ id: 'card-old', title: 'Old flag', band: null, age_days: 30 }] }, new_cards: 0, parked: 134,
    sessions: [{ lane: 're-program', title: 'seat', lapsed: false, apart: true }, { lane: 'card-x', title: 'x', lapsed: false }],
  };
  const facts = A2_FACTS({ board, stuck: [{ kind: 'asks-over-limit', n: 1 }, { kind: 'blocked-no-ask', n: 2 }] });
  const html = renderToday(facts, { decisions: { 'card-old': { action: 'none', text: 'No action needed.' } } });
  assert.ok(html.includes('<b>1</b>lanes held'), 'the master card is kept apart');
  assert.ok(html.includes('2 blocked lanes wait with no ask to you'));
  assert.ok(!html.includes('older than 21 days'), 'the one old ask is answered with no action');
  assert.ok(html.includes('On the 2027 list: 134'));
  assert.ok(renderToday(facts, {}).includes('1 ask is older than 21 days'), 'an unmarked old ask stays stuck');
});

test('D2 decide rows are ordered by band (P0, P1, P2, none) and then by age', () => {
  const html = renderToday(A2_FACTS(), { decisions: { 'card-p1': { action: 'decide', text: 'Pick a band.' } } });
  const at = (s) => html.indexOf(s);
  assert.ok(at('Decide today (3)') > -1);
  assert.ok(at('Land word') > -1 && at('Land word') < at('Pick a band'), 'P0 before P1');
  assert.ok(at('Pick a band') < at('Old flag'), 'P1 before no band');
});

test('D3 a decisions key that is not on the board is printed by the page and stops save-notes', (t) => {
  const notes = { open_taps: [], decisions: { ghost: { action: 'decide', text: 'x' } } };
  assert.ok(renderToday(A2_FACTS(), notes).includes('Not on the board: ghost'));
  const dir = snDir(t);
  const a = snWrite(dir, notes, A2_FACTS());
  const r = saveNotes(a);
  assert.equal(r.code, 1);
  assert.match(r.err, /not a lane ask on the board/);
  assert.equal(fs.existsSync(a.out), false);
  // A held session with no ask row is no lane ask: it is refused, and the page prints it, so no accepted key is ever left unshown.
  const sess = A2_FACTS();
  sess.board.sessions = [{ lane: 'held-only', holder: 'x', title: 't', band: null, last_work_at: null, lease_expires_at: null, idle_hours: null, lapsed: false }];
  const sn = { open_taps: [], decisions: { 'held-only': { action: 'decide', text: 'x' } } };
  assert.ok(renderToday(sess, sn).includes('Not on the board: held-only'));
  const b = snWrite(snDir(t), sn, sess);
  assert.equal(saveNotes(b).code, 1);
  assert.match(saveNotes(b).err, /not a lane ask on the board/);
});

test('D4 an action other than decide or none, or a decision with no text, stops save-notes', (t) => {
  for (const bad of [{ 'card-p1': { action: 'maybe', text: 'x' } }, { 'card-p1': { action: 'decide' } }, { 'card-p1': { action: 'none', text: '' } }, { 'card-p1': 'park it' }]) {
    const dir = snDir(t);
    const a = snWrite(dir, { open_taps: [], decisions: bad }, A2_FACTS());
    const r = saveNotes(a);
    assert.equal(r.code, 1, JSON.stringify(bad));
    assert.match(r.err, /decisions/);
    assert.equal(fs.existsSync(a.out), false);
  }
  const ok = snWrite(snDir(t), { open_taps: [], decisions: { 'card-p1': { action: 'decide', text: 'Pick a band.' } } }, A2_FACTS());
  assert.equal(saveNotes(ok).code, 0);
});

test('D5 the held tile counts live leases only; a session with no lease time counts as live', () => {
  const s = (lane, lapsed, lease) => ({ lane, holder: lane, title: lane, band: null, last_work_at: null, lease_expires_at: lease, idle_hours: null, lapsed });
  const facts = A2_FACTS();
  facts.board.sessions = [s('a', false, '2026-12-02T14:00:00Z'), s('b', true, '2026-12-02T11:00:00Z'), s('c', false, null)];
  const html = renderToday(facts, {});
  assert.ok(html.includes('<b>2</b>lanes held'), 'one lapsed lease is not counted');
});

test('D6 a day with no land prints "gh: nothing to read" and not "not checked"; a failed gh read on a day with lands still does', () => {
  const none = renderToday(A2_FACTS({ sources: [{ name: 'gh', ok: false, read_at: null }] }), {});
  assert.ok(none.includes('gh: nothing to read'));
  assert.ok(!none.includes('Not checked: gh'));
  const lands = [{ merged_at: '2026-12-02T12:00:00Z', pr: 1, lanes: ['x'], ci: 'not checked', sha: 'c4c3c12a32707b2c9d1e4f5a6b7c8d9e0f1a2b3c' }];
  const failed = renderToday(A2_FACTS({ lands, sources: [{ name: 'gh', ok: false, read_at: null }] }), {});
  assert.ok(failed.includes('Not checked: gh'));
});

test('D7 a typed headline number that the facts hold is a problem; a date or a sha part is not', (t) => {
  const lands = Array.from({ length: 12 }, (_, i) => ({ merged_at: '2026-12-02T12:00:00Z', pr: i + 1, lanes: [], ci: 'green', sha: 'c4c3c12a32707b2c9d1e4f5a6b7c8d9e0f1a2b3c' }));
  const facts = A2_FACTS({ lands });
  assert.ok(TR.headlineProblems({ headline: '12 lands today' }, facts).length > 0, 'digits');
  assert.ok(TR.headlineProblems({ headline: 'Twelve lands today' }, facts).length > 0, 'words');
  assert.equal(TR.headlineProblems({ headline: 'Check the 2026-12-05 run and abc12def' }, facts).length, 0, 'a date or a sha part is not a count');
  assert.equal(TR.headlineProblems({ headline: 'Quiet day, seat focus on the pages' }, facts).length, 0);
  const dir = snDir(t);
  const a = snWrite(dir, { open_taps: [], headline: '12 lands today' }, facts);
  const r = saveNotes(a);
  assert.equal(r.code, 1);
  assert.match(r.err, /headline/);
  const b = path.join(dir, 'build');
  const built = build(['--facts', a.facts, '--notes', a.notes, '--out', b]);
  assert.equal(built.code, 1);
  assert.match(built.err, /headline/);
  assert.equal(fs.existsSync(b), false);
});

test('D8 save-notes stamps the notes with the facts clock and replaces a typed as-of', (t) => {
  const a = snWrite(snDir(t), { ...SN_NOTES, asof: 'yesterday evening' });
  assert.equal(saveNotes(a).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(a.out, 'utf8')).asof, Date.parse(SN_FACTS.asof.iso), 'the same instant, as epoch milliseconds');
});

test('D10 compound number words from twenty-one to ninety-nine are one count; plain words stop at twenty', () => {
  const lands = (n) => Array.from({ length: n }, (_, i) => ({ merged_at: '2026-12-02T12:00:00Z', pr: i + 1, lanes: [], ci: 'green', sha: 'c4c3c12a32707b2c9d1e4f5a6b7c8d9e0f1a2b3c' }));
  const facts21 = A2_FACTS({ lands: lands(21) });
  assert.ok(TR.headlineProblems({ headline: 'Twenty-one lands today' }, facts21).length > 0, 'hyphen');
  assert.ok(TR.headlineProblems({ headline: 'twenty one lands today' }, facts21).length > 0, 'space');
  assert.equal(TR.headlineProblems({ headline: 'Twenty-two lands today' }, facts21).length, 0, 'another count is fine');
  assert.ok(TR.headlineProblems({ headline: 'Ninety-nine things' }, A2_FACTS({ lands: lands(99) })).length > 0);
  // "twenty-one" is not read again as twenty and one: a facts file with 1 land does not stop "twenty-one" text.
  assert.equal(TR.headlineProblems({ headline: 'Twenty-one items in review' }, A2_FACTS({ lands: lands(1) })).length, 0);
});

test('D11 a saved notes file can go back into the build check and into save-notes without a typed-time stop', (t) => {
  const dir = snDir(t);
  const a = snWrite(dir, { open_taps: [], decisions: { 'card-p1': { action: 'decide', text: 'Pick a band.' } }, headline: 'Pages work today' }, A2_FACTS());
  assert.equal(saveNotes(a).code, 0);
  const saved = JSON.parse(fs.readFileSync(a.out, 'utf8'));
  assert.equal(typeof saved.asof, 'number');
  assert.deepEqual(typedTimes(saved), [], 'the saved file holds no clock text');
  const again = saveNotes({ ...a, notes: a.out, out: path.join(dir, 'state', 'again.json') });
  assert.equal(again.code, 0, again.err);
  const built = build(['--facts', a.facts, '--notes', a.out, '--out', path.join(dir, 'out')]);
  assert.doesNotMatch(built.err || '', /clock time is typed/);
});

test('D9 guard: the old asks map still renders the asks with their recommendations and the old tile', () => {
  const html = renderToday(A2_FACTS(), { asks: { 'card-p1': 'Park it for a week.' } });
  assert.ok(html.includes('Lane asks, oldest first (3)'));
  assert.ok(html.includes('Recommended: Park it for a week.'));
  assert.ok(html.includes('<b>3</b>wait on you'));
  assert.ok(!html.includes('Decide today'));
});

/*
 * Card pages-export-refresh (A3), render side:
 *   X1 the session row prints the goal of the export when the seat typed none, and the seat's goal still wins
 *   X2 a stale lane export shows its own banner with the hours and keeps the build-age banner hidden; a fresh export keeps both hidden
 *   X3 the page script carries the export read time, so an open page raises the export banner at the deadline
 */
const X_SESSION = { lane: 'held-card', holder: 'Seat Name', title: 'Card title', band: null, goal: 'GOAL: from the export', last_work_at: '2026-12-02T12:00:00Z', lease_expires_at: '2026-12-03T00:00:00Z', idle_hours: 1, lapsed: false };
const xFacts = (exportRead, stale) => A2_FACTS({
  sources: [{ name: 'lane-export', ok: true, read_at: exportRead, ...(stale ? { stale: true } : {}) }],
  board: { ...A2_FACTS().board, sessions: [X_SESSION] },
});

test('X1 the session row prints the export goal when the notes carry none, and the notes goal wins when it exists', () => {
  const none = renderToday(xFacts('2026-12-02T12:30:00Z', false), {});
  assert.ok(none.includes('GOAL: from the export'), 'goal of the export');
  assert.ok(none.includes('Seat Name'), 'holder name');
  const typed = renderToday(xFacts('2026-12-02T12:30:00Z', false), { sessions: { 'held-card': { goal: 'Goal the seat typed.' } } });
  assert.ok(typed.includes('Goal the seat typed.'));
  assert.ok(!typed.includes('GOAL: from the export'));
});

test('X2 a stale lane export raises its own banner with the hours; a fresh export keeps it hidden', () => {
  const old = renderToday(xFacts('2026-12-02T03:00:00Z', true), {});
  assert.ok(/<div class="banner" id="stale-export">The lane export is 10 hours old/.test(old), 'visible, with the hours');
  assert.ok(old.includes('<div class="banner" id="stale" hidden>'), 'the build-age banner stays hidden');
  const fresh = renderToday(xFacts('2026-12-02T12:30:00Z', false), {});
  assert.ok(fresh.includes('<div class="banner" id="stale-export" hidden>'));
});

test('X3 the page script carries the export read time and checks it against the export limit', () => {
  const html = renderToday(xFacts('2026-12-02T12:30:00Z', false), {});
  assert.ok(html.includes(`var e=${Date.parse('2026-12-02T12:30:00Z')}`), 'export read time in the script');
  assert.ok(html.includes("getElementById('stale-export')"));
});

/*
 * Card pages-v1-build-publish (A7): --pages v1 builds the A6 fragment from the v1 data and notes. Synthetic data only (v1/fixture.mjs).
 * The loader loadV1 returns { counted, tests, url }, and the v1 value is the third argument of render and headlineProblems.
 *
 * Ways it can fail (one test each):
 *   V1 --pages v1 builds no fragment, or one the scan stops, or one whose counts differ from countTests
 *   V2 a status override with no evidence_ref builds a page
 *   V3 a lane id the export does not hold is not reported, the report has no export time, or the page prints lane state
 *   V4 a listed id in the v1 data or notes reaches the fragment
 *   V5 a data block that does not parse after the hold-back passes
 *   V6 adding v1 to a run changes the bytes of today.html
 *   V7 a missing notes file is a failure, not "no notes"
 *   V8 the loader result lacks counted, tests or url, or the url is not the ccv3-v1-done entry
 *   V9 a missing lane export stops the build, not a "not checked"
 */
const V1_FACTS = () => ({
  asof: { iso: '2026-12-02T13:00:00Z', chicago: '2026-12-02 07:00', tz: 'America/Chicago' },
  day: { date: '2026-12-02', why: 'today' }, lands: [], taps: { count: 0 }, runs: null, stuck: [], sources: [],
  board: { asks: { count: 0, oldest_days: 0, rows: [] }, sessions: [], new_cards: 0 },
});
function v1Setup(t, { data, notes, lanes = { exportedAt: '2026-12-02T03:00:00.000Z', rows: [{ id: 'real-lane' }] } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pgu-v1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'root');
  for (const rel of [DATASET_REL, EVAL_CONFIG_REL]) fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
  fs.writeFileSync(path.join(root, DATASET_REL), JSON.stringify({ prs: [{ pr: 7654321 }], findings: [{ pr: 7654321, comment_id: 1234567890 }] }));
  fs.writeFileSync(path.join(root, EVAL_CONFIG_REL), JSON.stringify({}));
  const w = (name, value) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(value)); return f; };
  const files = {
    facts: w('facts.json', V1_FACTS()),
    data: w('v1-data.json', data || extractV1(page(fixtureArrays()))),
    artifacts: w('artifacts.json', { artifacts: [{ id: 'other', url: 'https://claude.ai/artifact/OTHER' }, { id: 'ccv3-v1-done', url: 'https://claude.ai/artifact/V1URL' }] }),
    notes: path.join(dir, 'v1-notes.json'),
    lanes: path.join(dir, 'lanes-all.json'),
    out: path.join(dir, 'out'),
  };
  if (notes !== undefined) fs.writeFileSync(files.notes, JSON.stringify(notes));
  if (lanes !== null) fs.writeFileSync(files.lanes, JSON.stringify(lanes));
  const argv = (pages = 'v1') => ['--facts', files.facts, '--out', files.out, '--root', root, '--pages', pages,
    '--v1-data', files.data, '--v1-notes', files.notes, '--artifacts', files.artifacts, '--lanes', files.lanes];
  return { dir, root, files, argv };
}

test('V1 --pages v1 builds the fragment into the run folder, the scan passes, and the counts are the countTests counts', (t) => {
  const s = v1Setup(t, { notes: {} });
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  const html = fs.readFileSync(path.join(s.files.out, 'v1.html'), 'utf8');
  assert.ok(!html.includes('@@DATA@@'));
  const view = JSON.parse(findDataBlock(html)[2]);
  assert.deepEqual(view.counts, countTests(extractV1(page(fixtureArrays())), {}));
  assert.deepEqual(r.manifest.v1.counted, view.counts);
  assert.match(r.manifest.scan.text, /gate 0/);
  assert.match(r.manifest.scan.text, /strict 0/);
});

test('V2 a status override with no evidence_ref fails the build and writes nothing', (t) => {
  const s = v1Setup(t, { notes: { tests: { 'guards.1': { status: 'met', evidence_at: 1764000000000 } } } });
  const r = build(s.argv());
  assert.equal(r.code, 1);
  assert.match(r.err, /guards\.1/);
  assert.match(r.err, /evidence_ref/);
  assert.equal(fs.existsSync(s.files.out), false);
});

test('V3 a lane id the export does not hold prints "not found" with the export time, and the page prints no lane state', (t) => {
  const data = extractV1(page(fixtureArrays()));
  data.arrays.work[0][0] = 'ghost-lane, real-lane';
  const s = v1Setup(t, { data, notes: {} });
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.manifest.v1.lanes.not_found, ['ghost-lane']);
  assert.equal(r.manifest.v1.lanes.checked, 2);
  assert.equal(r.manifest.v1.lanes.export_at, '2026-12-02T03:00:00.000Z');
  assert.match(r.line, /ghost-lane: not found/);
  assert.match(r.line, /2026-12-02T03:00:00/);
  assert.deepEqual(Object.keys(r.manifest.v1.lanes).sort(), ['checked', 'export_at', 'not_found']);
});

test('V4 a listed id in the v1 data or notes is masked before the fragment is written', (t) => {
  const data = extractV1(page(fixtureArrays()));
  data.arrays.garea[0].n = 'Area 7654321';
  const s = v1Setup(t, { data, notes: { verdict: 'See 1234567890 for the thread' } });
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  const html = fs.readFileSync(path.join(s.files.out, 'v1.html'), 'utf8');
  assert.ok(!html.includes('7654321') && !html.includes('1234567890'));
  assert.ok(r.manifest.masked >= 2);
  assert.equal(r.manifest.held_back, 0, 'the mask took them out, not the hold-back');
});

test('V5 v1DataBlockProblems finds a data block that does not parse, a missing one, and passes a good one', () => {
  const good = '<script type="application/json" id="data">{"a":1}</script>';
  assert.deepEqual(BP.v1DataBlockProblems(good), []);
  assert.equal(BP.v1DataBlockProblems('<script type="application/json" id="data">{"a":</script>').length, 1);
  assert.equal(BP.v1DataBlockProblems('<p>no block</p>').length, 1);
});

test('V6 the same v1 data gives the same today.html in mode today and in mode today,v1', (t) => {
  const s = v1Setup(t, { notes: {} });
  const only = path.join(s.dir, 'only');
  const alone = s.argv('today');
  alone[alone.indexOf('--out') + 1] = only;
  assert.equal(build(alone).code, 0);
  assert.equal(build(s.argv('today,v1')).code, 0);
  assert.equal(fs.readFileSync(path.join(s.files.out, 'today.html'), 'utf8'), fs.readFileSync(path.join(only, 'today.html'), 'utf8'));
  assert.ok(fs.existsSync(path.join(s.files.out, 'v1.html')));
});

test('V13 a win title that holds a listed id: the saved notes (masked title) save again and build', (t) => {
  const data = extractV1(page(fixtureArrays()));
  data.arrays.wins[0][0] = 'Title 7654321';
  const s = v1Setup(t, { data });
  const typed = path.join(s.dir, 'typed.json');
  fs.writeFileSync(typed, JSON.stringify({ wins: { 1: { title: 'Title 7654321', test_ids: ['guards.1'], basis: 'reading' } } }));
  const save = (from) => saveV1Notes({ notes: from, data: s.files.data, facts: s.files.facts, out: s.files.notes, ids: readIdList(s.root), lists: { listA: [], setB: new Set(), minInt: 7, hide: null } });
  assert.equal(save(typed).code, 0);
  assert.ok(!fs.readFileSync(s.files.notes, 'utf8').includes('7654321'), 'the saved file holds no listed id');
  assert.equal(save(s.files.notes).err, undefined, 'a second save of the saved file');
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
});

test('V14 a lane id of a roadmap note is checked against the lane export and drawn as found or not found', (t) => {
  const data = extractV1(page(fixtureArrays()));
  const items = data.arrays.phases[0].i;
  const notes = { roadmap: { '1.1': { title: items[0][1], lane_id: 'real-lane', basis: 'record' }, '1.2': { title: items[1][1], lane_id: 'ghost-lane', basis: 'record' } } };
  const s = v1Setup(t, { data, notes });
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.manifest.v1.lanes.not_found, ['ghost-lane']);
  const view = JSON.parse(findDataBlock(fs.readFileSync(path.join(s.files.out, 'v1.html'), 'utf8'))[2]);
  assert.deepEqual(view.roadmap[0].items.slice(0, 2).map((i) => i.link.found), [true, false]);
});

test('V15 a data file whose phases or history lists have a bad shape stops the build with one line', (t) => {
  for (const spoil of [(a) => { a.phases = 'x'; }, (a) => { a.phases[0].i = null; }, (a) => { a.phases[0].i[0] = [1, 2, 3, 4, 5]; }, (a) => { delete a.old; }, (a) => { a.rev = [null]; }]) {
    const data = extractV1(page(fixtureArrays()));
    spoil(data.arrays);
    const r = build(v1Setup(t, { data, notes: {} }).argv());
    assert.equal(r.code, 1, String(spoil));
    assert.match(r.err, /v1 data file/, String(spoil));
  }
});

test('V16 a missing lane whose id holds a listed id is never drawn as found', (t) => {
  const data = extractV1(page(fixtureArrays()));
  const items = data.arrays.phases[0].i;
  const notes = { roadmap: { '1.1': { title: items[0][1], lane_id: 'ghost-7654321', basis: 'record' }, '1.2': { title: items[1][1], lane_id: 'real-lane', basis: 'record' } } };
  const s = v1Setup(t, { data, notes });
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  const html = fs.readFileSync(path.join(s.files.out, 'v1.html'), 'utf8');
  assert.ok(!html.includes('7654321'));
  assert.deepEqual(JSON.parse(findDataBlock(html)[2]).roadmap[0].items.slice(0, 2).map((i) => i.link.found), [false, true]);
});

test('V17 an old history row needs all four text cells', (t) => {
  for (const spoil of [(a) => { a.old[0] = a.old[0].slice(0, 3); }, (a) => { a.old[0][3] = { toString: 1 }; }]) {
    const data = extractV1(page(fixtureArrays()));
    spoil(data.arrays);
    const r = build(v1Setup(t, { data, notes: {} }).argv());
    assert.equal(r.code, 1, String(spoil));
    assert.match(r.err, /v1 data file has no good old list/, String(spoil));
  }
});

test('V18 save-notes stops a headline that types a v1 count, as the build does', (t) => {
  const s = v1Setup(t);
  const folder = path.join(s.root, '.claudedocs', 'ccv3-done-2026-12-05');
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(s.files.data, path.join(folder, 'v1-data.json'));
  fs.mkdirSync(path.join(s.root, '.claude'), { recursive: true });
  fs.copyFileSync(s.files.artifacts, path.join(s.root, '.claude', 'artifacts.json'));
  const total = countTests(extractV1(page(fixtureArrays())), {}).total;
  const run = (headline) => {
    const notes = path.join(s.dir, 'today.json');
    fs.writeFileSync(notes, JSON.stringify({ headline, open_taps: [] }));
    const said = [];
    const keep = { log: console.log, error: console.error };
    console.log = console.error = (line) => said.push(String(line));
    try { return { code: saveNotesMain(['--notes', notes, '--facts', s.files.facts, '--out', path.join(s.dir, 'saved.json'), '--root', s.root]), said: said.join('\n') }; } finally { Object.assign(console, keep); }
  };
  assert.equal(run('Pages work today').code, 0, run('Pages work today').said);
  const typed = run(`${total} tests to go`);
  assert.equal(typed.code, 1, typed.said);
  assert.match(typed.said, /headline types/);
});

test('V7 a missing notes file reads as no notes, by default and when named', (t) => {
  const s = v1Setup(t);
  assert.equal(fs.existsSync(s.files.notes), false);
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  const loaded = BP.loadV1(['--v1-data', s.files.data, '--v1-notes', path.join(s.dir, 'nope.json'), '--artifacts', s.files.artifacts, '--lanes', s.files.lanes], s.root);
  assert.equal(loaded.err, undefined);
  assert.deepEqual(loaded.notes, {});
});

test('V8 loadV1 returns { counted, tests, url } with the url of the ccv3-v1-done entry, and fails when that entry is missing', (t) => {
  const s = v1Setup(t, { notes: {} });
  const flags = ['--v1-data', s.files.data, '--v1-notes', s.files.notes, '--artifacts', s.files.artifacts, '--lanes', s.files.lanes];
  const v1 = BP.loadV1(flags, s.root);
  assert.equal(v1.url, 'https://claude.ai/artifact/V1URL');
  assert.deepEqual(v1.counted, countTests(extractV1(page(fixtureArrays())), {}));
  assert.equal(v1.tests.length, v1.counted.total);
  fs.writeFileSync(s.files.artifacts, JSON.stringify({ artifacts: [{ id: 'other', url: 'x' }] }));
  assert.match(BP.loadV1(flags, s.root).err, /ccv3-v1-done/);
});

test('V9 a missing lane export reads "not checked" and does not stop the build', (t) => {
  const s = v1Setup(t, { notes: {}, lanes: null });
  const r = build(s.argv());
  assert.equal(r.code, 0, r.err);
  assert.equal(r.manifest.v1.lanes.checked, 0);
  assert.equal(r.manifest.v1.lanes.export_at, null);
  assert.deepEqual(r.manifest.v1.lanes.not_found, []);
  assert.match(r.line, /lane export: not checked/);
});

/*
 * Card pages-today-v1-line (B3): the v1 count line (T1), one dated read (T3) and the session cells (T4) on Today.
 *
 * Ways it can fail (one test each):
 *   B1 the v1 count is not drawn, or has no link
 *   B2 a headline that types the v1 count passes
 *   B3 the dated read is the wrong test, or more than one prints
 *   B4 the last event ignores a newer note
 *   B5 the Next cell does not say that the note has no NEXT
 *   B6 mode today with a v1 data file draws no line (the default run would drop it)
 *   B7 mode today with no v1 data file changes the page
 *   B8 mode today with a broken v1 file stops the build or hides the fact; mode v1 must still stop
 *   B9 a listed id in a test name reaches today.html
 */
const B_TEST = (id, due, status = 'not_met', name = `Read ${id}`) => ({ id, area: id.split('.')[0], name, status, due });
const B_V1 = (tests = [], counted = { met: 12, partial: 3, not_met: 5, total: 20 }) => ({ counted, tests, url: 'https://claude.ai/artifact/V1URL' });
const reads = (html) => html.match(/(Overdue|Next dated) read:[^<]*/g) || [];

test('B1 the v1 count prints as "12 of 20" inside a link to the v1 page; no v1 input draws no line', () => {
  const html = renderToday(A2_FACTS(), {}, B_V1());
  assert.ok(html.includes('<a href="https://claude.ai/artifact/V1URL">v1 tests met 12 of 20</a>'));
  assert.ok(!renderToday(A2_FACTS(), {}).includes('v1 tests'));
});

test('B2 a headline that types the v1 met or total count is a problem with the v1 input, and not without it', () => {
  const facts = A2_FACTS();
  assert.equal(TR.headlineProblems({ headline: '12 tests pass' }, facts, B_V1()).length, 1);
  assert.equal(TR.headlineProblems({ headline: 'Twenty tests to go' }, facts, B_V1()).length, 1);
  assert.equal(TR.headlineProblems({ headline: '12 tests pass' }, facts, null).length, 0);
  assert.equal(TR.headlineProblems({ headline: '12 tests pass' }, facts, { broken: true }).length, 0);
});

// Card pages-v2-data-run-export, step 6: Today says when it was read and names what each number counts.
test('the v1 count says the day its evidence was written, and Today words its counts and its time', () => {
  const facts = A2_FACTS({
    runs: { starts: 9, ends: 9, fail: 2, pair: { starts: 9, pass: 6, fail: 2, error: 0, running: 1, lost: 0, carried: 1 } },
    board: {
      ...A2_FACTS().board,
      sessions: [
        { lane: 'a', holder: 'One', title: 't', state: 'active', lapsed: false },
        { lane: 'b', holder: 'One', title: 't', state: 'review', lapsed: false, parked_note: true },
        { lane: 'c', holder: 'Two', title: 't', state: 'blocked', lapsed: false },
      ],
    },
  });
  const html = renderToday(facts, { open_taps: [{ text: 'x' }] }, { ...B_V1(), written: '2026-12-06' });
  assert.ok(html.includes('2026-12-02, as of 07:00'), 'the read time stands beside the date');
  assert.ok(html.includes('lanes held<br><span>at 07:00</span>') && !html.includes('<span>now</span>'));
  assert.ok(html.includes('</a> (evidence text of 12-06)'));
  const past = renderToday(A2_FACTS({ day: { date: '2026-12-01', why: 'given' } }), { open_taps: [] });
  assert.ok(past.includes('2026-12-01, as of 12-02 07:00'), 'a past day says the date of the clock time');
  assert.ok(html.includes('<h2>Held lanes (3, by 2 sessions), CCv3 board only</h2>'));
  for (const word of ['working', 'parked', 'waits']) assert.ok(html.includes(`<td>${word}</td>`), word);
  assert.ok(html.includes('Pre-pr: 9 starts: 6 PASS, 2 FAIL, 1 still on; 1 more ended from the day before.'));
});

test('the held title counts what the tile counts: a lapsed lease and the master card are listed and marked, not counted', () => {
  const board = {
    ...A2_FACTS().board,
    sessions: [
      { lane: 'a', holder: 'One', title: 't', state: 'active', lapsed: false },
      { lane: 'b', holder: null, title: 't', state: 'active', lapsed: true },
      { lane: 're-program', holder: 'Seat', title: 't', state: 'active', lapsed: false, apart: true },
    ],
  };
  const sources = [{ name: 'lane-export', ok: true, read_at: '2026-12-02T12:30:00Z' }];
  const html = renderToday(A2_FACTS({ board, sources }), {});
  assert.ok(html.includes('<b>1</b>lanes held<br><span>at 06:30</span>'), 'the time of the export, not of the page');
  assert.ok(html.includes('<h2>Held lanes (1, by 1 session), CCv3 board only</h2>'));
  for (const word of ['working', 'lease lapsed', 'not counted']) assert.ok(html.includes(`<td>${word}</td>`), word);
});

test('B3 one dated read: the oldest overdue open test, else the next due one; a met test is skipped; a tie takes the lowest id', () => {
  // The facts day is 2026-12-02.
  const next = renderToday(A2_FACTS(), {}, B_V1([B_TEST('g.1', '12-12'), B_TEST('g.2', '12-05', 'met'), B_TEST('g.10', '12-09'), B_TEST('g.3', '12-09')]));
  assert.deepEqual(reads(next), ['Next dated read: 12-09, Read g.3 (g.3). ']);
  const late = renderToday(A2_FACTS(), {}, B_V1([B_TEST('g.1', '12-02'), B_TEST('g.2', '11-30'), B_TEST('g.3', '11-28', 'partial'), B_TEST('g.4', '11-20', 'met')]));
  assert.ok(late.includes('2 dated reads are past, the oldest is 11-28: Read g.3 (g.3). '), 'every past read is counted, the oldest is named');
  assert.deepEqual(reads(renderToday(A2_FACTS(), {}, B_V1([B_TEST('g.1', 'Run once'), B_TEST('g.2', '12-09', 'met')]))), []);
  assert.ok(renderToday(A2_FACTS(), {}, B_V1([B_TEST('g.1', '12-09', 'not_met', '<b>x</b>')])).includes('&lt;b&gt;x&lt;/b&gt;'));
});

const B_SESSION = (over) => ({ lane: 'card-x', holder: 'h', title: 't', band: null, goal: null, last_work_at: null, last_note_at: null, lease_expires_at: null, idle_hours: null, lapsed: false, ...over });
const sessionRow = (over, notes = {}) => {
  const facts = A2_FACTS();
  facts.board.sessions = [B_SESSION(over)];
  return renderToday(facts, notes).match(/<td><code>card-x<\/code><\/td>[\s\S]*?<\/tr>/)[0];
};

test('B4 the last event is the newer of the last work and the last note; neither reads "not checked"', () => {
  assert.ok(sessionRow({ last_work_at: '2026-12-02T11:00:00Z', last_note_at: '2026-12-02T12:00:00Z' }).includes('<td>06:00</td>'), 'the note is newer');
  assert.ok(sessionRow({ last_work_at: '2026-12-02T12:30:00Z', last_note_at: '2026-12-02T11:00:00Z' }).includes('<td>06:30</td>'), 'the work is newer');
  assert.ok(sessionRow({ last_note_at: '2026-12-02T12:00:00Z' }).includes('<td>06:00</td>'), 'a note and no work');
  assert.ok(sessionRow({}).includes('<td>not checked</td>'));
});

test('B5 the Next cell: the seat text wins, has_next false says so, has_next true or unknown stays empty', () => {
  assert.ok(sessionRow({ has_next: false }).includes('<td>no NEXT in note</td>'));
  assert.ok(sessionRow({ has_next: false }, { sessions: { 'card-x': { next: 'Open the PR' } } }).includes('<td>Open the PR</td>'));
  for (const has of [true, null, undefined]) assert.ok(sessionRow({ has_next: has }).endsWith('<td></td></tr>'), String(has));
});

const todayHtml = (s) => fs.readFileSync(path.join(s.files.out, 'today.html'), 'utf8');

test('B6 mode today reads the v1 data file and draws the count of countTests', (t) => {
  const s = v1Setup(t, { notes: {} });
  const r = build(s.argv('today'));
  assert.equal(r.code, 0, r.err);
  const c = countTests(extractV1(page(fixtureArrays())), {});
  assert.ok(todayHtml(s).includes(`>v1 tests met ${c.met} of ${c.total}</a>`));
  assert.equal(fs.existsSync(path.join(s.files.out, 'v1.html')), false);
  assert.equal(r.manifest.v1, undefined, 'the v1 report belongs to mode v1');
});

test('B7 mode today with no v1 data file gives the page it gave before', (t) => {
  const s = v1Setup(t, { notes: {} });
  fs.rmSync(s.files.data);
  const r = build(s.argv('today'));
  assert.equal(r.code, 0, r.err);
  assert.equal(todayHtml(s), renderToday(V1_FACTS(), {}));
  assert.equal(r.line, undefined);
});

test('B8 a broken v1 file: mode today says "not checked" and reports why; mode v1 stops', (t) => {
  const bad = extractV1(page(fixtureArrays()));
  bad.arrays.garea.pop(); // parses as JSON, and the join throws
  for (const text of ['{ not json', JSON.stringify(bad)]) {
    const s = v1Setup(t, { notes: {} });
    fs.writeFileSync(s.files.data, text);
    const r = build(s.argv('today'));
    assert.equal(r.code, 0, r.err);
    assert.ok(todayHtml(s).includes('v1 tests: not checked'));
    assert.match(r.line, /v1 .*not checked/);
    const v = build(s.argv('today,v1'));
    assert.equal(v.code, 1);
    assert.match(v.err, /v1/);
  }
});

test('B9 a listed id in a test name is masked before today.html is written', (t) => {
  const data = extractV1(page(fixtureArrays()));
  const old = data.arrays.garea[0].t[0][0];
  const named = 'Read 7654321';
  data.arrays.garea[0].t[0] = [named, 'not_met', '11-30', 'Zeta'];
  data.arrays.areas[0].t.find((x) => x[0] === old)[0] = named;
  const s = v1Setup(t, { data, notes: {} });
  const r = build(s.argv('today'));
  assert.equal(r.code, 0, r.err);
  assert.ok(todayHtml(s).includes('the oldest is 11-30'), 'the read is drawn');
  assert.ok(!todayHtml(s).includes('7654321'));
  assert.equal(r.manifest.held_back, 0, 'the mask took it out, not the hold-back');
});

test('B10 overdue is judged by the clock day, not by the page day: a run before 06:00 shows the day before', () => {
  // The page covers 12-01; the clock reads 12-02. A read due 12-01 is overdue.
  const html = renderToday(A2_FACTS({ day: { date: '2026-12-01', why: 'before 06:00' } }), {}, B_V1([B_TEST('g.1', '12-01')]));
  assert.ok(html.includes('1 dated read is past, the oldest is 12-01: Read g.1 (g.1). '));
});

test('V10 a test entry that is no object with a string id, or a due that is no text, is a broken v1 file with a plain reason', (t) => {
  const nullEntry = extractV1(page(fixtureArrays()));
  nullEntry.tests[0] = null;
  const badDue = extractV1(page(fixtureArrays()));
  badDue.arrays.garea[0].t[0][1] = 'not_met';
  badDue.arrays.garea[0].t[0][2] = { toString: 1 };
  for (const [data, reason] of [[nullEntry, /test entry/], [badDue, /due/]]) {
    const s = v1Setup(t, { data, notes: {} });
    const today = build(s.argv('today'));
    assert.equal(today.code, 0, today.err);
    assert.match(today.line, reason);
    assert.ok(todayHtml(s).includes('v1 tests: not checked'));
    const v1 = build(s.argv('v1'));
    assert.equal(v1.code, 1);
    assert.match(v1.err, reason);
    assert.ok(v1.err.includes(s.files.data), 'the reason names the data file');
  }
});

test('V11 a wins or decisions list of the wrong shape is a plain broken-file reason, with or without notes', (t) => {
  const breaks = [
    (a) => { delete a.wins; },
    (a) => { a.wins[0] = null; },
    (a) => { delete a.dec; },
    (a) => { a.dec[0] = 5; },
    (a) => { a.dec[0] = ['only a title']; },
  ];
  for (const [i, damage] of breaks.entries()) {
    const data = extractV1(page(fixtureArrays()));
    damage(data.arrays);
    const s = v1Setup(t, { data });
    const v1 = build(s.argv('v1'));
    assert.equal(v1.code, 1, `case ${i}`);
    assert.match(v1.err, /wins|decisions/, `case ${i}`);
    assert.ok(v1.err.includes(s.files.data), `case ${i}: the reason names the data file`);
  }
});

test('V12 a test with no date yet (due null or absent) is a good data file in both modes', (t) => {
  const nulled = extractV1(page(fixtureArrays()));
  nulled.arrays.garea[0].t[0][2] = null;
  const absent = extractV1(page(fixtureArrays()));
  absent.arrays.garea[0].t[0].length = 2;
  for (const [name, data] of [['null', nulled], ['absent', absent]]) {
    const s = v1Setup(t, { data, notes: {} });
    const r = build(s.argv('today,v1'));
    assert.equal(r.code, 0, `${name}: ${r.err}`);
    assert.ok(todayHtml(s).includes('v1 tests met '), `${name}: the count prints`);
    assert.ok(!todayHtml(s).includes('v1 tests: not checked'), name);
  }
});

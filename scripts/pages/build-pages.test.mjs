import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { typedTimes, scrubDeep, build, holdSpan, holdLine } from './build-pages.mjs';
import { renderToday } from './today-render.mjs';
import { saveNotes } from './save-notes.mjs';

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

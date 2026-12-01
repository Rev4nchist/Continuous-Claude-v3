import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { typedTimes, scrubDeep, build } from './build-pages.mjs';
import { renderToday } from './today-render.mjs';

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

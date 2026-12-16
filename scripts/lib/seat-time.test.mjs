// Card si-keep-and-time. One test per failure P1 to P14 of the failure list. All log lines here are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { centralDay, readLogTimes, stampFromName } from './seat-time.mjs';

const at = (iso) => Date.parse(iso);
const times = (...lines) => readLogTimes(lines.join('\n'));
const instants = (...lines) => times(...lines).map((r) => r.ms);

test('P1 numbered headings, dated headings and dated bullets give the instant of the line', () => {
  assert.deepEqual(instants(
    '## 100. 2026-11-11 15:13 CST: a tap',
    '## 465 - 2026-11-14 12:23 CST - a review',
    '## Note, 2026-11-12 20:35 CST (clock)',
    '- 2026-11-18 17:37 CST: a word',
    '- 2026-12-01 18:34:16 a start',
  ), [at('2026-11-11T15:13-06:00'), at('2026-11-14T12:23-06:00'), at('2026-11-12T20:35-06:00'), at('2026-11-18T17:37-06:00'), at('2026-12-01T18:34:16-06:00')]);
});

test('P2 a yearless bullet takes the year of the dated line before it', () => {
  const [, r] = times('- 2026-12-01 09:00 CST: start', '- 10:16 CST 12-03 reply');
  assert.equal(r.ms, at('2026-12-03T10:16-06:00'));
  assert.equal(r.from, 'year-inferred');
});

test('P3 a January line after a December line is in the new year, and the year stays for the next line', () => {
  assert.deepEqual(instants('- 2026-12-31 23:00 CST: last', '- 08:00 CST 01-02 first', '- 09:00 CST 01-03 second').slice(1),
    [at('2027-01-02T08:00-06:00'), at('2027-01-03T09:00-06:00')]);
});

test('P4 a back-dated December line after a January line stays in the old year', () => {
  assert.equal(instants('- 2027-01-02 08:00 CST: first', '- 22:00 CST 12-31 late note')[1], at('2026-12-31T22:00-06:00'));
});

test('P5 a time-only line after midnight is on the next day', () => {
  const [, r] = times('- 2026-11-20 23:50 CST: late', '- 00:10 CST after midnight');
  assert.equal(r.ms, at('2026-11-21T00:10-06:00'));
  assert.equal(r.from, 'date-inferred');
});

test('P6 a time-only line written late, from before midnight, is on the day before', () => {
  assert.equal(instants('- 2026-11-21 00:10 CST: early', '- 23:50 late note')[1], at('2026-11-20T23:50-06:00'));
});

test('P7 a line with no dated line before it is unknown, with a reason', () => {
  const [a, b] = times('- 07:15 a result', '- 06:11 CST 11-24 seat resumed');
  assert.deepEqual([a.ms, b.ms], [null, null]);
  assert.match(a.reason, /no date/);
  assert.match(b.reason, /no year/);
});

test('P8 a clock in the middle of a line is not the time of the line', () => {
  const rows = times('- 2026-11-20 10:00 CST: base', '- Hourly check 15:37: nothing waited', 'prose about 15:40 here');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].ms, null);
  assert.match(rows[1].reason, /no leading stamp/);
});

test('P9 a GATE line keeps its own offset and dates the time-only line after it', () => {
  assert.deepEqual(instants('GATE 2026-11-23T07:16-06:00 kind=GO to=Seat head=- ask=-', '- 07:20 CST sent'),
    [at('2026-11-23T07:16-06:00'), at('2026-11-23T07:20-06:00')]);
});

test('P10 summer lines use the summer offset, whatever label they carry and whatever zone the machine has', () => {
  assert.deepEqual(instants('- 2026-07-01 12:00 CDT: a', '- 2026-07-02 12:00 CST: b'),
    [at('2026-07-01T12:00-05:00'), at('2026-07-02T12:00-05:00')]);
});

test('P11 the day bucket is the Central day', () => {
  assert.equal(centralDay(at('2026-12-17T04:30:00Z')), '2026-12-16');
  assert.equal(centralDay(at('2026-07-02T04:30:00Z')), '2026-07-01');
  assert.equal(centralDay(null), null);
  assert.equal(times('- 2026-12-16 22:30 CST: x')[0].day, '2026-12-16');
});

test('P12 file-name stamps: local, Z and the epoch prefix', () => {
  assert.equal(stampFromName('2026-12-16_12-48_0a92d79e_topic.yaml').ms, at('2026-12-16T12:48-06:00'));
  const z = stampFromName('61629aff-2026-12-17T04-31-43.569Z.log');
  assert.equal(z.ms, at('2026-12-17T04:31:43.569Z'));
  assert.equal(z.day, '2026-12-16');
  assert.equal(stampFromName('01795910088666-go-8c5edb4f-32808-cb674d37.json').ms, 1795910088666);
  assert.equal(stampFromName('2026-12-16-counsel-0800-topic-result.md').ms, at('2026-12-16T08:00-06:00'));
  assert.equal(stampFromName('2026-12-16-pre-pr-61629af-161414.log').ms, at('2026-12-16T16:14:14-06:00'));
  assert.equal(stampFromName('notes.md'), null);
});

test('P13 an impossible date or clock is refused, never rolled over', () => {
  const rows = times('- 2026-02-30 10:00 CST: a', '- 2026-11-20 25:10 CST: b', '- 2026-11-20 10:00 CST: c', '- 10:00 CST 13-01 d');
  assert.deepEqual(rows.map((r) => r.ms === null), [true, true, false, true]);
  assert.equal(stampFromName('2026-02-30_10-00_x.yaml'), null);
});

test('P14 the repeated hour in the fall follows the label', () => {
  assert.deepEqual(instants('- 2026-11-01 01:30 CDT: first pass', '- 2026-11-01 01:30 CST: second pass'),
    [at('2026-11-01T01:30-05:00'), at('2026-11-01T01:30-06:00')]);
});

test('P15 a time-only line after a long pause is on the next day, never the day before', () => {
  assert.deepEqual(instants('- 2026-11-20 18:00 CST: last word', '- 10:12 CST next morning', '- 10:13 CST then').slice(1),
    [at('2026-11-21T10:12-06:00'), at('2026-11-21T10:13-06:00')]);
});

test('P16 an example inside a code fence is not a line of the log', () => {
  const rows = times('- 2026-11-20 10:00 CST: base', '```', 'GATE 2027-03-01T10:00-06:00 kind=GO to=Seat head=- ask=-', '- 2027-03-01 10:00 CST: example', '```', '- 10:05 CST after');
  assert.deepEqual(rows.map((r) => r.ms), [at('2026-11-20T10:00-06:00'), at('2026-11-20T10:05-06:00')]);
});

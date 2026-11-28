import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { INBOX_LIMIT, ageWords, buildInbox, senderLabel, type InboxEvent } from '../src/lib/seat-inbox';

/**
 * Pure checks of the seat inbox feed (card agentic-os-redesign, Phase D card 4, seat ruling 2026-11-28 14:04).
 * A row is a fixed sentence from kind, sender label and age: no message text. Unread means the event id is above the cursor of the seat
 * (the lane_watermark row); the feed never writes the cursor. The query selects no body and no detail column at all: a message body can hold a
 * listed id, a sha with listed digits or free text, and the page has no scan step. Each test names the source change that breaks it.
 */

const NOW = Date.parse('2026-11-28T20:30:00.000Z');
const SENDER = 'aaaaaaaa-1111-4222-8333-444444444444';
const ev = (id: number, over: Partial<InboxEvent> = {}): InboxEvent => ({ id, kind: 'note', senderSid: SENDER, senderName: 'Coord hooks', atMs: NOW - 7 * 60_000, ...over });

test.describe('buildInbox', () => {
  // Breaks when the sentence changes shape or holds more than kind, sender and age.
  test('I1 a row is a fixed sentence from sender, kind and age', () => {
    const inbox = buildInbox([ev(10)], 5, NOW);
    expect(inbox.rows[0]?.sentence).toBe('Coord hooks #aaaaaaaa sent the seat a message, 7 min ago');
  });

  // Breaks when the sender id is shown in full or the 8 character handle is dropped.
  test('I2 the sender is "name #sid8", or "#sid8" with no name, and never the full id', () => {
    expect(senderLabel(SENDER, 'Coord hooks')).toBe('Coord hooks #aaaaaaaa');
    expect(senderLabel(SENDER, null)).toBe('#aaaaaaaa');
    expect(JSON.stringify(buildInbox([ev(10)], 5, NOW))).not.toContain(SENDER);
  });

  // Breaks when an unknown kind is passed through as raw text.
  test('I3 an unknown kind reads "an event", and a handoff reads "a handoff"', () => {
    expect(buildInbox([ev(10, { kind: 'weird <b>x</b>' })], 5, NOW).rows[0]?.sentence).toContain('sent the seat an event,');
    expect(buildInbox([ev(10, { kind: 'handoff' })], 5, NOW).rows[0]?.sentence).toContain('sent the seat a handoff,');
  });

  // Breaks when the kind is read from the word table with no own-property check: "constructor" and "__proto__" are found on every object.
  test('I3b a kind that is a property of every object reads "an event", never the property text', () => {
    for (const kind of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
      const sentence = buildInbox([ev(10, { kind })], 5, NOW).rows[0]?.sentence ?? '';
      expect(sentence, kind).toContain('sent the seat an event,');
      expect(sentence, kind).not.toContain('function');
      expect(sentence, kind).not.toContain('[object');
    }
  });

  // Breaks when the age boundaries move or a future time shows a negative age.
  test('I4 age words: just now, minutes, hours, days, and a future time is just now', () => {
    expect(ageWords(NOW - 30_000, NOW)).toBe('just now');
    expect(ageWords(NOW - 59 * 60_000, NOW)).toBe('59 min ago');
    expect(ageWords(NOW - 60 * 60_000, NOW)).toBe('1 h ago');
    expect(ageWords(NOW - 25 * 3_600_000, NOW)).toBe('1 d ago');
    expect(ageWords(NOW + 5 * 60_000, NOW)).toBe('just now');
  });

  // Breaks when unread is decided by time (a time compare) or the compare is off by one.
  test('I5 unread is an event id above the cursor; an id equal to the cursor is read', () => {
    const inbox = buildInbox([ev(12), ev(11), ev(10)], 10, NOW);
    expect(inbox.rows.map((r) => r.unread)).toEqual([true, true, false]);
    expect(inbox.unread).toBe(2);
  });

  // Breaks when a missing cursor row counts as 0 unread (a lie) or as all unread.
  test('I6 no cursor row means unread is not checked: null, never 0', () => {
    const inbox = buildInbox([ev(12), ev(11)], null, NOW);
    expect(inbox.unread).toBeNull();
    expect(inbox.rows.every((r) => r.unread === null)).toBe(true);
  });

  // Breaks when the cap is gone or the extra row is shown or the cut is not flagged.
  test('I7 the feed shows 20 rows and flags that more exist', () => {
    expect(INBOX_LIMIT).toBe(20);
    const many = Array.from({ length: 21 }, (_, i) => ev(100 - i));
    const inbox = buildInbox(many, 0, NOW);
    expect(inbox.rows).toHaveLength(20);
    expect(inbox.more).toBe(true);
    expect(buildInbox(many.slice(0, 20), 0, NOW).more).toBe(false);
  });

  // Breaks when an extra field of the input (a body) is copied to the output.
  test('I8 no field outside kind, sender and age reaches the result', () => {
    const withBody = { ...ev(10), body: 'BODY_CANARY_ab12', detail: { x: 'DETAIL_CANARY_cd34' } } as InboxEvent;
    const text = JSON.stringify(buildInbox([withBody], 5, NOW));
    expect(text).not.toContain('BODY_CANARY_ab12');
    expect(text).not.toContain('DETAIL_CANARY_cd34');
  });

  // Breaks when an empty list reads as not checked (null) or as an error: an empty inbox is a real, checked 0.
  test('I9 an empty list gives no rows and 0 unread (a checked, empty inbox)', () => {
    const inbox = buildInbox([], 5, NOW);
    expect(inbox).toEqual({ unread: 0, rows: [], more: false });
  });
});

test.describe('the inbox query', () => {
  // Breaks when the query selects a body, a detail or every column (seat ruling 14:04: no body column in the query at all).
  test('Q1 the query file selects no body, no detail and no star', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/server/queries/seat-inbox-query.ts', import.meta.url)), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).toMatch(/lane_event/); // the file really holds the query
    expect(code).not.toMatch(/\bbody\b/i);
    expect(code).not.toMatch(/\bdetail\b/i);
    expect(code).not.toMatch(/SELECT\s+\*|\.\*|e\.\*/i);
  });
});

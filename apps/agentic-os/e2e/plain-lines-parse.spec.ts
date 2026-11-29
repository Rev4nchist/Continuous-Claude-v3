import { expect, test } from '@playwright/test';

import { parsePlainLines } from '../src/lib/plain-lines-parse';

/**
 * Pure checks of the plain line file reader of the Work tab (card aos-plain-lines). The file is written by scripts/coordination/plain-lines.mjs:
 * { version: 1, lines: { <lane id>: { hash, line | null, keep?, at, by } } }. The reader gives a map from lane id to the plain line, or to null
 * when the lane keeps its title ("the title says it"). A missing file is normal (no batch ran yet). A bad file is never read as empty without a
 * word: the page says so. Each test names the source change that breaks it.
 */

const file = (lines: Record<string, unknown>, version: unknown = 1) => JSON.stringify({ version, lines });
const rec = (line: unknown, extra: Record<string, unknown> = {}) => ({ hash: 'h', line, at: '2026-11-28T19:00:00.000Z', by: 'batch', ...extra });

test.describe('parsePlainLines', () => {
  // Breaks when a line is dropped, a keep record reads as a line, or the key is not the lane id.
  test('L1 a line maps by lane id; a keep record maps to null', () => {
    const r = parsePlainLines(file({ 'lane-a': rec('Shows the work.'), 'lane-b': rec(null, { keep: true }) }));
    expect(r.problem).toBeNull();
    expect(r.lines.get('lane-a')).toBe('Shows the work.');
    expect(r.lines.has('lane-b')).toBe(true);
    expect(r.lines.get('lane-b')).toBeNull();
  });

  // Breaks when a missing file reads as a problem: before the first batch every card says "No plain line yet" and the page stays quiet.
  test('L2 a missing file is an empty map and no problem', () => {
    const r = parsePlainLines(null);
    expect(r.problem).toBeNull();
    expect(r.lines.size).toBe(0);
  });

  // Breaks when an unreadable file (a link, a too large file) is folded to "missing".
  test('L3 an unreadable file (empty text) is a problem, with an empty map', () => {
    const r = parsePlainLines('');
    expect(r.problem).toBe('The plain lines file could not be read.');
    expect(r.lines.size).toBe(0);
  });

  // Breaks when a corrupt file, a wrong shape or another version is read as an empty store with no word.
  test('L4 bad JSON, a wrong shape and another version are one problem line', () => {
    for (const text of ['{nope', '[]', 'null', '"x"', file({}, 2), JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, lines: [] })]) {
      const r = parsePlainLines(text);
      expect(r.problem, text).toBe('The plain lines file is not valid.');
      expect(r.lines.size).toBe(0);
    }
  });

  // Breaks when a blank line or a non-string line is passed on: the card would show nothing.
  test('L5 a record with a blank or non-string line (and no keep) is left out', () => {
    const r = parsePlainLines(file({ 'a': rec('   '), 'b': rec(42), 'c': rec(null), 'd': rec('ok line') }));
    expect([...r.lines.keys()]).toEqual(['d']);
  });

  // Breaks when a huge text reaches the page.
  test('L6 a line over 400 characters is left out', () => {
    const r = parsePlainLines(file({ a: rec('x'.repeat(401)), b: rec('y'.repeat(400)) }));
    expect([...r.lines.keys()]).toEqual(['b']);
  });

  // Breaks when a key that is not a plain lane id (a path piece, an object property name, a long id) is accepted.
  test('L7 a key that is not a plain lane id is left out', () => {
    const r = parsePlainLines(file({ '../x': rec('a'), 'A_B': rec('b'), [`${'a'.repeat(65)}`]: rec('c'), 'good-id': rec('d') }));
    expect([...r.lines.keys()]).toEqual(['good-id']);
  });

  // Breaks when a holder line is dropped: the holder's line shows the same way.
  test('L8 a holder line reads like a batch line', () => {
    expect(parsePlainLines(file({ a: rec('Mine.', { by: 'holder' }) })).lines.get('a')).toBe('Mine.');
  });

  // Breaks when the reader keeps every record of a huge file.
  test('L9 at most 5000 records are read', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 6000; i += 1) many[`lane-${i}`] = rec('x');
    expect(parsePlainLines(file(many)).lines.size).toBe(5000);
  });

  // Breaks when a control character or a line break survives into the card front.
  test('L10 a line with a line break or control character is left out', () => {
    const r = parsePlainLines(file({ a: rec('one\ntwo'), b: rec('one\u0007two'), c: rec('fine') }));
    expect([...r.lines.keys()]).toEqual(['c']);
  });
});

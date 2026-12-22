import { expect, test } from '@playwright/test';

import * as boardMask from '../../../scripts/coordination/board-mask.mjs';
import {
  COMMENT, GOLD_PR, GOLD_SHA, IDS, PR, SHA, UNLISTED_NUMBER, VARIANTS, WORD, ZERO_WIDTH, fullwidth, listFiles, plant,
} from '../../../scripts/coordination/fixtures/leak-corpus.mjs';

/**
 * maskDeep and countDeep of scripts/coordination/board-mask.mjs (card board-mcp-p1-read-core, contract K3 of the build proposal).
 * Pure Node, made-up ids only. Written from the contract, before the code: until board-mask.mjs exports the two functions, every row that needs
 * one fails with "board-mask.mjs does not export <name>", and only the rows named "control" pass.
 *
 * One test covers all id forms of a group and reports the labels that failed: Playwright restarts its worker after each failed test, so one test
 * per form makes a red run take minutes.
 *
 * Each group has a control row: it uses only the matcher that exists today, and shows that a planted id IS found. Without it a row could pass
 * because nothing was planted. Each row names the source change that breaks it.
 *
 * Numbers follow the rule of the text (lead and seat, 2026-12-22): a JSON number is masked exactly when countListed(String(n), ids) is above 0, so with
 * 7 digits or more. A bare short number stays: a lease time or a rank would else turn into the token. Which number fields an answer may hold is
 * the closed list of scripts/coordination/board-mask.test.mjs.
 */

type MaskDeep = <T>(value: T, ids: unknown) => { value: T; masked: number };
type CountDeep = (value: unknown, ids: unknown) => number;

const { TOKEN, countListed, maskListed, readerView, readIdList } = boardMask;
const ids = [...IDS];

/** The function under test, or the one error of the RED run. Read off the namespace, so a missing export fails its own rows and not the import. */
function need(name: 'maskDeep'): MaskDeep;
function need(name: 'countDeep'): CountDeep;
function need(name: string): unknown {
  const fn = (boardMask as Record<string, unknown>)[name];
  if (typeof fn !== 'function') throw new Error(`board-mask.mjs does not export ${name}`);
  return fn;
}

/** Listed ids in a text, as written and as a reader sees it. The existing matcher, so a row does not trust countDeep to judge maskDeep. */
const hits = (text: string): number => countListed(text, ids) + countListed(readerView(text), ids);

/** Every key and every string or number of a value, each as its own text. */
function leaves(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return typeof value === 'string' || typeof value === 'number' ? [String(value)] : [];
  return Object.entries(value).flatMap(([key, inner]) => [...(Array.isArray(value) ? [] : [key]), ...leaves(inner)]);
}
const hitsIn = (value: unknown): number => hits(JSON.stringify(value)) + leaves(value).reduce((sum, text) => sum + hits(text), 0);

const leaking = VARIANTS.filter((v) => v.leaks);
const clean = VARIANTS.filter((v) => !v.leaks);

test.describe('the corpus', () => {
  test('control: the planted ids are strings, and the real list reader gives the same ids', () => {
    // Breaks when an id becomes a number (the matcher then finds nothing and every row below passes), or when the fixture files lose an id.
    expect(ids.every((id) => typeof id === 'string')).toBe(true);
    expect(countListed(`see #${PR}`, [Number(PR)]), 'the matcher skips an id that is not a string').toBe(0);
    const files: Record<string, string> = listFiles();
    const read = (path: string) => files[path.replace(/\\/g, '/').replace(/^ROOT\//, '')];
    expect(readIdList('ROOT', read, () => ['rows.json']).sort()).toEqual([...ids].sort());
  });
});

test.describe('strings', () => {
  test('control: the matcher finds each leaking text and none of the clean ones', () => {
    // Breaks when a variant stops holding a planted id, or when a clean text starts to hold one.
    expect(leaking.filter((v) => hits(v.text) === 0).map((v) => v.label)).toEqual([]);
    expect(clean.filter((v) => hits(v.text) > 0).map((v) => v.label)).toEqual([]);
    expect(leaking.length).toBeGreaterThan(0);
    expect(clean.length).toBeGreaterThan(0);
  });

  test('masks each form of a listed id in every field, at every depth', () => {
    // Breaks when maskDeep skips a depth, a list or an id form, or runs only one of the two passes (raw text, then reader view).
    const maskDeep = need('maskDeep');
    const left: string[] = [];
    for (const v of leaking) {
      const planted = plant(v.text);
      const fields = leaves(planted).filter((text) => text === v.text).length;
      const out = maskDeep(planted, ids);
      if (hitsIn(out.value) > 0) left.push(`${v.label}: an id is left`);
      if (out.masked < fields) left.push(`${v.label}: ${out.masked} masked in ${fields} fields`);
      if (!out.value.events[0].body.includes(TOKEN)) left.push(`${v.label}: no token in the text`);
      if (out.value.events[0].id !== '17') left.push(`${v.label}: a field with no listed id changed`);
    }
    expect(left).toEqual([]);
  });

  const mixed = `#${PR}${ZERO_WIDTH}7 and #${PR.slice(0, 2)}${ZERO_WIDTH}${PR.slice(2)}`;

  test('control: a text with two ids, one that only the raw text shows and one that only the reader view shows', () => {
    // Breaks when the two ids of the text stand in the same view.
    expect([countListed(mixed, ids), countListed(readerView(mixed), ids)]).toEqual([1, 1]);
    expect(countListed(maskListed(mixed, ids).text, ids), 'the raw pass alone looks clean').toBe(0);
    expect(countListed(readerView(maskListed(mixed, ids).text), ids), 'and leaves the other id').toBe(1);
  });

  test('masks both ids of that text', () => {
    // Breaks when maskDeep picks the pass with more hits instead of running one after the other.
    expect(need('maskDeep')({ note: mixed }, ids)).toEqual({ value: { note: `#${TOKEN}7 and #${TOKEN}` }, masked: 2 });
  });

  test('masks a folded sha that stands right after an old token', () => {
    // Breaks when the reader pass reads the token itself: it ends in a hex letter, and the letter and the sha make one run that is no listed sha.
    const glued = `${TOKEN}${fullwidth(GOLD_SHA)}`;
    expect(countListed(readerView(glued), ids), 'control: the matcher cannot see it, so 0 hits prove nothing here').toBe(0);
    expect(need('maskDeep')({ note: glued }, ids)).toEqual({ value: { note: `${TOKEN}${TOKEN}` }, masked: 1 });
  });

  test('gives a copy and leaves its input alone', () => {
    // Breaks when maskDeep writes into the rows it got: a cached board would then change under a second reader.
    const planted = plant(`see PR ${PR} now`);
    const before = structuredClone(planted);
    need('maskDeep')(planted, ids);
    expect(planted).toEqual(before);
  });

  test('leaves each clean text as it is', () => {
    // Breaks when maskDeep is wider than the matcher: a board full of masked plain numbers is of no use.
    const maskDeep = need('maskDeep');
    for (const v of clean) {
      const planted = plant(v.text);
      expect(maskDeep(planted, ids), v.label).toEqual({ value: planted, masked: 0 });
    }
  });
});

test.describe('object keys', () => {
  const byKey = { counts: { [`PR ${PR}`]: 'first', plain: 'second' } };

  test('control: the matcher finds the id in the key', () => {
    // Breaks when the planted key stops holding a listed id.
    expect(Object.keys(byKey.counts).filter((key) => hits(key) > 0)).toHaveLength(1);
  });

  test('masks a key and keeps its value', () => {
    // Breaks when maskDeep walks the values only.
    const out = need('maskDeep')(byKey, ids);
    expect(out.value).toEqual({ counts: { [`PR ${TOKEN}`]: 'first', plain: 'second' } });
    expect(out.masked).toBe(1);
  });

  const same = [`PR ${PR}`, `PR ${GOLD_PR}`, `PR ${WORD}`];

  test('control: three different keys mask to one text', () => {
    // Breaks when the keys stop colliding: the two rows below would then pass with no rule at all.
    expect(new Set(same).size).toBe(3);
    expect(same.map((key) => maskListed(key, ids).text)).toEqual(same.map(() => `PR ${TOKEN}`));
  });

  test('keeps every value when keys mask to the same text: the first keeps the text, the next get -2 and -3', () => {
    // Breaks when a later key writes over an earlier one: a value is then lost with no word.
    const out = need('maskDeep')({ counts: { [same[0]]: 'first', plain: 'between', [same[1]]: 'second', [same[2]]: 'third' } }, ids);
    expect(Object.entries(out.value.counts)).toEqual([
      [`PR ${TOKEN}`, 'first'], ['plain', 'between'], [`PR ${TOKEN}-2`, 'second'], [`PR ${TOKEN}-3`, 'third'],
    ]);
    expect(out.masked, 'the number after the token is not a second mask').toBe(3);
  });

  test('takes the next free number when the object already holds the key, before or after', () => {
    // Breaks when the number is checked only against the keys written so far: a key that comes later is then overwritten, or overwrites.
    const maskDeep = need('maskDeep');
    const taken = `PR ${TOKEN}-2`;
    const want = { [`PR ${TOKEN}`]: 'first', [taken]: 'own', [`PR ${TOKEN}-3`]: 'second' };
    expect(maskDeep({ [taken]: 'own', [same[0]]: 'first', [same[1]]: 'second' }, ids).value, 'the key stands before').toEqual(want);
    expect(maskDeep({ [same[0]]: 'first', [same[1]]: 'second', [taken]: 'own' }, ids).value, 'the key stands after').toEqual(want);
  });
});

test.describe('numbers', () => {
  const long = Number(COMMENT);
  const short = Number(PR);

  test('control: the matcher finds a long listed number with no context, and no short one', () => {
    // Breaks when a planted number leaves the list, or when the matcher starts to count a bare short number.
    expect([long, -long, long + 0.5].map((n) => countListed(String(n), ids))).toEqual([1, 1, 1]);
    expect([short, Number(GOLD_PR), UNLISTED_NUMBER, long + 1].map((n) => countListed(String(n), ids))).toEqual([0, 0, 0, 0]);
    expect(ids).toEqual(expect.arrayContaining([PR, GOLD_PR]));
  });

  test('masks a number that the matcher finds, at every depth and under every name', () => {
    // Breaks when maskDeep handles strings only: an event detail can hold a comment id as a JSON number.
    const out = need('maskDeep')({ comment: long, list: [long, { deep: [-long] }], lane: { size: long, part: long + 0.5 } }, ids);
    expect(out).toEqual({ value: { comment: TOKEN, list: [TOKEN, { deep: [TOKEN] }], lane: { size: TOKEN, part: TOKEN } }, masked: 5 });
  });

  test('leaves every other number, a boolean, null and an empty value as they are', () => {
    // Breaks when the number rule is wider than the matcher: a lease time that equals a listed PR number would then be hidden.
    const value = {
      lease_left_s: short, size: short, list: [Number(GOLD_PR)], next: long + 1, pr: UNLISTED_NUMBER, zero: 0, part: 1.5, yes: true, no: false, none: null,
      empty: [], object: {}, text: '',
    };
    expect(need('maskDeep')(value, ids)).toEqual({ value, masked: 0 });
  });

  test('masks a long listed number as the size of a file, next to its uri and digest', () => {
    // Breaks when the mask has an exception for something that looks like a skill entry.
    const file = { uri: 'skill://board-guide/SKILL.md', digest: `sha256:${'0'.repeat(64)}`, size: long };
    expect(need('maskDeep')({ files: [file] }, ids)).toEqual({ value: { files: [{ ...file, size: TOKEN }] }, masked: 1 });
  });

  test('masks the text and keeps the number when both hold the same listed id', () => {
    // Breaks when a hit in one field decides for its neighbour.
    const out = need('maskDeep')({ note: `see #${PR}`, lease_left_s: short }, ids);
    expect(out).toEqual({ value: { note: `see #${TOKEN}`, lease_left_s: short }, masked: 1 });
  });
});

test.describe('values that JSON cannot carry', () => {
  /** An object inside an object, `levels` deep, with `text` at the bottom. */
  const nest = (levels: number, text: string): unknown => {
    let value: unknown = { note: text };
    for (let i = 1; i < levels; i += 1) value = { in: value };
    return value;
  };
  const cycle = (text: string): unknown => {
    const value: Record<string, unknown> = { note: text };
    value.list = [{ back: value }];
    return value;
  };
  const refused: [string, (text: string) => unknown][] = [
    ['a cycle', cycle], ['250 levels', (text) => nest(250, text)], ['20000 levels', (text) => nest(20_000, text)],
    ['a Date', (text) => ({ note: text, v: new Date(0) })], ['a Map', (text) => ({ v: new Map([['note', text]]) })], ['a function', (text) => ({ v: () => text })],
    ['a bigint', (text) => ({ note: text, v: BigInt(1) })], ['NaN', (text) => ({ note: text, v: [Number.NaN] })],
  ];

  test('control: JSON hides an id in a Map and in a function, so a count of 0 proves nothing there', () => {
    // Breaks when JSON starts to write these values: the two rows below would then not be needed.
    for (const v of [new Map([['note', `see #${PR}`]]), () => `see #${PR}`]) expect(hits(String(JSON.stringify({ v })))).toBe(0);
  });

  for (const name of ['maskDeep', 'countDeep'] as const) {
    test(`${name} throws MASK_INPUT with a fixed text for a cycle, too many levels and a value that JSON changes or drops`, () => {
      // Breaks when one of them passes in silence, overflows the stack, or puts board data in the error text.
      const fn = name === 'maskDeep' ? need('maskDeep') : need('countDeep');
      const errorOf = (value: unknown): { code?: string; message: string } => {
        try {
          fn(value, ids);
          return { message: 'nothing was thrown' };
        } catch (error) {
          return error as { code?: string; message: string };
        }
      };
      const wrong = refused.filter(([, make]) => {
        const [first, second] = [errorOf(make(`see #${PR}`)), errorOf(make('a clean text'))];
        return first.code !== 'MASK_INPUT' || second.code !== 'MASK_INPUT' || first.message !== second.message || hits(first.message) > 0;
      });
      expect(wrong.map(([label]) => label)).toEqual([]);
    });
  }

  test('masks at 150 levels', () => {
    // Breaks when a much lower limit on the levels is used.
    const out = need('maskDeep')(nest(150, `see #${PR}`), ids);
    expect(out).toEqual({ value: nest(150, `see #${TOKEN}`), masked: 1 });
  });

  test('the same object in two places is no cycle, and each place is masked', () => {
    // Breaks when every object that was seen before counts as a cycle, or when the second place is skipped.
    const shared = { note: `see #${PR}` };
    const clean = { note: `see #${TOKEN}` };
    expect(need('maskDeep')({ a: shared, list: [shared, { b: shared }] }, ids)).toEqual({ value: { a: clean, list: [clean, { b: clean }] }, masked: 3 });
    expect(need('countDeep')({ a: shared, b: shared }, ids)).toBeGreaterThan(0);
  });

  test('__proto__ is an ordinary key: its value is kept and masked', () => {
    // Breaks when the copy is made by plain assignment: the value then becomes the prototype, and it is in no key and in no JSON text.
    const planted: unknown = JSON.parse(`{"__proto__":{"note":"see #${PR}"},"a":1}`);
    const out = need('maskDeep')(planted, ids);
    expect(JSON.stringify(out.value)).toBe(`{"__proto__":{"note":"see #${TOKEN}"},"a":1}`);
    expect(Object.getPrototypeOf(out.value)).toBe(Object.prototype);
    expect(out.masked).toBe(1);
    expect(need('countDeep')(planted, ids)).toBeGreaterThan(0);
  });
});

test.describe('the id list', () => {
  const bad: [string, unknown][] = [['undefined', undefined], ['null', null], ['an empty list', []], ['a string', PR]];
  /** Each list also holds a good id, so only a check of every value can refuse it. */
  const mixed: [string, unknown][] = [
    ['a number', [PR, Number(COMMENT)]], ['an empty string', [PR, '']], ['null', [PR, null]], ['undefined', [PR, undefined]], ['a list', [PR, [COMMENT]]],
  ];

  /** Labels of the lists that `name` does not refuse with LISTED_IDS and a text with no listed id. */
  function notRefused(name: 'maskDeep' | 'countDeep', lists: [string, unknown][]): string[] {
    const fn = name === 'maskDeep' ? need('maskDeep') : need('countDeep');
    return lists.filter(([, list]) => {
      try {
        fn({ note: `head ${SHA}` }, list);
        return true;
      } catch (error) {
        return !(error instanceof Error) || (error as { code?: string }).code !== 'LISTED_IDS' || hits(error.message) > 0;
      }
    }).map(([label]) => label);
  }

  test('control: the matcher answers 0 with no list, so a missing list looks clean', () => {
    // Breaks when the matcher itself starts to refuse: the rows below would then not be needed.
    expect(countListed(`#${PR}`, undefined as unknown as string[])).toBe(0);
    expect(countListed(`#${PR}`, ids)).toBeGreaterThan(0);
  });

  test('control: the matcher skips a number in the list, and the good id next to it hides that', () => {
    // Breaks when the matcher starts to read numbers: the mixed lists would then be safe.
    const list = [PR, Number(COMMENT)] as string[];
    expect(countListed(`#${PR}`, list)).toBe(1);
    expect(countListed(`comment ${COMMENT}`, list)).toBe(0);
  });

  for (const name of ['maskDeep', 'countDeep'] as const) {
    test(`${name} throws LISTED_IDS when the list is missing, empty or no list`, () => {
      // Breaks when a missing list gives an unmasked answer (fail open), or when the error text repeats board data.
      expect(notRefused(name, bad)).toEqual([]);
    });

    test(`${name} throws LISTED_IDS when the list holds a value that is not a non-empty string`, () => {
      // Breaks when only the length of the list is checked: an id that arrives as a number is then never found.
      expect(notRefused(name, mixed)).toEqual([]);
    });
  }
});

test.describe('countDeep', () => {
  const places: [string, unknown][] = [
    ['a nested string', { a: [{ b: `see #${PR}` }] }],
    ['a key', { [`PR ${PR}`]: 1 }],
    ['a long number', { a: [Number(COMMENT)] }],
    ['a text that only the reader view shows', { a: `see PR ${PR.slice(0, 2)}${ZERO_WIDTH}${PR.slice(2)}` }],
  ];

  test('control: the matcher finds an id in each of these values', () => {
    // Breaks when a value stops holding a planted id.
    expect(places.filter(([, value]) => hitsIn(value) === 0).map(([label]) => label)).toEqual([]);
  });

  test('counts an id in each of these values', () => {
    // Breaks when the last check looks at fewer places than the mask: a leak then passes it.
    const countDeep = need('countDeep');
    expect(places.filter(([, value]) => countDeep(value, ids) === 0).map(([label]) => label)).toEqual([]);
  });

  test('counts what only the decoded text shows, and what only the JSON text shows', () => {
    // Breaks when the last check reads the fields only, or the JSON text only.
    const countDeep = need('countDeep');
    const decoded = { note: `PR\r\n${PR}` };
    const word = `${JSON.stringify(String.fromCodePoint(1)).slice(2, -1)}ZZ`;
    const encoded = { note: `${String.fromCodePoint(1)}ZZ` };
    expect([countListed(decoded.note, ids), countListed(JSON.stringify(decoded), ids)], 'control: only the decoded text').toEqual([1, 0]);
    expect([countListed(encoded.note, [word]), countListed(JSON.stringify(encoded), [word])], 'control: only the JSON text').toEqual([0, 1]);
    expect(countDeep(decoded, ids)).toBeGreaterThan(0);
    expect(countDeep(encoded, [word])).toBeGreaterThan(0);
  });

  test('is 0 for a number that maskDeep leaves', () => {
    // Breaks when the two functions use different number rules: every answer with that lease time would then be refused.
    expect(need('countDeep')({ lease_left_s: Number(PR), lane: { size: Number(GOLD_PR) }, next: Number(COMMENT) + 1 }, ids)).toBe(0);
  });

  test('is 0 after maskDeep for every text, and 0 for clean data', () => {
    // Breaks when the two functions do not agree: one card would then block the whole board.
    const maskDeep = need('maskDeep');
    const countDeep = need('countDeep');
    for (const v of leaking) expect(countDeep(maskDeep(plant(v.text), ids).value, ids), v.label).toBe(0);
    for (const [label, value] of places) expect(countDeep(maskDeep(value, ids).value, ids), label).toBe(0);
    for (const v of clean) expect(countDeep(plant(v.text), ids), v.label).toBe(0);
  });
});

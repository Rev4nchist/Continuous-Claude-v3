import { expect, test } from '@playwright/test';

import * as boardMask from '../../../scripts/coordination/board-mask.mjs';
import {
  COMMENT, GOLD_PR, IDS, PR, SHA, UNLISTED_NUMBER, VARIANTS, ZERO_WIDTH, listFiles, plant, skillEntry,
} from '../../../scripts/coordination/fixtures/leak-corpus.mjs';

/**
 * maskDeep and countDeep of scripts/coordination/board-mask.mjs (card board-mcp-p1-read-core, contract K3 and rule R4 of the build proposal).
 * Pure Node, made-up ids only. Written from the contract, before the code: until board-mask.mjs exports the two functions, every row that needs
 * one fails with "board-mask.mjs does not export <name>", and only the rows named "control" pass.
 *
 * One test covers all id forms of a group and reports the labels that failed: Playwright restarts its worker after each failed test, so one test
 * per form makes a red run take minutes.
 *
 * Each group has a control row: it uses only the matcher that exists today, and shows that a planted id IS found. Without it a row could pass
 * because nothing was planted. Each row names the source change that breaks it.
 *
 * Rule R4: a skill entry holds the size of each file, and a client rejects a skill whose size changed. So the number rule leaves out the `size` of
 * a LOADED skill entry. The caller names the loaded entries: maskDeep(value, ids, { skills }), countDeep(value, ids, { skills }).
 */

type Options = { skills?: ReturnType<typeof skillEntry>[] };
type MaskDeep = <T>(value: T, ids: unknown, options?: Options) => { value: T; masked: number };
type CountDeep = (value: unknown, ids: unknown, options?: Options) => number;

const { TOKEN, countListed, readerView, readIdList } = boardMask;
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
});

test.describe('numbers', () => {
  test('control: the matcher finds the same numbers as text', () => {
    // Breaks when a planted number leaves the list.
    for (const id of [PR, GOLD_PR, COMMENT]) expect(countListed(`#${id}`, ids)).toBeGreaterThan(0);
    expect(countListed(`#${UNLISTED_NUMBER}`, ids)).toBe(0);
  });

  test('masks a number that is a listed id, at every depth', () => {
    // Breaks when maskDeep handles strings only: an event detail holds a PR as a JSON number.
    const out = need('maskDeep')({ pr: Number(PR), list: [Number(COMMENT), { deep: Number(GOLD_PR) }] }, ids);
    expect(out).toEqual({ value: { pr: TOKEN, list: [TOKEN, { deep: TOKEN }] }, masked: 3 });
  });

  test('leaves an unlisted number, a boolean, null and an empty value as they are', () => {
    // Breaks when the number rule masks by length or by field name, or when the copy changes a type.
    const value = { pr: UNLISTED_NUMBER, zero: 0, part: 1.5, yes: true, no: false, none: null, list: [], object: {}, text: '' };
    expect(need('maskDeep')(value, ids)).toEqual({ value, masked: 0 });
  });

  test('masks a board field named size', () => {
    // Breaks when the skill rule leaves out every field with the name size.
    const out = need('maskDeep')({ lane: { size: Number(PR) }, files: [{ size: Number(COMMENT) }] }, ids);
    expect(out).toEqual({ value: { lane: { size: TOKEN }, files: [{ size: TOKEN }] }, masked: 2 });
  });
});

test.describe('the size of a loaded skill entry', () => {
  const sizes = [Number(PR), Number(COMMENT)];

  test('control: the matcher finds the size on the wire', () => {
    // Breaks when the planted size leaves the list: the rows below would then pass with no rule at all.
    expect(hits(JSON.stringify(skillEntry('board-guide', Number(COMMENT))))).toBeGreaterThan(0);
    expect(ids).toContain(String(sizes[0]));
  });

  test('a loaded entry keeps a size that equals a planted id', () => {
    // Breaks when the number rule also covers a skill entry: the client then rejects the skill.
    const maskDeep = need('maskDeep');
    for (const size of sizes) {
      const loaded = skillEntry('board-guide', size);
      const answer = { skills: [structuredClone(loaded)] };
      expect(maskDeep(answer, ids, { skills: [loaded] })).toEqual({ value: { skills: [loaded] }, masked: 0 });
    }
  });

  test('countDeep does not count the size of a loaded entry, and still counts an id in its text', () => {
    // Breaks when the last check of an answer refuses every skills/list, or when the whole entry is left out of the count.
    const countDeep = need('countDeep');
    const loaded = skillEntry('board-guide', Number(COMMENT));
    expect(countDeep({ skills: [structuredClone(loaded)] }, ids, { skills: [loaded] })).toBe(0);
    const dirty = { ...loaded, frontmatter: { ...loaded.frontmatter, description: `see #${PR}` } };
    expect(countDeep({ skills: [dirty] }, ids, { skills: [loaded] })).toBeGreaterThan(0);
  });

  test('board data with the same number is masked, also next to a loaded entry', () => {
    // Breaks when naming the loaded entries turns the number rule off for the whole answer, or for each object that only looks like an entry.
    const loaded = skillEntry('board-guide', Number(PR));
    const lookAlike = skillEntry('not-loaded', Number(PR));
    const out = need('maskDeep')({ skills: [structuredClone(loaded)], lane: { size: Number(PR) }, detail: lookAlike }, ids, { skills: [loaded] });
    expect(out.value.skills).toEqual([loaded]);
    expect(out.value.lane).toEqual({ size: TOKEN });
    expect(out.value.detail.resources[0].size).toBe(TOKEN);
    expect(out.masked).toBe(2);
  });
});

test.describe('the id list', () => {
  const bad: [string, unknown][] = [['undefined', undefined], ['null', null], ['an empty list', []], ['a string', PR]];

  test('control: the matcher answers 0 with no list, so a missing list looks clean', () => {
    // Breaks when the matcher itself starts to refuse: the rows below would then not be needed.
    expect(countListed(`#${PR}`, undefined as unknown as string[])).toBe(0);
    expect(countListed(`#${PR}`, ids)).toBeGreaterThan(0);
  });

  for (const name of ['maskDeep', 'countDeep'] as const) {
    test(`${name} throws LISTED_IDS when the list is missing, empty or no list`, () => {
      // Breaks when a missing list gives an unmasked answer (fail open), or when the error text repeats board data.
      const fn = name === 'maskDeep' ? need('maskDeep') : need('countDeep');
      for (const [label, list] of bad) {
        let caught: unknown = null;
        try {
          fn({ note: `head ${SHA}` }, list);
        } catch (error) {
          caught = error;
        }
        expect(caught, label).toBeInstanceOf(Error);
        expect((caught as { code?: string }).code, label).toBe('LISTED_IDS');
        expect(hits((caught as Error).message), label).toBe(0);
      }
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

  test('is 0 after maskDeep for every text, and 0 for clean data', () => {
    // Breaks when the two functions do not agree: one card would then block the whole board.
    const maskDeep = need('maskDeep');
    const countDeep = need('countDeep');
    for (const v of leaking) expect(countDeep(maskDeep(plant(v.text), ids).value, ids), v.label).toBe(0);
    for (const v of clean) expect(countDeep(plant(v.text), ids), v.label).toBe(0);
  });
});

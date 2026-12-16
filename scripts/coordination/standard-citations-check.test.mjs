import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCitations, findCitations } from './standard-citations-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const files = (map) => (rel) => (rel in map ? map[rel] : null);
const CARD = '.claude/rules-ondemand/lane-board.md';

test('SC1 a citation whose line holds the quoted text passes', () => {
  const std = 'A row: code today `lane-board.md:2` "second line".';
  const r = checkCitations(std, files({ [CARD]: 'first line\nthe second line here\nthird\n' }));
  assert.equal(r.citations, 1);
  assert.deepEqual(r.problems, []);
});

test('SC2 a line past the end of the file is a problem', () => {
  const std = 'row `lane-board.md:5` "x"';
  const r = checkCitations(std, files({ [CARD]: 'a\nb\nc\n' }));
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /past the end \(the file has 3 lines\)/);
});

test('SC3 a quote that is not on the cited line is a problem, even when another line holds it', () => {
  const std = 'row `lane-board.md:1` "needle"';
  const r = checkCitations(std, files({ [CARD]: 'hay\nneedle\n' }));
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /does not hold the quoted text "needle"/);
});

test('SC4 a range passes when any line in it holds the quote and fails past the end', () => {
  const std = 'a `lane-board.md:1-2` "two"\nb `lane-board.md:2-9` "two"';
  const r = checkCitations(std, files({ [CARD]: 'one\ntwo\nthree\n' }));
  assert.equal(r.citations, 2);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /standard\.md:2 .*:2-9 - past the end/);
});

test('SC5 a table cell writes a pipe in the quote as backslash-pipe and still matches', () => {
  const std = '| x | code today `lane-board.md:1` "a \\| b" |';
  const r = checkCitations(std, files({ [CARD]: 'a | b\n' }));
  assert.deepEqual(r.problems, []);
});

test('SC6 the reference file and the pointer doc resolve to their own folders', () => {
  const std = '`lane-board-reference.md:1` "ref"; `lane-board-claude-md-pointer.md:1` "ptr"';
  const r = checkCitations(std, files({
    '.claude/rules-ondemand/lane-board-reference.md': 'ref line\n',
    'docs/harness/lane-board-claude-md-pointer.md': 'ptr line\n',
  }));
  assert.deepEqual(r.problems, []);
});

test('SC7 a missing file and an unknown file name are problems', () => {
  const std = '`lane-board-reference.md:1`; `lane-board-other.md:1`';
  const r = checkCitations(std, files({}));
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0], /file does not exist/);
  assert.match(r.problems[1], /no known folder/);
});

test('SC8 text that is not a citation is ignored', () => {
  assert.deepEqual(findCitations('see lane-board.md for rules, and `lane-board.md` alone, lane-board.md:7 bare'), []);
});

test('SC9 every lane-board citation in the real standard.md resolves (the card line numbers are live)', () => {
  const std = fs.readFileSync(path.join(ROOT, 'docs', 'coordination', 'standard.md'), 'utf8');
  const readText = (rel) => {
    const p = path.join(ROOT, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  };
  const r = checkCitations(std, readText);
  assert.ok(r.citations >= 10, `expected at least 10 citations, found ${r.citations}`);
  assert.deepEqual(r.problems, []);
});

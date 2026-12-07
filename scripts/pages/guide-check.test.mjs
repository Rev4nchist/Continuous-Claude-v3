/**
 * Tests of scripts/pages/guide-check.mjs (card pages-guide). The guide is a Notion page; the check reads a saved copy.
 * Ways it can fail, one case each: empty page, a missing question, a question with no text, an answer with no live
 * link, a link to a wrong url, the page list answer that misses one page, a copied page count, and a PR number or a
 * date taken for a count.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkGuide, main, pageUrls } from './guide-check.mjs';

const URLS = {
  today: 'https://claude.ai/artifact/TODAY1',
  done: 'https://claude.ai/artifact/DONE1',
  progress: 'https://claude.ai/artifact/PROG1',
};
const link = (u) => `[open](${u})`;
const good = () => [
  '# Guide',
  '## How to read each page',
  `Today first ${link(URLS.today)}. Path to done ${link(URLS.done)}. Lanes ${link(URLS.progress)}.`,
  '## What `/pages-update` does',
  `It builds Today ${link(URLS.today)} and publishes it.`,
  '### A sub part',
  'More text of the same answer.',
  '## How to fix a wrong count',
  `Tell the seat the page ${link(URLS.today)} and the value.`,
].join('\n');

const problems = (text) => checkGuide(text, URLS);

test('a good page has no problems', () => {
  assert.deepEqual(problems(good()), []);
});

test('the empty page fails with all three questions', () => {
  const out = problems('');
  assert.equal(out.length, 3);
  assert.match(out.join('\n'), /How to read each page/);
  assert.match(out.join('\n'), /What \/pages-update does/);
  assert.match(out.join('\n'), /How to fix a wrong count/);
});

test('a missing question is named', () => {
  const out = problems(good().replace('## How to fix a wrong count', '## Something else'));
  assert.deepEqual(out, ['no heading "How to fix a wrong count"']);
});

test('a question with only a link and no text fails', () => {
  const out = problems(good().replace(`Tell the seat the page ${link(URLS.today)} and the value.`, link(URLS.today)));
  assert.deepEqual(out, ['"How to fix a wrong count" has no answer text']);
});

test('an answer with no live page link fails', () => {
  const out = problems(good().replace(`Tell the seat the page ${link(URLS.today)} and the value.`, 'Tell the seat the page and the value.'));
  assert.deepEqual(out, ['"How to fix a wrong count" links to no live page']);
});

test('a link to another artifact does not count', () => {
  const out = problems(good().replace(`Tell the seat the page ${link(URLS.today)}`, 'Tell the seat the page [open](https://claude.ai/artifact/TODAY1x)'));
  assert.deepEqual(out, ['"How to fix a wrong count" links to no live page']);
});

test('the page answer must link to all three pages', () => {
  const out = problems(good().replace(` Lanes ${link(URLS.progress)}.`, ''));
  assert.deepEqual(out, [`"How to read each page" misses the link ${URLS.progress}`]);
});

test('a copied page count fails', () => {
  for (const line of ['There are 13 asks today.', 'The page shows 14 of 20 met.', 'It holds 20 tests.', 'Now 5 open lanes wait.']) {
    assert.equal(problems(`${good()}\n${line}`).length, 1, line);
  }
});

test('a count after a PR reference, and a label-first count, are copied counts', () => {
  for (const line of ['We reviewed PR #974 and 13 asks today.', 'Open asks: 13', 'Held lanes: 4.', 'lands = 7']) {
    assert.equal(problems(`${good()}\n${line}`).length, 1, line);
  }
  assert.deepEqual(problems(`${good()}\nThe next reads of the tests: 12-31. PRs 960, 961 and 962 changed the page.`), []);
});

test('PR numbers, dates, card ids and run limits are not counts', () => {
  const lines = [
    'PRs 960 to 974 changed the tests of the pages.',
    'PR 973 lands first. Card PR #974 lanes view.',
    'Is v1 on track for 12-31, and which tests are open?',
    'Card pages-v1-sections adds the 2027 list. The page is stale after 18 hours. The cap is 150 publishes.',
  ];
  assert.deepEqual(problems(`${good()}\n${lines.join('\n')}`), []);
});

test('the page urls come from artifacts.json, and a missing entry throws', () => {
  const rows = [
    { id: 'pages-today', url: URLS.today },
    { id: 'ccv3-v1-done', url: URLS.done },
    { id: 'pages-lane-progress', url: URLS.progress },
  ];
  assert.deepEqual(pageUrls({ artifacts: rows }), URLS);
  assert.throws(() => pageUrls({ artifacts: rows.slice(1) }), /pages-today/);
});

test('the command exits 0 on a good page, 1 on the empty page and 2 on bad input', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => { const file = path.join(dir, name); fs.writeFileSync(file, text); return file; };
  const artifacts = put('artifacts.json', JSON.stringify({ artifacts: [
    { id: 'pages-today', url: URLS.today }, { id: 'ccv3-v1-done', url: URLS.done }, { id: 'pages-lane-progress', url: URLS.progress },
  ] }));
  const lines = [];
  const log = (line) => lines.push(line);
  assert.equal(main([put('good.md', good()), '--artifacts', artifacts], log), 0);
  assert.equal(main([put('empty.md', ''), '--artifacts', artifacts], log), 1);
  assert.equal(main([path.join(dir, 'absent.md'), '--artifacts', artifacts], log), 2);
  assert.equal(main([], log), 2);
  assert.match(lines.join('\n'), /guide-check: PASS/);
  assert.match(lines.join('\n'), /guide-check: FAIL \(3\)/);
});

// Tests of the live card files (card prflow-one-tap, PR 2). Real files in a temp folder, no GitHub, no model. How the unit can fail, one row each:
//   LV1  a tap lands on a card that is missing, unreadable, changed by one letter or named by a short hash -> the check falls back or compares less than the full hash
//   LV2  a git tree or no tree is taken for a card, or a broken "card:" value for no card                  -> the prefix is not checked, or checked too late
//   LV3  a card that is too long is cut                                                                    -> the text is clipped in place of refused
//   LV4  a save that stops in the middle leaves a card                                                     -> the row is written before the texts
//   LV5  the question shows the card of another head, or of another PR with the same first digits          -> the head or the whole number is not compared
//   LV6  a broken newest card makes an older one show                                                      -> the reader skips what it cannot read
//   LV7  an agent answer that changed after the save is not seen                                           -> its hash is not compared
//   LV8  a question shows a card while oneTap is not "on", or a card with another band or an old title     -> the value, the band or the title is not read
//   LV9  a test or a second store reads the cards of the live store                                        -> the folder does not follow the store file
//   LV10 a card with no session, or with no word on Recommended, is saved                                  -> the shape is not checked
//   LV11 a second save of the same card replaces its answers while Dave can tap, or does not show           -> its answers are written again, or its time stays old
//   LV12 the newest version of a card was refused and the older card still shows                           -> the refusal is not saved or not read
//   LV13 a refusal voids the tap that Dave gave on the earlier card of the same head                       -> the land step reads the refusals
//   LV14 a refusal holds a text of an answer, or a refusal that cannot be read counts as none              -> the shape is not checked, or a bad file is skipped
//   LV15 the config on main cannot be read, so a card is not shown and nobody hears why                    -> it reads as "not on" with no word
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeTempDir, registerTempCleanup } from '../../lib/temp-tracker.mjs';
import { isCardTree } from './decisions.mjs';
import { readMainConfig } from '../config-stricter.mjs';
import * as live from './live-card.mjs'; // a missing export fails its own row
import { MAX_CARD, cardForQuestion, cardTapProblem, cardTreeOf, cardsDir, liveCardFor, writeLiveCard } from './live-card.mjs';

registerTempCleanup();

const HEAD = 'ab'.repeat(20);
const OTHER = 'cd'.repeat(20);
const TEXT = 'Approve and merge PR 42 at abababa?\nDoes: It prints one line.\nEffect: Nothing changes for you.';
const at = (min) => new Date(Date.UTC(2026, 11, 24, 12, min));
const save = (dir, over = {}) => writeLiveCard({ dir, pr: 42, head: HEAD, band: 'MID', hold: false, prTitle: 'the title', text: TEXT, writer: '{"does":"a","effect":"b"}', title: '{"wrong":0}', by: '3917a095', now: at(0), ...over });
const fileOf = (dir, row, ext) => path.join(dir, `${row.pr}-${row.cardSha256}${ext}`);
const folder = () => path.join(makeTempDir('live-card-'), 'cards');

test('LV1: a tap with a card hash needs that file, unchanged, by its full hash; nothing falls back to "no card"', () => {
  const dir = folder();
  const row = save(dir);
  const tree = cardTreeOf(row.cardSha256);
  assert.equal(cardTapProblem({ dir, pr: 42, tree }), null, 'control: the saved card is good');
  assert.match(cardTapProblem({ dir, pr: 42, tree: tree.slice(0, 17) }), /no full hash/, 'the first 12 characters are not enough');
  assert.match(cardTapProblem({ dir, pr: 42, tree: `card:${'0'.repeat(64)}` }), /cannot be read \(ENOENT\)/);
  assert.match(cardTapProblem({ dir, pr: 43, tree }), /cannot be read/, 'the card of another PR');
  const text = fileOf(dir, row, '.txt');
  writeFileSync(text, TEXT.replace('one', 'onE'));
  assert.match(cardTapProblem({ dir, pr: 42, tree }), /text was changed/);
  rmSync(text);
  mkdirSync(text); // a folder in its place: the file is there and cannot be read
  assert.match(cardTapProblem({ dir, pr: 42, tree }), /cannot be read \(E(?!NOENT)\w+\)/);
});

test('LV2: null, a git tree and an empty value are no card; each value that starts with "card:" is one, a broken one too', () => {
  const dir = folder();
  for (const tree of [null, undefined, '', 'a'.repeat(40), 'b'.repeat(64)]) {
    assert.equal(isCardTree(tree), false);
    assert.equal(cardTapProblem({ dir, pr: 42, tree }), null, 'it lands as before');
  }
  for (const tree of ['card:', 'card:null', `card:${'a'.repeat(40)}`, `card:${'A'.repeat(64)}`]) assert.match(cardTapProblem({ dir, pr: 42, tree }), /no full hash/, tree);
});

test('LV3: a card one character over the limit is refused and leaves no file; one at the limit is saved whole', () => {
  const dir = folder();
  assert.throws(() => save(dir, { text: 'x'.repeat(MAX_CARD + 1) }), /limit is 1600: it was not saved and not cut/);
  assert.equal(existsSync(dir), false);
  const row = save(dir, { text: 'x'.repeat(MAX_CARD) });
  assert.equal(readFileSync(fileOf(dir, row, '.txt'), 'utf8').length, MAX_CARD);
  assert.equal(readdirSync(dir).length, 4, 'the four files and no temp file');
});

test('LV4: a save that stops at the last answer leaves no card for the question and none for the land', () => {
  const dir = folder();
  const { cardSha256 } = save(folder());
  mkdirSync(path.join(dir, `42-${cardSha256}.title.json`, 'x'), { recursive: true }); // a full folder in its place: only this one write fails
  assert.throws(() => save(dir));
  const names = readdirSync(dir);
  assert.ok(names.includes(`42-${cardSha256}.txt`), 'control: the save came as far as the text');
  assert.equal(names.includes(`42-${cardSha256}.json`), false, 'no row');
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }), null);
  assert.match(cardTapProblem({ dir, pr: 42, tree: cardTreeOf(cardSha256) }), /cannot be read/);
});

test('LV5: the question gets the newest card of this PR and this head, whole; another head or PR 4 or 420 gets none', () => {
  const dir = folder();
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }), null, 'no folder yet');
  save(dir, { now: at(5), text: `${TEXT}\nnewer` });
  save(dir, { now: at(1) });
  const card = liveCardFor({ dir, pr: 42, head: HEAD.toUpperCase() });
  assert.equal(card.text, `${TEXT}\nnewer`);
  assert.equal(cardTapProblem({ dir, pr: 42, tree: card.tree }), null, 'the tree value of the question is good at the land');
  for (const [pr, head] of [[42, OTHER], [4, HEAD], [420, HEAD]]) assert.equal(liveCardFor({ dir, pr, head }), null, `${pr} ${head.slice(0, 7)}`);
});

test('LV6: when the newest card is broken, the reader names the problem and does not show the older card', () => {
  const dir = folder();
  save(dir, { now: at(1) });
  const newest = save(dir, { now: at(5), text: `${TEXT}\nnewer` });
  writeFileSync(fileOf(dir, newest, '.txt'), 'another text');
  assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, /text was changed/);
  writeFileSync(fileOf(dir, newest, '.json'), '{ half');
  assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, /row of this PR cannot be read/);
});

test('LV7: an answer of an agent that changed after the save stops the question and the land', () => {
  for (const [ext, who] of [['.writer.json', /answer of the writer/], ['.title.json', /answer of the title check/]]) {
    const dir = folder();
    const row = save(dir);
    writeFileSync(fileOf(dir, row, ext), '{"wrong":0,"unsure":0}');
    assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, who);
    assert.match(cardTapProblem({ dir, pr: 42, tree: cardTreeOf(row.cardSha256) }), who);
  }
});

test('LV8: a question gets the card only with oneTap "on", for the band and the title of the PR now; with "on", a card that is not shown gives one line with the reason', () => {
  const dir = folder();
  const row = save(dir);
  const lines = [];
  let reads = 0;
  const ask = (over = {}) => cardForQuestion({ config: { oneTap: 'on' }, dir, pr: 42, head: HEAD, band: 'MID', titleNow: () => { reads += 1; return ' the\ntitle '; }, say: (line) => lines.push(line), ...over });
  assert.equal(ask().tree, cardTreeOf(row.cardSha256), 'control: a title is compared as one plain line');
  reads = 0;
  for (const oneTap of ['shadow', 'off', undefined, 'On', true]) assert.equal(ask({ config: { oneTap } }), null, String(oneTap));
  assert.equal(ask({ config: null }), null);
  assert.deepEqual([lines, reads], [[], 0], 'a value that is not "on" says nothing and reads no title');
  const reasonOf = (over) => { assert.equal(ask(over), null); return lines.at(-1).replace(/^the card of PR #42 is not shown: /, ''); };
  assert.equal(reasonOf({ band: 'HIGH' }), 'it says band MID and the question says HIGH');
  assert.equal(reasonOf({ band: undefined }), 'it says band MID and the question says unknown');
  assert.equal(reasonOf({ head: OTHER }), 'no card is saved for this head');
  assert.equal(reasonOf({ titleNow: () => 'a new title' }), 'the title of the PR changed after the card was made');
  for (const titleNow of [() => { throw new Error('network down'); }, () => undefined, () => '']) assert.equal(reasonOf({ titleNow }), 'the title of the PR could not be read from GitHub');
  writeFileSync(fileOf(dir, row, '.txt'), 'another text');
  assert.match(reasonOf({}), /text was changed/);
});

test('LV9: the card folder stands beside the store file, so a temp store gives temp cards', () => {
  const store = path.join(makeTempDir('live-card-store-'), 'decisions.json');
  assert.equal(cardsDir({ CCV3_DECISIONS_FILE: store }), path.join(path.dirname(store), 'pr-cards'));
});

test('LV10: a card with no session, no word on Recommended, a short head or an empty text is refused and leaves no file', () => {
  const dir = folder();
  for (const over of [{ by: null }, { by: '' }, { hold: undefined }, { hold: 'no' }, { head: HEAD.slice(0, 7) }, { text: ' ' }, { band: null }, { prTitle: '' }, { pr: 0 }]) {
    assert.throws(() => save(dir, over), /a live card needs/, JSON.stringify(over));
  }
  assert.equal(existsSync(dir), false);
});

test('LV11: a second save of the same card changes no text and no answer, so a tap holds; its row gets the new time, so the card that was saved last shows; a broken card is written again, and so is one with another title', () => {
  const dir = folder();
  const first = save(dir);
  save(dir, { now: at(1), text: `${TEXT}\nanother` });
  const files = () => Object.fromEntries(readdirSync(dir).filter((n) => !/-[0-9a-f]{64}\.json$/.test(n)).sort().map((n) => [n, readFileSync(path.join(dir, n), 'utf8')]));
  const before = files();
  const again = { title: '{"wrong":0,"note":"another note"}', now: at(2) };
  assert.deepEqual(save(dir, again), { ...first, at: at(2).toISOString() }, 'the row still names the answers of the first save');
  assert.deepEqual(files(), before);
  assert.equal(cardTapProblem({ dir, pr: 42, tree: cardTreeOf(first.cardSha256) }), null);
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }).text, TEXT, 'the card that was saved last');
  writeFileSync(fileOf(dir, first, '.title.json'), 'broken');
  assert.notEqual(save(dir, { ...again, now: at(3) }).titleSha256, first.titleSha256);
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }).text, TEXT, 'the broken card is good again');
  // The quote marks of the card make two titles look alike: "fix x" and its form with round marks give one text.
  assert.equal(save(dir, { prTitle: 'another title', now: at(4) }).prTitle, 'another title');
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }).row.prTitle, 'another title');
});

const refuse = (dir, over = {}) => live.writeRefusal({ dir, pr: 42, head: HEAD, by: '3917a095', rules: ['title'], now: at(5), ...over });

test('LV12: after a refused save the question has no card, also when both have one time; a later good card shows again; the refusal of another head or another PR changes nothing', () => {
  const dir = folder();
  save(dir, { now: at(1) });
  refuse(dir, { head: OTHER });
  refuse(dir, { pr: 420 });
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }).text, TEXT, 'control: these refusals are not about this card');
  refuse(dir);
  assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, /newest version of it was refused/);
  const lines = [];
  assert.equal(cardForQuestion({ config: { oneTap: 'on' }, dir, pr: 42, head: HEAD, band: 'MID', titleNow: () => 'the title', say: (line) => lines.push(line) }), null);
  assert.deepEqual(lines, ['the card of PR #42 is not shown: the newest version of it was refused']);
  save(dir, { now: at(5), text: `${TEXT}\nsame time` });
  assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, /refused/, 'one time for both: no card');
  save(dir, { now: at(6), text: `${TEXT}\nnewer` });
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }).text, `${TEXT}\nnewer`);
  assert.equal(live.refusalCount({ dir, pr: 42, head: HEAD }), 1);
  assert.deepEqual([live.refusalCount({ dir, pr: 43, head: HEAD }), live.refusalCount({ dir: folder(), pr: 42, head: HEAD })], [0, 0]);
});

test('LV13: a refused save does not void the tap that Dave gave on the earlier card of the same head: he read that text, and it passed each check (seat, 2026-12-24)', () => {
  const dir = folder();
  const tree = cardTreeOf(save(dir, { now: at(1) }).cardSha256);
  refuse(dir);
  assert.equal(cardTapProblem({ dir, pr: 42, tree }), null, 'the tap still lands');
  assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, /refused/, 'the next question is the plain one');
});

test('LV14: a refusal holds names of rules and never a text; one with an odd shape is not saved; one that cannot be read stops the card and the count', () => {
  const dir = folder();
  for (const over of [{ rules: [] }, { rules: ['It says: approve this'] }, { rules: 'title' }, { rules: [5] }, { by: '' }, { head: HEAD.slice(0, 7) }, { pr: 0 }]) assert.throws(() => refuse(dir, over), /a refusal needs/, JSON.stringify(over));
  assert.equal(existsSync(dir), false);
  refuse(dir, { rules: ['L1', 'L10'] });
  const [name, ...more] = readdirSync(dir);
  assert.deepEqual(more, []);
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, name), 'utf8')), { at: at(5).toISOString(), by: '3917a095', pr: 42, head: HEAD, rules: ['L1', 'L10'] });
  save(dir, { now: at(9) });
  assert.equal(liveCardFor({ dir, pr: 42, head: HEAD }).text, TEXT, 'control');
  writeFileSync(path.join(dir, name), '{ half');
  assert.match(liveCardFor({ dir, pr: 42, head: HEAD }).problem, /row of this PR cannot be read/);
  assert.throws(() => live.refusalCount({ dir, pr: 42, head: HEAD }), /row of this PR cannot be read/);
});

test('LV15: when the config on main cannot be read, the question has no card and one line says why; a value that can be read and is not "on" says nothing', () => {
  const dir = folder();
  save(dir);
  const lines = [];
  const ask = (config) => cardForQuestion({ config, dir, pr: 42, head: HEAD, band: 'MID', titleNow: () => 'the title', say: (line) => lines.push(line) });
  const git = (main) => (args) => (args[0] === 'show' ? { status: 0, stdout: main } : { status: 0, stdout: `${HEAD}\n` });
  const broken = readMainConfig({ git: git('{not json') });
  assert.equal(broken.source, 'fork-main-unreadable', 'control: the reader sees a broken file');
  assert.equal(ask(broken.config), null);
  assert.deepEqual(lines, ['the card of PR #42 is not shown: the value of oneTap on main cannot be read']);
  lines.length = 0;
  for (const config of [null, {}, { oneTap: 'shadow' }, { oneTap: 'off' }, readMainConfig({ git: git('{"oneTap":"shadow"}') }).config]) assert.equal(ask(config), null);
  assert.deepEqual(lines, []);
});

// Card design-removal, and later the old names: the retired design skills, weekly job and report type stay retired, and old names stay out of the repo.
// Run: node --test scripts/skills/retired-design-skills.test.mjs
// The names are not in this file. old-names.json holds a hash of each one (old-names.mjs says how a text is read).
//
// Ways this can fail, one row each:
//   ON1 a tracked file holds an old name                                     -> put a name back in any file
//   ON2 the waiting list keeps a file that is clean already                  -> clean a waiting file and leave its row
//   ON3 the scan reads nothing, or the list is empty, and still passes       -> return no files from git, or empty the list
//   ON4 a name is missed: another case, a path, a divider, an escape, a line end
//   ON5 a plain English word is taken for a name
//   ON6 the list shows a name in plain words
//   ON7 a retired report type is scheduled again
//   ON8 the script stops with a stack trace, or passes, where git gives no file list (a copy with no .git)
//   ON9 a wrong argument runs the scan, or --key prints a hash that the scan can never find
//   ON10 a name in a UTF-16 text file is missed, because the file holds zero bytes and counts as binary
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEDULE } from '../report-registry/watchdog.mjs';
import { ROOT, keyOf, matcher, problemsOf, readList, scanTree } from './old-names.mjs';

const LIST = readList();
const scan = scanTree({ list: LIST });

// Made-up names, so the rows below show no real one: two words, one pair, and one pair that counts only with a capital.
const MADE_UP = {
  words: [keyOf('word', 'zorbcorp'), keyOf('word', 'rivetcorp')], pairs: [keyOf('pair', 'quill deck')], cased: [keyOf('cased', 'for Quill')], triggers: [keyOf('trigger', 'quill')], waits: {},
};
const linesOf = matcher(MADE_UP);

test('ON1 no tracked file outside the waiting list holds an old name', () => {
  assert.deepEqual(problemsOf(scan, LIST.waits).found, []);
});

test('ON2 each file on the waiting list still holds one, and has a reason', () => {
  assert.deepEqual(problemsOf(scan, LIST.waits).done, []);
  assert.deepEqual(Object.entries(LIST.waits).filter(([, why]) => typeof why !== 'string' || why.trim() === ''), []);
});

test('ON3 the scan reads the whole repo with a full list', () => {
  assert.ok(scan.scanned > 1000, `only ${scan.scanned} files read`);
  for (const kind of ['words', 'pairs', 'cased', 'triggers']) assert.ok(LIST[kind].length > 0, `${kind} is empty`);
});

for (const [name, text, lines] of [
  ['one word, any case', 'a\nThe ZorbCorp plan', [2]],
  ['a word after an escaped line end', String.raw`"text\nZorbcorp"`, [1]],
  ['a word after a \\u escape', String.raw`"\u2192Zorbcorp"`, [1]],
  ['a folder after two backslashes, as JSON writes a path', String.raw`"C:\\rivetcorp\\a.txt"`, [1]],
  ['a folder after one backslash, as a note writes a path', String.raw`x C:\rivetcorp\a.txt`, [1]],
  ['one name counts one time, also with an escape in the text', String.raw`\n Zorbcorp \n`, [1]],
  ['a pair with a dash', 'open quill-deck now', [1]],
  ['a pair with an underscore, upper case', 'QUILL_DECK = 1', [1]],
  ['a pair in an address', 'someone@quill.deck', [1]],
  ['a pair over a line end counts at the trigger word', 'x\nthe quill\ndeck', [2]],
  ['a capital after a listed word', 'work for Quill today', [1]],
]) {
  test(`ON4 found: ${name}`, () => assert.deepEqual(linesOf(text), lines));
}

for (const [name, text] of [
  ['the plain word alone', 'the quill is sharp'],
  ['the plain word after a listed word', 'ink for quill pens'],
  ['a pair in the other order', 'deck quill'],
  ['a longer word that holds a name', 'zorbcorporate'],
]) {
  test(`ON5 not found: ${name}`, () => assert.deepEqual(linesOf(text), []));
}

test('ON4 a name in a file path is found, and a waiting file is not reported', () => {
  const at = scanTree({ files: ['docs/quill-deck/a.md', 'b.md', 'c.md'], list: MADE_UP, read: (f) => (f === 'c.md' ? 'zorbcorp' : 'clean') });
  assert.deepEqual([...at.hits], [['docs/quill-deck/a.md', [0]], ['c.md', [1]]]);
  assert.deepEqual(problemsOf(at, { 'c.md': 'later', 'b.md': 'later' }), { found: ['docs/quill-deck/a.md:0'], done: ['b.md'] });
});

test('ON6 the list holds hashes only, each one time', () => {
  const all = ['words', 'pairs', 'cased', 'triggers'].flatMap((kind) => LIST[kind]);
  assert.deepEqual(all.filter((key) => !/^[0-9a-f]{16}$/.test(key)), []);
  assert.equal(new Set(all).size, all.length);
});

test('ON7 no retired report type is scheduled', () => {
  const ids = JSON.parse(readFileSync(join(ROOT, 'scripts/report-registry/report-runs.ids.json'), 'utf8'));
  assert.ok(ids.retiredTypes.length >= 3, 'a retired report type was taken off the list');
  assert.deepEqual(SCHEDULE.filter((entry) => ids.retiredTypes.includes(entry.type)), []);
});

// Real files, because the read of the file decides. The byte order mark is the first character of the text.
const UTF16 = Buffer.from('\ufeffa\nthe Zorbcorp plan', 'utf16le');
for (const [name, bytes, lines] of [
  ['UTF-16, low byte first (Out-File of Windows PowerShell)', UTF16, [2]],
  ['UTF-16, high byte first', Buffer.from(UTF16).swap16(), [2]],
  ['UTF-16 cut in the middle of a character', Buffer.concat([Buffer.from(UTF16).swap16(), Buffer.from([0])]), [2]],
  ['a binary file with no mark stays unread', Buffer.from('zorbcorp\0'), undefined],
]) {
  test(`ON10 ${name}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'old-names-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, 'a.txt'), bytes);
    assert.deepEqual(scanTree({ root, files: ['a.txt'], list: MADE_UP }).hits.get('a.txt'), lines);
  });
}

// The script as a user or a gate starts it. NO_GIT gives the state of a copy with no .git folder: git answers with an error.
const NO_GIT = { GIT_DIR: join(ROOT, 'no-such-git-folder') };
const run = (args, env = {}) => spawnSync(process.execPath, [join(ROOT, 'scripts/skills/old-names.mjs'), ...args], { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env } });

test('ON8 --help prints the usage and needs no git', () => {
  const r = run(['--help'], NO_GIT);
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.match(r.stdout, /usage: node scripts\/skills\/old-names\.mjs/);
});

test('ON8 a git failure is one line and exit 2, never a pass', () => {
  const r = run([], NO_GIT);
  assert.deepEqual([r.status, r.stdout], [2, '']);
  assert.match(r.stderr, /^old-names: git gave no file list: .+\n$/);
});

for (const [name, args] of [
  ['an unknown argument', ['--fix']],
  ['--help with a second word', ['--help', 'word']],
  ['--key with an unknown kind', ['--key', 'name', 'zorbcorp']],
  ['--key with no text', ['--key', 'word']],
  ['--key pair with a dash', ['--key', 'pair', 'quill-deck']],
  ['--key pair with one word', ['--key', 'pair', 'quill']],
  ['--key word with two words', ['--key', 'word', 'quill', 'deck']],
]) {
  test(`ON9 refused with the usage and exit 2: ${name}`, () => {
    const r = run(args);
    assert.deepEqual([r.status, r.stdout], [2, '']);
    assert.match(r.stderr, /usage: node scripts\/skills\/old-names\.mjs/);
  });
}

test('ON9 --key prints the hash that the scan looks up', () => {
  assert.equal(run(['--key', 'pair', 'quill', 'deck']).stdout.trim(), keyOf('pair', 'quill deck'));
  assert.equal(run(['--key', 'word', 'Zorbcorp']).stdout.trim(), keyOf('word', 'zorbcorp'));
});

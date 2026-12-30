#!/usr/bin/env node
/**
 * old-names: names that left this repo stay out of it. The names themselves are not here: old-names.json holds a hash of each one.
 *
 *   node scripts/skills/old-names.mjs                    list file:line of each hit outside the waiting list. Exit 1 when there is one,
 *                                                        or when a waiting file has no hit any more (take it off the list then).
 *                                                        Exit 2 when git gives no file list, or for a wrong argument: never a pass.
 *   node scripts/skills/old-names.mjs --key word <text>  print the hash of a new entry (word, pair, cased or trigger). Writes nothing.
 *                                                        word and trigger take one word, pair and cased take two words with a space.
 *
 * How a text is read: runs of letters and digits, so "-", "_", "/", "@" and a line end all divide words. The two-letter escapes of JSON and code
 * (backslash n, r, t and u with four digits) count as a space, or the letter after the backslash would join the word. The text is also read as it
 * is written, because the same letter can start a folder name in a path.
 *   words     one word, any case.
 *   pairs     two words side by side, any case.
 *   cased     two words side by side, in this exact case. One old name is also a plain English word: only its capital form after some words counts.
 *   triggers  the words a pair is looked up for. A pair with no trigger in it is never found.
 * Not seen: a name inside a longer word, a name in an image or another binary file (UTF-16 text with no byte order mark counts as one),
 * and a name with no hash in the list.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..', '..');
export const LIST_FILE = join(HERE, 'old-names.json');
const WORDS_OF = { word: 1, pair: 2, cased: 2, trigger: 1 };
const USAGE = `usage: node scripts/skills/old-names.mjs [--help | --key <${Object.keys(WORDS_OF).join('|')}> <text>]
  no argument  list each old name outside the waiting list
  --key        print the hash of a new entry: one word, or two words with a space for pair and cased`;
const ESCAPES = /\\(?:[nrt]|u[0-9a-fA-F]{4})/g;
const BINARY_HEAD = 8000;

/** The hash of one entry. `kind` is part of it, so a word and a trigger with the same text differ. */
export function keyOf(kind, text) {
  const plain = kind === 'cased' ? text : text.toLowerCase();
  return createHash('sha256').update(`old-names ${kind} ${plain}`).digest('hex').slice(0, 16);
}

export const readList = (file = LIST_FILE) => JSON.parse(readFileSync(file, 'utf8'));

/** matcher(list) -> (text) => the line number of each hit, in order. The hash of a word is computed one time for each matcher. */
export function matcher(list) {
  const sets = { word: new Set(list.words), pair: new Set(list.pairs), cased: new Set(list.cased), trigger: new Set(list.triggers) };
  const has = (kind, text) => sets[kind].has(keyOf(kind, text));
  const pairHit = (a, b) => a !== undefined && b !== undefined && (has('pair', `${a} ${b}`) || has('cased', `${a} ${b}`));
  // 0: an ordinary word, 1: a trigger, 2: an old name.
  const seen = new Map();
  const rankOf = (word) => {
    let rank = seen.get(word);
    if (rank === undefined) seen.set(word, (rank = has('word', word) ? 2 : has('trigger', word) ? 1 : 0));
    return rank;
  };
  // hits: the end of the word in the text -> its line. An escape is replaced by spaces of the same length, so both readings share the places.
  const readInto = (hits, text) => {
    const tokens = [...text.matchAll(/[A-Za-z0-9]+/g)];
    let line = 1;
    let from = 0;
    tokens.forEach((token, i) => {
      const word = token[0];
      const rank = rankOf(word);
      if (rank === 0) return;
      if (rank === 1 && !pairHit(tokens[i - 1]?.[0], word) && !pairHit(word, tokens[i + 1]?.[0])) return;
      line += text.slice(from, token.index).split('\n').length - 1;
      from = token.index;
      hits.set(token.index + word.length, line);
    });
  };
  return (text) => {
    const hits = new Map();
    const spaced = text.replace(ESCAPES, (m) => ' '.repeat(m.length));
    readInto(hits, text);
    if (spaced !== text) readInto(hits, spaced);
    return [...hits].sort((x, y) => x[0] - y[0]).map(([, line]) => line);
  };
}

/** The tracked files of a checkout. A git failure throws: a scan of nothing must never pass. */
export const trackedFiles = (root = ROOT) => execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean);

/** UTF-16 text holds zero bytes, so its byte order mark is read before the test for a binary file. An odd last byte is cut off. */
function decode(raw) {
  if (raw[0] === 0xff && raw[1] === 0xfe) return raw.toString('utf16le');
  if (raw[0] === 0xfe && raw[1] === 0xff) return Buffer.from(raw.subarray(0, raw.length & ~1)).swap16().toString('utf16le');
  return raw.subarray(0, BINARY_HEAD).includes(0) ? '' : raw.toString('utf8');
}

/** The text of a file, '' for a binary file, a submodule folder or a file that a commit in work removed. Any other read error throws. */
function textOf(file) {
  try {
    return decode(readFileSync(file));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EISDIR') return '';
    throw err;
  }
}

/** { scanned, hits: Map(path -> line numbers) }. Line 0 is the path itself. `read` is a test seam. */
export function scanTree({ root = ROOT, files = trackedFiles(root), list = readList(), read = (f) => textOf(join(root, f)) } = {}) {
  const linesOf = matcher(list);
  const hits = new Map();
  for (const file of files) {
    const lines = [...linesOf(file).map(() => 0), ...linesOf(read(file))];
    if (lines.length > 0) hits.set(file, lines);
  }
  return { scanned: files.length, hits };
}

/** What is wrong: hits outside the waiting list, and waiting files with no hit left. */
export function problemsOf({ hits }, waits) {
  const found = [...hits].filter(([file]) => !Object.hasOwn(waits, file)).map(([file, lines]) => `${file}:${[...new Set(lines)].slice(0, 10).join(',')}`);
  const done = Object.keys(waits).filter((file) => !hits.has(file));
  return { found, done };
}

function refuse(text) {
  console.error(`old-names: ${text}`);
  return 2;
}

/** A text that the scan would read as other words gives a hash that never matches, so it is refused. */
function printKey(kind, words) {
  const text = words.join(' ');
  const tokens = text.match(/[A-Za-z0-9]+/g) ?? [];
  if (!Object.hasOwn(WORDS_OF, kind ?? '') || tokens.length !== WORDS_OF[kind] || tokens.join(' ') !== text) return refuse(USAGE);
  console.log(keyOf(kind, text));
  return 0;
}

function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(USAGE);
    return 0;
  }
  if (argv[0] === '--key') return printKey(argv[1], argv.slice(2));
  if (argv.length > 0) return refuse(USAGE);
  let files;
  try { files = trackedFiles(); } catch (err) {
    return refuse(`git gave no file list: ${String(err.stderr || err.message).trim().split('\n')[0]}`);
  }
  const list = readList();
  const scan = scanTree({ files, list });
  const { found, done } = problemsOf(scan, list.waits);
  console.log(`old-names: ${scan.scanned} files read, ${found.length} with an old name, ${Object.keys(list.waits).length} on the waiting list`);
  for (const row of found) console.log(`  ${row}`);
  for (const file of done) console.log(`  ${file}: no hit left, take it off the waiting list`);
  return found.length + done.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

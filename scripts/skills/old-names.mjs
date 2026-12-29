#!/usr/bin/env node
/**
 * old-names: names that left this repo stay out of it. The names themselves are not here: old-names.json holds a hash of each one.
 *
 *   node scripts/skills/old-names.mjs                    list file:line of each hit outside the waiting list. Exit 1 when there is one,
 *                                                        or when a waiting file has no hit any more (take it off the list then).
 *   node scripts/skills/old-names.mjs --key word <text>  print the hash of a new entry (word, pair, cased or trigger). Writes nothing.
 *
 * How a text is read: runs of letters and digits, so "-", "_", "/", "@" and a line end all divide words. The two-letter escapes of JSON and code
 * (backslash n, r, t and u with four digits) count as a space, or the letter after the backslash would join the word.
 *   words     one word, any case.
 *   pairs     two words side by side, any case.
 *   cased     two words side by side, in this exact case. One old name is also a plain English word: only its capital form after some words counts.
 *   triggers  the words a pair is looked up for. A pair with no trigger in it is never found.
 * Not seen: a name inside a longer word, a name in an image or another binary file, and a name with no hash in the list.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..', '..');
export const LIST_FILE = join(HERE, 'old-names.json');
const KINDS = ['word', 'pair', 'cased', 'trigger'];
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
  return (text) => {
    const clean = text.replace(/\\(?:[nrt]|u[0-9a-fA-F]{4})/g, (m) => ' '.repeat(m.length));
    const tokens = [...clean.matchAll(/[A-Za-z0-9]+/g)];
    const lines = [];
    let line = 1;
    let from = 0;
    tokens.forEach((token, i) => {
      const word = token[0];
      const rank = rankOf(word);
      if (rank === 0) return;
      if (rank === 1 && !pairHit(tokens[i - 1]?.[0], word) && !pairHit(word, tokens[i + 1]?.[0])) return;
      line += clean.slice(from, token.index).split('\n').length - 1;
      from = token.index;
      lines.push(line);
    });
    return lines;
  };
}

/** The tracked files of a checkout. A git failure throws: a scan of nothing must never pass. */
export const trackedFiles = (root = ROOT) => execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean);

/** The text of a file, '' for a binary file, a submodule folder or a file that a commit in work removed. Any other read error throws. */
function textOf(file) {
  try {
    const raw = readFileSync(file);
    return raw.subarray(0, BINARY_HEAD).includes(0) ? '' : raw.toString('utf8');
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

function main(argv) {
  if (argv[0] === '--key') {
    const [, kind, ...words] = argv;
    if (!KINDS.includes(kind) || words.length === 0) {
      console.error(`old-names: usage: --key <${KINDS.join('|')}> <text>`);
      return 2;
    }
    console.log(keyOf(kind, words.join(' ')));
    return 0;
  }
  const list = readList();
  const scan = scanTree({ list });
  const { found, done } = problemsOf(scan, list.waits);
  console.log(`old-names: ${scan.scanned} files read, ${found.length} with an old name, ${Object.keys(list.waits).length} on the waiting list`);
  for (const row of found) console.log(`  ${row}`);
  for (const file of done) console.log(`  ${file}: no hit left, take it off the waiting list`);
  return found.length + done.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

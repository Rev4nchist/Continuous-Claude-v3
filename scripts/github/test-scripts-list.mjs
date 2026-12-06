/**
 * test-scripts-list -- reader and checker for scripts/github/test-scripts.list (card coord-test-list-one-source).
 *
 * The list is the one source of the Windows script tests: one repo-relative path per line, sorted, with no blank
 * line and no comment. A trailing " ci" (one space) marks a file that a CI step already runs: `npm run test:scripts`
 * runs it, the pre-pr gate does not. Two cards that each add one test then touch different lines and git merges them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIST_REL = 'scripts/github/test-scripts.list';
const LINE = /^([^\s#]\S*)( ci)?$/;

/** The repo root that holds this module (scripts/github/..). */
export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Text -> entries in file order. A good line gives { path, ci }. Any other line (blank, comment, two names, a second
 * space, a tab, a trailing space) gives { path: <raw line>, ci: false, bad: 'line' } so listProblems can name it.
 * CRLF reads like LF; one final line end is not a blank line.
 */
export function parseList(text) {
  const lines = String(text).split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map((raw) => {
    const m = LINE.exec(raw);
    return m ? { path: m[1], ci: m[2] !== undefined } : { path: raw, ci: false, bad: 'line' };
  });
}

/** Problems of parsed entries: [{ kind: 'line' | 'duplicate' | 'order' | 'untracked', path }]. `tracked` is a Set of git-tracked paths. */
export function listProblems(entries, tracked) {
  const problems = [];
  const seen = new Set();
  let prev = null;
  for (const e of entries) {
    if (e.bad) { problems.push({ kind: e.bad, path: e.path }); continue; }
    if (seen.has(e.path)) problems.push({ kind: 'duplicate', path: e.path });
    else if (prev !== null && e.path < prev) problems.push({ kind: 'order', path: e.path });
    seen.add(e.path);
    prev = e.path;
    if (tracked && !tracked.has(e.path)) problems.push({ kind: 'untracked', path: e.path });
  }
  return problems;
}

/** Entries of the list file under `root` (default: this repo). A missing or unreadable file throws: a gate that reads no names must not pass. */
export function readTestList(root = REPO_ROOT) {
  return parseList(readFileSync(join(root, LIST_REL), 'utf8'));
}

/** The names the pre-pr gate runs: every line without the CI mark. */
export function windowsTests(root = REPO_ROOT) {
  return readTestList(root).filter((e) => !e.ci).map((e) => e.path);
}

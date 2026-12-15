#!/usr/bin/env node
/**
 * opc-lint-ratchet.mjs: the gate for ruff and mypy on opc (card guards-wire-ci).
 *
 * Both tools have known findings. A baseline file holds a count for each `file::code`, with no line numbers, so a moved
 * line is not a new finding. The gate fails on a NEW key or a higher count, and on a FIXED one: a count left in the
 * baseline would let the finding come back unseen. With --prev (the copy on the base branch) the baseline may only
 * shrink and its floor may only rise.
 *
 * A run that checked fewer files than minChecked, or that stopped early, is "not checked" (exit 1).
 *
 * Usage: node scripts/ratchets/opc-lint-ratchet.mjs --tool ruff --report <ruff.json> --files <show-files.txt> --tracked <git-files.txt> --root <opc dir>
 *          (--baseline <json> [--prev <json>] | --record <out.json>)
 *        node scripts/ratchets/opc-lint-ratchet.mjs --tool mypy --report <mypy.txt> --root <opc dir> (--baseline ... | --record ...)
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FLAGS = ['--tool', '--report', '--files', '--tracked', '--root', '--baseline', '--prev', '--record'];
/** The share of the checked files that a recorded baseline takes as the floor. */
export const FLOOR_SHARE = 0.9;
const slashed = (p) => p.replaceAll('\\', '/');

class NotChecked extends Error {}

/** { counts: Map key -> n, checked } from `ruff check --output-format=json` and the list of `ruff check --show-files`. */
export function readRuff(reportText, filesText, root) {
  let found;
  try { found = JSON.parse(reportText); } catch { throw new NotChecked('the ruff report is not JSON'); }
  if (!Array.isArray(found)) throw new NotChecked('the ruff report is not a list');
  const counts = new Map();
  for (const f of found) {
    const rel = slashed(path.relative(root, f.filename ?? ''));
    const key = `${rel}::${f.code ?? 'syntax'}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const listed = filesText.split(/\r?\n/).filter((l) => l.trim());
  return { counts, checked: listed.length, checkedFiles: new Set(listed.map((l) => slashed(path.relative(root, path.resolve(root, l.trim()))))) };
}

/**
 * The tracked .py files that ruff did not check. Ruff skips a tracked file that a .gitignore or .ignore pattern matches, and a
 * pull request can add an .ignore file: new Python then passes with "0 problems". The runner hands ruff the tracked files and
 * this gate compares the two lists (aegis, card guards-wire-ci).
 */
export function uncheckedTracked(trackedText, checkedFiles) {
  const tracked = trackedText.split(/\r?\n/).map((l) => slashed(l.trim())).filter(Boolean);
  if (!tracked.length) throw new NotChecked('the tracked list is empty');
  return tracked.filter((file) => !checkedFiles.has(file));
}

/** The same from mypy's text output. */
export function readMypy(reportText) {
  const done = /(?:^Found \d+ errors? in \d+ files? \(checked|^Success: no issues found in) (\d+) source files?\)?\s*$/m.exec(reportText);
  if (!done) throw new NotChecked('mypy printed no "checked N source files" line: it did not finish');
  const counts = new Map();
  for (const m of reportText.matchAll(/^(.+?):\d+(?::\d+)?: error: .*?(?:\s\s\[([\w-]+)\])?\s*$/gm)) {
    const key = `${slashed(m[1])}::${m[2] ?? 'none'}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return { counts, checked: Number(done[1]) };
}

/** A baseline file, checked. Throws NotChecked for any shape the gate cannot trust. */
export function readBaseline(text, name) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new NotChecked(`${name} is not JSON`); }
  const entries = doc?.entries;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new NotChecked(`${name} has no "entries" object`);
  if (!Number.isInteger(doc.minChecked) || doc.minChecked < 1) throw new NotChecked(`${name} needs "minChecked", a whole number of 1 or more`);
  const values = Object.values(entries);
  if (!values.every((n) => Number.isInteger(n) && n >= 1)) throw new NotChecked(`${name} holds a count that is not a whole number of 1 or more`);
  const total = values.reduce((a, n) => a + n, 0);
  if (doc.count !== total) throw new NotChecked(`${name} says count ${doc.count} but its entries add up to ${total}`);
  return { entries: new Map(Object.entries(entries)), minChecked: doc.minChecked };
}

function argsOf(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!FLAGS.includes(argv[i]) || argv[i + 1] === undefined) throw new NotChecked(`bad argument ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  if (!['ruff', 'mypy'].includes(out.tool)) throw new NotChecked('--tool ruff|mypy is required');
  if (!out.report || !out.root || (!out.baseline && !out.record)) throw new NotChecked('--report, --root and --baseline or --record are required');
  if (out.tool === 'ruff' && !out.files) throw new NotChecked('ruff needs --files, the output of ruff check --show-files');
  if (out.tool === 'ruff' && !out.tracked) throw new NotChecked('ruff needs --tracked, the .py files git tracks under opc, one per line');
  return out;
}

const readText = (file) => {
  try { return readFileSync(file, 'utf8'); } catch (e) { throw new NotChecked(`cannot read ${file}: ${e.code ?? e.message}`); }
};

function judge(args) {
  // ruff reports real paths: a short or linked temp folder must not turn every key into ../.. text.
  const root = existsSync(args.root) ? realpathSync.native(args.root) : args.root;
  const { counts, checked, checkedFiles } = args.tool === 'ruff' ? readRuff(readText(args.report), readText(args.files), root) : readMypy(readText(args.report));
  const total = [...counts.values()].reduce((a, n) => a + n, 0);
  const unchecked = args.tool === 'ruff' ? uncheckedTracked(readText(args.tracked), checkedFiles) : [];

  if (args.record) {
    if (!checked) throw new NotChecked('no file was checked');
    if (unchecked.length) throw new NotChecked(`${unchecked.length} tracked file(s) were not checked, first: ${unchecked[0]}`);
    const entries = Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : 1)));
    writeFileSync(args.record, `${JSON.stringify({ minChecked: Math.max(1, Math.floor(checked * FLOOR_SHARE)), count: total, entries }, null, 2)}\n`);
    console.log(`opc-lint-ratchet: recorded ${total} ${args.tool} findings from ${checked} files to ${args.record}`);
    return 0;
  }

  const base = readBaseline(readText(args.baseline), 'the baseline');
  const bad = [];
  if (checked < base.minChecked) bad.push(`CHECKED FLOOR: ${args.tool} checked ${checked} files, the baseline requires at least ${base.minChecked}`);
  for (const file of unchecked) bad.push(`UNCHECKED: ${file} is tracked by git and ruff did not check it (an ignore pattern?)`);
  for (const [key, n] of counts) {
    const known = base.entries.get(key) ?? 0;
    if (n > known) bad.push(`NEW: ${key} (${n}, baseline ${known})`);
  }
  for (const [key, known] of base.entries) {
    const n = counts.get(key) ?? 0;
    if (n < known) bad.push(`FIXED: ${key} (${n}, baseline ${known}). Lower or remove it in the baseline in this pull request.`);
  }
  // A --prev file that is not there is a broken caller, not a first run: the caller leaves the flag out for that.
  if (args.prev) {
    const prev = readBaseline(readText(args.prev), 'the base branch baseline');
    for (const [key, n] of base.entries) if (n > (prev.entries.get(key) ?? 0)) bad.push(`GREW: ${key} (the baseline may only shrink)`);
    if (base.minChecked < prev.minChecked) bad.push(`FLOOR LOWERED: minChecked fell from ${prev.minChecked} to ${base.minChecked}`);
  }
  for (const line of bad) console.error(line);
  console.log(`opc-lint-ratchet: ${args.tool} checked ${checked} files, ${total} findings, ${bad.length} problems`);
  return bad.length ? 1 : 0;
}

function main(argv) {
  try {
    return judge(argsOf(argv));
  } catch (e) {
    if (!(e instanceof NotChecked)) throw e;
    console.error(`opc-lint-ratchet: not checked: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));

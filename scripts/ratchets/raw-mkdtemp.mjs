#!/usr/bin/env node
/**
 * raw-mkdtemp.mjs: a test file may not add a raw mkdtempSync( or mkdtemp( on tmpdir() (card temp-run-owned, PR A, ratchet A2).
 *
 * A raw call leaves its folder in the system Temp when the test forgets to remove it. The fix is makeTempDir() and registerTempCleanup()
 * from scripts/lib/temp-tracker.mjs (a makeTempDir call is never counted). This ratchet counts the raw calls per file and fails when a count
 * grows past the baseline. Every file is counted, also one that imports temp-tracker: the count of such a file may not grow either.
 *
 * The files it reads: every file named in scripts/github/test-scripts.list, every scripts/github/*.test.mjs (the github-tests gate runs those
 * with no list line, and the pre-pr shards that import pre-pr.cases.mjs are among them), and the local files that each of these imports
 * (a static import, a dynamic import() or a require of a relative path; one level only). It is not a *.test.mjs glob: a .cases.mjs file counts when a test imports it.
 *
 * What it counts: a call of mkdtemp( or mkdtempSync( (white space or a line break may sit before the parenthesis) whose text up to its closing parenthesis names tmpdir. It is a text match. Limits: a call whose base
 * sits in a variable (const base = os.tmpdir(); mkdtempSync(join(base, ...))) is missed; a call inside a string or a comment is counted; a file
 * that no listed test imports within one level is not read.
 *
 * Scope decision (card temp-run-owned-followups, seat ruling 2026-12-20): not repo-wide. At 51292029 a repo-wide scan added 618 calls in
 * 377 files that are not in the baseline; the no-growth check refuses new files, and counting them fixes no leak. A gate run gives its
 * children a run Temp, so those calls leak only in a run outside a gate.
 *
 * It also prints one NOTE line for each bash script that a gate runs and that holds a literal /tmp/ path: Git Bash maps /tmp to the real Temp,
 * so a gate's TMPDIR does not reach it (mktemp does follow TMPDIR). The gate scripts are the .sh files that scripts/github/pre-pr.mjs names
 * between quotes (it reads only that file).
 *
 * Usage: node scripts/ratchets/raw-mkdtemp.mjs [--root <dir>] [--baseline <json>] [--base <json> | --base-ref <ref>] [--write]
 *   --root      the repo to read (default: this repo)
 *   --baseline  { "files": { "<path>": count } } (default: <root>/scripts/ratchets/raw-mkdtemp-baseline.json)
 *   --base      the baseline of the base branch as a file. The own baseline may not grow against it: scripts/ratchets/baseline-no-growth.mjs decides.
 *   --base-ref  a git ref (pre-pr gives its base): the baseline is read from the merge base of that ref and HEAD. A ref that does not resolve, a
 *               missing merge base or a failed git read is "not checked" (exit 1). A base tree with no baseline file (the PR that adds this ratchet) is one NOTE and no growth check.
 *   --write     write the baseline from the counts of now (it can only be committed; the PR shows the diff)
 * Exit 0 = no count grew. Exit 1 = a count grew, a file is new, or nothing could be checked.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { removeTree } from '../lib/temp-tracker.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const valueOf = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const root = resolve(valueOf('--root', join(here, '..', '..')));
const baselineFile = resolve(valueOf('--baseline', join(root, 'scripts', 'ratchets', 'raw-mkdtemp-baseline.json')));
const posix = (p) => p.replace(/\\/g, '/');
const rel = (p) => posix(relative(root, p));

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const RAW_CALL = /\bmkdtemp(?:Sync)?\s*\(/g; // white space or a line break may come before the parenthesis

function notChecked(message) {
  console.error(`raw-mkdtemp: not checked: ${message}`);
  process.exit(1);
}

/** The test files: the list, plus scripts/github/*.test.mjs. Absolute paths that exist. */
function testFiles() {
  const listFile = join(root, 'scripts', 'github', 'test-scripts.list');
  let listed = [];
  try { listed = readFileSync(listFile, 'utf8').split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean); } catch (e) { notChecked(`${listFile}: ${e.message}`); }
  const github = join(root, 'scripts', 'github');
  const globbed = existsSync(github) ? readdirSync(github).filter((n) => n.endsWith('.test.mjs')).map((n) => `scripts/github/${n}`) : [];
  return [...new Set([...listed, ...globbed])].map((p) => join(root, p)).filter((p) => existsSync(p));
}

/** The relative imports of one file, as absolute paths that exist. */
function localImports(file, text) {
  return [...text.matchAll(IMPORT)].map((m) => resolve(dirname(file), m[1])).filter((p) => existsSync(p) && /\.(?:mjs|cjs|js|ts)$/.test(p));
}

/** The files to read: the test files and what each imports (one level; a file read twice counts once). Map of path to text. */
function filesToRead() {
  const out = new Map();
  for (const file of testFiles()) {
    const text = readFileSync(file, 'utf8');
    out.set(file, text);
    for (const dep of localImports(file, text)) if (!out.has(dep)) out.set(dep, readFileSync(dep, 'utf8'));
  }
  return out;
}

/** The text of one call, from its name to the parenthesis that closes it. A text match: a parenthesis in a string counts too. */
function callText(text, match) {
  let depth = 1;
  let end = match.index + match[0].length;
  for (; end < text.length && depth; end += 1) {
    if (text[end] === '(') depth += 1;
    else if (text[end] === ')') depth -= 1;
  }
  return text.slice(match.index, end);
}

/** How many mkdtemp( and mkdtempSync( calls in `text` make a folder on tmpdir(): the call names tmpdir. */
function rawCalls(text) {
  return [...text.matchAll(RAW_CALL)].filter((m) => /tmpdir/.test(callText(text, m))).length;
}

/** The bash scripts that a gate runs: the .sh paths between quotes in pre-pr.mjs. */
function gateBashScripts() {
  const names = new Set();
  const pre = join(root, 'scripts', 'github', 'pre-pr.mjs');
  if (existsSync(pre)) for (const m of readFileSync(pre, 'utf8').matchAll(/['"`]((?:scripts|\.claude)\/[\w./-]+\.sh)['"`]/g)) names.add(m[1]);
  return [...names].map((n) => join(root, n)).filter((p) => existsSync(p));
}

function readBaseline() {
  try {
    const files = JSON.parse(readFileSync(baselineFile, 'utf8')).files;
    if (!files || typeof files !== 'object') throw new Error('no "files" object');
    return files;
  } catch (e) {
    return notChecked(`the baseline ${baselineFile}: ${e.message}`);
  }
}

/** The raw call count of every file that has one: { "<path>": count }. */
function countAll(read) {
  const counts = {};
  for (const [file, text] of read) {
    const n = rawCalls(text);
    if (n) counts[rel(file)] = n;
  }
  return counts;
}

function noteBashTmp() {
  for (const script of gateBashScripts()) {
    if (/\/tmp\//.test(readFileSync(script, 'utf8'))) console.log(`NOTE: ${rel(script)} uses a literal /tmp/ (Git Bash maps /tmp to the real Temp, not to TMPDIR)`);
  }
}

function writeBaseline(counts, total) {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(baselineFile, `${JSON.stringify({ _note: 'Raw mkdtemp( and mkdtempSync( on tmpdir() per test file (scripts/ratchets/raw-mkdtemp.mjs). It may only shrink. Fix a file with makeTempDir() from scripts/lib/temp-tracker.mjs, then run --write.', files: sorted }, null, 2)}\n`);
  console.log(`raw-mkdtemp: wrote ${baselineFile}: ${total} raw call(s) in ${Object.keys(sorted).length} file(s)`);
}

const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });

/** The base baseline: --base as a file ({ file }), or the text of the baseline at the merge base of --base-ref and HEAD ({ text }). Null: no check. */
function baseBaseline() {
  if (argv.includes('--base')) return { file: valueOf('--base') };
  if (!argv.includes('--base-ref')) return null;
  const ref = valueOf('--base-ref', '');
  if (!ref || ref.startsWith('-')) return notChecked(`--base-ref needs a ref (got ${JSON.stringify(ref)})`);
  const verified = git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (verified.status !== 0) return notChecked(`the base ref ${ref} does not resolve to a commit`);
  const mb = git(['merge-base', '--end-of-options', ref, 'HEAD']);
  if (mb.status !== 0) return notChecked(`no merge base of ${ref} and HEAD (git merge-base exit ${mb.status})`);
  const at = mb.stdout.trim();
  const path = posix(relative(root, baselineFile));
  // Absent and unreadable differ: only a tree with no entry is "no baseline". Every git failure is "not checked".
  const listed = git(['ls-tree', '--name-only', at, '--', path]);
  if (listed.status !== 0) return notChecked(`git ls-tree ${at} failed: ${listed.stderr.trim().split('\n')[0]}`);
  if (!listed.stdout.trim()) { console.log(`NOTE: the base ${ref} has no baseline file: the growth check against the base did not run`); return null; }
  const shown = git(['show', '--end-of-options', `${at}:${path}`]);
  if (shown.status !== 0) return notChecked(`cannot read ${path} at ${at}: ${shown.stderr.trim().split('\n')[0]}`);
  return { text: shown.stdout };
}

/** True when the own baseline grew against the base baseline (baseline-no-growth.mjs decides). */
function grewAgainstBase() {
  const base = baseBaseline();
  if (!base) return false;
  const scratch = base.file ? null : mkdtempSync(join(tmpdir(), 'raw-mkdtemp-base-'));
  try {
    const file = base.file ?? join(scratch, 'base.json');
    if (scratch) writeFileSync(file, base.text);
    const own = spawnSync(process.execPath, [join(here, 'baseline-no-growth.mjs'), '--base', file, '--own', baselineFile], { encoding: 'utf8', windowsHide: true });
    process.stdout.write(own.stdout ?? '');
    process.stderr.write(own.stderr ?? '');
    return own.status !== 0;
  } finally {
    if (scratch) removeTree(scratch);
  }
}

function main() {
  const read = filesToRead();
  if (read.size === 0) notChecked('no test file was read (is scripts/github/test-scripts.list empty?)');
  const counts = countAll(read);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  noteBashTmp();
  if (argv.includes('--write')) { writeBaseline(counts, total); return 0; }
  const baseline = readBaseline();
  const grew = Object.entries(counts).filter(([file, n]) => n > Number(baseline[file] ?? 0));
  for (const [file, n] of grew) console.error(`GREW: ${file} (${n}, base ${baseline[file] ?? 0}): a test makes its temp folder with makeTempDir() from scripts/lib/temp-tracker.mjs, or the baseline would grow`);
  const baselineTotal = Object.values(baseline).reduce((a, b) => a + Number(b), 0);
  console.log(`raw-mkdtemp: read ${read.size} file(s), ${total} raw call(s) in ${Object.keys(counts).length} file(s), ${grew.length} grew (baseline ${baselineTotal})`);
  const baseGrew = grewAgainstBase();
  return grew.length || baseGrew ? 1 : 0;
}

process.exit(main());

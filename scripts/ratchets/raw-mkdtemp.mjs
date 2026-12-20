#!/usr/bin/env node
/**
 * raw-mkdtemp.mjs: a test file may not add a raw mkdtempSync( on tmpdir() (card temp-run-owned, PR A, ratchet A2).
 *
 * A raw call leaves its folder in the system Temp when the test forgets to remove it. The fix is makeTempDir() and registerTempCleanup()
 * from scripts/lib/temp-tracker.mjs. This ratchet counts the raw calls per file and fails when a count grows past the baseline.
 *
 * The files it reads: every file named in scripts/github/test-scripts.list, every scripts/github/*.test.mjs (the github-tests gate runs those
 * with no list line, and the pre-pr shards that import pre-pr.cases.mjs are among them), and the local files that each of these imports
 * (a static import, a dynamic import() or a require of a relative path). It is not a *.test.mjs glob: a .cases.mjs file counts when a test imports it.
 * A file that imports temp-tracker is not counted. If it still holds raw calls, one NOTE line says how many (the counts of such a file are not ratcheted).
 *
 * It also prints one NOTE line for each bash script that a gate runs and that holds a literal /tmp/ path: Git Bash maps /tmp to the real Temp,
 * so a gate's TMPDIR does not reach it (mktemp does follow TMPDIR).
 *
 * Usage: node scripts/ratchets/raw-mkdtemp.mjs [--root <dir>] [--baseline <json>] [--base <json>] [--write]
 *   --root      the repo to read (default: this repo)
 *   --baseline  { "files": { "<path>": count } } (default: <root>/scripts/ratchets/raw-mkdtemp-baseline.json)
 *   --base      the baseline of the base branch as a file. The own baseline may not grow against it: scripts/ratchets/baseline-no-growth.mjs decides.
 *   --base-ref  a git ref (pre-pr gives its base): the baseline is read from the merge base of that ref and HEAD. A ref with no baseline file
 *               (the PR that adds this ratchet) is one NOTE and no growth check.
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

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const TRACKER = /(?:from\s*|import\s*\(?\s*|require\(\s*)['"][^'"]*temp-tracker(?:\.mjs)?['"]/;
const RAW_CALL = /\bmkdtempSync\(/g;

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

/** The files to read: the test files and what each imports (one level; a file read twice counts once). */
function filesToRead() {
  const out = new Map();
  for (const file of testFiles()) {
    const text = readFileSync(file, 'utf8');
    out.set(file, text);
    for (const dep of localImports(file, text)) if (!out.has(dep)) out.set(dep, readFileSync(dep, 'utf8'));
  }
  return out;
}

/** How many mkdtempSync( calls in `text` make a folder on tmpdir(): the call, up to its first semicolon, names tmpdir. */
function rawCalls(text) {
  return [...text.matchAll(RAW_CALL)].filter((m) => /tmpdir/.test(text.slice(m.index, m.index + 240).split(';')[0])).length;
}

/** The bash scripts that a gate runs: named in the test list or between quotes in pre-pr.mjs. */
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

const read = filesToRead();
if (read.size === 0) notChecked('no test file was read (is scripts/github/test-scripts.list empty?)');
const counts = {};
for (const [file, text] of read) {
  const n = rawCalls(text);
  if (!n || /(?:^|[\\/])temp-tracker\.mjs$/.test(file)) continue; // the tracker is the one place that calls mkdtempSync for the others
  const code = text.split('\n').filter((l) => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n'); // a header comment that shows the import is no import
  if (TRACKER.test(code)) console.log(`NOTE: ${rel(file)} imports temp-tracker and still has ${n} raw mkdtempSync call(s) on tmpdir(): not ratcheted`);
  else counts[rel(file)] = n;
}
for (const script of gateBashScripts()) {
  if (/\/tmp\//.test(readFileSync(script, 'utf8'))) console.log(`NOTE: ${rel(script)} uses a literal /tmp/ (Git Bash maps /tmp to the real Temp, not to TMPDIR)`);
}
const total = Object.values(counts).reduce((a, b) => a + b, 0);

if (argv.includes('--write')) {
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(baselineFile, `${JSON.stringify({ _note: 'Raw mkdtempSync( on tmpdir() per test file (scripts/ratchets/raw-mkdtemp.mjs). It may only shrink. Fix a file with makeTempDir() from scripts/lib/temp-tracker.mjs, then run --write.', files: sorted }, null, 2)}\n`);
  console.log(`raw-mkdtemp: wrote ${baselineFile}: ${total} raw call(s) in ${Object.keys(sorted).length} file(s)`);
  process.exit(0);
}

const baseline = readBaseline();
const grew = Object.entries(counts).filter(([file, n]) => n > Number(baseline[file] ?? 0));
for (const [file, n] of grew) console.error(`GREW: ${file} (${n}, base ${baseline[file] ?? 0}): a test makes its temp folder with makeTempDir() from scripts/lib/temp-tracker.mjs, or the baseline would grow`);
const baselineTotal = Object.values(baseline).reduce((a, b) => a + Number(b), 0);
console.log(`raw-mkdtemp: read ${read.size} file(s), ${total} raw call(s) in ${Object.keys(counts).length} file(s), ${grew.length} grew (baseline ${baselineTotal})`);
/** The base baseline as a file path: --base, or the baseline of the merge base of --base-ref and HEAD in a scratch folder. { file, scratch } or null. */
function baseBaseline() {
  if (argv.includes('--base')) return { file: valueOf('--base'), scratch: null };
  if (!argv.includes('--base-ref')) return null;
  const ref = valueOf('--base-ref');
  const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  const mb = git(['merge-base', ref, 'HEAD']);
  const shown = git(['show', `${mb.status === 0 ? mb.stdout.trim() : ref}:${posix(relative(root, baselineFile))}`]);
  if (shown.status !== 0) { console.log(`NOTE: the base ${ref} has no baseline file: the growth check against the base did not run`); return null; }
  const scratch = mkdtempSync(join(tmpdir(), 'raw-mkdtemp-base-'));
  writeFileSync(join(scratch, 'base.json'), shown.stdout);
  return { file: join(scratch, 'base.json'), scratch };
}

let grewAgainstBase = false;
const base = baseBaseline();
if (base) {
  const own = spawnSync(process.execPath, [join(here, 'baseline-no-growth.mjs'), '--base', base.file, '--own', baselineFile], { encoding: 'utf8', windowsHide: true });
  process.stdout.write(own.stdout ?? '');
  process.stderr.write(own.stderr ?? '');
  grewAgainstBase = own.status !== 0;
  if (base.scratch) removeTree(base.scratch);
}
process.exit(grew.length || grewAgainstBase ? 1 : 0);

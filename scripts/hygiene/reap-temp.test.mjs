// Tests for scripts/hygiene/reap-temp.mjs (card temp-run-owned, PR B: the REPORT of %TEMP%, removal on HOLD).
// Every test builds a fixture tree under a temp folder and removes it in finally. No test reads the real %TEMP%.
//
// How the report can fail, one test each:
//   T1 the reasons do not add up to the total of the same enumeration (an entry counted twice or not at all)
//   T2 a junction is followed (its target entries leak into the counts) or is not counted as reparse
//   T3 the report changes the tree (any create, delete, rename or write inside the root)
//   T4 --apply (or any unknown flag) is accepted: removal is on HOLD
//   T5 a MODE file switches something on
//   T6 a missing or unparsable prefixes file is not refused
//   T7 the time cap is ignored (a huge Temp would run for ever) or a partial run does not say partial
//   T8 low free memory does not skip the run (exit 10) or the skip overwrites last-run.json
//   T9 Temp\claude (live session scratchpads) is not in the never list, or claude-* files are
//   T10 last-run.json lacks the prior run, or the log row is missing
//   T11 a root that does not exist, or a home inside the root, is not refused
//   T12 a read error or an unknown entry type is dropped instead of counted
//   T13 the real CLI prints one summary line
//   T14 the source gains a removal call, a child_process import or a default or namespace import of fs
//   T15 the CLI does nothing when started through a link to the script (the entry guard compares plain paths)
//   T16 a prior run of another root, or a partial prior run, gives a growth figure for the wrong folder
//   T17 the state or log folder is the root, inside it or reached through a junction into it, or the root is inside the state folder
//   T18 a prefixes error echoes bytes of the file; a prefixes file with the same prefix twice is accepted
//   T19 the longest prefix does not win; names are not compared in lower case
//   T20 an output file that is a link (hard or symbolic) into the root is written through, so the report changes a root file
//   T21 a home folder whose name starts with two dots ('..home') inside the root passes the containment check
//   T22 on a case-sensitive file system, a prior run of a root that differs only in case counts as the same root
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, writeFileSync, lstatSync, opendirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from './reap-temp.mjs';
import * as reap from './reap-temp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'reap-temp.mjs');
const GIB = 1024 ** 3;
const made = [];

/** A scratch tree: <base>/root is the fake temp root, <base>/home holds the state, <base>/outside is a folder the junction points at. */
function scratch() {
  const base = mkdtempSync(join(tmpdir(), 'reap-temp-test-'));
  made.push(base);
  const root = join(base, 'root');
  const home = join(base, 'home');
  const outside = join(base, 'outside');
  for (const d of [root, home, outside]) mkdirSync(d);
  return { base, root, home, outside };
}
const touch = (file, text = 'x') => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

/** 8 entries: 3 gate, 2 extra, 2 never, 1 unknown; nested files must never be counted. */
function mixed(root) {
  mkdirSync(join(root, 'prepr-aaa'));
  touch(join(root, 'prepr-aaa', 'deep', 'file.txt'));
  touch(join(root, 'prepr-bbb.json'));
  touch(join(root, 'pig-1'));
  mkdirSync(join(root, 'replay-xyz'));
  touch(join(root, 'claude-123.json'));
  mkdirSync(join(root, 'claude'));
  touch(join(root, 'claude', 'scratchpad', 'notes.txt'));
  touch(join(root, 'swap.vhdx'));
  touch(join(root, 'random-third-party.tmp'));
}

/** Names and content hashes of everything under a folder, sorted. A change of any byte or name shows. */
function snapshot(dir, rel = '') {
  const out = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) out.push(`L ${r}`);
    else if (e.isDirectory()) { out.push(`D ${r}`); out.push(...snapshot(dir, r)); }
    else out.push(`F ${r} ${createHash('sha256').update(readFileSync(join(dir, r))).digest('hex')}`);
  }
  return out;
}

const okMem = () => 16 * GIB;
const args = (s, extra = []) => ['--root', s.root, '--home', s.home, ...extra];
const lastRun = (s) => JSON.parse(readFileSync(join(s.home, '.claude', 'state', 'temp-reaper', 'last-run.json'), 'utf8'));
const sumOf = (reasons) => Object.values(reasons).reduce((a, b) => a + b, 0);

/** Removes every folder a test made. A junction is unlinked first so the recursive remove never reaches its target. */
function cleanup() {
  for (const base of made.splice(0)) {
    try { rmdirSync(join(base, 'root', 'prepr-link')); } catch { /* not a junction here */ }
    rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  }
}

test('T1 the reasons add up to the total of the same enumeration, and only the top level is counted', () => {
  // Breaks when an entry is counted twice or in no reason, or when the walk goes into a subfolder (deep/file.txt would raise the total).
  const s = scratch();
  try {
    mixed(s.root);
    const r = main(args(s), { freeMem: okMem });
    assert.equal(r.code, 0, r.line);
    const last = lastRun(s);
    assert.equal(last.total, 8);
    assert.equal(sumOf(last.reasons), 8);
    assert.equal(last.total, readdirSync(s.root).length, 'the total equals an independent count of the fixture root');
    assert.equal(sumOf(last.reasons), readdirSync(s.root).length, 'and so does the sum of the reasons');
    assert.equal(last.partial, false);
    assert.deepEqual(last.reasons, { 'gate:prepr-': 2, 'gate:pig-': 1, 'extra:replay-': 1, 'extra:claude-': 1, never: 2, unknown: 1 });
  } finally { cleanup(); }
});

test('T2 a junction counts as reparse and its target is never entered', { skip: process.platform !== 'win32' }, () => {
  // Breaks when the report follows links: the 5 files inside the target would appear in the total, or the junction (named like a gate family) would count as prepr-.
  const s = scratch();
  try {
    mixed(s.root);
    for (let i = 0; i < 5; i++) touch(join(s.outside, `prepr-inside-${i}`));
    symlinkSync(s.outside, join(s.root, 'prepr-link'), 'junction');
    assert.ok(lstatSync(join(s.root, 'prepr-link')).isSymbolicLink(), 'the fixture junction exists');
    const r = main(args(s), { freeMem: okMem });
    assert.equal(r.code, 0, r.line);
    const last = lastRun(s);
    assert.equal(last.total, 9, 'eight plain entries plus the junction, none of the five target entries');
    assert.equal(last.reasons.reparse, 1);
    assert.equal(last.reasons['gate:prepr-'], 2, 'the junction is not a prepr- entry');
    assert.equal(last.sumMatches, true);
    assert.equal(readdirSync(s.outside).length, 5, 'the target still holds its five files');
  } finally { cleanup(); }
});

test('T3 the fixture tree is unchanged after a run (names and content hashes)', () => {
  // Breaks when the report creates, writes, renames or removes anything inside the root.
  const s = scratch();
  try {
    mixed(s.root);
    const before = snapshot(s.root);
    main(args(s), { freeMem: okMem });
    assert.deepEqual(snapshot(s.root), before);
    assert.ok(before.length > 8, 'the snapshot covers the nested files too');
  } finally { cleanup(); }
});

test('T4 --apply and any unknown flag exit 2 and say removal is on HOLD, from the real CLI', () => {
  // Breaks when --apply is accepted or ignored: the report must never grow a remove path without a new word from Dave.
  const s = scratch();
  try {
    mixed(s.root);
    const before = snapshot(s.root);
    for (const flag of ['--apply', '--APPLY', '--delete', '--force']) {
      const r = spawnSync(process.execPath, [SCRIPT, ...args(s), flag], { encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 2, `${flag}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /HOLD/, flag);
    }
    assert.deepEqual(snapshot(s.root), before);
    assert.equal(existsSync(join(s.home, '.claude', 'state', 'temp-reaper', 'last-run.json')), false, 'a refused run writes no state');
  } finally { cleanup(); }
});

test('T5 a MODE file with the text apply changes nothing', () => {
  // Breaks when the report reads MODE and acts on it: the first removal would start from a text file.
  const s = scratch();
  try {
    mixed(s.root);
    touch(join(s.home, '.claude', 'state', 'temp-reaper', 'MODE'), 'apply\n');
    const before = snapshot(s.root);
    const r = main(args(s), { freeMem: okMem });
    assert.equal(r.code, 0, r.line);
    assert.deepEqual(snapshot(s.root), before);
    assert.equal(lastRun(s).total, 8);
    assert.equal(readFileSync(join(s.home, '.claude', 'state', 'temp-reaper', 'MODE'), 'utf8'), 'apply\n');
  } finally { cleanup(); }
});

test('T6 a missing or unparsable prefixes file exits 2 and writes no state', () => {
  // Breaks when a missing allowlist degrades to "everything is unknown" or "everything is allowed": the review says refuse.
  const s = scratch();
  try {
    mixed(s.root);
    const bad = join(s.base, 'bad.json');
    const noKind = join(s.base, 'nokind.json');
    writeFileSync(bad, '{ not json');
    writeFileSync(noKind, JSON.stringify({ prefixes: [{ prefix: 'x-' }], never: [] }));
    for (const file of [join(s.base, 'missing.json'), bad, noKind]) {
      const r = main(args(s, ['--prefixes', file]), { freeMem: okMem });
      assert.equal(r.code, 2, `${file}: ${r.line}`);
    }
    assert.equal(existsSync(join(s.home, '.claude', 'state', 'temp-reaper', 'last-run.json')), false);
  } finally { cleanup(); }
});

test('T7 the time cap stops the walk and marks the run partial, with the count so far', () => {
  // Breaks when the clock is read once per run instead of once per entry, or a capped run still says partial:false.
  const s = scratch();
  try {
    mixed(s.root);
    let t = Date.now();
    const r = main(args(s, ['--max-ms', '250']), { freeMem: okMem, now: () => (t += 100) });
    assert.equal(r.code, 0, r.line);
    const last = lastRun(s);
    assert.equal(last.partial, true);
    assert.ok(last.total > 0 && last.total < 8, `total so far is ${last.total}`);
    assert.equal(last.sumMatches, true, 'the counts of a partial run still add up');
    assert.match(r.line, /partial/i);
  } finally { cleanup(); }
});

test('T8 free memory under 3 GiB skips the run with exit 10 and leaves last-run.json alone', () => {
  // Breaks when the floor is dropped, or when a skip overwrites the previous run (the growth figure would use a zero row).
  const s = scratch();
  try {
    mixed(s.root);
    assert.equal(main(args(s), { freeMem: okMem }).code, 0);
    const before = readFileSync(join(s.home, '.claude', 'state', 'temp-reaper', 'last-run.json'), 'utf8');
    const r = main(args(s), { freeMem: () => 2.9 * GIB });
    assert.equal(r.code, 10, r.line);
    assert.match(r.line, /memory/i);
    assert.equal(readFileSync(join(s.home, '.claude', 'state', 'temp-reaper', 'last-run.json'), 'utf8'), before);
    assert.equal(main(args(s), { freeMem: () => 3 * GIB }).code, 0, 'exactly 3 GiB runs');
  } finally { cleanup(); }
});

test('T9 Temp\\claude is never; claude-<pid>.json is an extra family; swap.vhdx and node-compile-cache are never', () => {
  // Breaks when the never list loses the claude folder (live session scratchpads) or a prefix match swallows the folder itself.
  const s = scratch();
  try {
    mkdirSync(join(s.root, 'claude'));
    mkdirSync(join(s.root, 'node-compile-cache'));
    touch(join(s.root, 'swap.vhdx'));
    touch(join(s.root, 'claude-4242.json'));
    main(args(s), { freeMem: okMem });
    const last = lastRun(s);
    assert.equal(last.reasons.never, 3);
    assert.equal(last.reasons['extra:claude-'], 1);
    assert.deepEqual(last.samples.never.sort(), ['claude', 'node-compile-cache', 'swap.vhdx']);
  } finally { cleanup(); }
});

test('T10 last-run.json keeps the prior run, and one summary row is appended to the dated log', () => {
  // Breaks when prior is lost (no growth figure for the doctor) or the log row is missing or holds a name list.
  const s = scratch();
  try {
    mixed(s.root);
    main(args(s), { freeMem: okMem });
    const first = lastRun(s);
    assert.equal(first.prior, null);
    mkdirSync(join(s.root, 'pig-2'));
    main(args(s), { freeMem: okMem });
    const second = lastRun(s);
    assert.deepEqual(second.prior, { at: first.at, total: 8, root: s.root });
    assert.equal(second.total, 9);
    assert.equal(typeof second.freeBytes, 'number');
    assert.equal(typeof second.elapsedMs, 'number');
    const dir = join(s.home, '.claude', 'logs', 'temp-reaper');
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.jsonl$/);
    const rows = readFileSync(join(dir, files[0]), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rows.length, 2);
    assert.equal(rows[1].total, 9);
    assert.equal(rows[1].samples, undefined, 'the log holds counts only, no names');
  } finally { cleanup(); }
});

test('T11 a root that does not exist exits 2; a home inside the root exits 2 (the report writes nothing in the temp root)', () => {
  // Breaks when a typo in --root reports an empty Temp as healthy, or the state files land inside the folder being reported.
  const s = scratch();
  try {
    assert.equal(main(['--root', join(s.base, 'nope'), '--home', s.home], { freeMem: okMem }).code, 2);
    assert.equal(main(['--root', s.root, '--home', join(s.root, 'home')], { freeMem: okMem }).code, 2);
    assert.deepEqual(readdirSync(s.root), []);
  } finally { cleanup(); }
});

test('T12 a read error mid-stream is a partial run with exit 1; an entry of unknown type is counted as unreadable', () => {
  // Breaks when a failed read is dropped and the short count passes as a full one, or an odd entry vanishes from the sum.
  const s = scratch();
  try {
    const fake = (entries, failAfter = Infinity) => () => {
      let i = 0;
      return { readSync() { if (i >= failAfter) throw new Error('EIO simulated'); return entries[i++] ?? null; }, closeSync() {} };
    };
    const ent = (name, kind) => ({ name, isSymbolicLink: () => kind === 'link', isDirectory: () => kind === 'dir', isFile: () => kind === 'file' });
    const odd = main(args(s), { freeMem: okMem, openDir: fake([ent('prepr-a', 'dir'), ent('mystery', 'other')]) });
    assert.equal(odd.code, 0, odd.line);
    assert.equal(lastRun(s).reasons.unreadable, 1);
    assert.equal(lastRun(s).sumMatches, true);
    const bad = main(args(s), { freeMem: okMem, openDir: fake([ent('prepr-a', 'dir'), ent('pig-b', 'dir')], 1) });
    assert.equal(bad.code, 1, bad.line);
    assert.equal(lastRun(s).partial, true);
    assert.equal(lastRun(s).total, 1);
    assert.match(bad.line, /EIO simulated/);
  } finally { cleanup(); }
});

test('T13 a real CLI run (the way the scheduled task runs it) prints one summary line and exits 0', () => {
  // Breaks when the CLI guard, the argument parser or the state write fails outside the injected seam.
  const s = scratch();
  try {
    mixed(s.root);
    const r = spawnSync(process.execPath, [SCRIPT, ...args(s), '--min-free-gib', '0'], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.trim().split(/\r?\n/).length, 1);
    assert.match(r.stdout, /REPORT ONLY/);
    assert.equal(lastRun(s).total, 8);
  } finally { cleanup(); }
});

/** The import problems of a source text: any child_process, any dynamic import or require, a default or namespace import of fs, a named fs import outside the allowlist. */
function importProblems(src, allowedFs) {
  const problems = [];
  if (/\bchild_process\b/.test(src)) problems.push('child_process');
  if (/\brequire\s*\(/.test(src) || /\bimport\s*\(/.test(src)) problems.push('require or dynamic import');
  for (const m of src.matchAll(/import\s+([^'"]*?)\s*from\s*['"](?:node:)?fs(?:\/promises)?['"]/g)) {
    if (!/^\{[^}]*\}$/.test(m[1].trim())) problems.push(`default or namespace import of fs: ${m[1].trim()}`);
    else for (const n of m[1].replace(/[{}]/g, '').split(',').map((x) => x.trim()).filter(Boolean)) if (!allowedFs.includes(n)) problems.push(`fs import ${n}`);
  }
  return problems;
}
const ALLOWED_FS = ['appendFileSync', 'lstatSync', 'mkdirSync', 'opendirSync', 'readFileSync', 'realpathSync', 'statSync', 'statfsSync', 'writeFileSync'];

test('T14 the report source holds no removal call, no child_process, no default or namespace fs import, and refuses a flag used as a value', () => {
  // Breaks when someone adds rm, unlink, rmdir, rename or a write-style import to the report without a new word from Dave (removal is on HOLD).
  const src = readFileSync(SCRIPT, 'utf8');
  assert.doesNotMatch(src, /\b(rm|rmSync|unlink|unlinkSync|rmdir|rmdirSync|rename|renameSync|truncate|truncateSync|cpSync|copyFileSync|symlinkSync|linkSync)\b/);
  assert.deepEqual(importProblems(src, ALLOWED_FS), []);
  // The check itself can fail: each bad form below is named.
  for (const bad of ["import cp from 'node:child_process';", "import { spawn } from 'child_process';", "import fs from 'node:fs';", "import * as fs from 'fs';",
    "import { rmSync } from 'node:fs';", "const fs = require('fs');", "const m = await import('node:fs');"]) {
    assert.notDeepEqual(importProblems(bad, ALLOWED_FS), [], bad);
  }
  const s = scratch();
  try {
    assert.equal(main(['--home', '--apply', '--root', s.root], { freeMem: okMem }).code, 2, 'a flag is never taken as the value of another flag');
    assert.deepEqual(readdirSync(s.base).sort(), ['home', 'outside', 'root']);
  } finally { cleanup(); }
});

test('T15 the CLI runs when started through a link to the script folder', () => {
  // Breaks when the entry guard compares plain resolved paths: node resolves the module path but argv[1] keeps the link, so the script would exit 0 and print nothing.
  const s = scratch();
  const link = join(s.base, 'hyg-link');
  try {
    mixed(s.root);
    symlinkSync(HERE, link, 'junction');
    const r = spawnSync(process.execPath, [join(link, 'reap-temp.mjs'), ...args(s), '--min-free-gib', '0'], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /REPORT ONLY/);
    assert.equal(lastRun(s).total, 8);
  } finally {
    try { rmdirSync(link); } catch { /* not made */ }
    cleanup();
  }
});

test('T16 a prior run of another root, or a partial prior run, gives prior null', () => {
  // Breaks when the root is not stored in prior (the growth figure would join two folders), or a partial total is taken as the prior.
  const s = scratch();
  try {
    mixed(s.root);
    const other = join(s.base, 'other-root');
    mkdirSync(other);
    main(args(s), { freeMem: okMem });
    const forOther = main(['--root', other, '--home', s.home], { freeMem: okMem });
    assert.equal(forOther.code, 0, forOther.line);
    assert.equal(lastRun(s).prior, null, 'the prior run was of another root');
    main(['--root', other, '--home', s.home], { freeMem: okMem });
    assert.equal(lastRun(s).prior.root, other);
    let t = Date.now();
    main(args(s, ['--max-ms', '250']), { freeMem: okMem, now: () => (t += 100) });
    assert.equal(lastRun(s).partial, true);
    main(args(s), { freeMem: okMem });
    assert.equal(lastRun(s).prior, null, 'the prior run was partial');
  } finally { cleanup(); }
});

test('T17 a state or log folder in the root, a junction into the root, or the root inside the state folder is refused', { skip: process.platform !== 'win32' }, () => {
  // Breaks when only the plain home path is compared with the root: a link under home, or a root that is the state folder, would put files inside the folder being reported.
  const s = scratch();
  try {
    mkdirSync(join(s.root, 'inner'));
    symlinkSync(join(s.root, 'inner'), join(s.home, '.claude'), 'junction');
    const viaLink = main(args(s), { freeMem: okMem });
    assert.equal(viaLink.code, 2, viaLink.line);
    assert.deepEqual(readdirSync(join(s.root, 'inner')), [], 'nothing was written through the link');
    rmdirSync(join(s.home, '.claude'));
    const state = join(s.home, '.claude', 'state', 'temp-reaper');
    mkdirSync(state, { recursive: true });
    assert.equal(main(['--root', state, '--home', s.home], { freeMem: okMem }).code, 2, 'the root is the state folder');
    assert.equal(main(['--root', join(s.home, '.claude', 'state'), '--home', s.home], { freeMem: okMem }).code, 2, 'the state folder is inside the root');
    mkdirSync(join(state, 'sub'));
    assert.equal(main(['--root', join(state, 'sub'), '--home', s.home], { freeMem: okMem }).code, 2, 'the root is inside the state folder');
    assert.deepEqual(readdirSync(state).sort(), ['sub']);
  } finally {
    try { rmdirSync(join(s.home, '.claude')); } catch { /* a real folder here */ }
    cleanup();
  }
});

test('T18 a prefixes parse error does not echo file bytes, and a prefix listed twice (any case) is refused', () => {
  // Breaks when err.message is printed (JSON.parse quotes the file text) or a duplicate prefix is accepted.
  const s = scratch();
  try {
    const bad = join(s.base, 'odd-prefixes.json');
    writeFileSync(bad, '{ "marker": CANARYBYTES-one }');
    const r = main(args(s, ['--prefixes', bad]), { freeMem: okMem });
    assert.equal(r.code, 2);
    assert.doesNotMatch(r.line, /CANARYBYTES|marker/);
    assert.match(r.line, /odd-prefixes\.json/);
    assert.match(r.line, /not valid JSON/);
    const dup = join(s.base, 'dup.json');
    writeFileSync(dup, JSON.stringify({ prefixes: [{ prefix: 'a-', kind: 'gate' }, { prefix: 'A-', kind: 'extra' }], never: [] }));
    const d = main(args(s, ['--prefixes', dup]), { freeMem: okMem });
    assert.equal(d.code, 2, d.line);
    assert.match(d.line, /twice/);
  } finally { cleanup(); }
});

test('T19 the longest prefix wins, and names compare in lower case', () => {
  // Breaks when a shorter prefix hides a longer family, or an upper-case name falls to unknown (Windows names are case-insensitive).
  const s = scratch();
  try {
    const file = join(s.base, 'two.json');
    writeFileSync(file, JSON.stringify({ prefixes: [{ prefix: 'a-', kind: 'extra' }, { prefix: 'a-b-', kind: 'gate' }], never: [] }));
    mkdirSync(join(s.root, 'a-b-x'));
    mkdirSync(join(s.root, 'a-c'));
    main(args(s, ['--prefixes', file]), { freeMem: okMem });
    assert.deepEqual(lastRun(s).reasons, { 'gate:a-b-': 1, 'extra:a-': 1 });
    const s2 = scratch();
    mkdirSync(join(s2.root, 'PREPR-X'));
    main(args(s2), { freeMem: okMem });
    assert.deepEqual(lastRun(s2).reasons, { 'gate:prepr-': 1 });
  } finally { cleanup(); }
});

test('T20 a last-run.json or a dated log that is a link into the root is refused, and the root file is unchanged', () => {
  // Breaks when only the folders are checked: writeFileSync and appendFileSync follow a link and change the root file (CLI review 12-20).
  const s = scratch();
  try {
    const victim = join(s.root, 'prepr-data.json');
    touch(victim, 'ROOT-BYTES');
    const state = join(s.home, '.claude', 'state', 'temp-reaper');
    mkdirSync(state, { recursive: true });
    linkSync(victim, join(state, 'last-run.json'));
    const hard = main(args(s), { freeMem: okMem });
    assert.equal(hard.code, 2, hard.line);
    assert.match(hard.line, /link/);
    assert.equal(readFileSync(victim, 'utf8'), 'ROOT-BYTES', 'the root file kept its bytes');
    rmSync(join(state, 'last-run.json'));
    const t = Date.now();
    const logDir = join(s.home, '.claude', 'logs', 'temp-reaper');
    mkdirSync(logDir, { recursive: true });
    const d = new Date(t);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    linkSync(victim, join(logDir, `${day}.jsonl`));
    const viaLog = main(args(s), { freeMem: okMem, now: () => t });
    assert.equal(viaLog.code, 2, viaLog.line);
    const skip = main(args(s), { freeMem: () => 0, now: () => t });
    assert.equal(skip.code, 10, 'a low-memory skip stays a skip');
    assert.equal(readFileSync(victim, 'utf8'), 'ROOT-BYTES', 'neither the run nor the skip appended to the root file');
  } finally { cleanup(); }
});

test('T21 a home named ..home inside the root is refused (the whole parent segment is checked, not a name prefix)', () => {
  // Breaks when the containment check uses rel.startsWith('..'): '..home' is an ordinary child, so the state would land in the root.
  const s = scratch();
  try {
    const home = join(s.root, '..home');
    mkdirSync(home);
    const r = main(['--root', s.root, '--home', home], { freeMem: okMem });
    assert.equal(r.code, 2, r.line);
    assert.deepEqual(readdirSync(home), [], 'nothing was written under ..home');
  } finally { cleanup(); }
});

test('T22 a prior run of a root that differs only in case is the same root on Windows and another root elsewhere', () => {
  // Breaks when paths are folded to lower case on every platform: /tmp/Temp and /tmp/temp are two folders on Linux.
  const s = scratch();
  try {
    const upper = join(s.base, 'CaseRoot');
    mkdirSync(upper);
    const lower = join(s.base, 'caseroot');
    if (process.platform !== 'win32') mkdirSync(lower);
    main(['--root', upper, '--home', s.home], { freeMem: okMem });
    main(['--root', lower, '--home', s.home], { freeMem: okMem });
    const prior = lastRun(s).prior;
    if (process.platform === 'win32') assert.notEqual(prior, null, 'one folder on Windows');
    else assert.equal(prior, null, 'two folders on a case-sensitive file system');
  } finally { cleanup(); }
});

// ---- card temp-reaper-apply-prep: owned run roots, identity check, verified result, dry run with a second read ----
//   R1 a folder swapped at the same path passes the identity check
//   R2 a junction at the path is followed or passes
//   R3 two ino strings that differ only past 2^53 count as equal
//   R4 no record, a malformed record or a wrong record leaf is thrown or passes
//   R5 a wrong prefix or a path outside the root passes
//   R6 a state, a live pid or a young record does not keep the folder
//   R7 a tombstone with no `tombstone` field, or the <root>.rm-XXXXXX/root layout, is not found
//   R8/R9 the verified result says gone when the folder (or an unreadable path) is still there
//   R10 the dry-run list and the second read do not match by count
//   R11 a change between the two reads is not reported
//   R12 a partial run leaves a signable list
//   R13 the dry run changes the tree or a record

const HOUR = 3600 * 1000;
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const DEAD = () => false;
const recordsDir = (s) => join(s.home, '.claude', 'state', 'temp-runs');
const listFile = (s) => join(s.home, '.claude', 'state', 'temp-reaper', 'would-remove.json');
const wouldRemove = (s) => JSON.parse(readFileSync(listFile(s), 'utf8'));
const cfg = () => reap.loadPrefixes(join(HERE, 'temp-prefixes.json'));
const idOf = (p) => { const st = lstatSync(p, { bigint: true }); return { dev: String(st.dev), ino: String(st.ino) }; };

/** A run folder plus its owner record. `layout`: 'root' (as made), 'tomb' (<root>.rm-aa) or 'nested' (<root>.rm-bb/root). */
function runRoot(s, { leaf = 'ccv3-run-101-abc123', layout = 'root', state = 'running', ageH = 48, over = {} } = {}) {
  const root = join(s.root, leaf);
  const path = layout === 'root' ? root : layout === 'tomb' ? `${root}.rm-0a1b2c3d` : join(`${root}.rm-XyZ123`, 'root');
  mkdirSync(path, { recursive: true });
  const record = { pid: 101, label: 'pre-pr', startedAt: new Date(NOW - ageH * HOUR).toISOString(), root, realRoot: root, ...idOf(path), state, ...over };
  touch(join(recordsDir(s), `${leaf}.json`), JSON.stringify(record));
  return { leaf, root, path, record, recordFile: join(recordsDir(s), `${leaf}.json`) };
}
const check = (s, r, over = {}) => reap.checkIdentity({ path: r.path, recordFile: r.recordFile }, { root: s.root, cfg: cfg(), now: NOW, isAlive: DEAD, ...over });
const rewrite = (r, over) => writeFileSync(r.recordFile, JSON.stringify({ ...r.record, ...over }));
const dry = (s, deps = {}) => main(args(s), { freeMem: okMem, now: () => NOW, isAlive: DEAD, ...deps });

test('R1 a folder swapped for another at the same path is kept: identity', () => {
  const s = scratch();
  try {
    const r = runRoot(s);
    assert.equal(check(s, r).ok, true, JSON.stringify(check(s, r)));
    rmdirSync(r.path);
    mkdirSync(join(s.root, 'filler'));
    mkdirSync(r.path);
    // A file system may hand the new folder the old ino: then the record is moved off it, so the case still holds.
    if (idOf(r.path).ino === r.record.ino) rewrite(r, { ino: `${r.record.ino}1` });
    assert.deepEqual(check(s, r), { ok: false, reason: 'identity' });
  } finally { cleanup(); }
});

test('R2 a junction at the path is kept: link and its target is not touched', { skip: process.platform !== 'win32' }, () => {
  const s = scratch();
  try {
    const r = runRoot(s);
    rmdirSync(r.path);
    touch(join(s.outside, 'keep.txt'));
    symlinkSync(s.outside, r.path, 'junction');
    assert.deepEqual(check(s, r), { ok: false, reason: 'link' });
    assert.equal(readFileSync(join(s.outside, 'keep.txt'), 'utf8'), 'x');
    rmdirSync(r.path);
  } finally { cleanup(); }
});

test('R3 ino compares as a string: two values that differ only past 2^53 are not equal', () => {
  const s = scratch();
  try {
    const r = runRoot(s);
    const lstat = () => ({ isSymbolicLink: () => false, isDirectory: () => true, dev: 0n, ino: 9007199254740993n });
    rewrite(r, { dev: '0', ino: '9007199254740992' });
    assert.deepEqual(check(s, r, { lstat }), { ok: false, reason: 'identity' });
    rewrite(r, { dev: '0', ino: '9007199254740993' });
    assert.equal(check(s, r, { lstat }).ok, true);
  } finally { cleanup(); }
});

test('R4 no record, a malformed record and a wrong record leaf are each kept, never thrown', () => {
  const s = scratch();
  try {
    const r = runRoot(s);
    assert.deepEqual(check(s, { ...r, recordFile: join(recordsDir(s), 'none.json') }), { ok: false, reason: 'no owner record' });
    writeFileSync(r.recordFile, '{ not json');
    assert.deepEqual(check(s, r), { ok: false, reason: 'record malformed' });
    writeFileSync(r.recordFile, 'null');
    assert.deepEqual(check(s, r), { ok: false, reason: 'record malformed' });
    const wrong = join(recordsDir(s), 'ccv3-run-999-zzz.json');
    writeFileSync(wrong, JSON.stringify(r.record));
    assert.deepEqual(check(s, { ...r, recordFile: wrong }), { ok: false, reason: 'record leaf does not match its root' });
  } finally { cleanup(); }
});

test('R5 a wrong prefix, a record root outside the reaper root and a path that is not its root are each kept', () => {
  const s = scratch();
  try {
    const odd = runRoot(s, { leaf: 'prepr-odd' });
    assert.deepEqual(check(s, odd), { ok: false, reason: 'not a run root name' });
    const r = runRoot(s);
    const away = join(s.outside, r.leaf);
    mkdirSync(away);
    rewrite(r, { root: away, ...idOf(away) });
    assert.deepEqual(check(s, { ...r, path: away }), { ok: false, reason: 'outside the root' });
    rewrite(r, {});
    assert.deepEqual(check(s, { ...r, path: odd.path }), { ok: false, reason: 'not a path of this record' });
  } finally { cleanup(); }
});

test('R6 state, live pid and age floor each keep the folder', () => {
  const s = scratch();
  try {
    const r = runRoot(s);
    for (const state of ['running', 'kept: live', 'kept: signal', 'kept: exit', 'kept: error', 'kept: timeout', 'kept: busy', 'kept: nested']) {
      rewrite(r, { state });
      assert.equal(check(s, r).ok, true, state);
    }
    for (const state of ['kept: identity', 'kept: other', undefined]) {
      rewrite(r, { state });
      assert.deepEqual(check(s, r), { ok: false, reason: `state ${state}` }, String(state));
    }
    rewrite(r, {});
    assert.deepEqual(check(s, r, { isAlive: () => true }), { ok: false, reason: 'owner pid is alive' });
    for (const pid of [0, -1, 1.5, '101', undefined]) {
      rewrite(r, { pid });
      assert.deepEqual(check(s, r), { ok: false, reason: 'record has no usable pid' }, String(pid));
    }
    rewrite(r, { startedAt: new Date(NOW - 24 * HOUR + 1000).toISOString() });
    assert.deepEqual(check(s, r), { ok: false, reason: 'younger than 24 h' });
    rewrite(r, { startedAt: new Date(NOW - 24 * HOUR).toISOString() });
    assert.equal(check(s, r).ok, true, 'exactly 24 h old passes');
    rewrite(r, { startedAt: 'soon' });
    assert.deepEqual(check(s, r), { ok: false, reason: 'record has no usable start time' });
  } finally { cleanup(); }
});

test('R7 the dry run finds a tombstone with no tombstone field and the <root>.rm-XXXXXX/root layout', () => {
  const s = scratch();
  try {
    const tomb = runRoot(s, { leaf: 'ccv3-run-1-aaa', layout: 'tomb' });
    const nested = runRoot(s, { leaf: 'ccv3-run-2-bbb', layout: 'nested', state: 'kept: nested' });
    const r = dry(s);
    assert.equal(r.code, 0, r.line);
    assert.deepEqual(wouldRemove(s).candidates.map((c) => c.path).sort(), [tomb.path, nested.path].sort());
  } finally { cleanup(); }
});

test('R8 and R9 the verified result: gone, still there, identity, unreadable', () => {
  const s = scratch();
  try {
    const r = runRoot(s);
    const cand = { path: r.path, dev: r.record.dev, ino: r.record.ino };
    assert.equal(reap.verifyOutcome(cand), 'kept: still there');
    assert.equal(reap.verifyOutcome({ ...cand, ino: `${cand.ino}1` }), 'kept: identity');
    const eperm = () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
    assert.equal(reap.verifyOutcome(cand, { lstat: eperm }), 'kept: unreadable');
    rmdirSync(r.path);
    assert.equal(reap.verifyOutcome(cand), 'gone');
  } finally { cleanup(); }
});

test('R10 two candidates and three kept roots give a list of 2 that the second read matches', () => {
  const s = scratch();
  try {
    runRoot(s, { leaf: 'ccv3-run-1-aaa' });
    runRoot(s, { leaf: 'ccv3-run-2-bbb' });
    runRoot(s, { leaf: 'ccv3-run-3-young', ageH: 1 });
    runRoot(s, { leaf: 'ccv3-run-4-id', state: 'kept: identity' });
    mkdirSync(join(s.root, 'ccv3-run-5-norecord'));
    mkdirSync(join(s.root, 'prepr-legacy'));
    const r = dry(s);
    assert.equal(r.code, 0, r.line);
    const list = wouldRemove(s);
    assert.deepEqual(list.counts, { first: 2, second: 2 });
    assert.equal(list.countMatch, true);
    assert.equal(list.vacuous, false);
    assert.equal(list.signable, true);
    assert.equal(list.candidates.length, 2);
    assert.deepEqual(list.kept.map((k) => k.reason).sort(), ['no owner record', 'state kept: identity', 'younger than 24 h']);
    assert.deepEqual(lastRun(s).wouldRemove, { first: 2, second: 2, countMatch: true, vacuous: false });
    assert.match(r.line, /would-remove=2 second-read=2/);
  } finally { cleanup(); }
});

test('R10b a list of zero is marked vacuous and is not signable', () => {
  const s = scratch();
  try {
    mixed(s.root);
    assert.equal(dry(s).code, 0);
    const list = wouldRemove(s);
    assert.deepEqual([list.counts.first, list.countMatch, list.vacuous, list.signable], [0, true, true, false]);
  } finally { cleanup(); }
});

test('R11 a change between the two reads gives countMatch false and exit 1', () => {
  const s = scratch();
  try {
    const a = runRoot(s, { leaf: 'ccv3-run-1-aaa' });
    runRoot(s, { leaf: 'ccv3-run-2-bbb' });
    const r = dry(s, { betweenReads: () => rmdirSync(a.path) });
    assert.equal(r.code, 1, r.line);
    const list = wouldRemove(s);
    assert.deepEqual(list.counts, { first: 2, second: 1 });
    assert.equal(list.countMatch, false);
    assert.equal(list.signable, false);
    assert.deepEqual(list.candidates, [], 'an unsignable list names no folder');
    assert.match(r.line, /MISMATCH/);
  } finally { cleanup(); }
});

test('R11b the same count over a different folder is a mismatch', () => {
  const s = scratch();
  try {
    const a = runRoot(s, { leaf: 'ccv3-run-1-aaa' });
    const b = runRoot(s, { leaf: 'ccv3-run-2-bbb', ageH: 1 });
    const r = dry(s, { betweenReads: () => { rmdirSync(a.path); rewrite(b, { startedAt: a.record.startedAt }); } });
    assert.equal(r.code, 1, r.line);
    assert.deepEqual(wouldRemove(s).counts, { first: 1, second: 1 });
    assert.equal(wouldRemove(s).countMatch, false);
  } finally { cleanup(); }
});

test('R12 a partial run replaces an older list with one that is not signable and names no folder', () => {
  const s = scratch();
  try {
    runRoot(s, { leaf: 'ccv3-run-1-aaa' });
    runRoot(s, { leaf: 'ccv3-run-2-bbb' });
    assert.equal(dry(s).code, 0);
    assert.equal(wouldRemove(s).signable, true);
    let t = NOW;
    dry(s, { now: () => (t += 100 * HOUR) });
    assert.equal(lastRun(s).partial, true);
    assert.equal(wouldRemove(s).signable, false);
    assert.deepEqual(wouldRemove(s).candidates, []);
  } finally { cleanup(); }
});

test('R13 the dry run leaves the tree and the records byte for byte', () => {
  const s = scratch();
  try {
    runRoot(s, { leaf: 'ccv3-run-1-aaa', layout: 'tomb' });
    runRoot(s, { leaf: 'ccv3-run-2-bbb', layout: 'nested' });
    mixed(s.root);
    const before = [snapshot(s.root), snapshot(recordsDir(s))];
    assert.equal(dry(s).code, 0);
    assert.equal(wouldRemove(s).candidates.length, 2);
    assert.deepEqual([snapshot(s.root), snapshot(recordsDir(s))], before);
  } finally { cleanup(); }
});

test('R14 the second read gets only the time the first left', () => {
  // Breaks when the second read starts its own cap: two reads could then run past the wrapper's kill.
  const s = scratch();
  try {
    runRoot(s);
    let t = NOW;
    const openDir = (p) => { t += 150; return opendirSync(p); };
    const r = main(args(s, ['--max-ms', '250']), { freeMem: okMem, isAlive: DEAD, now: () => t, openDir });
    assert.equal(r.code, 1, r.line);
    assert.match(r.line, /time cap/);
    assert.equal(wouldRemove(s).signable, false);
  } finally { cleanup(); }
});

test('R15 a state folder that turns into a junction into the root during the run is not written through', { skip: process.platform !== 'win32' }, () => {
  // Breaks when an output file that does not exist yet is taken as safe without resolving its folder.
  const s = scratch();
  const stateDir = join(s.home, '.claude', 'state', 'temp-reaper');
  try {
    runRoot(s);
    const planted = join(s.root, 'planted');
    mkdirSync(planted);
    const r = dry(s, { betweenReads: () => symlinkSync(planted, stateDir, 'junction') });
    assert.equal(r.code, 2, r.line);
    assert.deepEqual(readdirSync(planted), []);
  } finally {
    try { rmdirSync(stateDir); } catch { /* not made */ }
    cleanup();
  }
});

test('R16 a link at a listed path, or at its tombstone parent, is kept: link', () => {
  const s = scratch();
  try {
    const r = runRoot(s, { layout: 'nested', state: 'kept: nested' });
    const link = { isSymbolicLink: () => true, isDirectory: () => false, dev: 0n, ino: 1n };
    assert.equal(reap.verifyOutcome({ path: r.path, dev: r.record.dev, ino: r.record.ino }, { lstat: () => link }), 'kept: link');
    const lstat = (p, o) => (p === dirname(r.path) ? link : lstatSync(p, o));
    assert.deepEqual(check(s, r, { lstat }), { ok: false, reason: 'link' });
  } finally { cleanup(); }
});

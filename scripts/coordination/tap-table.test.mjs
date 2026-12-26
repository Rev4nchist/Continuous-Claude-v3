// Tests for scripts/coordination/tap-table.mjs (card coord-seat-rules-a).
// They run the real script as a child process on temp copies of the doc, and import the real code constants (never a copy of them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STORE_STEP } from '../github/ship-ask.mjs';
import { STEPS } from '../github/lib/decisions.mjs';
import { checkDoc, codeSteps, renderTable, WORD_ONLY, START_MARK, END_MARK } from './tap-table.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'tap-table.mjs');
const REAL_DOC = path.resolve(HERE, '..', '..', 'docs', 'coordination', 'seat-rules.md');

const tmp = mkdtempSync(path.join(tmpdir(), 'tap-table-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout: 60_000 });
const TEMPLATE = `# Seat rules\n\nText before the table.\n\n${START_MARK}\n${END_MARK}\n\nText after the table.\n`;
const docWith = (name, text) => { const f = path.join(tmp, name); writeFileSync(f, text); return f; };
/** A good doc: the template with the generated table written by the real script. */
const goodDoc = (name) => { const f = docWith(name, TEMPLATE); assert.equal(run('--write', '--file', f).status, 0); return f; };
const dropRow = (text, key) => text.split('\n').filter((l) => !l.startsWith(`| ${key} |`)).join('\n');

test('R1: --check exits 0 on the tracked doc docs/coordination/seat-rules.md', () => {
  const r = run('--check');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /tap-table: OK/);
  assert.ok(readFileSync(REAL_DOC, 'utf8').includes(START_MARK));
});

test('R2: --write fills the markers of a template and --check then exits 0', () => {
  const f = goodDoc('r2.md');
  const r = run('--check', '--file', f);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('R3: removing the row of one code step exits 1 and names the step', () => {
  const f = goodDoc('r3.md');
  writeFileSync(f, dropRow(readFileSync(f, 'utf8'), 'land'));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /missing row: land/);
});

test('R4: removing a word-only row exits 1 and names it (the check never drops a word-only tap)', () => {
  const f = goodDoc('r4.md');
  writeFileSync(f, dropRow(readFileSync(f, 'utf8'), 'cli-run-2'));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /missing row: cli-run-2/);
});

test('R5: a changed source cell is drift, names the row and exits 1', () => {
  const f = goodDoc('r5.md');
  writeFileSync(f, readFileSync(f, 'utf8').split('\n').map((l) => (l.startsWith('| open-pr |') ? l.replace(/\| [^|]*\|\s*$/, '| somewhere else |') : l)).join('\n'));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /drift in row: open-pr/);
});

test('R6: a row that is neither a code step nor a word-only tap is unexpected and exits 1', () => {
  const f = goodDoc('r6.md');
  writeFileSync(f, readFileSync(f, 'utf8').replace(END_MARK, `| made-up-step | code | nothing | nowhere |\n${END_MARK}`));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /unexpected row: made-up-step/);
});

test('R7: a doc with no markers is a format error, exit 2', () => {
  const f = docWith('r7.md', '# Seat rules\n\nNo table here.\n');
  assert.equal(run('--check', '--file', f).status, 2);
  assert.equal(run('--write', '--file', f).status, 2);
});

test('R8: --write leaves the text outside the markers alone and a second --write changes nothing', () => {
  const f = docWith('r8.md', TEMPLATE);
  assert.equal(run('--write', '--file', f).status, 0);
  const once = readFileSync(f, 'utf8');
  assert.ok(once.startsWith('# Seat rules\n\nText before the table.\n\n'));
  assert.ok(once.endsWith('\n\nText after the table.\n'));
  assert.equal(run('--write', '--file', f).status, 0);
  assert.equal(readFileSync(f, 'utf8'), once);
});

test('R9: a code step with no row fails the check; a word-only tap with no code step does not', () => {
  const steps = [...codeSteps(), { step: 'brand-new-step', askedBy: ['ship-ask brand-new'], source: 'scripts/github/ship-ask.mjs STORE_STEP' }];
  const doc = `${START_MARK}\n${renderTable(codeSteps(), WORD_ONLY)}\n${END_MARK}\n`;
  const grown = checkDoc(doc, { steps, words: WORD_ONLY });
  assert.equal(grown.ok, false);
  assert.ok(grown.problems.some((p) => p === 'missing row: brand-new-step'), grown.problems.join('; '));
  const idsOfCode = new Set(codeSteps().map((s) => s.step));
  assert.ok(WORD_ONLY.some((w) => !idsOfCode.has(w.id)), 'the hand list holds a tap that has no code step');
  assert.deepEqual(checkDoc(doc, { steps: codeSteps(), words: WORD_ONLY }), { ok: true, problems: [] });
});

test('R10: the code steps are read from the real code: every STORE_STEP value and every decision STEP has a row', () => {
  const have = new Set(codeSteps().map((s) => s.step));
  for (const v of Object.values(STORE_STEP)) assert.ok(have.has(v), `no row for STORE_STEP value ${v}`);
  for (const s of STEPS) assert.ok(have.has(s), `no row for decision step ${s}`);
  assert.equal(have.size, new Set([...Object.values(STORE_STEP), ...STEPS]).size);
});

test('R11: a doc with CRLF line endings passes the check', () => {
  const f = goodDoc('r11.md');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/\n/g, '\r\n'));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('R12: a missing file and an unknown flag are usage errors, exit 2', () => {
  assert.equal(run('--check', '--file', path.join(tmp, 'nope.md')).status, 2);
  assert.equal(run('--frobnicate').status, 2);
});

test('R13: the code steps never include a ship-ask word that has no store step', () => {
  for (const s of codeSteps()) assert.ok(s.askedBy.length > 0 && s.source.length > 0, `row ${s.step} has no asker or source`);
});

test('R14: a row that appears twice is a duplicate, exit 1', () => {
  const f = goodDoc('r14.md');
  const text = readFileSync(f, 'utf8');
  const row = text.split('\n').find((l) => l.startsWith('| band |'));
  writeFileSync(f, text.replace(row, `${row}\n${row}`));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /duplicate row: band/);
});

test('R15: --write on a CRLF doc keeps CRLF on every line, adds no stray CR and the check then passes', () => {
  const f = docWith('r15.md', TEMPLATE.replace(/\n/g, '\r\n'));
  assert.equal(run('--write', '--file', f).status, 0);
  const text = readFileSync(f, 'utf8');
  assert.ok(text.includes('\r\n'));
  assert.ok(!/(^|[^\r])\n/.test(text), 'a bare LF is left in a CRLF doc');
  assert.ok(!text.includes('\r\r'), 'a double CR is left in the doc');
  assert.ok(text.startsWith('# Seat rules\r\n\r\nText before the table.\r\n'));
  assert.equal(run('--check', '--file', f).status, 0);
});

test('R16: an extra argument or a --file with no value is a usage error, exit 2', () => {
  const f = goodDoc('r16.md');
  assert.equal(run('--check', '--file', f, '--bogus').status, 2);
  assert.equal(run('--check', '--file').status, 2);
});

test('R17: a Greptile review is a word-only tap: dropping its row fails the check, and the real doc holds it', () => {
  assert.ok(WORD_ONLY.some((w) => w.id === 'greptile'), 'the hand list has no greptile tap');
  const f = goodDoc('r17.md');
  writeFileSync(f, dropRow(readFileSync(f, 'utf8'), 'greptile'));
  const r = run('--check', '--file', f);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /missing row: greptile/);
  assert.match(readFileSync(REAL_DOC, 'utf8'), /^\| greptile \| word \|/m);
});

test('R18: an unknown first argument with no --file is a usage error, exit 2 (the check never runs on the default doc)', () => {
  const r = run('--check', '--bogus');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(run('--bogus', '--check').status, 2);
  assert.equal(run('--check').status, 0);
});

test('R19: --write leaves every byte outside the markers alone, also when the table region has other line endings than the text around it', () => {
  const before = '# Seat rules\n\nPrefix with LF.\n\n';
  const after = '\n\nSuffix with LF.\n';
  const region = `${START_MARK}\r\n| stale | table |\r\n${END_MARK}`;
  const f = docWith('r19.md', `${before}${region}${after}`);
  assert.equal(run('--write', '--file', f).status, 0);
  const text = readFileSync(f, 'utf8');
  assert.ok(text.startsWith(before), 'the text before the markers changed');
  assert.ok(text.endsWith(`${END_MARK}${after}`), 'the text after the markers changed');
  assert.ok(!/(^|[^\r])\n/.test(text.slice(before.length, text.length - after.length)), 'a bare LF is left in the CRLF region');
  assert.equal(run('--check', '--file', f).status, 0);
});

test('R20: a doc whose table has lost its header or its separator row fails the check and names the row', () => {
  const header = goodDoc('r20a.md');
  writeFileSync(header, readFileSync(header, 'utf8').split('\n').filter((l) => !l.startsWith('| step | kind |')).join('\n'));
  const a = run('--check', '--file', header);
  assert.equal(a.status, 1, a.stdout + a.stderr);
  assert.match(a.stdout + a.stderr, /missing header row/);
  const sep = goodDoc('r20b.md');
  writeFileSync(sep, readFileSync(sep, 'utf8').split('\n').filter((l) => !l.startsWith('| --- |')).join('\n'));
  const b = run('--check', '--file', sep);
  assert.equal(b.status, 1, b.stdout + b.stderr);
  assert.match(b.stdout + b.stderr, /missing separator row/);
});

test('R21: the generated table joins ship-ask words with "or", never a comma: a comma after a step reads as a mention with no --json', () => {
  const table = renderTable();
  assert.ok(!/ship-ask [a-z-]+,/.test(table), 'a ship-ask word is followed by a comma');
  assert.match(table, /ship-ask cli-skip or ship-ask cap-override/);
});

test('R22: --write gives the table region the line ending of its own start marker, not the one of the rest of the file', () => {
  const before = '# Seat rules\r\n\r\nPrefix with CRLF.\r\n\r\n';
  const after = '\r\n\r\nSuffix with CRLF.\r\n';
  const f = docWith('r22.md', `${before}${START_MARK}\n| stale | table |\n${END_MARK}${after}`);
  assert.equal(run('--write', '--file', f).status, 0);
  const text = readFileSync(f, 'utf8');
  assert.ok(text.startsWith(before) && text.endsWith(`${END_MARK}${after}`), 'the text outside the markers changed');
  assert.ok(!text.slice(before.length, text.length - after.length).includes('\r'), 'a CR was added inside the LF region');
  assert.equal(run('--check', '--file', f).status, 0);
});

// Lane app-pr-ready-land: the step `ready` (app-ask ready) joined STEPS. Change that breaks it: drop the asker of ready from tap-table.mjs.
test('R23: no code row is left with "no asker known": the step ready is asked by app-ask ready, and the real doc holds the row', () => {
  for (const s of codeSteps()) assert.ok(!s.askedBy.some((a) => a.startsWith('no asker known')), `row ${s.step}: ${s.askedBy.join(' or ')}`);
  assert.deepEqual(codeSteps().find((s) => s.step === 'ready')?.askedBy, ['app-ask ready']);
  assert.ok(readFileSync(REAL_DOC, 'utf8').split('\n').some((l) => l.startsWith('| ready | code | app-ask ready |')), 'the doc has no ready row');
});

// Lane t3-guard-send-flow, step 1: the step `t3-brief` (Dave's tap on a T3 brief at the seat) joined STEPS. Change that breaks it: drop the asker from tap-table.mjs.
test('R31: the step t3-brief is asked by t3-brief-ask, and the real doc holds its row', () => {
  assert.deepEqual(codeSteps().find((s) => s.step === 't3-brief')?.askedBy, ['t3-brief-ask']);
  assert.ok(readFileSync(REAL_DOC, 'utf8').split('\n').some((l) => l.startsWith('| t3-brief | code | t3-brief-ask |')), 'the doc has no t3-brief row');
});

test('R30: the spend row keeps the three paid steps and names the two no-tap exceptions, in the code and in the real doc', () => {
  const row = readFileSync(REAL_DOC, 'utf8').split(/\r?\n/).find((l) => l.startsWith('| spend |')) ?? '';
  const code = WORD_ONLY.find((r) => r.id === 'spend').tap;
  for (const text of ['CodeRabbit CLI', 'paid review', 'headless run', 'CLI run 2 only in the case that row cli-run-2 names', 'scripts/lib/api-credits.mjs', 'no per-call tap']) {
    assert.ok(row.includes(text), `the spend row lost: ${text}`);
    assert.ok(code.includes(text), `the code lost: ${text}`);
  }
});

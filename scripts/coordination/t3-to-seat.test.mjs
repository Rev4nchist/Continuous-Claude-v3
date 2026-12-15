/**
 * t3-to-seat.test -- the two checks added by card t3-advisory-guard: --summary-file and the Dave-Reviewed gate.
 * (The database path of the script has its own probe, t3-to-seat-probe.mjs.)
 *
 * How the new checks can fail, one group each:
 *   - a brief whose Dave-Reviewed header is not exactly "yes" goes out (pending, no, "yes (note)", Yes, a copy of the line in the
 *     body, a second line, no line)                                                        -> assertDaveReviewed
 *   - --summary-file reads a file outside <primary>/.claudedocs/adversarial/ (absolute, "..", a link out) -> resolveSummary
 *   - --summary and --summary-file together, an empty file, or a many-line file is accepted -> resolveSummary
 *   - the real script sends a pending brief, or reads an outside summary file, or lets the listed-id scan run first
 *     (exit 1 before the scan; a good brief reaches the scan and exits 3 because the fixture home has no id list)
 *   - a refusal prints the brief text or the summary text                                   -> child-run checks
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isApproved } from './brief-header.mjs';
import { markOldApprovals } from './t3-old-approvals.mjs';
import { assertDaveReviewed, resolveSummary } from './t3-to-seat.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 't3-to-seat.mjs');
const MARK = 'ZQX-UNIQUE-BODY-MARK';

const brief = (header) => `Kind: plan\nTarget: x\n${header}\n\n# Body ${MARK}\n`;
const stopCode = (fn) => { try { fn(); } catch (e) { return e.exitCode ?? -1; } return 0; };

let home;
let primary;
let adv;
let outside;

before(() => {
  home = mkdtempSync(join(tmpdir(), 't3s-'));
  primary = join(home, 'continuous-claude');
  adv = join(primary, '.claudedocs', 'adversarial');
  outside = join(home, 'outside.md');
  mkdirSync(adv, { recursive: true });
  writeFileSync(join(adv, 'yes.md'), brief('Dave-Reviewed: yes'));
  writeFileSync(join(adv, 'pending.md'), brief('Dave-Reviewed: pending'));
  writeFileSync(join(adv, 'sum.md'), `one line summary ${MARK}\n`);
  writeFileSync(join(adv, 'two.md'), 'line one\nline two\n');
  writeFileSync(join(adv, 'empty.md'), '\n');
  writeFileSync(outside, `outside summary ${MARK}\n`);
});
after(() => { rmSync(home, { recursive: true, force: true }); });

describe('assertDaveReviewed', () => {
  it('passes a header line that is exactly yes (CRLF and trailing blanks allowed)', () => {
    assert.doesNotThrow(() => assertDaveReviewed(brief('Dave-Reviewed: yes')));
    assert.doesNotThrow(() => assertDaveReviewed(brief('Dave-Reviewed: yes').replace(/\n/g, '\r\n')));
    assert.doesNotThrow(() => assertDaveReviewed(brief('Dave-Reviewed: yes  ')));
  });
  for (const header of [
    'Dave-Reviewed: pending',
    'Dave-Reviewed: no',
    'Dave-Reviewed: yes (2026-12-04, confirmed send to Program Seat)',
    'Dave-Reviewed: Yes',
    'Dave-Reviewed: yesterday',
    'Dave-Reviewed:',
    'dave-reviewed: yes',
    'Dave-Reviewed yes',
    'Dave-Reviewed: pending\nDave-Reviewed: yes',
    'Dave-Reviewed: yes\nDave-Reviewed: pending',
  ]) {
    it(`refuses ${JSON.stringify(header)} with exit 1`, () => {
      assert.equal(stopCode(() => assertDaveReviewed(brief(header))), 1);
    });
  }
  it('refuses a brief with no header line', () => {
    assert.equal(stopCode(() => assertDaveReviewed('# Body\n')), 1);
  });
  it('refuses a yes line that sits in the body, below the first blank line', () => {
    assert.equal(stopCode(() => assertDaveReviewed('Kind: plan\nDave-Reviewed: pending\n\n# Body\nDave-Reviewed: yes\n')), 1);
    assert.equal(stopCode(() => assertDaveReviewed('Kind: plan\n\nDave-Reviewed: yes\n')), 1);
  });
  it('reads the header under one title line, with or without a byte order mark', () => {
    assert.doesNotThrow(() => assertDaveReviewed('# A plan\n\nKind: plan\nDave-Reviewed: yes\n\n# Body\n'));
    assert.doesNotThrow(() => assertDaveReviewed('﻿# A plan\n\n\nDave-Reviewed: yes\n'));
    assert.equal(stopCode(() => assertDaveReviewed('# A plan\n\nDave-Reviewed: pending\n\nDave-Reviewed: yes\n')), 1);
    assert.equal(stopCode(() => assertDaveReviewed('## A plan\n\nDave-Reviewed: yes\n')), 1);
  });
  it('names no brief text in the refusal', () => {
    try { assertDaveReviewed(brief('Dave-Reviewed: pending')); } catch (e) { assert.ok(!e.message.includes(MARK)); return; }
    assert.fail('no refusal');
  });
});

describe('resolveSummary', () => {
  it('reads a summary file inside the carrier folder', () => {
    const r = resolveSummary({ 'summary-file': '.claudedocs/adversarial/sum.md' }, primary, primary);
    assert.equal(r.summary, `one line summary ${MARK}`);
    assert.ok(r.text.includes(MARK));
  });
  it('passes --summary through when no file is named', () => {
    assert.deepEqual(resolveSummary({ summary: 'x' }, primary, primary), { summary: 'x', text: '' });
  });
  // Each flags object is made inside the test: `outside` is set in before(), and a table built at load time would hold undefined (CLI finding 1).
  for (const [name, makeFlags] of [
    ['an absolute file outside the folder', () => ({ 'summary-file': outside })],
    ['a .. segment', () => ({ 'summary-file': '.claudedocs/adversarial/../../outside.md' })],
    ['a file of the primary root', () => ({ 'summary-file': 'continuous-claude' })],
    ['both --summary and --summary-file', () => ({ summary: 'x', 'summary-file': '.claudedocs/adversarial/sum.md' })],
    ['a file with two lines', () => ({ 'summary-file': '.claudedocs/adversarial/two.md' })],
    ['an empty file', () => ({ 'summary-file': '.claudedocs/adversarial/empty.md' })],
    ['a missing file', () => ({ 'summary-file': '.claudedocs/adversarial/nope.md' })],
  ]) {
    it(`refuses ${name} with exit 1`, () => {
      const flags = makeFlags();
      assert.ok(Object.values(flags).every((v) => typeof v === 'string' && v !== ''), 'the flags are made after setup');
      assert.equal(stopCode(() => resolveSummary(flags, primary, primary)), 1);
    });
  }
  it('refuses a link out of the folder', () => {
    const link = join(adv, 'linkout.md');
    try { symlinkSync(outside, link, 'file'); } catch { return; }
    assert.equal(stopCode(() => resolveSummary({ 'summary-file': '.claudedocs/adversarial/linkout.md' }, primary, primary)), 1);
  });
  it('resolves a relative path against the cwd it is given, not the primary checkout', () => {
    // a cwd other than the primary has no carrier folder of its own inside the primary: the file is outside
    assert.equal(stopCode(() => resolveSummary({ 'summary-file': '.claudedocs/adversarial/sum.md' }, primary, home)), 1);
  });
});

describe('the real script (stops before any database connection)', () => {
  const env = () => ({
    ...process.env,
    CCV3_USER_HOME: home,
    CONTINUOUS_CLAUDE_DB_URL: 'postgresql://x:y@127.0.0.1:1/lanes_pr1_t3s_unit',
  });
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: primary, env: env(), encoding: 'utf8', timeout: 20000 });
  const base = ['--kind', 'plan'];

  it('refuses a pending brief with exit 1 and prints no brief text', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/pending.md', '--summary-file', '.claudedocs/adversarial/sum.md']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Dave-Reviewed/);
    assert.ok(!(r.stdout + r.stderr).includes(MARK));
  });
  it('refuses a summary file outside the folder with exit 1 and prints no file text', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/yes.md', '--summary-file', outside]);
    assert.equal(r.status, 1);
    assert.ok(!(r.stdout + r.stderr).includes(MARK));
  });
  it('lets a reviewed brief with a contained summary file reach the listed-id scan (exit 3: the fixture home has no id list)', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/yes.md', '--summary-file', '.claudedocs/adversarial/sum.md']);
    assert.equal(r.status, 3, r.stderr);
    assert.ok(!(r.stdout + r.stderr).includes(MARK));
  });
  it('still takes --summary for a person at a terminal', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/yes.md', '--summary', 'short line']);
    assert.equal(r.status, 3, r.stderr);
  });
  it('refuses both summary flags together', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/yes.md', '--summary', 'x', '--summary-file', '.claudedocs/adversarial/sum.md']);
    assert.equal(r.status, 1);
  });
});

// Card t3-old-approvals: briefs approved under the old header rule (R2 of the t3-guard-send-flow review). The migration marks each
// approved brief "old-approval"; the sender then refuses it until Dave changes the word back to yes by hand.
describe('old approvals', () => {
  const OLD = 'Dave-Reviewed: old-approval';
  let dir;
  const snapshot = (d) => Object.fromEntries(readdirSync(d).map((n) => [n, readFileSync(join(d, n), 'utf8')]));
  const make = (files) => {
    dir = mkdtempSync(join(tmpdir(), 't3o-'));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return dir;
  };
  after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it('the sender refuses an old-approval header with exit 1 and says why, with no brief text', () => {
    let msg = '';
    try { assertDaveReviewed(brief(OLD)); } catch (e) { msg = e.message; assert.equal(e.exitCode, 1); }
    assert.match(msg, /old rule/i);
    assert.match(msg, /by hand/i);
    assert.ok(!msg.includes(MARK));
  });
  it('the sender sends it again after Dave changes the word to yes by hand', () => {
    assert.doesNotThrow(() => assertDaveReviewed(brief(OLD).replace('old-approval', 'yes')));
  });
  it('a dry run lists the approved briefs and writes nothing', () => {
    const d = make({ 'a.md': brief('Dave-Reviewed: yes'), 'b.md': brief('Dave-Reviewed: pending') });
    const before = snapshot(d);
    const r = markOldApprovals(d, { apply: false });
    assert.deepEqual(r.found, ['a.md']);
    assert.deepEqual(r.changed, []);
    assert.deepEqual(snapshot(d), before);
  });
  it('apply rewrites only the header word of each approved brief; the sender then refuses it', () => {
    const body = `# Body ${MARK}\nDave-Reviewed: yes\n`;
    const d = make({ 'a.md': `Kind: plan\nDave-Reviewed: yes\n\n${body}` });
    const r = markOldApprovals(d, { apply: true });
    assert.deepEqual(r.changed, ['a.md']);
    const after1 = readFileSync(join(d, 'a.md'), 'utf8');
    assert.equal(after1, `Kind: plan\n${OLD}\n\n${body}`);
    assert.equal(isApproved(after1), false);
    assert.equal(stopCode(() => assertDaveReviewed(after1)), 1);
  });
  it('keeps CRLF line ends, a byte order mark, a title line and trailing blanks', () => {
    const crlf = '﻿# Plan\r\n\r\nKind: plan\r\nDave-Reviewed: yes  \r\n\r\nbody\r\n';
    const d = make({ 'c.md': crlf });
    markOldApprovals(d, { apply: true });
    assert.equal(readFileSync(join(d, 'c.md'), 'utf8'), crlf.replace('Dave-Reviewed: yes  ', OLD));
  });
  it('leaves pending, headerless, two-review-line and summary files and non-md files byte for byte', () => {
    const d = make({
      'p.md': brief('Dave-Reviewed: pending'),
      'none.md': '# Body only\nDave-Reviewed: yes\n',
      'two.md': 'Kind: x\nDave-Reviewed: yes\nDave-Reviewed: pending\n\nbody\n',
      'x-summary.md': 'one line\n',
      'x-summary2.md': 'Dave-Reviewed: yes\n',
      'note.txt': 'Dave-Reviewed: yes\n',
      'ok.md': brief('Dave-Reviewed: yes'),
    });
    const before = snapshot(d);
    const r = markOldApprovals(d, { apply: true });
    assert.deepEqual(r.changed, ['ok.md']);
    const after2 = snapshot(d);
    for (const name of Object.keys(before)) if (name !== 'ok.md') assert.equal(after2[name], before[name], name);
  });
  it('a second apply changes nothing', () => {
    const d = make({ 'a.md': brief('Dave-Reviewed: yes') });
    markOldApprovals(d, { apply: true });
    const once = snapshot(d);
    const r = markOldApprovals(d, { apply: true });
    assert.deepEqual(r.changed, []);
    assert.deepEqual(snapshot(d), once);
  });
  it('leaves no temp file in the folder', () => {
    const d = make({ 'a.md': brief('Dave-Reviewed: yes'), 'b.md': brief('Dave-Reviewed: yes') });
    markOldApprovals(d, { apply: true });
    assert.deepEqual(readdirSync(d).sort(), ['a.md', 'b.md']);
  });
  it('runs once: a second apply with the same ledger refuses, so a yes Dave typed by hand stays', () => {
    const d = make({ 'a.md': brief('Dave-Reviewed: yes') });
    const ledger = join(tmpdir(), `t3o-ledger-${process.pid}-a.json`);
    markOldApprovals(d, { apply: true, ledger });
    assert.deepEqual(JSON.parse(readFileSync(ledger, 'utf8')).changed, ['a.md']);
    writeFileSync(join(d, 'a.md'), brief(OLD).replace('old-approval', 'yes'));
    const handApproved = readFileSync(join(d, 'a.md'), 'utf8');
    assert.equal(stopCode(() => markOldApprovals(d, { apply: true, ledger })), 1);
    assert.equal(readFileSync(join(d, 'a.md'), 'utf8'), handApproved);
    rmSync(ledger, { force: true });
  });
  it('a dry run with a ledger present still lists and writes nothing', () => {
    const d = make({ 'a.md': brief('Dave-Reviewed: yes') });
    const ledger = join(tmpdir(), `t3o-ledger-${process.pid}-b.json`);
    writeFileSync(ledger, '{}');
    const r = markOldApprovals(d, { apply: false, ledger });
    assert.deepEqual(r.found, ['a.md']);
    assert.equal(readFileSync(join(d, 'a.md'), 'utf8'), brief('Dave-Reviewed: yes'));
    rmSync(ledger, { force: true });
  });
});

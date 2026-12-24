/**
 * t3-to-seat.test -- the Dave-Reviewed gate and the DM line of the sender (card t3-guard-send-flow, round 3).
 * (The database path of the script has its own probe, t3-to-seat-probe.mjs.)
 *
 * How the checks can fail, one group each:
 *   - a brief whose Dave-Reviewed header is not exactly "yes" goes out (pending, no, "yes (note)", Yes, a copy of the line in the
 *     body, a second line, no line)                                                        -> assertDaveReviewed
 *   - the DM line is not the one Summary line of the header (none, empty, two, in the body, over 400 characters) -> summaryFromBrief
 *   - the --summary-file flag still works (it is gone: the approved brief holds the line)    -> the real script
 *   - the real script sends a pending brief, or lets the listed-id scan run first
 *     (exit 1 before the scan; a good brief reaches the scan and exits 3 because the fixture home has no id list)
 *   - a refusal prints the brief text                                                        -> child-run checks
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertDaveReviewed, shaFromBrief, summaryFromBrief } from './t3-to-seat.mjs';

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
  writeFileSync(join(adv, 'yes-summary-line.md'), `Kind: plan\nTarget: x\nSummary: a one line summary\nDave-Reviewed: yes\n\n# Body ${MARK}\n`);
  writeFileSync(join(adv, 'sum.md'), `one line summary ${MARK}\n`);
  writeFileSync(outside, `outside text ${MARK}\n`);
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
    assert.doesNotThrow(() => assertDaveReviewed('\uFEFF# A plan\n\n\nDave-Reviewed: yes\n'));
    assert.equal(stopCode(() => assertDaveReviewed('# A plan\n\nDave-Reviewed: pending\n\nDave-Reviewed: yes\n')), 1);
    assert.equal(stopCode(() => assertDaveReviewed('## A plan\n\nDave-Reviewed: yes\n')), 1);
  });
  it('names no brief text in the refusal', () => {
    try { assertDaveReviewed(brief('Dave-Reviewed: pending')); } catch (e) { assert.ok(!e.message.includes(MARK)); return; }
    assert.fail('no refusal');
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
    const r = run([...base, '--file', '.claudedocs/adversarial/pending.md']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Dave-Reviewed/);
    assert.ok(!(r.stdout + r.stderr).includes(MARK));
  });
  it('lets a reviewed brief with a Summary line reach the listed-id scan (exit 3: the fixture home has no id list)', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/yes-summary-line.md']);
    assert.equal(r.status, 3, r.stderr);
    assert.ok(!(r.stdout + r.stderr).includes(MARK));
  });
  it('refuses a reviewed brief with no Summary line and no --summary, with exit 1 and no brief text', () => {
    const r = run([...base, '--file', '.claudedocs/adversarial/yes.md']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Summary/);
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

// Round 3 (counsel round 2, E1 and E4): the DM line is the Summary line of the approved brief header, so Dave's yes binds it, and the
// header holds no raw invisible byte order mark.
describe('summaryFromBrief (E1)', () => {
  const head = (extra) => `Kind: plan\nTarget: x\n${extra}Dave-Reviewed: yes\n\nbody\n`;
  it('returns the one Summary line of the header', () => {
    assert.equal(summaryFromBrief(head('Summary: one short line\n')), 'one short line');
  });
  it('reads the header under one title line and with CRLF', () => {
    assert.equal(summaryFromBrief('# A plan\n\nKind: plan\nSummary: titled\nDave-Reviewed: yes\n\nbody\n'), 'titled');
    assert.equal(summaryFromBrief(head('Summary: crlf line\n').replace(/\n/g, '\r\n')), 'crlf line');
  });
  for (const [name, text] of [
    ['no Summary line', head('')],
    ['an empty Summary line', head('Summary:\n')],
    ['two Summary lines', head('Summary: a\nSummary: b\n')],
    ['a Summary line that sits in the body', 'Kind: plan\nDave-Reviewed: yes\n\nSummary: not a header\n'],
    ['a Summary line over 400 characters', head(`Summary: ${'x'.repeat(401)}\n`)],
  ]) {
    it(`refuses ${name} with exit 1`, () => {
      assert.equal(stopCode(() => summaryFromBrief(text)), 1);
    });
  }
  it('the real script refuses a --summary-file flag with exit 1 and no brief text', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--kind', 'plan', '--file', '.claudedocs/adversarial/yes.md', '--summary-file', '.claudedocs/adversarial/sum.md'],
      { cwd: primary, env: { ...process.env, CCV3_USER_HOME: home, CONTINUOUS_CLAUDE_DB_URL: 'postgresql://x:y@127.0.0.1:1/lanes_pr1_t3s_unit' }, encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /summary-file/);
    assert.ok(!(r.stdout + r.stderr).includes(MARK));
  });
});

describe('shaFromBrief', () => {
  const head = (extra) => `Kind: redteam\n${extra}Dave-Reviewed: yes\n\nbody\n`;
  it('returns the one Reviewed-At-SHA header line', () => {
    assert.equal(shaFromBrief(head('Reviewed-At-SHA: d1a732e5\n')), 'd1a732e5');
  });
  for (const [name, text] of [
    ['no line', head('')],
    ['two lines', head('Reviewed-At-SHA: d1a732e5\nReviewed-At-SHA: 0123456\n')],
    ['a value that is not hex', head('Reviewed-At-SHA: zz\n')],
    ['a line in the body', 'Kind: redteam\nDave-Reviewed: yes\n\nReviewed-At-SHA: d1a732e5\n'],
  ]) it(`returns null for ${name}`, () => { assert.equal(shaFromBrief(text), null); });
});

describe('no raw invisible byte order mark in the header rule or its test (E4)', () => {
  for (const name of ['brief-header.mjs', 't3-to-seat.test.mjs']) {
    it(`${name} writes U+FEFF as an escape`, () => {
      assert.ok(!readFileSync(join(HERE, name), 'utf8').includes(String.fromCharCode(0xfeff)));
    });
  }
});

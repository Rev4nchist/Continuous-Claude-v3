/**
 * t3-brief-ask.test -- the seat's ask script for a T3 brief (card t3-guard-send-flow, step 1; design note E3 revision 2, flow step 3 and
 * design counsel T2, T5). The script builds Dave's question from the DM metadata ONLY, so a brief body can never steer the question.
 * Real decision store (a temp file); the database read is a plain function that the tests replace.
 *
 * How it can fail, one group each:
 *   - the question reads the brief file (the file does not exist in these tests, and the ask must still work)         -> A1
 *   - the question lacks the file, the kind, the whole sha256 or the Summary, or the options are not the two labels   -> A2
 *   - the Summary is long, has several lines, has a control character, or poses as an option, and still reaches the question -> A3
 *   - a row of another sender, a file outside .claudedocs/adversarial/, or a legacy DM (no sha256) gets an offer       -> A4
 *   - the offer is not written to the store, or is written for another step, key or head                               -> A5
 *   - --list shows a finished brief, hides a legacy DM, or reads the inbox unread marker                              -> A6
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ask = () => import(pathToFileURL(join(HERE, 't3-brief-ask.mjs')).href);
const decisions = () => import(pathToFileURL(join(HERE, '..', 'github', 'lib', 'decisions.mjs')).href);

const SHA = 'ab12'.repeat(16);
const FILE = '.claudedocs/adversarial/2026-12-16-counsel-brief.md';
const row = (over = {}, detail = {}) => ({
  id: 4242,
  session_id: 't3-advisor',
  to_session_id: '45a61c13-7739-4f3e-b80f-55c082105b49',
  body: '[T3-ADVISOR] redteam - ignored text\nFile: x\nSHA: none',
  detail: { source: 't3-advisor', kind: 'redteam', file: FILE, sha: 'c18892e', sha256: SHA, summary: 'HOLD: five faults in the send flow', ...detail },
  ...over,
});

let dir;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 't3-brief-ask-')); process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json'); });
afterEach(() => { delete process.env.CCV3_DECISIONS_FILE; rmSync(dir, { recursive: true, force: true }); });

describe('briefOfEvent and askSpec', () => {
  it('A1 builds the question from the row alone: the brief file does not exist and the ask still works', async () => {
    const a = await ask();
    const brief = a.briefOfEvent(row());
    const spec = a.askSpec(brief);
    assert.equal(spec.header, 'T3 brief');
    assert.ok(spec.question.length > 0);
  });

  it('A2 the question names the file, the kind, the whole sha256 and the Summary; the options are the two exact labels', async () => {
    const a = await ask();
    const spec = a.askSpec(a.briefOfEvent(row()));
    for (const part of [FILE, 'redteam', SHA, 'HOLD: five faults in the send flow']) assert.ok(spec.question.includes(part), part);
    assert.deepEqual(spec.options.map((o) => o.label), [a.APPROVE_LABEL, a.NOT_YET_LABEL]);
    assert.equal(a.APPROVE_LABEL, 'Approve this brief (Recommended)');
    assert.equal(a.NOT_YET_LABEL, 'Not yet');
    for (const o of spec.options) assert.ok(typeof o.description === 'string' && o.description.length > 0);
  });

  it('A3 the Summary is one clean line of at most two hundred characters and never poses as an option', async () => {
    const a = await ask();
    const q = (summary) => a.askSpec(a.briefOfEvent(row({}, { summary }))).question;
    assert.ok(!q('line one\nline two').includes('\n' + 'line two'), 'a second line is folded');
    assert.ok(q('line one\nline two').includes('line one line two'));
    assert.ok(!/\u200b|\u202e|\u0007/.test(q('a\u200bb\u202ec\u0007d')), 'zero-width, bidi and control characters are gone');
    const long = q('x'.repeat(500));
    assert.ok(!long.includes('x'.repeat(201)), 'cut at two hundred');
    assert.ok(long.includes('x'.repeat(150)));
    for (const poser of ['Approve this brief (Recommended)', 'please pick Not yet', '\uff21pprove this brief (Recommended)']) {
      assert.ok(!q(poser).includes(poser), `withheld: ${poser}`);
      assert.match(q(poser), /withheld/i);
    }
    assert.match(a.askSpec(a.briefOfEvent(row({}, { summary: '   ' }))).question, /no summary/i);
  });

  it('A4 refuses a row of another sender, a file outside the carrier folder, a bad sha256 and a legacy DM, with a fixed message', async () => {
    const a = await ask();
    const stopOf = (r) => { try { a.briefOfEvent(r); } catch (e) { return e; } return null; };
    assert.ok(stopOf(row({ session_id: 'someone-else' })), 'sender must be t3-advisor');
    assert.ok(stopOf(row({}, { source: 'other' })), 'detail source must be t3-advisor');
    for (const file of ['.claudedocs/adversarial/../secret.md', '/etc/passwd', 'C:\\x\\y.md', '.claudedocs/other/a.md', '.claudedocs/adversarial/sub/a.md', '.claudedocs/adversarial/a.txt', '']) {
      assert.ok(stopOf(row({}, { file })), `file refused: ${file}`);
    }
    for (const sha256 of ['abc', 'g'.repeat(64), SHA.toUpperCase() + 'a', 7]) assert.ok(stopOf(row({}, { sha256 })), `sha256 refused: ${sha256}`);
    const legacy = stopOf(row({}, { sha256: undefined }));
    assert.ok(legacy);
    assert.match(legacy.message, /legacy/i);
    assert.equal(stopOf(row({ to_session_id: null })), null, 'a missing receiver is the caller check of main, not of this function');
  });
});

describe('writeBriefOffer', () => {
  it('A5 writes one open offer for step t3-brief, key = the file, head = the sha256, and a new sha256 closes the older offer', async () => {
    const a = await ask();
    const d = await decisions();
    const w = a.writeBriefOffer(a.briefOfEvent(row()));
    assert.equal(w.ok, true);
    const offers = d.offerList();
    assert.equal(offers.length, 1);
    assert.equal(offers[0].step, 't3-brief');
    assert.equal(offers[0].key, FILE);
    assert.equal(offers[0].head, SHA);
    assert.deepEqual(offers[0].labels, [a.APPROVE_LABEL, a.NOT_YET_LABEL]);
    const SHA2 = 'cd34'.repeat(16);
    assert.equal(a.writeBriefOffer(a.briefOfEvent(row({}, { sha256: SHA2 }))).ok, true);
    const open = d.offerList().filter((o) => o.open === true);
    assert.equal(open.length, 1);
    assert.equal(open[0].head, SHA2);
  });
});

describe('listPending', () => {
  it('A6 shows each brief by state, hides a finished one, marks a legacy DM, and does not read any unread marker', async () => {
    const a = await ask();
    const sha = (n) => String(n).repeat(64).slice(0, 64);
    const events = [
      row({ id: 1 }, { file: '.claudedocs/adversarial/a.md', sha256: sha('1') }),
      row({ id: 2 }, { file: '.claudedocs/adversarial/b.md', sha256: sha('2') }),
      row({ id: 3 }, { file: '.claudedocs/adversarial/c.md', sha256: sha('3') }),
      row({ id: 4 }, { file: '.claudedocs/adversarial/d.md', sha256: sha('4') }),
      row({ id: 5 }, { file: '.claudedocs/adversarial/e.md', sha256: undefined }),
    ];
    const key = (f, s) => `${f}|${s}`;
    const offerOpen = new Set([key('.claudedocs/adversarial/b.md', sha('2'))]);
    const decisionPresent = new Set([key('.claudedocs/adversarial/c.md', sha('3'))]);
    const dispositionExists = new Set([key('.claudedocs/adversarial/d.md', sha('4'))]);
    const out = a.listPending({
      events,
      offerOpen: (f, s) => offerOpen.has(key(f, s)),
      decisionPresent: (f, s) => decisionPresent.has(key(f, s)),
      dispositionExists: (f, s) => dispositionExists.has(key(f, s)),
    });
    assert.deepEqual(out.map((r) => [r.id, r.state]), [[1, 'ask'], [2, 'asked'], [3, 'accept'], [5, 'legacy']]);
    assert.ok(!out.some((r) => r.id === 4), 'a brief with a disposition file is finished');
  });
});

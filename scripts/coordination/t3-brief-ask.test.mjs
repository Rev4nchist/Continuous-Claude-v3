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
    // Counsel T3: a name with a space, a colon (an NTFS stream), a bidi or zero-width mark, a line separator, a leading dot or dash never reaches the question.
    for (const name of ['a b.md', 'a:stream.md', `a${String.fromCharCode(0x202e)}b.md`, `a${String.fromCharCode(0x200b)}b.md`, `a${String.fromCharCode(0x2028)}b.md`, '.hidden.md', '-flag.md', 'a\tb.md', 'a;b.md', 'a$b.md', 'a(b).md']) {
      assert.ok(stopOf(row({}, { file: `.claudedocs/adversarial/${name}` })), `name refused: ${JSON.stringify(name)}`);
    }
    for (const name of ['2026-12-16-counsel-0904-t3-guard-send-flow-step1-result.md', 'a_b.md', 'A.b-c.md', '9x.md', '_x.md']) {
      assert.equal(stopOf(row({}, { file: `.claudedocs/adversarial/${name}` })), null, `name kept: ${name}`);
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
  const sha = (n) => String(n).repeat(64).slice(0, 64);
  const adv = (name) => `.claudedocs/adversarial/${name}.md`;
  const readers = (over = {}) => ({
    offerOpen: () => false,
    decisionLabel: () => null,
    dispositionOf: () => null,
    ...over,
  });
  const key = (f, s) => `${f}|${s}`;

  it('A6 shows each brief by state, hides a finished one, marks a legacy DM, and does not read any unread marker', async () => {
    const a = await ask();
    const events = [
      row({ id: 1 }, { file: adv('a'), sha256: sha('1') }),
      row({ id: 2 }, { file: adv('b'), sha256: sha('2') }),
      row({ id: 3 }, { file: adv('c'), sha256: sha('3') }),
      row({ id: 4 }, { file: adv('d'), sha256: sha('4') }),
      row({ id: 5 }, { file: adv('e'), sha256: undefined }),
      row({ id: 6 }, { file: adv('f'), sha256: sha('6') }),
      row({ id: 7 }, { file: adv('g'), sha256: sha('7') }),
    ];
    const open = new Set([key(adv('b'), sha('2'))]);
    const label = new Map([[key(adv('c'), sha('3')), a.APPROVE_LABEL], [key(adv('g'), sha('7')), a.NOT_YET_LABEL]]);
    const disp = new Map([[key(adv('d'), sha('4')), 'filled'], [key(adv('f'), sha('6')), 'empty']]);
    const out = a.listPending({
      events,
      ...readers({
        offerOpen: (f, s) => open.has(key(f, s)),
        decisionLabel: (f, s) => label.get(key(f, s)) ?? null,
        dispositionOf: (f, s) => disp.get(key(f, s)) ?? null,
      }),
    });
    assert.deepEqual(out.map((r) => [r.id, r.state]), [[1, 'ask'], [2, 'asked'], [3, 'accept'], [5, 'legacy'], [6, 'rule'], [7, 'declined']]);
    assert.ok(!out.some((r) => r.id === 4), 'a brief with a filled Seat Disposition table is finished');
  });

  it('A7 a Not yet tap in the real store lists as declined, never as accept (counsel T2)', async () => {
    const a = await ask();
    const d = await decisions();
    const brief = a.briefOfEvent(row({ id: 9 }, { file: adv('nope'), sha256: sha('9') }));
    assert.equal(a.writeBriefOffer(brief).ok, true);
    assert.equal(d.decisionRecord({ step: 't3-brief', key: brief.file, head: brief.sha256, label: a.NOT_YET_LABEL, entry: 'cli', session: 's' }).ok, true);
    const r = a.storeReaders(join(dir, 'primary'));
    const out = a.listPending({ events: [row({ id: 9 }, { file: adv('nope'), sha256: sha('9') })], ...r });
    assert.deepEqual(out.map((x) => x.state), ['declined']);
    assert.equal(r.decisionLabel(brief.file, brief.sha256), a.NOT_YET_LABEL);
  });

  it('A15 an Approve tap that the accept run would refuse (another session, a non-terminal entry) lists as ask, not accept; the seat tap lists as accept (aegis, step 2)', async () => {
    const a = await ask();
    const d = await decisions();
    const SEAT = '45a61c13-7739-4f3e-b80f-55c082105b49';
    const cases = [['same', SEAT, 'cli', 'accept'], ['other', '9f8e7d6c-1111-4222-8333-444455556666', 'cli', 'ask'], ['entry', SEAT, 'sdk-ts', 'ask'], ['noentry', SEAT, null, 'ask']];
    for (const [name, session, entry, want] of cases) {
      const ev = row({ id: 30 }, { file: adv(`a15-${name}`), sha256: sha('7') });
      const brief = a.briefOfEvent(ev);
      assert.equal(a.writeBriefOffer(brief).ok, true);
      assert.equal(d.decisionRecord({ step: 't3-brief', key: brief.file, head: brief.sha256, label: a.APPROVE_LABEL, entry, session }).ok, true);
      const out = a.listPending({ events: [ev], ...a.storeReaders(join(dir, 'primary'), SEAT) });
      assert.deepEqual(out.map((x) => x.state), [want], name);
    }
  });

  it('A8 one row per file: the newest event wins and older hashes of the same file are dropped (counsel T7)', async () => {
    const a = await ask();
    const events = [
      row({ id: 10 }, { file: adv('rev'), sha256: sha('a') }),
      row({ id: 11 }, { file: adv('other'), sha256: sha('b') }),
      row({ id: 12 }, { file: adv('rev'), sha256: sha('c') }),
    ];
    const out = a.listPending({ events, ...readers() });
    assert.deepEqual(out.map((r) => [r.id, r.file, r.sha256.slice(0, 1)]), [[11, adv('other'), 'b'], [12, adv('rev'), 'c']]);
  });

  it('A9 the event rows of every receiver are listed: nothing filters on to_session_id (counsel T1, handover)', async () => {
    const a = await ask();
    const events = [row({ id: 20, to_session_id: 'an-older-seat-session' }, { file: adv('handover'), sha256: sha('d') })];
    assert.deepEqual(a.listPending({ events, ...readers() }).map((r) => r.state), ['ask']);
  });
});

describe('a second ask after Dave tapped (step 2, item 1: the lost tap)', () => {
  const SEAT = '45a61c13-7739-4f3e-b80f-55c082105b49';
  const OTHER = '9f8e7d6c-1111-4222-8333-444455556666';
  /** An offer for the row, then Dave's tap with the given label, session and entry. */
  async function offerAndTap({ label, session = SEAT, entry = 'cli' }) {
    const a = await ask();
    const d = await decisions();
    const brief = a.briefOfEvent(row());
    assert.equal(a.writeBriefOffer(brief, { seatSessionId: SEAT }).ok, true);
    if (label !== undefined) assert.equal(d.decisionRecord({ step: 't3-brief', key: brief.file, head: brief.sha256, label, entry, session }).ok, true);
    return { a, d, brief };
  }
  const tapOf = (d, brief) => d.decisionRead({ step: 't3-brief', key: brief.file, head: brief.sha256 });

  it('B1 the Approve tap of the live seat is kept: a second ask refuses and the tap stays for the accept run', async () => {
    const { a, d, brief } = await offerAndTap({ label: 'Approve this brief (Recommended)' });
    const second = a.writeBriefOffer(brief, { seatSessionId: SEAT });
    assert.equal(second.ok, false, 'no new offer while an unused approval stands');
    assert.equal(second.reason, 'already-approved');
    assert.equal(tapOf(d, brief)?.label, 'Approve this brief (Recommended)', 'the tap is still on record');
  });

  it('B2 a "Not yet" tap is replaced: the seat may ask again, and the old tap is gone', async () => {
    const { a, d, brief } = await offerAndTap({ label: 'Not yet' });
    assert.equal(a.writeBriefOffer(brief, { seatSessionId: SEAT }).ok, true);
    assert.equal(tapOf(d, brief), null);
    assert.equal(d.offerList().filter((o) => o.open === true).length, 1);
  });

  it('B3 an Approve tap that the accept run would refuse (another session, or an entry that is not the terminal) is replaced, so a handover can ask again', async () => {
    for (const over of [{ session: OTHER }, { entry: 'sdk-ts' }, { entry: null }]) {
      const { a, d, brief } = await offerAndTap({ label: 'Approve this brief (Recommended)', ...over });
      assert.equal(a.writeBriefOffer(brief, { seatSessionId: SEAT }).ok, true, JSON.stringify(over));
      assert.equal(tapOf(d, brief), null, JSON.stringify(over));
      process.env.CCV3_DECISIONS_FILE = join(dir, `decisions-${Math.random().toString(16).slice(2)}.json`);
    }
  });

  it('B4 an offer that has no tap yet is written again without refusal (the seat lost the question, not a tap)', async () => {
    const { a, brief } = await offerAndTap({});
    assert.equal(a.writeBriefOffer(brief, { seatSessionId: SEAT }).ok, true);
  });
});

describe('the Seat Disposition table', () => {
  it('A10 a stub is empty until something follows the heading, and a stub with no heading counts as empty', async () => {
    const lib = await import(pathToFileURL(join(HERE, 't3-brief-lib.mjs')).href);
    assert.equal(lib.tableState('File: x\n\n## Seat Disposition\n\n\n'), 'empty');
    assert.equal(lib.tableState('File: x\n\n## Seat Disposition\n   \n'), 'empty');
    assert.equal(lib.tableState('File: x\n\n## Seat Disposition\n\n| ID | Verdict |\n| 1 | ACCEPT |\n'), 'filled');
    assert.equal(lib.tableState('File: x\n'), 'empty');
    assert.equal(lib.tableState('## Seat Disposition\nOne line of ruling.'), 'filled');
  });

  it('A11 table scaffolding is not a ruling (CLI minor): a header and a separator, with or without edge pipes, stay empty until a data row follows', async () => {
    const lib = await import(pathToFileURL(join(HERE, 't3-brief-lib.mjs')).href);
    const head = 'File: x\n\n## Seat Disposition\n\n';
    const header = '| ID | Verdict: ACCEPT/DEFER/REJECT/ESCALATE | Action / Reason |';
    for (const sep of ['| --- | --- | --- |', '|---|---|---|', '| :--- | :---: | ---: |', '--- | --- | ---']) {
      assert.equal(lib.tableState(`${head}${header}\n${sep}\n`), 'empty', `header and separator only: ${sep}`);
      assert.equal(lib.tableState(`${head}${header}\n${sep}\n\n`), 'empty', `blank lines after: ${sep}`);
      assert.equal(lib.tableState(`${head}${header}\n${sep}\n| 1 | ACCEPT | Done. |\n`), 'filled', `a data row follows: ${sep}`);
    }
    assert.equal(lib.tableState(`${head}${header}\n`), 'filled', 'a header line with no separator is a line of text: the seat wrote something');
    assert.equal(lib.tableState(`${head}Ruled: accept.\n`), 'filled');
  });

  it('A12 a bare line of dashes is a horizontal rule, not a table separator (step 2, item 6): it never turns the line above it into a header', async () => {
    const lib = await import(pathToFileURL(join(HERE, 't3-brief-lib.mjs')).href);
    const head = 'File: x\n\n## Seat Disposition\n\n';
    assert.equal(lib.tableState(`${head}| 1 | ACCEPT | Done. |\n---\n`), 'filled', 'a ruling row above a rule is a ruling');
    assert.equal(lib.tableState(`${head}Ruled: accept.\n---\n`), 'filled', 'a text line above a rule is a ruling');
    assert.equal(lib.tableState(`${head}---\n`), 'empty', 'a rule alone is no ruling');
    for (const rule of ['----', '***', '___', '- - -', '* * *']) assert.equal(lib.tableState(`${head}${rule}\n`), 'empty', `a rule line is no ruling: ${rule}`);
    assert.equal(lib.tableState(`${head}| ID | Verdict |\n| --- | --- |\n---\n`), 'empty', 'scaffolding and a rule stay empty');
    assert.equal(lib.tableState(`${head}| ID | Verdict |\n| --- | --- |\n| 1 | ACCEPT |\n`), 'filled', 'a pipe separator still works');
  });
});

describe('listPending: legacy rows (step 2, item 7)', () => {
  const legacyRow = (id, file) => row({ id }, { file, sha256: undefined });
  const readers = () => ({ offerOpen: () => false, decisionLabel: () => null, dispositionOf: () => null });
  const adv = (n) => `.claudedocs/adversarial/${n}.md`;

  it('A13 one legacy row per file: the newest legacy event wins; a hashed row of the same file always beats a legacy row, older or newer (aegis: a legacy DM must not hide the tap-gated row)', async () => {
    const a = await ask();
    const events = [
      legacyRow(1, adv('one')), legacyRow(2, adv('one')), legacyRow(3, adv('one')),
      legacyRow(4, adv('two')), row({ id: 5 }, { file: adv('two'), sha256: 'ab12'.repeat(16) }),
      legacyRow(6, adv('three')),
      row({ id: 7 }, { file: adv('four'), sha256: 'cd34'.repeat(16) }), legacyRow(8, adv('four')),
    ];
    const out = a.listPending({ events, ...readers() });
    assert.deepEqual(out.map((r) => [r.id, r.file, r.state]), [[3, adv('one'), 'legacy'], [5, adv('two'), 'ask'], [6, adv('three'), 'legacy'], [7, adv('four'), 'ask']]);
  });
});

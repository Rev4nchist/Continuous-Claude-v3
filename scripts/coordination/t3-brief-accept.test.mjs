/**
 * t3-brief-accept.test -- the seat's accept script for a T3 brief (card t3-guard-send-flow, step 1; design note E3 revision 2, flow step 5 and
 * design counsel T1, T2, T4, T5). The accept script is the ONE writer of the disposition stub and the ONE place where the brief body leaves
 * the file. Real decision store (a temp file) and a real carrier folder (a temp folder); nothing is mocked.
 *
 * How it can fail, one group each (every refusal must write NO file and print NO brief text):
 *   - a tap that is missing, is "Not yet", comes from another session, has a non-terminal or empty entry stamp, or is replayed   -> C2
 *   - the file changed after the offer (one byte), and the old tap still passes                                                 -> C3
 *   - a file outside .claudedocs/adversarial/ (dot-dot, a link out, absolute, a sub folder, another suffix, a missing file)     -> C4
 *   - the good run writes no stub, writes it inside the carrier folder, overwrites an old stub, or does not use the tap up       -> C1, C5
 *   - the stub lacks the file, the sha256, the tap time or the session handle                                                   -> C1
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const accept = () => import(pathToFileURL(join(HERE, 't3-brief-accept.mjs')).href);
const ask = () => import(pathToFileURL(join(HERE, 't3-brief-ask.mjs')).href);
const decisions = () => import(pathToFileURL(join(HERE, '..', 'github', 'lib', 'decisions.mjs')).href);

const SEAT = '45a61c13-7739-4f3e-b80f-55c082105b49';
const OTHER = '9f8e7d6c-1111-4222-8333-444455556666';
const MARK = 'ZQX-BRIEF-BODY-MARK';
const BODY = `Kind: redteam\nTarget: x\nSummary: s\n\n# Body ${MARK}\n`;
const REL = '.claudedocs/adversarial/2026-12-16-brief.md';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

let primary;
let adv;
beforeEach(() => {
  const home = mkdtempSync(join(tmpdir(), 't3-brief-accept-'));
  primary = join(home, 'continuous-claude');
  adv = join(primary, '.claudedocs', 'adversarial');
  mkdirSync(adv, { recursive: true });
  writeFileSync(join(primary, REL), BODY);
  process.env.CCV3_DECISIONS_FILE = join(home, 'decisions.json');
});
afterEach(() => { delete process.env.CCV3_DECISIONS_FILE; rmSync(dirname(primary), { recursive: true, force: true }); });

/** An offer written by the ask script, then a recorded tap with the given label, session and entry. */
async function offerAndTap({ label, session, entry, file = REL, text = BODY } = {}) {
  const a = await ask();
  const d = await decisions();
  const brief = { file, sha256: sha256(text), kind: 'redteam', summary: 's' };
  assert.equal(a.writeBriefOffer(brief).ok, true);
  if (label === undefined) return brief;
  assert.equal(d.decisionRecord({ step: 't3-brief', key: file, head: brief.sha256, label, entry, session }).ok, true);
  return brief;
}
const run = async (over = {}) => (await accept()).acceptBrief({ file: REL, primary, seatSessionId: SEAT, ...over });
const strayFiles = () => { const dir = join(primary, '.claudedocs', 'coordination', 't3-dispositions'); return existsSync(dir) ? readdirSync(dir) : []; };
const noLeak = (r) => assert.ok(!JSON.stringify(r).includes(MARK), 'a refusal never prints brief text');

describe('acceptBrief', () => {
  it('C1 a good tap of the seat session: prints the body, writes one stub outside the carrier folder, uses the tap up', async () => {
    const a = await accept();
    const d = await decisions();
    const brief = await offerAndTap({ label: 'Approve this brief (Recommended)', session: SEAT, entry: 'cli' });
    const r = await run();
    assert.equal(r.ok, true);
    assert.ok(r.body.includes(MARK), 'the body is printed only now');
    assert.equal(r.sha256, brief.sha256);
    const stub = a.dispositionPath(primary, REL, brief.sha256);
    assert.ok(stub.includes(join('.claudedocs', 'coordination', 't3-dispositions')), 'the stub lies outside the carrier folder');
    assert.ok(!stub.includes(join('.claudedocs', 'adversarial')));
    assert.ok(stub.endsWith(`2026-12-16-brief-${brief.sha256.slice(0, 12)}.md`));
    const text = readFileSync(stub, 'utf8');
    for (const part of [REL, brief.sha256, SEAT.slice(0, 8), '## Seat Disposition']) assert.ok(text.includes(part), part);
    assert.match(text, /Tap-At: \d{4}-\d{2}-\d{2}T/);
    assert.equal(d.decisionRead({ step: 't3-brief', key: REL, head: brief.sha256 }), null, 'the tap is used up');
    assert.deepEqual(strayFiles(), [`2026-12-16-brief-${brief.sha256.slice(0, 12)}.md`]);
    assert.equal(readFileSync(join(primary, REL), 'utf8'), BODY, 'the brief file is never changed');
  });

  for (const [name, setup, why] of [
    ['no tap at all', { label: undefined }, 'no-decision'],
    ['a "Not yet" tap', { label: 'Not yet', session: SEAT, entry: 'cli' }, 'label-changed'],
    ['a tap from another session', { label: 'Approve this brief (Recommended)', session: OTHER, entry: 'cli' }, 'slot-changed'],
    ['a tap with a non-terminal entry', { label: 'Approve this brief (Recommended)', session: SEAT, entry: 'sdk-ts' }, 'slot-changed'],
    ['a tap with no entry stamp', { label: 'Approve this brief (Recommended)', session: SEAT, entry: null }, 'slot-changed'],
    ['a tap with no session id', { label: 'Approve this brief (Recommended)', session: undefined, entry: 'cli' }, 'slot-changed'],
  ]) {
    it(`C2 refuses ${name}: zero files, no brief text`, async () => {
      await offerAndTap(setup);
      const r = await run();
      assert.equal(r.ok, false);
      assert.equal(r.reason, why);
      assert.deepEqual(strayFiles(), []);
      noLeak(r);
    });
  }

  it('C2 a replay is refused twice over: the stub blocks it, and with the stub gone the tap itself is used up', async () => {
    const a = await accept();
    const brief = await offerAndTap({ label: 'Approve this brief (Recommended)', session: SEAT, entry: 'cli' });
    assert.equal((await run()).ok, true);
    const again = await run();
    assert.equal(again.ok, false);
    assert.equal(again.reason, 'disposition-exists');
    assert.equal(strayFiles().length, 1);
    noLeak(again);
    rmSync(a.dispositionPath(primary, REL, brief.sha256));
    const third = await run();
    assert.equal(third.ok, false);
    assert.equal(third.reason, 'no-decision', 'the tap was consumed by the first accept');
    assert.deepEqual(strayFiles(), []);
    noLeak(third);
  });

  it('C7 an accept run before the tap does not close the open offer: the later tap still records and then accepts', async () => {
    const d = await decisions();
    const brief = await offerAndTap({});
    const early = await run();
    assert.equal(early.ok, false);
    assert.equal(early.reason, 'no-decision');
    assert.equal(d.offerList().filter((o) => o.open === true).length, 1, 'the offer is still open (decisionUse alone would close it)');
    assert.equal(d.decisionRecord({ step: 't3-brief', key: REL, head: brief.sha256, label: 'Approve this brief (Recommended)', entry: 'cli', session: SEAT }).ok, true, 'the later tap records');
    assert.equal((await run()).ok, true);
  });

  it('C3 a brief that changed by one byte after the offer is refused, and the tap stays for the old bytes', async () => {
    await offerAndTap({ label: 'Approve this brief (Recommended)', session: SEAT, entry: 'cli' });
    writeFileSync(join(primary, REL), `${BODY} `);
    const r = await run();
    assert.equal(r.ok, false);
    assert.deepEqual(strayFiles(), []);
    noLeak(r);
    writeFileSync(join(primary, REL), BODY);
    assert.equal((await run()).ok, true, 'the same bytes again pass: the refusal did not consume the tap');
  });

  it('C4 a file outside the carrier folder is refused before any read: dot-dot, absolute, sub folder, other suffix, a link out, a missing file', async () => {
    writeFileSync(join(dirname(primary), 'outside.md'), BODY);
    mkdirSync(join(adv, 'sub'), { recursive: true });
    writeFileSync(join(adv, 'sub', 'a.md'), BODY);
    writeFileSync(join(adv, 'a.txt'), BODY);
    let linked = true;
    try { symlinkSync(join(dirname(primary), 'outside.md'), join(adv, 'link.md')); } catch { linked = false; }
    const files = ['.claudedocs/adversarial/../../../outside.md', join(dirname(primary), 'outside.md'), '.claudedocs/adversarial/sub/a.md', '.claudedocs/adversarial/a.txt', '.claudedocs/adversarial/missing.md', ...(linked ? ['.claudedocs/adversarial/link.md'] : [])];
    for (const file of files) {
      const r = await run({ file });
      assert.equal(r.ok, false, file);
      assert.deepEqual(strayFiles(), [], file);
      noLeak(r);
    }
  });

  it('C5 an existing stub is never overwritten: the run refuses and the tap stays', async () => {
    const a = await accept();
    const d = await decisions();
    const brief = await offerAndTap({ label: 'Approve this brief (Recommended)', session: SEAT, entry: 'cli' });
    const stub = a.dispositionPath(primary, REL, brief.sha256);
    mkdirSync(dirname(stub), { recursive: true });
    writeFileSync(stub, 'OLD STUB\n');
    const r = await run();
    assert.equal(r.ok, false);
    assert.equal(readFileSync(stub, 'utf8'), 'OLD STUB\n');
    assert.equal(d.decisionRead({ step: 't3-brief', key: REL, head: brief.sha256 }).label, 'Approve this brief (Recommended)', 'the tap is not consumed by a refusal');
  });
});

describe('the shared names', () => {
  it('C6 the step, the labels and the terminal entry are one set in both scripts', async () => {
    const a = await ask();
    const c = await accept();
    assert.equal(c.STEP, 't3-brief');
    assert.equal(c.APPROVE_LABEL, a.APPROVE_LABEL);
    assert.deepEqual(c.TERMINAL_ENTRIES, ['cli']);
  });
});

// Tests for counsel-packet.mjs (card counsel-package): builds the packet file for the T3 counsel session, scans it and records the send.
// Run: node --test scripts/coordination/counsel-packet.test.mjs
// Every row calls buildPacket with injected seams (card reader, scans, clock, folders). No row runs git, a scan binary or a network tool.
//
// How the builder can fail, and the test that catches it (written before the code):
//   a packet name that exists is overwritten                                                                  -> P1
//   a listed-id hit in the prose or the diff still leaves a packet file or a send row                           -> P2
//   a credential or answer-key path in the diff still leaves a packet file                                      -> P3
//   a batch over the size cap is not split per card, or one card over the cap keeps every file in full           -> P4
//   the send row is written before the file, or has no state, packet, cards, heads, lens, depth and bytes        -> P5
//   the packet lacks the answer contract, the result file names, "do not edit", or has the five-field header     -> P6
//   the last output line is not the paste line "/counsel <full path>"                                           -> P7
//   a secret scan hit still leaves a packet file or a send row                                                  -> P8
//   the scans run on the final file name (a failed scan would leave the file) instead of a scratch file          -> P9
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPacket } from './counsel-packet.mjs';

const NOW = new Date('2026-12-15T18:42:00Z'); // 12:42 in Central time
const H = (c) => c.repeat(40);

function rig(over = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-p-'));
  const out = path.join(dir, 'adversarial');
  const sends = path.join(dir, 'state', 'sends.jsonl');
  const cards = {
    alpha: { id: 'alpha', head: H('a'), band: 'MID', files: ['scripts/coordination/a.mjs', 'scripts/coordination/a.test.mjs'], diff: 'diff --git a/a.mjs b/a.mjs\n+const a = 1;\n', nameStatus: 'A\tscripts/coordination/a.mjs', summary: 'Adds a.', evidence: 'RED 1 failed\nGREEN 1 passed' },
    beta: { id: 'beta', head: H('b'), band: 'MID', files: ['scripts/coordination/b.mjs'], diff: 'diff --git a/b.mjs b/b.mjs\n+const b = 2;\n', nameStatus: 'A\tscripts/coordination/b.mjs', summary: 'Adds b.', evidence: 'GREEN ok' },
  };
  const calls = { scanned: [], secret: [] };
  const deps = {
    outDir: out, sendsFile: sends, now: NOW, capBytes: 120 * 1024,
    resolveCard: (id) => cards[id],
    scanListed: (file, { gateOnly }) => { calls.scanned.push({ file, gateOnly, finalExists: existsSync(path.join(out, path.basename(file))) }); return 0; },
    secretScan: (file) => { calls.secret.push({ file, exists: existsSync(file) }); return 0; },
    ...over,
  };
  return { dir, out, sends, cards, calls, deps, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const choice = (ids, extra = {}) => ({ cards: ids, lens: 'Suggested', depth: 'Full diff inline', ...extra });
const packets = (r) => (existsSync(r.out) ? readdirSync(r.out).filter((n) => n.endsWith('-packet.md')) : []);
const sendRows = (r) => (existsSync(r.sends) ? readFileSync(r.sends, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

test('P1: an existing packet name is refused and the old file is not changed', async () => {
  const r = rig();
  try {
    const first = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(first.ok, true, first.error);
    const file = first.files[0];
    const before = readFileSync(file, 'utf8');
    const again = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(again.ok, false);
    assert.match(again.error, /exists/);
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.equal(sendRows(r).length, 1);
  } finally { r.cleanup(); }
});

test('P2: a listed-id hit leaves no packet file and no send row', async () => {
  const r = rig({ scanListed: () => 1 });
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, false);
    assert.match(res.error, /listed/);
    assert.deepEqual(packets(r), []);
    assert.deepEqual(sendRows(r), []);
  } finally { r.cleanup(); }
});

test('P3: a credential or answer-key path in the files stops the build', async () => {
  for (const bad of ['.env', 'apps/x/.env.local', '.ssh/config', 'scripts/eval/review-eval/gold/a.json', 'config/credentials.json']) {
    const r = rig();
    try {
      r.cards.alpha.files = ['scripts/coordination/a.mjs', bad];
      const res = await buildPacket(choice(['alpha']), r.deps);
      assert.equal(res.ok, false, bad);
      assert.match(res.error, /path/);
      assert.deepEqual(packets(r), [], bad);
      assert.deepEqual(sendRows(r), [], bad);
    } finally { r.cleanup(); }
  }
});

test('P4: over the cap the batch splits per card; one card over the cap keeps risk files in full only', async () => {
  const big = 'x'.repeat(70 * 1024);
  const r = rig({ capBytes: 100 * 1024 });
  try {
    r.cards.alpha.diff = `diff --git a/a.mjs b/a.mjs\n+${big}\n`;
    r.cards.beta.diff = `diff --git a/b.mjs b/b.mjs\n+${big}\n`;
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.files.length, 2);
  } finally { r.cleanup(); }
  const one = rig({ capBytes: 20 * 1024 });
  try {
    one.cards.alpha.files = ['scripts/coordination/guard.mjs', 'docs/readme.md'];
    one.cards.alpha.diff = `diff --git a/scripts/coordination/guard.mjs b/scripts/coordination/guard.mjs\n+${'y'.repeat(30 * 1024)}\n` + 'diff --git a/docs/readme.md b/docs/readme.md\n+SMALLDOC\n';
    one.cards.alpha.riskFiles = ['scripts/coordination/guard.mjs'];
    const res = await buildPacket(choice(['alpha']), one.deps);
    assert.equal(res.ok, true, res.error);
    const text = readFileSync(res.files[0], 'utf8');
    assert.match(text, /docs\/readme\.md/);
    assert.doesNotMatch(text, /SMALLDOC/);
  } finally { one.cleanup(); }
});

test('P5: the send row is written after the file and holds the record fields', async () => {
  const r = rig();
  try {
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, true, res.error);
    const rows = sendRows(r);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.state, 'prepared');
    assert.equal(row.at, NOW.toISOString());
    assert.deepEqual(row.cards, ['alpha', 'beta']);
    assert.deepEqual(row.heads, { alpha: H('a'), beta: H('b') });
    assert.equal(row.lens, 'Suggested');
    assert.equal(row.depth, 'Full diff inline');
    assert.equal(row.packet, path.basename(res.files[0]));
    assert.ok(row.bytes > 0);
    assert.ok(existsSync(res.files[0]));
  } finally { r.cleanup(); }
});

test('P6: the packet holds the contract, the result names and the diff, and no five-field header', async () => {
  const r = rig();
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    const text = readFileSync(res.files[0], 'utf8');
    const first = text.split('\n')[0];
    assert.match(first, /^# /);
    assert.doesNotMatch(first, /\|/);
    assert.match(text, /do not edit/i);
    for (const w of ['GO with follow-up', 'HOLD', 'TIGER', 'PAPER TIGER', 'ELEPHANT', 'Dave-Reviewed: pending', 'Summary line', 'Known and accepted', 'Work in progress']) assert.ok(text.includes(w), w);
    assert.ok(text.includes('+const a = 1;'));
    assert.ok(text.lastIndexOf('+const a = 1;') > text.indexOf('Answer contract'), 'the diff comes after the contract');
    assert.match(path.basename(res.files[0]), /^2026-12-15-counsel-1242-alpha-packet\.md$/);
  } finally { r.cleanup(); }
});

test('P6b (counsel T7): the header instruction puts Dave-Reviewed: pending on its own line, never at the end of line 1', async () => {
  const r = rig();
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    const text = readFileSync(res.files[0], 'utf8');
    assert.doesNotMatch(text, /Line 1 of the result brief[^\n]*ends with/);
    assert.match(text, /header block[^\n]*Dave-Reviewed: pending[^\n]*own line/);
  } finally { r.cleanup(); }
});

test('P6c (counsel round 2 T2): the return command is the relative sender path with no summary file, and it says to stop for Dave', async () => {
  const r = rig();
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    const text = readFileSync(res.files[0], 'utf8');
    assert.match(text, /node scripts\/coordination\/t3-to-seat\.mjs --kind \w+ --file /);
    assert.doesNotMatch(text, /C:\/Users\//);
    assert.doesNotMatch(text, /--summary-file/);
    assert.doesNotMatch(text, /-summary\.md/);
    assert.match(text, /send to seat/i);
  } finally { r.cleanup(); }
});

test('P7: the last output line is the paste line with the full path', async () => {
  const r = rig();
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    const last = res.pasteLines[res.pasteLines.length - 1];
    assert.equal(last, `/counsel ${res.files[0].replaceAll('\\', '/')}`);
  } finally { r.cleanup(); }
});

test('P8: a secret scan hit leaves no packet file and no send row', async () => {
  const r = rig({ secretScan: () => 1 });
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, false);
    assert.match(res.error, /secret/);
    assert.deepEqual(packets(r), []);
    assert.deepEqual(sendRows(r), []);
  } finally { r.cleanup(); }
});

test('P9: both scans run on a scratch file, before the final file exists', async () => {
  const r = rig();
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.ok(r.calls.scanned.length >= 2, 'strict on the prose and gate-only on the diff');
    assert.ok(r.calls.scanned.some((c) => c.gateOnly) && r.calls.scanned.some((c) => !c.gateOnly));
    assert.ok(r.calls.scanned.every((c) => !c.finalExists));
    assert.ok(r.calls.secret.every((c) => !c.file.endsWith('-packet.md') && c.exists));
  } finally { r.cleanup(); }
});

// ---------- rows added after CLI run 1 on c10a6a9e (findings 2, 3, 4) ----------
// P10: a "Suggested" lens must follow the files of each card; the resolver sets no lens. Breaks when buildPacket keeps "Code and tests" for every card.
// P11: a card already merged into fork/main must still give its files and its diff, also when its branch ref is gone. Breaks when the resolver diffs the branch head against fork/main.
// P12: a failed send-record write must remove the packet files this call made, so a retry is not blocked by its own names.
test('P10: the Suggested lens follows the files: a guard card gets Red team, a plan card gets the plan kind', async () => {
  const r = rig();
  try {
    r.cards.alpha.files = ['.claude/hooks/src/t3-advisory-guard.ts'];
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, true, res.error);
    const text = readFileSync(res.files[0], 'utf8');
    assert.match(text, /Lens: Red team\. Return kind: redteam/);
  } finally { r.cleanup(); }
  const p = rig();
  try {
    p.cards.alpha.files = ['apps/agentic-os/drizzle/0007_x.sql'];
    const res = await buildPacket(choice(['alpha']), p.deps);
    assert.equal(res.ok, true, res.error);
    assert.match(readFileSync(res.files[0], 'utf8'), /Lens: Architecture and plan\. Return kind: plan/);
  } finally { p.cleanup(); }
});

test('P11: a card merged into fork/main still gives its files and diff, with no branch ref', async () => {
  const { execFileSync } = await import('node:child_process');
  const { resolveCardIn } = await import('./counsel-packet.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-git-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
  try {
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'base.txt'), 'base\n');
    git('add', '.'); git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'card/zed');
    writeFileSync(path.join(dir, 'zed.mjs'), 'export const zed = 1;\n');
    git('add', '.'); git('commit', '-q', '-m', 'zed work');
    git('checkout', '-q', 'main');
    git('merge', '--no-ff', '-q', 'card/zed', '-m', 'Merge pull request #5 from Rev4nchist/card/zed');
    git('branch', '-D', 'card/zed');
    git('update-ref', 'refs/remotes/fork/main', 'main');
    const card = resolveCardIn(dir, 'zed');
    assert.ok(card, 'the card is found through its merge commit');
    assert.deepEqual(card.files, ['zed.mjs']);
    assert.match(card.diff, /export const zed = 1;/);
    assert.match(card.head, /^[0-9a-f]{40}$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P12: a failed send-record write removes the packet files of this call', async () => {
  const r = rig();
  try {
    mkdirSync(r.sends, { recursive: true }); // the record path is a folder: the append fails
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, false);
    assert.deepEqual(packets(r), []);
    const again = rig({ outDir: r.out, sendsFile: path.join(r.dir, 'ok', 'sends.jsonl') });
    const retry = await buildPacket(choice(['alpha']), again.deps);
    assert.equal(retry.ok, true, retry.error);
  } finally { r.cleanup(); }
});

// ---------- rows added after CLI run 2 on c5334cf6 ----------
// P13 (finding 1, major): nothing wrote the "sent" row; the skill told the model to hand-write JSON. markSent must turn the newest prepared row into a sent row, and the collector must then drop its heads.
// P14 (finding 2): the label said CST all year. In July Chicago is on CDT.
// P15 (finding 4): one packet tells the reviewer one return kind; a batch of a guard card and a plan card must split by kind.
// P16 (finding 5): an unknown lens or a card id with a path part is refused before any card is read.
// P2b (finding 6): a listed-id hit in the diff alone must stop the build.
test('P13: markSent writes a sent row from the newest prepared row, and the collector then drops the head', async () => {
  const { markSent } = await import('./counsel-packet.mjs');
  const { rankCards, readSends } = await import('./counsel-candidates.mjs');
  const r = rig();
  try {
    assert.equal(markSent(r.sends, new Date('2026-12-15T19:00:00Z')).ok, false, 'no prepared row yet');
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, true, res.error);
    const done = markSent(r.sends, new Date('2026-12-15T19:00:00Z'));
    assert.equal(done.ok, true, done.error);
    const rows = sendRows(r);
    const last = rows[rows.length - 1];
    assert.equal(last.state, 'sent');
    assert.equal(last.at, NOW.toISOString(), 'the sent row keeps the build time, so cards pushed after the build stay candidates');
    assert.equal(last.sentAt, '2026-12-15T19:00:00.000Z');
    assert.deepEqual(last.heads, { alpha: H('a') });
    assert.equal(last.packet, path.basename(res.files[0]));
    assert.deepEqual(rankCards([r.cards.alpha, r.cards.beta], { sends: readSends(r.sends) }).map((c) => c.id), ['beta']);
    assert.equal(markSent(r.sends, new Date('2026-12-15T19:05:00Z')).ok, false, 'nothing left to mark');
  } finally { r.cleanup(); }
});

test('P14: the time label uses the Chicago zone name of the day, CDT in July', async () => {
  const r = rig({ now: new Date('2026-07-15T18:42:00Z') });
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, true, res.error);
    const text = readFileSync(res.files[0], 'utf8');
    assert.match(text, /on 2026-07-15 13:42 CDT\./);
    assert.doesNotMatch(text, /CST/);
  } finally { r.cleanup(); }
});

test('P15: a Suggested batch of a guard card and a plan card splits into one packet per return kind', async () => {
  const r = rig();
  try {
    r.cards.alpha.files = ['.claude/hooks/src/t3-advisory-guard.ts'];
    r.cards.beta.files = ['apps/agentic-os/drizzle/0007_x.sql'];
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.files.length, 2);
    const kinds = res.files.map((f) => /Return kind: (\w+)/.exec(readFileSync(f, 'utf8'))[1]).sort();
    assert.deepEqual(kinds, ['plan', 'redteam']);
  } finally { r.cleanup(); }
});

test('P16: an unknown lens or a card id with a path part is refused', async () => {
  const r = rig();
  try {
    const lens = await buildPacket({ cards: ['alpha'], lens: 'Architecture plan', depth: 'Full diff inline' }, r.deps);
    assert.equal(lens.ok, false);
    assert.match(lens.error, /lens/);
    for (const id of ['a/../../x', '..', 'a\\b', 'x y']) {
      const res = await buildPacket(choice([id]), r.deps);
      assert.equal(res.ok, false, id);
      assert.match(res.error, /card id/, id);
    }
    assert.deepEqual(packets(r), []);
  } finally { r.cleanup(); }
});

test('P2b: a listed-id hit in the diff alone leaves no packet file and no send row', async () => {
  const r = rig({ scanListed: (f, { gateOnly }) => (gateOnly && f.endsWith('.diff.txt') ? 1 : 0) });
  try {
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, false);
    assert.match(res.error, /diff/);
    assert.deepEqual(packets(r), []);
    assert.deepEqual(sendRows(r), []);
  } finally { r.cleanup(); }
});

// ---------- rows added after the critic pass on 695076d1 ----------
// P17 (finding 2): the option labels of the skill (with "(Recommended)", "Suggested per card") must be accepted as lens and depth.
// P18 (finding 5): an unknown depth is refused, it must not fall through to the full diff.
// P19 (finding 4): --mark-sent can name one packet; the others stay prepared.
// P20 (finding 7): two card ids that make the same slug get two different packet names in one over-cap split.
test('P17: the option labels of the skill are accepted as lens and depth', async () => {
  const r = rig();
  try {
    const res = await buildPacket({ cards: ['alpha'], lens: 'Suggested per card (Recommended)', depth: 'Full diff inline (Recommended)' }, r.deps);
    assert.equal(res.ok, true, res.error);
    const row = sendRows(r)[0];
    assert.equal(row.lens, 'Suggested');
    assert.equal(row.depth, 'Full diff inline');
  } finally { r.cleanup(); }
});

test('P18: an unknown depth is refused and no file is written', async () => {
  const r = rig();
  try {
    const res = await buildPacket({ cards: ['alpha'], lens: 'Suggested', depth: 'Summary and files' }, r.deps);
    assert.equal(res.ok, false);
    assert.match(res.error, /depth/);
    assert.deepEqual(packets(r), []);
  } finally { r.cleanup(); }
});

test('P19: markSent with a packet name marks only that packet', async () => {
  const { markSent } = await import('./counsel-packet.mjs');
  const r = rig();
  try {
    r.cards.alpha.files = ['.claude/hooks/src/t3-advisory-guard.ts'];
    r.cards.beta.files = ['apps/agentic-os/drizzle/0007_x.sql'];
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.files.length, 2);
    const first = path.basename(res.files[0]);
    const done = markSent(r.sends, new Date('2026-12-15T19:00:00Z'), [first]);
    assert.equal(done.ok, true, done.error);
    assert.deepEqual(done.packets, [first]);
    const states = sendRows(r).map((x) => [x.packet, x.state]);
    assert.ok(states.some(([n, s]) => n === first && s === 'sent'));
    assert.ok(states.some(([n, s]) => n !== first && s === 'prepared'));
    assert.equal(markSent(r.sends, new Date('2026-12-15T19:01:00Z'), ['nope-packet.md']).ok, false);
  } finally { r.cleanup(); }
});

test('P20: card ids that make one slug get distinct packet names', async () => {
  const big = 'x'.repeat(70 * 1024);
  const r = rig({ capBytes: 100 * 1024 });
  try {
    r.cards['a.b'] = { ...r.cards.alpha, id: 'a.b', diff: `diff --git a/a.mjs b/a.mjs\n+${big}\n` };
    r.cards.a_b = { ...r.cards.beta, id: 'a_b', diff: `diff --git a/b.mjs b/b.mjs\n+${big}\n` };
    const res = await buildPacket(choice(['a.b', 'a_b']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.equal(new Set(res.files.map((f) => path.basename(f))).size, 2);
  } finally { r.cleanup(); }
});

// ---------- rows added after the first live run (seat finding 13:01): a merged card with a saved test log could not build ----------
// The evidence excerpt copied test timing lines ("duration_ms 569.3764") into the prose; the strict listed-id scan counts the decimal part as a bare long integer.
// P21: the excerpt keeps result lines and drops timing and other numbers. Breaks when the excerpt is the raw tail of the log.
// P22: a packet built from a real-looking test log carries no timing number (this is the live failure; a stub scan, because CI has no listed-id dataset). Breaks when timing lines stay in the prose.
// P23: a card whose own text hits a scan is dropped with a printed line and the others still build. Breaks when one hit stops the whole batch.
// P24: when every card is dropped, nothing is written and the error names each card.
// P25: a hit in the diff of one card drops that card too.
const TIMING_LOG = ['TAP version 13', 'ok 1 - W1: three slow behind runs', '  duration_ms: 95.4629', '# tests 9', '# suites 0', '# pass 9', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0', '# duration_ms 569.3764'].join('\n');

test('P21: the evidence excerpt keeps result lines and drops timing', async () => {
  const { evidenceExcerpt } = await import('./counsel-packet.mjs');
  const out = evidenceExcerpt(TIMING_LOG);
  assert.match(out, /# pass 9/);
  assert.match(out, /# fail 0/);
  assert.doesNotMatch(out, /duration/i);
  assert.doesNotMatch(out, /569|95\.46/);
});

test('P22: no timing number reaches the scanned prose of a real-looking test log', async () => {
  // The real scan-listed needs a dataset that exists only on the seat machine (CI cannot run it), so a stub reads the text the way the strict rule does:
  // a long decimal part or a millisecond value is a hit. The real scan runs in the saved proof, .claudedocs/e2e-counsel-package/26-real-merged-batch-after-cli.txt.
  const { evidenceExcerpt } = await import('./counsel-packet.mjs');
  const r = rig({ scanListed: (f) => (/\d+\.\d{3,}|\d\s*ms\b/i.test(readFileSync(f, 'utf8')) ? 1 : 0) });
  try {
    r.cards.alpha.evidence = evidenceExcerpt(TIMING_LOG);
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, true, res.error);
    const raw = rig({ scanListed: (f) => (/\d+\.\d{3,}|\d\s*ms\b/i.test(readFileSync(f, 'utf8')) ? 1 : 0) });
    try {
      raw.cards.alpha.evidence = TIMING_LOG;
      const bad = await buildPacket(choice(['alpha']), raw.deps);
      assert.equal(bad.ok, false, 'the raw log would be refused: the stub is a real check');
    } finally { raw.cleanup(); }
  } finally { r.cleanup(); }
});

const hitOn = (marker) => (file) => (readFileSync(file, 'utf8').includes(marker) ? 1 : 0);

test('P23: a card whose own text hits a scan is dropped with a printed line; the others still build', async () => {
  const r = rig({ scanListed: hitOn('LISTED-MARK') });
  try {
    r.cards.beta.summary = 'Adds b. LISTED-MARK';
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(res.dropped.map((d) => d.id), ['beta']);
    assert.ok(res.pasteLines.some((l) => /^Dropped: beta\b/.test(l)));
    assert.equal(res.pasteLines[res.pasteLines.length - 1].startsWith('/counsel '), true, 'the paste line stays last');
    const text = readFileSync(res.files[0], 'utf8');
    assert.ok(text.includes('### alpha'));
    assert.ok(!text.includes('### beta'));
    assert.deepEqual(sendRows(r)[0].cards, ['alpha']);
  } finally { r.cleanup(); }
});

test('P24: when every card is dropped nothing is written and the error names each card', async () => {
  const r = rig({ scanListed: hitOn('LISTED-MARK') });
  try {
    r.cards.alpha.summary = 'LISTED-MARK';
    r.cards.beta.summary = 'LISTED-MARK';
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, false);
    assert.match(res.error, /alpha/);
    assert.match(res.error, /beta/);
    assert.match(res.error, /listed/);
    assert.deepEqual(packets(r), []);
    assert.deepEqual(sendRows(r), []);
  } finally { r.cleanup(); }
});

test('P25: a hit in the diff of one card drops that card', async () => {
  const r = rig({ scanListed: hitOn('LISTED-MARK') });
  try {
    r.cards.beta.diff = 'diff --git a/b.mjs b/b.mjs\n+LISTED-MARK\n';
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(res.dropped.map((d) => d.id), ['beta']);
    assert.match(res.dropped[0].reason, /diff/);
  } finally { r.cleanup(); }
});

// P26: timing tokens such as "[2113.56ms]" or "4963ms" on a result line must not reach the prose (found on a real merged card, ctx-cycle-failed-unmute).
test('P26: timing tokens on a kept line are removed', async () => {
  const { evidenceExcerpt } = await import('./counsel-packet.mjs');
  const out = evidenceExcerpt(['  ok 5 - level reset passed [2113.56ms]', 'tests failed 0 in 4963ms', '# pass 3'].join('\n'));
  assert.doesNotMatch(out, /\d\s*ms\b/i);
  assert.match(out, /level reset passed/);
  assert.match(out, /# pass 3/);
});

// P27 (found on the real batch: blocklist-job-reviewed): a 40-hex head can hold a digit run that equals a listed id. The strict scan must see a placeholder, the packet must keep the full head.
test('P27: the head is masked for the prose scan and stays in the packet', async () => {
  const head = '1234567890'.repeat(4);
  const r = rig({ scanListed: (f, { gateOnly }) => (!gateOnly && /\d{5,}/.test(readFileSync(f, 'utf8')) ? 1 : 0) }); // strict prose scan only; the head alone goes through the gate scan (P31)
  try {
    r.cards.alpha.head = head;
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.ok(readFileSync(res.files[0], 'utf8').includes(`Head: ${head}`));
  } finally { r.cleanup(); }
});

// ---------- rows added after CodeRabbit CLI run 1 on f045fe3b (2 major findings) ----------
// P28: many passing lines must not push the failure lines and the final counts out of the excerpt. Breaks when the excerpt takes the first twelve kept lines.
// P29: only the card's own head is masked for the scan; any other long hex word (a protected sha in a summary) must reach the scan. Breaks when every hex word is masked.
test('P28: failure lines and counts survive a long run of passing lines', async () => {
  const { evidenceExcerpt } = await import('./counsel-packet.mjs');
  const log = [...Array.from({ length: 14 }, (_, i) => `ok ${i + 1} - row ${i + 1} passed`), 'not ok 15 - broken row', '# tests 15', '# pass 14', '# fail 1'].join('\n');
  const out = evidenceExcerpt(log);
  assert.match(out, /not ok 15 - broken row/);
  assert.match(out, /# fail 1/);
  assert.match(out, /# pass 14/);
  assert.ok(out.split('\n').length <= 12);
});

test('P29: a protected sha in a card summary is not masked and stops that card', async () => {
  const other = '9876543210'.repeat(4);
  const r = rig({ scanListed: (f) => (/\d{5,}/.test(readFileSync(f, 'utf8')) ? 1 : 0) });
  try {
    r.cards.alpha.head = '1234567890'.repeat(4);
    r.cards.alpha.summary = `Mentions the commit ${other} in prose.`;
    const res = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(res.ok, false, 'the other sha reaches the scan, so the card is dropped and no card is left');
    assert.match(res.error, /alpha/);
    assert.deepEqual(packets(r), []);
  } finally { r.cleanup(); }
});

// ---------- card counsel-packet-hardening: the three CodeRabbit CLI run 2 findings on the scan fix (rows P30 to P32) ----------
// P30: a failing test whose NAME holds the word duration keeps its line; only timing values are dropped. Breaks when the filter drops every line with "duration".
// P31: a head that is itself a listed id is found by a gate scan of the head alone, before it is masked. Breaks when the head is masked first and never scanned.
// P32: a hit that sits only in a diff the depth never emits does not drop the card. Breaks when the card scan reads the full diff at every depth.
test('P30: a failing test named with duration keeps its line, timing values go', async () => {
  const { evidenceExcerpt } = await import('./counsel-packet.mjs');
  const out = evidenceExcerpt(['not ok 1 - rejects negative duration', '  duration_ms: 12.3456', '# duration_ms 569.3764', '# fail 1'].join('\n'));
  assert.match(out, /not ok 1 - rejects negative duration/);
  assert.match(out, /# fail 1/);
  assert.doesNotMatch(out, /12\.3456|569\.3764/);
});

test('P31: a head that is a listed id drops the card, found before the head is masked', async () => {
  const r = rig({ scanListed: (f, { gateOnly }) => (gateOnly && readFileSync(f, 'utf8').includes('LISTEDHEAD') ? 1 : 0) });
  try {
    r.cards.alpha.head = `${'a'.repeat(30)}LISTEDHEAD`;
    const res = await buildPacket(choice(['alpha', 'beta']), r.deps);
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(res.dropped.map((d) => d.id), ['alpha']);
    assert.match(res.dropped[0].reason, /head/);
    assert.ok(!readFileSync(res.files[0], 'utf8').includes('LISTEDHEAD'));
  } finally { r.cleanup(); }
});

test('P32: a hit only in a diff the depth never emits does not drop the card', async () => {
  const r = rig({ scanListed: (f) => (readFileSync(f, 'utf8').includes('LISTED-MARK') ? 1 : 0) });
  try {
    r.cards.alpha.diff = 'diff --git a/a.mjs b/a.mjs\n+LISTED-MARK\n';
    const res = await buildPacket({ cards: ['alpha'], lens: 'Suggested', depth: 'Summary and file list' }, r.deps);
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(res.dropped, []);
    assert.ok(!readFileSync(res.files[0], 'utf8').includes('LISTED-MARK'));
  } finally { r.cleanup(); }
});

// ---- Card counsel-packet-newest-go (seat ruling 12-16): the packet takes the head from the newest GO row of the lane, not from fork/card/<lane id>.
// On 12-16 the packet of t3-guard-send-flow was built on 30ecc5e6 (the old tip of fork/card/t3-guard-send-flow) while the newest GO head, 49d004b2, sat on
// card/t3-brief-receiver. How it can fail, one row each:
//   G1  the head is the tip of the lane's own branch while a newer GO row names a head on another fork branch
//   G2  the newest row is chosen by its position in the list, not by its time
//   G3  a newest head that differs from the lane's branch tip gets no NOTE line naming both heads and the branch it was found on
//   G4  a newest GO head that is on no fork branch still builds a packet (or stops with more than one line)
//   G5  a lane with no GO row no longer builds from its branch tip
//   G6  buildPacket drops the stop line or the NOTE line (the builder never sees it)
import { execFileSync as execGit } from 'node:child_process';

/** A scratch repo with fork/main, fork/card/zed (the old tip), fork/card/other (newer work, another branch) and a commit on no fork branch. */
function goRepo() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'counsel-go-'));
  const git = (...a) => execGit('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'base.txt'), 'base\n');
  git('add', '.'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/fork/main', 'main');
  git('checkout', '-q', '-b', 'card/zed');
  writeFileSync(path.join(dir, 'zed.mjs'), 'export const zed = 1;\n');
  git('add', '.'); git('commit', '-q', '-m', 'zed old work');
  const zedTip = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/fork/card/zed', zedTip);
  git('checkout', '-q', '-b', 'card/other', 'main');
  writeFileSync(path.join(dir, 'other.mjs'), 'export const other = 2;\n');
  git('add', '.'); git('commit', '-q', '-m', 'other newer work');
  const otherTip = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/fork/card/other', otherTip);
  git('checkout', '-q', '-b', 'card/lost', 'main');
  writeFileSync(path.join(dir, 'lost.mjs'), 'export const lost = 3;\n');
  git('add', '.'); git('commit', '-q', '-m', 'lost work, never pushed');
  const lostTip = git('rev-parse', 'HEAD');
  return { dir, zedTip, otherTip, lostTip, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('G1 and G2: the newest GO row of the lane wins, by its time and not by its place in the list', async () => {
  const { resolveCardIn } = await import('./counsel-packet.mjs');
  const g = goRepo();
  try {
    const goRows = [
      { lane: 'zed', head: g.otherTip, at: '2026-12-16T13:00:00.000Z' }, // the newest row stands FIRST in the list
      { lane: 'zed', head: g.zedTip, at: '2026-12-16T09:00:00.000Z' },
    ];
    const card = resolveCardIn(g.dir, 'zed', { goRows });
    assert.ok(card && !card.stop, JSON.stringify(card));
    assert.equal(card.head, g.otherTip, 'the head is the newest GO head, not the tip of fork/card/zed');
    assert.deepEqual(card.files, ['other.mjs'], 'the files come from fork/main...newest head');
    assert.match(card.diff, /export const other = 2;/);
  } finally { g.cleanup(); }
});

test('G3: a newest GO head that differs from the lane branch tip builds, with one NOTE line naming both heads and the branch', async () => {
  const { resolveCardIn } = await import('./counsel-packet.mjs');
  const g = goRepo();
  try {
    const card = resolveCardIn(g.dir, 'zed', { goRows: [{ lane: 'zed', head: g.otherTip, at: '2026-12-16T13:00:00.000Z' }] });
    assert.ok(card && !card.stop, JSON.stringify(card));
    assert.match(card.note, /^NOTE: /);
    assert.doesNotMatch(card.note, /\n/, 'one line');
    assert.ok(card.note.includes(g.otherTip) && card.note.includes(g.zedTip), 'both heads are named in full');
    assert.ok(card.note.includes('fork/card/other'), 'the branch the head was found on is named');
    const same = resolveCardIn(g.dir, 'zed', { goRows: [{ lane: 'zed', head: g.zedTip, at: '2026-12-16T13:00:00.000Z' }] });
    assert.equal(same.head, g.zedTip);
    assert.equal(same.note, undefined, 'no NOTE when the newest GO head is the branch tip');
  } finally { g.cleanup(); }
});

test('G4: a newest GO head that is on no fork branch stops with one line that names it', async () => {
  const { resolveCardIn } = await import('./counsel-packet.mjs');
  const g = goRepo();
  try {
    const card = resolveCardIn(g.dir, 'zed', { goRows: [{ lane: 'zed', head: g.lostTip, at: '2026-12-16T13:00:00.000Z' }, { lane: 'zed', head: g.zedTip, at: '2026-12-16T09:00:00.000Z' }] });
    assert.ok(card?.stop, 'a stop, not a packet on an older head');
    assert.doesNotMatch(card.stop, /\n/, 'one line');
    assert.ok(card.stop.includes(g.lostTip));
    assert.match(card.stop, /no fork branch/);
    const unknown = resolveCardIn(g.dir, 'zed', { goRows: [{ lane: 'zed', head: 'f'.repeat(40), at: '2026-12-16T13:00:00.000Z' }] });
    assert.ok(unknown?.stop && /no fork branch|not in this repo/.test(unknown.stop), 'a head the repo does not hold stops too');
  } finally { g.cleanup(); }
});

test('G5: a lane with no GO row still builds from the tip of its own branch', async () => {
  const { resolveCardIn } = await import('./counsel-packet.mjs');
  const g = goRepo();
  try {
    const card = resolveCardIn(g.dir, 'zed', { goRows: [] });
    assert.equal(card.head, g.zedTip);
    assert.equal(card.note, undefined);
    const otherLane = resolveCardIn(g.dir, 'zed', { goRows: [{ lane: 'other', head: g.otherTip, at: '2026-12-16T13:00:00.000Z' }] });
    assert.equal(otherLane.head, g.zedTip, 'a GO row of another lane is not this lane\'s head');
  } finally { g.cleanup(); }
});

test('G6: buildPacket shows the NOTE line, and returns the stop line as its error with no packet file', async () => {
  const r = rig();
  try {
    r.cards.alpha.note = `NOTE: the newest GO head of alpha is ${H('a')}, the tip of fork/card/alpha is ${H('c')}; built on fork/card/other`;
    const ok = await buildPacket(choice(['alpha']), r.deps);
    assert.equal(ok.ok, true, ok.error);
    assert.ok(ok.pasteLines.includes(r.cards.alpha.note), 'the NOTE line is in the output');
    const r2 = rig({ resolveCard: () => ({ stop: `the newest GO head ${H('d')} of beta is on no fork branch: push it first` }) });
    try {
      const stopped = await buildPacket(choice(['beta']), r2.deps);
      assert.equal(stopped.ok, false);
      assert.equal(stopped.error, `the newest GO head ${H('d')} of beta is on no fork branch: push it first`);
      assert.deepEqual(packets(r2), []);
      assert.deepEqual(sendRows(r2), []);
    } finally { r2.cleanup(); }
  } finally { r.cleanup(); }
});

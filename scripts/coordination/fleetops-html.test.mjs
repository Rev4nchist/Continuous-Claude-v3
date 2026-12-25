/**
 * fleetops-html.test -- tests for the FleetOps HTML renderer, the page.md renderer, the display-text gate and the CLI (card coord-fleetops-notion).
 *
 * Every id, title and number here is MADE UP (fixtures/fleetops-mini). The fake id list is passed in or written into a fake root: a digit id
 * "4242" (a short id counts only after #, PR, pull/), a 10-char hex sha with letters, and a string id "PRRC_kwzzzz". No real id list is read.
 *
 * How it can fail, one test each (the source change that breaks it is in the test name):
 *   1. a listed id reaches the html, page.md or their decoded forms (the mask removed, the cut before the mask, or the gate removed)
 *   2. a string id (not a digit, not a sha) passes: maskListed never masks it, so only the refuse stops it
 *   3. an id written as an entity, a JSON escape, a backslash escape or a code span passes the gate (the decode removed)
 *   4. a lane title breaks out of the data block (the < > & U+2028 escape removed)
 *   5. the clock chip or a lease line shows the wrong state (the 90 min or stale rule, the lease rule)
 *   6. the pile subtitle has a wrong sign, or two axis labels collide
 *   7. the CLI leaves a half write, keeps an old output after a failure, or reads a flag without a value
 *   8. page.md misses a part of the layout the skill needs (placeholder, 2 h2, 4 callouts in columns), or holds lane text
 *   9. --check passes a page with a listed id, a missing stamp or no embed
 *  10. the template holds a colour or number that a short id matches
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { countListed, DATASET_REL, EVAL_CONFIG_REL } from './board-mask.mjs';
import { buildView } from './fleetops-view.mjs';
import { createServer } from 'node:http';
import * as H from './fleetops-html.mjs';
import { FILE_IDS, axisTicks, decodeDisplay, embedView, loadFiles, main, mainAsync, pageCore, produce } from './fleetops-html.mjs';

/** Invisible, bidi and compatibility characters as char codes: a source escape can turn into a raw character in this file. */
const LRM = String.fromCharCode(0x200e);
const RLO = String.fromCharCode(0x202e);
const PDF = String.fromCharCode(0x202c);
const FW_HASH_4242 = String.fromCharCode(0xff03, 0xff14, 0xff12, 0xff14, 0xff12);

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, 'fixtures', 'fleetops-mini');
const TEMPLATE = join(HERE, 'fleetops', 'page.template.html');
const CLI = join(HERE, 'fleetops-html.mjs');
const IDS = ['4242', 'abc1234def'];
const STAMP = '2026-11-17T17:30:02.680Z';
const OUTS = ['fleetops.html', 'page.md', 'manifest.json'];

const files = () => loadFiles(FIXTURE);
const withTitle = (title, i = 1) => { const f = files(); f.lanes.rows[i].title = title; return f; };
const tmp = () => mkdtempSync(join(tmpdir(), 'fleetops-html-test-'));
const withTmp = (fn) => { const d = tmp(); try { return fn(d); } finally { rmSync(d, { recursive: true, force: true }); } };
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const quiet = (extra = {}) => { const log = { out: [], err: [] }; return { log, deps: { out: (s) => log.out.push(s), err: (s) => log.err.push(s), ...extra } }; };
const read = (d, n) => readFileSync(join(d, n), 'utf8');

function fakeRoot(dir, commentId) {
  mkdirSync(join(dir, dirname(DATASET_REL)), { recursive: true });
  mkdirSync(join(dir, dirname(EVAL_CONFIG_REL)), { recursive: true });
  const finding = { pr: 4242, round: 'abc1234def', ...(commentId ? { comment_id: commentId } : {}) };
  // A list with no digit comment id is refused as a wrong shape, so one made-up finding always carries one.
  writeFileSync(join(dir, DATASET_REL), JSON.stringify({ prs: [{ pr: 4242 }], findings: [finding, { pr: 4242, comment_id: 1234567890 }] }));
  writeFileSync(join(dir, EVAL_CONFIG_REL), JSON.stringify({}));
  return dir;
}

/** The view JSON of a rendered page: the text of the data block. */
function dataBlock(html) {
  const open = '<script type="application/json" id="fleetops-data">';
  const from = html.indexOf(open) + open.length;
  return html.slice(from, html.indexOf('</script>', from));
}

describe('listed ids', () => {
  it('1a. KEY: no listed id in the html, page.md or their decoded forms, title cut at 60 included (break: mask removed, cut before mask, gate removed)', () => withTmp((d) => {
    const r = cli([FIXTURE, '--out', join(d, 'out'), '--ids-root', fakeRoot(join(d, 'root'))]);
    assert.equal(r.status, 0, r.stderr);
    const html = read(join(d, 'out'), 'fleetops.html');
    const page = read(join(d, 'out'), 'page.md');
    for (const text of [html, page, decodeDisplay(html), decodeDisplay(page), dataBlock(html)]) assert.equal(countListed(text, IDS), 0);
    const view = JSON.parse(dataBlock(html));
    const held = view.wip.rows.find((x) => x.id.startsWith('key-'));
    for (const field of [held.title, held.id, held.goal, held.holder]) assert.ok(field.includes('masked-id'), 'each of title, id, goal, holder is masked');
    assert.ok(JSON.parse(read(join(d, 'out'), 'manifest.json')).masked > 0);
  }));

  it('1b. an unmasked view (buildView with ids=[]) makes the CLI exit 1 and write nothing, an old output is gone (break: the gate removed)', () => withTmp((d) => {
    const out = join(d, 'out');
    mkdirSync(out);
    for (const n of OUTS) writeFileSync(join(out, n), 'old');
    const { log, deps } = quiet({ build: (f) => buildView(f, []) });
    assert.equal(main([FIXTURE, '--out', out, '--ids-root', fakeRoot(join(d, 'root'))], deps), 1);
    assert.deepEqual(readdirSync(out), []);
    assert.match(log.err.join('\n'), /listed id/);
    assert.ok(!log.err.join('\n').includes('4242'));
  }));

  it('2a. a string id (underscore) in a title is masked since PR 647; no output holds it (break: string-id masking removed)', () => {
    const r = produce(withTitle('see PRRC_kwzzzz here'), ['PRRC_kwzzzz']);
    assert.ok(r.masked >= 1);
    for (const t of [r.html, r.page]) assert.ok(!t.includes('PRRC_kwzzzz'));
    assert.equal(produce(withTitle('see PRRC here'), ['PRRC_kwzzzz']).masked, 0);
  });

  it('2b. the CLI masks the same id, exits 0 and prints no id (break: string-id masking removed)', () => withTmp((d) => {
    cpSync(FIXTURE, join(d, 'in'), { recursive: true });
    const lanes = JSON.parse(readFileSync(join(d, 'in', 'lanes.json'), 'utf8'));
    lanes.rows[1].title = 'see PRRC_kwzzzz here';
    writeFileSync(join(d, 'in', 'lanes.json'), JSON.stringify(lanes));
    const r = cli([join(d, 'in'), '--out', join(d, 'out'), '--ids-root', fakeRoot(join(d, 'root'), 'PRRC_kwzzzz')]);
    assert.equal(r.status, 0);
    assert.ok(!readFileSync(join(d, 'out', 'fleetops.html'), 'utf8').includes('PRRC_kwzzzz'));
    assert.ok(!r.stdout.includes('PRRC_kwzzzz') && !r.stderr.includes('PRRC_kwzzzz'));
  }));

  it('3a. an id written as an entity, a JSON escape, a backslash escape or a code span is caught (break: a decode step removed)', () => {
    const cases = ['&#35;4242', '&#x23;4242', '&num;4242', '&amp;#35;4242', '\\u00234242', '\\#4242', 'PR `4242`', 'PR&nbsp;4242', 'PR\u200b 4242', 'PR&NewLine;4242', FW_HASH_4242, `PR 42${LRM}42`];
    for (const c of cases) assert.ok(countListed(decodeDisplay(c), IDS) > 0, `decoded: ${JSON.stringify(c)}`);
    for (const c of ['&#35;4242', '&#x23;4242', '&num;4242', '&amp;#35;4242', '\\u00234242', 'PR `4242`', FW_HASH_4242, `PR 42${LRM}42`]) assert.equal(countListed(c, IDS), 0, `the plain count misses ${JSON.stringify(c)}`);
    for (const c of ['see 4242 alone', STAMP, 'a &amp; b']) assert.equal(countListed(decodeDisplay(c), IDS), 0, `no false hit: ${c}`);
  });

  it('3b. an entity-split id in a title reaches the data as text and the render refuses (break: the gate reads only the raw JSON)', () => {
    for (const t of ['ask &#35;4242 now', 'ask &num;4242 now', 'ask &#x23;4242 now']) assert.throws(() => produce(withTitle(t), IDS), /listed id/, t);
    const ok = produce(withTitle(`ask PR${' '.repeat(7)}4242.md now`), IDS);
    assert.ok(!ok.html.includes('4242') && dataBlock(ok.html).includes('PR masked-id.md'), 'a whitespace-split id is masked after the clean');
  });

  it('3c. a retired string in a title stops the render (break: the forbidden guard removed)', () => {
    for (const t of ['x board_url x', 'x {h} x', 'x claude.ai/artifact/abc x']) assert.throws(() => produce(withTitle(t), IDS), /forbidden/, t);
  });

  /** The message of a refusal, or '' when the render goes through. */
  const refusal = (f, ids = IDS, opts) => { try { produce(f, ids, opts); return ''; } catch (e) { return e.message; } };

  it('3d. a refusal names the field path and never the value (break: the path or the value in the message)', () => {
    const msg = refusal(withTitle('ask &#35;4242 now'));
    assert.match(msg, /listed id/);
    assert.match(msg, /asks\.main\[\d+\]\.title/);
    assert.ok(!msg.includes('4242') && !msg.includes('&#35;'));
    assert.match(refusal(withTitle('x board_url x')), /forbidden string at asks\.main\[\d+\]\.title/);
  });

  it('3e. a project that ends in PR next to an id that starts with a listed number is refused: the page shows them side by side (break: the leaf and pair scan removed)', () => {
    const f = files();
    f.lanes.rows[1].project = 'Review PR';
    f.lanes.rows[1].id = '4242-retry';
    const msg = refusal(f);
    assert.match(msg, /listed id/);
    assert.match(msg, /asks\.main\[\d+\]\.(id|project\+id)/);
    assert.ok(!msg.includes('4242'));
    const leafOnly = files();
    leafOnly.lanes.rows[1].project = 'Review';
    leafOnly.lanes.rows[1].id = '4242-retry-x';
    assert.match(refusal(leafOnly), /asks\.main\[\d+\]\.id/, 'a leaf that starts with a listed number is refused on its own, as #leaf');
    const plain = files();
    plain.lanes.rows[1].project = 'Review';
    plain.lanes.rows[1].id = 'retry-4242';
    assert.equal(refusal(plain), '', 'a number that no context word reaches is not an id');
  });

  it('3f. a bidi control in any field is refused, because the displayed order can differ from the code-point order (break: the bidi refuse removed)', () => {
    const inject = (title) => (f) => { const v = buildView(f, IDS); v.asks.main[0].title = title; return v; };
    const msg = refusal(files(), IDS, { build: inject(`PR ${RLO}2424${PDF}`) });
    assert.match(msg, /bidi control at asks\.main\[0\]\.title/);
    assert.equal(refusal(files(), IDS, { build: inject(`PR 24${LRM}24`) }), '', 'an LRM is only invisible: the decoded text decides');
    assert.match(refusal(files(), IDS, { build: inject('PR &#x202e;2424') }), /bidi control at asks\.main\[0\]\.title/);
  });

  it('3g. an id split by an LRM or written fullwidth is caught by the gate too, in an injected view (break: normalize or the ignorable strip removed from decodeDisplay)', () => {
    const inject = (title) => (f) => { const v = buildView(f, IDS); v.asks.main[0].title = title; return v; };
    assert.match(refusal(files(), IDS, { build: inject(`see PR 42${LRM}42`) }), /listed id/);
    assert.match(refusal(files(), IDS, { build: inject(`see ${FW_HASH_4242}`) }), /listed id/);
    assert.match(refusal(files(), IDS, { build: inject('see &#xFF03;&#xFF14;&#xFF12;&#xFF14;&#xFF12;') }), /listed id/);
  });

  it('3h. an html over 150 KB is refused (break: the size guard removed)', () => {
    const big = (f) => { const v = buildView(f, IDS); v.wip.rows[0].goal = 'word '.repeat(40000); return v; };
    assert.match(refusal(files(), IDS, { build: big }), /over 150000 bytes/);
  });
});

describe('embed view', () => {
  it('12a. the embed holds only what the page renders: no daily rows, spark, bar width, ask dates or unheld titles (break: the pick removed)', () => {
    const ev = embedView(buildView(files(), IDS));
    assert.deepEqual(Object.keys(ev).sort(), ['asks', 'dataFrom', 'exportedAt', 'masked', 'never', 'openCount', 'p0', 'pile', 'projects', 'staleAt', 'staleAtMs', 'wip']);
    assert.deepEqual(Object.keys(ev.p0).sort(), ['cap', 'open', 'unheldCount']);
    assert.equal(ev.p0.unheldCount, 1);
    const text = JSON.stringify(ev);
    for (const gone of ['"daily"', '"spark"', '"width"', '"askedAt"', '"unheld"', '"asked"', '"count":8']) assert.ok(!text.includes(gone), gone);
  });

  it('12b. every key the template reads from D exists in the embed view (break: a pick that drops a rendered field)', () => {
    const tpl = readFileSync(TEMPLATE, 'utf8');
    const ev = embedView(buildView(files(), IDS));
    const reads = new Set([...tpl.matchAll(/\bD\.(\w+)/g)].map((m) => m[1]));
    assert.ok(reads.size >= 10);
    for (const k of reads) assert.ok(k in ev, `D.${k}`);
    for (const [obj, keys] of [['asks', ['total', 'over', 'main', 'folds', 'other', 'blockedNoAsk']], ['never', ['total', 'open', 'old', 'buckets', 'top']], ['wip', ['rows', 'live', 'lapsed']]]) {
      for (const k of keys) assert.ok(k in ev[obj], `${obj}.${k}`);
    }
    const row = ev.wip.rows[0];
    for (const k of ['title', 'id', 'project', 'goal', 'holder', 'state', 'lapsed', 'leaseAt', 'lapsedOn', 'lapsedDays']) assert.ok(k in row, `wip row ${k}`);
    const ask = ev.asks.main[0];
    for (const k of ['title', 'id', 'project', 'band', 'state', 'p0', 'age']) assert.ok(k in ask, `ask row ${k}`);
  });
});

describe('loadFiles', () => {
  it('7d. exportedAt must be a non-empty string in every file: all missing, or all empty, is refused (break: the type check removed)', () => withTmp((d) => {
    cpSync(FIXTURE, join(d, 'in'), { recursive: true });
    const setAll = (value) => {
      for (const k of FILE_IDS) {
        const f = JSON.parse(readFileSync(join(d, 'in', `${k}.json`), 'utf8'));
        if (value === undefined) delete f.exportedAt; else f.exportedAt = value;
        writeFileSync(join(d, 'in', `${k}.json`), JSON.stringify(f));
      }
    };
    setAll(undefined);
    assert.throws(() => loadFiles(join(d, 'in')), /exportedAt/);
    setAll('');
    assert.throws(() => loadFiles(join(d, 'in')), /exportedAt/);
    setAll(20261117);
    assert.throws(() => loadFiles(join(d, 'in')), /exportedAt/);
    setAll(STAMP);
    assert.equal(loadFiles(join(d, 'in')).meta.exportedAt, STAMP);
  }));
});

describe('--verify-upload', () => {
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const html = Buffer.from('<!doctype html><title>x</title>');

  function serve(body, status = 200) {
    const server = createServer((req, res) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(body); });
    return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({
      url: `http://127.0.0.1:${server.address().port}/signed`, close: () => new Promise((done) => { server.close(done); server.closeAllConnections?.(); }),
    })));
  }
  const manifestFile = (d) => { const p = join(d, 'manifest.json'); writeFileSync(p, JSON.stringify({ sha256Html: sha(html) })); return p; };
  const verify = async (url, extra = []) => {
    const d = tmp();
    try {
      const { log, deps } = quiet();
      const code = await mainAsync(['--verify-upload', url, '--manifest', manifestFile(d), ...extra], deps);
      return { code, out: log.out.join('').trim(), err: log.err.join('\n') };
    } finally { rmSync(d, { recursive: true, force: true }); }
  };

  it('11a. the bytes of the url match the manifest: exit 0 and the byte count (break: the compare or the exit code)', async () => {
    const srv = await serve(html);
    try {
      const r = await verify(srv.url);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out, `verify-upload: sha ok, bytes ${html.length}`);
    } finally { await srv.close(); }
  });

  it('11a2. @file: the url is read from the file, the file is deleted, and the match holds (break: @ not read, or the file kept)', async () => {
    const srv = await serve(html);
    const d = mkdtempSync(join(tmpdir(), 'fleetops-url-'));
    try {
      const urlFile = join(d, 'url.txt');
      writeFileSync(urlFile, `${srv.url}\n`);
      const r = await verify(`@${urlFile}`);
      assert.equal(r.code, 0);
      assert.equal(r.out, `verify-upload: sha ok, bytes ${html.length}`);
      assert.equal(existsSync(urlFile), false);
    } finally { rmSync(d, { recursive: true, force: true }); await srv.close(); }
  });

  it('11a3. @file that is missing or holds no http url: exit 1, no sha line (break: a bad url file passes)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'fleetops-url-'));
    try {
      const bad = join(d, 'bad.txt');
      writeFileSync(bad, 'not a url');
      for (const arg of [`@${join(d, 'missing.txt')}`, `@${bad}`]) {
        const r = await verify(arg);
        assert.equal(r.code, 1, arg);
        assert.ok(!r.out.includes('sha ok'), arg);
      }
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  it('11b. other bytes are a MISMATCH, exit 1 (break: a mismatch passes)', async () => {
    const other = Buffer.from('<!doctype html><title>y</title>!');
    const srv = await serve(other);
    try {
      const r = await verify(srv.url);
      assert.equal(r.code, 1);
      assert.equal(r.out, `verify-upload: MISMATCH, bytes ${other.length}`);
    } finally { await srv.close(); }
  });

  it('11c. a non-200 answer, an unreachable url and a bad argument are exit 1 with no sha ok line (break: a status or usage check removed)', async () => {
    const srv = await serve('gone', 404);
    try {
      const r = await verify(srv.url);
      assert.equal(r.code, 1);
      assert.match(r.err, /http 404/);
      assert.ok(!r.out.includes('sha ok'));
    } finally { await srv.close(); }
    const dead = await verify('http://127.0.0.1:1/none');
    assert.equal(dead.code, 1);
    assert.ok(!dead.out.includes('sha ok'));
    const { log, deps } = quiet();
    for (const argv of [['--verify-upload', 'ftp://x/y', '--manifest', 'm.json'], ['--verify-upload', 'http://127.0.0.1:1/x'], ['--manifest', 'm.json'], ['--verify-upload', 'http://127.0.0.1:1/x', '--manifest', 'm.json', '--out', 'o']]) {
      assert.equal(await mainAsync(argv, deps), 1, JSON.stringify(argv));
    }
    assert.ok(log.err.every((l) => /usage/.test(l)));
    assert.equal(log.out.length, 0);
  });

  it('11d. a manifest with no sha is refused, not matched against undefined (break: the manifest shape check)', async () => {
    const srv = await serve(html);
    const d = tmp();
    try {
      writeFileSync(join(d, 'm.json'), JSON.stringify({ htmlBytes: 5 }));
      const { log, deps } = quiet();
      assert.equal(await mainAsync(['--verify-upload', srv.url, '--manifest', join(d, 'm.json')], deps), 1);
      assert.ok(!log.out.join('').includes('sha ok'));
    } finally { rmSync(d, { recursive: true, force: true }); await srv.close(); }
  });
});

describe('data block', () => {
  it('4. a title cannot break out of the data block, and U+2028 stays escaped (break: the < > & U+2028 escape removed)', () => {
    const title = 'a </script><script>x=1</script> &amp; <i> c\u2028d\u2029e';
    const { html } = produce(withTitle(title), IDS);
    const tpl = readFileSync(TEMPLATE, 'utf8');
    assert.equal(html.split('</script').length, tpl.split('</script').length, 'no new script close');
    const block = dataBlock(html);
    assert.ok(!/[<>&\u2028\u2029]/.test(block), 'no raw < > & U+2028 U+2029 in the block');
    const view = JSON.parse(block);
    assert.equal(view.asks.main.find((r) => r.id === 'timed-reminders').title, title.replace(/\s+/g, ' '));
  });

  it('4b. the html is one file under 150 KB with the data in it and no network url (break: a link or an asset added)', () => {
    const { html } = produce(files(), IDS);
    assert.ok(Buffer.byteLength(html) < 150000);
    assert.equal(html.split('id="fleetops-data"').length, 2);
    assert.ok(!/\b(src|href)\s*=\s*["']?https?:/i.test(html) && !/@import|url\(\s*["']?https?:/i.test(html));
  });
});

describe('page clock and lease rows (the real page code, loaded from the template)', () => {
  const core = pageCore();
  const exp = Date.parse(STAMP);
  const staleAt = exp + 36 * 3600000;
  const state = (now) => { const s = core.clockState(now, exp, staleAt); return `${s.kind}|${core.clockText(s, 'Wed 18 Nov, 23:30 CST')}`; };

  it('5a. snapshot under 90 min, behind from 90 min, stale after the stale time (break: a threshold or the comparison)', () => {
    assert.equal(state(exp + 30 * 60000), 'snapshot|Snapshot, 30 min old');
    assert.equal(state(exp + 90 * 60000 - 1), 'snapshot|Snapshot, 90 min old');
    assert.equal(state(exp + 90 * 60000), 'behind|Behind, 2 h old');
    assert.equal(state(exp + 10 * 3600000), 'behind|Behind, 10 h old');
    assert.equal(state(staleAt), 'behind|Behind, 36 h old');
    assert.equal(state(staleAt + 1), 'stale|Stale since Wed 18 Nov, 23:30 CST');
    assert.equal(state(exp - 5000), 'snapshot|Snapshot, 0 min old', 'a clock before the export is age 0');
    assert.equal(String(core.clockState(exp + 9e9, exp, null).kind), 'behind', 'no stale time: never stale');
  });

  it('5b. a lease is held, ended since export, or lapsed (break: the lease rule)', () => {
    const row = { lapsed: false, leaseAt: '2026-11-18T01:00:00.000Z', lapsedOn: '' };
    const at = (now, r = row) => `${core.leaseState(now, r).kind}|${core.leaseState(now, r).text}`;
    assert.equal(at(exp + 30 * 60000), 'held|held to 19:00 at export');
    assert.equal(at(Date.parse(row.leaseAt) + 60000), 'ended|ended since export');
    assert.equal(at(exp, { lapsed: true, lapsedOn: '12 Nov', leaseAt: '2026-11-12T20:00:00.000Z' }), 'lapsed|Lapsed 12 Nov');
    assert.equal(at(exp, { lapsed: false, leaseAt: '' }), 'none|No lease time');
  });

  it('6a. the pile subtitle: sign, days and the peak (break: sign or text)', () => {
    assert.equal(core.pileSubtitle({ change: 45, span: 7, sincePeak: -5 }), '+45 in 7 d, -5 since the peak');
    assert.equal(core.pileSubtitle({ change: 26, span: 7, sincePeak: 0 }), '+26 in 7 d, at the peak');
    assert.equal(core.pileSubtitle({ change: -3, span: 6, sincePeak: -9 }), '-3 in 6 d, -9 since the peak');
  });

  it('6b. x-axis labels keep a gap, include the first and the last day, at every width (break: label spacing)', () => {
    for (let count = 2; count <= 14; count += 1) {
      for (let width = 100; width <= 900; width += 20) {
        const t = axisTicks(count, width, 56);
        assert.equal(t[0], 0);
        assert.equal(t[t.length - 1], count - 1);
        const px = width / (count - 1);
        for (let i = 1; i < t.length; i += 1) assert.ok((t[i] - t[i - 1]) * px >= 56 - 1e-9, `count ${count} width ${width}: ${t}`);
      }
    }
    assert.deepEqual(axisTicks(8, 226, 56).length, 4);
  });
});

describe('CLI', () => {
  it('7a. a good run writes 3 files and no temp file; the manifest is true (break: a write before the check, or a wrong hash or size)', () => withTmp((d) => {
    const r = cli([FIXTURE, '--out', join(d, 'out'), '--ids-root', fakeRoot(join(d, 'root'))]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(join(d, 'out')).sort(), [...OUTS].sort());
    const html = read(join(d, 'out'), 'fleetops.html');
    const page = read(join(d, 'out'), 'page.md');
    const m = JSON.parse(read(join(d, 'out'), 'manifest.json'));
    assert.deepEqual(Object.keys(m).sort(), ['exportedAt', 'htmlBytes', 'masked', 'pageBytes', 'sha256Html', 'sha256Page']);
    assert.deepEqual([m.exportedAt, m.htmlBytes, m.pageBytes], [STAMP, Buffer.byteLength(html), Buffer.byteLength(page)]);
    assert.equal(m.sha256Html, createHash('sha256').update(html).digest('hex'));
    assert.equal(m.sha256Page, createHash('sha256').update(page).digest('hex'));
    assert.ok(m.masked > 0 && /masked \d+ listed id\(s\)/.test(r.stderr) && r.stderr.includes('listed ids left 0'));
  }));

  it('7b. any failure leaves none of the 3 outputs, also an old set; a missing id list, a mixed export (break: delete-first removed, write order)', () => withTmp((d) => {
    const out = join(d, 'out');
    const seed = () => { mkdirSync(out, { recursive: true }); for (const n of OUTS) writeFileSync(join(out, n), 'old'); };
    seed();
    const noList = cli([FIXTURE, '--out', out, '--ids-root', join(d, 'no-root')]);
    assert.equal(noList.status, 1);
    assert.deepEqual(readdirSync(out), []);
    cpSync(FIXTURE, join(d, 'in'), { recursive: true });
    const tiles = JSON.parse(readFileSync(join(d, 'in', 'tiles.json'), 'utf8'));
    tiles.exportedAt = '2026-11-16T00:00:00.000Z';
    writeFileSync(join(d, 'in', 'tiles.json'), JSON.stringify(tiles));
    seed();
    const mixed = cli([join(d, 'in'), '--out', out, '--ids-root', fakeRoot(join(d, 'root'))]);
    assert.equal(mixed.status, 1);
    assert.match(mixed.stderr, /another export/);
    assert.deepEqual(readdirSync(out), []);
  }));

  it('7c. a flag with no value is a usage error, exit 1, and nothing is created (break: the value check)', () => withTmp((d) => {
    const root = fakeRoot(join(d, 'root'));
    for (const args of [[FIXTURE, '--out'], [FIXTURE, '--out', '--ids-root', root], [FIXTURE, '--out', join(d, 'o'), '--ids-root'], [FIXTURE], ['--out', join(d, 'o')], [FIXTURE, '--bogus', 'x', '--out', join(d, 'o')]]) {
      const r = cli(args);
      assert.equal(r.status, 1, JSON.stringify(args));
      assert.match(r.stderr, /usage/);
    }
    assert.deepEqual(readdirSync(d).sort(), ['root']);
  }));
});

describe('page.md', () => {
  const { page } = produce(files(), IDS);
  const lines = page.split('\n');

  it('8a. one gray callout, one headline, 4 small callouts in columns, the embed placeholder after the board heading, 2 h2 (break: a section removed)', () => {
    assert.ok(page.startsWith('<callout icon="🕒" color="gray_bg">'));
    assert.ok(page.includes('Tue 17 Nov, 11:30 CST') && page.includes('Wed 18 Nov, 23:30 CST') && page.includes(STAMP));
    const cols = page.slice(page.indexOf('<columns>'), page.indexOf('</columns>'));
    assert.equal((cols.match(/<callout /g) ?? []).length, 4);
    assert.equal(lines.filter((l) => /^## /.test(l)).length, 2);
    const heading = lines.indexOf('## 📊 FleetOps live board');
    assert.ok(heading > 0);
    assert.deepEqual(lines.filter((l) => l === '{{FLEETOPS_EMBED}}').length, 1);
    assert.equal(lines.indexOf('{{FLEETOPS_EMBED}}'), heading + 2);
    assert.ok(lines.indexOf('## 📘 How to use and update') > heading);
    assert.equal(page.split('{{').length, 2, 'only one placeholder');
    assert.ok(page.includes('7 lanes wait on you') && page.includes('grew by 26'));
  });

  it('8c. the how-to holds the pointer line to the Agentic OS app, so a refresh keeps it (card hand-page-freeze; break: the line removed)', () => {
    const how = page.slice(page.indexOf('## 📘'));
    assert.ok(how.includes('- **Live view.** For the live view, open the Agentic OS app at http://127.0.0.1:3010. This page does not refresh by itself.'));
  });

  it('8b. the how-to names the phone tap, the frame drag, the refresh phrase and the mask (break: the text removed)', () => {
    const how = page.slice(page.indexOf('## 📘'));
    for (const must of ['file card', 'Drag', 'refresh FleetOps', 'either account', 'by hand', 'masked']) assert.ok(how.includes(must), must);
  });

  it('8c. page.md holds no lane title, id, goal or holder (break: lane text added to the summary)', () => {
    const f = files();
    for (const row of f.lanes.rows) for (const t of [row.title, row.goal, row.holder]) if (t) assert.ok(!page.includes(t), t);
    for (const row of f.lanes.rows) assert.ok(!page.includes(row.id), row.id);
  });
});

describe('--check', () => {
  const { page } = produce(files(), IDS);
  const embed = '<embed source="file-upload://fake-upload" />';
  const good = page.replace('{{FLEETOPS_EMBED}}', embed);
  const run = (text, stamp = STAMP) => withTmp((d) => {
    mkdirSync(join(d, 'sub'));
    writeFileSync(join(d, 'page.txt'), text);
    const { log, deps } = quiet();
    const code = main(['--check', join(d, 'page.txt'), '--stamp', stamp, '--ids-root', fakeRoot(join(d, 'root'))], deps);
    return { code, out: log.out.join(''), err: log.err.join('') };
  });

  it('9a. a good page: listed 0, stamp yes, 1 embed, 2 h2, exit 0 (break: a count wrong)', () => {
    const r = run(good);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), 'check: listed 0, stamp yes, embeds 1, h2 2');
  });

  it('9b. each failure cause exits 1 with its own count (break: a condition dropped from the exit rule)', () => {
    const listed = run(`${good}\nsee PR 4242\n`);
    assert.equal(listed.code, 1);
    assert.equal(listed.out.trim(), 'check: listed 1, stamp yes, embeds 1, h2 2');
    const noStamp = run(good, '2026-01-01T00:00:00.000Z');
    assert.equal(noStamp.code, 1);
    assert.equal(noStamp.out.trim(), 'check: listed 0, stamp no, embeds 1, h2 2');
    const noEmbed = run(page);
    assert.equal(noEmbed.code, 1);
    assert.equal(noEmbed.out.trim(), 'check: listed 0, stamp yes, embeds 0, h2 2');
    const extraH2 = run(`${good}\n## a third heading\n`);
    assert.equal(extraH2.code, 1);
    assert.equal(extraH2.out.trim(), 'check: listed 0, stamp yes, embeds 1, h2 3');
    const oneH2 = run(good.replace('## 📘 How to use and update', 'How to use and update'));
    assert.equal(oneH2.code, 1);
    assert.equal(oneH2.out.trim(), 'check: listed 0, stamp yes, embeds 1, h2 1');
  });

  it('9e. --stamp must be an ISO time: anything else is a usage error and prints no check line (break: the stamp pattern removed)', () => {
    for (const bad of ['yesterday', '2026-11-17', '2026-11-17 17:30:02', '`2026-11-17T17:30:02.680Z`']) {
      const r = run(good, bad);
      assert.equal(r.code, 1, bad);
      assert.match(r.err, /usage/);
      assert.equal(r.out, '');
    }
  });

  it('9c. a Notion read-back is decoded: an entity-split id is counted, a code-span stamp is found, only a line that starts with the tag is an embed (break: the decode or the line rule)', () => {
    assert.equal(run(`${good}\nsee &#35;4242\n`).out.trim(), 'check: listed 1, stamp yes, embeds 1, h2 2');
    assert.equal(run(good.replace(STAMP, `\`${STAMP}\``)).out.trim(), 'check: listed 0, stamp yes, embeds 1, h2 2');
    assert.equal(run(page.replace('{{FLEETOPS_EMBED}}', `see ${embed}`)).out.trim(), 'check: listed 0, stamp yes, embeds 0, h2 2');
    assert.equal(run(page.replace('{{FLEETOPS_EMBED}}', `  ${embed}`)).out.trim(), 'check: listed 0, stamp yes, embeds 0, h2 2', 'the rule is literal: a line that starts with the embed tag');
  });

  it('9d. on the real CLI: the exit code and the one stdout line; a missing file or id list is exit 1 (break: the exit code)', () => withTmp((d) => {
    writeFileSync(join(d, 'p.txt'), good);
    const ok = cli(['--check', join(d, 'p.txt'), '--stamp', STAMP, '--ids-root', fakeRoot(join(d, 'root'))]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), 'check: listed 0, stamp yes, embeds 1, h2 2');
    assert.equal(cli(['--check', join(d, 'none.txt'), '--stamp', STAMP, '--ids-root', join(d, 'root')]).status, 1);
    assert.equal(cli(['--check', join(d, 'p.txt'), '--stamp', STAMP, '--ids-root', join(d, 'no-root')]).status, 1);
    assert.equal(cli(['--check', join(d, 'p.txt'), '--ids-root', join(d, 'root')]).status, 1, 'no --stamp is a usage error');
  }));
});

describe('template', () => {
  it('10. no short id (0 to 9999) is found in the template: no colour or number that the matcher reads as an id (break: a hex colour with #)', () => {
    const tpl = readFileSync(TEMPLATE, 'utf8');
    const ids = Array.from({ length: 10000 }, (_, i) => String(i));
    assert.equal(countListed(tpl, ids), 0);
    assert.equal(countListed(decodeDisplay(tpl), ids), 0);
    assert.equal(tpl.split('__FLEETOPS_DATA__').length, 2, 'one data slot');
  });

  it('10b. the zone name comes from Intl (CST or CDT), never a fixed CST; the clock chip is not a live region (break: a fixed CST or role=status back)', () => {
    const tpl = readFileSync(TEMPLATE, 'utf8');
    assert.ok(!/\bCST\b/.test(tpl), 'no fixed CST in the template');
    assert.ok(!tpl.includes('role="status"'));
    const core = pageCore();
    assert.equal(core.cstZone(Date.parse('2026-07-01T12:00:00Z')), 'CDT');
    assert.equal(core.cstZone(Date.parse('2026-11-17T12:00:00Z')), 'CST');
  });

  it('10c. the page reads no object key from a name in the data: a project or never-started name like __proto__ is a plain key (break: {} back in the template)', () => {
    const tpl = readFileSync(TEMPLATE, 'utf8');
    assert.ok(!/\b(names|neverTop)\s*=\s*\{\}/.test(tpl));
    assert.ok(/neverTop\s*=\s*Object\.create\(null\)/.test(tpl) && /names\s*=\s*Object\.create\(null\)/.test(tpl));
  });
});

/* ---------- live refresh (card coord-fleetops-live-refresh): LF render, publication lock, badge ---------- */

const CR = 13;
const countCr = (buf) => buf.reduce((n, b) => n + (b === CR ? 1 : 0), 0);
const SENTINEL = '<!-- crlf-sentinel-7c1f -->';

/** A CRLF copy of the real template with a sentinel line, so the test does not depend on the checkout line endings. */
function crlfTemplate(dir) {
  const lf = readFileSync(TEMPLATE, 'utf8').replace(/\r\n/g, '\n');
  const p = join(dir, 'crlf.template.html');
  writeFileSync(p, `${SENTINEL}\n${lf}`.replace(/\n/g, '\r\n'));
  return p;
}

describe('R5: the render writes LF only', () => {
  it('R5a. a CRLF template renders with 0 CR bytes and the manifest equals the written file (break: no CRLF normalisation, or a template path that is ignored)', () => withTmp((d) => {
    const tpl = crlfTemplate(d);
    assert.ok(countCr(readFileSync(tpl)) > 600, 'the test template really has CRLF');
    const q = quiet({ template: tpl });
    const code = main([FIXTURE, '--out', join(d, 'out'), '--ids-root', fakeRoot(join(d, 'root'))], q.deps);
    assert.equal(code, 0, q.log.err.join('\n'));
    const html = readFileSync(join(d, 'out', 'fleetops.html'));
    assert.ok(html.includes(SENTINEL), 'the injected template was used');
    assert.equal(countCr(html), 0);
    const m = JSON.parse(read(join(d, 'out'), 'manifest.json'));
    assert.equal(m.htmlBytes, html.length);
    assert.equal(m.sha256Html, createHash('sha256').update(html).digest('hex'));
  }));

  it('R5b. renderHtml with a CRLF template copy has no CR (break: normalisation missing in the renderHtml read)', () => withTmp((d) => {
    const view = embedView(buildView(files(), IDS));
    const html = H.renderHtml(view, JSON.stringify(view), crlfTemplate(d));
    assert.ok(html.includes(SENTINEL));
    assert.equal(html.includes('\r'), false);
  }));
});

describe('D4: the badge is readable', () => {
  it('D4a. .badge uses the act wash with the act ink and an act border, not white on act (break: the old white-on-orange rule)', () => {
    const tpl = readFileSync(TEMPLATE, 'utf8').replace(/\r\n/g, '\n');
    const rule = /\.badge\{([^}]*)\}/.exec(tpl);
    assert.ok(rule, 'a .badge rule exists');
    const decl = rule[1];
    assert.match(decl, /background:var\(--act-wash\)/);
    assert.match(decl, /color:var\(--act-ink\)/);
    assert.match(decl, /border:1px solid var\(--act\)/);
    assert.ok(!/color:white/.test(decl));
  });
});

/* ---- the publication lock ---- */

const MIN = 60_000;
const T0 = Date.parse('2026-11-17T20:00:00.000Z');
const SID_A = 'aaaaaaaa';
const SID_B = 'bbbbbbbb';
const SID_C = 'cccccccc';
const KEY = '2026-11-17T17:30:02.680Z';
const KEY2 = '2026-11-17T18:05:00.000Z';
const lockPath = (d) => join(d, 'publish.lock');
const pubPath = (d) => join(d, 'publish.json');
const json = (d, n) => JSON.parse(readFileSync(join(d, n), 'utf8'));
const lockCli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, LANE_DASH_STATE_DIR: '', ...env } });
const acquireArgs = (d, sid, key = KEY) => ['--lock-acquire', key, '--session', sid, '--dir', d];
const releaseArgs = (d, sid, outcome, extra = []) => ['--lock-release', outcome, '--session', sid, '--dir', d, ...extra];
const staleLockText = (session, ageMs, now = T0) => JSON.stringify({ session, key: KEY, at: new Date(now - ageMs).toISOString() });

describe('lock: acquire and release through the CLI', () => {
  it('L1. acquire writes publish.lock and publish.json state writing with no pid (break: the file names, the fields, a pid back)', () => withTmp((d) => {
    const r = lockCli(acquireArgs(d, SID_A));
    assert.equal(r.status, 0, r.stderr);
    const lock = json(d, 'publish.lock');
    assert.deepEqual([lock.session, lock.key], [SID_A, KEY]);
    assert.ok(!Number.isNaN(Date.parse(lock.at)));
    const pub = json(d, 'publish.json');
    assert.deepEqual(Object.keys(pub).sort(), ['at', 'key', 'session', 'state']);
    assert.deepEqual([pub.state, pub.session, pub.key], ['writing', SID_A, KEY]);
  }));

  it('L2. a second acquire exits 3 with one line that names the holder, and changes nothing (break: no wx create)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    const before = readFileSync(lockPath(d), 'utf8');
    const r = lockCli(acquireArgs(d, SID_B));
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.ok(r.stderr.includes(SID_A));
    assert.ok(!/nothing written/.test(r.stderr));
    assert.equal(readFileSync(lockPath(d), 'utf8'), before);
    assert.equal(json(d, 'publish.json').session, SID_A);
  }));

  it('L3. a release by a session that does not hold the lock exits 3 and changes nothing (break: holder check)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    const snap = [readFileSync(lockPath(d), 'utf8'), readFileSync(pubPath(d), 'utf8')];
    for (const outcome of ['ok', 'failed']) {
      const r = lockCli(releaseArgs(d, SID_B, outcome));
      assert.equal(r.status, 3, r.stderr);
      assert.deepEqual([readFileSync(lockPath(d), 'utf8'), readFileSync(pubPath(d), 'utf8')], snap);
    }
  }));

  it('L3b. a release with no lock at all exits 3 (break: a missing lock counted as held)', () => withTmp((d) => {
    assert.equal(lockCli(releaseArgs(d, SID_A, 'ok')).status, 3);
    assert.equal(existsSync(pubPath(d)), false);
  }));

  it('L4. release ok by the holder removes the lock and leaves publish.json with state ok; a forced acquire takes the lock again (break: the lock left)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    assert.equal(lockCli(releaseArgs(d, SID_A, 'ok')).status, 0);
    assert.deepEqual(readdirSync(d), ['publish.json']);
    assert.equal(json(d, 'publish.json').state, 'ok');
    assert.equal(lockCli([...acquireArgs(d, SID_B), '--force']).status, 0);
  }));

  it('L5. release failed keeps publish.json with state failed, the key and the step, and removes the lock (break: failed state lost)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    const r = lockCli(releaseArgs(d, SID_A, 'failed', ['--step', '7.3']));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(lockPath(d)), false);
    const pub = json(d, 'publish.json');
    assert.deepEqual([pub.state, pub.session, pub.key, String(pub.step)], ['failed', SID_A, KEY, '7.3']);
    assert.ok(!Number.isNaN(Date.parse(pub.at)));
    assert.equal(Object.hasOwn(pub, 'pid'), false);
    assert.equal(lockCli(acquireArgs(d, SID_B, KEY2)).status, 0, 'a failed state does not block a writer of a newer export');
  }));

  it('L5b. release failed with no step writes no step field', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    assert.equal(lockCli(releaseArgs(d, SID_A, 'failed')).status, 0);
    assert.equal(Object.hasOwn(json(d, 'publish.json'), 'step'), false);
  }));

  it('L6. a bad session, key, outcome or step is a usage error (exit 1) and writes nothing (break: a session that becomes a path)', () => withTmp((d) => {
    for (const args of [
      acquireArgs(d, '../evil'), acquireArgs(d, 'abc'), acquireArgs(d, 'AAAAAAAA'), acquireArgs(d, SID_A, ''), acquireArgs(d, SID_A, 'a b'),
      ['--lock-acquire', KEY, '--dir', d], ['--lock-acquire', '--session', SID_A, '--dir', d],
      releaseArgs(d, SID_A, 'maybe'), releaseArgs(d, SID_A, 'failed', ['--step', '../x']), ['--lock-release', 'ok', '--dir', d],
      [...acquireArgs(d, SID_A), '--bogus'], ['--lock-acquire', KEY, '--lock-release', 'ok', '--session', SID_A, '--dir', d],
    ]) {
      const r = lockCli(args);
      assert.equal(r.status, 1, JSON.stringify(args));
      assert.match(r.stderr, /usage/);
    }
    assert.deepEqual(readdirSync(d), []);
  }));

  it('L7. the default dir is LANE_DASH_STATE_DIR (break: a test that writes the real state dir)', () => withTmp((d) => {
    const r = lockCli(['--lock-acquire', KEY, '--session', SID_A], { LANE_DASH_STATE_DIR: d });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(existsSync(lockPath(d)));
  }));
});

describe('lock: the 20 minute rule and the takeover (injected clock)', () => {
  const take = (d, sid, now) => H.lockAcquire({ dir: d, key: KEY, session: sid, now });
  const seed = (d, session, ageMs) => writeFileSync(lockPath(d), staleLockText(session, ageMs));

  it('L8. a lock 19 minutes old is live (exit 3); one 21 minutes old is taken over (break: the age limit or its direction)', () => withTmp((d) => {
    seed(d, SID_A, 19 * MIN);
    const live = take(d, SID_B, T0);
    assert.equal(live.code, 3);
    assert.ok(live.msg.includes(SID_A));
    assert.equal(json(d, 'publish.lock').session, SID_A);
    seed(d, SID_A, 21 * MIN);
    const got = take(d, SID_B, T0);
    assert.equal(got.code, 0, got.msg);
    assert.equal(json(d, 'publish.lock').session, SID_B);
    assert.deepEqual([json(d, 'publish.json').state, json(d, 'publish.json').session], ['writing', SID_B]);
    assert.deepEqual(readdirSync(d).sort(), ['publish.json', 'publish.lock'], 'no taken copy is left');
  }));

  it('L8b. exactly 20 minutes old is still live; a lock dated in the future is live', () => withTmp((d) => {
    seed(d, SID_A, 20 * MIN);
    assert.equal(take(d, SID_B, T0).code, 3);
    seed(d, SID_A, -5 * MIN);
    assert.equal(take(d, SID_B, T0).code, 3);
  }));

  it('L9. two takers that BOTH passed the stale read: A renames first, B gets ENOENT, exactly one holder (break: a plain overwrite of the lock)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    const snapA = H.lockSnapshot(d, T0);
    const snapB = H.lockSnapshot(d, T0);
    assert.equal(snapA.state, 'stale');
    assert.equal(snapB.state, 'stale');
    let b;
    const a = H.lockTake(d, snapA, { key: KEY, session: SID_A, now: T0 }, { afterRename: () => { b = H.lockTake(d, snapB, { key: KEY, session: SID_B, now: T0 }); } });
    assert.equal(b.code, 3, 'B lost the rename');
    assert.equal(a.code, 0, a.msg);
    assert.equal(json(d, 'publish.lock').session, SID_A);
    assert.equal(json(d, 'publish.json').session, SID_A);
    assert.deepEqual(readdirSync(d).sort(), ['publish.json', 'publish.lock']);
  }));

  it('L10. B passed both stale reads, A finishes its takeover, then B renames: B finds a fresh lock, puts it back and exits 3 (break: no content compare after the rename)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    const snapA = H.lockSnapshot(d, T0);
    const snapB = H.lockSnapshot(d, T0);
    const a = H.lockTake(d, snapA, { key: KEY, session: SID_A, now: T0 });
    assert.equal(a.code, 0, a.msg);
    const lockBefore = readFileSync(lockPath(d), 'utf8');
    const b = H.lockTake(d, snapB, { key: KEY, session: SID_B, now: T0 });
    assert.equal(b.code, 3, b.msg);
    assert.equal(readFileSync(lockPath(d), 'utf8'), lockBefore, 'A still holds the same lock');
    assert.equal(json(d, 'publish.json').session, SID_A);
    assert.deepEqual(readdirSync(d).sort(), ['publish.json', 'publish.lock'], 'B left no taken copy');
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'ok' }).code, 0, 'A can still release');
  }));

  it('L11. the lock changes between the two reads: not stale, not taken (break: one read only)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    const snap = H.lockSnapshot(d, T0, { betweenReads: () => seed(d, SID_A, 1 * MIN) });
    assert.notEqual(snap.state, 'stale');
    assert.equal(json(d, 'publish.lock').session, SID_A);
  }));

  it('L12. an empty lock file is live when new and stale when its mtime is over 20 minutes old (break: a crash between create and write blocks for ever, or a half-written lock is taken)', () => withTmp((d) => {
    writeFileSync(lockPath(d), '');
    assert.equal(take(d, SID_B, Date.now()).code, 3);
    const old = new Date(Date.now() - 25 * MIN);
    utimesSync(lockPath(d), old, old);
    assert.equal(take(d, SID_B, Date.now()).code, 0);
    writeFileSync(lockPath(d), 'not json');
    utimesSync(lockPath(d), old, old);
    assert.equal(take(d, SID_C, Date.now()).code, 0);
    assert.equal(json(d, 'publish.lock').session, SID_C);
  }));
});

describe('lock: one refresh an hour (injected clock)', () => {
  const acq = (d, sid, now, force = false) => H.lockAcquire({ dir: d, key: KEY, session: sid, now, force });
  /** A finished refresh at T0: acquire, then release ok. */
  const refreshed = (d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'ok', now: T0 }).code, 0);
  };

  it('H1. release ok leaves publish.json {state ok, session, key, at} and no lock (break: the file deleted, as before)', () => withTmp((d) => {
    refreshed(d);
    assert.equal(existsSync(lockPath(d)), false);
    const pub = json(d, 'publish.json');
    assert.deepEqual(Object.keys(pub).sort(), ['at', 'key', 'lastOkAt', 'session', 'state']);
    assert.deepEqual([pub.state, pub.session, pub.key, pub.at, pub.lastOkAt], ['ok', SID_A, KEY, new Date(T0).toISOString(), new Date(T0).toISOString()]);
  }));

  it('H2. an acquire 59 minutes after an ok refresh exits 4 with one line that gives the time, and changes nothing (break: no hour check)', () => withTmp((d) => {
    refreshed(d);
    const before = readFileSync(pubPath(d), 'utf8');
    const r = acq(d, SID_B, T0 + 59 * MIN);
    assert.equal(r.code, 4);
    assert.match(r.msg, /last refresh at 14:00 CST, under 1 hour ago/);
    assert.ok(!r.msg.includes('\n'));
    assert.equal(existsSync(lockPath(d)), false);
    assert.equal(readFileSync(pubPath(d), 'utf8'), before);
  }));

  it('H3. 61 minutes after an ok refresh the acquire works; exactly 60 minutes works too (break: the limit or its direction)', () => withTmp((d) => {
    refreshed(d);
    assert.equal(acq(d, SID_B, T0 + 60 * MIN).code, 0);
    assert.equal(json(d, 'publish.json').state, 'writing');
    assert.equal(H.lockRelease({ dir: d, session: SID_B, outcome: 'ok', now: T0 + 60 * MIN }).code, 0);
    assert.equal(acq(d, SID_C, T0 + 60 * MIN + 61 * MIN).code, 0);
  }));

  it('H4. force at 1 minute after an ok refresh works (break: force ignored)', () => withTmp((d) => {
    refreshed(d);
    assert.equal(acq(d, SID_B, T0 + 1 * MIN).code, 4);
    assert.equal(acq(d, SID_B, T0 + 1 * MIN, true).code, 0);
    assert.equal(json(d, 'publish.lock').session, SID_B);
  }));

  it('H5. a failed state on another export key does not block an acquire (break: any publish.json blocks)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'failed', step: '7', now: T0 }).code, 0);
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_B, now: T0 + 1 * MIN }).code, 0);
  }));

  it('H6. force does not skip a live lock: a second writer still exits 3 (break: force skips the lock)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(acq(d, SID_B, T0 + 1 * MIN, true).code, 3);
  }));

  it('H7. an ok record with a bad or future time does not block (break: a corrupt record blocks for ever)', () => withTmp((d) => {
    for (const at of ['not a date', new Date(T0 + 5 * 60 * MIN).toISOString()]) {
      writeFileSync(pubPath(d), JSON.stringify({ state: 'ok', session: SID_A, key: KEY, at }));
      assert.equal(acq(d, SID_B, T0).code, 0, at);
      assert.equal(H.lockRelease({ dir: d, session: SID_B, outcome: 'failed', now: T0 }).code, 0);
    }
    writeFileSync(pubPath(d), '{broken');
    assert.equal(acq(d, SID_B, T0).code, 0);
  }));

  it('H8. through the CLI: acquire right after an ok release exits 4 with one stderr line, --force exits 0, and --force with a release is a usage error', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    assert.equal(lockCli(releaseArgs(d, SID_A, 'ok')).status, 0);
    const r = lockCli(acquireArgs(d, SID_B));
    assert.equal(r.status, 4, r.stderr);
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.match(r.stderr, /last refresh at \d\d:\d\d C[SD]T, under 1 hour ago/);
    assert.equal(lockCli([...acquireArgs(d, SID_B), '--force']).status, 0);
    const bad = lockCli([...releaseArgs(d, SID_B, 'ok'), '--force']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /usage/);
  }));
});

describe('critic findings: same-key retry, lastOkAt, recheck, write failure, release finally', () => {
  const acq = (d, sid, now, extra = {}, hooks = {}) => H.lockAcquire({ dir: d, key: KEY, session: sid, now, ...extra }, hooks);
  const iso = (ms) => new Date(ms).toISOString();
  const okRecord = (at) => JSON.stringify({ state: 'ok', session: SID_A, key: KEY, at: iso(at), lastOkAt: iso(at) });

  it('C1. an acquire on the export key that already failed exits 5 with one line, and creates no lock (break: a failed export retried)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'failed', step: '7.3', now: T0 }).code, 0);
    const r = acq(d, SID_B, T0 + 1 * MIN);
    assert.equal(r.code, 5);
    assert.ok(!r.msg.includes('\n'));
    assert.match(r.msg, /failed at 14:00 CST \(step 7\.3\)/);
    assert.equal(existsSync(lockPath(d)), false);
    assert.equal(json(d, 'publish.json').state, 'failed');
  }));

  it('C2. force skips the same-key refusal; another key is not refused (break: force ignored, or any failed state blocks)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'failed', now: T0 }).code, 0);
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_B, now: T0 + 1 * MIN }).code, 0);
    assert.equal(H.lockRelease({ dir: d, session: SID_B, outcome: 'failed', now: T0 + 2 * MIN }).code, 0);
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_C, now: T0 + 3 * MIN }).code, 5);
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_C, now: T0 + 3 * MIN, force: true }).code, 0);
  }));

  it('C3. through the CLI: a same-key acquire after a failed release exits 5 with one stderr line (break: the exit code)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    assert.equal(lockCli(releaseArgs(d, SID_A, 'failed', ['--step', '6.1'])).status, 0);
    const r = lockCli(acquireArgs(d, SID_B));
    assert.equal(r.status, 5, r.stderr);
    assert.equal(r.stderr.trim().split('\n').length, 1);
    assert.match(r.stderr, /step 6\.1/);
  }));

  it('C4. a forced acquire keeps the last ok time: ok at T, forced acquire at T+10 that fails, unforced acquire at T+15 exits 4 (break: lastOkAt dropped by writing or the failed release)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'ok', now: T0 }).code, 0);
    assert.equal(json(d, 'publish.json').lastOkAt, iso(T0));
    assert.equal(acq(d, SID_B, T0 + 10 * MIN, { force: true }).code, 0);
    assert.equal(json(d, 'publish.json').lastOkAt, iso(T0), 'writing carries it');
    assert.equal(H.lockRelease({ dir: d, session: SID_B, outcome: 'failed', step: '7', now: T0 + 12 * MIN }).code, 0);
    assert.equal(json(d, 'publish.json').lastOkAt, iso(T0), 'the failed release carries it');
    const r = H.lockAcquire({ dir: d, key: KEY2, session: SID_C, now: T0 + 15 * MIN });
    assert.equal(r.code, 4);
    assert.match(r.msg, /last refresh at 14:00 CST/);
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_C, now: T0 + 61 * MIN }).code, 0);
  }));

  it('C5. a record with no lastOkAt but state ok still counts (an old publish.json); a failed record with no lastOkAt does not (break: no fallback)', () => withTmp((d) => {
    writeFileSync(pubPath(d), JSON.stringify({ state: 'ok', session: SID_A, key: KEY, at: iso(T0) }));
    assert.equal(acq(d, SID_B, T0 + 5 * MIN).code, 4);
    writeFileSync(pubPath(d), JSON.stringify({ state: 'failed', session: SID_A, key: KEY2, at: iso(T0) }));
    assert.equal(acq(d, SID_B, T0 + 5 * MIN).code, 0);
  }));

  it('C6. a refresh that finished between the first check and the new lock is caught: the new lock is removed and the exit is 4 (break: no second check)', () => withTmp((d) => {
    const r = acq(d, SID_B, T0 + 1 * MIN, {}, { afterNewLock: () => writeFileSync(pubPath(d), okRecord(T0)) });
    assert.equal(r.code, 4);
    assert.equal(existsSync(lockPath(d)), false);
    assert.equal(acq(d, SID_B, T0 + 1 * MIN, { force: true }, { afterNewLock: () => writeFileSync(pubPath(d), okRecord(T0)) }).code, 0, 'force skips the second check too');
  }));

  it('C7. publish.json cannot be written after the lock is created: the lock is removed and the exit is 1 (break: a lock left for 20 minutes)', () => withTmp((d) => {
    const r = acq(d, SID_B, T0, {}, { beforeWriting: () => { throw new Error('disk full'); } });
    assert.equal(r.code, 1);
    assert.ok(!r.msg.includes('\n'));
    assert.equal(existsSync(lockPath(d)), false);
    assert.equal(acq(d, SID_B, T0).code, 0, 'the next acquire is not blocked');
  }));

  it('C8. a release whose publish.json write fails still removes the lock (break: no finally)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    rmSync(pubPath(d));
    mkdirSync(pubPath(d));
    assert.throws(() => H.lockRelease({ dir: d, session: SID_A, outcome: 'ok', now: T0 }));
    assert.equal(existsSync(lockPath(d)), false);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'failed', now: T0 }).code, 3, 'a second release has no lock to release');
  }));
});

describe('critic findings: renameRetry', () => {
  const code = (c) => Object.assign(new Error(c), { code: c });

  it('C9. EPERM, EBUSY and EACCES are retried up to 5 attempts, 50 ms apart, then the error is thrown (break: no retry, or a wrong code set)', () => {
    for (const c of ['EPERM', 'EBUSY', 'EACCES']) {
      let calls = 0;
      const sleeps = [];
      const ops = { rename: () => { calls += 1; if (calls < 3) throw code(c); }, sleep: (ms) => sleeps.push(ms) };
      H.renameRetry('a', 'b', ops);
      assert.equal(calls, 3, c);
      assert.deepEqual(sleeps, [50, 50]);
      calls = 0;
      assert.throws(() => H.renameRetry('a', 'b', { rename: () => { calls += 1; throw code(c); }, sleep: () => {} }), { code: c });
      assert.equal(calls, 5, `${c}: 5 attempts`);
    }
  });

  it('C10. ENOENT and EEXIST are thrown at once, with no retry (break: ENOENT retried, the takeover loser slows down)', () => {
    for (const c of ['ENOENT', 'EEXIST']) {
      let calls = 0;
      assert.throws(() => H.renameRetry('a', 'b', { rename: () => { calls += 1; throw code(c); }, sleep: () => { throw new Error('slept'); } }), { code: c });
      assert.equal(calls, 1);
    }
  });

  it('C11. the default sleep really waits (Atomics.wait), about 50 ms (break: a busy loop or no wait)', () => {
    let calls = 0;
    const t = Date.now();
    H.renameRetry('a', 'b', { rename: () => { calls += 1; if (calls < 2) throw code('EBUSY'); } });
    assert.ok(Date.now() - t >= 40, `waited ${Date.now() - t} ms`);
  });
});

describe('critic findings: the takeover mutex', () => {
  const seed = (d, session, ageMs, now = T0) => writeFileSync(lockPath(d), staleLockText(session, ageMs, now));
  const mutexPath = (d) => join(d, 'publish.takeover');
  const who = (session) => ({ key: KEY, session, now: T0 });
  const mutexText = (session, ageMs) => JSON.stringify({ session, at: new Date(T0 - ageMs).toISOString() });

  it('M1. the mutex is gone after a takeover and after a refused one (break: no finally)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    assert.equal(H.lockTake(d, H.lockSnapshot(d, T0), who(SID_A)).code, 0);
    assert.equal(existsSync(mutexPath(d)), false);
    const snap = { state: 'stale', raw: 'other text', holder: SID_C };
    assert.equal(H.lockTake(d, snap, who(SID_B)).code, 3);
    assert.equal(existsSync(mutexPath(d)), false);
    assert.throws(() => H.lockTake(d, { state: 'stale', raw: readFileSync(lockPath(d), 'utf8'), holder: SID_A }, who(SID_B), { afterMutex: () => { throw new Error('boom'); } }), /boom/);
    assert.equal(existsSync(mutexPath(d)), false, 'also when a step throws');
  }));

  it('M2. a fresh mutex of another taker (5 seconds old) stops the takeover with exit 3 and is left in place (break: the loser deletes the winner mutex)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    writeFileSync(mutexPath(d), mutexText(SID_B, 5_000));
    const lockBefore = readFileSync(lockPath(d), 'utf8');
    const r = H.lockTake(d, H.lockSnapshot(d, T0), who(SID_A));
    assert.equal(r.code, 3);
    assert.equal(readFileSync(mutexPath(d), 'utf8'), mutexText(SID_B, 5_000));
    assert.equal(readFileSync(lockPath(d), 'utf8'), lockBefore);
    assert.deepEqual(readdirSync(d).sort(), ['publish.lock', 'publish.takeover']);
  }));

  it('M3. a mutex over 10 seconds old is stale: the takeover goes on (break: a crashed taker blocks every takeover)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    writeFileSync(mutexPath(d), mutexText(SID_B, 11_000));
    const r = H.lockTake(d, H.lockSnapshot(d, T0), who(SID_A));
    assert.equal(r.code, 0, r.msg);
    assert.equal(json(d, 'publish.lock').session, SID_A);
    assert.equal(existsSync(mutexPath(d)), false);
  }));

  it('M4. the lock is read again while the mutex is held: a lock that changed since the snapshot is not renamed (break: no re-read under the mutex)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    const snap = H.lockSnapshot(d, T0);
    const fresh = staleLockText(SID_B, 1 * MIN);
    const r = H.lockTake(d, snap, who(SID_A), { afterMutex: () => writeFileSync(lockPath(d), fresh) });
    assert.equal(r.code, 3);
    assert.equal(readFileSync(lockPath(d), 'utf8'), fresh);
    assert.deepEqual(readdirSync(d), ['publish.lock']);
  }));

  it('M5. a fresh lock renamed by mistake goes back when the lock path is free (break: the put-back removed)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    const snap = H.lockSnapshot(d, T0);
    const fresh = staleLockText(SID_B, 1 * MIN);
    const r = H.lockTake(d, snap, who(SID_A), { beforeRename: () => writeFileSync(lockPath(d), fresh) });
    assert.equal(r.code, 3);
    assert.equal(readFileSync(lockPath(d), 'utf8'), fresh);
    assert.deepEqual(readdirSync(d), ['publish.lock']);
  }));

  it('M6. a put-back that finds the lock path taken again never deletes the taken copy: it stays, the exit is 3 and the line says conflict (break: rmSync of taken)', () => withTmp((d) => {
    seed(d, SID_C, 30 * MIN);
    const snap = H.lockSnapshot(d, T0);
    const fresh = staleLockText(SID_B, 1 * MIN);
    const newer = staleLockText(SID_C, 0);
    const r = H.lockTake(d, snap, who(SID_A), {
      beforeRename: () => writeFileSync(lockPath(d), fresh),
      afterRename: () => writeFileSync(lockPath(d), newer),
    });
    assert.equal(r.code, 3);
    assert.match(r.msg, /conflict/);
    assert.ok(!r.msg.includes('\n'));
    assert.equal(readFileSync(join(d, `publish.lock.taken.${SID_A}`), 'utf8'), fresh, 'the taken copy is kept');
    assert.equal(readFileSync(lockPath(d), 'utf8'), newer);
    assert.equal(existsSync(mutexPath(d)), false);
  }));
});

describe('critic findings: rekey and touch', () => {
  const acq = (d, sid, now, key = KEY) => H.lockAcquire({ dir: d, key, session: sid, now });
  const iso = (ms) => new Date(ms).toISOString();

  it('K1. rekey by the holder keeps the lock, sets the new key and a new time, and keeps the writing record in step (break: a restart that releases and re-acquires)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    const r = H.lockRekey({ dir: d, session: SID_A, key: KEY2, now: T0 + 5 * MIN });
    assert.equal(r.code, 0, r.msg);
    const lock = json(d, 'publish.lock');
    assert.deepEqual([lock.session, lock.key, lock.at], [SID_A, KEY2, iso(T0 + 5 * MIN)]);
    const pub = json(d, 'publish.json');
    assert.deepEqual([pub.state, pub.session, pub.key], ['writing', SID_A, KEY2]);
    assert.deepEqual(readdirSync(d).sort(), ['publish.json', 'publish.lock']);
    assert.equal(H.lockRelease({ dir: d, session: SID_A, outcome: 'failed', step: '7', now: T0 + 6 * MIN }).code, 0);
    assert.equal(json(d, 'publish.json').key, KEY2, 'a failed release names the new key');
  }));

  it('K2. rekey by another session, or with no lock, exits 3 and changes nothing (break: no holder check)', () => withTmp((d) => {
    assert.equal(H.lockRekey({ dir: d, session: SID_A, key: KEY2, now: T0 }).code, 3);
    assert.equal(acq(d, SID_A, T0).code, 0);
    const snap = [readFileSync(lockPath(d), 'utf8'), readFileSync(pubPath(d), 'utf8')];
    assert.equal(H.lockRekey({ dir: d, session: SID_B, key: KEY2, now: T0 + MIN }).code, 3);
    assert.deepEqual([readFileSync(lockPath(d), 'utf8'), readFileSync(pubPath(d), 'utf8')], snap);
  }));

  it('K3. touch refreshes the time of the lock, so a taker at 25 minutes finds it live; with no touch it is stale (break: touch does nothing)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    assert.equal(H.lockTouch({ dir: d, session: SID_A, now: T0 + 15 * MIN }).code, 0);
    assert.equal(json(d, 'publish.lock').key, KEY);
    assert.equal(json(d, 'publish.lock').at, iso(T0 + 15 * MIN));
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_B, now: T0 + 25 * MIN }).code, 3, 'live after the touch');
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_B, now: T0 + 36 * MIN }).code, 0, 'stale 21 minutes after the touch');
  }));

  it('K4. touch by another session or with no lock exits 3 and changes nothing (break: no holder check)', () => withTmp((d) => {
    assert.equal(H.lockTouch({ dir: d, session: SID_A, now: T0 }).code, 3);
    assert.equal(acq(d, SID_A, T0).code, 0);
    const before = readFileSync(lockPath(d), 'utf8');
    assert.equal(H.lockTouch({ dir: d, session: SID_B, now: T0 + MIN }).code, 3);
    assert.equal(readFileSync(lockPath(d), 'utf8'), before);
  }));

  const mutexFile = (d) => join(d, 'publish.takeover');
  const mutexAt = (session, ageMs, now = T0) => JSON.stringify({ session, at: iso(now - ageMs) });
  const snapshotOf = (d) => [readFileSync(lockPath(d), 'utf8'), readFileSync(pubPath(d), 'utf8')];

  it('K5. a fresh takeover mutex (2 seconds old) makes touch, rekey and release exit 6 (busy) and change nothing (break: busy read as lost, or a rewrite beside a takeover)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    writeFileSync(mutexFile(d), mutexAt(SID_B, 2_000, T0 + MIN));
    const before = snapshotOf(d);
    const mutexBefore = readFileSync(mutexFile(d), 'utf8');
    const o = { dir: d, session: SID_A, now: T0 + MIN, waitMs: 60 };
    for (const r of [H.lockTouch(o), H.lockRekey({ ...o, key: KEY2 }), H.lockRelease({ ...o, outcome: 'ok' }), H.lockRelease({ ...o, outcome: 'failed', step: '7' })]) {
      assert.equal(r.code, 6, r.msg);
      assert.ok(!r.msg.includes('\n'));
      assert.match(r.msg, /busy/);
    }
    assert.deepEqual(snapshotOf(d), before, 'the lock and publish.json are unchanged');
    assert.equal(readFileSync(mutexFile(d), 'utf8'), mutexBefore, 'the other mutex is left alone');
  }));

  it('K5b. a takeover mutex over 10 seconds old is dead: touch, rekey and release go on and no mutex is left (break: a crashed taker blocks the holder)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    writeFileSync(mutexFile(d), mutexAt(SID_B, 11_000, T0 + MIN));
    const o = { dir: d, session: SID_A, now: T0 + MIN, waitMs: 60 };
    assert.equal(H.lockTouch(o).code, 0);
    assert.equal(existsSync(mutexFile(d)), false);
    writeFileSync(mutexFile(d), mutexAt(SID_B, 11_000, T0 + MIN));
    assert.equal(H.lockRekey({ ...o, key: KEY2 }).code, 0);
    writeFileSync(mutexFile(d), mutexAt(SID_B, 11_000, T0 + MIN));
    assert.equal(H.lockRelease({ ...o, outcome: 'ok' }).code, 0);
    assert.deepEqual(readdirSync(d), ['publish.json']);
  }));

  it('K5c. with no waitMs the holder waits 1 second for a live mutex, in 50 ms steps, before it answers 6 (injected clock; break: no wait, or a longer wait)', () => withTmp((d) => {
    assert.equal(acq(d, SID_A, T0).code, 0);
    writeFileSync(mutexFile(d), mutexAt(SID_B, 1_000, T0 + MIN));
    let t = 0;
    const steps = [];
    const r = H.lockTouch({ dir: d, session: SID_A, now: T0 + MIN }, { clock: () => t, sleep: (ms) => { steps.push(ms); t += ms; } });
    assert.equal(r.code, 6);
    assert.equal(steps.length, 20, `slept ${steps.length} times`);
    assert.ok(steps.every((ms) => ms === 50));
  }));

  it('K5d. release, touch and rekey read the lock again under the mutex: a lock that another session took in between is not touched (break: the holder check outside the mutex only)', () => withTmp((d) => {
    const swapped = staleLockText(SID_B, 1 * MIN, T0 + MIN);
    for (const run of [
      (hooks) => H.lockRelease({ dir: d, session: SID_A, outcome: 'ok', now: T0 + MIN }, hooks),
      (hooks) => H.lockRelease({ dir: d, session: SID_A, outcome: 'failed', now: T0 + MIN }, hooks),
      (hooks) => H.lockTouch({ dir: d, session: SID_A, now: T0 + MIN }, hooks),
      (hooks) => H.lockRekey({ dir: d, session: SID_A, key: KEY2, now: T0 + MIN }, hooks),
    ]) {
      rmSync(d, { recursive: true, force: true });
      mkdirSync(d);
      assert.equal(acq(d, SID_A, T0).code, 0);
      const pubBefore = readFileSync(pubPath(d), 'utf8');
      const r = run({ afterMutex: () => writeFileSync(lockPath(d), swapped) });
      assert.equal(r.code, 3, r.msg);
      assert.equal(readFileSync(lockPath(d), 'utf8'), swapped, 'the new holder lock is untouched');
      assert.equal(readFileSync(pubPath(d), 'utf8'), pubBefore);
      assert.equal(existsSync(mutexFile(d)), false);
    }
  }));

  it('K5e. a release with no lock, or no state dir, exits 3 and never fails on the mutex (break: the mutex made before the holder check)', () => withTmp((d) => {
    assert.equal(H.lockRelease({ dir: join(d, 'no-such-dir'), session: SID_A, outcome: 'ok', now: T0 }).code, 3);
    assert.equal(H.lockTouch({ dir: join(d, 'no-such-dir'), session: SID_A, now: T0 }).code, 3);
    assert.equal(H.lockRekey({ dir: join(d, 'no-such-dir'), session: SID_A, key: KEY2, now: T0 }).code, 3);
    assert.deepEqual(readdirSync(d), []);
  }));

  it('K5f. through the CLI a fresh mutex gives exit 6 and one stderr line for touch, rekey and release (break: the exit code)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    for (const args of [['--lock-touch', '--session', SID_A, '--dir', d], ['--lock-rekey', KEY2, '--session', SID_A, '--dir', d], releaseArgs(d, SID_A, 'failed', ['--step', '7'])]) {
      // A fresh mutex for each call: three CLI runs under load can pass the 10 second limit of one shared seed.
      writeFileSync(mutexFile(d), JSON.stringify({ session: SID_B, at: new Date().toISOString() }));
      const r = lockCli(args);
      assert.equal(r.status, 6, r.stderr);
      assert.equal(r.stderr.trim().split('\n').length, 1);
      assert.match(r.stderr, /busy/);
    }
  }));

  it('K6. through the CLI: rekey and touch exit 0 for the holder and 3 for another session; bad forms are usage errors (break: the parser)', () => withTmp((d) => {
    assert.equal(lockCli(acquireArgs(d, SID_A)).status, 0);
    assert.equal(lockCli(['--lock-rekey', KEY2, '--session', SID_A, '--dir', d]).status, 0);
    assert.equal(json(d, 'publish.lock').key, KEY2);
    assert.equal(lockCli(['--lock-touch', '--session', SID_A, '--dir', d]).status, 0);
    assert.equal(lockCli(['--lock-rekey', KEY, '--session', SID_B, '--dir', d]).status, 3);
    assert.equal(lockCli(['--lock-touch', '--session', SID_B, '--dir', d]).status, 3);
    const before = readFileSync(lockPath(d), 'utf8');
    for (const args of [
      ['--lock-rekey', 'a b', '--session', SID_A, '--dir', d], ['--lock-rekey', '--session', SID_A, '--dir', d], ['--lock-rekey', KEY, '--dir', d],
      ['--lock-rekey', KEY, '--session', SID_A, '--force', '--dir', d], ['--lock-touch', '--session', SID_A, '--step', '7', '--dir', d],
      ['--lock-touch', '--lock-rekey', KEY, '--session', SID_A, '--dir', d], ['--lock-touch', '--lock-release', 'ok', '--session', SID_A, '--dir', d],
      ['--lock-touch', '--session', 'xyz', '--dir', d],
    ]) {
      const r = lockCli(args);
      assert.equal(r.status, 1, JSON.stringify(args));
      assert.match(r.stderr, /usage/);
    }
    assert.equal(readFileSync(lockPath(d), 'utf8'), before);
  }));
});

describe('delta critic: mutex owner and the future lastOkAt', () => {
  const mutexFile = (d) => join(d, 'publish.takeover');
  const stale = (d) => writeFileSync(lockPath(d), staleLockText(SID_C, 30 * MIN));
  const iso = (ms) => new Date(ms).toISOString();

  it('M7. the mutex is removed only while its text is still ours: a mutex that another taker wrote in the meantime stays, and the result is still code 0 (break: an unconditional remove)', () => withTmp((d) => {
    stale(d);
    const theirs = JSON.stringify({ session: SID_B, at: iso(T0) });
    const r = H.lockTake(d, H.lockSnapshot(d, T0), { key: KEY, session: SID_A, now: T0 }, { afterMutex: () => writeFileSync(mutexFile(d), theirs) });
    assert.equal(r.code, 0, r.msg);
    assert.equal(readFileSync(mutexFile(d), 'utf8'), theirs);
  }));

  it('M8. an error while the mutex is removed never turns a code 0 into an error (break: no catch in the finally)', () => withTmp((d) => {
    stale(d);
    const r = H.lockTake(d, H.lockSnapshot(d, T0), { key: KEY, session: SID_A, now: T0 }, { afterMutex: () => { rmSync(mutexFile(d)); mkdirSync(mutexFile(d)); } });
    assert.equal(r.code, 0, r.msg);
    assert.equal(json(d, 'publish.lock').session, SID_A);
    const ok = H.lockTouch({ dir: d, session: SID_A, now: T0 + MIN, waitMs: 60 });
    assert.equal(ok.code, 6, 'a directory at the mutex path is a live mutex for the next call');
  }));

  it('M9. the mutex is still removed when the step throws, as long as it is ours (break: no finally)', () => withTmp((d) => {
    stale(d);
    assert.throws(() => H.lockTake(d, H.lockSnapshot(d, T0), { key: KEY, session: SID_A, now: T0 }, { beforeRename: () => { throw new Error('boom'); } }), /boom/);
    assert.equal(existsSync(mutexFile(d)), false);
  }));

  it('F1. the recheck after the new lock counts an ok time up to 5 seconds in the future as a block (the other process wrote it with the real clock) (break: age < 0 ignored)', () => withTmp((d) => {
    const at = (ms) => JSON.stringify({ state: 'ok', session: SID_A, key: KEY, at: iso(ms), lastOkAt: iso(ms) });
    const r = H.lockAcquire({ dir: d, key: KEY, session: SID_B, now: T0 }, { afterNewLock: () => writeFileSync(pubPath(d), at(T0 + 2_000)) });
    assert.equal(r.code, 4, r.msg);
    assert.equal(existsSync(lockPath(d)), false);
    rmSync(pubPath(d));
    const far = H.lockAcquire({ dir: d, key: KEY, session: SID_B, now: T0 }, { afterNewLock: () => writeFileSync(pubPath(d), at(T0 + 6_000)) });
    assert.equal(far.code, 0, 'more than 5 seconds ahead is a bad clock, not a block');
  }));

  it('F2. the first check counts an ok time 2 seconds in the future as a block too, and an ok time 1 hour in the future does not (break: the window)', () => withTmp((d) => {
    writeFileSync(pubPath(d), JSON.stringify({ state: 'ok', session: SID_A, key: KEY, at: iso(T0 + 2_000), lastOkAt: iso(T0 + 2_000) }));
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_B, now: T0 }).code, 4);
    writeFileSync(pubPath(d), JSON.stringify({ state: 'ok', session: SID_A, key: KEY, at: iso(T0 + 60 * MIN), lastOkAt: iso(T0 + 60 * MIN) }));
    assert.equal(H.lockAcquire({ dir: d, key: KEY2, session: SID_B, now: T0 }).code, 0);
  }));
});

describe('follow-ups (coord-hooks-followups items 4-8): removes take only our own file', () => {
  const mutexFile = (d) => join(d, 'publish.takeover');
  const iso = (ms) => new Date(ms).toISOString();
  const theirsMutex = JSON.stringify({ session: SID_B, at: iso(T0 + MIN) });
  const theirsLock = JSON.stringify({ session: SID_B, key: KEY2, at: iso(T0 + MIN) });
  const onFile = (target, fn) => { let done = false; return (f) => { if (!done && f === target) { done = true; fn(); } }; };

  it('N4a. the mutex remove after a step keeps a mutex that another session wrote between the check and the remove (break: rmSync by path)', () => withTmp((d) => {
    assert.equal(H.lockAcquire({ dir: d, key: KEY, session: SID_A, now: T0 }).code, 0);
    const r = H.lockTouch({ dir: d, session: SID_A, now: T0 + MIN }, { beforeRemove: onFile(mutexFile(d), () => writeFileSync(mutexFile(d), theirsMutex)) });
    assert.equal(r.code, 0, r.msg);
    assert.equal(readFileSync(mutexFile(d), 'utf8'), theirsMutex);
  }));

  it('N4b. a dead mutex that another session replaced with a fresh one before the remove stays, and the call answers busy (break: rmSync by path)', () => withTmp((d) => {
    assert.equal(H.lockAcquire({ dir: d, key: KEY, session: SID_A, now: T0 }).code, 0);
    writeFileSync(mutexFile(d), JSON.stringify({ session: SID_C, at: iso(T0 + MIN - 11_000) }));
    const r = H.lockTouch({ dir: d, session: SID_A, now: T0 + MIN, waitMs: 0 }, { beforeRemove: onFile(mutexFile(d), () => writeFileSync(mutexFile(d), theirsMutex)) });
    assert.equal(r.code, 6, r.msg);
    assert.equal(readFileSync(mutexFile(d), 'utf8'), theirsMutex);
  }));

  it('N5. a release after a stall keeps the lock of a successor that took the path before the remove (break: rmSync of publish.lock by path)', () => withTmp((d) => {
    assert.equal(H.lockAcquire({ dir: d, key: KEY, session: SID_A, now: T0 }).code, 0);
    const r = H.lockRelease({ dir: d, session: SID_A, outcome: 'ok', now: T0 + MIN }, { beforeRemove: onFile(lockPath(d), () => writeFileSync(lockPath(d), theirsLock)) });
    assert.equal(r.code, 0, r.msg);
    assert.equal(readFileSync(lockPath(d), 'utf8'), theirsLock);
    assert.deepEqual(readdirSync(d).sort(), ['publish.json', 'publish.lock']);
  }));

  it('N6. the check after the create reads a fresh clock: an ok refresh that ended 10 s after the call began blocks (break: the start time reused)', () => withTmp((d) => {
    const ok = JSON.stringify({ state: 'ok', session: SID_C, key: KEY, at: iso(T0 + 10_000), lastOkAt: iso(T0 + 10_000) });
    const r = H.lockAcquire({ dir: d, key: KEY2, session: SID_A, now: T0, clock: () => T0 + 12_000 }, { afterNewLock: () => writeFileSync(pubPath(d), ok) });
    assert.equal(r.code, 4, r.msg);
    assert.equal(existsSync(lockPath(d)), false);
  }));

  it('N7. a forced run keeps the failed export: when it dies, a later run of that export still exits 5 (break: the writing record drops the failed key)', () => withTmp((d) => {
    writeFileSync(pubPath(d), JSON.stringify({ state: 'failed', session: SID_C, key: KEY, at: iso(T0 - 2 * MIN), step: '7.3' }));
    assert.equal(H.lockAcquire({ dir: d, key: KEY, session: SID_A, now: T0, force: true }).code, 0);
    assert.equal(json(d, 'publish.json').failedKey, KEY);
    writeFileSync(lockPath(d), staleLockText(SID_A, 30 * MIN, T0 + 31 * MIN));
    const r = H.lockAcquire({ dir: d, key: KEY, session: SID_B, now: T0 + 31 * MIN });
    assert.equal(r.code, 5, r.msg);
    assert.match(r.msg, /step 7\.3/);
  }));

  it('N8. a lock write that fails after the create leaves no partial publish.lock (break: no remove after the create)', () => withTmp((d) => {
    const boom = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    assert.throws(() => H.lockAcquire({ dir: d, key: KEY, session: SID_A, now: T0 }, { lockWrite: (fd) => { writeFileSync(fd, '{"sess'); throw boom; } }), /disk full/);
    assert.equal(existsSync(lockPath(d)), false);
    assert.equal(H.lockAcquire({ dir: d, key: KEY, session: SID_B, now: T0 }).code, 0, 'the next session gets the lock at once');
  }));

  it('N8b. removeIfOurs puts back a file that is not ours and never overwrites a new file at the path (break: remove by path, or a put-back that overwrites)', () => withTmp((d) => {
    const f = join(d, 'x');
    writeFileSync(f, 'theirs');
    assert.equal(H.removeIfOurs(f, (t) => t === 'mine', 'a'), 'kept');
    assert.equal(readFileSync(f, 'utf8'), 'theirs');
    assert.equal(H.removeIfOurs(f, (t) => t === 'theirs', 'a'), 'removed');
    assert.equal(H.removeIfOurs(f, () => true, 'a'), 'gone');
    writeFileSync(f, 'old');
    const res = H.removeIfOurs(f, (t) => t === 'mine', 'a', { beforeRemove: () => {} });
    assert.equal(res, 'kept');
    assert.deepEqual(readdirSync(d), ['x']);
  }));
});

describe('follow-ups (coord-hooks-followups PR B): the put-back never overwrites', () => {
  it('N9. when the put-back link fails with another error and a new file took the path, the new file stays and the copy is kept aside (break: a rename fallback that replaces it; PR 654 CLI finding)', () => withTmp((d) => {
    const f = join(d, 'x');
    writeFileSync(f, 'old');
    const link = () => { writeFileSync(f, 'new-of-another-session'); throw Object.assign(new Error('not permitted'), { code: 'EPERM' }); };
    const r = H.removeIfOurs(f, (t) => t === 'mine', 'a', { link });
    assert.equal(r, 'conflict');
    assert.equal(readFileSync(f, 'utf8'), 'new-of-another-session');
    const aside = readdirSync(d).filter((n) => n.startsWith('x.rm.a.'));
    assert.equal(aside.length, 1, 'the moved copy stays on disk');
    assert.equal(readFileSync(join(d, aside[0]), 'utf8'), 'old');
  }));

  it('N9b. when the put-back link fails with another error and the path is still free, the copy stays aside and the result is conflict (break: a silent rename back)', () => withTmp((d) => {
    const f = join(d, 'x');
    writeFileSync(f, 'old');
    const r = H.removeIfOurs(f, (t) => t === 'mine', 'a', { link: () => { throw Object.assign(new Error('not permitted'), { code: 'EPERM' }); } });
    assert.equal(r, 'conflict');
    assert.equal(existsSync(f), false);
  }));
});

// Card fleetops-verify-link (seat ruling 2026-12-14): the byte check reads the file text that notion-get-file-content left in the session transcript.
describe('--verify-result', () => {
  const SID = '0f0f0f0f-1111-2222-3333-444444444444';
  const SRC = 'notion-file-block://aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002?space_id=cccc&name=board.html';
  const OTHER = SRC.replace('000000000002', '000000000003');
  const TOOL = 'mcp__notion__notion-get-file-content';
  const HTML = '<!doctype html>\n<p>board é 1</p>\n';
  const AFTER = '2026-12-14T13:10:00.000Z';
  const BEFORE = '2026-12-14T13:00:00.000Z';
  const UPLOADED = '2026-12-14T13:05:00.000Z';
  const sha256 = (s) => createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
  const use = (id, { name = TOOL, file = SRC, ts = AFTER } = {}) => ({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', id, name, input: { file } }] } });
  const result = (id, { body = HTML, source = SRC, ts = AFTER, extra = {}, content } = {}) => ({
    type: 'user', timestamp: ts, message: { content: [{ type: 'tool_result', tool_use_id: id, content: content ?? [{ type: 'text', text: `[Resource from notion at ${source}] ${body}` }], ...extra }] },
  });
  /** Run the CLI on a scratch home that holds `lines` as this session's transcript (null: no transcript). */
  const run = (lines, { env, argv, uploaded = JSON.stringify({ uploadedAt: UPLOADED }) } = {}) => {
    const d = tmp();
    const projects = join(d, 'home', '.claude', 'projects', 'p');
    mkdirSync(projects, { recursive: true });
    if (lines) writeFileSync(join(projects, `${SID}.jsonl`), `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);
    writeFileSync(join(d, 'manifest.json'), JSON.stringify({ sha256Html: sha256(HTML), htmlBytes: Buffer.byteLength(HTML) }));
    if (uploaded !== null) writeFileSync(join(d, 'upload.json'), uploaded);
    const { log, deps } = quiet({ env: env ?? { CLAUDE_CODE_SESSION_ID: SID, USERPROFILE: join(d, 'home'), HOME: join(d, 'home') } });
    const code = main(argv ?? ['--verify-result', SRC, '--manifest', join(d, 'manifest.json'), '--uploaded', join(d, 'upload.json')], deps);
    rmSync(d, { recursive: true, force: true });
    return { code, text: [...log.out, ...log.err].join('\n') };
  };
  const refused = (r, reason) => {
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, reason);
    assert.ok(!r.text.includes('notion-file-block') && !r.text.includes('<p>'), `output leaks the source or content: ${r.text}`);
  };

  it('passes on the result of this call: sha ok and the byte count', () => {
    const r = run([use('t1'), result('t1')]);
    assert.equal(r.code, 0, r.text);
    assert.equal(r.text, `verify-result: sha ok, bytes ${Buffer.byteLength(HTML)}`);
  });
  it('passes when the same result is in the transcript twice with the same bytes', () => {
    assert.equal(run([use('t1'), result('t1'), use('t2'), result('t2')]).code, 0);
  });
  it('says MISMATCH for changed bytes and for a result that is cut short', () => {
    for (const body of [HTML.replace('1', '2'), HTML.slice(0, 20), `${HTML}\n`]) {
      refused(run([use('t1'), result('t1', { body })]), new RegExp(`verify-result: MISMATCH, bytes ${Buffer.byteLength(body)}`));
    }
  });
  it('takes only the result of notion-get-file-content for this source (bar 1)', () => {
    const none = /verify-result: FAILED, no result of this call/;
    refused(run([use('t1', { name: 'Read' }), result('t1')]), none);
    refused(run([use('t1', { name: 'mcp__claude_ai_Notion__notion-get-file-content' }), result('t1')]), none);
    refused(run([use('t1', { file: OTHER }), result('t1', { source: OTHER })]), none);
    refused(run([result('t1')]), none);
    refused(run([use('t1'), { ...result('t1'), type: 'api-request-blob' }]), none);
    refused(run([use('t1')]), none);
  });
  it('refuses a call made before the upload of this refresh (bar 2)', () => {
    refused(run([use('t0', { ts: BEFORE }), result('t0', { ts: BEFORE })]), /verify-result: FAILED, no result of this call/);
  });
  it('refuses two different results, an error result and an unknown shape (bar 3)', () => {
    refused(run([use('t1'), result('t1'), use('t2'), result('t2', { body: `${HTML}x` })]), /verify-result: FAILED, the results differ/);
    refused(run([use('t1'), result('t1', { extra: { is_error: true } })]), /verify-result: FAILED, the call answered an error/);
    const shapes = [HTML, [{ type: 'image' }], [{ type: 'text', text: HTML }], [{ type: 'text', text: `[Resource from notion at ${SRC}] ${HTML}` }, { type: 'text', text: 'more' }]];
    for (const content of shapes) refused(run([use('t1'), result('t1', { content })]), /verify-result: FAILED, unknown result shape/);
  });
  it('needs the transcript of this session, from the environment only (bar 4)', () => {
    refused(run(null), /verify-result: FAILED, no transcript/);
    refused(run([use('t1'), result('t1')], { env: {} }), /verify-result: FAILED, no session id/);
    refused(run([use('t1'), result('t1')], { env: { CLAUDE_CODE_SESSION_ID: '../p' } }), /verify-result: FAILED, no session id/);
    for (const flag of ['--session', '--transcript']) refused(run([use('t1'), result('t1')], { argv: ['--verify-result', SRC, '--manifest', 'm.json', '--uploaded', 'u.json', flag, 'x'] }), /unknown flag|takes a source/);
  });
  it('refuses when the upload time or the manifest cannot be read', () => {
    for (const uploaded of [null, '{}', 'not json', JSON.stringify({ uploadedAt: 'soon' })]) refused(run([use('t1'), result('t1')], { uploaded }), /verify-result: FAILED, no upload time/);
    refused(run([use('t1'), result('t1')], { argv: ['--verify-result', SRC, '--manifest', 'no-such.json', '--uploaded', 'u.json'] }), /manifest/);
  });
});

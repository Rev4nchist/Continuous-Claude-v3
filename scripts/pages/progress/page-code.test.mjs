import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { FILES, SCRIPT_BREAK, buildPage, checkPage, readRecord, readText, recordPage, sha256 } from './build-page.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

/** A copy of the page code and its record in a temp folder. Returns { dir, done }. */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'page-code-'));
  for (const f of [...FILES, 'store-copy.json']) cpSync(join(HERE, f), join(dir, f));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const edit = (dir, file, fn) => writeFileSync(join(dir, file), fn(readFileSync(join(dir, file), 'utf8')));
const run = (script, args) => spawnSync(process.execPath, [join(HERE, script), ...args], { encoding: 'utf8' });

test('P1: the repo page code builds the text that the store held at the recorded version', () => {
  const r = checkPage(HERE);
  assert.deepEqual(r.files, []);
  const rec = readRecord(HERE);
  assert.equal(r.builtSha, (rec.pending ?? rec).sha256);
  assert.equal(r.ok, true);
});

test('P2: a one-character change in any one file fails the check and names that file only', () => {
  for (const f of FILES) {
    const s = scratch();
    try {
      edit(s.dir, f, (t) => `${t}x`);
      const r = checkPage(s.dir);
      assert.equal(r.ok, false, f);
      assert.deepEqual(r.files, [f]);
    } finally { s.done(); }
  }
});

test('P3: the check command exits 1 and prints the file name when the page code differs, 0 when it equals', () => {
  assert.equal(run('build-page.mjs', ['--check']).status, 0);
  const s = scratch();
  try {
    assert.equal(run('build-page.mjs', ['--check', '--dir', s.dir]).status, 0);
    edit(s.dir, 'page-css.css', (t) => t.replace('v2', 'v3'));
    // The CLI itself runs on the temp copy: --dir names the folder, so a differing page is checked without touching the repo files.
    const r = run('build-page.mjs', ['--check', '--dir', s.dir]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /page-css\.css/);
    assert.equal(run('build-page.mjs', ['--check', '--dir']).status, 2);
  } finally { s.done(); }
});

test('P4: a missing marker, a doubled marker or a doubled script break stops the build', () => {
  const cases = [
    ['page-src.html', (t) => t.replace('<!--@@css@@-->', ''), /css/],
    ['page-src.html', (t) => `${t}<!--@@script-2@@-->`, /script-2/],
    ['page-script.js', (t) => t + SCRIPT_BREAK, /script break/],
  ];
  for (const [file, fn, re] of cases) {
    const s = scratch();
    try { edit(s.dir, file, fn); assert.throws(() => buildPage(s.dir), re); } finally { s.done(); }
  }
});

test('P5: dollar patterns in the css or script text are kept as written', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* a$&b $' c$$d */`);
    assert.ok(buildPage(s.dir).includes("/* a$&b $' c$$d */"));
  } finally { s.done(); }
});

test('P6: recording after a store write makes the edited files the new copy, at the new version', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* new rule */`);
    assert.equal(checkPage(s.dir).ok, false);
    const rec = recordPage(s.dir, readRecord(HERE).version + 1, sha256(buildPage(s.dir)));
    assert.equal(rec.version, readRecord(HERE).version + 1);
    assert.equal(rec.sha256, sha256(buildPage(s.dir)));
    assert.equal(checkPage(s.dir).ok, true);
  } finally { s.done(); }
});

test('P7: publish-page refuses without Dave\'s flag, and writes nothing', () => {
  const out = join(REPO, '.claudedocs', 'e2e-progress-page-code-path', `p7-${process.pid}.json`);
  const r = run('publish-page.mjs', ['--out', out]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /REFUSED/);
  assert.equal(existsSync(out), false);
});

test('P8: publish-page writes only inside .claudedocs and prints a write pinned to the recorded version', () => {
  const outside = join(tmpdir(), `p8-${process.pid}.json`);
  const bad = run('publish-page.mjs', ['--i-have-daves-yes', '--out', outside]);
  assert.equal(bad.status, 2);
  assert.equal(existsSync(outside), false);
  const inside = join(REPO, '.claudedocs', `_p8-test-${process.pid}`, 'doc.json');
  try {
    const ok = run('publish-page.mjs', ['--i-have-daves-yes', '--out', inside]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(JSON.parse(readFileSync(inside, 'utf8')), { text: buildPage(HERE) });
    const call = JSON.parse(ok.stdout.split('\n').find((l) => l.startsWith('{"action"')));
    assert.equal(call.action, 'set');
    assert.equal(call.doc_id, 'index.html');
    assert.equal(call.if_version, readRecord(HERE).version);
  } finally { rmSync(dirname(inside), { recursive: true, force: true }); }
});

test('P9: a checkout with CRLF line ends builds the same page and passes the check', () => {
  const s = scratch();
  try {
    // \r?\n: a checkout that is already CRLF stays CRLF (a plain \n replace would write CR CR LF).
    for (const f of [...FILES, 'store-copy.json']) edit(s.dir, f, (x) => x.replace(/\r?\n/g, '\r\n'));
    assert.ok(readFileSync(join(s.dir, 'page-src.html'), 'utf8').includes('\r\n'));
    assert.ok(!readFileSync(join(s.dir, 'page-src.html'), 'utf8').includes('\r\r'));
    assert.equal(buildPage(s.dir), buildPage(HERE));
    const r = checkPage(s.dir);
    assert.deepEqual(r.files, []);
    assert.equal(r.ok, true);
  } finally { s.done(); }
});

test('P10: recording takes the sha256 of the accepted page and refuses when the files now build another page', () => {
  const s = scratch();
  try {
    const accepted = sha256(buildPage(s.dir));
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* edited after the store write */`);
    const version = readRecord(HERE).version + 1;
    assert.throws(() => recordPage(s.dir, version, accepted), /sha256/);
    assert.equal(readRecord(s.dir).version, readRecord(HERE).version, 'a refused record leaves store-copy.json as it was');
    const now = sha256(buildPage(s.dir));
    assert.equal(recordPage(s.dir, version, now).sha256, now);
    // The CLI needs --sha: a record with no sha is a usage error and writes nothing.
    const s2 = scratch();
    try {
      // --dir keeps the CLI on the temp copy: a run with no --sha must never write the repo store-copy.json.
      const r = run('build-page.mjs', ['--record', String(version), '--dir', s2.dir]);
      assert.equal(r.status, 2);
      assert.equal(readRecord(s2.dir).version, readRecord(HERE).version);
      const ok = run('build-page.mjs', ['--record', String(version), '--sha', sha256(buildPage(s2.dir)), '--dir', s2.dir]);
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(readRecord(s2.dir).version, version);
    } finally { s2.done(); }
  } finally { s.done(); }
});

test('P11: a marker text inside the css is kept as written: the three markers are replaced in one pass', () => {
  const s = scratch();
  try {
    const marker = '<!--@@script-1@@-->';
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* ${marker} */`);
    const css = readFileSync(join(s.dir, 'page-css.css'), 'utf8').replace(/\r\n/g, '\n');
    const built = buildPage(s.dir);
    assert.ok(built.includes(`<style>${css}</style>`), 'the css text must come through unchanged');
    assert.equal(built.split(marker).length - 1, 1, 'the marker text of the css stays once, where the css put it');
  } finally { s.done(); }
});

test('P13: publish-page refuses an --out that reaches outside .claudedocs through a link, and writes nothing there', () => {
  const target = mkdtempSync(join(tmpdir(), 'p13-target-'));
  const docs = join(REPO, '.claudedocs', `_p13-test-${process.pid}`);
  const link = join(docs, 'link');
  try {
    mkdirSync(docs, { recursive: true });
    try { symlinkSync(target, link, 'junction'); } catch (e) { rmSync(target, { recursive: true, force: true }); rmSync(docs, { recursive: true, force: true }); return assert.fail(`the test needs a junction or symlink: ${e.code}`); }
    const r = run('publish-page.mjs', ['--i-have-daves-yes', '--out', join(link, 'doc.json')]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /REFUSED/);
    assert.equal(existsSync(join(target, 'doc.json')), false);
  } finally {
    try { unlinkSync(link); } catch { try { rmdirSync(link); } catch { /* no link */ } }
    rmSync(docs, { recursive: true, force: true });
    rmSync(target, { recursive: true, force: true });
  }
});

// ---- card progress-regions-cut: the regions of the built page --------------------------------------------------------------------------
const regions = () => import('./page-regions.mjs');
const CLEAN = [
  '<section id="overview"><button data-act="view" data-val="overview" aria-controls="overview">Overview</button>',
  '<table data-area-table><tbody data-draw="area-rows"><tr data-row="unmapped"></tr></tbody></table></section>',
  '<script>draw(\'area-rows\', () => { row.setAttribute(\'data-row\', \'unmapped\'); }); data-row="unmapped"</script>',
].join('\n');

test('P14: the built repo page has no ask list, no held-now tiles, no dangling view target and an unmapped row', async () => {
  const { regionProblems } = await regions();
  assert.deepEqual(regionProblems(buildPage(HERE)), []);
});

test('P15: the region check names each problem: an ask list, held-now tiles, a dangling target, an orphan draw name, a holder, no unmapped row', async () => {
  const { regionProblems } = await regions();
  assert.deepEqual(regionProblems(CLEAN), []);
  const cases = [
    [`${CLEAN}<section aria-labelledby="h-needs"><h2 id="h-needs">Needs you</h2></section>`, /h-needs/],
    [`${CLEAN}<div data-draw="needs-rows"></div>`, /needs-rows/],
    [`${CLEAN}<h2 id="h-move">Your move</h2>`, /h-move/],
    [`${CLEAN}<h2 id="h-held">Held now</h2><div data-draw="held-tiles"></div>`, /h-held/],
    [`${CLEAN}<button data-act="view" data-val="waves" aria-controls="waves">Waves</button>`, /waves/],
    [`${CLEAN}<button data-act="alert" data-val="assignments|idle">!</button>`, /assignments/],
    [`${CLEAN}<div aria-controls="upgrades"></div>`, /upgrades/],
    [`${CLEAN}<div data-draw="no-handler-for-this"></div>`, /no-handler-for-this/],
    // card pages-carry-doc-pass: a cut draw name fails even with a handler, and a view the page does not have fails even with an element of that id
    [`${CLEAN}<div data-draw="needs-rows"></div><script>draw('needs-rows', () => {})</script>`, /needs-rows/],
    [`${CLEAN}<div id="waves"></div><button data-act="view" data-val="waves">Waves</button>`, /waves/],
    [`${CLEAN}<td data-field="holder"></td>`, /holder/],
    [CLEAN.replace(/data-row/g, 'data-x'), /unmapped/],
    [CLEAN.replace('data-area-table', 'data-other'), /area/],
    // CLI run 1 minor B: an unmapped row elsewhere on the page (or in a script) is not a row of the by-area table
    [`${CLEAN.replace('<tr data-row="unmapped"></tr>', '')}<tr data-row="unmapped"></tr>`, /unmapped/],
  ];
  for (const [text, re] of cases) assert.match(regionProblems(text).join('\n'), re, re.toString());
});

// ---- CLI run 1 minor A: a withheld weekly count is not a zero --------------------------------------------------------------------------------
// The page script marks the pure weekly rules between two comment lines; the test runs that text itself, with the page's N().
function weeklyRules() {
  const src = readFileSync(join(HERE, 'page-script.js'), 'utf8').replace(/\r\n/g, '\n');
  const m = /\/\*weekly-rules:start\*\/([\s\S]*?)\/\*weekly-rules:end\*\//.exec(src);
  assert.ok(m, 'page-script.js holds no weekly-rules block');
  return new Function('N', `${m[1]}; return { weekCell, weekRow, weekRank };`)((v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; });
}
const WK = [
  { key: 'a', week_end: '2026-11-08', week_start: '2026-11-02', goal: 'g1', closed: '5' },
  { key: 'b', week_end: '2026-11-08', week_start: '2026-11-02', goal: 'g2', closed: '' },
  { key: 'c', week_end: '2026-11-08', week_start: '2026-11-02', goal: 'g3', closed: '2' },
  { key: 'd', week_end: '2026-11-15', week_start: '2026-11-09', goal: 'g1', closed: '1' },
  { key: 'e', week_end: '2026-11-15', week_start: '2026-11-09', goal: 'g2', closed: '9' },
  { key: 'f', week_end: '2026-11-15', week_start: '2026-11-09', goal: 'g3', closed: '0' },
];

test('P16: a blank weekly cell draws no segment, marks its week not shown and adds nothing to the rank sum; a real 0 stays a 0', () => {
  const { weekCell, weekRow, weekRank } = weeklyRules();
  assert.equal(weekCell(WK, '2026-11-08', 'g2'), null, 'blank cell');
  assert.equal(weekCell(WK, '2026-11-08', 'gX'), null, 'no row');
  assert.equal(weekCell(WK, '2026-11-15', 'g3'), 0, 'a real zero');
  const w1 = weekRow(WK, '2026-11-08', ['g1', 'g2'], ['g1', 'g2', 'g3']);
  assert.equal(w1.held, true, 'the week with a blank cell is held back');
  assert.equal(w1.g2, 0, 'no height for the blank segment');
  assert.equal(w1.other, 2);
  assert.equal(w1.h, 7, 'the stack height adds the shown cells only');
  const w2 = weekRow(WK, '2026-11-15', ['g1', 'g2'], ['g1', 'g2', 'g3']);
  assert.equal(w2.held, false, 'every cell of the week is shown');
  assert.equal(w2.h, 10);
  assert.deepEqual(weekRank(WK), [['g2', 9], ['g1', 6], ['g3', 2]], 'a blank cell adds no 0 and no count to the rank');
});

// Card pages-v2-data-run-export: a PR changes the page code, and Dave publishes after the land. The record then names the one page that waits for publish.
const setPending = (dir) => run('build-page.mjs', ['--pending', '--dir', dir]);

test('P20: an edited page passes the check only after --pending names that exact page', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* waits for publish */`);
    assert.equal(checkPage(s.dir).ok, false, 'an unnamed edit fails');
    assert.equal(setPending(s.dir).status, 0);
    const r = checkPage(s.dir);
    assert.equal(r.ok, true);
    assert.equal(r.pending, true);
    assert.equal(readRecord(s.dir).sha256, readRecord(HERE).sha256, 'the record of what the store holds does not change');
    assert.equal(readRecord(s.dir).version, readRecord(HERE).version);
  } finally { s.done(); }
});

test('P21: an edit after --pending fails again and names the file', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* first */`);
    setPending(s.dir);
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* second */`);
    const r = checkPage(s.dir);
    assert.equal(r.ok, false);
    assert.deepEqual(r.files, ['page-css.css']);
  } finally { s.done(); }
});

test('P22: recording the store write clears the pending name', () => {
  const s = scratch();
  try {
    edit(s.dir, 'page-css.css', (t) => `${t}\n/* published */`);
    setPending(s.dir);
    recordPage(s.dir, readRecord(HERE).version + 1, sha256(buildPage(s.dir)));
    assert.equal(readRecord(s.dir).pending, undefined);
    assert.equal(checkPage(s.dir).ok, true);
    assert.equal(checkPage(s.dir).pending, false);
  } finally { s.done(); }
});

/** The day helpers of the page (first script block), run as the page runs them. */
function pageHelpers() {
  const box = { window: {}, dash: { calc: () => {} } };
  runInNewContext(readText(join(HERE, 'page-script.js')).split(SCRIPT_BREAK)[0], box);
  return box.window.LB;
}
const AT = '2026-12-23T14:15:16Z'; // 08:15 in Chicago

test('P23: the old-data note: another Chicago day for the reader, or an export over 3 hours old', () => {
  const LB = pageHelpers();
  const note = (now, dataDay, exportedAt) => LB.oldNote(Date.parse(now), dataDay, exportedAt);
  assert.equal(note('2026-12-23T16:00:00Z', '2026-12-23', AT), '');
  assert.equal(note('2026-12-23T17:15:17Z', '2026-12-23', AT), 'hours');
  assert.equal(note('2026-12-24T06:05:00Z', '2026-12-23', '2026-12-24T05:50:00Z'), 'day');
  assert.equal(note('2026-12-24T05:59:00Z', '2026-12-23', '2026-12-24T05:50:00Z'), '', 'it is still 23 Dec in Chicago');
  assert.equal(note('2026-12-23T16:00:00Z', '2026-12-23', undefined), '', 'no export time: no note');
});

test('P25: the "Today so far" line stays when its closed count is held back', () => {
  const LB = pageHelpers();
  assert.equal(LB.soFarShown({ id: 'today.closed', value: '' }), true, 'a held-back count is still a row');
  assert.equal(LB.soFarShown({ id: 'today.closed', value: '3' }), true);
  assert.equal(LB.soFarShown(undefined), false, 'data from before the cell');
});

test('P26: a load failure is said when the counts or the goals fail to load', () => {
  const LB = pageHelpers();
  const failed = (status) => LB.countsFailed((id) => status[id] ?? 'ok');
  assert.equal(failed({ goals: 'error' }), true);
  assert.equal(failed({ rollup: 'error' }), true);
  assert.equal(failed({ rollup: 'loading' }), false);
});

test('P27: the ask of a parked lane is never flagged', () => {
  const LB = pageHelpers();
  const flag = (row, age) => LB.askFlag(row, age, 30, 14);
  assert.equal(flag({ state: 'blocked' }, 50), 'alert');
  assert.equal(flag({ state: 'blocked' }, 20), 'mark');
  assert.equal(flag({ state: 'blocked' }, 3), '');
  assert.equal(flag({ state: 'blocked', on_2027_list: 'y' }, 50), '');
  assert.equal(flag({ state: 'done', on_2027_list: 'y' }, 50), 'alert', 'a done lane is not parked');
});

test('P24: the windows end on window_end, and on the data day for data from before that cell', () => {
  const LB = pageHelpers();
  assert.equal(LB.windowEnd({ today: '2026-12-23', window_end: '2026-12-22' }), '2026-12-22');
  assert.equal(LB.windowEnd({ today: '2026-12-23' }), '2026-12-23');
  assert.equal(LB.windowEnd({ today: '2026-12-23', window_end: '' }), '2026-12-23');
});

test('P25: no drawing element starts hidden: the host never runs it, so it can never show itself', () => {
  const stuck = [...readText(join(HERE, 'page-src.html')).matchAll(/<[^>]*\bdata-draw="([^"]*)"[^>]*>/g)]
    .filter((m) => /\shidden(?=[\s>=/])/.test(m[0])).map((m) => m[1]);
  assert.deepEqual(stuck, []);
});

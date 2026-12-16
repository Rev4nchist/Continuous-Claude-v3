// End-to-end rows for scripts/update-blocklist.mjs. Each test copies the real script into a temp tree, puts a stub `gh` first on
// PATH and runs `node update-blocklist.mjs --apply`. No network, and the real blocklist is never touched. The advisory objects
// have the field names and range strings of real GitHub answers (read 2026-12-14).
//
// How the updater can fail, one row each:
//   P1  a whole-package PyPI malware range makes no block
//   P2  one bad version blocks every version
//   P3  a curated record (litellm) becomes blocked_all, or loses a version or its reason
//   P4  a record that blocks nothing keeps its old fault text after it gets malware versions (lightning)
//   P5  a two-sided range is stored as a block, or its exact rows are lost (num2words)
//   P6  an open range is promoted to blocked_all, or dropped with no log line
//   P7  a withdrawn advisory adds a block
//   P8  two spellings of one PyPI name make two records
//   P9  reviewed (not malware) advisories still add records
//   P10 the npm path blocks a whole package for one bad version, or stops reading a withdrawn npm row
//   N1  a curated npm record loses a version or its reason when an advisory adds versions
//   N2  a whole npm record is narrowed by an exact row, or a whole row does not set blocked_all on a version record
//   N3  an open or two-sided npm range does not block the whole package, or leaves no log line, or an exact row beside it narrows it
//   N7  the npm range rule leaks into PyPI, which still names an open range and stores nothing
//   N8  an npm exact row the guard cannot match (1.0, 1.2.3.4) is stored as a version that never blocks
//   N9  an upper-case curated npm key gets a second, lower-case record
//   N10 a second run logs the same range row again
//   N11 a null record in the list stops the run
//   N12 a line break in a range forges a log line
//   N13 an exact version over 100 characters is cut before it is read, and the cut version is stored (counsel T1)
//   N14 an exact row after a range or whole row is dropped, so the order of the feed decides the block (counsel T2)
//   N15 an array record or a blocked_versions that is not a list drops the block in silence or stops the run (counsel T3)
//   N16 a version record widens to blocked_all with the old reason only and no log line (counsel E1, Dave's ruling)
//   N17 an exact npm version with +build metadata is blocked whole, or stored with the metadata the guard strips (counsel E4)
//   N18 an exact version is dropped by a record that blocked all before the run (day 2 of the scheduled job) (counsel T1, 1933)
//   N19 padding before an exact version is cut off by the length limit and the cut version is stored; an over-long range is read as short (counsel T2, 1933)
//   N20 replacing a malformed record loses its text pins (counsel T3, 1933)
//   N21 a reason that is not text stops the run, or a trailing slash in the advisory url gives an empty id (counsel T4, 1933)
//   N22 a blocked_all that is not true or false passes as a good record (counsel T3, 1933)
//   N23 a record that widens through its own advisory logs no [WIDENED] line (counsel Chair note, 1933)
//   N24 a second advisory that widens a new package in one run logs no [WIDENED] and loses its id (counsel E1, 0751)
//   N25 the gate merge drops the [widened by] id when main moved on since the split (counsel T1, 0751)
//   N26 the gate carry drops the [widened by] id of a pending record (counsel T1, 0751)
//   N27 the gate check stops on a null record that the updater repaired (counsel T2, 0751)
//   N28 the gate carry stops on a null record in the list or in main history (counsel T2, 0751)
//   N4  two exact rows lose a version, or the same version is stored twice
//   N5  a whole row and an exact row of one package give versions only, or the name keeps its case
//   N6  a second npm run changes the file again
//   P11 a second run changes the file again
//   P12 a failed page exits 0
//   P13 --only pypi still reads or writes npm
//   P14 the PyPI feed is read by page number, which GitHub ignores, so only the newest page is read
//   P15 a cursor that repeats itself makes the run loop
//   P16 a Link header sends gh to another host, or puts shell text into the command
//   P17 an npm package named __proto__ or constructor freezes PyPI records or is lost
//   P18 long or control-character advisory text reaches the list
//   P19 a range the guard cannot match is stored as a version
//   P20 a record from an advisory that is now withdrawn stays with no word
//   P21 a whole-package record changes, or a curated reason is lost
//   P22 one bad feed row stops every block of the run
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, 'update-blocklist.mjs');

const GH_STUB = `
import { appendFileSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2);
if (a[0] === 'auth') process.exit(0);
const headers = a[1] === '-i';
const url = a[headers ? 2 : 1] || '';
appendFileSync(process.env.GH_LOG, url + '\\n');
const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
const key = q.get('type') === 'malware' ? q.get('ecosystem') : 'reviewed';
if (process.env.GH_FAIL === key) { console.error('gh stub: failed on purpose'); process.exit(1); }
const feeds = JSON.parse(readFileSync(process.env.GH_FEEDS, 'utf8'));
// Real GitHub ignores page= and pages by an "after" cursor that it names in the Link header (-i shows headers).
const cursor = q.get('after');
const rows = JSON.stringify(cursor ? feeds[key + 'Next'] : (feeds[key] || []));
if (!headers) console.log(rows);
else {
  const next = (!cursor || feeds.loop) && feeds[key + 'Next'] ? 'Link: <https://api.github.com/advisories?type=malware&ecosystem=pip&per_page=100&after=Y3Vy%3D%3D>; rel="next"\\r\\n' : '';
  const link = !cursor && feeds.link ? 'Link: <' + feeds.link + '>; rel="next"\\r\\n' : next;
  process.stdout.write('HTTP/2.0 200 OK\\r\\n' + link + '\\r\\n' + rows);
}
`;

/** One advisory. rows: [package name, vulnerable_version_range]. */
const advisory = (id, ecosystem, rows, extra = {}) => ({
  ghsa_id: id,
  type: 'malware',
  summary: `Malicious code in ${rows[0][0]}`,
  published_at: '2026-12-13T21:31:06Z',
  html_url: `https://github.com/advisories/${id}`,
  withdrawn_at: null,
  vulnerabilities: rows.map(([name, range]) => ({ package: { ecosystem, name }, vulnerable_version_range: range, first_patched_version: null })),
  ...extra,
});
const pip = (id, rows, extra) => advisory(id, 'pip', rows, extra);

function run(list, feeds, { args = ['--apply'], env = {}, tree } = {}) {
  const root = tree ?? mkdtempSync(join(tmpdir(), 'ccv3-blocklist-updater-'));
  const listPath = join(root, '.claude', 'hooks', 'src', 'shared', 'malicious-packages.json');
  const bin = join(root, 'bin');
  if (!tree) {
    for (const dir of [join(root, 'scripts'), dirname(listPath), bin]) mkdirSync(dir, { recursive: true });
    copyFileSync(SCRIPT, join(root, 'scripts', 'update-blocklist.mjs'));
    writeFileSync(listPath, JSON.stringify({ npm: {}, pypi: {}, ...list }, null, 2) + '\n');
    writeFileSync(join(bin, 'gh-stub.mjs'), GH_STUB);
    writeFileSync(join(bin, 'gh.cmd'), '@node "%~dp0gh-stub.mjs" %*\r\n');
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexec node "$(dirname "$0")/gh-stub.mjs" "$@"\n');
    chmodSync(join(bin, 'gh'), 0o755);
  }
  writeFileSync(join(root, 'feeds.json'), JSON.stringify(feeds));
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const r = spawnSync('node', [join(root, 'scripts', 'update-blocklist.mjs'), ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 90000,
    env: { ...process.env, [pathKey]: `${bin}${delimiter}${process.env[pathKey]}`, GH_LOG: join(root, 'gh.log'), GH_FEEDS: join(root, 'feeds.json'), ...env },
  });
  const text = readFileSync(listPath, 'utf8');
  const asked = existsSync(join(root, 'gh.log')) ? readFileSync(join(root, 'gh.log'), 'utf8') : '';
  return { root, status: r.status, log: (r.stdout ?? '') + (r.stderr ?? ''), text, list: JSON.parse(text), asked };
}

test('P1 `> 0` and `>= 0` block the whole package', () => {
  const r = run({}, { pip: [pip('GHSA-p1', [['bad-all', '> 0']]), pip('GHSA-p1b', [['bad-zero', '>= 0']])] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
  assert.equal(r.list.pypi['bad-zero']?.blocked_all, true, r.log);
});

test('P2 `= 1.7.1` blocks that version only', () => {
  const r = run({}, { pip: [pip('GHSA-p2', [['lib-python-v1-7', '= 1.7.1']])] });
  const rec = r.list.pypi['lib-python-v1-7'];
  assert.deepEqual(rec?.blocked_versions, ['1.7.1'], r.log);
  assert.notEqual(rec.blocked_all, true);
  assert.match(rec.reason, /GHSA-p2/);
});

test('P3 litellm gains a version and keeps its curated record', () => {
  const litellm = { blocked_versions: ['1.82.7', '1.82.8'], reason: 'curated', date: '2026-03-24', advisory: 'https://example.invalid/a' };
  const r = run({ pypi: { litellm } }, { pip: [pip('GHSA-p3', [['litellm', '= 1.82.7'], ['litellm', '= 1.82.8'], ['litellm', '= 1.107.0']])] });
  assert.deepEqual(r.list.pypi.litellm, { ...litellm, blocked_versions: ['1.82.7', '1.82.8', '1.107.0'] }, r.log);
});

test('P4 lightning: a record that blocked nothing takes the malware reason, and no blocked_all', () => {
  const lightning = { blocked_versions: [], reason: 'file write fault', date: '2024-06-27', advisory: 'https://github.com/advisories/GHSA-old' };
  const r = run({ pypi: { lightning } }, { pip: [pip('GHSA-p4', [['lightning', '= 2.6.2'], ['lightning', '= 2.6.3']])] });
  const rec = r.list.pypi.lightning;
  assert.deepEqual(rec.blocked_versions, ['2.6.2', '2.6.3'], r.log);
  assert.notEqual(rec.blocked_all, true);
  assert.match(rec.reason, /GHSA-p4/);
  assert.equal(rec.advisory, 'https://github.com/advisories/GHSA-p4');
});

test('P5 num2words: the exact rows are stored, the two-sided range is named and not stored', () => {
  const r = run({}, { pip: [pip('GHSA-p5', [['num2words', '>= 0.5.15, <= 0.5.16'], ['num2words', '= 0.5.15'], ['num2words', '= 0.5.16']])] });
  const rec = r.list.pypi.num2words;
  assert.deepEqual(rec?.blocked_versions, ['0.5.15', '0.5.16'], r.log);
  assert.notEqual(rec.blocked_all, true);
  assert.match(r.log, /\[SKIPPED-RANGE\].*num2words/);
});

test('P6 an open range from a version is named and never promoted', () => {
  const r = run({}, { pip: [pip('GHSA-p6', [['wallet-tracking', '>= 1.0.3']]), pip('GHSA-p6b', [['bad-all', '> 0']])] });
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
  assert.equal(r.list.pypi['wallet-tracking'], undefined);
  assert.match(r.log, /\[SKIPPED-RANGE\].*wallet-tracking/);
});

test('P7 a withdrawn advisory adds nothing', () => {
  const r = run({}, { pip: [pip('GHSA-p7', [['gone-pkg', '> 0']], { withdrawn_at: '2026-12-01T00:00:00Z' }), pip('GHSA-p7b', [['bad-all', '> 0']])] });
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
  assert.equal(r.list.pypi['gone-pkg'], undefined);
});

test('P8 one PyPI name in two spellings stays one record', () => {
  const r = run({ pypi: { Foo_Bar: { blocked_versions: ['1.0.0'], reason: 'curated' } } }, { pip: [pip('GHSA-p8', [['foo-bar', '= 2.0.0']])] });
  assert.deepEqual(Object.keys(r.list.pypi), ['Foo_Bar'], r.log);
  assert.deepEqual(r.list.pypi.Foo_Bar.blocked_versions, ['1.0.0', '2.0.0']);
});

test('P9 reviewed advisories are not asked and make no record', () => {
  const reviewed = [pip('GHSA-p9', [['django', '>= 5.2, < 5.2.20']], { type: 'reviewed' })];
  const r = run({}, { reviewed, pip: [pip('GHSA-p9b', [['bad-all', '> 0']])] });
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
  assert.equal(r.list.pypi.django, undefined);
  assert.doesNotMatch(r.asked, /type=reviewed/);
});

test('P10 npm: a whole-package row blocks all, one version blocks that version, a withdrawn npm row still counts', () => {
  const curated = { blocked_versions: ['3.3.6'], reason: 'curated' };
  const feed = [
    advisory('GHSA-n1', 'npm', [['evil-npm', '>= 0']]),
    advisory('GHSA-n2', 'npm', [['listed-npm', '= 1.2.3']]),
    advisory('GHSA-n3', 'npm', [['one-version-npm', '= 9.9.9']]),
    advisory('GHSA-n4', 'npm', [['pulled-npm', '>= 0']], { withdrawn_at: '2026-12-01T00:00:00Z' }),
  ];
  const r = run({ npm: { 'event-stream': curated, 'listed-npm': { blocked_versions: ['1.0.0'] } } }, { npm: feed });
  assert.deepEqual(r.list.npm['event-stream'], curated, r.log);
  assert.equal(r.list.npm['evil-npm'].blocked_all, true);
  assert.deepEqual(r.list.npm['listed-npm'].blocked_versions, ['1.0.0', '1.2.3'], r.log);
  assert.notEqual(r.list.npm['listed-npm'].blocked_all, true);
  assert.deepEqual(r.list.npm['one-version-npm']?.blocked_versions, ['9.9.9'], r.log);
  assert.notEqual(r.list.npm['one-version-npm']?.blocked_all, true);
  assert.equal(r.list.npm['pulled-npm']?.blocked_all, true, 'npm reads a withdrawn advisory as main does');
});

// N1 to N17: the npm merge rule (card blocklist-npm-feed, PR 1). The feed is still read as before: the newest page only.
const npm = (id, rows, extra) => advisory(id, 'npm', rows, extra);

test('N1 a curated npm record gains the exact versions of an advisory and keeps its reason', () => {
  const stream = { blocked_versions: ['3.3.6'], reason: 'curated', date: '2018-11-26', advisory: 'https://example.invalid/a' };
  const r = run({ npm: { 'event-stream': stream } }, { npm: [npm('GHSA-n21', [['event-stream', '= 3.3.7'], ['event-stream', '= 3.3.8']])] });
  assert.deepEqual(r.list.npm['event-stream'], { ...stream, blocked_versions: ['3.3.6', '3.3.7', '3.3.8'] }, r.log);
});

test('N2 a record that blocks all stays whole and takes the exact version; a whole row on a version record sets blocked_all and keeps the curated reason', () => {
  const all = { blocked_all: true, reason: 'curated all' };
  const some = { blocked_versions: ['1.0.0'], reason: 'curated some' };
  const r = run({ npm: { all, some } }, { npm: [npm('GHSA-n22', [['all', '= 3.0.0'], ['some', '> 0']])] });
  // Counsel T1 (1933): blocked_all, reason, date and advisory stay as they are; only the exact version is added.
  assert.deepEqual(r.list.npm.all, { ...all, blocked_versions: ['3.0.0'] }, r.log);
  assert.equal(r.list.npm.some.blocked_all, true);
  assert.ok(r.list.npm.some.reason.startsWith('curated some'), 'the curated reason stays first (the widening id is appended, row N16)');
});

// Dave, 2026-12-15 ("Block all on a range"): an npm range the list cannot hold as versions blocks the whole package, as before,
// and logs one line. Only a whole-package row or an exact `= V` row is read as such. PyPI keeps its own rule (rows P5, P6, P19).
test('N3 an open or two-sided npm range blocks the whole package and logs one line; an exact row beside it does not narrow it', () => {
  const kept = { blocked_versions: ['1.0.0'], reason: 'curated' };
  const r = run({ npm: { kept } }, { npm: [
    npm('GHSA-n23', [['open-from', '>= 1.0.0']]),
    npm('GHSA-n23b', [['two-sided', '>= 1.0.0, < 2.0.0']]),
    npm('GHSA-n23c', [['kept', '>= 5.0.0']]),
    npm('GHSA-n23d', [['bad-all', '> 0']]),
    npm('GHSA-n23e', [['mixed-range', '= 2.0.0'], ['mixed-range', '>= 3.0.0']]),
  ] });
  assert.equal(r.list.npm['bad-all']?.blocked_all, true, r.log);
  assert.equal(r.list.npm['open-from']?.blocked_all, true, r.log);
  assert.equal(r.list.npm['two-sided']?.blocked_all, true, r.log);
  assert.equal(r.list.npm['mixed-range']?.blocked_all, true, r.log);
  assert.equal(r.list.npm.kept.blocked_all, true, r.log);
  assert.ok(r.list.npm.kept.reason.startsWith('curated'), 'a curated reason is kept first');
  assert.match(r.log, /\[RANGE-BLOCK-ALL\] npm open-from >= 1\.0\.0 \(\S*GHSA-n23\)/);
  assert.match(r.log, /\[RANGE-BLOCK-ALL\] npm two-sided >= 1\.0\.0, < 2\.0\.0 \(\S*GHSA-n23b\)/);
  assert.equal(r.log.split('\n').filter((l) => l.includes('[RANGE-BLOCK-ALL] npm open-from')).length, 1, 'one line per range row');
  assert.doesNotMatch(r.log, /\[SKIPPED-RANGE\] npm/);
  assert.doesNotMatch(r.log, /\[RANGE-BLOCK-ALL\] npm bad-all/, 'a whole-package row is not a range');
});

test('N7 a PyPI open range is still named and not stored, even when an npm open range blocks all in the same run', () => {
  const r = run({}, { pip: [pip('GHSA-n27', [['py-open', '>= 1.0.0']])], npm: [npm('GHSA-n27b', [['npm-open', '>= 1.0.0']])] });
  assert.equal(r.list.pypi['py-open'], undefined, r.log);
  assert.equal(r.list.npm['npm-open']?.blocked_all, true, r.log);
  assert.match(r.log, /\[SKIPPED-RANGE\] pypi py-open/);
});

// N8 to N12: review findings on PR 1 (aegis L1 and L2, critic minors and nits), 2026-12-15.
test('N8 an npm exact row the guard cannot match (not X.Y.Z) blocks the whole package; a full version still blocks that version', () => {
  const r = run({}, { npm: [
    npm('GHSA-n28', [['short-ver', '= 1.0'], ['four-part', '= 1.2.3.4'], ['rc-ver', '= 1.0.0-rc.1'], ['plain-ver', '= 2.0.0']]),
  ] });
  assert.equal(r.list.npm['short-ver']?.blocked_all, true, r.log);
  assert.equal(r.list.npm['four-part']?.blocked_all, true, r.log);
  assert.deepEqual(r.list.npm['rc-ver']?.blocked_versions, ['1.0.0-rc.1'], r.log);
  assert.deepEqual(r.list.npm['plain-ver']?.blocked_versions, ['2.0.0'], r.log);
  assert.match(r.log, /\[RANGE-BLOCK-ALL\] npm short-ver = 1\.0 /);
});

test('N9 a curated npm key in upper case takes the exact row of the lower-case feed name; no second record', () => {
  const r = run({ npm: { 'Mixed-Pkg': { blocked_versions: ['1.0.0'], reason: 'curated' } } }, { npm: [npm('GHSA-n29', [['Mixed-Pkg', '= 2.0.0']])] });
  assert.deepEqual(Object.keys(r.list.npm), ['Mixed-Pkg'], r.log);
  assert.deepEqual(r.list.npm['Mixed-Pkg'].blocked_versions, ['1.0.0', '2.0.0']);
});

test('N10 a second run logs no [RANGE-BLOCK-ALL] line for a package that is already blocked', () => {
  const feeds = { npm: [npm('GHSA-n30', [['open-twice', '>= 1.0.0']])] };
  const first = run({}, feeds);
  assert.match(first.log, /\[RANGE-BLOCK-ALL\] npm open-twice/);
  const second = run({}, feeds, { tree: first.root });
  assert.equal(second.status, 0, second.log);
  assert.equal(second.text, first.text);
  assert.doesNotMatch(second.log, /\[RANGE-BLOCK-ALL\]/);
});

test('N11 a null npm record in the list is replaced by the block, and the run exits 0', () => {
  const r = run({ npm: { broken: null } }, { npm: [npm('GHSA-n31', [['broken', '>= 0']])] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.npm.broken?.blocked_all, true, r.log);
});

test('N12 a range with a line break cannot forge a second log line', () => {
  const r = run({}, { npm: [npm('GHSA-n32', [['forge-pkg', '>= 1.0.0\n  [WITHDRAWN-LISTED] npm victim (x)']])] });
  assert.equal(r.list.npm['forge-pkg']?.blocked_all, true, r.log);
  assert.doesNotMatch(r.log, /^ {2}\[WITHDRAWN-LISTED\] npm victim/m);
});

test('N4 two exact rows give two versions, and the same version twice is stored once', () => {
  const r = run({}, { npm: [
    npm('GHSA-n24', [['pair-pkg', '= 1.0.0'], ['pair-pkg', '= 1.0.1']]),
    npm('GHSA-n24b', [['pair-pkg', '= 1.0.1']]),
  ] });
  assert.deepEqual(r.list.npm['pair-pkg']?.blocked_versions, ['1.0.0', '1.0.1'], r.log);
  assert.notEqual(r.list.npm['pair-pkg'].blocked_all, true);
});

test('N5 a package with a whole row and an exact row in one run is blocked whole; the name is stored in lower case', () => {
  const r = run({}, { npm: [npm('GHSA-n25', [['Mixed-Pkg', '= 2.0.0'], ['Mixed-Pkg', '>= 0']])] });
  assert.equal(r.list.npm['mixed-pkg']?.blocked_all, true, r.log);
  assert.equal(r.list.npm['Mixed-Pkg'], undefined);
});

test('N6 a second npm run leaves the file as it is', () => {
  const feeds = { npm: [npm('GHSA-n26', [['one-ver', '= 4.4.4']]), npm('GHSA-n26b', [['evil-npm', '>= 0']])] };
  const first = run({}, feeds);
  assert.deepEqual(first.list.npm['one-ver']?.blocked_versions, ['4.4.4'], first.log);
  const second = run({}, feeds, { tree: first.root });
  assert.equal(second.status, 0, second.log);
  assert.equal(second.text, first.text);
});

// N13 to N15: counsel HOLD on PR 1125 at ca120be8 (T1, T2, T3), 2026-12-15.
test('N13 an exact version longer than 100 characters is stored whole; only the log text is cut', () => {
  const version = `1.2.3-${'a'.repeat(120)}`;
  const r = run({}, { npm: [npm('GHSA-n33', [['long-ver', `= ${version}`]])], pip: [pip('GHSA-n33p', [['long-py', `= ${'1'.repeat(130)}`]])] });
  assert.deepEqual(r.list.npm['long-ver']?.blocked_versions, [version], r.log);
  assert.notEqual(r.list.npm['long-ver']?.blocked_all, true);
  assert.deepEqual(r.list.pypi['long-py']?.blocked_versions, ['1'.repeat(130)], r.log);
});

test('N14 an exact version of a package keeps its block when a range or whole row comes first, in either order', () => {
  const orders = {
    'react-a': [['react-a', '>= 45.0.0'], ['react-a', '= 32.1.0']],
    'react-b': [['react-b', '= 32.1.0'], ['react-b', '>= 45.0.0']],
    'react-c': [['react-c', '> 0'], ['react-c', '= 32.1.0']],
  };
  const r = run({}, { npm: Object.values(orders).map((rows, i) => npm(`GHSA-n34${i}`, rows)) });
  for (const name of Object.keys(orders)) {
    assert.equal(r.list.npm[name]?.blocked_all, true, `${name}: ${r.log}`);
    assert.deepEqual(r.list.npm[name]?.blocked_versions, ['32.1.0'], `${name}: ${r.log}`);
  }
  assert.deepEqual(r.list.npm['react-a'].blocked_versions, r.list.npm['react-b'].blocked_versions, 'the order changes nothing');
});

test('N14b a record that blocked all before the run keeps blocked_all and its text, and takes the exact version (counsel T1, 1933)', () => {
  const all = { blocked_all: true, reason: 'curated all', date: '2026-01-01', advisory: 'https://github.com/advisories/GHSA-old' };
  const r = run({ npm: { all } }, { npm: [npm('GHSA-n34x', [['all', '>= 2.0.0'], ['all', '= 3.0.0']])] });
  assert.deepEqual(r.list.npm.all, { ...all, blocked_versions: ['3.0.0'] }, r.log);
});

test('N15 a record that is an array, or has a blocked_versions that is not a list, blocks all with one log line and stops nothing', () => {
  const r = run({ npm: { arr: [], 'obj-versions': { blocked_versions: {} }, 'str-versions': { blocked_versions: '1.0.0' } } }, { npm: [
    npm('GHSA-n35', [['arr', '= 1.0.0'], ['obj-versions', '= 1.0.0'], ['str-versions', '= 1.0.0'], ['other-pkg', '= 2.0.0']]),
  ] });
  assert.equal(r.status, 0, r.log);
  for (const name of ['arr', 'obj-versions', 'str-versions']) {
    assert.equal(r.list.npm[name].blocked_all, true, `${name}: ${r.log}`);
    assert.match(r.log, new RegExp(`\\[MALFORMED-RECORD\\] npm ${name}\\b`));
  }
  assert.deepEqual(r.list.npm['other-pkg']?.blocked_versions, ['2.0.0'], r.log);
});

// N16 and N17: Dave's ruling on PR 1125 (E1, E4), 2026-12-15 16:57 CST.
test('N16 an npm record that widens to blocked_all keeps its reason, gains the advisory id, and logs one [WIDENED] line', () => {
  const stream = { blocked_versions: ['3.3.6'], reason: 'curated', date: '2018-11-26', advisory: 'https://example.invalid/a' };
  const r = run({ npm: { 'event-stream': stream, quiet: { blocked_all: true, reason: 'curated all' } } }, { npm: [
    npm('GHSA-n36', [['event-stream', '> 0'], ['quiet', '>= 1.0.0']]),
    npm('GHSA-n36b', [['same-adv', '= 1.0.0'], ['same-adv', '>= 2.0.0']]),
  ] });
  const rec = r.list.npm['event-stream'];
  assert.equal(rec.blocked_all, true, r.log);
  assert.deepEqual(rec.blocked_versions, ['3.3.6'], r.log);
  assert.ok(rec.reason.startsWith('curated'), rec.reason);
  assert.match(rec.reason, /GHSA-n36\b/, 'the widening advisory id is in the reason');
  assert.equal(r.log.split('\n').filter((l) => l.includes('[WIDENED] npm event-stream')).length, 1, r.log);
  assert.deepEqual(r.list.npm.quiet, { blocked_all: true, reason: 'curated all' }, 'a record that blocked all before is not widened');
  assert.doesNotMatch(r.log, /\[WIDENED\] npm quiet/);
  assert.doesNotMatch(r.log, /\[WIDENED\] npm same-adv/, 'one advisory that names a version and a range makes a new record, not a widening');
});

test('N17 an npm exact version with build metadata is stored without it, as the guard reads it, and is not blocked whole', () => {
  const r = run({}, { npm: [npm('GHSA-n37', [['meta-pkg', '= 2.3.4+build.1'], ['meta-pre', '= 1.0.0-rc.1+sha.abc']])] });
  assert.deepEqual(r.list.npm['meta-pkg']?.blocked_versions, ['2.3.4'], r.log);
  assert.notEqual(r.list.npm['meta-pkg']?.blocked_all, true);
  assert.deepEqual(r.list.npm['meta-pre']?.blocked_versions, ['1.0.0-rc.1'], r.log);
  assert.doesNotMatch(r.log, /RANGE-BLOCK-ALL/);
});

// N18 to N21: counsel HOLD on PR 1125 at a89c34e3 (T1 to T4), 2026-12-15 19:49 CST.
test('N18 an exact version lands on a record that already blocked all, on day 2, and a rerun adds nothing (counsel T1)', () => {
  // Day 2 of the scheduled job: day 1 held `react` as blocked_all on auto/blocklist, and the updater starts from that list.
  const held = { blocked_all: true, reason: 'Malicious code in react (GHSA-day1)', date: '2026-12-14', advisory: 'https://github.com/advisories/GHSA-day1' };
  const feeds = { npm: [npm('GHSA-day2', [['react', '= 32.1.0'], ['react', '= 32.1.0']])] };
  const r = run({ npm: { react: held } }, feeds);
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.list.npm.react, { ...held, blocked_versions: ['32.1.0'] }, r.log);
  const again = run({}, feeds, { tree: r.root });
  assert.equal(again.text, r.text, 'a second run changes nothing');
  const pep = run({ pypi: { litellm: { blocked_all: true, reason: 'curated' } } }, { pip: [pip('GHSA-day2p', [['litellm', '= 1.82.7']])] });
  assert.deepEqual(pep.list.pypi.litellm, { blocked_all: true, blocked_versions: ['1.82.7'], reason: 'curated' }, pep.log);
});

test('N19 padding before an exact version cannot cut it: the whole text is trimmed before it is measured (counsel T2)', () => {
  const padded = `${' '.repeat(994)}= 1.2.34`;
  assert.equal(padded.length, 1002);
  const r = run({}, { npm: [npm('GHSA-n39', [['padded', padded]])], pip: [pip('GHSA-n39p', [['padded-py', padded]])] });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.list.npm.padded?.blocked_versions, ['1.2.34'], `the trimmed row is a plain exact version: ${r.log}`);
  assert.notEqual(r.list.npm.padded?.blocked_all, true);
  assert.deepEqual(r.list.pypi['padded-py']?.blocked_versions, ['1.2.34'], r.log);
  const long = `= 1.2.34${' '.repeat(1002)}|| = 2.0.0`;
  const r2 = run({}, { npm: [npm('GHSA-n39b', [['over', long]])] });
  assert.equal(r2.list.npm.over?.blocked_all, true, `a real over-long range still blocks the whole package: ${r2.log}`);
  assert.equal(r2.list.npm.over?.blocked_versions, undefined, r2.log);
});

test('N20 a malformed record keeps its text pins when it is replaced, and the run goes on (counsel T3)', () => {
  const r = run({ npm: { mixed: { blocked_versions: ['1.0.0', null, 7], reason: 'curated' }, mixedwhole: { blocked_versions: ['2.0.0', {}] } } }, { npm: [
    npm('GHSA-n40', [['mixed', '= 1.2.0'], ['mixedwhole', '> 0'], ['other-pkg', '= 3.0.0']]),
  ] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.npm.mixed.blocked_all, true, r.log);
  assert.deepEqual(r.list.npm.mixed.blocked_versions, ['1.0.0', '1.2.0'], r.log);
  assert.equal(r.list.npm.mixedwhole.blocked_all, true, r.log);
  assert.deepEqual(r.list.npm.mixedwhole.blocked_versions, ['2.0.0'], r.log);
  assert.match(r.log, /\[MALFORMED-RECORD\] npm mixed\b/);
  assert.deepEqual(r.list.npm['other-pkg']?.blocked_versions, ['3.0.0'], r.log);
});

test('N21 a reason that is not text cannot stop the run, and an advisory url with a trailing slash still names its id (counsel T4)', () => {
  const r = run({ npm: { weird: { blocked_versions: ['3.3.6'], reason: { toString: null } }, num: { blocked_versions: ['1.0.0'], reason: 12 } } }, { npm: [
    npm('GHSA-n41', [['weird', '> 0']], { html_url: 'https://github.com/advisories/GHSA-n41/' }),
    npm('GHSA-n41b', [['num', '>= 1.0.0'], ['other-pkg', '= 2.0.0']]),
  ] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.npm.weird.blocked_all, true, r.log);
  assert.equal(typeof r.list.npm.weird.reason, 'string', r.log);
  assert.match(r.list.npm.weird.reason, /\[widened by GHSA-n41\]/, r.list.npm.weird.reason);
  assert.equal(r.list.npm.num.blocked_all, true, r.log);
  assert.equal(typeof r.list.npm.num.reason, 'string', r.log);
  assert.deepEqual(r.list.npm['other-pkg']?.blocked_versions, ['2.0.0'], r.log);
});

test('N22 a record whose blocked_all is not true or false is malformed: it blocks all, keeps its text pins, and logs one line (counsel T3, 1933)', () => {
  const r = run({ npm: { odd: { blocked_all: 'yes', blocked_versions: ['1.0.0'], reason: 'curated' }, odd2: { blocked_all: 1 } } }, { npm: [
    npm('GHSA-n42', [['odd', '= 2.0.0'], ['odd2', '= 2.0.0']]),
  ] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.npm.odd.blocked_all, true, r.log);
  assert.deepEqual(r.list.npm.odd.blocked_versions, ['1.0.0', '2.0.0'], r.log);
  assert.equal(r.list.npm.odd2.blocked_all, true, r.log);
  assert.match(r.log, /\[MALFORMED-RECORD\] npm odd\b/);
  assert.match(r.log, /\[MALFORMED-RECORD\] npm odd2\b/);
});

test('N23 a listed record that widens because its own advisory gained a range row logs [WIDENED] too (counsel Chair note, 1933)', () => {
  const own = { blocked_versions: ['1.0.0'], reason: 'curated', date: '2026-12-01', advisory: 'https://github.com/advisories/GHSA-n43' };
  const r = run({ npm: { 'same-adv': own } }, { npm: [npm('GHSA-n43', [['same-adv', '>= 2.0.0']])] });
  assert.equal(r.list.npm['same-adv'].blocked_all, true, r.log);
  assert.equal(r.log.split('\n').filter((l) => l.includes('[WIDENED] npm same-adv')).length, 1, r.log);
  assert.ok(r.list.npm['same-adv'].reason.startsWith('curated'), r.list.npm['same-adv'].reason);
});

test('P11 a second run leaves the file as it is', () => {
  const feeds = { pip: [pip('GHSA-p11', [['lib-python-v1-7', '= 1.7.1']]), pip('GHSA-p11b', [['bad-all', '> 0']])] };
  const first = run({}, feeds);
  assert.ok(first.list.pypi['lib-python-v1-7'], first.log);
  const second = run({}, feeds, { tree: first.root });
  assert.equal(second.status, 0, second.log);
  assert.equal(second.text, first.text);
});

test('P12 a page that fails every retry exits 1', () => {
  const r = run({}, { npm: [advisory('GHSA-n12', 'npm', [['evil-npm', '>= 0']])] }, { env: { GH_FAIL: 'pip' } });
  assert.equal(r.status, 1, r.log);
});

test('P12b a failed npm page exits 1', () => {
  const r = run({}, { pip: [pip('GHSA-p12b', [['bad-all', '> 0']])] }, { env: { GH_FAIL: 'npm' } });
  assert.equal(r.status, 1, r.log);
});

test('P13 --only pypi does not read or write npm', () => {
  const r = run({}, { npm: [advisory('GHSA-n13', 'npm', [['evil-npm', '>= 0']])], pip: [pip('GHSA-p13', [['bad-all', '> 0']])] }, { args: ['--apply', '--only', 'pypi'] });
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
  assert.deepEqual(r.list.npm, {});
  assert.doesNotMatch(r.asked, /ecosystem=npm/);
});

test('P14 the second PyPI page is read through the cursor in the Link header', () => {
  const r = run({}, { pip: [pip('GHSA-p14a', [['newest', '> 0']])], pipNext: [pip('GHSA-p14b', [['older', '> 0']])] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.pypi.newest?.blocked_all, true, r.log);
  assert.equal(r.list.pypi.older?.blocked_all, true, r.log);
  assert.match(r.log, /PyPI malware advisories found: 2\b/);
  assert.match(r.asked, /after=Y3Vy%3D%3D/);
  assert.doesNotMatch(r.asked, /ecosystem=pip[^\n]*[?&]page=/);
});

test('P15 a cursor that repeats itself stops the run with a named error', () => {
  const r = run({}, { pip: [pip('GHSA-p15a', [['newest', '> 0']])], pipNext: [pip('GHSA-p15b', [['older', '> 0']])], loop: true });
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /\[CURSOR-LOOP\]/);
  assert.ok(r.asked.split('\n').filter((u) => u.includes('ecosystem=pip')).length <= 2, r.asked);
});

const HOSTILE_LINKS = [
  ['another host', 'https://evil.example/advisories?after=abc'],
  ['another path', 'https://api.github.com/user?after=abc'],
  ['shell text', 'https://api.github.com/advisories?after=x" & echo pwned & rem "'],
  ['no cursor', 'https://api.github.com/advisories?type=malware'],
];
for (const [label, link] of HOSTILE_LINKS) {
  test(`P16 a next link with ${label} is not followed`, () => {
    const r = run({}, { pip: [pip('GHSA-p16', [['newest', '> 0']])], link });
    assert.equal(r.status, 1, r.log);
    assert.match(r.log, /\[CURSOR-BAD\]/);
    assert.equal(r.asked.split('\n').filter((u) => u.includes('ecosystem=pip') || u.includes('evil') || u.includes('/user')).length, 1, r.asked);
  });
}

test('P17 npm names __proto__ and constructor freeze nothing and pollute nothing', () => {
  const lightning = { blocked_versions: ['1.0.0'], reason: 'curated' };
  const r = run({ pypi: { lightning } }, {
    npm: [advisory('GHSA-n17', 'npm', [['__proto__', '>= 0']]), advisory('GHSA-n18', 'npm', [['constructor', '>= 0']])],
    pip: [pip('GHSA-p17', [['lightning', '= 2.6.2']])],
  });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(r.list.pypi.lightning.blocked_versions, ['1.0.0', '2.6.2'], r.log);
  assert.ok(Object.hasOwn(r.list.npm, 'constructor'), r.log);
  assert.equal(r.list.npm.constructor.blocked_all, true);
});

test('P18 advisory text is stored short and without control characters', () => {
  const summary = 'Malicious code in x\r\n\u001b[31m NOTE ' + 'y'.repeat(600);
  const r = run({}, { pip: [pip('GHSA-p18', [['noisy', '> 0']], { summary })] });
  const { reason } = r.list.pypi.noisy;
  assert.ok(reason.length <= 160, String(reason.length));
  assert.doesNotMatch(reason, /[\u0000-\u001f\u007f]/);
  assert.match(reason, /\(GHSA-p18\)$/);
});

test('P19 a range the guard cannot match is not stored; > 0.0 is the whole package', () => {
  const r = run({}, { pip: [pip('GHSA-p19', [['odd-one', '=1.0,=2.0'], ['odd-two', '==1.0'], ['all-zero', '> 0.0']])] });
  assert.equal(r.list.pypi['odd-one'], undefined, r.log);
  assert.equal(r.list.pypi['odd-two'], undefined, r.log);
  assert.equal(r.list.pypi['all-zero']?.blocked_all, true, r.log);
  assert.match(r.log, /\[SKIPPED-RANGE\].*odd-two/);
});

test('P20 a listed record whose advisory is now withdrawn is named and left alone', () => {
  const fim = { blocked_versions: ['1.1.0'], reason: 'r', date: '2026-12-13', advisory: 'https://github.com/advisories/GHSA-p20' };
  const r = run({ pypi: { 'argus-fim': fim } }, { pip: [pip('GHSA-p20', [['argus-fim', '= 1.1.0']], { withdrawn_at: '2026-12-14T06:30:00Z' })] });
  assert.match(r.log, /\[WITHDRAWN-LISTED\].*argus-fim/);
  assert.deepEqual(r.list.pypi['argus-fim'], fim);
});

test('P21 a whole-package record stays whole and takes the exact version; a whole-package row keeps a curated reason', () => {
  const all = { blocked_all: true, reason: 'curated all' };
  const some = { blocked_versions: ['1.0.0'], reason: 'curated some' };
  const r = run({ pypi: { all, some } }, { pip: [pip('GHSA-p21', [['all', '= 3.0.0'], ['some', '> 0']])] });
  assert.deepEqual(r.list.pypi.all, { ...all, blocked_versions: ['3.0.0'] }, r.log);
  assert.equal(r.list.pypi.some.blocked_all, true);
  assert.equal(r.list.pypi.some.reason, 'curated some');
});

test('P22 a row with a bad name does not stop the other rows', () => {
  const bad = pip('GHSA-p22', [['x', '> 0']]);
  bad.vulnerabilities[0].package.name = 5;
  const r = run({}, { pip: [bad, pip('GHSA-p22b', [['bad-all', '> 0']])] });
  assert.equal(r.status, 0, r.log);
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
});

// N24 to N28: counsel 0751 on head 60c93f24 (2026-12-16). N24 is the updater; N25 to N28 run the real blocklist-gate.mjs
// in a temp git repo, as the scheduled job runs it after the updater.
test('N24 two advisories on one new package in one run: the second one widens it, logs [WIDENED] and keeps its id (counsel E1, 0751)', () => {
  const r = run({}, { npm: [npm('GHSA-e1b', [['dual-adv', '= 2.0.0']]), npm('GHSA-e1a', [['dual-adv', '> 0']])] });
  assert.equal(r.status, 0, r.log);
  const rec = r.list.npm['dual-adv'];
  assert.equal(rec.blocked_all, true, r.log);
  assert.match(rec.reason, /\[widened by GHSA-e1a\]/, rec.reason);
  assert.equal(r.log.split('\n').filter((l) => l.includes('[WIDENED] npm dual-adv')).length, 1, r.log);
});

const GATE = resolve(HERE, '..', '.claude', 'scripts', 'scheduled', 'blocklist-gate.mjs');
const GATE_LIST = '.claude/hooks/src/shared/malicious-packages.json';
const SUFFIX = '[widened by GHSA-wide]';

/** A temp git repo whose commits each hold one version of the list. Returns the repo and the sha of each commit, in order. */
function gateRepo(lists) {
  const repo = mkdtempSync(join(tmpdir(), 'ccv3-blocklist-gate-'));
  const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  mkdirSync(join(repo, dirname(GATE_LIST)), { recursive: true });
  const shas = lists.map((list, i) => {
    writeFileSync(join(repo, GATE_LIST), `${JSON.stringify({ npm: {}, pypi: {}, ...list }, null, 2)}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', `list ${i}`);
    return git('rev-parse', 'HEAD').stdout.trim();
  });
  return { repo, shas, git };
}
const gate = (args) => {
  const r = spawnSync('node', [GATE, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return { status: r.status, log: (r.stdout ?? '') + (r.stderr ?? '') };
};
const readList = (repo) => JSON.parse(readFileSync(join(repo, GATE_LIST), 'utf8'));

test('N25 merge: a widened record keeps its [widened by] id when main moved on since the split (counsel T1, 0751)', () => {
  const stream = { blocked_versions: ['3.3.6'], reason: 'curated' };
  const { repo, shas } = gateRepo([
    { npm: { 'event-stream': stream } },
    { npm: { 'event-stream': { blocked_all: true, ...stream, reason: `curated ${SUFFIX}` } } },
    { npm: { 'event-stream': stream, 'other-pkg': { blocked_versions: ['2.0.0'] } } },
  ]);
  const [base, branch, main] = [shas[0], shas[1], shas[2]];
  // The branch commit sits after the base in this repo; merge reads the three lists by sha only.
  const r = gate(['merge', repo, base, branch, main]);
  assert.equal(r.status, 0, r.log);
  const rec = readList(repo).npm['event-stream'];
  assert.equal(rec.blocked_all, true, r.log);
  assert.ok(rec.reason.startsWith('curated'), rec.reason);
  assert.ok(rec.reason.includes(SUFFIX), `the widening id is lost: ${rec.reason}`);
  assert.ok(readList(repo).npm['other-pkg'], 'what main added stays');
});

test('N26 carry: a widened record keeps its [widened by] id when the last run left it pending (counsel T1, 0751)', () => {
  const stream = { blocked_versions: ['3.3.6'], reason: 'curated' };
  const { repo, shas } = gateRepo([{ npm: { 'event-stream': stream } }]);
  const overlay = join(repo, 'overlay.json');
  const pending = { blocked_all: true, blocked_versions: ['3.3.6'], reason: `curated ${SUFFIX}` };
  writeFileSync(overlay, JSON.stringify({ npm: {}, pypi: {}, pending: { npm: { 'event-stream': pending }, pypi: {} } }));
  const r = gate(['carry', repo, overlay, shas[0]]);
  assert.equal(r.status, 0, r.log);
  const rec = readList(repo).npm['event-stream'];
  assert.equal(rec.blocked_all, true, r.log);
  assert.ok(rec.reason.includes(SUFFIX), `the widening id is lost: ${rec.reason}`);
});

test('N27 check: a null record that the updater repaired does not stop the gate; other blocks reach the overlay (counsel T2, 0751)', () => {
  const before = { npm: { broken: null } };
  const { repo, shas } = gateRepo([before]);
  const after = { npm: { broken: { blocked_all: true, reason: 'repaired' }, 'other-pkg': { blocked_versions: ['2.0.0'] } } };
  writeFileSync(join(repo, GATE_LIST), `${JSON.stringify({ pypi: {}, ...after }, null, 2)}\n`);
  writeFileSync(join(repo, 'start.json'), JSON.stringify({ npm: { broken: null }, pypi: {} }));
  writeFileSync(join(repo, 'names.json'), JSON.stringify(['react']));
  writeFileSync(join(repo, 'guard.json'), JSON.stringify({ npm: {}, pypi: {} }));
  const overlay = join(repo, 'out', 'overlay.json');
  const r = gate(['check', repo, shas[0], join(repo, 'start.json'), overlay, join(repo, 'names.json'), join(repo, 'stats.json'), join(repo, 'guard.json')]);
  assert.equal(r.status, 0, r.log);
  assert.doesNotMatch(r.log, /TypeError/);
  assert.deepEqual(JSON.parse(readFileSync(overlay, 'utf8')).npm['other-pkg']?.blocked_versions, ['2.0.0'], r.log);
});

test('N28 carry: a null record in the list and in main history does not stop the carry (counsel T2, 0751)', () => {
  const { repo, shas } = gateRepo([
    { npm: { broken: null } },
    { npm: { broken: null, 'touch-pkg': { blocked_versions: ['1.0.0'] } } },
  ]);
  const overlay = join(repo, 'overlay.json');
  writeFileSync(overlay, JSON.stringify({ npm: {}, pypi: {}, main: shas[0], pending: { npm: { broken: { blocked_all: true, reason: 'repaired' } }, pypi: {} } }));
  const r = gate(['carry', repo, overlay, shas[1]]);
  assert.equal(r.status, 0, r.log);
  assert.doesNotMatch(r.log, /TypeError/);
});

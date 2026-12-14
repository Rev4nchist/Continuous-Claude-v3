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
//   P10 the npm path changes
//   P11 a second run changes the file again
//   P12 a failed page exits 0
//   P13 --only pypi still reads or writes npm
//   P14 the PyPI feed is read by page number, which GitHub ignores, so only the newest page is read
//   P15 a cursor that repeats itself makes the run loop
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
  process.stdout.write('HTTP/2.0 200 OK\\r\\n' + next + '\\r\\n' + rows);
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
  const r = run({ pypi: { 'foo-bar': { blocked_versions: ['1.0.0'], reason: 'curated' } } }, { pip: [pip('GHSA-p8', [['Foo_Bar', '= 2.0.0']])] });
  assert.deepEqual(Object.keys(r.list.pypi), ['foo-bar'], r.log);
  assert.deepEqual(r.list.pypi['foo-bar'].blocked_versions, ['1.0.0', '2.0.0']);
});

test('P9 reviewed advisories are not asked and make no record', () => {
  const reviewed = [pip('GHSA-p9', [['django', '>= 5.2, < 5.2.20']], { type: 'reviewed' })];
  const r = run({}, { reviewed, pip: [pip('GHSA-p9b', [['bad-all', '> 0']])] });
  assert.equal(r.list.pypi['bad-all']?.blocked_all, true, r.log);
  assert.equal(r.list.pypi.django, undefined);
  assert.doesNotMatch(r.asked, /type=reviewed/);
});

test('P10 npm output is unchanged', () => {
  const curated = { blocked_versions: ['3.3.6'], reason: 'curated' };
  const r = run({ npm: { 'event-stream': curated } }, { npm: [advisory('GHSA-n1', 'npm', [['evil-npm', '>= 0']])] });
  assert.deepEqual(r.list.npm['event-stream'], curated, r.log);
  assert.equal(r.list.npm['evil-npm'].blocked_all, true);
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

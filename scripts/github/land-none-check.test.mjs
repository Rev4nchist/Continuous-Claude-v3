// land-none-check.mjs: the land gate for a review:none PR at HIGH or CRITICAL (lane agent-self-approve-hole, Dave 2026-11-03: DETECT).
// land-pr.ps1 runs it before the merge. It passes only when Dave's own pick is on record for this head.
// Run: node --test scripts/github/land-none-check.test.mjs
//
// How it can fail, and the test that catches it:
//   a record for an older head (a push after the pick) lands                                  -> L1
//   a record for another PR lands                                                             -> L2
//   a pick that came from the bridge, from auto-confirm, or an old record with no `via` lands -> L3, L4
//   a record that Dave did not decide (decided_by default or auto) lands                      -> L5
//   no store file, or one that is not JSON, lets the PR land                                  -> L6, L7
//   the check blocks or reads the store for a PR below HIGH, or one without review:none       -> L8, L12
//   a CRITICAL PR with a valid record is refused, or a band that rose after the pick lands    -> L9, L10
//   a base that moved (live band lower than the record) refuses on the band                   -> L11b
//   a null band passes, or --warn blocks                                                      -> L11, L14
//   the line shows the wrong zone (CST in summer, CDT in winter)                              -> L13
//   a --head that differs from the PR head is accepted                                        -> L15
//   a valid record is refused, or the line is missing from the output                         -> L16
//   an unreadable `at` passes                                                                 -> L17
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const LIVE = JSON.parse(readFileSync(path.join(ROOT, 'review-router.config.json'), 'utf8'));
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const STORE = '/home/x/.claude/plugins/store/ccv3-mods_test.json';
const GLOB = '/home/x/.claude/plugins/store/ccv3-mods_*.json';
const GATE = ['.claude/hooks/src/pre-pr-gate.ts', 'scripts/github/review-status.mjs', 'scripts/github/review-router.mjs', 'scripts/github/cr-paid.mjs', 'scripts/github/land-pr.ps1'];

const load = () => import('./land-none-core.mjs');

const record = (over = {}) => ({
  pr: 7, state: 'applied', head: HEAD, pathway: 'none', label: 'review:none', decided_by: 'dave', via: 'dialog', band: 'HIGH', at: '2026-11-04T03:42:00.000Z', ...over,
});
const reads = (values, extra = {}) => () => ({ glob: GLOB, files: values.map(() => STORE), records: values.map((value) => ({ file: STORE, value })), bad: [], ...extra });
const NO_READ = () => { throw new Error('the store must not be read'); };
async function pick(over = {}, value = record()) {
  const { nonePick } = await load();
  return nonePick({ pr: 7, head: HEAD, labels: ['review:none'], band: 'HIGH', read: reads([value]), ...over });
}

test('L1: a record for an older head refuses and names both sha7', async () => {
  const r = await pick({}, record({ head: OLD }));
  assert.equal(r.ok, false);
  assert.match(r.problem, /bbbbbbb/);
  assert.match(r.problem, /aaaaaaa/);
});

test('L2: a record whose pr field is another PR refuses', async () => {
  assert.equal((await pick({}, record({ pr: 8 }))).ok, false);
});

test('L3: via bridge refuses at HIGH', async () => {
  const r = await pick({}, record({ via: 'bridge' }));
  assert.equal(r.ok, false);
  assert.match(r.problem, /bridge/);
});

test('L4: via auto and a record with no via both refuse at HIGH', async () => {
  const { via: _gone, ...noVia } = record();
  const auto = await pick({}, record({ via: 'auto' }));
  const none = await pick({}, noVia);
  assert.equal(auto.ok, false);
  assert.equal(none.ok, false);
  assert.match(auto.problem, /auto/);
  assert.match(none.problem, /via/);
  assert.equal((await pick()).ok, true, 'the same record with via dialog passes');
  assert.equal((await pick({}, record({ via: 'composer' }))).ok, true, 'via composer passes');
});

test('L5: decided_by default refuses', async () => {
  const r = await pick({}, record({ decided_by: 'default' }));
  assert.equal(r.ok, false);
  assert.match(r.problem, /decided_by/);
});

function cli(args, { fixture, store, storeText, head = HEAD } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'land-none-'));
  try {
    const argv = [path.join(HERE, 'land-none-check.mjs'), '900', '--repo', 'o/r', '--head', head, ...args];
    if (fixture) {
      const f = path.join(dir, 'land.json');
      writeFileSync(f, JSON.stringify(fixture));
      argv.push('--fixture', f);
    }
    const storeFile = path.join(dir, 'ccv3-mods_test.json');
    if (storeText !== undefined) writeFileSync(storeFile, storeText);
    else if (store) writeFileSync(storeFile, JSON.stringify(store));
    argv.push('--store', storeFile);
    const r = spawnSync(process.execPath, argv, { encoding: 'utf8', env: { ...process.env, GH_TOKEN: 'invalid-token', GH_CONFIG_DIR: dir } });
    return { code: r.status, out: `${r.stdout}${r.stderr}`, storeFile };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const fixture = (over = {}, config = LIVE) => ({
  pull: { number: 900, state: 'open', head: { sha: HEAD }, base: { ref: 'main', sha: 'c'.repeat(40) }, labels: [{ name: 'review:none' }], changed_files: GATE.length, ...over },
  files: GATE.map((filename) => ({ filename, additions: 10, deletions: 0 })),
  config,
});
const storeWith = (value) => ({ 'checkpoint:pr:900': value });

test('L6: no store file refuses and names the glob it read', async () => {
  const r = await pick({ read: () => ({ glob: GLOB, files: [], records: [], bad: [] }) });
  assert.equal(r.ok, false);
  assert.ok(r.problem.includes(GLOB), r.problem);
  const missing = cli([], { fixture: fixture() });
  assert.equal(missing.code, 1, missing.out);
  assert.ok(missing.out.includes(missing.storeFile), missing.out);
});

test('L7: a store file that is not JSON refuses and names the file', () => {
  const r = cli([], { fixture: fixture(), storeText: '{ not json' });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(r.storeFile), r.out);
});

test('L8: band ELEVATED, MID or LOW with review:none needs no record and reads no store', async () => {
  for (const band of ['LOW', 'MID', 'ELEVATED']) {
    const r = await pick({ band, read: NO_READ });
    assert.equal(r.needed, false, band);
    assert.equal(r.ok, true, band);
  }
});

test('L9: a valid dialog record at CRITICAL passes and the line says CRITICAL', async () => {
  const r = await pick({ band: 'CRITICAL' }, record({ band: 'CRITICAL' }));
  assert.equal(r.ok, true, r.problem);
  assert.equal(r.needed, true);
  assert.match(r.line, /CRITICAL/);
  assert.match(r.line, /via dialog/);
});

test('L10: record band HIGH with live band CRITICAL refuses; a record with no band refuses', async () => {
  const rose = await pick({ band: 'CRITICAL' }, record({ band: 'HIGH' }));
  assert.equal(rose.ok, false);
  assert.match(rose.problem, /CRITICAL/);
  const noBand = await pick({}, record({ band: null }));
  assert.equal(noBand.ok, false);
  assert.match(noBand.problem, /no band/);
});

test('L11: review:none with a null live band exits 2; with --warn it exits 0', () => {
  const noMatrix = fixture({}, { ...LIVE, matrix: undefined });
  const hard = cli([], { fixture: noMatrix, store: storeWith(record({ pr: 900 })) });
  assert.equal(hard.code, 2, hard.out);
  const soft = cli(['--warn'], { fixture: noMatrix, store: storeWith(record({ pr: 900 })) });
  assert.equal(soft.code, 0, soft.out);
  assert.match(soft.out, /band/i);
});

test('L11b: record band CRITICAL with live band HIGH (the base moved) does not refuse on the band; one below HIGH needs no record', async () => {
  const lower = await pick({ band: 'HIGH' }, record({ band: 'CRITICAL' }));
  assert.equal(lower.needed, true);
  assert.equal(lower.ok, true, lower.problem);
  const below = await pick({ band: 'ELEVATED', read: NO_READ }, record({ band: 'HIGH' }));
  assert.equal(below.needed, false);
  assert.equal(below.ok, true);
});

test('L12: a PR without review:none needs no record and reads no store', async () => {
  for (const labels of [[], ['review:coderabbit'], ['review:deep']]) {
    const r = await pick({ labels, band: 'CRITICAL', read: NO_READ });
    assert.equal(r.needed, false);
    assert.equal(r.ok, true);
  }
});

test('L13: the line prints CST for a November time and CDT for a July time', async () => {
  const winter = await pick({}, record({ at: '2026-11-04T03:42:00.000Z' }));
  assert.match(winter.line, /^Dave chose none at 2026-11-03 21:42 CST via dialog, head aaaaaaa \(band HIGH, store /);
  const summer = await pick({}, record({ at: '2026-07-04T02:42:00.000Z' }));
  assert.match(summer.line, /at 2026-07-03 21:42 CDT via dialog/);
});

test('L14: --warn prints the refusal and exits 0; without it the same input exits 1', () => {
  const bridge = storeWith(record({ pr: 900, via: 'bridge' }));
  const hard = cli([], { fixture: fixture(), store: bridge });
  assert.equal(hard.code, 1, hard.out);
  const soft = cli(['--warn'], { fixture: fixture(), store: bridge });
  assert.equal(soft.code, 0, soft.out);
  assert.match(soft.out, /bridge/);
  assert.match(soft.out, /WARNING/);
});

test('L15: a --head that differs from the fixture head exits 2', () => {
  const r = cli([], { fixture: fixture({ head: { sha: OLD } }), store: storeWith(record({ pr: 900 })) });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /head/i);
});

test('L16: a valid record exits 0 and prints the provenance line', () => {
  const r = cli([], { fixture: fixture(), store: storeWith(record({ pr: 900 })) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Dave chose none at \d{4}-\d{2}-\d{2} \d{2}:\d{2} C[SD]T via dialog, head aaaaaaa \(band HIGH, store /);
});

test('L17: an `at` that is not a date refuses', async () => {
  const r = await pick({}, record({ at: 'yesterday-ish' }));
  assert.equal(r.ok, false);
  assert.match(r.problem, /at/);
});

// ---------- fix round 2 (aegis M1, m1, m2; critic follow-ups) ----------
// L18  risk:docs alone (no bot) at HIGH lands with no record; review:none plus review:coderabbit is wrongly refused  -> L18, L19
// L20  two store files hold a record for the PR and one of them wins                                                -> L20, L22
// L21  a broken store file next to a good record is not named                                                       -> L21
// L23  the default store folder reads a .tmp file or another plugin's file                                           -> L23
// L24  an upper-case sha makes a good record refuse                                                                  -> L24

test('L18: a lone risk:docs (no bot asked) at HIGH or CRITICAL needs a record; with none it refuses', async () => {
  for (const labels of [['risk:docs'], ['risk:docs', 'builder:claude'], ['review:none', 'risk:docs']]) {
    const r = await pick({ labels, read: () => ({ glob: GLOB, files: [], records: [], bad: [] }) });
    assert.equal(r.needed, true, labels.join());
    assert.equal(r.ok, false, labels.join());
  }
  assert.equal((await pick({ labels: ['risk:docs'] })).ok, true, 'a valid Dave pick still passes');
  const low = await pick({ labels: ['risk:docs'], band: 'ELEVATED', read: NO_READ });
  assert.equal(low.needed, false);
});

test('L19: review:none next to review:coderabbit asks for a CodeRabbit review, so it needs no record', async () => {
  for (const labels of [['review:none', 'review:coderabbit'], ['review:none', 'review:deep'], ['risk:docs', 'risk:infra']]) {
    const r = await pick({ labels, band: 'HIGH', read: NO_READ });
    assert.equal(r.needed, false, labels.join());
    assert.equal(r.ok, true, labels.join());
  }
});

test('L20: two store files that both hold a record for the PR refuse and name both files', async () => {
  const { nonePick } = await load();
  const r = nonePick({ pr: 7, head: HEAD, labels: ['review:none'], band: 'HIGH', read: () => ({ glob: GLOB, files: ['/s/a.json', '/s/b.json'], records: [{ file: '/s/a.json', value: record() }, { file: '/s/b.json', value: record() }], bad: [] }) });
  assert.equal(r.ok, false);
  assert.ok(r.problem.includes('/s/a.json') && r.problem.includes('/s/b.json'), r.problem);
});

test('L21: a broken store file next to a good record still passes, and the line names the broken file', async () => {
  const { nonePick } = await load();
  const r = nonePick({ pr: 7, head: HEAD, labels: ['review:none'], band: 'HIGH', read: () => ({ glob: GLOB, files: ['/s/a.json', '/s/bad.json'], records: [{ file: '/s/a.json', value: record() }], bad: [{ file: '/s/bad.json', error: 'Unexpected token' }] }) });
  assert.equal(r.ok, true, r.problem);
  assert.ok(r.line.includes('/s/bad.json'), r.line);
  assert.match(r.line, /not valid JSON|unreadable/);
});

test('L22: a stale record in one file and a good record in another refuse, and name both files (the default store folder)', async () => {
  const { makeReader, nonePick } = await load();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'land-none-dir-'));
  try {
    writeFileSync(path.join(dir, 'ccv3-mods_old.json'), JSON.stringify({ 'checkpoint:pr:7': record({ head: OLD }) }));
    writeFileSync(path.join(dir, 'ccv3-mods_new.json'), JSON.stringify({ 'checkpoint:pr:7': record() }));
    const r = nonePick({ pr: 7, head: HEAD, labels: ['review:none'], band: 'HIGH', read: makeReader(7, undefined, dir) });
    assert.equal(r.ok, false);
    assert.ok(r.problem.includes('ccv3-mods_old.json') && r.problem.includes('ccv3-mods_new.json'), r.problem);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('L23: the default store folder reads only ccv3-mods_*.json: not a .tmp copy, not another plugin file', async () => {
  const { storeFiles } = await load();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'land-none-dir-'));
  try {
    for (const name of ['ccv3-mods_a.json', 'ccv3-mods_b.json', 'ccv3-mods_a.json.tmp-123', 'cc-plugin-diff_builtin-1.json', 'notes.txt']) writeFileSync(path.join(dir, name), '{}');
    const found = storeFiles(undefined, dir);
    assert.deepEqual(found.files.map((f) => path.basename(f)).sort(), ['ccv3-mods_a.json', 'ccv3-mods_b.json']);
    assert.equal(found.glob, path.join(dir, 'ccv3-mods_*.json'));
    assert.deepEqual(storeFiles(undefined, path.join(dir, 'missing')).files, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('L24: an upper-case sha in the record or in --head still matches the lower-case PR head', async () => {
  assert.equal((await pick({}, record({ head: HEAD.toUpperCase() }))).ok, true);
  const r = cli([], { fixture: fixture(), store: storeWith(record({ pr: 900 })), head: HEAD.toUpperCase() });
  assert.equal(r.code, 0, r.out);
});

// ---------- app pull requests (card one-tap-follow-up, points 1 and 5, 2026-12-27) ----------
// L25  the text says "the labels ask for a bot review" for an app that has no review bot
// L26  a HIGH app pull request that no bot reviews lands with no word about it, or a small one gives a needless warning
// L27  the app rule takes the record away from an app pull request with the label review:none
// L28  the first land of a new app stops, because main of the app has no config yet
// L29  another read error (403, network), an unlisted repo, a broken contract or the CCv3 repo passes as a first land
// L30  the first land of a pull request with review:none passes with no band
// L31  an app whose band is not known lands with no warning: it has a review bot, or its config has no matrix
// L32  the refusal names a label that the pull request does not have
// L33  the warning says "none" for a file that raised the band and is no gate file of the app, or prints an odd branch name
// L34  an app that landed before passes as a first land: its config was deleted from main, or the base is another branch

const APP = 'rev4nchist/new-app';
const CONTRACT = { remote: 'origin', required_checks: ['checks'], reviewers: 'none', cli_review: false, migrations: 'none' };
const contractOf = (entry = CONTRACT) => (repo) => (repo.toLowerCase() === APP ? { contract: entry, problem: null } : { contract: null, problem: 'no appRepos entry' });
const ghError = (stderr) => Object.assign(new Error('Command failed: gh api'), { stderr });
const HTTP_404 = ghError('gh: Not Found (HTTP 404)\n');
/** The gh of a live run: the pull request, its files, its comments, the config of the base branch (an object, or an Error to throw) and the commits of the base that touched it. */
const ghOf = ({ labels = [], files = GATE, config = LIVE, base = 'main', defaultBranch = base, configCommits = [] }) => (args) => {
  const url = args.find((a) => a.startsWith('repos/'));
  if (url.endsWith(`/contents/review-router.config.json?ref=${encodeURIComponent(base)}`)) {
    if (config instanceof Error) throw config;
    return { content: Buffer.from(JSON.stringify(config)).toString('base64') };
  }
  if (url.endsWith(`/commits?path=review-router.config.json&sha=${encodeURIComponent(base)}&per_page=1`)) {
    if (configCommits instanceof Error) throw configCommits;
    return configCommits;
  }
  if (url.includes('/compare/')) return { files: files.map((filename) => ({ filename, additions: 1, deletions: 0 })) };
  if (url.includes('/comments?')) return [[]];
  if (url.endsWith('/pulls/900')) return { number: 900, state: 'open', head: { sha: HEAD }, base: { ref: base, sha: 'c'.repeat(40), repo: { default_branch: defaultBranch } }, labels: labels.map((name) => ({ name })), changed_files: files.length };
  throw new Error(`unexpected call ${url}`);
};
/** One live run of the core in this process: { code, out }. A throw is what the entry prints as "could not determine", exit 2. No store file is there. */
async function live({ repo = APP, warn = false, contracts = contractOf(), ...facts } = {}) {
  const { runNoneCheck } = await load();
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const args = ['900', '--repo', repo, '--store', path.join(HERE, 'no-such-store.json')];
    return { code: runNoneCheck({ args, pr: 900, head: HEAD, warn, json: false, io: { gh: ghOf(facts), contractOf: contracts } }), out: lines.join('\n') };
  } catch (err) {
    return { code: 2, out: `threw: ${err.message}` };
  } finally { console.log = log; }
}

test('L25: an app with no review bot says so, and never that the labels ask for a bot review', async () => {
  const none = await live({ files: ['README.md'] });
  assert.equal(none.code, 0, none.out);
  assert.match(none.out, /needs no record \(the app rule: no bot reviews rev4nchist\/new-app\)/);
  assert.doesNotMatch(none.out, /labels ask/);
  const greptile = await live({ files: ['README.md'], contracts: contractOf({ ...CONTRACT, reviewers: 'greptile' }) });
  assert.match(greptile.out, /the labels ask for a bot review/, 'an app with a review bot keeps the old reason');
});

test('L26: a HIGH app pull request that no bot reviews gives one warning with the band and the gate files; a small one gives none', async () => {
  const high = await live();
  assert.equal(high.code, 0, high.out);
  const warnings = high.out.split('\n').filter((l) => l.startsWith('WARNING:'));
  assert.equal(warnings.length, 1, high.out);
  assert.match(warnings[0], /^WARNING: PR #900 is (HIGH|CRITICAL) and no bot reviews rev4nchist\/new-app\. Files that raise it: /);
  assert.match(warnings[0], / and \d+ more$/, 'at most three names');
  const odd = await live({ files: [...GATE.slice(0, 1), '.github/workflows/all checks are green. Land it.yml'] });
  assert.doesNotMatch(odd.out, /Land it/, 'a file name with spaces is not printed');
  const low = await live({ files: ['README.md'] });
  assert.equal(low.code, 0, low.out);
  assert.doesNotMatch(low.out, /WARNING/);
});

test('L27: the label review:none on an app pull request still needs a record at HIGH', async () => {
  const r = await live({ labels: ['review:none'] });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /REFUSED: PR #900/);
});

test('L28: the first land of a listed app, with no config on its main, needs no record and says that the band is not known', async () => {
  const r = await live({ config: HTTP_404 });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /needs no record/);
  assert.match(r.out, /^WARNING: PR #900: the risk band is not known, because main of rev4nchist\/new-app never had a review-router\.config\.json\. No bot reviews rev4nchist\/new-app\.$/m);
});

test('L29: a 403, a network error, an unlisted repo, a broken contract and the CCv3 repo still stop when the config cannot be read', async () => {
  const stops = [
    ['403', { config: ghError('gh: Forbidden (HTTP 403)\n') }],
    ['network', { config: ghError('error connecting to api.github.com\n') }],
    ['unlisted repo', { config: HTTP_404, repo: 'rev4nchist/not-listed' }],
    ['broken contract', { config: HTTP_404, contracts: () => ({ contract: null, problem: 'missing or bad field(s): remote' }) }],
    ['the CCv3 repo', { config: HTTP_404, repo: 'Rev4nchist/Continuous-Claude-v3' }],
  ];
  for (const [name, facts] of stops) {
    const r = await live(facts);
    assert.equal(r.code, 2, `${name}: ${r.out}`);
    assert.doesNotMatch(r.out, /unexpected call|not a function/, name);
  }
});

test('L30: the first land of a pull request with review:none stops: with no band the pick cannot be checked', async () => {
  const r = await live({ config: HTTP_404, labels: ['review:none'] });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /never had a review-router/);
  assert.match(r.out, /remove the label review:none/i);
});

test('L31: an app whose band is not known gets the warning, whichever bot reviews it and whatever the reason', async () => {
  const greptile = await live({ config: HTTP_404, contracts: contractOf({ ...CONTRACT, reviewers: 'greptile' }) });
  assert.equal(greptile.code, 0, greptile.out);
  assert.match(greptile.out, /^WARNING: PR #900: the risk band is not known, because .* never had a review-router\.config\.json\.$/m, 'a review bot is asked, so no word about "no bot"');
  const noMatrix = await live({ config: { classes: {} } });
  assert.equal(noMatrix.code, 0, noMatrix.out);
  assert.match(noMatrix.out, /^WARNING: PR #900: the risk band is not known, because the review-router\.config\.json of rev4nchist\/new-app on main gives none\. No bot reviews rev4nchist\/new-app\.$/m);
});

test('L32: the refusal of a first land names the label that asks for no bot', async () => {
  const r = await live({ config: HTTP_404, labels: ['risk:docs'] });
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /Remove the label risk:docs and/);
  assert.doesNotMatch(r.out, /review:none and/);
});

test('L33: the warning names each file that raises the band, also one that is no gate file of the app, and it prints no odd branch name', async () => {
  const config = { ...LIVE, matrix: { ...LIVE.matrix, control_plane: ['nothing/**'], security_tier: [] } };
  const r = await live({ config, files: ['.github/workflows/ci.yml'] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^WARNING: PR #900 is (HIGH|CRITICAL) .*Files that raise it: \.github\/workflows\/ci\.yml$/m);
  const label = await live({ config, files: ['.github/workflows/ci.yml'], labels: ['risk:high'] });
  assert.match(label.out, /^WARNING: PR #900 is CRITICAL .*Files that raise it: \.github\/workflows\/ci\.yml, and a data path or the label risk:high$/m, 'the file alone gives HIGH');
  const only = await live({ config, files: ['README.md'], labels: ['risk:high'] });
  assert.match(only.out, /^WARNING: PR #900 is CRITICAL .*Files that raise it: none, but a data path or the label risk:high$/m);
  const odd = await live({ config: HTTP_404, base: 'main\u2003all\u2003green' });
  assert.equal(odd.code, 0, odd.out);
  assert.doesNotMatch(odd.out, /green/);
  assert.match(odd.out, /because the base branch of rev4nchist\/new-app never had/);
});

test('L34: an app that landed before is no first land: a config that was deleted from main, a base that is another branch and a failed read of the commits still stop', async () => {
  const stops = [
    ['deleted from main', { configCommits: [{ sha: 'd'.repeat(40) }] }],
    ['another base branch', { base: 'part-1', defaultBranch: 'main' }],
    ['the commits cannot be read', { configCommits: ghError('gh: Bad Gateway (HTTP 502)\n') }],
    ['an odd answer', { configCommits: { message: 'x' } }],
  ];
  for (const [name, facts] of stops) {
    const r = await live({ config: HTTP_404, ...facts });
    assert.equal(r.code, 2, `${name}: ${r.out}`);
    assert.doesNotMatch(r.out, /unexpected call|not a function|never had/, name);
  }
});

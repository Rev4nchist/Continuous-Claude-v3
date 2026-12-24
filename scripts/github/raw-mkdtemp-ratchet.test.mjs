// Tests for scripts/ratchets/raw-mkdtemp.mjs (card temp-run-owned, PR A, ratchet A2): a test file may not add a raw mkdtempSync on tmpdir().
// Each test builds a fixture repo in a scratch folder and runs the real CLI on it (--root). The real repo is read by the last test only.
//
// How the ratchet can fail, one test each:
//   R9a  a raw call in a file that a test imports (a .cases.mjs, not a *.test.mjs) is not counted: the ratchet passes on nothing
//   R9b  one more raw call than the baseline passes, or the failure does not name the file
//   R9c  a file that imports temp-tracker is not counted (its raw calls could grow), or a makeTempDir call is counted, or a call on a folder other than tmpdir() is counted
//   R9d  a file that no test reaches is counted, or a github-tests file (scripts/github/*.test.mjs) is not reached
//   R9e  an empty test list, or a missing baseline, passes
//   R9f  the real repo does not pass with its own baseline, or reads no file
//   R9g  a literal /tmp/ in a bash script that a gate runs is not printed as a NOTE
//   R9h  a PR that raises its own baseline passes: the base baseline is not compared
//   R9i  the base has no baseline file (the PR that adds the ratchet) and the run fails, or says nothing
//   R9k  an unresolvable base ref passes
//   R9l  an async mkdtemp call is not counted
//   R9m  a space or a line break before the opening parenthesis hides a raw call (TIGER 5)
//   R9n  an edit of the ratchet alone does not run its regression tests (TIGER 8)
//   R9j  the gate is not selected by a test file change, or does not get the base commit
//   R9t  a .mjs helper does not select the gate, a file the ratchet never reads selects it (and voids stamps), or an unowned NOTE is hidden
//   R9u  the gate gets the local base name, so a stale local main hides a grown baseline
//   R9v  the ratchet starts to read a folder or an extension that does not select the gate (drift)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { BASE_COMMIT_TOKEN, gatesFor, runPrePr, runPreflight, unownedNotes, withBase } from './pre-pr.mjs';

registerTempCleanup();
// R9u runs the real runPrePr. Its gate log, decision store, run lock and review records go to temp paths, never to the live ~/.claude.
const LIVE_NET = makeTempDir('raw-mkdtemp-live-net-');
process.env.PRE_PR_GATE_LOG = join(LIVE_NET, 'pre-pr-gates.jsonl');
process.env.CCV3_DECISIONS_FILE = join(LIVE_NET, 'decisions.json');
process.env.RUN_LOCK_DIR = join(LIVE_NET, 'run-locks');
process.env.LOCAL_REVIEW_STATE_DIR = join(LIVE_NET, 'records');

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const RATCHET = join(REPO, 'scripts', 'ratchets', 'raw-mkdtemp.mjs');
const RAW = "mkdtempSync(path.join(os.tmpdir(), 'x-'));\n";

/** A fixture repo: files is { path: text }; baseline is { path: count }. */
function fixture(files, baseline, list = ['scripts/a.test.mjs']) {
  const root = makeTempDir('raw-mkdtemp-test-');
  const put = (rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  put('scripts/github/test-scripts.list', list.length ? `${list.join('\n')}\n` : '');
  put('scripts/ratchets/raw-mkdtemp-baseline.json', JSON.stringify({ files: baseline }));
  return root;
}
const check = (root, ...extra) => spawnSync(process.execPath, [RATCHET, '--root', root, ...extra], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
const A_IMPORTS_FX = "import './fx.cases.mjs';\n";

test('R9a: a raw call in an imported .cases.mjs is counted: a baseline of 0 fails, a baseline of 1 passes', () => {
  const files = { 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': `const d = ${RAW}` };
  const tight = check(fixture(files, { 'scripts/fx.cases.mjs': 1 }));
  assert.equal(tight.status, 0, `${tight.stdout}\n${tight.stderr}`);
  assert.match(tight.stdout, /1 raw call\(s\) in 1 file\(s\)/);
  const none = check(fixture(files, {}));
  assert.equal(none.status, 1, `${none.stdout}\n${none.stderr}`);
  assert.match(none.stderr, /GREW: scripts\/fx\.cases\.mjs/);
});

test('R9b: one more raw call than the baseline fails and names the file; a dynamic import is followed too', () => {
  const files = { 'scripts/a.test.mjs': "await import('./fx.cases.mjs');\n", 'scripts/fx.cases.mjs': `const d = ${RAW}const e = ${RAW}` };
  const r = check(fixture(files, { 'scripts/fx.cases.mjs': 1 }));
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/fx\.cases\.mjs \(2, base 1\)/);
});

test('R9c: a file that imports temp-tracker is counted too (its raw calls may not grow); a call on another base folder is not counted', () => {
  const tracked = { 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': `import { makeTempDir } from './lib/temp-tracker.mjs';\nconst d = ${RAW}` };
  assert.equal(check(fixture(tracked, {})).status, 1, 'a file that imports the tracker may not grow its raw calls');
  assert.equal(check(fixture(tracked, { 'scripts/fx.cases.mjs': 1 })).status, 0, 'its count equals the baseline');
  const viaTracker = { 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': "import { makeTempDir } from './lib/temp-tracker.mjs';\nconst d = makeTempDir('x-');\n" };
  assert.equal(check(fixture(viaTracker, {})).status, 0, 'a makeTempDir call is never raw');
  const elsewhere = { 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': "const d = mkdtempSync(path.join(scratchBase, 'x-'));\n" };
  assert.equal(check(fixture(elsewhere, {})).status, 0, 'a call on a folder that is not tmpdir() passes');
});

test('R9d: a file no test reaches is not counted; a scripts/github/*.test.mjs file is reached with no list line', () => {
  const unreached = { 'scripts/a.test.mjs': 'export {};\n', 'scripts/orphan.mjs': `const d = ${RAW}` };
  assert.equal(check(fixture(unreached, {})).status, 0);
  const githubTest = { 'scripts/a.test.mjs': 'export {};\n', 'scripts/github/b.test.mjs': `const d = ${RAW}` };
  const r = check(fixture(githubTest, {}));
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/github\/b\.test\.mjs/);
});

test('R9e: an empty test list fails (it must not pass on nothing), and so does a missing baseline', () => {
  const empty = check(fixture({}, {}, []));
  assert.equal(empty.status, 1, `${empty.stdout}\n${empty.stderr}`);
  assert.match(empty.stderr, /not checked/);
  const root = fixture({ 'scripts/a.test.mjs': 'export {};\n' }, {});
  const missing = check(root, '--baseline', join(root, 'no-such-baseline.json'));
  assert.equal(missing.status, 1, `${missing.stdout}\n${missing.stderr}`);
  assert.match(missing.stderr, /not checked/);
});

test('R9f: the real repo passes with its own baseline and the ratchet reads a real set of files', () => {
  const r = spawnSync(process.execPath, [RATCHET], { cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const read = /read (\d+) file\(s\)/.exec(r.stdout);
  assert.ok(read && Number(read[1]) > 50, r.stdout);
});

test('R9g: a literal /tmp/ in a bash script that a gate runs is printed as a NOTE and never fails the ratchet', () => {
  const files = { 'scripts/a.test.mjs': 'export {};\n', 'scripts/github/pre-pr.mjs': "const g = { cmd: 'bash', args: ['scripts/x.test.sh'] };\n", 'scripts/x.test.sh': 'out=/tmp/x-$$\nmktemp -d\n', 'scripts/y.sh': 'echo /tmp/never-run\n' };
  const r = check(fixture(files, {}));
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /NOTE: scripts\/x\.test\.sh uses a literal \/tmp\//);
  assert.doesNotMatch(r.stdout, /y\.sh/);
});

const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...a], { cwd, encoding: 'utf8' }).trim();

/** A git repo whose first commit (the base) holds the baseline `atBase`, or none; the working tree then holds counts that match `own`. */
function gitFixture(atBase, own) {
  const root = fixture({ 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': `const d = ${RAW}const e = ${RAW}` }, own);
  const file = join(root, 'scripts', 'ratchets', 'raw-mkdtemp-baseline.json');
  git(root, 'init', '-q', '-b', 'main');
  if (atBase) writeFileSync(file, JSON.stringify({ files: atBase }));
  else rmSync(file);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'pr');
  writeFileSync(file, JSON.stringify({ files: own }));
  return root;
}

test('R9h: a baseline that grew against the base fails, although the counts match the own baseline', () => {
  const root = gitFixture({ 'scripts/fx.cases.mjs': 1 }, { 'scripts/fx.cases.mjs': 2 });
  const r = check(root, '--base-ref', 'main');
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/fx\.cases\.mjs \(2, base 1\)/);
  const same = gitFixture({ 'scripts/fx.cases.mjs': 2 }, { 'scripts/fx.cases.mjs': 2 });
  assert.equal(check(same, '--base-ref', 'main').status, 0, 'an equal baseline passes');
});

test('R9i: a base with no baseline file passes with one NOTE (the PR that adds the ratchet)', () => {
  const r = check(gitFixture(null, { 'scripts/fx.cases.mjs': 2 }), '--base-ref', 'main');
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /NOTE: the base main has no baseline file/);
});

test('R9j: every file the ratchet can count selects the gate, with the base commit; a doc does not', () => {
  const gate = gatesFor(['scripts/github/x.test.mjs']).find((g) => g.id === 'raw-mkdtemp');
  assert.ok(gate, 'a test file change selects raw-mkdtemp');
  assert.deepEqual(withBase(gate, 'fork/main', 'abc1234').args, ['scripts/ratchets/raw-mkdtemp.mjs', '--base-ref', 'abc1234']);
  assert.ok(gate.args.includes(BASE_COMMIT_TOKEN));
  for (const p of ['scripts/github/x.mjs', 'scripts/lib/helper.mjs', '.claude/scripts/a.test.mjs', 'scripts/ratchets/raw-mkdtemp-baseline.json']) {
    assert.equal(gatesFor([p]).some((g) => g.id === 'raw-mkdtemp'), true, `${p} selects the gate`);
  }
  assert.equal(gatesFor(['docs/x.md']).some((g) => g.id === 'raw-mkdtemp'), false);
});

test('R9k: a base ref that does not resolve is not checked (exit 1), never a pass', () => {
  const root = gitFixture({ 'scripts/fx.cases.mjs': 2 }, { 'scripts/fx.cases.mjs': 2 });
  const r = check(root, '--base-ref', 'no-such-branch');
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /not checked: the base ref no-such-branch does not resolve/);
  const flaglike = check(root, '--base-ref', '--version');
  assert.equal(flaglike.status, 1, 'a ref that looks like a flag is refused');
});

test('R9l: an async mkdtemp( on tmpdir() is counted like mkdtempSync(', () => {
  const files = { 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': "const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'x-'));\n" };
  const r = check(fixture(files, {}));
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/fx\.cases\.mjs/);
});

test('R9m: a space or a line break before the opening parenthesis does not hide a raw call, sync or async', () => {
  const text = "const d = mkdtempSync (path.join(os.tmpdir(), 'x-'));\nconst e = await fsp.mkdtemp\n  (path.join(os.tmpdir(), 'y-'));\nconst f = mkdtempSync\t(os.tmpdir());\n";
  const r = check(fixture({ 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': text }, {}));
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/fx\.cases\.mjs \(3, base 0\)/);
});

test('R9n: an edit of only the ratchet or its baseline selects the ratchet regression test file', () => {
  for (const p of ['scripts/ratchets/raw-mkdtemp.mjs', 'scripts/ratchets/raw-mkdtemp-baseline.json']) {
    const gate = gatesFor([p]).find((g) => g.args.includes('scripts/github/raw-mkdtemp-ratchet.test.mjs'));
    assert.ok(gate, `${p} selects scripts/github/raw-mkdtemp-ratchet.test.mjs`);
    assert.equal(gate.cmd, 'node');
    assert.equal(gate.args[0], '--test');
  }
});

test('R9o: a failed git read of the base baseline is not checked, never "no baseline" (TIGER 7)', () => {
  const root = gitFixture({ 'scripts/fx.cases.mjs': 2 }, { 'scripts/fx.cases.mjs': 2 });
  const blob = git(root, 'rev-parse', 'main:scripts/ratchets/raw-mkdtemp-baseline.json');
  rmSync(join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  const r = check(root, '--base-ref', 'main');
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /not checked/);
  assert.doesNotMatch(r.stdout, /has no baseline file/);
});

test('R9p: a base ref with no merge base with HEAD is not checked (TIGER 7)', () => {
  const root = gitFixture({ 'scripts/fx.cases.mjs': 2 }, { 'scripts/fx.cases.mjs': 2 });
  git(root, 'checkout', '-q', '--orphan', 'unrelated');
  git(root, 'commit', '-q', '-m', 'unrelated');
  const r = check(root, '--base-ref', 'main');
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /not checked: no merge base/);
});

test('R9q: the base-baseline scratch folder is removed when the write into it throws (ELEPHANT 3)', () => {
  const root = gitFixture({ 'scripts/fx.cases.mjs': 2 }, { 'scripts/fx.cases.mjs': 2 });
  const temp = makeTempDir('raw-mkdtemp-scratch-');
  const preload = join(makeTempDir('raw-mkdtemp-preload-'), 'throw.mjs');
  writeFileSync(preload, [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const real = fs.writeFileSync;',
    "fs.writeFileSync = (p, ...a) => { if (String(p).endsWith('base.json')) throw new Error('planted write failure'); return real(p, ...a); };",
    'syncBuiltinESMExports();',
  ].join('\n'));
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, RATCHET, '--root', root, '--base-ref', 'main'], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp } });
  assert.match(r.stderr, /planted write failure/, 'the failure was planted');
  assert.notEqual(r.status, 0);
  assert.deepEqual(readdirSync(temp), [], 'the scratch folder stayed');
});

test('R9r: a require with white space before the parenthesis is followed (CLI minor)', () => {
  const files = { 'scripts/a.test.mjs': "require ('./fx.cases.cjs');\n", 'scripts/fx.cases.cjs': `const d = ${RAW}` };
  const r = check(fixture(files, {}));
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/fx\.cases\.cjs/);
});

test('R9s: a long call does not hide its tmpdir (CLI minor)', () => {
  const long = `const d = ${'mkdtemp'}Sync(path.join('${'p'.repeat(300)}', os.tmpdir()));\n`;
  const r = check(fixture({ 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': long }, {}));
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /GREW: scripts\/fx\.cases\.mjs/);
});

test('R9t: a .mjs helper under scripts, .claude/scripts or .claude/skills selects the gate; hook dist, apps and other extensions do not', () => {
  for (const p of ['scripts/lib/helper.mjs', '.claude/scripts/zz-helper.mjs', '.claude/skills/zz/helper.mjs']) {
    assert.equal(gatesFor([p]).some((g) => g.id === 'raw-mkdtemp'), true, `${p} selects the gate`);
  }
  for (const p of ['.claude/hooks/dist/a.mjs', 'apps/x/a.mjs', 'apps/x/a.js', '.claude/hooks/src/a.ts', 'scripts/zz/x.cjs', 'scripts/zz/x.ts']) {
    assert.equal(gatesFor([p]).some((g) => g.id === 'raw-mkdtemp'), false, `${p} does not select the gate`);
  }
  // Each folder that selects the gate already has a surface. A path outside them keeps its NOTE: the selection owns nothing.
  assert.deepEqual(unownedNotes(['apps/x/a.mjs'], {}).map((n) => n.step), ['unowned:apps/x/a.mjs']);
});

test('R9v: every code file the ratchet reads in this repo selects the gate', () => {
  // The real ratchet runs; a preload records each file it reads. A new folder or extension in that list must join the selection in pre-pr.mjs.
  const dir = makeTempDir('raw-mkdtemp-reads-');
  const preload = join(dir, 'record.mjs');
  const out = join(dir, 'reads.txt');
  writeFileSync(preload, [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const read = fs.readFileSync;',
    'const seen = new Set();',
    'fs.readFileSync = (p, ...rest) => { seen.add(String(p)); return read(p, ...rest); };',
    'syncBuiltinESMExports();',
    `process.on('exit', () => fs.writeFileSync(${JSON.stringify(out)}, [...seen].join('\\n')));`,
    '',
  ].join('\n'));
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, RATCHET, '--root', REPO], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const files = readFileSync(out, 'utf8').split('\n').map((p) => relative(REPO, p).replace(/\\/g, '/'))
    .filter((p) => /\.(mjs|cjs|js|ts)$/.test(p) && !p.startsWith('..') && !p.includes('node_modules'));
  assert.ok(files.length > 300, `the record holds the files of the real run (${files.length})`);
  const missed = files.filter((p) => !gatesFor([p]).some((g) => g.id === 'raw-mkdtemp'));
  assert.deepEqual(missed, [], 'the ratchet reads these files and a change to them does not select it');
});

for (const [name, entry] of [['preflight', runPreflight], ['run', runPrePr]]) test(`R9u: the gate gets the pinned base commit, not the local base name (${name})`, async () => {
  const HEAD = 'a'.repeat(40);
  const BASE = 'b'.repeat(40);
  const git = (args) => {
    const [cmd] = args;
    let stdout = '';
    if (cmd === 'rev-parse') stdout = `${HEAD}\n`;
    else if (cmd === 'branch') stdout = 'feat/x\n';
    else if (cmd === 'merge-base') stdout = `${BASE}\n`;
    else if (cmd === 'rev-list' && args.includes('--count')) stdout = '0\n';
    else if (cmd === 'diff' && args.includes('--no-renames')) stdout = 'scripts/x.mjs\n';
    return { status: 0, stdout, stderr: '' };
  };
  const seen = [];
  const exec = (spec) => { seen.push(spec); return { status: 0, stdout: '', stderr: '', timedOut: false }; };
  const gate = gatesFor(['scripts/x.mjs']).find((g) => g.id === 'raw-mkdtemp');
  const r = await entry({
    root: makeTempDir('raw-mkdtemp-pf-'), git, exec, config: {}, skipCr: true, peek: () => ({ needed: false }),
    bodyText: ['- **Proof type:** harness', `- **RED:** \`node --test x.test.mjs\` failed @ ${BASE.slice(0, 7)}`, '```', 'fail 1', '```', `- **GREEN:** \`node --test x.test.mjs\` passed @ ${HEAD.slice(0, 7)}`, '```', 'pass 1', '```', ''].join('\n'),
    fetch: () => ({ state: 'ok' }), summaryCheck: () => ({ result: { step: 'summary', status: 'PASS', detail: '', notes: [] } }),
    envCheck: () => ({ gates: [gate], blocked: new Set() }),
  });
  assert.equal(seen.length, 1, `the gate ran: ${r.lines.join('\n')}`);
  assert.equal(seen[0].args.at(-1), BASE);
});

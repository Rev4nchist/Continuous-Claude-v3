// Tests for scripts/ratchets/raw-mkdtemp.mjs (card temp-run-owned, PR A, ratchet A2): a test file may not add a raw mkdtempSync on tmpdir().
// Each test builds a fixture repo in a scratch folder and runs the real CLI on it (--root). The real repo is read by the last test only.
//
// How the ratchet can fail, one test each:
//   R9a  a raw call in a file that a test imports (a .cases.mjs, not a *.test.mjs) is not counted: the ratchet passes on nothing
//   R9b  one more raw call than the baseline passes, or the failure does not name the file
//   R9c  a file that imports temp-tracker is counted, or a call on a folder other than tmpdir() is counted
//   R9d  a file that no test reaches is counted, or a github-tests file (scripts/github/*.test.mjs) is not reached
//   R9e  an empty test list, or a missing baseline, passes
//   R9f  the real repo does not pass with its own baseline, or reads no file
//   R9g  a literal /tmp/ in a bash script that a gate runs is not printed as a NOTE
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from './temp-tracker.mjs';

registerTempCleanup();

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

test('R9c: a file that imports temp-tracker is not counted; a call on another base folder is not counted', () => {
  const tracked = { 'scripts/a.test.mjs': A_IMPORTS_FX, 'scripts/fx.cases.mjs': `import { makeTempDir } from './lib/temp-tracker.mjs';\nconst d = ${RAW}` };
  assert.equal(check(fixture(tracked, {})).status, 0, 'a tracked file passes with an empty baseline');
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

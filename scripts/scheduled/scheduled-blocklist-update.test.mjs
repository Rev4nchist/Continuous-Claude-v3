// End-to-end tests for .claude/scripts/scheduled/scheduled-blocklist-update.ps1. Each test runs the real script the way
// Task Scheduler runs a .ps1 (powershell.exe -NoProfile -ExecutionPolicy Bypass -File) against a temp bare remote, a
// "fork" clone (the primary checkout), a second clone that acts as another person, a stub updater and a stub gh.
// No test touches the real ~/.claude, gh, the real fork remote or the primary checkout: every run points -RepoPath,
// -OverlayPath and -GhCommand at the fixture, TMP and TEMP at the fixture, and GIT_CONFIG_GLOBAL, GIT_SAFE_LOG and
// MSYS_EVENT_LOG at fixture files.
//
// How the job can fail, one row or more each:
//   F7  a rejected push still reports success, or retries
//   F9  local main is left behind, the temp worktree stays, or the node_modules link is followed
//   F10 a plain run makes no commit or more than one
//   F11 F12 F14 the commit leaves the build manifest or the dist list stale, or changes the bundle
//   R1 R2 R13   main is written
//   R3 R6 R15   no draft PR, a second PR, or a stale body
//   R5 R14      an empty or forced push
//   R8 R9 R19   an entry is removed or weakened, or a file the job does not own reaches the PR
//   R10 R10b R20 R21  a block of a whole common package reaches the guard with no review, or the common-name list is empty
//   R7 R11 R12  a failed step still pushes, or the overlay is lost
//   R16 R17 R18 the rolling branch loses an entry, overwrites a person's commit, or brings back a removed entry
//   F15 F16 F17 the cleanup removes a folder or a worktree that this run did not make (its name holds a reused pid)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const SCRIPT = resolve(REPO, '.claude', 'scripts', 'scheduled', 'scheduled-blocklist-update.ps1');
const REAL_GIT_SAFE = resolve(REPO, 'scripts', 'git-safe.ps1');
const onWindows = process.platform === 'win32';
const win = { skip: !onWindows };
const SUBJECT = 'chore(security): daily blocklist update [automated]';
const STUB_ENTRY = 'stub-pkg';

// The stub updater. It does what the production one does to its own checkout (resolve the JSON from its own
// location, add an entry). STUB_MUTATE makes it misbehave.
const STUB_UPDATER = `
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const jsonPath = resolve(here, '../.claude/hooks/src/shared/malicious-packages.json');
const counter = process.env.CALL_COUNTER;
writeFileSync(counter, String((existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + 1));

const obj = JSON.parse(readFileSync(jsonPath, 'utf8'));
obj.npm[process.env.STUB_ENTRY] = { blocked_all: true };
const [mutation, target] = (process.env.STUB_MUTATE || '').split(':');
if (mutation === 'fail') process.exit(1);
if (mutation === 'remove') delete obj.npm[target];
if (mutation === 'unblock') obj.npm[target] = { blocked_all: false };
if (mutation === 'dropversion') obj.npm[target] = { blocked_versions: [] };
if (mutation === 'add') Object.defineProperty(obj.npm, target, { value: { blocked_all: true }, enumerable: true, writable: true, configurable: true });
if (mutation === 'addver') obj.npm[target] = { blocked_versions: ['9.9.9'] };
if (mutation === 'addpypi') obj.pypi[target] = { blocked_all: true };
if (mutation === 'addboth') obj.npm[target] = { blocked_all: true, blocked_versions: ['9.9.9'] };
if (mutation === 'pushver') obj.npm[target].blocked_versions.push('2.0.0');
writeFileSync(jsonPath, JSON.stringify(obj, null, 2) + '\\n');
// An incomplete fetch: the list is written, then the updater exits 1.
if (mutation === 'partial') process.exit(1);
// Another actor pushes to the job's branch while the job runs.
if (process.env.STUB_RACE) {
  const at = process.env.STUB_RACE;
  const git = (...a) => execFileSync('git', ['-C', at, ...a], { windowsHide: true });
  git('fetch', '-q', 'origin');
  git('switch', '-q', '-C', 'auto/blocklist', 'origin/auto/blocklist');
  writeFileSync(resolve(at, 'raced.txt'), 'x\\n');
  git('add', 'raced.txt');
  git('commit', '-q', '-m', 'actor');
  git('push', '-q', 'origin', 'auto/blocklist');
}
console.log('stub updater ran');
`;

// Stand-in for the esbuild bundle. hook-hotpath-cuts PR-A2: the guard reads the blocklist at run time, so the bundle is a function of the
// guard source only, and the build copies the JSON beside it (scripts/copy-parser-assets.mjs) to dist/malicious-packages.json.
const BUILD_MJS = `
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.env.BUILD_FAIL === '1') process.exit(1);
const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, 'src', 'package-install-guard.ts'), 'utf8').split('\\n')[0];
mkdirSync(join(here, 'dist'), { recursive: true });
writeFileSync(join(here, 'dist', 'package-install-guard.mjs'), '// ' + src + '\\nexport default {}\\n');
copyFileSync(join(here, 'src', 'shared', 'malicious-packages.json'), join(here, 'dist', 'malicious-packages.json'));
// Stand-in for write-build-inputs.mjs: the real manifest hashes the json too (PR 656 follow-up), so a blocklist change changes it.
const jsonText = readFileSync(join(here, 'src', 'shared', 'malicious-packages.json'), 'utf8');
writeFileSync(join(here, 'dist', '.build-inputs.json'), JSON.stringify({ json: createHash('sha256').update(jsonText.replace(/\\r/g, '').trimEnd()).digest('hex') }) + '\\n');
`;

function put(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ccv3-blocklist-race-'));
  const gitconfig = join(root, 'gitconfig');
  writeFileSync(gitconfig, '[user]\n\tname = t\n\temail = t@example.com\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n');
  const fx = {
    root, gitconfig,
    remote: join(root, 'remote.git'),
    primary: join(root, 'primary'),
    racer: join(root, 'racer'),
    nm: join(root, 'nm'),
    tmp: join(root, 'tmp'),
    counter: join(root, 'counter.txt'),
  };
  mkdirSync(fx.tmp, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: gitconfig };
  fx.git = (cwd, args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  fx.git(root, ['init', '-q', '--bare', '-b', 'main', fx.remote]);
  fx.git(root, ['-C', fx.remote, 'config', 'receive.denyNonFastForwards', 'true']);
  fx.git(root, ['init', '-q', '-b', 'main', fx.primary]);
  return fx;
}

function seed(fx) {
  const p = fx.primary;
  mkdirSync(join(p, 'scripts'), { recursive: true });
  copyFileSync(REAL_GIT_SAFE, join(p, 'scripts', 'git-safe.ps1'));
  put(join(p, '.gitignore'), 'node_modules/\n');
  put(join(p, '.claude', 'hooks', 'package.json'), JSON.stringify({ scripts: { build: 'node build.mjs' } }) + '\n');
  put(join(p, '.claude', 'hooks', 'build.mjs'), BUILD_MJS);
  put(join(p, '.claude', 'hooks', 'src', 'package-install-guard.ts'), '// seed source\nexport {};\n');
  put(join(p, '.claude', 'hooks', 'src', 'shared', 'malicious-packages.json'), JSON.stringify({ npm: { seeded: { blocked_versions: ['1.0.0'] }, 'seeded-all': { blocked_all: true } }, pypi: {} }, null, 2) + '\n');
  put(join(p, '.claude', 'hooks', 'src', 'shared', 'typosquat-detect.ts'), "const POPULAR_PYPI: string[] = [\n  'requests',\n];\nconst POPULAR_NPM: string[] = [\n  'react',\n];\n");
  put(join(p, 'scripts', 'update-blocklist.mjs'), STUB_UPDATER);
  put(join(p, 'scripts', 'sync-to-active.sh'), '#!/bin/sh\nL=.claude/hooks/src/shared/malicious-packages.json\ncp "$L" "$STUB_CURSOR.list"\ngit rev-parse HEAD > "$STUB_CURSOR"\nif [ "$STUB_SYNC_DIRTY" = 1 ]; then printf "\\n" >> "$L"; fi\n');
  const r = spawnSync('node', ['build.mjs'], { cwd: join(p, '.claude', 'hooks'), encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  fx.git(p, ['add', '-A']);
  fx.git(p, ['commit', '-q', '-m', 'seed']);
  fx.git(p, ['remote', 'add', 'fork', fx.remote]);
  fx.git(p, ['push', '-q', 'fork', 'main']);
  fx.git(p, ['fetch', '-q', 'fork', 'main']);
  fx.git(fx.root, ['clone', '-q', fx.remote, fx.racer]);
  mkdirSync(join(fx.nm, 'esbuild'), { recursive: true });
  writeFileSync(join(fx.nm, 'esbuild', 'keep.txt'), 'keep\n');
}

// One plain run of the job, for the rows that look at what it pushed.
function build({ rejectHook = false } = {}) {
  const fx = job();
  if (rejectHook) put(join(fx.remote, 'hooks', 'pre-receive'), '#!/bin/sh\necho "pre-receive: rejected on purpose" >&2\nexit 1\n');
  fx.seedSha = rev(fx, 'main');
  Object.assign(fx, fx.run());
  fx.calls = existsSync(fx.counter) ? Number(readFileSync(fx.counter, 'utf8')) : 0;
  return fx;
}

const msg = (fx) => `exit ${fx.status}; calls ${fx.calls}; log:\n${fx.log}`;
const tipFile = (fx, path) => fx.git(fx.root, ['-C', fx.remote, 'show', `auto/blocklist:${path}`]);

// F9: breaks when local main stays behind (the later sync would skip and exit 2), when the temp worktree stays,
// or when the cleanup follows the node_modules junction and empties the real folder.
function assertFollowedAndClean(fx) {
  assert.equal(fx.git(fx.primary, ['rev-parse', 'refs/heads/main']), rev(fx, 'main'), `local main must equal the remote main; ${msg(fx)}`);
  const left = readdirSync(fx.tmp).filter((n) => n.startsWith('blocklist-update-'));
  assert.deepEqual(left, [], `temp worktree and message file must be gone; ${msg(fx)}`);
  assert.ok(existsSync(join(fx.nm, 'esbuild', 'keep.txt')), 'the real node_modules must survive the cleanup');
  assert.equal(fx.git(fx.primary, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length, 1, 'no worktree may stay registered');
}

test('F7 a rejected push: exit 1 at once, one updater call, main unchanged', win, () => {
  const fx = build({ rejectHook: true });
  assert.equal(fx.status, 1, msg(fx));
  assert.equal(fx.calls, 1, 'no retry');
  assert.match(fx.log, /push to fork.auto.blocklist failed/);
  assert.equal(rev(fx, 'main'), fx.seedSha, 'the remote is unchanged');
  assert.equal(hasBranch(fx), false);
  assert.deepEqual(readdirSync(fx.tmp).filter((n) => n.startsWith('blocklist-update-')), [], 'cleanup runs after a failure');
});

test('F11 the job commit carries the build manifest, which hashes the changed json (else the next session-start check and the CI dist diff go stale)', win, () => {
  const fx = build();
  assert.equal(fx.status, 0, msg(fx));
  const manifest = JSON.parse(tipFile(fx, '.claude/hooks/dist/.build-inputs.json'));
  const jsonText = tipFile(fx, '.claude/hooks/src/shared/malicious-packages.json');
  assert.equal(manifest.json, createHash('sha256').update(jsonText.replace(/\r/g, '').trimEnd()).digest('hex'), 'the pushed manifest must hash the pushed json');
});

// hook-hotpath-cuts PR-A2: the live guard reads dist/malicious-packages.json. A job commit that updates only the src JSON leaves the live guard on
// yesterday's list, and nothing fails. Each way the pushed dist copy can drift from the pushed src JSON is one row.
const lf = (text) => text.replace(/\r\n/g, '\n').trim();

test('F12 no race: the pushed dist blocklist equals the pushed src blocklist and holds the job entry (break: the job stages only src and the bundle)', win, () => {
  const fx = build();
  assert.equal(fx.status, 0, msg(fx));
  const dist = tipFile(fx, '.claude/hooks/dist/malicious-packages.json');
  assert.equal(lf(dist), lf(tipFile(fx, '.claude/hooks/src/shared/malicious-packages.json')), 'dist blocklist must equal src blocklist at the tip');
  assert.ok(JSON.parse(dist).npm[STUB_ENTRY], 'the dist blocklist must hold the job entry');
});

test('F14 the job commit changes the dist blocklist, not the bundle (break: the bundle is staged but the asset is not)', win, () => {
  const fx = build();
  assert.equal(fx.status, 0, msg(fx));
  const files = fx.git(fx.root, ['-C', fx.remote, 'diff', '--name-only', `${fx.seedSha}`, 'auto/blocklist']).split('\n').filter(Boolean).sort();
  assert.ok(files.includes('.claude/hooks/dist/malicious-packages.json'), `the commit must carry the dist blocklist; got ${files.join(', ')}`);
  assert.ok(files.includes('.claude/hooks/src/shared/malicious-packages.json'));
  assert.ok(!files.includes('.claude/hooks/dist/package-install-guard.mjs'), 'a blocklist change no longer changes the bundle');
});

test('F10 a plain run: exit 0, one updater call, one new commit on auto/blocklist', win, () => {
  const fx = build();
  assert.equal(fx.status, 0, msg(fx));
  assert.equal(fx.calls, 1);
  assert.equal(fx.git(fx.root, ['-C', fx.remote, 'rev-list', '--count', 'main..auto/blocklist']), '1');
  assert.equal(fx.git(fx.root, ['-C', fx.remote, 'log', '-1', '--format=%s', 'auto/blocklist']), SUBJECT);
  assert.ok(JSON.parse(tipFile(fx, '.claude/hooks/src/shared/malicious-packages.json')).npm[STUB_ENTRY]);
  assertFollowedAndClean(fx);
});

// Reviewed delivery (card blocklist-job-reviewed): the job opens a draft PR and writes an add-only overlay. It never writes main.
const BRANCH = 'auto/blocklist';
const LIST = '.claude/hooks/src/shared/malicious-packages.json';
const BRANCH_FILES = [
  '.claude/hooks/dist/.build-inputs.json',
  '.claude/hooks/dist/malicious-packages.json',
  '.claude/hooks/src/shared/malicious-packages.json',
];

// Fake gh: records each call, keeps one PR list in a JSON file. GH_FAIL=create|all makes it exit 1.
const GH_STUB = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
const { GH_LOG, GH_STATE, GH_FAIL } = process.env;
const fields = {};
for (let i = 0; i < a.length; i++) {
  if (a[i] !== '-f' && a[i] !== '-F') continue;
  const [k, ...v] = a[++i].split('=');
  const val = v.join('=');
  fields[k] = val.startsWith('@') ? readFileSync(val.slice(1), 'utf8') : val;
}
const method = a.includes('-X') ? a[a.indexOf('-X') + 1] : 'GET';
const path = a[1];
appendFileSync(GH_LOG, JSON.stringify({ method, path, fields }) + '\\n');
const prs = existsSync(GH_STATE) ? JSON.parse(readFileSync(GH_STATE, 'utf8')) : [];
if (GH_FAIL === 'garbage' && method === 'GET') { console.log('not json'); process.exit(0); }
if (GH_FAIL === 'all' || (GH_FAIL === 'create' && method === 'POST') || (GH_FAIL === 'patch' && method === 'PATCH')) { console.error('gh stub: failed on purpose'); process.exit(1); }
if (method === 'POST') { const pr = { number: prs.length + 1, state: 'open', draft: fields.draft === 'true', head: fields.head, base: fields.base, body: fields.body }; prs.push(pr); writeFileSync(GH_STATE, JSON.stringify(prs)); console.log(JSON.stringify(pr)); }
else if (method === 'PATCH') { const pr = prs.find((p) => path.endsWith('/' + p.number)); Object.assign(pr, fields); writeFileSync(GH_STATE, JSON.stringify(prs)); console.log(JSON.stringify(pr)); }
else {
  // GitHub filters head only in the owner:branch form and ignores a bare branch name. The stub does the same.
  const head = fields.head?.includes(':') ? fields.head : null;
  console.log(JSON.stringify(prs.filter((p) => p.state === 'open' && (!fields.base || p.base === fields.base) && (!head || head === 'o:' + p.head))));
}
`;

const quoted = (text) => `'${String(text).replaceAll("'", "''")}'`;

function job(opts = {}) {
  const fx = fixture();
  seed(fx);
  put(join(fx.root, 'gh-stub.mjs'), GH_STUB);
  fx.gh = join(fx.root, 'gh-stub.ps1');
  put(fx.gh, `& node '${join(fx.root, 'gh-stub.mjs')}' @args\nexit $LASTEXITCODE\n`);
  fx.overlay = join(fx.root, 'state', 'overlay.json');
  fx.protected = join(fx.root, 'protected.json');
  put(fx.protected, JSON.stringify(opts.protected ?? ['react']));
  fx.cursor = join(fx.root, 'sync-cursor');
  fx.guardList = join(fx.root, 'guard-list.json');
  copyFileSync(join(fx.primary, LIST), fx.guardList);
  fx.run = (env = {}, prelude = '') => {
    const args = ['-RepoPath', fx.primary, '-Remote', 'fork', '-Branch', 'main', '-NodeModules', fx.nm, ...(opts.sync ? [] : ['-NoSync']),
      '-SyncCursor', fx.cursor, '-GuardListPath', fx.guardList,
      '-GhCommand', fx.gh, '-GhRepo', 'o/r', ...(opts.envOverlay ? [] : ['-OverlayPath', fx.overlay]), ...(opts.defaultNames ? [] : ['-ProtectedNamesFile', fx.protected])];
    // With a prelude the script runs in the same powershell process, so $PID in the prelude is the job's own pid.
    const how = prelude
      ? ['-Command', `${prelude}; & ${quoted(SCRIPT)} ${args.map((a) => (a.startsWith('-') ? a : quoted(a))).join(' ')}; exit $LASTEXITCODE`]
      : ['-File', SCRIPT, ...args];
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...how], {
      env: { ...process.env, GIT_CONFIG_GLOBAL: fx.gitconfig, TMP: fx.tmp, TEMP: fx.tmp,
        GIT_SAFE_LOG: join(fx.root, 'msys-crash.jsonl'), MSYS_EVENT_LOG: join(fx.root, 'msys-events.jsonl'),
        CALL_COUNTER: fx.counter, STUB_ENTRY, STUB_CURSOR: fx.cursor,
        GH_LOG: join(fx.root, 'gh.log'), GH_STATE: join(fx.root, 'gh-state.json'), ...env },
      encoding: 'utf8', windowsHide: true, timeout: 180000 });
    return { status: r.status, log: (r.stdout ?? '') + (r.stderr ?? '') };
  };
  return fx;
}

const rev = (fx, ref) => fx.git(fx.root, ['-C', fx.remote, 'rev-parse', '--verify', '--quiet', ref]);
const hasBranch = (fx) => fx.git(fx.root, ['-C', fx.remote, 'branch', '--list', BRANCH]) !== '';
const calls = (fx, method) => (existsSync(join(fx.root, 'gh.log')) ? readFileSync(join(fx.root, 'gh.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.method === method) : []);
const overlayNpm = (fx) => (existsSync(fx.overlay) ? JSON.parse(readFileSync(fx.overlay, 'utf8')).npm ?? {} : {});
const diffFiles = (fx) => fx.git(fx.root, ['-C', fx.remote, 'diff', '--name-only', `main...${BRANCH}`]).split('\n').filter(Boolean).sort();
const branchList = (fx) => JSON.parse(fx.git(fx.root, ['-C', fx.remote, 'show', `${BRANCH}:.claude/hooks/src/shared/malicious-packages.json`])).npm;

// Commit on a branch of the remote as another actor, through the racer clone.
function actorCommit(fx, branch, file, text, subject) {
  fx.git(fx.racer, ['fetch', '-q', 'origin']);
  fx.git(fx.racer, ['checkout', '-q', '-B', branch, `origin/${branch}`]);
  put(join(fx.racer, file), text);
  fx.git(fx.racer, ['add', '-A']);
  fx.git(fx.racer, ['commit', '-q', '-m', subject]);
  fx.git(fx.racer, ['push', '-q', 'origin', branch]);
}

test('R1 main is never written: one commit on auto/blocklist, main tip unchanged', win, () => {
  const fx = job();
  const main = rev(fx, 'main');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.equal(rev(fx, 'main'), main);
  assert.equal(fx.git(fx.root, ['-C', fx.remote, 'rev-list', '--count', `main..${BRANCH}`]), '1');
  assert.deepEqual(diffFiles(fx), BRANCH_FILES);
});

test('R2 a remote that refuses refs/heads/main does not fail the job', win, () => {
  const fx = job();
  put(join(fx.remote, 'hooks', 'update'), '#!/bin/sh\n[ "$1" = refs/heads/main ] && exit 1\nexit 0\n');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
});

test('R3 one draft PR, base main, counts in the body, CI marked not verified', win, () => {
  const fx = job();
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  const [c, ...more] = calls(fx, 'POST');
  assert.equal(more.length, 0);
  assert.equal(c.fields.base, 'main');
  assert.equal(c.fields.head, BRANCH);
  assert.equal(c.fields.draft, 'true');
  assert.match(c.fields.body, /added:\s*1/i);
  assert.match(c.fields.body, /removed:\s*0/i);
  assert.match(c.fields.body, /not verified/i);
});

test('R5 two runs the same day: one PR, no second commit, no forced push', win, () => {
  const fx = job();
  fx.run();
  const tip = rev(fx, BRANCH);
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.equal(rev(fx, BRANCH), tip);
  assert.equal(calls(fx, 'POST').length, 1);
  assert.equal(calls(fx, 'PATCH').length, 0, 'a body that names the head gets no update');
  assert.doesNotMatch(r.log, /\[CARRY\]/, 'nothing is lacking, so nothing is carried');
});

test('R15 a second day adds to the open PR and updates its body', win, () => {
  const fx = job();
  fx.run();
  const first = rev(fx, BRANCH);
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  fx.git(fx.root, ['-C', fx.remote, 'merge-base', '--is-ancestor', first, BRANCH]);
  assert.ok(branchList(fx)[STUB_ENTRY] && branchList(fx)['second-pkg']);
  assert.equal(calls(fx, 'POST').length, 1);
  assert.equal(calls(fx, 'PATCH').length, 1);
  assert.ok(overlayNpm(fx)[STUB_ENTRY] && overlayNpm(fx)['second-pkg']);
});

for (const keep of [true, false]) {
  test(`R16 first run after a land holds only new entries (branch ${keep ? 'kept' : 'deleted'})`, win, () => {
    const fx = job();
    fx.run();
    fx.git(fx.racer, ['fetch', '-q', 'origin']);
    fx.git(fx.racer, ['merge', '-q', '--no-ff', '-m', 'land', `origin/${BRANCH}`]);
    fx.git(fx.racer, ['push', '-q', 'origin', 'main']);
    if (!keep) fx.git(fx.racer, ['push', '-q', 'origin', `:${BRANCH}`]);
    writeFileSync(join(fx.root, 'gh-state.json'), '[]');
    writeFileSync(fx.guardList, fx.git(fx.racer, ['show', `HEAD:${LIST}`]));
    const r = fx.run({ STUB_ENTRY: 'after-land' });
    assert.equal(r.status, 0, r.log);
    assert.deepEqual(diffFiles(fx), BRANCH_FILES);
    assert.deepEqual(Object.keys(overlayNpm(fx)), ['after-land']);
  });
}

test('R17 a human commit on the branch stops the job with [HUMAN-COMMIT]', win, () => {
  const fx = job();
  fx.run();
  actorCommit(fx, BRANCH, '.claude/hooks/src/shared/malicious-packages.json', JSON.stringify({ npm: {}, pypi: {} }, null, 2) + '\n', 'hand edit');
  const tip = rev(fx, BRANCH);
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /\[HUMAN-COMMIT\]/);
  assert.equal(rev(fx, BRANCH), tip);
});

test('R18 main changed the list since the branch: the job merges, keeps both, never forces', win, () => {
  const fx = job();
  fx.run();
  const first = rev(fx, BRANCH);
  actorCommit(fx, 'main', '.claude/hooks/src/shared/malicious-packages.json', JSON.stringify({ npm: { 'from-main': { blocked_all: true } }, pypi: {} }, null, 2) + '\n', 'another PR');
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  fx.git(fx.root, ['-C', fx.remote, 'merge-base', '--is-ancestor', first, BRANCH]);
  const npm = branchList(fx);
  assert.ok(npm['from-main'] && npm[STUB_ENTRY] && npm['second-pkg']);
  assert.equal(npm.seeded, undefined, 'an entry that main removed stays removed');
});

test('R19 a fourth file in the PR diff stops the job with [GATE]', win, () => {
  const fx = job();
  fx.run();
  actorCommit(fx, BRANCH, 'other.txt', 'x\n', SUBJECT);
  const tip = rev(fx, BRANCH);
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /\[GATE\].*other\.txt/);
  assert.equal(rev(fx, BRANCH), tip);
});

test('R6 PR create fails: exit 3, overlay written; the next run opens it', win, () => {
  const fx = job();
  const r = fx.run({ GH_FAIL: 'create' });
  assert.equal(r.status, 3, r.log);
  assert.match(r.log, /\[PUSHED-NO-PR\]/);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
  const again = fx.run();
  assert.equal(again.status, 0, again.log);
  assert.equal(JSON.parse(readFileSync(join(fx.root, 'gh-state.json'), 'utf8')).length, 1);
});

test('R7 the branch push fails: exit 1, overlay written, main unchanged', win, () => {
  const fx = job();
  put(join(fx.remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n');
  const main = rev(fx, 'main');
  const r = fx.run();
  assert.equal(r.status, 1, r.log);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
  assert.equal(rev(fx, 'main'), main);
});

// R8 and R9: the seed list needs one record the stub can damage. Add `'seeded': { blocked_versions: ['1.0.0'] }` and
// `'seeded-all': { blocked_all: true }` to the npm object in seed().
for (const mutate of ['remove:seeded', 'unblock:seeded-all', 'dropversion:seeded']) {
  test(`R8/R9 the gate stops ${mutate}: no push, old overlay stays`, win, () => {
    const fx = job();
    put(fx.overlay, JSON.stringify({ npm: { old: { blocked_all: true } }, pypi: {} }));
    const r = fx.run({ STUB_MUTATE: mutate });
    assert.equal(r.status, 1, r.log);
    assert.match(r.log, /\[GATE\]/);
    assert.equal(hasBranch(fx), false);
    assert.deepEqual(Object.keys(overlayNpm(fx)), ['old']);
  });
}

// A protected name is a common package: a block of every version waits for review, a block of named versions does not.
test('R10 a whole-package block on a protected name stays out of the overlay and is named in the PR body', win, () => {
  const fx = job();
  const r = fx.run({ STUB_MUTATE: 'add:react' });
  assert.equal(r.status, 0, r.log);
  assert.equal(overlayNpm(fx).react, undefined);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
  assert.match(calls(fx, 'POST')[0].fields.body, /react/);
});

test('R10b a version block on a protected name goes into the overlay', win, () => {
  const fx = job();
  const r = fx.run({ STUB_MUTATE: 'addver:react' });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(overlayNpm(fx).react?.blocked_versions, ['9.9.9']);
});

test('R11 the updater fails: old overlay stays, no push', win, () => {
  const fx = job();
  put(fx.overlay, JSON.stringify({ npm: { old: { blocked_all: true } }, pypi: {}, pending: { npm: { old: { blocked_all: true } }, pypi: {} } }));
  const r = fx.run({ STUB_MUTATE: 'fail' });
  assert.equal(r.status, 1, r.log);
  assert.equal(hasBranch(fx), false);
  assert.deepEqual(Object.keys(overlayNpm(fx)), ['old']);
});

test('R12 the build fails: exit 1, overlay written, no push', win, () => {
  const fx = job();
  const r = fx.run({ BUILD_FAIL: '1' });
  assert.equal(r.status, 1, r.log);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
  assert.equal(hasBranch(fx), false);
});

test('R13 local main lacks the unreviewed entry; the overlay holds it', win, () => {
  const fx = job();
  fx.run();
  assert.equal(JSON.parse(fx.git(fx.primary, ['show', 'main:.claude/hooks/src/shared/malicious-packages.json'])).npm[STUB_ENTRY], undefined);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
});

test('R14 no change: no branch, no PR, empty overlay', win, () => {
  const fx = job();
  const r = fx.run({ STUB_ENTRY: 'seeded-all' });
  assert.equal(r.status, 0, r.log);
  assert.equal(hasBranch(fx), false);
  assert.equal(calls(fx, 'POST').length, 0);
  assert.deepEqual(overlayNpm(fx), {});
});

test('R20 with no names file the job reads the popular lists of the guard', win, () => {
  const fx = job({ defaultNames: true });
  const r = fx.run({ STUB_MUTATE: 'add:react' });
  assert.equal(r.status, 0, r.log);
  assert.equal(overlayNpm(fx).react, undefined);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
});

test('R21 an empty common-name list stops the job with [GATE]', win, () => {
  const fx = job({ protected: [] });
  const r = fx.run();
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /\[GATE\] no protected/);
  assert.equal(hasBranch(fx), false);
});

const SEEDED = { seeded: { blocked_versions: ['1.0.0'] }, 'seeded-all': { blocked_all: true } };
const listText = (npm) => JSON.stringify({ npm, pypi: {} }, null, 2) + '\n';
const prState = (fx) => JSON.parse(readFileSync(join(fx.root, 'gh-state.json'), 'utf8'));

test('R22 a squash land with the branch kept opens no empty PR', win, () => {
  const fx = job();
  fx.run();
  const tip = rev(fx, BRANCH);
  fx.git(fx.racer, ['fetch', '-q', 'origin']);
  fx.git(fx.racer, ['merge', '-q', '--squash', `origin/${BRANCH}`]);
  fx.git(fx.racer, ['commit', '-q', '-m', 'land (#1)']);
  fx.git(fx.racer, ['push', '-q', 'origin', 'main']);
  writeFileSync(join(fx.root, 'gh-state.json'), '[]');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.equal(rev(fx, BRANCH), tip, 'no push');
  assert.equal(calls(fx, 'POST').length, 1, 'no second PR');
});

test('R23 an "Update branch" merge commit on the branch is not a human commit', win, () => {
  const fx = job();
  fx.run();
  actorCommit(fx, 'main', 'other.txt', 'x\n', 'another PR');
  fx.git(fx.racer, ['fetch', '-q', 'origin']);
  fx.git(fx.racer, ['checkout', '-q', '-B', BRANCH, `origin/${BRANCH}`]);
  fx.git(fx.racer, ['merge', '-q', '--no-ff', '-m', "Merge branch 'main' into auto/blocklist", 'origin/main']);
  fx.git(fx.racer, ['push', '-q', 'origin', BRANCH]);
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  assert.ok(branchList(fx)[STUB_ENTRY] && branchList(fx)['second-pkg']);
});

test('R24 a failed branch step still updates local main and syncs main, not the branch', win, () => {
  const fx = job({ sync: true });
  assert.equal(fx.run().status, 0);
  actorCommit(fx, BRANCH, LIST, listText({}), 'hand edit');
  actorCommit(fx, 'main', 'other.txt', 'x\n', 'another PR');
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 1, r.log);
  assert.equal(fx.git(fx.primary, ['rev-parse', 'refs/heads/main']), rev(fx, 'main'), r.log);
  assert.equal(readFileSync(fx.cursor, 'utf8').trim(), rev(fx, 'main'), r.log);
});

test('R25 the overlay holds what the guard list lacks, a reviewed block of a common name included', win, () => {
  const fx = job();
  actorCommit(fx, 'main', LIST, listText({ ...SEEDED, 'from-main': { blocked_all: true }, react: { blocked_all: true } }), 'another PR');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(Object.keys(overlayNpm(fx)).sort(), ['from-main', 'react', STUB_ENTRY]);
});

test('R25b an unreadable guard list puts the whole list in the overlay and says so', win, () => {
  const fx = job();
  writeFileSync(fx.guardList, 'not json');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /\[WARN\].*guard list/);
  assert.deepEqual(Object.keys(overlayNpm(fx)).sort(), ['seeded', 'seeded-all', STUB_ENTRY]);
});

test('R26 a failed body update is retried by a run that pushes nothing', win, () => {
  const fx = job();
  fx.run();
  const failed = fx.run({ STUB_ENTRY: 'second-pkg', GH_FAIL: 'patch' });
  assert.equal(failed.status, 3, failed.log);
  const tip = rev(fx, BRANCH);
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  assert.equal(rev(fx, BRANCH), tip);
  assert.ok(prState(fx)[0].body.includes(`@ ${tip}`), 'the body names the pushed head');
});

test('R27 a branch that only ends in the same name is ignored', win, () => {
  const fx = job();
  fx.git(fx.racer, ['push', '-q', 'origin', `main:refs/heads/x/${BRANCH}`]);
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
});

test('R28 an unreadable gh answer is [PUSHED-NO-PR], not a crash', win, () => {
  const fx = job();
  const r = fx.run({ GH_FAIL: 'garbage' });
  assert.equal(r.status, 3, r.log);
  assert.match(r.log, /\[PUSHED-NO-PR\]/);
});

test('R29 the merge of main keeps a branch record named __proto__', win, () => {
  const fx = job();
  assert.equal(fx.run({ STUB_MUTATE: 'add:__proto__' }).status, 0);
  actorCommit(fx, 'main', LIST, listText({ ...SEEDED, 'from-main': { blocked_all: true } }), 'another PR');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.ok(Object.hasOwn(branchList(fx), '__proto__'), r.log);
});

test('R30 an entry that the guard list holds and main lacks stays in the overlay', win, () => {
  const fx = job();
  writeFileSync(fx.guardList, listText({ ...SEEDED, [STUB_ENTRY]: { blocked_all: true } }));
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.ok(overlayNpm(fx)[STUB_ENTRY], 'the next sync of main would remove it from the guard');
});

// The sync can write into the worktree it runs from (the agent .json files). The stub does that to the list file.
for (const mutate of ['', 'remove:seeded']) {
  test(`R31 a sync that writes into the worktree: the branch step still runs, the sync saw main (${mutate || 'plain'})`, win, () => {
    const fx = job({ sync: true });
    assert.equal(fx.run().status, 0);
    actorCommit(fx, 'main', 'other.txt', 'x\n', 'another PR');
    const r = fx.run({ STUB_ENTRY: 'second-pkg', STUB_MUTATE: mutate, STUB_SYNC_DIRTY: '1' });
    assert.equal(r.status, mutate ? 1 : 0, r.log);
    if (mutate) assert.match(r.log, /\[GATE\]/);
    else assert.ok(branchList(fx)['second-pkg']);
    assert.equal(lf(readFileSync(`${fx.cursor}.list`, 'utf8')), lf(fx.git(fx.root, ['-C', fx.remote, 'show', `main:${LIST}`])));
    assertFollowedAndClean({ ...fx, ...r });
  });
}

// The job names its worktree blocklist-update-<pid>. A reused pid can meet a folder that someone keeps (card
// blocklist-cleanup-own-worktree). Each prelude puts something at that path before the job starts.
const AT = "$at = Join-Path ([System.IO.Path]::GetTempPath()) ('blocklist-update-' + $PID)";
const KEEP = "Set-Content -LiteralPath (Join-Path $at 'keep.txt') -Value keep";
const TAKEN = [
  ['F15 a plain folder with a file', () => `New-Item -ItemType Directory -Path $at | Out-Null; ${KEEP}`, true, 1],
  ['F16 a registered worktree with a file', (fx) => `& git -C ${quoted(fx.primary)} worktree add --quiet --detach $at main; ${KEEP}`, true, 2],
  ['F17 an empty folder, where git worktree add would succeed', () => 'New-Item -ItemType Directory -Path $at | Out-Null', false, 1],
];
for (const [name, make, hasFile, worktrees] of TAKEN) {
  test(`${name} is at the job's path before the run: exit 1, left as it was`, win, () => {
    const fx = job();
    const r = fx.run({}, `${AT}; ${make(fx)}`);
    const left = readdirSync(fx.tmp).filter((n) => /^blocklist-update-\d+$/.test(n));
    assert.equal(left.length, 1, `the path that was there before the run must stay; exit ${r.status}; log:\n${r.log}`);
    if (hasFile) assert.ok(existsSync(join(fx.tmp, left[0], 'keep.txt')), `its file must stay; log:\n${r.log}`);
    assert.equal(fx.git(fx.primary, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).length, worktrees, r.log);
    assert.equal(r.status, 1, r.log);
    assert.match(r.log, /already exists/);
  });
}

test('R10c a whole-package block on a protected PyPI name stays out of the overlay', win, () => {
  const fx = job({ defaultNames: true });
  const r = fx.run({ STUB_MUTATE: 'addpypi:requests' });
  assert.equal(r.status, 0, r.log);
  assert.equal(JSON.parse(readFileSync(fx.overlay, 'utf8')).pypi.requests, undefined);
});

test('R10d a held name keeps its version block in the overlay and loses blocked_all there', win, () => {
  const fx = job();
  const r = fx.run({ STUB_MUTATE: 'addboth:react' });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(overlayNpm(fx).react?.blocked_versions, ['9.9.9']);
  assert.notEqual(overlayNpm(fx).react?.blocked_all, true);
});

// Day one adds an entry and the build fails. The npm feed reads its newest page only, so day two may not see it again.
for (const branchExists of [false, true]) {
  test(`R32 an entry that never reached the branch goes back the next day (branch ${branchExists ? 'exists' : 'absent'})`, win, () => {
    const fx = job();
    if (branchExists) assert.equal(fx.run().status, 0);
    assert.equal(fx.run({ STUB_ENTRY: 'day-one', BUILD_FAIL: '1' }).status, 1);
    const r = fx.run({ STUB_ENTRY: 'day-two' });
    assert.equal(r.status, 0, r.log);
    assert.match(r.log, /\[CARRY\] npm day-one/);
    assert.ok(branchList(fx)['day-one'] && branchList(fx)['day-two'], r.log);
    assert.ok(overlayNpm(fx)['day-one'] && overlayNpm(fx)['day-two']);
  });
}

test('R32c a quiet feed still commits the carried entry and opens the pull request', win, () => {
  const fx = job();
  fx.run({ STUB_ENTRY: 'day-one', BUILD_FAIL: '1' });
  const r = fx.run({ STUB_ENTRY: 'seeded-all' });
  assert.equal(r.status, 0, r.log);
  assert.ok(branchList(fx)['day-one'], r.log);
  assert.equal(calls(fx, 'POST').length, 1);
});

test('R33 a held block is carried too: into the branch, not into the overlay, named in the body', win, () => {
  const fx = job();
  assert.equal(fx.run({ STUB_MUTATE: 'add:react', BUILD_FAIL: '1' }).status, 1);
  const r = fx.run({ STUB_ENTRY: 'seeded-all' });
  assert.equal(r.status, 0, r.log);
  assert.equal(branchList(fx).react?.blocked_all, true, r.log);
  assert.equal(overlayNpm(fx).react, undefined);
  assert.match(calls(fx, 'POST')[0].fields.body, /npm:react/);
});

test('R34 an old overlay that is not JSON is ignored with a log line', win, () => {
  const fx = job();
  put(fx.overlay, '{"npm": {');
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /\[CARRY\].*ignored/);
  assert.ok(overlayNpm(fx)[STUB_ENTRY]);
});

test('R34b a bad record is skipped, a good one beside it is carried clean', win, () => {
  const fx = job();
  put(fx.overlay, JSON.stringify({ npm: {}, pypi: {}, pending: { npm: {
    broken: null, wrong: { blocked_all: 'yes' }, Seeded: { blocked_versions: ['2.0.0'] },
    good: { blocked_all: true, reason: 'line\nbreak', date: '2026-12-14', extra: 'x' },
  }, pypi: {} } }));
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  const npm = branchList(fx);
  assert.deepEqual(npm.good, { blocked_all: true, reason: 'line break', date: '2026-12-14' });
  assert.equal(npm.broken, undefined);
  assert.equal(npm.wrong, undefined);
  assert.equal(npm.Seeded, undefined, 'one key per name');
  assert.deepEqual(npm.seeded.blocked_versions, ['1.0.0', '2.0.0']);
  assert.match(r.log, /\[CARRY\].*broken/);
});

test('R35 a commit pushed to the branch during the run is never overwritten', win, () => {
  const fx = job();
  // The remote must allow a forced update here, so only what the job itself sends decides.
  fx.git(fx.root, ['-C', fx.remote, 'config', 'receive.denyNonFastForwards', 'false']);
  assert.equal(fx.run().status, 0);
  const r = fx.run({ STUB_ENTRY: 'second-pkg', STUB_RACE: fx.racer });
  assert.equal(r.status, 1, r.log);
  assert.equal(fx.git(fx.root, ['-C', fx.remote, 'log', '-1', '--format=%s', BRANCH]), 'actor');
});

test('R36 the updater removes an entry that only the branch holds: [GATE]', win, () => {
  const fx = job();
  assert.equal(fx.run().status, 0);
  const r = fx.run({ STUB_ENTRY: 'second-pkg', STUB_MUTATE: `remove:${STUB_ENTRY}` });
  assert.equal(r.status, 1, r.log);
  assert.match(r.log, /\[GATE\].*the list before the update/);
});

// An incomplete fetch writes the list and exits 1: the guard still gets the entries, and nothing is pushed.
test('R37 an updater that writes and then fails still gives the guard the overlay', win, () => {
  const fx = job();
  const r = fx.run({ STUB_MUTATE: 'partial' });
  assert.equal(r.status, 1, r.log);
  assert.ok(overlayNpm(fx)[STUB_ENTRY], r.log);
  assert.equal(hasBranch(fx), false);
});

const seededWith = (versions) => listText({ ...SEEDED, seeded: { blocked_versions: versions } });
const pins = (fx) => [...(branchList(fx).seeded?.blocked_versions ?? [])].sort();

test('R38 main removed a record: the merge adds only what the branch added', win, () => {
  const fx = job();
  assert.equal(fx.run({ STUB_MUTATE: 'pushver:seeded' }).status, 0);
  actorCommit(fx, 'main', LIST, listText({ 'seeded-all': { blocked_all: true } }), 'remove seeded');
  put(fx.overlay, '{"npm": {}, "pypi": {}}');
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(pins(fx), ['2.0.0'], r.log);
});

test('R39 main removed a version: the carry does not put it back', win, () => {
  const fx = job();
  assert.equal(fx.run({ STUB_MUTATE: 'pushver:seeded' }).status, 0);
  actorCommit(fx, 'main', LIST, seededWith(['3.0.0']), 'another version');
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(pins(fx), ['2.0.0', '3.0.0'], r.log);
});

test('R39b an entry that landed and was then removed on main is not carried back', win, () => {
  const fx = job();
  assert.equal(fx.run().status, 0);
  fx.git(fx.racer, ['fetch', '-q', 'origin']);
  fx.git(fx.racer, ['merge', '-q', '--no-ff', '-m', 'land', `origin/${BRANCH}`]);
  fx.git(fx.racer, ['push', '-q', 'origin', 'main']);
  actorCommit(fx, 'main', LIST, listText(SEEDED), 'remove the false positive');
  const r = fx.run({ STUB_ENTRY: 'second-pkg' });
  assert.equal(r.status, 0, r.log);
  assert.equal(branchList(fx)[STUB_ENTRY], undefined, r.log);
  assert.ok(branchList(fx)['second-pkg']);
});

test('R40 an open pull request against another base does not count', win, () => {
  const fx = job();
  writeFileSync(join(fx.root, 'gh-state.json'), JSON.stringify([{ number: 7, state: 'open', base: 'release', head: BRANCH, body: '' }]));
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.equal(calls(fx, 'POST').length, 1, r.log);
});

test('R41 with no -OverlayPath the job writes the file the guard reads from CCV3_BLOCKLIST_OVERLAY', win, () => {
  const fx = job({ envOverlay: true });
  const r = fx.run({ CCV3_BLOCKLIST_OVERLAY: fx.overlay, HOME: fx.root, USERPROFILE: fx.root });
  assert.equal(r.status, 0, r.log);
  assert.ok(overlayNpm(fx)[STUB_ENTRY], r.log);
});

test('R42 an entry that only the guard list holds still goes back the next day: main lacks it', win, () => {
  const fx = job();
  writeFileSync(fx.guardList, listText({ ...SEEDED, 'day-one': { blocked_all: true } }));
  assert.equal(fx.run({ STUB_ENTRY: 'day-one', BUILD_FAIL: '1' }).status, 1);
  const r = fx.run({ STUB_ENTRY: 'day-two' });
  assert.equal(r.status, 0, r.log);
  assert.ok(branchList(fx)['day-one'], r.log);
});

test('R43 an open pull request from another head does not count', win, () => {
  const fx = job();
  writeFileSync(join(fx.root, 'gh-state.json'), JSON.stringify([{ number: 7, state: 'open', base: 'main', head: 'card/other', body: '' }]));
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.equal(calls(fx, 'POST').length, 1, r.log);
});

test('R44 a carried version longer than 100 characters is kept whole', win, () => {
  const fx = job();
  const long = `1.0.0+${'a'.repeat(150)}`;
  put(fx.overlay, JSON.stringify({ npm: {}, pypi: {}, pending: { npm: { 'long-pin': { blocked_versions: [long] } }, pypi: {} } }));
  const r = fx.run();
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(branchList(fx)['long-pin']?.blocked_versions, [long], r.log);
});

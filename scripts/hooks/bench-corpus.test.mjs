// Card csr-measure: the hook bench corpus. Each test names the change that breaks it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { BASELINE_FILE, bench, CORPUS_DIR, classOf, freezeRefusal, GUARDS, main, readCorpus, runOnce } from './bench-corpus.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bench-corpus-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function corpusCopy(edit) {
  const dir = mkdtempSync(path.join(tmp, 'c-'));
  cpSync(CORPUS_DIR, dir, { recursive: true });
  edit?.(dir);
  return dir;
}
const fx = (over = {}) => ({ guard: 'rule-router', kind: 'none', name: 'x', expect: ['none'], payload: { tool_name: 'Read', tool_input: { file_path: '${PROJ}/a' } }, ...over });
const put = (dir, guard, file, obj) => { mkdirSync(path.join(dir, guard), { recursive: true }); writeFileSync(path.join(dir, guard, file), typeof obj === 'string' ? obj : JSON.stringify(obj)); };

// BC1: remove a fixture or edit a guard's required kinds without its fixture -> the real corpus reports a problem.
test('BC1: the real corpus has every required kind for every guard and no scrub hit', () => {
  const { fixtures, problems } = readCorpus();
  assert.deepEqual(problems, []);
  for (const [g, spec] of Object.entries(GUARDS)) for (const k of spec.kinds) assert.ok(fixtures.some((x) => x.guard === g && x.kind === k), `${g} ${k}`);
  assert.ok(Object.keys(GUARDS).length >= 5);
});

// BC2: drop the required-kind loop -> a corpus without a deny fixture passes.
test('BC2: a guard with no deny fixture is a problem that names the guard and the kind', () => {
  const dir = corpusCopy((d) => { for (const f of readdirSync(path.join(d, 'decision-gate'))) if (f.startsWith('deny-')) rmSync(path.join(d, 'decision-gate', f)); });
  assert.ok(readCorpus(dir).problems.includes('decision-gate: no deny fixture'));
});

// BC3: drop one scrub pattern -> that kind of leak passes the check.
test('BC3: a fixture with a real user path, a name, an email, a uuid or a token is a problem', () => {
  const leaks = {
    path: 'C:/Users/jane/work', name: 'dkhay', mail: 'a.b@example.org', uuid: '84b20362-a3da-405f-b833-f42333e11c54', tok: ['gh', 'p_'].join('') + 'abcdefgh12345678',
  };
  for (const [k, leak] of Object.entries(leaks)) {
    const dir = corpusCopy((d) => put(d, 'rule-router', 'none-leak.json', fx({ name: 'leak', payload: { tool_name: 'Bash', tool_input: { command: `echo ${leak}` } } })));
    assert.ok(readCorpus(dir).problems.some((p) => p.startsWith('rule-router/none-leak.json: holds')), k);
  }
});

// BC4: accept a file whose kind does not match its name or a missing expect -> a mislabeled fixture is benched as another kind.
test('BC4: a malformed fixture, a kind that disagrees with the file name and an unknown folder are problems', () => {
  const dir = corpusCopy((d) => {
    put(d, 'rule-router', 'none-bad.json', '{not json');
    put(d, 'rule-router', 'deny-wrongname.json', fx({ kind: 'none', name: 'wrongname' }));
    put(d, 'rule-router', 'none-noexpect.json', fx({ expect: [] }));
    put(d, 'mystery-guard', 'none-a.json', fx({ guard: 'mystery-guard' }));
  });
  const p = readCorpus(dir).problems.join('\n');
  assert.match(p, /none-bad\.json: not JSON/);
  assert.match(p, /deny-wrongname\.json: the file name must start with "none-"/);
  assert.match(p, /none-noexpect\.json: needs guard/);
  assert.match(p, /mystery-guard: a corpus folder with no GUARDS entry/);
});

// BC5: change a key in classOf (deny, ask, inject, message, block) -> the class of a real hook output moves.
test('BC5: classOf follows the trace out classes', () => {
  const j = (o) => JSON.stringify(o);
  assert.equal(classOf(j({ hookSpecificOutput: { permissionDecision: 'deny' } })), 'deny');
  assert.equal(classOf(j({ hookSpecificOutput: { permissionDecision: 'ask' } })), 'ask');
  assert.equal(classOf(j({ decision: 'block' })), 'block');
  assert.equal(classOf(j({ hookSpecificOutput: { additionalContext: 'x' } })), 'inject');
  assert.equal(classOf(j({ systemMessage: 'warn' })), 'message');
  // trace-boot.ts classifyObject reads systemMessage only: a bare message key is none there, so it is none here.
  assert.equal(classOf(j({ result: 'continue', message: 'warn' })), 'none');
  // trace-boot.ts classifyOut falls back to key tests when the text is not one JSON value (several lines, or cut): so does the bench.
  assert.equal(classOf(`${j({ note: 1 })}\n${j({ hookSpecificOutput: { permissionDecision: 'deny' } })}`), 'deny');
  assert.equal(classOf(`${j({ note: 1 })}\n${j({ decision: 'block' })}`), 'block');
  assert.equal(classOf(`x\n${j({ hookSpecificOutput: { additionalContext: 'a' } })}`), 'inject');
  for (const quiet of ['', '{}', j({ result: 'continue' }), 'not json', '[1]']) assert.equal(classOf(quiet), 'none', quiet);
});

// BC6: put the real home in the child env, or reuse one session id -> the live state is touched, or rule-router stops denying on run 2.
test('BC6: the bench runs the real built hooks in a sandbox: every fixture prints an expected class, and a rule-router deny repeats on each run', () => {
  const { fixtures } = readCorpus();
  const rep = bench({ fixtures, runs: 2, machine: () => ({ freeGB: 1, loadPct: 1 }) });
  assert.equal(rep.rows.length, fixtures.length);
  for (const r of rep.rows) { assert.equal(r.drift, undefined, `${r.guard} ${r.name} drifted ${r.drift}`); assert.ok(r.p50 > 0 && r.p95 >= r.p50, `${r.guard} ${r.name} timing`); }
  const lane = rep.rows.find((r) => r.guard === 'rule-router' && r.kind === 'deny');
  assert.equal(lane.out, 'deny');
  assert.equal(lane.drift, undefined);
});

// BC7: a hook that prints another class than its fixture expects must show as DRIFT, not as a timing (main turns any drift row into exit 1).
test('BC7: a fixture whose hook prints an unexpected class is marked DRIFT with the class it printed', () => {
  const rep = bench({ fixtures: [{ ...fx({ guard: 'rule-router', kind: 'deny', name: 'wrong', expect: ['deny'] }), payload: { tool_name: 'Read', tool_input: { file_path: '${PROJ}/a' } } }], runs: 1, machine: () => ({ freeGB: 1, loadPct: 1 }) });
  assert.deepEqual(rep.rows[0].drift, ['none']);
});

// BC8: take any text as a sha, or skip the dist comparison -> a baseline is named for a sha whose hooks were not measured.
test('BC8: freeze refuses a short sha, an unknown sha and a sha whose dist differs from HEAD', () => {
  const dir = mkdtempSync(path.join(tmp, 'git-'));
  const git = (...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...a], { encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(path.join(dir, '.claude', 'hooks', 'dist'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'hooks', 'dist', 'a.mjs'), 'one');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const first = git('rev-parse', 'HEAD').stdout.trim();
  assert.equal(freezeRefusal(first, dir), null);
  assert.match(freezeRefusal('abc123', dir), /full 40-character sha/);
  assert.match(freezeRefusal('0'.repeat(40), dir), /not a commit/);
  writeFileSync(path.join(dir, '.claude', 'hooks', 'dist', 'a.mjs'), 'two');
  assert.match(freezeRefusal(first, dir), /uncommitted|differs/);
  git('add', '-A'); git('commit', '-q', '-m', 'two');
  assert.match(freezeRefusal(first, dir), /differs from the dist at/);
});

// BC9: accept an unknown command or a bad --runs -> a typo runs a default bench.
test('BC9: an unknown command or a bad --runs exits 2', () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal(main(['bogus']), 2);
    assert.equal(main(['run', '--runs', '0']), 2);
    assert.equal(main(['run', '--runz', '3']), 2);
    assert.equal(main(['check']), 0);
  } finally { console.error = quiet; }
});

test('BC10: runOnce puts the placeholders in the payload and the sandbox home in the child env', () => {
  let seen;
  runOnce({ repo: 'R', guard: 'g', payload: { tool_name: 'Read', tool_input: { file_path: '${PROJ}/a', note: '${SESSION}' } }, home: 'H', proj: 'C:\\p', session: 's1', spawn: (cmd, args, opts) => { seen = { args, opts }; return { status: 0, stdout: '{}' }; } });
  const input = JSON.parse(seen.opts.input);
  assert.equal(input.tool_input.file_path, 'C:/p/a');
  assert.equal(input.tool_input.note, 's1');
  assert.equal(input.session_id, 's1');
  assert.equal(seen.opts.env.USERPROFILE, 'H');
  assert.equal(seen.opts.env.HOME, 'H');
  assert.equal(seen.opts.env.CONTINUOUS_CLAUDE_DB_URL, '');
});

// BC11: treat an empty stdout from a killed, timed-out or unspawned hook as the class none -> a dead hook passes a fixture that expects none.
test('BC11: a run with a spawn error or a signal is failed, not a none sample; a plain empty output is still none', () => {
  const go = (r) => runOnce({ repo: 'R', guard: 'g', payload: { tool_name: 'Read', tool_input: {} }, home: 'H', proj: 'P', session: 's', spawn: () => r });
  assert.equal(go({ status: null, stdout: '', error: new Error('spawn x ENOENT') }).failed, true);
  assert.equal(go({ status: null, stdout: '', signal: 'SIGTERM' }).failed, true);
  assert.equal(go({ status: null, stdout: '', error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }).failed, true);
  assert.equal(go({ status: 0, stdout: '' }).failed, false);
  assert.equal(go({ status: 0, stdout: '' }).out, 'none');
  assert.notEqual(go({ status: null, stdout: '', signal: 'SIGKILL' }).out, 'none');
});

// BC12: keep a failed run in the p50 or the drift check -> one dead run shifts the timing and a fixture that expects none accepts it.
test('BC12: failed timed runs are counted apart, left out of the timing and the drift check, and a row with one is flagged', () => {
  let call = 0;
  const spawn = () => { call += 1; return call === 3 ? { status: null, stdout: '', signal: 'SIGTERM' } : { status: 0, stdout: '{}' }; };
  const rep = bench({ fixtures: [fx({ expect: ['none'] })], runs: 3, spawn, machine: () => ({ freeGB: 1, loadPct: 1 }) });
  const row = rep.rows[0];
  assert.equal(row.failed, 1);
  assert.equal(row.drift, undefined, 'a failed run is not a drift class');
  assert.equal(row.n, 2, 'the timing counts the two good runs');
  const dead = bench({ fixtures: [fx({ expect: ['none'] })], runs: 2, spawn: () => ({ status: null, stdout: '', signal: 'SIGTERM' }), machine: () => ({ freeGB: 1, loadPct: 1 }) }).rows[0];
  assert.equal(dead.failed, 2);
  assert.equal(dead.p50, null);
});

// BC13: write the baseline before the drift check -> a freeze that drifts replaces the accepted baseline.
test('BC13: a freeze with a drifted or failed row writes nothing and exits 1; a clean freeze writes the baseline', () => {
  const quiet = console.error;
  const log = console.log;
  console.error = () => {};
  console.log = () => {};
  const row = { guard: 'g', kind: 'none', name: 'n', out: 'none', n: 1, p50: 1, p95: 1, min: 1, max: 1 };
  const report = (rows) => () => ({ schema: 1, at: 'x', node: 'v', platform: 'p', runsPerFixture: 1, machine: { before: { freeGB: 1, loadPct: 1 }, after: {} }, rows });
  const sha = 'a'.repeat(40);
  try {
    for (const bad of [{ ...row, drift: ['deny'] }, { ...row, failed: 1 }]) {
      const writes = [];
      assert.equal(main(['freeze', '--sha', sha], undefined, { benchFn: report([bad]), refuse: () => null, write: (f) => writes.push(f) }), 1);
      assert.deepEqual(writes, [], 'nothing is written');
    }
    const writes = [];
    assert.equal(main(['freeze', '--sha', sha], undefined, { benchFn: report([row]), refuse: () => null, write: (f) => writes.push(f) }), 0);
    assert.deepEqual(writes, [BASELINE_FILE]);
  } finally { console.error = quiet; console.log = log; }
});

// BC14: let the push-main fixture accept inject or ask -> a regression from a hard deny to a warning passes the bench.
test('BC14: the decision-gate push-main fixture expects exactly deny', () => {
  const f = readCorpus().fixtures.find((x) => x.guard === 'decision-gate' && x.name === 'push-main');
  assert.deepEqual(f.expect, ['deny']);
});

// BC15 (card csr-measure-fixes, finding 2): the rule-router writes its session markers under CLAUDE_RULE_ROUTER_STATE_DIR, else os.tmpdir().
// Breaks it: the bench env does not set the variable -> every run leaves marker folders in the real temp folder.
test('BC15: the child env keeps the rule-router markers inside the sandbox home', () => {
  let seen;
  runOnce({ repo: 'R', guard: 'rule-router', payload: { tool_name: 'Read', tool_input: {} }, home: 'H', proj: 'P', session: 's', spawn: (cmd, args, opts) => { seen = opts; return { status: 0, stdout: '{}' }; } });
  assert.equal(seen.env.CLAUDE_RULE_ROUTER_STATE_DIR, 'H');
});

// BC16 (finding 3): a fixture of kind none must take the ignored-tool path of its guard. For file-claims a Bash call takes the shell branch.
// Breaks it: a file-claims none fixture uses a shell tool again.
test('BC16: every none fixture of file-claims uses a tool the guard ignores, not a shell tool', () => {
  const { fixtures } = readCorpus();
  const none = fixtures.filter((f) => f.guard === 'file-claims' && f.kind === 'none');
  assert.ok(none.length >= 1, 'file-claims needs a none fixture');
  for (const f of none) assert.ok(!['Bash', 'PowerShell'].includes(f.payload.tool_name), `${f.name} uses ${f.payload.tool_name}`);
});

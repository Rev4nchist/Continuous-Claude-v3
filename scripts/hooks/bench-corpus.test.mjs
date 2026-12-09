// Card csr-measure: the hook bench corpus. Each test names the change that breaks it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { bench, CORPUS_DIR, classOf, freezeRefusal, GUARDS, main, readCorpus, runOnce } from './bench-corpus.mjs';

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
  assert.equal(classOf(j({ result: 'continue', message: 'warn' })), 'message');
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

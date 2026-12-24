// Card pages-v2-data-run-export, step 3: reconcile.mjs recounts from git and stops a wrong page.
// The fixture is a real temp repo. Its counts are set by hand here, so the test does not repeat the checker's rule.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir } from '../lib/temp-tracker.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'reconcile.mjs');
const ROOT = makeTempDir('reconcile-');
const REPO = join(ROOT, 'repo');
let TIP = '';

const git = (args, when) => execFileSync('git', ['-C', REPO, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
  encoding: 'utf8', env: when ? { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : process.env,
}).trim();
const commit = (text, when) => git(['commit', '--allow-empty', '-m', text], when);
const land = (n, branch, workAt, landAt) => {
  git(['checkout', '-q', '-b', branch]);
  commit(`work of ${branch}`, workAt);
  git(['checkout', '-q', 'main']);
  git(['merge', '--no-ff', '-m', `Merge pull request #${n} from Rev4nchist/${branch}`, branch], landAt);
};

before(() => {
  mkdirSync(REPO);
  execFileSync('git', ['init', '-q', '-b', 'main', REPO]);
  git(['config', 'core.hooksPath', 'no-hooks']);
  // The park list of the map is read from `main`. It goes into the first commit, so no count moves.
  mkdirSync(join(REPO, 'docs', 'review-engine'), { recursive: true });
  writeFileSync(join(REPO, 'docs', 'review-engine', 'map.md'), '## Parked to 2027\n');
  git(['add', 'docs']);
  commit('start', '2026-12-21T10:00:00-06:00'); // 21 Dec: 1 commit
  land(1, 'b1', '2026-12-22T09:00:00-06:00', '2026-12-22T11:00:00-06:00'); // 22 Dec: 2 commits, 1 land
  land(2, 'b2', '2026-12-23T01:00:00-06:00', '2026-12-23T07:00:00-06:00'); // 23 Dec: 2 commits, 1 land
  TIP = git(['rev-parse', 'HEAD']);
  // One typed source that git does not track: its age comes from the file time.
  const typed = join(REPO, 'scripts', 'coordination', 'lane-projects.json');
  mkdirSync(dirname(typed), { recursive: true });
  writeFileSync(typed, '{}\n');
  utimesSync(typed, new Date('2026-12-21T10:00:00-06:00'), new Date('2026-12-21T10:00:00-06:00'));
});
after(() => rmSync(ROOT, { recursive: true, force: true }));

const COUNTS = { '2026-12-21': [1, 0], '2026-12-22': [2, 1], '2026-12-23': [2, 1] };

/** A correct run folder. `change` edits the plain objects before they are written. */
function runFolder(change = () => {}) {
  const dir = mkdtempSync(join(ROOT, 'run-'));
  const history = [];
  for (let t = Date.parse('2026-01-09T00:00:00Z'); t <= Date.parse('2026-12-23T00:00:00Z'); t += 864e5) {
    const day = new Date(t).toISOString().slice(0, 10);
    const [commits, prs] = COUNTS[day] ?? [0, 0];
    history.push({ day, commits, prs: day >= '2026-12-22' ? prs : '', closed: 0, created: 0, open_eod: 0 });
  }
  const run = {
    facts: {
      asof: { iso: '2026-12-23T14:15:16.000Z' },
      day: { date: '2026-12-23', start: '2026-12-23T06:00:00.000Z', end: '2026-12-24T06:00:00.000Z' },
      ref: 'fork/main', ref_sha: TIP, lands: [{ pr: 2 }],
      board: { sessions: [], blocked_no_ask: 0, new_cards: 0, parked: 0 },
    },
    history,
    rollup: {
      'lens.commits.total': [5, ''], 'lens.prs.total': [2, ''], 'today.commits': [2, ''], 'today.prs': [1, ''],
      'w1.now.commits': [2, ''], 'w1.now.prs': [1, ''], 'w1.from': ['', '2026-12-22'], 'w1.to': ['', '2026-12-22'],
      'w7.now.commits': [3, ''], 'w7.now.prs': [1, ''], 'w7.from': ['', '2026-12-16'], 'w7.to': ['', '2026-12-22'],
      'w14.now.commits': [3, ''], 'w14.now.prs': [1, ''], 'w14.from': ['', '2026-12-09'], 'w14.to': ['', '2026-12-22'],
      'board.held': [0, ''], 'board.noask': [0, ''], 'board.blocked': [0, ''], 'board.blocked_2027': [0, ''], 'board.waiting': [0, ''], 'board.on_2027_list': [0, ''],
    },
    exportedAt: '2026-12-23T14:15:17Z',
    held: [],
    // The lane board of the fixture, as the database would give it: no lane.
    events: { lanes: [], events: [] },
  };
  change(run);
  const data = join(dir, 'progress', 'data');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(dir, 'facts.json'), JSON.stringify(run.facts));
  writeFileSync(join(data, 'history.csv'), ['day,commits,prs,closed,created,open_eod', ...run.history.map((h) => `${h.day},${h.commits},${h.prs},${h.closed},${h.created},${h.open_eod}`)].join('\n') + '\n');
  writeFileSync(join(dir, 'events.json'), JSON.stringify(run.events));
  writeFileSync(join(data, 'rollup.csv'), ['id,value,text', ...Object.entries(run.rollup).map(([id, [v, text]]) => `${id},${v},${text}`)].join('\n') + '\n');
  writeFileSync(join(data, 'freshness.csv'), `exported_at,export_shown,ref\n${run.exportedAt},"23 Dec, 08:15",fork/main\n`);
  writeFileSync(join(dir, 'progress', 'held.json'), JSON.stringify(run.held));
  return dir;
}
// --events stands in for the database, and only with the test variable: no test reads the live board.
const check = (dir, ...extra) => spawnSync(process.execPath, [SCRIPT, '--facts', join(dir, 'facts.json'), '--progress', join(dir, 'progress'), '--repo', REPO, '--events', join(dir, 'events.json'), ...extra], { encoding: 'utf8', env: { ...process.env, RECONCILE_TEST: '1' } });
const row = (run, day) => run.history.find((h) => h.day === day);
const out = (r) => `${r.stdout}${r.stderr}`;

test('RC1: a page that agrees with git exits 0 and prints the age of the typed sources', () => {
  const r = check(runFolder());
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /R1 ok/);
  assert.match(r.stdout, /R2 ok/);
  assert.match(r.stdout, /R6 scripts\/coordination\/lane-projects\.json: changed 2026-12-21, 2 days old/);
});

test('RC2: the page of 23 Dec built from the nightly export fails R1 and R2 names the missing day and its lands', () => {
  const r = check(runFolder((run) => {
    run.exportedAt = '2026-12-23T05:56:24Z';
    run.history.pop();
  }));
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /R1 FAIL .*2026-12-23T05:56:24Z/);
  assert.match(r.stdout, /R2 FAIL history\.csv 2026-12-23: no row, git has 1 lands and 2 commits/);
});

test('RC9: an older blank cell that no one named fails, and no total is printed from it; each fault prints one line', () => {
  const r = check(runFolder((run) => { row(run, '2026-03-01').commits = ''; run.history = run.history.filter((h) => h.day !== '2026-04-01'); }));
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /R2 FAIL history\.csv commits: 1 blank cells are not named as held back, the first is 2026-03-01/);
  assert.doesNotMatch(r.stdout, /commits total: page/);
  assert.equal(r.stdout.split('\n').filter((l) => l.includes('2026-04-01')).length, 1, out(r));
});

test('RC3: one cell changed by hand fails with the cell and both values', () => {
  const r = check(runFolder((run) => { row(run, '2026-12-22').commits = 7; }));
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /R2 FAIL history\.csv 2026-12-22 commits: page 7, git 2/);
});

test('RC4: a blank cell fails unless the build named it as held back, and a held value is never printed', () => {
  const blank = (held) => check(runFolder((run) => { row(run, '2026-12-22').commits = ''; run.held = held; }));
  const unnamed = blank([]);
  assert.equal(unnamed.status, 1, out(unnamed));
  assert.match(unnamed.stdout, /R2 FAIL history\.csv 2026-12-22 commits: blank/);
  const named = blank(['history.commits[2026-12-22]']);
  assert.equal(named.status, 0, out(named));
  assert.match(named.stdout, /history\.commits\[2026-12-22\]: held back, not compared/);
  assert.doesNotMatch(named.stdout, /2026-12-22[^\n]*git/);
});

test('RC5: a wrong total over a held day fails and prints no number of either side', () => {
  const r = check(runFolder((run) => {
    row(run, '2026-12-22').commits = '';
    run.held = ['history.commits[2026-12-22]'];
    run.rollup['lens.commits.total'] = [41, ''];
  }));
  assert.equal(r.status, 1, out(r));
  const line = r.stdout.split('\n').find((l) => l.includes('lens.commits.total'));
  assert.match(line, /differs from git/);
  assert.doesNotMatch(line, /41|\b5\b/);
});

test('RC6: a window that does not end on the last full day fails', () => {
  const r = check(runFolder((run) => { run.rollup['w7.to'] = ['', '2026-12-23']; }));
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /R2 FAIL rollup w7\.to: page 2026-12-23, git 2026-12-22/);
});

test('RC7: Today lands that differ from git fail', () => {
  const r = check(runFolder((run) => { run.facts.lands = []; }));
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /R2 FAIL facts\.lands: Today has 0, git has 1/);
});

test('RC14: the recount of the Today lands leaves out a merge of another owner', () => {
  const repo = join(ROOT, 'two-owners');
  execFileSync('git', ['clone', '-q', REPO, repo]);
  const run = (args, when) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    encoding: 'utf8', env: when ? { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : process.env,
  }).trim();
  run(['remote', 'add', 'fork', 'https://github.com/rev4nchist/x.git']);
  run(['checkout', '-q', '-b', 'theirs']);
  run(['commit', '--allow-empty', '-m', 'their work'], '2026-12-23T08:00:00-06:00');
  run(['checkout', '-q', 'main']);
  run(['merge', '--no-ff', '-m', 'Merge pull request #9 from other/theirs', 'theirs'], '2026-12-23T08:30:00-06:00');
  const dir = runFolder((r) => { r.facts.ref_sha = run(['rev-parse', 'HEAD']); r.facts.lands = [{ pr: 2 }, { pr: null }]; });
  const r = spawnSync(process.execPath, [SCRIPT, '--facts', join(dir, 'facts.json'), '--repo', repo, '--today-only'], { encoding: 'utf8' });
  assert.equal(r.status, 0, out(r));
});

test('RC10: a held name excuses a blank cell only; a value shown under it fails and prints no number', () => {
  const r = check(runFolder((run) => {
    row(run, '2026-12-22').commits = 7;
    row(run, '2026-03-01').commits = 8;
    run.rollup['w1.now.prs'] = [9, ''];
    run.held = ['history.commits[2026-12-22]', 'history.commits[2026-03-01]', 'rollup.value[w1.now.prs]'];
  }));
  assert.equal(r.status, 1, out(r));
  const fails = r.stdout.split('\n').filter((l) => l.startsWith('R2 FAIL'));
  for (const name of ['history.commits[2026-12-22]', 'rollup.value[w1.now.prs]']) {
    assert.ok(fails.some((l) => l === `R2 FAIL ${name}: named as held back, but the cell shows a value`), out(r));
  }
  assert.ok(fails.includes('R2 FAIL history.csv commits: 1 older cells are named as held back but show a value, the first is 2026-03-01'), out(r));
});

test('RC11: a window date that the build held back is not compared and does not fail', () => {
  const r = check(runFolder((run) => { run.rollup['w7.from'] = ['', '2026-12-…']; run.held = ['rollup.text[w7.from]']; }));
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /rollup\.text\[w7\.from\]: held back, not compared/);
});

test('RC12: an export time cut to whole seconds does not fail at the lower bound of R1', () => {
  // The build allows 60 s before the facts clock on the full time. The cell that it writes has no milliseconds.
  const at = (exportedAt) => check(runFolder((run) => { run.facts.asof.iso = '2026-12-23T14:15:16.900Z'; run.exportedAt = exportedAt; }));
  const edge = at('2026-12-23T14:14:16Z');
  assert.equal(edge.status, 0, out(edge));
  assert.equal(at('2026-12-23T14:14:15Z').status, 1);
});

test('RC13: --today-only recounts the Today lands with no progress folder, and needs the flag', () => {
  const alone = (change, ...flags) => spawnSync(process.execPath, [SCRIPT, '--facts', join(runFolder(change), 'facts.json'), '--repo', REPO, ...flags], { encoding: 'utf8' });
  const good = alone(undefined, '--today-only');
  assert.equal(good.status, 0, out(good));
  assert.match(good.stdout, /Lane Progress not checked/);
  const bad = alone((run) => { run.facts.lands = []; }, '--today-only');
  assert.equal(bad.status, 1, out(bad));
  assert.match(bad.stdout, /R2 FAIL facts\.lands: Today has 0, git has 1/);
  assert.equal(alone(undefined).status, 2, 'no progress folder and no flag');
  assert.equal(check(runFolder(), '--today-only').status, 2, 'a progress folder and the flag together');
});

/** A lane closed, reopened and closed again, and a reminder that counts nowhere. The page cells that agree with it. */
function reopened(run) {
  run.events = {
    lanes: [{ id: 'a', state: 'done', track: 'ops', created_at: '2026-12-16T15:00:00Z' }, { id: 'rem', state: 'backlog', track: 'reminders', created_at: '2026-12-18T15:00:00Z' }],
    events: [['2026-12-17', true], ['2026-12-19', false], ['2026-12-20', true]].map(([day, done]) => ({ lane_id: 'a', occurred_at: `${day}T15:00:00Z`, done })),
  };
  Object.assign(row(run, '2026-12-16'), { created: 1, open_eod: 1 });
  row(run, '2026-12-19').open_eod = 1;
  row(run, '2026-12-20').closed = 1;
}

test('RC14: R3 replays the lane events: a reopened lane is open between its two closes, and a wrong day end fails', () => {
  const good = check(runFolder(reopened));
  assert.equal(good.status, 0, out(good));
  assert.match(good.stdout, /R3 ok/);
  const bad = check(runFolder((run) => { reopened(run); row(run, '2026-12-19').open_eod = 0; }));
  assert.equal(bad.status, 1, out(bad));
  assert.match(bad.stdout, /R3 FAIL history\.csv 2026-12-19 open_eod: page 0, events 1/);
  const held = check(runFolder((run) => { reopened(run); row(run, '2026-12-19').open_eod = ''; run.held = ['history.open_eod[2026-12-19]']; }));
  assert.equal(held.status, 0, out(held));
  assert.match(held.stdout, /R3 history\.open_eod\[2026-12-19\]: held back, not compared/);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--facts', 'x', '--progress', 'y', '--events', 'z'], { encoding: 'utf8' }).status, 2, '--events without the test variable');
});

test('RC15: R4 the two pages must hold the same held, blocked-with-no-ask, new-card and land counts', () => {
  const r = check(runFolder((run) => { run.facts.board = { sessions: [{ lapsed: false }, { lapsed: false, apart: true }, { lapsed: true }], blocked_no_ask: 3, new_cards: 2, parked: 4 }; }));
  assert.match(r.stdout, /R4 FAIL parked lanes: Today 4, Lane Progress 0/);
  assert.equal(r.status, 1, out(r));
  assert.match(r.stdout, /R4 FAIL lanes held: Today 1, Lane Progress 0/);
  assert.match(r.stdout, /R4 FAIL blocked with no ask: Today 3, Lane Progress 0/);
  assert.match(r.stdout, /R4 FAIL new cards: Today 2, Lane Progress 0/);
  assert.equal(check(runFolder((run) => { delete run.facts.board; })).status, 2, 'no Today board to compare with');
});

/** Blocked lanes made today: two parked (a later-list reason, a deferred note), one waiting, and a reminder that counts nowhere. */
function blockedToday(run) {
  const lane = (id, o = {}) => ({ id, state: 'blocked', track: 'ops', created_at: '2026-12-23T07:00:00Z', ...o });
  run.events = {
    lanes: [lane('p', { blocked_reason: '2027 later list (cut list)' }), lane('n', { note: 'DEFERRED: not before 2027' }), lane('w'), lane('r', { track: 'reminders' })],
    events: [],
  };
  Object.assign(run.rollup, { 'board.blocked': [3, ''], 'board.blocked_2027': [2, ''], 'board.waiting': [1, ''] });
}

test('RC16: R5 counts the parked blocked lanes itself, and blocked is parked plus waiting', () => {
  const good = check(runFolder(blockedToday));
  assert.equal(good.status, 0, out(good));
  assert.match(good.stdout, /R5 ok/);
  const moved = check(runFolder((run) => { blockedToday(run); run.rollup['board.blocked_2027'] = [3, '']; run.rollup['board.waiting'] = [0, '']; }));
  assert.equal(moved.status, 1, out(moved));
  assert.match(moved.stdout, /R5 FAIL parked and blocked: page 3, the board has 2/);
  const sum = check(runFolder((run) => { blockedToday(run); run.rollup['board.waiting'] = [2, '']; }));
  assert.match(sum.stdout, /R5 FAIL blocked: 3 is not 2 parked and 2 waiting/);
});

test('RC18: R4 and R5 also fail a held name over a shown value; a held blank cell is not compared', () => {
  const shown = check(runFolder((run) => {
    blockedToday(run);
    run.held = ['rollup.value[board.on_2027_list]', 'rollup.value[board.blocked_2027]'];
  }));
  assert.match(shown.stdout, /R4 FAIL rollup\.value\[board\.on_2027_list\]: named as held back, but the cell shows a value/);
  assert.match(shown.stdout, /R5 FAIL rollup\.value\[board\.blocked_2027\]: named as held back, but the cell shows a value/);
  assert.equal(shown.status, 1, out(shown));
  const blank = check(runFolder((run) => {
    blockedToday(run);
    run.rollup['board.blocked_2027'] = ['', ''];
    run.held = ['rollup.value[board.blocked_2027]'];
  }));
  assert.equal(blank.status, 0, out(blank));
  assert.match(blank.stdout, /R5 a part of the parked split is held back, not compared/);
});

test('RC19: R3 also counts the closes of today so far', () => {
  const closedToday = (run) => {
    run.events = { lanes: [{ id: 't', state: 'done', track: 'ops', created_at: '2026-12-23T07:00:00Z' }], events: [{ lane_id: 't', occurred_at: '2026-12-23T08:00:00Z', done: true }] };
  };
  const bad = check(runFolder(closedToday));
  assert.match(bad.stdout, /R3 FAIL history\.csv 2026-12-23 closed: page 0, events 1/);
  assert.equal(bad.status, 1, out(bad));
  const good = check(runFolder((run) => { closedToday(run); row(run, '2026-12-23').closed = 1; }));
  assert.equal(good.status, 0, out(good));
});

test('RC20: a park map that cannot be read exits 2, never an empty park list', () => {
  git(['branch', '-m', 'main', 'gone']); // a checkout with no local main
  try {
    const r = check(runFolder(blockedToday));
    assert.match(out(r), /cannot read the park list of the map/);
    assert.equal(r.status, 2, out(r));
  } finally { git(['branch', '-m', 'gone', 'main']); }
});

test('RC17: R3 a lane closed after the export was open on the page; only a lane with no signal at all was never open', () => {
  const r = check(runFolder((run) => {
    reopened(run);
    // Both are done on the board now. 'late' has a done signal after the export, 'born' has none ever.
    run.events.lanes.push({ id: 'late', state: 'done', track: 'ops', created_at: '2026-12-16T16:00:00Z', silent: false }, { id: 'born', state: 'done', track: 'ops', created_at: '2026-12-16T16:00:00Z', silent: true });
    row(run, '2026-12-16').created = 3;
    for (const [day, open] of [['16', 2], ['17', 1], ['18', 1], ['19', 2], ['20', 1], ['21', 1], ['22', 1]]) row(run, `2026-12-${day}`).open_eod = open;
  }));
  assert.equal(r.status, 0, out(r));
  assert.match(r.stdout, /R3 ok/);
});

test('RC8: what cannot be checked exits 2, never 0', () => {
  const noCommit = check(runFolder((run) => { delete run.facts.ref_sha; }));
  assert.equal(noCommit.status, 2, out(noCommit));
  assert.match(noCommit.stderr, /ref_sha/);
  assert.equal(check(runFolder((run) => { delete run.facts.ref_sha; }), '--ref', TIP).status, 0, 'an explicit ref is allowed for old facts');
  const noData = runFolder();
  rmSync(join(noData, 'progress', 'data', 'history.csv'));
  assert.equal(check(noData).status, 2);
  assert.equal(check(runFolder((run) => { run.facts.ref_sha = 'f'.repeat(40); })).status, 2, 'a commit that git does not hold');
});

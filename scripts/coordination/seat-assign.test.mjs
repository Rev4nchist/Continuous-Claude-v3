// seat-assign.test.mjs (card coord-seat-assign). Every row uses stub inputs and a temp folder: no board, no peer, no store and no real file in
// ~/.claude is read or written. Run: node --test scripts/coordination/seat-assign.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as A from './seat-assign.mjs';

const NOW = Date.parse('2026-12-03T15:00:00Z');
const lane = (o) => ({ id: 'x', title: 'T', state: 'ready', band: 'P1', priority: 50, due_at: null, waits_on: [], owner_session_id: null,
  owner_name: null, scope: 'prose scope with no path', note: 'SECRET-NOTE-TEXT', claimed_at: null, ...o });
const held = (id, scope) => lane({ id, state: 'active', owner_session_id: `${id}-sid-0000-0000`, owner_name: `Holder ${id}`, scope });
const tmp = () => mkdtempSync(path.join(tmpdir(), 'seat-assign-'));
const MEM = { freeGB: 12.5, heavyRuns: 1 };
const run = (lanes, extra = {}) => A.pickOf({ lanes, programReady: [], memory: MEM, builders: 3, ...extra });

test('A1 pathsOf reads backticked paths only; prose gives an empty list', () => {
  assert.deepEqual(A.pathsOf('OWNS: `scripts/a/b.mjs`, `docs/x/` and `file.md`. NEVER: `lane.mjs`'), ['scripts/a/b.mjs', 'docs/x', 'file.md', 'lane.mjs']);
  assert.deepEqual(A.pathsOf('OWNS: the sampler script and its log'), []);
  assert.deepEqual(A.pathsOf('use `some-id` and `--flag`'), []);
});

test('A2 two lanes that name the same path: the second is dropped and the text names the overlap', () => {
  const lanes = [held('h1', 'OWNS: `scripts/coordination/seat-x.mjs`'), lane({ id: 'c1', scope: 'OWNS: `scripts/coordination/seat-x.mjs`' }),
    lane({ id: 'c2', scope: 'OWNS: `scripts/other/y.mjs`' })];
  const r = run(lanes);
  assert.deepEqual(r.picks.map((p) => p.id), ['c2']);
  assert.match(r.lines.join('\n'), /DROP c1: overlaps h1 on scripts\/coordination\/seat-x\.mjs/);
});

test('A3 a folder path overlaps a file inside it; two candidates that overlap give one pick', () => {
  const lanes = [lane({ id: 'c1', band: 'P0', scope: 'OWNS: `apps/agentic-os/`' }), lane({ id: 'c2', band: 'P1', scope: 'OWNS: `apps/agentic-os/src/a.ts`' })];
  const r = run(lanes);
  assert.deepEqual(r.picks.map((p) => p.id), ['c1']);
  assert.match(r.lines.join('\n'), /DROP c2: overlaps c1 on apps\/agentic-os\/src\/a\.ts/);
});

test('A4 a prose scope prints overlap unknown, never no overlap', () => {
  const r = run([lane({ id: 'c1', scope: 'OWNS: the sampler script' }), lane({ id: 'c2', scope: 'OWNS: `a/b.mjs`' })]);
  const text = r.lines.join('\n');
  assert.match(text, /PICK c1 .*overlap unknown/);
  assert.match(text, /PICK c2 .*overlap none/);
  assert.doesNotMatch(text.split('\n').find((l) => l.startsWith('PICK c1')), /no overlap|overlap none/);
});

test('A5 an open waits_on drops the lane and names the lane it waits on', () => {
  const r = run([lane({ id: 'c1', waits_on: ['dep-a', 'dep-b'] }), lane({ id: 'c2' })]);
  assert.deepEqual(r.picks.map((p) => p.id), ['c2']);
  assert.match(r.lines.join('\n'), /DROP c1: waits on dep-a, dep-b/);
});

test('A6 picks follow the shared order (band, due time, priority, id); held, done and blocked lanes are never picks', () => {
  const lanes = [lane({ id: 'z-p2', band: 'P2' }), lane({ id: 'b-p1', band: 'P1', priority: 60 }), lane({ id: 'a-p1', band: 'P1', priority: 60 }),
    lane({ id: 'late-p1', band: 'P1', priority: 10 }), lane({ id: 'gone', state: 'done' }), lane({ id: 'stuck', state: 'blocked' }), held('busy', 'x')];
  assert.deepEqual(run(lanes).picks.map((p) => p.id), ['late-p1', 'a-p1', 'b-p1', 'z-p2']);
});

test('A7 a re- lane is a pick only when program.mjs ready names it; the others come from the board', () => {
  const lanes = [lane({ id: 're-a', band: 'P0' }), lane({ id: 're-b', band: 'P0' }), lane({ id: 'plain', band: 'P2' })];
  const r = run(lanes, { programReady: ['re-b'] });
  assert.deepEqual(r.picks.map((p) => p.id), ['re-b', 'plain']);
  assert.match(r.lines.join('\n'), /DROP re-a: not ready in the review-engine map/);
});

test('A8 a program.mjs that cannot be read says so and drops every re- lane', () => {
  const r = run([lane({ id: 're-a' }), lane({ id: 'plain' })], { programReady: null });
  assert.deepEqual(r.picks.map((p) => p.id), ['plain']);
  assert.match(r.lines.join('\n'), /not checked: program\.mjs ready/);
});

test('A9 no lane fits: the new-card text is printed with a band, and no pick line', () => {
  const r = run([lane({ id: 'c1', waits_on: ['d'] })]);
  assert.equal(r.picks.length, 0);
  const text = r.lines.join('\n');
  assert.match(text, /NO FIT/);
  assert.match(text, /new card.*Dave's tap.*band P2/i);
  assert.doesNotMatch(text, /^PICK /m);
});

test('A10 every pick run shows free memory, live heavy runs and the builder count', () => {
  const text = run([lane({ id: 'c1' })]).lines.join('\n');
  assert.match(text, /free 12\.5 GB/);
  assert.match(text, /heavy runs 1/);
  assert.match(text, /builders 3/);
});

test('A11 word sends one say through the stub and writes one assign row; the text holds lane, title, claim command and milestone file', async () => {
  const dir = tmp();
  const sent = []; const rows = [];
  try {
    const l = lane({ id: 'c1', title: 'Card one', scope: 'OWNS: `a/b.mjs`', done_when: 'tests pass', waits_on: [] });
    const code = await A.wordCmd({ to: 'Cockpit', laneId: 'c1' }, {
      lanes: [l], tempDir: dir, now: () => NOW,
      send: (o) => { sent.push({ ...o, text: readFileSync(o.file, 'utf8') }); return { code: 0 }; },
      writeRow: (r) => { rows.push(r); return { ok: true }; },
    });
    assert.equal(code, 0);
    assert.equal(sent.length, 1);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, 'assign');
    assert.equal(rows[0].lane, 'c1');
    assert.equal(sent[0].to, 'Cockpit');
    for (const need of ['c1', 'Card one', 'a/b.mjs', 'tests pass', 'lane.mjs claim c1', '.claudedocs/coordination/milestones/c1.md']) assert.ok(sent[0].text.includes(need), `the word holds ${need}`);
    assert.doesNotMatch(sent[0].text, /SECRET-NOTE-TEXT/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A11b the real template has a TIME token for send-word and no token the word cannot fill', async () => {
  const tpl = readFileSync(new URL('./words/assign.txt', import.meta.url), 'utf8');
  assert.match(tpl, /\bTIME\b/);
  const dir = tmp();
  try {
    let text = '';
    await A.wordCmd({ to: 'X', laneId: 'c1' }, { lanes: [lane({ id: 'c1' })], tempDir: dir, now: () => NOW, send: (o) => { text = readFileSync(o.file, 'utf8'); return { code: 0 }; }, writeRow: () => ({ ok: true }), out: () => {} });
    assert.doesNotMatch(text, /\{[A-Z_]+\}/, 'every {TOKEN} is filled');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A12 word refuses a lane that is held, done, unknown or has an open wait; nothing is sent and no row is written', async () => {
  const dir = tmp();
  try {
    for (const l of [held('c1', 'x'), lane({ id: 'c1', state: 'done' }), lane({ id: 'c1', waits_on: ['d'] })]) {
      const sent = []; const rows = [];
      const code = await A.wordCmd({ to: 'Cockpit', laneId: 'c1' }, { lanes: [l], tempDir: dir, now: () => NOW, send: (o) => { sent.push(o); return { code: 0 }; }, writeRow: (r) => { rows.push(r); return { ok: true }; } });
      assert.equal(code, 1);
      assert.equal(sent.length + rows.length, 0);
    }
    const none = await A.wordCmd({ to: 'Cockpit', laneId: 'nope' }, { lanes: [], tempDir: dir, now: () => NOW, send: () => ({ code: 0 }), writeRow: () => ({ ok: true }) });
    assert.equal(none, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A13 a failed send writes no assign row', async () => {
  const dir = tmp(); const rows = [];
  try {
    const code = await A.wordCmd({ to: 'Cockpit', laneId: 'c1' }, { lanes: [lane({ id: 'c1' })], tempDir: dir, now: () => NOW, send: () => ({ code: 2 }), writeRow: (r) => { rows.push(r); return { ok: true }; } });
    assert.equal(code, 1);
    assert.equal(rows.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A22 critic 1: word waits for an async writeRow, and a failed write is reported with exit 1', async () => {
  const dir = tmp(); const rows = []; const out = []; const errs = [];
  try {
    const slow = async (r) => { await new Promise((res) => setTimeout(res, 30)); rows.push(r); return { ok: true }; };
    const code = await A.wordCmd({ to: 'X', laneId: 'c1' }, { lanes: [lane({ id: 'c1' })], tempDir: dir, send: () => ({ code: 0 }), writeRow: slow, out: (l) => out.push(l), err: (l) => errs.push(l) });
    assert.equal(code, 0);
    assert.equal(rows.length, 1, 'the row exists when wordCmd resolves');
    const bad = await A.wordCmd({ to: 'X', laneId: 'c1' }, { lanes: [lane({ id: 'c1' })], tempDir: dir, send: () => ({ code: 0 }), writeRow: async () => { throw new Error('disk full'); }, out: (l) => out.push(l), err: (l) => errs.push(l) });
    assert.equal(bad, 1);
    assert.match(errs.join('\n'), /assign row NOT written/);
    assert.doesNotMatch(out.join('\n').split('\n').slice(1).join('\n'), /one assign row written/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A23 critic 2: a held lane with a prose scope makes every pick overlap unknown, never none', () => {
  const r = run([held('h1', 'OWNS: the sampler script'), lane({ id: 'c1', scope: 'OWNS: `scripts/x.mjs`' })]);
  const line = r.lines.find((l) => l.startsWith('PICK c1'));
  assert.match(line, /overlap unknown/);
  assert.match(line, /h1/);
  assert.doesNotMatch(line, /overlap none/);
});

test('A24 critic 3: a glob, a bare file name and a ./ prefix overlap the real path', () => {
  const cases = [['scripts/coordination/*.mjs', 'scripts/coordination/seat-assign.mjs'], ['lane.mjs', 'scripts/coordination/lane.mjs'], ['./scripts/a.mjs', 'scripts/a.mjs'], ['scripts/b/**', 'scripts/b/c/d.mjs']];
  for (const [heldPath, candPath] of cases) {
    const r = run([held('h1', `OWNS: \`${heldPath}\``), lane({ id: 'c1', scope: `OWNS: \`${candPath}\`` })]);
    assert.deepEqual(r.picks.map((p) => p.id), [], `${heldPath} vs ${candPath}`);
    assert.match(r.lines.join('\n'), /DROP c1: overlaps h1/);
  }
  const apart = run([held('h1', 'OWNS: `scripts/coordination/*.mjs`'), lane({ id: 'c1', scope: 'OWNS: `scripts/github/x.mjs`' })]);
  assert.deepEqual(apart.picks.map((p) => p.id), ['c1']);
  assert.deepEqual(A.pathsOf('`scripts/a/*.mjs` `*.md` `./x/y.mjs`'), ['scripts/a', 'x/y.mjs']);
});

test('A25 critic 4: a lane row with no waits_on field is dropped as "waits not checked", and word refuses it', async () => {
  const noField = (() => { const l = lane({ id: 'c1' }); delete l.waits_on; return l; })();
  const r = run([noField, lane({ id: 'c2' })]);
  assert.deepEqual(r.picks.map((p) => p.id), ['c2']);
  assert.match(r.lines.join('\n'), /DROP c1: waits not checked/);
  const dir = tmp(); const sent = [];
  try {
    const code = await A.wordCmd({ to: 'X', laneId: 'c1' }, { lanes: [noField], tempDir: dir, send: (o) => { sent.push(o); return { code: 0 }; }, writeRow: () => ({ ok: true }), err: () => {} });
    assert.equal(code, 1);
    assert.equal(sent.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A26 critic 5: readyIdsOf gives the ready ids, [] for no ready lane, and null for a refusal or bad output; callerOf gives the holder session id', () => {
  assert.deepEqual(A.readyIdsOf('{"ok":true,"ready":{"id":"re-a"}}'), ['re-a']);
  assert.deepEqual(A.readyIdsOf('{"ok":true,"ready":[{"id":"re-a"},{"id":"re-b"}]}'), ['re-a', 're-b']);
  assert.deepEqual(A.readyIdsOf('{"ok":true,"result":"none"}'), []);
  assert.equal(A.readyIdsOf('{"ok":false,"refusal":"one re- lane per session"}'), null);
  assert.equal(A.readyIdsOf('not json'), null);
  const b = { lanes: [held('re-x', 'x')] };
  assert.equal(A.callerOf(b, 'Holder re-x'), 're-x-sid-0000-0000');
  assert.equal(A.callerOf(b, 'Nobody'), 'Nobody');
});

const board = () => ({
  me_name: 'Compaction',
  lanes: [held('l1', 'SECRET-SCOPE-TEXT'), { ...held('l2', 'SECRET-SCOPE-TEXT'), owner_session_id: 'l1-sid-0000-0000', owner_name: 'Holder l1' }, held('l3', 'SECRET-SCOPE-TEXT'), lane({ id: 'free' })],
  peers: [{ id: 'l1-sid-0000-0000', working_on: 'SECRET-WORKING-ON' }],
});
const snapshot = { exportedAt: '2026-12-03T14:59:00.000Z', builders: [{ lane: 'l1', lastFact: { kind: 'go' }, openRun: { pid: 5 }, waitsOnAgeMin: 12, taps: 2 }, { lane: 'l3', lastFact: null, openRun: null, waitsOnAgeMin: null, taps: 0 }] };

test('A14 view: one row per holder session, with the allowlisted fields only and no note text; generatedAt and schemaVersion at the top', () => {
  const j = A.buildersOf({ board: board(), snapshot, nowMs: NOW, boardKey: 'continuous-claude' });
  assert.equal(j.schemaVersion, A.SCHEMA_VERSION);
  assert.equal(Number.isInteger(j.schemaVersion), true);
  assert.equal(j.generatedAt, new Date(NOW).toISOString());
  assert.deepEqual(j.builders.map((b) => b.lane), ['l1', 'l3']);
  const allowed = ['name', 'board', 'lane', 'otherLanes', 'title', 'band', 'step', 'age', 'wait', 'heartbeat', 'openTaps'];
  for (const b of j.builders) assert.deepEqual(Object.keys(b).sort(), [...allowed].sort());
  const text = JSON.stringify(j);
  assert.doesNotMatch(text, /SECRET-NOTE-TEXT|SECRET-WORKING-ON|SECRET-SCOPE-TEXT/);
  assert.doesNotMatch(text, /"note"|"scope"|"working_on"/);
});

test('A15 view: heartbeat is live for a listed peer and dead for a holder that is not; step, wait and taps come from the snapshot', () => {
  const j = A.buildersOf({ board: board(), snapshot, nowMs: NOW, boardKey: 'continuous-claude' });
  const [a, b] = j.builders;
  assert.equal(a.heartbeat, 'live');
  assert.equal(b.heartbeat, 'quiet');
  assert.equal(a.otherLanes, 1);
  assert.equal(a.step, 'run');
  assert.equal(a.wait, 12);
  assert.equal(a.openTaps, 2);
  assert.equal(b.step, 'none');
});

test('A16 view: a missing snapshot gives not-checked fields (null), never zero', () => {
  const j = A.buildersOf({ board: board(), snapshot: null, nowMs: NOW, boardKey: 'continuous-claude' });
  for (const b of j.builders) { assert.equal(b.step, null); assert.equal(b.wait, null); assert.equal(b.openTaps, null); }
});

test('A17 view: a clean scan writes builders.json once, by temp file and rename; the file has no note field', async () => {
  const dir = tmp();
  try {
    const code = await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, boardKey: 'continuous-claude', scan: () => ({ code: 0 }), out: () => {} });
    assert.equal(code, 0);
    assert.deepEqual(readdirSync(dir), ['builders.json']);
    const j = JSON.parse(readFileSync(path.join(dir, 'builders.json'), 'utf8'));
    assert.equal(j.builders.length, 2);
    assert.doesNotMatch(readFileSync(path.join(dir, 'builders.json'), 'utf8'), /"note"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A18 view: a scan hit writes nothing and exits 1; a scan that cannot run also writes nothing', async () => {
  for (const scanCode of [1, 2]) {
    const dir = tmp(); const lines = [];
    try {
      const code = await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, boardKey: 'continuous-claude', scan: () => ({ code: scanCode }), out: (l) => lines.push(l) });
      assert.equal(code, 1);
      assert.equal(existsSync(path.join(dir, 'builders.json')), false);
      assert.equal(readdirSync(dir).length, 0, 'no temp file is left');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('A19 view: the scan reads the exact text that would be written', async () => {
  const dir = tmp(); let seen = null;
  try {
    await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, boardKey: 'continuous-claude', scan: (t) => { seen = t; return { code: 0 }; }, out: () => {} });
    assert.equal(seen, readFileSync(path.join(dir, 'builders.json'), 'utf8'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A20 view prints N of N: every holder session on the board shows with its lane', async () => {
  const dir = tmp(); const lines = [];
  try {
    await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, boardKey: 'continuous-claude', scan: () => ({ code: 0 }), out: (l) => lines.push(l) });
    assert.match(lines.join('\n'), /2 of 2 holders shown/);
    assert.match(lines.join('\n'), /quiet means no activity in 5 minutes/, 'the view text names the 5-minute rule');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- card coord-seat-tools-followups: four follow-ups from PR 917 (each row failed first) ----
test('A27 pick survives a failed memory read: the picks print and the memory line says not checked', async () => {
  const lines = [];
  const code = await A.pickCmd({ name: null }, { board: { lanes: [lane({ id: 'c1', scope: 'OWNS: `a/b.mjs`' })] }, memoryRead: async () => { throw new Error('import failed'); }, out: (l) => lines.push(l) });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /PICK c1 /);
  assert.match(lines.join('\n'), /free not checked GB, heavy runs not checked/);
});

test('A28 boardArgs adds --project only when a board key is given', () => {
  assert.deepEqual(A.boardArgs('other-board'), ['board', '--json', '--project', 'other-board']);
  assert.deepEqual(A.boardArgs(null), ['board', '--json']);
});

test('A29 view takes the board key from the board JSON, not from the continuous-claude default', async () => {
  const dir = tmp();
  try {
    await A.viewCmd({ json: false }, { board: { ...board(), board: 'other-board' }, snapshot, dir, now: () => NOW, scan: () => ({ code: 0 }), out: () => {} });
    const j = JSON.parse(readFileSync(path.join(dir, 'builders.json'), 'utf8'));
    for (const b of j.builders) assert.equal(b.board, 'other-board');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A30 the holders count comes from its own pass: a holder the rows dropped shows as 2 of 3', async () => {
  const dir = tmp(); const lines = [];
  try {
    await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, scan: () => ({ code: 0 }), holders: () => 3, out: (l) => lines.push(l) });
    assert.match(lines.join('\n'), /2 of 3 holders shown/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A31 a rename that fails twice with EPERM is tried again, and builders.json is written', async () => {
  const dir = tmp(); let calls = 0; const sleeps = [];
  try {
    const renameFn = (a, b) => { calls++; if (calls < 3) { const e = new Error('locked'); e.code = 'EPERM'; throw e; } renameSync(a, b); };
    const code = await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, scan: () => ({ code: 0 }), renameFn, sleep: async (ms) => { sleeps.push(ms); }, out: () => {} });
    assert.equal(code, 0);
    assert.equal(calls, 3);
    assert.equal(sleeps.length, 2);
    assert.deepEqual(readdirSync(dir), ['builders.json']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('A32 a rename that always fails gives up after 5 tries with exit 1 and no temp file; ENOENT is not retried', async () => {
  for (const [code, tries] of [['EPERM', 5], ['ENOENT', 1]]) {
    const dir = tmp(); let calls = 0;
    try {
      const renameFn = () => { calls++; const e = new Error('x'); e.code = code; throw e; };
      const exit = await A.viewCmd({ json: false }, { board: board(), snapshot, dir, now: () => NOW, scan: () => ({ code: 0 }), renameFn, sleep: async () => {}, out: () => {} });
      assert.equal(exit, 1);
      assert.equal(calls, tries);
      assert.equal(readdirSync(dir).length, 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

// Card tool-followups-1203, items 4 and 5 (PR 923 CLI minors). main takes a seam so no real board, folder or peer is touched.
test('A33 view reads the board once: a second read after builders.json is written must not turn a good run into exit 1', async () => {
  const dir = tmp(); let reads = 0; const errs = []; const realErr = console.error; console.error = (m) => errs.push(m);
  try {
    const code = await A.main(['view'], { realBoard: () => { reads += 1; if (reads > 1) throw new Error('the board could not be read'); return board(); }, snapshot, view: { dir, now: () => NOW, scan: () => ({ code: 0 }), out: () => {} } });
    assert.equal(reads, 1, `the board was read ${reads} times`);
    assert.equal(code, 0, errs.join('\n'));
    assert.ok(existsSync(path.join(dir, 'builders.json')));
  } finally { console.error = realErr; rmSync(dir, { recursive: true, force: true }); }
});

test('A34 --project with no value, or with a flag as its value, is a usage error and no board is read', async () => {
  const realErr = console.error; const errs = [];
  try {
    for (const argv of [['pick', '--project'], ['pick', '--project', '--for', 'x'], ['view', '--project'], ['view', '--json', '--project']]) {
      const dir = tmp(); let reads = 0; errs.length = 0; console.error = (m) => errs.push(m);
      try {
        const code = await A.main(argv, { realBoard: () => { reads += 1; return board(); }, snapshot, pick: { programReady: () => [], memory: async () => MEM }, view: { dir, now: () => NOW, scan: () => ({ code: 0 }), out: () => {} } });
        assert.equal(code, 2, `${argv.join(' ')}: ${errs.join(' ')}`);
        assert.equal(reads, 0, `${argv.join(' ')}: the board was read`);
        assert.match(errs.join(' '), /--project needs a board key/);
        assert.equal(existsSync(path.join(dir, 'builders.json')), false);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  } finally { console.error = realErr; }
});

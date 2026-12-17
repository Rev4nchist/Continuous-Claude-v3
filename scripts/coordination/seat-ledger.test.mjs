// Rows for scripts/coordination/seat-ledger.mjs (card seat-ledger-core, PR A). One row per failure of
// .claudedocs/e2e-seat-ledger-core/00-plan.md (F1 to F20, F24). Every row runs the real CLI against a scratch store, a
// scratch seat log, a stand-in lane CLI and a stand-in id list, through the env seams with the allow flag. No row writes the
// live ~/.claude/state/seat-ledger folder or the live seat log.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGateLine } from './gate-lines.mjs';
import { countListed } from './board-mask.mjs';
import { maskSecrets } from '../lib/secret-mask.mjs';
import { storeDir as ledgerStoreDir } from './seat-ledger.mjs';
import { storeDir as factsStoreDir } from './seat-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(HERE, '..', '..');
const CLI = path.join(HERE, 'seat-ledger.mjs');
const SEAT = 'seat-session-0001';
const LISTED = ['4242', 'deadbeef1234'];
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/** A scratch world: store folder, seat log, stand-in lane CLI (the holder of re-program is STUB_OWNER or the seat), id list file. */
function scratch() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'seat-ledger-'));
  made.push(root);
  const s = { root, rows: path.join(root, 'rows'), log: path.join(root, 'seat.md'), lane: path.join(root, 'lane-stub.mjs'), ids: path.join(root, 'ids.json') };
  writeFileSync(s.lane, [
    'const a = process.argv.slice(2);',
    `if (a[0] === 'board') console.log(JSON.stringify({ lanes: [{ id: 're-program', owner_session_id: process.env.STUB_OWNER || ${JSON.stringify(SEAT)} }] }));`,
    "else if (a[0] === 'whoami') console.log('RE Program Seat #seat0001');",
    '',
  ].join('\n'));
  writeFileSync(s.ids, JSON.stringify(LISTED));
  s.env = { ...process.env, SEAT_LEDGER_ALLOW_ENV: '1', SEAT_LEDGER_DIR: s.rows, SEAT_LEDGER_LOG: s.log, SEAT_LEDGER_SESSION_ID: SEAT, SEAT_LEDGER_LANE_CLI: s.lane, SEAT_LEDGER_IDS_FILE: s.ids };
  delete s.env.CLAUDE_CODE_SESSION_ID;
  return s;
}
const envOf = (s, extra = {}, drop = []) => { const e = { ...s.env, ...extra }; for (const k of drop) delete e[k]; return e; };
const run = (s, args, extra = {}, drop = []) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: envOf(s, extra, drop), windowsHide: true, timeout: 60_000 });
const files = (s) => (existsSync(s.rows) ? readdirSync(s.rows).filter((n) => n.endsWith('.json')).sort() : []);
const rowsOf = (s) => files(s).map((n) => JSON.parse(readFileSync(path.join(s.rows, n), 'utf8')));
const allText = (s) => files(s).map((n) => readFileSync(path.join(s.rows, n), 'utf8')).join('\n');
const idOf = (r) => (/\bsl-[0-9a-z-]+/.exec(r.stdout) || [])[0];
const gateLines = (s) => (existsSync(s.log) ? readFileSync(s.log, 'utf8').split(/\r?\n/).filter((l) => l.startsWith('GATE ')) : []);

// Secret shapes are built from parts, so no literal in this file looks like a live credential.
const SECRETS_A = [
  `sk-ant-api03-${'A1b2C3d4'.repeat(4)}`,
  `ghp_${'a1B2c3D4e5F6g7H8'.repeat(2)}`,
  `Bearer ${'zZ9yY8xX7wW6'.repeat(2)}`,
  `https://alice:${'Zq81xKp'}@example.test/path`,
  `AKIA${'ABCDEFGHIJKLMNOP'}`,
];
const SECRETS_B = [
  `xai-${'abcdefghij'.repeat(3)}`,
  `npg_${'abcdefghij'.repeat(2)}`,
  `ntn_${'abcdefghij'.repeat(2)}`,
  `lin_api_${'abcdefghij'.repeat(2)}`,
  `sk_live_${'abcdefghij'.repeat(2)}`,
  `sntrys_${'abcdefghij'.repeat(2)}`,
  `-----BEGIN PRIVATE KEY-----\n${'MIIabcdef'.repeat(4)}\n-----END PRIVATE KEY-----`,
];

test('F1: a ruling with a secret in the text is stored masked', () => {
  const s = scratch();
  for (const secret of SECRETS_A) {
    const r = run(s, ['ruling', '--text', `decided with ${secret} in the text`]);
    assert.equal(r.status, 0, `exit for a masked write: ${r.stderr}`);
  }
  const stored = allText(s);
  for (const secret of SECRETS_A) assert.ok(!stored.includes(secret), 'a raw secret reached the store');
  assert.ok(stored.includes('***'), 'the mask mark is missing');
  assert.equal(files(s).length, SECRETS_A.length);
});

test('F2: the shapes the hook mask lacks (xai-, npg_, ntn_, lin_api_, sk_live_, sntrys_, a PEM block) are masked too', () => {
  const s = scratch();
  for (const secret of SECRETS_B) {
    const r = run(s, ['ruling', '--text', `decided with ${secret} in the text`]);
    assert.equal(r.status, 0, `exit for a masked write: ${r.stderr}`);
  }
  const stored = allText(s);
  for (const secret of SECRETS_B) assert.ok(!stored.includes(secret.split('\n')[0]) || !stored.includes(secret), 'a raw secret reached the store');
  for (const secret of SECRETS_B) assert.ok(!stored.includes(secret.slice(-20)), 'a secret tail reached the store');
  assert.ok(!stored.includes('MIIabcdef'), 'the key body of the PEM block reached the store');
});

test('F3: the copied mask has the same pattern lines as guard-log.ts, and names its source', () => {
  const src = readFileSync(path.join(REPO, '.claude', 'hooks', 'src', 'shared', 'guard-log.ts'), 'utf8');
  const start = src.indexOf('const MASKS');
  assert.ok(start >= 0, 'MASKS not found in guard-log.ts');
  const block = src.slice(start, src.indexOf('\n];', start));
  const lines = block.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('[') && l.endsWith('],'));
  assert.ok(lines.length >= 16, `expected 16 or more pattern lines, found ${lines.length}`);
  const copy = readFileSync(path.join(HERE, '..', 'lib', 'secret-mask.mjs'), 'utf8');
  for (const l of lines) assert.ok(copy.includes(l), `a guard-log.ts pattern line is missing in secret-mask.mjs: ${l.slice(0, 60)}`);
  assert.match(copy, /guard-log\.ts:95/, 'the copy must name its source line (guard-log.ts:95)');
  assert.equal(maskSecrets('sent Bearer abcDEF123456xyz789 ok'), 'sent Bearer *** ok');
});

test('F4: a session that is not the seat cannot write, and can still read', () => {
  const s = scratch();
  const w = run(s, ['ruling', '--text', 'x'], { STUB_OWNER: 'someone-else' });
  assert.equal(w.status, 3, `exit for a non-seat write: ${w.stderr}`);
  assert.equal(files(s).length, 0);
  const r = run(s, ['read'], { STUB_OWNER: 'someone-else' });
  assert.equal(r.status, 0, r.stderr);
});

test('F5: a call with no text or an unknown flag is a usage error; a row with missing keys fails verify', () => {
  const s = scratch();
  assert.equal(run(s, ['ruling']).status, 2);
  assert.equal(run(s, ['ruling', '--text', 'x', '--bogus', '1']).status, 2);
  assert.equal(run(s, ['nonsense']).status, 2);
  assert.equal(files(s).length, 0);
  mkdirSync(s.rows, { recursive: true });
  writeFileSync(path.join(s.rows, '00000000000001-ruling-x.json'), JSON.stringify({ schema: 1, kind: 'ruling' }));
  const v = run(s, ['verify']);
  assert.equal(v.status, 1, 'a row with missing keys must fail verify');
  assert.match(v.stdout + v.stderr, /00000000000001-ruling-x\.json/);
});

test('F6: the row time is the clock; a typed time flag is refused', () => {
  const s = scratch();
  const before = Date.now();
  const r = run(s, ['ruling', '--text', 'clock']);
  assert.equal(r.status, 0, r.stderr);
  const at = Date.parse(rowsOf(s)[0].at);
  assert.ok(at >= before - 1000 && at <= Date.now() + 1000, 'at must be the clock time of the write');
  const typed = run(s, ['ruling', '--text', 'typed', '--at', '2020-01-01T00:00-06:00']);
  assert.equal(typed.status, 2);
  assert.equal(files(s).length, 1);
});

test('F7: a hand-edited row fails verify and is left out of read', () => {
  const s = scratch();
  run(s, ['ruling', '--text', 'original words']);
  const file = path.join(s.rows, files(s)[0]);
  writeFileSync(file, readFileSync(file, 'utf8').replace('original words', 'changed words'));
  const v = run(s, ['verify']);
  assert.equal(v.status, 1);
  assert.match(v.stdout + v.stderr, /digest/);
  const r = run(s, ['read', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stdout.includes('changed words'), 'a row with a wrong digest must not be printed');
});

test('F8: six writes at once give six rows with six different ids', async () => {
  const s = scratch();
  const jobs = Array.from({ length: 6 }, (_, i) => new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, 'ruling', '--text', `parallel ${i}`], { env: s.env, windowsHide: true });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
  }));
  const done = await Promise.all(jobs);
  assert.deepEqual(done.map((d) => d.code), [0, 0, 0, 0, 0, 0]);
  assert.equal(files(s).length, 6);
  assert.equal(new Set(rowsOf(s).map((r) => r.id)).size, 6);
});

test('F9: a withdrawal keeps the old row and marks it superseded', () => {
  const s = scratch();
  const id = idOf(run(s, ['ruling', '--text', 'first ruling']));
  assert.ok(id, 'ruling must print the row id (sl-...)');
  const oldFile = files(s)[0];
  const oldBytes = readFileSync(path.join(s.rows, oldFile), 'utf8');
  const w = run(s, ['withdraw', '--row', id, '--reason', 'seat changed the ruling']);
  assert.equal(w.status, 0, w.stderr);
  assert.equal(readFileSync(path.join(s.rows, oldFile), 'utf8'), oldBytes, 'the old row must stay byte for byte');
  const rows = rowsOf(s);
  const wd = rows.find((r) => r.kind === 'withdraw');
  assert.equal(wd.supersedes, id);
  const listed = JSON.parse(run(s, ['read', '--json']).stdout);
  assert.equal(listed.find((r) => r.id === id).superseded_by, wd.id);
});

test('F10: a withdrawal of a missing or already withdrawn row writes nothing', () => {
  const s = scratch();
  assert.equal(run(s, ['withdraw', '--row', 'sl-0-none', '--reason', 'x']).status, 1);
  assert.equal(files(s).length, 0);
  const id = idOf(run(s, ['ruling', '--text', 'a']));
  assert.equal(run(s, ['withdraw', '--row', id, '--reason', 'x']).status, 0);
  const n = files(s).length;
  assert.equal(run(s, ['withdraw', '--row', id, '--reason', 'again']).status, 1);
  assert.equal(files(s).length, n);
});

test('F11: purge removes the row, leaves a tombstone with the id only, and never prints the text', () => {
  const s = scratch();
  const id = idOf(run(s, ['ruling', '--text', 'purge-me-marker-17 in the text']));
  run(s, ['ruling', '--text', 'keep this one']);
  const p = run(s, ['purge', '--match', 'purge-me-marker-17']);
  assert.equal(p.status, 0, p.stderr);
  assert.ok(!(p.stdout + p.stderr).includes('purge-me-marker-17'), 'purge printed the removed text');
  assert.match(p.stdout, /\b1\b/, 'purge must print the count');
  assert.ok(!allText(s).includes('purge-me-marker-17'), 'the text is still on disk');
  const tomb = rowsOf(s).find((r) => r.kind === 'purge');
  assert.ok(tomb, 'a tombstone row is required');
  assert.ok(JSON.stringify(tomb).includes(id), 'the tombstone names the purged id');
  assert.ok(rowsOf(s).some((r) => r.fields?.text === 'keep this one'), 'an unrelated row was removed');
  assert.equal(run(s, ['verify']).status, 0);
  assert.equal(files(s).some((n) => n.startsWith('.tmp')), false);
});

test('F12: a purge that matches nothing removes nothing and writes no tombstone', () => {
  const s = scratch();
  run(s, ['ruling', '--text', 'one']);
  run(s, ['ruling', '--text', 'two']);
  const p = run(s, ['purge', '--match', 'no-such-text-anywhere']);
  assert.equal(p.status, 1);
  assert.equal(files(s).length, 2);
  assert.equal(rowsOf(s).some((r) => r.kind === 'purge'), false);
});

test('F13: gate writes the ledger row and the GATE line together', () => {
  const s = scratch();
  const g = run(s, ['gate', '--kind', 'RULING', '--to', 'seat', '--text', 'gate words']);
  assert.equal(g.status, 0, g.stderr);
  const lines = gateLines(s);
  assert.equal(lines.length, 1);
  assert.equal(parseGateLine(lines[0]).ok, true, lines[0]);
  const rows = rowsOf(s);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'gate');
  assert.equal(rows[0].fields.gate_line, lines[0]);
});

test('F14: a bad kind or a future ask writes neither the row nor the line', () => {
  const s = scratch();
  assert.notEqual(run(s, ['gate', '--kind', 'NOPE', '--to', 'seat', '--text', 'x']).status, 0);
  assert.equal(files(s).length, 0);
  assert.equal(gateLines(s).length, 0);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', hour12: false }).format(new Date()));
  if (hour < 23) {
    const f = run(s, ['gate', '--kind', 'NOTE', '--to', 'seat', '--ask', '23:59', '--text', 'x']);
    assert.notEqual(f.status, 0, 'a future HH:mm ask must be refused');
    assert.equal(files(s).length, 0, 'the row must not be written before the line is checked');
    assert.equal(gateLines(s).length, 0);
  }
  // Control: the same scratch world takes a good gate command, so the refusals above are not a blanket failure.
  const ok = run(s, ['gate', '--kind', 'NOTE', '--to', 'seat', '--text', 'good one']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(files(s).length, 1);
  assert.equal(gateLines(s).length, 1);
});

test('F15: the same gate command twice writes one row and one line', () => {
  const s = scratch();
  const args = ['gate', '--kind', 'NOTE', '--to', 'seat', '--text', 'same words'];
  assert.equal(run(s, args).status, 0);
  const second = run(s, args);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /already/i);
  assert.equal(files(s).length, 1);
  assert.equal(gateLines(s).length, 1);
});

test('F16: gate with the seams on and no scratch log is refused, and the live seat log is not named as a target', () => {
  const s = scratch();
  const r = run(s, ['gate', '--kind', 'NOTE', '--to', 'seat', '--text', 'x'], {}, ['SEAT_LEDGER_LOG']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /SEAT_LEDGER_LOG/);
  assert.equal(files(s).length, 0);
});

test('F17: the ledger store is a different folder from the seat-facts store', () => {
  const ledger = ledgerStoreDir({});
  const facts = factsStoreDir({});
  assert.notEqual(path.resolve(ledger), path.resolve(facts));
  assert.ok(ledger.replace(/\\/g, '/').endsWith('.claude/state/seat-ledger/rows'), ledger);
  const s = scratch();
  mkdirSync(s.rows, { recursive: true });
  writeFileSync(path.join(s.rows, '00000000000002-seat-facts-row.json'), JSON.stringify({ schema: 1, kind: 'go', lane: 'x', head: 'a'.repeat(40), files: [], result: 'PASS', facts: {}, writer: 'w', at: 'x', script: 'seat-facts.mjs', digest: 'd' }));
  const v = run(s, ['verify']);
  assert.equal(v.status, 1);
  assert.match(v.stdout + v.stderr, /foreign|not a seat-ledger row/i);
});

test('F18: a store seam without the allow flag is ignored, and a seam into the live store is refused', () => {
  const s = scratch();
  assert.equal(run(s, ['ruling', '--text', 'in the scratch store']).status, 0);
  // Control: with the allow flag the scratch row is read back.
  assert.ok(run(s, ['read', '--json']).stdout.includes('in the scratch store'), 'the scratch row must read back with the allow flag');
  const norm = (t) => t.replace(/\\/g, '/');
  assert.ok(norm(run(s, ['verify']).stdout).includes(norm(s.rows)), 'verify must name the scratch store while the allow flag is on');
  const noFlag = run(s, ['verify'], {}, ['SEAT_LEDGER_ALLOW_ENV']);
  assert.ok(!norm(noFlag.stdout).includes(norm(s.rows)), 'the seam folder was used without the allow flag');
  assert.ok(norm(noFlag.stdout).includes('.claude/state/seat-ledger/rows'), 'without the allow flag the live default store is named');
  const live = path.join(os.homedir(), '.claude', 'state', 'seat-ledger', 'rows');
  const countLive = () => (existsSync(live) ? readdirSync(live).length : 0);
  const before = countLive();
  const w = run(s, ['ruling', '--text', 'must not land in the live store'], { SEAT_LEDGER_DIR: live });
  assert.notEqual(w.status, 0);
  assert.match(w.stderr, /scratch|live|real/i, 'the refusal must say why');
  assert.equal(countLive(), before, 'the live store changed during a test');
});

test('F19: read masks listed ids and fails closed when the id list is missing', () => {
  const s = scratch();
  run(s, ['ruling', '--text', 'see PR #4242 and sha deadbeef1234 for the fix']);
  for (const args of [['read'], ['read', '--json']]) {
    const r = run(s, args);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes('4242') && !r.stdout.includes('deadbeef1234'), 'a listed id was printed');
    assert.match(r.stdout, /masked-id/);
    assert.equal(countListed(r.stdout, LISTED), 0, 'the listed-id count of the output must be 0');
  }
  const gone = run(s, ['read'], { SEAT_LEDGER_IDS_FILE: path.join(s.root, 'no-such-ids.json') });
  assert.equal(gone.status, 3, 'an unreadable id list must stop read');
  assert.ok(!gone.stdout.includes('see PR'), 'no row text may print when the id list is missing');
});

test('F20: ask open, link and close keep their order; bad links and double closes are refused', () => {
  const s = scratch();
  const ask = idOf(run(s, ['ask', 'open', '--text', 'which card next']));
  assert.ok(ask);
  assert.equal(run(s, ['ask', 'link', '--ask', 'sl-0-none', '--to', 'lane:x']).status, 1);
  assert.equal(run(s, ['ask', 'link', '--ask', ask, '--to', 'lane:si-project-map']).status, 0);
  assert.equal(run(s, ['ask', 'close', '--ask', ask, '--note', 'answered']).status, 0);
  assert.equal(run(s, ['ask', 'close', '--ask', ask, '--note', 'again']).status, 1);
  assert.equal(run(s, ['ask', 'link', '--ask', ask, '--to', 'lane:late']).status, 1);
  const kinds = rowsOf(s).map((r) => r.kind);
  assert.deepEqual(kinds.filter((k) => k.startsWith('ask')).sort(), ['ask-close', 'ask-link', 'ask-open']);
});

test('F20b: tap and limit rows carry their fields', () => {
  const s = scratch();
  assert.equal(run(s, ['tap', '--header', 'Land', '--label', 'Land now (Recommended)']).status, 0);
  assert.equal(run(s, ['limit', '--name', 'heavy_runs', '--value', '2']).status, 0);
  assert.equal(run(s, ['limit', '--name', 'heavy_runs']).status, 2);
  const byKind = Object.fromEntries(rowsOf(s).map((r) => [r.kind, r]));
  assert.equal(byKind.tap.fields.label, 'Land now (Recommended)');
  assert.equal(byKind.limit.fields.name, 'heavy_runs');
  assert.equal(byKind.limit.fields.value, '2');
});

test('F24: this test file is on the test-scripts list', () => {
  const list = readFileSync(path.join(REPO, 'scripts', 'github', 'test-scripts.list'), 'utf8').split(/\r?\n/).map((l) => l.trim().split(/\s+/)[0]);
  assert.ok(list.includes('scripts/coordination/seat-ledger.test.mjs'));
});

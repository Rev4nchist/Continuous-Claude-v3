// End-to-end tests for scripts/memory/memory-index-audit.mjs (card memory-index-upkeep). Each test runs the real command on a fixture folder.
// No test reads the real memory folder, the lane database or the network: --memory, --repo and --board point into a temp folder.
//
// How the audit can fail, one test each below:
//   a wrong root or repo passes      an index with no entry, or one that lost most entries, passes      a long or heavy index passes
//   a broken link passes in one of its written forms, a good link fails      a session that writes at that moment gives a false FAIL
//   characters are counted instead of bytes                     an orphan file is missed    a wrong name is missed
//   a card that is done or unknown is missed, an open card is flagged, a board that cannot be read looks like "no finding"
//   a path that is gone is missed, a path that exists or sits in ~/.claude is flagged       "fixed in PR" becomes more than REVIEW
//   a stale, missing, failed or foreign weekly report passes    memory text leaks into the output (checked after EVERY run by audit())
//   the run changes the memory folder (checked after EVERY run)  an unknown flag passes    the default memory folder is not the one of the repo
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';

registerTempCleanup();
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'memory-index-audit.mjs');
const SECRET = 'SENTINEL-memory-text';
const DAY = '2026-12-22';

/** A healthy memory folder with two entries, a repo with one real file and a board with three lanes. `files` adds or replaces memory files. */
function fixture({ index, files = {} } = {}) {
  const root = makeTempDir('memory-audit-');
  const memory = join(root, 'memory');
  const repo = join(root, 'repo');
  mkdirSync(memory);
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'real.mjs'), '');
  const all = { 'alpha.md': body('alpha'), 'beta.md': body('beta'), ...files };
  for (const [name, text] of Object.entries(all)) if (text !== null) writeFileSync(join(memory, name), text);
  if (index !== null) writeFileSync(join(memory, 'MEMORY.md'), index ?? indexOf('alpha', 'beta'));
  const board = join(root, 'board.json');
  writeFileSync(board, JSON.stringify({ lanes: [{ id: 'card-open', state: 'active' }, { id: 'card-done', state: 'done' }] }));
  return { root, memory, repo, board, reports: join(root, 'reports') };
}
const body = (name, text = SECRET) => `---\nname: ${name}\ndescription: ${SECRET}\n---\n\n${text}\n`;
const line = (name) => `- [${SECRET}](${name}.md) — ${SECRET}`;
const indexOf = (...names) => `${names.map(line).join('\n')}\n`;

const hashes = (dir) => (existsSync(dir)
  ? readdirSync(dir).sort().map((f) => `${f} ${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}`) : []);

function cli(args, env = process.env) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 30_000, windowsHide: true });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** Run the audit and prove, on every run, that the input is unchanged and that no memory text is in the output or the report. */
function audit(fx, extra = []) {
  const before = hashes(fx.memory);
  const r = cli(['--memory', fx.memory, '--repo', fx.repo, '--board', fx.board, '--today', DAY, '--report-dir', fx.reports, '--settle-ms', '0', ...extra]);
  assert.deepEqual(hashes(fx.memory), before, 'the memory folder changed');
  const file = join(fx.reports, `${DAY}.md`);
  r.report = existsSync(file) ? readFileSync(file, 'utf8') : '';
  assert.ok(!r.out.includes(SECRET) && !r.report.includes(SECRET), 'memory text leaked');
  r.rows = [...r.report.matchAll(/^\| (FAIL|WARN|REVIEW) \| (\w+) \| (.*?) \|$/gm)].map((m) => `${m[1]} ${m[2]} ${m[3]}`);
  return r;
}

test('a healthy folder passes with exit 0, and the report shows what was counted', () => {
  const r = audit(fixture());
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.rows, []);
  assert.match(r.report, /^verdict: PASS$/m);
  assert.match(r.report, /^index lines: 2, bytes: \d+, entries: 2, memory files: 2$/m);
});

test('fail closed: a missing root, a missing index and an index with no entry each have their own code and exit 1', () => {
  const fx = fixture();
  const wrongRoot = audit({ ...fx, memory: join(fx.root, 'no-such-folder') });
  assert.equal(wrongRoot.code, 1);
  assert.deepEqual(wrongRoot.rows, ['FAIL ROOT_MISSING memory folder']);
  assert.deepEqual(audit({ ...fx, repo: join(fx.root, 'no-such-repo') }).rows, ['FAIL REPO_MISSING repo folder']);
  const noIndex = audit(fixture({ index: null }));
  assert.equal(noIndex.code, 1);
  assert.deepEqual(noIndex.rows, ['FAIL INDEX_MISSING MEMORY.md']);
  for (const index of ['', '# title only\n\ntext with no entry\n']) {
    const empty = audit(fixture({ index }));
    assert.equal(empty.code, 1);
    assert.ok(empty.rows.includes('FAIL INDEX_EMPTY MEMORY.md'), empty.report);
  }
});

test('a broken index link fails and names the index line, also on a line with several entries', () => {
  const index = `${line('alpha')}\n- Topic: [${SECRET}](beta.md) — x | [${SECRET}](gone.md) — y\n`;
  const r = audit(fixture({ index }));
  assert.equal(r.code, 1);
  assert.deepEqual(r.rows, ['FAIL BROKEN_LINK MEMORY.md:2']);
});

test('a broken link fails in each form it can be written in; a bullet with no link warns', () => {
  for (const bad of ['* [x](gone.md)', '- [x](gone file.md)', '- [x](gone.md#part)', '- [use [x] here](gone.md)', '- [x](<gone.md>)', '- [x](../beta.md)',
    "- [x](it's-gone.md)", '- [x](alpha.md gone.md)', '- [x](.md)']) {
    assert.deepEqual(audit(fixture({ index: `${indexOf('alpha', 'beta')}${bad}\n` })).rows, ['FAIL BROKEN_LINK MEMORY.md:3'], bad);
  }
  // The last one: 4,000 spaces. Breaks when the link pattern tries each way to split them: that takes longer than the 30 s limit of cli().
  for (const none of ['- [x](gone', '- [x](alpha.md', '- [x](notes.txt "see gone.md")', `- [x](${' '.repeat(4_000)}`]) {
    const noLink = audit(fixture({ index: `${indexOf('alpha', 'beta')}${none}\n` }));
    assert.deepEqual([noLink.code, ...noLink.rows], [0, 'WARN ENTRY_NO_LINK MEMORY.md:3'], none.slice(0, 40));
  }
});

test('a good link in another form, a format shown as code and a web link give no row', () => {
  const index = "- [x](./alpha.md) - how to write one: `[name](file.md)`\n- [x](beta.md#part) - see [docs](https://example.com/page.md)\n- [x](it's.md)\n";
  const r = audit(fixture({ index, files: { "it's.md": body("it's") } }));
  assert.deepEqual(r.rows, []);
  assert.match(r.report, /^verdict: PASS$/m); // a run that wrote no report has no rows too
  assert.match(r.report, /entries: 3,/);
});

test('a link with a title counts: a good one is an entry, a broken one fails (CodeRabbit finding 3)', () => {
  // Breaks when: the title stays in the target. The target then has no .md end, so a broken link is not seen and an index of titled links looks empty.
  const titles = ['"T"', "'T (x)'", '(T)', '"a \\"b\\" c"', "'it\\'s'", '(a \\(b\\))', '"see beta.md now"'];
  for (const title of titles) {
    const good = audit(fixture({ index: `- [x](alpha.md ${title})\n- [x](<beta.md> ${title})\n` }));
    assert.deepEqual([good.code, ...good.rows], [0], title);
    assert.match(good.report, /entries: 2,/, title);
    assert.deepEqual(audit(fixture({ index: `${indexOf('alpha', 'beta')}- [x](gone.md ${title})\n` })).rows, ['FAIL BROKEN_LINK MEMORY.md:3'], title);
  }
});

test('an index that lost its entries fails: 5 orphans warn, 6 orphans fail', () => {
  const orphans = (n) => audit(fixture({ files: Object.fromEntries(Array.from({ length: n }, (_, i) => [`lost-${i}.md`, body(`lost-${i}`)])) }));
  assert.equal(orphans(5).code, 0);
  const many = orphans(6);
  assert.equal(many.code, 1);
  assert.equal(many.rows[0], 'FAIL MANY_ORPHANS MEMORY.md');
});

test('a FAIL that is gone at the second look is no FAIL: a session wrote the index line first and the file a moment later', async () => {
  const fx = fixture({ index: indexOf('alpha', 'beta', 'late') });
  const p = spawn(process.execPath, [SCRIPT, '--memory', fx.memory, '--repo', fx.repo, '--board', fx.board, '--settle-ms', '4000'], { windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  setTimeout(() => writeFileSync(join(fx.memory, 'late.md'), body('late')), 1_500);
  const code = await new Promise((done) => { p.on('close', done); });
  assert.equal(code, 0, out);
  assert.match(out, /^verdict: PASS$/m);
});

test('the default memory folder is the one Claude Code names after the repo path: every sign that is no letter or digit becomes a dash', () => {
  const home = makeTempDir('memory-audit-home-');
  const repo = join(home, 're po.x');
  mkdirSync(repo);
  const r = cli(['--repo', repo, '--settle-ms', '0'], { ...process.env, USERPROFILE: home, HOME: home });
  const [, base, key] = /^memory folder: (.*)[\\/]projects[\\/](.*)[\\/]memory$/m.exec(r.out);
  assert.equal(base, join(home, '.claude'));
  assert.match(key, /^[A-Za-z0-9-]+$/);
  assert.ok(key.endsWith('-re-po-x') && key.length === repo.length, key);
  assert.equal(r.code, 1, 'the folder does not exist, so the audit fails');
});

test('index lines: 139 pass, 140 warn with exit 0, 175 fail', () => {
  const lines = (n) => audit(fixture({ index: `${line('alpha')}\n${line('beta')}\n${'x\n'.repeat(n - 2)}` }));
  assert.deepEqual(lines(139).rows, []);
  const warn = lines(140);
  assert.deepEqual([warn.code, ...warn.rows], [0, 'WARN INDEX_LINES MEMORY.md']);
  const fail = lines(175);
  assert.deepEqual([fail.code, ...fail.rows], [1, 'FAIL INDEX_LINES MEMORY.md']);
});

test('index size counts UTF-8 bytes, not characters: over 18,000 warns, over 22,000 fails', () => {
  const sized = (chars) => audit(fixture({ index: `${indexOf('alpha', 'beta')}${'—'.repeat(chars)}\n` })); // 3 bytes each
  assert.deepEqual(sized(5_000).rows, []);
  const warn = sized(6_100);
  assert.deepEqual([warn.code, ...warn.rows], [0, 'WARN INDEX_BYTES MEMORY.md']);
  const fail = sized(7_400);
  assert.deepEqual([fail.code, ...fail.rows], [1, 'FAIL INDEX_BYTES MEMORY.md']);
});

test('a memory file with no index entry warns by name', () => {
  const r = audit(fixture({ files: { 'lost.md': body('lost') } }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.rows, ['WARN ORPHAN_FILE lost.md']);
});

test('a name that differs from the file name warns; quotes and CRLF do not', () => {
  const r = audit(fixture({ files: { 'alpha.md': body('other'), 'beta.md': body('"beta"').replaceAll('\n', '\r\n') } }));
  assert.deepEqual(r.rows, ['WARN NAME_DIFFERS alpha.md']);
});

test('a wiki link with no target is REVIEW, a wiki link with a target is not listed', () => {
  const r = audit(fixture({ files: { 'alpha.md': body('alpha', '[[beta]]\n[[not-there]]') } }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.rows, ['REVIEW WIKILINK_OPEN alpha.md:7']);
});

test('"until <card>": a done card and an unknown card are REVIEW, an open card and plain words are not', () => {
  const text = 'hold until card-done lands\nhold until card-open lands\nhold until card-unknown lands\nwait until sign-off comes\nhold until card old-name.\nuntil lane other-name is merged';
  const r = audit(fixture({ files: { 'alpha.md': body('alpha', text) } }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.rows, ['REVIEW UNTIL_CARD_DONE alpha.md:6', 'REVIEW UNTIL_CARD_UNKNOWN alpha.md:8,10,11']);
});

test('a board that cannot be read is a WARN row, never a clean result', () => {
  const fx = fixture({ files: { 'alpha.md': body('alpha', 'hold until card-done lands') } });
  for (const bad of ['not json', '{"lanes":[]}']) {
    writeFileSync(fx.board, bad);
    const r = audit(fx);
    assert.deepEqual(r.rows, ['WARN BOARD_NOT_READ lane board']);
    assert.match(r.report, /^verdict: WARN$/m);
  }
});

// The lane CLI needs a session id or --as. The weekly task has no session, so without --as its board was never read.
test('with no --board and no session id the board is still read, through --as', () => {
  const fx = fixture({ files: { 'alpha.md': body('alpha', 'hold until card-done lands') } });
  const home = join(fx.root, 'home');
  const scripts = join(home, '.claude', 'scripts');
  mkdirSync(scripts, { recursive: true });
  // A stand-in for lane.mjs with its identity rule: no session id and no --as is an error.
  writeFileSync(join(scripts, 'lane.mjs'), `if (!process.env.CLAUDE_CODE_SESSION_ID && !process.argv.includes('--as')) process.exit(1);\nconsole.log(${JSON.stringify(readFileSync(fx.board, 'utf8'))});\n`);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_CODE_SESSION_ID;
  const r = cli(['--memory', fx.memory, '--repo', fx.repo, '--today', DAY, '--report-dir', fx.reports, '--settle-ms', '0'], env);
  const report = readFileSync(join(fx.reports, `${DAY}.md`), 'utf8');
  assert.match(report, /\| REVIEW \| UNTIL_CARD_DONE \| alpha\.md:6 \|/, r.out);
  assert.doesNotMatch(report, /BOARD_NOT_READ/);
});

test('a cited repo path that is gone is REVIEW;an existing path, a ~/ path, a path of another folder and a pattern are not', () => {
  const text = ['`scripts/real.mjs:12`', '`scripts/gone.mjs:12-14`', '~/.claude/scripts/gone.mjs', 'C:/x/scripts/gone.mjs', 'scripts/*.mjs', '.claude/state/gone.json', '**scripts/gone.mjs**', 'scripts/gone.mjs#L12'].join('\n');
  const r = audit(fixture({ files: { 'alpha.md': body('alpha', text) } }));
  assert.deepEqual(r.rows, ['REVIEW PATH_GONE alpha.md:7,12,13']);
  assert.match(r.report, /^cited repo paths: 4, /m);
});

test('a full path into the repo is checked too, with slashes or backslashes and from the home folder', () => {
  const fx = fixture();
  const full = fx.repo.replaceAll('\\', '/');
  const text = [`${full}/scripts/real.mjs`, `${full}/scripts/gone.mjs`, `\`${fx.repo}\\scripts\\gone.ps1\``, '~/repo/docs/gone.md', '.claudedocs/gone.md'].join('\n');
  writeFileSync(join(fx.memory, 'alpha.md'), body('alpha', text));
  const r = audit(fx);
  assert.deepEqual(r.rows, ['REVIEW PATH_GONE alpha.md:7,8,9,10']);
  assert.match(r.report, /^cited repo paths: 5, /m);
});

test('"fixed in PR" is REVIEW, and the output never says to retire a memory', () => {
  const r = audit(fixture({ files: { 'alpha.md': body('alpha', 'fixed in PR 1149\nFixed by #7\nfixed in the PR\nfixed in 2026') } }));
  assert.equal(r.code, 0);
  assert.deepEqual(r.rows, ['REVIEW FIXED_IN_PR alpha.md:6,7,8']);
  assert.doesNotMatch(r.out + r.report, /retire/i);
});

test('--fresh: a missing, stale, future, failed, unreadable or foreign report each exit 1 with a code; a WARN is named', () => {
  const dir = makeTempDir('memory-audit-fresh-');
  const memory = join(dir, 'memory');
  const fresh = () => cli(['--fresh', dir, '--memory', memory, '--today', DAY]);
  const put = (day, verdict, of = memory) => writeFileSync(join(dir, `${day}.md`), `# Memory index audit ${day}\n\nverdict: ${verdict}\nmemory folder: ${of}\n`);
  const expectFail = (code) => { const r = fresh(); assert.equal(r.code, 1, r.out); assert.match(r.out, new RegExp(`FAIL ${code}`)); };
  expectFail('REPORT_MISSING');
  put('2026-12-13', 'PASS');
  expectFail('REPORT_STALE');
  put('2026-12-14', 'PASS');
  assert.equal(fresh().code, 0, 'a report of 8 days ago is fresh');
  put('2026-12-14', 'WARN');
  assert.match(fresh().out, /^WARN LAST_AUDIT_WARNS 2026-12-14\.md/);
  put('2026-12-14', 'PASS', join(dir, 'another'));
  expectFail('REPORT_OTHER_FOLDER');
  put('2026-12-14', 'PASS', ''); // breaks when a report with no folder in it is not guarded: the compare then throws, exit 2
  expectFail('REPORT_OTHER_FOLDER');
  put('2026-12-15', 'FAIL');
  expectFail('LAST_AUDIT_FAILED');
  put('2026-12-16', 'no such verdict');
  expectFail('REPORT_UNREADABLE');
  put('2026-12-99', 'PASS');
  expectFail('REPORT_UNREADABLE');
  put('2027-01-05', 'PASS');
  expectFail('REPORT_FUTURE');
  assert.equal(cli(['--fresh', join(dir, 'absent'), '--today', DAY]).code, 1);
});

test('--fresh accepts the report that the audit itself wrote', () => {
  const fx = fixture();
  audit(fx);
  const r = cli(['--fresh', fx.reports, '--memory', fx.memory, '--today', DAY]);
  assert.deepEqual([r.code, r.out.trim()], [0, `PASS REPORT_FRESH ${DAY}.md`]);
});

test('--fresh: a report that cannot be read is FAIL REPORT_UNREADABLE with exit 1, not a crash with exit 2 (CodeRabbit finding 1)', () => {
  const dir = makeTempDir('memory-audit-unreadable-');
  mkdirSync(join(dir, `${DAY}.md`)); // a folder with the name of a report: the read throws on every system
  const r = cli(['--fresh', dir, '--memory', join(dir, 'memory'), '--today', DAY]);
  assert.deepEqual([r.code, r.out.trim()], [1, `FAIL REPORT_UNREADABLE ${DAY}.md`]);
});

test('--fresh: a folder that differs in upper and lower case is the same folder only where the disk says so (CodeRabbit finding 2)', () => {
  // Breaks on Linux when both paths are compared in lower case; breaks on Windows when they are compared as plain text.
  const dir = makeTempDir('memory-audit-case-');
  const [memory, other] = [join(dir, 'memory'), join(dir, 'MEMORY')];
  mkdirSync(memory);
  const oneFolder = existsSync(other);
  if (!oneFolder) mkdirSync(other);
  writeFileSync(join(dir, `${DAY}.md`), `verdict: PASS\nmemory folder: ${other}\n`);
  const r = cli(['--fresh', dir, '--memory', memory, '--today', DAY]);
  assert.deepEqual([r.code, r.out.trim()], oneFolder ? [0, `PASS REPORT_FRESH ${DAY}.md`] : [1, `FAIL REPORT_OTHER_FOLDER ${DAY}.md`]);
});

test('wrong use exits 2: an unknown flag, a flag with no value, a bad date, a report folder inside the memory folder', () => {
  const fx = fixture();
  assert.equal(audit(fx, ['--nope']).code, 2);
  assert.equal(audit(fx, ['toString', 'x']).code, 2);
  assert.equal(audit(fx, ['--settle-ms', 'soon']).code, 2);
  assert.equal(audit(fx, ['--board']).code, 2);
  assert.equal(audit(fx, ['--today', '22-12-2026']).code, 2);
  symlinkSync(fx.memory, join(fx.root, 'link'), 'junction');
  for (const inside of [join(fx.memory, 'reports'), join(fx.memory, '..reports'), join(fx.root, 'link', 'reports')]) {
    assert.equal(audit(fx, ['--report-dir', inside]).code, 2, inside);
    assert.ok(!existsSync(inside), inside);
  }
});

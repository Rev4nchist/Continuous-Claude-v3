/**
 * Card coord-flake-ledger: a test that passes only on a retry leaves a record, and the second retry pass of one test in 7 days fails the
 * run. Design: .claudedocs/coordination/2026-11-18-coord-flake-ledger-design.md (rev 2) in the primary checkout. Each test names the failure
 * row it guards (F1-F14, C1-C5 of the note).
 *
 * The ledger code is plain .mjs outside src (no hook build), so it is loaded with a dynamic import and typed here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

type Row = { at: string; key: string; file: string; line: number | null; retryCount: number; head: string; branch: string; source: string; failKind?: string; failMessage?: string; passMs?: number };
type Lib = {
  WINDOW_MS: number;
  isRunRetry: (ownRetry: unknown, runRetry: unknown) => boolean;
  recordKey: (root: string, file: string, fullName: string) => string;
  relFile: (root: string, file: string) => string;
  parseLedger: (text: string) => { rows: Row[]; bad: number };
  countInWindow: (rows: Row[], key: string, now: number) => number;
  verdict: (thisRun: Row[], rows: Row[], now: number) => Array<{ row: Row; count: number }>;
  appendRow: (path: string, row: Row) => { ok: boolean; error?: string };
  printedLines: (o: { thisRun: Row[]; failing: Array<{ row: Row; count: number }>; warn: string | null; bad: number; path: string }) => string[];
  ledgerPath: (env: Record<string, string | undefined>) => string;
  classifyFailure: (errors: ReadonlyArray<{ name?: string; message?: string }> | undefined) => { kind: string; message: string } | null;
  MESSAGE_MAX: number;
};

const HOOKS = fileURLToPath(new URL('../..', import.meta.url));
const SUPPORT = join(HOOKS, 'test-support');
const FIXTURE = join(SUPPORT, 'fixtures', 'retry-once');
// Resolved, not joined: a nested worktree finds vitest through the shared store link (.claude/worktrees/node_modules), CI in .claude/hooks.
const VITEST = join(dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const MARKER = 'ZEBRAQUOKKA';
const DAY = 24 * 3600 * 1000;

let lib: Lib;
let tmp: string;

beforeAll(async () => {
  lib = (await import(pathToFileURL(join(SUPPORT, 'flake-ledger.mjs')).href)) as Lib;
  tmp = mkdtempSync(join(tmpdir(), 'flake-ledger-'));
});
afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

// A new folder for each attempt: the gate runs with --retry=2, and a retry must not start with the rows or folders of the try before.
const attemptDir = () => mkdtempSync(join(tmp, 'try-'));

const row = (key: string, ageDays: number, now: number): Row => ({
  at: new Date(now - ageDays * DAY).toISOString(), key, file: key.split(' > ')[0], line: 3, retryCount: 1, head: 'h', branch: 'b', source: 'local',
});

describe('flake-ledger lib', () => {
  it('C2: one key for one test across roots and path styles', () => {
    const a = lib.recordKey('C:\\w\\one\\.claude\\hooks', 'C:\\w\\one\\.claude\\hooks\\src\\__tests__\\x.test.ts', 'suite > case');
    const b = lib.recordKey('/home/r/two/.claude/hooks', '/home/r/two/.claude/hooks/src/__tests__/x.test.ts', 'suite > case');
    expect(a).toBe('src/__tests__/x.test.ts > suite > case');
    expect(b).toBe(a);
  });

  it('F6: a row of 6.9 days counts, a row of 7.1 days does not', () => {
    const now = Date.now();
    const rows = [row('k', 6.9, now), row('k', 7.1, now), row('other', 1, now)];
    expect(lib.countInWindow(rows, 'k', now)).toBe(1);
  });

  it('C1: two old rows and no retry pass in this run fail nothing', () => {
    const now = Date.now();
    expect(lib.verdict([], [row('A', 1, now), row('A', 2, now)], now)).toEqual([]);
  });

  it('a retry pass now fails only with a second row in 7 days', () => {
    const now = Date.now();
    const cur = row('A', 0, now);
    expect(lib.verdict([cur], [cur], now)).toEqual([]);
    const out = lib.verdict([cur], [row('A', 3, now), cur], now);
    expect(out).toHaveLength(1);
    expect(out[0].count).toBe(2);
    expect(lib.verdict([cur], [row('A', 8, now), cur], now)).toEqual([]);
  });

  it('F7: a bad ledger line is skipped and counted', () => {
    const now = Date.now();
    const text = `${JSON.stringify(row('A', 1, now))}\nnot json\n{"key":1}\n\n${JSON.stringify(row('B', 1, now))}\n`;
    const { rows, bad } = lib.parseLedger(text);
    expect(rows.map((r) => r.key)).toEqual(['A', 'B']);
    expect(bad).toBe(2);
  });

  it('F10: a failed write returns an error and the printed lines carry a WARN line', () => {
    const dirAsFile = join(attemptDir(), 'is-a-dir');
    mkdirSync(dirAsFile);
    const now = Date.now();
    const res = lib.appendRow(dirAsFile, row('A', 0, now));
    expect(res.ok).toBe(false);
    const lines = lib.printedLines({ thisRun: [row('A', 0, now)], failing: [], warn: res.error ?? 'x', bad: 0, path: dirAsFile });
    expect(lines.some((l) => l.startsWith('FLAKE LEDGER WARN'))).toBe(true);
  });

  it('F9: printed lines name file:line and counts, never the test name', () => {
    const now = Date.now();
    const r = { ...row(`src/a.test.ts > ${MARKER} case`, 0, now), file: 'src/a.test.ts', line: 12 };
    const lines = lib.printedLines({ thisRun: [r], failing: [{ row: r, count: 2 }], warn: null, bad: 1, path: '/p' });
    expect(lines.join('\n')).not.toContain(MARKER);
    expect(lines).toContain('FLAKE LEDGER FAIL src/a.test.ts:12 (2 in 7 days)');
    expect(lines[lines.length - 1]).toMatch(/^FLAKE LEDGER: 1 retry pass\(es\) this run, 1 at the limit/);
  });

  // Seat ruling 2026-11-29 (Dave: "Yes, add the fields"): a row names the first failure, so a flake is no longer a row without a cause.
  it('F17: classifyFailure names the kind of the first error (timeout, assertion, error) and cuts the message to 300 characters on one line', () => {
    expect(lib.classifyFailure([{ name: 'Error', message: 'Test timed out in 30000ms.\nIf this is a long-running test, pass a timeout value' }])).toEqual({ kind: 'timeout', message: 'Test timed out in 30000ms. If this is a long-running test, pass a timeout value' });
    expect(lib.classifyFailure([{ name: 'AssertionError', message: 'expected 1 to be greater than 1' }])?.kind).toBe('assertion');
    expect(lib.classifyFailure([{ name: 'Error', message: 'git remote add up: already exists' }])?.kind).toBe('error');
    expect(lib.classifyFailure([{ name: 'AssertionError', message: 'x'.repeat(900) }])?.message).toHaveLength(lib.MESSAGE_MAX);
    expect(lib.MESSAGE_MAX).toBe(300);
    // The FIRST error counts: a later error of the same test is not the cause.
    expect(lib.classifyFailure([{ name: 'AssertionError', message: 'first' }, { name: 'Error', message: 'Test timed out in 5000ms.' }])).toEqual({ kind: 'assertion', message: 'first' });
  });

  it('F17b: no errors means no facts (a retry pass whose errors vitest did not report), never a throw', () => {
    expect(lib.classifyFailure(undefined)).toBeNull();
    expect(lib.classifyFailure([])).toBeNull();
    expect(lib.classifyFailure([{}])).toEqual({ kind: 'error', message: '' });
  });

  it('F18: an old row without the new fields still counts as before, and its printed lines have no CAUSE line', () => {
    const now = Date.now();
    const old = row('src/a.test.ts > case', 1, now);
    expect('failKind' in old).toBe(false);
    const fresh = { ...old, at: new Date(now).toISOString() };
    const failing = lib.verdict([fresh], [old, fresh], now);
    expect(failing).toHaveLength(1);
    const lines = lib.printedLines({ thisRun: [fresh], failing, warn: null, bad: 0, path: '/p' });
    expect(lines.some((l) => l.startsWith('FLAKE LEDGER CAUSE'))).toBe(false);
    expect(lines).toContain('FLAKE LEDGER FAIL src/a.test.ts:3 (2 in 7 days)');
  });

  it('F19: a retry pass with the new fields prints one CAUSE line (file:line, kind, retry pass time) and never the message or the test name', () => {
    const now = Date.now();
    const r = { ...row(`src/a.test.ts > ${MARKER} case`, 0, now), file: 'src/a.test.ts', line: 12, failKind: 'timeout', failMessage: `Test timed out ${MARKER}`, passMs: 42800 };
    const lines = lib.printedLines({ thisRun: [r], failing: [], warn: null, bad: 0, path: '/p' });
    expect(lines).toContain('FLAKE LEDGER CAUSE src/a.test.ts:12 kind=timeout retry_pass=42.8 s');
    expect(lines.join('\n')).not.toContain(MARKER);
    expect(lines[lines.length - 1]).toMatch(/^FLAKE LEDGER: 1 retry pass\(es\) this run, 0 at the limit/);
  });

  it('F15: only a retry of the run counts; a test that declares its own retry does not (CHR, RTR in decision-gate-app-repos-*)', () => {
    expect(lib.isRunRetry(2, 2)).toBe(true);
    expect(lib.isRunRetry({ count: 2 }, 2)).toBe(true);
    expect(lib.isRunRetry(1, 2)).toBe(false);
    expect(lib.isRunRetry({ count: 1 }, { count: 2 })).toBe(false);
  });

  it('F16: a missing own retry value counts as a run retry, so a vitest that stops filling options.retry records more, never nothing (seat 09:00)', () => {
    expect(lib.isRunRetry(undefined, 2)).toBe(true);
    expect(lib.isRunRetry(null, 2)).toBe(true);
  });

  it('F8: the ledger path follows FLAKE_LEDGER_PATH, else the shared state file', () => {
    expect(lib.ledgerPath({ FLAKE_LEDGER_PATH: '/x/y.jsonl' })).toBe('/x/y.jsonl');
    expect(lib.ledgerPath({}).replace(/\\/g, '/')).toMatch(/\/\.claude\/state\/flake-ledger\.jsonl$/);
  });
});

/** One real vitest run of the fixture project with the reporter. Every run gets a temp ledger (F8). */
function runFixture(ledger: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [VITEST, 'run', '--root', FIXTURE, '--config', join(FIXTURE, 'vitest.fixture.config.mjs'), '--retry=2',
    '--includeTaskLocation', '--reporter=default', `--reporter=${join(SUPPORT, 'flake-ledger-reporter.mjs')}`], {
    cwd: FIXTURE, encoding: 'utf8', windowsHide: true, timeout: 90_000,
    // STRICT: these rows prove the plain gate (a second retry fails). The fixture file is in this branch's diff today and is not after the land, so the WARN rule must not decide them.
    env: { ...process.env, FLAKE_LEDGER_PATH: ledger, GITHUB_STEP_SUMMARY: '', FLAKE_LEDGER_STRICT: '1', ...env },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const flakeLines = out.split(/\r?\n/).map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').trim()).filter((l) => l.startsWith('FLAKE LEDGER'));
  const rows = existsSync(ledger) && statSync(ledger).isFile() ? lib.parseLedger(readFileSync(ledger, 'utf8')).rows : [];
  return { status: r.status, out, flakeLines, rows };
}

describe('flake-ledger reporter, real vitest on the fixture (F2-F5, F8, F9, C1, C3)', () => {
  it('records a retry pass, fails the second in 7 days, ignores clean passes, and keeps names off the printed lines', () => {
    const dir = attemptDir();
    const ledger = join(dir, 'e2e.jsonl');
    const summary = join(dir, 'summary.md');

    // F2, F8: run 1 records exactly one row, in the temp ledger the child names.
    const r1 = runFixture(ledger);
    expect(r1.status, r1.out).toBe(0);
    expect(r1.rows).toHaveLength(1);
    expect(r1.rows[0].key).toBe(`retry-once.fixture.mjs > ${MARKER} passes on try 2`);
    expect(r1.rows[0].line).toBeGreaterThan(0);
    expect(r1.flakeLines.at(-1)).toContain(`ledger ${ledger}`);

    // F4, F5, F9, C3: run 2 fails on the second row; the summary file gets the printed lines only.
    const r2 = runFixture(ledger, { GITHUB_STEP_SUMMARY: summary });
    expect(r2.status, r2.out).toBe(1);
    expect(r2.flakeLines.some((l) => /^FLAKE LEDGER FAIL retry-once\.fixture\.mjs:\d+ \(2 in 7 days\)$/.test(l))).toBe(true);
    expect(r2.flakeLines.join('\n')).not.toContain(MARKER);
    const sum = readFileSync(summary, 'utf8');
    expect(sum).not.toContain(MARKER);
    expect(sum).toContain('FLAKE LEDGER FAIL retry-once.fixture.mjs:');

    // C1: history holds 2 rows of the key, this run passes at once: exit 0, no FAIL line, no new row.
    const r3 = runFixture(ledger, { FIXTURE_NO_FLAKE: '1' });
    expect(r3.status, r3.out).toBe(0);
    expect(r3.flakeLines.some((l) => l.startsWith('FLAKE LEDGER FAIL'))).toBe(false);
    expect(r3.rows).toHaveLength(2);

    // F3: a full fail, a plain pass and a skip add no row (fresh ledger; exit 1 from the full fail).
    const fresh = join(dir, 'fresh.jsonl');
    const r4 = runFixture(fresh, { FIXTURE_FAIL: '1' });
    expect(r4.status, r4.out).toBe(1);
    expect(r4.rows.map((r) => r.key)).toEqual([`retry-once.fixture.mjs > ${MARKER} passes on try 2`]);
  }, 300_000);

  it('F17 end to end: the row of a retry pass holds the first failure (kind, message, duration), the printed CAUSE line holds the kind and the duration only', () => {
    const ledger = join(attemptDir(), 'cause.jsonl');
    const r = runFixture(ledger);
    expect(r.status, r.out).toBe(0);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].failKind).toBe('assertion');
    expect(r.rows[0].failMessage).toMatch(/expected 1 to be greater than 1/);
    expect(r.rows[0].failMessage!.length).toBeLessThanOrEqual(300);
    expect(r.rows[0].passMs).toBeGreaterThanOrEqual(20);
    const cause = r.flakeLines.find((l) => l.startsWith('FLAKE LEDGER CAUSE'));
    expect(cause, r.out).toMatch(/^FLAKE LEDGER CAUSE retry-once\.fixture\.mjs:\d+ kind=assertion retry_pass=\d+(\.\d)? s$/);
    expect(r.flakeLines.join('\n')).not.toContain('expected 1 to be greater');
    expect(r.flakeLines.at(-1)).toMatch(/^FLAKE LEDGER: 1 retry pass/);
  }, 120_000);

  it('F10 end to end: an unwritable ledger warns and leaves the result at pass', () => {
    const dirAsLedger = join(attemptDir(), 'ledger-dir');
    mkdirSync(dirAsLedger);
    const r = runFixture(dirAsLedger);
    expect(r.status, r.out).toBe(0);
    expect(r.flakeLines.some((l) => l.startsWith('FLAKE LEDGER WARN'))).toBe(true);
  }, 120_000);

  // C5 (gate-coverage reports no new ungated file) is proven by the gate-coverage run itself, not by a copy of its pattern here.
  it('F11: the fixture is outside the hooks test include, so the real gate never runs it', () => {
    const name = 'test-support/fixtures/retry-once/retry-once.fixture.mjs';
    expect(existsSync(join(HOOKS, name))).toBe(true);
    expect(/^src\/__tests__\/.*\.test\.ts$/.test(name)).toBe(false);
  });
});

// ---- seat ruling 2026-11-29 (Dave's tap "Warn outside the diff"): the local gate warns for a retry of a test file the branch does not change ----

const gitIn = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** A temp repo shaped like the real one: the vitest root is the folder `hooks`, two test files under it, fork/main at the base commit, then a branch commit that edits `changed` (paths under hooks). */
function diffRepo(changed: string[], opts: { forkMain?: boolean } = {}) {
  const repo = join(attemptDir(), 'repo');
  const root = join(repo, 'hooks');
  mkdirSync(join(root, 'src', '__tests__'), { recursive: true });
  gitIn(repo, 'init', '-q', '-b', 'main');
  for (const f of ['a', 'b']) writeFileSync(join(root, 'src', '__tests__', `${f}.test.ts`), `// ${f}\n`);
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'base');
  if (opts.forkMain !== false) gitIn(repo, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  gitIn(repo, 'checkout', '-q', '-b', 'work');
  writeFileSync(join(repo, 'other.txt'), 'x\n');
  for (const f of changed) writeFileSync(join(root, f), `// changed\n`);
  gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'work');
  return { repo, root };
}

type FakeFile = { file: string; line: number };

/** The real reporter class, driven in process: each file gets one retry pass, the ledger holds one older row of the same key, so each pass is at the limit. */
async function runReporter(root: string, files: FakeFile[], env: Record<string, string | undefined> = {}) {
  const Reporter = ((await import(pathToFileURL(join(SUPPORT, 'flake-ledger-reporter.mjs')).href)) as { default: new () => any }).default;
  const ledger = join(attemptDir(), 'diff.jsonl');
  const old = files.map((f) => JSON.stringify(row(`${f.file} > ZEBRAQUOKKA t`, 1, Date.now()))).join('\n');
  writeFileSync(ledger, `${old}\n`);
  const saved: Record<string, string | undefined> = {};
  const set = { FLAKE_LEDGER_PATH: ledger, GITHUB_STEP_SUMMARY: '', GITHUB_ACTIONS: undefined, FLAKE_LEDGER_STRICT: undefined, ...env };
  for (const [k, v] of Object.entries(set)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const writes: string[] = [];
  const realWrite = process.stdout.write;
  const prevExit = process.exitCode;
  process.stdout.write = ((s: string | Uint8Array) => { writes.push(String(s)); return true; }) as typeof process.stdout.write;
  process.exitCode = undefined;
  try {
    const rep = new Reporter();
    rep.onInit({ config: { root, retry: 2 } });
    for (const f of files) {
      rep.onTestCaseResult({
        diagnostic: () => ({ flaky: true, retryCount: 1, duration: 50 }),
        result: () => ({ state: 'passed', errors: [{ name: 'AssertionError', message: 'expected 1 to be 2' }] }),
        options: { retry: 2 }, module: { moduleId: join(root, f.file) }, fullName: 'ZEBRAQUOKKA t', location: { line: f.line },
      });
    }
    rep.onTestRunEnd();
    const code = process.exitCode as number | undefined;
    return { exitCode: code ?? 0, lines: writes.join('').split(/\r?\n/).filter((l) => l.startsWith('FLAKE LEDGER')) };
  } finally {
    process.stdout.write = realWrite;
    process.exitCode = prevExit;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

const A: FakeFile = { file: 'src/__tests__/a.test.ts', line: 12 };
const B: FakeFile = { file: 'src/__tests__/b.test.ts', line: 7 };

describe('the local gate warns for a retry outside the branch diff (D rows)', { timeout: 60_000 }, () => {
  it('D1: one retry at the limit in a test file the branch does not change prints WARN and leaves the exit code at 0', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts']);
    const r = await runReporter(root, [A]);
    expect(r.exitCode, r.lines.join('\n')).toBe(0);
    expect(r.lines.some((l) => /^FLAKE LEDGER WARN src\/__tests__\/a\.test\.ts:12 .*outside the branch diff/.test(l))).toBe(true);
    expect(r.lines.some((l) => l.startsWith('FLAKE LEDGER FAIL'))).toBe(false);
    expect(r.lines.at(-1)).toMatch(/^FLAKE LEDGER: 1 retry pass\(es\) this run, 0 at the limit, 1 outside the diff \(warn only\), ledger /);
  });

  it('D2: one retry at the limit in a test file that is in the branch diff is a FAIL and exit 1', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts']);
    const r = await runReporter(root, [B]);
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('FLAKE LEDGER FAIL src/__tests__/b.test.ts:7 (2 in 7 days)');
    expect(r.lines.some((l) => l.startsWith('FLAKE LEDGER WARN'))).toBe(false);
  });

  it('D3: a diff that cannot be read (no fork/main ref) keeps the FAIL: fail closed', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts'], { forkMain: false });
    const r = await runReporter(root, [A]);
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('FLAKE LEDGER FAIL src/__tests__/a.test.ts:12 (2 in 7 days)');
  });

  it('D4: one in-diff and one outside-diff retry: FAIL for the first, WARN for the second, exit 1', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts']);
    const r = await runReporter(root, [A, B]);
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('FLAKE LEDGER FAIL src/__tests__/b.test.ts:7 (2 in 7 days)');
    expect(r.lines.some((l) => l.startsWith('FLAKE LEDGER WARN src/__tests__/a.test.ts:12'))).toBe(true);
  });

  it('D5: in CI (GITHUB_ACTIONS) the rule is off: an outside-diff retry is a FAIL', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts']);
    const r = await runReporter(root, [A], { GITHUB_ACTIONS: 'true' });
    expect(r.exitCode).toBe(1);
    expect(r.lines).toContain('FLAKE LEDGER FAIL src/__tests__/a.test.ts:12 (2 in 7 days)');
  });

  it('D6: FLAKE_LEDGER_STRICT=1 turns the rule off locally: an outside-diff retry is a FAIL', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts']);
    const r = await runReporter(root, [A], { FLAKE_LEDGER_STRICT: '1' });
    expect(r.exitCode).toBe(1);
  });

  it('D7: the diff is read from the merge base with fork/main: a file changed only on main after the branch point is not in the branch diff, and one the branch reverts to the base is not either', async () => {
    const { repo, root } = diffRepo([]);
    // main moves on and fork/main follows: a.test.ts changes there, the branch does not touch it.
    gitIn(repo, 'checkout', '-q', 'main');
    writeFileSync(join(root, 'src', '__tests__', 'a.test.ts'), '// main moved\n');
    gitIn(repo, 'add', '-A'); gitIn(repo, 'commit', '-q', '-m', 'main moves');
    gitIn(repo, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
    gitIn(repo, 'checkout', '-q', 'work');
    const r = await runReporter(root, [A]);
    expect(r.exitCode, r.lines.join('\n')).toBe(0);
    expect(r.lines.some((l) => l.startsWith('FLAKE LEDGER WARN src/__tests__/a.test.ts'))).toBe(true);
  });

  it('D8: no printed line holds a test name, with the new WARN lines too (F9)', async () => {
    const { root } = diffRepo(['src/__tests__/b.test.ts']);
    const r = await runReporter(root, [A, B]);
    expect(r.lines.join('\n')).not.toContain('ZEBRAQUOKKA');
  });
});

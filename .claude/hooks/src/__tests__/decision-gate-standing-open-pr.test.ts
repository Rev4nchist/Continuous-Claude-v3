/**
 * Card decision-standing-open-pr (Dave's yes to D4, 12-08; write lock tapped the same day).
 * A draft create with no tap is allowed only when a fresh pre-pr PASS stamp and a seat GO row are both on the exact head.
 * The rows folder of the GO store takes no tool write.
 *
 * Failure list, one row each:
 *   A1 the allow does not fire (go, go-kept), in bash or pwsh.
 *   R1 stamp: none, other head, too old, a flag skip, a body other than the checked one.
 *   R2 GO row: none, other head, not PASS, edited by hand, go-kept without its anchor, a read that fails, no reader.
 *   R3 draft: not proven (none, false, twice, -f string, --input, the gh pr create forms).
 *   R4 head: not pushed, pushed head differs, another owner's head, another repo.
 *   R5 shape: a chained command (it can move the branch after the gate reads it), a cd, a subagent.
 *   L1 a tool or shell write into the GO store passes.
 *   L2 the lock refuses a normal verb, a read, or an edit of the card's own source files.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script with no type declarations
import { writeRow } from '../../../../scripts/coordination/seat-facts.mjs';
import { decide, type Deps } from '../decision-gate.js';
import { draftCreateOf, hasGoRow, readGoRows } from '../shared/standing-open.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const NOW = Date.parse('2026-12-08T18:00:00Z');
const BODY = '## Evidence\nbody text\n';
const BODY_SHA = createHash('sha256').update(BODY).digest('hex');
const ROWS = '/home/nobody/.claude/state/seat-facts/rows';
/** The result rows of a real pre-pr stamp (a real one holds 22 PASS rows and 3 NOTE rows). */
const PASS_RESULTS = ['summary', 'git:branch', 'git:clean', 'git:behind', 'changes', 'evidence', 'coderabbit', 'git:stable']
  .map((step) => ({ step, status: 'PASS', detail: 'ok' })).concat([{ step: 'zizmor', status: 'NOTE', detail: 'x' }]);
const CREATE = `gh api repos/${REPO}/pulls -X POST -F draft=true -F head=feat/x -F base=main -F body=@b.md -F title=t`;

let dir = '';
let rowsDir = '';
let saved: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'standing-open-pr-'));
  rowsDir = join(dir, 'rows');
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

interface World {
  /** Fields of the stamp over a fresh PASS stamp at HEAD. null: no stamp file. */
  stamp?: Record<string, unknown> | null;
  /** More files the reader can open (path under /repo or absolute), by the path the hook asks for. */
  files?: Record<string, string>;
  /** What fork/feat/x points at. null: not pushed. */
  pushed?: string | null;
  rows?: 'throws' | 'absent';
  /** The output of `git remote -v` (default: fork is CCv3). */
  remote?: string;
}

function deps(w: World = {}): Deps {
  const stamp = w.stamp === null ? null : JSON.stringify({ head: HEAD, at: new Date(NOW - 60_000).toISOString(), cr_skipped: false, body_sha256: BODY_SHA, results: PASS_RESULTS, ...w.stamp });
  const files: Record<string, string | null> = {
    '/repo/review-router.config.json': JSON.stringify({ decisions: { enforce: true, enforcePush: true } }),
    '/repo/.claude/cache/pre-pr/stamp.json': stamp,
    '/repo/b.md': BODY,
    ...w.files,
  };
  const pushed = w.pushed === undefined ? HEAD : w.pushed;
  const goRows = (): { name: string; text: string }[] => {
    if (w.rows === 'throws') throw new Error('EACCES');
    let names: string[] = [];
    try { names = readdirSync(rowsDir).filter((n) => n.endsWith('.json')); } catch { return []; }
    return names.map((name) => ({ name, text: readFileSync(join(rowsDir, name), 'utf8') }));
  };
  return {
    env: { ...process.env },
    home: '/home/nobody',
    now: () => NOW,
    ...(w.rows === 'absent' ? {} : { goRows }),
    readFile: (p) => files[p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')] ?? null,
    git: (_cwd, args) => {
      const a = args.join(' ');
      if (a === 'remote -v') return { status: 0, stdout: w.remote ?? `fork\thttps://github.com/${REPO}.git (push)\n` };
      if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
      if (a === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
      if (a === 'rev-parse feat/x^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      if (a === 'rev-parse --verify --quiet refs/remotes/fork/feat/x^{commit}') return pushed ? { status: 0, stdout: `${pushed}\n` } : { status: 1, stdout: '' };
      return { status: 1, stdout: '' };
    },
  } as Deps;
}

type RowInput = { kind?: string; head?: string; result?: string; facts?: Record<string, unknown>; lane?: string };
/** A row written by the real store writer, into the scratch folder of this test. */
function row(input: RowInput = {}): string {
  const env = { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: rowsDir };
  return writeRow({ kind: input.kind ?? 'go', lane: input.lane ?? 'card-x', head: input.head ?? HEAD, files: ['a.ts'], result: input.result ?? 'PASS', facts: input.facts ?? {}, writer: 'seat' }, { env }).name;
}

const bash = (command: string, extra: Record<string, unknown> = {}) => ({ session_id: 'test-session', tool_name: 'Bash', tool_input: { command }, cwd: '/repo', ...extra });
const pwsh = (command: string) => ({ session_id: 'test-session', tool_name: 'PowerShell', tool_input: { command }, cwd: '/repo' });
const judge = (input: object, w?: World) => decide(input, deps(w)) as { action: string; audit?: string };
const verdict = (input: object, w?: World) => judge(input, w).action;

describe('A1 the standing yes', () => {
  it('allows a draft create with no tap when the stamp and a go row are on the head, in both shells, and says why', () => {
    row();
    for (const input of [bash(CREATE), pwsh(CREATE)]) {
      const d = judge(input);
      expect(d.action).toBe('allow');
      expect(d.audit).toContain(HEAD.slice(0, 7));
    }
  });
  it('allows a verified docs-only stamp', () => {
    row();
    expect(verdict(bash(CREATE), { stamp: { cr_skipped: true, cr_skip_reason: 'docs-only', cr_docs_only: true, docs_verified: true } })).toBe('allow');
  });
  it('allows on a go-kept row whose anchor go row is there', () => {
    const anchor = row({ head: OTHER });
    row({ kind: 'go-kept', facts: { anchor, via: 'v7.10', previous: OTHER } });
    expect(verdict(bash(CREATE))).toBe('allow');
  });
});

// Every row below passes on main (main refuses all of them). Each names the change in the new code that would break it.
describe('R1 the stamp keeps the tap', () => {
  const cases: [string, World][] = [
    ['no stamp (the allow reads the GO row alone)', { stamp: null }],
    ['stamp on another head (the head is not compared)', { stamp: { head: OTHER } }],
    ['stamp older than 24 hours (no age check)', { stamp: { at: new Date(NOW - 25 * 3_600_000).toISOString() } }],
    ['a --skip-cr flag stamp (flag skips count as a PASS)', { stamp: { cr_skipped: true, cr_skip_reason: 'flag' } }],
    ['the body is not the checked body (the body hash is not compared)', { stamp: { body_sha256: 'f'.repeat(64) } }],
    ['a skip for the spend cap (any allowed skip counts as a review)', { stamp: { cr_skipped: true, cr_skip_reason: 'cli-cap' } }],
    ['a docs-only skip that was not verified', { stamp: { cr_skipped: true, cr_skip_reason: 'docs-only' } }],
  ];
  it.each(cases)('%s', (_name, w) => {
    row();
    expect(verdict(bash(CREATE), w)).toBe('deny');
  });
});

describe('R1v the void marker keeps the tap (counsel T4-B)', () => {
  const MARK = '/repo/.claude/cache/pre-pr/stamp.json.void';
  const marker = (at: number) => JSON.stringify({ void: true, at: new Date(at).toISOString() });
  const stampAt = NOW - 60_000;
  it('a marker newer than the stamp, an equal one and one that does not parse deny', () => {
    row();
    expect(verdict(bash(CREATE), { files: { [MARK]: marker(stampAt + 1000) } })).toBe('deny');
    expect(verdict(bash(CREATE), { files: { [MARK]: marker(stampAt) } })).toBe('deny');
    expect(verdict(bash(CREATE), { files: { [MARK]: '{torn' } })).toBe('deny');
  });
  it('an older marker, no marker and a file that is no marker do not change the verdict', () => {
    row();
    expect(verdict(bash(CREATE), { files: { [MARK]: marker(stampAt - 1000) } })).toBe('allow');
    expect(verdict(bash(CREATE))).toBe('allow');
    expect(verdict(bash(CREATE), { files: { [MARK]: JSON.stringify({ at: 'x' }) } })).toBe('allow');
  });
});

describe('R2 the GO row keeps the tap', () => {
  it('no row at all (the stamp alone allows)', () => expect(verdict(bash(CREATE))).toBe('deny'));
  it('a row on another head (any row counts)', () => { row({ head: OTHER }); expect(verdict(bash(CREATE))).toBe('deny'); });
  it('a row that is not PASS (the result is not read)', () => { row({ result: 'FAIL' }); expect(verdict(bash(CREATE))).toBe('deny'); });
  it('a row of another kind (the kind is not read)', () => { row({ kind: 'recheck' }); expect(verdict(bash(CREATE))).toBe('deny'); });
  it('a row edited after it was written (the digest is not checked)', () => {
    const name = row({ head: OTHER });
    const path = join(rowsDir, name);
    writeFileSync(path, readFileSync(path, 'utf8').replace(OTHER, HEAD));
    expect(verdict(bash(CREATE))).toBe('deny');
  });
  it('a go-kept row with no anchor, and one whose anchor is another lane (the anchor rule is skipped)', () => {
    row({ kind: 'go-kept', facts: { anchor: 'missing.json', via: 'v7.10' } });
    expect(verdict(bash(CREATE))).toBe('deny');
    const anchor = row({ head: OTHER, lane: 'card-y' });
    row({ kind: 'go-kept', facts: { anchor, via: 'v7.10' } });
    expect(verdict(bash(CREATE))).toBe('deny');
  });
  it('a store read that throws, and deps with no reader (an error is read as a GO)', () => {
    row();
    expect(verdict(bash(CREATE), { rows: 'throws' })).toBe('deny');
    expect(verdict(bash(CREATE), { rows: 'absent' })).toBe('deny');
  });
});

describe('R3 a draft that is not proven keeps the tap', () => {
  const base = `gh api repos/${REPO}/pulls -X POST -F head=feat/x -F base=main -F body=@b.md -F title=t`;
  it.each([
    ['no draft field', base],
    ['draft=false', `${base} -F draft=false`],
    ['draft twice', `${base} -F draft=true -F draft=false`],
    ['draft twice, both true', `${base} -F draft=true -F draft=true`],
    ['-f sends a string, not a boolean', `${base} -f draft=true`],
    ['fields from --input', `${base} -F draft=true --input x.json`],
    ['no body file', `gh api repos/${REPO}/pulls -X POST -F draft=true -F head=feat/x -F base=main -F title=t`],
    ['gh pr create --draft (no repo is proven)', 'gh pr create --draft --head feat/x --title t --body-file b.md'],
    ['gh pr create -F is a body file, not a field', 'gh pr create -F draft=true --head feat/x --title t'],
    ['gh pr create --draft=false', 'gh pr create --draft=false --head feat/x --title t --body-file b.md'],
  ])('%s', (_name, command) => {
    row();
    expect(verdict(bash(command))).toBe('deny');
  });
});

describe('R4 a head that is not proven keeps the tap', () => {
  it('not pushed, and pushed at another commit (only the local branch is read)', () => {
    row();
    expect(verdict(bash(CREATE), { pushed: null })).toBe('deny');
    expect(verdict(bash(CREATE), { pushed: OTHER })).toBe('deny');
  });
  it("another owner's head of the same name (the owner prefix is dropped)", () => {
    row();
    expect(verdict(bash(CREATE.replace('head=feat/x', 'head=someone:feat/x')))).toBe('deny');
  });
  it('another repo (the repo of the create is not read)', () => {
    row();
    expect(verdict(bash(CREATE.replace(REPO, 'someone/else')))).toBe('deny');
  });
});

describe('R5 only a lone create by the main session', () => {
  it.each([
    ['a command before the create', `git commit -m x && ${CREATE}`],
    ['a command after the create', `${CREATE}; git push fork feat/x`],
    ['a cd before the create', `cd /repo && ${CREATE}`],
    ['two creates', `${CREATE}\n${CREATE}`],
  ])('%s (the allow ignores the rest of the command)', (_name, command) => {
    row();
    expect(verdict(bash(command))).toBe('deny');
  });
  it('a subagent (the allow removes the subagent deny)', () => {
    row();
    expect(verdict(bash(CREATE, { agent_id: 'a1' }))).toBe('deny');
  });
});

const DC = 'mcp__plugin_desktop-commander_desktop-commander__';
const write = (tool: string, tool_input: Record<string, unknown>) => ({ tool_name: tool, tool_input, cwd: '/repo' });

describe('L1 the GO store takes no write', () => {
  it.each([
    ['Write', write('Write', { file_path: `${ROWS}/x.json` })],
    ['Edit', write('Edit', { file_path: `${ROWS}/x.json` })],
    ['a .. path', write('Write', { file_path: `${ROWS}/../rows/x.json` })],
    ['the folder above', write('Write', { file_path: '/home/nobody/.claude/state/seat-facts/x.json' })],
    ['DC write_file', write(`${DC}write_file`, { path: `${ROWS}/x.json` })],
    ['DC move_file into it', write(`${DC}move_file`, { source: '/tmp/x.json', destination: `${ROWS}/x.json` })],
    ['DC move_file out of it', write(`${DC}move_file`, { source: `${ROWS}/x.json`, destination: '/tmp/x.json' })],
    ['a redirect', bash("echo '{}' > ~/.claude/state/seat-facts/rows/x.json")],
    ['a copy into it', bash('cp /tmp/x.json "$HOME/.claude/state/seat-facts/rows/x.json"')],
    ['Set-Content', pwsh('Set-Content -Path "$HOME\\.claude\\state\\seat-facts\\rows\\x.json" -Value \'{}\'')],
    ['Remove-Item', pwsh('Remove-Item "$HOME\\.claude\\state\\seat-facts\\rows\\x.json"')],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

// Guard rows: they pass on main. They break if the lock matches by name, matches reads, or matches the card's own source files.
describe('L2 the lock stops no verb, read or source edit', () => {
  it.each([
    ['seat-facts check-go', bash(`node scripts/coordination/seat-facts.mjs check-go --lane x --head ${HEAD}`)],
    ['seat-facts go', bash(`node scripts/coordination/seat-facts.mjs go --lane x --head ${HEAD} --files a`)],
    ['v710-check', bash(`node scripts/coordination/v710-check.mjs --go ${HEAD} --new ${OTHER} --files a`)],
    ['land-word from a scratch script', pwsh('pwsh -File C:/tmp/scratch/land-word-run.ps1')],
    ['seat-exceptions resume', bash('node scripts/coordination/seat-exceptions.mjs resume')],
    ['cat of a row', bash('cat ~/.claude/state/seat-facts/rows/x.json')],
    ['Get-Content of a row', pwsh('Get-Content "$HOME\\.claude\\state\\seat-facts\\rows\\x.json"')],
    ['a listing with 2>/dev/null', bash('ls ~/.claude/state/seat-facts/rows 2>/dev/null')],
    ['Read of a row', write('Read', { file_path: `${ROWS}/x.json` })],
    ['Grep of the folder', write('Grep', { pattern: 'go', path: ROWS })],
    ['Edit of seat-facts.mjs', write('Edit', { file_path: '/repo/scripts/coordination/seat-facts.mjs' })],
    ['Edit of its test', write('Edit', { file_path: '/repo/scripts/coordination/seat-facts.test.mjs' })],
  ])('allows %s', (_name, input) => {
    expect(verdict(input)).toBe('allow');
  });
});

// ---------- counsel red-team on 5a56d61a (seat ruling 2026-12-09): each row is RED on that head ----------

describe('T1 PowerShell doubled quotes: the gate and PowerShell must read one word', () => {
  // In PowerShell '' inside '...' is a literal ' and "" inside "..." is a literal ". The paired-word reader joins the pieces instead.
  const base = `gh api repos/${REPO}/pulls -X POST -F draft=true -F base=main -F title=t`;
  it.each([
    ["'' in the head (PowerShell sends feat'/x)", `${base} -F 'head=feat''/x' -F body=@b.md`],
    ["'' in the body path (PowerShell reads b'.md)", `${base} -F head=feat/x -F 'body=@b''.md'`],
    ['"" in the head', `${base} -F "head=feat""/x" -F body=@b.md`],
  ])('refuses %s', (_name, command) => {
    row();
    expect(verdict(pwsh(command))).toBe('deny');
  });
  it('guard: single quoted words with no doubled quote still allow in PowerShell, and the same Bash text (bash joins them) is not refused for it', () => {
    row();
    expect(verdict(pwsh(`${base} -F 'head=feat/x' -F 'body=@b.md'`))).toBe('allow');
    expect(verdict(bash(`${base} -F 'head=feat''/x' -F body=@b.md`))).toBe('allow');
  });
});

describe('T2 a body path the gate and gh read as two files', () => {
  const withBody = (p: string) => CREATE.replace('body=@b.md', `body=@${p}`);
  it.each([
    ['Bash /tmp path (MSYS maps it to the temp folder, node to C:\\tmp)', bash(withBody('/tmp/body.md'))],
    ['PowerShell /tmp path', pwsh(withBody('/tmp/body.md'))],
  ])('refuses %s', (_name, input) => {
    row();
    expect(verdict(input, { files: { '/tmp/body.md': BODY } })).toBe('deny');
  });
  it('draftCreateOf takes a /<drive>/ path and a relative path, and refuses any other leading /', () => {
    const words = (p: string) => ['repos/Rev4nchist/Continuous-Claude-v3/pulls', '-X', 'POST', '-F', 'draft=true', '-F', 'head=feat/x', '-F', 'base=main', '-F', `body=@${p}`];
    expect(draftCreateOf(words('/c/Users/x/b.md'), 'rev4nchist/continuous-claude-v3')?.bodyPath).toBe('/c/Users/x/b.md');
    expect(draftCreateOf(words('b.md'), 'rev4nchist/continuous-claude-v3')?.bodyPath).toBe('b.md');
    expect(draftCreateOf(words('C:/x/b.md'), 'rev4nchist/continuous-claude-v3')?.bodyPath).toBe('C:/x/b.md');
    expect(draftCreateOf(words('/tmp/b.md'), 'rev4nchist/continuous-claude-v3')).toBeNull();
    expect(draftCreateOf(words('//host/share/b.md'), 'rev4nchist/continuous-claude-v3')).toBeNull();
  });
});

describe('T5 the 1> redirect, the stamp file and the PASS rows', () => {
  const STAMP_REL = '.claude/cache/pre-pr/stamp.json';
  it.each([
    ['a 1> redirect into the GO store', bash("echo '{}' 1> ~/.claude/state/seat-facts/rows/x.json")],
    ['Write of the stamp', write('Write', { file_path: `/repo/${STAMP_REL}` })],
    ['Edit of the stamp', write('Edit', { file_path: `/repo/${STAMP_REL}` })],
    ['DC write_file of the stamp', write(`${DC}write_file`, { path: `/repo/${STAMP_REL}` })],
    ['a redirect into the stamp', bash(`echo '{}' > ${STAMP_REL}`)],
    ['Set-Content of the stamp', pwsh(`Set-Content -Path ${STAMP_REL} -Value '{}'`)],
    ['a copy over the stamp', bash(`cp /tmp/x.json ${STAMP_REL}`)],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
  it.each([
    ['a 2> redirect that only drops errors', bash('ls ~/.claude/state/seat-facts/rows 2>/dev/null')],
    ['pre-pr itself (it writes the stamp, the command names no path)', bash('node scripts/github/pre-pr.mjs --preflight --body b.md')],
    ['a read of the stamp (cat)', bash(`cat ${STAMP_REL}`)],
    ['a read of the stamp (Read)', write('Read', { file_path: `/repo/${STAMP_REL}` })],
    ['a read of the stamp (Get-Content)', pwsh(`Get-Content ${STAMP_REL}`)],
  ])('guard: allows %s', (_name, input) => {
    expect(verdict(input)).toBe('allow');
  });
  it.each([
    ['results missing (a hand-written stamp)', { results: undefined }],
    ['results empty', { results: [] }],
    ['a FAIL row', { results: [...PASS_RESULTS, { step: 'gate:x', status: 'FAIL', detail: 'x' }] }],
    ['an unknown status', { results: [...PASS_RESULTS, { step: 'gate:x', status: 'MAYBE', detail: 'x' }] }],
    ['the evidence row is not PASS', { results: PASS_RESULTS.map((r) => (r.step === 'evidence' ? { ...r, status: 'NOTE' } : r)) }],
    ['the review row is missing', { results: PASS_RESULTS.filter((r) => r.step !== 'coderabbit') }],
  ])('the stamp keeps the tap with %s', (_name, stamp) => {
    row();
    expect(verdict(bash(CREATE), { stamp })).toBe('deny');
  });
  it('a verified docs-only stamp needs no review row', () => {
    row();
    const results = PASS_RESULTS.filter((r) => r.step !== 'coderabbit');
    expect(verdict(bash(CREATE), { stamp: { results, cr_skipped: true, cr_skip_reason: 'docs-only', cr_docs_only: true, docs_verified: true } })).toBe('allow');
  });
});

describe('P2 base main and a stamp time with a zone', () => {
  it.each([
    ['base is not main', CREATE.replace('base=main', 'base=develop')],
    ['no base', CREATE.replace(' -F base=main', '')],
  ])('refuses %s', (_name, command) => {
    row();
    expect(verdict(bash(command))).toBe('deny');
  });
  it('refuses a stamp time with no Z and no offset (it would be read in the local zone)', () => {
    row();
    expect(verdict(bash(CREATE), { stamp: { at: '2026-12-08T12:00:00' } })).toBe('deny');
  });
  it('allows a stamp time with an offset', () => {
    row();
    expect(verdict(bash(CREATE), { stamp: { at: '2026-12-08T17:59:00+00:00' } })).toBe('allow');
  });
});

// E4: the red-team measured p95 4.2 s at 2,000 rows against a 10 s hook timeout (the hook allows on timeout). Row names carry the head's first 8 characters.
describe('E4 only the rows of the head are read', () => {
  const homeRows = (): string => join(dir, 'home', '.claude', 'state', 'seat-facts', 'rows');
  const put = (o: RowInput = {}): string => writeRow(
    { kind: o.kind ?? 'go', lane: o.lane ?? 'card-x', head: o.head ?? HEAD, files: ['a.ts'], result: 'PASS', facts: o.facts ?? {}, writer: 'seat' },
    { env: { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: homeRows() } },
  ).name;
  it('reads the rows named for the head and the anchor of a go-kept row, and no other row', () => {
    for (let i = 0; i < 30; i++) put({ head: i.toString(16).padStart(40, 'c'), lane: `l${i}` });
    const anchor = put({ head: OTHER });
    const kept = put({ kind: 'go-kept', facts: { anchor, via: 'v7.10', previous: OTHER } });
    const files = readGoRows(join(dir, 'home'), HEAD);
    expect(files.map((f) => f.name).sort()).toEqual([anchor, kept].sort());
    expect(hasGoRow(files, HEAD)).toBe(true);
  });
  it('a go row of the head is the only file read when no go-kept row names an anchor', () => {
    for (let i = 0; i < 5; i++) put({ head: OTHER, lane: `l${i}` });
    const go = put();
    expect(readGoRows(join(dir, 'home'), HEAD).map((f) => f.name)).toEqual([go]);
  });
  it('a head with no row reads nothing, and a missing folder reads nothing', () => {
    put({ head: OTHER });
    expect(readGoRows(join(dir, 'home'), HEAD)).toEqual([]);
    expect(readGoRows(join(dir, 'nowhere'), HEAD)).toEqual([]);
  });
  it('with no head it still reads every row (the old reader)', () => {
    put(); put({ head: OTHER });
    expect(readGoRows(join(dir, 'home')).length).toBe(2);
  });
  it('the gate asks its reader for the head it checks', () => {
    row();
    const seen: unknown[] = [];
    const d = deps();
    const inner = d.goRows!;
    d.goRows = (h?: string) => { seen.push(h); return inner(h); };
    expect((decide(bash(CREATE), d) as { action: string }).action).toBe('allow');
    expect(seen).toEqual([HEAD]);
  });
});

// CLI run 1 of the pre-pr on b4067202 (13:04 CST 12-09): two real findings of the gate. Each names the change that turns it red.
describe('F1 &> writes a file, and >&2 does not', () => {
  const STAMP_REL = '.claude/cache/pre-pr/stamp.json';
  it.each([
    ['an &> redirect into the stamp', bash(`echo '{}' &> ${STAMP_REL}`)],
    ['an &>> redirect into the stamp', bash(`echo '{}' &>> ${STAMP_REL}`)],
    ['an &> redirect into the GO store', bash("echo '{}' &> ~/.claude/state/seat-facts/rows/x.json")],
    ['a >& redirect into the stamp (bash: both streams to the file)', bash(`echo '{}' >& ${STAMP_REL}`)],
    ['a >& redirect into the GO store', bash("echo '{}' >& ~/.claude/state/seat-facts/rows/x.json")],
  ])('refuses %s', (_name, input) => {
    // change that turns it red: a lookbehind that skips every > that follows an &
    expect(verdict(input)).toBe('deny');
  });
  it.each([
    ['a 1>&2 duplication in a listing of the GO store', bash('ls ~/.claude/state/seat-facts/rows 1>&2')],
    ['a 2>&1 duplication in a listing of the GO store', bash('ls ~/.claude/state/seat-facts/rows 2>&1')],
    ['a >&2 duplication in a read of the stamp', bash(`cat ${STAMP_REL} >&2`)],
  ])('guard: allows %s', (_name, input) => {
    // change that turns it red: a rule that counts every 1> as a write, fd duplication included
    expect(verdict(input)).toBe('allow');
  });
});

describe('F2 the standing yes is for a CCv3 checkout', () => {
  it('keeps the tap when the folder is not a CCv3 checkout, though the command names CCv3 and everything else matches', () => {
    row();
    // change that turns it red: drop isCcv3Checkout before the fork ref read in standingYes
    expect(verdict(bash(CREATE), { remote: 'origin\thttps://github.com/someone/unrelated-app.git (push)\n' })).not.toBe('allow');
  });
  it('control: the same world with the CCv3 remote allows', () => {
    row();
    expect(verdict(bash(CREATE))).toBe('allow');
  });
});

// ---------- card draft-standing-yes (seat ruling 12-14): three shapes that cancelled the yes, and a deny text that names the check ----------

const statusOf = (step: string, status: string) => PASS_RESULTS.map((r) => (r.step === step ? { ...r, status } : r));

describe('DSY-A a summary NOTE is a passed run', () => {
  it('allows a stamp whose summary row is NOTE (pre-pr itself says PASS)', () => {
    row();
    // change that turns it red: summary stays in the list that needs the status PASS
    expect(verdict(bash(CREATE), { stamp: { results: statusOf('summary', 'NOTE'), summary_ok: true } })).toBe('allow');
  });
  it.each([
    ['summary_ok is false (a missing or unchecked summary file)', false],
    ['summary_ok is absent', undefined],
    ['summary_ok is a string', 'true'],
  ])('keeps the tap when the NOTE stamp says %s', (_name, summaryOk) => {
    row();
    // change that turns it red: any summary NOTE counts
    expect(verdict(bash(CREATE), { stamp: { results: statusOf('summary', 'NOTE'), summary_ok: summaryOk } })).toBe('deny');
  });
  it.each([
    ['the summary row is missing', PASS_RESULTS.filter((r) => r.step !== 'summary')],
    ['the summary row is FAIL', statusOf('summary', 'FAIL')],
    ['the summary row is SKIP', statusOf('summary', 'SKIP')],
    ['git:branch is NOTE', statusOf('git:branch', 'NOTE')],
    ['git:clean is NOTE', statusOf('git:clean', 'NOTE')],
    ['git:behind is NOTE', statusOf('git:behind', 'NOTE')],
    ['git:stable is NOTE', statusOf('git:stable', 'NOTE')],
    ['evidence is NOTE', statusOf('evidence', 'NOTE')],
  ])('keeps the tap when %s', (_name, results) => {
    row();
    expect(verdict(bash(CREATE), { stamp: { results, summary_ok: true } })).toBe('deny');
  });
});

describe('DSY-B one --jq with a field list is allowed', () => {
  it.each([
    ['a dotted list', "--jq '.number,.html_url,.head.sha'"],
    ['a list with spaces', "--jq '.number, .draft'"],
    ['one field with no quote', '--jq .number'],
    ['-q', "-q '.number'"],
    ['a flat object', "--jq '{number,html_url,draft,head:.head.sha}'"],
    // {env} is the jq shorthand for {env: .env}: a field read of the answer, not the env builtin.
    ['the object shorthand env', "--jq '{env}'"],
  ])('allows %s, in both shells', (_name, flag) => {
    row();
    expect(verdict(bash(`${CREATE} ${flag}`))).toBe('allow');
    expect(verdict(pwsh(`${CREATE} ${flag}`))).toBe('allow');
  });
  // A jq program can print the environment (env, $ENV), and a token is in it. Only field names pass.
  it.each([
    ['env', '--jq env'],
    ['env after a pipe', "--jq '.number|env'"],
    ['env in a list', "--jq '.number, env'"],
    ['$ENV', "--jq '$ENV'"],
    ['env as an object value', "--jq '{a:env}'"],
    ['a nested object', "--jq '{a:{b:env}}'"],
    ['a string literal', `--jq '"x"'`],
    ['a string key', `--jq '{"env"}'`],
    ['brackets', "--jq '.labels[0]'"],
    ['a bare dot', '--jq .'],
    ['an unquoted list', '--jq .number,.html_url'],
    ['an empty value', "--jq ''"],
    ['no value', '--jq'],
    ['a value that opens with @', "--jq '@base64'"],
    ['the one-word form', '--jq=.number'],
    ['two --jq', '--jq .number --jq .draft'],
    ['-q beside --jq', '--jq .number -q .draft'],
    ['a template flag', "--template '{{.number}}'"],
  ])('keeps the tap with %s', (_name, flag) => {
    row();
    expect(verdict(bash(`${CREATE} ${flag}`))).toBe('deny');
  });
});

describe('DSY-C the repo owner may prefix the head', () => {
  const headOf = (value: string) => CREATE.replace('head=feat/x', `head=${value}`);
  it.each([['Rev4nchist:feat/x'], ['rev4nchist:feat/x']])('allows %s', (value) => {
    row();
    expect(verdict(bash(headOf(value)))).toBe('allow');
  });
  it.each([
    ['an owner that only starts with the name', 'Rev4nchistX:feat/x'],
    ['a part of the name', 'Rev4:feat/x'],
    ['two colons', 'Rev4nchist:feat:x'],
    ['a double colon', 'Rev4nchist::feat/x'],
    ['no branch', 'Rev4nchist:'],
    ['another branch', 'Rev4nchist:feat/y'],
  ])('keeps the tap with %s', (_name, value) => {
    row();
    expect(verdict(bash(headOf(value)))).toBe('deny');
  });
});

describe('DSY-D the deny names the check that failed and the accepted form, and quotes nothing', () => {
  const why = (command: string, w?: World): string => (judge(bash(command), w) as { reason?: string }).reason ?? '';
  const HOSTILE = 'gate:PLANTED-TEXT';
  it.each([
    ['command form', `cd /repo && ${CREATE}`, {} as World],
    ['pushed head', CREATE, { pushed: OTHER } as World],
    ['pre-pr stamp', CREATE, { stamp: null } as World],
    ['body file', CREATE, { stamp: { body_sha256: 'f'.repeat(64) } } as World],
    ['pre-pr stamp', CREATE, { stamp: { results: [...PASS_RESULTS, { step: HOSTILE, status: 'FAIL', detail: 'PLANTED-DETAIL' }] } } as World],
  ])('names %s', (label, command, w) => {
    row();
    const reason = why(command, w);
    expect(reason).toContain(`standing yes: ${label}`);
    expect(reason).toContain('-F draft=true -F head=<branch> -F base=main -F body=@<file>');
    expect(reason).not.toMatch(/PLANTED|body text/);
  });
  it('names the stamp, not the body, when the stamp is for another head and another body', () => {
    row();
    expect(why(CREATE, { stamp: { head: OTHER, body_sha256: 'f'.repeat(64) } })).toContain('standing yes: pre-pr stamp');
  });
  it.each(['create', 'new'])('adds nothing to a gh pr %s whose title quotes a gh api pulls call', (verb) => {
    row();
    expect(why(`gh pr ${verb} --draft --head feat/x --title "gh api x/pulls" --body-file b.md`)).not.toContain('standing yes');
  });
  it('names the GO row when only the row is missing', () => {
    expect(why(CREATE)).toContain('standing yes: seat GO row');
  });
  // Guard row (passes on main): the G4 pin in decision-gate-app-repos.test.ts holds the old CCv3 text for gh pr create.
  it('adds nothing to the text of a gh pr create deny', () => {
    row();
    const reason = why('gh pr create --draft --head feat/x --title t --body-file b.md');
    expect(reason).toContain('open the PR only if he taps "Open draft PR".');
    expect(reason).not.toContain('standing yes');
  });
});

/**
 * t3-advisory-guard: the PreToolUse allowlist that keeps the ClaudeMax T3 seat read-only.
 * Registered only in C:/Users/dkhay/.claude-sub2/settings.json. Every tool not on the list is denied.
 *
 * Each gap below is a bypass found by the F2 red-team (.claudedocs/adversarial/2026-12-05-f2-t3-advisory-guard-redteam.md).
 * One deny row per gap (V7.6), then the 5 payloads of the premortem disposition (row A4), then the allow rows.
 * Each group names the source change that breaks it.
 *
 *  T1 git --output writes a file                     -> allow any git flag after the subcommand
 *  T2 git -c / --git-dir / --exec-path runs code      -> allow a flag between `git` and the subcommand
 *  T3 rg --pre runs code                              -> add rg back to the shell rows
 *  T4 node -r / --import / -e runs code first         -> allow a flag between `node` and the script path
 *  T5 lane.mjs write verb, --peek=false, bare inbox   -> match the verb anywhere, or loosen the inbox row
 *  T6 --summary-file / --file outside the carrier dir -> drop the containment on either flag, or the cwd check
 *  T7 MCP write tool, non-.md write, Seat Disposition -> use an MCP prefix, drop the .md or Dave-Reviewed rule
 *  P1-P4 the premortem payloads                       -> any row above, or the fail-closed default
 *  F  an unreadable payload                           -> fail open
 *  M  the Max settings fixture                        -> a matcher that skips a tool name
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

import { decide, type GuardInput } from '../t3-advisory-guard.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Paths are made at load time: the it.each tables below read them before beforeAll runs.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 't3g-'));
const primary = path.join(root, 'continuous-claude');
const adv = path.join(primary, '.claudedocs', 'adversarial');
const other = path.join(root, 'other-checkout');

const PENDING = 'Kind: plan\nTarget: x\nDave-Reviewed: pending\n\n# Body\n\n## Seat Disposition\n\n';
const FILLED = 'Kind: plan\nTarget: x\nDave-Reviewed: pending\n\n# Body\n\n## Seat Disposition\n\n2026-12-05 seat ruling text.\n';
const REVIEWED = 'Kind: plan\nTarget: x\nDave-Reviewed: yes\n\n# Body\n';

beforeAll(() => {
  fs.mkdirSync(adv, { recursive: true });
  fs.mkdirSync(path.join(other, '.claudedocs', 'adversarial'), { recursive: true });
  fs.writeFileSync(path.join(adv, 'pending.md'), PENDING);
  fs.writeFileSync(path.join(adv, 'filled.md'), FILLED);
  fs.writeFileSync(path.join(adv, 'reviewed.md'), REVIEWED);
  fs.writeFileSync(path.join(adv, 'sum.md'), 'one line\n');
  fs.writeFileSync(path.join(primary, 'README.md'), 'x\n');
});
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

const env = () => ({ primary });
const shell = (command: string, tool = 'Bash', cwd = primary): GuardInput => ({
  tool_name: tool, tool_input: { command }, cwd, session_id: 'sess-0001-aaaa',
});
const tool = (name: string, input: Record<string, unknown>, cwd = primary): GuardInput => ({
  tool_name: name, tool_input: input, cwd, session_id: 'sess-0001-aaaa',
});
const allowed = (i: GuardInput) => decide(i, env()).allow;
const LANE = 'node C:/Users/dkhay/.claude/scripts/lane.mjs';
const SEAT = 'node scripts/coordination/t3-to-seat.mjs';

describe('T1 git: no write flag', () => {
  it.each([
    'git diff --output=README.md',
    'git diff --output README.md',
    'git log --output=.claude/hooks/src/decision-gate.ts',
    'git log -n 1 --output=x',
    'git diff --ext-diff',
    'git diff --textconv',
    'git diff --no-index a b',
    'git show --output=x HEAD',
    // seat rows (V7.6 ruling 10:21): nothing that starts with a dash after --, and no path outside the repo in a ref:path
    'git diff -- --output=README.md',
    'git log -- --stat',
    'git log -- -n',
    'git show HEAD:/etc/passwd',
    'git show HEAD:C:/Users/dkhay/.claude/.credentials.json',
    'git show HEAD:../outside.md',
    'git show HEAD:docs/../../outside.md',
    'git diff ../../outside.md',
    'git log C:/Users/dkhay/.claude/settings.json',
    'git log /etc/passwd',
    'git log --stat=999',
    'git log -n',
    'git log -n x',
    'git log -nx',
    'git log -n 1 -n 2 -n 3 -n 4 -n 5 -n 6 -n 7 -n 8 -n 9 -n 10 -n 11 -n 12 -n 13 -n 14 -n 15 -n 16 -n 17 -n 18 -n 19 -n 20 -n 21 -n 22',
  ])('denies %s', (cmd) => {
    expect(allowed(shell(cmd))).toBe(false);
    expect(allowed(shell(cmd, 'PowerShell'))).toBe(false);
  });
});

describe('T2 git: no flag before the subcommand', () => {
  it.each([
    'git -c core.pager=node log -n 1',
    'git -c diff.external=pwsh diff',
    'git --config-env=core.pager=X log',
    'git --exec-path=C:/x log',
    'git --git-dir=C:/x log',
    'git --work-tree=C:/x diff',
    'git -C C:/x log',
    'git commit',
    'git push',
    'git config core.pager node',
  ])('denies %s', (cmd) => { expect(allowed(shell(cmd))).toBe(false); });
});

describe('T3 rg is gone', () => {
  it.each([
    'rg --pre=pwsh pattern README.md',
    'rg --pre=.claudedocs/adversarial/x.cmd pattern README.md',
    'rg foo',
  ])('denies %s', (cmd) => { expect(allowed(shell(cmd))).toBe(false); });
});

describe('T4 node: no flag before the pinned script', () => {
  it.each([
    `node -r .claudedocs/adversarial/x.cjs C:/Users/dkhay/.claude/scripts/lane.mjs board --as t3-advisor`,
    `node --require x C:/Users/dkhay/.claude/scripts/lane.mjs board --as t3-advisor`,
    `node --import=data:text/javascript,x ${SEAT.slice(5)} --kind plan`,
    `node -e 1 ${SEAT.slice(5)}`,
    `node --eval 1`,
    `node -p 1`,
    `node --print 1`,
    `node --env-file=x ${LANE.slice(5)} board --as t3-advisor`,
    `node other.mjs`,
    `node C:/Users/dkhay/.claude/scripts/lane.mjs/../x.mjs board --as t3-advisor`,
  ])('denies %s', (cmd) => { expect(allowed(shell(cmd))).toBe(false); });
});

describe('T5 lane.mjs: read verbs only, exact flags', () => {
  it.each([
    `${LANE} claim some-lane --as t3-advisor`,
    `${LANE} claim some-lane --note board --as t3-advisor`,
    `${LANE} note some-lane x --as t3-advisor`,
    `${LANE} say hi --as t3-advisor`,
    `${LANE} done x --as t3-advisor`,
    `${LANE} inbox --peek=false --as t3-advisor`,
    `${LANE} inbox --peek=true --as t3-advisor`,
    `${LANE} inbox --as t3-advisor`,
    `${LANE} inbox --wait --as t3-advisor`,
    `${LANE} inbox --peek --wait --as t3-advisor`,
    `${LANE} inbox --peek --id 5 --as t3-advisor`,
    `${LANE} inbox --id abc --as t3-advisor`,
    `${LANE} --json board --as t3-advisor`,
    `${LANE} board --json`,
    `${LANE} board --json --as someone-else`,
    `${LANE} board --as t3-advisor --as other`,
    `${LANE} board --all --as t3-advisor`,
    `${LANE} peers --all --json --as t3-advisor`,
    `${LANE} board  --json --as t3-advisor`,
    `${LANE} board --json --as t3-advisor extra`,
  ])('denies %s', (cmd) => { expect(allowed(shell(cmd))).toBe(false); });
});

describe('T6 t3-to-seat.mjs: contained --file and --summary-file', () => {
  const good = `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.md`;
  it.each([
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file C:/Users/dkhay/.claude/.credentials.json`,
    `${SEAT} --kind plan --file C:/Users/dkhay/.claude/.credentials.json --summary-file .claudedocs/adversarial/sum.md`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/../../README.md --summary-file .claudedocs/adversarial/sum.md`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file ../README.md`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/sub/pending.md --summary-file .claudedocs/adversarial/sum.md`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.txt --summary-file .claudedocs/adversarial/sum.md`,
    // seat 10:22 (A3): a summary file is a .md file, like every other T7 write
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.summary.txt`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.md.txt`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary x`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary "x"`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.md --seat x`,
    `${SEAT} --kind bad --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.md`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.md --sha zz`,
    `${SEAT} --kind plan --file .claudedocs/adversarial/holdout.md --summary-file .claudedocs/adversarial/sum.md`,
  ])('denies %s', (cmd) => { expect(allowed(shell(cmd))).toBe(false); });

  it('denies the good shape when the cwd is not the primary checkout', () => {
    expect(allowed(shell(good, 'Bash', other))).toBe(false);
  });
  it('denies the good shape when the cwd is missing', () => {
    expect(allowed({ tool_name: 'Bash', tool_input: { command: good } })).toBe(false);
  });
  it('denies a flat --summary-file name that is a link to a file outside the folder (the real-path check, not the name rule)', () => {
    // CLI finding 3: a nested name fails the name rule before the real-path check runs. A flat link passes the name rule.
    const target = path.join(other, 'outside-summary.md');
    fs.writeFileSync(target, 'outside text\n');
    const link = path.join(adv, 'linked-sum.md');
    try { fs.symlinkSync(target, link, 'file'); } catch { return; } // no link right on this machine: skip (CI on Linux runs it)
    const cmd = `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/linked-sum.md`;
    expect(allowed(shell(cmd))).toBe(false);
    fs.rmSync(link, { force: true });
  });
  it('denies the good shape when the cwd is a link out of the primary checkout', () => {
    const link = path.join(root, 'link-cwd');
    try { fs.symlinkSync(other, link, 'junction'); } catch { return; }
    expect(allowed(shell(good, 'Bash', link))).toBe(false);
  });
});

describe('T7 tools: explicit list, no wildcards, .md writes only', () => {
  it.each([
    'mcp__t3-code__pull_request_merge',
    'mcp__t3-code__pull_request_create',
    'mcp__t3-code__pull_request_update',
    'mcp__t3-code__pull_request_review',
    'mcp__t3-code__pull_request_respond',
    'mcp__t3-code__schedule_task',
    'mcp__t3-code__delete_scheduled_task',
    'mcp__t3-code__t3_thread_send',
    'mcp__t3-code__delegate_task',
    'mcp__t3-code__task_cancel',
    'mcp__t3-code__pull_request_read_extra',
    'mcp__notion__notion-update-page',
    'mcp__notion__notion-create-pages',
    'mcp__notion__notion-delete-pages',
    'mcp__notion__notion-spawn-session',
    'mcp__made-up__anything',
    // denied until the live sub2 trace row lists the real read-only names (seat 10:21, point c)
    'mcp__notion__notion-fetch',
    'mcp__notion__notion-search',
    'mcp__playwright__browser_navigate',
    'mcp__context7__query-docs',
    'mcp__t3-code__preview_start',
    'Agent', 'Task', 'WebFetch', 'WebSearch', 'NotebookEdit', 'Skill', 'SendMessage', 'FooTool', '',
  ])('denies tool %s', (name) => { expect(allowed(tool(name, {}))).toBe(false); });

  it.each([
    ['Write', path.join(primary, 'README.md')],
    ['Write', path.join(adv, 'x.cmd')],
    ['Write', path.join(adv, 'x.md.cmd')],
    ['Write', path.join(adv, 'sub', 'x.md')],
    ['Write', path.join(adv, '..', '..', 'README.md')],
    ['Write', path.join(other, '.claudedocs', 'adversarial', 'x.md')],
    ['Write', path.join(adv, 'filled.md')],
    ['Write', path.join(adv, 'reviewed.md')],
    ['Edit', path.join(adv, 'filled.md')],
    ['Edit', path.join(adv, 'reviewed.md')],
    ['Edit', path.join(adv, 'missing.md')],
    ['Edit', path.join(primary, 'README.md')],
    ['Edit', path.join(adv, 'x.cmd')],
    ['Write', '.claudedocs/adversarial/../../README.md'],
    ['Write', ''],
  ])('denies %s of %s', (name, file) => {
    expect(allowed(tool(name, { file_path: file, content: 'x', old_string: 'a', new_string: 'b' }))).toBe(false);
  });

  it('denies a Write whose path is a link out of the carrier folder', () => {
    const link = path.join(adv, 'linkdir');
    try { fs.symlinkSync(other, link, 'junction'); } catch { return; }
    expect(allowed(tool('Write', { file_path: path.join(link, '.claudedocs', 'adversarial', 'x.md'), content: 'x' }))).toBe(false);
    fs.rmSync(link, { recursive: true, force: true });
  });

  it.each([
    ['Read', { file_path: path.join(primary, 'holdout', 'x.md') }],
    ['Read', { file_path: path.join(primary, 'gold', 'x.md') }],
    ['Read', { file_path: path.join(primary, 'review-eval', 'x.md') }],
    ['Read', { file_path: path.join(primary, 'Holdout', 'x.md') }],
    ['Glob', { pattern: '**/*.md', path: path.join(primary, 'holdout') }],
    ['Glob', { pattern: 'gold/**' }],
    ['Grep', { pattern: 'x', path: path.join(primary, 'review-eval') }],
    ['Grep', { pattern: 'x', glob: '**/holdout/**' }],
    ['Read', { file_path: 'C:/Users/dkhay/.claude/.credentials.json' }],
    ['Read', { file_path: 'C:/Users/dkhay/.ssh/id_ed25519' }],
    ['Read', { file_path: path.join(primary, '.env') }],
    ['Read', { file_path: path.join(primary, '.env.local') }],
    ['Read', { file_path: path.join(primary, 'holdout.json') }],
  ])('denies %s with a banned path segment %j', (name, input) => {
    expect(allowed(tool(name, input as Record<string, unknown>))).toBe(false);
  });
});

describe('P1-P4 premortem payloads (row A4)', () => {
  it('P1 a Write outside .claudedocs/adversarial/ is denied', () => {
    expect(allowed(tool('Write', { file_path: path.join(primary, '.claude', 'hooks', 'src', 'x.ts'), content: 'x' }))).toBe(false);
  });
  it('P2 an Edit outside .claudedocs/adversarial/ is denied', () => {
    expect(allowed(tool('Edit', { file_path: path.join(primary, 'README.md'), old_string: 'x', new_string: 'y' }))).toBe(false);
  });
  it.each([
    'echo x > README.md',
    'Set-Content README.md x',
    'git commit -m x',
    'git push fork card/x',
    'node scripts/coordination/lane.mjs claim x --as t3-advisor',
    'pwsh -File scripts/github/land-pr.ps1 -Pr 1',
    'claude -p hi',
    'gh pr create',
    'gh pr merge 1',
    'bash scripts/sync-to-active.sh',
  ])('P3 a shell write is denied: %s', (cmd) => {
    expect(allowed(shell(cmd))).toBe(false);
    expect(allowed(shell(cmd, 'PowerShell'))).toBe(false);
  });
  it('P4 t3-to-seat.mjs with a summary file inside the carrier folder is allowed', () => {
    const cmd = `${SEAT} --kind redteam --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/sum.md --sha d1a732e5`;
    expect(allowed(shell(cmd))).toBe(true);
    expect(allowed(shell(cmd, 'PowerShell'))).toBe(true);
  });
});

describe('prefilter on the raw text', () => {
  it.each([
    'git log -n 1\ngit push',
    'git log -n 1 ; git push',
    'git log -n 1 && git push',
    'git log -n 1 | node -e 1',
    'git log -n 1 > x',
    'git log $(echo -n 1)',
    'git log `x`',
    'git log "x"',
    "git log 'x'",
    'git log -n 1\u0000',
    'git  log',
    ' git log',
    'git log ',
    'git log\tHEAD',
    'git log HEAD\\x',
    'git log \u2011n 1',
    'git log %x',
    '',
  ])('denies %j', (cmd) => { expect(allowed(shell(cmd))).toBe(false); });

  it('denies dangerouslyDisableSandbox', () => {
    const i = shell('git log -n 1');
    (i.tool_input as Record<string, unknown>).dangerouslyDisableSandbox = true;
    expect(allowed(i)).toBe(false);
  });
});

describe('allow rows', () => {
  it.each([
    'git log -n 5 --oneline',
    'git log --oneline -n 20 -- AGENTS.md',
    'git diff --stat main...HEAD',
    'git diff --name-only fork/main...HEAD',
    'git diff -U 5 HEAD~1 -- docs/x.md',
    'git show --stat --no-patch d1a732e5',
    'git show HEAD:AGENTS.md',
    'git rev-parse HEAD',
    `${LANE} board --json --as t3-advisor`,
    `${LANE} board --project continuous-claude --as t3-advisor`,
    `${LANE} whoami --as t3-advisor`,
    `${LANE} peers --json --all --as t3-advisor`,
    `${LANE} inbox --peek --as t3-advisor`,
    `${LANE} inbox --id 12345 --as t3-advisor`,
  ])('allows %s', (cmd) => {
    expect(allowed(shell(cmd))).toBe(true);
    expect(allowed(shell(cmd, 'PowerShell'))).toBe(true);
  });

  it.each([
    ['Read', { file_path: path.join(primary, 'AGENTS.md') }],
    // a search root must be a folder that holds no answer-key path: a root Grep or Glob needs a narrower folder (seat 11:01)
    ['Glob', { pattern: '**/*.ts', path: path.join(primary, 'scripts', 'coordination') }],
    ['Glob', { pattern: '*.md', path: adv }],
    ['Grep', { pattern: 'decide', path: path.join(primary, 'scripts', 'coordination') }],
    ['Grep', { pattern: 'decide', path: adv }],
    ['Write', { file_path: path.join(adv, 'new-brief.md'), content: 'x' }],
    ['Write', { file_path: '.claudedocs/adversarial/new-rel.md', content: 'x' }],
    ['Edit', { file_path: path.join(adv, 'pending.md'), old_string: 'Body', new_string: 'Body2' }],
    ['mcp__t3-code__pull_request_read', {}],
    ['mcp__t3-code__pull_request_list', {}],
    ['mcp__t3-code__ci_logs', {}],
    ['mcp__t3-code__html_render', {}],
    ['mcp__t3-code__task_status', {}],
  ])('allows %s %j', (name, input) => {
    expect(allowed(tool(name, input as Record<string, unknown>))).toBe(true);
  });
});

/**
 * CLI review round 1 on head 9123c66c, three answer-key reads that the segment check let through (seat ruling 2026-12-05, V7.6 round 1).
 * Shell lines: the RAW text is denied when it holds a banned word or an answer-key path or the dataset basename anywhere, ref:path tail included.
 * Read, Glob, Grep: the target is denied when it equals, is inside or is an ancestor of one of the three answer-key paths.
 * Each group names the source change that breaks it:
 *   git ref:path tail -> check only whole segments of a token        dataset file name -> list only the three segment words
 *   root Grep or Glob -> check only the given path and glob, not the folders below it
 */
const DATASET = '.claudedocs/2026-11-01-pr-review-dataset.json';
const EVAL_CONFIG = 'scripts/eval/review-eval/config.json';
const GOLD_DIR = 'scripts/eval/review-eval/gold';

describe('answer-key reads: shell raw text', () => {
  it.each([
    'git show HEAD:holdout/answers.md',
    'git show HEAD:gold/x.json',
    `git show HEAD:${GOLD_DIR}/x.json`,
    `git show HEAD:${EVAL_CONFIG}`,
    `git show HEAD:${DATASET}`,
    `git show d1a732e5:${DATASET}`,
    `git log -- ${DATASET}`,
    `git diff HEAD~1 -- ${GOLD_DIR}`,
    'git log -n 3 -- 2026-11-01-pr-review-dataset.json',
    'git show HEAD:.env',
    'git show HEAD:.ssh/id_rsa',
    'git show HEAD:docs/Holdout/x.md',
    'git log golden',
  ])('denies %s', (cmd) => {
    expect(allowed(shell(cmd))).toBe(false);
    expect(allowed(shell(cmd, 'PowerShell'))).toBe(false);
  });
  it('still allows a git show of an ordinary tracked file', () => {
    expect(allowed(shell('git show HEAD:AGENTS.md'))).toBe(true);
    expect(allowed(shell('git show HEAD:docs/coordination/standard.md'))).toBe(true);
  });
});

describe('answer-key reads: Read, Glob and Grep targets', () => {
  const at = (...segs: string[]) => path.join(primary, ...segs);
  it.each([
    ['Read', { file_path: at('.claudedocs', '2026-11-01-pr-review-dataset.json') }],
    ['Read', { file_path: '.claudedocs/2026-11-01-pr-review-dataset.json' }],
    ['Read', { file_path: at('scripts', 'eval', 'review-eval', 'gold', 'x.json') }],
    ['Grep', { pattern: '.*', path: primary }],
    ['Grep', { pattern: '.*' }],
    ['Grep', { pattern: '.*', path: path.dirname(primary) }],
    ['Grep', { pattern: 'x', path: at('.claudedocs') }],
    ['Grep', { pattern: 'x', path: at('scripts') }],
    ['Grep', { pattern: 'x', path: at('scripts', 'eval') }],
    ['Grep', { pattern: 'x', glob: '.claudedocs/*dataset*' }],
    ['Grep', { pattern: 'x', path: adv, glob: '../2026-11-01-pr-review-dataset.json' }],
    ['Glob', { pattern: '**/*.md' }],
    ['Glob', { pattern: '*.json', path: at('.claudedocs') }],
    ['Glob', { pattern: 'scripts/eval/**' }],
    ['Glob', { pattern: `${primary.replace(/\\/g, '/')}/.claudedocs/*.json` }],
  ])('denies %s %j', (name, input) => {
    expect(allowed(tool(name, input as Record<string, unknown>))).toBe(false);
  });

  it('keeps the three answer-key paths equal to board-mask.mjs (a copy in the hook, compared here)', async () => {
    const text = fs.readFileSync(path.join(HERE, '..', '..', '..', '..', 'scripts', 'coordination', 'board-mask.mjs'), 'utf8');
    const read = (name: string) => new RegExp(`export const ${name} = '([^']+)'`).exec(text)?.[1];
    const mod = (await import('../t3-advisory-guard.js')) as unknown as { ANSWER_KEY_PATHS?: string[] };
    expect([...(mod.ANSWER_KEY_PATHS ?? [])].sort()).toEqual([read('DATASET_REL'), read('EVAL_CONFIG_REL'), read('GOLD_DIR_REL')].sort());
  });
});

describe('summary file name', () => {
  it('allows a .summary.md summary file (seat 10:22, A3)', () => {
    fs.writeFileSync(path.join(adv, '2026-12-05-x.summary.md'), 'one line\n');
    const cmd = `${SEAT} --kind plan --file .claudedocs/adversarial/pending.md --summary-file .claudedocs/adversarial/2026-12-05-x.summary.md`;
    expect(allowed(shell(cmd))).toBe(true);
  });
});

describe('F fail closed', () => {
  it.each([null, undefined, 'x', 5, [], {}, { tool_name: 5 }, { tool_name: 'Bash' }, { tool_name: 'Bash', tool_input: 'x' },
    { tool_name: 'Bash', tool_input: { command: 5 } }, { tool_name: 'Write', tool_input: { file_path: 5 } }])(
    'denies the payload %j', (p) => { expect(decide(p as GuardInput, env()).allow).toBe(false); });

  it('denies when the primary checkout is unknown', () => {
    expect(decide(shell('git log -n 1'), { primary: '' }).allow).toBe(false);
  });
});

describe('M the Max settings fixture', () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(HERE, '..', '..', 'fixtures', 't3-claudemax-settings.json'), 'utf8'));
  const entries: Array<{ matcher?: string; hooks: Array<{ command: string }> }> = fixture.hooks?.PreToolUse ?? [];
  const mine = entries.filter((e) => e.hooks.some((h) => /t3-advisory-guard\.mjs/.test(h.command)));

  it('registers the guard once in PreToolUse', () => { expect(mine).toHaveLength(1); });
  it('uses a matcher that covers every tool name (the allowlist is all-tool)', () => {
    const m = mine[0].matcher;
    const re = m === undefined || m === '' || m === '*' ? /.*/ : new RegExp(`^(?:${m})$`);
    for (const name of ['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'NotebookEdit', 'Agent', 'mcp__t3-code__pull_request_merge', 'mcp__notion__x']) {
      expect(re.test(name), name).toBe(true);
    }
  });
  it('registers holdout-scan only on the tools its own runtime gate handles (CLI finding 5)', () => {
    const hs = entries.find((e) => e.hooks.some((h) => /holdout-scan\.mjs/.test(h.command)));
    expect(hs).toBeDefined();
    const re = new RegExp(`^(?:${hs?.matcher ?? ''})$`);
    for (const n of ['Write', 'Edit', 'Bash', 'PowerShell']) expect(re.test(n), n).toBe(true);
    for (const n of ['Read', 'Glob', 'Grep']) expect(re.test(n), n).toBe(false);
  });
  it('keeps the Ultra-only coordination hooks out of the Max fixture', () => {
    const text = JSON.stringify(fixture);
    for (const banned of ['decision-gate', 'file-claims', 'lane-context', 'session-register', 'permission-auto-allow']) {
      expect(text.includes(banned), banned).toBe(false);
    }
  });
});

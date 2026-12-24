/**
 * Card stamp-check-in-decision-gate, RED rows: call-site parity with a mutation check (counsel 0915 T6, aegis 8, 11, critic 07).
 * A parity test inside one hook that uses one reader agrees by construction. This one replaces the reader with a stub and proves BOTH hooks take
 * the head, the entries and the unread cause from it: it fails when either hook goes back to reading the command text itself.
 * Deny text contract (design v3): `could not read the create's <field>: <cause>` and the plain form `gh pr create --draft --head <branch> --body-file <file>`.
 *
 *   CS1 decision-gate takes the head from readCreates, not from the text of the command.
 *   CS2 pre-pr-gate takes the head and the body path from readCreates, not from the text of the command.
 *   CS3 decision-gate refuses an unread entry with the field and the cause of the reader.   CS4 the same for pre-pr-gate.
 *   CS5 the real tool name reaches the reader from EACH hook.
 *   CS6 a read entry plus an unread entry is refused by both hooks (a hook that reads only entries[0] fails).
 *   CS7 two read entries are refused by both hooks (one create per command; one cli-skip spend).
 *   CS8 SKIP_PRE_PR_GATE lifts a stamp deny of pre-pr-gate and never an unread deny.
 *   CS9 the text holds a create and the reader finds no entry: both hooks refuse (field command).
 *   CS10 head main is not an early ALLOW: no stamp or no tap still refuses (aegis 2, counsel T3).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { command: string; tool: string; hook: string }[] = [];
let answer: unknown[] = [];
let currentHook = '';
// Only the reader is replaced: the shared refusal text stays real, so a hook cannot pass by printing its own.
vi.mock('../shared/create-reader.js', async (importOriginal) => ({
  ...((await importOriginal()) as typeof import('../shared/create-reader.js')),
  readCreates: (command: string, tool: string) => { calls.push({ command, tool, hook: currentHook }); return answer; },
}));

import { decide, type Deps as DgDeps } from '../decision-gate.js';
import { handle, type Deps as PgDeps } from '../pre-pr-gate.js';
import * as store from '../shared/decisions-store.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2026-12-16T15:00:00Z');
const BODY = 'default body\n';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const ROOT = '/repo';
const REMOTES = `fork\thttps://github.com/${REPO}.git (fetch)\nfork\thttps://github.com/${REPO}.git (push)\n`;
const BODY_PATH = resolve('/work/default-body.md');
const BODY_ARG = BODY_PATH.replace(/\\/g, '/');
const CONFIG = JSON.stringify({ decisions: { enforce: true } });
// narrow design: the refusal text ends with the gh api plain form (was `gh pr create --draft --head <branch> --body-file <file>`).
const PLAIN = /gh api repos\/<owner>\/<repo>\/pulls -X POST -f head=<branch> -f base=main -f title=<title> -F draft=true -F body=@<file>/;
const readEntry = (head: string | null, bodyPath = BODY_ARG) => ({ verdict: 'read', head, owner: '', repo: '', base: '', draft: true, bodyPath, bodySource: 'file', shell: 'bash' });
const unreadEntry = { verdict: 'unread', field: 'head', cause: 'the head comes from a variable the hook cannot expand' };
const DENY_TEXT = /could not read the create's head: the head comes from a variable the hook cannot expand/;
// Seat ruling A: the old rules run first, so the text is one they allow (head feat/mock). Only the stub reader can then name another head.
const textFor = (bodyPath: string) => `gh pr create --draft --head feat/mock --body-file ${bodyPath}`;
const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';

let dir = '';
let saved: string | undefined;
beforeEach(() => {
  calls.length = 0;
  answer = [];
  dir = mkdtempSync(join(tmpdir(), 'cr-call-sites-'));
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

function tap(branch: string): void {
  const key = `${REPO}@${branch}`;
  const spec = { header: 'Q', question: 'Q?', options: [{ label: OPEN_LABEL }, { label: 'Other' }] };
  expect(store.offerWrite({ step: 'open-pr', key, head: HEAD, spec }).ok).toBe(true);
  expect(store.decisionRecord({ step: 'open-pr', key, head: HEAD, label: OPEN_LABEL })).toEqual({ ok: true });
}

/** decision-gate: only feat/mock and main resolve to a commit. A head the reader names that is neither (feat/other) cannot be tied to a tap. */
// narrow design: decision-gate leaves one standalone `gh pr create` text to its old tap path even when the reader says unread, so the rows that need the reader's refusal use the gh api text.
const apiTextFor = (head: string) => `gh api repos/${REPO}/pulls -X POST -f base=main -f head=${head} -F body=@/repo/b.md`;
function dgDecide(tool = 'Bash', textHead = 'feat/mock', api = false): { action: string; reason?: string } {
  currentHook = 'decision-gate';
  const files: Record<string, string> = { '/repo/review-router.config.json': CONFIG, '/repo/b.md': BODY };
  const deps = {
    env: { ...process.env },
    home: '/home/nobody',
    now: () => NOW,
    readFile: (p: string) => files[p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')] ?? null,
    git: (_cwd: string, args: string[]) => {
      const a = args.join(' ');
      if (a === 'remote -v') return { status: 0, stdout: REMOTES };
      if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
      if (a === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
      if (a === 'rev-parse feat/mock^{commit}' || a === 'rev-parse main^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
  } as unknown as DgDeps;
  const command = api ? apiTextFor(textHead) : textFor('/repo/b.md').replace('--head feat/mock', `--head ${textHead}`);
  return decide({ session_id: 'cs', tool_name: tool, tool_input: { command }, cwd: ROOT }, deps) as { action: string; reason?: string };
}

/** pre-pr-gate: the stamp belongs to feat/mock at HEAD and to the body file BODY_PATH. A hook that reads the text checks feat/zzz (another commit) and refuses. */
function pgRun(tool = 'Bash', opts: { env?: Record<string, string>; stampAt?: number; noStamp?: boolean; textHead?: string } = {}): { verdict: string; reason: string } {
  currentHook = 'pre-pr-gate';
  const stamp = opts.noStamp ? null : JSON.stringify({ head: HEAD, branch: 'feat/mock', at: new Date(opts.stampAt ?? NOW - 3_600_000).toISOString(), body_sha256: createHash('sha256').update(BODY).digest('hex'), results: [] });
  const stampPath = `${ROOT}/.claude/cache/pre-pr/stamp.json`;
  const norm = (p: string) => p.replace(/\\/g, '/');
  const deps = {
    git: (cwd: string, args: string[]) => {
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: CONFIG };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'feat/mock\n' };
      if (key === 'rev-parse feat/mock^{commit}' || key === 'rev-parse main^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      // Any other branch (feat/zzz, named only in the text) is another commit: a hook that reads the text finds a head the stamp does not name.
      // A head that is a shell variable resolves to nothing.
      if (args[1]?.includes('$H')) return { status: 1, stdout: '' };
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${'b'.repeat(40)}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => {
      const n = norm(p);
      if (n === BODY_ARG) return BODY;
      if (n.endsWith(`${ROOT}/review-router.config.json`)) return CONFIG;
      if (n === stampPath) return stamp;
      return null;
    },
    now: () => NOW,
    env: opts.env ?? {},
    decisionRead: () => null,
    decisionUse: () => ({ ok: true }),
  } as unknown as PgDeps;
  const out = JSON.parse(handle(JSON.stringify({ tool_name: tool, session_id: 'cs-pg', tool_input: { command: textFor(BODY_ARG).replace('--head feat/mock', `--head ${opts.textHead ?? 'feat/mock'}`) }, cwd: ROOT }), deps) || '{}');
  return { verdict: out.hookSpecificOutput?.permissionDecision ?? 'allow', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
}

describe('CS: both hooks take the create from the shared reader', () => {
  it('CS1: decision-gate uses the head the reader returns (feat/mock), not the text (feat/zzz)', () => {
    // Breaks when: decision-gate reads --head from the command text itself (it would ask git for feat/zzz and refuse: head-unresolved).
    tap('feat/mock');
    answer = [readEntry('feat/mock')];
    expect(dgDecide().action, 'control: the reader agrees with the text').toBe('allow');
    answer = [readEntry('feat/other')];
    expect(dgDecide().action, 'the reader names another head').toBe('deny');
    expect(calls.filter((c) => c.hook === 'decision-gate').length, 'decision-gate must call readCreates').toBeGreaterThan(0);
  });

  it('CS2: pre-pr-gate uses the head and the body path the reader returns, not the text', () => {
    // Breaks when: pre-pr-gate reads the head from the text and checks the stamp of feat/zzz, or takes the body path from its own parser.
    answer = [readEntry('feat/mock')];
    const ok = pgRun();
    expect(ok.verdict, ok.reason).toBe('allow');
    answer = [readEntry('feat/zzz')];
    const bad = pgRun();
    expect(bad.verdict, 'the reader names another head than the text').toBe('deny');
    expect(bad.reason).toMatch(/the stamp is for commit/);
    answer = [readEntry('feat/mock', '/work/other-body.md')];
    expect(pgRun().verdict, 'the reader names another body file than the text').toBe('deny');
    expect(calls.filter((c) => c.hook === 'pre-pr-gate').length, 'pre-pr-gate must call readCreates').toBeGreaterThan(0);
  });

  it('CS3: an unread entry is refused by decision-gate with the field and the cause of the reader', () => {
    // Breaks when: decision-gate falls back to its own reader for a create the shared reader calls unread, or prints a fixed text with no field.
    answer = [unreadEntry];
    tap('feat/mock');
    // narrow design: the text is the gh api form (a standalone gh pr create text goes to the old tap path, see CS3b).
    const d = dgDecide('Bash', 'feat/mock', true);
    expect(d.action).toBe('deny');
    expect(d.reason ?? '').toMatch(DENY_TEXT);
    expect(d.reason ?? '').toMatch(PLAIN);
  });

  it('CS3b (narrow design): a standalone gh pr create text with an unread entry still goes to decision-gate\'s old tap path', () => {
    // Breaks when: decision-gate refuses the one standalone gh pr create text by the reader (pre-pr-gate refuses it; decision-gate keeps its own tap judgement of it).
    answer = [unreadEntry];
    tap('feat/mock');
    expect(dgDecide().action, 'the tap for feat/mock holds').toBe('allow');
    const noTap = dgDecide('Bash', 'feat/zzz');
    expect(noTap.action, 'no tap for the head the text names').toBe('deny');
  });

  it('CS4: an unread entry is refused by pre-pr-gate with the field and the cause of the reader', () => {
    // Breaks when: pre-pr-gate falls back to its own reader for a create the shared reader calls unread, or prints a fixed text with no field.
    answer = [unreadEntry];
    const r = pgRun();
    expect(r.verdict).toBe('deny');
    expect(r.reason).toMatch(DENY_TEXT);
    expect(r.reason).toMatch(PLAIN);
  });

  it('CS5: the real tool name reaches the reader from EACH hook', () => {
    // Breaks when: a hook passes a boolean or a fixed shell name, so cmd.exe under Desktop Commander is read as bash.
    answer = [readEntry('feat/mock')];
    tap('feat/mock');
    dgDecide(DC);
    const dg = calls.filter((c) => c.hook === 'decision-gate');
    calls.length = 0;
    pgRun(DC);
    const pg = calls.filter((c) => c.hook === 'pre-pr-gate');
    expect(dg.length, 'decision-gate called the reader').toBeGreaterThan(0);
    expect(pg.length, 'pre-pr-gate called the reader').toBeGreaterThan(0);
    expect(new Set([...dg, ...pg].map((c) => c.tool))).toEqual(new Set([DC]));
  });

  it('CS6: a read entry plus an unread entry is refused by both hooks', () => {
    // Breaks when: a hook looks at entries[0] only (the first entry is fine, the second hides the problem).
    answer = [readEntry('feat/mock'), unreadEntry];
    tap('feat/mock');
    const d = dgDecide('Bash', 'feat/mock', true); // narrow design: gh api text, so decision-gate does not leave the unread entry to the old tap path
    const p = pgRun();
    expect(d.action).toBe('deny');
    expect(p.verdict).toBe('deny');
    // The deny must come from the reader's unread entry (its field and cause), not from another reason: the text names feat/zzz, which no stub answer resolves.
    expect(d.reason ?? '').toMatch(DENY_TEXT);
    expect(p.reason).toMatch(DENY_TEXT);
    expect(calls.filter((c) => c.hook === 'decision-gate').length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.hook === 'pre-pr-gate').length).toBeGreaterThan(0);
  });

  it('CS7: two read entries: pre-pr-gate refuses them (one create per command), decision-gate wants the tap of each head', () => {
    // Breaks when: pre-pr-gate allows a chain (one cli-skip spend pays for two creates), or decision-gate checks only the first head.
    answer = [readEntry('feat/mock'), readEntry('feat/mock')];
    tap('feat/mock');
    expect(dgDecide().action, 'each head holds its tap').toBe('allow');
    const p = pgRun();
    expect(p.verdict).toBe('deny');
    expect(p.reason).toMatch(/more than one create/);
    expect(p.reason).toMatch(PLAIN);
    answer = [readEntry('feat/mock'), readEntry('feat/other')];
    expect(dgDecide().action, 'the second head holds no tap').toBe('deny');
  });

  it('CS8: SKIP_PRE_PR_GATE lifts a stamp deny of pre-pr-gate and never an unread deny', () => {
    // Breaks when: the override check runs before the unread check (aegis 11), or the override stops lifting the stamp deny.
    answer = [readEntry('feat/mock')];
    expect(pgRun('Bash', { noStamp: true }).verdict, 'control: no stamp denies').toBe('deny');
    expect(pgRun('Bash', { noStamp: true, env: { SKIP_PRE_PR_GATE: '1' } }).verdict, 'the override lifts the stamp deny').toBe('allow');
    answer = [unreadEntry];
    expect(pgRun('Bash', { env: { SKIP_PRE_PR_GATE: '1' } }).verdict, 'the override never lifts an unread deny').toBe('deny');
  });

  it('CS9: the text holds a create and the reader finds no entry: both hooks refuse with field command', () => {
    // Breaks when: a hook treats "no entry" as "not a create" (aegis 8: `echo gh pr create ... | bash`, a quote-split create word).
    answer = [];
    tap('feat/mock');
    const d = dgDecide();
    const p = pgRun();
    expect(d.action).toBe('deny');
    expect(p.verdict).toBe('deny');
    expect(d.reason ?? '').toMatch(/could not read the create's command/);
    expect(p.reason).toMatch(/could not read the create's command/);
  });

  it('CS11 (seat ruling B1): head main is not gated only when both readings say main with no owner and no other repo', () => {
    // Breaks when: an owner:main or another repo's main is treated as the own main of the checkout.
    answer = [readEntry('main')];
    expect(dgDecide('Bash', 'main').action, 'the plain own main stays not gated').toBe('allow');
    answer = [{ ...readEntry('main'), owner: 'Rev4nchist' }];
    expect(dgDecide('Bash', 'main').action, 'an owner-qualified main is gated').toBe('deny');
    answer = [{ ...readEntry('main'), repo: 'parcadei/other' }];
    expect(dgDecide('Bash', 'main').action, 'main of another repo is gated').toBe('deny');
  });

  it('CS12 (second look): a git error plus the override never lifts an open the reader does not read as one create', () => {
    // Breaks when: the catch path lets the override pass because the reader found no entry.
    answer = [];
    currentHook = 'pre-pr-gate';
    const deps = { git: () => { throw new Error('boom'); }, readFile: () => null, now: () => NOW, env: { SKIP_PRE_PR_GATE: '1' }, decisionRead: () => null, decisionUse: () => ({ ok: true }) } as unknown as PgDeps;
    const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'cs-pg', tool_input: { command: textFor(BODY_ARG) }, cwd: ROOT }), deps) || '{}');
    expect(out.hookSpecificOutput?.permissionDecision).toBe('deny');
  });

  it('CS13 (second look): a create with no draft flag is judged by the stamp of the reader head before the soft draft rule', () => {
    // Breaks when: the soft non-draft rule returns first, so warn mode allows a head with no stamp.
    answer = [{ ...readEntry('feat/zzz'), draft: false }];
    const r = pgRun();
    expect(r.verdict).toBe('deny');
    expect(r.reason).toMatch(/the stamp is for commit/);
  });

  it('CS14 (seat ruling N14): where the old rule denies and the reader says unread, both hooks keep the deny and print the reader text', () => {
    // Breaks when: a hook prints its old text, which sends the builder to a paid CLI run that cannot fix the command.
    answer = [unreadEntry];
    const p = pgRun('Bash', { textHead: '"$H"' });
    const d = dgDecide('Bash', '"$H"', true); // narrow design: gh api text (a standalone gh pr create keeps the old decision-gate text)
    for (const [name, verdict, reason] of [['pre-pr-gate', p.verdict, p.reason], ['decision-gate', d.action, d.reason ?? '']]) {
      expect(verdict, name).toBe('deny');
      expect(reason, name).toMatch(DENY_TEXT);
      expect(reason, name).not.toMatch(/pre-pr\.mjs --body/);
    }
  });

  it('CS10: head main named by the reader while the text names another head is gated (tap check), and pre-pr-gate still wants the stamp', () => {
    // Breaks when: a hook returns ALLOW for the branch main before the tap and stamp checks (counsel T3, aegis 2).
    answer = [readEntry('main')];
    // The old rules allow the text (tap of feat/mock); the reader names main, which has no tap.
    tap('feat/mock');
    const d = dgDecide();
    const p = pgRun('Bash', { noStamp: true });
    expect(d.action, 'decision-gate: no open-pr tap for main').toBe('deny');
    expect(d.reason ?? '', 'decision-gate names the open-pr decision for main').toMatch(/open-pr/);
    expect(d.reason ?? '').toMatch(/\bmain\b/);
    expect(p.verdict, 'pre-pr-gate: no stamp').toBe('deny');
    expect(p.reason, 'pre-pr-gate names the stamp').toMatch(/stamp/i);
    expect(calls.filter((c) => c.hook === 'decision-gate').length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.hook === 'pre-pr-gate').length).toBeGreaterThan(0);
  });
});

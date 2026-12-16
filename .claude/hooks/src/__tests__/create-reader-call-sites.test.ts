/**
 * Card stamp-check-in-decision-gate, RED row 3: call-site parity with a mutation check (counsel 0915 T6).
 * A parity test inside one hook that uses one reader agrees by construction. This one replaces the reader with a stub and proves BOTH hooks take
 * the head and the unread cause from it: it fails when either hook goes back to reading the command text itself.
 *
 *   CS1 decision-gate takes the head from readCreates, not from the text of the command.
 *   CS2 pre-pr-gate takes the head from readCreates, not from the text of the command.
 *   CS3 an unread entry is refused by decision-gate, and the deny text carries the field and the cause of the reader.
 *   CS4 an unread entry is refused by pre-pr-gate, and the deny text carries the field and the cause of the reader.
 *   CS5 the real tool name reaches the reader (T5: a boolean pwsh flag hides cmd.exe under Desktop Commander).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { command: string; tool: string }[] = [];
let answer: unknown[] = [];
vi.mock('../shared/create-reader.js', () => ({
  readCreates: (command: string, tool: string) => { calls.push({ command, tool }); return answer; },
}));

import { decide, type Deps as DgDeps } from '../decision-gate.js';
import { handle, type Deps as PgDeps } from '../pre-pr-gate.js';
import * as store from '../shared/decisions-store.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2026-12-16T15:00:00Z');
const BODY = 'default body\n';
const BODY_SHA = createHash('sha256').update(BODY).digest('hex');
const OPEN_LABEL = 'Open draft PR (Recommended)';
const ROOT = '/repo';
const REMOTES = `fork\thttps://github.com/${REPO}.git (fetch)\nfork\thttps://github.com/${REPO}.git (push)\n`;
const BODY_PATH = resolve('/work/default-body.md');
const readEntry = (head: string) => ({ verdict: 'read', head, owner: '', repo: '', base: '', bodyPath: '/repo/b.md', bodySource: 'file', shell: 'bash' });
const unreadEntry = { verdict: 'unread', field: 'head', cause: 'the head comes from a variable the hook cannot expand' };
// The text names feat/zzz. Only the stub knows the real answer.
const TEXT = 'gh pr create --draft --head feat/zzz --body-file /repo/b.md';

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

/** decision-gate: only feat/mock resolves to a commit. A hook that reads the text asks for feat/zzz and fails. */
function dgDecide(tool = 'Bash'): { action: string; reason?: string } {
  const files: Record<string, string> = { '/repo/review-router.config.json': JSON.stringify({ decisions: { enforce: true } }), '/repo/b.md': BODY };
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
      if (a === 'rev-parse feat/mock^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
  } as unknown as DgDeps;
  return decide({ session_id: 'cs', tool_name: tool, tool_input: { command: TEXT }, cwd: ROOT }, deps) as { action: string; reason?: string };
}

/** pre-pr-gate: the stamp belongs to feat/mock. A hook that reads the text checks feat/zzz against it and refuses. */
function pgRun(tool = 'Bash'): { verdict: string; reason: string } {
  const stamp = JSON.stringify({ head: HEAD, branch: 'feat/mock', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: createHash('sha256').update(BODY).digest('hex'), results: [] });
  const deps = {
    git: (cwd: string, args: string[]) => {
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: stamp };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'feat/mock\n' };
      if (key === 'rev-parse feat/mock^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      // Any other branch (feat/zzz, named only in the text) is another commit: a hook that reads the text finds a head the stamp does not name.
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${'b'.repeat(40)}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => (p === BODY_PATH ? BODY : p.replace(/\\/g, '/').endsWith(`${ROOT}/review-router.config.json`) ? JSON.stringify({ decisions: { enforce: true } }) : stamp),
    now: () => NOW,
    env: {},
    decisionRead: () => null,
    decisionUse: () => ({ ok: true }),
  } as unknown as PgDeps;
  const out = JSON.parse(handle(JSON.stringify({ tool_name: tool, session_id: 'cs-pg', tool_input: { command: TEXT.replace('/repo/b.md', BODY_PATH.replace(/\\/g, '/')) }, cwd: ROOT }), deps) || '{}');
  return { verdict: out.hookSpecificOutput?.permissionDecision ?? 'allow', reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
}

describe('CS: both hooks take the create from the shared reader', () => {
  it('CS1: decision-gate uses the head the reader returns (feat/mock), not the text (feat/zzz)', () => {
    // Breaks when: decision-gate reads --head from the command text itself (it would ask git for feat/zzz and refuse: head-unresolved).
    answer = [readEntry('feat/mock')];
    tap('feat/mock');
    expect(dgDecide().action).toBe('allow');
    expect(calls.length, 'decision-gate must call readCreates').toBeGreaterThan(0);
  });

  it('CS2: pre-pr-gate uses the head the reader returns (feat/mock), not the text (feat/zzz)', () => {
    // Breaks when: pre-pr-gate reads the head from the text (createFactsOf or the hand reader) and checks the stamp of feat/zzz.
    answer = [readEntry('feat/mock')];
    const r = pgRun();
    expect(r.verdict, r.reason).toBe('allow');
    expect(calls.length, 'pre-pr-gate must call readCreates').toBeGreaterThan(0);
  });

  it('CS3: an unread entry is refused by decision-gate with the field and the cause of the reader', () => {
    // Breaks when: decision-gate falls back to its own reader for a create the shared reader calls unread, or prints a fixed text with no field.
    answer = [unreadEntry];
    tap('feat/mock');
    const d = dgDecide();
    expect(d.action).toBe('deny');
    expect(d.reason ?? '').toContain(unreadEntry.cause);
    expect(d.reason ?? '').toMatch(/\bhead\b/);
    expect(d.reason ?? '').toMatch(/gh pr create --draft --head <branch> --body-file <file>/);
  });

  it('CS4: an unread entry is refused by pre-pr-gate with the field and the cause of the reader', () => {
    // Breaks when: pre-pr-gate falls back to its own reader for a create the shared reader calls unread, or prints a fixed text with no field.
    answer = [unreadEntry];
    const r = pgRun();
    expect(r.verdict).toBe('deny');
    expect(r.reason).toContain(unreadEntry.cause);
    expect(r.reason).toMatch(/gh pr create --draft --head <branch> --body-file <file>/);
  });

  it('CS5: the real tool name reaches the reader from both hooks', () => {
    // Breaks when: a hook passes a boolean or a fixed shell name, so cmd.exe under Desktop Commander is read as bash.
    const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
    answer = [readEntry('feat/mock')];
    tap('feat/mock');
    dgDecide(DC);
    pgRun(DC);
    expect(new Set(calls.map((c) => c.tool))).toEqual(new Set([DC]));
  });
});

void BODY_SHA;

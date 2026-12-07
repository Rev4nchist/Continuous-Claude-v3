/**
 * Card hooks-tsc-worktree-store: a linked worktree has no node_modules of its own. Its typescript sits in the shared store
 * <primary>/.claude/worktrees/node_modules (scripts/worktree/shared-deps.mjs). When the project dir is the worktree root,
 * the upward walk stops there, so the hook said "no typescript compiler found" and skipped every TS edit check.
 *
 * Ways the resolver can fail, one test each:
 *   1. the store is the only compiler and it is not found (the bug);
 *   2. the store beats a compiler the worktree installed itself;
 *   3. the store is used as a fallback when CCV3_TSC names a compiler that is not there;
 *   4. the resolver reads a node_modules above the project root that is not the shared store.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { resolveTscCommand } from '../post-edit-diagnostics.js';

/** Make <dir>/node_modules/typescript/bin/tsc and return its path. */
function seedTsc(dir: string): string {
  const bin = join(dir, 'node_modules', 'typescript', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'tsc'), '#!/usr/bin/env node\n');
  return join(bin, 'tsc');
}

describe('post-edit-diagnostics: the shared worktree store', () => {
  let tmp: string;
  let worktree: string;
  let tsconfigDir: string;
  let override: string | undefined;

  beforeEach(() => {
    // An override cuts the search to one candidate, so these rows would prove nothing with it set.
    override = process.env.CCV3_TSC;
    delete process.env.CCV3_TSC;
    tmp = mkdtempSync(join(tmpdir(), 'ped-store-'));
    worktree = join(tmp, '.claude', 'worktrees', 'wt1');
    tsconfigDir = join(worktree, '.claude', 'hooks');
    mkdirSync(tsconfigDir, { recursive: true });
  });

  afterEach(() => {
    if (override !== undefined) process.env.CCV3_TSC = override;
    rmSync(tmp, { recursive: true, force: true });
  });

  it('finds the compiler in <primary>/.claude/worktrees/node_modules when the project dir is the worktree', () => {
    const store = seedTsc(join(tmp, '.claude', 'worktrees'));

    expect(resolveTscCommand(tsconfigDir, worktree)?.args[0]).toBe(store);
  });

  it('keeps the compiler the worktree installed itself ahead of the store', () => {
    seedTsc(join(tmp, '.claude', 'worktrees'));
    const own = seedTsc(tsconfigDir);

    expect(resolveTscCommand(tsconfigDir, worktree)?.args[0]).toBe(own);
  });

  it('never falls back to the store when CCV3_TSC names a compiler that is not there', () => {
    seedTsc(join(tmp, '.claude', 'worktrees'));
    process.env.CCV3_TSC = join(tmp, 'missing', 'tsc');
    try {
      expect(resolveTscCommand(tsconfigDir, worktree)).toBeNull();
    } finally {
      delete process.env.CCV3_TSC;
    }
  });

  it('does not read a node_modules above a project root that is not in .claude/worktrees', () => {
    const project = join(tmp, 'plain', 'project');
    mkdirSync(project, { recursive: true });
    seedTsc(join(tmp, 'plain'));

    expect(resolveTscCommand(project, project)).toBeNull();
  });
});

/**
 * The git spawn seam of the real-git decision-gate tests, with a wider limit (card decision-gate-git-read-cache, re-scoped to the test
 * fixtures; Dave's tap 2026-11-29 "Yes, widen it in tests"). The gate gives every git read 2000 ms (GIT_TIMEOUT_MS). A test that runs the real
 * Deps against real git makes 186 to 221 such reads per file, and on a stalled machine one of them passes 2 s: the row then fails with
 * "spawnSync git ETIMEDOUT" although the gate is right. This wrapper widens the limit of the REAL child only. The gate still asks for 2000 ms
 * (P1 in wide-git-spawn.test.ts pins it), and the hook source is not touched.
 */
import { spawnSync } from 'node:child_process';

export const WIDE_GIT_TIMEOUT_MS = 15_000;

type Opts = { cwd?: string; encoding: 'utf8'; timeout?: number; windowsHide?: boolean; maxBuffer?: number };
type Res = { status: number | null; stdout?: string | null; error?: Error };
export type GitSpawn = (cmd: string, args: string[], opts: Opts) => Res;

const realGit: GitSpawn = (_cmd, args, opts) => spawnSync('git', args, opts);

/** `base` (default: the real git) with each read's limit raised to at least WIDE_GIT_TIMEOUT_MS. A read with no limit keeps none. */
export function wideGitSpawn(base: GitSpawn = realGit): GitSpawn {
  return (cmd, args, opts) => base(cmd, args, opts.timeout === undefined ? opts : { ...opts, timeout: Math.max(opts.timeout, WIDE_GIT_TIMEOUT_MS) });
}

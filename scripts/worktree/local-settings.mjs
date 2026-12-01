#!/usr/bin/env node
/**
 * local-settings.mjs: deny the Vercel connector in a CCv3 checkout through .claude/settings.local.json.
 *
 * Why: a bare server name in permissions.deny removes the server's tool names from the model context. Measured
 * 2026-12-01 (card compact-reload-trim): 287 Vercel names to 0, about 6.9K tokens off every fresh context.
 * A project settings file reaches only the folder that holds it. A worktree has no settings file, so each
 * worktree needs its own. `.githooks/post-checkout` calls this script after `git worktree add`.
 *
 * Usage: node scripts/worktree/local-settings.mjs --apply | --check [--dir <folder>] [--all-worktrees]
 *   --apply          add the deny to <folder>/.claude/settings.local.json. Keeps every other key. A second run changes nothing.
 *                    A file that exists is copied to settings.local.json.bak-<time> before it changes.
 *   --check          exit 0 when the deny is there, 1 when it is not. Writes nothing.
 *   --dir <folder>   the checkout to act on. Default: the current folder.
 *   --all-worktrees  act on every folder `git worktree list` names, the primary checkout included.
 * Exit: 0 done or present, 1 --check found it missing, 2 a file is not valid JSON or has a bad shape (left untouched), or bad usage.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const DENY = 'mcp__claude_ai_Vercel';

/** Read the settings file. Returns { file, data, exists }. Throws an Error with .code 'BAD' when it cannot be trusted. */
export function readSettings(dir) {
  const file = join(dir, '.claude', 'settings.local.json');
  if (!existsSync(file)) return { file, data: {}, exists: false };
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (err) {
    throw Object.assign(new Error(`${file} is not valid JSON: ${err.message}`), { code: 'BAD' });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error(`${file} is not a JSON object`), { code: 'BAD' });
  if (data.permissions !== undefined && (typeof data.permissions !== 'object' || data.permissions === null || Array.isArray(data.permissions))) {
    throw Object.assign(new Error(`${file}: permissions is not an object`), { code: 'BAD' });
  }
  const deny = data.permissions?.deny;
  if (deny !== undefined && !Array.isArray(deny)) throw Object.assign(new Error(`${file}: permissions.deny is not a list`), { code: 'BAD' });
  return { file, data, exists: true };
}

export function hasDeny(dir) {
  return (readSettings(dir).data.permissions?.deny ?? []).includes(DENY);
}

/** Add the deny. Returns 'present' or 'written'. */
export function applyDeny(dir) {
  const { file, data, exists } = readSettings(dir);
  const deny = data.permissions?.deny ?? [];
  if (deny.includes(DENY)) return 'present';
  const next = { ...data, permissions: { ...(data.permissions ?? {}), deny: [...deny, DENY] } };
  mkdirSync(dirname(file), { recursive: true });
  if (exists) copyFileSync(file, `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
  renameSync(tmp, file);
  return 'written';
}

/**
 * The primary checkout and the folders under <primary>/.claude/worktrees, in that order. A worktree anywhere else
 * (another session's scratch folder) belongs to its owner and is skipped. `git worktree list` names the primary first.
 */
export function worktreeDirs(cwd) {
  const r = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw Object.assign(new Error(`git worktree list failed: ${(r.stderr || '').trim()}`), { code: 'BAD' });
  const all = r.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => resolve(l.slice('worktree '.length)));
  const norm = (p) => p.replace(/\\/g, '/').toLowerCase();
  const primary = all[0];
  const root = `${norm(join(primary, '.claude', 'worktrees'))}/`;
  return all.filter((d, i) => i === 0 || norm(d).startsWith(root)).filter((d) => existsSync(d));
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const di = argv.indexOf('--dir');
  if ((has('--apply') === has('--check')) || (di >= 0 && !argv[di + 1])) {
    console.error('usage: local-settings.mjs --apply | --check [--dir <folder>] [--all-worktrees]');
    return 2;
  }
  const base = resolve(di >= 0 ? argv[di + 1] : process.cwd());
  try {
    const dirs = has('--all-worktrees') ? worktreeDirs(base) : [base];
    let missing = 0;
    for (const d of dirs) {
      if (has('--check')) {
        const ok = hasDeny(d);
        console.log(`${ok ? 'present' : 'MISSING'} ${d}`);
        if (!ok) missing += 1;
      } else {
        console.log(`${applyDeny(d)} ${d}`);
      }
    }
    return missing ? 1 : 0;
  } catch (err) {
    console.error(err.message);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}

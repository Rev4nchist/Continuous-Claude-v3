/**
 * AGENTS.md is the charter of the T3 seat. A command it tells the seat to run must pass the guard the seat runs under,
 * so this file feeds each one to the built t3-advisory-guard. A change to the charter or to the guard alone turns it red.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHARTER = join(HERE, '..', '..', '..', '..', 'AGENTS.md');

/** What a seat puts in each placeholder. An unknown placeholder stays, and the guard refuses its angle brackets. */
const VALUES: Record<string, string> = {
  'premortem|redteam|plan': 'redteam',
  kind: 'redteam',
  name: 'brief',
  path: '.claudedocs/adversarial/brief.md',
  sha: 'abcdef1234567',
};

// A line that says "never run" lists what the seat must not run.
const commands = readFileSync(CHARTER, 'utf8')
  .split(/\r?\n/)
  .filter((line) => !/never run/i.test(line))
  .flatMap((line) => [...line.matchAll(/`((?:git|node) [^`]+)`/g)].map((m) => m[1]))
  .map((command) => command.replace(/<([^<>]+)>/g, (whole, key: string) => VALUES[key] ?? whole));

describe('every command in AGENTS.md passes the built guard', () => {
  // Without this, a charter that lost its commands would pass with nothing checked.
  it('reads the board, git and send commands', () => {
    expect(commands.some((c) => c.includes('lane.mjs board'))).toBe(true);
    expect(commands.some((c) => c.startsWith('git '))).toBe(true);
    expect(commands.some((c) => c.includes('t3-to-seat.mjs --kind'))).toBe(true);
  });

  it.each(commands)('%s', (command) => {
    // The guard reads its checkout from the home folder, and a send needs its brief to exist there (round 3: no summary file).
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), 't3c-')));
    const checkout = join(home, 'continuous-claude');
    const carriers = join(checkout, '.claudedocs', 'adversarial');
    mkdirSync(carriers, { recursive: true });
    // The send row binds --kind to the Kind line of the brief header, so the fixture brief holds one (seat ruling 2026-12-15 18:07).
    writeFileSync(join(carriers, 'brief.md'), 'Kind: redteam\nDave-Reviewed: pending\n\nx\n');
    const res = spawnSync(process.execPath, [join(HERE, '..', '..', 'dist', 't3-advisory-guard.mjs')], {
      input: JSON.stringify({ tool_name: 'PowerShell', tool_input: { command }, cwd: checkout, session_id: 'sess-0001-aaaa' }),
      encoding: 'utf8',
      timeout: 20_000,
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    rmSync(home, { recursive: true, force: true });
    expect(res.stdout.trim()).toBe('{}');
  }, 30_000);
});

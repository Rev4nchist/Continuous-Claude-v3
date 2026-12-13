/**
 * Card reaper-apply-guard (P1, band HIGH; plan .claudedocs/coordination/cleanup/2026-12-09-auto-cleanup-proposal.md section 4, card 3).
 *
 * The worktree reaper (scripts/worktree/reap-worktrees.mjs) is a dry run unless it gets `--apply`. The hourly task CCv3-Worktree-Reaper adds
 * `--apply` itself when ~/.claude/state/reaper/MODE says "apply". A model must not remove worktrees: a model-run `reap-worktrees.mjs --apply`, or a
 * model-run start of that task, asks (interactive) or denies (unattended). The hook turns any verdict into ask or deny by its own unattended rule;
 * this file pins what the classifier says, and the built-hook proof (ask and deny, stdout JSON) is saved under .claudedocs/e2e-reaper-apply-guard/.
 *
 * WHERE: SEGMENT_PATTERNS, not DESTRUCTIVE_PATTERNS. The task name and the script path are normally QUOTED (`schtasks /run /tn "CCv3-Worktree-Reaper"`,
 * `node "scripts\worktree\reap-worktrees.mjs" --apply`), and the top-level table reads text with the quotes blanked, so a row there cannot see them.
 * The segment table keeps quotes and anchors at a command position, so a message or a grep that only NAMES the words never matches.
 *
 * Add-only: the allow rows below (the dry run, a query, another task, a message that names the words) never ask, and the asks of every other row stay.
 * Named gaps (not covered, see the PR body): the MODE file set to apply by a model; `node -e` or a script that spawns the reaper; a path built at run time;
 * `Get-ScheduledTask -TaskName CCv3-Worktree-Reaper | Start-ScheduledTask` (the name and the verb stand in two pipeline segments).
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const ask = (command: string, tool = 'Bash'): boolean => classifyDestructive(command, 0, tool) !== null;
const R = 'scripts/worktree/reap-worktrees.mjs';

describe('RA1: reap-worktrees.mjs --apply asks, in every spelling a model writes', () => {
  const ASK = [
    `node ${R} --apply`,
    'node scripts\\worktree\\reap-worktrees.mjs --apply',
    `node "${R}" --apply`,
    "node 'C:\\Users\\dkhay\\continuous-claude\\scripts\\worktree\\reap-worktrees.mjs' --apply",
    'node C:/Users/dkhay/continuous-claude/scripts/worktree/reap-worktrees.mjs --root C:/x --apply',
    'node reap-worktrees.mjs --json --apply',
    'node reap-worktrees --apply',
    `node.exe ${R} --apply`,
    `node ${R} --home C:/h --lanes-file lanes.json --apply --json`,
    `node ${R} "--apply"`,
    `cd scripts/worktree && node reap-worktrees.mjs --apply`,
    `echo go; node ${R} --apply`,
    `time node ${R} --apply`,
    `nohup node ${R} --apply`,
    `FOO=1 node ${R} --apply`,
    `bash -c "node ${R} --apply"`,
    `sh -c 'node ${R} --apply'`,
    `eval "node ${R} --apply"`,
    `echo $(node ${R} --apply)`,
    `true && node ${R} --apply`,
  ];
  for (const cmd of ASK) {
    it(`Bash asks: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd)).toBe(true);
    });
  }
  const ASK_PS = [
    `node ${R} --apply`,
    `& node ${R} --apply`,
    `node "${R}" --apply`,
    `pwsh -NoProfile -Command "node ${R} --apply"`,
    `'node ${R} --apply' | iex`,
    `& { node ${R} --apply }`,
    `$r = node ${R} --apply`,
  ];
  for (const cmd of ASK_PS) {
    it(`PowerShell asks: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd, 'PowerShell')).toBe(true);
    });
  }
});

describe('RA2: schtasks /run of the reaper task asks', () => {
  const ASK = [
    'schtasks /run /tn CCv3-Worktree-Reaper',
    'schtasks /Run /TN "CCv3-Worktree-Reaper"',
    "schtasks /run /tn 'CCv3-Worktree-Reaper'",
    'schtasks.exe /tn "\\CCv3-Worktree-Reaper" /run',
    'schtasks /tn CCv3-Worktree-Reaper /run',
    'schtasks /run /tn ccv3-worktree-reaper',
    'schtasks /run /tn CCv3-Worktree-Reaper /s localhost',
    'cd C:/x && schtasks /run /tn CCv3-Worktree-Reaper',
    'bash -c "schtasks /run /tn CCv3-Worktree-Reaper"',
    'cmd /c "schtasks /run /tn CCv3-Worktree-Reaper"',
    'echo go; schtasks /run /tn "CCv3-Worktree-Reaper"',
  ];
  for (const cmd of ASK) {
    it(`Bash asks: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd)).toBe(true);
    });
    it(`PowerShell asks: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd, 'PowerShell')).toBe(true);
    });
  }
});

describe('RA3: Start-ScheduledTask of the reaper task asks (the PowerShell spelling of the same act)', () => {
  const ASK = [
    'Start-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'Start-ScheduledTask -TaskName "CCv3-Worktree-Reaper"',
    "Start-ScheduledTask -TaskName 'CCv3-Worktree-Reaper'",
    "Start-ScheduledTask 'CCv3-Worktree-Reaper'",
    'Start-ScheduledTask -TaskPath \\ -TaskName CCv3-Worktree-Reaper',
    'Start-ScheduledTask -TaskName CCv3-Worktree-Reaper -TaskPath \\',
    'Start-ScheduledTask -TaskName CCv3-Worktree-Reaper -CimSession $s',
    'start-scheduledtask -taskname ccv3-worktree-reaper',
    '& { Start-ScheduledTask -TaskName CCv3-Worktree-Reaper }',
    'try { Start-ScheduledTask -TaskName CCv3-Worktree-Reaper } catch { }',
    '$t = Start-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'Get-Date; Start-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    "'Start-ScheduledTask -TaskName CCv3-Worktree-Reaper' | iex",
    'pwsh -Command "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"',
  ];
  for (const cmd of ASK) {
    it(`PowerShell asks: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd, 'PowerShell')).toBe(true);
    });
  }
  it('Bash asks a pwsh wrapper', () => {
    expect(ask('pwsh -c "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"')).toBe(true);
    expect(ask('powershell -Command "Start-ScheduledTask -TaskName \'CCv3-Worktree-Reaper\'"')).toBe(true);
  });
});

describe('RA4: what must stay allowed (the card changes no other ask)', () => {
  const ALLOW = [
    // the dry run and the read-only options of the reaper
    `node ${R}`,
    `node ${R} --json`,
    `node ${R} --help`,
    `node ${R} --root C:/x --home C:/h --lanes-file lanes.json --json`,
    `node "${R}"`,
    // its tests and its sibling script
    'node --test scripts/worktree/reap-worktrees.e2e.test.mjs',
    'node scripts/worktree/orphans.mjs',
    'node scripts/worktree/orphans.mjs --apply',
    'node scripts/other.mjs --apply',
    // the task: a query, an end, another task
    'schtasks /query /tn CCv3-Worktree-Reaper',
    'schtasks /query /tn "CCv3-Worktree-Reaper" /v',
    'schtasks /run /tn SomeOtherTask',
    'schtasks /run /tn "CCv3-Lane-Snapshot"',
    'schtasks /end /tn CCv3-Worktree-Reaper',
    // text that only names the words
    `git commit -m "docs: ${R} --apply removes folders"`,
    "echo 'run: schtasks /run /tn CCv3-Worktree-Reaper'",
    'echo "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"',
    `grep -n -- --apply ${R}`,
    `cat ${R}`,
    `git log --oneline -- ${R}`,
    `git diff main -- ${R}`,
    `ls scripts/worktree/reap-worktrees.mjs`,
    'rg CCv3-Worktree-Reaper docs',
  ];
  for (const cmd of ALLOW) {
    it(`Bash allows: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd)).toBe(false);
    });
  }
  const ALLOW_PS = [
    `node ${R} --json`,
    'Get-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'Get-ScheduledTaskInfo -TaskName CCv3-Worktree-Reaper',
    'Start-ScheduledTask -TaskName CCv3-Lane-Snapshot',
    "Start-ScheduledTask -TaskName 'SomeOtherTask'",
    'Stop-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'Disable-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    `Get-Content ${R}`,
    `Select-String -Path ${R} -Pattern '--apply'`,
    'Write-Output "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"',
    `git commit -m 'reap-worktrees.mjs --apply'`,
  ];
  for (const cmd of ALLOW_PS) {
    it(`PowerShell allows: ${cmd.slice(0, 70)}`, () => {
      expect(ask(cmd, 'PowerShell')).toBe(false);
    });
  }
});

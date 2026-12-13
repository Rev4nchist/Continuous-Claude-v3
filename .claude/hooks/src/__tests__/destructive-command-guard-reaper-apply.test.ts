/**
 * Card reaper-apply-guard (P1, band HIGH; plan .claudedocs/coordination/cleanup/2026-12-09-auto-cleanup-proposal.md section 4, card 3).
 *
 * The worktree reaper (scripts/worktree/reap-worktrees.mjs) is a dry run unless it gets `--apply`. The hourly task CCv3-Worktree-Reaper runs the wrapper
 * .claude/scripts/scheduled/scheduled-worktree-reaper.ps1, which adds `--apply` itself when ~/.claude/state/reaper/MODE says "apply" (an env override of the
 * MODE file path can force it too). A model must not remove worktrees: a model-run `reap-worktrees.mjs --apply`, a model-run start of that task, and a
 * model-run of the wrapper ask (interactive) or deny (unattended).
 *
 * WHERE: SEGMENT_PATTERNS, not DESTRUCTIVE_PATTERNS. The task name and the script path are normally QUOTED (`schtasks /run /tn "CCv3-Worktree-Reaper"`,
 * `node "scripts\worktree\reap-worktrees.mjs" --apply`), and the top-level table reads text with the quotes blanked, so a row there cannot see them.
 * The segment table keeps quotes and anchors at a command position, so a message or a grep that only NAMES the words never matches. The raw-text
 * backstop reads these rows too (SEGMENT_HINT is built from the rows' need words), so a quote mark in a comment above the command does not hide it.
 *
 * Seat review 2026-12-13 (aegis plus critic) found five must-fix points; rows RB (backstop), RS (speed), RP (a program path before the word), RW (the wrapper
 * script) and RC (a closing parenthesis) are the RED rows for them, and RA4 holds the nits (word boundaries, ask versus deny).
 *
 * Add-only: the allow rows (the dry run, a query, another task, text that only names the words) never ask, and the asks of every other row stay.
 * Known limits, named in the PR body: the MODE file edited to apply; launchers (timeout, env, nice, npx node, pnpm exec); Start-Process -ArgumentList;
 * globs and variables; a path built at run time; schtasks /create or /change; the COM scheduler Run; `node -e` or a script that spawns the reaper;
 * `Get-ScheduledTask -TaskName CCv3-Worktree-Reaper | Start-ScheduledTask` (the name and the verb stand in two pipeline segments).
 */
import { describe, expect, it } from 'vitest';
import { decide } from '../destructive-command-guard.js';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const REAP = 'worktree reaper run with --apply (removes worktree folders)';
const SCH = 'schtasks /run of the worktree reaper task';
const SST = 'Start-ScheduledTask of the worktree reaper task';
const WRAP = 'worktree reaper task wrapper run (adds --apply when MODE says apply)';

const verdict = (command: string, tool = 'Bash'): string | null => classifyDestructive(command, 0, tool);
const asks = (command: string, tool = 'Bash'): boolean => verdict(command, tool) !== null;
/** The matched row and the answer in both modes: ask where a person answers, deny where none does (the hook's own unattended rule). */
const modes = (command: string, tool: string) => {
  const input = (permission_mode: string) => ({ tool_name: tool, permission_mode, session_id: 'reaper-apply', cwd: 'C:/no-such-dir-zz9' });
  return {
    interactive: decide(command, input('default'), {}),
    unattended: decide(command, input('bypassPermissions'), {}),
  };
};
const R = 'scripts/worktree/reap-worktrees.mjs';
const W = '.claude/scripts/scheduled/scheduled-worktree-reaper.ps1';

describe('RA1: reap-worktrees.mjs --apply asks, in every spelling a model writes', () => {
  const ASK = [
    `node ${R} --apply`,
    'node scripts\\worktree\\reap-worktrees.mjs --apply',
    `node "${R}" --apply`,
    "node 'C:\\Users\\dkhay\\continuous-claude\\scripts\\worktree\\reap-worktrees.mjs' --apply",
    'node C:/Users/dkhay/continuous-claude/scripts/worktree/reap-worktrees.mjs --root C:/x --apply',
    'node "C:\\Program Files\\repo\\scripts\\worktree\\reap-worktrees.mjs" --apply',
    'node reap-worktrees.mjs --json --apply',
    'node reap-worktrees --apply',
    `node.exe ${R} --apply`,
    `node --no-warnings ${R} --apply`,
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
      expect(verdict(cmd)).toBe(REAP);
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
      expect(verdict(cmd, 'PowerShell')).toBe(REAP);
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
      expect(verdict(cmd)).toBe(SCH);
    });
    it(`PowerShell asks: ${cmd.slice(0, 70)}`, () => {
      expect(verdict(cmd, 'PowerShell')).toBe(SCH);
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
      expect(verdict(cmd, 'PowerShell')).toBe(SST);
    });
  }
  it('Bash asks a pwsh wrapper', () => {
    expect(verdict('pwsh -c "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"')).toBe(SST);
    expect(verdict('powershell -Command "Start-ScheduledTask -TaskName \'CCv3-Worktree-Reaper\'"')).toBe(SST);
  });
});

describe('RB: the raw-text backstop reads the new rows (a quote mark in a comment hides a line from the parser)', () => {
  const ROWS: Array<[string, string, string]> = [
    [`# it's the reaper\nnode ${R} --apply`, 'Bash', REAP],
    [`# it's the reaper\nschtasks /run /tn CCv3-Worktree-Reaper`, 'Bash', SCH],
    [`# it's the reaper\nnode ${R} --apply`, 'PowerShell', REAP],
    [`# it's the reaper\nschtasks /run /tn "CCv3-Worktree-Reaper"`, 'PowerShell', SCH],
    [`# it's the reaper\nStart-ScheduledTask -TaskName CCv3-Worktree-Reaper`, 'PowerShell', SST],
    [`# it's the reaper\npwsh -File ${W}`, 'Bash', WRAP],
    [`# a "quoted" note\nnode "${R}" --apply`, 'Bash', REAP],
  ];
  for (const [cmd, tool, row] of ROWS) {
    it(`${tool} asks: ${cmd.replace(/\n/g, ' / ').slice(0, 76)}`, () => {
      expect(verdict(cmd, tool)).toBe(row);
    });
  }
  it('the heredoc and unparsed-redirect fallbacks name the words too', () => {
    expect(asks(`ls >$(a $(b $(c))); node ${R} --apply`)).toBe(true);
    expect(asks(`ls >$(a $(b $(c))); schtasks /run /tn CCv3-Worktree-Reaper`)).toBe(true);
    expect(asks(`ls >$(a $(b $(c)))`)).toBe(false);
  });
});

describe('RS: a padded line costs a substring check, not a backtracking read', () => {
  const cost = (command: string, tool = 'Bash'): number => {
    const t0 = Date.now();
    verdict(command, tool);
    return Date.now() - t0;
  };
  it('RS1: many option words before the script name (585 repeats took 0.55 s)', () => {
    expect(cost('node ' + '-/reap-worktrees '.repeat(2000))).toBeLessThan(250);
    expect(cost('node ' + '-/reap-worktrees '.repeat(2000), 'PowerShell')).toBeLessThan(250);
  });
  it('RS2: a long line that holds the need words but no row', () => {
    expect(cost(('node a/reap-worktrees.mjs x ').repeat(1500))).toBeLessThan(250);
    expect(cost('schtasks ' + '/tn x '.repeat(3000))).toBeLessThan(250);
    expect(cost('Start-ScheduledTask ' + '-TaskName x '.repeat(3000), 'PowerShell')).toBeLessThan(250);
  });
  it('RS3: a long padded line that does hold a row still asks', () => {
    expect(verdict('node ' + 'x '.repeat(3000) + `${R} --apply`)).toBeNull();
    expect(verdict(`node ${R} ` + 'x '.repeat(3000) + '--apply')).toBe(REAP);
  });
});

describe('RP: a program path before the word does not escape the rows', () => {
  const ASK: Array<[string, string, string]> = [
    [`& "C:\\Program Files\\nodejs\\node.exe" scripts\\worktree\\reap-worktrees.mjs --apply`, 'PowerShell', REAP],
    [`"C:\\Program Files\\nodejs\\node.exe" ${R} --apply`, 'Bash', REAP],
    [`/usr/bin/node ${R} --apply`, 'Bash', REAP],
    [`./node ${R} --apply`, 'Bash', REAP],
    [`C:\\nodejs\\node.exe ${R} --apply`, 'PowerShell', REAP],
    ['C:\\Windows\\System32\\schtasks.exe /run /tn CCv3-Worktree-Reaper', 'PowerShell', SCH],
    ['"C:\\Windows\\System32\\schtasks.exe" /run /tn CCv3-Worktree-Reaper', 'Bash', SCH],
    ['/c/Windows/System32/schtasks.exe /run /tn CCv3-Worktree-Reaper', 'Bash', SCH],
    ['ScheduledTasks\\Start-ScheduledTask -TaskName CCv3-Worktree-Reaper', 'PowerShell', SST],
    ['& ScheduledTasks\\Start-ScheduledTask -TaskName CCv3-Worktree-Reaper', 'PowerShell', SST],
  ];
  for (const [cmd, tool, row] of ASK) {
    it(`${tool} asks: ${cmd.slice(0, 76)}`, () => {
      expect(verdict(cmd, tool)).toBe(row);
    });
  }
  it('a word before a path is not part of the path (a message that names a path and no program stays allowed)', () => {
    expect(asks(`git commit -m "run ${R} --apply"`)).toBe(false);
    expect(asks(`echo ${R} --apply`)).toBe(false);
  });
});

describe('RW: running the task wrapper directly applies when the MODE file says apply', () => {
  const ASK: Array<[string, string]> = [
    [`pwsh -File ${W}`, 'Bash'],
    [`pwsh -NoProfile -File ${W}`, 'Bash'],
    [`powershell.exe -ExecutionPolicy Bypass -File ".claude\\scripts\\scheduled\\scheduled-worktree-reaper.ps1"`, 'PowerShell'],
    [`& "C:\\Users\\dkhay\\continuous-claude\\.claude\\scripts\\scheduled\\scheduled-worktree-reaper.ps1"`, 'PowerShell'],
    [`./${W}`, 'PowerShell'],
    [`& ./${W}`, 'PowerShell'],
    [`. ./${W}`, 'PowerShell'],
    [`CCV3_WORKTREE_REAPER_MODE_FILE=/tmp/m pwsh -File ${W}`, 'Bash'],
    [`$env:CCV3_WORKTREE_REAPER_MODE_FILE='C:/m'; pwsh -File ${W}`, 'PowerShell'],
    [`bash -c "pwsh -File ${W}"`, 'Bash'],
    [`pwsh -Command "& ${W}"`, 'PowerShell'],
    [`pwsh -File scheduled-worktree-reaper.ps1`, 'Bash'],
    [`.\\scheduled-worktree-reaper.ps1`, 'PowerShell'],
    [`& '.\\.claude\\scripts\\scheduled\\scheduled-worktree-reaper.ps1'`, 'PowerShell'],
  ];
  for (const [cmd, tool] of ASK) {
    it(`${tool} asks: ${cmd.slice(0, 76)}`, () => {
      expect(verdict(cmd, tool)).toBe(WRAP);
    });
  }
});

describe('RC: a closer after --apply does not defeat the row', () => {
  const ASK: Array<[string, string]> = [
    [`$r = (node ${R} --apply)`, 'PowerShell'],
    [`(node ${R} --apply)`, 'PowerShell'],
    [`$(node ${R} --apply)`, 'Bash'],
    [`echo $(node ${R} --apply)`, 'Bash'],
    [`& { node ${R} --apply }`, 'PowerShell'],
    [`if ($true) { node ${R} --apply }`, 'PowerShell'],
    [`@(node ${R} --apply)`, 'PowerShell'],
  ];
  for (const [cmd, tool] of ASK) {
    it(`${tool} asks: ${cmd.slice(0, 76)}`, () => {
      expect(verdict(cmd, tool)).toBe(REAP);
    });
  }
});

describe('RA4: what must stay allowed (the card changes no other ask), and ask versus deny', () => {
  const ALLOW = [
    // the dry run and the read-only options of the reaper
    `node ${R}`,
    `node ${R} --json`,
    `node ${R} --help`,
    `node ${R} --root C:/x --home C:/h --lanes-file lanes.json --json`,
    `node "${R}"`,
    // a flag that only starts with --apply
    `node ${R} --apply-later`,
    `node ${R} --applyx`,
    // its tests and its sibling script
    'node --test scripts/worktree/reap-worktrees.e2e.test.mjs',
    'node scripts/worktree/orphans.mjs',
    'node scripts/worktree/orphans.mjs --apply',
    'node scripts/other.mjs --apply',
    // the task: a query, an end, another task, a longer name
    'schtasks /query /tn CCv3-Worktree-Reaper',
    'schtasks /query /tn "CCv3-Worktree-Reaper" /v',
    'schtasks /run /tn SomeOtherTask',
    'schtasks /run /tn "CCv3-Lane-Snapshot"',
    'schtasks /run /tn CCv3-Worktree-Reaper-Canary',
    'schtasks /run /tn "CCv3-Worktree-Reaper2"',
    'schtasks /end /tn CCv3-Worktree-Reaper',
    // the wrapper: read, diff, another script
    `cat ${W}`,
    `git diff main -- ${W}`,
    'pwsh -File other.ps1',
    'pwsh -File scheduled-lane-snapshot.ps1',
    // text that only names the words
    `git commit -m "docs: ${R} --apply removes folders"`,
    `grep -n -- --apply ${R}`,
    `cat ${R}`,
    `git log --oneline -- ${R}`,
    `git diff main -- ${R}`,
    `ls scripts/worktree/reap-worktrees.mjs`,
    'rg CCv3-Worktree-Reaper docs',
  ];
  for (const cmd of ALLOW) {
    it(`Bash allows: ${cmd.slice(0, 70)}`, () => {
      expect(verdict(cmd)).toBeNull();
    });
  }
  const ALLOW_PS = [
    `node ${R} --json`,
    `node ${R} --apply-later`,
    'Get-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'Get-ScheduledTaskInfo -TaskName CCv3-Worktree-Reaper',
    'Start-ScheduledTask -TaskName CCv3-Lane-Snapshot',
    "Start-ScheduledTask -TaskName 'SomeOtherTask'",
    'Start-ScheduledTask -TaskName CCv3-Worktree-Reaper-Canary',
    'Stop-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'Disable-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    `Get-Content ${R}`,
    `Get-Content ${W}`,
    `Select-String -Path ${R} -Pattern '--apply'`,
    `git commit -m 'reap-worktrees.mjs --apply'`,
  ];
  for (const cmd of ALLOW_PS) {
    it(`PowerShell allows: ${cmd.slice(0, 70)}`, () => {
      expect(verdict(cmd, 'PowerShell')).toBeNull();
    });
  }

  // The raw-text backstop reads these rows like the Fabric rows: it finds the program words anywhere in a line, so a quoted or echoed mention that holds the program word
  // AND the task name or the flag asks too (the same accepted false ask as `echo "az fabric capacity suspend"`), and a separator turned into a blank joins two statements.
  // The seat review asked for the backstop to read the rows; these are the price, named here so no one expects an allow.
  it('RA5: accepted false asks of the raw-text backstop (a mention with the program word and the task name or the flag)', () => {
    expect(asks("echo 'run: schtasks /run /tn CCv3-Worktree-Reaper'")).toBe(true);
    expect(asks('echo "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"', 'PowerShell')).toBe(true);
    expect(asks('Write-Output "Start-ScheduledTask -TaskName CCv3-Worktree-Reaper"', 'PowerShell')).toBe(true);
    expect(asks(`echo see /usr/bin/node ${R} --apply`)).toBe(true);
    expect(asks(`node ${R}; echo --apply`)).toBe(true);
    expect(asks(`node ${R} && echo "--apply"`)).toBe(true);
    expect(asks('schtasks /query /tn CCv3-Worktree-Reaper; echo /run')).toBe(true);
  });

  it('every row asks where a person answers and denies where none does', () => {
    const CASES: Array<[string, string, string]> = [
      [`node ${R} --apply`, 'Bash', REAP],
      [`node ${R} --apply`, 'PowerShell', REAP],
      ['schtasks /run /tn "CCv3-Worktree-Reaper"', 'Bash', SCH],
      ['Start-ScheduledTask -TaskName CCv3-Worktree-Reaper', 'PowerShell', SST],
      [`pwsh -File ${W}`, 'Bash', WRAP],
    ];
    for (const [cmd, tool, row] of CASES) {
      const { interactive, unattended } = modes(cmd, tool);
      expect([interactive.decision, interactive.pattern], cmd).toEqual(['ask', row]);
      expect([unattended.decision, unattended.pattern], cmd).toEqual(['deny', row]);
    }
  });
  it('a dry run is allowed in both modes', () => {
    const { interactive, unattended } = modes(`node ${R} --json`, 'Bash');
    expect([interactive.decision, unattended.decision]).toEqual(['allow', 'allow']);
  });
});

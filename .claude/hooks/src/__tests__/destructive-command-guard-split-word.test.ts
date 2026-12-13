/**
 * Card guard-split-word. Three holes left by card guard-comment-quote, found by its CLI review and its probes
 * (.claudedocs/e2e-guard-split-word/probe-*.txt):
 *   - SW: a word split by a backslash and a newline in Bash is joined with a space, so the guard never sees it whole
 *   - CP: a comment quote that pairs with a LATER quote hides the git and delete rows (the backstop covers only
 *         the segment rows)
 *   - SB: a padded 25 KB line before a call takes longer than the 5 s hook timeout
 * PowerShell: a backtick before a newline is whitespace there (`Write-Output fab`<newline>ric` prints two words),
 * so a split word is two words and must NOT ask. That row stays a control.
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive, SEGMENT_PATTERNS } from '../shared/destructive-classifier.js';

const asks = (command: string, tool = 'Bash'): boolean => classifyDestructive(command, 0, tool) !== null;
const join = (...words: string[]): string => words.join(' ');

const FABRIC = join('capacity', 'suspend', '--name', 'c');
const GIT_ROW = join('git', 'reset', '--hard', 'HEAD~1');
const RM_ROW = join('rm', '-rf', 'build');
const wrap = (row: string): string => `cd app # it's\n${row}\necho 'done'`;

describe('SW: a word split by a line continuation', () => {
  it('SW1: Bash backslash-newline inside a word is joined with nothing', () => {
    for (const c of [`az fab\\\nric ${FABRIC}`, `# it's\naz fab\\\nric ${FABRIC}`, `a\\\nz fabric ${FABRIC}`]) {
      expect(asks(c), c).toBe(true);
    }
  });
  it('SW2: a continuation between words still asks (the old behavior stays)', () => {
    expect(asks(`az fabric ${FABRIC.replace(' --name', ' \\\n  --name')}`)).toBe(true);
    expect(asks(`# it's\naz fabric capacity \\\n  suspend --name c`)).toBe(true);
  });
  it('SW3: PowerShell backtick-newline is whitespace, so the split word is two words and stays allowed', () => {
    expect(asks(`az fab\`\nric ${FABRIC}`, 'PowerShell')).toBe(false);
  });
  it('SW4: a split word that is not a Fabric call stays allowed', () => {
    expect(asks('ls pre\\\nfab stop .capacities-notes')).toBe(false);
  });
});

describe('CP: a comment quote paired with a later quote', () => {
  it('CP1: the git and delete rows ask after a closed pair', () => {
    expect(asks(wrap(GIT_ROW)), 'git reset --hard').toBe(true);
    expect(asks(wrap(RM_ROW)), 'recursive delete').toBe(true);
  });
  it('CP2: the same rows ask in PowerShell', () => {
    expect(asks(`ls # it's\nRemove-Item build -Recurse\nWrite-Output 'done'`, 'PowerShell')).toBe(true);
  });
  it('CP3: the controls hold: the row alone and an open quote still ask, a plain comment does not', () => {
    expect(asks(GIT_ROW)).toBe(true);
    expect(asks(`cd app # it's\n${GIT_ROW}`)).toBe(true);
    expect(asks("cd app # it's the app\nls -la\necho 'done'")).toBe(false);
  });
  it('CP4: a hash inside a word is not a comment, so the row after it is read as before', () => {
    expect(asks(`echo a#b 'x'\n${GIT_ROW}`)).toBe(true);
  });
});

describe('SB: the cost of a long padded line', () => {
  const pad = (n: number): string => `# capacity "a" 'b' \\c \`d\` ) } ; >o curl -X DELETE ${'management.azure.com/'.repeat(n)}`;
  const eas = `bash <<'EOF'\necho it's\n${join('eas', 'build', '--platform', 'ios')}\nEOF`;
  it('SB1: a 25 KB padded line before a call answers well inside the 5 s hook timeout', () => {
    const command = `${pad(1200)}\n${eas}`;
    // One cold run (card guard-ps-hash-after-quote): a best-of-3 loop hid a slow first run, which is the one a real hook process pays.
    const start = performance.now();
    const verdict = classifyDestructive(command, 0, 'Bash');
    const ms = performance.now() - start;
    expect(verdict).not.toBeNull();
    expect(ms).toBeLessThan(1000);
  });
  // Counsel pads (.claudedocs/adversarial/2026-12-09-redteam-guard-split-word.md, T1 and E1). Each holds the literal
  // 'capacities' and every decoration that segmentViews reads, so no cheap skip applies: the cost is the regex itself.
  const DECO = `"a" 'b' \\c \`d\` ) } ; >o`;
  const bound = (command: string, tool = 'Bash'): void => {
    // One cold run per row, no Math.min over retries (card guard-ps-hash-after-quote).
    const start = performance.now();
    const verdict = classifyDestructive(command, 0, tool);
    const ms = performance.now() - start;
    expect(verdict).not.toBeNull();
    expect(ms).toBeLessThan(1000);
  };
  it('SB2: the Chair pad (capacities, decorations, a DELETE verb, 25 KB) asks inside the hook timeout', () => {
    bound(`# ${DECO} curl -X DELETE capacities ${'management.azure.com/'.repeat(1200)}\n${eas}`);
  });
  it('SB3: the Grok pad (capacities repeated, decorations, a trailing git row) asks inside the hook timeout', () => {
    bound(`# ${DECO} fabric capacity dataAccessRoles azfabriccapacity curl -X DELETE ${'management.azure.com/capacities/'.repeat(750)}\n${GIT_ROW}`);
  });
  it('SB4: a real DELETE on a capacity resource still asks, so the anchor lost no match', () => {
    for (const url of [
      'https://management.azure.com/subscriptions/s/resourceGroups/r/providers/Microsoft.Fabric/capacities/c1?api-version=2023-11-01',
      'management.azure.com/subscriptions/s/providers/Microsoft.PowerBIDedicated/capacities/c1',
      'https://management.azure.com/subscriptions/s/capacities/c1',
    ]) {
      expect(asks(`curl -X DELETE "${url}"`), url).toBe(true);
      expect(asks(`# it's\ncurl -X DELETE '${url}'`), url).toBe(true);
    }
    expect(asks(`curl -X GET "https://management.azure.com/subscriptions/s/capacities/c1"`)).toBe(false);
  });
  it('SB5: the row regex gives the same answer as main on short lines (the host guard changes cost, not the match set)', () => {
    // The old resource part of main (adfa02d7), the oracle. The row's own head is cut: only the resource part is compared.
    const OLD = /(?:Microsoft\.(?:Fabric|PowerBIDedicated)\/|management\.azure\.com\S*\/)capacities\/[^/\s"'?#]+\/?(?:[?#"'\s]|$)/i;
    const row = SEGMENT_PATTERNS.find((p) => p.name.startsWith('Fabric capacity SKU change'));
    expect(row).toBeDefined();
    const NEW = new RegExp(`^${row!.re.source.slice(row!.re.source.indexOf('.*(?:Microsoft'))}`, 'i');
    const corpus = [
      'https://management.azure.com/subscriptions/s/providers/Microsoft.Fabric/capacities/c1',
      'management.azure.com/a/management.azure.com/b/capacities/c1/',
      'x management.azure.com/capacities/c1?api-version=1',
      'management.azure.com/capacities/c1/skus',
      'management.azure.com/capacities/',
      'Microsoft.PowerBIDedicated/capacities/c1"',
      'Microsoft.Fabric/capacities/a/b',
      'no host here capacities/c1',
      '"management.azure.com/x/capacities/c1"',
    ];
    for (const line of corpus) expect(NEW.test(line), line).toBe(new RegExp(`^.*${OLD.source}`, 'i').test(line));
  });
});

describe('T2: the comment-free reading inside a wrapper payload', () => {
  it('T2: bash -c, pwsh -Command and a command substitution ask after a closed comment pair', () => {
    expect(asks(`bash -c "cd app # it's\n${GIT_ROW}\necho 'done'"`), 'bash -c').toBe(true);
    expect(asks(`pwsh -Command "ls # it's\nRemove-Item build -Recurse\nWrite-Output 'done'"`), 'pwsh -Command').toBe(true);
    expect(asks(`echo "$( # it's\n${RM_ROW}\necho 'x'\n)"`), 'substitution').toBe(true);
  });
  it('T2 control: a wrapper payload with a plain comment and no row still passes', () => {
    expect(asks(`bash -c "cd app # it's the app\nls -la\necho 'done'"`)).toBe(false);
  });
});

describe('T3: PowerShell has no backslash escape', () => {
  const PS = 'PowerShell';
  it('T3: a path that ends in a backslash does not hide the comment that follows', () => {
    expect(asks(`cd "C:\\app\\" # it's\nRemove-Item build -Recurse\nWrite-Output 'done'`, PS)).toBe(true);
  });
  it('T3 control: the main-ALLOW case stays allowed (a quoted git text after a trailing-backslash path)', () => {
    expect(asks(`Write-Output "C:\\dir\\" ; Write-Output " # note"\nWrite-Output "git reset --hard"`, PS)).toBe(false);
  });
  it('T3 control: Bash still reads a backslash as an escape', () => {
    expect(asks(`echo "a\\" # it's"\n${GIT_ROW}`)).toBe(true);
  });
});

describe('T4: PowerShell block comments and here-strings', () => {
  const PS = 'PowerShell';
  it('T4: a block comment with an apostrophe does not hide the delete after it', () => {
    expect(asks(`<# it's #>\nRemove-Item build -Recurse\nWrite-Output 'done'`, PS)).toBe(true);
  });
  it('T4: a single-quote here-string and a double-quote here-string do not hide it either', () => {
    expect(asks(`$t = @'\nit's\n'@\nRemove-Item build -Recurse\nWrite-Output 'done'`, PS)).toBe(true);
    expect(asks(`$t = @"\nit's\n"@\nRemove-Item build -Recurse\nWrite-Output 'done'`, PS)).toBe(true);
  });
  it('T4 control: a block comment with no row passes', () => {
    expect(asks(`<# it's #>\nGet-ChildItem\nWrite-Output 'done'`, PS)).toBe(false);
  });
});

describe('T5: a Bash continuation inside any word joins with nothing', () => {
  it('T5: split rm, git reset and git push --force ask', () => {
    for (const c of [`r\\\nm -rf build`, `git re\\\nset --hard HEAD~1`, `git push --fo\\\nrce origin main`]) {
      expect(asks(c), c).toBe(true);
    }
  });
  it('T5 control: a continuation between words and a harmless split word stay as before', () => {
    expect(asks(`git push \\\n  --force origin main`)).toBe(true);
    expect(asks(`ls pre\\\nfix`)).toBe(false);
  });
});

describe('E2: every segment row holds its need word', () => {
  const FIXTURES: Record<string, string> = {
    'Fabric capacity suspend/resume/resize/delete': `az fabric ${FABRIC}`,
    'Az.Fabric capacity cmdlet (suspend/resume/update/remove)': 'Suspend-AzFabricCapacity -Name c',
    'az resource change of a Fabric capacity': 'az resource delete --ids /providers/Microsoft.Fabric/capacities/c',
    'Fabric CLI capacity stop/start/set/rm/create': 'fab stop .capacities/c.Capacity',
    'Fabric capacity suspend/resume via REST': 'curl -X POST "https://management.azure.com/x/capacities/c/suspend"',
    'Fabric capacity SKU change or delete via REST (PATCH/PUT/DELETE)': 'curl -X DELETE "https://management.azure.com/x/capacities/c"',
    'OneLake bulk PUT dataAccessRoles (replaces ALL roles)': 'curl -X PUT "https://onelake.dfs.fabric.microsoft.com/w/l/dataAccessRoles"',
    // Card reaper-apply-guard: three rows, one fixture each.
    'worktree reaper run with --apply (removes worktree folders)': 'node scripts/worktree/reap-worktrees.mjs --apply',
    'schtasks /run of the worktree reaper task': 'schtasks /run /tn "CCv3-Worktree-Reaper"',
    'Start-ScheduledTask of the worktree reaper task': 'Start-ScheduledTask -TaskName CCv3-Worktree-Reaper',
    'worktree reaper task wrapper run (adds --apply when MODE says apply)': 'pwsh -File .claude/scripts/scheduled/scheduled-worktree-reaper.ps1',
  };
  it('E2: a fixture for each row exists, holds the need word, and asks', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual(SEGMENT_PATTERNS.map((p) => p.name).sort());
    for (const p of SEGMENT_PATTERNS) {
      const fixture = FIXTURES[p.name];
      expect(p.need, p.name).not.toBe('');
      expect(fixture.toLowerCase().includes(p.need), p.name).toBe(true);
      expect(asks(fixture), p.name).toBe(true);
    }
  });
});

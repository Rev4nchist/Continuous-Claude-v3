/**
 * destructive-command-guard: EAS and Expo cloud commands (card expo-eas-gate, shape B: fail closed).
 * After `eas login` the token on disk serves every session, and `eas build|submit|update|deploy|credentials|workflow:run`
 * spend or publish. Every eas verb asks except an exact read list, so a verb that EAS adds later does not pass in silence.
 *
 * Ways the gate can fail, one block each:
 *   - an outward verb passes                                                         -> E1
 *   - a runner, path, launcher or shell keyword in front hides the call              -> E2
 *   - the read list is too wide (suffix, prefix, --help later in the line)           -> E3
 *   - a read verb asks                                                               -> E4
 *   - text that only names eas asks                                                  -> E5
 *   - a call inside a wrapper, substitution or parenthesis passes                    -> E6
 *   - the other Expo outward commands pass, or local ones ask                        -> E7
 *   - a redirect nothing can read hides the verb                                     -> E8
 *   - an unattended session asks instead of denying; Desktop Commander misses it     -> E9
 *   - the new pattern backtracks on long input                                       -> E10
 */
import { describe, expect, it } from 'vitest';
import { decide } from '../destructive-command-guard.js';
import { classifyDestructive, classifyQuotesKept } from '../shared/destructive-classifier.js';

const SHELLS = ['Bash', 'PowerShell'] as const;
const verdict = (cmd: string, tool: string) => decide(cmd, { tool_name: tool, permission_mode: 'default' }, {}).decision;

function expectBoth(commands: string[], wanted: 'ask' | 'allow', shells: readonly string[] = SHELLS): void {
  const wrong: string[] = [];
  for (const tool of shells) for (const cmd of commands) if (verdict(cmd, tool) !== wanted) wrong.push(`${tool}: ${cmd}`);
  expect(wrong, `expected ${wanted}`).toEqual([]);
}

describe('E: EAS and Expo cloud commands', () => {
  it('E1: outward and unknown verbs ask', () => {
    expectBoth([
      'eas build', 'eas build --platform ios', 'eas submit -p ios', 'eas update --auto', 'eas deploy --prod',
      'eas credentials', 'eas workflow:run .eas/workflows/x.yml', 'eas env:delete --variable-name X', 'eas init',
      'eas login', 'eas build:configure', 'eas update:configure', 'eas build:cancel', 'eas brand-new-verb',
      'EAS BUILD',
    ], 'ask');
  });

  it('E2: runners, paths, launchers and shell keywords do not hide the call', () => {
    expectBoth([
      'npx eas build', 'npx eas-cli build', 'npx eas-cli@latest build', 'npx -y eas-cli build', 'npx --yes eas-cli@12 submit',
      'npx -p eas-cli eas build', 'npx --package=eas-cli eas build', 'bunx eas-cli build', 'bun x eas-cli build',
      'pnpm dlx eas-cli build', 'pnpm exec eas build', 'pnpm eas build', 'yarn dlx eas-cli build', 'yarn eas build',
      'npm exec eas-cli -- build', 'npm exec -- eas build', 'eas.cmd build', 'eas-cli build',
      './node_modules/.bin/eas build', '& eas.cmd build', '& "C:\\Program Files\\nodejs\\eas.cmd" build',
      'cd app && eas build', 'cd app; eas build',
    ], 'ask');
    expectBoth([
      'EXPO_TOKEN=x eas build', 'env EXPO_TOKEN=x eas build', 'env -i eas build', 'timeout 600 eas build', 'command eas build',
      'exec eas build', 'nice -n 5 eas build', 'if true; then eas build; fi', 'for p in ios android; do eas build -p $p; done',
      'if false; then :; else eas submit; fi', '! eas build', 'time eas build', 'nohup eas build &',
    ], 'ask', ['Bash']);
    expectBoth(['$env:EXPO_TOKEN="x"; eas build', '$r = eas build', 'if ($true) { eas build }'], 'ask', ['PowerShell']);
  });

  it('E3: the read list is exact and sits at the verb position only', () => {
    expectBoth(['eas build:list-foo', 'eas env:view-x', 'eas whoami-now', 'eas configure', 'eas build --help', 'eas submit -h',
      'eas build --version', 'eas deploy list'], 'ask');
  });

  it('E4: read verbs pass, also through a runner', () => {
    expectBoth([
      'eas build:list', 'eas build:view abc', 'eas env:list --environment production', 'eas channel:view main', 'eas whoami',
      'eas config', 'eas diagnostics', 'eas help', 'eas help build', 'eas --help', 'eas -h', 'eas --version', 'eas -v', 'eas',
      'npx eas-cli@latest build:list', 'npm exec eas-cli -- whoami', 'cd app && eas build:list | head -5',
      'eas build:list --json > builds.json',
    ], 'allow');
  });

  it('E5: text that only names eas passes', () => {
    expectBoth([
      'echo "eas build"', "echo 'eas submit'", 'git commit -m "eas build"', 'git commit -m "docs (eas build)"',
      'grep -r "eas build" .', 'cat eas.json', 'git add eas.json', 'ls ./releases/build', 'npm run eas-build-post-install',
      'cd ./eas && ls', 'mkdir eas', 'rg "expo start --tunnel" docs', 'which eas',
    ], 'allow');
    expectBoth(["Select-String 'eas submit' notes.md", 'Get-Command eas'], 'allow', ['PowerShell']);
  });

  it('E6: a call inside a wrapper, substitution or parenthesis asks', () => {
    expectBoth(['bash -c "eas build"', 'cmd /c eas build', 'pwsh -Command "eas submit"', '(eas build)'], 'ask');
    expectBoth(['echo "$(eas build)"', 'cat <(eas build)', 'x=$(eas build)'], 'ask', ['Bash']);
    expectBoth(['eas whoami (eas build)', 'Write-Output (eas submit)'], 'ask', ['PowerShell']);
  });

  it('E6b: a runner call string asks; a heredoc message and package commands pass', () => {
    expectBoth(['npx -c "eas build"', "npm exec -c 'eas submit'", 'npx --call="eas update"', 'pnpm exec -c "expo start --tunnel"'], 'ask');
    expectBoth([
      'npx -c "eas build:list"', 'npm view eas-cli version', 'pnpm add -D eas-cli', 'yarn add eas-cli', 'eas whoami 2>&1',
    ], 'allow');
    expectBoth(['git commit -m "$(cat <<\'EOF\'\nfix: the guard asks (eas submit)\n\neas build now asks\nEOF\n)"'], 'allow', ['Bash']);
    expectBoth(["git commit -m @'\nfix: the guard asks (eas submit)\neas build now asks\n'@"], 'allow', ['PowerShell']);
  });

  it('E7: other outward Expo commands ask, local ones pass', () => {
    expectBoth([
      'expo start --tunnel', 'npx expo start --tunnel', 'yarn expo start -c --tunnel', 'npx expo start --host tunnel',
      'npx expo start --host=tunnel', 'npx expo start -m tunnel', 'npx testflight', 'npx testflight@latest', 'npx submit-expo-feedback "x"',
      'npx @expo/agent-cli build', 'bunx @expo/agent-cli@latest', 'npx expo login', 'npx expo register', 'expo logout',
    ], 'ask');
    expectBoth([
      'npx expo start', 'npx expo start --localhost', 'npx expo export', 'npx expo prebuild', 'npx expo install expo-camera',
      'npx expo whoami', 'npx create-expo-app my-app', 'npm i -g eas-cli',
    ], 'allow');
  });

  it('E8: a redirect nothing can read does not hide the verb', () => {
    expectBoth(['>$(a $(b $(c))) eas build', 'eas >$(a $(b $(c))) build'], 'ask', ['Bash']);
  });

  it('E9: an unattended session denies, and the quotes-kept scan sees a quoted call', () => {
    expect(decide('eas build', { tool_name: 'Bash', permission_mode: 'bypassPermissions' }, {}).decision).toBe('deny');
    expect(decide('eas build', { tool_name: 'PowerShell', permission_mode: 'default' }, { CLAUDE_AGENT_ID: 'a' }).decision).toBe('deny');
    expect(classifyQuotesKept('echo "eas build"')).not.toBeNull();
    expect(classifyQuotesKept('dir & eas build')).not.toBeNull();
    expect(classifyQuotesKept('eas build:list')).toBeNull();
  });

  it('E10: long repeated input stays fast', () => {
    const attacks = [
      'env '.repeat(2000) + 'x', 'npx ' + '--package=a '.repeat(2000) + 'x', 'timeout 1 '.repeat(2000) + 'x',
      'then '.repeat(2000) + 'x', '('.repeat(4000), 'eas ' + '--'.repeat(2000), './'.repeat(3000) + 'x', 'a=/env '.repeat(500) + 'x',
    ];
    for (const cmd of attacks) {
      const start = performance.now();
      for (const tool of SHELLS) classifyDestructive(cmd, 0, tool);
      expect(performance.now() - start, cmd.slice(0, 20)).toBeLessThan(1000);
    }
  });
});

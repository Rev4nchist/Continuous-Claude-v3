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
import { classifyDestructive, classifyQuotesKept, classifySegments } from '../shared/destructive-classifier.js';
import { EAS_PATTERN, isOutwardEasCommand } from '../shared/eas-command.js';
import { cpuBest, EAS_CPU_LIMIT_MS, processCpuMs } from './cpu-time.js';

const SHELLS = ['Bash', 'PowerShell'] as const;
const verdict = (cmd: string, tool: string) => decide(cmd, { tool_name: tool, permission_mode: 'default' }, {}).decision;

function expectBoth(commands: string[], wanted: 'ask' | 'allow' = 'ask', shells: readonly string[] = SHELLS): void {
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
      'eas build --version', 'eas deploy list',
      'eas env:list', 'eas env:list --environment production', 'eas env:view'], 'ask');
  });

  it('E4: read verbs pass, also through a runner', () => {
    expectBoth([
      'eas build:list', 'eas build:view abc', 'eas channel:view main', 'eas whoami',
      'eas config', 'eas diagnostics', 'eas help', 'eas --help', 'eas -h', 'eas --version', 'eas -v', 'eas',
      'npx eas-cli@latest build:list', 'npm exec eas-cli -- whoami', 'cd app && eas build:list | head -5',
      'eas build:list --json > builds.json',
    ], 'allow');
  });

  // The raw-text backstop cannot tell a mention from a call, so a mention with an outward word asks.
  it('E5: text that names an outward call asks; other mentions pass', () => {
    expectBoth([
      'echo "eas build"', "echo 'eas submit'", 'git commit -m "eas build"', 'git commit -m "docs (eas build)"',
      'grep -r "eas build" .', 'rg "expo start --tunnel" docs', 'eas help build',
    ]);
    expectBoth(["Select-String 'eas submit' notes.md"], 'ask', ['PowerShell']);
    expectBoth([
      'cat eas.json', 'git add eas.json', 'ls ./releases/build', 'npm run eas-build-post-install', 'cd ./eas && ls', 'mkdir eas', 'which eas',
    ], 'allow');
    expectBoth(['Get-Command eas'], 'allow', ['PowerShell']);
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
    expectBoth(['git commit -m "$(cat <<\'EOF\'\nfix: the guard asks (eas submit)\n\neas build now asks\nEOF\n)"'], 'ask', ['Bash']);
    expectBoth(["git commit -m @'\nfix: the guard asks (eas submit)\neas build now asks\n'@"], 'ask', ['PowerShell']);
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

  // The CPU time of one call, in ms, against the old 50 ms bar (card speed-tests-cpu-time). Wall time grows with the load of the
  // machine (F5 took 57.3 ms under load and 15 to 16 ms idle); the CPU time of the process does not. See cpu-time.ts.
  const timed = (cmd: string, tool: string, cpu?: () => number): { best: number; limit: number } =>
    cpuBest(() => void classifyDestructive(cmd, 0, tool), { limit: EAS_CPU_LIMIT_MS, cpu });

  const e10Attacks = (): string[] => {
    const minified = 'node <<EOF\n' + 'f(a(b(c(1))))'.repeat(1500) + '\nEOF';
    const withWord = 'node <<EOF\nconst m = "expo"; ' + 'f(a(b(c(1))))'.repeat(1500) + '\nEOF';
    return [
      ...['(', '{', ')', '.'].flatMap((c) => [c.repeat(20000), c.repeat(20000) + ' eas.json', c.repeat(20000) + ' expo']),
      '(a'.repeat(10000) + ' eas', '<('.repeat(10000) + ' expo', minified, withWord,
      'env '.repeat(2000) + 'eas.json', 'npx ' + '--package=a '.repeat(2000) + 'eas.json', 'timeout 1 '.repeat(2000) + 'eas.json',
      'then '.repeat(2000) + 'eas.json', 'eas ' + '--'.repeat(2000), './'.repeat(3000) + 'eas.json', 'a=/env '.repeat(500) + 'eas.json',
      'A="x" '.repeat(30) + 'zz eas', 'cross-env A=1 '.repeat(30) + 'zz eas', 'dotenv -e x -- '.repeat(30) + 'zz eas',
      'pnpm -C a '.repeat(30) + 'zz eas', 'npx -c '.repeat(3000) + 'eas.json', '"'.repeat(20000) + ' eas',
    ];
  };

  it('E10: long input stays under the CPU bar (50 ms), also when it holds a guard word', () => {
    const slow: string[] = [];
    for (const cmd of e10Attacks()) {
      for (const tool of SHELLS) {
        const { best, limit } = timed(cmd, tool);
        if (best >= limit) slow.push(tool + ' ' + Math.round(best) + ' ms (limit ' + Math.round(limit) + '): ' + cmd.slice(0, 24));
      }
    }
    expect(slow).toEqual([]);
  }, 180000);

  // RED (card guard-e10-cpu-row): the same row on a machine that is loaded. The CPU counter reads 5 times the work, as it did at
  // 4.1 times in .claudedocs/e2e-guard-e10-cpu-row/02-drift.csv (the heaviest attack went from 11.5 ms idle to 47 ms of the 50 ms bar).
  it('E10b: the same bar holds when load makes the CPU counter read 5 times the work', () => {
    const loaded = (): number => processCpuMs() * 5;
    const slow: string[] = [];
    for (const cmd of e10Attacks()) {
      for (const tool of SHELLS) {
        const { best, limit } = timed(cmd, tool, loaded);
        if (best >= limit) slow.push(tool + ' ' + Math.round(best) + ' ms (limit ' + Math.round(limit) + '): ' + cmd.slice(0, 24));
      }
    }
    expect(slow).toEqual([]);
  }, 180000);

  it('F5: a long run of lead-ins asks quickly, and over the fixed count it fails closed', () => {
    const long = '$a='.repeat(20000) + 'eas build';
    for (const tool of SHELLS) {
      expect(verdict(long, tool), tool).toBe('ask');
      const { best, limit } = timed(long, tool);
      expect(best, tool + ' ms (limit ' + Math.round(limit) + ')').toBeLessThanOrEqual(limit);
    }
    expectBoth(['$a='.repeat(7000) + 'eas build', 'env '.repeat(70) + 'eas whoami', '$a='.repeat(70) + 'eas whoami'], 'ask');
    expectBoth(['nohup '.repeat(10) + 'eas whoami', '$a='.repeat(10) + 'eas whoami'], 'allow');
  });

  it('F6: env wrappers, sudo value flags and yarn workspace run do not hide the call', () => {
    expectBoth(['doppler run -- eas build']);
    expectBoth(['op run -- eas build']);
    expectBoth(['dotenvx run -- eas build']);
    expectBoth(['mise exec -- eas build']);
    expectBoth(['infisical run -- eas build']);
    expectBoth(['doppler --project x run --config prd -- npx eas-cli submit', 'npx dotenvx run -f .env -- eas update']);
    expectBoth(['env-cmd -f .env eas build']);
    expectBoth(['env-cmd -e production eas build', 'env-cmd -f .env -- eas build']);
    expectBoth(['sudo -p x eas build']);
    expectBoth(['sudo -C 3 eas build']);
    expectBoth(['sudo -h host eas build', 'sudo -u me -g us eas build']);
    expectBoth(['yarn workspace app run eas build']);
    expectBoth([
      'doppler run -- eas build:list', 'env-cmd -f local.cfg eas whoami', 'yarn workspace app run eas whoami', 'doppler secrets',
      'doppler run -- npm start', 'op item get eas', 'mise exec -- node eas.js', 'yarn workspace app add eas-cli',
    ], 'allow');
  });

  const throws = (): never => { throw new Error('forced parser fault'); };

  it('F7: a throw inside the EAS check asks', () => {
    for (const tool of SHELLS) {
      expect(isOutwardEasCommand('npx -c "ls eas.json"', tool, (s) => [s]), tool + ' control').toBe(false);
      expect(isOutwardEasCommand('npx -c "ls eas.json"', tool, throws), tool).toBe(true);
    }
  });

  // The guard answers a rethrow with ask (card guard-throw-asks), so no parser fault allows a command.
  it('F8: a parser throw names an EAS word, and any other text passes the throw on', () => {
    for (const tool of SHELLS) {
      expect(classifySegments('eas build', tool, throws), tool).toBe(EAS_PATTERN);
      expect(classifySegments('npx testflight', tool, throws), tool).toBe(EAS_PATTERN);
      expect(() => classifySegments('git status; cat eas.json', tool, throws), tool + ' no EAS word').toThrow('forced parser fault');
      expect(() => classifySegments('ls -la', tool, throws), tool).toThrow('forced parser fault');
    }
  });

  it('F9: the fault path knows the script suffixes and the feedback package', () => {
    for (const command of ['eas.ps1 build', 'eas.bat build', 'expo.ps1 login', 'testflight.ps1', 'npx submit-expo-feedback']) {
      for (const tool of SHELLS) expect(classifySegments(command, tool, throws), `${tool} ${command}`).toBe(EAS_PATTERN);
    }
    expectBoth(['eas.ps1 >$(a $(b $(c))) build'], 'ask', ['Bash']);
  });

  it('F10: secret verbs ask, and a quoted .bin path stays one word on PowerShell', () => {
    expectBoth(['eas secret:list', 'eas secret:view', 'npx eas-cli secret:list']);
    expectBoth(['node_modules\\.bin\\"eas" build', '.\\node_modules\\.bin\\"eas.cmd" submit'], 'ask', ['PowerShell']);
    expectBoth(['cd "C:\\app\\\\"; eas build'], 'ask', ['PowerShell']);
  });

  it('F11: a quote inside a comment does not hide the next line', () => {
    expectBoth([
      "cd app # it's the app\neas build", "ls # can't stop\nnpx eas-cli submit", "echo ok; # don't\n(eas update)",
    ]);
    expectBoth(['echo "# eas build"', 'echo ok # eas build', "# don't run eas build\nls"]);
    expectBoth(['echo "# eas whoami"', 'echo ok # eas.json build'], 'allow');
  });

  // RED for the raw-text backstop (probe-8, probe-9): a quote in a heredoc or here-string body hides later lines.
  it('F12: a quote in a heredoc or here-string body does not hide the call', () => {
    expectBoth([
      "git commit -F - <<'EOF'\nit's done\nEOF\neas build",
      "git commit -F - <<EOF\nit's done\nEOF\neas build",
      "bash <<'EOF'\necho it's\neas build\nEOF",
      "gh pr create --body-file - <<'EOF'\nThe CLI's gate: `eas build`\nEOF",
    ], 'ask', ['Bash']);
    expectBoth([
      "git commit -m @'\nit's done\n'@\neas build",
      "$m = @'\nit's done\n'@\neas build",
      'git commit -m @"\nsay "hi\n"@\neas build',
    ], 'ask', ['PowerShell']);
  });

  it('F13: the raw-text backstop asks where no parser reads the call', () => {
    expectBoth([
      'e""as build', "ea''s submit", 'eas bu""ild', './node_modules/.bin/e\\as build', 'with-env eas build', 'mise x -- eas build',
      'doppler run --command "eas build"', 'direnv exec . eas build', 'echo eas build | bash', 'npm exec -y --foo bar eas-cli@12 deploy',
      'EAS BUILD', 'C:\\x\\eas.cmd build', 'x=eas; $x build', 'bun --env-file .env x eas-cli build', 'npx @expo/cli publish',
      'with-env eas credentials', 'with-env eas env:list', 'with-env eas secret:view', 'with-env eas build:cancel',
      'with-env npx testflight', 'with-env submit-expo-feedback', 'with-env @expo/agent-cli',
    ]);
    expectBoth(['e`as build', 'Start-Process eas -ArgumentList build', 'iex "eas build"', '& ("eas") submit'], 'ask', ['PowerShell']);
    expectBoth([
      "x=$'\\''\ny='\ngit commit -F - <<EOF\n'\neas build\nEOF",
      'x="${y:-"\'"}"\nz=\'\ngit commit -F - <<EOF\n\'\neas build\nEOF',
    ], 'ask', ['Bash']);
  });

  it('F13b: the names that ask alone also ask with a Windows suffix', () => {
    expectBoth([
      'Start-Process testflight.cmd', 'Start-Process -FilePath testflight.exe', 'Start-Process submit-expo-feedback.cmd',
      'with-env testflight.cmd', 'with-env testflight.ps1', 'with-env submit-expo-feedback.bat',
    ]);
    expectBoth(['cat testflight.json', 'ls docs/testflight.md'], 'allow');
  });

  it('F14: the backstop leaves reads and local work alone', () => {
    expectBoth([
      'eas whoami', 'eas build:list', 'eas build:view 123', 'eas channel:view main', 'eas config', 'eas --version',
      'npx expo export', 'npx expo-doctor', 'npx expo start', 'npx expo prebuild', 'npx expo install expo-camera', 'cat eas.json',
      'cd C:\\dev\\app; npx expo start', 'git add eas.json && git commit -m "chore: update profile"', 'ls .eas/workflows',
      'npm i -g eas-cli', 'npm run eas-build-post-install', 'node C:/x/lane.mjs note expo-eas-gate "build done"',
    ], 'allow');
  });

  it('F15: backstop speed stays under the CPU bar (50 ms)', () => {
    const inputs = ['a:'.repeat(10000) + ' eas', 'eas ' + '-'.repeat(20000), '"'.repeat(20000) + 'eas', '\\'.repeat(20000) + ' expo',
      'eas '.repeat(5000), 'build '.repeat(3400) + 'eas.json'];
    for (const command of inputs) {
      for (const tool of SHELLS) {
        const { best, limit } = timed(command, tool);
        expect(best, command.slice(0, 20) + ' (limit ' + Math.round(limit) + ')').toBeLessThan(limit);
      }
    }
  }, 120000);

  it('F1 (T2): quoted, commented and message text that names an outward call asks (backstop)', () => {
    expectBoth([
      'echo ok # (eas build)', 'node -e "console.log(1)" # (eas build)', 'npx expo start --host tunnel.example.com',
      'npx expo start "see --tunnel"', 'echo ok # eas build',
    ]);
    expectBoth(['git commit -m "fix \\" (eas build)"', 'node -e "console.log(\\"(eas build)\\")"'], 'ask', ['Bash']);
    // A heredoc body is read like any other line (no skip: each skip rule was fooled). Use a message file.
    expectBoth([
      'git commit -F - <<EOF\nfix (eas build)\n\neas build now asks\nEOF',
      "git commit -F - <<'EOF'\neas submit asks\nEOF",
      'gh pr create --title x --body-file - <<EOF\nfix (eas build)\neas update\nEOF',
      'bash <<EOF\neas build\nEOF', 'git commit -F - <<EOF\nx $(eas build)\nEOF', 'git commit -F - <<EOF | bash\neas build\nEOF',
    ], 'ask', ['Bash']);
    expectBoth(['git commit -F msg.txt', 'gh pr create --title x --body-file body.md'], 'allow');
  });

  it('F1b: a PowerShell path that ends in a backslash does not hide the next command', () => {
    expectBoth(['cd "C:\\app\\"; eas build', "Set-Location 'C:\\app\\'; eas submit", 'cd "C:\\app\\" && npx eas-cli build'], 'ask', ['PowerShell']);
    expectBoth(['cd "C:\\app\\"; eas build:list'], 'allow', ['PowerShell']);
  });

  it('F2 (T3): quoted env values, env launchers and common launchers', () => {
    expectBoth([
      'EXPO_TOKEN="a b" eas build', "FOO='a b' eas build", 'env EXPO_TOKEN="a b" eas build', 'EXPO_TOKEN=a\\ b eas build',
      'cross-env EAS_NO_VCS=1 eas build', 'npx cross-env A=1 eas build', 'dotenv -e .env -- eas build', 'npx dotenv-cli -e .env eas build',
      'env -C /tmp eas build', 'env -S "eas build"', 'command -p eas build', 'exec -a foo eas build', 'time -p eas build',
      'timeout -k 5 10 eas build', 'xargs -P 4 eas build', 'wsl eas build', 'sudo -u me eas build', 'corepack yarn eas build',
    ], 'ask', ['Bash']);
  });

  it('F3 (T3): runner flags, Windows suffixes, paths and other package names', () => {
    expectBoth([
      'npm --prefix app exec eas build', 'npm exec --prefix app eas build', 'npm exec -w apps/mobile -- eas build',
      'pnpm -C app exec eas build', 'pnpm --dir app exec eas build', 'pnpm -C app dlx eas-cli build', 'yarn --cwd app dlx eas-cli build',
      'bun --cwd app x eas build', 'npx --registry http://r.example eas-cli build', 'yarn workspace app eas build', 'pnpm --filter app exec eas build',
      'npm.exe exec eas build', 'npm.ps1 exec eas build', 'pnpm.cmd dlx eas-cli build', 'pnpm.ps1 exec eas build', 'yarn.cmd dlx eas-cli build',
      'bun.exe x eas-cli build', 'pnpx eas-cli build', 'yarn run eas build', 'bun run eas build',
      '/usr/local/bin/npx eas-cli build', '"C:\\Program Files\\nodejs\\npx.cmd" eas-cli build',
      'npx @expo/cli start --tunnel', 'npx expo-cli login',
    ], 'ask');
  });

  it('F4 (T3): chained call strings, quoted tunnel values and the redirect gap', () => {
    expectBoth([
      'npx -c "cd app && eas build"', 'npx -c "FOO=1 eas build"', 'npx -c "echo hi; eas build"', 'npx --call="cd app && eas build"',
      'npx expo start --host="tunnel"', "npx expo start --host 'tunnel'", 'npx expo start -m "tunnel"',
      'function f { eas build }',
    ], 'ask');
    expectBoth(['expo >$(a $(b $(c))) login', 'npx expo login>$(a $(b $(c)))'], 'ask', ['Bash']);
    expect(classifyQuotesKept('npx expo start --host="tunnel"', 'PowerShell')).not.toBeNull();
    expect(decide('npx expo start --host="tunnel"', { tool_name: 'mcp__plugin_desktop-commander_desktop-commander__start_process', permission_mode: 'default' }, {}).decision).toBe('ask');
  });
});

/**
 * The guard and the rule router hold two copies of the EAS grammar (card expo-eas-gate, counsel E4). One fixture list
 * feeds both, through the router's own matcher and the repo manifest.
 *   - an outward command that the guard asks for does not load the rule      -> ASK
 *   - a read or local command is blocked once by the deny-first rule         -> PASS
 *   - a known router gap changes without notice                              -> GAPS (the guard still asks there)
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';
import { matchRules, type Manifest } from '../rule-router.js';

const manifest = JSON.parse(readFileSync(new URL('../../../rules-ondemand/manifest.json', import.meta.url), 'utf8')) as Manifest;
const loads = (command: string, tool: string): boolean =>
  matchRules({ tool_name: tool, tool_input: { command } }, manifest).some((r) => r.id === 'eas');
const asks = (command: string, tool: string): boolean => classifyDestructive(command, 0, tool) !== null;

const ASK = [
  'eas build', 'eas submit -p ios', 'eas login', 'eas env:list', 'eas build --help', 'eas brand-new-verb',
  'eas-cli build', 'eas.cmd build', './node_modules/.bin/eas build', 'npx eas build', 'npx eas-cli@latest build',
  'npx -y eas-cli build', 'npx --yes eas-cli submit', 'npx -p eas-cli eas build', 'npx -- eas-cli build', 'npx -c "eas build"',
  'npx.ps1 eas build', 'bunx eas-cli build', 'bun x eas-cli build', 'pnpx eas-cli build', 'pnpm dlx eas-cli build',
  'pnpm exec eas build', 'pnpm -C app exec eas build', 'yarn eas build', 'yarn --cwd app dlx eas-cli build', 'npm exec eas-cli -- build',
  'cd app && eas build', 'npx expo start --tunnel', 'npm exec expo start --tunnel', 'pnpm dlx expo start --tunnel', 'bun x expo start --tunnel',
  'yarn dlx expo login', 'npx expo start --host="tunnel"', 'npx @expo/cli start --tunnel', 'npx expo-cli login',
  'npx testflight', 'npx submit-expo-feedback "x"', 'npx @expo/agent-cli build', '@expo/agent-cli run',
  'eas.bat build', 'npx -c "expo start --tunnel"', 'npx -c "expo login"', 'eas secret:list', 'npx -c "eas secret:view"',
];
const PASS = [
  'eas whoami', 'eas build:list', 'eas build:view 123', 'eas config', 'eas diagnostics', 'eas help', 'eas --help', 'eas --version',
  'eas', 'npx eas-cli build:list', 'npx eas-cli@latest whoami', 'npm exec eas-cli -- whoami', 'cat eas.json',
  'npm i -g eas-cli', 'pnpm add -D eas-cli', 'npx expo start', 'npx expo export', 'npx expo-doctor',
  'npx -c "expo start"', 'npx -c "eas build:list"',
];
// Text that only names an outward call: the raw-text backstop asks, and the router does not load the rule.
const MENTIONS = ['echo "eas build"', 'grep -r "eas build" .', 'npx expo start --host tunnel.example.com'];
// rule-router.ts is outside this card: it strips few lead-ins and matches with no i flag. The guard asks on each.
const GAPS: Array<[string, string]> = [
  ['EAS build', 'PowerShell'],
  ['nohup eas build', 'Bash'],
  ['timeout 600 eas build', 'Bash'],
  ['"eas" build', 'Bash'],
];

describe('eas rule and guard parity', () => {
  it('ASK: each outward command asks and loads the rule', () => {
    const wrong = ASK.flatMap((c) => ['Bash', 'PowerShell'].filter((t) => !asks(c, t) || !loads(c, t)).map((t) => `${t}: ${c} asks=${asks(c, t)} loads=${loads(c, t)}`));
    expect(wrong).toEqual([]);
  });

  it('PASS: read and local commands pass both', () => {
    const wrong = PASS.flatMap((c) => ['Bash', 'PowerShell'].filter((t) => asks(c, t) || loads(c, t)).map((t) => `${t}: ${c} asks=${asks(c, t)} loads=${loads(c, t)}`));
    expect(wrong).toEqual([]);
  });

  it('MENTIONS: the known false asks ask without a rule load', () => {
    const state = MENTIONS.flatMap((c) => ['Bash', 'PowerShell'].map((t) => `${c} asks=${asks(c, t)} loads=${loads(c, t)}`));
    expect(state).toEqual(MENTIONS.flatMap((c) => [0, 1].map(() => `${c} asks=true loads=false`)));
  });

  it('GAPS: the known router misses are the ones named in the PR', () => {
    const state = GAPS.map(([c, t]) => `${c} asks=${asks(c, t)} loads=${loads(c, t)}`);
    expect(state).toEqual(GAPS.map(([c]) => `${c} asks=true loads=false`));
  });
});

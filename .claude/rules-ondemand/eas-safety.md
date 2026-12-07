# EAS and Expo safety

After `eas login`, the token on disk serves every session. EAS commands can spend money, publish an app or change the account.

## The gate
The `destructive-command-guard` hook is the gate. This text is not.
- Every `eas` command asks Dave, except the read list below. A new EAS verb asks too.
- An unattended session gets a deny, not an ask. A subagent may get an ask. Either way, give Dave the exact command to run. Do not retry it or reword it.
- Also asks: `expo start --tunnel` (a public URL), `expo login|register|logout`, `npx testflight`, `submit-expo-feedback`, `@expo/agent-cli`.
- `eas login`, `eas build:configure` and `eas update:configure` ask on purpose. Dave signs in himself.

## Read list (passes)
- `eas <name>:list`, `eas <name>:view`, but no `env:` or `secret:` verb: it can print secret values.
- `eas whoami`, `eas config`, `eas diagnostics`
- `eas help`, `eas --help`, `eas -h`, `eas --version`, `eas -v`

## Text that names a command
The guard also reads the raw text. Any command that names `eas` or `expo` with an outward word asks: a commit message, a search, a note. For commit and PR text, write a file, then `git commit -F <path>` or `gh ... --body-file <path>`. For a search, use the Grep tool. In a bypass session an ask is a deny: put a lane note or message in a file, or name the card id (`expo-eas-gate` is not a whole word).

## Local work (passes)
`npx expo start`, `npx expo export`, `npx expo prebuild`, `npx expo install`, `npx create-expo-app`.

## Before you ask Dave
1. Run `eas whoami` for the account.
2. Name the project and the profile.
3. Say what the command costs or publishes, and the target (internal, store, production).

## Never
- Do not hide a call from the guard: no npm script, alias, variable or direct path to the CLI's `bin/run`.
- Do not print or copy `EXPO_TOKEN` or the Expo state file.
- A block is a finding. Do not use another runner or shell to get around it.

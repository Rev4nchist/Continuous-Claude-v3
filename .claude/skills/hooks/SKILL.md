---
name: hooks
description: 'Use when writing or changing a hook under .claude/hooks: the TypeScript source, the build to dist, registration and tests.'
metadata:
  user-invocable: false
---

# Hook Development Rules

When working with files in `.claude/hooks/`:

## Pattern
TypeScript source in `.claude/hooks/src/<name>.ts` builds to `.claude/hooks/dist/<name>.mjs`. Claude Code runs the built file with `node`. No shell wrapper and no `tsx` run at hook time.

## Build and Run
```powershell
Push-Location -LiteralPath '<repo>/.claude/hooks'
npm run build
Pop-Location
```
The build writes a run record in the run lock but does not stop a second build. Run one build at a time. Run it in the repo, never in `~/.claude/hooks`. `Pop-Location` returns you to the repo root, where the test command below expects to run. Registration (below) points `node` at `dist/<name>.mjs`.

## TypeScript Handler Pattern
```typescript
interface HookInput {
  // Event-specific fields
}

async function main() {
  const input: HookInput = JSON.parse(await readStdin());

  // Process input

  const output = {
    result: 'continue',  // or 'block'
    message: 'Optional system reminder'
  };

  console.log(JSON.stringify(output));
}
```

## Hook Events
- **PreToolUse** - Before tool execution (can block)
- **PostToolUse** - After tool execution
- **UserPromptSubmit** - Before processing user prompt
- **PreCompact** - Before context compaction
- **SessionStart** - On session start/resume/compact
- **Stop** - When agent finishes

## Testing
Test a hook manually: build it, then pipe a real payload into the built file:
```powershell
Get-Content payload.json -Raw | node .claude/hooks/dist/<name>.mjs
```

A bare worktree gets `pg` through the shared resolver (scripts/lib/resolve-deps.mjs) and NODE_PATH. The shared store link (`.claude/worktrees/node_modules`) serves vitest, the hooks build and the bins from every nested worktree. Run `node scripts/worktree/shared-deps.mjs --check` in the primary. The one-time `--apply` needs Dave's yes. Run it in the primary, never in a worktree. pre-pr names a missing package in one ENV line.

Use the hand junction only for a worktree outside the primary. Link `.claude/hooks/node_modules` to the primary checkout's copy. Do not run `npm install` there. Run the command from the worktree root and replace `<primary>` with the primary checkout path:
- Windows: `New-Item -ItemType Junction -Path .claude\hooks\node_modules -Target <primary>\.claude\hooks\node_modules`
- macOS or Linux: `ln -s <primary>/.claude/hooks/node_modules .claude/hooks/node_modules`

The build uses `--preserve-symlinks`. With a Windows junction and this repo's flat npm `node_modules`, the link changes no `dist/*.mjs` file. The POSIX symlink case is untested. After a worktree build, check `git status` for `dist/` changes.

## Registration
Register a hook in `.claude/settings.json.template`. `{{CLAUDE_HOME}}` is the template token: the render fills it when it writes `~/.claude/settings.json`. Applying the registration to the live file needs Dave's yes (`apply-registrations.mjs --apply --only <hook>`):
```json
{
  "hooks": {
    "EventName": [{
      "matcher": ["pattern"],  // Optional
      "hooks": [{
        "type": "command",
        "command": "node",
        "args": ["{{CLAUDE_HOME}}/hooks/dist/hook.mjs"]
      }]
    }]
  }
}
```

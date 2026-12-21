---
name: second-opinion
description: "Gets a reviewer's check at a decision point (Opus high; Fable only on 'Fable pass' or 'Fable review'). Use when the user says 'second opinion', 'advisor pass', 'Fable pass' or 'Fable review', or on multi-step work before an approach, after a repeated error, or before a done claim."
---

# Second opinion

The Claude Code advisor tool is deprecated and turns off for this account. This skill takes its
three call points. A read-only reviewer at Opus high effort checks the work from an evidence brief.

The `/advisor` command is built in. It does not load this skill. Dave's words for this skill are
"second opinion" or "advisor pass", and "Fable pass" or "Fable review" for the Fable pass below.

## When

| Point | Agent | Ask it |
|---|---|---|
| Before the approach (after orientation, before the first edit) | `plan-reviewer` | Is this the right approach? What does the plan miss? |
| An error comes back twice, or the approach does not converge | `debug-agent` | What is the root cause? What did I not check? |
| Before a done claim (after the work is durable: file written, commit made) | `critic` | Does the evidence prove the ask? What is broken or untested? |

All three are `model: opus`, `effort: high` (`.claude/agents/<name>.md`). Only `critic` is read-only
by its tools (Read, Grep, Glob). `plan-reviewer` has Bash; `debug-agent` has Bash and Write. Tell each
one in the prompt: "Review only. Do not edit, write or commit."
Skip the check on a short task where the next step comes straight from a tool result.

## Fable pass

Run it only when Dave says "Fable pass" or "Fable review". A topic alone never starts it.
Spawn `critic` with `model: fable` at every point: the Agent tool `model` parameter, or in a Workflow script
`agent(prompt, { agentType: 'critic', model: 'fable', effort: 'high' })`. `critic` is read-only (Read, Grep, Glob)
and has `effort: high`. A probe ran it as claude-fable-5-2 at effort high.
A Fable pass never uses `plan-reviewer` or `debug-agent`: they have Bash. Put the point's question in the brief
instead: the plan question before the approach, the root-cause question after a repeated error.
Follow steps 1, 2, 4 and 5 below. In step 3 the table and the opus form do not apply.
Fable bills to plan limits. A pass costs more than an Opus `critic` (median about 2.57 USD against 1.24 USD,
from 27 Fable subagent runs; source: the Fable proposal in `.claudedocs/e2e-advisor-replacement/`).

## Steps

1. Make the work durable first. A review can outlive the session.
2. Write the evidence brief to `.claude/cache/e2e/<date>-second-opinion-<slug>.md` in the session's
   own folder. That folder is gitignored, and `land-pr.ps1` copies it out before it removes a worktree.
   Use the form below. The reviewer reads the files you name. It does not see your transcript, so the
   brief must carry what you tried and dropped.
   Before done: also run `git diff <base>` (base against the working tree, so work you were told not to
   commit is in it). Save its output with the Write tool to `.claude/cache/e2e/<date>-second-opinion-<slug>.diff`
   and list that file under "Files to read". Never use `git diff --output`: it writes to any path.
   If a write under `.claude/` is refused (a protected folder in a `claude -p` run), put the brief and
   the diff text in the reviewer's prompt instead, and say so in your report. Name each untracked file from `git status --short` there too: `git diff` leaves them out.
   `critic` has no Bash: never name a command for it to run.
3. Spawn the agent for the point (table above). Prompt: "Review only. Do not edit, write or commit.
   Read the brief at <full path>. Read the files it names. Answer the question in it. Give findings
   with file:line, most severe first."
   In a Workflow script: `agent(prompt, { agentType: '<name>', model: 'opus', effort: 'high' })`.
4. Weigh the answer. Fix what it proves. If it conflicts with evidence you hold, do not switch in
   silence: spawn it once more with the conflict stated ("I found X at file:line; you say Y").
5. Append the verdict and what you did to the brief. Name the brief path in your report.

## Brief form

```markdown
# Second opinion: <task in one line>
Point: before-approach | repeated-error | before-done
Ask: <the user's request, in their words>
Stop point: <the user's literal stop point>
Plan or change: <the approach, or the head sha plus the path of the .diff file>
Files to read: <full paths, with line ranges>
Evidence: <commands run and their output lines; test counts>
Tried and dropped: <each dead end and why>
Doubts: <what you are least sure of>
Question: <one question for the reviewer>
```

## Cost

A `critic` run costs less than an advisor call did (measured medians: about 1.24 USD against 1.76 USD).
Source: the cost file in `.claudedocs/e2e-advisor-replacement/` of the primary checkout.

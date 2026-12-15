---
name: counsel-package
description: Packages the work since the last send into a gitignored packet for the T3 counsel session and prints one line to paste. Use when Dave types /counsel-package in the seat session.
disable-model-invocation: true
argument-hint: "[day | sent | <card-id>]"
---

# /counsel-package

Dave types `/counsel-package` in the program seat session. The skill asks what to send, builds one packet file, scans it and prints one line for Dave to paste in T3 Code. It never sends anything by tool. Dave's paste is the send.

Card: `counsel-package`. Design: the `counsel-command-design` file in `.claudedocs/coordination/`. Dave's rulings in the card scope win over the design: the command name is `/counsel-package`, the bench is always the full bench, and HIGH and CRITICAL cards go alone.

## Arguments

- none: the window is the time since the last confirmed send.
- `day`: the window is the whole work day.
- `<card-id>`: skip question 1 and package that card.
- `sent`: run the step 5 script with `--mark-sent` (and the packet names Dave pasted). Ask nothing.
- a path ending `.md`: Dave typed the T3 line in the wrong window. Print "Paste this line in T3 Code" and stop.

## Steps

0. Seat check. Run `node C:/Users/dkhay/.claude/scripts/lane.mjs whoami`. If this session does not hold `re-program`, stop and say so. The skill is project scope, so a T3 thread in this repo can load it too.
1. Run `git fetch fork` as its own step.
2. Run the collector as a numbered Bash step: `node C:/Users/dkhay/continuous-claude/scripts/coordination/counsel-candidates.mjs --json` (add `--day` for the day window). Never use `!` injection. Exit 2 is a git failure: print its stderr line and stop; it is not "no candidates".
3. Empty list: ask nothing. Print "Nothing new since <time>. Type /counsel-package day for the whole day." and stop. A prepared packet that waits for a paste shows as one line: "Packet <name> waits for your paste."
4. Ask Dave in one AskUserQuestion call with three questions. Pass each text exactly as the collector gives it. A closed dialog writes nothing.
   - Send (header `Send`): what to send. First option: all new LOW to ELEVATED work in one batch (Recommended; only when two or more candidates fit). Then one option per HIGH or CRITICAL card, each alone. With one candidate the options are that card (Recommended) and `Send nothing`. Labels are card ids only.
   - Lens (header `Lens`): Suggested per card (Recommended), Red team, Code and tests, Architecture and plan.
   - Depth (header `Depth`): Full diff inline (Recommended), Risk files only, Summary and file list, Plan and evidence only.
   There is no Bench question. The bench is always the full bench: no vendor limit. The secret scan still runs.
5. Write the choice JSON (lens and depth are the option labels, without " (Recommended)") to the scratchpad. Run `node C:/Users/dkhay/continuous-claude/scripts/coordination/counsel-packet.mjs --choice <file>`. The script, not the model, inlines the diff, runs the scans, writes the packet once and appends one `prepared` row to `~/.claude/state/counsel/sends.jsonl`.
6. Print every `/counsel <full packet path>` line the script prints. Print one line naming the Neon thread in T3 Code. Print one line: "After you paste it, type /counsel-package sent".

## Rules

- One packet name is never written twice. An existing name is an error.
- A scan hit, a credential path in the diff or a listed id stops the build and leaves no packet file. Report the scan line to Dave.
- Never print a PR number or a sha in a question.
- Never edit `t3-advisory-guard.ts`, `t3-to-seat.mjs`, `brief-header.mjs`, `AGENTS.md`, the sub2 folder or the T3 counsel skill.
- A head that already has a confirmed pass is not a candidate. The T3 skill allows one pass per head.

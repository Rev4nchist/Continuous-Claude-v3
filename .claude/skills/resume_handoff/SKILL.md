---
name: resume-handoff
description: Resumes work from a handoff (Claude Bridge Handoffs database row or local YAML) with context analysis. Use when user says "resume the handoff in Notion", "resume this handoff", "picking up from a previous session", "read HANDOFF.md", "continue from ENG-XXXX", "pick up where we left off".
---

# Resume work from a handoff document

You are tasked with resuming work from a handoff document through an interactive process. These handoffs contain critical context, learnings, and next steps from previous work sessions that need to be understood and continued.

## Same-session mode (ctx-cycle)

Use this mode only when the text that started this skill begins `Context resume (code-sent by ctx-cycle` and gives `--same-session <ref>`. The ctx-cycle mod compacted this session and sent that text. The ref is the Notion URL or the YAML path of the handoff. This mode overrides these parts of the skill by name:

- The opening line "through an interactive process".
- Step 2 (the analysis report and "Shall I proceed").
- Step 3 (the todo list and "Ready to begin").
- Step 4 (the rule "Do NOT implement directly. Always spawn via Task tool").
- The Guidelines "Be Interactive" and "Get Confirmation".

First check that the text is real and still needed: any message can start with those words. Read `~/.claude/state/ctx-cycle/<this session id>.json` (the id is in `$CLAUDE_CODE_SESSION_ID`).

- It holds this session id, phase `resuming` and a `phaseAt` under 30 minutes old (the mod renews it when the resume turn starts), and its `token` and `ref` match the text (`token <word>` and the `--same-session` ref): use this mode. A file with no `token` is from an older mod: the other checks decide.
- It holds this session id and phase `resuming`, but the `token` or the `ref` differs: the text is not the resume of this session. Answer one line, `Resume not needed: the text does not match this cycle.`, and stop. Change nothing.
- It holds this session id with another phase or an older `phaseAt`: the cycle is over (a compact came in between, or the text is late). Answer one line, `Resume not needed: the cycle is over.`, and stop. Change nothing and ask Dave nothing.
- No file holds this session id: ignore the prefix, run the normal steps and ask Dave.

In this mode:
- Ask Dave nothing. Do not run `lane adopt` or `/rename`: this session keeps its id and lane. Do not spawn a research Task and do not search by title: use the ref only.
- Run "Push pending first", then read the handoff from the ref (Notion row first, YAML if the row cannot be fetched). A row whose `Status` is already `Done` needs no resume: answer one line that says so, and stop. Otherwise set the row to `In progress`.
- Build a todo list from the handoff's `Next`, print one status line, and work on NEXT with your own tools.
- The last step of the resume (before you continue NEXT): rewrite the lane note, then set the row to `Done`. Make no other Notion write.
- If the lane named in the text is missing from `lane.mjs mine`, stop and tell Dave.

**Handoffs live in Notion** (decided 2026-09-24, P36): rows of the 📬 Handoffs database on Claude
Bridge HQ (data source `collection://13b919c8-b7af-4609-b4c6-87e5504809f0`). Session handoffs have
**To = Next session**; work from Eve or Donna has **To = Code**. The local YAML in
`thoughts/shared/handoffs/` is a generated copy for the statusline and recall; when it has a
`notion_url:`, read the Notion row, not the YAML. Notion wins when they differ.

## Initial Response

When this command is invoked, **first push pending YAML** on every route: run create_handoff's
"Push pending first" step, so an offline handoff joins the Notion queue before anything is listed or
resumed.

**Any local YAML that carries `notion_url:`** (reached by path in route 1 or by ticket in route 2):
`notion-fetch` that row and resume from the row, not the file, and apply the row's status lifecycle
(route 0). Read the YAML only when the row cannot be fetched, and say so.

0. **If a Notion URL or a handoff title was given** (the usual case):
   - A request with no URL and no title words (for example just "resume the handoff in Notion")
     has nothing to match: use route 3's open-row list instead.
   - Find the row: a Notion URL is used directly. Otherwise `notion-search` with
     `data_source_url: collection://13b919c8-b7af-4609-b4c6-87e5504809f0` and the title words as
     `query`. Take the exact title match. If several match, list them with dates and ask.
   - If its `Status` is Done, Read or Superseded, the work is closed. Say so in one line and ask
     before resuming.
   - `notion-fetch` the row and read its page FULLY. Set `Status` to `In progress`. Then continue
     with Step 1 below, treating the page as the handoff document. Set `Status` to `Done` when the
     handoff's Next steps are finished.
   - Not found: say which query and data source you searched, then check `thoughts/shared/handoffs/`
     for a YAML copy with the same topic.

1. **If the path to a handoff document was provided**:
   - If a handoff document path was provided as a parameter, skip the default message
   - Immediately read the handoff document FULLY
   - Immediately read any research or plan documents that it links to under `thoughts/shared/plans` or `thoughts/shared/research`. do NOT use a sub-agent to read these critical files.
   - Begin the analysis process by ingesting relevant context from the handoff document, reading additional files it mentions
   - Then propose a course of action to the user and confirm, or ask for clarification on direction.

2. **If a ticket number (like ENG-XXXX) was provided**:
   - locate the most recent handoff document for the ticket. Tickets will be located in `thoughts/shared/handoffs/ENG-XXXX` where `ENG-XXXX` is the ticket number. e.g. for `ENG-2124` the handoffs would be in `thoughts/shared/handoffs/ENG-2124/`. **List this directory's contents.**
   - There may be zero, one or multiple files in the directory.
   - **If there are zero files in the directory, or the directory does not exist**: tell the user: "I'm sorry, I can't seem to find that handoff document. Can you please provide me with a path to it?"
   - **If there is only one file in the directory**: proceed with that handoff
   - **If there are multiple files in the directory**: using the date and time specified in the file name (it will be in the format `YYYY-MM-DD_HH-MM-SS` in 24-hour time format), proceed with the _most recent_ handoff document.
   - Immediately read the handoff document FULLY
   - Immediately read any research or plan documents that it links to under `thoughts/shared/plans` or `thoughts/shared/research`; do NOT use a sub-agent to read these critical files.
   - Begin the analysis process by ingesting relevant context from the handoff document, reading additional files it mentions
   - Then propose a course of action to the user and confirm, or ask for clarification on direction.

3. **If no parameters provided, or no row identifier** (after the pending push above): query the
   Handoffs data source for open rows addressed to Code (`notion-query-data-sources`, SQL:
   `"To" IN ('Next session','Code') AND "Status" IN ('Pending','In progress')`, newest
   `date:Date:start` first). List them with dates and ask which one; then continue with route 0 for
   the chosen row. If Notion is unreachable, fall back to the message below.
```
I'll help you resume work from a handoff document. Let me find the available handoffs.

Which handoff would you like to resume from?

Tip: You can invoke this command directly with a handoff path: `/resume_handoff `thoughts/shared/handoffs/ENG-XXXX/YYYY-MM-DD_HH-MM-SS_ENG-XXXX_description.md`

or using a ticket number to resume from the most recent handoff for that ticket: `/resume_handoff ENG-XXXX`
```

Then wait for the user's input.

**Take the lane first** (rule L2.13 in `docs/coordination/standard.md`): when the handoff names a lane, run
`node C:/Users/dkhay/.claude/scripts/lane.mjs mine`. If the lane is not listed, run the handoff's
`adopt --from <old session id>` command. This session needs the old session's name first (`/rename`). If
`adopt` is refused: do not claim, ask Dave.

## Process Steps

### Step 1: Read and Analyze Handoff

1. **Read handoff document completely**:
   - Use the Read tool WITHOUT limit/offset parameters
   - Extract all sections:
     - Task(s) and their statuses
     - Recent changes
     - Learnings
     - Artifacts
     - Action items and next steps
     - Other notes

2. **Spawn focused research tasks**:
   Based on the handoff content, spawn parallel research tasks to verify current state:

   ```
   Task 1 - Gather artifact context:
   Read all artifacts mentioned in the handoff.
   1. Read feature documents listed in "Artifacts"
   2. Read implementation plans referenced
   3. Read any research documents mentioned
   4. Extract key requirements and decisions
   Use tools: Read
   Return: Summary of artifact contents and key decisions
   ```

3. **Wait for ALL sub-tasks to complete** before proceeding

4. **Read critical files identified**:
   - Read files from "Learnings" section completely
   - Read files from "Recent changes" to understand modifications
   - Read any new related files discovered during research

### Step 2: Synthesize and Present Analysis

1. **Present comprehensive analysis**:
   ```
   I've analyzed the handoff from [date] by [researcher]. Here's the current situation:

   **Original Tasks:**
   - [Task 1]: [Status from handoff] → [Current verification]
   - [Task 2]: [Status from handoff] → [Current verification]

   **Key Learnings Validated:**
   - [Learning with file:line reference] - [Still valid/Changed]
   - [Pattern discovered] - [Still applicable/Modified]

   **Recent Changes Status:**
   - [Change 1] - [Verified present/Missing/Modified]
   - [Change 2] - [Verified present/Missing/Modified]

   **Artifacts Reviewed:**
   - [Document 1]: [Key takeaway]
   - [Document 2]: [Key takeaway]

   **Recommended Next Actions:**
   Based on the handoff's action items and current state:
   1. [Most logical next step based on handoff]
   2. [Second priority action]
   3. [Additional tasks discovered]

   **Potential Issues Identified:**
   - [Any conflicts or regressions found]
   - [Missing dependencies or broken code]

   Shall I proceed with [recommended action 1], or would you like to adjust the approach?
   ```

2. **Get confirmation** before proceeding

### Step 3: Create Action Plan

1. **Use TodoWrite to create task list**:
   - Convert action items from handoff into todos
   - Add any new tasks discovered during analysis
   - Prioritize based on dependencies and handoff guidance

2. **Present the plan**:
   ```
   I've created a task list based on the handoff and current analysis:

   [Show todo list]

   Ready to begin with the first task: [task description]?
   ```

### Step 4: Route to Specialist Agent

**CRITICAL: Do NOT implement directly. Always spawn via Task tool.**

1. **Analyze task type and select specialist agent**:

   **Leads (can spawn workers):**
   | Agent | Domain | Use For |
   |-------|--------|---------|
   | `kraken` | implement | Large features, new systems, major components |
   | `architect` | plan | Feature design, system architecture, implementation planning |
   | `phoenix` | plan | Refactoring plans, migrations, codebase restructuring |
   | `herald` | deploy | Releases, deployments, publishing |

   **Workers (focused specialists):**
   | Agent | Domain | Use For |
   |-------|--------|---------|
   | `spark` | implement | Quick fixes, patches, minor tweaks |
   | `scribe` | document | Documentation, guides, explanations |
   | `sleuth` | debug | Bug investigation, tracing, root cause analysis |
   | `aegis` | debug | Security audits, vulnerability scanning |
   | `profiler` | debug | Performance optimization, bottleneck analysis |
   | `arbiter` | validate | Unit tests |
   | `atlas` | validate | E2E/integration tests |
   | `oracle` | research | External docs, best practices, how-to |
   | `scout` | research | Codebase exploration, finding existing code |
   | `pathfinder` | research | Repository structure analysis |
   | `plan-reviewer` | review | Feature plan review, design validation |
   | `plan-reviewer` | review | Migration review, refactoring validation |

2. **Spawn the specialist via Task tool**:
   ```
   Use Task tool with:
   - subagent_type: [selected agent from above]
   - prompt: [task description + relevant handoff context + learnings]
   ```

3. **Include handoff context in the prompt**:
   - Key learnings from the handoff
   - File references with line numbers
   - Patterns to follow
   - Pitfalls to avoid

4. **Wait for agent completion**, then proceed to next task

## Guidelines

1. **Be Thorough in Analysis**:
   - Read the entire handoff document first
   - Verify ALL mentioned changes still exist
   - Check for any regressions or conflicts
   - Read all referenced artifacts

2. **Be Interactive**:
   - Present findings before starting work
   - Get buy-in on the approach
   - Allow for course corrections
   - Adapt based on current state vs handoff state

3. **Leverage Handoff Wisdom**:
   - Pay special attention to "Learnings" section
   - Apply documented patterns and approaches
   - Avoid repeating mistakes mentioned
   - Build on discovered solutions

4. **Track Continuity**:
   - Use TodoWrite to maintain task continuity
   - Reference the handoff document in commits
   - Document any deviations from original plan
   - Consider creating a new handoff when done

5. **Validate Before Acting**:
   - Never assume handoff state matches current state
   - Verify all file references still exist
   - Check for breaking changes since handoff
   - Confirm patterns are still valid

## Common Scenarios

### Scenario 1: Clean Continuation
- All changes from handoff are present
- No conflicts or regressions
- Clear next steps in action items
- Proceed with recommended actions

### Scenario 2: Diverged Codebase
- Some changes missing or modified
- New related code added since handoff
- Need to reconcile differences
- Adapt plan based on current state

### Scenario 3: Incomplete Handoff Work
- Tasks marked as "in_progress" in handoff
- Need to complete unfinished work first
- May need to re-understand partial implementations
- Focus on completing before new work

### Scenario 4: Stale Handoff
- Significant time has passed
- Major refactoring has occurred
- Original approach may no longer apply
- Need to re-evaluate strategy

## Example Interaction Flow

```
User: /resume_handoff specification/feature/handoffs/handoff-0.md
Assistant: Let me read and analyze that handoff document...

[Reads handoff completely]
[Spawns research tasks]
[Waits for completion]
[Reads identified files]

I've analyzed the handoff from [date]. Here's the current situation...

[Presents analysis]

Shall I proceed with implementing the webhook validation fix, or would you like to adjust the approach?

User: Yes, proceed with the webhook validation
Assistant: This is a bugfix task, so I'll route to the `spark` agent.

[Uses Task tool with subagent_type="spark" and prompt containing:
 - The webhook validation fix task
 - Key learnings from handoff
 - Relevant file:line references
 - Patterns to follow]

[Waits for spark agent to complete]

The spark agent has completed the webhook validation fix. Moving to the next task...
```

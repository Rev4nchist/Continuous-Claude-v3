#!/usr/bin/env node
/**
 * UserPromptSubmit hook, card compact-auto-handoff. After the dispatcher stopped an automatic compact, this tells the
 * model one time to write the handoff. After a tool call periodic-extract gives the same notice. It says nothing in a
 * subagent, and nothing when there is no mark.
 */
import * as fs from 'fs';
import * as os from 'os';
import { takeNotice } from './shared/handoff-due.js';

function main(): void {
  const input = JSON.parse(fs.readFileSync(0, 'utf8')) as { session_id?: string; agent_id?: string; hook_event_name?: string };
  if (input.agent_id) return;
  const text = takeNotice(process.env.CCV3_USER_HOME || os.homedir(), String(input.session_id ?? ''));
  const hookEventName = input.hook_event_name === 'UserPromptSubmit' ? 'UserPromptSubmit' : 'PostToolUse';
  if (text) process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } })}\n`);
}

try { main(); } catch { /* a fault here says nothing */ }

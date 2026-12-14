/**
 * hook-hotpath-cuts PR-B. `sessions.last_activity_at` was stamped by periodic-extract, which ran on every tool call.
 * After its retirement the stamp comes from the hooks that already run for a tool, plus one small hook for the rest.
 * The NEVER line of the card: no tool call may stop stamping, the next new tool included.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, '..', '..', 'dist');
const TEMPLATE = join(HERE, '..', '..', '..', 'settings.json.template');

/** The hooks that stamp the session, each with one tool it runs for. */
const TOUCHERS = {
  'session-activity-touch': 'SendMessage',
  'lane-context': 'Bash',
  'bus-tool-populator': 'Read',
  'mcp-activity-tracker': 'mcp__server__tool',
} as const;

const TOOLS = [
  'Read', 'Grep', 'Bash', 'PowerShell', 'Edit', 'Write', 'Task', 'Agent', 'mcp__server__tool',
  'SendMessage', 'ListAgents', 'ToolSearch', 'Glob', 'TaskStop', 'ArtifactData', 'Monitor', 'NotebookEdit',
  'AToolThatDoesNotExistYet',
];

interface Group { matcher?: string; hooks: Array<{ args?: string[] }> }
const postToolUse: Group[] = JSON.parse(readFileSync(TEMPLATE, 'utf8')).hooks.PostToolUse;

/** Claude Code reads a matcher as a whole-name regex; none, empty and "*" match every tool. */
const matches = (matcher: string | undefined, tool: string): boolean =>
  !matcher || matcher === '*' || new RegExp(`^(?:${matcher})$`).test(tool);

const hookNames = (group: Group): string[] =>
  group.hooks.flatMap((h) => (h.args ?? []).join(' ').match(/([a-zA-Z0-9-]+)\.mjs/)?.[1] ?? []);

const registeredFor = (tool: string): string[] =>
  postToolUse.filter((g) => matches(g.matcher, tool)).flatMap(hookNames);

describe('PostToolUse registrations keep every tool stamping', () => {
  it.each(TOOLS)('%s reaches a hook that stamps the session', (tool) => {
    expect(registeredFor(tool).filter((name) => name in TOUCHERS)).not.toEqual([]);
  });

  it('the small touch hook runs for a tool no other stamping hook covers, and not beside them', () => {
    expect(registeredFor('AToolThatDoesNotExistYet')).toContain('session-activity-touch');
    for (const tool of ['Read', 'Grep', 'Bash', 'PowerShell', 'Edit', 'Write', 'Task', 'Agent', 'mcp__server__tool']) {
      expect(registeredFor(tool), tool).not.toContain('session-activity-touch');
    }
  });

  it('mcp-activity-tracker runs for MCP tools only', () => {
    expect(registeredFor('mcp__server__tool')).toContain('mcp-activity-tracker');
    for (const tool of ['Bash', 'Read', 'SendMessage']) expect(registeredFor(tool), tool).not.toContain('mcp-activity-tracker');
  });

  it('periodic-extract is registered nowhere', () => {
    expect(readFileSync(TEMPLATE, 'utf8')).not.toContain('periodic-extract');
  });
});

describe('each built hook stamps the session', () => {
  let home: string;
  beforeAll(() => { home = mkdtempSync(join(tmpdir(), 'touch-')); });
  afterAll(() => { rmSync(home, { recursive: true, force: true }); });

  /** Runs one built hook in a temp home, temp folder and dead database. True when its throttle file appeared. */
  function stamps(hook: string, tool: string, event = 'PostToolUse'): boolean {
    const session = `touch-${hook}-${event}`;
    const dead = 'postgresql://nobody@127.0.0.1:1/none';
    const res = spawnSync(process.execPath, [join(DIST, `${hook}.mjs`)], {
      input: JSON.stringify({ session_id: session, hook_event_name: event, tool_name: tool, tool_input: {}, tool_response: {}, cwd: home }),
      encoding: 'utf8',
      timeout: 20_000,
      cwd: home,
      env: {
        ...process.env, HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home, CLAUDE_PROJECT_DIR: home,
        CONTINUOUS_CLAUDE_DB_URL: dead, DATABASE_URL: dead, OPC_POSTGRES_URL: dead,
      },
    });
    expect(res.status, `${hook}: ${res.stderr}`).toBe(0);
    return existsSync(join(home, `claude-session-touch-${session}.json`));
  }

  it.each(Object.entries(TOUCHERS))('%s stamps on a %s call', (hook, tool) => {
    expect(existsSync(join(DIST, `${hook}.mjs`))).toBe(true);
    expect(stamps(hook, tool)).toBe(true);
  }, 30_000);

  // cursor-agent sends camelCase event names: the review engine must leave no trace in the sessions table.
  it.each(Object.entries(TOUCHERS))('%s does not stamp under the review engine', (hook, tool) => {
    expect(existsSync(join(DIST, `${hook}.mjs`))).toBe(true);
    expect(stamps(hook, tool, 'postToolUse')).toBe(false);
  }, 30_000);

  // last_activity_at measures the agent working; a prompt is the person typing and already moves last_heartbeat.
  it('lane-context does not stamp on a prompt', () => {
    expect(stamps('lane-context', '', 'UserPromptSubmit')).toBe(false);
  }, 30_000);
});

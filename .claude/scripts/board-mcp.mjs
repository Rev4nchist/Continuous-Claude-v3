#!/usr/bin/env node
/** Stable home entry. The primary checkout owns the package and starts the server. */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

try {
  const home = process.env.CCV3_USER_HOME?.trim() || homedir();
  const target = join(home, 'continuous-claude', 'scripts', 'coordination', 'board-mcp.mjs');
  const { main } = await import(pathToFileURL(target).href);
  await main();
} catch {
  process.stderr.write('ENV: board MCP primary checkout unavailable\n');
  process.exitCode = 2;
}

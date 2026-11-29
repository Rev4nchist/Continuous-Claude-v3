import 'server-only';

import { homedir } from 'node:os';
import { join } from 'node:path';

import { parsePlainLines, type PlainLinesRead } from '@/lib/plain-lines-parse';

import { readSmallFile } from './small-file';

/**
 * The plain line file of the Work tab (card aos-plain-lines), read only: ~/.claude/state/plain-lines/lines.json, written by
 * scripts/coordination/plain-lines.mjs. A test points AGENTIC_OS_PLAIN_LINES_FILE at a fixture. A missing file is normal; a bad one is one
 * problem line on the page and every card then says "No plain line yet".
 */

const MAX_BYTES = 2 * 1024 * 1024;

export function plainLinesPath(): string {
  return process.env.AGENTIC_OS_PLAIN_LINES_FILE || join(homedir(), '.claude', 'state', 'plain-lines', 'lines.json');
}

export async function readPlainLines(): Promise<PlainLinesRead> {
  const file = await readSmallFile(plainLinesPath(), MAX_BYTES);
  return parsePlainLines(file.text);
}

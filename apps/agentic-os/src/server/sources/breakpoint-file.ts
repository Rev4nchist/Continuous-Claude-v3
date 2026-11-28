import 'server-only';

import { homedir } from 'node:os';
import { join } from 'node:path';

import { parseBreakpointAt } from '@/lib/compacts';

import { readSmallFile } from './small-file';

/**
 * The breakpoint file of one session (card agentic-os-redesign, Phase D card 2b). The PreCompact hook writes
 * ~/.claude/state/breakpoint/<session uuid>.md at each compact; its session line holds the compact time (parseBreakpointAt).
 * Read only. The session id comes from the lane table, never from a request, and is checked as a uuid before it becomes part of a path,
 * so no value can step out of the folder. Only the time leaves this file: the rest is decisions and notes, free text.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 256 * 1024;

/** A test points the env at a fixture folder. */
export function breakpointDir(): string {
  return process.env.AGENTIC_OS_BREAKPOINT_DIR || join(homedir(), '.claude', 'state', 'breakpoint');
}

/** Epoch milliseconds of the last compact of the session, or null when the id is not a uuid, the file is missing or unusable, or its time is bad. */
export async function readBreakpointAtMs(sessionId: string): Promise<number | null> {
  if (!UUID.test(sessionId)) return null;
  const file = await readSmallFile(join(breakpointDir(), `${sessionId}.md`), MAX_BYTES);
  return file.text ? parseBreakpointAt(file.text) : null;
}

/**
 * transcript-tail: card context-ask-50. Read the tail of a transcript and the context size of the MAIN thread.
 * A new module on purpose: the PreCompact dispatcher keeps its own private readTail (card NEVER list), so this one is a copy
 * with a byte count, plus a reader that skips subagent (isSidechain) rows. Fails to null, never throws.
 */
import * as fs from 'node:fs';
import { contextTokensOf } from './precompact-signals.js';

export const TAIL_BYTES = 4 * 1024 * 1024;

export function readTail(file: string | undefined, bytes: number = TAIL_BYTES): string | null {
  if (!file) return null;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, bytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf-8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

/** Tokens of the last main-thread usage row: input + cache read + cache creation. Null when none. Sidechain rows are dropped first. */
export function mainContextTokens(text: string): number | null {
  const main = text.split('\n').filter((l) => !/"isSidechain"\s*:\s*true/.test(l)).join('\n');
  return contextTokensOf(main);
}

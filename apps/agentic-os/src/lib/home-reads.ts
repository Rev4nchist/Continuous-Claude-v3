import type { HomeRead } from './home-types';

/**
 * The memory of the reads of Home (card app-home-page): when each source was last read, and the one line for the server log when it goes away. PURE but for
 * that memory. A restart empties it: then Home says "not checked yet".
 */

/** `atMs`: when the data was made, for a file that another program writes. */
export type Good<T> = { value: T; partial?: boolean; atMs?: number };
/** `error`: what the read threw. `madeMs`: the time of data that is too old to use. */
export type Miss = { error?: unknown; madeMs?: number | null };

/** The class of an error, never its message: a message can hold a path or a query. */
const classOf = (error: unknown): string => (error instanceof Error ? error.constructor.name : 'no data');

export function createReadMemory(log: (line: string) => void = console.error) {
  const lastOk = new Map<string, number>();
  const wasRead = new Set<string>();
  return {
    /**
     * One read of the source `name`. `good` is null when it was not read. The log gets a line only when the read before it was good: each open tab asks
     * again and again.
     */
    readOf<T>(name: string, nowMs: number, good: Good<T> | null, miss: Miss = {}): HomeRead<T> {
      if (good === null) {
        if (wasRead.delete(name)) log(`/api/home: ${name} was not read (${classOf(miss.error)})`);
        return { ok: false, lastOkMs: miss.madeMs ?? lastOk.get(name) ?? null };
      }
      const atMs = good.atMs ?? nowMs;
      lastOk.set(name, atMs);
      wasRead.add(name);
      return { ok: true, value: good.value, atMs, partial: good.partial ?? false };
    },
  };
}

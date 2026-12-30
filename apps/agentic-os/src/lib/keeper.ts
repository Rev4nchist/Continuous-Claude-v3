export type Keep<T> = (read: () => Promise<T>) => Promise<T>;

/** Longer than any good read of this app: the slowest one took 53 seconds, on a full computer (2026-12-30). A shorter limit starts a second read beside it. */
const READ_MAX_MS = 90_000;

/**
 * One kept value. Calls at the same time share one read. A good value stays for `keepMs` after it came, a failed read is not kept, and a read that does not
 * end gives its place to a new one after READ_MAX_MS. When the clock goes back behind the start of the read, its age is not known, so it is read again.
 * PURE but for that value.
 */
export function keeper<T>(now: () => number, keepMs: number): Keep<T> {
  let entry: { value: Promise<T>; from: number; until: number } | null = null;
  return (read) => {
    if (entry !== null && now() >= entry.from && now() < entry.until) return entry.value;
    const from = now();
    const mine = { value: read(), from, until: from + READ_MAX_MS };
    entry = mine;
    mine.value.then(() => { mine.until = now() + keepMs; }, () => { if (entry === mine) entry = null; });
    return mine.value;
  };
}

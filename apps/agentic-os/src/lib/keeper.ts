export type Keep<T> = (read: () => Promise<T>) => Promise<T>;

/** One kept value. Calls at the same time share one read. A good value stays for `keepMs` after it came, a failed read is not kept. PURE but for that value. */
export function keeper<T>(now: () => number, keepMs: number): Keep<T> {
  let entry: { value: Promise<T>; until: number } | null = null;
  return (read) => {
    if (entry !== null && now() < entry.until) return entry.value;
    const mine = { value: read(), until: Infinity };
    entry = mine;
    mine.value.then(() => { mine.until = now() + keepMs; }, () => { if (entry === mine) entry = null; });
    return mine.value;
  };
}

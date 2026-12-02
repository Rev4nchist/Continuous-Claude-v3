/**
 * The facts cache of the Waiting for you home (card aos-home-poll-cache). PURE: the collector run and the clock are injected, so the timing
 * rules are tested without a server (e2e/facts-cache.spec.ts).
 *
 * The rule: a snapshot read never waits for the collector past the client's poll deadline (15 s, useLiveData). It serves the last facts at
 * once and refreshes in the background.
 *   fresh   (younger than freshMs)      the cached facts, no run
 *   stale   (older, under maxStaleMs)   the cached facts at once, and one refresh in the background, however many reads come
 *   cold    (no entry, or too old)      a run starts; the read waits for it at most coldWaitMs, then answers null ("not checked").
 *                                       The run goes on and fills the cache for the next read.
 * A failed run, a run with no facts (null or undefined) and a run that outlasts runLimitMs are never cached, and the next read tries again.
 * An entry older than maxStaleMs is not served: the home shows no as-of line, so old lane asks must not read as current.
 */

export type FactsCacheOptions = {
  /** One collector run. It may throw, never end, or give null. */
  run: () => Promise<unknown>;
  /** The clock in ms. Default Date.now. */
  now?: () => number;
  freshMs: number;
  maxStaleMs: number;
  coldWaitMs: number;
  /** A run that has not ended after this long is dropped, so a hung run cannot block the next one. Default: no limit. */
  runLimitMs?: number;
};

export type FactsCache = { read: () => Promise<unknown> };

type Entry = { at: number; facts: unknown };

export function createFactsCache(options: FactsCacheOptions): FactsCache {
  const now = options.now ?? Date.now;
  let entry: Entry | null = null;
  let running: Promise<unknown> | null = null;

  /** One run at a time: a read that finds one running shares it. Resolves with the facts, or null. Never rejects. */
  const refresh = (): Promise<unknown> => {
    if (running !== null) return running;
    const settled = new Promise<unknown>((resolve) => {
      let done = false;
      let limit: ReturnType<typeof setTimeout> | undefined;
      const finish = (value: unknown) => {
        if (done) return;
        done = true;
        if (limit !== undefined) clearTimeout(limit);
        resolve(value ?? null);
      };
      if (options.runLimitMs !== undefined) limit = setTimeout(() => finish(null), options.runLimitMs);
      Promise.resolve()
        .then(() => options.run())
        .then(finish, () => finish(null));
    });
    const tracked = settled.then((facts) => {
      if (facts !== null) entry = { at: now(), facts };
      if (running === tracked) running = null;
      return facts;
    });
    running = tracked;
    return tracked;
  };

  return {
    async read() {
      const age = entry === null ? Infinity : now() - entry.at;
      if (entry !== null && age < options.freshMs) return entry.facts;
      if (entry !== null && age < options.maxStaleMs) {
        void refresh();
        return entry.facts;
      }
      const run = refresh();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cold = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), options.coldWaitMs);
      });
      try {
        return await Promise.race([run, cold]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}

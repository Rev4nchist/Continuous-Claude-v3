/**
 * Card agentic-os-app-health: a probe whose answer is cached for a time, and whose pending call is shared. PURE: the probe and the clock are injected.
 *
 * Why the pending call is kept (CLI run 1 minor, auto-start.ts:51): a cache set only after the probe ends lets two polls that overlap at a cold
 * start each run it. Here the second caller gets the first caller's promise.
 * A probe that throws (or returns a rejected promise) gives `fallback`, and the fallback is cached for the TTL like any answer, so the next call
 * after the TTL probes again. The pending promise is always cleared, so a failed probe never stays pending.
 * A clock that goes backward (now < the time of the cached answer) counts as no cached answer.
 */
export function createCachedProbe<T>(probe: () => Promise<T>, ttlMs: number, fallback: T): (nowMs: number) => Promise<T> {
  let answer: { atMs: number; value: T } | null = null;
  let pending: Promise<T> | null = null;

  const run = async (nowMs: number): Promise<T> => {
    let value: T;
    try {
      value = await probe();
    } catch {
      value = fallback;
    }
    answer = { atMs: nowMs, value };
    return value;
  };

  return (nowMs: number): Promise<T> => {
    if (answer !== null && nowMs >= answer.atMs && nowMs - answer.atMs < ttlMs) return Promise.resolve(answer.value);
    if (pending !== null) return pending;
    const started = run(nowMs).finally(() => {
      pending = null;
    });
    pending = started;
    return started;
  };
}

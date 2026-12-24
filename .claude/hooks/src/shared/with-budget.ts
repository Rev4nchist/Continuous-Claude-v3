/** `p`, or a rejection after `ms`. The abandoned promise is left to finish on its own; its late error is swallowed. */
export function withBudget<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); });
  p.catch(() => { /* the race reports it */ });
  return Promise.race([p, cap]).finally(() => { if (timer) clearTimeout(timer); });
}

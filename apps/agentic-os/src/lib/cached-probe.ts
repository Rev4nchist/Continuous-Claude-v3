/** Card agentic-os-app-health: stub so the RED run fails on assertions, not on a missing module. */
export function createCachedProbe<T>(_probe: () => Promise<T>, _ttlMs: number, _fallback: T): (nowMs: number) => Promise<T> {
  throw new Error('not built');
}

/**
 * Which script the server runs as the facts collector (card aos-home-poll-cache). PURE: the environment and the real path are arguments.
 *
 * AGENTIC_OS_COLLECT_SCRIPT makes the server run whatever script an env value names, so it is honoured ONLY in the test harness: when
 * AGENTIC_OS_E2E is "1" (set by playwright.config.ts for its dev server) or NODE_ENV is "test". A normal run, in development or production,
 * ignores it and runs the real collector. An empty value never overrides.
 */

export type CollectorScript = { path: string; overridden: boolean };

export function collectorScript(env: Record<string, string | undefined>, realPath: string): CollectorScript {
  const harness = env.AGENTIC_OS_E2E === '1' || env.NODE_ENV === 'test';
  const override = env.AGENTIC_OS_COLLECT_SCRIPT;
  if (harness && typeof override === 'string' && override !== '') return { path: override, overridden: true };
  return { path: realPath, overridden: false };
}

// The one case table for the ask rule (card ctx-auto-cycle, test D1). The mod's `decide` (model.ts) and the Stop-gate rule
// `decideHandoffAsk` (.claude/hooks/src/shared/handoff-ask.ts) both run it: a drift between the two copies fails one of the two tests.
// Pure data. No imports: the plugin cannot import outside its folder, and the hooks test reads this file by a relative path.

export type DecideCase = {
  name: string
  tokens: number | null | undefined
  level: 0 | 50 | 70
  window: number
  expect: { action: 'none' } | { action: 'rearm' } | { action: 'ask'; level: 50 | 70; pct: number }
}

const M = 1_000_000

export const DECIDE_CASES: readonly DecideCase[] = [
  { name: '30 percent, level 0: nothing', tokens: 300_000, level: 0, window: M, expect: { action: 'none' } },
  { name: '30 percent, level 50: re-arm', tokens: 300_000, level: 50, window: M, expect: { action: 'rearm' } },
  { name: '30 percent, level 70: re-arm', tokens: 300_000, level: 70, window: M, expect: { action: 'rearm' } },
  { name: '45 percent, level 0: nothing', tokens: 450_000, level: 0, window: M, expect: { action: 'none' } },
  { name: '49.9999 percent, level 0: nothing', tokens: 499_999, level: 0, window: M, expect: { action: 'none' } },
  { name: '50 percent, level 0: ask at 50', tokens: 500_000, level: 0, window: M, expect: { action: 'ask', level: 50, pct: 50 } },
  { name: '50 percent, level 50: nothing', tokens: 500_000, level: 50, window: M, expect: { action: 'none' } },
  { name: '60 percent, level 50: nothing', tokens: 600_000, level: 50, window: M, expect: { action: 'none' } },
  { name: '70 percent, level 50: ask at 70', tokens: 700_000, level: 50, window: M, expect: { action: 'ask', level: 70, pct: 70 } },
  { name: '70 percent, level 0: ask at 70', tokens: 700_000, level: 0, window: M, expect: { action: 'ask', level: 70, pct: 70 } },
  { name: '70 percent, level 70: nothing', tokens: 700_000, level: 70, window: M, expect: { action: 'none' } },
  { name: '95 percent, level 70: nothing', tokens: 950_000, level: 70, window: M, expect: { action: 'none' } },
  { name: 'null tokens, level 50: nothing, no re-arm', tokens: null, level: 50, window: M, expect: { action: 'none' } },
  { name: 'zero tokens, level 70: nothing, no re-arm', tokens: 0, level: 70, window: M, expect: { action: 'none' } },
  { name: 'negative tokens, level 50: nothing, no re-arm', tokens: -1, level: 50, window: M, expect: { action: 'none' } },
  { name: '200k window, 100k tokens, level 0: ask at 50', tokens: 100_000, level: 0, window: 200_000, expect: { action: 'ask', level: 50, pct: 50 } },
]

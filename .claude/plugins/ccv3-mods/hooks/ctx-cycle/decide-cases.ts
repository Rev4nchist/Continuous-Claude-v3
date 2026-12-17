// The case table for the ask rule (card ctx-auto-cycle, test D1). The mod's `decide` (model.ts) runs it.
// Run 2 (12-17): the levels are 40 (first ask), 60 (second ask) and 30 (re-arm), no longer 50, 70 and 40.
// Pure data. No imports.

export type DecideCase = {
  name: string
  tokens: number | null | undefined
  level: 0 | 40 | 60
  window: number
  expect: { action: 'none' } | { action: 'rearm' } | { action: 'ask'; level: 40 | 60; pct: number }
}

const M = 1_000_000

export const DECIDE_CASES: readonly DecideCase[] = [
  { name: '25 percent, level 0: nothing', tokens: 250_000, level: 0, window: M, expect: { action: 'none' } },
  { name: '29.9999 percent, level 40: re-arm', tokens: 299_999, level: 40, window: M, expect: { action: 'rearm' } },
  { name: '29.9999 percent, level 60: re-arm', tokens: 299_999, level: 60, window: M, expect: { action: 'rearm' } },
  { name: '30 percent, level 40: nothing (not under the re-arm line)', tokens: 300_000, level: 40, window: M, expect: { action: 'none' } },
  { name: '35 percent, level 0: nothing', tokens: 350_000, level: 0, window: M, expect: { action: 'none' } },
  { name: '39.9999 percent, level 0: nothing', tokens: 399_999, level: 0, window: M, expect: { action: 'none' } },
  { name: '40 percent, level 0: ask at 40', tokens: 400_000, level: 0, window: M, expect: { action: 'ask', level: 40, pct: 40 } },
  { name: '40 percent, level 40: nothing', tokens: 400_000, level: 40, window: M, expect: { action: 'none' } },
  { name: '50 percent, level 40: nothing', tokens: 500_000, level: 40, window: M, expect: { action: 'none' } },
  { name: '59.9999 percent, level 40: nothing', tokens: 599_999, level: 40, window: M, expect: { action: 'none' } },
  { name: '60 percent, level 40: ask at 60', tokens: 600_000, level: 40, window: M, expect: { action: 'ask', level: 60, pct: 60 } },
  { name: '60 percent, level 0: ask at 60', tokens: 600_000, level: 0, window: M, expect: { action: 'ask', level: 60, pct: 60 } },
  { name: '60 percent, level 60: nothing', tokens: 600_000, level: 60, window: M, expect: { action: 'none' } },
  { name: '95 percent, level 60: nothing', tokens: 950_000, level: 60, window: M, expect: { action: 'none' } },
  { name: 'null tokens, level 40: nothing, no re-arm', tokens: null, level: 40, window: M, expect: { action: 'none' } },
  { name: 'zero tokens, level 60: nothing, no re-arm', tokens: 0, level: 60, window: M, expect: { action: 'none' } },
  { name: 'negative tokens, level 40: nothing, no re-arm', tokens: -1, level: 40, window: M, expect: { action: 'none' } },
  { name: '200k window, 80k tokens, level 0: ask at 40', tokens: 80_000, level: 0, window: 200_000, expect: { action: 'ask', level: 40, pct: 40 } },
]

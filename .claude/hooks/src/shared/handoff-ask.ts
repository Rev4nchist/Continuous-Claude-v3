/**
 * handoff-ask: card context-ask-50. The pure rule for the third Stop-gate step.
 * At 50% of the 1M window a session asks Dave once to write a handoff. After "Not now" it asks once more at 70%.
 * A record level of 0, 50 or 70 says the highest threshold already asked. A positive count under 40% re-arms (level 0).
 * Null, zero and negative counts change nothing: an all-zero usage row must never re-arm the ask (critic high 1).
 * No I/O, no clock. The runner (handoff-ask-run.ts) reads the transcript and keeps the record.
 */

export const ASK_PCT = 50;
export const SECOND_PCT = 70;
export const REARM_PCT = 40;
/** The full 1M window (Dave, 12-11). One setting only: CCV3_CONTEXT_WINDOW. */
export const DEFAULT_WINDOW = 1_000_000;

export type AskLevel = 0 | 50 | 70;
export type AskDecision =
  | { action: 'none' }
  | { action: 'rearm' }
  | { action: 'ask'; level: 50 | 70; pct: number };

export function windowOf(env: Record<string, string | undefined>): number {
  const n = Number(env.CCV3_CONTEXT_WINDOW);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_WINDOW;
}

export function decideHandoffAsk({ tokens, level, window = DEFAULT_WINDOW }: { tokens: number | null; level: AskLevel; window?: number }): AskDecision {
  if (tokens === null || !Number.isFinite(tokens) || tokens <= 0) return { action: 'none' };
  const pct = (tokens / window) * 100;
  if (pct < REARM_PCT) return level === 0 ? { action: 'none' } : { action: 'rearm' };
  if (pct >= SECOND_PCT && level < SECOND_PCT) return { action: 'ask', level: 70, pct };
  if (pct >= ASK_PCT && level < ASK_PCT) return { action: 'ask', level: 50, pct };
  return { action: 'none' };
}

/** The Stop block reason: it tells the model to ask Dave one AskUserQuestion, and what each answer does. */
export function handoffAskReason(tokens: number, window: number = DEFAULT_WINDOW): string {
  const pct = Math.round((tokens / window) * 100);
  const k = Math.round(tokens / 1000);
  return (
    `Context is at ${pct}% (${k}k of ${Math.round(window / 1000)}k tokens). Ask Dave one AskUserQuestion now, before any other work. ` +
    `Header: "Ctx handoff". Question: "Context is at ${pct}% (${k}k of ${Math.round(window / 1_000_000)}M tokens). Write a handoff now? You then run /compact and paste the resume prompt." ` +
    `Option 1: "Yes, write handoff (Recommended)": Notion row + YAML, seat told, resume prompt printed. No second question. ` +
    `Option 2: "Not now": Ask again at 70%. ` +
    `On Yes run /create_handoff in Auto mode (no /rename ask, no artifact refresh, no outcome tap: pick the outcome yourself and give one reason). ` +
    `Send the seat HANDOFF DONE <lane> <head> <url> CTX ${pct}%. Print the resume prompt and end the turn. On Not now, carry on.`
  );
}

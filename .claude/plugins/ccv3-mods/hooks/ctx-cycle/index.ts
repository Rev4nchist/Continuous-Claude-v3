// ctx-cycle: card ctx-auto-cycle (plan v2: .claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md). One tap at 50 percent of the window runs the whole cycle in this session.
// Stage 1 (this file so far): the ask, the tap, the record, the owner variable, and the handoff text. The later stages (handoff check, compact, resume) follow in the same file.
// The record is the source of truth: $.store with a compare-and-set on every phase change, so a copy that a hot reload leaves behind cannot move a phase twice (probe P7).
// Pure parts and every constant are in model.ts. A plugin cannot import outside its folder, so the ask rule there is a copy of the Stop rule (test D1).
// Kill switches: CCV3_MODS_OFF=1 turns every mod off, CCV3_MOD_CTX_CYCLE_OFF=1 this one.
import type { EngineInterface, On } from 'claude-code'

import { canRearm, decide, guardDeferred, handoffText, recover, windowOf, type AskLevel, type CycleRecord } from './model'

const YES = 'Yes, run the cycle (Recommended)'
const NOT_NOW = 'Not now'
const HEADER = 'Ctx handoff'

const keyOf = (sessionId: string): string => `ctx-cycle:${sessionId}`
const safeName = (sessionId: string): string => sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

const isOff = async ($: EngineInterface): Promise<boolean> =>
  (await $.env.get('CCV3_MODS_OFF')) === '1' || (await $.env.get('CCV3_MOD_CTX_CYCLE_OFF')) === '1'

const homeOf = async ($: EngineInterface): Promise<string> => ((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '').replace(/\\/g, '/')

const fresh = (sessionId: string, now: number, loadToken: string): CycleRecord => ({ v: 2, sessionId, lane: null, phase: 'idle', level: 0, phaseAt: now, loadToken })

type Loaded = { rec: CycleRecord | null; version: number }

const load = async ($: EngineInterface, sessionId: string): Promise<Loaded> => {
  const row = await $.store.get(keyOf(sessionId), { isVersioned: true })
  return { rec: (row.value ?? null) as CycleRecord | null, version: row.version }
}

/** Compare-and-set. The new version, or null when another copy wrote first (the caller then stops and does nothing else). */
const save = async ($: EngineInterface, rec: CycleRecord, version: number): Promise<number | null> => {
  const r = await $.store.set(keyOf(rec.sessionId), rec, { ifVersion: version })
  if (!r.isSet) return null
  // A mirror for the hooks that run as separate processes (the wait nudge reads the phase). Best effort: the store stays the truth.
  try {
    const home = await homeOf($)
    if (home !== '') await $.fs.write(`${home}/.claude/state/ctx-cycle/${safeName(rec.sessionId)}.json`, JSON.stringify({ sessionId: rec.sessionId, phase: rec.phase, phaseAt: rec.phaseAt }))
  } catch {
    // The mirror is lost; the cycle stands.
  }
  return r.version
}

/** The guard CLI: a reject, a non-zero exit, a timeout, a missing script or unparsable output all mean deferred (fail closed). */
const runGuard = async ($: EngineInterface, sessionId: string): Promise<boolean> => {
  try {
    const home = await homeOf($)
    const script = (await $.env.get('CCV3_CTX_CYCLE_GUARD')) || `${home}/.claude/hooks/dist/ctx-cycle-guard.mjs`
    const cwd = await $.session.cwd()
    const run = await $.process.run(['node', script, '--session', sessionId, '--cwd', cwd], { timeoutMs: 15_000 })
    return guardDeferred({ exitCode: run.exitCode, stdout: run.stdout })
  } catch {
    return true
  }
}

const hhmm = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)

/** The cycle ends in failed: the owner variable is cleared so the Stop fallback can ask again, and Dave is told once. */
const failCycle = async ($: EngineInterface, loaded: Loaded, reason: string, now: number): Promise<void> => {
  if (loaded.rec === null) return
  await save($, { ...loaded.rec, phase: 'failed', phaseAt: now, failReason: reason }, loaded.version)
  await $.env.set('CCV3_CTX_CYCLE_OWNER', '')
  await $.ui.toast(`Ctx cycle stopped: ${reason}`, { timeoutMs: 15_000 })
}

/** The question, drawn outside any hook. Only the exact label starts the cycle. */
const askNow = async ($: EngineInterface, sessionId: string, loadToken: string, pct: number, tokens: number, window: number): Promise<void> => {
  let answer: unknown = null
  try {
    answer = await $.ui.ask(`Context is at ${Math.round(pct)}% (${Math.round(tokens / 1000)}k of ${Math.round(window / 1000)}k tokens). Hand off, compact and resume now?`, { header: HEADER, options: [YES, NOT_NOW] })
  } catch {
    answer = null
  }
  const now = await $.clock.now()
  const at = await load($, sessionId)
  if (at.rec === null || at.rec.phase !== 'asking' || at.rec.loadToken !== loadToken) return
  if (answer !== YES) {
    await save($, { ...at.rec, phase: 'idle', phaseAt: now }, at.version)
    return
  }
  const moved = await save($, { ...at.rec, phase: 'handoff', phaseAt: now, tapAt: now, handoffTurns: 0 }, at.version)
  if (moved === null) return
  const sent = await $.prompt.submit({ text: handoffText({ sessionId, hhmm: hhmm(now) }), consent: 'Dave tapped "Yes, run the cycle" on the Ctx handoff question' })
  if ('drop' in (sent as object)) {
    const again = await load($, sessionId)
    await failCycle($, again, `the handoff request was refused (${String((sent as { drop?: unknown }).drop)}); run /create_handoff yourself`, await $.clock.now())
  }
}

/** Idle phase of a main turn: read the usage, decide, run the guard, record, then ask outside the hook. */
const onAnswerTurn = async ($: EngineInterface, loadToken: string): Promise<void> => {
  const sessionId = await $.session.id()
  const now = await $.clock.now()
  const at = await load($, sessionId)
  const cur = at.rec ?? fresh(sessionId, now, loadToken)
  if (cur.phase !== 'idle') return
  const usage = await $.session.usage()
  const tokens = (usage as { context?: { tokens?: number } }).context?.tokens
  const window = windowOf({ CCV3_CONTEXT_WINDOW: (await $.env.get('CCV3_CONTEXT_WINDOW')) ?? undefined })
  const d = decide({ tokens, level: cur.level, window })
  if (d.action === 'none') return
  if (d.action === 'rearm') {
    if (canRearm({ tokens, window, readAt: now, compactAt: cur.compactAt })) await save($, { ...cur, level: 0, phaseAt: now, loadToken }, at.version)
    return
  }
  if (await runGuard($, sessionId)) return
  // The Stop fallback record, written before the ask so the fallback stays silent even when the owner variable is lost.
  try {
    const home = await homeOf($)
    if (home !== '') await $.fs.write(`${home}/.claude/state/handoff-ask/${safeName(sessionId)}.json`, JSON.stringify({ level: d.level, askedAt: now, tokens: tokens ?? null }))
  } catch {
    // The fallback may ask once more; nothing else breaks.
  }
  const moved = await save($, { ...cur, phase: 'asking', level: d.level as AskLevel, askedAt: now, phaseAt: now, loadToken }, at.version)
  if (moved === null) return
  $.clock.after(1, () => {
    void askNow($, sessionId, loadToken, d.pct, tokens ?? 0, window).catch(() => undefined)
  })
}

export const ctxCycle = (on: On) => {
  const loadToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  let interactive = false

  // An interactive start, or the restart a reload causes (probe P7): own the Stop fallback's ask for this session, and recover the record.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    try {
      if (await isOff($)) return next(e)
      interactive = true
      const sessionId = await $.session.id()
      await $.env.set('CCV3_CTX_CYCLE_OWNER', sessionId)
      const now = await $.clock.now()
      const at = await load($, sessionId)
      if (at.rec !== null) {
        const out = recover(at.rec, now)
        const next2 = { ...out, loadToken }
        const saved = await save($, next2, at.version)
        if (saved !== null && out.phase === 'failed' && at.rec.phase !== 'failed') {
          await $.env.set('CCV3_CTX_CYCLE_OWNER', '')
          await $.ui.toast(`Ctx cycle stopped: ${out.failReason ?? 'the cycle was cut off'}`, { timeoutMs: 15_000 })
        }
      }
    } catch {
      // A fault here leaves the Stop fallback to ask.
    }
    return next(e)
  })

  on('turn.complete', { reason: 'answer' }, async ($, e, next) => {
    try {
      if ((e as { agentId?: unknown }).agentId === undefined && interactive && !(await isOff($))) await onAnswerTurn($, loadToken)
    } catch {
      // A fault here never changes the turn.
    }
    return next(e)
  })
}

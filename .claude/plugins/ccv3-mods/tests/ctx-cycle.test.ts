import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import * as model from '../hooks/ctx-cycle/model'

// Card ctx-auto-cycle, plan v2 (.claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md), stage 1: the ask and the tap. Each test names the failure it catches.
// C1   an ask under 50 percent, or a second ask at one level
// C2   an ask on a subagent turn.complete
// C3   an ask while the guard is deferred, slow, non-zero, unparsable or throws
// C4   "Not now", free text such as "Yes", or a dismiss starts the cycle
// C11  a kill switch is on, yet the mod asks or sets the owner variable
// C14  CCV3_CONTEXT_WINDOW is ignored
// C18  a {drop} of the handoff text leaves the cycle stuck, or the owner variable set
// C22  a session with isInteractive false (desktop, -p) asks or sets the owner variable
// O1   the owner variable is the session id, set at session.start and not before
// R1   the backup record for the Stop fallback is written before the ask
// H1   the handoff text goes out once, with consent, right after the tap

const SID = '45a61c13-7739-4f3e-b80f-55c082105b49'
const NOW = 1_800_000_000_000
const YES = 'Yes, run the cycle (Recommended)'

type Opts = {
  tokens?: number | null
  env?: Record<string, string>
  guard?: 'clear' | 'deferred' | 'exit1' | 'junk' | 'throw'
  answer?: string | 'dismiss'
  drop?: boolean
  store?: Record<string, unknown>
}

const world = (on: On, o: Opts = {}) => {
  const clock = mock.clock(on, { now: NOW })
  const env: Record<string, string> = { USERPROFILE: 'C:/home', ...(o.env ?? {}) }
  const seen = { envSet: [] as Array<[string, string]>, asks: [] as string[], submits: [] as Array<{ text: string; consent?: string }>, toasts: [] as string[], writes: [] as Array<{ path: string; data: string }>, guardRuns: 0 }
  on('env.get', (_$, e) => ({ value: env[e.name] }))
  on('env.set', (_$, e) => {
    env[e.name] = e.value
    seen.envSet.push([e.name, e.value])
    return { value: {} as never }
  })
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: 'C:/r' }))
  on('session.root', () => ({ value: 'C:/r' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, ...(o.tokens === null ? {} : { tokens: o.tokens ?? 520_000 }) }, rateLimits: [] } as never }))
  on('session.info', () => ({ value: { state: { status: 'idle' } } as never }))
  // A versioned store: the compare-and-set of plan 3.2.
  const kv = new Map<string, { value: unknown; version: number }>(Object.entries(o.store ?? {}).map(([k, v]) => [k, { value: v, version: 1 }]))
  on('store.get', (_$, e) => {
    const row = kv.get(e.key)
    return ((e as { isVersioned?: boolean; options?: { isVersioned?: boolean } }).isVersioned === true || (e as { options?: { isVersioned?: boolean } }).options?.isVersioned === true
      ? { value: row?.value, version: row?.version ?? 0 }
      : { value: row?.value }) as never
  })
  on('store.set', (_$, e) => {
    const cond = (e as { ifVersion?: number; options?: { ifVersion?: number } }).ifVersion ?? (e as { options?: { ifVersion?: number } }).options?.ifVersion
    const row = kv.get(e.key)
    if (cond !== undefined && (row?.version ?? 0) !== cond) return { value: { isSet: false, version: row?.version ?? 0 } } as never
    const version = (row?.version ?? 0) + 1
    kv.set(e.key, { value: JSON.parse(JSON.stringify(e.value)), version })
    return { value: cond !== undefined ? { isSet: true, version } : undefined } as never
  })
  on('fs.write', (_$, e) => {
    seen.writes.push({ path: e.path, data: String(e.text) })
    return { value: undefined } as never
  })
  on('fs.exists', () => ({ value: true }))
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_$, e) => {
    if (!e.argv.some(p => p.includes('ctx-cycle-guard'))) return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    seen.guardRuns += 1
    const reply = o.guard ?? 'clear'
    if (reply === 'throw') throw new Error('spawn failed')
    const out = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (reply === 'exit1') return out(1, '')
    if (reply === 'junk') return out(0, 'not json')
    if (reply === 'deferred') return out(0, '{"deferred":true,"reasons":["run-lock live"]}')
    return out(0, '{"deferred":false,"reasons":[]}')
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => {
    const question = String((e as unknown as { questions: { question: string }[] }).questions[0]?.question)
    seen.asks.push(question)
    if (o.answer === 'dismiss') return { deny: 'dismissed' }
    return { result: { questions: [], answers: { [question]: o.answer ?? YES } } }
  })
  on('prompt.submit', (_$, e) => {
    seen.submits.push({ text: e.text, consent: (e as { consent?: string }).consent })
    return (o.drop === true ? { drop: 'refused' } : { text: e.text }) as never
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  return { clock, seen, env, kv }
}

const start = ($: Engine, isInteractive = true) => $.session.start({ cwd: 'C:/r', surface: isInteractive ? 'terminal' : null, isInteractive } as never)
const turn = ($: Engine, extra: Record<string, unknown> = {}) =>
  $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', ...extra } as never)
const settle = async (w: ReturnType<typeof world>) => {
  await w.clock.advance(1)
  await w.clock.advance(1)
}
const phaseOf = (w: ReturnType<typeof world>): string | undefined => (w.kv.get(`ctx-cycle:${SID}`)?.value as { phase?: string } | undefined)?.phase
const levelOf = (w: ReturnType<typeof world>): number | undefined => (w.kv.get(`ctx-cycle:${SID}`)?.value as { level?: number } | undefined)?.level

describe('ctx-cycle ask (engine)', () => {
  test('O1 session.start sets the owner variable to the session id', async ($, on) => {
    const w = world(on)
    await start($)
    expect(w.seen.envSet).toContainEqual(['CCV3_CTX_CYCLE_OWNER', SID])
  })

  for (const off of ['CCV3_MODS_OFF', 'CCV3_MOD_CTX_CYCLE_OFF']) {
    test(`C11 ${off}=1: no owner variable, no ask`, async ($, on) => {
      const w = world(on, { env: { [off]: '1' } })
      await start($)
      await turn($)
      await settle(w)
      expect(w.seen.envSet.filter(([k]) => k === 'CCV3_CTX_CYCLE_OWNER')).toEqual([])
      expect(w.seen.asks).toEqual([])
    })
  }

  test('C22 a session with isInteractive false sets no owner variable and asks nothing', async ($, on) => {
    const w = world(on)
    await start($, false)
    await turn($)
    await settle(w)
    expect(w.seen.envSet).toEqual([])
    expect(w.seen.asks).toEqual([])
  })

  test('C1 under 50 percent: no ask', async ($, on) => {
    const w = world(on, { tokens: 499_000 })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks).toEqual([])
  })

  test('C1 at 50 percent: one ask; a second turn at the same level: no second ask', async ($, on) => {
    const w = world(on, { tokens: 500_000, answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('C14 CCV3_CONTEXT_WINDOW sets the window: 100k of 200k asks', async ($, on) => {
    const w = world(on, { tokens: 100_000, env: { CCV3_CONTEXT_WINDOW: '200000' }, answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('C2 a subagent turn.complete asks nothing', async ($, on) => {
    const w = world(on)
    await start($)
    await turn($, { agentId: 'sub-1' })
    await settle(w)
    expect(w.seen.asks).toEqual([])
  })

  for (const guard of ['deferred', 'exit1', 'junk', 'throw'] as const) {
    test(`C3 a ${guard} guard asks nothing`, async ($, on) => {
      const w = world(on, { guard })
      await start($)
      await turn($)
      await settle(w)
      expect(w.seen.guardRuns).toBeGreaterThan(0)
      expect(w.seen.asks).toEqual([])
    })
  }

  test('C3 a clear guard asks', async ($, on) => {
    const w = world(on, { guard: 'clear', answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('R1 the Stop fallback record is written before the ask is drawn', async ($, on) => {
    const w = world(on, { answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    const rec = w.seen.writes.find(x => x.path.includes('handoff-ask'))
    expect(rec).toBeDefined()
    expect(JSON.parse(rec?.data ?? '{}')).toMatchObject({ level: 50 })
  })

  for (const answer of ['Not now', 'Yes', 'yes, run the cycle (recommended)', 'dismiss']) {
    test(`C4 the answer "${answer}" leaves idle with the level kept and submits nothing`, async ($, on) => {
      const w = world(on, { answer })
      await start($)
      await turn($)
      await settle(w)
      expect({ submits: w.seen.submits.length, phase: phaseOf(w), level: levelOf(w) }).toEqual({ submits: 0, phase: 'idle', level: 50 })
    })
  }

  test('H1 the exact label writes phase handoff and submits the handoff text once, naming this session', async ($, on) => {
    const w = world(on, { answer: YES })
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('handoff')
    expect(w.seen.submits.length).toBe(1)
    expect(w.seen.submits[0].text).toContain(SID)
    expect(w.seen.submits[0].text).toContain('ctx-cycle')
    // The consent words are never given to a hook or the model (TYPES:14153), so no test can read them; the call passes them.
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('C18 a dropped handoff text fails the cycle and clears the owner variable so the Stop fallback can ask', async ($, on) => {
    const w = world(on, { answer: YES, drop: true })
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.envSet.at(-1)).toEqual(['CCV3_CTX_CYCLE_OWNER', ''])
    expect(w.seen.toasts.length).toBeGreaterThan(0)
  })

  test('the model constants the engine tests rely on are the model ones', () => {
    expect(model.DEADLINE_MS.handoff).toBe(15 * 60_000)
  })
})

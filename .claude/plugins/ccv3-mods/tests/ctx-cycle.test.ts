import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import * as model from '../hooks/ctx-cycle/model'
import { tableProblems } from './state-table'
import type { Cell } from './state-table'

// Card ctx-auto-cycle, plan v2 (.claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md), stage 1: the ask and the tap. Each test names the failure it catches.
// C1   an ask under 40 percent, or a second ask at one level
// C2   an ask on a subagent turn.complete
// C3   an ask while the guard is deferred, slow, non-zero, unparsable or throws
// C4   "Not now", free text such as "Yes", or a dismiss starts the cycle
// C11  a kill switch is on, yet the mod asks
// C14  CCV3_CONTEXT_WINDOW is ignored
// C18  a {drop} of the handoff text leaves the cycle stuck
// C22  a session with isInteractive false and no desktop client (-p, SDK) asks or sets anything (a desktop session: D1-D8)
// N1-N2 the mod sets no environment variable and writes no Stop-fallback record (the Stop-gate ask is gone)
// H1   the handoff text goes out once, with consent, right after the tap

const SID = '45a61c13-7739-4f3e-b80f-55c082105b49'
const NOW = 1_800_000_000_000
const YES = 'Yes, run the cycle (Recommended)'

type Opts = {
  tokens?: number | null
  env?: Record<string, string>
  guard?: 'clear' | 'deferred' | 'exit1' | 'junk' | 'throw' | 'timeout'
  answer?: string | 'dismiss'
  // The label that `answer: 'late'` gives when the test calls host.answer(); unset = Yes, null = he closes the question.
  lateAnswer?: string | null
  // Another copy writes the record once, right after it was read.
  raceOnce?: boolean
  /** What that other write puts into the record. Left out: the same record, only newer. */
  raceWith?: Record<string, unknown>
  // The same, this many times in a row.
  races?: number
  // Card ctx-question-no-answer: the background tasks the last Stop listed ('unreadable' = the read fails), and a main turn that runs now. Unset: the real atoms answer.
  bg?: Array<{ id: string; type: string }> | 'unreadable'
  turnNow?: boolean
  drop?: boolean
  // Card ctx-cycle-repo-root: the session folder after a Set-Location, what `git rev-parse --show-toplevel` answers ('' = it fails) and the session root.
  cwd?: string
  top?: string
  root?: string
  // What `--git-common-dir` answers when the call asks for it; unset = `<top>/.git`, a normal checkout.
  common?: string
  store?: Record<string, unknown>
  // What $.session.surfaces() answers (the engine's client roster).
  surfaces?: string[]
  // Stage 3: the session state the idle poll reads, what the compact does, and what happens to the resume text.
  status?: 'idle' | 'busy' | 'waiting' | 'absent'
  compact?: 'ok' | 'skip' | 'throw' | 'hang'
  // Card ctx-cycle-desktop-abort: a desktop session refuses the plugin's compact and takes /compact. 'busy' also leaves the session busy.
  refuse?: 'headless' | 'busy' | 'info-throws'
  // The kit cannot make command.run reject: a hook that throws is skipped. That branch of compactByCommand has no test here.
  // 'wait': the engine holds /compact back beside an open question (probe P5b, 12-31: up to a minute). It begins when the test calls host.begin().
  command?: 'ok' | 'skip' | 'silent' | 'wait'
  // Something that happens at the moment of the mod's direct compact call.
  onDirect?: () => Promise<unknown>
  // Something that happens while the mirror file of a record is written: the record itself is saved already. n counts the writes of the compacting phase.
  onCompactingMirror?: (n: number) => Promise<unknown>
  // Hands the switches of the mock host to a row that needs them inside such a moment.
  onHost?: (host: { answer: (() => void) | null }) => void
  // The state read after a refusal does not answer until the test calls host.release().
  stallInfo?: boolean
  // The entrypoint read after a refusal is refused.
  entrypointDown?: boolean
  // A prompt typed after the refusal: the first state read says idle, the next one busy.
  busyAfterRefusal?: boolean
  dropResume?: boolean
  onGuard?: () => void
  onList?: () => void
  // Review fixes: a store that is down, a session.info that throws once, a resume submit that throws.
  storeFail?: boolean
  infoThrowOnce?: boolean
  throwResume?: boolean
  // The work summary on the ask: what the files atom, the brief atom, session.turns and git log answer.
  // The compact stays open until the test calls host.finish(): 'manual' then ends well, 'own' (the mod's direct call) is rejected.
  holdCompact?: 'manual' | 'own'
  onUsage?: () => void
  sum?: { files?: Array<{ path: string; state: 'read' | 'edited' | 'committed'; added: number; removed: number }>; turns?: number | null; goal?: string; gitOut?: string; startedAt?: number; hang?: boolean; throwFacts?: boolean }
}

// Stage 2: the handoff file fact. The mock disk is a map of path to text and mtime.
const DIR = 'C:/r/thoughts/shared/handoffs'
const FILE = `${DIR}/general/2026-12-12_16-29_45a61c13_ctx-test.yaml`
const yamlOf = (o: { sid?: string; status?: string; outcome?: string; url?: string | null } = {}): string =>
  `---\nsession: general\nsession_id: ${o.sid ?? SID}\ndate: 2026-12-12\nstatus: ${o.status ?? 'partial'}\noutcome: ${o.outcome ?? 'PARTIAL_PLUS'}\n` +
  `${o.url === null ? '' : `notion_url: ${o.url ?? 'https://app.notion.com/p/abc'}\n`}---\n\ngoal: x\nnow: y\n`

const world = (on: On, o: Opts = {}) => {
  const clock = mock.clock(on, { now: NOW })
  const env: Record<string, string> = { USERPROFILE: 'C:/home', ...(o.env ?? {}) }
  const seen = { envSet: [] as Array<[string, string]>, asks: [] as string[], submits: [] as Array<{ text: string; consent?: string }>, toasts: [] as string[], logs: [] as string[], writes: [] as Array<{ path: string; data: string }>, guardRuns: 0, events: [] as string[], order: [] as string[], guardArgv: [] as string[][], gitArgv: [] as string[][], manifestReads: 0, instructions: [] as string[] }
  on('env.get', (_$, e) => {
    if (o.entrypointDown === true && e.name === 'CLAUDE_CODE_ENTRYPOINT' && seen.events.includes('compact')) return { deny: 'env down' } as never
    return { value: env[e.name] }
  })
  on('env.set', (_$, e) => {
    env[e.name] = e.value ?? ''
    seen.envSet.push([e.name, e.value ?? ''])
    return { value: {} as never }
  })
  on('session.id', () => ({ value: SID }))
  on('session.cwd', () => ({ value: o.cwd ?? 'C:/r' }))
  on('session.root', () => ({ value: o.root ?? 'C:/r' }))
  // The engine's client roster: empty in a -p run and at a desktop start; a reloaded copy in a desktop session sees 'desktop'.
  const roster: string[] = [...(o.surfaces ?? [])]
  ;(on as unknown as (name: string, h: () => unknown) => void)('session.surfaces', async () => {
    return { value: [...roster] }
  })
  const sum = o.sum
  const factsDown = async (): Promise<void> => {
    if (sum?.hang === true) await new Promise(() => undefined)
    if (sum?.throwFacts === true) throw new Error('facts down')
  }
  on('state.get', { plugin: 'ccv3-mods', key: 'files' } as never, (async () => {
    await factsDown()
    return { value: { value: sum?.files ?? [], version: 1 } }
  }) as never)
  on('state.get', { plugin: 'ccv3-mods', key: 'brief' } as never, (async () => {
    await factsDown()
    return { value: { value: sum?.goal === undefined ? null : { goal: sum.goal, sources: {}, plan: [], ask: [] }, version: 1 } }
  }) as never)
  // The atoms of hooks/agentic-os that this mod only reads. With no option the real ones answer.
  on('state.get', { plugin: 'ccv3-mods', key: 'bgTasks' } as never, ((_$: unknown, e: unknown, next: (x: unknown) => unknown) => {
    if (o.bg === undefined) return next(e)
    // A read that fails. (The kit skips a mock that throws, and the real atom would answer.) The band of hooks/agentic-os reads the same list each 5 seconds: such a row keeps clear of that.
    if (o.bg === 'unreadable') return { deny: 'state down' }
    return { value: { value: o.bg, version: 1 } }
  }) as never)
  on('state.get', { plugin: 'ccv3-mods', key: 'turn' } as never, ((_$: unknown, e: unknown, next: (x: unknown) => unknown) =>
    o.turnNow === undefined ? next(e) : { value: { value: o.turnNow ? { id: 't9', startedAt: NOW } : null, version: 1 } }) as never)
  on('session.turns', () => {
    if (sum?.turns === null) throw new Error('no turns')
    return { value: sum?.turns ?? 0 } as never
  })
  on('session.usage', () => {
    o.onUsage?.()
    return { value: { startedAt: sum?.startedAt ?? 0, context: { window: 1_000_000, ...(o.tokens === null ? {} : { tokens: o.tokens ?? 520_000 }) }, rateLimits: [] } as never }
  })
  const live = { status: o.status ?? 'idle', compact: o.compact ?? 'ok', guard: o.guard ?? 'clear', infoThrow: o.infoThrowOnce === true }
  // session.info is newer than the repo's copy of the types, so the call is typed loosely here.
  let stalled = false
  ;(on as unknown as (name: string, h: () => unknown) => void)('session.info', async () => {
    // Only the first read after the refusal stalls, so the reads after the release answer.
    if (o.stallInfo === true && !stalled && seen.events.includes('compact')) {
      stalled = true
      await new Promise<void>(done => { host.release = done })
    }
    if (live.infoThrow) {
      live.infoThrow = false
      throw new Error('info failed')
    }
    const status = live.status
    if (o.busyAfterRefusal === true && seen.events.includes('compact')) live.status = 'busy'
    return { value: (status === 'absent' ? {} : { state: { status } }) as never }
  })
  // The /compact the mod runs raises session.compact with trigger manual: the test hands in the call that raises it.
  const host: { manual: ((instructions?: string) => Promise<unknown>) | null; release: (() => void) | null; answer: (() => void) | null; finish: (() => void) | null; begin: (() => void) | null } = { manual: null, release: null, answer: null, finish: null, begin: null }
  o.onHost?.(host)
  ;(on as unknown as (name: string, h: (_$: unknown, e: { command: string; args?: string }) => unknown) => void)('command.run', async (_$, e) => {
    seen.events.push(`command:${e.command}`)
    if (o.command === 'wait') await new Promise<void>(done => { host.begin = done })
    // The engine hands the words after the command to the session.compact event as its instructions.
    if (o.command !== 'silent') await host.manual?.(e.args)
    return { text: 'Compacted' }
  })
  on('session.compact', async (_$, e) => {
    const manual = (e as { trigger?: string }).trigger === 'manual'
    seen.events.push(manual ? 'compact:manual' : 'compact')
    seen.instructions.push((e as { instructions?: string }).instructions ?? '')
    if (!manual) await o.onDirect?.()
    if (o.holdCompact === 'manual' && manual) await new Promise<void>(done => { host.finish = done })
    if (o.holdCompact === 'own' && !manual && (e as { trigger?: string }).trigger !== 'auto') {
      await new Promise<void>(done => { host.finish = done })
      throw new Error('compact rejected')
    }
    if (!manual && o.refuse !== undefined) {
      if (o.refuse === 'busy') live.status = 'busy'
      if (o.refuse === 'info-throws') live.infoThrow = true
      // The kit skips a mock that throws and rejects with its own words: the mod sees a rejection, not this text.
      throw new Error('$.session.compact: not available in a headless (-p / SDK) session yet')
    }
    if (manual && o.command === 'skip') return { skip: 'a classic hook blocked it' } as never
    if (live.compact === 'throw') throw new Error('compact rejected')
    if (live.compact === 'hang') await new Promise(() => undefined)
    if (live.compact === 'skip') return { skip: 'a classic hook blocked it' } as never
    return { messages: [{ role: 'user', text: 'summary of the session', toolUses: [] }], tokensBefore: 520_000, tokensAfter: 30_000 } as never
  })
  // A versioned store: the compare-and-set of plan 3.2.
  const kv = new Map<string, { value: unknown; version: number }>(Object.entries(o.store ?? {}).map(([k, v]) => [k, { value: v, version: 1 }]))
  on('store.get', (_$, e) => {
    if (o.storeFail === true) throw new Error('store down')
    const row = kv.get(e.key)
    if ((o.raceOnce === true || (o.races ?? 0) > 0) && row !== undefined && e.key === `ctx-cycle:${SID}`) {
      o.raceOnce = false
      o.races = Math.max(0, (o.races ?? 0) - 1)
      kv.set(e.key, { value: { ...(row.value as object), ...o.raceWith }, version: row.version + 1 })
    }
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
  const disk = new Map<string, { text: string; mtimeMs: number }>()
  let compactingMirrors = 0
  on('fs.write', async (_$, e) => {
    seen.writes.push({ path: e.path, data: String(e.text) })
    if (o.onCompactingMirror !== undefined && /ctx-cycle.[^/\\]*\.json$/.test(e.path) && String(e.text).includes('"phase":"compacting"')) await o.onCompactingMirror((compactingMirrors += 1))
    // A written file reads back: the outcome log is a read, append, write.
    disk.set(e.path.replace(/\\/g, '/'), { text: String(e.text), mtimeMs: NOW })
    return { value: undefined } as never
  })
  on('fs.exists', () => ({ value: true }))
  // The engine hands a hook the path in the host's spelling (backslashes on Windows), so the mock disk reads it back with slashes.
  const slash = (p: string): string => p.replace(/\\/g, '/')
  on('fs.list', (_$, e) => {
    o.onList?.()
    const prefix = `${slash(e.path).replace(/\/$/, '')}/`
    const seen2 = new Map<string, 'file' | 'dir'>()
    for (const p of disk.keys()) {
      if (!p.startsWith(prefix)) continue
      const rest = p.slice(prefix.length)
      const first = rest.split('/')[0] ?? ''
      seen2.set(first, rest.includes('/') ? 'dir' : 'file')
    }
    return { value: [...seen2.entries()].map(([name, kind]) => ({ name, kind, size: 1, mtimeMs: 0 })) } as never
  })
  on('fs.read', (_$, e) => {
    if (slash(e.path).endsWith('.claude-plugin/plugin.json')) {
      seen.manifestReads += 1
      return { value: '{"version":"9.9.9"}' } as never
    }
    const f = disk.get(slash(e.path))
    if (f === undefined) throw new Error('ENOENT')
    return { value: f.text } as never
  })
  on('fs.stat', (_$, e) => {
    const f = disk.get(slash(e.path))
    if (f === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs } } as never
  })
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', (_$, e) => {
    seen.logs.push(e.text)
    return { value: undefined }
  })
  on('process.run', (_$, e) => {
    if (e.argv[0] === 'git') {
      seen.gitArgv.push([...e.argv])
      const common = e.argv.includes('--git-common-dir') ? `\n${o.common ?? `${o.top ?? ''}/.git`}` : ''
      if (e.argv.includes('rev-parse')) return { value: { exitCode: (o.top ?? '') === '' ? 128 : 0, stdout: `${o.top ?? ''}${common}`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
      return { value: { exitCode: 0, stdout: sum?.gitOut ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (!e.argv.some(p => p.includes('ctx-cycle-guard'))) return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    seen.guardRuns += 1
    seen.guardArgv.push([...e.argv])
    o.onGuard?.()
    const reply = live.guard
    if (reply === 'throw') throw new Error('spawn failed')
    // A run that the engine ends at its limit rejects after the time has passed: the mod measures the time to name it.
    if (reply === 'timeout') return clock.advance(20_000).then(() => { throw new Error('still running') })
    const out = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (reply === 'exit1') return out(1, '')
    if (reply === 'junk') return out(0, 'not json')
    if (reply === 'deferred') return out(0, '{"deferred":true,"reasons":["run-lock live"]}')
    return out(0, '{"deferred":false,"reasons":[]}')
  })
  on('tool.call', { tool: 'AskUserQuestion' }, async (_$, e) => {
    const question = String((e as unknown as { questions: { question: string }[] }).questions[0]?.question)
    seen.asks.push(question)
    seen.order.push('ask')
    // Card ctx-cycle-failed-unmute: a question Dave never answers.
    if (o.answer === 'hang') await new Promise(() => undefined)
    if (o.answer === 'dismiss') return { deny: 'dismissed' }
    // An answer that comes when the test calls host.answer().
    if (o.answer === 'late') {
      await new Promise<void>(done => { host.answer = done })
      if (o.lateAnswer === null) return { deny: 'dismissed' }
      return { result: { questions: [], answers: { [question]: o.lateAnswer ?? YES } } }
    }
    return { result: { questions: [], answers: { [question]: o.answer ?? YES } } }
  })
  on('prompt.submit', (_$, e) => {
    seen.submits.push({ text: e.text, consent: (e as { consent?: string }).consent })
    const isResume = e.text.startsWith('Context resume')
    if (isResume && o.throwResume === true) throw new Error('submit failed')
    if (isResume) seen.events.push('resume')
    return ((isResume ? o.dropResume === true : o.drop === true) ? { drop: 'refused' } : { text: e.text }) as never
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.attach', (_$, e) => ({ clientId: e.clientId }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  return { clock, seen, env, kv, disk, live, roster, host }
}

const start = ($: Engine, isInteractive = true) => $.session.start({ cwd: 'C:/r', surface: isInteractive ? 'terminal' : null, isInteractive } as never)
const turn = ($: Engine, extra: Record<string, unknown> = {}) =>
  $.turn.complete({ answer: 'done', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer', ...extra } as never)
const settle = async (w: ReturnType<typeof world>) => {
  await w.clock.advance(1)
  await w.clock.advance(1)
}
const framed = (t: string): string => `The ccv3-mods plugin sent a message:\n${t}\n\nThis is how Claude Code surfaces a prompt a plugin submits between turns`
const startTurn = ($: Engine, turnId: string, text: string) => $.turn.start({ turnId, text } as never)
const handoffs = (w: ReturnType<typeof world>) => w.seen.submits.filter(s => s.text.startsWith('Context handoff'))
/** The turn of the newest handoff text starts. */
const startHandoff = ($: Engine, w: ReturnType<typeof world>, turnId = 't1') => startTurn($, turnId, framed(handoffs(w).at(-1)?.text ?? ''))
/** After a first bad turn: the second request goes out, its turn starts and ends. */
const retryTurn = async ($: Engine, w: ReturnType<typeof world>, extra: Record<string, unknown> = {}) => {
  await w.clock.advance(1)
  await startHandoff($, w, 't2')
  await turn($, { turnId: 't2', ...extra })
}
const phaseOf = (w: ReturnType<typeof world>): string | undefined => (w.kv.get(`ctx-cycle:${SID}`)?.value as { phase?: string } | undefined)?.phase
const levelOf = (w: ReturnType<typeof world>): number | undefined => (w.kv.get(`ctx-cycle:${SID}`)?.value as { level?: number } | undefined)?.level

describe('ctx-cycle ask (engine)', () => {
  // The Stop-gate ask is gone (Dave, 12-12): the mod no longer owns anything for it, so it sets no variable and writes no fallback record.
  test('N1 the mod sets no environment variable in any path: start, tap, failure', async ($, on) => {
    const w = world(on, { answer: YES, drop: true })
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.envSet).toEqual([])
  })

  test('N2 the ask writes no Stop-fallback record', async ($, on) => {
    const w = world(on, { answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    expect(w.seen.writes.some(x => x.path.includes('handoff-ask'))).toBe(false)
  })

  for (const off of ['CCV3_MODS_OFF', 'CCV3_MOD_CTX_CYCLE_OFF']) {
    test(`C11 ${off}=1: no ask`, async ($, on) => {
      const w = world(on, { env: { [off]: '1' } })
      await start($)
      await turn($)
      await settle(w)
      expect(w.seen.envSet).toEqual([])
      expect(w.seen.asks).toEqual([])
    })
  }

  test('C22 a session with isInteractive false sets nothing and asks nothing', async ($, on) => {
    const w = world(on)
    await start($, false)
    await turn($)
    await settle(w)
    expect(w.seen.envSet).toEqual([])
    expect(w.seen.asks).toEqual([])
  })

  test('C1 under 40 percent: no ask', async ($, on) => {
    const w = world(on, { tokens: 399_000 })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks).toEqual([])
  })

  test('C1 at 40 percent: one ask; a second turn at the same level: no second ask', async ($, on) => {
    const w = world(on, { tokens: 400_000, answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('C14 CCV3_CONTEXT_WINDOW sets the window: 80k of 200k asks', async ($, on) => {
    const w = world(on, { tokens: 80_000, env: { CCV3_CONTEXT_WINDOW: '200000' }, answer: 'Not now' })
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

  test('C18 a dropped handoff text fails the cycle', async ($, on) => {
    const w = world(on, { answer: YES, drop: true })
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.toasts.length).toBeGreaterThan(0)
  })
})

// Stage 2: after the tap the mod waits for the handoff file. C5 the file fact, C12 the deadline, C15 an aborted, refused or failed turn.
const tapped = async ($: Engine, w: ReturnType<typeof world>) => {
  await start($)
  await turn($)
  await settle(w)
  expect(phaseOf(w)).toBe('handoff')
  await startHandoff($, w)
}
const recOf = (w: ReturnType<typeof world>) => w.kv.get(`ctx-cycle:${SID}`)?.value as { phase?: string; handoff?: { path: string; notionUrl: string | null }; handoffTurns?: number; failReason?: string } | undefined

describe('ctx-cycle handoff check (engine)', () => {
  test('C5 a good file after the tap moves handoff to ready and records its path and Notion URL', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    expect(phaseOf(w)).toBe('ready')
    expect(recOf(w)?.handoff).toMatchObject({ path: FILE, notionUrl: 'https://app.notion.com/p/abc' })
  })

  // Card ctx-cycle-repo-root. Live seat cycle 12-12 23:58: the session folder had moved to the opc subfolder, the handoff sat under the repo root, and the cycle stopped with no file.
  // R1 the session folder is a subfolder of the repo: git's top level finds the file
  // R2 git fails: the session root finds it
  // R3 the file is under no folder tried: the failure names the folders searched
  // R4 the file is under the session folder itself (no repo): still found
  test('R1 the session folder is a subfolder of the repo: the handoff under the repo top level is found', async ($, on) => {
    const w = world(on, { cwd: 'C:/r/opc', top: 'C:/r', root: 'C:/r/opc' })
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    expect(phaseOf(w)).toBe('ready')
    expect(recOf(w)?.handoff).toMatchObject({ path: FILE })
  })

  test('R2 git cannot answer: the session root finds the handoff', async ($, on) => {
    const w = world(on, { cwd: 'C:/r/opc', top: '', root: 'C:/r' })
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    expect(phaseOf(w)).toBe('ready')
  })

  test('R3 no file under any folder tried: the failure names the folders it searched', async ($, on) => {
    const w = world(on, { cwd: 'C:/r/opc', top: 'C:/r', root: 'C:/r/opc' })
    await tapped($, w)
    await turn($)
    await retryTurn($, w)
    expect(phaseOf(w)).toBe('failed')
    expect(recOf(w)?.failReason).toContain('C:/r/thoughts/shared/handoffs')
    expect(recOf(w)?.failReason).toContain('C:/r/opc/thoughts/shared/handoffs')
  })

  test('R4 the session folder is the repo top: the file is found and git is asked from the session folder', async ($, on) => {
    const w = world(on, { cwd: 'C:/r', top: 'C:/r' })
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    expect(phaseOf(w)).toBe('ready')
    expect(w.seen.gitArgv.some(a => a.includes('rev-parse') && a.includes('C:/r'))).toBe(true)
  })

  // Card ctx-cycle-desktop-abort, SCOPE ADD 1 (live 12-20 18:37): a session in a linked worktree wrote its handoff in the main checkout, and the cycle stopped with no file.
  // MC1 the file is only in the main checkout: found
  // MC2 a file in both places: the newest wins, both ways
  // MC3 the session is in the main checkout itself: its folder is searched one time
  // MC4 git cannot answer: only the session folders are searched
  // MC5 a common dir that is not named .git (a bare repo): its parent is not searched
  // MC6 another session's file in the main checkout, by name: passed over
  // MC7 another session's id inside a file in the main checkout: refused
  const TREE = 'C:/r/.claude/worktrees/w'
  const TREE_FILE = `${TREE}/thoughts/shared/handoffs/general/2026-12-12_16-30_45a61c13_ctx-tree.yaml`
  const inTree = { cwd: TREE, top: TREE, root: TREE, common: 'C:/r/.git' }

  test('MC1 a worktree session whose handoff lies only in the main checkout: the file is found', async ($, on) => {
    const w = world(on, inTree)
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    expect({ phase: phaseOf(w), path: recOf(w)?.handoff?.path }).toEqual({ phase: 'ready', path: FILE })
    expect(w.seen.gitArgv).toContainEqual(['git', '-C', TREE, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'])
  })

  // The main checkout holds the files of every session: the name filter and verifyHandoff must hold there too.
  test('MC6 a newer file of another session in the main checkout is passed over by its name', async ($, on) => {
    const w = world(on, inTree)
    await tapped($, w)
    w.disk.set(TREE_FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    w.disk.set(`${DIR}/general/2026-12-12_16-31_deadbeef_other.yaml`, { text: yamlOf(), mtimeMs: NOW + 9000 })
    await turn($)
    expect({ phase: phaseOf(w), path: recOf(w)?.handoff?.path }).toEqual({ phase: 'ready', path: TREE_FILE })
  })

  test('MC7 a file in the main checkout that holds another session id is found and refused', async ($, on) => {
    const w = world(on, inTree)
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf({ sid: 'other-session' }), mtimeMs: NOW + 5000 })
    await turn($)
    await retryTurn($, w)
    expect({ phase: phaseOf(w), handoff: recOf(w)?.handoff }).toEqual({ phase: 'failed', handoff: undefined })
    expect(recOf(w)?.failReason).toContain('belongs to another session')
  })

  const both: Array<[string, number, number, string]> = [
    ['the worktree file is newer', 9000, 5000, TREE_FILE],
    ['the main checkout file is newer', 5000, 9000, FILE],
  ]
  for (const [name, treeAt, mainAt, want] of both) {
    test(`MC2 a handoff in both places, ${name}: the newest wins`, async ($, on) => {
      const w = world(on, inTree)
      await tapped($, w)
      w.disk.set(TREE_FILE, { text: yamlOf(), mtimeMs: NOW + treeAt })
      w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + mainAt })
      await turn($)
      expect({ phase: phaseOf(w), path: recOf(w)?.handoff?.path }).toEqual({ phase: 'ready', path: want })
    })
  }

  test('MC3 a session in the main checkout itself: its handoff folder is searched one time', async ($, on) => {
    const w = world(on, { cwd: 'C:/r', top: 'C:/r', common: 'C:/r/.git' })
    await tapped($, w)
    await turn($)
    await retryTurn($, w)
    expect(recOf(w)?.failReason?.split(DIR).length).toBe(2)
  })

  const notSearched: Array<[string, Opts]> = [
    ['MC4 git cannot answer in a worktree session', { ...inTree, top: '' }],
    ['MC5 a common dir that is not named .git', { ...inTree, common: 'C:/r/bare.git' }],
  ]
  for (const [name, opts] of notSearched) {
    test(`${name}: the main checkout is not searched`, async ($, on) => {
      const w = world(on, opts)
      await tapped($, w)
      w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
      await turn($)
      await retryTurn($, w)
      expect(recOf(w)?.failReason).toContain(`no handoff file under ${TREE}/thoughts/shared/handoffs`)
      expect(recOf(w)?.failReason).not.toContain(DIR)
    })
  }

  const bad: Array<[string, { text: string; mtimeMs: number } | null]> = [
    ['no file', null],
    ['a file older than the tap', { text: yamlOf(), mtimeMs: NOW - 1000 }],
    ['another session id', { text: yamlOf({ sid: 'other-session' }), mtimeMs: NOW + 5000 }],
    ['a terminal status', { text: yamlOf({ status: 'complete' }), mtimeMs: NOW + 5000 }],
    ['a terminal outcome', { text: yamlOf({ outcome: 'SUCCEEDED' }), mtimeMs: NOW + 5000 }],
    ['no Notion URL and no pending push', { text: yamlOf({ url: null }), mtimeMs: NOW + 5000 }],
  ]
  // Live run 1 (12-12 19:33): a bad file left the phase at handoff for 15 minutes and Dave saw nothing. The answer turn decides, with one second request (card ctx-cycle-second-chance).
  for (const [name, file] of bad) {
    test(`C5 ${name}: the second bad answer turn fails the cycle and Dave is told the cause and the manual step`, async ($, on) => {
      const w = world(on)
      await tapped($, w)
      if (file !== null) w.disk.set(FILE, file)
      await turn($)
      await retryTurn($, w)
      expect({ phase: phaseOf(w), handoff: recOf(w)?.handoff }).toEqual({ phase: 'failed', handoff: undefined })
      expect(recOf(w)?.failReason).toMatch(/handoff/i)
      expect(w.seen.toasts.some(t => /create_handoff/.test(t))).toBe(true)
      expect(w.seen.logs.some(t => /Ctx cycle stopped/.test(t) && /create_handoff/.test(t))).toBe(true)
    })
  }

  test('C5 a file named for another session (sid8 not in the name) is not read: the cycle fails', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    w.disk.set(`${DIR}/general/2026-12-12_16-29_deadbeef_other.yaml`, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    await retryTurn($, w)
    expect(phaseOf(w)).toBe('failed')
  })

  // Live run 1: the model wrote notion_url ending ?pvs=204 and the check refused it.
  for (const url of ['https://app.notion.com/p/43576fd7ac8281c08f05f313230ac2af?pvs=204', 'https://app.notion.com/p/abc#section', 'https://app.notion.com/p/abc?pvs=4#x']) {
    test(`C5 a Notion URL with a query or fragment (${url}) passes and the ref keeps only the page URL`, async ($, on) => {
      const w = world(on)
      await tapped($, w)
      w.disk.set(FILE, { text: yamlOf({ url }), mtimeMs: NOW + 5000 })
      await turn($)
      expect(phaseOf(w)).toBe('ready')
      expect(recOf(w)?.handoff?.notionUrl).toBe(url.split(/[?#]/)[0])
    })
  }

  test('C12 no turn at all: after 15 minutes the cycle fails and Dave is told', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await w.clock.advance(15 * 60_000 - 10_000)
    expect(phaseOf(w)).toBe('handoff')
    await w.clock.advance(20_000)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.toasts.some(t => /handoff/i.test(t))).toBe(true)
  })

  for (const reason of ['aborted', 'error', 'refusal']) {
    test(`C15 a ${reason} turn during the handoff fails the cycle, even with a good file`, async ($, on) => {
      const w = world(on)
      await tapped($, w)
      w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
      await turn($, { reason, isAborted: reason === 'aborted' })
      expect(phaseOf(w)).toBe('failed')
    })
  }

  test('C5 a subagent turn does not check the file', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($, { agentId: 'sub-1' })
    expect(phaseOf(w)).toBe('handoff')
  })
})

// Stage 3: the idle poll, the compact and the resume. C6 idle only, C7 one compact and the compare-and-set race, C8 no resume after a skip,
// C9 one resume, C10 three tries, C16 the guard just before the compact, C18 a dropped resume, C19 reload in resuming, C21 the compacting deadline.
const POLL = 2000
const toReady = async ($: Engine, w: ReturnType<typeof world>) => {
  await tapped($, w)
  w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
  await turn($)
  expect(phaseOf(w)).toBe('ready')
}
const pollOnce = async (w: ReturnType<typeof world>) => {
  await w.clock.advance(POLL)
  await w.clock.advance(1)
}
const resumes = (w: ReturnType<typeof world>) => w.seen.submits.filter(s => s.text.startsWith('Context resume'))
/** The turn of the newest resume text starts. */
const startResumeTurn = ($: Engine, w: ReturnType<typeof world>, turnId = 't1') => startTurn($, turnId, framed(resumes(w).at(-1)?.text ?? ''))

describe('ctx-cycle compact and resume (engine)', () => {
  test('S1 ready and idle with a clear guard: one compact, then one resume with consent, in that order', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
    expect(phaseOf(w)).toBe('resuming')
    // The consent words are never given to a hook (see H1), so the test cannot read them; sendResume passes them.
    expect(resumes(w)[0]?.text).toContain('https://app.notion.com/p/abc')
    expect(resumes(w)[0]?.text).toContain('resume-handoff')
  })

  for (const status of ['busy', 'waiting', 'absent'] as const) {
    test(`C6 a ${status} session never compacts; once idle it does`, async ($, on) => {
      const w = world(on, { status })
      await toReady($, w)
      await pollOnce(w)
      await pollOnce(w)
      expect(w.seen.events).toEqual([])
      w.live.status = 'idle'
      await pollOnce(w)
      expect(w.seen.events).toEqual(['compact', 'resume'])
    })
  }

  test('C16 a guard that turns deferred at the poll holds the compact; clear again, it runs', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.live.guard = 'deferred'
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('ready')
    w.live.guard = 'clear'
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
  })

  test('C7 another copy that writes the record between the guard and the compact wins: no compact from this copy', async ($, on) => {
    let bump = false
    const w = world(on, {
      onGuard: () => {
        if (!bump) return
        const row = w.kv.get(`ctx-cycle:${SID}`)
        if (row !== undefined) w.kv.set(`ctx-cycle:${SID}`, { value: row.value, version: row.version + 1 })
      },
    })
    await toReady($, w)
    bump = true
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
  })

  test('C7 C9 a later answer turn and a second poll cause no second compact and no second resume', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    await pollOnce(w)
    // The compact made the session small: over 40 percent the turn after the cycle asks again (RC3).
    o.tokens = 100_000
    await turn($)
    await pollOnce(w)
    await turn($)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
    expect(w.seen.asks.length).toBe(1)
  })

  test('C9 the first answer turn after the resume closes the cycle (done); the next one returns it to idle', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    await pollOnce(w)
    o.tokens = 100_000
    await startResumeTurn($, w)
    await turn($)
    expect(phaseOf(w)).toBe('done')
    await turn($)
    expect(phaseOf(w)).toBe('idle')
  })

  test('C8 a skipped compact fails the cycle: no resume, Dave told', async ($, on) => {
    const w = world(on, { compact: 'skip' })
    await toReady($, w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.toasts.some(t => /skipped/i.test(t))).toBe(true)
  })

  test('C10 a rejected compact tries again, and the third rejection fails the cycle', async ($, on) => {
    const w = world(on, { compact: 'throw' })
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('ready')
    await pollOnce(w)
    expect(phaseOf(w)).toBe('ready')
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'compact', 'compact'])
    expect(phaseOf(w)).toBe('failed')
    await pollOnce(w)
    expect(w.seen.events.length).toBe(3)
    expect(resumes(w)).toEqual([])
  })

  test('C21 a compact that never answers fails the cycle after 5 minutes and sends no resume', async ($, on) => {
    const w = world(on, { compact: 'hang' })
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('compacting')
    await w.clock.advance(5 * 60_000 + 1000)
    expect(phaseOf(w)).toBe('failed')
    expect(resumes(w)).toEqual([])
  })

  test('C18 a dropped resume text fails the cycle', async ($, on) => {
    const w = world(on, { dropResume: true })
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('failed')
  })

  test('C15 a refused resume turn fails the cycle', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    await pollOnce(w)
    await startResumeTurn($, w)
    await turn($, { reason: 'refusal' })
    expect(phaseOf(w)).toBe('failed')
  })

  test('C19 a reload while resuming with no resume sent fails the cycle and sends nothing', async ($, on) => {
    const rec = { v: 2, sessionId: SID, lane: null, phase: 'resuming', level: 40, phaseAt: NOW, loadToken: 'old', tapAt: NOW, handoffTurns: 0, compactAt: NOW }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    await start($)
    expect(phaseOf(w)).toBe('failed')
    expect(resumes(w)).toEqual([])
  })

  test('C20 a ready record older than 30 minutes at a reload fails and never compacts', async ($, on) => {
    const rec = { v: 2, sessionId: SID, lane: null, phase: 'ready', level: 40, phaseAt: NOW - 40 * 60_000, loadToken: 'old', tapAt: NOW - 40 * 60_000, handoffTurns: 0, handoff: { path: FILE, notionUrl: null, yamlPending: false } }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    await start($)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.events).toEqual([])
  })

  test('C20 a ready record that is fresh at a reload resumes the poll and compacts', async ($, on) => {
    const rec = { v: 2, sessionId: SID, lane: null, phase: 'ready', level: 40, phaseAt: NOW, loadToken: 'old', tapAt: NOW, handoffTurns: 0, handoff: { path: FILE, notionUrl: 'https://app.notion.com/p/abc', yamlPending: false } }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await start($)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
  })

  test('C5 a handoff file that went bad after ready (terminal status) holds the compact', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.disk.set(FILE, { text: yamlOf({ status: 'complete' }), mtimeMs: NOW + 6000 })
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('ready')
  })

  // Card ctx-cycle-repo-root (CLI major, index.ts:226): the compact was cleared by the newest file, while the resume text points at the file recorded at ready.
  test('R5 a newer handoff file that appears after ready holds the compact: the resume would name another file', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.disk.set(`${DIR}/general/2026-12-12_16-40_45a61c13_ctx-newer.yaml`, { text: yamlOf(), mtimeMs: NOW + 9000 })
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('ready')
  })
})

// Review fixes (aegis and critic, 12-12 17:27: .claudedocs/e2e-ctx-auto-cycle/10-aegis-review.md, 11-critic-review.md).
const OLD = { v: 2, sessionId: SID, lane: null, phase: 'idle', level: 0, phaseAt: NOW - 1_000_000, loadToken: 'old' }

describe('ctx-cycle review fixes (engine)', () => {
  test('A a new tap starts a clean record: nothing of the last cycle carries over', async ($, on) => {
    const rec = { ...OLD, resumeSentAt: NOW - 500_000, compactTries: 2, compactAt: NOW - 600_000, failReason: 'old', handoff: { path: 'old', notionUrl: null, yamlPending: false } }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    await tapped($, w)
    const now = w.kv.get(`ctx-cycle:${SID}`)?.value as Record<string, unknown>
    expect({ r: now.resumeSentAt, t: now.compactTries, c: now.compactAt, f: now.failReason, h: now.handoff }).toEqual({ r: undefined, t: undefined, c: undefined, f: undefined, h: undefined })
  })

  test('B a failed record at session.start goes back to idle with the level reset', async ($, on) => {
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: { ...OLD, phase: 'failed', level: 60, failReason: 'x' } } })
    await start($)
    expect(phaseOf(w)).toBe('idle')
    expect(levelOf(w)).toBe(0)
  })

  test('E a session.info that throws once does not end the poll: the compact still runs', async ($, on) => {
    const w = world(on, { infoThrowOnce: true })
    await toReady($, w)
    await pollOnce(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
  })

  test('F a session that turns busy while the guard runs is not compacted', async ($, on) => {
    let armed = false
    const w = world(on, {
      onGuard: () => {
        if (armed) w.live.status = 'busy'
      },
    })
    await toReady($, w)
    armed = true
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('ready')
  })

  test('H a resume submit that throws fails the cycle at once, not at the deadline', async ($, on) => {
    const w = world(on, { throwResume: true })
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('failed')
  })

  test('K a kill switch turned on while the cycle waits in ready stops the compact', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.env.CCV3_MOD_CTX_CYCLE_OFF = '1'
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
  })

  test('L3 the guard gets the same home folder as the mod (--home)', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    const argv = w.seen.guardArgv.at(-1) ?? []
    expect(argv[argv.indexOf('--home') + 1]).toBe('C:/home')
  })

  test('L4 CCV3_CTX_CYCLE_GUARD can name only the guard script, not any script', async ($, on) => {
    const w = world(on, { env: { CCV3_CTX_CYCLE_GUARD: 'C:/x/evil.mjs' } })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.guardArgv.length).toBeGreaterThan(0)
    expect(w.seen.guardArgv.every(a => !a.some(p => p.includes('evil')))).toBe(true)
  })

  test('J a handoff file whose name holds a space (or any odd character) is not accepted', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    w.disk.set(`${DIR}/general/2026-12-12_16-29_45a61c13_ x then run y.yaml`, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    await retryTurn($, w)
    expect(phaseOf(w)).toBe('failed')
  })

  test('G a failure toast tells Dave to rewrite a stale WAITS ON auto /compact note', async ($, on) => {
    const w = world(on, { compact: 'skip' })
    await toReady($, w)
    await pollOnce(w)
    expect(w.seen.toasts.some(x => /WAITS ON/.test(x))).toBe(true)
  })
})

// Live run 1: a failed cycle must show in Dave's window. Every phase that can fail gives one toast and one transcript line with the cause and the manual step.
const expectTold = (w: ReturnType<typeof world>, step: RegExp): void => {
  expect(phaseOf(w)).toBe('failed')
  expect(w.seen.toasts.some(t => /Ctx cycle stopped/.test(t) && step.test(t))).toBe(true)
  expect(w.seen.logs.some(t => /Ctx cycle stopped/.test(t) && step.test(t))).toBe(true)
}

describe('ctx-cycle failures are shown to Dave (engine)', () => {
  test('D1 handoff: a bad file', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    w.disk.set(FILE, { text: yamlOf({ url: null }), mtimeMs: NOW + 5000 })
    await turn($)
    await retryTurn($, w)
    expectTold(w, /create_handoff/)
  })

  test('D2 handoff: a refused turn', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await turn($, { reason: 'refusal' })
    expectTold(w, /create_handoff/)
  })

  test('D3 handoff: no turn for 15 minutes', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await w.clock.advance(15 * 60_000 + 1000)
    expectTold(w, /create_handoff/)
  })

  test('D4 ready: the session never goes idle', async ($, on) => {
    const w = world(on, { status: 'busy' })
    await toReady($, w)
    await w.clock.advance(10 * 60_000 + 1000)
    expectTold(w, /\/compact/)
  })

  test('D5 ready: a stale record at a reload', async ($, on) => {
    const rec = { v: 2, sessionId: SID, lane: null, phase: 'ready', level: 40, phaseAt: NOW - 40 * 60_000, loadToken: 'old', tapAt: NOW - 40 * 60_000, handoffTurns: 0, handoff: { path: FILE, notionUrl: null, yamlPending: false } }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    await start($)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.toasts.some(t => /Ctx cycle stopped/.test(t))).toBe(true)
    expect(w.seen.logs.some(t => /Ctx cycle stopped/.test(t))).toBe(true)
  })

  test('D6 compacting: a skipped compact', async ($, on) => {
    const w = world(on, { compact: 'skip' })
    await toReady($, w)
    await pollOnce(w)
    expectTold(w, /\/compact/)
  })

  test('D7 compacting: three rejected compacts', async ($, on) => {
    const w = world(on, { compact: 'throw' })
    await toReady($, w)
    await pollOnce(w)
    await pollOnce(w)
    await pollOnce(w)
    expectTold(w, /\/compact/)
  })

  test('D8 compacting: a compact that never answers', async ($, on) => {
    const w = world(on, { compact: 'hang' })
    await toReady($, w)
    await pollOnce(w)
    await w.clock.advance(5 * 60_000 + 1000)
    expectTold(w, /\/compact/)
  })

  test('D9 resuming: a dropped resume text', async ($, on) => {
    const w = world(on, { dropResume: true })
    await toReady($, w)
    await pollOnce(w)
    expectTold(w, /resume-handoff/)
  })

  test('D10 resuming: a refused turn after the resume', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    await pollOnce(w)
    await startResumeTurn($, w)
    await turn($, { reason: 'refusal' })
    expectTold(w, /resume-handoff/)
  })

  test('D11 resuming: a reload with no resume sent', async ($, on) => {
    const rec = { v: 2, sessionId: SID, lane: null, phase: 'resuming', level: 40, phaseAt: NOW, loadToken: 'old', tapAt: NOW, handoffTurns: 0, compactAt: NOW }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    await start($)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.toasts.some(t => /Ctx cycle stopped/.test(t))).toBe(true)
    expect(w.seen.logs.some(t => /Ctx cycle stopped/.test(t))).toBe(true)
  })
})

// Dave, 12-12: a short summary of the work since the last compact on the Ctx handoff question. A summary row is A. No model call; the ask never waits on it for long.
const BASE_Q = 'Context is at 52% (520k of 1000k tokens). Hand off, compact and resume now?'
const MARK_KEY = `ctx-cycle:mark:${SID}`
const markAt = (at: number, turns: number, files: Record<string, [number, string]> = {}) => ({ v: 1, at, trigger: 'manual', turns, files })
const asked = async ($: Engine, w: ReturnType<typeof world>) => {
  await start($)
  await turn($)
  await settle(w)
}

describe('ctx-cycle work summary on the ask (engine)', () => {
  test('A1 with a mark the question keeps today\'s sentence first and adds the counts and the goal', async ($, on) => {
    const w = world(on, {
      store: { [MARK_KEY]: markAt(NOW - 3_600_000, 4) },
      sum: { turns: 13, files: [{ path: 'a/index.ts', state: 'edited', added: 3, removed: 1 }, { path: 'a/read.ts', state: 'read', added: 0, removed: 0 }], goal: 'ship the summary' },
    })
    await asked($, w)
    const q = w.seen.asks[0] ?? ''
    expect(q.startsWith(BASE_Q)).toBe(true)
    expect(q).toMatch(/compact: 9 prompts, 1 file changed\./)
    expect(q).toContain('Goal: ship the summary')
    expect(q.length).toBeLessThanOrEqual(600)
  })

  test('A2 with no mark the label says where the count starts', async ($, on) => {
    const w = world(on, { sum: { turns: 13, files: [{ path: 'a.ts', state: 'edited', added: 1, removed: 0 }] } })
    await asked($, w)
    expect(w.seen.asks[0]).toContain('This session: 13 prompts, 1 file changed.')
  })

  test('A3 a read that never answers: the ask shows today\'s text after 400 ms, not before', async ($, on) => {
    // The other mods read the same atoms at session.start and at each turn, so the read hangs only after the turn that asks.
    const sum = { hang: false }
    const w = world(on, { sum })
    await start($)
    await turn($)
    sum.hang = true
    await settle(w)
    expect(w.seen.asks).toEqual([])
    await w.clock.advance(450)
    expect(w.seen.asks).toEqual([BASE_Q])
  })

  test('A4 a fact that cannot be read never stops the ask: it appears at once, with today\'s sentence first', async ($, on) => {
    const w = world(on, { sum: { throwFacts: true, turns: null } })
    await asked($, w)
    expect(w.seen.asks.length).toBe(1)
    expect(w.seen.asks[0]?.startsWith(BASE_Q)).toBe(true)
  })

  test('A5 the files mod off: no file count (never a false zero), the prompt count stays', async ($, on) => {
    const w = world(on, { env: { CCV3_MOD_FILES_OFF: '1' }, sum: { turns: 7 } })
    await asked($, w)
    expect(w.seen.asks[0]).not.toContain('files changed')
    expect(w.seen.asks[0]).not.toContain('file changed')
    expect(w.seen.asks[0]).toContain('7 prompts')
  })

  test('A6 a mark from before the session start is ignored', async ($, on) => {
    const w = world(on, { store: { [MARK_KEY]: markAt(NOW - 9_000_000, 4) }, sum: { turns: 13, startedAt: NOW - 3_600_000 } })
    await asked($, w)
    expect(w.seen.asks[0]).toContain('Since start')
    expect(w.seen.asks[0]).toContain('13 prompts')
    expect(w.seen.asks[0]).not.toContain('compact:')
  })

  test('A7 commit subjects since the mark become the Done line, from git log in the session folder', async ($, on) => {
    const w = world(on, { store: { [MARK_KEY]: markAt(NOW - 3_600_000, 4) }, sum: { turns: 6, gitOut: 'fix: one\nfix: two\nfix: three\n' } })
    await asked($, w)
    expect(w.seen.asks[0]).toContain('Done: fix: one; fix: two')
    expect(w.seen.asks[0]).not.toContain('fix: three')
    expect(w.seen.gitArgv[0]?.[0]).toBe('git')
    expect(w.seen.gitArgv[0]?.some(a => a.startsWith('--since'))).toBe(true)
  })

  test('A7 with no mark git is not asked (no boundary, no commits claimed)', async ($, on) => {
    const w = world(on, { sum: { turns: 6, gitOut: 'fix: one\n' } })
    await asked($, w)
    expect(w.seen.gitArgv).toEqual([])
    expect(w.seen.asks[0]).not.toContain('Done:')
  })

  test('A8 the header, the options and the tap path stay as they were: Yes still starts the handoff', async ($, on) => {
    const w = world(on, { answer: YES, sum: { turns: 6 } })
    await asked($, w)
    expect(phaseOf(w)).toBe('handoff')
    expect(w.seen.submits.some(s => s.text.startsWith('Context handoff'))).toBe(true)
  })
})

// Card ctx-cycle-second-chance. Live 12-14 (two sessions): Dave tapped while a turn ran. That turn's end was judged as the handoff answer,
// 45 ms before the handoff text was even delivered. Only the turn that starts with the handoff text is the answer.
// W1-W4 the wrong turn and the clock; B1-B7 the one second request; Z1-Z3 a resume turn that has started.
const tapOnly = async ($: Engine, w: ReturnType<typeof world>) => {
  await start($)
  await turn($)
  await settle(w)
  expect(phaseOf(w)).toBe('handoff')
}
const OLD_FILE = { text: yamlOf(), mtimeMs: NOW - 1000 }
const GOOD_FILE = { text: yamlOf(), mtimeMs: NOW + 5000 }

describe('ctx-cycle judges the handoff turn only (engine)', () => {
  test('W1 a running turn ends between the tap and the handoff text: the cycle waits, and the handoff turn still moves it to ready', async ($, on) => {
    const w = world(on)
    await tapOnly($, w)
    w.disk.set(FILE, OLD_FILE)
    await turn($, { turnId: 'running' })
    expect({ phase: phaseOf(w), toasts: w.seen.toasts }).toEqual({ phase: 'handoff', toasts: [] })
    await startHandoff($, w, 'h1')
    w.disk.set(FILE, GOOD_FILE)
    await turn($, { turnId: 'h1' })
    expect(phaseOf(w)).toBe('ready')
  })

  for (const reason of ['aborted', 'error', 'refusal']) {
    test(`W2 another turn that ends as ${reason} never moves the phase`, async ($, on) => {
      const w = world(on)
      await tapOnly($, w)
      await turn($, { turnId: 'running', reason, isAborted: reason === 'aborted' })
      expect(phaseOf(w)).toBe('handoff')
    })
  }

  test('W3 a tap that waits 16 minutes: the 15 minutes start with the handoff turn, and the mirror phaseAt is new for create_handoff', async ($, on) => {
    const w = world(on)
    await tapOnly($, w)
    await w.clock.advance(16 * 60_000)
    expect(phaseOf(w)).toBe('handoff')
    await startHandoff($, w, 'h1')
    const mirror = JSON.parse(w.seen.writes.filter(x => x.path.includes('ctx-cycle')).at(-1)?.data ?? '{}') as { phase?: string; phaseAt?: number }
    expect(mirror).toMatchObject({ phase: 'handoff', phaseAt: NOW + 16 * 60_000 + 2 })
    await w.clock.advance(10 * 60_000)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 20 * 60_000 })
    await turn($, { turnId: 'h1' })
    expect(phaseOf(w)).toBe('ready')
  })

  test('W4 no handoff turn at all: the 30 minute tap age ends the cycle, not before', async ($, on) => {
    const w = world(on)
    await tapOnly($, w)
    await w.clock.advance(30 * 60_000 - 10_000)
    expect(phaseOf(w)).toBe('handoff')
    await w.clock.advance(20_000)
    expectTold(w, /create_handoff/)
  })
})

describe('ctx-cycle second request (engine)', () => {
  test('B1 a bad handoff turn sends one second request that names what is missing, and the cycle stays in handoff', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await turn($)
    await w.clock.advance(1)
    expect({ phase: phaseOf(w), sent: handoffs(w).length, toasts: w.seen.toasts }).toEqual({ phase: 'handoff', sent: 2, toasts: [] })
    expect(handoffs(w)[1]?.text).toContain('no handoff file')
    expect(handoffs(w)[1]?.text).toContain(SID)
    expect(handoffs(w)[1]?.text).toContain('/create_handoff')
  })

  test('B2 a good file in the second turn moves the cycle to ready', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await turn($)
    await w.clock.advance(1)
    await startHandoff($, w, 't2')
    w.disk.set(FILE, GOOD_FILE)
    await turn($, { turnId: 't2' })
    expect(phaseOf(w)).toBe('ready')
  })

  test('B3 a second bad turn fails the cycle, and no third request goes out', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await turn($)
    await retryTurn($, w)
    await w.clock.advance(1)
    expect({ phase: phaseOf(w), sent: handoffs(w).length }).toEqual({ phase: 'failed', sent: 2 })
    expectTold(w, /create_handoff/)
  })

  test('B4 an aborted handoff turn gets no second request', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await turn($, { reason: 'aborted', isAborted: true })
    await w.clock.advance(1)
    expect({ phase: phaseOf(w), sent: handoffs(w).length }).toEqual({ phase: 'failed', sent: 1 })
  })

  test('B5 a reload after the retry was recorded sends nothing again', async ($, on) => {
    const rec = { v: 2, sessionId: SID, lane: null, phase: 'handoff', level: 40, phaseAt: NOW, loadToken: 'old', tapAt: NOW, handoffRetried: true }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: rec } })
    await start($)
    await turn($)
    await w.clock.advance(1)
    expect({ phase: phaseOf(w), sent: handoffs(w).length }).toEqual({ phase: 'handoff', sent: 0 })
  })

  test('B6 a bad turn on a tap older than 30 minutes gets no second request', async ($, on) => {
    const w = world(on)
    await tapOnly($, w)
    await w.clock.advance(29 * 60_000)
    await startHandoff($, w, 'h1')
    await w.clock.advance(2 * 60_000)
    await turn($, { turnId: 'h1' })
    await w.clock.advance(1)
    expect(handoffs(w).length).toBe(1)
    expect(phaseOf(w)).toBe('failed')
  })

  test('B7 another copy that writes the record while the file is read wins: this copy sends nothing', async ($, on) => {
    let bump = false
    const w = world(on, {
      onList: () => {
        const row = w.kv.get(`ctx-cycle:${SID}`)
        if (bump && row !== undefined) w.kv.set(`ctx-cycle:${SID}`, { value: row.value, version: row.version + 1 })
        bump = false
      },
    })
    await tapped($, w)
    w.disk.set(`${DIR}/general/2026-12-12_16-29_deadbeef_other.yaml`, GOOD_FILE)
    bump = true
    await turn($)
    await w.clock.advance(1)
    expect(handoffs(w).length).toBe(1)
  })
})

describe('ctx-cycle resume turn (engine)', () => {
  const toResuming = async ($: Engine, w: ReturnType<typeof world>) => {
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('resuming')
  }

  test('Z1 a resume turn that has started is not failed by the 5 minute deadline; its end closes the cycle', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await startTurn($, 'r1', framed(resumes(w)[0]?.text ?? ''))
    await w.clock.advance(6 * 60_000)
    expect(phaseOf(w)).toBe('resuming')
    await turn($, { turnId: 'r1' })
    expect(phaseOf(w)).toBe('done')
  })

  // 30 minutes since card ctx-cycle-repair: the text can wait behind a long turn.
  test('Z2 a resume text whose turn never starts still fails after 30 minutes', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await w.clock.advance(30 * 60_000 + 1000)
    expectTold(w, /resume command/)
  })

  test('Z3 another turn that ends does not close or fail a started resume', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await startTurn($, 'r1', framed(resumes(w)[0]?.text ?? ''))
    await turn($, { turnId: 'other', reason: 'aborted', isAborted: true })
    await turn($, { turnId: 'other' })
    expect(phaseOf(w)).toBe('resuming')
  })
})

// Card ctx-cycle-failed-unmute (findings .claudedocs/coordination/ctx-ask-miss-2026-12-15.md). A failed cycle used to mute the mod until the next
// session start, and an unanswered question used up its level. The rows below name the failure each one catches.
// U1  a failed record at level 40 and a 71 percent turn: the question comes back at level 60 (the seat missed 71.9 and 70.1 percent for hours)
// U2  run 2: a failed record is reset on the first later answer turn and asks at the current level (a failed level 40 at 55 percent stayed silent for 5 hours, 12-17)
// U3  a record that fails on THIS turn is not reset on the same turn (the failure stays shown until a later turn)
// U4  an asking deadline gives the level back, so each later turn asks again (card team-duty-states: 21 questions with no answer in one night)
// U5  "Not now" still keeps the level: no second question at the same level
// L1-L5 one line per ask outcome in ~/.claude/state/ctx-cycle/<sid>.log.jsonl, with no question text
describe('ctx-cycle a failed cycle no longer mutes the question (engine)', () => {
  const FAILED = { v: 2, sessionId: SID, lane: null, phase: 'failed', level: 40, phaseAt: NOW - 60_000, loadToken: 'old', failReason: 'the handoff request was refused', tapAt: NOW - 120_000 }
  // The record fails during the session: set it after the start (a start of a later run resets it by design, test B).
  const failedWorld = async ($: Engine, w: ReturnType<typeof world>, rec: Record<string, unknown> = FAILED) => {
    await start($)
    w.kv.set(`ctx-cycle:${SID}`, { value: rec, version: 9 })
  }
  const logOf = (w: ReturnType<typeof world>): Array<Record<string, unknown>> =>
    (w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>)

  test('U1 a failed record at level 40 and a 71 percent turn: the question comes at level 60', async ($, on) => {
    const w = world(on, { tokens: 710_000, answer: 'Not now' })
    await failedWorld($, w)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    expect(levelOf(w)).toBe(60)
  })

  test('U2 a failed record at level 40 and a 55 percent turn asks again: the kept level no longer mutes it', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'Not now' })
    await failedWorld($, w)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    expect(levelOf(w)).toBe(40)
    expect((recOf(w) as { failReason?: string }).failReason).toBeUndefined()
  })

  test('U2b a failed record that kept level 60 and a 45 percent turn asks at level 40, the current level', async ($, on) => {
    const w = world(on, { tokens: 450_000, answer: 'Not now' })
    await failedWorld($, w, { ...FAILED, level: 60 })
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    expect(levelOf(w)).toBe(40)
  })

  test('U2c a failed record with no ask due goes to idle on the next answer turn with the level reset', async ($, on) => {
    const w = world(on, { tokens: 350_000, answer: 'Not now' })
    await failedWorld($, w, { ...FAILED, level: 60 })
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
    expect(levelOf(w)).toBe(0)
    expect(w.seen.asks).toEqual([])
  })

  test('U3 a cycle that fails on this very turn stays failed until a later turn, which asks again', async ($, on) => {
    const w = world(on, { tokens: 710_000, answer: YES, drop: true })
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    expect(w.seen.asks.length).toBe(1)
    // Run 2: the later turn resets the failed record and asks again at the current percent (here the mock drops the handoff text again, so it fails again).
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(2)
  })

  test('U4 a question that nobody answers for 10 minutes keeps its level: the next answer turn of a window that works asks nothing', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'hang', status: 'busy' })
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    await w.clock.advance(10 * 60_000 + 1000)
    expect(phaseOf(w)).toBe('idle')
    expect(levelOf(w)).toBe(40)
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('U5 Not now keeps the level: no second question at the same level', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    expect(levelOf(w)).toBe(40)
  })

  test('L1 a question shown and answered Not now leaves asked, then not-now', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(logOf(w).map(l => l.outcome)).toEqual(['asked', 'not-now'])
    expect(logOf(w)[0]).toMatchObject({ level: 40 })
  })

  test('L2 a deferred guard leaves one deferred line and asks nothing', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'deferred' })
    await start($)
    await turn($)
    await settle(w)
    expect(logOf(w).map(l => l.outcome)).toEqual(['deferred'])
    expect(w.seen.asks).toEqual([])
  })

  test('L3 a Yes leaves asked, then yes', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: YES })
    await start($)
    await turn($)
    await settle(w)
    expect(logOf(w).map(l => l.outcome)).toEqual(['asked', 'yes'])
  })

  test('L4 a question nobody answers leaves asked, then no-answer at the deadline', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'hang', status: 'busy' })
    await start($)
    await turn($)
    await settle(w)
    await w.clock.advance(10 * 60_000 + 1000)
    expect(logOf(w).map(l => l.outcome)).toEqual(['asked', 'no-answer'])
  })

  test('L5 a question that throws leaves asked, then throw', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'dismiss' })
    await start($)
    await turn($)
    await settle(w)
    expect(logOf(w).map(l => l.outcome)).toEqual(['asked', 'throw'])
  })

  test('L6 the log holds numbers and fixed words only: no question text, no session id in a line', async ($, on) => {
    const w = world(on, { tokens: 550_000, answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    const text = w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? ''
    expect(text).not.toContain('Hand off')
    expect(text).not.toContain(SID)
    expect(text.length).toBeGreaterThan(0)
  })
})

// Run 2 (12-17): 40 / 60 / 30, a stored level of the old table, and a deferral that never stays silent.
// M1  a stored level 50 or 70 stays on the old table: a Not now at 50 is silent at 41 to 59 under the new one
// V1  a deferral logs no reason: the guard's reasons, an exit, an unparsable answer and a failed run each name themselves
// V2  three deferrals in a row reach Dave once, with the reason; a fourth says nothing more
// V3  a deferral 30 minutes after the first reaches Dave
// V4  the streak outlives a clear guard: the next run could never notify, or the notice repeats
describe('ctx-cycle run 2: levels at 40, a deferral that is never silent (engine)', () => {
  const logOf = (w: ReturnType<typeof world>): Array<Record<string, unknown>> =>
    (w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>)
  const notices = (w: ReturnType<typeof world>): string[] => [...w.seen.toasts, ...w.seen.logs].filter(t => /held back/.test(t))
  const streakOf = (w: ReturnType<typeof world>) => w.kv.get(`ctx-cycle:${SID}`)?.value as { deferCount?: number; deferSince?: number; deferNoticed?: boolean } | undefined

  for (const [stored, want] of [[50, 40], [70, 60]] as const) {
    test(`M1 a stored level ${stored} is level ${want} after the session starts`, async ($, on) => {
      const w = world(on, { store: { [`ctx-cycle:${SID}`]: { ...OLD, level: stored } } })
      await start($)
      expect(levelOf(w)).toBe(want)
    })
  }

  test('M1 an unanswered question restores the migrated level, not the old one', async ($, on) => {
    const w = world(on, { tokens: 450_000, answer: 'hang', store: { [`ctx-cycle:${SID}`]: { ...OLD, level: 0 } } })
    await start($)
    await turn($)
    await settle(w)
    expect(levelOf(w)).toBe(40)
    w.kv.set(`ctx-cycle:${SID}`, { value: { ...(w.kv.get(`ctx-cycle:${SID}`)?.value as object), prevLevel: 50 }, version: 20 })
    await w.clock.advance(10 * 60_000 + 1000)
    expect(levelOf(w)).toBe(40)
  })

  const reasons: Array<['deferred' | 'exit1' | 'junk' | 'throw', string]> = [
    ['deferred', 'run-lock live'],
    ['exit1', 'guard exit 1'],
    ['junk', 'guard output unparsable'],
    ['throw', 'guard run rejected or timed out'],
  ]
  for (const [guard, reason] of reasons) {
    test(`V1 a ${guard} guard logs its reason: ${reason}`, async ($, on) => {
      const w = world(on, { tokens: 550_000, guard })
      await start($)
      await turn($)
      await settle(w)
      expect(logOf(w)).toHaveLength(1)
      expect(logOf(w)[0]).toMatchObject({ outcome: 'deferred', reason })
    })
  }

  test('V1 the logged reason holds no session id', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'deferred' })
    await start($)
    await turn($)
    await settle(w)
    expect(JSON.stringify(logOf(w))).not.toContain(SID)
  })

  test('V2 the third deferral in a row shows one notice naming the reason; the first two and the fourth show none', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'deferred' })
    await start($)
    for (const id of ['t1', 't2']) {
      await turn($, { turnId: id })
      await settle(w)
      expect(notices(w)).toEqual([])
    }
    await turn($, { turnId: 't3' })
    await settle(w)
    expect(w.seen.toasts.filter(t => /held back/.test(t))).toHaveLength(1)
    expect(w.seen.logs.filter(t => /held back/.test(t))).toHaveLength(1)
    expect(notices(w).every(t => t.includes('run-lock live'))).toBe(true)
    await turn($, { turnId: 't4' })
    await settle(w)
    expect(notices(w)).toHaveLength(2)
    expect(w.seen.asks).toEqual([])
    expect(logOf(w).map(l => l.outcome)).toEqual(['deferred', 'deferred', 'deferred', 'deferred'])
  })

  test('V3 a second deferral 29 minutes after the first shows no notice', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'deferred' })
    await start($)
    await turn($, { turnId: 't1' })
    await settle(w)
    await w.clock.advance(29 * 60_000)
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(streakOf(w)?.deferCount).toBe(2)
    expect(notices(w)).toEqual([])
  })

  test('V3b defer once, wait 31 minutes, defer again: the notice comes on the second deferral, not the third', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'deferred' })
    await start($)
    await turn($, { turnId: 't1' })
    await settle(w)
    expect(notices(w)).toEqual([])
    await w.clock.advance(31 * 60_000)
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(streakOf(w)?.deferCount).toBe(2)
    expect(w.seen.toasts.filter(t => /held back 2 times/.test(t))).toHaveLength(1)
  })

  test('V5 a timeout of the guard run is logged as "guard timed out"', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'timeout' })
    await start($)
    await turn($)
    await settle(w)
    expect(logOf(w)[0]).toMatchObject({ outcome: 'deferred', reason: 'guard timed out' })
  })

  test('V6 a stale streak on the record is dropped at session start: no instant notice, a fresh notice after three new deferrals', async ($, on) => {
    const stale = { ...OLD, deferCount: 9, deferSince: NOW - 5 * 3_600_000, deferNoticed: true }
    const w = world(on, { tokens: 550_000, guard: 'deferred', store: { [`ctx-cycle:${SID}`]: stale } })
    await start($)
    expect(streakOf(w)?.deferCount).toBeUndefined()
    expect(streakOf(w)?.deferSince).toBeUndefined()
    expect(streakOf(w)?.deferNoticed).toBeUndefined()
    for (const id of ['t1', 't2']) {
      await turn($, { turnId: id })
      await settle(w)
    }
    expect(notices(w)).toEqual([])
    await turn($, { turnId: 't3' })
    await settle(w)
    expect(w.seen.toasts.filter(t => /held back 3 times/.test(t))).toHaveLength(1)
  })

  test('V4 a clear guard ends the streak: the question comes and no count is kept', async ($, on) => {
    const w = world(on, { tokens: 550_000, guard: 'deferred', answer: 'Not now' })
    await start($)
    for (const id of ['t1', 't2']) {
      await turn($, { turnId: id })
      await settle(w)
    }
    expect(streakOf(w)?.deferCount).toBe(2)
    w.live.guard = 'clear'
    await turn($, { turnId: 't3' })
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    expect(streakOf(w)?.deferCount).toBeUndefined()
    expect(notices(w)).toEqual([])
  })

  test('V4 a reading that falls under the ask line ends the streak', async ($, on) => {
    const opts = { tokens: 550_000, guard: 'deferred' as const }
    const w = world(on, opts)
    await start($)
    await turn($, { turnId: 't1' })
    await settle(w)
    expect(streakOf(w)?.deferCount).toBe(1)
    opts.tokens = 200_000
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(streakOf(w)?.deferCount).toBeUndefined()
  })
})

// Run 2 review (12-17): the guard that holds the compact in ready. R6-R7 the reason is lost: the log shows nothing and the deadline blames the session.
// H1r  a guard hold in ready logs one deferred line per reason change, not one per 2 s poll
// H2r  the ready deadline names the last guard reason
// H3r  a clear guard drops the hold and the compact runs
describe('ctx-cycle run 2: the guard holds the compact in ready (engine)', () => {
  const deferredLog = (w: ReturnType<typeof world>): Array<Record<string, unknown>> =>
    (w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>).filter(l => l.outcome === 'deferred')
  const holdOf = (w: ReturnType<typeof world>) => (w.kv.get(`ctx-cycle:${SID}`)?.value as { guardHold?: string } | undefined)?.guardHold

  test('H1r a held compact logs one deferred line for a reason however many polls run, and a new line when the reason changes', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.live.guard = 'deferred'
    for (let i = 0; i < 3; i++) await pollOnce(w)
    expect(deferredLog(w).map(l => l.reason)).toEqual(['run-lock live'])
    expect(w.seen.events).toEqual([])
    w.live.guard = 'exit1'
    await pollOnce(w)
    await pollOnce(w)
    expect(deferredLog(w).map(l => l.reason)).toEqual(['run-lock live', 'guard exit 1'])
    expect(phaseOf(w)).toBe('ready')
  })

  test('H2r the ready deadline names the last guard reason, not only the session state', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.live.guard = 'exit1'
    await pollOnce(w)
    await w.clock.advance(10 * 60_000 + 1000)
    expect(phaseOf(w)).toBe('failed')
    expect(recOf(w)?.failReason).toContain('guard exit 1')
  })

  test('H2r a ready deadline with no guard hold keeps its old text', async ($, on) => {
    const w = world(on, { status: 'busy' })
    await toReady($, w)
    await w.clock.advance(10 * 60_000 + 1000)
    expect(recOf(w)?.failReason).toContain('did not go idle')
  })

  test('H3r a guard that clears drops the hold and the compact runs', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.live.guard = 'deferred'
    await pollOnce(w)
    expect(holdOf(w)).toBe('run-lock live')
    w.live.guard = 'clear'
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
    expect(holdOf(w)).toBeUndefined()
  })
})

// The Claude desktop app opens a session with session.start (isInteractive false, surface null), then session.attach (surface desktop).
// DA1  a desktop session never asks: the mod sets its interactive flag only at session.start
// DA2  recovery of an old failed record does not run on the attach, so the record stays failed
// DA3  an attach from another surface (web) turns the mod on
// DA4  a kill switch is on, yet a desktop session asks
// DA5  recovery runs twice (start and attach, or on a reconnect) and breaks a live cycle: compacting becomes failed
// DA6  a reconnect (a second attach during a live cycle) runs the recovery again: compacting becomes failed
// DA7  a reload in a desktop session (a non-interactive start, desktop already attached) leaves the new copy silent
// DA8  an attach while a kill switch is on uses up the once-per-copy boot, so the mod never boots after the switch goes off
// DA9  a later session.start of the same copy (an enable, a worker respawn) no longer recovers: the once flag must guard only the attach
// DA10 a start whose roster holds another client (mobile), not the desktop, turns the mod on
describe('ctx-cycle desktop attach (engine)', () => {
  const desktop = async ($: Engine, attaches = 1, surface = 'desktop') => {
    await $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
    for (let i = 0; i < attaches; i++) await $.session.attach({ surface, clientId: `${surface}:default` } as never)
  }

  test('DA1 a desktop session and an answer turn at 40 percent: one ask', async ($, on) => {
    const w = world(on, { tokens: 400_000, answer: 'Not now' })
    await desktop($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('DA2 a failed record of an earlier run is idle with level 0 after the attach', async ($, on) => {
    const failed = { v: 2, sessionId: SID, lane: null, phase: 'failed', level: 40, phaseAt: NOW - 60_000, loadToken: 'old', failReason: 'the handoff request was refused', tapAt: NOW - 120_000 }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: failed } })
    await desktop($)
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
    expect(levelOf(w)).toBe(0)
  })

  test('DA3 an attach with surface web after a non-interactive start: no ask', async ($, on) => {
    const w = world(on, { tokens: 400_000, answer: 'Not now' })
    await desktop($, 1, 'web')
    await turn($)
    await settle(w)
    expect(w.seen.asks).toEqual([])
  })

  for (const off of ['CCV3_MODS_OFF', 'CCV3_MOD_CTX_CYCLE_OFF']) {
    test(`DA4 ${off}=1: a desktop session asks nothing`, async ($, on) => {
      const w = world(on, { tokens: 400_000, env: { [off]: '1' }, answer: 'Not now' })
      await desktop($)
      await turn($)
      await settle(w)
      expect(w.seen.asks).toEqual([])
    })
  }

  test('DA5 recovery runs once per copy: a live compacting record survives a later desktop attach', async ($, on) => {
    const w = world(on)
    await start($)
    const live = { v: 2, sessionId: SID, lane: null, phase: 'compacting', level: 40, phaseAt: NOW, loadToken: 'live', tapAt: NOW - 1000 }
    w.kv.set(`ctx-cycle:${SID}`, { value: live, version: (w.kv.get(`ctx-cycle:${SID}`)?.version ?? 0) + 1 })
    await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as never)
    await settle(w)
    expect(phaseOf(w)).toBe('compacting')
  })

  test('DA6 a reconnect attach does not recover again: a live compacting record survives the second attach', async ($, on) => {
    const w = world(on, { tokens: 400_000, answer: 'Not now' })
    await desktop($)
    const live = { v: 2, sessionId: SID, lane: null, phase: 'compacting', level: 40, phaseAt: NOW, loadToken: 'live', tapAt: NOW - 1000 }
    w.kv.set(`ctx-cycle:${SID}`, { value: live, version: (w.kv.get(`ctx-cycle:${SID}`)?.version ?? 0) + 1 })
    await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as never)
    await settle(w)
    expect(phaseOf(w)).toBe('compacting')
  })

  test('DA7 a reload in a desktop session (start isInteractive false, desktop already in the roster): the new copy asks at 40 percent', async ($, on) => {
    const w = world(on, { tokens: 400_000, answer: 'Not now', surfaces: ['desktop'] })
    await $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('DA8 an attach while a kill switch is on does not use up the boot: the next attach with the switch off recovers', async ($, on) => {
    const failed = { v: 2, sessionId: SID, lane: null, phase: 'failed', level: 40, phaseAt: NOW - 60_000, loadToken: 'old', failReason: 'the handoff request was refused', tapAt: NOW - 120_000 }
    const w = world(on, { env: { CCV3_MOD_CTX_CYCLE_OFF: '1' }, store: { [`ctx-cycle:${SID}`]: failed } })
    await desktop($)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    delete w.env.CCV3_MOD_CTX_CYCLE_OFF
    await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as never)
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
  })

  test('DA9 a later session.start of the same copy (an enable, a worker respawn) recovers again, as before the once flag', async ($, on) => {
    const failed = { v: 2, sessionId: SID, lane: null, phase: 'failed', level: 40, phaseAt: NOW - 60_000, loadToken: 'old', failReason: 'the handoff request was refused', tapAt: NOW - 120_000 }
    const w = world(on)
    await start($)
    w.kv.set(`ctx-cycle:${SID}`, { value: failed, version: (w.kv.get(`ctx-cycle:${SID}`)?.version ?? 0) + 1 })
    await start($)
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
  })

  test('DA9b a second start in a desktop process (desktop in the roster) recovers again', async ($, on) => {
    const failed = { v: 2, sessionId: SID, lane: null, phase: 'failed', level: 40, phaseAt: NOW - 60_000, loadToken: 'old', failReason: 'the handoff request was refused', tapAt: NOW - 120_000 }
    const w = world(on, { surfaces: ['desktop'] })
    await desktop($)
    w.kv.set(`ctx-cycle:${SID}`, { value: failed, version: (w.kv.get(`ctx-cycle:${SID}`)?.version ?? 0) + 1 })
    await $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
  })

  test('DA10 a non-interactive start with only a mobile client in the roster: no boot, no ask', async ($, on) => {
    const w = world(on, { tokens: 400_000, answer: 'Not now', surfaces: ['mobile'] })
    await $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
    await turn($)
    await settle(w)
    expect(w.seen.asks).toEqual([])
  })
})

// T2: the boot of one ctx-cycle copy as a state x event table (check C5).
// States (what the copy holds before the event; each begins with a non-interactive start and an empty roster, as a desktop session does):
//   fresh    not booted: nothing turned the mod on yet
//   booted   a desktop attach booted it; then a live compacting record of this copy's cycle is in the store
//   off      CCV3_MOD_CTX_CYCLE_OFF=1 and a failed record of an earlier run is in the store
// Events: start-i (session.start isInteractive true), start-nd (isInteractive false, desktop in the roster: a reload),
// start-n (isInteractive false, empty roster: -p or SDK), attach-d (session.attach desktop), attach-o (session.attach mobile).
// Probe after the event: one answer turn at 40 percent; the cell asserts the number of asks or the record's phase.
// Break it (the cell that goes red):
//   the attach hook is missing:                                  fresh + attach-d
//   the reload start hook is missing or ignores the roster:      fresh + start-nd, fresh + start-n
//   a reconnect attach recovers again (no once flag):            booted + attach-d
//   a start no longer recovers (the flag is not cleared):        booted + start-i, booted + start-nd
//   a kill switch is ignored at boot:                            off + attach-d, off + start-i
type Probe = { asks?: number; phase?: string }
const CELL_EVENTS: Record<string, ($: Engine, w: ReturnType<typeof world>) => Promise<unknown>> = {
  'start-i': $ => $.session.start({ cwd: 'C:/r', surface: 'terminal', isInteractive: true } as never),
  'start-nd': ($, w) => {
    w.roster.push('desktop')
    return $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
  },
  'start-n': ($, w) => {
    w.roster.length = 0
    return $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
  },
  'attach-d': ($, w) => {
    w.roster.push('desktop')
    return $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as never)
  },
  'attach-o': ($, w) => {
    w.roster.push('mobile')
    return $.session.attach({ surface: 'mobile', clientId: 'mobile:default' } as never)
  },
}
const T2_EVENTS = Object.keys(CELL_EVENTS)
const T2_FAILED = { v: 2, sessionId: SID, lane: null, phase: 'failed', level: 40, phaseAt: NOW - 60_000, loadToken: 'old', failReason: 'the handoff request was refused', tapAt: NOW - 120_000 }
const T2_LIVE = { v: 2, sessionId: SID, lane: null, phase: 'compacting', level: 40, phaseAt: NOW, loadToken: 'live', tapAt: NOW - 1000 }
const t2Cell = (state: string, event: string, want: Probe, expectText: string): Cell & { want: Probe } => ({ state, event, expect: expectText, want, run: true })
const T2_CELLS: Array<Cell & { want?: Probe }> = [
  t2Cell('fresh', 'start-i', { asks: 1 }, 'an interactive start boots: one ask at 40 percent'),
  t2Cell('fresh', 'start-nd', { asks: 1 }, 'a reload with the desktop in the roster boots: one ask'),
  t2Cell('fresh', 'start-n', { asks: 0 }, 'a -p start with an empty roster boots nothing: no ask'),
  t2Cell('fresh', 'attach-d', { asks: 1 }, 'the desktop attach boots: one ask'),
  t2Cell('fresh', 'attach-o', { asks: 0 }, 'a mobile attach boots nothing: no ask'),
  t2Cell('booted', 'start-i', { phase: 'failed' }, 'every start recovers, as before: the live compacting record becomes failed'),
  t2Cell('booted', 'start-nd', { phase: 'failed' }, 'a reload start recovers: compacting becomes failed'),
  t2Cell('booted', 'start-n', { phase: 'compacting' }, 'a start with an empty roster does not boot: the record is untouched'),
  t2Cell('booted', 'attach-d', { phase: 'compacting' }, 'a reconnect attach does not recover again: the record is untouched'),
  t2Cell('booted', 'attach-o', { phase: 'compacting' }, 'a mobile attach does nothing: the record is untouched'),
  t2Cell('off', 'start-i', { asks: 0, phase: 'failed' }, 'the switch stops the boot: no recovery, no ask'),
  t2Cell('off', 'start-nd', { asks: 0, phase: 'failed' }, 'the switch stops the boot: no recovery, no ask'),
  t2Cell('off', 'start-n', { asks: 0, phase: 'failed' }, 'nothing boots: no recovery, no ask'),
  t2Cell('off', 'attach-d', { asks: 0, phase: 'failed' }, 'the switch stops the boot: no recovery, no ask'),
  t2Cell('off', 'attach-o', { asks: 0, phase: 'failed' }, 'nothing boots: no recovery, no ask'),
]
const T2_KINDS = {
  duplicate: ['attach-d'],
  'second-entry': ['start-i', 'start-nd'],
  'retained-flag': ['attach-d', 'start-i'],
  'stale-read': { na: 'boot reads the record once and saves it with its version (compare-and-set); this change adds no new read' },
  'timer-overlap': { na: 'boot arms timers only for a recovered handoff or ready record, as before; the deadline tests of this file cover the timers' },
}

describe('ctx-cycle boot as a state x event table (engine)', () => {
  test('T2 the table is complete', () => {
    expect(tableProblems({ states: ['fresh', 'booted', 'off'], events: T2_EVENTS, cells: T2_CELLS, kinds: T2_KINDS })).toEqual([])
  })

  for (const cell of T2_CELLS) {
    test(`T2 ${cell.state} + ${cell.event}: ${cell.expect}`, async ($, on) => {
      const w = world(on, { tokens: 400_000, answer: 'Not now', env: cell.state === 'off' ? { CCV3_MOD_CTX_CYCLE_OFF: '1' } : {}, store: cell.state === 'off' ? { [`ctx-cycle:${SID}`]: T2_FAILED } : {} })
      await $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
      if (cell.state === 'booted') {
        await CELL_EVENTS['attach-d']!($, w)
        w.kv.set(`ctx-cycle:${SID}`, { value: T2_LIVE, version: (w.kv.get(`ctx-cycle:${SID}`)?.version ?? 0) + 1 })
      }
      await CELL_EVENTS[cell.event]!($, w)
      await settle(w)
      if (cell.want?.phase !== undefined) expect(phaseOf(w)).toBe(cell.want.phase)
      if (cell.want?.asks !== undefined) {
        await turn($)
        await settle(w)
        expect(w.seen.asks.length).toBe(cell.want.asks)
      }
    })
  }
})

// Card ctx-cycle-desktop-abort (probe 12-21): in a desktop session the engine refuses $.session.compact() and /compact run by the mod compacts.
describe('ctx-cycle desktop compact through the command (engine)', () => {
  // The measured desktop session (probe 12-22, 2d3e3521): the app's entrypoint mark, and an empty roster.
  const APP = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }
  const desktop = async ($: Engine, on: On, o: Opts) => {
    const w = world(on, { surfaces: [], env: APP, refuse: 'headless', ...o })
    w.host.manual = instructions => $.session.compact({ trigger: 'manual', instructions, messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    await toReady($, w)
    await pollOnce(w)
    return w
  }

  test('DC1 a refused compact runs /compact once, then one resume', async ($, on) => {
    const w = await desktop($, on, {})
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
    expect(phaseOf(w)).toBe('resuming')
    const lines = w.seen.logs.filter(t => t.startsWith('Compacted at '))
    expect(lines.length).toBe(1)
    expect(lines[0]).toContain('by the mod')
  })

  test('DC2 a /compact that a hook skips fails the cycle: no resume', async ($, on) => {
    const w = await desktop($, on, { command: 'skip' })
    expect(phaseOf(w)).toBe('failed')
    expect(resumes(w)).toEqual([])
    expectTold(w, /skipped/)
  })

  test('DC4 a /compact that returns with no compaction fails the cycle: no resume', async ($, on) => {
    const w = await desktop($, on, { command: 'silent' })
    expect(phaseOf(w)).toBe('failed')
    expect(resumes(w)).toEqual([])
  })

  test('DC5 a refusal that leaves the session busy queues no /compact: the poll tries again', async ($, on) => {
    const w = await desktop($, on, { refuse: 'busy' })
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('ready')
  })

  test('DC6 a terminal session never runs /compact', async ($, on) => {
    const w = await desktop($, on, { env: { CLAUDE_CODE_ENTRYPOINT: 'cli' } })
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('ready')
  })

  test('DC12 a state read that throws after the refusal runs no /compact: the poll tries again', async ($, on) => {
    const w = await desktop($, on, { refuse: 'info-throws' })
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('ready')
  })

  // Seat read 12-22: this read stood outside the try, so its failure left the record in compacting until the deadline.
  test('DC17 an entrypoint read that fails after the refusal runs no /compact: the poll tries again', async ($, on) => {
    const w = await desktop($, on, { entrypointDown: true })
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('ready')
  })

  // Review 12-22: the state was read before the log write, so a prompt typed in that gap was compacted over.
  test('DC18 a session that turns busy after the refusal is read gets no /compact', async ($, on) => {
    const w = await desktop($, on, { busyAfterRefusal: true })
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('ready')
  })

  test('DC10 a cycle that failed on its deadline during the reads runs no /compact', async ($, on) => {
    const w = await desktop($, on, { stallInfo: true })
    await w.clock.advance(5 * 60_000 + 1000)
    expect(phaseOf(w)).toBe('failed')
    w.host.release?.()
    await settle(w)
    expect(w.seen.events).toEqual(['compact'])
  })

  test('DC7 the log keeps one line with a reason for the refusal', async ($, on) => {
    const w = await desktop($, on, {})
    const log = w.seen.writes.filter(x => x.path.endsWith('.log.jsonl')).at(-1)?.data ?? ''
    expect(log).toContain('"outcome":"compact-rejected"')
    expect(log).toMatch(/"reason":"[^"]{5,}/)
  })

  // Seat ruling 12-22: the next live refusal must show both values, so the cause is read from the log and not guessed.
  test('DC15 the refusal line carries the roster and the status', async ($, on) => {
    const w = await desktop($, on, { surfaces: ['mobile'] })
    const log = w.seen.writes.filter(x => x.path.endsWith('.log.jsonl')).at(-1)?.data ?? ''
    const row = log.split('\n').find(l => l.includes('"outcome":"compact-rejected"')) ?? ''
    expect(row).toContain('"surfaces":["mobile"]')
    expect(row).toContain('"status":"idle"')
  })

  // Seat ruling 12-22: a deadline ended a live cycle and left no row (session 214bf132), so nobody could measure it.
  test('DC16 a ready deadline leaves one log row with the phase and the reason', async ($, on) => {
    const w = world(on, { status: 'busy' })
    await toReady($, w)
    await w.clock.advance(10 * 60_000 + 1000)
    expect(phaseOf(w)).toBe('failed')
    const log = w.seen.writes.filter(x => x.path.endsWith('.log.jsonl')).at(-1)?.data ?? ''
    const rows = log.split('\n').filter(l => l.includes('"outcome":"deadline"'))
    expect(rows.length).toBe(1)
    expect(rows[0]).toContain('"phase":"ready"')
    expect(rows[0]).toContain('"reason":"the session did not go idle')
    // RW1: one row for one event.
    expect(log.split('\n').filter(l => l.includes('"outcome":"failed"'))).toEqual([])
  })

  test('DC14 a copy that never booted sends no /compact, even with a ready record in the store', async ($, on) => {
    const ready = { v: 2, sessionId: SID, lane: null, phase: 'ready', level: 40, phaseAt: NOW, loadToken: 'old', tapAt: NOW - 1000 }
    const w = world(on, { surfaces: [], env: APP, refuse: 'headless', store: { [`ctx-cycle:${SID}`]: ready } })
    await $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
    await turn($)
    await w.clock.advance(60_000)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('ready')
  })
})

// Card ctx-cycle-rearm-after-compact (12-23): a session rested at 31 percent after a cycle at level 60. The level went back to 0 only under
// 30 percent, so no question came at 50, 69 and 93 percent, and the session stopped at 97.7 with "Prompt is too long".
describe('ctx-cycle asks again after a compact (engine)', () => {
  const asksAt = async ($: Engine, w: ReturnType<typeof world>, o: Opts, tokens: number): Promise<number> => {
    o.tokens = tokens
    await turn($)
    await settle(w)
    return w.seen.asks.length
  }
  /** A whole cycle from a question at 63.4 percent to the end of the resume turn, which rests at `rest`. The next answer is `then`. */
  const cycled = async ($: Engine, on: On, rest: number, then: string) => {
    const o: Opts = { tokens: 634_000 }
    const w = world(on, o)
    await toReady($, w)
    await pollOnce(w)
    expect(levelOf(w)).toBe(60)
    o.answer = then
    o.tokens = rest
    await startResumeTurn($, w)
    await turn($)
    expect(phaseOf(w)).toBe('done')
    return { o, w }
  }
  const compactBy = ($: Engine, extra: Record<string, unknown> = {}): Promise<unknown> =>
    $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'x', toolUses: [] }], ...extra } as never) as Promise<unknown>
  const IDLE_60 = { v: 2, sessionId: SID, lane: null, phase: 'idle', level: 60, phaseAt: NOW - 1000, loadToken: 'old' }
  const idle60 = async ($: Engine, on: On, more: Opts = {}) => {
    const o: Opts = { tokens: 634_000, answer: 'Not now', store: { [`ctx-cycle:${SID}`]: IDLE_60 }, ...more }
    const w = world(on, o)
    await start($)
    return { o, w }
  }

  test('RC1 a cycle at level 60 rests at 31 percent: the question comes at 50 percent', async ($, on) => {
    const { o, w } = await cycled($, on, 310_000, 'Not now')
    expect(await asksAt($, w, o, 310_000)).toBe(1)
    expect(await asksAt($, w, o, 320_000)).toBe(1)
    expect(await asksAt($, w, o, 500_000)).toBe(2)
  })

  test('RC2 a resume turn that worked on to 65 percent: the next answer turn asks', async ($, on) => {
    const { o, w } = await cycled($, on, 650_000, 'Not now')
    expect(await asksAt($, w, o, 660_000)).toBe(2)
    expect(levelOf(w)).toBe(60)
  })

  test('RC3 a session that rests over 40 percent gets one question, and Not now holds until the next line', async ($, on) => {
    const { o, w } = await cycled($, on, 450_000, 'Not now')
    expect(await asksAt($, w, o, 450_000)).toBe(2)
    expect(await asksAt($, w, o, 460_000)).toBe(2)
    expect(await asksAt($, w, o, 590_000)).toBe(2)
  })

  for (const trigger of ['manual', 'auto', 'plugin']) {
    test(`RC4 a ${trigger} compact of an idle session at level 60: silent on the old count, silent at 31, a question at 50 percent`, async ($, on) => {
      const { o, w } = await idle60($, on)
      await compactBy($, { trigger })
      // The engine still holds the count of before the compact until the next response (README, 2.1.296).
      expect(await asksAt($, w, o, 634_000)).toBe(0)
      expect(await asksAt($, w, o, 310_000)).toBe(0)
      expect(await asksAt($, w, o, 500_000)).toBe(1)
    })
  }

  test('RC5 a compact of a failed cycle: the old count draws no question', async ($, on) => {
    const { o, w } = await idle60($, on)
    w.kv.set(`ctx-cycle:${SID}`, { value: { ...(w.kv.get(`ctx-cycle:${SID}`)?.value as object), phase: 'failed', failReason: 'x' }, version: 9 })
    await compactBy($)
    expect(await asksAt($, w, o, 634_000)).toBe(0)
    expect(await asksAt($, w, o, 500_000)).toBe(1)
  })

  test('RC6 a skipped compact keeps the level: no question at 70 percent', async ($, on) => {
    const { o, w } = await idle60($, on, { compact: 'skip' })
    await compactBy($)
    expect(await asksAt($, w, o, 700_000)).toBe(0)
  })

  test('RC7 a subagent that compacts its own transcript keeps the level', async ($, on) => {
    const { o, w } = await idle60($, on)
    await compactBy($, { agentId: 'a1' })
    expect(await asksAt($, w, o, 700_000)).toBe(0)
  })

  test('RC7b a precomputed compact installs nothing, so it keeps the level', async ($, on) => {
    const { o, w } = await idle60($, on)
    await compactBy($, { trigger: 'precompute' })
    expect(await asksAt($, w, o, 700_000)).toBe(0)
  })

  // The other three phases of a cycle move since card ctx-cycle-repair (rows CR1 to CR6); compacting is the mod's own compact.
  for (const phase of ['compacting']) {
    test(`RC8 a compact by hand in phase ${phase} moves no phase: it only marks the record`, async ($, on) => {
      const { w } = await idle60($, on)
      w.kv.set(`ctx-cycle:${SID}`, { value: { ...(w.kv.get(`ctx-cycle:${SID}`)?.value as object), phase, tapAt: NOW }, version: 9 })
      const before = w.kv.get(`ctx-cycle:${SID}`)?.value as { level: number; phaseAt: number }
      await compactBy($)
      // The mark stops a second compact when the own one of the mod is then refused (row OC2).
      expect(w.kv.get(`ctx-cycle:${SID}`)?.value).toMatchObject({ phase, level: before.level, phaseAt: before.phaseAt, compactedOutside: true })
    })
  }

  test('RC9 a store that is down when the compact ends: the compact runs once and stands', async ($, on) => {
    const { o, w } = await idle60($, on)
    o.storeFail = true
    const out = (await compactBy($)) as { messages?: unknown[] }
    expect(out.messages?.length).toBe(1)
    expect(w.seen.events).toEqual(['compact:manual'])
  })

  test('RC10 a compact closes an open question: the next one comes at the 40 line', async ($, on) => {
    const { o, w } = await idle60($, on, { answer: 'hang', store: { [`ctx-cycle:${SID}`]: { ...IDLE_60, level: 40 } } })
    expect(await asksAt($, w, o, 634_000)).toBe(1)
    expect(phaseOf(w)).toBe('asking')
    await compactBy($)
    expect(phaseOf(w)).toBe('idle')
    o.answer = 'Not now'
    expect(await asksAt($, w, o, 450_000)).toBe(2)
  })

  test('RC11 a late Yes on a question that a compact closed starts no handoff, and Dave is told', async ($, on) => {
    const { o, w } = await idle60($, on, { answer: 'late', store: { [`ctx-cycle:${SID}`]: { ...IDLE_60, level: 40 } } })
    expect(await asksAt($, w, o, 634_000)).toBe(1)
    await compactBy($)
    w.host.answer?.()
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
    expect(handoffs(w)).toEqual([])
    expect(w.seen.toasts.filter(t => t.includes('already closed')).length).toBe(1)
  })

  test('RC11b a late Yes on a closed question while a newer one is open: Dave is told, and the newer one stays open', async ($, on) => {
    const { o, w } = await idle60($, on, { answer: 'late', store: { [`ctx-cycle:${SID}`]: { ...IDLE_60, level: 40 } } })
    expect(await asksAt($, w, o, 634_000)).toBe(1)
    await compactBy($)
    o.answer = 'hang'
    expect(await asksAt($, w, o, 450_000)).toBe(2)
    w.host.answer?.()
    await settle(w)
    expect(phaseOf(w)).toBe('asking')
    expect(handoffs(w)).toEqual([])
    expect(w.seen.toasts.filter(t => t.includes('already closed')).length).toBe(1)
  })

  test('RC12 a session with no record yet: the old count draws no question after a compact', async ($, on) => {
    const { o, w } = await idle60($, on, { store: {} })
    await compactBy($)
    expect(await asksAt($, w, o, 634_000)).toBe(0)
    expect(await asksAt($, w, o, 450_000)).toBe(1)
  })

  test('RC13 a cycle whose resume was refused after the compact: the old count draws no question', async ($, on) => {
    const o: Opts = { tokens: 634_000, dropResume: true }
    const w = world(on, o)
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('failed')
    o.answer = 'Not now'
    expect(await asksAt($, w, o, 634_000)).toBe(1)
    expect(await asksAt($, w, o, 450_000)).toBe(2)
  })

  test('RC14 another write at the moment the compact ends: the level still resets', async ($, on) => {
    const { o, w } = await idle60($, on)
    o.raceOnce = true
    await compactBy($)
    expect(o.raceOnce).toBe(false)
    expect(levelOf(w)).toBe(0)
  })
})

// Card team-duty-states (Dave, 12-25): one question for each level, then silence until Dave types in that session. In the night of 12-24 one session drew
// 21 questions that nobody answered, because an unanswered question gave its level back. Each row names the failure it catches.
// DT1  a turn that a timer, a peer or a background task starts asks again after a question with no answer
// DT2  the silence also covers the next line: no question at 60 percent
// DT3  Dave types and the question still does not come (the miss of 12-15 comes back)
// DT4  a prompt that is not Dave's (timer, peer, Monitor line, the mod's own text) ends the silence
// DT5  the mark of an unanswered question outlives a compact or a reading under 30 percent, and a later prompt raises the level
// DT6  typing after Not now brings the question back
// DT7  a tap on a question that is already closed: a late Yes starts a cycle or the question never comes back; a late Not now does not count as an answer
// DT8  a question lost by a reload stays silent when Dave types
// DT9  a prompt writes the record when nothing is unanswered, or with the kill switch on
// DT10 a write at the same moment loses Dave's prompt
// DT11 a fault in this mod stops Dave's prompt
// DT12 a question that Dave dismissed, or that could not be drawn, mutes the level for good: typing does not bring it back
describe('ctx-cycle one question for each level (engine)', () => {
  const TEN = 10 * 60_000 + 1000
  const KEY = `ctx-cycle:${SID}`
  const type = ($: Engine, kind = 'composer', text = 'go on') => $.prompt.submit({ text, wait: false, origin: { kind } } as never)
  const asksAt = async ($: Engine, w: ReturnType<typeof world>, o: Opts, tokens: number): Promise<number> => {
    o.tokens = tokens
    await turn($)
    await settle(w)
    return w.seen.asks.length
  }
  /** A question at `tokens` that nobody answers, past its 10 minutes, in a window that still works: an idle one starts the cycle by itself (rows AU). */
  const unanswered = async ($: Engine, on: On, tokens: number, more: Opts = {}) => {
    const o: Opts = { tokens, answer: 'hang', ...more }
    const w = world(on, o)
    await start($)
    expect(await asksAt($, w, o, tokens)).toBe(1)
    w.live.status = 'busy'
    await w.clock.advance(TEN)
    expect(phaseOf(w)).toBe('idle')
    return { o, w }
  }
  const AT_40 = { store: { [KEY]: { ...OLD, level: 40 } } }

  test('DT1 no answer, then three turns that a timer starts: one question, not four', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000)
    for (let i = 0; i < 3; i++) {
      await type($, 'scheduled-trigger', 'Seat tick.')
      expect(await asksAt($, w, o, 450_000 + i * 1000)).toBe(1)
    }
  })

  test('DT2 no answer at 40, then 60 percent: one more question, then silence again', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000)
    expect(await asksAt($, w, o, 620_000)).toBe(2)
    await w.clock.advance(TEN)
    expect(await asksAt($, w, o, 640_000)).toBe(2)
    expect(await asksAt($, w, o, 900_000)).toBe(2)
  })

  for (const kind of ['composer', 'bridge']) {
    test(`DT3 no answer, then Dave types (${kind}): the next answer turn asks once more`, async ($, on) => {
      const { o, w } = await unanswered($, on, 450_000)
      await type($, kind)
      expect(await asksAt($, w, o, 451_000)).toBe(2)
      await w.clock.advance(TEN)
      expect(await asksAt($, w, o, 452_000)).toBe(2)
    })
  }

  test('DT3b no answer at 60 in a session at level 40, then Dave types: the 60 question comes, not the 40 one', async ($, on) => {
    const { o, w } = await unanswered($, on, 620_000, AT_40)
    await type($)
    expect(levelOf(w)).toBe(40)
    expect(await asksAt($, w, o, 621_000)).toBe(2)
    expect(levelOf(w)).toBe(60)
  })

  for (const [name, kind, text] of [
    ['a timer', 'scheduled-trigger', 'Seat tick.'],
    ['a peer message', 'peer', 'START WORK'],
    ['a Monitor line', 'task-notification', 'done'],
    ['an unknown kind', 'new-kind', 'x'],
    ["the mod's own handoff text", 'composer', 'Context handoff (code-sent by ctx-cycle; Dave tapped Yes at 10:00). Run'],
    ['a PR watcher line', 'composer', 'PR watcher: #12 head abc1234 is READY'],
  ] as const) {
    test(`DT4 no answer, then ${name}: silence`, async ($, on) => {
      const { o, w } = await unanswered($, on, 450_000)
      await type($, kind, text)
      expect(await asksAt($, w, o, 451_000)).toBe(1)
    })
  }

  test('DT5 no answer at 60, then a compact: level 0, and a prompt of Dave does not raise it', async ($, on) => {
    const { o, w } = await unanswered($, on, 620_000, AT_40)
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    expect(levelOf(w)).toBe(0)
    await type($)
    expect(levelOf(w)).toBe(0)
    expect(await asksAt($, w, o, 450_000)).toBe(2)
  })

  test('DT5b no answer at 60, then a reading under 30 percent: level 0, and a prompt of Dave does not raise it', async ($, on) => {
    const { o, w } = await unanswered($, on, 620_000, AT_40)
    expect(await asksAt($, w, o, 200_000)).toBe(1)
    expect(levelOf(w)).toBe(0)
    // Before he types: his prompt clears the mark too.
    expect((w.kv.get(KEY)?.value as { unanswered?: number }).unanswered).toBeUndefined()
    await type($)
    expect(levelOf(w)).toBe(0)
    expect(await asksAt($, w, o, 450_000)).toBe(2)
  })

  test('DT6 Not now, then Dave types: no second question at the same level', async ($, on) => {
    const o: Opts = { tokens: 450_000, answer: 'Not now' }
    const w = world(on, o)
    await start($)
    expect(await asksAt($, w, o, 450_000)).toBe(1)
    await type($)
    expect(await asksAt($, w, o, 451_000)).toBe(1)
  })

  test('DT6b no answer, Dave types, then Not now: silence, also when he types again', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000)
    await type($)
    o.answer = 'Not now'
    expect(await asksAt($, w, o, 451_000)).toBe(2)
    await type($)
    expect(await asksAt($, w, o, 452_000)).toBe(2)
  })

  test('DT7 a late Yes on a question that timed out starts no handoff, Dave is told, and the next turn asks', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000, { answer: 'late' })
    w.host.answer?.()
    await settle(w)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    expect(w.seen.toasts.filter(t => t.includes('already closed')).length).toBe(1)
    expect(await asksAt($, w, o, 451_000)).toBe(2)
  })

  test('DT7b a late Not now is an answer: silence, also after Dave types', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000, { answer: 'late', lateAnswer: 'Not now' })
    w.host.answer?.()
    await settle(w)
    await type($)
    expect(await asksAt($, w, o, 451_000)).toBe(1)
    expect(levelOf(w)).toBe(40)
  })

  test('DT8 a reload while the question is open: silence on a timer turn, a question after Dave types', async ($, on) => {
    const o: Opts = { tokens: 450_000, answer: 'hang' }
    const w = world(on, o)
    await start($)
    expect(await asksAt($, w, o, 450_000)).toBe(1)
    await start($)
    expect(phaseOf(w)).toBe('idle')
    expect(await asksAt($, w, o, 451_000)).toBe(1)
    await type($)
    expect(await asksAt($, w, o, 452_000)).toBe(2)
  })

  test('DT9 a prompt with nothing unanswered writes no record; a session with no record gets none', async ($, on) => {
    const w = world(on, { tokens: 100_000, ...AT_40 })
    await start($)
    const before = JSON.stringify(w.kv.get(KEY))
    await type($)
    expect(JSON.stringify(w.kv.get(KEY))).toBe(before)
    w.kv.clear()
    await type($)
    expect(w.kv.has(KEY)).toBe(false)
  })

  test('DT9b the kill switch of this mod: a prompt moves nothing', async ($, on) => {
    const { w } = await unanswered($, on, 450_000)
    w.env.CCV3_MOD_CTX_CYCLE_OFF = '1'
    const before = JSON.stringify(w.kv.get(KEY))
    await type($)
    expect(JSON.stringify(w.kv.get(KEY))).toBe(before)
  })

  test('DT10 another write at the moment Dave types: his prompt still counts', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000)
    o.raceOnce = true
    await type($)
    expect(o.raceOnce).toBe(false)
    expect(await asksAt($, w, o, 451_000)).toBe(2)
  })

  test('DT12 a question that was dismissed: silence on a timer turn, a question after Dave types', async ($, on) => {
    const o: Opts = { tokens: 620_000, answer: 'dismiss' }
    const w = world(on, o)
    await start($)
    expect(await asksAt($, w, o, 620_000)).toBe(1)
    expect(levelOf(w)).toBe(60)
    await type($, 'scheduled-trigger', 'Seat tick.')
    expect(await asksAt($, w, o, 621_000)).toBe(1)
    await type($)
    expect(await asksAt($, w, o, 622_000)).toBe(2)
  })

  test('DT11 a record that cannot be read when Dave types: his prompt goes on, once', async ($, on) => {
    const { o, w } = await unanswered($, on, 450_000)
    o.storeFail = true
    await type($, 'composer', 'my words')
    expect(w.seen.submits.filter(s => s.text === 'my words').length).toBe(1)
  })
})

describe('compactReason', () => {
  test('DC8 the probe message keeps its words and loses the call prefix', () => {
    const real = 'ccv3-mods: $.session.compact: not available in a headless (-p / SDK) session yet: compaction here runs inside a turn (a /compact prompt); catch it and carry on'
    expect(model.compactReason(new Error(real))).toStartWith('not available in a headless')
    expect(model.compactReason(new Error(real)).length).toBeLessThanOrEqual(160)
  })
  test('DC9 ids and paths leave the reason; an empty error still says something', () => {
    expect(model.compactReason('refused for 45a61c13-0000-4000-8000-000000000000 at C:/Users/x/y.json')).toBe('refused for <id> at <path>')
    expect(model.compactReason(new Error(''))).toBe('no reason given')
  })
})

// Card ctx-cycle-repair (12-27): 66 compacts by hand in under 5 days. A compact from outside the mod must not be followed by a second one, a late resume
// is not a failure, no text asks Dave to type /compact, and each compact and each failed cycle leaves a trace.
// CR1  a compact before the handoff turn starts is followed by the mod's own compact
// CR2  a compact while the handoff is written is followed by a second compact
// CR3  a compact of a ready record is followed by a second compact
// CR4  the engine's compact (trigger auto) is treated differently from a compact by hand
// CR5  a compact before the resume turn starts leaves a cycle that later fails
// CR6  a compact inside the resume turn ends the cycle early
// LR1  a resume that waits behind a long turn fails after 5 minutes
// LR2  a resume that never starts keeps the record open for ever
// LR3  the resume turn starts late and the skill's age check refuses it
// NT   a text tells Dave to type /compact
// NL   no line says that a compact ran, or the line shows the old size
// LG   a failed cycle leaves no row, or a row does not name the copy of the mod
describe('ctx-cycle one compact per cycle and no typed compact (engine)', () => {
  const compactBy = ($: Engine, trigger = 'manual'): Promise<unknown> =>
    $.session.compact({ trigger, messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never) as Promise<unknown>
  const toResuming = async ($: Engine, w: ReturnType<typeof world>) => {
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('resuming')
  }
  const startResume = ($: Engine, w: ReturnType<typeof world>) => startTurn($, 'r1', framed(resumes(w)[0]?.text ?? ''))
  const logText = (w: ReturnType<typeof world>): string => w.seen.writes.filter(x => x.path.endsWith('.log.jsonl')).at(-1)?.data ?? ''
  const phaseAtOf = (w: ReturnType<typeof world>): number => (w.kv.get(`ctx-cycle:${SID}`)?.value as { phaseAt: number }).phaseAt
  const compactLines = (w: ReturnType<typeof world>): string[] => w.seen.logs.filter(t => t.startsWith('Compacted at '))

  test('CR1 a compact before the handoff turn starts: idle at level 0, and the late handoff turn compacts nothing', async ($, on) => {
    const w = world(on)
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('handoff')
    await compactBy($)
    expect(phaseOf(w)).toBe('idle')
    expect(levelOf(w)).toBe(0)
    await startHandoff($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual'])
  })

  test('CR2 a compact while the handoff is written: the turn finishes the file, no second compact, one resume', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await compactBy($)
    expect(phaseOf(w)).toBe('handoff')
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    await settle(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
    expect(phaseOf(w)).toBe('resuming')
  })

  for (const [trigger, seen] of [['manual', 'compact:manual'], ['auto', 'compact']] as const) {
    test(`CR3 CR4 a ${trigger} compact of a ready record: one resume, no second compact`, async ($, on) => {
      const w = world(on)
      await toReady($, w)
      await compactBy($, trigger)
      await settle(w)
      await pollOnce(w)
      expect(w.seen.events).toEqual([seen, 'resume'])
      expect(phaseOf(w)).toBe('resuming')
    })
  }

  test('CR5 a compact before the resume turn starts: idle at level 0', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await compactBy($)
    expect(phaseOf(w)).toBe('idle')
    expect(levelOf(w)).toBe(0)
  })

  test('CR6 a compact inside the resume turn moves nothing: the end of that turn closes the cycle', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await startResume($, w)
    await compactBy($, 'auto')
    expect(phaseOf(w)).toBe('resuming')
    await turn($, { turnId: 'r1' })
    expect(phaseOf(w)).toBe('done')
  })

  test('LR1 a resume that waits 20 minutes is not failed and leaves no deadline row', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await w.clock.advance(20 * 60_000)
    expect(phaseOf(w)).toBe('resuming')
    expect(logText(w)).toContain('"outcome":"yes"')
    expect(logText(w)).not.toContain('"outcome":"deadline"')
  })

  test('LR2 a resume that never starts still fails, after 30 minutes', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await w.clock.advance(31 * 60_000)
    expect(phaseOf(w)).toBe('failed')
  })

  test('LR3 the start of the resume turn renews phaseAt', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    const sentAt = phaseAtOf(w)
    await w.clock.advance(12 * 60_000)
    await startResume($, w)
    expect(phaseAtOf(w)).toBeGreaterThanOrEqual(sentAt + 12 * 60_000)
  })

  for (const [name, o, wait] of [
    ['a compact that never answers', { compact: 'hang' }, 6 * 60_000],
    ['a skipped compact', { compact: 'skip' }, 0],
    ['a compact rejected three times', { compact: 'throw' }, 0],
    ['a session that stays busy', { status: 'busy' }, 11 * 60_000],
  ] as const) {
    test(`NT ${name}: the failure does not tell Dave to type /compact`, async ($, on) => {
      const w = world(on, { ...o })
      await toReady($, w)
      await pollOnce(w)
      await pollOnce(w)
      await pollOnce(w)
      if (wait > 0) await w.clock.advance(wait)
      expect(phaseOf(w)).toBe('failed')
      const texts = [...w.seen.toasts, ...w.seen.logs, recOf(w)?.failReason ?? '']
      expect(texts.filter(t => /run \/compact|\/compact yourself|type \/compact/i.test(t))).toEqual([])
    })
  }

  for (const [who, trigger] of [['you', 'manual'], ['the engine', 'auto']] as const) {
    test(`NL a compact by ${who} writes one line, with no size`, async ($, on) => {
      const w = world(on)
      await start($)
      await compactBy($, trigger)
      expect(compactLines(w).length).toBe(1)
      expect(compactLines(w)[0]).toMatch(new RegExp(`^Compacted at \\d\\d:\\d\\d by ${who}\\.$`))
      expect(compactLines(w)[0]).not.toMatch(/30[ ,.]?000|30k/)
    })
  }

  test('NL the compact of the mod writes one line that names the mod', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    expect(compactLines(w).length).toBe(1)
    expect(compactLines(w)[0]).toContain('by the mod')
  })

  test('LG a failed handoff leaves a row with its reason, the version and the load time of the copy', async ($, on) => {
    const w = world(on, { drop: true })
    await start($)
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    const row = logText(w).split('\n').find(l => l.includes('"outcome":"failed"')) ?? ''
    expect(row).toContain('"reason":"the handoff request was refused')
    expect(row).toContain('"version":"9.9.9"')
    expect(row).toMatch(/"loaded":"\d{4}-\d\d-\d\dT/)
  })
})

// Second review round of card ctx-cycle-repair (critic and aegis on ef84f63fc).
// TK1  a turn that only quotes the resume mark is taken as the resume turn
// TK2  the resume text and the state file share no token and no ref
// OT1  another turn between the resume send and its start closes or fails the cycle
// RL1  a reload drops a resume that was sent and has not started
// BZ1  the resume of an outside compact goes into a busy session
// BZ2  the ready deadline ends a resume that waits for an idle session, and says nothing was compacted
// OC1  the mod compacts while a compact from outside still runs
// OC2  a compact from outside during the mod's own is lost, and the retry compacts again
// LW1  a lost write at the resume send leaves the cycle hanging
// LW2  a mark that arrives while the guard runs leaves no resume
// LW3  a lost write at the start of the resume turn leaves the cycle open
// DR1  a compact that drops a sent resume says nothing
// VR1  each log row reads plugin.json again
// SC1  a failed row holds folder paths
// OC3  a compact from outside lands during the refused direct call, and /compact compacts a second time
// OC4  a marked record on the third refusal fails the cycle and sends no resume
// DR2  a compact between the two writes of the resume send drops it with no line
// OC5  the outside mark lands between the refusal and the save back to ready, and the record stays in compacting
// OC6  a write at the same moment as the last refusal leaves the record in compacting
describe('ctx-cycle the resume has one owner (engine)', () => {
  type World = ReturnType<typeof world>
  const compactBy = ($: Engine, trigger = 'manual'): Promise<unknown> =>
    $.session.compact({ trigger, messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never) as Promise<unknown>
  const toResuming = async ($: Engine, w: World) => {
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('resuming')
  }
  const key = `ctx-cycle:${SID}`
  const recordOf = (w: World) => w.kv.get(key)?.value as { resumeTurnId?: string; failReason?: string }
  /** Another writer: the record changes and its version moves. */
  const bump = (w: World, patch: Record<string, unknown> = {}): void => {
    const row = w.kv.get(key)
    if (row !== undefined) w.kv.set(key, { value: { ...(row.value as object), ...patch }, version: row.version + 1 })
  }
  const mirrorOf = (w: World) =>
    JSON.parse(w.seen.writes.filter(x => x.path.includes('ctx-cycle') && x.path.endsWith('.json')).at(-1)?.data ?? '{}') as { ref?: string; token?: string }
  const logText = (w: World): string => w.seen.writes.filter(x => x.path.endsWith('.log.jsonl')).at(-1)?.data ?? ''
  const compactLines = (w: World): string[] => w.seen.logs.filter(t => t.startsWith('Compacted at '))
  const quoted = framed('Context resume (code-sent by ctx-cycle after the compact). Run /resume-handoff --same-session https://app.notion.com/p/other now')

  test('TK1 a turn that only quotes the resume mark is not the resume turn', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await startTurn($, 'x', quoted)
    expect(recordOf(w).resumeTurnId).toBeUndefined()
    await turn($, { turnId: 'x' })
    expect(phaseOf(w)).toBe('resuming')
    await startResumeTurn($, w, 'r1')
    expect(recordOf(w).resumeTurnId).toBe('r1')
  })

  test('TK2 the resume text carries the token that the state file holds beside the ref', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    const m = mirrorOf(w)
    expect(m.ref).toBe('https://app.notion.com/p/abc')
    expect(m.token).toMatch(/^[a-z0-9]{6,}$/)
    expect(resumes(w)[0]?.text).toContain(`token ${m.token}`)
  })

  test('OT1 a turn that ends between the resume send and its start neither closes nor fails the cycle', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await turn($, { turnId: 'other' })
    expect(phaseOf(w)).toBe('resuming')
    await turn($, { turnId: 'other2', reason: 'aborted', isAborted: true })
    expect(phaseOf(w)).toBe('resuming')
    await startResumeTurn($, w, 'r1')
    await turn($, { turnId: 'r1' })
    expect(phaseOf(w)).toBe('done')
  })

  test('RL1 a reload keeps a sent resume that has not started, and it still fails after 30 minutes', async ($, on) => {
    const sent = { v: 2, sessionId: SID, lane: null, phase: 'resuming', level: 40, phaseAt: NOW, loadToken: 'old', tapAt: NOW, compactAt: NOW, resumeSentAt: NOW, resumeToken: 'abc123' }
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: sent } })
    await start($)
    expect(phaseOf(w)).toBe('resuming')
    await w.clock.advance(31 * 60_000)
    expect(phaseOf(w)).toBe('failed')
  })

  test('BZ1 the resume after an outside compact waits for an idle session', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.live.status = 'busy'
    await compactBy($)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual'])
    w.live.status = 'idle'
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
  })

  test('BZ2 a resume that waits 15 minutes for an idle session is not ended; after 30 it is, with a true reason', async ($, on) => {
    const w = world(on)
    await toReady($, w)
    w.live.status = 'busy'
    await compactBy($)
    // The deadline alone is checked here (BZ1 checks that a busy poll sends nothing): a poll every 2 s for 31 minutes passes the 5 s limit of a row.
    w.env.CCV3_MOD_CTX_CYCLE_OFF = '1'
    await w.clock.advance(15 * 60_000)
    expect(phaseOf(w)).toBe('ready')
    await w.clock.advance(16 * 60_000)
    expect(phaseOf(w)).toBe('failed')
    expect(recordOf(w).failReason).toContain('the resume was not sent')
    expect(recordOf(w).failReason).not.toContain('nothing was compacted')
  })

  test('OC1 the poll compacts nothing while a compact from outside still runs', async ($, on) => {
    const w = world(on, { holdCompact: 'manual' })
    await toReady($, w)
    const running = compactBy($)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual'])
    w.host.finish?.()
    await running
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
  })

  test('OC2 a compact from outside during the mod own one: the retry compacts nothing and the resume goes out', async ($, on) => {
    const w = world(on, { holdCompact: 'own' })
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('compacting')
    await compactBy($)
    w.host.finish?.()
    await settle(w)
    await settle(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'compact:manual', 'resume'])
    expect(compactLines(w).length).toBe(1)
    expect(compactLines(w)[0]).toContain('by you')
  })

  test('OC3 desktop: a compact from outside before the /compact command: no second compact, the resume goes out', async ($, on) => {
    const w = world(on, { surfaces: [], env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, refuse: 'headless', stallInfo: true })
    w.host.manual = () => compactBy($)
    await toReady($, w)
    await pollOnce(w)
    await compactBy($)
    w.host.release?.()
    await settle(w)
    await settle(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'compact:manual', 'resume'])
  })

  test('OC4 a compact from outside during the third try: the cycle does not fail, the resume goes out', async ($, on) => {
    const w = world(on, { holdCompact: 'own' })
    await toReady($, w)
    bump(w, { compactTries: 2 })
    await pollOnce(w)
    await compactBy($)
    w.host.finish?.()
    await settle(w)
    await settle(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'compact:manual', 'resume'])
    expect(phaseOf(w)).toBe('resuming')
  })

  test('OC5 a write between the refusal and the save back to ready is read and tried again', async ($, on) => {
    const o: Opts = { holdCompact: 'own' }
    const w = world(on, o)
    await toReady($, w)
    await pollOnce(w)
    await compactBy($)
    o.raceOnce = true
    w.host.finish?.()
    await settle(w)
    await settle(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'compact:manual', 'resume'])
  })

  test('OC6 a write at the same moment as the third refusal leaves no record in compacting', async ($, on) => {
    const o: Opts = { compact: 'throw' }
    const w = world(on, o)
    await toReady($, w)
    bump(w, { compactTries: 2 })
    o.onGuard = () => {
      o.onGuard = undefined
      o.raceOnce = true
    }
    await pollOnce(w)
    expect(phaseOf(w)).not.toBe('compacting')
  })

  test('DR2 a compact after the resuming write and before the sent mark still says that the resume stops', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    bump(w, { resumeSentAt: undefined })
    await compactBy($)
    expect(w.seen.logs.filter(t => t.includes('the resume stops')).length).toBe(1)
  })

  test('LW1 a lost write at the resume send is tried again', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    o.onUsage = () => {
      o.onUsage = undefined
      bump(w)
    }
    await pollOnce(w)
    expect(phaseOf(w)).toBe('resuming')
    expect(resumes(w).length).toBe(1)
  })

  test('LW2 a mark that arrives while the guard runs: no compact, the resume goes out', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    o.onGuard = () => {
      o.onGuard = undefined
      bump(w, { compactedOutside: true })
    }
    await pollOnce(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['resume'])
  })

  test('LW3 a lost write at the start of the resume turn is tried again', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toResuming($, w)
    o.raceOnce = true
    await startResumeTurn($, w, 'r1')
    expect(recordOf(w).resumeTurnId).toBe('r1')
  })

  test('DR1 a compact that drops a sent resume says so in one line with the ref', async ($, on) => {
    const w = world(on)
    await toResuming($, w)
    await compactBy($)
    expect(phaseOf(w)).toBe('idle')
    expect(w.seen.logs.filter(t => t.includes('the resume stops'))).toEqual(['Ctx cycle: a second compact came before the resume started, so the resume stops. The handoff is https://app.notion.com/p/abc.'])
  })

  test('VR1 a copy reads its manifest once, whatever the number of rows', async ($, on) => {
    const w = world(on, { answer: 'Not now' })
    await start($)
    await turn($)
    await settle(w)
    expect(logText(w).trim().split('\n').length).toBe(2)
    expect(w.seen.manifestReads).toBe(1)
  })

  test('SC1 a failed row holds no folder path', async ($, on) => {
    const w = world(on)
    await tapped($, w)
    await turn($)
    await retryTurn($, w)
    const row = logText(w).split('\n').find(l => l.includes('"outcome":"failed"')) ?? ''
    expect(row).toContain('<path>')
    expect(row).not.toContain('C:/r')
  })
})

// Card ctx-question-no-answer (Dave, 12-29 21:14, "Yes, when it is idle"): a question that nobody answers for 10 minutes no longer leaves the window silent until it
// is full. 36 of 138 questions since 12-26 got no answer, and he typed /compact by hand 6 times in 3 days. Each row names the failure it catches.
// AU1  the idle window does nothing after the 10 minutes, or a text says that Dave tapped
// AU2  the cycle starts before the 10 minutes are over
// AU3  a window that works is interrupted, or the wait is forgotten when it is idle again, or it starts twice
// AU4  the open question itself holds the window on "waiting", so the cycle never starts or never compacts
// AU5  "waiting" for another reason (a question of the model, a workflow) counts as idle
// AU6  Not now is overrun: in time, late while it waits, or late while the handoff is written
// AU7  Dave types and the cycle starts or goes on without him
// AU8  a failed automatic cycle starts again and again in one night
// AU9  a compact from outside is followed by an automatic one
// AU10 the switch does not turn this part off, or it turns the question off too
// AU11 the guard holds the window and the handoff goes out all the same, or the hold leaves no row
// AU12 a question that Dave closed by hand starts a cycle
// AU13 an old wait starts a cycle in a window that was just opened (app start, reload)
// AU14 another copy that writes at the same moment: two handoffs
// AU15 the log does not show which cycles started with no tap
// AU16 a background task runs on over the compact and the handoff does not name it, so the session after it does not know its log (by hand on 12-30, 08:46)
describe('ctx-cycle a question with no answer (engine)', () => {
  const TEN = 10 * 60_000 + 1000
  const MIN = 60_000
  const KEY = `ctx-cycle:${SID}`
  const type = ($: Engine, kind = 'composer', text = 'go on') => $.prompt.submit({ text, wait: false, origin: { kind } } as never)
  const rec = (w: ReturnType<typeof world>) => w.kv.get(KEY)?.value as Record<string, unknown>
  const outcomes = (w: ReturnType<typeof world>): unknown[] =>
    (w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? '').split('\n').filter(l => l.trim() !== '').map(l => (JSON.parse(l) as { outcome?: unknown }).outcome)
  const later = async (w: ReturnType<typeof world>, ms: number): Promise<void> => {
    await w.clock.advance(ms)
    await settle(w)
  }
  /** The question is open and nobody answers. */
  const open = async ($: Engine, on: On, more: Opts = {}) => {
    const o: Opts = { tokens: 450_000, answer: 'hang', ...more }
    const w = world(on, o)
    await start($)
    await turn($)
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
    return { o, w }
  }
  const goodFile = (w: ReturnType<typeof world>): void => {
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 60 * MIN })
  }

  test('AU1 no answer for 10 minutes in an idle window: one handoff, one compact, one resume, and no text says that Dave tapped', async ($, on) => {
    const { w } = await open($, on)
    await later(w, TEN)
    expect(phaseOf(w)).toBe('handoff')
    expect(handoffs(w).length).toBe(1)
    await startHandoff($, w, 'h1')
    goodFile(w)
    await turn($, { turnId: 'h1' })
    expect(phaseOf(w)).toBe('ready')
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
    expect(resumes(w).length).toBe(1)
    // The consent words are never given to a hook (see H1), so no row can read them: an automatic cycle passes none (submitText).
    for (const s of w.seen.submits) expect(s.text).not.toMatch(/tapped/i)
    expect(handoffs(w)[0]?.text).toMatch(/no answer .*standing yes of Dave/i)
  })

  test('AU1b the second handoff request of an automatic cycle does not say that Dave tapped', async ($, on) => {
    const { w } = await open($, on)
    await later(w, TEN)
    await startHandoff($, w, 'h1')
    await turn($, { turnId: 'h1' })
    await settle(w)
    expect(handoffs(w).length).toBe(2)
    expect(handoffs(w)[1]?.text).not.toMatch(/tapped/i)
  })

  test('AU2 nothing starts before the 10 minutes are over', async ($, on) => {
    const { w } = await open($, on)
    await later(w, 10 * MIN - 1000)
    expect(phaseOf(w)).toBe('asking')
    expect(handoffs(w)).toEqual([])
    await later(w, 2000)
    expect(handoffs(w).length).toBe(1)
  })

  test('AU3 a busy window is left alone; when it is idle again the cycle starts one time', async ($, on) => {
    const { w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    for (let i = 0; i < 25; i++) await later(w, MIN)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    w.live.status = 'idle'
    await later(w, MIN)
    expect(handoffs(w).length).toBe(1)
    await later(w, 5 * MIN)
    expect(handoffs(w).length).toBe(1)
  })

  test('AU3b a window that turns busy while the guard runs gets no handoff', async ($, on) => {
    const { o, w } = await open($, on)
    o.onGuard = () => { w.live.status = 'busy' }
    await later(w, TEN)
    expect(w.seen.guardRuns).toBe(2)
    expect(handoffs(w)).toEqual([])
  })

  test('AU4 the open question itself keeps the state on waiting: the cycle runs to its resume all the same', async ($, on) => {
    const { o, w } = await open($, on)
    // A message watch runs beside it, as in almost every dev window.
    o.bg = [{ id: 's1', type: 'shell' }]
    w.live.status = 'waiting'
    await later(w, TEN)
    expect(handoffs(w).length).toBe(1)
    o.bg = undefined
    await startHandoff($, w, 'h1')
    goodFile(w)
    await turn($, { turnId: 'h1' })
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'resume'])
  })

  test('AU4b the same in the desktop app, where the compact goes through the command', async ($, on) => {
    const { w } = await open($, on, { refuse: 'headless', env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' } })
    w.host.manual = instructions => $.session.compact({ trigger: 'manual', instructions, messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    w.live.status = 'waiting'
    await later(w, TEN)
    await startHandoff($, w, 'h1')
    goodFile(w)
    await turn($, { turnId: 'h1' })
    await pollOnce(w)
    // Beside an open question a late answer gets half a second before the compact begins.
    await later(w, 1000)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  for (const [name, more] of [
    ['a turn that runs (a question of the model is open)', { turnNow: true, bg: [] }],
    ['a workflow', { turnNow: false, bg: [{ id: 'w1', type: 'workflow' }] }],
    ['an agent', { turnNow: false, bg: [{ id: 'a1', type: 'subagent' }] }],
  ] as const) {
    test(`AU5 waiting beside ${name}: nothing starts`, async ($, on) => {
      const { o, w } = await open($, on)
      Object.assign(o, more)
      w.live.status = 'waiting'
      await later(w, TEN)
      await later(w, 5 * MIN)
      expect(handoffs(w)).toEqual([])
      expect(phaseOf(w)).toBe('idle')
    })
  }

  test('AU5c a question of the work itself is open (AskUserQuestion inside a turn): nothing starts; answered and idle again, the cycle starts', async ($, on) => {
    const { w } = await open($, on)
    // No mock here: the turn begins, hooks/agentic-os notes it, and it stays open while Dave is asked.
    await startTurn($, 'q1', 'go on with the card')
    w.live.status = 'waiting'
    await later(w, TEN)
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    await turn($, { turnId: 'q1' })
    w.live.status = 'idle'
    await later(w, MIN)
    expect(handoffs(w).length).toBe(1)
  })

  test('AU5b waiting, and the task list cannot be read at that look: nothing starts', async ($, on) => {
    const o: Opts = { tokens: 450_000, answer: 'hang' }
    const w = world(on, o)
    await start($)
    // The look then falls between two redraws of the band.
    await w.clock.advance(2500)
    await turn($)
    await settle(w)
    w.live.status = 'waiting'
    await w.clock.advance(10 * MIN - 1000)
    expect(phaseOf(w)).toBe('asking')
    o.bg = 'unreadable'
    await later(w, 1500)
    expect(phaseOf(w)).toBe('idle')
    expect(handoffs(w)).toEqual([])
  })

  test('AU6 Not now in time: nothing starts, also an hour later', async ($, on) => {
    const { w } = await open($, on, { answer: 'Not now' })
    for (let i = 0; i < 12; i++) await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
  })

  test('AU6f another write at the moment of Not now, as at the end of the 10 minutes: the answer still counts, and nothing starts', async ($, on) => {
    const { o, w } = await open($, on, { answer: 'late', lateAnswer: 'Not now' })
    o.raceOnce = true
    w.host.answer?.()
    await settle(w)
    expect(phaseOf(w)).toBe('idle')
    await later(w, TEN)
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU6g a late answer in his own words is a no too: nothing starts when the window is idle again', async ($, on) => {
    const { w } = await open($, on, { answer: 'late', lateAnswer: 'later, I am in a call' })
    w.live.status = 'busy'
    await later(w, TEN)
    w.host.answer?.()
    await settle(w)
    w.live.status = 'idle'
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU6b a late Not now while the window still works: nothing starts when it is idle again', async ($, on) => {
    const { w } = await open($, on, { answer: 'late', lateAnswer: 'Not now' })
    w.live.status = 'busy'
    await later(w, TEN)
    w.host.answer?.()
    await settle(w)
    w.live.status = 'idle'
    await later(w, 3 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  for (const [when, toReadyFirst] of [['while the handoff is written', false], ['when the handoff is ready', true]] as const) {
    test(`AU6c a late Not now ${when}: no compact, no resume, silence at this level, and one line for Dave`, async ($, on) => {
      const { o, w } = await open($, on, { answer: 'late', lateAnswer: 'Not now' })
      await later(w, TEN)
      await startHandoff($, w, 'h1')
      goodFile(w)
      if (toReadyFirst) {
        w.live.status = 'busy'
        await turn($, { turnId: 'h1' })
        expect(phaseOf(w)).toBe('ready')
      }
      w.host.answer?.()
      await settle(w)
      if (!toReadyFirst) await turn($, { turnId: 'h1' })
      w.live.status = 'idle'
      await later(w, 3 * MIN)
      expect(w.seen.events).toEqual([])
      expect(phaseOf(w)).toBe('idle')
      expect(w.seen.logs.filter(t => /Not now/.test(t)).length).toBe(1)
      o.answer = 'hang'
      await turn($, { turnId: 't5' })
      await settle(w)
      expect(w.seen.asks.length).toBe(1)
    })
  }

  test('AU6d a late Yes beside a running automatic cycle changes nothing and tells no error', async ($, on) => {
    const { w } = await open($, on, { answer: 'late' })
    await later(w, TEN)
    w.host.answer?.()
    await settle(w)
    expect(phaseOf(w)).toBe('handoff')
    expect(handoffs(w).length).toBe(1)
    expect(w.seen.toasts).toEqual([])
  })

  test('AU6e the 60 percent question comes during the wait of the 40 one and gets Not now: nothing starts', async ($, on) => {
    const { o, w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    o.tokens = 620_000
    o.answer = 'Not now'
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(2)
    w.live.status = 'idle'
    await later(w, 3 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU7 Dave types while the window still works: no automatic cycle, the question comes again', async ($, on) => {
    const { w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    await type($)
    w.live.status = 'idle'
    await later(w, 3 * MIN)
    expect(handoffs(w)).toEqual([])
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(2)
  })

  test('AU7b Dave types while the handoff is written: no compact, and the question comes at the end of his turn', async ($, on) => {
    const { w } = await open($, on)
    await later(w, TEN)
    await startHandoff($, w, 'h1')
    await type($)
    goodFile(w)
    await turn($, { turnId: 'h1' })
    await settle(w)
    await later(w, 10_000)
    expect(w.seen.events).toEqual([])
    expect(w.seen.asks.length).toBe(2)
  })

  test('AU7c a message of another session, a timer or a background task does not stop the automatic cycle', async ($, on) => {
    const { w } = await open($, on)
    await later(w, TEN)
    await startHandoff($, w, 'h1')
    for (const kind of ['peer', 'scheduled-trigger', 'task-notification']) await type($, kind, 'x')
    expect(phaseOf(w)).toBe('handoff')
  })

  test('AU7d Dave types beside a cycle that he tapped: it goes on, as today', async ($, on) => {
    const w = world(on, { tokens: 450_000 })
    await tapped($, w)
    await type($)
    expect(phaseOf(w)).toBe('handoff')
  })

  test('AU8 a failed automatic cycle: the next question with no answer starts none, until Dave types', async ($, on) => {
    const { o, w } = await open($, on, { drop: true })
    await later(w, TEN)
    expect(phaseOf(w)).toBe('failed')
    expect(handoffs(w).length).toBe(1)
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(2)
    await later(w, TEN)
    await later(w, 5 * MIN)
    expect(handoffs(w).length).toBe(1)
    o.drop = false
    await type($)
    await turn($, { turnId: 't3' })
    await settle(w)
    expect(w.seen.asks.length).toBe(3)
    await later(w, TEN)
    expect(handoffs(w).length).toBe(2)
  })

  test('AU9 a compact from outside while the window waits: nothing starts afterwards', async ($, on) => {
    const { w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    w.live.status = 'idle'
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU9b a reading under 30 percent while the window waits: nothing starts afterwards', async ($, on) => {
    const { o, w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    o.tokens = 200_000
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(levelOf(w)).toBe(0)
    w.live.status = 'idle'
    await later(w, 3 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU10 the switch turns only this part off: the question still comes, and silence follows as before', async ($, on) => {
    const { w } = await open($, on, { env: { CCV3_MOD_CTX_AUTO_OFF: '1' } })
    await later(w, TEN)
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    await turn($, { turnId: 't2' })
    await settle(w)
    expect(w.seen.asks.length).toBe(1)
  })

  test('AU10b the kill switch of the mod, turned on while the window waits, holds the cycle too', async ($, on) => {
    const { w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    w.env.CCV3_MOD_CTX_CYCLE_OFF = '1'
    w.live.status = 'idle'
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU11 the guard holds the window: no handoff and one row with the reason; clear again, it starts', async ($, on) => {
    const { w } = await open($, on)
    w.live.guard = 'deferred'
    await later(w, TEN)
    for (let i = 0; i < 5; i++) await later(w, MIN)
    expect(handoffs(w)).toEqual([])
    expect(outcomes(w)).toEqual(['asked', 'no-answer', 'deferred'])
    w.live.guard = 'clear'
    await later(w, MIN)
    expect(handoffs(w).length).toBe(1)
  })

  test('AU12 a question that was closed by hand starts nothing', async ($, on) => {
    const { w } = await open($, on, { answer: 'dismiss' })
    for (let i = 0; i < 6; i++) await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
  })

  test('AU12b another write at the moment he closes it: the close still counts, and nothing starts 10 minutes later', async ($, on) => {
    const { o, w } = await open($, on, { answer: 'late', lateAnswer: null })
    o.raceOnce = true
    w.host.answer?.()
    await settle(w)
    expect(o.raceOnce).toBe(false)
    expect(phaseOf(w)).toBe('idle')
    await later(w, TEN)
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
  })

  test('AU12c the state cannot be read when the 10 minutes are over: the next look, a minute later, starts the cycle', async ($, on) => {
    const { w } = await open($, on)
    await later(w, 10 * MIN - 1000)
    w.live.infoThrow = true
    await later(w, 2000)
    expect(w.live.infoThrow).toBe(false)
    expect(handoffs(w)).toEqual([])
    await later(w, MIN)
    expect(handoffs(w).length).toBe(1)
  })

  test('AU13 a new copy of the mod (an app start, a reload) starts no cycle from an old wait', async ($, on) => {
    const { w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    await start($)
    w.live.status = 'idle'
    await later(w, 5 * MIN)
    expect(handoffs(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
  })

  test('AU14 another write at the moment the cycle starts: one handoff, never two', async ($, on) => {
    const { o, w } = await open($, on)
    w.live.status = 'busy'
    await later(w, TEN)
    w.live.status = 'idle'
    o.raceOnce = true
    await later(w, MIN)
    expect(o.raceOnce).toBe(false)
    expect(handoffs(w).length).toBeLessThanOrEqual(1)
    await later(w, 2 * MIN)
    expect(handoffs(w).length).toBe(1)
    expect(rec(w)).toMatchObject({ phase: 'handoff', auto: true })
  })

  test('AU15 the log shows an automatic start with its own word, and Dave gets one line in the window', async ($, on) => {
    const { w } = await open($, on)
    await later(w, TEN)
    expect(outcomes(w)).toEqual(['asked', 'no-answer', 'auto'])
    expect(w.seen.logs.filter(t => /no answer/i.test(t)).length).toBe(1)
    expect(rec(w)).toMatchObject({ phase: 'handoff', level: 40 })
  })
})

describe('ctx-cycle a /compact that waits beside the open question (engine)', () => {
  // Probes P5b to P5d of 12-31 (engine 2.1.358, a desktop session): with the question on screen /compact begins up to 60 seconds later, and a prompt goes first.
  const MIN = 60_000
  const type = ($: Engine, kind = 'composer', text = 'go on') => $.prompt.submit({ text, wait: false, origin: { kind } } as never)
  const stopped = (w: ReturnType<typeof world>, why: RegExp) => w.seen.logs.filter(t => /Ctx cycle stopped/.test(t) && why.test(t))
  /** The automatic cycle has written its handoff; the next poll compacts. */
  const written = async ($: Engine, on: On, more: Opts = {}) => {
    const o: Opts = { tokens: 450_000, answer: 'hang', refuse: 'headless', command: 'wait', env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, ...more }
    const w = world(on, o)
    w.host.manual = instructions => $.session.compact({ trigger: 'manual', instructions, messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    await start($)
    // The prompt of the turn before the question: it is over long before the cycle begins.
    await type($)
    await turn($)
    await settle(w)
    w.live.status = 'waiting'
    await w.clock.advance(10 * MIN + 1000)
    await settle(w)
    await startHandoff($, w, 'h1')
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 60 * MIN })
    await turn($, { turnId: 'h1' })
    return { o, w }
  }
  /** It has sent /compact, and the engine holds it back. */
  const held = async ($: Engine, on: On, more: Opts = {}) => {
    const { o, w } = await written($, on, more)
    await pollOnce(w)
    await settle(w)
    return { o, w }
  }
  const heldNow = (w: ReturnType<typeof world>): void => {
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(phaseOf(w)).toBe('compacting')
  }
  /** The engine lets /compact begin now. */
  const begin = async (w: ReturnType<typeof world>) => {
    w.host.begin?.()
    await settle(w)
    await w.clock.advance(1000)
    await settle(w)
  }

  test('CW1 Dave types while it waits: no compact, no resume, he is told, and the question comes at the end of his turn', async ($, on) => {
    const { w } = await held($, on)
    heldNow(w)
    await type($)
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
    await startTurn($, 'd1', 'go on')
    await turn($, { turnId: 'd1' })
    await settle(w)
    expect(w.seen.asks.length).toBe(2)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
    expect(phaseOf(w)).toBe('asking')
  })

  test('CW1b his turn still runs when the engine lets it begin: no compact, and no line says that something failed', async ($, on) => {
    const { w } = await held($, on)
    await type($)
    await startTurn($, 'd1', 'go on')
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(phaseOf(w)).toBe('idle')
    expect(w.seen.logs.filter(t => /Ctx cycle stopped/.test(t)).length).toBe(1)
  })

  test('CW2 a late Not now while it waits: the tap closes the question and the engine begins at the same moment, and still nothing is compacted', async ($, on) => {
    const { w } = await held($, on, { answer: 'late', lateAnswer: 'Not now' })
    heldNow(w)
    // The engine is first: the mod hears the compact before it hears the answer.
    w.host.begin?.()
    w.host.answer?.()
    await settle(w)
    await w.clock.advance(1000)
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /Not now/).length).toBe(1)
  })

  test('CW2b a late answer in his own words while it waits: nothing is compacted, and he is told', async ($, on) => {
    const { w } = await held($, on, { answer: 'late', lateAnswer: 'later, I am in a call' })
    w.host.begin?.()
    w.host.answer?.()
    await settle(w)
    await w.clock.advance(1000)
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you answered/).length).toBe(1)
  })

  test('CW2c the tap reaches the mod a moment after the engine let the compact begin: the claim gave it that time, and nothing is compacted', async ($, on) => {
    const { w } = await held($, on, { answer: 'late', lateAnswer: 'Not now' })
    w.host.begin?.()
    await settle(w)
    await w.clock.advance(300)
    w.host.answer?.()
    await settle(w)
    await w.clock.advance(1000)
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /Not now/).length).toBe(1)
  })

  test('CW3 nobody comes: it begins a minute later, one compact and one resume', async ($, on) => {
    const { w } = await held($, on)
    heldNow(w)
    await w.clock.advance(MIN)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
    expect(phaseOf(w)).toBe('resuming')
  })

  test('CW3b a late Yes while it waits: the cycle goes on', async ($, on) => {
    const { w } = await held($, on, { answer: 'late', lateAnswer: YES })
    w.host.answer?.()
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW4 the compact runs already when Dave types: it goes on to its resume, and no line says that it stopped', async ($, on) => {
    const { w } = await held($, on, { holdCompact: 'manual' })
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual'])
    await type($)
    expect(stopped(w, /./)).toEqual([])
    w.host.finish?.()
    await settle(w)
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW5 the cycle ended on its 5 minute limit while it waits: the compact that comes later is refused', async ($, on) => {
    const { w } = await held($, on)
    await w.clock.advance(5 * MIN + 1000)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
  })

  test('CW6 a message of another session, a timer or a background task does not stop it', async ($, on) => {
    const { w } = await held($, on)
    for (const kind of ['peer', 'scheduled-trigger', 'task-notification']) await type($, kind, 'x')
    heldNow(w)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW7 a cycle that he tapped goes on when he types while it waits, as today', async ($, on) => {
    const w = world(on, { refuse: 'headless', command: 'wait', env: { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' } })
    w.host.manual = instructions => $.session.compact({ trigger: 'manual', instructions, messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    await toReady($, w)
    await pollOnce(w)
    heldNow(w)
    await type($)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW8 Dave types at the moment the direct compact is refused: no /compact is sent, and the cycle stops', async ($, on) => {
    const { w } = await held($, on, { onDirect: () => type($) })
    await pollOnce(w)
    await settle(w)
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
  })

  test('CW9 the record cannot be read when it begins: nothing is compacted', async ($, on) => {
    const { o, w } = await held($, on)
    o.storeFail = true
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
  })

  test('CW10 the refusal is for the /compact of the mod only: one that Dave types later runs', async ($, on) => {
    const { w } = await held($, on)
    await type($)
    await begin(w)
    await w.host.manual?.()
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual'])
  })

  test('CW12 Dave types while the record is written to compacting, before the direct call: no compact is asked for, and the cycle stops', async ($, on) => {
    const { w } = await held($, on, { onCompactingMirror: async n => { if (n === 1) await type($) } })
    await pollOnce(w)
    await settle(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
  })

  test('CW12b a late Not now at that same moment: no /compact is sent, and the cycle stops', async ($, on) => {
    let host: { answer: (() => void) | null } | null = null
    const { w } = await held($, on, { answer: 'late', lateAnswer: 'Not now', onHost: h => { host = h }, onCompactingMirror: async n => { if (n === 1) host?.answer?.() } })
    await pollOnce(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact'])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /Not now/).length).toBe(1)
  })

  test('CW12c the same in a terminal, where the direct call would compact at once: nothing is compacted', async ($, on) => {
    const { w } = await held($, on, { refuse: undefined, env: { CLAUDE_CODE_ENTRYPOINT: 'cli' }, onCompactingMirror: async n => { if (n === 1) await type($) } })
    await pollOnce(w)
    await settle(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
  })

  test('CW13 Dave types while the wait is written: the /compact that goes out compacts nothing', async ($, on) => {
    const { w } = await held($, on, { onCompactingMirror: async n => { if (n === 2) await type($) } })
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
  })

  test('CW14 Dave types while the claim is written: the compact has won, it goes on to its resume, and he is never told that it stopped', async ($, on) => {
    const { w } = await held($, on, { onCompactingMirror: async n => { if (n === 3) await type($) } })
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
    expect(stopped(w, /./)).toEqual([])
  })

  test('CW15 he types a prompt and then his own /compact, both before the one of the mod begins: his runs, the one of the mod does not', async ($, on) => {
    const { w } = await held($, on)
    await type($)
    await w.host.manual?.()
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual'])
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual'])
    expect(resumes(w)).toEqual([])
  })

  test('CW16 his own /compact runs first and he types nothing else: one compact in all, and the resume comes', async ($, on) => {
    const { w } = await held($, on)
    await w.host.manual?.()
    await settle(w)
    await begin(w)
    await pollOnce(w)
    await settle(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW17 it begins just before the 5 minutes are over: the limit counts from the begin, and the resume comes', async ($, on) => {
    const { w } = await held($, on, { holdCompact: 'manual' })
    await w.clock.advance(5 * MIN - 10_000)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual'])
    await w.clock.advance(20_000)
    await settle(w)
    expect(phaseOf(w)).toBe('compacting')
    w.host.finish?.()
    await settle(w)
    await settle(w)
    expect(phaseOf(w)).toBe('resuming')
  })

  test('CW17b a compact that began and never ends still fails, 5 minutes after its begin', async ($, on) => {
    const { w } = await held($, on, { holdCompact: 'manual' })
    await w.clock.advance(MIN)
    await begin(w)
    await w.clock.advance(5 * MIN + 1000)
    await settle(w)
    expect(phaseOf(w)).toBe('failed')
  })

  test('CW18 the store fails at the moment he types: his stop still counts when the compact would begin', async ($, on) => {
    const { o, w } = await held($, on)
    o.storeFail = true
    await type($)
    o.storeFail = false
    expect(phaseOf(w)).toBe('compacting')
    await begin(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
    // It ends as his stop, not as a failure.
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
  })

  test('CW18c a compact from outside is done, then a late Not now: only the resume is left, and it comes', async ($, on) => {
    const { w } = await written($, on, { answer: 'late', lateAnswer: 'Not now' })
    await w.host.manual?.()
    await settle(w)
    w.host.answer?.()
    // The tap closed the question.
    w.live.status = 'idle'
    await settle(w)
    for (let i = 0; i < 3; i++) await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
  })

  test('CW18b the same while the cycle waits in ready: the next poll runs his stop', async ($, on) => {
    const { o, w } = await written($, on)
    expect(phaseOf(w)).toBe('ready')
    o.storeFail = true
    await type($)
    o.storeFail = false
    await pollOnce(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('idle')
  })

  test('CW22 his stop loses each write, in the prompt and in the poll: it is not forgotten, and a later poll runs it', async ($, on) => {
    const { o, w } = await written($, on)
    o.races = 3
    await type($)
    expect(phaseOf(w)).toBe('ready')
    // The read of the poll, then the three tries of his stop.
    o.races = 4
    await pollOnce(w)
    expect(o.races).toBe(0)
    for (let i = 0; i < 3; i++) await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /you typed/).length).toBe(1)
  })

  test('CW22b the same for a late Not now', async ($, on) => {
    const { o, w } = await written($, on, { answer: 'late', lateAnswer: 'Not now' })
    // The read that finds the question over, then the three tries.
    o.races = 4
    w.host.answer?.()
    w.live.status = 'idle'
    await settle(w)
    expect(phaseOf(w)).toBe('ready')
    o.races = 4
    await pollOnce(w)
    expect(o.races).toBe(0)
    for (let i = 0; i < 3; i++) await pollOnce(w)
    expect(w.seen.events).toEqual([])
    expect(phaseOf(w)).toBe('idle')
    expect(stopped(w, /Not now/).length).toBe(1)
  })

  /** A compact from outside runs to its end, and the record takes no mark of it. */
  const outsideUnmarked = async (o: Opts, w: ReturnType<typeof world>): Promise<void> => {
    o.races = 20
    await w.host.manual?.()
    o.races = 0
  }

  test('CW23 a compact from outside ends during the direct call and its mark is lost: no /compact goes out, only the resume', async ($, on) => {
    const { o, w } = await written($, on)
    o.onDirect = async () => {
      o.onDirect = undefined
      await outsideUnmarked(o, w)
    }
    for (let i = 0; i < 4; i++) await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'compact:manual', 'resume'])
  })

  test('CW23b it ends while the /compact of the mod waits, and its mark is lost: the claim refuses, one compact in all and the resume', async ($, on) => {
    const { o, w } = await held($, on)
    await outsideUnmarked(o, w)
    await begin(w)
    for (let i = 0; i < 4; i++) await pollOnce(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW23c it ends while the record is written to compacting, and its mark is lost: no direct call, only the resume', async ($, on) => {
    const { o, w } = await written($, on)
    o.onCompactingMirror = async n => { if (n === 1) await outsideUnmarked(o, w) }
    for (let i = 0; i < 4; i++) await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
  })

  test('CW19 the mark of the own /compact never reaches the summary', async ($, on) => {
    const { w } = await held($, on)
    await begin(w)
    expect(w.seen.events).toContain('compact:manual')
    for (const words of w.seen.instructions) expect(words).not.toMatch(/context cycle \d/)
    // What hooks/compact-keeper adds stays.
    expect(w.seen.instructions.at(-1)).not.toBe('')
  })

  test('CW20 the mod was loaded again while it waits: the old /compact compacts nothing', async ($, on) => {
    const { w } = await held($, on)
    await start($)
    await settle(w)
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
  })

  test('CW20b the record belongs to another copy of the mod: the /compact of this one compacts nothing', async ($, on) => {
    const { w } = await held($, on)
    const row = w.kv.get(`ctx-cycle:${SID}`)
    w.kv.set(`ctx-cycle:${SID}`, { value: { ...(row?.value as object), loadToken: 'another copy' }, version: (row?.version ?? 0) + 1 })
    await begin(w)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
  })

  test('CW21 a stop is written between the read and the write of the claim: the stop has won, and nothing is compacted', async ($, on) => {
    const { o, w } = await held($, on)
    o.raceWith = { phase: 'idle', compactWaits: undefined }
    o.raceOnce = true
    await begin(w)
    expect(o.raceOnce).toBe(false)
    expect(w.seen.events).toEqual(['compact', 'command:compact'])
    expect(resumes(w)).toEqual([])
  })

  test('CW21b another write at that moment that stops nothing: the claim reads again, one compact and one resume', async ($, on) => {
    const { o, w } = await held($, on)
    o.raceOnce = true
    await begin(w)
    expect(o.raceOnce).toBe(false)
    expect(w.seen.events).toEqual(['compact', 'command:compact', 'compact:manual', 'resume'])
  })

  test('CW11 the line of the automatic start says until when a prompt stops it', async ($, on) => {
    const { w } = await held($, on)
    const line = w.seen.logs.find(t => /No answer to the context question/.test(t)) ?? ''
    expect(line).toMatch(/prompt stops it/i)
    expect(line).toMatch(/until the compact starts/i)
  })
})

describe('ctx-cycle the handoff names what still runs (engine)', () => {
  const TEN = 10 * 60_000 + 1000
  const RUNS = [{ id: 'byxq1', type: 'shell' }, { id: 'm-1', type: 'monitor' }]
  const NAMED = /byxq1 \(shell\), m-1 \(monitor\).*log/i

  test('AU16 a background shell runs: the automatic cycle starts, and its text names the task and asks for its log', async ($, on) => {
    const o: Opts = { tokens: 450_000, answer: 'hang' }
    const w = world(on, o)
    await start($)
    await turn($)
    await settle(w)
    o.bg = RUNS
    await w.clock.advance(TEN)
    await settle(w)
    expect(handoffs(w).length).toBe(1)
    expect(handoffs(w)[0]?.text).toMatch(NAMED)
  })

  test('AU16b the same after a tap, and in the second request', async ($, on) => {
    const o: Opts = { tokens: 450_000, bg: RUNS }
    const w = world(on, o)
    await start($)
    await turn($)
    await settle(w)
    expect(handoffs(w)[0]?.text).toMatch(NAMED)
    o.bg = undefined
    await startHandoff($, w, 'h1')
    await turn($, { turnId: 'h1' })
    o.bg = RUNS
    await settle(w)
    expect(handoffs(w).length).toBe(2)
    expect(handoffs(w)[1]?.text).toMatch(NAMED)
  })

  test('AU16c nothing runs, or the list cannot be read: the text names no task', async ($, on) => {
    const w = world(on, { tokens: 450_000, bg: 'unreadable' })
    await start($)
    await turn($)
    await settle(w)
    expect(handoffs(w).length).toBe(1)
    expect(handoffs(w)[0]?.text).not.toMatch(/background/i)
  })
})

// Card ctx-question-no-answer, part 4a of the plan: no question while a workflow or an agent of this session works. A Yes then ended in "the session did not go
// idle within 10 minutes" (3 of 25 on 12-28), because the engine counts a background agent as busy.
// WF1  the question comes beside a running workflow or agent
// WF2  a background shell or a monitor holds the question back: dev windows almost always have a message watch
// WF3  the question does not come back when the work is over
// WF4  the hold is silent for ever
// WF5  an engine that gives no task list, or a list that cannot be read, mutes the question
describe('ctx-cycle no question beside a workflow or an agent (engine)', () => {
  const rows = (w: ReturnType<typeof world>): Array<Record<string, unknown>> =>
    (w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>)
  const answerTurn = async ($: Engine, w: ReturnType<typeof world>): Promise<number> => {
    await turn($)
    await settle(w)
    return w.seen.asks.length
  }

  for (const kind of ['workflow', 'subagent']) {
    test(`WF1 a turn ends over 40 percent beside a running ${kind}: no question, one row with the reason`, async ($, on) => {
      const w = world(on, { tokens: 450_000, bg: [{ id: 'x1', type: kind }] })
      await start($)
      expect(await answerTurn($, w)).toBe(0)
      expect(rows(w).length).toBe(1)
      expect(rows(w)[0]).toMatchObject({ outcome: 'deferred', reason: 'workflow or agent running' })
      expect(levelOf(w) ?? 0).toBe(0)
    })
  }

  test('WF2 a background shell and a monitor hold nothing back', async ($, on) => {
    const w = world(on, { tokens: 450_000, bg: [{ id: 's1', type: 'shell' }, { id: 'm1', type: 'monitor' }], answer: 'Not now' })
    await start($)
    expect(await answerTurn($, w)).toBe(1)
  })

  test('WF3 the workflow is over: the next answer turn asks', async ($, on) => {
    const o: Opts = { tokens: 450_000, bg: [{ id: 'x1', type: 'workflow' }], answer: 'Not now' }
    const w = world(on, o)
    await start($)
    expect(await answerTurn($, w)).toBe(0)
    o.bg = []
    expect(await answerTurn($, w)).toBe(1)
  })

  test('WF4 three holds in a row give one notice with the reason and no question', async ($, on) => {
    const w = world(on, { tokens: 450_000, bg: [{ id: 'x1', type: 'workflow' }] })
    await start($)
    for (let i = 0; i < 4; i++) expect(await answerTurn($, w)).toBe(0)
    expect(w.seen.toasts.filter(t => /held back 3 times/.test(t) && /workflow or agent running/.test(t)).length).toBe(1)
  })

  for (const [name, bg] of [['no task list', undefined], ['a task list that cannot be read', 'unreadable']] as const) {
    test(`WF5 ${name}: the question comes as today`, async ($, on) => {
      const w = world(on, { tokens: 450_000, bg, answer: 'Not now' })
      await start($)
      expect(await answerTurn($, w)).toBe(1)
    })
  }
})

// Card ctx-question-no-answer, the follow-up list of card ctx-cycle-t3-code (seat ruling 12-27).
// FP1  a cycle that a reload ends leaves no row, so nobody can count it
// FP2  a deadline that loses its write is never armed again: the phase stands for ever
// FP3  a copy that runs on after a change logs the new version, because it reads the version at its first row
// FP5  three lost writes after a compact from outside: the poll compacts a second time
describe('ctx-cycle small points of 12-27 (engine)', () => {
  const rows = (w: ReturnType<typeof world>): Array<Record<string, unknown>> =>
    (w.disk.get(`C:/home/.claude/state/ctx-cycle/${SID}.log.jsonl`)?.text ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>)

  test('FP1 a cycle that a reload ends leaves one failed row with its reason', async ($, on) => {
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: { ...OLD, phase: 'compacting', level: 40, phaseAt: NOW - 1000, tapAt: NOW - 1000 } } })
    await start($)
    expect(phaseOf(w)).toBe('failed')
    expect(rows(w).length).toBe(1)
    expect(rows(w)[0]).toMatchObject({ outcome: 'failed', level: 40 })
    expect(String(rows(w)[0]?.reason)).toMatch(/reload/)
  })

  test('FP1b a start that ends no cycle leaves no row', async ($, on) => {
    const w = world(on, { store: { [`ctx-cycle:${SID}`]: { ...OLD, phase: 'failed', failReason: 'x' } } })
    await start($)
    expect(rows(w)).toEqual([])
  })

  test('FP2 the deadline of an open question loses its write: it is armed again and the question still closes', async ($, on) => {
    const o: Opts = { tokens: 450_000, answer: 'hang', env: { CCV3_MOD_CTX_AUTO_OFF: '1' } }
    const w = world(on, o)
    await start($)
    await turn($)
    await settle(w)
    o.raceOnce = true
    await w.clock.advance(10 * 60_000 + 1000)
    await w.clock.advance(5000)
    expect(o.raceOnce).toBe(false)
    expect(phaseOf(w)).toBe('idle')
  })

  test('FP2b the deadline of a resume loses its write: it is armed again and the cycle still fails', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    await pollOnce(w)
    expect(phaseOf(w)).toBe('resuming')
    // The old timers of ready and compacting read the record too: they are over before the write is lost.
    await w.clock.advance(30 * 60_000 - 1000)
    o.raceOnce = true
    await w.clock.advance(2000)
    await w.clock.advance(5000)
    expect(o.raceOnce).toBe(false)
    expectTold(w, /resume command/)
  })

  test('FP3 the version is read when the copy starts, before any row', async ($, on) => {
    const w = world(on, { tokens: 100_000 })
    await start($)
    await settle(w)
    expect(rows(w)).toEqual([])
    expect(w.seen.manifestReads).toBe(1)
  })

  test('FP5 three lost writes after a compact from outside: no second compact, the resume goes out', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    w.live.status = 'busy'
    o.races = 3
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    expect(o.races).toBe(0)
    w.live.status = 'idle'
    await pollOnce(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
  })

  test('FP5b a compact from outside whose end meets a store that is down: no second compact, the resume goes out', async ($, on) => {
    const o: Opts = {}
    const w = world(on, o)
    await toReady($, w)
    w.live.status = 'busy'
    o.storeFail = true
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    o.storeFail = false
    w.live.status = 'idle'
    await pollOnce(w)
    await pollOnce(w)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'resume'])
  })

  test('FP5c a mark that was lost with no cycle running does not reach the next cycle: that one compacts', async ($, on) => {
    const o: Opts = { tokens: 100_000, store: { [`ctx-cycle:${SID}`]: { ...OLD, level: 40 } } }
    const w = world(on, o)
    await start($)
    o.races = 3
    await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'x', toolUses: [] }] } as never)
    expect(o.races).toBe(0)
    o.tokens = 620_000
    await turn($)
    await settle(w)
    expect(phaseOf(w)).toBe('handoff')
    await startHandoff($, w)
    w.disk.set(FILE, { text: yamlOf(), mtimeMs: NOW + 5000 })
    await turn($)
    await pollOnce(w)
    expect(w.seen.events).toEqual(['compact:manual', 'compact', 'resume'])
  })
})

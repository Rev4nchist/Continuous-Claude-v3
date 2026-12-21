import { describe, expect, mock, test } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { tableProblems } from './state-table'
import type { Cell } from './state-table'

// The PR loop mod, one test each. Every check reads what the engine was asked to do
// (a spawned process, a toast, a submitted prompt, a tool call, a store write).
// W1  pending, pending, READY: one toast and no model line, and the PR leaves the list
// W2  NOT READY (exit 1) is a normal answer: it must not read as an error or start the backoff
// W3  merged or closed: one toast, no model turn, the PR leaves the list
// W4  a reload re-arms from the store and does not report a state it already reported
// W5  headless: no timer, no process, no pr_watch tool; /land asks nobody and runs nothing
// W6  an error backs the watcher off to 15 minutes, tells Dave once, then resumes
// W7  pr_watch: a bad PR number adds nothing; the same PR twice is one entry
// W8  pr_status returns the status JSON to the model
// W9  /watch N --once checks once and arms nothing
// W10 /land: Land runs the land call once; No, dismiss and a failed dialog run nothing
// W11 /land on a NOT READY PR shows the reasons and asks nothing; --when-ready flags the watch
// W12 a watch flagged by --when-ready asks Land/No when READY instead of only reporting
// W13 /land with no shell tool falls back to one report-only-free instruction for the model
// W14 CCV3_MODS_OFF=1 arms nothing and registers nothing
// W15 a review Greptile did not finish is reported once and the PR stays on the list
// W16 another session's list is not watched: the store is keyed by session id
// W17 the status process is a failed spawn: nothing is reported as READY
// W19 the pane and the band show the watched PRs, so a wait is visible
// W18 a list untouched for a week is deleted, so dead sessions leave nothing
// W20 an aborted Land call re-submits nothing: Dave's Escape is not a second merge request
// W21 a reviewed head with open threads or a failed check alerts the model once per head
// W22 no review 60 minutes after the head appeared alerts once; a push restarts the clock
// W23 a status script without prState or merged is an error, never CLOSED
// W24 one PR's own error never stops the others; three in a row drop it; shared errors still back off
// W25 pr_watch and /watch refuse a PR whose status cannot be read; the tool names its repo
// W12 (again) a READY alert answered No or dismissed gives Dave the toast and the model no line
// W26 a reviewed head below the confidence bar alerts REVIEWED, not STALLED
// W27 a labelled PR whose CodeRabbit review was rate limited or skipped is LIMITED, not PENDING for 60 minutes
// W28 a Greptile review a push cancelled says cancelled; a reviewed head below the bar is REVIEWED
// W29 the labels pick the bots: routedReviewed and routing.required drive REVIEWED, STALLED and the texts
// W30 a second bot's findings on the same head alert again; a failed Greptile check alerts at once; REVIEWED beats LIMITED

const SESSION = 'test-session'
const KEY = `pr-watch:${SESSION}`
const PR_TOOL = 'mcp__ccv3-mods__pr_watch'
const STATUS_TOOL = 'mcp__ccv3-mods__pr_status'
const TICK = 300_000
const MIN = 60_000

type Status = {
  pr: number
  head: string
  headShort: string
  branch: string
  ready: boolean
  reasons: string[]
  mergeable_state: string
  reviewedHead: boolean
  unresolved: number
  rateLimited: boolean
  prState: string
  merged: boolean
  lowConfidence?: boolean
  confidence?: number | null
  coderabbitLimited?: boolean | null
  routedReviewed?: boolean
  coderabbitReviewedHead?: boolean | null
  routing?: { required: string[]; held: string | null; source: string }
  coderabbitRateLimited?: boolean | null
  coderabbitRetryMinutes?: number | null
  coderabbitOutsideDiff?: number
  proof?: { required: boolean; type: string | null; status: string; problems: string[] }
  // PR C (checkpoint): additive fields of review-status.mjs. Absent from an older script.
  isDraft?: boolean
  labels?: string[]
  coderabbitRequests?: number
  coderabbitRounds?: number
  /** Finished CodeRabbit reviews. Absent from an older script. */
  coderabbitReviews?: number
  coderabbit?: string | null
}

const PROOF_REASON = 'PR body proof: no "Proof type:" line. Add the Evidence block from pr-and-commit-style.md (types: bugfix, feature, refactor, ui, harness, docs)'
const GREEN_REASON = 'PR body proof: GREEN names commit aaaaaaa, not the head bbbbbbb. Run the check on the head and update the GREEN line'

const status = (pr: number, over: Partial<Status> = {}): Status => ({
  pr,
  head: 'a'.repeat(40),
  headShort: 'aaaaaaa',
  branch: 'feat/x',
  ready: false,
  reasons: ['no Greptile check on the head commit yet (review pending)'],
  mergeable_state: 'blocked',
  reviewedHead: false,
  unresolved: 0,
  rateLimited: false,
  prState: 'open',
  merged: false,
  ...over,
})
const READY = (pr: number) => status(pr, { ready: true, reasons: [], reviewedHead: true, mergeable_state: 'clean' })
const MERGED = (pr: number) => status(pr, { prState: 'closed', merged: true, reasons: ['already merged', 'PR is closed'] })
const CLOSED = (pr: number) => status(pr, { prState: 'closed', reasons: ['PR is closed'] })
const LIMITED = (pr: number) => status(pr, { rateLimited: true, reasons: ['Greptile did not finish a review of the head (completed/neutral)'] })

// 'not-found' is a 404 for one PR; 'old-script' is a status script that predates prState and merged.
type Reply = Status | 'error' | 'spawn-fail' | 'not-found' | 'old-script'
type Opts = {
  script?: Record<number, Reply[]>
  env?: Record<string, string>
  store?: Record<string, unknown>
  answer?: 'Land' | 'No' | 'dismiss'
  tools?: string[]
  home?: boolean
  landThrows?: boolean
  /** What each PowerShell land call does, in order; later calls succeed. */
  landSeq?: ('ok' | 'fail' | 'deny' | 'throw')[]
  /** The first N prompt.submit calls reject. */
  submitFails?: number
  /** The command names whose command.register rejects. */
  rejectCommands?: string[]
  /** What $.session.surfaces() answers (the engine's client roster). */
  surfaces?: string[]
  /** This roster read (1 is the first) answers only after `release`, with the roster as it was when asked. 1 is pr-loop's start, 2 pr-checkpoint's. */
  lateRoster?: number
}

const world = (on: On, opts: Opts = {}) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { USERPROFILE: 'C:/home', ...(opts.env ?? {}) })
  const store = new Map<string, unknown>(Object.entries(opts.store ?? {}))
  on('store.get', (_$, e) => ({ value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', (_$, e) => {
    store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.keys()] }))
  const roster: string[] = [...(opts.surfaces ?? [])]
  let release = (): void => undefined
  const held = new Promise<void>(resolve => { release = resolve })
  let reads = 0
  ;(on as unknown as (name: string, h: () => unknown) => void)('session.surfaces', async () => {
    const seenAtCall = [...roster]
    reads += 1
    if (reads === opts.lateRoster) await held
    return { value: seenAtCall }
  })
  on('session.attach', (_$, e) => ({ clientId: e.clientId }))
  const script = opts.script ?? {}
  const seen = { calls: [] as string[][], status: [] as number[], toasts: [] as string[], submits: [] as string[], asks: [] as string[], land: [] as Record<string, unknown>[], registered: [] as string[], tools: [] as string[], descriptions: {} as Record<string, string> }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('ui.render', ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
  on('session.id', () => ({ value: SESSION }))
  on('session.root', () => ({ value: 'C:/r' }))
  on('fs.exists', () => ({ value: opts.home !== false }))
  on('fs.write', () => ({ value: undefined }))
  on('agent.list', () => ({ value: [] }))
  on('command.register', (_$, e) => {
    if (opts.rejectCommands?.includes(e.name)) throw new Error(`command.register refused ${e.name}`)
    seen.registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('tool.register', (_$, e) => {
    seen.tools.push(e.name)
    seen.descriptions[e.name] = String((e as unknown as { description?: string }).description)
    return { value: { tool: `mcp__ccv3-mods__${e.name}` } }
  })
  on('tool.list', () => ({ value: (opts.tools ?? ['Bash', 'PowerShell']).map(name => ({ name })) as never }))
  on('ui.toast', (_$, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  let submitCalls = 0
  on('prompt.submit', (_$, e) => {
    submitCalls += 1
    if (submitCalls <= (opts.submitFails ?? 0)) throw new Error('prompt.submit rejected')
    seen.submits.push(e.text)
    return { text: e.text }
  })
  on('process.run', (_$, e) => {
    const argv = [...e.argv]
    seen.calls.push(argv)
    if (!argv.some(part => part.includes('review-status.mjs'))) {
      return { value: { exitCode: 0, stdout: '[]', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    const pr = Number(argv.find(part => /^\d+$/.test(part)))
    seen.status.push(pr)
    const queue = script[pr] ?? []
    const reply = (queue.length > 1 ? queue.shift() : queue[0]) as Reply
    if (reply === 'error') return { value: { exitCode: 2, stdout: '', stderr: 'review-status: could not determine (API rate limit exceeded)', isStdoutTruncated: false, isStderrTruncated: false } }
    if (reply === 'spawn-fail') return { value: { exitCode: 1, stdout: '', stderr: 'node: not found', isStdoutTruncated: false, isStderrTruncated: false } }
    if (reply === 'not-found') return { value: { exitCode: 2, stdout: '', stderr: 'review-status: could not determine (gh: Not Found (HTTP 404))', isStdoutTruncated: false, isStderrTruncated: false } }
    if (reply === 'old-script') {
      const { prState: _prState, merged: _merged, ...old } = status(pr)
      return { value: { exitCode: 1, stdout: JSON.stringify(old), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    return { value: { exitCode: reply.ready ? 0 : 1, stdout: JSON.stringify(reply), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => {
    const question = String((e as unknown as { questions: { question: string }[] }).questions[0]?.question)
    seen.asks.push(question)
    if (opts.answer === 'dismiss') return { deny: 'dismissed' }
    return { result: { questions: [], answers: { [question]: opts.answer ?? 'No' } } }
  })
  on('tool.call', { tool: 'PowerShell' }, (_$, e) => {
    seen.land.push({ ...e })
    // The engine rejects a tool call that is aborted (claude-code.d.ts, tool.call): Dave pressed Escape.
    if (opts.landThrows) throw new Error('aborted')
    const mode = opts.landSeq?.shift() ?? 'ok'
    if (mode === 'throw') throw new Error('aborted')
    if (mode === 'deny') return { deny: 'blocked by the test' }
    if (mode === 'fail') return { result: { stdout: 'land-pr: PR is not ready', stderr: '', interrupted: false }, isError: true } as never
    return { result: { stdout: 'LANDED #1', stderr: '', interrupted: false } }
  })
  on('tool.call', { tool: 'Bash' }, (_$, e) => {
    seen.land.push({ ...e })
    return { result: { stdout: 'LANDED #1', stderr: '', interrupted: false } }
  })
  return { clock, seen, store, roster, release: () => release(), settle: () => clock.advance(1) }
}

const start = ($: Engine, isInteractive = true) =>
  $.session.start({ cwd: 'C:/r', surface: isInteractive ? 'terminal' : null, isInteractive })

type Doc = { prs: { pr: number; state: string | null; whenReady: boolean }[]; backoffUntil: number }
const stored = (store: Map<string, unknown>): Doc | undefined => store.get(KEY) as Doc | undefined

const run = ($: Engine, command: string, args: string) =>
  $.command.run({ command, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })

type SeedPr = { pr: number; state?: string | null; whenReady?: boolean; head?: string; since?: number; alerted?: string; fails?: number }
const seed = (prs: SeedPr[], backoffUntil = 0) => ({
  [KEY]: {
    prs: prs.map(({ state, whenReady, ...p }) => ({ ...p, state: state ?? null, whenReady: whenReady ?? false })),
    backoffUntil,
    touched: 1_000_000,
  },
})

describe('pr-loop watcher', () => {
  // The first test of the file pays the cold load of the engine and the plugin: 3.8 to 5.0 s on a quiet machine, so the 5 s default
  // made the mods gate fail at random. A longer limit changes no assertion.
  test('W1 pending, pending, READY gives one toast and no model line and the PR leaves the list', { timeoutMs: 30_000 }, async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 7 }]), script: { 7: [status(7), status(7, { reasons: ['other'] }), READY(7)] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.toasts).toEqual([])
    expect(seen.submits).toEqual([])
    await clock.advance(TICK)
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toContain('#7')
    expect(seen.toasts[0]).toContain('READY')
    expect(seen.submits).toEqual([])
    expect(stored(store)).toBeUndefined()
    await clock.advance(TICK * 3)
    expect(seen.status).toEqual([7, 7, 7])
  })

  test('W2 NOT READY with exit 1 is a normal answer: no backoff, the next tick checks again', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 7 }]), script: { 7: [status(7)] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.status).toEqual([7, 7])
    expect(stored(store)?.backoffUntil).toBe(0)
  })

  test('W3 a merged PR gives one toast, no model turn, and leaves the list; a closed one the same', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8 }, { pr: 9 }]), script: { 8: [MERGED(8)], 9: [CLOSED(9)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.toasts.length).toBe(2)
    expect(seen.toasts[0]).toMatch(/#8.*merged/i)
    expect(seen.toasts[1]).toMatch(/#9.*closed/i)
    expect(seen.submits).toEqual([])
    expect(stored(store)).toBeUndefined()
  })

  test('W4 a reload re-arms from the store and does not report a state it already reported', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 3, state: 'LIMITED' }, { pr: 4, state: 'PENDING' }]), script: { 3: [LIMITED(3)], 4: [READY(4)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.status).toEqual([3, 4])
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toContain('#4')
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([3])
  })

  test('W6 an error backs the watcher off to 15 minutes, then it resumes', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 5 }]), script: { 5: ['error', status(5)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.status).toEqual([5])
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.status).toEqual([5])
    await clock.advance(TICK)
    expect(seen.status).toEqual([5, 5])
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toMatch(/status check failed/)
    expect(seen.submits).toEqual([])
    expect(stored(store)?.backoffUntil).toBe(0)
  })

  test('W17 a spawn that prints no JSON is an error, never READY', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 5 }]), script: { 5: ['spawn-fail'] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.toasts.every(text => /status check failed/.test(text))).toBe(true)
    expect(seen.submits).toEqual([])
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([5])
    expect((stored(store)?.backoffUntil ?? 0) > 0).toBe(true)
  })

  test('W15 a review Greptile did not finish is reported once and the PR stays on the list', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 6 }]), script: { 6: [LIMITED(6)] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toMatch(/did not finish/i)
    expect(seen.submits.length).toBe(1)
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([6])
  })

  test('W31 a rejected submit leaves no ledger key, so the same line can still go out when the state comes back', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 6 }]), script: { 6: [LIMITED(6)] }, submitFails: 1 })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect((stored(store) as { sent?: string[] } | undefined)?.sent ?? []).toEqual([])
  })

  test('W32 a rejected submit does not stop the other alerts, and its own alert comes back at the next check', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 6 }, { pr: 7 }]), script: { 6: [LIMITED(6)], 7: [LIMITED(7)] }, submitFails: 1 })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(2)
    expect(seen.submits.some(text => text.includes('#6'))).toBe(true)
    expect(seen.submits.some(text => text.includes('#7'))).toBe(true)
  })

  // P3b: Greptile ends its check `neutral` when a newer push superseded it, and `failure` when it reviewed below the bar.
  test('W28 a Greptile review a push cancelled says cancelled, not rate limited or "no finished review"', async ($, on) => {
    const cancelled = status(6, { rateLimited: true, reasons: ['Greptile review of the head was cancelled (superseded by a push); wait for the review of the new head'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 6 }]), script: { 6: [cancelled] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/cancelled/)
    expect(seen.submits[0]).toMatch(/superseded/)
    expect(seen.submits[0]).not.toMatch(/rate limited|no finished review/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['LIMITED'])
  })

  test('W28 a reviewed head that scored below the bar (Greptile check failure) is REVIEWED, not "no finished review"', async ($, on) => {
    const low = status(6, { reviewedHead: true, lowConfidence: true, confidence: 3, rateLimited: false, reasons: ['Greptile confidence 3/5 is below 4'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 6 }]), script: { 6: [low] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by Greptile but is not READY/)
    expect(seen.submits[0]).not.toMatch(/no finished review/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  // P3b follow-up: the labels pick the bots. A PR that does not need Greptile must not wait on Greptile's reviewedHead.
  const CR_ONLY = { required: ['coderabbit'], held: null, source: 'labels' }

  test('W29 a CodeRabbit-only PR with an open thread alerts REVIEWED, though Greptile never reviewed it', async ($, on) => {
    const s = status(9, { routing: CR_ONLY, routedReviewed: true, reviewedHead: false, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by CodeRabbit but is not READY/)
    expect(seen.submits[0]).not.toMatch(/Greptile/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W29 a CodeRabbit-only PR with no CodeRabbit review after 60 minutes is STALLED and names CodeRabbit', async ($, on) => {
    const s = status(9, { routing: CR_ONLY, routedReviewed: false, reviewedHead: true, reasons: ['no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/no CodeRabbit review after 60 minutes/)
    expect(seen.submits[0]).not.toMatch(/Greptile/)
    expect(seen.toasts[0]).toMatch(/no CodeRabbit review after 60 minutes/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['STALLED'])
  })

  test('W29 a status without routedReviewed keeps the old behaviour: reviewedHead decides and the text names Greptile', async ($, on) => {
    const open = status(9, { reviewedHead: false, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const a = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [open] } })
    await start($)
    await a.clock.advance(TICK)
    expect(a.seen.submits).toEqual([])
    expect(stored(a.store)?.prs.map(p => p.state)).toEqual(['PENDING'])
  })

  test('W29 an old status 61 minutes without a review is STALLED with the Greptile text', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 9: [status(9)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/no Greptile review after 60 minutes/)
  })

  test('W29 a deep PR alerts Greptile findings at once, without waiting for CodeRabbit, and names only Greptile', async ($, on) => {
    const deep = { required: ['greptile', 'coderabbit'], held: null, source: 'labels' }
    const s = status(9, { routing: deep, routedReviewed: false, reviewedHead: true, coderabbitReviewedHead: false, unresolved: 2, reasons: ['2 review thread(s) unresolved', 'no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by Greptile but is not READY/)
    expect(seen.submits[0]).not.toMatch(/reviewed by Greptile and CodeRabbit/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W29 a deep PR with no findings and no CodeRabbit review yet stays PENDING', async ($, on) => {
    const deep = { required: ['greptile', 'coderabbit'], held: null, source: 'labels' }
    const s = status(9, { routing: deep, routedReviewed: false, reviewedHead: true, coderabbitReviewedHead: false, unresolved: 0, reasons: ['no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['PENDING'])
  })

  test('W29 a docs-only PR (no bot required) never waits for a review', async ($, on) => {
    const docs = { required: [], held: null, source: 'labels' }
    const s = status(9, { routing: docs, routedReviewed: true, reviewedHead: false, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).not.toMatch(/Greptile|CodeRabbit/)
  })

  // Critic round: markers, ordering and texts for PRs that need more than one bot.
  const DEEP = { required: ['greptile', 'coderabbit'], held: null, source: 'labels' }
  const GREPTILE_FAILED = 'Greptile check ended failure on the head although its summary scores 5/5. Post one @greptileai comment to re-run it'

  test('W30 a review:deep PR alerts REVIEWED again when the second bot reviews the same head', async ($, on) => {
    const first = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: false, routedReviewed: false, unresolved: 2, reasons: ['2 review thread(s) unresolved', 'no CodeRabbit PR-bot review of the head commit'] })
    const second = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: true, routedReviewed: true, unresolved: 3, reasons: ['3 review thread(s) unresolved'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [first, first, first, second, second] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by Greptile but is not READY/)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(2)
    expect(seen.submits[1]).toMatch(/reviewed by Greptile and CodeRabbit but is not READY/)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(2)
  })

  test('W32 a failed Greptile check with an unusable summary on a CodeRabbit-only PR alerts REVIEWED, not PENDING', async ($, on) => {
    const failedNoSummary = status(9, {
      routing: CR_ONLY, reviewedHead: false, coderabbitReviewedHead: true, routedReviewed: true, unresolved: 0,
      reasons: ['Greptile check ended failure on the head (a review under 4/5); a failed review blocks even when the labels do not require Greptile'],
    })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [failedNoSummary] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by .*Greptile.* but is not READY/)
    expect(seen.submits[0]).toMatch(/ended failure/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W31 a shrink of the reviewing bots (a same-head re-run) is not news, and growing back to a known set is not either', async ($, on) => {
    const both = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: true, routedReviewed: true, unresolved: 2, reasons: ['2 review thread(s) unresolved'] })
    const crOnly = status(9, { routing: DEEP, reviewedHead: false, coderabbitReviewedHead: true, routedReviewed: false, unresolved: 2, reasons: ['2 review thread(s) unresolved', 'Greptile review of the head is in_progress'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [both, crOnly, both] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('W31 a watch stored with the old REVIEWED marker alerts once when CodeRabbit is new, not when Greptile alone is still in', async ($, on) => {
    const greptileOnly = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: false, routedReviewed: false, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const both = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: true, routedReviewed: true, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'REVIEWED', head: HEAD_A, since: NOW - MIN, alerted: `REVIEWED:${HEAD_A}` }]), script: { 9: [greptileOnly, both, both] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(0)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('W30 a Greptile check that ended failure at 5/5 alerts at once, not PENDING then STALLED', async ($, on) => {
    const failed = status(9, { routing: { required: ['greptile'], held: null, source: 'default' }, reviewedHead: true, routedReviewed: true, reasons: [GREPTILE_FAILED] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [failed] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/ended failure/)
    expect(seen.submits[0]).not.toMatch(/no Greptile review/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W30 a Greptile score under the bar alerts even when the labels do not require Greptile', async ($, on) => {
    const low = status(9, { routing: CR_ONLY, reviewedHead: true, lowConfidence: true, confidence: 2, coderabbitReviewedHead: false, routedReviewed: false, reasons: ['Greptile confidence 2/5 is below 4', 'no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [low] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/confidence 2\/5/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W30 a cancelled Greptile run on a review:deep PR does not hide CodeRabbit findings', async ($, on) => {
    const cancelled = 'Greptile review of the head was cancelled (superseded by a push); wait for the review of the new head'
    const s = status(9, { routing: DEEP, rateLimited: true, reviewedHead: false, coderabbitReviewedHead: true, routedReviewed: false, unresolved: 1, reasons: [cancelled, '1 review thread(s) unresolved'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by CodeRabbit but is not READY/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W30 a cancelled Greptile run with nothing to fix is still LIMITED', async ($, on) => {
    const cancelled = 'Greptile review of the head was cancelled (superseded by a push); wait for the review of the new head'
    const s = status(9, { routing: DEEP, rateLimited: true, reviewedHead: false, coderabbitReviewedHead: true, routedReviewed: false, reasons: [cancelled] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9 }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/cancelled/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['LIMITED'])
  })

  test('W30 STALLED on a review:deep PR names only the bots that have not reviewed', async ($, on) => {
    const s = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: false, routedReviewed: false, reasons: ['no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/no CodeRabbit review after 60 minutes/)
    expect(seen.submits[0]).not.toMatch(/Greptile/)
    expect(seen.toasts[0]).toMatch(/no CodeRabbit review after 60 minutes/)
    expect(seen.toasts[0]).not.toMatch(/Greptile/)
  })

  test('W30 STALLED with every required review in (CI still pending) does not blame a bot', async ($, on) => {
    const s = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: true, routedReviewed: true, reasons: ['check "ci" is in_progress/null'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/not READY after 60 minutes/)
    expect(seen.submits[0]).not.toMatch(/no (Greptile|CodeRabbit)/)
  })

  test('W31 a CodeRabbit rate limit says do NOT post the review request, check capacity free, and gives the minutes', async ($, on) => {
    const s = status(8, {
      routing: CR_ONLY, routedReviewed: false, coderabbitLimited: true, coderabbitRateLimited: true, coderabbitRetryMinutes: 12,
      reasons: ['CodeRabbit rate limited: head not reviewed (PR-bot review does not count; do not buy on-demand review)'],
    })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    const line = seen.submits[0] as string
    expect(line).toMatch(/rate limited by CodeRabbit/)
    expect(line).toContain('Do NOT post @coderabbitai review')
    expect(line).toContain('@coderabbitai rate limit')
    expect(line).toMatch(/costs no review/)
    expect(line).toContain('available in 12 minutes')
    expect(line).toMatch(/once when capacity is back/)
    expect(line).not.toMatch(/Act per pr-review-loop/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['LIMITED'])
  })

  test('W31 a rate limit over 15 minutes away points to the paid-review cap check, ESCALATE asks Dave', async ($, on) => {
    const s = status(8, {
      routing: CR_ONLY, routedReviewed: false, coderabbitLimited: true, coderabbitRateLimited: true, coderabbitRetryMinutes: 40,
      reasons: ['CodeRabbit rate limited: head not reviewed (PR-bot review does not count; do not buy on-demand review)'],
    })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    const line = seen.submits[0] as string
    expect(line).toContain('Do NOT post @coderabbitai review')
    expect(line).toContain('node scripts/github/cr-paid.mjs check --pr 8')
    expect(line).toContain('over 15 minutes')
    expect(line).toContain('@coderabbitai review --use-credits')
    // Paid guard (card prflow-paid-run-guard): a paid round needs Dave's priced tap and posts only through `cr-paid.mjs post --pr N`, which records the round itself.
    expect(line).toContain('node scripts/github/cr-paid.mjs post --pr 8')
    expect(line).toMatch(/needs Dave's priced tap/)
    expect(line).toMatch(/only way to post the paid comment/)
    expect(line).toMatch(/never run cr-paid\.mjs record/)
    expect(line).not.toMatch(/Post the paid comment \(@coderabbitai review --use-credits\) only after/)
    expect(line).not.toMatch(/then run cr-paid\.mjs record/)
    expect(line).toContain('node scripts/github/ship-ask.mjs paid-round --pr 8 --json')
    expect(line).toMatch(/only after Dave taps a Yes option/)
    expect(line).toMatch(/first option is the free one/)
    expect(line).not.toMatch(/\/slot pay|\/pathway </)
  })

  test('W31 the general LIMITED line (skipped or failed) has no paid-review step', async ($, on) => {
    const s = status(8, { coderabbitLimited: true, coderabbitRateLimited: false, reasons: ['CodeRabbit skipped the review of the head (PR-bot review did not run; CLI/plugin output does not count)'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).not.toContain('cr-paid.mjs')
  })

  test('W31 an older status script is still read as a rate limit from its reason, with no minutes', async ($, on) => {
    const s = status(8, { coderabbitLimited: true, reasons: ['CodeRabbit rate limited: head not reviewed (PR-bot review does not count; do not buy on-demand review)'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toContain('Do NOT post @coderabbitai review')
    expect(seen.submits[0]).not.toMatch(/available in/)
  })

  test('W31 a skipped or failed CodeRabbit review keeps the general LIMITED text', async ($, on) => {
    const s = status(8, { coderabbitLimited: true, coderabbitRateLimited: false, reasons: ['CodeRabbit skipped the review of the head (PR-bot review did not run; CLI/plugin output does not count)'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/Act per pr-review-loop.md "No review on the head"/)
    expect(seen.submits[0]).not.toMatch(/Do NOT post/)
  })

  test('W32 a missing PR body proof is an author action at once, not PENDING', async ($, on) => {
    const s = status(8, { reasons: [PROOF_REASON, 'no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    const line = seen.submits[0] as string
    expect(line).toMatch(/Author action: add or fix the Evidence block/)
    expect(line).toMatch(/update the GREEN line to that head/)
    expect(line).toContain('no "Proof type:" line')
    expect(line).toContain('aaaaaaa')
    expect(seen.toasts[0]).toMatch(/PR body proof needs fixing/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['PROOF'])
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('W35 a docs proof that the router did not confirm asks for the docs class and label, not a GREEN run', async ($, on) => {
    const DOCS_REASON = 'PR body proof: proof type docs needs the review router to class this head as docs, with risk:docs as the only risk label'
    const s = status(8, { reasons: [DOCS_REASON, 'no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    const line = seen.submits[0] as string
    expect(line).toContain('proof type docs needs the review router')
    expect(line).toMatch(/risk:docs/)
    expect(line).not.toMatch(/update the GREEN line/)
  })

  test('W32 a proof problem is PROOF after 60 minutes too, never STALLED', async ($, on) => {
    const s = status(8, { reasons: [GREEN_REASON] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/Author action/)
    expect(seen.submits[0]).not.toMatch(/after 60 minutes/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['PROOF'])
  })

  test('W32 a new head with a stale GREEN alerts again; the structured proof field counts without the reason text', async ($, on) => {
    const first = status(8, { reasons: [GREEN_REASON] })
    const second = status(8, { head: 'b'.repeat(40), headShort: 'bbbbbbb', reasons: [], proof: { required: true, type: 'feature', status: 'invalid', problems: [GREEN_REASON] } })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [first, first, second, second] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(2)
    expect(seen.submits[1]).toContain('bbbbbbb')
  })

  test('W34 a proof problem only in status.proof.problems is listed in the author line', async ($, on) => {
    const s = status(8, { reasons: [], proof: { required: true, type: 'feature', status: 'invalid', problems: [PROOF_REASON, GREEN_REASON] } })
    const { clock, seen } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    const line = seen.submits[0] as string
    expect(line).toContain('no "Proof type:" line')
    expect(line).toContain('GREEN names commit aaaaaaa')
    expect(line).not.toMatch(/wrong: \./)
    expect(line).toMatch(/Author action/)
  })

  test('W32 findings on a reviewed head come before the proof problem', async ($, on) => {
    const s = status(8, { routing: CR_ONLY, routedReviewed: true, coderabbitReviewedHead: true, reviewedHead: true, unresolved: 2, reasons: [PROOF_REASON, '2 review thread(s) unresolved'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/was reviewed by CodeRabbit but is not READY/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W33 a STALLED line lists the reasons', async ($, on) => {
    const s = status(9, { routing: DEEP, reviewedHead: true, coderabbitReviewedHead: true, routedReviewed: true, reasons: ['check "ci" is in_progress/null', 'mergeable_state is "blocked"'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toContain('Reasons: check "ci" is in_progress/null; mergeable_state is "blocked"')
  })

  test('W33 a STALLED line for a missing bot review lists the reasons too', async ($, on) => {
    const t = status(10, { routing: CR_ONLY, routedReviewed: false, reviewedHead: true, reasons: ['no CodeRabbit PR-bot review of the head commit'] })
    const { clock, seen } = world(on, { store: seed([{ pr: 10, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 10: [t] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toContain('Reasons: no CodeRabbit PR-bot review of the head commit')
  })

  test('W16 another session\'s list is not watched', async ($, on) => {
    const { clock, seen } = world(on, { store: { 'pr-watch:other-session': { prs: [{ pr: 4, state: null, whenReady: false }], backoffUntil: 0, touched: 1_000_000 } }, script: { 4: [READY(4)] } })
    await start($)
    await clock.advance(TICK * 2)
    expect(seen.status).toEqual([])
  })

  test('W14 CCV3_MODS_OFF=1 arms nothing and registers nothing', async ($, on) => {
    const { clock, seen } = world(on, { env: { CCV3_MODS_OFF: '1' }, store: seed([{ pr: 7 }]), script: { 7: [READY(7)] } })
    await start($)
    await clock.advance(TICK * 2)
    expect(seen.status).toEqual([])
    expect(seen.tools).toEqual([])
    expect(seen.registered).toEqual([])
  })
})

describe('pr-loop store', () => {
  test('W18 a list untouched for a week is deleted at session start; a fresh one stays', async ($, on) => {
    const old = { prs: [{ pr: 1, state: null, whenReady: false }], backoffUntil: 0, touched: 1_000_000 - 8 * 24 * 3_600_000 }
    const fresh = { prs: [{ pr: 2, state: null, whenReady: false }], backoffUntil: 0, touched: 1_000_000 - 3_600_000 }
    const { store } = world(on, { store: { 'pr-watch:old-session': old, 'pr-watch:fresh-session': fresh, unrelated: 1 } })
    await start($)
    expect([...store.keys()].sort()).toEqual(['pr-watch:fresh-session', 'unrelated'])
  })
})

describe('pr-loop view', () => {
  test('W19 the pane and the band show the watched PRs', async ($, on) => {
    world(on, { store: seed([{ pr: 12, state: 'PENDING' }, { pr: 13, state: 'LIMITED' }]) })
    await start($)
    const pane = await $.ui.mount({
      plugin: 'ccv3-mods',
      surface: 'terminal',
      component: 'Pane',
      requestId: 'agentic-os',
      props: { title: 'Agentic OS', isFocused: false, bodyColumns: 60, placement: 'dock' as const, scroll: { offset: 0, bodyRows: 24 }, view: {} },
      viewport: { columns: 60, rows: 24 },
    })
    // PRS left Overview by design: the watched changes read in plain words on the Work tab (CHANGES).
    await pane.press({ key: 'tab-work' })
    const rows = (await pane.findAll({ type: 'Box' })).filter(found => found.key?.startsWith('row-')).map(found => found.text).join(String.fromCharCode(10))
    await pane.unmount()
    expect(rows).toMatch(/CHANGES/)
    expect(rows).toContain('Waiting for the review of change #12')
    expect(rows).toContain('The review of change #13 did not finish.')
    const band = await $.ui.mount({
      plugin: 'ccv3-mods',
      surface: 'terminal',
      component: 'AbovePrompt',
      props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
    })
    const text = (await band.find({ key: 'row-band' }))?.text
    await band.unmount()
    expect(text).toContain('PR #12 #13')
  })

  test('W19 no watched PR leaves the band quiet', async ($, on) => {
    world(on)
    await start($)
    const band = await $.ui.mount({
      plugin: 'ccv3-mods',
      surface: 'terminal',
      component: 'AbovePrompt',
      props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} },
    })
    expect(await band.find({ key: 'row-band' })).toBeUndefined()
    await band.unmount()
  })
})

describe('pr-loop tools', () => {
  test('W7 pr_watch rejects a bad PR number and adds a repeated PR once', async ($, on) => {
    const { store } = world(on, { script: { 12: [status(12)] } })
    await start($)
    for (const pr of [0, -1, 1.5, '12', null]) {
      const bad = await $.tool.call({ tool: PR_TOOL, pr })
      expect(bad.isError === true || bad.deny !== undefined).toBe(true)
    }
    expect(stored(store)).toBeUndefined()
    await $.tool.call({ tool: PR_TOOL, pr: 12 })
    await $.tool.call({ tool: PR_TOOL, pr: 12 })
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([12])
  })

  test('W8 pr_status returns the status JSON to the model', async ($, on) => {
    const { seen } = world(on, { script: { 12: [READY(12)] } })
    await start($)
    const ran = await $.tool.call({ tool: STATUS_TOOL, pr: 12 })
    expect(seen.status).toEqual([12])
    // Live, the engine refused a result object: only a string or a list of content blocks fits the tool's output shape.
    const blocks = ran.result as { type: string; text: string }[]
    expect(Array.isArray(blocks)).toBe(true)
    expect(blocks[0]?.type).toBe('text')
    expect(JSON.parse(blocks[0]?.text ?? '')).toMatchObject({ pr: 12, ready: true, headShort: 'aaaaaaa' })
  })

  test('W5 headless registers pr_status but not pr_watch, and arms no timer', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 7 }]), script: { 7: [READY(7)] } })
    await start($, false)
    await clock.advance(TICK * 2)
    // Agentic OS registers brief_set and the PR checkpoint module registers pr_checkpoint (a headless session gets its text plan) in the same session; this test is about this module's tools.
    expect(seen.tools.filter(name => name !== 'brief_set' && name !== 'pr_checkpoint')).toEqual(['pr_status'])
    expect(seen.status).toEqual([])
    expect(seen.toasts).toEqual([])
  })
  test('W5b a rejected /slot registration still registers pr_status and pr_watch', async ($, on) => {
    const { seen } = world(on, { store: seed([{ pr: 7 }]), script: { 7: [READY(7)] }, rejectCommands: ['slot'] })
    await start($)
    expect(seen.registered).toEqual(expect.arrayContaining(['watch', 'land']))
    expect(seen.tools).toEqual(expect.arrayContaining(['pr_status', 'pr_watch']))
  })
})

describe('/watch', () => {
  test('W9 /watch N --once answers with the status and arms nothing', async ($, on) => {
    const { clock, seen, store } = world(on, { script: { 12: [status(12)] } })
    await start($)
    const out = await run($, 'watch', '12 --once')
    expect(out.text).toContain('#12')
    expect(out.text).toMatch(/NOT READY/)
    expect(stored(store)).toBeUndefined()
    await clock.advance(TICK * 3)
    expect(seen.status).toEqual([12])
  })

  test('/watch N adds the PR; /watch lists it', async ($, on) => {
    const { store } = world(on, { script: { 12: [status(12)] } })
    await start($)
    const added = await run($, 'watch', '12')
    expect(added.text).toContain('#12')
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([12])
    const listed = await run($, 'watch', '')
    expect(listed.text).toContain('#12')
  })

  test('W5 headless /watch N checks once and arms nothing', async ($, on) => {
    const { clock, seen, store } = world(on, { script: { 12: [status(12)] } })
    await start($, false)
    const out = await run($, 'watch', '12')
    expect(out.text).toContain('#12')
    expect(stored(store)).toBeUndefined()
    await clock.advance(TICK * 3)
    expect(seen.status).toEqual([12])
  })
})

describe('/land', () => {
  test('W10 Land runs the land call once, with the press as consent', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: [READY(12)] } })
    await start($)
    const out = await run($, 'land', '12')
    expect(seen.asks).toEqual(['Land #12?'])
    expect(seen.land.length).toBe(1)
    expect(seen.land[0]).toMatchObject({ tool: 'PowerShell', consent: 'The user pressed "Land" on /land #12' })
    expect(String(seen.land[0]?.command)).toMatch(/land-pr\.ps1"? -Pr 12$/)
    expect(out.text).toContain('LANDED')
  })

  for (const answer of ['No', 'dismiss'] as const) {
    test(`W10 ${answer} runs nothing`, async ($, on) => {
      const { seen } = world(on, { answer, script: { 12: [READY(12)] } })
      await start($)
      const out = await run($, 'land', '12')
      expect(seen.asks.length).toBe(1)
      expect(seen.land).toEqual([])
      expect(seen.submits).toEqual([])
      expect(out.text).toMatch(/not landed|nothing landed/i)
    })
  }

  test('W10 a reply that is not exactly Land lands nothing', async ($, on) => {
    const { seen } = world(on, { answer: 'Land now please' as never, script: { 12: [READY(12)] } })
    await start($)
    await run($, 'land', '12')
    expect(seen.land).toEqual([])
  })

  test('W5 headless /land shows the status, asks nobody and runs nothing', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: [READY(12)] } })
    await start($, false)
    const out = await run($, 'land', '12')
    expect(out.text).toContain('READY')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(seen.submits).toEqual([])
  })

  test('W11 NOT READY shows the reasons and asks nothing', async ($, on) => {
    const { seen, store } = world(on, { answer: 'Land', script: { 12: [status(12, { reasons: ['2 review thread(s) unresolved'] })] } })
    await start($)
    const out = await run($, 'land', '12')
    expect(out.text).toContain('2 review thread(s) unresolved')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(stored(store)).toBeUndefined()
  })

  test('W11 a merged PR is not landed again', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: [MERGED(12)] } })
    await start($)
    const out = await run($, 'land', '12')
    expect(out.text).toMatch(/merged/i)
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
  })

  test('W11 --when-ready flags the watch; headless arms nothing', async ($, on) => {
    const { store } = world(on, { script: { 12: [status(12)] } })
    await start($)
    await run($, 'land', '12 --when-ready')
    expect(stored(store)?.prs).toEqual([{ pr: 12, state: 'PENDING', whenReady: true }])
  })

  test('W11 headless --when-ready adds no watch', async ($, on) => {
    const { store } = world(on, { script: { 12: [status(12)] } })
    await start($, false)
    const out = await run($, 'land', '12 --when-ready')
    expect(stored(store)).toBeUndefined()
    expect(out.text).toMatch(/interactive/i)
  })

  test('W12 a PR flagged --when-ready asks Land/No at READY; Land lands once; no report line', async ($, on) => {
    const { clock, seen, store } = world(on, { answer: 'Land', store: seed([{ pr: 7, state: 'PENDING', whenReady: true }]), script: { 7: [READY(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.asks).toEqual(['Land #7?'])
    expect(seen.land.length).toBe(1)
    expect(String(seen.land[0]?.command)).toMatch(/-Pr 7$/)
    expect(seen.toasts.length).toBe(2)
    expect(seen.toasts[1]).toContain('LANDED')
    expect(seen.submits).toEqual([])
    expect(stored(store)).toBeUndefined()
  })

  test('W12 a flagged PR answered No lands nothing', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'No', store: seed([{ pr: 7, state: 'PENDING', whenReady: true }]), script: { 7: [READY(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.asks.length).toBe(1)
    expect(seen.land).toEqual([])
    // READY reaches Dave by toast only; the model gets no line, and a No does not change that.
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toContain('READY')
    expect(seen.submits).toEqual([])
  })

  test('W12 a flagged PR whose dialog is dismissed gives the model no line', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'dismiss', store: seed([{ pr: 7, state: 'PENDING', whenReady: true }]), script: { 7: [READY(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.land).toEqual([])
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toContain('READY')
    expect(seen.submits).toEqual([])
  })

  test('W13 with no shell tool, Land hands the model one instruction instead', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'Land', tools: ['Read'], script: { 12: [READY(12)] } })
    await start($)
    await run($, 'land', '12')
    await clock.advance(1)
    expect(seen.land).toEqual([])
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('land-pr.ps1')
    expect(seen.submits[0]).toContain('-Pr 12')
    expect(seen.submits[0]).toContain('pressed "Land"')
  })
})

const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)
const NOW = 1_000_000
const REVIEWED_WITH_THREADS = (pr: number, over: Partial<Status> = {}) =>
  status(pr, { reviewedHead: true, unresolved: 3, reasons: ['3 review thread(s) unresolved'], mergeable_state: 'blocked', ...over })

describe('/land interrupted', () => {
  test('W20 an aborted Land call submits nothing and says so; it does not ask the model to merge again', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'Land', landThrows: true, script: { 12: [READY(12)] } })
    await start($)
    const out = await run($, 'land', '12')
    await clock.advance(1)
    expect(seen.land.length).toBe(1)
    expect(seen.submits).toEqual([])
    expect(out.text).toMatch(/interrupted/i)
    expect(out.text).not.toMatch(/No shell tool/i)
  })

  test('W20 an aborted Land from the READY dialog also submits nothing', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'Land', landThrows: true, store: seed([{ pr: 7, state: 'PENDING', whenReady: true }]), script: { 7: [READY(7)] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(1)
    expect(seen.submits).toEqual([])
    expect(seen.toasts.some(text => /interrupted/i.test(text))).toBe(true)
  })
})

describe('pr-loop review alerts', () => {
  test('W21 a reviewed head with open threads alerts once with the act-on-it instruction, and stays watched', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 7, state: 'PENDING' }]), script: { 7: [REVIEWED_WITH_THREADS(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('#7')
    expect(seen.submits[0]).toContain('3 review thread(s) unresolved')
    expect(seen.submits[0]).toContain('When the review lands')
    expect(seen.submits[0]).toMatch(/do not merge/i)
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toMatch(/#7/)
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([7])
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('W21 a failing check on a reviewed head alerts', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 7, state: 'PENDING' }]), script: { 7: [status(7, { reviewedHead: true, unresolved: 0, reasons: ['check "ci" is completed/failure'] })] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('W21 a reviewed head whose checks are still running is not an alert', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 7, state: 'PENDING' }]), script: { 7: [status(7, { reviewedHead: true, unresolved: 0, reasons: ['check "ci" is in_progress/null'] })] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(seen.toasts).toEqual([])
  })

  test('W21 a new head with a new review alerts again, even when both fall between two checks', async ($, on) => {
    const { clock, seen } = world(on, {
      store: seed([{ pr: 7, state: 'REVIEWED', head: HEAD_A, since: NOW - MIN, alerted: `REVIEWED:${HEAD_A}` }]),
      script: { 7: [REVIEWED_WITH_THREADS(7, { head: HEAD_B, headShort: 'bbbbbbb' })] },
    })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('bbbbbbb')
  })

  test('W22 no review 60 minutes after the head appeared alerts once', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 7, state: 'PENDING', head: HEAD_A, since: NOW - 61 * MIN }]), script: { 7: [status(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/no Greptile review after 60 minutes/i)
    expect(seen.submits[0]).toMatch(/pr-review-loop\.md "No review on the head"/)
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([7])
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('W26 a reviewed head below the confidence bar alerts REVIEWED, not STALLED', async ($, on) => {
    const low = status(7, { reviewedHead: true, lowConfidence: true, confidence: 3, unresolved: 0, reasons: ['Greptile confidence 3/5 is below 4'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 7, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 7: [low] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by Greptile but is not READY/)
    expect(seen.submits[0]).toContain('confidence 3/5')
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W27 a CodeRabbit review that was skipped or rate limited is reported once as LIMITED, not left PENDING', async ($, on) => {
    const skipped = status(8, { coderabbitLimited: true, reasons: ['CodeRabbit skipped the review of the head (label gate or rate limit)'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [skipped] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toMatch(/did not finish/i)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/CodeRabbit/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['LIMITED'])
  })

  test('W27 a CodeRabbit limit does not hide a reviewed head that needs a fix', async ($, on) => {
    const both = status(8, { coderabbitLimited: true, reviewedHead: true, unresolved: 2, reasons: ['2 review thread(s) unresolved', 'CodeRabbit skipped the review of the head'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [both] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by Greptile but is not READY/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W27 coderabbitLimited false stays PENDING and quiet', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 8, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 8: [status(8, { coderabbitLimited: false })] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['PENDING'])
  })

  test('W22 30 minutes without a review is still quiet', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 7, state: 'PENDING', head: HEAD_A, since: NOW - 30 * MIN }]), script: { 7: [status(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
  })

  test('W22 a push restarts the 60 minute clock', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 7, state: 'PENDING', head: HEAD_B, since: NOW - 90 * MIN }]), script: { 7: [status(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
  })

  test('W22 the 60 minutes run from the first check when the list had no clock', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 7 }]), script: { 7: [status(7)] } })
    await start($)
    for (let i = 0; i < 11; i++) await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })
})

describe('pr-loop bad status answers', () => {
  test('W23 a status script without prState is an error, never CLOSED', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 5 }]), script: { 5: ['old-script'] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.toasts.some(text => /^PR #5: (closed|merged)/i.test(text))).toBe(false)
    expect(seen.toasts.some(text => /prState/.test(text))).toBe(true)
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([5])
  })

  test('W23 /land on a status script without prState does not call the PR closed', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: ['old-script'] } })
    await start($)
    const out = await run($, 'land', '12')
    expect(out.text).not.toMatch(/closed/i)
    expect(out.text).toMatch(/prState/)
    expect(seen.asks).toEqual([])
  })
})

describe('pr-loop one bad PR', () => {
  test('W24 a PR that answers 404 does not stop the checks of the PRs after it', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 99 }, { pr: 7 }]), script: { 99: ['not-found'], 7: [READY(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.status).toEqual([99, 7])
    expect(seen.toasts.some(text => /#7.*READY/.test(text))).toBe(true)
    expect(stored(store)?.backoffUntil ?? 0).toBe(0)
  })

  test('W24 a PR that fails three checks in a row is dropped with a notice', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 99 }]), script: { 99: ['not-found'] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([99])
    expect(seen.toasts).toEqual([])
    await clock.advance(TICK)
    expect(stored(store)).toBeUndefined()
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toMatch(/#99.*dropped/i)
    expect(seen.submits).toEqual([])
  })

  test('W24 a good answer between failures resets the count', async ($, on) => {
    const { clock, store } = world(on, { store: seed([{ pr: 99, fails: 2 }]), script: { 99: [status(99)] } })
    await start($)
    await clock.advance(TICK)
    expect(stored(store)?.prs.map(p => p.pr)).toEqual([99])
    expect((stored(store)?.prs[0] as { fails?: number }).fails ?? 0).toBe(0)
  })

  test('W24 an error every PR shares still backs the watcher off', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 5 }, { pr: 6 }]), script: { 5: ['error'], 6: [status(6)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.status).toEqual([5])
    expect((stored(store)?.backoffUntil ?? 0) > 0).toBe(true)
  })

  test('W25 pr_watch refuses a PR whose status cannot be read, and /watch does too', async ($, on) => {
    const { seen, store } = world(on, { script: { 13: ['not-found'] } })
    await start($)
    const ran = await $.tool.call({ tool: PR_TOOL, pr: 13 })
    const blocks = ran.result as { type: string; text: string }[]
    expect(blocks[0]?.text).toMatch(/not watching #13/i)
    const out = await run($, 'watch', '13')
    expect(out.text).toMatch(/not watching #13/i)
    expect(seen.status).toEqual([13, 13])
    expect(stored(store)).toBeUndefined()
  })

  test('W25 pr_watch names the repository it checks', async ($, on) => {
    const { seen } = world(on)
    await start($)
    expect(seen.descriptions.pr_watch).toContain('Rev4nchist/Continuous-Claude-v3')
  })
})

describe('pr-loop outside-diff findings', () => {
  // CodeRabbit lists findings on lines outside the diff in its review body. They make no thread, so
  // unresolved is 0. review-status.mjs reports their count as coderabbitOutsideDiff and fails READY.
  const CR_ONLY_OD = { required: ['coderabbit'], held: null, source: 'labels' }
  const OUTSIDE = (pr: number, over: Partial<Status> = {}) =>
    status(pr, {
      routing: CR_ONLY_OD, routedReviewed: true, reviewedHead: false, coderabbitReviewedHead: true, unresolved: 0, coderabbitOutsideDiff: 3,
      reasons: ['CodeRabbit lists 3 outside-diff finding(s) on head aaaaaaa'], ...over,
    })

  test('W36 a reviewed head with outside-diff findings and no open thread alerts REVIEWED at once, not STALLED an hour later', async ($, on) => {
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [OUTSIDE(9)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/reviewed by CodeRabbit but is not READY/)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W36 the REVIEWED line tells the model the findings are in the review body, where it must read them', async ($, on) => {
    const { clock, seen } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [OUTSIDE(9)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toMatch(/review body/i)
    expect(seen.submits[0]).toMatch(/Outside-diff: handled/)
    expect(seen.submits[0]).toMatch(/do not merge/i)
  })

  test('W36 a Greptile-routed PR (no CodeRabbit label) with outside-diff findings and no open thread alerts REVIEWED too', async ($, on) => {
    const greptileRoute = { required: ['greptile'], held: null, source: 'default' }
    const s = status(9, {
      routing: greptileRoute, routedReviewed: true, reviewedHead: true, coderabbitReviewedHead: true, unresolved: 0, coderabbitOutsideDiff: 2,
      reasons: ['CodeRabbit lists 2 outside-diff finding(s) on head aaaaaaa'],
    })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
  })

  test('W36 the review-body sentence is only for outside-diff alerts: an open thread with a count of 0 does not mention it', async ($, on) => {
    const threadOnly = OUTSIDE(9, { coderabbitOutsideDiff: 0, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [threadOnly] } })
    await start($)
    await clock.advance(TICK)
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['REVIEWED'])
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).not.toMatch(/Outside-diff: handled/)
  })

  test('W36 findings the handled list already covers do not make REVIEWED: the PR waits for its pending check', async ($, on) => {
    // review-status.mjs writes the "CodeRabbit lists N outside-diff" reason only while N is above the handled count.
    const covered = OUTSIDE(9, { coderabbitOutsideDiff: 3, reasons: ['check "ci" is in_progress/null'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [covered] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['PENDING'])
  })

  test('W36 a count of 0 changes nothing: a reviewed head with nothing to fix and a pending check stays PENDING', async ($, on) => {
    const quiet = OUTSIDE(9, { coderabbitOutsideDiff: 0, reasons: ['check "ci" is in_progress/null'] })
    const { clock, seen, store } = world(on, { store: seed([{ pr: 9, state: 'PENDING', head: HEAD_A, since: NOW - MIN }]), script: { 9: [quiet] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(stored(store)?.prs.map(p => p.state)).toEqual(['PENDING'])
  })
})

// PR C (checkpoint states). The module under test is pr-loop plus the pr-checkpoint questions; every check reads the engine's calls.
// CW1  a draft PR is DRAFT: one toast "waiting on Dave's review pick", no STALLED model line after 60 minutes
// CW2  review:none with no router state: the STALLED line names the router re-run, never "No review on the head"
// CW3  a PR that leaves draft restarts the 60 minute clock (it is not STALLED at its first ready check)
// CW4  the round ask fires at budget + 1 (rounds 3 of 1+2 -> "Round 4 of 1+2"), not before; the line says the mod asks Dave in the session
// CW5  the opening ask is queued 30 minutes after ready on a coderabbit record with 0 rounds: none at 29 minutes, none while the CodeRabbit status is pending
// CW6  a draft's pr_status text never tells the model to post @coderabbitai review
// CW7  a round grant changes the REVIEWED line to "Dave allowed round 4"
// CW8  a closed PR deletes its checkpoint record and grant
// CW9  after Dave declines the opening ask the STALLED line says "Do not request a review", not "No review on the head"
// CW10 a skipped CodeRabbit review at the budget (LIMITED) queues the round ask and tells the model to wait for Dave
// CW11 CLASS_RAISED_NOTE in the reasons: the line says "Return the PR to draft (gh pr ready <pr> --undo), then run /<command> again" and "Do not request a review"
// CW12 an older status script (no isDraft) is still a draft, from the DRAFT_REASON text
// CW13 an older status script (no round fields) with a record: "rounds unknown", and no round ask
describe('pr-loop checkpoint states', () => {
  const DRAFT_REASON = 'PR is a draft (no bot review on drafts)'
  const NONE_UNVERIFIED = 'the router has not classified this head; re-run the router workflow'
  // The exact texts review-status.mjs writes today (scripts/github/review-status.mjs). Not imported: the fixture must break when the mod drifts.
  const CLASS_RAISED = 'class raised after the checkpoint (review:none was chosen at a lower class). Call pr_checkpoint {pr}: it asks Dave whether to return the PR to draft and pick again'
  const NONE_NO_CHECKPOINT = 'review:none has no saved checkpoint (pathway=none) on this head; call pr_checkpoint {pr} or re-run the router workflow'
  const CR_ROUTE = { required: ['coderabbit'], held: null, source: 'labels' }
  const NO_REVIEW = 'no CodeRabbit PR-bot review of the head commit (CLI/plugin output does not count). After a push, post "@coderabbitai review" once to start one'
  const record = (over: Record<string, unknown> = {}) => ({
    pr: 7, state: 'applied', head: HEAD_A, pathway: 'coderabbit', label: 'review:coderabbit', budget: [1, 2], decided_by: 'default',
    capacity: { count: 38, band: 'ok', source: 'manual', date: '2026-10-25' }, session: SESSION, appliedAt: NOW - 26 * MIN, ...over,
  })
  const cw = (on: On, opts: Opts = {}) => {
    const w = world(on, opts)
    on('ui.open', () => ({ value: { isPlaced: true } }) as never)
    on('ui.close', () => ({ value: undefined }))
    mock.session(on)
    return w
  }
  const ticks = async (clock: { advance: (ms: number) => Promise<unknown> }, n: number) => {
    for (let i = 0; i < n; i += 1) await clock.advance(TICK)
  }
  /** Every `gh pr comment` the mod ran. A review request is posted only on Dave's answer to the mod's question, never by the watcher. */
  const comments = (seen: { calls: string[][] }) => seen.calls.filter(argv => argv[0] === 'gh' && argv[1] === 'pr' && argv[2] === 'comment')
  const asks = (store: Map<string, unknown>) => (store.get(`checkpoint:asks:${SESSION}`) ?? []) as { kind: string; text: string }[]
  const REVIEWED_AT = (rounds: number, over: Partial<Status> = {}) =>
    status(7, { routing: CR_ROUTE, routedReviewed: true, coderabbitReviewedHead: true, unresolved: 1, reasons: ['1 review thread(s) unresolved'], isDraft: false, coderabbitRounds: rounds, ...over })

  test('CW1 a draft PR is DRAFT: one toast "waiting on the review pick", and no STALLED line after 60 minutes', async ($, on) => {
    const draft = status(7, { isDraft: true, labels: [], routing: CR_ROUTE, routedReviewed: false, reasons: [DRAFT_REASON, NO_REVIEW] })
    const { clock, seen } = cw(on, { store: seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), script: { 7: [draft] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits).toEqual([])
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toContain("waiting on Dave's review pick")
  })

  test('CW2 review:none with no router state: STALLED names the router re-run and never "No review on the head"', async ($, on) => {
    const none = status(7, { labels: ['review:none', 'risk:normal'], routing: { required: [], held: null, source: 'labels' }, routedReviewed: true, reasons: [NONE_UNVERIFIED] })
    const { clock, seen } = cw(on, { store: seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), script: { 7: [none] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/re-run the review-router workflow/i)
    expect(seen.submits[0]).toContain('review:none')
    expect(seen.submits[0]).not.toMatch(/No review on the head/)
  })

  test('CW2b review:none with no saved checkpoint (the CLI text): STALLED stays the router line and asks for no bot review', async ($, on) => {
    const none = status(7, { labels: ['review:none', 'risk:normal'], routing: { required: [], held: null, source: 'labels' }, routedReviewed: true, reasons: [NONE_NO_CHECKPOINT] })
    const { clock, seen } = cw(on, { store: seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), script: { 7: [none] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('call pr_checkpoint 7 or re-run the router workflow')
    expect(seen.submits[0]).not.toMatch(/re-run the review-router workflow/i)
    expect(seen.submits[0]).toMatch(/Do not request a bot review/)
    expect(seen.submits[0]).not.toMatch(/No review on the head/)
  })

  test('CW3 a PR that leaves draft restarts the 60 minute clock: no STALLED at its first ready check', async ($, on) => {
    const draft = status(7, { isDraft: true, labels: [], routing: CR_ROUTE, routedReviewed: false, reasons: [DRAFT_REASON, NO_REVIEW] })
    const ready = status(7, { routing: CR_ROUTE, routedReviewed: false, reasons: [NO_REVIEW] })
    const { clock, seen } = cw(on, { store: seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), script: { 7: [...Array.from({ length: 12 }, () => draft), ready] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits).toEqual([])
  })

  test('CW4 the round ask fires at budget + 1: rounds 3 of 1+2 ask "Round 4 of 1+2", and the line says the mod asks Dave in the session', async ($, on) => {
    const { clock, seen, store } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record() }, script: { 7: [REVIEWED_AT(3)] } })
    await start($)
    await clock.advance(TICK)
    expect(asks(store).map(ask => ask.kind)).toEqual(['round'])
    expect(asks(store)[0]!.text).toContain('Round 4 of 1+2 for #7')
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('The mod asks Dave about round 4 in the session. Do not ask him yourself.')
    expect(seen.submits[0]).not.toMatch(/post one @coderabbitai review/i)
    expect(comments(seen)).toEqual([])
  })

  test('CW4b rounds 2 of 1+2: no ask, and the line says "Rounds used 2 of 1+2" with a round left', async ($, on) => {
    const { clock, seen, store } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record() }, script: { 7: [REVIEWED_AT(2)] } })
    await start($)
    await clock.advance(TICK)
    expect(asks(store)).toEqual([])
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('Rounds used 2 of 1+2')
    expect(seen.submits[0]).toMatch(/post one @coderabbitai review/i)
  })

  // PR D review C9: READY carries an earlier Minor-only review, so a pr_watch line must not order a paid @coderabbitai review where the carry says to post nothing.
  const CARRY_REASON = 'no CodeRabbit PR-bot review of the head commit; the earlier review carries once the PR body has a clean CLI fix review line. Run node scripts/github/cr-fix.mjs --pr 7 and put its line in the PR body (or fix its findings, then run it again); do not request a review'

  test('CW4c a REVIEWED line with a round left posts a review only after a Major or a fix over 30 lines, else it runs cr-fix.mjs', async ($, on) => {
    const { clock, seen } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record({ budget: [1, 1] }) }, script: { 7: [REVIEWED_AT(1)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('Rounds used 1 of 1+1')
    expect(seen.submits[0]).toContain('cr-fix.mjs')
    expect(seen.submits[0]).toMatch(/only if the last round had a Major or Critical or the fix is over 30 lines/)
  })

  test('CW4d STALLED on the carry reason tells the model to run cr-fix.mjs and never to post @coderabbitai review', async ($, on) => {
    const carry = status(7, { routing: CR_ROUTE, routedReviewed: false, coderabbitRounds: 1, reasons: [CARRY_REASON] })
    const { clock, seen } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record({ budget: [1, 1] }) }, script: { 7: [carry] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('cr-fix.mjs')
    expect(seen.submits[0]).toMatch(/paste its line/i)
    expect(seen.submits[0]).not.toMatch(/post one @coderabbitai review/i)
  })

  test('CW4e LIMITED on the carry reason also runs cr-fix.mjs and never posts @coderabbitai review', async ($, on) => {
    const carry = status(7, { routing: CR_ROUTE, routedReviewed: false, rateLimited: true, coderabbitRounds: 1, reasons: [CARRY_REASON] })
    const { clock, seen } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record({ budget: [1, 1] }) }, script: { 7: [carry] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('cr-fix.mjs')
    expect(seen.submits[0]).not.toMatch(/post one @coderabbitai review/i)
  })

  // PR #225 CodeRabbit Minor: the paid-review step is offered only where a post is allowed. A line must not say "do not post" and "post --use-credits".
  const RATE_LIMITED = (over: Partial<Status> = {}) => status(7, {
    routing: CR_ROUTE, routedReviewed: false, coderabbitLimited: true, coderabbitRateLimited: true, coderabbitRetryMinutes: 40, coderabbitRounds: 1,
    reasons: ['CodeRabbit rate limited: head not reviewed (PR-bot review does not count; do not buy on-demand review)'], ...over,
  })
  const limitedLine = async ($: Parameters<typeof start>[0], on: On, rec: Record<string, unknown> | null, s: Status, extra: Record<string, unknown> = {}) => {
    const kept = { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), ...(rec ? { 'checkpoint:pr:7': rec } : {}), ...extra }
    const { clock, seen } = cw(on, { store: kept, script: { 7: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    return seen.submits[0] as string
  }
  const noPaid = (line: string) => {
    expect(line).toContain('Do NOT post @coderabbitai review')
    expect(line).not.toContain('cr-paid')
    expect(line).not.toContain('--use-credits')
  }

  test('CW4f a rate limit with the carry holding runs cr-fix.mjs and offers no paid review', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 1] }), RATE_LIMITED({ reasons: [CARRY_REASON, 'CodeRabbit rate limited: head not reviewed'] }))
    noPaid(line)
    expect(line).toContain('cr-fix.mjs')
  })

  test('CW4g a rate limit after Dave declined the round offers no paid review', async ($, on) => {
    noPaid(await limitedLine($, on, record({ declined: { kind: 'round', round: 2, head: HEAD_A } }), RATE_LIMITED()))
  })

  test('CW4h a rate limit with the budget used up offers no paid review', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 1] }), RATE_LIMITED({ coderabbitRounds: 2 }))
    noPaid(line)
    expect(line).toContain('The mod asks Dave about round 3 in the session')
  })

  test('CW4i a rate limit with rounds unknown (older status script) offers no paid review', async ($, on) => {
    const s = RATE_LIMITED()
    delete (s as { coderabbitRounds?: number }).coderabbitRounds
    noPaid(await limitedLine($, on, record({ budget: [1, 1] }), s))
  })

  test('CW4j a rate limit with a budget of 0 offers no paid review', async ($, on) => {
    noPaid(await limitedLine($, on, record({ budget: [0, 0] }), RATE_LIMITED({ coderabbitRounds: 0 })))
  })

  test('CW4k a rate limit with a round left offers the paid review, for round 2 or later only after every finding is fixed', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 2], band: 'CRITICAL' }), RATE_LIMITED({ coderabbitRounds: 1 }))
    expect(line).toContain('node scripts/github/cr-paid.mjs check --pr 7')
    expect(line).toContain('@coderabbitai review --use-credits')
    expect(line).toContain('over 15 minutes')
    expect(line).toContain('node scripts/github/ship-ask.mjs paid-round --pr 7 --json')
    expect(line).toMatch(/only after Dave taps a Yes option/)
    expect(line).toMatch(/round 2 or later/)
    expect(line).toMatch(/every finding of the last round is fixed/)
    expect(line).toMatch(/threads are resolved/)
    expect(line).toMatch(/cr-fix line is clean/)
  })

  // Dave 2026-11-06: a paid round is offered only on cr-paid ALLOW. Breaks if the line tells the model to ask for a pay tap on ESCALATE or on no verdict.
  test('CW4k2 the paid line offers a Yes only on ALLOW: ESCALATE and no verdict get the free question and no paid post', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 2], band: 'CRITICAL' }), RATE_LIMITED({ coderabbitRounds: 1 }))
    expect(line).not.toMatch(/ALLOW or ESCALATE/)
    expect(line).toMatch(/On ALLOW, post nothing yet/)
    expect(line).toMatch(/On ESCALATE, or when cr-paid\.mjs gives no verdict \(exit 2\), no paid round is offered/)
    expect(line).toMatch(/has no Yes option/)
    expect(line.indexOf('On ESCALATE')).toBeGreaterThan(line.indexOf('only after Dave taps a Yes option'))
    expect(line.slice(line.indexOf('On ESCALATE'))).not.toMatch(/--use-credits/)
  })

  test('CW4l a rate limit with no checkpoint record keeps the paid review', async ($, on) => {
    const line = await limitedLine($, on, null, RATE_LIMITED())
    expect(line).toContain('cr-paid.mjs check --pr 7')
    expect(line).toContain('--use-credits')
  })

  test('CW4m a rate limit past the budget keeps the paid review when Dave allowed the next round', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 1] }), RATE_LIMITED({ coderabbitRounds: 2 }), { 'checkpoint:grant:7': { round: 3, head: HEAD_A, at: NOW } })
    expect(line).toContain('Dave allowed round 3')
    expect(line).toContain('cr-paid.mjs check --pr 7')
    expect(line).toContain('--use-credits')
  })

  // Review matrix (2026-11-01, Dave 2026-11-04): a round past the opening is paid only for a CRITICAL PR or on Dave's grant. HIGH waits for the free slot.
  const paidText = (line: string) => expect(line).toContain('cr-paid.mjs check --pr 7')

  test('P1 a HIGH PR, budget 1+1, round 2 not granted: a rate limit offers no paid review', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 1], band: 'HIGH' }), RATE_LIMITED({ coderabbitRounds: 1 }))
    noPaid(line)
    expect(line).toContain('Rounds used 1 of 1+1')
  })

  test('P2 a CRITICAL PR, budget 1+1, round 2: a rate limit offers the paid review', async ($, on) => {
    paidText(await limitedLine($, on, record({ budget: [1, 1], band: 'CRITICAL' }), RATE_LIMITED({ coderabbitRounds: 1 })))
  })

  test('P2b the band compares without case: critical offers the paid review', async ($, on) => {
    paidText(await limitedLine($, on, record({ budget: [1, 1], band: 'critical' }), RATE_LIMITED({ coderabbitRounds: 1 })))
  })

  test('P3 a HIGH PR where Dave allowed round 2: a rate limit offers the paid review', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 1], band: 'HIGH' }), RATE_LIMITED({ coderabbitRounds: 1 }), { 'checkpoint:grant:7': { round: 2, head: HEAD_A, at: NOW } })
    expect(line).toContain('Dave allowed round 2')
    paidText(line)
  })

  test('P4 a HIGH PR at the opening round (0 rounds): a rate limit still offers the paid review', async ($, on) => {
    paidText(await limitedLine($, on, record({ budget: [1, 1], band: 'HIGH' }), RATE_LIMITED({ coderabbitRounds: 0 })))
  })

  test('P5 a record with no band (older record) at round 2: fail closed, no paid review', async ($, on) => {
    noPaid(await limitedLine($, on, record({ budget: [1, 1] }), RATE_LIMITED({ coderabbitRounds: 1 })))
  })

  test('P5b a record with band null at round 2: fail closed, no paid review', async ($, on) => {
    noPaid(await limitedLine($, on, record({ budget: [1, 1], band: null }), RATE_LIMITED({ coderabbitRounds: 1 })))
  })

  test('P6 a grant for an earlier round does not open a paid review for the next one on a HIGH PR', async ($, on) => {
    noPaid(await limitedLine($, on, record({ budget: [1, 1], band: 'HIGH' }), RATE_LIMITED({ coderabbitRounds: 1 }), { 'checkpoint:grant:7': { round: 1, head: HEAD_A, at: NOW } }))
  })

  // PR #225 round 3: after the paid-review step, the later "post @coderabbitai review" must not wait on a paid review that was only posted.
  // CodeRabbit round 1 (PR #227): the fallback depends on the paid review finishing or still running, not on the request having been posted.
  // CodeRabbit round 2 (PR #227): the retry is an "otherwise" branch, so a paid review that still runs after 30 minutes cannot overlap it.
  const PAID_GATE = /Otherwise, if no CodeRabbit review appeared within 30 minutes, check @coderabbitai rate limit and post one @coderabbitai review when capacity is back/

  test('CW4n a paid-eligible rate limit makes the later post conditional on no paid review for this head, with and without a record', async ($, on) => {
    const withRecord = await limitedLine($, on, record({ budget: [1, 2], band: 'CRITICAL' }), RATE_LIMITED({ coderabbitRounds: 1 }))
    expect(withRecord).toMatch(PAID_GATE)
    expect(withRecord.indexOf('cr-paid.mjs check')).toBeLessThan(withRecord.search(PAID_GATE))
    expect(withRecord.search(PAID_GATE)).toBeLessThan(withRecord.indexOf('When capacity is back, post one @coderabbitai review'))
  })

  test('CW4o a paid-eligible rate limit with no checkpoint record gates "Post @coderabbitai review once when capacity is back"', async ($, on) => {
    const line = await limitedLine($, on, null, RATE_LIMITED())
    expect(line).toMatch(PAID_GATE)
    expect(line.search(PAID_GATE)).toBeLessThan(line.indexOf('Post @coderabbitai review once when capacity is back'))
  })

  test('CW4n2 the paid gate keeps a retry path: wait while the paid review runs, retry when none appeared, never "only if none was posted"', async ($, on) => {
    const line = await limitedLine($, on, null, RATE_LIMITED())
    expect(line).toMatch(/while the CodeRabbit status on the head is pending, wait for it/)
    expect(line).not.toMatch(/only if no paid review was posted/)
  })

  test('CW4n3 a paid review still running after 30 minutes cannot reach the retry: the retry is the "otherwise" of the pending wait', async ($, on) => {
    const line = await limitedLine($, on, null, RATE_LIMITED())
    expect(line).toMatch(/while the CodeRabbit status on the head is pending, wait for it\. Otherwise, if no CodeRabbit review appeared within 30 minutes/)
    expect(line).not.toMatch(/is still running, wait for it\. If a paid review was posted/)
  })

  test('CW4p a rate limit that offers no paid review keeps its later post unconditional', async ($, on) => {
    const line = await limitedLine($, on, record({ budget: [1, 1] }), RATE_LIMITED({ reasons: [CARRY_REASON, 'CodeRabbit rate limited: head not reviewed'] }))
    expect(line).not.toMatch(PAID_GATE)
    expect(line).not.toContain('paid review was posted')
  })

  // Clock anchor (critic finding 14): CW5 and the pr-checkpoint A2/A2b start the 30 minutes at the record's `appliedAt`, the moment the mod's
  // --apply succeeded. That is when the PR left draft (plan 4.2 "since the PR left draft"), not the first watcher check and not the push.
  test('CW5 the opening ask is queued 30 minutes after ready on a coderabbit record with 0 rounds', async ($, on) => {
    const quiet = status(7, { routing: CR_ROUTE, routedReviewed: false, reasons: [NO_REVIEW] })
    const { clock, seen, store } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record() }, script: { 7: [quiet] } })
    await start($)
    await clock.advance(TICK)
    expect(asks(store).map(ask => ask.kind)).toEqual(['opening'])
    expect(asks(store)[0]!.text).toContain('Post one @coderabbitai review?')
    expect(asks(store)[0]!.text).toContain('30 minutes after ready')
    expect(seen.submits).toEqual([])
    expect(comments(seen)).toEqual([])
  })

  test('CW5b no opening ask at 29 minutes after ready; the ask at 30', async ($, on) => {
    const quiet = status(7, { routing: CR_ROUTE, routedReviewed: false, reasons: [NO_REVIEW] })
    const early = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record({ appliedAt: NOW - 24 * MIN }) }, script: { 7: [quiet] } })
    await start($)
    await early.clock.advance(TICK)
    expect(asks(early.store)).toEqual([])
    await early.clock.advance(TICK)
    expect(asks(early.store).map(ask => ask.kind)).toEqual(['opening'])
  })

  test('CW5c no opening ask while the CodeRabbit status is pending', async ($, on) => {
    const pending = status(7, { routing: CR_ROUTE, routedReviewed: false, coderabbit: 'pending', reasons: [NO_REVIEW] })
    const { clock, store } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record() }, script: { 7: [pending] } })
    await start($)
    await ticks(clock, 2)
    expect(asks(store)).toEqual([])
  })

  test('CW6 a draft status text never tells the model to post @coderabbitai review', async ($, on) => {
    const draft = status(7, { isDraft: true, labels: [], routing: CR_ROUTE, routedReviewed: false, reasons: [DRAFT_REASON, NO_REVIEW] })
    cw(on, { script: { 7: [draft] } })
    await start($)
    const told = JSON.stringify(((await $.tool.call({ tool: STATUS_TOOL, pr: 7 } as never)) as unknown as { result?: unknown }).result)
    expect(told).toContain("waiting on Dave's review pick")
    expect(told).toMatch(/Do not request a review/)
    expect(told).not.toContain('@coderabbitai')
  })

  test('CW7 a round grant changes the REVIEWED line to "Dave allowed round 4"', async ($, on) => {
    const kept = { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record(), 'checkpoint:grant:7': { round: 4, head: HEAD_A, at: NOW } }
    const { clock, seen, store } = cw(on, { store: kept, script: { 7: [REVIEWED_AT(3)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('Dave allowed round 4')
    expect(asks(store)).toEqual([])
  })

  test('CW8 a closed PR deletes its checkpoint record and grant', async ($, on) => {
    const kept = { ...seed([{ pr: 7 }]), 'checkpoint:pr:7': record(), 'checkpoint:grant:7': { round: 4, head: HEAD_A, at: NOW } }
    const { clock, store } = cw(on, { store: kept, script: { 7: [CLOSED(7)] } })
    await start($)
    await clock.advance(TICK)
    expect(store.get('checkpoint:pr:7')).toBeUndefined()
    expect(store.get('checkpoint:grant:7')).toBeUndefined()
  })

  test('CW9 after Dave declined the opening ask, STALLED says "Do not request a review" and never "No review on the head"', async ($, on) => {
    const quiet = status(7, { routing: CR_ROUTE, routedReviewed: false, reasons: [NO_REVIEW] })
    const declined = record({ declined: { kind: 'opening', round: 1, head: HEAD_A } })
    const { clock, seen } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - 61 * MIN }]), 'checkpoint:pr:7': declined }, script: { 7: [quiet] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toMatch(/Do not request a review/)
    expect(seen.submits[0]).not.toMatch(/No review on the head/)
  })

  test('CW10 a skipped CodeRabbit review at the budget (LIMITED, rounds 3 of 1+2) queues the round ask and tells the model to wait for Dave', async ($, on) => {
    const skipped = status(7, { routing: CR_ROUTE, routedReviewed: false, coderabbitReviewedHead: false, coderabbitLimited: true, coderabbitRounds: 3, reasons: ['CodeRabbit skipped the review of the head (PR-bot review did not run; CLI/plugin output does not count)'] })
    const { clock, seen, store } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record() }, script: { 7: [skipped] } })
    await start($)
    await clock.advance(TICK)
    expect(asks(store).map(ask => ask.kind)).toEqual(['round'])
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('The mod asks Dave about round 4 in the session. Do not ask him yourself.')
    expect(seen.submits[0]).not.toMatch(/No review on the head/)
    expect(comments(seen)).toEqual([])
  })

  test('CW11 CLASS_RAISED_NOTE in the reasons: the line sends the model to pr_checkpoint, which asks Dave whether to return the PR to draft, and says "Do not request a review"', async ($, on) => {
    const raised = status(7, { labels: ['review:none', 'risk:infra'], routing: { required: [], held: null, source: 'labels' }, routedReviewed: true, reasons: [CLASS_RAISED] })
    const { clock, seen } = cw(on, { store: seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), script: { 7: [raised] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('Call pr_checkpoint with pr 7: it asks Dave whether to return the PR to draft and pick again. The class rose after the checkpoint. Do not request a review.')
    expect(seen.submits[0]).not.toMatch(/gh pr ready/)
    expect(seen.submits[0]).not.toContain('/checkpoint')
  })

  test('CW12 an older status script with no isDraft is still a draft, from the DRAFT_REASON text', async ($, on) => {
    const old = status(7, { routing: CR_ROUTE, routedReviewed: false, reasons: [DRAFT_REASON, NO_REVIEW] })
    const { clock, seen } = cw(on, { store: seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), script: { 7: [old] } })
    await start($)
    await ticks(clock, 13)
    expect(seen.submits).toEqual([])
    expect(seen.toasts.length).toBe(1)
    expect(seen.toasts[0]).toContain("waiting on Dave's review pick")
  })

  test('CW13 an older status script with no round fields and a record: "rounds unknown", and no round ask', async ($, on) => {
    const old = status(7, { routing: CR_ROUTE, routedReviewed: true, coderabbitReviewedHead: true, unresolved: 1, reasons: ['1 review thread(s) unresolved'] })
    const { clock, seen, store } = cw(on, { store: { ...seed([{ pr: 7, head: HEAD_A, since: NOW - MIN }]), 'checkpoint:pr:7': record() }, script: { 7: [old] } })
    await start($)
    await clock.advance(TICK)
    expect(asks(store)).toEqual([])
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('rounds unknown')
  })
})

// Stale prompts (lane pr-watch-stale-prompts). A model line waits behind the probe, other alerts and dialogs, so the PR can change
// before it goes out. The world() mock hands out one queued reply per status call: reply 1 is the check, reply 2 is the re-probe
// right before the line is submitted.
// SP1  a PROOF line whose proof problem is gone at delivery time is dropped (#230, #231, #232)
// SP2  a PROOF line for a head that has moved is dropped; the new head alerts once at the next check
// SP3  a LIMITED, REVIEWED or STALLED line for a PR that is merged at delivery time is dropped (#231)
// SP4  a line whose state changed at delivery time is dropped
// SP5  a PROOF line that still holds is delivered with the problems read by the re-probe
// SP6  a failed re-probe still delivers the line: the re-probe is a filter, not a gate
// SP7  the same head and reason are delivered once, even when the state flaps in between
// SP8  a rate limited or skipped request is not a round: the line and the round ask count finished reviews
// SP9  a request still in flight (no limit) still counts as a round
// SP10 round 0 gives opening-review advice, never the cr-fix carry
// SP7c the ledger keys a LIMITED line on its cause: a CI line that changes between two LIMITED reads is not a new reason
// SP10c the carry reason at round 0 still gives no cr-fix advice
// SP11 a dropped line leaves the watch as the re-probe reads it: LIMITED, PROOF and the REVIEWED alert still come when they hold again
// SP12 a toast waits for the re-probe: a stale PROOF, LIMITED or STALLED toast is dropped with its line
describe('pr-loop stale prompts', () => {
  const CR_ROUTE = { required: ['coderabbit'], held: null, source: 'labels' }
  const GREEN_OLD = 'PR body proof: GREEN names commit 1111111, not the head aaaaaaa. Run the check on the head and update the GREEN line'
  const record = (over: Record<string, unknown> = {}) => ({
    pr: 7, state: 'applied', head: HEAD_A, pathway: 'coderabbit', label: 'review:coderabbit', budget: [1, 0], decided_by: 'default',
    capacity: { count: 38, band: 'ok', source: 'manual', date: '2026-10-25' }, session: SESSION, appliedAt: NOW - 26 * MIN, ...over,
  })
  const cw = (on: On, opts: Opts = {}) => {
    const w = world(on, opts)
    on('ui.open', () => ({ value: { isPlaced: true } }) as never)
    on('ui.close', () => ({ value: undefined }))
    mock.session(on)
    return w
  }
  const watching = (pr: number, over: Partial<SeedPr> = {}) => seed([{ pr, state: 'PENDING', head: HEAD_A, since: NOW - MIN, ...over }])
  const RATE_LIMITED = (over: Partial<Status> = {}) => status(7, {
    routing: CR_ROUTE, routedReviewed: false, coderabbitLimited: true, coderabbitRateLimited: true, coderabbitRetryMinutes: 40, coderabbitRounds: 1,
    reasons: ['CodeRabbit rate limited: head not reviewed (PR-bot review does not count; do not buy on-demand review)'], ...over,
  })
  const asks = (store: Map<string, unknown>) => (store.get(`checkpoint:asks:${SESSION}`) ?? []) as { kind: string; text: string }[]

  test('SP1 a PROOF line is dropped when the PR body was patched to the head before delivery', async ($, on) => {
    const wrong = status(8, { reasons: [GREEN_OLD] })
    const fixed = status(8, { reasons: [] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [wrong, fixed] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
  })

  test('SP2 a PROOF line for a head that moved is dropped, and the new head alerts once at the next check', async ($, on) => {
    const old = status(8, { reasons: [GREEN_OLD] })
    const next = status(8, { head: 'b'.repeat(40), headShort: 'bbbbbbb', reasons: [GREEN_REASON] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [old, next, next] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('bbbbbbb')
    expect(seen.submits[0]).not.toContain('head aaaaaaa')
  })

  const FIRST: [string, Status, number][] = [
    ['LIMITED', status(8, { rateLimited: true, reasons: ['Greptile did not finish a review of the head (completed/neutral)'] }), MIN],
    ['REVIEWED', status(8, { reviewedHead: true, unresolved: 2, reasons: ['2 review thread(s) unresolved'] }), MIN],
    ['STALLED', status(8, { reasons: ['no Greptile check on the head commit yet (review pending)'] }), 61 * MIN],
  ]
  for (const [name, first, age] of FIRST) {
    test(`SP3 a ${name} line is dropped when the PR is merged before delivery`, async ($, on) => {
      const { clock, seen } = world(on, { store: watching(8, { since: NOW - age }), script: { 8: [first, MERGED(8)] } })
      await start($)
      await clock.advance(TICK)
      expect(seen.submits).toEqual([])
    })
  }

  test('SP4 a LIMITED line is dropped when the review finished and the PR is pending again', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), status(8)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
  })

  test('SP5 a PROOF line that still holds is delivered with the problems the re-probe read', async ($, on) => {
    const first = status(8, { reasons: [GREEN_OLD] })
    const again = status(8, { reasons: [PROOF_REASON] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [first, again] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('no "Proof type:" line')
    expect(seen.submits[0]).not.toContain('GREEN names commit 1111111')
  })

  test('SP6 a failed re-probe still delivers the line', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), 'error'] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('no finished review')
  })

  test('SP7 the same head and reason are delivered once, even when the state flaps between', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), LIMITED(8), status(8), status(8), LIMITED(8), LIMITED(8), LIMITED(8), LIMITED(8)] } })
    await start($)
    for (let i = 0; i < 6; i += 1) await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('SP7b a new head with the same reason is delivered again', async ($, on) => {
    const next = status(8, { head: 'b'.repeat(40), headShort: 'bbbbbbb', rateLimited: true, reasons: ['Greptile did not finish a review of the head (completed/neutral)'] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), LIMITED(8), status(8), next, next] } })
    await start($)
    await clock.advance(TICK)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(2)
    expect(seen.submits[1]).toContain('bbbbbbb')
  })

  test('SP8 a rate limited request is not a round: 2 requested, 1 finished reads "Rounds used 1 of 1+0", never round 3', async ($, on) => {
    const kept = { ...watching(7), 'checkpoint:pr:7': record() }
    const { clock, seen } = cw(on, { store: kept, script: { 7: [RATE_LIMITED({ coderabbitRounds: 2, coderabbitReviews: 1 })] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('Rounds used 1 of 1+0')
    expect(seen.submits[0]).toContain('The mod asks Dave about round 2 in the session')
    expect(seen.submits[0]).not.toContain('round 3')
  })

  test('SP8b a skipped request is not a round for the round ask either: "Round 2 of 1+0"', async ($, on) => {
    const skipped = status(7, { routing: CR_ROUTE, routedReviewed: false, coderabbitLimited: true, coderabbitRateLimited: false, coderabbitRounds: 2, coderabbitReviews: 1,
      reasons: ['CodeRabbit skipped the review of the head (PR-bot review did not run; CLI/plugin output does not count)'] })
    const kept = { ...watching(7), 'checkpoint:pr:7': record() }
    const { clock, store } = cw(on, { store: kept, script: { 7: [skipped] } })
    await start($)
    await clock.advance(TICK)
    expect(asks(store).map(ask => ask.kind)).toEqual(['round'])
    expect(asks(store)[0]!.text).toContain('Round 2 of 1+0 for #7')
  })

  test('SP9 a request in flight with no limit still counts as a round', async ($, on) => {
    const s = status(7, { routing: CR_ROUTE, routedReviewed: true, coderabbitReviewedHead: true, unresolved: 1, reasons: ['1 review thread(s) unresolved'], coderabbitRounds: 2, coderabbitReviews: 1 })
    const kept = { ...watching(7), 'checkpoint:pr:7': record({ budget: [1, 1] }) }
    const { clock, seen } = cw(on, { store: kept, script: { 7: [s] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits[0]).toContain('Rounds used 2 of 1+1')
  })

  test('SP10 a rate limit at round 0 gives opening-review advice and no carry advice', async ($, on) => {
    const kept = { ...watching(7), 'checkpoint:pr:7': record() }
    const { clock, seen } = cw(on, { store: kept, script: { 7: [RATE_LIMITED({ coderabbitRounds: 0, coderabbitReviews: 0 })] } })
    await start($)
    await clock.advance(TICK)
    const line = seen.submits[0] as string
    expect(line).toMatch(/opening review/)
    expect(line).not.toContain('cr-fix.mjs')
    expect(line).not.toMatch(/carries/)
    expect(line).not.toMatch(/earlier review/)
  })

  test('SP10b STALLED at round 0 gives opening-review advice and no carry advice', async ($, on) => {
    const s = status(7, { routing: CR_ROUTE, routedReviewed: false, coderabbitRounds: 0, coderabbitReviews: 0, reasons: ['no CodeRabbit PR-bot review of the head commit'] })
    const kept = { ...watching(7, { since: NOW - 61 * MIN }), 'checkpoint:pr:7': record() }
    const { clock, seen } = cw(on, { store: kept, script: { 7: [s] } })
    await start($)
    await clock.advance(TICK)
    const line = seen.submits[0] as string
    expect(line).toMatch(/opening review/)
    expect(line).not.toContain('cr-fix.mjs')
  })

  test('SP7c a CI line that changes between two LIMITED reads does not make the rate limit line a new reason', async ($, on) => {
    const building = status(8, { rateLimited: true, reasons: ['Greptile did not finish a review of the head (completed/neutral)', 'check "build" is in_progress/null'] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [building, building, status(8), status(8), LIMITED(8)] } })
    await start($)
    for (let i = 0; i < 4; i += 1) await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
  })

  test('SP10c the carry reason at round 0 gives opening-review advice and no cr-fix advice', async ($, on) => {
    const carry = 'no CodeRabbit PR-bot review of the head commit; the earlier review carries once the PR body has a clean CLI fix review line. Run node scripts/github/cr-fix.mjs --pr 7'
    const kept = { ...watching(7), 'checkpoint:pr:7': record() }
    const limited = RATE_LIMITED({ coderabbitRounds: 0, coderabbitReviews: 0, reasons: ['CodeRabbit rate limited: head not reviewed (PR-bot review does not count)', carry] })
    const { clock, seen } = cw(on, { store: kept, script: { 7: [limited] } })
    await start($)
    await clock.advance(TICK)
    const line = seen.submits[0] as string
    expect(line).toMatch(/opening review/)
    expect(line).not.toContain('cr-fix.mjs')
  })

  test('SP11 a LIMITED line dropped at delivery does not stop the next LIMITED read from alerting', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), status(8), LIMITED(8), LIMITED(8)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('no finished review')
  })

  test('SP11b a PROOF line dropped at delivery does not stop the same head alerting when the proof breaks again', async ($, on) => {
    const wrong = status(8, { reasons: [GREEN_OLD] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [wrong, status(8, { reasons: [] }), wrong, wrong] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('GREEN names commit 1111111')
  })

  test('SP11c a line dropped for a state that needs its own line does not swallow that line', async ($, on) => {
    const reviewed = status(8, { reviewedHead: true, unresolved: 2, reasons: ['2 review thread(s) unresolved'] })
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), reviewed, reviewed, reviewed] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    await clock.advance(TICK)
    expect(seen.submits.length).toBe(1)
    expect(seen.submits[0]).toContain('unresolved')
  })

  test('SP12 the toast of a PROOF alert is dropped with its line when the proof is fixed before delivery', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [status(8, { reasons: [GREEN_OLD] }), status(8, { reasons: [] })] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(seen.toasts).toEqual([])
  })

  test('SP12b the toast of a LIMITED alert is dropped when the PR merged before delivery', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), MERGED(8)] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.submits).toEqual([])
    expect(seen.toasts).toEqual([])
  })

  test('SP12c the toast stays when the alert still holds, and when the re-probe fails', async ($, on) => {
    const { clock, seen } = world(on, { store: watching(8), script: { 8: [LIMITED(8), LIMITED(8), status(8), status(8), LIMITED(8), 'error'] } })
    await start($)
    await clock.advance(TICK)
    expect(seen.toasts.length).toBe(1)
    await clock.advance(TICK)
    await clock.advance(TICK)
    await clock.advance(TICK)
    expect(seen.toasts.length).toBe(2)
  })
})

// ---- batched /land (review factory step A, Dave 2026-11-01) ----------------------------------------------------------------------------
// One press lands a list of READY PRs in order. Each runs land-pr.ps1 on its own, so each is SHA-pinned through Gate C. The batch stops at the first failure.
// How it can fail, and the test that catches it:
// BL1  a list lands in the wrong order, in the wrong number, or with more than one dialog, or the dialog does not name every PR
// BL2  a failure does not stop the batch: a later PR still lands, or the report does not name what landed, what stopped and what was not tried
// BL3  `ready` lands a PR that is not READY, a PR outside the watch list, or asks when nothing is READY
// BL4  an explicit list with a PR that is not READY (or closed, or unreadable) asks or lands anything
// BL5  a head that moved after Dave pressed still lands (the press covers the head he saw)
// BL6  No, a dismissed dialog, a headless run or a missing shell tool lands something
// BL7  --when-ready with a list watches or asks   BL8 a repeated number lands twice   BL9 a batch over the cap lands
// BL10 land-pr printed ok but the PR is not merged, a deny, or an Escape does not stop the batch
// BL11 the single-PR /land changed (same ask text, same consent), or a stray word is ignored
const MERGING = (n: number) => [READY(n), READY(n), MERGED(n)]

describe('/land with several PRs', () => {
  test('BL1 lands the list in order after one dialog that names every PR; each call is its own land-pr run', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: MERGING(13), 14: MERGING(14) } })
    await start($)
    const out = await run($, 'land', '12 13 14')
    expect(seen.asks.length).toBe(1)
    for (const n of [12, 13, 14]) expect(seen.asks[0]).toContain(`#${n}`)
    expect(seen.asks[0]!.indexOf('#12')).toBeLessThan(seen.asks[0]!.indexOf('#13'))
    expect(seen.asks[0]!.indexOf('#13')).toBeLessThan(seen.asks[0]!.indexOf('#14'))
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['12', '13', '14'])
    for (const call of seen.land) expect(String(call.consent)).toBe('The user pressed "Land" on /land #12 #13 #14')
    expect(out.text).toMatch(/Landed: #12, #13, #14/)
    expect(out.text).not.toMatch(/stopped/i)
    expect(seen.submits).toEqual([])
  })

  test('BL2 the first failure stops the batch: the next PR is never run, and the report names landed, stopped and not tried', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', landSeq: ['ok', 'fail', 'ok'], script: { 12: MERGING(12), 13: MERGING(13), 14: MERGING(14) } })
    await start($)
    const out = await run($, 'land', '12 13 14')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['12', '13'])
    expect(out.text).toMatch(/Landed: #12\b/)
    expect(out.text).toMatch(/Stopped at #13/)
    expect(out.text).toMatch(/Not tried: #14/)
    expect(out.text).toContain('not ready')
  })

  const STOPS: [string, string[], Record<number, unknown[]>, RegExp][] = [
    ['a deny', ['deny'], { 12: MERGING(12), 13: MERGING(13) }, /refused/i],
    ['an Escape', ['throw'], { 12: MERGING(12), 13: MERGING(13) }, /interrupted/i],
    ['an ok run whose PR is still open', ['ok'], { 12: [READY(12), READY(12), READY(12)], 13: MERGING(13) }, /not merged/i],
  ]
  for (const [label, seq, script, why] of STOPS) {
    test(`BL10 ${label} stops the batch at that PR`, async ($, on) => {
      const w = world(on, { answer: 'Land', landSeq: seq as never, script: script as never })
      await start($)
      const out = await run($, 'land', '12 13')
      expect(w.seen.land.length).toBe(1)
      expect(out.text).toMatch(/Stopped at #12/)
      expect(out.text).toMatch(/Not tried: #13/)
      expect(out.text).toMatch(why)
    })
  }

  test('BL3 `ready` lands the READY watched PRs only, in watch order', async ($, on) => {
    const { seen } = world(on, {
      answer: 'Land',
      store: seed([{ pr: 7 }, { pr: 8 }, { pr: 9 }]),
      script: { 7: MERGING(7), 8: [status(8)], 9: MERGING(9), 10: MERGING(10) },
    })
    await start($)
    const out = await run($, 'land', 'ready')
    expect(seen.asks.length).toBe(1)
    expect(seen.asks[0]).toContain('#7')
    expect(seen.asks[0]).toContain('#9')
    expect(seen.asks[0]).not.toContain('#8')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['7', '9'])
    expect(seen.status).not.toContain(10)
    expect(out.text).toMatch(/Landed: #7, #9/)
  })

  test('BL3b `ready` with no READY watched PR asks nobody and lands nothing', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', store: seed([{ pr: 8 }]), script: { 8: [status(8)] } })
    await start($)
    const out = await run($, 'land', 'ready')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(out.text).toMatch(/no watched PR is READY/i)
  })

  test('BL4 a list with a PR that is not READY, is merged, or cannot be read asks nobody and lands nothing', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: [READY(12)], 13: [status(13)], 14: [MERGED(14)], 15: ['error'] } })
    await start($)
    const out = await run($, 'land', '12 13 14 15')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(out.text).toMatch(/Nothing landed/)
    for (const n of [13, 14, 15]) expect(out.text).toContain(`#${n}`)
  })

  test('BL5 a head that moved after the press stops the batch before that PR lands', async ($, on) => {
    const moved = status(13, { ready: true, reasons: [], reviewedHead: true, mergeable_state: 'clean', head: 'c'.repeat(40), headShort: 'ccccccc' })
    const { seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: [READY(13), moved, MERGED(13)], 14: MERGING(14) } })
    await start($)
    const out = await run($, 'land', '12 13 14')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['12'])
    expect(out.text).toMatch(/Landed: #12\b/)
    expect(out.text).toMatch(/Stopped at #13/)
    expect(out.text).toMatch(/head moved/i)
    expect(out.text).toMatch(/Not tried: #14/)
  })

  test('BL5b a PR that is no longer READY at its turn stops the batch', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: [READY(13), status(13)], 14: MERGING(14) } })
    await start($)
    const out = await run($, 'land', '12 13 14')
    expect(seen.land.length).toBe(1)
    expect(out.text).toMatch(/Stopped at #13/)
    expect(out.text).toMatch(/not READY/i)
  })

  for (const answer of ['No', 'dismiss'] as const) {
    test(`BL6 ${answer} lands nothing`, async ($, on) => {
      const { seen } = world(on, { answer, script: { 12: MERGING(12), 13: MERGING(13) } })
      await start($)
      const out = await run($, 'land', '12 13')
      expect(seen.asks.length).toBe(1)
      expect(seen.land).toEqual([])
      expect(out.text).toMatch(/Not landed/)
    })
  }

  test('BL6b headless lands nothing and asks nobody', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: MERGING(13) } })
    await start($, false)
    const out = await run($, 'land', '12 13')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(out.text).toMatch(/interactive session/i)
  })

  test('BL6c with no shell tool a batch asks nobody and lands nothing (one instruction per PR cannot be sequenced)', async ($, on) => {
    const { seen, settle } = world(on, { answer: 'Land', tools: ['Read'], script: { 12: MERGING(12), 13: MERGING(13) } })
    await start($)
    const out = await run($, 'land', '12 13')
    await settle()
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(seen.submits).toEqual([])
    expect(out.text).toMatch(/shell tool/i)
  })

  test('BL7 --when-ready with a list or with ready is a usage error: nothing watched, nothing asked', async ($, on) => {
    const { seen, store } = world(on, { answer: 'Land', script: { 12: [READY(12)], 13: [READY(13)] } })
    await start($)
    for (const args of ['12 13 --when-ready', 'ready --when-ready']) {
      const out = await run($, 'land', args)
      expect(out.text).toMatch(/usage/i)
    }
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(stored(store)).toBeUndefined()
  })

  test('BL8 a repeated number lands once, and one number plus `ready` is a usage error', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: MERGING(13) } })
    await start($)
    await run($, 'land', '12 #12 13')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['12', '13'])
    const mixed = await run($, 'land', '12 ready')
    expect(mixed.text).toMatch(/usage/i)
    expect(seen.land.length).toBe(2)
  })

  test('BL9 a batch over the cap of 10 PRs lands nothing', async ($, on) => {
    const { seen } = world(on, { answer: 'Land' })
    await start($)
    const out = await run($, 'land', '1 2 3 4 5 6 7 8 9 10 11')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(out.text).toMatch(/at most 10/i)
  })

  test('BL11 a single PR keeps its dialog text and consent; a stray word is a usage error, not ignored', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: [READY(12)] } })
    await start($)
    await run($, 'land', '12')
    expect(seen.asks).toEqual(['Land #12?'])
    expect(seen.land[0]).toMatchObject({ consent: 'The user pressed "Land" on /land #12' })
    const stray = await run($, 'land', '12 readyy')
    expect(stray.text).toMatch(/usage/i)
    expect(seen.land.length).toBe(1)
  })
})

// ---- CodeRabbit CLI Minors on b6436cae --------------------------------------------------------------------------------------------------
// BL12 an unreadable status after a land run counts the PR as landed and the batch goes on
// BL13 `ready` applies the 10-PR cap to the whole watch list, so 11 watched with 2 READY refuses
// BL13b `ready` with more than 10 READY PRs lands none of them
describe('/land batch: fail closed after a run, and the cap counts READY PRs', () => {
  test('BL12 a post-land status that cannot be read stops the batch; the PR is not listed as Landed', async ($, on) => {
    const { seen } = world(on, { answer: 'Land', script: { 12: [READY(12), READY(12), 'error'], 13: MERGING(13) } })
    await start($)
    const out = await run($, 'land', '12 13')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['12'])
    expect(out.text).toMatch(/Landed: none\./)
    expect(out.text).toMatch(/Stopped at #12: could not confirm #12 merged; check it before you land again/)
    expect(out.text).toMatch(/Not tried: #13/)
  })

  test('BL13 `ready` with 11 watched PRs and 2 READY lands the 2', async ($, on) => {
    const numbers = Array.from({ length: 11 }, (_, i) => i + 1)
    const script: Record<number, Status[]> = {}
    for (const n of numbers) script[n] = n === 3 || n === 7 ? MERGING(n) : [status(n)]
    const { seen } = world(on, { answer: 'Land', store: seed(numbers.map(pr => ({ pr }))), script })
    await start($)
    const out = await run($, 'land', 'ready')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['3', '7'])
    expect(out.text).toMatch(/Landed: #3, #7/)
  })

  test('BL13b `ready` with 11 READY PRs lands none and says the cap', async ($, on) => {
    const numbers = Array.from({ length: 11 }, (_, i) => i + 1)
    const script: Record<number, Status[]> = {}
    for (const n of numbers) script[n] = MERGING(n)
    const { seen } = world(on, { answer: 'Land', store: seed(numbers.map(pr => ({ pr }))), script })
    await start($)
    const out = await run($, 'land', 'ready')
    expect(seen.asks).toEqual([])
    expect(seen.land).toEqual([])
    expect(out.text).toMatch(/at most 10/i)
  })
})

// ---- CodeRabbit round 1 on #249: the base moves after a merge ---------------------------------------------------------------------------
// BL14 right after one PR merges GitHub reports mergeable_state "unknown" for a while; the batch stopped at the next PR instead of asking again
// BL14b the re-ask has no end: "unknown" forever must stop after 7 reads (land-pr.ps1 retries 7 times, 15 s apart)
const UNKNOWN = (n: number) => status(n, { mergeable_state: 'unknown', reasons: ['mergeable_state is "unknown"'] })

describe('/land batch: mergeable_state unknown after a merge', () => {
  /** Runs the command and moves the fake clock until it answers. */
  const runAdvancing = async (clock: { advance: (ms: number) => Promise<unknown> }, $: Engine, args: string) => {
    let done = false
    const pending = run($, 'land', args).then(out => {
      done = true
      return out
    })
    for (let turn = 0; turn < 40 && !done; turn += 1) {
      for (let i = 0; i < 200; i += 1) await Promise.resolve()
      await clock.advance(15_000)
    }
    return pending
  }

  test('BL14 unknown, then READY lands the PR', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: [READY(13), UNKNOWN(13), UNKNOWN(13), READY(13), MERGED(13)] } })
    await start($)
    const out = await runAdvancing(clock, $, '12 13')
    expect(seen.land.map(call => String(call.command).match(/-Pr (\d+)$/)?.[1])).toEqual(['12', '13'])
    expect(out.text).toMatch(/Landed: #12, #13/)
    expect(seen.status.filter(n => n === 13).length).toBe(5)
  })

  test('BL14b unknown on every read stops after 7 reads, with the same message as before', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: [READY(13), UNKNOWN(13)], 14: MERGING(14) } })
    await start($)
    const out = await runAdvancing(clock, $, '12 13 14')
    expect(seen.land.length).toBe(1)
    expect(seen.status.filter(n => n === 13).length).toBe(1 + 7)
    expect(out.text).toMatch(/Stopped at #13/)
    expect(out.text).toMatch(/not READY any more/)
    expect(out.text).toMatch(/Not tried: #14/)
  })

  test('BL14c a PR that is not ready for another reason is not re-asked', async ($, on) => {
    const { clock, seen } = world(on, { answer: 'Land', script: { 12: MERGING(12), 13: [READY(13), status(13)] } })
    await start($)
    await runAdvancing(clock, $, '12 13')
    expect(seen.status.filter(n => n === 13).length).toBe(2)
  })
})

// The Claude desktop app opens a session with session.start (isInteractive false, surface null), then session.attach (surface desktop).
// DS1  a desktop session gets no pr_watch and no 5-minute check, though /watch says "Watching"
// DS2  a reconnect attach arms a second timer (two checks per tick) or registers pr_watch again
// DS3  a reload in a desktop session (non-interactive start, desktop in the roster) has no watcher
// DS4  a -p run or a mobile client gets a watcher
// DS5  an attach under a kill switch uses up the once-per-copy flag
const desktopStart = ($: Engine) => $.session.start({ cwd: 'C:/r', surface: null, isInteractive: false } as never)
const attach = ($: Engine, surface = 'desktop') => $.session.attach({ surface, clientId: `${surface}:default` } as never)
const watched = (w: ReturnType<typeof world>) => w.seen.tools.filter(name => name === 'pr_watch').length
/** The status checks one tick makes for the one seeded PR: the count of live watcher timers. */
const ticks = async (w: ReturnType<typeof world>) => {
  const before = w.seen.status.length
  await w.clock.advance(TICK)
  return w.seen.status.length - before
}
const onePr = (opts: Opts = {}): Opts => ({ store: seed([{ pr: 7 }]), script: { 7: [status(7)] }, ...opts })

describe('pr-loop desktop session', () => {
  test('DS1 a desktop attach registers pr_watch and one check runs per tick', async ($, on) => {
    const w = world(on, onePr())
    await desktopStart($)
    await attach($)
    expect(watched(w)).toBe(1)
    expect(await ticks(w)).toBe(1)
  })

  test('DS1b /watch in a desktop session adds the PR and the watcher checks it', async ($, on) => {
    const w = world(on, { script: { 12: [status(12)] } })
    await desktopStart($)
    await attach($)
    expect((await run($, 'watch', '12')).text).toContain('Watching #12')
    expect(await ticks(w)).toBe(1)
  })

  test('DS2 a second attach keeps one timer and one registration', async ($, on) => {
    const w = world(on, onePr())
    await desktopStart($)
    await attach($)
    await attach($)
    expect(watched(w)).toBe(1)
    expect(await ticks(w)).toBe(1)
  })

  test('DS3 a reload in a desktop session registers pr_watch and arms the watcher', async ($, on) => {
    const w = world(on, onePr({ surfaces: ['desktop'] }))
    await desktopStart($)
    expect(watched(w)).toBe(1)
    expect(await ticks(w)).toBe(1)
  })

  test('DS3b a later start of the same copy keeps one timer', async ($, on) => {
    const w = world(on, onePr())
    await start($)
    await start($)
    expect(await ticks(w)).toBe(1)
  })

  test('DS4 a -p start and a mobile attach get no watcher', async ($, on) => {
    const w = world(on, onePr({ surfaces: ['mobile'] }))
    await desktopStart($)
    await attach($, 'mobile')
    expect(watched(w)).toBe(0)
    expect(await ticks(w)).toBe(0)
  })

  test('DS6 an attach while the non-interactive start still reads the roster keeps its watcher', async ($, on) => {
    const w = world(on, onePr({ lateRoster: 1 }))
    const starting = desktopStart($)
    // Let the start reach pr-loop's roster read before the desktop attaches.
    await w.clock.advance(1)
    // The engine holds an attached client in the roster, so every later read sees it.
    w.roster.push('desktop')
    await attach($)
    w.release()
    await starting
    expect(await ticks(w)).toBe(1)
  })

  test('DS7 with the checkpoint off, an attach during its start keeps the watcher', async ($, on) => {
    const w = world(on, onePr({ lateRoster: 2, env: { CCV3_PR_CHECKPOINT_OFF: '1' } }))
    const starting = desktopStart($)
    // Let the start reach pr-checkpoint's roster read before the desktop attaches.
    await w.clock.advance(1)
    w.roster.push('desktop')
    await attach($)
    w.release()
    await starting
    expect(await ticks(w)).toBe(1)
  })

  test('DS5 an attach under CCV3_MODS_OFF=1 does nothing', async ($, on) => {
    const w = world(on, onePr({ env: { CCV3_MODS_OFF: '1' } }))
    await desktopStart($)
    await attach($)
    expect(watched(w)).toBe(0)
    expect(await ticks(w)).toBe(0)
  })
})

// T-loop: the boot of one pr-loop copy as a state x event table (check C5). Probe: status checks in the next tick.
type LoopEvent = ($: Engine, w: ReturnType<typeof world>) => Promise<unknown>
const LOOP_EVENTS: Record<string, LoopEvent> = {
  'start-i': $ => start($),
  'start-nd': ($, w) => {
    w.roster.push('desktop')
    return desktopStart($)
  },
  'start-n': ($, w) => {
    w.roster.length = 0
    return desktopStart($)
  },
  'attach-d': $ => attach($),
  'attach-o': $ => attach($, 'mobile'),
}
const LOOP_STATES: Record<string, LoopEvent> = {
  fresh: $ => desktopStart($),
  booted: async $ => {
    await desktopStart($)
    await attach($)
  },
  terminal: $ => start($),
}
const loopCell = (state: string, event: string, want: number, expectText: string): Cell & { want: number } => ({ state, event, want, expect: expectText, run: true })
const LOOP_CELLS = [
  loopCell('fresh', 'start-i', 1, 'an interactive start arms one timer'),
  loopCell('fresh', 'start-nd', 1, 'a reload with the desktop in the roster arms one timer'),
  loopCell('fresh', 'start-n', 0, 'a -p start arms nothing'),
  loopCell('fresh', 'attach-d', 1, 'the desktop attach arms one timer'),
  loopCell('fresh', 'attach-o', 0, 'a mobile attach arms nothing'),
  loopCell('booted', 'start-i', 1, 'a later start re-arms and keeps one timer'),
  loopCell('booted', 'start-nd', 1, 'a reload start re-arms and keeps one timer'),
  loopCell('booted', 'start-n', 0, 'the mode turns headless: the timer stays quiet'),
  loopCell('booted', 'attach-d', 1, 'a reconnect attach adds no timer'),
  loopCell('booted', 'attach-o', 1, 'a mobile attach changes nothing'),
  loopCell('terminal', 'start-i', 1, 'a later start keeps one timer'),
  loopCell('terminal', 'start-nd', 1, 'a reload start keeps one timer'),
  loopCell('terminal', 'start-n', 0, 'the mode turns headless: the timer stays quiet'),
  loopCell('terminal', 'attach-d', 1, 'a desktop attach to a terminal session adds no timer'),
  loopCell('terminal', 'attach-o', 1, 'a mobile attach changes nothing'),
]

describe('pr-loop boot table', () => {
  test('T-loop is complete', () => {
    const kinds = {
      duplicate: ['attach-d'],
      'second-entry': ['start-i', 'start-nd'],
      'retained-flag': ['attach-d', 'start-i'],
      'stale-read': { na: 'the boot reads the watch list once, as before' },
      'timer-overlap': ['start-i', 'attach-d'],
    }
    expect(tableProblems({ states: Object.keys(LOOP_STATES), events: Object.keys(LOOP_EVENTS), cells: LOOP_CELLS, kinds })).toEqual([])
  })

  for (const cell of LOOP_CELLS) {
    test(`T-loop ${cell.state} + ${cell.event}: ${cell.expect}`, async ($, on) => {
      const w = world(on, onePr())
      await LOOP_STATES[cell.state]!($, w)
      await LOOP_EVENTS[cell.event]!($, w)
      expect(await ticks(w)).toBe(cell.want)
    })
  }
})

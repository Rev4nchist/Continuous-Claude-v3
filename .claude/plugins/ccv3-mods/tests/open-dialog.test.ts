import { describe, expect, mock, test } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'
import type { Engine } from 'claude-code/testing'

// Card team-duty-states (12-25): a question that Dave has not answered must show in the state file while it is open, because the app reads only that file.
// In the morning of 12-25 a dialog was open from 06:56 to 07:43 and the app showed nothing. Each row names the failure it catches.
// OD1  the file is written only after the answer: an open dialog is not in it
// OD2  the file still says "open" after the dialog closed with no tap (Dave dismissed it), until the next turn end
// OD3  a dialog that stays open longer than 10 minutes drops out: the app trusts a file for 10 minutes (apps/agentic-os/src/lib/open-question.ts, OPEN_QUESTION_FRESH_MS)
// OD4  the pulse writes every 5 seconds, or goes on after the dialog closed
// OD5  another tool writes the file at its start: one file write per tool call
// OD6  the question text or an option reaches the file
// OD7  a run with no person and no brief, a subagent's dialog or the kill switch leaves a file
// OD8  a file write that fails stops the dialog

const FILE = 'C:/home/.claude/state/agentic-os/test-session.json'
const APP_FRESH_MS = 10 * 60_000
const NOW = 1_800_000_000_000

type Snap = { at: number; chip: string; step: { tool: string; questions?: number; label: string } | null }

const world = (on: On, o: { env?: Record<string, string>; writeFails?: boolean; dismiss?: boolean } = {}) => {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { USERPROFILE: 'C:/home', ...o.env })
  const writes: string[] = []
  const host = { answer: () => undefined as void, opened: 0 }
  on('ui.render', ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('fs.exists', () => ({ value: false }))
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_$, e) => {
    if (e.path.replace(/\\/g, '/') !== FILE) return { value: undefined }
    if (o.writeFails === true) throw new Error('disk full')
    writes.push(e.text)
    return { value: undefined }
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.id', () => ({ value: 'test-session' }))
  on('agent.list', () => ({ value: [] as never }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('tool.register', (_$, e) => ({ value: { tool: `mcp__ccv3-mods__${e.name}` } }))
  on('tool.call', { tool: 'AskUserQuestion' } as never, (async (_$: unknown, e: { questions: unknown[] }) => {
    host.opened += 1
    await new Promise<void>(resolve => { host.answer = resolve })
    return o.dismiss === true ? { deny: 'dismissed' } : { result: { questions: e.questions, answers: { 'Which secret plan?': 'Alpha' } } }
  }) as never)
  on('tool.call', { tool: 'Bash' } as never, (async () => ({ result: { stdout: '' } })) as never)
  const last = (): Snap | null => (writes.length === 0 ? null : (JSON.parse(writes.at(-1) as string) as Snap))
  return { clock, writes, host, last }
}

const start = ($: Engine, isInteractive = true) => $.session.start({ cwd: 'C:/r', surface: isInteractive ? 'terminal' : null, isInteractive } as never)
const QUESTION = { question: 'Which secret plan?', header: 'Pick', options: [{ label: 'Alpha', description: 'first' }, { label: 'Beta', description: 'second' }], multiSelect: false }

/** Opens a dialog in a running turn and waits until it is on the screen. The call itself comes back as `pending`: it ends with the answer. */
const open = async ($: Engine, w: ReturnType<typeof world>, extra: Record<string, unknown> = {}): Promise<{ pending: Promise<unknown> }> => {
  await $.turn.start({ turnId: 't1' } as never)
  w.writes.length = 0
  const pending = $.tool.call({ tool: 'AskUserQuestion', questions: [QUESTION], ...extra } as never) as Promise<unknown>
  await w.clock.settle()
  expect(w.host.opened).toBe(1)
  return { pending }
}

describe('an open question is in the state file', () => {
  test('OD1 OD6 the file names the open dialog before the answer, with no word of the question', async ($, on) => {
    const w = world(on)
    await start($)
    const { pending } = await open($, w)
    expect(w.last()?.step).toMatchObject({ tool: 'AskUserQuestion', questions: 1, label: '' })
    expect(w.last()?.chip).toBe('waiting-on-dave')
    for (const word of ['secret', 'Pick', 'Alpha', 'Beta']) expect(w.writes.join('\n')).not.toContain(word)
    w.host.answer()
    await pending
  })

  for (const dismiss of [false, true]) {
    test(`OD2 a dialog that ${dismiss ? 'Dave dismissed' : 'got a tap'} is out of the file at once`, async ($, on) => {
      const w = world(on, { dismiss })
      await start($)
      const { pending } = await open($, w)
      expect(w.last()?.step?.tool).toBe('AskUserQuestion')
      w.host.answer()
      await pending
      expect(w.last()?.step).toBeNull()
      expect(w.last()?.chip).toBe('working')
    })
  }

  test('OD3 OD4 a dialog open for 46 minutes: the file is never older than the limit of the app, with few writes, and none after the close', async ($, on) => {
    const w = world(on)
    await start($)
    const { pending } = await open($, w)
    for (let minute = 1; minute <= 46; minute++) {
      await w.clock.advance(60_000)
      const age = NOW + minute * 60_000 - (w.last()?.at ?? 0)
      expect({ minute, isFresh: age < APP_FRESH_MS, tool: w.last()?.step?.tool }).toEqual({ minute, isFresh: true, tool: 'AskUserQuestion' })
    }
    expect(w.writes.length).toBeLessThanOrEqual(16)
    w.host.answer()
    await pending
    const closed = w.writes.length
    await w.clock.advance(20 * 60_000)
    expect(w.writes.length).toBe(closed)
  })

  test('OD5 another tool writes no file at its start or its end', async ($, on) => {
    const w = world(on)
    await start($)
    await $.turn.start({ turnId: 't1' } as never)
    w.writes.length = 0
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    expect(w.writes).toEqual([])
  })

  test('OD7 a headless run with no brief writes no file', async ($, on) => {
    const w = world(on)
    await start($, false)
    const { pending } = await open($, w)
    w.host.answer()
    await pending
    expect(w.writes).toEqual([])
  })

  test('OD7 a dialog of a subagent writes no file', async ($, on) => {
    const w = world(on)
    await start($)
    const { pending } = await open($, w, { agentId: 'sub-1' })
    w.host.answer()
    await pending
    expect(w.writes).toEqual([])
  })

  test('OD7 the kill switch: no file', async ($, on) => {
    const w = world(on, { env: { CCV3_MODS_OFF: '1' } })
    await start($)
    const { pending } = await open($, w)
    w.host.answer()
    await pending
    expect(w.writes).toEqual([])
  })

  test('OD8 a file write that fails: the dialog still opens once and its answer comes back', async ($, on) => {
    const w = world(on, { writeFails: true })
    await start($)
    const { pending } = await open($, w)
    w.host.answer()
    const ran = (await pending) as { result?: { answers?: Record<string, string> } }
    expect(ran.result?.answers).toEqual({ 'Which secret plan?': 'Alpha' })
    expect(w.host.opened).toBe(1)
  })
})

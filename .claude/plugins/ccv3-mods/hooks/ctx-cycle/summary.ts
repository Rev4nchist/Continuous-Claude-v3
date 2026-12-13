// The engine side of the work summary (Dave, 12-12): read the facts this session already holds, with a time limit, and keep a snapshot at each compact.
// The pure parts (lines, mark, diff, question text) are in model.ts. Nothing here calls a model, a paid API or the network.
// Every read can fail or hang: the caller gets an empty list and the question shows today's text.
import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { FileTouch, OsBrief } from '../../types'
import { changedSince, markOf, promptsSince, summaryLabel, summaryLines, usableMark, type Mark } from './model'

// The same atoms the Touched Files and Agentic OS mods write (same plugin and key); this module only reads them.
const filesAtom = atom({ plugin: 'ccv3-mods', key: 'files' } as const, [] as FileTouch[])
const briefAtom = atom({ plugin: 'ccv3-mods', key: 'brief' } as const, null as OsBrief | null)

/** How long the question waits for the facts. A slow read must not hold the question or lose a late tap. */
export const SUMMARY_WAIT_MS = 400

export const markKey = (sessionId: string): string => `ctx-cycle:mark:${sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)}`

const hhmm = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)

/** Run `fn`, but give `fallback` after `ms`, or when `fn` throws. A timer that fires late does nothing. */
export function within<T>($: EngineInterface, ms: number, fn: () => Promise<T>, fallback: T): Promise<T> {
  return new Promise<T>(resolve => {
    let done = false
    const finish = (v: T): void => {
      if (done) return
      done = true
      resolve(v)
    }
    $.clock.after(ms, () => finish(fallback))
    fn().then(finish, () => finish(fallback))
  })
}

async function filesOff($: EngineInterface): Promise<boolean> {
  return (await $.env.get('CCV3_MODS_OFF')) === '1' || (await $.env.get('CCV3_MOD_FILES_OFF')) === '1'
}

/** The prompt count of this session, or null. session.turns is newer than the repo's copy of the types, so the call is cast at its own call site. */
async function turnsOf($: EngineInterface): Promise<number | null> {
  try {
    const n = await ($ as unknown as { session: { turns: () => Promise<number> } }).session.turns()
    return typeof n === 'number' && Number.isFinite(n) ? n : null
  } catch {
    return null
  }
}

async function readMark($: EngineInterface, sessionId: string): Promise<Mark | null> {
  try {
    const v = await $.store.get(markKey(sessionId))
    return v !== null && typeof v === 'object' ? (v as Mark) : null
  } catch {
    return null
  }
}

async function goalOf($: EngineInterface): Promise<string | null> {
  try {
    const b = await read($, briefAtom)
    return typeof b?.goal === 'string' ? b.goal : null
  } catch {
    return null
  }
}

/** Up to two commit subjects made since the mark, from the session folder's own branch. Only with a mark: with no boundary no commit is claimed. */
async function commitSubjects($: EngineInterface, sinceMs: number): Promise<string[]> {
  try {
    const cwd = await $.session.cwd()
    const run = await $.process.run(['git', '-C', cwd, 'log', '-n', '2', '--no-merges', '--format=%s', `--since=${Math.floor(sinceMs / 1000)}`], { timeoutMs: SUMMARY_WAIT_MS })
    return run.exitCode === 0 ? run.stdout.split(/\r?\n/).filter(s => s.trim() !== '') : []
  } catch {
    return []
  }
}

async function startedAtOf($: EngineInterface): Promise<number | null> {
  try {
    const s = (await $.session.usage()).startedAt
    return typeof s === 'number' && s > 0 ? s : null
  } catch {
    return null
  }
}

/** The summary lines now, against the saved mark. A fact that cannot be read adds no line. */
async function buildLines($: EngineInterface, sessionId: string): Promise<string[]> {
  const startedAt = await startedAtOf($)
  const mark = usableMark(await readMark($, sessionId), { startedAt })
  const rows = (await filesOff($)) ? null : await read($, filesAtom)
  const changed = rows === null ? null : changedSince(mark, rows)
  const commits = mark === null ? [] : await commitSubjects($, mark.at)
  return summaryLines({
    label: summaryLabel({ markAt: mark?.at ?? null, startedAt }, hhmm),
    prompts: promptsSince(mark, await turnsOf($)),
    changed,
    goal: await goalOf($),
    commits,
  })
}

/** One transcript line. ui.log is newer than the repo's copy of the types, so the call is cast at its own call site. */
export function logLine($: EngineInterface, text: string): void {
  ;($ as unknown as { ui: { log: (t: string) => void } }).ui.log(text)
}

/** The lines for the question or the transcript, within SUMMARY_WAIT_MS. Empty when anything fails or is slow. */
export function summaryWithin($: EngineInterface, sessionId: string): Promise<string[]> {
  return within($, SUMMARY_WAIT_MS, () => buildLines($, sessionId), [] as string[])
}

/** Keep a snapshot at a compact: the next question counts from here. May throw: the caller keeps it in its own try. */
export async function saveMark($: EngineInterface, sessionId: string, trigger: string, at: number): Promise<void> {
  const rows = (await filesOff($)) ? [] : await read($, filesAtom)
  const turns = await turnsOf($)
  await $.store.set(markKey(sessionId), markOf({ at, trigger, turns: turns ?? -1, files: rows }))
}

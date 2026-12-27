import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { KeeperRecord, OsLane, OsPlan, OsTask, PrWatch } from '../../types'
import { logLine, saveMark, summaryWithin, within } from '../ctx-cycle/summary'
import { keeperFacts } from './facts'
import { addRecord, compactBlock, keeperResultLine, markerKept, openCounts, sayResult } from './model'

// Compact keeper (M4). A compaction asks the summarizer to keep this session's plan, open tasks, lane and
// watched PRs, a fixed keep-list (decisions, paths, the failing test, the handoff, what was run), the facts
// (git branch, session label, this session's newest handoff), and to copy one marker line. It acts on the person's /compact, on the engine's own
// compact and on trigger plugin (today only ctx-cycle makes one): this mod never compacts by itself.
// The atoms are the Agentic OS ones (declared there under the same keys); this module only reads them, except `compactions`:
// after the compaction it records whether the summary (the first message of the result) kept the marker, and shows the person one toast with
// the answer. The record and the toast are observers.

const tasks = atom({ plugin: 'ccv3-mods', key: 'tasks' } as const, [] as OsTask[])
const plan = atom({ plugin: 'ccv3-mods', key: 'plan' } as const, null as OsPlan | null)
const lanes = atom({ plugin: 'ccv3-mods', key: 'lanes' } as const, null as OsLane[] | null)
const prs = atom({ plugin: 'ccv3-mods', key: 'prs' } as const, [] as PrWatch[])
/** The keeper's record of manual compactions, newest last (the /os Session tab and Overview read it). */
/** The session name; the Agentic OS mod writes it (same key), this module only reads it. */
const sessionName = atom({ plugin: 'ccv3-mods', key: 'sessionName' } as const, null as string | null)
const compactions = atom({ plugin: 'ccv3-mods', key: 'compactions' } as const, [] as KeeperRecord[])

/** CCV3_MODS_OFF=1 turns every mod off; CCV3_MOD_KEEPER_OFF=1 this one. */
const isOff = async ($: EngineInterface): Promise<boolean> =>
  (await $.env.get('CCV3_MODS_OFF')) === '1' || (await $.env.get('CCV3_MOD_KEEPER_OFF')) === '1'

export const compactKeeper = (on: On) => {
  // `plugin` too: the ctx-cycle mod compacts with that trigger after Dave taps Yes on the Ctx handoff question (card ctx-auto-cycle).
  // `auto` too: the engine's own compact is the safety net, also inside a turn (card ctx-cycle-repair).
  on('session.compact', { trigger: ['manual', 'auto', 'plugin'] }, async ($, e, next) => {
    // A subagent compacts its own transcript: this session's plan does not belong in it.
    if (e.agentId !== undefined || (await isOff($))) return next(e)
    const view = { plan: await read($, plan), tasks: await read($, tasks), lanes: await read($, lanes), prs: await read($, prs) }
    const sessionId = await $.session.id()
    // A fact that cannot be read is null: it never stops the compaction.
    const name = await read($, sessionName).catch(() => null)
    const sources = {
      cwd: () => $.session.cwd(),
      root: () => $.session.root(),
      read: (path: string) => $.fs.read(path),
      list: (path: string) => $.fs.list(path),
    }
    const facts = await keeperFacts(sources, sessionId, name).catch(() => undefined)
    const block = compactBlock({ ...view, ...(facts === undefined ? {} : { facts }) }, sessionId)
    // The person's own text after /compact stays first.
    const result = await next({ ...e, instructions: [e.instructions, block].filter(Boolean).join('\n\n') })
    // The record has its own try/catch: a throw reaching the .catch below would call next a second time, a second compaction.
    if (!('skip' in result)) {
      try {
        const { open, total } = openCounts(view.tasks)
        // Only the summary (the first message) counts: a kept message may hold an earlier summary's marker.
        const kept = markerKept(result.messages.slice(0, 1).map(one => one.text), sessionId, open, total)
        // The person sees one line before the record is written, so a failed record does not hide it. A toast leaves the transcript and the model alone.
        sayResult(line => $.ui.toast(line, { timeoutMs: 15_000 }), keeperResultLine(kept, open, total))
        const at = await $.clock.now()
        await update($, compactions, list => addRecord(list, { at, sessionId, open, total, kept }))
      } catch {
        // The record is lost; the compaction stands.
      }
      // Dave, 12-12: the work summary. A manual compaction prints what was done before it (one transcript line); every manual or plugin compaction
      // saves a snapshot, so the Ctx handoff question counts from here. Its own try and a time limit: a throw reaching the .catch below would compact twice.
      try {
        await within($, 1500, async () => {
          if (e.trigger === 'manual' || e.trigger === 'auto') {
            const lines = await summaryWithin($, sessionId)
            if (lines.length > 0) logLine($, `Work before this compact:\n${lines.join('\n')}`)
          }
          await saveMark($, sessionId, e.trigger, await $.clock.now())
        }, undefined)
      } catch {
        // No summary line and no snapshot; the compaction stands.
      }
    }
    return result
    // A hook that throws passes the compaction on unchanged (the .catch).
  }).catch(($, e, next) => next(e))
}

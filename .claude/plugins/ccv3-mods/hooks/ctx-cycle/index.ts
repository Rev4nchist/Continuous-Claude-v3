// ctx-cycle: card ctx-auto-cycle (plan v2: .claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md). One tap at 40 percent of the window runs the whole cycle in this session.
// Stage 1 (this file so far): the ask, the tap, the record, and the handoff text. The later stages (handoff check, compact, resume) follow in the same file.
// The record is the source of truth: $.store with a compare-and-set on every phase change, so a copy that a hot reload leaves behind cannot move a phase twice (probe P7).
// Pure parts and every constant are in model.ts. A plugin cannot import outside its folder, so the ask rule there is a copy of the Stop rule (test D1).
// Kill switches: CCV3_MODS_OFF=1 turns every mod off, CCV3_MOD_CTX_CYCLE_OFF=1 this one, CCV3_MOD_CTX_AUTO_OFF=1 only the cycle that starts with no answer.
import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { OsTurn } from '../../types'
import { answersAsks, isModSubmission } from '../agentic-os/brief'
import { summaryWithin } from './summary'
import {
  DEADLINE_MS,
  GUARD_RUN_TIMEOUT_MS,
  HANDOFF_MARK,
  HELPERS_RUNNING,
  RESUME_MARK,
  STALE_MS,
  afterCompact,
  afterDaveTyped,
  afterDone,
  afterFailed,
  afterLateNotNow,
  afterNoAnswer,
  afterTimeout,
  askQuestion,
  beginCycle,
  canRearm,
  canStopAuto,
  clearDefer,
  compactReason,
  decide,
  deferStep,
  failedRecord,
  guardReason,
  handoffEnd,
  ownCompactMark,
  readOwnCompact,
  RESUME_COMMAND,
  handoffText,
  helpersIn,
  isStale,
  migrateRecord,
  onDeadline,
  recover,
  resumeText,
  retryText,
  staleReason,
  verifyHandoff,
  windowOf,
  type ActivePhase,
  type AskLevel,
  type CycleRecord,
  type HandoffCheck,
  type ListedTask,
} from './model'

const YES = 'Yes, run the cycle (Recommended)'
const CONSENT = 'Dave tapped "Yes, run the cycle" on the Ctx handoff question'
const NOT_NOW = 'Not now'
/** An answer in words that is not the Yes: the tap on Not now, or his own words typed under Other. Both are a no to this level. */
const isNo = (answer: unknown): boolean => typeof answer === 'string' && answer !== '' && answer !== YES
const HEADER = 'Ctx handoff'

const keyOf = (sessionId: string): string => `ctx-cycle:${sessionId}`
const safeName = (sessionId: string): string => sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

const isOff = async ($: EngineInterface): Promise<boolean> =>
  (await $.env.get('CCV3_MODS_OFF')) === '1' || (await $.env.get('CCV3_MOD_CTX_CYCLE_OFF')) === '1'

const isAutoOff = async ($: EngineInterface): Promise<boolean> => (await $.env.get('CCV3_MOD_CTX_AUTO_OFF')) === '1'

// The engine (2.1.341 and later) has these calls. The repo's copy of the types (validate-mods) is older, so each call is cast at its own call site:
// the plugin validator needs $.noun.event(...) spelled out, and the cast leaves exactly that in the compiled code.
type VersionedStore = {
  get: (key: string, o: { isVersioned: true }) => Promise<{ value: unknown; version: number }>
  set: (key: string, value: unknown, o: { ifVersion: number }) => Promise<{ isSet: boolean; version: number }>
}
const versionedGet = ($: EngineInterface, key: string) => ($ as unknown as { store: VersionedStore }).store.get(key, { isVersioned: true })
const versionedSet = ($: EngineInterface, key: string, value: unknown, version: number) => ($ as unknown as { store: VersionedStore }).store.set(key, value, { ifVersion: version })
const sessionInfo = ($: EngineInterface): Promise<{ state?: { status?: string } }> =>
  ($ as unknown as { session: { info: () => Promise<{ state?: { status?: string } }> } }).session.info()
/** `consent` stands for an act of the person at this machine (the tap). A cycle that starts by itself has none, so it claims none: its text runs in a turn of its own. */
const submitText = ($: EngineInterface, text: string, auto: boolean): Promise<unknown> =>
  ($ as unknown as { prompt: { submit: (a: { text: string; consent?: string }) => Promise<unknown> } }).prompt.submit(auto ? { text } : { text, consent: CONSENT })

const homeOf = async ($: EngineInterface): Promise<string> => ((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '').replace(/\\/g, '/')

const fresh = (sessionId: string, now: number, loadToken: string): CycleRecord => ({ v: 2, sessionId, lane: null, phase: 'idle', level: 0, phaseAt: now, loadToken })

type Loaded = { rec: CycleRecord | null; version: number }

const load = async ($: EngineInterface, sessionId: string): Promise<Loaded> => {
  const row = await versionedGet($, keyOf(sessionId))
  // A state file of before run 2 holds level 50 or 70: the load maps it to 40 or 60 (model.ts migrateRecord).
  const rec = (row.value ?? null) as CycleRecord | null
  return { rec: rec === null ? null : migrateRecord(rec), version: row.version }
}

const refOf = (rec: CycleRecord): string | undefined => rec.handoff?.notionUrl ?? rec.handoff?.path

/** Compare-and-set. The new version, or null when another copy wrote first (the caller then stops and does nothing else). */
const save = async ($: EngineInterface, rec: CycleRecord, version: number): Promise<number | null> => {
  const r = await versionedSet($, keyOf(rec.sessionId), rec, version)
  if (!r.isSet) return null
  // A mirror for the hooks that run as separate processes (the wait nudge reads the phase). Best effort: the store stays the truth.
  try {
    const home = await homeOf($)
    if (home !== '') await $.fs.write(`${home}/.claude/state/ctx-cycle/${safeName(rec.sessionId)}.json`, JSON.stringify({ sessionId: rec.sessionId, phase: rec.phase, phaseAt: rec.phaseAt, ref: refOf(rec), token: rec.resumeToken }))
  } catch {
    // The mirror is lost; the cycle stands.
  }
  return r.version
}

// 200 lines lost the cause of 3 typed compacts (count of 12-27).
const OUTCOME_LOG_LINES = 2000

type OutcomeFacts = { surfaces?: readonly string[]; status?: string; phase?: ActivePhase }

type Outcome = 'deferred' | 'asked' | 'yes' | 'not-now' | 'no-answer' | 'auto' | 'throw' | 'compact-rejected' | 'deadline' | 'failed'

/** When this copy of the mod loaded. A copy that keeps running after a change shows by this time (12-27: 16 typed compacts came from copies of 12-22). */
const LOADED = new Date().toISOString()

const readVersion = async ($: EngineInterface): Promise<string> => {
  try {
    const manifest = JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))) as { version?: unknown }
    return String(manifest.version ?? 'unknown')
  } catch {
    return 'unknown'
  }
}

/** Read once for each copy: a copy that keeps running after a change must not log the new version. */
let version: Promise<string> | undefined
const modVersion = ($: EngineInterface): Promise<string> => (version ??= readVersion($))

/**
 * One line per step of an ask in ~/.claude/state/ctx-cycle/<session id>.log.jsonl, the newest 2000 kept (findings of 12-15: two misses could not be
 * explained because nothing recorded why no question came). Fixed words and numbers only: no question text, no session id in a line. A deferral line carries its reason (model.ts guardReason: fixed words, cleaned, capped).
 * The fs API has no append, so two copies that write at one moment can lose a line: accepted. A failed write never touches the cycle.
 * A refused compact also carries what the session said at that moment, and a deadline the phase it ended (`facts`: fixed words).
 */
const logOutcome = async ($: EngineInterface, sessionId: string, outcome: Outcome, level: number, pct: number | null, at: number, reason?: string, facts?: OutcomeFacts): Promise<void> => {
  try {
    const home = await homeOf($)
    if (home === '') return
    const path = `${home}/.claude/state/ctx-cycle/${safeName(sessionId)}.log.jsonl`
    const old = await $.fs.read(path).then(t => (typeof t === 'string' ? t : ''), () => '')
    const kept = old.split('\n').filter(l => l.trim() !== '').slice(-(OUTCOME_LOG_LINES - 1))
    const row = { at, outcome, level, ...(pct === null ? {} : { pct: Math.round(pct * 10) / 10 }), ...(reason === undefined ? {} : { reason }), ...facts, version: await modVersion($), loaded: LOADED }
    await $.fs.write(path, `${[...kept, JSON.stringify(row)].join('\n')}\n`)
  } catch {
    // Diagnostics only.
  }
}

/** The clock, or a default when the call throws (the reason of a failed guard run must never hide behind a clock fault). */
const clockOr = async ($: EngineInterface, fallback: number): Promise<number> => {
  try {
    return await $.clock.now()
  } catch {
    return fallback
  }
}

/**
 * The guard CLI: a reject, a non-zero exit, a timeout, a missing script or unparsable output all mean deferred (fail closed).
 * Returns why it deferred, or null when it cleared. The reason is a fixed word or the guard's own reason (model.ts guardReason), never raw output.
 */
const runGuard = async ($: EngineInterface, sessionId: string): Promise<string | null> => {
  const started = await clockOr($, 0)
  try {
    const home = await homeOf($)
    // The variable may name a copy of the guard (the proof runs the branch copy), never another script.
    const named = (await $.env.get('CCV3_CTX_CYCLE_GUARD')) ?? ''
    const script = /(^|[\\/])ctx-cycle-guard\.mjs$/.test(named) ? named : `${home}/.claude/hooks/dist/ctx-cycle-guard.mjs`
    const cwd = await $.session.cwd()
    // The guard reads the lane board for up to 10 s (ctx-cycle-guard.ts): this limit stays well above it, so the guard names its own timeout.
    const run = await $.process.run(['node', script, '--session', sessionId, '--cwd', cwd, '--home', home], { timeoutMs: GUARD_RUN_TIMEOUT_MS })
    return guardReason({ exitCode: run.exitCode, stdout: run.stdout })
  } catch {
    // The engine rejects a run that is still going at the limit, with no flag: a reject after the whole limit has passed is a timeout.
    const waited = (await clockOr($, started)) - started
    return guardReason(waited >= GUARD_RUN_TIMEOUT_MS - 1000 ? { timedOut: true } : null)
  }
}

// The atoms that hooks/agentic-os writes (same plugin and key); this module only reads them.
const bgTasksAtom = atom({ plugin: 'ccv3-mods', key: 'bgTasks' } as const, [] as ListedTask[])
const turnAtom = atom({ plugin: 'ccv3-mods', key: 'turn' } as const, null as OsTurn | null)

/** The background tasks of this session, as the last Stop listed them. Null when the list cannot be read. */
const listedTasks = async ($: EngineInterface): Promise<readonly ListedTask[] | null> => {
  try {
    return await read($, bgTasksAtom)
  } catch {
    return null
  }
}

/** True while a workflow or an agent of this session works. Null when the list cannot be read: the question then comes as before, and nothing starts by itself. */
const helpersRun = async ($: EngineInterface): Promise<boolean | null> => {
  const tasks = await listedTasks($)
  return tasks === null ? null : helpersIn(tasks)
}

/** How many of our own questions are on screen in this copy. */
let openAsks = 0

/**
 * True when nothing works in this window. The engine says `waiting` while a prompt waits on the person, and our own open question is such a prompt: then the window
 * is free when no turn runs (a question of the model is always inside one) and no helper works. A state that cannot be read is not free.
 */
const isFree = async ($: EngineInterface, status: string | undefined): Promise<boolean> => {
  if (status === 'idle') return true
  if (status !== 'waiting' || openAsks === 0) return false
  try {
    return (await read($, turnAtom)) === null && (await helpersRun($)) === false
  } catch {
    return false
  }
}
const isWindowFree = async ($: EngineInterface): Promise<boolean> => isFree($, (await sessionInfo($)).state?.status)

const hhmm = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)

/** The cycle ends in failed and Dave is told once (toast and transcript line). The old Stop-gate ask is gone, so nothing else asks. True when this copy ended it. */
const failCycle = async ($: EngineInterface, loaded: Loaded, reason: string, now: number, row: { outcome: Outcome; facts?: OutcomeFacts } = { outcome: 'failed' }): Promise<boolean> => {
  // A lost compare-and-set means another copy moved the record: it owns the ending, so this one clears and says nothing.
  if (loaded.rec !== null && (await save($, failedRecord(loaded.rec, now, reason), loaded.version)) === null) return false
  if (loaded.rec !== null) await logOutcome($, loaded.rec.sessionId, row.outcome, loaded.rec.level, null, now, compactReason(reason), row.facts)
  await tellStopped($, reason)
  return true
}

const tellStopped = ($: EngineInterface, reason: string): Promise<void> => tellDave($, `Ctx cycle stopped: ${reason}. If your lane note says WAITS ON: auto /compact, rewrite it.`)

/** ui.log is newer than the repo's copy of the types, so the call is typed loosely. A line that cannot be written (an engine without ui.log) stops nothing. */
const transcriptLine = ($: EngineInterface, text: string): void => {
  try {
    ;($ as unknown as { ui: { log: (t: string) => void } }).ui.log(text)
  } catch {
    // No line.
  }
}

/** A failed cycle shows twice: a toast for the moment and a transcript line that stays (live run 1: Dave saw nothing for 15 minutes). */
const tellDave = async ($: EngineInterface, text: string): Promise<void> => {
  transcriptLine($, text)
  await $.ui.toast(text, { timeoutMs: 15_000 })
}

/**
 * One line after each compact, so Dave sees that one ran and who ran it (12-27: a typed compact 9 minutes after the mod's own). No size: right after a
 * compact the count is still the old one.
 */
const sayCompacted = ($: EngineInterface, who: string, at: number): void => transcriptLine($, `Compacted at ${hhmm(at)} by ${who}.`)

/** A compact the session.compact event reports. The mod's own one is told by runCompact: the event of the mod's own call may not reach its own hook. */
const sayOutsideCompact = async ($: EngineInterface, trigger: string, byCommand: boolean): Promise<void> => {
  // The mod's own compact is told by runCompact: its direct call raises plugin, its command route is byCommand.
  if (byCommand || (trigger === 'plugin' && (await load($, await $.session.id())).rec?.phase === 'compacting')) return
  sayCompacted($, trigger === 'auto' ? 'the engine' : trigger === 'manual' ? 'you' : 'a plugin', await $.clock.now())
}

// ---- stage 2: the handoff file fact and the deadlines ----

type Found = { path: string; text: string; mtimeMs: number }

const SAFE_NAME = /^[A-Za-z0-9_.-]+$/
const SAFE_FILE = /^[A-Za-z0-9_.-]+\.yaml$/

const slashed = (p: string): string => p.replace(/\\/g, '/').replace(/\/$/, '')

/**
 * The handoff roots to search, in order: the git top level of the session folder (a Set-Location into a subfolder, seat cycle 12-12 23:58),
 * the session root, the session folder itself, then the main checkout, the folder that holds the shared `.git` (a worktree session wrote its
 * file there, 12-20 18:37). Each holds thoughts/shared/handoffs. No duplicates; a folder that cannot be read is skipped.
 */
const handoffRoots = async ($: EngineInterface): Promise<string[]> => {
  const out: string[] = []
  const add = (p: string | null): void => {
    const q = p === null ? '' : slashed(p.trim())
    if (q !== '' && !out.some(o => o.toLowerCase() === q.toLowerCase())) out.push(q)
  }
  let cwd = ''
  try {
    cwd = slashed(await $.session.cwd())
  } catch {
    // No session folder: the other roots may still answer.
  }
  let main: string | null = null
  if (cwd !== '') {
    try {
      const run = await $.process.run(['git', '-C', cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { timeoutMs: 5_000 })
      if (run.exitCode === 0) {
        const [top, common] = run.stdout.split(/\r?\n/)
        add(top ?? null)
        // The main checkout holds `.git`. A submodule's common dir has another name, so it adds no folder.
        const shared = slashed((common ?? '').trim())
        if (shared.endsWith('/.git')) main = shared.slice(0, -'/.git'.length)
      }
    } catch {
      // Git cannot answer: the session root and the session folder follow.
    }
  }
  try {
    add(await $.session.root())
  } catch {
    // No session root.
  }
  add(cwd)
  add(main)
  return out.map(r => `${r}/thoughts/shared/handoffs`)
}

type FindResult = { found: Found | null; searched: string[] }

/** The newest handoff YAML named for this session (`_<sid8>_` in the name) under thoughts/shared/handoffs/<folder>/ of any root. `searched` lists the folders tried. */
const findHandoff = async ($: EngineInterface, sessionId: string): Promise<FindResult> => {
  const roots = await handoffRoots($)
  const tag = `_${sessionId.slice(0, 8)}_`
  let best: Found | null = null
  for (const root of roots) {
    try {
      for (const dir of await $.fs.list(root)) {
        if (dir.kind !== 'dir' || !SAFE_NAME.test(dir.name)) continue
        for (const f of await $.fs.list(`${root}/${dir.name}`)) {
          // A name with a space or any odd character never reaches the resume text (the path is its ref when the Notion push is pending).
          if (f.kind !== 'file' || !SAFE_FILE.test(f.name) || !f.name.includes(tag)) continue
          const path = `${root}/${dir.name}/${f.name}`
          const mtimeMs = (await $.fs.stat(path, { resolve: false })).mtimeMs
          if (best === null || mtimeMs > best.mtimeMs) best = { path, text: String(await $.fs.read(path)), mtimeMs }
        }
      }
    } catch {
      // An unreadable root is no file here: the next root is tried, and the failure text names every root.
    }
  }
  return { found: best, searched: roots }
}

/** A phase deadline measured from the start of the phase. The timer stops itself when the record moved or another copy owns it. */
const armDeadline = ($: EngineInterface, sessionId: string, loadToken: string, phase: ActivePhase, phaseAt: number, now: number, ms: number = DEADLINE_MS[phase]): void => {
  $.clock.after(Math.max(0, phaseAt + ms - now), () => {
    void onDeadlineFire($, sessionId, loadToken, phase, phaseAt).catch(() => undefined)
  })
}

// Dave types /compact in no session (12-27): a failed cycle goes back to level 0 on a later turn and asks again, and the engine's compact is the net.
const NOTHING_TO_TYPE = 'nothing to type: the question comes again'

const DEADLINE_REASON: Record<ActivePhase, string> = {
  asking: 'the question was not answered',
  handoff: 'no handoff file after 15 minutes; run /create_handoff yourself',
  ready: `the session did not go idle within 10 minutes; nothing was compacted, ${NOTHING_TO_TYPE}`,
  compacting: `the compact did not finish; ${NOTHING_TO_TYPE}`,
  resuming: 'the resume did not start within 30 minutes; run the resume command yourself',
}

const onDeadlineFire = async ($: EngineInterface, sessionId: string, loadToken: string, phase: ActivePhase, phaseAt: number): Promise<void> => {
  const at = await load($, sessionId)
  const rec = at.rec
  if (rec === null || rec.phase !== phase || rec.loadToken !== loadToken || rec.phaseAt !== phaseAt) return
  // A resume turn that runs is not stuck: its own end closes the cycle (live 12-14: a resume turn went on working past five minutes).
  if (phase === 'resuming' && rec.resumeTurnId !== undefined) return
  const now = await $.clock.now()
  // A /compact that was held back has its 5 minutes from its begin.
  if (phase === 'compacting' && rec.compactBegunAt !== undefined && now - rec.compactBegunAt < DEADLINE_MS.compacting) {
    armDeadline($, sessionId, loadToken, phase, phaseAt, now, rec.compactBegunAt - phaseAt + DEADLINE_MS.compacting)
    return
  }
  // Another write came between: this deadline is armed again, and its next run stops itself when the record moved on.
  const again = (): void => armDeadline($, sessionId, loadToken, phase, phaseAt, now, now - phaseAt + LOST_WRITE_MS)
  // Only the resume is left (a compact from outside): it waits for an idle session as long as a sent resume may wait.
  if (phase === 'ready' && rec.compactedOutside === true && now - phaseAt < DEADLINE_MS.resuming) {
    armDeadline($, sessionId, loadToken, phase, phaseAt, now, DEADLINE_MS.resuming)
    return
  }
  if (onDeadline(phase) === 'idle') {
    // An unanswered question keeps its level: it comes again only after Dave types here, or at the next line (card team-duty-states). An idle window then runs
    // the cycle by itself (card ctx-question-no-answer).
    const next = (await isAutoOff($)) ? afterNoAnswer(rec, now) : afterTimeout(rec, now)
    if ((await save($, next, at.version)) === null) {
      again()
      return
    }
    await logOutcome($, sessionId, 'no-answer', rec.level, null, now)
    if (next.autoDue !== undefined) await runByItself($, sessionId, loadToken).catch(() => lookLater($, sessionId, loadToken))
  } else {
    const reason = phase === 'handoff' && rec.handoffTurnId === undefined ? NOT_STARTED_REASON : phase === 'ready' && rec.compactedOutside === true ? NOT_SENT_REASON : phase === 'ready' && rec.guardHold !== undefined ? `the guard held the compact for 10 minutes (${rec.guardHold}); nothing was compacted, ${NOTHING_TO_TYPE}` : DEADLINE_REASON[phase]
    // A deadline leaves no other row, so nobody could count it (seat ruling 12-22). A copy that lost the write logs nothing.
    if (!(await failCycle($, at, reason, now, { outcome: 'deadline', facts: { phase } }))) again()
  }
}

/** A deadline that lost its write to another one looks again after this time. */
const LOST_WRITE_MS = 1000

const NOT_STARTED_REASON = 'the handoff turn did not start within 30 minutes; run /create_handoff yourself'
const NOT_SENT_REASON = 'the session did not go idle within 30 minutes, so the resume was not sent; run the resume command yourself'

/** A turn starts: when its text is one of ours, remember its id. Only that turn's end moves the phase. */
const onTurnStart = async ($: EngineInterface, loadToken: string, turnId: string, text: string): Promise<void> => {
  const sessionId = await $.session.id()
  // A lost write here would leave the turn with no owner, and its end would close nothing: read and try again.
  for (let tries = 0; tries < 3; tries++) {
    const at = await load($, sessionId)
    const rec = at.rec
    if (rec === null || rec.loadToken !== loadToken) return
    const isHandoff = rec.phase === 'handoff' && rec.handoffTurnId === undefined && text.includes(HANDOFF_MARK)
    // The token is this send's own: a text that only quotes the mark is not the resume (aegis 12-27).
    const isResume = rec.phase === 'resuming' && rec.resumeTurnId === undefined && text.includes(RESUME_MARK) && rec.resumeToken !== undefined && text.includes(`token ${rec.resumeToken}`)
    if (!isHandoff && !isResume) return
    const now = await $.clock.now()
    // A started resume turn proves the send, also when this write beats the one that records it. phaseAt starts again: the text can have waited
    // 20 minutes, and the resume skill checks the age of this phase.
    const next: CycleRecord = isHandoff ? { ...rec, handoffTurnId: turnId, phaseAt: now } : { ...rec, phaseAt: now, resumeTurnId: turnId, resumeSentAt: rec.resumeSentAt ?? now }
    if ((await save($, next, at.version)) === null) continue
    if (isHandoff) armDeadline($, sessionId, loadToken, 'handoff', now, now)
    return
  }
}

/** The second request, sent from a dispatch of its own. The record already says it was asked, so no other copy sends it. */
const sendRetry = async ($: EngineInterface, loadToken: string, missing: string): Promise<void> => {
  if (await isOff($)) return
  const sessionId = await $.session.id()
  const rec = (await load($, sessionId)).rec
  if (rec === null || rec.phase !== 'handoff' || rec.loadToken !== loadToken || rec.handoffTurnId !== undefined) return
  const dropped = await trySubmit($, retryText({ sessionId, hhmm: hhmm(rec.tapAt ?? rec.phaseAt), missing, auto: rec.auto, tasks: (await listedTasks($)) ?? [] }), rec.auto)
  if (dropped === null) return
  await failCycle($, await load($, sessionId), `the handoff request was refused (${dropped}); run /create_handoff yourself`, await $.clock.now())
}

/** The end of the handoff turn: look for the file. A good one moves to ready; the first bad one asks once more; the second one fails. */
const onHandoffTurn = async ($: EngineInterface, loadToken: string, turnId: string): Promise<void> => {
  const sessionId = await $.session.id()
  const at = await load($, sessionId)
  const rec = at.rec
  if (rec === null || rec.phase !== 'handoff' || rec.loadToken !== loadToken || rec.handoffTurnId !== turnId) return
  const now = await $.clock.now()
  const nothing = rec.compactedOutside === true ? '' : '; nothing was compacted'
  if (isStale(rec, now) && rec.compactedOutside !== true) {
    await failCycle($, at, staleReason(rec), now)
    return
  }
  const { found, searched } = await findHandoff($, sessionId)
  const check: HandoffCheck = found === null ? { ok: false, reason: `no handoff file under ${searched.join(' or ')}` } : verifyHandoff(found.text, found.mtimeMs, { sessionId, tapAt: rec.tapAt ?? rec.phaseAt })
  if (check.ok && found !== null) {
    const moved = await save($, { ...rec, phase: 'ready', phaseAt: now, handoff: { path: found.path, notionUrl: check.notionUrl, yamlPending: check.yamlPending } }, at.version)
    if (moved !== null) {
      armDeadline($, sessionId, loadToken, 'ready', now, now)
      startPoll($, sessionId, loadToken)
    }
    return
  }
  // No waiting for a deadline (live run 1: a bad file waited 15 minutes). One second request at once, then fail and say why.
  if (rec.handoffRetried !== true) {
    const again: CycleRecord = { ...rec, handoffRetried: true, handoffTurnId: undefined, phaseAt: now }
    if ((await save($, again, at.version)) === null) return
    armDeadline($, sessionId, loadToken, 'handoff', now, now, handoffEnd(again) - now)
    // The text carries Dave's consent: only the check's own words go in, never a folder name.
    const missing = found === null || check.ok ? 'no handoff file for this session' : check.reason
    $.clock.after(1, () => {
      void sendRetry($, loadToken, missing).catch(() => undefined)
    })
    return
  }
  await failCycle($, at, `the handoff file failed the check (${check.ok ? 'unknown' : check.reason})${nothing}; run /create_handoff yourself`, now)
}

/** An aborted, refused or failed turn while the handoff is written or the resume runs: the cycle ends. */
const onBrokenTurn = async ($: EngineInterface, loadToken: string, reason: string, turnId: string): Promise<void> => {
  const sessionId = await $.session.id()
  const at = await load($, sessionId)
  if (at.rec === null || at.rec.loadToken !== loadToken) return
  if (at.rec.phase === 'handoff' && at.rec.handoffTurnId !== turnId) return
  // Another turn can end between the resume send and its start: only the resume turn's own end may end it.
  if (at.rec.phase === 'resuming' && at.rec.resumeTurnId !== turnId) return
  if (at.rec.phase === 'handoff') await failCycle($, at, `the handoff turn ended as ${reason}; run /create_handoff yourself`, await $.clock.now())
  else if (at.rec.phase === 'resuming') await failCycle($, at, `the resume turn ended as ${reason}; run /${RESUME_COMMAND} yourself`, await $.clock.now())
}

// ---- stage 3: the idle poll, the compact and the resume ----

const POLL_MS = 2000
const MAX_COMPACT_TRIES = 3

/** The end of the resume turn closes the cycle. True when it did, so the same turn asks nothing. Only that turn: another one can end between the send and its start. */
const onResumeTurn = async ($: EngineInterface, loadToken: string, turnId: string): Promise<boolean> => {
  const sessionId = await $.session.id()
  const at = await load($, sessionId)
  const rec = at.rec
  if (rec === null || rec.phase !== 'resuming' || rec.loadToken !== loadToken || rec.resumeTurnId !== turnId) return false
  await save($, { ...rec, phase: 'done', phaseAt: await $.clock.now() }, at.version)
  return true
}

/** A poll that throws tries again (a read can fail once); 30 failures in a row stop it and the ready deadline ends the cycle. */
const startPoll = ($: EngineInterface, sessionId: string, loadToken: string, fails = 0): void => {
  $.clock.after(POLL_MS, () => {
    void pollReady($, sessionId, loadToken).catch(() => {
      if (fails < 30) startPoll($, sessionId, loadToken, fails + 1)
    })
  })
}

type CompactCheck = { clear: boolean; guard: string | null | undefined }

/**
 * Everything the compact needs, checked in order, the guard last so a lock that appears late still holds it back (C16).
 * `guard` is the guard's answer when it ran (null: clear, text: why it held the compact) and undefined when an earlier check ended it first.
 */
const canCompactNow = async ($: EngineInterface, rec: CycleRecord): Promise<CompactCheck> => {
  if (outsideRunning > 0 || !(await isWindowFree($))) return { clear: false, guard: undefined }
  const { found } = await findHandoff($, rec.sessionId)
  // The resume text names the file recorded at ready: a newer or other file found now would clear the compact for text it never checked.
  if (found === null || (rec.handoff !== undefined && found.path !== rec.handoff.path) || !verifyHandoff(found.text, found.mtimeMs, { sessionId: rec.sessionId, tapAt: rec.tapAt ?? rec.phaseAt }).ok) return { clear: false, guard: undefined }
  const guard = await runGuard($, rec.sessionId)
  if (guard !== null) return { clear: false, guard }
  // The guard can take seconds: read the state once more, so a prompt typed meanwhile is not compacted over.
  return { clear: (await isWindowFree($)) && outsideRunning === 0, guard: null }
}

const pollReady = async ($: EngineInterface, sessionId: string, loadToken: string): Promise<void> => {
  const at = await load($, sessionId)
  const rec = at.rec
  if (rec === null || rec.phase !== 'ready' || rec.loadToken !== loadToken) return
  // A kill switch turned on while the cycle waits stops it here; the ready deadline then ends the cycle.
  if (await isOff($)) return
  if (rec.auto === true && personCame !== null) {
    // His stop did not reach the record: it runs again, before anything else. One that fails, or loses each write, stays set for the next poll.
    const again = personCame
    if ((await again()) && personCame === again) personCame = null
    startPoll($, sessionId, loadToken)
    return
  }
  const now = await $.clock.now()
  if (unmarkedCompact && rec.compactedOutside !== true) {
    // The mark of a compact from outside was lost three times: without it this poll would compact a second time.
    if ((await save($, { ...rec, compactedOutside: true, compactAt: now, compactedFrom: await oldCount($) }, at.version)) !== null) unmarkedCompact = false
    startPoll($, sessionId, loadToken)
    return
  }
  // Compacted from outside already (typed, or by the engine): only the resume is left. This poll sends it, never the end of the handoff turn itself:
  // a resume sent inside that end would be closed by the same end (onResumeTurn).
  if (rec.compactedOutside === true) {
    // While the session is busy the record stays ready: a further compact then keeps the resume, where it would drop a sent one.
    if (!(await isWindowFree($))) startPoll($, sessionId, loadToken)
    else await sendResume($, at, rec, loadToken, now)
    return
  }
  if (isStale(rec, now)) {
    await failCycle($, at, staleReason(rec), now)
    return
  }
  const check = await canCompactNow($, rec)
  let cur = at
  let curRec = rec
  // The guard's answer is kept on the record, and a changed one is logged: one line per reason, not one per 2 s poll (run 2 review).
  if (check.guard !== undefined && check.guard !== (rec.guardHold ?? null)) {
    const held: CycleRecord = { ...rec, guardHold: check.guard ?? undefined }
    const version = await save($, held, at.version)
    if (version === null) {
      startPoll($, sessionId, loadToken)
      return
    }
    if (check.guard !== null) await logOutcome($, sessionId, 'deferred', rec.level, null, now, check.guard)
    cur = { rec: held, version }
    curRec = held
  }
  if (check.clear) await runCompact($, cur, curRec, loadToken)
  else startPoll($, sessionId, loadToken)
}

type CompactResult = { skip?: string; error?: string }

/**
 * What the session.compact event said while the mod's own /compact ran. `seen` stays null when no compaction happened. `beside`: a question of ours was open
 * when it was sent.
 */
type CommandWatch = { seen: CompactResult | null; beside: boolean }
const commandWatch: CommandWatch = { seen: null, beside: false }

/**
 * Dave typed, or tapped a late Not now, since the automatic cycle began: his step, to run again. It is set before any read or write, so it counts also when the
 * record could not take his stop (a store fault, or the few milliseconds between two phases). An automatic cycle with this set compacts nothing. The step answers
 * false when each of its writes was lost: the stop is still due.
 */
let personCame: (() => Promise<boolean>) | null = null

/** A tap closes the question, and the engine lets the /compact begin at that same moment: the answer gets this long to reach the record. */
const ANSWER_GRACE_MS = 500
const CYCLE_OVER = 'the context cycle of this window has stopped, so its compact does not run'

/**
 * The mod's own /compact is about to begin: beside an open question the engine holds it back, up to a minute (probe 12-31), and a prompt goes first. True when
 * the cycle that sent it still stands. The write takes compactWaits away, so exactly one of a stop and this claim wins: the loser finds the other's record.
 * A record that cannot be read or claimed compacts nothing.
 */
const claimCompact = async ($: EngineInterface, of: number, loadToken: string): Promise<boolean> => {
  try {
    if (commandWatch.beside) await $.clock.sleep(ANSWER_GRACE_MS)
    const sessionId = await $.session.id()
    for (let tries = 0; tries < 3; tries++) {
      const at = await load($, sessionId)
      const rec = at.rec
      if (rec === null || rec.phase !== 'compacting' || rec.phaseAt !== of || rec.loadToken !== loadToken || rec.compactWaits !== true) return false
      // A compact from outside did the work, or does it now: only the resume is left.
      if (rec.compactedOutside === true || outsideRunning > 0 || unmarkedCompact) return false
      if (rec.auto === true && personCame !== null) return false
      if ((await save($, { ...rec, compactWaits: undefined, compactBegunAt: await $.clock.now() }, at.version)) !== null) return true
    }
  } catch {
    // Not known is no: the conversation stays as it is.
  }
  return false
}

/** How many compacts from outside (typed, or by the engine) run now. The poll compacts nothing meanwhile. */
let outsideRunning = 0

/** A compact from outside ended and the record could not take the mark. The next poll writes it, before anything else. A new cycle starts without it. */
let unmarkedCompact = false

/**
 * The second route (probe 12-21, card ctx-cycle-desktop-abort): a desktop session refuses $.session.compact() and compacts on /compact.
 * The app's entrypoint mark picks this route, not the roster: a real desktop session can answer surfaces() = [] (probe 12-22).
 * command.run answers only { text }, so the session.compact hook below is the proof that a compaction happened, or was skipped.
 */
const compactByCommand = async ($: EngineInterface, of: number): Promise<CompactResult> => {
  commandWatch.seen = null
  commandWatch.beside = openAsks > 0
  try {
    await ($ as unknown as { command: { run: (a: { command: string; args?: string }) => Promise<unknown> } }).command.run({ command: 'compact', args: ownCompactMark(of) })
    return commandWatch.seen ?? { error: 'the /compact command did not compact' }
  } catch (err) {
    return { error: compactReason(err) }
  }
}

/**
 * A compact that did not happen goes back to ready and the poll starts again. A write can come between (a compact from outside marks the record):
 * it reads and tries again while the record is still the one of this call.
 */
const backToReady = async ($: EngineInterface, sessionId: string, loadToken: string, from: Loaded, stillOurs: (r: CycleRecord | null) => r is CycleRecord, t: number): Promise<void> => {
  let at = from
  for (let tries = 0; tries < 3; tries++) {
    if (tries > 0) at = await load($, sessionId)
    const rec = at.rec
    if (!stillOurs(rec)) return
    if ((await save($, { ...rec, phase: 'ready', phaseAt: t }, at.version)) !== null) {
      armDeadline($, sessionId, loadToken, 'ready', t, t)
      startPoll($, sessionId, loadToken)
      return
    }
  }
}

/** One compact per cycle. The compare-and-set to compacting comes before the call, so a second copy that lost the race stops here. */
const runCompact = async ($: EngineInterface, at: Loaded, rec: CycleRecord, loadToken: string): Promise<void> => {
  const sessionId = rec.sessionId
  const now = await $.clock.now()
  const tries = (rec.compactTries ?? 0) + 1
  if ((await save($, { ...rec, phase: 'compacting', phaseAt: now, compactTries: tries, compactWaits: undefined, compactBegunAt: undefined }, at.version)) === null) {
    // A compact from outside marked the record while the guard ran: the poll goes on and sends the resume.
    const moved = (await load($, sessionId)).rec
    if (moved?.phase === 'ready' && moved.compactedOutside === true) startPoll($, sessionId, loadToken)
    return
  }
  armDeadline($, sessionId, loadToken, 'compacting', now, now)
  // This call still owns the cycle only while the record is the one it saved: a deadline or another copy moves it.
  const stillOurs = (r: CycleRecord | null): r is CycleRecord => r !== null && r.phase === 'compacting' && r.loadToken === loadToken && r.phaseAt === now
  let result: CompactResult = {}
  let byCommand = false
  if (unmarkedCompact || (rec.auto === true && personCame !== null)) {
    // Dave came while the record was written, or a compact from outside ended and left no mark: the next poll runs his stop, or writes the mark.
    await backToReady($, sessionId, loadToken, await load($, sessionId), stillOurs, now)
    return
  }
  try {
    result = (await $.session.compact()) as { skip?: string }
  } catch (err) {
    result = { error: compactReason(err) }
  }
  if (result.error !== undefined) {
    // Both are read before the line is written, so a live refusal shows what the session said. A value that cannot be read is left out.
    const facts: OutcomeFacts = {}
    try {
      facts.surfaces = await $.session.surfaces()
    } catch {
      // The roster is for the log only.
    }
    let isDesktop = false
    try {
      facts.status = (await sessionInfo($)).state?.status
      isDesktop = (await $.env.get('CLAUDE_CODE_ENTRYPOINT')) === 'claude-desktop'
    } catch {
      // An unreadable session takes no command route: the refusal keeps its normal retry.
    }
    await logOutcome($, sessionId, 'compact-rejected', rec.level, null, now, result.error, facts)
    // Only a desktop session, and only while it is still idle: a /compact queued behind a running turn would compact over Dave's next work.
    // Not when Dave came meanwhile: the next poll runs his stop.
    if (isDesktop && !(rec.auto === true && personCame !== null) && (await isFree($, facts.status))) {
      try {
        // The log write takes time, so the state is read once more: a prompt typed meanwhile is not compacted over.
        byCommand = await isWindowFree($)
      } catch {
        // An unreadable session takes no command route here either.
      }
    }
    if (byCommand) {
      // The reads above can outlast the deadline: a failed cycle is over, so send no /compact.
      const latest = await load($, sessionId)
      if (!stillOurs(latest.rec)) return
      // A compact from outside ran, or runs now: a /compact here would be a second one. A lost write is a stop or such a compact: the read below sees which.
      if (latest.rec.compactedOutside === true || outsideRunning > 0 || unmarkedCompact || (await save($, { ...latest.rec, compactWaits: true }, latest.version)) === null) byCommand = false
      else result = await compactByCommand($, now)
    }
  }
  const after = await load($, sessionId)
  const cur = after.rec
  if (!stillOurs(cur)) return
  const t = await $.clock.now()
  if (result.error !== undefined) {
    // A compact from outside did the work, or does it now: only the resume is left, and the poll sends it. Or Dave came: the poll runs his stop.
    if (cur.compactedOutside === true || outsideRunning > 0 || unmarkedCompact || (cur.auto === true && personCame !== null)) {
      await backToReady($, sessionId, loadToken, after, stillOurs, t)
      return
    }
    // The command route runs once: its own refusal ends the cycle. A failure that loses the write to another one goes back to ready.
    if (byCommand || tries >= MAX_COMPACT_TRIES) {
      if (!(await failCycle($, after, `the compact was rejected ${byCommand ? '' : `${tries} times `}(${result.error}); ${NOTHING_TO_TYPE}`, t))) await backToReady($, sessionId, loadToken, await load($, sessionId), stillOurs, t)
      return
    }
    await backToReady($, sessionId, loadToken, after, stillOurs, t)
    return
  }
  if (typeof result.skip === 'string') {
    if (!(await failCycle($, after, `the compact was skipped (${result.skip}); ${NOTHING_TO_TYPE}`, t))) await backToReady($, sessionId, loadToken, await load($, sessionId), stillOurs, t)
    return
  }
  sayCompacted($, 'the mod', t)
  await sendResume($, after, cur, loadToken, t)
}

/** One submit, with Dave's consent when he tapped. A refusal, a rejection or an odd answer all come back as a drop text, so the caller fails the cycle at once. */
const trySubmit = async ($: EngineInterface, text: string, auto = false): Promise<string | null> => {
  try {
    const sent = await submitText($, text, auto)
    return typeof sent === 'object' && sent !== null && 'drop' in sent ? String((sent as { drop?: unknown }).drop) : null
  } catch (err) {
    return `the submit failed: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** The token count right after a compact: still the count of before it (README, 2.1.296). Undefined when it cannot be read. */
const oldCount = async ($: EngineInterface): Promise<number | undefined> => {
  try {
    return ((await $.session.usage()) as { context?: { tokens?: number } }).context?.tokens
  } catch {
    return undefined
  }
}

/** The compact stands: record resuming, send the resume text once, then record that it was sent. */
const sendResume = async ($: EngineInterface, after: Loaded, cur: CycleRecord, loadToken: string, t: number): Promise<void> => {
  const sessionId = cur.sessionId
  const token = Math.floor(Math.random() * 36 ** 8).toString(36).padStart(8, '0')
  const compactedFrom = await oldCount($)
  let at = after
  let rec = cur
  let saved: number | null = null
  // Another write can come between (a compact from outside marks the record). The resume is still ours while the phase and the copy are the same.
  for (let tries = 0; saved === null && tries < 3; tries++) {
    if (tries > 0) {
      at = await load($, sessionId)
      if (at.rec === null || at.rec.phase !== cur.phase || at.rec.loadToken !== loadToken) return
      rec = at.rec
    }
    saved = await save($, { ...rec, phase: 'resuming', phaseAt: t, compactAt: t, compactedFrom, resumeToken: token }, at.version)
  }
  if (saved === null) return
  armDeadline($, sessionId, loadToken, 'resuming', t, t)
  const dropped = await trySubmit($, resumeText({ command: RESUME_COMMAND, ref: refOf(rec) ?? '', lane: rec.lane, token }), rec.auto)
  const again = await load($, sessionId)
  if (dropped !== null) {
    await failCycle($, again, `the resume request was refused (${dropped}); run /${RESUME_COMMAND} yourself`, await $.clock.now())
    return
  }
  if (again.rec === null || again.rec.phase !== 'resuming' || again.rec.loadToken !== loadToken) return
  await save($, { ...again.rec, resumeSentAt: await $.clock.now() }, again.version)
}

/**
 * A tap on a question that ran out of time. Dave is here again: a Yes starts nothing (the percent is old), but it ends the silence, so the question comes at
 * the end of the next answer turn. Beside an automatic cycle that runs already a Yes changes nothing. Not now is his answer to that level: the silence stays, also
 * when he types, and an automatic cycle that has not compacted yet stops. A late dismissal is no answer: the engine can take the question away by itself.
 */
const onLateAnswer = async ($: EngineInterface, sessionId: string, askedAt: number, answer: unknown): Promise<boolean> => {
  // Not now must not get lost to a write at the same moment: it reads and tries again.
  for (let tries = 0; tries < 3; tries++) {
    const at = await load($, sessionId)
    if (at.rec === null || at.rec.askedAt !== askedAt) return true
    const now = await $.clock.now()
    const next = isNo(answer) ? afterLateNotNow(at.rec, now) : answer === YES && at.rec.phase === 'idle' && at.rec.unanswered !== undefined ? afterDaveTyped(at.rec, now) : null
    if (next === null) return true
    if ((await save($, next, at.version)) === null) continue
    if (canStopAuto(at.rec)) await tellStopped($, answer === NOT_NOW ? 'you tapped Not now' : 'you answered the question')
    return true
  }
  return false
}

/** A Yes on a question that is no longer open: Dave tapped, so he hears why nothing starts. */
const QUESTION_CLOSED = 'Ctx cycle not started: that question was already closed (no answer in 10 minutes, a compact or a reload). It comes again when it is due.'

type AskedQuestion = { sessionId: string; loadToken: string; askedAt: number; pct: number; level: number }

/**
 * What the answer does to the record. An answer in words (Not now), or a close by hand, must not get lost to a write at the same moment, as at the end of the
 * 10 minutes: it reads and tries again, and then finds either its own question or the state after it (onLateAnswer).
 */
const settleAnswer = async ($: EngineInterface, asked: AskedQuestion, answer: unknown, threw: boolean, tries = 0): Promise<void> => {
  const { sessionId, loadToken, askedAt, pct, level } = asked
  const now = await $.clock.now()
  const at = await load($, sessionId)
  // A late answer to a question that timed out must not move the record of a newer one: askedAt names this question.
  if (at.rec === null || at.rec.phase !== 'asking' || at.rec.loadToken !== loadToken || at.rec.askedAt !== askedAt) {
    if (at.rec?.loadToken === loadToken && at.rec.askedAt === askedAt) await onLateAnswer($, sessionId, askedAt, answer)
    if (answer === YES && (at.rec?.askedAt !== askedAt || at.rec.phase === 'idle')) await tellDave($, QUESTION_CLOSED)
    return
  }
  if (answer !== YES) {
    // The level stays raised. An answer in words (Not now) ends it there. A dismissal, or a question that could not be drawn, is no answer: it may come again once
    // Dave types, because a session that stays silent over 60 percent runs full.
    const isAnswer = isNo(answer)
    if ((await save($, isAnswer ? { ...at.rec, phase: 'idle', phaseAt: now, prevLevel: undefined } : afterNoAnswer(at.rec, now), at.version)) !== null) {
      await logOutcome($, sessionId, threw ? 'throw' : answer === NOT_NOW ? 'not-now' : 'no-answer', level, pct, now)
    } else if (tries < 3) {
      await settleAnswer($, asked, answer, threw, tries + 1)
    }
    return
  }
  await logOutcome($, sessionId, 'yes', level, pct, now)
  const moved = await save($, beginCycle(at.rec, now, false), at.version)
  if (moved === null) {
    await tellDave($, QUESTION_CLOSED)
    return
  }
  await sendHandoff($, sessionId, loadToken, now, false)
}

/** The question, drawn outside any hook. Only the exact label starts the cycle. */
const askNow = async ($: EngineInterface, sessionId: string, loadToken: string, askedAt: number, pct: number, tokens: number, window: number, level: number): Promise<void> => {
  let answer: unknown = null
  let threw = false
  await logOutcome($, sessionId, 'asked', level, pct, askedAt)
  // Dave's answer is logged only when the record still names this question (a late answer to a timed-out question is not an outcome).
  const base = `Context is at ${Math.round(pct)}% (${Math.round(tokens / 1000)}k of ${Math.round(window / 1000)}k tokens). Hand off, compact and resume now?`
  // Dave, 12-12: the work since the last compact, after today's sentence. Own try and a 400 ms limit: the question always appears, with today's text when the facts fail.
  let question = base
  try {
    question = askQuestion(base, await summaryWithin($, sessionId))
  } catch {
    question = base
  }
  openAsks += 1
  try {
    answer = await $.ui.ask(question, { header: HEADER, options: [YES, NOT_NOW] })
  } catch {
    answer = null
    threw = true
  } finally {
    // A second register call resets the count while a question is open: it never goes under zero.
    openAsks = Math.max(0, openAsks - 1)
  }
  if (isNo(answer)) personCame = () => onLateAnswer($, sessionId, askedAt, answer)
  await settleAnswer($, { sessionId, loadToken, askedAt, pct, level }, answer, threw)
}

/** The cycle is recorded as begun: its deadline, then the one handoff text. */
const sendHandoff = async ($: EngineInterface, sessionId: string, loadToken: string, now: number, auto: boolean): Promise<void> => {
  unmarkedCompact = false
  armDeadline($, sessionId, loadToken, 'handoff', now, now, STALE_MS)
  const dropped = await trySubmit($, handoffText({ sessionId, hhmm: hhmm(now), auto, tasks: (await listedTasks($)) ?? [] }), auto)
  if (dropped === null) return
  await failCycle($, await load($, sessionId), `the handoff request was refused (${dropped}); run /create_handoff yourself`, await $.clock.now())
}

// ---- nobody answered: the window runs the cycle by itself (card ctx-question-no-answer) ----

/** How often a window that still works is looked at. Each look at a free window starts the guard once, so this is no 2 second poll. */
const AUTO_POLL_MS = 60_000

const AUTO_LINE = 'No answer to the context question for 10 minutes: this window writes its handoff, compacts and goes on by itself. Until the compact starts, your prompt stops it.'

/** Look again later. A look that throws (a read can fail once) looks again too. */
const lookLater = ($: EngineInterface, sessionId: string, loadToken: string): void => {
  $.clock.after(AUTO_POLL_MS, () => {
    void runByItself($, sessionId, loadToken).catch(() => lookLater($, sessionId, loadToken))
  })
}

/**
 * The 10 minutes are over. Never while something works in the window: then it looks again each minute, until the window is free or the wait is over (his prompt, a
 * late Not now, a compact, a newer question). The compare-and-set comes before the text, so two copies cannot both send it.
 */
const runByItself = async ($: EngineInterface, sessionId: string, loadToken: string): Promise<void> => {
  const at = await load($, sessionId)
  const rec = at.rec
  if (rec === null || rec.phase !== 'idle' || rec.autoDue === undefined || rec.loadToken !== loadToken) return
  if ((await isOff($)) || (await isAutoOff($))) return
  const held = outsideRunning === 0 && (await isWindowFree($)) ? await runGuard($, sessionId) : undefined
  const now = await $.clock.now()
  if (typeof held === 'string' && held !== rec.guardHold) {
    // One row for each reason, not one for each look.
    if ((await save($, { ...rec, guardHold: held }, at.version)) !== null) await logOutcome($, sessionId, 'deferred', rec.level, null, now, held)
  }
  // From here a prompt or a late Not now counts against this cycle.
  personCame = null
  // The guard can take seconds, so the state is read once more. A lost write is somebody else's: the next look reads the new record.
  if (held !== null || outsideRunning > 0 || !(await isWindowFree($)) || (await save($, beginCycle(rec, now, true), at.version)) === null) {
    lookLater($, sessionId, loadToken)
    return
  }
  await logOutcome($, sessionId, 'auto', rec.level, null, now)
  transcriptLine($, AUTO_LINE)
  await sendHandoff($, sessionId, loadToken, now, true)
}

/**
 * The guard held the question back. The reason goes in the log line. The record counts the run; the third deferral in a row, or one 30 minutes after the first,
 * tells Dave once, with the reason (12-17: 99 deferrals, 11 questions, and nothing said). A lost compare-and-set shows no notice: the other copy owns the record.
 */
const onDeferred = async ($: EngineInterface, at: Loaded, cur: CycleRecord, reason: string, d: { level: number; pct: number }, now: number): Promise<void> => {
  await logOutcome($, cur.sessionId, 'deferred', d.level, d.pct, now, reason)
  const step = deferStep(cur, reason, now)
  if ((await save($, step.rec, at.version)) === null) return
  if (step.notice !== null) await tellDave($, `${step.notice} Context is at ${Math.round(d.pct)}%.`)
}

/** Idle phase of a main turn: read the usage, decide, run the guard, record, then ask outside the hook. */
const onAnswerTurn = async ($: EngineInterface, loadToken: string, failedBefore: boolean): Promise<void> => {
  const sessionId = await $.session.id()
  const now = await $.clock.now()
  let at = await load($, sessionId)
  let cur = at.rec ?? fresh(sessionId, now, loadToken)
  if (cur.phase === 'done' && cur.loadToken === loadToken) {
    // The cycle ended on an earlier turn, after its compact: back to idle with the level reset (afterDone), so this turn can ask.
    const next = afterDone(cur, now)
    const saved = await save($, next, at.version)
    if (saved === null) return
    at = { rec: next, version: saved }
    cur = next
  }
  if (cur.phase === 'failed' && failedBefore) {
    // A failed cycle of an earlier turn ends here: idle, the level reset to 0 (afterFailed), so this turn can ask (card ctx-cycle-failed-unmute: it used to mute the mod
    // until the next session start). A cycle that failed on THIS turn is not reset: its failure stays shown until a later turn.
    const next = { ...afterFailed(cur, now), loadToken }
    const saved = await save($, next, at.version)
    if (saved === null) return
    at = { rec: next, version: saved }
    cur = next
  }
  if (cur.phase !== 'idle') return
  const usage = await $.session.usage()
  const tokens = (usage as { context?: { tokens?: number } }).context?.tokens
  // No response came since the last compact: this is the count of before it.
  if (tokens !== undefined && tokens === cur.compactedFrom) return
  const window = windowOf({ CCV3_CONTEXT_WINDOW: (await $.env.get('CCV3_CONTEXT_WINDOW')) ?? undefined })
  const d = decide({ tokens, level: cur.level, window })
  if (d.action === 'none') {
    // A reading that fell under the ask line ends a run of deferrals. A missing or zero reading decides nothing and leaves it.
    if (typeof tokens === 'number' && tokens > 0 && cur.deferCount !== undefined) await save($, clearDefer(cur), at.version)
    return
  }
  if (d.action === 'rearm') {
    if (canRearm({ tokens, window, readAt: now, compactAt: cur.compactAt })) await save($, { ...clearDefer(cur), level: 0, unanswered: undefined, autoDue: undefined, phaseAt: now, loadToken }, at.version)
    return
  }
  // A Yes beside a running helper cannot compact: the engine is not idle until it ends.
  const held = (await helpersRun($)) === true ? HELPERS_RUNNING : await runGuard($, sessionId)
  if (held !== null) {
    await onDeferred($, at, cur, held, d, now)
    return
  }
  const moved = await save($, { ...clearDefer(cur), phase: 'asking', level: d.level as AskLevel, prevLevel: cur.level, unanswered: undefined, autoDue: undefined, askedAt: now, phaseAt: now, loadToken }, at.version)
  if (moved === null) return
  armDeadline($, sessionId, loadToken, 'asking', now, now)
  $.clock.after(1, () => {
    void askNow($, sessionId, loadToken, now, d.pct, tokens ?? 0, window, d.level).catch(() => undefined)
  })
}

/**
 * A compact of this session ended: afterCompact says what it does to the record (idle at level 0, a mark for the resume, or nothing). A session with no
 * record gets one, so the old count is known. An answer or a deadline can write at the same moment: a lost compare-and-set tries again on the new record.
 */
const onCompacted = async ($: EngineInterface, loadToken: string, outside: boolean): Promise<void> => {
  const sessionId = await $.session.id()
  const tokens = await oldCount($)
  const now = await $.clock.now()
  for (let tries = 0; tries < 3; tries++) {
    const at = await load($, sessionId)
    const next = afterCompact(at.rec ?? fresh(sessionId, now, loadToken), now, tokens, outside)
    if (next === null) return
    if ((await save($, next, at.version)) === null) continue
    // A sent resume that had not started stops here (the plan's change 1): one line says so.
    if (at.rec?.phase === 'resuming') {
      await tellDave($, `Ctx cycle: a second compact came before the resume started, so the resume stops. The handoff is ${refOf(at.rec) ?? 'not recorded'}.`)
    }
    return
  }
  // The record never took the mark of this compact: the poll writes it before it does anything else.
  if (outside) unmarkedCompact = true
}

/**
 * Dave typed in this session: a question that nobody answered may come again, and an automatic cycle that has not compacted yet stops. It writes only then. Another
 * write at the same moment: it reads and tries again.
 */
const onDavePrompt = async ($: EngineInterface): Promise<boolean> => {
  const sessionId = await $.session.id()
  for (let tries = 0; tries < 3; tries++) {
    const at = await load($, sessionId)
    const next = at.rec === null ? null : afterDaveTyped(at.rec, await $.clock.now())
    if (at.rec === null || next === null) return true
    if ((await save($, next, at.version)) === null) continue
    if (canStopAuto(at.rec)) await tellStopped($, 'you typed, so the question comes again')
    return true
  }
  return false
}

/** The per-copy flags. `booted` makes the recovery run once per start, so an attach (or a reconnect) does not recover again; `interactive` lets the turn hooks work. */
type CopyState = { interactive: boolean; booted: boolean }

/** The boot of one copy: recover the record, arm the timers. A kill switch returns before it consumes the flag. */
const boot = async ($: EngineInterface, loadToken: string, copy: CopyState): Promise<void> => {
  if (copy.booted) return
  if (await isOff($)) return
  // A second caller may have booted during the await above.
  if (copy.booted) return
  copy.booted = true
  copy.interactive = true
  // Now, not at the first row: a copy that runs on after a change must log the version it was loaded with.
  void modVersion($)
  const sessionId = await $.session.id()
  const now = await $.clock.now()
  const at = await load($, sessionId)
  if (at.rec !== null) {
    const recovered = recover(at.rec, now)
    // A failed cycle of an earlier run ends here: idle again with the level reset, so the mod asks again.
    const out = recovered.phase === 'failed' && at.rec.phase === 'failed' ? { ...recovered, phase: 'idle' as const, level: 0 as const, unanswered: undefined, failReason: undefined } : recovered
    // A deferral streak of the last run is over: the new run counts from none, so a stale count never gives an instant notice or hides a fresh one.
    const next2 = { ...clearDefer(out), loadToken }
    const saved = await save($, next2, at.version)
    // The timers die with the old copy; this copy counts the rest of the phase from phaseAt.
    if (saved !== null && (out.phase === 'handoff' || out.phase === 'ready')) armDeadline($, sessionId, loadToken, out.phase, out.phaseAt, now, out.phase === 'handoff' ? handoffEnd(out) - out.phaseAt : DEADLINE_MS.ready)
    if (saved !== null && out.phase === 'ready') startPoll($, sessionId, loadToken)
    if (saved !== null && out.phase === 'resuming') armDeadline($, sessionId, loadToken, 'resuming', out.phaseAt, now)
    if (saved !== null && out.phase === 'failed' && at.rec.phase !== 'failed') {
      await logOutcome($, sessionId, 'failed', out.level, null, now, compactReason(out.failReason ?? 'the cycle was cut off'))
      await tellDave($, `Ctx cycle stopped: ${out.failReason ?? 'the cycle was cut off'}`)
    }
  }
}

export const ctxCycle = (on: On) => {
  const loadToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  outsideRunning = 0
  unmarkedCompact = false
  openAsks = 0
  personCame = null
  version = undefined
  // Booted once per start: the recovery moves asking to idle and compacting to failed, so a second run on a reconnect attach would break a live cycle.
  const copy: CopyState = { interactive: false, booted: false }

  // An interactive start, or the restart a reload causes (probe P7): recover the record.
  // Every start recovers, as before the once flag (a later start is an enable, a worker respawn or a reload; never /clear). Only the attach is once per start.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    try {
      copy.booted = false
      await boot($, loadToken, copy)
    } catch {
      // A fault here skips the recovery for this copy; the turn hooks still run on the record as it is.
    }
    return next(e)
  })

  // A reload in a desktop session: the new copy gets a non-interactive start and no new attach, but the engine's roster still holds the desktop.
  // A -p run and a fresh desktop start have an empty roster: nothing boots here (the attach boots the fresh desktop session).
  on('session.start', { isInteractive: false }, async ($, e, next) => {
    try {
      if ((await $.session.surfaces()).includes('desktop')) {
        copy.booted = false
        await boot($, loadToken, copy)
      }
    } catch {
      // A fault here skips the recovery for this copy; the turn hooks still run on the record as it is.
    }
    return next(e)
  })

  // The desktop app drives Claude Code through the SDK: its sessions start headless and the desktop attaches later (maybe again on a reconnect: boot runs once).
  on('session.attach', { surface: 'desktop' }, async ($, e, next) => {
    try {
      await boot($, loadToken, copy)
    } catch {
      // A fault here skips the recovery for this copy; the turn hooks still run on the record as it is.
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The proof for compactByCommand, and what a compact does to the record (onCompacted). It never changes the result, and refuses one compact only: the mod's own
  // /compact, when the cycle that sent it has stopped while it waited (claimCompact). `precompute` is left out: it
  // installs nothing. The direct call of this mod raises trigger plugin: it marks nothing, and runCompact tells it.
  on('session.compact', { trigger: ['manual', 'auto', 'plugin'] }, async ($, e, next) => {
    const isSubagent = (e as { agentId?: unknown }).agentId !== undefined
    const own = e.trigger === 'manual' && !isSubagent ? readOwnCompact((e as { instructions?: string }).instructions) : null
    const byCommand = own !== null
    if (own !== null && !(await claimCompact($, own.of, loadToken))) {
      commandWatch.seen = { error: CYCLE_OVER }
      return { skip: CYCLE_OVER }
    }
    // From outside: typed, or the engine's own. The mod's compact is trigger plugin, or its /compact command.
    const outside = !isSubagent && !byCommand && e.trigger !== 'plugin'
    if (outside) outsideRunning += 1
    // Lowered only after the record holds the mark, so the poll cannot compact in between.
    try {
      const out = await next(own === null ? e : { ...e, instructions: own.rest })
      if (isSubagent) return out
      const skip = (out as { skip?: string }).skip
      if (byCommand) commandWatch.seen = { skip }
      try {
        if (skip === undefined && copy.interactive && !(await isOff($))) {
          // The line first: it reads the phase before onCompacted moves the record.
          await sayOutsideCompact($, e.trigger, byCommand).catch(() => undefined)
          await onCompacted($, loadToken, outside)
        }
      } catch {
        // The level is not reset; the compaction stands. The poll must still not compact a second time.
        if (outside && skip === undefined) unmarkedCompact = true
      }
      return out
    } finally {
      // A second register call resets the count while a compact runs: it never goes under zero.
      if (outside) outsideRunning = Math.max(0, outsideRunning - 1)
    }
  }).catch(($, e, next) => {
    // A fault before the engine's own step: the mod's /compact has no claim then, so it compacts nothing. Every other compact runs.
    if (!next.called && e.trigger === 'manual' && (e as { agentId?: unknown }).agentId === undefined && readOwnCompact((e as { instructions?: string }).instructions) !== null) return { skip: CYCLE_OVER }
    return next(e)
  })

  // Only Dave's own prompt counts: the same two tests that let a prompt answer an open ask (hooks/agentic-os/brief.ts), so a timer, a peer, a background task and
  // the texts of the mods do not. The matcher takes every text: it is there because hooks/agentic-os holds the one unmatched prompt.submit hook of the plugin,
  // and a second unmatched one fails the whole load (README).
  on('prompt.submit', { text: /^/ }, async ($, e, next) => {
    try {
      const isDave = answersAsks((e as { origin?: { kind?: unknown } }).origin) && !isModSubmission(String(e.text ?? ''))
      if (isDave) personCame = () => onDavePrompt($)
      if (isDave && copy.interactive && !(await isOff($))) await onDavePrompt($)
    } catch {
      // The silence stays until his next prompt; this one goes on.
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The matcher narrows to the two prompts of this mod (another mod of this plugin holds the unmatched turn.start).
  on('turn.start', { text: /Context (?:handoff|resume) \(code-sent by ctx-cycle/ }, async ($, e, next) => {
    try {
      if ((e as { agentId?: unknown }).agentId === undefined && copy.interactive && !(await isOff($))) await onTurnStart($, loadToken, e.turnId, String(e.text ?? ''))
    } catch {
      // A fault here never changes the turn.
    }
    return next(e)
  })

  on('turn.complete', { reason: 'answer' }, async ($, e, next) => {
    try {
      if ((e as { agentId?: unknown }).agentId === undefined && copy.interactive && !(await isOff($))) {
        // A record that is already failed when the turn ends failed on an earlier turn: only that one is reset below.
        const failedBefore = (await load($, await $.session.id())).rec?.phase === 'failed'
        // The handoff check first: a good file moves handoff to ready, so the ask below sees a phase that is not idle.
        await onHandoffTurn($, loadToken, e.turnId)
        // The turn that closes the cycle asks nothing; a later one returns done to idle.
        if (!(await onResumeTurn($, loadToken, e.turnId))) await onAnswerTurn($, loadToken, failedBefore)
      }
    } catch {
      // A fault here never changes the turn.
    }
    return next(e)
  })

  on('turn.complete', { reason: ['aborted', 'error', 'refusal'] }, async ($, e, next) => {
    try {
      if ((e as { agentId?: unknown }).agentId === undefined && copy.interactive && !(await isOff($))) await onBrokenTurn($, loadToken, String((e as { reason?: unknown }).reason), e.turnId)
    } catch {
      // A fault here never changes the turn.
    }
    return next(e)
  })
}

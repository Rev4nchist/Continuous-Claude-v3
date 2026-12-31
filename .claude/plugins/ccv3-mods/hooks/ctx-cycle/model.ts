// ctx-cycle model (card ctx-auto-cycle, plan v2: .claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md). Pure parts only: no `$`, no clock, no engine.
// The mod (index.ts) holds every engine call. The ask rule lives here. The old Stop-gate rule (handoff-ask.ts) was removed 12-12
// at Dave's word; the case table decide-cases.ts pins this rule (test D1).

// Run 2 (12-17, Dave): the first ask moved from 50 to 40 percent, the second from 70 to 60, the re-arm line from 40 to 30.
export const ASK_PCT = 40
export const SECOND_PCT = 60
export const REARM_PCT = 30
export const DEFAULT_WINDOW = 1_000_000

export type AskLevel = 0 | 40 | 60
export type Decision = { action: 'none' } | { action: 'rearm' } | { action: 'ask'; level: 40 | 60; pct: number }

/** The window: CCV3_CONTEXT_WINDOW when it is a positive number, else 1M. */
export const windowOf = (env: Record<string, string | undefined>): number => {
  const n = Number(env.CCV3_CONTEXT_WINDOW)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_WINDOW
}

/** The ask rule. An absent, null, zero or negative count decides nothing and never re-arms. */
export const decide = ({ tokens, level, window = DEFAULT_WINDOW }: { tokens: number | null | undefined; level: AskLevel; window?: number }): Decision => {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return { action: 'none' }
  const pct = (tokens / window) * 100
  if (pct < REARM_PCT) return level === 0 ? { action: 'none' } : { action: 'rearm' }
  if (pct >= SECOND_PCT && level < SECOND_PCT) return { action: 'ask', level: SECOND_PCT, pct }
  if (pct >= ASK_PCT && level < ASK_PCT) return { action: 'ask', level: ASK_PCT, pct }
  return { action: 'none' }
}

/** A re-arm needs a positive reading under 30 percent taken after a response that came after the last compact (tokens stay stale until then). */
export const canRearm = ({ tokens, window, readAt, compactAt }: { tokens: number | null | undefined; window: number; readAt: number; compactAt: number | undefined }): boolean => {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return false
  if ((tokens / window) * 100 >= REARM_PCT) return false
  return compactAt === undefined || readAt > compactAt
}

// ---- phases ----

export type Phase = 'idle' | 'asking' | 'handoff' | 'ready' | 'compacting' | 'resuming' | 'done' | 'failed'

export type CycleRecord = {
  v: 2
  sessionId: string
  lane: string | null
  phase: Phase
  level: AskLevel
  phaseAt: number
  loadToken: string
  askedAt?: number
  /** The level before the question was drawn. */
  prevLevel?: AskLevel
  /**
   * Set when nobody answered the question of `level`: the level of before it. The mod stays silent at `level` until Dave types in this session
   * (afterDaveTyped gives this level back) or the next line comes. Unset: the last question was answered (card team-duty-states).
   */
  unanswered?: AskLevel
  /**
   * When the 10 minutes of a question ended with no answer. The cycle then runs by itself, as soon as nothing works in the window (Dave, 2026-12-29 21:14, "Yes, when
   * it is idle"). Unset by his prompt, a late Not now, a compact, a newer question and a new copy of the mod (card ctx-question-no-answer).
   */
  autoDue?: number
  /** This cycle began with no tap (autoDue). Its texts never say that Dave tapped, and his prompt or a late Not now stops it before the compact. */
  auto?: boolean
  /** An automatic cycle failed: none starts again until Dave types or taps Yes, so one fault cannot repeat all night. */
  autoStopped?: boolean
  /** When the cycle began: Dave's tap, or the automatic start. */
  tapAt?: number
  handoffTurns?: number
  /** The id of the turn that began with the handoff text. Only that turn is the answer. Unset until it starts. */
  handoffTurnId?: string
  /** The one second request went out (or was about to): never a third. */
  handoffRetried?: boolean
  /** The id of the turn that began with the resume text. */
  resumeTurnId?: string
  /** A new random word for each resume send. Only a turn whose text holds it is the resume turn; the state file holds it for the skill. */
  resumeToken?: string
  handoff?: { path: string; notionUrl: string | null; yamlPending: boolean }
  compactTries?: number
  /** Our /compact is sent and has not begun: until then nothing is compacted. */
  compactWaits?: boolean
  /** When our /compact began. The limit of the compacting phase counts from here. */
  compactBegunAt?: number
  compactAt?: number
  /** The token count the engine still gave right after a compact. It holds that old count until the next response, so a reading equal to it decides nothing. */
  compactedFrom?: number
  resumeSentAt?: number
  /** A compact that the mod did not run (typed, or by the engine) came during this cycle: the mod compacts no more, it only sends the resume. */
  compactedOutside?: boolean
  failReason?: string
  /** The last reason the guard held the compact in ready (run 2). Cleared when the guard clears and at a new tap. The ready deadline names it. */
  guardHold?: string
  /** A run of guard deferrals (run 2): how many in a row, when the first came, and whether Dave was told. All three clear when the guard clears. */
  deferCount?: number
  deferSince?: number
  deferNoticed?: boolean
}

/**
 * State files written before run 2 hold level 50 or 70 (and prevLevel). Under 40 and 60 a stored 50 would stay silent from 40 to 60 and a stored 70
 * would never ask, so the load maps 50 to 40 and 70 to 60. Any other level is left as it is.
 */
const newLevel = (n: AskLevel | undefined): AskLevel | undefined => ((n as number | undefined) === 50 ? 40 : (n as number | undefined) === 70 ? 60 : n)
export const migrateRecord = (rec: CycleRecord): CycleRecord => {
  const level = newLevel(rec.level) ?? 0
  const prevLevel = newLevel(rec.prevLevel)
  return level === rec.level && prevLevel === rec.prevLevel ? rec : { ...rec, level, ...(prevLevel === undefined ? {} : { prevLevel }) }
}

const MOVES: Readonly<Record<Phase, readonly Phase[]>> = {
  // idle to handoff: nobody answered, and the window is idle.
  idle: ['asking', 'handoff'],
  asking: ['handoff', 'idle'],
  handoff: ['ready', 'handoff', 'failed', 'idle'],
  // ready to idle: Dave is back during an automatic cycle.
  ready: ['compacting', 'resuming', 'failed', 'idle'],
  compacting: ['resuming', 'ready', 'failed'],
  resuming: ['done', 'failed', 'idle'],
  done: ['idle'],
  failed: ['idle'],
}

/** Only the moves of the plan table are legal. */
export const canMove = (from: Phase, to: Phase): boolean => MOVES[from].includes(to)

export type ActivePhase = 'asking' | 'handoff' | 'ready' | 'compacting' | 'resuming'

/** The per-phase deadline, in milliseconds (plan 3.2). */
export const DEADLINE_MS: Readonly<Record<ActivePhase, number>> = {
  asking: 10 * 60_000,
  handoff: 15 * 60_000,
  ready: 10 * 60_000,
  compacting: 5 * 60_000,
  // Until the resume turn starts: the text can wait behind a long turn (12-27: 20 minutes). A started turn has no deadline.
  resuming: 30 * 60_000,
}

/** Where a phase goes when its deadline passes: an unanswered question goes back to idle; every other phase fails. */
export const onDeadline = (phase: ActivePhase): Phase => (phase === 'asking' ? 'idle' : 'failed')

/**
 * A question nobody answered: the record goes to idle, the level stays, and `unanswered` keeps the level of before the question. So a turn that a timer, a peer
 * or a background task starts asks nothing. Before card team-duty-states the level went back at once: one session drew 21 questions in one night (12-24).
 * "Not now" is an answer and leaves no `unanswered` (index.ts).
 */
export const afterNoAnswer = (rec: CycleRecord, now: number): CycleRecord => ({ ...rec, phase: 'idle', phaseAt: now, unanswered: rec.prevLevel ?? 0, prevLevel: undefined })

/** The 10 minutes are over. As afterNoAnswer, and the window may now run the cycle by itself, unless an automatic cycle failed since Dave was last here. */
export const afterTimeout = (rec: CycleRecord, now: number): CycleRecord => ({ ...afterNoAnswer(rec, now), autoDue: rec.autoStopped === true ? undefined : now })

/** A cycle begins, by a tap or by itself: nothing of the last one carries over. */
export const beginCycle = (rec: CycleRecord, now: number, auto: boolean): CycleRecord => ({
  ...rec, phase: 'handoff', phaseAt: now, tapAt: now, auto: auto ? true : undefined, autoDue: undefined, autoStopped: auto ? rec.autoStopped : undefined, handoffTurns: 0,
  handoff: undefined, compactTries: undefined, compactAt: undefined, resumeSentAt: undefined, resumeToken: undefined, failReason: undefined, guardHold: undefined,
  handoffTurnId: undefined, handoffRetried: undefined, resumeTurnId: undefined, compactedOutside: undefined, compactWaits: undefined, compactBegunAt: undefined,
})

/**
 * An automatic cycle that a person can still stop: nothing is compacted yet. After a compact from outside only the resume is left, and that one goes on.
 * `compactWaits`: our /compact is sent and has not begun (claimCompact in index.ts takes the word away in the write that lets it begin).
 */
export const canStopAuto = (rec: CycleRecord): boolean =>
  rec.auto === true && (rec.phase === 'handoff' || rec.phase === 'ready' || (rec.phase === 'compacting' && rec.compactWaits === true)) && rec.compactedOutside !== true

/**
 * The mark of the mod's own /compact: the words after the command, with the phaseAt (13 digits) of the record that sent it. A /compact that Dave types has none. The hook
 * takes the mark off before the summary is made. Other hooks may add words after it.
 */
const OWN_COMPACT = /^context cycle (\d{13})(?=\s|$)\s*/
export const ownCompactMark = (of: number): string => `context cycle ${of}`
export const readOwnCompact = (instructions: string | undefined): { of: number; rest: string | undefined } | null => {
  const m = OWN_COMPACT.exec(instructions ?? '')
  if (m === null) return null
  const rest = (instructions ?? '').slice(m[0].length)
  return { of: Number(m[1]), rest: rest === '' ? undefined : rest }
}

/** The level of before the question, never up: a level that was reset meanwhile stays. */
const levelBefore = (rec: CycleRecord): AskLevel => (rec.unanswered !== undefined && rec.unanswered < rec.level ? rec.unanswered : rec.level)

/** A cycle that failed. A failed automatic one is the last until Dave is here again. */
export const failedRecord = (rec: CycleRecord, now: number, failReason: string): CycleRecord => ({ ...rec, phase: 'failed', phaseAt: now, failReason, ...(rec.auto === true ? { autoStopped: true } : {}) })

/**
 * Dave typed in this session: a question that nobody answered may come again, so the level goes back to the one of before it, and nothing starts by itself.
 * An automatic cycle that has not compacted yet stops: he is here, so the question is his again. Null when his prompt changes nothing (then nothing is written).
 */
export const afterDaveTyped = (rec: CycleRecord, now: number = rec.phaseAt): CycleRecord | null => {
  if (canStopAuto(rec)) return { ...rec, phase: 'idle', phaseAt: now, level: levelBefore(rec), unanswered: undefined, auto: undefined, autoStopped: undefined }
  if (rec.phase === 'idle' && rec.unanswered !== undefined) return { ...rec, level: levelBefore(rec), unanswered: undefined, autoDue: undefined, autoStopped: undefined }
  return rec.autoStopped === undefined ? null : { ...rec, autoStopped: undefined }
}

/** A late Not now: his answer to that level. Nothing starts by itself, a running automatic cycle stops, and the level stays, also when he types. Null: too late. */
export const afterLateNotNow = (rec: CycleRecord, now: number): CycleRecord | null => {
  if (canStopAuto(rec)) return { ...rec, phase: 'idle', phaseAt: now, unanswered: undefined, auto: undefined }
  return rec.phase === 'idle' && rec.unanswered !== undefined ? { ...rec, unanswered: undefined, autoDue: undefined } : null
}

/**
 * A failed record on a later answer turn: idle, the reason cleared, the level reset. Before card ctx-cycle-failed-unmute only a session start ended a
 * failed cycle. Run 2 (12-17) resets the level too: a cycle that failed at level 50 left a session at 55.8 percent silent for 5 hours, because the kept
 * level was already at the first ask line. With level 0 the next reading decides at the current percent.
 */
export const afterFailed = (rec: CycleRecord, now: number): CycleRecord => ({ ...rec, phase: 'idle', phaseAt: now, level: 0, prevLevel: undefined, unanswered: undefined, auto: undefined, autoDue: undefined, failReason: undefined })

/**
 * A compact of this session ended. The level goes back to 0, so the next line asks again (card ctx-cycle-rearm-after-compact). Before, only a reading
 * under 30 percent did that: on 12-23 a session rested at 31 percent, kept level 60, got no question and stopped at 97.7 percent. An open question is
 * closed: its percent is no longer true, so a late Yes starts nothing. A failed record stays failed until a later turn.
 *
 * In a cycle (card ctx-cycle-repair) a compact from outside the mod ends or shortens it, so no second compact follows:
 * the mod's own compact (compacting) moves nothing; a compact from outside (`outside`) that lands during it marks the record, so a retry compacts no more;
 * a handoff or a resume whose turn has not started ends the cycle; a handoff being written, or a ready one, is marked so that only the resume is left;
 * a started resume turn moves nothing. Null when the record must not move.
 */
export const afterCompact = (rec: CycleRecord, now: number, tokens: number | undefined, outside = false): CycleRecord | null => {
  if (rec.phase === 'compacting') return outside ? { ...rec, compactedOutside: true, compactAt: now, compactedFrom: tokens } : null
  if (rec.phase === 'resuming' && rec.resumeTurnId !== undefined) return null
  if (rec.phase === 'ready' || (rec.phase === 'handoff' && rec.handoffTurnId !== undefined)) return { ...rec, compactedOutside: true, compactAt: now, compactedFrom: tokens }
  return { ...clearDefer(rec), phase: rec.phase === 'failed' ? 'failed' : 'idle', phaseAt: now, level: 0, prevLevel: undefined, unanswered: undefined, auto: undefined, autoDue: undefined, compactedOutside: undefined, compactedFrom: tokens }
}

/** A finished cycle on a later answer turn: idle, the level reset. Only a completed compact leads to done, and the resume turn has given a new count. */
export const afterDone = (rec: CycleRecord, now: number): CycleRecord => ({ ...rec, phase: 'idle', phaseAt: now, level: 0, prevLevel: undefined, unanswered: undefined, auto: undefined, autoDue: undefined })

export const STALE_MS = 30 * 60_000

/** A tap in asking, handoff or ready that is older than 30 minutes is never acted on (a --resume days later keeps the session id). */
export const isStale = (rec: CycleRecord, now: number): boolean =>
  (rec.phase === 'asking' || rec.phase === 'handoff' || rec.phase === 'ready') && now - (rec.tapAt ?? rec.phaseAt) > STALE_MS

export const staleReason = (rec: CycleRecord): string => `the ${rec.auto === true ? 'automatic start' : 'tap'} is older than 30 minutes; nothing was compacted`

/** What a freshly loaded copy of the mod does with the record it finds (plan 3.2 recovery rows). */
export const recover = (rec: CycleRecord, now: number): CycleRecord => {
  const to = (phase: Phase, failReason?: string): CycleRecord => (failReason === undefined ? { ...rec, phase, phaseAt: now } : failedRecord(rec, now, failReason))
  switch (rec.phase) {
    case 'asking':
      // The reload took the question away before anyone answered it.
      return afterNoAnswer(rec, now)
    case 'resuming':
      if (rec.resumeSentAt === undefined) return to('failed', 'reload before the resume was sent; run the resume command yourself')
      // A sent text that has not started can still wait behind a turn: the record stays, and the boot counts the rest of its 30 minutes. A record of
      // an older copy has no token, so a quoted mark could take it: it is closed as before.
      return rec.resumeTurnId === undefined && rec.resumeToken !== undefined ? rec : to('done')
    case 'compacting':
      return to('failed', 'state unclear after a reload; nothing to type, the question comes again')
    case 'handoff':
    case 'ready':
      // After a compact from outside only the resume is left: it ages from the start of the phase, as a sent resume does, not from the tap.
      if (rec.compactedOutside === true) return now - rec.phaseAt > DEADLINE_MS.resuming ? to('failed', 'the resume was not sent in time; run the resume command yourself') : rec
      return isStale(rec, now) ? to('failed', staleReason(rec)) : rec
    default:
      // An old wait never starts a cycle in a window that was just opened: Dave is most likely at it.
      return rec.autoDue === undefined ? rec : { ...rec, autoDue: undefined }
  }
}

/**
 * When the handoff phase ends. The handoff text can wait behind a running turn, so until its turn starts only the 30 minute tap age ends
 * the cycle. The 15 minutes start with that turn (turn.start sets phaseAt), which is what create_handoff Auto mode reads too.
 */
export const handoffEnd = (rec: CycleRecord): number => (rec.handoffTurnId === undefined ? (rec.tapAt ?? rec.phaseAt) + STALE_MS : rec.phaseAt + DEADLINE_MS.handoff)

// ---- the handoff file ----

export const TERMINAL_STATUSES = ['complete', 'completed', 'done']
export const TERMINAL_OUTCOMES = ['SUCCEEDED', 'FAILED']
/** The non-terminal statuses the create_handoff format defines (complete|partial|blocked). */
export const OPEN_STATUSES = ['partial', 'blocked']

const frontmatter = (text: string): Record<string, string> => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const out: Record<string, string> = {}
  if (m === null) return out
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '')
  }
  return out
}

/**
 * The ref goes into a text that carries Dave's consent, so only a Notion page URL is taken from the file.
 * The Notion tool can return a query (?pvs=204) or a fragment: they pass a narrow character set and are cut from the ref (live run 1, 12-12).
 */
export const NOTION_URL_RE = /^https:\/\/(?:app\.notion\.com\/p\/[A-Za-z0-9-]+|(?:www\.)?notion\.so\/(?:[A-Za-z0-9_-]+\/)?[A-Za-z0-9_-]+)(?:\?[A-Za-z0-9=&_.-]+)?(?:#[A-Za-z0-9_.-]+)?$/

export type HandoffCheck = { ok: true; notionUrl: string | null; yamlPending: boolean } | { ok: false; reason: string }

/** The file fact that proves the handoff: written after the tap, by this session, not terminal, with a Notion URL or a pending push. */
export const verifyHandoff = (text: string, mtimeMs: number, ctx: { sessionId: string; tapAt: number }): HandoffCheck => {
  if (text.trim() === '') return { ok: false, reason: 'no handoff file' }
  if (mtimeMs < ctx.tapAt) return { ok: false, reason: 'the file is older than the tap' }
  const f = frontmatter(text)
  if (f.session_id !== ctx.sessionId) return { ok: false, reason: 'the file belongs to another session' }
  const status = (f.status ?? '').toLowerCase()
  if (TERMINAL_STATUSES.includes(status)) return { ok: false, reason: 'the status is terminal' }
  // A file with no status, or one the create_handoff format does not define, is not a handoff this cycle wrote (CLI major, model.ts).
  if (!OPEN_STATUSES.includes(status)) return { ok: false, reason: 'the status is missing or not partial or blocked' }
  if (f.outcome !== 'PARTIAL_PLUS' && f.outcome !== 'PARTIAL_MINUS') return { ok: false, reason: 'the outcome is not PARTIAL_PLUS or PARTIAL_MINUS' }
  if (NOTION_URL_RE.test(f.notion_url ?? '')) return { ok: true, notionUrl: (f.notion_url ?? '').split(/[?#]/)[0] ?? null, yamlPending: false }
  if (f.notion === 'pending' && (f.notion_title ?? '') !== '') return { ok: true, notionUrl: null, yamlPending: true }
  return { ok: false, reason: 'no Notion URL and no pending push' }
}

const COMPACT_REASON_MAX = 160

/** An engine or command error as one line for a log and a notice: no ids, no paths, no call prefix, at most 160 characters. */
export const compactReason = (err: unknown): string => {
  const text = (err instanceof Error ? err.message : String(err))
    .replace(/^.*?\$\.(?:session\.compact|command\.run): /, '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/(?:[A-Za-z]:)?[\\/][^\s'"]*[\\/][^\s'"]*/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim()
  return text === '' ? 'no reason given' : text.slice(0, COMPACT_REASON_MAX)
}

// ---- the work summary on the question (Dave, 12-12) ----
// No model call: only facts the session already holds. The mod builds lines from them and the ask shows them after today's sentence.

export type FileRow = { path: string; state: 'read' | 'edited' | 'committed'; added: number; removed: number }

/** A snapshot at a compact: when, which trigger, how many prompts, and each file's churn and state (path to [added + removed, state]). */
export type Mark = { v: 1; at: number; trigger: string; turns: number; files: Record<string, [number, string]> }

export const markOf = (i: { at: number; trigger: string; turns: number; files: FileRow[] }): Mark => {
  const files: Record<string, [number, string]> = {}
  for (const f of i.files) files[f.path] = [f.added + f.removed, f.state]
  return { v: 1, at: i.at, trigger: i.trigger, turns: i.turns, files }
}

/** The files edited or committed since the mark: new, with other churn or in another state. A read row never counts. */
export const changedSince = (mark: Mark | null, files: FileRow[]): FileRow[] =>
  files.filter(f => {
    if (f.state === 'read') return false
    const old = mark !== null && Object.prototype.hasOwnProperty.call(mark.files, f.path) ? mark.files[f.path] : undefined
    return old === undefined || old[0] !== f.added + f.removed || old[1] !== f.state
  })

export const promptsSince = (mark: Mark | null, turns: number | null): number | null => (turns === null ? null : mark === null ? turns : turns - mark.turns)

/** A mark from before the session start (a /clear) or before the last cycle compact is stale: no mark is better than a wrong one. */
export const usableMark = (mark: Mark | null, from: { startedAt?: number | null; compactAt?: number | null }): Mark | null => {
  if (mark === null || mark.v !== 1) return null
  if (typeof from.startedAt === 'number' && mark.at < from.startedAt) return null
  if (typeof from.compactAt === 'number' && mark.at < from.compactAt) return null
  return mark
}

export const summaryLabel = (i: { markAt: number | null; startedAt: number | null }, fmt: (ms: number) => string): string =>
  i.markAt !== null ? `Since ${fmt(i.markAt)} compact` : i.startedAt !== null ? `Since start ${fmt(i.startedAt)}` : 'This session'

const OPTION_WORDS = ['Yes, run the cycle', 'Not now', 'Recommended']
const SECRET_RE = /\b(?:sk-|ghp_|gho_|xox[abpr]-|AKIA)[A-Za-z0-9_-]{8,}/g

/** A fact goes into a dialog: control characters become spaces, a secret is masked, and text that holds an option label is dropped. */
const clean = (s: string): string => {
  const t = s
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(SECRET_RE, '[secret]')
    .trim()
  return OPTION_WORDS.some(w => t.includes(w)) ? '' : t
}

const cap = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)
const LINE_MAX = 70
const BLOCK_MAX = 360
const TEXT_MAX = 600
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`

/** At most three lines: the counts, what was done (commit subjects, else changed file names), the goal. A fact that is not known adds no piece, and never a false zero. */
export const summaryLines = (i: { label: string; prompts: number | null; changed: FileRow[] | null; goal: string | null; commits: string[] }): string[] => {
  const lines: string[] = []
  const parts: string[] = []
  if (i.prompts !== null && i.prompts > 0) parts.push(plural(i.prompts, 'prompt'))
  if (i.changed !== null) {
    const committed = i.changed.filter(f => f.state === 'committed').length
    parts.push(`${plural(i.changed.length, 'file')} changed${committed > 0 ? ` (${committed} committed)` : ''}`)
  }
  if (parts.length > 0) lines.push(`${i.label}: ${parts.join(', ')}.`)
  const subjects = i.commits.map(clean).filter(s => s !== '').slice(0, 2)
  if (subjects.length > 0) lines.push(`Done: ${subjects.join('; ')}`)
  else if (i.changed !== null && i.changed.length > 0) {
    const names = i.changed.map(f => clean(f.path.split(/[\\/]/).pop() ?? f.path)).filter(s => s !== '')
    const extra = names.length - 3
    if (names.length > 0) lines.push(`Changed: ${names.slice(0, 3).join(', ')}${extra > 0 ? `, +${extra}` : ''}`)
  }
  const goal = clean(i.goal ?? '')
  if (goal !== '') lines.push(`Goal: ${goal}`)
  const capped = lines.map(l => cap(l, LINE_MAX))
  while (capped.length > 1 && capped.join('\n').length > BLOCK_MAX) capped.pop()
  return capped
}

/** Today's sentence stays first, byte for byte; the lines follow while the whole text stays within 600 characters. */
export const askQuestion = (base: string, lines: string[]): string => {
  let out = base
  for (const l of lines) {
    if (out.length + 1 + l.length > TEXT_MAX) break
    out += `\n${l}`
  }
  return out
}

// ---- work beside the main turn ----

/** A background task as the last Stop listed it (hooks/agentic-os keeps the id and the type only). */
export type ListedTask = { id: string; type: string }

/** The reason of a question that is held back while a helper of the session works. */
export const HELPERS_RUNNING = 'workflow or agent running'

/**
 * The engine counts a background agent as busy and a background shell alone as idle, so only these two hold the question back: a Yes beside them ended in "the
 * session did not go idle within 10 minutes" (3 of 25 on 12-28). A shell or a monitor does not: dev windows almost always have a message watch.
 */
const HELPER_TYPES: readonly string[] = ['workflow', 'subagent']
export const helpersIn = (tasks: readonly ListedTask[]): boolean => tasks.some(t => HELPER_TYPES.includes(t.type))

// ---- the guard answer ----

export type GuardRaw = { rejected?: boolean; timedOut?: boolean; exitCode?: number; stdout?: string } | null

/** The mod waits this long for the guard CLI. The guard's own lane-board read (ctx-cycle-guard.ts LANE_BOARD_TIMEOUT_MS, 10 s) must end well before it; a hooks test reads this line. */
export const GUARD_RUN_TIMEOUT_MS = 20_000

const REASONS_MAX = 4
const REASON_UNKNOWN = 'guard reason unknown'

/**
 * The reasons ctx-cycle-guard.ts can give. A reason goes into a log line and a notice, so anything outside this set (a path, a session id, a new text)
 * becomes REASON_UNKNOWN. A hooks test checks that every reason the guard can give is in this set.
 */
const KNOWN_GUARD_REASONS: readonly string[] = [
  'run-lock live',
  'run-lock unreadable',
  'land-lock live',
  'land-lock unreadable',
  'publish-lock live',
  'publish-lock unreadable',
  'ship-ask offer pending',
  'offers unreadable',
  'start word without an end',
  'lane board unreadable',
  'lane-board read timed out',
  'lane-board read failed',
  'lane-board output unparsable',
  'lane-board output too large',
  'guard-error',
  'no session id',
]

/**
 * Why the guard did not clear, or null when it did. Fail closed: only a clean exit with {"deferred":false} is clear. A reject, a timeout, a non-zero
 * exit or any other output is deferred, and each one names itself. The guard's own reasons pass through when they are in the known set; any other text is "guard reason unknown". Never raw stdout or an error text.
 */
export const guardReason = (raw: GuardRaw): string | null => {
  if (raw === null || raw.rejected === true) return 'guard run rejected or timed out'
  if (raw.timedOut === true) return 'guard timed out'
  if (raw.exitCode !== 0) return `guard exit ${Number.isInteger(raw.exitCode) ? raw.exitCode : 'unknown'}`
  let j: { deferred?: unknown; reasons?: unknown }
  try {
    j = JSON.parse(raw.stdout ?? '') as { deferred?: unknown; reasons?: unknown }
  } catch {
    return 'guard output unparsable'
  }
  if (j === null || typeof j !== 'object') return 'guard output unparsable'
  if (j.deferred === false) return null
  if (j.deferred !== true) return 'guard output unexpected'
  const given = Array.isArray(j.reasons) ? j.reasons.filter((x): x is string => typeof x === 'string' && x !== '') : []
  const reasons = [...new Set(given.map(x => (KNOWN_GUARD_REASONS.includes(x) ? x : REASON_UNKNOWN)))].slice(0, REASONS_MAX)
  return reasons.length === 0 ? 'guard deferred without a reason' : reasons.join('; ')
}

export const guardDeferred = (raw: GuardRaw): boolean => guardReason(raw) !== null

// ---- a run of deferrals (run 2) ----
// 99 deferrals against 11 questions in one night, and Dave heard of none. After this many in a row, or this long after the first, he is told once.

export const DEFER_NOTICE_COUNT = 3
export const DEFER_NOTICE_MS = 30 * 60_000

/** One more deferral. The notice text is set once per run (the third in a row, or 30 minutes after the first), never twice. */
export const deferStep = (rec: CycleRecord, reason: string, now: number): { rec: CycleRecord; notice: string | null } => {
  const count = (rec.deferCount ?? 0) + 1
  const since = rec.deferSince ?? now
  const next: CycleRecord = { ...rec, deferCount: count, deferSince: since }
  const due = count >= DEFER_NOTICE_COUNT || now - since >= DEFER_NOTICE_MS
  if (rec.deferNoticed === true || !due) return { rec: next, notice: null }
  const minutes = Math.max(0, Math.round((now - since) / 60_000))
  return { rec: { ...next, deferNoticed: true }, notice: `Ctx handoff question held back ${count} times in ${minutes} min: ${reason}. It asks when the check clears.` }
}

/** The guard cleared, or the reading fell under the ask line: the run is over. */
export const clearDefer = (rec: CycleRecord): CycleRecord => {
  if (rec.deferCount === undefined && rec.deferSince === undefined && rec.deferNoticed === undefined) return rec
  const { deferCount: _c, deferSince: _s, deferNoticed: _n, ...rest } = rec
  return rest
}

// ---- the texts ----

/** The one command name of the resume skill (probe P2: the command list holds the hyphenated name). */
export const RESUME_COMMAND = 'resume-handoff'

/** What a turn's text holds when the turn is one of ours. The engine puts a frame around a plugin's prompt, so this is searched, never anchored. */
export const HANDOFF_MARK = 'Context handoff (code-sent by ctx-cycle'
export const RESUME_MARK = 'Context resume (code-sent by ctx-cycle'

/** Why the cycle runs. An automatic one has no tap, and no text may claim one. */
const startWords = (hhmm: string, auto: boolean): string =>
  auto ? `no answer to the question for 10 minutes and the window is idle, standing yes of Dave of 2026-12-29, started at ${hhmm}` : `Dave tapped Yes at ${hhmm}`

const MAX_NAMED_TASKS = 8

/**
 * A background task lives on over the compact, but the session after it no longer knows it (done by hand on 12-30, 08:46). The mod knows its id and type only, so the
 * model adds the rest. An id or a type with any other character never gets into a text that a session follows.
 */
const runningLine = (tasks: readonly ListedTask[]): string => {
  const named = tasks.filter(t => /^[A-Za-z0-9_-]{1,60}$/.test(t.id) && /^[A-Za-z][A-Za-z _-]{0,39}$/.test(t.type)).slice(0, MAX_NAMED_TASKS)
  if (named.length === 0) return ''
  return `Still running in the background: ${named.map(t => `${t.id} (${t.type})`).join(', ')}. The compact does not end them. Name each one in the handoff: what it does, its log or output file, and what to do when it ends.\n`
}

/** The one second request: what the first handoff turn left out, then the same orders. */
export const retryText = ({ sessionId, hhmm, missing, auto = false, tasks = [] }: { sessionId: string; hhmm: string; missing: string; auto?: boolean; tasks?: readonly ListedTask[] }): string =>
  `${HANDOFF_MARK}; second request, ${startWords(hhmm, auto)}). The first handoff turn left no valid handoff file: ${missing}.\n` +
  'Run /create_handoff in Auto mode now.\n' +
  runningLine(tasks) +
  `No question to Dave. Write the YAML with session_id ${sessionId}, status: partial, outcome PARTIAL_PLUS or PARTIAL_MINUS.\n` +
  'Then end the turn. This is the last request: without a valid file nothing is compacted.'

export const handoffText = ({ sessionId, hhmm, auto = false, tasks = [] }: { sessionId: string; hhmm: string; auto?: boolean; tasks?: readonly ListedTask[] }): string =>
  `${HANDOFF_MARK}; ${startWords(hhmm, auto)}). Run /create_handoff in Auto mode now.\n` +
  runningLine(tasks) +
  `No question to Dave. Write the YAML with session_id ${sessionId}, status: partial, outcome PARTIAL_PLUS or PARTIAL_MINUS.\n` +
  'Then end the turn. Code checks the YAML, compacts this session, and starts the resume.'

export const resumeText = ({ command, ref, lane, token }: { command: string; ref: string; lane: string | null; token: string }): string =>
  `${RESUME_MARK} after the compact, token ${token}). Run /${command} --same-session ${ref} now: use the ${command} skill in same-session mode on that handoff.\n` +
  'No question to Dave. Do not run lane adopt or /rename. Do not spawn a research Task.\n' +
  (lane === null ? '' : `Run node C:/Users/dkhay/.claude/scripts/lane.mjs mine and expect lane ${lane}. If it is missing, stop and tell Dave.\n`) +
  'Rewrite your lane note now: WAITS ON the real next wait, NEXT from the handoff. The note must not say auto /compact.\n' +
  'The last step of the resume: set the Notion row of this handoff to Status Done. Make no other Notion write.\n' +
  'Start wake-watch only when none is live for this session: check for a running wake-watch.mjs first. Seat: run CronList and re-create the check timer.\n' +
  'Then continue NEXT from the handoff.'

export const compactText = ({ sessionId, ref }: { sessionId: string; ref: string }): string =>
  `Context cycle: copy this line word for word: CTX-CYCLE ${sessionId.slice(0, 8)} ${ref}`

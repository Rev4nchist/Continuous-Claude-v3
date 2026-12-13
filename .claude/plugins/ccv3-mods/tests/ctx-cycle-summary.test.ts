import { describe, expect, test } from 'claude-code/testing'

import * as model from '../hooks/ctx-cycle/model'

// Pure parts of the work summary on the Ctx handoff question (Dave, 12-12: "a nice simple summary of the work since the last compaction").
// S the lines, M the mark and the diff, Q the question text. No model call: only facts the session already holds.

const row = (path: string, state: 'read' | 'edited' | 'committed' = 'edited', added = 1, removed = 0) => ({ path, state, added, removed })
const BASE = 'Context is at 52% (520k of 1000k tokens). Hand off, compact and resume now?'

describe('summary lines (S)', () => {
  test('S1 a full summary: count line, what line, goal line, in that order', () => {
    const lines = model.summaryLines({
      label: 'Since 14:05 compact',
      prompts: 9,
      changed: [row('a/index.ts'), row('a/model.ts', 'committed'), row('a/x.test.ts', 'committed'), row('a/README.md')],
      goal: 'ctx-cycle shows a work summary at the ask',
      commits: ['fix: accept a Notion URL query', 'test: RED rows'],
    })
    expect(lines).toEqual([
      'Since 14:05 compact: 9 prompts, 4 files changed (2 committed).',
      'Done: fix: accept a Notion URL query; test: RED rows',
      'Goal: ctx-cycle shows a work summary at the ask',
    ])
  })

  test('S2 a zero file count still shows', () => {
    expect(model.summaryLines({ label: 'Since 14:05 compact', prompts: 3, changed: [], goal: null, commits: [] })[0]).toBe('Since 14:05 compact: 3 prompts, 0 files changed.')
  })

  for (const prompts of [0, -2, null]) {
    test(`S3 prompts ${String(prompts)} drops the prompt count`, () => {
      const line = model.summaryLines({ label: 'Since 14:05 compact', prompts, changed: [row('a.ts')], goal: null, commits: [] })[0]
      expect(line).toBe('Since 14:05 compact: 1 file changed.')
    })
  }

  test('S4 files unknown (the files mod is off) drops the file piece, never shows a false zero', () => {
    expect(model.summaryLines({ label: 'This session', prompts: 5, changed: null, goal: null, commits: [] })).toEqual(['This session: 5 prompts.'])
  })

  test('S4 nothing known gives no lines', () => {
    expect(model.summaryLines({ label: 'This session', prompts: null, changed: null, goal: null, commits: [] })).toEqual([])
  })

  test('S5 without commit subjects the what line names the changed files (base names, three, then +N)', () => {
    const lines = model.summaryLines({ label: 'L', prompts: 1, changed: [row('a/b/one.ts'), row('a/two.ts'), row('three.ts'), row('four.ts'), row('five.ts')], goal: null, commits: [] })
    expect(lines[1]).toBe('Changed: one.ts, two.ts, three.ts, +2')
  })

  test('S5 two commit subjects at most', () => {
    const lines = model.summaryLines({ label: 'L', prompts: 1, changed: [row('a.ts')], goal: null, commits: ['one', 'two', 'three'] })
    expect(lines[1]).toBe('Done: one; two')
  })

  test('S6 every line holds 70 characters or fewer and the block 360 or fewer', () => {
    const long = 'x'.repeat(200)
    const lines = model.summaryLines({ label: 'Since 14:05 compact', prompts: 99, changed: Array.from({ length: 40 }, (_, i) => row(`${long}${i}.ts`)), goal: long, commits: [long, long] })
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(70)
    expect(lines.join('\n').length).toBeLessThanOrEqual(360)
    expect(lines[0]).toMatch(/^Since 14:05 compact: 99 prompts, 40 files changed/)
  })

  test('S7 control characters become spaces, an option label drops the whole line, a secret is masked', () => {
    const lines = model.summaryLines({
      label: 'L',
      prompts: 1,
      changed: [row('a.ts')],
      goal: 'line one\nline two\ttab',
      commits: ['Yes, run the cycle (Recommended)', 'token ghp_abcdefghijklmnop1234 leaked'],
    })
    expect(lines.join('\n')).not.toContain('Recommended')
    expect(lines.join('\n')).not.toContain('ghp_abcdefghijklmnop1234')
    expect(lines.join('\n')).toContain('[secret]')
    expect(lines.find(l => l.startsWith('Goal'))).toBe('Goal: line one line two tab')
  })
})

describe('the mark and the diff (M)', () => {
  test('M1 no mark: every edited or committed row counts, a read row never', () => {
    expect(model.changedSince(null, [row('a.ts'), row('b.ts', 'committed'), row('c.ts', 'read')]).map(r => r.path)).toEqual(['a.ts', 'b.ts'])
  })

  test('M1 with a mark: a row with the same churn and state is not new, a new churn or state is', () => {
    const mark = model.markOf({ at: 1000, trigger: 'manual', turns: 4, files: [row('a.ts', 'edited', 2, 1), row('b.ts', 'edited', 1, 0)] })
    const now = [row('a.ts', 'edited', 2, 1), row('b.ts', 'committed', 1, 0), row('c.ts', 'edited', 3, 0), row('d.ts', 'edited', 5, 5)]
    expect(model.changedSince(mark, now).map(r => r.path)).toEqual(['b.ts', 'c.ts', 'd.ts'])
  })

  test('M2 the mark keeps the time, trigger, turn count and a path to churn and state', () => {
    const mark = model.markOf({ at: 1000, trigger: 'manual', turns: 4, files: [row('a.ts', 'edited', 2, 1)] })
    expect(mark).toEqual({ v: 1, at: 1000, trigger: 'manual', turns: 4, files: { 'a.ts': [3, 'edited'] } })
  })

  test('M3 prompts since the mark is the difference, null when unknown', () => {
    const mark = model.markOf({ at: 1, trigger: 'manual', turns: 4, files: [] })
    expect(model.promptsSince(mark, 13)).toBe(9)
    expect(model.promptsSince(null, 13)).toBe(13)
    expect(model.promptsSince(mark, null)).toBeNull()
  })

  test('M4 a mark older than the session start or the last cycle compact is ignored', () => {
    const mark = model.markOf({ at: 1000, trigger: 'manual', turns: 4, files: [] })
    expect(model.usableMark(mark, { startedAt: 2000 })).toBeNull()
    expect(model.usableMark(mark, { startedAt: 500, compactAt: 1500 })).toBeNull()
    expect(model.usableMark(mark, { startedAt: 500, compactAt: 900 })).toBe(mark)
    expect(model.usableMark(null, {})).toBeNull()
    expect(model.usableMark({ ...mark, v: 2 as never }, {})).toBeNull()
  })

  test('M5 the label: a mark gives "Since HH:MM compact", no mark a start time, else the session', () => {
    expect(model.summaryLabel({ markAt: 1, startedAt: 2 }, () => '14:05')).toBe('Since 14:05 compact')
    expect(model.summaryLabel({ markAt: null, startedAt: 2 }, () => '13:40')).toBe('Since start 13:40')
    expect(model.summaryLabel({ markAt: null, startedAt: null }, () => 'x')).toBe('This session')
  })
})

describe('the question (Q)', () => {
  test('Q1 no lines: today\'s text, byte for byte', () => {
    expect(model.askQuestion(BASE, [])).toBe(BASE)
  })

  test('Q2 the base sentence stays first and ends the first line; the lines follow', () => {
    const q = model.askQuestion(BASE, ['Since 14:05 compact: 9 prompts.', 'Goal: x'])
    expect(q).toBe(`${BASE}\nSince 14:05 compact: 9 prompts.\nGoal: x`)
  })

  test('Q3 the whole text never passes 600 characters: lines drop from the end', () => {
    const lines = ['a'.repeat(70), 'b'.repeat(70), 'c'.repeat(70), 'd'.repeat(70), 'e'.repeat(70), 'f'.repeat(70), 'g'.repeat(70), 'h'.repeat(70)]
    const q = model.askQuestion(BASE, lines)
    expect(q.length).toBeLessThanOrEqual(600)
    expect(q.startsWith(BASE)).toBe(true)
    expect(q).toContain('a'.repeat(70))
  })
})
